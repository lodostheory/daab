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

import { fetchFx, fetchGold } from '../fxgold.js';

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

/* ── 배포된 워커가 실제로 무엇을 내려 주는가 ── */
line('배포된 /api/fxgold');
{
  const r = await raw('https://dokkaebi.lodostheory.workers.dev/api/fxgold?t=' + Date.now());
  console.log(`  → ${r.status} · ${r.ctype} · ${r.ms}ms`);
  try {
    const j = JSON.parse(r.text);
    console.log('  환율: ' + (j.fx.rows ? `${j.fx.rows.length}줄 · USD/KRW ${j.fx.rows[0].base} (${j.fx.rows[0].at})` : '실패 — ' + j.fx.error));
    console.log('  금:   ' + (j.gold.standard ? `매매기준가 ${j.gold.standard.ask} USD/T.oz · 기준환율 ${j.gold.standard.rate} (${j.gold.standard.at}) · 실시간 ${j.gold.spot.length}줄` : '실패 — ' + j.gold.error));
  } catch { console.log(r.text.slice(0, 500)); }
}

/* ── 지금 앱이 쓰는 그대로 받아 본다 (fxgold.js) ── */
line('fxgold.js 로 지금 받아 보기');
try {
  for (const r of await fetchFx()) console.log(`  ${r.pair.padEnd(8)} ${String(r.base).padStart(12)}  ${r.change}  ${r.at}${r.stale ? '  (멈춤)' : ''}`);
} catch (e) { console.log('  환율 실패: ' + e.message); }
try {
  const g = await fetchGold();
  console.log(`  금 매매기준가 ${g.standard.ask} USD/T.oz · 기준환율 ${g.standard.rate} · ${g.standard.at}`);
  for (const r of g.spot) console.log(`  ${r.name} Bid ${r.bid} Ask ${r.ask}`);
} catch (e) { console.log('  금 실패: ' + e.message + ' — 아래 보관본으로 모양만 확인한다'); }

/* ── 금: 매매기준가 원문과 CSRF 여부 ── */
const AR = (ts, u) => `http://web.archive.org/web/${ts}id_/${u}`;
line('보관본 /api/main/chart — standardPrice 원문');
{
  const r = await raw(AR('20251013085003', 'https://www.koreagoldx.co.kr/api/main/chart'));
  const j = JSON.parse(r.text);
  console.log('@@STANDARD@@' + JSON.stringify(j.standardPrice) + '@@END@@');
  console.log('@@DIFF@@' + JSON.stringify(j.diff) + '@@END@@');
  console.log('internationalList 마지막 3개: ' + JSON.stringify(j.internationalList.slice(-3)));
  console.log('domesticList 마지막 2개: ' + JSON.stringify(j.domesticList.slice(-2)));
}
line('보관본 /api/main — 원문');
{
  const r = await raw(AR('20251013085003', 'https://www.koreagoldx.co.kr/api/main'));
  console.log('@@MAIN@@' + r.text + '@@END@@');
}
line('보관본 첫 화면 — getChart 의 요청 모양, 라디오 기본값, CSRF');
{
  const r = await raw(AR('20260611124303', 'https://www.koreagoldx.co.kr/'));
  for (const key of ['getChart(){', 'name="mainGraphType"', 'name="mainDomesticGraphDt"', 'csrf', 'ajaxSetup', 'beforeSend']) {
    let k = r.text.indexOf(key), n = 0;
    while (k >= 0 && n < 3) { console.log(`── «${key}»\n` + r.text.slice(Math.max(0, k - 300), k + (key === 'getChart(){' ? 1800 : 500))); k = r.text.indexOf(key, k + 1); n++; }
  }
  for (const js of ['/assets/front/moment/js/gd_common.js', '/assets/common/js/common.js', '/assets/front/moment/js/gd_ui.js']) {
    const a = await raw(AR('2026', 'https://www.koreagoldx.co.kr' + js));
    const hits = [...a.text.matchAll(/[^\n]*(?:csrf|ajaxSetup|X-CSRF|beforeSend)[^\n]*/gi)].map((m) => m[0].trim());
    console.log(`  ${js} → ${a.status} · ${hits.length}줄`); hits.slice(0, 20).forEach((h) => console.log('     ' + h.slice(0, 300)));
  }
}
