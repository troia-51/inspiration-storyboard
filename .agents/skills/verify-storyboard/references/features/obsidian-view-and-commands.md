# Obsidian view, commands, and CSS scoping

Obsidian plugin integration (`src/obsidian/main.ts`, `StoryboardView.tsx`): ribbon/commands, `.storyboard.md` interception, Markdown toggle, settings tab, and offline CSS/font/component bundling.

## Sub-features

- ribbon-and-commands: `layout-grid` ribbon icon + 3 commands (`open-storyboard-workspace`, `create-new-storyboard`, `toggle-storyboard-markdown-view`).
- auto-intercept-markdown: opening any `*.storyboard.md` or note with `storyboard-plugin: parsed` frontmatter switches the leaf to `inspiration-storyboard-view` when enabled.
- markdown-view-toggle: `MD` button in top bar opens the underlying note in `MarkdownView` (setting per-leaf override); Markdown header adds `[data-sb-open-storyboard]` action to switch back.
- plugin-settings-tab: configures `Storyboards folder` (`Storyboard`), `Attachments subfolder` (`Attachment transfer🚒/Storyboard`), and `Auto-open .storyboard.md files in Storyboard View`.
- offline-bundle-and-css-scope: `npm run build:obsidian` outputs CJS `dist-obsidian/main.js` (zero Node built-ins), base64 `Shantell Sans`/`IBM Plex Mono` fonts, `rubber-hose-ui/`, and `styles.css` scoped strictly under `.sb-obsidian-root`.
- hot-cache-instant-open: plugin-scoped `StoryboardBoardCache` (24-entry LRU) + `BoardLayoutCache` (`HeightCache`/`ViewportCache` persisted across tab close/reopen) synchronously hydrate warm single-file opens via `peekCachedWorkspace()` with zero `Loading Storyboard…` flash and zero pre-paint disk reads; `openFileInStoryboardView`/`maybeInterceptStoryboardFile` reuse the cache to avoid double reads; `loadAllRubberHoseControls` defers until after first canvas paint and `SourceCard` images use `loading="lazy"`.
- host-pane-isolation: keyboard/paste listeners check `isEventOwnedByShell`, and `disableHashSync` prevents mutating Obsidian's `window.location.hash` or `document.title`.

## How to get to it (user POV)

In Obsidian, click the left ribbon grid icon or run `Open Inspiration Storyboard` / `Create new storyboard (.storyboard.md)` from the Command Palette (`⌘P`). Click any `.storyboard.md` file in the file explorer to open it as a canvas. Click `MD` in the Storyboard bar (or run `Switch between Storyboard View and Markdown View`) to inspect raw Markdown, and click the header grid icon to return.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/obsidianCssScope.test.ts tests/obsidianPlugin-blindspots.test.ts tests/obsidianHotCache.test.ts tests/round15-ux-polish.test.ts
npm run build:obsidian
node scripts/install-obsidian-vault.mjs "<vaultPath>"   # then reload Obsidian and test live commands/view
```

- Bundle checks: `npm run build:obsidian` fails automatically if any `node:*` / `fs` / `path` / `http` / `crypto` / `dns` import leaks into `dist-obsidian/main.js`.
- CSS scope: `obsidianCssScope.test.ts` asserts every rule in `styles.css` is confined to `.sb-obsidian-root` so Obsidian's native chrome is never altered.
- Live host check (manual): after installing to a Vault and reloading Obsidian, verify ribbon open, `.storyboard.md` auto-open, `MD` round-trip, and non-leaking shortcuts in an adjacent Markdown pane.

## Gotchas

- `dist-obsidian/` is NOT updated by `npm run build`; always run `npm run build:obsidian` before installing or testing in Obsidian.
- Opening a file as Markdown sets `markdownOverrideByLeaf` for that leaf so `file-open` does not immediately bounce the user back into Storyboard View.
- Switching active boards inside `StoryboardView` updates `this.filePath` via `onActiveBoardChange`, keeping `toggle-storyboard-markdown-view` pointed at the currently viewed board.
- Single-file `mountKey` keys on `requestedPath` (not dynamic `boardId`) so File Explorer re-clicks or history navigation never remount `<App>` or discard unsaved local edits.
- Live Obsidian Electron UI interaction is manual (not driven by `npm run verify`); always report live Obsidian host steps explicitly in `没验证到的` if not run in Obsidian.
