# DESIGN.md

The visual system for StudiQ. Read [PRODUCT.md](PRODUCT.md) first: this file decides how
the product looks, that file decides what it is allowed to say.

Scope: the marketing surface (`/`, `/pricing`, `/features`, `/contact`) is designed here.
Product surfaces (`/app`, `/edu`, `/manage`, admin) inherit these tokens but are not
redesigned. Where a rule would reach into `packages/ui`, this document says so and says
why, instead of hiding it behind "inherits without being redesigned".

## The world

**Fast and sharp.** The page should read like a stopwatch, not a brochure: warm paper
space, one saturated blue carrying identity, one acid accent that only appears where the
visitor is supposed to act, tight corners, hairline rules, type set close and confident.
Nothing blurred, nothing glowing, nothing padded into softness.

Why this world: the product promises time saved under deadline pressure. A calm editorial
page reads as "study app", which is what every competitor already is. High contrast at
speed reads as the actual claim.

### What actually changes, measured

Honesty about the delta matters more than the label. Against the current
`--primary: oklch(0.546 0.245 265)` (`#275BFC`):

|                     | old        | new       | delta                               |
| ------------------- | ---------- | --------- | ----------------------------------- |
| Primary lightness   | 0.546      | 0.455     | 0.091 darker                        |
| Primary chroma      | 0.245      | 0.215     | less electric                       |
| Primary hue         | 265.0°     | 263.9°    | **1.1° — no meaningful hue change** |
| Perceptual distance |            |           | ΔE<sub>ok</sub> ≈ 9.6               |
| Background hue      | 247 (cool) | 85 (warm) | genuine flip                        |

So: the blue stays blue and gets deeper, and it is **not** true that we are leaving a
competitor's hue, because the old value was already at cobalt's hue. The identity change
comes from the paper flip, the geometry (4–8px corners instead of 12px), the hairline
rules, the type, and the accent. One genuinely new colour exists, and it is `signal`.

That is a deliberate trade: a hue move this late would look like a different brand rather
than a sharper one. If the page still reads generic after the redesign, the palette is the
last thing to change, not the first.

## Palette

OKLCH, because lightness and chroma move predictably there. Hex is for design tools.
Every contrast ratio below is measured, not estimated, and the gamut column records
whether the value survives conversion to sRGB. A clipped colour renders as something the
document does not describe, so clipped values are rejected rather than published.

### Light (default)

| Token            | OKLCH                | Hex       | Gamut | Role                                                | Contrast                         |
| ---------------- | -------------------- | --------- | ----- | --------------------------------------------------- | -------------------------------- |
| `paper`          | `0.972 0.014 85`     | `#FAF5EB` | ok    | Page background. Warm, never `#fff`.                | —                                |
| `paper-sunk`     | `0.945 0.016 85`     | `#F2ECE1` | ok    | Recessed bands, table stripes                       | —                                |
| `card`           | `0.985 0.006 85`     | `#FCFAF6` | ok    | Raised surfaces, separated by border not brightness | —                                |
| `ink`            | `0.175 0.022 264`    | `#0C101A` | ok    | All text                                            | **17.50:1** paper · 18.18:1 card |
| `ink-muted`      | `0.470 0.020 264`    | `#555B66` | ok    | Secondary text                                      | **6.30:1** paper · 5.81:1 sunk   |
| `hairline`       | `0.880 0.012 85`     | `#DBD7CF` | ok    | Decorative rules only                               | 1.32:1                           |
| `border-control` | `0.600 0.020 264`    | `#7A808D` | ok    | Field and outline-button borders                    | **3.64:1** paper · 3.78:1 card   |
| `secondary`      | `0.905 0.012 85`     | `#E3DFD7` | ok    | Non-interactive chip fill                           | 1.22:1 (see §Boundaries)         |
| `accent-surface` | `0.930 0.012 85`     | `#EBE7DF` | ok    | Hover surface for menus and rows                    | 1.13:1                           |
| `cobalt`         | `0.455 0.215 264`    | `#1244CB` | ok    | Brand: nav, links, focus, closing band              | **7.15:1** paper · 7.43:1 card   |
| `cobalt-hover`   | `0.560 0.200 264`    | `#3569E7` | ok    | Hover of a cobalt fill only                         | 4.47:1 — never text              |
| `signal`         | `0.880 0.210 122`    | `#C1EC16` | ok    | The accent                                          | 13.76:1 ink · 5.62:1 cobalt      |
| `destructive`    | `0.560 0.185 27.325` | `#CA3731` | ok    | Errors, destructive actions                         | **4.71:1** paper                 |
| `success`        | `0.505 0.100 155`    | `#2B754B` | ok    | Confirmation                                        | **5.16:1** paper · 4.76:1 sunk   |
| `warning`        | `0.530 0.100 75`     | `#8D621C` | ok    | Caution                                             | **4.95:1** paper · 4.57:1 sunk   |

