/*
 * worker.js — 정적 자산 + 네이버 시세 프록시
 *
 * 이 저장소는 원래 자산만 올리는 워커였다. 브라우저에서 네이버 금융을 직접
 * 부르면 CORS 에 막히기 때문에, 장중 현재가만 서버(=워커) 쪽에서 대신 받아
 * 돌려주는 경로를 하나 붙인다.
 *
 *   GET /api/price?codes=005930,000660
 *   GET /api/fxgold   환율(무역보험공사 화면의 원천) + 국제 금 시세(네이버)
 *   GET /api/index    코스피·코스닥 지수 (머리글에 띄운다)
 *   GET /api/gold-history  국제 금 최근 1년 종가 (환율·금시세 탭의 그래프)
 *   GET /api/history?code=  일별 종가 2년치 — 시세 파일을 쌓아 두지 않는 종목(ETF 등)용
 *
 * 나머지 요청은 전부 기존처럼 정적 자산으로 넘어간다.
 * (assets 가 먼저 매칭되므로 이 스크립트는 /api/* 처럼 자산이 없는 경로에서만 돈다)
 *
 * 일별 종가는 여전히 GitHub Actions 가 매 거래일 받아 커밋한다. 이 경로는
 * '지금 이 순간의 가격'만 담당한다.
 */

import { fetchFx, fetchGold, fetchGoldHistory } from './fxgold.js';
import { fetchForeign, FOREIGN_MAX_CODES } from './foreign.js';
import { normalizeUsCodes, fetchUsQuotes, fetchUsSearch, US_MAX_CODES } from './usstock.js';

const CACHE_SECONDS = 20;      // 장중이라도 이 정도면 충분하고 네이버 부담도 적다
const PRICE_CACHE_SECONDS = 5; // 종목 현재가 — 화면이 7초마다 받는다. 일봉으로 떨어졌으면 20초
const MAX_CODES = 30;

/**
 * KRX 단축코드. 6자리이고 숫자로 시작하며 숫자·영문 대문자로 된다 — 069500 같은 옛
 * 코드와, 새로 상장한 ETF·종목의 0167A0 같은 코드(2026-12 기준 ETF 1,194개 중 340개).
 * 숫자로 시작해야 하므로 KOSDAQ 같은 지수 이름은 걸러진다.
 */
export const CODE_RE = /^\d[0-9A-Z]{5}$/;

