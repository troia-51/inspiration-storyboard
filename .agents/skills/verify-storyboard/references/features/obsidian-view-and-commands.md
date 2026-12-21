# Obsidian view, commands, and CSS scoping

Obsidian plugin integration (`src/obsidian/main.ts`, `StoryboardView.tsx`): ribbon/commands, `.storyboard.md` interception, Markdown toggle, settings tab, and offline CSS/font/component bundling.

## Sub-features

- ribbon-and-commands: `layout-grid` ribbon icon + 3 commands (`open-storyboard-workspace`, `create-new-storyboard`, `toggle-storyboard-markdown-view`).
- auto-intercept-markdown: opening any `*.storyboard.md` or note with `storyboard-plugin: parsed` frontmatter switches the leaf to `inspiration-storyboard-view` when enabled.
- `markdown-view-toggle` opens the note in `MarkdownView` and sets a per-leaf override. To prevent accidental switches, `StoryboardView` has no persistent **Open as Markdown** action in the top-right header. Use the Command Palette (`toggle-storyboard-markdown-view`), the File Explorer context menu, or the in-page button in **Read-only recovery mode**. The `MarkdownView` header still adds `[data-sb-open-storyboard]` to return to the canvas.
- plugin-settings-tab: configures `Storyboards folder` (`Storyboard`), `Attachments subfolder` (`Attachment transfer🚒/Storyboard`), and `Auto-open .storyboard.md files in Storyboard View`.
- offline-bundle-and-css-scope: `npm run build:obsidian` outputs CJS `dist-obsidian/main.js` (zero Node built-ins), base64 `Shantell Sans`/`IBM Plex Mono` fonts, `rubber-hose-ui/`, and `styles.css` scoped strictly under `.sb-obsidian-root`.
- hot-cache-instant-open: plugin-scoped `StoryboardBoardCache` (24-entry LRU) + `BoardLayoutCache` (`HeightCache`/`ViewportCache` persisted across tab close/reopen) synchronously hydrate warm single-file opens via `peekCachedWorkspace()` with zero `Loading Storyboard…` flash and zero pre-paint disk reads; `openFileInStoryboardView`/`maybeInterceptStoryboardFile` reuse the cache to avoid double reads; `loadAllRubberHoseControls` defers until after first canvas paint and `SourceCard` images use `loading="lazy"`.
- host-pane-isolation: keyboard/paste listeners check `isEventOwnedByShell`, and `disableHashSync` prevents mutating Obsidian's `window.location.hash` or `document.title`.

## How to get to it (user POV)

In Obsidian, click the left ribbon grid icon or run `Open Inspiration Storyboard` / `Create new storyboard (.storyboard.md)` from the Command Palette (`⌘P`). Click any `.storyboard.md` file in File Explorer to open it as a canvas.

With the canvas focused, press `⌘P` and run **Switch between Storyboard View and Markdown View**. You can also right-click the file in File Explorer and choose **Open as Markdown**. In **Read-only recovery mode**, click **Open as Markdown** on the page. To return to the canvas, click **Open as Storyboard View** (the grid icon) in the Markdown header.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/obsidianCssScope.test.ts tests/obsidianPlugin-blindspots.test.ts tests/obsidianHotCache.test.ts tests/round15-ux-polish.test.ts
npm run build:obsidian
node scripts/install-obsidian-vault.mjs "<vaultPath>"   # then reload Obsidian and test live commands/view
```

- Bundle checks: `npm run build:obsidian` fails automatically if any `node:*` / `fs` / `path` / `http` / `crypto` / `dns` import leaks into `dist-obsidian/main.js`.
- CSS scope: `obsidianCssScope.test.ts` asserts every rule in `styles.css` is confined to `.sb-obsidian-root` so Obsidian's native chrome is never altered.
- For the manual live host check, reload Obsidian after installation and open a board from the ribbon. Check that `.storyboard.md` files open as canvases automatically. Confirm that **Open as Markdown** is absent beside **…** in the canvas header. Confirm that the palette command and the File Explorer context menu each open the intended file. Use the Markdown header grid icon to return after each check. With a corrupt or conflicted test file, verify that **Open as Markdown** works on the recovery page and is absent from the header. Verify that canvas shortcuts do not intercept keys in an adjacent Markdown pane.

## Gotchas

- `dist-obsidian/` is NOT updated by `npm run build`; always run `npm run build:obsidian` before installing or testing in Obsidian.
- Opening a file as Markdown sets `markdownOverrideByLeaf` for that leaf so `file-open` does not immediately bounce the user back into Storyboard View.
- Switching active boards inside `StoryboardView` updates `this.filePath` via `onActiveBoardChange`, keeping `toggle-storyboard-markdown-view` pointed at the currently viewed board.
- Single-file `mountKey` keys on `requestedPath` (not dynamic `boardId`) so File Explorer re-clicks or history navigation never remount `<App>` or discard unsaved local edits.
- Live Obsidian Electron UI interaction is manual (not driven by `npm run verify`); always report live Obsidian host steps explicitly in `没验证到的` if not run in Obsidian.
