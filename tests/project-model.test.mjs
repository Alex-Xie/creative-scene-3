import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { STAGES, createProject, createSeedProject, hashBuffer, normalizeProject, projectSummary, resolveInside, safeId } from "../local-core/project-model.mjs";

test("creates a complete eight-stage seed project", () => {
  const project = createSeedProject();
  assert.equal(project.schemaVersion, 9);
  assert.equal(project.shots.length, 3);
  assert.deepEqual(project.assets, []);
  assert.deepEqual(project.skillRuns, []);
  assert.ok(project.bible.visualThesis);
  assert.ok(project.brief.themeQuestion);
  assert.ok(project.script.beats.climax);
  assert.equal(project.shots[0].shotSize, "中景");
  assert.deepEqual(STAGES, ["intake", "script", "bible", "assets", "shots", "generate", "review", "cut"]);
});

test("keeps resolved files inside the project root", () => {
  const root = path.resolve("/tmp/creative-os-project");
  assert.equal(resolveInside(root, "assets", "frame.png"), path.join(root, "assets", "frame.png"));
  assert.throws(() => resolveInside(root, "..", "outside.txt"), /超出允许/);
});

test("normalizes ids and hashes asset bytes", () => {
  assert.equal(safeId(" Scene 01 / Front "), "Scene-01-Front");
  assert.equal(hashBuffer(Buffer.from("creative-os")).length, 64);
});

test("creates generic projects from independent templates", () => {
  const story = createProject({ id: "story-one", title: "新的故事", template: "story" });
  const visual = createProject({ id: "visual-one", title: "视觉测试", template: "visual", targetDuration: 6 });
  assert.equal(story.stage, "intake");
  assert.equal(story.shots.length, 3);
  assert.equal(story.structureMode, "scene-based");
  assert.equal(story.productionScenes.length, 1);
  assert.ok(story.shots.every((shot) => shot.sceneId === "SC01"));
  assert.equal(story.intent, "");
  assert.deepEqual(story.creativeDirections, []);
  assert.equal(story.selectedCreativeDirectionId, null);
  assert.equal(visual.shots.length, 1);
  assert.equal(visual.structureMode, "direct-shots");
  assert.equal(visual.targetDuration, 6);
  assert.notEqual(story.id, visual.id);
});

test("persists the home creative intent and preferred agent model", () => {
  const project = createProject({ id: "seeded", title: "带创意的新项目", intent: "让一座城市像纸张一样折叠", preferredAgentModel: "codex:local" });
  assert.equal(project.intent, "让一座城市像纸张一样折叠");
  assert.equal(project.preferredAgentModel, "codex:local");
});

test("migrates earlier projects with professional creative defaults", () => {
  const legacy = createProject({ id: "legacy", title: "旧项目" });
  legacy.schemaVersion = 2;
  delete legacy.brief;
  legacy.script = { premise: "前提", outline: "推进", locked: false };
  delete legacy.shots[0].shotSize;
  const project = normalizeProject(legacy);
  assert.equal(project.schemaVersion, 9);
  assert.equal(project.brief.audience, "");
  assert.equal(project.script.beats.hook, "");
  assert.equal(project.shots[0].shotSize, "中景");
  assert.equal(project.shots[0].model, "dreamina:seedance2.5");
  assert.equal(project.shots[0].quality, "720p");
  assert.deepEqual(project.creativeDirections, []);
  assert.equal(project.selectedCreativeDirectionId, null);
  assert.deepEqual(project.settings, []);
  assert.equal(project.productionScenes[0].id, "SC01");
  assert.equal(project.shots[0].sceneId, "SC01");
});

test("creates a persistent no-project quick workspace", () => {
  const quick = createProject({ id: "quick-lab", title: "快速实验室", template: "quick" });
  assert.equal(quick.workspaceMode, "quick");
  assert.equal(quick.structureMode, "direct-shots");
  assert.equal(quick.shots.length, 1);
  assert.deepEqual(quick.productionScenes, []);
  assert.deepEqual(quick.settings, []);
});

test("migrates the reserved quick-lab id from an earlier generic project", () => {
  const legacy = createProject({ id: "quick-lab", title: "快速实验室", template: "story" });
  legacy.template = "story";
  legacy.workspaceMode = "project";
  const quick = normalizeProject(legacy);
  assert.equal(quick.template, "quick");
  assert.equal(quick.workspaceMode, "quick");
  assert.equal(quick.structureMode, "direct-shots");
});

test("migrates supervised web jobs into explicit recoverable states", () => {
  const legacy = createProject({ id: "jobs", title: "生成任务" });
  legacy.generationJobs = [{
    id: "dreamina-S01",
    shotId: "S01",
    provider: "即梦 Dreamina",
    model: "Seedance 2.5",
    status: "complete",
    source: "supervised-web",
    importedAssetId: "S01-take:v01",
    createdAt: "2026-08-08T00:00:00.000Z",
  }];
  const project = normalizeProject(legacy);
  assert.equal(project.generationJobs[0].mode, "supervised-web");
  assert.equal(project.generationJobs[0].status, "imported");
  assert.equal(project.generationJobs[0].progress, 100);
  assert.equal(project.generationJobs[0].attempt, 1);
  assert.equal(project.generationJobs[0].submitId, null);
  assert.deepEqual(project.generationJobs[0].checklist, {
    assetUploaded: false,
    parametersConfirmed: false,
    submitted: false,
    resultDownloaded: false,
  });
});

