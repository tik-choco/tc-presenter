# TC Presenter

[English](README.md) · [日本語](README.ja.md) · **简体中文** · [繁體中文](README.zh-TW.md)

TC Presenter 根据你提供的素材，使用本地或远程大语言模型（LLM）生成幻灯片，并通过语音合成自动讲解。它属于 tik-choco 应用系列，可与运行在同一来源下的 `tc-news` 等应用共享配置和交换数据。

应用包含五个标签页。

- **素材（Sources）** — 粘贴文本、Markdown 或网址及正文，也可以接收 `tc-news` 分享的文章，作为生成幻灯片的素材。
- **编辑器（Editor）** — 根据选定素材拟定大纲，生成、评估并改进幻灯片。你可以手动编辑幻灯片、项目符号列表、演讲者备注和布局。 在编辑器中选择「创建空白演示文稿」，即可从一张空白幻灯片开始。幻灯片和演讲者备注会在编辑时保存在本地，无需配置模型即可演示。
- **演示（Present）** — 自动朗读每张幻灯片的演讲者备注并翻页。默认使用浏览器语音合成，语音不可用时按预估时长翻页。
- **聊天（Chat）** — 不使用幻灯片，而是依次发送消息、图片和视频进行演示（见下文）。
- **设置（Settings）** — 管理共享 HTTP 连接和房间连接、各任务的模型和推理强度、各房间的共享设置、语音合成和界面语言。

## 安装与运行

```bash
npm install
npm run dev      # starts Vite on http://localhost:5173 (or next free port)
npm run build    # tsc -b, then the app (dist) and the CLI (dist-cli)
npm run typecheck # tsc -b --noEmit only
npm test         # node tests in scripts/test-*.mjs
```

mistlib 及其 JavaScript 封装通过 npm 安装。如需在本地开发引擎，请参阅[环境变量示例](.env.example)中的 `MISTLIB_LOCAL`。

配置 LLM 前也可以打开素材、编辑器和演示标签页。要生成幻灯片，请先在设置中添加模型提供方。

## 聊天式演示

**聊天**标签页以时间线代替幻灯片。你可以提前准备 Markdown 消息（标题、表格、代码、`$公式$`）、图片和视频，也可以在演示时现场编写；每次发送都会追加到下方。演示者的姓名和头像可分别显示或隐藏。全屏时按 →、空格、Enter 或 Page Down 发送下一条，按 ← 或 Page Up 将最后一条撤回到待发送内容的开头。

- **编辑**：将 Markdown 稿件粘贴到输入框，开启“每句一条”时会按句或按行拆成消息；标题、列表项、表格、代码、公式和引用各自成为一条。点击消息即可编辑，拖动可调整顺序，图片和视频可拖放到所需位置。拖动消息右下角可调整其边框大小。删除后可立即撤销。
- **演示**：“开始演示”会打开观众窗口，并将应用切换为可查看下一条内容的演示者视图，逐条显示消息。上述按键在两个窗口中都有效。
- **AI 智能体（MCP）**：在设置中将本站与自己的 mistl 配对后，AI 智能体可以创建演示，并添加、编辑或删除尚未发送的消息（`list`、`get`、`create`、`add`、`add_media`、`edit`、`delete`）。应用需保持打开，每次更改都会请你批准。智能体不能向观众发送内容。
- **观众**：“创建链接”后，观众可在自己的设备上通过 mistlib（P2P）观看。画面会自动跟随新内容，向上回看时停止，点击“跳到最新”即可恢复。只会共享已发送的内容和设为显示的个人信息；内容使用链接片段中的密钥加密，更新带有演示者签名。任何拥有链接的人都可以查看，但演示者的应用或已收到内容的观众需要在线。“观众窗口”无需网络，在同一浏览器的另一个窗口中显示演示。
- **结束后**：可继续在应用内、通过同一链接或在观众的浏览器中阅读，也可用“保存为 HTML”导出为独立文件。
- **存储**：演示保存在 IndexedDB 中。在设置中启用 MistVault 后，可加密备份到自己的 mistl 节点并在设备间同步。每个文件最大约 32 MB。幻灯片不在保管库范围内。

## 命令行（CLI）

也可以在终端中制作聊天式演示和幻灯片文稿；聊天式演示还可以在终端中播放和共享。需要 Node.js 22.16 或更高版本。

```bash
npm ci && npm run build:cli && npm link   # 添加 tc-presenter 命令

tc-presenter create "演示标题" script.md
tc-presenter list
tc-presenter get <talk>
tc-presenter add <talk> more.md --before <message>
tc-presenter add-media <talk> photo.png --caption "说明"
tc-presenter export <talk> talk.json
tc-presenter import talk.json
```

使用 `edit`、`move`、`delete`、`set` 和 `delete-talk` 进行修改，运行 `tc-presenter --help` 可查看全部命令。讲稿按与应用相同的规则拆分为消息。`-` 表示读取标准输入，`--json` 输出与 MCP 工具字段相同的 JSON。

