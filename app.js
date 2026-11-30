/* Paperboy UI: camera / upload, draggable page corners, one-click scan. */
(function () {
  'use strict';

  const $ = (sel) => document.querySelector(sel);

  const els = {
    stage: $('#stage'),
    view: $('#view'),
    empty: $('#empty'),
    working: $('#working'),
    workingText: $('#working-text'),
    cornerHint: $('#corner-hint'),
    foot: $('#foot'),
    statusNote: $('#status-note'),
    toast: $('#toast'),

    upload: $('#upload'),
    file: $('#file'),
    camera: $('#camera'),
    capture: $('#capture'),
    stop: $('#stop'),
    retake: $('#retake'),
    detect: $('#detect'),
    reset: $('#reset'),
    emptyUpload: $('#empty-upload'),
    emptyCamera: $('#empty-camera'),

    scan: $('#scan'),
    filters: Array.from(document.querySelectorAll('input[name="filter"]')),
    blockRow: $('#block-row'),
    block: $('#block'),
    blockValue: $('#block-value'),

    resultBlock: $('#result-block'),
    result: $('#result'),
    dims: $('#dims'),
    download: $('#download'),
  };

  const video = document.createElement('video');
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.setAttribute('aria-hidden', 'true');
  video.style.display = 'none';
  document.body.appendChild(video);

  const state = {
    cvReady: false,
    mode: 'empty',        // empty | live | still
    source: null,         // HTMLCanvasElement at working resolution
    corners: null,        // [{x,y}] in source pixels
    filter: 'color',
    blockSize: 31,
    result: null,
    stream: null,
    raf: 0,
    drag: null,
    busy: false,
  };

  let scanSeq = 0;
  let rescanTimer = 0;
  let toastTimer = 0;

  // ---------------------------------------------------------------- boot

  boot();

  async function boot() {
    setBusy(true, 'Loading OpenCV…');
    updateControls();
    setMode('empty');

    try {
      await waitForOpenCV(120000);
      state.cvReady = true;
      setBusy(false);
      if (params().has('demo')) runDemo();
    } catch (err) {
      console.error(err);
      setBusy(false);
      toast('OpenCV did not load. Check that vendor/opencv.js is next to index.html.', 'error');
    }
    updateControls();
  }

  function params() { return new URLSearchParams(location.search); }

  /**
   * opencv.js registers `Module.then(cb)` and only calls cb after the wasm
   * runtime has run. `cv.Mat` exists before that, so polling for it is not
   * enough — calling into the module early aborts the tab.
   */
  function waitForOpenCV(timeout) {
    return new Promise((resolve, reject) => {
      const started = performance.now();
      let settled = false;

      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearInterval(timer);
        if (err) reject(err);
        else resolve(true);
      };

      const timer = setInterval(() => {
        if (!settled && performance.now() - started > timeout) {
          finish(new Error('Timed out waiting for OpenCV'));
        }
      }, 200);

      const cv = window.cv;
      if (!cv) {
        finish(new Error('opencv.js did not load'));
        return;
      }

      if (typeof cv.then === 'function') {
        try {
          cv.then((mod) => {
            if (mod) window.cv = mod;
            finish();
          });
        } catch (err) {
          finish(err);
        }
        return;
      }

      // fallback for builds that only expose ready state on the module
      (function poll() {
        if (settled) return;
        if (window.cv && window.cv.Mat) return finish();
        setTimeout(poll, 60);
      })();
    });
  }

  // ---------------------------------------------------------------- render

  function stageSize() {
    const r = els.stage.getBoundingClientRect();
    return { w: r.width, h: r.height };
  }

  function computeFit() {
    const { w, h } = stageSize();
    const pad = w < 560 ? 12 : 22;
    const iw = state.source.width, ih = state.source.height;
    const s = Math.min((w - pad * 2) / iw, (h - pad * 2) / ih);
    const fw = Math.max(1, iw * s), fh = Math.max(1, ih * s);
    return { x: (w - fw) / 2, y: (h - fh) / 2, w: fw, h: fh, s };
  }

  function render() {
    const { w, h } = stageSize();
    if (!w || !h) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cw = Math.round(w * dpr), ch = Math.round(h * dpr);
    if (els.view.width !== cw || els.view.height !== ch) {
      els.view.width = cw;
      els.view.height = ch;
    }

    const ctx = els.view.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (state.mode === 'live' && video.videoWidth) {
      const vw = video.videoWidth, vh = video.videoHeight;
      const s = Math.max(w / vw, h / vh);
      const dw = vw * s, dh = vh * s;
      ctx.drawImage(video, (w - dw) / 2, (h - dh) / 2, dw, dh);
      return;
    }

    if (!state.source) return;

    const fit = computeFit();
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, .55)';
    ctx.shadowBlur = 30;
    ctx.shadowOffsetY = 12;
    ctx.drawImage(state.source, fit.x, fit.y, fit.w, fit.h);
    ctx.restore();

    if (state.corners) drawQuad(ctx, fit);
  }

  function drawQuad(ctx, fit) {
    const pts = state.corners.map((p) => ({
      x: fit.x + p.x * fit.s,
      y: fit.y + p.y * fit.s,
    }));

    ctx.save();
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.fillStyle = 'rgba(94, 234, 212, .10)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#5eead4';
    ctx.stroke();

    // edge midpoints: quiet marks that make the quad readable on busy photos
    for (let i = 0; i < 4; i++) {
      const a = pts[i], b = pts[(i + 1) % 4];
      ctx.beginPath();
      ctx.arc((a.x + b.x) / 2, (a.y + b.y) / 2, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(94, 234, 212, .75)';
      ctx.fill();
    }

    for (const p of pts) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 8.5, 0, Math.PI * 2);
      ctx.fillStyle = '#f8faf9';
      ctx.shadowColor = 'rgba(0, 0, 0, .45)';
      ctx.shadowBlur = 8;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#0f766e';
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------- corners

  function pointerPoint(ev) {
    const r = els.view.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }

  function nearestCorner(p, fit) {
    let best = -1, bestDist = 26;
    state.corners.forEach((c, i) => {
      const d = Math.hypot(fit.x + c.x * fit.s - p.x, fit.y + c.y * fit.s - p.y);
      if (d < bestDist) { bestDist = d; best = i; }
    });
    return best;
  }

  els.view.addEventListener('pointerdown', (ev) => {
    if (state.mode !== 'still' || !state.corners || state.busy) return;
    const fit = computeFit();
    const hit = nearestCorner(pointerPoint(ev), fit);
    if (hit < 0) return;
    state.drag = { index: hit, id: ev.pointerId };
    els.view.setPointerCapture(ev.pointerId);
    els.view.style.cursor = 'grabbing';
    els.cornerHint.hidden = true;
    ev.preventDefault();
  });

  els.view.addEventListener('pointermove', (ev) => {
    if (!state.corners) return;
    const fit = computeFit();
    const p = pointerPoint(ev);

    if (!state.drag) {
      els.view.style.cursor = state.mode === 'still' && nearestCorner(p, fit) >= 0 ? 'grab' : 'default';
      return;
    }
    if (ev.pointerId !== state.drag.id) return;

    const sx = (p.x - fit.x) / fit.s;
    const sy = (p.y - fit.y) / fit.s;
    state.corners[state.drag.index] = {
      x: Math.min(state.source.width - 1, Math.max(0, sx)),
      y: Math.min(state.source.height - 1, Math.max(0, sy)),
    };
    invalidateResult();
    render();
    ev.preventDefault();
  });

  function endDrag(ev) {
    if (!state.drag) return;
    if (ev && ev.pointerId !== state.drag.id) return;
    state.drag = null;
    els.view.style.cursor = 'default';
  }

  els.view.addEventListener('pointerup', endDrag);
  els.view.addEventListener('pointercancel', endDrag);
  els.view.addEventListener('lostpointercapture', endDrag);

  // ---------------------------------------------------------------- modes

  function setMode(mode) {
    state.mode = mode;
    const live = mode === 'live';
    const still = mode === 'still';

    els.empty.hidden = mode !== 'empty';
    els.capture.hidden = !live;
    els.stop.hidden = !live;
    els.retake.hidden = mode === 'empty';
    els.camera.hidden = live;
    els.upload.hidden = live;
    els.cornerHint.hidden = !still || !state.corners || els.cornerHint.dataset.force !== '1';

    updateControls();
    render();
  }

  function updateControls() {
    const still = state.mode === 'still';
    const ready = state.cvReady && !state.busy;
    els.scan.disabled = !(ready && still && !!state.source);
    els.detect.disabled = !(ready && still && !!state.source);
    els.reset.disabled = !(still && !state.busy);
    els.download.disabled = !state.result;
    els.block.disabled = !ready;
  }

  function setBusy(on, text) {
    state.busy = on;
    els.working.hidden = !on;
    if (text) els.workingText.textContent = text;
    updateControls();
  }

  function toast(message, kind = 'info') {
    els.toast.textContent = message;
    els.toast.dataset.kind = kind;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { els.toast.hidden = true; }, 5200);
  }

  function paint() {
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }

  function invalidateResult() {
    if (!state.result) return;
    state.result = null;
    els.resultBlock.hidden = true;
    updateControls();
  }

  // ---------------------------------------------------------------- camera

  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('A camera needs https:// or localhost. Upload a photo instead.', 'error');
      return;
    }
    stopCamera();
    try {
      state.stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
      });
    } catch (err) {
      console.error(err);
      const denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
      toast(denied
        ? 'Camera permission was blocked. Allow it in the address bar, or upload a photo.'
        : 'No camera answered. You can upload a photo instead.', 'error');
      return;
    }

    video.srcObject = state.stream;
    try { await video.play(); } catch (err) { /* Safari sometimes rejects until visible */ }

    state.source = null;
    state.corners = null;
    invalidateResult();
    setMode('live');
    startLiveLoop();
  }

  function stopCamera() {
    cancelAnimationFrame(state.raf);
    if (state.stream) {
      for (const track of state.stream.getTracks()) track.stop();
      state.stream = null;
    }
    video.srcObject = null;
  }

  function startLiveLoop() {
    cancelAnimationFrame(state.raf);
    const tick = () => {
      if (state.mode !== 'live') return;
      render();
      state.raf = requestAnimationFrame(tick);
    };
    tick();
  }

  function captureFrame() {
    if (!video.videoWidth) {
      toast('The camera is still warming up — try again in a second.');
      return;
    }
    const frame = DocScan.normalizeSource(video);
    stopCamera();
    setStill(frame, { detect: true });
  }

  // ---------------------------------------------------------------- stills

  function setStill(source, opts = {}) {
    stopCamera();
    state.source = source;
    state.corners = opts.corners || DocScan.insetCorners(source.width, source.height);
    state.result = null;
    els.resultBlock.hidden = true;
    els.cornerHint.dataset.force = opts.detect ? '0' : '1';
    setMode('still');
    render();
    if (opts.detect) autoDetect({ quiet: true });
  }

  async function autoDetect(opts = {}) {
    if (!state.source) return;
    if (!state.cvReady) { toast('OpenCV is still loading — one moment.'); return; }

    setBusy(true, 'Finding the page…');
    await paint();
    try {
      const res = DocScan.detectDocument(state.source);
      state.corners = res.corners;
      state.result = null;
      els.resultBlock.hidden = true;
      els.cornerHint.dataset.force = res.found ? '0' : '1';
      els.cornerHint.hidden = res.found;
      if (!opts.quiet) {
        toast(res.found
          ? 'Page found. Drag a corner if it is off.'
          : 'No clear page edge — drag the four corners onto the page.');
      } else if (!res.found) {
        toast('No clear page edge — drag the four corners onto the page.');
      }
      render();
    } catch (err) {
      console.error(err);
      toast('Could not read that image: ' + err.message, 'error');
    } finally {
      setBusy(false);
      updateControls();
    }
  }

  // ---------------------------------------------------------------- scanning

  async function scan(opts = {}) {
    if (!state.source || !state.corners) {
      toast('Choose a photo, or use the camera, first.');
      return;
    }
    if (!state.cvReady) { toast('OpenCV is still loading — one moment.'); return; }

    const seq = ++scanSeq;
    setBusy(true, state.filter === 'bw' ? 'Cleaning up the text…' : 'Straightening the page…');
    await paint();

    try {
      const out = DocScan.warpDocument(state.source, state.corners, state.filter, {
        blockSize: state.blockSize,
      });
      if (seq !== scanSeq) return;

      state.result = out;
      els.result.width = out.width;
      els.result.height = out.height;
      els.result.getContext('2d').drawImage(out, 0, 0);
      els.dims.textContent = out.width + ' × ' + out.height + ' px';
      els.resultBlock.hidden = false;
      if (opts.scroll !== false) {
        els.resultBlock.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    } catch (err) {
      console.error(err);
      toast('Could not scan that page: ' + err.message, 'error');
    } finally {
      if (seq === scanSeq) {
        setBusy(false);
        updateControls();
      }
    }
  }

  function scheduleRescan(delay = 180) {
    clearTimeout(rescanTimer);
    if (!state.result) return;
    rescanTimer = setTimeout(() => scan({ scroll: false }), delay);
  }

  function downloadResult() {
    if (!state.result) return;
    const stamp = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const name = 'paperboy-' + stamp.getFullYear() + pad(stamp.getMonth() + 1) + pad(stamp.getDate())
      + '-' + pad(stamp.getHours()) + pad(stamp.getMinutes()) + pad(stamp.getSeconds()) + '.jpg';

    const link = document.createElement('a');
    link.download = name;
    link.href = state.result.toDataURL('image/jpeg', 0.92);
    document.body.appendChild(link);
    link.click();
    link.remove();
    toast('Saved ' + name);
  }

  // ---------------------------------------------------------------- uploads

  async function fileToImage(file) {
    if (window.createImageBitmap) {
      try { return await createImageBitmap(file); } catch (err) { /* fall through */ }
    }
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode failed')); };
      img.src = url;
    });
  }

  async function onFile(file) {
    if (!file) return;
    try {
      const image = await fileToImage(file);
      const canvas = DocScan.normalizeSource(image);
      if (image.close) image.close();
      setStill(canvas, { detect: true });
    } catch (err) {
      console.error(err);
      toast('That image would not open. Try a JPG, PNG or HEIC photo.', 'error');
    }
  }

  // ---------------------------------------------------------------- demo

  async function runDemo() {
    if (typeof makeSamplePage !== 'function') return;
    const sample = makeSamplePage();
    els.statusNote.textContent = 'demo photo';
    els.foot.hidden = false;
    setStill(sample.canvas, { detect: false });
    await autoDetect({ quiet: true });
    await scan({ scroll: false });
  }

  // ---------------------------------------------------------------- events

  els.upload.addEventListener('click', () => els.file.click());
  els.emptyUpload.addEventListener('click', () => els.file.click());

  els.file.addEventListener('change', () => {
    const file = els.file.files && els.file.files[0];
    els.file.value = '';
    onFile(file);
  });

  const startCameraFromButton = () => startCamera();
  els.camera.addEventListener('click', startCameraFromButton);
  els.emptyCamera.addEventListener('click', startCameraFromButton);
  els.capture.addEventListener('click', captureFrame);

  els.stop.addEventListener('click', () => {
    stopCamera();
    state.source = null;
    state.corners = null;
    invalidateResult();
    setMode('empty');
  });

  els.retake.addEventListener('click', () => {
    stopCamera();
    state.source = null;
    state.corners = null;
    invalidateResult();
    setMode('empty');
  });

  els.detect.addEventListener('click', () => autoDetect({ quiet: false }));

  els.reset.addEventListener('click', () => {
    if (!state.source) return;
    state.corners = DocScan.insetCorners(state.source.width, state.source.height);
    invalidateResult();
    els.cornerHint.dataset.force = '1';
    els.cornerHint.hidden = state.mode !== 'still';
    render();
  });

  els.scan.addEventListener('click', () => scan());
  els.download.addEventListener('click', downloadResult);

  els.filters.forEach((input) => {
    input.addEventListener('change', () => {
      if (!input.checked) return;
      state.filter = input.value;
      els.blockRow.hidden = state.filter !== 'bw';
      scheduleRescan(60);
    });
  });

  els.block.addEventListener('input', () => {
    state.blockSize = Number(els.block.value);
    els.blockValue.textContent = String(state.blockSize);
    if (state.filter === 'bw') scheduleRescan(260);
  });

  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && state.mode === 'live') {
      stopCamera();
      setMode('empty');
    }
  });

  if ('ResizeObserver' in window) {
    new ResizeObserver(() => { if (state.mode !== 'live') render(); }).observe(els.stage);
  } else {
    window.addEventListener('resize', () => { if (state.mode !== 'live') render(); });
  }

  // Self-test and demo hooks (used by selftest.js; harmless otherwise)
  window.DocScanApp = {
    state,
    els,
    waitUntilReady: () => new Promise((resolve) => {
      const t = setInterval(() => {
        if (state.cvReady) { clearInterval(t); resolve(); }
      }, 60);
    }),
    setStill,
    autoDetect,
    scan,
    render,
  };
})();
