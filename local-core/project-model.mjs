import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { getModel, normalizeVideoModel } from "./model-catalog.mjs";
import { normalizeAgentRuns, normalizeProjectMemory } from "./intelligence.mjs";

export const PROJECTS_ROOT = path.resolve(process.cwd(), "projects");

export const STAGES = [
  "intake",
  "script",
  "bible",
  "assets",
  "shots",
  "generate",
  "review",
  "cut",
];

export const PROJECT_TEMPLATES = {
  story: {
    label: "剧情短片",
    format: "AI 剧情短片",
    targetDuration: 30,
    aspectRatio: "16:9",
    shotTitles: ["建立世界与人物", "触发核心变化", "完成结果与余波"],
  },
  brand: {
    label: "品牌短片",
    format: "AIGC 品牌短片",
    targetDuration: 15,
    aspectRatio: "9:16",
    shotTitles: ["建立产品与情境", "展示核心机制", "完成品牌收束"],
  },
  visual: {
    label: "视觉实验",
    format: "AI 视觉实验",
    targetDuration: 8,
    aspectRatio: "9:16",
    shotTitles: ["核心视觉机制测试"],
  },
  quick: {
    label: "快速实验室",
    format: "临时 AI 生成",
    targetDuration: 5,
    aspectRatio: "16:9",
    shotTitles: ["临时生成"],
  },
};

const EMPTY_BRIEF = {
  audience: "",
  themeQuestion: "",
  emotionalPromise: "",
  visualAnchor: "",
  constraints: "",
};

const EMPTY_BEATS = {
  hook: "",
  setup: "",
  trigger: "",
  escalation: "",
  climax: "",
  resolution: "",
};

const EMPTY_SHOT_CRAFT = {
  quality: "720p",
  shotSize: "中景",
  cameraAngle: "平视",
  lens: "标准 35-50mm",
  composition: "",
  cameraMovement: "固定机位",
  lighting: "",
  sound: "",
  dialogue: "",
  subtitle: "",
  transition: "直接切",
  continuityIn: "",
  continuityOut: "",
  continuityAssetId: null,
  aiRisk: "low",
  sceneId: null,
  requiredEntityIds: [],
};

function normalizeSetting(setting, index, project) {
  const now = project.updatedAt || project.createdAt || new Date().toISOString();
  return {
    id: setting?.id || "SET" + String(index + 1).padStart(2, "0"),
    type: setting?.type || "other",
    name: setting?.name || "未命名设定",
    narrativeFunction: setting?.narrativeFunction || "",
    description: setting?.description || "",
    visualAnchor: setting?.visualAnchor || "",
    currentState: setting?.currentState || "",
    continuityRules: setting?.continuityRules || "",
    prompt: setting?.prompt || "",
    negativePrompt: setting?.negativePrompt || "",
    assetLogicalIds: Array.isArray(setting?.assetLogicalIds) ? [...new Set(setting.assetLogicalIds.map(String))] : [],
    primaryLogicalId: setting?.primaryLogicalId || null,
    sourceAssetId: setting?.sourceAssetId || null,
    inferenceStatus: setting?.inferenceStatus || "manual",
    inferenceNotes: setting?.inferenceNotes || "",
    active: setting?.active !== false,
    createdAt: setting?.createdAt || now,
    updatedAt: setting?.updatedAt || now,
  };
}

function normalizeProductionScene(scene, index, project) {
  const now = project.updatedAt || project.createdAt || new Date().toISOString();
  return {
    id: scene?.id || "SC" + String(index + 1).padStart(2, "0"),
    title: scene?.title || "未命名场次",
    purpose: scene?.purpose || "",
    timeOfDay: scene?.timeOfDay || "",
    atmosphere: scene?.atmosphere || "",
    lighting: scene?.lighting || "",
    sound: scene?.sound || "",
    entryState: scene?.entryState || "",
    exitState: scene?.exitState || "",
    requiredEntityIds: Array.isArray(scene?.requiredEntityIds) ? [...new Set(scene.requiredEntityIds.map(String))] : [],
    createdAt: scene?.createdAt || now,
    updatedAt: scene?.updatedAt || now,
  };
}

