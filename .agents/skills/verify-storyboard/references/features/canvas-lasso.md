# Canvas lasso selection and batch move

In local and Obsidian edit mode, `S` or the **Lasso select** button selects cards, notes and free text for one atomic move. The selection belongs to the active canvas. Only the resulting positions are saved.

## Sub-features

- **Draw a loop** over source cards, Margin Notes, AI reads and free text. A partial intersection counts, including a closing segment crossing a card. Redline strokes and Connect edges stay outside the selection.
- **Move the group** by dragging anywhere in the frame, including over highlighted cards and text. Internal and external arrows reroute live. Dropping over another card preserves all connections and pin verdicts.
- **Cancel or repeat** the drag. A cancelled drag restores the selection in place. Releasing keeps the frame around the moved group. One `⌘Z` or `⌘⇧Z` reverses or reapplies the entire move.
- **Leave the selection** with a blank click or `Esc`. A second `Esc` returns to Select. Tool changes, overlays and board switches clear the selection. Undo and external changes prune missing IDs.

## How to get to it (user POV)

Press `S` or click **Lasso select** after Pan in the bottom toolbar. Draw a loop across a mix of cards and text. Drag from inside the frame and release. Draw another loop outside the frame to replace the group.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/lassoSelection.test.ts tests/lassoInteraction.test.tsx tests/all-bugs-property.test.ts
```

- Check `[aria-label="Lasso select"][aria-pressed="true"]` and `.sb-canvas-stage.tool-lasso`. During the loop, check `[data-lasso-path="true"]`. After release, compare `[data-lasso-selection-box="true"]` and its `data-lasso-selected-count` with `[data-lasso-selected="true"]` on wrappers and text.
- Drag across an unselected card. Before release, compare world positions and both `[data-edge-id] .sb-edge-path` paths. Expect no drop badge, editor, inspector or reader. On release, verify a single save, undo, redo and a fresh `.storyboard.md` load.
- Verify the highlighted card still has `data-pinned="true"` and blocks plain drag in Select. Confirm public mode omits the tool and ignores `S`.

## Gotchas

- Loops need at least three sampled points and a bounding-box diagonal of at least six world pixels. Group drag uses a four-screen-pixel threshold.
- `⌘S`, `Ctrl+S`, `Shift+S`, `Alt+S`, text editing and IME composition must leave the shortcut unhandled. A sibling Obsidian pane owns its own `Esc`.
- Keep the frame free of `aria-label`, `title` and `data-tip` to avoid Obsidian hover tooltips. Its world coordinates already include the preview delta.
