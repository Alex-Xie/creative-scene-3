"use client";
/* eslint-disable @next/next/no-img-element, @typescript-eslint/no-explicit-any, react-hooks/set-state-in-effect, react-hooks/exhaustive-deps, jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions, jsx-a11y/media-has-caption, jsx-a11y/no-autofocus -- local media, canvas synchronization, inline rename focus and modal backdrops are deliberate */

import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MiniMap,
  NodeResizer,
  Position,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  type Edge,
  type Node,
  type NodeChange,
} from "@xyflow/react";
import { defaultDuration, durationOptions } from "../lib/model-duration.mjs";
import "@xyflow/react/dist/style.css";

const StoryboardWorkspace = lazy(() => import("./storyboard-workspace").then((module) => ({ default: module.StoryboardWorkspace })));
const ProjectIntelligence = lazy(() => import("./project-intelligence").then((module) => ({ default: module.ProjectIntelligence })));

type ProjectSummary = {
  id: string;
  title: string;
  stage: string;
  updatedAt: string;
  assetCount: number;
  shotCount: number;
  takeCount: number;
  sortOrder?: number | null;
  archivedAt?: string | null;
};
type ModelOption = {
  key: string;
  provider: string;
  kind: "image" | "video";
  label: string;
  qualities: string[];
  ratios: string[];
  maxReferences?: number;
  modes: string[];
  duration?: { min?: number; max?: number; values?: number[] };
  execution?: string;
  billing?: string;
  benefit?: string;
};
type Skill = {
  id: string;
  name: string;
  status: string;
  stages?: string[];
  executionMode?: string;
};
type GraphNode = {
  id: string;
  type: string;
  stage: string;
  title: string;
  summary: string;
  status: string;
  prompt: string;
  platform: string;
  model: string;
  taskNumber: string;
  filePath: string;
  mediaKind: string;
  metadata: Record<string, any>;
  position: { x: number; y: number };
  size: { width: number; height: number };
  createdAt?: string;
  updatedAt?: string;
  collapsed?: boolean;
};
type GraphEdge = {
  id: string;
  source: string;
  target: string;
  predicate: string;
};
type AgentTask = {
  id: string;
  operation: string;
  mode: string;
  status: string;
  model_key: string;
  platform: string;
  billing: string;
  estimated_rule: string;
  budget_cap: number | null;
  prompt: string;
  error: string;
  confirmed_at?: string | null;
  created_at?: string;
  updated_at?: string;
  result?: any;
};
type GraphPayload = {
  project: { id: string; title: string; stage: string };
  nodes: GraphNode[];
  edges: GraphEdge[];
  tasks: AgentTask[];
  stages: string[];
};
type MediaComparison = {
  left: GraphNode;
  right: GraphNode;
  leftLabel?: string;
  rightLabel?: string;
  title?: string;
};
type ReviewCandidate = {
  id: string;
  nodeId: string;
  blindLabel: string;
  title: string;
  filePath?: string;
  previewUrl: string;
  modelKey: string;
  provider: string;
  scores: Record<string, number> | null;
  overallScore: number | null;
  reason: string;
  verdict: string;
  qc: Record<string, any> | null;
};
type ReviewSession = {
  id: string;
  title: string;
  status: string;
  revealedAt?: string | null;
  winnerCandidateId?: string | null;
  mediaKind: "image" | "video";
  candidates: ReviewCandidate[];
};
type AgentProposal = {
  id: string;
  kind: string;
  status: "preview" | "accepted" | "rejected";
  title: string;
  rationale: string;
  targetId: string;
  before: Record<string, any> | null;
  after: Record<string, any>;
};
type GlobalAsset = { projectId: string; projectTitle: string; node: GraphNode };
type StorageSummary = {
  root: string;
  files: number;
  logicalBytes: number;
  physicalBytes: number;
  categories: {
    key: string;
    label: string;
    files: number;
    logicalBytes: number;
  }[];
};
type AssetStorage = {
  projectId: string;
  assetId: string;
  name: string;
  relativePath: string;
  absolutePath: string;
  size: number;
  sha256: string | null;
  source: string;
  hardLinkCount: number;
  sameHashRecords: number;
};
type AgentModel = {
  key: string;
  label: string;
  provider: string;
  execution: "api" | "local";
  available: boolean;
  detail: string;
};
type NodeAction =
  | "image-to-video"
  | "image-variation"
  | "image-upscale"
  | "compare-upscale"
  | "shot-storyboard"
  | "shot-video"
  | "preview"
  | "inspect"
  | "set-main";
type GenerationIntent = {
  token: number;
  kind: "image" | "video";
  action: NodeAction;
  label: string;
  prompt: string;
  sourceIds: string[];
  modelKey?: string;
  ratio?: string;
  quality?: string;
};
type GeneratorDraft = {
  id: string;
  sourceIds: string[];
  kind: "image" | "video";
  operation: "image" | "video" | "editor";
  title: string;
  prompt: string;
  modelKey: string;
  modelKeys: string[];
  ratio: string;
  quality: string;
  duration: number;
  count: number;
  position: { x: number; y: number };
  status?:
    | "idle"
    | "validating"
    | "awaiting-confirmation"
    | "submitting"
    | "submitted"
    | "failed";
  taskId?: string;
  taskIds?: string[];
  error?: string;
};
type ConnectionMenuState = {
  sourceId: string;
  screen: { x: number; y: number };
  position: { x: number; y: number };
};
type HomeView = "projects" | "assets";
type DockPanel = "agent" | "inspect";

const connectionLineStyle = { stroke: "#8e8e93", strokeWidth: 1.4 };
const multiSelectionKeys = ["Meta", "Shift"];
const defaultEdgeOptions = { type: "default" as const };
const featuredImageModelKeys = [
  "hailuo:all-image-pro-member",
  "dreamina:5.0Pro",
  "pixverse:gemini-3.1-flash",
  "higgsfield:nano_banana_pro",
];

function defaultRatio(model?: ModelOption) {
  return model?.ratios.includes("9:16") ? "9:16" : model?.ratios[0] || "";
}

function providerLabel(provider = "") {
  return (
    (
      {
        dreamina: "Dreamina",
        pixverse: "PixVerse",
        higgsfield: "Higgsfield",
        hailuo: "海螺",
      } as Record<string, string>
    )[provider] || provider
  );
}

function modelReferenceLimit(model?: ModelOption) {
  return Number.isFinite(Number(model?.maxReferences))
    ? Number(model?.maxReferences)
    : null;
}

function visualEdgeEndpoints(edge: GraphEdge) {
  const upstreamTargetPredicates = new Set([
    "derived-from",
    "references",
    "version-of",
    "selected-as-main",
    "generated-by",
    "targets",
    "reviews",
  ]);
  return upstreamTargetPredicates.has(edge.predicate)
    ? { source: edge.target, target: edge.source }
    : { source: edge.source, target: edge.target };
}

const stageLabels: Record<string, string> = {
  intake: "创意",
  script: "剧本",
  bible: "设定",
  assets: "资产",
  shots: "镜头",
  generate: "生成",
  review: "审片",
  cut: "粗剪",
  publish: "发布",
};
const typeLabels: Record<string, string> = {
  brief: "Brief",
  "creative-direction": "创意方向",
  script: "剧本",
  "script-scene": "场次",
  "character-setting": "角色设定",
  "scene-setting": "场景设定",
  "asset-setting": "资产设定",
  asset: "资产对象",
  "uploaded-reference": "上传参考图",
  "generated-image": "生成图片",
  shot: "镜头卡",
  "generation-task": "生成任务",
  "video-take": "视频 Take",
  "review-decision": "审片结论",
  "rough-cut": "粗剪版本",
  "release-package": "发布包",
  "skill-run": "Skill 执行",
};
const relationLabels: Record<string, string> = {
  "derived-from": "源自",
  references: "引用",
  "used-by": "用于",
  "version-of": "版本",
  "selected-as-main": "主版本",
  "generated-by": "生成于",
  "approved-for": "通过并进入",
  "included-in": "收入",
  targets: "目标",
  reviews: "审片",
};
const statusLabels: Record<string, string> = {
  "awaiting-confirmation": "等待确认",
  "policy-approved": "策略已授权",
  queued: "排队",
  "preparing-files": "等待浏览器接管",
  submitted: "已提交",
  generating: "生成中",
  rendering: "生成中",
  imported: "已入库",
  complete: "完成",
  failed: "失败",
  cancelled: "已取消",
  selected: "已选择",
  main: "主版本",
  ready: "就绪",
  draft: "草稿",
  approved: "已通过",
  "needs-review": "待审",
  backup: "备选",
  changes: "待修改",
  rejected: "已淘汰",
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

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(coreBase() + path, init);
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || "请求失败");
  return value;
}

function fileUrl(projectId: string, relativePath: string) {
  return (
    coreBase() +
    "/files/" +
    encodeURIComponent(projectId) +
    "/" +
    relativePath.split("/").map(encodeURIComponent).join("/")
  );
}

function downloadFileUrl(projectId: string, relativePath: string) {
  return fileUrl(projectId, relativePath) + "?download=1";
}

function LibraryMedia({
  node,
  projectId,
}: {
  node: GraphNode;
  projectId: string;
}) {
  const [failed, setFailed] = useState(false);
  const src = fileUrl(projectId, node.filePath);
  if (failed)
    return (
      <div className="asset-media-fallback">
        <span>!</span>
        <small>文件暂时无法读取</small>
      </div>
    );
  if (node.mediaKind === "image")
    return (
      <img
        src={src}
        alt={node.title}
        loading="lazy"
        crossOrigin="anonymous"
        onError={() => setFailed(true)}
      />
    );
  return (
    <video
      src={src}
      aria-label={node.title}
      muted
      playsInline
      preload="metadata"
      crossOrigin="anonymous"
      onLoadedMetadata={(event) => {
        const video = event.currentTarget;
        if (Number.isFinite(video.duration) && video.duration > 0)
          video.currentTime = Math.min(0.15, video.duration / 2);
      }}
      onError={() => setFailed(true)}
    />
  );
}

