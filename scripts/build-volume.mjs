#!/usr/bin/env node
/*
 * build-volume.mjs — 거래량 순위 파일(dokkaebi/data/volume.json)을 만든다
 *
 * KRX 정보데이터시스템을 직접 부르지 않는다. 이미 매 거래일 받아 두는 일별
 * 시세(dokkaebi/data/prices/*.json)에 거래량이 들어 있으므로, 그것으로 순위를
 * 낸다. 새 바깥 의존이 없고 화면이 파일 하나만 받으면 된다는 점이 크다 —
 * 300개 파일을 브라우저에서 따로 받게 하면 탭을 열 때마다 300번을 부른다.
 *
 * 기준일은 '가장 많은 종목이 가지고 있는 마지막 날짜'다. 종목마다 마지막
 * 날짜가 다를 수 있는데(상장폐지·거래정지·수집 실패), 그런 종목의 옛 거래량을
 * 오늘 것인 양 같은 표에 세우면 순위가 통째로 거짓이 된다. 기준일에 값이 없는
 * 종목은 아예 뺀다.
 *
 * 사용법
 *   node scripts/build-volume.mjs
 */

import { readFile, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { volumeStats } from '../dokkaebi/indicators.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'dokkaebi', 'data');
const PRICES = path.join(DATA, 'prices');

/** 평소 대비 배수를 낼 때 볼 기간(거래일). 화면의 추세 차트와 같은 값이다. */
const BASE_PERIOD = 20;

/**
 * 외국인소진율의 기준일 값과 1·5·20거래일 전 대비 변화(%p)를 낸다.
 *
 * 소진율은 '외국인이 들고 있는 비율' 이지 매매 자체가 아니다. 늘었다는 것은
 * 외국인이 순매수했다는 뜻으로 읽히지만, 유상증자·자사주 소각처럼 상장주식수가
 * 바뀌어도 움직인다. 그래서 %p 로만 적고 주수·금액으로 환산하지 않는다 —
 * 소진율은 소수 둘째 자리까지라, 주식수가 60억 주인 종목은 0.01%p 가 60만 주다.
 * 그 눈금으로 금액을 만들면 수백억 원대 오차를 진짜 숫자인 양 보여 주게 된다.
 *
 * 견줄 자리의 값이 없으면(그날 소진율이 안 온 경우) 0 이 아니라 null 이다.
 */
export function foreignChange(f, date, spans = [1, 5, 20]) {
  const out = { fr: null };
  for (const n of spans) out['frD' + n] = null;
  if (!f || !Array.isArray(f.dates) || !Array.isArray(f.ratio)) return out;
  const i = f.dates.lastIndexOf(date);
  if (i < 0) return out;
  const now = f.ratio[i];
  if (!Number.isFinite(now)) return out;
  out.fr = Math.round(now * 100) / 100;
  for (const n of spans) {
    const prev = i - n >= 0 ? f.ratio[i - n] : undefined;
    if (!Number.isFinite(prev)) continue;
    out['frD' + n] = Math.round((now - prev) * 100) / 100;
  }
  return out;
}

export function buildVolume(series) {
  // 기준일 — 가장 많은 종목이 가지고 있는 마지막 날짜
  const lastDays = {};
  for (const s of series) {
    const d = s.dates && s.dates[s.dates.length - 1];
    if (d) lastDays[d] = (lastDays[d] || 0) + 1;
  }
  const date = Object.keys(lastDays).sort((a, b) => lastDays[b] - lastDays[a] || b.localeCompare(a))[0];
  if (!date) return { date: '', stocks: [] };

  const stocks = [];
  let skipped = 0;
  for (const s of series) {
    const i = s.dates ? s.dates.lastIndexOf(date) : -1;
    if (i < 0) { skipped++; continue; }
    const volume = Number(s.volume && s.volume[i]);
    const close = Number(s.close && s.close[i]);
    // 거래정지(0)나 값이 없는 종목은 순위에 세우지 않는다. 0 을 '가장 적은
    // 거래량'으로 줄 세우면 표 끝이 거래정지 종목으로 채워진다.
    if (!(volume > 0) || !(close > 0)) { skipped++; continue; }

    /*
     * 평소 대비 몇 배인가. 기준(중앙값)은 기준일까지의 자료로만 잡는다 —
     * 뒤에 오는 날을 섞으면 그날 시점에는 알 수 없던 값으로 비교하게 된다.
     */
    const v = volumeStats(s.volume.slice(0, i + 1), { period: BASE_PERIOD });
    const prev = i > 0 ? Number(s.close[i - 1]) : 0;

    stocks.push({
      code: s.code,
      name: s.name || s.code,
      market: s.market || '',
      sector: s.sector || '',
      close,
      // 전일 대비. 전날 종가가 없으면(첫 줄) 숫자를 지어내지 않고 null 로 둔다.
      change: prev > 0 ? close - prev : null,
      ratio: prev > 0 ? close / prev - 1 : null,
      volume,
      value: Math.round(close * volume),        // 거래대금(원)
      // 평소(직전 20거래일 중앙값) 대비 몇 배인가. 자료가 모자라면 null.
      volRatio: v.ratio === null ? null : Math.round(v.ratio * 100) / 100,
      volBase: v.base === null ? null : Math.round(v.base),
      // 외국인소진율(%)과 1·5·20거래일 전 대비 변화(%p)
      ...foreignChange(s.foreign, date),
    });
  }
  stocks.sort((a, b) => b.volume - a.volume);
  // 소진율이 몇 종목이나 붙었는지 — 화면이 '아직 자료가 없다' 를 말할 근거가 된다
  const withForeign = stocks.filter((s) => s.fr !== null).length;
  return { date, stocks, skipped, withForeign };
}

async function main() {
  if (!existsSync(PRICES)) {
    console.error('시세 폴더가 없습니다:', PRICES);
    process.exit(1);
  }
  const files = (await readdir(PRICES)).filter((f) => f.endsWith('.json'));
  const series = [];
  for (const f of files) {
    try { series.push(JSON.parse(await readFile(path.join(PRICES, f), 'utf8'))); }
    catch { /* 손상 파일 무시 */ }
  }

  const { date, stocks, skipped, withForeign } = buildVolume(series);
  const out = {
    date,
    generatedAt: new Date().toISOString(),
    source: '네이버 일별 시세(siseJson) — 저장소에 받아 둔 자료',
    count: stocks.length,
    basePeriod: BASE_PERIOD,
    withForeign,
    stocks,
  };
  await writeFile(path.join(DATA, 'volume.json'), JSON.stringify(out), 'utf8');
  console.log(`volume.json — 기준일 ${date} · ${stocks.length}종목`
    + (skipped ? ` (기준일 자료가 없어 뺀 종목 ${skipped})` : ''));
  console.log('상위 5:', stocks.slice(0, 5).map((s) => `${s.name} ${s.volume.toLocaleString()}주`).join(' · '));
  console.log(`외국인소진율이 붙은 종목: ${withForeign}/${stocks.length}`
    + (withForeign === 0 ? ' — 시세를 다시 받으면 채워집니다' : ''));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error('실패:', e.message); process.exit(1); });
}
