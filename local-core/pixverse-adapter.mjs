import path from "node:path";
import { getModel } from "./model-catalog.mjs";

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".webm", ".m4v"]);
const AUDIO_EXTENSIONS = new Set([".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"]);

function mediaKind(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  if (VIDEO_EXTENSIONS.has(extension)) return "video";
  if (AUDIO_EXTENSIONS.has(extension)) return "audio";
  return "other";
}

function validateSettings(model, settings = {}) {
  const quality = String(settings.resolution || model.qualities[0]).toLowerCase();
  const ratio = String(settings.aspectRatio || model.ratios[0]);
  if (!model.qualities.includes(quality)) throw new Error("PixVerse · " + model.label + " 不支持 " + quality);
  if (!model.ratios.includes(ratio)) throw new Error("PixVerse · " + model.label + " 不支持 " + ratio);
  return { quality, ratio, count: Math.max(1, Math.min(4, Number(settings.count) || 1)) };
}

function validateDuration(model, value) {
  const duration = Number(value);
  if (Array.isArray(model.duration?.values) && !model.duration.values.includes(duration)) {
    throw new Error("PixVerse · " + model.label + " 仅支持 " + model.duration.values.join(" / ") + " 秒");
  }
  if (model.duration?.min !== undefined && (!Number.isFinite(duration) || duration < model.duration.min || duration > model.duration.max)) {
    throw new Error("PixVerse · " + model.label + " 支持 " + model.duration.min + "–" + model.duration.max + " 秒");
  }
  return duration;
}

function absoluteAssets(assets, root) {
  return assets.map((asset) => ({ ...asset, absolutePath: path.resolve(root, asset.relativePath) }));
}

export function buildPixverseVideoSubmission({ project, shot, assets, root, job }) {
  const selectedModel = getModel(shot.model, "video");
  if (selectedModel.provider !== "pixverse") throw new Error("所选模型属于 Dreamina，不能交给 PixVerse CLI");
  const prompt = String(job?.promptSnapshot || shot.prompt || "").trim();
  if (!prompt) throw new Error("当前镜头还没有可提交 Prompt");
  const settings = validateSettings(selectedModel, { duration: shot.duration, aspectRatio: project.aspectRatio, resolution: shot.quality, count: 1, ...(job?.settings || {}) });
  const duration = validateDuration(selectedModel, job?.settings?.duration ?? shot.duration);
  const references = absoluteAssets(assets, root);
  const images = references.filter((asset) => mediaKind(asset.absolutePath) === "image");
  const videos = references.filter((asset) => mediaKind(asset.absolutePath) === "video");
  const audios = references.filter((asset) => mediaKind(asset.absolutePath) === "audio");
  const unknown = references.filter((asset) => mediaKind(asset.absolutePath) === "other");
  if (unknown.length) throw new Error("PixVerse 不支持所选引用文件格式");
  const shared = ["--prompt", prompt, "--model", selectedModel.id, "--quality", settings.quality, "--duration", String(duration), "--count", String(settings.count), "--idempotency-key", job.id, "--no-wait", "--json"];
  if (!(selectedModel.id === "minimax-h3" && settings.ratio === "auto")) shared.push("--aspect-ratio", settings.ratio);

  if (videos.length || audios.length || images.length > 1) {
    if (!selectedModel.modes.includes("reference")) throw new Error("PixVerse · " + selectedModel.label + " 不支持多素材参考");
    if (!images.length && !videos.length) throw new Error("多素材参考至少需要一张图片或一个视频");
    const args = ["create", "reference"];
    if (images.length) args.push("--images", ...images.map((item) => item.absolutePath));
    if (videos.length) args.push("--videos", ...videos.map((item) => item.absolutePath));
    if (audios.length) args.push("--audios", ...audios.map((item) => item.absolutePath));
    args.push(...shared);
    return { taskType: "reference-video", modelVersion: selectedModel.id, args, note: "多素材已路由到 PixVerse Reference Video" };
  }
  if (images.length === 1) {
    if (!selectedModel.modes.includes("image")) throw new Error("PixVerse · " + selectedModel.label + " 不支持图生视频");
    return { taskType: "image-to-video", modelVersion: selectedModel.id, args: ["create", "video", "--image", images[0].absolutePath, ...shared], note: "单张参考已路由到 PixVerse 图生视频" };
  }
  if (!selectedModel.modes.includes("text")) throw new Error("PixVerse · " + selectedModel.label + " 需要图片输入");
  return { taskType: "text-to-video", modelVersion: selectedModel.id, args: ["create", "video", ...shared], note: "无媒体引用，已路由到 PixVerse 文生视频" };
}

