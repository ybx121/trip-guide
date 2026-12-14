# Trip Guide — Design Proposal

> A personal, multi-trip travel guide web app: clean tabbed pages, rich formatting with switchable fonts, images, Apple Pencil handwriting, planned budget + on-device expense ledger (with optional AA split), PDF export, fully offline on iPad/iPhone — structured so Codex can safely edit content without ever touching your ink or expenses.

**Status:** Draft v3 · 2026-12-11
**Scope of this document:** architecture, UI/display and content **templates**. Actual itinerary content is written later by you (and Codex) into the templates.

### Changelog
| Version | Changes |
|---|---|
| v3 | 宋体 = **思源宋体 only** (STSong dropped) · Jeju = **5 days** · Local transport = **bus + taxi** (bus transit rows, "给司机看" taxi card) · **Optional AA split** in ledger (who paid, participants, balances, settle-up) · Log in KRW (or CNY), everything converted to **CNY** · A4 confirmed · Sample content replaced by **content templates** (§5) and scaffolding commands |
| v2 | 13" iPad → 800 px paper · Jeju first · budget + ledger · font switcher · baseline ink published · PDF export · per-block SVG ink |
| v1 | Initial proposal |

### Decisions confirmed

| Topic | Decision |
|---|---|
| Trips | One app; home = trip picker; each trip has its own top tab bar |
| Language | Chinese UI + content; local-language place names (한국어 / 日本語 / Español / English) |
| Stack | Vite + vanilla TypeScript + Markdown content |
| Devices | **13" iPad** + Apple Pencil primary; iPhone for quick lookup and logging expenses |
| First trip | **济州岛**, 5 days, getting around by **bus + taxi** |
| Offline | Fully offline, including images and fonts |
| Fonts | 系统黑体 · **思源宋体** · **霞鹜文楷**; switchable anytime |
| Ink sync | Local on device; export/import `ink.json`; committed ink published on the site (public OK) |
| Expenses | Planned budget (repo, Codex-editable) + actual ledger (device); **AA split optional, toggleable**; log in local currency, convert to **CNY** |
| PDF | Full trip or single/selected sections, **A4** |
| Hosting | Public GitHub Pages; sensitive data never in plain text |

---

## 1. Review of the Initial Idea

Option 1 is the right foundation. Refinements that make it survive real use:

| # | Issue in the original idea | Why it matters | Refinement |
|---|---|---|---|
| 1 | **Ink in absolute page coordinates** | Codex adds a paragraph → everything below shifts; rotation/iPhone reflow breaks it too. | **Block-anchored ink** on a **fixed-width paper** (§6.3). |
| 2 | **One big `<canvas>` per page** | iOS caps canvas memory (~16.7 MP); long pages silently go blank. | **Vector SVG per block** — no bitmap limit, crisp in PDF, survives page breaks. |
| 3 | **`localStorage`** | ~5 MB, synchronous. | **IndexedDB** + `navigator.storage.persist()` + export nudges. |
| 4 | **Safari vs Home-Screen PWA** | On iOS the home-screen app has **separate storage** from Safari. | Write ink/expenses only in the installed PWA; banner in Safari tabs. |
| 5 | **Palm rejection / scrolling** | `touch-action: none` kills finger scroll; `pan-y` cancels Pencil strokes. | `Touch.touchType === 'stylus'` → block default **only for the Pencil** (§6.2). |
| 6 | **Stable IDs** | Anchoring needs IDs Codex won't rename. | Explicit `{#id}`, auto-assign lint, `AGENTS.md` rule. |
| 7 | **Protecting `annotations/`** | A folder name doesn't stop an agent. | `AGENTS.md` + CI guard (`ink:` commit prefix). |
| 8 | **Offline images & fonts** | Photos 3–5 MB; CJK fonts 10–20 MB. | WebP pipeline; build-time font subsetting; per-trip offline pack. |
| 9 | **Maps** | Iframes fail offline; Google Maps has very limited directions in Korea. | Deep links to native apps; Korea trips default to **Naver Map**. |
| 10 | **Sensitive info** | Booking codes, passport numbers. | Keep out of repo / Phase 4 encrypted blocks; ledger never published. |
| 11 | **Existing folders** | Root has `日本/ 济州岛/ 韩国/ 西班牙/ 英国/`; non-ASCII paths are awkward. | Move to `content/<slug>/`; Chinese names become display names. |

---

## 2. Goals & Non-Goals

**Goals**
- Instant section switching via a top tab bar (行前准备 | D1 … D5 | 附录 | 账本).
- Rich formatting: switchable fonts, sizes, colors, highlights, cards, images, checklists.
- Pencil handwriting that stays aligned across edits, rotation, font switches and reloads.
- Consistent **templates** so every trip/day looks the same and Codex can fill them predictably.
- Planned budget + fast on-device expense logging; optional AA split.
- PDF export: full trip or any section(s), optionally with handwriting.
- Fully offline once installed; no backend; zero running cost.

**Non-goals (for now)**
Real-time sync; in-app WYSIWYG editing; offline vector maps; automatic live exchange rates (manual rate, optional refresh when online); uneven/weighted splits (only equal split among chosen participants).

---

## 3. Architecture Overview

```mermaid
flowchart LR
  subgraph Repo["Git repository (Codex edits here)"]
    TPL["templates/ (trip, sections, budget)"]
    C["content/&lt;trip&gt;/ sections/*.md, trip.yaml, budget.yaml, images"]
    T["theme/*.css + font config"]
    A["annotations/&lt;trip&gt;/ ink.json, ledger.json (Codex: never)"]
  end
  subgraph Build["Vite build + CI"]
    MD["md plugin → HTML + block IDs"]
    IMG["images → WebP"]
    FNT["font subsetting → woff2"]
    CHK["npm run check"]
    PDF["Playwright → standard PDFs"]
  end
  subgraph Device["iPad / iPhone PWA"]
    UI["App shell: router, tabs, pages"]
    INK["Ink layer (SVG per block)"]
    LED["Ledger + AA split"]
    PRN["Print view → PDF"]
    DB[("IndexedDB: ink, ledger, checklist, settings")]
    SW["Service worker"]
  end
  TPL -->|"npm run new"| C
  C --> MD --> UI
  T --> FNT --> UI
  C --> IMG --> SW
  A -->|"ink.json = public baseline"| INK
  INK <--> DB
  LED <--> DB
  UI --> PRN
  INK --> PRN
  MD --> PDF
  DB -->|"export (Share sheet)"| A
```

