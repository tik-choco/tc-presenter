# TC Presenter

[English](README.md) · **日本語** · [简体中文](README.zh.md) · [繁體中文](README.zh-TW.md)

TC Presenter は、手元の資料をもとに、ローカルまたはリモートの LLM でスライドを生成し、音声合成で自動ナレーションを行うアプリです。同じオリジンで動作する `tc-news` などの tik-choco アプリと設定を共有し、アプリ間でデータをやり取りできます。

タブは5つあります。

- **ソース（Sources）** — テキスト、Markdown、または URL と本文を貼り付けたり、`tc-news` から共有された記事を受け取ったりして、スライドの元資料を集めます。
- **エディター（Editor）** — 選択した資料から構成案を作成し、スライドを生成・評価・改善します。スライド、箇条書き、発表者ノート、レイアウトを手動で編集できます。 エディターで「空のデッキを作成」を選ぶと、空のスライド1枚から始められます。スライドと発表者ノートは編集中にローカルに保存され、モデルを設定せずに発表できます。
- **プレゼンテーション（Present）** — 発表者ノートを読み上げながらスライドを自動で進めます。既定ではブラウザーの音声合成を使い、読み上げが利用できない場合は推定時間に従って進みます。
- **チャット（Chat）** — スライドの代わりに、メッセージ、画像、動画を順に送って発表します（後述）。
- **設定（Settings）** — 共有 HTTP 接続とルーム接続、タスクごとのモデルと推論の強度、ルームごとの共有、読み上げ、表示言語を設定します。

## セットアップ

```bash
npm install
npm run dev      # starts Vite on http://localhost:5173 (or next free port)
npm run build    # tsc -b, then the app (dist) and the CLI (dist-cli)
npm run typecheck # tsc -b --noEmit only
npm test         # node tests in scripts/test-*.mjs
```

mistlib とその JavaScript ラッパーは npm からインストールされます。エンジンをローカルで開発する場合は、[環境変数の設定例](.env.example)の `MISTLIB_LOCAL` を参照してください。

LLM を設定する前でも、ソース、エディター、プレゼンテーションの各タブを開けます。スライドを生成するには、設定でプロバイダーを追加してください。

## チャット形式の発表

**チャット**タブでは、スライドの代わりにタイムラインで発表します。Markdown のメッセージ（見出し、表、コード、`$数式$`）、画像、動画を事前に準備することも、発表中に書くこともでき、送信するたびに下へ追加されます。発表者の名前とプロフィール画像は、別々に表示・非表示を切り替えられます。全画面では、→、Space、Enter、Page Down で次の内容を送信し、←、Page Up で最後の内容を準備した内容の先頭に戻します。

- **編集**：Markdown の原稿を入力欄に貼ると、「一文ずつ分ける」がオンの間は一文または一行ごとのメッセージに分かれます。見出し、箇条書きの項目、表、コード、数式、引用は、それぞれ一つのメッセージになります。メッセージはクリックで編集、ドラッグで並べ替えができ、画像や動画は入れたい位置にドロップできます。枠の右下の角をドラッグすると、枠のサイズをメッセージごとに変えられます。削除は直後に元へ戻せます。
- **発表**：「発表を開始」を押すと聴衆用ウィンドウが開き、アプリは次の内容が見える発表者ツールに切り替わります。メッセージは一つずつ追加でき、上記のキーはどちらのウィンドウでも使えます。
- **AI エージェント（MCP）**：設定でこのサイトを自分の mistl とペアリングすると、AI エージェントがチャット形式やスライド形式の発表を作成し、聴衆にまだ見せていない内容を追加・編集・削除し（`list`、`get`、`create`、`add`、`add_media`、`edit`、`delete`）、1 つずつ見せられます（`status`、`next`、`back`）。アプリを開いておく必要があり、進行を含む変更のたびに承認を求めます。
- **聴衆**：「リンクを作成」で、聴衆が自分の端末から mistlib（P2P）経由で閲覧できます。新しい内容に自動で追従し、さかのぼると追従が止まり、「最新へ移動」で再開します。共有されるのは、送信済みの内容と表示中のプロフィールだけです。内容はリンクのフラグメントに含まれる鍵で暗号化され、更新には発表者の署名が付きます。リンクを知っている人は誰でも閲覧できますが、発表者のアプリか、受信済みの閲覧者がオンラインである必要があります。「聴衆用ウィンドウ」は、通信せずに同じブラウザーの別ウィンドウへ発表を映します。
- **終了後**：アプリ内、同じリンク、閲覧した人のブラウザーで引き続き読めます。「HTML で保存」で、単体で開けるファイルにもできます。
- **保存**：発表は IndexedDB に保存されます。設定で MistVault を有効にすると、自分の mistl ノードに暗号化してバックアップし、端末間で同期できます。ファイルは 1 件あたり約 32 MB までです。スライドのデッキも同じように保存、同期、共有されます。リンクはエディターか「発表」タブで作成でき、聴衆の画面はプレイヤーに追従します。発表者ノートは聴衆に送られません。この版で一度同期すると、古い版のアプリは保管庫を読めなくなるため、すべての端末でアプリを更新してください。

