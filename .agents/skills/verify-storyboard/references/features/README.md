# Inspiration Storyboard feature map

Behavior-level inventory of **Inspiration Storyboard** (Vite + React local/public Web App and Obsidian `.storyboard.md` plugin). Agents open only the file(s) matching the change to decide what to drive and what evidence counts. Humans use it as a regression checklist.

## Baseline preconditions

- Node.js 22.18+ with dependencies installed (`npm install`).
- Fresh build before testing static preview or Obsidian: run `npm run build` before `vite preview` / `npm run verify`; run `npm run build:obsidian` before Vault checks.
- Do not edit `content/` concurrently while `npm run verify` runs (it backs up and restores `content/boards/agent-spec-debate.json` and `content/site.json`).
- Keep `DESIGN.md` visual constraints intact (no removed chrome `.sb-minimap-box`, `.sb-corner-orb`, `.sb-studio-drawer`; 100% English UI).
- Prefer ARIA roles/names and `data-*` attributes over visual class names. Wait on observable DOM/network states rather than fixed sleeps.
- Never invoke React/store internals via `eval` as proof; drive real clicks, pointer drags, keyboard shortcuts, and reload round-trips.
- Real Obsidian desktop host clicks, OS clipboard/file drops, and live third-party X/Pinterest endpoints are manual unless covered by a documented test boundary.

## Proof and skip reporting

For any fix or feature, the matching feature file defines the coverage set. If a change spans overlays, undo, shortcuts, or Web ↔ Obsidian parity, also read [`multi-surface-journeys.md`](multi-surface-journeys.md).

- Exercise every reachable entry point, mode (`local`, `public`, `obsidian`), and affected success, cancel, error, empty, and persistence paths.
- Pair verification with `prove-it`: run targeted Vitest tests, capture Playwright screenshots + zero console/page errors + text-overflow measurements for UI changes, and report using `prove-it`'s 4-line summary.
- Mocks count only at the true external boundary (e.g., `requestUrl` / `fetch` for third-party hosts, or `ObsidianVaultHost` for unit-testing `VaultAdapter`). They do not substitute for real DOM, Vite build, or `build:obsidian` checks.
- When a path is unreachable, name it, state whether Obsidian host, OS input, or external network blocks it, and verify the closest real path that remains.

## Full sweep

Walk this map top to bottom for a broad regression, finishing with `multi-surface-journeys.md`. Keep each file ~30–40 lines, behavior-level, and updated in the same change whenever behavior, selectors, or gotchas shift.

## Workspace & canvas

- [workspace-topbar](workspace-topbar.md): Studio File Bar — workspace rename, board tabs, drag/keyboard reorder, `#board=` hash, create/delete board, `public`/`draft` & `MD` toggles.
- [canvas-camera-and-cards](canvas-camera-and-cards.md): Infinite dot-grid canvas, camera pan/zoom/focus, full-card drag, drag-onto-parent auto-linking, manual curves, stamps, delete/undo, Rubber Hose reactions.
- [sketch-and-eraser](sketch-and-eraser.md): Excalidraw-style pen, ellipse, box, arrow, 4 curated inks, segment-collision eraser with ghost preview, `Alt` restore, two-stage `Esc`, and undo/redo.
- [canvas-free-text](canvas-free-text.md): Borderless Excalidraw-style floating text (`T` / `A` icon), Chinese IME safety, 4-corner font-size scaling, move/double-click/delete, `⌘Z`/`⌘⇧Z` undo/redo, and `.storyboard.md` round-trip.
- [canvas-lasso](canvas-lasso.md) covers `S` selection, batch moves of cards, pinned cards, notes and free text, live Connect routing, cancellation, undo/redo and Markdown persistence.

## Readers & notes

- [evidence-drawer](evidence-drawer.md): 3-card Riso Zine Index Fan (`source`/`ai`/`cuts`), deck shortcuts, zoom & lightbox, quote clipping with ink burst, legal pad filing, 5-star `<hose-rating>`.
- [note-inspector](note-inspector.md): Focused Note Inspector for pink margin notes (live edit) and lavender AI reads (read-only + commentary edit), linked card jump, locate on board, zoom.

## Capture & publishing

- [inbox-and-capture](inbox-and-capture.md): Manila Folder private Inbox (`I`), URL capture (X/GitHub/Pinterest), image upload + caption, global `⌘V` paste, Pin to board, delete.
- [public-build-and-mobile](public-build-and-mobile.md): Static Vercel build (`dist/public-data.json` + pruned assets), private draft/inbox stripping, desktop read-only mode, mobile `< 768px` `MobileStream`.

## Obsidian plugin & persistence

- [obsidian-view-and-commands](obsidian-view-and-commands.md): Ribbon & commands, `.storyboard.md` auto-intercept, Markdown toggle button, settings tab, offline fonts/Rubber Hose, `.sb-obsidian-root` CSS scope.
- [obsidian-vault-storage](obsidian-vault-storage.md): `.storyboard.md` lossless serialization, `VaultAdapter` queues & 3-way merge, conflict/corrupt recovery screen, Obsidian URL/image fetcher, vault installer.

## Multi-surface journeys

- [multi-surface-journeys](multi-surface-journeys.md): Overlay exclusivity & `Esc` stack, Capture-to-Public pipeline, Web ↔ Obsidian parity, cross-action `⌘Z` undo, and explicit manual gaps.

## Entry contract

Every feature file uses the same four H2s:

1. `Sub-features`
2. `How to get to it (user POV)`
3. `Driving it with Playwright & Vitest`
4. `Gotchas`
