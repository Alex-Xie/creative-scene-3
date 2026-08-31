# 创意现场 3.0

本地优先的 AI 影像素材生产工作台：用空间画布组织素材、镜头、生成任务、候选结果和审片判断，并提供分镜表、项目记忆、模型能力路由与可恢复的本地任务记录。

## 特性

- React Flow 无限画布：拖拽、缩放、平移、多选、Mini Map 与自动布局
- 画布 / 分镜表双工作区，支持固定参考、主版本、候选结果与状态筛选
- 本地项目正本、SQLite 关系数据、媒体元数据与 SHA-256 校验
- Dreamina、PixVerse、Higgsfield 适配器；提交前保留参数、权限与费用确认
- Agent 上下文、差异提案、连续性检查、快照与回滚
- 浏览器伴侣仅通过本地随机令牌通信，不读取浏览器 Cookie、密码或账户令牌

## 快速开始

```bash
npm install
npm run dev:local
```

- Web：`http://localhost:3100/`
- Local Core：`http://127.0.0.1:4319/`

运行 CLI 或平台适配器前，请在本机单独完成对应平台的登录。任何 API key、Cookie、钥匙串内容、项目媒体与运行日志都应保存在仓库外；`.env*`、`projects/`、`data/` 和本地工具目录已加入忽略规则。

## 可选配置

复制 `.env.example` 为 `.env.local` 后按需填写。默认不会启用第三方 LLM；DeepSeek 仅在显式设置 `DEEPSEEK_API_KEY` 时可用。Skill 目录和创作资料库路径也只能通过环境变量传入。

## 验证

```bash
npm run build
npm run lint
node --test tests/*.test.mjs
npm run perf:budget
```

自动测试使用本地模拟数据，不会提交付费平台任务。

## 许可

MIT，详见 [LICENSE](./LICENSE)。第三方平台、模型、浏览器扩展权限与素材版权仍由使用者自行负责。