const ProductionNode = memo(function ProductionNode({ data, selected }: { data: any; selected?: boolean }) {
  const node = data.node as GraphNode;
  const mediaUrl = node.filePath ? fileUrl(data.projectId, node.filePath) : "";
  const progress = Math.max(
    0,
    Math.min(
      100,
      Number(node.metadata?.progress) ||
        (node.status === "imported" || node.status === "complete" ? 100 : 0),
    ),
  );
  const isImage = node.mediaKind === "image" && Boolean(mediaUrl);
  const isVideo = node.mediaKind === "video" && Boolean(mediaUrl);
  const isUpscaledImage = isImage && node.metadata?.kind === "upscale";
  const canSetMain = Boolean(
    node.metadata?.legacyAssetId ||
      (node.metadata?.legacyShotId && node.metadata?.id),
  );
  return (
    <article
      className={`production-node ${selected ? "selected" : ""} ${data.groupId ? "grouped-node" : ""} ${isImage || isVideo ? "media-node" : "content-node"} type-${node.type}`}
      data-status={node.status}
    >
      <NodeResizer
        isVisible={Boolean(selected)}
        minWidth={180}
        minHeight={isImage || isVideo ? 120 : 90}
        keepAspectRatio={isImage || isVideo}
        lineClassName="node-resize-line"
        handleClassName="node-resize-handle"
      />
      {data.groupId ? <span className="node-group-badge">组</span> : null}
      <Handle
        id="in"
        type="target"
        position={Position.Left}
        className="semantic-handle"
      />
      {selected ? (
        <div className="node-float-tools nodrag">
          <button
            onClick={() => data.onAction(node, "preview")}
            title="全屏查看"
            aria-label="全屏查看"
          >
            ↗
          </button>
          {isImage ? (
            <>
              {isUpscaledImage ? (
                <button
                  className="node-compare-action"
                  onClick={() => data.onAction(node, "compare-upscale")}
                  title="原图 / 4K 拖动对比"
                  aria-label="原图 / 4K 拖动对比"
                >
                  对比
                </button>
              ) : null}
              <button
                className="node-upscale-action"
                onClick={() => data.onAction(node, "image-upscale")}
                title="即梦高清放大（默认 4K）"
                aria-label="即梦高清放大（默认 4K）"
              >
                4K
              </button>
              <button
                onClick={() => data.onAction(node, "image-variation")}
                title="引用生成图片"
                aria-label="引用生成图片"
              >
                ▧
              </button>
              <button
                onClick={() => data.onAction(node, "image-to-video")}
                title="引用生成视频"
                aria-label="引用生成视频"
              >
                ▷
              </button>
            </>
          ) : null}
          {canSetMain && !["main", "selected"].includes(node.status) ? (
            <button
              onClick={() => data.onAction(node, "set-main")}
              title={
                node.metadata?.legacyShotId
                  ? "选为镜头主 Take"
                  : "设为资产主版本"
              }
              aria-label="设为主版本"
            >
              ☆
            </button>
          ) : null}
          {isVideo ? (
            <button
              onClick={() => data.onAction(node, "inspect")}
              title="进入审片与下游关系"
              aria-label="进入审片"
            >
              ⌁
            </button>
          ) : null}
          <button
            onClick={() => data.onAction(node, "inspect")}
            title="查看关系"
            aria-label="查看关系"
          >
            ···
          </button>
          {node.filePath ? (
            <a
              href={downloadFileUrl(data.projectId, node.filePath)}
              download
              title="下载原文件"
              aria-label="下载原文件"
            >
              ↓
            </a>
          ) : null}
          <i />
          <button
            onClick={() => data.onHide(node.id)}
            title="从画板移除（保留资产文件）"
            aria-label="从画板移除（保留资产文件）"
          >
            ⌫
          </button>
        </div>
      ) : null}
      <div className="node-titleline">
        <span>
          {node.mediaKind === "image"
            ? "▧"
            : node.mediaKind === "video"
              ? "▷"
              : "◇"}{" "}
          {node.title}
        </span>
        {["main", "selected"].includes(node.status) ? <b>✓</b> : null}
      </div>
      {isImage ? (
        <img
          className="node-media"
          src={mediaUrl}
          alt={node.title}
          title="双击全屏查看"
          loading="lazy"
          crossOrigin="anonymous"
          onDoubleClick={() => data.onAction(node, "preview")}
          onError={(event) =>
            event.currentTarget.closest("article")?.classList.add("media-error")
          }
        />
      ) : null}
      {isVideo ? (
        <video
          className="node-media"
          src={mediaUrl}
          muted
          controls
          preload="metadata"
          crossOrigin="anonymous"
        />
      ) : null}
      <div className="node-body">
        <h3>{node.title}</h3>
        {node.summary ? <p>{node.summary}</p> : null}
      </div>
      {!isImage &&
      !isVideo &&
      (node.model || node.platform || node.taskNumber) ? (
        <div className="node-meta">
          <span>{node.platform || "local"}</span>
          <span>{node.model?.split(":").at(-1) || "—"}</span>
          {node.taskNumber ? <span>#{node.taskNumber.slice(-8)}</span> : null}
        </div>
      ) : null}
      {node.type === "generation-task" ? (
        <div className="task-progress">
          <i style={{ width: `${progress}%` }} />
        </div>
      ) : null}
      <Handle
        id="out"
        type="source"
        position={Position.Right}
        className="semantic-handle source-create-handle"
        title="拖出并创建下游节点"
      />
    </article>
  );
});

function GeneratorDraftNode({
  data,
  selected,
}: {
  data: any;
  selected?: boolean;
}) {
  const draft = data.draft as GeneratorDraft;
  return (
    <article className={`generator-draft ${selected ? "selected" : ""}`}>
      <Handle
        id="in"
        type="target"
        position={Position.Left}
        className="draft-handle"
      />
      <header>
        <span>
          {draft.kind === "video"
            ? "▷"
            : draft.operation === "editor"
              ? "◫"
              : "▧"}
        </span>
        <strong>{draft.title}</strong>
        <i>
          {data.referenceCount || 0} 引用 ·{" "}
          {draft.status === "validating"
            ? "校验中"
            : draft.status === "awaiting-confirmation"
              ? "待确认"
              : draft.status === "submitting"
                ? "提交中"
                : draft.status === "submitted"
                  ? "生成中"
                  : draft.status === "failed"
                    ? "失败"
                    : "待输入"}
        </i>
      </header>
      <div className="generator-placeholder">
        <span>
          {draft.status === "submitting" || draft.status === "submitted"
            ? "⋯"
            : draft.kind === "video"
              ? "▷"
              : draft.operation === "editor"
                ? "◫"
                : "▧"}
        </span>
        <small>
          {draft.error ||
            (draft.status === "submitted"
              ? "平台已接收，结果会自动回到画布"
              : "结果将在这里出现")}
        </small>
      </div>
      <button
        className="draft-remove nodrag"
        onClick={(event) => {
          event.stopPropagation();
          data.onRemove(draft.id);
        }}
        aria-label="删除临时生成节点"
      >
        ×
      </button>
      <Handle
        id="out"
        type="source"
        position={Position.Right}
        className="draft-handle"
      />
    </article>
  );
}

function CanvasGeneratorComposer({
  draft,
  task,
  sources,
  availableSources,
  models,
  projectId,
  pinned,
  onTogglePinned,
  style,
  onUpdate,
  onAddSource,
  onRemoveSource,
  onSubmit,
  onImportResult,
  onClose,
}: {
  draft: GeneratorDraft;
  task: AgentTask | null;
  sources: GraphNode[];
  availableSources: GraphNode[];
  models: ModelOption[];
  projectId: string;
  pinned: boolean;
  onTogglePinned: () => void;
  style?: Record<string, string | number>;
  onUpdate: (id: string, patch: Partial<GeneratorDraft>) => void;
  onAddSource: (draftId: string, sourceId: string) => void;
  onRemoveSource: (draftId: string, sourceId: string) => void;
  onSubmit: (draft: GeneratorDraft) => void;
  onImportResult: (draft: GeneratorDraft, task: AgentTask, file: File) => void;
  onClose: () => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [optimizerModels, setOptimizerModels] = useState<AgentModel[]>([]);
  const [optimizerKey, setOptimizerKey] = useState("");
  const [optimizing, setOptimizing] = useState(false);
  const [optimizerError, setOptimizerError] = useState("");
  const resultInputRef = useRef<HTMLInputElement>(null);
  const compatible = models.filter((model) => model.kind === draft.kind);
  const selectedKeys = draft.modelKeys?.length
    ? draft.modelKeys.filter((key) => compatible.some((model) => model.key === key))
    : draft.modelKey
      ? [draft.modelKey]
      : compatible[0]
        ? [compatible[0].key]
        : [];
  const selectedModels = selectedKeys
    .map((key) => compatible.find((model) => model.key === key))
    .filter((model): model is ModelOption => Boolean(model));
  const selectedModel =
    selectedModels.find((model) => model.key === draft.modelKey) ||
    selectedModels[0] ||
    compatible[0];
  const browserMember = selectedModels.some(
    (model) => model.execution === "browser-member",
  );
  const browserMemberReady =
    browserMember &&
    task?.status === "preparing-files" &&
    Boolean(task.result?.job?.id || task.result?.jobs?.[0]?.id);
  const referenceCount = sources.filter(
    (source) => source.mediaKind === "image" && source.filePath,
  ).length;
  const limitedModel = selectedModels.find((model) => {
    const limit = modelReferenceLimit(model);
    return limit !== null && referenceCount > limit;
  });
  const referenceLimits = selectedModels
    .map(modelReferenceLimit)
    .filter((limit): limit is number => limit !== null);
  const referenceLimit = referenceLimits.length
    ? Math.min(...referenceLimits)
    : null;
  const overLimit = Boolean(limitedModel);
  const sharedRatios = selectedModels.length
    ? selectedModels[0].ratios.filter((ratio) =>
        selectedModels.every((model) => model.ratios.includes(ratio)),
      )
    : selectedModel?.ratios || [];
  const sharedQualities = selectedModels.length
    ? selectedModels[0].qualities.filter((quality) =>
        selectedModels.every((model) => model.qualities.includes(quality)),
      )
    : selectedModel?.qualities || [];
  const selectableSources = availableSources.filter(
    (source) => !draft.sourceIds.includes(source.id),
  );
  useEffect(() => {
    api<{ models: AgentModel[] }>("/api/v2/agent-models")
      .then(({ models: next }) => {
        setOptimizerModels(next);
        setOptimizerKey(
          next.find((model) => model.available)?.key || next[0]?.key || "",
        );
      })
      .catch(() => undefined);
  }, []);
  async function optimizePrompt() {
    if (!draft.prompt.trim() || !optimizerKey) return;
    setOptimizing(true);
    setOptimizerError("");
    try {
      const instruction = `只输出优化后的${draft.kind === "video" ? "视频" : "图片"}生成提示词，不解释。保留用户意图和引用关系，补足主体、环境、构图、光线、材质、镜头与限制，避免增加未经要求的文字或水印。原提示词：\n${draft.prompt}`;
      const result = await api<{ content: string }>(
        `/api/v2/projects/${encodeURIComponent(projectId)}/agent/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
          body: JSON.stringify({
            modelKey: optimizerKey,
            messages: [{ role: "user", content: instruction }],
            context: draft.sourceIds,
          }),
        },
      );
      if (result.content.trim())
        onUpdate(draft.id, { prompt: result.content.trim() });
    } catch (cause: any) {
      setOptimizerError(cause.message);
    } finally {
      setOptimizing(false);
    }
  }
  function toggleModel(key: string) {
    const exists = selectedKeys.includes(key);
    if (!exists && selectedKeys.length >= 6) return;
    const nextKeys = exists
      ? selectedKeys.filter((item) => item !== key)
      : [...selectedKeys, key];
    if (!nextKeys.length) return;
    const nextPrimary =
      compatible.find((model) => model.key === (exists && draft.modelKey === key ? nextKeys[0] : draft.modelKey)) ||
      compatible.find((model) => model.key === nextKeys[0]);
    onUpdate(draft.id, {
      modelKeys: nextKeys,
      modelKey: nextPrimary?.key || "",
      ratio: nextPrimary?.ratios.includes(draft.ratio)
        ? draft.ratio
        : defaultRatio(nextPrimary),
      quality: nextPrimary?.qualities.includes(draft.quality)
        ? draft.quality
        : nextPrimary?.qualities[0] || "",
      duration: durationOptions(nextPrimary).includes(draft.duration)
        ? draft.duration
        : defaultDuration(nextPrimary),
    });
  }
  return (
    <section
      className={`canvas-generator-composer nodrag nowheel ${pinned ? "pinned" : "following"}`}
      style={style}
    >
      <header>
        <div
          className="composer-references"
          aria-label={`当前引用 ${referenceCount} 个`}
        >
          {sources.length ? (
            sources.map((source) => {
              const mediaUrl = source.filePath
                ? fileUrl(projectId, source.filePath)
                : "";
              return (
                <div className="composer-reference" key={source.id}>
                  {source.mediaKind === "image" && mediaUrl ? (
                    <img
                      src={mediaUrl}
                      alt={source.title}
                      crossOrigin="anonymous"
                    />
                  ) : (
                    <span>@</span>
                  )}
                  <small>{source.title}</small>
                  <button
                    onClick={() => onRemoveSource(draft.id, source.id)}
                    aria-label={`移除引用 ${source.title}`}
                  >
                    ×
                  </button>
                </div>
              );
            })
          ) : (
            <div className="composer-reference empty">
              <span>▧</span>
              <small>纯文字生成</small>
            </div>
          )}
        </div>
        <button
          className="composer-add-reference"
          onClick={() => setPickerOpen((value) => !value)}
          aria-label="添加更多引用"
        >
          ＋
        </button>
        <span className={`composer-reference-count ${overLimit ? "over" : ""}`}>
          已引用 {referenceCount} / {referenceLimit ?? "按平台规则"}
        </span>
        <button
          className="composer-pin"
          onClick={onTogglePinned}
          aria-pressed={pinned}
          title={pinned ? "改为跟随结果框" : "固定在画布底部"}
        >
          {pinned ? "固定底部" : "跟随节点"}
        </button>
        <button
          className="composer-close"
          onClick={onClose}
          aria-label="收起生成器"
        >
          ×
        </button>
      </header>
      {pickerOpen ? (
        <div className="composer-reference-picker">
          <header>
            <strong>从画布添加参考</strong>
            <small>也可以从其他图片右侧拖线到生成节点</small>
          </header>
          <div>
            {selectableSources.length ? (
              selectableSources.map((source) => (
                <button
                  key={source.id}
                  onClick={() => onAddSource(draft.id, source.id)}
                >
                  <img
                    src={fileUrl(projectId, source.filePath)}
                    alt=""
                    crossOrigin="anonymous"
                  />
                  <span>{source.title}</span>
                </button>
              ))
            ) : (
              <p>画布里没有其他可添加的图片</p>
            )}
          </div>
        </div>
      ) : null}
      <textarea
        value={draft.prompt}
        onChange={(event) => onUpdate(draft.id, { prompt: event.target.value })}
        placeholder={
          draft.kind === "video"
            ? "描述运动、镜头、动作与时间变化…"
            : draft.operation === "editor"
              ? "描述需要编辑或替换的内容…"
              : "描述想要生成的画面…"
        }
      />
      <div className="prompt-optimizer">
        <span className={optimizerError ? "error" : ""}>
          {optimizerError || "AI 提示词优化"}
        </span>
        <select
          aria-label="提示词优化模型"
          value={optimizerKey}
          onChange={(event) => setOptimizerKey(event.target.value)}
        >
          {optimizerModels.map((model) => (
            <option
              key={model.key}
              value={model.key}
              disabled={!model.available}
            >
              {model.label}
              {model.available ? "" : " · 待配置"}
            </option>
          ))}
        </select>
        <button
          className="prompt-optimize-button"
          onClick={() => void optimizePrompt()}
          disabled={!draft.prompt.trim() || !optimizerKey || optimizing}
          aria-label={optimizing ? "正在优化提示词" : "优化提示词"}
          title={optimizing ? "正在优化提示词" : "使用所选 AI 优化提示词"}
        >
          <span aria-hidden="true">✦</span>
          {optimizing ? "优化中" : "优化"}
        </button>
      </div>
      {browserMemberReady ? (
        <div className="member-handoff-bar">
          <div>
            <strong>2.0 浏览器伴侣正在接管海螺</strong>
            <small>
              会自动上传参考素材、填写 Prompt
              与参数、提交，并把结果放回当前节点。
            </small>
          </div>
        </div>
      ) : null}
      {browserMember && task?.status === "failed" ? (
        <div className="member-handoff-bar failed">
          <div>
            <strong>自动桥接失败</strong>
            <small>
              {task.error ||
                "可重新提交；如平台页面改版，可临时导回已下载的原文件。"}
            </small>
          </div>
          <button onClick={() => resultInputRef.current?.click()}>
            导回兜底
          </button>
          <input
            ref={resultInputRef}
            type="file"
            hidden
            accept={
              draft.kind === "video"
                ? "video/mp4,video/quicktime,video/webm"
                : "image/png,image/jpeg,image/webp"
            }
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file && task) onImportResult(draft, task, file);
              event.currentTarget.value = "";
            }}
          />
        </div>
      ) : null}
      <footer>
        <div className="composer-model-control">
          <button
            className="composer-model-trigger"
            onClick={() => setModelPickerOpen((value) => !value)}
            aria-expanded={modelPickerOpen}
            aria-label="选择一个或多个生成模型"
          >
            <span>◇</span>
            <strong>
              {selectedModels.length === 1
                ? `${providerLabel(selectedModels[0].provider)} · ${selectedModels[0].label}`
                : `已选 ${selectedModels.length} 个模型`}
            </strong>
            <i>⌄</i>
          </button>
          {modelPickerOpen ? (
            <div className="composer-model-picker">
              <header>
                <div><strong>多模型并行</strong><small>最多 6 个，一次提交</small></div>
                <button onClick={() => setModelPickerOpen(false)}>完成</button>
              </header>
              {draft.kind === "image" ? (
                <section>
                  <b>重点推荐</b>
                  {featuredImageModelKeys
                    .map((key) => compatible.find((model) => model.key === key))
                    .filter((model): model is ModelOption => Boolean(model))
                    .map((model) => (
                      <button
                        key={`featured:${model.key}`}
                        className={selectedKeys.includes(model.key) ? "selected" : ""}
                        onClick={() => toggleModel(model.key)}
                      >
                        <i>{selectedKeys.includes(model.key) ? "✓" : ""}</i>
                        <span>★ {providerLabel(model.provider)} · {model.label}</span>
                      </button>
                    ))}
                </section>
              ) : null}
              {["hailuo", "dreamina", "pixverse", "higgsfield"].map((provider) => {
                const items = compatible.filter(
                  (model) =>
                    model.provider === provider &&
                    !(draft.kind === "image" && featuredImageModelKeys.includes(model.key)),
                );
                return items.length ? (
                  <section key={provider}>
                    <b>{providerLabel(provider)}</b>
                    {items.map((model) => (
                      <button
                        key={model.key}
                        className={selectedKeys.includes(model.key) ? "selected" : ""}
                        onClick={() => toggleModel(model.key)}
                      >
                        <i>{selectedKeys.includes(model.key) ? "✓" : ""}</i>
                        <span>{model.label}</span>
                      </button>
                    ))}
                  </section>
                ) : null;
              })}
            </div>
          ) : null}
        </div>
        <label>
          <select
            aria-label="画布生成画幅"
            value={draft.ratio}
            onChange={(event) =>
              onUpdate(draft.id, { ratio: event.target.value })
            }
          >
            {(sharedRatios.length ? sharedRatios : selectedModel?.ratios || []).map((ratio) => (
              <option key={ratio}>{ratio}</option>
            ))}
          </select>
        </label>
        <label>
          <select
            aria-label="画布生成分辨率"
            value={draft.quality}
            onChange={(event) =>
              onUpdate(draft.id, { quality: event.target.value })
            }
          >
            {(sharedQualities.length ? sharedQualities : selectedModel?.qualities || []).map((quality) => (
              <option key={quality}>{quality}</option>
            ))}
          </select>
        </label>
        {draft.kind === "image" ? (
          <div className="composer-stepper" aria-label="生图数量">
            <button onClick={() => onUpdate(draft.id, { count: Math.max(1, draft.count - 1) })} disabled={draft.count <= 1}>−</button>
            <span>{draft.count}</span>
            <button onClick={() => onUpdate(draft.id, { count: Math.min(4, draft.count + 1) })} disabled={draft.count >= 4}>＋</button>
          </div>
        ) : null}
        {draft.kind === "video" ? (
          <label>
            <span>时长</span>
            <select
              aria-label="画布视频时长"
              value={draft.duration}
              onChange={(event) =>
                onUpdate(draft.id, { duration: Number(event.target.value) })
              }
            >
              {durationOptions(selectedModel).map((duration) => (
                <option key={duration} value={duration}>
                  {duration} 秒
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {overLimit ? <span className="composer-reference-error">{limitedModel?.label} 参考图超限</span> : null}
        <button
          className="composer-submit"
          disabled={
            !draft.prompt.trim() ||
            overLimit ||
            draft.status === "validating" ||
            draft.status === "submitting" ||
            draft.status === "submitted"
          }
          onClick={() =>
            onSubmit({
              ...draft,
              modelKey: selectedModel?.key || draft.modelKey,
              modelKeys: selectedKeys,
            })
          }
          aria-label={`同时提交 ${selectedModels.length} 个模型`}
          title={`同时提交 ${selectedModels.length} 个模型`}
          aria-busy={
            draft.status === "validating" || draft.status === "submitting"
          }
        >
          {draft.status === "validating" || draft.status === "submitting" ? (
            <span className="composer-submit-spinner" aria-hidden="true" />
          ) : draft.status === "submitted" ? (
            <span className="composer-submit-pulse" aria-hidden="true" />
          ) : (
            <span aria-hidden="true">↑</span>
          )}
        </button>
      </footer>
    </section>
  );
}

function StageLane({ data }: { data: any }) {
  return (
    <section className="stage-lane">
      <span>{String(data.index + 1).padStart(2, "0")}</span>
      <strong>{data.label}</strong>
      <small>{data.count} 个对象</small>
    </section>
  );
}

const nodeTypes = {
  production: ProductionNode,
  generatorDraft: GeneratorDraftNode,
  stageLane: StageLane,
};

type WorkspaceCommand = {
  id: string;
  label: string;
  hint: string;
  keywords: string;
  run: () => void;
};

function CommandPalette({
  open,
  commands,
  onClose,
}: {
  open: boolean;
  commands: WorkspaceCommand[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    setQuery("");
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle
      ? commands.filter((command) => `${command.label} ${command.keywords}`.toLowerCase().includes(needle))
      : commands;
  }, [commands, query]);
  if (!open) return null;
  return (
    <div className="command-palette-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="command-palette" role="dialog" aria-modal="true" aria-label="工作区命令">
        <header><span>⌘K</span><input ref={inputRef} value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") onClose(); if (event.key === "Enter" && filtered[0]) { event.preventDefault(); filtered[0].run(); onClose(); } }} placeholder="搜索工作区、任务与操作" /></header>
        <div>{filtered.map((command) => <button key={command.id} onClick={() => { command.run(); onClose(); }}><span><strong>{command.label}</strong><small>{command.hint}</small></span><i>↵</i></button>)}{!filtered.length ? <p>没有匹配命令</p> : null}</div>
        <footer>Enter 执行 · Esc 关闭</footer>
      </section>
    </div>
  );
}

function taskAgeLabel(value?: string) {
  if (!value) return "尚无事件时间";
  const elapsed = Math.max(0, Date.now() - Date.parse(value));
  if (!Number.isFinite(elapsed)) return "事件时间未知";
  if (elapsed < 60_000) return "刚刚更新";
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)} 分钟前更新`;
  return `${Math.floor(elapsed / 3_600_000)} 小时前更新`;
}

function taskAttentionState(task: AgentTask) {
  const active = ["preparing-files", "submitted", "generating", "rendering", "uploading"].includes(task.status);
  const age = task.updated_at ? Date.now() - Date.parse(task.updated_at) : 0;
  if (task.status === "failed" || task.status === "cancelled") return "failed";
  if (active && age > 180_000) return "stalled";
  if (["awaiting-confirmation", "awaiting-manual-submit", "awaiting-browser-result"].includes(task.status)) return "needs-attention";
  if (["complete", "imported"].includes(task.status)) return "completed";
  return active ? "executing" : "queued";
}

function Home({
  projects,
  archivedProjects,
  assets,
  online,
  loading,
  view,
  onViewChange,
  onOpen,
  onRefresh,
}: {
  projects: ProjectSummary[];
  archivedProjects: ProjectSummary[];
  assets: GlobalAsset[];
  online: boolean;
  loading: boolean;
  view: HomeView;
  onViewChange: (view: HomeView) => void;
  onOpen: (id: string) => void;
  onRefresh: () => Promise<void>;
}) {
  const [prompt, setPrompt] = useState("");
  const [creating, setCreating] = useState(false);
  const [homeAgentModels, setHomeAgentModels] = useState<AgentModel[]>([]);
  const [homeAgentModelKey, setHomeAgentModelKey] = useState("");
  const [assetKind, setAssetKind] = useState<"all" | "image" | "video">("all");
  const [assetPeriod, setAssetPeriod] = useState<
    "all" | "today" | "7d" | "30d"
  >("all");
  const [assetSort, setAssetSort] = useState<"newest" | "name" | "duration">(
    "newest",
  );
  const [assetView, setAssetView] = useState<
    "adaptive" | "large" | "compact" | "list"
  >(
    "adaptive",
  );
  const [assetQuery, setAssetQuery] = useState("");
  const [assetTimeReference, setAssetTimeReference] = useState(0);
  const [storage, setStorage] = useState<StorageSummary | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [projectMenuId, setProjectMenuId] = useState("");
  const [renamingProjectId, setRenamingProjectId] = useState("");
  const [renameValue, setRenameValue] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState("");
  const [draggedProjectId, setDraggedProjectId] = useState("");
  const [assetMenuKey, setAssetMenuKey] = useState("");
  const [renamingAssetKey, setRenamingAssetKey] = useState("");
  const [assetRenameValue, setAssetRenameValue] = useState("");
  const [assetStorage, setAssetStorage] = useState<AssetStorage | null>(null);
  useEffect(() => {
    api<{ models: AgentModel[] }>("/api/v2/agent-models")
      .then(({ models }) => {
        setHomeAgentModels(models);
        const saved = window.localStorage.getItem("creative-scene-agent-model");
        setHomeAgentModelKey(
          models.find((model) => model.key === saved && model.available)?.key ||
            models.find((model) => model.available)?.key ||
            models[0]?.key ||
            "",
        );
      })
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    setAssetTimeReference(Date.now());
  }, []);
  useEffect(() => {
    api<{ storage: StorageSummary }>("/api/v2/storage/summary")
      .then(({ storage }) => setStorage(storage))
      .catch(() => undefined);
  }, [projects.length, assets.length]);
  const filteredAssets = useMemo(() => {
    const startOfToday = new Date(assetTimeReference);
    startOfToday.setHours(0, 0, 0, 0);
    const periodStart = !assetTimeReference
      ? 0
      : assetPeriod === "today"
        ? startOfToday.getTime()
        : assetPeriod === "7d"
          ? assetTimeReference - 7 * 86400000
          : assetPeriod === "30d"
            ? assetTimeReference - 30 * 86400000
            : 0;
    const timestamp = ({ node }: GlobalAsset) =>
      Date.parse(
        node.updatedAt ||
          node.createdAt ||
          node.metadata?.updatedAt ||
          node.metadata?.createdAt ||
          "",
      ) || 0;
    const duration = ({ node }: GlobalAsset) =>
      Number(node.metadata?.media?.duration || node.metadata?.duration || 0);
    return assets
      .filter(
        (asset) => assetKind === "all" || asset.node.mediaKind === assetKind,
      )
      .filter((asset) => !periodStart || timestamp(asset) >= periodStart)
      .filter(
        (asset) =>
          !assetQuery.trim() ||
          `${asset.node.title} ${asset.projectTitle}`
            .toLowerCase()
            .includes(assetQuery.trim().toLowerCase()),
      )
      .sort((left, right) =>
        assetSort === "name"
          ? left.node.title.localeCompare(right.node.title, "zh-CN")
          : assetSort === "duration"
            ? duration(right) - duration(left)
            : timestamp(right) - timestamp(left),
      );
  }, [
    assets,
    assetKind,
    assetPeriod,
    assetQuery,
    assetSort,
    assetTimeReference,
  ]);
  const assetDurationLabel = (node: GraphNode) => {
    const seconds = Number(
      node.metadata?.media?.duration || node.metadata?.duration || 0,
    );
    if (!seconds) return "";
    const rounded = Math.round(seconds);
    return `${Math.floor(rounded / 60)}:${String(rounded % 60).padStart(2, "0")}`;
  };
  async function createProject(seed = prompt) {
    const title = seed.trim()
      ? seed
          .trim()
          .replace(/[。！？\n][\s\S]*$/, "")
          .slice(0, 42)
      : "未命名创意现场";
    setCreating(true);
    try {
      const value = await api<{ summary: ProjectSummary }>("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Creative-OS": "1" },
        body: JSON.stringify({
          title,
          intent: seed.trim(),
          preferredAgentModel: homeAgentModelKey,
          template: "story",
        }),
      });
      await onRefresh();
      onOpen(value.summary.id);
    } finally {
      setCreating(false);
    }
  }
  const formatBytes = (bytes = 0) =>
    bytes >= 1024 ** 3
      ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
      : bytes >= 1024 ** 2
        ? `${(bytes / 1024 ** 2).toFixed(1)} MB`
        : `${Math.max(0, Math.round(bytes / 1024))} KB`;
  async function patchProject(
    projectId: string,
    patch: Record<string, unknown>,
  ) {
    await api(`/api/v2/projects/${encodeURIComponent(projectId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
      body: JSON.stringify(patch),
    });
    setProjectMenuId("");
    setRenamingProjectId("");
    setConfirmDeleteId("");
    await onRefresh();
  }
  async function saveProjectOrder(targetId: string) {
    if (!draggedProjectId || draggedProjectId === targetId) return;
    const ids = projects.map((project) => project.id);
    const from = ids.indexOf(draggedProjectId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    await api("/api/v2/projects/order", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
      body: JSON.stringify({ ids }),
    });
    setDraggedProjectId("");
    await onRefresh();
  }
  async function renameGlobalAsset(asset: GlobalAsset) {
    const legacyAssetId = String(asset.node.metadata?.legacyAssetId || "");
    if (!legacyAssetId || !assetRenameValue.trim()) return;
    await api(
      `/api/v2/projects/${encodeURIComponent(asset.projectId)}/assets/${encodeURIComponent(legacyAssetId)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
        body: JSON.stringify({ name: assetRenameValue.trim() }),
      },
    );
    setRenamingAssetKey("");
    setAssetMenuKey("");
    await onRefresh();
  }
  async function inspectAssetStorage(asset: GlobalAsset) {
    const legacyAssetId = String(asset.node.metadata?.legacyAssetId || "");
    if (!legacyAssetId) return;
    const result = await api<{ storage: AssetStorage }>(
      `/api/v2/projects/${encodeURIComponent(asset.projectId)}/assets/${encodeURIComponent(legacyAssetId)}`,
    );
    setAssetStorage(result.storage);
    setAssetMenuKey("");
  }
  const displayedProjects = showArchived ? archivedProjects : projects;
  return (
    <main className="home-screen home-v2">
      <nav className="home-nav">
        <div className="brand-mark">
          <span>创</span>
          <div>
            <strong>创意现场 3.0</strong>
            <small>Creative Scene</small>
          </div>
        </div>
        <div className="home-nav-links">
          <button
            className={view === "projects" ? "active" : ""}
            onClick={() => onViewChange("projects")}
          >
            工作空间
          </button>
          <button
            className={view === "assets" ? "active" : ""}
            onClick={() => onViewChange("assets")}
          >
            资产库
          </button>
        </div>
        <div>
          <span className={`core-state ${online ? "online" : ""}`}>
            {loading ? "正在连接" : online ? "核心在线" : "核心离线"}
          </span>
          <button
            className="primary-pill"
            onClick={() => createProject("")}
            disabled={creating}
          >
            新建项目
          </button>
        </div>
      </nav>
      <section className="home-command">
        <small>AI 影像创意现场</small>
        <h1>今天一起创作点什么？</h1>
        <div className="home-prompt-box">
          <textarea
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder="描述你的创意、短片、广告或视觉实验…"
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && prompt.trim()) {
                event.preventDefault();
                createProject();
              }
            }}
          />
          <footer>
            <label className="home-agent-model">
              <i />
              <select
                aria-label="首页 Agent 大语言模型"
                value={homeAgentModelKey}
                onChange={(event) => {
                  setHomeAgentModelKey(event.target.value);
                  window.localStorage.setItem(
                    "creative-scene-agent-model",
                    event.target.value,
                  );
                }}
              >
                {homeAgentModels.map((model) => (
                  <option
                    key={model.key}
                    value={model.key}
                    disabled={!model.available}
                  >
                    {model.label}
                    {model.available ? "" : " · 待配置"}
                  </option>
                ))}
              </select>
              <span>⌄</span>
            </label>
            <div>
              <span>输入后创建独立项目画布</span>
              <button
                onClick={() => createProject()}
                disabled={!prompt.trim() || creating}
                aria-label="创建项目并进入画布"
              >
                ↑
              </button>
            </div>
          </footer>
        </div>
        <div className="home-quick-actions">
          <button
            onClick={() =>
              setPrompt("为一个新品牌短片建立创意方向与三镜头结构")
            }
          >
            品牌短片
          </button>
          <button
            onClick={() =>
              setPrompt("从一个视觉机制出发，建立可测试的 AI 影像实验")
            }
          >
            视觉实验
          </button>
          <button onClick={() => onOpen("quick-lab")}>快速实验室</button>
        </div>
      </section>
      <section className="home-pulse" aria-label="工作空间概况">
        <button
          onClick={() => projects[0] && onOpen(projects[0].id)}
          disabled={!projects.length}
        >
          <small>继续创作</small>
          <strong>{projects[0]?.title || "新建第一个项目"}</strong>
          <span>
            {projects[0]
              ? `${projects[0].assetCount} 个资产 · ${projects[0].takeCount} 个 Take`
              : "从一句创意开始"}
          </span>
        </button>
        <button onClick={() => onViewChange("assets")}>
          <small>资产中枢</small>
          <strong>{assets.length} 个可见素材</strong>
          <span>跨项目检索、重命名与位置追踪</span>
        </button>
        <button onClick={() => onViewChange("assets")}>
          <small>本地文件</small>
          <strong>
            {storage ? formatBytes(storage.physicalBytes) : "正在统计"}
          </strong>
          <span>
            {storage
              ? `${storage.files} 个文件 · 正本/缓存/导出分层`
              : "读取项目库"}
          </span>
        </button>
        <button onClick={() => onOpen("quick-lab")}>
          <small>多模型对比</small>
          <strong>同一 Prompt · 多个平台</strong>
          <span>进入快速实验室，一次提交并排比较</span>
        </button>
      </section>
      <section className="home-library">
        <header>
          <div>
            <button
              className={view === "projects" ? "active" : ""}
              onClick={() => onViewChange("projects")}
            >
              项目
            </button>
            <button
              className={view === "assets" ? "active" : ""}
              onClick={() => onViewChange("assets")}
            >
              资产库
            </button>
          </div>
          <span>
            {view === "projects"
              ? `${projects.length} 个项目${archivedProjects.length ? ` · 回收站 ${archivedProjects.length}` : ""}`
              : `${assets.length} 个跨项目素材`}
          </span>
        </header>
        {view === "projects" ? (
          <>
            <div className="project-library-actions">
              <button
                className={!showArchived ? "active" : ""}
                onClick={() => setShowArchived(false)}
              >
                当前项目
              </button>
              <button
                className={showArchived ? "active" : ""}
                onClick={() => setShowArchived(true)}
              >
                回收站 · {archivedProjects.length}
              </button>
              <span>拖动卡片调整顺序</span>
            </div>
            <div className="project-grid">
              {!showArchived ? (
                <button
                  className="new-project-card"
                  onClick={() => createProject("")}
                >
                  <b>＋</b>
                  <strong>新建项目</strong>
                  <small>从创意或素材开始</small>
                </button>
              ) : null}
              {displayedProjects.map((project, index) => (
                <article
                  className="project-card"
                  key={project.id}
                  draggable={!showArchived}
                  onDragStart={() => setDraggedProjectId(project.id)}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={() => void saveProjectOrder(project.id)}
                >
                  <button
                    className="project-card-open"
                    onClick={() => onOpen(project.id)}
                  >
                    <div className={`project-visual tone-${index % 3}`}>
                      <span>{stageLabels[project.stage] || project.stage}</span>
                      <i>{project.assetCount} assets</i>
                    </div>
                    <div>
                      <h3>{project.title}</h3>
                      <p>
                        {project.shotCount} 镜头 · {project.takeCount} Take
                      </p>
                      <time>
                        {new Date(project.updatedAt).toLocaleString("zh-CN", {
                          month: "numeric",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </time>
                    </div>
                  </button>
                  <button
                    className="card-more"
                    onClick={() => {
                      setProjectMenuId((value) =>
                        value === project.id ? "" : project.id,
                      );
                      setConfirmDeleteId("");
                    }}
                    aria-label={`管理项目 ${project.title}`}
                  >
                    •••
                  </button>
                  {projectMenuId === project.id ? (
                    <div className="card-menu">
                      {showArchived ? (
                        <button
                          onClick={() =>
                            void patchProject(project.id, { archived: false })
                          }
                        >
                          恢复项目
                        </button>
                      ) : (
                        <>
                          <button
                            onClick={() => {
                              setRenamingProjectId(project.id);
                              setRenameValue(project.title);
                            }}
                          >
                            重命名
                          </button>
                          <button
                            className="danger"
                            onClick={() =>
                              confirmDeleteId === project.id
                                ? void patchProject(project.id, {
                                    archived: true,
                                  })
                                : setConfirmDeleteId(project.id)
                            }
                          >
                            {confirmDeleteId === project.id
                              ? "确认移入回收站"
                              : "删除项目"}
                          </button>
                        </>
                      )}
                    </div>
                  ) : null}
                  {renamingProjectId === project.id ? (
                    <div className="inline-rename">
                      <input
                        autoFocus
                        value={renameValue}
                        onChange={(event) => setRenameValue(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter")
                            void patchProject(project.id, {
                              title: renameValue,
                            });
                          if (event.key === "Escape") setRenamingProjectId("");
                        }}
                      />
                      <button
                        onClick={() =>
                          void patchProject(project.id, { title: renameValue })
                        }
                      >
                        保存
                      </button>
                    </div>
                  ) : null}
                </article>
              ))}
            </div>
          </>
        ) : (
          <>
            <div className="asset-library-toolbar">
              <label className="asset-search">
                <span>⌕</span>
                <input
                  aria-label="搜索资产"
                  value={assetQuery}
                  onChange={(event) => setAssetQuery(event.target.value)}
                  placeholder="搜索名称或项目"
                />
              </label>
              <div className="asset-segment" aria-label="资产类型">
                <button
                  className={assetKind === "all" ? "active" : ""}
                  onClick={() => setAssetKind("all")}
                >
                  全部
                </button>
                <button
                  className={assetKind === "image" ? "active" : ""}
                  onClick={() => setAssetKind("image")}
                >
                  图片
                </button>
                <button
                  className={assetKind === "video" ? "active" : ""}
                  onClick={() => setAssetKind("video")}
                >
                  视频
                </button>
              </div>
              <select
                aria-label="生成时间筛选"
                value={assetPeriod}
                onChange={(event) =>
                  setAssetPeriod(event.target.value as typeof assetPeriod)
                }
              >
                <option value="all">全部时间</option>
                <option value="today">今日生成</option>
                <option value="7d">最近 7 天</option>
                <option value="30d">最近 30 天</option>
              </select>
              <select
                aria-label="资产排序"
                value={assetSort}
                onChange={(event) =>
                  setAssetSort(event.target.value as typeof assetSort)
                }
              >
                <option value="newest">按最近生成</option>
                <option value="name">按名称</option>
                <option value="duration">按时长</option>
              </select>
              <div className="asset-view-switch" aria-label="资产显示方式">
                <button
                  className={assetView === "adaptive" ? "active" : ""}
                  onClick={() => setAssetView("adaptive")}
                  title="自适应原始比例"
                  aria-label="自适应原始比例"
                >
                  ◩
                </button>
                <button
                  className={assetView === "large" ? "active" : ""}
                  onClick={() => setAssetView("large")}
                  title="大缩略图"
                >
                  ▦
                </button>
                <button
                  className={assetView === "compact" ? "active" : ""}
                  onClick={() => setAssetView("compact")}
                  title="小缩略图"
                >
                  ▥
                </button>
                <button
                  className={assetView === "list" ? "active" : ""}
                  onClick={() => setAssetView("list")}
                  title="列表"
                >
                  ☷
                </button>
              </div>
            </div>
            <div className="asset-result-summary">
              <span>{filteredAssets.length} 个结果</span>
              <small>
                {assetKind === "image"
                  ? "仅图片"
                  : assetKind === "video"
                    ? "仅视频"
                    : "图片与视频"}
              </small>
            </div>
            <div className="global-asset-grid" data-view={assetView}>
              {filteredAssets.length ? (
                filteredAssets.map((asset) => {
                  const { projectId, projectTitle, node } = asset;
                  const key = `${projectId}:${node.id}`;
                  const canManage = Boolean(node.metadata?.legacyAssetId);
                  return (
                    <article key={key}>
                      <button
                        className="asset-open"
                        onClick={() => onOpen(projectId)}
                      >
                        <div>
                          <LibraryMedia node={node} projectId={projectId} />
                          <em>
                            {node.mediaKind === "video"
                              ? assetDurationLabel(node) || "视频"
                              : "图片"}
                          </em>
                        </div>
                        <section>
                          <strong>{node.title}</strong>
                          <span>{projectTitle}</span>
                        </section>
                      </button>
                      {canManage ? (
                        <button
                          className="card-more"
                          onClick={() =>
                            setAssetMenuKey((value) =>
                              value === key ? "" : key,
                            )
                          }
                          aria-label={`管理资产 ${node.title}`}
                        >
                          •••
                        </button>
                      ) : null}
                      {assetMenuKey === key ? (
                        <div className="card-menu">
                          <button
                            onClick={() => {
                              setRenamingAssetKey(key);
                              setAssetRenameValue(node.title);
                            }}
                          >
                            重命名
                          </button>
                          <button
                            onClick={() => void inspectAssetStorage(asset)}
                          >
                            文件位置与份数
                          </button>
                        </div>
                      ) : null}
                      {renamingAssetKey === key ? (
                        <div className="inline-rename asset-inline-rename">
                          <input
                            autoFocus
                            value={assetRenameValue}
                            onChange={(event) =>
                              setAssetRenameValue(event.target.value)
                            }
                            onKeyDown={(event) => {
                              if (event.key === "Enter")
                                void renameGlobalAsset(asset);
                              if (event.key === "Escape")
                                setRenamingAssetKey("");
                            }}
                          />
                          <button onClick={() => void renameGlobalAsset(asset)}>
                            保存
                          </button>
                        </div>
                      ) : null}
                    </article>
                  );
                })
              ) : (
                <p className="asset-empty">当前筛选条件下没有素材。</p>
              )}
            </div>
          </>
        )}
      </section>
      {assetStorage ? (
        <div className="storage-dialog" onClick={() => setAssetStorage(null)}>
          <section onClick={(event) => event.stopPropagation()}>
            <header>
              <div>
                <small>LOCAL ASSET</small>
                <h2>{assetStorage.name}</h2>
              </div>
              <button onClick={() => setAssetStorage(null)}>×</button>
            </header>
            <dl>
              <div>
                <dt>项目内正本</dt>
                <dd>{assetStorage.relativePath}</dd>
              </div>
              <div>
                <dt>Mac 位置</dt>
                <dd>{assetStorage.absolutePath}</dd>
              </div>
              <div>
                <dt>大小</dt>
                <dd>{formatBytes(assetStorage.size)}</dd>
              </div>
              <div>
                <dt>内容哈希</dt>
                <dd>{assetStorage.sha256 || "未记录"}</dd>
              </div>
              <div>
                <dt>同内容资产记录</dt>
                <dd>{assetStorage.sameHashRecords} 条</dd>
              </div>
              <div>
                <dt>物理链接</dt>
                <dd>{assetStorage.hardLinkCount} 个路径共享同一份磁盘数据</dd>
              </div>
              <div>
                <dt>来源</dt>
                <dd>{assetStorage.source}</dd>
              </div>
            </dl>
            <p>
              画布只读取项目内正本。平台运行缓存位于 runs，粗剪工作文件位于
              roughcut，交付副本位于
              exports；新跨项目复用优先使用硬链接，减少重复占用。
            </p>
          </section>
        </div>
      ) : null}
    </main>
  );
}

function CanvasWorkspace({
  projectId,
  panel,
  onPanelChange,
  onBack,
}: {
  projectId: string;
  panel: DockPanel;
  onPanelChange: (panel: DockPanel) => void;
  onBack: () => void;
}) {
  const [graph, setGraph] = useState<GraphPayload | null>(null);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [agentModels, setAgentModels] = useState<AgentModel[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [browserCompanion, setBrowserCompanion] = useState<{
    connected: boolean;
    version?: string;
    lastSeen?: string;
  }>({ connected: false });
  const [dockWidth, setDockWidth] = useState(420);
  const [flowNodes, setFlowNodes] = useState<Node[]>([]);
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [viewMode, setViewMode] = useState<"production" | "all">("production");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [contextIds, setContextIds] = useState<string[]>([]);
  const [actionIntent, setActionIntent] = useState<GenerationIntent | null>(
    null,
  );
  const [drafts, setDrafts] = useState<GeneratorDraft[]>([]);
  const [draftEdges, setDraftEdges] = useState<GraphEdge[]>([]);
  const [hiddenEdgeIds, setHiddenEdgeIds] = useState<string[]>([]);
  const [nodeGroups, setNodeGroups] = useState<Record<string, string[]>>({});
  const [activeDraftId, setActiveDraftId] = useState("");
  const [connectionMenu, setConnectionMenu] =
    useState<ConnectionMenuState | null>(null);
  const [flowInstance, setFlowInstance] = useState<any>(null);
  const [canvasViewport, setCanvasViewport] = useState({ x: 0, y: 0, zoom: 1 });
  const [semanticZoom, setSemanticZoom] = useState<"overview" | "summary" | "detail">("detail");
  const [commandOpen, setCommandOpen] = useState(false);
  const [composerPinned, setComposerPinned] = useState(false);
  const [preview, setPreview] = useState<GraphNode | null>(null);
  const [comparison, setComparison] = useState<MediaComparison | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [workspaceSurface, setWorkspaceSurface] = useState<"canvas" | "storyboard">("canvas");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saveState, setSaveState] = useState<
    "loading" | "saved" | "saving" | "error"
  >("loading");
  useEffect(() => {
    try {
      setHiddenEdgeIds(
        JSON.parse(
          window.localStorage.getItem(
            `creative-scene-hidden-edges:${projectId}`,
          ) || "[]",
        ),
      );
    } catch {
      setHiddenEdgeIds([]);
    }
  }, [projectId]);
  useEffect(() => {
    window.localStorage.setItem(
      `creative-scene-hidden-edges:${projectId}`,
      JSON.stringify(hiddenEdgeIds),
    );
  }, [projectId, hiddenEdgeIds]);
  useEffect(() => {
    try {
      setNodeGroups(
        JSON.parse(
          window.localStorage.getItem(`creative-scene-groups:${projectId}`) ||
            "{}",
        ),
      );
    } catch {
      setNodeGroups({});
    }
  }, [projectId]);
  useEffect(() => {
    window.localStorage.setItem(
      `creative-scene-groups:${projectId}`,
      JSON.stringify(nodeGroups),
    );
  }, [projectId, nodeGroups]);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [savingLayout, setSavingLayout] = useState(false);
  const [railPanel, setRailPanel] = useState<
    "" | "search" | "assets" | "tasks"
  >("");
  const [expandedTaskId, setExpandedTaskId] = useState("");
  const [addMenu, setAddMenu] = useState<{ x: number; y: number } | null>(null);
  const [uploadState, setUploadState] = useState<{
    active: boolean;
    completed: number;
    total: number;
    percent: number;
  }>({ active: false, completed: 0, total: 0, percent: 0 });
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const lastCanvasPointRef = useRef<{ x: number; y: number } | null>(null);
  const focusedProjectRef = useRef("");
  const arrangedProjectRef = useRef(new Set<string>());
  const flowNodesRef = useRef<Node[]>([]);
  const canvasViewportRafRef = useRef<number | null>(null);
  const pendingViewportRef = useRef({ x: 0, y: 0, zoom: 1 });
  const taskPollFingerprintRef = useRef("");
  const taskPollDelayRef = useRef(2000);
  const positionSaveTimerRef = useRef<number | null>(null);
  const pendingPositionsRef = useRef(
    new Map<
      string,
      { id: string; x: number; y: number; width: number; height: number }
    >(),
  );
  const settlingDraftsRef = useRef(new Set<string>());
  const hasUserMovedRef = useRef(false);
  const undoLayoutsRef = useRef<
    Array<Record<string, { x: number; y: number }>>
  >([]);
  const redoLayoutsRef = useRef<
    Array<Record<string, { x: number; y: number }>>
  >([]);

  useEffect(() => {
    const stored = Number(
      window.localStorage.getItem("creative-scene-dock-width"),
    );
    if (Number.isFinite(stored))
      setDockWidth(Math.min(720, Math.max(360, stored)));
  }, []);

  function startDockResize(event: React.PointerEvent<HTMLDivElement>) {
    if (window.innerWidth <= 834) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = dockWidth;
    const move = (pointer: PointerEvent) => {
      const available = Math.max(360, window.innerWidth - 520);
      setDockWidth(
        Math.min(
          720,
          available,
          Math.max(360, startWidth + startX - pointer.clientX),
        ),
      );
    };
    const finish = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      document.body.classList.remove("resizing-dock");
      setDockWidth((current) => {
        window.localStorage.setItem(
          "creative-scene-dock-width",
          String(current),
        );
        return current;
      });
    };
    document.body.classList.add("resizing-dock");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish, { once: true });
  }

  const commitViewport = useCallback((viewport: { x: number; y: number; zoom: number }) => {
    setCanvasViewport(viewport);
    const nextLevel = viewport.zoom < 0.36 ? "overview" : viewport.zoom < 0.76 ? "summary" : "detail";
    setSemanticZoom((current) => current === nextLevel ? current : nextLevel);
  }, []);

  const updateViewport = useCallback((viewport: { x: number; y: number; zoom: number }) => {
    pendingViewportRef.current = viewport;
    if (canvasViewportRafRef.current !== null) return;
    canvasViewportRafRef.current = window.requestAnimationFrame(() => {
      canvasViewportRafRef.current = null;
      commitViewport(pendingViewportRef.current);
    });
  }, [commitViewport]);

  useEffect(() => () => {
    if (canvasViewportRafRef.current !== null) window.cancelAnimationFrame(canvasViewportRafRef.current);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen((current) => !current);
      } else if (event.key === "Escape") {
        setCommandOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const loadGraph = useCallback(async () => {
    setSaveState((current) => (current === "saved" ? current : "loading"));
    try {
      const [value, health] = await Promise.all([
        api<{ graph: GraphPayload }>(
          `/api/v2/projects/${encodeURIComponent(projectId)}/graph`,
        ),
        api<{
          browserCompanion?: {
            connected: boolean;
            version?: string;
            lastSeen?: string;
          };
        }>("/api/v2/health"),
      ]);
      setGraph(value.graph);
      setBrowserCompanion(health.browserCompanion || { connected: false });
      setSaveState("saved");
      return value.graph;
    } catch (cause) {
      setSaveState("error");
      throw cause;
    }
  }, [projectId]);
  const selectNode = useCallback((id: string, additive = false) => {
    setSelectedIds((current) => {
      if (!additive && current.length === 1 && current[0] === id)
        return current;
      return additive
        ? current.includes(id)
          ? current.filter((item) => item !== id)
          : [...current, id]
        : [id];
    });
  }, []);
  const openGeneratorForNode = useCallback(
    (node: GraphNode, operation: "image" | "video" | "editor") => {
      const kind: "image" | "video" = operation === "video" ? "video" : "image";
      const compatible = models.filter((model) => model.kind === kind);
      const preferred =
        compatible.find(
          (model) =>
            model.key ===
            (kind === "video" ? "dreamina:seedance2.5" : "dreamina:5.0Pro"),
        ) || compatible[0];
      const id = `draft:${Date.now().toString(36)}`;
      const title =
        operation === "video"
          ? "视频生成"
          : operation === "editor"
            ? "图片编辑器"
            : "图片生成";
      const prompt =
        operation === "video"
          ? `以 @${node.title} 作为首帧。保持主体、构图和场景连续，补充镜头运动、主体动作与时间变化：`
          : operation === "editor"
            ? `编辑 @${node.title}。保留未指定区域，只修改以下内容：`
            : `引用 @${node.title} 生成新画面。保留需要延续的主体和视觉关系：`;
      const draft: GeneratorDraft = {
        id,
        sourceIds: [node.id],
        kind,
        operation,
        title,
        prompt,
        modelKey: preferred?.key || "",
        modelKeys: preferred?.key ? [preferred.key] : [],
        ratio: defaultRatio(preferred),
        quality: preferred?.qualities[0] || "",
        duration: defaultDuration(preferred),
        count: 1,
        position: {
          x: node.position.x + Math.max(360, node.size?.width || 300),
          y: node.position.y,
        },
        status: "idle",
      };
      setDrafts((current) => [...current, draft]);
      setDraftEdges((current) => [
        ...current,
        {
          id: `edge:${node.id}:${id}`,
          source: node.id,
          target: id,
          predicate: "references",
        },
      ]);
      setActiveDraftId(id);
    },
    [models],
  );
  const handleNodeAction = useCallback(
    (node: GraphNode, action: NodeAction) => {
      if (action === "preview") {
        setPreview(node);
        return;
      }
      if (action === "inspect") {
        onPanelChange("inspect");
        return;
      }
      if (action === "set-main") {
        void api<{ graph: GraphPayload }>(
          `/api/v2/projects/${encodeURIComponent(projectId)}/graph/nodes/${encodeURIComponent(node.id)}/main`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Creative-OS": "2",
            },
            body: "{}",
          },
        )
          .then(({ graph: nextGraph }) => {
            setGraph(nextGraph);
            setNotice(
              node.metadata?.legacyShotId
                ? "已选为镜头主 Take，并进入审片/粗剪关系链"
                : "已设为资产主版本，镜头引用将继续指向该资产对象",
            );
          })
          .catch((cause: any) => setError(cause.message));
        return;
      }
      if (action === "image-upscale") {
        const assetId = String(node.metadata?.legacyAssetId || "");
        if (!assetId) {
          setError("当前图片还没有可用于高清放大的本地资产");
          return;
        }
        setError("");
        setNotice("正在提交即梦 4K 高清放大，原图会保留…");
        void api<{ job: { id: string } }>(
          `/api/projects/${encodeURIComponent(projectId)}/image-upscale-jobs`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Creative-OS": "1",
            },
            body: JSON.stringify({ assetId, resolution: "4k" }),
          },
        )
          .then(async () => {
            setNotice("即梦 4K 高清放大已提交；完成后会自动下载并作为新资产回填");
            await loadGraph();
          })
          .catch((cause: any) => setError(cause.message));
        return;
      }
      if (action === "compare-upscale") {
        const sourceAssetIds = [
          ...(node.metadata?.metadata?.sourceAssetIds || []),
          ...(node.metadata?.sourceAssetIds || []),
        ].map(String);
        const originalFromMetadata = graph?.nodes.find((candidate) =>
          sourceAssetIds.includes(String(candidate.metadata?.legacyAssetId || "")),
        );
        const originalFromRelation = graph?.edges
          .filter(
            (edge) =>
              edge.source === node.id && edge.predicate === "derived-from",
          )
          .map((edge) => graph.nodes.find((candidate) => candidate.id === edge.target))
          .find(
            (candidate): candidate is GraphNode =>
              Boolean(candidate?.filePath && candidate.mediaKind === "image"),
          );
        const original = originalFromMetadata || originalFromRelation;
        if (!original) {
          setError("没有找到这张 4K 图片对应的原图，无法建立对比");
          return;
        }
        setError("");
        setComparison({
          left: original,
          right: node,
          leftLabel: "原图",
          rightLabel: "4K 放大",
          title: `${node.title} · 4K 对比`,
        });
        return;
      }
      openGeneratorForNode(
        node,
        action === "image-to-video" || action === "shot-video"
          ? "video"
          : "image",
      );
    },
    [projectId, openGeneratorForNode, onPanelChange, loadGraph, graph],
  );
  const updateDraft = useCallback(
    (id: string, patch: Partial<GeneratorDraft>) =>
      setDrafts((current) =>
        current.map((draft) =>
          draft.id === id ? { ...draft, ...patch } : draft,
        ),
      ),
    [],
  );
  const setNodeVisibility = useCallback(
    async (ids: string[], collapsed: boolean) => {
      if (!ids.length) return;
      setGraph((current) =>
        current
          ? {
              ...current,
              nodes: current.nodes.map((node) =>
                ids.includes(node.id) ? { ...node, collapsed } : node,
              ),
            }
          : current,
      );
      try {
        const value = await api<{ graph: GraphPayload }>(
          `/api/v2/projects/${encodeURIComponent(projectId)}/graph/visibility`,
          {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              "X-Creative-OS": "2",
            },
            body: JSON.stringify({ ids, collapsed }),
          },
        );
        setGraph(value.graph);
        setNotice(
          collapsed ? "已从画布隐藏 · 原文件和关系仍保留" : "已恢复到画布",
        );
      } catch (cause: any) {
        setError(cause.message);
        await loadGraph();
      }
    },
    [projectId, loadGraph],
  );
  const hideNode = useCallback(
    (id: string) => {
      void setNodeVisibility([id], true);
    },
    [setNodeVisibility],
  );
  const removeDraft = useCallback((id: string) => {
    setDrafts((current) => current.filter((draft) => draft.id !== id));
    setDraftEdges((current) =>
      current.filter((edge) => edge.source !== id && edge.target !== id),
    );
    setActiveDraftId((current) => (current === id ? "" : current));
  }, []);
  const addDraftSource = useCallback(
    (draftId: string, sourceId: string) => {
      if (!graph) return;
      const source = graph.nodes.find((node) => node.id === sourceId);
      const draft = drafts.find((item) => item.id === draftId);
      if (
        !source ||
        !draft ||
        source.mediaKind !== "image" ||
        !source.filePath
      ) {
        setError("只有带真实本地文件的图片节点可以作为生成参考");
        return;
      }
      if (draft.sourceIds.includes(sourceId)) {
        setActiveDraftId(draftId);
        return;
      }
      const model = models.find((item) => item.key === draft.modelKey);
      const limit = modelReferenceLimit(model);
      const currentCount = draft.sourceIds
        .map((id) => graph.nodes.find((node) => node.id === id))
        .filter((node) => node?.mediaKind === "image" && node.filePath).length;
      if (limit !== null && currentCount >= limit) {
        setError(`${model?.label || "当前模型"} 最多支持 ${limit} 张参考图`);
        setActiveDraftId(draftId);
        return;
      }
      setDrafts((current) =>
        current.map((item) =>
          item.id === draftId
            ? { ...item, sourceIds: [...item.sourceIds, sourceId] }
            : item,
        ),
      );
      setDraftEdges((current) =>
        current.some(
          (edge) => edge.source === sourceId && edge.target === draftId,
        )
          ? current
          : [
              ...current,
              {
                id: `edge:${sourceId}:${draftId}`,
                source: sourceId,
                target: draftId,
                predicate: "references",
              },
            ],
      );
      setActiveDraftId(draftId);
      setNotice(`已加入第 ${currentCount + 1} 张参考图`);
    },
    [graph, drafts, models],
  );
  const removeDraftSource = useCallback((draftId: string, sourceId: string) => {
    setDrafts((current) =>
      current.map((draft) =>
        draft.id === draftId
          ? {
              ...draft,
              sourceIds: draft.sourceIds.filter((id) => id !== sourceId),
            }
          : draft,
      ),
    );
    setDraftEdges((current) =>
      current.filter(
        (edge) => !(edge.source === sourceId && edge.target === draftId),
      ),
    );
  }, []);
  const advanceDraft = useCallback(
    async (draft: GeneratorDraft) => {
      if (!graph || !draft.prompt.trim()) return;
      const sources = draft.sourceIds
        .map((id) => graph.nodes.find((node) => node.id === id))
        .filter(Boolean) as GraphNode[];
      const source = sources[0];
      const targetShot = sources.find((node) => node.type === "shot");
      const referenceSources = sources.filter(
        (node) => node.mediaKind === "image" && node.filePath,
      );
      const selectedModelKeys = draft.modelKeys?.length
        ? draft.modelKeys
        : [draft.modelKey].filter(Boolean);
      const selectedModels = selectedModelKeys
        .map((key) => models.find((item) => item.key === key))
        .filter((model): model is ModelOption => Boolean(model));
      const model = selectedModels[0];
      if (!model || selectedModels.length !== selectedModelKeys.length) {
        setError("当前生成节点没有可用模型");
        return;
      }
      const incompatibleReferenceModel = selectedModels.find((item) => {
        const limit = modelReferenceLimit(item);
        return limit !== null && referenceSources.length > limit;
      });
      if (incompatibleReferenceModel) {
        setError(
          `${incompatibleReferenceModel.label} 最多支持 ${modelReferenceLimit(incompatibleReferenceModel)} 张参考图`,
        );
        return;
      }
      try {
        if (draft.status === "awaiting-confirmation" && draft.taskId) {
          updateDraft(draft.id, { status: "submitting", error: "" });
          await api(
            `/api/v2/projects/${encodeURIComponent(projectId)}/task-plans/${encodeURIComponent(draft.taskId)}/confirm`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Creative-OS": "2",
              },
              body: "{}",
            },
          );
          updateDraft(draft.id, { status: "submitted" });
          setNotice(
            model.execution === "browser-member"
              ? "海螺任务已交给 2.0 浏览器伴侣，正在自动上传并提交"
              : `${providerLabel(model.provider)} · ${model.label} 已确认并提交，结果会自动回到画布`,
          );
          await loadGraph();
          return;
        }
        updateDraft(draft.id, {
          status: "validating",
          error: "",
          taskId: undefined,
          taskIds: undefined,
        });
        const body = {
          operation: draft.kind,
          modelKey: model.key,
          prompt: draft.prompt.trim(),
          context: sources.map((node) => node.id),
          requiresReferenceFiles: referenceSources.length > 0,
          mode: "manual",
          budgetCap: 0,
          allowedPlatforms: [model.provider],
          allowedModels: [model.key],
          autoExecute: false,
          quality: draft.quality,
          aspectRatio: draft.ratio,
          targetShotId: targetShot?.metadata?.legacyShotId || null,
          autoCreateShot: draft.kind === "video" && !targetShot,
          shotTitle:
            sources.length > 1
              ? `${sources
                  .slice(0, 2)
                  .map((node) => node.title)
                  .join(" + ")} · 融合镜头`
              : source
                ? `${source.title} · 动态镜头`
                : "素材实验镜头",
          duration: draft.duration,
          count: draft.kind === "image" ? draft.count : 1,
          skillId: null,
        };
        if (selectedModels.length > 1) {
          updateDraft(draft.id, { status: "submitting" });
          const batch = await api<{
            batchId: string;
            tasks: Array<{ ok: boolean; task?: AgentTask; error?: string }>;
          }>(`/api/v2/projects/${encodeURIComponent(projectId)}/task-batches`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Creative-OS": "2",
            },
            body: JSON.stringify({
              ...body,
              requests: selectedModels.map((item) => ({
                modelKey: item.key,
                quality: item.qualities.includes(draft.quality)
                  ? draft.quality
                  : item.qualities[0] || "",
                aspectRatio: item.ratios.includes(draft.ratio)
                  ? draft.ratio
                  : defaultRatio(item),
                duration: durationOptions(item).includes(draft.duration)
                  ? draft.duration
                  : defaultDuration(item),
                count: draft.kind === "image" ? draft.count : 1,
              })),
            }),
          });
          const taskIds = batch.tasks
            .map((item) => item.task?.id)
            .filter((id): id is string => Boolean(id));
          const failures = batch.tasks.filter((item) => !item.ok);
          updateDraft(draft.id, {
            status: failures.length === batch.tasks.length ? "failed" : "submitted",
            taskId: taskIds[0],
            taskIds,
            error: failures.length
              ? `${failures.length} 个模型提交失败，其余任务继续运行`
              : "",
          });
          setNotice(
            failures.length
              ? `${selectedModels.length - failures.length}/${selectedModels.length} 个模型已提交`
              : `${selectedModels.length} 个模型已同时提交，结果会分别回到画布`,
          );
          await loadGraph();
          return;
        }
        const created = await api<{ task: AgentTask }>(
          `/api/v2/projects/${encodeURIComponent(projectId)}/task-plans`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Creative-OS": "2",
            },
            body: JSON.stringify(body),
          },
        );
        updateDraft(draft.id, {
          status: "submitting",
          taskId: created.task.id,
        });
        await api(
          `/api/v2/projects/${encodeURIComponent(projectId)}/task-plans/${encodeURIComponent(created.task.id)}/confirm`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Creative-OS": "2",
            },
            body: "{}",
          },
        );
        updateDraft(draft.id, { status: "submitted", taskId: created.task.id });
        setNotice(
          model.execution === "browser-member"
            ? "海螺任务已交给 2.0 浏览器伴侣，正在自动上传、填参并提交"
            : `${providerLabel(model.provider)} · ${model.label} 已提交，结果会替换当前空节点`,
        );
        await loadGraph();
      } catch (cause: any) {
        updateDraft(draft.id, { status: "failed", error: cause.message });
        setError(cause.message);
        await loadGraph().catch(() => undefined);
      }
    },
    [graph, models, projectId, loadGraph, updateDraft],
  );
  const importManualMemberResult = useCallback(
    async (draft: GeneratorDraft, task: AgentTask, file: File) => {
      const jobId = String(
        task.result?.job?.id || task.result?.jobs?.[0]?.id || "",
      );
      if (!jobId) {
        setError("海螺会员任务缺少本地 Job ID");
        return;
      }
      updateDraft(draft.id, { status: "submitting", error: "" });
      try {
        await api(
          `/api/projects/${encodeURIComponent(projectId)}/generation-jobs/${encodeURIComponent(jobId)}/manual-member-result?name=${encodeURIComponent(file.name)}`,
          {
            method: "POST",
            headers: {
              "Content-Type": file.type || "application/octet-stream",
              "X-Creative-OS": "1",
            },
            body: file,
          },
        );
        updateDraft(draft.id, { status: "submitted" });
        setNotice("海螺结果已导回、入库并建立关系，正在替换当前空节点");
        await loadGraph();
      } catch (cause: any) {
        updateDraft(draft.id, { status: "failed", error: cause.message });
        setError(cause.message);
      }
    },
    [projectId, loadGraph, updateDraft],
  );
  const createDraftFromMenu = useCallback(
    (operation: "text" | "image" | "video" | "editor" | "3d") => {
      if (!connectionMenu || !graph) return;
      const source = graph.nodes.find(
        (node) => node.id === connectionMenu.sourceId,
      );
      if (!source) return;
      if (operation === "3d") {
        setNotice("3D 世界仍在评估，暂不进入生产链");
        return;
      }
      if (operation === "text") {
        setContextIds((current) =>
          current.includes(source.id) ? current : [...current, source.id],
        );
        onPanelChange("agent");
        setConnectionMenu(null);
        setNotice("已引用该节点，请在 Agent 中输入文本任务");
        return;
      }
      const kind: "image" | "video" = operation === "video" ? "video" : "image";
      const compatible = models.filter((model) => model.kind === kind);
      const preferred =
        compatible.find(
          (model) =>
            model.key ===
            (kind === "video" ? "dreamina:seedance2.5" : "dreamina:5.0Pro"),
        ) || compatible[0];
      const id = `draft:${Date.now().toString(36)}`;
      const title =
        operation === "video"
          ? "视频生成"
          : operation === "editor"
            ? "图片编辑器"
            : "图片生成";
      const prompt =
        operation === "video"
          ? `以 @${source.title} 作为首帧。保持主体、构图和场景连续，补充镜头运动、主体动作与时间变化：`
          : operation === "editor"
            ? `编辑 @${source.title}。保留未指定区域，只修改以下内容：`
            : `引用 @${source.title} 生成新画面。保留需要延续的主体和视觉关系：`;
      const draft: GeneratorDraft = {
        id,
        sourceIds: [source.id],
        kind,
        operation,
        title,
        prompt,
        modelKey: preferred?.key || "",
        modelKeys: preferred?.key ? [preferred.key] : [],
        ratio: defaultRatio(preferred),
        quality: preferred?.qualities[0] || "",
        duration: defaultDuration(preferred),
        count: 1,
        position: connectionMenu.position,
      };
      setDrafts((current) => [...current, draft]);
      setDraftEdges((current) => [
        ...current,
        {
          id: `edge:${source.id}:${id}`,
          source: source.id,
          target: id,
          predicate: "references",
        },
      ]);
      setActiveDraftId(id);
      setConnectionMenu(null);
    },
    [connectionMenu, graph, models, onPanelChange],
  );
  const handleConnectEnd = useCallback(
    (event: any, connectionState: any) => {
      if (
        connectionState?.isValid ||
        !connectionState?.fromNode ||
        !flowInstance
      )
        return;
      const target = event.target as Element | null;
      if (
        !target?.closest?.(".react-flow") ||
        target.closest?.(".react-flow__node")
      )
        return;
      const pointer = event.changedTouches?.[0] || event;
      const position = flowInstance.screenToFlowPosition({
        x: pointer.clientX,
        y: pointer.clientY,
      });
      const source = graph?.nodes.find(
        (node) => node.id === connectionState.fromNode.id,
      );
      if (
        !source ||
        !(
          (source.mediaKind === "image" && source.filePath) ||
          source.type === "shot"
        )
      ) {
        setNotice("请从图片或镜头节点右侧的 ＋ 拖出");
        return;
      }
      const nextMenu = {
        sourceId: source.id,
        screen: {
          x: Math.min(pointer.clientX + 12, window.innerWidth - 330),
          y: Math.min(pointer.clientY + 12, window.innerHeight - 390),
        },
        position: { x: position.x - 18, y: position.y - 24 },
      };
      window.setTimeout(() => setConnectionMenu(nextMenu), 0);
    },
    [flowInstance, graph],
  );
  const connectNodes = useCallback(
    async (connection: any) => {
      if (
        !connection.source ||
        !connection.target ||
        connection.source === connection.target
      )
        return;
      if (String(connection.target).startsWith("draft:")) {
        addDraftSource(connection.target, connection.source);
        return;
      }
      try {
        const value = await api<{ graph: GraphPayload }>(
          `/api/v2/projects/${encodeURIComponent(projectId)}/graph/relations`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Creative-OS": "2",
            },
            body: JSON.stringify({
              sourceId: connection.target,
              targetId: connection.source,
              predicate: "references",
            }),
          },
        );
        setGraph(value.graph);
        setNotice("已建立节点引用关系");
      } catch (cause: any) {
        setError(cause.message);
      }
    },
    [projectId, addDraftSource],
  );
  useEffect(() => {
    Promise.all([
      loadGraph(),
      api<{ models: ModelOption[] }>("/api/models"),
      api<{ skills: Skill[] }>("/api/skills"),
      api<{ models: AgentModel[] }>("/api/v2/agent-models"),
    ])
      .then(([, modelValue, skillValue, agentValue]) => {
        setModels(modelValue.models);
        setSkills(skillValue.skills);
        setAgentModels(agentValue.models);
      })
      .catch((cause) => setError(cause.message));
  }, [loadGraph]);
  useEffect(() => {
    const active =
      graph?.tasks.some((task) =>
        ["preparing-files", "submitted", "generating"].includes(task.status),
      ) ||
      graph?.nodes.some(
        (node) =>
          node.type === "generation-task" &&
          node.metadata?.mode === "cli" &&
          ["ready", "uploading", "submitted", "rendering", "downloaded"].includes(
            node.status,
          ),
      );
    if (!active) return;
    let cancelled = false;
    let timer = 0;
    const poll = async () => {
      try {
        const next = await loadGraph();
        const fingerprint = (next.tasks || []).map((task) => `${task.id}:${task.status}:${task.updated_at || ""}`).join("|");
        taskPollDelayRef.current = fingerprint && fingerprint === taskPollFingerprintRef.current
          ? Math.min(10_000, Math.round(taskPollDelayRef.current * 1.6))
          : 2_000;
        taskPollFingerprintRef.current = fingerprint;
      } catch (cause: any) {
        taskPollDelayRef.current = Math.min(12_000, Math.round(taskPollDelayRef.current * 1.8));
        setError(cause.message);
      }
      if (!cancelled) timer = window.setTimeout(poll, document.hidden ? 12_000 : taskPollDelayRef.current);
    };
    timer = window.setTimeout(poll, document.hidden ? 12_000 : taskPollDelayRef.current);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [Boolean(graph?.tasks.some((task) => ["preparing-files", "submitted", "generating"].includes(task.status))), loadGraph]);

  useEffect(() => {
    if (!graph) return;
    for (const draft of drafts) {
      if (!draft.taskId || settlingDraftsRef.current.has(draft.id)) continue;
      const task = graph.tasks.find((item) => item.id === draft.taskId);
      if (!task) continue;
      if (task.status === "failed") {
        const nextError = task.error || "平台任务失败";
        if (draft.status !== "failed" || draft.error !== nextError)
          updateDraft(draft.id, { status: "failed", error: nextError });
        continue;
      }
      if (task.status !== "complete") continue;
      const taskJobs = [
        ...(task.result?.jobs || []),
        ...(task.result?.job ? [task.result.job] : []),
      ]
        .map((item: any) => String(item?.id || ""))
        .filter(Boolean);
      const jobNodeIds = graph.nodes
        .filter(
          (node) =>
            node.type === "generation-task" &&
            taskJobs.includes(String(node.metadata?.id || "")),
        )
        .map((node) => node.id);
      const resultIds = [
        ...new Set(
          graph.edges
            .filter(
              (edge) =>
                edge.predicate === "generated-by" &&
                jobNodeIds.includes(edge.target),
            )
            .map((edge) => edge.source),
        ),
      ];
      if (!resultIds.length) continue;
      settlingDraftsRef.current.add(draft.id);
      const positions = resultIds.map((id, index) => ({
        id,
        x: draft.position.x + index * 32,
        y: draft.position.y + index * 32,
        width: draft.kind === "video" ? 320 : 360,
        height: draft.kind === "video" ? 260 : 300,
      }));
      void api<{ graph: GraphPayload }>(
        `/api/v2/projects/${encodeURIComponent(projectId)}/graph`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
          body: JSON.stringify({ positions }),
        },
      )
        .then(({ graph: nextGraph }) => {
          setGraph(nextGraph);
          removeDraft(draft.id);
          setNotice("生成结果已替换空节点，并保留输入关系");
        })
        .catch((cause: any) => {
          settlingDraftsRef.current.delete(draft.id);
          setError(`结果节点定位失败：${cause.message}`);
        });
    }
  }, [graph, drafts, projectId, removeDraft, updateDraft]);

  useEffect(() => {
    if (!graph) return;
    const productionTypes = new Set([
      "shot",
      "video-take",
      "rough-cut",
      "release-package",
    ]);
    const candidateNodes = graph.nodes.filter(
      (node) =>
        !node.collapsed &&
        (viewMode === "all" ||
          Boolean(node.filePath) ||
          productionTypes.has(node.type)) &&
        node.type !== "generation-task" &&
        node.type !== "skill-run" &&
        !(viewMode === "production" && node.type === "shot") &&
        (typeFilter === "all" || node.type === typeFilter) &&
        (!query ||
          (node.title + node.summary + node.type + node.model)
            .toLowerCase()
            .includes(query.toLowerCase())),
    );
    const semanticTakePaths = new Set(
      candidateNodes
        .filter(
          (node) =>
            node.mediaKind === "video" &&
            node.filePath &&
            node.metadata?.legacyShotId,
        )
        .map((node) => node.filePath),
    );
    const visible = candidateNodes.filter(
      (node) =>
        !(
          node.mediaKind === "video" &&
          node.filePath &&
          node.metadata?.legacyAssetId &&
          !node.metadata?.legacyShotId &&
          semanticTakePaths.has(node.filePath)
        ),
    );
    const visibleIds = new Set(visible.map((node) => node.id));
    const laneNodes: Node[] =
      viewMode === "all"
        ? graph.stages.map((stage, index) => ({
            id: `lane:${stage}`,
            type: "stageLane",
            position: { x: index * 390, y: 0 },
            data: {
              label: stageLabels[stage] || stage,
              index,
              count: visible.filter((node) => node.stage === stage).length,
            },
            selectable: false,
            draggable: false,
            connectable: false,
            style: {
              width: 350,
              height: Math.max(
                760,
                160 +
                  visible.filter((node) => node.stage === stage).length * 238,
              ),
              zIndex: -1,
            },
          }))
        : [];
    const production: Node[] = visible.map((node) => ({
      id: node.id,
      type: "production",
      position: node.position,
      data: {
        node,
        projectId,
        onAction: handleNodeAction,
        onHide: hideNode,
        groupId: Object.entries(nodeGroups).find(([, ids]) =>
          ids.includes(node.id),
        )?.[0],
      },
      style: {
        width: node.mediaKind
          ? Math.max(250, node.size?.width || 300)
          : Math.min(300, node.size?.width || 280),
        minHeight: node.mediaKind ? 120 : 92,
        zIndex: 2,
      },
    }));
    const generators: Node[] = drafts.map((draft) => ({
      id: draft.id,
      type: "generatorDraft",
      position: draft.position,
      data: {
        draft,
        referenceCount: draft.sourceIds.filter((id) =>
          graph.nodes.some(
            (node) =>
              node.id === id && node.mediaKind === "image" && node.filePath,
          ),
        ).length,
        onRemove: removeDraft,
      },
      style: {
        width: 320,
        height: 208,
        zIndex: 4,
      },
    }));
    const desired = [...laneNodes, ...production, ...generators].filter(
      (node) =>
        node.id.startsWith("lane:") ||
        node.id.startsWith("draft:") ||
        visibleIds.has(node.id),
    );
    setFlowNodes((current) => {
      const existing = new Map(current.map((node) => [node.id, node]));
      return desired.map((node) => {
        const previous = existing.get(node.id);
        if (!previous) return node;
        return {
          ...node,
          position: previous.position,
          selected: previous.selected,
          dragging: previous.dragging,
          measured: previous.measured,
        };
      });
    });
  }, [
    graph,
    projectId,
    query,
    typeFilter,
    viewMode,
    drafts,
    handleNodeAction,
    hideNode,
    removeDraft,
    nodeGroups,
  ]);

  useEffect(() => {
    if (!flowInstance || !graph || focusedProjectRef.current === projectId)
      return;
    const focus =
      flowNodes.find(
        (node) =>
          node.type === "production" &&
          (node.data as any)?.node?.mediaKind === "image",
      ) || flowNodes.find((node) => node.type === "production");
    if (!focus) return;
    focusedProjectRef.current = projectId;
    window.requestAnimationFrame(() =>
      flowInstance.setCenter(focus.position.x + 150, focus.position.y + 110, {
        zoom: 0.72,
        duration: 420,
      }),
    );
  }, [flowInstance, flowNodes, graph, projectId]);

  useEffect(() => {
    if (
      !graph ||
      !flowInstance ||
      arrangedProjectRef.current.has(projectId) ||
      hasUserMovedRef.current
    )
      return;
    const production = flowNodes.filter((node) => node.type === "production");
    if (production.length < 4) return;
    let collisions = 0;
    for (let left = 0; left < production.length; left += 1) {
      const a = production[left];
      const aw = Number(a.measured?.width || a.width || 300);
      const ah = Number(
        a.measured?.height || ((a.data as any)?.node?.mediaKind ? 390 : 150),
      );
      for (let right = left + 1; right < production.length; right += 1) {
        const b = production[right];
        const bw = Number(b.measured?.width || b.width || 300);
        const bh = Number(
          b.measured?.height || ((b.data as any)?.node?.mediaKind ? 390 : 150),
        );
        if (
          a.position.x < b.position.x + bw + 28 &&
          a.position.x + aw + 28 > b.position.x &&
          a.position.y < b.position.y + bh + 28 &&
          a.position.y + ah + 28 > b.position.y
        )
          collisions += 1;
      }
    }
    arrangedProjectRef.current.add(projectId);
    if (collisions >= 2)
      window.setTimeout(() => {
        if (!hasUserMovedRef.current) void autoLayout();
      }, 60);
  }, [graph, flowInstance, projectId, flowNodes.length]);

  const shownNodeKey = useMemo(
    () =>
      flowNodes
        .map((node) => node.id)
        .sort()
        .join("|"),
    [flowNodes],
  );
  const edgeList = useMemo<Edge[]>(() => {
    if (!graph) return [];
    const shown = new Set(flowNodes.map((node) => node.id));
    const semantic = graph.edges
      .filter(
        (edge) =>
          !hiddenEdgeIds.includes(edge.id) &&
          shown.has(edge.source) &&
          shown.has(edge.target),
      )
      .map((edge) => {
        const visual = visualEdgeEndpoints(edge);
        return {
          id: edge.id,
          source: visual.source,
          target: visual.target,
          sourceHandle: "out",
          targetHandle: "in",
          type: "default",
          animated: ["generated-by", "approved-for"].includes(edge.predicate),
          className: `edge-${edge.predicate}`,
        };
      });
    const temporary = draftEdges
      .filter(
        (edge) =>
          !hiddenEdgeIds.includes(edge.id) &&
          shown.has(edge.source) &&
          shown.has(edge.target),
      )
      .map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        sourceHandle: "out",
        targetHandle: "in",
        type: "default",
        animated: true,
        className: "edge-draft",
      }));
    return [...semantic, ...temporary];
  }, [graph, shownNodeKey, draftEdges, viewMode, hiddenEdgeIds]);

  useEffect(() => {
    flowNodesRef.current = flowNodes;
  }, [flowNodes]);
  useEffect(
    () => () => {
      if (positionSaveTimerRef.current)
        window.clearTimeout(positionSaveTimerRef.current);
    },
    [],
  );
  const captureLayout = useCallback(
    () =>
      Object.fromEntries(
        flowNodesRef.current
          .filter(
            (node) =>
              node.type === "production" &&
              !node.id.startsWith("lane:") &&
              !node.id.startsWith("draft:"),
          )
          .map((node) => [node.id, { x: node.position.x, y: node.position.y }]),
      ),
    [],
  );
  const pushLayoutHistory = useCallback(() => {
    undoLayoutsRef.current = [
      ...undoLayoutsRef.current.slice(-29),
      captureLayout(),
    ];
    redoLayoutsRef.current = [];
    setHistoryVersion((value) => value + 1);
  }, [captureLayout]);
  const applyLayoutSnapshot = useCallback(
    async (snapshot: Record<string, { x: number; y: number }>) => {
      const next = flowNodesRef.current.map((node) =>
        snapshot[node.id] ? { ...node, position: snapshot[node.id] } : node,
      );
      flowNodesRef.current = next;
      setFlowNodes(next);
      const positions = next
        .filter((node) => snapshot[node.id] && node.type === "production")
        .map((node) => ({
          id: node.id,
          x: node.position.x,
          y: node.position.y,
          width: Number(node.measured?.width || node.width || 300),
          height: Number(
            node.measured?.height ||
              ((node.data as any)?.node?.mediaKind ? 390 : 150),
          ),
        }));
      setSaveState("saving");
      try {
        await api(`/api/v2/projects/${encodeURIComponent(projectId)}/graph`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
          body: JSON.stringify({ positions }),
        });
        setSaveState("saved");
      } catch (cause: any) {
        setSaveState("error");
        setError(`画布位置保存失败：${cause.message}`);
      }
    },
    [projectId],
  );
  const undoLayout = useCallback(() => {
    const snapshot = undoLayoutsRef.current.pop();
    if (!snapshot) return;
    redoLayoutsRef.current.push(captureLayout());
    setHistoryVersion((value) => value + 1);
    void applyLayoutSnapshot(snapshot);
  }, [captureLayout, applyLayoutSnapshot]);
  const redoLayout = useCallback(() => {
    const snapshot = redoLayoutsRef.current.pop();
    if (!snapshot) return;
    undoLayoutsRef.current.push(captureLayout());
    setHistoryVersion((value) => value + 1);
    void applyLayoutSnapshot(snapshot);
  }, [captureLayout, applyLayoutSnapshot]);
  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      const next = applyNodeChanges(changes, flowNodesRef.current);
      flowNodesRef.current = next;
      setFlowNodes(next);
      for (const change of changes) {
        if (change.type !== "position" && change.type !== "dimensions") continue;
        if (change.id.startsWith("lane:") || change.id.startsWith("draft:")) continue;
        hasUserMovedRef.current = true;
        const node = next.find((item) => item.id === change.id);
        if (!node || node.type !== "production") continue;
        pendingPositionsRef.current.set(node.id, {
          id: node.id,
          x: node.position.x,
          y: node.position.y,
          width: Number(node.measured?.width || node.width || 300),
          height: Number(
            node.measured?.height ||
              node.height ||
              ((node.data as any)?.node?.mediaKind ? 390 : 150),
          ),
        });
      }
      if (!pendingPositionsRef.current.size) return;
      if (positionSaveTimerRef.current)
        window.clearTimeout(positionSaveTimerRef.current);
      setSaveState("saving");
      positionSaveTimerRef.current = window.setTimeout(() => {
        const positions = [...pendingPositionsRef.current.values()];
        pendingPositionsRef.current.clear();
        positionSaveTimerRef.current = null;
        void api(`/api/v2/projects/${encodeURIComponent(projectId)}/graph`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
          body: JSON.stringify({ positions }),
        })
          .then(() => setSaveState("saved"))
          .catch((cause: any) => {
            setSaveState("error");
            setError(`节点位置保存失败：${cause.message}`);
          });
      }, 350);
    },
    [projectId],
  );
  async function autoLayout() {
    if (!graph) return;
    pushLayoutHistory();
    setSavingLayout(true);
    setSaveState("saving");
    const content = flowNodes.filter((node) => !node.id.startsWith("lane:"));
    try {
      const { default: ELK } = await import("elkjs/lib/elk.bundled.js");
      const elk = new ELK();
      const result = await elk.layout({
        id: "root",
        layoutOptions: {
          "elk.algorithm": "layered",
          "elk.direction": "RIGHT",
          "elk.spacing.nodeNode": "90",
          "elk.layered.spacing.nodeNodeBetweenLayers": "140",
          "elk.separateConnectedComponents": "true",
          "elk.spacing.componentComponent": "110",
        },
        children: content.map((node) => ({
          id: node.id,
          width: Number(node.measured?.width || node.width || 300),
          height: Number(
            node.measured?.height ||
              ((node.data as any)?.node?.mediaKind ? 390 : 150),
          ),
        })),
        edges: edgeList.map((edge) => ({
          id: edge.id,
          sources: [edge.source],
          targets: [edge.target],
        })),
      });
      const positions = new Map(
        (result.children || []).map((node) => [
          node.id,
          { x: (node.x || 0) + 80, y: (node.y || 0) + 100 },
        ]),
      );
      setFlowNodes((nodes) =>
        nodes.map((node) =>
          positions.has(node.id)
            ? { ...node, position: positions.get(node.id)! }
            : node,
        ),
      );
      const persisted = content
        .filter(
          (node) => !node.id.startsWith("draft:") && positions.has(node.id),
        )
        .map((node) => {
          const next = positions.get(node.id)!;
          return {
            id: node.id,
            x: next.x,
            y: next.y,
            width: Number(node.measured?.width || node.width || 300),
            height: Number(
              node.measured?.height ||
                ((node.data as any)?.node?.mediaKind ? 390 : 150),
            ),
          };
        });
      if (persisted.length)
        await api(`/api/v2/projects/${encodeURIComponent(projectId)}/graph`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
          body: JSON.stringify({ positions: persisted }),
        });
      setSaveState("saved");
      setNotice("画布已整理并保存，仍可自由拖动每个节点");
    } catch (cause: any) {
      setSaveState("error");
      setError(cause.message);
    } finally {
      setSavingLayout(false);
    }
  }
  async function uploadFiles(
    files: FileList | File[] | null,
    placement?: { x: number; y: number } | null,
  ) {
    if (!files?.length) return;
    const accepted = Array.from(files).filter((file) => {
      const extension = file.name.split(".").pop()?.toLowerCase() || "";
      return (
        file.type.startsWith("image/") ||
        file.type.startsWith("video/") ||
        file.type.startsWith("audio/") ||
        [
          "jpg",
          "jpeg",
          "png",
          "webp",
          "gif",
          "avif",
          "heic",
          "heif",
          "tif",
          "tiff",
          "bmp",
          "mp4",
          "mov",
          "m4v",
          "webm",
          "avi",
          "mkv",
          "mp3",
          "wav",
          "m4a",
          "aac",
          "flac",
        ].includes(extension)
      );
    });
    if (!accepted.length) {
      setError("没有识别到支持的图片、视频或音频文件");
      return;
    }
    const existingIds = new Set(graph?.nodes.map((node) => node.id) || []);
    setUploadState({ active: true, completed: 0, total: accepted.length, percent: 0 });
    setNotice(`正在导入 0 / ${accepted.length} 个素材…`);
    try {
      for (const [index, file] of accepted.entries()) {
        const extension = file.name.split(".").pop()?.toLowerCase() || "";
        const kind =
          file.type.startsWith("video/") ||
          ["mp4", "mov", "m4v", "webm", "avi", "mkv"].includes(extension)
            ? "video"
            : file.type.startsWith("audio/") ||
                ["mp3", "wav", "m4a", "aac", "flac"].includes(extension)
              ? "audio"
              : "references";
        await new Promise<void>((resolve, reject) => {
          const request = new XMLHttpRequest();
          request.open(
            "POST",
            `${coreBase()}/api/projects/${encodeURIComponent(projectId)}/assets?name=${encodeURIComponent(file.name)}&kind=${encodeURIComponent(kind)}`,
          );
          request.timeout = 180000;
          request.setRequestHeader("Content-Type", file.type || "application/octet-stream");
          request.setRequestHeader("X-Creative-OS", "1");
          request.upload.onprogress = (event) => {
            if (!event.lengthComputable) return;
            const current = event.loaded / event.total;
            setUploadState({
              active: true,
              completed: index,
              total: accepted.length,
              percent: Math.round(((index + current) / accepted.length) * 100),
            });
          };
          request.onload = () => {
            if (request.status >= 200 && request.status < 300) resolve();
            else {
              let message = `上传失败（${request.status}）`;
              try { message = JSON.parse(request.responseText)?.error || message; } catch { /* Keep HTTP fallback. */ }
              reject(new Error(message));
            }
          };
          request.onerror = () => reject(new Error("上传连接中断，请重试"));
          request.ontimeout = () => reject(new Error("上传超过 3 分钟，请检查文件或连接"));
          request.send(file);
        });
        setUploadState({
          active: true,
          completed: index + 1,
          total: accepted.length,
          percent: Math.round(((index + 1) / accepted.length) * 100),
        });
        setNotice(`正在导入 ${index + 1} / ${accepted.length} 个素材…`);
      }
      const nextGraph = await loadGraph();
      const imported = nextGraph.nodes.filter((node) => !existingIds.has(node.id));
      const target = placement || lastCanvasPointRef.current;
      if (target && imported.length) {
        const positions = imported.map((node, index) => ({
          id: node.id,
          x: target.x + (index % 3) * 340,
          y: target.y + Math.floor(index / 3) * 420,
          width: Number(node.size?.width || 300),
          height: Number(node.size?.height || 390),
        }));
        await api(`/api/v2/projects/${encodeURIComponent(projectId)}/graph`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
          body: JSON.stringify({ positions }),
        });
        await loadGraph();
        setSelectedIds(imported.map((node) => node.id));
      }
      setNotice(`${accepted.length} 个素材已导入并显示在画布${target ? "光标位置" : "中"}`);
    } catch (cause: any) {
      setError(cause.message);
    } finally {
      setUploadState((current) => ({ ...current, active: false }));
      if (uploadInputRef.current) uploadInputRef.current.value = "";
    }
  }
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const files = Array.from(event.clipboardData?.files || []);
      for (const item of Array.from(event.clipboardData?.items || [])) {
        const file = item.kind === "file" ? item.getAsFile() : null;
        if (file && !files.some((candidate) => candidate.name === file.name && candidate.size === file.size)) files.push(file);
      }
      if (!files.length) return;
      event.preventDefault();
      const fallback = flowInstance?.screenToFlowPosition({
        x: Math.max(120, (window.innerWidth - 390) / 2),
        y: window.innerHeight / 2,
      });
      void uploadFiles(files, lastCanvasPointRef.current || fallback);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [projectId, flowInstance, graph]);
  function addFromSelection(screen = addMenu) {
    const sourceId = selectedIds.at(-1);
    if (!sourceId || !screen || !flowInstance) {
      setNotice("先选择一张图片或一个镜头，再创建下游节点");
      return;
    }
    const position = flowInstance.screenToFlowPosition({
      x: screen.x + 320,
      y: screen.y + 60,
    });
    setConnectionMenu({
      sourceId,
      screen: {
        x: Math.min(screen.x + 250, window.innerWidth - 330),
        y: Math.min(screen.y, window.innerHeight - 390),
      },
      position,
    });
    setAddMenu(null);
  }
  function startTextToImage() {
    const compatible = models.filter((model) => model.kind === "image");
    const preferred =
      compatible.find((model) => model.key === "dreamina:5.0Pro") ||
      compatible[0];
    const id = `draft:${Date.now().toString(36)}`;
    const position =
      flowInstance && addMenu
        ? flowInstance.screenToFlowPosition({
            x: addMenu.x + 250,
            y: addMenu.y + 80,
          })
        : { x: 220, y: 180 };
    setDrafts((current) => [
      ...current,
      {
        id,
        sourceIds: [],
        kind: "image",
        operation: "image",
        title: "文生图",
        prompt: "",
        modelKey: preferred?.key || "",
        modelKeys: preferred?.key ? [preferred.key] : [],
        ratio: defaultRatio(preferred),
        quality: preferred?.qualities[0] || "",
        duration: defaultDuration(preferred),
        count: 1,
        position,
        status: "idle",
      },
    ]);
    setActiveDraftId(id);
    setAddMenu(null);
  }
  function startTextToVideo() {
    const compatible = models.filter((model) => model.kind === "video");
    const preferred =
      compatible.find((model) => model.key === "dreamina:seedance2.5") ||
      compatible[0];
    const id = `draft:${Date.now().toString(36)}`;
    const position =
      flowInstance && addMenu
        ? flowInstance.screenToFlowPosition({
            x: addMenu.x + 250,
            y: addMenu.y + 80,
          })
        : { x: 220, y: 180 };
    setDrafts((current) => [
      ...current,
      {
        id,
        sourceIds: [],
        kind: "video",
        operation: "video",
        title: "文生视频",
        prompt: "",
        modelKey: preferred?.key || "",
        modelKeys: preferred?.key ? [preferred.key] : [],
        ratio: defaultRatio(preferred),
        quality: preferred?.qualities[0] || "",
        duration: defaultDuration(preferred),
        count: 1,
        position,
        status: "idle",
      },
    ]);
    setActiveDraftId(id);
    setAddMenu(null);
  }
  const selectedNode =
    graph?.nodes.find((node) => node.id === selectedIds.at(-1)) || null;
  const mediaNodes = (graph?.nodes || []).filter(
    (node) =>
      Boolean(node.filePath) && ["image", "video"].includes(node.mediaKind),
  );
  const reviewImageNodes = mediaNodes.filter(
    (node) =>
      node.mediaKind === "image" &&
      ["generated-image", "asset", "uploaded-reference"].includes(node.type),
  );
  const selectedImageNodes = selectedIds
    .map((id) => graph?.nodes.find((node) => node.id === id))
    .filter(
      (node): node is GraphNode =>
        Boolean(node?.filePath && node.mediaKind === "image"),
    );
  const contextNodes = (graph?.nodes || []).filter((node) =>
    contextIds.includes(node.id),
  );
  const activeDraft =
    drafts.find((draft) => draft.id === activeDraftId) || null;
  const composerFollowStyle =
    canvasViewport &&
    activeDraft &&
    !composerPinned &&
    flowInstance &&
    typeof window !== "undefined"
      ? (() => {
          const point = flowInstance.flowToScreenPosition({
            x: activeDraft.position.x,
            y: activeDraft.position.y,
          });
          const canvasWidth = Math.max(540, window.innerWidth - 420);
          const width = Math.min(760, Math.max(520, canvasWidth - 32));
          const nodeWidth = 320 * canvasViewport.zoom;
          const nodeHeight = 208 * canvasViewport.zoom;
          const left = Math.max(
            16,
            Math.min(
              point.x + nodeWidth / 2 - width / 2,
              canvasWidth - width - 16,
            ),
          );
          const preferredTop = point.y + nodeHeight + 12;
          const top =
            preferredTop + 278 < window.innerHeight
              ? preferredTop
              : Math.max(68, point.y - 305);
          return {
            position: "fixed",
            left,
            top,
            bottom: "auto",
            width,
            transform: "none",
          };
        })()
      : undefined;
  const activeDraftTask = activeDraft?.taskId
    ? graph?.tasks.find((task) => task.id === activeDraft.taskId) || null
    : null;
  const activeDraftSources = (activeDraft?.sourceIds || [])
    .map((id) => graph?.nodes.find((node) => node.id === id))
    .filter(Boolean) as GraphNode[];
  const availableDraftSources = (graph?.nodes || []).filter(
    (node) => node.mediaKind === "image" && Boolean(node.filePath),
  );
  function addSelectionToContext() {
    setContextIds((current) => [...new Set([...current, ...selectedIds])]);
    onPanelChange("agent");
  }
  function compareSelectedImages(nodes = selectedImageNodes) {
    if (nodes.length !== 2) {
      setNotice("请选择两张图片进行对比");
      return;
    }
    setComparison({
      left: nodes[0],
      right: nodes[1],
      leftLabel: nodes[0].platform || "图片 A",
      rightLabel: nodes[1].platform || "图片 B",
      title: "双图质量对比",
    });
  }
  async function exportSelection() {
    const nodeIds = selectedIds.filter((id) =>
      graph?.nodes.some(
        (node) =>
          node.id === id &&
          node.filePath &&
          ["image", "video"].includes(node.mediaKind),
      ),
    );
    if (!nodeIds.length) {
      setNotice("先框选需要导出的图片或视频");
      return;
    }
    try {
      const result = await api<{ downloadUrl: string }>(
        `/api/v2/projects/${encodeURIComponent(projectId)}/asset-bundles`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
          body: JSON.stringify({ nodeIds }),
        },
      );
      const anchor = document.createElement("a");
      anchor.href = coreBase() + result.downloadUrl;
      anchor.download = `${graph?.project.title || "assets"}-素材包.zip`;
      anchor.click();
      setNotice(`已打包并下载 ${nodeIds.length} 个素材`);
    } catch (cause: any) {
      setError(cause.message);
    }
  }
  const selectedGroupIds = Object.entries(nodeGroups)
    .filter(([, ids]) => ids.some((id) => selectedIds.includes(id)))
    .map(([id]) => id);
  function groupSelection() {
    if (selectedIds.length < 2) return;
    const groupId = `group-${Date.now().toString(36)}`;
    setNodeGroups((current) => {
      const cleaned = Object.fromEntries(
        Object.entries(current)
          .map(([id, ids]) => [
            id,
            ids.filter((nodeId) => !selectedIds.includes(nodeId)),
          ])
          .filter(([, ids]) => (ids as string[]).length >= 2),
      );
      return { ...cleaned, [groupId]: [...selectedIds] };
    });
    setNotice(
      `已将 ${selectedIds.length} 个画框打组；点击组内任一节点会选中整组`,
    );
  }
  function ungroupSelection() {
    if (!selectedGroupIds.length) return;
    setNodeGroups((current) =>
      Object.fromEntries(
        Object.entries(current).filter(
          ([groupId]) => !selectedGroupIds.includes(groupId),
        ),
      ),
    );
    setNotice("已解除画框分组");
  }
  async function manageTask(
    task: AgentTask,
    action: "retry" | "cancel" | "archive",
  ) {
    setError("");
    setNotice("");
    try {
      const endpoint = action === "retry" ? "confirm" : action;
      await api(
        `/api/v2/projects/${encodeURIComponent(projectId)}/task-plans/${encodeURIComponent(task.id)}/${endpoint}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
          body: "{}",
        },
      );
      setNotice(
        action === "retry"
          ? "任务已重新提交"
          : action === "cancel"
            ? "任务已在本地安全取消"
            : "任务已归档，审计记录仍保留",
      );
      if (action === "archive") setExpandedTaskId("");
      await loadGraph();
    } catch (cause: any) {
      setError(cause.message);
    }
  }

  const workspaceCommands: WorkspaceCommand[] = [
    { id: "storyboard", label: "打开分镜表", hint: "结构化编辑 Shot 与固定参考", keywords: "storyboard 分镜 shot", run: () => setWorkspaceSurface("storyboard") },
    { id: "search", label: "搜索画布对象", hint: "按标题、Prompt 或模型定位", keywords: "search 搜索 节点", run: () => setRailPanel("search") },
    { id: "tasks", label: "打开任务中心", hint: "查看最后事件、停滞与恢复动作", keywords: "task 任务 状态", run: () => setRailPanel("tasks") },
    { id: "agent", label: "打开 Agent", hint: "进入显式上下文与建议工作区", keywords: "agent 智能助手", run: () => onPanelChange("agent") },
    { id: "review", label: "打开审片板", hint: "集中比较候选与导演结论", keywords: "review 审片 对比", run: () => setReviewOpen(true) },
    { id: "layout", label: "整理画布", hint: "执行可撤销的 ELK 自动布局", keywords: "layout 布局 整理", run: () => void autoLayout() },
    { id: "upload", label: "导入素材", hint: "从 Finder 选择图片、视频或音频", keywords: "upload 上传 导入", run: () => uploadInputRef.current?.click() },
  ];

  if (workspaceSurface === "storyboard") {
    return <Suspense fallback={<div className="workspace-loading">正在载入分镜生产表…</div>}><StoryboardWorkspace projectId={projectId} onBack={onBack} onCanvas={() => setWorkspaceSurface("canvas")} /></Suspense>;
  }

  return (
    <main
      className="canvas-shell"
      style={{ "--dock-width": `${dockWidth}px` } as React.CSSProperties}
    >
      <header className="canvas-topbar">
        <button
          className="canvas-logo"
          onClick={onBack}
          aria-label="返回工作空间"
        >
          创
        </button>
        <button className="project-title" onClick={onBack}>
          <strong>{graph?.project.title || "加载中"}</strong>
          <span>⌄</span>
        </button>
        <span className="save-state" data-state={saveState}>
          {saveState === "loading"
            ? "正在加载"
            : saveState === "saving"
              ? "正在保存…"
              : saveState === "error"
                ? "保存失败"
                : "已保存"}
        </span>
        <span
          className="bridge-state"
          data-connected={browserCompanion.connected}
          title={
            browserCompanion.lastSeen
              ? `最后心跳 ${browserCompanion.lastSeen}`
              : "尚未收到浏览器伴侣心跳"
          }
        >
          {browserCompanion.connected
            ? `桥接在线${browserCompanion.version ? ` · v${browserCompanion.version}` : ""}`
            : "桥接未连接"}
        </span>
        <div className="topbar-spacer" />
        <button className="history-button command-entry-button" onClick={() => setCommandOpen(true)} title="打开工作区命令">
          命令 <kbd>⌘K</kbd>
        </button>
        <button className="history-button workspace-entry-button" onClick={() => setWorkspaceSurface("storyboard")}>
          分镜表
        </button>
        <button
          className="history-button"
          onClick={undoLayout}
          disabled={!undoLayoutsRef.current.length}
          data-history={historyVersion}
        >
          撤销
        </button>
        <button
          className="history-button"
          onClick={redoLayout}
          disabled={!redoLayoutsRef.current.length}
          data-history={historyVersion}
        >
          重做
        </button>
        <button
          className="quiet-button"
          onClick={autoLayout}
          disabled={savingLayout}
        >
          {savingLayout ? "整理中" : "整理画布"}
        </button>
        {hiddenEdgeIds.length ? (
          <button
            className="history-button"
            onClick={() => setHiddenEdgeIds([])}
            title="恢复被断开的画布连线"
          >
            恢复连线 · {hiddenEdgeIds.length}
          </button>
        ) : null}
        <button
          className="history-button"
          onClick={selectedGroupIds.length ? ungroupSelection : groupSelection}
          disabled={selectedGroupIds.length ? false : selectedIds.length < 2}
          title="先框选或按 Shift 多选画框"
        >
          {selectedGroupIds.length
            ? "解除分组"
            : `打组 · ${selectedIds.length}`}
        </button>
        <button
          className="history-button review-entry-button"
          onClick={() => setReviewOpen(true)}
          disabled={reviewImageNodes.length < 2}
          title="集中查看多模型图片结果"
        >
          审片 · {reviewImageNodes.length}
        </button>
        <button
          className="history-button"
          onClick={() => compareSelectedImages()}
          disabled={selectedImageNodes.length !== 2}
          title="按 Shift 或 Command 选择两张图片"
        >
          对比 · {selectedImageNodes.length}/2
        </button>
        <button
          className="context-button"
          onClick={addSelectionToContext}
          disabled={!selectedIds.length}
        >
          加入上下文 · {selectedIds.length}
        </button>
        <button
          className="history-button"
          onClick={() => void exportSelection()}
          disabled={
            !selectedIds.some((id) =>
              graph?.nodes.some(
                (node) =>
                  node.id === id &&
                  node.filePath &&
                  ["image", "video"].includes(node.mediaKind),
              ),
            )
          }
        >
          批量导出
        </button>
      </header>
      <div
        className="canvas-stage"
        data-semantic-zoom={semanticZoom}
        onPointerMove={(event) => {
          if (!flowInstance) return;
          lastCanvasPointRef.current = flowInstance.screenToFlowPosition({
            x: event.clientX,
            y: event.clientY,
          });
        }}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files"))
            event.preventDefault();
        }}
        onDrop={(event) => {
          if (!event.dataTransfer.files.length) return;
          event.preventDefault();
          const placement = flowInstance?.screenToFlowPosition({
            x: event.clientX,
            y: event.clientY,
          });
          void uploadFiles(event.dataTransfer.files, placement);
        }}
      >
        <input
          ref={uploadInputRef}
          type="file"
          accept="image/*,video/*,audio/*,.avif,.heic,.heif,.tif,.tiff,.bmp,.m4v,.avi,.mkv,.flac"
          multiple
          hidden
          onChange={(event) => uploadFiles(event.target.files)}
        />
        {uploadState.active ? (
          <div className="canvas-upload-progress" role="status">
            <div>
              <strong>正在导入素材</strong>
              <span>{uploadState.completed} / {uploadState.total}</span>
            </div>
            <i><b style={{ width: `${uploadState.percent}%` }} /></i>
            <small>{uploadState.percent}% · 完成后会自动放到画布当前位置</small>
          </div>
        ) : null}
        <nav className="canvas-rail" aria-label="画布工具">
          <button
            className="rail-add"
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              setAddMenu({ x: box.right + 10, y: box.top });
            }}
          >
            ＋
          </button>
          <button
            className={railPanel === "search" ? "active" : ""}
            onClick={() =>
              setRailPanel((value) => (value === "search" ? "" : "search"))
            }
            aria-label="节点搜索"
          >
            ⌕
          </button>
          <button
            className={railPanel === "assets" ? "active" : ""}
            onClick={() =>
              setRailPanel((value) => (value === "assets" ? "" : "assets"))
            }
            aria-label="项目素材"
          >
            ▱
          </button>
          <button
            className={viewMode === "all" ? "active" : ""}
            onClick={() =>
              setViewMode((value) => (value === "all" ? "production" : "all"))
            }
            aria-label="全部对象"
          >
            ⌘
          </button>
          <button
            className={railPanel === "tasks" ? "active" : ""}
            onClick={() =>
              setRailPanel((value) => (value === "tasks" ? "" : "tasks"))
            }
            aria-label="任务历史"
          >
            ◷
          </button>
          {graph?.nodes.some((node) => node.collapsed) ? (
            <button
              onClick={() =>
                void setNodeVisibility(
                  graph.nodes
                    .filter((node) => node.collapsed)
                    .map((node) => node.id),
                  false,
                )
              }
              aria-label={`恢复 ${graph.nodes.filter((node) => node.collapsed).length} 个隐藏节点`}
            >
              ↶
            </button>
          ) : null}
        </nav>
        {railPanel ? (
          <aside className="rail-drawer">
            <header>
              <strong>
                {railPanel === "search"
                  ? "节点搜索"
                  : railPanel === "assets"
                    ? "项目素材"
                    : "任务历史"}
              </strong>
              <button onClick={() => setRailPanel("")}>×</button>
            </header>
            {railPanel === "search" ? (
              <>
                <div className="drawer-search">
                  <span>⌕</span>
                  <input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="标题、Prompt 或模型"
                  />
                </div>
                <div className="drawer-filters">
                  <button
                    className={typeFilter === "all" ? "active" : ""}
                    onClick={() => setTypeFilter("all")}
                  >
                    全部
                  </button>
                  <button onClick={() => setTypeFilter("generated-image")}>
                    图片
                  </button>
                  <button onClick={() => setTypeFilter("video-take")}>
                    视频
                  </button>
                  <button onClick={() => setTypeFilter("shot")}>镜头</button>
                </div>
              </>
            ) : railPanel === "assets" ? (
              <div className="drawer-assets">
                {(graph?.nodes || [])
                  .filter(
                    (node) =>
                      node.filePath &&
                      ["image", "video"].includes(node.mediaKind),
                  )
                  .map((node) => (
                    <button
                      key={node.id}
                      onClick={() => {
                        if (node.collapsed)
                          void setNodeVisibility([node.id], false);
                        else setQuery(node.title);
                        setRailPanel("");
                      }}
                    >
                      {node.mediaKind === "image" ? (
                        <img src={fileUrl(projectId, node.filePath)} alt="" />
                      ) : (
                        <video src={fileUrl(projectId, node.filePath)} muted />
                      )}
                      <span>
                        {node.collapsed ? `＋ ${node.title}` : node.title}
                      </span>
                    </button>
                  ))}
              </div>
            ) : (
              <div className="drawer-tasks">
                {(graph?.tasks || []).map((task) => {
                  const open = expandedTaskId === task.id;
                  const attention = taskAttentionState(task);
                  const cancellable = [
                    "draft",
                    "validating",
                    "awaiting-confirmation",
                    "policy-approved",
                    "queued",
                    "preparing-files",
                  ].includes(task.status);
                  const terminal = ["complete", "failed", "cancelled"].includes(
                    task.status,
                  );
                  return (
                    <article key={task.id} data-open={open} data-attention={attention}>
                      <button
                        className="drawer-task-summary"
                        onClick={() => setExpandedTaskId(open ? "" : task.id)}
                      >
                        <i data-status={attention} />
                        <span>
                          <strong>
                            {task.operation} · {providerLabel(task.platform)}
                          </strong>
                          <small>
                            {statusLabels[task.status] || task.status} ·{" "}
                            {task.model_key.split(":").at(-1)}
                          </small>
                          <small className="task-last-event">{taskAgeLabel(task.updated_at || task.created_at)}{attention === "stalled" ? " · 可能停滞" : attention === "needs-attention" ? " · 等待你处理" : ""}</small>
                        </span>
                        <b>{open ? "−" : "+"}</b>
                      </button>
                      {open ? (
                        <section>
                          <p>{task.prompt}</p>
                          <dl>
                            <div>
                              <dt>计费</dt>
                              <dd>
                                {task.billing === "membership"
                                  ? "会员权益"
                                  : task.billing === "unlimited"
                                    ? "Unlimited"
                                    : "以平台返回为准"}
                              </dd>
                            </div>
                            <div>
                              <dt>任务号</dt>
                              <dd>
                                {task.result?.job?.id ||
                                  task.result?.jobs?.[0]?.id ||
                                  "尚未生成"}
                              </dd>
                            </div>
                          </dl>
                          {task.error ? <em>{task.error}</em> : null}
                          <footer>
                            {task.status === "failed" ? (
                              <button
                                onClick={() => void manageTask(task, "retry")}
                              >
                                重试
                              </button>
                            ) : null}
                            {cancellable ? (
                              <button
                                onClick={() => void manageTask(task, "cancel")}
                              >
                                取消
                              </button>
                            ) : null}
                            {terminal ? (
                              <button
                                onClick={() => void manageTask(task, "archive")}
                              >
                                归档
                              </button>
                            ) : null}
                          </footer>
                        </section>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            )}
          </aside>
        ) : null}
        {addMenu ? (
          <div
            className="canvas-add-menu"
            style={{ left: addMenu.x, top: addMenu.y }}
          >
            <strong>添加到画板</strong>
            <button onClick={() => uploadInputRef.current?.click()}>
              <span>↑</span>
              <div>
                <b>上传文件</b>
                <small>图片、视频、音频与更多常用格式</small>
              </div>
            </button>
            <button
              onClick={() => {
                setRailPanel("assets");
                setAddMenu(null);
              }}
            >
              <span>▱</span>
              <div>
                <b>添加资产</b>
                <small>从当前项目资产库选择</small>
              </div>
            </button>
            <button
              onClick={() => {
                setWorkspaceSurface("storyboard");
                setAddMenu(null);
              }}
            >
              <span>☷</span>
              <div>
                <b>分镜表</b>
                <small>管理镜头素材需求与候选结果</small>
              </div>
            </button>
            <i className="menu-divider" />
            <button
              onClick={() => {
                onPanelChange("agent");
                setAddMenu(null);
              }}
            >
              <span>✦</span>
              <div>
                <b>文本 / Agent</b>
                <small>分析素材、写方案或优化提示词</small>
              </div>
            </button>
            <button onClick={startTextToImage}>
              <span>▧</span>
              <div>
                <b>图片</b>
                <small>直接文生图，默认 9:16</small>
              </div>
            </button>
            <button onClick={startTextToVideo}>
              <span>▷</span>
              <div>
                <b>视频</b>
                <small>直接文生视频，默认 9:16</small>
              </div>
            </button>
            <button
              onClick={() => addFromSelection()}
              disabled={!selectedIds.length}
            >
              <span>↗</span>
              <div>
                <b>从所选节点继续</b>
                <small>图片、视频或编辑</small>
              </div>
            </button>
          </div>
        ) : null}
        <ReactFlowProvider>
          <ReactFlow
            nodes={flowNodes}
            edges={edgeList}
            nodeTypes={nodeTypes}
            defaultEdgeOptions={defaultEdgeOptions}
            proOptions={{ hideAttribution: true }}
            onlyRenderVisibleElements
            onNodesChange={onNodesChange}
            onNodesDelete={(nodes) => {
              const productionIds = nodes
                .filter((node) => node.type === "production")
                .map((node) => node.id);
              if (productionIds.length)
                void setNodeVisibility(productionIds, true);
              for (const node of nodes.filter((item) =>
                item.id.startsWith("draft:"),
              ))
                removeDraft(node.id);
            }}
            onEdgesDelete={(edges) =>
              setHiddenEdgeIds((current) => [
                ...new Set([...current, ...edges.map((edge) => edge.id)]),
              ])
            }
            deleteKeyCode={["Backspace", "Delete"]}
            onConnect={connectNodes}
            onInit={setFlowInstance}
            onMove={(_, viewport) => updateViewport(viewport)}
            onMoveEnd={(_, viewport) => commitViewport(viewport)}
            onConnectEnd={handleConnectEnd}
            onPaneClick={(event) => {
              setConnectionMenu(null);
              setAddMenu(null);
              setSelectedIds([]);
              if (event.detail === 2)
                setAddMenu({ x: event.clientX, y: event.clientY });
            }}
            onPaneContextMenu={(event) => {
              event.preventDefault();
              setAddMenu({ x: event.clientX, y: event.clientY });
            }}
            onNodeContextMenu={(event, node) => {
              event.preventDefault();
              if (node.type === "production") selectNode(node.id, false);
              setAddMenu({ x: event.clientX, y: event.clientY });
            }}
            onNodeDragStart={(_, node) => {
              if (node.type === "production") pushLayoutHistory();
            }}
            onNodeClick={(event, node) => {
              if (node.id.startsWith("draft:")) {
                setActiveDraftId(node.id);
                return;
              }
              if (node.type !== "production") return;
              const group = Object.values(nodeGroups).find((ids) =>
                ids.includes(node.id),
              );
              if (group && !event.metaKey && !event.shiftKey) {
                setSelectedIds(group);
                setFlowNodes((current) =>
                  current.map((item) => ({
                    ...item,
                    selected: group.includes(item.id),
                  })),
                );
              } else selectNode(node.id, event.metaKey || event.shiftKey);
            }}
            onNodeDragStop={(_, node) => {
              hasUserMovedRef.current = true;
              if (node.id.startsWith("draft:"))
                setDrafts((current) =>
                  current.map((draft) =>
                    draft.id === node.id
                      ? { ...draft, position: node.position }
                      : draft,
                  ),
                );
            }}
            connectionLineStyle={connectionLineStyle}
            minZoom={0.08}
            maxZoom={2.4}
            selectionOnDrag
            panOnScroll
            multiSelectionKeyCode={multiSelectionKeys}
            onSelectionChange={({ nodes }) => {
              const next = nodes
                .filter((node) => node.type === "production")
                .map((node) => node.id)
                .sort();
              setSelectedIds((current) =>
                current.length === next.length &&
                current.every((id, index) => id === next[index])
                  ? current
                  : next,
              );
            }}
            onNodeDoubleClick={(_, node) => {
              const item = graph?.nodes.find((entry) => entry.id === node.id);
              if (item?.filePath) setPreview(item);
            }}
          >
            <Background
              color="#3a3a3c"
              gap={24}
              size={1}
              variant={BackgroundVariant.Dots}
            />
            <MiniMap
              pannable
              zoomable
              nodeColor={(node) =>
                node.id.startsWith("lane:")
                  ? "#232326"
                  : node.selected
                    ? "#2997ff"
                    : "#64646b"
              }
              maskColor="rgba(5,5,6,.58)"
            />
            <Controls showInteractive={false} />
          </ReactFlow>
        </ReactFlowProvider>
        {connectionMenu ? (
          <div
            className="connection-type-menu"
            style={{
              left: connectionMenu.screen.x,
              top: connectionMenu.screen.y,
            }}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <strong>引用该节点生成</strong>
            <button onClick={() => createDraftFromMenu("text")}>
              <span>≡</span>
              <div>
                <b>文本生成</b>
                <small>描述、提案或提示词</small>
              </div>
            </button>
            <button onClick={() => createDraftFromMenu("image")}>
              <span>▧</span>
              <div>
                <b>图片生成</b>
                <small>概念图、海报、分镜</small>
              </div>
            </button>
            <button onClick={() => createDraftFromMenu("video")}>
              <span>▷</span>
              <div>
                <b>视频生成</b>
                <small>首帧、参考图或镜头</small>
              </div>
            </button>
            <button onClick={() => createDraftFromMenu("editor")}>
              <span>◫</span>
              <div>
                <b>图片编辑器</b>
                <small>改图、替换与扩图</small>
              </div>
            </button>
            <button disabled onClick={() => createDraftFromMenu("3d")}>
              <span>◎</span>
              <div>
                <b>
                  3D 世界 <em>Beta</em>
                </b>
                <small>后续阶段开放</small>
              </div>
            </button>
          </div>
        ) : null}
        {activeDraft ? (
          <CanvasGeneratorComposer
            draft={activeDraft}
            task={activeDraftTask}
            sources={activeDraftSources}
            availableSources={availableDraftSources}
            models={models}
            projectId={projectId}
            pinned={composerPinned}
            onTogglePinned={() => setComposerPinned((value) => !value)}
            style={composerFollowStyle}
            onUpdate={updateDraft}
            onAddSource={addDraftSource}
            onRemoveSource={removeDraftSource}
            onSubmit={advanceDraft}
            onImportResult={importManualMemberResult}
            onClose={() => setActiveDraftId("")}
          />
        ) : null}
      </div>
      <aside className="right-dock">
        <div
          className="dock-resize-handle"
          role="separator"
          aria-label="调整 Agent 面板宽度"
          aria-orientation="vertical"
          onPointerDown={startDockResize}
        />
        <nav>
          <button
            className={panel === "agent" ? "active" : ""}
            onClick={() => onPanelChange("agent")}
          >
            Agent
          </button>
          <button
            className={panel === "inspect" ? "active" : ""}
            onClick={() => onPanelChange("inspect")}
          >
            关系
          </button>
        </nav>
        {panel === "agent" ? (
          <AgentPanel
            projectId={projectId}
            graph={graph}
            models={models}
            agentModels={agentModels}
            skills={skills}
            contextNodes={contextNodes}
            selectionNodes={(graph?.nodes || []).filter((node) =>
              selectedIds.includes(node.id),
            )}
            setContextIds={setContextIds}
            intent={actionIntent}
            onClearIntent={() => setActionIntent(null)}
            onOpenTaskHistory={() => setRailPanel("tasks")}
            onChanged={loadGraph}
          />
        ) : panel === "inspect" ? (
          <Inspector
            node={selectedNode}
            graph={graph}
            projectId={projectId}
            onPreview={setPreview}
            onSelect={(id) => selectNode(id, false)}
            onChanged={loadGraph}
          />
        ) : null}
      </aside>
      {error || notice ? (
        <div
          className={`toast ${error ? "error" : ""}`}
          onClick={() => {
            setError("");
            setNotice("");
          }}
        >
          {error || notice}
        </div>
      ) : null}
      {preview ? (
        <MediaViewer
          node={preview}
          nodes={mediaNodes}
          projectId={projectId}
          onNodeChange={setPreview}
          onClose={() => setPreview(null)}
        />
      ) : null}
      {comparison ? (
        <MediaCompareViewer
          comparison={comparison}
          projectId={projectId}
          onClose={() => setComparison(null)}
        />
      ) : null}
      {reviewOpen ? (
        <MediaReviewBoard
          nodes={reviewImageNodes}
          projectId={projectId}
          onClose={() => setReviewOpen(false)}
          onPreview={setPreview}
          onCompare={(nodes) => compareSelectedImages(nodes)}
          onSetMain={(node) => handleNodeAction(node, "set-main")}
          onLabel={async (node, label) => {
            await api(`/api/v2/projects/${encodeURIComponent(projectId)}/graph/nodes/${encodeURIComponent(node.id)}/label`, {
              method: "POST",
              headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
              body: JSON.stringify({ label }),
            });
            await loadGraph();
          }}
          onHide={async (nodes) => {
            await setNodeVisibility(
              nodes.map((node) => node.id),
              true,
            );
          }}
        />
      ) : null}
      <CommandPalette open={commandOpen} commands={workspaceCommands} onClose={() => setCommandOpen(false)} />
    </main>
  );
}

function AgentPanel({
  projectId,
  graph,
  models,
  agentModels,
  skills,
  contextNodes,
  selectionNodes,
  setContextIds,
  intent,
  onClearIntent,
  onOpenTaskHistory,
  onChanged,
}: {
  projectId: string;
  graph: GraphPayload | null;
  models: ModelOption[];
  agentModels: AgentModel[];
  skills: Skill[];
  contextNodes: GraphNode[];
  selectionNodes: GraphNode[];
  setContextIds: (fn: (ids: string[]) => string[]) => void;
  intent: GenerationIntent | null;
  onClearIntent: () => void;
  onOpenTaskHistory: () => void;
  onChanged: () => Promise<unknown>;
}) {
  const [prompt, setPrompt] = useState("");
  const [agentModelKey, setAgentModelKey] = useState("");
  const [conversation, setConversation] = useState<
    { role: "user" | "assistant"; content: string }[]
  >([]);
  const [modelKey, setModelKey] = useState("");
  const [skillId, setSkillId] = useState("");
  const [mode, setMode] = useState<"manual" | "auto">("manual");
  const [budget, setBudget] = useState("");
  const [quality, setQuality] = useState("");
  const [ratio, setRatio] = useState("");
  const [duration, setDuration] = useState("5");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [menu, setMenu] = useState<"refs" | "skills" | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [compareMode, setCompareMode] = useState(false);
  const [compareModelKeys, setCompareModelKeys] = useState<string[]>([]);
  const [proposalField, setProposalField] = useState<"prompt" | "purpose">("prompt");
  const [proposalValue, setProposalValue] = useState("");
  const [proposalRationale, setProposalRationale] = useState("");
  const [proposal, setProposal] = useState<AgentProposal | null>(null);
  const memberTaskInputRef = useRef<HTMLInputElement>(null);
  const availableModels = useMemo(
    () =>
      intent ? models.filter((model) => model.kind === intent.kind) : models,
    [models, intent?.kind],
  );
  const selectedAgentModel =
    agentModels.find((model) => model.key === agentModelKey) ||
    agentModels.find((model) => model.available) ||
    agentModels[0];
  const selectedModel =
    availableModels.find((model) => model.key === modelKey) ||
    availableModels[0];
  const comparisonModels = compareModelKeys
    .map((key) => models.find((model) => model.key === key))
    .filter((model): model is ModelOption => Boolean(model));
  const intentSources = (graph?.nodes || []).filter((node) =>
    intent?.sourceIds.includes(node.id),
  );
  useEffect(() => {
    if (
      availableModels.length &&
      !availableModels.some((model) => model.key === modelKey)
    )
      setModelKey(availableModels[0].key);
  }, [availableModels, modelKey]);
  useEffect(() => {
    const preferred: Record<string, string> = {
      dreamina: "dreamina:5.0Pro",
      pixverse: "pixverse:gemini-3.1-flash",
      higgsfield: "higgsfield:nano_banana_pro",
    };
    const defaults = ["dreamina", "pixverse", "higgsfield"]
      .map(
        (provider) =>
          models.find(
            (model) =>
              model.kind === "image" &&
              model.provider === provider &&
              model.key === preferred[provider],
          ) ||
          models.find(
            (model) => model.kind === "image" && model.provider === provider,
          ),
      )
      .filter((model): model is ModelOption => Boolean(model))
      .map((model) => model.key);
    if (defaults.length >= 2 && !compareModelKeys.length)
      setCompareModelKeys(defaults);
  }, [models, compareModelKeys.length]);
  useEffect(() => {
    if (!agentModels.length) return;
    const saved = window.localStorage.getItem("creative-scene-agent-model");
    if (
      !agentModels.some(
        (model) => model.key === agentModelKey && model.available,
      )
    )
      setAgentModelKey(
        agentModels.find((model) => model.key === saved && model.available)
          ?.key ||
          agentModels.find((model) => model.available)?.key ||
          agentModels[0].key,
      );
  }, [agentModels, agentModelKey]);
  useEffect(() => {
    if (!intent || !models.length) return;
    if (intent.kind === "video") setCompareMode(false);
    const compatible = models.filter(
      (model) =>
        model.kind === intent.kind &&
        (intent.action !== "image-to-video" ||
          model.modes.includes("image") ||
          model.modes.includes("reference")),
    );
    const recommended =
      compatible.find((model) => model.key === intent.modelKey) ||
      compatible.find((model) => model.key === "dreamina:seedance2.5") ||
      compatible[0];
    if (recommended) setModelKey(recommended.key);
    setPrompt(intent.prompt);
    if (intent.ratio) setRatio(intent.ratio);
    if (intent.quality) setQuality(intent.quality);
    setMode("manual");
    setMessage("");
  }, [intent?.token, models]);
  useEffect(() => {
    if (selectedModel) {
      setQuality(selectedModel.qualities[0]);
      setRatio(defaultRatio(selectedModel));
      setDuration(String(defaultDuration(selectedModel)));
      if (
        ["browser-member", "manual-member"].includes(
          selectedModel.execution || "",
        )
      )
        setMode("manual");
    }
  }, [selectedModel?.key]);
  useEffect(() => {
    if (intent?.modelKey && selectedModel?.key === intent.modelKey) {
      if (intent.ratio) setRatio(intent.ratio);
      if (intent.quality) setQuality(intent.quality);
    }
  }, [intent?.token, selectedModel?.key]);
  const targetShotNode =
    contextNodes.find((node) => node.type === "shot") || null;
  const targetShot = targetShotNode?.metadata?.legacyShotId || null;
  async function createPlan() {
    if (!selectedModel) return;
    setBusy(true);
    setMessage("");
    try {
      if (compareMode) {
        const requests = comparisonModels.map((model) => ({
          modelKey: model.key,
          quality: model.qualities.includes(quality)
            ? quality
            : model.qualities[0],
          aspectRatio: model.ratios.includes(ratio) ? ratio : model.ratios[0],
          count: 1,
        }));
        const result = await api<{
          batchId: string;
          tasks: { ok: boolean; error?: string }[];
        }>(`/api/v2/projects/${encodeURIComponent(projectId)}/task-batches`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
          body: JSON.stringify({
            prompt,
            context: contextNodes.map((node) => node.id),
            requiresReferenceFiles: Boolean(
              intent && intentSources.some((node) => node.filePath),
            ),
            requests,
          }),
        });
        const succeeded = result.tasks.filter((task) => task.ok).length;
        const failed = result.tasks.length - succeeded;
        setMessage(
          `${succeeded} 个平台已并行提交${failed ? ` · ${failed} 个失败，请查看任务历史` : " · 结果会分别回到画布"}`,
        );
        await onChanged();
        return;
      }
      const body = {
        operation: selectedModel.kind,
        modelKey: selectedModel.key,
        prompt,
        context: contextNodes.map((node) => node.id),
        requiresReferenceFiles: Boolean(
          intent && intentSources.some((node) => node.filePath),
        ),
        mode,
        budgetCap: Number(budget),
        allowedPlatforms: [selectedModel.provider],
        allowedModels: [selectedModel.key],
        autoExecute: mode === "auto",
        quality,
        aspectRatio: ratio,
        targetShotId: targetShot,
        autoCreateShot: selectedModel.kind === "video" && !targetShot,
        shotTitle: intentSources[0]?.title
          ? `${intentSources[0].title} · 动态镜头`
          : "素材实验镜头",
        duration: Number(duration),
        count: 1,
        skillId: skillId || null,
      };
      const created = await api<{ task: AgentTask }>(
        `/api/v2/projects/${encodeURIComponent(projectId)}/task-plans`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
          body: JSON.stringify(body),
        },
      );
      if (mode === "manual")
        await api(
          `/api/v2/projects/${encodeURIComponent(projectId)}/task-plans/${encodeURIComponent(created.task.id)}/confirm`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Creative-OS": "2",
            },
            body: "{}",
          },
        );
      setMessage(
        selectedModel.execution === "browser-member"
          ? "海螺任务已交给 2.0 浏览器伴侣：正在自动上传、填参并提交，结果会自动回到画布"
          : mode === "auto"
            ? "任务已按预算策略提交"
            : `${providerLabel(selectedModel.provider)} · ${selectedModel.label} 已提交`,
      );
      await onChanged();
    } catch (cause: any) {
      setMessage(cause.message);
    } finally {
      setBusy(false);
    }
  }
  async function askAgent() {
    if (!prompt.trim() || !selectedAgentModel) return;
    const next = [
      ...conversation,
      { role: "user" as const, content: prompt.trim() },
    ];
    setConversation(next);
    setPrompt("");
    setBusy(true);
    setMessage("");
    try {
      const result = await api<{ content: string }>(
        `/api/v2/projects/${encodeURIComponent(projectId)}/agent/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
          body: JSON.stringify({
            modelKey: selectedAgentModel.key,
            messages: next,
            context: contextNodes.map((node) => node.id),
          }),
        },
      );
      setConversation((current) => [
        ...current,
        { role: "assistant", content: result.content },
      ]);
    } catch (cause: any) {
      setMessage(cause.message);
    } finally {
      setBusy(false);
    }
  }
  async function createWritebackPreview() {
    if (!targetShot || !proposalValue.trim() || !contextNodes.length) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await api<{ proposal: AgentProposal }>(
        `/api/v2/projects/${encodeURIComponent(projectId)}/agent/proposals`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
          body: JSON.stringify({
            kind: "shot-update",
            title: "Agent 分镜字段建议",
            targetId: targetShot,
            contextIds: contextNodes.map((node) => node.id),
            patch: { [proposalField]: proposalValue.trim() },
            rationale: proposalRationale.trim(),
            sourceModel: selectedAgentModel?.key || "",
          }),
        },
      );
      setProposal(result.proposal);
      setMessage("已生成写回前差异预览，项目数据尚未改变");
    } catch (cause: any) {
      setMessage(cause.message);
    } finally {
      setBusy(false);
    }
  }
  async function decideProposal(decision: "accept" | "reject") {
    if (!proposal) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await api<{ proposal: AgentProposal }>(
        `/api/v2/projects/${encodeURIComponent(projectId)}/agent/proposals/${encodeURIComponent(proposal.id)}/${decision}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
          body: JSON.stringify(decision === "accept" ? { confirmed: true } : { reason: proposalRationale || "用户否决" }),
        },
      );
      setProposal(result.proposal);
      setMessage(decision === "accept" ? "已明确确认并写回项目正本" : "已否决并保留审计记录");
      await onChanged();
    } catch (cause: any) {
      setMessage(cause.message);
    } finally {
      setBusy(false);
    }
  }
  async function runSelectedSkill() {
    if (!skillId || !prompt.trim() || !contextNodes.length) return;
    setBusy(true);
    setMessage("");
    const selectedSkill = skills.find((skill) => skill.id === skillId);
    const stage = contextNodes[0]?.stage || graph?.project.stage || "intake";
    try {
      const result = await api<{ run: { id: string; status: string } }>(
        "/api/run-skill",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Creative-OS": "1" },
          body: JSON.stringify({
            projectId,
            skillId,
            stage,
            input: {
              instruction: prompt,
              contextNodes: contextNodes.map((node) => ({
                id: node.id,
                type: node.type,
                title: node.title,
                summary: node.summary,
                prompt: node.prompt,
                filePath: node.filePath,
              })),
            },
          }),
        },
      );
      setMessage(
        `${selectedSkill?.name || skillId} 已进入后台执行 · ${result.run.id.slice(-8)}`,
      );
      await onChanged();
    } catch (cause: any) {
      setMessage(cause.message);
    } finally {
      setBusy(false);
    }
  }
  async function confirm(taskId: string) {
    setBusy(true);
    setMessage("");
    try {
      await api(
        `/api/v2/projects/${encodeURIComponent(projectId)}/task-plans/${encodeURIComponent(taskId)}/confirm`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
          body: "{}",
        },
      );
      setMessage("已确认并提交到对应平台通道");
      await onChanged();
    } catch (cause: any) {
      setMessage(cause.message);
    } finally {
      setBusy(false);
    }
  }
  async function importMemberTaskResult(task: AgentTask, file: File) {
    const jobId = String(
      task.result?.job?.id || task.result?.jobs?.[0]?.id || "",
    );
    if (!jobId) {
      setMessage("海螺会员任务缺少本地 Job ID");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      await api(
        `/api/projects/${encodeURIComponent(projectId)}/generation-jobs/${encodeURIComponent(jobId)}/manual-member-result?name=${encodeURIComponent(file.name)}`,
        {
          method: "POST",
          headers: {
            "Content-Type": file.type || "application/octet-stream",
            "X-Creative-OS": "1",
          },
          body: file,
        },
      );
      setMessage("海螺结果已导回、入库、建节点并连接输入素材");
      await onChanged();
    } catch (cause: any) {
      setMessage(cause.message);
    } finally {
      setBusy(false);
    }
  }
  const tasks = graph?.tasks || [];
  const activeTaskStatuses = new Set([
    "awaiting-confirmation",
    "policy-approved",
    "queued",
    "preparing-files",
    "submitted",
    "generating",
    "rendering",
  ]);
  const activeTasks = tasks.filter((task) =>
    activeTaskStatuses.has(task.status),
  );
  const highlightedTask = activeTasks[0] || tasks[0] || null;
  const highlightedTaskIsActive = Boolean(
    highlightedTask && activeTaskStatuses.has(highlightedTask.status),
  );
  const highlightedBrowserMember = Boolean(
    highlightedTask &&
      highlightedTask.platform === "hailuo" &&
      (highlightedTask.result?.job?.mode === "browser-member" ||
        highlightedTask.result?.jobs?.[0]?.mode === "browser-member"),
  );
  return (
    <div className="dock-content agent-panel">
      <header>
        <div>
          <small>CREATIVE AGENT</small>
          <h2>今天一起创作</h2>
        </div>
        <button
          className="new-chat"
          onClick={() => {
            setConversation([]);
            setMessage("");
          }}
        >
          ＋ 新对话
        </button>
      </header>
      <Suspense fallback={<section className="project-intelligence intelligence-loading">正在读取项目记忆…</section>}>
        <ProjectIntelligence projectId={projectId} contextCount={contextNodes.filter((node) => Boolean(node.filePath)).length} refreshToken={conversation.length} />
      </Suspense>
      {conversation.length ? (
        <section className="agent-conversation">
          {conversation.map((item, index) => (
            <article key={index} data-role={item.role}>
              {item.role === "assistant" ? <span>Agent</span> : null}
              <p>{item.content}</p>
            </article>
          ))}
        </section>
      ) : (
        <section className="agent-welcome">
          <button
            onClick={() =>
              setPrompt("分析当前引用素材，先给我三个可执行方向，不要生成。")
            }
          >
            分析当前素材并提出方向
          </button>
          <button
            onClick={() =>
              setPrompt("根据当前引用建立镜头方案，说明每个镜头的目的。")
            }
          >
            建立镜头方案
          </button>
        </section>
      )}
      {intent ? (
        <section className="intent-card">
          <header>
            <div>
              <small>正在建立任务</small>
              <strong>{intent.label}</strong>
            </div>
            <button onClick={onClearIntent} aria-label="关闭当前任务意图">
              ×
            </button>
          </header>
          <div className="intent-flow">
            <div className="intent-sources">
              {intentSources.map((node) =>
                node.mediaKind === "image" && node.filePath ? (
                  <img
                    key={node.id}
                    src={fileUrl(projectId, node.filePath)}
                    alt={node.title}
                    crossOrigin="anonymous"
                  />
                ) : (
                  <span key={node.id}>
                    {typeLabels[node.type] || node.type}
                  </span>
                ),
              )}
            </div>
            <b>→</b>
            <span>{intent.kind === "video" ? "视频任务" : "图片任务"}</span>
          </div>
          <p>
            {intent.kind === "video" && !targetShot
              ? "提交计划时验证真实文件；确认执行时自动创建一个素材实验镜头并回连结果。"
              : "提交计划时验证真实文件、模型能力与引用上限，结果将回到画布并连接输入节点。"}
          </p>
        </section>
      ) : null}
      <section className="context-section">
        <div className="section-label">
          <span>任务上下文</span>
          {selectionNodes.length ? (
            <button
              className="agent-use-selection"
              onClick={() =>
                setContextIds((ids) => [
                  ...new Set([
                    ...ids,
                    ...selectionNodes.map((node) => node.id),
                  ]),
                ])
              }
            >
              引用当前选择 · {selectionNodes.length}
            </button>
          ) : (
            <small>{contextNodes.length} 个节点</small>
          )}
        </div>
        <div className="context-chips">
          {contextNodes.length ? (
            contextNodes.map((node) => (
              <button
                key={node.id}
                onClick={() =>
                  setContextIds((ids) => ids.filter((id) => id !== node.id))
                }
              >
                {node.mediaKind === "image" && node.filePath ? (
                  <img
                    src={fileUrl(projectId, node.filePath)}
                    alt=""
                    crossOrigin="anonymous"
                  />
                ) : (
                  <i>{typeLabels[node.type]?.slice(0, 2) || "节点"}</i>
                )}
                <span>
                  <strong>{node.title}</strong>
                  <small>
                    {node.filePath
                      ? "真实本地文件"
                      : typeLabels[node.type] || node.type}
                  </small>
                </span>
                <b>×</b>
              </button>
            ))
          ) : (
            <p>右侧 Agent 独立工作。点击「加入上下文」或按 @ 引用画布素材。</p>
          )}
        </div>
      </section>
      <section className="agent-writeback">
        <header>
          <div><small>AGENT WRITEBACK</small><strong>写回前差异预览</strong></div>
          <span>{targetShot ? `目标 ${targetShot}` : "先把一个分镜节点加入上下文"}</span>
        </header>
        {targetShot ? (
          <>
            <div className="agent-writeback-fields">
              <select value={proposalField} onChange={(event) => setProposalField(event.target.value as "prompt" | "purpose")} aria-label="Agent 建议写回字段">
                <option value="prompt">Prompt</option>
                <option value="purpose">镜头职责</option>
              </select>
              <button
                disabled={!conversation.some((item) => item.role === "assistant")}
                onClick={() => setProposalValue([...conversation].reverse().find((item) => item.role === "assistant")?.content || "")}
              >使用最近 Agent 回答</button>
            </div>
            <textarea value={proposalValue} onChange={(event) => setProposalValue(event.target.value)} placeholder="把 Agent 建议放到这里；建立预览不会改项目" />
            <input value={proposalRationale} onChange={(event) => setProposalRationale(event.target.value)} placeholder="为什么建议这样改（会进入审计）" />
            <button className="agent-preview-button" disabled={!proposalValue.trim() || busy} onClick={() => void createWritebackPreview()}>生成差异预览</button>
          </>
        ) : null}
        {proposal ? (
          <article className="agent-proposal-preview" data-status={proposal.status}>
            <header><strong>{proposal.title}</strong><span>{proposal.status === "preview" ? "待决定" : proposal.status === "accepted" ? "已接受" : "已否决"}</span></header>
            <div><section><small>写回前</small><pre>{JSON.stringify(proposal.before, null, 2)}</pre></section><section><small>写回后</small><pre>{JSON.stringify(proposal.after, null, 2)}</pre></section></div>
            {proposal.status === "preview" ? <footer><button onClick={() => void decideProposal("reject")}>否决</button><button className="accept" onClick={() => void decideProposal("accept")}>确认写回</button></footer> : null}
          </article>
        ) : null}
      </section>
      <section className="composer">
        <textarea
          value={prompt}
          onChange={(event) => {
            const value = event.target.value;
            setPrompt(value);
            if (value.endsWith("@")) setMenu("refs");
            if (value.endsWith("/")) setMenu("skills");
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && prompt.trim()) {
              event.preventDefault();
              askAgent();
            }
          }}
          placeholder="描述创意或需求，按 @ 引用素材，按 / 使用 Skill"
        />
        {menu ? (
          <div className="command-menu">
            <strong>{menu === "refs" ? "引用画布节点" : "调用 Skill"}</strong>
            {(menu === "refs"
              ? (graph?.nodes || [])
                  .filter(
                    (node) =>
                      node.type !== "generation-task" &&
                      node.type !== "skill-run",
                  )
                  .slice(0, 12)
              : skills.filter((skill) => skill.status === "synced").slice(0, 12)
            ).map((item: any) => (
              <button
                key={item.id}
                onClick={() => {
                  if (menu === "refs")
                    setContextIds((ids) => [...new Set([...ids, item.id])]);
                  else setSkillId(item.id);
                  setPrompt((value) => value.slice(0, -1));
                  setMenu(null);
                }}
              >
                {item.title || item.name}
              </button>
            ))}
          </div>
        ) : null}
        <div>
          <button onClick={() => setMenu(menu === "refs" ? null : "refs")}>
            @
          </button>
          <button onClick={() => setMenu(menu === "skills" ? null : "skills")}>
            /
          </button>
          <select
            aria-label="Agent 大语言模型"
            value={selectedAgentModel?.key || ""}
            onChange={(event) => {
              setAgentModelKey(event.target.value);
              window.localStorage.setItem(
                "creative-scene-agent-model",
                event.target.value,
              );
            }}
          >
            {agentModels.map((model) => (
              <option
                key={model.key}
                value={model.key}
                disabled={!model.available}
              >
                {model.label}
                {model.available ? "" : " · 待配置"}
              </option>
            ))}
          </select>
          <button
            className="agent-send"
            onClick={askAgent}
            disabled={!prompt.trim() || busy}
            aria-label="发送给 Agent"
          >
            ↑
          </button>
        </div>
      </section>
      <button
        className="execution-summary"
        aria-expanded={settingsOpen || Boolean(intent)}
        onClick={() => setSettingsOpen((value) => !value)}
      >
        <span>
          <small>生成设置</small>
          <strong>
            {compareMode
              ? `${comparisonModels.length} 平台并行 · 各 1 模型`
              : selectedModel
                ? `${providerLabel(selectedModel.provider)} · ${selectedModel.label}`
                : "选择模型"}
          </strong>
        </span>
        <em>
          {quality || "—"} · {ratio || "—"}
          {selectedModel?.kind === "video" ? ` · ${duration}s` : ""}
        </em>
        <b>{settingsOpen || intent ? "收起" : "调整"}</b>
      </button>
      {settingsOpen || intent ? (
        <div className="comparison-controls" data-active={compareMode}>
          <div className="generation-mode-tabs">
            <button
              className={!compareMode ? "active" : ""}
              onClick={() => setCompareMode(false)}
            >
              单模型
            </button>
            <button
              className={compareMode ? "active" : ""}
              onClick={() => setCompareMode(true)}
              disabled={selectedModel?.kind === "video"}
            >
              多平台对比
            </button>
          </div>
          {compareMode ? (
            <div className="comparison-models">
              <small>同一 Prompt 同时提交；每个平台只调用一个图片模型</small>
              {["dreamina", "pixverse", "higgsfield", "hailuo"].map(
                (provider) => {
                  const providerModels = models.filter(
                    (model) =>
                      model.kind === "image" && model.provider === provider,
                  );
                  const current = comparisonModels.find(
                    (model) => model.provider === provider,
                  );
                  if (!providerModels.length) return null;
                  return (
                    <label key={provider} className={current ? "enabled" : ""}>
                      <input
                        type="checkbox"
                        checked={Boolean(current)}
                        onChange={(event) =>
                          setCompareModelKeys((keys) =>
                            event.target.checked
                              ? [
                                  ...keys.filter(
                                    (key) =>
                                      models.find((model) => model.key === key)
                                        ?.provider !== provider,
                                  ),
                                  providerModels[0].key,
                                ]
                              : keys.filter(
                                  (key) =>
                                    models.find((model) => model.key === key)
                                      ?.provider !== provider,
                                ),
                          )
                        }
                      />
                      <span>{providerLabel(provider)}</span>
                      <select
                        disabled={!current}
                        value={current?.key || providerModels[0].key}
                        onChange={(event) =>
                          setCompareModelKeys((keys) => [
                            ...keys.filter(
                              (key) =>
                                models.find((model) => model.key === key)
                                  ?.provider !== provider,
                            ),
                            event.target.value,
                          ])
                        }
                      >
                        {providerModels.map((model) => (
                          <option key={model.key} value={model.key}>
                            {model.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  );
                },
              )}
            </div>
          ) : null}
        </div>
      ) : null}
      {settingsOpen || intent ? (
        <section className="agent-settings">
          <label>
            <span>Skill（独立执行）</span>
            <div className="skill-control">
              <select
                value={skillId}
                onChange={(event) => setSkillId(event.target.value)}
              >
                <option value="">不调用 Skill</option>
                {skills
                  .filter((skill) => skill.status === "synced")
                  .map((skill) => (
                    <option key={skill.id} value={skill.id}>
                      {skill.name}
                      {skill.executionMode === "background" ? "" : " · 需监督"}
                    </option>
                  ))}
              </select>
              <button
                onClick={runSelectedSkill}
                disabled={
                  !skillId || busy || !prompt.trim() || !contextNodes.length
                }
              >
                调用
              </button>
            </div>
          </label>
          <label>
            <span>平台与模型</span>
            <select
              value={modelKey}
              onChange={(event) => setModelKey(event.target.value)}
            >
              {["dreamina", "pixverse", "higgsfield", "hailuo"].map(
                (provider) => {
                  const providerModels = availableModels.filter(
                    (model) => model.provider === provider,
                  );
                  return providerModels.length ? (
                    <optgroup key={provider} label={providerLabel(provider)}>
                      {providerModels.map((model) => (
                        <option key={model.key} value={model.key}>
                          {model.kind === "image" ? "图片" : "视频"} ·{" "}
                          {model.label}
                        </option>
                      ))}
                    </optgroup>
                  ) : null;
                },
              )}
            </select>
          </label>
          <div
            className={`setting-row ${selectedModel?.kind === "video" ? "triple" : ""}`}
          >
            <label>
              <span>分辨率</span>
              <select
                value={quality}
                onChange={(event) => setQuality(event.target.value)}
              >
                {selectedModel?.qualities.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </label>
            <label>
              <span>画幅</span>
              <select
                value={ratio}
                onChange={(event) => setRatio(event.target.value)}
              >
                {selectedModel?.ratios.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </label>
            {selectedModel?.kind === "video" ? (
              <label>
                <span>时长</span>
                <select
                  aria-label="Agent 视频时长"
                  value={duration}
                  onChange={(event) => setDuration(event.target.value)}
                >
                  {durationOptions(selectedModel).map((item) => (
                    <option key={item} value={item}>
                      {item} 秒
                    </option>
                  ))}
                </select>
                <small>{durationOptions(selectedModel).join(" / ")} 秒</small>
              </label>
            ) : null}
          </div>
          {selectedModel ? (
            <div className="model-contract">
              <span>{providerLabel(selectedModel.provider)}</span>
              <span>
                {selectedModel.kind === "image" ? "生图/改图" : "视频生成"}
              </span>
              <span>
                {selectedModel.execution === "browser-member"
                  ? "浏览器自动桥接"
                  : selectedModel.execution === "manual-member"
                    ? "会员导回兜底"
                    : selectedModel.execution || "CLI/平台"}
              </span>
              <span>
                {selectedModel.billing === "unlimited"
                  ? "Unlimited"
                  : selectedModel.billing === "membership"
                    ? "会员权益"
                    : "积分规则"}
              </span>
              <span>参考图 ≤ {selectedModel.maxReferences ?? "按模型"}</span>
            </div>
          ) : null}
          {selectedModel?.kind === "video" ? (
            <div className="target-shot-contract">
              <span>目标镜头</span>
              <strong>{targetShotNode?.title || "自动创建素材实验镜头"}</strong>
              <small>
                {targetShot
                  ? "生成 Take 将归入此镜头"
                  : "确认提交时创建，并引用当前图片"}
              </small>
            </div>
          ) : null}
          <div className="mode-switch">
            <button
              className={mode === "manual" ? "active" : ""}
              onClick={() => setMode("manual")}
            >
              <strong>单次提交</strong>
              <small>
                {selectedModel?.execution === "browser-member"
                  ? "自动上传、填参并提交"
                  : "按钮上先显示计费"}
              </small>
            </button>
            <button
              className={mode === "auto" ? "active" : ""}
              onClick={() => setMode("auto")}
              disabled={["browser-member", "manual-member"].includes(
                selectedModel?.execution || "",
              )}
            >
              <strong>自动执行</strong>
              <small>
                {["browser-member", "manual-member"].includes(
                  selectedModel?.execution || "",
                )
                  ? "会员网页仅允许本人发起"
                  : "受预算策略限制"}
              </small>
            </button>
          </div>
          {mode === "auto" ? (
            <label>
              <span>本次预算上限（积分）</span>
              <input
                type="number"
                min="1"
                value={budget}
                onChange={(event) => setBudget(event.target.value)}
                placeholder="必须明确填写"
              />
            </label>
          ) : null}
        </section>
      ) : null}
      <button
        className="agent-submit"
        onClick={createPlan}
        disabled={
          busy ||
          !prompt.trim() ||
          !selectedModel ||
          (compareMode
            ? comparisonModels.length < 2
            : !contextNodes.length && !selectedModel.modes.includes("text"))
        }
      >
        {busy
          ? "正在建立任务…"
          : compareMode
            ? `同时提交 ${comparisonModels.length} 个模型 · 各生成 1 张`
            : selectedModel?.execution === "browser-member"
              ? "在海螺提交 · 会员权益"
              : mode === "auto"
                ? "按预算策略执行"
                : "提交生成"}
      </button>
      {message ? <p className="agent-message">{message}</p> : null}
      {highlightedTask ? (
        <section className="task-list">
          <div className="section-label task-list-heading">
            <span>{activeTasks.length ? "进行中" : "最近任务"}</span>
            <button onClick={onOpenTaskHistory}>全部 {tasks.length} 条</button>
          </div>
          <article data-active={highlightedTaskIsActive}>
            <header className="task-summary">
              <i data-status={highlightedTask.status} />
              <strong>
                {highlightedTask.operation === "image" ? "图片" : "视频"} ·{" "}
                {highlightedTask.model_key.split(":").at(-1)}
              </strong>
              <small>
                {statusLabels[highlightedTask.status] || highlightedTask.status}
              </small>
            </header>
            {highlightedTaskIsActive || highlightedTask.status === "failed" ? (
              <p className="task-prompt">{highlightedTask.prompt}</p>
            ) : null}
            <div className="task-meta">
              <span>{providerLabel(highlightedTask.platform)}</span>
              <b>·</b>
              <span>
                {highlightedTask.billing === "unlimited"
                  ? "Unlimited 免积分"
                  : highlightedTask.billing === "membership"
                    ? "会员权益 · 以平台页面为准"
                    : highlightedTask.billing === "verified-zero"
                      ? "已核验 0 积分"
                      : "计费以平台返回为准"}
              </span>
              {highlightedTask.budget_cap ? (
                <>
                  <b>·</b>
                  <span>上限 {highlightedTask.budget_cap}</span>
                </>
              ) : null}
            </div>
            {highlightedTask.status === "preparing-files" ? (
              <em className="task-browser-help">
                {highlightedBrowserMember
                  ? "2.0 浏览器伴侣正在自动上传素材、填写参数并提交海螺。"
                  : "浏览器任务已打开，等待 2.0 浏览器伴侣接管。"}
              </em>
            ) : null}
            {highlightedBrowserMember && highlightedTask.status === "failed" ? (
              <div className="member-task-actions">
                <span>自动桥接失败时的临时兜底</span>
                <button
                  onClick={() => memberTaskInputRef.current?.click()}
                  disabled={busy}
                >
                  导回已下载结果
                </button>
                <input
                  ref={memberTaskInputRef}
                  hidden
                  type="file"
                  accept={
                    highlightedTask.operation === "video"
                      ? "video/mp4,video/quicktime,video/webm"
                      : "image/png,image/jpeg,image/webp"
                  }
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file)
                      void importMemberTaskResult(highlightedTask, file);
                    event.currentTarget.value = "";
                  }}
                />
              </div>
            ) : null}
            {highlightedTask.error ? <em>{highlightedTask.error}</em> : null}
            {highlightedTask.status === "awaiting-confirmation" ? (
              <footer>
                <span>点击后自动提交到所选平台</span>
                <button
                  onClick={() => confirm(highlightedTask.id)}
                  disabled={busy}
                >
                  确认并提交
                </button>
              </footer>
            ) : null}
            {highlightedTask.estimated_rule &&
            (highlightedTaskIsActive || highlightedTask.status === "failed") ? (
              <details>
                <summary>计费与执行信息</summary>
                <p>{highlightedTask.estimated_rule}</p>
              </details>
            ) : null}
          </article>
        </section>
      ) : null}
    </div>
  );
}

function Inspector({
  node,
  graph,
  projectId,
  onPreview,
  onSelect,
  onChanged,
}: {
  node: GraphNode | null;
  graph: GraphPayload | null;
  projectId: string;
  onPreview: (node: GraphNode) => void;
  onSelect: (id: string) => void;
  onChanged: () => Promise<unknown>;
}) {
  const [reviewNote, setReviewNote] = useState("");
  const [reviewScore, setReviewScore] = useState("80");
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewMessage, setReviewMessage] = useState("");
  useEffect(() => {
    setReviewNote(String(node?.metadata?.note || ""));
    setReviewScore(String(node?.metadata?.score || 80));
    setReviewMessage("");
  }, [node?.id]);
  if (!node || !graph)
    return (
      <div className="dock-empty">
        <span>关系检查器</span>
        <h2>选择一个节点</h2>
        <p>
          查看来源、去向、版本、引用镜头、模型、Prompt、文件位置和任务状态。
        </p>
      </div>
    );
  const inspectedNode = node;
  const provenance = new Set([
    "derived-from",
    "references",
    "version-of",
    "generated-by",
  ]);
  const sources: { edge: GraphEdge; node: GraphNode }[] = [];
  const destinations: { edge: GraphEdge; node: GraphNode }[] = [];
  for (const edge of graph.edges.filter(
    (item) => item.source === node.id || item.target === node.id,
  )) {
    const selectedIsSource = edge.source === node.id;
    const other = graph.nodes.find(
      (item) => item.id === (selectedIsSource ? edge.target : edge.source),
    );
    if (!other) continue;
    const pointsToOrigin = provenance.has(edge.predicate);
    const bucket = selectedIsSource === pointsToOrigin ? sources : destinations;
    bucket.push({ edge, node: other });
  }
  const versionPredicates = new Set([
    "derived-from",
    "version-of",
    "selected-as-main",
  ]);
  const versionIds = new Set([node.id]);
  const versionQueue = [node.id];
  while (versionQueue.length) {
    const current = versionQueue.shift()!;
    for (const edge of graph.edges) {
      if (!versionPredicates.has(edge.predicate)) continue;
      const related =
        edge.source === current
          ? edge.target
          : edge.target === current
            ? edge.source
            : "";
      if (related && !versionIds.has(related)) {
        versionIds.add(related);
        versionQueue.push(related);
      }
    }
  }
  const versionNodes = graph.nodes
    .filter(
      (item) =>
        versionIds.has(item.id) &&
        Boolean(item.filePath) &&
        ["image", "video"].includes(item.mediaKind),
    )
    .sort((a, b) =>
      String(a.createdAt || a.updatedAt || "").localeCompare(
        String(b.createdAt || b.updatedAt || ""),
      ),
    );
  async function submitReview(verdict: "approved" | "changes" | "rejected") {
    setReviewBusy(true);
    setReviewMessage("");
    try {
      await api(
        `/api/v2/projects/${encodeURIComponent(projectId)}/graph/nodes/${encodeURIComponent(inspectedNode.id)}/review`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
          body: JSON.stringify({
            verdict,
            note: reviewNote,
            score: Number(reviewScore),
          }),
        },
      );
      setReviewMessage(
        verdict === "approved"
          ? "已通过并选为主 Take，可进入粗剪"
          : verdict === "changes"
            ? "已记录待修改意见"
            : "已淘汰该 Take",
      );
      await onChanged();
    } catch (cause: any) {
      setReviewMessage(cause.message);
    } finally {
      setReviewBusy(false);
    }
  }
  return (
    <div className="dock-content inspector">
      <header>
        <small>{typeLabels[node.type] || node.type}</small>
        <h2>{node.title}</h2>
        <span data-status={node.status}>
          {statusLabels[node.status] || node.status}
        </span>
      </header>
      {node.filePath ? (
        <button className="inspector-media" onClick={() => onPreview(node)}>
          {node.mediaKind === "image" ? (
            <img
              src={fileUrl(projectId, node.filePath)}
              alt={node.title}
              crossOrigin="anonymous"
            />
          ) : node.mediaKind === "video" ? (
            <video
              src={fileUrl(projectId, node.filePath)}
              muted
              crossOrigin="anonymous"
            />
          ) : (
            <span>打开文件</span>
          )}
        </button>
      ) : null}
      {node.type === "video-take" ? (
        <section className="review-card">
          <div className="section-label">
            <span>导演审片</span>
            <small>通过后自动选主</small>
          </div>
          <label>
            <span>评分</span>
            <input
              type="number"
              min="0"
              max="100"
              value={reviewScore}
              onChange={(event) => setReviewScore(event.target.value)}
            />
          </label>
          <label>
            <span>审片意见</span>
            <textarea
              value={reviewNote}
              onChange={(event) => setReviewNote(event.target.value)}
              placeholder="动作、主体一致性、镜头、声音与可用范围"
            />
          </label>
          <div>
            <button
              className="approve"
              onClick={() => void submitReview("approved")}
              disabled={reviewBusy}
            >
              通过并选主
            </button>
            <button
              onClick={() => void submitReview("changes")}
              disabled={reviewBusy}
            >
              待修改
            </button>
            <button
              className="reject"
              onClick={() => void submitReview("rejected")}
              disabled={reviewBusy}
            >
              淘汰
            </button>
          </div>
          {reviewMessage ? <p>{reviewMessage}</p> : null}
        </section>
      ) : null}
      <dl>
        <div>
          <dt>阶段</dt>
          <dd>{stageLabels[node.stage] || node.stage}</dd>
        </div>
        <div>
          <dt>平台 / 模型</dt>
          <dd>
            {node.platform || "—"} {node.model || ""}
          </dd>
        </div>
        <div>
          <dt>任务号</dt>
          <dd>{node.taskNumber || "—"}</dd>
        </div>
        <div>
          <dt>文件位置</dt>
          <dd>{node.filePath || "—"}</dd>
        </div>
      </dl>
      {node.prompt ? (
        <section>
          <h3>Prompt</h3>
          <p>{node.prompt}</p>
        </section>
      ) : null}
      {versionNodes.length > 1 ? (
        <section className="version-trail">
          <div className="section-label">
            <span>版本链</span>
            <small>{versionNodes.length} 个可见版本</small>
          </div>
          <div>
            {versionNodes.map((item, index) => (
              <button
                key={item.id}
                className={item.id === node.id ? "active" : ""}
                onClick={() => onSelect(item.id)}
                title={item.title}
              >
                {item.mediaKind === "image" ? (
                  <img
                    src={fileUrl(projectId, item.filePath)}
                    alt=""
                    crossOrigin="anonymous"
                  />
                ) : (
                  <video src={fileUrl(projectId, item.filePath)} muted />
                )}
                <span>V{index + 1}</span>
                {item.status === "main" || item.status === "selected" ? (
                  <i>主</i>
                ) : null}
              </button>
            ))}
          </div>
        </section>
      ) : null}
      <RelationList title="来源" items={sources} onSelect={onSelect} />
      <RelationList title="去向" items={destinations} onSelect={onSelect} />
    </div>
  );
}

function RelationList({
  title,
  items,
  onSelect,
}: {
  title: string;
  items: { edge: GraphEdge; node: GraphNode }[];
  onSelect?: (id: string) => void;
}) {
  return (
    <section className="relation-list">
      <h3>
        {title} · {items.length}
      </h3>
      {items.length ? (
        items.map(({ edge, node }) => (
          <button key={edge.id} onClick={() => onSelect?.(node.id)}>
            <span>{relationLabels[edge.predicate] || edge.predicate}</span>
            <strong>{node.title}</strong>
            <small>{typeLabels[node.type] || node.type}</small>
          </button>
        ))
      ) : (
        <p>暂无关系</p>
      )}
    </section>
  );
}

function MediaReviewBoard({
  nodes,
  projectId,
  onClose,
  onPreview,
  onCompare,
  onSetMain,
  onLabel,
  onHide,
}: {
  nodes: GraphNode[];
  projectId: string;
  onClose: () => void;
  onPreview: (node: GraphNode) => void;
  onCompare: (nodes: GraphNode[]) => void;
  onSetMain: (node: GraphNode) => void;
  onLabel: (node: GraphNode, label: "needs-review" | "backup" | "changes" | "rejected") => Promise<void>;
  onHide: (nodes: GraphNode[]) => Promise<void>;
}) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [provider, setProvider] = useState("all");
  const [promptGroup, setPromptGroup] = useState("all");
  const [resultStatus, setResultStatus] = useState("all");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [session, setSession] = useState<ReviewSession | null>(null);
  const [reviewMessage, setReviewMessage] = useState("");
  const [scoreDrafts, setScoreDrafts] = useState<Record<string, { scores: Record<string, number>; reason: string }>>({});
  const promptGroups = useMemo(() => {
    const groups = new Map<string, { prompt: string; count: number }>();
    for (const node of nodes) {
      const prompt = String(node.prompt || "无 Prompt").trim();
      const key = prompt.toLowerCase().replace(/\s+/g, " ").slice(0, 160);
      const current = groups.get(key);
      groups.set(key, { prompt, count: (current?.count || 0) + 1 });
    }
    return [...groups.entries()].filter(([, value]) => value.count > 1);
  }, [nodes]);
  const providers = [...new Set(nodes.map((node) => node.platform).filter(Boolean))];
  const visibleNodes = nodes.filter((node) => {
    const key = String(node.prompt || "无 Prompt")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ")
      .slice(0, 160);
    return (
      (provider === "all" || node.platform === provider) &&
      (promptGroup === "all" || key === promptGroup) &&
      (resultStatus === "all" ||
        (resultStatus === "needs-review"
          ? ["ready", "candidate", "pending", "needs-review"].includes(node.status)
          : node.status === resultStatus)) &&
      (!query ||
        (node.title + node.prompt + node.platform + node.model)
          .toLowerCase()
          .includes(query.toLowerCase()))
    );
  });
  const selected = selectedIds
    .map((id) => nodes.find((node) => node.id === id))
    .filter(Boolean) as GraphNode[];
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
  function toggle(id: string) {
    setSelectedIds((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : current.length >= 12 ? current : [...current, id],
    );
  }
  async function createBlindReview() {
    if (selected.length < 2) return;
    setBusy(true);
    setReviewMessage("");
    try {
      const result = await api<{ session: ReviewSession }>(
        `/api/v2/projects/${encodeURIComponent(projectId)}/review-sessions`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
          body: JSON.stringify({ nodeIds: selected.map((node) => node.id), blind: true, title: "同输入公平盲审" }),
        },
      );
      setSession(result.session);
      setScoreDrafts(Object.fromEntries(result.session.candidates.map((candidate) => [candidate.id, {
        scores: { clarity: 80, stability: 80, consistency: 80, composition: 80, textSafety: 80 },
        reason: "",
      }])));
      setReviewMessage("同输入已锁定；模型名隐藏，自动质检只提供风险提示");
    } catch (cause: any) {
      setReviewMessage(cause.message);
    } finally {
      setBusy(false);
    }
  }
  async function scoreCandidate(candidate: ReviewCandidate, winner = false) {
    if (!session) return;
    const draft = scoreDrafts[candidate.id];
    if (!draft?.reason.trim()) {
      setReviewMessage("评分需要填写选择理由");
      return;
    }
    setBusy(true);
    try {
      const result = await api<{ session: ReviewSession }>(
        `/api/v2/projects/${encodeURIComponent(projectId)}/review-sessions/${encodeURIComponent(session.id)}/candidates/${encodeURIComponent(candidate.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
          body: JSON.stringify({ ...draft, winner }),
        },
      );
      setSession(result.session);
      setReviewMessage(winner ? "胜出结论和理由已持久化；仍可保持盲审后再揭晓" : "评分与理由已保存");
    } catch (cause: any) {
      setReviewMessage(cause.message);
    } finally {
      setBusy(false);
    }
  }
  async function revealModels() {
    if (!session) return;
    setBusy(true);
    try {
      const result = await api<{ session: ReviewSession }>(
        `/api/v2/projects/${encodeURIComponent(projectId)}/review-sessions/${encodeURIComponent(session.id)}/reveal`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Creative-OS": "2" },
          body: "{}",
        },
      );
      setSession(result.session);
      setReviewMessage("模型与平台已揭晓");
    } catch (cause: any) {
      setReviewMessage(cause.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="media-viewer review-board" onClick={onClose}>
      <div onClick={(event) => event.stopPropagation()}>
        <header>
          <div>
            <small>MULTI-MODEL REVIEW</small>
            <strong>多模型审片 · {nodes.length} 张</strong>
          </div>
          <div className="review-board-filters">
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索模型、平台或 Prompt"
              aria-label="搜索审片素材"
            />
            <select
              value={provider}
              onChange={(event) => setProvider(event.target.value)}
              aria-label="按平台筛选"
            >
              <option value="all">全部平台</option>
              {providers.map((item) => (
                <option key={item} value={item}>
                  {providerLabel(item)}
                </option>
              ))}
            </select>
            <select
              value={promptGroup}
              onChange={(event) => setPromptGroup(event.target.value)}
              aria-label="按同一 Prompt 筛选"
            >
              <option value="all">全部批次</option>
              {promptGroups.map(([key, value], index) => (
                <option key={key} value={key}>
                  同 Prompt {index + 1} · {value.count} 张
                </option>
              ))}
            </select>
            <select
              value={resultStatus}
              onChange={(event) => setResultStatus(event.target.value)}
              aria-label="按结果状态筛选"
            >
              <option value="all">全部结果</option>
              <option value="needs-review">待审</option>
              <option value="main">主版本</option>
              <option value="backup">备选</option>
              <option value="changes">待修改</option>
              <option value="rejected">淘汰</option>
            </select>
          </div>
          <button onClick={onClose} aria-label="关闭多模型审片">
            ×
          </button>
        </header>
        {session ? (
          <section className="fair-review-session">
            <header>
              <div><small>FAIR REVIEW · INPUT LOCKED</small><strong>{session.title}</strong><span>{session.revealedAt ? "模型已揭晓" : "盲审中 · 模型名隐藏"}</span></div>
              <button disabled={Boolean(session.revealedAt) || busy} onClick={() => void revealModels()}>揭晓模型</button>
            </header>
            <div className="fair-review-candidates">
              {session.candidates.map((candidate) => {
                const draft = scoreDrafts[candidate.id] || { scores: { clarity: 80, stability: 80, consistency: 80, composition: 80, textSafety: 80 }, reason: "" };
                const qc = candidate.qc || {};
                return <article key={candidate.id} data-winner={session.winnerCandidateId === candidate.id}>
                  <header><b>{candidate.blindLabel}</b><div><strong>{candidate.title}</strong><small>{candidate.provider ? `${providerLabel(candidate.provider)} · ${candidate.modelKey}` : "模型隐藏"}</small></div>{candidate.overallScore !== null ? <em>{candidate.overallScore}</em> : null}</header>
                  {session.mediaKind === "video" ? (
                    <video src={coreBase() + candidate.previewUrl} controls preload="metadata" crossOrigin="anonymous" />
                  ) : (
                    <img src={coreBase() + candidate.previewUrl} alt={`候选 ${candidate.blindLabel}`} crossOrigin="anonymous" />
                  )}
                  <div className="qc-flags">
                    <span data-risk={Boolean(qc.resolutionRisk)}>分辨率 {qc.width || "?"}×{qc.height || "?"}</span>
                    <span data-risk={Boolean(qc.ratioMismatch)}>画幅 {qc.ratioMismatch ? "偏差" : "通过"}</span>
                    <span data-risk={qc.blackBarRisk === true}>黑边 {qc.blackBarRisk === true ? "风险" : qc.blackBarRisk === "manual-review" ? "需人工" : "未见"}</span>
                    <span data-risk={qc.blurRisk === true}>模糊 {qc.blurRisk === true ? "风险" : qc.blurRisk === "manual-review" ? "需人工" : "未见"}</span>
                    <span data-risk={Boolean(qc.duplicateRisk && qc.duplicateRisk !== "pending-batch-check")}>重复 {qc.duplicateRisk ? "风险" : "未见"}</span>
                    <span data-risk={qc.watermarkRisk !== "manual-review"}>水印 {qc.watermarkRisk === "manual-review" ? "需人工" : "文件名信号"}</span>
                  </div>
                  <div className="fair-score-grid">
                    {([["clarity", "清晰"], ["stability", "稳定"], ["consistency", "一致"], ["composition", "构图"], ["textSafety", "文字安全"]] as const).map(([key, label]) => <label key={key}><span>{label}<b>{draft.scores[key]}</b></span><input type="range" min="0" max="100" value={draft.scores[key]} onChange={(event) => setScoreDrafts((current) => ({ ...current, [candidate.id]: { ...draft, scores: { ...draft.scores, [key]: Number(event.target.value) } } }))} /></label>)}
                  </div>
                  <textarea value={draft.reason} onChange={(event) => setScoreDrafts((current) => ({ ...current, [candidate.id]: { ...draft, reason: event.target.value } }))} placeholder="必须写选择理由" />
                  <footer><button disabled={busy} onClick={() => void scoreCandidate(candidate, false)}>保存评分</button><button className="winner" disabled={busy} onClick={() => void scoreCandidate(candidate, true)}>选为胜出</button></footer>
                </article>;
              })}
            </div>
            <p>{reviewMessage || "自动质检只提示可计算风险；水印、叙事正确性和审美仍需人工判断。"}</p>
          </section>
        ) : null}
        <section className="review-board-grid">
          {visibleNodes.map((node) => {
            const selectedIndex = selectedIds.indexOf(node.id);
            const isMain = ["main", "selected"].includes(node.status);
            return (
              <article key={node.id} data-selected={selectedIndex >= 0}>
                <button
                  className="review-board-image"
                  onClick={() => {
                    onClose();
                    onPreview(node);
                  }}
                  title="打开沉浸预览"
                >
                  <img
                    src={fileUrl(projectId, node.filePath)}
                    alt={node.title}
                    crossOrigin="anonymous"
                  />
                </button>
                <button
                  className="review-board-select"
                  onClick={() => toggle(node.id)}
                  aria-label={selectedIndex >= 0 ? "取消对比选择" : "加入对比选择"}
                >
                  {selectedIndex >= 0 ? (selectedIndex === 0 ? "A" : "B") : "+"}
                </button>
                {isMain ? <span className="review-main-badge">主版本</span> : null}
                <footer>
                  <strong>{node.title}</strong>
                  <span>
                    {providerLabel(node.platform)} · {node.model || "本地素材"}
                  </span>
                  <p>{node.prompt || "无 Prompt 记录"}</p>
                  <div className="review-result-actions">
                    <button onClick={() => onSetMain(node)}>主版本</button>
                    <button onClick={() => void onLabel(node, "backup")}>备选</button>
                    <button onClick={() => void onLabel(node, "needs-review")}>待审</button>
                    <button onClick={() => void onLabel(node, "changes")}>待修改</button>
                    <button onClick={() => void onLabel(node, "rejected")}>淘汰</button>
                  </div>
                </footer>
              </article>
            );
          })}
          {!visibleNodes.length ? (
            <div className="review-board-empty">当前筛选没有图片</div>
          ) : null}
        </section>
        <footer className="review-board-actions">
          <span>已选 {selected.length}/12 · 2 张可精细 A/B，2–12 张可建立同输入盲审</span>
          <button
            onClick={() => {
              onClose();
              onCompare(selected);
            }}
            disabled={selected.length !== 2}
          >
            对比 A / B
          </button>
          <button
            onClick={() => selected[0] && onSetMain(selected[0])}
            disabled={selected.length !== 1}
          >
            设为主版本
          </button>
          <button disabled={selected.length < 2 || busy} onClick={() => void createBlindReview()}>
            {busy ? "检查中…" : "建立盲审会话"}
          </button>
          <button
            className="danger"
            disabled={!selected.length || busy}
            onClick={async () => {
              setBusy(true);
              await onHide(selected);
              setSelectedIds([]);
              setBusy(false);
            }}
          >
            {busy ? "处理中…" : "移出画布"}
          </button>
        </footer>
      </div>
    </div>
  );
}