function normalizeGenerationJob(job, index, project) {
  const createdAt = job?.createdAt || project.createdAt || new Date().toISOString();
  const mode = job?.mode || (job?.source === "supervised-web" ? "supervised-web" : job?.source === "browser-unlimited" ? "browser-unlimited" : "cli");
  const modelKey = job?.model?.includes(":") ? job.model : normalizeVideoModel(job?.model);
  const platform = job?.platform || (modelKey.startsWith("pixverse:") ? "pixverse" : modelKey.startsWith("higgsfield:") ? "higgsfield" : "dreamina");
  return {
    id: job?.id || "generation-job-" + String(index + 1).padStart(2, "0"),
    batchId: job?.batchId || null,
    shotId: job?.shotId || null,
    targetType: job?.targetType || (job?.shotId ? "take" : "asset"),
    operation: job?.operation || null,
    logicalId: job?.logicalId || null,
    assetKind: job?.assetKind || null,
    entityId: job?.entityId || null,
    platform,
    provider: job?.provider || (platform === "pixverse" ? "PixVerse CLI" : platform === "higgsfield" ? "Higgsfield 网页 Unlimited" : mode === "supervised-web" ? "即梦 Dreamina 网页" : "即梦 Dreamina CLI"),
    model: modelKey,
    mode,
    source: job?.source || mode,
    status: job?.status === "complete" ? "imported" : job?.status || "ready",
    progress: Math.max(0, Math.min(100, Number(job?.progress) || (job?.status === "complete" ? 100 : 0))),
    attempt: Math.max(1, Number(job?.attempt) || 1),
    sourceAssetIds: Array.isArray(job?.sourceAssetIds) ? job.sourceAssetIds : [],
    promptSnapshot: job?.promptSnapshot || "",
    settings: { duration: 5, aspectRatio: project.aspectRatio || "16:9", resolution: "720P", count: 1, ...(job?.settings || {}) },
    checklist: {
      assetUploaded: false,
      parametersConfirmed: false,
      submitted: false,
      resultDownloaded: false,
      ...(job?.checklist || {}),
    },
    importedAssetId: job?.importedAssetId || null,
    importedAssetIds: Array.isArray(job?.importedAssetIds) ? job.importedAssetIds : job?.importedAssetId ? [job.importedAssetId] : [],
    submitId: job?.submitId || null,
    externalIds: Array.isArray(job?.externalIds) ? job.externalIds.map(String) : job?.submitId ? [String(job.submitId)] : [],
    cliTaskType: job?.cliTaskType || null,
    modelVersion: job?.modelVersion || null,
    resultPaths: Array.isArray(job?.resultPaths) ? job.resultPaths : [],
    rejectedImportedAssetIds: Array.isArray(job?.rejectedImportedAssetIds) ? job.rejectedImportedAssetIds.map(String) : [],
    creditCount: job?.creditCount !== null && job?.creditCount !== undefined && Number.isFinite(Number(job.creditCount)) ? Number(job.creditCount) : null,
    membershipBalance: job?.membershipBalance ? String(job.membershipBalance) : null,
    platformCostDisplay: job?.platformCostDisplay !== null && job?.platformCostDisplay !== undefined ? String(job.platformCostDisplay) : null,
    retryOf: job?.retryOf || null,
    error: job?.error || "",
    events: Array.isArray(job?.events) ? job.events : [],
    createdAt,
    updatedAt: job?.updatedAt || createdAt,
  };
}

export function safeId(value, fallback = "item") {
  const normalized = String(value || "")
    .normalize("NFKC")
    .replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return normalized || fallback;
}

export function resolveInside(root, ...segments) {
  const target = path.resolve(root, ...segments);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error("路径超出允许的项目范围");
  }
  return target;
}

