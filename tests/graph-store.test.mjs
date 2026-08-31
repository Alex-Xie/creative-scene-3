import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp } from "node:fs/promises";
import path from "node:path";
import os from "node:os";

import { GraphStore } from "../local-core/graph-store.mjs";

function projectFixture() {
  return {
    schemaVersion: 8,
    id: "graph-fixture",
    title: "关系图测试",
    stage: "review",
    aspectRatio: "16:9",
    intent: "测试真实生产关系",
    logline: "一个镜头从参考图生成视频。",
    brief: {},
    script: { premise: "关系必须可追溯", outline: "" },
    creativeDirections: [],
    settings: [{ id: "CHAR01", type: "character", name: "角色 A", description: "角色锚点" }],
    productionScenes: [{ id: "SC01", title: "测试场次" }],
    assets: [{ id: "asset-v1", logicalId: "hero", version: 1, name: "角色参考图", kind: "character", entityId: "CHAR01", relativePath: "assets/hero.png", source: "upload", locked: true, sha256: "abc" }],
    shots: [{ id: "S01", title: "主镜头", purpose: "建立角色", sceneId: "SC01", prompt: "角色抬头", model: "dreamina:seedance2.5", status: "ready", requiredAssets: ["hero"], requiredEntityIds: ["CHAR01"], takes: [{ id: "T01", assetId: "take-asset", name: "Take 01", relativePath: "assets/take.mp4", verdict: "通过", note: "可用", score: 88 }], selectedTakeId: "T01" }],
    generationJobs: [{ id: "JOB01", targetType: "take", shotId: "S01", platform: "dreamina", model: "dreamina:seedance2.5", status: "imported", sourceAssetIds: ["asset-v1"], importedAssetIds: ["take-asset"], promptSnapshot: "角色抬头", createdAt: "2026-08-09T00:00:00.000Z" }],
    exports: [{ id: "CUT01", name: "粗剪 01", relativePath: "exports/cut.mp4", status: "ready" }],
    createdAt: "2026-08-09T00:00:00.000Z",
    updatedAt: "2026-08-09T00:00:00.000Z",
  };
}

test("maps legacy project objects into typed semantic relations", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "creative-scene-graph-"));
  const store = await new GraphStore(root).init();
  store.syncProject(projectFixture());
  const graph = store.getGraph("graph-fixture");
  assert.ok(graph.nodes.some((node) => node.type === "brief"));
  assert.ok(graph.nodes.some((node) => node.type === "shot"));
  assert.ok(graph.nodes.some((node) => node.type === "generation-task"));
  assert.ok(graph.nodes.some((node) => node.type === "review-decision"));
  assert.ok(graph.nodes.some((node) => node.type === "rough-cut"));
  const predicates = new Set(graph.edges.map((edge) => edge.predicate));
  for (const predicate of ["derived-from", "references", "used-by", "version-of", "selected-as-main", "generated-by", "approved-for", "reviews"]) assert.ok(predicates.has(predicate), predicate);
  const versionCount = store.db.prepare("SELECT COUNT(*) AS count FROM object_versions WHERE object_id=?").get("graph-fixture:asset:hero").count;
  assert.equal(versionCount, 1);
});

test("connects generated media directly to its visible input and persists manual canvas relations", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "creative-scene-direct-relation-"));
  const store = await new GraphStore(root).init();
  const project = projectFixture();
  project.assets.push({ id: "image-result-v1", logicalId: "image-result", version: 1, name: "生成结果", kind: "styleframe", relativePath: "assets/result.png", source: "pixverse-cli", locked: true, metadata: { model: "pixverse:gemini-3.1-flash" } });
  project.generationJobs.push({ id: "IMAGE-JOB", targetType: "asset", platform: "pixverse", model: "pixverse:gemini-3.1-flash", status: "imported", sourceAssetIds: ["asset-v1"], importedAssetIds: ["image-result-v1"], promptSnapshot: "保持角色并生成新画面", createdAt: "2026-08-09T00:01:00.000Z" });
  store.syncProject(project);
  const resultId = "graph-fixture:asset-version:image-result-v1";
  const sourceId = "graph-fixture:asset-version:asset-v1";
  let graph = store.getGraph(project.id);
  assert.ok(graph.edges.some((edge) => edge.source === resultId && edge.target === sourceId && edge.predicate === "derived-from"));
  const takeId = "graph-fixture:take:T01";
  assert.ok(graph.edges.some((edge) => edge.source === takeId && edge.target === sourceId && edge.predicate === "derived-from"), "video Take should keep a direct provenance edge to its source image");
  const shotId = "graph-fixture:shot:S01";
  graph = store.addRelation(project.id, resultId, "references", shotId, { manual: true });
  assert.ok(graph.edges.some((edge) => edge.source === resultId && edge.target === shotId && edge.predicate === "references"));
});