| Layer | Location | Who edits | Published? |
|---|---|---|---|
| **Templates** | `templates/` | Codex (on request) | No (scaffolding only) |
| **Content** (itinerary, planned budget) | `content/` | You / Codex | Yes |
| **Theme** | `theme/` | Codex (on request) | Yes |
| **Ink** | Device → `annotations/<trip>/ink.json` | Only you, via app export | Yes (baseline) |
| **Ledger** (actual expenses, members) | Device → `annotations/<trip>/ledger.json` (optional backup) | Only you, in app | **No** |
| App code | `src/`, `scripts/` | Codex (feature work) | — |

---

## 4. Content Layer

### 4.1 Directory structure

```
trip-guide/
├── AGENTS.md                  # Rules for Codex (§12)
├── design/                    # Design proposals
│   └── DESIGN.md              # This document
├── README.md
├── docs/
│   └── content-syntax.md      # Component cheat sheet (for you & Codex)
├── templates/                 # Scaffolding sources (§5)
│   ├── trip/trip.yaml
│   ├── trip/budget.yaml
│   ├── sections/prep.md
│   ├── sections/day.md
│   └── sections/appendix.md
├── content/
│   ├── jeju/
│   │   ├── trip.yaml
│   │   ├── budget.yaml
│   │   ├── sections/
│   │   │   ├── 00-prep.md
│   │   │   ├── 01-day1.md … 05-day5.md
│   │   │   └── 99-appendix.md
│   │   └── images/
│   └── japan/ korea/ spain/ uk/        # trip.yaml only until planned
├── theme/
│   ├── tokens.css  base.css  components.css  utilities.css  trips.css  print.css
│   └── fonts.config.ts        # font sources & subset settings (output → generated/)
├── annotations/               # ⚠️ Codex must never write here
│   ├── README.md
│   └── jeju/ ink.json  ledger.json
├── src/
│   ├── main.ts router.ts app.ts settings.ts
│   ├── views/   home.ts trip.ts section.ts ledger.ts print.ts
│   ├── ui/      tabbar.ts ink-toolbar.ts sheet.ts toast.ts font-picker.ts taxi-card.ts
│   ├── ink/     input.ts render.ts anchor.ts eraser.ts history.ts schema.ts
│   ├── ledger/  model.ts quick-add.ts summary.ts split.ts settle.ts fx.ts csv.ts
│   ├── store/   db.ts export.ts import.ts merge.ts
│   └── content/ md-plugin.ts components/*.ts
├── scripts/
│   ├── check.ts  new.ts  images.ts  fonts.ts  pdf.ts
├── public/                    # icons, manifest assets
├── vite.config.ts
└── .github/workflows/deploy.yml
```

### 4.2 Markdown pipeline (build time)

A custom Vite plugin compiles each `.md` into `{ meta, html, blockIds, images }`. The client never ships a parser, and the same pass feeds `npm run check`.

| Need | Library |
|---|---|
| Frontmatter / YAML | `gray-matter`, `yaml` |
| Markdown | `markdown-it` |
| `{#id .class key=val}` | `markdown-it-attrs` |
| `[text]{.c-blue}` | `markdown-it-bracketed-spans` |
| `::: spot` containers | `markdown-it-container` + one renderer per component in `src/content/components/` |
| `- [ ]` task lists | `markdown-it-task-lists` (interactive at runtime) |
| Images | relative paths → Vite imports → `vite-imagetools` WebP + `srcset` |
| Frontmatter / YAML schemas | `zod` (shared by build plugin and `check`) |

Raw HTML is allowed as an escape hatch. Unknown containers and attributes produce **build warnings** (not silent failures).

### 4.3 Component vocabulary

| Syntax | Renders as | Notes |
|---|---|---|
| `## 标题 {#id}` | Section heading + anchor | |
| `::: summary {#id}` | Day overview card: route line, key times, day budget, weather placeholder | Top of each day |
| `::: spot {#id time= place= local= addr= map= cost= hours=}` | Timeline card | `local` = Korean name; `addr` = Korean address (used by taxi card) |
| `::: transit {#id mode=bus\|taxi\|walk\|ferry\|flight route= from= to= dur= price=}` | Connector row between spots | Bus: route badge (e.g. `201`), stops; taxi: est. fare + "给司机看" |
| `::: food {#id place= local= addr= map= price=}` | Restaurant card | |
| `::: stay {#id place= local= addr= checkin= checkout=}` | Accommodation card | |
| `::: card {#id collapsed}` | Generic (collapsible) card | |
| `::: tip` / `::: warn` / `::: note` | Callouts | |
| `::: gallery` | Image grid; tap → fullscreen | |
| `::: columns` | 2 columns on iPad, stacked on iPhone | |
| `::: checklist {#id}` + `- [ ]` | Tickable list (state on device) | |
| `::: phrases {#id}` + table | Phrase table: 中文 · 한국어 · pronunciation; tap row → large display | Appendix |
| `::: budget {#id cat= day=}` | Planned budget table from `budget.yaml` with totals | |
| `::: notes {#id lines=8}` | **Blank ruled area reserved for handwriting** | Each day ends with one |
| `::: private {#id}` | Encrypted block | Phase 4 |

### 4.4 Block IDs — the contract that keeps ink aligned
- Every `h2`/`h3` and every container **must** have `{#id}`; convention `<prefix>-<name>` (`d1-am`, `prep-docs`), lowercase ASCII, unique per trip.
- **IDs are permanent**: rewrite content, keep the ID; deleted IDs are never reused.
- `npm run check -- --fix` assigns missing IDs (`d1-x7k3`).
- `npm run check` reports removed IDs that still have ink ("will orphan 4 strokes on D1").

---

## 5. Templates & Scaffolding

Templates are the **default skeletons** that every trip/section starts from. They define structure and IDs; you fill in the content later. Templates use `{{placeholders}}` replaced by `npm run new`.

### 5.1 Commands

| Command | Result |
|---|---|
| `npm run new -- trip jeju 济州岛 --days 5 --start 2027-04-10 --locale ko --currency KRW` | Creates `content/jeju/` with `trip.yaml`, `budget.yaml`, `00-prep.md`, `01-day1.md`…`05-day5.md`, `99-appendix.md`, `images/` |
| `npm run new -- day jeju 6` | Adds `06-day6.md` (date = start + 5) |
| `npm run new -- section jeju food 美食清单` | Adds a free-form section from a blank template |
| `npm run check -- --fix` | Fills any missing IDs after manual edits |

IDs in generated files are prefixed by section (`prep-`, `d3-`, `ap-`) so they're unique and readable.

### 5.2 `templates/trip/trip.yaml`