function MediaViewer({
  node,
  nodes,
  projectId,
  onNodeChange,
  onClose,
}: {
  node: GraphNode;
  nodes: GraphNode[];
  projectId: string;
  onNodeChange: (node: GraphNode) => void;
  onClose: () => void;
}) {
  const url = fileUrl(projectId, node.filePath);
  const stageRef = useRef<HTMLElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    originX: number;
    originY: number;
  } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [baseScale, setBaseScale] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [naturalSize, setNaturalSize] = useState({ width: 0, height: 0 });
  const [showInfo, setShowInfo] = useState(false);
  const currentIndex = Math.max(0, nodes.findIndex((item) => item.id === node.id));
  const actualPercent = Math.max(1, Math.round(baseScale * zoom * 100));
  const setRelativeZoom = (next: number) => {
    setZoom(Math.max(0.25, Math.min(8, next)));
    if (next <= 1) setPan({ x: 0, y: 0 });
  };
  const fit = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };
  const oneToOne = () => {
    setRelativeZoom(baseScale > 0 ? 1 / baseScale : 1);
    setPan({ x: 0, y: 0 });
  };
  const navigate = (direction: number) => {
    if (nodes.length < 2) return;
    const next = (currentIndex + direction + nodes.length) % nodes.length;
    onNodeChange(nodes[next]);
  };
  useEffect(() => {
    fit();
    setNaturalSize({ width: 0, height: 0 });
  }, [node.id]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      else if (event.key === "ArrowLeft") navigate(-1);
      else if (event.key === "ArrowRight") navigate(1);
      else if (event.key === "0") fit();
      else if (event.key === "1" && node.mediaKind === "image") oneToOne();
      else if (["+", "="].includes(event.key)) setRelativeZoom(zoom * 1.25);
      else if (event.key === "-") setRelativeZoom(zoom / 1.25);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, node.id, nodes, currentIndex, zoom, baseScale]);
  function measureImage(image: HTMLImageElement) {
    const stage = stageRef.current;
    if (!stage || !image.naturalWidth || !image.naturalHeight) return;
    const nextBase = Math.min(
      stage.clientWidth / image.naturalWidth,
      stage.clientHeight / image.naturalHeight,
    );
    setNaturalSize({ width: image.naturalWidth, height: image.naturalHeight });
    setBaseScale(nextBase);
  }
  return (
    <div
      className="media-viewer media-preview-viewer"
      aria-label={"全屏查看：" + node.title}
      onClick={onClose}
    >
      <div onClick={(event) => event.stopPropagation()}>
        <header>
          <button
            className="preview-nav"
            onClick={() => navigate(-1)}
            disabled={nodes.length < 2}
            aria-label="上一个素材"
          >
            ‹
          </button>
          <div>
            <small>
              {typeLabels[node.type] || node.type} · {currentIndex + 1}/{nodes.length}
            </small>
            <strong>{node.title}</strong>
          </div>
          <nav className="preview-inspector-controls" aria-label="预览检查工具">
            {node.mediaKind === "image" ? (
              <>
                <button onClick={() => setRelativeZoom(zoom / 1.25)} aria-label="缩小">
                  −
                </button>
                <button onClick={fit} title="快捷键 0">
                  适应
                </button>
                <button onClick={oneToOne} title="快捷键 1">
                  1:1
                </button>
                <button onClick={() => setRelativeZoom(zoom * 1.25)} aria-label="放大">
                  ＋
                </button>
                <span>{actualPercent}%</span>
              </>
            ) : null}
            <button
              className={showInfo ? "active" : ""}
              onClick={() => setShowInfo((value) => !value)}
            >
              信息
            </button>
            <a href={downloadFileUrl(projectId, node.filePath)} download>
              下载
            </a>
          </nav>
          <button
            className="preview-nav"
            onClick={() => navigate(1)}
            disabled={nodes.length < 2}
            aria-label="下一个素材"
          >
            ›
          </button>
          <button onClick={onClose} aria-label="关闭全屏预览">
            ×
          </button>
        </header>
        <section
          ref={stageRef}
          className="media-preview-stage"
          data-zoomed={zoom > 1}
          onWheel={(event) => {
            if (node.mediaKind !== "image") return;
            event.preventDefault();
            setRelativeZoom(zoom * (event.deltaY < 0 ? 1.12 : 0.89));
          }}
          onPointerDown={(event) => {
            if (node.mediaKind !== "image" || zoom <= 1) return;
            dragRef.current = {
              pointerId: event.pointerId,
              x: event.clientX,
              y: event.clientY,
              originX: pan.x,
              originY: pan.y,
            };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const drag = dragRef.current;
            if (!drag || drag.pointerId !== event.pointerId) return;
            setPan({
              x: drag.originX + event.clientX - drag.x,
              y: drag.originY + event.clientY - drag.y,
            });
          }}
          onPointerUp={() => {
            dragRef.current = null;
          }}
        >
          {node.mediaKind === "image" ? (
            <img
              className="media-preview-media"
              src={url}
              alt={node.title}
              crossOrigin="anonymous"
              draggable={false}
              onLoad={(event) => measureImage(event.currentTarget)}
              style={{
                transform:
                  "translate(" + pan.x + "px," + pan.y + "px) scale(" +
                  baseScale * zoom +
                  ")",
              }}
            />
          ) : (
            <video src={url} controls autoPlay crossOrigin="anonymous" />
          )}
          {showInfo ? (
            <aside className="media-preview-info">
              <small>ASSET INSPECTOR</small>
              <strong>{node.title}</strong>
              <dl>
                <div><dt>分辨率</dt><dd>{naturalSize.width ? naturalSize.width + " × " + naturalSize.height : "读取中"}</dd></div>
                <div><dt>平台</dt><dd>{providerLabel(node.platform) || "本地"}</dd></div>
                <div><dt>模型</dt><dd>{node.model || "—"}</dd></div>
                <div><dt>文件</dt><dd>{node.filePath}</dd></div>
                <div><dt>时间</dt><dd>{node.createdAt || node.updatedAt || "—"}</dd></div>
              </dl>
              {node.prompt ? <p>{node.prompt}</p> : null}
            </aside>
          ) : null}
          <span className="preview-shortcuts">滚轮缩放 · 拖动画面 · ← → 切换 · 0 适应 · 1 原像素</span>
        </section>
      </div>
    </div>
  );
}

