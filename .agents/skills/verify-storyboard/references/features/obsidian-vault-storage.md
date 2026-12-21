# Obsidian vault storage and Markdown format

Vault persistence (`src/core/storyboardMarkdown.ts`, `src/obsidian/vaultAdapter.ts`, `src/obsidian/obsidianFetchers.ts`, `scripts/install-obsidian-vault.mjs`): lossless `.storyboard.md` round-trips, 3-way merge, conflict protection, and offline attachments.

## Sub-features

- storyboard-markdown-format: stores YAML frontmatter (`storyboard-plugin: parsed`, IDs, slug, published, preserved custom YAML), readable bullet index (including `## Margin Notes` and optional `## Canvas Text`), `## Embedded Files` wikilinks, and lossless `## Board Data` JSON fence.
- serialized-vault-adapter: per-board and workspace write queues (`hostQueues`) prevent overlapping writes across multiple panes sharing one `ObsidianVaultHost`.
- four-layer-hot-cache-invalidation: `StoryboardBoardCache` + `BoardLayoutCache` stay consistent under external edits and Obsidian Sync via (1) `vault.on('modify'|'delete'|'rename'|'create')` instant eviction (with exact-size self-write token suppression only when `vault.process` actually mutates bytes), (2) synchronous `TFile.stat` (`mtime` + `size`) stamp guard, (3) post-paint `revalidateWorkspace()` raw disk comparison, and (4) `vault.process` 3-way merge / conflict guard on every save.
- three-way-board-merge: `mergeBoard` reconciles concurrent edits by stable node/edge/stroke/text `id` and throws on true field conflicts instead of silently clobbering disk edits.
- conflict-corrupt-recovery: unresolved Git/Sync conflict markers or malformed JSON mark the file protected, block overwrites, and render `Read-only recovery mode` with `Open as Markdown`.
- obsidian-url-and-image-capture: `obsidianFetchers.ts` fetches X/GitHub/OG via Obsidian `requestUrl`, enforces `12 MiB` cap + SSRF host block, validates image magic bytes, and deduplicates attachments by SHA-256 (with pure-JS fallback when SubtleCrypto is unavailable).
- vault-installer-migration: `scripts/install-obsidian-vault.mjs` copies plugin files without overwriting `data.json`, migrates `content/boards/*.json` + assets idempotently, and enables the plugin in `community-plugins.json`.

## How to get to it (user POV)

Boards live as `<Title>.storyboard.md` inside the configured `Storyboards folder` (default `Storyboard`), with cached media under `Attachments subfolder` (`Attachment transfer🚒/Storyboard`). Editing notes/cards saves automatically; editing custom YAML or notes outside managed sections in Markdown preserves them. If a file has sync conflict markers, opening it shows a red alert and an `Open as Markdown` recovery button.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/marginNoteParity.test.ts tests/storyboardMarkdown.test.ts tests/vaultAdapter.test.ts tests/obsidianFetchers.test.ts tests/obsidianPlugin-blindspots.test.ts tests/obsidianHotCache.test.ts
npm run build:obsidian
```

- Persistence round-trip: `storyboardMarkdown.test.ts` and `vaultAdapter.test.ts` cover custom frontmatter preservation, wikilink asset rewriting, concurrent multi-pane merges, board delete -> undo restore, and refusal to overwrite corrupt/conflicted files.
- Installer check: run `node scripts/install-obsidian-vault.mjs "<tempTestVault>"` on a disposable vault folder containing `.obsidian/`, verify `main.js`, `styles.css`, `manifest.json`, `rubber-hose-ui/`, migrated `.storyboard.md`, and `community-plugins.json` without touching an existing `data.json`.

## Gotchas

- Margin note verdicts (`keep` / `reject`) serialize in both `## Margin Notes` bullets and `## Board Data` JSON, and clearing to `none` omits the `verdict` key; concurrent text + verdict edits merge cleanly across panes via `mergeBoard`.
- Passing `--force-boards` to `install-obsidian-vault.mjs` overwrites existing `.storyboard.md` files in the target vault; omit it for normal upgrades or use a disposable test vault.
- Duplicate `storyboard-id` across two `.storyboard.md` files in `boardsFolder` flags the duplicate as a corrupt notice rather than silently merging boards.
- Pasted post text containing `%%`, Markdown headings, fences, or conflict markers is sanitized in the readable bullet section so it cannot corrupt parser boundaries.
- `VaultAdapter` never deletes binary attachments on card removal so `⌘Z` undo and Markdown wikilinks remain intact.
- `cacheEntry` never caches a board with pending unpersisted `linkRenames` or mismatched post-save `stat.size`, and `scanWorkspace` bounds mid-read invalidation retries so continuous external sync cannot starve the `'index'` queue.
