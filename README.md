# Paperboy

A document scanner that runs entirely in the browser. Photograph a page at any
angle, drag the four corners if the auto-detect is off, and get a flat, cleaned-up
scan as a JPG. No upload, no account, no server — OpenCV compiled to WebAssembly
does the work locally.

![Paperboy scanning a page](preview.png)

## Run it

```sh
./serve.sh          # http://localhost:8080
./serve.sh 3000     # or any port
```

Any static server works (`python3 -m http.server`, `npx serve`, Live Server).
Open **localhost**, not a LAN IP: `getUserMedia` only grants camera access on
`https://` or `localhost`.

## Try it without a camera

- `?demo=1` — loads a synthetic photo of a page on a desk, runs detection and
  scans it. Good for checking the whole pipeline in one shot.
- `?selftest=1` — headless-friendly test. Builds a perspective-warped page,
  asserts the detector lands within 45px of the true corners, checks the scan's
  aspect ratio and brightness, and prints PASS/FAIL. `document.title` becomes
  `SELFTEST PASS` so a script can grep it.

## What it does

1. **Find the page.** Downscale to 1000px, grayscale, blur, Canny, dilate, then
   walk the contours. A candidate must be a convex quadrilateral, cover at least
   5% of the frame, and score well on a mix of area and right-angled corners.
   The winner is nudged outward slightly so the page's own edge line does not
   clip text. If nothing convinces it, you get a draggable inset rectangle
   instead of an empty stage.
2. **Un-warp it.** Corners are ordered top-left → clockwise, the output size is
   taken from the longer of each opposite pair of sides, and
   `getPerspectiveTransform` + `warpPerspective` maps the quad to a rectangle.
   Long edge is capped at 2400px.
3. **Clean it up.** Three finishes:
   - **Colour** — CLAHE on the L channel in Lab, chroma untouched.
   - **Grey** — grayscale plus CLAHE.
   - **Black & white** — blur, adaptive Gaussian threshold, median blur to drop
     speckle. The detail slider controls the threshold block size.
4. **Export.** JPEG at quality 0.92 with a timestamped filename.

Corners are draggable (pointer events, works with touch). Anything that changes
the geometry invalidates the preview so the download can never be stale.

## Files

| file | what it is |
| --- | --- |
| `index.html` | markup: stage, toolbar, settings panel |
| `styles.css` | paper-and-ink theme, stacked layout under 980px |
| `app.js` | camera, upload, drag handles, busy states, export |
| `detect.js` | OpenCV geometry: `detectDocument`, `warpDocument`, filters |
| `sample.js` | synthetic desk photo used by the demo and the self-test |
| `selftest.js` | assertions, loaded but inert unless `?selftest=1` |
| `vendor/opencv.js` | OpenCV 4.13.0, wasm embedded, ~10 MB, served locally |

## Notes and limits

- **No OCR.** This produces an image, not text. Tesseract.js would be the next
  layer if you want searchable PDFs.
- **HEIC** works only where the browser can decode it (Safari usually can,
  Chrome usually cannot). The error toast says so.
- The first load parses ~10 MB of WebAssembly; the stage shows a "Loading
  OpenCV…" overlay and controls stay disabled until then.
- Photos are capped at 3000px on the long edge before processing to keep wasm
  memory predictable.
- Tested in Chrome 158 (headless for the self-test) at 1440px and 500px wide.

## If you fork it

- The filter set is one `switch` in `detect.js` (`applyFilter`).
- The corner score is `areaRatio * 0.62 + angleScore * 0.38` — raise the angle
  weight if you photograph pages against busy backgrounds.
- `MAX_SOURCE`, `MAX_OUTPUT` and `MAX_DETECT_SIDE` at the top of `detect.js` are
  the performance dials.
