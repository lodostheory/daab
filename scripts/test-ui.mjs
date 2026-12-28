#!/usr/bin/env node
/*
 * test-ui.mjs — 탭 구성과 머리글(코스피·코스닥)을 실제 브라우저로 확인한다
 *
 * 다른 test-*.mjs 와 달리 Playwright(크로미움)가 있어야 돈다. Claude Code 클라우드
 * 환경에는 미리 깔려 있다. 없으면 건너뛴다고 말하고 끝낸다(실패로 치지 않는다).
 *
 *   node scripts/test-ui.mjs
 *
 * 네트워크는 쓰지 않는다. 워커 경로(/api/*)는 가로채서 실제 워커 코드가 실제 원문
 * 픽스처로 만든 응답을 돌려준다 — 화면이 워커가 실제로 내려 줄 모양을 읽는지 본다.
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseIndices, parseWorldIndices, parseRealtime, parseSiseSeries } from '../worker.js';
import { parseFx, mergeGoldHistory, parseNaverGold, parseNaverGoldDaily } from '../fxgold.js';
import { parseUsQuotes, parseUsSearch } from '../usstock.js';
import { shortSell, usSell } from '../dokkaebi/engine.js';
import { parseBrokerTrades, parseInvestorTrend, pickForeign } from '../foreign.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'dokkaebi');

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); }
catch { console.log('Playwright 가 없어 건너뜁니다 (npm i -D playwright 후 다시).'); process.exit(0); }

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.css': 'text/css' };
const server = createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const f = path.join(APP, u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname));
  try { const b = await readFile(f); res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'text/plain' }); res.end(b); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}/`;

const IDX_RAW = JSON.parse(await readFile(path.join(ROOT, 'scripts/fixtures/naver-index-KOSPI-KOSDAQ.json'), 'utf8'));
const WORLD = parseWorldIndices(JSON.parse(await readFile(path.join(ROOT, 'scripts/fixtures/naver-worldindex-IXIC-VNI.json'), 'utf8')));
const IDX = { asOf: '2026-12-03T06:21:40Z', indices: [...parseIndices(IDX_RAW), ...WORLD] };
const IDX_DOWN = (() => {
  const j = JSON.parse(JSON.stringify(IDX_RAW));
  j.datas[1].compareToPreviousPrice = { code: '5' };
  j.datas[1].marketStatus = 'CLOSE';
  return { indices: parseIndices(j) };
})();

let pass = 0, fail = 0;
const ok = (c, m, d = '') => { if (c) { pass++; console.log('  ✅ ' + m); } else { fail++; console.log('  ❌ ' + m + (d ? ' — ' + d : '')); } };

const browser = await chromium.launch();

/** 새 창 하나. idx: /api/index 가 줄 것(숫자면 그 상태 코드로 실패) */
async function open({ width = 1400, height = 1000, idx = IDX, time = null, mobile = false, fxgold = null, hist = 500, price = null, history = null, routes = null, login = false, doc = null } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  const hits = { idx: 0, hist: 0 };
  // 구글 로그인 SDK 는 받지 않는다 — 로그인 없이 뜨는 화면을 본다
  await page.route(/^https:\/\/[^/]*(gstatic\.com|googleapis\.com|firebaseapp\.com)\//, (r) => r.abort());
  hits.price = 0; hits.history = 0;
  // price: (codes) => {prices} 또는 null(500). history: (code) => series 또는 null(502)
  await page.route('**/api/price*', (r) => {
    hits.price++;
    const codes = new URL(r.request().url()).searchParams.get('codes').split(',');
    const v = price && price(codes);
    return v ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ source: 'naver-realtime', prices: v, errors: {} }) })
      : r.fulfill({ status: 500, body: 'x' });
  });
  await page.route('**/api/history*', (r) => {
    hits.history++;
    const code = new URL(r.request().url()).searchParams.get('code');
    const v = history && history(code);
    return v ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code, source: 'naver-daily', ...v }) })
      : r.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: '일별 시세 조회 실패' }) });
  });
  hits.hist = 0;
  await page.route('**/api/fxgold', (r) => (fxgold ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fxgold) }) : r.fulfill({ status: 500, body: 'x' })));
  await page.route('**/api/gold-history', (r) => { hits.hist++; return typeof hist === 'number' ? r.fulfill({ status: hist, body: 'x' }) : r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(hist) }); });
  await page.route('**/api/index', (r) => {
    hits.idx++;
    const v = typeof idx === 'function' ? idx(hits.idx) : idx;
    return typeof v === 'number' ? r.fulfill({ status: v, body: 'x' })
      : r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(v) });
  });
  /*
   * login: 구글 로그인 대신 가짜 계정(u1). 클라우드 문서는 sessionStorage 의 doc 이 대신한다
   * (새로고침해도 남는다). doc 을 주면 그 내용이 이미 저장된 계정이다.
   * sessionStorage 의 fail 에 'load'·'save' 를 적어 두면 그 일이 실패한다.
   */
  if (login || doc) {
    if (doc) await page.addInitScript((d) => { if (!sessionStorage.getItem('doc')) sessionStorage.setItem('doc', JSON.stringify({ state: d })); }, doc);
    await page.route('**/auth.js', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: `
    const U = { uid: 'u1', email: 't@example.com', displayName: '시험', photoURL: null }; let cb0 = null; const S = sessionStorage;
    const bad = (k) => { if ((S.getItem('fail') || '').includes(k)) throw new Error('offline ' + k); };
    export const cloud = { user: null, error: null, ready: true,
      async watch(cb) { cb0 = cb; if (!S.getItem('out')) this.user = U; cb(this.user); },
      async signIn() { S.removeItem('out'); this.user = U; cb0(U); },
      async signOut() { S.setItem('out', '1'); this.user = null; cb0(null); },
      async load() { bad('load'); return JSON.parse(S.getItem('doc') || 'null'); },
      async save(s) { bad('save'); S.setItem('doc', JSON.stringify({ state: s })); S.setItem('saves', String(Number(S.getItem('saves') || 0) + 1)); return true; } };` }));
  }
  if (routes) await routes(page);
  if (time) await page.clock.install({ time });
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForTimeout(300);
  return { page, ctx, errs, hits };
}
const clone = (o) => JSON.parse(JSON.stringify(o));
/** 계정에 저장된 것. 묶어서 올리므로(1.2초) 그만큼 시계를 돌린 뒤에 본다 */
const cloudDoc = async (page) => { await page.clock.runFor(1300); await page.waitForTimeout(60); return page.evaluate(() => { const d = JSON.parse(sessionStorage.getItem('doc') || 'null'); return d && d.state; }); };
const deviceKeys = (page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('dokkaebi')).join());
const labels = (page, sel) => page.$$eval(sel, (bs) => bs.map((b) => b.textContent.trim()));
const visibleSections = (page) => page.$$eval('section[id^="tab-"]', (ss) => ss.filter((s) => !s.classList.contains('hide')).map((s) => s.id));
const onTabs = (page) => page.$$eval('nav.tabs button.on', (bs) => bs.map((b) => b.dataset.tab));

/* ─────────────────────────────────────────────────────────────── */
console.log('\n[1] 윗줄 탭 — 관심종목 · 매매기록 · 거래량 · 환율, 오른쪽 끝에 새넌의 도깨비');
{
  const { page, ctx, errs } = await open();
  const top = await labels(page, '#mainTabs button');
  ok(top.join(' | ') === '한국 주식 | 미국 주식 | 🧾매매기록 | 📊거래량 정보 | 💱환율·금시세 | 👹새넌의 도깨비', top.join(' | '));
  const sub = await labels(page, '#demonTabs button');
  ok(sub.join(' | ') === '① 포트폴리오 | ② 켈리 비중 | ③ 리밸런싱 | ④ 백테스트 | 📖이론 설명', `아랫줄은 ①~④·이론 설명 (${sub.join(' | ')})`);

  const geo = await page.evaluate(() => {
    const r = (sel) => document.querySelector(sel).getBoundingClientRect();
    const nav = r('#mainTabs'), demon = r('[data-tab="demon"]'), fx = r('[data-tab="fx"]');
    return { navRight: Math.round(nav.right), demonRight: Math.round(demon.right), gap: Math.round(demon.left - fx.right) };
  });
  ok(Math.abs(geo.navRight - geo.demonRight) <= 2, `새넌의 도깨비가 오른쪽 끝 (${geo.demonRight}/${geo.navRight})`);
  ok(geo.gap > 100, `앞 탭들과 벌어져 있다 (${geo.gap}px)`);

  console.log('\n[2] 처음 열면 한국 주식');
  ok((await visibleSections(page)).join() === 'tab-short', `관심종목만 보인다 (${await visibleSections(page)})`);
  ok((await onTabs(page)).join() === 'short', '관심종목 탭이 켜져 있다');
  ok(await page.$eval('#demonTabs', (n) => n.hidden), '아랫줄은 접혀 있다');
  ok((await page.textContent('#tab-short h2')).trim() === '한국 주식과 매도 규칙', '제목도 한국 주식');
  const svgW = await page.$$eval('#tab-short svg', (ss) => Math.max(0, ...ss.map((s) => s.getBoundingClientRect().width)));
  ok(svgW === 0 || svgW > 300, `추세 차트가 0폭으로 박히지 않는다 (${Math.round(svgW)}px)`);

  console.log('\n[3] 새넌의 도깨비 — 누르면 아랫줄이 펼쳐지고 ① 이 열린다');
  await page.click('[data-tab="demon"]');
  ok(!(await page.$eval('#demonTabs', (n) => n.hidden)), '아랫줄이 펼쳐진다');
  ok((await visibleSections(page)).join() === 'tab-port', `처음에는 ① 포트폴리오 (${await visibleSections(page)})`);
  ok((await onTabs(page)).sort().join() === 'demon,port', `새넌의 도깨비와 ① 이 함께 켜진다 (${await onTabs(page)})`);
  await page.click('[data-tab="signal"]');
  ok((await visibleSections(page)).join() === 'tab-signal' && (await onTabs(page)).sort().join() === 'demon,signal', '③ 리밸런싱으로 옮겨 다닌다');
  await page.click('[data-tab="about"]');
  ok((await visibleSections(page)).join() === 'tab-about', '이론 설명도 아랫줄 안에 있다');
  await page.click('[data-tab="signal"]');

  console.log('\n[4] 다른 탭에 갔다 오면 보던 ①~④ 탭으로 돌아온다');
  await page.click('[data-tab="vol"]');
  ok(await page.$eval('#demonTabs', (n) => n.hidden), '거래량 정보를 열면 아랫줄이 접힌다');
  ok((await visibleSections(page)).join() === 'tab-vol', '거래량 정보만 보인다');
  await page.click('[data-tab="demon"]');
  ok((await visibleSections(page)).join() === 'tab-signal', '새넌의 도깨비를 다시 누르면 ③ 이 열린다');

  console.log('\n[5] 코드가 여는 탭(백테스트 실행 뒤 ④ 로 가기 등)도 아랫줄을 맞춘다');
  await page.click('[data-tab="shortlog"]');
  await page.evaluate(() => document.querySelector('nav.tabs button[data-tab="back"]').click());
  ok((await visibleSections(page)).join() === 'tab-back' && !(await page.$eval('#demonTabs', (n) => n.hidden)), '④ 가 열리고 아랫줄도 펼쳐진다');
  ok((await onTabs(page)).sort().join() === 'back,demon', '윗줄의 새넌의 도깨비도 켜진다');

  console.log('\n[6] 이름이 바뀌었다 — 화면 어디에도 "초단기" 가 남지 않는다');
  for (const t of ['short', 'shortlog', 'vol', 'fx', 'demon']) await page.click(`[data-tab="${t}"]`);
  await page.click('[data-tab="shortlog"]');
  ok((await page.textContent('#tab-shortlog h2')).trim() === '매매기록', '매매기록 제목');
  const text = await page.evaluate(() => {
    // 접힌 도움말까지 펼쳐 놓고 모든 섹션 글자를 모은다
    document.querySelectorAll('details').forEach((d) => { d.open = true; });
    document.querySelectorAll('section[id^="tab-"]').forEach((s) => s.classList.remove('hide'));
    return document.body.innerText;
  });
  ok(!/초단기/.test(text), '"초단기" 가 없다', (text.match(/.{0,30}초단기.{0,30}/) || [''])[0]);
  ok(/매매기록/.test(text) && /한국 주식 탭/.test(text) && !/관심종목 탭/.test(text), '도움말 속 탭 이름도 바뀌었다');

  console.log('\n[7] 문서 차례가 눈에 보이는 차례와 같다');
  const order = await page.$$eval('section[id^="tab-"]', (ss) => ss.map((s) => s.id.slice(4)));
  ok(order.join() === 'short,us,shortlog,vol,fx,port,kelly,signal,back,about', order.join());

  ok(errs.length === 0, '페이지 오류 없음', errs.join(' | '));
  await ctx.close();
}

