---
name: verify-storyboard
description: "Verify Inspiration Storyboard features across the Vite + React Web App (local edit & static public build) and the Obsidian plugin (.storyboard.md). Use whenever modifying a feature, fixing a UI/storage bug, or running a regression sweep alongside prove-it."
---

# Verify Storyboard

Verify user-visible behavior in **Inspiration Storyboard** across its two runtime targets: the Vite + React Web App (`local` dev editor and `public` static build) and the Obsidian plugin (`dist-obsidian/`, `.storyboard.md` vault files).

Reuse the project's 72-file Vitest suite, `scripts/prove-it-ui.mjs`, `scripts/bombadil-fuzz.mjs`, `tests/core-performance.bench.ts`, `build:all` / `build:obsidian`, and this skill's isolated live harness [scripts/verify-live.mjs](scripts/verify-live.mjs).

## Workflow per feature change

1. Read the matching feature file(s) under [`references/features/`](references/features/README.md) before touching code (plus [`multi-surface-journeys.md`](references/features/multi-surface-journeys.md) when touching overlays, shortcuts, undo/redo, persistence, or Web ↔ Obsidian parity).
2. Confirm expected behavior and guardrails against `AGENTS.md`, `DESIGN.md`, `docs/invariants-and-proofs.md`, `docs/decisions-inspiration-storyboard.md`, and existing tests in `tests/`.
3. Run targeted verification across all affected dimensions (functional, visual/layout, perf/render isolation, persistence/integrity, architecture guardrails, dual-host parity) paired with `prove-it`.
4. Deliver concrete evidence in the `prove-it` report format (`做了什么` / `测试` / `截图` / `没验证到的`) and explicitly list every manual or `verified-unreachable` path with its concrete prerequisite.
5. Update any changed entry points, selectors, commands, or gotchas in `references/features/` (and `README.md` if indexed areas changed) in the same change.

## Verification matrix (six capabilities)

| Capability | Primary automated commands | Manual / unreachable boundary |
|---|---|---|
| Functional correctness | Targeted `npm test -- tests/...`, `node .agents/skills/verify-storyboard/scripts/verify-live.mjs --mode=local` | Live external X/Pinterest/GitHub/Granola network fetches (mocked at boundary in Vitest/Playwright); OS-native drag-drop into window |
| Visual quality & 3-viewport layout | `node scripts/prove-it-ui.mjs http://127.0.0.1:5174/ <tmpOutDir>` (or `--mode=local` in `verify-live.mjs`) across `1440×900`, `1024×760`, `820×700`, plus `--mode=public` (`1440×900` + `390×844`) | Visual inspection of rendered screenshots inside real Obsidian Electron dark/light themes |
| Performance & render isolation | `npm test -- tests/renderIsolationPerf.test.tsx tests/deckSwipePerf.test.ts tests/perf-optimizations.test.ts tests/wave6-large-board-complexity.test.tsx` + `verify-live.mjs --mode=bench` (`tests/core-performance.bench.ts`) | Real 120Hz trackpad momentum feel & GPU frame pacing on physical hardware |
| Data persistence & integrity | `npm test -- tests/storyboardMarkdown.test.ts tests/vaultAdapter.test.ts tests/vaultAdapterModules.test.ts tests/obsidianHotCache.test.ts tests/wave1-undo-safety.test.tsx tests/wave2-save-queue-safety.test.tsx tests/wave3-merge-and-id-safety.test.ts tests/wave4-markdown-lossless.test.ts tests/wave5-obsidian-identity.test.ts` + `--mode=obsidian` | Real multi-device Obsidian Sync conflict timing on disk |
| Regression & architecture guardrails | `npm test` (full 72-file Vitest suite incl. `tests/architectureGuardrails.test.ts`, `tests/all-bugs-property.test.ts`, `tests/implicit-invariants.test.ts`), `node scripts/bombadil-fuzz.mjs --seeds 2 --steps 60 --artifact-dir /tmp/sb-bombadil` | Long-horizon multi-hour exploratory fuzzing |
| Dual-host (Web local/public/mobile + Obsidian) | `npm run build:all` + `node .agents/skills/verify-storyboard/scripts/verify-live.mjs --mode=all` | Real Obsidian Electron host (ribbon click, `⌘P` commands, File Explorer menu, split-pane IME/keyboard isolation, native drag-drop); staging vault only (`/Users/troia/Downloads/Storyboard-Dev-Vault`), **never** touch production vault `/Users/troia/Haku & Troia 🧠` from dev branches or with `--force-boards` |

## Command surface

