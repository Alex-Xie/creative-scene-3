import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handleRequest as handleLegacyRequest, isAllowedOrigin } from "./server.mjs";
import { assetStorageDetail, ensureProject, renameAsset, reorderProjects, resolveInside, safeId, storageSummary, updateProjectMetadata, writeProject } from "./project-model.mjs";
import { MODEL_CATALOG, getModel } from "./model-catalog.mjs";
import { GraphStore } from "./graph-store.mjs";
import { buildContinuityReport, createAgentRun, finishAgentRun, normalizeProjectMemory, recommendModels } from "./intelligence.mjs";
import sharp from "sharp";

const execFileAsync = promisify(execFile);
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(MODULE_DIR, "..");
const PORT = Number(process.env.CREATIVE_OS_PORT || 4319);
const HOST = process.env.CREATIVE_OS_HOST || "127.0.0.1";
const graphStore = await new GraphStore(path.join(APP_ROOT, "data")).init();
let browserCompanionHeartbeat = null;
const BROWSER_COMPANION_ORIGIN = "chrome-extension://kfkocopfmjpaphilbmldbnekdeichmbj";
const TASK_STATES = ["draft", "validating", "awaiting-confirmation", "policy-approved", "queued", "preparing-files", "uploading", "submitted", "generating", "result-ready", "downloading", "quality-check", "importing", "linking", "complete", "failed", "cancelled"];
const AGENT_MODELS = [
  { key: "deepseek:v4-flash", label: "DeepSeek V4 Flash", provider: "deepseek", execution: "api", detail: "快速对话与任务规划" },
  { key: "deepseek:v4-pro", label: "DeepSeek V4 Pro", provider: "deepseek", execution: "api", detail: "复杂推理与长上下文" },
  { key: "codex:local", label: "Codex Local", provider: "codex", execution: "local", detail: "使用本机登录状态执行" },
];