/* ─────────────────────────────────────────────────────────────── */
console.log('\n[8] 머리글 — 코스피·코스닥이 제목과 로그인 사이에');
{
  const { page, ctx, errs } = await open({ time: Date.parse('2026-12-03T13:00:00+09:00') });
  await page.waitForSelector('#mktIdx:not([hidden])', { timeout: 3000 });
  const pills = await page.$$eval('#mktIdx .ix', (xs) => xs.map((x) => x.textContent.replace(/\s+/g, ' ').trim()));
  ok(pills.length === 4, `네 개 (${pills.join(' / ')})`);
  ok(pills[0] === '코스피5,493.76▲144.90 +2.71%', `코스피 (${pills[0]})`);
  ok(pills[1] === '코스닥753.97▲21.77 +2.97%', `코스닥 (${pills[1]})`);
  ok(pills[2] === '나스닥25,028.96▲282.98 +1.14%마감', `나스닥 (${pills[2]})`);
  ok(pills[3] === 'VN-Index1,605.590.00 0.00%개장 전', `VN-Index (${pills[3]})`);
  const wt = await page.$$eval('#mktIdx .ix', (xs) => xs.slice(2).map((x) => x.title));
  ok(wt[0] === '나스닥 · 한국 2026-12-24 07:15 기준 · 장 마감' && wt[1] === 'VN-Index · 한국 2026-12-24 10:48 기준 · 15분 지연 시세 · 개장 전', `짚으면 한국 시각·지연 (${wt.join(' / ')})`);
  const up = await page.$eval('#mktIdx .ix .c', (e) => e.className);
  ok(/\bup\b/.test(up), '오르면 up(빨강 계열)');
  const tip = await page.getAttribute('#mktIdx .ix', 'title');
  ok(/2026-12-03 15:21 기준/.test(tip), `짚으면 기준 시각 (${tip})`);
  const pos = await page.evaluate(() => {
    const r = (s) => document.querySelector(s).getBoundingClientRect();
    const t = r('.brand h1'), i = r('#mktIdx'), a = r('.auth');
    return { titleRight: t.right, idxLeft: i.left, idxRight: i.right, authLeft: a.left, sameRow: Math.abs((i.top + i.bottom) / 2 - (a.top + a.bottom) / 2) < 30 };
  });
  ok(pos.titleRight < pos.idxLeft && pos.idxRight < pos.authLeft, `제목 < 지수 < 로그인 (${Math.round(pos.titleRight)} < ${Math.round(pos.idxLeft)}…${Math.round(pos.idxRight)} < ${Math.round(pos.authLeft)})`);
  ok(pos.sameRow, '넓은 화면에서는 한 줄');
  await page.screenshot({ path: path.join(process.env.UI_SHOT_DIR || '/tmp', 'ui-header.png'), clip: { x: 0, y: 0, width: 1400, height: 260 } });
  ok(errs.length === 0, '페이지 오류 없음', errs.join(' | '));
  await ctx.close();
}

console.log('\n[9] 내린 날·마감 · 못 받으면 숨는다');
{
  const { page, ctx } = await open({ idx: IDX_DOWN });
  await page.waitForSelector('#mktIdx:not([hidden])');
  const kq = await page.$eval('#mktIdx .ix:nth-child(2)', (x) => ({ t: x.textContent.replace(/\s+/g, ' ').trim(), c: x.querySelector('.c').className }));
  ok(kq.t === '코스닥753.97▼21.77 -2.97%마감' && /\bdown\b/.test(kq.c), `내리면 ▼·파랑 계열, 장이 닫혔으면 '마감' (${kq.t})`);
  await ctx.close();

  const bad = await open({ idx: 502 });
  ok(await bad.page.$eval('#mktIdx', (n) => n.hidden), '서버가 실패하면 칸을 숨긴다(어제 값을 남기지 않는다)');
  ok(bad.errs.length === 0, '실패해도 페이지 오류 없음', bad.errs.join(' | '));
  await bad.ctx.close();
}

console.log('\n[10] 장중에는 1분마다, 장 밖에서는 10분마다');
{
  const day = await open({ time: Date.parse('2026-12-03T10:00:00+09:00') });
  ok(day.hits.idx === 1, '열 때 한 번');
  await day.page.clock.runFor(61_000); await day.page.waitForTimeout(50);
  ok(day.hits.idx === 2, `장중 1분 뒤 다시 (${day.hits.idx})`);
  await day.ctx.close();

  const night = await open({ time: Date.parse('2026-12-03T21:00:00+09:00') });
  await night.page.clock.runFor(61_000); await night.page.waitForTimeout(50);
  ok(night.hits.idx === 1, `장 밖에서는 1분 뒤에 부르지 않는다 (${night.hits.idx})`);
  await night.page.clock.runFor(10 * 60_000); await night.page.waitForTimeout(50);
  ok(night.hits.idx === 2, `10분 뒤에는 부른다 (${night.hits.idx})`);
  await night.ctx.close();

  // 나스닥이 열려 있는 한국 밤
  const us = await open({ time: Date.parse('2026-12-04T00:30:00+09:00'), idx: { indices: IDX.indices.map((x) => (x.code === '.IXIC' ? { ...x, marketStatus: 'OPEN' } : x)) } });
  await us.page.clock.runFor(61_000); await us.page.waitForTimeout(50);
  ok(us.hits.idx === 2, `미국 장중이면 밤에도 1분마다 (${us.hits.idx})`);
  await us.ctx.close();
}