## コマンドライン（CLI）

CLI は、アプリと同じ発表をチャット形式でもスライド形式でも扱えます。画面を開かずに、作成、編集、発表、共有、同期ができます。Node.js 22.16 以降が必要です。

```bash
npm ci && npm run build:cli && npm link   # tc-presenter コマンドを追加

tc-presenter create "発表のタイトル" script.md
tc-presenter create "発表のタイトル" slides.md --slides   # スライド。<!-- コメント --> は発表者ノート
tc-presenter get <talk>
tc-presenter add <talk> more.md --before 2
tc-presenter add-media <talk> photo.png --caption "説明"
tc-presenter present <talk>
```

変更には `edit`、`move`、`delete`、`set`、`delete-talk` を使います。すべてのコマンドは `tc-presenter --help` で確認できます。メッセージとスライドは、番号か ID で指定します。原稿はアプリと同じ規則でメッセージに分割されます。スライドは `#` と `##` の見出し、`---` で区切られ、`get --json` が出力する JSON でも編集できます。`-` を指定すると標準入力から読み込み、`--json` を付けると MCP ツールと同じ項目名の JSON を出力します。TC Streaming と同じく、`--json`、`--dir`、`--help` はコマンドの前にも書けます（`tc-presenter --json list`）。

CLI の発表は、ユーザーのデータ用ディレクトリ（Linux では `~/.local/share/tc-presenter`）に保存されます。場所は `--dir` または `TC_PRESENTER_DIR` で変更できます。`export` したファイルには、発表と画像・動画が暗号化されずに含まれます。同じ発表がある場所で `import` すると両方を統合し、メッセージやスライドごとに新しい編集を残します。

