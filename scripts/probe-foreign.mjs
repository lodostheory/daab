#!/usr/bin/env node
/*
 * probe-foreign.mjs — 외국인 순매매를 '그날 저녁에' 볼 수 있는 곳이 있는가
 *
 * 지금 쓰는 일별 시세(siseJson)의 외국인소진율은 하루 늦게 채워진다. 그날 칸에는
 * 전날 값이 그대로 들어 있다가 다음 날 진짜 값으로 바뀐다(실측: 수집일 298/298
 * 종목이 전날과 같은 값, 그 앞 나흘은 3~10%). 그래서 화면의 외국인 순위는 늘
 * 전 거래일 기준이다.
 *
 * 당일 저녁에 보려면 다른 출처가 있어야 한다. 이 스크립트는 후보들을 실제로
 * 불러 보고 '오늘 날짜 줄이 있는가' 만 본다. 추측으로 붙이지 않기 위해서다.
 *
 * 네이버는 이 앱을 돌리는 컨테이너에서 막혀 있으므로 GitHub 러너에서 돌린다.
 *   .github/workflows/probe-foreign.yml → Actions 에서 Run workflow
 *
 * 사용법: node scripts/probe-foreign.mjs [--code 005930]
 *
 * ── 2026-09-21 23:33 KST 에 러너에서 받아 본 결과 ──────────────────────────
 *
 *   m.stock.naver.com/api/stock/<코드>/trend   ✅ 당일치가 있다
 *     JSON 배열 10일치. 한 줄에 bizdate · foreignerPureBuyQuant(외국인 순매수 주수) ·
 *     foreignerHoldRatio(그날 소진율) · organPureBuyQuant(기관) ·
 *     individualPureBuyQuant(개인) · closePrice · accumulatedTradingVolume.
 *     종목당 3.4KB · 1초.
 *
 *     삼성전자 20260921 → 외국인 +4,080,410주 · 소진율 46.53%
 *     대한광통신 20260921 → 외국인 -2,502,204주 · 소진율 6.29%
 *
 *   api.finance.naver.com/siseJson.naver (지금 쓰는 것)  ❌ 소진율만 하루 늦다
 *     같은 날 같은 종목인데 소진율이 다르다. siseJson 이 준 값은 전 거래일 것이다.
 *       삼성전자 20260921 → 46.46  (= trend 의 20260918 값)
 *       대한광통신 20260921 → 7.9  (= trend 의 20260918 값 7.90%)
 *     종가·거래량은 당일치가 맞다. 소진율 칸만 하루 밀린다.
 *
 *   finance.naver.com/item/frgn.naver (HTML)  ❌ 표가 비어 온다
 *     HTTP 200 에 138KB 를 주지만 일자 줄이 0개다. 화면을 뒤에 그리는 듯하다.
 *
 *   m.stock.naver.com/api/stock/<코드>/foreign  ❌ HTTP 404
 *
 * 그래서 당일 외국인 순매매를 쓰려면 trend 를 종목마다 한 번 더 부르면 된다.
 * 300종목이면 수집에 3~5분이 더 든다. 소진율 변화(%p) 대신 순매수 주수를 바로
 * 쓸 수 있어, 금액으로 바꿔 적어도 지어낸 값이 되지 않는다.
 */

const arg = (n, d = null) => {
  const i = process.argv.indexOf('--' + n);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const CODE = arg('code', '005930');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

/** 한국 날짜 */
const kstDate = (ms = Date.now()) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10);

async function get(url, referer) {
  const t0 = Date.now();
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, ...(referer ? { Referer: referer } : {}) } });
    const buf = Buffer.from(await res.arrayBuffer());
    const ctype = res.headers.get('content-type') || '';
    // 네이버 금융 HTML 은 EUC-KR 이다. 그대로 읽으면 한글이 깨져 표를 못 찾는다.
    const charset = /charset=([\w-]+)/i.exec(ctype);
    const enc = (charset && charset[1].toLowerCase()) || (/\.naver/.test(url) && !/api\./.test(url) ? 'euc-kr' : 'utf-8');
    let text;
    try { text = new TextDecoder(enc).decode(buf); }
    catch { text = buf.toString('utf8'); }
    return { ok: res.ok, status: res.status, ctype, enc, text, ms: Date.now() - t0, bytes: buf.length };
  } catch (e) {
    return { ok: false, status: 0, err: e.message, ms: Date.now() - t0 };
  }
}

