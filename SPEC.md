# Org Brand Palettes

Status: implementation spec for the org branding rework.
Scope: main web app (`apps/web`) and shared packages (`packages/server`, `packages/palette`).
All changes ship in one feature branch and one PR.

## Goal

Let an organization on a plan with the `branding` entitlement apply its identity to the
whole product:

- Three seed colours: primary, background, accent. Each seed is optional except primary
  in practice; missing seeds fall back to defined defaults.
- The platform computes full light and dark token maps from the seeds. Admins do not
  edit tokens.
- An organization can set the scheme: `user` (member choice), `light`, `dark` or
  `system`. A fixed scheme is enforced for members while the organization is active.
- The scheme, palette and logo resolve on the server before the first paint. A hard
  reload never flashes the default StudiQ colours or the wrong scheme.
- Public-facing pages (marketing, auth and service pages) keep the fixed StudiQ
  scheme. Org branding and enforced schemes apply only to product app routes.
- Color/scheme edits preview immediately across the app on the client only: a
  top-bar badge says Preview mode / Unsaved theme changes, the manager can walk
  around product pages, and Save or Discard ends the preview (no seven-screen
  mock preview).

## Non-goals (MVP)

- Branded pre-auth pages (`/login`, `/register`, `/`). They keep StudiQ branding because
  there is no active organization before sign-in.
- Branded e-mail templates.
- Custom fonts, radii, spacing, logos on static PWA icons, or per-user overrides.
- Token-level editing or arbitrary CSS.

## Surface split (public vs app)

- **Public surface**: `/`, `/pricing`, `/features`, `/contact`, `/terms`, `/privacy`,
  `/status`, `/login`, `/register`, `/password/*`, `/join` and any unknown path. These
  pages always render the fixed StudiQ tokens, original `bg-paper-grain` ramp and the
  member's own theme choice. An active org cookie never changes them.
- **App surface**: `/app`, `/edu`, `/manage`, `/setup`, `/dashboard`, `/checkout` and
  `/billing`. Org branding, enforced scheme and the generated app background ramp apply
  only here.
- `apps/web/src/lib/surface.ts` is the single classifier. The proxy stamps the request
  with `x-studiq-surface`; the root layout and `generateViewport` use it to skip branding
  on public routes. `BrandingProvider` re-evaluates the pathname on client navigation so
  moving between public and app clears or applies the palette, `data-route-surface` and scheme.
- App background tokens: `globals.css` exposes `--paper-ramp` for the fixed public paper
  and `bg-app-surface` for product shells. The generator adds `--app-surface-light`,
  `--app-surface-shade` and `--app-surface-ramp` per mode; unbranded app falls back to
  `--paper-ramp`. `AppShell`/setup/dashboard use `bg-app-surface`; marketing and auth
  shells keep `bg-paper-grain`.
- Generated root tokens are scoped to
  `:root[data-route-surface="app"][data-brand-org="<id>"]`, so both conditions must hold.

## Current state

- `organizations` carries `logo_url` and `brand_color` (one `#rrggbb` hex) from
  `supabase/migrations/20260920000002_org_branding.sql`.
- `branding` is a plan entitlement. `UpdateOrganizationSchema` validates the hex;
  `organization.controller.ts` requires `org.settings.manage` and the `branding`
  entitlement when the body carries branding fields.
- `useBranding` reads `/api/v1/me/orgs` and `/api/v1/me/entitlements` on the client.
  `BrandAccent` writes `--brand-accent*` custom properties in an effect, and only
  `nav-main` consumes them.
- Theme was `next-themes` 0.4.6: class attribute, `system` default, `localStorage` key
  `theme`, blocking inline script. The server never knows the theme or the palette.
  `viewport.themeColor` and `manifest.ts` are static.
- Design tokens live in `apps/web/src/app/globals.css` as CSS custom properties for
  light (`:root`) and dark (`.dark`, wrapped in `@media not print`). `DESIGN.md`
  defines contrast floors: text 4.5:1, control edges 3:1, primary-foreground flips
  between paper and ink, and no out-of-sRGB values.
