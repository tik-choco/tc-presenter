# TC Presenter

**English** · [日本語](README.ja.md) · [简体中文](README.zh.md) · [繁體中文](README.zh-TW.md)

TC Presenter generates and auto-narrates slide decks from your own source material, using a local or remote LLM plus text-to-speech. It's part of the `tik-choco` family of apps (`tc-news`, `tc-chat`, `tc-storage`, ...) and shares configuration and cross-app messaging with them over the same browser origin.

Five tabs:

- **Sources** — collect the material a deck will be generated from: paste text/Markdown/URL+body manually, or receive articles shared from `tc-news`.
- **Editor** — generate a new deck from selected sources (outline → slides → evaluate → refine loop), then hand-edit slides, bullets, speaker notes, and layout. Choose **Create a blank deck** in the Editor to start with one empty slide. Your slides and speaker notes save locally as you edit, and you can present without setting up a model.
- **Present** — auto-play the deck: TTS reads each slide's speaker notes and auto-advances, with browser speech by default and an estimated-duration fallback when speech is unavailable.
- **Chat** — present a timeline of messages, images and videos instead of slides (see below).
- **Settings** — manage shared HTTP and room connections, task model references and reasoning effort, per-room sharing, TTS, and UI language.

## Setup

```bash
npm install
npm run dev      # starts Vite on http://localhost:5173 (or next free port)
npm run build    # tsc -b, then the app (dist) and the CLI (dist-cli)
npm run typecheck # tsc -b --noEmit only
npm test         # node tests in scripts/test-*.mjs
```

The mistlib engine (`@tik-choco/mistlib`) and JS wrapper (`@tik-choco/mistlib-web`) come from npm. For local engine development, see `MISTLIB_LOCAL` in `.env.example`.

The app works with no LLM configured: Sources/Editor/Present all render, and the Editor shows a setup prompt beside the generation controls until deck planning and slide generation have models.

## Chat-style presentations

The **Chat** tab presents a timeline instead of slides. Prepare Markdown messages (headings, tables, highlighted code, `$math$`), images and videos in advance, or write them while presenting; each one is appended below the last when you send it. The presenter's name and profile image can be shown or hidden separately. In full screen, →, Space, Enter or Page Down sends the next prepared item, and ← or Page Up takes the last one back to the front of the queue.

- **Editing** — paste a Markdown script into the message field; while "One message per sentence" is on, it becomes one message per sentence or line, and headings, list items, tables, code, formulas and quotes stay whole. Click a message to edit it, drag to reorder, and drop images or videos where you want them. Drag the bottom-right corner of a message to resize its frame. Deletions can be undone right afterwards.
- **Presenting** — "Start presenting" opens the audience window and turns the app into a presenter view with the next item, so you can reveal messages one by one. The keys above work in both windows.
- **AI agents (MCP)** — pair this site with your own mistl in Settings, and an AI agent can create presentations and add, edit or delete messages that have not been sent (`list`, `get`, `create`, `add`, `add_media`, `edit`, `delete`). The app must be open and asks you to approve every change. Agents cannot send anything to the audience.
- **Audience** — "Create link" lets people follow on their own devices over mistlib (P2P). The view follows new items until the reader scrolls back, and "Jump to latest" resumes following. Only sent items and visible profile details are shared. They are encrypted with a key in the link's fragment, and updates are signed by the presenter. Anyone with the link can read the talk, as long as the presenter's app or another viewer who has it is online. "Audience window" mirrors the talk in a second window of the same browser, without the network.
- **Afterwards** — an ended talk stays readable in the app, through the same link, in each viewer's browser, and as a self-contained file via "Save as HTML".
- **Storage** — talks are kept in IndexedDB. Turn on MistVault in Settings to keep an encrypted backup on your own mistl node and sync talks between devices. Files can be up to about 32 MB each. Slide decks are not part of the vault.

## Command line

Chat-style presentations and slide decks can also be made from a terminal, and chat-style ones presented and shared from there. Node.js 22.16 or later is required.

```bash
npm ci && npm run build:cli && npm link   # adds the tc-presenter command

tc-presenter create "My talk" script.md
tc-presenter list
tc-presenter get <talk>
tc-presenter add <talk> more.md --before <message>
tc-presenter add-media <talk> photo.png --caption "Caption"
tc-presenter export <talk> talk.json
tc-presenter import talk.json
```

`edit`, `move`, `delete`, `set` and `delete-talk` change what is there; `tc-presenter --help` lists everything. Scripts are split into messages as in the app, `-` reads standard input, and `--json` prints the same fields as the MCP tools.

The CLI keeps its own library in the user's data directory (`~/.local/share/tc-presenter` on Linux); choose another with `--dir` or `TC_PRESENTER_DIR`. An exported file contains the presentation with its images and videos, unencrypted. Importing it where the presentation already exists merges both, and the newer edit of each message wins.

