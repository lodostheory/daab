/*
 * probe-realtime.mjs — 네이버 장중 시세 응답의 실제 형태를 확인하는 일회성 진단 도구
 *
 * 개발 환경에서는 네이버가 막혀 있어 응답을 볼 수 없다. GitHub Actions 러너는
 * 실제로 접근할 수 있으므로, 후보 엔드포인트를 모두 두드려 보고 응답 원문을
 * 로그에 남긴다. 이 출력을 보고 worker.js 의 parseRealtime 을 맞춘다.
 *
 * 실행:  node scripts/probe-realtime.mjs [종목코드...]
 */

const codes = process.argv.slice(2).filter((s) => /^\d{6}$/.test(s));
const [A, B] = codes.length ? codes : ['005930', '000660'];

const UA_BOT = 'Mozilla/5.0 (compatible; dokkaebi-rebalancer/1.0)';
const UA_BROWSER =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

const CANDIDATES = [
  ['polling: 여러 종목 (현재 worker 가 쓰는 것)',
   `https://polling.finance.naver.com/api/realtime/domestic/stock/${A},${B}`, { 'User-Agent': UA_BOT, Referer: 'https://finance.naver.com/' }],
  ['polling: 여러 종목 + 브라우저 UA',
   `https://polling.finance.naver.com/api/realtime/domestic/stock/${A},${B}`, { 'User-Agent': UA_BROWSER, Referer: 'https://finance.naver.com/' }],
  ['polling: 한 종목',
   `https://polling.finance.naver.com/api/realtime/domestic/stock/${A}`, { 'User-Agent': UA_BROWSER, Referer: 'https://finance.naver.com/' }],
  ['polling: 구형 query 형식',
   `https://polling.finance.naver.com/api/realtime?query=SERVICE_ITEM:${A}`, { 'User-Agent': UA_BROWSER, Referer: 'https://finance.naver.com/' }],
  ['m.stock basic',
   `https://m.stock.naver.com/api/stock/${A}/basic`, { 'User-Agent': UA_BROWSER, Referer: `https://m.stock.naver.com/domestic/stock/${A}/total` }],
  ['api.stock basic',
   `https://api.stock.naver.com/stock/${A}/basic`, { 'User-Agent': UA_BROWSER, Referer: `https://m.stock.naver.com/domestic/stock/${A}/total` }],
  ['api.stock integration',
   `https://api.stock.naver.com/stock/${A}/integration`, { 'User-Agent': UA_BROWSER, Referer: `https://m.stock.naver.com/domestic/stock/${A}/total` }],
  ['siseJson 일봉 (현재 폴백 — 되는 것이 확인된 경로)',
   `https://api.finance.naver.com/siseJson.naver?symbol=${A}&requestType=1&startTime=20260101&endTime=20261231&timeframe=day`,
   { 'User-Agent': UA_BOT, Referer: `https://finance.naver.com/item/main.naver?code=${A}` }],
];

console.log(`실행 시각(UTC) ${new Date().toISOString()}`);
console.log(`서울 시각      ${new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'full', timeStyle: 'medium' }).format(new Date())}`);
console.log(`대상 종목      ${A}, ${B}\n`);

for (const [label, url, headers] of CANDIDATES) {
  console.log('═'.repeat(78));
  console.log(label);
  console.log(url);
  try {
    const res = await fetch(url, { headers });
    const text = await res.text();
    console.log(`  status       ${res.status} ${res.statusText}`);
    console.log(`  content-type ${res.headers.get('content-type')}`);
    console.log(`  length       ${text.length}`);
    // 일봉은 길기만 하고 형태를 이미 알고 있으니 앞뒤만 본다
    const body = text.length > 2500 ? text.slice(0, 1200) + '\n  …중략…\n' + text.slice(-600) : text;
    console.log('  ── 응답 원문 ──');
    console.log(body.split('\n').map((l) => '  ' + l).join('\n'));
  } catch (e) {
    console.log(`  ✗ 실패: ${e.message}`);
  }
  console.log();
}
