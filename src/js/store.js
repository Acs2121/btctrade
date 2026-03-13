import { DEFAULT_PROFILE } from './constants.js';

// ── Store — profiles and live-mode flag (credentials live in OS keychain via main) ──
export const Store = {
  _cache: null,

  profiles() {
    if (this._cache) return this._cache;
    try {
      this._cache = JSON.parse(localStorage.getItem('is_profiles')) || [{ ...DEFAULT_PROFILE, createdAt: Date.now() }];
    } catch {
      this._cache = [{ ...DEFAULT_PROFILE, createdAt: Date.now() }];
    }
    return this._cache;
  },

  saveProfiles(p) {
    this._cache = p;
    localStorage.setItem('is_profiles', JSON.stringify(p));
  },

  isLiveMode()   { return localStorage.getItem('is_live_mode') === 'true'; },
  setLiveMode(v) { localStorage.setItem('is_live_mode', String(v)); },
  initLiveMode() {
    // On first ever launch write 'false' so we never accidentally start in live mode
    if (localStorage.getItem('is_live_mode') === null)
      localStorage.setItem('is_live_mode', 'false');
  },
};
