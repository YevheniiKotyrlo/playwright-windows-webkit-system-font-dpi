# Windows WebKit computes CSS system fonts at the display scale's size under `deviceScaleFactor: 1`

`repro.mjs` clones microsoft/playwright's `main`, builds it, installs the Firefox and WebKit it pins, and in each, launched headless with a page at `deviceScaleFactor: 1`, sets `element.style.font` to `caption`, `icon`, `menu`, `message-box`, `small-caption` and `status-bar` and reads the computed `fontSize` and `fontFamily`. Beside them it prints the height Windows' `SystemParametersInfo` (`SPI_GETNONCLIENTMETRICS`, `SPI_GETICONTITLELOGFONT`) gives each font in a DPI-unaware thread, the 96-DPI size, and in a per-monitor DPI aware (v2) thread. It exits 1 while WebKit computes a system font at the per-monitor aware height where it differs from the 96-DPI one, 0 once WebKit computes every system font at its 96-DPI size, and 2 when a step fails or the display scale is 100 %, where the two heights agree.

## Run

On Windows at a display scale other than 100 % (Settings > System > Display > Scale), with Node 20 or later and git:

```sh
node repro.mjs
```

`PLAYWRIGHT_DIR=<checkout> node repro.mjs` uses a checkout already built with `npm ci && npm run build`.
