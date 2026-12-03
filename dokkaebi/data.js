/*
 * data.js — 시세 데이터 계층
 *
 * 우선순위:
 *   1) 사용자가 직접 붙여넣은 CSV (localStorage)
 *   2) data/prices/<code>.json  ← scripts/fetch-prices.mjs 또는 GitHub Actions가 생성
 *   3) 데모 데이터 (가상 시뮬레이션) — 실데이터가 없어도 앱을 바로 써볼 수 있게
 *
 * 3번은 어디까지나 엔진 시연용 가짜 데이터이며, UI에서 항상 '데모'로 표시된다.
 */

// 걷어낸 CSV 직접 입력이 쓰던 키. 남아 있으면 init 에서 지우기만 한다.
const LS_CUSTOM = 'dokkaebi.customSeries.v1';

export const DEMO_START = '2021-09-01';
export const DEMO_END = '2026-08-31';

/* ────────────────────────── 난수 (재현 가능) ────────────────────────── */

function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 표준정규 난수 (Box–Muller) */
function gauss(rnd) {
  let u = 0, v = 0;
  while (u === 0) u = rnd();
  while (v === 0) v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/* ────────────────────────── 영업일 생성 ────────────────────────── */

function businessDays(from, to) {
  const out = [];
  const d = new Date(from + 'T00:00:00Z');
  const end = new Date(to + 'T00:00:00Z');
  while (d <= end) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/* ────────────────────────── 데모 데이터 생성 ────────────────────────── */

let _demoDates = null;
let _marketFactor = null;
const _sectorFactor = {};

function demoDates() {
  if (!_demoDates) _demoDates = businessDays(DEMO_START, DEMO_END);
  return _demoDates;
}

/** 시장 공통 요인 — 모든 종목이 공유하므로 종목 간 상관이 자연스럽게 생긴다 */
function marketFactor() {
  if (_marketFactor) return _marketFactor;
  const n = demoDates().length;
  const rnd = mulberry32(hashSeed('KOSPI-market-factor'));
  const dailyVol = 0.16 / Math.sqrt(252);
  const dailyDrift = 0.05 / 252;
  const r = new Array(n).fill(0);
  for (let i = 1; i < n; i++) r[i] = dailyDrift + gauss(rnd) * dailyVol;
  _marketFactor = r;
  return r;
}

function sectorFactor(sector) {
  if (_sectorFactor[sector]) return _sectorFactor[sector];
  const n = demoDates().length;
  const rnd = mulberry32(hashSeed('sector:' + sector));
  const dailyVol = 0.14 / Math.sqrt(252);
  const r = new Array(n).fill(0);
  for (let i = 1; i < n; i++) r[i] = gauss(rnd) * dailyVol;
  _sectorFactor[sector] = r;
  return r;
}

/**
 * 종목 코드로부터 결정적으로 생성되는 가상 시세.
 * 시장요인 + 섹터요인 + 개별요인의 3-factor 구조라 상관관계가 현실과 비슷하게 나온다.
 */
export function generateDemoSeries(code, meta = {}) {
  const dates = demoDates();
  const n = dates.length;
  const rnd = mulberry32(hashSeed('stock:' + code));

  const beta = 0.6 + rnd() * 1.0;                    // 0.6 ~ 1.6
  const idioVol = (0.18 + rnd() * 0.30) / Math.sqrt(252); // 연 18% ~ 48%
  const sectorBeta = 0.4 + rnd() * 0.8;
  const drift = (-0.06 + rnd() * 0.16) / 252;        // 연 -6% ~ +10%

  // ETF는 시장 그 자체에 가깝게
  const isEtf = meta.market === 'ETF';
  const b = isEtf ? 1.0 : beta;
  const iv = isEtf ? 0.02 / Math.sqrt(252) : idioVol;
  const sb = isEtf ? 0 : sectorBeta;

  const mkt = marketFactor();
  const sec = sb ? sectorFactor(meta.sector || 'etc') : null;

  // 먼저 수익률 경로(상대가격)를 만든 뒤, 마지막 가격이 국내 개별주에서 흔한
  // 가격대에 오도록 경로 전체를 스케일한다. 가격에 상한을 걸어 잘라내면
  // 경로가 평평해져 백테스트가 왜곡되므로 이 방식을 쓴다.
  const rel = new Array(n);
  rel[0] = 1;
  for (let i = 1; i < n; i++) {
    const r = drift + b * mkt[i] + (sec ? sb * sec[i] : 0) + gauss(rnd) * iv;
    rel[i] = rel[i - 1] * Math.exp(r);
  }

  const priceBuckets = [4500, 13000, 32000, 68000, 120000, 240000];
  const endPrice = priceBuckets[Math.floor(rnd() * priceBuckets.length)] * (0.75 + rnd() * 0.5);
  const scale = endPrice / rel[n - 1];

  const close = new Array(n);
  for (let i = 0; i < n; i++) close[i] = Math.max(50, Math.round(rel[i] * scale));

  return {
    code,
    name: meta.name || code,
    market: meta.market || '',
    sector: meta.sector || '',
    source: 'demo',
    demo: true,
    dates,
    close,
  };
}

/* ────────────────────────── CSV 파싱 ────────────────────────── */

/* ────────────────────────── 저장소 ────────────────────────── */

export const store = {
  universe: [],        // [{code,name,market,sector}]
  etfs: [],            // [{code,name,market:'ETF',sector:갈래}] — ⭐ 관심종목 검색용(시세는 없다)
  available: new Set(),// 실제 시세 파일이 있는 코드
  updated: null,       // 실데이터 최종 갱신일
  cache: {},           // code → series
  mode: 'demo',        // 'real' | 'demo' | 'mixed'

  /** 유니버스와 실데이터 인덱스를 읽어들인다 */
  async init() {
    // 단일 파일(standalone) 빌드에서는 유니버스가 페이지에 미리 심어져 있다.
    this.universe = (globalThis.__DOKKAEBI_UNIVERSE__ || []).slice();
    try {
      const u = await fetch('./data/universe.json', { cache: 'no-cache' }).then((r) => {
        if (!r.ok) throw new Error('no universe');
        return r.json();
      });
      if (u.stocks && u.stocks.length) this.universe = u.stocks;
    } catch {
      /* 심어둔 목록을 그대로 사용 */
    }

    /*
     * ETF 목록(코드·이름). ⭐ 관심종목에서 이름으로 고르고, 담은 ETF 의 이름을 보여 주는 데만
     * 쓴다. 없으면(단일 파일로 열었는데 심어 둔 것도 없을 때) 코드로 담을 수는 있다.
     */
    const toEtf = (list) => (list || []).map((e) => ({ code: e.code, name: e.name, market: 'ETF', sector: e.kind || '' }));
    this.etfs = toEtf(globalThis.__DOKKAEBI_ETF__);
    try {
      const e = await fetch('./data/etf.json', { cache: 'no-cache' }).then((r) => {
        if (!r.ok) throw new Error('no etf');
        return r.json();
      });
      if (e.etfs && e.etfs.length) this.etfs = toEtf(e.etfs);
    } catch {
      /* 심어둔 목록을 그대로 사용 */
    }

    try {
      const idx = await fetch('./data/index.json', { cache: 'no-cache' }).then((r) => {
        if (!r.ok) throw new Error('no index');
        return r.json();
      });
      this.available = new Set((idx.stocks || []).map((s) => s.code));
      this.updated = idx.updated || null;
      // 인덱스에만 있는 종목도 유니버스에 병합
      const known = new Set(this.universe.map((s) => s.code));
      for (const s of idx.stocks || []) if (!known.has(s.code)) this.universe.push(s);
    } catch {
      this.available = new Set();
    }

    // CSV 직접 입력 기능을 걷어냈다. 예전에 넣어 둔 값이 남아 있으면 지운다.
    try { localStorage.removeItem(LS_CUSTOM); } catch { /* noop */ }

    const realCount = this.available.size;
    this.realCount = realCount;
    this.mode = realCount === 0 ? 'demo'
      : this.available.size >= this.universe.length ? 'real'
      : 'mixed';
    return this;
  },

  meta(code) {
    return this.universe.find((s) => s.code === code)
      || this.etfs.find((s) => s.code === code)
      || { code, name: code, market: '', sector: '' };
  },

  isEtf(code) {
    return !this.universe.some((s) => s.code === code) && this.etfs.some((s) => s.code === code);
  },

  /** 시세 조회 — 실데이터가 있으면 그것, 없으면 데모(가상) */
  async series(code) {
    if (this.cache[code]) return this.cache[code];

    if (this.available.has(code)) {
      try {
        const s = await fetch(`./data/prices/${code}.json`, { cache: 'no-cache' }).then((r) => {
          if (!r.ok) throw new Error('404');
          return r.json();
        });
        s.demo = false;
        this.cache[code] = s;
        return s;
      } catch { /* 실패 시 데모로 폴백 */ }
    }

    const s = generateDemoSeries(code, this.meta(code));
    this.cache[code] = s;
    return s;
  },

  async seriesMap(codes) {
    const out = {};
    await Promise.all(codes.map(async (c) => { out[c] = await this.series(c); }));
    return out;
  },

  isDemo(code) {
    return !this.available.has(code);
  },

  /*
   * ── 실제 시세만 ──────────────────────────────────────────────────────────
   * series() 는 시세 파일이 없으면 데모(가상) 시세를 만든다. ①~④ 는 그것으로 전략을
   * 연습해 보라는 뜻이라 '데모' 표시를 달고 쓰지만, ⭐ 관심종목은 실제 매도 판단을 하는
   * 곳이라 가상 값이 섞이면 안 된다 — 가상 종가가 현재가로, 비어 있던 기준단가로까지
   * 들어갈 수 있었다.
   *
   * realSeries() 는 시세 파일 → 워커(/api/history, 네이버 일별 2년치) 순으로 찾고,
   * 둘 다 없으면 null 이다. 데모는 만들지 않는다. ETF 처럼 시세를 쌓아 두지 않는 종목은
   * 뒤의 길로 온다.
   */
  remote: {},          // code → series (워커에서 받은 것)
  remoteFailAt: {},    // code → 마지막으로 실패한 시각(ms) — 1분 안에는 다시 부르지 않는다

  async realSeries(code) {
    /*
     * 시세 파일이 있어도 오래 멈춰 있으면 쓰지 않는다. 종목 목록에서 빠지거나 상장폐지된
     * 종목은 파일만 남고 더는 갱신되지 않는다(069500 KODEX 200 이 2026-09-04 에서 석 달
     * 멈춰 있었다 — 지금은 수집기가 그런 파일을 지운다). 그 마지막 종가를 현재가·기준단가로
     * 쓰면 묵은 값이 된다 — 그럴 땐 워커에서 새로 받는다.
     */
    if (this.available.has(code)) {
      const s = await this.series(code);
      if (s && !s.demo && !this.isStale(s)) return s;
    }
    if (this.remote[code]) return this.remote[code];
    if (Date.now() - (this.remoteFailAt[code] || 0) < 60 * 1000) return null;
    try {
      const r = await fetch(`./api/history?code=${encodeURIComponent(code)}`, { cache: 'no-cache' });
      if (!r.ok) throw new Error(`서버 응답 ${r.status}`);
      const j = await r.json();
      if (!Array.isArray(j.dates) || !Array.isArray(j.close) || !j.close.length
          || j.dates.length !== j.close.length) throw new Error('일별 시세가 비어 있습니다');
      const meta = this.meta(code);
      const s = { code, name: meta.name, market: meta.market, dates: j.dates, close: j.close,
        volume: Array.isArray(j.volume) && j.volume.length === j.close.length ? j.volume : undefined,
        demo: false, remote: true, source: j.source || 'naver-daily' };
      this.remote[code] = s;
      return s;
    } catch (e) {
      this.remoteFailAt[code] = Date.now();
      console.warn(`[시세] ${code} 일별 시세를 받지 못했습니다 — 가상 시세로 채우지 않습니다`, e.message);
      return null;
    }
  },

  /** 시세 파일의 마지막 날이 전체 최신일(updated)보다 7일 넘게 뒤처졌는가 */
  isStale(s) {
    if (!this.updated || !s || !Array.isArray(s.dates) || !s.dates.length) return false;
    const last = Date.parse(s.dates[s.dates.length - 1] + 'T00:00:00Z');
    const head = Date.parse(String(this.updated).slice(0, 10) + 'T00:00:00Z');
    return Number.isFinite(last) && Number.isFinite(head) && head - last > 7 * 864e5;
  },

  /** { code: series | null } — null 은 '모른다' 이다(가상 값으로 채우지 않는다) */
  async realSeriesMap(codes) {
    const out = {};
    await Promise.all(codes.map(async (c) => { out[c] = await this.realSeries(c); }));
    return out;
  },
};
