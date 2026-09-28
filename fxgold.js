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
 *  - USD/JPY·EUR/USD·USD/CNY 는 2024-03-28 11:17:52 에서 멈춰 있다. 원본 화면도 이
 *    값을 날짜 없이 그대로 보여 준다. 여기서는 고시 시각을 함께 내려 화면이 '멈춘
 *    값' 이라고 말할 수 있게 한다 — 2년 묵은 엔화 환율을 오늘 값처럼 보여 주지 않는다.
 *
 * JPY 는 100엔당 원이다(860.81 원/100엔).
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

export const FX_ENDPOINT = 'https://ksureapi.einfomax.co.kr/requestsubject';
const FX_REFERER = 'https://ksureapi.einfomax.co.kr/v2/datafeed/ksure/exchange1.html';

/** 무역보험공사 iframe 이 보여 주는 순서 그대로 — 원화 네 개, 그다음 교차 환율 셋 */
export const FX_PAIRS = [
  { code: 'CURR@USDKRW@KEB', pair: 'USD/KRW', name: '미국 달러', unit: '1달러' },
  { code: 'CURR@JPYKRW@KEB', pair: 'JPY/KRW', name: '일본 엔', unit: '100엔' },
  { code: 'CURR@EURKRW@KEB', pair: 'EUR/KRW', name: '유로', unit: '1유로' },
  { code: 'CURR@CNYKRW@KEB', pair: 'CNY/KRW', name: '중국 위안', unit: '1위안' },
  { code: 'CURR@USDJPY@KEB', pair: 'USD/JPY', name: '달러-엔', unit: '1달러' },
  { code: 'CURR@EURUSD@KEB', pair: 'EUR/USD', name: '유로-달러', unit: '1유로' },
  { code: 'CURR@USDCNY@KEB', pair: 'USD/CNY', name: '달러-위안', unit: '1달러' },
];

/** 이만큼 지난 고시는 '멈춘 값' 으로 표시한다. 주말·연휴를 넉넉히 넘기는 길이. */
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
      // 원화 환율에만 있다. 교차 환율에는 이 칸이 없다.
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
 * ── 금 국제시세 ────────────────────────────────────────────────────────────
 * 한국금거래소 첫 화면(koreagoldx.co.kr)의 두 덩어리를 가져온다.
 *
 *  1) 매매기준가 — '국제기준시세(USD/T.oz)' 와 '기준환율(KRW/USD)', 고시시간.
 *     POST /api/main/chart 응답의 standardPrice 가 채운다(첫 화면 스크립트의
 *     standardPrice() 함수). mp_ask 가 국제기준시세, exchange_rate 가 기준환율,
 *     turm_* 가 전일 대비다.
 *  2) 실시간 국제시세(LIVE SPOT PRICES) — 금·은·백금·팔라듐의 Bid/Ask(USD/T.oz).
 *     POST /api/main 응답의 marketPriceList.
 *
 * 원문: scripts/fixtures/koreagoldx-standard-price.json · koreagoldx-api-main.json
 * (2025-10-13 보관본. 사이트가 해외 서버의 접속을 막아 러너에서 직접 받을 수 없어
 * web.archive.org 에 남은 응답으로 모양을 확인했다.)
 *
 * 알아둘 점:
 *  - 사이트의 jQuery 는 모든 요청에 X-CSRF-Token 을 붙인다(첫 화면 <meta name=
 *    "csrf-token"> 의 값). 그래서 첫 화면을 한 번 받아 토큰과 세션 쿠키를 얻은 뒤
 *    같은 쿠키로 POST 한다.
 *  - GitHub 러너(미국 Azure)에서는 모든 주소가 403 이다(server: awselb/2.0). 머리말을
 *    브라우저처럼 갖춰도 같았다 — 요청 모양이 아니라 접속한 곳으로 거른다. 워커에서
 *    받을 수 있는지는 배포해 보아야 안다. 막히면 그 사실을 그대로 화면에 낸다.
 */

export const GOLD_BASE = 'https://www.koreagoldx.co.kr';

/** 첫 화면 LIVE SPOT 순서 그대로 */
export const METALS = [
  { key: 'au', name: '금', eng: 'Gold' },
  { key: 'ag', name: '은', eng: 'Silver' },
  { key: 'pt', name: '백금', eng: 'Platinum' },
  { key: 'pd', name: '팔라듐', eng: 'Palladium' },
];
const METAL_BY_TYPE = { Au: '금', Ag: '은', Pt: '백금', Pd: '팔라듐' };

/** '2025-10-13 17:49:55' → '2025-10-13T17:49:55+09:00' (사이트 시각은 한국 시각이다) */
function goldIso(s) {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)/.exec(String(s || '').trim());
  if (!m) return null;
  return `${m[1]}T${m[2].length === 5 ? m[2] + ':00' : m[2]}+09:00`;
}

/** 이만큼 지난 고시는 멈춘 값으로 표시한다(국제 시장은 주말에 쉰다). */
export const GOLD_STALE_DAYS = 5;

/**
 * 매매기준가(standardPrice) → 화면에 쓸 값.
 * @returns {object|null} 국제기준시세를 읽지 못하면 null
 */