/** 종목코드만 통과시킨다. 프록시가 아무 주소나 부르지 않도록. 소문자로 와도 받는다. */
export function normalizeCodes(raw) {
  const list = String(raw || '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter((s) => CODE_RE.test(s));
  return [...new Set(list)].slice(0, MAX_CODES);
}

/**
 * 네이버 실시간 폴링 응답 파싱.
 *
 * 실제 응답(scripts/fixtures/naver-realtime-005930.json, 2026-09-07 장중 채취):
 *
 *   { "pollingInterval": 7000,
 *     "datas": [ { "itemCode": "005930", "stockName": "삼성전자",
 *                  "closePrice": "265,500", "closePriceRaw": "265500",
 *                  "compareToPreviousClosePrice": "10,000",
 *                  "compareToPreviousPrice": { "code": "2", "text": "상승" },
 *                  "fluctuationsRatio": "3.91", "marketStatus": "OPEN",
 *                  "localTradedAt": "2026-09-07T10:46:48.966129+09:00",
 *                  "overMarketPriceInfo": { ... }, ... } ],
 *     "time": "20260907104648" }
 *
 * ⚠ 처음에는 키를 cd/nv 로 추측해서 짰다. 실제로는 itemCode/closePrice 라
 *   한 종목도 못 건지고 매번 일봉 폴백으로 떨어졌다(source: naver-daily).
 *   지금은 실제 응답을 픽스처로 두고 그것에 맞춰 검증한다.
 *
 * 알아둘 점 두 가지:
 *  - 값이 "265,500" 처럼 쉼표 섞인 문자열이다. Raw 접미사가 붙은 키가
 *    쉼표 없는 값이라 그쪽을 먼저 본다.
 *  - compareToPreviousClosePrice 에는 부호가 없다. 방향은
 *    compareToPreviousPrice.code 로만 알 수 있다(4 하한 · 5 하락이 마이너스).
 *    이걸 놓치면 하락한 날에 상승으로 표시된다.
 */

/** 등락 방향 코드: 1 상한 · 2 상승 · 3 보합 · 4 하한 · 5 하락 */
const FALLING = new Set(['4', '5']);

const numOf = (...vals) => {
  for (const v of vals) {
    if (v === undefined || v === null || v === '') continue;
    const n = Number(String(v).replace(/[,\s]/g, ''));
    if (Number.isFinite(n)) return n;
  }
  return NaN;
};

export function parseRealtime(json) {
  const out = {};
  const rows = [];

  // 종목코드와 가격을 함께 가진 노드만 고른다. overMarketPriceInfo 같은
  // 중첩된 시간외 블록에는 itemCode 가 없어 자연히 걸러진다.
  const walk = (node, depth = 0) => {
    if (!node || depth > 6) return;
    if (Array.isArray(node)) { node.forEach((n) => walk(n, depth + 1)); return; }
    if (typeof node !== 'object') return;
    const code = node.itemCode || node.symbolCode || node.cd;
    const hasPrice = node.closePriceRaw !== undefined
      || node.closePrice !== undefined
      || node.nv !== undefined;
    if (code && hasPrice) rows.push(node);
    for (const k of Object.keys(node)) walk(node[k], depth + 1);
  };
  walk(json);

  for (const r of rows) {
    const code = String(r.itemCode || r.symbolCode || r.cd);
    if (!CODE_RE.test(code) || out[code]) continue;

    const price = numOf(r.closePriceRaw, r.closePrice, r.nv);
    if (!(price > 0)) continue;

    // 크기와 방향이 따로 온다. 부호를 직접 붙여 준다.
    const dirCode = (r.compareToPreviousPrice && r.compareToPreviousPrice.code) ?? r.rf;
    const sign = dirCode !== undefined && dirCode !== null && FALLING.has(String(dirCode)) ? -1 : 1;
    const change = numOf(r.compareToPreviousClosePriceRaw, r.compareToPreviousClosePrice, r.cv);
    const ratio = numOf(r.fluctuationsRatioRaw, r.fluctuationsRatio, r.cr);

    // 그날 장 시작부터 지금까지 쌓인 거래량. 장중에는 아직 끝나지 않은 값이다.
    const volume = numOf(r.accumulatedTradingVolumeRaw, r.accumulatedTradingVolume, r.aq);

    out[code] = {
      price,
      volume: Number.isFinite(volume) && volume >= 0 ? volume : undefined,
      change: Number.isFinite(change) ? sign * Math.abs(change) : 0,
      ratio: Number.isFinite(ratio) ? sign * Math.abs(ratio) : 0,
      name: r.stockName || r.nm || undefined,
      marketStatus: r.marketStatus || r.ms || undefined,
      at: r.localTradedAt || undefined,
    };
  }
  return out;
}

/**
 * 코스피·코스닥 지수. 종목 시세와 같은 네이버 실시간 폴링 서비스의 지수 주소다.
 *
 *   GET https://polling.finance.naver.com/api/realtime/domestic/index/KOSPI,KOSDAQ
 *
 * 실제 응답: scripts/fixtures/naver-index-KOSPI-KOSDAQ.json (2026-12-03 15:21 KST 장중)
 * 모양은 종목과 같다(itemCode·closePrice·compareToPreviousClosePrice·
 * compareToPreviousPrice.code·fluctuationsRatio·marketStatus·localTradedAt) —
 * 전일 대비에 부호가 없고 방향은 code 로만 안다는 것까지 같다. 다만 parseRealtime 은
 * 6자리 종목코드만 받으므로(프록시가 아무 코드나 부르지 않게) 따로 읽는다.
 */
export const INDEX_CODES = ['KOSPI', 'KOSDAQ'];

export function parseIndices(json) {
  const out = [];
  const list = json && Array.isArray(json.datas) ? json.datas : [];
  for (const code of INDEX_CODES) {
    const r = list.find((x) => x && (x.itemCode === code || x.symbolCode === code));
    if (!r) continue;
    const price = numOf(r.closePriceRaw, r.closePrice);
    if (!(price > 0)) continue;
    const sign = FALLING.has(String(r.compareToPreviousPrice && r.compareToPreviousPrice.code)) ? -1 : 1;
    const change = numOf(r.compareToPreviousClosePriceRaw, r.compareToPreviousClosePrice);
    const ratio = numOf(r.fluctuationsRatioRaw, r.fluctuationsRatio);
    out.push({
      code,
      name: r.stockName || code,
      price,
      change: Number.isFinite(change) ? sign * Math.abs(change) : null,
      ratio: Number.isFinite(ratio) ? sign * Math.abs(ratio) : null,
      marketStatus: r.marketStatus || null,          // OPEN · CLOSE …
      at: r.localTradedAt || null,
    });
  }
  return out;
}

/**
 * 해외 지수 — 나스닥 종합과 VN-Index(호치민). 같은 폴링 서비스의 해외 주소다.
 *
 *   GET https://polling.finance.naver.com/api/realtime/worldstock/index/.IXIC,.VNI
 *
 * 실제 응답: scripts/fixtures/naver-worldindex-IXIC-VNI.json (2026-12-24 11:03 KST).
 * 국내와 달리 itemCode 가 없고 reutersCode·indexName 으로 온다. 등락에 부호가 없고 방향을
 * code 로만 아는 것은 같다. VN-Index 는 15분 지연이고, 개장 전(PREOPEN)에는 등락이 0 이다.
 */
export const WORLD_INDICES = [
  { code: '.IXIC', name: '나스닥' },
  { code: '.VNI', name: 'VN-Index' },
];

export function parseWorldIndices(json) {
  const out = [];
  const list = json && Array.isArray(json.datas) ? json.datas : [];
  for (const { code, name } of WORLD_INDICES) {
    const r = list.find((x) => x && x.reutersCode === code);
    if (!r) continue;
    const price = numOf(r.closePriceRaw, r.closePrice);
    if (!(price > 0)) continue;
    const sign = FALLING.has(String(r.compareToPreviousPrice && r.compareToPreviousPrice.code)) ? -1 : 1;
    const change = numOf(r.compareToPreviousClosePriceRaw, r.compareToPreviousClosePrice);
    const ratio = numOf(r.fluctuationsRatioRaw, r.fluctuationsRatio);
    out.push({
      code, name, price, world: true,
      change: Number.isFinite(change) ? sign * Math.abs(change) : null,
      ratio: Number.isFinite(ratio) ? sign * Math.abs(ratio) : null,
      marketStatus: r.marketStatus || null,          // OPEN · CLOSE · PREOPEN …
      delay: Number(r.stockExchangeType && r.stockExchangeType.delayTime) || 0,   // 분
      at: r.localTradedAt || null,                   // 현지 시각(오프셋 붙음)
    });
  }
  return out;
}

/** 국내와 해외를 따로 받는다. 한쪽이 막혀도 다른 쪽은 보여 준다. */
export async function fetchIndices(f = fetch) {
  const get = async (path, parse) => {
    const res = await f(`https://polling.finance.naver.com/api/realtime/${path}`, {
      headers: { 'User-Agent': UA, Referer: 'https://finance.naver.com/' },
    });
    if (!res.ok) throw new Error('지수 HTTP ' + res.status);
    return parse(await res.json());
  };
  const [home, world] = await Promise.allSettled([
    get(`domestic/index/${INDEX_CODES.join(',')}`, parseIndices),
    get(`worldstock/index/${WORLD_INDICES.map((x) => x.code).join(',')}`, parseWorldIndices),
  ]);
  const indices = [home, world].flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  if (!indices.length) {
    const bad = [home, world].find((r) => r.status === 'rejected');
    throw bad ? bad.reason : new Error('지수 응답에서 값을 찾지 못했습니다 (형태가 바뀌었을 수 있습니다)');
  }
  return indices;
}

/**
 * siseJson 일봉 응답에서 마지막 행(오늘)을 뽑는다.
 * 수집 스크립트가 쓰는 것과 같은 형식이라 파싱이 검증돼 있다.
 * 작은따옴표를 쓰는 JS 배열 리터럴이라 그대로 JSON.parse 할 수 없다.
 */
export function parseSiseLast(text) {
  const rows = JSON.parse(String(text).replace(/'/g, '"').replace(/,\s*\]/g, ']'));
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (!Array.isArray(r) || r.length < 5) continue;
    if (!/^\d{8}$/.test(String(r[0]))) continue;
    const price = Number(r[4]);
    const volume = Number(r[5]);
    if (price > 0) {
      return {
        price, date: String(r[0]),
        volume: Number.isFinite(volume) && volume > 0 ? volume : undefined,
      };
    }
  }
  return null;
}

const UA = 'Mozilla/5.0 (compatible; dokkaebi-rebalancer/1.0)';

/**
 * siseJson 일봉 응답 전체 → 시세 파일(dokkaebi/data/prices/*.json)과 같은 모양.
 * 수집 스크립트(fetch-prices.mjs)의 parseSiseJson 과 같은 규칙이다 — 날짜가 8자리가
 * 아닌 줄(머리줄)과 종가가 0 이하인 줄은 버리고, 거래량이 빠진 날은 0 으로 둔다.
 * 일곱 번째 칸(외국인소진율)은 하루 늦게 채워지는 값이라 쓰지 않는다.
 */
export function parseSiseSeries(text) {
  const rows = JSON.parse(String(text).replace(/'/g, '"').replace(/,\s*\]/g, ']'));
  const dates = [], close = [], volume = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!Array.isArray(r) || r.length < 5) continue;
    const d = String(r[0]).trim();
    if (!/^\d{8}$/.test(d)) continue;
    const px = Number(r[4]);
    if (!Number.isFinite(px) || px <= 0) continue;
    dates.push(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`);
    close.push(px);
    const v = Number(r[5]);
    volume.push(Number.isFinite(v) && v >= 0 ? v : 0);
  }
  return { dates, close, volume };
}

/** 이만큼 받는다 — 추세 차트의 1년 창과 120일선을 채우고도 남는다 */
export const HISTORY_DAYS = 730;

export async function fetchHistory(code, f = fetch, now = new Date()) {
  const start = new Date(now.getTime() - HISTORY_DAYS * 86400000);
  const url = 'https://api.finance.naver.com/siseJson.naver'
    + `?symbol=${code}&requestType=1&startTime=${ymd(start)}&endTime=${ymd(now)}&timeframe=day`;
  const res = await f(url, { headers: { 'User-Agent': UA, Referer: `https://finance.naver.com/item/main.naver?code=${code}` } });
  if (!res.ok) throw new Error('siseJson HTTP ' + res.status);
  const s = parseSiseSeries(await res.text());
  if (!s.dates.length) throw new Error('일별 시세가 없습니다');
  return { code, source: 'naver-daily', ...s };
}
const ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');

async function fetchRealtime(codes, f = fetch) {
  const url = `https://polling.finance.naver.com/api/realtime/domestic/stock/${codes.join(',')}`;
  const res = await f(url, { headers: { 'User-Agent': UA, Referer: 'https://finance.naver.com/' } });
  if (!res.ok) throw new Error('realtime HTTP ' + res.status);
  return parseRealtime(await res.json());
}

async function fetchDailyLast(code, f = fetch) {
  // 오늘 하루만 요청한다. 장중에도 그날 캔들이 갱신돼 현재가 역할을 한다.
  const now = new Date();
  const start = new Date(now.getTime() - 10 * 86400000); // 휴장 대비 여유
  const url = 'https://api.finance.naver.com/siseJson.naver'
    + `?symbol=${code}&requestType=1&startTime=${ymd(start)}&endTime=${ymd(now)}&timeframe=day`;
  const res = await f(url, { headers: { 'User-Agent': UA, Referer: `https://finance.naver.com/item/main.naver?code=${code}` } });
  if (!res.ok) throw new Error('siseJson HTTP ' + res.status);
  return parseSiseLast(await res.text());
}

/** 시세 조회 본체. 테스트에서 fetch 를 갈아끼울 수 있도록 인자로 받는다. */
export async function collectPrices(codes, f = fetch) {
  const prices = {};
  const errors = {};
  let source = 'naver-realtime';

  try {
    const live = await fetchRealtime(codes, f);
    Object.assign(prices, live);
    // 200 이 왔는데 한 건도 못 뽑았다면 응답 형태가 바뀐 것이다.
    // 조용히 일봉으로 떨어지면 원인을 찾을 수 없으므로 반드시 남긴다.
    if (!Object.keys(live).length) {
      errors._realtime = '실시간 응답에서 종목을 하나도 찾지 못했습니다 (형태가 바뀌었을 수 있습니다)';
    }
  } catch (e) {
    errors._realtime = String(e.message || e);
  }

  // 실시간에서 못 받은 종목만 일봉으로 메운다
  const missing = codes.filter((c) => !prices[c]);
  if (missing.length) {
    source = Object.keys(prices).length ? 'naver-mixed' : 'naver-daily';
    for (const c of missing) {
      try {
        const d = await fetchDailyLast(c, f);
        if (d) prices[c] = { price: d.price, volume: d.volume, change: 0, ratio: 0, date: d.date };
        else errors[c] = '가격을 찾지 못했습니다';
      } catch (e) {
        errors[c] = String(e.message || e);
      }
    }
  }

  return { asOf: new Date().toISOString(), source, prices, errors };
}

/*
 * 환율·금시세는 1분만 둔다. 환율은 몇 분마다 새로 고시되고(하루 350회 남짓),
 * 금 국제시세도 그만큼 움직인다. 누가 탭을 열어 두어도 원천을 1분에 한 번 넘게
 * 부르지 않는다.
 */
const FXGOLD_CACHE_SECONDS = 60;
/** 원천 하나가 늘어져도 화면 전체가 기다리지 않도록 */
const FXGOLD_TIMEOUT_MS = 9000;

const withTimeout = (f, ms) => (u, o = {}) => f(u, {
  ...o, signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined,
});

/**
 * 환율과 금을 따로 받는다. 한쪽이 막혀도 다른 쪽은 보여 준다 — 원천이 서로
 * 다른 곳이라 한쪽이 멈췄다고 다른 쪽까지 비울 까닭이 없다.
 */
export async function collectFxGold(f = fetch, now = Date.now()) {
  const tf = withTimeout(f, FXGOLD_TIMEOUT_MS);
  const [fx, gold] = await Promise.allSettled([fetchFx(tf, now), fetchGold(tf, now)]);
  const why = (r) => String((r.reason && (r.reason.name === 'TimeoutError' ? '응답이 너무 늦습니다' : r.reason.message)) || r.reason);
  return {
    asOf: new Date(now).toISOString(),
    fx: fx.status === 'fulfilled'
      ? { source: 'ksure-einfomax', rows: fx.value }
      : { source: 'ksure-einfomax', error: why(fx) },
    gold: gold.status === 'fulfilled'
      ? { source: 'naver', ...gold.value }
      : { source: 'naver', error: why(gold) },
  };
}

const json = (body, status = 200, maxAge = CACHE_SECONDS) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    // 배포된 페이지와 같은 출처라 CORS 가 필수는 아니지만,
    // 로컬 개발이나 단일 파일 버전에서도 쓸 수 있게 열어 둔다.
    'access-control-allow-origin': '*',
    'cache-control': `public, max-age=${maxAge}`,
  },
});

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === '/api/price') {
      if (request.method !== 'GET') return json({ error: 'GET 만 지원합니다' }, 405);

      const codes = normalizeCodes(url.searchParams.get('codes'));
      if (!codes.length) {
        return json({ error: 'codes 파라미터에 6자리 종목코드를 넣으세요' }, 400);
      }

      // 같은 요청이 몰려도 네이버를 반복해서 부르지 않도록 엣지 캐시를 쓴다
      const key = new Request(`${url.origin}/api/price?codes=${codes.join(',')}`, request);
      const cache = caches.default;
      const hit = await cache.match(key);
      if (hit) return hit;

      let payload;
      try {
        payload = await collectPrices(codes);
      } catch (e) {
        return json({ error: '시세 조회 실패', detail: String(e.message || e) }, 502);
      }

      const res = json(payload, 200, payload.source === 'naver-realtime' ? PRICE_CACHE_SECONDS : CACHE_SECONDS);
      if (Object.keys(payload.prices).length) ctx.waitUntil(cache.put(key, res.clone()));
      return res;
    }

    if (url.pathname === '/api/history') {
      if (request.method !== 'GET') return json({ error: 'GET 만 지원합니다' }, 405);
      const code = normalizeCodes(url.searchParams.get('code'))[0];
      if (!code) return json({ error: 'code 에 종목코드 하나를 넣으세요 (예: 069500, 0167A0)' }, 400);
      const key = new Request(`${url.origin}/api/history?code=${code}`, request);
      const cache = caches.default;
      const hit = await cache.match(key);
      if (hit) return hit;
      try {
        // 하루 한 번 바뀌는 값이다(장중 현재가는 /api/price 가 따로 맡는다). 1시간 둔다.
        const res = json({ asOf: new Date().toISOString(), ...(await fetchHistory(code)) }, 200, 3600);
        ctx.waitUntil(cache.put(key, res.clone()));
        return res;
      } catch (e) {
        return json({ error: '일별 시세 조회 실패', code, detail: String(e.message || e) }, 502);
      }
    }

    /*
     * 미국 주식 현재가·시간외 (usstock.js). 로이터 코드(NVDA.O · KO · BRKb)를 받는다.
     * 대소문자를 바꾸면 다른 코드라 그대로 넘긴다. 시간외는 한국 낮에도 돌아가므로
     * 국내처럼 장 시간으로 거르지 않는다.
     */
    if (url.pathname === '/api/us') {
      if (request.method !== 'GET') return json({ error: 'GET 만 지원합니다' }, 405);
      const codes = normalizeUsCodes(url.searchParams.get('codes'));
      if (!codes.length) return json({ error: `codes 에 미국 종목 코드를 넣으세요 (예: NVDA.O, KO — 최대 ${US_MAX_CODES}개)` }, 400);
      const key = new Request(`${url.origin}/api/us?codes=${codes.map(encodeURIComponent).join(',')}`, request);
      const cache = caches.default;
      const hit = await cache.match(key);
      if (hit) return hit;
      try {
        const { quotes, missing } = await fetchUsQuotes(codes);
        const res = json({ asOf: new Date().toISOString(), source: 'naver-worldstock', quotes, missing });
        if (Object.keys(quotes).length) ctx.waitUntil(cache.put(key, res.clone()));
        return res;
      } catch (e) {
        return json({ error: '미국 주식 시세 조회 실패', detail: String(e.message || e) }, 502);
      }
    }

    if (url.pathname === '/api/us-search') {
      if (request.method !== 'GET') return json({ error: 'GET 만 지원합니다' }, 405);
      const q = String(url.searchParams.get('q') || '').trim().slice(0, 40);
      if (!q) return json({ error: 'q 에 종목 이름이나 티커를 넣으세요 (예: 엔비디아, AAPL)' }, 400);
      const key = new Request(`${url.origin}/api/us-search?q=${encodeURIComponent(q.toLowerCase())}`, request);
      const cache = caches.default;
      const hit = await cache.match(key);
      if (hit) return hit;
      try {
        // 종목 목록은 자주 바뀌지 않는다 — 하루 둔다
        const res = json({ q, items: await fetchUsSearch(q) }, 200, 86400);
        ctx.waitUntil(cache.put(key, res.clone()));
        return res;
      } catch (e) {
        return json({ error: '종목 검색 실패', detail: String(e.message || e) }, 502);
      }
    }

    // 당일 외국인 매수·매도·순매수 — 장중 추정, 저녁에 확정 (foreign.js)
    if (url.pathname === '/api/foreign') {
      if (request.method !== 'GET') return json({ error: 'GET 만 지원합니다' }, 405);
      const codes = normalizeCodes(url.searchParams.get('codes')).slice(0, FOREIGN_MAX_CODES);
      if (!codes.length) return json({ error: 'codes 파라미터에 6자리 종목코드를 넣으세요' }, 400);
      const key = new Request(`${url.origin}/api/foreign?codes=${codes.join(',')}`, request);
      const cache = caches.default;
      const hit = await cache.match(key);
      if (hit) return hit;
      const { items, errors } = await fetchForeign(codes, withTimeout(fetch, FXGOLD_TIMEOUT_MS));
      if (!Object.keys(items).length) return json({ error: '외국인 매매 조회 실패', errors }, 502);
      const res = json({ asOf: new Date().toISOString(), source: 'naver-stock', items, errors }, 200, 60);
      ctx.waitUntil(cache.put(key, res.clone()));
      return res;
    }

    if (url.pathname === '/api/gold-history') {
      if (request.method !== 'GET') return json({ error: 'GET 만 지원합니다' }, 405);
      const key = new Request(`${url.origin}/api/gold-history`, request);
      const cache = caches.default;
      const hit = await cache.match(key);
      if (hit) return hit;
      try {
        const h = await fetchGoldHistory(withTimeout(fetch, FXGOLD_TIMEOUT_MS));
        // 하루에 한 번 바뀌는 값이다. 다섯 쪽을 받아야 하니 1시간 둔다(빠진 쪽이 있으면 5분).
        const res = json({ asOf: new Date().toISOString(), source: 'naver', ...h }, 200, h.partial ? 300 : 3600);
        ctx.waitUntil(cache.put(key, res.clone()));
        return res;
      } catch (e) {
        return json({ error: '국제 금 종가 조회 실패', detail: String(e.message || e) }, 502);
      }
    }

    if (url.pathname === '/api/index') {
      if (request.method !== 'GET') return json({ error: 'GET 만 지원합니다' }, 405);
      const key = new Request(`${url.origin}/api/index`, request);
      const cache = caches.default;
      const hit = await cache.match(key);
      if (hit) return hit;
      try {
        const res = json({ asOf: new Date().toISOString(), indices: await fetchIndices() });
        ctx.waitUntil(cache.put(key, res.clone()));
        return res;
      } catch (e) {
        return json({ error: '지수 조회 실패', detail: String(e.message || e) }, 502);
      }
    }

    if (url.pathname === '/api/fxgold') {
      if (request.method !== 'GET') return json({ error: 'GET 만 지원합니다' }, 405);
      const key = new Request(`${url.origin}/api/fxgold`, request);
      const cache = caches.default;
      const hit = await cache.match(key);
      if (hit) return hit;

      const payload = await collectFxGold();
      const res = json(payload, 200, FXGOLD_CACHE_SECONDS);
      // 둘 다 실패한 응답은 두지 않는다 — 다음 사람이 곧바로 다시 받아 보게.
      if (payload.fx.rows || payload.gold.price) ctx.waitUntil(cache.put(key, res.clone()));
      return res;
    }

    // 그 외는 기존대로 정적 자산
    return env.ASSETS.fetch(request);
  },
};
