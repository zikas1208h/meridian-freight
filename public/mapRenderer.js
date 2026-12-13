// True Web Mercator (EPSG:3857) Self-Contained Dark Vector GIS Map Controller
import { setupCanvas } from './charts.js';
import {
  CONTEXT_CITIES,
  LAND_COUNTRIES,
  REGIONAL_HIGHWAYS,
  SEA_LABELS,
  WATER_FEATURES,
} from './menaMapData.js';

const HUB_NODES = [
  { code: 'ALX', name: 'Alexandria Port', lat: 31.2001, lon: 29.9187, symbolId: 0, dx: -38, dy: -10 },
  { code: 'CAI', name: 'Cairo Hub', lat: 30.0444, lon: 31.2357, symbolId: 0, dx: 9, dy: 12 },
  { code: 'JED', name: 'Jeddah Port', lat: 21.4858, lon: 39.1925, symbolId: 1, dx: -36, dy: 4 },
  { code: 'RUH', name: 'Riyadh Dry Port', lat: 24.7136, lon: 46.6753, symbolId: 1, dx: 9, dy: -8 },
  { code: 'DAM', name: 'Dammam Port', lat: 26.4207, lon: 50.0888, symbolId: 2, dx: -40, dy: -8 },
  { code: 'DXB', name: 'Jebel Ali Port', lat: 25.0112, lon: 55.0612, symbolId: 2, dx: 9, dy: 10 },
];

function latLonToWorld(lat, lon) {
  const clamped = Math.max(-85, Math.min(85, lat));
  const x = (lon + 180) / 360;
  const sin = Math.sin((clamped * Math.PI) / 180);
  const y = 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
  return { x, y };
}

function worldToLatLon(wx, wy) {
  const lon = wx * 360 - 180;
  const n = Math.PI - 2 * Math.PI * wy;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return { lat, lon };
}

function evalPolyline(pts, t) {
  if (pts.length === 0) return { x: 0, y: 0, angle: 0 };
  if (pts.length === 1) return { x: pts[0].x, y: pts[0].y, angle: 0 };

  const clamped = Math.max(0, Math.min(1, t));
  let totalLen = 0;
  const segLens = new Array(pts.length - 1);
  for (let i = 0; i < pts.length - 1; i++) {
    const l = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    segLens[i] = l;
    totalLen += l;
  }
  if (totalLen < 0.001) return { x: pts[0].x, y: pts[0].y, angle: 0 };

  let target = clamped * totalLen;
  for (let i = 0; i < segLens.length; i++) {
    const segL = segLens[i];
    if (target <= segL || i === segLens.length - 1) {
      const localT = segL > 0 ? target / segL : 0;
      const a = pts[i];
      const b = pts[i + 1];
      return {
        x: a.x + (b.x - a.x) * localT,
        y: a.y + (b.y - a.y) * localT,
        angle: Math.atan2(b.y - a.y, b.x - a.x),
      };
    }
    target -= segL;
  }
  const last = pts[pts.length - 1];
  return { x: last.x, y: last.y, angle: 0 };
}

