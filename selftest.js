/* Headless-friendly self-test: build a synthetic photo of a page, run the real
 * detector and filters, and assert the geometry and output look sane.
 * Open http://localhost:PORT/?selftest=1 and read the panel, or run Chrome with
 * --dump-dom and grep for "SELFTEST PASS".
 */
(function () {
  'use strict';

  if (!new URLSearchParams(location.search).has('selftest')) return;

  const panel = document.createElement('div');
  panel.className = 'selftest';
  panel.id = 'selftest';
  document.body.appendChild(panel);

  const summary = document.createElement('h1');
  summary.id = 'selftest-summary';
  summary.textContent = 'SELFTEST RUNNING…';
  panel.appendChild(summary);

  const log = document.createElement('div');
  panel.appendChild(log);

  let failures = 0;

  function check(name, ok, detail) {
    const line = document.createElement('div');
    line.className = ok ? 'pass' : 'fail';
    line.textContent = (ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  —  ' + detail : '');
    log.appendChild(line);
    if (!ok) failures++;
  }

  function meanBrightness(canvas) {
    const ctx = canvas.getContext('2d');
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let sum = 0, n = 0;
    for (let i = 0; i < data.length; i += 16) { // every 4th pixel, red channel
      sum += data[i];
      n++;
    }
    return sum / n;
  }

  function inkCoverage(canvas) {
    const ctx = canvas.getContext('2d');
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let dark = 0, n = 0;
    for (let i = 0; i < data.length; i += 16) {
      if (data[i] < 80) dark++;
      n++;
    }
    return dark / n;
  }

  function cornerError(found, expected) {
    const used = new Set();
    let worst = 0;
    for (const p of found) {
      let bestIndex = -1, bestDist = Infinity;
      expected.forEach((q, i) => {
        if (used.has(i)) return;
        const d = Math.hypot(p.x - q.x, p.y - q.y);
        if (d < bestDist) { bestDist = d; bestIndex = i; }
      });
      used.add(bestIndex);
      worst = Math.max(worst, bestDist);
    }
    return worst;
  }

  function addPreview(canvas, label) {
    const wrap = document.createElement('figure');
    wrap.style.display = 'inline-block';
    wrap.style.margin = '12px 12px 0 0';
    canvas.style.width = '280px';
    canvas.style.height = 'auto';
    const cap = document.createElement('figcaption');
    cap.textContent = label;
    cap.style.fontSize = '11px';
    wrap.append(canvas, cap);
    panel.appendChild(wrap);
  }

  (async function run() {
    try {
      await window.DocScanApp.waitUntilReady();
      await new Promise((r) => setTimeout(r, 120)); // let wasm settle

      const t0 = performance.now();
      const sample = window.makeSamplePage();
      addPreview(sample.canvas, 'input photo (synthetic)');

      const detection = window.DocScan.detectDocument(sample.canvas);
      const tDetect = performance.now() - t0;

      check('detector found a page', detection.found, 'score ' + detection.score.toFixed(3));
      check('four corners returned', detection.corners.length === 4);

      const err = cornerError(detection.corners, sample.corners);
      check('corners land on the page', err < 45, 'worst ' + err.toFixed(1) + 'px');

      const expectedAspect = 880 / 640;
      const tWarp = performance.now();
      const color = window.DocScan.warpDocument(sample.canvas, detection.corners, 'color');
      const tColor = performance.now() - tWarp;
      addPreview(color, 'colour · ' + color.width + '×' + color.height);

      const aspect = color.width / color.height;
      check('scan keeps the page proportions', Math.abs(aspect - expectedAspect) / expectedAspect < 0.08,
        aspect.toFixed(3) + ' vs ' + expectedAspect.toFixed(3));

      const colorMean = meanBrightness(color);
      check('colour scan is page-bright', colorMean > 140 && colorMean < 252, 'mean ' + colorMean.toFixed(0));

      const bw = window.DocScan.warpDocument(sample.canvas, detection.corners, 'bw', { blockSize: 31 });
      addPreview(bw, 'b&w · ' + bw.width + '×' + bw.height);
      const bwMean = meanBrightness(bw);
      const ink = inkCoverage(bw);
      check('b&w paper goes white', bwMean > 200, 'mean ' + bwMean.toFixed(0));
      check('b&w keeps the text', ink > 0.004 && ink < 0.35, 'ink ' + (ink * 100).toFixed(2) + '%');

      const gray = window.DocScan.warpDocument(sample.canvas, detection.corners, 'gray');
      addPreview(gray, 'grey · ' + gray.width + '×' + gray.height);
      check('grey scan is readable', meanBrightness(gray) > 150, 'mean ' + meanBrightness(gray).toFixed(0));

      check('detection is fast enough', tDetect < 4000, tDetect.toFixed(0) + 'ms');
      check('colour warp is fast enough', tColor < 4000, tColor.toFixed(0) + 'ms');

      summary.textContent = failures === 0 ? 'SELFTEST PASS' : 'SELFTEST FAIL (' + failures + ')';
      summary.className = failures === 0 ? 'pass' : 'fail';
      document.title = summary.textContent;
      document.body.dataset.selftest = failures === 0 ? 'pass' : 'fail';
    } catch (err) {
      console.error(err);
      failures++;
      summary.textContent = 'SELFTEST FAIL (exception)';
      summary.className = 'fail';
      check('no exception', false, err && err.message ? err.message : String(err));
      document.title = summary.textContent;
      document.body.dataset.selftest = 'fail';
    }
  })();
})();