function isLoopback(address = "") {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function requestAuthorized(request, url) {
  if (url.pathname.startsWith("/api/browser-handoffs/")) return isLoopback(request.socket.remoteAddress);
  const origin = request.headers.origin;
  if (url.pathname === "/api/v2/browser-companion/heartbeat" && origin === BROWSER_COMPANION_ORIGIN) return true;
  if (origin) return isAllowedOrigin(origin);
  if (request.method === "GET" && request.headers.referer) {
    try { return isAllowedOrigin(new URL(request.headers.referer).origin); } catch { return false; }
  }
  return isLoopback(request.socket.remoteAddress);
}

function corsHeaders(request) {
  const origin = request.headers.origin;
  const allowedOrigin = isAllowedOrigin(origin) || origin === BROWSER_COMPANION_ORIGIN;
  return {
    "Access-Control-Allow-Origin": origin && allowedOrigin ? origin : "http://localhost:3100",
    "Access-Control-Allow-Headers": "Content-Type, X-Creative-OS",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
    "Access-Control-Max-Age": "600",
    "Cross-Origin-Resource-Policy": "cross-origin",
    Vary: "Origin",
  };
}

function sendJson(response, request, status, value) {
  response.writeHead(status, { ...corsHeaders(request), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  response.end(JSON.stringify(value));
}

async function readJson(request, maxBytes = 2_000_000) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error("请求内容过大"), { statusCode: 413 });
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function requireWrite(request) {
  if (request.headers["x-creative-os"] !== "2") throw Object.assign(new Error("缺少 2.0 本地写入确认头"), { statusCode: 403 });
  if (request.headers.origin && !isAllowedOrigin(request.headers.origin)) throw Object.assign(new Error("Origin 不在 2.0 局域网允许列表"), { statusCode: 403 });
  if (!request.headers.origin && !isLoopback(request.socket.remoteAddress)) throw Object.assign(new Error("无 Origin 写入只允许本机回环地址"), { statusCode: 403 });
}

async function syncedGraph(projectId) {
  const { project } = await ensureProject(projectId);
  graphStore.syncProject(project);
  return graphStore.getGraph(projectId);
}

function availableAgentModels() {
  return AGENT_MODELS.map((model) => ({ ...model, available: model.provider === "codex" || Boolean(process.env.DEEPSEEK_API_KEY) }));
}

function agentContext(graph, ids = []) {
  const selected = new Set(ids.map(String));
  return graph.nodes.filter((node) => selected.has(node.id)).map((node) => ({ id: node.id, type: node.type, title: node.title, summary: node.summary, prompt: node.prompt, filePath: node.filePath, platform: node.platform, model: node.model }));
}

function updateProjectMemory(project, input = {}) {
  const current = normalizeProjectMemory(project.projectMemory, project);
  project.projectMemory = normalizeProjectMemory({ ...current, ...input, version: current.version + 1, updatedAt: new Date().toISOString() }, project);
  return project.projectMemory;
}

function referenceCandidateNodes(graph, ids = []) {
  const selected = new Set(ids.map(String));
  return graph.nodes.filter((node) => selected.has(node.id) && node.mediaKind === "image" && node.filePath && node.metadata?.legacyAssetId);
}

function requireReferenceFiles(input, verifiedFiles = []) {
  if (input.requiresReferenceFiles === true && !verifiedFiles.length) throw Object.assign(new Error("当前任务必须引用至少一张真实本地图片，不能退化为纯文字生成"), { statusCode: 400 });
}

const REFERENCE_ROLES = new Set(["character", "style", "location", "product", "prop"]);
const RESULT_LABELS = new Set(["needs-review", "backup", "changes", "rejected"]);
const STORYBOARD_VIEW_SHOT_STATUSES = new Set(["all", "draft", "ready", "generating", "review", "complete"]);
const STORYBOARD_VIEW_RESULT_STATUSES = new Set(["all", "needs-review", "main", "backup", "changes", "rejected"]);
const MATRIX_MAX_CELLS = 96;

function nextShotId(shots = []) {
  const used = new Set(shots.map((shot) => String(shot.id)));
  let sequence = Math.max(1, shots.length + 1);
  let id = "S" + String(sequence).padStart(2, "0");
  while (used.has(id)) { sequence += 1; id = "S" + String(sequence).padStart(2, "0"); }
  return id;
}

function createStoryboardShot(project, input = {}) {
  const id = nextShotId(project.shots || []);
  const now = new Date().toISOString();
  const shot = {
    id,
    title: String(input.title || "新分镜").trim().slice(0, 120) || "新分镜",
    purpose: String(input.purpose || "填写镜头职责").trim().slice(0, 500),
    duration: Math.max(1, Math.min(180, Number(input.duration) || 5)),
    model: String(input.model || "dreamina:seedance2.5"),
    quality: String(input.quality || "720p").toLowerCase(),
    status: "draft",
    prompt: String(input.prompt || "").slice(0, 40_000),
    negativePrompt: String(input.negativePrompt || "").slice(0, 10_000),
    requiredAssets: [],
    inputReferences: [],
    notes: "",
    requiredEntityIds: [],
    takes: [],
    selectedTakeId: null,
    stale: false,
    sceneId: project.productionScenes?.[0]?.id || null,
    createdAt: now,
    updatedAt: now,
  };
  project.shots = [...(project.shots || []), shot];
  return { project, shot };
}

function updateStoryboardShot(project, shotId, input = {}) {
  const shot = (project.shots || []).find((item) => item.id === shotId);
  if (!shot) throw Object.assign(new Error("分镜不存在"), { statusCode: 404 });
  const next = { ...shot, updatedAt: new Date().toISOString() };
  if ("title" in input) next.title = String(input.title || "").trim().slice(0, 120) || "未命名分镜";
  if ("purpose" in input) next.purpose = String(input.purpose || "").slice(0, 1000);
  if ("prompt" in input) next.prompt = String(input.prompt || "").slice(0, 40_000);
  if ("negativePrompt" in input) next.negativePrompt = String(input.negativePrompt || "").slice(0, 10_000);
  if ("model" in input) next.model = String(input.model || next.model);
  if ("quality" in input) next.quality = String(input.quality || next.quality).toLowerCase();
  if ("duration" in input) next.duration = Math.max(1, Math.min(180, Number(input.duration) || 5));
  if ("status" in input) next.status = ["draft", "ready", "generating", "review", "complete"].includes(input.status) ? input.status : next.status;
  if ("notes" in input) next.notes = String(input.notes || "").slice(0, 4000);
  if ("inputReferences" in input) {
    const assetMap = new Map((project.assets || []).map((asset) => [String(asset.id), asset]));
    next.inputReferences = (Array.isArray(input.inputReferences) ? input.inputReferences : [])
      .map((reference) => {
        const asset = assetMap.get(String(reference?.assetId || ""));
        if (!asset) return null;
        return { assetId: String(asset.id), logicalId: String(asset.logicalId || asset.id), role: REFERENCE_ROLES.has(reference?.role) ? reference.role : "style", label: String(reference?.label || asset.name || asset.logicalId || asset.id).slice(0, 80) };
      })
      .filter(Boolean)
      .filter((reference, index, references) => references.findIndex((item) => item.assetId === reference.assetId) === index)
      .slice(0, 24)
      .map((reference, index) => ({ ...reference, order: index + 1 }));
    next.requiredAssets = [...new Set(next.inputReferences.map((reference) => reference.logicalId))];
  }
  if ("requiredAssets" in input) {
    const allowed = new Set((project.assets || []).map((asset) => String(asset.logicalId || asset.id)));
    next.requiredAssets = [...new Set((Array.isArray(input.requiredAssets) ? input.requiredAssets : []).map(String))].filter((id) => allowed.has(id));
  }
  project.shots = project.shots.map((item) => item.id === shotId ? next : item);
  return { project, shot: next };
}

function reorderStoryboardShots(project, ids = []) {
  const order = [...new Set((Array.isArray(ids) ? ids : []).map(String))];
  const current = new Map((project.shots || []).map((shot) => [String(shot.id), shot]));
  const sorted = order.map((id) => current.get(id)).filter(Boolean);
  const mentioned = new Set(sorted.map((shot) => String(shot.id)));
  project.shots = [...sorted, ...(project.shots || []).filter((shot) => !mentioned.has(String(shot.id)))];
  return project;
}

function setReferencePin(project, input = {}) {
  const assetId = String(input.assetId || "");
  const asset = (project.assets || []).find((item) => item.id === assetId);
  if (!asset) throw Object.assign(new Error("参考素材不存在"), { statusCode: 404 });
  const role = REFERENCE_ROLES.has(input.role) ? input.role : "style";
  const pin = { assetId, role, label: String(input.label || asset.name || asset.logicalId || asset.id).trim().slice(0, 80), pinnedAt: new Date().toISOString() };
  project.referencePins = [...(project.referencePins || []).filter((item) => item.assetId !== assetId), pin];
  return { project, pin };
}

function removeReferencePin(project, assetId) {
  project.referencePins = (project.referencePins || []).filter((item) => item.assetId !== assetId);
  return project;
}

function saveStoryboardView(project, input = {}) {
  const now = new Date().toISOString();
  const id = safeId(input.id || "view-" + randomUUID(), "view-" + Date.now().toString(36));
  const name = String(input.name || "").trim().slice(0, 80);
  if (!name) throw Object.assign(new Error("筛选视图需要名称"), { statusCode: 400 });
  const view = {
    id,
    name,
    query: String(input.query || "").trim().slice(0, 200),
    shotStatus: STORYBOARD_VIEW_SHOT_STATUSES.has(input.shotStatus) ? input.shotStatus : "all",
    resultStatus: STORYBOARD_VIEW_RESULT_STATUSES.has(input.resultStatus) ? input.resultStatus : "all",
    createdAt: now,
    updatedAt: now,
  };
  const current = Array.isArray(project.storyboardViews) ? project.storyboardViews : [];
  const existing = current.find((item) => item.id === id);
  if (existing) view.createdAt = existing.createdAt || now;
  project.storyboardViews = [view, ...current.filter((item) => item.id !== id)].slice(0, 24);
  return { project, view };
}

function removeStoryboardView(project, viewId) {
  const before = (project.storyboardViews || []).length;
  project.storyboardViews = (project.storyboardViews || []).filter((item) => item.id !== viewId);
  if (before === project.storyboardViews.length) throw Object.assign(new Error("筛选视图不存在"), { statusCode: 404 });
  return project;
}

function saveExperimentRecipe(project, input = {}) {
  const now = new Date().toISOString();
  const id = safeId(input.id || "recipe-" + randomUUID(), "recipe-" + Date.now().toString(36));
  const recipe = {
    id,
    title: String(input.title || "未命名实验配方").trim().slice(0, 120) || "未命名实验配方",
    hypothesis: String(input.hypothesis || "").trim().slice(0, 2000),
    singleVariable: String(input.singleVariable || "").trim().slice(0, 500),
    baselineInputIds: [...new Set((Array.isArray(input.baselineInputIds) ? input.baselineInputIds : []).map(String))].slice(0, 24),
    shotIds: [...new Set((Array.isArray(input.shotIds) ? input.shotIds : []).map(String))].slice(0, 50),
    modelKeys: [...new Set((Array.isArray(input.modelKeys) ? input.modelKeys : []).map(String))].slice(0, 6),
    ratios: [...new Set((Array.isArray(input.ratios) ? input.ratios : []).map(String))].slice(0, 4),
    parameters: input.parameters && typeof input.parameters === "object" ? input.parameters : {},
    resultNodeIds: [...new Set((Array.isArray(input.resultNodeIds) ? input.resultNodeIds : []).map(String))].slice(0, 24),
    reviewSessionId: input.reviewSessionId ? String(input.reviewSessionId) : null,
    verdict: String(input.verdict || "").slice(0, 2000),
    status: ["draft", "validated", "retired"].includes(input.status) ? input.status : "draft",
    createdAt: now,
    updatedAt: now,
  };
  const current = project.experimentRecipes || [];
  const previous = current.find((item) => item.id === id);
  if (previous) recipe.createdAt = previous.createdAt || now;
  project.experimentRecipes = [recipe, ...current.filter((item) => item.id !== id)].slice(0, 48);
  return { project, recipe };
}

function removeExperimentRecipe(project, recipeId) {
  const before = (project.experimentRecipes || []).length;
  project.experimentRecipes = (project.experimentRecipes || []).filter((item) => item.id !== recipeId);
  if (before === project.experimentRecipes.length) throw Object.assign(new Error("实验配方不存在"), { statusCode: 404 });
  return project;
}

function selectedAssetsForShot(project, shot) {
  const assets = Array.isArray(project.assets) ? project.assets : [];
  const exactReferences = (shot.inputReferences || []).map((reference) => assets.find((asset) => String(asset.id) === String(reference.assetId))).filter(Boolean);
  if (exactReferences.length) return exactReferences;
  const selected = [];
  for (const logicalId of [...new Set((shot.requiredAssets || []).map(String))]) {
    const versions = assets.filter((asset) => String(asset.logicalId || asset.id) === logicalId);
    const asset = versions.find((item) => item.locked === true) || [...versions].sort((a, b) => Number(b.version || 0) - Number(a.version || 0))[0];
    if (asset) selected.push(asset);
  }
  return selected;
}

function durationSupported(model, duration) {
  const value = Number(duration);
  const rule = model.duration || {};
  if (Array.isArray(rule.values) && !rule.values.map(Number).includes(value)) return false;
  if (Number.isFinite(Number(rule.min)) && value < Number(rule.min)) return false;
  if (Number.isFinite(Number(rule.max)) && value > Number(rule.max)) return false;
  return Number.isFinite(value) && value > 0;
}

function modelBilling(model, quality) {
  const verifiedZero = model.key === "pixverse:gemini-3.1-flash" && String(quality || "").toLowerCase() === "2160p";
  if (model.billing === "unlimited") return {
    billing: "unlimited",
    estimatedRule: "Higgsfield 网页 Unlimited 权益有效且开关开启时为 0 credits；提交前仍核对页面状态",
  };
  if (model.billing === "membership") return {
    billing: "membership",
    estimatedRule: "会员额度、积分和模型可用性以平台当前提交页为准；每个网页会员任务仍需本人单独确认一次",
  };
  if (verifiedZero) return {
    billing: "verified-zero",
    estimatedRule: "PixVerse Premium 账户 Nano Banana 2 2160p 已完成 0 credits 实测；仍以本次 CLI 返回为最终记录",
  };
  return {
    billing: "credits-or-platform-rule",
    estimatedRule: "以平台提交页或 CLI 返回为准；当前模型目录没有稳定的精确积分预估",
  };
}

function buildTaskMatrixDraft(project, input = {}, modelCatalog = MODEL_CATALOG) {
  const shotIds = [...new Set((Array.isArray(input.shotIds) ? input.shotIds : []).map(String))].slice(0, 50);
  const modelKeys = [...new Set((Array.isArray(input.modelKeys) ? input.modelKeys : []).map(String))].slice(0, 6);
  const ratios = [...new Set((Array.isArray(input.ratios) ? input.ratios : []).map(String))].slice(0, 4);
  const quantity = Math.max(1, Math.min(4, Number(input.quantity) || 1));
  if (!shotIds.length) throw Object.assign(new Error("任务矩阵至少选择一个分镜"), { statusCode: 400 });
  if (!modelKeys.length) throw Object.assign(new Error("任务矩阵至少选择一个视频模型"), { statusCode: 400 });
  if (!ratios.length) throw Object.assign(new Error("任务矩阵至少选择一个画幅"), { statusCode: 400 });
  const total = shotIds.length * modelKeys.length * ratios.length * quantity;
  if (total > MATRIX_MAX_CELLS) throw Object.assign(new Error("任务矩阵共 " + total + " 个任务，超过单批 " + MATRIX_MAX_CELLS + " 个上限；请拆成多批"), { statusCode: 400 });
  const shotMap = new Map((project.shots || []).map((shot) => [String(shot.id), shot]));
  const modelMap = new Map(modelCatalog.filter((model) => model.kind === "video").map((model) => [model.key, model]));
  const requestedQuality = String(input.quality || "").toLowerCase();
  const requestedDuration = Math.max(1, Number(input.duration) || 5);
  const cells = [];
  for (const shotId of shotIds) {
    const shot = shotMap.get(shotId);
    for (const modelKey of modelKeys) {
      const model = modelMap.get(modelKey);
      for (const aspectRatio of ratios) {
        for (let variantIndex = 1; variantIndex <= quantity; variantIndex += 1) {
          const quality = requestedQuality || String(model?.qualities?.[0] || shot?.quality || "720p").toLowerCase();
          const duration = Number(input.duration) || Number(shot?.duration) || requestedDuration;
          const errors = [];
          const warnings = [];
          if (!shot) errors.push("分镜不存在");
          if (shot && !String(shot.prompt || "").trim()) errors.push("Prompt 为空");
          if (!model) errors.push("视频模型不存在");
          if (model && !model.ratios?.includes(aspectRatio)) errors.push(model.label + " 不支持画幅 " + aspectRatio);
          if (model && !model.qualities?.map((item) => String(item).toLowerCase()).includes(quality)) errors.push(model.label + " 不支持清晰度 " + quality);
          if (model && !durationSupported(model, duration)) errors.push(model.label + " 不支持 " + duration + " 秒");
          const referenceAssets = shot ? selectedAssetsForShot(project, shot) : [];
          if (model && referenceAssets.length > Number(model.maxReferences ?? 99)) errors.push(model.label + " 最多支持 " + model.maxReferences + " 份参考");
          if (model && referenceAssets.length && !model.modes?.some((mode) => ["image", "reference"].includes(mode))) errors.push(model.label + " 不支持参考素材");
          if (model && !referenceAssets.length && !model.modes?.includes("text")) errors.push(model.label + " 必须提供参考素材");
          const billingInfo = model ? modelBilling(model, quality) : { billing: "unknown", estimatedRule: "模型无效，无法估算" };
          const individual = model && ["browser-member", "manual-member"].includes(model.execution);
          if (individual) warnings.push("网页会员通道：建立任务后仍需逐项本人确认");
          cells.push({
            id: "cell-" + randomUUID(),
            shotId,
            shotTitle: String(shot?.title || shotId),
            modelKey,
            modelLabel: String(model?.label || modelKey),
            provider: String(model?.provider || ""),
            execution: String(model?.execution || "cli"),
            billing: billingInfo.billing,
            estimatedRule: billingInfo.estimatedRule,
            aspectRatio,
            quality,
            duration,
            variantIndex,
            referenceAssetIds: referenceAssets.map((asset) => String(asset.id)),
            errors,
            warnings,
            requiresIndividualConfirmation: Boolean(individual),
            status: errors.length ? "invalid" : "ready",
            taskId: null,
          });
        }
      }
    }
  }
  const count = (predicate) => cells.filter(predicate).length;
  const now = new Date().toISOString();
  return {
    id: "matrix-" + randomUUID(),
    title: String(input.title || "分镜批量生成").trim().slice(0, 100) || "分镜批量生成",
    status: count((cell) => cell.status === "ready") ? "ready" : "draft",
    parameters: { shotIds, modelKeys, ratios, quantity, quality: requestedQuality || null, duration: Number(input.duration) || null },
    summary: {
      totalTasks: cells.length,
      ready: count((cell) => cell.status === "ready"),
      invalid: count((cell) => cell.status === "invalid"),
      membership: count((cell) => cell.billing === "membership"),
      unlimited: count((cell) => cell.billing === "unlimited"),
      verifiedZero: count((cell) => cell.billing === "verified-zero"),
      unknownCost: count((cell) => cell.billing === "credits-or-platform-rule"),
    },
    cells,
    createdAt: now,
    updatedAt: now,
  };
}

function matrixStatus(cells = []) {
  if (!cells.length || cells.every((cell) => ["invalid", "cancelled"].includes(cell.status))) return "cancelled";
  if (cells.some((cell) => cell.status === "running")) return "running";
  if (cells.some((cell) => cell.status === "awaiting-individual-confirmation")) return "awaiting-individual-confirmation";
  const succeeded = cells.filter((cell) => ["submitted", "complete"].includes(cell.status)).length;
  const failed = cells.filter((cell) => ["failed", "invalid"].includes(cell.status)).length;
  if (succeeded && failed) return "partial";
  if (succeeded && succeeded + failed === cells.length) return failed ? "partial" : "complete";
  if (failed && failed === cells.length) return "failed";
  return "confirmed";
}

async function preflightTaskMatrix(projectId, input = {}) {
  const { root, project } = await ensureProject(projectId);
  const matrix = buildTaskMatrixDraft(project, input);
  const assets = new Map((project.assets || []).map((asset) => [String(asset.id), asset]));
  for (const cell of matrix.cells) {
    for (const assetId of cell.referenceAssetIds) {
      const asset = assets.get(assetId);
      if (!asset?.relativePath) {
        cell.errors.push("参考素材缺少本地文件：" + assetId);
        continue;
      }
      try {
        const info = await stat(resolveInside(root, asset.relativePath));
        if (!info.isFile()) cell.errors.push("参考素材不是文件：" + asset.name);
      } catch {
        cell.errors.push("参考素材文件不存在：" + asset.relativePath);
      }
    }
    if (cell.errors.length) cell.status = "invalid";
  }
  matrix.summary.ready = matrix.cells.filter((cell) => cell.status === "ready").length;
  matrix.summary.invalid = matrix.cells.filter((cell) => cell.status === "invalid").length;
  matrix.status = matrix.summary.ready ? "ready" : "draft";
  project.taskMatrices = [matrix, ...(project.taskMatrices || []).filter((item) => item.id !== matrix.id)].slice(0, 12);
  const updated = await writeProject(project);
  graphStore.syncProject(updated);
  return { matrix, storyboard: storyboardPayload(updated, graphStore.getGraph(projectId)) };
}

function taskContextForAssets(graph, assetIds = []) {
  const selected = new Set(assetIds.map(String));
  return (graph.nodes || []).filter((node) => selected.has(String(node.metadata?.legacyAssetId || ""))).map((node) => node.id);
}

async function confirmTaskMatrix(projectId, matrixId, input = {}) {
  if (input.confirmed !== true) throw Object.assign(new Error("需要明确确认任务矩阵后才能建立任务"), { statusCode: 400 });
  const { project } = await ensureProject(projectId);
  const matrix = (project.taskMatrices || []).find((item) => item.id === matrixId);
  if (!matrix) throw Object.assign(new Error("任务矩阵不存在"), { statusCode: 404 });
  if (!["ready", "partial"].includes(matrix.status)) throw Object.assign(new Error("任务矩阵当前状态不可确认：" + matrix.status), { statusCode: 409 });
  graphStore.syncProject(project);
  const graph = graphStore.getGraph(projectId);
  for (const cell of matrix.cells) {
    if (cell.status !== "ready") continue;
    const shot = (project.shots || []).find((item) => item.id === cell.shotId);
    try {
      const task = await createTaskPlan(projectId, {
        operation: "video",
        modelKey: cell.modelKey,
        prompt: shot?.prompt || "",
        context: taskContextForAssets(graph, cell.referenceAssetIds),
        requiresReferenceFiles: cell.referenceAssetIds.length > 0,
        targetShotId: cell.shotId,
        quality: cell.quality,
        aspectRatio: cell.aspectRatio,
        duration: cell.duration,
        mode: "manual",
        autoExecute: false,
      });
      cell.taskId = task.id;
      if (cell.requiresIndividualConfirmation) {
        cell.status = "awaiting-individual-confirmation";
      } else {
        cell.status = "running";
        try {
          const executed = await executeTaskPlan(projectId, task.id);
          cell.status = ["complete", "result-ready"].includes(executed.status) ? "complete" : "submitted";
        } catch (error) {
          cell.status = "failed";
          cell.error = String(error.message || error).slice(0, 1000);
        }
      }
    } catch (error) {
      cell.status = "failed";
      cell.error = String(error.message || error).slice(0, 1000);
    }
  }
  matrix.status = matrixStatus(matrix.cells);
  matrix.confirmedAt = new Date().toISOString();
  matrix.updatedAt = matrix.confirmedAt;
  const latest = (await ensureProject(projectId)).project;
  latest.taskMatrices = (latest.taskMatrices || []).map((item) => item.id === matrix.id ? matrix : item);
  const updated = await writeProject(latest);
  graphStore.syncProject(updated);
  return { matrix, storyboard: storyboardPayload(updated, graphStore.getGraph(projectId)) };
}

async function cancelTaskMatrix(projectId, matrixId) {
  const { project } = await ensureProject(projectId);
  const matrix = (project.taskMatrices || []).find((item) => item.id === matrixId);
  if (!matrix) throw Object.assign(new Error("任务矩阵不存在"), { statusCode: 404 });
  for (const cell of matrix.cells || []) {
    if (cell.taskId && ["ready", "running", "awaiting-individual-confirmation"].includes(cell.status)) {
      try { graphStore.cancelTask(projectId, cell.taskId); } catch { /* Submitted child tasks cannot be revoked. */ }
    }
    if (["ready", "running", "awaiting-individual-confirmation"].includes(cell.status)) cell.status = "cancelled";
  }
  matrix.status = matrixStatus(matrix.cells);
  matrix.cancelledAt = new Date().toISOString();
  matrix.updatedAt = matrix.cancelledAt;
  const updated = await writeProject(project);
  graphStore.syncProject(updated);
  return { matrix, storyboard: storyboardPayload(updated, graphStore.getGraph(projectId)) };
}

const REVIEW_SCORE_KEYS = ["clarity", "stability", "consistency", "composition", "textSafety"];

function normalizedReviewPrompt(node) {
  return String(node?.prompt || "").trim().toLowerCase().replace(/\s+/g, " ").slice(0, 20_000);
}

function reviewInputDescriptor(graph, node) {
  const sourceIds = (graph.edges || [])
    .filter((edge) => edge.source === node.id && ["derived-from", "references", "source-input"].includes(edge.predicate))
    .map((edge) => String(edge.target))
    .sort();
  return { prompt: normalizedReviewPrompt(node), sourceIds };
}

function reviewInputSignature(graph, node) {
  return createHash("sha256").update(JSON.stringify(reviewInputDescriptor(graph, node))).digest("hex");
}

function buildReviewSessionDraft(project, graph, input = {}) {
  const nodeIds = [...new Set((Array.isArray(input.nodeIds) ? input.nodeIds : []).map(String))].slice(0, 12);
  if (nodeIds.length < 2) throw Object.assign(new Error("公平比较至少选择 2 个结果"), { statusCode: 400 });
  const nodeMap = new Map((graph.nodes || []).map((node) => [node.id, node]));
  const nodes = nodeIds.map((id) => nodeMap.get(id));
  if (nodes.some((node) => !node || !node.filePath || !["image", "video"].includes(node.mediaKind))) throw Object.assign(new Error("公平比较只接受有真实文件的图片或视频结果"), { statusCode: 400 });
  if (new Set(nodes.map((node) => node.mediaKind)).size !== 1) throw Object.assign(new Error("同一比较会话不能混合图片和视频"), { statusCode: 400 });
  const signatures = nodes.map((node) => reviewInputSignature(graph, node));
  if (new Set(signatures).size !== 1) throw Object.assign(new Error("所选结果的 Prompt 或显式输入来源不一致，不能建立公平比较"), { statusCode: 400 });
  const now = new Date().toISOString();
  return {
    id: "review-" + randomUUID(),
    title: String(input.title || "同输入盲审").trim().slice(0, 120) || "同输入盲审",
    status: input.blind === false ? "revealed" : "blind",
    inputSignature: signatures[0],
    inputSnapshot: reviewInputDescriptor(graph, nodes[0]),
    mediaKind: nodes[0].mediaKind,
    candidates: nodes.map((node, index) => ({
      id: "candidate-" + randomUUID(),
      nodeId: node.id,
      blindLabel: String.fromCharCode(65 + index),
      title: String(node.title || "候选 " + (index + 1)),
      filePath: node.filePath,
      modelKey: String(node.model || ""),
      provider: String(node.platform || ""),
      scores: null,
      overallScore: null,
      reason: "",
      verdict: "pending",
      qc: null,
    })),
    winnerCandidateId: null,
    createdAt: now,
    updatedAt: now,
    revealedAt: input.blind === false ? now : null,
  };
}

function laplacianVariance(data, width, height) {
  if (width < 3 || height < 3) return 0;
  let sum = 0;
  let square = 0;
  let count = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = y * width + x;
      const value = 4 * data[index] - data[index - 1] - data[index + 1] - data[index - width] - data[index + width];
      sum += value;
      square += value * value;
      count += 1;
    }
  }
  const mean = sum / Math.max(1, count);
  return Math.max(0, square / Math.max(1, count) - mean * mean);
}

