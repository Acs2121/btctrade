// ── Shared runtime state accessed by both the Trader class and the UI layer ──
//
// livePrices is an object — exported by reference so mutations are visible to all importers.
// wsConnected is a boolean primitive — requires getter/setter so the Trader class reads
// the current value on every tick without re-importing.

export const livePrices = {};

export const isElectron = typeof window !== 'undefined' && typeof window.api !== 'undefined';

let _wsConnected = false;
export const getWsConnected = () => _wsConnected;
export const setWsConnected = v  => { _wsConnected = v; };
