// ── Asset definitions ─────────────────────────────────────────────
// stepSize = Binance.US LOT_SIZE filter — quantity must be a multiple of this
export const ASSETS = {
  BTC: { symbol:'BTCUSDT', stream:'btcusdt', label:'BTC/USDT', decimals:5, stepSize:0.00001,  priceDecimals:2 },
  ETH: { symbol:'ETHUSDT', stream:'ethusdt', label:'ETH/USDT', decimals:4, stepSize:0.0001,   priceDecimals:2 },
  SOL: { symbol:'SOLUSDT', stream:'solusdt', label:'SOL/USDT', decimals:2, stepSize:0.01,     priceDecimals:3 },
  XRP: { symbol:'XRPUSDT', stream:'xrpusdt', label:'XRP/USDT', decimals:0, stepSize:1,        priceDecimals:4 },
};

export const DEFAULT_PROFILE = {
  id:'default', name:'Default',
  shortWindow:5, longWindow:20,
  rsiPeriod:14, rsiOverbought:70, rsiOversold:30,
  tradeSize:0.25,
  trendEma:  null,   // e.g. 200 — only trade in EMA trend direction; null = disabled
  stopLoss:  null,   // e.g. 5   — exit if position drops X% below avg cost; null = disabled
  takeProfit:null,   // e.g. 10  — exit if position gains X% above avg cost; null = disabled
  notes:'Standard SMA crossover with RSI filter.',
  createdAt: 0,
};

export const STRAT_TICK_MS   = 15000;
export const HIST_CAP        = 20000;  // max price history points per asset
export const MASTER_HIST_CAP = 20000;  // max master portfolio history points

export const ASSET_COLORS = { BTC:'#f7931a', ETH:'#627eea', SOL:'#9945ff', XRP:'#00aae4' };

// ── Formatters ────────────────────────────────────────────────────
const _usdFmt = new Intl.NumberFormat('en-US', {
  style:'currency', currency:'USD', minimumFractionDigits:2, maximumFractionDigits:2,
});
export const fmt$  = n => _usdFmt.format(n);
export const fmtA  = (n, a) => n.toFixed(ASSETS[a]?.decimals ?? 4) + ' ' + a;
export const fmtP  = (n, a) => '$' + n.toFixed(ASSETS[a]?.priceDecimals ?? 2);
export const uid   = () => Math.random().toString(36).slice(2, 10);

// ── Warmup progress helper (used by card renderers) ───────────────
export function warmupInfo(t) {
  const done = t.warmupTicks >= t.warmupNeeded;
  const pct  = Math.min((t.warmupTicks / t.warmupNeeded) * 100, 100);
  const eta  = done ? '' : `WARMING UP — ${t.warmupTicks}/${t.warmupNeeded} ticks (~${Math.ceil((t.warmupNeeded - t.warmupTicks) * STRAT_TICK_MS / 60000)}m)`;
  return { done, pct, eta };
}
