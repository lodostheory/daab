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
import { parseFx, fetchFx, FX_PAIRS, FX_ENDPOINT, parseNaverGold, parseNaverGoldDaily, fetchGold, NAVER_GOLD, toKstIso, mergeGoldHistory, fetchGoldHistory, GOLD_HISTORY_PAGES } from '../fxgold.js';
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
  ok('원화 환율 넷', rows.length === 4, rows.map((r) => r.pair).join());
  ok('무역보험공사 화면 순서', rows.map((r) => r.pair).join() === 'USD/KRW,JPY/KRW,EUR/KRW,CNY/KRW');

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

console.log('\n[1-2] 호주 달러·베트남 동 — 실제 원문(2026-12-03 15:44 고시)');
{
  /*
   * 원문은 일곱 코드를 청했을 때의 응답이다: VND·AUD·USD·(없는 코드 둘은 null)·GBP·HKD.
   * null 이 섞여 와도 건너뛰고, 우리가 쓰는 통화만 순서대로 남는다.
   */
  const RAW = fixture('einfomax-requestsubject-vnd-aud.json');
  ok('원문에 null 이 섞여 있다(없는 코드)', RAW.includes(null));
  const rows = parseFx(RAW, Date.parse('2026-12-03T16:00:00+09:00'));
  ok('USD·AUD·VND 만, 정해 둔 순서로', rows.map((r) => r.pair).join() === 'USD/KRW,AUD/KRW,VND/KRW', rows.map((r) => r.pair).join());
  const aud = rows[1], vnd = rows[2];
  ok('호주 달러 875.82 · −5.91', aud.base === 875.82 && aud.change === -5.91 && aud.unit === '1호주달러');
  ok('호주 달러 현찰 살 때 893.07 · 송금 보낼 때 884.57', aud.cashBuy === 893.07 && aud.sendRate === 884.57);
  ok('베트남 동은 100동당 5.02원', vnd.base === 5.02 && vnd.unit === '100동' && vnd.name === '베트남 동');
  ok('베트남 동 전일 대비 −0.06', vnd.change === -0.06);
  ok('같은 고시 시각', aud.at === '2026-12-03T15:44:32+09:00' && vnd.at === aud.at, aud.at);
  ok('GBP·HKD 는 청하지 않았으므로 넣지 않는다', !rows.some((r) => /GBP|HKD/.test(r.pair)));
}

console.log('\n[2] 멈춘 교차 환율은 넣지 않는다');
{
  /*
   * USD/JPY·EUR/USD·USD/CNY 는 원천에서 2024-03-28 11:17:52 에 멈춰 있다. 무역보험공사
   * 화면은 날짜 없이 그 값을 그대로 띄우지만, 여기서는 청하지도 표에 넣지도 않는다.
   * 픽스처는 일곱 쌍을 청했을 때의 원문이라 세 줄이 들어 있다 — 와도 거른다.
   */
  const codes = FX_PAIRS.map((p) => p.code);
  ok('청하는 통화쌍은 원화 환율뿐(교차 환율 없음)', codes.every((c) => /KRW@KEB$/.test(c)) && !codes.some((c) => /USDJPY|EURUSD|USDCNY/.test(c)), codes.join());
  const pairs = parseFx(FX, AT).map((r) => r.pair);
  ok('원천이 보내도 표에 넣지 않는다', !pairs.some((p) => /USD\/JPY|EUR\/USD|USD\/CNY/.test(p)), pairs.join());

  // 원화 환율이 멈추면 — 지우지 않고 '오래된 값' 으로 표시한다
  const old = [JSON.stringify({ OutBlock: { DATE: '20260901', TRTIME: '153000', CLOSE: '1350.00', DIFF: '1.00', DIFFSIGN: '2' }, code: 'CURR@USDKRW@KEB' })];
  ok('원화 환율이 일주일 넘게 멈추면 오래된 값', parseFx(old, AT)[0].stale === true);

  // 주말을 넘긴 월요일 아침 — 금요일 고시는 오래된 값이 아니다
  const monday = Date.parse('2026-09-28T08:30:00+09:00');
  const fri = [JSON.stringify({ OutBlock: { DATE: '20260925', TRTIME: '153000', CLOSE: '1360.00', DIFF: '1.00', DIFFSIGN: '2' }, code: 'CURR@USDKRW@KEB' })];
  ok('주말을 넘긴 금요일 고시는 그대로 쓴다', parseFx(fri, monday)[0].stale === false);
}

