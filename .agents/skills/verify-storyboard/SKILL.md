---
name: verify-storyboard
description: "Verify Inspiration Storyboard features across the Vite + React Web App (local edit & static public build) and the Obsidian plugin (.storyboard.md). Use whenever modifying a feature, fixing a UI/storage bug, or running a regression sweep alongside prove-it."
---

# Verify Storyboard

Verify user-visible behavior in **Inspiration Storyboard** across its two runtime targets: the Vite + React Web App (`local` dev editor and `public` static Vercel build) and the Obsidian plugin (`dist-obsidian/`, `.storyboard.md` vault files).

Do not duplicate existing tests in `tests/`, rules in `DESIGN.md`, or the `prove-it` delivery standard. Reuse the project's Vitest suites, `scripts/verify-prove-it.mjs` (Playwright + real Chrome), and `build:obsidian` directly.

## Workflow per feature change

1. Read the matching feature file(s) under [`references/features/`](references/features/README.md) before touching code.
2. Confirm expected behavior and past product/design decisions against `DESIGN.md`, `docs/decisions-inspiration-storyboard.md`, `content/boards/making-of-storyboard.json` (`Build Log & Decisions`), `README.md`, and existing tests in `tests/`.
3. Run targeted verification paired with the `prove-it` skill (Vitest + real Chrome Playwright and/or Obsidian plugin build & Vault check).
4. Report concrete evidence and explicitly list uncovered or manual paths (with the blocker) using the `prove-it` format.
5. If a feature, entry point, verification command, or gotcha changed, update the matching file in `references/features/` (and `README.md` if indexed areas changed) in the same change.

## Pick a flow

Confirm which surface the change touches before running commands:

- **Shared React UI / Web Local (`vite dev`):** Run targeted `npm test -- <files>`, then drive the live app via `npm run verify` or a focused Playwright check against `http://127.0.0.1:5174` (after `npm run build` so `vite preview` is fresh).
- **Public Static Build & Mobile (`dist/`):** Run `npm run build` first, verify `dist/public-data.json` and `dist/content/assets/` isolation, then drive `vite preview` at desktop `1440x900` and mobile `390x844`.
- **Obsidian Plugin (`dist-obsidian/`):** Run Obsidian Vitest suites (`vaultAdapter`, `storyboardMarkdown`, `obsidianFetchers`, `obsidianCssScope`, `obsidianPlugin-blindspots`), run `npm run build:obsidian`, and when UI/host behavior changed, install to a test Vault with `node scripts/install-obsidian-vault.mjs "<vaultPath>"` and verify inside Obsidian.

> `npm run verify` temporarily backs up, mutates, and restores `content/boards/agent-spec-debate.json` and `content/site.json`. Never run it concurrently with another process editing `content/`.

## Command surface

Existing repo scripts (`package.json`) and targeted harnesses:

```bash
# 1. Targeted Vitest suites (fast, happy-dom / node)
npm test -- tests/workspaceOverlay.test.ts tests/round15-ux-polish.test.ts
npm test                                    # full 27-file Vitest suite

# 2. Fresh production web build + static preview
npm run build                               # tsc --noEmit && vite build
npm run preview                             # http://127.0.0.1:4173

# 3. Full Playwright + Chrome E2E, text-overflow measurement, proof/ screenshots
npm run verify                              # runs scripts/verify-prove-it.mjs

# 4. Obsidian plugin offline bundle + vault install
npm run build:obsidian                      # tsc --noEmit && build-obsidian-plugin.mjs
node scripts/install-obsidian-vault.mjs "<vaultPath>"
```

## Proof bar

Do not submit "look, it opens" captures or unit-test-only claims for UI work. A proof must exercise the production user path and show observable evidence a skeptical reviewer would accept.

- Drive the running app through real UI controls, registered shortcuts, pointer drags, and normal persistence (`/__local/*` or `VaultAdapter`). Use `page.evaluate` to inspect state after the user path ran, not to invoke internal store functions as primary proof.
- Verify against a fresh build (`npm run build` before `vite preview` / `npm run verify`; `npm run build:obsidian` before Vault checks). Testing a stale `dist/` or `dist-obsidian/` bundle is not evidence.
- Read the relevant file under `references/features/`. Exercise every reachable entry point, mode (`local`, `public`, `obsidian`), and the success / cancel / error / empty / persistence paths the change can affect.
- For broad regression sweeps, walk [`references/features/README.md`](references/features/README.md) top to bottom, then [`multi-surface-journeys.md`](references/features/multi-surface-journeys.md).
- Verify side effects, not just pixels: DOM attributes (`data-verdict`, `data-overlay`, `data-deck-card[data-pos="0"]`), zero console/page errors, text-overflow measurements (per `prove-it`), persisted JSON/Markdown contents, and reload round-trips.
- Deliver evidence in the `prove-it` report format (`做了什么` / `测试` / `截图` / `没验证到的`) and name every skipped or manual path with its blocker.

## Driving conventions

- Prefer accessible roles/names (`getByRole`) and stable data attributes (`[data-node-id]`, `[data-node-wrapper]`, `[data-board-tab-slug]`, `[data-overlay]`, `[data-evidence-drawer]`, `[data-note-inspector]`, `[data-inbox-panel]`, `[data-mobile-stream]`, `[data-stroke-id]`, `[data-edge-id]`). Class selectors are fallbacks.
- Wait on observable end states (`waitForResponse`, `waitFor({ state: 'detached' })`, `data-pos="0"`, `is-dragging` detach), not arbitrary sleeps.
- When running targeted Playwright checks beyond `npm run verify`, use `playwright-core` with `chromium.launch({ channel: 'chrome', headless: true })`, fail on any `console` error or `pageerror`, and protect `content/` with backup/restore.
- Treat live Obsidian Electron host interactions, live external X/Pinterest scraping, and OS-native file drops as manual unless an explicit local fixture or mock boundary covers them; never claim mock coverage as real host proof.

## Feature map

The behavior inventory lives in [`references/features/`](references/features/README.md). Every feature file uses the same four H2s: `Sub-features`, `How to get to it (user POV)`, `Driving it with Playwright & Vitest`, `Gotchas`.
