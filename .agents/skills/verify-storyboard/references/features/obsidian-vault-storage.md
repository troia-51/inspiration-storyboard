# Obsidian vault storage and Markdown format

Lossless `.storyboard.md` vault persistence (`src/core/storyboardMarkdown.ts`, `frontmatterYaml.ts`, `boardDataJson.ts`, `storyboardBoardCache.ts`; `src/obsidian/vaultAdapter.ts`, `boardMerge.ts`, `boardLineage.ts`, `vaultHostBridge.ts`, `vaultLinkRenames.ts`, `obsidianFetchers.ts`, `main.ts`, `StoryboardView.tsx`; `src/components/useBoardPersistence.ts`; `scripts/install-obsidian-vault.mjs`).

## Sub-features

- storyboard-markdown-format: offset-preserving YAML frontmatter (`storyboard-plugin: parsed`, `schema-version: 1`, preserved custom YAML/comments/multiline tags via `frontmatterYaml.ts`), readable bullet index (`## Clipped Cards`, `## AI Reads`, `## Margin Notes`, optional `## Canvas Text`, optional `## Linked Files` `- link-<id>: [[path#heading|alias]]`, `## Embedded Files` + `vaultAssetPlaceholders`), and `%%`-fenced `## Board Data` JSON validated by strict duplicate-key/unsafe-integer scanner (`boardDataJson.ts`).
- serialized-persistence-and-queues: client `useBoardPersistence` (`380ms` debounce, `flushAll`, `withSavedBoard`, `adoptBoard`) feeds per-board/index/asset/settings queues (`hostQueues` + `settingsQueue`), with failed-save draft preservation (`pendingDrafts` + `keepPendingDraft`/`getPendingBoard`).
- three-way-merge-lineage-and-identity: `boardLineage` tracks per-pane merge baselines (`onSaveSuperseded`), `mergeBoard` (`boardMerge.ts`) reconciles concurrent edits by `id` (guarding order conflicts, duplicate IDs, dangling edges, and private Vault-note `sourceItemId` leaks), and `vaultHostBridge` (`requireCurrentFile`/`isSameFile`) rejects stale saves/deletes/moves after `TFile` replacement.
- four-layer-hot-cache-and-sync-recovery: `StoryboardBoardCache` + `BoardLayoutCache` stay coherent via (1) `vault.on('modify'|'delete'|'rename'|'create')` eviction (self-write suppression requires matching `TFile` identity **and** exact UTF-8 byte size, released when `vault.process` settles), (2) `TFile.stat` (`mtime`+`size`) stamp check, (3) post-paint `revalidateWorkspace()`, and (4) `vault.process` 3-way merge/conflict guard. Unresolved conflict markers (excluding Setext H1 `=======` and fenced examples) or invalid JSON enter `Read-only recovery mode` with `Open as Markdown` and auto-recover on live `vault.on('modify')` once Sync repairs the file. Vault renames update board paths, caches, assets, and card wikilinks (`vaultLinkRenames.ts`).
- obsidian-url-and-image-capture: `obsidianFetchers.ts` + `sourceFetchCore.ts` fetch X/GitHub/Blog/Granola/Pinterest/OG via `requestUrl`, enforce `12 MiB` cap + SSRF host block + magic-byte validation (no AVIF), and deduplicate attachments by SHA-256 (with pure-JS fallback).
- vault-installer-migration: `scripts/install-obsidian-vault.mjs` copies plugin assets without overwriting `data.json`, migrates `content/boards/*.json` + assets idempotently (skipping seed boards already moved into Project subfolders unless `--force-boards`), and updates `community-plugins.json` atomically.

## How to get to it (user POV)

Boards live as `<Title>.storyboard.md` in `Storyboards folder` (`Storyboard`, or one-level Project subfolders) with attachments under `Attachments subfolder` (`Attachment transfer🚒/Storyboard`). Custom YAML and prose outside `# Storyboard Data` survive edits. Conflicted/corrupt files show a read-only recovery screen with `Open as Markdown` and recover automatically once repaired on disk.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/marginNoteParity.test.ts tests/storyboardMarkdown.test.ts tests/vaultAdapter.test.ts tests/vaultAdapterModules.test.ts tests/obsidianFetchers.test.ts tests/obsidianHotCache.test.ts tests/obsidianMainModules.test.ts tests/obsidianPlugin-blindspots.test.ts tests/wave2-save-queue-safety.test.tsx tests/wave3-merge-and-id-safety.test.ts tests/wave4-markdown-lossless.test.ts tests/wave5-obsidian-identity.test.ts
npm run build:obsidian && node .agents/skills/verify-storyboard/scripts/verify-live.mjs --mode=obsidian
```

- Installer idempotency: `--mode=obsidian` runs `install-obsidian-vault.mjs` twice against a disposable `os.tmpdir()` vault and verifies `main.js`, `styles.css`, `manifest.json`, `rubber-hose-ui/`, preserved `data.json`, single `community-plugins.json` entry, and `.storyboard.md` markers (`storyboard-plugin: parsed`, `schema-version: 1`, `%%\n## Board Data`).

## Gotchas

- Never pass `--force-boards` to any real Obsidian vault and never install into `/Users/troia/Haku & Troia 🧠` from a dev branch (staging vault `/Users/troia/Downloads/Storyboard-Dev-Vault` or `os.tmpdir()` only).
- Marked notes serialize `keep`/`reject` in `## AI Reads` / `## Margin Notes` and `## Board Data`; clearing a mark omits `verdict`.
- Duplicate `storyboard-id` across files in `boardsFolder` surfaces a corrupt notice rather than silently merging boards; `saveBoard` skips caching when post-save `freshFile.stat.size !== expectedSize` or `linkRenames` are pending.
- Pasted text containing `%%`, headings, fences, or conflict markers is sanitized in readable sections; `VaultAdapter` never deletes binary attachments on card removal so `⌘Z` and Markdown wikilinks stay valid.
- Real multi-device Obsidian Sync race timing is manual; Wave 2–5 Vitest suites cover the deterministic merge, queue, identity, and recovery invariants.
