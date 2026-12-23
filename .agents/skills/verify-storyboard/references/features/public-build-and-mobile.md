# Public static build and mobile stream

Read-only static production output (`dist/`, built by `vite.config.ts` + `localStoryboardPlugin.closeBundle` + `src/core/publishFilter.ts`): private data stripping, asset pruning, desktop `public` mode, and responsive `< 768px` `MobileStream`.

## Sub-features

- static-publish-filter: `npm run build` generates `dist/public-data.json` (`mode: "public"`, `inbox: []`) containing only `published: true` boards ordered by `site.boardOrder`, allowlisting `articleData`/`githubData`/`rating`/`strokes`/`texts`/`connections` while stripping `vaultLink` cards, notes attached to `vaultLink` cards, dangling edges, and `'none'` note verdicts.
- referenced-asset-pruning: build copies only assets referenced by published boards into `dist/content/assets/`, prunes stale assets, and fails closed on symlinked files (`O_NOFOLLOW`).
- public-desktop-readonly: `vite preview` at desktop (`>=768px`) renders `.sb-hose-nav-overlay` with only published boards and hides `.sb-station-more`, `.sb-board-tab.add-tab`, `.sb-draft-tag`, `.sb-tab-grip`, `.sb-arc-add-proj`, `.sb-tool-inbox`, `.sb-ink-group`, and all edit tools — leaving only `V` (Select), `H` (Pan), `F` (Fit/Step), and `.sb-zoom-pill`.
- mobile-stream-layout-and-hash: viewport `< 768px` switches to `[data-mobile-stream]` with zero horizontal overflow (`scrollWidth <= innerWidth`) and supports `#board=<slug>` deep-link & `hashchange` board pre-selection.
- mobile-filters-and-search: `.sb-mobile-search` filters across card text, `articleData`, `githubData`, `pinterestData`, `screenshotData.caption`, tags, AI reads, and margin notes (`filterItemsForStream`); chips filter by board, source (`All Sources`, `X`, `PINTEREST`, `GITHUB`, `SCREENSHOT`), and `Keep Only` (`aria-label="Show kept cards only"`).
- mobile-readonly-overlays: tapping a source card opens read-only `EvidenceDrawer`; tapping an AI or pink note opens read-only `NoteInspector` (no plunger, edit controls, or `Locate on board`).

## How to get to it (user POV)

Build fresh with `npm run build` (or `npm run build:all`), serve with `npm run preview` (`http://127.0.0.1:4173`), and browse at desktop (`1440×900`) or mobile (`390×844`). On mobile, search or tap board/source/`Keep Only` chips; tap any card or note to read it and tap backdrop or press `Esc` to close.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/publishFilter.test.ts tests/localApiPlugin.test.ts tests/marginNoteParity.test.ts tests/store.test.ts tests/round22-projects-wavy-hose-vault-links.test.ts tests/round15-ux-polish.test.ts tests/round12-blindspots.test.ts
npm run build && node .agents/skills/verify-storyboard/scripts/verify-live.mjs --mode=public
```

- Static isolation: inspect `dist/public-data.json` (`mode === 'public'`, `inbox.length === 0`, every board `published === true`, zero `vaultLink` items) and assert `dist/content/assets/` equals the exact set of `/content/assets/...` filenames referenced in `dist/public-data.json`.
- Desktop read-only (`1440×900`): verify `.sb-station-more, .sb-board-tab.add-tab, .sb-draft-tag, .sb-tool-inbox, .sb-ink-group` count is `0` and `.sb-toolbar .sb-tool-btn .sb-tool-key` text equals `['V', 'H', 'F']`.
- Mobile (`390×844`): assert `[data-mobile-stream]` has `scrollWidth <= innerWidth`, card count matches total items across published boards, `.sb-mobile-search` and `getByRole('button', { name: 'Show kept cards only' })` narrow/restore results, and both overlays open strictly read-only.

## Gotchas

- Legacy `.sb-mode-pill` (`PUBLIC` badge), `.sb-pub-toggle`, and `.sb-board-del-btn` do not exist in current source; verify public desktop read-only via hidden `WavyHoseNav`/toolbar edit controls instead.
- `MobileStream` chip `"Keep Only"` has `aria-label="Show kept cards only"` (and source/board chips have `"Show X cards"` / `"Show all boards"`), so Playwright `getByRole('button', { name })` must match the `aria-label`.
- `content/boards/` currently ships published boards (`agent-spec-debate`, `making-of-storyboard`) with no built-in draft board (`Palette Studies` no longer exists); test draft stripping via `publishFilter.test.ts` / `localApiPlugin.test.ts` or a temporary draft before restoring `content/`.
- Always run a fresh `npm run build` after any `src/` or `content/` edit before testing `vite preview`. In `DEV`, `loadWorkspace()` tries `/__local/workspace` first and falls back to `/public-data.json` if unavailable; production builds fetch `/public-data.json` directly.
- `MobileStream` omits an `OTHER` chip (shown under `All Sources`), renders at most one AI + one pink note per card via `.find()`, and forces `editable={false}` even in local dev mode (`innerWidth < 768`).
