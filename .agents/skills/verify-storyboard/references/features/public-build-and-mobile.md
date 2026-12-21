# Public static build and mobile stream

Read-only Vercel production output (`dist/`): private data stripping, asset pruning, desktop `PUBLIC` mode, and responsive `< 768px` `MobileStream`.

## Sub-features

- static-publish-filter: `npm run build` generates `dist/public-data.json` containing only `published: true` boards (in `site.boardOrder`) and empty `inbox`.
- referenced-asset-pruning: build copies only images referenced by published boards into `dist/content/assets/`, excluding private draft and inbox-only files.
- public-desktop-readonly: `vite preview` renders `.sb-mode-pill` (`PUBLIC`), hides `.sb-pub-toggle`, `+` new board, delete board, edit tools, and Inbox.
- mobile-stream-layout: viewport `< 768px` switches to `[data-mobile-stream]` with zero horizontal overflow (`scrollWidth <= innerWidth`).
- mobile-filters-and-search: `.sb-mobile-search` filters across card text, GitHub fields, AI reads, and margin notes; chips filter by board, source kind (`X`/`PINTEREST`/`GITHUB`/`SCREENSHOT`), and `Keep Only`.
- mobile-readonly-overlays: tapping a source card opens read-only `EvidenceDrawer`; tapping an AI/pink note opens read-only `NoteInspector`.

## How to get to it (user POV)

Build with `npm run build`, serve with `npm run preview` (`http://127.0.0.1:4173`), and browse at desktop (`1440x900`) or mobile (`390x844`). On mobile, type in the search bar or tap board/source/`Keep Only` chips; tap any card or note to read it and tap backdrop or `Esc` to close.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/marginNoteParity.test.ts tests/publishFilter.test.ts tests/localApiPlugin.test.ts tests/store.test.ts
npm run build && npm run verify   # verifies desktop 1440x900 PUBLIC isolation + mobile 390x844 MobileStream search & overflow
```

- Static isolation: inspect `dist/public-data.json` (`mode === 'public'`, `inbox.length === 0`, every board has `published: true`) and confirm draft board tabs (e.g., `Palette Studies`) have count `0` on `vite preview`.
- Mobile checks: at `390x844`, wait for `[data-mobile-stream]`, assert `document.documentElement.scrollWidth <= window.innerWidth`, assert initial `.sb-source-card` count equals total items across published boards, type a query into `.sb-mobile-search`, and confirm count narrows then restores on clear.

## Gotchas

- Published collaborator reads and margin notes display `keep` and `reject` marks without edit controls. Unmarked notes omit `verdict`. Notes attached to private `vaultLink` cards are stripped regardless of mark.
- `vite preview` serves the last `dist/` output; always run `npm run build` after any `src/` or `content/` change before verifying preview.
- In `dev` mode (`import.meta.env.DEV`), `loadWorkspace()` hits `/__local/workspace` first; only production builds fall back to `/public-data.json`.
- `MobileStream` forces `editable={false}` on both `EvidenceDrawer` and `NoteInspector` even in local dev mode (`window.innerWidth < 768`).
- `boardOrder` from `content/site.json` controls which published board opens first on public desktop; verify after reordering if you touch `boardOrder.ts`.