```yaml
id: {{slug}}
name: {{name}}                     # display name, e.g. 济州岛
title: {{name}}                    # subtitle on the cover/home card, e.g. 济州岛 · 春日五天
dates: [{{start}}, {{end}}]
cover: ./images/cover.jpg          # optional
timezone: {{timezone}}             # e.g. Asia/Seoul
locale: {{locale}}                 # ko | ja | es | en → lang attr + local-name font
maps: {{maps}}                     # naver | kakao | google | apple
currency: {{currency}}             # local currency for logging (e.g. KRW)
homeCurrency: CNY                  # all totals converted to this
fx: { {{currency}}_CNY: 0 }        # default rate; editable on device
theme:
  accent: "#F28C28"
  accent2: "#1B998B"
fonts:
  body: sans                       # sans | song | kai (user setting overrides)
  heading: kai
ledger:
  split: false                     # default for AA split; toggle on device anytime
pdf:
  paper: A4
```

### 5.3 `templates/sections/prep.md` — 行前准备

```markdown
---
id: prep
tab: 行前准备
title: 行前准备
---

::: summary {#prep-summary}
<!-- 一句话概括：出发日期、航班、住宿城市 -->
:::

## 证件与入境 {#prep-docs}
::: checklist {#prep-docs-list}
- [ ] <!-- 护照有效期 -->
- [ ] <!-- 签证 / 入境要求 -->
:::

## 机票与住宿 {#prep-booking}
::: card {#prep-flight}
<!-- 航班信息（不要写订单号） -->
:::
::: stay {#prep-stay-1 place="" local="" addr="" checkin="" checkout=""}
:::

## 交通卡与出行 {#prep-transport}
<!-- 交通卡、公交 App、打车 App -->

## 通讯与支付 {#prep-comm}
<!-- eSIM / 流量卡、银行卡、现金 -->

## 预算 {#prep-budget-h}
::: budget {#prep-budget}
:::

## 打包清单 {#prep-packing}
::: checklist {#prep-packing-list}
- [ ] <!-- 转换插头 -->
:::

::: notes {#prep-notes lines=10}
:::
```

### 5.4 `templates/sections/day.md` — D1…Dn

```markdown
---
id: day-{{n}}
tab: D{{n}}
title: <!-- 当日主题，例如：东线 · 日出与海岸 -->
date: {{date}}
city: <!-- 区域 -->
cover:                             # optional ../images/d{{n}}-cover.jpg
---

::: summary {#d{{n}}-summary}
<!-- 路线：A → B → C；关键时间；当日注意事项 -->
:::

## 上午 {#d{{n}}-am}
::: spot {#d{{n}}-am-1 time="" place="" local="" addr="" map="" cost="" hours=""}
<!-- 介绍 / 亮点 / 注意事项 -->
:::
::: transit {#d{{n}}-am-t1 mode=bus route="" from="" to="" dur="" price=""}
:::

## 下午 {#d{{n}}-pm}
::: spot {#d{{n}}-pm-1 time="" place="" local="" addr="" map=""}
:::
::: transit {#d{{n}}-pm-t1 mode=taxi dur="" price=""}
:::

## 晚上 {#d{{n}}-eve}
::: food {#d{{n}}-dinner place="" local="" addr="" map="" price=""}
:::

## 住宿 {#d{{n}}-stay-h}
::: stay {#d{{n}}-stay place="" local="" addr=""}
:::

## 当日预算 {#d{{n}}-budget-h}
::: budget {#d{{n}}-budget day=day-{{n}}}
:::

::: notes {#d{{n}}-notes lines=8}
:::
```

Empty attributes and HTML-comment placeholders render as **nothing** (or a faint "待补充" chip in a dev-only "show placeholders" mode), so a half-filled day still looks clean.

### 5.5 `templates/sections/appendix.md` — 附录

```markdown
---
id: appendix
tab: 附录
title: 附录
---

## 交通速查 {#ap-transport}
<!-- 常用公交线路、机场交通、打车 App -->

## 住宿汇总 {#ap-stays}

## 美食清单 {#ap-food}

## 常用语 {#ap-phrases-h}
::: phrases {#ap-phrases}
| 中文 | 当地语 | 发音 |
|---|---|---|
| 你好 | | |
:::

## 紧急联系 {#ap-emergency}
<!-- 报警 / 急救 / 领事馆（公开号码即可，不写个人电话） -->

::: notes {#ap-notes lines=10}
:::
```

### 5.6 `templates/trip/budget.yaml`

```yaml
currency: {{currency}}             # default currency for items
items:
  # - { id: b-flight, cat: transport, label: 往返机票, amount: 0, currency: CNY, prepaid: true }
  # - { id: b-stay,   cat: lodging,   label: 住宿 4 晚, amount: 0, prepaid: true }
  # - { id: b-bus,    cat: transport, label: 公交 / 交通卡充值, amount: 0 }
  # - { id: b-taxi,   cat: transport, label: 出租车, amount: 0 }
  # - { id: b-food,   cat: food,      label: 餐饮, amount: 0 }
  # - { id: b-d1-tix, cat: tickets,   label: 门票, amount: 0, day: day-1 }
```

---

## 6. Handwriting (Ink) Layer

### 6.1 Interaction model

| Mode | Apple Pencil | Finger |
|---|---|---|
| **阅读 Read** (default) | Taps/scrolls like a finger | Scroll, tap, pinch-zoom |
| **手写 Ink** (✍️ toggle) | Draws / erases | **Still scrolls & zooms** natively |

- Setting **"Pencil 始终可写"** (Notes-like; off by default).
- In Ink mode a pen stroke never triggers a link (post-stroke click suppressed).
- Drawing ignores `pointerType: 'touch'` → palms can only scroll.
- `::: notes` areas are visually ruled "paper" inviting handwriting; they behave like any other block.

### 6.2 Input handling

```ts
// Pencil draws; fingers keep native scroll.
const stylusOnly = (e: TouchEvent) => {
  if (!inkMode) return;
  const t = e.changedTouches[0] as Touch & { touchType?: string };
  if (t.touchType === 'stylus') e.preventDefault();
};
paper.addEventListener('touchstart', stylusOnly, { passive: false });
paper.addEventListener('touchmove',  stylusOnly, { passive: false });

paper.addEventListener('pointerdown', e => {
  if (!inkMode || e.pointerType !== 'pen') return;
  paper.setPointerCapture(e.pointerId);
  beginStroke(toPaperCoords(e), e.pressure);
});
paper.addEventListener('pointermove', e => {
  if (!drawing) return;
  for (const ev of e.getCoalescedEvents?.() ?? [e]) addPoint(toPaperCoords(ev), ev.pressure);
});
```
`toPaperCoords` divides by the current paper scale (pinch-zoom, iPhone paper view, print zoom). Ink mode sets `-webkit-user-select: none; -webkit-touch-callout: none` on the paper.

