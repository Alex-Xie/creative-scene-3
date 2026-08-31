"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type Candidate = { id: string; nodeId: string; title: string; relativePath: string; mediaKind: string; status: string };
type StoryboardAsset = { id: string; logicalId: string; name: string; relativePath: string; mediaKind: string; reviewStatus: string; nodeId: string; locked: boolean };
type InputReference = { assetId: string; logicalId: string; role: string; label: string; order: number; asset: StoryboardAsset };
type StoryboardShot = {
  id: string; order: number; title: string; purpose: string; prompt: string; negativePrompt?: string;
  model: string; quality: string; duration: number; status: string; requiredAssets: string[];
  inputReferences: InputReference[]; notes?: string;
  selectedTakeId?: string | null; candidates: Candidate[];
};
type ModelOption = {
  key: string; label: string; kind: string; provider: string; execution?: string; billing?: string;
  qualities?: string[]; ratios?: string[]; duration?: { min?: number; max?: number; values?: number[] };
};
type StoryboardView = { id: string; name: string; query: string; shotStatus: string; resultStatus: string };
type MatrixCell = {
  id: string; shotId: string; shotTitle: string; modelKey: string; modelLabel: string; aspectRatio: string;
  quality: string; duration: number; variantIndex: number; billing: string; estimatedRule: string;
  requiresIndividualConfirmation: boolean; errors: string[]; warnings: string[]; status: string; taskId?: string | null; error?: string;
};
type TaskMatrix = {
  id: string; title: string; status: string;
  summary: { totalTasks: number; ready: number; invalid: number; membership: number; unlimited: number; verifiedZero: number; unknownCost: number };
  cells: MatrixCell[];
};
type ExperimentRecipe = { id: string; title: string; hypothesis: string; singleVariable: string; shotIds: string[]; modelKeys: string[]; ratios: string[]; parameters: Record<string, unknown>; status: string; verdict?: string };
type StoryboardPayload = {
  project: { id: string; title: string; aspectRatio: string };
  assets: StoryboardAsset[];
  references: Array<{ assetId: string; role: string; label: string; asset: StoryboardAsset }>;
  shots: StoryboardShot[];
  views: StoryboardView[];
  matrices: TaskMatrix[];
  recipes: ExperimentRecipe[];
};

const resultLabels: Record<string, string> = {
  main: "主版本",
  selected: "主版本",
  "needs-review": "待审",
  backup: "备选",
  changes: "待修改",
  rejected: "淘汰",
  ready: "待审",
  approved: "已通过",
};
const roleLabels: Record<string, string> = {
  character: "角色",
  style: "风格",
  location: "场景",
  product: "产品",
  prop: "道具",
};

function coreBase() {
  if (typeof window === "undefined") return "http://localhost:4319";
  const url = new URL(window.location.href);
  url.port = "4319";
  url.pathname = "";
  url.search = "";
  url.hash = "";
  return url.origin;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(coreBase() + path, init);
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || "请求失败");
  return value;
}

function fileUrl(projectId: string, relativePath: string) {
  return coreBase() + "/files/" + encodeURIComponent(projectId) + "/" + relativePath.split("/").map(encodeURIComponent).join("/");
}

