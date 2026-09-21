#!/usr/bin/env node
/*
 * fetch-prices.mjs — 한국 개별종목 일별 시세 수집기
 *
 * 네이버 금융의 차트용 공개 엔드포인트에서 일봉(수정주가 종가·거래량)을 받아
 * dokkaebi/data/prices/<code>.json 과 dokkaebi/data/index.json 을 만든다.
 * 외부 패키지 없이 Node 18+ 내장 fetch만 사용한다.
 *
 * 사용법
 *   node scripts/fetch-prices.mjs                       # universe.json 전 종목
 *   node scripts/fetch-prices.mjs --codes 005930,000660 # 특정 종목만
 *   node scripts/fetch-prices.mjs --start 20180101      # 시작일 지정
 *
 * 주의: 배당은 반영되지 않은 '가격수익률' 기준이다.
 *
 * 고가·저가는 일부러 저장하지 않는다. 화면의 이평선과 지지/저항이 모두 종가
 * 기준이라 섞어 쓰면 차트에 보이는 어떤 점과도 맞지 않는 선이 생기고,
 * 300종목 기준 8MB 가까이 불어난다.
 */

import { writeFile, mkdir, readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'dokkaebi', 'data');
const PRICES = path.join(DATA, 'prices');

/*
 * '언제 받았나' 는 한국 날짜로 적는다. 한국 종목의 한국 장 마감분을 받는 것이라
 * UTC 로 적으면 16:30 KST 수집이 전날로 기록되는 때가 생기고(UTC 로는 07:30 이지만
 * 늦게 떠서 자정을 넘기면 하루가 어긋난다), 화면의 '실데이터 (날짜)' 배지도
 * 하루 뒤처져 보인다. 워크플로가 '오늘 것을 이미 받았는가' 를 견주는 값도 이것이다.
 */
const todayKST = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

/* ────────────────────────── 인자 파싱 ────────────────────────── */

