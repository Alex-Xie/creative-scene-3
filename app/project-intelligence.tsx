"use client";

import { useCallback, useEffect, useState } from "react";

type Memory = { version: number; creativeGoal: string; audience: string; format: string; mustKeep: string[]; avoid: string[]; globalConstraints: string[]; updatedAt: string };
type RunStep = { phase: string; status: string; summary: string };
type AgentRun = { id: string; status: string; phase: string; modelKey: string; prompt: string; steps: RunStep[]; updatedAt: string };
type Continuity = { status: string; issueCount: number; shotCount: number; disclaimer: string; issues: { id: string; severity: string; message: string }[] };
type Route = { key: string; label: string; provider: string; eligible: boolean; blockers: string[]; reasons: string[]; evidence: { reviews: number; wins: number; averageScore: number } };

const phaseLabels: Record<string, string> = { read: "读取", analyze: "分析", propose: "提案", execute: "执行", verify: "验证", done: "完成" };
const listText = (value: string) => value.split(/\n|，|,/).map((item) => item.trim()).filter(Boolean);

function coreBase() {
  if (typeof window === "undefined") return "http://127.0.0.1:4319";
  return `${window.location.protocol}//${window.location.hostname}:4319`;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(coreBase() + path, init);
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "智能生产层请求失败");
  return payload;
}

export function ProjectIntelligence({ projectId, contextCount, refreshToken }: { projectId: string; contextCount: number; refreshToken: number }) {
  const [memory, setMemory] = useState<Memory | null>(null);
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const [continuity, setContinuity] = useState<Continuity | null>(null);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [draft, setDraft] = useState({ creativeGoal: "", mustKeep: "", avoid: "", globalConstraints: "" });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    try {
      const [intel, routeResult] = await Promise.all([
        request<{ memory: Memory; runs: AgentRun[]; continuity: Continuity }>(`/api/v2/projects/${encodeURIComponent(projectId)}/intelligence`),
        request<{ routes: Route[] }>(`/api/v2/projects/${encodeURIComponent(projectId)}/model-routes?kind=image&mode=${contextCount ? "reference" : "text"}&references=${contextCount}`),
      ]);
      setMemory(intel.memory);
      setRuns(intel.runs || []);
      setContinuity(intel.continuity);
      setRoutes((routeResult.routes || []).filter((route) => route.eligible).slice(0, 3));
      setDraft({ creativeGoal: intel.memory?.creativeGoal || "", mustKeep: (intel.memory?.mustKeep || []).join("\n"), avoid: (intel.memory?.avoid || []).join("\n"), globalConstraints: (intel.memory?.globalConstraints || []).join("\n") });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }, [contextCount, projectId]);

  useEffect(() => { const timer = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(timer); }, [load, refreshToken]);

  async function saveMemory() {
    setBusy(true);
    setMessage("");
    try {
      const result = await request<{ memory: Memory }>(`/api/v2/projects/${encodeURIComponent(projectId)}/memory`, { method: "PATCH", headers: { "Content-Type": "application/json", "X-Creative-OS": "2" }, body: JSON.stringify({ creativeGoal: draft.creativeGoal, mustKeep: listText(draft.mustKeep), avoid: listText(draft.avoid), globalConstraints: listText(draft.globalConstraints) }) });
      setMemory(result.memory);
      setMessage(`项目记忆 v${result.memory.version} 已保存`);
      setOpen(false);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  const lastRun = runs[0] || null;
  return (
    <section className="project-intelligence" data-open={open}>
      <header>
        <div><small>PROJECT INTELLIGENCE · V{memory?.version || 1}</small><strong>项目记忆与执行证据</strong></div>
        <button onClick={() => setOpen((value) => !value)}>{open ? "收起" : "检查"}</button>
      </header>
      <div className="intelligence-pulse">
        <span data-state={continuity?.status || "clear"}><b>{continuity?.issueCount || 0}</b> 连续性提示</span>
        <span><b>{runs.length}</b> Agent Run</span>
        <span><b>{routes.length}</b> 可用路由</span>
      </div>
      {lastRun ? <div className="agent-run-mini"><header><strong>{lastRun.prompt || "最近 Agent Run"}</strong><span data-status={lastRun.status}>{lastRun.status === "needs-approval" ? "等待决定" : lastRun.status}</span></header><div>{lastRun.steps.map((step) => <i key={step.phase} data-status={step.status} title={step.summary}>{phaseLabels[step.phase] || step.phase}</i>)}</div></div> : null}
      {open ? <div className="intelligence-details">
        <label><span>创作目标</span><textarea value={draft.creativeGoal} onChange={(event) => setDraft((value) => ({ ...value, creativeGoal: event.target.value }))} placeholder="这个项目最终要让观众看到、感到或理解什么" /></label>
        <div className="intelligence-memory-grid"><label><span>必须保持 · 每行一条</span><textarea value={draft.mustKeep} onChange={(event) => setDraft((value) => ({ ...value, mustKeep: event.target.value }))} /></label><label><span>明确避免 · 每行一条</span><textarea value={draft.avoid} onChange={(event) => setDraft((value) => ({ ...value, avoid: event.target.value }))} /></label></div>
        <label><span>全局约束 · 每行一条</span><textarea value={draft.globalConstraints} onChange={(event) => setDraft((value) => ({ ...value, globalConstraints: event.target.value }))} /></label>
        <button className="intelligence-save" disabled={busy} onClick={() => void saveMemory()}>{busy ? "保存中…" : "保存为新记忆版本"}</button>
        {continuity?.issues?.length ? <section className="continuity-evidence"><strong>连续性证据</strong>{continuity.issues.slice(0, 4).map((issue) => <p key={issue.id} data-severity={issue.severity}>{issue.message}<small>需人工确认</small></p>)}<em>{continuity.disclaimer}</em></section> : <p className="intelligence-clear">当前规则范围内未发现连续性冲突</p>}
        {routes.length ? <section className="model-route-evidence"><strong>按当前引用数推荐</strong>{routes.map((route, index) => <p key={route.key}><b>{index + 1}</b><span>{route.label}<small>{route.provider} · {route.reasons.slice(0, 2).join(" · ")}</small></span><em>{route.evidence.wins}/{route.evidence.reviews} 胜/评</em></p>)}</section> : null}
      </div> : null}
      {message ? <p className="intelligence-message">{message}</p> : null}
    </section>
  );
}