export function hashBuffer(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function createEmptyShot(index, title, duration) {
  return {
    id: "S" + String(index + 1).padStart(2, "0"),
    title,
    purpose: "填写镜头职责",
    duration,
    model: "dreamina:seedance2.5",
    quality: "720p",
    status: "draft",
    entryState: "",
    action: "",
    exitState: "",
    prompt: "",
    requiredAssets: [],
    inputReferences: [],
    notes: "",
    takes: [],
    selectedTakeId: null,
    stale: false,
    ...EMPTY_SHOT_CRAFT,
  };
}

export function normalizeProject(project) {
  const isReservedQuickLab = project.id === "quick-lab";
  const template = isReservedQuickLab ? "quick" : project.template || "story";
  const structureMode = isReservedQuickLab ? "direct-shots" : project.structureMode || (["visual", "quick"].includes(template) ? "direct-shots" : "scene-based");
  const normalizedScenes = (Array.isArray(project.productionScenes) ? project.productionScenes : [])
    .map((scene, index) => normalizeProductionScene(scene, index, project));
  if (structureMode === "scene-based" && normalizedScenes.length === 0) {
    normalizedScenes.push(normalizeProductionScene({ id: "SC01", title: template === "brand" ? "主产品场次" : "主场次" }, 0, project));
  }
  return {
    ...project,
    schemaVersion: 9,
    template,
    workspaceMode: isReservedQuickLab ? "quick" : project.workspaceMode || (template === "quick" ? "quick" : "project"),
    structureMode,
    stage: STAGES.includes(project.stage) ? project.stage : "intake",
    brief: { ...EMPTY_BRIEF, ...(project.brief || {}) },
    creativeDirections: Array.isArray(project.creativeDirections) ? project.creativeDirections : [],
    selectedCreativeDirectionId: project.selectedCreativeDirectionId || null,
    script: {
      premise: "",
      outline: "",
      protagonist: "",
      want: "",
      need: "",
      obstacle: "",
      choice: "",
      locked: false,
      ...(project.script || {}),
      beats: { ...EMPTY_BEATS, ...(project.script?.beats || {}) },
    },
    bible: {
      visualThesis: "",
      characterAnchor: "",
      worldRules: "",
      sceneAnchor: "",
      cameraLanguage: "",
      palette: "",
      prohibitions: "",
      locked: false,
      ...(project.bible || {}),
    },
    settings: (Array.isArray(project.settings) ? project.settings : []).map((setting, index) => normalizeSetting(setting, index, project)),
    productionScenes: normalizedScenes,
    assets: (Array.isArray(project.assets) ? project.assets : []).map((asset) => ({ ...asset, entityId: asset.entityId || null })),
    referencePins: (Array.isArray(project.referencePins) ? project.referencePins : [])
      .map((pin) => ({
        assetId: String(pin?.assetId || ""),
        role: ["character", "style", "location", "product", "prop"].includes(pin?.role) ? pin.role : "style",
        label: String(pin?.label || "").trim().slice(0, 80),
        pinnedAt: pin?.pinnedAt || project.updatedAt || project.createdAt || new Date().toISOString(),
      }))
      .filter((pin, index, pins) => pin.assetId && pins.findIndex((item) => item.assetId === pin.assetId) === index),
    storyboardViews: (Array.isArray(project.storyboardViews) ? project.storyboardViews : [])
      .map((view) => ({
        id: String(view?.id || ""),
        name: String(view?.name || "未命名视图").trim().slice(0, 80),
        query: String(view?.query || "").slice(0, 200),
        shotStatus: String(view?.shotStatus || "all"),
        resultStatus: String(view?.resultStatus || "all"),
        createdAt: view?.createdAt || project.updatedAt || project.createdAt || new Date().toISOString(),
        updatedAt: view?.updatedAt || project.updatedAt || project.createdAt || new Date().toISOString(),
      }))
      .filter((view, index, views) => view.id && views.findIndex((item) => item.id === view.id) === index)
      .slice(0, 24),
    taskMatrices: (Array.isArray(project.taskMatrices) ? project.taskMatrices : [])
      .map((matrix) => ({
        ...matrix,
        id: String(matrix?.id || ""),
        title: String(matrix?.title || "分镜批量任务").trim().slice(0, 120),
        status: ["draft", "ready", "confirmed", "running", "partial", "complete", "failed", "cancelled", "awaiting-individual-confirmation"].includes(matrix?.status) ? matrix.status : "draft",
        cells: Array.isArray(matrix?.cells) ? matrix.cells.slice(0, 96) : [],
        createdAt: matrix?.createdAt || project.updatedAt || project.createdAt || new Date().toISOString(),
        updatedAt: matrix?.updatedAt || project.updatedAt || project.createdAt || new Date().toISOString(),
      }))
      .filter((matrix, index, matrices) => matrix.id && matrices.findIndex((item) => item.id === matrix.id) === index)
      .slice(0, 12),
    reviewSessions: (Array.isArray(project.reviewSessions) ? project.reviewSessions : [])
      .map((session) => ({
        ...session,
        id: String(session?.id || ""),
        title: String(session?.title || "公平比较").trim().slice(0, 120),
        status: ["blind", "revealed", "complete", "cancelled"].includes(session?.status) ? session.status : "blind",
        inputSignature: String(session?.inputSignature || ""),
        candidates: (Array.isArray(session?.candidates) ? session.candidates : []).slice(0, 12),
        createdAt: session?.createdAt || project.updatedAt || project.createdAt || new Date().toISOString(),
        updatedAt: session?.updatedAt || project.updatedAt || project.createdAt || new Date().toISOString(),
      }))
      .filter((session, index, sessions) => session.id && session.candidates.length >= 2 && sessions.findIndex((item) => item.id === session.id) === index)
      .slice(0, 24),
    agentProposals: (Array.isArray(project.agentProposals) ? project.agentProposals : [])
      .map((proposal) => ({
        ...proposal,
        id: String(proposal?.id || ""),
        kind: ["shot-update", "result-label", "saved-view", "task-matrix", "review-conclusion", "failure-diagnosis"].includes(proposal?.kind) ? proposal.kind : "shot-update",
        status: ["preview", "accepted", "rejected"].includes(proposal?.status) ? proposal.status : "preview",
        contextIds: (Array.isArray(proposal?.contextIds) ? proposal.contextIds : []).map(String).slice(0, 24),
        createdAt: proposal?.createdAt || project.updatedAt || project.createdAt || new Date().toISOString(),
        updatedAt: proposal?.updatedAt || project.updatedAt || project.createdAt || new Date().toISOString(),
      }))
      .filter((proposal, index, proposals) => proposal.id && proposals.findIndex((item) => item.id === proposal.id) === index)
      .slice(0, 48),
    agentDiagnostics: (Array.isArray(project.agentDiagnostics) ? project.agentDiagnostics : [])
      .map((item) => ({ ...item, id: String(item?.id || ""), targetId: String(item?.targetId || ""), diagnosis: String(item?.diagnosis || "").slice(0, 4000), sourceProposalId: String(item?.sourceProposalId || ""), createdAt: item?.createdAt || project.updatedAt || project.createdAt || new Date().toISOString() }))
      .filter((item, index, items) => item.id && items.findIndex((other) => other.id === item.id) === index)
      .slice(0, 100),
    modelInsights: (Array.isArray(project.modelInsights) ? project.modelInsights : [])
      .map((item) => ({
        modelKey: String(item?.modelKey || ""),
        reviews: Math.max(0, Number(item?.reviews) || 0),
        wins: Math.max(0, Number(item?.wins) || 0),
        averageScore: Math.max(0, Math.min(100, Number(item?.averageScore) || 0)),
        lastReason: String(item?.lastReason || "").slice(0, 1000),
        updatedAt: item?.updatedAt || project.updatedAt || project.createdAt || new Date().toISOString(),
      }))
      .filter((item, index, items) => item.modelKey && items.findIndex((other) => other.modelKey === item.modelKey) === index)
      .slice(0, 100),
    projectMemory: normalizeProjectMemory(project.projectMemory, project),
    agentRuns: normalizeAgentRuns(project.agentRuns, project),
    experimentRecipes: (Array.isArray(project.experimentRecipes) ? project.experimentRecipes : [])
      .map((recipe) => ({
        ...recipe,
        id: String(recipe?.id || ""),
        title: String(recipe?.title || "未命名实验配方").trim().slice(0, 120),
        hypothesis: String(recipe?.hypothesis || "").slice(0, 2000),
        singleVariable: String(recipe?.singleVariable || "").slice(0, 500),
        baselineInputIds: (Array.isArray(recipe?.baselineInputIds) ? recipe.baselineInputIds : []).map(String).slice(0, 24),
        shotIds: (Array.isArray(recipe?.shotIds) ? recipe.shotIds : []).map(String).slice(0, 50),
        modelKeys: (Array.isArray(recipe?.modelKeys) ? recipe.modelKeys : []).map(String).slice(0, 6),
        ratios: (Array.isArray(recipe?.ratios) ? recipe.ratios : []).map(String).slice(0, 4),
        resultNodeIds: (Array.isArray(recipe?.resultNodeIds) ? recipe.resultNodeIds : []).map(String).slice(0, 24),
        reviewSessionId: recipe?.reviewSessionId ? String(recipe.reviewSessionId) : null,
        verdict: String(recipe?.verdict || "").slice(0, 2000),
        status: ["draft", "validated", "retired"].includes(recipe?.status) ? recipe.status : "draft",
        parameters: recipe?.parameters && typeof recipe.parameters === "object" ? recipe.parameters : {},
        createdAt: recipe?.createdAt || project.updatedAt || project.createdAt || new Date().toISOString(),
        updatedAt: recipe?.updatedAt || project.updatedAt || project.createdAt || new Date().toISOString(),
      }))
      .filter((recipe, index, recipes) => recipe.id && recipes.findIndex((item) => item.id === recipe.id) === index)
      .slice(0, 48),
    shots: (Array.isArray(project.shots) ? project.shots : []).map((shot) => {
      const modelKey = normalizeVideoModel(shot.model);
      const selectedModel = getModel(modelKey, "video");
      const quality = selectedModel.qualities.includes(String(shot.quality || "").toLowerCase())
        ? String(shot.quality).toLowerCase()
        : selectedModel.qualities.includes("720p") ? "720p" : selectedModel.qualities[0];
      return {
        ...EMPTY_SHOT_CRAFT,
        ...shot,
        model: modelKey,
        quality,
        requiredAssets: Array.isArray(shot.requiredAssets) ? shot.requiredAssets : [],
        inputReferences: (Array.isArray(shot.inputReferences) ? shot.inputReferences : [])
          .map((reference, referenceIndex) => ({
            assetId: String(reference?.assetId || ""),
            logicalId: String(reference?.logicalId || ""),
            role: ["character", "style", "location", "product", "prop", "motion", "audio"].includes(reference?.role) ? reference.role : "style",
            label: String(reference?.label || "").slice(0, 80),
            order: referenceIndex + 1,
          }))
          .filter((reference, referenceIndex, references) => reference.assetId && references.findIndex((item) => item.assetId === reference.assetId) === referenceIndex)
          .slice(0, 24),
        notes: String(shot.notes || "").slice(0, 4000),
        requiredEntityIds: Array.isArray(shot.requiredEntityIds) ? [...new Set(shot.requiredEntityIds.map(String))] : [],
        sceneId: shot.sceneId || (structureMode === "scene-based" ? normalizedScenes[0]?.id || null : null),
        takes: Array.isArray(shot.takes) ? shot.takes : [],
      };
    }),
    skillRuns: Array.isArray(project.skillRuns) ? project.skillRuns : [],
    generationJobs: (Array.isArray(project.generationJobs) ? project.generationJobs : [])
      .map((job, index) => normalizeGenerationJob(job, index, project)),
    exports: Array.isArray(project.exports) ? project.exports : [],
  };
}

export function createProject(input = {}) {
  const now = new Date().toISOString();
  const templateId = PROJECT_TEMPLATES[input.template] ? input.template : "story";
  const template = PROJECT_TEMPLATES[templateId];
  const title = String(input.title || "未命名项目").trim() || "未命名项目";
  const targetDuration = Math.max(1, Number(input.targetDuration) || template.targetDuration);
  const shotDuration = Math.max(1, Number((targetDuration / template.shotTitles.length).toFixed(1)));
  const shots = template.shotTitles.map((shotTitle, index) => createEmptyShot(index, shotTitle, shotDuration));
  const structureMode = ["visual", "quick"].includes(templateId) ? "direct-shots" : "scene-based";
  const productionScenes = structureMode === "scene-based" ? [{
    id: "SC01",
    title: templateId === "brand" ? "主产品场次" : "主场次",
    purpose: "",
    requiredEntityIds: [],
  }] : [];
  if (productionScenes[0]) shots.forEach((shot) => { shot.sceneId = productionScenes[0].id; });
  return normalizeProject({
    schemaVersion: 9,
    id: safeId(input.id || title, "project"),
    title,
    template: templateId,
    workspaceMode: templateId === "quick" ? "quick" : "project",
    structureMode,
    format: String(input.format || template.format),
    targetDuration,
    aspectRatio: String(input.aspectRatio || template.aspectRatio),
    stage: "intake",
    createdAt: now,
    updatedAt: now,
    intent: String(input.intent || "").trim(),
    preferredAgentModel: String(input.preferredAgentModel || "").trim(),
    logline: "",
    brief: { ...EMPTY_BRIEF },
    creativeDirections: [],
    selectedCreativeDirectionId: null,
    script: {
      premise: "",
      outline: "",
      protagonist: "",
      want: "",
      need: "",
      obstacle: "",
      choice: "",
      beats: { ...EMPTY_BEATS },
      locked: false,
    },
    bible: {
      visualThesis: "",
      characterAnchor: "",
      worldRules: "",
      sceneAnchor: "",
      cameraLanguage: "",
      palette: "",
      prohibitions: "",
      locked: false,
    },
    assets: [],
    referencePins: [],
    storyboardViews: [],
    taskMatrices: [],
    reviewSessions: [],
    agentProposals: [],
    agentDiagnostics: [],
    modelInsights: [],
    projectMemory: {},
    agentRuns: [],
    experimentRecipes: [],
    settings: [],
    productionScenes,
    shots,
    skillRuns: [],
    generationJobs: [],
    exports: [],
  });
}

export function projectReadiness(project) {
  const shots = Array.isArray(project.shots) ? project.shots : [];
  const selectedTakes = shots.filter((shot) => shot.selectedTakeId).length;
  const checks = [
    Boolean(project.intent && project.logline),
    Boolean(project.script?.locked),
    Boolean(project.bible?.locked),
    Array.isArray(project.assets) && project.assets.length > 0,
    shots.length > 0 && shots.every((shot) => Boolean(shot.prompt)),
    shots.some((shot) => Array.isArray(shot.takes) && shot.takes.length > 0),
    shots.length > 0 && selectedTakes === shots.length,
    Array.isArray(project.exports) && project.exports.length > 0,
  ];
  return Math.round((checks.filter(Boolean).length / checks.length) * 100);
}

export function projectSummary(project) {
  const shots = Array.isArray(project.shots) ? project.shots : [];
  const assets = Array.isArray(project.assets) ? project.assets : [];
  return {
    id: project.id,
    title: project.title,
    template: project.template || "story",
    workspaceMode: project.workspaceMode || (project.template === "quick" ? "quick" : "project"),
    format: project.format,
    targetDuration: project.targetDuration,
    aspectRatio: project.aspectRatio,
    stage: STAGES.includes(project.stage) ? project.stage : "intake",
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    assetCount: assets.filter((asset) => asset.kind !== "take").length,
    takeCount: assets.filter((asset) => asset.kind === "take").length,
    shotCount: shots.length,
    readiness: projectReadiness(project),
    sortOrder: Number.isFinite(Number(project.sortOrder)) ? Number(project.sortOrder) : null,
    archivedAt: project.archivedAt || null,
  };
}

async function ensureProjectDirectories(root) {
  await mkdir(resolveInside(root, "assets"), { recursive: true });
  await mkdir(resolveInside(root, "runs"), { recursive: true });
  await mkdir(resolveInside(root, "roughcut"), { recursive: true });
  await mkdir(resolveInside(root, "exports"), { recursive: true });
}

export async function listProjects({ includeArchived = false } = {}) {
  await mkdir(PROJECTS_ROOT, { recursive: true });
  const entries = await readdir(PROJECTS_ROOT, { withFileTypes: true });
  const projects = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    try {
      const root = resolveInside(PROJECTS_ROOT, entry.name);
      const project = JSON.parse(await readFile(resolveInside(root, "project.json"), "utf8"));
      const summary = projectSummary(normalizeProject(project));
      if (includeArchived || !summary.archivedAt) projects.push(summary);
    } catch {
      // Incomplete or unrelated folders stay invisible instead of breaking the project library.
    }
  }
  return projects.sort((a, b) => {
    const leftOrder = Number.isFinite(Number(a.sortOrder)) ? Number(a.sortOrder) : Number.MAX_SAFE_INTEGER;
    const rightOrder = Number.isFinite(Number(b.sortOrder)) ? Number(b.sortOrder) : Number.MAX_SAFE_INTEGER;
    return leftOrder - rightOrder || String(b.updatedAt).localeCompare(String(a.updatedAt));
  });
}

