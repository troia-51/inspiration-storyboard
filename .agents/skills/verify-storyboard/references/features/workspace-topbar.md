# Workspace top bar

Studio File Bar: workspace title rename, board switching, tab reordering, draft creation, visibility toggle, and board deletion.

## Sub-features

- workspace-rename: inline-edit workspace title in local mode; persists to `site.json` / plugin settings and syncs `document.title`.
- board-tabs-and-hash: switch active board via top-bar tabs or `#board=<slug>` deep link (disabled in Obsidian).
- board-tab-reorder: drag tabs (>=6px threshold) or press `Alt+ArrowLeft`/`Alt+ArrowRight` to reorder; first tab becomes default opening board.
- create-draft-board: `+` opens `.sb-new-board-pop` popover to create a private (`published: false`) board.
- visibility-toggle: `public`/`draft` button toggles `board.published` in local mode; public builds show static `PUBLIC` badge instead.
- delete-board-undo: two-step trash icon -> `Delete?` confirm (disabled when <=1 board); `⌘Z` restores the deleted board.
- obsidian-md-toggle: `MD` button appears only when `adapter.openAsMarkdown` is provided (Obsidian view).

## How to get to it (user POV)

Always visible at desktop (`>=768px`) in `.sb-topbar`. Click the title to rename (`Enter` commits, `Esc` cancels). Click tabs to switch, drag a tab or focus it and press `Alt+←`/`Alt+→` to reorder. Click `+` to create a draft, `public`/`draft` to toggle publish state, or the trash icon then `Delete?` (`×` or `Esc` cancels).

## Driving it with Playwright & Vitest

```bash
npm test -- tests/boardOrder.test.ts tests/round12-blindspots.test.ts tests/undoAndDelete.test.ts
npm run verify   # exercises workspace rename, tab drag reorder, reload persistence, PUBLIC isolation
```

- Rename: click `button[aria-label="Rename workspace"]`, fill `textbox[aria-label="Workspace title"]`, press `Enter`, await `PUT /__local/site` (200), reload and assert `.sb-ws-title` + `document.title`.
- Reorder: drag `[data-board-tab-slug]` past another tab's midpoint, await `PUT /__local/site`, reload and confirm `[data-board-tab-slug].is-active` matches the new first slug.
- Create/delete: click `button[aria-label="New board"]`, fill `input[aria-label="New board title"]`, submit `Create draft`; test `Delete board` -> `Delete?` -> `⌘Z` undo.

## Gotchas

- IME composition guards `Enter`/`Esc`/blur on the title input; do not assert commit while `isComposing` is true.
- Tab drag suppresses the trailing `click` via `suppressedTabClickSlugRef`; drags shorter than 6px count as normal clicks.
- In Obsidian (`embedded`), `<nav class="sb-board-tabs">` uses `aria-labelledby` instead of `aria-label` to suppress Obsidian's native hover tooltip.
- Board delete button is disabled (`Keep at least one board`) when only one board exists; confirm popover auto-clears on `Esc` or board switch.
