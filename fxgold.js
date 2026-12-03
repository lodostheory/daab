/*
 * fxgold.js — 환율(무역보험공사 화면의 원천)과 금 국제시세를 받아 온다
 *
 * worker.js 가 GET /api/fxgold 로 내보낸다. 두 곳 모두 브라우저에서 바로 부르면
 * CORS 에 막히고, 무역보험공사 원천은 머리말까지 따지므로 워커가 대신 받는다.
 *
 * ── 환율 ─────────────────────────────────────────────────────────────────
 * 무역보험공사 '환율 변동 정보' 화면(ksure.or.kr/rh-fx/cntnts/i-504/web.do)에는
 * 표가 없다. 연합인포맥스가 만든 iframe 을 띄울 뿐이고, 그 iframe 은
 * "KEB하나은행에서 고시되는 실시간 환율(매매기준율)" 을 socket.io 로 받는다.
 * 같은 서버가 HTTP 로 한 번에 주는 길이 있어 그것을 쓴다.
 *
 *   POST https://ksureapi.einfomax.co.kr/requestsubject
 *        param[]=CURR@USDKRW@KEB&param[]=…
 *
 * 응답은 JSON 배열이고, 원소 하나하나가 **다시 JSON 문자열** 이다.
 * 실제 원문: scripts/fixtures/einfomax-requestsubject.json (2026-09-28 13:53 KST)
 *
 * 알아둘 점 세 가지(모두 러너에서 받아 보고 확인했다):
 *  - Referer·Origin 없이 부르면 200 에 **빈 배열** 을 준다. 오류가 아니라 빈 값이
 *    오므로, 머리말을 빠뜨리면 '환율이 없다' 로 조용히 보인다. 그래서 빈 배열도
 *    실패로 친다.
 *  - DIFF 에는 부호가 붙어 오지만, 방향의 기준은 DIFFSIGN 이다(2 상승 · 5 하락,
 *    1 상한 · 4 하한 · 3 보합 — 증권 쪽과 같은 규칙). 둘이 어긋나면 DIFFSIGN 을 믿는다.
 *  - 무역보험공사 화면에는 교차 환율 셋(USD/JPY·EUR/USD·USD/CNY)도 있지만 원천에서
 *    2024-03-28 11:17:52 에 멈춰 있다(원본 화면은 날짜 없이 그 값을 그대로 띄운다).
 *    그래서 아예 청하지 않는다. 원화 환율도 고시 시각을 함께 내려, 혹시 멈추면
 *    화면이 '오래된 값' 이라고 말할 수 있게 한다.
 *
 * JPY 는 100엔당, VND 는 100동당 원이다(860.81 원/100엔 · 5.02 원/100동).
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

export const FX_ENDPOINT = 'https://ksureapi.einfomax.co.kr/requestsubject';
const FX_REFERER = 'https://ksureapi.einfomax.co.kr/v2/datafeed/ksure/exchange1.html';

/**
 * 무역보험공사 iframe 이 보여 주는 원화 환율 넷에, 같은 원천(KEB 고시)의 호주 달러·
 * 베트남 동을 더한다. 무역보험공사 화면에는 없지만 같은 요청으로 함께 온다.
 * (교차 환율 셋은 원천에서 2024-03-28 에 멈춰 있어 뺐다. 위 설명 참고.)
 */
export const FX_PAIRS = [
  { code: 'CURR@USDKRW@KEB', pair: 'USD/KRW', name: '미국 달러', unit: '1달러' },
  { code: 'CURR@JPYKRW@KEB', pair: 'JPY/KRW', name: '일본 엔', unit: '100엔' },
  { code: 'CURR@EURKRW@KEB', pair: 'EUR/KRW', name: '유로', unit: '1유로' },
  { code: 'CURR@CNYKRW@KEB', pair: 'CNY/KRW', name: '중국 위안', unit: '1위안' },
  { code: 'CURR@AUDKRW@KEB', pair: 'AUD/KRW', name: '호주 달러', unit: '1호주달러' },
  // 동은 엔처럼 100동당 원으로 고시된다(5.02 원/100동, 2026-12-03 확인)
  { code: 'CURR@VNDKRW@KEB', pair: 'VND/KRW', name: '베트남 동', unit: '100동' },
];

/** 이만큼 지난 고시는 '오래된 값' 으로 표시한다. 주말·연휴를 넉넉히 넘기는 길이. */
export const FX_STALE_DAYS = 7;

const numOf = (v) => {
  if (v === undefined || v === null) return NaN;
  const s = String(v).replace(/[,\s]/g, '');
  return s === '' ? NaN : Number(s);
};