### 6.3 Coordinate system & anchoring

**Fixed paper width = 800 CSS px.** On a 13" iPad: portrait 1024–1032 px → ~115 px margins; landscape 1366–1376 px → ~285 px margins (room for margin notes). Line breaks are identical in every orientation. Ink renders after `document.fonts.ready`.

**Anchoring on pen-up**
1. Bounding-box center `(cx, cy)` in paper coordinates.
2. Anchor = innermost element with an explicit block ID whose vertical range contains `cy`; else the nearest preceding ID'd block; else `__top`.
3. Points stored relative to the **anchor's top** (y) and the **paper's left edge** (x).

**Rendering — per-block SVG.** Each anchor block with ink gets its own `<svg class="ink">` mounted **inside** the block (`position: absolute; top: 0; left: -blockLeftInPaper; width: 800px; overflow: visible; z-index: 10`). The browser moves ink with its block, and in print ink travels with its block across page breaks. Blocks must not create stacking contexts (no `transform`/`opacity` on cards). The in-progress stroke draws on one live layer and moves into the anchor SVG on pen-up.

| Content change | Result |
|---|---|
| Text added/removed above a block | Ink moves with the block ✅ |
| Text edited inside the block | Ink keeps its offset from block top; may drift in long blocks ⚠️ (keep blocks small) |
| Block deleted | Strokes → **"未归位的笔记"** tray: re-attach by dragging, or delete |
| Font switched | §8.3 |

