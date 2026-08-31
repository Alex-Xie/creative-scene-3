import { randomUUID } from "node:crypto";

export const AGENT_PHASES = ["read", "analyze", "propose", "execute", "verify", "done"];

const text = (value, limit = 4000) => String(value || "").trim().slice(0, limit);
const strings = (value, limit = 40) => [...new Set((Array.isArray(value) ? value : []).map((item) => text(item, 500)).filter(Boolean))].slice(0, limit);

export function normalizeProjectMemory(memory = {}, project = {}) {
  const now = project.updatedAt || project.createdAt || new Date().toISOString();
  return {
    version: Math.max(1, Number(memory.version) || 1),
    creativeGoal: text(memory.creativeGoal || project.intent),
    audience: text(memory.audience || project.brief?.audience, 1000),
    format: text(memory.format || project.format, 300),
    mustKeep: strings(memory.mustKeep),
    avoid: strings(memory.avoid),
    globalConstraints: strings(memory.globalConstraints),
    packs: (Array.isArray(memory.packs) ? memory.packs : []).map((pack, index) => ({
      id: text(pack?.id || `pack-${index + 1}`, 120),
      type: ["character", "scene", "product", "style", "delivery"].includes(pack?.type) ? pack.type : "style",
      name: text(pack?.name || `约束包 ${index + 1}`, 120),
      scope: text(pack?.scope || "project", 120),
      mustKeep: strings(pack?.mustKeep, 24),
      avoid: strings(pack?.avoid, 24),
      sourceIds: strings(pack?.sourceIds, 24),
      values: pack?.values && typeof pack.values === "object" ? pack.values : {},
      updatedAt: pack?.updatedAt || now,
    })).filter((pack, index, packs) => pack.id && packs.findIndex((item) => item.id === pack.id) === index).slice(0, 48),
    inheritance: (Array.isArray(memory.inheritance) ? memory.inheritance : []).map((rule) => ({
      targetType: ["scene", "shot", "asset", "task"].includes(rule?.targetType) ? rule.targetType : "shot",
      targetId: text(rule?.targetId, 120),
      packIds: strings(rule?.packIds, 24),
      overrides: rule?.overrides && typeof rule.overrides === "object" ? rule.overrides : {},
      conflicts: strings(rule?.conflicts, 24),
    })).filter((rule) => rule.targetId).slice(0, 240),
    updatedAt: memory.updatedAt || now,
  };
}

export function normalizeAgentRuns(runs = [], project = {}) {
  const fallback = project.updatedAt || project.createdAt || new Date().toISOString();
  return (Array.isArray(runs) ? runs : []).map((run) => ({
    id: text(run?.id, 160),
    kind: text(run?.kind || "conversation", 80),
    status: ["running", "needs-approval", "completed", "failed", "cancelled"].includes(run?.status) ? run.status : "running",
    phase: AGENT_PHASES.includes(run?.phase) ? run.phase : "read",
    modelKey: text(run?.modelKey, 160),
    prompt: text(run?.prompt, 40_000),
    contextIds: strings(run?.contextIds, 48),
    output: text(run?.output, 80_000),
    proposalIds: strings(run?.proposalIds, 48),
    error: text(run?.error, 4000),
    steps: (Array.isArray(run?.steps) ? run.steps : []).map((step) => ({
      phase: AGENT_PHASES.includes(step?.phase) ? step.phase : "read",
      status: ["pending", "running", "completed", "skipped", "failed", "needs-approval"].includes(step?.status) ? step.status : "pending",
      summary: text(step?.summary, 2000),
      evidenceIds: strings(step?.evidenceIds, 48),
      startedAt: step?.startedAt || null,
      completedAt: step?.completedAt || null,
    })).slice(0, AGENT_PHASES.length),
    createdAt: run?.createdAt || fallback,
    updatedAt: run?.updatedAt || fallback,
  })).filter((run, index, values) => run.id && values.findIndex((item) => item.id === run.id) === index).slice(0, 100);
}

export function createAgentRun({ modelKey = "", prompt = "", contextIds = [], kind = "conversation" } = {}) {
  const now = new Date().toISOString();
  return {
    id: `run-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`,
    kind,
    status: "running",
    phase: "analyze",
    modelKey: text(modelKey, 160),
    prompt: text(prompt, 40_000),
    contextIds: strings(contextIds, 48),
    output: "",
    proposalIds: [],
    error: "",
    steps: AGENT_PHASES.map((phase, index) => ({
      phase,
      status: index === 0 ? "completed" : index === 1 ? "running" : "pending",
      summary: index === 0 ? `已读取 ${strings(contextIds, 48).length} 个上下文对象` : "",
      evidenceIds: index === 0 ? strings(contextIds, 48) : [],
      startedAt: index <= 1 ? now : null,
      completedAt: index === 0 ? now : null,
    })),
    createdAt: now,
    updatedAt: now,
  };
}