- **発表**：`preview` は、すべての内容が見えて編集に追従するページを開きます。`present` は見せた内容だけのページを開き、ターミナルの矢印キーで進めたり戻したりできます。`next`、`back`、`end`、`resume`、`restart` で一つずつ操作することもでき、`present` の実行中にも使えます。
- **自動での発表**：`present --auto` は、ページが開かれたとき（`--now` ならすぐ）に始まり、それぞれに必要な時間だけ表示し、発表を終了してコマンドも終わります。`--speak` を付けると、メッセージと発表者ノートをページで読み上げます。音声は下の「AI」の API で作ります（`--voice`、`--speech-model`）。通常のブラウザーでは、ページを一度クリックするまで音が出ません。
- **ファイル**：`export` は、拡張子に応じて `import` 用の JSON、HTML（チャット形式）、PDF、PPTX・PNG・音声なしの MP4（スライド形式）を書き出します。`--sent` を付けると、まだ見せていない内容を除きます。
- **共有**：`share` はアプリで開ける聴衆用リンクを表示し、Ctrl+C を押すまで共有します。`present --share` なら発表と同時に共有できます。`receive` は、共有された発表を表示するか、上記の形式で保存します。
- **MistVault**：CLI の発表をアプリと同期します。アプリの設定にあるコードを `vault import -` で読み込み（CLI から始める場合は `vault enable` と `vault code`）、`vault sync` または `vault sync --watch` を実行します。自分の mistl ノードがオンラインである必要があります。
- **AI**：`generate "タイトル" source.md` はチャット形式の発表を、`--slides` を付けるとスライドを作ります。`evaluate` はスライドを採点します（`--judge`、`--vision`）。接続先は mistl の API（`mistl ai serve start`）か、`--ai-url` または `TC_PRESENTER_AI_URL` に指定した OpenAI 互換の API で、`TC_PRESENTER_AI_MODEL` と `TC_PRESENTER_AI_KEY` も使えます。mistl の API の場所（`ai.api_listen`）は、TC Streaming と同じく `mistl ai status` で調べ、分からなければ `127.0.0.1:6478` を使います。別の `mistl` は `TC_PRESENTER_MISTL` で指定します。`--ai-room <ルーム>` を付けると、その API を通して mistl の AI ルームのモデルを使います（例：`present --speak --speech-model tts-auto --ai-room <ルーム>`）。ルームは、mistl が使う側（consume）として登録したものに限ります（`mistl ai external apply` かダッシュボード）。読み上げの音声が一時的に失敗したとき（接続できない、429・502・503・504）は、TC Streaming と同じく 1 秒後に 1 回だけやり直し、それでも失敗した文と、45 秒以内に音声が届かなかった文は音声なしで表示します。ただし最初に話す項目で失敗したときは、見る人が来る前に分かるよう、`present` を始めずに終わります。資料、スライド、読み上げる文章は、その接続先に送られます。
- **AI エージェント（MCP）**：MCP クライアントに `tc-presenter mcp` コマンドを登録すると、CLI の発表に対して、アプリと同じツールを使えます。アプリと違い、CLI は変更前に承認を求めません。承認の有無はクライアントの設定によります。既定の `--access write` では、`list`、`get`、`status`、`wait` に加えて `create`、`add`、`add_media`、`next`、`back` を使えますが、`edit` と `delete` は使えません。読み取りだけにするには `--access read`（`list`、`get`、`status`、`wait` だけ）を付けます。すべてのツールを使うには `--access all` を付けます。以前は `all` が既定だったので、クライアントに編集や削除をさせる場合は `--access all` を加えてください。`present` の実行中は、エージェントがメッセージや画像を追加し、進めたり戻したりでき、`status` で現在の状態を、`wait` で最後に見せたものの読み上げ完了を知ることができます。
- **ほかのプログラム**：`present` のサーバーはこの端末の中だけで、音声付きのページのほかに、`/subtitles`（読み上げ中の文を透明な背景に表示）、`/state`（見せたものだけを含む現在の状態の JSON）、`/feed`（Server-Sent Events。`state`、文と音声と `lineId` を含む `line`、`line-end`、読み上げ完了の `done`、`ended`）を提供します。録画やオーバーレイのどのツールからも使え、TC Streaming はその 1 つです。これらと TC Streaming へ渡す内容は [Stage Link v1](https://github.com/tik-choco-lab/protocol/blob/main/docs/data-contracts/docs/stage-link-v1.md)（`tc-stage-link/1`）に従います。
- **TC Streaming**：発表のページを、映像と音声を持つ入力として取り込めます。`--subtitles` は読み上げる文を字幕として渡し、`--avatar` はページの代わりにアバターに話させます。`--speak` で作った音声は、アバターの読み上げ（`tc-streaming avatar set --voice`）のオン・オフにかかわらずアバターが鳴らし、次の文はアバターが話し終えるまで待ちます。字幕の部品を開いている間、アバターの吹き出し（`tc-streaming avatar set --captions`）は字幕と同じ行 ID の文を出さないため、同じ文が 2 か所に出ることはありません。字幕の部品がなければ吹き出しに出ます。文の先頭に絵文字を 1 つ置くと、その文の間のアバターの表情を指定できます（😊😄😆🥰😁 は happy、😢😭😞 は sad、😠😡 は angry、😲😮😳 は surprised、😌🙂 は relaxed、😐 は neutral。Avatar Link v1 の `emotion`）。この絵文字は読み上げず、字幕にも出しません。アプリでの読み上げでも読みません。次の例は、画面のない環境で発表を録画します。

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

`share`、`receive`、`vault sync`、`evaluate --vision` と、JSON・HTML 以外の書き出しは、インストール済みの Chrome、Edge、Chromium を裏で動かします。別のブラウザーは `TC_PRESENTER_BROWSER` にパスを指定します。ない場合は `npx playwright-core install chromium` でインストールできます。

### Chromium のサンドボックス

ほかの人が共有したスライド、画像、動画はこのブラウザーで表示するため、サンドボックスは外しません。Linux ではサンドボックスに非特権ユーザー名前空間を使います。Ubuntu 23.10 以降は AppArmor のプロファイルがあるプログラムにだけそれを許すため、Playwright が入れた Chromium は起動できず、コマンドがその旨を表示します。TC Streaming（その `docs/cli.md` の「Chromium のサンドボックス」）と同じく、次のどれかでサンドボックスを保ったまま使えます。

1. その Chromium に `userns` を許す AppArmor プロファイルを、root で一度だけ足す。場所の版の部分を `*` にしているので、Playwright が Chromium を更新しても使えます。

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

   同じ Chromium にはプロファイルが一つあれば足ります。TC Streaming（`tc-streaming-chromium`）や tc-books（`tc-books-chromium`）で同じ場所に足してあれば、この手順は要りません。

2. Google Chrome のパッケージなど、プロファイルが入るブラウザーを使う（自動で見つかります。`TC_PRESENTER_BROWSER` でも指定できます）。
3. Chromium の setuid サンドボックスを使う。`chrome_sandbox` を root 所有・モード 4755 で置き、その場所を `CHROME_DEVEL_SANDBOX` で渡します。

   ```bash
   sudo install -o root -g root -m 4755 <chromium のフォルダー>/chrome_sandbox /usr/local/sbin/chrome-devel-sandbox
   CHROME_DEVEL_SANDBOX=/usr/local/sbin/chrome-devel-sandbox tc-presenter share <talk>
   ```

どれもできないときは `TC_PRESENTER_NO_SANDBOX=1` でサンドボックスなしで起動できます（起動時にその旨を表示します）。信頼できる発表と相手にだけ使ってください。

`npm test` は、この端末でサンドボックスを使えれば使って CLI を確かめ、使えなければ外して確かめます（その旨を 1 行表示します）。`npm run test:e2e` は、ビルドしたアプリと CLI を P2P でつないで確かめます。MISTL（`MISTL_BIN`）と TC Streaming（`TC_STREAMING_CLI`）があれば、それらとの連携も確かめます。通信はこの端末の中だけで行います。TC Streaming も Chromium のサンドボックスを外さないため、サンドボックスを使えない環境（`tc-streaming doctor` で分かります）では録画のテストを飛ばします。上の `CHROME_DEVEL_SANDBOX` を指定すれば両方で使えます。MISTL のテストには、テスト用の中継だけを使える（`network.signaling_relays` がある、0.4.0-beta.1 より新しい）`mistl` が要り、古いものでは飛ばします。また、このユーザーとして動き、その一時ディレクトリに書き込める `mistl` が必要です（別のユーザーとして動かすラッパーは使えません）。MISTL のリポジトリでビルドしたものなどを指定します。

## AI 設定

1. 設定の「接続（Connections）」で HTTP エンドポイントまたはルームを追加します。
2. 「タスク（Tasks）」で共有の既定モデルと、構成案の作成、スライド生成、画像認識、既定タスクに使うモデルを選びます。推論の強度はタスクごとに設定できます。
3. 読み上げには、HTTP モデル、ルームのモデル、ルームの自動選択、ブラウザーの音声合成を利用できます。

共有は有効にしたルームごとに動作し、有効な HTTP モデルを利用します。接続を無効にしてもモデルの選択は保持され、利用可能な共有の既定モデルがあれば切り替わります。エディターでは構成案とスライド生成のモデルを個別に上書きでき、複数のスライドを並行して生成できます。

## tc-news 連携

同じオリジン（スキーム、ホスト、ポートが同じ）で両方のアプリを開くと、`tc-news` から共有した記事がソースタブに自動で表示されます。実験的な P2P 記事フィードの購読設定は、現在は設定値の保存までに対応しています。

## TC Lingo での発表練習

編集画面と発表者用画面の「発表原稿を英語で練習する」を押すと、TC Lingo が新しいタブで開き、題名と発表者ノートが入力された状態になります。原稿はボタンを押したときだけブラウザー内に保存され、Lingo が開くと削除されます。URL やサーバーには送られず、AI を設定していなくても内容を確認できます。両方のアプリを同じオリジンで開く必要があります。

## 評価と改善

生成したスライド一式は、ルール、LLM、または両方を使う19項目で評価されます。レイアウトの多様性、見出しの重複、要点の有無などを確認し、実行できた項目から0～100点のスコアを算出します。スコアが基準を下回ると改善を試み、最も高得点の結果を採用します。

エディターの詳細設定で、評価の基準値と改善の試行回数を調整できます。既定では低評価のスライドを1枚ずつ修正します。大規模なホスト型モデルでは、一括での修正も選べます。スライド生成前には読み上げ原稿の構成や重複を確認し、各スライドの内容に合わせてレイアウトを選びます。

## 生成の進捗、途中保存、再開

読み上げ原稿が完成すると、エディターに全体の構成と生成の進み具合が表示されます。原稿、完成したスライド、改善結果は段階ごとに保存されます。中断後は、次回起動時に「再開（Resume）」を選ぶと、保存済みの内容を引き継いで残りを生成できます。完成したスライド一式はライブラリーに追加されます。再開されなかった途中データは7日で期限切れになります。

## プロジェクト構成

アプリは、資料の収集、スライド生成、編集、プレゼンテーション、設定の各機能で構成されています。編集プレビューとプレゼンテーションは同じスライド描画機能を使います。
