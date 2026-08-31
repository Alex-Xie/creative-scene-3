const DREAMINA_IMAGE_RATIOS = ["21:9", "16:9", "3:2", "4:3", "1:1", "3:4", "2:3", "9:16"];
const PIXVERSE_IMAGE_RATIOS = ["auto", "1:1", "16:9", "9:16", "4:3", "3:4", "5:4", "4:5", "3:2", "2:3", "2:1", "1:2", "21:9"];
const HIGGSFIELD_IMAGE_RATIOS = ["1:1", "3:2", "2:3", "4:3", "3:4", "4:5", "5:4", "9:16", "16:9", "21:9"];
const HAILUO_IMAGE_RATIOS = ["auto", "21:9", "16:9", "5:4", "4:3", "3:2", "1:1", "2:3", "3:4", "4:5", "9:16"];
const VIDEO_RATIOS = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"];

function model(provider, kind, id, label, options) {
  return { key: provider + ":" + id, provider, kind, id, label, ...options };
}

export const MODEL_CATALOG = [
  model("dreamina", "image", "5.0Pro", "Image 5.0 Pro", { qualities: ["1.5k", "2k", "4k"], ratios: DREAMINA_IMAGE_RATIOS, maxReferences: 10, modes: ["text", "reference"] }),
  model("dreamina", "image", "5.0", "Image 5.0", { qualities: ["2k", "4k"], ratios: DREAMINA_IMAGE_RATIOS, maxReferences: 10, modes: ["text", "reference"] }),
  model("dreamina", "image", "4.7", "Image 4.7", { qualities: ["2k", "4k"], ratios: DREAMINA_IMAGE_RATIOS, maxReferences: 10, modes: ["text", "reference"] }),

  model("pixverse", "image", "gemini-3.1-flash", "Nano Banana 2", { qualities: ["512p", "1080p", "1440p", "2160p"], ratios: PIXVERSE_IMAGE_RATIOS, maxReferences: 9, modes: ["text", "reference"], benefit: "Premium 账户 2160p 零积分已核验" }),
  model("pixverse", "image", "gemini-3.1-flash-lite", "Nano Banana 2 Lite", { qualities: ["1080p"], ratios: PIXVERSE_IMAGE_RATIOS.filter((ratio) => !["2:1", "1:2"].includes(ratio)), maxReferences: 14, modes: ["text", "reference"] }),
  model("pixverse", "image", "gpt-image-2.0", "GPT Image 2", { qualities: ["1080p", "1440p", "2160p"], ratios: PIXVERSE_IMAGE_RATIOS.filter((ratio) => !["auto", "5:4", "4:5"].includes(ratio)), maxReferences: 9, modes: ["text", "reference"] }),
  model("pixverse", "image", "gemini-3.0", "Nano Banana Pro", { qualities: ["1080p", "1440p", "2160p"], ratios: PIXVERSE_IMAGE_RATIOS, maxReferences: 9, modes: ["text", "reference"] }),
  model("pixverse", "image", "gemini-2.5-flash", "Nano Banana", { qualities: ["1080p"], ratios: PIXVERSE_IMAGE_RATIOS, maxReferences: 3, modes: ["text", "reference"] }),
  model("pixverse", "image", "seedream-5.0-pro", "Seedream 5.0 Pro", { qualities: ["1080p", "1440p"], ratios: PIXVERSE_IMAGE_RATIOS.filter((ratio) => !["2:1", "1:2"].includes(ratio)), maxReferences: 10, modes: ["text", "reference"] }),
  model("pixverse", "image", "seedream-5.0-lite", "Seedream 5.0 Lite", { qualities: ["1440p", "1800p", "2160p"], ratios: PIXVERSE_IMAGE_RATIOS.filter((ratio) => !["2:1", "1:2"].includes(ratio)), maxReferences: 6, modes: ["text", "reference"] }),
  model("pixverse", "image", "seedream-4.5", "Seedream 4.5", { qualities: ["1440p", "2160p"], ratios: PIXVERSE_IMAGE_RATIOS.filter((ratio) => !["2:1", "1:2"].includes(ratio)), maxReferences: 6, modes: ["text", "reference"] }),
  model("pixverse", "image", "seedream-4.0", "Seedream 4.0", { qualities: ["1080p", "1440p", "2160p"], ratios: PIXVERSE_IMAGE_RATIOS.filter((ratio) => !["2:1", "1:2"].includes(ratio)), maxReferences: 6, modes: ["text", "reference"] }),
  model("pixverse", "image", "qwen-image", "Qwen Image", { qualities: ["720p", "1080p"], ratios: PIXVERSE_IMAGE_RATIOS.filter((ratio) => !["auto", "2:1", "1:2"].includes(ratio)), maxReferences: 3, modes: ["text", "reference"] }),
  model("pixverse", "image", "kling-image-o3", "Kling Image O3", { qualities: ["1080p", "1440p", "2160p"], ratios: VIDEO_RATIOS.concat(["3:2", "2:3"]), maxReferences: 10, modes: ["text", "reference"] }),
  model("pixverse", "image", "kling-image-v3", "Kling Image V3", { qualities: ["1080p", "1440p"], ratios: VIDEO_RATIOS.concat(["3:2", "2:3"]), maxReferences: 1, modes: ["text", "reference"] }),

  model("higgsfield", "image", "nano_banana_pro", "Nano Banana Pro · Unlimited", { qualities: ["1k", "2k"], ratios: HIGGSFIELD_IMAGE_RATIOS, maxReferences: 14, modes: ["text", "reference"], execution: "browser-unlimited", billing: "unlimited", cliModel: "nano_banana_pro", benefit: "Higgsfield 网页 Unlimited · 最高 2K；权益有效且开关开启时为 0 credits" }),
  model("higgsfield", "image", "nano_banana_flash", "Nano Banana 2 · CLI", { qualities: ["1k", "2k", "4k"], ratios: HIGGSFIELD_IMAGE_RATIOS, maxReferences: 14, modes: ["text", "reference"], execution: "cli", billing: "credits", cliModel: "nano_banana_flash", benefit: "Higgsfield CLI · 按账户规则消耗积分" }),
  model("higgsfield", "image", "nano_banana_2_lite", "Nano Banana 2 Lite · CLI", { qualities: ["1k"], ratios: ["auto", ...HIGGSFIELD_IMAGE_RATIOS], maxReferences: 14, modes: ["text", "reference"], execution: "cli", billing: "credits", cliModel: "nano_banana_2_lite", benefit: "Higgsfield CLI · 按账户规则消耗积分" }),
  model("higgsfield", "image", "nano_banana_pro_cli", "Nano Banana Pro · CLI", { qualities: ["1k", "2k", "4k"], ratios: HIGGSFIELD_IMAGE_RATIOS, maxReferences: 14, modes: ["text", "reference"], execution: "cli", billing: "credits", cliModel: "nano_banana_pro", benefit: "Higgsfield CLI · 按账户规则消耗积分" }),
  model("higgsfield", "image", "gpt_image_2", "GPT Image 2 · CLI", { qualities: ["1k", "2k", "4k"], ratios: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"], maxReferences: 14, modes: ["text", "reference"], execution: "cli", billing: "credits", cliModel: "gpt_image_2", benefit: "Higgsfield CLI · 按账户规则消耗积分" }),
  model("higgsfield", "image", "flux_2", "FLUX.2 · CLI", { qualities: ["1k", "2k"], ratios: ["1:1", "4:3", "3:4", "16:9", "9:16"], maxReferences: 8, modes: ["text", "reference"], execution: "cli", billing: "credits", cliModel: "flux_2", benefit: "Higgsfield CLI · 按账户规则消耗积分" }),

  model("hailuo", "image", "all-image-pro-member", "全能图片 Pro · 会员网页", { qualities: ["1k", "2k", "4k"], ratios: HAILUO_IMAGE_RATIOS, maxReferences: 14, modes: ["text", "reference"], execution: "browser-member", billing: "membership", benefit: "2.0 浏览器伴侣自动上传、填参并提交；会员权益与页面积分以海螺本次显示为准" }),

  model("dreamina", "video", "seedance2.5", "Seedance 2.5", { qualities: ["480p", "720p"], ratios: VIDEO_RATIOS, duration: { min: 4, max: 30 }, modes: ["text", "image"] }),
  model("dreamina", "video", "seedance2.0_vip", "Seedance 2.0 VIP", { qualities: ["720p", "1080p", "4k"], ratios: VIDEO_RATIOS, duration: { min: 4, max: 15 }, modes: ["text", "image", "reference"] }),
  model("dreamina", "video", "seedance2.0fast_vip", "Seedance 2.0 Fast VIP", { qualities: ["720p"], ratios: VIDEO_RATIOS, duration: { min: 4, max: 15 }, modes: ["text", "image", "reference"] }),
  model("dreamina", "video", "seedance2.0mini", "Seedance 2.0 Mini", { qualities: ["720p"], ratios: VIDEO_RATIOS, duration: { min: 4, max: 15 }, modes: ["text", "image", "reference"] }),

  model("hailuo", "video", "member-web", "MiniMax H3 · 会员网页", { qualities: ["768p", "2k"], ratios: ["auto", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"], duration: { min: 4, max: 15, values: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] }, maxReferences: 12, modes: ["text", "image", "reference"], execution: "browser-member", billing: "membership", benefit: "当前海螺页面实机确认 MiniMax H3、全能参考、4–15 秒、768p/2K、最多 12 份参考；本次扣费以页面提交按钮为准" }),

  model("pixverse", "video", "v6", "PixVerse V6", { qualities: ["360p", "540p", "720p", "1080p"], ratios: VIDEO_RATIOS.concat(["3:2", "2:3"]), duration: { min: 1, max: 15 }, modes: ["text", "image", "reference"] }),
  model("pixverse", "video", "pixverse-c1", "PixVerse C1", { qualities: ["360p", "540p", "720p", "1080p"], ratios: VIDEO_RATIOS.filter((ratio) => ratio !== "21:9").concat(["3:2", "2:3"]), duration: { min: 1, max: 15 }, modes: ["text", "image", "reference"] }),
  model("pixverse", "video", "v5.6", "PixVerse v5.6", { qualities: ["360p", "480p", "540p", "720p", "1080p"], ratios: ["16:9", "4:3", "1:1", "3:4", "9:16", "3:2", "2:3"], duration: { min: 1, max: 10 }, modes: ["text", "image", "reference"] }),
  model("pixverse", "video", "seedance-2.5", "Seedance 2.5", { qualities: ["480p", "720p"], ratios: VIDEO_RATIOS, duration: { min: 4, max: 30 }, modes: ["text", "image", "reference"] }),
  model("pixverse", "video", "seedance-2.0-standard", "Seedance 2.0 Standard", { qualities: ["480p", "720p", "1080p", "2160p"], ratios: VIDEO_RATIOS, duration: { min: 4, max: 15 }, modes: ["text", "image", "reference"] }),
  model("pixverse", "video", "seedance-2.0-fast", "Seedance 2.0 Fast", { qualities: ["480p", "720p"], ratios: VIDEO_RATIOS, duration: { min: 4, max: 15 }, modes: ["text", "image", "reference"] }),
  model("pixverse", "video", "seedance-2.0-mini", "Seedance 2.0 Mini", { qualities: ["480p", "720p"], ratios: VIDEO_RATIOS, duration: { min: 4, max: 15 }, modes: ["text", "image", "reference"] }),
  model("pixverse", "video", "minimax-h3", "MiniMax H3", { qualities: ["768p", "1440p"], ratios: ["auto", ...VIDEO_RATIOS], duration: { min: 5, max: 15 }, modes: ["text", "image", "reference"] }),
  model("pixverse", "video", "gemini-omni-flash", "Google Gemini Omni", { qualities: ["720p"], ratios: ["16:9", "9:16"], duration: { min: 3, max: 10 }, modes: ["text", "image", "reference"] }),
  model("pixverse", "video", "grok-imagine-1.5", "Grok Imagine 1.5", { qualities: ["480p", "720p"], ratios: ["auto"], duration: { min: 1, max: 15 }, modes: ["image"] }),
  model("pixverse", "video", "grok-imagine", "Grok Imagine", { qualities: ["480p", "720p"], ratios: VIDEO_RATIOS.filter((ratio) => ratio !== "21:9").concat(["3:2", "2:3"]), duration: { min: 1, max: 15 }, modes: ["text", "image", "reference"] }),
  model("pixverse", "video", "happyhorse-1.0", "Happy Horse 1.0", { qualities: ["720p", "1080p"], ratios: ["16:9", "9:16", "1:1", "4:3", "3:4"], duration: { min: 3, max: 15 }, modes: ["text", "image"] }),
  model("pixverse", "video", "kling-o3-pro", "Kling O3 Pro", { qualities: ["720p"], ratios: ["16:9", "9:16", "1:1"], duration: { min: 3, max: 15 }, modes: ["text", "image", "reference"] }),
  model("pixverse", "video", "kling-o3-standard", "Kling O3 Standard", { qualities: ["720p"], ratios: ["16:9", "9:16", "1:1"], duration: { min: 3, max: 15 }, modes: ["text", "image", "reference"] }),
  model("pixverse", "video", "kling-3.0-pro", "Kling 3.0 Pro", { qualities: ["720p"], ratios: ["16:9", "9:16", "1:1"], duration: { min: 3, max: 15 }, modes: ["text", "image"] }),
  model("pixverse", "video", "kling-3.0-standard", "Kling 3.0 Standard", { qualities: ["720p"], ratios: ["16:9", "9:16", "1:1"], duration: { min: 3, max: 15 }, modes: ["text", "image"] }),
  model("pixverse", "video", "veo-3.1-standard", "Veo 3.1 Standard", { qualities: ["720p", "1080p", "2160p"], ratios: ["16:9", "9:16"], duration: { values: [4, 6, 8] }, modes: ["text", "image"] }),
  model("pixverse", "video", "veo-3.1-fast", "Veo 3.1 Fast", { qualities: ["720p", "1080p", "2160p"], ratios: ["16:9", "9:16"], duration: { values: [4, 6, 8] }, modes: ["text", "image"] }),
  model("pixverse", "video", "veo-3.1-lite", "Veo 3.1 Lite", { qualities: ["720p", "1080p"], ratios: ["16:9", "9:16"], duration: { values: [4, 6, 8] }, modes: ["text", "image"] }),
  model("pixverse", "video", "sora-2-pro", "Sora 2 Pro", { qualities: ["720p", "1080p"], ratios: ["16:9", "9:16"], duration: { values: [4, 8, 12] }, modes: ["text", "image"] }),
  model("pixverse", "video", "sora-2", "Sora 2", { qualities: ["720p"], ratios: ["16:9", "9:16"], duration: { values: [4, 8, 12] }, modes: ["text", "image"] }),

  model("higgsfield", "video", "seedance_2_0", "Seedance 2.0 · CLI", { qualities: ["480p", "720p", "1080p", "4k"], ratios: ["auto", ...VIDEO_RATIOS], duration: { min: 4, max: 15 }, maxReferences: 12, modes: ["text", "image", "reference"], execution: "cli", billing: "credits", cliModel: "seedance_2_0", benefit: "Higgsfield CLI · 按账户规则消耗积分" }),
  model("higgsfield", "video", "seedance_2_5", "Seedance 2.5 · CLI", { qualities: ["480p", "720p"], ratios: ["auto", ...VIDEO_RATIOS], duration: { min: 4, max: 30 }, maxReferences: 12, modes: ["text", "image", "reference"], execution: "cli", billing: "credits", cliModel: "seedance_2_5", benefit: "Higgsfield CLI · 按账户规则消耗积分" }),
  model("higgsfield", "video", "gemini_omni", "Gemini Omni · CLI", { qualities: ["720p"], ratios: ["16:9", "9:16"], duration: { min: 3, max: 10 }, maxReferences: 7, modes: ["text", "image", "reference"], execution: "cli", billing: "credits", cliModel: "gemini_omni", benefit: "Higgsfield CLI · 按账户规则消耗积分" }),
  model("higgsfield", "video", "grok_video_v15", "Grok Video 1.5 · CLI", { qualities: ["480p", "720p", "1080p"], ratios: VIDEO_RATIOS, duration: { min: 2, max: 15 }, maxReferences: 7, modes: ["text", "image", "reference"], execution: "cli", billing: "credits", cliModel: "grok_video_v15", omitAspectRatio: true, benefit: "Higgsfield CLI · 按账户规则消耗积分；参考图模式最高 720p" }),
];

export function getModel(key, kind) {
  const model = MODEL_CATALOG.find((item) => item.key === key && (!kind || item.kind === kind));
  if (!model) throw new Error("模型不存在或类型不匹配：" + key);
  return model;
}

export function normalizeVideoModel(value) {
  if (MODEL_CATALOG.some((item) => item.kind === "video" && item.key === value)) return value;
  const text = String(value || "").toLowerCase();
  if (text.includes("minimax") || text.includes("h3")) return "pixverse:minimax-h3";
  if (text.includes("seedance 2.5") || text.includes("seedance2.5") || text.includes("即梦")) return "dreamina:seedance2.5";
  return "dreamina:seedance2.5";
}