export async function updateProjectMetadata(projectId, input = {}) {
  const { project } = await ensureProject(projectId);
  const next = { ...project };
  if (Object.hasOwn(input, "title")) {
    const title = String(input.title || "").trim();
    if (!title) throw Object.assign(new Error("项目名称不能为空"), { statusCode: 400 });
    next.title = title.slice(0, 80);
  }
  if (Object.hasOwn(input, "archived")) next.archivedAt = input.archived ? new Date().toISOString() : null;
  if (Object.hasOwn(input, "sortOrder")) next.sortOrder = Math.max(0, Number(input.sortOrder) || 0);
  return writeProject(next);
}

export async function reorderProjects(ids = []) {
  const uniqueIds = [...new Set(ids.map((id) => safeId(id)).filter(Boolean))];
  const summaries = await listProjects({ includeArchived: false });
  const known = new Set(summaries.map((item) => item.id));
  const ordered = [...uniqueIds.filter((id) => known.has(id)), ...summaries.map((item) => item.id).filter((id) => !uniqueIds.includes(id))];
  for (const [index, id] of ordered.entries()) await updateProjectMetadata(id, { sortOrder: index });
  return listProjects();
}

export async function renameAsset(projectId, assetId, name) {
  const { project } = await ensureProject(projectId);
  const title = String(name || "").trim();
  if (!title) throw Object.assign(new Error("资产名称不能为空"), { statusCode: 400 });
  let found = false;
  project.assets = project.assets.map((asset) => {
    if (asset.id !== assetId) return asset;
    found = true;
    return { ...asset, name: title.slice(0, 120), updatedAt: new Date().toISOString() };
  });
  if (!found) throw Object.assign(new Error("资产不存在"), { statusCode: 404 });
  return writeProject(project);
}

