import path from "node:path";
import { getModel } from "./model-catalog.mjs";

function parseCandidate(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const lines = trimmed.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      try {
        const value = JSON.parse(lines[index]);
        if (value && typeof value === "object") return value;
      } catch {
        // Higgsfield can print progress text before the final JSON payload.
      }
    }
  }
  return null;
}

export function parseHiggsfieldJson(stdout, stderr = "") {
  const parsed = parseCandidate(stdout) || parseCandidate(stderr);
  if (!parsed) throw new Error("Higgsfield 没有返回可解析的 JSON");
  return parsed;
}

export function buildHiggsfieldImageSubmission({ job, assets, root }) {
  const selectedModel = getModel(job.model, "image");
  if (selectedModel.provider !== "higgsfield" || selectedModel.execution === "browser-unlimited") throw new Error("该 Higgsfield 图片模型不走 CLI：" + job.model);
  if (!selectedModel.qualities.includes(job.settings.resolution)) throw new Error(selectedModel.label + " 不支持 " + job.settings.resolution);
  if (!selectedModel.ratios.includes(job.settings.aspectRatio)) throw new Error(selectedModel.label + " 不支持 " + job.settings.aspectRatio);
  if (assets.length > (selectedModel.maxReferences || 0)) throw new Error(selectedModel.label + " 最多支持 " + selectedModel.maxReferences + " 张参考图");
  const taskType = selectedModel.cliModel || selectedModel.id;
  const args = [
    "generate", "create", taskType,
    "--prompt", job.promptSnapshot,
    "--aspect_ratio", job.settings.aspectRatio,
    "--resolution", job.settings.resolution,
  ];
  for (const asset of assets) args.push("--image-references", path.resolve(root, asset.relativePath));
  args.push("--wait", "--wait-timeout", "20m", "--wait-interval", "5s", "--json", "--no-color");
  return {
    args,
    taskType,
    modelVersion: selectedModel.label,
    note: assets.length ? `Higgsfield 将上传 ${assets.length} 张参考图` : "Higgsfield 文生图任务",
  };
}

export function buildHiggsfieldVideoSubmission({ project, shot, job, assets, root }) {
  const selectedModel = getModel(job.model, "video");
  if (selectedModel.provider !== "higgsfield") throw new Error("该视频模型不属于 Higgsfield：" + job.model);
  if (!selectedModel.qualities.includes(job.settings.resolution)) throw new Error(selectedModel.label + " 不支持 " + job.settings.resolution);
  if (!selectedModel.omitAspectRatio && !selectedModel.ratios.includes(job.settings.aspectRatio)) throw new Error(selectedModel.label + " 不支持 " + job.settings.aspectRatio);
  const minDuration = selectedModel.duration?.min ?? 1;
  const maxDuration = selectedModel.duration?.max ?? Number.MAX_SAFE_INTEGER;
  if (job.settings.duration < minDuration || job.settings.duration > maxDuration) throw new Error(`${selectedModel.label} 时长只支持 ${minDuration}-${maxDuration}s`);
  if (assets.some((asset) => !/\.(png|jpe?g|webp|gif|bmp)$/i.test(asset.relativePath))) throw new Error("当前 Higgsfield 视频模型只接收图片参考");
  if (assets.length > (selectedModel.maxReferences || 0)) throw new Error(selectedModel.label + " 最多支持 " + selectedModel.maxReferences + " 张参考图");
  if (selectedModel.cliModel === "grok_video_v15" && assets.length && job.settings.resolution === "1080p") throw new Error("Grok Video 1.5 使用参考图时最高支持 720p");
  const taskType = selectedModel.cliModel || selectedModel.id;
  const args = [
    "generate", "create", taskType,
    "--prompt", job.promptSnapshot || shot.prompt,
    "--duration", String(job.settings.duration || shot.duration),
    "--resolution", job.settings.resolution || shot.quality,
  ];
  if (!selectedModel.omitAspectRatio) args.push("--aspect_ratio", job.settings.aspectRatio || project.aspectRatio);
  if (taskType === "seedance_2_5") args.push("--mode", assets.length ? "omni_reference" : "t2v");
  for (const asset of assets) args.push("--image-references", path.resolve(root, asset.relativePath));
  args.push("--wait", "--wait-timeout", "25m", "--wait-interval", "5s", "--json", "--no-color");
  return {
    args,
    taskType,
    modelVersion: selectedModel.label,
    note: assets.length ? `Higgsfield 将上传 ${assets.length} 张分镜 / 参考图` : "Higgsfield 文生视频任务",
  };
}

export function higgsfieldJobs(output) {
  if (Array.isArray(output)) return output.filter((item) => item && typeof item === "object");
  if (Array.isArray(output?.jobs)) return output.jobs.filter((item) => item && typeof item === "object");
  if (output && typeof output === "object") return [output];
  return [];
}

export function higgsfieldJobIds(output) {
  return higgsfieldJobs(output).map((job) => String(job.id || job.job_id || "")).filter(Boolean);
}

export function higgsfieldResultUrls(output) {
  return higgsfieldJobs(output)
    .flatMap((job) => [
      job.result_url,
      job.url,
      job.result?.url,
      job.result?.raw?.url,
      ...(Array.isArray(job.result_urls) ? job.result_urls : []),
      ...(Array.isArray(job.results) ? job.results.flatMap((result) => [result?.url, result?.raw?.url]) : []),
    ])
    .map(String)
    .filter((value) => /^https:\/\//i.test(value));
}

export function higgsfieldCreditCount(output) {
  const values = higgsfieldJobs(output).map((job) => Number(job.credit_count ?? job.cost_credits ?? job.cost)).filter(Number.isFinite);
  return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
}

export function higgsfieldFailure(output) {
  const failed = higgsfieldJobs(output).find((job) => ["failed", "error", "cancelled", "canceled"].includes(String(job.status || "").toLowerCase()));
  return String(failed?.error || failed?.message || output?.error || output?.message || "Higgsfield 生成失败");
}