function edgeLuma(data, width, height) {
  const band = Math.max(1, Math.round(Math.min(width, height) * 0.04));
  let border = 0;
  let borderCount = 0;
  let center = 0;
  let centerCount = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const value = data[y * width + x];
      if (x < band || y < band || x >= width - band || y >= height - band) { border += value; borderCount += 1; }
      else if (x > width * 0.25 && x < width * 0.75 && y > height * 0.25 && y < height * 0.75) { center += value; centerCount += 1; }
    }
  }
  return { border: border / Math.max(1, borderCount), center: center / Math.max(1, centerCount) };
}

function differenceHash(data, width, height) {
  let bits = "";
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width - 1; x += 1) bits += data[y * width + x] > data[y * width + x + 1] ? "1" : "0";
  }
  return BigInt("0b" + bits).toString(16).padStart(16, "0");
}

function hashDistance(a = "", b = "") {
  if (!a || !b || a.length !== b.length) return 99;
  let distance = 0;
  for (let index = 0; index < a.length; index += 1) {
    let value = parseInt(a[index], 16) ^ parseInt(b[index], 16);
    while (value) { distance += value & 1; value >>= 1; }
  }
  return distance;
}

async function inspectReviewFile(root, candidate, expectedRatio = "") {
  const absolutePath = resolveInside(root, candidate.filePath);
  const info = await stat(absolutePath);
  if (!info.isFile()) throw new Error("质检对象不是文件：" + candidate.filePath);
  if (candidate.filePath.match(/\.(mp4|mov|m4v|webm|mkv)$/i)) {
    const { stdout } = await execFileAsync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height,duration:format=duration,size", "-of", "json", absolutePath], { timeout: 30_000, maxBuffer: 2_000_000 });
    const output = JSON.parse(stdout);
    const video = (output.streams || []).find((stream) => stream.codec_type === "video") || {};
    const width = Number(video.width) || 0;
    const height = Number(video.height) || 0;
    return { kind: "video", width, height, size: info.size, duration: Number(video.duration || output.format?.duration) || 0, aspectRatio: width && height ? width / height : null, expectedRatio, resolutionRisk: width < 720 || height < 720, blackBarRisk: "manual-review", blurRisk: "manual-review", duplicateRisk: "pending-batch-check", watermarkRisk: "manual-review" };
  }
  const buffer = await readFile(absolutePath);
  const image = sharp(buffer, { failOn: "none" });
  const metadata = await image.metadata();
  const width = Number(metadata.width) || 0;
  const height = Number(metadata.height) || 0;
  const sample = await image.clone().resize(192, 192, { fit: "fill" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const focus = laplacianVariance(sample.data, sample.info.width, sample.info.height);
  const luma = edgeLuma(sample.data, sample.info.width, sample.info.height);
  const hashSample = await image.clone().resize(9, 8, { fit: "fill" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const exactHash = createHash("sha256").update(buffer).digest("hex");
  const dHash = differenceHash(hashSample.data, hashSample.info.width, hashSample.info.height);
  const target = String(expectedRatio || "").match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/);
  const targetRatio = target ? Number(target[1]) / Number(target[2]) : null;
  const actualRatio = width && height ? width / height : null;
  return {
    kind: "image",
    width,
    height,
    size: info.size,
    aspectRatio: actualRatio,
    expectedRatio,
    ratioMismatch: Boolean(targetRatio && actualRatio && Math.abs(actualRatio - targetRatio) / targetRatio > 0.035),
    resolutionRisk: width < 1024 || height < 1024,
    blackBarRisk: luma.border < 10 && luma.center > 26,
    blurScore: Math.round(focus * 10) / 10,
    blurRisk: focus < 45,
    exactHash,
    dHash,
    duplicateRisk: "pending-batch-check",
    watermarkRisk: /watermark|logo|水印/i.test(candidate.title + " " + candidate.filePath) ? "filename-signal" : "manual-review",
    checkedAt: new Date().toISOString(),
  };
}

function markReviewDuplicates(candidates = []) {
  for (let left = 0; left < candidates.length; left += 1) {
    for (let right = left + 1; right < candidates.length; right += 1) {
      const a = candidates[left];
      const b = candidates[right];
      if (!a.qc || !b.qc) continue;
      const exact = a.qc.exactHash && a.qc.exactHash === b.qc.exactHash;
      const distance = hashDistance(a.qc.dHash, b.qc.dHash);
      if (exact || distance <= 5) {
        a.qc.duplicateRisk = { candidateId: b.id, exact, distance };
        b.qc.duplicateRisk = { candidateId: a.id, exact, distance };
      } else {
        if (a.qc.duplicateRisk === "pending-batch-check") a.qc.duplicateRisk = false;
        if (b.qc.duplicateRisk === "pending-batch-check") b.qc.duplicateRisk = false;
      }
    }
  }
  return candidates;
}

function publicReviewSession(session, projectId = "") {
  const revealed = Boolean(session.revealedAt);
  return {
    ...session,
    candidates: (session.candidates || []).map((candidate) => {
      const publicCandidate = {
        ...candidate,
        previewUrl: "/api/v2/projects/" + encodeURIComponent(projectId) + "/review-sessions/" + encodeURIComponent(session.id) + "/candidates/" + encodeURIComponent(candidate.id) + "/media",
      };
      if (revealed) return publicCandidate;
      delete publicCandidate.filePath;
      return { ...publicCandidate, title: "候选 " + candidate.blindLabel, modelKey: "", provider: "" };
    }),
  };
}

async function createReviewSession(projectId, input = {}) {
  const { root, project } = await ensureProject(projectId);
  graphStore.syncProject(project);
  const graph = graphStore.getGraph(projectId);
  const session = buildReviewSessionDraft(project, graph, input);
  for (const candidate of session.candidates) {
    try { candidate.qc = await inspectReviewFile(root, candidate, project.aspectRatio || ""); }
    catch (error) { candidate.qc = { error: String(error.message || error), checkedAt: new Date().toISOString() }; }
  }
  markReviewDuplicates(session.candidates);
  project.reviewSessions = [session, ...(project.reviewSessions || []).filter((item) => item.id !== session.id)].slice(0, 24);
  await writeProject(project);
  return publicReviewSession(session, projectId);
}

function updateModelInsight(project, candidate, score, won, reason) {
  if (!candidate.modelKey) return;
  const current = (project.modelInsights || []).find((item) => item.modelKey === candidate.modelKey) || { modelKey: candidate.modelKey, reviews: 0, wins: 0, averageScore: 0, lastReason: "" };
  const reviews = current.reviews + (candidate.scoredAt ? 0 : 1);
  const averageScore = candidate.scoredAt ? current.averageScore : Math.round(((current.averageScore * current.reviews) + score) / Math.max(1, reviews));
  const next = { ...current, reviews, wins: current.wins + (won ? 1 : 0), averageScore, lastReason: reason || current.lastReason, updatedAt: new Date().toISOString() };
  project.modelInsights = [next, ...(project.modelInsights || []).filter((item) => item.modelKey !== candidate.modelKey)].slice(0, 100);
}

function applyReviewScore(project, sessionId, candidateId, input = {}) {
  const session = (project.reviewSessions || []).find((item) => item.id === sessionId);
  if (!session) throw Object.assign(new Error("比较会话不存在"), { statusCode: 404 });
  const candidate = (session.candidates || []).find((item) => item.id === candidateId);
  if (!candidate) throw Object.assign(new Error("比较候选不存在"), { statusCode: 404 });
  const scores = Object.fromEntries(REVIEW_SCORE_KEYS.map((key) => [key, Math.max(0, Math.min(100, Number(input.scores?.[key]) || 0))]));
  const overallScore = Math.round(REVIEW_SCORE_KEYS.reduce((sum, key) => sum + scores[key], 0) / REVIEW_SCORE_KEYS.length);
  const reason = String(input.reason || "").trim().slice(0, 2000);
  if (!reason) throw Object.assign(new Error("评分需要填写选择理由"), { statusCode: 400 });
  const won = input.winner === true && session.winnerCandidateId !== candidateId;
  updateModelInsight(project, candidate, overallScore, won, reason);
  candidate.scores = scores;
  candidate.overallScore = overallScore;
  candidate.reason = reason;
  candidate.verdict = won ? "winner" : input.verdict === "changes" ? "changes" : input.verdict === "rejected" ? "rejected" : "scored";
  candidate.scoredAt = new Date().toISOString();
  if (won) {
    session.winnerCandidateId = candidateId;
    for (const item of session.candidates) if (item.id !== candidateId && item.verdict === "winner") item.verdict = "scored";
  }
  session.status = session.candidates.every((item) => item.scoredAt) ? "complete" : session.status;
  session.updatedAt = new Date().toISOString();
  return { project, session };
}

function revealReviewSession(project, sessionId) {
  const session = (project.reviewSessions || []).find((item) => item.id === sessionId);
  if (!session) throw Object.assign(new Error("比较会话不存在"), { statusCode: 404 });
  session.status = "revealed";
  session.revealedAt = new Date().toISOString();
  session.updatedAt = session.revealedAt;
  return { project, session };
}

function createAgentProposal(project, graph, input = {}) {
  const contextIds = [...new Set((Array.isArray(input.contextIds) ? input.contextIds : []).map(String))].slice(0, 24);
  const graphIds = new Set((graph.nodes || []).map((node) => node.id));
  if (!contextIds.length || contextIds.some((id) => !graphIds.has(id))) throw Object.assign(new Error("Agent 写回预览只能使用明确加入的有效上下文"), { statusCode: 400 });
  const kind = ["shot-update", "result-label", "saved-view", "task-matrix", "review-conclusion", "failure-diagnosis"].includes(input.kind) ? input.kind : "shot-update";
  const now = new Date().toISOString();
  let before;
  let after;
  let targetId = String(input.targetId || "");
  if (kind === "shot-update") {
    const allowed = ["title", "purpose", "prompt", "negativePrompt", "status", "requiredAssets"];
    const shot = (project.shots || []).find((item) => item.id === targetId);
    if (!shot) throw Object.assign(new Error("Agent 提案目标分镜不存在"), { statusCode: 404 });
    const contextAllows = (graph.nodes || []).some((node) => contextIds.includes(node.id) && String(node.metadata?.legacyShotId || "") === targetId);
    if (!contextAllows) throw Object.assign(new Error("目标分镜没有明确加入 Agent 上下文"), { statusCode: 400 });
    before = Object.fromEntries(allowed.map((key) => [key, shot[key]]));
    const patch = Object.fromEntries(allowed.filter((key) => key in (input.patch || {})).map((key) => [key, input.patch[key]]));
    if (!Object.keys(patch).length) throw Object.assign(new Error("Agent 分镜提案没有可预览的字段变化"), { statusCode: 400 });
    after = { ...before, ...patch };
  } else if (kind === "result-label") {
    const node = (graph.nodes || []).find((item) => item.id === targetId && contextIds.includes(item.id));
    if (!node) throw Object.assign(new Error("结果节点没有明确加入 Agent 上下文"), { statusCode: 400 });
    const label = String(input.patch?.label || "");
    if (!RESULT_LABELS.has(label)) throw Object.assign(new Error("Agent 结果提案状态无效"), { statusCode: 400 });
    before = { label: String(node.status || "needs-review") };
    after = { label, note: String(input.patch?.note || "").slice(0, 2000) };
  } else if (kind === "saved-view") {
    targetId = "";
    before = null;
    after = { name: String(input.patch?.name || "").slice(0, 80), query: String(input.patch?.query || "").slice(0, 200), shotStatus: input.patch?.shotStatus || "all", resultStatus: input.patch?.resultStatus || "all" };
    if (!after.name) throw Object.assign(new Error("Agent 筛选视图提案需要名称"), { statusCode: 400 });
  } else if (kind === "task-matrix") {
    targetId = "";
    const requestedShotIds = [...new Set((Array.isArray(input.patch?.shotIds) ? input.patch.shotIds : []).map(String))];
    const contextShotIds = new Set((graph.nodes || []).filter((node) => contextIds.includes(node.id)).map((node) => String(node.metadata?.legacyShotId || "")).filter(Boolean));
    if (!requestedShotIds.length || requestedShotIds.some((id) => !contextShotIds.has(id))) throw Object.assign(new Error("Agent 任务矩阵只能包含明确加入上下文的分镜"), { statusCode: 400 });
    before = null;
    after = buildTaskMatrixDraft(project, input.patch || {});
  } else if (kind === "review-conclusion") {
    const session = (project.reviewSessions || []).find((item) => item.id === targetId);
    if (!session) throw Object.assign(new Error("Agent 比较结论目标不存在"), { statusCode: 404 });
    const candidateNodeIds = new Set((session.candidates || []).map((candidate) => candidate.nodeId));
    if (![...candidateNodeIds].some((id) => contextIds.includes(id))) throw Object.assign(new Error("比较候选没有明确加入 Agent 上下文"), { statusCode: 400 });
    const winnerCandidateId = String(input.patch?.winnerCandidateId || "");
    if (winnerCandidateId && !(session.candidates || []).some((candidate) => candidate.id === winnerCandidateId)) throw Object.assign(new Error("Agent 建议的胜出候选不存在"), { statusCode: 400 });
    before = { conclusion: String(session.conclusion || ""), winnerCandidateId: session.winnerCandidateId || null };
    after = { conclusion: String(input.patch?.conclusion || "").trim().slice(0, 4000), winnerCandidateId: winnerCandidateId || session.winnerCandidateId || null };
    if (!after.conclusion) throw Object.assign(new Error("Agent 比较结论不能为空"), { statusCode: 400 });
  } else {
    const node = (graph.nodes || []).find((item) => item.id === targetId && contextIds.includes(item.id));
    if (!node || node.type !== "generation-task") throw Object.assign(new Error("失败诊断只接受明确加入上下文的生成任务"), { statusCode: 400 });
    before = { status: node.status, error: String(node.metadata?.error || node.summary || "") };
    after = { diagnosis: String(input.patch?.diagnosis || "").trim().slice(0, 4000), nextAction: String(input.patch?.nextAction || "").trim().slice(0, 2000) };
    if (!after.diagnosis) throw Object.assign(new Error("Agent 失败诊断不能为空"), { statusCode: 400 });
  }
  const proposal = {
    id: "proposal-" + randomUUID(),
    kind,
    status: "preview",
    title: String(input.title || "Agent 写回建议").trim().slice(0, 120),
    rationale: String(input.rationale || "").trim().slice(0, 4000),
    sourceModel: String(input.sourceModel || ""),
    contextIds,
    targetId,
    before,
    after,
    createdAt: now,
    updatedAt: now,
  };
  project.agentProposals = [proposal, ...(project.agentProposals || []).filter((item) => item.id !== proposal.id)].slice(0, 48);
  return { project, proposal };
}

function acceptAgentProposal(project, graph, proposalId, input = {}) {
  if (input.confirmed !== true) throw Object.assign(new Error("需要明确确认 Agent 差异预览后才能写回"), { statusCode: 400 });
  const proposal = (project.agentProposals || []).find((item) => item.id === proposalId);
  if (!proposal) throw Object.assign(new Error("Agent 提案不存在"), { statusCode: 404 });
  if (proposal.status !== "preview") throw Object.assign(new Error("Agent 提案已经处理"), { statusCode: 409 });
  if (proposal.kind === "shot-update") updateStoryboardShot(project, proposal.targetId, proposal.after);
  if (proposal.kind === "result-label") {
    const node = (graph.nodes || []).find((item) => item.id === proposal.targetId);
    applyResultLabel(project, node, proposal.after);
  }
  if (proposal.kind === "saved-view") saveStoryboardView(project, proposal.after);
  if (proposal.kind === "task-matrix") project.taskMatrices = [proposal.after, ...(project.taskMatrices || []).filter((item) => item.id !== proposal.after.id)].slice(0, 12);
  if (proposal.kind === "review-conclusion") {
    const session = (project.reviewSessions || []).find((item) => item.id === proposal.targetId);
    if (!session) throw Object.assign(new Error("比较会话已不存在"), { statusCode: 404 });
    session.conclusion = proposal.after.conclusion;
    if (proposal.after.winnerCandidateId) session.winnerCandidateId = proposal.after.winnerCandidateId;
    session.updatedAt = new Date().toISOString();
  }
  if (proposal.kind === "failure-diagnosis") project.agentDiagnostics = [{ id: "diagnosis-" + randomUUID(), targetId: proposal.targetId, diagnosis: proposal.after.diagnosis, nextAction: proposal.after.nextAction, sourceProposalId: proposal.id, createdAt: new Date().toISOString() }, ...(project.agentDiagnostics || [])].slice(0, 100);
  proposal.status = "accepted";
  proposal.acceptedAt = new Date().toISOString();
  proposal.updatedAt = proposal.acceptedAt;
  return { project, proposal };
}

function rejectAgentProposal(project, proposalId, input = {}) {
  const proposal = (project.agentProposals || []).find((item) => item.id === proposalId);
  if (!proposal) throw Object.assign(new Error("Agent 提案不存在"), { statusCode: 404 });
  if (proposal.status !== "preview") throw Object.assign(new Error("Agent 提案已经处理"), { statusCode: 409 });
  const reason = String(input.reason || "").trim().slice(0, 2000);
  if (!reason) throw Object.assign(new Error("拒绝 Agent 提案需要填写原因，便于审计"), { statusCode: 400 });
  proposal.status = "rejected";
  proposal.rejectionReason = reason;
  proposal.rejectedAt = new Date().toISOString();
  proposal.updatedAt = proposal.rejectedAt;
  return { project, proposal };
}

function applyResultLabel(project, node, input = {}) {
  if (!node) throw Object.assign(new Error("结果节点不存在"), { statusCode: 404 });
  const label = String(input.label || "");
  if (!RESULT_LABELS.has(label)) throw Object.assign(new Error("不支持的结果状态"), { statusCode: 400 });
  const now = new Date().toISOString();
  const legacyAssetId = String(node.metadata?.legacyAssetId || "");
  if (legacyAssetId) {
    let matched = false;
    project.assets = (project.assets || []).map((asset) => {
      if (asset.id !== legacyAssetId) return asset;
      matched = true;
      return { ...asset, locked: label === "rejected" ? false : asset.locked, metadata: { ...(asset.metadata || {}), reviewStatus: label, reviewNote: String(input.note || "").slice(0, 2000), reviewedAt: now } };
    });
    if (!matched) throw Object.assign(new Error("资产版本已不在当前项目中"), { statusCode: 404 });
    return { project, kind: "asset", label, selectedId: legacyAssetId };
  }
  const shotId = String(node.metadata?.legacyShotId || "");
  const takeId = String(node.metadata?.id || "");
  if (node.type === "video-take" && shotId && takeId) {
    let matched = false;
    project.shots = (project.shots || []).map((shot) => shot.id !== shotId ? shot : {
      ...shot,
      selectedTakeId: label === "rejected" && shot.selectedTakeId === takeId ? null : shot.selectedTakeId,
      takes: (shot.takes || []).map((take) => {
        if (take.id !== takeId) return take;
        matched = true;
        return { ...take, verdict: label, note: String(input.note || "").slice(0, 2000), reviewedAt: now };
      }),
    });
    if (!matched) throw Object.assign(new Error("视频 Take 已不在当前项目中"), { statusCode: 404 });
    return { project, kind: "take", label, selectedId: takeId };
  }
  throw Object.assign(new Error("该节点不支持结果标记"), { statusCode: 400 });
}

function storyboardPayload(project, graph) {
  const normalizeResultStatus = (value) => ["", "ready", "candidate", "pending"].includes(String(value || "")) ? "needs-review" : String(value);
  const nodesByAsset = new Map();
  const nodesByTake = new Map();
  for (const node of graph.nodes || []) {
    if (node.metadata?.legacyAssetId) nodesByAsset.set(String(node.metadata.legacyAssetId), node);
    if (node.type === "video-take" && node.metadata?.legacyShotId && node.metadata?.id) nodesByTake.set(String(node.metadata.legacyShotId) + ":" + String(node.metadata.id), node);
  }
  const assets = (project.assets || []).map((asset) => {
    const node = nodesByAsset.get(String(asset.id));
    return { id: asset.id, logicalId: asset.logicalId || asset.id, name: asset.name || asset.id, relativePath: asset.relativePath || "", mediaKind: node?.mediaKind || "", reviewStatus: asset.locked ? "main" : normalizeResultStatus(asset.metadata?.reviewStatus || node?.status), nodeId: node?.id || "", locked: asset.locked === true };
  });
  const assetById = new Map(assets.map((asset) => [String(asset.id), asset]));
  return {
    project: { id: project.id, title: project.title, aspectRatio: project.aspectRatio || "16:9" },
    assets,
    references: (project.referencePins || []).map((pin) => ({ ...pin, asset: assetById.get(String(pin.assetId)) || null })).filter((pin) => pin.asset),
    views: project.storyboardViews || [],
    matrices: (project.taskMatrices || []).slice(0, 12),
    recipes: (project.experimentRecipes || []).slice(0, 48),
    shots: (project.shots || []).map((shot, index) => {
      const takeCandidates = (shot.takes || []).map((take) => {
        const node = nodesByTake.get(String(shot.id) + ":" + String(take.id));
        return { id: take.id, nodeId: node?.id || "", title: take.title || take.id, relativePath: take.relativePath || take.filePath || "", mediaKind: "video", status: shot.selectedTakeId === take.id ? "main" : normalizeResultStatus(take.verdict) };
      });
      const importedIds = (project.generationJobs || []).filter((job) => job.shotId === shot.id).flatMap((job) => job.importedAssetIds || []);
      const assetCandidates = [...new Set(importedIds)].map((id) => assetById.get(String(id))).filter(Boolean).map((asset) => ({ id: asset.id, nodeId: asset.nodeId, title: asset.name, relativePath: asset.relativePath, mediaKind: asset.mediaKind, status: asset.reviewStatus }));
      const seenCandidates = new Set();
      const candidates = [...takeCandidates, ...assetCandidates].filter((candidate) => {
        const key = candidate.nodeId || candidate.relativePath || candidate.mediaKind + ":" + candidate.id;
        if (seenCandidates.has(key)) return false;
        seenCandidates.add(key);
        return true;
      });
      const inputReferences = (shot.inputReferences || []).map((reference, referenceIndex) => ({ ...reference, order: referenceIndex + 1, asset: assetById.get(String(reference.assetId)) || null })).filter((reference) => reference.asset);
      return { ...shot, inputReferences, order: index + 1, candidates };
    }),
  };
}

async function getStoryboard(projectId) {
  const { project } = await ensureProject(projectId);
  graphStore.syncProject(project);
  return storyboardPayload(project, graphStore.getGraph(projectId));
}

function selectMainVersion(project, node) {
  if (!node) throw Object.assign(new Error("画布节点不存在"), { statusCode: 404 });
  const legacyShotId = String(node.metadata?.legacyShotId || "");
  const takeId = String(node.metadata?.id || "");
  if (legacyShotId && takeId && node.type === "video-take") {
    const shot = (project.shots || []).find((item) => item.id === legacyShotId);
    if (!shot || !(shot.takes || []).some((take) => take.id === takeId)) throw Object.assign(new Error("视频 Take 已不在当前项目中"), { statusCode: 404 });
    project.shots = (project.shots || []).map((item) => item.id === legacyShotId ? { ...item, selectedTakeId: takeId } : item);
    return { project, kind: "take", selectedId: takeId, logicalId: legacyShotId };
  }
  const legacyAssetId = String(node.metadata?.legacyAssetId || "");
  if (legacyAssetId) {
    const target = (project.assets || []).find((asset) => asset.id === legacyAssetId);
    if (!target) throw Object.assign(new Error("资产版本已不在当前项目中"), { statusCode: 404 });
    const logicalId = target.logicalId || target.id;
    project.assets = (project.assets || []).map((asset) => (asset.logicalId || asset.id) === logicalId ? { ...asset, locked: asset.id === target.id } : asset);
    return { project, kind: "asset", selectedId: target.id, logicalId };
  }
  throw Object.assign(new Error("该节点不支持设为主版本"), { statusCode: 400 });
}

function applyTakeReview(project, shotId, takeId, input = {}) {
  const verdict = ["approved", "changes", "rejected"].includes(input.verdict) ? input.verdict : "changes";
  const note = String(input.note || "").trim().slice(0, 2000);
  const score = Math.max(0, Math.min(100, Number(input.score) || 0));
  const shot = (project.shots || []).find((item) => item.id === shotId);
  if (!shot || !(shot.takes || []).some((take) => take.id === takeId)) throw Object.assign(new Error("Take 已不在当前项目中"), { statusCode: 404 });
  project.shots = project.shots.map((item) => item.id === shotId ? {
    ...item,
    selectedTakeId: verdict === "approved" ? takeId : item.selectedTakeId === takeId ? null : item.selectedTakeId,
    takes: item.takes.map((take) => take.id === takeId ? { ...take, verdict, note, score, reviewedAt: new Date().toISOString() } : take),
  } : item);
  return { project, review: { shotId, takeId, verdict, note, score } };
}

async function reviewTake(projectId, nodeId, input = {}) {
  const graph = await syncedGraph(projectId);
  const node = graph.nodes.find((item) => item.id === nodeId);
  if (!node || node.type !== "video-take") throw Object.assign(new Error("请选择一个视频 Take 审片"), { statusCode: 400 });
  const shotId = String(node.metadata?.legacyShotId || "");
  const takeId = String(node.metadata?.id || "");
  const applied = applyTakeReview((await ensureProject(projectId)).project, shotId, takeId, input);
  const updated = await writeProject(applied.project);
  graphStore.syncProject(updated);
  return { graph: graphStore.getGraph(projectId), review: applied.review };
}

async function runCodexAgent(root, prompt) {
  const model = process.env.CREATIVE_OS_MODEL || "gpt-5.6-terra";
  return new Promise((resolve, reject) => {
    const child = spawn("codex", ["exec", "-m", model, "--ephemeral", "--ignore-user-config", "-c", "approval_policy=\"never\"", "--skip-git-repo-check", "-C", root, "-s", "read-only", "-"], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => { child.kill("SIGTERM"); reject(new Error("Codex Local 响应超时")); }, 6 * 60 * 1000);
    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); if (stdout.length > 2_000_000) child.kill("SIGTERM"); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.once("error", reject);
    child.once("close", (code) => { clearTimeout(timer); if (code === 0 && stdout.trim()) resolve(stdout.trim()); else reject(new Error((stderr || stdout || "Codex Local 执行失败").slice(-4000))); });
    child.stdin.end(prompt);
  });
}

async function runAgentMessage(projectId, input) {
  const { root, project } = await ensureProject(projectId);
  const graph = await syncedGraph(projectId);
  const model = availableAgentModels().find((item) => item.key === input.modelKey);
  if (!model) throw Object.assign(new Error("Agent 模型不存在"), { statusCode: 400 });
  if (!model.available) throw Object.assign(new Error("请在 Local Core 环境中配置 DEEPSEEK_API_KEY"), { statusCode: 503 });
  const messages = Array.isArray(input.messages) ? input.messages.slice(-20).map((item) => ({ role: item.role === "assistant" ? "assistant" : "user", content: String(item.content || "").slice(0, 40_000) })) : [];
  if (!messages.length || !messages.at(-1).content.trim()) throw Object.assign(new Error("Agent 消息不能为空"), { statusCode: 400 });
  const context = agentContext(graph, Array.isArray(input.context) ? input.context : []);
  const run = createAgentRun({ modelKey: model.key, prompt: messages.at(-1).content, contextIds: context.map((item) => item.id), kind: "conversation" });
  project.agentRuns = [run, ...(project.agentRuns || []).filter((item) => item.id !== run.id)].slice(0, 100);
  await writeProject(project);
  const system = ["你是创意现场 3.0 的影像制作 Agent。", "先理解任务和所选画布上下文，再给出可执行的下一步。", "涉及生图、视频或其他扣积分操作时，只提出计划、模型和参数建议，不声称已经执行。", "当前画布上下文：", JSON.stringify(context, null, 2)].join("\n\n");
  try {
    let content = "";
    let usage = null;
    if (model.provider === "codex") {
      const transcript = messages.map((item) => `${item.role === "assistant" ? "Agent" : "用户"}：${item.content}`).join("\n\n");
      content = await runCodexAgent(root, system + "\n\n" + transcript);
    } else {
      const response = await fetch("https://api.deepseek.com/chat/completions", { method: "POST", headers: { Authorization: "Bearer " + process.env.DEEPSEEK_API_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ model: model.key === "deepseek:v4-pro" ? "deepseek-v4-pro" : "deepseek-v4-flash", messages: [{ role: "system", content: system }, ...messages], thinking: { type: model.key === "deepseek:v4-pro" ? "enabled" : "disabled" }, stream: false }) });
      const output = await response.json();
      if (!response.ok) throw Object.assign(new Error(output.error?.message || "DeepSeek Agent 请求失败"), { statusCode: response.status });
      content = String(output.choices?.[0]?.message?.content || "").trim();
      usage = output.usage || null;
    }
    const latest = (await ensureProject(projectId)).project;
    const completedRun = finishAgentRun(run, { output: content });
    latest.agentRuns = [completedRun, ...(latest.agentRuns || []).filter((item) => item.id !== run.id)].slice(0, 100);
    await writeProject(latest);
    return { model, content, usage, run: completedRun };
  } catch (error) {
    const latest = (await ensureProject(projectId)).project;
    const failedRun = finishAgentRun(run, { error: error instanceof Error ? error.message : String(error) });
    latest.agentRuns = [failedRun, ...(latest.agentRuns || []).filter((item) => item.id !== run.id)].slice(0, 100);
    await writeProject(latest);
    throw error;
  }
}

function normalizeTaskPayload(project, model, input, referenceAssetIds) {
  const quality = String(input.quality || model.qualities?.[0] || "720p").toLowerCase();
  const aspectRatio = String(input.aspectRatio || project.aspectRatio || model.ratios?.[0] || "16:9");
  if (model.kind === "image") return {
    model: model.key, prompt: String(input.prompt || "").trim(), quality, aspectRatio,
    count: Math.max(1, Math.min(4, Number(input.count) || 1)), sourceAssetIds: referenceAssetIds,
    targetShotId: input.targetShotId || null, targetEntityId: input.targetEntityId || null,
    logicalId: safeId(input.logicalId || input.assetKind || "agent-result", "agent-result"),
    assetKind: safeId(input.assetKind || "styleframe", "styleframe"),
  };
  return {
    shotId: safeId(input.targetShotId || ""), mode: model.execution === "browser-member" ? "browser-member" : model.execution === "manual-member" ? "manual-member" : input.executionMode === "supervised-web" ? "supervised-web" : "cli",
    model: model.key, prompt: String(input.prompt || "").trim(), quality, aspectRatio,
    duration: Math.max(1, Number(input.duration) || 5), sourceAssetIds: referenceAssetIds,
    autoCreateShot: input.autoCreateShot === true,
    shotTitle: String(input.shotTitle || "素材实验镜头").trim() || "素材实验镜头",
  };
}

async function createTaskPlan(projectId, input) {
  const { root, project } = await ensureProject(projectId);
  const model = getModel(String(input.modelKey || ""), input.operation === "video" ? "video" : "image");
  const prompt = String(input.prompt || "").trim();
  if (!prompt) throw Object.assign(new Error("Prompt 不能为空"), { statusCode: 400 });
  const graph = await syncedGraph(projectId);
  const objectMap = new Map(graph.nodes.map((node) => [node.id, node]));
  const context = [...new Set((input.context || []).map(String))].filter((id) => objectMap.has(id));
  if (!context.length && !model.modes?.includes("text")) throw Object.assign(new Error(model.label + " 需要至少一个画布素材作为输入"), { statusCode: 400 });
  const referenceAssetIds = [];
  const verifiedFiles = [];
  for (const node of referenceCandidateNodes(graph, context)) {
    const id = node.id;
    const legacyAssetId = node.metadata?.legacyAssetId;
    const absolutePath = resolveInside(root, node.filePath);
    const fileStat = await stat(absolutePath);
    if (!fileStat.isFile()) throw new Error("引用素材不是可上传文件：" + node.title);
    referenceAssetIds.push(String(legacyAssetId));
    verifiedFiles.push({ objectId: id, assetId: legacyAssetId, relativePath: node.filePath, mediaKind: "image", size: fileStat.size });
  }
  requireReferenceFiles(input, verifiedFiles);
  if (referenceAssetIds.length > Number(model.maxReferences ?? 99)) throw Object.assign(new Error(model.label + " 最多支持 " + model.maxReferences + " 张参考图"), { statusCode: 400 });
  const mode = input.mode === "auto" ? "auto" : "manual";
  const budgetCap = Number(input.budgetCap);
  if (mode === "auto" && ["browser-member", "manual-member"].includes(model.execution)) throw Object.assign(new Error("会员网页通道只支持本人发起的单次提交，不允许无人值守自动批量运行"), { statusCode: 400 });
  if (mode === "auto") {
    const allowedPlatforms = Array.isArray(input.allowedPlatforms) ? input.allowedPlatforms : [];
    const allowedModels = Array.isArray(input.allowedModels) ? input.allowedModels : [];
    if (!(budgetCap > 0) || !allowedPlatforms.includes(model.provider) || !allowedModels.includes(model.key)) throw Object.assign(new Error("自动执行需要明确预算上限，并把当前平台和模型加入允许范围"), { statusCode: 400 });
  }
  const verifiedZero = model.key === "pixverse:gemini-3.1-flash" && String(input.quality || "").toLowerCase() === "2160p";
  const billing = model.billing === "unlimited" ? "unlimited" : model.billing === "membership" ? "membership" : verifiedZero ? "verified-zero" : "credits-or-platform-rule";
  const estimatedRule = model.billing === "unlimited" ? "Higgsfield 网页 Unlimited 权益有效且开关开启时为 0 credits；提交前仍核对页面状态" : model.billing === "membership" ? "使用海螺会员网页；本人点击一次后，2.0 浏览器伴侣自动上传素材、填写参数并提交。会员额度、积分和可用模型以海螺当前页面为准" : verifiedZero ? "PixVerse Premium 账户 Nano Banana 2 2160p 已完成 0 credits 实测；仍以本次 CLI 返回为最终记录" : "以平台提交页或 CLI 返回为准；当前模型目录未提供稳定的预估积分数";
  const payload = normalizeTaskPayload(project, model, input, referenceAssetIds);
  const task = graphStore.createTask(projectId, { operation: model.kind, mode, status: mode === "auto" ? "policy-approved" : "awaiting-confirmation", modelKey: model.key,
    platform: model.provider, billing, estimatedRule, budgetCap: mode === "auto" ? budgetCap : null, prompt, context,
    payload: { ...payload, verifiedFiles, modelSnapshot: model } });
  if (mode === "auto" && input.autoExecute === true) return executeTaskPlan(projectId, task.id);
  return task;
}

async function createTaskBatch(projectId, input = {}) {
  const requests = Array.isArray(input.requests) ? input.requests.slice(0, 6) : [];
  if (requests.length < 2) throw Object.assign(new Error("多模型批次至少选择 2 个模型"), { statusCode: 400 });
  const operation = input.operation === "video" ? "video" : "image";
  const models = requests.map((request) => getModel(String(request.modelKey || ""), operation));
  if (new Set(models.map((model) => model.key)).size !== models.length) throw Object.assign(new Error("同一批次不能重复选择相同模型"), { statusCode: 400 });
  const batchId = "multi-" + Date.now().toString(36);
  const created = [];
  try {
    for (const [index, request] of requests.entries()) {
      created.push(await createTaskPlan(projectId, {
        ...input,
        ...request,
        operation,
        mode: "manual",
        autoExecute: false,
        allowedPlatforms: [models[index].provider],
        allowedModels: [models[index].key],
        batchId,
      }));
    }
  } catch (error) {
    for (const task of created) {
      try { graphStore.cancelTask(projectId, task.id); graphStore.archiveTask(projectId, task.id); } catch { /* Validation rollback stays best-effort. */ }
    }
    throw error;
  }
  const settled = operation === "video"
    ? await (async () => {
        const results = [];
        for (const task of created) {
          try { results.push({ status: "fulfilled", value: await executeTaskPlan(projectId, task.id) }); }
          catch (reason) { results.push({ status: "rejected", reason }); }
        }
        return results;
      })()
    : await Promise.allSettled(created.map((task) => executeTaskPlan(projectId, task.id)));
  return {
    batchId,
    tasks: settled.map((result, index) => result.status === "fulfilled" ? { ok: true, task: result.value } : { ok: false, task: graphStore.getTask(created[index].id), error: String(result.reason?.message || result.reason) }),
  };
}

function applyVideoTaskToProject(project, payload) {
  let shot = project.shots.find((item) => item.id === payload.shotId);
  if (!shot && payload.autoCreateShot) {
    let sequence = Math.max(1, project.shots.length + 1);
    let id = "S" + String(sequence).padStart(2, "0");
    while (project.shots.some((item) => item.id === id)) { sequence += 1; id = "S" + String(sequence).padStart(2, "0"); }
    shot = {
      id,
      title: payload.shotTitle || "素材实验镜头",
      purpose: "由画布素材直接发起的视频实验",
      duration: payload.duration,
      model: payload.model,
      quality: payload.quality,
      status: "draft",
      shotSize: "中景",
      cameraAngle: "平视",
      lens: "标准 35-50mm",
      composition: "",
      cameraMovement: "按 Prompt 执行",
      lighting: "",
      sound: "",
      dialogue: "",
      subtitle: "",
      transition: "直接切",
      continuityIn: "",
      continuityOut: "",
      continuityAssetId: null,
      aiRisk: "low",
      sceneId: project.scenes?.[0]?.id || null,
      requiredEntityIds: [],
      entryState: "",
      action: "",
      exitState: "",
      prompt: payload.prompt,
      requiredAssets: [],
      takes: [],
      selectedTakeId: null,
      stale: false,
    };
    project.shots.push(shot);
  }
  if (!shot) throw Object.assign(new Error("视频任务需要目标镜头，或允许系统创建素材实验镜头"), { statusCode: 400 });
  const selectedAssets = (payload.sourceAssetIds || []).map((assetId) => project.assets.find((asset) => asset.id === assetId)).filter(Boolean);
  const selectedLogicalIds = selectedAssets.map((asset) => asset.logicalId).filter(Boolean);
  shot.model = payload.model;
  shot.prompt = payload.prompt;
  shot.quality = payload.quality;
  shot.duration = payload.duration;
  shot.requiredAssets = [...new Set([...(shot.requiredAssets || []), ...selectedLogicalIds])];
  project.aspectRatio = payload.aspectRatio;
  return { project, shot, selectedAssets };
}

async function executeTaskPlan(projectId, taskId) {
  const task = graphStore.getTask(taskId);
  if (!task || task.project_id !== projectId) throw Object.assign(new Error("任务计划不存在"), { statusCode: 404 });
  if (!["awaiting-confirmation", "policy-approved", "failed"].includes(task.status)) throw Object.assign(new Error("任务当前状态不可提交：" + task.status), { statusCode: 409 });
  const { project } = await ensureProject(projectId);
  const payload = task.payload;
  graphStore.updateTask(taskId, "queued");
  let endpoint;
  let body;
  if (task.operation === "image") {
    endpoint = "/api/projects/" + encodeURIComponent(projectId) + "/image-generation-batches";
    body = { ...payload, requests: [{ model: payload.model, quality: payload.quality }] };
  } else {
    const { shot } = applyVideoTaskToProject(project, payload);
    await writeProject(project);
    endpoint = "/api/projects/" + encodeURIComponent(projectId) + "/generation-jobs";
    body = { shotId: shot.id, mode: payload.mode };
  }
  try {
    const result = await fetch("http://127.0.0.1:" + PORT + endpoint, { method: "POST", headers: { "Content-Type": "application/json", "X-Creative-OS": "1", Origin: "http://localhost:3100" }, body: JSON.stringify(body) });
    const output = await result.json();
    if (!result.ok) throw new Error(output.error || "平台任务提交失败");
    const taskStatus = ["browser-member", "manual-member"].includes(task.payload?.modelSnapshot?.execution) ? "preparing-files" : "submitted";
    graphStore.updateTask(taskId, taskStatus, output);
    graphStore.syncProject((await ensureProject(projectId)).project);
    return graphStore.getTask(taskId);
  } catch (error) {
    graphStore.updateTask(taskId, "failed", {}, String(error.message || error));
    throw error;
  }
}

async function createReleasePackage(projectId, input) {
  const { root, project } = await ensureProject(projectId);
  const platform = safeId(input.platform || "generic", "generic");
  const id = "release-" + Date.now().toString(36);
  const title = String(input.title || project.title || "发布包").trim();
  const fileBaseName = safeId(input.fileBaseName || project.title || "main", "main");
  const packageRoot = resolveInside(root, "exports", "release-packages", id);
  await mkdir(packageRoot, { recursive: true });
  const copied = [];
  async function include(relativePath, outputName) {
    if (!relativePath) return;
    const source = resolveInside(root, relativePath);
    const info = await stat(source);
    if (!info.isFile()) throw new Error("发布素材不是文件：" + relativePath);
    const target = resolveInside(packageRoot, outputName || path.basename(relativePath));
    await copyFile(source, target);
    copied.push({ source: relativePath, file: path.relative(packageRoot, target), size: info.size });
  }
  const defaultExport = [...(project.exports || [])].reverse().find((item) => item.relativePath);
  const mainVideo = String(input.mainVideo || defaultExport?.relativePath || "");
  if (!mainVideo) throw Object.assign(new Error("发布包需要一个真实主视频文件"), { statusCode: 400 });
  const aspectRatio = String(input.aspectRatio || project.aspectRatio || "16:9");
  const orientation = input.orientation === "vertical" ? "vertical" : input.orientation === "horizontal" ? "horizontal" : (aspectRatio.startsWith("9:") ? "vertical" : "horizontal");
  await include(mainVideo, fileBaseName + "-" + aspectRatio.replace(":", "x") + path.extname(mainVideo));
  for (const [index, cover] of (input.covers || []).slice(0, 6).entries()) await include(String(cover), "cover-" + String(index + 1).padStart(2, "0") + path.extname(String(cover)));
  if (String(input.subtitles || "").trim()) await writeFile(resolveInside(packageRoot, "subtitles.srt"), String(input.subtitles), "utf8");
  const createdAt = new Date().toISOString();
  const manifest = { schemaVersion: 1, id, projectId, projectTitle: project.title, platform, title, description: String(input.description || ""), tags: (input.tags || []).map(String),
    aspectRatio, orientation, fileNaming: { baseName: fileBaseName, mainVideo: copied[0]?.file || null, coverPattern: "cover-XX" }, exportStatus: "ready",
    files: copied, subtitleFile: String(input.subtitles || "").trim() ? "subtitles.srt" : null,
    checklist: { mainVideo: true, cover: copied.some((item) => item.file.startsWith("cover-")), title: Boolean(title), description: Boolean(String(input.description || "").trim()), tags: Boolean((input.tags || []).length), subtitle: Boolean(String(input.subtitles || "").trim()), externalPublishConfirmed: false },
    note: "此包仅用于下载交付；任何真实对外发布仍需用户再次明确确认。", createdAt };
  const manifestPath = resolveInside(packageRoot, "release-package.json");
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  const archivePath = resolveInside(root, "exports", "release-packages", id + ".zip");
  await execFileAsync("/usr/bin/zip", ["-q", "-r", "-X", archivePath, "."], { cwd: packageRoot, timeout: 60_000, maxBuffer: 1024 * 1024 });
  const sourceObjectIds = Array.isArray(input.sourceObjectIds) ? input.sourceObjectIds.map(String) : [];
  graphStore.addReleasePackage(projectId, { id, platform, title, manifestPath: path.relative(root, manifestPath), archivePath: path.relative(root, archivePath), payload: manifest, sourceObjectIds, createdAt });
  return { package: manifest, downloadUrl: "/files/" + encodeURIComponent(projectId) + "/" + path.relative(root, archivePath).split(path.sep).map(encodeURIComponent).join("/") };
}

async function createAssetBundle(projectId, input = {}) {
  const { root, project } = await ensureProject(projectId);
  const graph = await syncedGraph(projectId);
  const requested = new Set(Array.isArray(input.nodeIds) ? input.nodeIds.map(String) : []);
  const nodes = graph.nodes.filter((node) => requested.has(node.id) && node.filePath && ["image", "video"].includes(node.mediaKind));
  if (!nodes.length) throw Object.assign(new Error("请先选择至少一个图片或视频画框"), { statusCode: 400 });
  const id = "asset-bundle-" + Date.now().toString(36);
  const bundleRoot = resolveInside(root, "exports", "asset-bundles", id);
  await mkdir(bundleRoot, { recursive: true });
  const files = [];
  for (const [index, node] of nodes.entries()) {
    const extension = path.extname(node.filePath) || (node.mediaKind === "video" ? ".mp4" : ".png");
    const name = String(index + 1).padStart(2, "0") + "-" + safeId(node.title || node.id, "asset") + extension.toLowerCase();
    await copyFile(resolveInside(root, node.filePath), resolveInside(bundleRoot, name));
    files.push({ nodeId: node.id, title: node.title, source: node.filePath, file: name });
  }
  const manifest = { schemaVersion: 1, id, projectId, projectTitle: project.title, files, createdAt: new Date().toISOString(), note: "批量导出副本；项目内资产正本保持不变。" };
  await writeFile(resolveInside(bundleRoot, "asset-bundle.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  const archivePath = resolveInside(root, "exports", "asset-bundles", id + ".zip");
  await execFileAsync("/usr/bin/zip", ["-q", "-r", "-X", archivePath, "."], { cwd: bundleRoot, timeout: 60_000, maxBuffer: 1024 * 1024 });
  return { bundle: manifest, downloadUrl: "/files/" + encodeURIComponent(projectId) + "/" + path.relative(root, archivePath).split(path.sep).map(encodeURIComponent).join("/") };
}

function snapshotDigest(project, graphState) {
  return createHash("sha256").update(JSON.stringify({ project, graphState })).digest("hex");
}

async function createProjectSnapshot(projectId, input = {}) {
  const { root, project } = await ensureProject(projectId);
  graphStore.syncProject(project);
  const graphState = graphStore.exportProjectState(projectId);
  const createdAt = new Date().toISOString();
  const id = safeId(input.id || "snapshot-" + createdAt.replace(/[:.]/g, "-") + "-" + randomUUID().slice(0, 8), "snapshot-" + Date.now().toString(36));
  const snapshot = { schemaVersion: 1, id, projectId, reason: String(input.reason || "manual").slice(0, 240), project, graphState, createdAt };
  snapshot.digest = snapshotDigest(snapshot.project, snapshot.graphState);
  const directory = resolveInside(root, "snapshots");
  await mkdir(directory, { recursive: true });
  await writeFile(resolveInside(directory, id + ".json"), JSON.stringify(snapshot, null, 2) + "\n", "utf8");
  return { id, projectId, reason: snapshot.reason, createdAt, digest: snapshot.digest, path: path.relative(root, resolveInside(directory, id + ".json")) };
}

async function listProjectSnapshots(projectId) {
  const { root } = await ensureProject(projectId);
  const directory = resolveInside(root, "snapshots");
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    const snapshots = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      try {
        const snapshot = JSON.parse(await readFile(resolveInside(directory, entry.name), "utf8"));
        snapshots.push({ id: snapshot.id, projectId: snapshot.projectId, reason: snapshot.reason, createdAt: snapshot.createdAt, digest: snapshot.digest, valid: snapshot.digest === snapshotDigest(snapshot.project, snapshot.graphState) });
      } catch { snapshots.push({ id: entry.name.replace(/\.json$/, ""), valid: false }); }
    }
    return snapshots.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || ""))).slice(0, 60);
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