- `active_org_id` is an HttpOnly cookie. `withAuth` honours it only after an `org_members`
  row proves membership. `active_scope=personal` selects the personal layer.
  `org.service.listOrgs` has no order; the client auto-selects the first membership when
  the scope is `unset`.

## Data model

Migration `20261221120000_org_brand_palettes.sql`:

- Keep `organizations.brand_color` as the primary seed. Existing values stay valid.
- Add `brand_background_color text` (nullable seed).
- Add `brand_accent_color text` (nullable seed).
- Add `brand_scheme text not null default 'user'` with
  `check (brand_scheme in ('user', 'system', 'light', 'dark'))`.

API fields map one to one:

| API field              | DB column                | Meaning                             |
| ---------------------- | ------------------------ | ----------------------------------- |
| `brandColor`           | `brand_color`            | Primary seed (`#rrggbb` or null)    |
| `brandBackgroundColor` | `brand_background_color` | Background seed (`#rrggbb` or null) |
| `brandAccentColor`     | `brand_accent_color`     | Accent seed (`#rrggbb` or null)     |
| `brandScheme`          | `brand_scheme`           | `user`, `system`, `light` or `dark` |
| `logoUrl`              | `logo_url`               | Unchanged                           |

All seeds accept `null` to clear the value. `brandScheme` is always present in responses
(default `user`). `org.service.listOrgs` returns the new fields on each membership so the
client can build the live palette on an org switch without another request.

## Palette generator (`packages/palette`)

A pure, dependency-free workspace package shared by the server and the browser. It holds
no React, Next or Supabase imports. No second implementation of the rules is allowed.

### Inputs and defaults

- Primary seed: `brandColor`; when null use `#1244CB` (the current cobalt).
- Background seed: `brandBackgroundColor`; when null use the current design surfaces:
  warm paper hue (85°) for light mode and the primary hue (cobalt-like) for dark mode,
  at the fixed lightness ladder below.
- Accent seed: `brandAccentColor`; when null derive it from the primary hue
  (`hue + 180°`) at target chroma `0.210`, searching lightness `0.60..0.90` for the
  highest gamut-clamped chroma that keeps the accent readable in one mode.
- Scheme does not change the generator output. Both mode maps are always produced.

### Computation

1. Convert each hex seed to OKLCH.
2. Every token uses a fixed lightness ladder from `DESIGN.md`; the seed supplies hue and
   bounded chroma only. Lightness never comes from the seed, so text and border contrast
   hold for every hue and chroma.
3. Clamp chroma into the sRGB gamut by reducing chroma at fixed lightness and hue. No
   token may be out of gamut; every token has a hex value for `viewport.themeColor`.
4. Output token groups matching the existing CSS variables:
   - Primary: `--primary`, `--primary-foreground`, `--cobalt-hover`, `--ring`, `--info`,
     `--sidebar-primary`, `--sidebar-primary-foreground`.
   - Primary foreground picks ink or paper by measured WCAG contrast.
   - Background: `--background`, `--foreground`, `--card`, `--card-foreground`,
     `--popover`, `--popover-foreground`, `--secondary`, `--secondary-foreground`,
     `--muted`, `--muted-foreground`, `--accent`, `--accent-foreground`, `--border`,
     `--input`, `--sidebar`, `--sidebar-foreground`, `--sidebar-accent`,
     `--sidebar-accent-foreground`, `--sidebar-border`, `--sidebar-ring`.
   - Surface tint chroma is capped so a saturated background seed still reads as paper.
   - Accent: `--signal`, `--signal-foreground` (ink or paper by contrast).
   - Charts: `--chart-1` follows primary; `--chart-2..5` rotate evenly from the primary
     hue at fixed lightness/chroma, clamped for contrast on card; `--chart-6` stays red.
   - App surface ramp: `--app-surface-light` (background +0.018 L light / +0.04 L dark)
     and `--app-surface-shade` (background -0.058 L light / -0.04 L dark), plus the
     generated `--app-surface-ramp` gradient declaration. Public `--paper-ramp` stays
     untouched.
   - Semantic values stay fixed: `--destructive`, `--destructive-foreground`, `--success`,
     `--warning` (the current light and dark values). Paper grain and dither stay fixed.

