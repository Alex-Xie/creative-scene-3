import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";

import { GraphStore } from "../local-core/graph-store.mjs";
import { createProject, normalizeProject } from "../local-core/project-model.mjs";

function measure(label, budgetMs, work) {
  const started = performance.now();
  const value = work();
  const elapsedMs = performance.now() - started;
  return { label, budgetMs, elapsedMs: Number(elapsedMs.toFixed(2)), passed: elapsedMs <= budgetMs, value };
}

const project = createProject({ id: "performance-budget", title: "3.0 性能门禁", template: "story" });
project.shots = Array.from({ length: 1000 }, (_, index) => ({ id: `S${String(index + 1).padStart(4, "0")}`, title: `镜头 ${index + 1}`, prompt: `人物在场景中完成动作 ${index % 40}`, status: index % 4 ? "ready" : "review", model: "dreamina:seedance2.5", quality: "720p", duration: 5, requiredAssets: [], requiredEntityIds: [], takes: [] }));
project.assets = Array.from({ length: 10_000 }, (_, index) => ({ id: `asset-${index}`, logicalId: `asset-${index}`, version: 1, name: `素材 ${index}`, kind: index % 3 ? "styleframe" : "character", relativePath: `assets/${index}.png`, source: "synthetic", locked: true }));

const results = [];
results.push(measure("normalize 1000 shots + 10000 asset records", 1500, () => normalizeProject(project)));
const normalized = results[0].value;
results.push(measure("filter 1000 storyboard rows", 150, () => normalized.shots.filter((shot) => shot.status === "review" && shot.prompt.includes("人物")).length));
results.push(measure("scan 10000 asset metadata", 150, () => normalized.assets.filter((asset) => asset.name.includes("99") || asset.kind === "character").length));

const graphProject = { ...normalized, id: "performance-graph", assets: normalized.assets.slice(0, 1500), shots: [], generationJobs: [], exports: [] };
const root = await mkdtemp(path.join(os.tmpdir(), "creative-scene-budget-"));
const store = await new GraphStore(root).init();
const graphStarted = performance.now();
store.syncProject(graphProject);
const graph = store.getGraph(graphProject.id);
const graphElapsed = performance.now() - graphStarted;
results.push({ label: "sync/read 1500-node-class graph", budgetMs: 3000, elapsedMs: Number(graphElapsed.toFixed(2)), passed: graphElapsed <= 3000 && graph.nodes.length >= 1500, value: graph.nodes.length });

const report = { checkedAt: new Date().toISOString(), environment: { node: process.version, platform: process.platform, arch: process.arch }, results: results.map((result) => ({ label: result.label, budgetMs: result.budgetMs, elapsedMs: result.elapsedMs, passed: result.passed })), passed: results.every((result) => result.passed), boundaries: ["此脚本验证本地数据路径与筛选预算，不等于浏览器 50–60fps、冷启动或 30 分钟内存实测。", "10,000 资产为合成元数据，不包含真实缩略图解码。"] };
process.stdout.write(JSON.stringify(report, null, 2) + "\n");
if (!report.passed) process.exitCode = 1;
