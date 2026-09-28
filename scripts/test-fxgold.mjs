#!/usr/bin/env node
/*
 * test-fxgold.mjs — 환율·금 국제시세 파서와 /api/fxgold 검증
 *
 * 원천에 실제로 붙지 않는다. 대신 러너에서 **실제로 받은 원문**을 픽스처로 두고
 * 그것에 맞춘다(scripts/fixtures/). 이 저장소는 한 번 응답 모양을 추측해 짜서
 * 테스트는 다 통과했는데 실서비스에서 한 종목도 못 읽은 적이 있다.
 *
 * 실행: node scripts/test-fxgold.mjs
 */

import { readFileSync } from 'node:fs';
import { parseFx, fetchFx, FX_PAIRS, FX_ENDPOINT, parseGoldStandard, parseGoldSpot, fetchGold, GOLD_BASE } from '../fxgold.js';
import worker, { collectFxGold } from '../worker.js';

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  ✅ ' + n); } else { fail++; console.log('  ❌ ' + n + (d ? ' — ' + d : '')); } };
const fixture = (f) => JSON.parse(readFileSync(new URL('./fixtures/' + f, import.meta.url), 'utf8'));

const FX = fixture('einfomax-requestsubject.json');
const AT = Date.parse('2026-09-28T14:00:00+09:00');   // 픽스처를 받은 무렵
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

console.log('\n[1] 환율 — 실제 원문(2026-09-28 13:53 고시)을 읽는다');
{
  const rows = parseFx(FX, AT);
  const by = Object.fromEntries(rows.map((r) => [r.pair, r]));
  ok('일곱 통화쌍 모두', rows.length === 7, rows.map((r) => r.pair).join());
  ok('무역보험공사 화면 순서(원화 넷 먼저)', rows.map((r) => r.pair).join() === FX_PAIRS.map((p) => p.pair).join());

  const usd = by['USD/KRW'];
  ok('달러 매매기준율 1,358.10', usd.base === 1358.1, String(usd.base));
  ok('전일 대비 −0.90 (DIFFSIGN 5 = 하락)', usd.change === -0.9, String(usd.change));
  ok('등락률은 전일 기준율(1,359.00)에 견준다', near(usd.ratio, (-0.9 / 1359) * 100), String(usd.ratio));
  ok('현찰 살 때 1,381.86 · 팔 때 1,334.34', usd.cashBuy === 1381.86 && usd.cashSell === 1334.34);
  ok('송금 보낼 때 1,371.40 · 받을 때 1,344.80', usd.sendRate === 1371.4 && usd.receiveRate === 1344.8);
  ok('시가·고가·저가', usd.open === 1352 && usd.high === 1362.5 && usd.low === 1352);
  ok('고시 회차 350', usd.round === 350, String(usd.round));
  ok('고시 시각은 한국 시각', usd.at === '2026-09-28T13:53:03+09:00', usd.at);
  ok('오늘 고시는 멈춘 값이 아니다', usd.stale === false);

  ok('엔화는 100엔당 원', by['JPY/KRW'].base === 860.81 && by['JPY/KRW'].unit === '100엔');
  ok('위안 상승(DIFFSIGN 2)은 +', by['CNY/KRW'].change === 0.12, String(by['CNY/KRW'].change));
  ok('유로 1,546.54', by['EUR/KRW'].base === 1546.54);
}

console.log('\n[2] 멈춰 있는 교차 환율을 오늘 값처럼 보이지 않는다');
{
  /*
   * USD/JPY·EUR/USD·USD/CNY 는 원천에서 2024-03-28 11:17:52 에 멈춰 있다.
   * 무역보험공사 화면은 날짜 없이 그 값을 그대로 띄운다. 2년 묵은 값을 오늘
   * 환율로 읽지 않도록 stale 을 세운다.
   */
  const by = Object.fromEntries(parseFx(FX, AT).map((r) => [r.pair, r]));
  for (const p of ['USD/JPY', 'EUR/USD', 'USD/CNY']) {
    ok(`${p} 는 멈춘 값`, by[p].stale === true && by[p].at === '2024-03-28T11:17:52+09:00', by[p].at);
  }
  ok('교차 환율에는 현찰·송금 칸이 없다(0 으로 지어내지 않는다)',
    by['USD/JPY'].cashBuy === null && by['USD/JPY'].sendRate === null);
  ok('교차 환율 소수점은 그대로', by['EUR/USD'].base === 1.082449);

  // 주말을 넘긴 월요일 아침 — 금요일 고시는 멈춘 값이 아니다
  const monday = Date.parse('2026-09-28T08:30:00+09:00');
  const fri = [JSON.stringify({ OutBlock: { DATE: '20260925', TRTIME: '153000', CLOSE: '1360.00', DIFF: '1.00', DIFFSIGN: '2' }, code: 'CURR@USDKRW@KEB' })];
  ok('주말을 넘긴 금요일 고시는 그대로 쓴다', parseFx(fri, monday)[0].stale === false);
}