function writeInit(method: "POST" | "PATCH" | "DELETE", body?: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

export function StoryboardWorkspace({
  projectId,
  onBack,
  onCanvas,
}: {
  projectId: string;
  onBack: () => void;
  onCanvas: () => void;
}) {
  const [data, setData] = useState<StoryboardPayload | null>(null);
  const [drafts, setDrafts] = useState<Record<string, StoryboardShot>>({});
  const [expanded, setExpanded] = useState("");
  const [dirtyShotIds, setDirtyShotIds] = useState<string[]>([]);
  const dirtyShotIdsRef = useRef(new Set<string>());
  const saveShotRef = useRef<(id: string) => Promise<void>>(async () => undefined);
  const [lastSavedAt, setLastSavedAt] = useState("");
  const [referenceOpen, setReferenceOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [shotFilter, setShotFilter] = useState("all");
  const [resultFilter, setResultFilter] = useState("all");
  const [selectedView, setSelectedView] = useState("");
  const [viewName, setViewName] = useState("");
  const [selectedShotIds, setSelectedShotIds] = useState<string[]>([]);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [matrixOpen, setMatrixOpen] = useState(false);
  const [selectedModelKeys, setSelectedModelKeys] = useState<string[]>([]);
  const [selectedRatios, setSelectedRatios] = useState<string[]>([]);
  const [matrixQuality, setMatrixQuality] = useState("");
  const [matrixDuration, setMatrixDuration] = useState(5);
  const [matrixQuantity, setMatrixQuantity] = useState(1);
  const [viewMode, setViewMode] = useState<"table" | "cards">("table");
  const [recipeTitle, setRecipeTitle] = useState("");
  const [recipeHypothesis, setRecipeHypothesis] = useState("");
  const [recipeVariable, setRecipeVariable] = useState("");
  const [safetyOpen, setSafetyOpen] = useState(false);
  const [safetyData, setSafetyData] = useState<{ snapshots: Array<{ id: string; reason?: string; createdAt?: string; valid: boolean }>; integrity: { ok: boolean; project: { missingFiles: string[]; referencedFileCount: number }; graph: { objectCount: number; relationCount: number; missingPositions: number } } } | null>(null);
  const [assetId, setAssetId] = useState("");
  const [role, setRole] = useState("style");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const applyPayload = useCallback((payload: StoryboardPayload) => {
    setData(payload);
    setDrafts((current) => Object.fromEntries(payload.shots.map((shot) => [
      shot.id,
      dirtyShotIdsRef.current.has(shot.id) && current[shot.id]
        ? current[shot.id]
        : { ...shot, requiredAssets: [...(shot.requiredAssets || [])], inputReferences: [...(shot.inputReferences || [])] },
    ])));
  }, []);

  const markShotDirty = useCallback((shotId: string, patch: Partial<StoryboardShot>) => {
    dirtyShotIdsRef.current.add(shotId);
    setDirtyShotIds([...dirtyShotIdsRef.current]);
    setDrafts((current) => ({ ...current, [shotId]: { ...current[shotId], ...patch } }));
  }, []);

  const markShotClean = useCallback((shotId: string) => {
    dirtyShotIdsRef.current.delete(shotId);
    setDirtyShotIds([...dirtyShotIdsRef.current]);
    setLastSavedAt(new Date().toISOString());
  }, []);

  const load = useCallback(async () => {
    try {
      const [result, catalog] = await Promise.all([
        request<{ storyboard: StoryboardPayload }>(`/api/v2/projects/${encodeURIComponent(projectId)}/storyboard`),
        request<{ models: ModelOption[] }>("/api/models"),
      ]);
      applyPayload(result.storyboard);
      const videoModels = (catalog.models || []).filter((model) => model.kind === "video");
      setModels(videoModels);
      setSelectedModelKeys((current) => current.length ? current : videoModels.slice(0, 1).map((model) => model.key));
      setSelectedRatios((current) => current.length ? current : [result.storyboard.project.aspectRatio || "16:9"]);
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [applyPayload, projectId]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyShotIdsRef.current.size) return;
      event.preventDefault();
      event.returnValue = "";
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s" && expanded) {
        event.preventDefault();
        void saveShotRef.current(expanded);
      }
      if (event.key === "Escape" && referenceOpen) setReferenceOpen(false);
    };
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("keydown", onKeyDown);
    return () => { window.removeEventListener("beforeunload", beforeUnload); window.removeEventListener("keydown", onKeyDown); };
  }, [expanded, referenceOpen]);

  const filteredShots = useMemo(() => (data?.shots || []).filter((shot) => {
    const draft = drafts[shot.id] || shot;
    const matchesQuery = !query || (draft.id + draft.title + draft.purpose + draft.prompt).toLowerCase().includes(query.toLowerCase());
    const matchesShot = shotFilter === "all" || draft.status === shotFilter;
    const matchesResult = resultFilter === "all" || shot.candidates.some((candidate) => {
      const normalized = ["", "ready", "candidate", "pending"].includes(candidate.status) ? "needs-review" : candidate.status;
      return normalized === resultFilter;
    });
    return matchesQuery && matchesShot && matchesResult;
  }), [data, drafts, query, resultFilter, shotFilter]);

  const latestMatrix = data?.matrices?.[0] || null;
  const selectedModels = models.filter((model) => selectedModelKeys.includes(model.key));
  const compatibleQualities = [...new Set(selectedModels.flatMap((model) => model.qualities || []))];
  const compatibleRatios = [...new Set(selectedModels.flatMap((model) => model.ratios || []))];
  const previewCount = selectedShotIds.length * selectedModelKeys.length * selectedRatios.length * matrixQuantity;

  function applyView(viewId: string) {
    setSelectedView(viewId);
    const view = data?.views?.find((item) => item.id === viewId);
    if (!view) return;
    setQuery(view.query || "");
    setShotFilter(view.shotStatus || "all");
    setResultFilter(view.resultStatus || "all");
  }

  function toggleShot(id: string) {
    setSelectedShotIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  }

  function toggleModel(key: string) {
    setSelectedModelKeys((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key]);
  }

  function toggleRatio(value: string) {
    setSelectedRatios((current) => current.includes(value) ? current.filter((item) => item !== value) : [...current, value]);
  }

  async function mutate(path: string, init: RequestInit, message: string, cleanShotId = "") {
    setBusy(path);
    setError("");
    try {
      const result = await request<{ storyboard?: StoryboardPayload }>(path, init);
      if (cleanShotId) markShotClean(cleanShotId);
      if (result.storyboard) applyPayload(result.storyboard);
      else await load();
      setNotice(message);
      return result;
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy("");
    }
  }

  async function saveShot(id: string) {
    const draft = drafts[id];
    if (!draft) return;
    await mutate(
      `/api/v2/projects/${encodeURIComponent(projectId)}/storyboard/shots/${encodeURIComponent(id)}`,
      writeInit("PATCH", {
        title: draft.title,
        purpose: draft.purpose,
        prompt: draft.prompt,
        negativePrompt: draft.negativePrompt || "",
        model: draft.model,
        quality: draft.quality,
        duration: draft.duration,
        status: draft.status,
        requiredAssets: draft.requiredAssets,
        inputReferences: draft.inputReferences,
        notes: draft.notes || "",
      }),
      `${id} 已保存`,
      id,
    );
  }

  useEffect(() => {
    saveShotRef.current = saveShot;
  });

  function discardShot(id: string) {
    const source = data?.shots.find((shot) => shot.id === id);
    if (!source) return;
    setDrafts((current) => ({ ...current, [id]: { ...source, requiredAssets: [...(source.requiredAssets || [])], inputReferences: [...(source.inputReferences || [])] } }));
    dirtyShotIdsRef.current.delete(id);
    setDirtyShotIds([...dirtyShotIdsRef.current]);
    setNotice(`${id} 的未保存修改已放弃`);
  }

  function leaveStoryboard(next: () => void) {
    if (dirtyShotIdsRef.current.size && !window.confirm(`仍有 ${dirtyShotIdsRef.current.size} 个分镜未保存，确定离开吗？`)) return;
    next();
  }

  async function moveShot(id: string, direction: -1 | 1) {
    if (!data) return;
    const ids = data.shots.map((shot) => shot.id);
    const from = ids.indexOf(id);
    const to = from + direction;
    if (from < 0 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    await mutate(
      `/api/v2/projects/${encodeURIComponent(projectId)}/storyboard/shots/reorder`,
      writeInit("POST", { ids }),
      "分镜顺序已更新",
    );
  }

  async function labelCandidate(candidate: Candidate, label: string) {
    if (!candidate.nodeId) return;
    await mutate(
      `/api/v2/projects/${encodeURIComponent(projectId)}/graph/nodes/${encodeURIComponent(candidate.nodeId)}/label`,
      writeInit("POST", { label }),
      `已标记为${resultLabels[label]}`,
    );
  }

  async function selectMain(candidate: Candidate) {
    if (!candidate.nodeId) return;
    await mutate(
      `/api/v2/projects/${encodeURIComponent(projectId)}/graph/nodes/${encodeURIComponent(candidate.nodeId)}/main`,
      writeInit("POST", {}),
      "主版本已更新",
    );
  }

  async function saveCurrentView() {
    if (!viewName.trim()) {
      setError("先给当前筛选命名");
      return;
    }
    await mutate(
      `/api/v2/projects/${encodeURIComponent(projectId)}/storyboard/views`,
      writeInit("POST", { name: viewName, query, shotStatus: shotFilter, resultStatus: resultFilter }),
      "筛选视图已保存到项目正本",
    );
    setViewName("");
  }

  async function preflightMatrix() {
    if (!selectedShotIds.length || !selectedModelKeys.length || !selectedRatios.length) {
      setError("请至少选择一个分镜、模型和画幅");
      return;
    }
    await mutate(
      `/api/v2/projects/${encodeURIComponent(projectId)}/task-matrices`,
      writeInit("POST", {
        title: "分镜批量生成",
        shotIds: selectedShotIds,
        modelKeys: selectedModelKeys,
        ratios: selectedRatios,
        quantity: matrixQuantity,
        quality: matrixQuality || undefined,
        duration: matrixDuration,
      }),
      "预检完成：尚未建立或提交任何平台任务",
    );
  }

  async function confirmMatrix(matrix: TaskMatrix) {
    await mutate(
      `/api/v2/projects/${encodeURIComponent(projectId)}/task-matrices/${encodeURIComponent(matrix.id)}/confirm`,
      writeInit("POST", { confirmed: true }),
      "任务矩阵已确认；网页会员项仍等待逐项本人确认",
    );
  }

  async function addDroppedReference(shotId: string, raw: string) {
    const pin = JSON.parse(raw || "{}") as { assetId?: string; role?: string; label?: string };
    const asset = data?.assets.find((item) => item.id === pin.assetId);
    const draft = drafts[shotId];
    if (!asset || !draft) throw new Error("拖入的参考素材不存在");
    const next = [...(draft.inputReferences || []).filter((item) => item.assetId !== asset.id), { assetId: asset.id, logicalId: asset.logicalId, role: pin.role || "style", label: pin.label || asset.name, order: 0, asset }].map((item, index) => ({ ...item, order: index + 1 }));
    setDrafts((current) => ({ ...current, [shotId]: { ...draft, inputReferences: next, requiredAssets: next.map((item) => item.logicalId) } }));
    await mutate(`/api/v2/projects/${encodeURIComponent(projectId)}/storyboard/shots/${encodeURIComponent(shotId)}`, writeInit("PATCH", { inputReferences: next }), `${shotId} 已加入参考素材`);
  }

  function moveInputReference(shotId: string, assetIdValue: string, direction: -1 | 1) {
    const draft = drafts[shotId];
    if (!draft) return;
    const next = [...(draft.inputReferences || [])];
    const from = next.findIndex((item) => item.assetId === assetIdValue);
    const to = from + direction;
    if (from < 0 || to < 0 || to >= next.length) return;
    [next[from], next[to]] = [next[to], next[from]];
    markShotDirty(shotId, { inputReferences: next.map((item, index) => ({ ...item, order: index + 1 })), requiredAssets: next.map((item) => item.logicalId) });
  }

  async function saveRecipe() {
    if (!recipeTitle.trim() || !recipeHypothesis.trim() || !recipeVariable.trim()) { setError("实验配方需要名称、假设和唯一变量"); return; }
    await mutate(`/api/v2/projects/${encodeURIComponent(projectId)}/experiment-recipes`, writeInit("POST", { title: recipeTitle, hypothesis: recipeHypothesis, singleVariable: recipeVariable, shotIds: selectedShotIds, modelKeys: selectedModelKeys, ratios: selectedRatios, parameters: { quality: matrixQuality || null, duration: matrixDuration, quantity: matrixQuantity }, status: "draft" }), "实验配方已保存到项目正本");
    setRecipeTitle(""); setRecipeHypothesis(""); setRecipeVariable("");
  }

  function applyRecipe(recipe: ExperimentRecipe) {
    setSelectedShotIds(recipe.shotIds || []); setSelectedModelKeys(recipe.modelKeys || []); setSelectedRatios(recipe.ratios || []);
    setMatrixQuality(String(recipe.parameters?.quality || "")); setMatrixDuration(Number(recipe.parameters?.duration) || 5); setMatrixQuantity(Number(recipe.parameters?.quantity) || 1);
    setNotice(`已载入配方：${recipe.title}`);
  }

  async function loadSafety() {
    const result = await request<typeof safetyData>(`/api/v2/projects/${encodeURIComponent(projectId)}/snapshots`);
    setSafetyData(result); setSafetyOpen(true);
  }

  async function createSnapshot() {
    await request(`/api/v2/projects/${encodeURIComponent(projectId)}/snapshots`, writeInit("POST", { reason: "manual-ui" }));
    await loadSafety(); setNotice("项目快照已创建并校验");
  }

  async function restoreSnapshot(snapshotId: string) {
    const typed = window.prompt(`恢复会覆盖当前项目状态；系统会先自动创建回滚点。请输入完整快照 ID：\n${snapshotId}`) || "";
    if (typed !== snapshotId) { setError("快照 ID 未完整匹配，已取消恢复"); return; }
    await request(`/api/v2/projects/${encodeURIComponent(projectId)}/snapshots/${encodeURIComponent(snapshotId)}/restore`, writeInit("POST", { confirmed: true, snapshotId }));
    await load(); await loadSafety(); setNotice("快照已恢复；恢复前回滚点已保留");
  }

  return (
    <main className="storyboard-shell">
      <header className="storyboard-topbar">
        <button className="canvas-logo" onClick={() => leaveStoryboard(onBack)} aria-label="返回工作空间">创</button>
        <button className="project-title" onClick={() => leaveStoryboard(onBack)}>
          <strong>{data?.project.title || "加载中"}</strong><span>⌄</span>
        </button>
        <nav className="workspace-switch" aria-label="工作区切换">
          <button onClick={() => leaveStoryboard(onCanvas)}>画布</button>
          <button className="active">分镜表</button>
        </nav>
        <span className="storyboard-save-state" data-state={error ? "error" : busy ? "saving" : dirtyShotIds.length ? "dirty" : "saved"}>{error ? "保存失败" : busy ? "正在保存…" : dirtyShotIds.length ? `${dirtyShotIds.length} 个分镜未保存` : lastSavedAt ? `已保存 ${new Date(lastSavedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}` : "项目正本已同步"}</span>
        <div className="topbar-spacer" />
        <button className="reference-tray-toggle" onClick={() => setReferenceOpen((current) => !current)}>参考 · {data?.references.length || 0}</button>
        <button onClick={() => void loadSafety()}>数据安全</button>
        <button
          className="storyboard-primary"
          disabled={Boolean(busy)}
          onClick={() => void mutate(
            `/api/v2/projects/${encodeURIComponent(projectId)}/storyboard/shots`,
            writeInit("POST", { title: "新分镜", duration: 5 }),
            "已新增分镜",
          )}
        >
          ＋ 新增分镜
        </button>
      </header>

      <section className="storyboard-toolbar">
        <div><strong>分镜生产表</strong><span>{data?.shots.length || 0} 个镜头 · 画幅 {data?.project.aspectRatio || "—"}</span></div>
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索镜头、职责或 Prompt" />
        <select value={shotFilter} onChange={(event) => setShotFilter(event.target.value)} aria-label="按镜头状态筛选">
          <option value="all">全部镜头状态</option>
          <option value="draft">草稿</option><option value="ready">可生成</option>
          <option value="generating">生成中</option><option value="review">审片中</option><option value="complete">已完成</option>
        </select>
        <select value={resultFilter} onChange={(event) => setResultFilter(event.target.value)} aria-label="按结果状态筛选">
          <option value="all">全部结果状态</option>
          <option value="needs-review">待审</option><option value="main">主版本</option>
          <option value="backup">备选</option><option value="changes">待修改</option><option value="rejected">淘汰</option>
        </select>
        <div className="storyboard-view-tools">
          <select value={selectedView} onChange={(event) => applyView(event.target.value)} aria-label="已保存的筛选视图">
            <option value="">已保存视图</option>
            {(data?.views || []).map((view) => <option key={view.id} value={view.id}>{view.name}</option>)}
          </select>
          <input value={viewName} onChange={(event) => setViewName(event.target.value)} placeholder="视图名称" />
          <button disabled={!viewName.trim() || Boolean(busy)} onClick={() => void saveCurrentView()}>保存视图</button>
          {selectedView ? <button
            aria-label="删除当前筛选视图"
            onClick={() => void mutate(
              `/api/v2/projects/${encodeURIComponent(projectId)}/storyboard/views/${encodeURIComponent(selectedView)}`,
              writeInit("DELETE"),
              "筛选视图已删除",
            ).then(() => setSelectedView(""))}
          >删除</button> : null}
        </div>
        <div className="storyboard-mode-switch" aria-label="分镜视图切换"><button data-active={viewMode === "table"} onClick={() => setViewMode("table")}>表格</button><button data-active={viewMode === "cards"} onClick={() => setViewMode("cards")}>卡片</button></div>
        <button className="storyboard-batch-button" onClick={() => setMatrixOpen(true)}>
          批量生成 · {selectedShotIds.length}
        </button>
      </section>

      <div className="storyboard-layout">
        <section className="storyboard-table" data-view={viewMode}>
          <header className="storyboard-columns">
            <span className="storyboard-select-all"><input
              type="checkbox"
              aria-label="选择当前筛选的全部分镜"
              checked={Boolean(filteredShots.length) && filteredShots.every((shot) => selectedShotIds.includes(shot.id))}
              onChange={(event) => setSelectedShotIds((current) => event.target.checked
                ? [...new Set([...current, ...filteredShots.map((shot) => shot.id)])]
                : current.filter((id) => !filteredShots.some((shot) => shot.id === id)))}
            />顺序</span><span>镜头与职责</span><span>生成规格</span><span>固定参考</span><span>候选结果</span><span>状态</span>
          </header>
          {filteredShots.map((shot) => {
            const draft = drafts[shot.id] || shot;
            const isOpen = expanded === shot.id;
            return (
              <article className="storyboard-row" key={shot.id} data-open={isOpen} data-dirty={dirtyShotIds.includes(shot.id)} onDragOver={(event) => { if (event.dataTransfer.types.includes("application/x-creative-reference")) event.preventDefault(); }} onDrop={(event) => { const raw = event.dataTransfer.getData("application/x-creative-reference"); if (raw) { event.preventDefault(); void addDroppedReference(shot.id, raw).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause))); } }}>
                <div className="storyboard-order">
                  <input type="checkbox" checked={selectedShotIds.includes(shot.id)} onChange={() => toggleShot(shot.id)} aria-label={`选择 ${shot.id}`} />
                  <strong>{String(shot.order).padStart(2, "0")}</strong>
                  <span><button onClick={() => void moveShot(shot.id, -1)} aria-label={`上移 ${shot.id}`}>↑</button><button onClick={() => void moveShot(shot.id, 1)} aria-label={`下移 ${shot.id}`}>↓</button></span>
                </div>
                <button className="storyboard-title" onClick={() => setExpanded(isOpen ? "" : shot.id)}>
                  <span><b>{shot.id}</b><strong>{draft.title}</strong></span>
                  <small>{draft.purpose || "尚未填写镜头职责"}</small>
                </button>
                <div className="storyboard-spec">
                  <strong>{draft.model?.split(":").at(-1) || "未指定"}</strong>
                  <span>{data?.project.aspectRatio} · {draft.quality} · {draft.duration}s</span>
                </div>
                <div className="storyboard-required">
                  {(draft.inputReferences || []).slice(0, 3).map((reference) => <span key={reference.assetId}>{reference.order}. {reference.label || reference.logicalId}</span>)}
                  {!draft.requiredAssets?.length ? <small>未引用</small> : null}
                </div>
                <div className="storyboard-candidates">
                  {shot.candidates.slice(0, 4).map((candidate, candidateIndex) => (
                    <button key={candidate.nodeId || candidate.relativePath || candidate.id + ":" + candidateIndex} title={candidate.title} data-status={candidate.status}>
                      {candidate.relativePath && candidate.mediaKind === "image" ? <img src={fileUrl(projectId, candidate.relativePath)} alt="" /> : candidate.relativePath ? <video src={fileUrl(projectId, candidate.relativePath)} muted /> : <span>□</span>}
                      <i>{resultLabels[candidate.status] || resultLabels["needs-review"]}</i>
                    </button>
                  ))}
                  {!shot.candidates.length ? <small>尚无结果</small> : null}
                </div>
                <div className="storyboard-status"><i data-status={draft.status} /><span>{dirtyShotIds.includes(shot.id) ? "未保存" : draft.status === "ready" ? "可生成" : draft.status === "generating" ? "生成中" : draft.status === "review" ? "审片中" : draft.status === "complete" ? "已完成" : "草稿"}</span><button onClick={() => setExpanded(isOpen ? "" : shot.id)}>{isOpen ? "关闭检查器" : "检查器"}</button></div>

                {isOpen ? (
                  <section className="storyboard-editor" role="dialog" aria-label={`${shot.id} 分镜检查器`}>
                    <header className="storyboard-inspector-header"><div><small>SHOT INSPECTOR</small><strong>{shot.id} · {draft.title}</strong><span>{dirtyShotIds.includes(shot.id) ? "有未保存修改" : "与项目正本一致"}</span></div><button onClick={() => setExpanded("")} aria-label="关闭分镜检查器">×</button></header>
                    <label>镜头标题<input value={draft.title} onChange={(event) => markShotDirty(shot.id, { title: event.target.value })} /></label>
                    <label>镜头职责<input value={draft.purpose} onChange={(event) => markShotDirty(shot.id, { purpose: event.target.value })} /></label>
                    <label className="wide">Prompt<textarea value={draft.prompt} onChange={(event) => markShotDirty(shot.id, { prompt: event.target.value })} /></label>
                    <label className="wide">负向 Prompt<textarea value={draft.negativePrompt || ""} onChange={(event) => markShotDirty(shot.id, { negativePrompt: event.target.value })} /></label>
                    <label>模型<input value={draft.model} onChange={(event) => markShotDirty(shot.id, { model: event.target.value })} /></label>
                    <label>清晰度<select value={draft.quality} onChange={(event) => markShotDirty(shot.id, { quality: event.target.value })}><option value="720p">720p</option><option value="1080p">1080p</option><option value="2k">2K</option><option value="4k">4K</option></select></label>
                    <label>时长<input type="number" min="1" max="180" value={draft.duration} onChange={(event) => markShotDirty(shot.id, { duration: Number(event.target.value) })} /></label>
                    <label>镜头状态<select value={draft.status} onChange={(event) => markShotDirty(shot.id, { status: event.target.value })}><option value="draft">草稿</option><option value="ready">可生成</option><option value="generating">生成中</option><option value="review">审片中</option><option value="complete">已完成</option></select></label>
                    <label className="wide">镜头备注<textarea value={draft.notes || ""} onChange={(event) => markShotDirty(shot.id, { notes: event.target.value })} placeholder="记录审片结论、连续性提醒或下轮修改点" /></label>
                    <fieldset className="storyboard-reference-checks">
                      <legend>引用项目固定素材</legend>
                      {(data?.references || []).map((pin) => {
                        const logicalId = pin.asset.logicalId;
                        const checked = draft.inputReferences?.some((reference) => reference.assetId === pin.assetId);
                        return <label key={pin.assetId}><input type="checkbox" checked={checked} onChange={() => { const next = checked ? draft.inputReferences.filter((reference) => reference.assetId !== pin.assetId) : [...(draft.inputReferences || []), { assetId: pin.assetId, logicalId, role: pin.role, label: pin.label, order: 0, asset: pin.asset }]; markShotDirty(shot.id, { inputReferences: next.map((reference, index) => ({ ...reference, order: index + 1 })), requiredAssets: next.map((reference) => reference.logicalId) }); }} />{roleLabels[pin.role]} · {pin.label}</label>;
                      })}
                      {!data?.references.length ? <small>先在右侧固定项目参考素材</small> : null}
                    </fieldset>
                    <section className="storyboard-input-order"><strong>输入顺序</strong><small>顺序会原样进入任务矩阵；也可从右侧托盘直接拖到本行。</small>{(draft.inputReferences || []).map((reference, index) => <div key={reference.assetId}><b>{index + 1}</b><span>{roleLabels[reference.role] || reference.role} · {reference.label}</span><button onClick={() => moveInputReference(shot.id, reference.assetId, -1)} aria-label={`上移输入 ${reference.label}`}>↑</button><button onClick={() => moveInputReference(shot.id, reference.assetId, 1)} aria-label={`下移输入 ${reference.label}`}>↓</button><button onClick={() => { const next = draft.inputReferences.filter((item) => item.assetId !== reference.assetId); markShotDirty(shot.id, { inputReferences: next.map((item, nextIndex) => ({ ...item, order: nextIndex + 1 })), requiredAssets: next.map((item) => item.logicalId) }); }}>移除</button></div>)}</section>
                    <section className="storyboard-result-actions">
                      <strong>候选结果管理</strong>
                      {shot.candidates.map((candidate, candidateIndex) => <div key={candidate.nodeId || candidate.relativePath || candidate.id + ":" + candidateIndex}><span>{candidate.title}</span><button onClick={() => void selectMain(candidate)}>主版本</button><button onClick={() => void labelCandidate(candidate, "backup")}>备选</button><button onClick={() => void labelCandidate(candidate, "needs-review")}>待审</button><button onClick={() => void labelCandidate(candidate, "changes")}>待修改</button><button onClick={() => void labelCandidate(candidate, "rejected")}>淘汰</button></div>)}
                      {!shot.candidates.length ? <small>生成结果回填后会自动出现在这里</small> : null}
                    </section>
                    <footer><span>⌘S 保存</span><button disabled={!dirtyShotIds.includes(shot.id) || Boolean(busy)} onClick={() => discardShot(shot.id)}>放弃修改</button><button className="storyboard-primary" disabled={!dirtyShotIds.includes(shot.id) || Boolean(busy)} onClick={() => void saveShot(shot.id)}>保存分镜</button></footer>
                  </section>
                ) : null}
              </article>
            );
          })}
          {!filteredShots.length ? <div className="storyboard-empty">当前筛选没有分镜</div> : null}
        </section>

        <aside className="reference-tray" data-open={referenceOpen}>
          <header><div><small>PROJECT REFERENCES</small><strong>项目参考托盘</strong></div><span>{data?.references.length || 0}</span></header>
          <button className="reference-tray-close" onClick={() => setReferenceOpen(false)} aria-label="关闭参考托盘">×</button>
          <p>固定角色、风格、场景或产品图。分镜只保存明确勾选的引用，不会让 Agent 暗中猜测。</p>
          <div className="reference-add">
            <select value={assetId} onChange={(event) => setAssetId(event.target.value)} aria-label="选择参考素材">
              <option value="">选择项目素材</option>
              {(data?.assets || []).filter((asset) => asset.mediaKind === "image" && !data?.references.some((pin) => pin.assetId === asset.id)).map((asset) => <option key={asset.id} value={asset.id}>{asset.name}</option>)}
            </select>
            <select value={role} onChange={(event) => setRole(event.target.value)} aria-label="选择参考角色">
              {Object.entries(roleLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <button disabled={!assetId || Boolean(busy)} onClick={() => void mutate(`/api/v2/projects/${encodeURIComponent(projectId)}/storyboard/references`, writeInit("POST", { assetId, role }), "参考素材已固定").then(() => setAssetId(""))}>固定参考</button>
          </div>
          <div className="reference-list">
            {(data?.references || []).map((pin) => <article key={pin.assetId} draggable onDragStart={(event) => { event.dataTransfer.effectAllowed = "copy"; event.dataTransfer.setData("application/x-creative-reference", JSON.stringify({ assetId: pin.assetId, role: pin.role, label: pin.label })); }} title="拖到分镜行即可加入引用">
              <div>{pin.asset.relativePath ? <img src={fileUrl(projectId, pin.asset.relativePath)} alt="" /> : null}</div>
              <section><span>{roleLabels[pin.role]}</span><strong>{pin.label}</strong><small>{pin.asset.logicalId}</small></section>
              <button aria-label={`移除 ${pin.label}`} onClick={() => void mutate(`/api/v2/projects/${encodeURIComponent(projectId)}/storyboard/references/${encodeURIComponent(pin.assetId)}`, writeInit("DELETE"), "参考素材已移除")}>×</button>
            </article>)}
            {!data?.references.length ? <div className="reference-empty">从项目图片中固定第一张参考素材</div> : null}
          </div>
        </aside>
      </div>

      {matrixOpen ? <section className="task-matrix-backdrop" role="dialog" aria-modal="true" aria-label="批量生成任务矩阵">
        <div className="task-matrix-panel">
          <header>
            <div><small>TASK MATRIX</small><strong>批量生成预检</strong><span>选择 → 预检 → 明确确认 → 分项执行</span></div>
            <button onClick={() => setMatrixOpen(false)} aria-label="关闭任务矩阵">×</button>
          </header>
          <div className="task-matrix-summary">
            <strong>{previewCount}</strong><span>个预计任务</span>
            <i>{selectedShotIds.length} 分镜 × {selectedModelKeys.length} 模型 × {selectedRatios.length} 画幅 × {matrixQuantity} 份</i>
            {previewCount > 96 ? <b>超过单批 96 个上限，请缩小组合</b> : null}
          </div>
          <section className="task-matrix-controls">
            <fieldset>
              <legend>1. 分镜</legend>
              <p>已选 {selectedShotIds.length} / {data?.shots.length || 0}。可回到表格继续勾选。</p>
              <div>{selectedShotIds.map((id) => <button key={id} onClick={() => toggleShot(id)}>{id} ×</button>)}</div>
            </fieldset>
            <fieldset>
              <legend>2. 视频模型</legend>
              <div className="task-model-grid">{models.map((model) => <label key={model.key} data-selected={selectedModelKeys.includes(model.key)}>
                <input type="checkbox" checked={selectedModelKeys.includes(model.key)} onChange={() => toggleModel(model.key)} />
                <strong>{model.label}</strong><small>{model.provider} · {model.execution || "CLI/API"}</small>
              </label>)}</div>
            </fieldset>
            <fieldset>
              <legend>3. 公共参数</legend>
              <div className="task-ratios">{compatibleRatios.map((ratioValue) => <button key={ratioValue} data-selected={selectedRatios.includes(ratioValue)} onClick={() => toggleRatio(ratioValue)}>{ratioValue}</button>)}</div>
              <label>清晰度<select value={matrixQuality} onChange={(event) => setMatrixQuality(event.target.value)}><option value="">按模型默认</option>{compatibleQualities.map((quality) => <option key={quality} value={quality}>{quality}</option>)}</select></label>
              <label>时长<input type="number" min="1" max="30" value={matrixDuration} onChange={(event) => setMatrixDuration(Number(event.target.value))} /></label>
              <label>每个组合数量<input type="number" min="1" max="4" value={matrixQuantity} onChange={(event) => setMatrixQuantity(Math.max(1, Math.min(4, Number(event.target.value))))} /></label>
            </fieldset>
          </section>
          <footer className="task-matrix-actions">
            <p>预检只写入项目草案，不创建平台任务、不扣积分。</p>
            <button className="storyboard-primary" disabled={Boolean(busy) || previewCount < 1 || previewCount > 96} onClick={() => void preflightMatrix()}>生成预检矩阵</button>
          </footer>

          {latestMatrix ? <section className="task-matrix-result">
            <header><strong>{latestMatrix.title}</strong><span data-status={latestMatrix.status}>{latestMatrix.status}</span></header>
            <div className="task-matrix-metrics">
              <span><b>{latestMatrix.summary.totalTasks}</b>总任务</span>
              <span><b>{latestMatrix.summary.ready}</b>可建立</span>
              <span><b>{latestMatrix.summary.invalid}</b>参数错误</span>
              <span><b>{latestMatrix.summary.membership}</b>会员逐项确认</span>
              <span><b>{latestMatrix.summary.unknownCost}</b>费用以平台为准</span>
            </div>
            <div className="task-matrix-table">
              {latestMatrix.cells.map((cell) => <article key={cell.id} data-status={cell.status}>
                <strong>{cell.shotId} · {cell.modelLabel}</strong>
                <span>{cell.aspectRatio} · {cell.quality} · {cell.duration}s · 第 {cell.variantIndex} 份</span>
                <small>{cell.billing} · {cell.estimatedRule}</small>
                {cell.errors.map((item) => <b key={item}>{item}</b>)}
                {cell.warnings.map((item) => <em key={item}>{item}</em>)}
                {cell.error ? <b>{cell.error}</b> : null}
              </article>)}
            </div>
            <footer>
              <button onClick={() => void mutate(
                `/api/v2/projects/${encodeURIComponent(projectId)}/task-matrices/${encodeURIComponent(latestMatrix.id)}/cancel`,
                writeInit("POST", {}),
                "任务矩阵已取消",
              )}>取消矩阵</button>
              <button
                className="storyboard-primary"
                disabled={Boolean(busy) || latestMatrix.summary.ready < 1 || !["ready", "partial"].includes(latestMatrix.status)}
                onClick={() => void confirmMatrix(latestMatrix)}
              >确认并建立 {latestMatrix.summary.ready} 个任务</button>
            </footer>
          </section> : null}
          <section className="experiment-recipes">
            <header><div><small>EXPERIMENT RECIPES</small><strong>可复用实验配方</strong></div><span>只保存经过明确假设与单变量约束的生成方法</span></header>
            <div className="recipe-editor"><input value={recipeTitle} onChange={(event) => setRecipeTitle(event.target.value)} placeholder="配方名称" /><textarea value={recipeHypothesis} onChange={(event) => setRecipeHypothesis(event.target.value)} placeholder="假设：为什么这组输入和模型值得测" /><input value={recipeVariable} onChange={(event) => setRecipeVariable(event.target.value)} placeholder="唯一变量，例如：模型" /><button disabled={Boolean(busy)} onClick={() => void saveRecipe()}>保存当前组合</button></div>
            <div className="recipe-list">{(data?.recipes || []).map((recipe) => <article key={recipe.id}><div><strong>{recipe.title}</strong><span>{recipe.status} · 变量：{recipe.singleVariable}</span><small>{recipe.hypothesis}</small></div><button onClick={() => applyRecipe(recipe)}>载入</button><button onClick={() => void mutate(`/api/v2/projects/${encodeURIComponent(projectId)}/experiment-recipes/${encodeURIComponent(recipe.id)}`, writeInit("DELETE"), "实验配方已删除")}>删除</button></article>)}</div>
          </section>
        </div>
      </section> : null}

      {safetyOpen && safetyData ? <section className="data-safety-backdrop" role="dialog" aria-modal="true" aria-label="项目数据安全"><div className="data-safety-panel"><header><div><small>DATA SAFETY</small><strong>项目快照与完整性</strong></div><button onClick={() => setSafetyOpen(false)}>×</button></header><div className="integrity-summary" data-ok={safetyData.integrity.ok}><strong>{safetyData.integrity.ok ? "完整性通过" : "发现风险"}</strong><span>{safetyData.integrity.graph.objectCount} 对象 · {safetyData.integrity.graph.relationCount} 关系 · {safetyData.integrity.project.referencedFileCount} 文件</span><small>缺失文件 {safetyData.integrity.project.missingFiles.length} · 缺失画布位置 {safetyData.integrity.graph.missingPositions}</small></div><button className="storyboard-primary" onClick={() => void createSnapshot()}>创建当前快照</button><div className="snapshot-list">{safetyData.snapshots.map((snapshot) => <article key={snapshot.id}><div><strong>{snapshot.id}</strong><span>{snapshot.reason || "manual"} · {snapshot.createdAt || ""}</span></div><i data-valid={snapshot.valid}>{snapshot.valid ? "校验通过" : "损坏"}</i><button disabled={!snapshot.valid} onClick={() => void restoreSnapshot(snapshot.id)}>恢复</button></article>)}</div></div></section> : null}

      {notice || error ? <button className={`toast ${error ? "error" : ""}`} onClick={() => { setNotice(""); setError(""); }}>{error || notice}</button> : null}
    </main>
  );
}