console.log('\n[3] 원천이 조금 달라져도 던지지 않는다');
{
  ok('배열이 아니면 빈 결과', parseFx({}).length === 0 && parseFx(null).length === 0);
  ok('빈 배열이면 빈 결과', parseFx([]).length === 0);
  ok('깨진 원소는 건너뛴다', parseFx(['{깨짐', ...FX], AT).length === 4);
  ok('문자열이 아니라 객체로 와도 읽는다', parseFx(FX.map((s) => JSON.parse(s)), AT).length === 4);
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
  ok('픽스처(2026-09, 네 쌍뿐)에 있는 만큼 돌려준다', rows.length === 4);
  ok('POST 로 부른다', seen.opt.method === 'POST' && seen.url === FX_ENDPOINT);
  ok('Referer 를 보낸다 — 없으면 200 에 빈 배열이 온다(러너에서 확인)', /ksureapi\.einfomax\.co\.kr/.test(seen.opt.headers.Referer || ''));
  const params = new URLSearchParams(seen.opt.body).getAll('param[]');
  ok('원화 여섯 쌍을 청한다', params.length === 6 && params.includes('CURR@USDKRW@KEB') && params.includes('CURR@VNDKRW@KEB') && !params.includes('CURR@USDJPY@KEB'), params.join());

  let threw = null;
  try { await fetchFx(async () => ({ ok: true, json: async () => [] }), AT); } catch (e) { threw = e; }
  ok('빈 배열은 조용히 넘기지 않고 실패로 알린다', threw && /빈 값/.test(threw.message), threw && threw.message);
  threw = null;
  try { await fetchFx(async () => ({ ok: false, status: 503 }), AT); } catch (e) { threw = e; }
  ok('HTTP 오류는 상태 코드와 함께', threw && /503/.test(threw.message));
}

const GOLD = fixture('naver-gold-GCcv1.json');
const DAILY = fixture('naver-gold-GCcv1-prices.json');
const GAT = Date.parse('2026-09-28T14:20:00+09:00');   // 금 픽스처를 받은 무렵

console.log('\n[5] 국제 금 — 네이버 원문(2026-09-28 14:20 KST)');
{
  const g = parseNaverGold(GOLD, GAT);
  ok('4,225.20 USD/T.oz', g.price === 4225.2 && g.unit === 'USD/T.oz', `${g.price} ${g.unit}`);
  ok('전일 대비 −96.00 (fluctuationsType 5 = 하락)', g.change === -96, String(g.change));
  ok('등락률 −2.22%', g.ratio === -2.22);
  ok('전일 종가 4,321.20', g.prevClose === 4321.2);
  ok('시가·고가·저가', g.open === 4315 && g.high === 4315.6 && g.low === 4222.5);
  ok('52주 최고·최저', g.high52 === 5626.8 && g.low52 === 3785.5);
  ok('COMEX · 2026년 12월물 · 10분 지연', g.exchange === 'COMEX' && g.contract === '2026년 12월물' && g.delay === '10분 지연', `${g.exchange} ${g.contract} ${g.delay}`);
  ok('거래 중', g.trading === true);
  ok('시각은 한국 시각으로 (00:09:45 CDT → 14:09:45 KST)', g.at === '2026-09-28T14:09:45+09:00', g.at);
  ok('방금 것은 오래된 값이 아니다', g.stale === false);
  ok('닷새 넘으면 오래된 값', parseNaverGold(GOLD, GAT + 6 * 864e5).stale === true);
  ok('가격이 없으면 null', parseNaverGold({ ...GOLD, closePrice: '-' }) === null && parseNaverGold(null) === null);
  const up = parseNaverGold({ ...GOLD, fluctuations: '12.30', fluctuationsRatio: '0.29', fluctuationsType: { code: '2' } }, GAT);
  ok('상승은 +', up.change === 12.3 && up.ratio === 0.29);
  const flip = parseNaverGold({ ...GOLD, fluctuations: '12.30', fluctuationsType: { code: '5' } }, GAT);
  ok('숫자 부호와 방향 코드가 어긋나면 방향 코드를 믿는다', flip.change === -12.3);
  const bare = parseNaverGold({ closePrice: '4,000.00', localTradedAt: '2026-09-28T00:00:00-05:00' }, GAT);
  ok('나머지가 없으면 null (0 으로 지어내지 않는다)', bare.change === null && bare.open === null && bare.high52 === null && bare.prevClose === null);
  ok('toKstIso 가 오프셋을 반영한다', toKstIso('2026-09-25T16:00:00-05:00') === '2026-09-26T06:00:00+09:00');
}

