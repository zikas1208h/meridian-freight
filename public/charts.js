// Canvas Charts for Meridian Freight (Depth Curve, Trade Tape, Latency Histogram)

export function setupCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(80, Math.floor(rect.width));
  const h = Math.max(60, Math.floor(rect.height));
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function fmtUsdCompact(cents) {
  if (cents === null || cents === undefined) return '--';
  return '$' + Math.round(cents / 100).toLocaleString('en-US');
}

function fmtPerKm(cents, distanceKm) {
  if (!cents || !distanceKm) return '--';
  return '$' + (cents / 100 / distanceKm).toFixed(2);
}

function fmtNum(n) {
  if (n === null || n === undefined) return '--';
  return Number(n).toLocaleString('en-US');
}

export function drawDepthChart(canvas, snap, spec, depthHoverX, onHoverReadout) {
  if (!canvas || !snap) return;
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);

  const padL = 42;
  const padR = 12;
  const padT = 12;
  const padB = 20;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const bidsAsc = [...snap.bids].reverse();
  const asksAsc = snap.asks;
  if (bidsAsc.length === 0 && asksAsc.length === 0) return;

  const minPrice = bidsAsc.length ? bidsAsc[0].price : asksAsc[0].price;
  const maxPrice = asksAsc.length ? asksAsc[asksAsc.length - 1].price : bidsAsc[bidsAsc.length - 1].price;
  const spanPrice = Math.max(1, maxPrice - minPrice);
  const maxCum = Math.max(
    bidsAsc.length ? bidsAsc[0].cumulativeQty : 1,
    asksAsc.length ? asksAsc[asksAsc.length - 1].cumulativeQty : 1,
    1,
  );

  const xOf = (p) => padL + ((p - minPrice) / spanPrice) * plotW;
  const yOf = (q) => padT + plotH - (q / maxCum) * plotH;

  ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
  ctx.font = '9.5px monospace';
  ctx.fillStyle = '#64748b';
  for (let i = 0; i <= 3; i++) {
    const y = padT + (plotH * i) / 3;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    ctx.fillText(String(Math.round(maxCum * (1 - i / 3))), 6, y + 3);
  }

  if (bidsAsc.length > 0) {
    ctx.beginPath();
    ctx.moveTo(xOf(bidsAsc[0].price), padT + plotH);
    for (let i = 0; i < bidsAsc.length; i++) {
      const x = xOf(bidsAsc[i].price);
      const y = yOf(bidsAsc[i].cumulativeQty);
      if (i > 0) ctx.lineTo(x, yOf(bidsAsc[i - 1].cumulativeQty));
      ctx.lineTo(x, y);
    }
    ctx.lineTo(xOf(bidsAsc[bidsAsc.length - 1].price), padT + plotH);
    ctx.closePath();
    const gBid = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    gBid.addColorStop(0, 'rgba(16, 185, 129, 0.35)');
    gBid.addColorStop(1, 'rgba(16, 185, 129, 0.03)');
    ctx.fillStyle = gBid;
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < bidsAsc.length; i++) {
      const x = xOf(bidsAsc[i].price);
      const y = yOf(bidsAsc[i].cumulativeQty);
      if (i === 0) ctx.moveTo(x, y);
      else {
        ctx.lineTo(x, yOf(bidsAsc[i - 1].cumulativeQty));
        ctx.lineTo(x, y);
      }
    }
    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  if (asksAsc.length > 0) {
    ctx.beginPath();
    ctx.moveTo(xOf(asksAsc[0].price), padT + plotH);
    for (let i = 0; i < asksAsc.length; i++) {
      const x = xOf(asksAsc[i].price);
      const y = yOf(asksAsc[i].cumulativeQty);
      if (i > 0) ctx.lineTo(x, yOf(asksAsc[i - 1].cumulativeQty));
      ctx.lineTo(x, y);
    }
    ctx.lineTo(xOf(asksAsc[asksAsc.length - 1].price), padT + plotH);
    ctx.closePath();
    const gAsk = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    gAsk.addColorStop(0, 'rgba(239, 68, 68, 0.35)');
    gAsk.addColorStop(1, 'rgba(239, 68, 68, 0.03)');
    ctx.fillStyle = gAsk;
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < asksAsc.length; i++) {
      const x = xOf(asksAsc[i].price);
      const y = yOf(asksAsc[i].cumulativeQty);
      if (i === 0) ctx.moveTo(x, y);
      else {
        ctx.lineTo(x, yOf(asksAsc[i - 1].cumulativeQty));
        ctx.lineTo(x, y);
      }
    }
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  ctx.fillStyle = '#94a3b8';
  ctx.fillText(fmtUsdCompact(minPrice), padL, h - 5);
  ctx.fillText(fmtUsdCompact(maxPrice), w - padR - 46, h - 5);

  if (depthHoverX !== null && depthHoverX >= padL && depthHoverX <= w - padR) {
    const hx = depthHoverX;
    const hoverPrice = Math.round(minPrice + ((hx - padL) / plotW) * spanPrice);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(hx, padT);
    ctx.lineTo(hx, padT + plotH);
    ctx.stroke();
    ctx.setLineDash([]);

    let nearestCum = 0;
    let label = 'SPREAD';
    if (snap.bestBid !== null && hoverPrice <= snap.bestBid) {
      label = 'SHIPPERS';
      const found = snap.bids.find((b) => b.price <= hoverPrice);
      nearestCum = found ? found.cumulativeQty : 0;
    } else if (snap.bestAsk !== null && hoverPrice >= snap.bestAsk) {
      label = 'CARRIERS';
      const found = [...snap.asks].reverse().find((a) => a.price <= hoverPrice);
      nearestCum = found ? found.cumulativeQty : 0;
    }
    onHoverReadout(
      `${label}: ${fmtUsdCompact(hoverPrice)} (${fmtPerKm(hoverPrice, spec.distanceKm)}/km) • ${fmtNum(nearestCum)}T`,
    );
  }
}

