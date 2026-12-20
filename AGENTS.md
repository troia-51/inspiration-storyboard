# AGENTS.md

| Guard Rule | What Enforces It |
|---|---|
| Never install into an Obsidian Vault with `--force-boards` or overwrite user-edited `.storyboard.md` files or `data.json` | `tests/obsidianPlugin-blindspots.test.ts` (`keeps existing Markdown edits, plugin settings, Inbox and unrelated enabled plugins on re-install`) |
| Board height & viewport caches must stay strictly isolated per `board.id`, invalidate on width/content change, clear on empty boards, and evict on board Trash/Create | `tests/boardSwitchCache.test.ts`, `tests/round23-blindspots.test.ts` |
| Left-center `WavyHoseNav` scrollport must stay compositor-driven (`scroll-snap-type: x mandatory`, passive scroll listener) without teleporting active mouse/touch drags or breaking swipes after pip clicks | `tests/round23-blindspots.test.ts`, `tests/round22-projects-wavy-hose-vault-links.test.ts` |
| Every UI layout change must pass real Chrome `prove-it` verification across `1440×900`, `1024×760`, and `820×700` with zero text overflow/overlap, zero Inbox overlap, and zero console errors | `scripts/prove-it-ui.mjs`, `scripts/verify-prove-it.mjs` |
| Board context menus and keyboard shortcuts must respect `isEventOwnedByShell` and IME composition so sibling Obsidian panes never lose `Escape` or key events | `tests/round23-blindspots.test.ts`, `tests/round17-obsidian-seamless-canvas.test.ts` |
| Public web builds (`npm run build`) must strip private `inbox.json`, unpublished draft boards, unused assets, and local Obsidian `vaultLink` items | `tests/publishFilter.test.ts`, `tests/round22-projects-wavy-hose-vault-links.test.ts` |
| Local Vault file moves/renames must update `VaultAdapter` board file paths and linked card wikilinks before notifying subscribers | `tests/round23-blindspots.test.ts`, `tests/obsidianPlugin-blindspots.test.ts` |
| Obsidian `StoryboardView` (`FileView`) single-file mode must never call `getMarkdownFiles()` on open, never pre-assign `this.file` before `super.setState`, omit `WavyHoseNav`, ignore stale async `setState` / `onCorruptBoards` callbacks, and keep `onRename` synced with `adapter.setSingleFilePath` | `tests/single-file-excalidraw-mode.test.ts`, `tests/obsidianPlugin-blindspots.test.ts` |
| Ribbon and folder-menu storyboard creation must serialize same-second creations (` 2.storyboard.md`), reject invalid vault folders, reuse already-open `StoryboardView` leaves, and preserve `markdownOverrideByLeaf` across pinned splits and renames | `tests/single-file-excalidraw-mode.test.ts`, `tests/obsidianPlugin-blindspots.test.ts` |
