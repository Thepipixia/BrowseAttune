# Pi Browser Agent

直接运行在 Chrome 侧边栏中的 Pi Agent。它使用 `@earendil-works/pi-agent-core` 管理 Agent 状态与流式事件，使用 `@earendil-works/pi-ai` 直连模型 API，不依赖 Pi CLI 或自建后端。

## 开发与热更新

```bash
nvm use
npm install
npm run dev
```

项目使用 WXT 管理扩展入口、Manifest 与开发服务器。`npm run dev` 会启动 Chrome 开发实例并加载扩展；修改 React、样式或扩展入口后，WXT 会自动热更新或重新加载扩展。

项目要求 Node.js `>=22.19.0`。

## 生产构建

```bash
npm run typecheck
npm run build
```

生产扩展输出到 `.output/chrome-mv3`。如需在已有 Chrome 中手动安装，打开 `chrome://extensions`，开启开发者模式，点击“加载已解压的扩展程序”，选择 `.output/chrome-mv3`。点击工具栏中的扩展图标即可打开侧边栏。

首次发送消息前，在“模型与认证”中选择 Pi 支持的模型供应商、模型并填写对应 API Key。当前浏览器版开放 OpenAI、Anthropic、Google Gemini、DeepSeek、Groq、xAI、Mistral 和 OpenRouter。配置与对话只保存在 `chrome.storage.local`。

内置供应商可以填写可选的网关覆盖地址；“自定义网关”支持 OpenAI Chat Completions Compatible 与 Anthropic Messages Compatible 协议。保存时扩展只申请目标网关域名的访问权限。

Pi 可以通过 `read_current_page` 工具按需读取当前活动标签页。工具优先返回用户选中的文本；没有选区时读取页面主要正文，并限制返回长度以控制上下文占用。为保证 Side Panel 切换标签页后仍可工作，扩展会申请读取所有 HTTP/HTTPS 网站的权限；Chrome 内部页面、扩展商店等受保护页面仍无法读取。

Pi 还可以通过 `browser_snapshot` 获取带编号的可交互元素，再使用 `browser_action` 执行点击、输入、下拉选择、勾选、聚焦、悬停、按键与滚动。元素编号只在当前快照内有效；每次动作后必须重新观察页面，以避免动态页面重渲染导致误操作。

## 当前边界

- 浏览器原生 MVP 不提供文件系统、Shell 与 Pi CLI 的 Node 工具。
- 前端直连会让密钥存在用户本机的扩展存储中，仅适合用户自带 Key 的个人场景。
- 增加模型服务商时，需要同步更新 `wxt.config.ts` 的 `host_permissions`。

## Skills Runtime

浏览器版已实现与 Pi/Agent Skills 兼容的渐进加载能力：

- Skill 包持久化在 IndexedDB，不读取用户本地 Skill 目录。
- Agent 启动时只注入 `name`、`description` 与 `skill://` 虚拟位置。
- 模型通过 `activate_skill` 加载完整 `SKILL.md`，再通过 `read_skill_resource` 按需读取文本资源。
- 用户可以使用 `/skill:name 参数` 显式调用 Skill。
- 对话会固定已激活 Skill 的版本，并在下一轮恢复；撤销后不再恢复。

当前内置 `fill-opportunity` Skill：在
`https://beta-ljai.jd.com/oppoCreate/check` 页面响应“一键回填商机”等请求，校验页面和按钮后仅单击一次“AI一键填”。
内置 `SKILL.md` 随扩展打包，首次运行 Pi 时幂等写入浏览器 IndexedDB，不读取 Codex 或用户本地 Skill 目录。

当前没有后端同步逻辑。未来同步层校验服务端响应后，调用
`browserSkillRepository.putSkillPackage()` 写入版本化 Skill 包即可。
