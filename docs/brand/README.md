# Brand mark

The StudiQ app mark: a cobalt ring, an ink `S` and a lime tine. It is the app icon
(browser tab, iOS home screen, PWA install). It is not the wordmark: the `StudiQ`
lockup on the site stays as it is.

| Part  | Token    | OKLCH             | Hex       |
| ----- | -------- | ----------------- | --------- |
| Ring  | `cobalt` | `0.455 0.215 264` | `#1244CB` |
| `S`   | `ink`    | `0.175 0.022 264` | `#0C101A` |
| Tine  | `signal` | `0.880 0.210 122` | `#C1EC16` |
| Field | `paper`  | `0.972 0.014 85`  | `#FAF5EB` |

`logo-mark.svg` is the master and the only source. It is vector, so every size
renders flat: no raster noise on an edge and none inside a fill. The ring is a
`<circle>`; the `S` and the tine are polygons traced from the artwork.

## Files

| File                                  | Field   | Fill of the square | Use                     |
| ------------------------------------- | ------- | ------------------ | ----------------------- |
| `apps/web/src/app/favicon.ico`        | none    | 100 %              | Legacy tab icon         |
| `apps/web/src/app/icon.png`           | none    | 100 %              | Browser tab, bookmarks  |
| `apps/web/public/icon-192.png`        | none    | 100 %              | `manifest.ts`, `any`    |
| `apps/web/public/icon-512.png`        | none    | 100 %              | `manifest.ts`, JSON-LD  |
| `apps/web/src/app/apple-icon.png`     | `paper` | 90 %               | iOS home screen         |
| `apps/web/public/icon-maskable-*.png` | `paper` | 60 %               | `manifest.ts`, maskable |
| `apps/admin/src/app/icon.png`         | none    | 100 %              | Admin panel tab         |

The browser and Apple icons use the `app/` file conventions, so Next.js writes
the `<link>` tags. The manifest icons stay in `public/` because the manifest needs
a stable path and `app/` icons are content-hashed.

The tab icon is the raw mark with no padding, so the ring uses the full square.
The OS icons keep the `paper` field: iOS paints a transparent app icon black,
and a maskable icon needs a surface for the launcher's crop.

## Known limit

The `S` is `ink`. On a dark browser chrome the raw mark leaves the `S` almost
invisible: the ring and the tine read, the letter does not. Fix it with an icon
pair (`light` raw, `dark` on `paper`) declared through `icons` in
`generateMetadata`, which is what the placeholder icons did before this change.

## Export

`bun scripts/brand-icons.ts` writes every file above from `logo-mark.svg`.

To change the mark, edit the SVG in a vector tool and run the script. Do not
edit a PNG: the next run overwrites it.
