// ── Technical indicators — pure functions, no side effects ───────

// Standard SMA — O(period), avoids full-array slice on every tick
export function calcSMA(prices, period) {
  const len = prices.length;
  if (len < period) return null;
  let sum = 0;
  for (let i = len - period; i < len; i++) sum += prices[i];
  return sum / period;
}

// Wilder's smoothed RSI — recomputes from window tail
export function calcRSI(prices, period) {
  if (prices.length < period + 1) return null;
  const s = prices.slice(-(period + 1));
  let g = 0, l = 0;
  for (let i = 1; i < s.length; i++) {
    const d = s[i] - s[i - 1];
    if (d > 0) g += d; else l += Math.abs(d);
  }
  const ag = g / period, al = l / period;
  return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}

// Exponential Moving Average — used for trend filter
export function calcEMA(prices, period) {
  if (prices.length < period) return null;
  const k = 2 / (period + 1);
  let ema = prices.slice(0, period).reduce((s, v) => s + v, 0) / period;
  for (let i = period; i < prices.length; i++) ema = prices[i] * k + ema * (1 - k);
  return ema;
}

// SVG path builder for sparklines
export function buildPath(vals, w, h) {
  if (vals.length < 2) return ['', ''];
  const mn = Math.min(...vals), mx = Math.max(...vals), rng = mx - mn || 1;
  const pts = vals.map((v, i) => {
    const x = (i / (vals.length - 1)) * w;
    const y = h - ((v - mn) / rng) * (h - 6) - 3;
    return `${x},${y}`;
  });
  const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p}`).join(' ');
  return [line, `${line} L ${w},${h} L 0,${h} Z`];
}

// ── Ring buffer — O(1) push, never shifts large arrays ────────────
export class RingBuffer {
  constructor(capacity) {
    this.cap  = capacity;
    this.buf  = new Array(capacity);
    this.head = 0;
    this.size = 0;
  }
  push(val) {
    this.buf[this.head] = val;
    this.head = (this.head + 1) % this.cap;
    if (this.size < this.cap) this.size++;
  }
  // Returns a plain array in insertion order (oldest → newest)
  toArray() {
    if (this.size === 0) return [];
    if (this.size < this.cap) return this.buf.slice(0, this.size);
    const tail = this.head % this.cap;
    return [...this.buf.slice(tail), ...this.buf.slice(0, tail)];
  }
  get length() { return this.size; }
  last() {
    if (this.size === 0) return undefined;
    return this.buf[(this.head - 1 + this.cap) % this.cap];
  }
  clear() { this.head = 0; this.size = 0; }
}
