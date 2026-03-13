import { ASSETS, DEFAULT_PROFILE, STRAT_TICK_MS } from './constants.js';
import { calcSMA, calcRSI, calcEMA } from './indicators.js';
import { Store } from './store.js';
import { livePrices, isElectron, getWsConnected } from './state.js';

// Truncate quantity DOWN to the nearest valid LOT_SIZE step.
// Binance rejects any quantity that isn't an exact multiple of stepSize.
// We floor (never round up) to avoid accidentally exceeding balance.
function floorToStep(qty, asset) {
  const { stepSize, decimals } = ASSETS[asset];
  return parseFloat((Math.floor(qty / stepSize) * stepSize).toFixed(decimals));
}

export class Trader {
  constructor({ id, label, profileId, asset, allocatedBalance, isLiveMode }) {
    this.id              = id;
    this.label           = label;
    this.profileId       = profileId;
    this.asset           = asset;
    this.startBalance    = allocatedBalance;
    this.isLiveMode      = isLiveMode;
    this.status          = 'running';
    this.balance         = allocatedBalance;
    this.assetHeld       = 0;
    this.priceHistory    = [];   // plain array; capped at longWindow+rsiPeriod+10
    this.portfolioHist   = [];
    this.trades          = [];
    this.lastSignal      = '—';
    this._isOrderPending = false;
    this._cachedWinRate  = null;
    this._liveSynced     = false;
    this._syncTimer      = null;
    this.warmupTicks     = 0;
    this.warmupNeeded    = Math.max(DEFAULT_PROFILE.longWindow, DEFAULT_PROFILE.rsiPeriod + 1) + 5;
    this.lastError       = null;
    this._costBasis      = 0;   // USD invested in current open position
    this.onFill          = null; // set by deployTrader — triggers immediate UI re-render
    this._timer = setInterval(() => this._tick(), STRAT_TICK_MS);
  }

  // Profile read with fallback — called once per render, not per field access
  get profile() {
    const ps = Store.profiles();
    return ps.find(x => x.id === this.profileId) || ps[0] || { ...DEFAULT_PROFILE };
  }

  get currentPrice()   { return livePrices[this.asset] || null; }
  get portfolioValue() {
    const p = this.currentPrice;
    return p ? this.balance + this.assetHeld * p : this.balance;
  }
  get pnl()     { return this.portfolioValue - this.startBalance; }
  get pnlPct()  { return (this.pnl / this.startBalance) * 100; }
  get allocPct() {
    const p = this.currentPrice;
    if (!p || !this.assetHeld) return 0;
    return (this.assetHeld * p / this.portfolioValue) * 100;
  }
  get costBasis()     { return this._costBasis; }
  get avgCost()       { return this.assetHeld > 0 ? this._costBasis / this.assetHeld : 0; }
  get unrealizedPnl() {
    const p = this.currentPrice;
    if (!p || !this.assetHeld) return 0;
    return (this.assetHeld * p) - this._costBasis;
  }

  // Win rate — cached, only recalculated after a new trade
  get winRate() {
    if (this._cachedWinRate !== null) return this._cachedWinRate;
    const ordered  = [...this.trades].reverse(); // oldest first
    const buyStack = [], pairs = [];
    for (const t of ordered) {
      if (t.type === 'BUY')  buyStack.push(t.price);
      if (t.type === 'SELL' && buyStack.length) pairs.push({ buy: buyStack.pop(), sell: t.price });
    }
    if (!pairs.length) { this._cachedWinRate = null; return null; }
    const wins = pairs.filter(p => p.sell > p.buy).length;
    this._cachedWinRate = { rate: (wins / pairs.length) * 100, wins, total: pairs.length };
    return this._cachedWinRate;
  }

  pause()  { this.status = 'paused'; }
  resume() { this.status = 'running'; }
  stop()   { this.status = 'stopped'; clearInterval(this._timer); clearInterval(this._syncTimer); }

  // Sync real Binance holdings into internal state.
  // IMPORTANT: Only assetHeld is pulled from the exchange. this.balance is NOT
  // overridden with the full account cash — the allocated budget is tracked by
  // the internal ledger so the bot never tries to spend more than assigned to it.
  async syncLiveBalance() {
    if (!this.isLiveMode || !isElectron) return;
    try {
      const result = await window.api.binanceRequest('GET', '/api/v3/account', {});
      if (!result.ok) return;
      const findFree = sym => {
        const b = result.data.balances.find(x => x.asset === sym);
        return b ? parseFloat(b.free) : 0;
      };
      this.assetHeld = findFree(this.asset);
      if (!this._liveSynced) {
        const usdAvail = findFree('USD') + findFree('USDT');
        const price    = this.currentPrice || 0;
        if (usdAvail < this.balance) this.balance = usdAvail;
        this.startBalance = this.balance + this.assetHeld * price;
        this._liveSynced  = true;
      }
    } catch (e) {
      console.error('[LiveSync]', e.message);
    }
  }