/* ─────────────────────────────────────────────────────────────── */
console.log('\n[12] 환율·금시세 — 호주 달러·베트남 동, 국제 금 1년 종가 그래프');
{
  const fix = async (f) => JSON.parse(await readFile(path.join(ROOT, 'scripts/fixtures', f), 'utf8'));
  // 9월 원문(달러·엔·유로·위안)에 12월 원문(달러·호주 달러·베트남 동)을 덧대 여섯 쌍을 만든다
  const NOW = Date.parse('2026-12-03T16:00:00+09:00');
  const fxRows = parseFx([...(await fix('einfomax-requestsubject.json')), ...(await fix('einfomax-requestsubject-vnd-aud.json'))], NOW);
  const gold = { source: 'naver', ...parseNaverGold(await fix('naver-gold-GCcv1.json'), NOW), daily: parseNaverGoldDaily(await fix('naver-gold-GCcv1-prices.json')) };
  const HIST = { source: 'naver', rows: mergeGoldHistory(await fix('naver-gold-GCcv1-prices-5pages.json')), partial: false };
  const { page, ctx, errs, hits } = await open({ fxgold: { fx: { rows: fxRows }, gold }, hist: HIST, time: NOW });
  await page.click('[data-tab="fx"]');
  await page.waitForFunction(() => document.querySelectorAll('#fxTable tbody tr').length === 6, null, { timeout: 5000 });
  const fx = await page.$$eval('#fxTable tbody tr', (trs) => trs.map((tr) => [...tr.children].map((td) => td.textContent.replace(/\s+/g, ' ').trim())));
  ok(fx.map((r) => r[0].split(' ')[0].slice(0, 7)).join() === 'USD/KRW,JPY/KRW,EUR/KRW,CNY/KRW,AUD/KRW,VND/KRW', `여섯 쌍 (${fx.map((r) => r[0].slice(0, 7)).join()})`);
  ok(/호주 달러 · 1호주달러/.test(fx[4][0]) && fx[4][1] === '875.82', `호주 달러 875.82 (${fx[4][0]} | ${fx[4][1]})`);
  ok(/베트남 동 · 100동/.test(fx[5][0]) && fx[5][1] === '5.02', `베트남 동 100동당 5.02 (${fx[5][0]} | ${fx[5][1]})`);
  ok(fx[5][2].startsWith('▼ 0.06'), `베트남 동 전일 대비 ▼ 0.06 (${fx[5][2]})`);

  await page.waitForSelector('#goldHistChart svg', { timeout: 5000 });
  const chart = await page.$eval('#goldHistChart svg', (sv) => ({ w: Math.round(sv.getBoundingClientRect().width), paths: sv.querySelectorAll('path,polyline').length }));
  ok(chart.w > 800 && chart.paths > 0, `그래프가 제 폭으로 그려진다 (${chart.w}px · 선 ${chart.paths})`);
  const sum = (await page.textContent('#goldHistSum')).replace(/\s+/g, ' ');
  ok(/2025-12-02 ~ 2026-12-02 · 252거래일/.test(sum), `기간·거래일 (${sum.slice(0, 40)})`);
  ok(/최고 [\d,.]+ \(\d{4}-\d{2}-\d{2}\)/.test(sum) && /최저 [\d,.]+ \(\d{4}-\d{2}-\d{2}\)/.test(sum), '최고·최저와 그날');
  const first = HIST.rows[0].close, last = HIST.rows[HIST.rows.length - 1].close;
  const want = `${last < first ? '▼' : '▲'} ${Math.abs(last - first).toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  ok(sum.includes(want), `기간 등락이 첫날·마지막 종가의 차 (${want})`);
  ok(hits.hist === 1, '1년 종가는 한 번 받는다');
  await page.clock.runFor(3 * 60_000); await page.waitForTimeout(50);
  ok(hits.hist === 1, `1분마다 다시 받지 않는다 (${hits.hist})`);
  await page.click('[data-tab="vol"]'); await page.click('[data-tab="fx"]');
  ok(hits.hist === 1, '탭을 다시 열어도 한 시간 안에는 다시 받지 않는다');
  await page.screenshot({ path: path.join(process.env.UI_SHOT_DIR || '/tmp', 'ui-fx.png'), fullPage: true });
  ok(errs.length === 0, '페이지 오류 없음', errs.join(' | '));
  await ctx.close();

  const bad = await open({ fxgold: { fx: { rows: fxRows }, gold }, hist: 502, time: NOW });
  await bad.page.click('[data-tab="fx"]');
  await bad.page.waitForFunction(() => /받지 못했습니다/.test(document.querySelector('#goldHistSum').textContent), null, { timeout: 5000 });
  ok(/1년 종가를 받지 못했습니다 \(서버 응답 502\)/.test(await bad.page.textContent('#goldHistSum')), '못 받으면 그렇다고 적는다');
  ok(!(await bad.page.$('#goldHistChart svg')), '그림은 그리지 않는다');
  await bad.ctx.close();
}

/* ─────────────────────────────────────────────────────────────── */
console.log('\n[13] 관심종목 — ETF 담기');
{
  const fix = async (f) => readFile(path.join(ROOT, 'scripts/fixtures', f), 'utf8');
  const RT = parseRealtime(JSON.parse(await fix('naver-realtime-etf-069500-0167A0.json')));
  const HIST = { '069500': parseSiseSeries(await fix('naver-sisejson-069500.txt')), '0167A0': parseSiseSeries(await fix('naver-sisejson-0167A0.txt')) };
  const lastOf = (c) => HIST[c].close[HIST[c].close.length - 1];
  const won = (v) => Math.round(v).toLocaleString('ko-KR');
  const rowOf = (page, code) => page.$eval(`#shortTable tr[data-c="${code}"]`, (tr) => ({
    name: tr.querySelector('td').textContent.replace(/\s+/g, ' ').trim(),
    px: tr.querySelector('.v-px').textContent.trim(),
    base: tr.querySelector('.sb-in').value,
  })).catch(() => null);
  const saved = async (page, code) => {
    const st = await cloudDoc(page); if (!st) return null;
    const h = (st.short && st.short.holdings || []).find((x) => x.code === code);
    return h ? { base: h.base, price: st.live && st.live.prices ? st.live.prices[code] : undefined } : null;
  };

  // ① 장중 — 네이버 현재가가 오는 경우
  {
    const { page, ctx, errs, hits } = await open({ time: Date.parse('2026-12-03T10:00:00+09:00'), login: true,
      price: (codes) => Object.fromEntries(codes.filter((c) => RT[c]).map((c) => [c, RT[c]])),
      history: (c) => HIST[c] || null });
    const opts = await page.$$eval('#shortList option', (os) => os.map((o) => o.value));
    ok(opts.length > 1400 && opts.includes('KODEX 200 (069500)') && opts.includes('SOL AI반도체TOP2플러스 (0167A0)'), `관심종목 목록에 ETF 가 있다 (${opts.length}개)`);
    // 주문 지시서의 반영 버튼 — 이름은 '✅ 매매기록 반영', 옆 버튼들처럼 흰 바탕(파랑 음영 없음)
    const ap = await page.$eval('#shortApply', (b) => ({ t: b.textContent.trim(), primary: b.classList.contains('primary'),
      bg: getComputedStyle(b).backgroundColor, same: getComputedStyle(b).backgroundColor === getComputedStyle(document.getElementById('shortCopy')).backgroundColor }));
    ok(ap.t === '✅ 전체 매매기록 반영' && !ap.primary && ap.bg === 'rgb(255, 255, 255)' && ap.same, `반영 버튼 이름·색 (${ap.t} · ${ap.bg})`);
    const portOpts = await page.$$eval('#stockList option', (os) => os.map((o) => o.value));
    ok(!portOpts.includes('TIGER 미국S&P500 (360750)') && !portOpts.includes('SOL AI반도체TOP2플러스 (0167A0)'), `① 포트폴리오 목록에는 ETF 를 넣지 않는다 (${portOpts.length}개)`);
    ok(/ETF/.test(await page.getAttribute('#shortPick', 'placeholder')), '입력칸 안내에 ETF');

    await page.fill('#shortPick', 'SOL AI반도체'); await page.click('#shortAdd'); await page.waitForTimeout(500);
    let r = await rowOf(page, '0167A0');
    ok(r && /SOL AI반도체TOP2플러스 0167A0/.test(r.name), `이름 일부로 ETF 를 찾아 담는다 (${r && r.name})`);
    ok(r && r.px === won(RT['0167A0'].price), `현재가는 네이버 실시간 (${r && r.px} / ${won(RT['0167A0'].price)})`);
    ok(r && r.base === won(RT['0167A0'].price), `비어 있던 기준단가도 실제 현재가로 (${r && r.base})`);

    await page.fill('#shortPick', 'kodex 200 (069500)'); await page.click('#shortAdd'); await page.waitForTimeout(400);
    ok(!!(await rowOf(page, '069500')), '목록에서 고른 "이름 (코드)" 그대로도 담긴다');
    await page.fill('#shortPick', '0043b0'); await page.click('#shortAdd'); await page.waitForTimeout(400);
    r = await rowOf(page, '0043B0');
    ok(r && /TIGER 머니마켓액티브 0043B0/.test(r.name), `소문자 코드도 받아 대문자로 (${r && r.name})`);
    ok(r && r.px === '-' && (r.base === '0' || r.base === ''), `시세를 모르면 비워 둔다 — 가상 값을 넣지 않는다 (${r && r.px} · ${r && r.base})`);
    const sv = await saved(page, '0043B0');
    ok(sv && !(sv.base > 0) && !(sv.price > 0), `저장분에도 가상 값이 없다 (${JSON.stringify(sv)})`);

    // 추세 차트 — 워커의 일별 시세로 그린다
    await page.selectOption('#strendPick', '0167A0').catch(() => {});
    await page.waitForTimeout(400);
    const svg = await page.$eval('#strendChart', (h) => ({ svg: !!h.querySelector('svg'), txt: h.textContent }));
    ok(svg.svg, `ETF 추세 차트를 실제 일별 시세로 그린다 (${svg.svg ? 'svg' : svg.txt.slice(0, 30)})`);
    ok(hits.history >= 1, `시세 파일이 없는 종목은 /api/history 로 (${hits.history}회)`);
    await page.selectOption('#strendPick', '0043B0').catch(() => {});
    await page.waitForTimeout(300);
    ok(/그릴 시세가 없습니다/.test(await page.textContent('#strendChart')), '일별 시세도 없으면 그리지 않는다(가상 그림 없음)');
    ok(errs.length === 0, '페이지 오류 없음', errs.join(' | '));
    await ctx.close();
  }

  // ② 현재가도 일별 시세도 못 받을 때 — 비워 두고, 나중에 일별 시세가 오면 그 값으로
  {
    const { page, ctx } = await open({ time: Date.parse('2026-12-03T20:00:00+09:00'), price: null, history: null });
    await page.fill('#shortPick', '0167A0'); await page.click('#shortAdd'); await page.waitForTimeout(500);
    const r = await rowOf(page, '0167A0');
    ok(r && r.px === '-' && (r.base === '0' || r.base === ''), `아무것도 못 받으면 현재가·기준단가 모두 비운다 (${r && r.px} · ${r && r.base})`);
    await ctx.close();
  }
  {
    const { page, ctx } = await open({ time: Date.parse('2026-12-03T20:00:00+09:00'), price: null, history: (c) => HIST[c] || null });
    await page.fill('#shortPick', '0167A0'); await page.click('#shortAdd'); await page.waitForTimeout(600);
    const r = await rowOf(page, '0167A0');
    ok(r && r.px === won(lastOf('0167A0')) && r.base === won(lastOf('0167A0')), `장 밖·실시간 실패면 워커의 일별 종가로 (${r && r.px} · 기준 ${r && r.base} / ${won(lastOf('0167A0'))})`);
    await ctx.close();
  }

  // ③ 같은 종목이 ① 에도 있을 때 — ① 의 데모(가상) 값이 관심종목으로 새지 않는다
  {
    const { page, ctx } = await open({ time: Date.parse('2026-12-03T20:00:00+09:00'), price: null, history: null });
    await page.click('[data-tab="demon"]');
    await page.fill('#stockPick', '360750'); await page.click('#addStock'); await page.waitForTimeout(300);
    ok(await page.$eval('#tab-port', (s) => /데모/.test(s.textContent)), '① 에서는 시세 파일이 없으니 데모로 연습(예전 그대로)');
    await page.click('[data-tab="signal"]'); await page.waitForTimeout(400);    // ③ 이 저장된 종가로 현재가를 채운다
    await page.click('[data-tab="short"]');
    await page.fill('#shortPick', '360750'); await page.click('#shortAdd'); await page.waitForTimeout(500);
    const r = await rowOf(page, '360750');
    ok(r && r.px === '-' && (r.base === '0' || r.base === ''), `③ 의 데모 현재가가 관심종목으로 새지 않는다 (${r && r.px} · ${r && r.base})`);
    await ctx.close();
  }

  // ④ 시세 파일은 있는데 오래 멈춘 종목 — 묵은 종가를 쓰지 않는다. 069500 이 그렇게 석 달
  //    멈춰 있었다(지금은 수집기가 지운다). 005930 파일을 2026-09-04 에서 끊어 재현한다.
  {
    const cut = async (page) => page.route('**/data/prices/005930.json', async (r) => {
      const j = await (await r.fetch()).json();
      const n = j.dates.filter((d) => d <= '2026-09-04').length;
      for (const k of ['dates', 'close', 'volume']) if (Array.isArray(j[k])) j[k] = j[k].slice(0, n);
      delete j.investor;
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(j) });
    });
    const { page, ctx, hits } = await open({ time: Date.parse('2026-12-03T20:00:00+09:00'), price: null,
      history: (c) => (c === '005930' ? HIST['069500'] : null), routes: cut });
    await page.fill('#shortPick', '005930'); await page.click('#shortAdd'); await page.waitForTimeout(600);
    const r = await rowOf(page, '005930');
    ok(r && r.px === won(lastOf('069500')), `멈춘 파일 대신 워커의 최신 종가 (${r && r.px} / ${won(lastOf('069500'))})`);
    ok(hits.history >= 1, '멈춘 파일이면 /api/history 로 간다');
    await ctx.close();
  }
}