### Constraints

The generator returns `{ ok: true, palette: { light, dark, lightHex, darkHex }, effectiveSeeds }`
or `{ ok: false, errors }`. Checks run on the derived tokens in both modes.

- Gamut: every token is inside sRGB.
- Text contrast: `--foreground` and `--muted-foreground` reach at least 4.5:1 on
  `--background` and `--card`.
- Primary: reaches at least 4.5:1 on `--background` and `--card`; the generator adjusts
  primary lightness within its mode ladder if a seed would fall short.
- Foregrounds: `--primary-foreground` on `--primary` and `--signal-foreground` on
  `--signal` reach at least 4.5:1.
- Controls: `--input` reaches at least 3:1 on `--background` and `--card`.
- Charts: every chart token reaches at least 3:1 on `--card`.
- Seed separation:
  - OKLab chroma distance ≥ 0.06 between primary and accent in both modes;
  - OKLab ΔE ≥ 0.12 between accent and background/card in both modes.
- Error shape: `{ field: 'brandAccentColor' | 'brandBackgroundColor' | 'brandColor',
code: 'INVALID_COLOR' | 'ACCENT_TOO_CLOSE_TO_PRIMARY' | 'ACCENT_TOO_CLOSE_TO_BACKGROUND' }`.
  When the accent is derived, no separation error can occur.

Default seeds must satisfy every rule. Tests sweep the hue wheel, several chromas, greys
and extremes, assert gamut and every ratio, and pin the default output.

## Server resolution and no-flash rendering

Add a server resolver (`packages/server/src/lib/branding.ts` plus a cached app wrapper):

1. Read the session claims with the same verification as `withAuth`. No valid user or no
   valid account type returns null.
2. Choose the active organization:
   - If `active_org_id` is set, use it only when an `org_members` row exists.
   - Otherwise, if `active_scope=personal`, return null.
   - Otherwise, if the caller has memberships, use the first membership in
     deterministic order (earliest `joined_at`, then organization id). The client
     auto-select list uses the same order, so the first auto-selection lands on the
     organization already painted. Server branding therefore also covers the cold start
     before the cookie exists.
3. Resolve entitlements through the single `entitlementResolver` with a minimal
   `RequestContext`. Return null when `branding` is not in the resolved set.
4. Read the organization branding row. Build the resolved snapshot:
   `{ orgId, logoUrl, primaryColor, backgroundColor, accentColor, scheme, palette }`.
   `palette` is null when all three seeds are null; scheme still applies when set.

Render path:

- `RootLayout` and `generateViewport` call the cached resolver once per request.
- When a palette exists, render a `<style id="brand-palette">` block in `<head>` scoped
  to the organization: `:root[data-route-surface="app"][data-brand-org="<orgId>"]` for
  light tokens and
  `@media not print { :root.dark[data-route-surface="app"][data-brand-org="<orgId>"] }`
  for dark tokens. Set `data-brand-org` on `<html>` when the palette applies. A different
  organization's block cannot bleed into another tenant.
- A blocking `#theme-init` script in `<head>` owns the pre-paint class and color-scheme
  for `user`, `system` and fixed schemes, reading the single member storage key `theme`.
  React's `<html>` props stay static so client navigation or a server refresh cannot strip
  the class. `ThemeProvider` applies the enforced scheme on top of the member's saved
  choice without rewriting it; leaving the lock restores the saved choice, and `system`
  follows OS changes. `ThemeSwitch` shows the enforced choice while locked.
- Pass the initial snapshot to a `BrandingProvider` client context. `useBranding()`
  reads that context, so the generated palette style and logo URL exist in the first
  HTML; the app shell's org-switcher skeleton paints the logo while auth resolves.
