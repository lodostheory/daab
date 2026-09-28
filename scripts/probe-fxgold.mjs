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

/* ── 3차: 무역보험공사 표의 실제 출처(연합인포맥스 iframe) ───────────────── */
console.log('\n' + '═'.repeat(78) + '\n▶ 연합인포맥스 iframe');
const EI = 'https://ksureapi.einfomax.co.kr/v2/datafeed/ksure/';
const eiHeaders = { 'User-Agent': UA, Referer: 'https://www.ksure.or.kr/rh-fx/cntnts/i-504/web.do', 'Accept-Language': 'ko-KR,ko;q=0.9' };
const scriptsSeen = new Set();
{
  const r = await raw(EI + 'exchange1.html', eiHeaders);
  // 스크립트·스타일을 빼고 본문 뼈대만
  const body = r.text.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/\n\s*\n/g, '\n');
  console.log(`\n  exchange1.html → ${r.status} · ${r.text.length}자\n` + body.slice(0, 9000));
  for (const m of r.text.matchAll(/<script[^>]*src=["']([^"']+)/gi)) scriptsSeen.add(new URL(m[1], EI + 'exchange1.html').href);
}
console.log('\n  [registCurr 와 주소 문자열을 찾는다]');
for (const js of scriptsSeen) {
  if (/highstock|exporting|jquery-ui|jqGrid|jquery-?\d|jquery\.min/i.test(js)) continue;
  const r = await raw(js, eiHeaders);
  const hits = [...r.text.matchAll(/[^\n]*(?:registCurr|WebSocket|io\(|io\.connect|wss?:\/\/|https?:\/\/|\.do\b|\.json|\.jsp|ajax|getJSON|\$\.get|\$\.post|url\s*:)[^\n]*/gi)].map((m) => m[0].trim());
  console.log(`\n  ${js} → ${r.status} ${r.text.length}자 · 걸린 줄 ${hits.length}`);
  hits.slice(0, 60).forEach((h) => console.log('     ' + h.slice(0, 300)));
  const k = r.text.indexOf('function registCurr');
  if (k >= 0) console.log('\n  ── registCurr 본문\n' + r.text.slice(Math.max(0, k - 2500), k + 5000));
}