The previous semantic set failed on paper: `destructive` was 4.39:1, `success` 2.74:1,
`warning` 2.10:1. Those were tuned for a cool white page and do not survive the warm one.

### Dark

Page background is **cobalt-tinted** (`#050C1B`), not neutral near-black, so dark mode
reads as the brand rather than as the default theme inverted. This is the live mode for
anyone whose OS is dark (`defaultTheme="system"`), not an optional extra.

| Token            | OKLCH                | Hex       | Gamut | Contrast                      |
| ---------------- | -------------------- | --------- | ----- | ----------------------------- |
| `bg`             | `0.155 0.035 264`    | `#050C1B` | ok    | —                             |
| `card`           | `0.215 0.022 264`    | `#141924` | ok    | —                             |
| `sunk`           | `0.190 0.030 264`    | `#0D1421` | ok    | 1.00:1 vs bg                  |
| `ink`            | `0.960 0.006 85`     | `#F4F1ED` | ok    | **17.42:1** bg · 15.60:1 card |
| `ink-muted`      | `0.720 0.020 264`    | `#9EA5B2` | ok    | **7.89:1** bg · 7.06:1 card   |
| `border-control` | `0.520 0.025 264`    | `#626978` | ok    | **3.55:1** bg · 3.18:1 card   |
| `cobalt`         | `0.680 0.150 264`    | `#6895F4` | ok    | **6.69:1** bg · 5.99:1 card   |
| `signal`         | `0.880 0.210 122`    | `#C1EC16` | ok    | 14.19:1 bg                    |
| `destructive`    | `0.635 0.180 27.325` | `#E3544A` | ok    | 5.24:1 bg · 4.70:1 card       |
| `success`        | `0.720 0.130 155`    | `#57BC80` | ok    | 8.33:1 bg                     |
| `warning`        | `0.780 0.125 75`     | `#E6AB53` | ok    | 9.62:1 bg                     |

An earlier draft used `0.680 0.180 264` for dark cobalt. That value is **out of sRGB
gamut** (blue channel 1.064, clamped by the browser), so it rendered as
`#5E92FF` while claiming to be a different colour. Chroma now stops at 0.150.

### `--primary-foreground` flips between modes

The text colour that sits on a cobalt fill is not the same in both modes, and carrying
the light value into dark produces unreadable buttons:

| Fill                     | Text              | Ratio      | Verdict              |
| ------------------------ | ----------------- | ---------- | -------------------- |
| light `cobalt` `#1244CB` | `paper` `#FAF5EB` | **7.15:1** | correct              |
| light `cobalt`           | `ink` `#0C101A`   | 2.45:1     | fails                |
| dark `cobalt` `#6895F4`  | `paper`           | 2.70:1     | **fails — the trap** |
| dark `cobalt`            | `ink` `#0C101A`   | **6.48:1** | correct              |

So `--primary-foreground` is `paper` in light and `ink` in dark. Any new component that
hardcodes one of them is broken in the other mode.

### Dosage

The accent is a scalpel, not a wash. Per viewport:

- **`signal` ≤ 5% of painted area.** Reserved for exactly three uses: the primary CTA fill,
  a 2px underline under one word, and a focus ring inside cobalt regions.
- **`signal` is never text on `paper`** — 1.27:1. It takes `ink` when used as a fill
  (13.76:1), and it _is_ usable as text on `cobalt` (5.62:1) and in dark mode (14.19:1).
  The dosage rule inverts with the mode; do not carry the light-mode ban into dark.
- **`cobalt` carries identity**: nav, links, focus, section labels, indices, structural
  rules, and exactly one full-bleed band per page. Measured on the built page it covers about
  **0.7% of the first viewport** — the logo and a header button alone read as "paper plus
  lime", which is why the hero carries a 4px cobalt cut, the specimen column a 2px edge, and
  the process a 2px spine. Cobalt owns three rules on the page and nothing else.
- **`paper` carries space.** The two saturated fills (cobalt, `signal`) never touch: paper
  separates them.

**One primary action per screen.** Marketing CTAs are `signal` fills with `ink` text,
built as a marketing-local component (§Components), not a new `Button` variant. The kit's
default `Button` stays cobalt, which is correct for the product surfaces. Cobalt and
`signal` never both act as "the" button on the same screen.