console.log('\n[6] 최근 종가 — 네이버 원문');
{
  const d = parseNaverGoldDaily(DAILY);
  ok('다섯 날', d.length === 5);
  ok('최근 것부터 · 거래소 날짜 그대로', d[0].date === '2026-09-25' && d[4].date === '2026-09-21', d.map((x) => x.date).join());
  ok('09-25 종가 4,321.20 · +23.20 · +0.54%', d[0].close === 4321.2 && d[0].change === 23.2 && d[0].ratio === 0.54);
  ok('09-24 하락 −20.40', d[1].change === -20.4 && d[1].ratio === -0.47);
  ok('상세의 전일 종가와 맞물린다', d[0].close === parseNaverGold(GOLD, GAT).prevClose);
  ok('깨진 줄은 건너뛴다', parseNaverGoldDaily([{ closePrice: '-' }, { localTradedAt: 'x', closePrice: '1' }, ...DAILY]).length === 5);
  ok('배열이 아니면 빈 결과', parseNaverGoldDaily(null).length === 0);
}

/** 네이버를 흉내 낸다 */
function fakeNaver({ status = 200, histStatus = 200, body = GOLD } = {}) {
  const calls = [];
  const f = async (url, opt = {}) => {
    calls.push({ url, opt });
    if (url === NAVER_GOLD) return { ok: status === 200, status, json: async () => body };
    if (url.startsWith(NAVER_GOLD + '/prices')) return { ok: histStatus === 200, status: histStatus, json: async () => DAILY };
    throw new Error('예상 밖 주소 ' + url);
  };
  return { f, calls };
}

console.log('\n[7] 금 받아 오기');
{
  const { f, calls } = fakeNaver();
  const g = await fetchGold(f, GAT);
  ok('지금 값', g.price === 4225.2);
  ok('최근 종가 다섯', g.daily.length === 5 && g.dailyError === null);
  ok('네이버 모바일 Referer 를 보낸다', /m\.stock\.naver\.com/.test(calls[0].opt.headers.Referer));
  let threw = null;
  try { await fetchGold(fakeNaver({ status: 500 }).f, GAT); } catch (e) { threw = e; }
  ok('HTTP 오류는 상태 코드와 함께', threw && /500/.test(threw.message));
  threw = null;
  try { await fetchGold(fakeNaver({ body: { nothing: 1 } }).f, GAT); } catch (e) { threw = e; }
  ok('모양이 바뀌면 그렇다고 알린다', threw && /찾지 못했습니다/.test(threw.message));
  const half = await fetchGold(fakeNaver({ histStatus: 503 }).f, GAT);
  ok('최근 종가만 실패하면 지금 값은 그대로', half.price === 4225.2 && half.daily.length === 0 && /503/.test(half.dailyError));
}

console.log('\n[8] /api/fxgold — 한쪽이 막혀도 다른 쪽은 보여 준다');
{
  const both = async (url, opt) => (url === FX_ENDPOINT ? { ok: true, json: async () => FX } : fakeNaver().f(url, opt));
  const p = await collectFxGold(both, AT);
  ok('환율 네 줄', p.fx.rows && p.fx.rows.length === 4);
  ok('국제 금', p.gold.price === 4225.2 && p.gold.daily.length === 5);
  ok('출처 표시', p.fx.source === 'ksure-einfomax' && p.gold.source === 'naver');

  const goldDown = async (url, opt) => (url === FX_ENDPOINT ? { ok: true, json: async () => FX } : fakeNaver({ status: 503 }).f(url, opt));
  const q = await collectFxGold(goldDown, AT);
  ok('금이 막혀도 환율은 온다', q.fx.rows.length === 4 && !q.gold.price);
  ok('금 쪽에는 까닭이 적힌다', /503/.test(q.gold.error), q.gold.error);

  const fxDown = async (url, opt) => (url === FX_ENDPOINT ? { ok: true, json: async () => [] } : fakeNaver().f(url, opt));
  const r = await collectFxGold(fxDown, AT);
  ok('환율이 비어도 금은 온다', !r.fx.rows && /빈 값/.test(r.fx.error) && r.gold.price === 4225.2);

  const slow = async () => { throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); };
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
  ok('환율·금이 함께 온다', body.fx.rows.length === 4 && body.gold.price === 4225.2);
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