console.log('\n[3] 원천이 조금 달라져도 던지지 않는다');
{
  ok('배열이 아니면 빈 결과', parseFx({}).length === 0 && parseFx(null).length === 0);
  ok('빈 배열이면 빈 결과', parseFx([]).length === 0);
  ok('깨진 원소는 건너뛴다', parseFx(['{깨짐', ...FX], AT).length === 7);
  ok('문자열이 아니라 객체로 와도 읽는다', parseFx(FX.map((s) => JSON.parse(s)), AT).length === 7);
  const zero = [JSON.stringify({ OutBlock: { DATE: '20260928', TRTIME: '090000', CLOSE: '0' }, code: 'CURR@USDKRW@KEB' })];
  ok('기준율이 0 이면 줄을 만들지 않는다', parseFx(zero, AT).length === 0);
  const noDiff = [JSON.stringify({ OutBlock: { DATE: '20260928', TRTIME: '090000', CLOSE: '1350.5' }, code: 'CURR@USDKRW@KEB' })];
  const r = parseFx(noDiff, AT)[0];
  ok('전일 대비가 없으면 null (0 으로 지어내지 않는다)', r.change === null && r.ratio === null, JSON.stringify(r));
  const badDate = [JSON.stringify({ OutBlock: { DATE: '', TRTIME: '', CLOSE: '1350.5' }, code: 'CURR@USDKRW@KEB' })];
  ok('고시 시각을 모르면 멈춘 값으로 친다', parseFx(badDate, AT)[0].stale === true);
  const flip = [JSON.stringify({ OutBlock: { DATE: '20260928', TRTIME: '090000', CLOSE: '1350', DIFF: '2.00', DIFFSIGN: '5' }, code: 'CURR@USDKRW@KEB' })];
  ok('DIFF 부호와 DIFFSIGN 이 어긋나면 DIFFSIGN 을 믿는다', parseFx(flip, AT)[0].change === -2);
}

console.log('\n[4] 받아 오기 — 머리말을 갖춰 부르고, 빈 값은 실패로 친다');
{
  let seen = null;
  const good = async (url, opt) => { seen = { url, opt }; return { ok: true, json: async () => FX }; };
  const rows = await fetchFx(good, AT);
  ok('일곱 줄을 돌려준다', rows.length === 7);
  ok('POST 로 부른다', seen.opt.method === 'POST' && seen.url === FX_ENDPOINT);
  ok('Referer 를 보낸다 — 없으면 200 에 빈 배열이 온다(러너에서 확인)', /ksureapi\.einfomax\.co\.kr/.test(seen.opt.headers.Referer || ''));
  const params = new URLSearchParams(seen.opt.body).getAll('param[]');
  ok('일곱 통화쌍을 모두 청한다', params.length === 7 && params.includes('CURR@USDKRW@KEB'), params.join());

  let threw = null;
  try { await fetchFx(async () => ({ ok: true, json: async () => [] }), AT); } catch (e) { threw = e; }
  ok('빈 배열은 조용히 넘기지 않고 실패로 알린다', threw && /빈 값/.test(threw.message), threw && threw.message);
  threw = null;
  try { await fetchFx(async () => ({ ok: false, status: 503 }), AT); } catch (e) { threw = e; }
  ok('HTTP 오류는 상태 코드와 함께', threw && /503/.test(threw.message));
}

const SP = fixture('koreagoldx-standard-price.json').standardPrice;
const MAIN = fixture('koreagoldx-api-main.json');
const GAT = Date.parse('2025-10-13T18:00:00+09:00');   // 금 픽스처(보관본) 무렵