/* ─────────────────────────────────────────────────────────────── */
console.log('\n[14] 미국 주식 — 정규장·시간외, 원화 환산, 검색으로 담기');
{
  const fix = async (f) => JSON.parse(await readFile(path.join(ROOT, 'scripts/fixtures', f), 'utf8'));
  const RAW = await fix('naver-worldstock-NVDA.O.json');                 // 2026-12-18 16:17 KST, 데이마켓
  const fxRows = parseFx([...(await fix('einfomax-requestsubject.json')), ...(await fix('einfomax-requestsubject-vnd-aud.json'))], Date.parse('2026-12-03T16:00:00+09:00'));
  const USD = fxRows.find((r) => r.pair === 'USD/KRW').base;
  const KO = { ...parseUsQuotes(RAW)['NVDA.O'], code: 'KO', symbol: 'KO', name: '코카콜라', exchangeName: '뉴욕 거래소', price: 70.12, over: null };
  const SEARCH = {
    coca: parseUsSearch({ items: [
      { code: 'KO', name: '코카콜라', typeCode: 'NYSE', reutersCode: 'KO', nationCode: 'USA', category: 'stock' },
      { code: 'COKE', name: '코카콜라 콘솔리데이티드', typeCode: 'NASDAQ', reutersCode: 'COKE.O', nationCode: 'USA', category: 'stock' },
      { code: '2579', name: '코카콜라 보틀러스 재팬', typeCode: 'TOKYO', reutersCode: '2579.T', nationCode: 'JPN', category: 'stock' }] }),
    nvidia: parseUsSearch(await fix('naver-ac-NVDA.json')),
  };
  SEARCH['코카콜라 콘솔리데이티드'] = SEARCH.coca;
  const usRoutes = (opt = {}) => async (page) => {
    page.usHits = 0; page.usAsked = [];
    await page.route(/\/api\/us\?/, (r) => {
      page.usHits++;
      const codes = new URL(r.request().url()).searchParams.get('codes').split(',');
      page.usAsked.push(codes.join());
      if (opt.fail) return r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"x"}' });
      const all = { 'NVDA.O': parseUsQuotes(opt.raw || RAW)['NVDA.O'], KO };
      const quotes = Object.fromEntries(codes.filter((c) => all[c]).map((c) => [c, all[c]]));
      return r.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ asOf: '2026-12-18T07:17:17.000Z', quotes, missing: codes.filter((c) => !all[c]) }) });
    });
    await page.route(/\/api\/us-search\?/, (r) => {
      const q = new URL(r.request().url()).searchParams.get('q');
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ q, items: SEARCH[q] || [] }) });
    });
  };
  const rows = (page) => page.$$eval('#usTable tbody tr', (trs) => trs.map((tr) => [...tr.children].map((td) => td.textContent.replace(/\s+/g, ' ').trim())));
  const NOW = Date.parse('2026-12-18T16:20:00+09:00');

  {
    const { page, ctx, errs } = await open({ time: NOW, login: true, fxgold: { fx: { rows: fxRows }, gold: {} }, routes: usRoutes() });
    await page.click('[data-tab="us"]');
    ok((await visibleSections(page)).join() === 'tab-us', '미국 주식 탭이 열린다');
    await page.waitForFunction(() => /137\.77/.test(document.querySelector('#usTable tbody').textContent), null, { timeout: 5000 });
    let r = await rows(page);
    ok(r.length === 1 && /^엔비디아/.test(r[0][0]) && /NVDA · 나스닥/.test(r[0][0]), `처음에는 엔비디아 (${r[0][0]})`);
    ok(/^137\.77/.test(r[0][1]) && /▲ 14\.49 \+11\.75%/.test(r[0][1]) && /종가 · 뉴욕 12-17 16:00 · 한국 12-18 06:00/.test(r[0][1]), `정규장 종가·등락·시각 (${r[0][1]})`);
    ok(/^데이마켓\s*134\.05\s*지금/.test(r[0][2]) && /▼ 3\.72 -2\.70%/.test(r[0][2]) && /거래 중 · 뉴욕 12-18 02:17 · 한국 12-18 16:17/.test(r[0][2]), `시간외 — 데이마켓 거래 중, 지금 값 (${r[0][2]})`);
    ok(!/지금/.test(r[0][1]), '정규장이 닫혀 있으니 정규장에는 지금 표시가 없다');
    const krw = Math.round(134.05 * USD).toLocaleString('ko-KR');
    ok(r[0][3].startsWith(krw + '원'), `원화 환산은 지금 값(시간외) × 달러 환율 (${r[0][3]} / ${krw}원)`);

    // 이름으로 찾기 — 딱 맞는 것이 없고 여럿이면 고른다(일본 종목은 빠진다)
    await page.fill('#usPick', 'coca'); await page.press('#usPick', 'Enter');
    await page.waitForSelector('#usHits button');
    const choices = await page.$$eval('#usHits button', (bs) => bs.map((b) => b.dataset.c));
    ok(choices.join() === 'KO,COKE.O', `여럿이면 고르게 한다 — 미국 종목만 (${choices.join()})`);
    await page.click('#usHits button[data-c="KO"]');
    await page.waitForFunction(() => /70\.12/.test(document.querySelector('#usTable tbody').textContent), null, { timeout: 5000 });
    r = await rows(page);
    ok(r.length === 2 && /^코카콜라/.test(r[1][0]) && r[1][2] === '-', `코카콜라를 담는다 · 시간외 값이 없으면 - (${r[1][0]} | ${r[1][2]})`);
    ok(page.usAsked.includes('NVDA.O,KO'), `두 종목을 한 번에 청한다 (${page.usAsked[page.usAsked.length - 1]})`);
    ok(await page.$eval('#usHits', (n) => n.textContent.trim() === '') && await page.inputValue('#usPick') === '', '고르고 나면 입력칸·선택지를 비운다');

    // 하나뿐이면 바로 — 이미 있으면 두 번 담지 않는다
    await page.fill('#usPick', 'nvidia'); await page.click('#usAdd'); await page.waitForTimeout(300);
    ok((await rows(page)).length === 2, '이미 담긴 종목은 두 번 담지 않는다');
    // 여럿이 나와도 이름이 딱 맞으면 그것을 바로 담는다
    await page.fill('#usPick', '코카콜라 콘솔리데이티드'); await page.press('#usPick', 'Enter'); await page.waitForTimeout(400);
    r = await rows(page);
    ok(r.length === 3 && /^코카콜라 콘솔리데이티드/.test(r[2][0]) && /원천에 없는 코드/.test(r[2][1]), `이름이 딱 맞으면 바로 · 시세가 없으면 그렇다고 (${r[2] && r[2].slice(0, 2).join(' | ')})`);

    // 30초마다 다시 받는다 (탭이 보이는 동안)
    const h0 = page.usHits;
    await page.clock.runFor(31 * 1000); await page.waitForTimeout(200);
    ok(page.usHits > h0, `탭이 보이면 30초마다 다시 받는다 (${h0} → ${page.usHits})`);
    await page.click('[data-tab="fx"]');
    const h1 = page.usHits;
    await page.clock.runFor(65 * 1000); await page.waitForTimeout(200);
    ok(page.usHits === h1, '다른 탭에 있으면 받지 않는다');
    await page.click('[data-tab="us"]');

    // 빼기 — 새로고침해도 그대로 (계정에 저장)
    await page.click('#usTable .us-del[data-c="NVDA.O"]');
    const names = () => page.$$eval('#usTable tbody tr td:first-child > b', (bs) => bs.map((b) => b.textContent).join());
    ok(await names() === '코카콜라,코카콜라 콘솔리데이티드', `✕ 로 뺀다 (${await names()})`);
    await cloudDoc(page);
    await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(300);
    await page.click('[data-tab="us"]');
    await page.waitForFunction(() => /70\.12/.test(document.querySelector('#usTable tbody').textContent), null, { timeout: 5000 });
    ok(await names() === '코카콜라,코카콜라 콘솔리데이티드', `새로고침해도 목록이 남는다 (${await names()})`);
    ok(errs.length === 0, '페이지 오류 없음', errs.join(' | '));
    await ctx.close();
  }

  // 정규장이 열려 있으면 정규장이 지금 값
  {
    const raw = clone(RAW); raw.datas[0].marketStatus = 'OPEN'; raw.datas[0].overMarketPriceInfo.overMarketStatus = 'CLOSE';
    const { page, ctx } = await open({ time: NOW, fxgold: { fx: { rows: fxRows }, gold: {} }, routes: usRoutes({ raw }) });
    await page.click('[data-tab="us"]');
    await page.waitForFunction(() => /137\.77/.test(document.querySelector('#usTable tbody').textContent), null, { timeout: 5000 });
    const r = await rows(page);
    ok(/지금/.test(r[0][1]) && /장중/.test(r[0][1]) && !/지금/.test(r[0][2]) && /마감/.test(r[0][2]), `장중이면 정규장에 지금 표시 (${r[0][1]} | ${r[0][2]})`);
    ok(r[0][3].startsWith(Math.round(137.77 * USD).toLocaleString('ko-KR') + '원'), `원화 환산도 정규장 값으로 (${r[0][3]})`);
    await ctx.close();
  }

  // 워커가 실패하면 까닭을 말한다 — 지어낸 값은 없다
  {
    const { page, ctx, errs } = await open({ time: NOW, routes: usRoutes({ fail: true }) });
    await page.click('[data-tab="us"]');
    await page.waitForFunction(() => /받지 못했습니다/.test(document.querySelector('#usTable tbody').textContent), null, { timeout: 5000 });
    const r = await rows(page);
    ok(/시세를 받지 못했습니다 \(서버 응답 502\)/.test(r[0][0]) && /^엔비디아/.test(r[1][0]) && r[1][1] === '-', `실패를 알린다 (${r[0][0].slice(0, 30)} | ${r[1].join(' | ')})`);
    ok(errs.length === 0, '실패해도 페이지 오류 없음', errs.join(' | '));
    await ctx.close();
  }

  // 폰 폭에서도 페이지가 가로로 밀리지 않는다
  {
    const { page, ctx } = await open({ width: 390, height: 844, mobile: true, time: NOW, fxgold: { fx: { rows: fxRows }, gold: {} }, routes: usRoutes() });
    await page.click('[data-tab="us"]');
    await page.waitForFunction(() => /137\.77/.test(document.querySelector('#usTable tbody').textContent), null, { timeout: 5000 });
    const doc = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    ok(doc[0] <= doc[1], `폰에서 페이지가 가로로 밀리지 않는다 (${doc.join('/')})`);
    await page.screenshot({ path: path.join(process.env.UI_SHOT_DIR || '/tmp', 'ui-us-phone.png'), fullPage: false });
    await ctx.close();
  }
  {
    const { page, ctx } = await open({ time: NOW, fxgold: { fx: { rows: fxRows }, gold: {} }, routes: usRoutes() });
    await page.click('[data-tab="us"]');
    await page.waitForFunction(() => /137\.77/.test(document.querySelector('#usTable tbody').textContent), null, { timeout: 5000 });
    await page.screenshot({ path: path.join(process.env.UI_SHOT_DIR || '/tmp', 'ui-us.png'), fullPage: false });
    await ctx.close();
  }
}

