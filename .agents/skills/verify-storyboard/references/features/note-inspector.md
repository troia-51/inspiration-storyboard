# Note inspector

Dedicated reading and editing modal (`[data-note-inspector]`) for pink margin notes (`judgment`) and lavender collaborator AI reads (`ai`).

## Sub-features

- judgment-note-editor: clicking a pink note opens `[data-note-inspector][data-note-kind="judgment"]` with `.sb-note-inspector-input` focused once post-commit for live editing, a top-center `VerdictPlunger` (`[data-note-plunger]`, synced to `data-verdict`), and zero `ResizeObserver` / forced-reflow errors as the canvas mirror grows or shrinks.
- ai-read-viewer opens `[data-note-inspector][data-note-kind="ai"]` directly from the blue note body. The structured breakdown starts in reading mode, with no `<textarea>` until `Edit`.
- ai-commentary-edit: in editable desktop mode, `Edit` switches AI commentary to a draft `<textarea>` with explicit `Cancel` and `Save` actions.
- linked-source-jump: when linked to a source card, `Linked card →` (`aria-label="Open linked card"`) transitions directly into `EvidenceDrawer`.
- locate-and-zoom: desktop dock provides `Zoom out` / `Reset zoom to 100%` / `Zoom in` (`+`/`-`/`0`) and `Locate on board` to close and center the note.
- In Select mode, right-click or Ctrl+Click either editable note to open `Copy`, `Paste`, `Delete`. Copy preserves the note kind, verdict, width and content independently of the linked source. External text takes the target note's kind. Drag the folded corner left or use `Delete` in the menu to remove a note.

## How to get to it (user POV)

Click any lavender AI card or pink margin note on the canvas (or in mobile stream). Edit pink note prose immediately; for AI notes, read structured breakdown or click `Edit` -> `Save` / `Cancel`. Press `Esc`, click `Close note inspector`, or click the frosted backdrop to dismiss.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/marginNoteParity.test.ts tests/round16-noteInspector.test.ts tests/round16-blindspots.test.ts
node scripts/prove-it-ui.mjs http://127.0.0.1:5174/   # With the local Vite editor running
```

- Click the blue note body, check the initial breakdown, then zoom to `115%`. Close with `Escape` and confirm focus returns to the card. Confirm both note kinds have zero `[data-note-open]` and both inspectors have zero `[data-note-remove]`.
- Pink note: click the pink note body directly (pink notes have no `[data-note-open]` expand button), assert `.sb-note-inspector-input` is `document.activeElement` and `[data-note-remove]` count is `0`, type text, press `Escape`, verify inspector detaches, focus returns to `[data-node-id="pink-poteto"]`, and typed text persists on reload. Right-click `[data-node-id="pink-poteto"]` to verify `[data-note-ctx-menu]` (`Copy`, `Paste`, `Delete`) and `Esc` dismissal.

## Gotchas

- Scope `[data-note-plunger]` to the inspector or canvas. Both kinds expose a plunger on editable desktop. Read-only inspectors retain `data-verdict` without edit controls.
- `JudgmentNoteView` auto-sizes via a pure CSS grid mirror (`.sb-judgment-grow` / `.sb-judgment-mirror`) without `ResizeObserver` or JS `scrollHeight` reads; verify live edits grow and shrink cleanly with zero `ResizeObserver loop` errors.
- `NoteInspector` intercepts `Esc`, `Tab` focus-trap, and `+`/`-`/`0` in capture phase (`useInspectorKeys`); `App` returns early on `overlay.kind === 'note'`.
- `Editable` is forced `false` on mobile (`editable && !isMobile`), so mobile stream opens notes read-only with no `Locate on board` or `Remove from Board` buttons.
- Pressing `Esc` during IME composition (`isComposing` / `keyCode === 229`) stops propagation without closing the inspector so the user can cancel the IME candidate first.
- Closing the menu with `Escape`, `Copy` or `Paste` restores focus to the note. Deletion focuses `.sb-app-shell` so `⌘Z` restores the note and its connections in the same pane.
