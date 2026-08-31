import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const STAGE_ORDER = ["intake", "script", "bible", "assets", "shots", "generate", "review", "cut", "publish"];
const STAGE_X = Object.fromEntries(STAGE_ORDER.map((stage, index) => [stage, index * 390]));

function json(value, fallback = {}) {
  try { return JSON.parse(value); } catch { return fallback; }
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function compact(value, max = 220) {
  const normalized = text(value).replace(/\s+/g, " ");
  return normalized.length > max ? normalized.slice(0, max - 1) + "…" : normalized;
}

function objectId(projectId, sourceKey) {
  return projectId + ":" + sourceKey;
}

function mediaKind(relativePath = "") {
  if (/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(relativePath)) return "image";
  if (/\.(mp4|mov|m4v|webm)$/i.test(relativePath)) return "video";
  if (/\.(mp3|wav|m4a|aac|flac)$/i.test(relativePath)) return "audio";
  return "file";
}

export class GraphStore {
  constructor(root = path.resolve(process.cwd(), "data")) {
    this.root = root;
    this.dbPath = path.join(root, "creative-scene-2.sqlite");
    this.db = null;
  }

  async init() {
    await mkdir(this.root, { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        stage TEXT NOT NULL,
        legacy_schema_version INTEGER,
        source_updated_at TEXT,
        synced_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS objects (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source_key TEXT NOT NULL,
        type TEXT NOT NULL,
        stage TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'draft',
        prompt TEXT NOT NULL DEFAULT '',
        platform TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        task_number TEXT NOT NULL DEFAULT '',
        file_path TEXT NOT NULL DEFAULT '',
        media_kind TEXT NOT NULL DEFAULT '',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(project_id, source_key)
      );
      CREATE TABLE IF NOT EXISTS object_versions (
        id TEXT PRIMARY KEY,
        object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
        version_no INTEGER NOT NULL,
        file_path TEXT NOT NULL DEFAULT '',
        sha256 TEXT NOT NULL DEFAULT '',
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        UNIQUE(object_id, version_no)
      );
      CREATE TABLE IF NOT EXISTS relations (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
        predicate TEXT NOT NULL,
        target_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        UNIQUE(project_id, source_id, predicate, target_id)
      );
      CREATE TABLE IF NOT EXISTS canvas_positions (
        object_id TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
        x REAL NOT NULL,
        y REAL NOT NULL,
        width REAL NOT NULL DEFAULT 300,
        height REAL NOT NULL DEFAULT 190,
        collapsed INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS agent_tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        operation TEXT NOT NULL,
        mode TEXT NOT NULL,
        status TEXT NOT NULL,
        model_key TEXT NOT NULL,
        platform TEXT NOT NULL,
        billing TEXT NOT NULL,
        estimated_rule TEXT NOT NULL,
        budget_cap REAL,
        prompt TEXT NOT NULL,
        context_json TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        result_json TEXT NOT NULL DEFAULT '{}',
        error TEXT NOT NULL DEFAULT '',
        confirmed_at TEXT,
        archived_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS release_packages (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        platform TEXT NOT NULL,
        title TEXT NOT NULL,
        manifest_path TEXT NOT NULL,
        archive_path TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_objects_project_stage ON objects(project_id, stage);
      CREATE INDEX IF NOT EXISTS idx_objects_project_type ON objects(project_id, type);
      CREATE INDEX IF NOT EXISTS idx_relations_source ON relations(project_id, source_id);
      CREATE INDEX IF NOT EXISTS idx_relations_target ON relations(project_id, target_id);
      CREATE INDEX IF NOT EXISTS idx_tasks_project_status ON agent_tasks(project_id, status);
    `);
    const taskColumns = new Set(this.db.prepare("PRAGMA table_info(agent_tasks)").all().map((column) => column.name));
    if (!taskColumns.has("archived_at")) this.db.exec("ALTER TABLE agent_tasks ADD COLUMN archived_at TEXT");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_tasks_project_active ON agent_tasks(project_id, archived_at, created_at)");
    return this;
  }

  transaction(callback) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = callback();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  upsertProject(project) {
    const now = new Date().toISOString();
    this.db.prepare(`INSERT INTO projects(id,title,stage,legacy_schema_version,source_updated_at,synced_at)
      VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title, stage=excluded.stage,
      legacy_schema_version=excluded.legacy_schema_version, source_updated_at=excluded.source_updated_at, synced_at=excluded.synced_at`)
      .run(project.id, project.title || project.id, project.stage || "intake", project.schemaVersion || 0, project.updatedAt || null, now);
  }

  putObject(projectId, input, ordinal = 0) {
    const id = objectId(projectId, input.sourceKey);
    const now = input.updatedAt || input.createdAt || new Date().toISOString();
    const createdAt = input.createdAt || now;
    this.db.prepare(`INSERT INTO objects(id,project_id,source_key,type,stage,title,summary,status,prompt,platform,model,task_number,file_path,media_kind,metadata_json,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET type=excluded.type,stage=excluded.stage,title=excluded.title,
      summary=excluded.summary,status=excluded.status,prompt=excluded.prompt,platform=excluded.platform,model=excluded.model,
      task_number=excluded.task_number,file_path=excluded.file_path,media_kind=excluded.media_kind,metadata_json=excluded.metadata_json,updated_at=excluded.updated_at`)
      .run(id, projectId, input.sourceKey, input.type, input.stage, input.title || input.type, input.summary || "", input.status || "draft",
        input.prompt || "", input.platform || "", input.model || "", input.taskNumber || "", input.filePath || "", input.mediaKind || "",
        JSON.stringify(input.metadata || {}), createdAt, now);
    const exists = this.db.prepare("SELECT object_id FROM canvas_positions WHERE object_id=?").get(id);
    if (!exists) {
      const stageIndex = STAGE_ORDER.indexOf(input.stage);
      const x = (STAGE_X[input.stage] ?? Math.max(0, stageIndex) * 390) + 44 + (ordinal % 2) * 20;
      const y = 100 + Math.floor(ordinal / 2) * 238 + (ordinal % 2) * 22;
      this.db.prepare("INSERT INTO canvas_positions(object_id,x,y,width,height,collapsed,updated_at) VALUES(?,?,?,?,?,?,?)")
        .run(id, x, y, 300, input.type === "brief" || input.type === "script" ? 210 : 190, 0, now);
    }
    return id;
  }

  putRelation(projectId, sourceId, predicate, targetId, metadata = {}) {
    if (!sourceId || !targetId || sourceId === targetId) return;
    const now = new Date().toISOString();
    const id = objectId(projectId, "rel:" + sourceId + ":" + predicate + ":" + targetId);
    this.db.prepare(`INSERT INTO relations(id,project_id,source_id,predicate,target_id,metadata_json,created_at)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(project_id,source_id,predicate,target_id) DO UPDATE SET metadata_json=excluded.metadata_json`)
      .run(id, projectId, sourceId, predicate, targetId, JSON.stringify(metadata), now);
  }

  addRelation(projectId, sourceId, predicate, targetId, metadata = {}) {
    const allowed = new Set(["derived-from", "references", "used-by", "version-of", "selected-as-main", "generated-by", "approved-for", "included-in", "targets", "reviews"]);
    if (!allowed.has(predicate)) throw Object.assign(new Error("不支持的画布关系类型"), { statusCode: 400 });
    if (!sourceId || !targetId || sourceId === targetId) throw Object.assign(new Error("请选择两个不同的画布节点"), { statusCode: 400 });
    const rows = this.db.prepare("SELECT id FROM objects WHERE project_id=? AND id IN (?,?)").all(projectId, sourceId, targetId);
    if (rows.length !== 2) throw Object.assign(new Error("关系节点不存在或不属于当前项目"), { statusCode: 404 });
    this.putRelation(projectId, sourceId, predicate, targetId, metadata);
    return this.getGraph(projectId);
  }

  putVersion(objectIdValue, versionNo, asset) {
    const id = objectIdValue + ":version:" + versionNo;
    const createdAt = asset.createdAt || new Date().toISOString();
    this.db.prepare(`INSERT INTO object_versions(id,object_id,version_no,file_path,sha256,payload_json,created_at)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(object_id,version_no) DO UPDATE SET file_path=excluded.file_path,sha256=excluded.sha256,payload_json=excluded.payload_json`)
      .run(id, objectIdValue, Number(versionNo) || 1, asset.relativePath || "", asset.sha256 || "", JSON.stringify(asset), createdAt);
  }

  syncProject(project) {
    const run = () => {
      this.upsertProject(project);
      const ordinals = new Map();
      const put = (input) => {
        const ordinal = ordinals.get(input.stage) || 0;
        ordinals.set(input.stage, ordinal + 1);
        return this.putObject(project.id, input, ordinal);
      };
      const briefId = put({ sourceKey: "brief", type: "brief", stage: "intake", title: "创意 Brief", summary: compact(project.intent || project.brief?.emotionalPromise || project.brief?.themeQuestion), status: project.intent ? "ready" : "draft", metadata: { brief: project.brief || {}, intent: project.intent || "" }, createdAt: project.createdAt, updatedAt: project.updatedAt });
      const directionIds = new Map();
      for (const direction of project.creativeDirections || []) {
        const id = put({ sourceKey: "direction:" + direction.id, type: "creative-direction", stage: "intake", title: direction.title || direction.name || "创意方向", summary: compact(direction.summary || direction.concept || direction.description), status: direction.id === project.selectedCreativeDirectionId ? "selected" : "candidate", prompt: direction.prompt || "", metadata: { ...direction }, createdAt: direction.createdAt, updatedAt: direction.updatedAt });
        directionIds.set(direction.id, id);
        this.putRelation(project.id, id, "derived-from", briefId);
        if (direction.id === project.selectedCreativeDirectionId) this.putRelation(project.id, id, "selected-as-main", briefId);
      }
      const scriptSummary = project.logline || project.script?.premise || project.script?.outline || "";
      const scriptId = put({ sourceKey: "script", type: "script", stage: "script", title: project.logline ? "Logline / 故事大纲" : "剧本", summary: compact(scriptSummary), status: project.script?.locked ? "locked" : scriptSummary ? "ready" : "draft", metadata: { logline: project.logline || "", script: project.script || {} }, updatedAt: project.updatedAt });
      this.putRelation(project.id, scriptId, "derived-from", directionIds.get(project.selectedCreativeDirectionId) || briefId);
      const settingIds = new Map();
      for (const setting of project.settings || []) {
        const typeMap = { character: "character-setting", scene: "scene-setting", product: "asset-setting", prop: "asset-setting", weapon: "asset-setting" };
        const id = put({ sourceKey: "setting:" + setting.id, type: typeMap[setting.type] || "asset-setting", stage: "bible", title: setting.name || setting.id, summary: compact(setting.description || setting.visualAnchor || setting.narrativeFunction), status: setting.primaryLogicalId ? "linked" : "draft", prompt: setting.prompt || "", metadata: { ...setting }, createdAt: setting.createdAt, updatedAt: setting.updatedAt });
        settingIds.set(setting.id, id);
        this.putRelation(project.id, id, "derived-from", scriptId);
      }
      const sceneIds = new Map();
      for (const scene of project.productionScenes || []) {
        const id = put({ sourceKey: "scene:" + scene.id, type: "script-scene", stage: "script", title: scene.title || scene.id, summary: compact(scene.purpose || scene.atmosphere), status: "ready", metadata: { ...scene }, createdAt: scene.createdAt, updatedAt: scene.updatedAt });
        sceneIds.set(scene.id, id);
        this.putRelation(project.id, id, "derived-from", scriptId);
      }
      const logicalAssetIds = new Map();
      const versionsByLogical = new Map();
      for (const asset of project.assets || []) {
        const logicalKey = asset.logicalId || asset.id;
        if (!logicalAssetIds.has(logicalKey)) {
          logicalAssetIds.set(logicalKey, put({ sourceKey: "asset:" + logicalKey, type: "asset", stage: "assets", title: logicalKey, summary: "可复用资产", status: "versioned", metadata: { logicalId: logicalKey } }));
        }
        const sourceType = ["upload", "local-import"].includes(asset.source) ? "uploaded-reference" : mediaKind(asset.relativePath) === "video" ? "video-take" : "generated-image";
        const versionId = put({ sourceKey: "asset-version:" + asset.id, type: sourceType, stage: sourceType === "video-take" ? "review" : "assets", title: asset.name || asset.id, summary: asset.kind || asset.source || "资产版本", status: asset.locked ? "main" : asset.metadata?.reviewStatus || asset.media?.status || "ready", prompt: asset.metadata?.prompt || "", platform: asset.metadata?.platform || "", model: asset.metadata?.model || "", taskNumber: asset.metadata?.taskId || "", filePath: asset.relativePath || "", mediaKind: mediaKind(asset.relativePath), metadata: { ...asset, legacyAssetId: asset.id }, createdAt: asset.createdAt, updatedAt: asset.updatedAt });
        versionsByLogical.set(logicalKey, [...(versionsByLogical.get(logicalKey) || []), { id: versionId, asset }]);
        this.putVersion(logicalAssetIds.get(logicalKey), asset.version || (versionsByLogical.get(logicalKey)?.length || 1), asset);
        this.putRelation(project.id, versionId, "version-of", logicalAssetIds.get(logicalKey));
        if (asset.entityId && settingIds.has(asset.entityId)) this.putRelation(project.id, versionId, "references", settingIds.get(asset.entityId));
      }
      for (const [logicalKey, versions] of versionsByLogical) {
        const main = versions.find((entry) => entry.asset.locked) || versions.sort((a, b) => (b.asset.version || 0) - (a.asset.version || 0))[0];
        const logicalObjectId = logicalAssetIds.get(logicalKey);
        this.db.prepare("DELETE FROM relations WHERE project_id=? AND predicate='selected-as-main' AND target_id=?").run(project.id, logicalObjectId);
        if (main) this.putRelation(project.id, main.id, "selected-as-main", logicalObjectId);
      }
      const shotIds = new Map();
      for (const shot of project.shots || []) {
        const id = put({ sourceKey: "shot:" + shot.id, type: "shot", stage: "shots", title: shot.id + " · " + (shot.title || "镜头"), summary: compact(shot.purpose || shot.action || shot.prompt), status: shot.status || "draft", prompt: shot.prompt || "", model: shot.model || "", metadata: { ...shot, takes: undefined, legacyShotId: shot.id }, updatedAt: project.updatedAt });
        shotIds.set(shot.id, id);
        this.putRelation(project.id, id, "derived-from", sceneIds.get(shot.sceneId) || scriptId);
        for (const logicalId of shot.requiredAssets || []) if (logicalAssetIds.has(logicalId)) this.putRelation(project.id, logicalAssetIds.get(logicalId), "used-by", id);
        for (const entityId of shot.requiredEntityIds || []) if (settingIds.has(entityId)) this.putRelation(project.id, settingIds.get(entityId), "used-by", id);
      }
      const jobIds = new Map();
      for (const job of project.generationJobs || []) {
        const id = put({ sourceKey: "job:" + job.id, type: "generation-task", stage: "generate", title: (job.targetType === "take" ? "视频任务" : "图片任务") + " · " + job.id.slice(-8), summary: compact(job.promptSnapshot), status: job.status || "ready", prompt: job.promptSnapshot || "", platform: job.platform || "", model: job.model || "", taskNumber: job.submitId || job.externalIds?.[0] || "", metadata: { ...job }, createdAt: job.createdAt, updatedAt: job.updatedAt });
        jobIds.set(job.id, id);
        if (job.shotId && shotIds.has(job.shotId)) this.putRelation(project.id, id, "targets", shotIds.get(job.shotId));
        for (const assetId of job.sourceAssetIds || []) {
          const source = objectId(project.id, "asset-version:" + assetId);
          if (this.db.prepare("SELECT 1 FROM objects WHERE id=?").get(source)) this.putRelation(project.id, id, "references", source);
        }
        for (const imported of job.importedAssetIds || []) {
          const result = objectId(project.id, "asset-version:" + imported);
          if (this.db.prepare("SELECT 1 FROM objects WHERE id=?").get(result)) {
            this.putRelation(project.id, result, "generated-by", id);
            this.putRelation(project.id, result, "derived-from", id);
            for (const assetId of job.sourceAssetIds || []) {
              const source = objectId(project.id, "asset-version:" + assetId);
              if (this.db.prepare("SELECT 1 FROM objects WHERE id=?").get(source)) this.putRelation(project.id, result, "derived-from", source, { viaJobId: job.id });
            }
          }
        }
      }
      for (const shot of project.shots || []) {
        for (const take of shot.takes || []) {
          const assetVersion = take.assetId ? objectId(project.id, "asset-version:" + take.assetId) : null;
          const takeId = put({ sourceKey: "take:" + take.id, type: "video-take", stage: "review", title: shot.id + " · " + (take.name || take.id), summary: compact(take.note || take.verdict), status: take.id === shot.selectedTakeId ? "selected" : take.verdict || "candidate", filePath: take.relativePath || "", mediaKind: "video", metadata: { ...take, legacyShotId: shot.id }, updatedAt: project.updatedAt });
          this.putRelation(project.id, takeId, "used-by", shotIds.get(shot.id));
          if (assetVersion && this.db.prepare("SELECT 1 FROM objects WHERE id=?").get(assetVersion)) this.putRelation(project.id, takeId, "version-of", assetVersion);
          const matchingJob = (project.generationJobs || []).find((job) => job.shotId === shot.id && (job.importedAssetId === take.assetId || job.importedAssetIds?.includes(take.assetId)));
          if (matchingJob && jobIds.has(matchingJob.id)) {
            this.putRelation(project.id, takeId, "generated-by", jobIds.get(matchingJob.id));
            for (const assetId of matchingJob.sourceAssetIds || []) {
              const source = objectId(project.id, "asset-version:" + assetId);
              if (this.db.prepare("SELECT 1 FROM objects WHERE id=?").get(source)) this.putRelation(project.id, takeId, "derived-from", source, { viaJobId: matchingJob.id });
            }
          }
          if (take.verdict || take.note || Number(take.score)) {
            const reviewId = put({ sourceKey: "review:" + take.id, type: "review-decision", stage: "review", title: "导演审片 · " + shot.id, summary: compact(take.note || take.verdict), status: take.verdict || "reviewed", metadata: { verdict: take.verdict || "", score: take.score || 0, note: take.note || "" }, updatedAt: project.updatedAt });
            this.putRelation(project.id, reviewId, "reviews", takeId);
            if (take.id === shot.selectedTakeId || /通过|approve|selected/i.test(take.verdict || "")) this.putRelation(project.id, takeId, "approved-for", reviewId);
          }
        }
      }
      for (const item of project.exports || []) {
        const id = put({ sourceKey: "export:" + item.id, type: "rough-cut", stage: "cut", title: item.name || "粗剪版本", summary: item.status || "导出版本", status: item.status || "ready", filePath: item.relativePath || "", mediaKind: mediaKind(item.relativePath), metadata: { ...item }, createdAt: item.createdAt, updatedAt: item.updatedAt });
        for (const shot of project.shots || []) if (shot.selectedTakeId) this.putRelation(project.id, objectId(project.id, "take:" + shot.selectedTakeId), "approved-for", id);
      }
      for (const skillRun of project.skillRuns || []) {
        const skillId = put({ sourceKey: "skill-run:" + skillRun.id, type: "skill-run", stage: skillRun.stage || "intake", title: "Skill · " + (skillRun.skillName || skillRun.skillId || "执行"), summary: compact(skillRun.summary || skillRun.error), status: skillRun.status || "queued", filePath: skillRun.outputRelativePath || "", mediaKind: skillRun.outputRelativePath ? "file" : "", metadata: { ...skillRun }, createdAt: skillRun.createdAt, updatedAt: skillRun.completedAt || skillRun.createdAt });
        this.putRelation(project.id, skillId, "derived-from", skillRun.stage === "script" ? scriptId : briefId);
      }
      const agentPlans = this.db.prepare("SELECT id,status,result_json FROM agent_tasks WHERE project_id=?").all(project.id);
      for (const plan of agentPlans) {
        const result = json(plan.result_json);
        const resultJobs = [...(result.jobs || []), ...(result.job ? [result.job] : [])].filter(Boolean);
        for (const resultJob of resultJobs) if (jobIds.has(resultJob.id)) this.putRelation(project.id, jobIds.get(resultJob.id), "derived-from", objectId(project.id, "agent-task:" + plan.id));
        const currentJobs = resultJobs.map((entry) => (project.generationJobs || []).find((job) => job.id === entry.id)).filter(Boolean);
        if (!currentJobs.length) continue;
        let nextStatus = plan.status;
        const failedJob = currentJobs.find((job) => job.status === "failed");
        if (failedJob) nextStatus = "failed";
        else if (currentJobs.every((job) => ["imported", "complete"].includes(job.status))) nextStatus = "complete";
        else if (currentJobs.some((job) => ["browser-unlimited", "browser-member", "manual-member"].includes(job.mode) && job.status === "ready")) nextStatus = "preparing-files";
        else if (currentJobs.some((job) => ["uploading", "submitted", "rendering", "downloaded"].includes(job.status))) nextStatus = "generating";
        const nextError = failedJob ? String(failedJob.error || "生成平台返回失败").slice(0, 1000) : nextStatus === "complete" ? "" : undefined;
        const currentError = this.db.prepare("SELECT error FROM agent_tasks WHERE id=?").get(plan.id)?.error || "";
        if (nextStatus !== plan.status || (nextError !== undefined && nextError !== currentError)) {
          const now = new Date().toISOString();
          this.db.prepare("UPDATE agent_tasks SET status=?,error=COALESCE(?,error),updated_at=? WHERE id=?").run(nextStatus, nextError ?? null, now, plan.id);
          this.db.prepare("UPDATE objects SET status=?,updated_at=? WHERE id=?").run(nextStatus, now, objectId(project.id, "agent-task:" + plan.id));
        }
      }
    };
    this.transaction(run);
  }

  getGraph(projectId) {
    const project = this.db.prepare("SELECT * FROM projects WHERE id=?").get(projectId);
    if (!project) return null;
    const nodes = this.db.prepare(`SELECT o.*,p.x,p.y,p.width,p.height,p.collapsed FROM objects o
      JOIN canvas_positions p ON p.object_id=o.id WHERE o.project_id=? ORDER BY o.stage,o.created_at,o.id`).all(projectId)
      .map((row) => ({ id: row.id, type: row.type, stage: row.stage, title: row.title, summary: row.summary, status: row.status,
        prompt: row.prompt, platform: row.platform, model: row.model, taskNumber: row.task_number, filePath: row.file_path,
        mediaKind: row.media_kind, metadata: json(row.metadata_json), position: { x: row.x, y: row.y }, size: { width: row.width, height: row.height }, createdAt: row.created_at, updatedAt: row.updated_at, collapsed: Boolean(row.collapsed) }))
      .filter((node) => node.metadata?.metadata?.validationStatus !== "rejected");
    const visibleIds = new Set(nodes.map((node) => node.id));
    const edges = this.db.prepare("SELECT * FROM relations WHERE project_id=? ORDER BY created_at,id").all(projectId)
      .map((row) => ({ id: row.id, source: row.source_id, target: row.target_id, predicate: row.predicate, metadata: json(row.metadata_json) }))
      .filter((edge) => visibleIds.has(edge.source) && visibleIds.has(edge.target));
    const tasks = this.db.prepare("SELECT * FROM agent_tasks WHERE project_id=? AND archived_at IS NULL ORDER BY created_at DESC LIMIT 50").all(projectId)
      .map((row) => ({ ...row, context: json(row.context_json, []), payload: json(row.payload_json), result: json(row.result_json) }));
    return { project, nodes, edges, tasks, stages: STAGE_ORDER };
  }

  listMediaObjects(limit = 120) {
    const bounded = Math.max(1, Math.min(500, Number(limit) || 120));
    const rows = this.db.prepare(`SELECT o.*,p.title AS project_title,cp.x,cp.y,cp.width,cp.height,cp.collapsed
      FROM objects o JOIN projects p ON p.id=o.project_id JOIN canvas_positions cp ON cp.object_id=o.id
      WHERE o.file_path<>'' AND o.media_kind IN ('image','video') ORDER BY o.updated_at DESC,o.id DESC LIMIT ?`).all(Math.min(1000, bounded * 4));
    const priority = (row) => row.type === "video-take" ? 4 : row.type === "rough-cut" ? 3 : ["generated-image", "uploaded-reference"].includes(row.type) ? 2 : 1;
    const unique = new Map();
    for (const row of rows) {
      const metadata = json(row.metadata_json);
      if (metadata?.metadata?.validationStatus === "rejected") continue;
      const key = `${row.project_id}:${row.file_path}`;
      const current = unique.get(key);
      if (current && priority(current.node) >= priority(row)) continue;
      unique.set(key, {
        projectId: row.project_id,
        projectTitle: row.project_title,
        node: { id: row.id, type: row.type, stage: row.stage, title: row.title, summary: row.summary, status: row.status,
          prompt: row.prompt, platform: row.platform, model: row.model, taskNumber: row.task_number, filePath: row.file_path,
          mediaKind: row.media_kind, metadata, position: { x: row.x, y: row.y }, size: { width: row.width, height: row.height },
          createdAt: row.created_at, updatedAt: row.updated_at, collapsed: Boolean(row.collapsed) },
      });
    }
    return [...unique.values()].slice(0, bounded);
  }

  searchMediaObjects(input = {}) {
    const query = String(input.query || "").trim().toLowerCase();
    const tokens = [...new Set(query.split(/[\s,，。/]+/).filter(Boolean))].slice(0, 12);
    const limit = Math.max(1, Math.min(200, Number(input.limit) || 60));
    const projectId = String(input.projectId || "");
    const kind = ["image", "video"].includes(input.kind) ? input.kind : "";
    const candidates = this.listMediaObjects(500).filter((entry) => (!projectId || entry.projectId === projectId) && (!kind || entry.node.mediaKind === kind));
    const scored = candidates.map((entry) => {
      const node = entry.node;
      const metadataText = JSON.stringify(node.metadata || {}).toLowerCase();
      const title = String(node.title || "").toLowerCase();
      const prompt = String(node.prompt || "").toLowerCase();
      const summary = String(node.summary || "").toLowerCase();
      const projectTitle = String(entry.projectTitle || "").toLowerCase();
      const score = tokens.reduce((total, token) => total
        + (title.includes(token) ? 12 : 0)
        + (prompt.includes(token) ? 7 : 0)
        + (summary.includes(token) ? 5 : 0)
        + (projectTitle.includes(token) ? 4 : 0)
        + (metadataText.includes(token) ? 3 : 0), 0);
      return { ...entry, search: { score, matchedTokens: tokens.filter((token) => [title, prompt, summary, projectTitle, metadataText].some((value) => value.includes(token))), indexedFields: ["title", "prompt", "summary", "project", "metadata"] } };
    }).filter((entry) => !tokens.length || entry.search.matchedTokens.length === tokens.length)
      .sort((a, b) => b.search.score - a.search.score || String(b.node.updatedAt || "").localeCompare(String(a.node.updatedAt || "")));
    return { query, mode: "metadata-multimodal", total: scored.length, items: scored.slice(0, limit), limitations: ["当前版本检索图片与视频的标题、Prompt、项目和技术元数据；视觉向量与语音转写索引仍需本地索引 Worker。"] };
  }

  runtimeSummary() {
    const scalar = (sql) => Number(Object.values(this.db.prepare(sql).get() || { value: 0 })[0] || 0);
    const taskStates = Object.fromEntries(this.db.prepare("SELECT status,COUNT(*) AS count FROM agent_tasks WHERE archived_at IS NULL GROUP BY status ORDER BY status").all().map((row) => [row.status, Number(row.count)]));
    const mediaKinds = Object.fromEntries(this.db.prepare("SELECT media_kind,COUNT(*) AS count FROM objects WHERE media_kind<>'' GROUP BY media_kind ORDER BY media_kind").all().map((row) => [row.media_kind, Number(row.count)]));
    return {
      checkedAt: new Date().toISOString(),
      database: { integrity: this.db.prepare("PRAGMA quick_check").all().map((row) => Object.values(row)[0]), path: this.dbPath },
      counts: { projects: scalar("SELECT COUNT(*) FROM projects"), objects: scalar("SELECT COUNT(*) FROM objects"), relations: scalar("SELECT COUNT(*) FROM relations"), activeTasks: scalar("SELECT COUNT(*) FROM agent_tasks WHERE archived_at IS NULL") },
      taskStates,
      mediaKinds,
    };
  }

  exportProjectState(projectId) {
    const project = this.db.prepare("SELECT * FROM projects WHERE id=?").get(projectId);
    if (!project) throw Object.assign(new Error("图数据库中不存在该项目"), { statusCode: 404 });
    const objects = this.db.prepare("SELECT * FROM objects WHERE project_id=? ORDER BY id").all(projectId);
    const objectVersions = this.db.prepare(`SELECT v.* FROM object_versions v JOIN objects o ON o.id=v.object_id WHERE o.project_id=? ORDER BY v.id`).all(projectId);
    const positions = this.db.prepare(`SELECT p.* FROM canvas_positions p JOIN objects o ON o.id=p.object_id WHERE o.project_id=? ORDER BY p.object_id`).all(projectId);
    const relations = this.db.prepare("SELECT * FROM relations WHERE project_id=? ORDER BY id").all(projectId);
    const agentTasks = this.db.prepare("SELECT * FROM agent_tasks WHERE project_id=? ORDER BY created_at,id").all(projectId);
    const releasePackages = this.db.prepare("SELECT * FROM release_packages WHERE project_id=? ORDER BY created_at,id").all(projectId);
    return { project, objects, objectVersions, positions, relations, agentTasks, releasePackages };
  }

  integrityReport(projectId) {
    const sqlite = this.db.prepare("PRAGMA integrity_check").all().map((row) => Object.values(row)[0]);
    const foreignKeys = this.db.prepare("PRAGMA foreign_key_check").all();
    const objectCount = Number(this.db.prepare("SELECT COUNT(*) AS count FROM objects WHERE project_id=?").get(projectId)?.count || 0);
    const relationCount = Number(this.db.prepare("SELECT COUNT(*) AS count FROM relations WHERE project_id=?").get(projectId)?.count || 0);
    const missingPositions = Number(this.db.prepare(`SELECT COUNT(*) AS count FROM objects o LEFT JOIN canvas_positions p ON p.object_id=o.id WHERE o.project_id=? AND p.object_id IS NULL`).get(projectId)?.count || 0);
    return { ok: sqlite.every((item) => item === "ok") && foreignKeys.length === 0 && missingPositions === 0, sqlite, foreignKeys, objectCount, relationCount, missingPositions };
  }

  restoreProjectState(project, state = {}) {
    const projectId = String(project?.id || "");
    if (!projectId) throw Object.assign(new Error("快照缺少项目 ID"), { statusCode: 400 });
    const now = new Date().toISOString();
    this.transaction(() => {
      this.db.prepare("DELETE FROM projects WHERE id=?").run(projectId);
      this.upsertProject(project);
      const insertObject = this.db.prepare(`INSERT INTO objects(id,project_id,source_key,type,stage,title,summary,status,prompt,platform,model,task_number,file_path,media_kind,metadata_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      for (const item of state.objects || []) {
        if (String(item.project_id) !== projectId) continue;
        insertObject.run(item.id, projectId, item.source_key, item.type, item.stage, item.title, item.summary || "", item.status || "draft", item.prompt || "", item.platform || "", item.model || "", item.task_number || "", item.file_path || "", item.media_kind || "", item.metadata_json || "{}", item.created_at || now, item.updated_at || now);
      }
      const insertVersion = this.db.prepare("INSERT INTO object_versions(id,object_id,version_no,file_path,sha256,payload_json,created_at) VALUES(?,?,?,?,?,?,?)");
      for (const item of state.objectVersions || []) if (this.db.prepare("SELECT 1 FROM objects WHERE id=? AND project_id=?").get(item.object_id, projectId)) insertVersion.run(item.id, item.object_id, item.version_no, item.file_path || "", item.sha256 || "", item.payload_json || "{}", item.created_at || now);
      const insertPosition = this.db.prepare("INSERT INTO canvas_positions(object_id,x,y,width,height,collapsed,updated_at) VALUES(?,?,?,?,?,?,?)");
      for (const position of state.positions || []) if (this.db.prepare("SELECT 1 FROM objects WHERE id=? AND project_id=?").get(position.object_id, projectId)) insertPosition.run(position.object_id, Number(position.x) || 0, Number(position.y) || 0, Number(position.width) || 300, Number(position.height) || 190, Number(position.collapsed) ? 1 : 0, position.updated_at || now);
      const insertRelation = this.db.prepare("INSERT INTO relations(id,project_id,source_id,predicate,target_id,metadata_json,created_at) VALUES(?,?,?,?,?,?,?)");
      for (const relation of state.relations || state.manualRelations || []) {
        const sourceExists = this.db.prepare("SELECT 1 FROM objects WHERE id=? AND project_id=?").get(relation.source_id, projectId);
        const targetExists = this.db.prepare("SELECT 1 FROM objects WHERE id=? AND project_id=?").get(relation.target_id, projectId);
        if (sourceExists && targetExists) insertRelation.run(relation.id, projectId, relation.source_id, relation.predicate, relation.target_id, relation.metadata_json || "{}", relation.created_at || now);
      }
      const insertTask = this.db.prepare(`INSERT INTO agent_tasks(id,project_id,operation,mode,status,model_key,platform,billing,estimated_rule,budget_cap,prompt,context_json,payload_json,result_json,error,confirmed_at,archived_at,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      for (const task of state.agentTasks || []) {
        if (String(task.project_id) !== projectId) continue;
        insertTask.run(task.id, projectId, task.operation, task.mode, task.status, task.model_key, task.platform, task.billing, task.estimated_rule, task.budget_cap ?? null, task.prompt, task.context_json || "[]", task.payload_json || "{}", task.result_json || "{}", task.error || "", task.confirmed_at || null, task.archived_at || null, task.created_at || now, task.updated_at || now);
      }
      const insertRelease = this.db.prepare("INSERT INTO release_packages(id,project_id,platform,title,manifest_path,archive_path,payload_json,created_at) VALUES(?,?,?,?,?,?,?,?)");
      for (const item of state.releasePackages || []) {
        if (String(item.project_id) !== projectId) continue;
        insertRelease.run(item.id, projectId, item.platform, item.title, item.manifest_path, item.archive_path, item.payload_json || "{}", item.created_at || now);
      }
    });
    return this.getGraph(projectId);
  }

  updatePositions(projectId, positions = []) {
    const now = new Date().toISOString();
    const update = this.db.prepare(`UPDATE canvas_positions SET x=?,y=?,width=?,height=?,updated_at=?
      WHERE object_id=? AND EXISTS(SELECT 1 FROM objects WHERE id=? AND project_id=?)`);
    const run = () => {
      for (const item of positions) update.run(Number(item.x) || 0, Number(item.y) || 0, Number(item.width) || 300, Number(item.height) || 190, now, item.id, item.id, projectId);
    };
    this.transaction(run);
  }

  updateCollapsed(projectId, ids = [], collapsed = true) {
    const now = new Date().toISOString();
    const update = this.db.prepare(`UPDATE canvas_positions SET collapsed=?,updated_at=?
      WHERE object_id=? AND EXISTS(SELECT 1 FROM objects WHERE id=? AND project_id=?)`);
    const run = () => {
      for (const id of [...new Set(ids.map(String).filter(Boolean))]) update.run(collapsed ? 1 : 0, now, id, id, projectId);
    };
    this.transaction(run);
  }

  createTask(projectId, input) {
    const id = "task-plan-" + randomUUID();
    const now = new Date().toISOString();
    this.db.prepare(`INSERT INTO agent_tasks(id,project_id,operation,mode,status,model_key,platform,billing,estimated_rule,budget_cap,prompt,context_json,payload_json,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, projectId, input.operation, input.mode, input.status, input.modelKey, input.platform,
      input.billing, input.estimatedRule, input.budgetCap ?? null, input.prompt, JSON.stringify(input.context || []), JSON.stringify(input.payload || {}), now, now);
    this.putObject(projectId, { sourceKey: "agent-task:" + id, type: "generation-task", stage: "generate", title: "待确认 · " + input.operation, summary: compact(input.prompt), status: input.status, prompt: input.prompt, platform: input.platform, model: input.modelKey, metadata: { agentTaskId: id, billing: input.billing, estimatedRule: input.estimatedRule } }, 99);
    for (const sourceId of input.context || []) this.putRelation(projectId, objectId(projectId, "agent-task:" + id), "references", sourceId);
    return this.getTask(id);
  }

  getTask(id) {
    const row = this.db.prepare("SELECT * FROM agent_tasks WHERE id=?").get(id);
    return row ? { ...row, context: json(row.context_json, []), payload: json(row.payload_json), result: json(row.result_json) } : null;
  }

  updateTask(id, status, result = {}, error = "") {
    const now = new Date().toISOString();
    this.db.prepare("UPDATE agent_tasks SET status=?,result_json=?,error=?,confirmed_at=COALESCE(confirmed_at,?),updated_at=? WHERE id=?")
      .run(status, JSON.stringify(result), error, status === "confirmed" || status === "submitted" ? now : null, now, id);
    const task = this.getTask(id);
    if (task) this.db.prepare("UPDATE objects SET status=?,task_number=?,updated_at=? WHERE id=?")
      .run(status, result.job?.submitId || result.job?.id || result.jobs?.[0]?.id || "", now, objectId(task.project_id, "agent-task:" + id));
    return this.getTask(id);
  }

  cancelTask(projectId, id) {
    const task = this.getTask(id);
    if (!task || task.project_id !== projectId) throw Object.assign(new Error("任务不存在"), { statusCode: 404 });
    const cancellable = new Set(["draft", "validating", "awaiting-confirmation", "policy-approved", "queued", "preparing-files"]);
    if (!cancellable.has(task.status)) throw Object.assign(new Error("任务已提交到平台，当前只能等待结果或失败后重试"), { statusCode: 409 });
    return this.updateTask(id, "cancelled", task.result || {}, "");
  }

  archiveTask(projectId, id) {
    const task = this.getTask(id);
    if (!task || task.project_id !== projectId) throw Object.assign(new Error("任务不存在"), { statusCode: 404 });
    const archivable = new Set(["complete", "failed", "cancelled"]);
    if (!archivable.has(task.status)) throw Object.assign(new Error("进行中的任务不能归档"), { statusCode: 409 });
    const now = new Date().toISOString();
    this.db.prepare("UPDATE agent_tasks SET archived_at=?,updated_at=? WHERE id=?").run(now, now, id);
    this.db.prepare("UPDATE canvas_positions SET collapsed=1,updated_at=? WHERE object_id=?").run(now, objectId(projectId, "agent-task:" + id));
    return { ...this.getTask(id), archived_at: now };
  }

  addReleasePackage(projectId, item) {
    this.db.prepare("INSERT INTO release_packages(id,project_id,platform,title,manifest_path,archive_path,payload_json,created_at) VALUES(?,?,?,?,?,?,?,?)")
      .run(item.id, projectId, item.platform, item.title, item.manifestPath, item.archivePath, JSON.stringify(item.payload), item.createdAt);
    const packageId = this.putObject(projectId, { sourceKey: "release:" + item.id, type: "release-package", stage: "publish", title: item.title, summary: item.platform + " · 可下载", status: "ready", filePath: item.archivePath, mediaKind: "file", metadata: item }, 0);
    for (const sourceId of item.sourceObjectIds || []) this.putRelation(projectId, sourceId, "included-in", packageId);
    return packageId;
  }
}
