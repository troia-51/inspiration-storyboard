# Workspace navigation (Wavy Hose Nav)

Left-center floating **Wavy Hose Navigation** (`aside.sb-hose-nav-overlay` via `src/components/WavyHoseNav.tsx` and `src/components/nav/*`): multi-project carousel & Arc pips, workspace rename, vertical board stations, drag/`Alt+Arrow` reorder, `#board=` hash sync, `+ New board` popover, and per-board `.sb-hose-ctx-menu`.

## Sub-features

- project-carousel-and-pips: groups boards into `ProjectGroup`s (`'.'` default + `'./<Name>'` subfolders via `src/core/projects.ts`) inside a compositor-driven horizontal `scroll-snap-type: x mandatory` carousel (`useProjectCarouselScroll`) with eager midpoint hysteresis, empty-space mouse drag, and `.sb-arc-pip-btn` continuous-width pips; adapters with `createProject` (Obsidian) expose `+ project` (`.sb-arc-add-proj` -> `.sb-new-project-form`).
- workspace-rename: default project header (`WorkspaceTitleEditor`) renders `button.sb-title-trigger[aria-label="Rename workspace"]` -> `input.sb-title-input[aria-label="Workspace title"]` in local mode (`Enter`/blur commits via `PUT /__local/site` or adapter `saveSite`, `Esc` cancels, syncs `document.title` when `!disableHashSync`).
- board-stations-and-hash: vertical stations (`button.sb-board-tab.sb-wavy-station[data-board-tab-slug]`) switch active board (`aria-current="page"`); `#board=<slug>` deep-links select the opening board when `!disableHashSync`.
- board-tab-reorder: in local mode (`>1` board in project), dragging a station `>=6px` (`useBoardTabDrag`, vertical/horizontal axis detection) or pressing `Alt+ArrowLeft`/`Alt+ArrowRight` reorders boards and persists `boardOrder` (first board opens by default).
- create-board-popover: `+ New board` station (`aria-label="New board"` on active project) opens `.sb-new-board-pop` (`input[aria-label="New board title"]` + `Create draft` on web / `Create board` when `supportsPublishToggle === false`), creating a `published: false` board (`POST /__local/boards` returns `201`).
- board-context-menu: right-clicking a station, pressing `Shift+F10`, or clicking `.sb-station-more` (`⋯`) opens `.sb-hose-ctx-menu` (`BoardContextMenu`): file path header, **Rename board…** (`aria-label="Rename board"`), **Open as Markdown** (`adapter.openAsMarkdown`), **Reveal in Vault** (`adapter.revealBoardInVault`), **Move to Project…** (`adapter.moveBoardToProject` when `>1` project), **Move to Draft / Mark Public** (drafts show inline `<em class="sb-draft-tag">draft</em>`), and two-step **Move board to Trash** -> **Click again to confirm Trash** (`.sb-hose-ctx-btn.is-danger.is-armed`; disabled as `Keep at least one board` when `totalBoardCount <= 1`; `⌘Z` restores).
- single-file-and-mobile-omission: omitted completely on mobile (`<768px`, replaced by `MobileStream`) and in Obsidian single-file mode (`singleFileMode={true}`).

## How to get to it (user POV)

Visible on desktop (`>=768px`, multi-board mode) on the left-center edge (`176px` wide on desktop, `158px` at `<=820px`). Click the workspace title to rename, swipe/drag or click Arc pips to switch projects, click stations to switch boards, drag or press `Alt+←`/`Alt+→` to reorder, click `+ New board` to create a draft, or right-click / click `⋯` on any station for publish, rename, move, Markdown, reveal, or Trash actions.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/boardOrder.test.ts tests/boardUrlHash.test.ts tests/boardSwitchCache.test.ts tests/round12-blindspots.test.ts tests/round22-projects-wavy-hose-vault-links.test.ts tests/round23-blindspots.test.ts tests/undoAndDelete.test.ts tests/obsidianTooltipSingleSource.test.tsx
node scripts/prove-it-ui.mjs http://127.0.0.1:5174/ /tmp/sb-prove-it
node .agents/skills/verify-storyboard/scripts/verify-live.mjs --mode=local
```

- Rename: click `button[aria-label="Rename workspace"]`, fill `textbox[aria-label="Workspace title"]`, press `Enter`, await `PUT /__local/site` (`200`), reload, and assert `.sb-hose-proj-head .sb-title-text` and `document.title`.
- Create / publish / rename / trash / undo: click `button[aria-label="New board"]`, submit `Create draft board` (await `POST /__local/boards` `201`), assert `.sb-draft-tag`, right-click station -> `Mark Public` (assert `.sb-draft-tag` detaches), `Rename board` (note: accessible name has no ellipsis) -> `Save`, then `Move board to Trash` -> `.sb-hose-ctx-btn.is-danger.is-armed` -> press `⌘Z` to confirm restoration.
- Reorder: drag `[data-board-tab-slug]` `>=6px` vertically past sibling midpoint or press `Alt+ArrowLeft`, await `PUT /__local/site`, reload bare `/`, and assert moved slug is active first.

## Gotchas

- Legacy `.sb-topbar`, `.sb-ws-title`, `.sb-pub-toggle`, `.sb-mode-pill`, and top-bar `MD` / `Delete?` controls no longer exist; do not assert them.
- `BoardContextMenu` item `"Rename board…"` has `aria-label="Rename board"` (without ellipsis), so `getByRole('menuitem', { name: 'Rename board' })` matches it.
- IME composition guards `Enter`/`Esc`/blur in `WorkspaceTitleEditor`; tab drags suppress the trailing click via `suppressedTabClickSlugRef`.
- Armed Trash confirmation automatically disarms on `Esc`, menu close, or project carousel swipe; `Esc` respects `isEventOwnedByShell` so sibling Obsidian panes are unaffected.
- In Obsidian (`embedded`), nav/project controls use `aria-labelledby` (not `aria-label` on containers) to prevent duplicate native tooltips.
