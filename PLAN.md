# Implementation Plan: Inspiration & Engineering Storyboard

Project root: `/Users/troia/.gemini/antigravity/scratch/inspiration-storyboard`

## 1. Goal & Non-Negotiables
Build a local-first visual inspiration & engineering judgment library modeled on Thariq's Storyboard canvas, deployed as a read-only static personal website on Vercel.

Confirmed architectural decisions (from `docs/decisions-inspiration-storyboard.md`):
- **Local editor + static public build (Vercel)**: Editing, `Cmd+V` screenshot upload, URL metadata capture, and Inbox/Draft management run ONLY in local `vite dev`. Production `vite build` strips Inbox and every board with `published: false` into a static `public-data.json` bundle.
- **No extra LLM API key**: All data lives in readable JSON under `content/` (`site.json`, `inbox.json`, `boards/*.json`) and `content/assets/`. Local coding agents write structured lavender AI breakdown cards directly into JSON.
- **1:1 Native X Card + Fallback**: X URLs are captured locally via `api.fxtwitter.com` (normal tweets + X Articles), caching avatars and media into `content/assets/` so public builds never hotlink or break. Screenshots via `Cmd+V` and manual text paste act as fallback.
- **Three layers on the canvas**:
  1. Visual source cards (X native card, Pinterest image card, GitHub repo/skill card, Screenshot card) + click opens right-side Original Evidence Drawer.
  2. Lavender AI structural breakdown cards (source-specific schema, concise, zero generic summary slop).
  3. Pink personal judgment notes, red keeper frame (`verdict: 'keep'`), red cross reject stamp (`verdict: 'reject'`), and curved SVG connector arrows with optional labels.
- **MVP boundary**: No Freehand Pen in v1. Desktop renders infinite dot-grid canvas + minimap + zoom; mobile public view (`< 768px`) automatically switches to a responsive visual card stream + filters.

## 2. Strict File Ownership Boundary

### Owned by GPT (`gpt-6.3-astra`) — Logic, Persistence, Fetchers & Tests ONLY
GPT MUST NOT create or modify any React UI components or CSS files (`src/components/**`, `src/styles/**`, `src/App.tsx`, `src/main.tsx`, `index.html`).
- `src/core/types.ts` — Canonical TypeScript interfaces and runtime validators/guards.
- `src/core/store.ts` — Pure domain operations (create/move/update/delete canvas cards, connect/edit/delete arrows, add/edit/delete pink judgment notes, set keeper/reject verdict, promote Inbox item to Board, create/rename/toggle-publish Board, search/filter items for mobile stream).
- `src/core/publishFilter.ts` — Pure static-publish sanitizer that strips Inbox, strips `published: false` boards, strips private draft fields, and returns the exact list of referenced local asset paths so unreferenced/private assets are never leaked into `dist/`.
- `src/server/fetchers.ts` — URL parser + local metadata & asset fetcher for X (`api.fxtwitter.com`, handling both standard tweets and `tweet.article` X Articles, downloading avatar & media images to `content/assets/`), GitHub (repo metadata + OG image), Pinterest (OG image + title), and generic URLs, with clean error handling and offline/injected fetch support for deterministic testing.
- `src/server/localApiPlugin.ts` — Vite plugin providing:
  - Dev-only `/__local/*` JSON/multipart/base64 endpoints: `GET /__local/workspace`, `PUT /__local/boards/:id`, `POST /__local/boards`, `DELETE /__local/boards/:id`, `POST /__local/inbox/capture-url`, `POST /__local/inbox/paste-image`, `DELETE /__local/inbox/:id`, `POST /__local/inbox/:id/promote`, and serving `/content/assets/*`.
  - Production build (`generateBundle` / `closeBundle`): runs `buildPublicSnapshot()` via `publishFilter.ts`, emits `public-data.json` containing ONLY `site` + `published: true` boards, and copies ONLY referenced `content/assets/*` into `dist/content/assets/`.
