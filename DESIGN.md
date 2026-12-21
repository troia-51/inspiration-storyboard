# Design System & Anti-Slop Rules (`Inspiration & Engineering Storyboard`)

This file records every explicit aesthetic rule and user correction so future changes never re-introduce AI slop.

## 1. Visual Subtraction (De-Slop First)
- **No decorative chrome without utility**: Never add corner buttons, drawers, or sidebars just to look decorative (the top-right `»` orb and Studio Drawer were explicitly removed because board switching already lives in the top bar).
- **No card-in-card ("cardocalypse")**: Never nest a white rounded card box inside a tinted index card or drawer. One paper surface per card; separate sections with whitespace first, then a single `1px rgba(42, 35, 28, 0.08)` hairline rule.
- **No walls of uppercase monospace kickers or chapter numbers**: Never stamp `CARD 01 / 03`, `PRIVATE INBOX · NEVER PUBLISHED`, `VERBATIM · ZERO PARAPHRASE`, `CLIPPED QUOTES & FILING`, or `FILING · TAGS & NOTES`. Never repeat what the content underneath already is. Never leak prompt instructions into UI copy.
- **No purple "Agent Tip" callout boxes or empty-void sidebars**: Inbox is a compact, content-hugging floating command pocket, never a 900px empty white column filled with bordered form sections.
- **No boxed `×` close buttons**: Use a borderless hairline SVG cross (with optional quiet `esc` label on desktop) aligned to the header baseline, revealing a subtle warm paper wash only on hover.

## 2. Surfaces, Typography & Color
- **100% English UI & Typography**: Zero CJK fonts or UI copy in the website. Hand-annotated canvas notes, titles, and captions use `Shantell Sans` (weights `400`, `500`, `600`, `700` plus italic); primary source prose uses `Inter`; minimal metadata/shortcuts and `✦ KEY` stickers use `IBM Plex Mono` (`400`–`700`).
- **Canvas Typography Hierarchy (14-inch 65%–75% Overview Scale)**:
  - Horizontal arrow section headers (`.sb-stroke-label-pill`): `28.5px`, weight `700`, line-height `1.22`, tracking `-0.015em`, padding `5px 18px` over `--canvas-bg` (`#edeae7`) mask; inline editor `.sb-stroke-label-input` (`26px`, weight `700`, `420px` width); bend handle offset `-32px` above stroke midpoint so the handle clears the banner cleanly.
  - Card-to-card connection labels (`.sb-edge-pill`): `14.5px`, weight `500`, line-height `1.25`, padding `2px 9px` — intentionally subordinate to section headers.
  - Lavender AI read cards (`.sb-ai-prose p`): `20px`, weight `500`, line-height `1.46` (breakdown title `21px`, breakdown values `18.5px / 1.44`, uppercase mono keys `11.5px`); body padding `15px 30px 16px 18px`.
  - Rose-pink personal margin notes (`.sb-judgment-text` / `.sb-judgment-input` / `.sb-judgment-mirror`): `24px`, italic weight `600`, line-height `1.29`, body padding `16px 20px`.
  - Outer card captions (`.sb-outer-caption`): `20px`, weight `400`, line-height `1.38`, star `16px`, `.sb-source-unit` gap `8px` (plus `2px` top breathing room below `.is-keep` golden wax loop).
  - Highlight badge (`.sb-highlight-sticker`, `✦ KEY`): `IBM Plex Mono`, `15.5px`, weight `700`, line-height `1.15`, padding `3.5px 14px`, `top: -19px` (`.sb-pinned-hint` lifted to `calc(100% + 28px)`).
  - Opened reader sheets (`.sb-fan-body`, `.sb-note-inspector`) and 100%-scale phone streams (`.sb-mobile-entry`) keep independent compact scales so desktop canvas magnification never overflows modals or mobile cards.