function MediaCompareViewer({
  comparison,
  projectId,
  onClose,
}: {
  comparison: MediaComparison;
  projectId: string;
  onClose: () => void;
}) {
  const [position, setPosition] = useState(50);
  const [mode, setMode] = useState<"slider" | "split" | "blink">("slider");
  const [blinkRight, setBlinkRight] = useState(false);
  const leftUrl = fileUrl(projectId, comparison.left.filePath);
  const rightUrl = fileUrl(projectId, comparison.right.filePath);
  const leftLabel = comparison.leftLabel || "图片 A";
  const rightLabel = comparison.rightLabel || "图片 B";
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      else if (event.key === " ") {
        event.preventDefault();
        setBlinkRight((value) => !value);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
  const setPositionFromPointer = (event: any) => {
    if (mode !== "slider") return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const next = ((event.clientX - bounds.left) / bounds.width) * 100;
    setPosition(Math.max(0, Math.min(100, Math.round(next))));
  };
  return (
    <div className="media-viewer media-compare-viewer" onClick={onClose}>
      <div onClick={(event) => event.stopPropagation()}>
        <header>
          <div>
            <small>QUALITY COMPARISON</small>
            <strong>{comparison.title || "双图质量对比"}</strong>
          </div>
          <nav className="compare-mode-switch" aria-label="对比查看方式">
            <button className={mode === "slider" ? "active" : ""} onClick={() => setMode("slider")}>滑杆</button>
            <button className={mode === "split" ? "active" : ""} onClick={() => setMode("split")}>并排</button>
            <button className={mode === "blink" ? "active" : ""} onClick={() => setMode("blink")}>闪烁</button>
          </nav>
          <nav aria-label="对比文件操作">
            <a href={downloadFileUrl(projectId, comparison.left.filePath)} download>
              下载 A
            </a>
            <a href={downloadFileUrl(projectId, comparison.right.filePath)} download>
              下载 B
            </a>
            {mode === "slider" ? <button onClick={() => setPosition(50)}>居中</button> : null}
            {mode === "blink" ? (
              <button onClick={() => setBlinkRight((value) => !value)}>
                切换 {blinkRight ? "A" : "B"}
              </button>
            ) : null}
          </nav>
          <button onClick={onClose} aria-label="关闭图片对比">×</button>
        </header>
        <section
          className="media-compare-stage"
          data-mode={mode}
          onPointerDown={(event) => {
            if (mode !== "slider") return;
            event.currentTarget.setPointerCapture(event.pointerId);
            setPositionFromPointer(event);
          }}
          onPointerMove={(event) => {
            if (mode === "slider" && event.buttons === 1) setPositionFromPointer(event);
          }}
        >
          {mode === "split" ? (
            <div className="media-compare-split">
              <figure>
                <img src={leftUrl} alt={leftLabel + "：" + comparison.left.title} crossOrigin="anonymous" />
                <figcaption>A · {leftLabel}</figcaption>
              </figure>
              <figure>
                <img src={rightUrl} alt={rightLabel + "：" + comparison.right.title} crossOrigin="anonymous" />
                <figcaption>B · {rightLabel}</figcaption>
              </figure>
            </div>
          ) : (
            <>
              <img
                className="media-compare-original"
                src={leftUrl}
                alt={leftLabel + "：" + comparison.left.title}
                crossOrigin="anonymous"
                style={mode === "blink" ? { opacity: blinkRight ? 0 : 1 } : undefined}
              />
              <img
                className="media-compare-enhanced"
                src={rightUrl}
                alt={rightLabel + "：" + comparison.right.title}
                crossOrigin="anonymous"
                style={
                  mode === "slider"
                    ? { clipPath: "inset(0 0 0 " + position + "%)" }
                    : { opacity: blinkRight ? 1 : 0 }
                }
              />
              <span className="media-compare-label original">A · {leftLabel}</span>
              <span className="media-compare-label enhanced">B · {rightLabel}</span>
              {mode === "slider" ? (
                <>
                  <span
                    className="media-compare-divider"
                    style={{ left: position + "%" }}
                    aria-hidden="true"
                  >
                    <i>↔</i>
                  </span>
                  <input
                    className="media-compare-range"
                    type="range"
                    min="0"
                    max="100"
                    value={position}
                    aria-label="拖动查看两张图片对比"
                    aria-valuetext={"左侧 A " + position + "% ，右侧 B " + (100 - position) + "%"}
                    onChange={(event) => setPosition(Number(event.target.value))}
                    onKeyDown={(event) => {
                      if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
                        event.preventDefault();
                        setPosition((current) => Math.max(0, current - 1));
                      } else if (event.key === "ArrowRight" || event.key === "ArrowUp") {
                        event.preventDefault();
                        setPosition((current) => Math.min(100, current + 1));
                      } else if (event.key === "Home" || event.key === "End") {
                        event.preventDefault();
                        setPosition(event.key === "Home" ? 0 : 100);
                      }
                    }}
                  />
                </>
              ) : null}
            </>
          )}
          {mode === "blink" ? <span className="compare-blink-hint">空格键快速切换 A / B</span> : null}
        </section>
      </div>
    </div>
  );
}