export function buildPixverseImageSubmission({ job, assets, root }) {
  const selectedModel = getModel(job.model, "image");
  if (selectedModel.provider !== "pixverse") throw new Error("所选图片模型属于 Dreamina，不能交给 PixVerse CLI");
  const prompt = String(job.promptSnapshot || "").trim();
  if (!prompt) throw new Error("图片生成还没有 Prompt");
  const settings = validateSettings(selectedModel, job.settings);
  const references = absoluteAssets(assets, root);
  if (references.some((asset) => mediaKind(asset.absolutePath) !== "image")) throw new Error("PixVerse 图片生成只能引用图片资产");
  if (references.length > selectedModel.maxReferences) throw new Error(selectedModel.label + " 最多支持 " + selectedModel.maxReferences + " 张参考图");
  const args = ["create", "image", "--prompt", prompt, "--model", selectedModel.id, "--quality", settings.quality, "--aspect-ratio", settings.ratio, "--count", String(settings.count), "--idempotency-key", job.id];
  if (references.length === 1) args.push("--image", references[0].absolutePath);
  if (references.length > 1) args.push("--images", ...references.map((item) => item.absolutePath));
  args.push("--no-wait", "--json");
  return { taskType: references.length ? "image-to-image" : "text-to-image", modelVersion: selectedModel.id, args, note: references.length ? "参考图已路由到 PixVerse 图生图" : "无参考图，已路由到 PixVerse 文生图" };
}

export function parsePixverseJson(stdout = "", stderr = "") {
  for (const candidate of [stdout, stderr].map(String).filter(Boolean)) {
    const trimmed = candidate.trim();
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed !== null && typeof parsed === "object") return parsed;
    } catch {
      // Some CLI diagnostics wrap an otherwise valid JSON object.
    }
    for (const [open, close] of [["{", "}"], ["[", "]"]]) {
      const start = candidate.indexOf(open);
      const end = candidate.lastIndexOf(close);
      if (start >= 0 && end > start) {
        try {
          const parsed = JSON.parse(candidate.slice(start, end + 1));
          if (parsed !== null && typeof parsed === "object") return parsed;
        } catch { /* inspect compact JSON lines below */ }
      }
    }
    const lines = trimmed.split(/\r?\n/).reverse();
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        if (parsed !== null && typeof parsed === "object") return parsed;
      } catch { /* continue */ }
    }
  }
  throw new Error("PixVerse CLI 没有返回可解析的 JSON");
}

export function pixverseTaskIds(output = {}) {
  const visited = new Set();
  function collect(value, depth = 0) {
    if (value === null || typeof value !== "object" || visited.has(value) || depth > 4) return [];
    visited.add(value);
    if (Array.isArray(value)) return value.flatMap((item) => collect(item, depth + 1));
    const direct = value.video_ids || value.image_ids || value.audio_ids || value.ids || value.video_id || value.image_id || value.audio_id || value.id;
    if (direct !== undefined && direct !== null) {
      return (Array.isArray(direct) ? direct : [direct]).map(String).filter(Boolean);
    }
    return ["data", "result", "response", "payload", "output", "task", "tasks", "items"]
      .flatMap((key) => collect(value[key], depth + 1));
  }
  return [...new Set(collect(output))];
}

export function pixverseTaskState(output = {}) {
  const values = Array.isArray(output) ? output : Array.isArray(output.tasks) ? output.tasks : [output];
  const statuses = values.map((item) => String(item?.status || "").toLowerCase());
  const codes = values.map((item) => Number(item?.status_code));
  if (statuses.some((status) => ["failed", "error", "not_approved", "notapproved"].includes(status)) || codes.some((code) => code === 7 || code === 8)) return "failed";
  if (values.length && statuses.every((status) => ["completed", "complete", "success", "succeeded"].includes(status)) || values.length && codes.every((code) => code === 1)) return "success";
  return "running";
}

export function pixverseDownloadPath(output = {}) {
  return String(output.file || output.path || output.output_path || "");
}

export function pixverseFailure(output = {}) {
  return String(output.error?.message || output.error || output.message || "PixVerse 生成失败").slice(0, 2000);
}
