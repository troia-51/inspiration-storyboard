# Canvas camera, cards, and connections

Infinite dot-grid storyboard canvas (`StoryboardCanvas` decomposed into `src/components/canvas/*` in Wave 2): camera pan/zoom/focus, full-card drag, reparenting, highlight auto-pin, solid & dashed connector arrows (`A`/`⇧A`) with `28.5px` labels, shared `CardActionShell` + `VerdictPlunger`, tooltip-free peel corner, `NoteContextMenu`, and Wave 4 render isolation.

## Sub-features

- camera-pan-zoom-and-focus: pan via `H` or holding `Space`; zoom via `+`/`=`/`-`, bottom-right `.sb-zoom-pill`, or `⌘0` fit-to-board; `F`/`Shift+F` fits first if >5% / >48px off fit, then steps strictly through `board.items` (source cards).
- full-card-drag-and-isolation: in Select (`V`), drag any unpinned source, AI, or unfocused pink card from its body without selecting text or opening overlays. Live drag previews stay isolated in `useNodeDragController` (`App.onMoveNode` ignores `!commit`); `SourceCard`, `AINoteView`, `JudgmentNoteView`, `CanvasNodesLayer`, and `CanvasToolbar` are `React.memo`-isolated (`tests/renderIsolationPerf.test.tsx`).
- drag-onto-parent: dropping a node onto another auto-links parent→child with cycle check, `84px` vertical / `44px` horizontal child layout, and shared-trunk fan-out. Highlighted (`verdict === 'keep'`) nodes stay pinned and reserve a `28px` obstacle buffer on both sides.
- highlight-auto-pin: highlighting any card or note (`verdict === 'keep'`) sets `data-pinned="true"`, blocks plain drags (>4px) with `[data-pinned-hint]` (`Pinned — hold Option/Alt to move`), preserves single-click reader/inspector open and `Option/Alt` fine-tune drag (without reparenting), unlocks on unhighlight, and persists via `.storyboard.md` with no extra schema fields.
- solid-and-dashed-connections: `Connect` (`A`) and `Draw dashed arrow` (`⇧A` / `Shift+A`, `.sb-tool-connect-dashed`, `.sb-connect-banner.is-dashed-mode`) click two nodes to draw curved edges (`.sb-edge-path` / `.is-dashed`) with deterministic hand-drawn open-wing `.sb-edge-arrowhead` (zero `<marker>`). Selecting an edge exposes `[data-edge-bend-handle]` (drag to bend, double-click to reset), `[data-edge-style-toggle="<id>"]` (solid/dashed toggle with `⌘Z`/`⌘⇧Z`), `Enter` inline label editing (`.sb-edge-input` `26px` -> `.sb-edge-pill` `28.5px` inside `440×56` `<foreignObject>`), and `Backspace`/`Delete` removal.
- card-action-shell-and-peel: editable source cards, pink notes, and AI reads share `CardActionShell` and `VerdictPlunger` (tap `none↔keep`, hold `440ms` `reject`). Dragging `[data-source-peel]` / `[data-note-peel]` leftward past `0.52` width peels it away (regular source cards demote back to Inbox via `onDemoteItem`; `vaultLink` cards and notes delete from board; `⌘Z` restores); single click never removes. Peel buttons use `aria-labelledby` pointing to `.sb-sr-only` with zero `aria-label`/`title`/`data-tip` so no native/Obsidian black hover tooltip appears.
- note-context-menu-and-add-note: right-clicking or Ctrl+Clicking an editable pink/AI note in Select opens `NoteContextMenu` (`[data-note-ctx-menu]`: `Copy`, `Paste`, `Delete`). Bare `N` or toolbar adds a staggered empty pink note (`⌘N`/`Ctrl+N` stays owned by host). Pasting a same-vault `obsidian://` or `[[wikilink]]` in Obsidian mode creates a `vaultLink` card.

## How to get to it (user POV)

Bottom centered `.sb-toolbar` exposes **14** shortcut tools with Excalidraw-style bottom-right keycaps: 13 single-key (`V`, `H`, `S`, `P`, `O`, `R`, `L`, `T`, `E`, `F`, `N`, `A`, `I`) plus 1 combo keycap (`⇧A` for dashed arrow), alongside Undo and 4 ink swatches. Hover any card or note to tap/hold its brass plunger or drag its top-right corner left; click its body to open `EvidenceDrawer` or `NoteInspector`.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/marginNoteParity.test.ts tests/reparenting.test.ts tests/highlightAutoPin.test.tsx tests/edgeRouting.test.ts tests/dashedConnectorArrows.test.tsx tests/canvasTypographyScale.test.tsx tests/renderIsolationPerf.test.tsx tests/obsidianTooltipSingleSource.test.tsx tests/pointerDragSession.test.ts tests/round15-ux-polish.test.ts
node .agents/skills/verify-storyboard/scripts/verify-live.mjs --mode=local
```

- Toolbar & peel hygiene: assert `.sb-toolbar .sb-tool-btn.has-shortcut .sb-tool-key` count is `14` (including `⇧A`), legacy `.sb-minimap-box, .sb-corner-orb, .sb-studio-drawer` count is `0`, and every `[data-source-peel], [data-note-peel]` has a valid `aria-labelledby` with `null` `aria-label`/`title`/`data-tip`.
- Dashed arrow & `28.5px` label: press `Shift+A`, click two cards, assert `.sb-edge-path.is-dashed` and zero `<marker>`, press `Esc`, click `.sb-edge-hit` at its SVG path midpoint (`getPointAtLength(len/2)` + `getScreenCTM()`), toggle `[data-edge-style-toggle]`, focus `.sb-app-shell`, press `Enter`, fill `.sb-edge-input`, submit, and verify `.sb-edge-pill` computed `fontSize === '28.5px'`.
- Drag & peel: drag an unpinned `[data-node-wrapper]` with `mouse.move({ steps: 12 })` and confirm position updated with empty selection and closed overlays; drag `[data-source-peel]` left `>52%` width to confirm demote/remove and `⌘Z` restore.

## Gotchas

- After clicking `[data-edge-style-toggle]`, focus remains on that button; pressing `Enter` immediately toggles style again instead of opening `.sb-edge-input` unless `.sb-app-shell` is focused or the pill/label trigger is used.
- `[data-canvas-bg="true"]` matches 3 nodes (`.sb-canvas-stage`, `.sb-dot-grid`, `.sb-world`); always use `.sb-canvas-stage` for strict Playwright bounding-box queries.
- Curved SVG `.sb-edge-hit` bounding-box centers can miss the stroke; click the midpoint computed via `getPointAtLength` + `getScreenCTM()`.
- A single click on `[data-source-peel]`/`[data-note-peel]` must leave the card in place; peel only triggers on `>52%` leftward drag or keyboard activation (`detail === 0`). Note `.sb-peel-corner-fold` retains its `#251d16` paper-fold stroke — what is suppressed is the black hover tooltip.
- Highlighted (`data-pinned="true"`) nodes reject plain drags; test moving them via `Option/Alt`-held drag or unhighlight first, and verify `.sb-highlight-sticker` text remains `✦ KEY`.
- Unfocused pink note `<textarea>` passes pointer events through so dragging works; click at card center rather than calling `.focus()` to open `NoteInspector`.