export default function Page() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [archivedProjects, setArchivedProjects] = useState<ProjectSummary[]>(
    [],
  );
  const [assets, setAssets] = useState<GlobalAsset[]>([]);
  const [online, setOnline] = useState(false);
  const [loading, setLoading] = useState(true);
  const [projectId, setProjectId] = useState("");
  const [homeView, setHomeView] = useState<HomeView>("projects");
  const [panel, setPanel] = useState<DockPanel>("agent");
  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [health, value, allValue, assetValue] = await Promise.all([
        api<{ ok: boolean }>("/api/v2/health"),
        api<{ projects: ProjectSummary[] }>("/api/projects"),
        api<{ projects: ProjectSummary[] }>("/api/projects?archived=1"),
        api<{ assets: GlobalAsset[] }>("/api/v2/assets?limit=120"),
      ]);
      setOnline(health.ok);
      setProjects(value.projects);
      setArchivedProjects(
        allValue.projects.filter((project) => project.archivedAt),
      );
      setAssets(assetValue.assets || []);
    } catch {
      setOnline(false);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);
  const applyRoute = useCallback(() => {
    const params = new URLSearchParams(window.location.search);
    const nextProject = params.get("project") || "";
    const nextView = params.get("view") === "assets" ? "assets" : "projects";
    const nextPanel = (
      ["agent", "inspect"].includes(params.get("panel") || "")
        ? params.get("panel")
        : "agent"
    ) as DockPanel;
    setProjectId(nextProject);
    setHomeView(nextView);
    setPanel(nextPanel);
  }, []);
  useEffect(() => {
    applyRoute();
    window.addEventListener("popstate", applyRoute);
    return () => window.removeEventListener("popstate", applyRoute);
  }, [applyRoute]);
  const navigate = useCallback(
    (next: { projectId?: string; view?: HomeView; panel?: DockPanel }) => {
      const params = new URLSearchParams();
      if (next.projectId) params.set("project", next.projectId);
      else if (next.view === "assets") params.set("view", "assets");
      if (next.projectId && next.panel && next.panel !== "agent")
        params.set("panel", next.panel);
      const url = `${window.location.pathname}${params.size ? `?${params.toString()}` : ""}`;
      window.history.pushState({}, "", url);
      setProjectId(next.projectId || "");
      setHomeView(next.view || "projects");
      setPanel(next.panel || "agent");
    },
    [],
  );
  return projectId ? (
    <CanvasWorkspace
      projectId={projectId}
      panel={panel}
      onPanelChange={(nextPanel) => navigate({ projectId, panel: nextPanel })}
      onBack={() => navigate({ view: "projects" })}
    />
  ) : (
    <Home
      projects={projects}
      archivedProjects={archivedProjects}
      assets={assets}
      online={online}
      loading={loading}
      view={homeView}
      onViewChange={(view) => navigate({ view })}
      onOpen={(id) => navigate({ projectId: id, panel: "agent" })}
      onRefresh={refresh}
    />
  );
}
