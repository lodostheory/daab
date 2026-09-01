/*
 * worker.js — 정적 자산 + 네이버 시세 프록시
 *
 * 이 저장소는 원래 자산만 올리는 워커였다. 브라우저에서 네이버 금융을 직접
 * 부르면 CORS 에 막히기 때문에, 장중 현재가만 서버(=워커) 쪽에서 대신 받아
 * 돌려주는 경로를 하나 붙인다.
 *
 *   GET /api/price?codes=005930,000660
 *
 * 나머지 요청은 전부 기존처럼 정적 자산으로 넘어간다.
 * (assets 가 먼저 매칭되므로 이 스크립트는 /api/* 처럼 자산이 없는 경로에서만 돈다)
 *
 * 일별 종가는 여전히 GitHub Actions 가 매 거래일 받아 커밋한다. 이 경로는
 * '지금 이 순간의 가격'만 담당한다.
 */

const CACHE_SECONDS = 20;      // 장중이라도 이 정도면 충분하고 네이버 부담도 적다
const MAX_CODES = 30;

/** 6자리 종목코드만 통과시킨다. 프록시가 아무 주소나 부르지 않도록. */
export function normalizeCodes(raw) {
  const list = String(raw || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\d{6}$/.test(s));
  return [...new Set(list)].slice(0, MAX_CODES);
}

/**
 * 네이버 실시간 폴링 응답 파싱.
 *
 * 응답 형태가 문서화돼 있지 않고 바뀔 수 있어 방어적으로 훑는다.
 * 알려진 키를 우선 보되, 못 찾으면 아래 siseJson 폴백이 받아준다.
 *   nv/closePrice = 현재가, cv = 전일대비, cr = 등락률, nm = 종목명
 */
export function parseRealtime(json) {
  const out = {};
  const rows = [];

  const walk = (node, depth = 0) => {
    if (!node || depth > 6) return;
    if (Array.isArray(node)) { node.forEach((n) => walk(n, depth + 1)); return; }
    if (typeof node !== 'object') return;
    if (node.cd && (node.nv !== undefined || node.closePrice !== undefined)) rows.push(node);
    for (const k of Object.keys(node)) walk(node[k], depth + 1);
  };
  walk(json);

  const num = (v) => {
    if (v === undefined || v === null) return NaN;
    const n = Number(String(v).replace(/[,\s]/g, ''));
    return Number.isFinite(n) ? n : NaN;
  };

  for (const r of rows) {
    const code = String(r.cd);
    const price = num(r.nv !== undefined ? r.nv : r.closePrice);
    if (!/^\d{6}$/.test(code) || !(price > 0)) continue;
    out[code] = {
      price,
      change: num(r.cv !== undefined ? r.cv : r.compareToPreviousClosePrice) || 0,
      ratio: num(r.cr !== undefined ? r.cr : r.fluctuationsRatio) || 0,
      name: r.nm || r.stockName || undefined,
    };
  }
  return out;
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
    if (price > 0) return { price, date: String(r[0]) };
  }
  return null;
}

const UA = 'Mozilla/5.0 (compatible; dokkaebi-rebalancer/1.0)';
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
    Object.assign(prices, await fetchRealtime(codes, f));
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
        if (d) prices[c] = { price: d.price, change: 0, ratio: 0, date: d.date };
        else errors[c] = '가격을 찾지 못했습니다';
      } catch (e) {
        errors[c] = String(e.message || e);
      }
    }
  }

  return { asOf: new Date().toISOString(), source, prices, errors };
}

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    // 배포된 페이지와 같은 출처라 CORS 가 필수는 아니지만,
    // 로컬 개발이나 단일 파일 버전에서도 쓸 수 있게 열어 둔다.
    'access-control-allow-origin': '*',
    'cache-control': `public, max-age=${CACHE_SECONDS}`,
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

      const res = json(payload);
      if (Object.keys(payload.prices).length) ctx.waitUntil(cache.put(key, res.clone()));
      return res;
    }

    // 그 외는 기존대로 정적 자산
    return env.ASSETS.fetch(request);
  },
};
