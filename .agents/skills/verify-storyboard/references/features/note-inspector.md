# Note inspector

Dedicated reading and editing modal (`[data-note-inspector]`, `NoteInspector` + `InspectorControls` + `src/core/noteInspector.ts`) for pink margin notes (`judgment`) and collaborator AI reads (`ai`).

## Sub-features

- judgment-note-editor: clicking a pink note opens `[data-note-inspector][data-note-kind="judgment"]` with `.sb-note-inspector-input` focused once post-commit for live editing, a top-center `VerdictPlunger` (`[data-note-plunger]`, synced to `data-verdict` and canvas auto-pin `data-pinned="true"` on `keep`), and zero `ResizeObserver` / forced-reflow errors as the canvas mirror grows or shrinks. New pink notes created via `N` or toolbar default to empty `""` with placeholder text.
- ai-read-viewer-and-edit: clicking a collaborator AI note opens `[data-note-inspector][data-note-kind="ai"]` read-only showing commentary paragraphs and structured `dl.sb-note-breakdown` (no `<textarea>` until `Edit`). In editable desktop mode, `Edit` opens a draft `<textarea>` with explicit `Cancel` and `Save`.
- linked-source-jump: when linked to a source card, `Linked card →` (`aria-label="Open linked card"`) transitions directly into `EvidenceDrawer`.
- locate-and-zoom: desktop dock provides `<ZoomControls>` (`75%`–`180%`, `15%` steps, `.sb-zoom-reset` displays `%`) and `Locate on board` to close and center the note.
- note-context-menu-and-peel: in Select mode, right-clicking or Ctrl+Clicking an editable pink or AI note opens `[data-note-ctx-menu]` (`Copy`, `Paste`, `Delete`). Dragging `[data-note-peel]` left `>52%` or clicking `Delete` removes the note and focuses `.sb-app-shell` so `⌘Z` restores it with its verdict and edges.

## How to get to it (user POV)

Click any collaborator AI note or pink margin note on the canvas (or in mobile stream). Edit pink note prose immediately; for AI notes, read structured breakdown or click `Edit` -> `Save` / `Cancel`. Press `Esc`, click `Close note inspector`, or click the frosted backdrop to dismiss.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/marginNoteParity.test.ts tests/marginNoteEmptyState.test.tsx tests/highlightAutoPin.test.tsx tests/round16-noteInspector.test.ts tests/round16-blindspots.test.ts tests/obsidianTooltipSingleSource.test.tsx
node scripts/prove-it-ui.mjs http://127.0.0.1:5174/ /tmp/sb-prove-it
node .agents/skills/verify-storyboard/scripts/verify-live.mjs --mode=local
```

- Pink note: click `[data-node-id="pink-poteto"]`, confirm `.sb-note-inspector-input` is `document.activeElement`, zero `[data-note-open]`/`[data-note-remove]`, press `⌘=` (while focused in `<textarea>`) to verify `.sb-zoom-reset` shows `115%`, toggle `[data-note-plunger]` to `keep`, press `Esc`, confirm focus returns to `[data-node-id="pink-poteto"]` with `data-pinned="true"`, and verify edits persist across reload.
- AI note: click `[data-card-kind="ai-note"]`, confirm `dl.sb-note-breakdown` with zero `<textarea>`, press `+` (zooms to `115%`), click `Edit` -> `Cancel`, click `Open linked card` to jump to `[data-evidence-drawer]`. Right-click both note kinds to verify `Copy`/`Paste`/`Delete` menu bounds and `Esc` focus return.

## Gotchas

- Neither desktop nor mobile `NoteInspector` has a `Remove from Board` / `[data-note-remove]` button; note deletion happens via canvas corner peel or right-click `NoteContextMenu`. Mobile (`editable && !isMobile`) suppresses `VerdictPlunger`, pink `<textarea>`, AI `Edit`, and `Locate on board`.
- Bare `+`/`=`/`-`/`0` zoom shortcuts are ignored while focus is inside `<textarea>` (default for editable pink notes and AI edit mode); use `⌘`/`Ctrl` + `+`/`=`/`-`/`0` while editing.
- `NoteInspector` uses `.sb-zoom-reset` (inside `<ZoomControls>`), whereas the canvas bottom-right zoom pill uses `.sb-zoom-val`.
- In `useInspectorKeys`, pressing `Esc` during IME composition (`isComposing` / `keyCode === 229`) returns early without closing the inspector (`App` also ignores composing/note-overlay events); inline canvas pink `<textarea>` calls `stopPropagation()` during composition.
- `JudgmentNoteView` auto-sizes via pure CSS grid mirror (`.sb-judgment-grow` / `.sb-judgment-mirror`) without `ResizeObserver`; `[data-note-inspector]` uses `aria-labelledby` (no `aria-label` tooltip leak in Obsidian).
