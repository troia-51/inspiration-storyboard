# Note inspector

Dedicated reading and editing modal (`[data-note-inspector]`) for pink margin notes (`judgment`) and lavender collaborator AI reads (`ai`).

## Sub-features

- judgment-note-editor: clicking a pink note opens `[data-note-inspector][data-note-kind="judgment"]` with `.sb-note-inspector-input` focused once post-commit for live editing, a top-center `VerdictPlunger` (`[data-note-plunger]`, synced to `data-verdict`), and zero `ResizeObserver` / forced-reflow errors as the canvas mirror grows or shrinks.
- ai-read-viewer: clicking a lavender AI note opens `[data-note-inspector][data-note-kind="ai"]` in read-only mode (`.sb-note-breakdown`, zero `<textarea>`).
- ai-commentary-edit: in editable desktop mode, `Edit` switches AI commentary to a draft `<textarea>` with explicit `Cancel` and `Save` actions.
- linked-source-jump: when linked to a source card, `Linked card →` (`aria-label="Open linked card"`) transitions directly into `EvidenceDrawer`.
- locate-and-zoom: desktop dock provides `Zoom out` / `Reset zoom to 100%` / `Zoom in` (`+`/`-`/`0`) and `Locate on board` to close and center the note.
- remove-and-context-menu: right-clicking an editable pink margin note in Select mode opens `[data-note-ctx-menu]` (`Copy`, `Paste`, `Delete`); Copy/Paste preserves `verdict` and `width` via clipboard/fallback buffer, and Delete removes the note with `.sb-app-shell` focus + `⌘Z` undo. Only editable AI inspectors render `[data-note-remove]`; judgment inspectors keep only `esc ×` (`InspectorClose`) and the top `VerdictPlunger`.

## How to get to it (user POV)

Click any lavender AI card or pink margin note on the canvas (or in mobile stream). Edit pink note prose immediately; for AI notes, read structured breakdown or click `Edit` -> `Save` / `Cancel`. Press `Esc`, click `Close note inspector`, or click the frosted backdrop to dismiss.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/marginNoteParity.test.ts tests/round16-noteInspector.test.ts tests/round16-blindspots.test.ts
npm run verify   # opens guide-read (AI, 0 textareas, 115% zoom) and pink-poteto (auto-focused edit, Esc commit & blur)
```

- AI read: click `[data-node-id="guide-read"] .sb-ai-prose`, await `[data-note-inspector] .sb-note-breakdown`, assert `textarea` count is `0`, click `Zoom in` -> `.sb-zoom-reset` reads `115%`, press `Escape` -> inspector detaches.
- Pink note: click the pink note body directly (pink notes have no `[data-note-open]` expand button), assert `.sb-note-inspector-input` is `document.activeElement` and `[data-note-remove]` count is `0`, type text, press `Escape`, verify inspector detaches, focus returns to `[data-node-id="pink-poteto"]`, and typed text persists on reload. Right-click `[data-node-id="pink-poteto"]` to verify `[data-note-ctx-menu]` (`Copy`, `Paste`, `Delete`) and `Esc` dismissal.

## Gotchas

- Scope `[data-note-plunger]` to `[data-note-inspector]` or the canvas because both can be mounted while editing; AI and read-only inspectors omit the plunger.
- `JudgmentNoteView` auto-sizes via a pure CSS grid mirror (`.sb-judgment-grow` / `.sb-judgment-mirror`) without `ResizeObserver` or JS `scrollHeight` reads; verify live edits grow and shrink cleanly with zero `ResizeObserver loop` errors.
- `NoteInspector` intercepts `Esc`, `Tab` focus-trap, and `+`/`-`/`0` in capture phase (`useInspectorKeys`); `App` returns early on `overlay.kind === 'note'`.
- `Editable` is forced `false` on mobile (`editable && !isMobile`), so mobile stream opens notes read-only with no `Locate on board` or `Remove from Board` buttons.
- Pressing `Esc` during IME composition (`isComposing` / `keyCode === 229`) stops propagation without closing the inspector so the user can cancel the IME candidate first.
- Deleting a note from the inspector must return focus to `.sb-app-shell` so an immediate `⌘Z` undo still hits the workspace shell.
