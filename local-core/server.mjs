import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { copyFile, link, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PROJECTS_ROOT,
  createStoredProject,
  ensureProject,
  hashBuffer,
  listProjects,
  newRunId,
  projectSummary,
  resolveInside,
  safeId,
  writeProject,
} from "./project-model.mjs";
import { extractFrame, probeMedia } from "./media-tools.mjs";
import {
  buildDreaminaImageSubmission,
  buildDreaminaSubmission,
  buildDreaminaUpscaleSubmission,
  dreaminaFailure,
  dreaminaResultPaths,
  dreaminaSubmitId,
  dreaminaTaskState,
  parseDreaminaJson,
} from "./dreamina-adapter.mjs";
import { MODEL_CATALOG, getModel } from "./model-catalog.mjs";
import {
  buildPixverseImageSubmission,
  buildPixverseVideoSubmission,
  parsePixverseJson,
  pixverseDownloadPath,
  pixverseFailure,
  pixverseTaskIds,
  pixverseTaskState,
} from "./pixverse-adapter.mjs";
import {
  buildHiggsfieldImageSubmission,
  buildHiggsfieldVideoSubmission,
  higgsfieldCreditCount,
  higgsfieldFailure,
  higgsfieldJobIds,
  higgsfieldJobs,
  higgsfieldResultUrls,
  parseHiggsfieldJson,
} from "./higgsfield-adapter.mjs";

const execFileAsync = promisify(execFile);

export async function linkOrCopy(source, target) {
  try { await link(source, target); return "hardlink"; }
  catch (error) {
    if (!["EXDEV", "EPERM", "EACCES", "ENOTSUP"].includes(error?.code)) throw error;
    await copyFile(source, target);
    return "copy";
  }
}
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.CREATIVE_OS_PORT || 4319);
const HOST = process.env.CREATIVE_OS_HOST || "127.0.0.1";
const CANONICAL_SKILLS = process.env.CREATIVE_OS_CANONICAL_SKILLS || path.join(os.homedir(), ".agents", "skills");
const RUNTIME_SKILLS = process.env.CREATIVE_OS_RUNTIME_SKILLS || path.join(os.homedir(), ".agents", "skills");
const SCHEMA_PATH = path.join(MODULE_DIR, "skill-schema.json");
const SETTING_REVERSE_SCHEMA_PATH = path.join(MODULE_DIR, "setting-reverse-schema.json");
const CODEX_MODEL = process.env.CREATIVE_OS_MODEL || "gpt-5.6-terra";
const CREATIVE_LIBRARY_FILES = (process.env.CREATIVE_OS_LIBRARY_FILES || "")
  .split(path.delimiter)
  .map((file) => file.trim())
  .filter(Boolean);
const LAN_WEB_PORTS = [3100];
const localWebHosts = new Set(["localhost", "127.0.0.1", os.hostname().toLowerCase()]);
for (const interfaces of Object.values(os.networkInterfaces())) {
  for (const network of interfaces || []) {
    if (network.family === "IPv4" && !network.internal) localWebHosts.add(network.address.toLowerCase());
  }
}
const allowedOrigins = new Set(
  [...localWebHosts].flatMap((host) => LAN_WEB_PORTS.map((port) => `http://${host}:${port}`)),
);
const activeSkillRuns = new Map();
const activeChildren = new Map();
const activeGenerationRuns = new Map();
const DREAMINA_POLL_MS = Math.max(1000, Number(process.env.DREAMINA_POLL_MS) || 8000);
const DREAMINA_COMMAND = process.env.DREAMINA_COMMAND || path.join(os.homedir(), ".local", "bin", "dreamina");
const PIXVERSE_POLL_MS = Math.max(1000, Number(process.env.PIXVERSE_POLL_MS) || 8000);
const PIXVERSE_COMMAND = process.env.PIXVERSE_COMMAND || "pixverse";
const HIGGSFIELD_COMMAND = process.env.HIGGSFIELD_COMMAND || "higgsfield";
const BROWSER_BRIDGE_TOKEN = randomBytes(24).toString("base64url");

const stageSkills = {
  intake: ["QuYuan-creative-brainstorm", "QuYuan-creative-brief"],
  script: ["quyuan-screenplay-lab"],
  bible: ["QuYuan-creative-brainstorm", "quyuan-scene-blocking"],
  assets: ["quyuan-scene-blocking", "quyuan-chat-image-router"],
  shots: ["quyuan-shot-language-lab", "quyuan-scene-blocking"],
  generate: ["QuYuan-seedance2-prompt", "quyuan-minimax-h3-prompt"],
  review: ["quyuan-shot-language-lab", "QuYuan-seedance2-prompt", "quyuan-minimax-h3-prompt"],
  cut: ["quyuan-shot-language-lab", "quyuan-sound-music-lab"],
};

function corsHeaders(request) {
  const origin = request.headers.origin;
  const allowedOrigin = origin && isAllowedOrigin(origin) ? origin : "http://localhost:3100";
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Headers": "Content-Type, X-Creative-OS, X-File-Name",
    "Access-Control-Allow-Methods": "GET, PUT, POST, PATCH, OPTIONS",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}

export function isAllowedOrigin(origin) {
  return Boolean(origin) && allowedOrigins.has(String(origin).toLowerCase());
}

