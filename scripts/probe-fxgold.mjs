#!/usr/bin/env node
/*
 * probe-fxgold.mjs — 환율(한국무역보험공사)·금시세(한국금거래소)가 어디서 오는가
 *
 * 두 곳 모두 이 앱을 만드는 컨테이너에서는 막혀 있어 응답을 볼 수 없다.
 * 추측으로 뜯지 않으려고 GitHub 러너에서 받아 보고 로그로 남긴다. 커밋하지 않는다.
 *
 * ── 2026-09-28 러너에서 받아 본 결과 ─────────────────────────────────────
 *
 *  무역보험공사 '환율 변동 정보'(ksure.or.kr/rh-fx/cntnts/i-504/web.do)
 *    페이지 자체에는 표가 없다. 연합인포맥스가 만든 iframe 을 띄운다.
 *      ksureapi.einfomax.co.kr/v2/datafeed/ksure/exchange1.html
 *      "KEB하나은행에서 고시되는 실시간 환율(매매기준율)"
 *    iframe 은 socket.io 로 값을 받지만, 같은 서버에 HTTP 로 한 번에 주는 길이 있다.
 *      POST ksureapi.einfomax.co.kr/requestsubject
 *           param[]=CURR@USDKRW@KEB&param[]=… (application/x-www-form-urlencoded)
 *      → JSON 배열. 원소가 다시 JSON 문자열이다. OutBlock 에 매매기준율(CLOSE)·
 *        시가·고가·저가·전일대비·전신환(TELEBID/OFFER)·현찰(CASHBID/OFFER)·
 *        고시 회차(TIMES)·고시 시각(DATE/TRTIME).
 *      ⚠ Referer·Origin 없이 부르면 200 에 빈 배열([])을 준다. 오류가 아니라 빈 값이
 *        오므로, 머리말을 빠뜨리면 '환율이 없다' 로 조용히 보인다.
 *      ⚠ USD/JPY·EUR/USD·USD/CNY 는 2024-03-28 11:17:52 에서 멈춰 있다(원본 화면도 같다).
 *    원문: scripts/fixtures/einfomax-requestsubject.json
 *
 *  한국금거래소(koreagoldx.co.kr)
 *    러너(미국 Azure)에서는 모든 주소가 403 (server: awselb/2.0). 머리말을 브라우저처럼
 *    갖춰도 같다 — 요청 모양이 아니라 접속 위치로 막는 것으로 보인다.
 *    보관본(web.archive.org, 2026-06-11)에 따르면 첫 화면의 '실시간 국제시세'
 *    (USD/T.oz, Bid/Ask, '매매기준가 고시시간')는 /api/main 이 채운다.
 *
 * 사용법: node scripts/probe-fxgold.mjs
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

async function raw(url, headers = { 'User-Agent': UA }, opt = {}) {
  const t0 = Date.now();
  try {
    const res = await fetch(url, { headers, redirect: 'follow', ...opt });
    const t = await res.text();
    return { status: res.status, ctype: res.headers.get('content-type'), server: res.headers.get('server'), text: t, ms: Date.now() - t0 };
  } catch (e) { return { status: 0, text: String(e && (e.cause && e.cause.message || e.message)), ms: Date.now() - t0 }; }
}
const line = (t) => console.log('\n' + '═'.repeat(78) + '\n▶ ' + t);

/* ── 환율: 어느 머리말이 있어야 값을 주는가 ── */
line('인포맥스 /requestsubject — 머리말별');
{
  const EI = 'https://ksureapi.einfomax.co.kr';
  const PAGE = EI + '/v2/datafeed/ksure/exchange1.html';
  const body = ['CURR@USDKRW@KEB', 'CURR@JPYKRW@KEB'].map((p) => 'param%5B%5D=' + encodeURIComponent(p)).join('&');
  const ct = { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'User-Agent': UA };
  for (const [name, h] of [
    ['Referer 만', { Referer: PAGE }],
    ['Origin 만', { Origin: EI }],
    ['X-Requested-With 만', { 'X-Requested-With': 'XMLHttpRequest' }],
    ['Referer+Origin', { Referer: PAGE, Origin: EI }],
    ['다른 사이트 Referer', { Referer: 'https://dokkaebi.lodostheory.workers.dev/', Origin: 'https://dokkaebi.lodostheory.workers.dev' }],
  ]) {
    const r = await raw(EI + '/requestsubject', { ...ct, ...h }, { method: 'POST', body });
    console.log(`  ${name.padEnd(22)} → ${r.status} · ${r.text.length}자 · ${r.ms}ms`);
  }
  // 브라우저에서 바로 부를 수 있는가(CORS)
  const pre = await fetch(EI + '/requestsubject', { method: 'OPTIONS', headers: { Origin: 'https://dokkaebi.lodostheory.workers.dev', 'Access-Control-Request-Method': 'POST' } }).catch((e) => ({ status: 0, headers: new Headers() }));
  console.log(`  CORS 사전요청 → ${pre.status} · allow-origin: ${pre.headers.get('access-control-allow-origin')}`);
}

