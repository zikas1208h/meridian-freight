// Meridian Freight — Spatial Control Tower Orchestrator
import { drawDepthChart, drawLatencyChart, drawTradeChart } from './charts.js';
import { createMapController } from './mapRenderer.js';

const state = {
  selectedSymbolId: 0,
  selectedSide: 0,
  selectedOrderType: 0,
  engineStatus: 'STARTING',
  data: null,
  recoveryProof: null,
  crashSnapshot: null,
  depthHoverX: null,
  lastSeenTradeId: [0, 0, 0],
  activeTrucks: [],
  pulses: [],
  callouts: [],
  dashPhase: 0,
  lastDispatchText: 'Monitoring MENA strategic freight lanes…',
  hoveredHub: null,
};

const $ = (id) => document.getElementById(id);

function fmtUsd(cents) {
  if (cents === null || cents === undefined) return '--';
  return '$' + (cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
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

function fmtUs(ns) {
  if (!ns) return '0 µs';
  const us = ns / 1000;
  if (us < 10) return `${us.toFixed(2)} µs`;
  if (us < 1000) return `${us.toFixed(1)} µs`;
  return `${(us / 1000).toFixed(2)} ms`;
}

function shortHash(h) {
  if (!h) return '--------';
  return h.slice(0, 14) + '…' + h.slice(-6);
}

function fmtTime(ts) {
  return new Date(ts).toTimeString().slice(0, 8);
}

async function api(path, method = 'GET', body = undefined) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}

function ingestNewDispatches(data) {
  if (!data || !data.recentTradesBySymbol) return;
  const markets = data.markets || [];

  for (let sId = 0; sId < markets.length; sId++) {
    const trades = data.recentTradesBySymbol[sId] || [];
    if (trades.length === 0) continue;

    const isInitial = state.lastSeenTradeId[sId] === 0;
    let maxSeen = state.lastSeenTradeId[sId];
    const toSpawn = [];

    for (let i = 0; i < trades.length; i++) {
      const t = trades[i];
      if (t.tradeId > state.lastSeenTradeId[sId]) {
        if (t.tradeId > maxSeen) maxSeen = t.tradeId;
        toSpawn.push(t);
        if (isInitial && toSpawn.length >= 2) break;
        if (!isInitial && toSpawn.length >= 4) break;
      }
    }
    state.lastSeenTradeId[sId] = maxSeen;

    for (let i = 0; i < toSpawn.length; i++) {
      const t = toSpawn[i];
      const spec = markets[sId];
      const color = t.aggressorSide === 0 ? '#10b981' : '#f59e0b';
      state.activeTrucks.push({
        symbolId: sId,
        qty: t.qty,
        price: t.price,
        aggressorSide: t.aggressorSide,
        progress: isInitial ? 0.22 + i * 0.36 : 0.0,
        speed: 0.13 + Math.random() * 0.05,
      });
      if (spec) {
        state.pulses.push({
          lat: spec.originCoord[0],
          lon: spec.originCoord[1],
          color,
          radius: 4,
          alpha: 0.95,
        });
        if (!isInitial && state.callouts.length < 6) {
          state.callouts.push({
            lat: spec.originCoord[0],
            lon: spec.originCoord[1],
            text: `+${t.qty}T @ ${fmtUsdCompact(t.price)}`,
            color,
            life: 1.0,
          });
        }
        if (sId === state.selectedSymbolId) {
          const who = t.aggressorSide === 0 ? 'SHIPPER' : 'CARRIER';
          state.lastDispatchText =
            `DISPATCH #${t.tradeId}: ${t.qty}× ${spec.unit} @ ${fmtUsdCompact(t.price)} (${who})`;
        }
      }
    }
  }

  if (state.activeTrucks.length > 36) {
    state.activeTrucks.splice(0, state.activeTrucks.length - 36);
  }
}

function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws`);

  ws.onmessage = (evt) => {
    try {
      const msg = JSON.parse(evt.data);
      if (msg.type === 'INIT' || msg.type === 'SNAPSHOT') {
        state.engineStatus = msg.payload.status || state.engineStatus;
        if (msg.payload.state) {
          state.data = msg.payload.state;
          ingestNewDispatches(state.data);
        }
        if (msg.payload.recoveryProof) state.recoveryProof = msg.payload.recoveryProof;
        if (msg.payload.crashSnapshot) state.crashSnapshot = msg.payload.crashSnapshot;
        renderAll();
      } else if (msg.type === 'ENGINE_CRASHED') {
        state.engineStatus = 'CRASHED';
        state.crashSnapshot = msg.payload.crashSnapshot;
        renderAll();
      } else if (msg.type === 'ENGINE_RECOVERING') {
        state.engineStatus = 'RECOVERING';
        renderStatus();
      } else if (msg.type === 'ENGINE_RECOVERED') {
        state.engineStatus = 'ONLINE';
        state.recoveryProof = msg.payload.proof;
        state.crashSnapshot = null;
        if (msg.payload.state) {
          state.data = msg.payload.state;
          ingestNewDispatches(state.data);
        }
        renderAll();
      } else if (msg.type === 'ENGINE_ONLINE') {
        state.engineStatus = 'ONLINE';
        if (msg.payload.state) {
          state.data = msg.payload.state;
          ingestNewDispatches(state.data);
        }
        renderAll();
      }
    } catch {
      // ignore malformed frames
    }
  };
  ws.onclose = () => setTimeout(connectWs, 1000);
}

function renderStatus() {
  const badge = $('engineStatusBadge');
  const txt = $('engineStatusText');
  badge.className = 'status-chip';

  if (state.engineStatus === 'ONLINE') {
    badge.classList.add('online');
    txt.textContent = 'ONLINE';
    $('btnKillOnly').disabled = false;
    $('btnKillAndReplay').disabled = false;
    $('btnRecoverOnly').disabled = true;
    $('btnTakeSnapshot').disabled = false;
  } else if (state.engineStatus === 'CRASHED') {
    badge.classList.add('crashed');
    txt.textContent = 'CRASHED (SIGKILL)';
    $('btnKillOnly').disabled = true;
    $('btnKillAndReplay').disabled = true;
    $('btnRecoverOnly').disabled = false;
    $('btnTakeSnapshot').disabled = true;
  } else {
    badge.classList.add('recovering');
    txt.textContent = state.engineStatus;
    $('btnKillOnly').disabled = true;
    $('btnRecoverOnly').disabled = true;
    $('btnTakeSnapshot').disabled = true;
  }
}

function updateTenderPerKm() {
  if (!state.data) return;
  const spec = state.data.markets[state.selectedSymbolId];
  const valDollars = Number($('orderPrice').value);
  if (spec && valDollars > 0) {
    $('tenderRatePerKm').textContent = `${fmtPerKm(valDollars * 100, spec.distanceKm)}/km`;
  } else {
    $('tenderRatePerKm').textContent = '--/km';
  }
}

function renderAll() {
  renderStatus();
  if (!state.data) return;

  const { markets, snapshots, recentTradesBySymbol, userOrders, telemetry, simulatorEnabled } =
    state.data;
  const spec = markets[state.selectedSymbolId] || markets[0];
  const snap = snapshots[state.selectedSymbolId] || snapshots[0];
  const trades = recentTradesBySymbol[state.selectedSymbolId] || [];

  $('toggleSim').checked = Boolean(simulatorEnabled);

  for (let i = 0; i < markets.length; i++) {
    const s = snapshots[i];
    const m = markets[i];
    if (!s || !m) continue;
    const rateCents = s.lastPrice ?? s.midPrice ?? m.basePriceTicks;
    const rEl = $(`tabRate${i}`);
    const kmEl = $(`tabPerKm${i}`);
    if (rEl) rEl.textContent = fmtUsdCompact(rateCents);
    if (kmEl) kmEl.textContent = `${fmtPerKm(rateCents, m.distanceKm)}/km • ${m.equipment.split(' ')[0]}`;
  }

  $('hdrSeq').textContent = fmtNum(telemetry.seq);
  $('hdrHash').textContent = telemetry.stateHash.slice(0, 10);
  $('hdrHash').title = telemetry.stateHash;

  const spotCents = snap.lastPrice ?? snap.midPrice ?? spec.basePriceTicks;
  $('kpiSpotRate').textContent = fmtUsd(spotCents);
  $('kpiRatePerKm').textContent = `${fmtPerKm(spotCents, spec.distanceKm)}/km`;
  $('kpiSpread').textContent =
    snap.spread !== null ? `${fmtUsdCompact(snap.spread)} (${snap.spreadBps} bps)` : '--';
  $('kpiThroughput').textContent = `${fmtNum(telemetry.ordersPerSec)} ops/s`;
  $('kpiP99').textContent = fmtUs(telemetry.latency.p99Ns);

  const trucksOnLane = state.activeTrucks.filter((t) => t.symbolId === spec.id).length;
  $('hudLaneTitle').textContent = `${spec.originCode} → ${spec.destCode} • ${spec.equipment}`;
  $('hudLaneMeta').textContent =
    `${spec.distanceKm} km • Dispatched: ${fmtNum(snap.totalVolumeLots)} loads • En-route: ${trucksOnLane}`;
  $('hudLastDispatch').textContent = state.lastDispatchText;

  $('qtyUnitLabel').textContent = spec.unit;
  const priceInput = $('orderPrice');
  if (!priceInput.value && snap.midPrice) {
    priceInput.value = (snap.midPrice / 100).toFixed(2);
  }
  updateTenderPerKm();

  const mySymOrders = (userOrders || []).filter((o) => o.symbolId === spec.id);
  $('myOrderCount').textContent = String(mySymOrders.length);
  const myBody = $('myOrdersBody');
  if (mySymOrders.length === 0) {
    myBody.innerHTML = '<tr><td colspan="5" class="empty-cell">No active tenders for Desk #9001</td></tr>';
  } else {
    myBody.innerHTML = mySymOrders
      .slice(0, 20)
      .map(
        (o) => `<tr>
          <td>#${o.orderId}</td>
          <td class="${o.side === 0 ? 'side-buy' : 'side-sell'}">${o.side === 0 ? 'LOAD' : 'TRUCK'}</td>
          <td>${fmtUsdCompact(o.price)}</td>
          <td>${o.remainingQty}/${o.originalQty}</td>
          <td>
            <div class="row-actions">
              ${
                o.remainingQty > 1
                  ? `<button class="tiny-mod" data-reduce-id="${o.orderId}" data-symbol-id="${o.symbolId}" data-price="${o.price}" data-next-qty="${o.remainingQty - 1}" title="O(1) FIFO-preserving qty reduce">-1T</button>`
                  : ''
              }
              <button class="tiny-cancel" data-cancel-id="${o.orderId}" data-symbol-id="${o.symbolId}">Cancel</button>
            </div>
          </td>
        </tr>`,
      )
      .join('');
  }

  renderLadder(snap, spec);

  $('tradeCountTag').textContent = fmtNum(snap.tradeCount);
  $('tradesBody').innerHTML = trades
    .slice(0, 35)
    .map(
      (t) => `<tr>
        <td>${fmtTime(t.timestamp)}</td>
        <td class="${t.aggressorSide === 0 ? 'side-buy' : 'side-sell'}">${t.aggressorSide === 0 ? 'SHIPPER' : 'CARRIER'}</td>
        <td>${fmtUsdCompact(t.price)}</td>
        <td>${fmtNum(t.qty)}</td>
      </tr>`,
    )
    .join('');

  const rb = telemetry.ringBuffer;
  $('rbCapLabel').textContent = `${fmtNum(rb.capacity)} SLOTS`;
  $('rbWriteSeq').textContent = fmtNum(rb.writeSeq);
  $('rbWalSeq').textContent = fmtNum(rb.walSeq);
  $('rbMatchSeq').textContent = fmtNum(rb.matchSeq);
  $('rbPubSeq').textContent = fmtNum(rb.publishSeq);
  $('rbHwm').textContent = fmtNum(rb.highWaterMark);
  $('rbBackpressure').textContent = fmtNum(rb.backpressureCount);
  $('kpiOpenOrders').textContent = fmtNum(telemetry.totalOpenOrders);

  const lat = telemetry.latency;
  $('latSummary').textContent = `p50: ${fmtUs(lat.p50Ns)} | p99: ${fmtUs(lat.p99Ns)} | p99.9: ${fmtUs(lat.p999Ns)}`;

  renderWalBar(telemetry);
  drawDepthChart($('depthCanvas'), snap, spec, state.depthHoverX, (txt) => {
    $('depthHoverReadout').textContent = txt;
  });
  drawTradeChart($('tradeCanvas'), trades, spec, (txt) => {
    $('tradeChartReadout').textContent = txt;
  });
  drawLatencyChart($('latencyCanvas'), lat);
}

function renderLadder(snap, spec) {
  $('ladderBboBadge').textContent = `${fmtUsdCompact(snap.bestBid)} / ${fmtUsdCompact(snap.bestAsk)}`;
  const maxAskCum = snap.asks.length ? snap.asks[snap.asks.length - 1].cumulativeQty : 1;
  const maxBidCum = snap.bids.length ? snap.bids[snap.bids.length - 1].cumulativeQty : 1;
  const maxCum = Math.max(maxAskCum, maxBidCum, 1);

  const asksAsc = [...snap.asks].slice(0, 8).reverse();
  $('ladderAsks').innerHTML = asksAsc
    .map((lvl) => {
      const pct = Math.min(100, Math.round((lvl.cumulativeQty / maxCum) * 100));
      return `<div class="ladder-row ask" data-price-cents="${lvl.price}">
        <div class="depth-bar" style="width:${pct}%"></div>
        <span class="p">${fmtUsdCompact(lvl.price)}</span>
        <span>${fmtPerKm(lvl.price, spec.distanceKm)}</span>
        <span>${fmtNum(lvl.qty)}</span>
        <span>${fmtNum(lvl.cumulativeQty)}</span>
      </div>`;
    })
    .join('');

  $('ladderSpreadText').textContent =
    snap.spread !== null ? `SPREAD ${fmtUsdCompact(snap.spread)} (${snap.spreadBps} bps)` : 'SPREAD --';
  $('ladderMidText').textContent =
    snap.midPrice !== null ? `MID ${fmtUsdCompact(snap.midPrice)}` : 'MID --';

  $('ladderBids').innerHTML = snap.bids
    .slice(0, 8)
    .map((lvl) => {
      const pct = Math.min(100, Math.round((lvl.cumulativeQty / maxCum) * 100));
      return `<div class="ladder-row bid" data-price-cents="${lvl.price}">
        <div class="depth-bar" style="width:${pct}%"></div>
        <span class="p">${fmtUsdCompact(lvl.price)}</span>
        <span>${fmtPerKm(lvl.price, spec.distanceKm)}</span>
        <span>${fmtNum(lvl.qty)}</span>
        <span>${fmtNum(lvl.cumulativeQty)}</span>
      </div>`;
    })
    .join('');
}

function renderWalBar(telemetry) {
  const wal = telemetry.wal;
  const snapSuffix =
    wal.snapshotSeq > 0
      ? ` • SNAP @${fmtNum(wal.snapshotSeq)} (${(wal.snapshotBytes / 1024).toFixed(1)} KB)`
      : '';
  $('walSizeVal').textContent =
    `${fmtNum(wal.recordsWritten)} delta (${(wal.bytesWritten / 1024).toFixed(1)} KB)${snapSuffix}`;

  const proofBadge = $('walProofBadge');
  proofBadge.className = 'wb-proof';

  if (state.engineStatus === 'CRASHED' && state.crashSnapshot) {
    $('walStatusVal').textContent = 'ENGINE KILLED — WAL SAFE ON DISK';
    $('walPreHash').textContent = shortHash(state.crashSnapshot.preCrashHash);
    $('walPostHash').textContent = 'AWAITING REPLAY…';
    proofBadge.classList.add('crashed');
    $('walProofText').textContent = 'SIGKILL TERMINATED — CLICK REPLAY';
  } else if (state.recoveryProof) {
    const p = state.recoveryProof;
    $('walStatusVal').textContent = 'ACTIVE • CRC32 VERIFIED';
    $('walPreHash').textContent = shortHash(p.preCrashHash);
    $('walPostHash').textContent = shortHash(p.postCrashHash);
    if (p.hashMatch) {
      proofBadge.classList.add('verified');
      const snapNote = p.replayInfo.usedSnapshot ? `SNAP@${fmtNum(p.replayInfo.snapshotSeq)}+` : '';
      $('walProofText').textContent =
        `VERIFIED MATCH ✓ (${snapNote}${fmtNum(p.replayInfo.replayedCount)} delta in ${p.replayInfo.durationMs}ms)`;
    } else {
      proofBadge.classList.add('crashed');
      $('walProofText').textContent = 'HASH MISMATCH ✗';
    }
  } else {
    $('walStatusVal').textContent =
      wal.compactionCount > 0 ? `ACTIVE • COMPACTED ×${wal.compactionCount}` : 'ACTIVE • CRC32 VERIFIED';
    $('walPreHash').textContent = shortHash(telemetry.stateHash);
    $('walPostHash').textContent = 'LIVE (NO CRASH YET)';
    $('walProofText').textContent = 'READY FOR CHAOS TEST';
  }
}

// --- Map Controller ---
const mapCtrl = createMapController($('corridorMapCanvas'), state, {
  onSelectCorridor: (symbolId) => selectCorridor(symbolId),
  onModeChange: (mode) => {
    $('btnMapOverview').classList.toggle('active', mode === 'overview');
    $('btnMapFocus').classList.toggle('active', mode === 'focus');
  },
});

function selectCorridor(symbolId) {
  state.selectedSymbolId = symbolId;
  document.querySelectorAll('.corridor-pill').forEach((el) => {
    el.classList.toggle('active', Number(el.dataset.symbolId) === symbolId);
  });
  $('orderPrice').value = '';
  mapCtrl.onCorridorChange();
  renderAll();
}

$('marketTabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.corridor-pill');
  if (!btn) return;
  selectCorridor(Number(btn.dataset.symbolId));
});

$('btnMapOverview').addEventListener('click', () => mapCtrl.fitOverview());
$('btnMapFocus').addEventListener('click', () => mapCtrl.focusSelected());
$('btnMapZoomIn').addEventListener('click', () => mapCtrl.zoomBy(0.75));
$('btnMapZoomOut').addEventListener('click', () => mapCtrl.zoomBy(-0.75));

// Drawer Tabs
$('drawerTabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.dtab');
  if (!btn) return;
  const tab = btn.dataset.tab;
  document.querySelectorAll('.dtab').forEach((el) => el.classList.remove('active'));
  document.querySelectorAll('.drawer-pane').forEach((el) => el.classList.remove('active'));
  btn.classList.add('active');
  $(`pane-${tab}`).classList.add('active');
  if (tab === 'engine' && state.data) {
    setTimeout(() => drawLatencyChart($('latencyCanvas'), state.data.telemetry.latency), 20);
  }
});

// Tender Form & Ladder Actions
document.querySelectorAll('.seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.selectedSide = Number(btn.dataset.side);
    document.querySelectorAll('.seg-btn').forEach((el) => el.classList.remove('active'));
    btn.classList.add('active');
    const sub = $('btnSubmitOrder');
    sub.className = `cta-submit ${state.selectedSide === 0 ? 'buy' : 'sell'}`;
    updateSubmitText();
  });
});

$('execChips').addEventListener('click', (e) => {
  const btn = e.target.closest('.echip');
  if (!btn) return;
  state.selectedOrderType = Number(btn.dataset.type);
  document.querySelectorAll('.echip').forEach((el) => el.classList.remove('active'));
  btn.classList.add('active');
  updateSubmitText();
});

function updateSubmitText() {
  const roleLabel = state.selectedSide === 0 ? 'POST LOAD BID' : 'POST TRUCK ASK';
  const activeChip = document.querySelector('.echip.active');
  const typeText = activeChip ? activeChip.textContent : 'LIMIT';
  $('btnSubmitOrder').textContent = `${roleLabel} (${typeText})`;
}

$('orderPrice').addEventListener('input', updateTenderPerKm);

$('btnUseMid').addEventListener('click', () => {
  if (!state.data) return;
  const snap = state.data.snapshots[state.selectedSymbolId];
  if (snap?.midPrice) {
    $('orderPrice').value = (snap.midPrice / 100).toFixed(2);
    updateTenderPerKm();
  }
});

document.querySelectorAll('[data-qty-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    $('orderQty').value = btn.dataset.qtyPreset;
  });
});

document.addEventListener('click', (e) => {
  const row = e.target.closest('.ladder-row');
  if (row && row.dataset.priceCents) {
    $('orderPrice').value = (Number(row.dataset.priceCents) / 100).toFixed(2);
    updateTenderPerKm();
  }

  const modBtn = e.target.closest('[data-reduce-id]');
  if (modBtn) {
    const orderId = Number(modBtn.dataset.reduceId);
    const symbolId = Number(modBtn.dataset.symbolId);
    const price = Number(modBtn.dataset.price);
    const qty = Number(modBtn.dataset.nextQty);
    api(`/api/orders/${orderId}`, 'PATCH', { symbolId, price, qty })
      .then((res) => {
        $('orderFeedback').textContent = `Reduced #${orderId} -> ${qty}T (FIFO preserved in O(1))`;
        if (res.state) {
          state.data = res.state;
          renderAll();
        }
      })
      .catch((err) => {
        $('orderFeedback').textContent = `Modify error: ${err.message}`;
      });
  }

  const cancelBtn = e.target.closest('[data-cancel-id]');
  if (cancelBtn) {
    const orderId = Number(cancelBtn.dataset.cancelId);
    const symbolId = Number(cancelBtn.dataset.symbolId);
    api(`/api/orders/${orderId}?symbolId=${symbolId}`, 'DELETE')
      .then((res) => {
        $('orderFeedback').textContent = `Cancelled tender #${orderId} in O(1)`;
        if (res.state) {
          state.data = res.state;
          renderAll();
        }
      })
      .catch((err) => {
        $('orderFeedback').textContent = `Cancel error: ${err.message}`;
      });
  }
});

