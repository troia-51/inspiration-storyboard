# Canvas camera, cards, and connections

Infinite dot-grid storyboard canvas: camera pan/zoom/focus, full-card dragging, drag-onto-parent auto-linking, manual curves, stamps, and margin notes.

## Sub-features

- camera-pan-zoom: pan via `H` tool or holding `Space`; zoom via `+`/`=`/`-`, bottom-right pill, or `⌘0` fit-to-board.
- focus-stepping: `F` / `Shift+F` (or focus toolbar button) steps camera through board cards.
- full-card-drag: in Select (`V`), drag any source, AI, or unfocused pink card from its text center without selecting text or opening overlays.
- drag-onto-parent: drop any node onto another node to auto-link parent->child with cycle check, `84px` child placement, and shared-trunk fan-out. Highlighted (`verdict === 'keep'`) cards never move during reparenting and reserve a `28px` obstacle buffer on both sides so unpinned children never overlap them.
- highlight-auto-pin: highlighting any source card, margin note, or AI read (`verdict === 'keep'`) sets `data-pinned="true"`, switches hover cursor to `default`, blocks accidental drag (>4px) with a restrained in-place `[data-pinned-hint]` (`Pinned — hold Option/Alt to move`), preserves single-click reader/inspector open and `Option/Alt` fine-tune drag (without drop-to-reparent), unlocks on unhighlight, and persists via `.storyboard.md` without extra schema fields.
- manual-connections: Connect tool (`A`) clicks two nodes to draw a curved edge with deterministic hand-drawn open-wing chevron arrowhead; labels edit inline and delete with `⌘Z` undo.
- Editable source cards, margin notes and collaborator reads share `CardActionShell` and `VerdictPlunger`. Tap to highlight or clear, hold 440 ms to reject, and check `data-verdict` on the card and its reader.
- top-right-peel-delete: Dragging the top-right folded corner (`[data-source-peel]` / `[data-note-peel]`) leftward past the peel threshold (`0.52`) peels the card away with curved paper underside; single pointer click never deletes, keyboard Enter/Space activates removal, and `⌘Z` restores the node with verdict and edges.
- local-obsidian-paste: Pasting a same-vault `obsidian://open`, `obsidian://advanced-uri`, `[label](obsidian://...)`, or `[[wikilink]]` on canvas (`⌘V`) or in Inbox `#sb-url-input` creates a content-rich `vaultLink` sticker card directly on the active board (Obsidian plugin mode).
- margin-note-and-cast: single-key `N` (or toolbar button) spawns a staggered pink note and rotates 8 non-repeating Rubber Hose reactions at bottom-left (`⌘N` / `Ctrl+N` is left to Obsidian/browser).

## How to get to it (user POV)

Bottom centered `.sb-toolbar` exposes Select (`V`), Pan (`H`/hold `Space`), sketch tools, Undo (`⌘Z`), Focus (`F`), Add margin note (`N`), Connect (`A`), and Inbox (`I`), with Excalidraw-style bottom-right corner keycaps on all 12 single-key tools. Bottom-right `.sb-zoom-pill` zooms and resets fit (`⌘0`). Hover any source card, pink margin note or blue collaborator read to tap/hold its top brass plunger or drag its top-right corner left to peel it away; click its body to open its reader or inspector.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/marginNoteParity.test.ts tests/reparenting.test.ts tests/highlightAutoPin.test.tsx tests/edgeRouting.test.ts tests/characterCast.test.ts tests/round15-ux-polish.test.ts
npm run verify   # drives full-card drag, drag-onto-parent, hand-drawn arrowheads, Rubber Hose cast, text overflow
```

- Drag: use `page.mouse.move`/`down`/`move({ steps: 12 })`/`up` on `[data-node-wrapper="<id>"]`, wait for `.is-dragging` detach, assert `offsetLeft`/`offsetTop` changed, `window.getSelection()` is empty, and `[data-evidence-drawer]`/`[data-note-inspector]` stayed closed.
- Arrowheads: assert zero `<marker>` or `marker-end`, and `.sb-edge-arrowhead` count equals `.sb-edge-path` count with `M ... Q ... M ... Q ...` open paths.
- Reactions: after `Add margin note`, assert `.sb-judgment-note` count +1 and `.sb-hose-toast-dock` shows either `hose-toast` or a visible `.sb-hose-mascot-pop` with `actor.ready`.

## Gotchas

- A single pointer click on `[data-source-peel]` or `[data-note-peel]` must leave the node in place; test peel removal via leftward drag past `0.52` or keyboard activation (`detail === 0`), then verify `⌘Z` restores the note's verdict and connections.
- Bare `N` triggers Add margin note (guarded against inputs, IME, Shift/Alt/Cmd/Ctrl, and read-only mode); `⌘N` / `Ctrl+N` is intentionally left unhandled so Obsidian retains native new-note creation.
- Unfocused pink note `<textarea>` passes pointer events through so dragging works; use a real mouse click at center rather than `.focus()` to open `NoteInspector`.
- `Space`-hold pan is ignored when an overlay is open or an interactive control/input has focus.
- Highlighted (`data-pinned="true"`) cards intentionally reject plain drags; test moving them via `Alt`-held drag or unhighlight first, and verify `.sb-highlight-sticker` text remains strictly `✦ KEY`.
- Removed legacy controls (`.sb-minimap-box`, `.sb-corner-orb`, `.sb-studio-drawer`) must remain count `0`.
