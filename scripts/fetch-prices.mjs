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

import { writeFile, mkdir, readFile, readdir, unlink } from 'node:fs/promises';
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

/*
 * 투자자별만 받는 모드. 종가·거래량은 장 마감 직후에 오지만 투자자별 순매수는
 * 저녁에야 올라온다(실측: 16:23·17:33 에는 없고 23:33 에는 있었다). 그래서 저녁에
 * 한 번 더 도는데, 그때 300종목의 일별 시세를 다시 받을 이유가 없다 — 요청이
 * 절반으로 줄고, 이미 받아 둔 종가를 건드리지 않는다.
 */
const INVESTOR_ONLY = process.argv.includes('--investor-only');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ──────────────────── 멈춘 시세 파일 정리 ──────────────────── */
/*
 * 시세 파일이 갱신되지 않고 남는 길이 둘 있었다.
 *
 *  1. 종목 목록(universe.json)에서 빠진 종목 — 수집기는 목록만 받으므로 파일만 남는다.
 *     그런데 index.json 은 폴더의 파일로 만들어서 화면에는 계속 '실데이터' 로 보인다.
 *     (069500 KODEX 200 이 2026-09-04 에서 석 달 멈춰 있었다.)
 *  2. 상장폐지된 종목 — 네이버가 정리매매 끝날까지의 시세를 계속 돌려주므로 받기는
 *     '성공' 한다. 날짜만 더 늘지 않는다. (046070 코다코, 2026-09-18 정리매매 마지막 날.)
 *
 * 전체 수집 때 둘 다 걸러 지운다. 기준일은 가장 많은 파일이 끝나는 날(최빈값)이다 —
 * 가장 늦은 날로 잡으면 이상한 파일 하나에 끌려간다. 걸러낼 것이 너무 많으면(전체의
 * 5% 넘게) 원천이 이상한 것이므로 아무것도 지우지 않는다.
 */
export const STALE_DAYS = 14;          // 기준일보다 이만큼(달력일) 넘게 뒤처지면 멈춘 것
export const PRUNE_MAX_RATIO = 0.05;

export function findPrunable(stocks, universeCodes, { maxLagDays = STALE_DAYS, maxRatio = PRUNE_MAX_RATIO } = {}) {
  const uni = new Set(universeCodes);
  const ends = new Map();
  for (const s of stocks) if (s && s.to) ends.set(s.to, (ends.get(s.to) || 0) + 1);
  let ref = null, best = 0;
  for (const [d, n] of ends) if (n > best || (n === best && d > ref)) { ref = d; best = n; }
  const refMs = ref ? Date.parse(ref + 'T00:00:00Z') : NaN;

  const orphans = [], stale = [];
  for (const s of stocks) {
    if (!s || !s.code) continue;
    if (!uni.has(s.code)) { orphans.push(s); continue; }
    const t = Date.parse(String(s.to) + 'T00:00:00Z');
    if (Number.isFinite(refMs) && Number.isFinite(t) && refMs - t > maxLagDays * 864e5) stale.push(s);
  }
  const total = orphans.length + stale.length;
  const skipped = total > 0 && total > Math.max(1, stocks.length * maxRatio);
  return { ref, orphans, stale, skipped };
}

/**
 * 투자자별 순매수를 남겨 둘 거래일 수. 네이버가 한 번에 주는 것은 10일뿐이라,
 * 날마다 받아 이어 붙이며 이만큼까지 쌓는다(20일 누적 순위에 쓴다).
 */