async function projectIntegrityReport(projectId) {
  const { root, project } = await ensureProject(projectId);
  graphStore.syncProject(project);
  const graph = graphStore.integrityReport(projectId);
  const paths = [...new Set([
    ...(project.assets || []).map((asset) => asset.relativePath),
    ...(project.shots || []).flatMap((shot) => (shot.takes || []).map((take) => take.relativePath || take.filePath)),
  ].filter(Boolean).map(String))];
  const missingFiles = [];
  let totalBytes = 0;
  for (const relativePath of paths) {
    try {
      const info = await stat(resolveInside(root, relativePath));
      if (!info.isFile()) missingFiles.push(relativePath);
      else totalBytes += info.size;
    } catch { missingFiles.push(relativePath); }
  }
  const duplicateIds = [];
  for (const [kind, values] of [["asset", project.assets || []], ["shot", project.shots || []]]) {
    const seen = new Set();
    for (const item of values) {
      if (seen.has(item.id)) duplicateIds.push(kind + ":" + item.id);
      seen.add(item.id);
    }
  }
  return { ok: graph.ok && missingFiles.length === 0 && duplicateIds.length === 0, checkedAt: new Date().toISOString(), projectId, project: { assetCount: (project.assets || []).length, shotCount: (project.shots || []).length, recipeCount: (project.experimentRecipes || []).length, referencedFileCount: paths.length, totalBytes, missingFiles, duplicateIds }, graph };
}

