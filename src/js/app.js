// ── Entry point ───────────────────────────────────────────────────
// <script type="module"> is deferred — the DOM is fully parsed before this runs,
// so no DOMContentLoaded wrapper is needed.

import { ASSETS, ASSET_COLORS, STRAT_TICK_MS, MASTER_HIST_CAP, HIST_CAP,
         fmt$, fmtA, fmtP, uid, warmupInfo } from './constants.js';
import { calcSMA, calcRSI, buildPath, RingBuffer } from './indicators.js';
import { Store } from './store.js';
import { livePrices, isElectron, setWsConnected, getWsConnected } from './state.js';
import { Trader } from './trader.js';

// ══════════════════════════════════════════════════════════════════
// REGISTRY — shared across all closures in this module
// ══════════════════════════════════════════════════════════════════

const traders    = [];
const masterHist = new RingBuffer(MASTER_HIST_CAP);
const assetHistory = Object.fromEntries(
  Object.keys(ASSETS).map(a => [a, new RingBuffer(HIST_CAP)])
);

let activeFilter  = 'ALL';
let chartTraderId = null;
let currentTab    = 'dashboard';

// Binary search for cutoff — O(log n) instead of O(n) linear filter
function filteredMasterHist() {
  const all = masterHist.toArray();
  if (activeFilter === 'ALL' || !all.length) return all;
  const ranges = { '1H':3600000, '1D':86400000, '1W':604800000, '1M':2592000000 };
  const cutoff = Date.now() - (ranges[activeFilter] || 0);
  let lo = 0, hi = all.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (all[mid].time < cutoff) lo = mid + 1; else hi = mid;
  }
  return all[lo].time >= cutoff ? all.slice(lo) : [];
}

// ══════════════════════════════════════════════════════════════════
// DOM REFS
// ══════════════════════════════════════════════════════════════════

const $ = id => document.getElementById(id);

const el = {
  tbDot:$('tb-status'), tbBadge:$('tb-badge'),
  tbWs:$('tb-ws-status'), tbLive:$('tb-live-badge'),
  winControls:$('win-controls'), btnMin:$('btn-min'), btnMax:$('btn-max'), btnClose:$('btn-close'),
  instances:$('bot-instances'), detailList:$('bots-detail-list'),
  tradersEmpty:$('bots-empty'), tradersSummary:$('bots-summary'),
  deployProfile:$('deploy-profile'), deployBalance:$('deploy-balance'),
  deployLabel:$('deploy-label'), deployBtn:$('deploy-btn'),
  deployWarmupNote:$('deploy-warmup-note'),
  liveBalanceHint:$('live-balance-hint'), liveAvailLabel:$('live-avail-label'), useMaxBtn:$('use-max-btn'),
  tradeRec:$('trade-rec'),
  minNotionalHint:$('min-notional-hint'), minOrderVal:$('min-order-val'), minAllocVal:$('min-alloc-val'),
  minTradePct:$('min-trade-pct'), minTradePct2:$('min-trade-pct2'), minBalVal:$('min-bal-val'),
  deployConfirmModal:$('deploy-confirm-modal'),
  dcmMode:$('dcm-mode'), dcmAsset:$('dcm-asset'), dcmProfile:$('dcm-profile'),
  dcmLabel:$('dcm-label'), dcmBalance:$('dcm-balance'),
  dcmLiveWarning:$('dcm-live-warning'), dcmLiveAmount:$('dcm-live-amount'),
  deployConfirmBtn:$('deploy-confirm-btn'), deployCancelBtn:$('deploy-cancel-btn'),
  assetSel:$('deploy-asset-selector'), stopAllBtn:$('stop-all-btn'),
  mpValue:$('mp-value'), mpPnl:$('mp-pnl'), mpReturn:$('mp-return'),
  mpBots:$('mp-bots'), mpTrades:$('mp-trades'), mpWinrate:$('mp-winrate'),
  mpSvg:$('mp-svg'), mpArea:$('mp-area'), mpLine:$('mp-line'),
  chartSel:$('chart-bot-selector'), chartsEmpty:$('charts-empty'), chartsLive:$('charts-live'),
  chartLabel:$('price-chart-label'), chartPrice:$('chart-price-val'),
  priceFill:$('price-fill'), priceLine:$('price-line'),
  rsiBig:$('rsi-val-big'), rsiBar:$('rsi-bar'),
  tradesLabel:$('trades-count-label'), tradeFilter:$('trade-filter'),
  tradesEmpty:$('trades-empty'), tradesTable:$('trades-table'), tradesBody:$('trades-body'),
  profilesList:$('profiles-list'), newProfileBtn:$('new-profile-btn'),
  profileForm:$('profile-form'), formTitle:$('form-title'),
  pfName:$('pf-name'), pfShort:$('pf-short'), pfLong:$('pf-long'),
  pfRsiP:$('pf-rsi-period'), pfOB:$('pf-overbought'), pfOS:$('pf-oversold'),
  pfSize:$('pf-trade-size'), pfNotes:$('pf-notes'),
  pfTrendEma:$('pf-trend-ema'), pfStopLoss:$('pf-stop-loss'), pfTakeProfit:$('pf-take-profit'),
  formSave:$('form-save-btn'), formCancel:$('form-cancel-btn'), formErr:$('form-error'),
  modeToggle:$('mode-toggle'), paperNotice:$('paper-notice'), liveNotice:$('live-notice'),
  apiDot:$('api-status-dot'), apiText:$('api-status-text'), apiTestBtn:$('api-test-btn'),
  apiKey:$('api-key-input'), apiSecret:$('api-secret-input'),
  saveApi:$('save-api-btn'), clearApi:$('clear-api-btn'),
  liveCard:$('live-account-card'),
  lbUsdt:$('lb-usdt'), lbBtc:$('lb-btc'), lbEth:$('lb-eth'), lbSol:$('lb-sol'), lbXrp:$('lb-xrp'),
  lbUsdCash:$('lb-usd-cash'),
  refreshBal:$('refresh-balances-btn'),
  modal:$('live-mode-modal'), modalCount:$('modal-bot-count'),
  modalConfirm:$('modal-confirm-btn'), modalCancel:$('modal-cancel-btn'),
  botDot:$('bot-dot'),
};

// ── Bot card action delegation (registered once — no per-render listener leak) ──
el.instances.addEventListener('click', _botClickHandler);
el.detailList.addEventListener('click', _botClickHandler);

// ── Error log button → settings tab ──
$('error-log-btn')?.addEventListener('click', () => {
  switchTab('settings');
  const cnt = $('settings-error-count');
  if (cnt) cnt.textContent = window._errorLog ? window._errorLog.length : 0;
});

// ══════════════════════════════════════════════════════════════════
// ELECTRON WINDOW CONTROLS
// ══════════════════════════════════════════════════════════════════

