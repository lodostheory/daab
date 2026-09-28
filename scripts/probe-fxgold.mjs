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

for (const t of TARGETS) {
  console.log('\n' + '═'.repeat(78));
  console.log(`▶ ${t.name}\n  ${t.url}`);
  const r = await get(t.url);
  if (!r.ok) { console.log(`  ✗ ${r.err || 'HTTP ' + r.status} (${r.ms}ms)`); if (r.text) console.log(r.text.slice(0, 800)); continue; }
  console.log(`  ✓ HTTP ${r.status} · ${r.ctype} · ${r.bytes}B · ${r.ms}ms · ${r.enc} · 최종 ${r.finalUrl}`);

  const tbs = tables(r.text);
  console.log(`\n  [표 ${tbs.length}개]`);
  tbs.forEach((tb, i) => {
    console.log(`  ── 표 ${i + 1} · 캡션 "${tb.caption}" · ${tb.rows.length}줄`);
    tb.rows.slice(0, 40).forEach((row) => console.log('     | ' + row.join(' | ')));
  });

  const scripts = [...r.text.matchAll(/<script[^>]*src=["']([^"']+)["']/gi)].map((m) => m[1]);
  console.log(`\n  [외부 스크립트 ${scripts.length}개]`);
  scripts.forEach((s) => console.log('     ' + s));

  const urls = new Set();
  for (const m of r.text.matchAll(/["'`]((?:https?:)?\/?[\w\-./]*?(?:\.do|\.json|\.php|\.asp|\.jsp|\/api\/[\w\-./]*)(?:\?[^"'`\s]*)?)["'`]/gi)) urls.add(m[1]);
  console.log(`\n  [데이터 주소로 보이는 문자열 ${urls.size}개]`);
  [...urls].slice(0, 80).forEach((u) => console.log('     ' + u));

  const inline = [...r.text.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1].trim()).filter(Boolean);
  console.log(`\n  [인라인 스크립트 ${inline.length}개 — 데이터와 관련된 것만]`);
  inline.filter((s) => /ajax|fetch|url|price|gold|rate|환율|시세|\.do|\.json/i.test(s))
    .forEach((s, i) => console.log(`  ── #${i + 1} (${s.length}자)\n` + s.slice(0, 3000)));

  console.log('\n  [본문 텍스트 중 열쇠말 주변]');
  const body = strip(r.text);
  for (const k of t.keys) {
    let idx = body.indexOf(k), n = 0;
    while (idx >= 0 && n < 3) { console.log(`   «${k}» …${body.slice(Math.max(0, idx - 120), idx + 240)}…`); idx = body.indexOf(k, idx + k.length); n++; }
  }
  const frames = [...r.text.matchAll(/<(?:iframe|embed|object)[^>]*>/gi)].map((m) => m[0]);
  console.log(`\n  [iframe ${frames.length}개]`);
  frames.forEach((f) => console.log('     ' + f));
  // 본문 영역: 메뉴를 건너뛰고 '만족도' 앞까지
  const c0 = Math.max(r.text.lastIndexOf('<div id="contents"'), r.text.indexOf('id="container"'), r.text.indexOf('class="contents'));
  const c1 = r.text.indexOf('만족하십니까');
  if (c0 >= 0) console.log(`\n  [본문 영역 원문 ${c0}~${c1}]\n` + r.text.slice(c0, c1 > c0 ? Math.min(c1, c0 + 12000) : c0 + 12000));
  console.log('\n  [HTML 원문 중 열쇠말 주변]');
  for (const k of t.keys.slice(0, 4)) {
    const idx = r.text.indexOf(k);
    if (idx >= 0) console.log(`   «${k}»\n${r.text.slice(Math.max(0, idx - 600), idx + 1200)}\n`);
  }
}

/* ── 2차: 표를 채우는 스크립트와 금거래소 우회 ───────────────────────── */
const BROWSER = {
  'User-Agent': UA,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8',
  'Accept-Encoding': 'gzip, deflate, br',
  'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'none', 'Upgrade-Insecure-Requests': '1',
};
async function raw(url, headers = BROWSER) {
  try {
    const res = await fetch(url, { headers, redirect: 'follow' });
    const t = await res.text();
    return { status: res.status, ctype: res.headers.get('content-type'), server: res.headers.get('server'), text: t };
  } catch (e) { return { status: 0, text: String(e && (e.cause && e.cause.message || e.message)) }; }
}
console.log('\n' + '═'.repeat(78) + '\n▶ 무역보험공사 스크립트 속 데이터 주소');
for (const js of ['/asset/rh-fx/js/ui.js', '/asset/rh-fx/js/ajaxWrapper.js']) {
  const r = await raw('https://www.ksure.or.kr' + js, { 'User-Agent': UA });
  console.log(`  ${js} → ${r.status} ${r.text.length}자`);
  for (const m of r.text.matchAll(/[^\n]*(?:exch|rate|환율|\.do|url)[^\n]*/gi)) console.log('     ' + m[0].trim().slice(0, 220));
}
for (const u of ['https://www.ksure.or.kr/rh-fx/cntnts/i-768/web.do']) {
  const r = await raw(u);
  console.log(`\n  ${u} → ${r.status} ${r.text.length}자`);
  const c0 = r.text.indexOf('id="contents"'); const c1 = r.text.indexOf('만족하십니까');
  console.log(r.text.slice(c0 >= 0 ? c0 : 0, c1 > c0 ? Math.min(c1, c0 + 8000) : c0 + 8000));
  for (const m of r.text.matchAll(/<(?:iframe|embed)[^>]*>/gi)) console.log('   iframe: ' + m[0]);
}

console.log('\n' + '═'.repeat(78) + '\n▶ 한국금거래소 — 머리말을 브라우저처럼 갖춰 다시');
for (const u of ['https://www.koreagoldx.co.kr/', 'https://koreagoldx.co.kr/', 'http://www.koreagoldx.co.kr/',
  'https://www.koreagoldx.co.kr/robots.txt', 'https://m.koreagoldx.co.kr/']) {
  const r = await raw(u);
  console.log(`  ${u} → ${r.status} · ${r.ctype} · server ${r.server} · ${r.text.length}자`);
  if (r.status === 200) {
    console.log('   스크립트: ' + [...r.text.matchAll(/<script[^>]*src=["']([^"']+)/gi)].map((m) => m[1]).join(' '));
    const k = r.text.search(/국제|매매기준/);
    if (k >= 0) console.log(r.text.slice(Math.max(0, k - 1500), k + 2500));
    for (const m of r.text.matchAll(/["'`]([^"'`\s]*(?:api|\.json|\.php|ajax)[^"'`\s]*)["'`]/gi)) console.log('   주소: ' + m[1]);
  } else console.log('   ' + r.text.slice(0, 200).replace(/\s+/g, ' '));
}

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
console.log('\n' + '═'.repeat(78) + '\n▶ 인포맥스 exchange1_chart.js 전문');
{
  const r = await req(EI + '/v2/datafeed/ksure/js/exchange1_chart.js');
  console.log(r.text.slice(0, 9500));
}
console.log('\n' + '═'.repeat(78) + '\n▶ /requestsubject (HTTP POST)');
{
  const body = PAIRS.map((p) => 'param%5B%5D=' + encodeURIComponent(p)).join('&');
  const r = await req(EI + '/requestsubject', { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' } });
  console.log(`  → ${r.status} · ${r.ctype} · ${r.ms}ms\n` + r.text.slice(0, 3000));
}
console.log('\n' + '═'.repeat(78) + '\n▶ socket.io 폴링 (EIO=3)');
{
  const base = EI + '/socket.io/?EIO=3&transport=polling';
  const h = await req(base + '&t=' + Date.now());
  console.log(`  핸드셰이크 → ${h.status} · ${h.ctype}\n  ${h.text.slice(0, 400)}`);
  const m = /"sid":"([^"]+)"/.exec(h.text);
  if (m) {
    const sid = m[1];
    const pkt = '42' + JSON.stringify(['registCurr', PAIRS]);
    const post = await req(`${base}&sid=${sid}&t=${Date.now()}`, { method: 'POST', body: `${pkt.length}:${pkt}`, headers: { 'Content-Type': 'text/plain;charset=UTF-8' } });
    console.log(`  registCurr 보냄 → ${post.status} ${post.text.slice(0, 200)}`);
    for (let k = 0; k < 4; k++) {
      const g = await req(`${base}&sid=${sid}&t=${Date.now()}`);
      console.log(`  받기 #${k + 1} → ${g.status} · ${g.text.length}자 · ${g.ms}ms\n` + g.text.slice(0, 5000));
      if (/currList/.test(g.text) && k >= 1) break;
    }
  }
  // EIO=4 도 한 번
  const h4 = await req(EI + '/socket.io/?EIO=4&transport=polling&t=' + Date.now());
  console.log(`\n  EIO=4 핸드셰이크 → ${h4.status}  ${h4.text.slice(0, 300)}`);
}
console.log('\n' + '═'.repeat(78) + '\n▶ 금거래소 — 웹 아카이브');
for (const u of ['https://www.koreagoldx.co.kr/', 'https://m.koreagoldx.co.kr/price/global', 'https://www.koreagoldx.co.kr/price/global']) {
  const avail = await raw('https://archive.org/wayback/available?url=' + encodeURIComponent(u), { 'User-Agent': UA });
  console.log(`  ${u} 보관본 → ${avail.status} ${avail.text.slice(0, 400)}`);
  let snap = null;
  try { snap = JSON.parse(avail.text).archived_snapshots.closest; } catch {}
  if (!snap || !snap.url) continue;
  const id = snap.url.replace(/\/(https?:)/, 'id_/$1');   // 아카이브 머리글 없이 원문
  const r = await raw(id, { 'User-Agent': UA });
  console.log(`  원문 ${id} → ${r.status} · ${r.text.length}자`);
  console.log('   스크립트: ' + [...r.text.matchAll(/<script[^>]*src=["']([^"']+)/gi)].map((x) => x[1]).join('\n             '));
  for (const x of new Set([...r.text.matchAll(/["'`]([^"'`\s<>]*(?:\/api\/|\.json|ajax|\/price\/)[^"'`\s<>]*)["'`]/gi)].map((x) => x[1]))) console.log('   주소: ' + x);
  const body = strip(r.text);
  for (const k of ['국제', '매매기준', '기준가']) {
    let idx = body.indexOf(k), n = 0;
    while (idx >= 0 && n < 4) { console.log(`   «${k}» …${body.slice(Math.max(0, idx - 150), idx + 350)}…`); idx = body.indexOf(k, idx + k.length); n++; }
  }
  const k2 = r.text.indexOf('국제');
  if (k2 >= 0) console.log('\n   [원문 «국제» 주변]\n' + r.text.slice(Math.max(0, k2 - 1500), k2 + 3500));
}
