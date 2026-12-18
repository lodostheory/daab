#!/usr/bin/env node
/*
 * test-us.mjs — 🇺🇸 미국 주식 (usstock.js · /api/us · /api/us-search) 검증
 *
 *  - 로이터 코드 규칙 (NVDA.O · KO · BRKb · SPYM.K)
 *  - 네이버 해외주식 실시간 원문(정규장 + 시간외)을 읽는가 — 러너에서 받은 픽스처
 *  - 자동완성에서 미국 종목만 고르는가
 *  - 워커 경로: 캐시·잘못된 코드·원천 실패
 *
 * 실행: node scripts/test-us.mjs
 */

import { readFileSync } from 'node:fs';
import worker from '../worker.js';
import { US_CODE_RE, normalizeUsCodes, parseUsQuotes, parseUsSearch, sessionName, US_MAX_CODES, fetchUsQuotes } from '../usstock.js';

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  ✅ ' + n); } else { fail++; console.log('  ❌ ' + n + (d ? ' — ' + d : '')); } };
const fixture = (f) => JSON.parse(readFileSync(new URL('./fixtures/' + f, import.meta.url), 'utf8'));
const clone = (o) => JSON.parse(JSON.stringify(o));

console.log('\n[1] 종목 코드 — 네이버(로이터) 코드');
{
  for (const c of ['NVDA.O', 'AAPL.O', 'KO', 'TSM', 'BRKb', 'SPY', 'SPYM.K', 'QQQ.O']) ok(`${c} 통과`, US_CODE_RE.test(c));
  for (const c of ['', '../x', 'NVDA.o', 'NV DA', 'A'.repeat(11), 'NVDA.OOO', 'NVDA/O', '<b>']) ok(`${c || '(빈 값)'} 거름`, !US_CODE_RE.test(c));
  ok('대소문자를 바꾸지 않는다 (BRKb 는 BRKB 와 다른 코드)', normalizeUsCodes('BRKb, KO ,NVDA.O,KO').join() === 'BRKb,KO,NVDA.O');
  ok(`최대 ${US_MAX_CODES}개`, normalizeUsCodes(Array.from({ length: 15 }, (_, i) => 'A' + i).join()).length === US_MAX_CODES);
  ok('이상한 값은 버린다', normalizeUsCodes('../x,NVDA.O,,%20').join() === 'NVDA.O');
}

console.log('\n[2] 실시간 원문 — 엔비디아 (2026-12-18 16:17 KST, 데이마켓 거래 중)');
{
  const raw = fixture('naver-worldstock-NVDA.O.json');
  const q = parseUsQuotes(raw)['NVDA.O'];
  ok('엔비디아 · NVDA · 나스닥', q && q.name === '엔비디아' && q.symbol === 'NVDA' && q.exchangeName === '나스닥 증권거래소' && q.currency === 'USD', JSON.stringify(q && { n: q.name, s: q.symbol, e: q.exchangeName }));
  ok('정규장 종가 137.77 · +14.49 · +11.75%', q.price === 137.77 && q.change === 14.49 && q.ratio === 11.75, `${q.price} ${q.change} ${q.ratio}`);
  ok('정규장은 닫힘 · 뉴욕 시각 그대로', q.marketStatus === 'CLOSE' && q.at === '2026-12-17T16:00:00-05:00');
  ok('시간외 — 데이마켓(OVERNIGHT) 거래 중', q.over && q.over.session === 'OVERNIGHT' && q.over.sessionName === '데이마켓' && q.over.open === true);
  ok('시간외 134.05 · 정규장 종가 대비 −3.72 · −2.70% (방향은 code 5 = 하락)', q.over.price === 134.05 && q.over.change === -3.72 && q.over.ratio === -2.7, `${q.over.price} ${q.over.change} ${q.over.ratio}`);
  ok('지연 없음', q.delay === 0);

  const noOver = clone(raw); delete noOver.datas[0].overMarketPriceInfo;
  ok('시간외 블록이 없으면 null', parseUsQuotes(noOver)['NVDA.O'].over === null);
  const jp = clone(raw); jp.datas[0].stockExchangeType.nationCode = 'JPN';
  ok('미국 종목이 아니면 버린다', Object.keys(parseUsQuotes(jp)).length === 0);
  const zero = clone(raw); zero.datas[0].closePrice = '0'; zero.datas[0].closePriceRaw = '0';
  ok('가격이 0 이면 버린다', Object.keys(parseUsQuotes(zero)).length === 0);
  ok('빈 응답·모양이 바뀐 응답에도 던지지 않는다', Object.keys(parseUsQuotes({ datas: [] })).length === 0 && Object.keys(parseUsQuotes(null)).length === 0);
  ok('시간외 갈래 이름', sessionName('PRE_MARKET') === '프리마켓' && sessionName('AFTER_MARKET') === '애프터마켓' && sessionName('OVERNIGHT') === '데이마켓' && sessionName('NEW_THING') === '시간외');
}

console.log('\n[2-2] 실시간 원문 — 엔비디아 프리마켓 (2026-12-18 18:41 KST)');
{
  const q = parseUsQuotes(fixture('naver-worldstock-NVDA.O-premarket.json'))['NVDA.O'];
  ok('PRE_MARKET → 프리마켓 · 거래 중', q.over && q.over.session === 'PRE_MARKET' && q.over.sessionName === '프리마켓' && q.over.open === true);
  ok('프리마켓 136.24 · 정규장 종가 대비 −1.53 · −1.11%', q.over.price === 136.24 && q.over.change === -1.53 && q.over.ratio === -1.11, `${q.over.price} ${q.over.change} ${q.over.ratio}`);
  ok('정규장은 전날 종가 그대로', q.price === 137.77 && q.marketStatus === 'CLOSE');
}

