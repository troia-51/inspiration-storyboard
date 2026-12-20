# Multi-surface journeys

Cross-cutting flows spanning multiple panels, modes, or persistence layers. Read the linked feature files first for per-surface selectors, then sequence these journeys.

## Sub-features

- overlay-exclusivity-and-escape: only one overlay (`evidence`, `note`, `inbox`, `new-board`) is active (`data-overlay`); `Esc` unwinds Lightbox -> Inspector/Drawer -> Inbox/New Board -> Delete confirm -> Active tab/eraser drag -> Connect -> Tool reset.
- capture-to-public-pipeline: capture/upload into Inbox -> `Pin` to board -> annotate (stamp/rating/note/curve/sketch) -> toggle `public` -> `npm run build` -> verify desktop `PUBLIC` and mobile `MobileStream`.
- cross-action-undo-stack: `⌘Z` reverses the latest per-board deletion (board, source card, note, connection) or sketch add/erase in order without cross-board leakage.
- web-obsidian-parity: board edits, ratings, hand-drawn arrows, and Rubber Hose controls behave identically under `/__local/*` Web client and `VaultAdapter` `.storyboard.md`.

## How to get to it (user POV)

Work normally across surfaces: open Inbox (`I`), pin an item, open its `EvidenceDrawer` (press `1`/`2`/`3`, clip a quote, add `+ Margin Note`), open the created note in `NoteInspector` (click `Linked card →` to jump back), sketch and erase (`P`/`E`), delete and press `⌘Z`, switch boards, and build for `PUBLIC` desktop/mobile or Obsidian.

## Driving it with Playwright & Vitest

```bash
npm test                                  # full 27-file Vitest regression suite
npm run build && npm run verify           # full local desktop + public desktop + public mobile Chrome sweep
npm run build:obsidian                    # verify Obsidian offline CJS bundle & CSS scope build cleanly
```

- Overlay precedence: open `EvidenceDrawer` -> open image lightbox -> press `Esc` (only lightbox closes) -> press `Esc` (drawer closes) -> verify `[data-overlay="none"]`.
- Focus & multi-pane safety: in `obsidianPlugin-blindspots.test.ts` and `round15-ux-polish.test.ts`, confirm shortcuts (`⌘N`, `⌘Z`, `I`, `Space`, `Esc`) and `⌘V` paste never fire when focus sits in a sibling pane outside `.sb-app-shell`.
- Publish isolation: verify a draft board + Inbox item added in local mode never leak into `dist/public-data.json` or `dist/content/assets/`.

## Gotchas

- `npm run verify` only drives the Web App (`vite dev` and `vite preview`); it does NOT launch Obsidian Electron. Report live Obsidian desktop checks separately when plugin code changes.
- Manual / unreachable gaps to name explicitly when relevant: live Obsidian desktop host clicks/ribbon/commands, real OS native file drops onto the window, and live third-party X/Pinterest/GitHub network scraping.
- Switching boards while an overlay is open closes `evidence`/`note`/`new-board` and clears `connectFromId`; only `inbox` can opt into `keepDrawer: true`.
- After deleting a node or connection, focus is explicitly moved to `.sb-app-shell` so an immediate `⌘Z` works; if a change removes that focus handoff, keyboard undo silently stops working.
