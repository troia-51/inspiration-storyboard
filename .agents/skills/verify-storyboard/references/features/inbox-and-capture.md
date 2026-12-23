# Inbox and capture

Private Manila Folder Inbox (`[data-inbox-panel]`, `InboxPanel` + `useInboxCapture` + `useInboxDragController` + `useCanvasPaste` + `src/core/sourceFetchCore.ts` / `articleExtractor.ts` / `granolaExtractor.ts`): rich URL capture, image upload & clipboard paste, drag-to-board & `Pin`, peel-to-demote, silent card auto-refresh endpoint, and SSRF/media validation.

## Sub-features

- manila-folder-panel: toggled by `I` or toolbar `.sb-tool-inbox` (`Inbox (N)`); hidden in `PUBLIC` read-only mode. Opening focuses `#sb-url-input`.
- rich-url-capture: submits `#sb-url-input` (`Drop`) to `POST /__local/inbox/capture-url` (`201`, Web) or `captureUrlInObsidian` (Obsidian). Parses X/FxTwitter + X Articles, GitHub `repo` (+ `README.md`), `blob`, `issue`, and `pr` targets, general web articles/blogs (`articleData` Markdown + cached inline images, up to `120_000` chars), Granola shared meeting notes (`notes.granola.ai` Next.js RSC Flight payload -> ProseMirror Markdown or `original_content` fallback, refusing `unauthorized: true`), Pinterest/OG pages, and same-vault Obsidian links (`[[...]]` / `obsidian://`).
- silent-refetch-endpoint: `POST /__local/refetch-url` (`200`) and `vaultAdapter.refetchUrl` re-fetch opened URL cards silently (`useSilentCardRefresh`, 5-min cooldown) without writing to `inbox.json`.
- image-upload-and-paste: `Image` file input reveals optional caption input and saves via `POST /__local/inbox/paste-image` (`201`). Global `⌘V` (`useCanvasPaste`) catches clipboard `image/*` outside text inputs (and also allows image-only paste inside `#sb-url-input`), plus Obsidian local links on canvas paste when no overlay is open.
- drag-to-board-pin-and-demote: dragging a `[data-inbox-item]` row `>6px` spawns `[data-inbox-drag-ghost]` and drops directly at projected world coordinates (`POST /__local/inbox/:id/promote`, `200`); `Pin` uses smart-center placement and shows the session `"Peel corner left to return"` hint for older cards. Peeling a regular card back off the canvas calls `POST /__local/boards/:id/demote` (`200`).
- feedback-and-inline-delete: newest capture highlights `[data-inbox-fresh="true"]` for `200ms`; capture/promote/delete errors render in `.sb-pocket-error[role="alert"]` while preserving `#sb-url-input`. Clicking `.sb-pocket-rm` reveals inline `[data-inbox-confirm-delete]` / `[data-inbox-cancel-delete]`.
- ssrf-and-size-guards: blocks private/loopback/local URLs and mismatched image magic bytes. Local Web server enforces **`10 MiB`** image cap (`4 MiB` metadata, supports `avif`); Obsidian enforces **`12 MiB`** image cap and rejects `image/avif`.

## How to get to it (user POV)

In local web mode or Obsidian, click `Inbox (N)` or press `I`. Paste any supported URL (X, GitHub, blog, Granola share link, Pinterest, or Obsidian link) and click `Drop`, click `Image` to upload with an optional caption, or press `⌘V` with a screenshot on the clipboard. Drag a waiting slip directly onto the canvas or click `Pin` to place it; click `×` -> `Delete` to remove it.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/fetchers.test.ts tests/localApiPlugin.test.ts tests/obsidianFetchers.test.ts tests/articleExtractor.test.ts tests/granolaExtractor.test.ts tests/inboxDragController.test.ts tests/round18-inbox-ux.test.ts tests/urlCaptureFeedback.test.ts tests/silentCardAutoRefresh.test.tsx tests/obsidianLinkPaste.test.ts
node .agents/skills/verify-storyboard/scripts/verify-live.mjs --mode=local
```

- Local API & extractors: use Vitest boundary mocks for FxTwitter, GitHub API, blog HTML, and Granola RSC payloads rather than live external uptime.
- Live browser flow: open Inbox (`I`), submit an invalid URL -> assert `.sb-pocket-error[role="alert"]` and `#sb-url-input` value preserved; upload a valid PNG -> await `POST /__local/inbox/paste-image` (`201`); drag `[data-inbox-item]` onto canvas -> assert `[data-inbox-drag-ghost]` + `promote` (`200`) + `.sb-source-card`; peel card leftward >52% -> await `demote` (`200`); reopen Inbox -> `.sb-pocket-rm` -> `[data-inbox-confirm-delete]` removes the slip.

## Gotchas

- `POST /__local/inbox/capture-url` and `POST /__local/inbox/paste-image` return HTTP `201`; `promote`, `demote`, and `refetch-url` return `200`. Submitting an invalid URL triggers an expected `400 Bad Request` console log from the browser — filter only that intentional negative case when asserting zero unexpected console errors.
- `⌘V` ignores text inputs EXCEPT image-only pastes into `#sb-url-input`, and ignores events outside `.sb-app-shell` (critical in multi-pane Obsidian).
- If another overlay opens while a paste upload is in flight, `handlePasteImageFile` intentionally does not steal focus back to Inbox.
- Obsidian rejects `image/avif` (`sourceFetchCore.ts`) even though `<input type="file" accept="...">` lists it for Web parity.
- `content/inbox.json` is strictly private and must never appear in `dist/public-data.json`.