### 6.4 Rendering strokes
[`perfect-freehand`](https://github.com/steveruizok/perfect-freehand): `[x, y, pressure][]` → outline → SVG `<path>` (fill). Highlighter: flat caps, constant width, `opacity: .35`, `mix-blend-mode: multiply`. Fallback if latency appears: live stroke on a viewport-sized `<canvas>`.

### 6.5 Tools (floating toolbar)
```
┌──────────────────────────────────────────────────────────┐
│ ✒️ 笔  🖍 荧光  🧽 橡皮 │ ● ● ● ● ● │ ━ ━━ ━━━ │ ↶ ↷ │ ⋯ │
└──────────────────────────────────────────────────────────┘
```
Pen (3 widths × 5 colors, tokens `--ink-*`), highlighter (yellow/pink/green), whole-stroke eraser, per-section undo/redo, ⋯ menu (clear page, export/import, show/hide ink, orphan tray). Docks bottom-center; draggable to edges; safe-area aware.

### 6.6 Data model

```jsonc
// annotations/jeju/ink.json (also the export/import format)
{
  "schema": 1,
  "trip": "jeju",
  "exportedAt": "2027-04-10T21:04:00+09:00",
  "paperWidth": 800,
  "sections": {
    "day-1": {
      "strokes": [
        {
          "id": "s_01JFX3…",            // ULID
          "anchor": "d1-am-1",
          "tool": "pen",                 // pen | highlighter
          "color": "red",                // token name → themeable
          "size": 2,
          "font": "sans",                // body font when drawn (§8.3)
          "pts": [120, 34, 52, 121, 35, 55],  // x*10, y*10, pressure*100
          "t": 1775822640000
        }
      ],
      "deleted": ["s_01JFW9…"]           // tombstones
    }
  }
}
```
IndexedDB key `ink/<trip>/<section>`; writes debounced 500 ms after pen-up and flushed on `visibilitychange: hidden`. Checklist ticks under `state/<trip>/…`.

### 6.7 Export / import / published baseline

```mermaid
sequenceDiagram
  participant iPad as iPad PWA
  participant Files as Files / AirDrop
  participant Mac as Mac (repo)
  participant GH as GitHub Pages
  iPad->>iPad: ⋯ → 导出手写 (share sheet, jeju.ink.json)
  iPad->>Files: Save to Files / AirDrop
  Files->>Mac: annotations/jeju/ink.json
  Mac->>GH: git commit -m "ink: jeju D1–D2" && push
  GH->>iPad: build ships baseline ink → iPhone & other devices see it
```
- Export via `navigator.share({ files })` (fallback: download link). Import merges by stroke `id` minus tombstones, and importing the same file twice changes nothing.
- **Baseline (on)**: committed `ink.json` is bundled and merged under local ink. This is how the iPhone sees your notes.
- Backup nudges: "已有 N 笔未导出" in ⋯ menu; daily toast while unexported data exists.

---

## 7. Budget, Ledger & AA Split

| | **Planned budget** | **Actual ledger** |
|---|---|---|
| What | Estimated costs before the trip | Real spending, logged during the trip |
| Lives in | `content/<trip>/budget.yaml` | Device IndexedDB (backup → `annotations/<trip>/ledger.json`) |
| Edited by | You / Codex | Only you, in app |
| Published | Yes | **No** |

### 7.1 Planned budget
- Schema: §5.6. Categories (fixed, icon + color in theme): `transport 交通 · lodging 住宿 · food 餐饮 · tickets 门票 · shopping 购物 · other 其他`.
- `::: budget` renders a table grouped by category with subtotals and totals in **local currency + CNY**; `day=` filters to one day.
- `prepaid: true` items count as already spent in the ledger summary. When AA is on, they can be converted into real ledger entries (to record who paid) via "将预付项记入账本".

### 7.2 Currency model
- Each entry is logged in **its own currency**: default = trip `currency` (KRW); the toggle in the quick-add sheet switches to CNY (e.g. things bought online at home).
- Each entry stores the **rate used at that moment** (`fx`), so totals don't change later if you edit the rate.
- All totals, budgets and AA balances are computed in **CNY** (primary display), with the local-currency amount shown alongside. Rounding: KRW integers; CNY 2 decimals; internal maths in minor units (integers) to avoid float errors.
- Rate source: `trip.yaml → fx` as default; editable in ledger settings; optional "联网更新汇率" button when online.

### 7.3 Ledger UI

**Entry points**: the **"账本" tab** (app-generated, always last), plus a floating **"＋ 记一笔"** on day tabs during the trip (setting: always show).

**Quick-add sheet**: AA fields appear only when split is on.
```
┌──────────────────────────────── 记一笔 ────┐
│  ₩ 12,000              [KRW ⇄ CNY]   ≈ ¥62.40 │
│  ┌───┬───┬───┐                               │
│  │ 1 │ 2 │ 3 │  交通 餐饮● 门票 购物 住宿 其他   │
│  │ 4 │ 5 │ 6 │  现金 信用卡● 交通卡 移动支付     │
│  │ 7 │ 8 │ 9 │  备注 ✎ (支持 Pencil 手写转文字)  │
│  │000│ 0 │ ⌫ │  关联 D1 · 上午 ▾               │
│  └───┴───┴───┘                               │
│  ── AA ────────────────────────────────────── │
│  谁付的   (我●) (小王) (小李)                    │
│  谁参与   [全部 ✓]  我✓ 小王✓ 小李✓   每人 ¥20.80 │
│                                   [ 保存 ]     │
└──────────────────────────────────────────────┘
```
- Custom keypad (no system keyboard), `000` key for KRW. Chips remember last choice. Payer defaults to "我"; participants default to everyone.
- "仅自己" shortcut = personal expense (payer is the only participant → excluded from AA balances, still counted in your personal total).
- Notes support iPadOS Scribble.

**Ledger views (tabs inside 账本)**
1. **概览**: spent vs budget (incl. prepaid), per-category bars, per-day remaining ("今天还可花 ¥420").
2. **明细**: by day list with subtotals; filter by category / payer; swipe to edit/delete (tombstoned).
3. **AA 结算** (only when split is on): see below.
4. **设置**: AA toggle, members, exchange rate, export (JSON/CSV), import.

### 7.4 AA split (optional)

**Toggle**: 账本 → 设置 → "多人分账 (AA)" on/off. Default from `trip.yaml → ledger.split`. Turning it off **hides** all AA UI but keeps payer/participant data, so turning it back on loses nothing.

**Members**: defined on device in ledger settings (name + color, one marked "我"); stored in the ledger data (not in the repo, so names aren't published). Add/rename anytime. A member can't be deleted while referenced by entries; archive instead.

**Split rule**: **equal split among an entry's participants**. Remainders in minor units (e.g. ¥0.01) go to the payer so sums always match exactly.

**Calculations (in CNY)**
- *Paid* = Σ amounts a member paid.
- *Share* = Σ (amount ÷ number of participants) over entries the member participated in.
- *Balance* = Paid − Share (positive = others owe them).

**AA 结算 view**
```
┌────────────────────────── AA 结算 ──────────────────────────┐
│ 成员     已付        应摊        差额                          │
│ 我       ¥2,480.00   ¥1,650.00   +¥830.00   ← 应收             │
│ 小王     ¥950.00     ¥1,650.00   −¥700.00                      │
│ 小李     ¥1,520.00   ¥1,650.00   −¥130.00                      │
│ ──────────────────────────────────────────────────────────── │
│ 建议转账（最少笔数）                                            │
│   小王 → 我   ¥700.00                                          │
│   小李 → 我   ¥130.00                    [复制文字] [标记已结清] │
└─────────────────────────────────────────────────────────────┘
```
- **Settle-up suggestions**: greedy match of largest debtor ↔ largest creditor (at most *n−1* transfers).
- "标记已结清" records **settlement entries** (type `settlement`, excluded from spending totals) so balances return to zero and stay auditable.
- "复制文字" produces a plain-text summary to paste into a chat.

### 7.5 Ledger data model

```jsonc
// annotations/jeju/ledger.json (export/import format; never published)
{
  "schema": 1, "trip": "jeju",
  "settings": { "split": true, "fx": { "KRW_CNY": 0.0052 } },
  "members": [
    { "id": "m_me",  "name": "我",   "color": "orange", "me": true },
    { "id": "m_01J…", "name": "小王", "color": "teal" }
  ],
  "entries": [
    { "id": "e_01JFZ…", "type": "expense",
      "ts": "2027-04-10T19:32:00+09:00", "day": "day-1",
      "amount": 48000, "currency": "KRW", "fx": 0.0052,      // → ¥249.60
      "cat": "food", "method": "card", "note": "晚餐",
      "anchor": "d1-dinner", "budget": "b-food",
      "payer": "m_me", "participants": ["m_me", "m_01J…"],
      "updatedAt": "2027-04-10T19:35:00+09:00" },             // last-write-wins on merge
    { "id": "e_01JG0…", "type": "settlement",
      "ts": "2027-04-14T21:00:00+09:00",
      "amount": 70000, "currency": "CNY", "fx": 1,           // ¥700.00 (minor units)
      "from": "m_01J…", "to": "m_me" }
  ],
  "deleted": ["e_01JFY…"]
}
```
- `amount` is in **minor units** (KRW has none; CNY = fen). With split off, `payer`/`participants` default to `m_me`.
- Merge = union by `id` minus tombstones; members merged by `id`. Lets you log on iPhone and iPad and combine later.
- Export: `ledger.json` (backup/merge), **CSV** (with CNY column and, if AA on, payer/participants), and "全部备份" (ink + ledger + checklist).

---

## 8. Frontend Design

### 8.1 Visual direction
A calm **paper-notebook** look: warm off-white paper, ink-dark text, one accent per trip, generous whitespace, minimal chrome. Light theme only in v1.

| Token | Value | Notes |
|---|---|---|
| `--paper` | `#FBF8F3` | Page background |
| `--surface` | `#FFFFFF` | Cards |
| `--ink-text` | `#1F2328` | Body text |
| `--muted` | `#6B7280` | Meta, captions |
| `--line` | `#E7E2DA` | Dividers, borders, `notes` rules |
| `--accent` / `--accent-2` | per trip | Jeju `#F28C28`/`#1B998B` · Japan `#C8102E`/`#1F3A5F` · Korea `#0047A0`/`#CD2E3A` · Spain `#AA151B`/`#F1BF00` · UK `#012169`/`#C8102E` |
| `--c-red/blue/green/orange/purple` | AA-contrast shades | Text color utilities |
| `--hl-yellow/pink/green/blue` | ~35% tints | Highlights |
| `--cat-*` | 6 category colors | Budget/ledger charts |
| `--member-*` | 8 member colors | AA chips |

### 8.2 Typography & font switching

| Key | Label | CSS stack | Delivery |
|---|---|---|---|
| `sans` | 系统黑体 | `"PingFang SC", "Hiragino Sans GB", system-ui, sans-serif` | Built-in; 0 KB |
| `song` | 思源宋体 | `"Source Han Serif SC", "Noto Serif SC", serif` | Self-hosted subset (OFL) |
| `kai` | 霞鹜文楷 | `"LXGW WenKai", serif` | Self-hosted subset (OFL) |

- **Local text**: `:lang(ko)` → `"Apple SD Gothic Neo", "Noto Sans KR"`; `:lang(ja)` → `"Hiragino Sans"` (regardless of chosen font; the subsets don't cover hangul/kana).
- **Switching**: 设置 → 阅读字体 → *正文* (sans/song/kai) and *标题* (follow body/sans/song/kai), with live preview. Applied via `<html data-font-body data-font-heading>` → `--font-body`, `--font-heading`; saved per device. Per-trip default in `trip.yaml → fonts`.
- **Per-element**: `.f-sans`, `.f-song`, `.f-kai` (`.f-hand` alias of `.f-kai`).
- **Offline delivery** (`scripts/fonts.ts`, `subset-font`/HarfBuzz WASM): charset = all content chars + UI strings + 常用字 3500 + ASCII/punctuation → `woff2` for 思源宋体 and 文楷 (Regular + Bold), ≈ 6–8 MB total, **precached**. Runs in `npm run build`.

**Type scale** (paper 800 px; ~42 CJK chars/line)

| Token | Size / line-height (px) | Use |
|---|---|---|
| `--fs-xs` | 14 / 22 | Meta, captions |
| `--fs-sm` | 16 / 26 | Secondary |
| `--fs-md` | **18 / 32** | Body |
| `--fs-lg` | 21 / 34 | Emphasis, card titles |
| `--fs-xl` | 27 / 38 | h2 |
| `--fs-2xl` | 36 / 46 | Page title |

Line heights are absolute px (font switching doesn't change vertical rhythm). Numbers use `tabular-nums`.
Utilities: `.fs-*`, `.c-*`, `.hl-*`, `.f-*`, `.bold`, `.underline-wavy`, `.center`, `.wide`.

### 8.3 Font switching vs ink alignment
CJK glyphs are 1 em wide in all three fonts and line heights are fixed, so Chinese line breaks and block heights barely change; Latin/digits may shift within a line. Each stroke records its font; if the current font differs from most strokes on the page, a chip appears: **"笔记写于『思源宋体』排版 · 切换回去"**.

### 8.4 Page layouts

**Home: trip picker**
```
┌───────────────────────────────────────────────┐
│  我的旅行                                ⚙︎   │
├───────────────────────────────────────────────┤
│ ┌─────────────┐ ┌─────────────┐ ┌───────────┐ │
│ │ [cover]     │ │ [cover]     │ │ [cover]   │ │
│ │ 济州岛       │ │ 日本         │ │ 西班牙     │ │
│ │ 5 天         │ │ 计划中       │ │ 计划中     │ │
│ │ 还有 120 天  │ │             │ │           │ │
│ │ ✓ 已离线     │ │             │ │           │ │
│ └─────────────┘ └─────────────┘ └───────────┘ │
└───────────────────────────────────────────────┘
```
Order: ongoing → upcoming (countdown) → planning → past (dimmed). Cards without a cover use an accent-color gradient with the trip name in 文楷.

**Trip page: top bar + day section**
```
┌───────────────────────────────────────────────────────────────┐
│ ‹ 济州岛                                    ✍️   ⬇︎PDF   ⋯    │
│ 行前准备 │ D1 4/10 │ D2 4/11 │ D3 │ D4 │ D5 │ 附录 │ 账本       │  ← sticky tabs
│          ━━━━━━━                                              │
├───────────────────────────────────────────────────────────────┤
│        ┌──────────────── paper 800px ────────────────┐        │
│ margin │  D1 · 4月10日 周六 · {city}                   │ margin │
│ (ink)  │  {title}                                     │ (ink)  │
│        │  ┌ summary ─────────────────────────────┐   │        │
│        │  │ 路线 A → B → C   预算 ¥600  ☀︎ —       │   │        │
│        │  └──────────────────────────────────────┘   │        │
│        │  ── 上午 ───────────────────────            │        │
│        │  09:00 ● {place} {local}     [地图] [🚕]    │        │
│        │        │ …                                  │        │
│        │        ┊ 🚌 201 {from} → {to} · 40 分 · ₩1,150 │      │
│        │  ── 晚上 / 住宿 / 当日预算 ──                 │        │
│        │  ┌ notes ──────────────────────────────┐    │        │
│        │  │ ─────────────────────────────────── │    │        │
│        │  │ ─────────────────────────────────── │    │        │
│        │  └─────────────────────────────────────┘    │        │
│        └──────────────────────────────────────────────┘        │
│                    ← 行前准备        D2 →             ＋记一笔   │
└───────────────────────────────────────────────────────────────┘
```

**Tab bar**
- Labels: `tab` + `M/D` (iPhone: `tab` only). 5 days fit without scrolling on iPad; momentum scroll + edge fades for longer trips.
- **Today mode** during the trip: opens on today's tab ("今天" dot).
- Per-tab scroll restoration; no swipe-to-switch.
- Sticky blurred header, `env(safe-area-inset-top)`.

**Routes** (hash): `#/`, `#/jeju/day-1`, `#/jeju/day-1#d1-am-1`, `#/jeju/ledger`, `#/jeju/ledger/split`, `#/jeju/print?s=all|day-1&ink=1`.

### 8.5 Responsive strategy

| Device | Layout | Ink | Ledger |
|---|---|---|---|
| 13" iPad | Fixed 800 px paper | Draw + view | Sheet as centered modal |
| iPhone | Reflow (full width) | Hidden; **"纸张视图"** shows scaled paper with ink (view-only) | Bottom drawer; optimized one-handed logging |
| Mac | As iPad | View | Full |

### 8.6 Component specs

- **Summary card**: accent-tinted surface; route line auto-rendered from `→`; chips for day budget (from `budget.yaml`, `day=`) and placeholder weather.
- **Spot card**: time badge on a vertical timeline rail; Chinese name + local name (`lang="ko"`, muted); chips (⏱ hours · ₩ cost); action buttons:
  - **[地图]**: deep link per `maps` (long-press for others).
    Naver `nmap://search?query=…&appname=…` → `https://map.naver.com/p/search/…`;
    Kakao `kakaomap://search?q=…` → `https://map.kakao.com/?q=…`;
    Google `https://www.google.com/maps/search/?api=1&query=…`; Apple `maps://?q=…`.
  - **[🚕 给司机看]** (when `local`/`addr` present): fullscreen high-contrast card with the Korean name in 48 px + Korean address + "请带我去这里 / 여기로 가주세요"; screen stays on while shown (Wake Lock API where available). Works offline.
- **Transit row**:
  - `bus`: colored route badge (`201`), from → to stops, duration, fare; [路线] opens Naver Map public-transit search.
  - `taxi`: estimated duration/fare + 🚕 card shortcut for the next spot.
  - `walk` / `ferry` / `flight`: icon + text.
- **Food / stay cards**: same pattern as spot; stay shows check-in/out chips.
- **Phrases**: three-column table; tap a row → fullscreen large Korean text (same component as the taxi card).
- **Notes area**: ruled lines (`--line`, 32 px spacing = body line-height) inside a soft card; prints as blank lines if empty.
- **Callouts**: 3 px accent bar + tint (tip green, warn amber, note blue).
- **Images**: 12 px radius, lazy, explicit width/height (no layout shift), fullscreen viewer.
- **Collapsible cards**: ink hides/shows with the card.
- **Motion**: 150 ms fade on tab switch; `prefers-reduced-motion` respected.

### 8.7 Accessibility & performance
Tap targets ≥ 44 px; contrast ≥ 4.5:1; `role="tablist"` + `aria-selected`; first load < 200 KB JS+CSS gzip (excluding images/fonts); tab switch < 50 ms.

---

## 9. Offline & PWA

- **`vite-plugin-pwa` (Workbox)**, `registerType: 'prompt'`.
  - Precache: shell, JS/CSS, compiled sections, budget data, icons, **font subsets**.
  - Runtime cache-first: images, standard PDFs.
  - **"下载离线包" per trip**: fetches all images (+ optional standard PDFs) with progress; card shows ✓.
- Updates: toast "有新版本 · 点击更新"; never auto-reload (especially in Ink mode); flush IndexedDB first.
- `navigator.storage.persist()` on first stroke/entry; Settings shows usage.
- iOS: `display: standalone`, `apple-touch-icon` 180 px, `black-translucent` + safe-area padding; install first, then write (separate storage from Safari).
- Images: WebP 800/1600 px `srcset`; check warns on huge or unused originals.

---

## 10. PDF Export

### 10.1 Export sheet
Entry points: **⬇︎PDF** in the trip header; "导出本页 PDF" in each section's ⋯ menu.
```
┌─────────────────────── 导出 PDF ───────────────────────┐
│  范围   ◉ 完整攻略（全部章节）                           │
│         ○ 当前章节：D1                                  │
│         ○ 选择章节： ☑行前准备 ☑D1 ☐D2 ☐D3 ☐D4 ☐D5 ☑附录 │
│  内容   ☑ 包含手写笔记     ☑ 封面与目录（完整时）         │
│         ☐ 预算 vs 实际支出   ☐ AA 结算（开启 AA 时）      │
│         ☐ 地图二维码                                    │
│  纸张   A4 · 字体：跟随当前设置                           │
│  [ 生成并打印 / 存为 PDF ]                                │
│  ─────────────────────────────────────────────          │
│  标准版 PDF（云端生成 · 含已提交笔记 · 构建于 …）          │
│  ⬇︎ 完整   ⬇︎ 行前准备  ⬇︎ D1 … ⬇︎ D5  ⬇︎ 附录             │
└────────────────────────────────────────────────────────┘
```

### 10.2 Two generation paths

| | **A. On-device print** (primary) | **B. Standard PDFs built in CI** |
|---|---|---|
| How | Print route → `window.print()` → iOS print sheet → share → 存储到"文件" | Playwright renders the print route for each trip × (full + each section) at deploy → `dist/pdf/<trip>/*.pdf` |
| Local unexported ink | ✅ | ❌ (committed baseline only) |
| Ledger / AA appendix | ✅ optional | ❌ (never published) |
| Current font choice | ✅ | Trip default |
| Page numbers, running footer, TOC page numbers | Limited | ✅ |
| Offline | ✅ | ✅ once cached |

Both use **the same print view**.

### 10.3 Print view (`#/jeju/print?s=all&ink=1&budget=0&split=0&qr=0`)
1. **Cover** (full only): cover/gradient, title, dates, D1–D5 route summary.
2. **Contents** (full only).
3. **Sections** in tab order, each on a new page with a title bar.
4. **Appendices** (optional): planned budget; budget vs actual; AA settlement table (on-device only).

Single/selected export = step 3 (+4) for the chosen sections.

**Layout rules (`theme/print.css`)**
- `@page { size: A4; margin: 14mm 12mm; }`.
- The 800 px paper keeps its logical width and is **scaled with `zoom`** to the printable width (186 mm ≈ 703 px → zoom ≈ 0.88; body ≈ 12 pt). Line breaks match the screen, so **ink stays aligned**; zoom shrinks further if margin ink needs to fit.
- Sections `break-before: page`; cards/images/tables `break-inside: avoid`; headings `break-after: avoid`; `orphans/widows: 3`.
- Per-block SVG ink prints as vector and follows its block across pages.
- `print-color-adjust: exact`; white page background.
- Hidden: tab bar, toolbars, ＋, buttons; collapsed cards expanded; checklists print ☑/☐; map/taxi buttons print as local name + Korean address (+ optional QR).
- Starts after `document.fonts.ready`, all `img.decode()`, and ink mounted.
- `document.title` temporarily set → filename **`济州岛-完整攻略.pdf`** / **`济州岛-D1.pdf`**; restored on `afterprint`.

### 10.4 CI generation (`scripts/pdf.ts`)
After `vite build`: `vite preview` + Playwright Chromium → `page.pdf({ format: 'A4', printBackground: true, displayHeaderFooter: true, footerTemplate })`. CI installs `fonts-noto-cjk` for Korean fallback. `pdf-manifest.json` lists files/sizes/build date for the export sheet.

> [!WARNING]
> **Verify early (P0 spike):** `window.print()` inside an iOS **home-screen (standalone)** app has historically been unreliable on some iPadOS versions. If it fails on your iPad: Path B downloads still work, and **Plan C** renders the print view page-by-page with `modern-screenshot` + `jsPDF` (raster, ~0.5–1 MB/page, non-selectable text) to export local ink. Opening in Safari is not a fallback (different storage).

---

## 11. Privacy

1. No passport numbers, booking codes, personal phone numbers or home addresses in `content/` (templates say so in comments).
2. Ledger, member names and AA data are **never published**; optional git backup only.
3. Phase 4 `::: private`: AES-GCM ciphertext at build (PBKDF2 key from git-ignored `.env.local`), unlocked on device; excluded from CI PDFs.
4. `<meta name="robots" content="noindex">`; no analytics.
5. Committed ink is public (accepted).

---

## 12. Codex Collaboration Design

### 12.1 `AGENTS.md` (repo root)

```markdown
# Rules for AI agents

## Where to edit
- Itinerary text/images → content/<trip>/sections/*.md, content/<trip>/images/
- Planned budget → content/<trip>/budget.yaml
- Trip metadata / default fonts / tab order → content/<trip>/trip.yaml
- New trip / day / section → `npm run new -- …` (never hand-copy files)
- Section skeletons → templates/ (only when asked to change the template itself)
- Fonts, sizes, colors → theme/tokens.css (prefer tokens & utility classes)
- Print/PDF look → theme/print.css
- App behavior → src/ (only when explicitly asked)

## Never
- NEVER create, modify, or delete anything under annotations/ (ink & ledger are user data).
- NEVER change or reuse an existing block ID ({#...}) or a section `id:`.
- NEVER put passport numbers, booking codes, or personal phone numbers in content/.
- NEVER add font files other than the configured OFL fonts.

## Always
- Keep the template structure (summary → 上午/下午/晚上 → 住宿 → 当日预算 → notes) unless told otherwise.
- New headings/containers need an ID: run `npm run check -- --fix`.
- Run `npm run check` before finishing; fix all errors.
- Use component syntax from docs/content-syntax.md; styling via .c-* .fs-* .hl-* .f-sans/.f-song/.f-kai.
```

### 12.2 Guardrails
- **CI**: fail if a commit touches `annotations/**` without an `ink:` prefix.
- **`npm run check`**: zod schemas for frontmatter/`trip.yaml`/`budget.yaml`; unique/present IDs; IDs with ink not removed; image paths; internal links; unknown components/attributes; budget `day=` references existing sections.
- **`npm run new`**: the only way to create trips/days/sections, so structure stays consistent.

### 12.3 Example prompts
- "D2 上午加一个景点，09:30，坐 201 路公交过去，40 分钟，1150 韩元。"
- "把 D3 的晚餐卡片换成另一家店，地址用韩文。"
- "预算里加一项出租车，每天 30000 韩元，共 5 天。"
- "济州岛默认正文字体改成思源宋体，标题用文楷。"
- "day 模板的晚上部分加一个 '夜间活动' 小节。"

---

## 13. Tech Stack Summary

| Concern | Choice |
|---|---|
| Build/dev | Vite 6, TypeScript strict, no UI framework |
| Content | Markdown + YAML; `markdown-it` + attrs/containers/bracketed-spans; `zod` schemas; custom Vite plugin |
| Templates | Plain files + `{{placeholder}}` substitution in `scripts/new.ts` |
| Images | `vite-imagetools` (sharp) |
| Fonts | `subset-font` (HarfBuzz WASM); 思源宋体 & 霞鹜文楷 (OFL) |
| Ink | `perfect-freehand`, per-block SVG, Pointer Events |
| Ledger | Integer minor-unit maths, greedy settle-up, CSV export |
| Storage | IndexedDB (`idb-keyval`), `navigator.storage.persist()` |
| PWA | `vite-plugin-pwa` (Workbox) |
| PDF | Print CSS + `window.print()`; Playwright `page.pdf()` in CI; `qrcode`; fallback `modern-screenshot` + `jsPDF` |
| IDs | `ulid` |
| Tests | Vitest (anchoring, merge/tombstones, FX & rounding, AA split & settle-up, md plugin, template scaffolding); Playwright (navigation, export/import, print route snapshots) |
| Deploy | GitHub Actions → GitHub Pages (`base: '/trip-guide/'`) |

**Local preview on iPad**: `npm run dev -- --host` → `http://<mac-ip>:5173` for layout/ink testing. No service worker over plain HTTP; separate storage from the Pages site → test data only.

---

## 14. Roadmap

| Phase | Scope | Done when |
|---|---|---|
| **P0 — Skeleton & templates** | Move folders → `content/<slug>/`; scaffold; md plugin + all components; theme tokens; font subsetting + switcher; home; tab bar; router; **templates + `npm run new`**; generate empty Jeju (prep + D1–D5 + appendix); `AGENTS.md`; `docs/content-syntax.md`; `npm run check`; **spike `window.print()` in standalone PWA** | Empty Jeju renders cleanly on iPad in all 3 fonts; you can fill a day and it looks right |
| **P1 — Ink** | Pencil drawing w/ finger scroll; per-block SVG anchoring; tools; undo/redo; IndexedDB; export/import/merge; orphan tray; font-mismatch chip | Draw on D1, Codex inserts a block above, reload → ink still on the right block |
| **P2 — Offline & deploy** | Manifest/icons; Workbox; offline pack; update prompt; Actions deploy; CI guard; baseline ink | Airplane mode: every page/image/font works; iPhone shows committed ink |
| **P3 — Ledger, AA & PDF** | Budget component totals; ledger tab, quick-add, FX, summaries; **AA toggle, members, balances, settle-up, settlement entries**; CSV/JSON; print view + export sheet; CI PDFs | Log 10 expenses in < 1 min; AA balances sum to zero; export full Jeju and D1 alone as A4 PDFs with ink |
| **P4 — Extras** | Encrypted blocks; iPhone paper view; today mode; QR codes; taxi-card wake lock; other trips | Before subsequent trips |
| Later | Lasso move/recolor ink, text annotations, uneven splits, optional cloud sync | — |

---

## 15. Risks & Mitigations

| Risk | Likelihood | Mitigation |
|---|---|---|
| `window.print()` unreliable in iOS standalone PWA | Medium | P0 spike; CI PDFs; Plan C raster export |
| iOS evicts IndexedDB (ink + ledger) | Low | `storage.persist()`, export nudges, "全部备份", git backups |
| Ink drift in long blocks / after font switch | Medium / Low | Small blocks (templates enforce one place per card); fixed line heights; orphan tray; mismatch chip |
| Ink clipped at a page break inside a tall block | Low | `break-inside: avoid`; per-block ink |
| AA rounding mismatches | Low | Integer minor units; remainder to payer; unit tests "balances sum to 0" |
| Ledger merge conflicts (edited on two devices) | Low | Last-write-wins per entry by `updatedAt`; tombstones |
| Font subset misses typed characters | Medium | 常用字 3500 included; silent system fallback |
| Pencil latency with many strokes | Low | Live-stroke canvas; `content-visibility: auto` |
| Codex breaks IDs / template structure / `annotations/` | Medium | `AGENTS.md` + `npm run new` + check + CI guard + git revert |
| Safari API gaps (`getCoalescedEvents`, file share, Wake Lock) | Low | Feature detection + fallbacks |

---

## 16. Next Step

The design is complete enough to start **P0**. No open questions block it. Jeju's exact dates can be passed to `npm run new` (or edited in `trip.yaml`) whenever you have them.
