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
- **AI 智能体（MCP）**：在设置中将本站与自己的 mistl 配对后，AI 智能体可以创建聊天式或幻灯片演示，添加、编辑或删除观众尚未看到的内容（`list`、`get`、`create`、`add`、`add_media`、`edit`、`delete`），并逐项展示（`status`、`next`、`back`）。应用需保持打开，包括推进在内的每次更改都会请你批准。
- **观众**：“创建链接”后，观众可在自己的设备上通过 mistlib（P2P）观看。画面会自动跟随新内容，向上回看时停止，点击“跳到最新”即可恢复。只会共享已发送的内容和设为显示的个人信息；内容使用链接片段中的密钥加密，更新带有演示者签名。任何拥有链接的人都可以查看，但演示者的应用或已收到内容的观众需要在线。“观众窗口”无需网络，在同一浏览器的另一个窗口中显示演示。
- **结束后**：可继续在应用内、通过同一链接或在观众的浏览器中阅读，也可用“保存为 HTML”导出为独立文件。
- **存储**：演示保存在 IndexedDB 中。在设置中启用 MistVault 后，可加密备份到自己的 mistl 节点并在设备间同步。每个文件最大约 32 MB。幻灯片以同样的方式保存、同步和共享：在编辑器或“演示”标签页中创建链接，观众的画面会跟随播放器，且看不到演讲者备注。用此版本同步一次后，旧版应用将无法读取保管库，请在所有设备上更新应用。

## 命令行（CLI）

命令行可处理与应用相同的演示，无论是聊天式还是幻灯片：无需打开窗口即可创建、编辑、演示、共享和同步。需要 Node.js 22.16 或更高版本。

```bash
npm ci && npm run build:cli && npm link   # 添加 tc-presenter 命令

tc-presenter create "演示标题" script.md
tc-presenter create "演示标题" slides.md --slides   # 幻灯片；<!-- 注释 --> 是演讲者备注
tc-presenter get <talk>
tc-presenter add <talk> more.md --before 2
tc-presenter add-media <talk> photo.png --caption "说明"
tc-presenter present <talk>
```

使用 `edit`、`move`、`delete`、`set` 和 `delete-talk` 进行修改，运行 `tc-presenter --help` 可查看全部命令。消息和幻灯片用编号或 ID 指定。讲稿按与应用相同的规则拆分为消息；幻灯片以 `#`、`##` 标题和 `---` 分页，也可以用 `get --json` 输出的 JSON 编辑。`-` 表示读取标准输入，`--json` 输出与 MCP 工具字段相同的 JSON。与 TC Streaming 相同，`--json`、`--dir` 和 `--help` 也可以写在命令之前（`tc-presenter --json list`）。

CLI 的演示保存在用户数据目录中（Linux 为 `~/.local/share/tc-presenter`），可用 `--dir` 或 `TC_PRESENTER_DIR` 更改。`export` 生成的文件包含演示及其图片和视频，未加密。如果导入处已有同一演示，则会合并两者，每条消息或每张幻灯片保留较新的编辑。