async function projectMigrationReport(projectId) {
  const { root, manifestPath } = await ensureProject(projectId);
  const raw = JSON.parse(await readFile(manifestPath, "utf8"));
  const sourceSchemaVersion = Math.max(1, Number(raw.schemaVersion) || 1);
  const snapshotFiles = await readdir(resolveInside(root, "snapshots")).catch(() => []);
  return { projectId, sourceSchemaVersion, targetSchemaVersion: 9, requiresMigration: sourceSchemaVersion < 9, compatibleRead: sourceSchemaVersion <= 9, rollbackSnapshots: snapshotFiles.filter((name) => name.endsWith(".json")).length, policy: "显式迁移前创建完整项目快照；旧项目读取时只做内存归一化，不自动覆盖 project.json。" };
}

function projectManifest(project, graph) {
  const assets = (project.assets || []).map((asset) => ({ id: asset.id, logicalId: asset.logicalId || asset.id, version: asset.version || 1, kind: asset.kind || "asset", relativePath: asset.relativePath || "", sha256: asset.sha256 || "", selectedAsMain: asset.locked === true, source: asset.source || "unknown" }));
  const shots = (project.shots || []).map((shot) => ({ id: shot.id, title: shot.title, status: shot.status, model: shot.model, requiredAssets: shot.requiredAssets || [], selectedTakeId: shot.selectedTakeId || null, prompt: shot.prompt || "" }));
  return { schemaVersion: 3, productVersion: "3.0.0", projectId: project.id, projectTitle: project.title, projectSchemaVersion: project.schemaVersion, memoryVersion: project.projectMemory?.version || 1, assets, shots, relations: (graph?.edges || []).map((edge) => ({ source: edge.source, predicate: edge.predicate, target: edge.target })), generatedAt: new Date().toISOString(), reproducibility: "Manifest 保存统一意图、模型、输入关系和文件摘要；平台无 Seed 或模型升级时不承诺像素级完全一致。" };
}