- **Presenting** — `preview` shows every message in a browser on this machine and follows your edits. `present` shows only what was sent, and the arrow keys in the terminal send and take back. `next`, `back`, `end` and `resume` do the same one step at a time; `html` and `pdf` save the result.
- **Sharing** — `share` prints an audience link for the app and serves it until Ctrl+C; `present --share` does both. `receive` saves a shared presentation as a web page.
- **MistVault** — connects the CLI's presentations to the app. Run `vault import -` with the code from the app's settings (or `vault enable` and `vault code` to start here), then `vault sync`, or `vault sync --watch`. Your mistl node has to be online.
- **Slide decks** — `deck create "Title" slides.md` makes slides from Markdown: `#` and `##` headings and `---` start a slide, and `<!-- comments -->` are speaker notes. `deck export` writes PDF, PPTX, PNG, silent MP4, or JSON for `deck import`. Decks stay in the CLI: neither the vault nor the app can load them. `preview`, `present` and `share` are for chat-style presentations.
- **AI** — `generate "Title" source.md` writes a chat-style presentation, `deck generate source.md` a deck, and `deck evaluate` scores one (`--judge`, `--vision`). They use mistl's API (`mistl ai serve start`) or any OpenAI-compatible one in `TC_PRESENTER_AI_URL`, with `TC_PRESENTER_AI_MODEL` and `TC_PRESENTER_AI_KEY`. Your sources and slides are sent there.
- **AI agents (MCP)** — register the command `tc-presenter mcp` in an MCP client to offer the same tools as the app, for the CLI's chat-style presentations. Unlike the app, the CLI does not ask before changes; that is up to the client.
- **TC Streaming** — `present <talk> --subtitles --avatar` passes sent messages to a TC Streaming state server on this machine, as text without voice.

`pdf`, `share`, `receive`, `vault sync`, `deck evaluate --vision` and the PDF, PPTX, PNG and video exports run an installed Chrome, Edge or Chromium in the background. Set `TC_PRESENTER_BROWSER` to the path of another one, or install one with `npx playwright-core install chromium`.

## AI settings

The mistai 0.9 settings panel has Connections, Tasks and Sharing tabs. Add an HTTP endpoint or a room under Connections, then select the shared default and this app's planning, slide generation, vision and default-task models under Tasks. Each task keeps its own reasoning effort; requests never send temperature. TTS may use a selected HTTP model, a room model, room auto, or browser speech.

Connections live in the shared `tc-shared-llm-config-v1` record. Legacy presets, defaultPresetId and network fields are preserved unchanged for other apps. On load, mistai imports the default model and legacy room; this app migrates its task and shared-preset IDs once into `tc-presenter:ai-settings-v2`. Disabling connections preserves refs and falls back only to a usable shared default.

Sharing runs independently in each enabled room, using only enabled HTTP models and raw model IDs. Consumers use one shared physical node and independent room sessions, including the OpenAI tunnel for vision and reasoning effort. The room chips control providing; there is no global network switch.

Editor keeps planning and slide-generation model overrides and parallel slide workers. Saved task defaults live in Settings. Layout variety stays deterministic when workers run concurrently.

## tc-news integration (shared bus)

TC Presenter subscribes to the `note-article` topic on the family's shared same-origin bus (`src/lib/sharedBus.ts`, contract v1). When `tc-news` shares an article to that channel, it's converted into a `SourceMaterial` (`src/features/sources/newsArticleAdapter.ts`) and appears in the Sources tab automatically — no manual copy/paste needed. This only works when both apps run on the same origin (e.g. both under `https://tik-choco.github.io/...` or both on the same local dev host).

An experimental, currently-inert opt-in also exists for subscribing to `tc-news`'s global P2P article feed over mistlib once that wire lands in this app (`src/features/sources/globalArticlesOptIn.ts`) — enabling it today just persists the preference.

## Evaluation: 19 metrics + refine loop

Every generated deck is scored by `src/lib/evaluator` against 19 weighted metrics (weights sum to 100), split into three classes:

- **Rule-based** (`rules.ts`, deterministic, always run): character-count overflow, empty/untitled slides, visual ratio, color-palette consistency, contrast/legibility, page-number continuity, structure coverage, title uniqueness, layout variety.
- **LLM-only** (`llmJudge.ts`, one batched call, opt-out via "Use LLM judge"): single-message-per-slide, narrative flow, title specificity, jargon annotation, speaker-notes quality, visual/text redundancy.
- **Hybrid** (rule + LLM both contribute): bullet parallelism, quantitative-data quality, citation presence, takeaway presence.

