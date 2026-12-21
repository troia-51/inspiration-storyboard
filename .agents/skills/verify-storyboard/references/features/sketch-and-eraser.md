# Sketch layer and stroke eraser

Excalidraw-style deterministic hand-drawn annotations (pen, circle, box, arrow), curated inks, segment-collision eraser, and atomic undo.

## Sub-features

- freehand-pen: `P` draws smoothed deterministic freehand ink strokes persisted in `board.strokes`.
- geometric-sketches: `O` (ellipse/circle, `Shift` locks circle), `R` (double-pass box, `Shift` locks square), `L` (curved open-wing arrow, `Shift` snaps `15°`).
- curated-inks: 4 paper-friendly swatches (`crimson` `#b8255f`, `navy` `#26246e`, `charcoal` `#252323`, `terracotta` `#c85a32`) via `[data-ink="<id>"]`.
- segment-eraser: `E` sweeps a tapered trail, fades hit strokes to `22%` ghost preview, `Alt` restores hovered strokes mid-drag, release batch-deletes.
- two-stage-escape: while dragging with Eraser, first `Esc` cancels the active sweep without leaving Eraser; second `Esc` returns to Select.
- atomic-sketch-undo: `⌘Z` or toolbar Undo button restores erased batches at their original layer indices or removes the latest stroke; `⌘⇧Z` (`Ctrl+Shift+Z` / `Ctrl+Y`) redoes reverted board snapshots.

## How to get to it (user POV)

In local/Obsidian editable mode, pick `Redline pen` (`P`), `Sketch circle` (`O`), `Sketch box` (`R`), `Sketch arrow` (`L`), or `Eraser` (`E`) in `.sb-toolbar`, choose a swatch in `.sb-ink-group`, and drag on the canvas. Click the toolbar Undo arrow or press `⌘Z` to revert. All sketch controls disappear in `PUBLIC` read-only mode.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/sketchGeometry.test.ts tests/neon-blindspots.test.ts -t "Neon sketch|Neon eraser|sketch"
```

- Draw: press `P`/`O`/`R`/`L` (or click toolbar `aria-label`), select `[data-ink="navy"]`, drag across `[data-canvas-bg="true"]`, assert `[data-stroke-id]` increments with expected `data-stroke-kind` and persists across reload (`PUT /__local/boards/:id`).
- Erase & restore: press `E`, drag over a `[data-stroke-id]`, verify ghost opacity preview before mouse-up; verify `Esc` mid-drag cancels without deletion, and release deletes the stroke then `⌘Z` restores it at the same DOM order.

## Gotchas

- `O`, `R`, `L`, and `E` shortcuts require `!shiftKey` to activate the tool; hold `Shift` only while dragging to constrain shapes.
- `.sb-ink-group` dims (`is-dimmed`) while Pan or Eraser is active; switch back to a drawing tool before asserting active drawing color.
- Undo is disabled when both per-board undo stack and `board.strokes` are empty; erasing strokes pushes a batch entry that restores exact z-order indices.
- In `PUBLIC` mode, `resolveCanvasShortcut` blocks all edit-only tools (`P`/`O`/`R`/`L`/`E`/`K`/`A`/`I`).