export async function assetStorageDetail(projectId, assetId) {
  const { root, project } = await ensureProject(projectId);
  const asset = project.assets.find((item) => item.id === assetId);
  if (!asset) throw Object.assign(new Error("资产不存在"), { statusCode: 404 });
  const absolutePath = resolveInside(root, asset.relativePath);
  const info = await stat(absolutePath);
  let sameHashRecords = 0;
  if (asset.sha256) {
    const entries = await readdir(PROJECTS_ROOT, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      try {
        const other = normalizeProject(JSON.parse(await readFile(resolveInside(PROJECTS_ROOT, entry.name, "project.json"), "utf8")));
        sameHashRecords += other.assets.filter((item) => item.sha256 === asset.sha256).length;
      } catch {
        // Ignore incomplete project folders.
      }
    }
  }
  return { projectId, assetId, name: asset.name, relativePath: asset.relativePath, absolutePath, size: info.size, sha256: asset.sha256 || null, source: asset.source || "unknown", hardLinkCount: Number(info.nlink) || 1, sameHashRecords };
}

export async function storageSummary() {
  await mkdir(PROJECTS_ROOT, { recursive: true });
  const categories = {
    assets: { label: "项目资产正本", files: 0, logicalBytes: 0 },
    runs: { label: "平台运行缓存", files: 0, logicalBytes: 0 },
    roughcut: { label: "粗剪工作文件", files: 0, logicalBytes: 0 },
    exports: { label: "导出与发布包", files: 0, logicalBytes: 0 },
    other: { label: "清单与其他文件", files: 0, logicalBytes: 0 },
  };
  const physical = new Map();
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const absolutePath = path.join(directory, entry.name);
      if (entry.isDirectory()) { await walk(absolutePath); continue; }
      const info = await stat(absolutePath);
      const relative = path.relative(PROJECTS_ROOT, absolutePath).split(path.sep);
      const section = ["assets", "runs", "roughcut", "exports"].find((name) => relative.includes(name)) || "other";
      categories[section].files += 1;
      categories[section].logicalBytes += info.size;
      physical.set(`${info.dev}:${info.ino}`, info.size);
    }
  }
  await walk(PROJECTS_ROOT);
  const list = Object.entries(categories).map(([key, value]) => ({ key, ...value }));
  return { root: PROJECTS_ROOT, files: list.reduce((sum, item) => sum + item.files, 0), logicalBytes: list.reduce((sum, item) => sum + item.logicalBytes, 0), physicalBytes: [...physical.values()].reduce((sum, size) => sum + size, 0), categories: list };
}