const INVESTOR_DAYS = 60;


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
  for (const r of rows) {
    if (!Array.isArray(r) || r.length < 5) continue;
    const d = String(r[0]);
    if (!/^\d{8}$/.test(d)) continue; // 헤더 행
    const px = Number(r[4]);
    if (!Number.isFinite(px) || px <= 0) continue;
    dates.push(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`);
    close.push(px);
    /*
     * 일곱 번째 칸(외국인소진율)은 쓰지 않는다. 같은 날짜인데 전 거래일 값이
     * 들어 있는 것을 실측으로 확인했다 — 2026-09-21 삼성전자 46.46(= 09-18 값),
     * 대한광통신 7.9(= 09-18 값). 외국인 자료는 아래 trend 에서 따로 받는다.
     */
    /*
     * 거래량은 0 이 정상값일 수 있다(거래정지·정리매매). 빠진 칸만 0 으로 채우고
     * 그 날을 버리지는 않는다 — 버리면 종가와 길이가 어긋난다.
     */
    const vol = Number(r[5]);
    volume.push(Number.isFinite(vol) && vol > 0 ? Math.round(vol) : 0);
  }
  return { dates, close, volume };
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

/* ──────────────────── 투자자별 순매수 (외국인·기관·개인) ──────────────────── */
/*
 * 일별 시세의 소진율 칸은 하루 늦게 채워진다. 여기는 그날 저녁에 그날 것을 준다.
 * 한 줄에 외국인·기관·개인 순매수 주수와 그날의 외국인 보유율이 함께 온다.
 * (확인한 내용은 scripts/probe-foreign.mjs 주석에 적어 두었다.)
 */

const TREND_ENDPOINT = (code) => `https://m.stock.naver.com/api/stock/${code}/trend`;

/** '+4,080,410' → 4080410 · '-2,502,204' → -2502204 · '' → null */
function num(v) {
  if (v === null || v === undefined) return null;
  const n = Number(String(v).replace(/[,%\s]/g, ''));
  return Number.isFinite(n) ? n : null;
}

/**
 * 응답은 최신순 배열이다. 오래된 순으로 뒤집어 돌려준다 — 저장해 둔 다른 배열
 * (날짜·종가·거래량)이 모두 오래된 순이라 섞이면 그래프가 뒤집힌다.
 */
function parseTrend(json) {
  const rows = Array.isArray(json) ? json.slice() : [];
  const out = { dates: [], foreign: [], organ: [], individual: [], ratio: [] };
  for (const r of rows.reverse()) {
    const d = String(r.bizdate || '');
    if (!/^\d{8}$/.test(d)) continue;
    out.dates.push(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`);
    out.foreign.push(num(r.foreignerPureBuyQuant));
    out.organ.push(num(r.organPureBuyQuant));
    out.individual.push(num(r.individualPureBuyQuant));
    out.ratio.push(num(r.foreignerHoldRatio));
  }
  return out;
}

async function fetchTrend(code, attempt = 1) {
  try {
    const res = await fetch(TREND_ENDPOINT(code), {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
        Referer: `https://m.stock.naver.com/domestic/stock/${code}/trend`,
      },
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return parseTrend(await res.json());
  } catch (e) {
    if (attempt < 3) {
      await sleep(1000 * attempt);
      return fetchTrend(code, attempt + 1);
    }
    throw e;
  }
}

/**
 * 받아 둔 것과 새로 받은 것을 날짜로 합친다. 한 번에 열흘치만 오므로 날마다
 * 이어 붙여야 20일 누적을 낼 수 있다. 같은 날짜는 새 값이 이긴다 — 장 마감
 * 직후 값이 나중에 정정되는 일이 있기 때문이다.
 */
export function mergeInvestor(prev, fresh, keep = INVESTOR_DAYS) {
  const by = new Map();
  const put = (src) => {
    if (!src || !Array.isArray(src.dates)) return;
    src.dates.forEach((d, i) => {
      by.set(d, {
        foreign: src.foreign ? src.foreign[i] ?? null : null,
        organ: src.organ ? src.organ[i] ?? null : null,
        individual: src.individual ? src.individual[i] ?? null : null,
        ratio: src.ratio ? src.ratio[i] ?? null : null,
      });
    });
  };
  put(prev);
  put(fresh);
  const dates = [...by.keys()].sort().slice(-keep);
  return {
    note: '투자자별 순매수(주). 네이버 모바일 trend. ratio 는 그날의 외국인 보유율(%).',
    dates,
    foreign: dates.map((d) => by.get(d).foreign),
    organ: dates.map((d) => by.get(d).organ),
    individual: dates.map((d) => by.get(d).individual),
    ratio: dates.map((d) => by.get(d).ratio),
  };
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

  console.log(INVESTOR_ONLY
    ? `투자자별만 수집 — ${targets.length}종목 (종가는 건드리지 않습니다)\n`
    : `시세 수집 시작 — ${targets.length}종목 · ${START} ~ ${END}\n`);

  const ok = [];
  const failed = [];
  let trendFailed = 0;

  for (const s of targets) {
    process.stdout.write(`  ${s.code} ${s.name.padEnd(12, ' ')} `);
    try {
      if (INVESTOR_ONLY) {
        /*
         * 이미 받아 둔 파일에 투자자별만 덧댄다. 파일이 없으면 받을 바탕이
         * 없으므로 건너뛴다 — 여기서 새로 만들면 종가 없는 반쪽 파일이 생긴다.
         */
        const dest2 = path.join(PRICES, `${s.code}.json`);
        let cur = null;
        try { cur = JSON.parse(await readFile(dest2, 'utf8')); }
        catch { console.log('⏭ 시세 파일이 없어 건너뜁니다'); continue; }
        const merged = mergeInvestor(cur.investor || null, await fetchTrend(s.code));
        const before = JSON.stringify(cur.investor || null);
        if (JSON.stringify(merged) !== before) {
          await writeFile(dest2, JSON.stringify({ ...cur, investor: merged }), 'utf8');
          console.log(`✅ 투자자별 ${merged.dates.length}일 (~${merged.dates[merged.dates.length - 1]})`);
        } else {
          console.log('· 그대로');
        }
        ok.push({ code: s.code, name: s.name, market: s.market || '', sector: s.sector || '',
          days: (cur.dates || []).length, from: (cur.dates || [])[0], to: (cur.dates || [])[(cur.dates || []).length - 1] });
        await sleep(DELAY_MS);
        continue;
      }

      const { dates, close, volume } = await fetchOne(s.code);

      /*
       * 투자자별 순매수는 받아 둔 것에 이어 붙인다. 한 번에 열흘치만 오므로
       * 덮어쓰면 20일 누적을 영영 낼 수 없다. 이 요청이 실패해도 시세 수집까지
       * 망치지는 않는다 — 있던 것을 그대로 두고 넘어간다.
       */
      const dest = path.join(PRICES, `${s.code}.json`);
      let prevInvestor = null;
      try { prevInvestor = (JSON.parse(await readFile(dest, 'utf8')) || {}).investor || null; }
      catch { /* 처음 받는 종목 */ }
      let investor = prevInvestor;
      let trendNote = '';
      try {
        investor = mergeInvestor(prevInvestor, await fetchTrend(s.code));
      } catch (e) {
        trendNote = ` · 투자자별 실패(${e.message})`;
        trendFailed++;
      }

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
        ...(investor ? { investor } : {}),
      };
      await writeFile(dest, JSON.stringify(out), 'utf8');
      ok.push({ code: s.code, name: s.name, market: s.market || '', sector: s.sector || '', days: dates.length, from: dates[0], to: dates[dates.length - 1] });
      const inv = investor && investor.dates.length ? `투자자별 ${investor.dates.length}일` : '투자자별 없음';
      console.log(`✅ ${dates.length}일 (${dates[0]} ~ ${dates[dates.length - 1]}) · ${inv}${trendNote}`);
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

  // 전체 수집 때만 — 일부만 받을 때(--codes)는 목록 밖 종목을 일부러 받은 것일 수 있다
  if (!ONLY && !INVESTOR_ONLY) {
    const { ref, orphans, stale, skipped } = findPrunable(stocks, universe.stocks.map((s) => s.code));
    if (skipped) {
      console.warn(`\n⚠ 멈춘 파일로 보이는 것이 ${orphans.length + stale.length}개 — 너무 많아 지우지 않습니다 (기준일 ${ref})`);
    } else if (orphans.length + stale.length) {
      const drop = new Set();
      for (const [why, list] of [['종목 목록에 없음', orphans], [`${STALE_DAYS}일 넘게 시세가 없음(상장폐지·거래정지)`, stale]]) {
        for (const g of list) {
          await unlink(path.join(PRICES, `${g.code}.json`)).catch(() => {});
          drop.add(g.code);
          console.log(`🗑 ${g.code} ${g.name} — ${why}, 마지막 ${g.to} (기준일 ${ref})`);
        }
      }
      stocks.splice(0, stocks.length, ...stocks.filter((s) => !drop.has(s.code)));
      files.splice(0, files.length, ...files.filter((f) => !drop.has(f.replace(/\.json$/, ''))));
    }
  }

  if (!INVESTOR_ONLY) await writeFile(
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

  console.log(`성공 ${ok.length} / 실패 ${failed.length} · index.json 총 ${stocks.length}종목`
    + (trendFailed ? ` · 투자자별을 못 받은 종목 ${trendFailed}` : ''));
  if (failed.length) {
    console.log('\n실패 목록:');
    for (const f of failed) console.log(`  ${f.code} ${f.name} — ${f.reason}`);
  }
  // 일부 실패는 정상(상장폐지·코드 변경 등)이므로 전부 실패했을 때만 오류 종료
  if (ok.length === 0 && targets.length > 0) process.exit(1);
}

/*
 * 이 파일을 import 하면(테스트가 mergeInvestor 를 쓴다) 수집이 통째로 시작되던
 * 것을 막는다. 다른 스크립트와 같은 방식이다 — 직접 실행했을 때만 돈다.
 */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
