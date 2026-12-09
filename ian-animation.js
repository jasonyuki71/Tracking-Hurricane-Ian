// ian-animation.js — 1-minute GOES-16 Band 13 animation of Hurricane Ian
// D3 v7 + topojson-client + <canvas>. Video frames are drawn to the canvas so
// zoom/pan (d3.zoom) applies to the satellite image AND the map overlays.
//
// Expects (from the Colab pipeline):
//   assets/ian_ir_1min.mp4
//   assets/ian_frames.json
//
// Events (optional, to link with your cold-cloud chart):
//   emits  document 'ian:frame'        detail {index, time, hoursBeforeLandfall}
//   listens document 'ian:seek-hours'  detail {hours}   -> jump to nearest frame

(async () => {
  const root = document.getElementById('ian-anim');
  if (!root) return;
  const ASSET_DIR = root.dataset.assetDir || 'assets/';
  const $ = (s) => root.querySelector(s);

  const [meta, world, us] = await Promise.all([
    d3.json(ASSET_DIR + 'ian_frames.json'),
    d3.json('https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json'),
    d3.json('https://cdn.jsdelivr.net/npm/us-atlas@3/states-10m.json'),
  ]);

  const { width: W, height: H, fps, bounds: B, frames, track, landfall } = meta;
  const viewWest = +(root.dataset.viewWest ?? B.lonMin);
  const viewSouth = +(root.dataset.viewSouth ?? B.latMin);
  const imageLeft = W * (viewWest - B.lonMin) / (B.lonMax - B.lonMin);
  const viewWidth = W - imageLeft;
  const viewHeight = H * (B.latMax - viewSouth) / (B.latMax - B.latMin);
  const fullRegion = [viewWest, viewSouth, B.lonMax, B.latMax];
  let chartRegion = fullRegion;
  let updateChartRegion = () => { };
  // "Storm core" is not a fixed box: it is a 5° × 5° square that follows Ian's center every minute.
  // It is written data-region="storm" in the page and handled as this marker everywhere a region goes.
  const STORM_CORE = ['storm'];
  const CORE_HALF = 2.5;   // degrees from the center to each side of the box
  const parseRegion = (text) => (text.trim() === 'storm' ? STORM_CORE : text.split(',').map(Number));
  const sameRegion = (a, b) => a === b
    || (a.length === 4 && b.length === 4 && a.every((v, i) => Math.abs(v - b[i]) < 1e-6));
  // Which threshold line the chart emphasizes: a kelvin value, or 'all'.
  let seriesFocus = 'all';
  let applySeriesFocus = () => { };
  function setSeriesFocus(focus) {
    seriesFocus = focus;
    applySeriesFocus(focus);
    document.dispatchEvent(new CustomEvent('ian:focus', { detail: { focus } }));
  }
  // Lets other page parts (the temperature tiles) emphasize one threshold line.
  document.addEventListener('ian:set-focus', (event) => setSeriesFocus(event.detail.focus));
  function setChartRegion(bounds, focus = 'all') {
    chartRegion = bounds;
    updateChartRegion(bounds);
    setSeriesFocus(focus);
    root.querySelectorAll('.ian-region-presets button').forEach((button) => {
      const preset = parseRegion(button.dataset.region);
      button.setAttribute('aria-pressed', String(sameRegion(preset, bounds)));
    });
    draw();
  }
  const N = frames.length;
  const frameMs = frames.map((f) => Date.parse(f.t));
  const markerLeadMs = 60_000;
  const centerMs = frames.map((f, i) => {
    const scan = f.meso_pct > 0 ? f.meso_t : f.conus_t;
    return scan ? Date.parse(scan) : frameMs[i];
  });

  // ---------- Projection: lon/lat -> video pixel (plate carrée grid) ----------
  const projection = d3.geoEquirectangular()
    .scale(W / ((B.lonMax - B.lonMin) * Math.PI / 180))
    .translate([0, 0]);
  const [ox, oy] = projection([B.lonMin, B.latMax]);
  projection.translate([-ox, -oy]).clipExtent([[0, 0], [W, H]]);
  const path = d3.geoPath(projection);

  const coastPath = new Path2D(path(topojson.mesh(world, world.objects.countries)) || '');
  const statePath = new Path2D(path(topojson.mesh(us, us.objects.states, (a, b) => a !== b)) || '');
  const gratPath = new Path2D(path(
    d3.geoGraticule().step([2, 2])
      .extent([[B.lonMin, B.latMin], [B.lonMax, B.latMax]])()) || '');

  const trackPts = track.map((d) => ({ t: Date.parse(d.t), xy: projection([d.lon, d.lat]) }));
  const landfallXY = projection([landfall.lon, landfall.lat]);
  const cityPoints = Array.from(root.querySelectorAll('.ian-region-presets .is-city'), (button) => {
    const bounds = parseRegion(button.dataset.region);
    const [west, south, east, north] = bounds;
    const lon = (west + east) / 2;
    const lat = (south + north) / 2;
    return { name: button.textContent.trim(), bounds, lon, lat, xy: projection([lon, lat]), points: null };
  });
  const bisectT = d3.bisector((d) => d.t).right;
  function stormXY(ms) {
    const i = bisectT(trackPts, ms);
    if (i <= 0) return trackPts[0].xy;
    if (i >= trackPts.length) return trackPts[trackPts.length - 1].xy;
    const a = trackPts[i - 1], b = trackPts[i], u = (ms - a.t) / (b.t - a.t);
    return [a.xy[0] + u * (b.xy[0] - a.xy[0]), a.xy[1] + u * (b.xy[1] - a.xy[1])];
  }
  // Storm center in lon/lat, and the storm-core box around it, for frame i (same time as the map marker).
  const trackLL = track.map((d) => ({ t: Date.parse(d.t), lon: d.lon, lat: d.lat }));
  function stormLonLat(ms) {
    const i = bisectT(trackLL, ms);
    if (i <= 0) return [trackLL[0].lon, trackLL[0].lat];
    if (i >= trackLL.length) return [trackLL[trackLL.length - 1].lon, trackLL[trackLL.length - 1].lat];
    const a = trackLL[i - 1], b = trackLL[i], u = (ms - a.t) / (b.t - a.t);
    return [a.lon + u * (b.lon - a.lon), a.lat + u * (b.lat - a.lat)];
  }
  function coreBoundsAt(i) {
    const [lon, lat] = stormLonLat(centerMs[i] + markerLeadMs);
    return [lon - CORE_HALF, lat - CORE_HALF, lon + CORE_HALF, lat + CORE_HALF];
  }
  // Everywhere the moving box goes during the 24 hours (what the map zooms to for "Storm core")
  const coreExtent = frames.reduce((ext, _, i) => {
    const [w, s, e, n] = coreBoundsAt(i);
    return [Math.min(ext[0], w), Math.min(ext[1], s), Math.max(ext[2], e), Math.max(ext[3], n)];
  }, [Infinity, Infinity, -Infinity, -Infinity]);

  // ---------- DOM ----------
  const stage = $('.ian-stage');
  const canvas = $('.ian-canvas');
  const ctx = canvas.getContext('2d');
  const slider = $('.ian-slider');
  const playBtn = $('.ian-play');
  const speedSel = $('.ian-speed');
  const timeUTC = $('.ian-time-utc');
  const timeLocal = $('.ian-time-local');
  const tminus = $('.ian-tminus');
  const srcBadge = $('.ian-source');
  const readout = $('.ian-readout');
  const cityTooltip = $('.ian-city-tooltip');
  let hoveredCity;
  const loading = $('.ian-loading');
  slider.min = 0; slider.max = N - 1; slider.step = 1; slider.value = 0;

  const video = document.createElement('video');
  video.src = ASSET_DIR + 'ian_ir_1min.mp4';
  video.muted = true; video.playsInline = true; video.preload = 'auto';

  // ---------- Sizing + zoom ----------
  let cssW = 0, cssH = 0, base = 1, dpr = 1;
  let t = d3.zoomIdentity;

  const zoom = d3.zoom()
    .scaleExtent([1, 16])
    .on('zoom', (e) => {
      t = e.transform;
      showCityTooltip();
      draw();
    });
  const canvasSel = d3.select(canvas).call(zoom).on('dblclick.zoom', null);

  const regionButton = $('.ian-select-region');
  const regionStatus = $('.ian-region-status');
  const regionOverlay = d3.select($('.ian-region-overlay'));

  function setRegionMode(active) {
    regionButton.setAttribute('aria-pressed', String(active));
    regionOverlay.attr('hidden', active ? null : '');
    regionStatus.hidden = !active;
    if (active) {
      showCityTooltip();
      canvasSel.interrupt();
      regionStatus.textContent = 'Drag across the map to select an area. Press Escape to cancel.';
    }
  }

  const regionBrush = d3.brush().on('end', (event) => {
    if (!event.sourceEvent || !event.selection) return;
    const [[x0, y0], [x1, y1]] = event.selection;
    if (x1 - x0 < 8 || y1 - y0 < 8) return;
    const [west, north] = t.invert([x0, y0]);
    const [east, south] = t.invert([x1, y1]);
    const toLon = (x) => viewWest + (x / cssW) * (B.lonMax - viewWest);
    const toLat = (y) => B.latMax - (y / cssH) * (B.latMax - viewSouth);
    setChartRegion([
      Math.max(viewWest, toLon(west)), Math.max(viewSouth, toLat(south)),
      Math.min(B.lonMax, toLon(east)), Math.min(B.latMax, toLat(north)),
    ]);
    const [cx, cy] = t.invert([(x0 + x1) / 2, (y0 + y1) / 2]);
    const scale = Math.min(16, t.k * Math.min(cssW / (x1 - x0), cssH / (y1 - y0)));
    const viewport = [[0, 0], [cssW, cssH]];
    const target = d3.zoomIdentity
      .translate(cssW / 2, cssH / 2).scale(scale).translate(-cx, -cy);
    regionOverlay.call(regionBrush.move, null);
    setRegionMode(false);
    canvasSel.call(zoom.transform, zoom.constrain()(target, viewport, viewport));
  });

  function cancelRegion() {
    regionOverlay.call(regionBrush.move, null);
    setRegionMode(false);
  }

  regionButton.addEventListener('click', () => {
    if (regionButton.getAttribute('aria-pressed') === 'true') cancelRegion();
    else if (cssW) setRegionMode(true);
  });

  function resize() {
    showCityTooltip();
    dpr = window.devicePixelRatio || 1;
    cssW = stage.clientWidth;
    cssH = cssW * viewHeight / viewWidth;
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    base = cssW / viewWidth;
    zoom.extent([[0, 0], [cssW, cssH]]).translateExtent([[0, 0], [cssW, cssH]]);
    regionOverlay.call(regionBrush.extent([[0, 0], [cssW, cssH]]));
    draw();
  }
  new ResizeObserver(resize).observe(stage);

  // ---------- Drawing ----------
  let curIndex = 0;

  // Paints the satellite frame and map overlays onto a 2D context.
  // s = CSS pixels per image pixel; (ox, oy) = device-pixel offset of the image origin.
  function paintScene(c, s, ox, oy, d, { measureBox = true, showCities = true, smooth = true } = {}) {
    c.setTransform(d * s, 0, 0, d * s, ox, oy);
    c.imageSmoothingEnabled = smooth;
    if (video.readyState >= 2) c.drawImage(video, 0, 0, W, H);

    const px = 1 / s;                         // 1 CSS pixel in image units
    c.lineJoin = 'round';
    c.lineWidth = 0.6 * px; c.strokeStyle = 'rgba(255,255,255,0.18)'; c.stroke(gratPath);
    c.lineWidth = 0.8 * px; c.strokeStyle = 'rgba(255,255,255,0.45)'; c.stroke(statePath);
    c.lineWidth = 1.2 * px; c.strokeStyle = 'rgba(255,255,255,0.85)'; c.stroke(coastPath);

    // Best-track line
    c.setLineDash([4 * px, 3 * px]);
    c.lineWidth = 1.5 * px; c.strokeStyle = 'rgba(255,255,255,0.9)';
    c.beginPath();
    trackPts.forEach((p, i) => (i ? c.lineTo(...p.xy) : c.moveTo(...p.xy)));
    c.stroke();
    c.setLineDash([]);

    // landfall marker
    c.fillStyle = '#ff3b3b';
    c.beginPath(); c.arc(landfallXY[0], landfallXY[1], 4 * px, 0, 2 * Math.PI); c.fill();

    if (showCities) {
      c.fillStyle = '#8b1a25';
      c.strokeStyle = '#fff';
      c.lineWidth = px;
      for (const { xy: [x, y] } of cityPoints) {
        c.beginPath();
        c.arc(x, y, 3.5 * px, 0, 2 * Math.PI);
        c.fill();
        c.stroke();
      }
    }

    // Outline of the area the chart is measuring (hidden for the full view)
    if (measureBox && !sameRegion(chartRegion, fullRegion)) {
      const [west, south, east, north] = chartRegion === STORM_CORE ? coreBoundsAt(curIndex) : chartRegion;
      const [x0, y0] = projection([west, north]);
      const [x1, y1] = projection([east, south]);
      c.setLineDash([6 * px, 4 * px]);
      c.lineWidth = 4 * px; c.strokeStyle = 'rgba(0,0,0,0.6)';
      c.strokeRect(x0, y0, x1 - x0, y1 - y0);
      c.lineWidth = 2 * px; c.strokeStyle = '#22d3ee';
      c.strokeRect(x0, y0, x1 - x0, y1 - y0);
      c.setLineDash([]);
    }

    const [cx, cy] = stormXY(centerMs[curIndex] + markerLeadMs);
    c.lineWidth = 2 * px; c.strokeStyle = '#fff';
    c.beginPath(); c.arc(cx, cy, 7 * px, 0, 2 * Math.PI); c.stroke();
    c.beginPath();
    c.moveTo(cx - 11 * px, cy); c.lineTo(cx - 4 * px, cy);
    c.moveTo(cx + 4 * px, cy); c.lineTo(cx + 11 * px, cy);
    c.stroke();
  }

  function draw() {
    if (!cssW) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#141418';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const s = base * t.k;
    paintScene(ctx, s, dpr * (t.x - imageLeft * s), dpr * t.y, dpr, { smooth: t.k < 4 });
    drawHero();
  }

  // ---------- Hero: a full-bleed view of the same frame ----------
  const heroCanvas = document.querySelector('.hero-image');
  const heroCtx = heroCanvas && heroCanvas.getContext('2d');
  const heroFocus = projection([-81.5, 27.5]);   // between the storm and the Florida coast
  let heroVisible = true;
  function drawHero() {
    if (!heroCtx || !heroVisible) return;
    const hw = heroCanvas.clientWidth, hh = heroCanvas.clientHeight;
    if (!hw || !hh) return;
    const d = window.devicePixelRatio || 1;
    if (heroCanvas.width !== Math.round(hw * d) || heroCanvas.height !== Math.round(hh * d)) {
      heroCanvas.width = Math.round(hw * d);
      heroCanvas.height = Math.round(hh * d);
    }
    heroCtx.setTransform(1, 0, 0, 1, 0, 0);
    heroCtx.fillStyle = '#1d0c26';
    heroCtx.fillRect(0, 0, heroCanvas.width, heroCanvas.height);
    const s = Math.max(hw / W, hh / H) * 1.25;
    const ox = Math.min(0, Math.max(hw - W * s, hw * 0.64 - heroFocus[0] * s));
    const oy = Math.min(0, Math.max(hh - H * s, hh * 0.45 - heroFocus[1] * s));
    paintScene(heroCtx, s, ox * d, oy * d, d, { measureBox: false, showCities: false });
  }
  if (heroCanvas) {
    new ResizeObserver(drawHero).observe(heroCanvas);
    new IntersectionObserver(([entry]) => {
      heroVisible = entry.isIntersecting;
      drawHero();
    }).observe(heroCanvas);
  }
  const heroTminus = document.querySelector('.hero-tminus');

  // ---------- Time UI ----------
  const fmtUTC = d3.utcFormat('%b %-d, %Y  %H:%M UTC');
  const fmtLocal = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });

  function updateUI(i) {
    if (i === curIndex && slider.valueAsNumber === i && timeUTC.textContent) return;
    curIndex = i;
    const f = frames[i];
    slider.value = i;
    const d = new Date(frameMs[i]);
    timeUTC.textContent = fmtUTC(d);
    timeLocal.textContent = fmtLocal.format(d);
    if (hoveredCity) showCityTooltip(hoveredCity);
    const mins = Math.max(0, Math.round(f.h * 60));
    const clock = `T−${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
    tminus.textContent = f.h >= 0 ? `${clock} to landfall` : 'Landfall';
    if (heroTminus) heroTminus.textContent = clock;
    srcBadge.textContent = f.meso_pct > 0
      ? `1-min mesoscale ${f.src} (${f.meso_pct.toFixed(0)}% of view) · edges: 5-min CONUS`
      : '5-min CONUS only';
    document.dispatchEvent(new CustomEvent('ian:frame', {
      detail: { index: i, time: f.t, hoursBeforeLandfall: f.h },
    }));
  }

  const indexFromVideo = () =>
    Math.max(0, Math.min(N - 1, Math.floor(video.currentTime * fps + 1e-3)));

  // coalesce rapid seeks (slider dragging)
  let pendingSeek = null;
  function seekTo(i) {
    hideNarration();
    i = Math.max(0, Math.min(N - 1, i));
    updateUI(i);
    pendingSeek = i;
    if (!video.seeking) { video.currentTime = (pendingSeek + 0.5) / fps; pendingSeek = null; }
  }
  video.addEventListener('seeked', () => {
    if (pendingSeek !== null) { video.currentTime = (pendingSeek + 0.5) / fps; pendingSeek = null; return; }
    draw();
  });

  // ---------- Playback ----------
  const hasRVFC = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
  let stopAtSteps = true;
  let lastPlayIndex = null;
  function tick() {
    const i = indexFromVideo();
    if (stopAtSteps && lastPlayIndex !== null && !video.paused) {
      const stop = playStops.find((st) => st.frame > lastPlayIndex && st.frame <= i);
      if (stop) {
        lastPlayIndex = null;
        video.pause();
        seekTo(stop.frame);
        showNarration(stop.index);
        return;
      }
    }
    lastPlayIndex = video.paused ? null : i;
    updateUI(i);
    draw();
    if (!video.paused && !video.ended) {
      hasRVFC ? video.requestVideoFrameCallback(tick) : requestAnimationFrame(tick);
    }
  }
  function setPlaying(on) {
    if (on) {
      hideNarration();
      if (curIndex >= N - 1) { video.currentTime = 0.5 / fps; curIndex = 0; }
      lastPlayIndex = curIndex;
      video.playbackRate = +speedSel.value;
      video.play().then(tick).catch(() => { });
    } else {
      video.pause();
    }
  }
  video.addEventListener('play', () => { playBtn.textContent = '❚❚ Pause'; playBtn.setAttribute('aria-pressed', 'true'); });
  video.addEventListener('pause', () => { playBtn.textContent = '▶ Play'; playBtn.setAttribute('aria-pressed', 'false'); });
  video.addEventListener('ended', () => { updateUI(N - 1); draw(); });

  playBtn.addEventListener('click', () => setPlaying(video.paused));
  speedSel.addEventListener('change', () => { video.playbackRate = +speedSel.value; });
  [...speedSel.options].forEach((o) => { o.textContent = `${Math.round(+o.value * fps)} min / s`; });

  slider.addEventListener('input', () => { video.pause(); seekTo(slider.valueAsNumber); });

  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && regionButton.getAttribute('aria-pressed') === 'true') {
      cancelRegion();
      regionButton.focus();
      return;
    }
    if (e.target.closest('button, select, input')) return;
    const step = e.shiftKey ? 60 : 1;               // Shift = 1 hour
    if (e.key === 'ArrowRight') { video.pause(); seekTo(curIndex + step); e.preventDefault(); }
    if (e.key === 'ArrowLeft') { video.pause(); seekTo(curIndex - step); e.preventDefault(); }
    if (e.key === ' ') { setPlaying(video.paused); e.preventDefault(); }
  });

  document.addEventListener('ian:seek-hours', (e) => {
    const target = e.detail.hours;
    let best = 0, bestD = Infinity;
    frames.forEach((f, i) => { const d = Math.abs(f.h - target); if (d < bestD) { bestD = d; best = i; } });
    video.pause(); seekTo(best);
  });

  // ---------- Zoom buttons ----------
  const zt = () => canvasSel.transition().duration(450);
  $('.ian-zoom-in').addEventListener('click', () => zt().call(zoom.scaleBy, 2));
  $('.ian-zoom-out').addEventListener('click', () => zt().call(zoom.scaleBy, 0.5));
  $('.ian-zoom-reset').addEventListener('click', () => {
    cancelRegion();
    canvasSel.interrupt().call(zoom.transform, d3.zoomIdentity);
    setChartRegion(fullRegion);
  });
  // ---------- Preset regions ----------
  function zoomToRegion([west, south, east, north]) {
    if (!cssW) return;
    const toX = (lon) => (lon - viewWest) / (B.lonMax - viewWest) * cssW;
    const toY = (lat) => (B.latMax - lat) / (B.latMax - viewSouth) * cssH;
    const x0 = toX(west), x1 = toX(east), y0 = toY(north), y1 = toY(south);
    // Fit the box, but never zoom past 4×: small boxes (cities) keep the coast and storm around them in view
    const k = Math.max(1, Math.min(4, 0.9 * Math.min(cssW / (x1 - x0), cssH / (y1 - y0))));
    const viewport = [[0, 0], [cssW, cssH]];
    const target = d3.zoomIdentity.translate(cssW / 2, cssH / 2)
      .scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
    zt().call(zoom.transform, zoom.constrain()(target, viewport, viewport));
  }
  function applyRegion(bounds, focus = 'all') {
    cancelRegion();
    const isFull = sameRegion(bounds, fullRegion);
    if (!sameRegion(bounds, chartRegion)) setChartRegion(isFull ? fullRegion : bounds, focus);
    else setSeriesFocus(focus);
    if (isFull) zt().call(zoom.transform, d3.zoomIdentity);
    else zoomToRegion(bounds === STORM_CORE ? coreExtent : bounds);
  }
  root.querySelectorAll('.ian-region-presets button').forEach((button) => {
    button.addEventListener('click', () => applyRegion(parseRegion(button.dataset.region)));
  });

  $('.ian-zoom-eye').addEventListener('click', () => {
    const [cx, cy] = stormXY(centerMs[curIndex] + markerLeadMs);
    const k = 5;
    const viewport = [[0, 0], [cssW, cssH]];
    const target = d3.zoomIdentity.translate(cssW / 2, cssH / 2)
      .scale(k).translate(-(cx - imageLeft) * base, -cy * base);
    zt().call(zoom.transform, zoom.constrain()(target, viewport, viewport));
  });

  const formatCityArea = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  function showCityTooltip(city) {
    hoveredCity = city;
    cityTooltip.hidden = !city;
    if (!city) return;

    const areas = city.points?.[curIndex].areas;
    const coverage = areas?.some(Number.isFinite)
      ? areas.map((area, i) => `Below ${Math.round(meta.thresholds[i] - 273.15)}°C: ${formatCityArea.format(area)} km²`)
      : [city.points ? 'No cloud data for this minute' : 'Cloud coverage unavailable'];
    cityTooltip.textContent = [
      `${city.name} · ${city.lat.toFixed(2)}°N, ${Math.abs(city.lon).toFixed(2)}°W`,
      ...coverage,
    ].join('\n');
    const [x, y] = t.apply([(city.xy[0] - imageLeft) * base, city.xy[1] * base]);
    const left = Math.max(4, Math.min(x - cityTooltip.offsetWidth / 2, cssW - cityTooltip.offsetWidth - 4));
    const above = y - cityTooltip.offsetHeight - 8;
    cityTooltip.style.left = `${left}px`;
    cityTooltip.style.top = `${above >= 4 ? above : Math.min(y + 8, cssH - cityTooltip.offsetHeight - 4)}px`;
  }

  // ---------- Hover lat/lon readout ----------
  canvasSel.on('pointermove', (e) => {
    const [pointerX, pointerY] = d3.pointer(e);
    const [mx, my] = t.invert([pointerX, pointerY]);
    const ix = imageLeft + mx / base, iy = my / base;
    let closestDistance = 9 / (base * t.k);
    let city;
    for (const point of cityPoints) {
      const [x, y] = point.xy;
      const distance = Math.hypot(x - ix, y - iy);
      if (distance > closestDistance) continue;
      closestDistance = distance;
      city = point;
    }
    if (city !== hoveredCity) showCityTooltip(city);
    if (ix < imageLeft || iy < 0 || ix > W || iy > viewHeight) { readout.textContent = ''; return; }
    const lon = B.lonMin + (ix / W) * (B.lonMax - B.lonMin);
    const lat = B.latMax - (iy / H) * (B.latMax - B.latMin);
    readout.textContent = `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'}, ` +
      `${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`;
  }).on('pointerleave', () => {
    readout.textContent = '';
    showCityTooltip();
  });

  // ---------- Color legend ----------
  (function legend() {
    const svg = d3.select($('.ian-legend'));
    const lw = 360, lh = 12, m = { l: 10, r: 10, t: 18, b: 22 };
    svg.attr('viewBox', `0 0 ${lw + m.l + m.r} ${lh + m.t + m.b}`);
    const stops = meta.colorbar;
    const x = d3.scaleLinear().domain([stops[0].bt, stops[stops.length - 1].bt]).range([0, lw]);
    const id = 'ian-grad';
    svg.append('defs').append('linearGradient').attr('id', id)
      .selectAll('stop').data(stops).join('stop')
      .attr('offset', (d) => `${(100 * x(d.bt)) / lw}%`).attr('stop-color', (d) => d.color);
    const g = svg.append('g').attr('transform', `translate(${m.l},${m.t})`);
    g.append('text').attr('class', 'ian-legend-title').attr('y', -6)
      .text('Cloud-top brightness temperature (°C)');
    g.append('rect').attr('width', lw).attr('height', lh).attr('fill', `url(#${id})`);
    g.append('g').attr('transform', `translate(0,${lh})`)
      .call(d3.axisBottom(x).ticks(6).tickSize(4).tickFormat(d => Math.round(d - 273.15))).call((a) => a.select('.domain').remove()); g.selectAll('.thr').data(meta.thresholds || []).join('line')
        .attr('class', 'thr').attr('x1', x).attr('x2', x).attr('y1', -2).attr('y2', lh + 2);
  })();

  const chart = $('.ian-chart');
  let chartReady = Promise.resolve();
  if (chart) {
    const status = $('.ian-chart-status');
    chartReady = drawCloudChart(chart).then(() => { status.hidden = true; }).catch((error) => {
      status.textContent = 'Could not load cold cloud coverage.';
      console.error(error);
    });
  }

  // ---------- Story: scroll-driven steps, plus stops when Play reaches them ----------
  const storySteps = [...document.querySelectorAll('.ian-step')];
  const frameNearest = (hours) => d3.leastIndex(frames, (f) => Math.abs(f.h - hours));
  const stepRegion = (el) => parseRegion(el.dataset.region);
  const stepFocus = (el) => (el.dataset.focus === 'all' ? 'all' : +el.dataset.focus);
  // Steps that measure the full view double as stops during playback (region jumps mid-play would be jarring).
  const playStops = storySteps
    .map((el, index) => ({ el, index, frame: frameNearest(+el.dataset.hours) }))
    .filter(({ el }) => sameRegion(stepRegion(el), fullRegion))
    .sort((a, b) => a.frame - b.frame);

  function applyStep(i, { seek = true } = {}) {
    const step = storySteps[i];
    if (!step) return;
    storySteps.forEach((s, k) => s.classList.toggle('is-active', k === i));
    document.dispatchEvent(new CustomEvent('ian:story-step', { detail: { index: i } }));
    applyRegion(stepRegion(step), stepFocus(step));
    if (seek) {
      video.pause();
      document.dispatchEvent(new CustomEvent('ian:seek-hours', { detail: { hours: +step.dataset.hours } }));
    }
  }

  const narration = $('.ian-narration');
  function showNarration(i) {
    const step = storySteps[i];
    if (!narration || !step) return;
    narration.querySelector('.ian-narration-title').textContent = step.querySelector('h3').textContent;
    narration.querySelector('.ian-narration-text').textContent = step.querySelector('p').textContent;
    narration.hidden = false;
    applyStep(i, { seek: false });
  }
  function hideNarration() {
    if (narration) narration.hidden = true;
  }

  function setupStory() {
    const wide = window.matchMedia('(min-width: 1100px)');
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let ignoreScrollUntil = 0;
    const observer = new IntersectionObserver((entries) => {
      if (!wide.matches || performance.now() < ignoreScrollUntil) return;
      entries.forEach((entry) => {
        if (entry.isIntersecting) applyStep(storySteps.indexOf(entry.target));
      });
    }, { rootMargin: '-45% 0px -45% 0px' });
    storySteps.forEach((step, i) => {
      observer.observe(step);
      // On narrow screens the map isn't pinned beside the text, so each step gets a button instead.
      const show = step.querySelector('.ian-step-show');
      if (show) {
        show.addEventListener('click', () => {
          applyStep(i);
          root.scrollIntoView({ behavior: reduceMotion.matches ? 'auto' : 'smooth', block: 'start' });
        });
      }
    });
    document.addEventListener('ian:story-goto', (event) => {
      const i = event.detail.index;
      applyStep(i);
      if (wide.matches) {
        ignoreScrollUntil = performance.now() + 1200;
        storySteps[i].scrollIntoView({ behavior: reduceMotion.matches ? 'auto' : 'smooth', block: 'center' });
      }
    });

    if (narration) {
      narration.querySelector('.ian-narration-continue').addEventListener('click', () => setPlaying(true));
      narration.querySelector('.ian-narration-skip').addEventListener('click', () => {
        stopAtSteps = false;
        setPlaying(true);
      });
    }

    // Open on the first story moment, so the hero shows Ian at its widest.
    if (storySteps[0]) {
      document.dispatchEvent(new CustomEvent('ian:seek-hours', { detail: { hours: +storySteps[0].dataset.hours } }));
    }
  }

  async function drawCloudChart(chart) {
    const thresholds = meta.thresholds;
    const color = d3.scaleLinear()
      .domain(meta.colorbar.map((stop) => stop.bt))
      .range(meta.colorbar.map((stop) => stop.color));
    const tileSize = 0.5;
    const columns = Math.round((B.lonMax - B.lonMin) / tileSize);
    const rows = Math.round((B.latMax - B.latMin) / tileSize);
    const tileCount = rows * columns;
    const response = await fetch(ASSET_DIR + 'ian_regional_areas.f32');
    if (!response.ok) throw new Error('Regional satellite data could not be loaded.');
    const regionalAreas = new Float32Array(await response.arrayBuffer());
    if (regionalAreas.length !== N * thresholds.length * tileCount) {
      throw new Error('Regional satellite data does not match the animation.');
    }

    const svg = d3.select(chart);
    const left = 80, right = 772, top = 64, bottom = 624;
    const x = d3.scaleLinear().domain(d3.extent(frames, ({ h }) => h).reverse()).range([left, right]);
    const y = d3.scaleLinear().range([bottom, top]);
    const fmtArea = (v) => v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : `${Math.round(v / 1e3)}k`;
    const grid = svg.append('g').attr('class', 'ian-chart-grid').attr('transform', `translate(${left},0)`);
    const yAxis = svg.append('g').attr('transform', `translate(${left},0)`);
    svg.append('g').attr('class', 'ian-x-axis').attr('transform', `translate(0,${bottom})`)
      .call(d3.axisBottom(x).ticks(12).tickFormat((d) => (d === 0 ? 'Landfall' : d)));
    svg.append('text').attr('x', (left + right) / 2).attr('y', bottom + 104)
      .attr('text-anchor', 'middle').text('Hours before landfall');
    svg.append('text').attr('class', 'ian-y-title').attr('transform', `translate(23,${(top + bottom) / 2}) rotate(-90)`)
      .attr('text-anchor', 'middle').text('Cold cloud area (km²)');
    svg.append('line').attr('class', 'ian-landfall-line')
      .attr('x1', x(0)).attr('x2', x(0)).attr('y1', top).attr('y2', bottom);

    // Story steps as numbered markers on the time axis: the story is a timeline.
    const markerY = bottom + 60;
    const markerSteps = [...document.querySelectorAll('.ian-step')];
    svg.append('text').attr('class', 'ian-story-axis-label').attr('x', left - 14).attr('y', markerY)
      .attr('dy', '0.35em').attr('text-anchor', 'end').text('Story');
    const markers = svg.append('g').selectAll('g')
      .data(markerSteps.map((el, index) => ({ index, hours: +el.dataset.hours, title: el.querySelector('h3').textContent }))
        .filter((d) => d.hours > 0))
      .join('g')
      .attr('class', 'ian-story-marker')
      .attr('transform', (d) => `translate(${x(d.hours)},${markerY})`)
      .attr('tabindex', 0)
      .attr('role', 'button')
      .attr('aria-label', (d) => `Story step ${d.index + 1}: ${d.title}`)
      .on('click', (event, d) => document.dispatchEvent(new CustomEvent('ian:story-goto', { detail: { index: d.index } })))
      .on('keydown', (event, d) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          document.dispatchEvent(new CustomEvent('ian:story-goto', { detail: { index: d.index } }));
        }
      });
    markers.append('line').attr('y1', -14).attr('y2', -(markerY - bottom)).attr('class', 'ian-peak-guide');
    markers.append('circle').attr('r', 14);
    markers.append('text').attr('text-anchor', 'middle').attr('dy', '0.35em').text((d) => d.index + 1);
    document.addEventListener('ian:story-step', (event) => {
      markers.classed('is-current', (d) => d.index === event.detail.index);
    });

    // Lines keep the map's colors (so they match the satellite legend), with a casing
    // in the page's ground color so overlapping lines stay separate.
    const lines = svg.append('g');
    const series = thresholds.map((kelvin, index) => {
      const stroke = color(kelvin);
      const name = `${Math.round(kelvin - 273.15)}°C`;
      const line = d3.line().defined(({ areas }) => Number.isFinite(areas[index]))
        .x(({ hours }) => x(hours)).y(({ areas }) => y(areas[index]));
      const casing = lines.append('path').attr('class', 'ian-line-casing');
      const path = lines.append('path').attr('fill', 'none').attr('stroke', stroke).attr('stroke-width', 3);
      const endLabel = svg.append('g').attr('class', 'ian-end-label');
      endLabel.append('line').attr('class', 'ian-line-casing').attr('x1', 0).attr('x2', 14);
      endLabel.append('line').attr('stroke', stroke).attr('stroke-width', 3).attr('x1', 0).attr('x2', 14);
      endLabel.append('text').attr('x', 19).attr('dy', '0.35em').text(name);
      const label = document.createElement('li');
      label.style.setProperty('--series-color', stroke);
      label.textContent = `${name} (${Math.round(kelvin)} K)`; $('.ian-chart-legend').append(label);
      return { index, stroke, name, line, casing, path, endLabel, label };
    });
    // Story steps can emphasize one threshold; the others fade back.
    applySeriesFocus = (focus) => {
      series.forEach((s) => {
        const on = focus === 'all' || thresholds[s.index] === focus;
        [s.path, s.casing, s.endLabel].forEach((sel) => sel.classed('is-dim', !on));
        s.label.classList.toggle('is-dim', !on);
      });
    };
    applySeriesFocus(seriesFocus);
    const byName = (k) => series[k];
    const coldest = 0, broadest = thresholds.length - 1;   // −53 °C and −33 °C

    const annotations = svg.append('g').attr('class', 'ian-annotations');
    function peakOf(points, k) {
      let best = null;
      for (const p of points) {
        const v = p.areas[k];
        if (Number.isFinite(v) && (!best || v > best.v)) best = { h: p.hours, v };
      }
      return best;
    }
    function drawAnnotations(points) {
      annotations.selectAll('*').remove();
      const bracketY = top - 10;
      const peaks = [broadest, coldest].map((k) => ({ k, ...peakOf(points, k) }));
      peaks.forEach(({ k, h, v }) => {
        const px = x(h), py = y(v);
        annotations.append('line').attr('class', 'ian-peak-guide')
          .attr('x1', px).attr('x2', px).attr('y1', py - 8).attr('y2', bracketY);
        annotations.append('circle').attr('class', 'ian-peak-dot')
          .attr('cx', px).attr('cy', py).attr('r', 7).attr('fill', byName(k).stroke);
        const text = annotations.append('text').attr('class', 'ian-annot-text');
        let tx, ty, anchor;
        if (k === broadest) {
          // beside the dot, on whichever side has room
          anchor = px > right - 240 ? 'end' : 'start';
          tx = anchor === 'start' ? px + 13 : px - 13;
          ty = anchor === 'start' ? py - 4 : py - 34;   // left of a late peak the line is still rising
        } else {
          // under the bottom line, clear of it across the label's whole width;
          // above the dot if the line is already hugging the axis
          anchor = 'middle';
          tx = Math.max(left + 115, Math.min(right - 115, px));
          const span = points.filter((p) => Math.abs(x(p.hours) - tx) <= 120 && Number.isFinite(p.areas[k]));
          const lowest = d3.max(span, (p) => y(p.areas[k])) ?? py;
          ty = lowest + 56 < bottom - 6 ? Math.max(py, lowest) + 30 : py - 50;
          if (ty > py) {
            annotations.append('line').attr('class', 'ian-peak-guide')
              .attr('x1', px).attr('x2', px).attr('y1', py + 8).attr('y2', ty - 18);
          }
        }
        text.attr('x', tx).attr('y', ty).attr('text-anchor', anchor);
        text.append('tspan').attr('font-weight', 700).text(`${byName(k).name} peak: ${fmtArea(v)} km²`);
        text.append('tspan').attr('x', tx).attr('dy', '1.2em').text(`${h.toFixed(1)} h before landfall`);
      });
      const [a, b] = peaks.map(({ h }) => x(h)).sort((p, q) => p - q);
      const gap = Math.abs(peaks[0].h - peaks[1].h);
      annotations.append('path').attr('class', 'ian-bracket')
        .attr('d', `M${a},${bracketY + 6}V${bracketY}H${b}V${bracketY + 6}`);
      annotations.append('text').attr('class', 'ian-bracket-text')
        .attr('x', (a + b) / 2).attr('y', bracketY - 8).attr('text-anchor', 'middle')
        .text(gap < 0.05 ? 'peaks at the same time' : `peaks ${gap.toFixed(1)} h apart`);
    }

    let currentPoints = [];
    const formatBound = (value, positive, negative) =>
      `${Math.abs(value).toFixed(2)}°${value < 0 ? negative : positive}`;
    // 0.5° tiles inside a box, each weighted by the fraction of it the box covers
    function tilesFor([west, south, east, north]) {
      const tiles = [];
      for (let row = 0; row < rows; row++) {
        const tileNorth = B.latMax - row * tileSize;
        const height = Math.min(north, tileNorth) - Math.max(south, tileNorth - tileSize);
        if (height <= 0) continue;
        for (let column = 0; column < columns; column++) {
          const tileWest = B.lonMin + column * tileSize;
          const width = Math.min(east, tileWest + tileSize) - Math.max(west, tileWest);
          if (width > 0) tiles.push([row * columns + column, width * height / (tileSize ** 2)]);
        }
      }
      return tiles;
    }
    // Cold cloud area per frame for a box (or the moving storm-core box)
    function pointsFor(bounds) {
      const follow = bounds === STORM_CORE;
      const fixedTiles = follow ? null : tilesFor(bounds);
      return frames.map((frame, index) => {
        // Storm core: the box moves with Ian, so its tiles change every frame
        const tiles = fixedTiles || tilesFor(coreBoundsAt(index));
        return {
          hours: frame.h,
          areas: thresholds.map((_, thresholdIndex) => {
            if (frame.src === 'missing') return NaN;
            const offset = (index * thresholds.length + thresholdIndex) * tileCount;
            let total = 0;
            for (const [tile, weight] of tiles) total += regionalAreas[offset + tile] * weight;
            return total;
          }),
        };
      });
    }
    for (const city of cityPoints) city.points = pointsFor(city.bounds);
    if (hoveredCity) showCityTooltip(hoveredCity);

    updateChartRegion = (bounds) => {
      const city = cityPoints.find((city) => sameRegion(city.bounds, bounds));
      const points = city?.points ?? pointsFor(bounds);
      currentPoints = points;
      // Share the measured region's areas with other page parts (the temperature tiles).
      document.dispatchEvent(new CustomEvent('ian:chart-data', {
        detail: { points, thresholds, colors: series.map((s) => s.stroke), names: series.map((s) => s.name), focus: seriesFocus },
      }));
      // 12% headroom so the peak labels and bracket never sit on the lines
      y.domain([0, 1.12 * (d3.max(points, ({ areas }) => d3.max(areas)) || 1)]).nice();
      grid.call(d3.axisLeft(y).ticks(5).tickSize(left - right).tickFormat(''));
      yAxis.call(d3.axisLeft(y).ticks(5).tickFormat(d3.format('~s')));
      series.forEach(({ path, casing, line }) => {
        path.datum(points).attr('d', line);
        casing.datum(points).attr('d', line);
      });

      // Direct labels at the landfall end, nudged apart so they never overlap
      const last = points[points.length - 1];
      const ends = series.map((s) => ({ s, y: y(last.areas[s.index]) })).sort((p, q) => p.y - q.y);
      for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 22);
      for (let i = ends.length - 1; i >= 0; i--) {
        ends[i].y = Math.min(ends[i].y, (i === ends.length - 1 ? bottom - 8 : ends[i + 1].y - 22));
      }
      ends.forEach(({ s, y: ly }) => s.endLabel.attr('transform', `translate(${right + 8},${ly})`));

      drawAnnotations(points);
      if (bounds === STORM_CORE) {
        $('.ian-chart-region').textContent = 'Measuring: a 5° × 5° box that follows Ian\'s center';
      } else {
        const [west, south, east, north] = bounds;
        const city = [...root.querySelectorAll('.ian-region-presets .is-city')]
          .find((b) => sameRegion(parseRegion(b.dataset.region), bounds));
        $('.ian-chart-region').textContent = 'Measuring: ' + (city ? `${city.textContent} area, ` : '') +
          `${formatBound(south, 'N', 'S')}–${formatBound(north, 'N', 'S')}, ` +
          `${formatBound(west, 'E', 'W')}–${formatBound(east, 'E', 'W')}`;
      }
    };
    updateChartRegion(chartRegion);
    drawFindingSparks();

    // ---------- Small charts beside the Key Findings ----------
    function drawFindingSparks() {
      const W2 = 320, H2 = 130, m = { l: 8, r: 8, t: 26, b: 22 };
      const sx = d3.scaleLinear().domain([24, 0]).range([m.l, W2 - m.r]);
      const full = pointsFor(fullRegion);
      const colorOf = (k) => series[k].stroke;
      const k53 = 0, k33 = thresholds.length - 1;
      const timeAxis = (g) => {
        g.append('line').attr('class', 'spark-axis').attr('x1', m.l).attr('x2', W2 - m.r)
          .attr('y1', H2 - m.b).attr('y2', H2 - m.b);
        [[24, '24 h before', 'start'], [12, '12 h', 'middle'], [0, 'Landfall', 'end']].forEach(([h, label, anchor]) => {
          g.append('text').attr('class', 'spark-tick').attr('x', sx(h)).attr('y', H2 - 6)
            .attr('text-anchor', anchor).text(label);
        });
      };
      const peakOf = (pts, k) => pts.reduce((best, p) => (p.areas[k] > best.areas[k] ? p : best), pts[0]);
      const line = (pts, sy, valueOf) => d3.line().defined((p) => Number.isFinite(valueOf(p)))
        .x((p) => sx(p.hours)).y((p) => sy(valueOf(p)))(pts);
      const dot = (g, x, yv, color, label, anchor = 'start') => {
        g.append('circle').attr('class', 'spark-dot').attr('cx', x).attr('cy', yv).attr('r', 4.5).attr('fill', color);
        if (label) {
          g.append('text').attr('class', 'spark-label').attr('x', x + (anchor === 'end' ? -8 : 8)).attr('y', yv - 8)
            .attr('text-anchor', anchor).text(label);
        }
      };

      // 01: the −33°C shield, with the Category 5 moment marked
      d3.selectAll('.finding-spark[data-spark="shield"]').each(function () {
        const g = d3.select(this);
        const sy = d3.scaleLinear().domain([0, 1.25 * peakOf(full, k33).areas[k33]]).range([H2 - m.b, m.t]);
        timeAxis(g);
        const cat5 = 7.1;
        g.append('line').attr('class', 'spark-marker').attr('x1', sx(cat5)).attr('x2', sx(cat5))
          .attr('y1', m.t - 14).attr('y2', H2 - m.b);
        g.append('text').attr('class', 'spark-label').attr('x', sx(cat5) + 5).attr('y', m.t - 4).text('Category 5');
        g.append('path').attr('class', 'spark-line').attr('pathLength', 1).attr('stroke', colorOf(k33))
          .attr('d', line(full, sy, (p) => p.areas[k33]));
        const pk = peakOf(full, k33);
        dot(g, sx(pk.hours), sy(pk.areas[k33]), colorOf(k33), '1.21M km²');
        const at5 = full[d3.leastIndex(full, (p) => Math.abs(p.hours - cat5))];
        dot(g, sx(cat5), sy(at5.areas[k33]), colorOf(k33));
      });

      // 02: −53°C vs −33°C, peaks 10.5 h apart
      d3.selectAll('.finding-spark[data-spark="core"]').each(function () {
        const g = d3.select(this);
        const sy = d3.scaleLinear().domain([0, 1.25 * peakOf(full, k33).areas[k33]]).range([H2 - m.b, m.t]);
        timeAxis(g);
        g.append('path').attr('class', 'spark-line is-faint').attr('pathLength', 1).attr('stroke', colorOf(k33))
          .attr('d', line(full, sy, (p) => p.areas[k33]));
        g.append('path').attr('class', 'spark-line').attr('pathLength', 1).attr('stroke', colorOf(k53))
          .attr('d', line(full, sy, (p) => p.areas[k53]));
        const p33 = peakOf(full, k33), p53 = peakOf(full, k53);
        const yb = m.t - 10;
        g.append('path').attr('class', 'spark-bracket')
          .attr('d', `M${sx(p33.hours)},${yb + 5}V${yb}H${sx(p53.hours)}V${yb + 5}`);
        g.append('text').attr('class', 'spark-label').attr('x', (sx(p33.hours) + sx(p53.hours)) / 2).attr('y', yb - 4)
          .attr('text-anchor', 'middle').text(`${(p33.hours - p53.hours).toFixed(1)} h apart`);
        dot(g, sx(p33.hours), sy(p33.areas[k33]), colorOf(k33));
        dot(g, sx(p53.hours), sy(p53.areas[k53]), colorOf(k53), '−53°C peak', 'start');
      });

      // 03: share of each city area under −53°C cloud
      d3.selectAll('.finding-spark[data-spark="cities"]').each(function () {
        const g = d3.select(this);
        const sy = d3.scaleLinear().domain([0, 1]).range([H2 - m.b, m.t]);
        timeAxis(g);
        g.append('line').attr('class', 'spark-half').attr('x1', m.l).attr('x2', W2 - m.r)
          .attr('y1', sy(0.5)).attr('y2', sy(0.5));
        g.append('text').attr('class', 'spark-tick').attr('x', m.l).attr('y', sy(0.5) - 4).text('half covered');
        const R = 6371;
        const boxArea = ([w, s0, e, n]) => R * R * (e - w) * Math.PI / 180
          * (Math.sin(n * Math.PI / 180) - Math.sin(s0 * Math.PI / 180));
        cityPoints.forEach((c, i) => {
          const pts = c.points;
          const A = boxArea(c.bounds);
          const share = (p) => Math.min(1, p.areas[k53] / A);
          const op = [1, 0.7, 0.45][i] ?? 0.45;
          g.append('path').attr('class', 'spark-line').attr('pathLength', 1).attr('stroke', colorOf(k53)).attr('stroke-opacity', op).style('--d', i)
            .attr('d', line(pts, sy, share));
          const first = pts.find((p) => share(p) > 0.5);
          if (first) {
            g.append('circle').attr('class', 'spark-dot').attr('cx', sx(first.hours)).attr('cy', sy(0.5)).attr('r', 4)
              .attr('fill', colorOf(k53)).attr('fill-opacity', op);
            g.append('text').attr('class', 'spark-label').attr('x', sx(first.hours)).attr('y', sy(0.5) + 16 + (i % 2) * 12)
              .attr('text-anchor', sx(first.hours) < 40 ? 'start' : 'middle').text(c.name);
          }
        });
      });
    }

    const cursor = svg.append('line').attr('class', 'ian-cursor').attr('y1', top).attr('y2', bottom);
    const time = svg.append('text').attr('class', 'ian-cursor-label').attr('y', 20);
    function showTime(hours) {
      cursor.attr('x1', x(hours)).attr('x2', x(hours));
      time.attr('x', Math.max(left, Math.min(x(hours) - 100, right - 200)))
        .text(`Map: ${hours.toFixed(1)} h before landfall`);
    }
    showTime(frames[curIndex].h);
    document.addEventListener('ian:frame', (event) => showTime(event.detail.hoursBeforeLandfall));

    // ---------- Hover tooltip ----------
    const hover = svg.append('g').attr('class', 'ian-hover').style('display', 'none');
    hover.append('line').attr('class', 'ian-hover-line').attr('y1', top).attr('y2', bottom);
    const hoverDots = series.map((s) => hover.append('circle').attr('r', 6).attr('fill', s.stroke));
    const tip = hover.append('g');
    const tipW = 290, tipH = 136;
    tip.append('rect').attr('class', 'ian-tip-box').attr('width', tipW).attr('height', tipH).attr('rx', 8);
    const tipTitle = tip.append('text').attr('class', 'ian-tip-title').attr('x', 14).attr('y', 28);
    const tipRows = [...series].reverse().map((s, i) => {
      const row = tip.append('g').attr('transform', `translate(14,${60 + i * 26})`);
      row.append('rect').attr('y', -10).attr('width', 12).attr('height', 12).attr('rx', 2)
        .attr('fill', s.stroke).attr('class', 'ian-tip-swatch');
      return { s, text: row.append('text').attr('class', 'ian-tip-row').attr('x', 20) };
    });
    function showHover(event) {
      if (!currentPoints.length) return;
      const hours = x.invert(d3.pointer(event, chart)[0]);
      const p = currentPoints[d3.leastIndex(currentPoints, (q) => Math.abs(q.hours - hours))];
      const px = x(p.hours);
      hover.style('display', null);
      hover.select('.ian-hover-line').attr('x1', px).attr('x2', px);
      series.forEach((s, k) => {
        const v = p.areas[s.index];
        hoverDots[k].attr('cx', px).attr('cy', Number.isFinite(v) ? y(v) : -99);
      });
      tipTitle.text(`${p.hours.toFixed(1)} h before landfall`);
      tipRows.forEach(({ s, text }) => {
        const v = p.areas[s.index];
        text.text(`${s.name}: ${Number.isFinite(v) ? fmtArea(v) + ' km²' : 'no data'}`);
      });
      const tx = px + 16 + tipW > right ? px - 16 - tipW : px + 16;
      tip.attr('transform', `translate(${tx},${top + 90})`);
    }
    svg.append('rect').attr('class', 'ian-chart-hit').attr('x', left).attr('y', top)
      .attr('width', right - left).attr('height', bottom - top).attr('fill', 'transparent')
      .on('pointermove', showHover)
      .on('pointerleave', () => hover.style('display', 'none'))
      .on('click', (event) => {
        const hours = x.invert(d3.pointer(event, chart)[0]);
        document.dispatchEvent(new CustomEvent('ian:seek-hours', { detail: { hours } }));
      });
  }

  // ---------- Start ----------
  video.addEventListener('loadeddata', () => {
    loading.remove();
    seekTo(0);
    resize();
    chartReady.then(setupStory);
  }, { once: true });
  video.addEventListener('error', () => {
    loading.textContent = 'Could not load ian_ir_1min.mp4 — check the assets/ path.';
  });
})().catch((error) => {
  const status = document.querySelector('#ian-anim .ian-loading');
  if (status) status.textContent = 'Could not load the satellite animation.';
  console.error(error);
});

