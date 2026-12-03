#!/usr/bin/env node
/*
 * probe-index.mjs — 코스피·코스닥 지수는 네이버 어디서 어떤 모양으로 오는가
 * 네이버는 이 앱을 만드는 컨테이너에서 막혀 있어 러너에서 본다. 커밋하지 않는다.
 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const CAND = [
  ['https://polling.finance.naver.com/api/realtime/domestic/index/KOSPI', 'https://finance.naver.com/'],
  ['https://polling.finance.naver.com/api/realtime/domestic/index/KOSPI,KOSDAQ', 'https://finance.naver.com/'],
  ['https://m.stock.naver.com/api/index/KOSPI/basic', 'https://m.stock.naver.com/domestic/index/KOSPI/total'],
  ['https://m.stock.naver.com/api/index/KOSDAQ/basic', 'https://m.stock.naver.com/domestic/index/KOSDAQ/total'],
  ['https://api.stock.naver.com/index/KOSPI/basic', 'https://m.stock.naver.com/'],
  ['https://m.stock.naver.com/front-api/marketIndex/domesticIndex', 'https://m.stock.naver.com/'],
];
for (const [url, ref] of CAND) {
  console.log('\n' + '═'.repeat(70) + '\n▶ ' + url);
  const t0 = Date.now();
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: ref } });
    const t = await r.text();
    console.log(`  → ${r.status} · ${r.headers.get('content-type')} · ${t.length}자 · ${Date.now() - t0}ms`);
    console.log('@@BODY@@' + t.slice(0, 4000) + '@@END@@');
  } catch (e) { console.log('  ✗ ' + (e.cause && e.cause.message || e.message)); }
}