export function finishAgentRun(run, { output = "", error = "" } = {}) {
  const now = new Date().toISOString();
  const failed = Boolean(error);
  return {
    ...run,
    status: failed ? "failed" : "needs-approval",
    phase: failed ? "analyze" : "propose",
    output: text(output, 80_000),
    error: text(error, 4000),
    updatedAt: now,
    steps: AGENT_PHASES.map((phase) => {
      const previous = (run.steps || []).find((step) => step.phase === phase) || { phase, status: "pending", summary: "", evidenceIds: [], startedAt: null, completedAt: null };
      if (phase === "read") return previous;
      if (phase === "analyze") return { ...previous, status: failed ? "failed" : "completed", completedAt: now, summary: failed ? text(error, 2000) : "分析完成并形成可检查输出" };
      if (phase === "propose" && !failed) return { ...previous, status: "needs-approval", startedAt: now, summary: "等待用户选择应用、继续执行或拒绝" };
      return previous;
    }),
  };
}

export function buildContinuityReport(project = {}) {
  const shots = Array.isArray(project.shots) ? project.shots : [];
  const issues = [];
  for (let index = 0; index < shots.length - 1; index += 1) {
    const current = shots[index];
    const next = shots[index + 1];
    const out = text(current.continuityOut, 1000);
    const incoming = text(next.continuityIn, 1000);
    if (!out || !incoming) issues.push({ id: `continuity-${current.id}-${next.id}-missing`, severity: "warning", type: "missing-state", fromShotId: current.id, toShotId: next.id, message: `相邻镜头 ${current.id} → ${next.id} 缺少连续性出入状态`, evidenceIds: [current.id, next.id], humanReview: true });
    else if (out.toLowerCase() !== incoming.toLowerCase()) issues.push({ id: `continuity-${current.id}-${next.id}-mismatch`, severity: "warning", type: "state-mismatch", fromShotId: current.id, toShotId: next.id, message: `出状态“${out}”与入状态“${incoming}”不一致`, evidenceIds: [current.id, next.id], humanReview: true });
    const currentEntities = new Set((current.requiredEntityIds || []).map(String));
    const nextEntities = new Set((next.requiredEntityIds || []).map(String));
    const dropped = [...currentEntities].filter((id) => !nextEntities.has(id));
    if (dropped.length) issues.push({ id: `continuity-${current.id}-${next.id}-entities`, severity: "info", type: "entity-change", fromShotId: current.id, toShotId: next.id, message: `实体 ${dropped.join("、")} 在下一镜头消失，请确认是否符合调度`, evidenceIds: dropped, humanReview: true });
  }
  return { checkedAt: new Date().toISOString(), shotCount: shots.length, issueCount: issues.length, status: issues.length ? "needs-review" : "clear", issues, automatedScope: ["continuityIn/Out", "requiredEntityIds"], disclaimer: "规则检查只提供证据和风险提示，最终连续性由人工审片确认。" };
}

export function recommendModels(catalog = [], input = {}, insights = []) {
  const kind = input.kind === "video" ? "video" : "image";
  const mode = text(input.mode || "text", 40);
  const references = Math.max(0, Number(input.references) || 0);
  const duration = Math.max(0, Number(input.duration) || 0);
  const ratio = text(input.ratio, 40);
  const quality = text(input.quality, 40).toLowerCase();
  const insightMap = new Map((Array.isArray(insights) ? insights : []).map((item) => [item.modelKey, item]));
  return catalog.filter((model) => model.kind === kind).map((model) => {
    const blockers = [];
    if (references > Number(model.maxReferences ?? (model.modes?.includes("reference") || model.modes?.includes("image") ? 99 : 0))) blockers.push(`参考图超过上限`);
    if (references && !(model.modes || []).some((item) => ["reference", "image"].includes(item))) blockers.push("不支持参考输入");
    if (!references && mode === "text" && !(model.modes || []).includes("text")) blockers.push("不支持文生模式");
    if (ratio && !(model.ratios || []).includes(ratio)) blockers.push(`不支持 ${ratio}`);
    if (quality && !(model.qualities || []).map((item) => String(item).toLowerCase()).includes(quality)) blockers.push(`不支持 ${quality}`);
    if (duration && model.duration?.values && !model.duration.values.includes(duration)) blockers.push(`不支持 ${duration}s`);
    if (duration && model.duration?.min && duration < model.duration.min) blockers.push(`最短 ${model.duration.min}s`);
    if (duration && model.duration?.max && duration > model.duration.max) blockers.push(`最长 ${model.duration.max}s`);
    const insight = insightMap.get(model.key) || {};
    let score = blockers.length ? -1000 : 50;
    score += Math.min(20, Number(insight.reviews) || 0);
    score += Math.min(20, Number(insight.wins) || 0) * 2;
    if (model.billing === "unlimited") score += 8;
    if (model.execution === "cli") score += 4;
    return { key: model.key, label: model.label, provider: model.provider, kind: model.kind, execution: model.execution || "cli", billing: model.billing || "platform-rule", eligible: blockers.length === 0, blockers, score, evidence: { reviews: Number(insight.reviews) || 0, wins: Number(insight.wins) || 0, averageScore: Number(insight.averageScore) || 0 }, reasons: blockers.length ? blockers : [references ? `支持 ${references} 个参考输入` : "支持文生", ratio ? `支持 ${ratio}` : "画幅可选", model.benefit || "以平台回执记录成本"] };
  }).sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.score - a.score || a.key.localeCompare(b.key)).slice(0, Math.max(1, Math.min(20, Number(input.limit) || 8)));
}
