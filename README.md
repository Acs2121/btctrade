# ₿ BTC Auto-Trader — Desktop App (Vanilla JS)

A Bitcoin paper-trading bot built with **Electron + pure HTML/CSS/JavaScript** — zero frameworks, zero build step.

---

## Requirements

- **Node.js** v16+ → https://nodejs.org

---

## Run Instantly (no build needed)

```bash
# 1. Install Electron
npm install

# 2. Launch the app
npm start
```

That's it. The app opens immediately.

---

## Build a Distributable

```bash
# macOS
npm run build-mac

# Windows
npm run build-win

# Linux
npm run build-linux
```

Output lands in the `dist/` folder:
- **macOS** → `.dmg`
- **Windows** → `.exe` installer + portable
- **Linux** → `.AppImage` + `.deb`

---

## Project Structure

```
btc-trader-js/
├── electron/
│   ├── main.js        ← Electron main process
│   └── preload.js     ← IPC bridge (context isolation)
├── src/
│   ├── index.html     ← App shell & markup
│   ├── css/
│   │   └── style.css  ← All styles
│   └── js/
│       └── trader.js  ← Trading bot logic (vanilla JS)
└── package.json
```

---

## Strategy

**SMA Crossover + RSI Filter**

| Parameter       | Value      |
|-----------------|------------|
| Short SMA       | 5 periods  |
| Long SMA        | 20 periods |
| RSI period      | 14         |
| RSI overbought  | 70         |
| RSI oversold    | 30         |
| Trade size      | 25% / signal |
| Price interval  | 15 seconds |

- **BUY** — SMA(5) crosses above SMA(20) AND RSI < 70
- **SELL** — SMA(5) crosses below SMA(20) AND RSI > 30

---

> ⚠️ Paper trading only. No real money is ever used.
