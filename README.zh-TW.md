# TC Presenter

[English](README.md) · [日本語](README.ja.md) · [简体中文](README.zh.md) · **繁體中文**

TC Presenter 會根據你提供的資料，使用本機或遠端大型語言模型（LLM）產生投影片，並透過語音合成自動講解。它屬於 tik-choco 應用程式系列，可與在同一來源下執行的 `tc-news` 等應用程式共用設定並交換資料。

應用程式包含五個分頁。

- **資料（Sources）** — 貼上文字、Markdown 或網址及內文，也可以接收 `tc-news` 分享的文章，作為產生投影片的資料。
- **編輯（Editor）** — 根據選定的資料擬定大綱，產生、評估並改進投影片。你可以手動編輯投影片、項目符號清單、講者備忘稿和版面配置。 在編輯器中選擇「建立空白簡報」，即可從一張空白投影片開始。投影片和講者備忘稿會在編輯時儲存在本機，無須設定模型即可播放簡報。
- **簡報（Present）** — 自動朗讀每張投影片的講者備忘稿並換頁。預設使用瀏覽器語音合成，語音無法使用時會依預估時長換頁。
- **聊天（Chat）** — 不使用投影片，而是依序傳送訊息、圖片和影片來進行簡報（見下文）。
- **設定（Settings）** — 管理共用的 HTTP 連線和房間連線、各項任務的模型和推理強度、各房間的共用設定、語音合成和介面語言。

## 安裝與執行

```bash
npm install
npm run dev      # starts Vite on http://localhost:5173 (or next free port)
npm run build    # tsc -b, then the app (dist) and the CLI (dist-cli)
npm run typecheck # tsc -b --noEmit only
npm test         # node tests in scripts/test-*.mjs
```

mistlib 及其 JavaScript 封裝透過 npm 安裝。如需在本機開發引擎，請參閱[環境變數範例](.env.example)中的 `MISTLIB_LOCAL`。

設定 LLM 之前也可以開啟資料、編輯和簡報分頁。若要產生投影片，請先在設定中新增模型供應商。

## 聊天式簡報

**聊天**分頁以時間軸代替投影片。你可以事先準備 Markdown 訊息（標題、表格、程式碼、`$公式$`）、圖片和影片，也可以在簡報時現場撰寫；每次傳送都會加到下方。簡報者的姓名和頭像可分別顯示或隱藏。全螢幕時按 →、空白鍵、Enter 或 Page Down 傳送下一則，按 ← 或 Page Up 將最後一則收回到待傳送內容的開頭。

- **編輯**：將 Markdown 稿件貼到輸入欄，開啟「每句一則」時會依句或依行拆成訊息；標題、清單項目、表格、程式碼、公式和引用各自成為一則。點選訊息即可編輯，拖曳可調整順序，圖片和影片可拖放到所需位置。拖曳訊息右下角可調整其外框大小。刪除後可立即復原。
- **簡報**：「開始簡報」會開啟觀眾視窗，並將應用程式切換為可查看下一則內容的簡報者檢視，逐則顯示訊息。上述按鍵在兩個視窗中都有效。
- **AI 代理（MCP）**：在設定中將本站與自己的 mistl 配對後，AI 代理可以建立聊天式或投影片簡報，新增、編輯或刪除觀眾尚未看到的內容（`list`、`get`、`create`、`add`、`add_media`、`edit`、`delete`），並逐項展示（`status`、`next`、`back`）。應用程式需保持開啟，包括推進在內的每次變更都會請你核准。
- **觀眾**：「建立連結」後，觀眾可在自己的裝置上透過 mistlib（P2P）觀看。畫面會自動跟隨新內容，往上回看時停止，點選「跳到最新」即可恢復。只會分享已傳送的內容和設為顯示的個人資訊；內容使用連結片段中的金鑰加密，更新帶有簡報者簽章。任何擁有連結的人都可以檢視，但簡報者的應用程式或已收到內容的觀眾需要在線上。「觀眾視窗」無需網路，在同一瀏覽器的另一個視窗中顯示簡報。
- **結束後**：可繼續在應用程式內、透過同一連結或在觀眾的瀏覽器中閱讀，也可用「儲存為 HTML」匯出為獨立檔案。
- **儲存**：簡報儲存在 IndexedDB 中。在設定中啟用 MistVault 後，可加密備份到自己的 mistl 節點並在裝置間同步。每個檔案最大約 32 MB。投影片以相同方式儲存、同步和分享：在編輯器或「簡報」分頁中建立連結，觀眾的畫面會跟隨播放器，且看不到演講者備忘稿。以此版本同步一次後，舊版應用程式將無法讀取保管庫，請在所有裝置上更新應用程式。

