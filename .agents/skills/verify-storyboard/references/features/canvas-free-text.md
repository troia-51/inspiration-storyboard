# Canvas free text and undo/redo

Excalidraw-style borderless floating text tool (`T` / toolbar `A` icon) backed by `board.texts`, separate from Margin Notes (`judgmentNotes`), with 4-corner proportional font-size scaling, Chinese IME protection, and symmetric `⌘Z` / `⌘⇧Z` undo/redo.

## Sub-features

- free-text-creation: `T` or `Text tool` (`A`) enters text mode; clicking blank canvas opens a borderless transparent inline editor (`[data-free-text-editor="true"]`) inside `.sb-world`; committing creates `[data-free-text-id]`, selects it, and returns to Select (`V`).
- ime-safe-editing: Chinese IME composition (`compositionstart`/`compositionend`, `isComposing`, `keyCode === 229`, plus WebKit `<40ms` post-compositionend guard) blocks premature `Enter`/`Escape` commits, blurs, and single-key tool shortcuts; `Shift+Enter` inserts newlines; `Enter` / `⌘Enter` / `Esc` / blur commits.
- move-reedit-delete: drag selected text body in world space to reposition; double-click or press `Enter` while selected to re-edit (clearing all text deletes the item); press `Backspace`/`Delete` to remove.
- four-corner-font-resize: dragging any corner handle (`[data-resize-corner="nw|ne|sw|se"]`) scales `fontSize` (`10..200`) proportionally using grab-offset-compensated diagonal projection while keeping the opposite corner anchored in world space at any zoom level (no mouse wheel required).
- symmetric-undo-redo: add, move, resize, edit, and delete push atomic undo entries (`⌘Z`) and symmetric redo entries (`⌘⇧Z` / `Ctrl+Shift+Z` / `Ctrl+Y`); any new board mutation (including Margin Note typing, card edits, or board rename) clears stale redo entries for that board.
- public-readonly-and-persistence: `board.texts` persists losslessly in `.storyboard.md` (`## Board Data` JSON + readable `## Canvas Text` index), merges by `id` in `VaultAdapter`, and renders read-only (selectable text, no handles or `T` shortcut) in `PUBLIC` builds.

## How to get to it (user POV)

In local/Obsidian editable mode, press `T` or click the `A` button in `.sb-toolbar`, then click blank canvas and type directly without any card box. Press `Shift+Enter` for multiple lines and `Enter` to finish. Drag to move, drag any of the 4 corner squares to scale font size, double-click to edit again, `Backspace`/`Delete` to remove, and `⌘Z` / `⌘⇧Z` to undo or redo.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/freeText.test.ts tests/freeTextInteraction.test.tsx
```

- Create & IME: press `T`, click `[data-canvas-bg="true"]`, assert `[data-free-text-editor="true"]` has transparent background and `0px` border; dispatch `compositionstart` + `Enter`/`Escape` and verify editor stays open; finish composition, commit with `Enter`, assert `[data-free-text-id]` appears with `.sb-judgment-note` count unchanged.
- Zoom, resize & reload: zoom via `Zoom in`/`Zoom out` buttons (no mouse wheel), drag `[data-resize-corner="se"]` outward and assert `data-font-size` grows while top-left stays anchored; reload and verify text, coordinates, and `data-font-size` persist 100%; delete, `⌘Z`, and `⌘⇧Z`.

## Gotchas

- Free text defaults to primary ink `#252323` (`DEFAULT_FREE_TEXT_COLOR`); `.sb-ink-group` dims while `tool-text` is active so users do not confuse sketch redline swatches with text color.
- `.sb-free-text-layer` sits at `z-index: 21` and sets `pointer-events: none` whenever `pen`, `ellipse`, `rect`, `arrow`, `erase`, `pan`, `stamp`, or `connect` is active so free text never blocks existing tools.
- Clicking a card or note while editing a free-text draft commits the draft and suppresses the click so Evidence Drawer / Note Inspector does not open accidentally.
- Real OS Chinese IME candidate UI cannot be driven by headless Chromium; automated suites verify DOM `CompositionEvent`, `isComposing`, `keyCode === 229`, and WebKit `<40ms` post-compositionend `Enter`/`Escape` guards.