if (isElectron) {
  if (window.api.platform === 'darwin') {
    document.body.setAttribute('data-platform', 'mac');
    el.winControls.classList.add('hidden');
  }
  el.btnMin.addEventListener('click',   () => window.api.minimize());
  el.btnMax.addEventListener('click',   () => window.api.maximize());
  el.btnClose.addEventListener('click', () => window.api.close());
  window.api.onMaxChange(m => { el.btnMax.textContent = m ? '❐' : '□'; });
}

// ══════════════════════════════════════════════════════════════════
// TAB NAVIGATION
// ══════════════════════════════════════════════════════════════════

function switchTab(tab) {
  currentTab = tab;
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.id === 'tab-' + tab));
  // Lazy-render tabs that are demand-driven
  if (tab === 'trades')       renderTrades();
  if (tab === 'profiles')     renderProfiles();
  if (tab === 'bots')         renderDetail();
  if (tab === 'charts')       renderCharts();
  if (tab === 'live-trading') syncLiveUI();
  if (tab === 'dashboard')    populateProfileDropdown();
  if (tab === 'settings') {
    const cnt = $('settings-error-count');
    if (cnt) cnt.textContent = window._errorLog ? window._errorLog.length : 0;
  }
}

document.querySelectorAll('.nav-btn').forEach(btn => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// ══════════════════════════════════════════════════════════════════
// PRICE FEED
// ══════════════════════════════════════════════════════════════════

function initFeed() {
  if (!isElectron) return;
  Object.keys(ASSETS).forEach(a => window.api.startPriceFeed(a));
  window.api.onPriceUpdate(({ asset, price }) => {
    livePrices[asset] = price;
    assetHistory[asset].push({ time: Date.now(), price });
    wlMarkDirty(asset);
  });
  window.api.onWsStatus(s => { setWsConnected(s === 'live'); setWsLabel(s); });
}

function setWsLabel(s) {
  const L = { live:'⬤ LIVE FEED', disconnected:'⬤ DISCONNECTED', reconnecting:'⬤ RECONNECTING', connecting:'⬤ CONNECTING', error:'⬤ ERROR' };
  const C = { live:'live', disconnected:'disconnected', reconnecting:'error', connecting:'disconnected', error:'error' };
  el.tbWs.textContent = L[s] || '⬤ CONNECTING';
  el.tbWs.className   = 'tb-ws-status ' + (C[s] || 'disconnected');
}

// ══════════════════════════════════════════════════════════════════
// LIVE WATCHLIST
//   • Prices  update every 500ms  (only changed cards)
//   • Charts  update every 1000ms (only changed cards)
//   • Both pause when tab is hidden (Page Visibility API)
//   • Per-asset dirty flags prevent unnecessary DOM writes
// ══════════════════════════════════════════════════════════════════

const WL_SPARK_POINTS = 60;

// Cached DOM refs — queried once at startup, never inside the render loop
const _wlEls = Object.fromEntries(Object.keys(ASSETS).map(asset => [asset, {
  price:  $('wl-price-'      + asset),
  change: $('wl-change-'     + asset),
  svg:    $('wl-spark-'      + asset),
  line:   $('wl-spark-line-' + asset),
  area:   $('wl-spark-area-' + asset),
  high:   $('wl-high-'       + asset),
  low:    $('wl-low-'        + asset),
  ticks:  $('wl-ticks-'      + asset),
}]));

// Per-asset render state
const _wlState = Object.fromEntries(Object.keys(ASSETS).map(asset => [asset, {
  lastRenderedPrice:  null,
  lastRenderedChange: null,
  lastRenderedPath:   null,
  lastRenderedHigh:   null,
  lastRenderedLow:    null,
  lastRenderedTicks:  null,
  priceDirty: true,
  chartDirty: true,
}]));

function wlMarkDirty(asset) {
  _wlState[asset].priceDirty = true;
  _wlState[asset].chartDirty = true;
}

function _buildSparkPaths(asset) {
  const hist = assetHistory[asset].toArray().slice(-WL_SPARK_POINTS);
  if (hist.length < 2) return null;
  const els = _wlEls[asset];
  if (!els.svg) return null;
  const W    = els.svg.parentElement.clientWidth  || 400;
  const H    = els.svg.parentElement.clientHeight || 100;
  const vals = hist.map(h => h.price);
  const mn   = Math.min(...vals), mx = Math.max(...vals), rng = mx - mn || 1;
  const xS   = i => (i / (vals.length - 1)) * W;
  const yS   = v => H - ((v - mn) / rng) * (H - 6) - 3;
  const pts  = vals.map((v, i) => `${xS(i).toFixed(1)},${yS(v).toFixed(1)}`);
  const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p}`).join(' ');
  const area = `${line} L ${xS(vals.length - 1).toFixed(1)},${H} L 0,${H} Z`;
  return { line, area, W, H, hist, vals, mn, mx };
}

function _tickPrices() {
  let anyLive = false;
  Object.keys(ASSETS).forEach(asset => {
    const price = livePrices[asset];
    const state = _wlState[asset];
    const els   = _wlEls[asset];
    if (price != null) anyLive = true;
    if (!state.priceDirty || price == null || !els.price) return;

    if (state.lastRenderedPrice !== null && price !== state.lastRenderedPrice) {
      const dir = price > state.lastRenderedPrice ? 'flash-up' : 'flash-down';
      els.price.classList.remove('flash-up', 'flash-down');
      els.price.classList.add(dir);
      clearTimeout(els.price._ft);
      els.price._ft = setTimeout(() => els.price.classList.remove('flash-up', 'flash-down'), 600);
    }

    els.price.textContent   = fmtP(price, asset);
    state.lastRenderedPrice = price;
    state.priceDirty        = false;
  });

  const statusEl = $('watchlist-status');
  if (statusEl) {
    if (getWsConnected() && anyLive) { statusEl.textContent = '● LIVE'; statusEl.className = 'watchlist-status live'; }
    else                             { statusEl.textContent = 'CONNECTING…'; statusEl.className = 'watchlist-status'; }
  }
}

function _tickCharts() {
  Object.keys(ASSETS).forEach(asset => {
    const state = _wlState[asset];
    const els   = _wlEls[asset];
    if (!state.chartDirty) return;

    const spark = _buildSparkPaths(asset);
    if (!spark) return;

    const { line, area, W, H, hist, vals, mn, mx } = spark;
    const first  = hist[0].price;
    const last   = hist[hist.length - 1].price;
    const chgPct = ((last - first) / first) * 100;
    const isUp   = chgPct >= 0;
    const chgStr = (isUp ? '▲ ' : '▼ ') + Math.abs(chgPct).toFixed(3) + '%';
    const hiStr  = fmtP(mx, asset);
    const loStr  = fmtP(mn, asset);
    const tkStr  = String(hist.length);

    if (els.change && chgStr !== state.lastRenderedChange) {
      els.change.textContent   = chgStr;
      els.change.className     = 'wl-change ' + (isUp ? 'up' : 'down');
      state.lastRenderedChange = chgStr;
    }
    if (els.svg && els.line && line !== state.lastRenderedPath) {
      els.svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      els.line.setAttribute('d', line);
      if (els.area) els.area.setAttribute('d', area);
      state.lastRenderedPath = line;
    }
    if (els.high && hiStr !== state.lastRenderedHigh) { els.high.textContent  = hiStr; state.lastRenderedHigh  = hiStr; }
    if (els.low  && loStr !== state.lastRenderedLow)  { els.low.textContent   = loStr; state.lastRenderedLow   = loStr; }
    if (els.ticks && tkStr !== state.lastRenderedTicks) { els.ticks.textContent = tkStr; state.lastRenderedTicks = tkStr; }

    state.chartDirty = false;
  });
}

let _wlTabVisible = !document.hidden;
document.addEventListener('visibilitychange', () => {
  _wlTabVisible = !document.hidden;
  if (_wlTabVisible) { _tickPrices(); _tickCharts(); }
});

setInterval(() => { if (_wlTabVisible) _tickPrices(); }, 500);
setInterval(() => { if (_wlTabVisible) _tickCharts(); }, 1000);

// ══════════════════════════════════════════════════════════════════
// ASSET SELECTOR (deploy form)
// ══════════════════════════════════════════════════════════════════

let liveAvailableUsd = null;  // null = not yet fetched

function updateLiveBalanceHint() {
  if (!el.liveBalanceHint) return;
  const live = Store.isLiveMode();
  if (!live) { el.liveBalanceHint.classList.add('hidden'); return; }
  el.liveBalanceHint.classList.remove('hidden');
  if (liveAvailableUsd === null) {
    el.liveAvailLabel.textContent = 'Available: fetching…';
    el.liveAvailLabel.className   = 'live-avail-fetching';
  } else {
    el.liveAvailLabel.textContent = `Available: $${liveAvailableUsd.toFixed(2)}`;
    el.liveAvailLabel.className   = liveAvailableUsd > 0 ? 'live-avail-ok' : 'live-avail-empty';
  }
}

function updateTradeRec() {
  if (!el.tradeRec) return;
  const bal = parseFloat(el.deployBalance.value) || 0;
  if (bal <= 0) { el.tradeRec.className = 'trade-rec hidden'; return; }

  const profiles = Store.profiles();
  const profile  = profiles.find(p => p.id === el.deployProfile.value) || profiles[0];
  const curSize  = profile ? Math.round((profile.tradeSize || 0.25) * 100) : 25;

  let rec, cls, note;
  if (bal < 10) {
    rec = null; cls = 'trade-rec error';
    note = `⚠ Balance too low — Binance.US requires a minimum $10 order.`;
  } else if (bal < 40) {
    rec = 100; cls = 'trade-rec warn';
    note = `Recommend <strong>100% trade size</strong> — at $${bal.toFixed(0)}, all-in / all-out is the only way to reliably clear the $10 minimum.`;
  } else if (bal < 100) {
    rec = 50; cls = 'trade-rec warn';
    note = `Recommend <strong>50% trade size</strong> — allows 2–3 trades before orders drop below the $10 minimum.`;
  } else if (bal < 500) {
    rec = 25; cls = 'trade-rec ok';
    note = `Recommend <strong>25% trade size</strong> — balanced, multiple trades per cycle.`;
  } else {
    rec = null; cls = 'trade-rec good';
    note = `<strong>10–25% trade size</strong> works well — enough capital for gradual position building.`;
  }

  const mismatch = rec !== null && curSize !== rec
    ? ` Current profile uses <strong>${curSize}%</strong> — update it in the Profiles tab.`
    : '';

  el.tradeRec.className = cls;
  el.tradeRec.innerHTML = `⚡ ${note}${mismatch}`;
}

let deployAsset = 'BTC';
el.assetSel.querySelectorAll('.asset-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    el.assetSel.querySelectorAll('.asset-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    deployAsset = btn.dataset.asset;
    updateDeployWarmupNote();
  });
});

const selectDeployBalance = () => el.deployBalance.select();
el.deployBalance.addEventListener('focus', selectDeployBalance);
el.deployBalance.addEventListener('click', selectDeployBalance);

el.useMaxBtn?.addEventListener('click', () => {
  if (liveAvailableUsd !== null && liveAvailableUsd > 0) {
    el.deployBalance.value = liveAvailableUsd.toFixed(2);
    updateMinNotionalHint();
    updateTradeRec();
  }
});

function updateMinNotionalHint() {
  if (!el.minNotionalHint) return;
  const MIN_NOTIONAL = 10;
  const bal       = parseFloat(el.deployBalance.value) || 0;
  const profiles  = Store.profiles();
  const profile   = profiles.find(p => p.id === el.deployProfile.value) || profiles[0] || { tradeSize: 0.25 };
  const tradeSize = profile.tradeSize || 0.25;
  const pct       = Math.round(tradeSize * 100);
  const orderVal  = bal * tradeSize;

  if (bal > 0 && orderVal < MIN_NOTIONAL) {
    const minAlloc = Math.ceil((MIN_NOTIONAL / tradeSize) * 100) / 100;
    if (el.minTradePct)  el.minTradePct.textContent  = pct;
    if (el.minTradePct2) el.minTradePct2.textContent = pct;
    if (el.minBalVal)    el.minBalVal.textContent    = bal.toFixed(2);
    el.minOrderVal.textContent = orderVal.toFixed(2);
    el.minAllocVal.textContent = minAlloc.toFixed(2);
    el.minNotionalHint.style.display = '';
  } else {
    el.minNotionalHint.style.display = 'none';
  }
}

el.deployBalance.addEventListener('input',  () => { updateMinNotionalHint(); updateTradeRec(); });
el.deployProfile.addEventListener('change', () => { updateMinNotionalHint(); updateTradeRec(); });

// ══════════════════════════════════════════════════════════════════
// DEPLOY TRADER
// ══════════════════════════════════════════════════════════════════

function deployTrader(profileId, asset, balance, label) {
  const t = new Trader({
    id: uid(),
    label: label || `Trader ${traders.length + 1}`,
    profileId,
    asset,
    allocatedBalance: balance,
    isLiveMode: Store.isLiveMode(),
  });

  t.seed(assetHistory[asset].toArray().map(h => h.price));
  traders.push(t);
  if (!chartTraderId) chartTraderId = t.id;
  t.onFill = () => { renderAll(); updatePortfolio(); renderTrades(); };
  if (Store.isLiveMode()) t.startLiveSync();
  renderAll();
  updatePortfolio();
  updateStopBtn();
}

let _pendingDeploy = null;

el.deployBtn.addEventListener('click', async () => {
  const pid = el.deployProfile.value;
  const bal = parseFloat(el.deployBalance.value.replace(/,/g, ''));
  const lbl = el.deployLabel.value.trim();
  if (!pid || !bal || bal <= 0) {
    el.deployBalance.style.borderColor = 'var(--red)';
    el.deployBalance.focus();
    el.deployBalance.select();
    setTimeout(() => el.deployBalance.style.borderColor = '', 2000);
    return;
  }

  // Live mode: verify real account balance ceiling before showing modal
  if (Store.isLiveMode() && isElectron) {
    el.deployBtn.disabled    = true;
    el.deployBtn.textContent = '⟳ CHECKING BALANCE…';
    try {
      const result = await window.api.binanceRequest('GET', '/api/v3/account', {});
      if (!result.ok) {
        alert('Could not verify Binance balance: ' + result.error + '\nPlease test your connection in the Live Trading tab.');
        return;
      }
      const getFree = sym => { const b = result.data.balances.find(x => x.asset === sym); return b ? parseFloat(b.free) : 0; };
      liveAvailableUsd = getFree('USD') + getFree('USDT');
      updateLiveBalanceHint();

      if (bal > liveAvailableUsd) {
        const avail = liveAvailableUsd.toFixed(2);
        el.deployBalance.value             = avail;
        el.deployBalance.style.borderColor = 'var(--red)';
        el.deployBalance.title             = `Max available: $${avail}`;
        if (el.liveAvailLabel) {
          el.liveAvailLabel.textContent = `⚠ Over limit — max available: $${avail}`;
          el.liveAvailLabel.style.color = 'var(--red)';
        }
        setTimeout(() => {
          el.deployBalance.style.borderColor = '';
          el.deployBalance.title             = '';
          if (el.liveAvailLabel) el.liveAvailLabel.style.color = '';
        }, 3000);
        el.deployBalance.focus();
        el.deployBalance.select();
        return;
      }
    } finally {
      el.deployBtn.disabled    = false;
      el.deployBtn.textContent = '▶ DEPLOY TRADER';
    }
  }

  const ps      = Store.profiles();
  const profile = ps.find(p => p.id === pid);
  const isLive  = Store.isLiveMode();
  const label   = lbl || `Trader ${traders.length + 1}`;

  el.dcmMode.textContent    = isLive ? 'LIVE — REAL FUNDS' : 'PAPER SIMULATION';
  el.dcmMode.style.color    = isLive ? 'var(--red)' : 'var(--green)';
  el.dcmAsset.textContent   = `${deployAsset} / USDT`;
  el.dcmProfile.textContent = profile ? profile.name : '—';
  el.dcmLabel.textContent   = label;
  el.dcmBalance.textContent = fmt$(bal);
  el.dcmBalance.style.color = 'var(--white)';

  el.dcmLiveWarning.classList.toggle('hidden', !isLive);
  if (isLive) el.dcmLiveAmount.textContent = fmt$(bal);

  _pendingDeploy = { pid, asset: deployAsset, bal, label };
  el.deployConfirmModal.classList.remove('hidden');
});

el.deployConfirmBtn.addEventListener('click', () => {
  if (!_pendingDeploy) return;
  const { pid, asset, bal, label } = _pendingDeploy;
  _pendingDeploy = null;
  el.deployConfirmModal.classList.add('hidden');
  deployTrader(pid, asset, bal, label);
  el.deployLabel.value   = '';
  el.deployBalance.value = '0';
  updateLiveBalanceHint();
});

el.deployCancelBtn.addEventListener('click', () => {
  _pendingDeploy = null;
  el.deployConfirmModal.classList.add('hidden');
});

el.deployConfirmModal.addEventListener('click', e => {
  if (e.target === el.deployConfirmModal) {
    _pendingDeploy = null;
    el.deployConfirmModal.classList.add('hidden');
  }
});

function populateProfileDropdown() {
  const ps = Store.profiles();
  el.deployProfile.innerHTML = ps.map(p => `<option value="${p.id}">${p.name}</option>`).join('');
  updateDeployWarmupNote();
}

function updateDeployWarmupNote() {
  if (!el.deployWarmupNote) return;
  const ps      = Store.profiles();
  const profile = ps.find(p => p.id === el.deployProfile.value) || ps[0];
  if (!profile) { el.deployWarmupNote.textContent = ''; return; }

  const need      = Math.max(profile.longWindow, profile.rsiPeriod + 1) + 5;
  const have      = assetHistory[deployAsset]?.toArray().length || 0;
  const remaining = Math.max(need - have, 0);

  if (remaining === 0) {
    el.deployWarmupNote.className = 'deploy-warmup-note ready';
    el.deployWarmupNote.innerHTML = `✓ <strong>Ready to trade immediately</strong>`;
  } else {
    const seconds = remaining * (STRAT_TICK_MS / 1000);
    const mins    = Math.floor(seconds / 60);
    const secs    = seconds % 60;
    const timeStr = mins > 0 ? `${mins}m ${secs > 0 ? secs + 's' : ''}`.trim() : `${secs}s`;
    el.deployWarmupNote.className = 'deploy-warmup-note';
    el.deployWarmupNote.innerHTML =
      `⏱ <strong>${remaining} ticks (~${timeStr}) until ready</strong> — ` +
      `${have} of ${need} needed for ${deployAsset} collected so far. ` +
      `Collecting automatically in the background.`;
  }
}

el.deployProfile.addEventListener('change', updateDeployWarmupNote);
setInterval(updateDeployWarmupNote, STRAT_TICK_MS);

// ══════════════════════════════════════════════════════════════════
// STOP ALL
// ══════════════════════════════════════════════════════════════════

function stopAll() {
  traders.forEach(t => t.stop());
  renderAll();
  updatePortfolio();
  updateStopBtn();
}

function updateStopBtn() { el.stopAllBtn.disabled = !traders.some(t => t.status !== 'stopped'); }

el.stopAllBtn.addEventListener('click', () => { if (traders.some(t => t.status !== 'stopped')) stopAll(); });

// ══════════════════════════════════════════════════════════════════
// TIME FILTERS
// ══════════════════════════════════════════════════════════════════

document.querySelectorAll('.tf-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tf-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    activeFilter = btn.dataset.range;
    updatePortfolio();
  });
});

// ══════════════════════════════════════════════════════════════════
// MASTER PORTFOLIO CHART & STATS
// ══════════════════════════════════════════════════════════════════

// 15-second aggregation tick
setInterval(() => {
  if (!traders.length) return;
  masterHist.push({ time: Date.now(), value: traders.reduce((s, t) => s + t.portfolioValue, 0) });
  updatePortfolio();
  if (currentTab === 'dashboard') renderCards();
  if (currentTab === 'bots')      renderDetail();
  if (currentTab === 'charts')    renderCharts();
}, STRAT_TICK_MS);

function updatePortfolio() {
  const running = traders.filter(t => t.status !== 'stopped');
  const total   = traders.reduce((s, t) => s + t.portfolioValue, 0);
  const start   = traders.reduce((s, t) => s + t.startBalance, 0);
  const pnl     = total - start;
  const pct     = start > 0 ? (pnl / start) * 100 : 0;
  const trades  = traders.reduce((s, t) => s + t.trades.length, 0);
  const noData  = traders.length === 0;

  el.mpValue.textContent  = noData ? '—' : fmt$(total);
  el.mpValue.style.color  = noData ? 'var(--text-mute)' : 'var(--white)';
  el.mpPnl.textContent    = noData ? '—' : (pnl >= 0 ? '+' : '') + fmt$(pnl);
  el.mpPnl.style.color    = noData ? '' : (pnl >= 0 ? 'var(--green)' : 'var(--red)');
  el.mpReturn.textContent = noData ? '—' : (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%';
  el.mpReturn.style.color = noData ? '' : (pct >= 0 ? 'var(--green)' : 'var(--red)');
  el.mpBots.textContent   = running.length || '—';
  el.mpTrades.textContent = noData ? '—' : trades;

  let totalWins = 0, totalPairs = 0;
  traders.forEach(t => { const wr = t.winRate; if (wr) { totalWins += wr.wins; totalPairs += wr.total; } });
  if (el.mpWinrate) {
    if (totalPairs > 0) {
      const rate = (totalWins / totalPairs) * 100;
      el.mpWinrate.textContent = rate.toFixed(1) + '%';
      el.mpWinrate.style.color = rate >= 50 ? 'var(--green)' : 'var(--red)';
    } else {
      el.mpWinrate.textContent = '—';
      el.mpWinrate.style.color = '';
    }
  }

  el.tbDot.className  = running.length > 0 ? 'tb-dot live' : 'tb-dot';
  el.botDot.className = running.length > 0 ? 'bot-dot live' : 'bot-dot off';
  el.tbBadge.textContent = running.length > 0
    ? `[ ${running.length} TRADER${running.length > 1 ? 'S' : ''} RUNNING ]`
    : '[ IDLE ]';
  el.tbBadge.style.color = running.length > 0 ? 'var(--green)' : '#7a9aaa';

  // Master portfolio chart
  const hist = filteredMasterHist();
  if (hist.length < 2) { el.mpLine.setAttribute('d', ''); el.mpArea.setAttribute('d', ''); return; }
  const W  = el.mpSvg.parentElement.clientWidth || 600, H = 100;
  el.mpSvg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const vals = hist.map(h => h.value);
  const mn   = Math.min(...vals), mx = Math.max(...vals), rng = mx - mn || 1;
  const cH   = H - 12;
  const xS   = i => (i / (hist.length - 1)) * W;
  const yS   = v => 8 + cH - ((v - mn) / rng) * cH;
  const pts  = hist.map((_, i) => `${xS(i)},${yS(hist[i].value)}`);
  const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p}`).join(' ');
  el.mpLine.setAttribute('d', line);
  el.mpArea.setAttribute('d', `${line} L ${xS(hist.length - 1)},${H} L 0,${H} Z`);
}

