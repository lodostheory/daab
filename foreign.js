/*
 * foreign.js — 당일 외국인 매수·매도·순매수 (주)
 *
 * worker.js 가 GET /api/foreign?codes= 로 내보낸다. 원천은 네이버 증권(stock.naver.com)의
 * 두 주소다. 2026-12-24 10:57 KST(장중)에 러너에서 받아 확인했다
 * (scripts/fixtures/naver-broker-trades.json · naver-investor-trend.json).
 *
 *  1. /api/stockSecurity/items/v2/domestic/<코드>/broker-trades — 거래원 매매
 *     { tradingDateKst, foreignEstimate: { askVolume, bidVolume, netVolume } | null, items: [...] }
 *     **장중에 당일 값이 있다.** 다만 외국인 전체가 아니라 거래원 상위에 든 외국계 증권사
 *     창구를 더한 추정치다 — 삼성전자에서 JP모간 102,289 + 모간서울 166,414 + UBS 196,656
 *     = 매도 465,359 로 정확히 맞는다. ask 가 매도, bid 가 매수. ETF 는 null 로 온다.
 *
 *  2. /api/stockSecurity/investor-trend/v2/domestic/<코드>?exchangeType=krx — 투자자별 매매
 *     items[0].krx.{ foreignBuyVolume, foreignSellVolume, foreignNetVolume }
 *     거래소가 집계한 **확정치**이고 ETF 도 있다. 대신 당일 줄은 저녁에야 올라온다
 *     (장중에는 맨 위가 전 거래일이다).
 *
 * 그래서 당일 확정치가 있으면 그것을, 없으면 추정치를 '추정' 이라 밝혀 쓴다. 둘 다 없으면
 * 당일 값은 비운다 — 전 거래일 확정치는 날짜를 달아 따로 준다(당일인 척하지 않게).
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const BASE = 'https://stock.naver.com/api/stockSecurity';

/** 종목마다 두 번 부른다. 워커의 요청당 바깥 호출 한도(50) 안에 들게 스무 종목까지. */
export const FOREIGN_MAX_CODES = 20;

const int = (v) => {
  if (v === undefined || v === null || v === '') return NaN;
  return Number(String(v).replace(/[,\s]/g, ''));
};
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 거래원 매매 → { date, est: {buy, sell, net} | null }. 매수·매도가 모두 0 이면 집계가 없는 것으로 본다. */
export function parseBrokerTrades(json) {
  const date = json && DATE_RE.test(json.tradingDateKst) ? json.tradingDateKst : null;
  const e = json && json.foreignEstimate;
  const buy = int(e && e.bidVolume), sell = int(e && e.askVolume);
  const good = date && Number.isFinite(buy) && Number.isFinite(sell) && buy + sell > 0;
  return { date, est: good ? { buy, sell, net: buy - sell } : null };
}

/** 투자자별 매매 → 가장 최근 확정 줄 { date, buy, sell, net } | null */
export function parseInvestorTrend(json) {
  for (const r of (json && Array.isArray(json.items) ? json.items : [])) {
    const k = r && r.krx;
    const buy = int(k && k.foreignBuyVolume), sell = int(k && k.foreignSellVolume);
    if (!DATE_RE.test(r && r.localTradedAt) || !Number.isFinite(buy) || !Number.isFinite(sell)) continue;
    return { date: r.localTradedAt, buy, sell, net: buy - sell };
  }
  return null;
}

/**
 * 두 자료를 한 종목의 값으로. today 는 그 거래일의 값(kind: final 확정 · estimate 추정),
 * last 는 가장 최근 확정치다.
 */
export function pickForeign(broker, last, kstToday) {
  const session = (broker && broker.date) || kstToday;
  let today = null;
  if (last && last.date >= session) today = { kind: 'final', ...last };
  else if (broker && broker.est) today = { kind: 'estimate', date: session, ...broker.est };
  return { today, last };
}

export async function fetchForeign(codes, f = fetch, now = Date.now()) {
  const kstToday = new Date(now + 9 * 3600e3).toISOString().slice(0, 10);
  const get = async (url) => {
    const res = await f(url, { headers: { 'User-Agent': UA, Referer: 'https://stock.naver.com/' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  };
  const items = {}, errors = {};
  await Promise.all(codes.map(async (c) => {
    const [b, t] = await Promise.allSettled([
      get(`${BASE}/items/v2/domestic/${c}/broker-trades`),
      get(`${BASE}/investor-trend/v2/domestic/${c}?exchangeType=krx&size=2`),
    ]);
    // 한쪽만 받아도 있는 것으로 보여 준다. 둘 다 막혔을 때만 실패다.
    if (b.status === 'rejected' && t.status === 'rejected') {
      errors[c] = String((b.reason && b.reason.message) || b.reason);
      return;
    }
    items[c] = pickForeign(
      b.status === 'fulfilled' ? parseBrokerTrades(b.value) : null,
      t.status === 'fulfilled' ? parseInvestorTrend(t.value) : null,
      kstToday,
    );
  }));
  return { items, errors };
}
