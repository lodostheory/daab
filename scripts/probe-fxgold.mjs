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

/* ── 금: '매매기준가' 를 채우는 코드와 국제거래기준시세 페이지 ── */
const AR = (ts, u) => `http://web.archive.org/web/${ts}id_/${u}`;
line('보관본 첫 화면 — todaypricetime / main_market_standard 를 채우는 코드');
{
  const r = await raw(AR('20260611124303', 'https://www.koreagoldx.co.kr/'));
  const scripts = [...r.text.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  for (const sc of scripts) {
    for (const key of ['todaypricetime', 'main_market_standard', 'mainCompare', 'api/main/chart']) {
      let k = sc.indexOf(key);
      while (k >= 0) { console.log(`── «${key}» 주변\n` + sc.slice(Math.max(0, k - 2500), k + 2500)); k = sc.indexOf(key, k + 5000); }
    }
  }
}
line('보관본 /price/global (국제거래기준시세) — 본문과 스크립트');
{
  const r = await raw(AR('20251110222738', 'https://koreagoldx.co.kr/price/global'));
  const b0 = r.text.indexOf('<body');
  const body = r.text.slice(b0).replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<svg[\s\S]*?<\/svg>/gi, '').replace(/\n\s*\n+/g, '\n');
  // 머리·꼬리(메뉴·푸터)는 건너뛰고 본문 가운데를 보인다
  const c = Math.max(body.indexOf('국제'), 0);
  console.log(body.slice(Math.max(0, c - 1500), c + 9000));
  const scripts = [...r.text.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).filter((x) => /ajax|url\s*:|fetch|api\//i.test(x));
  for (const sc of scripts) console.log('── 인라인 스크립트 (' + sc.length + '자)\n' + sc.slice(0, 9000));
}
line('보관본 /api/main/chart 응답 모양');
{
  const r = await raw(AR('20251013085003', 'https://www.koreagoldx.co.kr/api/main/chart'));
  let j = null; try { j = JSON.parse(r.text); } catch {}
  const shape = (o, d = 0) => Array.isArray(o) ? `[${o.length}] ` + (o.length ? shape(o[0], d + 1) : '') : (o && typeof o === 'object') ? '{' + Object.keys(o).map((k) => k + ':' + (d < 3 ? shape(o[k], d + 1) : '…')).join(', ') + '}' : typeof o;
  console.log(j ? shape(j) : r.text.slice(0, 1500));
}
line('CDX — 보관된 api 주소 전체');
for (const q of ['koreagoldx.co.kr/*', 'www.koreagoldx.co.kr/*']) {
  const r = await raw(`http://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(q)}&output=json&limit=400&filter=mimetype:application/json&collapse=urlkey`);
  console.log(`  ${q} → ${r.status}\n` + r.text.slice(0, 6000));
}