console.log('\n[5] 금 매매기준가 — 보관본 원문(2025-10-13 17:49:55 고시)');
{
  const g = parseGoldStandard(SP, GAT);
  ok('국제기준시세 4,078.30 USD/T.oz (mp_ask)', g.ask === 4078.3, String(g.ask));
  ok('전일 대비 +66.53 (turm_ask)', g.askChange === 66.53);
  ok('등락률은 전일(4,011.77)에 견준다', near(g.askRatio, (66.53 / 4011.77) * 100), String(g.askRatio));
  ok('기준환율 1,429.60 KRW/USD', g.rate === 1429.6);
  ok('기준환율 전일 대비 −1.45', g.rateChange === -1.45);
  ok('금(Au)', g.type === 'Au' && g.name === '금');
  ok('고시시간은 한국 시각', g.at === '2025-10-13T17:49:55+09:00', g.at);
  ok('그날은 멈춘 값이 아니다', g.stale === false);
  ok('일주일 지나면 멈춘 값', parseGoldStandard(SP, GAT + 7 * 864e5).stale === true);
  ok('국제기준시세가 없으면 null', parseGoldStandard({ ...SP, mp_ask: 0 }) === null && parseGoldStandard(null) === null);
  const noTurm = parseGoldStandard({ ...SP, turm_ask: undefined, turm_exchange_rate: undefined }, GAT);
  ok('turm 이 없으면 전일 값과의 차로', near(noTurm.askChange, 4078.3 - 4011.77, 1e-6) && near(noTurm.rateChange, 1429.6 - 1431.05, 1e-6));
  const bare = parseGoldStandard({ mp_ask: 4000, date: '2025-10-13 09:00:00' }, GAT);
  ok('전일 값도 없으면 null (0 으로 지어내지 않는다)', bare.askChange === null && bare.askRatio === null && bare.rate === null);
}

console.log('\n[6] 금 실시간 국제시세(LIVE SPOT) — 보관본 원문');
{
  const rows = parseGoldSpot(MAIN.marketPriceList, GAT);
  ok('금·은·백금·팔라듐 순서', rows.map((r) => r.name).join() === '금,은,백금,팔라듐', rows.map((r) => r.name).join());
  const au = rows[0];
  ok('금 Bid 4,076.50 · Ask 4,078.30', au.bid === 4076.5 && au.ask === 4078.3);
  ok('금 등락 +66.53 · +1.63%', au.bidChange === 66.53 && au.bidRatio === 1.63);
  const pd = rows[3];
  ok('팔라듐 Bid/Ask 변동이 서로 달라도 따로 읽는다', pd.bidChange === 38.0599 && pd.askChange === 45.2);
  const down = parseGoldSpot([{ type: 'au', bid: 4000, ask: 4001, bidDiff: 12.5, bidDiffPer: -0.31, askDiff: 12.5, askDiffPer: -0.31, date: '2025-10-14 09:00:00' }], GAT)[0];
  ok('변동폭에 부호가 없어도 등락률이 음수면 하락', down.bidChange === -12.5 && down.askChange === -12.5);
  ok('모르는 종류·빈 값은 건너뛴다', parseGoldSpot([{ type: 'xx', bid: 1 }, { type: 'ag' }], GAT).length === 0);
  ok('배열이 아니면 빈 결과', parseGoldSpot(null).length === 0);
}

/** 금거래소를 흉내 낸다. 첫 화면 → 토큰·쿠키, 그다음 POST 두 번. */
function fakeGold({ homeStatus = 200, chartBody = { standardPrice: SP }, mainBody = MAIN, mainStatus = 200 } = {}) {
  const calls = [];
  const f = async (url, opt = {}) => {
    calls.push({ url, opt });
    if (url === GOLD_BASE + '/') {
      return {
        ok: homeStatus === 200, status: homeStatus,
        headers: { getSetCookie: () => ['JSESSIONID=abc123; Path=/; HttpOnly', 'AWSALB=zz; Path=/'] },
        text: async () => '<html><head><meta name="csrf-token" content="TOKEN-XYZ" /></head></html>',
      };
    }
    if (url === GOLD_BASE + '/api/main/chart') return { ok: true, status: 200, json: async () => chartBody };
    if (url === GOLD_BASE + '/api/main') return { ok: mainStatus === 200, status: mainStatus, json: async () => mainBody };
    throw new Error('예상 밖 주소 ' + url);
  };
  return { f, calls };
}