console.log('\n[15] 관심종목 — 종목별 매매기록 반영, 수량·단가 고쳐 넣기');
{
  // 삼성전자 기준 80,000 → 100,000 (+25% 익절) · SK하이닉스 기준 250,000 → 200,000 (−20% 손절)
  const SEED = { holdings: [],
    short: { holdings: [{ code: '005930', shares: 10, base: 80000 }, { code: '000660', shares: 5, base: 250000 }], rule: { takePct: 20, stopPct: 10 } },
    shortLog: [] };
  const PX = { '005930': { price: 100000, change: 0, ratio: 0 }, '000660': { price: 200000, change: 0, ratio: 0 } };
  const { page, ctx, errs } = await open({ time: Date.parse('2026-12-22T10:00:00+09:00'), doc: SEED,
    price: (codes) => Object.fromEntries(codes.filter((c) => PX[c]).map((c) => [c, PX[c]])) });
  const orow = (c) => page.$eval(`#shortOrderTable tr[data-c="${c}"]`, (tr) => ({
    qty: tr.querySelector('.so-qty').value, px: tr.querySelector('.so-px').value,
    hold: tr.children[2].textContent.replace(/\s+/g, ' ').trim(), now: tr.querySelector('.so-now').textContent,
    amt: tr.querySelector('.so-amt').textContent, ret: tr.querySelector('.so-ret').textContent,
    dis: tr.querySelector('.so-apply').disabled, err: tr.querySelector('.so-err').textContent,
    btn: tr.querySelector('.so-apply').textContent.trim() })).catch(() => null);
  const saved = () => cloudDoc(page);
  const typeIn = async (sel, v) => { await page.fill(sel, ''); await page.type(sel, v); };
  await page.waitForSelector('#shortOrderTable tr[data-c="000660"]', { timeout: 8000 });

  // 보유 현황 — 현재가 옆에 전일 대비, 그 오른쪽에 수익률. 머리글과 칸이 같은 자리인가
  const cols = await page.evaluate(() => {
    const th = [...document.querySelectorAll('#shortTable thead th')].map((x) => x.textContent);
    const tr = document.querySelector('#shortTable tbody tr[data-c="005930"]');
    const at = (c) => [...tr.children].indexOf(tr.querySelector(c));
    return { th: th.slice(3, 8), ret: th[at('.v-ret')], val: th[at('.v-val')], day: th[at('.v-day')], retText: tr.querySelector('.v-ret').textContent };
  });
  ok(cols.th.join() === '현재가(원),전일 대비,수익률,당일 외국인(주),평가금액' && cols.ret === '수익률' && cols.val === '평가금액' && cols.day === '전일 대비' && cols.retText === '+25.00%',
    `보유 현황 칸 순서 (${cols.th.join(' · ')})`);
  await (await page.$('#shortBody')).screenshot({ path: path.join(process.env.UI_SHOT_DIR || '/tmp', 'ui-short-hold.png') });

  let a = await orow('005930'), b = await orow('000660');
  ok(a && b && a.qty === '10' && a.px === '100,000' && b.qty === '5' && b.px === '200,000', `처음에는 보유 전량 · 현재가 (${a && a.qty}/${a && a.px} · ${b && b.qty}/${b && b.px})`);
  ok(a.btn === '✅ 매매기록 반영' && /보유 10주/.test(a.hold) && a.amt === '1,000,000' && a.ret === '+25.00%', `줄마다 반영 버튼 (${a.btn} · ${a.hold} · ${a.amt} · ${a.ret})`);

  // 4주만, 101,000원에 팔았다
  await typeIn('#shortOrderTable .so-qty[data-c="005930"]', '4');
  await typeIn('#shortOrderTable .so-px[data-c="005930"]', '101000');
  a = await orow('005930');
  ok(a.qty === '4' && a.px === '101,000' && a.amt === '404,000' && a.ret === '+26.25%', `고친 값으로 금액·수익률을 다시 센다 (${a.amt} · ${a.ret})`);
  ok(a.now === '현재가 100,000', `고친 단가 밑에 지금 현재가 (${a.now})`);
  const sum = await page.$eval('#shortSummary', (n) => n.textContent.replace(/\s+/g, ' '));
  ok(/매도 금액\s*140만원/.test(sum) && /1종목 일부 · 1종목 전량/.test(sum), `요약도 고친 값으로 — 404,000 + 1,000,000 (${sum.slice(0, 120)})`);
  await (await page.$('#shortOrderCard')).screenshot({ path: path.join(process.env.UI_SHOT_DIR || '/tmp', 'ui-short-order.png') });

  // 보유보다 많이는 못 판다
  await typeIn('#shortOrderTable .so-qty[data-c="005930"]', '11');
  a = await orow('005930');
  ok(a.dis && /보유 10주보다 많이/.test(a.err), `보유보다 많으면 버튼이 잠긴다 (${a.err})`);
  await typeIn('#shortOrderTable .so-qty[data-c="005930"]', '4');
  ok(!(await orow('005930')).dis, '바로잡으면 다시 풀린다');

  // 1분 뒤 시세가 다시 들어와도(표를 다시 그려도) 고친 값은 남는다
  await page.locator('#shortTake').focus();
  PX['005930'].price = 100500;
  await page.clock.runFor(61 * 1000); await page.waitForTimeout(400);
  a = await orow('005930');
  ok(a.qty === '4' && a.px === '101,000' && a.now === '현재가 100,500', `시세가 바뀌어도 고친 값은 그대로 (${a.qty}/${a.px} · ${a.now})`);

  // 삼성전자 줄만 기록 — 4주 · 101,000원. 6주는 남는다
  await page.click('#shortOrderTable .so-apply[data-c="005930"]');
  await page.waitForTimeout(300);
  let st = await saved();
  const want = shortSell({ base: 80000, price: 101000, qty: 4 });
  const L = st.shortLog;
  ok(L.length === 1 && L[0].code === '005930' && L[0].qty === 4 && L[0].price === 101000 && L[0].signal === 'take' && Math.abs(L[0].net - want.net) < 1e-6,
    `그 줄만 고친 값으로 기록 (${L.length}건 · ${L[0] && L[0].qty}주 @${L[0] && L[0].price} · 순손익 ${L[0] && Math.round(L[0].net)})`);
  const h = st.short.holdings.find((x) => x.code === '005930');
  ok(h && h.shares === 6 && h.base === 80000 && st.short.holdings.length === 2, `일부만 팔면 남은 6주로 · 기준단가 그대로 (${h && h.shares}주 · ${h && h.base})`);
  // 기록한 줄은 일부 매도라도 지시서에서 사라진다 (남은 6주가 여전히 익절선 위여도)
  const sheet = () => page.$$eval('#shortOrderTable tbody tr[data-c]', (t) => t.map((x) => x.dataset.c).join());
  const status = async () => (await page.textContent('#shortStatus')).replace(/\s+/g, ' ');
  ok(await sheet() === '000660' && /매도 신호 1종목/.test(await status()), `기록한 종목은 지시서·신호에서 빠진다 (${await sheet()})`);
  ok(/일부 매도 기록함/.test(await page.textContent('#shortTable tr[data-c="005930"] .v-sig')), '관심종목 표에는 기록했다고 남는다');
  await page.clock.runFor(61 * 1000); await page.waitForTimeout(400);
  ok(await sheet() === '000660', '1분 뒤 시세가 다시 들어와도 안 보인다');
  await page.reload({ waitUntil: 'load' }); await page.waitForSelector('#shortOrderTable tr[data-c="000660"]', { timeout: 8000 });
  ok(await sheet() === '000660', '새로고침해도 안 보인다');
  // 선 안으로 돌아왔다가 다시 닿으면 새 신호다
  PX['005930'].price = 90000; await page.clock.runFor(61 * 1000); await page.waitForTimeout(400);
  ok(await sheet() === '000660' && !/기록함/.test(await page.textContent('#shortTable tr[data-c="005930"] .v-sig')), '익절선 안으로 돌아오면 기록 표시가 풀린다');
  PX['005930'].price = 100500; await page.clock.runFor(61 * 1000); await page.waitForTimeout(400);
  a = await orow('005930');
  ok(a && a.qty === '6' && /보유 6주/.test(a.hold) && a.px === '100,500', `다시 닿으면 새 신호로 나온다 — 남은 6주 (${a && a.qty} · ${a && a.px})`);
  // 또 일부(1주)를 기록하고, 남은 것도 팔았다면 '지시서에 다시'
  await typeIn('#shortOrderTable .so-qty[data-c="005930"]', '1');
  await page.click('#shortOrderTable .so-apply[data-c="005930"]'); await page.waitForTimeout(300);
  ok(await sheet() === '000660', '다시 일부를 기록해도 사라진다');
  ok(/1건을 매매기록에 적었습니다/.test(await page.textContent('#shortNote')) && /지시서에서 뺐습니다/.test(await page.textContent('#shortNote')) && /일부 매도 1종목/.test(await page.textContent('#shortNote')), '무엇을 했는지 알린다');
  ok(await page.$eval('#shortList, #shortTable', () => true) && (await page.$$eval('#shortTable tbody tr[data-c]', (t) => t.length)) === 2, '관심종목 목록에는 둘 다 남아 있다');

  await page.click('#shortTable .so-again[data-c="005930"]');
  a = await orow('005930');
  ok(a && a.qty === '5', `'지시서에 다시' 로 남은 5주를 올린다 (${a && a.qty})`);

  // 전체 반영 — 하이닉스 단가만 199,000 으로 고치고
  await typeIn('#shortOrderTable .so-px[data-c="000660"]', '199000');
  await page.click('#shortApply'); await page.waitForTimeout(300);
  st = await saved();
  ok(st.shortLog.length === 4 && st.short.holdings.length === 0, `전체 반영은 남은 줄을 모두 · 전량이면 목록에서 뺀다 (${st.shortLog.length}건 · 남은 ${st.short.holdings.length}종목)`);
  const hx = st.shortLog.find((x) => x.code === '000660');
  ok(hx && hx.qty === 5 && hx.price === 199000 && hx.signal === 'stop', `전체 반영도 줄마다 고친 값 (${hx && hx.qty}주 @${hx && hx.price})`);
  await page.click('[data-tab="shortlog"]');
  ok((await page.$$eval('#shortLogTable tbody tr', (t) => t.length)) === 4, '매매기록 탭에 네 줄');
  // 매도금액 = 판 수량 × 매도단가(고친 체결가). 위가 최근
  const COL = (await page.$$eval('#shortLogTable thead th', (t) => t.map((x) => x.textContent))).indexOf('매도금액');
  const amts = await page.$$eval('#shortLogTable tbody tr', (t, c) => t.map((x) => x.children[c].textContent.trim()), COL);
  ok(COL === 6 && amts.join(' | ') === '995,000 | 502,500 | 100,500 | 404,000', `매도금액 (${amts.join(' | ')})`);
  await page.screenshot({ path: path.join(process.env.UI_SHOT_DIR || '/tmp', 'ui-shortlog.png') });
  ok(errs.length === 0, '페이지 오류 없음', errs.join(' | '));
  await ctx.close();
  // 시세 파일이 없는 종목(ETF)의 일별 시세가 끝내 안 와도 기록한 줄은 곧바로 사라진다
  {
    PX['360750'] = { price: 24000, change: 0, ratio: 0 };
    const { page, ctx } = await open({ time: Date.parse('2026-12-22T10:00:00+09:00'),
      price: (codes) => Object.fromEntries(codes.filter((c) => PX[c]).map((c) => [c, PX[c]])),
      doc: { holdings: [], short: { holdings: [{ code: '360750', shares: 3, base: 10000 }, { code: '005930', shares: 10, base: 80000 }], rule: { takePct: 20, stopPct: 10 } }, shortLog: [] } });
    await page.waitForSelector('#shortOrderTable tr[data-c="005930"]', { timeout: 8000 });
    await page.clock.runFor(61 * 1000); await page.waitForTimeout(300);
    await page.route('**/api/history*', () => { /* 답하지 않는다 */ });
    await page.click('#shortOrderTable .so-apply[data-c="005930"]');
    const left = await page.$$eval('#shortOrderTable tbody tr[data-c]', (t) => t.map((x) => x.dataset.c).join());
    ok(left === '360750', `시세를 기다리지 않고 바로 지운다 (${left})`);
    await ctx.close();
  }
  // 폰 폭 — 표는 제 칸 안에서만 밀리고 페이지는 밀리지 않는다
  {
    const { page, ctx } = await open({ width: 390, height: 844, mobile: true, time: Date.parse('2026-12-22T10:00:00+09:00'), doc: SEED,
      price: (codes) => Object.fromEntries(codes.filter((c) => PX[c]).map((c) => [c, PX[c]])) });
    await page.waitForSelector('#shortOrderTable tr[data-c="000660"]', { timeout: 8000 });
    const doc = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    ok(doc[0] <= doc[1], `폰에서 페이지가 가로로 밀리지 않는다 (${doc.join('/')})`);
    await (await page.$('#shortOrderCard')).screenshot({ path: path.join(process.env.UI_SHOT_DIR || '/tmp', 'ui-short-order-phone.png') });
    await ctx.close();
  }
}