test("persists manual canvas positions separately from production objects", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "creative-scene-position-"));
  const store = await new GraphStore(root).init();
  store.syncProject(projectFixture());
  const before = store.getGraph("graph-fixture").nodes[0];
  store.updatePositions("graph-fixture", [{ id: before.id, x: 912, y: 488, width: 333, height: 211 }]);
  store.syncProject(projectFixture());
  const after = store.getGraph("graph-fixture").nodes.find((node) => node.id === before.id);
  assert.deepEqual(after.position, { x: 912, y: 488 });
  assert.deepEqual(after.size, { width: 333, height: 211 });
});

test("persists recoverable canvas hiding without deleting objects or relations", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "creative-scene-visibility-"));
  const store = await new GraphStore(root).init();
  store.syncProject(projectFixture());
  const before = store.getGraph("graph-fixture");
  const target = before.nodes.find((node) => node.mediaKind === "image");
  const relationCount = before.edges.length;
  store.updateCollapsed("graph-fixture", [target.id], true);
  store.syncProject(projectFixture());
  const hidden = store.getGraph("graph-fixture");
  assert.equal(hidden.nodes.find((node) => node.id === target.id).collapsed, true);
  assert.equal(hidden.nodes.length, before.nodes.length);
  assert.equal(hidden.edges.length, relationCount);
  store.updateCollapsed("graph-fixture", [target.id], false);
  assert.equal(store.getGraph("graph-fixture").nodes.find((node) => node.id === target.id).collapsed, false);
});

test("cancels safe local tasks and archives terminal tasks without deleting audit data", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "creative-scene-task-recovery-"));
  const store = await new GraphStore(root).init();
  store.syncProject(projectFixture());
  const task = store.createTask("graph-fixture", { operation: "video", mode: "manual", status: "awaiting-confirmation", modelKey: "hailuo:member-web", platform: "hailuo", billing: "membership", estimatedRule: "以会员页面为准", prompt: "测试任务", context: [], payload: {} });
  assert.equal(store.cancelTask("graph-fixture", task.id).status, "cancelled");
  store.archiveTask("graph-fixture", task.id);
  assert.equal(store.getGraph("graph-fixture").tasks.some((item) => item.id === task.id), false);
  const persisted = store.db.prepare("SELECT status,archived_at FROM agent_tasks WHERE id=?").get(task.id);
  assert.equal(persisted.status, "cancelled");
  assert.ok(persisted.archived_at);
  assert.throws(() => store.cancelTask("other-project", task.id), /任务不存在/);
});

test("hides rejected browser echoes while preserving their audit object", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "creative-scene-rejected-echo-"));
  const store = await new GraphStore(root).init();
  const project = projectFixture();
  project.assets.push({
    id: "echo-v1",
    logicalId: "echo",
    version: 1,
    name: "错误参考图回显",
    kind: "styleframe",
    relativePath: "assets/echo.jpeg",
    source: "hailuo-browser-member",
    metadata: { validationStatus: "rejected", rejectionReason: "browser-result-aspect-mismatch" },
  });
  store.syncProject(project);
  const graph = store.getGraph(project.id);
  assert.equal(graph.nodes.some((node) => node.id === "graph-fixture:asset-version:echo-v1"), false);
  assert.ok(store.db.prepare("SELECT 1 FROM objects WHERE id=?").get("graph-fixture:asset-version:echo-v1"), "rejected record stays in the audit database");
});

test("reconciles selected-as-main when the chosen asset version changes", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "creative-scene-main-version-"));
  const store = await new GraphStore(root).init();
  const project = projectFixture();
  project.assets = [
    { ...project.assets[0], id: "asset-v1", version: 1, locked: true },
    { ...project.assets[0], id: "asset-v2", version: 2, name: "角色参考图 v2", relativePath: "assets/hero-v2.png", locked: false },
  ];
  store.syncProject(project);
  project.assets = project.assets.map((asset) => ({ ...asset, locked: asset.id === "asset-v2" }));
  project.updatedAt = "2026-08-09T01:00:00.000Z";
  store.syncProject(project);
  const selected = store.getGraph(project.id).edges.filter((edge) => edge.predicate === "selected-as-main" && edge.target === "graph-fixture:asset:hero");
  assert.deepEqual(selected.map((edge) => edge.source), ["graph-fixture:asset-version:asset-v2"]);
});

test("creates a release package node and included-in relations for every packaged source", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "creative-scene-release-"));
  const store = await new GraphStore(root).init();
  store.syncProject(projectFixture());
  const graph = store.getGraph("graph-fixture");
  const sources = graph.nodes.filter((node) => node.filePath).slice(0, 2).map((node) => node.id);
  const packageId = store.addReleasePackage("graph-fixture", { id: "release-test", platform: "bilibili", title: "测试发布包", manifestPath: "exports/release/release-package.json", archivePath: "exports/release.zip", payload: { exportStatus: "ready" }, sourceObjectIds: sources, createdAt: new Date().toISOString() });
  const after = store.getGraph("graph-fixture");
  assert.equal(after.nodes.find((node) => node.id === packageId).type, "release-package");
  assert.deepEqual(after.edges.filter((edge) => edge.target === packageId && edge.predicate === "included-in").map((edge) => edge.source).sort(), sources.sort());
});