CLI 的演示保存在用户数据目录中（Linux 为 `~/.local/share/tc-presenter`），可用 `--dir` 或 `TC_PRESENTER_DIR` 更改。`export` 生成的文件包含演示及其图片和视频，未加密。如果导入处已有同一演示，则会合并两者，每条消息保留较新的编辑。

- **演示**：`preview` 在本机浏览器中显示全部消息，并跟随编辑更新。`present` 只显示已发送的内容，可在终端用方向键发送和撤回。也可用 `next`、`back`、`end`、`resume` 逐步操作，并用 `html` 和 `pdf` 保存结果。
- **共享**：`share` 输出可在应用中打开的观众链接，并持续共享直到按下 Ctrl+C；`present --share` 可同时演示和共享。`receive` 将他人共享的演示保存为网页。
- **MistVault**：将 CLI 的演示与应用同步。用 `vault import -` 读入应用设置中的代码（若从 CLI 开始，则使用 `vault enable` 和 `vault code`），然后运行 `vault sync` 或 `vault sync --watch`。你的 mistl 节点需要在线。
- **幻灯片**：`deck create "标题" slides.md` 用 Markdown 制作幻灯片：`#`、`##` 标题和 `---` 开始新的一页，`<!-- 注释 -->` 成为演讲者备注。`deck export` 可导出 PDF、PPTX、PNG、无声 MP4，或供 `deck import` 使用的 JSON。文稿只保存在 CLI 中，保管库和应用都无法读取。`preview`、`present` 和 `share` 仅用于聊天式演示。
- **AI**：`generate "标题" source.md` 生成聊天式演示，`deck generate source.md` 生成幻灯片文稿，`deck evaluate` 为文稿评分（`--judge`、`--vision`）。默认使用 mistl 的 API（`mistl ai serve start`），也可用 `TC_PRESENTER_AI_URL` 指定兼容 OpenAI 的 API，并设置 `TC_PRESENTER_AI_MODEL` 和 `TC_PRESENTER_AI_KEY`。素材和幻灯片内容会发送到该 API。
- **AI 智能体（MCP）**：在 MCP 客户端中注册命令 `tc-presenter mcp`，即可对 CLI 的聊天式演示使用与应用相同的工具。与应用不同，CLI 不会在更改前请求批准，是否批准由客户端决定。
- **TC Streaming**：`present <talk> --subtitles --avatar` 将已发送的消息传给本机运行的 TC Streaming 状态服务器，只传文字，不含语音。

`pdf`、`share`、`receive`、`vault sync`、`deck evaluate --vision`，以及 PDF、PPTX、PNG 和视频导出会在后台运行已安装的 Chrome、Edge 或 Chromium。可用 `TC_PRESENTER_BROWSER` 指定其他浏览器的路径，或运行 `npx playwright-core install chromium` 安装。

## AI 设置

1. 在设置的「连接（Connections）」中添加 HTTP 端点或房间。
2. 在「任务（Tasks）」中选择共享默认模型，以及用于大纲规划、幻灯片生成、视觉处理和默认任务的模型。每项任务可以单独设置推理强度。
3. 语音合成可以使用 HTTP 模型、房间模型、房间自动选择的模型或浏览器语音。

共享功能在各个已启用的房间中独立运行，并使用已启用的 HTTP 模型。停用连接后，模型选择会保留，并在共享默认模型可用时回退到该模型。你可以在编辑器中单独指定规划和幻灯片生成模型，并行生成多张幻灯片。

## tc-news 集成

两个应用运行在同一来源（协议、主机和端口相同）时，从 `tc-news` 分享的文章会自动显示在素材标签页中。实验性的 P2P 文章订阅目前只会保存你的订阅偏好。

## 评估与改进

每份生成的演示文稿都会按19项指标评估，涵盖布局多样性、标题是否重复、是否给出要点等。指标可由规则、LLM 或两者共同评估，系统根据实际运行的指标计算0到100分。低于质量阈值时，系统会尝试改进文稿并保留得分最高的版本。

你可以在编辑器的高级设置中调整质量阈值和改进次数。默认逐张改进得分较低的幻灯片，也可为大型托管模型选择批量改进。系统会在生成幻灯片前检查讲稿的结构和重复内容，并按各页内容选择布局。

## 生成进度、断点保存与恢复

讲稿完成后，编辑器会显示文稿结构和逐页生成的进度。讲稿、已完成的幻灯片和每轮改进结果都会分阶段保存。如果生成中断，下次打开应用时可选择「恢复（Resume）」，继续生成剩余内容。完整文稿会加入文稿库。未恢复的进度将在7天后过期。

## 项目结构

应用由素材收集、幻灯片生成、编辑、演示和设置等功能组成。编辑预览与演示共用同一套幻灯片渲染功能。
