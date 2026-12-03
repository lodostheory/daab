#!/usr/bin/env node
/*
 * test-etf.mjs — ⭐ 관심종목에 ETF 를 담는 길 검증
 *
 *  - 영문이 섞인 새 코드(0167A0)를 시세 프록시·텔레그램 알림이 받는가
 *  - 네이버가 ETF 에 주는 실시간·일별 응답을 읽는가 (러너에서 받은 원문 픽스처)
 *  - /api/history 가 시세 파일 없는 종목의 일별 시세를 내려 주는가
 *  - ETF 목록 수집기가 이상한 응답으로 목록을 지우지 않는가
 *
 * 실행: node scripts/test-etf.mjs
 */

import { readFileSync } from 'node:fs';
import worker, { CODE_RE, normalizeCodes, parseRealtime, parseIndices, parseSiseSeries, fetchHistory, HISTORY_DAYS } from '../worker.js';
import { parseEtfList, MIN_ETFS, CODE_RE as ETF_CODE_RE } from './fetch-etf.mjs';
import { parseShortConfig } from './notify-rebalance.mjs';

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  ✅ ' + n); } else { fail++; console.log('  ❌ ' + n + (d ? ' — ' + d : '')); } };
const fixture = (f) => readFileSync(new URL('./fixtures/' + f, import.meta.url), 'utf8');

console.log('\n[1] 종목코드 — 영문 섞인 새 코드도 받는다');
{
  for (const c of ['069500', '005930', '0167A0', '0043B0', '0162Z0']) ok(`${c} 통과`, CODE_RE.test(c));
  for (const c of ['KOSDAQ', 'KOSPI', '12345', '1234567', 'A00000', '0167a0', '../../x', '']) ok(`${c || '(빈 값)'} 거름`, !CODE_RE.test(c));
  ok('수집기와 워커가 같은 규칙', String(ETF_CODE_RE) === String(CODE_RE));
  ok('소문자로 와도 대문자로 받는다', normalizeCodes('0167a0,069500').join() === '0167A0,069500');
  ok('지수 이름은 종목코드로 받지 않는다', normalizeCodes('KOSDAQ,KOSPI,005930').join() === '005930');
}

console.log('\n[2] 실시간 — 네이버가 ETF 에 준 원문(069500 · 0167A0)');
{
  const rt = JSON.parse(fixture('naver-realtime-etf-069500-0167A0.json'));
  const p = parseRealtime(rt);
  ok('둘 다 읽는다', Object.keys(p).sort().join() === '0167A0,069500', Object.keys(p).join());
  ok('KODEX 200 이름·가격', p['069500'].name === 'KODEX 200' && p['069500'].price > 0, JSON.stringify(p['069500']));
  ok('SOL AI반도체TOP2플러스 (영문 섞인 코드)', p['0167A0'].name === 'SOL AI반도체TOP2플러스' && p['0167A0'].price > 0, JSON.stringify(p['0167A0']));
  // 지수 응답을 종목 파서에 넣어도 KOSDAQ 이 종목으로 둔갑하지 않는다
  const idx = JSON.parse(fixture('naver-index-KOSPI-KOSDAQ.json'));
  ok('지수는 종목으로 받지 않는다', Object.keys(parseRealtime(idx)).length === 0 && parseIndices(idx).length === 2);
}

console.log('\n[3] 일별 시세 — siseJson 원문(2026-11-17 ~ 12-03)');
{
  for (const [code, f] of [['069500', 'naver-sisejson-069500.txt'], ['0167A0', 'naver-sisejson-0167A0.txt']]) {
    const s = parseSiseSeries(fixture(f));
    ok(`${code} — 날짜·종가·거래량 길이가 같다`, s.dates.length > 5 && s.dates.length === s.close.length && s.close.length === s.volume.length, `${s.dates.length}/${s.close.length}/${s.volume.length}`);
    ok(`${code} — 머리줄은 버리고 날짜는 YYYY-MM-DD`, /^\d{4}-\d{2}-\d{2}$/.test(s.dates[0]) && s.dates[0] === '2026-11-17', s.dates[0]);
    ok(`${code} — 날짜 차례대로`, s.dates.every((d, i) => i === 0 || d > s.dates[i - 1]));
  }
  const k = parseSiseSeries(fixture('naver-sisejson-069500.txt'));
  ok('KODEX 200 11-17 종가 77,780 · 거래량 22,676,186', k.close[0] === 77780 && k.volume[0] === 22676186, `${k.close[0]} ${k.volume[0]}`);
  const a = parseSiseSeries(fixture('naver-sisejson-0167A0.txt'));
  ok('0167A0 11-17 종가 11,655', a.close[0] === 11655, String(a.close[0]));
  ok('외국인소진율 칸은 쓰지 않는다', !('ratio' in k));
  const odd = parseSiseSeries("[['날짜','종가'],['20261201', 1,2,3, 0, 10],['20261202',1,2,3,100,null],]");
  ok('종가 0 인 날은 버리고 거래량이 빠지면 0', odd.dates.join() === '2026-12-02' && odd.volume[0] === 0, JSON.stringify(odd));
}

