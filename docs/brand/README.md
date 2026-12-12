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

| File                                  | Size     | Use                                   |
| ------------------------------------- | -------- | ------------------------------------- |
| `apps/web/src/app/favicon.ico`        | 16/32/48 | Legacy tab icon                       |
| `apps/web/src/app/icon.png`           | 512      | Browser tab and bookmarks             |
| `apps/web/src/app/apple-icon.png`     | 180      | iOS home screen                       |
| `apps/web/public/icon-192.png`        | 192      | `manifest.ts`, `any`                  |
| `apps/web/public/icon-512.png`        | 512      | `manifest.ts`, `any`, schema.org logo |
| `apps/web/public/icon-maskable-*.png` | 192/512  | `manifest.ts`, `maskable`             |
| `apps/admin/src/app/icon.png`         | 512      | Admin panel tab                       |

The browser and Apple icons use the `app/` file conventions, so Next.js writes
the `<link>` tags. The manifest icons stay in `public/` because the manifest needs
a stable path and `app/` icons are content-hashed.

## Export

`bun scripts/brand-icons.ts` writes every file above from `logo-mark.svg`. The
mark sits at 80 % of the field for `any`, 76 % for the tab icon (16 px needs more
margin) and 60 % for `maskable`, where the platform crops to a circle.

The field is `paper` in both colour schemes. One icon then reads on a light and a
dark browser chrome, and the `S` never disappears into a dark tab bar.

To change the mark, edit the SVG in a vector tool and run the script. Do not
edit a PNG: the next run overwrites it.