  // Backfill priceHistory from the global assetHistory ring buffer so warmup
  // is instant on deploy instead of waiting for fresh ticks from scratch.
  seed(historicalPrices) {
    const p          = this.profile;
    const maxHistory = Math.max(p.longWindow, p.rsiPeriod + 1) + 5;
    const slice      = historicalPrices.slice(-maxHistory);
    this.priceHistory = slice;
    this.warmupTicks  = Math.min(slice.length, maxHistory);
    this.warmupNeeded = maxHistory;
  }

  startLiveSync() {
    if (!this.isLiveMode) return;
    this.syncLiveBalance();  // immediate sync right on deploy
    this._syncTimer = setInterval(() => this.syncLiveBalance(), 30000);
  }

  manualBuy() {
    const price = this.currentPrice;
    if (!price || this.balance < 10) return;
    const p     = this.profile;
    const spend = this.balance * p.tradeSize;
    const qty   = spend / price;
    if (this.isLiveMode) {
      this._executeLiveOrder('BUY', qty, spend, price, p);
    } else {
      this.balance   -= spend;
      this.assetHeld += qty;
      this._rec('BUY', price, qty, spend, 'manual');
    }
  }

  manualSell() {
    const price = this.currentPrice;
    if (!price || this.assetHeld < 0.000001) return;
    const p    = this.profile;
    const qty  = this.assetHeld * p.tradeSize;
    const recv = qty * price;
    if (this.isLiveMode) {
      this._executeLiveOrder('SELL', qty, recv, price, p);
    } else {
      this.balance   += recv;
      this.assetHeld -= qty;
      this._rec('SELL', price, qty, recv, 'manual');
    }
  }

  _tick() {
    const price = this.currentPrice;
    if (!price || !getWsConnected()) return;

    const p = this.profile;

    // Maintain a rolling price window just large enough for all indicators
    const maxHistory = Math.max(p.longWindow, p.rsiPeriod + 1, p.trendEma || 0) + 5;
    this.warmupNeeded = maxHistory;
    this.priceHistory.push(price);
    if (this.priceHistory.length > maxHistory) this.priceHistory.shift();
    this.warmupTicks = Math.min(this.priceHistory.length, maxHistory);

    const rsi  = calcRSI(this.priceHistory, p.rsiPeriod);
    const smaS = calcSMA(this.priceHistory, p.shortWindow);
    const smaL = calcSMA(this.priceHistory, p.longWindow);
    const ema  = p.trendEma ? calcEMA(this.priceHistory, p.trendEma) : null;

    this.portfolioHist.push({ time: Date.now(), value: this.portfolioValue });
    if (this.portfolioHist.length > 120) this.portfolioHist.shift();

    if (smaS !== null && smaL !== null)
      this.lastSignal = smaS > smaL ? 'BUY' : smaS < smaL ? 'SELL' : 'HOLD';

    if (this.status !== 'running') return;
    if (this._isOrderPending) return;

    // ── Stop Loss / Take Profit — checked BEFORE warmup guard ──
    // These must fire even during indicator warmup to protect open positions.
    if (this.assetHeld > 0.000001 && this.avgCost > 0) {
      const pctChange = ((price - this.avgCost) / this.avgCost) * 100;
      const exitReason =
        (p.stopLoss   && pctChange <= -Math.abs(p.stopLoss))  ? 'stop-loss'   :
        (p.takeProfit && pctChange >= Math.abs(p.takeProfit)) ? 'take-profit' : null;
      if (exitReason) {
        const qty = this.assetHeld, recv = qty * price;
        this.lastSignal = 'SELL';
        if (this.isLiveMode) {
          this._executeLiveOrder('SELL', qty, recv, price, p);
        } else {
          this.balance += recv; this.assetHeld -= qty;
          this._rec('SELL', price, qty, recv, exitReason);
        }
        return;
      }
    }

    // Indicators not ready yet — don't attempt signal-based entries
    if (smaS === null || smaL === null || rsi === null) return;

    // ── Trend EMA filter — only trade in the direction of the trend ──
    const trendBullish = !p.trendEma || ema === null || price > ema;
    const trendBearish = !p.trendEma || ema === null || price < ema;

    // ── Signal execution ──
    if (smaS > smaL && rsi < p.rsiOverbought && trendBullish && this.balance >= 10) {
      const spend = this.balance * p.tradeSize, qty = spend / price;
      if (this.isLiveMode) {
        this._executeLiveOrder('BUY', qty, spend, price, p);
      } else {
        this.balance   -= spend;
        this.assetHeld += qty;
        this._rec('BUY', price, qty, spend, 'auto');
      }
    } else if (smaS < smaL && rsi > p.rsiOversold && trendBearish && this.assetHeld > 0.000001) {
      const qty = this.assetHeld * p.tradeSize, recv = qty * price;
      if (this.isLiveMode) {
        this._executeLiveOrder('SELL', qty, recv, price, p);
      } else {
        this.balance   += recv;
        this.assetHeld -= qty;
        this._rec('SELL', price, qty, recv, 'auto');
      }
    }
  }