async function restoreProjectSnapshot(projectId, snapshotId, input = {}) {
  if (input.confirmed !== true || String(input.snapshotId || "") !== snapshotId) throw Object.assign(new Error("恢复前需要明确确认并回传完整快照 ID"), { statusCode: 400 });
  const { root } = await ensureProject(projectId);
  const safeSnapshotId = safeId(snapshotId);
  const snapshot = JSON.parse(await readFile(resolveInside(root, "snapshots", safeSnapshotId + ".json"), "utf8"));
  if (snapshot.projectId !== projectId || snapshot.id !== safeSnapshotId) throw Object.assign(new Error("快照项目或 ID 不匹配"), { statusCode: 400 });
  if (snapshot.digest !== snapshotDigest(snapshot.project, snapshot.graphState)) throw Object.assign(new Error("快照完整性校验失败，禁止恢复"), { statusCode: 409 });
  const rollbackSnapshot = await createProjectSnapshot(projectId, { reason: "pre-restore:" + safeSnapshotId });
  const restoredProject = await writeProject(snapshot.project);
  graphStore.restoreProjectState(restoredProject, snapshot.graphState);
  const integrity = await projectIntegrityReport(projectId);
  return { restored: { snapshotId: safeSnapshotId, restoredAt: new Date().toISOString() }, rollbackSnapshot, integrity };
}