// ══════════════════════════════════════════════════════════════════
// RENDER FUNCTIONS
// ══════════════════════════════════════════════════════════════════

function renderAll() {
  updateStopBtn();
  if (currentTab === 'dashboard') renderCards();
  if (currentTab === 'bots')      renderDetail();
  if (currentTab === 'charts')    renderCharts();
}

function renderCards() {
  el.instances.innerHTML = '';
  traders.filter(t => t.status !== 'stopped').forEach(trader => {
    const profile   = trader.profile;
    const pv        = trader.portfolioValue;
    const cb        = trader.costBasis;
    const ac        = trader.avgCost;
    const upnl      = trader.unrealizedPnl;
    const wr        = trader.winRate;
    const wrStr     = wr ? wr.rate.toFixed(1) + '%' : '—';
    const wrColor   = wr ? (wr.rate >= 50 ? 'var(--green)' : 'var(--red)') : 'var(--text-mute)';
    const upnlColor = upnl >= 0 ? 'var(--green)' : 'var(--red)';
    const upnlStr   = upnl !== 0 || cb > 0 ? (upnl >= 0 ? '+' : '') + fmt$(upnl) : '—';
    const { done: warmupDone, pct: warmupPct, eta: warmupEta } = warmupInfo(trader);

    const card = document.createElement('div');
    card.className = 'bot-instance-card ' + trader.status;
    card.innerHTML = `
      <div class="bic-header">
        <div class="bic-dot ${trader.status}"></div>
        <span class="bic-label">${trader.label}</span>
        <span class="bic-asset-badge">${trader.asset}</span>
        <span class="bic-profile-badge">${profile.name}</span>
        <span class="bic-signal ${trader.lastSignal}">${trader.lastSignal}</span>
      </div>
      ${!warmupDone ? `<div class="warmup-bar-wrap"><div class="warmup-bar-track"><div class="warmup-bar-fill" style="width:${warmupPct}%"></div></div><span class="warmup-label">${warmupEta}</span></div>` : ''}
      ${trader._isOrderPending ? `<div class="order-pending-banner">⏳ ORDER PENDING — waiting for Binance.US fill…</div>` : ''}
      ${!trader._isOrderPending && trader.lastError ? `<div class="order-error-banner">⚠ ORDER FAILED: ${trader.lastError}</div>` : ''}
      <div class="bic-stats">
        <div><div class="bic-stat-label">COST BASIS</div><div class="bic-stat-val">${cb > 0 ? fmt$(cb) : '—'}</div></div>
        <div><div class="bic-stat-label">AVG COST</div><div class="bic-stat-val">${ac > 0 ? fmtP(ac, trader.asset) : '—'}</div></div>
        <div><div class="bic-stat-label">PORTFOLIO</div><div class="bic-stat-val" style="color:var(--white)">${fmt$(pv)}</div></div>
        <div><div class="bic-stat-label">UNREALIZED P&L</div><div class="bic-stat-val" style="color:${upnlColor}">${upnlStr}</div></div>
        <div><div class="bic-stat-label">WIN RATE</div><div class="bic-stat-val" style="color:${wrColor}">${wrStr}</div></div>
        <div><div class="bic-stat-label">TRADES</div><div class="bic-stat-val">${trader.trades.length}</div></div>
      </div>
      <div class="bic-allocation-label">
        <span>ALLOCATED: ${fmt$(trader.startBalance)}</span>
        <span>${trader.allocPct.toFixed(1)}% IN ${trader.asset}</span>
      </div>
      <div class="bic-allocation-bar"><div class="bic-allocation-fill" style="width:${trader.allocPct}%"></div></div>
      <div class="bic-actions">
        ${trader.status === 'running'
          ? `<button class="bic-btn pause" data-id="${trader.id}">⏸ PAUSE</button>`
          : `<button class="bic-btn resume" data-id="${trader.id}">▶ RESUME</button>`}
        <button class="bic-btn buy"  data-id="${trader.id}">▲ BUY</button>
        <button class="bic-btn sell" data-id="${trader.id}">▼ SELL</button>
        <button class="bic-btn stop" data-id="${trader.id}">■ STOP</button>
      </div>`;
    el.instances.appendChild(card);
  });
}