$('orderForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const priceDollars = Number($('orderPrice').value);
  const qty = Number($('orderQty').value);
  const priceTicks = Math.round(priceDollars * 100);

  try {
    const res = await api('/api/orders', 'POST', {
      clientId: 9001,
      symbolId: state.selectedSymbolId,
      side: state.selectedSide,
      orderType: state.selectedOrderType,
      price: priceTicks,
      qty,
    });
    const r = res.result;
    if (r.accepted) {
      $('orderFeedback').textContent =
        `#${r.orderId} ${r.status} • matched ${r.filledQty}T, open ${r.remainingQty}T`;
    } else {
      $('orderFeedback').textContent = `REJECTED: ${r.rejectReason}`;
    }
    if (res.state) {
      state.data = res.state;
      ingestNewDispatches(state.data);
      renderAll();
    }
  } catch (err) {
    $('orderFeedback').textContent = `Error: ${err.message}`;
  }
});

$('toggleSim').addEventListener('change', async (e) => {
  try {
    await api('/api/simulator', 'POST', { enabled: e.target.checked });
  } catch (err) {
    $('orderFeedback').textContent = `Sim error: ${err.message}`;
  }
});

async function runBurst(count) {
  const toast = $('burstResult');
  toast.classList.remove('hidden');
  toast.textContent = `Flooding ${fmtNum(count)} tenders + WAL…`;
  try {
    const res = await api('/api/burst', 'POST', {
      count,
      symbolId: state.selectedSymbolId,
    });
    toast.textContent =
      `✓ ${fmtNum(res.count)} tenders (${fmtNum(res.trades)} dispatches) in ${res.durationMs} ms → ${fmtNum(res.opsPerSec)} ops/s`;
    if (res.state) {
      state.data = res.state;
      ingestNewDispatches(state.data);
      renderAll();
    }
    setTimeout(() => toast.classList.add('hidden'), 6000);
  } catch (err) {
    toast.textContent = `Burst error: ${err.message}`;
  }
}

