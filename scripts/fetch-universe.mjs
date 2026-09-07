#!/usr/bin/env node
/*
 * fetch-universe.mjs — 종목 유니버스(고를 수 있는 종목 목록) 수집기
 *
 * 네이버 금융의 시가총액 순 목록에서 KOSPI·KOSDAQ 상위 종목을 받아
 * dokkaebi/data/universe.json 을 만든다. 외부 패키지 없이 Node 18+ 내장 fetch만 쓴다.
 *
 *   GET https://m.stock.naver.com/api/stocks/marketValue/{KOSPI|KOSDAQ}?page=N&pageSize=100
 *   → { "stocks": [ { itemCode, stockName, stockEndType, marketValue,
 *                     stockExchangeType: { name: "KOSPI" }, ... } ] }
 *
 * 왜 손으로 적지 않는가: 200개 넘는 종목코드를 기억에 의존해 적으면 반드시
 * 틀린 코드가 섞인다. 틀린 코드는 조용히 '데모(가상) 데이터'로 떨어져
 * 그럴듯한 가짜 백테스트 결과를 낸다. 목록은 받아온다.
 *
 * 사용법
 *   node scripts/fetch-universe.mjs                      # KOSPI 200 + KOSDAQ 100
 *   node scripts/fetch-universe.mjs --kospi 300 --kosdaq 150
 *   node scripts/fetch-universe.mjs --dry-run            # 파일을 쓰지 않고 결과만 출력
 */

import { writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UNIVERSE = path.join(ROOT, 'dokkaebi', 'data', 'universe.json');

const arg = (name, fb = null) => {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fb;
};
const has = (name) => process.argv.includes('--' + name);

const N_KOSPI = Number(arg('kospi', '200'));
const N_KOSDAQ = Number(arg('kosdaq', '100'));
const DELAY_MS = Number(arg('delay', '300'));
const DRY = has('dry-run');

const PAGE_SIZE = 100;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 시가총액 문자열("15,784,952" 억원 단위)을 숫자로 */
const capOf = (s) => Number(String(s ?? '').replace(/[^\d]/g, '')) || 0;

async function fetchMarket(market, want) {
  const out = [];
  // ETF·ETN 을 걸러낸 뒤 개수를 세므로, want 를 채울 때까지 페이지를 더 넘긴다.
  // 걸러내기 전 기준으로 페이지 수를 정하면 요청한 개수보다 적게 나온다.
  const MAX_PAGES = Math.ceil(want / PAGE_SIZE) + 5;
  for (let page = 1; page <= MAX_PAGES && out.length < want; page++) {
    const url = `https://m.stock.naver.com/api/stocks/marketValue/${market}?page=${page}&pageSize=${PAGE_SIZE}`;
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Referer: `https://m.stock.naver.com/domestic/capitalization/${market}` },
    });
    if (!res.ok) throw new Error(`${market} p${page} HTTP ${res.status}`);
    const json = await res.json();
    const rows = json.stocks || [];
    if (!rows.length) break;

    for (const r of rows) {
      const code = String(r.itemCode || '');
      // ETF·ETN·리츠 등은 개별종목이 아니므로 제외한다. 이 앱은 개별주 전략이다.
      if (r.stockEndType !== 'stock') continue;
      if (!/^\d{6}$/.test(code)) continue;
      out.push({
        code,
        name: String(r.stockName || code).trim(),
        market: (r.stockExchangeType && r.stockExchangeType.name) || market,
        cap: capOf(r.marketValue),
      });
    }
    process.stdout.write(`  ${market} ${page}페이지 — 누적 ${out.length}/${want}종목\n`);
    if (out.length < want) await sleep(DELAY_MS);
  }
  if (out.length < want) {
    console.log(`  ⚠ ${market}: ${want}종목을 요청했으나 ${out.length}종목만 받았습니다 (목록이 그만큼뿐).`);
  }
  return out.slice(0, want);
}

async function main() {
  console.log(`유니버스 수집: KOSPI ${N_KOSPI} + KOSDAQ ${N_KOSDAQ}${DRY ? ' (dry-run)' : ''}\n`);

  const kospi = await fetchMarket('KOSPI', N_KOSPI);
  await sleep(DELAY_MS);
  const kosdaq = await fetchMarket('KOSDAQ', N_KOSDAQ);

  // 기존 업종(sector) 은 이 응답에 없다. 손으로 넣어 둔 값을 잃지 않도록 코드로 이어붙인다.
  let prevSector = new Map();
  let prevCount = 0;
  try {
    const prev = JSON.parse(await readFile(UNIVERSE, 'utf8'));
    prevCount = (prev.stocks || []).length;
    for (const s of prev.stocks || []) if (s.sector) prevSector.set(s.code, s.sector);
  } catch { /* 처음 만드는 경우 */ }

  const seen = new Set();
  const stocks = [];
  for (const s of [...kospi, ...kosdaq]) {
    if (seen.has(s.code)) continue;
    seen.add(s.code);
    stocks.push({ code: s.code, name: s.name, market: s.market, sector: prevSector.get(s.code) || '' });
  }

  const dropped = [...prevSector.keys()].filter((c) => !seen.has(c));

  console.log(`\n총 ${stocks.length}종목 (이전 ${prevCount}종목)`);
  console.log(`  KOSPI ${stocks.filter((s) => s.market === 'KOSPI').length} · KOSDAQ ${stocks.filter((s) => s.market === 'KOSDAQ').length}`);
  console.log(`  업종 정보 있음 ${stocks.filter((s) => s.sector).length} / 없음 ${stocks.filter((s) => !s.sector).length}`);
  console.log(`  앞 10종목: ${stocks.slice(0, 10).map((s) => `${s.name}(${s.code})`).join(', ')}`);
  if (dropped.length) {
    console.log(`  ⚠ 이전에 있었으나 이번 상위 목록에 없는 종목 ${dropped.length}개: ${dropped.join(', ')}`);
    console.log('    (시세 파일은 그대로 남으므로 코드로 직접 넣으면 계속 쓸 수 있습니다)');
  }

  if (DRY) { console.log('\ndry-run — 파일을 쓰지 않았습니다.'); return; }

  await writeFile(UNIVERSE, JSON.stringify({
    updated: new Date().toISOString().slice(0, 10),
    note: '종목 유니버스. scripts/fetch-universe.mjs 가 네이버 시가총액 순 목록에서 만듭니다. '
      + 'scripts/fetch-prices.mjs 가 이 목록의 시세를 내려받아 data/prices/ 에 저장합니다. '
      + '여기 없는 종목도 앱에서 6자리 코드로 직접 추가할 수 있습니다(단 시세가 없으면 데모 데이터로 계산됩니다).',
    stocks,
  }, null, 2) + '\n', 'utf8');
  console.log(`\n✅ ${path.relative(ROOT, UNIVERSE)} 저장`);
}

main().catch((e) => { console.error('실패:', e.message); process.exit(1); });