- **Warm Paper Palette**:
  - Infinite dot-grid canvas: `#EDEAE7`
  - Primary card stock: `#FCFBF8` (warm cotton paper, never stark `#FFFFFF` with harsh dark shadows)
  - Collaborator AI read stock: `#F1F2FC`
  - Personal margin note / cuts stock: `#FCF0F4`
  - Primary ink: `#252323`; muted metadata ink: `rgba(37, 35, 35, 0.56)`
  - Curated Excalidraw sketch inks: Crimson `#b8255f`, Blueprint Navy `#26246e`, Charcoal `#252323`, Terracotta `#c85a32`
- **Physical Shadows (Direction 04 Stepped Contact + Soft Ambient Depth)**: Every paper sheet (canvas cards, Manila Folder Inbox, opened Riso tear-sheet, lavender AI read, butter-yellow legal pad, bottom studio dock) uses a warm umber stepped contact shadow (`3px 4px 0` to `5px 6px 0 rgba(37, 29, 22, 0.09-0.16)`) layered over soft warm ambient diffusion and a top-edge paper specular highlight (`inset 0 1px 0 rgba(255, 255, 255, 0.86)`), never cold pure-black drop shadows.
- **Excalidraw Riso Zine Inbox & Opened Card**:
  - Inbox is an organic PaperCSS Manila Folder (`#f9f3e4`, `2px solid #251d16`, tilted mustard `Desk Folder` tab) with compact waiting paper slips and tactile press-in buttons.
  - Card 01 (`Source`) uses a deterministic Park-Miller SVG torn-bottom tear-sheet (`buildCardPaperGeometry`) whose hand-torn edge casts real multi-layer drop-shadow onto the desk, with mustard highlighter sweeps on paragraph hover/clip (`sb-riso-highlight`) and deterministic ink-burst particles (`createInkBurst`).
  - Card 03 (`Margin cuts`) is a flat, unboxed butter-yellow ruled legal pad (`#faf4c6`) with borderless paper inputs and a live animated Rubber Hose 5-star chorus (`<hose-rating>`) persisted as `item.rating` (`0..5`).

## 3. Interaction & Shortcuts
- **Excalidraw-Style Canvas**: Imperfect hand-drawn freehand (`P`), ellipse/circle (`O`), box (`R`), arrow (`L`), and real segment-collision eraser (`E`) with 22% opacity ghost preview, `Alt` restore, two-stage `Esc` cancel, and `⌘Z` atomic undo.
- **Rock-Steady Centered Bottom Toolbar**: Never shift `.sb-toolbar` horizontally or shrink its buttons when any panel opens (`left: 50%; transform: translateX(-50%); width: max-content; flex-shrink: 0;`).
- **Single-Key Note Creation & Excalidraw Keycaps**: Adding a margin note uses single-key **`N`** (guarded against text inputs, IME composition, modifiers, and read-only mode, leaving native `⌘N` / `Ctrl+N` to Obsidian/browser), and every single-key bottom toolbar icon displays a subtle Excalidraw-style bottom-right shortcut keycap (`V`, `H`, `P`, `O`, `R`, `L`, `T`, `E`, `F`, `N`, `A`, `I`).
- **Playful Varied Rubber Hose Reactions**: Every new margin note pops a **different** 1930s Rubber Hose UI character (`finktheartist/rubber-hose-ui`) at bottom-left from a shuffled non-repeating cast (Toaster, Check Fellow, Trombone, Chorus Stars, Lightbulb, Balloon Bird, Thermometer, Red Dome) so the interaction always feels alive and handcrafted rather than repeating one identical toast.
- **Customizable Board Tab Ordering**: In local mode, board tabs in the top Studio File Bar carry subtle 6-dot drag grips and support pointer drag-to-reorder (with a crisp navy/mustard insertion bar inside padded scroll bounds) plus `Alt+←` / `Alt+→` keyboard reordering. Whichever board is placed first persists in `content/site.json` (`boardOrder`) and opens first by default on both local reloads and static Vercel public builds.
- **Hand-Drawn Ink Connection Arrowheads**: Card-to-card connections never use rigid mechanical filled SVG `<marker>` triangles. Every connection terminates in a deterministic Park-Miller open-wing fountain-pen chevron (two gently bowed, slightly asymmetric quadratic Bezier strokes with subtle vertex overshoot and rounded caps) aligned to the curve's exact ending tangent.