async function handleV2Request(request, response, url) {
  if (!url.pathname.startsWith("/api/v2/")) return false;
  try {
    const companion = () => ({ connected: Boolean(browserCompanionHeartbeat && Date.now() - Date.parse(browserCompanionHeartbeat.lastSeen) < 90_000), ...(browserCompanionHeartbeat || {}) });
    if (url.pathname === "/api/v2/health" && request.method === "GET") { sendJson(response, request, 200, { ok: true, product: "创意现场 3.0", version: "3.0.0", host: HOST, port: PORT, webPort: 3100, dbPath: graphStore.dbPath, taskStates: TASK_STATES, browserCompanion: companion() }); return true; }
    if (url.pathname === "/api/v2/browser-companion/heartbeat" && request.method === "POST") { const input = await readJson(request); browserCompanionHeartbeat = { lastSeen: new Date().toISOString(), version: String(input.version || "unknown"), platforms: Array.isArray(input.platforms) ? input.platforms.map(String).slice(0, 8) : [] }; sendJson(response, request, 200, { ok: true, browserCompanion: companion() }); return true; }
    if (url.pathname === "/api/v2/browser-companion/heartbeat" && request.method === "GET") { sendJson(response, request, 200, { ok: true, browserCompanion: companion() }); return true; }
    if (url.pathname === "/api/v2/agent-models" && request.method === "GET") { sendJson(response, request, 200, { models: availableAgentModels() }); return true; }
    if (url.pathname === "/api/v2/storage/summary" && request.method === "GET") { sendJson(response, request, 200, { storage: await storageSummary() }); return true; }
    if (url.pathname === "/api/v2/runtime" && request.method === "GET") { sendJson(response, request, 200, { runtime: graphStore.runtimeSummary(), adapters: { providers: [...new Set(MODEL_CATALOG.map((model) => model.provider))], browserCompanion: companion(), contracts: ["prepare", "validate", "submit", "observe", "download", "verify"], note: "健康状态来自本地注册表、任务回执与浏览器伴侣心跳；未执行的平台不标记为成功。" } }); return true; }
    if (url.pathname === "/api/v2/assets/search" && request.method === "GET") { sendJson(response, request, 200, graphStore.searchMediaObjects({ query: url.searchParams.get("q") || "", projectId: url.searchParams.get("projectId") || "", kind: url.searchParams.get("kind") || "", limit: url.searchParams.get("limit") || 60 })); return true; }
    if (url.pathname === "/api/v2/assets" && request.method === "GET") { sendJson(response, request, 200, { assets: graphStore.listMediaObjects(url.searchParams.get("limit") || 120) }); return true; }
    if (url.pathname === "/api/v2/projects/order" && request.method === "POST") { requireWrite(request); const input = await readJson(request); sendJson(response, request, 200, { projects: await reorderProjects(Array.isArray(input.ids) ? input.ids : []) }); return true; }
    const projectManageMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)$/);
    if (projectManageMatch && request.method === "PATCH") {
      requireWrite(request);
      const project = await updateProjectMetadata(decodeURIComponent(projectManageMatch[1]), await readJson(request));
      graphStore.syncProject(project);
      sendJson(response, request, 200, { project });
      return true;
    }
    const assetManageMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/assets\/([^/]+)$/);
    if (assetManageMatch && request.method === "PATCH") {
      requireWrite(request);
      const projectId = decodeURIComponent(assetManageMatch[1]);
      const assetId = decodeURIComponent(assetManageMatch[2]);
      const input = await readJson(request);
      const project = await renameAsset(projectId, assetId, input.name);
      graphStore.syncProject(project);
      sendJson(response, request, 200, { project, storage: await assetStorageDetail(projectId, assetId) });
      return true;
    }
    if (assetManageMatch && request.method === "GET") { sendJson(response, request, 200, { storage: await assetStorageDetail(decodeURIComponent(assetManageMatch[1]), decodeURIComponent(assetManageMatch[2])) }); return true; }
    const projectSnapshotsMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/snapshots$/);
    if (projectSnapshotsMatch && request.method === "GET") { const projectId = decodeURIComponent(projectSnapshotsMatch[1]); sendJson(response, request, 200, { snapshots: await listProjectSnapshots(projectId), integrity: await projectIntegrityReport(projectId) }); return true; }
    if (projectSnapshotsMatch && request.method === "POST") { requireWrite(request); sendJson(response, request, 201, { snapshot: await createProjectSnapshot(decodeURIComponent(projectSnapshotsMatch[1]), await readJson(request)) }); return true; }
    const projectRestoreMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/snapshots\/([^/]+)\/restore$/);
    if (projectRestoreMatch && request.method === "POST") { requireWrite(request); const projectId = decodeURIComponent(projectRestoreMatch[1]); const snapshotId = decodeURIComponent(projectRestoreMatch[2]); sendJson(response, request, 200, await restoreProjectSnapshot(projectId, snapshotId, await readJson(request))); return true; }
    const projectIntegrityMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/integrity$/);
    if (projectIntegrityMatch && request.method === "GET") { sendJson(response, request, 200, { integrity: await projectIntegrityReport(decodeURIComponent(projectIntegrityMatch[1])) }); return true; }
    const migrationMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/migration$/);
    if (migrationMatch && request.method === "GET") { sendJson(response, request, 200, { migration: await projectMigrationReport(decodeURIComponent(migrationMatch[1])) }); return true; }
    if (migrationMatch && request.method === "POST") {
      requireWrite(request);
      const projectId = decodeURIComponent(migrationMatch[1]);
      const input = await readJson(request);
      if (input.confirmed !== true) throw Object.assign(new Error("迁移前需要明确确认"), { statusCode: 400 });
      const before = await projectMigrationReport(projectId);
      if (!before.requiresMigration) { sendJson(response, request, 200, { migration: before, changed: false }); return true; }
      const snapshot = await createProjectSnapshot(projectId, { reason: `pre-migration-v${before.sourceSchemaVersion}-to-v9` });
      const { project } = await ensureProject(projectId);
      const updated = await writeProject(project);
      graphStore.syncProject(updated);
      sendJson(response, request, 200, { migration: await projectMigrationReport(projectId), changed: true, rollbackSnapshotId: snapshot.id });
      return true;
    }
    const manifestMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/manifest$/);
    if (manifestMatch && request.method === "GET") { const projectId = decodeURIComponent(manifestMatch[1]); const { project } = await ensureProject(projectId); const graph = await syncedGraph(projectId); sendJson(response, request, 200, { manifest: projectManifest(project, graph) }); return true; }
    const storyboardMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/storyboard$/);
    if (storyboardMatch && request.method === "GET") { sendJson(response, request, 200, { storyboard: await getStoryboard(decodeURIComponent(storyboardMatch[1])) }); return true; }
    const storyboardShotsMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/storyboard\/shots$/);
    if (storyboardShotsMatch && request.method === "POST") {
      requireWrite(request);
      const projectId = decodeURIComponent(storyboardShotsMatch[1]);
      const { project } = await ensureProject(projectId);
      createStoryboardShot(project, await readJson(request));
      const updated = await writeProject(project);
      graphStore.syncProject(updated);
      sendJson(response, request, 201, { storyboard: storyboardPayload(updated, graphStore.getGraph(projectId)) });
      return true;
    }
    const storyboardShotMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/storyboard\/shots\/([^/]+)$/);
    if (storyboardShotMatch && request.method === "PATCH") {
      requireWrite(request);
      const projectId = decodeURIComponent(storyboardShotMatch[1]);
      const { project } = await ensureProject(projectId);
      updateStoryboardShot(project, decodeURIComponent(storyboardShotMatch[2]), await readJson(request));
      const updated = await writeProject(project);
      graphStore.syncProject(updated);
      sendJson(response, request, 200, { storyboard: storyboardPayload(updated, graphStore.getGraph(projectId)) });
      return true;
    }
    const storyboardReorderMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/storyboard\/shots\/reorder$/);
    if (storyboardReorderMatch && request.method === "POST") {
      requireWrite(request);
      const projectId = decodeURIComponent(storyboardReorderMatch[1]);
      const { project } = await ensureProject(projectId);
      reorderStoryboardShots(project, (await readJson(request)).ids);
      const updated = await writeProject(project);
      graphStore.syncProject(updated);
      sendJson(response, request, 200, { storyboard: storyboardPayload(updated, graphStore.getGraph(projectId)) });
      return true;
    }
    const storyboardReferencesMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/storyboard\/references$/);
    if (storyboardReferencesMatch && request.method === "POST") {
      requireWrite(request);
      const projectId = decodeURIComponent(storyboardReferencesMatch[1]);
      const { project } = await ensureProject(projectId);
      setReferencePin(project, await readJson(request));
      const updated = await writeProject(project);
      graphStore.syncProject(updated);
      sendJson(response, request, 201, { storyboard: storyboardPayload(updated, graphStore.getGraph(projectId)) });
      return true;
    }
    const storyboardReferenceMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/storyboard\/references\/([^/]+)$/);
    if (storyboardReferenceMatch && request.method === "DELETE") {
      requireWrite(request);
      const projectId = decodeURIComponent(storyboardReferenceMatch[1]);
      const { project } = await ensureProject(projectId);
      removeReferencePin(project, decodeURIComponent(storyboardReferenceMatch[2]));
      const updated = await writeProject(project);
      graphStore.syncProject(updated);
      sendJson(response, request, 200, { storyboard: storyboardPayload(updated, graphStore.getGraph(projectId)) });
      return true;
    }
    const storyboardViewsMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/storyboard\/views$/);
    if (storyboardViewsMatch && request.method === "POST") {
      requireWrite(request);
      const projectId = decodeURIComponent(storyboardViewsMatch[1]);
      const { project } = await ensureProject(projectId);
      saveStoryboardView(project, await readJson(request));
      const updated = await writeProject(project);
      graphStore.syncProject(updated);
      sendJson(response, request, 201, { storyboard: storyboardPayload(updated, graphStore.getGraph(projectId)) });
      return true;
    }
    const storyboardViewMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/storyboard\/views\/([^/]+)$/);
    if (storyboardViewMatch && request.method === "DELETE") {
      requireWrite(request);
      const projectId = decodeURIComponent(storyboardViewMatch[1]);
      const { project } = await ensureProject(projectId);
      removeStoryboardView(project, decodeURIComponent(storyboardViewMatch[2]));
      const updated = await writeProject(project);
      graphStore.syncProject(updated);
      sendJson(response, request, 200, { storyboard: storyboardPayload(updated, graphStore.getGraph(projectId)) });
      return true;
    }
    const recipesMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/experiment-recipes$/);
    if (recipesMatch && request.method === "GET") { const { project } = await ensureProject(decodeURIComponent(recipesMatch[1])); sendJson(response, request, 200, { recipes: project.experimentRecipes || [] }); return true; }
    if (recipesMatch && request.method === "POST") {
      requireWrite(request);
      const projectId = decodeURIComponent(recipesMatch[1]);
      const { project } = await ensureProject(projectId);
      const result = saveExperimentRecipe(project, await readJson(request));
      const updated = await writeProject(result.project);
      graphStore.syncProject(updated);
      sendJson(response, request, 201, { recipe: result.recipe, storyboard: storyboardPayload(updated, graphStore.getGraph(projectId)) });
      return true;
    }
    const recipeMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/experiment-recipes\/([^/]+)$/);
    if (recipeMatch && request.method === "DELETE") {
      requireWrite(request);
      const projectId = decodeURIComponent(recipeMatch[1]);
      const { project } = await ensureProject(projectId);
      removeExperimentRecipe(project, decodeURIComponent(recipeMatch[2]));
      const updated = await writeProject(project);
      graphStore.syncProject(updated);
      sendJson(response, request, 200, { storyboard: storyboardPayload(updated, graphStore.getGraph(projectId)) });
      return true;
    }
    const taskMatricesMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/task-matrices$/);
    if (taskMatricesMatch && request.method === "POST") {
      requireWrite(request);
      sendJson(response, request, 201, await preflightTaskMatrix(decodeURIComponent(taskMatricesMatch[1]), await readJson(request)));
      return true;
    }
    const taskMatrixConfirmMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/task-matrices\/([^/]+)\/confirm$/);
    if (taskMatrixConfirmMatch && request.method === "POST") {
      requireWrite(request);
      sendJson(response, request, 202, await confirmTaskMatrix(decodeURIComponent(taskMatrixConfirmMatch[1]), decodeURIComponent(taskMatrixConfirmMatch[2]), await readJson(request)));
      return true;
    }
    const taskMatrixCancelMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/task-matrices\/([^/]+)\/cancel$/);
    if (taskMatrixCancelMatch && request.method === "POST") {
      requireWrite(request);
      sendJson(response, request, 200, await cancelTaskMatrix(decodeURIComponent(taskMatrixCancelMatch[1]), decodeURIComponent(taskMatrixCancelMatch[2])));
      return true;
    }
    const reviewSessionsMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/review-sessions$/);
    if (reviewSessionsMatch && request.method === "GET") {
      const projectId = decodeURIComponent(reviewSessionsMatch[1]);
      const { project } = await ensureProject(projectId);
      sendJson(response, request, 200, { sessions: (project.reviewSessions || []).map((session) => publicReviewSession(session, projectId)), modelInsights: project.modelInsights || [] });
      return true;
    }
    if (reviewSessionsMatch && request.method === "POST") {
      requireWrite(request);
      sendJson(response, request, 201, { session: await createReviewSession(decodeURIComponent(reviewSessionsMatch[1]), await readJson(request)) });
      return true;
    }
    const reviewMediaMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/review-sessions\/([^/]+)\/candidates\/([^/]+)\/media$/);
    if (reviewMediaMatch && request.method === "GET") {
      const projectId = decodeURIComponent(reviewMediaMatch[1]);
      const { project } = await ensureProject(projectId);
      const session = (project.reviewSessions || []).find((item) => item.id === decodeURIComponent(reviewMediaMatch[2]));
      const candidate = (session?.candidates || []).find((item) => item.id === decodeURIComponent(reviewMediaMatch[3]));
      if (!candidate?.filePath) throw Object.assign(new Error("盲审候选媒体不存在"), { statusCode: 404 });
      request.url = "/files/" + encodeURIComponent(projectId) + "/" + candidate.filePath.split(path.sep).map(encodeURIComponent).join("/");
      await handleLegacyRequest(request, response);
      return true;
    }
    const reviewScoreMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/review-sessions\/([^/]+)\/candidates\/([^/]+)$/);
    if (reviewScoreMatch && request.method === "PATCH") {
      requireWrite(request);
      const projectId = decodeURIComponent(reviewScoreMatch[1]);
      const { project } = await ensureProject(projectId);
      const result = applyReviewScore(project, decodeURIComponent(reviewScoreMatch[2]), decodeURIComponent(reviewScoreMatch[3]), await readJson(request));
      const updated = await writeProject(result.project);
      graphStore.syncProject(updated);
      sendJson(response, request, 200, { session: publicReviewSession(result.session, projectId), modelInsights: updated.modelInsights || [] });
      return true;
    }
    const reviewRevealMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/review-sessions\/([^/]+)\/reveal$/);
    if (reviewRevealMatch && request.method === "POST") {
      requireWrite(request);
      const projectId = decodeURIComponent(reviewRevealMatch[1]);
      const { project } = await ensureProject(projectId);
      const result = revealReviewSession(project, decodeURIComponent(reviewRevealMatch[2]));
      const updated = await writeProject(result.project);
      graphStore.syncProject(updated);
      sendJson(response, request, 200, { session: publicReviewSession(result.session, projectId), modelInsights: updated.modelInsights || [] });
      return true;
    }
    const agentProposalsMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/agent\/proposals$/);
    if (agentProposalsMatch && request.method === "GET") {
      const { project } = await ensureProject(decodeURIComponent(agentProposalsMatch[1]));
      sendJson(response, request, 200, { proposals: project.agentProposals || [] });
      return true;
    }
    if (agentProposalsMatch && request.method === "POST") {
      requireWrite(request);
      const projectId = decodeURIComponent(agentProposalsMatch[1]);
      const { project } = await ensureProject(projectId);
      graphStore.syncProject(project);
      const result = createAgentProposal(project, graphStore.getGraph(projectId), await readJson(request));
      const updated = await writeProject(result.project);
      graphStore.syncProject(updated);
      sendJson(response, request, 201, { proposal: result.proposal });
      return true;
    }
    const agentProposalAcceptMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/agent\/proposals\/([^/]+)\/accept$/);
    if (agentProposalAcceptMatch && request.method === "POST") {
      requireWrite(request);
      const projectId = decodeURIComponent(agentProposalAcceptMatch[1]);
      const { project } = await ensureProject(projectId);
      graphStore.syncProject(project);
      const result = acceptAgentProposal(project, graphStore.getGraph(projectId), decodeURIComponent(agentProposalAcceptMatch[2]), await readJson(request));
      const updated = await writeProject(result.project);
      graphStore.syncProject(updated);
      sendJson(response, request, 200, { proposal: result.proposal, graph: graphStore.getGraph(projectId) });
      return true;
    }
    const agentProposalRejectMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/agent\/proposals\/([^/]+)\/reject$/);
    if (agentProposalRejectMatch && request.method === "POST") {
      requireWrite(request);
      const projectId = decodeURIComponent(agentProposalRejectMatch[1]);
      const { project } = await ensureProject(projectId);
      const result = rejectAgentProposal(project, decodeURIComponent(agentProposalRejectMatch[2]), await readJson(request));
      const updated = await writeProject(result.project);
      graphStore.syncProject(updated);
      sendJson(response, request, 200, { proposal: result.proposal });
      return true;
    }
    const agentMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/agent\/messages$/);
    if (agentMatch && request.method === "POST") { requireWrite(request); sendJson(response, request, 200, await runAgentMessage(decodeURIComponent(agentMatch[1]), await readJson(request))); return true; }
    const intelligenceMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/intelligence$/);
    if (intelligenceMatch && request.method === "GET") {
      const projectId = decodeURIComponent(intelligenceMatch[1]);
      const { project } = await ensureProject(projectId);
      sendJson(response, request, 200, { memory: project.projectMemory, runs: (project.agentRuns || []).slice(0, 20), continuity: buildContinuityReport(project) });
      return true;
    }
    const memoryMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/memory$/);
    if (memoryMatch && request.method === "PATCH") {
      requireWrite(request);
      const projectId = decodeURIComponent(memoryMatch[1]);
      const { project } = await ensureProject(projectId);
      const memory = updateProjectMemory(project, await readJson(request));
      const updated = await writeProject(project);
      graphStore.syncProject(updated);
      sendJson(response, request, 200, { memory });
      return true;
    }
    const continuityMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/continuity$/);
    if (continuityMatch && request.method === "GET") { const { project } = await ensureProject(decodeURIComponent(continuityMatch[1])); sendJson(response, request, 200, { continuity: buildContinuityReport(project) }); return true; }
    const routesMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/model-routes$/);
    if (routesMatch && request.method === "GET") {
      const { project } = await ensureProject(decodeURIComponent(routesMatch[1]));
      sendJson(response, request, 200, { routes: recommendModels(MODEL_CATALOG, { kind: url.searchParams.get("kind") || "image", mode: url.searchParams.get("mode") || "text", references: url.searchParams.get("references") || 0, duration: url.searchParams.get("duration") || 0, ratio: url.searchParams.get("ratio") || "", quality: url.searchParams.get("quality") || "" }, project.modelInsights || []) });
      return true;
    }
    const agentRunsMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/agent\/runs$/);
    if (agentRunsMatch && request.method === "GET") { const { project } = await ensureProject(decodeURIComponent(agentRunsMatch[1])); sendJson(response, request, 200, { runs: (project.agentRuns || []).slice(0, 100) }); return true; }
    const graphMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/graph$/);
    if (graphMatch && request.method === "GET") { sendJson(response, request, 200, { graph: await syncedGraph(decodeURIComponent(graphMatch[1])) }); return true; }
    if (graphMatch && request.method === "PUT") { requireWrite(request); const projectId = decodeURIComponent(graphMatch[1]); graphStore.updatePositions(projectId, (await readJson(request)).positions || []); sendJson(response, request, 200, { graph: graphStore.getGraph(projectId) }); return true; }
    const relationMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/graph\/relations$/);
    if (relationMatch && request.method === "POST") {
      requireWrite(request);
      const projectId = decodeURIComponent(relationMatch[1]);
      await syncedGraph(projectId);
      const input = await readJson(request);
      const graph = graphStore.addRelation(projectId, String(input.sourceId || ""), String(input.predicate || "references"), String(input.targetId || ""), { manual: true, createdFrom: "canvas" });
      sendJson(response, request, 201, { graph });
      return true;
    }
    const visibilityMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/graph\/visibility$/);
    if (visibilityMatch && request.method === "PATCH") { requireWrite(request); const projectId = decodeURIComponent(visibilityMatch[1]); const input = await readJson(request); graphStore.updateCollapsed(projectId, Array.isArray(input.ids) ? input.ids : [], input.collapsed !== false); sendJson(response, request, 200, { graph: graphStore.getGraph(projectId) }); return true; }
    const mainVersionMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/graph\/nodes\/([^/]+)\/main$/);
    if (mainVersionMatch && request.method === "POST") {
      requireWrite(request);
      const projectId = decodeURIComponent(mainVersionMatch[1]);
      const nodeId = decodeURIComponent(mainVersionMatch[2]);
      const { project } = await ensureProject(projectId);
      graphStore.syncProject(project);
      const node = graphStore.getGraph(projectId).nodes.find((item) => item.id === nodeId);
      const selection = selectMainVersion(project, node);
      const updated = await writeProject(selection.project);
      graphStore.syncProject(updated);
      sendJson(response, request, 200, { graph: graphStore.getGraph(projectId), selection: { kind: selection.kind, selectedId: selection.selectedId } });
      return true;
    }
    const resultLabelMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/graph\/nodes\/([^/]+)\/label$/);
    if (resultLabelMatch && request.method === "POST") {
      requireWrite(request);
      const projectId = decodeURIComponent(resultLabelMatch[1]);
      const { project } = await ensureProject(projectId);
      graphStore.syncProject(project);
      const node = graphStore.getGraph(projectId).nodes.find((item) => item.id === decodeURIComponent(resultLabelMatch[2]));
      const result = applyResultLabel(project, node, await readJson(request));
      const updated = await writeProject(result.project);
      graphStore.syncProject(updated);
      sendJson(response, request, 200, { graph: graphStore.getGraph(projectId), result: { kind: result.kind, label: result.label, selectedId: result.selectedId } });
      return true;
    }
    const reviewMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/graph\/nodes\/([^/]+)\/review$/);
    if (reviewMatch && request.method === "POST") { requireWrite(request); sendJson(response, request, 200, await reviewTake(decodeURIComponent(reviewMatch[1]), decodeURIComponent(reviewMatch[2]), await readJson(request))); return true; }
    const planMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/task-plans$/);
    if (planMatch && request.method === "POST") { requireWrite(request); sendJson(response, request, 201, { task: await createTaskPlan(decodeURIComponent(planMatch[1]), await readJson(request)) }); return true; }
    const batchMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/task-batches$/);
    if (batchMatch && request.method === "POST") { requireWrite(request); sendJson(response, request, 202, await createTaskBatch(decodeURIComponent(batchMatch[1]), await readJson(request))); return true; }
    const confirmMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/task-plans\/([^/]+)\/confirm$/);
    if (confirmMatch && request.method === "POST") { requireWrite(request); sendJson(response, request, 202, { task: await executeTaskPlan(decodeURIComponent(confirmMatch[1]), decodeURIComponent(confirmMatch[2])) }); return true; }
    const cancelMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/task-plans\/([^/]+)\/cancel$/);
    if (cancelMatch && request.method === "POST") { requireWrite(request); sendJson(response, request, 200, { task: graphStore.cancelTask(decodeURIComponent(cancelMatch[1]), decodeURIComponent(cancelMatch[2])) }); return true; }
    const archiveMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/task-plans\/([^/]+)\/archive$/);
    if (archiveMatch && request.method === "POST") { requireWrite(request); sendJson(response, request, 200, { task: graphStore.archiveTask(decodeURIComponent(archiveMatch[1]), decodeURIComponent(archiveMatch[2])) }); return true; }
    const releaseMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/release-packages$/);
    if (releaseMatch && request.method === "POST") { requireWrite(request); sendJson(response, request, 201, await createReleasePackage(decodeURIComponent(releaseMatch[1]), await readJson(request))); return true; }
    const assetBundleMatch = url.pathname.match(/^\/api\/v2\/projects\/([^/]+)\/asset-bundles$/);
    if (assetBundleMatch && request.method === "POST") { requireWrite(request); sendJson(response, request, 201, await createAssetBundle(decodeURIComponent(assetBundleMatch[1]), await readJson(request))); return true; }
    sendJson(response, request, 404, { error: "V2 endpoint not found" }); return true;
  } catch (error) {
    sendJson(response, request, error.statusCode || 500, { error: error.message || "Creative Scene 2.0 core error" }); return true;
  }
}

