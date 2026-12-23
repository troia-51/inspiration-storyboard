# Evidence drawer (Riso Zine 3-card deck)

Opened source card reader (`EvidenceDrawer` + Wave 3 modules in `src/components/evidence/*`: `EvidenceDeckSheets`, `ImageLightbox`, `StarChorusRating`): 3-card fan deck (`source`, `ai`, `cuts`), trackpad/key riffle with 320 ms Rubber Hose pause-lease, structured Blog/GitHub/Granola rendering, silent auto-refresh on open, image lightbox, `PRINCIPLE` clipping, legal-pad filing, `VerdictPlunger` auto-pin, and `<hose-rating>`.

## Sub-features

- three-card-fan: `[data-evidence-drawer]` renders 3 memoized `[data-deck-card="source"|"ai"|"cuts"]` sheets; active front card has `data-pos="0"`. Bottom dock `.sb-fan-dock.is-minimal` contains **only** `<ZoomControls>` (no dock tabs, no category picker, no 3-button verdict bar).
- deck-navigation-and-perf: riffle via clicking peeking back cards, keys `1`/`2`/`3`/`[`/`]`, or horizontal trackpad/wheel swipe (`useDeckSwipe` + `stepDeckSwipe`, respecting overflowing `data-scroll-x-contain` code blocks). Flipping acquires a `320 ms` `pauseRubberHose` lease and mounts at most one `<hose-rating>` (only on active front `source` or `cuts`, never `ai`).
- rich-source-and-lightbox: Card 01 (`source`) renders torn-edge `SourcePaper`, `SourceTitleContent` (X, GitHub `REPO`/`ISSUE`/`PR`/`FILE`/`README`, Blog/Article, Granola, or `VAULT NOTE` with `Open in Obsidian ↗`), structured Markdown blocks (`[data-doc-block="heading"|"quote"|"list"|"code"|"paragraph"]`, 120k truncation notice), and `SourceGallery` (`.sb-tear-plate` opens `[data-image-lightbox]` with `100%↔175%` toggle + zoom keys).
- silent-auto-refresh: opening an editable URL card runs `useSilentCardRefresh` (`shouldSilentRefreshItem` + `applyRecapturedItem`): always refreshes `notes.granola.ai` cards and backfills incomplete `other`/`github`/`x` cards via `POST /__local/refetch-url` or `vaultAdapter.refetchUrl` with a `5-minute` cooldown, preserving live user edits and never touching Inbox.
- verbatim-quote-clipping: on Card 01, clicking `.sb-clip-para` or `[data-clip-para]` (`CLIP ✂`, required for `data-doc-block="code"`) clips a verbatim `[PRINCIPLE]` linked margin note (no category picker, no ink burst). In read-only/public mode, clips are ephemeral `sessionClips`.
- legal-pad-filing-and-rating: on Card 03 (`cuts`), edit borderless `Tags` (`Enter`) and `Margin thoughts`, click `+ Margin Note` (standard `.sb-paper-action` focusing `[data-cutout-note-input]`), delete cutouts, adjust `<hose-rating>` (`[data-star-chorus="compact"|"pad"][data-rating]`), or click `[data-source-remove]` (`Return to Inbox` for normal cards; `Remove from board` for `vaultLink` cards).
- verdict-plunger-and-autopin: floating `.sb-modal-plunger` (`VerdictPlunger`: tap `none↔keep`, hold `>=440ms` `reject`) updates `data-verdict` and sets `data-pinned="true"` on the canvas card when `keep`.

## How to get to it (user POV)

Click any `.sb-source-card` on desktop canvas or mobile stream. Switch between `Source` (`1`), `AI Read` (`2`), and `Cuts` (`3`) via peeking cards, `1`/`2`/`3`/`[`/`]`, or horizontal trackpad swipe. Tap `.sb-modal-plunger` to highlight/pin (hold to reject), click `.sb-tear-plate` for lightbox, click `CLIP ✂` to file quotes into Cuts, or press `Esc` / click `.sb-fan-close-pin` / click backdrop to close.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/indexDeck.test.ts tests/deckSwipeGesture.test.ts tests/deckSwipePerf.test.ts tests/silentCardAutoRefresh.test.tsx tests/highlightAutoPin.test.tsx tests/risoPaper.test.ts tests/round11-blindspots.test.ts tests/round15-ux-polish.test.ts tests/round16-noteInspector.test.ts
node .agents/skills/verify-storyboard/scripts/verify-live.mjs --mode=local
```

- Deck & chrome: assert 3 `[data-deck-card]` nodes, `data-pos="0"` cycles across `1`/`2`/`3`, `ai` mounts `0` `hose-rating`, `.sb-fan-dock.is-minimal` holds only zoom buttons, and `.sb-fan-deck-tabs, .sb-fan-verdict-group, .sb-cat-picker` count is `0`.
- Verdict, rating, & persistence: tap `.sb-modal-plunger`, change `<hose-rating>`, close drawer, wait for save, reload, verify `.sb-source-card[data-verdict="keep"][data-pinned="true"]`, then reopen drawer and assert `[data-star-chorus][data-rating]` survived.
- Silent refresh: open an eligible Granola or incomplete URL card (`item.url` set) and assert one `POST /__local/refetch-url` (`200`), zero Inbox additions, and no second refetch on immediate close/reopen within 5 min.

## Gotchas

- `data-rating` lives on `[data-star-chorus]` inside the open drawer, NOT on canvas `.sb-source-card` (which exposes `data-verdict` and `data-pinned`).
- Selecting text inside `.sb-clip-para` must NOT trigger a quote clip (non-collapsed `window.getSelection()` is ignored); `[data-clip-para]` is the `CLIP ✂` button itself.
- Never assign `el.value` on `<hose-rating>` before `customElements.whenDefined('hose-rating')` upgrades it, or an own property shadows the prototype setter.
- While `[data-image-lightbox]` is open, `Esc` and zoom keys belong to the lightbox only and must not close the underlying drawer.
- Back cards (`data-pos="1"|"2"`) are inert for inner controls; bring a card to `data-pos="0"` before interacting with its controls.
