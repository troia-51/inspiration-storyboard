# Inspiration Storyboard feature map

Behavior-level inventory of **Inspiration Storyboard** (Vite + React local/public Web App and Obsidian `.storyboard.md` plugin). Agents open only the file(s) matching the change to decide what to drive and what evidence counts. Humans use it as a regression checklist.

## Baseline preconditions

- Node.js 22.18+ with dependencies installed (`npm install`).
- Fresh build before testing static preview or Obsidian: run `npm run build` (or `npm run build:all`) before `vite preview`, and `npm run build:obsidian` before Vault checks.
- Keep `DESIGN.md` visual constraints intact (no removed chrome `.sb-minimap-box`, `.sb-corner-orb`, `.sb-studio-drawer`; 100% English UI) and `AGENTS.md` architecture/vault guardrails green (`tests/architectureGuardrails.test.ts`).
- Prefer ARIA roles/names and `data-*` attributes over visual class names. Wait on observable DOM/network states rather than fixed sleeps.
- Protect `content/` with backup/restore (or use `node .agents/skills/verify-storyboard/scripts/verify-live.mjs`) and never touch `/Users/troia/Haku & Troia 🧠` from dev branches or with `--force-boards`.
- Real Obsidian desktop host clicks, OS-native clipboard/file drops, and live third-party X/Pinterest/GitHub/Granola endpoints are manual unless covered by a documented test boundary.

## Proof and skip reporting

For any fix or feature, the matching feature file defines the coverage set. If a change spans overlays, undo/redo, shortcuts, render isolation, or Web ↔ Obsidian parity, also read [`multi-surface-journeys.md`](multi-surface-journeys.md).

- Exercise every reachable entry point, mode (`local`, `public`, `obsidian`), and affected success, cancel, error, empty, and persistence paths.
- Pair verification with `prove-it`: run targeted Vitest tests, capture real-Chrome Playwright checks + zero unexpected console/page errors + text-overflow measurements for UI changes, and report using `prove-it`'s 4-part summary.
- Mocks count only at the true external boundary (e.g., `requestUrl` / `fetch` for third-party hosts, or `ObsidianVaultHost` for unit-testing `VaultAdapter`). They do not substitute for real DOM, Vite build, or `build:obsidian` checks.
- When a path is unreachable, name it, state its concrete prerequisite (Obsidian Electron host, OS input, or live external network), and verify the closest real path that remains.

## Full sweep

Walk this map top to bottom for a broad regression, finishing with `multi-surface-journeys.md`. Keep each file concise (~35–55 lines), behavior-level, and updated in the same change whenever behavior, selectors, or gotchas shift.

## Workspace & canvas

- [workspace-topbar](workspace-topbar.md): Left-center `WavyHoseNav` — project carousel & Arc pips, workspace rename, board stations, drag/`Alt+Arrow` reorder, `#board=` hash, `+ New board` popover, and `.sb-hose-ctx-menu` (rename, Markdown, Reveal, Move to Project, publish/draft, two-step Trash + `⌘Z`).
- [canvas-camera-and-cards](canvas-camera-and-cards.md): Infinite dot-grid canvas (`src/components/canvas/*`), camera pan/zoom/focus, full-card drag, reparenting, highlight auto-pin, solid & dashed connector arrows (`A`/`⇧A`) + `28.5px` labels, tooltip-free peel corner, `NoteContextMenu`, and Wave 4 render isolation.
- [sketch-and-eraser](sketch-and-eraser.md): Excalidraw-style pen, ellipse, rounded rect + 8-way resize frame, bent/labeled arrow, 4 curated inks, segment-collision eraser with ghost preview, `Alt` restore, two-stage `Esc`, and undo/redo.
- [canvas-free-text](canvas-free-text.md): Borderless Excalidraw-style floating text (`T` / `A` icon), Chinese IME safety, 4-corner font-size scaling, move/double-click/delete, `⌘Z`/`⌘⇧Z` undo/redo, and `.storyboard.md` round-trip.
- [canvas-lasso](canvas-lasso.md): `S` freeform loop selection, atomic batch move of cards, pinned cards, notes, and free text, live Connect routing, cancellation, undo/redo, and Markdown persistence.

## Readers & notes

- [evidence-drawer](evidence-drawer.md): 3-card Riso Zine Index Fan (`source`/`ai`/`cuts`, `src/components/evidence/*`), trackpad/key riffle, rich article/GitHub/Granola blocks, silent auto-refresh, zoom & lightbox, `PRINCIPLE` quote clipping, legal-pad filing, `VerdictPlunger` auto-pin, and `<hose-rating>`.
- [note-inspector](note-inspector.md): Focused Note Inspector for pink margin notes (live edit, empty-state creation) and collaborator AI reads (read-only breakdown + explicit `Edit`/`Save`), `VerdictPlunger` auto-pin, linked card jump, locate on board, and zoom.

## Capture & publishing

- [inbox-and-capture](inbox-and-capture.md): Manila Folder private Inbox (`I`), rich URL capture (X/GitHub repo+blob+issue+PR/Blog/Granola/Pinterest/Obsidian links), image upload + caption, `⌘V` paste, drag-to-board & `Pin`, peel-to-demote, silent refetch endpoint, and 2-step delete.
- [public-build-and-mobile](public-build-and-mobile.md): Static production build (`dist/public-data.json` + pruned `dist/content/assets/`), draft/inbox/`vaultLink` stripping, desktop read-only mode, and mobile `< 768px` `MobileStream` with `#board=` deep-link.

## Obsidian plugin & persistence

- [obsidian-view-and-commands](obsidian-view-and-commands.md): Ribbon & 4 commands, `FileView` single-file mode, `setViewState`/`file-open`/`onLayoutReady` auto-interception, Markdown toggle (no persistent canvas header button), settings tab, single-source tooltips, Vault bridges, and offline CJS + scoped leaf-chrome CSS bundle.
- [obsidian-vault-storage](obsidian-vault-storage.md): Lossless `.storyboard.md` (`schema-version: 1`, `%%` Board Data, `## Linked Files`), `useBoardPersistence` + `hostQueues`, `boardMerge` 3-way merge, `TFile` identity & `boardLineage`, 4-layer hot cache, sync self-healing recovery, offline fetchers, and idempotent vault installer.

## Multi-surface journeys

- [multi-surface-journeys](multi-surface-journeys.md): Overlay exclusivity & `Esc` stack, Capture-to-Public pipeline, delta/stroke/demote `⌘Z`/`⌘⇧Z` undo/redo, Web ↔ Obsidian parity, architecture guardrails, perf/fuzz suites, and explicit manual gaps.

## Entry contract

Every feature file uses the same four H2s:

1. `Sub-features`
2. `How to get to it (user POV)`
3. `Driving it with Playwright & Vitest`
4. `Gotchas`
