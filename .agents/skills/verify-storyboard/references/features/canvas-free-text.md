# Canvas free text and undo/redo

Excalidraw-style borderless floating text tool (`T` / toolbar `A` icon, `CanvasTextLayer` + `useFreeTextController` + `src/core/freeText.ts`) backed by `board.texts`, separate from Margin Notes (`judgmentNotes`), with crosshair placement, immediate selection with 4-corner proportional font-size scaling, Chinese IME protection, and symmetric `⌘Z` / `⌘⇧Z` undo/redo.

## Sub-features

- free-text-creation: `T` or `Text tool` (`A`) switches cursor to `crosshair` (`+`) with zero `.sb-connect-banner`; clicking blank canvas centers the first line vertically on the click point, opens a borderless transparent inline editor (`[data-free-text-editor="true"]`) inside `.sb-world`, and immediately switches the toolbar back to Select (`V`).
- excalidraw-typing-and-ime: `Enter` inserts natural newlines; `⌘Enter`, `Ctrl+Enter`, `Esc`, or clicking blank canvas commits and immediately keeps `[data-free-text-id]` selected with all 4 `[data-resize-corner]` handles ready to drag in one motion (a second blank click deselects). Chinese IME composition (`compositionstart`/`compositionend`, `isComposing`, `keyCode === 229`, plus WebKit `<40ms` post-`compositionend` `Enter`/`Escape` guard) blocks premature commits, blurs, and single-key shortcuts.
- move-reedit-delete: drag selected text body in world space (`cursor: move` / `grabbing`) to reposition; double-click or press `Enter` while selected to re-edit (clearing all text deletes the item); press `Backspace`/`Delete` to remove. Also participates in Lasso batch selection (`batchOffset`, `data-lasso-selected="true"`).
- four-corner-font-resize: dragging any corner handle (`[data-resize-corner="nw|ne|sw|se"]`) scales `fontSize` (`10..320`) proportionally using grab-offset-compensated diagonal projection while anchoring the opposite corner (or center when holding `Alt`/`Option`) and locking the diagonal resize cursor on `.sb-app-shell[data-free-text-gesture-cursor]`.
- symmetric-undo-redo: add, move, resize, edit, and delete push atomic undo entries (`⌘Z`) and symmetric redo entries (`⌘⇧Z` / `Ctrl+Shift+Z` / `Ctrl+Y`); any new board mutation (including Margin Note typing, card edits, or board rename) clears stale redo entries for that board.
- public-readonly-and-persistence: `board.texts` persists losslessly in `.storyboard.md` (`## Board Data` JSON + readable `## Canvas Text` index), merges by `id` in `boardMerge` / `VaultAdapter`, and renders read-only (selectable text, no handles or `T` shortcut) in `PUBLIC` builds.

## How to get to it (user POV)

In local/Obsidian editable mode, press `T` or click the `A` button in `.sb-toolbar` (crosshair cursor), then click blank canvas and type directly without any card box. Press `Enter` for multiple lines and click outside, press `Esc`, or press `⌘Enter` to finish; the text immediately stays selected with 4 corner handles so you can stretch its size in one drag (hold `Option`/`Alt` to scale from center). Drag to move, double-click to edit again, `Backspace`/`Delete` to remove, and `⌘Z` / `⌘⇧Z` to undo or redo.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/freeText.test.ts tests/freeTextInteraction.test.tsx
node .agents/skills/verify-storyboard/scripts/verify-live.mjs --mode=local
```

- Create & 1-click resize: press `T`, verify `.sb-canvas-stage.tool-text` has `cursor: crosshair` and zero `.sb-connect-banner`; click `.sb-canvas-stage` (clear of left `WavyHoseNav`), verify toolbar immediately returns to Select and `[data-free-text-editor="true"]` has transparent background, `0px` border, valid `aria-labelledby`, and zero `aria-label`/`title`; test IME `compositionstart` + `Enter`/`Escape`, type multiline text with plain `Enter`, click blank canvas once -> verify `[data-free-text-id][data-selected="true"]` renders 4 handles (zero `aria-label`/`title`), then drag `[data-resize-corner="se"]` directly without re-selecting.
- Persistence & history: wait for board save (`PUT /__local/boards/:id`), reload and verify text, coordinates, and `data-font-size` persist; delete, `⌘Z`, and `⌘⇧Z`.

## Gotchas

- Resize handles (`<div>`) and the inline `<textarea>` must NEVER carry `aria-label` or `title` because Obsidian turns `aria-label` into a global black hover tooltip over the text; the `<textarea>` uses `aria-labelledby` pointing to an `.sb-sr-only` span instead.
- Free text defaults to primary ink `#252323` (`DEFAULT_FREE_TEXT_COLOR`); `.sb-ink-group` dims while `tool-text` is active.
- `.sb-free-text-layer` sits at `z-index: 21` and sets `pointer-events: none` whenever `pen`, `ellipse`, `rect`, `arrow`, `erase`, `pan`, `connect`, or `connect-dashed` is active.
- Avoid `page.locator('[data-canvas-bg="true"]')` (matches 3 elements under Playwright strict mode); target `.sb-canvas-stage` instead.
- Committing an edit when `effectiveTool !== 'select'` (for example switching to Pen during IME composition) resets interaction to `idle` so no ghost selection frame remains.
