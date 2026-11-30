/* Sample photo: a sheet of paper on a desk, photographed at an angle.
 *
 * Used by ?demo=1 (so the UI has something to show before you grant camera
 * access) and by selftest.js (so the detector can be verified without a webcam).
 * The page is rendered flat, then projective-warped onto the desk, which is the
 * same transform the scanner has to undo.
 */
(function () {
  'use strict';

  function mulberry32(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makePage(width, height) {
    const c = document.createElement('canvas');
    c.width = width; c.height = height;
    const g = c.getContext('2d');
    const rand = mulberry32(7);

    g.fillStyle = '#fdfbf4';
    g.fillRect(0, 0, width, height);

    // very slight paper mottling so thresholding has something to ignore
    for (let i = 0; i < 900; i++) {
      const x = rand() * width, y = rand() * height, r = 1 + rand() * 2.5;
      g.fillStyle = `rgba(120, 110, 92, ${0.02 + rand() * 0.035})`;
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }

    const pad = Math.round(width * 0.09);
    const ink = '#22252a';

    // masthead
    g.fillStyle = ink;
    g.font = `700 ${Math.round(height * 0.058)}px Georgia, "Times New Roman", serif`;
    g.fillText('FIELD NOTES', pad, Math.round(height * 0.16));

    g.fillStyle = '#8a8578';
    g.font = `400 ${Math.round(height * 0.026)}px Georgia, serif`;
    g.fillText('San Diego · coastal survey · sheet 04', pad, Math.round(height * 0.205));

    // rule
    g.fillStyle = '#c9c2b2';
    g.fillRect(pad, Math.round(height * 0.235), width - pad * 2, 2);

    // body lines, some short, some with a hanging bullet
    g.font = `400 ${Math.round(height * 0.028)}px Georgia, serif`;
    let y = Math.round(height * 0.30);
    const step = Math.round(height * 0.052);
    for (let i = 0; i < 10; i++) {
      if (i === 4) {
        y += Math.round(step * 0.35);
        g.fillStyle = '#9a9384';
        g.fillRect(pad, y, width - pad * 2 - 60, 2);
        g.fillStyle = ink;
        y += step;
      }
      const w = (0.42 + rand() * 0.5) * (width - pad * 2);
      g.fillStyle = 'rgba(34, 37, 42, .82)';
      g.fillRect(pad, y, w, Math.max(2, Math.round(height * 0.012)));
      y += step;
    }

    // a small grid of checkboxes, the kind of thing OCR should keep
    const gx = pad;
    const gy = Math.min(y + Math.round(step * 0.25), height - 100);
    const box = Math.round(height * 0.032);
    for (let row = 0; row < 2; row++) {
      for (let col = 0; col < 4; col++) {
        const bx = gx + col * (box + Math.round(width * 0.12));
        const by = gy + row * (box + Math.round(height * 0.035));
        g.strokeStyle = 'rgba(34, 37, 42, .55)';
        g.lineWidth = 2;
        g.strokeRect(bx, by, box, box);
      }
    }

    // page edge, faint
    g.strokeStyle = 'rgba(120, 112, 96, .35)';
    g.lineWidth = 3;
    g.strokeRect(1.5, 1.5, width - 3, height - 3);

    return c;
  }

  function invert3x3(m) {
    const [a, b, c, d, e, f, g, h, i] = m;
    const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
    const det = a * A + b * B + c * C;
    if (!det) throw new Error('singular homography');
    const id = 1 / det;
    return [
      A * id, -(b * i - c * h) * id, (b * f - c * e) * id,
      B * id, (a * i - c * g) * id, -(a * f - c * d) * id,
      C * id, -(a * h - b * g) * id, (a * e - b * d) * id,
    ];
  }

  // unit square -> quad, then inverted so we can sample per destination pixel
  function quadToUnit(quad) {
    const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = quad;
    const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2;
    const sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
    let g = 0, h = 0;
    if (sx !== 0 || sy !== 0) {
      const det = dx1 * dy2 - dx2 * dy1;
      g = (sx * dy2 - dx2 * sy) / det;
      h = (dx1 * sy - sx * dy1) / det;
    }
    const H = [
      x1 - x0 + g * x1, x3 - x0 + h * x3, x0,
      y1 - y0 + g * y1, y3 - y0 + h * y3, y0,
      g, h, 1,
    ];
    return invert3x3(H);
  }

  function warpPageOnto(page, out, quad) {
    const inv = quadToUnit(quad);
    const pw = page.width, ph = page.height;
    const pctx = page.getContext('2d');
    const pdata = pctx.getImageData(0, 0, pw, ph).data;
    const ctx = out.getContext('2d');
    const w = out.width, h = out.height;
    const outData = ctx.createImageData(w, h);
    const o = outData.data;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const den = inv[6] * x + inv[7] * y + inv[8];
        const u = (inv[0] * x + inv[1] * y + inv[2]) / den;
        const v = (inv[3] * x + inv[4] * y + inv[5]) / den;
        if (u < 0 || u > 1 || v < 0 || v > 1) continue;
        const sx = Math.min(pw - 1, Math.max(0, Math.round(u * (pw - 1))));
        const sy = Math.min(ph - 1, Math.max(0, Math.round(v * (ph - 1))));
        const si = (sy * pw + sx) * 4;
        const di = (y * w + x) * 4;
        o[di] = pdata[si];
        o[di + 1] = pdata[si + 1];
        o[di + 2] = pdata[si + 2];
        o[di + 3] = 255;
      }
    }
    ctx.putImageData(outData, 0, 0);
  }

  function makeSamplePage() {
    const W = 1400, H = 1050;
    const page = makePage(880, 640);

    const out = document.createElement('canvas');
    out.width = W; out.height = H;
    const g = out.getContext('2d');
    const rand = mulberry32(42);

    // desk: dark wood, low-frequency bands plus grain
    const grad = g.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, '#3b2a1d');
    grad.addColorStop(0.55, '#2c1f15');
    grad.addColorStop(1, '#1d150e');
    g.fillStyle = grad;
    g.fillRect(0, 0, W, H);

    for (let i = 0; i < 90; i++) {
      const yy = rand() * H;
      g.strokeStyle = `rgba(255, 236, 200, ${0.012 + rand() * 0.03})`;
      g.lineWidth = 1 + rand() * 5;
      g.beginPath();
      g.moveTo(-20, yy);
      g.bezierCurveTo(W * 0.3, yy + (rand() - 0.5) * 40, W * 0.7, yy + (rand() - 0.5) * 40, W + 20, yy + (rand() - 0.5) * 26);
      g.stroke();
    }

    // soft vignette
    const vig = g.createRadialGradient(W / 2, H / 2, H * 0.2, W / 2, H / 2, H * 0.95);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(0,0,0,.55)');
    g.fillStyle = vig;
    g.fillRect(0, 0, W, H);

    // page quad: a rotated rectangle with a little perspective on two corners
    const cx = W / 2 + 14, cy = H / 2 + 6;
    const ang = -6.2 * Math.PI / 180;
    const hw = 455, hh = 330;
    const cos = Math.cos(ang), sin = Math.sin(ang);
    const local = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
    const quad = local.map(([lx, ly], i) => {
      const x = cx + lx * cos - ly * sin;
      const y = cy + lx * sin + ly * cos;
      if (i === 1) return [x + 14, y - 9];
      if (i === 3) return [x - 11, y + 14];
      return [x, y];
    });

    // shadow cast by the page
    g.save();
    g.filter = 'blur(26px)';
    g.fillStyle = 'rgba(0, 0, 0, .62)';
    g.beginPath();
    quad.forEach(([x, y], i) => (i ? g.lineTo(x + 14, y + 22) : g.moveTo(x + 14, y + 22)));
    g.closePath();
    g.fill();
    g.restore();

    // the page itself, perspective-warped
    const pageLayer = document.createElement('canvas');
    pageLayer.width = W; pageLayer.height = H;
    warpPageOnto(page, pageLayer, quad);
    g.drawImage(pageLayer, 0, 0);

    return { canvas: out, corners: quad.map(([x, y]) => ({ x, y })) };
  }

  window.makeSamplePage = makeSamplePage;
})();