export function parseGoldStandard(sp, now = Date.now()) {
  if (!sp || typeof sp !== 'object') return null;
  const ask = numOf(sp.mp_ask);
  if (!(ask > 0)) return null;
  const prevAsk = numOf(sp.prev_ask);
  const rate = numOf(sp.exchange_rate);
  const prevRate = numOf(sp.prev_exchange_rate);
  // 전일 대비는 turm_* 를 쓰되, 없으면 전일 값과의 차로 낸다. 둘 다 없으면 null.
  const chg = (turm, cur, prev) => {
    const t = numOf(turm);
    if (Number.isFinite(t)) return t;
    return cur > 0 && prev > 0 ? cur - prev : null;
  };
  const askChange = chg(sp.turm_ask, ask, prevAsk);
  const rateChange = rate > 0 ? chg(sp.turm_exchange_rate, rate, prevRate) : null;
  const at = goldIso(sp.date);
  const atMs = at ? Date.parse(at) : NaN;
  const type = String(sp.mp_type || 'Au');
  return {
    type, name: METAL_BY_TYPE[type] || type,
    ask,                                            // 국제기준시세 (USD/T.oz)
    bid: numOf(sp.mp_bid) > 0 ? numOf(sp.mp_bid) : null,
    prevAsk: prevAsk > 0 ? prevAsk : null,
    askChange,
    askRatio: askChange !== null && prevAsk > 0 ? (askChange / prevAsk) * 100 : null,
    rate: rate > 0 ? rate : null,                   // 기준환율 (KRW/USD)
    prevRate: prevRate > 0 ? prevRate : null,
    rateChange,
    at,
    stale: Number.isFinite(atMs) ? now - atMs > GOLD_STALE_DAYS * 864e5 : true,
  };
}

/** 실시간 국제시세(marketPriceList) → 금·은·백금·팔라듐 순서의 줄들 */
export function parseGoldSpot(list, now = Date.now()) {
  if (!Array.isArray(list)) return [];
  const byKey = {};
  for (const it of list) {
    if (it && typeof it === 'object' && it.type) byKey[String(it.type).toLowerCase()] = it;
  }
  const rows = [];
  for (const m of METALS) {
    const it = byKey[m.key];
    if (!it) continue;
    const bid = numOf(it.bid), ask = numOf(it.ask);
    if (!(bid > 0) && !(ask > 0)) continue;
    /*
     * 사이트 화면은 변동폭을 Math.abs 로 찍고 색은 등락률(…DiffPer)의 부호로 칠한다.
     * 폭 쪽의 부호를 믿지 않는다는 뜻이라, 여기서도 방향은 등락률에서 가져온다.
     */
    const signed = (diff, per) => {
      const d = numOf(diff), p = numOf(per);
      if (!Number.isFinite(d)) return null;
      return Number.isFinite(p) && p !== 0 ? Math.sign(p) * Math.abs(d) : d;
    };
    const at = goldIso(it.date);
    const atMs = at ? Date.parse(at) : NaN;
    rows.push({
      metal: m.key, name: m.name, eng: m.eng,
      bid: bid > 0 ? bid : null,
      ask: ask > 0 ? ask : null,
      bidChange: signed(it.bidDiff, it.bidDiffPer),
      bidRatio: Number.isFinite(numOf(it.bidDiffPer)) ? numOf(it.bidDiffPer) : null,
      askChange: signed(it.askDiff, it.askDiffPer),
      askRatio: Number.isFinite(numOf(it.askDiffPer)) ? numOf(it.askDiffPer) : null,
      at,
      stale: Number.isFinite(atMs) ? now - atMs > GOLD_STALE_DAYS * 864e5 : true,
    });
  }
  return rows;
}

/** Set-Cookie 들을 다음 요청의 Cookie 한 줄로 */
function cookieLine(res) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
  return list.map((c) => String(c).split(';')[0].trim()).filter(Boolean).join('; ');
}

const GOLD_HEADERS = {
  'User-Agent': UA,
  'Accept-Language': 'ko-KR,ko;q=0.9',
};

/**
 * 금 국제시세를 받는다. 매매기준가가 본체이고, 실시간 국제시세는 곁들인다 —
 * 뒤의 것이 실패해도 매매기준가는 돌려준다.
 */
export async function fetchGold(f = fetch, now = Date.now()) {
  const home = await f(GOLD_BASE + '/', {
    headers: { ...GOLD_HEADERS, Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
  });
  if (!home.ok) {
    throw new Error(home.status === 403
      ? '한국금거래소가 이 서버의 접속을 막았습니다 (HTTP 403)'
      : '한국금거래소 HTTP ' + home.status);
  }
  const html = await home.text();
  const token = (/<meta[^>]+name=["']csrf-token["'][^>]*content=["']([^"']+)/i.exec(html) || [])[1] || '';
  const cookie = cookieLine(home);
  const post = (path, body) => f(GOLD_BASE + path, {
    method: 'POST',
    body,
    headers: {
      ...GOLD_HEADERS,
      Accept: 'application/json, text/javascript, */*; q=0.01',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest',
      Referer: GOLD_BASE + '/',
      Origin: GOLD_BASE,
      ...(token ? { 'X-CSRF-Token': token } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
  });

  // 목록 기간은 가장 짧게(1개월) — 매매기준가만 쓰므로 긴 목록을 받을 까닭이 없다
  const chart = await post('/api/main/chart', 'domesicType=Au&internationalType=Au&domesticDt=1M&internationalDt=1M');
  if (!chart.ok) throw new Error('한국금거래소 매매기준가 HTTP ' + chart.status);
  const standard = parseGoldStandard((await chart.json()).standardPrice, now);
  if (!standard) throw new Error('한국금거래소 응답에서 매매기준가를 찾지 못했습니다 (형태가 바뀌었을 수 있습니다)');

  let spot = [], spotError = null;
  try {
    const main = await post('/api/main', '');
    if (!main.ok) throw new Error('HTTP ' + main.status);
    spot = parseGoldSpot((await main.json()).marketPriceList, now);
  } catch (e) {
    spotError = String(e.message || e);
  }
  return { standard, spot, spotError };
}