/* ── 금: 보관본에서 /api/main 을 부르는 코드와 응답 ── */
line('금거래소 보관본 — /api/main 을 부르는 스크립트');
{
  const snap = 'http://web.archive.org/web/20260611124303id_/https://www.koreagoldx.co.kr/';
  const r = await raw(snap);
  console.log(`  ${r.status} · ${r.text.length}자`);
  const scripts = [...r.text.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  for (const sc of scripts.filter((x) => /api\/main|매매기준|spot|global|bid/i.test(x))) console.log('── 인라인 스크립트 (' + sc.length + '자)\n' + sc.slice(0, 14000));
  const k = r.text.indexOf('LIVE SPOT');
  if (k >= 0) console.log('\n── LIVE SPOT 영역\n' + r.text.slice(k - 800, k + 4500));
  const k2 = r.text.indexOf('매매기준가');
  if (k2 >= 0) console.log('\n── 매매기준가 영역\n' + r.text.slice(k2 - 2500, k2 + 1200));
}
for (const q of ['koreagoldx.co.kr/api/*', 'www.koreagoldx.co.kr/api/*', 'm.koreagoldx.co.kr/*', 'koreagoldx.co.kr/price/*']) {
  const r = await raw(`http://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(q)}&output=json&limit=60&filter=statuscode:200&collapse=urlkey`);
  console.log(`\n  CDX ${q} → ${r.status}\n` + r.text.slice(0, 5000));
  let rows = [];
  try { rows = JSON.parse(r.text).slice(1); } catch {}
  for (const row of rows.filter((x) => /api\/main|price\/global|price\/gold/.test(x[2])).slice(0, 5)) {
    const u = `http://web.archive.org/web/${row[1]}id_/${row[2]}`;
    const a = await raw(u);
    console.log(`\n  보관 응답 ${u} → ${a.status} · ${a.ctype} · ${a.text.length}자\n` + a.text.slice(0, 7000));
  }
}
/* 금거래소 첫 화면이 부르는 공용 스크립트에 /api/main 처리 코드가 있을 수 있다 */
line('금거래소 보관본 — 공용 스크립트 속 /api/main');
for (const js of ['/assets/common/js/common.js', '/assets/front/moment/js/todayView.js', '/assets/front/moment/js/gd_common.js']) {
  const r = await raw(`http://web.archive.org/web/2026id_/https://www.koreagoldx.co.kr${js}`);
  const hits = [...r.text.matchAll(/[^\n]*(?:api\/main|매매기준|spot|Bid|Ask)[^\n]*/g)].map((m) => m[0].trim());
  console.log(`  ${js} → ${r.status} ${r.text.length}자 · ${hits.length}줄`);
  hits.slice(0, 40).forEach((h) => console.log('     ' + h.slice(0, 300)));
}