/** '20260928' + '135303' → '2026-09-28T13:53:03+09:00' */
function kstIso(date, time) {
  const d = String(date || '').trim();
  const t = String(time || '').trim().padStart(6, '0');
  if (!/^\d{8}$/.test(d) || !/^\d{6}$/.test(t)) return null;
  return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}+09:00`;
}

/** 등락 방향: 1 상한 · 2 상승 · 3 보합 · 4 하한 · 5 하락 */
function signOf(diffSign, diff) {
  const s = String(diffSign || '').trim();
  if (s === '1' || s === '2') return 1;
  if (s === '4' || s === '5') return -1;
  if (s === '3') return 0;
  return Math.sign(diff) || 0;
}

/**
 * /requestsubject 응답 → 표 한 줄씩.
 * @param {Array<string|object>} json 응답 본문(JSON.parse 한 것)
 * @param {number} now 지금(ms) — 멈춘 값 판정용
 * @returns {Array<object>} FX_PAIRS 순서. 응답에 없는 통화쌍은 빠진다.
 */
export function parseFx(json, now = Date.now()) {
  if (!Array.isArray(json)) return [];
  const byCode = {};
  for (const item of json) {
    let o = item;
    if (typeof item === 'string') {
      try { o = JSON.parse(item); } catch { continue; }
    }
    if (!o || typeof o !== 'object' || !o.OutBlock || !o.code) continue;
    byCode[String(o.code).trim()] = o.OutBlock;
  }

  const rows = [];
  for (const p of FX_PAIRS) {
    const b = byCode[p.code];
    if (!b) continue;
    const base = numOf(b.CLOSE);
    if (!(base > 0)) continue;
    const rawDiff = numOf(b.DIFF);
    const sign = signOf(b.DIFFSIGN, rawDiff);
    const change = Number.isFinite(rawDiff) ? sign * Math.abs(rawDiff) : null;
    const prev = change === null ? NaN : base - change;
    const at = kstIso(b.DATE, b.TRTIME);
    const atMs = at ? Date.parse(at) : NaN;
    const opt = (v) => { const n = numOf(v); return n > 0 ? n : null; };
    rows.push({
      pair: p.pair, name: p.name, unit: p.unit,
      base,                                   // 매매기준율
      change,                                 // 전일 대비(부호 있음)
      ratio: prev > 0 ? (change / prev) * 100 : null,
      open: opt(b.OPEN), high: opt(b.HIGH), low: opt(b.LOW),
      // 원천이 이 칸을 비워 보내면 null — 0 으로 지어내지 않는다
      cashBuy: opt(b.CASHOFFERRATE),          // 현찰 살 때
      cashSell: opt(b.CASHBIDRATE),           // 현찰 팔 때
      sendRate: opt(b.TELEOFFERRATE),         // 송금 보낼 때
      receiveRate: opt(b.TELEBIDRATE),        // 송금 받을 때
      round: numOf(b.TIMES) > 0 ? numOf(b.TIMES) : null,   // 고시 회차
      at,
      stale: Number.isFinite(atMs) ? now - atMs > FX_STALE_DAYS * 864e5 : true,
    });
  }
  return rows;
}

/** 환율을 받는다. 테스트에서 fetch 를 갈아끼울 수 있도록 인자로 받는다. */
export async function fetchFx(f = fetch, now = Date.now()) {
  const body = FX_PAIRS.map((p) => 'param%5B%5D=' + encodeURIComponent(p.code)).join('&');
  const res = await f(FX_ENDPOINT, {
    method: 'POST',
    body,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'User-Agent': UA,
      // 이 둘이 없으면 200 에 빈 배열이 온다(위 설명 참고)
      Referer: FX_REFERER,
      Origin: 'https://ksureapi.einfomax.co.kr',
      'X-Requested-With': 'XMLHttpRequest',
    },
  });
  if (!res.ok) throw new Error('환율 원천 HTTP ' + res.status);
  const rows = parseFx(await res.json(), now);
  if (!rows.length) throw new Error('환율 원천이 빈 값을 주었습니다 (머리말 조건이 바뀌었을 수 있습니다)');
  return rows;
}

/*
 * ── 국제 금 시세 (네이버) ───────────────────────────────────────────────────
 * 네이버 증권 '국제 금' 과 같은 값이다 — 뉴욕상품거래소(COMEX) 금 선물 최근월물,
 * 달러/트로이온스, 10분 지연.
 *
 *   GET https://api.stock.naver.com/marketindex/metals/GCcv1          지금 값·시고저·52주
 *   GET https://api.stock.naver.com/marketindex/metals/GCcv1/prices   최근 일별 종가
 *
 * 원문: scripts/fixtures/naver-gold-GCcv1.json · naver-gold-GCcv1-prices.json
 * (2026-09-28 14:20 KST, 러너에서 받은 응답. 쓰는 키만 남겼고 값은 그대로다.)
 *
 * 처음에는 한국금거래소(koreagoldx.co.kr)의 매매기준가를 받으려 했으나, 그곳은
 * 해외 서버와 Cloudflare 워커의 접속을 모두 403 으로 막는다(배포 뒤 확인). 네이버는
 * 워커에서 받아진다 — /api/price 가 이미 그렇게 쓰고 있다.
 *
 * 알아둘 점:
 *  - 값은 "4,225.20" 처럼 쉼표 섞인 문자열이다.
 *  - 전일 대비의 방향 기준은 fluctuationsType.code 다(2 상승 · 5 하락, 1 상한 ·
 *    4 하한 · 3 보합). 증권 쪽과 같은 규칙이라 어긋나면 그쪽을 믿는다.
 *  - 시각(localTradedAt)은 거래소 현지 시각(-05:00 등)으로 온다. 화면에는 한국
 *    시각으로 바꿔 적는다.
 */

export const NAVER_GOLD = 'https://api.stock.naver.com/marketindex/metals/GCcv1';
const NAVER_REFERER = 'https://m.stock.naver.com/marketindex/metals/GCcv1';

/** 이만큼 지난 시세는 오래된 값으로 표시한다(국제 시장은 주말·연휴에 쉰다). */
export const GOLD_STALE_DAYS = 5;

/** 등락 방향 코드 → 부호 */
function signOfType(t, fallback) {
  const c = String((t && t.code) || '').trim();
  if (c === '1' || c === '2') return 1;
  if (c === '4' || c === '5') return -1;
  if (c === '3') return 0;
  return Math.sign(fallback) || 0;
}

/** 어떤 시각(오프셋 포함 ISO)을 한국 시각 ISO 로. 읽을 수 없으면 null */
export function toKstIso(iso) {
  const ms = Date.parse(String(iso || ''));
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + 9 * 3600e3).toISOString().slice(0, 19) + '+09:00';
}

/** 부호가 붙은 전일 대비·등락률 */
function signedMove(o) {
  const d = numOf(o.fluctuations), r = numOf(o.fluctuationsRatio);
  const sign = signOfType(o.fluctuationsType, Number.isFinite(d) ? d : r);
  return {
    change: Number.isFinite(d) ? sign * Math.abs(d) : null,
    ratio: Number.isFinite(r) ? sign * Math.abs(r) : null,
  };
}

/** '26.12.' → '2026년 12월물' */
function contractMonth(m) {
  const x = /^(\d{2})\.(\d{2})\.?$/.exec(String(m || '').trim());
  return x ? `20${x[1]}년 ${Number(x[2])}월물` : null;
}

/**
 * 네이버 국제 금 상세 응답 → 화면에 쓸 값.
 * @returns {object|null} 가격을 읽지 못하면 null
 */
export function parseNaverGold(d, now = Date.now()) {
  if (!d || typeof d !== 'object') return null;
  const price = numOf(d.closePrice);
  if (!(price > 0)) return null;
  const info = {};
  for (const it of Array.isArray(d.marketIndexTotalInfos) ? d.marketIndexTotalInfos : []) {
    if (it && it.code) info[it.code] = numOf(it.value);
  }
  const pos = (...vs) => { for (const v of vs) { const n = numOf(v); if (n > 0) return n; } return null; };
  const { change, ratio } = signedMove(d);
  const at = toKstIso(d.localTradedAt);
  return {
    name: d.name || '국제 금',
    price,                                         // USD/트로이온스
    change, ratio,
    prevClose: pos(info.lastClosePrice, change !== null ? price - change : null),
    open: pos(info.openPrice, d.openPrice),
    high: pos(info.highPrice, d.highPrice),
    low: pos(info.lowPrice, d.lowPrice),
    high52: pos(info.highPriceOf52weeks, d.highPriceOf52Weeks),
    low52: pos(info.lowPriceOf52weeks),
    unit: d.unit === 'USD/OZS' ? 'USD/T.oz' : (d.unit || 'USD/T.oz'),
    exchange: (d.stockExchangeType && (d.stockExchangeType.name || d.stockExchangeType.nameKor)) || 'COMEX',
    contract: contractMonth(d.month),
    delay: d.delayTimeName || null,                // '10분 지연'
    trading: d.marketStatus === 'OPEN',            // 지금 거래 중인가
    at,
    stale: at ? now - Date.parse(at) > GOLD_STALE_DAYS * 864e5 : true,
  };
}

/** 최근 일별 종가 → [{date:'2026-09-25', close, change, ratio}] (최근 것부터) */
export function parseNaverGoldDaily(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const o of list) {
    if (!o || typeof o !== 'object') continue;
    const close = numOf(o.closePrice);
    // 날짜는 거래소 현지 날짜 그대로(그날 장이 끝난 날). 한국 시각으로 바꾸면 하루 밀려 보인다.
    const date = (/^(\d{4}-\d{2}-\d{2})/.exec(String(o.localTradedAt || '')) || [])[1];
    if (!(close > 0) || !date) continue;
    out.push({ date, close, ...signedMove(o) });
  }
  return out;
}

/** 국제 금 시세를 받는다. 일별 종가는 곁들이는 것이라 실패해도 지금 값은 돌려준다. */
export async function fetchGold(f = fetch, now = Date.now()) {
  const headers = { 'User-Agent': UA, Referer: NAVER_REFERER, Accept: 'application/json' };
  const [res, hist] = await Promise.allSettled([
    f(NAVER_GOLD, { headers }),
    f(NAVER_GOLD + '/prices?page=1&pageSize=10', { headers }),
  ]);
  if (res.status !== 'fulfilled') throw res.reason;
  if (!res.value.ok) throw new Error('네이버 국제 금 HTTP ' + res.value.status);
  const gold = parseNaverGold(await res.value.json(), now);
  if (!gold) throw new Error('네이버 응답에서 국제 금 시세를 찾지 못했습니다 (형태가 바뀌었을 수 있습니다)');

  let daily = [], dailyError = null;
  try {
    if (hist.status !== 'fulfilled') throw hist.reason;
    if (!hist.value.ok) throw new Error('HTTP ' + hist.value.status);
    daily = parseNaverGoldDaily(await hist.value.json()).slice(0, 5);
  } catch (e) {
    dailyError = String(e.message || e);
  }
  return { ...gold, daily, dailyError };
}

/*
 * ── 국제 금 1년치 종가 ─────────────────────────────────────────────────────
 * 같은 주소(/prices)를 페이지로 넘겨 받는다. 네이버는 pageSize 를 60 까지만 받는다
 * (61 이상이면 400: "pageSize: must be less than or equal to 60"). 60개가 석 달쯤이라
 * 1년을 채우려면 다섯 쪽(300개, 2026-12-03 기준 2025-09-24 까지)을 받아 최근 365일만
 * 남긴다. 쪽들은 겹치지 않고 이어진다(러너에서 확인).
 * 원문: scripts/fixtures/naver-gold-GCcv1-prices-5pages.json (쪽 배열, 값은 그대로)
 *
 * 하루에 한 번 바뀌는 값이라 워커가 엣지에 1시간 둔다(/api/gold-history).
 */
export const GOLD_HISTORY_PAGES = 5;
export const GOLD_HISTORY_DAYS = 365;

/**
 * 쪽들을 하나로 — 날짜(거래소 날짜) 오름차순, 같은 날은 하나만, 마지막 날부터 365일.
 * @param {Array<Array<object>>} pages
 * @returns {Array<{date:string, close:number}>}
 */
export function mergeGoldHistory(pages, days = GOLD_HISTORY_DAYS) {
  const byDate = new Map();
  for (const page of Array.isArray(pages) ? pages : []) {
    for (const r of parseNaverGoldDaily(page)) if (!byDate.has(r.date)) byDate.set(r.date, r.close);
  }
  const rows = [...byDate].map(([date, close]) => ({ date, close })).sort((a, b) => (a.date < b.date ? -1 : 1));
  if (!rows.length) return rows;
  const last = Date.parse(rows[rows.length - 1].date + 'T00:00:00Z');
  const from = new Date(last - days * 864e5).toISOString().slice(0, 10);
  return rows.filter((r) => r.date >= from);
}

export async function fetchGoldHistory(f = fetch) {
  const headers = { 'User-Agent': UA, Referer: NAVER_REFERER, Accept: 'application/json' };
  const got = await Promise.allSettled(Array.from({ length: GOLD_HISTORY_PAGES }, (_, i) =>
    f(`${NAVER_GOLD}/prices?page=${i + 1}&pageSize=60`, { headers })
      .then(async (r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })));
  // 첫 쪽(가장 최근)이 없으면 그림이 오늘과 이어지지 않는다 — 실패로 친다
  if (got[0].status !== 'fulfilled') throw new Error('네이버 국제 금 종가 ' + (got[0].reason && got[0].reason.message || got[0].reason));
  const pages = [];
  let missing = 0;
  // 앞쪽부터 이어진 데까지만 쓴다. 가운데 한 쪽이 빠지면 그 뒤를 이으면 그림에 구멍이 난다.
  for (const g of got) { if (g.status !== 'fulfilled') { missing = GOLD_HISTORY_PAGES - pages.length; break; } pages.push(g.value); }
  const rows = mergeGoldHistory(pages);
  if (!rows.length) throw new Error('네이버 응답에서 국제 금 종가를 찾지 못했습니다');
  return { rows, partial: missing > 0 };
}
