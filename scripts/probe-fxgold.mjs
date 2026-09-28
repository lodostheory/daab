#!/usr/bin/env node
/*
 * probe-fxgold.mjs — 환율(한국무역보험공사)·금시세(한국금거래소) 페이지가 무엇을 주는가
 *
 * 두 곳 모두 이 앱을 만드는 컨테이너에서는 막혀 있어 응답을 볼 수 없다.
 * 추측으로 뜯지 않으려고 GitHub 러너에서 한 번 받아 보고, 표와 스크립트,
 * 데이터를 부르는 주소를 로그로 남긴다. 아무것도 커밋하지 않는다.
 *
 * 사용법: node scripts/probe-fxgold.mjs [추가로 받아 볼 주소...]
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

const TARGETS = [
  { name: '무역보험공사 환율정보', url: 'https://www.ksure.or.kr/rh-fx/cntnts/i-504/web.do', keys: ['USD', '미국', '매매기준', '고시', '전신환', '송금'] },
  { name: '한국금거래소 첫 화면', url: 'https://www.koreagoldx.co.kr/', keys: ['국제', '매매기준', '기준가', '온스', 'oz', '환율', 'price', 'ajax', 'fetch(', '.json', 'api'] },
  ...process.argv.slice(2).map((u) => ({ name: '추가', url: u, keys: ['국제', '매매기준', 'USD', '금'] })),
];

async function get(url) {
  const t0 = Date.now();
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'ko-KR,ko;q=0.9' }, redirect: 'follow' });
    const buf = Buffer.from(await res.arrayBuffer());
    const ctype = res.headers.get('content-type') || '';
    const m = /charset=([\w-]+)/i.exec(ctype) || /<meta[^>]+charset=["']?([\w-]+)/i.exec(buf.toString('latin1').slice(0, 4000));
    const enc = (m && m[1].toLowerCase()) || 'utf-8';
    let text;
    try { text = new TextDecoder(enc).decode(buf); } catch { text = buf.toString('utf8'); }
    return { ok: res.ok, status: res.status, finalUrl: res.url, ctype, enc, text, ms: Date.now() - t0, bytes: buf.length };
  } catch (e) {
    return { ok: false, status: 0, err: String(e && (e.cause && e.cause.message || e.message)), ms: Date.now() - t0 };
  }
}

const strip = (h) => h.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
  .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

function tables(html) {
  const out = [];
  for (const t of html.matchAll(/<table[\s\S]*?<\/table>/gi)) {
    const rows = [...t[0].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) =>
      [...r[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => strip(c[1])));
    const cap = /<caption[^>]*>([\s\S]*?)<\/caption>/i.exec(t[0]);
    out.push({ caption: cap ? strip(cap[1]) : '', rows });
  }
  return out;
}

if (process.env.PROBE_ALL) for (const t of TARGETS) { console.log(t.url); }
/* ── 5차: 인포맥스 값을 HTTP 로 받아 보기 · 금거래소 구조는 웹 아카이브로 ─────── */
const EI = 'https://ksureapi.einfomax.co.kr';
const PAGE = EI + '/v2/datafeed/ksure/exchange1.html';
const PAIRS = ['CURR@USDKRW@KEB', 'CURR@USDJPY@KEB', 'CURR@EURUSD@KEB', 'CURR@USDCNY@KEB', 'CURR@JPYKRW@KEB', 'CURR@EURKRW@KEB', 'CURR@CNYKRW@KEB'];
let cookie = '';
const eh = (extra = {}) => ({ 'User-Agent': UA, Referer: PAGE, Origin: EI, 'Accept-Language': 'ko-KR,ko;q=0.9', ...(cookie ? { Cookie: cookie } : {}), ...extra });
async function req(url, opt = {}) {
  const t0 = Date.now();
  try {
    const res = await fetch(url, { ...opt, headers: eh(opt.headers) });
    const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    if (sc.length) cookie = [...new Set([...cookie.split('; ').filter(Boolean), ...sc.map((c) => c.split(';')[0])])].join('; ');
    const text = await res.text();
    return { status: res.status, ctype: res.headers.get('content-type'), text, ms: Date.now() - t0 };
  } catch (e) { return { status: 0, text: String(e && (e.cause && e.cause.message || e.message)), ms: Date.now() - t0 }; }
}
console.log('\n' + '═'.repeat(78) + '\n▶ /requestsubject (HTTP POST) 전문');
{
  const body = PAIRS.map((p) => 'param%5B%5D=' + encodeURIComponent(p)).join('&');
  const r = await req(EI + '/requestsubject', { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' } });
  console.log(`  → ${r.status} · ${r.ctype} · ${r.ms}ms · ${r.text.length}자\n@@FIXTURE-FX@@` + r.text + '@@END@@');
  // Origin·Referer 없이도 되는가 (워커에서 부를 때를 가정)
  const bare = await fetch(EI + '/requestsubject', { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' } });
  console.log(`  머리말 없이 → ${bare.status} · ${(await bare.text()).length}자`);
}
console.log('\n' + '═'.repeat(78) + '\n▶ 금거래소 보관본 — /api/main 을 부르는 스크립트와 응답');
{
  const snap = 'http://web.archive.org/web/20260611124303id_/https://www.koreagoldx.co.kr/';
  const r = await raw(snap, { 'User-Agent': UA });
  const scripts = [...r.text.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  for (const sc of scripts.filter((x) => /api\/main|매매기준|spot|global/i.test(x))) console.log('── 인라인 스크립트 (' + sc.length + '자)\n' + sc.slice(0, 12000));
  // 국제시세 영역의 HTML 뼈대
  const k = r.text.indexOf('LIVE SPOT');
  if (k >= 0) console.log('\n── LIVE SPOT 영역\n' + r.text.slice(k - 600, k + 5000));
  const k2 = r.text.indexOf('매매기준가');
  if (k2 >= 0) console.log('\n── 매매기준가 영역\n' + r.text.slice(k2 - 3000, k2 + 1500));
}
for (const q of ['koreagoldx.co.kr/api/*', 'www.koreagoldx.co.kr/api/*', 'm.koreagoldx.co.kr/api/*', 'koreagoldx.co.kr/price/*', 'm.koreagoldx.co.kr/price/*']) {
  const r = await raw(`http://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(q)}&output=json&limit=40&filter=statuscode:200&collapse=urlkey`, { 'User-Agent': UA });
  console.log(`\n  CDX ${q} → ${r.status}\n` + r.text.slice(0, 4000));
  let rows = [];
  try { rows = JSON.parse(r.text).slice(1); } catch {}
  for (const row of rows.filter((x) => /api\/main|global/.test(x[2])).slice(0, 4)) {
    const u = `http://web.archive.org/web/${row[1]}id_/${row[2]}`;
    const a = await raw(u, { 'User-Agent': UA });
    console.log(`\n  보관 응답 ${u} → ${a.status} · ${a.text.length}자\n` + a.text.slice(0, 6000));
  }
}
