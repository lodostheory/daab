/*
 * usstock.js — 미국 주식 현재가와 시간외 거래가
 *
 * worker.js 가 GET /api/us · GET /api/us-search 로 내보낸다. 네이버 증권을 브라우저에서
 * 바로 부르면 CORS 에 막히므로 워커가 대신 받는다. 국내 종목(/api/price)과 같은
 * 네이버 실시간 폴링 서비스의 해외 주소다.
 *
 *   GET https://polling.finance.naver.com/api/realtime/worldstock/stock/NVDA.O,KO,BRKb
 *   GET https://ac.stock.naver.com/ac?q=엔비디아&target=stock,index,marketindicator
 *
 * 실제 원문: scripts/fixtures/naver-worldstock-NVDA.O.json (2026-12-18 16:17 KST),
 *            naver-ac-NVDA.json · naver-ac-berkshire.json (같은 날)
 *
 * 러너에서 받아 보고 확인한 것:
 *  - 지연 없음(delayTime 0, '실시간').
 *  - 정규장 값(closePrice 등)과 따로 overMarketPriceInfo 에 시간외 값이 온다.
 *    tradingSessionType 이 그 갈래다 — 확인한 것은 OVERNIGHT(한국 낮의 '데이마켓').
 *    시간외 등락은 **정규장 종가 대비** 다(134.05 − 137.77 = −3.72).
 *  - 등락의 크기와 방향이 따로 온다(국내와 같다). 방향은 compareToPreviousPrice.code,
 *    4·5 가 하락.
 *  - 종목 코드는 로이터 코드다: 나스닥은 NVDA.O, 뉴욕은 접미사 없이 KO·TSM,
 *    버크셔 B 는 BRKb(소문자), 아멕스 ETF 는 SPY · SPYM.K. 대소문자를 바꾸면 다른 코드다.
 *  - 여러 코드를 쉼표로 한 번에 받는다(4개 확인). 없는 코드는 200 에 빈 datas.
 *  - 자동완성은 일본·한국 종목도 섞어 준다 — nationCode 가 USA 인 것만 쓴다.
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const FALLING = new Set(['4', '5']);
export const US_MAX_CODES = 10;

/** 로이터 코드: 영숫자 1~10자, 거래소 접미사(.O · .K 등)는 있을 수도 없을 수도 */
export const US_CODE_RE = /^[A-Za-z0-9]{1,10}(?:\.[A-Z]{1,2})?$/;

export function normalizeUsCodes(raw) {
  const out = [];
  for (const c of String(raw || '').split(',')) {
    const t = c.trim();
    if (US_CODE_RE.test(t) && !out.includes(t)) out.push(t);
    if (out.length >= US_MAX_CODES) break;
  }
  return out;
}

const num = (...vals) => {
  for (const v of vals) {
    if (v === undefined || v === null || v === '') continue;
    const n = Number(String(v).replace(/[,\s]/g, ''));
    if (Number.isFinite(n)) return n;
  }
  return NaN;
};
const signOf = (cmp) => (FALLING.has(String(cmp && cmp.code)) ? -1 : 1);
const signed = (sign, v) => (Number.isFinite(v) ? sign * Math.abs(v) : null);

/** 시간외 갈래 → 한국어 이름. 모르는 값은 '시간외' 로 둔다(원래 값은 session 에 남는다). */
export const SESSION_NAMES = {
  PRE_MARKET: '프리마켓',
  PREMARKET: '프리마켓',
  AFTER_MARKET: '애프터마켓',
  AFTERMARKET: '애프터마켓',
  OVERNIGHT: '데이마켓',
};
export const sessionName = (t) => SESSION_NAMES[String(t || '').toUpperCase()] || '시간외';

/**
 * 폴링 응답 → { 코드: 시세 }. 미국 종목만 받는다(다른 나라 코드가 섞여 와도 버린다).
 */
