#!/usr/bin/env node
/*
 * test-foreign.mjs — 당일 외국인 매수·매도 (foreign.js · /api/foreign) 검증
 * 픽스처는 2026-12-24 10:58 KST(장중)에 러너에서 받은 원문이다.
 * 실행: node scripts/test-foreign.mjs
 */
import { readFileSync } from 'node:fs';
import worker from '../worker.js';
import { parseBrokerTrades, parseInvestorTrend, pickForeign, fetchForeign, FOREIGN_MAX_CODES } from '../foreign.js';

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  ✅ ' + n); } else { fail++; console.log('  ❌ ' + n + (d ? ' — ' + d : '')); } };
const fixture = (f) => JSON.parse(readFileSync(new URL('./fixtures/' + f, import.meta.url), 'utf8'));
const BROKER = fixture('naver-broker-trades.json');
const TREND = fixture('naver-investor-trend.json');
const NOW = Date.parse('2026-12-24T10:59:00+09:00');

console.log('\n[1] 거래원 매매 — 장중 외국계 추정');
{
  const s = parseBrokerTrades(BROKER['005930']);
  ok('삼성전자 매수 26,215 · 매도 465,359 · 순매도 439,144', s.date === '2026-12-24' && s.est.buy === 26215 && s.est.sell === 465359 && s.est.net === -439144, JSON.stringify(s));
  const fr = BROKER['005930'].items.filter((x) => ['JP모간', '모간서울', 'UBS'].includes(x.brokerDisplayName));
  ok('추정치 = 외국계 창구의 합', fr.length === 3 && fr.reduce((a, x) => a + Number(x.askVolume), 0) === s.est.sell && fr.reduce((a, x) => a + Number(x.bidVolume), 0) === s.est.buy);
  ok('순매수인 종목도 부호가 맞다 (293490 +3,044)', parseBrokerTrades(BROKER['293490']).est.net === 3044);
  ok('ETF 는 추정이 없다', parseBrokerTrades(BROKER['069500']).est === null && parseBrokerTrades(BROKER['0167A0']).est === null);
  ok('0·0 이면 집계 없음으로', parseBrokerTrades({ tradingDateKst: '2026-12-24', foreignEstimate: { askVolume: '0', bidVolume: '0' } }).est === null);
  ok('이상한 응답에도 던지지 않는다', parseBrokerTrades(null).est === null && parseBrokerTrades({}).date === null);
}

console.log('\n[2] 투자자별 매매 — 확정');
{
  const t = parseInvestorTrend(TREND['005930']);
  ok('삼성전자 12-23 매수 4,197,189 · 매도 3,278,632 · 순매수 918,557', t.date === '2026-12-23' && t.buy === 4197189 && t.sell === 3278632 && t.net === 918557, JSON.stringify(t));
  ok('원문의 순매수와 같다', t.net === Number(TREND['005930'].items[0].krx.foreignNetVolume));
  ok('ETF 도 있다 (0167A0 −351,396)', parseInvestorTrend(TREND['0167A0']).net === -351396);
  const hole = JSON.parse(JSON.stringify(TREND['005930'])); hole.items[0].krx = null;
  ok('빈 줄은 건너뛰고 그 앞날을 쓴다', parseInvestorTrend(hole).date === '2026-12-22');
  ok('이상한 응답은 null', parseInvestorTrend({}) === null && parseInvestorTrend({ items: [null, { localTradedAt: 'x' }] }) === null);
}

console.log('\n[3] 무엇을 당일 값으로 쓰나');
{
  const b = parseBrokerTrades(BROKER['005930']), t = parseInvestorTrend(TREND['005930']);
  let p = pickForeign(b, t, '2026-12-24');
  ok('장중 — 추정 (어제 확정을 당일이라 하지 않는다)', p.today.kind === 'estimate' && p.today.net === -439144 && p.last.date === '2026-12-23');
  p = pickForeign(b, { ...t, date: '2026-12-24' }, '2026-12-24');
  ok('저녁 — 당일 확정치가 오면 그것', p.today.kind === 'final' && p.today.net === 918557);
  p = pickForeign(parseBrokerTrades(BROKER['069500']), parseInvestorTrend(TREND['069500']), '2026-12-24');
  ok('ETF 장중 — 당일은 비우고 직전 확정만', p.today === null && p.last.date === '2026-12-23' && p.last.net === 333094);
  p = pickForeign(null, t, '2026-12-24');
  ok('거래원 자료를 못 받아도 어제 것을 당일이라 하지 않는다', p.today === null && p.last.net === 918557);
  p = pickForeign({ date: '2026-12-23', est: null }, t, '2026-12-25');
  ok('휴장일 — 마지막 거래일 확정치에 그 날짜가 붙는다', p.today.kind === 'final' && p.today.date === '2026-12-23');
}

console.log('\n[4] /api/foreign');
{
  const env = { ASSETS: { fetch: async () => new Response('ASSET') } };
  let put = 0; const asked = [];
  globalThis.caches = { default: { match: async () => undefined, put: async () => { put++; } } };
  const waits = []; const ctx = { waitUntil: (p) => waits.push(p) };
  const src = async (url) => {
    asked.push(url);
    const c = /domestic\/(\w{6})/.exec(url)[1];
    const d = (/broker-trades/.test(url) ? BROKER : TREND)[c];
    return d ? { ok: true, json: async () => d } : { ok: false, status: 404 };
  };
  const orig = globalThis.fetch; globalThis.fetch = src;
  let res = await worker.fetch(new Request('https://x/api/foreign?codes=005930,0167a0,999999'), env, ctx);
  await Promise.all(waits);
  const j = await res.json();
  ok('종목마다 두 곳을 부른다', res.status === 200 && asked.length === 6 && asked.every((u) => u.startsWith('https://stock.naver.com/api/stockSecurity/')), String(asked.length));
  ok('삼성전자 추정 · 영문 섞인 ETF 는 직전 확정', j.items['005930'].today.kind === 'estimate' && j.items['0167A0'].today === null && j.items['0167A0'].last.net === -351396);
  ok('못 받은 종목은 errors 로', !j.items['999999'] && /404/.test(j.errors['999999']));
  ok('1분 캐시', put === 1 && /max-age=60/.test(res.headers.get('cache-control')));
  asked.length = 0;
  await worker.fetch(new Request('https://x/api/foreign?codes=' + Array.from({ length: 28 }, (_, i) => String(100000 + i)).join()), env, ctx);
  ok(`한 번에 ${FOREIGN_MAX_CODES}종목까지 — 바깥 호출 50 한도 안`, asked.length === FOREIGN_MAX_CODES * 2 && asked.length < 50, String(asked.length));
  res = await worker.fetch(new Request('https://x/api/foreign?codes=KOSDAQ'), env, ctx);
  ok('코드가 없으면 400', res.status === 400);
  globalThis.fetch = async () => { throw new Error('막힘'); }; put = 0;
  res = await worker.fetch(new Request('https://x/api/foreign?codes=005930'), env, ctx);
  ok('모두 실패하면 502 · 캐시하지 않는다', res.status === 502 && put === 0);
  globalThis.fetch = orig;
  const half = await fetchForeign(['005930'], async (u) => { if (/broker/.test(u)) throw new Error('x'); return src(u); }, NOW);
  ok('한쪽만 받아도 있는 것은 준다', half.items['005930'].today === null && half.items['005930'].last.net === 918557);
}

console.log(`\n${'─'.repeat(52)}`);
console.log(`통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