**`/register` gives the action to cobalt and puts the accent on the panel.** That page's only
action sits beside a full-height cobalt panel, where a `signal` button would put two saturated
fills at button scale next to each other — the "which one do I press" problem the palette
exists to avoid. The CTA is therefore `--primary` (`CtaButton tone="primary"`: paper on cobalt
7.15:1 in light, ink on cobalt 6.48:1 in dark), and the accent's one appearance on that page is
the sanctioned 2px underline under the word the claim turns on (`ćwiczeniami` / `practice`).
Measured at 1440: a 264×2px rule, **0.08% of the panel's painted area** and 0.04% of the
viewport, so the 5% cap is nowhere near it. Against the light panel the rule is **5.62:1**
(`signal` on `cobalt`); in dark the panel's fill is the _light_ cobalt, where the same rule
measures **2.12:1**. It ships because it is decoration asserting emphasis rather than
information — the word itself is `--primary-foreground` at 6.48:1 — and because it is that
mode's only carrier of the accent, so gating it away would leave one theme with no accent at
all. `prefers-contrast: more` turns it into `currentColor`, which is the strong underline a
low-vision visitor needs and the one thing the hue cannot give them. A second accent on the
panel was rejected: every candidate form (a lime label, lime figures, lime check glyphs) is
`signal` as text, or a fill whose edge lands at 2.12:1, on light cobalt in dark — and a lime
fill on cobalt has no `paper` between them, which is the rule two paragraphs up.

### Retired, with reasons

- **`--secondary` as a violet tint** (`0.94 0.035 265`) — a second brand hue doing no
  informational work, and AI is not a colour.
- **Violet hover surfaces**: `--accent 0.944 0.015 265`, `--accent-foreground 0.35 0.1 265`,
  `--secondary-foreground 0.32 0.12 265`, `--sidebar-accent*`, and `--info`, which is
  literally the retired indigo and still paints the toast info icon. On a hue-85 page
  these are a 180° inversion between surface and hover.
- **Violet-to-cyan `blur-3xl` blobs**, and `backdrop-filter: blur(8px)` on toasts
  (`globals.css:236`), which the "no glassmorphism" rule would otherwise forbid in the
  very file this document edits.
- **Rainbow icon tints** — six hues with no meaning (`features.tsx`, `how-it-works.tsx`).

### The paper surface

The shell is paper: `--background` under one lighting ramp, the grain and a dither, painted by
`bg-paper-grain` on public `MarketingShell`, `MainLayout` and the auth shells. The product
shell (`AppShell`, which `/app`, `/edu` and `/manage` render inside) uses `bg-app-surface`:
the same grain/dither, with its ramp from `--app-surface-ramp` so the product background
can follow an organization's brand without changing public pages. The public ramp is one
`to bottom right` linear
gradient — light at the top-left corner, the paper's own tone between 28% and 72%, warm shade at
the bottom-right — with both ends eased over 14 and 22 stops. Two overlapping pools used to carry
this, and each pool landed on a wall: the light died at its 68% stop with a slope of 0.10 levels
per 12px and the shade at 70% with 0.22, which is the step the eye draws a band on. A straight
ramp has no wall to land on, and the quadratic ease has the smallest slope step of any curve that
still reaches zero slope at both ends, so what is left is a step of 0.019 levels per 12px on the
tall landing page, 0.053-0.058 on the product shell (1184×900 and 1184×700), 0.069 on `/register`'s
column, 0.101 on the phone shell and 0.22 on a short landscape viewport. A kink is a fixed 12px
window against a gradient line as long as the surface's diagonal, so the shorter the surface the
larger the share of the ramp that window covers, and the stop count is set by the shortest surface
— the phone inset, gradient line about 930px — not the narrowest. There is no edge layer: a shaped
cue that reaches the viewport edge was read as a vertical band down both sides, and a band that
reads as a seam is not a lighting cue. `/register`'s form column carries the same class in both
themes: the utility has its own `.dark &` block, so one class paints the correct stack for each.
The ramp is in percentages of the gradient line, not px, so every surface carries the same share
of it; px stops would keep one pool size but leave a short column unlit.

The order of that stack is the technique. Both textures sit above the ramp, because its stops are
opaque and would cover them. The dither is the topmost layer and composites with `overlay`, so it
meets the tone the compositor is about to round to 8 bits and spreads each tread into sub-step
jitter instead of a stripe; the grain is one layer down with `soft-light`. A dither belongs on top
and the grain does not: the grain is five times the amplitude a dither needs, so putting it there
would paint static rather than hide a step. The dither is its own 64px, one-octave tile pushed
through a `table` transfer that linearises the filter's bell-shaped distribution, because a
Gaussian tile only flips pixels at its tails and dithers nothing in the middle.

Measured at 1440 the surface spans 18-24 levels per channel with a flat middle and no step larger
than 0.22 levels per 12px on the shortest surface, 0.019 on the tallest, which is why it reads as
light on a sheet rather than a gradient band. Its worst text pixel is 17.07 (ink) and 6.12 (muted)
in light, 15.59 and 7.36 in dark — a texture that both lightens and darkens paper cannot leave the
worst pixel at the flat token value, and that is 1.33x the 4.5:1 floor, not a regression.
`/register`'s grained column measures 17.02 (ink), 6.03 (muted) and 5.96 (placeholder) in light,
15.84, 7.36 and 5.52 in dark; the product shell measures 16.74 (ink) and 5.60 (muted) in light,
16.41 and 7.41 in dark.

