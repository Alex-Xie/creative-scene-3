import assert from "node:assert/strict";
import test from "node:test";

import { AGENT_PHASES, buildContinuityReport, createAgentRun, finishAgentRun, normalizeProjectMemory, recommendModels } from "../local-core/intelligence.mjs";

test("normalizes versioned project memory with bounded constraint packs", () => {
  const memory = normalizeProjectMemory({ version: 3, creativeGoal: "保持同一视觉机制", mustKeep: ["主角一致", "主角一致"], packs: [{ id: "hero", type: "character", name: "主角", mustKeep: ["短发"] }], inheritance: [{ targetType: "shot", targetId: "S01", packIds: ["hero"], conflicts: ["服装变化"] }] }, { id: "p1", createdAt: "2026-08-10T00:00:00.000Z" });
  assert.equal(memory.version, 3);
  assert.deepEqual(memory.mustKeep, ["主角一致"]);
  assert.equal(memory.packs[0].type, "character");
  assert.deepEqual(memory.inheritance[0].conflicts, ["服装变化"]);
});

test("Agent Run exposes read analyze propose execute verify done and stops for approval", () => {
  const run = createAgentRun({ modelKey: "codex:local", prompt: "分析镜头", contextIds: ["shot:S01"] });
  assert.deepEqual(run.steps.map((step) => step.phase), AGENT_PHASES);
  const finished = finishAgentRun(run, { output: "建议调整镜头" });
  assert.equal(finished.status, "needs-approval");
  assert.equal(finished.phase, "propose");
  assert.equal(finished.steps.find((step) => step.phase === "propose").status, "needs-approval");
  assert.equal(finished.steps.find((step) => step.phase === "execute").status, "pending");
});

test("continuity report cites adjacent shot evidence and keeps human review explicit", () => {
  const report = buildContinuityReport({ shots: [{ id: "S01", continuityOut: "人物站在门内", requiredEntityIds: ["CHAR01"] }, { id: "S02", continuityIn: "人物站在门外", requiredEntityIds: [] }] });
  assert.equal(report.status, "needs-review");
  assert.ok(report.issues.some((issue) => issue.type === "state-mismatch"));
  assert.ok(report.issues.every((issue) => issue.humanReview));
  assert.match(report.disclaimer, /人工审片/);
});

test("capability routing hard-filters invalid reference and duration combinations", () => {
  const catalog = [
    { key: "a:image", label: "A", provider: "a", kind: "image", maxReferences: 1, modes: ["text", "reference"], ratios: ["9:16"], qualities: ["2k"] },
    { key: "b:image", label: "B", provider: "b", kind: "image", maxReferences: 4, modes: ["text", "reference"], ratios: ["9:16"], qualities: ["2k"], execution: "cli" },
  ];
  const routes = recommendModels(catalog, { kind: "image", references: 2, ratio: "9:16", quality: "2k" }, [{ modelKey: "b:image", reviews: 3, wins: 2 }]);
  assert.equal(routes[0].key, "b:image");
  assert.equal(routes[0].eligible, true);
  assert.equal(routes[1].eligible, false);
  assert.match(routes[1].blockers.join(" "), /参考图超过上限/);
});
