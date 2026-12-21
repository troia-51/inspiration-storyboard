# Evidence drawer (Riso Zine 3-card deck)

Opened source card reader: 3-card fan deck (`source`, `ai`, `cuts`), zoom & image lightbox, verbatim quote clipping, legal pad filing, and 5-star Rubber Hose chorus.

## Sub-features

- three-card-fan: `[data-evidence-drawer]` renders `[data-deck-card="source"|"ai"|"cuts"]`; front card has `data-pos="0"`.
- deck-navigation: riffle cards via clicking peeking back cards, pressing `1`/`2`/`3`/`[`/`]`, or two-finger horizontal trackpad/mouse swipe (`deltaX > 0` right-to-left promotes right card; `deltaX < 0` left-to-right promotes left card; cycles all 3 cards with inertia lockout and vertical-scroll protection).
- zoom-and-lightbox: reader zoom (`Zoom out` / `Reset zoom to 100%` / `Zoom in` or `+`/`-`/`0`); clicking gallery images opens `[data-image-lightbox]` with 100%↔175% toggle.
- verbatim-quote-clipping: on Card 01 (`source`), pick `PRINCIPLE` / `ANTI-PATTERN` / `TEST-NEXT` and click `[data-clip-para]` to highlight, trigger ink burst, and add a linked pink note.
- legal-pad-filing: on Card 03 (`cuts`), edit borderless `Tags` and `Margin thoughts` fields, `+ Margin Note` (pops Rubber Hose cast), or delete clipped notes.
- star-chorus-rating: `<hose-rating>` inside `[data-star-chorus]` persists `item.rating` (`0..5`) in editable mode and stays read-only in public mode.
- verdict-and-remove: bottom dock `.sb-verdict-btn.v-keep`/`.v-reject`/`.v-none` updates `data-verdict`; `[data-source-remove]` deletes the card (`⌘Z` undo).

## How to get to it (user POV)

Click any `.sb-source-card` on desktop canvas or mobile stream. Switch between `Source` (`1`), `AI Read` (`2`), and `Cuts` (`3`) via dock tabs, peeking cards, or `[`/`]`. Click the original link to open in browser, or press `Esc` / click `.sb-icon-close` / click the frosted backdrop to close.

## Driving it with Playwright & Vitest

```bash
npm test -- tests/indexDeck.test.ts tests/deckSwipeGesture.test.ts tests/risoPaper.test.ts tests/round11-blindspots.test.ts
npm run verify   # opens [data-node-id="guide"], checks >5000 char article, deck tabs, KEEP stamp, borderless Cuts fields, + Margin Note
```

- Deck state: assert `[data-deck-card]` count is `3` and exactly one card has `[data-pos="0"]` after each tab click or `1`/`2`/`3` keystroke.
- Persistence: toggle `.sb-verdict-btn.v-keep`, edit Cuts tags/rating, close drawer, wait for board save, reload, and verify `data-verdict="keep"` and `data-rating` survive.

## Gotchas

- Selecting text inside a `[data-clip-para]` must NOT trigger a quote clip; clip handler ignores non-collapsed selections.
- Never assign `el.value` on `<hose-rating>` before `customElements.whenDefined('hose-rating')` upgrades it, or an own property shadows the prototype getter/setter.
- While `[data-image-lightbox]` is open, `Esc` and zoom keys (`+`/`-`/`0`) belong to the lightbox only and must not close the underlying drawer.
- Back cards (`data-pos="1"|"2"`) are inert for inner controls; bring a card to `data-pos="0"` before interacting with its buttons or inputs.
