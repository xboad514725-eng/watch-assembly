/* BOADX T1 — scroll-scrubbed frame sequence on canvas.
   The film is pre-cut into webp frames, packed into chunk files, and decoded
   on demand; scroll position picks the frame, eased so it never jumps. */
(function () {
  'use strict';

  var stage = document.getElementById('stage');
  var track = document.getElementById('track');
  var canvas = document.getElementById('film');
  var ctx = canvas.getContext('2d', { alpha: false });
  var meter = document.getElementById('meterFill');
  var hint = document.getElementById('hint');
  var beats = [].slice.call(document.querySelectorAll('.copy-text'));
  var steps = [].slice.call(document.querySelectorAll('.step'));
  var copyLabel = document.getElementById('copyLabel');

  var LABELS = ['01 / Whole', '02 / Apart', '03 / Together'];
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var isPhone = window.matchMedia('(max-width: 720px) and (orientation: portrait)').matches;

  var COUNT = 504;
  var tiers = [];
  var totalBytes = 0, loadedBytes = 0, totalChunks = 0, loadedChunks = 0;

  var posterImg = new Image();
  var posterReady = false;

  var lastImg = null, lastIndex = -1, dirty = true;
  var cur = 0, lastT = 0, lastPrio = -999;
  var frameW = 340;      /* native width of the sharpest tier in use */

  /* measured, for verification */
  var stats = { draws: 0, decodes: 0, log: [], firstFrameAt: 0 };
  window.__filmStats = stats;

  /* ---------------- canvas ---------------- */
  function resize() {
    var w = stage.clientWidth || window.innerWidth;
    var h = stage.clientHeight || window.innerHeight;
    /* backing store is capped at ~1.6x the frame's own width: past that we
       are only scaling up pixels that are not there, and it costs fill rate */
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var cap = (frameW * 1.6) / Math.max(1, w);
    if (dpr > cap) dpr = Math.max(1, cap);
    var cw = Math.max(1, Math.round(w * dpr));
    var ch = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
      dirty = true;
      if (lastImg) drawCover(lastImg);
    }
  }

  function drawCover(img) {
    var cw = canvas.width, ch = canvas.height;
    var iw = img.width || img.naturalWidth || 1;
    var ih = img.height || img.naturalHeight || 1;
    var s = Math.max(cw / iw, ch / ih);
    var dw = iw * s, dh = ih * s;
    try {
      ctx.drawImage(img, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
    } catch (e) { /* bitmap closed mid-draw */ }
  }

  /* ---------------- frame store ---------------- */
  function buildTier(spec) {
    var t = {
      w: spec.w, h: spec.h, step: spec.step || 1,
      chunks: spec.chunks, bufs: new Array(spec.chunks.length),
      ready: new Array(spec.chunks.length), loading: new Array(spec.chunks.length),
      frames: [], count: 0, bytes: 0
    };
    spec.chunks.forEach(function (c, ci) {
      var off = 0;
      c.b.forEach(function (len) { t.frames.push({ c: ci, o: off, l: len }); off += len; });
      c.b.forEach(function (len) { t.bytes += len; });
    });
    t.count = t.frames.length;
    return t;
  }

  /* chunk fetching, priority ordered */
  var MAXF = isPhone ? 4 : 6;
  var pending = {}, inflight = 0;

  function request(ti, ci, prio) {
    var t = tiers[ti];
    if (!t || t.ready[ci] || t.loading[ci]) return;
    var k = ti + ':' + ci;
    var prev = pending[k];
    if (prev && prev.p <= prio) return;
    pending[k] = { ti: ti, ci: ci, p: prio };
    pump();
  }

  function pump() {
    var keys = Object.keys(pending);
    if (!keys.length || inflight >= MAXF) return;
    keys.sort(function (a, b) { return pending[a].p - pending[b].p; });
    while (keys.length && inflight < MAXF) {
      var k = keys.shift();
      var job = pending[k];
      if (!job) continue;
      delete pending[k];
      startChunk(job.ti, job.ci);
    }
  }

  function startChunk(ti, ci) {
    var t = tiers[ti];
    if (!t || t.ready[ci] || t.loading[ci]) return;
    t.loading[ci] = true;
    inflight++;
    fetch(t.chunks[ci].f, { cache: 'force-cache' })
      .then(function (r) {
        if (!r.ok) throw new Error('chunk ' + ci);
        return r.arrayBuffer();
      })
      .then(function (buf) {
        t.bufs[ci] = buf;
        t.ready[ci] = true;
        t.loading[ci] = false;
        loadedChunks++;
        loadedBytes += t.chunks[ci].b.reduce(function (a, b) { return a + b; }, 0);
        updateLoad();
        prioritise(lastIndex < 0 ? 0 : lastIndex);
        warm(lastIndex < 0 ? 0 : lastIndex);
      })
      .catch(function () { t.loading[ci] = false; })
      .then(function () { inflight--; pump(); });
  }

  /* ---------------- decode ---------------- */
  var cache = new Map();          /* 'ti:i' -> ImageBitmap */
  var want = {}, dqBusy = 0;
  var MAXCACHE = isPhone ? 36 : 22;
  var DQMAX = 3;

  function ckey(ti, i) { return ti + ':' + i; }

  function decode(ti, i, prio) {
    var t = tiers[ti];
    if (!t || i < 0 || i >= t.count) return;
    var k = ckey(ti, i);
    if (cache.has(k)) return;
    var f = t.frames[i];
    if (!f || !t.ready[f.c]) return;
    var w = want[k];
    if (!w || prio < w.p) want[k] = { ti: ti, i: i, p: prio };
    pumpDecode();
  }

  function pumpDecode() {
    if (dqBusy >= DQMAX) return;
    var keys = Object.keys(want);
    if (!keys.length) return;
    keys.sort(function (a, b) { return want[a].p - want[b].p; });
    while (keys.length && dqBusy < DQMAX) {
      var k = keys.shift();
      var job = want[k];
      if (!job) continue;
      delete want[k];
      var t = tiers[job.ti];
      var f = t && t.frames[job.i];
      if (!f || !t.ready[f.c]) continue;
      dqBusy++;
      (function (key, tier, frame, idx) {
        var blob = new Blob([new Uint8Array(tier.bufs[frame.c], frame.o, frame.l)], { type: 'image/webp' });
        createImageBitmap(blob).then(function (bmp) {
          cache.set(key, bmp);
          stats.decodes++;
          trimCache(key);
          if (idx === lastIndex) dirty = true;
          dqBusy--;
          pumpDecode();
        }).catch(function () { dqBusy--; pumpDecode(); });
      })(k, t, f, job.i);
    }
  }

  function trimCache(keepKey) {
    if (cache.size <= MAXCACHE) return;
    var it = cache.keys();
    while (cache.size > MAXCACHE) {
      var k = it.next().value;
      if (k === undefined) break;
      if (k === keepKey) { continue; }
      var b = cache.get(k);
      cache.delete(k);
      if (b && b !== lastImg && b.close) { try { b.close(); } catch (e) {} }
    }
  }

  function cached(ti, i) {
    var k = ckey(ti, i);
    if (!cache.has(k)) return null;
    var b = cache.get(k);
    cache.delete(k); cache.set(k, b);   /* refresh LRU order */
    return b;
  }

  /* ---------------- priority ---------------- */
  function chunkForFrame(t, i) {
    var idx = Math.min(t.count - 1, Math.max(0, Math.floor(i / t.step)));
    return t.frames[idx] ? t.frames[idx].c : 0;
  }

  function allReady(t) {
    for (var ci = 0; ci < t.chunks.length; ci++) if (!t.ready[ci]) return false;
    return true;
  }

  function prioritise(i) {
    var last = tiers.length - 1;
    /* the small tier goes first: it covers the whole film in a fraction of
       the bytes, so a slow connection can still scrub while the rest lands */
    if (last > 0 && !allReady(tiers[last])) {
      var lowT = tiers[last];
      for (var lc = 0; lc < lowT.chunks.length; lc++) request(last, lc, lc);
      return;
    }
    for (var ti = 0; ti < tiers.length; ti++) {
      var t = tiers[ti];
      var here = chunkForFrame(t, i);
      for (var ci = 0; ci < t.chunks.length; ci++) {
        request(ti, ci, Math.abs(ci - here));
      }
    }
  }

  function warm(i) {
    if (!tiers.length) return;
    for (var j = 0; j < 7; j++) {
      decode(0, i + j, j);
      if (j < 3 && i - j > 0) decode(0, i - j, j + 0.5);
    }
  }

  /* ---------------- UI ---------------- */
  function updateLoad() {
    var done = totalChunks > 0 && loadedChunks >= totalChunks;
    if (done) {
      hint.textContent = 'Scroll to take it apart';
      hint.classList.remove('is-loading');
      stats.loadedAllAt = performance.now();
    } else {
      var pct = totalBytes > 0 ? Math.round(loadedBytes / totalBytes * 100) : 0;
      hint.textContent = 'Loading ' + pct + '%';
      hint.classList.add('is-loading');
    }
  }

  function paintUI(p) {
    meter.style.width = (p * 100) + '%';
    var beat = p < 0.3 ? 0 : p < 0.64 ? 1 : 2;
    for (var i = 0; i < beats.length; i++) beats[i].classList.toggle('is-on', i === beat);
    copyLabel.textContent = LABELS[beat];
    var marks = [0.1, 0.34, 0.56, 0.78];
    for (var s = 0; s < steps.length; s++) steps[s].classList.toggle('is-on', p > marks[s]);
    if (!hint.classList.contains('is-loading')) hint.style.opacity = p > 0.03 ? '0' : '1';
  }

  function progress() {
    var total = track.offsetHeight - window.innerHeight;
    var y = -track.getBoundingClientRect().top;
    return Math.min(1, Math.max(0, total > 0 ? y / total : 0));
  }

  /* ---------------- render ---------------- */
  function render(i) {
    if (i < 0) i = 0;
    var img = null, tiUsed = -1;
    for (var ti = 0; ti < tiers.length; ti++) {
      var t = tiers[ti];
      var idx = t.step === 1 ? i : Math.min(t.count - 1, Math.floor(i / t.step));
      img = cached(ti, idx);
      if (img) { tiUsed = ti; break; }
      decode(ti, idx, -1);
    }
    /* nothing at this exact frame yet: use the closest frame that is ready so
       the sequence keeps moving instead of freezing on the last image */
    if (!img) {
      for (var tj = 0; tj < tiers.length && !img; tj++) {
        var t2 = tiers[tj];
        var span = (tj === tiers.length - 1 && tiers.length > 1) ? 40 : 8;
        for (var d = 1; d <= span; d++) {
          var a = i - d, b = i + d;
          if (a >= 0) {
            var ai = t2.step === 1 ? a : Math.min(t2.count - 1, Math.floor(a / t2.step));
            img = cached(tj, ai);
            if (img) { tiUsed = tj; break; }
          }
          if (b < COUNT) {
            var bi = t2.step === 1 ? b : Math.min(t2.count - 1, Math.floor(b / t2.step));
            img = cached(tj, bi);
            if (img) { tiUsed = tj; break; }
          }
        }
      }
    }
    if (img) {
      if (img !== lastImg || dirty) {
        drawCover(img);
        lastImg = img;
        dirty = false;
        stats.draws++;
        stats.log.push([Math.round(performance.now()), i, tiUsed]);
        if (stats.log.length > 6000) stats.log.shift();
        if (!stats.firstFrameAt) stats.firstFrameAt = performance.now();
      }
    } else if (posterReady && !lastImg) {
      drawCover(posterImg);
    }
    lastIndex = i;
  }

  function tick(ts) {
    if (!lastT) lastT = ts;
    var dt = Math.min(80, Math.max(1, ts - lastT));
    lastT = ts;

    var target = reduce ? 0.06 : progress();
    var k = 1 - Math.pow(1 - 0.17, dt / 16.667);
    cur += (target - cur) * k;
    if (Math.abs(target - cur) < 0.00012) cur = target;

    paintUI(cur);

    var i = Math.round(cur * (COUNT - 1));
    if (i !== lastIndex || dirty) {
      render(i);
      if (Math.abs(i - lastPrio) > 24) { lastPrio = i; prioritise(i); }
      warm(i);
    }
    requestAnimationFrame(tick);
  }

  /* ---------------- boot ---------------- */
  function boot(man) {
    COUNT = man.count || 504;
    var specs = isPhone ? man.phone : man.desk;
    tiers = specs.map(buildTier);
    tiers.forEach(function (t) {
      totalChunks += t.chunks.length;
      totalBytes += t.bytes;
    });
    if (tiers[0]) { frameW = tiers[0].w; resize(); }
    updateLoad();
    prioritise(0);
    requestAnimationFrame(tick);
  }

  function fail() {
    hint.textContent = 'Scroll to take it apart';
    requestAnimationFrame(function () { paintUI(progress()); });
  }

  posterImg.onload = function () {
    posterReady = true;
    if (!lastImg) { drawCover(posterImg); }
  };
  posterImg.src = 'poster.webp';

  resize();
  window.addEventListener('resize', function () { resize(); }, { passive: true });
  window.addEventListener('orientationchange', function () { setTimeout(resize, 200); }, { passive: true });

  fetch('frames.json')
    .then(function (r) { if (!r.ok) throw new Error('manifest'); return r.json(); })
    .then(boot)
    .catch(fail);
})();
