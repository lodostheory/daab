#!/usr/bin/env node
/*
 * probe-navergold.mjs — 네이버 '국제 금' 시세는 어디서 어떤 모양으로 오는가
 *
 * 한국금거래소가 Cloudflare 워커의 접속까지 막아(403) 네이버로 바꾼다. 네이버는
 * 이 앱을 만드는 컨테이너에서 막혀 있어 러너에서 후보 주소를 받아 보고 정한다.
 * 아무것도 커밋하지 않는다.
 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
async function get(url, referer) {
  const t0 = Date.now();
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'ko-KR,ko;q=0.9', ...(referer ? { Referer: referer } : {}) } });
    const buf = Buffer.from(await res.arrayBuffer());
    const ct = res.headers.get('content-type') || '';
    const cs = (/charset=([\w-]+)/i.exec(ct) || [])[1] || (/finance\.naver\.com\/marketindex/.test(url) ? 'euc-kr' : 'utf-8');
    let text; try { text = new TextDecoder(cs.toLowerCase()).decode(buf); } catch { text = buf.toString('utf8'); }
    return { status: res.status, ct, text, ms: Date.now() - t0 };
  } catch (e) { return { status: 0, text: String(e && (e.cause && e.cause.message || e.message)), ms: Date.now() - t0 }; }
}
const M = 'https://m.stock.naver.com';
const CAND = [
  [M + '/front-api/marketIndex/productDetail?category=metals&reutersCode=GCcv1', M + '/marketindex/metals/GCcv1'],
  [M + '/front-api/marketIndex/prices?category=metals&reutersCode=GCcv1&page=1&pageSize=5', M + '/marketindex/metals/GCcv1'],
  ['https://api.stock.naver.com/marketindex/metals/GCcv1', M + '/marketindex/metals/GCcv1'],
  ['https://api.stock.naver.com/marketindex/metals/GCcv1/prices?page=1&pageSize=5', M + '/marketindex/metals/GCcv1'],
  [M + '/front-api/marketIndex/metals', M + '/marketindex'],
  ['https://polling.finance.naver.com/api/realtime/marketindex/metals/GCcv1', 'https://finance.naver.com/'],
  ['https://finance.naver.com/marketindex/worldDailyQuote.naver?marketindexCd=CMDT_GC&fdtc=2&page=1', 'https://finance.naver.com/marketindex/'],
  ['https://finance.naver.com/marketindex/worldGoldDetail.naver?marketindexCd=CMDT_GC&fdtc=2', 'https://finance.naver.com/marketindex/'],
];
for (const [url, ref] of CAND) {
  console.log('\n' + '═'.repeat(78) + '\n▶ ' + url);
  const r = await get(url, ref);
  console.log(`  → ${r.status} · ${r.ct} · ${r.text.length}자 · ${r.ms}ms`);
  if (r.status !== 200) { console.log('  ' + r.text.slice(0, 300).replace(/\s+/g, ' ')); continue; }
  if (/json/.test(r.ct) || /^\s*[\[{]/.test(r.text)) console.log('@@JSON@@' + r.text.slice(0, 6000) + '@@END@@');
  else {
    const body = r.text.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '');
    const rows = [...body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => [...m[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => c[1].replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim())).filter((x) => x.length);
    console.log(`  표 줄 ${rows.length}`); rows.slice(0, 12).forEach((x) => console.log('   | ' + x.join(' | ')));
    const k = body.indexOf('국제 금'); if (k >= 0) console.log(body.slice(k - 300, k + 1500).replace(/\s+/g, ' '));
  }
  await new Promise((s) => setTimeout(s, 300));
}
