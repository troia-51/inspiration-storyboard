# Canvas lasso selection and batch move

In local and Obsidian edit mode, `S` or the **Lasso select** button (`LassoOverlayLayer` + `useLassoController` + `src/core/lassoSelection.ts`) selects cards, notes, and free text for one atomic move. The selection belongs to the active canvas; only the resulting rounded positions are saved.

## Sub-features

- **Draw a loop** over source cards, Margin Notes, AI reads, and free text. A partial intersection counts, including a closing segment crossing a card. Redline strokes and Connect edges stay outside the selection.
- **Move the group** by dragging anywhere in `[data-lasso-selection-box="true"]`, including over highlighted (`data-pinned="true"`) cards and free text. Internal and external arrows reroute live. Dropping over another card preserves all connections and pin verdicts without opening editors or reparenting badges.
- **Cancel or repeat** the drag. Aborting mid-drag via `pointercancel`, `blur`, or `lostpointercapture` restores the selection in place; pressing `Esc` mid-drag clears the selection to idle while staying in `tool-lasso`. Releasing keeps the frame around the moved group. One `⌘Z` or `⌘⇧Z` reverses or reapplies the entire move.
- **Leave the selection** with a blank click or `Esc`. A second `Esc` returns to Select (`V`). Tool changes, overlays, `Space`-pan, and board switches clear the selection. Undo and external changes prune missing IDs.

## How to get to it (user POV)

Press `S` or click **Lasso select** after Pan in the bottom toolbar. Draw a loop across a mix of cards and text. Drag from inside the frame and release. Draw another loop outside the frame to replace the group.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/lassoSelection.test.ts tests/lassoInteraction.test.tsx tests/all-bugs-property.test.ts
node .agents/skills/verify-storyboard/scripts/verify-live.mjs --mode=local
```

- Check `[aria-label="Lasso select"][aria-pressed="true"]` and `.sb-canvas-stage.tool-lasso`. During the loop, check `[data-lasso-path="true"]`. After release, compare `[data-lasso-selection-box="true"]` and its `data-lasso-selected-count` with `[data-lasso-selected="true"]` on wrappers and text.
- Drag across an unselected card (`>= 4` screen px). Before release, compare world positions and both `[data-edge-id] .sb-edge-path` paths. Expect zero `.sb-drop-badge`, editor, inspector, or drawer. On release, verify a single save, `⌘Z`/`⌘⇧Z`, and a fresh `.storyboard.md` load.
- Verify a highlighted card still has `data-pinned="true"` and blocks plain drag in Select. Confirm `PUBLIC` mode omits the tool and ignores `S`.

## Gotchas

- Loops require `>= 3` sampled points (with `pointermove` points `< 2` world px apart skipped in `useLassoController`) and a bounding-box diagonal `>= 6` world px. Group drag uses a `4` screen px threshold.
- Keep synthetic Playwright loop start points to the right of `.sb-hose-nav-overlay` (`176px` wide on desktop) so `pointerdown` lands on `.sb-canvas-stage` rather than the left navigation overlay.
- `⌘S`, `Ctrl+S`, `Shift+S`, `Alt+S`, text editing, and IME composition must leave `S` unhandled. A sibling Obsidian pane owns its own `Esc`.
- Keep `.sb-lasso-frame` free of `aria-label`, `title`, and `data-tip` to avoid Obsidian hover tooltips. Its world coordinates already include the preview delta.
