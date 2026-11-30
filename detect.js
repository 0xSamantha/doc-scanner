/* Paperboy geometry and filters — everything OpenCV.
 *
 * detectDocument() finds the page quadrilateral; warpDocument() un-warps it and
 * applies one of three finishing filters. Corners are always in source-image
 * pixels, ordered [top-left, top-right, bottom-right, bottom-left].
 */
(function () {
  'use strict';

  const MAX_SOURCE = 3000;   // cap the long edge we hold in memory
  const MAX_OUTPUT = 2400;   // cap the exported scan
  const MAX_DETECT_SIDE = 1000;

  const cv = () => window.cv;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  function polygonArea(pts) {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      a += p.x * q.y - q.x * p.y;
    }
    return Math.abs(a) / 2;
  }

  /** Sum/diff ordering works for any convex, roughly rectangular quad. */
  function orderCorners(points) {
    const pts = points.map((p) => ({ x: p.x, y: p.y }));
    const bySum = [...pts].sort((a, b) => (a.x + a.y) - (b.x + b.y));
    const tl = bySum[0], br = bySum[3];
    const rest = [bySum[1], bySum[2]];
    const tr = rest[0].y - rest[0].x < rest[1].y - rest[1].x ? rest[0] : rest[1];
    const bl = tr === rest[0] ? rest[1] : rest[0];
    return [tl, tr, br, bl];
  }

  /** 1.0 when every corner is a right angle, 0 when the quad is a diamond. */
  function angleScore(pts) {
    let total = 0;
    for (let i = 0; i < 4; i++) {
      const prev = pts[(i + 3) % 4], cur = pts[i], next = pts[(i + 1) % 4];
      const ax = prev.x - cur.x, ay = prev.y - cur.y;
      const bx = next.x - cur.x, by = next.y - cur.y;
      const na = Math.hypot(ax, ay), nb = Math.hypot(bx, by);
      if (!na || !nb) return 0;
      total += Math.abs((ax * bx + ay * by) / (na * nb));
    }
    return 1 - total / 4;
  }

  function isConvex(pts) {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = pts[i], b = pts[(i + 1) % 4], c = pts[(i + 2) % 4];
      const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      if (Math.abs(cross) < 1e-6) return false;
      if (sign === 0) sign = Math.sign(cross);
      else if (Math.sign(cross) !== sign) return false;
    }
    return true;
  }

  function insetCorners(width, height, margin = 0.045) {
    const mx = width * margin, my = height * margin;
    return [
      { x: mx, y: my },
      { x: width - mx, y: my },
      { x: width - mx, y: height - my },
      { x: mx, y: height - my },
    ];
  }

  /** Shrink/expand about the centroid, but only while every corner stays inside. */
  function expandQuad(pts, ratio, width, height) {
    const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) / 4;
    const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) / 4;
    const out = pts.map((p) => ({
      x: clamp(cx + (p.x - cx) * ratio, 0, width - 1),
      y: clamp(cy + (p.y - cy) * ratio, 0, height - 1),
    }));
    return out;
  }

  /** Downscale huge photos once, at the door, so every later step is predictable. */
  function normalizeSource(image) {
    const w = image.width || image.videoWidth;
    const h = image.height || image.videoHeight;
    const scale = Math.min(1, MAX_SOURCE / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  function release(mats) {
    for (const m of mats) {
      try { if (m && m.delete) m.delete(); } catch (e) { /* already gone */ }
    }
  }

  /**
   * Find the largest plausible page quadrilateral.
   * Returns { corners, found, score } with corners in source pixels; when
   * nothing convincing is found, returns an inset rectangle so the user can
   * drag it rather than facing an empty stage.
   */
  function detectDocument(source, options = {}) {
    const lib = cv();
    if (!lib || !lib.Mat) throw new Error('OpenCV is not ready yet.');

    const width = source.width, height = source.height;
    const fallback = insetCorners(width, height);
    const scale = Math.min(1, MAX_DETECT_SIDE / Math.max(width, height));
    const dw = Math.max(2, Math.round(width * scale));
    const dh = Math.max(2, Math.round(height * scale));

    const small = document.createElement('canvas');
    small.width = dw; small.height = dh;
    small.getContext('2d').drawImage(source, 0, 0, dw, dh);

    let src, gray, blurred, edges, kernel, contours, hierarchy;
    try {
      src = lib.imread(small);
      gray = new lib.Mat();
      lib.cvtColor(src, gray, lib.COLOR_RGBA2GRAY);

      blurred = new lib.Mat();
      lib.GaussianBlur(gray, blurred, new lib.Size(5, 5), 0, 0, lib.BORDER_DEFAULT);

      edges = new lib.Mat();
      lib.Canny(blurred, edges, 50, 150, 3, false);

      kernel = lib.getStructuringElement(lib.MORPH_RECT, new lib.Size(3, 3));
      lib.dilate(edges, edges, kernel);

      contours = new lib.MatVector();
      hierarchy = new lib.Mat();
      lib.findContours(edges, contours, hierarchy, lib.RETR_LIST, lib.CHAIN_APPROX_SIMPLE);

      const minArea = dw * dh * (options.minArea ?? 0.05);
      let best = null;

      const count = contours.size();
      for (let i = 0; i < count; i++) {
        const contour = contours.get(i);
        let approx = null;
        try {
          const area = lib.contourArea(contour, false);
          if (area < minArea) continue;

          const peri = lib.arcLength(contour, true);
          approx = new lib.Mat();
          lib.approxPolyDP(contour, approx, 0.02 * peri, true);
          if (approx.rows !== 4) continue;

          const raw = approx.data32S;
          const pts = [
            { x: raw[0], y: raw[1] },
            { x: raw[2], y: raw[3] },
            { x: raw[4], y: raw[5] },
            { x: raw[6], y: raw[7] },
          ];

          if (!isConvex(pts)) continue;

          const ordered = orderCorners(pts);
          const sideMin = Math.min(
            dist(ordered[0], ordered[1]), dist(ordered[1], ordered[2]),
            dist(ordered[2], ordered[3]), dist(ordered[3], ordered[0])
          );
          if (sideMin < Math.min(dw, dh) * 0.08) continue;

          const quadArea = polygonArea(ordered);
          const areaRatio = quadArea / (dw * dh);
          const score = areaRatio * 0.62 + angleScore(ordered) * 0.38;

          if (areaRatio > 0.96) continue; // the whole frame is not a page
          if (score > (best ? best.score : 0.45)) {
            best = { points: ordered, score, areaRatio };
          }
        } finally {
          release([approx, contour]);
        }
      }

      if (!best) {
        return { corners: fallback, found: false, score: 0 };
      }

      const inv = 1 / scale;
      const scaled = best.points.map((p) => ({
        x: clamp(p.x * inv, 0, width - 1),
        y: clamp(p.y * inv, 0, height - 1),
      }));
      // Nudge outward just enough to stop the page's own edge line clipping text
      const grown = expandQuad(scaled, 1.006, width, height);
      const grew = grown.every((p, i) => dist(p, scaled[i]) < 6);
      return {
        corners: grew ? grown : scaled,
        found: true,
        score: best.score,
      };
    } finally {
      release([src, gray, blurred, edges, kernel, contours, hierarchy]);
    }
  }

  function applyFilter(warped, filter, opts) {
    const lib = cv();
    const out = new lib.Mat();
    const keep = [];
    try {
      if (filter === 'bw') {
        const gray = new lib.Mat(); keep.push(gray);
        lib.cvtColor(warped, gray, lib.COLOR_RGBA2GRAY);

        const blur = new lib.Mat(); keep.push(blur);
        lib.GaussianBlur(gray, blur, new lib.Size(3, 3), 0, 0, lib.BORDER_DEFAULT);

        let block = opts.blockSize || 31;
        if (block % 2 === 0) block += 1;
        block = clamp(block, 11, Math.min(61, (Math.min(warped.cols, warped.rows) % 2 === 0
          ? Math.min(warped.cols, warped.rows) - 1
          : Math.min(warped.cols, warped.rows))));

        const bw = new lib.Mat(); keep.push(bw);
        lib.adaptiveThreshold(blur, bw, 255, lib.ADAPTIVE_THRESH_GAUSSIAN_C,
          lib.THRESH_BINARY, block, 12);

        const clean = new lib.Mat(); keep.push(clean);
        lib.medianBlur(bw, clean, 3);

        lib.cvtColor(clean, out, lib.COLOR_GRAY2RGBA);
        return out;
      }

      if (filter === 'gray') {
        const gray = new lib.Mat(); keep.push(gray);
        lib.cvtColor(warped, gray, lib.COLOR_RGBA2GRAY);

        const clahe = new lib.CLAHE(2.0, new lib.Size(8, 8));
        const lifted = new lib.Mat(); keep.push(lifted);
        clahe.apply(gray, lifted);
        release([clahe]);

        lib.cvtColor(lifted, out, lib.COLOR_GRAY2RGBA);
        return out;
      }

      // colour: CLAHE on Lab's L channel, leave the chroma alone
      const rgb = new lib.Mat(); keep.push(rgb);
      lib.cvtColor(warped, rgb, lib.COLOR_RGBA2RGB);

      const lab = new lib.Mat(); keep.push(lab);
      lib.cvtColor(rgb, lab, lib.COLOR_RGB2Lab);

      const planes = new lib.MatVector(); keep.push(planes);
      lib.split(lab, planes);

      const l = planes.get(0); keep.push(l);
      const clahe = new lib.CLAHE(2.2, new lib.Size(8, 8));
      const lifted = new lib.Mat(); keep.push(lifted);
      clahe.apply(l, lifted);
      release([clahe]);
      planes.set(0, lifted);

      lib.merge(planes, lab);

      const rgb2 = new lib.Mat(); keep.push(rgb2);
      lib.cvtColor(lab, rgb2, lib.COLOR_Lab2RGB);
      lib.cvtColor(rgb2, out, lib.COLOR_RGB2RGBA);
      return out;
    } finally {
      release(keep);
    }
  }

  /**
   * Rectify the page and clean it up. Returns a canvas sized to the page's
   * real proportions (capped at MAX_OUTPUT on the long edge).
   */
  function warpDocument(source, corners, filter = 'color', opts = {}) {
    const lib = cv();
    if (!lib || !lib.Mat) throw new Error('OpenCV is not ready yet.');
    if (!corners || corners.length !== 4) throw new Error('Four corners are needed.');

    const [tl, tr, br, bl] = orderCorners(corners);
    const widthTop = dist(tl, tr), widthBottom = dist(bl, br);
    const heightLeft = dist(tl, bl), heightRight = dist(tr, br);

    let w = Math.round(Math.max(widthTop, widthBottom));
    let h = Math.round(Math.max(heightLeft, heightRight));
    w = Math.max(24, w);
    h = Math.max(24, h);

    const cap = opts.maxOutput || MAX_OUTPUT;
    if (Math.max(w, h) > cap) {
      const s = cap / Math.max(w, h);
      w = Math.max(24, Math.round(w * s));
      h = Math.max(24, Math.round(h * s));
    }

    let src, srcQuad, dstQuad, matrix, warped, result;
    const keep = [];
    try {
      src = lib.imread(source);

      srcQuad = lib.matFromArray(4, 1, lib.CV_32FC2, [
        tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y,
      ]);
      dstQuad = lib.matFromArray(4, 1, lib.CV_32FC2, [
        0, 0, w, 0, w, h, 0, h,
      ]);

      matrix = lib.getPerspectiveTransform(srcQuad, dstQuad);

      warped = new lib.Mat();
      lib.warpPerspective(src, warped, matrix, new lib.Size(w, h),
        lib.INTER_CUBIC, lib.BORDER_REPLICATE, new lib.Scalar(255, 255, 255, 255));

      const processed = applyFilter(warped, filter, opts);
      keep.push(processed);

      result = document.createElement('canvas');
      lib.imshow(result, processed);
      return result;
    } finally {
      release([...keep, src, srcQuad, dstQuad, matrix, warped]);
    }
  }

  window.DocScan = {
    MAX_SOURCE,
    MAX_OUTPUT,
    orderCorners,
    insetCorners,
    polygonArea,
    angleScore,
    detectDocument,
    warpDocument,
    normalizeSource,
  };
})();