function _botClickHandler(e) {
  const btn = e.target.closest('.bic-btn');
  if (!btn) return;
  const t = traders.find(x => x.id === btn.dataset.id);
  if (!t) return;
  if      (btn.classList.contains('pause'))  t.pause();
  else if (btn.classList.contains('resume')) t.resume();
  else if (btn.classList.contains('stop'))   t.stop();
  else if (btn.classList.contains('buy'))    t.manualBuy();
  else if (btn.classList.contains('sell'))   t.manualSell();
  else return;
  renderAll();
  updatePortfolio();
}

function renderDetail() {
  const active = traders.filter(t => t.status !== 'stopped');
  el.tradersEmpty.classList.toggle('hidden', active.length > 0);
  el.tradersSummary.textContent = active.length > 0
    ? `${active.length} TRADER${active.length > 1 ? 'S' : ''} RUNNING   TOTAL: ${fmt$(active.reduce((s, t) => s + t.portfolioValue, 0))}`
    : '';
  el.detailList.innerHTML = '';

  active.forEach(trader => {
    const profile = trader.profile;
    const pv      = trader.portfolioValue;
    const pnl     = trader.pnl;
    const wr      = trader.winRate;
    const wrStr   = wr ? wr.rate.toFixed(1) + '% (' + wr.wins + '/' + wr.total + ')' : '—';
    const wrColor = wr ? (wr.rate >= 50 ? 'var(--green)' : 'var(--red)') : 'var(--text)';
    const rsi     = calcRSI(trader.priceHistory, profile.rsiPeriod);
    const smaS    = calcSMA(trader.priceHistory, profile.shortWindow);
    const smaL    = calcSMA(trader.priceHistory, profile.longWindow);
    const { done: warmupDone, pct: warmupPct, eta: warmupEta } = warmupInfo(trader);

    const div = document.createElement('div');
    div.className = 'bot-detail-card ' + trader.status;
    div.innerHTML = `
      <div class="bdc-header">
        <div class="bic-dot ${trader.status}"></div>
        <span class="bdc-name">${trader.label}</span>
        <span class="bic-asset-badge">${ASSETS[trader.asset].label}</span>
        <span class="bic-profile-badge">${profile.name}</span>
        <span class="bic-signal ${trader.lastSignal}">${trader.lastSignal}</span>
      </div>
      ${!warmupDone ? `<div class="warmup-bar-wrap" title="${warmupEta}"><div class="warmup-bar-track"><div class="warmup-bar-fill" style="width:${warmupPct}%"></div></div><span class="warmup-label">${warmupEta}</span></div>` : ''}
      ${trader._isOrderPending ? `<div class="order-pending-banner">⏳ ORDER PENDING — waiting for Binance.US fill…</div>` : ''}
      ${!trader._isOrderPending && trader.lastError ? `<div class="order-error-banner">⚠ ORDER FAILED: ${trader.lastError}</div>` : ''}
      <div class="bdc-stats-grid">
        <div class="bdc-stat"><div class="bdc-stat-label">PORTFOLIO</div><div class="bdc-stat-val" style="color:var(--white)">${fmt$(pv)}</div></div>
        <div class="bdc-stat"><div class="bdc-stat-label">CASH</div><div class="bdc-stat-val">${fmt$(trader.balance)}</div></div>
        <div class="bdc-stat"><div class="bdc-stat-label">ASSET HELD</div><div class="bdc-stat-val" style="color:var(--orange)">${fmtA(trader.assetHeld, trader.asset)}</div></div>
        <div class="bdc-stat"><div class="bdc-stat-label">P&L</div><div class="bdc-stat-val" style="color:${pnl >= 0 ? 'var(--green)' : 'var(--red)'}">${pnl >= 0 ? '+' : ''}${fmt$(pnl)}</div></div>
        <div class="bdc-stat"><div class="bdc-stat-label">WIN RATE</div><div class="bdc-stat-val" style="color:${wrColor}">${wrStr}</div></div>
        <div class="bdc-stat"><div class="bdc-stat-label">TRADES</div><div class="bdc-stat-val">${trader.trades.length}</div></div>
      </div>
      <div class="bdc-indicators">
        <div><div class="ind-label">RSI(${profile.rsiPeriod})</div><div class="ind-val" style="color:${rsi > profile.rsiOverbought ? 'var(--red)' : rsi < profile.rsiOversold ? 'var(--green)' : 'var(--text)'}">${rsi ? rsi.toFixed(1) : '—'}</div></div>
        <div><div class="ind-label">SMA(${profile.shortWindow})</div><div class="ind-val">${smaS ? fmtP(smaS, trader.asset) : '—'}</div></div>
        <div><div class="ind-label">SMA(${profile.longWindow})</div><div class="ind-val">${smaL ? fmtP(smaL, trader.asset) : '—'}</div></div>
        <div><div class="ind-label">AVG COST</div><div class="ind-val">${trader.currentPrice ? fmtP(trader.currentPrice, trader.asset) : '—'}</div></div>
      </div>
      <div class="bdc-actions">
        ${trader.status === 'running'
          ? `<button class="bic-btn pause" data-id="${trader.id}">⏸ PAUSE</button>`
          : `<button class="bic-btn resume" data-id="${trader.id}">▶ RESUME</button>`}
        <button class="bic-btn buy"  data-id="${trader.id}">▲ BUY</button>
        <button class="bic-btn sell" data-id="${trader.id}">▼ SELL</button>
        <button class="bic-btn stop" data-id="${trader.id}">■ STOP</button>
      </div>`;
    el.detailList.appendChild(div);
  });
}

