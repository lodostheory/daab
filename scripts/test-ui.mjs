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
import { parseIndices } from '../worker.js';
import { parseFx, mergeGoldHistory, parseNaverGold, parseNaverGoldDaily } from '../fxgold.js';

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
const IDX = { asOf: '2026-12-03T06:21:40Z', indices: parseIndices(IDX_RAW) };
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
async function open({ width = 1400, height = 1000, idx = IDX, time = null, mobile = false, fxgold = null, hist = 500 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  const hits = { idx: 0, hist: 0 };
  // 구글 로그인 SDK 는 받지 않는다 — 로그인 없이(이 기기 저장) 뜨는 화면을 본다
  await page.route(/^https:\/\/[^/]*(gstatic\.com|googleapis\.com|firebaseapp\.com)\//, (r) => r.abort());
  await page.route('**/api/price*', (r) => r.fulfill({ status: 500, body: 'x' }));
  hits.hist = 0;
  await page.route('**/api/fxgold', (r) => (fxgold ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fxgold) }) : r.fulfill({ status: 500, body: 'x' })));
  await page.route('**/api/gold-history', (r) => { hits.hist++; return typeof hist === 'number' ? r.fulfill({ status: hist, body: 'x' }) : r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(hist) }); });
  await page.route('**/api/index', (r) => {
    hits.idx++;
    const v = typeof idx === 'function' ? idx(hits.idx) : idx;
    return typeof v === 'number' ? r.fulfill({ status: v, body: 'x' })
      : r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(v) });
  });
  if (time) await page.clock.install({ time });
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForTimeout(300);
  return { page, ctx, errs, hits };
}
const labels = (page, sel) => page.$$eval(sel, (bs) => bs.map((b) => b.textContent.trim()));
const visibleSections = (page) => page.$$eval('section[id^="tab-"]', (ss) => ss.filter((s) => !s.classList.contains('hide')).map((s) => s.id));
const onTabs = (page) => page.$$eval('nav.tabs button.on', (bs) => bs.map((b) => b.dataset.tab));

/* ─────────────────────────────────────────────────────────────── */
console.log('\n[1] 윗줄 탭 — 관심종목 · 매매기록 · 거래량 · 환율, 오른쪽 끝에 새넌의 도깨비');
{
  const { page, ctx, errs } = await open();
  const top = await labels(page, '#mainTabs button');
  ok(top.join(' | ') === '⭐관심종목 | 🧾관심종목 매매기록 | 📊거래량 정보 | 💱환율·금시세 | 👹새넌의 도깨비', top.join(' | '));
  const sub = await labels(page, '#demonTabs button');
  ok(sub.join(' | ') === '① 포트폴리오 | ② 켈리 비중 | ③ 리밸런싱 | ④ 백테스트 | 📖이론 설명', `아랫줄은 ①~④·이론 설명 (${sub.join(' | ')})`);

  const geo = await page.evaluate(() => {
    const r = (sel) => document.querySelector(sel).getBoundingClientRect();
    const nav = r('#mainTabs'), demon = r('[data-tab="demon"]'), fx = r('[data-tab="fx"]');
    return { navRight: Math.round(nav.right), demonRight: Math.round(demon.right), gap: Math.round(demon.left - fx.right) };
  });
  ok(Math.abs(geo.navRight - geo.demonRight) <= 2, `새넌의 도깨비가 오른쪽 끝 (${geo.demonRight}/${geo.navRight})`);
  ok(geo.gap > 100, `앞 탭들과 벌어져 있다 (${geo.gap}px)`);

  console.log('\n[2] 처음 열면 관심종목');
  ok((await visibleSections(page)).join() === 'tab-short', `관심종목만 보인다 (${await visibleSections(page)})`);
  ok((await onTabs(page)).join() === 'short', '관심종목 탭이 켜져 있다');
  ok(await page.$eval('#demonTabs', (n) => n.hidden), '아랫줄은 접혀 있다');
  ok((await page.textContent('#tab-short h2')).trim() === '관심종목과 매도 규칙', '제목도 관심종목');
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
  ok((await page.textContent('#tab-shortlog h2')).trim() === '관심종목 매매기록', '매매기록 제목');
  const text = await page.evaluate(() => {
    // 접힌 도움말까지 펼쳐 놓고 모든 섹션 글자를 모은다
    document.querySelectorAll('details').forEach((d) => { d.open = true; });
    document.querySelectorAll('section[id^="tab-"]').forEach((s) => s.classList.remove('hide'));
    return document.body.innerText;
  });
  ok(!/초단기/.test(text), '"초단기" 가 없다', (text.match(/.{0,30}초단기.{0,30}/) || [''])[0]);
  ok(/관심종목 매매기록/.test(text) && /⭐ 관심종목 탭/.test(text), '도움말 속 탭 이름도 바뀌었다');

  console.log('\n[7] 문서 차례가 눈에 보이는 차례와 같다');
  const order = await page.$$eval('section[id^="tab-"]', (ss) => ss.map((s) => s.id.slice(4)));
  ok(order.join() === 'short,shortlog,vol,fx,port,kelly,signal,back,about', order.join());

  ok(errs.length === 0, '페이지 오류 없음', errs.join(' | '));
  await ctx.close();
}

/* ─────────────────────────────────────────────────────────────── */
console.log('\n[8] 머리글 — 코스피·코스닥이 제목과 로그인 사이에');
{
  const { page, ctx, errs } = await open({ time: Date.parse('2026-12-03T13:00:00+09:00') });
  await page.waitForSelector('#mktIdx:not([hidden])', { timeout: 3000 });
  const pills = await page.$$eval('#mktIdx .ix', (xs) => xs.map((x) => x.textContent.replace(/\s+/g, ' ').trim()));
  ok(pills.length === 2, `두 개 (${pills.join(' / ')})`);
  ok(pills[0] === '코스피5,493.76▲144.90 +2.71%', `코스피 (${pills[0]})`);
  ok(pills[1] === '코스닥753.97▲21.77 +2.97%', `코스닥 (${pills[1]})`);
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
