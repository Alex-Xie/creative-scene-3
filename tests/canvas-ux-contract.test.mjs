import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const pageUrl = new URL("../app/page.tsx", import.meta.url);
const cssUrl = new URL("../app/globals.css", import.meta.url);
const serverUrl = new URL("../local-core/v2-server.mjs", import.meta.url);
const legacyServerUrl = new URL("../local-core/server.mjs", import.meta.url);
const storyboardUrl = new URL("../app/storyboard-workspace.tsx", import.meta.url);

test("canvas generation exposes video duration and submits the selected value", async () => {
  const source = await readFile(pageUrl, "utf8");
  assert.match(source, /aria-label="画布视频时长"/);
  assert.match(source, /duration:\s*draft\.duration/);
  assert.doesNotMatch(source, /setNotice\(`已创建\$\{title\}节点`\)/);
  assert.doesNotMatch(source, /setNotice\("已在画布创建文生图节点"\)/);
});

test("production canvas keeps provenance edges visually upstream to downstream", async () => {
  const source = await readFile(pageUrl, "utf8");
  assert.match(source, /visualEdgeEndpoints/);
  assert.match(source, /sourceHandle:\s*"out",\s*targetHandle:\s*"in"/);
  assert.match(source, /viewMode === "production" && node\.type === "shot"/);
});