function sendJson(response, request, statusCode, value) {
  response.writeHead(statusCode, {
    ...corsHeaders(request),
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(value));
}

function sendBridgeJson(response, statusCode, value) {
  response.writeHead(statusCode, {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, X-Creative-OS-Bridge",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(value));
}

async function readBody(request, maxBytes = 2_000_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("请求内容过大");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(request) {
  const body = await readBody(request);
  return JSON.parse(body.toString("utf8") || "{}");
}

function mergeRecordsById(stored = [], incoming = []) {
  const incomingById = new Map(incoming.map((item) => [item.id, item]));
  const storedIds = new Set(stored.map((item) => item.id));
  return [
    ...stored.map((item) => incomingById.has(item.id) ? { ...item, ...incomingById.get(item.id) } : item),
    ...incoming.filter((item) => !storedIds.has(item.id)),
  ];
}

export function mergeClientProjectWrite(stored, incoming) {
  const storedShots = new Map((stored.shots || []).map((shot) => [shot.id, shot]));
  const shots = (incoming.shots || []).map((shot) => {
    const current = storedShots.get(shot.id);
    return current ? { ...shot, takes: mergeRecordsById(current.takes || [], shot.takes || []) } : shot;
  });
  return {
    ...incoming,
    assets: mergeRecordsById(stored.assets || [], incoming.assets || []),
    generationJobs: stored.generationJobs || [],
    skillRuns: stored.skillRuns || [],
    exports: mergeRecordsById(stored.exports || [], incoming.exports || []),
    shots,
  };
}

function requireLocalWrite(request) {
  if (request.headers["x-creative-os"] !== "1") {
    const error = new Error("缺少本地写入确认头");
    error.statusCode = 403;
    throw error;
  }
  const origin = request.headers.origin;
  if (!isAllowedOrigin(origin)) {
    const error = new Error("来源不在本地允许列表中");
    error.statusCode = 403;
    throw error;
  }
}

async function commandStatus(command, args = ["--version"]) {
  try {
    const result = await execFileAsync(command, args, { timeout: 5000, maxBuffer: 1024 * 1024 });
    const raw = (result.stdout || result.stderr).trim();
    let version = raw.split("\n")[0];
    try {
      const parsed = parseDreaminaJson(result.stdout, result.stderr);
      version = parsed.version || parsed.commit || version;
    } catch {
      // Most commands return a plain version line rather than JSON.
    }
    return { available: true, version };
  } catch (error) {
    return { available: false, version: null, error: String(error.message || error).slice(0, 300) };
  }
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function execFileTracked(command, args, options, runId) {
  return new Promise((resolve, reject) => {
    const { input, ...execOptions } = options;
    const child = execFile(command, args, execOptions, (error, stdout, stderr) => {
      activeChildren.delete(runId);
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
        return;
      }
      resolve({ stdout, stderr });
    });
    activeChildren.set(runId, child);
    child.stdin.end(input === undefined ? undefined : input);
  });
}

function upsertRun(project, record) {
  const nextRun = { ...record, input: undefined };
  const exists = project.skillRuns.some((run) => run.id === record.id);
  return {
    ...project,
    skillRuns: exists
      ? project.skillRuns.map((run) => run.id === record.id ? { ...run, ...nextRun } : run)
      : [nextRun, ...project.skillRuns],
  };
}

async function parseSkill(folder) {
  const canonicalPath = path.join(CANONICAL_SKILLS, folder, "SKILL.md");
  const source = await readFile(canonicalPath, "utf8");
  const runtimePath = path.join(RUNTIME_SKILLS, folder, "SKILL.md");
  let runtimeHash = null;
  try {
    runtimeHash = hashBuffer(await readFile(runtimePath));
  } catch {
    runtimeHash = null;
  }
  const name = source.match(/^name:\s*["']?([^\n"']+)/m)?.[1]?.trim() || folder;
  const descriptionMatch = source.match(/^description:\s*(?:"([\s\S]*?)"|'([\s\S]*?)'|([^\n]+))/m);
  const description = (descriptionMatch?.[1] || descriptionMatch?.[2] || descriptionMatch?.[3] || "")
    .replace(/\s+/g, " ")
    .trim();
  const canonicalHash = hashBuffer(Buffer.from(source));
  return {
    id: folder,
    name,
    description,
    canonicalPath,
    canonicalHash,
    runtimePath,
    runtimeHash,
    status: runtimeHash === canonicalHash ? "synced" : runtimeHash ? "drift" : "missing",
    executionMode: folder === "quyuan-chat-image-router" ? "interactive-handoff" : "background",
    stages: Object.entries(stageSkills)
      .filter(([, ids]) => ids.includes(folder))
      .map(([stage]) => stage),
  };
}

async function listSkills() {
  const folders = new Set(Object.values(stageSkills).flat());
  const skills = [];
  for (const folder of folders) {
    try {
      skills.push(await parseSkill(folder));
    } catch (error) {
      skills.push({ id: folder, name: folder, status: "missing", error: error.message, stages: [] });
    }
  }
  return skills;
}

async function buildSkillBundle(skillPath, skillId) {
  const skillRoot = path.dirname(skillPath);
  const source = await readFile(skillPath, "utf8");
  const references = new Set();
  for (const match of source.matchAll(/(?:references|scripts)\/[a-zA-Z0-9._/-]+/g)) {
    references.add(match[0].replace(/[),.;:'"`]+$/g, ""));
  }
  const sections = ["<SKILL.md>\n" + source + "\n</SKILL.md>"];
  let totalBytes = Buffer.byteLength(source);
  for (const relative of references) {
    if (totalBytes >= 420000) break;
    try {
      const absolute = resolveInside(skillRoot, relative);
      const info = await stat(absolute);
      if (!info.isFile() || info.size > 160000) continue;
      const content = await readFile(absolute, "utf8");
      totalBytes += Buffer.byteLength(content);
      sections.push("<REFERENCE path=\"" + relative + "\">\n" + content + "\n</REFERENCE>");
    } catch {
      // Optional references that are absent or non-text do not block the run.
    }
  }
  if (skillId === "QuYuan-creative-brainstorm") {
    for (const absolute of CREATIVE_LIBRARY_FILES) {
      if (totalBytes >= 420000) break;
      try {
        const info = await stat(absolute);
        if (!info.isFile() || info.size > 160000 || totalBytes + info.size > 420000) continue;
        const content = await readFile(absolute, "utf8");
        totalBytes += Buffer.byteLength(content);
        sections.push("<CREATIVE_LIBRARY path=\"" + absolute + "\">\n" + content + "\n</CREATIVE_LIBRARY>");
      } catch {
        // The exact approved library list is additive; an absent optional file does not crash unrelated runs.
      }
    }
  }
  return sections.join("\n\n");
}

function outputContract(skillId, stage) {
  if (stage !== "intake" || skillId !== "QuYuan-creative-brainstorm") return "";
  return [
    "本次是创意入口的结构化生成。在 Skill 规定的内部大量发散和对抗审查后，最终恰好交付 2 个方向：一个“野生脑洞版”，一个“商业落地版”。",
    "artifacts 必须恰好有 2 项，不得混入其他 artifact。每项 type 必须是 creative-direction，title 为方向名称。",
    "每项 artifacts.content 必须是可直接 JSON.parse 的纯 JSON 字符串，不要 Markdown 代码栏，不要前后解释。",
    '每个 content 必须包含键：{"directionType":"野生脑洞版|商业落地版","coreConcept":"","logline":"","productRole":"","worldChange":"","visualAnchor":"","emotionalPromise":"","storyArc":"","variableAxis":"","styleKeywords":[""],"typeTags":[""],"feasibility":"","prompt":""}。',
    "按导演可判断的语言填满所有字段。视频项目的 typeTags 必须来自内嵌的广告视频创意类型体系，只选 2-4 个与当前项目真正匹配的标签；不得出现与 aspectRatio 矛盾的横竖屏标签，非品牌项目不得误用产品英雄化、利益导出等品牌标签。非品牌项目可将 productRole 解释为主体或核心元素在世界中的作用。",
  ].join("\n");
}

async function saveAsset(request, url, projectId) {
  requireLocalWrite(request);
  const fileName = decodeURIComponent(url.searchParams.get("name") || request.headers["x-file-name"] || "asset.bin");
  const kind = safeId(url.searchParams.get("kind") || "references", "references");
  const logicalId = safeId(url.searchParams.get("logicalId") || path.parse(fileName).name, "asset");
  const shotId = url.searchParams.get("shotId") ? safeId(url.searchParams.get("shotId")) : null;
  const entityId = url.searchParams.get("entityId") ? safeId(url.searchParams.get("entityId")) : null;
  const body = await readBody(request, 1_500_000_000);
  if (!body.length) throw new Error("上传文件为空");
  const { root, project } = await ensureProject(projectId);
  if (entityId && !project.settings.some((setting) => setting.id === entityId)) throw new Error("要绑定的设定对象不存在");
  const versions = project.assets.filter((asset) => asset.logicalId === logicalId);
  const version = versions.length + 1;
  const extension = path.extname(fileName).replace(/[^a-zA-Z0-9.]/g, "").slice(0, 10) || ".bin";
  const relativePath = path.join("assets", kind, logicalId + "-v" + String(version).padStart(2, "0") + extension);
  const absolutePath = resolveInside(root, relativePath);
  await mkdir(path.dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, body);
  const media = kind === "take"
    ? await probeMedia(absolutePath).catch((error) => ({
        checkedAt: new Date().toISOString(),
        status: "unverified",
        video: { present: false },
        audio: { present: false, status: "unverified" },
        warnings: ["媒体质检失败：" + String(error.message || error)],
      }))
    : null;
  const asset = {
    id: logicalId + ":v" + String(version).padStart(2, "0"),
    logicalId,
    version,
    name: fileName,
    kind,
    shotId,
    entityId,
    relativePath,
    size: body.length,
    sha256: hashBuffer(body),
    source: "local-import",
    ...(media ? { media } : {}),
    locked: false,
    createdAt: new Date().toISOString(),
  };
  project.assets.push(asset);
  if (entityId) {
    project.settings = project.settings.map((setting) => setting.id === entityId ? {
      ...setting,
      assetLogicalIds: [...new Set([...setting.assetLogicalIds, logicalId])],
      primaryLogicalId: setting.primaryLogicalId || logicalId,
      sourceAssetId: setting.sourceAssetId || asset.id,
      updatedAt: new Date().toISOString(),
    } : setting);
  }
  if (kind !== "take" && shotId) {
    project.shots = project.shots.map((shot) => shot.id === shotId ? {
      ...shot,
      requiredAssets: shot.requiredAssets.includes(logicalId) ? shot.requiredAssets : [...shot.requiredAssets, logicalId],
      stale: Boolean(shot.prompt) || shot.stale,
    } : shot);
  }
  if (version > 1) {
    project.shots = project.shots.map((shot) => ({
      ...shot,
      stale: shot.requiredAssets.includes(logicalId) ? true : shot.stale,
    }));
  }
  if (kind === "take" && shotId) {
    project.shots = project.shots.map((shot) =>
      shot.id === shotId
        ? {
            ...shot,
            status: "review",
            takes: [
              ...shot.takes,
              {
                id: asset.id,
                assetId: asset.id,
                name: fileName,
                relativePath,
                inPoint: 0,
                outPoint: shot.duration,
                score: 0,
                verdict: "pending",
                note: "",
                media,
              },
            ],
          }
        : shot,
    );
    const pendingJobs = project.generationJobs
      .filter((job) => job.shotId === shotId && job.status !== "imported")
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    if (pendingJobs[0]) {
      const now = new Date().toISOString();
      project.generationJobs = project.generationJobs.map((job) => job.id === pendingJobs[0].id ? {
        ...job,
        status: "imported",
        progress: 100,
        importedAssetId: asset.id,
        checklist: { ...job.checklist, resultDownloaded: true },
        updatedAt: now,
        events: [...job.events, { status: "imported", at: now, note: "Take 已回填项目" }],
      } : job);
    }
  }
  const saved = await writeProject(project);
  return { asset, project: saved };
}

async function importLibraryAsset(projectId, payload = {}) {
  const sourceProjectId = safeId(payload.sourceProjectId || "quick-lab");
  if (sourceProjectId === safeId(projectId)) throw new Error("资源已在当前工作区");
  const [{ root: sourceRoot, project: sourceProject }, { root, project }] = await Promise.all([
    ensureProject(sourceProjectId),
    ensureProject(projectId),
  ]);
  const sourceAsset = sourceProject.assets.find((asset) => asset.id === String(payload.assetId || ""));
  if (!sourceAsset || sourceAsset.kind === "take") throw new Error("全局资源不存在或不可导入");
  const entityId = payload.entityId ? safeId(payload.entityId) : null;
  const shotId = payload.shotId ? safeId(payload.shotId) : null;
  if (entityId && !project.settings.some((setting) => setting.id === entityId)) throw new Error("目标设定不存在");
  if (shotId && !project.shots.some((shot) => shot.id === shotId)) throw new Error("目标镜头不存在");
  const logicalId = safeId(payload.logicalId || sourceAsset.logicalId, "library-asset");
  const version = project.assets.filter((asset) => asset.logicalId === logicalId).length + 1;
  const extension = path.extname(sourceAsset.relativePath).replace(/[^a-zA-Z0-9.]/g, "").slice(0, 10) || ".bin";
  const relativePath = path.join("assets", sourceAsset.kind || "references", logicalId + "-v" + String(version).padStart(2, "0") + extension);
  const absolutePath = resolveInside(root, relativePath);
  await mkdir(path.dirname(absolutePath), { recursive: true });
  const storageMode = await linkOrCopy(resolveInside(sourceRoot, sourceAsset.relativePath), absolutePath);
  const body = await readFile(absolutePath);
  const now = new Date().toISOString();
  const asset = {
    ...sourceAsset,
    id: logicalId + ":v" + String(version).padStart(2, "0"),
    logicalId,
    version,
    name: sourceAsset.name,
    shotId,
    entityId,
    relativePath,
    size: body.length,
    sha256: hashBuffer(body),
    source: "global-library:" + sourceProjectId,
    locked: true,
    metadata: { ...(sourceAsset.metadata || {}), importedFrom: { projectId: sourceProjectId, assetId: sourceAsset.id, storageMode } },
    createdAt: now,
  };
  project.assets = [...project.assets.map((item) => item.logicalId === logicalId ? { ...item, locked: false } : item), asset];
  if (entityId) project.settings = project.settings.map((setting) => setting.id === entityId ? {
    ...setting,
    assetLogicalIds: [...new Set([...setting.assetLogicalIds, logicalId])],
    primaryLogicalId: payload.setMain || !setting.primaryLogicalId ? logicalId : setting.primaryLogicalId,
    sourceAssetId: payload.setMain || !setting.sourceAssetId ? asset.id : setting.sourceAssetId,
    updatedAt: now,
  } : setting);
  if (shotId) project.shots = project.shots.map((shot) => shot.id === shotId ? { ...shot, requiredAssets: [...new Set([...shot.requiredAssets, logicalId])], stale: Boolean(shot.prompt) || shot.stale } : shot);
  return { project: await writeProject(project), asset };
}

export function effectiveShotRequirements(project, shot) {
  const scene = project.structureMode === "scene-based"
    ? project.productionScenes.find((item) => item.id === shot.sceneId)
    : null;
  const entityIds = [...new Set([...(scene?.requiredEntityIds || []), ...(shot.requiredEntityIds || [])])];
  const entityRequirements = entityIds.flatMap((entityId) => {
    const entity = project.settings.find((item) => item.id === entityId && item.active !== false);
    if (!entity) return [];
    const logicalId = entity.primaryLogicalId || entity.assetLogicalIds?.[0];
    return logicalId ? [{ logicalId, entityId, role: entity.type, inheritedFrom: scene?.requiredEntityIds?.includes(entityId) ? "scene" : "shot" }] : [];
  });
  const directRequirements = (shot.requiredAssets || []).map((logicalId) => ({ logicalId, entityId: null, role: "direct-reference", inheritedFrom: "shot" }));
  return [...entityRequirements, ...directRequirements].filter((item, index, all) => all.findIndex((candidate) => candidate.logicalId === item.logicalId) === index);
}

export function selectedShotAssets(project, shot) {
  const selected = effectiveShotRequirements(project, shot).flatMap((requirement) => {
    const { logicalId } = requirement;
    const versions = project.assets
      .filter((asset) => asset.logicalId === logicalId)
      .sort((a, b) => b.version - a.version);
    const asset = versions.find((item) => item.locked) || versions[0];
    return asset ? [{ ...asset, referenceRole: requirement.role, inheritedFrom: requirement.inheritedFrom, referenceEntityId: requirement.entityId }] : [];
  });
  if (shot.continuityAssetId) {
    const continuity = project.assets.find((asset) => asset.id === shot.continuityAssetId);
    if (continuity) return [continuity, ...selected.filter((asset) => asset.id !== continuity.id)];
  }
  return selected;
}

function generationHandoff(project, root, job) {
  const shot = project.shots.find((item) => item.id === job.shotId);
  if (!shot) throw new Error("生成任务对应的镜头不存在");
  const assets = selectedShotAssets(project, shot);
  return {
    schemaVersion: 1,
    job,
    project: {
      id: project.id,
      title: project.title,
      aspectRatio: project.aspectRatio,
      visualBible: project.bible,
    },
    shot: {
      id: shot.id,
      title: shot.title,
      duration: shot.duration,
      model: shot.model,
      prompt: job.promptSnapshot || shot.prompt,
      continuityIn: shot.continuityIn,
      continuityOut: shot.continuityOut,
    },
    uploadAssets: assets.map((asset, index) => ({
      order: index + 1,
      id: asset.id,
      logicalId: asset.logicalId,
      name: asset.name,
      relativePath: asset.relativePath,
      absolutePath: resolveInside(root, asset.relativePath),
      continuityFrame: asset.id === shot.continuityAssetId,
      role: asset.referenceRole || "direct-reference",
      entityId: asset.referenceEntityId || asset.entityId || null,
      inheritedFrom: asset.inheritedFrom || "shot",
    })),
    supervisedChecks: [
      "只操作页面上可见的上传控件；如果同名控件有多个，忽略隐藏项。",
      "设置时长后关闭参数浮层，再点击提交。",
      "只有看到排队、进度百分比或生成中状态，才记录为已提交。",
      "生成完成后先核对时长、分辨率和音轨，再回填 Take。",
    ],
  };
}

async function createGenerationJob(projectId, payload = {}) {
  const { root, project } = await ensureProject(projectId);
  const shot = project.shots.find((item) => item.id === safeId(payload.shotId || ""));
  if (!shot) throw new Error("请选择有效镜头");
  if (!shot.prompt) throw new Error("当前镜头还没有可提交 Prompt");
  const assets = selectedShotAssets(project, shot);
  const selectedModel = getModel(shot.model, "video");
  const now = new Date().toISOString();
  const mode = payload.mode === "browser-member" ? "browser-member" : payload.mode === "manual-member" ? "manual-member" : payload.mode === "cli" ? "cli" : "supervised-web";
  if (["browser-member", "manual-member"].includes(mode) && selectedModel.provider !== "hailuo") throw new Error("当前模型不属于海螺会员网页桥接通道");
  if (mode === "browser-member" && selectedModel.execution !== "browser-member") throw new Error("当前海螺模型不支持浏览器自动桥接");
  if (mode === "supervised-web" && selectedModel.provider !== "dreamina") throw new Error("网页交接当前只支持 Dreamina 模型");
  if (["supervised-web", "manual-member", "browser-member"].includes(mode) && !assets.length && !selectedModel.modes.includes("text")) throw new Error("当前镜头还没有可上传的引用资产");
  const attempt = project.generationJobs.filter((job) => job.targetType === "take" && job.shotId === shot.id && job.mode === mode).length + 1;
  const job = {
    id: newRunId("generation"),
    shotId: shot.id,
    targetType: "take",
    logicalId: null,
    assetKind: null,
    platform: selectedModel.provider,
    provider: selectedModel.provider === "hailuo" ? "海螺会员网页" : selectedModel.provider === "pixverse" ? "PixVerse CLI" : selectedModel.provider === "higgsfield" ? "Higgsfield CLI · 积分计费" : mode === "supervised-web" ? "即梦 Dreamina 网页" : "即梦 Dreamina CLI",
    model: shot.model,
    mode,
    source: mode,
    status: "ready",
    progress: 0,
    attempt,
    sourceAssetIds: assets.map((asset) => asset.id),
    promptSnapshot: shot.prompt,
    settings: { duration: shot.duration, aspectRatio: project.aspectRatio, resolution: shot.quality, count: 1 },
    checklist: { assetUploaded: false, parametersConfirmed: false, submitted: false, resultDownloaded: false },
    importedAssetId: null,
    importedAssetIds: [],
    submitId: null,
    externalIds: [],
    cliTaskType: null,
    modelVersion: null,
    resultPaths: [],
    creditCount: null,
    retryOf: payload.retryOf || null,
    error: "",
    events: [{ status: "ready", at: now, note: mode === "cli" ? "CLI 自动任务已排队" : mode === "browser-member" ? "海螺会员任务已生成，等待 2.0 浏览器伴侣自动上传、填参并提交" : mode === "manual-member" ? "海螺会员任务包已生成，等待本人在网页提交并导回结果" : "任务包已生成，等待网页提交" }],
    createdAt: now,
    updatedAt: now,
  };
  project.generationJobs.unshift(job);
  const saved = await writeProject(project);
  return { project: saved, job, handoff: mode === "browser-member" ? browserTaskHandoff(projectId, job) : mode === "manual-member" ? manualMemberHandoff(saved, root, job) : generationHandoff(saved, root, job) };
}

export function buildImageGenerationJob(project, payload = {}, batchId = null) {
  const selectedModel = getModel(String(payload.model || ""), "image");
  const browserUnlimited = selectedModel.execution === "browser-unlimited";
  const browserMember = selectedModel.execution === "browser-member";
  const manualMember = selectedModel.execution === "manual-member";
  const prompt = String(payload.prompt || "").trim();
  if (!prompt) throw new Error("请先填写图片 Prompt");
  const quality = String(payload.quality || selectedModel.qualities[0]).toLowerCase();
  const aspectRatio = String(payload.aspectRatio || project.aspectRatio || selectedModel.ratios[0]);
  const count = Math.max(1, Math.min(4, Number(payload.count) || 1));
  if (!selectedModel.qualities.includes(quality)) throw new Error(selectedModel.label + " 不支持 " + quality);
  if (!selectedModel.ratios.includes(aspectRatio)) throw new Error(selectedModel.label + " 不支持 " + aspectRatio);
  const sourceAssetIds = Array.isArray(payload.sourceAssetIds) ? payload.sourceAssetIds.map(String) : [];
  const selectedAssets = sourceAssetIds.map((id) => project.assets.find((asset) => asset.id === id)).filter(Boolean);
  if (selectedAssets.length !== sourceAssetIds.length) throw new Error("部分参考资产不属于当前项目");
  if (selectedAssets.some((asset) => !/\.(png|jpe?g|webp|gif|bmp)$/i.test(asset.relativePath))) throw new Error("图片生成只能引用图片资产");
  if (selectedAssets.length > selectedModel.maxReferences) throw new Error(selectedModel.label + " 最多支持 " + selectedModel.maxReferences + " 张参考图");
  const targetShotId = payload.targetShotId ? safeId(payload.targetShotId) : null;
  const targetShot = targetShotId ? project.shots.find((shot) => shot.id === targetShotId) : null;
  if (targetShotId && !targetShot) throw new Error("生成结果要关联的镜头不存在");
  const targetEntityId = payload.targetEntityId ? safeId(payload.targetEntityId) : null;
  const targetEntity = targetEntityId ? project.settings.find((setting) => setting.id === targetEntityId) : null;
  if (targetEntityId && !targetEntity) throw new Error("生成结果要关联的设定对象不存在");
  const now = new Date().toISOString();
  const logicalId = safeId(payload.logicalId || payload.assetKind || "storyboard", "storyboard");
  return {
    id: newRunId("image-generation"),
    batchId,
    comparisonBatchId: payload.comparisonBatchId || null,
    shotId: targetShot?.id || null,
    targetType: "asset",
    logicalId,
    assetKind: safeId(payload.assetKind || "styleframe", "styleframe"),
    entityId: targetEntity?.id || null,
    platform: selectedModel.provider,
    provider: selectedModel.provider === "hailuo" ? "海螺会员网页" : selectedModel.provider === "pixverse" ? "PixVerse CLI" : selectedModel.provider === "higgsfield" ? browserUnlimited ? "Higgsfield 网页 Unlimited" : "Higgsfield CLI · 积分计费" : "即梦 Dreamina CLI",
    model: selectedModel.key,
    mode: browserUnlimited ? "browser-unlimited" : browserMember ? "browser-member" : manualMember ? "manual-member" : "cli",
    source: browserUnlimited ? "browser-unlimited" : browserMember ? "browser-member" : manualMember ? "manual-member" : "cli",
    status: "ready",
    progress: 0,
    attempt: project.generationJobs.filter((item) => item.targetType === "asset" && item.logicalId === logicalId).length + 1,
    sourceAssetIds,
    promptSnapshot: prompt,
    settings: { duration: 0, aspectRatio, resolution: quality, count },
    checklist: { assetUploaded: false, parametersConfirmed: false, submitted: false, resultDownloaded: false },
    importedAssetId: null,
    importedAssetIds: [],
    submitId: null,
    externalIds: [],
    cliTaskType: null,
    modelVersion: null,
    resultPaths: [],
    creditCount: null,
    retryOf: payload.retryOf || null,
    error: "",
    events: [{ status: "ready", at: now, note: browserUnlimited ? selectedModel.label + " 网页 Unlimited 任务等待浏览器桥接" : browserMember ? selectedModel.label + " 等待 2.0 浏览器伴侣自动上传、填参并提交" : manualMember ? selectedModel.label + " 任务包已生成，等待本人在海螺网页提交并导回结果" : selectedModel.label + " 图片任务已排队" }],
    createdAt: now,
    updatedAt: now,
  };
}

function browserTaskHandoff(projectId, job, options = {}) {
  if (!job || !["browser-unlimited", "browser-member"].includes(job.mode)) throw new Error("该任务不属于浏览器自动桥接通道");
  const external = new URL(job.platform === "hailuo"
    ? job.targetType === "take" ? "https://hailuoai.com/create/image-to-video" : "https://hailuoai.com/create/image-generation"
    : "https://higgsfield.ai/ai/image?model=nano-banana-pro");
  if (options.dryRun) external.searchParams.set("creativeOsDryRun", "1");
  const bridgePayload = Buffer.from(JSON.stringify({
    core: "http://127.0.0.1:" + PORT,
    projectId,
    jobId: job.id,
    token: BROWSER_BRIDGE_TOKEN,
    platform: job.platform,
    launchUrl: external.toString(),
  })).toString("base64url");
  return {
    jobId: job.id,
    provider: job.platform === "hailuo" ? "海螺会员网页" : "Higgsfield 网页 Unlimited",
    execution: job.mode,
    launchUrl: external.toString(),
    bootstrapUrl: "http://127.0.0.1:" + PORT + "/browser-bridge/start#creative-os=" + bridgePayload,
  };
}

export function manualMemberHandoff(project, root, job) {
  if (!job || job.mode !== "manual-member" || job.platform !== "hailuo") throw new Error("该任务不是海螺会员网页任务");
  const assets = job.targetType === "take"
    ? selectedShotAssets(project, project.shots.find((item) => item.id === job.shotId) || {})
    : (job.sourceAssetIds || []).map((assetId) => project.assets.find((asset) => asset.id === assetId)).filter(Boolean);
  return {
    schemaVersion: 1,
    jobId: job.id,
    platform: "hailuo",
    execution: "manual-member",
    launchUrl: job.targetType === "take" ? "https://hailuoai.com/video" : "https://hailuoai.com/create/image-generation",
    prompt: job.promptSnapshot,
    settings: job.settings,
    references: assets.map((asset, index) => ({
      order: index + 1,
      id: asset.id,
      name: asset.name,
      relativePath: asset.relativePath,
      absolutePath: resolveInside(root, asset.relativePath),
    })),
    checks: [
      "由本人在海螺会员网页完成登录、模型选择、文件上传和提交。",
      "上传参考图后重新核对比例与分辨率；页面实际支持上限优先于本地目录快照。",
      "确认生成完成并下载原文件后，再导回当前任务；OS 不读取账号凭证或网页历史。",
    ],
  };
}

async function openBrowserHandoff(projectId, job, options = {}) {
  const browserHandoff = browserTaskHandoff(projectId, job, options);
  try {
    const custom = process.env.CREATIVE_OS_BROWSER_COMMAND;
    if (custom) {
      await execFileAsync(custom, [browserHandoff.bootstrapUrl], { timeout: 5000, maxBuffer: 1024 * 1024 });
    } else if (process.platform === "darwin") {
      await execFileAsync("open", ["-b", "com.google.Chrome", browserHandoff.bootstrapUrl], { timeout: 5000, maxBuffer: 1024 * 1024 });
    } else if (process.platform === "win32") {
      await execFileAsync("cmd", ["/c", "start", "", browserHandoff.bootstrapUrl], { timeout: 5000, maxBuffer: 1024 * 1024 });
    } else {
      await execFileAsync("xdg-open", [browserHandoff.bootstrapUrl], { timeout: 5000, maxBuffer: 1024 * 1024 });
    }
    return { launched: true, browserHandoff, error: "" };
  } catch (error) {
    return { launched: false, browserHandoff, error: String(error.message || error).slice(0, 500) };
  }
}

function bridgeTokenValid(request, url) {
  const supplied = request.headers["x-creative-os-bridge"] || url.searchParams.get("token");
  return typeof supplied === "string" && supplied.length === BROWSER_BRIDGE_TOKEN.length && supplied === BROWSER_BRIDGE_TOKEN;
}

async function browserHandoffManifest(projectId, jobId) {
  const { project } = await ensureProject(projectId);
  const job = project.generationJobs.find((item) => item.id === jobId && ["browser-unlimited", "browser-member"].includes(item.mode));
  if (!job) throw new Error("浏览器桥接任务不存在");
  const references = job.sourceAssetIds.map((assetId) => project.assets.find((asset) => asset.id === assetId)).filter(Boolean).map((asset) => ({
    id: asset.id,
    name: asset.name,
    mimeType: mimeType(asset.relativePath),
    url: "http://127.0.0.1:" + PORT + "/api/browser-handoffs/" + encodeURIComponent(projectId) + "/" + encodeURIComponent(jobId) + "/references/" + encodeURIComponent(asset.id) + "?token=" + encodeURIComponent(BROWSER_BRIDGE_TOKEN),
  }));
  return {
    id: job.id,
    projectId,
    status: job.status,
    createdAt: job.createdAt,
    platform: job.platform,
    kind: job.targetType === "take" ? "video" : "image",
    model: job.platform === "hailuo" ? job.targetType === "take" ? "MiniMax H3" : "全能图片Pro" : "nano-banana-pro",
    prompt: job.promptSnapshot,
    quality: job.settings.resolution.toUpperCase(),
    aspectRatio: job.settings.aspectRatio,
    duration: Number(job.settings.duration || 0),
    count: job.settings.count,
    references,
    unlimitedRequired: job.mode === "browser-unlimited",
    membershipRequired: job.mode === "browser-member",
    resultCallback: "http://127.0.0.1:" + PORT + "/api/browser-handoffs/" + encodeURIComponent(projectId) + "/" + encodeURIComponent(jobId),
    platformDownloadCallback: "http://127.0.0.1:" + PORT + "/api/browser-handoffs/" + encodeURIComponent(projectId) + "/" + encodeURIComponent(jobId) + "/platform-downloads",
  };
}

async function saveHailuoPlatformDownload(request, url, projectId, jobId, rawIndex) {
  if (request.headers["x-hailuo-download-action"] !== "platform-button") throw new Error("海螺结果必须由平台下载按钮取得");
  const { root, project } = await ensureProject(projectId);
  const job = project.generationJobs.find((item) => item.id === jobId && item.platform === "hailuo" && item.mode === "browser-member");
  if (!job) throw new Error("海螺会员浏览器任务不存在");
  const index = Number(rawIndex);
  const limit = job.targetType === "take" ? 1 : Math.max(1, Math.min(4, Number(job.settings?.count || 1)));
  if (!Number.isInteger(index) || index < 1 || index > limit) throw new Error("海螺下载序号无效");
  const fileName = decodeURIComponent(url.searchParams.get("name") || request.headers["x-file-name"] || "");
  const extension = path.extname(fileName).toLowerCase();
  const allowed = job.targetType === "take" ? new Set([".mp4", ".mov", ".m4v", ".webm"]) : new Set([".png", ".jpg", ".jpeg", ".webp"]);
  if (!allowed.has(extension)) throw new Error(job.targetType === "take" ? "平台下载结果不是支持的视频格式" : "平台下载结果不是支持的图片格式");
  const body = await readBody(request, 1_500_000_000);
  if (!body.length) throw new Error("海螺平台下载文件为空");
  if (jobSourceHashes(project, job).has(hashBuffer(body))) throw new Error("平台下载文件与输入参考图完全相同，已阻止回填");
  const resultRoot = resolveInside(root, "runs", jobId, "hailuo-platform-downloads");
  await mkdir(resultRoot, { recursive: true });
  const receipt = "result-" + String(index).padStart(2, "0") + extension;
  const destination = path.join(resultRoot, receipt);
  await writeFile(destination, body);
  return { receipt, size: body.length, sha256: hashBuffer(body), source: "hailuo-platform-download-button" };
}

function trustedHiggsfieldResultUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (url.hostname === "higgsfield.ai" || url.hostname.endsWith(".higgsfield.ai") || url.hostname.endsWith(".cloudfront.net"));
  } catch {
    return false;
  }
}

function higgsfieldResultExternalId(value) {
  try {
    const filename = path.basename(new URL(value).pathname);
    return filename.match(/^hf_\d+_([0-9a-f-]{36})\.png$/i)?.[1] || null;
  } catch {
    return null;
  }
}

async function updateBrowserHandoff(projectId, jobId, payload = {}) {
  const current = await ensureProject(projectId);
  const currentJob = current.project.generationJobs.find((item) => item.id === jobId && ["browser-unlimited", "browser-member"].includes(item.mode));
  if (!currentJob) throw new Error("浏览器桥接任务不存在");
  const platformLabel = currentJob.platform === "hailuo" ? "海螺会员网页" : "Higgsfield 网页 Unlimited";
  const status = String(payload.status || "");
  if (status === "preparing") {
    return { project: await patchCliGenerationJob(projectId, jobId, { status: "uploading", progress: 5, error: "" }, platformLabel + "：浏览器伴侣正在上传参考素材并填写参数") };
  }
  if (status === "prepared") {
    return { project: await patchCliGenerationJob(projectId, jobId, {
      status: "uploading",
      progress: 18,
      error: "",
      checklist: { assetUploaded: true, parametersConfirmed: true, submitted: false, resultDownloaded: false },
    }, platformLabel + "素材已上传并稳定，参数已确认；准备单次提交") };
  }
  if (status === "submitted") {
    return { project: await patchCliGenerationJob(projectId, jobId, {
      status: "rendering",
      progress: 25,
      error: "",
      checklist: { assetUploaded: true, parametersConfirmed: true, submitted: true, resultDownloaded: false },
    }, platformLabel + " 已提交，正在等待结果") };
  }
  if (status === "awaiting-manual-submit") {
    return { project: await patchCliGenerationJob(projectId, jobId, {
      status: "ready",
      progress: 15,
      error: "",
      checklist: { ...currentJob.checklist, submitted: false, resultDownloaded: false },
    }, platformLabel + "参数已就绪；自动点击未到达平台，等待本人在当前页面只点击一次创作") };
  }
  if (status === "submission-pending") {
    return { project: await patchCliGenerationJob(projectId, jobId, {
      status: "uploading",
      progress: 20,
      error: "",
      checklist: { ...currentJob.checklist, submitted: false, resultDownloaded: false },
    }, platformLabel + "已收到页面点击，但平台尚未返回任务回执；保持监听并禁止自动重试") };
  }
  if (status === "failed") {
    return { project: await patchCliGenerationJob(projectId, jobId, { status: "failed", error: String(payload.error || platformLabel + "桥接失败").slice(0, 1000) }, platformLabel + "桥接失败") };
  }
  if (status === "validated") {
    return { project: await patchCliGenerationJob(projectId, jobId, {
      status: "ready",
      progress: 0,
      error: "",
      checklist: { assetUploaded: true, parametersConfirmed: true, submitted: false, resultDownloaded: false },
    }, platformLabel + "无扣费联调通过：素材、Prompt 与参数已就绪，未点击提交") };
  }
  if (status !== "completed") throw new Error("网页桥接状态无效");
  const { root } = current;
  let resultUrls = [];
  let downloadedPaths = [];
  if (currentJob.platform === "hailuo") {
    const receipts = (Array.isArray(payload.downloadReceipts) ? payload.downloadReceipts : [])
      .map(String)
      .filter((value) => /^result-\d{2}\.(png|jpe?g|webp|mp4|mov|m4v|webm)$/i.test(value))
      .slice(0, currentJob.targetType === "take" ? 1 : 4);
    if (!receipts.length) throw new Error("海螺结果尚未通过平台下载按钮取得，已阻止带水印预览回填");
    if (currentJob.status === "imported" && (currentJob.importedAssetId || currentJob.importedAssetIds?.length)) {
      await rejectImportedAssets(projectId, jobId, "browser-watermarked-preview-replaced");
    }
    const resultRoot = resolveInside(root, "runs", jobId, "hailuo-platform-downloads");
    downloadedPaths = receipts.map((receipt) => resolveInside(resultRoot, receipt));
    await Promise.all(downloadedPaths.map((file) => stat(file)));
  } else {
    resultUrls = (Array.isArray(payload.resultUrls) ? payload.resultUrls : [payload.resultUrl])
      .map(String)
      .filter(trustedHiggsfieldResultUrl)
      .slice(0, currentJob.targetType === "take" ? 1 : 4);
    if (!resultUrls.length) throw new Error(platformLabel + "没有返回可信的结果地址");
    if (currentJob.status === "imported" && (currentJob.importedAssetId || currentJob.importedAssetIds?.length)) {
      if (!jobImportedOnlySourceEchoes(current.project, currentJob)) return { project: current.project };
      await rejectSourceEchoImports(projectId, jobId);
    }
    const resultRoot = resolveInside(root, "runs", jobId, currentJob.platform + "-browser-results");
    await mkdir(resultRoot, { recursive: true });
    downloadedPaths = await Promise.all(resultUrls.map(async (resultUrl, index) => {
      const destination = path.join(resultRoot, "result-" + String(index + 1).padStart(2, "0") + safeRemoteExtension(resultUrl, currentJob.targetType));
      return downloadBrowserResult(resultUrl, destination, platformLabel);
    }));
  }
  const refreshed = await ensureProject(projectId);
  const refreshedJob = refreshed.project.generationJobs.find((item) => item.id === jobId);
  const sourceHashes = jobSourceHashes(refreshed.project, refreshedJob);
  const verifiedPaths = [];
  for (const downloadedPath of downloadedPaths) {
    const digest = hashBuffer(await readFile(downloadedPath));
    const aspectValid = currentJob.targetType === "take" || await fileMatchesRequestedAspect(downloadedPath, currentJob.settings?.aspectRatio);
    if (!sourceHashes.has(digest) && aspectValid) verifiedPaths.push(downloadedPath);
  }
  if (!verifiedPaths.length) {
    await patchCliGenerationJob(projectId, jobId, {
      status: "failed",
      progress: 0,
      error: "网页返回的是输入参考图回显，未识别到真实生成结果",
      checklist: { assetUploaded: true, parametersConfirmed: true, submitted: true, resultDownloaded: false },
    }, platformLabel + "结果校验失败：返回文件与输入参考图相同，已阻止错误入库");
    throw new Error(platformLabel + "返回的是输入参考图回显，已阻止错误入库");
  }
  await patchCliGenerationJob(projectId, jobId, {
    status: "downloaded",
    progress: 95,
    externalIds: currentJob.platform === "higgsfield" ? resultUrls.map(higgsfieldResultExternalId).filter(Boolean) : [],
    resultAcquisition: currentJob.platform === "hailuo" ? "platform-download-button" : "trusted-result-url",
    checklist: { assetUploaded: true, parametersConfirmed: true, submitted: true, resultDownloaded: true },
  }, platformLabel + "结果已下载，正在写入项目");
  const accounting = currentJob.platform === "hailuo" ? { membership: true } : { credit_count: 0, unlimited: true };
  const project = currentJob.targetType === "take"
    ? await importGeneratedTake(projectId, jobId, verifiedPaths[0], accounting)
    : await importGeneratedImages(projectId, jobId, verifiedPaths, accounting);
  return { project };
}

function jobSourceHashes(project, job) {
  const sourceIds = new Set(job?.sourceAssetIds || []);
  return new Set((project.assets || []).filter((asset) => sourceIds.has(asset.id)).map((asset) => asset.sha256).filter(Boolean));
}

function jobImportedOnlySourceEchoes(project, job) {
  const importedIds = new Set(job?.importedAssetIds?.length ? job.importedAssetIds : job?.importedAssetId ? [job.importedAssetId] : []);
  if (!importedIds.size) return false;
  const imported = (project.assets || []).filter((asset) => importedIds.has(asset.id));
  const sourceHashes = jobSourceHashes(project, job);
  return imported.length === importedIds.size && imported.every((asset) => asset.sha256 && sourceHashes.has(asset.sha256));
}

function requestedAspectValue(value) {
  const [width, height] = String(value || "").split(":").map(Number);
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? width / height : null;
}

async function fileMatchesRequestedAspect(filePath, requested) {
  const expected = requestedAspectValue(requested);
  if (!expected) return true;
  try {
    const media = await probeMedia(filePath);
    const width = Number(media.video?.width);
    const height = Number(media.video?.height);
    if (!width || !height) return false;
    return Math.abs(width / height - expected) / expected <= 0.06;
  } catch {
    return false;
  }
}

async function jobImportedOnlyInvalidAspect(project, root, job) {
  if (job?.targetType === "take") return false;
  const importedIds = new Set(job?.importedAssetIds?.length ? job.importedAssetIds : job?.importedAssetId ? [job.importedAssetId] : []);
  const imported = (project.assets || []).filter((asset) => importedIds.has(asset.id));
  if (!imported.length || imported.length !== importedIds.size) return false;
  const checks = await Promise.all(imported.map((asset) => fileMatchesRequestedAspect(resolveInside(root, asset.relativePath), job.settings?.aspectRatio)));
  return checks.every((valid) => !valid);
}

async function rejectImportedAssets(projectId, jobId, reason = "browser-source-echo") {
  return mutateStoredProject(projectId, (project) => {
    const job = project.generationJobs.find((item) => item.id === jobId);
    if (!job) return project;
    const rejectedIds = job.importedAssetIds?.length ? job.importedAssetIds : [job.importedAssetId].filter(Boolean);
    if (!rejectedIds.length) return project;
    const now = new Date().toISOString();
    project.assets = project.assets.map((asset) => rejectedIds.includes(asset.id) ? {
      ...asset,
      locked: false,
      metadata: { ...asset.metadata, validationStatus: "rejected", rejectionReason: reason, rejectedAt: now },
    } : asset);
    project.generationJobs = project.generationJobs.map((item) => item.id === jobId ? {
      ...item,
      status: "downloaded",
      progress: 95,
      importedAssetId: null,
      importedAssetIds: [],
      resultPaths: [],
      rejectedImportedAssetIds: [...new Set([...(item.rejectedImportedAssetIds || []), ...rejectedIds])],
      error: "",
      updatedAt: now,
      events: [...item.events, { status: "downloaded", at: now, note: "检测到参考图回显；错误版本已标记为无效，等待真实平台结果回填" }],
    } : item);
    return project;
  });
}

async function rejectSourceEchoImports(projectId, jobId) {
  return rejectImportedAssets(projectId, jobId, "browser-source-echo");
}

async function createImageGenerationBatch(projectId, payload = {}) {
  const requests = Array.isArray(payload.requests) ? payload.requests : [];
  if (!requests.length) throw new Error("请至少选择一个图片模型");
  if (requests.length > 8) throw new Error("一次最多并行 8 个模型任务");
  const batchId = newRunId("image-batch");
  let jobs = [];
  const saved = await mutateStoredProject(projectId, (project) => {
    jobs = requests.map((request) => buildImageGenerationJob(project, { ...payload, ...request }, batchId));
    project.generationJobs.unshift(...jobs);
    return project;
  });
  const { root } = await ensureProject(projectId);
  return {
    project: saved,
    jobs,
    batchId,
    browserHandoffs: jobs.filter((job) => ["browser-unlimited", "browser-member"].includes(job.mode)).map((job) => browserTaskHandoff(projectId, job)),
    manualHandoffs: jobs.filter((job) => job.mode === "manual-member").map((job) => manualMemberHandoff(saved, root, job)),
  };
}

async function createImageGenerationJob(projectId, payload = {}) {
  const result = await createImageGenerationBatch(projectId, { ...payload, requests: [{ model: payload.model, quality: payload.quality }] });
  return { project: result.project, job: result.jobs[0], batchId: result.batchId };
}

async function createImageUpscaleJob(projectId, payload = {}) {
  const sourceAssetId = String(payload.assetId || "").trim();
  const resolution = String(payload.resolution || "4k").toLowerCase();
  if (!["2k", "4k", "8k"].includes(resolution)) throw new Error("即梦高清放大仅支持 2K、4K 或 8K");
  let job;
  const project = await mutateStoredProject(projectId, (current) => {
    const sourceAsset = current.assets.find((asset) => asset.id === sourceAssetId);
    if (!sourceAsset) throw new Error("要放大的图片资产不存在");
    if (!/\.(png|jpe?g|webp|gif|bmp)$/i.test(sourceAsset.relativePath)) throw new Error("即梦高清放大只支持图片资产");
    const now = new Date().toISOString();
    const sourceLogicalId = sourceAsset.logicalId || sourceAsset.id;
    const logicalId = safeId(`${sourceLogicalId}-${resolution}`, "upscaled-image");
    job = {
      id: newRunId("image-upscale"),
      batchId: null,
      shotId: sourceAsset.shotId || null,
      targetType: "asset",
      operation: "image-upscale",
      logicalId,
      assetKind: "upscale",
      entityId: sourceAsset.entityId || null,
      platform: "dreamina",
      provider: "即梦 Dreamina CLI · 高清放大",
      model: "dreamina:image-upscale",
      mode: "cli",
      source: "cli",
      status: "ready",
      progress: 0,
      attempt: current.generationJobs.filter((item) => item.operation === "image-upscale" && item.logicalId === logicalId).length + 1,
      sourceAssetIds: [sourceAsset.id],
      promptSnapshot: `高清放大 ${sourceAsset.name || sourceAsset.id} 至 ${resolution.toUpperCase()}`,
      settings: { duration: 0, aspectRatio: null, resolution, count: 1 },
      checklist: { assetUploaded: false, parametersConfirmed: true, submitted: false, resultDownloaded: false },
      importedAssetId: null,
      importedAssetIds: [],
      submitId: null,
      externalIds: [],
      cliTaskType: "image_upscale",
      modelVersion: "dreamina-upscale",
      resultPaths: [],
      creditCount: null,
      retryOf: payload.retryOf || null,
      error: "",
      events: [{ status: "ready", at: now, note: `即梦 ${resolution.toUpperCase()} 高清放大任务已排队，源图保留不覆盖` }],
      createdAt: now,
      updatedAt: now,
    };
    current.generationJobs.unshift(job);
    return current;
  });
  return { project, job };
}

async function importManualMemberResult(request, url, projectId, jobId) {
  requireLocalWrite(request);
  const { root, project } = await ensureProject(projectId);
  const job = project.generationJobs.find((item) => item.id === jobId);
  if (!job || !["manual-member", "browser-member"].includes(job.mode) || job.platform !== "hailuo") throw new Error("海螺会员任务不存在");
  const externalId = String(url.searchParams.get("externalId") || "").trim().slice(0, 200);
  const membershipBalance = String(url.searchParams.get("membershipBalance") || "").trim().slice(0, 80);
  const platformCostDisplay = String(url.searchParams.get("platformCostDisplay") || "").trim().slice(0, 80);
  const recoverInvalidAspect = url.searchParams.get("recoverInvalidAspect") === "1" && await jobImportedOnlyInvalidAspect(project, root, job);
  if (job.status === "imported" && !jobImportedOnlySourceEchoes(project, job) && !recoverInvalidAspect) {
    if (!externalId && !membershipBalance && !platformCostDisplay) return { project, job };
    const updated = await patchCliGenerationJob(projectId, jobId, {
      externalIds: externalId ? [externalId] : job.externalIds,
      membershipBalance: membershipBalance || job.membershipBalance || null,
      platformCostDisplay: platformCostDisplay || job.platformCostDisplay || null,
    }, "海螺会员网页作品号与页面计费显示已补充记录");
    return { project: updated, job: updated.generationJobs.find((item) => item.id === jobId) };
  }
  if (job.status === "imported") await rejectImportedAssets(projectId, jobId, recoverInvalidAspect ? "browser-result-aspect-mismatch" : "browser-source-echo");
  const fileName = decodeURIComponent(url.searchParams.get("name") || request.headers["x-file-name"] || (job.targetType === "take" ? "hailuo-result.mp4" : "hailuo-result.png"));
  const extension = path.extname(fileName).toLowerCase();
  const allowed = job.targetType === "take" ? new Set([".mp4", ".mov", ".m4v", ".webm"]) : new Set([".png", ".jpg", ".jpeg", ".webp"]);
  if (!allowed.has(extension)) throw new Error(job.targetType === "take" ? "请导入海螺下载的视频文件" : "请导入海螺下载的图片文件");
  const body = await readBody(request, 1_500_000_000);
  if (!body.length) throw new Error("导回文件为空");
  const sourceHashes = jobSourceHashes(project, job);
  if (sourceHashes.has(hashBuffer(body))) throw new Error("导回文件与输入参考图完全相同，已阻止错误入库");
  const resultRoot = resolveInside(root, "runs", jobId, "hailuo-member-results");
  await mkdir(resultRoot, { recursive: true });
  const destination = path.join(resultRoot, "result-01" + extension);
  await writeFile(destination, body);
  if (job.targetType !== "take" && !await fileMatchesRequestedAspect(destination, job.settings?.aspectRatio)) {
    throw new Error("导回图片画幅与任务设置不一致，已阻止错误入库");
  }
  await patchCliGenerationJob(projectId, jobId, {
    status: "downloaded",
    progress: 95,
    externalIds: externalId ? [externalId] : job.externalIds,
    membershipBalance: membershipBalance || job.membershipBalance || null,
    platformCostDisplay: platformCostDisplay || job.platformCostDisplay || null,
    checklist: { ...job.checklist, assetUploaded: Boolean(job.sourceAssetIds?.length), parametersConfirmed: true, submitted: true, resultDownloaded: true },
    error: "",
  }, "海螺会员网页结果已由本人导回，正在写入项目");
  const saved = job.targetType === "take"
    ? await importGeneratedTake(projectId, jobId, destination, { membership: true })
    : await importGeneratedImages(projectId, jobId, [destination], { membership: true });
  return { project: saved, job: saved.generationJobs.find((item) => item.id === jobId) };
}

async function updateGenerationJob(projectId, jobId, payload = {}) {
  const { project } = await ensureProject(projectId);
  const allowed = new Set(["ready", "uploading", "submitted", "rendering", "downloaded", "imported", "failed"]);
  const current = project.generationJobs.find((job) => job.id === jobId);
  if (!current) throw new Error("生成任务不存在");
  const status = allowed.has(payload.status) ? payload.status : current.status;
  let sourceAssetIds = current.sourceAssetIds;
  if (Array.isArray(payload.sourceAssetIds)) {
    const knownAssetIds = new Set(project.assets.map((asset) => asset.id));
    sourceAssetIds = [...new Set(payload.sourceAssetIds.map(String))].filter((assetId) => knownAssetIds.has(assetId)).slice(0, 9);
  }
  const now = new Date().toISOString();
  project.generationJobs = project.generationJobs.map((job) => job.id === jobId ? {
    ...job,
    status,
    sourceAssetIds,
    progress: Math.max(0, Math.min(100, Number(payload.progress) || (status === "imported" ? 100 : job.progress))),
    error: status === "failed" ? String(payload.error || "网页生成未完成，可重新排队") : "",
    checklist: { ...job.checklist, ...(payload.checklist || {}) },
    updatedAt: now,
    events: [...job.events, { status, at: now, note: String(payload.note || "状态已更新") }],
  } : job);
  return { project: await writeProject(project) };
}

async function retryGenerationJob(projectId, jobId) {
  const { project } = await ensureProject(projectId);
  const current = project.generationJobs.find((job) => job.id === jobId);
  if (!current) throw new Error("生成任务不存在");
  if (current.operation === "image-upscale") {
    return createImageUpscaleJob(projectId, {
      assetId: current.sourceAssetIds?.[0],
      resolution: current.settings?.resolution || "4k",
      retryOf: current.id,
    });
  }
  if (current.targetType === "asset") {
    return createImageGenerationJob(projectId, {
      model: current.model,
      prompt: current.promptSnapshot,
      quality: current.settings.resolution,
      aspectRatio: current.settings.aspectRatio,
      count: current.settings.count,
      logicalId: current.logicalId,
      assetKind: current.assetKind,
      sourceAssetIds: current.sourceAssetIds,
      targetShotId: current.shotId,
      targetEntityId: current.entityId,
      retryOf: current.id,
    });
  }
  return createGenerationJob(projectId, { shotId: current.shotId, mode: current.mode, retryOf: current.id });
}

const projectMutationQueues = new Map();

async function mutateStoredProject(projectId, mutator) {
  const previous = projectMutationQueues.get(projectId) || Promise.resolve();
  const task = previous.catch(() => {}).then(async () => {
    const { root, project } = await ensureProject(projectId);
    const next = await mutator(project, root);
    return writeProject(next || project);
  });
  projectMutationQueues.set(projectId, task);
  try {
    return await task;
  } finally {
    if (projectMutationQueues.get(projectId) === task) projectMutationQueues.delete(projectId);
  }
}

async function patchCliGenerationJob(projectId, jobId, patch, note) {
  return mutateStoredProject(projectId, (project) => {
    const current = project.generationJobs.find((job) => job.id === jobId);
    if (!current) throw new Error("生成任务不存在");
    const now = new Date().toISOString();
    project.generationJobs = project.generationJobs.map((job) => job.id === jobId ? {
      ...job,
      ...patch,
      updatedAt: now,
      events: [...job.events, { status: patch.status || job.status, at: now, note }],
    } : job);
    return project;
  });
}

async function importGeneratedTake(projectId, jobId, downloadedPath, resultOutput) {
  return mutateStoredProject(projectId, async (project, root) => {
    const job = project.generationJobs.find((item) => item.id === jobId);
    if (!job) throw new Error("生成任务不存在");
    if (job.importedAssetId) return project;
    const shot = project.shots.find((item) => item.id === job.shotId);
    if (!shot) throw new Error("生成任务对应的镜头不存在");
    const sourcePath = resolveInside(root, path.relative(root, path.resolve(downloadedPath)));
    await stat(sourcePath);
    const platformLabel = job.platform === "pixverse" ? "PixVerse" : job.platform === "higgsfield" ? "Higgsfield" : job.platform === "hailuo" ? "Hailuo" : "Dreamina";
    const channelLabel = ["manual-member", "browser-member"].includes(job.mode) ? "Member-Web" : job.mode === "browser-unlimited" ? "Unlimited-Web" : "CLI";
    const logicalId = shot.id + "-" + job.platform + "-take";
    const version = project.assets.filter((asset) => asset.logicalId === logicalId).length + 1;
    const extension = path.extname(sourcePath).replace(/[^a-zA-Z0-9.]/g, "").slice(0, 10) || ".mp4";
    const relativePath = path.join("assets", "take", logicalId + "-v" + String(version).padStart(2, "0") + extension);
    const absolutePath = resolveInside(root, relativePath);
    await mkdir(path.dirname(absolutePath), { recursive: true });
    await linkOrCopy(sourcePath, absolutePath);
    const body = await readFile(absolutePath);
    const media = await probeMedia(absolutePath);
    const now = new Date().toISOString();
    const asset = {
      id: logicalId + ":v" + String(version).padStart(2, "0"),
      logicalId,
      version,
      name: shot.id + "-" + platformLabel + "-" + channelLabel + "-Take" + extension,
      kind: "take",
      shotId: shot.id,
      relativePath,
      size: body.length,
      sha256: hashBuffer(body),
      source: job.mode === "browser-member" ? job.platform + "-browser-member" : job.mode === "manual-member" ? job.platform + "-member-web" : job.mode === "browser-unlimited" ? job.platform + "-browser-unlimited" : job.platform + "-cli",
      media,
      locked: false,
      metadata: { generationJobId: jobId, externalIds: job.externalIds, submitId: job.submitId, cliTaskType: job.cliTaskType, model: job.model, sourceAssetIds: [...(job.sourceAssetIds || [])], prompt: job.promptSnapshot, settings: job.settings, resultAcquisition: job.resultAcquisition || null },
      createdAt: now,
    };
    project.assets.push(asset);
    project.shots = project.shots.map((item) => item.id === shot.id ? {
      ...item,
      status: "review",
      takes: [...item.takes, {
        id: asset.id,
        assetId: asset.id,
        name: asset.name,
        relativePath,
        inPoint: 0,
        outPoint: Math.min(Number(item.duration), Number(media.duration) || Number(item.duration)),
        score: 0,
        verdict: "pending",
        note: job.mode === "browser-member" ? platformLabel + " 会员网页经浏览器伴侣自动生成并回填" : job.mode === "manual-member" ? platformLabel + " 会员网页生成后由本人导回" : platformLabel + " 自动生成并回填",
        media,
      }],
    } : item);
    project.generationJobs = project.generationJobs.map((item) => item.id === jobId ? {
      ...item,
      status: "imported",
      progress: 100,
      importedAssetId: asset.id,
      importedAssetIds: [asset.id],
      resultPaths: [relativePath],
      creditCount: Number.isFinite(Number(resultOutput.credit_count)) ? Number(resultOutput.credit_count) : item.creditCount,
      checklist: { ...item.checklist, resultDownloaded: true },
      error: "",
      updatedAt: now,
      events: [...item.events, { status: "imported", at: now, note: platformLabel + (job.mode === "browser-member" ? " 会员结果已由浏览器伴侣自动下载、质检并回填为 Take" : job.mode === "manual-member" ? " 会员结果已导回、质检并回填为 Take" : " 结果已下载、质检并回填为 Take") }],
    } : item);
    return project;
  });
}

export async function importGeneratedImages(projectId, jobId, downloadedPaths, resultOutput = {}) {
  return mutateStoredProject(projectId, async (project, root) => {
    const job = project.generationJobs.find((item) => item.id === jobId);
    if (!job) throw new Error("生成任务不存在");
    if (job.importedAssetIds?.length) return project;
    const imported = [];
    const now = new Date().toISOString();
    for (const [index, downloadedPath] of downloadedPaths.entries()) {
      const sourcePath = resolveInside(root, path.relative(root, path.resolve(downloadedPath)));
      await stat(sourcePath);
      const logicalId = downloadedPaths.length > 1 ? job.logicalId + "-" + String(index + 1).padStart(2, "0") : job.logicalId;
      const version = project.assets.filter((asset) => asset.logicalId === logicalId).length + 1;
      const extension = path.extname(sourcePath).replace(/[^a-zA-Z0-9.]/g, "").slice(0, 10) || ".png";
      const relativePath = path.join("assets", job.assetKind || "styleframe", logicalId + "-v" + String(version).padStart(2, "0") + extension);
      const absolutePath = resolveInside(root, relativePath);
      await mkdir(path.dirname(absolutePath), { recursive: true });
      await linkOrCopy(sourcePath, absolutePath);
      const body = await readFile(absolutePath);
      const asset = {
        id: logicalId + ":v" + String(version).padStart(2, "0"),
        logicalId,
        version,
        name: logicalId + "-" + job.platform + extension,
        kind: job.assetKind || "styleframe",
        shotId: job.shotId || null,
        entityId: job.entityId || null,
        relativePath,
        size: body.length,
        sha256: hashBuffer(body),
        source: job.mode === "browser-unlimited" ? job.platform + "-browser-unlimited" : job.mode === "browser-member" ? job.platform + "-browser-member" : job.mode === "manual-member" ? job.platform + "-member-web" : job.platform + "-cli",
        locked: Boolean(job.shotId),
        metadata: {
          generationJobId: jobId,
          externalId: job.externalIds?.[index] || job.submitId,
          sourceAssetIds: [...(job.sourceAssetIds || [])],
          model: job.model,
          prompt: job.promptSnapshot,
          settings: job.settings,
          resultAcquisition: job.resultAcquisition || null,
        },
        createdAt: now,
      };
      if (asset.locked) {
        project.assets = project.assets.map((item) => item.logicalId === logicalId ? { ...item, locked: false } : item);
      }
      project.assets.push(asset);
      imported.push(asset);
    }
    if (job.shotId) {
      const linkedLogicalIds = imported.map((asset) => asset.logicalId);
      project.shots = project.shots.map((shot) => shot.id === job.shotId ? {
        ...shot,
        requiredAssets: [...new Set([...shot.requiredAssets, ...linkedLogicalIds])],
        stale: Boolean(shot.prompt) || shot.stale,
      } : shot);
    }
    if (job.entityId) {
      const linkedLogicalIds = imported.map((asset) => asset.logicalId);
      project.settings = project.settings.map((setting) => setting.id === job.entityId ? {
        ...setting,
        assetLogicalIds: [...new Set([...setting.assetLogicalIds, ...linkedLogicalIds])],
        primaryLogicalId: imported[0]?.logicalId || setting.primaryLogicalId,
        sourceAssetId: imported[0]?.id || setting.sourceAssetId,
        updatedAt: now,
      } : setting);
    }
    project.generationJobs = project.generationJobs.map((item) => item.id === jobId ? {
      ...item,
      status: "imported",
      progress: 100,
      importedAssetId: imported[0]?.id || null,
      importedAssetIds: imported.map((asset) => asset.id),
      resultPaths: imported.map((asset) => asset.relativePath),
      creditCount: Number.isFinite(Number(resultOutput.credit_count)) ? Number(resultOutput.credit_count) : item.creditCount,
      checklist: { ...item.checklist, resultDownloaded: true },
      error: "",
      updatedAt: now,
      events: [...item.events, {
        status: "imported",
        at: now,
        note: imported.length + " 张图片已写入项目资产库" + (job.entityId ? "，已绑定设定 " + job.entityId : "") + (job.shotId ? "，已设为主版本并关联 " + job.shotId : ""),
      }],
    } : item);
    return project;
  });
}

async function executeDreaminaGeneration(projectId, jobId) {
  const runKey = "dreamina:" + jobId;
  try {
    let { root, project } = await ensureProject(projectId);
    let job = project.generationJobs.find((item) => item.id === jobId);
    if (!job || job.mode !== "cli" || job.platform !== "dreamina" || job.status === "imported") return;
    const shot = project.shots.find((item) => item.id === job.shotId);
    if (job.targetType !== "asset" && !shot) throw new Error("生成任务对应的镜头不存在");

    if (!job.submitId) {
      const assets = job.sourceAssetIds
        .map((assetId) => project.assets.find((asset) => asset.id === assetId))
        .filter(Boolean);
      const submission = job.operation === "image-upscale"
        ? buildDreaminaUpscaleSubmission({ job, asset: assets[0], root })
        : job.targetType === "asset"
          ? buildDreaminaImageSubmission({ job, assets, root })
          : buildDreaminaSubmission({ project, shot, assets, root });
      await patchCliGenerationJob(projectId, jobId, {
        status: "uploading",
        progress: 5,
        cliTaskType: submission.taskType,
        modelVersion: submission.modelVersion,
        error: "",
      }, submission.note + "，正在上传本地引用");
      const submitted = await execFileTracked(
        DREAMINA_COMMAND,
        submission.args,
        { timeout: 15 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 },
        runKey,
      );
      const output = parseDreaminaJson(submitted.stdout, submitted.stderr);
      const submitId = dreaminaSubmitId(output);
      if (!submitId) throw new Error("即梦已响应，但没有返回任务号");
      await patchCliGenerationJob(projectId, jobId, {
        status: "submitted",
        progress: 12,
        submitId,
        checklist: { assetUploaded: true, parametersConfirmed: true, submitted: true, resultDownloaded: false },
      }, "已提交到即梦，任务号已保存");
    }

    ({ root, project } = await ensureProject(projectId));
    job = project.generationJobs.find((item) => item.id === jobId);
    if (!job?.submitId) throw new Error("CLI 任务号缺失，无法查询结果");
    let markedRendering = job.status === "rendering";
    for (;;) {
      const queried = await execFileTracked(
        DREAMINA_COMMAND,
        ["query_result", "--submit_id=" + job.submitId],
        { timeout: 2 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 },
        runKey,
      );
      const output = parseDreaminaJson(queried.stdout, queried.stderr);
      const state = dreaminaTaskState(output);
      if (state === "failed") throw new Error(dreaminaFailure(output));
      if (state === "success") {
        const resultRoot = resolveInside(root, "runs", jobId, "dreamina-results");
        await mkdir(resultRoot, { recursive: true });
        const downloaded = await execFileTracked(
          DREAMINA_COMMAND,
          ["query_result", "--submit_id=" + job.submitId, "--download_dir=" + resultRoot],
          { timeout: 10 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 },
          runKey,
        );
        const downloadedOutput = parseDreaminaJson(downloaded.stdout, downloaded.stderr);
        const paths = dreaminaResultPaths(downloadedOutput);
        const resultPaths = job.targetType === "asset" ? paths.images : paths.videos;
        if (!resultPaths.length) throw new Error("即梦任务已完成，但没有返回可下载的" + (job.targetType === "asset" ? "图片" : "视频"));
        await patchCliGenerationJob(projectId, jobId, {
          status: "downloaded",
          progress: 95,
          checklist: { assetUploaded: true, parametersConfirmed: true, submitted: true, resultDownloaded: true },
        }, (job.targetType === "asset" ? "图片" : "视频") + "已下载，正在写入项目");
        if (job.targetType === "asset") await importGeneratedImages(projectId, jobId, resultPaths, downloadedOutput);
        else await importGeneratedTake(projectId, jobId, resultPaths[0], downloadedOutput);
        return;
      }
      if (!markedRendering) {
        await patchCliGenerationJob(projectId, jobId, { status: "rendering", progress: 25 }, "即梦正在生成");
        markedRendering = true;
      }
      await wait(DREAMINA_POLL_MS);
    }
  } catch (error) {
    const message = String(error.stderr || error.stdout || error.message || error).slice(0, 2000);
    await patchCliGenerationJob(projectId, jobId, { status: "failed", error: message }, "CLI 自动任务失败，可保留记录后重试").catch(() => {});
  } finally {
    activeChildren.delete(runKey);
    activeGenerationRuns.delete(jobId);
  }
}

async function executePixverseGeneration(projectId, jobId) {
  const runKey = "pixverse:" + jobId;
  try {
    let { root, project } = await ensureProject(projectId);
    let job = project.generationJobs.find((item) => item.id === jobId);
    if (!job || job.mode !== "cli" || job.platform !== "pixverse" || job.status === "imported") return;
    const shot = project.shots.find((item) => item.id === job.shotId);
    if (job.targetType !== "asset" && !shot) throw new Error("生成任务对应的镜头不存在");
    if (!job.externalIds?.length) {
      const assets = job.sourceAssetIds.map((assetId) => project.assets.find((asset) => asset.id === assetId)).filter(Boolean);
      const submission = job.targetType === "asset"
        ? buildPixverseImageSubmission({ job, assets, root })
        : buildPixverseVideoSubmission({ project, shot, assets, root, job });
      await patchCliGenerationJob(projectId, jobId, { status: "uploading", progress: 5, cliTaskType: submission.taskType, modelVersion: submission.modelVersion, error: "" }, submission.note + "，正在上传本地引用");
      const submitted = await execFileTracked(PIXVERSE_COMMAND, submission.args, { timeout: 15 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 }, runKey);
      const output = parsePixverseJson(submitted.stdout, submitted.stderr);
      const externalIds = pixverseTaskIds(output);
      if (!externalIds.length) throw new Error("PixVerse 已响应，但没有返回任务号");
      await patchCliGenerationJob(projectId, jobId, {
        status: "submitted",
        progress: 12,
        externalIds,
        submitId: externalIds[0],
        creditCount: output.cost_credits !== null && output.cost_credits !== undefined && Number.isFinite(Number(output.cost_credits)) ? Number(output.cost_credits) : null,
        checklist: { assetUploaded: true, parametersConfirmed: true, submitted: true, resultDownloaded: false },
      }, "已提交到 PixVerse，任务号已保存");
    }

    ({ root, project } = await ensureProject(projectId));
    job = project.generationJobs.find((item) => item.id === jobId);
    if (!job?.externalIds?.length) throw new Error("PixVerse 任务号缺失，无法查询结果");
    const assetType = job.targetType === "asset" ? "image" : "video";
    let markedRendering = job.status === "rendering";
    for (;;) {
      let allDone = true;
      for (const externalId of job.externalIds) {
        const queried = await execFileTracked(PIXVERSE_COMMAND, ["task", "status", externalId, "--type", assetType, "--json"], { timeout: 2 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 }, runKey);
        const output = parsePixverseJson(queried.stdout, queried.stderr);
        const state = pixverseTaskState(output);
        if (state === "failed") throw new Error(pixverseFailure(output));
        if (state !== "success") allDone = false;
      }
      if (allDone) {
        const resultRoot = resolveInside(root, "runs", jobId, "pixverse-results");
        await mkdir(resultRoot, { recursive: true });
        const downloadedPaths = [];
        for (const externalId of job.externalIds) {
          const downloaded = await execFileTracked(PIXVERSE_COMMAND, ["asset", "download", externalId, "--type", assetType, "--dest", resultRoot, "--json"], { timeout: 10 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 }, runKey);
          const output = parsePixverseJson(downloaded.stdout, downloaded.stderr);
          const downloadedPath = pixverseDownloadPath(output);
          if (!downloadedPath) throw new Error("PixVerse 任务已完成，但没有返回下载路径");
          downloadedPaths.push(downloadedPath);
        }
        await patchCliGenerationJob(projectId, jobId, { status: "downloaded", progress: 95, checklist: { assetUploaded: true, parametersConfirmed: true, submitted: true, resultDownloaded: true } }, assetType === "image" ? "图片已下载，正在写入项目" : "视频已下载，正在执行媒体质检");
        if (job.targetType === "asset") await importGeneratedImages(projectId, jobId, downloadedPaths);
        else await importGeneratedTake(projectId, jobId, downloadedPaths[0], {});
        return;
      }
      if (!markedRendering) {
        await patchCliGenerationJob(projectId, jobId, { status: "rendering", progress: 25 }, "PixVerse 正在生成");
        markedRendering = true;
      }
      await wait(PIXVERSE_POLL_MS);
    }
  } catch (error) {
    const message = String(error.stderr || error.stdout || error.message || error).slice(0, 2000);
    await patchCliGenerationJob(projectId, jobId, { status: "failed", error: message }, "PixVerse CLI 自动任务失败，可保留记录后重试").catch(() => {});
  } finally {
    activeChildren.delete(runKey);
    activeGenerationRuns.delete(jobId);
  }
}

function safeRemoteExtension(url, targetType = "asset") {
  try {
    const parsed = new URL(url);
    if (targetType !== "take" && /(?:^|[,/])format,webp(?:$|[,&/])/i.test(parsed.search)) return ".webp";
    const extension = path.extname(parsed.pathname).toLowerCase();
    const allowed = targetType === "take" ? [".mp4", ".mov", ".webm", ".m4v"] : [".png", ".jpg", ".jpeg", ".webp"];
    return allowed.includes(extension) ? extension : targetType === "take" ? ".mp4" : ".png";
  } catch {
    return targetType === "take" ? ".mp4" : ".png";
  }
}

async function downloadBrowserResult(url, destination, platformLabel = "网页平台") {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:") throw new Error(platformLabel + "返回了不安全的下载地址");
  const response = await fetch(parsed, { redirect: "follow" });
  if (!response.ok) throw new Error(platformLabel + "结果下载失败：HTTP " + response.status);
  const length = Number(response.headers.get("content-length") || 0);
  if (length > 120 * 1024 * 1024) throw new Error(platformLabel + "返回文件超过 120MB 安全限制");
  const body = Buffer.from(await response.arrayBuffer());
  if (!body.length) throw new Error(platformLabel + "返回了空文件");
  if (body.length > 120 * 1024 * 1024) throw new Error(platformLabel + "返回文件超过 120MB 安全限制");
  await writeFile(destination, body);
  return destination;
}

async function executeHiggsfieldGeneration(projectId, jobId) {
  const runKey = "higgsfield:" + jobId;
  try {
    let { root, project } = await ensureProject(projectId);
    let job = project.generationJobs.find((item) => item.id === jobId);
    if (!job || job.mode !== "cli" || job.platform !== "higgsfield" || job.status === "imported") return;
    const assets = job.sourceAssetIds.map((assetId) => project.assets.find((asset) => asset.id === assetId)).filter(Boolean);
    const shot = job.targetType === "take" ? project.shots.find((item) => item.id === job.shotId) : null;
    if (job.targetType === "take" && !shot) throw new Error("Higgsfield 视频任务对应的镜头不存在");
    const submission = job.targetType === "take"
      ? buildHiggsfieldVideoSubmission({ project, shot, job, assets, root })
      : buildHiggsfieldImageSubmission({ job, assets, root });
    await patchCliGenerationJob(projectId, jobId, {
      status: "uploading",
      progress: 5,
      cliTaskType: submission.taskType,
      modelVersion: submission.modelVersion,
      error: "",
    }, submission.note + "，正在上传本地引用");
    await patchCliGenerationJob(projectId, jobId, { status: "rendering", progress: 20 }, "Higgsfield 已接收任务，正在等待生成结果");

    const outputs = [];
    const externalIds = [];
    const resultUrls = [];
    const requestedCount = job.targetType === "take" ? 1 : job.settings.count;
    for (let index = 0; index < requestedCount; index += 1) {
      const completed = await execFileTracked(
        HIGGSFIELD_COMMAND,
        submission.args,
        { timeout: 25 * 60 * 1000, maxBuffer: 16 * 1024 * 1024 },
        runKey,
      );
      const output = parseHiggsfieldJson(completed.stdout, completed.stderr);
      const jobs = higgsfieldJobs(output);
      if (jobs.some((item) => ["failed", "error", "cancelled", "canceled"].includes(String(item.status || "").toLowerCase()))) {
        throw new Error(higgsfieldFailure(output));
      }
      const ids = higgsfieldJobIds(output);
      const urls = higgsfieldResultUrls(output);
      if (!ids.length || !urls.length) throw new Error("Higgsfield 已响应，但没有返回完整的任务号和结果地址");
      outputs.push(output);
      externalIds.push(...ids);
      resultUrls.push(...urls);
      await patchCliGenerationJob(projectId, jobId, {
        status: "rendering",
        progress: Math.min(85, 20 + Math.round(((index + 1) / requestedCount) * 60)),
        externalIds: [...externalIds],
        submitId: externalIds[0],
        checklist: { assetUploaded: true, parametersConfirmed: true, submitted: true, resultDownloaded: false },
      }, `Higgsfield 已完成 ${index + 1}/${requestedCount}${job.targetType === "take" ? " 条视频" : " 张图片"}`);
    }

    ({ root, project } = await ensureProject(projectId));
    job = project.generationJobs.find((item) => item.id === jobId);
    const resultRoot = resolveInside(root, "runs", jobId, "higgsfield-results");
    await mkdir(resultRoot, { recursive: true });
    const downloadedPaths = [];
    for (const [index, url] of resultUrls.entries()) {
      const destination = path.join(resultRoot, "result-" + String(index + 1).padStart(2, "0") + safeRemoteExtension(url, job.targetType));
      downloadedPaths.push(await downloadBrowserResult(url, destination, "Higgsfield"));
    }
    const creditCount = outputs.map(higgsfieldCreditCount).filter(Number.isFinite).reduce((sum, value) => sum + value, 0);
    await patchCliGenerationJob(projectId, jobId, {
      status: "downloaded",
      progress: 95,
      externalIds,
      submitId: externalIds[0],
      creditCount: creditCount || null,
      checklist: { assetUploaded: true, parametersConfirmed: true, submitted: true, resultDownloaded: true },
    }, `Higgsfield ${job.targetType === "take" ? "视频" : "图片"}已下载，正在写入项目`);
    const resultOutput = { ...(outputs.at(-1) || {}), ...(creditCount ? { credit_count: creditCount } : {}) };
    if (job.targetType === "take") await importGeneratedTake(projectId, jobId, downloadedPaths[0], resultOutput);
    else await importGeneratedImages(projectId, jobId, downloadedPaths, resultOutput);
  } catch (error) {
    const message = String(error.stderr || error.stdout || error.message || error).slice(0, 2000);
    await patchCliGenerationJob(projectId, jobId, { status: "failed", error: message }, "Higgsfield CLI 自动任务失败，可保留记录后重试").catch(() => {});
  } finally {
    activeChildren.delete(runKey);
    activeGenerationRuns.delete(jobId);
  }
}

function queueGeneration(projectId, jobId, platform) {
  if (activeGenerationRuns.has(jobId)) return;
  const running = platform === "pixverse"
    ? executePixverseGeneration(projectId, jobId)
    : platform === "higgsfield"
      ? executeHiggsfieldGeneration(projectId, jobId)
      : executeDreaminaGeneration(projectId, jobId);
  activeGenerationRuns.set(jobId, running);
}

function resumeGenerations(projectId, project) {
  for (const job of project.generationJobs) {
    if (job.mode !== "cli" || !["ready", "uploading", "submitted", "rendering", "downloaded"].includes(job.status)) continue;
    if (activeGenerationRuns.has(job.id)) continue;
    if ((job.status === "uploading" || (job.platform === "higgsfield" && job.status === "rendering")) && !job.submitId) {
      void patchCliGenerationJob(projectId, job.id, { status: "failed", error: "本地核心在上传阶段中断，未获得任务号，请重试" }, "检测到未完成的本地上传");
      continue;
    }
    queueGeneration(projectId, job.id, job.platform);
  }
}

async function recheckTake(projectId, payload = {}) {
  const { root, project } = await ensureProject(projectId);
  const shotId = safeId(payload.shotId || "");
  const takeId = String(payload.takeId || "");
  const shot = project.shots.find((item) => item.id === shotId);
  const take = shot?.takes.find((item) => item.id === takeId);
  if (!shot || !take) throw new Error("Take 不存在");
  const media = await probeMedia(resolveInside(root, take.relativePath));
  project.shots = project.shots.map((item) => item.id === shotId ? {
    ...item,
    takes: item.takes.map((candidate) => candidate.id === takeId ? { ...candidate, media } : candidate),
  } : item);
  project.assets = project.assets.map((asset) => asset.id === take.assetId ? { ...asset, media } : asset);
  return { project: await writeProject(project), media };
}

async function createContinuityFrame(projectId, payload = {}) {
  const { root, project } = await ensureProject(projectId);
  const fromShotId = safeId(payload.fromShotId || "");
  const toShotId = safeId(payload.toShotId || "");
  const fromShot = project.shots.find((shot) => shot.id === fromShotId);
  const toShot = project.shots.find((shot) => shot.id === toShotId);
  if (!fromShot || !toShot) throw new Error("接帧镜头不存在");
  const take = fromShot.takes.find((item) => item.id === fromShot.selectedTakeId);
  if (!take) throw new Error("上一镜还没有锁定主 Take");
  const logicalId = toShot.id + "-continuity-frame";
  const versions = project.assets.filter((asset) => asset.logicalId === logicalId);
  const version = versions.length + 1;
  const relativePath = path.join("assets", "continuity", logicalId + "-v" + String(version).padStart(2, "0") + ".png");
  const absolutePath = resolveInside(root, relativePath);
  await mkdir(path.dirname(absolutePath), { recursive: true });
  const mediaEnd = Number(take.media?.duration) || Number(take.outPoint) || fromShot.duration;
  const requestedEnd = Number(take.outPoint) || mediaEnd;
  const frameRate = Number(take.media?.video?.fps) || 24;
  const timestamp = Math.max(Number(take.inPoint) || 0, Math.min(mediaEnd, requestedEnd) - 2 / frameRate);
  await extractFrame(resolveInside(root, take.relativePath), absolutePath, timestamp);
  const body = await readFile(absolutePath);
  const now = new Date().toISOString();
  const asset = {
    id: logicalId + ":v" + String(version).padStart(2, "0"),
    logicalId,
    version,
    name: fromShot.id + "末帧 → " + toShot.id + "接帧.png",
    kind: "continuity",
    shotId: toShot.id,
    relativePath,
    size: body.length,
    sha256: hashBuffer(body),
    source: "generated-continuity-frame",
    locked: true,
    metadata: { fromShotId, fromTakeId: take.id, timestamp },
    createdAt: now,
  };
  project.assets = [...project.assets.map((item) => item.logicalId === logicalId ? { ...item, locked: false } : item), asset];
  project.shots = project.shots.map((shot) => shot.id === toShot.id ? {
    ...shot,
    continuityAssetId: asset.id,
    requiredAssets: shot.requiredAssets.includes(logicalId) ? shot.requiredAssets : [logicalId, ...shot.requiredAssets],
    stale: shot.takes.length ? shot.stale : true,
  } : shot);
  return { project: await writeProject(project), asset };
}

async function runSkill(payload) {
  const { projectId = "spore-era", skillId, stage, input } = payload;
  const skills = await listSkills();
  const skill = skills.find((item) => item.id === skillId);
  if (!skill || !skill.canonicalPath) throw new Error("Skill 不在已批准的项目注册表中");
  if (!skill.stages.includes(stage)) throw new Error("这个 Skill 未注册到当前阶段");
  if (skill.executionMode !== "background") throw new Error("这个 Skill 需要在 Codex App 中有监督执行");
  if ([...activeSkillRuns.values()].includes(projectId)) throw new Error("这个项目已有 Skill 在后台运行");
  const { root, project } = await ensureProject(projectId);
  const runId = newRunId("skill");
  const runRoot = resolveInside(root, "runs", runId);
  await mkdir(runRoot, { recursive: true });
  const requestRecord = {
    id: runId,
    stage,
    skillId,
    skillName: skill.name,
    skillPath: skill.canonicalPath,
    skillHash: skill.canonicalHash,
    status: "running",
    createdAt: new Date().toISOString(),
    input,
  };
  await writeFile(resolveInside(runRoot, "request.json"), JSON.stringify(requestRecord, null, 2) + "\n");
  project.skillRuns.unshift({ ...requestRecord, input: undefined });
  const saved = await writeProject(project);
  activeSkillRuns.set(runId, projectId);
  void executeSkillRun({ projectId, root, runId, runRoot, requestRecord, skill, stage, input });
  return { run: { ...requestRecord, input: undefined }, project: saved, queued: true };
}

async function reverseEngineerSetting(projectId, settingId, payload = {}) {
  const { root, project } = await ensureProject(projectId);
  const setting = project.settings.find((item) => item.id === safeId(settingId));
  if (!setting) throw new Error("设定对象不存在");
  const asset = project.assets.find((item) => item.id === String(payload.assetId || ""));
  if (!asset || !/\.(png|jpe?g|webp|gif|bmp)$/i.test(asset.relativePath)) throw new Error("请选择当前项目中的图片资产");
  const absolutePath = resolveInside(root, asset.relativePath);
  await stat(absolutePath);
  const runId = newRunId("setting-reverse");
  const runRoot = resolveInside(root, "runs", runId);
  await mkdir(runRoot, { recursive: true });
  const outputPath = resolveInside(runRoot, "output.json");
  const prompt = [
    "你是 Creative OS 的视觉设定分析器。根据附件图片反推一份可编辑的中文设定草稿。",
    "设定类型：" + setting.type,
    "设定名称：" + setting.name,
    "必须严格分开图中可见事实、合理推断和待人工确认内容。",
    "不要推断真实人物的敏感身份、种族、健康、政治或宗教信息。",
    "描述重点：轮廓、比例、结构、材质、色彩、光线、造型状态、不可漂移特征。",
    "prompt 必须是可用于复现这个设定对象的完整中文生图提示词，negativePrompt 写禁止漂移项。",
    "只输出指定 JSON Schema。",
  ].join("\n");
  try {
    const execution = await execFileTracked(
      "codex",
      [
        "exec",
        "-m",
        CODEX_MODEL,
        "--ephemeral",
        "--ignore-user-config",
        "-c",
        "approval_policy=\"never\"",
        "--skip-git-repo-check",
        "-C",
        root,
        "-s",
        "read-only",
        "--image",
        absolutePath,
        "--output-schema",
        SETTING_REVERSE_SCHEMA_PATH,
        "-o",
        outputPath,
        prompt,
      ],
      { timeout: 8 * 60 * 1000, maxBuffer: 12 * 1024 * 1024 },
      runId,
    );
    try {
      await stat(outputPath);
    } catch {
      const diagnostic = String(execution.stderr || execution.stdout || "Codex 未返回输出").trim().slice(0, 1200);
      throw new Error("视觉反推没有生成草稿：" + diagnostic);
    }
    const draft = JSON.parse(await readFile(outputPath, "utf8"));
    return { draft, asset, settingId: setting.id, runId };
  } finally {
    activeChildren.delete(runId);
  }
}

async function executeSkillRun({ projectId, root, runId, runRoot, requestRecord, skill, stage, input }) {
  const skillBundle = await buildSkillBundle(skill.canonicalPath, skill.id);
  const prompt = [
    "这是 Creative OS 的显式 Skill 运行任务。",
    "下面已经内嵌经过哈希记录的完整 Skill 指令与直接引用资料。严格遵循它们，不再调用工具，不再读取文件系统。",
    "Skill 正本路径记录：" + skill.canonicalPath,
    skillBundle,
    "当前阶段：" + stage,
    "项目输入如下：",
    JSON.stringify(input, null, 2).slice(0, 180000),
    outputContract(skill.id, stage),
    "只完成当前阶段职责，不写入或修改任何项目文件。",
    "最终响应必须符合指定 JSON Schema。artifacts.content 中放完整可用的中文成果。",
  ].join("\n\n");
  const outputPath = resolveInside(runRoot, "output.json");
  const eventsPath = resolveInside(runRoot, "events.jsonl");
  try {
    const result = await execFileTracked(
      "codex",
      [
        "exec",
        "-m",
        CODEX_MODEL,
        "--ephemeral",
        "--ignore-user-config",
        "-c",
        "approval_policy=\"never\"",
        "--skip-git-repo-check",
        "-C",
        root,
        "-s",
        "read-only",
        "--output-schema",
        SCHEMA_PATH,
        "--json",
        "-o",
        outputPath,
        "-",
      ],
      { timeout: 8 * 60 * 1000, maxBuffer: 24 * 1024 * 1024, input: prompt },
      runId,
    );
    await writeFile(eventsPath, result.stdout || "", "utf8");
    const output = JSON.parse(await readFile(outputPath, "utf8"));
    requestRecord.status = output.status === "complete" ? "complete" : output.status;
    requestRecord.completedAt = new Date().toISOString();
    requestRecord.summary = output.summary;
    requestRecord.outputRelativePath = path.relative(root, outputPath);
    const current = (await ensureProject(projectId)).project;
    await writeProject(upsertRun(current, requestRecord));
  } catch (error) {
    requestRecord.status = "failed";
    requestRecord.completedAt = new Date().toISOString();
    requestRecord.error = String(error.stderr || error.message).slice(0, 4000);
    await writeFile(resolveInside(runRoot, "error.txt"), requestRecord.error + "\n", "utf8");
    const current = (await ensureProject(projectId)).project;
    await writeProject(upsertRun(current, requestRecord));
  } finally {
    activeSkillRuns.delete(runId);
    activeChildren.delete(runId);
  }
}

async function reconcileInterruptedRuns(project) {
  let changed = false;
  const next = {
    ...project,
    skillRuns: project.skillRuns.map((run) => {
      if (run.status !== "running" || activeSkillRuns.has(run.id)) return run;
      changed = true;
      return {
        ...run,
        status: "interrupted",
        completedAt: new Date().toISOString(),
        error: "本地核心重启或上一次任务未正常结束，可重新运行。",
      };
    }),
  };
  return changed ? writeProject(next) : project;
}

function ffmpegEscape(value) {
  return String(value).replaceAll("'", "'\\''");
}

async function renderRoughcut(projectId) {
  const { root, project } = await ensureProject(projectId);
  const clips = project.shots
    .map((shot) => ({ shot, take: shot.takes.find((take) => take.id === shot.selectedTakeId) }))
    .filter((item) => item.take);
  if (!clips.length) throw new Error("还没有选择主 Take");
  const exportId = newRunId("roughcut");
  const workRoot = resolveInside(root, "roughcut", exportId);
  await mkdir(workRoot, { recursive: true });
  const normalized = [];
  for (let index = 0; index < clips.length; index += 1) {
    const { take } = clips[index];
    const input = resolveInside(root, take.relativePath);
    await stat(input);
    const media = take.media?.video?.present ? take.media : await probeMedia(input);
    const output = resolveInside(workRoot, "clip-" + String(index + 1).padStart(2, "0") + ".mp4");
    const duration = Math.max(0.1, Number(take.outPoint) - Number(take.inPoint));
    const args = [
      "-y",
      "-ss",
      String(Math.max(0, Number(take.inPoint) || 0)),
      "-i",
      input,
    ];
    if (!media.audio?.present) {
      args.push("-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000");
    }
    args.push(
      "-t",
      String(duration),
      "-map",
      "0:v:0",
      "-map",
      media.audio?.present ? "0:a:0" : "1:a:0",
      "-vf",
      "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24",
    );
    if (media.audio?.present) {
      args.push("-af", "aresample=48000:async=1:first_pts=0,apad");
    }
    args.push(
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "22",
      "-c:a",
      "aac",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-shortest",
      "-movflags",
      "+faststart",
      output,
    );
    await execFileAsync(
      "ffmpeg",
      args,
      { timeout: 10 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 },
    );
    normalized.push(output);
  }
  const concatPath = resolveInside(workRoot, "concat.txt");
  await writeFile(concatPath, normalized.map((item) => "file '" + ffmpegEscape(item) + "'").join("\n") + "\n");
  const outputRelative = path.join("exports", exportId + ".mp4");
  const outputPath = resolveInside(root, outputRelative);
  await execFileAsync(
    "ffmpeg",
    ["-y", "-f", "concat", "-safe", "0", "-i", concatPath, "-c", "copy", "-movflags", "+faststart", outputPath],
    { timeout: 10 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 },
  );
  const media = await probeMedia(outputPath);
  project.exports.unshift({
    id: exportId,
    type: "roughcut-mp4",
    relativePath: outputRelative,
    createdAt: new Date().toISOString(),
    media,
    clips: clips.map(({ shot, take }) => ({ shotId: shot.id, takeId: take.id })),
  });
  const saved = await writeProject(project);
  return { project: saved, export: project.exports[0], url: "/files/" + project.id + "/" + outputRelative.split(path.sep).join("/") };
}

function mimeType(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  return {
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".bmp": "image/bmp",
    ".avif": "image/avif",
    ".json": "application/json; charset=utf-8",
  }[extension] || "application/octet-stream";
}

export async function handleRequest(request, response) {
  const url = new URL(request.url, "http://" + HOST + ":" + PORT);
  if (request.method === "OPTIONS") {
    response.writeHead(204, url.pathname.startsWith("/api/browser-handoffs/") ? {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type, X-Creative-OS-Bridge",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Max-Age": "600",
    } : corsHeaders(request));
    response.end();
    return;
  }
  try {
    if (url.pathname === "/browser-bridge/start" && request.method === "GET") {
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
        "X-Content-Type-Options": "nosniff",
      });
      response.end("<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><title>Creative OS 浏览器伴侣</title><style>html{color-scheme:dark}body{margin:0;display:grid;place-items:center;min-height:100vh;background:#111;color:#eee;font:14px/1.5 -apple-system,BlinkMacSystemFont,sans-serif}.card{padding:22px 26px;border:1px solid #333;border-radius:18px;background:#1b1b1d}</style><body><div class=\"card\">正在连接 Creative OS 浏览器伴侣…</div></body></html>");
      return;
    }
    if (url.pathname === "/api/health" && request.method === "GET") {
      const [codex, ffmpeg, dreamina, pixverse, higgsfield, skills] = await Promise.all([
        commandStatus("codex"),
        commandStatus("ffmpeg", ["-version"]),
        commandStatus(DREAMINA_COMMAND, ["version"]),
        commandStatus(PIXVERSE_COMMAND, ["--version"]),
        commandStatus(HIGGSFIELD_COMMAND, ["--version"]),
        listSkills(),
      ]);
      sendJson(response, request, 200, {
        ok: true,
        mode: "local-first",
        skillModel: CODEX_MODEL,
        projectRoot: PROJECTS_ROOT,
        capabilities: { codex, ffmpeg, dreamina, pixverse, higgsfield },
        skills: {
          total: skills.length,
          synced: skills.filter((skill) => skill.status === "synced").length,
          drift: skills.filter((skill) => skill.status === "drift").length,
          missing: skills.filter((skill) => skill.status === "missing").length,
        },
      });
      return;
    }
    if (url.pathname === "/api/models" && request.method === "GET") {
      sendJson(response, request, 200, { models: MODEL_CATALOG });
      return;
    }
    const browserReferenceMatch = url.pathname.match(/^\/api\/browser-handoffs\/([^/]+)\/([^/]+)\/references\/([^/]+)$/);
    if (browserReferenceMatch && request.method === "GET") {
      if (!bridgeTokenValid(request, url)) {
        sendBridgeJson(response, 403, { error: "浏览器桥接凭证无效" });
        return;
      }
      const projectId = decodeURIComponent(browserReferenceMatch[1]);
      const jobId = decodeURIComponent(browserReferenceMatch[2]);
      const assetId = decodeURIComponent(browserReferenceMatch[3]);
      const { root, project } = await ensureProject(projectId);
      const job = project.generationJobs.find((item) => item.id === jobId && ["browser-unlimited", "browser-member"].includes(item.mode));
      const asset = project.assets.find((item) => item.id === assetId);
      if (!job || !asset || !job.sourceAssetIds.includes(asset.id)) throw new Error("桥接参考图不存在");
      const body = await readFile(resolveInside(root, asset.relativePath));
      response.writeHead(200, {
        "Access-Control-Allow-Origin": "*",
        "Content-Type": mimeType(asset.relativePath),
        "Content-Length": String(body.length),
        "Cache-Control": "no-store",
      });
      response.end(body);
      return;
    }
    const hailuoPlatformDownloadMatch = url.pathname.match(/^\/api\/browser-handoffs\/([^/]+)\/([^/]+)\/platform-downloads\/([^/]+)$/);
    if (hailuoPlatformDownloadMatch && request.method === "POST") {
      if (!bridgeTokenValid(request, url)) {
        sendBridgeJson(response, 403, { error: "浏览器桥接凭证无效" });
        return;
      }
      sendBridgeJson(response, 201, await saveHailuoPlatformDownload(
        request,
        url,
        decodeURIComponent(hailuoPlatformDownloadMatch[1]),
        decodeURIComponent(hailuoPlatformDownloadMatch[2]),
        decodeURIComponent(hailuoPlatformDownloadMatch[3]),
      ));
      return;
    }
    const browserHandoffMatch = url.pathname.match(/^\/api\/browser-handoffs\/([^/]+)\/([^/]+)$/);
    if (browserHandoffMatch && ["GET", "POST"].includes(request.method)) {
      if (!bridgeTokenValid(request, url)) {
        sendBridgeJson(response, 403, { error: "浏览器桥接凭证无效" });
        return;
      }
      const projectId = decodeURIComponent(browserHandoffMatch[1]);
      const jobId = decodeURIComponent(browserHandoffMatch[2]);
      if (request.method === "GET") sendBridgeJson(response, 200, await browserHandoffManifest(projectId, jobId));
      else sendBridgeJson(response, 200, await updateBrowserHandoff(projectId, jobId, await readJson(request)));
      return;
    }
    if (url.pathname === "/api/skills" && request.method === "GET") {
      sendJson(response, request, 200, { skills: await listSkills(), stageSkills });
      return;
    }
    if (url.pathname === "/api/projects" && request.method === "GET") {
      sendJson(response, request, 200, { projects: await listProjects({ includeArchived: url.searchParams.get("archived") === "1" }) });
      return;
    }
    if (url.pathname === "/api/projects" && request.method === "POST") {
      requireLocalWrite(request);
      const project = await createStoredProject(await readJson(request));
      sendJson(response, request, 201, { project, summary: projectSummary(project) });
      return;
    }
    const projectMatch = url.pathname.match(/^\/api\/projects\/([^/]+)$/);
    if (projectMatch && request.method === "GET") {
      const projectId = decodeURIComponent(projectMatch[1]);
      const { project } = await ensureProject(projectId);
      const reconciled = await reconcileInterruptedRuns(project);
      resumeGenerations(projectId, reconciled);
      sendJson(response, request, 200, { project: reconciled });
      return;
    }
    if (projectMatch && request.method === "PUT") {
      requireLocalWrite(request);
      const incoming = await readJson(request);
      incoming.id = safeId(decodeURIComponent(projectMatch[1]), "project");
      const { project: stored } = await ensureProject(incoming.id);
      sendJson(response, request, 200, { project: await writeProject(mergeClientProjectWrite(stored, incoming)) });
      return;
    }
    const assetMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/assets$/);
    if (assetMatch && request.method === "POST") {
      sendJson(response, request, 201, await saveAsset(request, url, decodeURIComponent(assetMatch[1])));
      return;
    }
    const libraryImportMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/import-library-asset$/);
    if (libraryImportMatch && request.method === "POST") {
      requireLocalWrite(request);
      sendJson(response, request, 201, await importLibraryAsset(decodeURIComponent(libraryImportMatch[1]), await readJson(request)));
      return;
    }
    const reverseSettingMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/settings\/([^/]+)\/reverse$/);
    if (reverseSettingMatch && request.method === "POST") {
      requireLocalWrite(request);
      sendJson(response, request, 200, await reverseEngineerSetting(
        decodeURIComponent(reverseSettingMatch[1]),
        decodeURIComponent(reverseSettingMatch[2]),
        await readJson(request),
      ));
      return;
    }
    if (url.pathname === "/api/run-skill" && request.method === "POST") {
      requireLocalWrite(request);
      sendJson(response, request, 202, await runSkill(await readJson(request)));
      return;
    }
    const generationJobsMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/generation-jobs$/);
    if (generationJobsMatch && request.method === "POST") {
      requireLocalWrite(request);
      const projectId = decodeURIComponent(generationJobsMatch[1]);
      const generationInput = await readJson(request);
      const result = await createGenerationJob(projectId, generationInput);
      if (result.job.mode === "cli") queueGeneration(projectId, result.job.id, result.job.platform);
      if (["browser-unlimited", "browser-member"].includes(result.job.mode)) result.browserLaunch = await openBrowserHandoff(projectId, result.job, { dryRun: generationInput.dryRun === true });
      sendJson(response, request, result.job.mode === "cli" ? 202 : 201, result);
      return;
    }
    const imageGenerationJobsMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/image-generation-jobs$/);
    if (imageGenerationJobsMatch && request.method === "POST") {
      requireLocalWrite(request);
      const projectId = decodeURIComponent(imageGenerationJobsMatch[1]);
      const generationInput = await readJson(request);
      const result = await createImageGenerationJob(projectId, generationInput);
      if (result.job.mode === "cli") queueGeneration(projectId, result.job.id, result.job.platform);
      if (["browser-unlimited", "browser-member"].includes(result.job.mode)) result.browserLaunch = await openBrowserHandoff(projectId, result.job, { dryRun: generationInput.dryRun === true });
      sendJson(response, request, 202, result);
      return;
    }
    const imageUpscaleJobsMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/image-upscale-jobs$/);
    if (imageUpscaleJobsMatch && request.method === "POST") {
      requireLocalWrite(request);
      const projectId = decodeURIComponent(imageUpscaleJobsMatch[1]);
      const result = await createImageUpscaleJob(projectId, await readJson(request));
      queueGeneration(projectId, result.job.id, result.job.platform);
      sendJson(response, request, 202, result);
      return;
    }
    const imageGenerationBatchMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/image-generation-batches$/);
    if (imageGenerationBatchMatch && request.method === "POST") {
      requireLocalWrite(request);
      const projectId = decodeURIComponent(imageGenerationBatchMatch[1]);
      const generationInput = await readJson(request);
      const result = await createImageGenerationBatch(projectId, generationInput);
      for (const job of result.jobs) if (job.mode === "cli") queueGeneration(projectId, job.id, job.platform);
      result.browserLaunches = await Promise.all(result.jobs
        .filter((job) => ["browser-unlimited", "browser-member"].includes(job.mode))
        .map((job) => openBrowserHandoff(projectId, job, { dryRun: generationInput.dryRun === true })));
      sendJson(response, request, 202, result);
      return;
    }
    const generationHandoffMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/generation-jobs\/([^/]+)\/handoff$/);
    if (generationHandoffMatch && request.method === "GET") {
      const { root, project } = await ensureProject(decodeURIComponent(generationHandoffMatch[1]));
      const job = project.generationJobs.find((item) => item.id === decodeURIComponent(generationHandoffMatch[2]));
      if (!job) throw new Error("生成任务不存在");
      sendJson(response, request, 200, { handoff: ["browser-unlimited", "browser-member"].includes(job.mode) ? browserTaskHandoff(project.id, job) : job.mode === "manual-member" ? manualMemberHandoff(project, root, job) : generationHandoff(project, root, job) });
      return;
    }
    const manualMemberHandoffMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/generation-jobs\/([^/]+)\/manual-member-handoff$/);
    if (manualMemberHandoffMatch && request.method === "GET") {
      const projectId = decodeURIComponent(manualMemberHandoffMatch[1]);
      const jobId = decodeURIComponent(manualMemberHandoffMatch[2]);
      const { root, project } = await ensureProject(projectId);
      const job = project.generationJobs.find((item) => item.id === jobId);
      sendJson(response, request, 200, { handoff: manualMemberHandoff(project, root, job) });
      return;
    }
    const manualMemberResultMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/generation-jobs\/([^/]+)\/manual-member-result$/);
    if (manualMemberResultMatch && request.method === "POST") {
      sendJson(response, request, 201, await importManualMemberResult(request, url, decodeURIComponent(manualMemberResultMatch[1]), decodeURIComponent(manualMemberResultMatch[2])));
      return;
    }
    const browserLaunchMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/generation-jobs\/([^/]+)\/browser-launch$/);
    if (browserLaunchMatch && request.method === "POST") {
      requireLocalWrite(request);
      const projectId = decodeURIComponent(browserLaunchMatch[1]);
      const jobId = decodeURIComponent(browserLaunchMatch[2]);
      const launchOptions = await readJson(request);
      const { project } = await ensureProject(projectId);
      const job = project.generationJobs.find((item) => item.id === jobId);
      if (!job) throw new Error("生成任务不存在");
      const launch = await openBrowserHandoff(projectId, job, { dryRun: launchOptions.dryRun === true });
      sendJson(response, request, launch.launched ? 200 : 503, { project, job, ...launch });
      return;
    }
    const browserCompleteMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/generation-jobs\/([^/]+)\/browser-complete$/);
    if (browserCompleteMatch && request.method === "POST") {
      requireLocalWrite(request);
      const projectId = decodeURIComponent(browserCompleteMatch[1]);
      const jobId = decodeURIComponent(browserCompleteMatch[2]);
      sendJson(response, request, 200, await updateBrowserHandoff(projectId, jobId, {
        ...(await readJson(request)),
        status: "completed",
      }));
      return;
    }
    const generationRetryMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/generation-jobs\/([^/]+)\/retry$/);
    if (generationRetryMatch && request.method === "POST") {
      requireLocalWrite(request);
      const projectId = decodeURIComponent(generationRetryMatch[1]);
      const result = await retryGenerationJob(projectId, decodeURIComponent(generationRetryMatch[2]));
      if (result.job.mode === "cli") queueGeneration(projectId, result.job.id, result.job.platform);
      if (["browser-unlimited", "browser-member"].includes(result.job.mode)) {
        result.browserHandoff = browserTaskHandoff(projectId, result.job);
        result.browserLaunch = await openBrowserHandoff(projectId, result.job);
      }
      sendJson(response, request, result.job.mode === "cli" ? 202 : 201, result);
      return;
    }
    const generationJobMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/generation-jobs\/([^/]+)$/);
    if (generationJobMatch && request.method === "PATCH") {
      requireLocalWrite(request);
      sendJson(response, request, 200, await updateGenerationJob(decodeURIComponent(generationJobMatch[1]), decodeURIComponent(generationJobMatch[2]), await readJson(request)));
      return;
    }
    const mediaCheckMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/media-check$/);
    if (mediaCheckMatch && request.method === "POST") {
      requireLocalWrite(request);
      sendJson(response, request, 200, await recheckTake(decodeURIComponent(mediaCheckMatch[1]), await readJson(request)));
      return;
    }
    const continuityMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/continuity-frame$/);
    if (continuityMatch && request.method === "POST") {
      requireLocalWrite(request);
      sendJson(response, request, 201, await createContinuityFrame(decodeURIComponent(continuityMatch[1]), await readJson(request)));
      return;
    }
    const cutMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/roughcut$/);
    if (cutMatch && request.method === "POST") {
      requireLocalWrite(request);
      sendJson(response, request, 200, await renderRoughcut(decodeURIComponent(cutMatch[1])));
      return;
    }
    const fileMatch = url.pathname.match(/^\/files\/([^/]+)\/(.+)$/);
    if (fileMatch && request.method === "GET") {
      const { root } = await ensureProject(decodeURIComponent(fileMatch[1]));
      const filePath = resolveInside(root, decodeURIComponent(fileMatch[2]));
      const body = await readFile(filePath);
      const headers = {
        ...corsHeaders(request),
        "Content-Type": mimeType(filePath),
        "Content-Length": String(body.length),
        "Cache-Control": "no-store",
      };
      if (url.searchParams.get("download") === "1") {
        headers["Content-Disposition"] =
          "attachment; filename*=UTF-8''" + encodeURIComponent(path.basename(filePath));
      }
      response.writeHead(200, headers);
      response.end(body);
      return;
    }
    sendJson(response, request, 404, { error: "Not found" });
  } catch (error) {
    if (url.pathname.startsWith("/api/browser-handoffs/")) sendBridgeJson(response, error.statusCode || 500, { error: error.message || "Local core error" });
    else sendJson(response, request, error.statusCode || 500, { error: error.message || "Local core error" });
  }
}

export function startServer() {
  const server = createServer(handleRequest);
  server.listen(PORT, HOST, () => {
    process.stdout.write("Creative OS local core: http://" + HOST + ":" + PORT + "\n");
  });
  const shutdown = () => {
    for (const child of activeChildren.values()) child.kill("SIGTERM");
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 2500).unref();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startServer();
}