function renderCharts() {
  const active = traders.filter(t => t.status !== 'stopped');
  el.chartsEmpty.classList.toggle('hidden', active.length > 0);
  el.chartsLive.classList.toggle('hidden',  active.length === 0);
  el.chartSel.innerHTML = '';
  active.forEach(trader => {
    const btn = document.createElement('button');
    btn.className = 'chart-bot-btn' + (trader.id === chartTraderId ? ' active' : '');
    btn.textContent = `${trader.label} (${trader.asset})`;
    btn.addEventListener('click', () => { chartTraderId = trader.id; renderCharts(); });
    el.chartSel.appendChild(btn);
  });
  const trader = active.find(t => t.id === chartTraderId) || active[0];
  if (!trader) return;
  chartTraderId = trader.id;
  const profile = trader.profile;
  el.chartLabel.textContent = ASSETS[trader.asset].label + ' PRICE';
  const price = trader.currentPrice;
  el.chartPrice.textContent = price ? fmtP(price, trader.asset) : '—';
  const [pl, pf] = buildPath(trader.priceHistory.slice(-50), 500, 80);
  el.priceLine.setAttribute('d', pl);
  el.priceFill.setAttribute('d', pf);
  const rsi = calcRSI(trader.priceHistory, profile.rsiPeriod);
  if (rsi !== null) {
    el.rsiBig.textContent      = rsi.toFixed(1);
    el.rsiBig.style.color      = rsi > 70 ? 'var(--red)' : rsi < 30 ? 'var(--green)' : 'var(--text)';
    el.rsiBar.style.width      = Math.min(rsi, 100) + '%';
    el.rsiBar.style.background = rsi > 70 ? 'var(--red)' : rsi < 30 ? 'var(--green)' : 'var(--teal)';
  }
}

