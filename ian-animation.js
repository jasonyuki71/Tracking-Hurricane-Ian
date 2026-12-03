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
  const sameRegion = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-6);
  function setChartRegion(bounds) {
    chartRegion = bounds;
    updateChartRegion(bounds);
    root.querySelectorAll('.ian-region-presets button').forEach((button) => {
      const preset = button.dataset.region.split(',').map(Number);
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
  const bisectT = d3.bisector((d) => d.t).right;
  function stormXY(ms) {
    const i = bisectT(trackPts, ms);
    if (i <= 0) return trackPts[0].xy;
    if (i >= trackPts.length) return trackPts[trackPts.length - 1].xy;
    const a = trackPts[i - 1], b = trackPts[i], u = (ms - a.t) / (b.t - a.t);
    return [a.xy[0] + u * (b.xy[0] - a.xy[0]), a.xy[1] + u * (b.xy[1] - a.xy[1])];
  }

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
    .on('zoom', (e) => { t = e.transform; draw(); });
  const canvasSel = d3.select(canvas).call(zoom).on('dblclick.zoom', null);

  const regionButton = $('.ian-select-region');
  const regionStatus = $('.ian-region-status');
  const regionOverlay = d3.select($('.ian-region-overlay'));

  function setRegionMode(active) {
    regionButton.setAttribute('aria-pressed', String(active));
    regionOverlay.attr('hidden', active ? null : '');
    regionStatus.hidden = !active;
    if (active) {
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

  function draw() {
    if (!cssW) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#141418';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const s = base * t.k;
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * (t.x - imageLeft * s), dpr * t.y);
    ctx.imageSmoothingEnabled = t.k < 4;      // crisp 2-km pixels when zoomed in
    if (video.readyState >= 2) ctx.drawImage(video, 0, 0, W, H);

    const px = 1 / s;                         // 1 CSS pixel in image units
    ctx.lineJoin = 'round';
    ctx.lineWidth = 0.6 * px; ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.stroke(gratPath);
    ctx.lineWidth = 0.8 * px; ctx.strokeStyle = 'rgba(255,255,255,0.45)'; ctx.stroke(statePath);
    ctx.lineWidth = 1.2 * px; ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.stroke(coastPath);

    // Best-track line
    ctx.setLineDash([4 * px, 3 * px]);
    ctx.lineWidth = 1.5 * px; ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.beginPath();
    trackPts.forEach((p, i) => (i ? ctx.lineTo(...p.xy) : ctx.moveTo(...p.xy)));
    ctx.stroke();
    ctx.setLineDash([]);

    // landfall marker
    ctx.fillStyle = '#ff3b3b';
    ctx.beginPath(); ctx.arc(landfallXY[0], landfallXY[1], 4 * px, 0, 2 * Math.PI); ctx.fill();

    // Outline of the area the chart is measuring (hidden for the full view)
    if (!sameRegion(chartRegion, fullRegion)) {
      const [west, south, east, north] = chartRegion;
      const [x0, y0] = projection([west, north]);
      const [x1, y1] = projection([east, south]);
      ctx.setLineDash([6 * px, 4 * px]);
      ctx.lineWidth = 4 * px; ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      ctx.lineWidth = 2 * px; ctx.strokeStyle = '#22d3ee';
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      ctx.setLineDash([]);
    }

    const [cx, cy] = stormXY(centerMs[curIndex] + markerLeadMs);
    ctx.lineWidth = 2 * px; ctx.strokeStyle = '#fff';
    ctx.beginPath(); ctx.arc(cx, cy, 7 * px, 0, 2 * Math.PI); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 11 * px, cy); ctx.lineTo(cx - 4 * px, cy);
    ctx.moveTo(cx + 4 * px, cy); ctx.lineTo(cx + 11 * px, cy);
    ctx.stroke();
  }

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
    const mins = Math.max(0, Math.round(f.h * 60));
    tminus.textContent = f.h >= 0
      ? `T−${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')} to landfall`
      : 'Landfall';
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
  function tick() {
    updateUI(indexFromVideo());
    draw();
    if (!video.paused && !video.ended) {
      hasRVFC ? video.requestVideoFrameCallback(tick) : requestAnimationFrame(tick);
    }
  }
  function setPlaying(on) {
    if (on) {
      if (curIndex >= N - 1) { video.currentTime = 0.5 / fps; }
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
    const k = Math.max(1, Math.min(16, 0.9 * Math.min(cssW / (x1 - x0), cssH / (y1 - y0))));
    const viewport = [[0, 0], [cssW, cssH]];
    const target = d3.zoomIdentity.translate(cssW / 2, cssH / 2)
      .scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
    zt().call(zoom.transform, zoom.constrain()(target, viewport, viewport));
  }
  root.querySelectorAll('.ian-region-presets button').forEach((button) => {
    button.addEventListener('click', () => {
      cancelRegion();
      const bounds = button.dataset.region.split(',').map(Number);
      const isFull = sameRegion(bounds, fullRegion);
      setChartRegion(isFull ? fullRegion : bounds);
      if (isFull) zt().call(zoom.transform, d3.zoomIdentity);
      else zoomToRegion(bounds);
    });
  });

  $('.ian-zoom-eye').addEventListener('click', () => {
    const [cx, cy] = stormXY(centerMs[curIndex] + markerLeadMs);
    const k = 5;
    const viewport = [[0, 0], [cssW, cssH]];
    const target = d3.zoomIdentity.translate(cssW / 2, cssH / 2)
      .scale(k).translate(-(cx - imageLeft) * base, -cy * base);
    zt().call(zoom.transform, zoom.constrain()(target, viewport, viewport));
  });

  // ---------- Hover lat/lon readout ----------
  canvasSel.on('pointermove', (e) => {
    const [mx, my] = t.invert(d3.pointer(e));
    const ix = imageLeft + mx / base, iy = my / base;
    if (ix < imageLeft || iy < 0 || ix > W || iy > viewHeight) { readout.textContent = ''; return; }
    const lon = B.lonMin + (ix / W) * (B.lonMax - B.lonMin);
    const lat = B.latMax - (iy / H) * (B.latMax - B.latMin);
    readout.textContent = `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'}, ` +
      `${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`;
  }).on('pointerleave', () => { readout.textContent = ''; });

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
  if (chart) {
    const status = $('.ian-chart-status');
    drawCloudChart(chart).then(() => { status.hidden = true; }).catch((error) => {
      status.textContent = 'Could not load cold cloud coverage.';
      console.error(error);
    });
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
    const left = 80, right = 672, top = 64, bottom = 624;
    const x = d3.scaleLinear().domain(d3.extent(frames, ({ h }) => h).reverse()).range([left, right]);
    const y = d3.scaleLinear().range([bottom, top]);
    const fmtArea = (v) => v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : `${Math.round(v / 1e3)}k`;
    const grid = svg.append('g').attr('class', 'ian-chart-grid').attr('transform', `translate(${left},0)`);
    const yAxis = svg.append('g').attr('transform', `translate(${left},0)`);
    svg.append('g').attr('transform', `translate(0,${bottom})`)
      .call(d3.axisBottom(x).ticks(12).tickFormat((d) => (d === 0 ? 'Landfall' : d)));
    svg.append('text').attr('x', (left + right) / 2).attr('y', bottom + 55)
      .attr('text-anchor', 'middle').text('Hours before landfall');
    svg.append('text').attr('transform', `translate(23,${(top + bottom) / 2}) rotate(-90)`)
      .attr('text-anchor', 'middle').text('Cold cloud area (km²)');
    svg.append('line').attr('class', 'ian-landfall-line')
      .attr('x1', x(0)).attr('x2', x(0)).attr('y1', top).attr('y2', bottom);

    // Lines keep the map's colors (so they match the satellite legend) but get a
    // dark casing so the light yellow/lime stay readable on white.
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
      label.textContent = name; $('.ian-chart-legend').append(label);
      return { index, stroke, name, line, casing, path, endLabel };
    });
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
    updateChartRegion = ([west, south, east, north]) => {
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
      const points = frames.map((frame, index) => ({
        hours: frame.h,
        areas: thresholds.map((_, thresholdIndex) => {
          if (frame.src === 'missing') return NaN;
          const offset = (index * thresholds.length + thresholdIndex) * tileCount;
          let total = 0;
          for (const [tile, weight] of tiles) total += regionalAreas[offset + tile] * weight;
          return total;
        }),
      }));
      currentPoints = points;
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
      $('.ian-chart-region').textContent = 'Measuring: ' +
        `${formatBound(south, 'N', 'S')}–${formatBound(north, 'N', 'S')}, ` +
        `${formatBound(west, 'E', 'W')}–${formatBound(east, 'E', 'W')}`;
    };
    updateChartRegion(chartRegion);

    const cursor = svg.append('line').attr('stroke', '#973b43').attr('stroke-dasharray', '4 3')
      .attr('stroke-width', 2).attr('y1', top).attr('y2', bottom);
    const time = svg.append('text').attr('y', 20).attr('fill', '#973b43').attr('font-weight', 600);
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
        .attr('fill', s.stroke).attr('stroke', '#172738');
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
  }, { once: true });
  video.addEventListener('error', () => {
    loading.textContent = 'Could not load ian_ir_1min.mp4 — check the assets/ path.';
  });
})().catch((error) => {
  const status = document.querySelector('#ian-anim .ian-loading');
  if (status) status.textContent = 'Could not load the satellite animation.';
  console.error(error);
});
