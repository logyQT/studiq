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

`logo-mark.png` is the master: 1026 × 1026, transparent field, flat token
colours. Every icon comes from it, so a change of mark means a new master and a
re-export.

## Files

| File                                  | Size     | Use                                        |
| ------------------------------------- | -------- | ------------------------------------------ |
| `apps/web/src/app/favicon.ico`        | 16/32/48 | Legacy tab icon                            |
| `apps/web/src/app/icon.png`           | 512      | Browser tab and bookmarks                  |
| `apps/web/src/app/apple-icon.png`     | 180      | iOS home screen                            |
| `apps/web/public/icon-192.png`        | 192      | `manifest.ts`, `any`                       |
| `apps/web/public/icon-512.png`        | 512      | `manifest.ts`, `any` and schema.org logo   |
| `apps/web/public/icon-maskable-*.png` | 192/512  | `manifest.ts`, `maskable` (60 % safe area) |
| `apps/admin/src/app/icon.png`         | 512      | Admin panel tab                            |

The browser and Apple icons use the `app/` file conventions, so Next.js writes
the `<link>` tags. The manifest icons stay in `public/` because the manifest needs
a stable path and `app/` icons are content-hashed.

## Export

The mark sits at 80 % of the field for `any`, 76 % for the tab icon (16 px needs
more margin) and 60 % for `maskable`, where the platform crops to a circle.

```bash
M=docs/brand/logo-mark.png
tile() { convert -size "$1"x"$1" xc:'#FAF5EB' \( "$M" -resize "$2x$2" \) -gravity center -composite -depth 8 "$3"; }
tile 1024 819 .tmp/any.png        # 80 %
tile 1024 778 .tmp/tab.png        # 76 %
tile 1024 614 .tmp/mask.png       # 60 %
convert .tmp/tab.png -define icon:auto-resize=48,32,16 apps/web/src/app/favicon.ico
convert .tmp/any.png -resize 512x512 apps/web/src/app/icon.png
convert .tmp/any.png -resize 180x180 apps/web/src/app/apple-icon.png
convert .tmp/any.png -resize 192x192 apps/web/public/icon-192.png
convert .tmp/any.png -resize 512x512 apps/web/public/icon-512.png
convert .tmp/mask.png -resize 192x192 apps/web/public/icon-maskable-192.png
convert .tmp/mask.png -resize 512x512 apps/web/public/icon-maskable-512.png
```

The field is `paper` in both colour schemes. One icon then reads on a light and a
dark browser chrome, and the `S` never disappears into a dark tab bar.