The dither is sized to that surface, not to a texture: on the tone alone (grain held out, which
is what the eye integrates) it cuts the longest flat tread from 36px to 6px on `/login`'s light
pool and from 24px to 6px on the dark one, and takes the distinct values along the same transect
from 23 to 52 and 25 to 50. It moves the surface's mean by under 0.1 of a level, adds at most
three levels to any pixel and stays under ΔL* 1 in light; the dark bands are narrower because
`overlay` answers to `2b` on a near-black backdrop, so the same half-step costs a wider tile.

**Creases were studied and rejected.** A fold reads because a sheet is seen at an angle and two
planes catch directional light differently; a frontal, evenly lit page has no specular event, so
every construction (blurred strokes, tonal steps, paired ridges, a three-ridge fan,
`feDiffuseLighting`) rendered as a full-width band of light rather than a crease. The lighting
filter also reads as crumpled foil and is inert over a near-white backdrop.

Rejected with it, so none of them return:

- **ink on display type** — blur at a small radius, photocopier artefact at a large one;
- **ink in the cobalt band** — reads as dust and costs ~6% of the band's text contrast;
- **a handwriting webfont** — 8.9KB and a request for one string a 322-byte path draws better;
- **raster mottle tiles** — 19–41KB per theme, and a crease does not tile.

One hand-drawn stroke is allowed: under the operative half of the hero headline only, cobalt,
scaled in `em`, hidden under `prefers-contrast: more` and in print. It sits under `hero_title_mark`
so the i18n pair carries it, and its box matches the phrase exactly at every width and locale.

At 1:1 the grain is barely visible; it reads as tooth at 2x. That is fine — the emptiness the
surface was blamed for was compositional, not material.

## Typography

Three roles. Body and UI stay **Geist**; the display face is new and is scoped to
marketing only, so the product surfaces keep the type they ship today.

| Role         | Family                         | CSS variable              | Where                    |
| ------------ | ------------------------------ | ------------------------- | ------------------------ |
| Display      | **Archivo** (variable, `wdth`) | `--font-display`          | Marketing h1/h2 only     |
| Body / UI    | **Geist**                      | `--font-sans` (unchanged) | Everything else          |
| Label / data | **Geist Mono**                 | `--font-mono`             | Eyebrows, units, figures |

`--font-sans` feeds `<body>` app-wide. Archivo lands as a separate `--font-display` token
plus a `font-display` utility, applied by the marketing wrapper element, and it lands with
the token migration rather than before it. Adding a third family costs two more `woff2`
files on the critical path of a page whose whole pitch is speed; that is the trade,
accepted knowingly.

### Polish comes first, and the subsets do not currently cover it

The current fonts are loaded with `subsets: ['latin']` (`layout.tsx:24,29`). Polish
`ą ę ł ś ż ź ć ń` live in **latin-ext**, so today they fall back to system-ui beside
Geist text — visible on the default locale of every page.

- Every family loads `subsets: ['latin', 'latin-ext']`.
- Display leading is **≥ 1.05**, not 0.98: ogonki (`Ą`, `Ę`) need vertical room, and the
  hero section is `overflow-hidden`. Verify `ĄĘŁ` at 5.5rem before freezing the ramp.

### Scale

| Step    | Size                               | Leading | Tracking  | Use                                   |
| ------- | ---------------------------------- | ------- | --------- | ------------------------------------- |
| Display | `clamp(2.75rem, 6vw, 5.5rem)`      | `1.05`  | `-0.03em` | The page's single top-level statement |
| H2      | `clamp(1.75rem, 3vw, 2.5rem)`      | `1.1`   | `-0.02em` | Section titles                        |
| H3      | `1.25rem`                          | `1.3`   | `-0.01em` | Card and step titles                  |
| Lede    | `clamp(1.0625rem, 1.6vw, 1.25rem)` | `1.55`  | `0`       | Hero paragraph                        |
| Body    | `1rem`                             | `1.6`   | `0`       | Everything readable                   |
| Small   | `0.875rem`                         | `1.5`   | `0`       | Captions, helper text                 |
| Label   | `0.75rem`                          | `1.4`   | `0.08em`  | Mono, uppercase                       |

`/pricing` renders its h1 at the Display step. `/features` stays at `text-4xl sm:text-5xl`
(up to 3rem), which sits above the H2 ceiling and below the Display floor: its h1 is a full
sentence, and at Display size that sentence runs five lines and reads as a billboard rather
than a headline. The two therefore sit on different rungs deliberately; a shorter heading on
`/features` would let it take the step.

Rules: body measure ≤ `66ch`; display never below `1.5rem`; mono never used for a
paragraph; tabular numerals for compared figures; two weights per screen, three at most.

## Layout and rhythm

