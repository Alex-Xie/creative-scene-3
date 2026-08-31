import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function numeric(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function fps(value) {
  const [numerator, denominator] = String(value || "0/1").split("/").map(Number);
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return null;
  return Number((numerator / denominator).toFixed(3));
}

function volumeValue(stderr, label) {
  const match = String(stderr || "").match(new RegExp(label + ":\\s*(-?inf|[-\\d.]+) dB", "i"));
  if (!match || /inf/i.test(match[1])) return null;
  return numeric(match[1]);
}

export function classifyAudio({ present, meanVolumeDb, maxVolumeDb }) {
  if (!present) return "missing";
  if (maxVolumeDb === null || maxVolumeDb <= -60) return "silent";
  if (meanVolumeDb !== null && meanVolumeDb <= -45) return "quiet";
  return "ok";
}

export async function probeMedia(filePath) {
  const { stdout } = await execFileAsync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration,size,bit_rate:stream=index,codec_name,codec_type,width,height,avg_frame_rate,sample_rate,channels",
      "-of",
      "json",
      filePath,
    ],
    { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 },
  );
  const data = JSON.parse(stdout || "{}");
  const video = data.streams?.find((stream) => stream.codec_type === "video") || null;
  const audio = data.streams?.find((stream) => stream.codec_type === "audio") || null;
  let meanVolumeDb = null;
  let maxVolumeDb = null;
  if (audio) {
    try {
      const volume = await execFileAsync(
        "ffmpeg",
        ["-i", filePath, "-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"],
        { timeout: 2 * 60_000, maxBuffer: 8 * 1024 * 1024 },
      );
      meanVolumeDb = volumeValue(volume.stderr, "mean_volume");
      maxVolumeDb = volumeValue(volume.stderr, "max_volume");
    } catch (error) {
      meanVolumeDb = volumeValue(error.stderr, "mean_volume");
      maxVolumeDb = volumeValue(error.stderr, "max_volume");
    }
  }
  const audioStatus = classifyAudio({ present: Boolean(audio), meanVolumeDb, maxVolumeDb });
  const warnings = [];
  if (!video) warnings.push("未检测到视频轨");
  if (!audio) warnings.push("未检测到音轨，粗剪时将补静音轨");
  if (audioStatus === "silent") warnings.push("音轨接近静音，请确认是否符合创作意图");
  if (audioStatus === "quiet") warnings.push("整体响度偏低，建议在剪辑阶段复核");
  return {
    checkedAt: new Date().toISOString(),
    duration: numeric(data.format?.duration),
    size: numeric(data.format?.size),
    bitRate: numeric(data.format?.bit_rate),
    video: video ? {
      present: true,
      codec: video.codec_name || null,
      width: numeric(video.width),
      height: numeric(video.height),
      fps: fps(video.avg_frame_rate),
    } : { present: false, codec: null, width: null, height: null, fps: null },
    audio: audio ? {
      present: true,
      codec: audio.codec_name || null,
      sampleRate: numeric(audio.sample_rate),
      channels: numeric(audio.channels),
      meanVolumeDb,
      maxVolumeDb,
      status: audioStatus,
    } : {
      present: false,
      codec: null,
      sampleRate: null,
      channels: null,
      meanVolumeDb: null,
      maxVolumeDb: null,
      status: audioStatus,
    },
    status: video ? (warnings.length ? "warning" : "pass") : "failed",
    warnings,
  };
}

export async function extractFrame(inputPath, outputPath, timestamp) {
  await execFileAsync(
    "ffmpeg",
    ["-y", "-i", inputPath, "-ss", String(Math.max(0, timestamp)), "-frames:v", "1", "-c:v", "png", outputPath],
    { timeout: 2 * 60_000, maxBuffer: 8 * 1024 * 1024 },
  );
}