- `BrandingProvider` also reads `useOrgs()` and `useEntitlements()`. Once both answer for
  the active org, it recomputes the snapshot with the shared generator (same rules) and
  updates `data-brand-org` plus a live style block (`#brand-palette-live`) for org
  switches and settings saves without a reload. Pending reads keep the server snapshot,
  so the first render never drops the palette.
- `generateViewport` takes `themeColor` from the generated `--background` hex for light
  and dark. `manifest.ts` stays static.
- `ThemeSwitch` stays visible but disabled with an accessible tooltip when the org
  enforces a scheme. It re-enables in personal scope or an org with `user` scheme.
- Remove the old client-only `BrandAccent` and the `--brand-accent*` tokens. The full
  palette now overrides the standard tokens; `nav-main` uses `--sidebar-accent`.

Performance: the layout query runs on document loads only. `cache()` deduplicates it
between `generateViewport`, `RootLayout` and pages in one request.

## API and validation

- `UpdateOrganizationSchema`: seeds accept `#rrggbb` or null; `brandScheme` accepts the
  four literals. Reject other values with `VALIDATION_INVALID_INPUT`.
- Controller: require `org.settings.manage` as today; require the `branding` entitlement
  when the raw body carries any branding field (logo, three seeds, scheme).
- Cross-seed constraints need the effective seeds (incoming values merged over the
  existing row). The update path validates the merged seeds with the shared generator
  before writing. Failure returns 422 `UNPROCESSABLE_ENTITY` with field issues carrying
  the generator error code.
- `organization.service` writes only provided fields; nullable values write SQL null.
- Response schemas (`UpdateOrganizationSchema` response path, settings fetch, `listOrgs`)
  include the new fields and `brand_scheme`.

## Settings and preview mode

`/manage/settings`:

- Keep the existing logo controls and locked card for plans without `branding`.
- Primary colour picker keeps the existing label and picker semantics.
- Background colour (clearable to default) and accent colour (clearable to derived)
  pickers, plus a scheme select (`Member choice`, `Follow system`, `Light`, `Dark`).
- No mock screens or live-preview card.
- Edits write a client-only `BrandingDraft` (`primary`, `background`, `accent`,
  `scheme`, `orgId`) held in `BrandingProvider` and mirrored to `sessionStorage`
  under the single key `studiq-brand-draft` (organization id inside the value).
  Nothing is sent to the API until Save. Drafts from another org are discarded; drafts
  equal to the saved row clear themselves.
- `BrandingProvider` applies the draft over the saved branding for the app surface
  only (`applyBrandingDraft`), including scheme enforcement and the app surface ramp.
  Invalid seed sets keep the saved palette and preview only the chosen scheme; the
  settings form shows the constraint error and disables Save.
- `BrandingPreviewBadge` sits in the AppShell top bar while the draft is dirty:
  `Preview mode · Unsaved theme changes`, links back to `/manage/settings`, and has a
  Discard (X) action. The settings form also shows **Discard changes** beside Save.
- Saving writes all four fields with one `PUT`; when the refetched org snapshot equals
  the draft the draft clears and the badge disappears. Save does not use the draft
  until the user clicks it.

## Migration and tests

- Migration: timestamped file under `supabase/migrations/`; update generated
  `packages/server/src/types/database.ts` by hand for the three columns; run `bun run
db:lint` and `bun run review:changed`.
- Palette package tests: baseline, hue sweep, gamut, contrast floors, separation errors,
  deterministic output.
- Model tests: nullable seeds, scheme enum, invalid hex.
- Controller/service tests: entitlement gate covers new fields; update writes new
  columns; listOrgs returns them.
- Existing QA tests keep working: `brandColor` API and the `Kolor marki` label stay.
- Run `bun run lint`, `bun run typecheck:all`, `bun run knip`, `bun run test:unit`,
  `bun run format:check`, and a production build through `bun run env:build`/`env:ensure`.
