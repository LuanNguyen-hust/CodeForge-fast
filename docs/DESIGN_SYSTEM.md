# CodeForge Design System & UI Specification

> **Canonical visual and interaction specification extracted from the approved standalone prototype ([prototype-ui/](file:///home/dave/CodeForge-fast/prototype-ui/index.html)).**
> Follow this document when implementing production UI components, CSS/Tailwind themes, and Monaco Editor themes in `apps/web/`.

---

## 1. Design Philosophy & Non-Negotiable Visual Rules

CodeForge is a **precision engineering debugging workbench** — calm, high-density, low-glare, and built for multi-file code reading and reasoning.

1. **Pure Black / Gray Foundation (Zero Blue Cast):**
   - All surfaces, borders, chrome, active tab bars, and focus rings use strictly **achromatic grayscale** (`#0a0a0a` → `#282828` in dark mode; mild macOS-inspired low-glare light grays `#ebebeb` → `#f5f5f5` in light mode — avoiding harsh pure `#ffffff` surfaces).
   - Never use blue-tinted slate backgrounds or bright blue primary buttons/accents in UI chrome.
2. **Strict Semantic Hue Budget (≤ 3 Shades per Hue Family):**
   - Every UI color belongs to one of four canonical semantic families (**Green**, **Red**, **Amber**, **Violet**), each anchored to **one primary foreground shade** + **one translucent background tint derived from the exact same RGB**.
   - Most elements across pills, diff stats, buttons, banners, and syntax highlighting share the exact same shade. Do not introduce ad-hoc drifted hex values.
   - Exceptions are strictly bounded:
     - **Green** allows 3 shades total: `--green-fg` (text/pills/diff/strings), `--green-solid` (Submit CTA fill), and `--green-led` (saturated sync indicator light).
     - **Red / Amber** allow 2 shades total: `--*-fg` + `--*-led` (saturated sync indicator light).
     - **Violet** uses 1 shade (`--violet-fg`) + its translucent tint (`--violet-bg`).
3. **Borderless Color-Tinted Pills (No Colored Outlines, No Neon Glow):**
   - Difficulty (`EASY`, `MEDIUM`, `HARD`, `STAFF`) and verdict (`PASSED`, `FAILED`, `TIME_LIMIT_EXCEEDED`, etc.) pills use **soft tinted background + colored text with `border: none`**.
   - Never draw colored outlines or glowing borders around pills or tinted buttons.
4. **Focal Separation (Never Place Two High-Attraction Buttons Side by Side):**
   - **IDE Top Bar:** `▶ Run Tests` stays dark/neutral (`.btn-secondary`) so **`Submit`** (`.btn-submit` muted emerald) stands alone as the single high-emphasis CTA.
   - **Sidebar Footer:** `Revert File` stays colorless neutral (`.btn-neutral`) so **`Revert All`** (`.btn-danger` soft red) stands alone as the high-alert destructive action.
5. **No Redundant State Chrome:**
   - Do **not** render an `ACTIVE` pill while a session is live (enabled editor + enabled `Run Tests` / `Submit` already indicate an active session).
   - Display the neutral **`SUBMITTED`** badge only after submission locks the workspace read-only.
6. **Uniform Sync Indicator Chrome:**
   - The top sync pill keeps the **same neutral container and primary text (`--text-primary`)** across all states (`Synced · Baseline`, `Synced · N B`, `Unsaved edits…`, `Syncing patch…`, `Sync failed`).
   - State is signaled by a `6px` saturated LED light with subtle `3px` glow (`green`, `amber` / pulsing, `red`).
   - *Production UX note:* Keep the top pill uniform, and if a background Redis sync failure persists across retries (data-loss risk), surface a separate dismissible warning notice in the console/header rather than turning the sync pill into a red box.
7. **Authentic Terminal Output (No Rounded Error Cards):**
   - Inside the bottom console, `stderr` and error notices (`429`, `503`, `AST Violation`) use **square corners (`border-radius: 0`)** with a flat `2px` vertical left rule and no surrounding card border.

---

## 2. Design Tokens (CSS Custom Properties)

Source reference: [prototype-ui/styles.css](file:///home/dave/CodeForge-fast/prototype-ui/styles.css#L5-L215).

### 2.1 Dark Theme (Default — `[data-theme='dark']`)

```css
:root,
[data-theme='dark'] {
  /* Achromatic Black / Gray Surfaces */
  --bg-canvas: #0a0a0a;
  --bg-surface: #121212;
  --bg-elevated: #181818;
  --bg-hover: #212121;
  --bg-active: #282828;
  --bg-code: #0d0d0d;
  --bg-gutter: #111111;

  /* Borders & Tree Guides */
  --border-subtle: #242424;
  --border-strong: #383838;
  --border-focus: #a3a3a3;
  --tree-guide: #2e2e2e;
  --tree-guide-active: #525252;

  /* Typography */
  --text-primary: #ededed;
  --text-secondary: #a3a3a3;
  --text-muted: #737373;

  /* Monochrome Primary Accent (Catalog CTAs, Active Tab Indicator) */
  --accent-primary: #ededed;
  --accent-primary-hover: #ffffff;
  --accent-primary-text: #0a0a0a;
  --accent-indicator: #d4d4d4;

  /* Unified Semantic Hue Families */
  --green-fg: #5ec48e;
  --green-bg: rgba(94, 196, 142, 0.14);
  --green-bg-hover: rgba(94, 196, 142, 0.22);
  --green-solid: #26734b;
  --green-solid-hover: #2e8759;
  --green-led: #22c55e;
  --green-led-glow: rgba(34, 197, 94, 0.28);

  --red-fg: #e07b81;
  --red-bg: rgba(224, 123, 129, 0.15);
  --red-bg-hover: rgba(224, 123, 129, 0.24);
  --red-led: #ef4444;
  --red-led-glow: rgba(239, 68, 68, 0.28);

  --amber-fg: #dfb25e;
  --amber-bg: rgba(223, 178, 94, 0.15);
  --amber-bg-hover: rgba(223, 178, 94, 0.24);
  --amber-led: #f59e0b;
  --amber-led-glow: rgba(245, 158, 11, 0.28);

  --violet-fg: #c297e6;
  --violet-bg: rgba(194, 151, 230, 0.15);

  /* Neutral Pill */
  --pill-neutral-bg: #232323;
  --pill-neutral-fg: #b5b5b5;

  /* Syntax Highlighting (aligned with semantic families) */
  --editor-selection: rgba(255, 255, 255, 0.14);
  --syn-comment: #6b6b6b;
  --syn-keyword: var(--violet-fg);   /* #c297e6 */
  --syn-string: var(--green-fg);     /* #5ec48e */
  --syn-number: #d89b6a;
  --syn-constant: #d89b6a;
  --syn-function: #7db0d4;
  --syn-type: var(--amber-fg);       /* #dfb25e */
  --syn-decorator: var(--red-fg);    /* #e07b81 */
  --syn-property: #a6c4d4;
  --syn-operator: #9a9a9a;

  /* Diff Highlighting */
  --diff-add-bg: rgba(94, 196, 142, 0.08);
  --diff-add-num: rgba(94, 196, 142, 0.14);
  --diff-del-bg: rgba(224, 123, 129, 0.09);
  --diff-del-num: rgba(224, 123, 129, 0.16);
  --diff-empty-bg: rgba(255, 255, 255, 0.015);

  /* Scrollbars & Elevation */
  --scrollbar-thumb: #2b2b2b;
  --scrollbar-thumb-hover: #424242;
  --scrollbar-thumb-active: #575757;
  --shadow-modal: 0 24px 60px rgba(0, 0, 0, 0.72);
  --shadow-float: 0 12px 32px rgba(0, 0, 0, 0.6);
}
```

### 2.2 Light Theme (`[data-theme='light']` — Mild macOS-Inspired Grayscale + Saturated Accents)

```css
[data-theme='light'] {
  --bg-canvas: #ebebeb;
  --bg-surface: #f2f2f2;
  --bg-elevated: #e6e6e6;
  --bg-hover: #dedede;
  --bg-active: #d4d4d4;
  --bg-code: #f5f5f5;
  --bg-gutter: #ededed;

  --border-subtle: #d6d6d6;
  --border-strong: #bdbdbd;
  --border-focus: #4a4a4a;
  --tree-guide: #c8c8c8;
  --tree-guide-active: #8a8a8a;

  --text-primary: #171717;
  --text-secondary: #525252;
  --text-muted: #707070;

  --accent-primary: #171717;
  --accent-primary-hover: #2b2b2b;
  --accent-primary-text: #f5f5f5;
  --accent-indicator: #171717;

  --green-fg: #058a4b;
  --green-bg: rgba(5, 138, 75, 0.14);
  --green-bg-hover: rgba(5, 138, 75, 0.22);
  --green-solid: #0c8f51;
  --green-solid-hover: #097843;
  --green-led: #10b95a;
  --green-led-glow: rgba(16, 185, 90, 0.28);

  --red-fg: #d92638;
  --red-bg: rgba(217, 38, 56, 0.13);
  --red-bg-hover: rgba(217, 38, 56, 0.21);
  --red-led: #ef233c;
  --red-led-glow: rgba(239, 35, 60, 0.28);

  --amber-fg: #b86200;
  --amber-bg: rgba(184, 98, 0, 0.14);
  --amber-bg-hover: rgba(184, 98, 0, 0.22);
  --amber-led: #f59e0b;
  --amber-led-glow: rgba(245, 158, 11, 0.3);

  --violet-fg: #7e22ce;
  --violet-bg: rgba(126, 34, 206, 0.13);

  --pill-neutral-bg: #e2e2e2;
  --pill-neutral-fg: #454545;

  --editor-selection: rgba(0, 0, 0, 0.12);
  --syn-comment: #767676;
  --syn-keyword: var(--violet-fg);
  --syn-string: var(--green-fg);
  --syn-number: #c2410c;
  --syn-constant: #c2410c;
  --syn-function: #0369a1;
  --syn-type: var(--amber-fg);
  --syn-decorator: var(--red-fg);
  --syn-property: #0f766e;
  --syn-operator: #595959;

  --diff-add-bg: rgba(5, 138, 75, 0.1);
  --diff-add-num: rgba(5, 138, 75, 0.18);
  --diff-del-bg: rgba(217, 38, 56, 0.1);
  --diff-del-num: rgba(217, 38, 56, 0.18);
  --diff-empty-bg: rgba(0, 0, 0, 0.03);

  --scrollbar-thumb: #c4c4c4;
  --scrollbar-thumb-hover: #a3a3a3;
  --scrollbar-thumb-active: #7d7d7d;
  --shadow-modal: 0 20px 48px rgba(0, 0, 0, 0.16);
  --shadow-float: 0 10px 28px rgba(0, 0, 0, 0.12);
}
```

---

## 3. Typography, Layout & Radius Scale

### 3.1 Font Families & Sizes
- **UI Sans:** `'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`
  - Base UI text: `13px` / `line-height: 1.5`
  - Catalog H1: `28px` / `line-height: 1.2` / `letter-spacing: -0.025em`
  - Card title / modal title: `15px` / `font-weight: 600`
  - Panel tabs & controls: `12px–12.5px` / `font-weight: 500`
  - Section eyebrows & headings: `11px` uppercase / `letter-spacing: 0.06em–0.08em` / `--text-muted`
- **Code & Technical Mono:** `'JetBrains Mono', ui-monospace, SFMono-Regular, monospace`
  - Editor & gutter: **`13px` / exact `21px` integer `line-height`** (prevents subpixel drift between gutter rows and code lines)
  - Diff table: `12.5px` / `1.55`
  - File tree filenames, tabs, terminal stdout/stderr: `12px`
  - Breadcrumb, status strip, telemetry chips, diff stats: `11px–11.5px`

### 3.2 Workspace Shell Geometry
| Region | Default Size | Min / Max | Notes |
| :--- | :--- | :--- | :--- |
| **Top IDE Header** | `48px` height | fixed | 3-zone flex bar (crumb left, sync + Code/Diff center, Run + Submit right) |
| **Left Sidebar** | `260px` width | `190px`–`440px` | Resizable via `4px` `.resizer-v`, collapsible via `Ctrl/Cmd+B` |
| **Panel Tab Bars** | `36px` height | fixed | Sidebar tabs, editor tab bar, console header |
| **Editor Line Gutter** | `50px` width | fixed | Right-aligned line numbers, full-width active row highlight |
| **Editor Status Strip** | `24px` height | fixed | `Ln X, Col Y · Language · UTF-8` + keyboard hint |
| **Bottom Console Drawer** | `245px` height | `36px` (collapsed) – `60vh` | Resizable via `4px` `.resizer-h`, collapsible |
| **Right Phase 2 Coach Slot** | `280px` width | fixed | Collapsed by default; reserved for Socratic Mentor / B2B Stakeholder |

### 3.3 Corner Radius Rules
- `0px` — Terminal `stderr`, console `.alert-banner` notices (flush, square, `2px` left rule)
- `4px` — Sync pill, tree rows, count/dirty badges, code chips
- `5px` — Semantic status/difficulty pills, metric chips, segmented buttons
- `6px` — Buttons, text inputs, selects, icon buttons, history rows
- `7px–10px` — Cards (`challenge-card`, `ast-card`, `modal-card`)
- Avoid `999px` pill styling on interactive buttons or toolbar badges (used only for circular status dots and scrollbar thumbs).

---

## 4. Component & Pattern Specifications

### 4.1 Action Buttons Hierarchy
| Class | Usage | Visual Treatment |
| :--- | :--- | :--- |
| `.btn-primary` | Catalog card CTA (`Open Workspace →`) | Solid monochrome (`--accent-primary` bg / `--accent-primary-text` fg) |
| `.btn-submit` | **`Submit`**, **`Confirm Submit`** | Solid muted emerald (`--green-solid`, white text, no border) |
| `.btn-secondary` | **`▶ Run Tests`**, **`Cancel`**, **`Reset Filters`** | Dark/light neutral surface (`--bg-elevated`, `--border-strong`, `--text-primary`) |
| `.btn-neutral` | **`Revert File`**, **`Reset to Baseline`** | Flat borderless neutral gray (`--bg-active`, `--text-secondary`) |
| `.btn-danger` | **`Revert All`** | Borderless soft red fill (`--red-bg` / `--red-fg`) |
| `.btn-warning` | **`Continue Editing (New Attempt)`** (console `Result` tab) | Borderless soft amber fill (`--amber-bg` / `--amber-fg`) |
| `.btn-ghost` | Low-emphasis dismiss/secondary links | Transparent bg, `--bg-hover` on hover |
| `.icon-btn` | Sidebar toggle, theme toggle, modal close, coach slot | `28×28px`, `1px solid var(--border-subtle)` |

*Disabled state:* `opacity: 0.45; cursor: not-allowed;` across all button variants.

### 4.2 Pills & Badges (Borderless Tinted)
- Height `21px`, `padding: 0 8px`, `border-radius: 5px`, `font-size: 10.5px`, `font-weight: 600`, `border: none`:
  - `EASY` / `PASSED` → `--green-bg` + `--green-fg`
  - `MEDIUM` / `TIME_LIMIT_EXCEEDED` / `64 KB TRUNCATED` → `--amber-bg` + `--amber-fg`
  - `HARD` / `FAILED` / `AST_VIOLATION` / `MEMORY_LIMIT_EXCEEDED` → `--red-bg` + `--red-fg`
  - `STAFF` → `--violet-bg` + `--violet-fg`
  - `Python` / `C++20` / `READY` / `SUBMITTED` / `Read-Only Lock` → `--pill-neutral-bg` + `--pill-neutral-fg`

### 4.3 Sync Status Pill (Top Toolbar)
- Neutral container (`height: 26px`, `--bg-elevated`, `1px solid var(--border-subtle)`, `--text-primary` text) across **all** states.
- `6px` circular `.sync-dot` with tight `3px` glow:
  - `idle` (`Synced · Baseline`) & `synced` (`Synced · N B`) → `--green-led`
  - `pending` (`Unsaved edits…`) → `--amber-led`
  - `syncing` (`Syncing patch…`) → `--amber-led` + `pulse` animation (`0.8s`)
  - `error` (`Sync failed — retry on Run`) → `--red-led`

### 4.4 File Explorer with Directory Depth Break Lines
- **Row geometry:** `height: 26px`, `margin: 0`, `padding: 0 8px`, `border-radius: 4px`. Zero vertical gap between sibling rows inside a directory so guide lines connect seamlessly.
- **Depth Guide Alignment Formula:**
  - Each parent folder caret (`.tree-caret`) is `14px` wide (center at `+7px`).
  - Each nesting level emits a `16px`-wide `.tree-guide` column before `.tree-item-content`, with vertical line `::before` at `left: 7px` (`1px` wide, `--tree-guide`, sharpening to `--tree-guide-active` on `.file-tree:hover` or `.tree-row.active`).
  - Ancestor columns `0 .. depth - 2`: continuous vertical rail if that ancestor has subsequent siblings, or `.guide-empty` if it was the last sibling.
  - Current level column `depth - 1`: `.guide-branch` draws horizontal tick `::after` (`left: 7px; top: 50%; width: 7px; height: 1px;`). If last child, `.guide-last::before` terminates cleanly at `height: calc(50% + 1px)` (avoids 1px corner gaps).
  - Root-level files (`depth === 0`) include a `14px` `.tree-file-spacer` so names align with root folder names.
  - Between top-level directory blocks (at `depth === 0`), insert a `1px` `.tree-root-break` divider (`margin: 5px 8px; background: var(--border-subtle)`).
- **Sidebar Footer:**
  - Git-style diff summary: `<span class="stat-add">+N</span> <span class="stat-del">-M</span> · K files` (`--green-fg` / `--red-fg`, `font-weight: 600`) or `No local changes`.
  - Equal-width actions: `Revert File` (`.btn-neutral`) + `Revert All` (`.btn-danger`).

### 4.5 Editor, Active Line Gutter & Monaco Theme Mapping (`apps/web`)
- **Active Line Highlighting:** Clicking or moving the cursor highlights the active line number across the full `50px` gutter width (`background: var(--bg-hover); color: var(--text-primary); font-weight: 500;`).
- **Monaco Editor Production Options (`apps/web`):**
  - Configure `fontFamily: "'JetBrains Mono', monospace"`, `fontSize: 13`, `lineHeight: 21`, `tabSize: 4`, `renderLineHighlight: 'gutter'` (or `'all'` with subtle `#161616` line highlight), `minimap: { enabled: false }`, `scrollBeyondLastLine: false`, `scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 }`.
  - Define custom Monaco themes (`codeforge-dark` & `codeforge-light`) mapped 1:1 from Section 2 tokens:
    - `editor.background`: `#0d0d0d` (dark) / `#f5f5f5` (light)
    - `editorGutter.background`: `#111111` / `#ededed`
    - `editorLineNumber.foreground`: `#737373` / `#707070`
    - `editorLineNumber.activeForeground`: `#ededed` / `#171717`
    - `editor.selectionBackground`: `#ffffff24` / `#0000001f`
    - Token colors: `comment` → `--syn-comment`, `keyword` → `--syn-keyword`, `string` → `--syn-string`, `number`/`constant` → `--syn-number`, `entity.name.function` → `--syn-function`, `type`/`class` → `--syn-type`, `meta.decorator`/`preprocessor` → `--syn-decorator`, `variable`/`property` → `--syn-property`, `operator` → `--syn-operator`.
- **Read-Only Protection Banner:** Flat `--bg-elevated` strip with `2px` left amber rule (`--amber-fg`) for `banned_paths` files (e.g., `pyproject.toml`, `CMakeLists.txt`) or submitted sessions.

### 4.6 Custom Slim Scrollbars
- Apply to editor, diff table, file explorer, brief panel, console body, and tab strip:
  - Firefox: `scrollbar-width: thin; scrollbar-color: var(--scrollbar-thumb) transparent;`
  - WebKit: `10px` (editor/diff/console), `8px` (tree/brief), `4px` (tabs); transparent track & corner; rounded thumb (`--scrollbar-thumb` → `--scrollbar-thumb-hover` → `--scrollbar-thumb-active`) with `2px solid transparent; background-clip: padding-box` inset breathing room (and `border: none` on the `4px` horizontal tab bar).

### 4.7 Bottom Console & Telemetry Drawer
- **Header:** Verdict pill + `passed · failed · exit` summary + mono metric chips (`RAM`, `CPU`, optional `64 KB TRUNCATED` pill) on the left; `Test Output` / `AST Audit` / `Result` / `History` tabs + collapse button on the right.
- **Test Output Tab:** Raw monospace `stdout` (`--text-primary`), followed by flat square `stderr` (`border-radius: 0; border-left: 2px solid var(--red-fg); background: transparent; color: var(--red-fg)`).
- **Console Error Banners (`429`, `503`, `AST Violation`):** `role="alert"`, square (`border-radius: 0`), `--bg-surface`, `2px` left rule (`--amber-fg` for warn/rate-limit/pool-busy, `--red-fg` for AST violation).
- **AST Audit Tab:** Responsive 3-card summary grid (`Modified Functions`, `Modified Classes`, `Complexity Δ` & `LOC Δ`) + colorized comment-stripped diff preview.
- **Result Tab (Zero Layout Shift):** Hosts the post-submission verdict row (`border-radius: 0`, `2px` green/red left rule, `Read-Only Lock` neutral pill), deterministic test/telemetry/patch summary cards, and two recovery actions — **`Continue Editing (New Attempt)`** (`.btn-warning`, branches a fresh active session pre-seeded with the user's submitted patch & tabs) and **`Reset to Baseline`** (`.btn-neutral`, starts fresh from pristine repository files) — avoiding any top banner that shifts the IDE vertically.
- **History Tab:** Clickable run rows displaying verdict pill, mode (`Public Run` vs `Submit (Public + Hidden)`), test counts, timestamp, and peak RAM; clicking reloads that run into `Test Output`.

### 4.8 Keyboard Shortcuts & Accessibility Invariants
- `Ctrl/Cmd + Enter` — Run Public Tests
- `Ctrl/Cmd + B` — Toggle Left Sidebar
- `Esc` — Close open modal (zero side effects on cancel)
- Required ARIA semantics: `role="tree"` / `role="treeitem"` (`aria-expanded`, `aria-selected`), `role="tablist"` / `role="tab"`, `role="dialog"` (`aria-modal="true"`), `role="alert"` on errors, `role="status"` (`aria-live="polite"`) on sync/verdict banners.
- Every view must cover **Loading** (shimmer skeleton), **Empty** (`0` filter results, `0` diff edits, `0` runs), **Error** (`429`, `503`, sync error, AST violation), and **Read-Only** (`banned_paths`, `SUBMITTED`) states.

---

## 5. Living Visual Reference

To inspect the approved prototype interactively at any time:

```bash
python3 -m http.server 4173 --directory prototype-ui
```

Files:
- [prototype-ui/index.html](file:///home/dave/CodeForge-fast/prototype-ui/index.html)
- [prototype-ui/styles.css](file:///home/dave/CodeForge-fast/prototype-ui/styles.css)
- [prototype-ui/syntax-highlighter.js](file:///home/dave/CodeForge-fast/prototype-ui/syntax-highlighter.js)
- [prototype-ui/diff-engine.js](file:///home/dave/CodeForge-fast/prototype-ui/diff-engine.js)
- [prototype-ui/app.js](file:///home/dave/CodeForge-fast/prototype-ui/app.js)
- [prototype-ui/mock-data.js](file:///home/dave/CodeForge-fast/prototype-ui/mock-data.js)