console.log('\n[16] 관심종목 보유 현황 — 당일 외국인 매수·매도');
{
  const fix = async (f) => JSON.parse(await readFile(path.join(ROOT, 'scripts/fixtures', f), 'utf8'));
  const B = await fix('naver-broker-trades.json'), T = await fix('naver-investor-trend.json');
  const item = (c) => pickForeign(parseBrokerTrades(B[c]), T[c] ? parseInvestorTrend(T[c]) : null, '2026-12-24');
  const final = { ...parseInvestorTrend(T['005930']), date: '2026-12-24' };
  let mode = 'open', hits = 0, asked = '';
  const HOLD = { holdings: [], shortLog: [], short: { rule: { takePct: 20, stopPct: 10 },
    holdings: [{ code: '005930', shares: 10, base: 170000 }, { code: '293490', shares: 5, base: 12000 }, { code: '069500', shares: 3, base: 80000 }] } };
  const routes = async (page) => {
    await page.route(/\/api\/foreign\?/, (r) => {
      hits++; asked = new URL(r.request().url()).searchParams.get('codes');
      if (mode === 'fail') return r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"x"}' });
      const items = { '005930': mode === 'evening' ? { today: { kind: 'final', ...final }, last: final } : item('005930'), '293490': item('293490'), '069500': item('069500') };
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items, errors: {} }) });
    });
  };
  const PX = { '005930': { price: 183700, change: 2900, ratio: 1.6 }, '293490': { price: 12500, change: -100, ratio: -0.8 }, '069500': { price: 81200, change: 415, ratio: 0.5 } };
  const price = (codes) => Object.fromEntries(codes.filter((c) => PX[c]).map((c) => [c, PX[c]]));
  const cell = (page, c) => page.$eval(`#shortTable tr[data-c="${c}"] .v-fr`, (td) => ({ t: td.textContent.replace(/\s+/g, ' ').trim(), cls: (td.querySelector('b') || {}).className || '' }));
  const wait = (page, re) => page.waitForFunction((s) => new RegExp(s).test(document.querySelector('#shortTable tr[data-c="005930"] .v-fr').textContent), re, { timeout: 5000 });
  {
    const { page, ctx, errs } = await open({ time: Date.parse('2026-12-24T10:59:00+09:00'), routes, doc: HOLD, price });
    await wait(page, '추정');
    let a = await cell(page, '005930'), b = await cell(page, '293490'), e = await cell(page, '069500');
    ok(a.t === '추정−439,144매수 26,215 · 매도 465,359' && a.cls === 'neg', `장중 추정 — 순매도 (${a.t})`);
    ok(b.t === '추정+3,044매수 12,372 · 매도 9,328' && b.cls === 'pos', `순매수면 + (${b.t})`);
    ok(e.t === '집계 전12-23 확정 +333,094', `ETF 장중 — 어제 확정을 당일인 척하지 않는다 (${e.t})`);
    ok(asked === '005930,293490,069500' && hits === 1, `한 번에 묻는다 (${asked} · ${hits}회)`);
    const at = await page.evaluate(() => { const th = [...document.querySelectorAll('#shortTable thead th')].map((x) => x.textContent); const td = [...document.querySelector('#shortTable tr[data-c="005930"]').children]; const i = td.findIndex((x) => x.classList.contains('v-fr')); return [th[i - 1], th[i], th.length === td.length]; });
    ok(at.join() === '수익률,당일 외국인(주),true', `수익률 바로 오른쪽 (${at.join()})`);
    const wrap = await page.$eval('#shortTable', (t) => [t.scrollWidth, t.parentElement.clientWidth]);
    ok(wrap[0] <= wrap[1] + 1, `PC 폭에서 표가 옆으로 넘치지 않는다 (${wrap.join('/')})`);
    await (await page.$('#shortBody .card')).screenshot({ path: path.join(process.env.UI_SHOT_DIR || '/tmp', 'ui-short-foreign.png') });
    await page.clock.runFor(61 * 1000); await page.waitForTimeout(200);
    ok(hits === 2, `장중에는 1분마다 (${hits}회)`);
    mode = 'fail'; await page.clock.runFor(61 * 1000); await page.waitForTimeout(200);
    a = await cell(page, '005930');
    ok(/−439,144/.test(a.t), '한 번 실패해도 받아 둔 값은 남는다');
    mode = 'evening'; await page.clock.runFor(61 * 1000); await wait(page, '확정');
    a = await cell(page, '005930');
    ok(a.t === '확정+918,557매수 4,197,189 · 매도 3,278,632' && a.cls === 'pos', `확정치가 오면 바뀐다 (${a.t})`);
    const h = hits; await page.click('[data-tab="vol"]'); await page.clock.runFor(130 * 1000); await page.waitForTimeout(200);
    ok(hits === h, '다른 탭에 있으면 묻지 않는다');
    ok(errs.length === 0, '페이지 오류 없음', errs.join(' | '));
    await ctx.close();
  }
  {
    mode = 'evening';
    const { page, ctx } = await open({ time: Date.parse('2026-12-25T11:00:00+09:00'), routes, doc: HOLD, price });
    await wait(page, '확정');
    const a = await cell(page, '005930');
    ok(a.t.startsWith('12-24 확정+918,557'), `휴장일이면 날짜를 단다 (${a.t})`);
    await ctx.close();
  }
  {
    mode = 'fail';
    const { page, ctx, errs } = await open({ time: Date.parse('2026-12-24T10:59:00+09:00'), routes, doc: HOLD, price, width: 390, height: 844, mobile: true });
    await page.waitForSelector('#shortTable tr[data-c="005930"]'); await page.waitForTimeout(300);
    ok((await cell(page, '005930')).t === '-' && errs.length === 0, '못 받으면 지어내지 않고 -');
    const doc = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    ok(doc[0] <= doc[1], `폰에서 페이지가 가로로 밀리지 않는다 (${doc.join('/')})`);
    await ctx.close();
  }
}

console.log('\n[17] 미국 주식 — 보유 현황, 매도를 그때 환율로 매매기록에');
{
  const fix = async (f) => JSON.parse(await readFile(path.join(ROOT, 'scripts/fixtures', f), 'utf8'));
  const Q = parseUsQuotes(await fix('naver-worldstock-NVDA.O.json'))['NVDA.O'];      // 정규장 137.77 · 데이마켓 134.05
  const AFTER = parseUsQuotes(await fix('naver-worldstock-NVDA.O-aftermarket.json'))['NVDA.O']; // 정규장 141.22(+3.45) · 애프터 140.84
  let rate = 1400, fxOk = true, fxHits = 0, quote = Q;
  const routes = async (page) => {
    await page.route(/\/api\/us\?/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ asOf: '2026-12-18T07:17:17.000Z', quotes: { 'NVDA.O': quote }, missing: [] }) }));
    await page.route('**/api/fxgold', (r) => { fxHits++; return fxOk ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ fx: { rows: [{ pair: 'USD/KRW', base: rate, at: '2026-12-18T16:19:00+09:00', stale: false }] }, gold: {} }) }) : r.fulfill({ status: 500, body: 'x' }); });
  };
  const { page, ctx, errs } = await open({ time: Date.parse('2026-12-18T16:20:00+09:00'), routes, login: true });
  const saved = () => cloudDoc(page);
  const row = () => page.$eval('#usHoldTable tbody tr[data-c="NVDA.O"]', (tr) => Object.fromEntries(['px', 'ret', 'val', 'day', 'sig'].map((k) => [k, tr.querySelector('.u-' + k).textContent.replace(/\s+/g, ' ').trim()])));
  const typeIn = async (sel, v) => { await page.fill(sel, ''); await page.type(sel, v); };
  const W = (v) => Math.round(v).toLocaleString('ko-KR');
  await page.click('[data-tab="us"]');
  await page.waitForFunction(() => /134\.05/.test(document.querySelector('#usHoldTable tbody').textContent), null, { timeout: 5000 });
  ok(await page.$eval('#usHoldTable .uh-sell', (b) => b.disabled), '보유 주수가 없으면 매도 기록 버튼이 잠긴다');
  await typeIn('#usHoldTable .uh-qty', '2.5'); await typeIn('#usHoldTable .uh-base', '100');
  let r = await row();
  const uc = await page.evaluate(() => { const th = [...document.querySelectorAll('#usHoldTable thead th')].map((x) => x.textContent); const td = [...document.querySelector('#usHoldTable tbody tr').children]; return [th.slice(3, 7).join(), ...['.u-day', '.u-ret', '.u-val'].map((c) => th[td.findIndex((x) => x.matches(c))])]; });
  ok(uc[0] === '현재가($),전일 대비,수익률,평가금액' && uc.slice(1).join() === '전일 대비,수익률,평가금액', `미국 보유 현황 칸 순서 (${uc[0]})`);
  ok(await page.inputValue('#usHoldTable .uh-qty') === '2.5' && r.px === '$134.05데이마켓', `소수점 주수 · 지금 값 (${r.px})`);
  ok(r.ret === '+34.05%' && r.val === `${W(2.5 * 134.05 * 1400)}원$335.13` && r.day === '-2.70%' && r.sig === '익절 매도', `수익률·평가금액·전일 대비·판정 (${Object.values(r).join(' | ')})`);
  let st = await saved();
  ok(st && st.usStocks[0].shares === 2.5 && st.usStocks[0].base === 100, '계정에 저장된다');
  const sum = await page.$eval('#usHoldSummary', (n) => n.textContent.replace(/\s+/g, ' '));
  ok(/총 평가금액/.test(sum) && /\+34\.05%/.test(sum) && /1,400\.00원/.test(sum), `요약 (${sum})`);

  // 매도 기록 — 1.5주를 140.5달러에. 치는 동안 시세가 다시 들어와도 남는다
  await page.click('#usHoldTable .uh-sell');
  ok(await page.inputValue('#usSellQty') === '2.5' && await page.inputValue('#usSellPx') === '134.05', '처음엔 보유 전량 · 지금 값');
  await typeIn('#usSellQty', '9');
  ok(await page.isDisabled('#usSellApply') && /보유 2\.5주보다 많이/.test(await page.textContent('#usSellErr')), '보유보다 많으면 잠긴다');
  await typeIn('#usSellQty', '1.5'); await typeIn('#usSellPx', '140.5');
  await page.clock.runFor(31 * 1000); await page.waitForTimeout(200);
  ok(await page.inputValue('#usSellQty') === '1.5' && await page.inputValue('#usSellPx') === '140.5', '30초 갱신에도 고친 값은 그대로');
  await (await page.$('#usHoldCard')).screenshot({ path: path.join(process.env.UI_SHOT_DIR || '/tmp', 'ui-us-hold.png') });

  // 환율을 못 받으면 기록하지 않는다 (10분 넘게 묵은 환율로 적지 않는다)
  fxOk = false; await page.clock.runFor(11 * 60 * 1000); await page.waitForTimeout(200);
  await page.click('#usSellApply'); await page.waitForTimeout(300);
  st = await saved();
  ok((st.shortLog || []).length === 0 && /기록하지 않았습니다/.test(await page.textContent('#usSellNote')), '지금 환율을 못 받으면 적지 않고 알린다');

  // 반영 순간의 환율 — 화면에 있던 1,400 이 아니라 새로 받은 1,412.3
  fxOk = true; rate = 1412.3; const f0 = fxHits;
  await page.click('#usSellApply'); await page.waitForFunction(() => document.querySelector('#usSellBox').hidden, null, { timeout: 5000 });
  st = await saved();
  const L = st.shortLog[0], want = usSell({ base: 100, price: 140.5, qty: 1.5, feePct: 0.25, fx: 1412.3 });
  ok(fxHits > f0 && L && L.fx === 1412.3 && L.cur === 'USD' && L.qty === 1.5 && L.price === 140.5 && L.base === 100, `반영 순간의 환율로 (${L && L.fx})`);
  ok(Math.abs(L.net - want.net) < 1e-6 && Math.abs(L.cost - want.cost) < 1e-6 && L.signal === 'take', `순손익은 원화 (${Math.round(L.net)})`);
  ok(st.usStocks[0].shares === 1 && st.usStocks[0].base === 100, '남은 1주 · 기준단가 그대로');

  // 남은 것도 전량 — 손절로. 종목은 남고 주수만 비워진다
  await typeIn('#usHoldTable .uh-base', '200');
  ok((await row()).sig === '손절 매도', '손절선 아래면 손절 매도');
  await page.click('#usHoldTable .uh-sell'); await page.click('#usSellApply'); await page.waitForFunction(() => document.querySelector('#usSellBox').hidden, null, { timeout: 5000 });
  st = await saved();
  ok(st.shortLog.length === 2 && st.shortLog[1].signal === 'stop' && st.shortLog[1].price === 134.05 && st.usStocks.length === 1 && st.usStocks[0].shares === 0 && st.usStocks[0].base === 0, '전량이면 주수·기준단가를 비우고 종목은 남긴다');

  await page.click('[data-tab="shortlog"]');
  const log = await page.$$eval('#shortLogTable tbody tr', (t) => t.map((x) => [...x.children].map((d) => d.textContent.replace(/\s+/g, ' ').trim())));
  ok(log.length === 2 && /엔비디아 NVDA/.test(log[1][1]) && log[1][3] === '1.5주' && log[1][4] === '$100.00' && log[1][5] === '$140.50' && log[1][6] === `${W(1.5 * 140.5 * 1412.3)}환율 1,412.30`, `매매기록 한 줄 (${log[1].slice(1, 7).join(' | ')})`);
  const flag = await page.evaluate(async () => {
    const at = (s) => { const e = document.querySelector(s); const b = e.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height), getComputedStyle(e).backgroundImage]; };
    const a = at('#mainTabs .us-flag'), b = at('#shortLogTable .us-flag');
    const img = new Image(); img.src = /url\("(.+)"\)/.exec(a[2])[1]; await img.decode();
    return { a: a.slice(0, 2).join('x'), b: b.slice(0, 2).join('x'), same: a[2] === b[2], w: img.naturalWidth };
  });
  ok(flag.a === '19x13' && flag.b === '16x11' && flag.same && flag.w > 30, `탭과 매매기록에 미국 국기 그림 (${JSON.stringify(flag)})`);
  ok(log[1][10] === '+' + W(want.net), `순손익 칸 (${log[1][10]})`);
  const cap = (1.5 * 100 + 1 * 200) * 1412.3, net = st.shortLog.reduce((a, x) => a + x.net, 0);
  ok((await page.textContent('#shortLogSummary')).includes(`${net >= 0 ? '+' : ''}${((net / cap) * 100).toFixed(2)}%`), '투입 대비도 원화로 바꿔 센다');
  await page.screenshot({ path: path.join(process.env.UI_SHOT_DIR || '/tmp', 'ui-us-log.png') });

  // 애프터마켓 — 전일 대비는 어제 종가 기준
  quote = AFTER; await page.click('[data-tab="us"]');
  await page.waitForFunction(() => /140\.84/.test(document.querySelector('#usHoldTable tbody').textContent), null, { timeout: 5000 });
  const d = ((140.84 / (141.22 - 3.45) - 1) * 100).toFixed(2);
  ok((await row()).day === `+${d}%`, `애프터마켓의 전일 대비는 어제 종가부터 (${(await row()).day})`);
  // 매매기록만 있어도 새로고침 뒤 남는다
  await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(400);
  ok((await saved()).shortLog.length === 2, '새로고침해도 기록이 남는다');

  // 로그인했을 때만 — 로그아웃하면 줄이 사라지고, 다시 로그인하면 돌아온다
  await page.click('[data-tab="us"]');
  await typeIn('#usHoldTable .uh-qty', '3'); await typeIn('#usHoldTable .uh-base', '111'); await page.waitForTimeout(100);
  await page.click('#usHoldTable .uh-sell');
  await page.clock.runFor(5000); await page.waitForTimeout(200);      // 계정에 저장될 틈
  await page.click('#signOutBtn'); await page.waitForTimeout(400);
  const out = await page.evaluate(() => ({ rows: document.querySelectorAll('#usHoldTable tbody tr').length, body: document.querySelector('#usHoldBody').hidden, msg: document.querySelector('#usHoldLogin').offsetParent !== null, sum: document.querySelector('#usHoldSummary').textContent, sell: document.querySelector('#usSellBox').hidden, quotes: document.querySelectorAll('#usTable tbody tr').length }));
  ok(out.rows === 0 && out.body && out.msg && out.sum === '' && out.sell, `로그아웃하면 보유 종목이 사라지고 안내가 나온다 (${JSON.stringify(out)})`);
  ok(out.quotes === 1, '위의 시세 표는 로그인 없이도 보인다');
  await page.click('#signInBtn'); await page.waitForSelector('#usHoldTable tbody tr[data-c="NVDA.O"]', { timeout: 5000 }); await page.waitForTimeout(200);
  ok(await page.inputValue('#usHoldTable .uh-qty') === '3' && await page.inputValue('#usHoldTable .uh-base') === '111' && await page.$eval('#usHoldLogin', (n) => n.hidden), '다시 로그인하면 보유 주수·기준단가가 돌아온다');
  ok(errs.length === 0, '페이지 오류 없음', errs.join(' | '));
  await ctx.close();

  // 로그인하지 않은 화면
  const g = await open({ time: Date.parse('2026-12-18T16:20:00+09:00'), routes: async (p) => { quote = Q; await routes(p); } });
  await g.page.click('[data-tab="us"]'); await g.page.waitForFunction(() => /134\.05/.test(document.querySelector('#usTable tbody').textContent), null, { timeout: 5000 });
  const gs = await g.page.evaluate(() => [document.querySelectorAll('#usHoldTable tbody tr').length, document.querySelector('#usHoldLogin').offsetParent !== null]);
  ok(gs[0] === 0 && gs[1], `로그인 전에는 안내만 (${gs.join()})`);
  await g.ctx.close();

  const ph = await open({ width: 390, height: 844, mobile: true, doc: { holdings: [], usStocks: [{ code: 'NVDA.O', name: '엔비디아', shares: 10, base: 120.5 }] }, time: Date.parse('2026-12-18T16:20:00+09:00'),
    routes: async (p) => { quote = Q; await routes(p); } });
  await ph.page.click('[data-tab="us"]');
  await ph.page.waitForFunction(() => /134\.05/.test(document.querySelector('#usHoldTable tbody').textContent), null, { timeout: 5000 });
  const inView = await ph.page.$$eval('#usHoldTable tr[data-c] td', (t) => t.every((x) => { const b = x.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && b.width > 0; }));
  ok(inView, '폰에서 보유 현황의 모든 칸이 옆으로 밀지 않고 보인다');
  await ph.page.click('#usHoldTable .uh-sell');
  const fit = await ph.page.evaluate(() => { const b = document.querySelector('#usSellApply').getBoundingClientRect(); return [document.documentElement.scrollWidth, innerWidth, Math.round(b.right)]; });
  ok(fit[0] <= fit[1] && fit[2] <= fit[1], `폰에서 매도 기록 칸이 화면 안에 든다 (${fit.join('/')})`);
  await (await ph.page.$('#usHoldCard')).screenshot({ path: path.join(process.env.UI_SHOT_DIR || '/tmp', 'ui-us-hold-phone.png') });
  await ph.ctx.close();
}