function renderTrades() {
  el.tradeFilter.innerHTML = '<option value="all">All Traders</option>' +
    traders.map(t => `<option value="${t.id}">${t.label}</option>`).join('');
  const fv  = el.tradeFilter.value || 'all';
  const all = traders.flatMap(t => t.trades)
    .filter(t => fv === 'all' || t.traderId === fv)
    .sort((a, b) => b.time - a.time);
  el.tradesLabel.textContent = `ALL TRADES (${all.length})`;
  el.tradesEmpty.classList.toggle('hidden', all.length > 0);
  el.tradesTable.classList.toggle('hidden', all.length === 0);
  el.tradesBody.innerHTML = '';
  all.forEach(t => {
    const row = document.createElement('div');
    row.className = 'trade-row';
    row.innerHTML = `
      <span class="trade-type ${t.type.toLowerCase()}">${t.type}</span>
      <span class="trade-bot-label">${t.traderLabel}</span>
      <span class="trade-price">${fmtP(t.price, t.asset)}</span>
      <span class="trade-amount">${fmtA(t.amount, t.asset)}</span>
      <span class="trade-value ${t.type.toLowerCase()}">${t.type === 'BUY' ? '−' : '+'}${fmt$(t.value)}</span>
      <span class="trade-time">${new Date(t.time).toLocaleTimeString()}</span>`;
    el.tradesBody.appendChild(row);
  });
}