export async function createStoredProject(input = {}) {
  const base = safeId(input.title || "project", "project").slice(0, 48);
  const id = safeId(input.id || base + "-" + randomUUID().slice(0, 8), "project");
  const project = createProject({ ...input, id });
  return writeProject(project);
}

export function createSeedProject() {
  const now = new Date().toISOString();
  return normalizeProject({
    schemaVersion: 9,
    id: "spore-era",
    title: "孢子纪元 · 三镜头闭环",
    format: "AI 剧情短片",
    targetDuration: 18,
    aspectRatio: "16:9",
    stage: "bible",
    createdAt: now,
    updatedAt: now,
    intent: "用微观孢子世界表现一次不可逆的选择，让观众先感到美，再意识到代价。",
    logline: "废弃培养舱里，一个微小角色按下被禁止的按钮，唤醒了会复制记忆的孢子母体。",
    brief: {
      audience: "喜欢科幻寓言与强视觉短片的年轻观众",
      themeQuestion: "面对美丽但危险的诱惑，人是否会主动停下？",
      emotionalPromise: "先被微观奇观吸引，最后感到选择已不可逆。",
      visualAnchor: "第二颗按钮与同步复制的背部光点",
      constraints: "单主角、单场景、少对白，优先保证三镜连续性。",
    },
    script: {
      premise: "诱惑越美，代价越难察觉。",
      outline: "逼近按钮 → 触发复制 → 复制体回应。",
      protagonist: "背部带有稳定微光的小型探索者",
      want: "确认第二颗按钮隐藏的秘密",
      need: "学会在未知诱惑前承担选择的后果",
      obstacle: "按钮禁令、空间警告和自身好奇心",
      choice: "明知危险仍按下按钮",
      beats: {
        hook: "废弃培养舱中，只有第二颗按钮仍在呼吸般发光。",
        setup: "主角靠近，菌丝按距离逐层亮起。",
        trigger: "指尖触碰按钮，空间声音骤停。",
        escalation: "深井产生与主角背光同步的复制脉冲。",
        climax: "一个光点快速分裂为数十个复制体。",
        resolution: "所有复制体同步抬头，画面切黑。",
      },
      locked: false,
    },
    bible: {
      visualThesis: "生物荧光与工业遗迹共生；美丽表面下持续积累危险信号。",
      characterAnchor: "主角体型小，背部微光稳定；紧张时光点收缩，不改变基础轮廓。",
      worldRules: "孢子受声波与触碰激活；第二颗按钮一旦按下，菌群会复制主角的记忆。",
      sceneAnchor: "废弃培养舱下层。左侧为控制台，右后方为深井状母体空间。",
      cameraLanguage: "低机位贴地推进；触发前克制，触发后空间尺度骤然扩大。",
      palette: "深靛蓝、孢子青绿、危险琥珀、局部冷白。",
      prohibitions: "禁止无因换景；禁止角色轮廓、服装和主光方向漂移。",
      locked: false,
    },
    assets: [],
    shots: [
      {
        id: "S01",
        title: "微光逼近第二颗按钮",
        purpose: "建立诱惑与危险距离",
        duration: 6,
        model: "pixverse:minimax-h3",
        quality: "768p",
        status: "draft",
        entryState: "主角停在控制台前，第二颗按钮未被触碰。",
        action: "低机位推进，主角伸手，菌丝按距离逐层亮起。",
        exitState: "指尖悬停在按钮上方，环境声抽空。",
        prompt: "",
        requiredAssets: [],
        takes: [],
        selectedTakeId: null,
        stale: false,
      },
      {
        id: "S02",
        title: "按钮被按下",
        purpose: "完成输入、反馈和状态变化",
        duration: 6,
        model: "dreamina:seedance2.5",
        quality: "720p",
        status: "draft",
        entryState: "指尖悬停，菌丝半亮，空间无声。",
        action: "按下按钮，触点亮起，菌膜收缩，深井出现复制脉冲。",
        exitState: "深井出现与主角背光同步的光点。",
        prompt: "",
        requiredAssets: [],
        takes: [],
        selectedTakeId: null,
        stale: false,
      },
      {
        id: "S03",
        title: "复制体回应",
        purpose: "揭示选择的代价",
        duration: 6,
        model: "pixverse:minimax-h3",
        quality: "768p",
        status: "draft",
        entryState: "深井中只有一个同步光点。",
        action: "越肩看向深井，光点从一个分裂为数十个。",
        exitState: "所有光点同步抬头，画面切黑。",
        prompt: "",
        requiredAssets: [],
        takes: [],
        selectedTakeId: null,
        stale: false,
      },
    ],
    skillRuns: [],
    generationJobs: [],
    exports: [],
  });
}

