/**
 * 视频平台连接层契约。
 *
 * 网页 V0 只使用 Demo Adapter 验证状态流。接入真实平台时，每个平台
 * 分别实现此接口，UI 不直接依赖任何一家平台的字段。
 */
export type GenerationRequest = {
  projectId: string;
  shotId: string;
  prompt: string;
  duration: number;
  aspectRatio: string;
  referenceAssets: string[];
};

export type GenerationTask = {
  adapter: string;
  taskId: string;
  status: "queued" | "generating" | "completed" | "failed" | "cancelled";
  progress?: number;
  outputUrl?: string;
  error?: string;
};

export interface VideoModelAdapter {
  id: string;
  label: string;
  submit(request: GenerationRequest): Promise<GenerationTask>;
  query(taskId: string): Promise<GenerationTask>;
  cancel(taskId: string): Promise<GenerationTask>;
}

export class AdapterNotConfiguredError extends Error {
  constructor(adapter: string) {
    super(`${adapter} 尚未配置。请先完成本地凭证和连接测试。`);
    this.name = "AdapterNotConfiguredError";
  }
}