- Local QA: create an organization on a plan with `branding`, edit seeds and scheme,
  verify the client draft updates app surfaces and the top-bar badge without an API
  write, walk the app in preview mode, discard and save, hard reload public and app
  pages, verify first paint/theme cleanup and surface isolation, switch personal
  scope, and verify invalid seeds are refused.

## Flagged existing token uses

These are pre-existing labels or uses that the generator must not hide by tuning a token:

- **`--accent` / `--sidebar-accent` are neutral hover surfaces, not the brand accent.** The
  admin's "accent" seed maps to `--signal` and `--signal-foreground` (the product accent
  fill). Mapping it onto `--accent` would retint every shadcn hover surface (71 utilities)
  and break the contrast assumptions there. Keep the seed field named "accent" and keep the
  token split.
- **`--destructive-foreground` is used as a dark chart colour** in
  `apps/web/src/app/(frontend)/edu/stats/activity/page.tsx` (`activeStudents.dark`). That
  token means text on a destructive fill (dark ink), not a readable chart red. The
  generator keeps both destructive tokens at their fixed values, so this behaviour is
  unchanged and flagged for a separate chart-token fix instead of being masked here.
- **`--cobalt-hover` is the generic primary hover token.** The name says cobalt, but
  components consume it as the hover of `--primary` (`Navbar`, `CtaButton`, quiz result
  preview). The generator writes it from the primary seed, which is correct behaviour
  under a stale name; renaming it is outside this rework.
- **Destructive controls hardcode white text.** `packages/ui` `Button` and `Badge`
  destructive variants use `text-white` instead of `--destructive-foreground`; left
  unchanged and flagged because status tokens stay fixed in the generator.

## Audit findings

An independent audit of app vs public token leaks reviewed `globals.css`, route layouts,
marketing/auth components and the branding providers. Addressed in this work:

- Root layout applied palette, forced scheme and viewport colours to every route. The
  proxy now classifies the request surface and stamps `x-studiq-surface`; the root layout
  skips branding, forced scheme and branded viewport colours on public routes.
- `bg-paper-grain` held hardcoded opaque light/dark ramps shared with `AppShell`, so a
  brand background seed could not paint the app surface. Split into fixed `--paper-ramp`
  (`bg-paper-grain`, public) and brandable `--app-surface-ramp` (`bg-app-surface`, app).
- The public `Navbar` rendered the org logo from `useBranding`; removed so public headers
  always show the StudiQ mark. The app sidebar still shows the org logo.
- Public auth cards (`/join`, password reset/update, dev quick login) borrowed `--sidebar`
  tokens; switched to the public `bg-card`/`border-border` pair.
- `BrandingProvider` re-evaluates the pathname on client navigation. Public pages get no
  branding context; app routes mount the data child that reads orgs/entitlements, so
  signed-in public pages do not fetch app branding data. The provider element stays
  constant so children never remount across surface changes.
- Leaving the app surface could leave a forced theme class/style or stale brand tokens.
  The provider clears `data-brand-org`, the live style and surface state; `ThemeProvider`
  reapplies the stored theme before paint when any scheme lock (fixed light/dark or
  system) is released.
- The route marker uses `data-route-surface` so it cannot collide with dialog/drawer
  `data-surface="dialog|drawer"`.

Residual notes (not branding leaks, kept out of scope): `<meta name="theme-color">` is
server-rendered per document and does not update on client-side surface transitions; the
public signed-in header still reuses account-menu components for dashboard links; some
marketing previews reuse app components, whose tokens remain fixed by the public scheme
gate. The old seven-screen mock preview was removed in favour of client draft preview
mode with the top-bar indicator.

## Delivery phases

1. **MVP (functional)**: migration and columns, palette package and generator tests,
   model/controller/service updates, server resolver and SSR palette/scheme injection,
   `BrandingProvider` and `ThemeSwitch` lock, settings form with three seeds and scheme,
   client draft preview mode with top-bar badge, local build and tests.
2. **Polish after MVP**: threshold tuning, any QA findings, docs (`DESIGN.md` token
   note) if needed.