console.log('\n[9] 국제 금 1년치 종가 — 네이버 원문 다섯 쪽(2026-12-02 까지)');
{
  const PAGES = fixture('naver-gold-GCcv1-prices-5pages.json');
  ok('다섯 쪽 × 60', PAGES.length === 5 && PAGES.every((p) => p.length === 60));
  const h = mergeGoldHistory(PAGES);
  ok('마지막 날부터 365일 — 252 거래일', h.length === 252, String(h.length));
  ok('오래된 것부터', h[0].date === '2025-12-02' && h[h.length - 1].date === '2026-12-02', `${h[0].date} … ${h[h.length - 1].date}`);
  ok('날짜가 겹치지 않고 차례대로', h.every((r, i) => i === 0 || r.date > h[i - 1].date));
  ok('종가 값 그대로 (2026-12-02 3,651.90)', h[h.length - 1].close === 3651.9);
  ok('1년보다 오래된 날은 버린다', !h.some((r) => r.date < '2025-12-02'));
  // 쪽이 겹쳐 와도(같은 날이 두 번) 하나만
  ok('겹치는 날은 하나만', mergeGoldHistory([PAGES[0], PAGES[0]]).length === 60);
  ok('빈 입력은 빈 결과', mergeGoldHistory([]).length === 0 && mergeGoldHistory(null).length === 0);

  const asked = [];
  const pageFetch = (fail = new Set()) => async (url) => {
    asked.push(url);
    const p = Number(new URL(url).searchParams.get('page'));
    if (fail.has(p)) return { ok: false, status: 500 };
    return { ok: true, json: async () => PAGES[p - 1] };
  };
  const g = await fetchGoldHistory(pageFetch());
  ok('다섯 쪽을 청한다(pageSize 60 — 네이버 상한)', asked.length === GOLD_HISTORY_PAGES && asked.every((u) => /pageSize=60$/.test(u)), asked[0]);
  ok('252 거래일 · 빠진 쪽 없음', g.rows.length === 252 && g.partial === false);
  const mid = await fetchGoldHistory(pageFetch(new Set([3])));
  ok('가운데 쪽이 빠지면 그 앞까지만(구멍 난 그림을 만들지 않는다)', mid.partial === true && mid.rows[0].date >= '2026-06-12', `${mid.rows[0].date} · ${mid.rows.length}`);
  let threw = null;
  try { await fetchGoldHistory(pageFetch(new Set([1]))); } catch (e) { threw = e; }
  ok('첫 쪽(최근)이 빠지면 실패로 알린다', threw && /500/.test(threw.message), threw && threw.message);

  // 라우팅
  const env = { ASSETS: { fetch: async () => new Response('ASSET') } };
  let put = 0;
  globalThis.caches = { default: { match: async () => undefined, put: async () => { put++; } } };
  const waits = []; const ctx = { waitUntil: (pr) => waits.push(pr) };
  const orig = globalThis.fetch;
  globalThis.fetch = pageFetch();
  let res = await worker.fetch(new Request('https://x/api/gold-history'), env, ctx);
  await Promise.all(waits);
  const body = await res.json();
  ok('GET /api/gold-history 200 · 252일', res.status === 200 && body.rows.length === 252 && body.source === 'naver');
  ok('하루 한 번 바뀌는 값 — 1시간 캐시', /max-age=3600/.test(res.headers.get('cache-control')) && put === 1, res.headers.get('cache-control'));
  globalThis.fetch = pageFetch(new Set([4]));
  res = await worker.fetch(new Request('https://x/api/gold-history'), env, ctx);
  ok('빠진 쪽이 있으면 5분만 둔다', /max-age=300/.test(res.headers.get('cache-control')) && (await res.json()).partial === true);
  globalThis.fetch = pageFetch(new Set([1]));
  res = await worker.fetch(new Request('https://x/api/gold-history'), env, ctx);
  ok('최근 쪽이 실패하면 502', res.status === 502);
  globalThis.fetch = orig;
}

console.log(`\n${'─'.repeat(52)}`);
console.log(`통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