console.log('\n[7] 금 받아 오기 — 사이트 스크립트처럼 토큰·쿠키를 갖춘다');
{
  const { f, calls } = fakeGold();
  const g = await fetchGold(f, GAT);
  ok('매매기준가를 돌려준다', g.standard.ask === 4078.3);
  ok('실시간 국제시세도', g.spot.length === 4 && g.spotError === null);
  const chart = calls.find((c) => c.url.endsWith('/api/main/chart'));
  ok('첫 화면을 먼저 받는다', calls[0].url === GOLD_BASE + '/');
  ok('X-CSRF-Token 을 붙인다(사이트 jQuery 가 그렇게 한다)', chart.opt.headers['X-CSRF-Token'] === 'TOKEN-XYZ');
  ok('세션 쿠키를 이어 보낸다', chart.opt.headers.Cookie === 'JSESSIONID=abc123; AWSALB=zz', chart.opt.headers.Cookie);
  ok('POST 폼으로 금(Au)을 청한다', chart.opt.method === 'POST' && /domesicType=Au/.test(chart.opt.body) && /internationalType=Au/.test(chart.opt.body));

  let threw = null;
  try { await fetchGold(fakeGold({ homeStatus: 403 }).f, GAT); } catch (e) { threw = e; }
  ok('403 이면 막혔다고 말한다', threw && /막았습니다/.test(threw.message) && /403/.test(threw.message), threw && threw.message);
  threw = null;
  try { await fetchGold(fakeGold({ chartBody: { nothing: 1 } }).f, GAT); } catch (e) { threw = e; }
  ok('매매기준가가 없으면 실패로 알린다', threw && /찾지 못했습니다/.test(threw.message));
  const half = await fetchGold(fakeGold({ mainStatus: 500 }).f, GAT);
  ok('실시간 국제시세만 실패하면 매매기준가는 그대로', half.standard.ask === 4078.3 && half.spot.length === 0 && /500/.test(half.spotError));
}

console.log('\n[8] /api/fxgold — 한쪽이 막혀도 다른 쪽은 보여 준다');
{
  const both = async (url, opt) => {
    if (url === FX_ENDPOINT) return { ok: true, json: async () => FX };
    return fakeGold().f(url, opt);
  };
  const p = await collectFxGold(both, AT);
  ok('환율 일곱 줄', p.fx.rows && p.fx.rows.length === 7);
  ok('금 매매기준가', p.gold.standard && p.gold.standard.ask === 4078.3);
  ok('출처 표시', p.fx.source === 'ksure-einfomax' && p.gold.source === 'koreagoldx');

  const goldBlocked = async (url, opt) => (url === FX_ENDPOINT ? { ok: true, json: async () => FX } : fakeGold({ homeStatus: 403 }).f(url, opt));
  const q = await collectFxGold(goldBlocked, AT);
  ok('금이 막혀도 환율은 온다', q.fx.rows.length === 7 && !q.gold.standard);
  ok('금 쪽에는 까닭이 적힌다', /403/.test(q.gold.error), q.gold.error);

  const fxDown = async (url, opt) => (url === FX_ENDPOINT ? { ok: true, json: async () => [] } : fakeGold().f(url, opt));
  const r = await collectFxGold(fxDown, AT);
  ok('환율이 비어도 금은 온다', !r.fx.rows && /빈 값/.test(r.fx.error) && r.gold.standard.ask === 4078.3);

  const slow = async (url, opt) => { throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); };
  const t = await collectFxGold(slow, AT);
  ok('늦으면 늦다고 적는다', /늦습니다/.test(t.fx.error) && /늦습니다/.test(t.gold.error), t.fx.error);

  // 라우팅 — 워커를 통째로 불러 본다
  const env = { ASSETS: { fetch: async () => new Response('ASSET') } };
  let put = 0;
  globalThis.caches = { default: { match: async () => undefined, put: async () => { put++; } } };
  const waits = [];
  const ctx = { waitUntil: (pr) => waits.push(pr) };
  const orig = globalThis.fetch;
  globalThis.fetch = both;
  let res = await worker.fetch(new Request('https://x/api/fxgold'), env, ctx);
  await Promise.all(waits);
  const body = await res.json();
  ok('GET /api/fxgold 200', res.status === 200);
  ok('환율·금이 함께 온다', body.fx.rows.length === 7 && body.gold.standard.ask === 4078.3);
  ok('1분 캐시', /max-age=60/.test(res.headers.get('cache-control')), res.headers.get('cache-control'));
  ok('엣지 캐시에 둔다', put === 1);
  res = await worker.fetch(new Request('https://x/api/fxgold', { method: 'POST' }), env, ctx);
  ok('POST 는 405', res.status === 405);

  globalThis.fetch = async () => { throw new Error('down'); };
  put = 0;
  res = await worker.fetch(new Request('https://x/api/fxgold'), env, ctx);
  await Promise.all(waits);
  const dead = await res.json();
  ok('둘 다 실패해도 200 에 까닭을 싣는다', res.status === 200 && dead.fx.error && dead.gold.error);
  ok('둘 다 실패한 응답은 캐시에 두지 않는다', put === 0);
  res = await worker.fetch(new Request('https://x/api/price'), env, ctx);
  ok('기존 /api/price 는 그대로', res.status === 400);
  globalThis.fetch = orig;
}

console.log(`\n${'─'.repeat(52)}`);
console.log(`통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