test("keeps unknown generation cost distinct from verified zero cost", () => {
  const project = createProject({ id: "costs", title: "积分记录" });
  project.generationJobs = [
    { id: "unknown", shotId: "S01", model: "dreamina:seedance2.5", mode: "cli", creditCount: null },
    { id: "free", shotId: "S01", model: "pixverse:gemini-3.1-flash", mode: "cli", creditCount: 0 },
  ];
  const normalized = normalizeProject(project);
  assert.equal(normalized.generationJobs[0].creditCount, null);
  assert.equal(normalized.generationJobs[1].creditCount, 0);
});

test("preserves the Dreamina upscale operation across project reloads", () => {
  const project = createProject({ id: "upscale", title: "高清放大" });
  project.generationJobs = [{
    id: "upscale-1",
    targetType: "asset",
    operation: "image-upscale",
    model: "dreamina:image-upscale",
    sourceAssetIds: ["source:v01"],
    settings: { resolution: "4k" },
  }];
  const normalized = normalizeProject(project);
  assert.equal(normalized.generationJobs[0].operation, "image-upscale");
  assert.equal(normalized.generationJobs[0].settings.resolution, "4k");
});

test("summarizes project progress for the home library", () => {
  const project = createProject({ id: "summary", title: "项目摘要", template: "brand" });
  const summary = projectSummary(project);
  assert.equal(summary.title, "项目摘要");
  assert.equal(summary.shotCount, 3);
  assert.equal(summary.assetCount, 0);
  assert.equal(summary.readiness, 0);
});

test("persists bounded storyboard views and task matrices in project truth", () => {
  const project = createProject({ id: "matrix-state", title: "矩阵状态" });
  project.storyboardViews = Array.from({ length: 30 }, (_, index) => ({ id: "v" + index, name: "视图" + index }));
  project.taskMatrices = Array.from({ length: 15 }, (_, index) => ({
    id: "m" + index,
    title: "矩阵" + index,
    status: index === 0 ? "ready" : "complete",
    cells: Array.from({ length: 110 }, (__, cellIndex) => ({ id: "c" + cellIndex, status: "ready" })),
  }));
  const normalized = normalizeProject(project);
  assert.equal(normalized.storyboardViews.length, 24);
  assert.equal(normalized.taskMatrices.length, 12);
  assert.equal(normalized.taskMatrices[0].id, "m0");
  assert.equal(normalized.taskMatrices[0].cells.length, 96);
});

test("persists bounded review, Agent proposal and model insight history", () => {
  const project = createProject({ id: "review-state", title: "审片状态" });
  project.reviewSessions = Array.from({ length: 30 }, (_, index) => ({ id: "r" + index, title: "审片" + index, candidates: Array.from({ length: 16 }, (__, candidateIndex) => ({ id: "c" + candidateIndex })) }));
  project.agentProposals = Array.from({ length: 60 }, (_, index) => ({ id: "p" + index, status: "preview", contextIds: Array.from({ length: 30 }, (__, contextIndex) => "n" + contextIndex) }));
  project.modelInsights = Array.from({ length: 120 }, (_, index) => ({ modelKey: "model-" + index, reviews: index }));
  const normalized = normalizeProject(project);
  assert.equal(normalized.reviewSessions.length, 24);
  assert.equal(normalized.reviewSessions[0].candidates.length, 12);
  assert.equal(normalized.agentProposals.length, 48);
  assert.equal(normalized.agentProposals[0].contextIds.length, 24);
  assert.equal(normalized.modelInsights.length, 100);
});

test("persists ordered shot inputs, notes, recipes and Agent diagnostics with bounds", () => {
  const project = createProject({ id: "roadmap-close", title: "路线图收口" });
  project.shots[0].inputReferences = [{ assetId: "a", logicalId: "hero", role: "character", label: "角色" }, { assetId: "b", logicalId: "scene", role: "location", label: "场景" }];
  project.shots[0].notes = "保持轴线";
  project.experimentRecipes = Array.from({ length: 60 }, (_, index) => ({ id: "recipe-" + index, title: "配方 " + index, hypothesis: "假设", singleVariable: "model", modelKeys: ["pixverse:v6"] }));
  project.agentDiagnostics = Array.from({ length: 120 }, (_, index) => ({ id: "diagnosis-" + index, targetId: "task-" + index, diagnosis: "诊断 " + index }));
  const normalized = normalizeProject(project);
  assert.deepEqual(normalized.shots[0].inputReferences.map((item) => item.order), [1, 2]);
  assert.equal(normalized.shots[0].notes, "保持轴线");
  assert.equal(normalized.experimentRecipes.length, 48);
  assert.equal(normalized.agentDiagnostics.length, 100);
});

test("migrates 3.0 project memory and bounded inspectable Agent runs", () => {
  const project = createProject({ id: "memory-v3", title: "项目记忆" });
  project.projectMemory = {
    version: 2,
    creativeGoal: "保持一个明确视觉机制",
    mustKeep: ["主角服装一致", "9:16"],
    packs: [{ id: "character-main", type: "character", name: "主角约束", mustKeep: ["短发"] }],
    inheritance: [{ targetType: "shot", targetId: "S01", packIds: ["character-main"], overrides: { mood: "calm" } }],
  };
  project.agentRuns = Array.from({ length: 120 }, (_, index) => ({ id: "run-" + index, status: "needs-approval", phase: "propose", contextIds: ["node-1"], steps: [{ phase: "read", status: "completed" }] }));
  const normalized = normalizeProject(project);
  assert.equal(normalized.schemaVersion, 9);
  assert.equal(normalized.projectMemory.version, 2);
  assert.equal(normalized.projectMemory.packs[0].type, "character");
  assert.deepEqual(normalized.projectMemory.inheritance[0].packIds, ["character-main"]);
  assert.equal(normalized.agentRuns.length, 100);
  assert.equal(normalized.agentRuns[0].steps[0].phase, "read");
});