- **Layout rhythm is 8pt**: `8 / 16 / 24 / 32 / 48 / 64 / 96 / 128`, covering section
  padding, gutters and grid gaps. **Component internals stay on the kit's 4px grid**
  (`px-2 py-1.5`, `gap-1.5`, `py-0.5`) — the 8pt set cannot express those and the claim
  "no arbitrary values" is false if it pretends otherwise.
- **Section rhythm:** the space **between** adjacent sections is `128px` on mobile and
  `160px` from `md`. Because every section carries its own vertical padding, that means
  `py-16 md:py-20` per section — not `py-24 md:py-32`, which stacks into 192/256px of dead
  paper and was the first thing visible in the built page. The hero's top padding is the
  exception, since nothing sits above it.
- **Containers:** prose and cards `70rem` (1120px, no Tailwind step — declare it), media
  `80rem` for a band that is one picture edge to edge (no band on the landing page is one
  yet, so nothing reads `max-w-media`), and full-bleed is `100vw` + `px-content`, not
  1280px. The hero is prose and a card, so it takes `70rem` like the sections under it;
  giving it `80rem` set its h1 80px left of every following heading at 1440.
- **Asymmetry is the default on marketing**: 7/5 or 8/4 splits, off-center hero. One
  centered band per page, at most.
- **Grid:** 12 columns from `md`, 4 on mobile. Cards do not all take the same span.

> `MainLayout` wraps children in `max-w-7xl px-4 py-8` (`MainLayout.tsx:13`), so every
> marketing section is currently constrained and padded twice and no band can bleed.
> Marketing needs a shell without that inner wrapper. `/status`, `/privacy` and `/terms`
> use the same layout and will shift with the tokens — their owners should expect it.

## Shape and elevation

- **Radii are new tokens, not a change to `--radius`.** `--radius` is `0.75rem` and the
  kit's steps derive from it (`sm = -4px`, `md = -2px`, `lg = base`, `xl = +4px`), so
  moving the scalar would silently resize 60 components: `rounded-sm` on every dropdown
  row goes 8px → 2px and `card.tsx` goes 16px → 10px. That is a product redesign wearing
  a marketing change.

  Add marketing-scoped tokens instead:

  | Token              | Value           | Utility           | Use                       |
  | ------------------ | --------------- | ----------------- | ------------------------- |
  | `--radius-control` | `0.25rem` (4px) | `rounded-control` | Marketing buttons, inputs |
  | `--radius-panel`   | `0.5rem` (8px)  | `rounded-panel`   | Marketing panels          |

- **Borders:** `1px`. Decorative rules use `hairline`; anything a user must perceive as a
  control uses `border-control` (≥3:1). §Boundaries explains the split.
- **Shadow:** one flat step, `0 1px 2px rgb(12 16 26 / 0.06)`. The rule is not "never
  border and shadow" — the kit ships `border shadow-sm` on `card.tsx` and `stat-card.tsx`
  and that is fine. The rule is **no shadow larger than the border it sits on**: no glow,
  no blur above 8px, no coloured shadow.
- No glassmorphism, no gradient meshes, no `blur-3xl`.

### Boundaries: decorative vs load-bearing

`hairline` is 1.32:1. That is legitimate for a divider and wrong for a field, so the two
are different tokens and the accessibility floor says which applies where:

- **Decorative** (`--border`, rules, separators): no minimum. It is not information.
- **Load-bearing** (`--input`, outline buttons, any control identified only by its edge, and
  **separators between interactive list rows**): ≥ 3:1 against its surface.
  `border-control` measures 3.64:1 on paper and 3.78:1 on card, 3.36:1 on `paper-sunk`.
  The ratios are quoted against flat tokens; painted, the same edge measures 3.19–3.86
  (3.55 on the grain pixel directly above a field, 3.19 at the gradient's darkest stop,
  `rgb(237 230 218)`). The old `0.630` token read 3.06–3.30 there and 2.82–2.95 where
  the grain is darkest, which is why the light token sits at `0.600`.
- **A field's fill is a surface token, never a mix of the edge.** The kit's `Input`,
  `Textarea` and `SelectTrigger` paint `card` (`1.04:1` on paper, `1.12:1` on the dark
  page) so the edge has a known colour on both sides of it. `dark:bg-input/30` mixed 30%
  of the border colour into the fill and left the dark edge at **2.48:1** painted, under
  the floor on flat paper — a fill that borrows the edge's colour cannot be measured
  against it.
- **The offset band has a cost.** The ring's `2px` offset is painted in `--background`
  rather than left transparent, so on a card panel in dark the band measures `1.11:1`
  against the card and reads as a dark groove at high zoom. Accepted: it is the price of
  a solid ring on a filled field. The future fix is a real `outline` with
  `outline-offset`, which needs no painted band; it is its own change.
- **`--secondary` chips** are non-interactive fills carrying text at 5.61:1, so they are
  exempt from the 3:1 boundary rule. If a chip ever becomes interactive it needs a
  `border-control` edge.

