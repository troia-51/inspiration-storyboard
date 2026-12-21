# Inbox and capture

Private Manila Folder Inbox (`[data-inbox-panel]`): URL capture (X/GitHub/Pinterest), image upload with optional caption, global `⌘V` screenshot paste, and Pin-to-board.

## Sub-features

- manila-folder-panel: toggled by `I` or toolbar `Inbox (N)` button; hidden completely in `PUBLIC` read-only mode.
- url-capture: submits `#sb-url-input` (`Drop`) to `/__local/inbox/capture-url` (Web) or `captureUrlInObsidian` (Obsidian); parses X/FxTwitter + X Articles, GitHub repos, Pinterest/OG pages, caching images locally.
- image-upload-caption: `Image` file input (`png`/`jpeg`/`webp`/`gif`/`avif`) reveals optional caption input and saves asset + inbox entry.
- global-clipboard-paste: `⌘V` anywhere outside text inputs catches clipboard `image/*` files, saves via `paste-image`, and opens Inbox if no overlay was active.
- promote-and-delete: `Pin` or drag-to-canvas promotes a waiting paper slip (`[data-inbox-item]`) onto the active board and closes Inbox; `×` deletes the slip from Inbox with inline confirmation.
- cohesive-right-feedback: Inbox URL capture, image paste, Inbox Obsidian links, and backlog Pin/drag feedback stay anchored on `[data-dock-anchor="right"]`, rotating all 9 bundled Rubber Hose characters without back-to-back repeats; dragging/pinning a slip captured in the current Inbox session finishes as one continuous flow with no second bottom-left toast, while capture/promote/delete failures clear positive animations and show `.sb-pocket-error[role="alert"]` in place.
- ssrf-and-size-guards: blocks private/loopback/local URLs and rejects images exceeding `12 MiB` or mismatched magic bytes.

## How to get to it (user POV)

In local web mode or Obsidian, click the toolbar `Inbox (N)` button or press `I`. Paste a URL and click `Drop`, click `Image` to pick a file (optionally typing a caption), or press `⌘V` on the canvas with an image on the clipboard. Click `Pin` on a row to move it to the active board, or `×` to remove it.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/fetchers.test.ts tests/localApiPlugin.test.ts tests/obsidianFetchers.test.ts tests/urlCaptureFeedback.test.ts tests/characterCast.test.ts
npm run verify   # opens Inbox, verifies [data-inbox-item] count matches content/inbox.json, closes cleanly
```

- Local API capture & promote: test against `ContentRepository` / `/__local/inbox/*` in `localApiPlugin.test.ts` (avoid relying on live X/Pinterest uptime for deterministic pass/fail).
- Browser UI: click `getByRole('button', { name: /Inbox/ })`, assert `[data-inbox-panel]` visible and `[data-inbox-item]` count matches `content/inbox.json`, test `Pin` adds `.sb-source-card` and decrements badge, then verify `Close inbox` or `Esc` closes.

## Gotchas

- `⌘V` paste is ignored when `isEditingTarget(e.target)` is true or when the event originates outside `.sb-app-shell` (critical in multi-pane Obsidian windows).
- If the user opens another overlay while a paste upload is in flight, `handlePasteImageFile` intentionally does NOT hijack focus back to Inbox.
- Live X (`api.fxtwitter.com`) and Pinterest network captures can fail or rate-limit; mark live external scraping manual/network-gated and use mocked boundary responses in Vitest.
- `content/inbox.json` is strictly private and must never appear in `dist/public-data.json`.