export function drawTradeChart(canvas, trades, spec, onLatestReadout) {
  if (!canvas) return;
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);

  const ordered = [...trades].reverse();
  if (ordered.length < 2) return;

  const padL = 50;
  const padR = 12;
  const padT = 12;
  const padB = 18;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  let minP = Infinity;
  let maxP = -Infinity;
  let maxQty = 1;
  for (const t of ordered) {
    if (t.price < minP) minP = t.price;
    if (t.price > maxP) maxP = t.price;
    if (t.qty > maxQty) maxQty = t.qty;
  }
  if (minP === maxP) {
    minP -= spec.tickSize * 2;
    maxP += spec.tickSize * 2;
  }

  const xOf = (i) => padL + (i / (ordered.length - 1)) * plotW;
  const yOf = (p) => padT + plotH - ((p - minP) / (maxP - minP)) * plotH;

  ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
  ctx.font = '9.5px monospace';
  ctx.fillStyle = '#64748b';
  for (let i = 0; i <= 3; i++) {
    const y = padT + (plotH * i) / 3;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    ctx.fillText(fmtUsdCompact(Math.round(maxP - ((maxP - minP) * i) / 3)), 6, y + 3);
  }

  const barW = Math.max(3, plotW / ordered.length - 2);
  for (let i = 0; i < ordered.length; i++) {
    const t = ordered[i];
    const bh = (t.qty / maxQty) * (plotH * 0.28);
    ctx.fillStyle = t.aggressorSide === 0 ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)';
    ctx.fillRect(xOf(i) - barW / 2, padT + plotH - bh, barW, bh);
  }

  ctx.beginPath();
  ctx.moveTo(xOf(0), padT + plotH);
  for (let i = 0; i < ordered.length; i++) {
    ctx.lineTo(xOf(i), yOf(ordered[i].price));
  }
  ctx.lineTo(xOf(ordered.length - 1), padT + plotH);
  ctx.closePath();
  const gLine = ctx.createLinearGradient(0, padT, 0, padT + plotH);
  gLine.addColorStop(0, 'rgba(56, 189, 248, 0.25)');
  gLine.addColorStop(1, 'rgba(56, 189, 248, 0.0)');
  ctx.fillStyle = gLine;
  ctx.fill();

  ctx.beginPath();
  for (let i = 0; i < ordered.length; i++) {
    const x = xOf(i);
    const y = yOf(ordered[i].price);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2;
  ctx.stroke();

  const latest = ordered[ordered.length - 1];
  onLatestReadout(`Last: ${fmtUsdCompact(latest.price)} × ${latest.qty}T`);
}

export function drawLatencyChart(canvas, lat) {
  if (!canvas || !lat) return;
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);

  const buckets = lat.buckets || [];
  if (buckets.length === 0) return;

  const padL = 8;
  const padR = 8;
  const padT = 10;
  const padB = 18;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxCount = Math.max(1, ...buckets.map((b) => b.count));
  const step = plotW / buckets.length;
  const barW = Math.max(7, step - 4);

  ctx.font = '8.5px monospace';
  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i];
    const x = padL + i * step + (step - barW) / 2;
    const bh = (b.count / maxCount) * plotH;
    const y = padT + plotH - bh;
    ctx.fillStyle = i <= 5 ? '#10b981' : i <= 8 ? '#38bdf8' : '#f59e0b';
    ctx.fillRect(x, y, barW, Math.max(1, bh));
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(b.label.replace('≤', ''), x, h - 5);
  }
}