el.tradeFilter.addEventListener('change', renderTrades);

// ══════════════════════════════════════════════════════════════════
// PROFILES
// ══════════════════════════════════════════════════════════════════

let editId = null;

el.newProfileBtn.addEventListener('click', () => {
  editId = null;
  el.formTitle.textContent = 'NEW PROFILE';
  el.pfName.value  = ''; el.pfShort.value = 5; el.pfLong.value = 20;
  el.pfRsiP.value  = 14; el.pfOB.value = 70;   el.pfOS.value = 30;
  el.pfSize.value  = 25; el.pfNotes.value = '';
  el.pfTrendEma.value = ''; el.pfStopLoss.value = ''; el.pfTakeProfit.value = '';
  el.formErr.classList.add('hidden');
  el.profileForm.classList.remove('hidden');
  el.profileForm.scrollIntoView({ behavior: 'smooth' });
});

el.formCancel.addEventListener('click', () => { el.profileForm.classList.add('hidden'); editId = null; });

el.formSave.addEventListener('click', () => {
  const name = el.pfName.value.trim();
  const sw = +el.pfShort.value, lw = +el.pfLong.value;
  const rp = +el.pfRsiP.value,  ob = +el.pfOB.value, os = +el.pfOS.value;
  const ts = +el.pfSize.value;
  const trendEma   = el.pfTrendEma.value   ? +el.pfTrendEma.value   : null;
  const stopLoss   = el.pfStopLoss.value   ? +el.pfStopLoss.value   : null;
  const takeProfit = el.pfTakeProfit.value ? +el.pfTakeProfit.value : null;
  const showErr = msg => { el.formErr.textContent = msg; el.formErr.classList.remove('hidden'); };
  if (!name)                                          { showErr('Profile name required.'); return; }
  if (sw >= lw)                                       { showErr('Short window must be less than long window.'); return; }
  if (os >= ob)                                       { showErr('Oversold must be less than overbought.'); return; }
  if (stopLoss && takeProfit && stopLoss >= takeProfit) { showErr('Stop loss % must be less than take profit %.'); return; }

  const profiles = Store.profiles();
  const entry    = { name, shortWindow:sw, longWindow:lw, rsiPeriod:rp, rsiOverbought:ob, rsiOversold:os, tradeSize:ts/100, trendEma, stopLoss, takeProfit, notes:el.pfNotes.value.trim() };
  if (editId) {
    const idx = profiles.findIndex(p => p.id === editId);
    if (idx !== -1) profiles[idx] = { ...profiles[idx], ...entry };
  } else {
    profiles.push({ ...entry, id: uid(), createdAt: Date.now() });
  }
  Store.saveProfiles(profiles);
  el.profileForm.classList.add('hidden');
  editId = null;
  renderProfiles();
  populateProfileDropdown();
});

function renderProfiles() {
  const ps = Store.profiles();
  el.profilesList.innerHTML = '';
  if (!ps.length) { el.profilesList.innerHTML = '<div class="no-profiles-msg">No profiles yet.</div>'; return; }
  ps.forEach(p => {
    const card = document.createElement('div');
    card.className = 'profile-card';
    card.innerHTML = `
      <div class="profile-card-header"><span class="profile-card-name">${p.name}</span></div>
      <div class="profile-card-params">
        <div><div class="profile-param-label">SHORT SMA</div><div class="profile-param-val">${p.shortWindow}</div></div>
        <div><div class="profile-param-label">LONG SMA</div><div class="profile-param-val">${p.longWindow}</div></div>
        <div><div class="profile-param-label">RSI PERIOD</div><div class="profile-param-val">${p.rsiPeriod}</div></div>
        <div><div class="profile-param-label">OB / OS</div><div class="profile-param-val">${p.rsiOverbought}/${p.rsiOversold}</div></div>
        <div><div class="profile-param-label">TRADE SIZE</div><div class="profile-param-val">${Math.round(p.tradeSize * 100)}%</div></div>
        <div><div class="profile-param-label">TREND EMA</div><div class="profile-param-val ${p.trendEma ? '' : 'param-off'}">${p.trendEma ? p.trendEma + '-period' : 'OFF'}</div></div>
        <div><div class="profile-param-label">STOP LOSS</div><div class="profile-param-val ${p.stopLoss ? 'param-sl' : 'param-off'}">${p.stopLoss ? p.stopLoss + '%' : 'OFF'}</div></div>
        <div><div class="profile-param-label">TAKE PROFIT</div><div class="profile-param-val ${p.takeProfit ? 'param-tp' : 'param-off'}">${p.takeProfit ? p.takeProfit + '%' : 'OFF'}</div></div>
      </div>
      ${p.notes ? `<div class="profile-card-notes">${p.notes}</div>` : ''}
      <div class="profile-card-actions">
        <button class="profile-btn edit-btn" data-id="${p.id}">EDIT</button>
        ${p.id !== 'default' ? `<button class="profile-btn delete-btn" data-id="${p.id}">DELETE</button>` : ''}
      </div>`;
    el.profilesList.appendChild(card);
  });

  el.profilesList.querySelectorAll('.edit-btn').forEach(b => b.addEventListener('click', () => {
    const p = Store.profiles().find(x => x.id === b.dataset.id);
    if (!p) return;
    editId = p.id;
    el.formTitle.textContent = 'EDIT PROFILE';
    el.pfName.value  = p.name;          el.pfShort.value = p.shortWindow;
    el.pfLong.value  = p.longWindow;    el.pfRsiP.value  = p.rsiPeriod;
    el.pfOB.value    = p.rsiOverbought; el.pfOS.value    = p.rsiOversold;
    el.pfSize.value  = Math.round(p.tradeSize * 100);
    el.pfTrendEma.value   = p.trendEma   ?? '';
    el.pfStopLoss.value   = p.stopLoss   ?? '';
    el.pfTakeProfit.value = p.takeProfit ?? '';
    el.pfNotes.value = p.notes || '';
    el.formErr.classList.add('hidden');
    el.profileForm.classList.remove('hidden');
    el.profileForm.scrollIntoView({ behavior: 'smooth' });
  }));

  el.profilesList.querySelectorAll('.delete-btn').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.id === 'default') return;
    Store.saveProfiles(Store.profiles().filter(p => p.id !== b.dataset.id));
    renderProfiles();
    populateProfileDropdown();
  }));
}