$('btnBurst10k').addEventListener('click', () => runBurst(10000));
$('btnBurst25k').addEventListener('click', () => runBurst(25000));

$('btnNaiveRace').addEventListener('click', async () => {
  const pop = $('racePopover');
  pop.classList.remove('hidden');
  $('raceSummary').textContent = 'Running head-to-head race…';
  try {
    const res = await api('/api/bench/naive-race', 'POST', { count: 6000 });
    $('raceCustomLabel').textContent = `${res.customMs} ms (${fmtNum(res.customOpsPerSec)} ops/s)`;
    $('raceNaiveLabel').textContent = `${res.naiveMs} ms (${fmtNum(res.naiveOpsPerSec)} ops/s)`;
    const customPct = Math.max(4, Math.min(100, Math.round((res.customMs / res.naiveMs) * 100)));
    $('raceCustomBar').style.width = `${customPct}%`;
    $('raceNaiveBar').style.width = '100%';
    $('raceSummary').textContent =
      `Custom RB-Tree Engine is ${res.speedup}x faster (${fmtNum(res.totalOps)} ops)!`;
  } catch (err) {
    $('raceSummary').textContent = `Race error: ${err.message}`;
  }
});

$('btnCloseRace').addEventListener('click', () => {
  $('racePopover').classList.add('hidden');
});

