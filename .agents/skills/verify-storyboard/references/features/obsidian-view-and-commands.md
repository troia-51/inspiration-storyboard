# Obsidian view, commands, and CSS scoping

Obsidian plugin integration (`src/obsidian/main.ts`, `StoryboardView.tsx`, `settingsTab.ts`, `obsidianLeafChrome.css`, `vaultHostBridge.ts`, `vaultFilePicker.ts`, `vaultDrop.ts`, `vaultNoteCapture.ts`, `TooltipHostContext.tsx`): ribbon/4 commands, `FileView` single-file mode, `setViewState`/`file-open`/`onLayoutReady` auto-interception, Markdown toggling, single-source tooltips, and offline CJS + scoped CSS bundle.

## Sub-features

- ribbon-commands-and-menus: left ribbon `layout-grid` icon (`Create new Storyboard`, creates a new timestamped `.storyboard.md`), **4 commands** (`open-storyboard-workspace`, `create-new-storyboard`, `create-new-storyboard-in-current-folder`, `toggle-storyboard-markdown-view`), plus File Explorer `file-menu` (`New Storyboard` on folders; `Open as Storyboard` and `Open as Markdown` on `.storyboard.md` files).
- auto-intercept-and-single-file-mode: patches `WorkspaceLeaf.prototype.setViewState` (`patchSetViewState`/`storyboardViewState`) for synchronous navigation, intercepts `file-open`, and restores tabs on `onLayoutReady` (`restoreMarkdownLeaf`) for `*.storyboard.md` or `storyboard-plugin: parsed` notes. Single-file `FileView` mode never calls `getMarkdownFiles()` on open, omits `WavyHoseNav`, and tracks `TFile` identity (`this.mountedFile === this.file`) + `onRename` syncing.
- markdown-view-toggle: sets `markdownOverrideByLeaf` to open in `MarkdownView` without bouncing back, clearing/updating overrides across away-navigation and vault renames. `StoryboardView` intentionally omits a persistent **Open as Markdown** button in the canvas header; switch via `⌘P` (`toggle-storyboard-markdown-view`), File Explorer right-click, or the in-page button in **Read-only recovery mode**. `MarkdownView` header exposes `[data-sb-open-storyboard]` to return.
- plugin-settings-and-vault-bridges: settings tab configures `Storyboards folder` (`Storyboard`), `Attachments subfolder` (`Attachment transfer🚒/Storyboard`), and auto-open toggle (`settingsTab.ts`). Vault bridges power note file picker (`vaultFilePicker.ts`), dropped Vault files (`vaultDrop.ts`), and `[[wikilink]]`/`obsidian://` paste snapshots (`vaultNoteCapture.ts`).
- offline-bundle-and-css-scope: `npm run build:obsidian` builds CJS `dist-obsidian/main.js` (blocks `node:*`, `fs`, `path`, `http`, `https`, `crypto`, `dns`), embeds base64 `Shantell Sans`/`IBM Plex Mono` fonts + `rubber-hose-ui/`, and compiles `styles.css` from `@font-face` + `.sb-obsidian-root`-scoped `app.css` + `obsidianLeafChrome.css` (strictly bounded to `.workspace-leaf-content[data-type="inspiration-storyboard-view"]` by `assertScopedLeafChrome` for transparent borderless leaf headers and dark-mode shields).
- hot-cache-and-host-isolation: `StoryboardBoardCache` (24-entry LRU) + `BoardLayoutCache` synchronously hydrate warm opens via `peekCachedWorkspace()`; `isEventOwnedByShell`, `disableHashSync`, deferred `loadAllRubberHoseControls`, `loading="lazy"` card images, and `TooltipHostContext` (single native Obsidian tooltip source) keep split panes isolated and tooltip-clean.

## How to get to it (user POV)

In Obsidian, click the ribbon `layout-grid` icon to create a new timestamped `.storyboard.md`, or run `Open Inspiration Storyboard` / `Create new storyboard` / `Create new storyboard in current folder` from `⌘P`. Clicking any `.storyboard.md` in File Explorer opens it directly in `StoryboardView` with a transparent borderless header. Switch to Markdown via `⌘P` or File Explorer right-click (`Open as Markdown`), and return via the Markdown header grid icon (`[data-sb-open-storyboard]`).

## Driving it with Playwright & Vitest

```bash
npm test -- tests/obsidianCssScope.test.ts tests/round17-obsidian-seamless-canvas.test.ts tests/obsidianPlugin-blindspots.test.ts tests/obsidianHotCache.test.ts tests/single-file-excalidraw-mode.test.ts tests/wave5-obsidian-identity.test.ts tests/obsidianMainModules.test.ts tests/obsidianTooltipSingleSource.test.tsx tests/obsidianLinkPaste.test.ts tests/round15-ux-polish.test.ts
npm run build:obsidian && node .agents/skills/verify-storyboard/scripts/verify-live.mjs --mode=obsidian
# Staging manual check ONLY (never production vault from dev branches; never --force-boards):
node scripts/install-obsidian-vault.mjs "/Users/troia/Downloads/Storyboard-Dev-Vault"
```

- Automated bundle & CSS scope: `obsidianCssScope.test.ts` checks `scopeCssForObsidian(src/styles/app.css)`, while `round17-obsidian-seamless-canvas.test.ts` verifies built `dist-obsidian/styles.css` and `assertScopedLeafChrome`. `build:obsidian` rejects forbidden Node imports (`fs`/`path`/`http`/`https`/`crypto`/`dns`).
- Manual live Obsidian Electron checklist (verified-unreachable from headless Node/Chrome; requires real Obsidian desktop app + staging vault): ribbon creation, all 4 `⌘P` commands, File Explorer auto-open + warm reopen without loading flash, absence of canvas header `Open as Markdown` button, Markdown toggle & `[data-sb-open-storyboard]` return, recovery page button, adjacent Markdown pane shortcut/IME isolation, single native tooltips, and Vault note drag/paste.

## Gotchas

- `dist-obsidian/` is NOT updated by `npm run build`; always run `npm run build:obsidian` (or `npm run build:all`) before installing or testing in Obsidian.
- Single-file `mountKey` keys on `requestedPath` AND checks `this.mountedFile === this.file` so File Explorer re-clicks never remount `<App>`, while a replaced `TFile` at the same path remounts cleanly.
- `StoryboardView` must never pre-assign `this.file` before `super.setState` and must ignore stale async `setState` / `onCorruptBoards` callbacks.
- Live Obsidian Electron UI checks are manual (`verified-unreachable` without running Obsidian desktop); always report them explicitly in `没验证到的` if not run in Obsidian.
