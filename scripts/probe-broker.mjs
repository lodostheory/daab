/*
 * probe-broker.mjs — 증권사 개발자 창구가 실제로 열려 있는지 확인하는 일회성 진단
 *
 * 자동주문은 실제로 돈이 나가는 기능이다. "KB증권은 API 가 있다/없다" 를
 * 기억에 의존해 말하면 안 되므로, 주소가 살아 있는지와 무엇을 안내하는지를
 * 러너에서 직접 확인한다. 여기서는 페이지 존재 여부와 제목만 본다.
 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

const URLS = [
  ['KB증권 대표',            'https://www.kbsec.com/'],
  ['KB증권 openapi(추정)',   'https://openapi.kbsec.com/'],
  ['KB증권 apiportal(추정)', 'https://apiportal.kbsec.com/'],
  ['KB증권 developers(추정)','https://developers.kbsec.com/'],
  ['한국투자 apiportal',     'https://apiportal.koreainvestment.com/'],
  ['한국투자 openapi',       'https://openapi.koreainvestment.com/'],
  ['키움 openapi',           'https://openapi.kiwoom.com/'],
  ['LS증권 openapi',         'https://openapi.ls-sec.co.kr/'],
];

const title = (html) => (html.match(/<title[^>]*>([^<]{1,120})</i) || [, ''])[1].trim();

console.log(`실행 시각(UTC) ${new Date().toISOString()}\n`);
for (const [label, url] of URLS) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
    const buf = Buffer.from(await res.arrayBuffer());
    const ct = res.headers.get('content-type') || '';
    const enc = /euc-kr/i.test(ct) ? 'euc-kr' : 'utf-8';
    const html = new TextDecoder(enc).decode(buf);
    console.log(`${label.padEnd(22)} ${String(res.status).padEnd(4)} ${res.url}`);
    console.log(`${' '.repeat(22)} 제목: ${title(html) || '(없음)'}`);
  } catch (e) {
    console.log(`${label.padEnd(22)} ✗    ${url}`);
    console.log(`${' '.repeat(22)} ${e.message}`);
  }
}