$('btnTakeSnapshot').addEventListener('click', async () => {
  try {
    const res = await api('/api/wal/snapshot', 'POST');
    $('orderFeedback').textContent =
      `Snapshot @seq ${fmtNum(res.snapshotSeq)} (${(res.snapshotBytes / 1024).toFixed(1)} KB) — WAL compacted!`;
    if (res.state) {
      state.data = res.state;
      renderAll();
    }
  } catch (err) {
    $('orderFeedback').textContent = `Snapshot error: ${err.message}`;
  }
});

$('btnKillOnly').addEventListener('click', async () => {
  try {
    const res = await api('/api/chaos/kill', 'POST');
    state.engineStatus = 'CRASHED';
    state.crashSnapshot = res.crashSnapshot;
    renderAll();
  } catch (err) {
    $('orderFeedback').textContent = `Kill error: ${err.message}`;
  }
});

$('btnRecoverOnly').addEventListener('click', async () => {
  try {
    state.engineStatus = 'RECOVERING';
    renderStatus();
    const res = await api('/api/chaos/recover', 'POST');
    state.recoveryProof = res.proof;
    state.engineStatus = 'ONLINE';
    const full = await api('/api/state');
    if (full.state) state.data = full.state;
    renderAll();
  } catch (err) {
    $('orderFeedback').textContent = `Recover error: ${err.message}`;
  }
});

