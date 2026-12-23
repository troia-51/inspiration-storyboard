# Multi-surface journeys & cross-cutting guardrails

Cross-cutting flows spanning overlays, undo/redo, persistence, dual-host parity, static architecture guardrails, render-isolation/perf suites, and invariant fuzzing. Read the linked feature files first for per-surface selectors.

## Sub-features

- overlay-exclusivity-and-escape: single active overlay (`evidence`, `note`, `inbox`, `new-board`, or `none`) via `data-overlay` (`src/core/workspaceOverlay.ts`). Exact `Esc` precedence in `App.tsx`: `BoardContextMenu` (`.sb-hose-ctx-menu`) -> `NoteInspector` (self-handled) -> `ImageLightbox` (closes before `EvidenceDrawer`) -> blur active text input (except `new-board`) -> cancel active tab drag (`cancelActiveTabDragRef`) -> `ESCAPE` closes active overlay (`EvidenceDrawer` / `Inbox` / `new-board`) -> when `overlay.kind === 'none'`, cancel active Lasso selection (`cancelLassoSelection`) or Eraser sweep (`cancelEraserDrag`) -> clear `connectFrom` -> reset tool to Select (`V`).
- capture-to-public-pipeline: capture/upload into Inbox (`I`) -> drag or `Pin` to board -> annotate (plunger/rating/notes/solid or dashed edges/sketches/free text/lasso) -> `Mark Public` in `.sb-hose-ctx-menu` -> `npm run build` -> verify `dist/public-data.json` + desktop read-only & `<768px` `MobileStream`.
- unified-per-board-undo-redo: `⌘Z` and `⌘⇧Z` (`Ctrl+Shift+Z` / `Ctrl+Y`) unify `board-delta` (moves, edits, lasso, shape resize, edge style), `stroke-op`, `inbox-demote` (peel back to Inbox), `board-delete` (board Trash), and `board-snapshot` (`src/core/undoHistory.ts`, `useBoardUndoRedo.ts`), with peer-conflict protection (`Undo blocked · board changed` / `Partial restore`) and bounded memory (`MAX_UNDO_HISTORY = 50`, `MAX_UNDO_RETAINED_ROWS = 45_000`).
- web-obsidian-parity-and-isolation: edits, ratings, dashed/hand-drawn arrows, free text, lasso, and Rubber Hose controls share the same UI across `/__local/*` and `VaultAdapter` `.storyboard.md`, while `registerWorkspaceShell` / `isEventOwnedByShell` isolate split Obsidian panes.
- guardrails-perf-and-fuzz: static cycle/layer/file-size ratchets (`tests/architectureGuardrails.test.ts`), React zero-rerender drag/draw/resize isolation (`tests/renderIsolationPerf.test.tsx`, `tests/deckSwipePerf.test.ts`), large-board complexity (`tests/wave6-large-board-complexity.test.tsx`), standalone CPU microbenchmarks (`tests/core-performance.bench.ts`), deterministic property suites (`tests/all-bugs-property.test.ts`, `tests/implicit-invariants.test.ts`), and isolated Playwright monkey + ddmin fuzzing (`scripts/bombadil-fuzz.mjs`).

## How to get to it (user POV)

Work continuously across surfaces: open Inbox (`I`), upload or capture an item, drag/pin it to the canvas, open `EvidenceDrawer` (`1`/`2`/`3`, lightbox + `Esc`, clip a quote, add `+ Margin Note`), inspect the note in `NoteInspector` (jump via `Linked card →`), draw/resize a rounded rect (`R`), add free text (`T`), lasso-move a group (`S`), peel a card back to Inbox, press `⌘Z` / `⌘⇧Z`, switch boards, and verify fresh `PUBLIC` desktop/mobile and Obsidian builds.

## Driving it with Playwright & Vitest

```bash
# Full 72-file Vitest regression suite (guardrails, Wave 1-6, property, perf, Obsidian)
npm test

# Cross-cutting guardrails, perf, undo/canvas safety & property slice
npm test -- tests/architectureGuardrails.test.ts tests/renderIsolationPerf.test.tsx tests/deckSwipePerf.test.ts tests/wave1-undo-safety.test.tsx tests/wave5-canvas-and-callbacks.test.tsx tests/wave6-large-board-complexity.test.tsx tests/all-bugs-property.test.ts tests/workspaceEvents.test.ts tests/workspaceOverlay.test.ts

# Fresh dual-target build + full isolated live harness (local, public, obsidian, bench)
npm run build:all && node .agents/skills/verify-storyboard/scripts/verify-live.mjs --mode=all

# Isolated Playwright invariant fuzz smoke (runs in temp copy; never touches repo content/)
node scripts/bombadil-fuzz.mjs --seeds 2 --steps 60 --artifact-dir /tmp/sb-bombadil
```

- Overlay & focus handoff: open `EvidenceDrawer` -> open `[data-image-lightbox]` -> `Esc` closes only lightbox -> `Esc` closes drawer (`[data-overlay="none"]`). Peel a source card back to Inbox -> immediate `⌘Z` then `⌘⇧Z` verifies `.sb-app-shell` focus handoff restores and re-demotes cleanly.
- Publish isolation: confirm draft boards, `vaultLink` cards, and `content/inbox.json` never leak into `dist/public-data.json` or `dist/content/assets/`.

## Gotchas

- `npm test` runs 72 Vitest files (`tests/*.test.{ts,tsx}`); `tests/core-performance.bench.ts` is a standalone esbuild+Node NDJSON benchmark invoked via `verify-live.mjs --mode=bench`.
- Manual / `verified-unreachable` boundaries to report explicitly when relevant: live Obsidian Electron host clicks/ribbon/commands/split-pane IME, OS-native file drops onto the window, live third-party X/Pinterest/GitHub/Granola network fetches, and real multi-device Obsidian Sync conflict timing.
- Switching boards while an overlay is open closes `evidence`/`note`/`new-board` and clears `connectFromId`; only `inbox` can opt into `keepDrawer: true`.
- `removeNode`, `returnCardToInbox`, and `onDeleteConnection` explicitly move focus to `.sb-app-shell` so immediate `⌘Z` works (`onDeleteFreeText` relies on canvas/shell already holding focus); losing that handoff breaks keyboard undo.