// ---------- Extras: temperature tiles and the hurricane category band on the time slider.
// Works alongside ian-animation.js through its page events:
//   listens  'ian:frame'       {index, hoursBeforeLandfall}  current map frame
//   listens  'ian:chart-data'  {points, colors, names, thresholds, focus}  measured region's areas
//   listens  'ian:focus'       {focus}  which threshold the chart emphasizes ('all' or kelvin)
//   sends    'ian:seek-hours'  {hours}  jump the map (category band)
//   sends    'ian:set-focus'   {focus}  emphasize one threshold (tiles)
(() => {
  // NHC best track for Ian (AL092022), interpolated to each hour from T−24 h (index 0) to landfall (index 24).
  // [max wind mph, pressure mb, Saffir-Simpson category]
  const STORM = [
    [120, 950, 3], [120, 950, 3], [120, 949, 3], [120, 948, 3], [120, 948, 3], [120, 947, 3], [125, 950, 3],
    [125, 952, 3], [130, 950, 4], [130, 948, 4], [140, 947, 4], [140, 945, 4], [145, 944, 4], [145, 942, 4],
    [150, 941, 4], [155, 940, 4], [155, 938, 4], [160, 937, 5], [160, 937, 5], [160, 937, 5], [155, 938, 4],
    [155, 938, 4], [155, 938, 4], [155, 938, 4], [150, 941, 4],
  ];
  const stormAt = (hours) => STORM[24 - Math.max(0, Math.min(24, Math.round(hours)))];

  let frameIndex = 0;
  let hoursNow = 24;
  let chart = null;            // last 'ian:chart-data' detail
  let focus = 'all';

  // ---------- Category band on the time slider ----------
  // One segment per run of hours with the same category, in the standard Saffir-Simpson colors; the
  // segments carry text labels so they read as category, not temperature.
  const band = document.querySelector('.ian-cat-band');
  if (band) {
    const runs = [];
    for (let i = 0; i <= 24; i++) {
      const cat = STORM[i][2];
      const last = runs[runs.length - 1];
      if (last && last.cat === cat) last.end = i; else runs.push({ cat, start: i, end: i });
    }
    runs.forEach(({ cat, start, end }) => {
      // stormAt rounds to the nearest hour, so each hour owns ±30 minutes of the 24-hour track.
      const from = Math.max(0, start - 0.5) / 24, to = Math.min(24, end + 0.5) / 24;
      const seg = document.createElement('span');
      seg.className = `ian-cat-seg cat-${cat}`;
      seg.style.left = `${from * 100}%`;
      seg.style.width = `${(to - from) * 100}%`;
      seg.dataset.long = `Category ${cat}`;
      seg.dataset.short = `Cat ${cat}`;
      const winds = STORM.slice(start, end + 1).map(([mph]) => mph);
      seg.title = `Category ${cat}, ${Math.min(...winds)}–${Math.max(...winds)} mph`;
      band.append(seg);
    });
    band.addEventListener('click', (event) => {
      const r = band.getBoundingClientRect();
      const u = Math.max(0, Math.min(1, (event.clientX - r.left) / r.width));
      document.dispatchEvent(new CustomEvent('ian:seek-hours', { detail: { hours: 24 * (1 - u) } }));
    });
  }
  const hudCat = document.querySelector('.ian-hud-cat');

  // ---------- Temperature tiles ----------
  const tileBox = document.querySelector('.ian-temp-tiles');
  let tiles = [];
  function buildTiles() {
    if (!tileBox || tiles.length || !chart) return;
    tiles = chart.thresholds.map((kelvin, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ian-temp-tile';
      button.style.setProperty('--series-color', chart.colors[i]);
      button.innerHTML = '<span class="tile-name"><span class="tile-swatch"></span><span class="tile-label"></span></span>'
        + '<span class="tile-value"><span class="tile-number"></span><span class="tile-unit"> km²</span></span>'
        + '<span class="tile-delta"></span>';
      button.querySelector('.tile-label').textContent = chart.names[i];
      button.title = `Highlight the ${chart.names[i]} line (click again to show all)`;
      button.addEventListener('click', () => {
        const next = focus === kelvin ? 'all' : kelvin;
        document.dispatchEvent(new CustomEvent('ian:set-focus', { detail: { focus: next } }));
      });
      tileBox.append(button);
      return { kelvin, button, value: button.querySelector('.tile-number'), delta: button.querySelector('.tile-delta') };
    });
  }

  const fmtArea = (v) => (v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : `${Math.round(v / 1e3)}k`);
  const fmtDelta = (d) => `${d >= 0 ? '▲ +' : '▼ −'}${Math.round(Math.abs(d) / 1e3)}k in the last hour`;

  function renderTiles() {
    if (!chart) return;
    buildTiles();
    const now = chart.points[frameIndex];
    const before = chart.points[frameIndex - 60];      // frames are one minute apart
    tiles.forEach((t, i) => {
      const v = now ? now.areas[i] : NaN;
      t.value.textContent = Number.isFinite(v) ? fmtArea(v) : '—';
      const b = before ? before.areas[i] : NaN;
      t.delta.textContent = Number.isFinite(v) && Number.isFinite(b) ? fmtDelta(v - b) : 'Start of the window';
      const on = focus === 'all' || focus === t.kelvin;
      t.button.classList.toggle('is-dim', !on);
      t.button.setAttribute('aria-pressed', String(focus === t.kelvin));
    });
  }

  // Label under the strip: the exact time the map is showing.
  const nowLabel = document.querySelector('.ian-hour-now');
  const fmtWeekday = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short' });
  const fmtClock = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });
  const fmtDay = { format: (d) => `${fmtWeekday.format(d)} ${fmtClock.format(d)}` };
  let frameTime = null;

  function renderTime() {
    if (nowLabel && frameTime) {
      const mins = Math.max(0, Math.round(hoursNow * 60));
      const clock = mins === 0 ? 'Landfall'
        : `T−${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
      nowLabel.textContent = `Showing ${clock} · ${fmtDay.format(new Date(frameTime))}`;
    }
    const [mph, , cat] = stormAt(hoursNow);
    if (hudCat) hudCat.textContent = `Category ${cat} · ${mph} mph`;
  }

  document.addEventListener('ian:frame', (event) => {
    frameIndex = event.detail.index;
    hoursNow = event.detail.hoursBeforeLandfall;
    frameTime = event.detail.time;
    renderTime();
    renderTiles();
  });
  document.addEventListener('ian:chart-data', (event) => {
    chart = event.detail;
    focus = event.detail.focus;
    renderTiles();
  });
  document.addEventListener('ian:focus', (event) => {
    focus = event.detail.focus;
    renderTiles();
  });
  renderTime();
})();

// ---------- Lower page: text and charts ease in as they scroll into view ----------
(() => {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce || !('IntersectionObserver' in window)) return;
  document.documentElement.classList.add('js-reveal');

  // Each group's children come in one after another (--i staggers the delay).
  const groups = [
    '.ian-reading > div > h2, .ian-reading > div > .reading-intro',
    '.key-list > div',
    '.ian-reading .reading-note',
    '.threshold-nest > li',
    '.findings > h2',
    '.finding-grid > .finding',
    '.findings-note',
    '.conclusion > h2, .conclusion-lead, .conclusion-body > p, .conclusion-close',
    '.methods > h2',
    '.pipeline > li',
    '.methods-grid > div',
    '.references',
    '.ian-video > *',
  ];
  const targets = [];
  groups.forEach((sel) => {
    // Restart the stagger per parent so side-by-side columns move together.
    const seen = new Map();
    document.querySelectorAll(sel).forEach((el) => {
      const n = seen.get(el.parentElement) ?? 0;
      seen.set(el.parentElement, n + 1);
      el.classList.add('rv');
      el.style.setProperty('--i', Math.min(n, 6));
      targets.push(el);
    });
  });

  // The pipeline numbers count up once.
  const countUp = (el) => {
    const end = Number(el.textContent.replace(/,/g, ''));
    if (!Number.isFinite(end) || end < 10) return;
    const t0 = performance.now(), dur = 1200;
    const tick = (now) => {
      const k = Math.min(1, (now - t0) / dur);
      el.textContent = Math.round(end * (1 - Math.pow(1 - k, 3))).toLocaleString('en-US');
      if (k < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };

  const io = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      const el = entry.target;
      el.classList.add('is-in');
      const num = el.querySelector('.pipe-num');
      if (num) countUp(num);
      io.unobserve(el);
    });
  }, { rootMargin: '0px 0px -12% 0px', threshold: 0 });
  targets.forEach((el) => io.observe(el));
})();