$('btnKillAndReplay').addEventListener('click', async () => {
  try {
    const killRes = await api('/api/chaos/kill', 'POST');
    state.engineStatus = 'CRASHED';
    state.crashSnapshot = killRes.crashSnapshot;
    renderAll();

    await new Promise((r) => setTimeout(r, 550));
    state.engineStatus = 'RECOVERING';
    renderStatus();

    const recRes = await api('/api/chaos/recover', 'POST');
    state.recoveryProof = recRes.proof;
    state.crashSnapshot = null;
    state.engineStatus = 'ONLINE';
    const full = await api('/api/state');
    if (full.state) state.data = full.state;
    renderAll();
  } catch (err) {
    $('orderFeedback').textContent = `Chaos error: ${err.message}`;
  }
});

$('btnResetWal').addEventListener('click', async () => {
  try {
    const res = await api('/api/wal/reset', 'POST');
    state.crashSnapshot = null;
    state.recoveryProof = null;
    state.activeTrucks = [];
    state.pulses = [];
    state.callouts = [];
    state.lastSeenTradeId = [0, 0, 0];
    state.engineStatus = 'ONLINE';
    if (res.state) {
      state.data = res.state;
      ingestNewDispatches(state.data);
    }
    renderAll();
  } catch (err) {
    $('orderFeedback').textContent = `Reset error: ${err.message}`;
  }
});

