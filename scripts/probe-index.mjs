#!/usr/bin/env node
/*
 * probe-index.mjs — 코스피·코스닥 지수는 네이버 어디서 어떤 모양으로 오는가
 * 네이버는 이 앱을 만드는 컨테이너에서 막혀 있어 러너에서 본다. 커밋하지 않는다.
 *   .github/workflows/probe-index.yml → Actions 에서 Run workflow
 *
 * ── 2026-12-03 15:21 KST(장중) 러너에서 받아 본 결과 ──────────────────────────
 *   polling.finance.naver.com/api/realtime/domestic/index/KOSPI,KOSDAQ  ✅ 둘을 한 번에
 *     종목 폴링과 같은 모양(itemCode·closePrice·compareToPreviousPrice.code …).
 *     앱이 쓰는 것. 원문: scripts/fixtures/naver-index-KOSPI-KOSDAQ.json
 *   m.stock.naver.com/api/index/{KOSPI|KOSDAQ}/basic  ✅ 하나씩
 *   api.stock.naver.com/index/KOSPI/basic  ❌ 409
 *   m.stock.naver.com/front-api/marketIndex/domesticIndex  ❌ 404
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
// 배포된 워커가 내려 주는 것부터
{
  const r = await fetch('https://dokkaebi.lodostheory.workers.dev/api/index?t=' + Date.now(), { headers: { 'User-Agent': UA } }).catch((e) => ({ status: 0, text: async () => String(e) }));
  console.log('▶ 배포된 /api/index → ' + r.status + '\n  ' + (await r.text()).slice(0, 800));
}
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
