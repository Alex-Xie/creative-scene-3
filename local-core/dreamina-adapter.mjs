import path from "node:path";
import { getModel } from "./model-catalog.mjs";

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".webm", ".m4v"]);
const AUDIO_EXTENSIONS = new Set([".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"]);
const SUPPORTED_RATIOS = new Set(["1:1", "3:4", "16:9", "4:3", "9:16", "21:9"]);

function mediaKind(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  if (VIDEO_EXTENSIONS.has(extension)) return "video";
  if (AUDIO_EXTENSIONS.has(extension)) return "audio";
  return "other";
}

function flag(name, value) {
  return "--" + name + "=" + String(value);
}

export function buildDreaminaSubmission({ project, shot, assets, root }) {
  const references = assets.map((asset) => ({
    ...asset,
    absolutePath: path.resolve(root, asset.relativePath),
  }));
  const images = references.filter((asset) => mediaKind(asset.absolutePath) === "image");
  const videos = references.filter((asset) => mediaKind(asset.absolutePath) === "video");
  const audios = references.filter((asset) => mediaKind(asset.absolutePath) === "audio");
  const prompt = String(shot.prompt || "").trim();
  const duration = Number(shot.duration);
  if (!prompt) throw new Error("当前镜头还没有可提交 Prompt");
  const selectedModel = getModel(shot.model, "video");
  if (selectedModel.provider !== "dreamina") throw new Error("所选模型属于 PixVerse，不能交给 Dreamina CLI");
  if (!Number.isFinite(duration) || duration < selectedModel.duration.min || duration > selectedModel.duration.max) {
    throw new Error("Dreamina · " + selectedModel.label + " 支持 " + selectedModel.duration.min + "–" + selectedModel.duration.max + " 秒");
  }
  const ratio = SUPPORTED_RATIOS.has(project.aspectRatio) && selectedModel.ratios.includes(project.aspectRatio) ? project.aspectRatio : selectedModel.ratios[0];
  const quality = String(shot.quality || "720p").toLowerCase();
  if (!selectedModel.qualities.includes(quality)) throw new Error("Dreamina · " + selectedModel.label + " 不支持 " + quality);
  const shared = [flag("prompt", prompt), flag("duration", duration), flag("video_resolution", quality)];

  if (videos.length || audios.length || images.length > 1) {
    if (!selectedModel.modes.includes("reference")) throw new Error("Dreamina · " + selectedModel.label + " 不支持多素材全能参考，请改选 Dreamina Seedance 2.0 系列");
    if (!images.length && !videos.length) throw new Error("全能参考至少需要一张图片或一个视频");
    const args = ["multimodal2video"];
    for (const asset of images) args.push(flag("image", asset.absolutePath));
    for (const asset of videos) args.push(flag("video", asset.absolutePath));
    for (const asset of audios) args.push(flag("audio", asset.absolutePath));
    args.push(...shared, flag("ratio", ratio), flag("model_version", selectedModel.id));
    return {
      command: "multimodal2video",
      taskType: "multimodal2video",
      modelVersion: selectedModel.id,
      args,
      referenceCount: images.length + videos.length + audios.length,
      note: "多素材已自动路由到全能参考",
    };
  }

  if (images.length === 1) {
    if (!selectedModel.modes.includes("image")) throw new Error("Dreamina · " + selectedModel.label + " 不支持图生视频");
    return {
      command: "image2video",
      taskType: "image2video",
      modelVersion: selectedModel.id,
      args: ["image2video", flag("image", images[0].absolutePath), ...shared, flag("model_version", selectedModel.id)],
      referenceCount: 1,
      note: "单张主参考已自动路由到图生视频",
    };
  }

  return {
    command: "text2video",
    taskType: "text2video",
    modelVersion: selectedModel.id,
    args: ["text2video", ...shared, flag("ratio", ratio), flag("model_version", selectedModel.id)],
    referenceCount: 0,
    note: "无媒体引用，已自动路由到文生视频",
  };
}