export function parseUsQuotes(json) {
  const out = {};
  const list = json && Array.isArray(json.datas) ? json.datas : [];
  for (const r of list) {
    if (!r || typeof r !== 'object') continue;
    const code = String(r.reutersCode || '');
    const ex = r.stockExchangeType || {};
    if (!code || out[code]) continue;
    if ((ex.nationCode || ex.nationType) !== 'USA') continue;
    const price = num(r.closePriceRaw, r.closePrice);
    if (!(price > 0)) continue;
    const s = signOf(r.compareToPreviousPrice);

    let over = null;
    const o = r.overMarketPriceInfo;
    if (o && typeof o === 'object') {
      const op = num(o.overPriceRaw, o.overPrice);
      if (op > 0) {
        const os = signOf(o.compareToPreviousPrice);
        over = {
          session: o.tradingSessionType || null,       // OVERNIGHT …
          sessionName: sessionName(o.tradingSessionType),
          open: o.overMarketStatus === 'OPEN',
          price: op,
          change: signed(os, num(o.compareToPreviousClosePriceRaw, o.compareToPreviousClosePrice)),
          ratio: signed(os, num(o.fluctuationsRatioRaw, o.fluctuationsRatio)),
          at: o.localTradedAt || null,
        };
      }
    }

    out[code] = {
      code,
      symbol: r.symbolCode || code,
      name: r.stockName || code,
      exchange: ex.name || ex.nameEng || '',
      exchangeName: ex.nameKor || ex.name || '',
      currency: (r.currencyType && r.currencyType.code) || 'USD',
      price,
      change: signed(s, num(r.compareToPreviousClosePriceRaw, r.compareToPreviousClosePrice)),
      ratio: signed(s, num(r.fluctuationsRatioRaw, r.fluctuationsRatio)),
      open: num(r.openPriceRaw, r.openPrice) || null,
      high: num(r.highPriceRaw, r.highPrice) || null,
      low: num(r.lowPriceRaw, r.lowPrice) || null,
      volume: num(r.accumulatedTradingVolumeRaw, r.accumulatedTradingVolume) || null,
      marketStatus: r.marketStatus || null,             // OPEN · CLOSE …
      at: r.localTradedAt || null,                      // 뉴욕 시각(오프셋 붙음)
      delay: Number(ex.delayTime) || 0,
      over,
    };
  }
  return out;
}

export async function fetchUsQuotes(codes, f = fetch) {
  const res = await f(`https://polling.finance.naver.com/api/realtime/worldstock/stock/${codes.join(',')}`, {
    headers: { 'User-Agent': UA, Referer: 'https://m.stock.naver.com/' },
  });
  if (!res.ok) throw new Error('해외 시세 HTTP ' + res.status);
  const quotes = parseUsQuotes(await res.json());
  const missing = codes.filter((c) => !quotes[c]);
  return { quotes, missing };
}

/** 자동완성 응답 → 미국 종목만 [{code, symbol, name, exchange}] */
export function parseUsSearch(json) {
  const items = json && Array.isArray(json.items) ? json.items : [];
  const out = [];
  for (const it of items) {
    if (!it || it.nationCode !== 'USA' || it.category !== 'stock') continue;
    const code = String(it.reutersCode || '');
    if (!US_CODE_RE.test(code) || out.some((x) => x.code === code)) continue;
    out.push({ code, symbol: it.code || code, name: it.name || code, exchange: it.typeCode || '', exchangeName: it.typeName || '' });
  }
  return out;
}

export async function fetchUsSearch(q, f = fetch) {
  const u = `https://ac.stock.naver.com/ac?q=${encodeURIComponent(q)}&target=stock,index,marketindicator`;
  const res = await f(u, { headers: { 'User-Agent': UA, Referer: 'https://m.stock.naver.com/' } });
  if (!res.ok) throw new Error('종목 검색 HTTP ' + res.status);
  return parseUsSearch(await res.json());
}