- **演示**：`preview` 提供包含全部内容并跟随编辑更新的页面。`present` 的页面只显示已展示的内容，可在终端用方向键前进和后退。也可用 `next`、`back`、`end`、`resume`、`restart` 逐步操作，`present` 运行时同样有效。
- **自动演示**：`present --auto` 在页面打开时开始（加 `--now` 则立即开始），按各项内容所需的时间依次展示，然后结束演示并退出。`--speak` 会在页面中朗读消息和演讲者备注，语音由下文“AI”中的 API 生成（`--voice`、`--speech-model`）。在普通浏览器中，需先点击一次页面才会有声音。
- **文件**：`export` 按扩展名导出供 `import` 使用的 JSON、HTML（聊天式）、PDF，以及 PPTX、PNG 或无声 MP4（幻灯片）。`--sent` 会排除尚未展示的内容。
- **共享**：`share` 输出可在应用中打开的观众链接，并持续共享直到按下 Ctrl+C；`present --share` 可同时演示和共享。`receive` 显示他人共享的演示，或以上述格式保存。
- **MistVault**：将 CLI 的演示与应用同步。用 `vault import -` 读入应用设置中的代码（若从 CLI 开始，则使用 `vault enable` 和 `vault code`），然后运行 `vault sync` 或 `vault sync --watch`。你的 mistl 节点需要在线。
- **AI**：`generate "标题" source.md` 生成聊天式演示，加 `--slides` 则生成幻灯片；`evaluate` 为幻灯片评分（`--judge`、`--vision`）。默认使用 mistl 的 API（`mistl ai serve start`），也可用 `--ai-url` 或 `TC_PRESENTER_AI_URL` 指定兼容 OpenAI 的 API，并设置 `TC_PRESENTER_AI_MODEL` 和 `TC_PRESENTER_AI_KEY`。与 TC Streaming 相同，CLI 通过 `mistl ai status` 查询 mistl 的 API 地址（`ai.api_listen`），查不到时使用 `127.0.0.1:6478`；可用 `TC_PRESENTER_MISTL` 指定其他 `mistl`。`--ai-room <房间>` 通过该 API 使用 mistl AI 房间中的模型（例如 `present --speak --speech-model tts-auto --ai-room <房间>`）；该房间须已在 mistl 中登记为使用方（consume）（`mistl ai external apply` 或其仪表板）。朗读的声音暂时失败时（无法连接、429、502、503 或 504），与 TC Streaming 相同，会在 1 秒后重试一次，仍然失败的句子以及 45 秒内未取得声音的句子将不带声音显示；若第一个要讲的项目失败，`present` 会在开始前结束，以便在观众到来前发现声音无法使用。素材、幻灯片和朗读的文字会发送到该 API。
- **AI 智能体（MCP）**：在 MCP 客户端中注册命令 `tc-presenter mcp`，即可对 CLI 的演示使用与应用相同的工具。与应用不同，CLI 不会在更改前请求批准，是否批准由客户端决定。默认的 `--access write` 除 `list`、`get`、`status`、`wait` 外，还可用 `create`、`add`、`add_media`、`next`、`back`，但不能用 `edit` 和 `delete`。只允许读取时加上 `--access read`（只有 `list`、`get`、`status`、`wait`）；允许所有工具时加上 `--access all`。以前默认是 `all`，如需让客户端编辑或删除，请加上 `--access all`。`present` 运行期间，智能体可以添加消息和图片、前进或后退，用 `status` 读取当前状态，用 `wait` 等待最后展示的内容朗读完成。
- **其他程序**：`present` 的服务器只在本机提供：带声音的页面，以及 `/subtitles`（在透明页面上显示正在朗读的句子）、`/state`（仅含已展示内容的当前状态 JSON）、`/feed`（Server-Sent Events：`state`、带文本、声音和 `lineId` 的 `line`、`line-end`、朗读完成的 `done`、`ended`）。任何录制或叠加工具都可以使用，TC Streaming 只是其中之一。这些内容以及传给 TC Streaming 的内容遵循 [Stage Link v1](https://github.com/tik-choco-lab/protocol/blob/main/docs/data-contracts/docs/stage-link-v1.md)（`tc-stage-link/1`）。
- **TC Streaming**：演示页面可作为带画面和声音的输入源。`--subtitles` 会把朗读的每句话作为字幕传给 TC Streaming，`--avatar` 则由虚拟形象代替页面说话。无论虚拟形象自己的朗读（`tc-streaming avatar set --voice`）是否开启，它都会播放由 `--speak` 生成的声音，下一句会等到虚拟形象说完这一句。字幕组件打开时，虚拟形象的气泡（`tc-streaming avatar set --captions`）不会显示与字幕行 ID 相同的句子，因此同一句不会出现在两处；没有字幕组件时，句子会显示在气泡中。在句首放一个表情符号，可以指定说这句话时虚拟形象的表情（😊😄😆🥰😁 为 happy，😢😭😞 为 sad，😠😡 为 angry，😲😮😳 为 surprised，😌🙂 为 relaxed，😐 为 neutral，即 Avatar Link v1 的 `emotion`）。该表情符号不会被朗读（应用内朗读也一样），也不会显示在字幕中。以下示例可在没有屏幕的环境中录制演示：

```bash
tc-streaming start
tc-streaming output start record talk.mp4
tc-streaming source add overlay subtitle subtitle --position bottom
tc-presenter present <talk> --auto --speak --subtitles --port 4000 & presenter=$!
tc-streaming source add web talk http://127.0.0.1:4000/
tc-streaming scene place talk --order back
wait $presenter
tc-streaming output stop record
```

`share`、`receive`、`vault sync`、`evaluate --vision`，以及除 JSON 和 HTML 之外的导出，会在后台运行已安装的 Chrome、Edge 或 Chromium。可用 `TC_PRESENTER_BROWSER` 指定其他浏览器的路径，或运行 `npx playwright-core install chromium` 安装。

### Chromium 的沙箱

他人共享的幻灯片、图片和视频会在该浏览器中显示，因此不会关闭它的沙箱。在 Linux 上，沙箱使用非特权用户命名空间。Ubuntu 23.10 及以后只允许带有 AppArmor 配置文件的程序使用它，因此 Playwright 安装的 Chromium 无法启动，命令会说明这一点。与 TC Streaming（其 `docs/cli.md` 的“Chromium のサンドボックス”）相同，以下任一方法都能在保留沙箱的情况下使用：

1. 以 root 身份为该 Chromium 添加一次允许 `userns` 的 AppArmor 配置文件。路径中的版本部分写作 `*`，因此 Playwright 更新 Chromium 后仍然适用：

   ```bash
   sudo tee /etc/apparmor.d/tc-presenter-chromium <<'PROFILE'
   abi <abi/4.0>,
   include <tunables/global>
   profile tc-presenter-chromium @{HOME}/.cache/ms-playwright/chromium-*/chrome-linux*/chrome flags=(unconfined) {
     userns,
   }
   PROFILE
   sudo apparmor_parser -r /etc/apparmor.d/tc-presenter-chromium
   ```

   同一个 Chromium 只需要一个配置文件：如果已经为 TC Streaming（`tc-streaming-chromium`）或 tc-books（`tc-books-chromium`）在同一路径添加过，可以跳过这一步。

2. 使用自带配置文件的浏览器，例如 Google Chrome 的软件包（会自动找到，也可用 `TC_PRESENTER_BROWSER` 指定）。
3. 使用 Chromium 的 setuid 沙箱：把 `chrome_sandbox` 以 root 所有、权限 4755 放置，并用 `CHROME_DEVEL_SANDBOX` 传入其路径。

   ```bash
   sudo install -o root -g root -m 4755 <chromium 文件夹>/chrome_sandbox /usr/local/sbin/chrome-devel-sandbox
   CHROME_DEVEL_SANDBOX=/usr/local/sbin/chrome-devel-sandbox tc-presenter share <talk>
   ```

以上都无法做到时，可用 `TC_PRESENTER_NO_SANDBOX=1` 在没有沙箱的情况下启动浏览器（启动时会提示）。请只用于可信的演示和对方。

`npm test` 在本机可以使用沙箱时带沙箱检查 CLI，否则不带沙箱检查（并输出一行说明）。`npm run test:e2e` 通过 P2P 连接构建后的应用与 CLI 进行检查；如有 MISTL（`MISTL_BIN`）和 TC Streaming（`TC_STREAMING_CLI`），也会检查与它们的协作。通信只在本机进行。TC Streaming 同样不会关闭 Chromium 的沙箱，因此在无法使用沙箱的环境中（可用 `tc-streaming doctor` 确认）会跳过录制测试；按上文指定 `CHROME_DEVEL_SANDBOX` 后两者都能使用。MISTL 的测试需要能只使用测试用中继的 `mistl`（具有 `network.signaling_relays`，比 0.4.0-beta.1 新），较旧的版本会跳过该测试；它还需要以当前用户身份运行、并能写入其临时目录的 `mistl`（以其他用户身份运行的包装脚本不可用），例如从 MISTL 仓库构建的版本。

## AI 设置

1. 在设置的「连接（Connections）」中添加 HTTP 端点或房间。
2. 在「任务（Tasks）」中选择共享默认模型，以及用于大纲规划、幻灯片生成、视觉处理和默认任务的模型。每项任务可以单独设置推理强度。
3. 语音合成可以使用 HTTP 模型、房间模型、房间自动选择的模型或浏览器语音。

共享功能在各个已启用的房间中独立运行，并使用已启用的 HTTP 模型。停用连接后，模型选择会保留，并在共享默认模型可用时回退到该模型。你可以在编辑器中单独指定规划和幻灯片生成模型，并行生成多张幻灯片。

## tc-news 集成

两个应用运行在同一来源（协议、主机和端口相同）时，从 `tc-news` 分享的文章会自动显示在素材标签页中。实验性的 P2P 文章订阅目前只会保存你的订阅偏好。

## 在 TC Lingo 中练习演讲

在编辑器或演讲者视图中点击“用英语练习演示讲稿”，TC Lingo 会在新标签页中打开，并填入标题和演讲者备注。讲稿仅在点击按钮时保存在浏览器内，Lingo 打开后即删除，不会写入 URL 或发送到服务器。无需设置 AI 也能查看讲稿。两个应用必须运行在同一来源。

## 评估与改进

每份生成的演示文稿都会按19项指标评估，涵盖布局多样性、标题是否重复、是否给出要点等。指标可由规则、LLM 或两者共同评估，系统根据实际运行的指标计算0到100分。低于质量阈值时，系统会尝试改进文稿并保留得分最高的版本。

你可以在编辑器的高级设置中调整质量阈值和改进次数。默认逐张改进得分较低的幻灯片，也可为大型托管模型选择批量改进。系统会在生成幻灯片前检查讲稿的结构和重复内容，并按各页内容选择布局。

## 生成进度、断点保存与恢复

讲稿完成后，编辑器会显示文稿结构和逐页生成的进度。讲稿、已完成的幻灯片和每轮改进结果都会分阶段保存。如果生成中断，下次打开应用时可选择「恢复（Resume）」，继续生成剩余内容。完整文稿会加入文稿库。未恢复的进度将在7天后过期。

## 项目结构

应用由素材收集、幻灯片生成、编辑、演示和设置等功能组成。编辑预览与演示共用同一套幻灯片渲染功能。