## Motion

- `140ms` hover/press, `220ms` entrance, `320ms` ceiling.
- One curve: `cubic-bezier(0.2, 0, 0, 1)`.
- Entrances animate `opacity` and `transform` only, once per page, not per section.
- **No looping animation.** Nothing pulses, breathes or floats.
- Declared as tokens, so it is not prose: `--default-transition-duration: 140ms` and
  `--default-transition-timing-function: cubic-bezier(0.2, 0, 0, 1)` in `@theme`. The kit
  currently ships `duration-200`, `duration-700` and `ease-linear` in places; marketing
  components use the tokens.
- Everything respects `prefers-reduced-motion: reduce`, which drops decorative movement
  and keeps changes instant. A transform that carries state, such as the burger's X,
  snaps to its final form; dropping it would hide the state.

## Components

Marketing components are page-owned. The kit is used only where it is invisible
(Button semantics, Badge markup). `CtaButton` and `SectionHeader` exist
(`components/marketing/ui/`), and `Eyebrow` is the label `SectionHeader` renders rather than
a component of its own. `ProofStrip` and `FeatureSplit` do not exist yet: no page has needed
them, and their rows stay the spec for what one should do when a page does.

| Component       | Spec                                                                                                                                                                                                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CtaButton`     | `signal` fill, `ink` text (13.76:1), `rounded-control`, height `2.75rem` (44px), hover = the fill at 90%. One per screen. `tone="primary"` swaps the fill for cobalt (§Dosage).                                                                                                                         |
| Plan actions    | Every plan action on `/pricing` and the upgrade surfaces is one `CtaButton` action (`rounded-control`, 44px): `signal` only for the recommended plan, `quiet` otherwise, disabled `quiet` for the plan the reader owns. The landing pricing band has no recommendation fill: three equal quiet actions. |
| `Eyebrow`       | Geist Mono, `0.75rem`, uppercase, `0.08em`, `text-primary`. Section labels are identity, so they carry the brand rather than grey.                                                                                                                                                                      |
| `SectionHeader` | Eyebrow + H2 + lede. Left-aligned by default.                                                                                                                                                                                                                                                           |
| `ProofStrip`    | Only renders when passed real data. No fallback numbers.                                                                                                                                                                                                                                                |
| `FeatureSplit`  | 7/5 asymmetric text/media. Replaces the equal-card row.                                                                                                                                                                                                                                                 |

**A marketing section is not a card grid.** If a section can be expressed as "N equal
`<Card>`s in a row", it is the kit's default layout wearing a headline, and it is what made
the page look generic. Change the composition, not the copy.

### Product imagery

The page sells a product, so it has to show one. Text alone does not convert, and this
is the section that makes the difference between a landing page and a brochure.

**Real UI, rendered rather than photographed.** Imagery is produced by the product's own
components with fixture data wherever a component can be reused: it is the same code the
signed-in user gets, so it shows what is actually behind the sign-up button.

That is a stronger claim than a screenshot, not a weaker one. A capture is a frozen
statement — "the product looked like this on 14 November" — and it becomes quietly false the
next time the UI moves. A rendered component cannot drift: it either compiles and renders
now, or it does not appear. It is also sharp at every size, and correct for the visitor's
locale and theme without a second asset set.

What stays banned is the **hand-built approximation**: a drawn or re-implemented lookalike of
a product that exists. That is a fabricated claim in the same family as the invented
testimonials. The line is re-use versus re-implementation, not rendered versus captured.

There is **no capture path**. Every marketing visual is a product component rendered with
fixture data. If a component is currently welded to a hook — a live query, an auth context —
the answer is to extract its presentational half behind props, not to photograph it. That
extraction is product work with a mechanical shape, and it is the price of the rule: the page
shows the product because it _is_ the product, and nothing on it is a frozen copy that can
drift.

**Rendered at build time.** A preview is produced by the same render Next already does for
this route: the markup is in the initial document, so the content paints before any
JavaScript runs. Hydration attaches behaviour to markup that is already there; it is not
client-side rendering, and it is not a cost to design around.

What is worth guarding is the bundle, not the hydration pass: a preview must not add a client
boundary the marketing page does not already have, and any JavaScript it does pull in is
measured and reported rather than assumed harmless. Interactivity is allowed when it comes
from reusing the product's own component — that is the point of re-using it — but the page
does not grow controls a visitor has no use for.

Frames: **no border, no plate, no shadow.** A rendered component sits directly on paper and is
separated by space, like the rest of the type system. The plate existed to stop a light
_capture_ looking pasted onto a dark page; a component renders in the visitor's theme, so the
reason disappears with the captures.

Stock art, illustration and hand-built lookalikes remain banned outright.

| Property                | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source                  | A product component under `apps/web/src/components/**`, reused as-is, driven by fixtures from `components/marketing/previews/**`. There is no `public/marketing` directory and no capture step.                                                                                                                                                                                                                                                       |
| Locale                  | **One locale per render, never mixed.** The component reads the page's locale, and its fixture data is localised to match, so a Polish page cannot end up wrapping English demo content.                                                                                                                                                                                                                                                              |
| Theme                   | **Automatic, because it is the real component.** Tokens resolve from the visitor's theme at paint time; there is no second asset set and no `resolvedTheme` picker, because there are no assets.                                                                                                                                                                                                                                                      |
| Frame                   | None. The component sits on paper like the type does — see the frame rule above.                                                                                                                                                                                                                                                                                                                                                                      |
| Density                 | Whatever the component renders. Do not shrink a surface below its legible size to make it fit a column; change the layout instead.                                                                                                                                                                                                                                                                                                                    |
| Alt text                | For an `<img>` only. A rendered component carries its own accessible text; do not wrap it in decorative `alt` scaffolding.                                                                                                                                                                                                                                                                                                                            |
| Caption                 | Optional, mono, one line, and factual. No invented metrics above or below a real surface.                                                                                                                                                                                                                                                                                                                                                             |
| What cannot be rendered | If a component needs client measurement before it produces markup, it cannot appear at all. recharts 3.x is the worked example: even `<BarChart width={400} height={300}>` server-renders an empty `div`, because layout is committed in an effect (recharts#6139). The response is to drop the visual, **not** to capture it and **not** to redraw it — a picture of a component we cannot render is the same fabrication as a hand-built lookalike. |

Placement: one dominant surface in the hero, and no more than a few elsewhere that each carry a
different claim — a hero plus two is not "showing the product", it is a decoration. Every surface
must show something a visitor can read, and must say something the copy does not.

Most of these exist in the current page; the ones already removed stay removed. None may
return.

1. Blurred gradient blobs behind the hero.
2. A sparkles-icon badge above the h1.
3. Three or four equal cards as the only presentation of a feature set.
4. Rainbow icon tints. One accent per page, not one per icon.
5. Gradient text, glassmorphism, side-stripe borders.
6. Counters the product cannot measure.
7. Centered hero + centered section + centered CTA, start to finish.
8. "AI-powered" as an adjective in a badge.
9. A `Card` that only wraps another `Card`, or a section component that renames a div.

## Token migration

Everything lands in `apps/web/src/app/globals.css` (`:root`, `.dark`, `@theme inline`).

| Token                          | Light                       | Dark                        |
| ------------------------------ | --------------------------- | --------------------------- |
| `--background`                 | `0.972 0.014 85`            | `0.155 0.035 264`           |
| `--foreground`                 | `0.175 0.022 264`           | `0.960 0.006 85`            |
| `--card`                       | `0.985 0.006 85`            | `0.215 0.022 264`           |
| `--card-foreground`            | `var(--foreground)`         | `var(--foreground)`         |
| `--popover`                    | `0.985 0.006 85`            | `0.215 0.022 264`           |
| `--popover-foreground`         | `var(--foreground)`         | `var(--foreground)`         |
| `--primary`                    | `0.455 0.215 264`           | `0.680 0.150 264`           |
| `--primary-foreground`         | `0.972 0.014 85`            | `0.175 0.022 264`           |
| `--secondary`                  | `0.905 0.012 85`            | `0.265 0.025 264`           |
| `--secondary-foreground`       | `0.450 0.020 264`           | `0.900 0.010 85`            |
| `--muted`                      | `0.945 0.016 85`            | `0.240 0.025 264`           |
| `--muted-foreground`           | `0.470 0.020 264`           | `0.720 0.020 264`           |
| `--accent`                     | `0.930 0.012 85`            | `0.265 0.028 264`           |
| `--accent-foreground`          | `var(--foreground)`         | `var(--foreground)`         |
| `--destructive`                | `0.560 0.185 27.325`        | `0.635 0.180 27.325`        |
| `--destructive-foreground`     | `0.972 0.014 85`            | `0.175 0.022 264`           |
| `--success`                    | `0.505 0.100 155`           | `0.720 0.130 155`           |
| `--warning`                    | `0.530 0.100 75`            | `0.780 0.125 75`            |
| `--info`                       | `var(--primary)`            | `var(--primary)`            |
| `--border`                     | `0.880 0.012 85`            | `0.300 0.025 264`           |
| `--input`                      | `0.630 0.020 264`           | `0.520 0.025 264`           |
| `--ring`                       | `0.455 0.215 264`           | `0.680 0.150 264`           |
| `--sidebar`                    | `0.985 0.006 85`            | `0.190 0.030 264`           |
| `--sidebar-foreground`         | `var(--foreground)`         | `var(--foreground)`         |
| `--sidebar-primary`            | `var(--primary)`            | `var(--primary)`            |
| `--sidebar-primary-foreground` | `var(--primary-foreground)` | `var(--primary-foreground)` |
| `--sidebar-accent`             | `0.930 0.012 85`            | `0.265 0.028 264`           |
| `--sidebar-accent-foreground`  | `var(--foreground)`         | `var(--foreground)`         |
| `--sidebar-border`             | `var(--border)`             | `var(--border)`             |
| `--sidebar-ring`               | `var(--ring)`               | `var(--ring)`               |
| `--signal`                     | `0.880 0.210 122`           | `0.880 0.210 122`           |
| `--signal-foreground`          | `0.175 0.022 264`           | `0.175 0.022 264`           |
| `--cobalt-hover`               | `0.560 0.200 264`           | `0.620 0.170 264`           |

`--radius` is **not** in this table on purpose (§Shape). Public pages always keep the
values above. Org branding derives a complete light and dark palette from up to three seed
colours and overrides these tokens only under
`:root[data-route-surface="app"][data-brand-org]`; unbranded app surfaces also keep the
values above. The generator lives in `packages/palette` and the rules are in `SPEC.md`.

Additions to `@theme inline` (none of these exist today, so `bg-signal` silently does
nothing until they are declared):

- `--color-signal`, `--color-success`, `--color-warning`, `--color-info`
- `--radius-control`, `--radius-panel`
- `--font-display`
- `--default-transition-duration`, `--default-transition-timing-function`
- `--chart-1` … `--chart-6` — six categorical steps; the sixth is the leeched red, because
  `--destructive` is a UI semantic and cannot double as a data-series colour.

**Do not map `--signal` onto `--accent`.** `--accent` and its foreground appear in 15 of the
60 kit components and in 42 files app-wide; pointing it at the accent paints every menu row
acid lime. `--signal` is a new token consumed by exactly three utilities: `bg-signal`,
`ring-signal`, and a `border-b-signal` underline. `text-signal` on `paper` is forbidden.

### Known residue outside this scope

Removing the old identity from the code is not finished by changing tokens, and these are
deliberately not in this PR:

- 65 hardcoded `violet-/indigo-/cyan-/purple-` utilities across 12 files, including
  `packages/ui/src/components/ui/stat-card.tsx`.
- 27 arbitrary font sizes (`text-[11px]`×10, `text-[10px]`×10, `text-[15px]`×4, …).
- The kit's `input-group` draws its ring on the **group**: the `fieldset` carries
  `ring-[3px] ring-ring/50` (plus `ring-destructive/20` when its control is invalid) and
  the inner control opts out, so the cue belongs to the wrapper. `checkbox`,
  `radio-group`, `switch`, `tabs`, `input-otp`, `calendar` and the remaining kit controls
  that still draw `ring-ring/50` at 50% (`accordion`, `slider`, `scroll-area`,
  `navigation-menu`, `item`, `badge`, `toggle` today) share the same problem, and the
  quiz option card mirrors it at the app level; cobalt at 50% over paper measures
  **2.45:1**, below the 3:1 that 1.4.11 requires. The three field primitives (`Input`,
  `Textarea`, `SelectTrigger`) now draw the solid 2px ring at a 2px offset; the rest is
  its own change.

## Accessibility floor

- Body text ≥ 4.5:1, large text ≥ 3:1.
- Decorative rules are exempt from any minimum; anything carrying control identity is
  ≥ 3:1 (§Boundaries).
- One `<h1>` per page, no skipped heading levels.
- **Touch targets ≥ 24×24 CSS px (WCAG 2.5.8 AA), and ≥ 44×44 for any primary CTA.** The
  kit's `size="lg"` is `h-10` (40px), so `CtaButton` declares its own `2.75rem` height
  rather than calling it 44px and shipping 40. The 44px figure is AAA (2.5.5), not AA;
  say which.
- Focus visible everywhere: solid `ring` (not `/50`), `2px`, with a `2px` offset. Never
  `outline: none`. The ring is opaque and measured: `--ring` is **7.42:1** against the
  field fill and **7.12:1** against the `2px` `--background` offset band in light
  (7.15:1 as flat tokens); 6.02:1 and 6.69:1 in dark. The invalid field's ring
  (`--destructive`) is 4.91:1 and 4.72:1 on the fill. Nothing about a focus cue may
  fade: a field's transition is colour-only, so blur removes the ring in the frame it
  happens rather than over 150ms (which left a glowing line above the field, and measured
  2.45:1 at 50% alpha while it faded).
- Links in body copy are distinguished by underline or weight, not colour alone.
- Every motion respects `prefers-reduced-motion`.

## Open decisions

1. **Dark parity timing.** Tokens for both modes are specified here. Dark is **live today**
   for anyone with a dark OS (`defaultTheme="system"`), so deferring it means shipping the
   current violet-on-slate until it is done.
2. **Marketing layout shell.** Required before full-bleed bands exist.
