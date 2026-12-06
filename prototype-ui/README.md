# CodeForge Standalone UI Prototype

Pure, zero-build UI/UX prototype isolated from `apps/web`, `apps/api`, and `pnpm-workspace.yaml`.

## How to Preview

Serve locally (recommended):

```bash
python3 -m http.server 4173 --directory prototype-ui
```

Then open `http://localhost:4173` in your browser (or open `prototype-ui/index.html` directly via `file://`).

## What to Review

1. **Challenge Catalog:** Search, Language/Difficulty filters, B2C Training vs. B2B OA mode toggle, empty filter state.
2. **Multi-File Workspace:**
   - Resizable & collapsible Left Sidebar (`Files` tree with dirty dots & `🔒` read-only locks, plus `Brief` tab).
   - Multi-tab Code Editor with line-number gutter, `Tab` indentation, read-only banner (`pyproject.toml`), and live **Side-by-Side Diff** view.
   - Resizable & collapsible Bottom Console (`Test Output`, `AST Audit`, and clickable `History`) with cgroups RAM/CPU telemetry pills.
   - Submit Confirmation Modal and post-submit `SUBMITTED` read-only lock banner.
   - Optional Phase 2 Socratic Coach layout slot toggle (`◨` in top-right header) + Dark/Light theme toggle.
3. **UX Scenarios Bar (bottom-right):** One-click triggers for `Apply Canonical Fix`, `Public Pass`, `Hidden Fail (Leak)`, `AST Violation`, `Timeout (TLE)`, `OOM (MLE)`, `Rate Limit (429)`, `Pool Busy (503)`, `Sync Error`, `Loading Skeleton`, and `Reset Baseline Session`.

## Shortcuts

- `Ctrl/Cmd + Enter` — Run Public Tests
- `Ctrl/Cmd + B` — Toggle Left Sidebar
- `Tab` (inside editor) — Insert 4 spaces
- `Esc` — Close Submit Confirmation Modal