export function buildDreaminaImageSubmission({ job, assets, root }) {
  const selectedModel = getModel(job.model, "image");
  if (selectedModel.provider !== "dreamina") throw new Error("所选图片模型属于 PixVerse，不能交给 Dreamina CLI");
  const prompt = String(job.promptSnapshot || "").trim();
  if (!prompt) throw new Error("图片生成还没有 Prompt");
  const references = assets.map((asset) => path.resolve(root, asset.relativePath));
  if (references.some((item) => mediaKind(item) !== "image")) throw new Error("Dreamina 图片生成只能引用图片资产");
  if (references.length > selectedModel.maxReferences) throw new Error(selectedModel.label + " 最多支持 " + selectedModel.maxReferences + " 张参考图");
  const quality = String(job.settings?.resolution || "2k").toLowerCase();
  const ratio = String(job.settings?.aspectRatio || "16:9");
  const count = Math.max(1, Math.min(4, Number(job.settings?.count) || 1));
  if (!selectedModel.qualities.includes(quality)) throw new Error("Dreamina · " + selectedModel.label + " 不支持 " + quality);
  if (!selectedModel.ratios.includes(ratio)) throw new Error("Dreamina · " + selectedModel.label + " 不支持 " + ratio);
  const shared = [flag("prompt", prompt), flag("ratio", ratio), flag("resolution_type", quality), flag("model_version", selectedModel.id), flag("generate_num", count)];
  if (references.length) {
    return { taskType: "image2image", modelVersion: selectedModel.id, args: ["image2image", flag("images", references.join(",")), ...shared], note: "参考图已路由到 Dreamina 图生图" };
  }
  return { taskType: "text2image", modelVersion: selectedModel.id, args: ["text2image", ...shared], note: "无参考图，已路由到 Dreamina 文生图" };
}

export function buildDreaminaUpscaleSubmission({ job, asset, root }) {
  if (!asset) throw new Error("要放大的图片资产不存在");
  if (mediaKind(path.resolve(root, asset.relativePath)) !== "image") throw new Error("即梦高清放大只支持图片资产");
  const resolution = String(job.settings?.resolution || "4k").toLowerCase();
  if (!["2k", "4k", "8k"].includes(resolution)) throw new Error("即梦高清放大仅支持 2K、4K 或 8K");
  return {
    taskType: "image_upscale",
    modelVersion: "dreamina-upscale",
    args: ["image_upscale", flag("image", path.resolve(root, asset.relativePath)), flag("resolution_type", resolution)],
    referenceCount: 1,
    note: "源图保留不覆盖，正在提交高清放大",
  };
}

export function parseDreaminaJson(stdout = "", stderr = "") {
  const candidates = [stdout, stderr].map(String).filter(Boolean);
  for (const candidate of candidates) {
    const firstObject = candidate.indexOf("{");
    const lastObject = candidate.lastIndexOf("}");
    if (firstObject >= 0 && lastObject > firstObject) {
      try {
        return JSON.parse(candidate.slice(firstObject, lastObject + 1));
      } catch {
        // Try array output below.
      }
    }
    const firstArray = candidate.indexOf("[");
    const lastArray = candidate.lastIndexOf("]");
    if (firstArray >= 0 && lastArray > firstArray) {
      try {
        return JSON.parse(candidate.slice(firstArray, lastArray + 1));
      } catch {
        // Continue to the next stream.
      }
    }
  }
  throw new Error("Dreamina CLI 没有返回可解析的 JSON");
}

export function dreaminaTaskState(output = {}) {
  const status = String(output.gen_status || output.status || "").toLowerCase();
  if (["success", "succeeded", "complete", "completed", "finish", "finished"].includes(status)) return "success";
  if (["failed", "fail", "error", "cancelled", "canceled"].includes(status)) return "failed";
  return "running";
}

export function dreaminaSubmitId(output = {}) {
  if (output.submit_id) return String(output.submit_id);
  if (Array.isArray(output) && output[0]?.submit_id) return String(output[0].submit_id);
  if (output.data?.submit_id) return String(output.data.submit_id);
  return "";
}

export function dreaminaResultPaths(output = {}) {
  const result = output.result_json || output.result || {};
  const videos = Array.isArray(result.videos) ? result.videos : [];
  const images = Array.isArray(result.images) ? result.images : [];
  return {
    videos: videos.map((item) => item?.path).filter(Boolean).map(String),
    images: images.map((item) => item?.path).filter(Boolean).map(String),
  };
}

export function dreaminaFailure(output = {}) {
  return String(output.fail_reason || output.error?.message || output.message || "即梦生成失败").slice(0, 2000);
}