console.log('\n[4] /api/history — 시세 파일이 없는 종목(ETF 등)의 일별 시세');
{
  let asked = '';
  const f = async (url) => { asked = url; return { ok: true, text: async () => fixture('naver-sisejson-0167A0.txt') }; };
  const h = await fetchHistory('0167A0', f, new Date('2026-12-03T07:00:00Z'));
  ok('2년치를 청한다', /symbol=0167A0/.test(asked) && /startTime=20241203/.test(asked) && /endTime=20261203/.test(asked) && HISTORY_DAYS === 730, asked);
  ok('시세 파일과 같은 모양', Array.isArray(h.dates) && Array.isArray(h.close) && Array.isArray(h.volume) && h.code === '0167A0' && h.source === 'naver-daily');
  let threw = null;
  try { await fetchHistory('0167A0', async () => ({ ok: true, text: async () => "[['날짜']]" })); } catch (e) { threw = e; }
  ok('비어 있으면 실패로 알린다', threw && /없습니다/.test(threw.message));

  const env = { ASSETS: { fetch: async () => new Response('ASSET') } };
  let put = 0;
  globalThis.caches = { default: { match: async () => undefined, put: async () => { put++; } } };
  const waits = []; const ctx = { waitUntil: (p) => waits.push(p) };
  const orig = globalThis.fetch;
  globalThis.fetch = f;
  let res = await worker.fetch(new Request('https://x/api/history?code=0167a0'), env, ctx);
  await Promise.all(waits);
  const body = await res.json();
  ok('GET /api/history?code=0167a0 → 200', res.status === 200 && body.code === '0167A0' && body.close.length === body.dates.length);
  ok('하루 한 번 바뀌는 값 — 1시간 캐시', /max-age=3600/.test(res.headers.get('cache-control')) && put === 1);
  res = await worker.fetch(new Request('https://x/api/history?code=KOSDAQ'), env, ctx);
  ok('종목코드가 아니면 400', res.status === 400);
  res = await worker.fetch(new Request('https://x/api/history'), env, ctx);
  ok('코드가 없으면 400', res.status === 400);
  globalThis.fetch = async () => ({ ok: false, status: 503 });
  res = await worker.fetch(new Request('https://x/api/history?code=069500'), env, ctx);
  ok('원천이 실패하면 502 와 까닭', res.status === 502 && /503/.test((await res.json()).detail));
  // /api/price 도 영문 섞인 코드를 넘긴다
  globalThis.fetch = async (url) => { asked = url; return { ok: true, json: async () => JSON.parse(fixture('naver-realtime-etf-069500-0167A0.json')) }; };
  res = await worker.fetch(new Request('https://x/api/price?codes=0167A0,069500'), env, ctx);
  const pr = await res.json();
  ok('/api/price 가 0167A0 을 받아 시세를 돌려준다', res.status === 200 && pr.prices['0167A0'] && pr.prices['0167A0'].price > 0 && /0167A0/.test(asked), JSON.stringify(pr.prices['0167A0']));
  globalThis.fetch = orig;
}

console.log('\n[5] ETF 목록 수집기');
{
  const top3 = parseEtfList(JSON.parse(fixture('naver-etf-list-top3.json')));
  ok('원문 세 줄 — 코드·이름·갈래', top3.map((e) => `${e.code} ${e.name} ${e.kind}`).join(' | ')
    === '069500 KODEX 200 국내 시장지수 | 360750 TIGER 미국S&P500 해외 주식 | 488770 KODEX 머니마켓액티브 기타',
    top3.map((e) => `${e.code} ${e.name} ${e.kind}`).join(' | '));
  const odd = parseEtfList({ result: { etfItemList: [
    { itemcode: '0167a0', itemname: ' SOL AI반도체TOP2플러스 ', etfTabCode: 2 },
    { itemcode: '0167A0', itemname: '중복', etfTabCode: 2 },
    { itemcode: 'KOSDAQ', itemname: '지수', etfTabCode: 1 },
    { itemcode: '123', itemname: '짧음' },
    { itemcode: '069500', itemname: '' },
  ] } });
  ok('소문자 코드는 대문자로 · 이름 앞뒤 공백 정리', odd.length === 1 && odd[0].code === '0167A0' && odd[0].name === 'SOL AI반도체TOP2플러스', JSON.stringify(odd));
  ok('모양이 바뀌면 빈 목록 — 수집기는 이걸로 덮어쓰지 않는다', parseEtfList({}).length === 0 && parseEtfList(null).length === 0 && MIN_ETFS >= 500);
  const etf = JSON.parse(fixture('../../dokkaebi/data/etf.json'));
  ok(`저장된 목록 ${etf.count}개 · 모든 코드가 규칙에 맞는다`, etf.etfs.length === etf.count && etf.count >= MIN_ETFS && etf.etfs.every((e) => CODE_RE.test(e.code) && e.name));
  ok('영문 섞인 코드가 들어 있다', etf.etfs.some((e) => e.code === '0167A0'));
}

console.log('\n[6] 텔레그램 알림 — 관심종목 설정에 ETF');
{
  const cfg = parseShortConfig(JSON.stringify({ kind: 'short', holdings: [
    { code: '0167A0', shares: 10, base: 12000 }, { code: '069500', shares: 1, base: 80000 }, { code: 'KOSDAQ', shares: 1, base: 1 },
  ] }));
  ok('영문 섞인 코드도 알림 대상', cfg.holdings.map((h) => h.code).join() === '0167A0,069500', cfg.holdings.map((h) => h.code).join());
}

console.log(`\n${'─'.repeat(52)}`);
console.log(`통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