  async _executeLiveOrder(side, qty, value, price, profile) {
    const MIN_NOTIONAL = 10;
    if (value < MIN_NOTIONAL) {
      this.lastError = `Order skipped — $${value.toFixed(2)} is below Binance.US $${MIN_NOTIONAL} minimum. Increase allocation or raise trade size.`;
      if (window._logError) window._logError('ORDER SKIPPED', `${side} ${this.asset} — order value $${value.toFixed(2)} below $${MIN_NOTIONAL} minimum`, '');
      if (this.onFill) this.onFill();
      return;
    }

    this._isOrderPending = true;
    if (this.onFill) this.onFill();  // show pending state immediately
    try {
      const safeQty = floorToStep(qty, this.asset);
      const result  = await window.api.binanceRequest('POST', '/api/v3/order', {
        symbol:   ASSETS[this.asset].symbol,
        side,
        type:     'MARKET',
        quantity: safeQty.toFixed(ASSETS[this.asset].decimals),
      });

      if (!result.ok) {
        const errMsg = result.error || 'Order rejected by Binance.US';
        this.lastError = errMsg.includes('MIN_NOTIONAL') || errMsg.includes('NOTIONAL')
          ? `Order too small — minimum trade value is $${MIN_NOTIONAL}`
          : errMsg;
        console.error(`[Live Order] ${side} failed:`, result.error);
        if (window._logError) window._logError('ORDER FAILED', `${side} ${this.asset} — ${result.error}`, '');
        return;
      }

      const fill        = result.data;
      const filledQty   = parseFloat(fill?.executedQty         || '0');
      const filledValue = parseFloat(fill?.cummulativeQuoteQty || '0');

      if (filledQty <= 0 || filledValue <= 0) {
        const status = fill?.status || 'UNKNOWN';
        this.lastError = `Order ${status} — nothing filled (value may be below $${MIN_NOTIONAL} minimum)`;
        if (window._logError) window._logError('ORDER NOT FILLED', `${side} ${this.asset} — status: ${status}`, '');
        return;
      }

      this.lastError = null;
      if (side === 'BUY') {
        this.balance   -= filledValue;
        this.assetHeld += filledQty;
        this._rec('BUY',  price, filledQty, filledValue, 'live');
      } else {
        this.balance   += filledValue;
        this.assetHeld -= filledQty;
        this._rec('SELL', price, filledQty, filledValue, 'live');
      }

      setTimeout(() => this.syncLiveBalance(), 2000);
      if (window.api.tradeFlash) window.api.tradeFlash();

    } catch (e) {
      this.lastError = e.message;
      console.error(`[Live Order] Exception:`, e.message);
      if (window._logError) window._logError('ORDER EXCEPTION', e.message, '');
    } finally {
      this._isOrderPending = false;
      if (this.onFill) this.onFill();  // re-render card after every outcome
    }
  }

  _rec(type, price, amount, value, source) {
    this._cachedWinRate = null;
    if (this.portfolioHist.length > 0)
      this.portfolioHist[this.portfolioHist.length - 1].trade = { type };
    // Track cost basis — BUY adds USD spent; SELL reduces proportionally to qty sold
    if (type === 'BUY') {
      this._costBasis += value;
    } else if (type === 'SELL') {
      const heldBefore = this.assetHeld + amount;
      this._costBasis  = heldBefore > 0 ? this._costBasis * (this.assetHeld / heldBefore) : 0;
    }
    this.trades.unshift({ type, price, amount, value, source, time: Date.now(), traderId: this.id, traderLabel: this.label, asset: this.asset });
    if (this.trades.length > 200) this.trades.pop();
  }
}