- `scripts/seed-real-x.mjs` — Script to fetch the 5 real seed X URLs (`trq212` + `poteto` Spec vs Iterative debate), download their avatars/media into `content/assets/`, and populate `content/site.json`, `content/inbox.json`, and `content/boards/agent-spec-debate.json`.
- `tests/*.test.ts` — Vitest behavioral test suite covering `store.ts`, `publishFilter.ts`, `fetchers.ts`, and `localApiPlugin.ts` (real temp directories, real file writes, real publish leak prevention tests).

### Owned by Neon (Gemini 4 Neon) — Frontend UI, Storyboard Canvas & Visual Craft
- `index.html`, `src/main.tsx`, `src/App.tsx`
- `src/components/StoryboardCanvas.tsx` (infinite dot-grid pan/zoom, card dragging, curved SVG arrows with labels, minimap, floating toolbar)
- `src/components/SourceCard.tsx` (native X card matching `@poteto` reference, X Article preview, Pinterest visual card, GitHub repo/skill card, Screenshot card, keeper red border & reject red X overlay)
- `src/components/NoteCard.tsx` (lavender AI structural breakdown card + pink editable personal judgment note card)
- `src/components/EvidenceDrawer.tsx` (right-side original evidence drawer with full text, media, source link, breakdown, notes, verdict toggles)
- `src/components/InboxPanel.tsx` (local-only Inbox drawer with URL capture + `Cmd+V` screenshot paste + promote-to-board)
- `src/components/MobileStream.tsx` (responsive `< 768px` public card stream + board/source/verdict filters)
- `src/styles/app.css`

## 3. Data Shapes (`content/`)

```text
content/
  site.json            # { title, subtitle, author, handle, bio }
  inbox.json           # { items: InboxItem[] } (LOCAL ONLY, stripped on build)
  boards/
    <slug>.json        # BoardDocument { id, slug, title, description, published, updatedAt, items, aiNotes, judgmentNotes, connections }
  assets/
    <hash>.<ext>       # Local cached avatars, tweet media, pasted screenshots
```

Key contract details:
- Every canvas node (`SourceCard`, `AINoteCard`, `JudgmentNoteCard`) has `{ id, x, y, width }` so arrows can connect ANY two node IDs (`fromId -> toId`) with optional `label` and `style`.
- `verdict`: `'none' | 'keep' | 'reject'` on any `CanvasItem`.
- `AIBreakdown` is discriminated by `sourceKind`:
  - `x`: `{ problem, tradeoff, agentPattern, boundary }`
  - `pinterest`: `{ layout, palette, typography, whyItWorks }`
  - `github`: `{ purpose, replaces, whenToUse, friction }`
  - `other`: `{ keyTakeaway, tradeoff, whenToUse }`
- Local asset URLs are normalized to `/content/assets/<filename>` so both `vite dev` and Vercel static `dist/` resolve them cleanly without absolute filesystem paths.

## 4. Verification Plan (`prove-it`)
1. `npm test` (Vitest): all logic, fetcher, persistence, and publish-isolation tests pass (including regression tests GPT writes for any Neon blind spots).
2. `npm run build`: clean TypeScript check + Vite static production bundle; verify `dist/public-data.json` contains zero Inbox items, zero `published: false` boards, and `dist/content/assets/` contains zero private-only assets.
3. Use `scripts/prove-it-ui.mjs` for local navigation and note layout checks. Run the remaining Playwright journeys separately.
   - Drives real local edit mode (load 5 real X cards, click card -> Evidence Drawer opens, toggle verdict, add pink judgment note, add arrow, paste/add Inbox item, reload -> persists).
   - Drives real production build preview (`vite preview`) at desktop `1440x900` (read-only, no edit controls, no drafts) and mobile `390x844` (switches to MobileStream cleanly).
   - Measures text bounding boxes (`getBoundingClientRect`) on visible canvas cards and SVG arrow labels, including a 3-fault synthetic calibration pass per `prove-it/references/measure-text.md`.
   - Fails immediately on any console error or uncaught page error; saves desktop and mobile screenshots.