// ══════════════════════════════════════════════════════════════════
// LIVE TRADING
// ══════════════════════════════════════════════════════════════════

function syncLiveUI() {
  const live = Store.isLiveMode();
  el.modeToggle.classList.toggle('on', live);
  el.paperNotice.classList.toggle('hidden', live);
  el.liveNotice.classList.toggle('hidden', !live);
  el.tbLive.classList.toggle('hidden', !live);
  if (isElectron) {
    window.api.getCredentialStatus().then(s => {
      if (s.hasKey && s.hasSecret) {
        el.apiKey.value    = '••••••••••••••••';
        el.apiSecret.value = '••••••••••••••••';
        el.apiText.textContent = s.encrypted
          ? 'Credentials saved (OS keychain encrypted). Click TEST CONNECTION to verify.'
          : 'Credentials saved (unencrypted fallback). Click TEST CONNECTION to verify.';
      } else {
        el.apiKey.value    = '';
        el.apiSecret.value = '';
      }
    }).catch(() => {});
  }
  updateLiveBalanceHint();
}

el.modeToggle.addEventListener('click', () => {
  if (!Store.isLiveMode()) {
    const active = traders.filter(t => t.status !== 'stopped');
    if (active.length > 0) { el.modalCount.textContent = active.length; el.modal.classList.remove('hidden'); return; }
  }
  Store.setLiveMode(!Store.isLiveMode());
  syncLiveUI();
});

el.modalConfirm.addEventListener('click', () => {
  stopAll();
  traders.length = 0;
  masterHist.clear();
  activeFilter = 'ALL';
  document.querySelectorAll('.tf-btn').forEach(b => b.classList.toggle('active', b.dataset.range === 'ALL'));
  Store.setLiveMode(true);
  el.modal.classList.add('hidden');
  el.mpValue.textContent  = '$0.00';
  el.mpPnl.textContent    = '—';
  el.mpReturn.textContent = '—';
  el.mpBots.textContent   = '0';
  el.mpTrades.textContent = '0';
  el.mpLine.setAttribute('d', '');
  el.mpArea.setAttribute('d', '');
  el.instances.innerHTML  = '';
  updateStopBtn();
  syncLiveUI();
  switchTab('live-trading');
});

el.modalCancel.addEventListener('click', () => el.modal.classList.add('hidden'));
el.modal.addEventListener('click', e => { if (e.target === el.modal) el.modal.classList.add('hidden'); });

document.querySelectorAll('.api-toggle-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const inp  = document.getElementById(btn.dataset.target);
    const show = inp.type === 'password';
    inp.type        = show ? 'text' : 'password';
    btn.textContent = show ? 'HIDE' : 'SHOW';
  });
});

el.saveApi.addEventListener('click', async () => {
  const key    = el.apiKey.value.trim();
  const secret = el.apiSecret.value.trim();
  if (!key || !secret || key.startsWith('•') || secret.startsWith('•')) {
    el.apiText.textContent = 'Please enter new credentials to save.'; return;
  }
  if (!isElectron) { el.apiText.textContent = 'Credential storage requires the desktop app.'; return; }
  el.apiText.textContent = 'Saving…';
  const result = await window.api.saveCredentials(key, secret);
  if (result.ok) {
    el.apiKey.value    = '••••••••••••••••';
    el.apiSecret.value = '••••••••••••••••';
    el.apiDot.className = 'api-status-dot';
    el.apiText.textContent = result.encrypted
      ? 'Credentials saved to OS keychain (encrypted). Click TEST CONNECTION to verify.'
      : 'Credentials saved (unencrypted fallback). Click TEST CONNECTION to verify.';
  } else {
    el.apiText.textContent = 'Save failed: ' + (result.error || 'unknown error');
  }
});

el.clearApi.addEventListener('click', async () => {
  if (!isElectron) return;
  await window.api.clearCredentials();
  el.apiKey.value       = '';
  el.apiSecret.value    = '';
  el.apiDot.className   = 'api-status-dot';
  el.apiText.textContent = 'Credentials cleared.';
  el.liveCard.style.display = 'none';
});

el.apiTestBtn.addEventListener('click', testApi);
el.refreshBal?.addEventListener('click', testApi);

async function testApi() {
  if (!isElectron) { el.apiText.textContent = 'Live API requires the desktop app.'; return; }
  el.apiDot.className    = 'api-status-dot connecting';
  el.apiText.textContent = 'Testing connection…';
  const result = await window.api.binanceRequest('GET', '/api/v3/account', {});
  if (!result.ok) {
    el.apiDot.className    = 'api-status-dot error';
    el.apiText.textContent = 'Error: ' + result.error;
    el.liveCard.style.display = 'none';
    return;
  }
  el.apiDot.className    = 'api-status-dot connected';
  el.apiText.textContent = 'Connected — Binance.US account verified';
  el.liveCard.style.display = 'block';

  const getBalance = a => { const b = result.data.balances.find(x => x.asset === a); return b ? parseFloat(b.free) : 0; };
  if (el.lbUsdCash) el.lbUsdCash.textContent = getBalance('USD').toFixed(4);
  el.lbUsdt.textContent = getBalance('USDT').toFixed(4);
  el.lbBtc.textContent  = getBalance('BTC').toFixed(4);
  el.lbEth.textContent  = getBalance('ETH').toFixed(4);
  el.lbSol.textContent  = getBalance('SOL').toFixed(4);
  el.lbXrp.textContent  = getBalance('XRP').toFixed(4);

  liveAvailableUsd = getBalance('USD') + getBalance('USDT');
  updateLiveBalanceHint();
}

// ══════════════════════════════════════════════════════════════════
// INIT
// ══════════════════════════════════════════════════════════════════

if (!Store.profiles().length) Store.saveProfiles([{ ...DEFAULT_PROFILE, createdAt: Date.now() }]);
Store.initLiveMode();
populateProfileDropdown();
syncLiveUI();
setWsLabel('disconnected');
updateStopBtn();
initFeed();
_tickPrices();
_tickCharts();