function arg(name, fallback = null) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const START = arg('start', '20180101');
// 끝 날짜도 한국 날짜다. UTC 로 잡으면 00:30 KST 에 돌 때 그날이 빠진다.
const END = arg('end', todayKST().replace(/-/g, ''));
const ONLY = arg('codes', null);
const DELAY_MS = Number(arg('delay', '350'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 외국인소진율을 남겨 둘 거래일 수. 순위(1일·5일·20일 변화)에 필요한 만큼만. */
const FOREIGN_DAYS = 60;


/* ────────────────────────── 시세 조회 ────────────────────────── */

const ENDPOINT = (code, start, end) =>
  `https://api.finance.naver.com/siseJson.naver?symbol=${code}&requestType=1` +
  `&startTime=${start}&endTime=${end}&timeframe=day`;

/**
 * 응답은 작은따옴표를 쓰는 JS 배열 리터럴 형태라 그대로 JSON.parse 할 수 없다.
 *   [['날짜','시가','고가','저가','종가','거래량','외국인소진율'],
 *    ['20240102', 79600, 79800, 78200, 79600, 17142000, 54.29], ...]
 */
function parseSiseJson(text) {
  const json = text
    .replace(/'/g, '"')
    .replace(/,\s*\]/g, ']')
    .trim();
  let rows;
  try {
    rows = JSON.parse(json);
  } catch (e) {
    throw new Error('응답 파싱 실패: ' + text.slice(0, 120));
  }
  const dates = [];
  const close = [];
  const volume = [];
  const foreign = [];
  for (const r of rows) {
    if (!Array.isArray(r) || r.length < 5) continue;
    const d = String(r[0]);
    if (!/^\d{8}$/.test(d)) continue; // 헤더 행
    const px = Number(r[4]);
    if (!Number.isFinite(px) || px <= 0) continue;
    dates.push(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`);
    close.push(px);
    /*
     * 일곱 번째 칸이 외국인소진율(%)이다 — 외국인 보유주식수 ÷ 상장주식수.
     * 매매 자체가 아니라 '들고 있는 비율' 이라 없는 날도 있고(응답에 칸이 아예
     * 없거나 빈 값), 그럴 때 0 으로 채우면 '외국인이 다 팔았다' 가 된다. null 로 둔다.
     */
    const fr = r.length > 6 ? Number(r[6]) : NaN;
    foreign.push(Number.isFinite(fr) && fr >= 0 ? fr : null);
    /*
     * 거래량은 0 이 정상값일 수 있다(거래정지·정리매매). 빠진 칸만 0 으로 채우고
     * 그 날을 버리지는 않는다 — 버리면 종가와 길이가 어긋난다.
     */
    const vol = Number(r[5]);
    volume.push(Number.isFinite(vol) && vol > 0 ? Math.round(vol) : 0);
  }
  return { dates, close, volume, foreign };
}

async function fetchOne(code, attempt = 1) {
  const url = ENDPOINT(code, START, END);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; dokkaebi-rebalancer/1.0)',
        Referer: `https://finance.naver.com/item/main.naver?code=${code}`,
      },
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const parsed = parseSiseJson(await res.text());
    if (parsed.dates.length < 30) throw new Error(`데이터 ${parsed.dates.length}행뿐`);
    return parsed;
  } catch (e) {
    if (attempt < 3) {
      await sleep(1000 * attempt);
      return fetchOne(code, attempt + 1);
    }
    throw e;
  }
}

/* ────────────────────────────── 실행 ────────────────────────────── */

async function main() {
  await mkdir(PRICES, { recursive: true });

  const uniPath = path.join(DATA, 'universe.json');
  const universe = JSON.parse(await readFile(uniPath, 'utf8'));
  const byCode = new Map(universe.stocks.map((s) => [s.code, s]));

  let targets;
  if (ONLY) {
    targets = ONLY.split(',').map((c) => c.trim()).filter(Boolean)
      .map((c) => byCode.get(c) || { code: c, name: c, market: '', sector: '' });
  } else {
    targets = universe.stocks;
  }

  console.log(`시세 수집 시작 — ${targets.length}종목 · ${START} ~ ${END}\n`);

  const ok = [];
  const failed = [];

  for (const s of targets) {
    process.stdout.write(`  ${s.code} ${s.name.padEnd(12, ' ')} `);
    try {
      const { dates, close, volume, foreign } = await fetchOne(s.code);
      const out = {
        code: s.code,
        name: s.name,
        market: s.market || '',
        sector: s.sector || '',
        source: 'naver',
        note: '일별 종가(수정주가)와 거래량(주). 배당 미반영.',
        updated: todayKST(),
        dates,
        close,
        volume,
        /*
         * 외국인소진율은 최근치만 남긴다. 순위는 '어제와 견주어 얼마나 늘었나' 를
         * 보는 것이라 몇 년치가 필요 없고, 전 구간을 넣으면 종목마다 12KB 씩,
         * 300종목이면 3.7MB 가 매일 통째로 다시 커밋된다.
         * dates 를 같이 적어 두는 것은 종가 배열과 길이가 달라 짝이 어긋나기
         * 쉽기 때문이다 — 스스로 말하는 편이 영리한 계산보다 안전하다.
         */
        foreign: {
          note: '외국인소진율(%) = 외국인 보유주식수 ÷ 상장주식수. 매매가 아니라 보유 비율이다.',
          dates: dates.slice(-FOREIGN_DAYS),
          ratio: foreign.slice(-FOREIGN_DAYS),
        },
      };
      await writeFile(path.join(PRICES, `${s.code}.json`), JSON.stringify(out), 'utf8');
      ok.push({ code: s.code, name: s.name, market: s.market || '', sector: s.sector || '', days: dates.length, from: dates[0], to: dates[dates.length - 1] });
      console.log(`✅ ${dates.length}일 (${dates[0]} ~ ${dates[dates.length - 1]})`);
    } catch (e) {
      failed.push({ code: s.code, name: s.name, reason: e.message });
      console.log(`❌ ${e.message}`);
    }
    await sleep(DELAY_MS);
  }

  // 부분 수집(--codes)이어도 index.json 은 실제 저장된 파일 기준으로 다시 만든다
  const files = existsSync(PRICES) ? (await readdir(PRICES)).filter((f) => f.endsWith('.json')) : [];
  const stocks = [];
  for (const f of files) {
    try {
      const j = JSON.parse(await readFile(path.join(PRICES, f), 'utf8'));
      stocks.push({
        code: j.code, name: j.name, market: j.market, sector: j.sector,
        days: j.dates.length, from: j.dates[0], to: j.dates[j.dates.length - 1],
        updated: j.updated,
      });
    } catch { /* 손상 파일 무시 */ }
  }
  stocks.sort((a, b) => a.code.localeCompare(b.code));

  await writeFile(
    path.join(DATA, 'index.json'),
    JSON.stringify({
      updated: todayKST(),
      /*
       * 날짜만으로는 '오늘 장 마감 뒤에 받았는가' 를 알 수 없다. 개장 전에 한 번
       * 돌면 updated 는 오늘이 되지만 손에 든 것은 어제 종가다. 그 상태로 오후
       * 수집을 건너뛰면 그날 종가가 통째로 빠진다. 시각까지 적어 둔다
       * (scripts/should-collect.mjs 가 이 값을 본다).
       */
      updatedAt: new Date().toISOString(),
      source: 'naver finance (siseJson)',
      count: stocks.length,
      stocks,
    }, null, 1),
    'utf8'
  );

  /*
   * 시세를 못 받은 종목이 유니버스에 남아 있으면, 앱이 그 종목을 조용히
   * 데모(가상) 데이터로 계산한다. 화면에 '데모' 칩이 붙긴 하지만 고를 수
   * 있는 목록에 남아 있는 것 자체가 함정이므로 목록에서 뺀다.
   * (해외 상장 Reg.S 종목처럼 siseJson 에 일봉이 없는 경우가 있다.)
   */
  const have = new Set(stocks.map((s) => s.code));
  try {
    const uniPathAfter = path.join(DATA, 'universe.json');
    const uni = JSON.parse(await readFile(uniPathAfter, 'utf8'));
    const before = (uni.stocks || []).length;
    const kept = (uni.stocks || []).filter((s) => have.has(s.code));
    if (kept.length !== before) {
      const gone = (uni.stocks || []).filter((s) => !have.has(s.code));
      uni.stocks = kept;
      await writeFile(uniPathAfter, JSON.stringify(uni, null, 2) + '\n', 'utf8');
      console.log(`\n시세를 받지 못해 목록에서 제외: ${gone.length}종목`);
      for (const g of gone) console.log(`  ${g.code} ${g.name}`);
    }
  } catch { /* 유니버스가 없으면 넘어간다 */ }

  console.log(`\n${'─'.repeat(50)}`);
  /*
   * 같은 자료로 거래량 순위 파일도 만들어 둔다. 화면이 300개 파일을 따로 받지
   * 않고 이 하나만 받게 하려는 것이라, 시세를 갱신할 때 같이 갱신해야 한다.
   */
  try {
    const { buildVolumeFile, writeVolumeFile } = await import('./build-volume.mjs');
    const series = [];
    for (const f of files) {
      try { series.push(JSON.parse(await readFile(path.join(PRICES, f), 'utf8'))); }
      catch { /* 손상 파일 무시 */ }
    }
    /*
     * 파일 내용은 build-volume.mjs 가 만든다. 예전에 여기서 따로 조립했다가
     * 새로 생긴 칸(withForeign)이 빠져, 화면이 '외국인 자료가 없다' 고 말하는
     * 일이 있었다. 한 곳에서만 만든다.
     */
    const { file } = buildVolumeFile(series);
    // 내용이 같으면 건드리지 않는다 (generatedAt 만 달라 커밋이 쌓이는 것을 막는다)
    const wrote = await writeVolumeFile(path.join(DATA, 'volume.json'), file);
    if (!wrote) console.log('volume.json — 내용이 같아 그대로 둡니다');
    console.log(`volume.json — 기준일 ${file.date} · ${file.count}종목`
      + ` · 외국인소진율 ${file.withForeign}종목${file.foreignDate ? ` (기준 ${file.foreignDate})` : ''}`);
  } catch (e) {
    // 순위 파일이 없다고 시세 갱신까지 실패로 만들지는 않는다. 화면은 그 사실을 말한다.
    console.warn('volume.json 생성 실패:', e.message);
  }

  console.log(`성공 ${ok.length} / 실패 ${failed.length} · index.json 총 ${stocks.length}종목`);
  if (failed.length) {
    console.log('\n실패 목록:');
    for (const f of failed) console.log(`  ${f.code} ${f.name} — ${f.reason}`);
  }
  // 일부 실패는 정상(상장폐지·코드 변경 등)이므로 전부 실패했을 때만 오류 종료
  if (ok.length === 0 && targets.length > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