console.log('\n[18] 단일 파일 버전(standalone.html) — 열리고 탭이 바뀐다');
{
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
  await page.route(/^https?:/, (r) => r.abort());
  await page.goto('file://' + path.join(ROOT, 'dokkaebi/standalone.html')); await page.waitForTimeout(1500);
  await page.click('[data-tab="shortlog"]');
  ok((await visibleSections(page)).join() === 'tab-shortlog' && errs.length === 0, '코드가 돌고 탭이 바뀐다', errs.join(' | '));
  ok(await page.$eval('#mainTabs .us-flag', (e) => /^url\("data:image\/png/.test(getComputedStyle(e).backgroundImage)), '국기 그림이 파일 안에 들어 있다');
  ok(await page.$eval('#mainTabs [data-tab="short"] .kr-flag', (e) => /^url\("data:image\/png/.test(getComputedStyle(e).backgroundImage) && e.getBoundingClientRect().width === 19), '한국 주식 탭에는 태극기');
  await page.screenshot({ path: path.join(process.env.UI_SHOT_DIR || '/tmp', 'ui-standalone.png') });
  await ctx.close();
}

console.log('\n[19] 저장은 계정에만 — 이 기기에는 남기지 않는다');
{
  const T0 = Date.parse('2026-12-03T20:00:00+09:00');
  const DOC = { holdings: [], short: { holdings: [{ code: '005930', shares: 10, base: 80000 }], rule: { takePct: 20, stopPct: 10 } }, shortLog: [] };
  const OLD = { holdings: [], short: { holdings: [{ code: '000660', shares: 5, base: 250000 }], rule: { takePct: 20, stopPct: 10 } }, shortLog: [] };
  const codes = (page) => page.$$eval('#shortTable tbody tr[data-c]', (t) => t.map((x) => x.dataset.c).join());
  const ls = (o) => async (p) => p.addInitScript((x) => { if (sessionStorage.getItem('ls')) return; sessionStorage.setItem('ls', '1'); for (const [k, v] of Object.entries(x)) localStorage.setItem(k, JSON.stringify(v)); }, o);
  const dlg = (page, yes) => { const seen = []; page.on('dialog', (d) => { seen.push(d.message()); if (yes) d.accept(); else d.dismiss(); }); return seen; };
  const syncText = (page) => page.textContent('#syncState');

  // 로그인하지 않으면 — 쓸 수는 있지만 아무 데도 남지 않고, 그렇다고 말한다
  {
    const { page, ctx, errs } = await open({ time: T0 });
    await page.fill('#shortPick', '005930'); await page.click('#shortAdd'); await page.waitForTimeout(500);
    ok(await codes(page) === '005930' && await deviceKeys(page) === '', `이 기기에 아무것도 적지 않는다 (${await deviceKeys(page) || '없음'})`);
    ok(/저장되지 않습니다/.test(await page.textContent('#guestBar')) && await page.$eval('#guestWipe', (b) => b.hidden), '저장되지 않는다고 알리고, 지울 것이 없으면 단추도 없다');
    await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(400);
    ok(await codes(page) === '', '새로고침하면 비어 있다');
    ok(errs.length === 0, '페이지 오류 없음', errs.join(' | '));
    await ctx.close();
  }
  // 로그인하면 계정에만 — 이 기기 자리는 비어 있다
  {
    const { page, ctx, errs } = await open({ time: T0, doc: DOC });
    await page.waitForSelector('#shortTable tr[data-c="005930"]');
    await page.fill('#shortTable .ss-in', ''); await page.type('#shortTable .ss-in', '12');
    const st = await cloudDoc(page);
    ok(st.short.holdings[0].shares === 12 && await deviceKeys(page) === '', `계정에 저장되고 이 기기에는 없다 (${st.short.holdings[0].shares}주)`);
    // 묶어 둔 1.2초가 지나기 전에 로그아웃해도 잃지 않는다
    await page.fill('#shortTable .ss-in', ''); await page.type('#shortTable .ss-in', '15');
    await page.click('#signOutBtn'); await page.waitForTimeout(300);
    const after = await page.evaluate(() => JSON.parse(sessionStorage.getItem('doc')).state.short.holdings[0].shares);
    ok(after === 15 && await codes(page) === '', `로그아웃 직전에 고친 것도 올리고 화면은 비운다 (${after}주)`);
    ok(errs.length === 0, '페이지 오류 없음', errs.join(' | '));
    await ctx.close();
  }
  // 다른 앱으로 넘어가거나 창을 닫을 때 바로 올린다
  {
    const { page, ctx } = await open({ time: T0, doc: DOC });
    await page.waitForSelector('#shortTable tr[data-c="005930"]');
    await page.fill('#shortTable .ss-in', ''); await page.type('#shortTable .ss-in', '21');
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide'))); await page.waitForTimeout(100);
    ok(await page.evaluate(() => JSON.parse(sessionStorage.getItem('doc')).state.short.holdings[0].shares) === 21, '창을 닫는 순간 남은 변경을 올린다');
    await ctx.close();
  }
  // 불러오기 실패 — 빈 화면이 계정을 덮지 않는다. 되면 저절로 이어진다
  {
    const { page, ctx, errs } = await open({ time: T0, doc: DOC, routes: async (p) => p.addInitScript(() => { if (!sessionStorage.getItem('f0')) { sessionStorage.setItem('f0', '1'); sessionStorage.setItem('fail', 'load'); } }) });
    ok(/불러오지 못했습니다/.test(await syncText(page)) && await codes(page) === '', `불러오지 못하면 알린다 (${await syncText(page)})`);
    await page.fill('#shortTake', '25'); await page.clock.runFor(5000); await page.waitForTimeout(100);
    const kept = await page.evaluate(() => [JSON.parse(sessionStorage.getItem('doc')).state.short.holdings.length, sessionStorage.getItem('saves')]);
    ok(kept[0] === 1 && kept[1] === null, `그동안은 올리지 않는다 — 계정 자료 그대로 (${kept.join()})`);
    await page.evaluate(() => sessionStorage.setItem('fail', '')); await page.clock.runFor(10500); await page.waitForTimeout(400);
    ok(await codes(page) === '005930', '연결이 돌아오면 저절로 다시 불러온다');
    ok(errs.length === 0, '페이지 오류 없음', errs.join(' | '));
    await ctx.close();
  }
  // 저장 실패 — 알리고 다시 올린다
  {
    const { page, ctx } = await open({ time: T0, doc: DOC });
    await page.waitForSelector('#shortTable tr[data-c="005930"]');
    await page.evaluate(() => sessionStorage.setItem('fail', 'save'));
    await page.fill('#shortTable .ss-in', ''); await page.type('#shortTable .ss-in', '33');
    let st = await cloudDoc(page);
    ok(st.short.holdings[0].shares === 10 && /저장 실패/.test(await syncText(page)), `저장이 막히면 알린다 (${await syncText(page)})`);
    await page.evaluate(() => sessionStorage.setItem('fail', '')); await page.clock.runFor(10500); await page.waitForTimeout(100);
    st = await cloudDoc(page);
    ok(st.short.holdings[0].shares === 33 && /동기화됨/.test(await syncText(page)), '되면 저절로 다시 올린다');
    await ctx.close();
  }
  // 예전 판이 이 기기에 남긴 것 — 계정이 비어 있으면 옮기고 지운다
  {
    const { page, ctx } = await open({ time: T0, login: true, routes: ls({ 'dokkaebi.state.v1': OLD }) });
    await page.waitForSelector('#shortTable tr[data-c="000660"]');
    const st = await cloudDoc(page);
    ok(st.short.holdings[0].code === '000660' && await deviceKeys(page) === '', '예전 저장분은 빈 계정으로 옮기고 이 기기에서 지운다');
    await ctx.close();
  }
  // 계정에 다른 것이 있으면 묻는다 — [취소] 계정 것을 쓰고 지운다 · [확인] 이 기기 것으로 바꾼다
  for (const yes of [false, true]) {
    let seen;
    const { page, ctx } = await open({ time: T0, doc: DOC, routes: async (p) => { seen = dlg(p, yes); await ls({ 'dokkaebi.state.v1': OLD, 'dokkaebi.state.v1.u1': DOC })(p); } });
    await page.waitForTimeout(300);
    const st = await cloudDoc(page), want = yes ? '000660' : '005930';
    ok(seen.length === 1 && /예전에 이 기기에만/.test(seen[0]) && await codes(page) === want && st.short.holdings[0].code === want && await deviceKeys(page) === '', `계정과 다르면 한 번 묻는다 — ${yes ? '확인: 이 기기 것으로' : '취소: 계정 것 그대로'} (${await codes(page)})`);
    await ctx.close();
  }
  // 옮기기 전에는 지우지 않는다
  {
    const { page, ctx } = await open({ time: T0, login: true, routes: async (p) => { await ls({ 'dokkaebi.state.v1': OLD })(p); await p.addInitScript(() => { if (!sessionStorage.getItem('f0')) { sessionStorage.setItem('f0', '1'); sessionStorage.setItem('fail', 'save'); } }); } });
    ok(await deviceKeys(page) === 'dokkaebi.state.v1', '계정에 올리지 못했으면 예전 저장분을 지우지 않는다');
    await page.evaluate(() => sessionStorage.setItem('fail', '')); await page.clock.runFor(10500); await page.waitForTimeout(400);
    const st = await cloudDoc(page);
    ok(st && st.short.holdings[0].code === '000660' && await deviceKeys(page) === '', '올라가면 그때 지운다');
    await ctx.close();
  }
  // 로그인하지 않은 기기의 예전 저장분 — 보여 주지는 않고, 있다고 알리며 지울 수 있다
  {
    let seen;
    const { page, ctx } = await open({ time: T0, routes: async (p) => { seen = dlg(p, true); await ls({ 'dokkaebi.state.v1': OLD })(p); } });
    ok(await codes(page) === '' && /예전 저장분/.test(await page.textContent('#guestBar')) && await page.isVisible('#guestWipe'), '예전 저장분이 있다고 알린다');
    await page.click('#guestWipe'); await page.waitForTimeout(100);
    ok(seen.length === 1 && await deviceKeys(page) === '' && await page.$eval('#guestWipe', (b) => b.hidden), '지우면 단추도 사라진다');
    await ctx.close();
  }
  // 로그인 전에 화면에 적은 것이 계정과 다르면 — 지금처럼 묻는다
  {
    let seen;
    const { page, ctx } = await open({ time: T0, doc: DOC, routes: async (p) => { seen = dlg(p, false); await p.addInitScript(() => { if (!sessionStorage.getItem('o0')) { sessionStorage.setItem('o0', '1'); sessionStorage.setItem('out', '1'); } }); } });
    await page.fill('#shortPick', '000660'); await page.click('#shortAdd'); await page.waitForTimeout(400);
    await page.click('#signInBtn'); await page.waitForTimeout(400);
    const st = await cloudDoc(page);
    ok(seen.length === 1 && /로그인하기 전에 적은 내용/.test(seen[0]) && st.short.holdings[0].code === '000660', '로그인 전에 적은 것과 다르면 고르게 한다');
    await ctx.close();
  }
}

console.log('\n[20] 장중 현재가 — 7초마다, 저장·차트는 그때마다 하지 않는다');
{
  const DOC = { holdings: [], short: { holdings: [{ code: '005930', shares: 10, base: 80000 }], rule: { takePct: 20, stopPct: 10 } }, shortLog: [] };
  let px = 90000, up = true;
  const price = () => (up ? { '005930': { price: px, change: 0, ratio: 0 } } : null);
  const cell = (page) => page.$eval('#shortTable tr[data-c="005930"] .v-px', (n) => n.textContent);
  // 7초씩 끊어 돌린다 — 한 번에 돌리면 응답이 오기 전에 다음 차례가 지나가 버린다
  const step = async (page, ms) => {
    for (let left = ms; left > 0; left -= 7000) { await page.clock.runFor(Math.min(left, 7000)); await page.waitForTimeout(80); }
  };
  {
    const { page, ctx, errs, hits } = await open({ time: Date.parse('2026-12-28T10:00:00+09:00'), doc: DOC, price });
    await page.waitForSelector('#shortTable tr[data-c="005930"]'); await page.waitForTimeout(300); await step(page, 1500);
    const h0 = hits.price, s0 = await page.evaluate(() => sessionStorage.getItem('saves'));
    px = 90300; await step(page, 7000);
    ok(hits.price === h0 + 1 && await cell(page) === '90,300', `7초 뒤 새 시세 (${await cell(page)} · ${hits.price - h0}회)`);
    await page.evaluate(() => { const c = document.querySelector('#strendChart'); window.__n = 0; new MutationObserver(() => { window.__n++; }).observe(c, { childList: true }); });
    for (let i = 0; i < 6; i++) { px += 100; await step(page, 7000); }
    ok(hits.price === h0 + 7 && await cell(page) === '90,900', `이어서 7초마다 (${hits.price - h0}회 · ${await cell(page)})`);
    ok(await page.evaluate(() => sessionStorage.getItem('saves')) === s0, '시세만 바뀐 것은 계정에 저장하지 않는다');
    const draws = await page.evaluate(() => window.__n);
    ok(draws <= 1, `그동안 추세 차트는 다시 그리지 않는다 (${draws}번)`);
    await step(page, 21000);
    ok(await page.evaluate(() => window.__n) >= 1, '1분에 한 번은 차트도 따라간다');
    await page.fill('#shortTable .ss-in', '12'); await cloudDoc(page);
    ok(await page.evaluate(() => sessionStorage.getItem('saves')) !== s0, '사람이 고치면 저장한다');

    // 이어서 실패하면 1분에 한 번으로 늦춘다
    up = false; await step(page, 21000);
    const h1 = hits.price; await step(page, 42000);
    ok(hits.price === h1, `세 번 이어서 실패하면 7초마다 두드리지 않는다 (${hits.price - h1}회)`);
    up = true; px = 95000; await step(page, 28000);
    ok(await cell(page) === '95,000', '되면 다시 이어진다');
    const h2 = hits.price; await step(page, 14000);
    ok(hits.price === h2 + 2, `7초 간격으로 돌아온다 (${hits.price - h2}회)`);
    ok(errs.length === 0, '페이지 오류 없음', errs.join(' | '));
    await ctx.close();
  }
  {
    const { page, ctx, hits } = await open({ time: Date.parse('2026-12-28T20:00:00+09:00'), doc: DOC, price });
    await page.waitForTimeout(400); const h = hits.price; await step(page, 70000);
    ok(hits.price === h, '장 밖에서는 부르지 않는다');
    await ctx.close();
  }
  {
    const { page, ctx, hits } = await open({ time: Date.parse('2026-12-28T10:00:00+09:00'), doc: DOC, price });
    await page.waitForTimeout(400); await step(page, 7000);
    await page.evaluate(() => { window.__hid = true; Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__hid }); });
    const h = hits.price; await step(page, 28000);
    ok(hits.price === h, '화면을 가려 두면 부르지 않는다');
    await page.evaluate(() => { window.__hid = false; });
    await step(page, 7000);
    ok(hits.price > h, '다시 보면 이어진다');
    await ctx.close();
  }
}

console.log('\n[11] 폰 폭');
{
  const { page, ctx, errs } = await open({ width: 390, height: 844, mobile: true });
  await page.waitForSelector('#mktIdx:not([hidden])');
  const doc = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  ok(doc[0] <= doc[1], `페이지가 가로로 밀리지 않는다 (${doc.join('/')})`);
  const idx = await page.evaluate(() => { const r = document.querySelector('#mktIdx').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right), innerWidth]; });
  ok(idx[0] >= 0 && idx[1] <= idx[2], `지수 칸이 화면 안에 (${idx.join('/')})`);
  await page.click('[data-tab="demon"]');
  // 아랫줄의 모든 칸에 손이 닿는가 — 넘치면 가로로 밀어서라도
  const reach = await page.$eval('#demonTabs', (n) => {
    n.scrollLeft = 0;
    const first = n.querySelector('button').getBoundingClientRect().left - n.getBoundingClientRect().left;
    return { first: Math.round(first), sw: n.scrollWidth, cw: n.clientWidth };
  });
  ok(reach.first >= 0, `아랫줄 첫 칸(①)이 왼쪽 밖으로 잘리지 않는다 (${reach.first}px)`);
  ok((await visibleSections(page)).join() === 'tab-port', '폰에서도 ① 이 열린다');
  await page.click('[data-tab="fx"]');
  await page.screenshot({ path: path.join(process.env.UI_SHOT_DIR || '/tmp', 'ui-phone.png'), fullPage: false });
  ok(errs.length === 0, '페이지 오류 없음', errs.join(' | '));
  await ctx.close();
}

await browser.close();
server.close();
console.log(`\n${'─'.repeat(52)}`);
console.log(`통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