Four of these (`structure_coverage`, `title_uniqueness`, `takeaway_presence`, `layout_variety`) were added from analyzing a real sample deck (`2025-12-23-三層構造.pdf`) and target the weaknesses it exposed:

- **structure_coverage** — the sample had zero section dividers, no agenda, and no summary slide; this checks for at least one `section_break` per major topic shift plus an early agenda and a closing summary.
- **title_uniqueness** — the sample repeated the same slide title 3× unlabeled; this flags any two content slides sharing an identical title.
- **takeaway_presence** — the sample's diagram/data slides stated an explicit "so what" conclusion only ~30–35% of the time; this checks that ≥60% of them carry one.
- **layout_variety** — the sample ran 3+ consecutive slides with the same layout/block kind; this penalizes that monotony.

`DeckScore.total` is the weight-normalized average over whichever metrics actually ran, so a rule-only pass (LLM judge off or unavailable) still yields a meaningful 0–100 score instead of being capped low.

`generateDeck` (`src/features/generate/generateDeck.ts`) runs outline → slides → evaluate, and if the score is below `qualityThreshold` (default in `types.ts`'s `DEFAULT_QUALITY_THRESHOLD`) it regenerates with the low-scoring metrics' reasons + `METRIC_IMPROVEMENT_HINTS` fed back into the prompt, up to `maxRefineIterations` (default `DEFAULT_MAX_REFINE_ITERATIONS`) times, keeping the best-scoring attempt seen. Both knobs are adjustable in Editor's "Advanced" section per generation.

By default the refine pass only regenerates the worst-scoring slides one at a time (`refineStrategy: 'per_slide'`), which suits local LLMs better than one large whole-deck JSON call; the old whole-deck refine is still available as "batch refine" for large hosted models. See the Local LLM section below for this plus the compact prompt profile.

The narration script itself is also checked before any slide generates from it (`src/features/generate/scriptCheck.ts`): a rule-based pass validates the script against `buildScriptMessages`' contract — exactly one intro/conclusion, narration written as spoken sentences (not an outline), heading/takeaway lengths, duplicate headings, chapter-grouping consistency — and if issues are found, one bounded LLM repair call rewrites the script, kept only when the re-check shows strictly fewer issues. This runs before the script's checkpoint commit, so a resumed run always resumes from the checked script. On by default; Editor's "Advanced" section has a toggle (`GenerateOptions.scriptCheck`).

Per-segment slide layouts are planned content-aware (`src/features/generate/layoutPlan.ts`): each body segment's heading/narration/takeaway is keyword-matched (Japanese + English) against the block-kind vocabulary (flow for procedures, comparison for trade-offs, boxGroup for structures, …) so the layout hint actually fits the content, with least-recently-used rotation as the no-signal fallback, a no-3-consecutive-repeats guard, and deliberate structure reuse for progressive-disclosure continuations. This replaces the earlier content-blind fixed rotation.

## Progressive generation, checkpoints, and resume

Generation streams its progress instead of appearing only at the end. As soon as the narration script is written, the Editor tab shows a live skeleton of the whole deck (cover, agenda, chapter dividers, one pending row per segment) that fills in slide by slide, and the queue toast shows a per-slide "3/12" counter.

Every unit of progress — the script, each segment's finished slide, each refine iteration's deck snapshot — is also **checkpointed atomically** (`src/lib/generateCheckpoint.ts`): the unit is written first and a small manifest record is updated second, so the manifest write is the commit point and a crash can never leave an observable half-state. If a generation is interrupted (tab closed, cancel, failure), the queue toast offers **Resume** the next time the app runs: the committed script and slides are reused verbatim and only the missing segments regenerate. Finished decks are promoted to the deck library in a single save, so the library never contains a half-generated deck; unresumed checkpoints expire after 7 days. Checkpoints live in mistlib's OPFS-backed KV when available (the origin-wide ~5MB `localStorage` quota is shared by every `tc-*` app) with a quota-safe `localStorage` fallback.

Editor exposes planning and slide-generation model overrides and parallel slide workers. Saved task defaults live in Settings. Layout variety stays deterministic when workers run concurrently.

## Project layout

```
cli/                      command line interface, shares features/chat's model
src/
  app.tsx                 tab shell + top-level sources/deck state
  features/sources/       source collection (manual + tc-news bus)
  features/generate/      generateDeck pipeline (pure service)
  features/editor/        deck/slide editor, wraps generate + evaluator
  features/present/       auto-narrated slide player
  features/chat/          chat-style talks, audience sharing, HTML export
  features/settings/      LLM/TTS/network/theme/locale settings
  lib/                    evaluator, llm/tts clients, shared-bus/llm-config
                           (vendored, shared across tik-choco apps), kv storage
  components/slides/      slide renderer used by both editor preview and present
  i18n/                   en (default/fallback) + ja catalogs
```