/** frgn.naver 의 일별 표를 뜯는다. 열: 날짜·종가·전일비·등락률·거래량·기관·외국인순매매·보유주수·보유율 */
function parseFrgn(html) {
  const rows = [];
  // 날짜 칸(2026.09.21)이 있는 <tr> 만 본다
  for (const m of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const tds = [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)]
      .map((t) => t[1].replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim());
    if (tds.length >= 9 && /^\d{4}\.\d{2}\.\d{2}$/.test(tds[0])) rows.push(tds);
  }
  return rows;
}

const CANDIDATES = [
  {
    name: '외국인·기관 페이지 (HTML)',
    url: `https://finance.naver.com/item/frgn.naver?code=${CODE}&page=1`,
    referer: `https://finance.naver.com/item/main.naver?code=${CODE}`,
    kind: 'html',
  },
  {
    name: '모바일 투자자별 매매동향 (JSON)',
    url: `https://m.stock.naver.com/api/stock/${CODE}/trend`,
    referer: `https://m.stock.naver.com/domestic/stock/${CODE}/trend`,
    kind: 'json',
  },
  {
    name: '모바일 외국인 보유 (JSON)',
    url: `https://m.stock.naver.com/api/stock/${CODE}/foreign`,
    referer: `https://m.stock.naver.com/domestic/stock/${CODE}/total`,
    kind: 'json',
  },
  {
    name: '지금 쓰는 일별 시세 (siseJson)',
    url: `https://api.finance.naver.com/siseJson.naver?symbol=${CODE}&requestType=1`
      + `&startTime=${kstDate().replace(/-/g, '')}&endTime=${kstDate().replace(/-/g, '')}&timeframe=day`,
    referer: `https://finance.naver.com/item/main.naver?code=${CODE}`,
    kind: 'text',
  },
];

async function main() {
  const today = kstDate();
  console.log(`종목 ${CODE} · 한국 시각 ${new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ')}`);
  console.log(`오늘 날짜: ${today} (${today.replace(/-/g, '.')})\n`);

  for (const c of CANDIDATES) {
    console.log('─'.repeat(70));
    console.log(`▶ ${c.name}`);
    console.log(`  ${c.url}`);
    const r = await get(c.url, c.referer);
    if (!r.ok) {
      console.log(`  ✗ 실패 — ${r.err || 'HTTP ' + r.status} (${r.ms}ms)\n`);
      continue;
    }
    console.log(`  ✓ HTTP ${r.status} · ${r.ctype} · ${r.bytes}바이트 · ${r.ms}ms · ${r.enc} 로 읽음`);

    if (c.kind === 'html') {
      const rows = parseFrgn(r.text);
      console.log(`  표에서 찾은 일자 줄: ${rows.length}개`);
      for (const row of rows.slice(0, 4)) {
        console.log(`    ${row[0]} | 종가 ${row[1]} | 거래량 ${row[4]} | 기관 ${row[5]} | 외국인순매매 ${row[6]} | 보유주수 ${row[7]} | 보유율 ${row[8]}`);
      }
      const hasToday = rows.some((x) => x[0] === today.replace(/-/g, '.'));
      console.log(`  → 오늘(${today}) 줄이 있는가: ${hasToday ? '있다 ✅' : '없다 ❌'}`);
      if (rows.length && !hasToday) console.log(`     (가장 최근 줄: ${rows[0][0]})`);
    } else if (c.kind === 'json') {
      let j = null;
      try { j = JSON.parse(r.text); } catch { /* JSON 이 아님 */ }
      if (!j) {
        console.log(`  JSON 이 아님 — 앞부분: ${r.text.slice(0, 200).replace(/\s+/g, ' ')}`);
      } else {
        const s = JSON.stringify(j);
        console.log(`  키: ${Array.isArray(j) ? `배열 ${j.length}개` : Object.keys(j).join(', ')}`);
        console.log(`  앞부분: ${s.slice(0, 500)}`);
        console.log(`  → 오늘 날짜(${today.replace(/-/g, '')}) 가 응답에 있는가: ${s.includes(today.replace(/-/g, '')) || s.includes(today) ? '있다 ✅' : '없다 ❌'}`);
      }
    } else {
      console.log(`  응답: ${r.text.trim().slice(0, 300).replace(/\s+/g, ' ')}`);
      console.log(`  → 오늘 날짜가 있는가: ${r.text.includes(today.replace(/-/g, '')) ? '있다 ✅' : '없다 ❌'}`);
    }
    console.log();
    await new Promise((r2) => setTimeout(r2, 400));
  }
  console.log('─'.repeat(70));
  console.log('판단 기준: 외국인 순매매 줄에 오늘 날짜가 있고, 그 값이 0 이 아니어야 당일 저녁에 쓸 수 있다.');
}

main().catch((e) => { console.error('실패:', e); process.exit(1); });