test("propagates the real platform failure into the agent task", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "creative-scene-task-error-"));
  const store = await new GraphStore(root).init();
  const project = projectFixture();
  store.syncProject(project);
  const task = store.createTask(project.id, { operation: "image", mode: "manual", status: "submitted", modelKey: "dreamina:5.0Pro", platform: "dreamina", billing: "credits", estimatedRule: "按平台返回", prompt: "去掉手机", context: [], payload: {} });
  store.updateTask(task.id, "submitted", { job: { id: "JOB01" } });
  project.generationJobs[0] = { ...project.generationJobs[0], status: "failed", error: "invalid param:resolution_type" };
  store.syncProject(project);
  const failed = store.getTask(task.id);
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "invalid param:resolution_type");
});

test("exports and restores project graph state with tasks, manual relations and positions", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "creative-scene-snapshot-"));
  const store = await new GraphStore(root).init();
  const project = projectFixture();
  store.syncProject(project);
  const graph = store.getGraph(project.id);
  const source = graph.nodes.find((node) => node.mediaKind === "image");
  const target = graph.nodes.find((node) => node.type === "shot");
  store.addRelation(project.id, source.id, "references", target.id, { manual: true });
  store.updatePositions(project.id, [{ id: source.id, x: 777, y: 333, width: 345, height: 222 }]);
  const task = store.createTask(project.id, { operation: "video", mode: "manual", status: "awaiting-confirmation", modelKey: "hailuo:member-web", platform: "hailuo", billing: "membership", estimatedRule: "会员页面", prompt: "快照任务", context: [source.id], payload: {} });
  const state = store.exportProjectState(project.id);
  const mutated = { ...project, title: "错误改名", shots: [] };
  store.syncProject(mutated);
  store.restoreProjectState(project, state);
  const restored = store.getGraph(project.id);
  assert.equal(restored.project.title, project.title);
  assert.deepEqual(restored.nodes.find((node) => node.id === source.id).position, { x: 777, y: 333 });
  assert.ok(restored.edges.some((edge) => edge.source === source.id && edge.target === target.id && edge.predicate === "references"));
  assert.equal(store.getTask(task.id).prompt, "快照任务");
  assert.equal(store.integrityReport(project.id).ok, true);
});

test("keeps a 500-plus-node graph within the local performance baseline", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "creative-scene-graph-load-"));
  const store = await new GraphStore(root).init();
  const project = projectFixture();
  project.assets = Array.from({ length: 250 }, (_, index) => ({ id: "asset-" + index, logicalId: "logical-" + index, version: 1, name: "素材 " + index, relativePath: "assets/" + index + ".png", source: "upload", locked: true }));
  project.shots = Array.from({ length: 100 }, (_, index) => ({ id: "S" + index, title: "镜头 " + index, purpose: "性能基线", sceneId: "SC01", prompt: "测试 " + index, model: "dreamina:seedance2.5", status: "ready", requiredAssets: ["logical-" + (index % 250)], requiredEntityIds: [], takes: [] }));
  project.generationJobs = [];
  const started = performance.now();
  store.syncProject(project);
  const graph = store.getGraph(project.id);
  const elapsed = performance.now() - started;
  assert.ok(graph.nodes.length >= 600, "expected at least 600 nodes, got " + graph.nodes.length);
  assert.ok(elapsed < 3000, "600-node sync/read took " + elapsed.toFixed(1) + "ms");
  assert.equal(store.integrityReport(project.id).ok, true);
});

test("lists recent media across projects with one bounded aggregate query", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "creative-scene-global-media-"));
  const store = await new GraphStore(root).init();
  const first = projectFixture();
  const second = { ...projectFixture(), id: "graph-fixture-2", title: "第二项目", assets: projectFixture().assets.map((asset) => ({ ...asset, id: asset.id + "-2", logicalId: asset.logicalId + "-2", relativePath: "assets/second.png" })), shots: [], generationJobs: [], exports: [] };
  store.syncProject(first);
  store.syncProject(second);
  const media = store.listMediaObjects(20);
  assert.ok(media.length >= 2);
  assert.deepEqual(new Set(media.map((entry) => entry.projectId)), new Set([first.id, second.id]));
  assert.ok(media.every((entry) => entry.node.filePath && entry.projectTitle));
  assert.equal(store.listMediaObjects(1).length, 1);
  const searched = store.searchMediaObjects({ query: "第二项目", limit: 10 });
  assert.equal(searched.mode, "metadata-multimodal");
  assert.equal(searched.items.length, 1);
  assert.equal(searched.items[0].projectId, second.id);
});

test("reports runtime integrity, task states and object counts without mutating projects", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "creative-scene-runtime-"));
  const store = await new GraphStore(root).init();
  store.syncProject(projectFixture());
  const runtime = store.runtimeSummary();
  assert.deepEqual(runtime.database.integrity, ["ok"]);
  assert.equal(runtime.counts.projects, 1);
  assert.ok(runtime.counts.objects > 0);
  assert.ok(runtime.mediaKinds.image >= 1);
});