test("generator drafts accept multiple real image references and submit all context ids", async () => {
  const source = await readFile(pageUrl, "utf8");
  assert.match(source, /type GeneratorDraft = \{[\s\S]*?sourceIds: string\[\]/);
  assert.match(source, /String\(connection\.target\)\.startsWith\("draft:"\)/);
  assert.match(source, /addDraftSource\(connection\.target, connection\.source\)/);
  assert.match(source, /context: sources\.map\(\(node\) => node\.id\)/);
  assert.match(source, /requiresReferenceFiles: referenceSources\.length > 0/);
  assert.match(source, /已引用 \{referenceCount\} \/ \{referenceLimit \?\? "按平台规则"\}/);
  assert.match(source, /从其他图片右侧拖线到生成节点/);
  assert.match(source, /移除引用 \$\{source\.title\}/);
});

test("asset library includes type, time, sort and adaptive view controls", async () => {
  const source = await readFile(pageUrl, "utf8");
  for (const label of ["资产类型", "生成时间筛选", "资产排序", "资产显示方式", "今日生成", "按时长"]) assert.match(source, new RegExp(label));
  for (const view of ["adaptive", "large", "compact", "list"]) assert.match(source, new RegExp(`setAssetView\\(\\"${view}\\"\\)`));
});

test("agent task summary prioritizes active work and keeps history out of the main card", async () => {
  const source = await readFile(pageUrl, "utf8");
  assert.match(source, /const activeTaskStatuses = new Set/);
  assert.match(source, /const highlightedTask = activeTasks\[0\] \|\| tasks\[0\] \|\| null/);
  assert.match(source, /onOpenTaskHistory=\{\(\) => setRailPanel\("tasks"\)\}/);
  assert.match(source, />全部 \{tasks\.length\} 条</);
  assert.match(source, /确认并提交/);
  assert.doesNotMatch(source, /className="task-contract"/);
  assert.doesNotMatch(source, /提交历史任务/);
  assert.doesNotMatch(source, /className="canvas-hint"/);
});

test("progressively reveals generation settings and exposes recoverable task controls", async () => {
  const source = await readFile(pageUrl, "utf8");
  assert.match(source, /className="execution-summary"/);
  assert.match(source, /settingsOpen \|\| intent[\s\S]{0,120}<section className="agent-settings"/);
  assert.match(source, /manageTask\(task, "retry"\)/);
  assert.match(source, /manageTask\(task, "cancel"\)/);
  assert.match(source, /manageTask\(task, "archive"\)/);
});

test("keeps save history and take review while removing the release center", async () => {
  const source = await readFile(pageUrl, "utf8");
  for (const token of ["saveState", "undoLayout", "redoLayout", "通过并选主", "待修改", "淘汰"]) assert.match(source, new RegExp(token));
  assert.match(source, /\/graph\/nodes\/\$\{encodeURIComponent\(inspectedNode\.id\)\}\/review/);
  assert.doesNotMatch(source, /function PublishPanel/);
  assert.doesNotMatch(source, /panel === "publish"/);
  assert.doesNotMatch(source, /生成发布包/);
});

test("Hailuo membership channel uses one-click automatic browser handoff and keeps manual import as failure fallback", async () => {
  const source = await readFile(pageUrl, "utf8");
  assert.match(source, /\[\s*"dreamina",\s*"pixverse",\s*"higgsfield",\s*"hailuo",?\s*\]/);
  assert.match(source, /在海螺提交 · 会员权益/);
  assert.match(source, /浏览器自动桥接/);
  assert.match(source, /自动上传、填参并提交/);
  assert.match(source, /manual-member-result\?name=/);
  assert.match(source, /海螺结果已导回、入库/);
  assert.match(source, /\["browser-member", "manual-member"\]\.includes/);
  assert.match(source, /自动桥接失败时的临时兜底/);
  assert.doesNotMatch(source, /window\.open\(hailuoLaunchUrl/);
});

test("production canvas stays clean and exposes multi-model comparison", async () => {
  const source = await readFile(pageUrl, "utf8");
  assert.match(source, /!isImage\s*&&\s*!isVideo[\s\S]{0,100}node\.taskNumber/);
  assert.match(source, /viewMode === "production" && node\.type === "shot"/);
  assert.doesNotMatch(source, /label:\s*viewMode === "all"/);
  assert.match(source, /className="comparison-controls"/);
  assert.match(source, /\/task-batches/);
  assert.match(source, /同时提交 \$\{comparisonModels\.length\} 个模型/);
});

test("canvas uploads target Local Core and the Agent dock is resizable", async () => {
  const source = await readFile(pageUrl, "utf8");
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  const graphStore = await readFile(new URL("../local-core/graph-store.mjs", import.meta.url), "utf8");
  assert.match(source, /request\.open\([\s\S]*?coreBase\(\)[\s\S]*?\/api\/projects\//);
  assert.match(source, /creative-scene-dock-width/);
  assert.match(source, /role="separator"/);
  assert.match(css, /--dock-width/);
  assert.match(css, /\.dock-resize-handle/);
  assert.match(css, /\.react-flow__minimap \{ right: auto; left: 60px/);
  assert.match(css, /\.react-flow__controls-button \{ width: 32px; height: 32px/);
  assert.match(graphStore, /\["upload", "local-import"\]\.includes\(asset\.source\)/);
});

test("selected images expose a direct Dreamina 4K upscale action", async () => {
  const source = await readFile(pageUrl, "utf8");
  const server = await readFile(legacyServerUrl, "utf8");
  assert.match(source, /data\.onAction\(node, "image-upscale"\)/);
  assert.match(source, /即梦高清放大（默认 4K）/);
  assert.match(source, /image-upscale-jobs/);
  assert.match(source, /JSON\.stringify\(\{ assetId, resolution: "4k" \}\)/);
  assert.match(server, /operation: "image-upscale"/);
  assert.match(server, /sourceAssetIds: \[sourceAsset\.id\]/);
  assert.match(server, /buildDreaminaUpscaleSubmission/);
  assert.match(server, /queueGeneration\(projectId, result\.job\.id, result\.job\.platform\)/);
});

test("4K results expose an accessible original comparison and refresh without manual reload", async () => {
  const source = await readFile(pageUrl, "utf8");
  const styles = await readFile(cssUrl, "utf8");
  const server = await readFile(legacyServerUrl, "utf8");
  assert.match(source, /node\.metadata\?\.kind === "upscale"/);
  assert.match(source, /data\.onAction\(node, "compare-upscale"\)/);
  assert.match(source, /function MediaCompareViewer/);
  assert.match(source, /type="range"/);
  assert.match(source, /clipPath: "inset\(0 0 0 " \+ position \+ "%\)"/);
  assert.match(source, /setPositionFromPointer/);
  assert.match(source, /event\.key === "ArrowRight"/);
  assert.match(source, /metadata\?\.metadata\?\.sourceAssetIds/);
  assert.match(source, /edge\.predicate === "derived-from"/);
  assert.match(source, /node\.metadata\?\.mode === "cli"/);
  assert.match(source, /\["ready", "uploading", "submitted", "rendering", "downloaded"\]/);
  assert.match(styles, /\.media-compare-divider/);
  assert.match(styles, /\.media-compare-range/);
  assert.match(server, /Content-Disposition/);
  assert.match(source, /\?download=1/);
});

test("image preview uses the available viewport and opens on double click", async () => {
  const source = await readFile(pageUrl, "utf8");
  const styles = await readFile(cssUrl, "utf8");
  assert.match(source, /onDoubleClick=\{\(\) => data\.onAction\(node, "preview"\)\}/);
  assert.match(source, /className="media-viewer media-preview-viewer"/);
  assert.match(source, /aria-label=\{"全屏查看：" \+ node\.title\}/);
  assert.match(styles, /\.media-preview-viewer > div \{ width: calc\(100vw - 16px\); height: calc\(100vh - 16px\)/);
  for (const token of ["预览检查工具", "1:1", "滚轮缩放", "上一个素材", "下一个素材", "ASSET INSPECTOR"]) assert.match(source, new RegExp(token));
  assert.match(styles, /\.media-preview-stage/);
  assert.match(styles, /\.media-preview-info/);
});

test("supports arbitrary A/B comparison, multi-model review and version navigation", async () => {
  const source = await readFile(pageUrl, "utf8");
  const styles = await readFile(cssUrl, "utf8");
  for (const token of ["多模型审片", "同 Prompt", "对比 A / B", "设为主版本", "移出画布", "双图质量对比", "滑杆", "并排", "闪烁", "版本链"]) assert.match(source, new RegExp(token));
  assert.match(source, /selectedImageNodes\.length !== 2/);
  assert.match(source, /function MediaReviewBoard/);
  assert.match(source, /data-mode=\{mode\}/);
  assert.match(source, /versionPredicates/);
  assert.match(styles, /\.review-board-grid/);
  assert.match(styles, /\.media-compare-split/);
  assert.match(styles, /\.version-trail/);
});

test("fair review and Agent writeback expose guarded product contracts", async () => {
  const source = await readFile(pageUrl, "utf8");
  const styles = await readFile(cssUrl, "utf8");
  const server = await readFile(serverUrl, "utf8");
  for (const token of ["FAIR REVIEW · INPUT LOCKED", "盲审中 · 模型名隐藏", "必须写选择理由", "AGENT WRITEBACK", "写回前差异预览", "确认写回"]) assert.match(source, new RegExp(token));
  assert.match(source, /candidate\.previewUrl/);
  assert.match(source, /review-sessions/);
  assert.match(source, /agent\/proposals/);
  assert.match(server, /function reviewInputSignature/);
  assert.match(server, /delete publicCandidate\.filePath/);
  assert.match(server, /需要明确确认 Agent 差异预览后才能写回/);
  assert.match(server, /拒绝 Agent 提案需要填写原因/);
  assert.match(styles, /\.fair-review-session/);
  assert.match(styles, /\.agent-proposal-preview/);
});

test("storyboard workspace shares project truth, reference pins and persistent result states", async () => {
  const page = await readFile(pageUrl, "utf8");
  const storyboard = await readFile(storyboardUrl, "utf8");
  const server = await readFile(serverUrl, "utf8");
  assert.match(page, /StoryboardWorkspace/);
  assert.match(page, />分镜表</);
  for (const token of ["分镜生产表", "项目参考托盘", "固定参考", "负向 Prompt", "候选结果管理", "按结果状态筛选"]) assert.match(storyboard, new RegExp(token));
  assert.match(storyboard, /storyboard\/shots\/reorder/);
  assert.match(storyboard, /graph\/nodes\/\$\{encodeURIComponent\(candidate\.nodeId\)\}\/label/);
  assert.match(server, /function storyboardPayload/);
  assert.match(server, /function applyResultLabel/);
  assert.match(server, /Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS"/);
});

test("storyboard supports saved filters and a guarded multi-shot task matrix", async () => {
  const storyboard = await readFile(storyboardUrl, "utf8");
  const server = await readFile(serverUrl, "utf8");
  const model = await readFile(new URL("../local-core/project-model.mjs", import.meta.url), "utf8");
  for (const token of ["保存视图", "批量生成", "生成预检矩阵", "确认并建立", "会员逐项确认", "预检只写入项目草案"]) assert.match(storyboard, new RegExp(token));
  assert.match(storyboard, /selectedShotIds/);
  assert.match(storyboard, /task-matrices/);
  assert.match(storyboard, /previewCount > 96/);
  assert.match(server, /function buildTaskMatrixDraft/);
  assert.match(server, /需要明确确认任务矩阵后才能建立任务/);
  assert.match(server, /requiresIndividualConfirmation/);
  assert.match(server, /MATRIX_MAX_CELLS = 96/);
  assert.match(model, /storyboardViews/);
  assert.match(model, /taskMatrices/);
});

test("roadmap closeout adds card view, ordered drag references, recipes and recoverable snapshots", async () => {
  const storyboard = await readFile(storyboardUrl, "utf8");
  const styles = await readFile(cssUrl, "utf8");
  const server = await readFile(serverUrl, "utf8");
  const graphStore = await readFile(new URL("../local-core/graph-store.mjs", import.meta.url), "utf8");
  for (const token of ["表格", "卡片", "输入顺序", "镜头备注", "application/x-creative-reference", "可复用实验配方", "项目快照与完整性", "创建当前快照"]) assert.match(storyboard, new RegExp(token));
  assert.match(storyboard, /data-view=\{viewMode\}/);
  assert.match(storyboard, /window\.prompt/);
  assert.match(server, /function createProjectSnapshot/);
  assert.match(server, /恢复前需要明确确认并回传完整快照 ID/);
  assert.match(server, /pre-restore:/);
  assert.match(server, /function saveExperimentRecipe/);
  assert.match(graphStore, /exportProjectState/);
  assert.match(graphStore, /restoreProjectState/);
  assert.match(graphStore, /PRAGMA integrity_check/);
  assert.match(styles, /storyboard-table\[data-view="cards"\]/);
  assert.match(styles, /\.experiment-recipes/);
  assert.match(styles, /\.data-safety-backdrop/);
});

test("home exposes recoverable project and traceable asset management", async () => {
  const source = await readFile(pageUrl, "utf8");
  for (const token of ["拖动卡片调整顺序", "确认移入回收站", "恢复项目", "文件位置与份数", "项目内正本", "同内容资产记录", "物理链接"]) assert.match(source, new RegExp(token));
  assert.match(source, /\/api\/v2\/projects\/order/);
  assert.match(source, /className="home-pulse"/);
});

test("3.0 exposes truthful interaction states, semantic zoom and an aggregate asset query", async () => {
  const source = await readFile(pageUrl, "utf8");
  const styles = await readFile(cssUrl, "utf8");
  const server = await readFile(serverUrl, "utf8");
  const graphStore = await readFile(new URL("../local-core/graph-store.mjs", import.meta.url), "utf8");
  for (const token of ["CommandPalette", "taskAttentionState", "data-semantic-zoom", "onlyRenderVisibleElements", "requestAnimationFrame", "/api/v2/assets?limit=120"]) assert.match(source, new RegExp(token.replace(/[?]/g, "\\?")));
  assert.doesNotMatch(source, /projects\.slice\(0, 20\)[\s\S]{0,180}\/graph/);
  assert.match(styles, /canvas-stage\[data-semantic-zoom="overview"\]/);
  assert.match(styles, /@media \(max-width: 900px\)/);
  assert.match(server, /product: "创意现场 3\.0"/);
  assert.match(server, /\/api\/v2\/assets/);
  assert.match(graphStore, /listMediaObjects\(limit = 120\)/);
});

test("3.0 storyboard protects unsaved work and uses inspector and reference drawers", async () => {
  const storyboard = await readFile(storyboardUrl, "utf8");
  const styles = await readFile(cssUrl, "utf8");
  for (const token of ["dirtyShotIds", "beforeunload", "metaKey", "有未保存修改", "放弃修改", "SHOT INSPECTOR", "referenceOpen", "data-open={referenceOpen}"]) assert.match(storyboard, new RegExp(token.replace(/[{}]/g, "\\$&")));
  assert.match(styles, /content-visibility: auto/);
  assert.match(styles, /\.storyboard-inspector-header/);
  assert.match(styles, /\.reference-tray\[data-open="true"\]/);
});

test("3.0 loads heavy workspaces on demand and exposes the intelligence surface", async () => {
  const source = await readFile(pageUrl, "utf8");
  const server = await readFile(serverUrl, "utf8");
  const intelligence = await readFile(new URL("../app/project-intelligence.tsx", import.meta.url), "utf8");
  assert.match(source, /lazy\(\(\) => import\("\.\/storyboard-workspace"\)/);
  assert.match(source, /lazy\(\(\) => import\("\.\/project-intelligence"\)/);
  assert.match(source, /<Suspense/);
  for (const token of ["PROJECT INTELLIGENCE", "项目记忆与执行证据", "保存为新记忆版本", "连续性证据", "可用路由"]) assert.match(intelligence, new RegExp(token));
  for (const token of ["intelligenceMatch", "memoryMatch", "continuityMatch", "routesMatch", "agentRunsMatch", 'url.pathname === "/api/v2/assets/search"']) assert.match(server, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("3.0 exposes migration, manifest and runtime observability contracts", async () => {
  const server = await readFile(serverUrl, "utf8");
  const graphStore = await readFile(new URL("../local-core/graph-store.mjs", import.meta.url), "utf8");
  for (const token of ["projectMigrationReport", "pre-migration-v", "rollbackSnapshotId", "projectManifest", "reproducibility", 'url.pathname === "/api/v2/runtime"']) assert.match(server, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(graphStore, /runtimeSummary\(\)/);
  assert.match(graphStore, /PRAGMA quick_check/);
});

test("mature canvas interactions cover resize, grouping, disconnect and adaptive media", async () => {
  const source = await readFile(pageUrl, "utf8");
  for (const token of ["NodeResizer", "keepAspectRatio", "groupSelection", "解除分组", "onEdgesDelete", "恢复连线", "selectionOnDrag"]) assert.match(source, new RegExp(token));
  assert.match(source, /!\(viewMode === "production" && node\.type === "shot"\)/);
});

test("generator defaults to vertical and exposes a node-following multi-model composer", async () => {
  const source = await readFile(pageUrl, "utf8");
  const styles = await readFile(cssUrl, "utf8");
  for (const token of ["生图数量", "featuredImageModelKeys", "重点推荐", "9:16", "AI 提示词优化", "prompt-optimize-button", "跟随节点", "固定底部", "多模型并行", "最多 6 个，一次提交"]) assert.match(source, new RegExp(token));
  assert.match(source, /useState\(false\)/);
  assert.match(source, /width:\s*320,[\s\S]{0,60}height:\s*208/);
  assert.match(source, /modelKeys: string\[\]/);
  assert.match(source, /aria-label=\{`同时提交 \$\{selectedModels\.length\} 个模型`\}/);
  assert.match(source, /requests: selectedModels\.map/);
  assert.match(source, /count:\s*draft\.kind[\s\S]{0,80}draft\.count\s*:\s*1/);
  assert.match(source, /className="composer-submit-spinner"/);
  assert.match(styles, /\.prompt-optimizer \.prompt-optimize-button/);
  assert.match(styles, /\.composer-submit-spinner/);
  assert.doesNotMatch(styles, /\.composer-submit,.composer-submit:disabled[^\n]*linear-gradient/);
});

test("canvas imports common external files and exports selected media", async () => {
  const source = await readFile(pageUrl, "utf8");
  for (const token of ["onDragOver", "onDrop", "clipboardData", ".heic", ".mkv", "批量导出", "asset-bundles", "下载原文件", "从画板移除（保留资产文件）"]) assert.match(source, new RegExp(token));
  assert.match(source, /clipboardData\?\.items/);
  assert.match(source, /new XMLHttpRequest\(\)/);
  assert.match(source, /screenToFlowPosition/);
  assert.match(source, /canvas-upload-progress/);
});

test("task batches support image and video models across and within providers", async () => {
  const source = await readFile(serverUrl, "utf8");
  assert.match(source, /input\.operation === "video" \? "video" : "image"/);
  assert.match(source, /input\.requests\) \? input\.requests\.slice\(0, 6\)/);
  assert.match(source, /new Set\(models\.map\(\(model\) => model\.key\)\)/);
  assert.doesNotMatch(source, /每个平台只能选择 1 个模型/);
});