## 命令列（CLI）

命令列可處理與應用程式相同的簡報，無論是聊天式還是投影片：無需開啟視窗即可建立、編輯、簡報、分享和同步。需要 Node.js 22.16 或更新版本。

```bash
npm ci && npm run build:cli && npm link   # 新增 tc-presenter 命令

tc-presenter create "簡報標題" script.md
tc-presenter create "簡報標題" slides.md --slides   # 投影片；<!-- 註解 --> 是演講者備忘稿
tc-presenter get <talk>
tc-presenter add <talk> more.md --before 2
tc-presenter add-media <talk> photo.png --caption "說明"
tc-presenter present <talk>
```

使用 `edit`、`move`、`delete`、`set` 和 `delete-talk` 進行修改，執行 `tc-presenter --help` 可查看所有命令。訊息和投影片以編號或 ID 指定。講稿依與應用程式相同的規則拆分為訊息；投影片以 `#`、`##` 標題和 `---` 分頁，也可以用 `get --json` 輸出的 JSON 編輯。`-` 表示讀取標準輸入，`--json` 輸出與 MCP 工具欄位相同的 JSON。與 TC Streaming 相同，`--json`、`--dir` 和 `--help` 也可以寫在命令之前（`tc-presenter --json list`）。

CLI 的簡報儲存在使用者資料目錄中（Linux 為 `~/.local/share/tc-presenter`），可用 `--dir` 或 `TC_PRESENTER_DIR` 變更。`export` 產生的檔案包含簡報及其圖片和影片，未加密。如果匯入處已有同一份簡報，則會合併兩者，每則訊息或每張投影片保留較新的編輯。