export async function ensureProject(projectId = "spore-era") {
  const id = safeId(projectId, "project");
  const root = resolveInside(PROJECTS_ROOT, id);
  await ensureProjectDirectories(root);
  const manifestPath = resolveInside(root, "project.json");
  try {
    const project = normalizeProject(JSON.parse(await readFile(manifestPath, "utf8")));
    return { root, manifestPath, project };
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    const project = createProject({ id, title: id, template: "story" });
    await writeProject(project);
    return { root, manifestPath, project };
  }
}

export async function writeProject(project) {
  const id = safeId(project.id, "project");
  const root = resolveInside(PROJECTS_ROOT, id);
  await ensureProjectDirectories(root);
  const next = {
    ...normalizeProject(project),
    id,
    schemaVersion: 9,
    updatedAt: new Date().toISOString(),
  };
  const manifestPath = resolveInside(root, "project.json");
  const temporaryPath = resolveInside(root, ".project-" + process.pid + "-" + randomUUID() + ".tmp");
  await writeFile(temporaryPath, JSON.stringify(next, null, 2) + "\n", "utf8");
  await rename(temporaryPath, manifestPath);
  return next;
}

export function newRunId(prefix = "run") {
  return prefix + "-" + Date.now() + "-" + randomUUID().slice(0, 8);
}