function startV2Server() {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://" + HOST + ":" + PORT);
    if (!requestAuthorized(request, url)) { sendJson(response, request, 403, { error: "请求来源不在创意现场 3.0 允许范围" }); return; }
    if (request.method === "OPTIONS" && !url.pathname.startsWith("/api/browser-handoffs/")) { response.writeHead(204, corsHeaders(request)); response.end(); return; }
    if (await handleV2Request(request, response, url)) return;
    await handleLegacyRequest(request, response);
  });
  server.listen(PORT, HOST, () => {
    const addresses = Object.values(os.networkInterfaces()).flat().filter((item) => item?.family === "IPv4" && !item.internal).map((item) => item.address);
    process.stdout.write("创意现场 3.0 Local Core: http://" + HOST + ":" + PORT + "\n");
    if (addresses.length) process.stdout.write("LAN Core: " + addresses.map((address) => "http://" + address + ":" + PORT).join(", ") + "\n");
  });
  const shutdown = () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(1), 2500).unref(); };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) startV2Server();

export { acceptAgentProposal, applyResultLabel, applyReviewScore, applyTakeReview, applyVideoTaskToProject, buildReviewSessionDraft, buildTaskMatrixDraft, cancelTaskMatrix, confirmTaskMatrix, createAgentProposal, createProjectSnapshot, createReleasePackage, createReviewSession, createStoryboardShot, createTaskBatch, createTaskPlan, executeTaskPlan, graphStore, hashDistance, listProjectSnapshots, markReviewDuplicates, matrixStatus, preflightTaskMatrix, projectIntegrityReport, publicReviewSession, referenceCandidateNodes, rejectAgentProposal, removeExperimentRecipe, removeReferencePin, removeStoryboardView, reorderStoryboardShots, requestAuthorized, requireReferenceFiles, restoreProjectSnapshot, revealReviewSession, saveExperimentRecipe, saveStoryboardView, selectMainVersion, setReferencePin, startV2Server, storyboardPayload, updateStoryboardShot };