- **簡報**：`preview` 提供包含所有內容並跟隨編輯更新的頁面。`present` 的頁面只顯示已展示的內容，可在終端機用方向鍵前進和後退。也可用 `next`、`back`、`end`、`resume`、`restart` 逐步操作，`present` 執行時同樣有效。
- **自動簡報**：`present --auto` 在頁面開啟時開始（加上 `--now` 則立即開始），依各項內容所需的時間逐一展示，然後結束簡報並退出。`--speak` 會在頁面中朗讀訊息和演講者備忘稿，語音由下文「AI」中的 API 產生（`--voice`、`--speech-model`）。在一般瀏覽器中，需先點選一次頁面才會有聲音。
- **檔案**：`export` 依副檔名匯出供 `import` 使用的 JSON、HTML（聊天式）、PDF，以及 PPTX、PNG 或無聲 MP4（投影片）。`--sent` 會排除尚未展示的內容。
- **分享**：`share` 輸出可在應用程式中開啟的觀眾連結，並持續分享直到按下 Ctrl+C；`present --share` 可同時簡報和分享。`receive` 顯示他人分享的簡報，或以上述格式儲存。
- **MistVault**：將 CLI 的簡報與應用程式同步。用 `vault import -` 讀入應用程式設定中的代碼（若從 CLI 開始，則使用 `vault enable` 和 `vault code`），然後執行 `vault sync` 或 `vault sync --watch`。你的 mistl 節點需要在線上。
- **AI**：`generate "標題" source.md` 產生聊天式簡報，加上 `--slides` 則產生投影片；`evaluate` 為投影片評分（`--judge`、`--vision`）。預設使用 mistl 的 API（`mistl ai serve start`），也可用 `--ai-url` 或 `TC_PRESENTER_AI_URL` 指定相容 OpenAI 的 API，並設定 `TC_PRESENTER_AI_MODEL` 和 `TC_PRESENTER_AI_KEY`。與 TC Streaming 相同，CLI 透過 `mistl ai status` 查詢 mistl 的 API 位址（`ai.api_listen`），查不到時使用 `127.0.0.1:6478`；可用 `TC_PRESENTER_MISTL` 指定其他 `mistl`。`--ai-room <房間>` 透過該 API 使用 mistl AI 房間中的模型（例如 `present --speak --speech-model tts-auto --ai-room <房間>`）；該房間須已在 mistl 中登記為使用方（consume）（`mistl ai external apply` 或其儀表板）。朗讀的聲音暫時失敗時（無法連線、429、502、503 或 504），與 TC Streaming 相同，會在 1 秒後重試一次，仍然失敗的句子以及 45 秒內未取得聲音的句子將不帶聲音顯示；若第一個要講的項目失敗，`present` 會在開始前結束，以便在觀眾到來前發現聲音無法使用。資料、投影片和朗讀的文字會傳送到該 API。
- **AI 代理（MCP）**：在 MCP 用戶端中註冊命令 `tc-presenter mcp`，即可對 CLI 的簡報使用與應用程式相同的工具。與應用程式不同，CLI 不會在變更前要求核准，是否核准由用戶端決定。預設的 `--access write` 除 `list`、`get`、`status`、`wait` 外，還可用 `create`、`add`、`add_media`、`next`、`back`，但不能用 `edit` 和 `delete`。只允許讀取時加上 `--access read`（只有 `list`、`get`、`status`、`wait`）；允許所有工具時加上 `--access all`。以前預設是 `all`，如需讓用戶端編輯或刪除，請加上 `--access all`。`present` 執行期間，代理可以新增訊息和圖片、前進或後退，用 `status` 讀取目前狀態，用 `wait` 等待最後展示的內容朗讀完成。
- **其他程式**：`present` 的伺服器只在本機提供：帶聲音的頁面，以及 `/subtitles`（在透明頁面上顯示正在朗讀的句子）、`/state`（僅含已展示內容的目前狀態 JSON）、`/feed`（Server-Sent Events：`state`、帶文字、聲音和 `lineId` 的 `line`、`line-end`、朗讀完成的 `done`、`ended`）。任何錄製或疊加工具都可以使用，TC Streaming 只是其中之一。這些內容以及傳給 TC Streaming 的內容遵循 [Stage Link v1](https://github.com/tik-choco-lab/protocol/blob/main/docs/data-contracts/docs/stage-link-v1.md)（`tc-stage-link/1`）。
- **TC Streaming**：簡報頁面可作為帶有畫面和聲音的輸入來源。`--subtitles` 會把朗讀的每句話作為字幕傳給 TC Streaming，`--avatar` 則由虛擬形象代替頁面說話。無論虛擬形象自己的朗讀（`tc-streaming avatar set --voice`）是否開啟，它都會播放由 `--speak` 產生的聲音，下一句會等到虛擬形象說完這一句。字幕元件開啟時，虛擬形象的對話框（`tc-streaming avatar set --captions`）不會顯示與字幕行 ID 相同的句子，因此同一句不會出現在兩處；沒有字幕元件時，句子會顯示在對話框中。在句首放一個表情符號，可以指定說這句話時虛擬形象的表情（😊😄😆🥰😁 為 happy，😢😭😞 為 sad，😠😡 為 angry，😲😮😳 為 surprised，😌🙂 為 relaxed，😐 為 neutral，即 Avatar Link v1 的 `emotion`）。該表情符號不會被朗讀（應用程式內朗讀也一樣），也不會顯示在字幕中。以下範例可在沒有螢幕的環境中錄製簡報：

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

`share`、`receive`、`vault sync`、`evaluate --vision`，以及除 JSON 和 HTML 之外的匯出，會在背景執行已安裝的 Chrome、Edge 或 Chromium。可用 `TC_PRESENTER_BROWSER` 指定其他瀏覽器的路徑，或執行 `npx playwright-core install chromium` 安裝。

### Chromium 的沙箱

他人分享的投影片、圖片和影片會在該瀏覽器中顯示，因此不會關閉它的沙箱。在 Linux 上，沙箱使用非特權使用者命名空間。Ubuntu 23.10 及之後只允許具有 AppArmor 設定檔的程式使用它，因此 Playwright 安裝的 Chromium 無法啟動，指令會說明這一點。與 TC Streaming（其 `docs/cli.md` 的「Chromium のサンドボックス」）相同，以下任一方法都能在保留沙箱的情況下使用：

1. 以 root 身分為該 Chromium 加入一次允許 `userns` 的 AppArmor 設定檔。路徑中的版本部分寫成 `*`，因此 Playwright 更新 Chromium 後仍然適用：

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

   同一個 Chromium 只需要一個設定檔：如果已經為 TC Streaming（`tc-streaming-chromium`）或 tc-books（`tc-books-chromium`）在同一路徑加入過，可以略過這一步。

2. 使用附帶設定檔的瀏覽器，例如 Google Chrome 的套件（會自動找到，也可用 `TC_PRESENTER_BROWSER` 指定）。
3. 使用 Chromium 的 setuid 沙箱：將 `chrome_sandbox` 以 root 擁有、權限 4755 放置，並用 `CHROME_DEVEL_SANDBOX` 傳入其路徑。

   ```bash
   sudo install -o root -g root -m 4755 <chromium 資料夾>/chrome_sandbox /usr/local/sbin/chrome-devel-sandbox
   CHROME_DEVEL_SANDBOX=/usr/local/sbin/chrome-devel-sandbox tc-presenter share <talk>
   ```

以上都無法做到時，可用 `TC_PRESENTER_NO_SANDBOX=1` 在沒有沙箱的情況下啟動瀏覽器（啟動時會提示）。請只用於可信任的簡報和對象。

`npm test` 在本機可使用沙箱時帶沙箱檢查 CLI，否則不帶沙箱檢查（並輸出一行說明）。`npm run test:e2e` 透過 P2P 連接建置後的應用程式與 CLI 進行檢查；如有 MISTL（`MISTL_BIN`）和 TC Streaming（`TC_STREAMING_CLI`），也會檢查與它們的協作。通訊只在本機進行。TC Streaming 同樣不會關閉 Chromium 的沙箱，因此在無法使用沙箱的環境中（可用 `tc-streaming doctor` 確認）會略過錄影測試；依上文指定 `CHROME_DEVEL_SANDBOX` 後兩者都能使用。MISTL 的測試需要能只使用測試用中繼的 `mistl`（具有 `network.signaling_relays`，比 0.4.0-beta.1 新），較舊的版本會略過該測試；它還需要以目前使用者身分執行、並能寫入其暫存目錄的 `mistl`（以其他使用者身分執行的包裝腳本不可用），例如從 MISTL 儲存庫建置的版本。

## AI 設定

1. 在設定的「連線（Connections）」中新增 HTTP 端點或房間。
2. 在「任務（Tasks）」中選擇共用預設模型，以及用於大綱規劃、投影片產生、視覺處理和預設任務的模型。每項任務都可以個別設定推理強度。
3. 語音合成可以使用 HTTP 模型、房間模型、房間自動選擇的模型或瀏覽器語音。

共用功能在各個已啟用的房間中獨立運作，並使用已啟用的 HTTP 模型。停用連線後，模型選擇會保留，並在共用預設模型可用時改用該模型。你可以在編輯中個別指定規劃和投影片產生模型，並行產生多張投影片。

## tc-news 整合

兩個應用程式在同一來源（通訊協定、主機和連接埠相同）下執行時，從 `tc-news` 分享的文章會自動顯示在資料分頁中。實驗性的 P2P 文章訂閱目前只會儲存你的訂閱偏好。

## 在 TC Lingo 中練習簡報

在編輯器或簡報者檢視畫面中點選「用英語練習簡報講稿」，TC Lingo 會在新分頁中開啟，並填入標題和演講者備註。講稿只會在點選按鈕時儲存在瀏覽器內，Lingo 開啟後即刪除，不會寫入 URL 或傳送到伺服器。不需要設定 AI 也能檢視講稿。兩個應用程式必須在同一來源下執行。

## 評估與改進

每份產生的簡報都會依 19 項指標評估，涵蓋版面配置多樣性、標題是否重複、是否提出重點等。指標可由規則、LLM 或兩者共同評估，系統會根據實際執行的指標計算 0 到 100 分。低於品質門檻時，系統會嘗試改進簡報並保留得分最高的版本。

你可以在編輯的進階設定中調整品質門檻和改進次數。預設會逐張改進得分較低的投影片，也可以為大型託管模型選擇批次改進。系統會在產生投影片前檢查講稿的結構和重複內容，並依各頁內容選擇版面配置。

## 產生進度、中斷儲存與繼續

講稿完成後，編輯會顯示簡報結構和逐頁產生的進度。講稿、已完成的投影片和每輪改進結果都會分階段儲存。如果產生過程中斷，下次開啟應用程式時可選擇「繼續（Resume）」，接著產生其餘內容。完整的簡報會加入簡報庫。未繼續的進度將在 7 天後過期。

## 專案結構

應用程式由資料收集、投影片產生、編輯、簡報和設定等功能組成。編輯預覽與簡報共用同一套投影片算繪功能。
