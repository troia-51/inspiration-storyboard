# Sketch layer and stroke eraser

Excalidraw-style deterministic hand-drawn annotations (`CanvasStrokesLayer`, `useStrokeInteractions`, `useEraserController`, `src/core/sketchGeometry.ts`, `src/core/canvasSketchHelpers.ts`): freehand pen, ellipse, Excalidraw rounded rect with 8-way resize frame, bent/labeled arrow, 4 curated inks, segment-collision eraser, render-isolated previews, and atomic undo/redo.

## Sub-features

- freehand-pen: `P` draws smoothed deterministic freehand strokes (`board.strokes`, downsampled to `MAX_STROKE_POINTS = 1990`), staying active with `.sb-connect-banner` for continuous drawing.
- geometric-sketches-and-rounded-rect: `O` (ellipse/circle, `Shift` locks circle), `R` (Excalidraw rounded rectangle with `getRoundedRectRadius = min(min(w, h) * 0.25, 32)`, 2 closed cubic passes through 4 inset edges + 4 corner arcs, `Shift` locks square), `L` (curved open-wing arrow, `Shift` snaps `15°`) — all with zero `.sb-connect-banner`. Releasing a `>= 6px` shape commits it, immediately returns to Select (`V`), selects it, and focuses `.sb-app-shell`; sub-`6px` taps keep the shape tool active.
- stroke-select-move-and-8way-resize: in Select (`V`) editable mode, every stroke exposes `[data-stroke-hit]` for selection, world-space drag translation, `Backspace`/`Delete` removal, and `⌘Z`/`⌘⇧Z` undo/redo. Selected `rect`/`ellipse` strokes render a top-level zoom-compensated 8-way resize frame (`[data-stroke-selection-layer]`, `[data-stroke-selection-box]`, and 8 `[data-stroke-resize-handle]` / `[data-stroke-resize-hit]` grips: `nw/n/ne/e/se/s/sw/w`) supporting live preview, opposite-anchor flipping, `Shift` corner aspect-lock, `8px` min clamp, and `>= 2px` commit (`'Resized shape'`). Selected arrows expose midpoint bend (`[data-stroke-bend-handle]`) and inline label editing via double-click or `Enter`.
- curated-inks: 4 paper-friendly swatches (`crimson` `#b8255f`, `navy` `#26246e`, `charcoal` `#252323`, `terracotta` `#c85a32`) via `[data-ink="<id>"]`.
- segment-eraser-and-two-stage-escape: `E` sweeps a tapered trail (`.sb-eraser-trail-svg`), hit-tests rounded rect arcs (ignoring empty sharp corners), ghosts intersected strokes to `22%` opacity (`.is-pending-erase`), lets `Alt` restore hovered strokes mid-drag, batch-deletes on release (z-order-preserving `⌘Z`), and uses two-stage `Esc` (cancel sweep -> return to Select).
- render-isolation: live pen drawing, stroke move/bend, and 8-way shape resize previews do not re-render `WavyHoseNav`, `CanvasNodesLayer`, cards, or `CanvasToolbar` (`tests/renderIsolationPerf.test.tsx`).

## How to get to it (user POV)

In local/Obsidian editable mode, pick `Redline pen` (`P`), `Sketch circle` (`O`), `Sketch box` (`R`), `Sketch arrow` (`L`), or `Eraser` (`E`) in `.sb-toolbar`, choose an ink swatch in `.sb-ink-group`, and drag on the canvas. Click any stroke in Select (`V`) to move it, resize `rect`/`ellipse` from its 8 handles, bend an arrow or press `Enter`/double-click to label it, press `Backspace`/`Delete` to remove, or `⌘Z`/`⌘⇧Z` to undo/redo. All sketch controls disappear in `PUBLIC` read-only mode.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/sketchGeometry.test.ts tests/canvasSketchHelpers.test.ts tests/shapeResizeInteraction.test.tsx tests/strokeMoveInteraction.test.tsx tests/round21-excalidraw-arrows-and-ux.test.ts tests/renderIsolationPerf.test.tsx
npm test -- tests/neon-blindspots.test.ts -t "Neon sketch|Neon eraser"
node .agents/skills/verify-storyboard/scripts/verify-live.mjs --mode=local
```

- Rounded rect & 8-way resize: press `R`, select `[data-ink="navy"]`, drag `>= 6px` on `.sb-canvas-stage`; assert zero `.sb-connect-banner`, stage returns to `.tool-select`, `[data-stroke-kind="rect"]` `d` contains cubic `C` curves, and `[data-stroke-selection-box]` renders 8 `[data-stroke-resize-handle]` grips. Drag `[data-stroke-resize-handle="se"]` (with and without `Shift`), assert live `d` update, persistence after reload (`PUT /__local/boards/:id`), and `⌘Z`/`⌘⇧Z`.
- Move, bend, & label: drag `[data-stroke-hit]` to translate; draw an arrow (`L`), drag `[data-stroke-bend-handle]`, press `Enter` to add a label, and verify `.storyboard.md` round-trip.
- Erase & restore: press `E`, sweep over `[data-stroke-id]`, assert `.is-pending-erase` ghost before mouse-up; test `Alt` restore, `Esc` mid-drag cancel (stays `.tool-erase`), release delete, `⌘Z` z-order restore, and idle `Esc` to `.tool-select`.

## Gotchas

- `O`, `R`, `L`, and `E` require `!shiftKey` to activate the tool; hold `Shift` only while dragging to constrain shapes or aspect-lock corner resizes.
- `.sb-ink-group` dims (`is-dimmed`) while **Pan (`H`), Eraser (`E`), or Text (`T`)** is active; switch to a drawing tool before asserting active ink selection.
- Do not pass a narrow `-t` filter across `sketchGeometry.test.ts` or `strokeMoveInteraction.test.tsx` (it skips rounded-rect, 8-way resize, swept-eraser, and drawing tests); run those files unfiltered.
- Clicking `[data-stroke-hit]` transfers focus to `.sb-app-shell`; `Escape`, `window` blur, `lostpointercapture`, `Space`, overlay open, or board/tool switch mid-drag aborts move/resize without committing.
- In `PUBLIC` mode or non-select tools, `[data-stroke-hit]` and `[data-stroke-selection-layer]` are omitted, and `resolveCanvasShortcut` blocks all edit-only tools (`S`/`P`/`O`/`R`/`L`/`T`/`E`/`N`/`A`/`⇧A`/`I`).
