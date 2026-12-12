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

| File                                  | Field   | Fill of the square | Use                             |
| ------------------------------------- | ------- | ------------------ | ------------------------------- |
| `apps/web/public/icon.svg`            | none    | 100 %              | Browser tab, follows the scheme |
| `apps/web/src/app/favicon.ico`        | none    | 100 %              | Legacy tab fallback             |
| `apps/web/src/app/apple-icon.png`     | `paper` | 90 %               | iOS home screen                 |
| `apps/web/public/icon-192.png`        | `paper` | 90 %               | `manifest.ts`, `any`            |
| `apps/web/public/icon-512.png`        | `paper` | 90 %               | `manifest.ts`, JSON-LD          |
| `apps/web/public/icon-maskable-*.png` | `paper` | 60 %               | `manifest.ts`, maskable         |
| `apps/admin/src/app/icon.png`         | `paper` | 90 %               | Admin panel tab                 |

The tab icon is the raw mark with no padding, so the ring uses the full square,
and the browser paints its own chrome behind it. The launcher and home-screen
icons keep the `paper` field: they land on a wallpaper we cannot see, and iOS
paints a transparent app icon black.

## Dark scheme

The `S` is `ink`, so on a dark chrome the raw mark would lose the letter. The
tab icon is therefore an SVG with one rule:

```css
.s {
  fill: #0c101a;
}
@media (prefers-color-scheme: dark) {
  .s {
    fill: #faf5eb;
  }
}
```

Light keeps cobalt / ink / lime. Dark becomes cobalt / paper / lime, which holds
about 15:1 against a dark Chrome bar. `favicon.ico` and the PNGs cannot switch
scheme; they are the fallback and stay on the light rendering.

## Export

`bun scripts/brand-icons.ts` writes every file above from `logo-mark.svg`.

To change the mark, edit the SVG in a vector tool and run the script. Do not
edit a PNG: the next run overwrites it.