console.log('\n[2-3] 실시간 원문 — 엔비디아 애프터마켓 (2026-12-19 07:11 KST)');
{
  const q = parseUsQuotes(fixture('naver-worldstock-NVDA.O-aftermarket.json'))['NVDA.O'];
  ok('AFTER_MARKET → 애프터마켓 · 거래 중', q.over && q.over.session === 'AFTER_MARKET' && q.over.sessionName === '애프터마켓' && q.over.open === true);
  ok('애프터마켓 140.84 · 정규장 종가 대비 −0.38 · −0.27%', q.over.price === 140.84 && q.over.change === -0.38 && q.over.ratio === -0.27, `${q.over.price} ${q.over.change} ${q.over.ratio}`);
  ok('정규장은 막 끝난 12-18 장의 종가 141.22 · +2.50%', q.price === 141.22 && q.ratio === 2.5 && q.marketStatus === 'CLOSE' && q.at === '2026-12-18T16:00:00-05:00', `${q.price} ${q.ratio} ${q.at}`);
}

console.log('\n[3] 자동완성 — 미국 종목만');
{
  const n = parseUsSearch(fixture('naver-ac-NVDA.json'));
  ok('NVDA → 엔비디아 NVDA.O', n.length === 1 && n[0].code === 'NVDA.O' && n[0].name === '엔비디아' && n[0].symbol === 'NVDA', JSON.stringify(n));
  const b = parseUsSearch(fixture('naver-ac-berkshire.json'));
  ok('버크셔 → BRKb · BRKa · BHLB.K (코드는 원문 그대로)', b.map((x) => x.code).join() === 'BRKb,BRKa,BHLB.K', b.map((x) => x.code).join());
  const mixed = { items: [
    { code: '2788', name: 'Apple International', reutersCode: '2788.T', nationCode: 'JPN', category: 'stock' },
    { code: '005930', name: '삼성전자', reutersCode: '005930', nationCode: 'KOR', category: 'stock' },
    { code: 'AAPL', name: '애플', reutersCode: 'AAPL.O', nationCode: 'USA', category: 'stock', typeCode: 'NASDAQ' },
    { code: 'X', name: '이상', reutersCode: '../x', nationCode: 'USA', category: 'stock' },
  ] };
  ok('일본·한국 종목과 이상한 코드는 뺀다', parseUsSearch(mixed).map((x) => x.code).join() === 'AAPL.O');
}

console.log('\n[4] 워커 경로');
{
  const env = { ASSETS: { fetch: async () => new Response('ASSET') } };
  let put = 0;
  globalThis.caches = { default: { match: async () => undefined, put: async () => { put++; } } };
  const waits = []; const ctx = { waitUntil: (p) => waits.push(p) };
  const orig = globalThis.fetch;
  let asked = '';
  globalThis.fetch = async (url) => { asked = url; return { ok: true, json: async () => fixture(/ac\.stock/.test(url) ? 'naver-ac-NVDA.json' : 'naver-worldstock-NVDA.O.json') }; };

  let res = await worker.fetch(new Request('https://x/api/us?codes=NVDA.O,ZZZZ.O'), env, ctx);
  await Promise.all(waits);
  let body = await res.json();
  ok('GET /api/us → 200 · 엔비디아 시세', res.status === 200 && body.quotes['NVDA.O'] && body.quotes['NVDA.O'].over.price === 134.05);
  ok('한 번에 청한다 (쉼표로)', /worldstock\/stock\/NVDA\.O,ZZZZ\.O$/.test(asked), asked);
  ok('원천에 없는 코드는 missing 으로 알린다', body.missing.join() === 'ZZZZ.O');
  ok('캐시에 둔다 (20초)', put === 1 && /max-age=20/.test(res.headers.get('cache-control')));
  res = await worker.fetch(new Request('https://x/api/us'), env, ctx);
  ok('코드가 없으면 400', res.status === 400);
  res = await worker.fetch(new Request('https://x/api/us?codes=../x'), env, ctx);
  ok('이상한 코드뿐이면 400 (원천을 부르지 않는다)', res.status === 400);

  res = await worker.fetch(new Request('https://x/api/us-search?q=nvidia'), env, ctx);
  body = await res.json();
  ok('GET /api/us-search?q=nvidia → 엔비디아', res.status === 200 && body.items[0].code === 'NVDA.O' && /ac\?q=nvidia/.test(asked), asked);
  ok('검색은 하루 둔다', /max-age=86400/.test(res.headers.get('cache-control')));
  res = await worker.fetch(new Request('https://x/api/us-search?q=%20'), env, ctx);
  ok('검색어가 없으면 400', res.status === 400);
  res = await worker.fetch(new Request('https://x/api/us-search?q=' + encodeURIComponent('엔비디아')), env, ctx);
  ok('한글 검색어는 인코딩해서 넘긴다', /q=%EC%97%94/.test(asked), asked);

  globalThis.fetch = async () => ({ ok: false, status: 503 });
  res = await worker.fetch(new Request('https://x/api/us?codes=NVDA.O'), env, ctx);
  ok('원천이 실패하면 502 와 까닭', res.status === 502 && /503/.test((await res.json()).detail));
  let threw = null;
  try { await fetchUsQuotes(['NVDA.O'], async () => ({ ok: false, status: 500 })); } catch (e) { threw = e; }
  ok('fetchUsQuotes 도 실패를 던진다', threw && /500/.test(threw.message));
  globalThis.fetch = orig;
}

console.log(`\n${'─'.repeat(52)}`);
console.log(`통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