export function createMapController(canvas, state, { onSelectCorridor, onModeChange }) {
  const cam = {
    lat: 26.2,
    lon: 42.5,
    zoom: 4.55,
    targetLat: 26.2,
    targetLon: 42.5,
    targetZoom: 4.55,
    mode: 'overview',
    initialized: false,
  };

  function projectMercator(lat, lon, w, h) {
    const worldSize = 256 * Math.pow(2, cam.zoom);
    const centerW = latLonToWorld(cam.lat, cam.lon);
    const ptW = latLonToWorld(lat, lon);
    return {
      x: w / 2 + (ptW.x - centerW.x) * worldSize,
      y: h / 2 + (ptW.y - centerW.y) * worldSize,
    };
  }

  function fitBounds(coords, w, h, padTop = 74, padBottom = 64, padX = 58) {
    if (!coords.length || w <= 0 || h <= 0) return;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [lat, lon] of coords) {
      const wp = latLonToWorld(lat, lon);
      if (wp.x < minX) minX = wp.x;
      if (wp.x > maxX) maxX = wp.x;
      if (wp.y < minY) minY = wp.y;
      if (wp.y > maxY) maxY = wp.y;
    }
    const availW = Math.max(120, w - padX * 2);
    const availH = Math.max(100, h - padTop - padBottom);
    const spanX = Math.max(0.002, maxX - minX);
    const spanY = Math.max(0.002, maxY - minY);
    const scaleNeeded = Math.min(availW / spanX, availH / spanY);
    const zoom = Math.max(3.2, Math.min(9.5, Math.log2(scaleNeeded / 256)));

    const centerWx = (minX + maxX) / 2;
    const yShiftPx = (padBottom - padTop) / 2;
    const worldSize = 256 * Math.pow(2, zoom);
    const centerWy = (minY + maxY) / 2 + yShiftPx / worldSize;
    const ll = worldToLatLon(centerWx, centerWy);

    cam.targetLat = ll.lat;
    cam.targetLon = ll.lon;
    cam.targetZoom = zoom;
  }

  function setMode(mode) {
    cam.mode = mode;
    onModeChange(mode);
  }

  function fitOverview() {
    const rect = canvas.getBoundingClientRect();
    setMode('overview');
    fitBounds(HUB_NODES.map((h) => [h.lat, h.lon]), rect.width, rect.height, 78, 66, 60);
  }

  function focusSelected() {
    const spec = state.data?.markets?.[state.selectedSymbolId];
    if (!spec) return;
    const rect = canvas.getBoundingClientRect();
    setMode('focus');
    const pts = spec.waypoints?.length ? spec.waypoints : [spec.originCoord, spec.destCoord];
    fitBounds(pts, rect.width, rect.height, 84, 72, 90);
  }

  function zoomBy(delta) {
    setMode('manual');
    cam.targetZoom = Math.max(3.0, Math.min(10.5, cam.targetZoom + delta));
  }

  function getCorridorScreenPts(spec, w, h) {
    const coords = spec.waypoints?.length ? spec.waypoints : [spec.originCoord, spec.destCoord];
    return coords.map(([lat, lon]) => projectMercator(lat, lon, w, h));
  }

  function draw(now) {
    const { ctx, w, h } = setupCanvas(canvas);
    if (!cam.initialized && w > 100) {
      cam.initialized = true;
      fitOverview();
      cam.lat = cam.targetLat;
      cam.lon = cam.targetLon;
      cam.zoom = cam.targetZoom;
    }

    ctx.clearRect(0, 0, w, h);

    // 1) Ocean radial backdrop
    const oceanGrad = ctx.createRadialGradient(w * 0.5, h * 0.5, 20, w * 0.5, h * 0.5, Math.max(w, h) * 0.7);
    oceanGrad.addColorStop(0, '#07101f');
    oceanGrad.addColorStop(1, '#03060d');
    ctx.fillStyle = oceanGrad;
    ctx.fillRect(0, 0, w, h);

    // 2) Subtle graticule
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.04)';
    ctx.lineWidth = 1;
    for (let lon = 20; lon <= 64; lon += 4) {
      const p = projectMercator(30, lon, w, h);
      if (p.x >= 0 && p.x <= w) {
        ctx.beginPath();
        ctx.moveTo(p.x, 0);
        ctx.lineTo(p.x, h);
        ctx.stroke();
      }
    }
    for (let lat = 12; lat <= 38; lat += 4) {
      const p = projectMercator(lat, 40, w, h);
      if (p.y >= 0 && p.y <= h) {
        ctx.beginPath();
        ctx.moveTo(0, p.y);
        ctx.lineTo(w, p.y);
        ctx.stroke();
      }
    }

    // 3) Vector Countries
    for (const c of LAND_COUNTRIES) {
      ctx.beginPath();
      for (let i = 0; i < c.poly.length; i++) {
        const pt = projectMercator(c.poly[i][0], c.poly[i][1], w, h);
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.closePath();
      ctx.fillStyle = c.core ? '#0e192d' : '#09111f';
      ctx.fill();
      ctx.strokeStyle = c.core ? 'rgba(56, 189, 248, 0.28)' : 'rgba(148, 163, 184, 0.14)';
      ctx.lineWidth = c.core ? 1.3 : 0.9;
      ctx.stroke();

      if (c.labelPos) {
        const lp = projectMercator(c.labelPos[0], c.labelPos[1], w, h);
        ctx.font = c.core ? '700 10px monospace' : '600 8.5px monospace';
        ctx.fillStyle = c.core ? 'rgba(148, 163, 184, 0.28)' : 'rgba(148, 163, 184, 0.16)';
        ctx.fillText(c.name, lp.x - c.name.length * 3, lp.y);
      }
    }

    // 4) Nile & Suez Canal
    for (const wf of WATER_FEATURES) {
      ctx.beginPath();
      wf.forEach(([lat, lon], idx) => {
        const p = projectMercator(lat, lon, w, h);
        if (idx === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
      ctx.lineWidth = 1.6;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
    }

    // 5) Regional Background Highways
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    for (const hw of REGIONAL_HIGHWAYS) {
      ctx.beginPath();
      hw.forEach(([lat, lon], idx) => {
        const p = projectMercator(lat, lon, w, h);
        if (idx === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();
    }

    // 6) Sea Labels
    ctx.font = '600 9px monospace';
    ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
    for (const sl of SEA_LABELS) {
      const pt = projectMercator(sl.lat, sl.lon, w, h);
      ctx.fillText(sl.text, pt.x - sl.text.length * 2.7, pt.y);
    }

    // 7) Zoom-aware Reference Cities
    for (const city of CONTEXT_CITIES) {
      if (cam.zoom < city.minZoom) continue;
      const pt = projectMercator(city.lat, city.lon, w, h);
      if (pt.x < 10 || pt.x > w - 10 || pt.y < 55 || pt.y > h - 35) continue;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 1.9, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(148, 163, 184, 0.45)';
      ctx.fill();
      ctx.font = '500 8.5px sans-serif';
      ctx.fillStyle = 'rgba(148, 163, 184, 0.52)';
      ctx.fillText(city.name, pt.x + 5, pt.y + 3);
    }

    // 8) Active Freight Highway Corridors
    const markets = state.data?.markets || [];
    for (let i = 0; i < markets.length; i++) {
      const spec = markets[i];
      const isSel = i === state.selectedSymbolId;
      const pts = getCorridorScreenPts(spec, w, h);
      if (pts.length < 2) continue;

      if (isSel) {
        ctx.beginPath();
        pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.24)';
        ctx.lineWidth = 10;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.stroke();
      }

      ctx.beginPath();
      pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.strokeStyle = isSel ? 'rgba(56, 189, 248, 0.45)' : 'rgba(148, 163, 184, 0.25)';
      ctx.lineWidth = isSel ? 3 : 1.5;
      ctx.lineJoin = 'round';
      ctx.stroke();

      ctx.beginPath();
      pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.setLineDash(isSel ? [9, 7] : [4, 7]);
      ctx.lineDashOffset = -state.dashPhase;
      ctx.strokeStyle = isSel ? '#38bdf8' : 'rgba(148, 163, 184, 0.48)';
      ctx.lineWidth = isSel ? 2.2 : 1.2;
      ctx.stroke();
      ctx.setLineDash([]);

      const mid = evalPolyline(pts, 0.5);
      const pillText = `${spec.originCode}→${spec.destCode} • ${spec.distanceKm}km`;
      ctx.font = isSel ? '700 10px monospace' : '600 9px monospace';
      const tw = ctx.measureText(pillText).width + 10;
      ctx.fillStyle = isSel ? 'rgba(8, 15, 28, 0.88)' : 'rgba(8, 15, 28, 0.65)';
      ctx.strokeStyle = isSel ? 'rgba(56, 189, 248, 0.55)' : 'rgba(148, 163, 184, 0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(mid.x - tw / 2, mid.y - 24, tw, 16, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = isSel ? '#bae6fd' : '#94a3b8';
      ctx.fillText(pillText, mid.x - tw / 2 + 5, mid.y - 12);
    }

    // 9) Radar Pulses
    for (const p of state.pulses) {
      const pt = projectMercator(p.lat, p.lon, w, h);
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, p.radius, 0, Math.PI * 2);
      ctx.strokeStyle = p.color;
      ctx.globalAlpha = Math.max(0, p.alpha);
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // 10) Hub Port Beacons
    const beaconPulse = (Math.sin(now / 350) + 1) * 0.5;
    for (const hub of HUB_NODES) {
      const pt = projectMercator(hub.lat, hub.lon, w, h);
      const active = hub.symbolId === state.selectedSymbolId;

      if (active) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 8 + beaconPulse * 4, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.42)';
        ctx.lineWidth = 1.3;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(pt.x, pt.y, active ? 5.2 : 3.8, 0, Math.PI * 2);
      ctx.fillStyle = active ? '#38bdf8' : '#94a3b8';
      ctx.fill();
      ctx.strokeStyle = '#04070d';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.font = active ? '700 10px monospace' : '600 9.5px monospace';
      const lw = ctx.measureText(hub.code).width + 8;
      const lx = pt.x + hub.dx;
      const ly = pt.y + hub.dy;
      ctx.fillStyle = 'rgba(4, 7, 13, 0.82)';
      ctx.beginPath();
      ctx.roundRect(lx - 4, ly - 10, lw, 14, 3);
      ctx.fill();
      ctx.fillStyle = active ? '#f8fafc' : '#cbd5e1';
      ctx.fillText(hub.code, lx, ly);
    }

    // 11) Animated Dispatched Trucks
    for (const tr of state.activeTrucks) {
      const spec = markets[tr.symbolId];
      if (!spec) continue;
      const pts = getCorridorScreenPts(spec, w, h);
      const pos = evalPolyline(pts, tr.progress);
      const prevPos = evalPolyline(pts, Math.max(0, tr.progress - 0.08));
      const color = tr.aggressorSide === 0 ? '#10b981' : '#f59e0b';
      const isSel = tr.symbolId === state.selectedSymbolId;

      const grad = ctx.createLinearGradient(prevPos.x, prevPos.y, pos.x, pos.y);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, color);
      ctx.beginPath();
      ctx.moveTo(prevPos.x, prevPos.y);
      ctx.lineTo(pos.x, pos.y);
      ctx.strokeStyle = grad;
      ctx.lineWidth = isSel ? 3.2 : 2;
      ctx.stroke();

      ctx.save();
      ctx.translate(pos.x, pos.y);
      ctx.rotate(pos.angle);
      ctx.fillStyle = color;
      ctx.shadowColor = color;
      ctx.shadowBlur = isSel ? 12 : 5;
      ctx.beginPath();
      ctx.moveTo(7.5, 0);
      ctx.lineTo(-5, -4.2);
      ctx.lineTo(-3, 0);
      ctx.lineTo(-5, 4.2);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      if (isSel) {
        ctx.font = '700 9.5px monospace';
        ctx.fillStyle = color;
        ctx.fillText(`${tr.qty}T`, pos.x + 9, pos.y - 6);
      }
    }

    // 12) Floating Dispatch Callouts
    for (const co of state.callouts) {
      const pt = projectMercator(co.lat, co.lon, w, h);
      const rise = (1 - co.life) * 26;
      ctx.globalAlpha = Math.max(0, co.life);
      ctx.font = '700 10px monospace';
      ctx.fillStyle = co.color;
      ctx.fillText(co.text, pt.x - 16, pt.y - 16 - rise);
      ctx.globalAlpha = 1;
    }

    // 13) Hub Tooltip
    if (state.hoveredHub) {
      const pt = projectMercator(state.hoveredHub.lat, state.hoveredHub.lon, w, h);
      ctx.font = '600 10.5px sans-serif';
      const label = `${state.hoveredHub.name} (${state.hoveredHub.code})`;
      const tw = ctx.measureText(label).width + 14;
      ctx.fillStyle = 'rgba(4, 7, 13, 0.92)';
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(pt.x - tw / 2, pt.y - 32, tw, 20, 5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#f1f5f9';
      ctx.fillText(label, pt.x - tw / 2 + 7, pt.y - 19);
    }
  }

  // Pan / Zoom / Click handlers
  let dragState = null;
  canvas.addEventListener('mousedown', (e) => {
    dragState = { startX: e.clientX, startY: e.clientY, lastX: e.clientX, lastY: e.clientY, moved: false };
    canvas.classList.add('dragging');
  });

  window.addEventListener('mousemove', (e) => {
    if (!dragState) return;
    const dx = e.clientX - dragState.lastX;
    const dy = e.clientY - dragState.lastY;
    if (Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY) > 4) {
      dragState.moved = true;
      setMode('manual');
    }
    dragState.lastX = e.clientX;
    dragState.lastY = e.clientY;

    const worldSize = 256 * Math.pow(2, cam.zoom);
    const cW = latLonToWorld(cam.targetLat, cam.targetLon);
    const nextLl = worldToLatLon(cW.x - dx / worldSize, cW.y - dy / worldSize);
    cam.targetLat = Math.max(10, Math.min(40, nextLl.lat));
    cam.targetLon = Math.max(15, Math.min(68, nextLl.lon));
    cam.lat = cam.targetLat;
    cam.lon = cam.targetLon;
  });

  window.addEventListener('mouseup', () => {
    if (dragState) {
      canvas.classList.remove('dragging');
      setTimeout(() => { dragState = null; }, 0);
    }
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      const oldWorldSize = 256 * Math.pow(2, cam.targetZoom);
      const oldCenter = latLonToWorld(cam.targetLat, cam.targetLon);
      const cursorWx = oldCenter.x + (mx - rect.width / 2) / oldWorldSize;
      const cursorWy = oldCenter.y + (my - rect.height / 2) / oldWorldSize;

      const nextZoom = Math.max(3.0, Math.min(10.5, cam.targetZoom + (e.deltaY < 0 ? 0.45 : -0.45)));
      const newWorldSize = 256 * Math.pow(2, nextZoom);
      const nextLl = worldToLatLon(
        cursorWx - (mx - rect.width / 2) / newWorldSize,
        cursorWy - (my - rect.height / 2) / newWorldSize,
      );

      setMode('manual');
      cam.targetZoom = nextZoom;
      cam.targetLat = Math.max(10, Math.min(40, nextLl.lat));
      cam.targetLon = Math.max(15, Math.min(68, nextLl.lon));
    },
    { passive: false },
  );

  canvas.addEventListener('mousemove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    let found = null;
    for (const hub of HUB_NODES) {
      const pt = projectMercator(hub.lat, hub.lon, rect.width, rect.height);
      if (Math.hypot(pt.x - mx, pt.y - my) < 16) {
        found = hub;
        break;
      }
    }
    state.hoveredHub = found;
  });

  canvas.addEventListener('mouseleave', () => {
    state.hoveredHub = null;
  });

  canvas.addEventListener('click', (e) => {
    if ((dragState && dragState.moved) || !state.data?.markets) return;
    const rect = canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;

    let bestSym = state.selectedSymbolId;
    let bestDist = Infinity;
    for (const spec of state.data.markets) {
      const pts = getCorridorScreenPts(spec, rect.width, rect.height);
      for (let t = 0; t <= 1.001; t += 0.1) {
        const pt = evalPolyline(pts, t);
        const d = Math.hypot(pt.x - cx, pt.y - cy);
        if (d < bestDist) {
          bestDist = d;
          bestSym = spec.id;
        }
      }
    }
    if (bestDist < 55) onSelectCorridor(bestSym);
  });

  let lastAnimTime = performance.now();
  function tick(now) {
    const dt = Math.min(0.1, (now - lastAnimTime) / 1000);
    lastAnimTime = now;
    state.dashPhase = (state.dashPhase + dt * 32) % 1000;

    const lerp = 1 - Math.exp(-dt * 9);
    cam.lat += (cam.targetLat - cam.lat) * lerp;
    cam.lon += (cam.targetLon - cam.lon) * lerp;
    cam.zoom += (cam.targetZoom - cam.zoom) * lerp;

    for (let i = state.activeTrucks.length - 1; i >= 0; i--) {
      state.activeTrucks[i].progress += state.activeTrucks[i].speed * dt;
      if (state.activeTrucks[i].progress >= 1) state.activeTrucks.splice(i, 1);
    }
    for (let i = state.pulses.length - 1; i >= 0; i--) {
      state.pulses[i].radius += dt * 42;
      state.pulses[i].alpha -= dt * 0.85;
      if (state.pulses[i].alpha <= 0) state.pulses.splice(i, 1);
    }
    for (let i = state.callouts.length - 1; i >= 0; i--) {
      state.callouts[i].life -= dt * 0.65;
      if (state.callouts[i].life <= 0) state.callouts.splice(i, 1);
    }

    draw(now);
    requestAnimationFrame(tick);
  }

  return {
    start() {
      requestAnimationFrame(tick);
    },
    fitOverview,
    focusSelected,
    zoomBy,
    onResize() {
      if (cam.mode === 'overview') fitOverview();
      else if (cam.mode === 'focus') focusSelected();
    },
    onCorridorChange() {
      if (cam.mode === 'focus') focusSelected();
    },
  };
}
