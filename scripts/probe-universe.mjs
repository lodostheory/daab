/*
 * probe-universe.mjs — 종목 목록(시가총액 순) 엔드포인트 확인용 일회성 진단
 *
 * 유니버스를 손으로 적으면 종목코드를 틀리기 쉽다. 실제 목록을 받아오려면
 * 어느 주소가 무슨 형태로 응답하는지부터 알아야 하는데, 개발 환경에서는
 * 네이버가 막혀 있어 볼 수 없다. 러너에서 대신 두드려 로그에 남긴다.
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const H = (referer) => ({ 'User-Agent': UA, Referer: referer });

const M = 'https://m.stock.naver.com/domestic/capitalization/KOSPI';
const CANDIDATES = [
  ['m.stock marketValue KOSPI (5개)',
   'https://m.stock.naver.com/api/stocks/marketValue/KOSPI?page=1&pageSize=5', H(M)],
  ['m.stock marketValue KOSDAQ (5개)',
   'https://m.stock.naver.com/api/stocks/marketValue/KOSDAQ?page=1&pageSize=5', H(M)],
  ['m.stock marketValue KOSPI (pageSize=100 상한 확인)',
   'https://m.stock.naver.com/api/stocks/marketValue/KOSPI?page=1&pageSize=100', H(M)],
  ['api.stock exchange KOSPI marketValue',
   'https://api.stock.naver.com/stock/exchange/KOSPI/marketValue?page=1&pageSize=5', H(M)],
  ['m.stock 업종/시세 목록 (KOSPI 2페이지)',
   'https://m.stock.naver.com/api/stocks/marketValue/KOSPI?page=2&pageSize=5', H(M)],
  ['finance.naver 시가총액 HTML (EUC-KR)',
   'https://finance.naver.com/sise/sise_market_sum.naver?sosok=0&page=1', H('https://finance.naver.com/')],
];

console.log(`실행 시각(UTC) ${new Date().toISOString()}\n`);

for (const [label, url, headers] of CANDIDATES) {
  console.log('═'.repeat(78));
  console.log(label);
  console.log(url);
  try {
    const res = await fetch(url, { headers });
    const buf = Buffer.from(await res.arrayBuffer());
    const ct = res.headers.get('content-type') || '';
    // HTML 은 EUC-KR 이라 그대로 찍으면 깨진다. 종목코드만 뽑아 본다.
    const isHtml = /html/.test(ct);
    const text = isHtml ? new TextDecoder('euc-kr').decode(buf) : buf.toString('utf8');
    console.log(`  status       ${res.status}`);
    console.log(`  content-type ${ct}`);
    console.log(`  length       ${text.length}`);
    if (isHtml) {
      const codes = [...text.matchAll(/code=(\d{6})/g)].map((m) => m[1]);
      const names = [...text.matchAll(/code=\d{6}">([^<]{1,20})</g)].map((m) => m[1].trim());
      console.log(`  추출된 종목코드 ${new Set(codes).size}개, 이름 ${names.length}개`);
      console.log('  앞 10개:', names.slice(0, 10).map((n, i) => `${n}(${[...new Set(codes)][i]})`).join(', '));
    } else {
      console.log('  ── 응답 원문(앞 1800자) ──');
      console.log(text.slice(0, 1800).split('\n').map((l) => '  ' + l).join('\n'));
    }
  } catch (e) {
    console.log(`  ✗ 실패: ${e.message}`);
  }
  console.log();
}
