# Creative OS · Higgsfield Unlimited Bridge

这个 Chrome 浏览器伴侣只处理 Creative OS 创建的 Higgsfield 网页 Unlimited 任务：上传本地参考图、填写 Prompt、选择 Nano Banana Pro / 2K / 比例、确认 Unlimited 开启、提交，并把新结果 URL 回传给本地核心自动入库。

安装：Chrome 打开 `chrome://extensions`，开启“开发者模式”，点击“加载已解压的扩展程序”，选择本文件夹。

安全边界：

- 仅在 `https://higgsfield.ai/ai/image*` 运行。
- 仅连接 `http://127.0.0.1:4319/api/browser-handoffs/*`。
- 任务凭证随每次本地核心启动随机生成，不读取浏览器 Cookie、密码或账户令牌。
- Creative OS 在每次实际提交前仍会显示确认框。