```bash
# 1. Targeted or full 72-file Vitest suite (includes architectureGuardrails & perf tests)
npm test -- tests/architectureGuardrails.test.ts tests/renderIsolationPerf.test.tsx
npm test                                    # full 72-file Vitest suite (excl. standalone .bench.ts)

# 2. Fresh Web + Obsidian bundles (always build fresh before preview or Obsidian checks)
npm run build:all                           # typecheck + vite build (dist/) + build-obsidian-plugin (dist-obsidian/)
npm run build                               # web only (tsc --noEmit && vite build)
npm run build:obsidian                      # obsidian plugin only (tsc --noEmit && build-obsidian-plugin.mjs)

# 3. Reusable isolated live verification harness (auto backup/restore content/, auto server teardown)
node .agents/skills/verify-storyboard/scripts/verify-live.mjs --mode=all
node .agents/skills/verify-storyboard/scripts/verify-live.mjs --mode=local      # prove-it-ui 3-vp + all web-local flows
node .agents/skills/verify-storyboard/scripts/verify-live.mjs --mode=public     # dist/ isolation + preview desktop & 390px mobile
node .agents/skills/verify-storyboard/scripts/verify-live.mjs --mode=obsidian   # dist-obsidian/ + disposable temp vault install
node .agents/skills/verify-storyboard/scripts/verify-live.mjs --mode=bench      # esbuild + node tests/core-performance.bench.ts

# 4. Direct layout check (pass 3rd arg outside repo so proof/ is not dirtied; requires vite dev running)
node scripts/prove-it-ui.mjs http://127.0.0.1:5174/ /tmp/sb-prove-it

# 5. Isolated Playwright invariant fuzzing (runs in a temp snapshot; never mutates repo content/)
node scripts/bombadil-fuzz.mjs --seeds 2 --steps 60 --artifact-dir /tmp/sb-bombadil

# 6. Staging Obsidian vault install (dev branches -> Staging ONLY; never use --force-boards)
node scripts/install-obsidian-vault.mjs "/Users/troia/Downloads/Storyboard-Dev-Vault"
```

## Launch, health-check & teardown discipline

- **Long-lived server for UI drives**: run one `vite dev` (`:5174`) or `vite preview` (`:4173`) per phase and drive features serially. Always health-check before the first drive (`GET /__local/workspace` returns `200` with `mode === "local"`; preview root returns `200`).
- **Protect `content/`**: any live drive against `vite dev` mutates `content/`. Either use `scripts/verify-live.mjs` (which backs up and restores `content/` with byte-for-byte diff verification in `finally`) or back up `content/` before driving and restore it afterward.
- **Keep repo clean**: pass an explicit output directory under `/tmp` or scratch when calling `scripts/prove-it-ui.mjs` or `scripts/bombadil-fuzz.mjs` so untracked `proof/` artifacts are not left in the workspace.
- **Reset wedged UI states**: unwind open overlays/menus with `Escape` between independent drives, and tear down every started server process on exit. Evidence artifacts stay in the chosen temp/scratch output directory.
- **Vault safety (`AGENTS.md`)**: automated checks must use a disposable `os.tmpdir()` vault. Never install from a dev branch into `/Users/troia/Haku & Troia 🧠`, and never pass `--force-boards` to any real vault.

## Proof bar

- Drive real UI controls, registered shortcuts, pointer drags, and normal persistence (`/__local/*` or `VaultAdapter`). Use `page.evaluate` only to inspect state or compute SVG path midpoints after driving, never to invoke internal store functions as primary proof.
- Always test a fresh build (`npm run build` / `npm run build:all` before `vite preview`; `npm run build:obsidian` before Vault checks).
- Verify side effects, not just pixels: DOM attributes (`data-verdict`, `data-pinned`, `data-overlay`, `data-deck-card[data-pos="0"]`, `data-font-size`), zero unexpected console/page errors, text-overflow measurements, persisted JSON/Markdown contents, and reload round-trips.
- For broad regression sweeps, walk [`references/features/README.md`](references/features/README.md) top to bottom, finishing with [`multi-surface-journeys.md`](references/features/multi-surface-journeys.md).

## Driving conventions

- Prefer accessible roles/names (`getByRole`) and stable data attributes (`[data-node-id]`, `[data-node-wrapper]`, `[data-board-tab-slug]`, `[data-overlay]`, `[data-evidence-drawer]`, `[data-note-inspector]`, `[data-inbox-panel]`, `[data-mobile-stream]`, `[data-stroke-id]`, `[data-edge-id]`, `[data-free-text-id]`, `[data-lasso-selection-box]`).
- Watch accessible-name vs visible-text differences: e.g., `MobileStream` `"Keep Only"` has `aria-label="Show kept cards only"`, and `BoardContextMenu` `"Rename board…"` has `aria-label="Rename board"`.
- Target `.sb-canvas-stage` (not `[data-canvas-bg="true"]`, which matches 3 elements: `.sb-canvas-stage`, `.sb-dot-grid`, `.sb-world`) for strict Playwright locators, and keep synthetic canvas pointer starts clear of the left `.sb-hose-nav-overlay` (176px wide).
- When clicking curved SVG `.sb-edge-hit` or `.sb-stroke-hit` paths, click a point on the path (`getPointAtLength(len / 2)` mapped through `getScreenCTM()`) rather than the bounding-box center.
- Expect HTTP `201` on `POST /__local/boards`, `POST /__local/inbox/capture-url`, and `POST /__local/inbox/paste-image`; `200` on `PUT`, `POST .../promote`, `POST .../demote`, and `POST /__local/refetch-url`; `204` on `DELETE`.
- Treat live Obsidian Electron host clicks, OS-native file drops, and live third-party X/Pinterest/GitHub/Granola scraping as `verified-unreachable` / manual unless exercised via a documented local fixture or mock boundary; never claim mock coverage as real host proof.

## Feature map

The behavior inventory lives in [`references/features/`](references/features/README.md). Every feature file uses the same four H2s: `Sub-features`, `How to get to it (user POV)`, `Driving it with Playwright & Vitest`, `Gotchas`.