$('depthCanvas').addEventListener('mousemove', (e) => {
  const rect = e.target.getBoundingClientRect();
  state.depthHoverX = e.clientX - rect.left;
  if (state.data) {
    drawDepthChart(
      $('depthCanvas'),
      state.data.snapshots[state.selectedSymbolId],
      state.data.markets[state.selectedSymbolId],
      state.depthHoverX,
      (txt) => { $('depthHoverReadout').textContent = txt; },
    );
  }
});
$('depthCanvas').addEventListener('mouseleave', () => {
  state.depthHoverX = null;
  $('depthHoverReadout').textContent = 'Hover curve to inspect liquidity';
});

function closeGuide() {
  $('guideModal').classList.add('hidden');
}
$('btnOpenGuide').addEventListener('click', () => {
  $('guideModal').classList.remove('hidden');
});
$('btnCloseGuide').addEventListener('click', closeGuide);
$('btnGotItGuide').addEventListener('click', closeGuide);
$('guideModal').addEventListener('click', (e) => {
  if (e.target === $('guideModal')) closeGuide();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('guideModal').classList.contains('hidden')) {
    closeGuide();
  }
});

window.addEventListener('resize', () => {
  mapCtrl.onResize();
  renderAll();
});

api('/api/state')
  .then((res) => {
    state.engineStatus = res.engineStatus;
    state.data = res.state;
    state.crashSnapshot = res.crashSnapshot;
    state.recoveryProof = res.recoveryProof;
    ingestNewDispatches(state.data);
    renderAll();
  })
  .catch(() => {})
  .finally(() => {
    connectWs();
    mapCtrl.start();
  });
