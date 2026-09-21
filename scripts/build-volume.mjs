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
 * 투자자별 순매수에서 기준일 값과 5·20거래일 누적을 낸다.
 *
 * 예전에는 일별 시세의 '외국인소진율' 변화(%p)로 냈다. 두 가지가 나빴다. 하나는
 * 소진율 칸이 하루 늦게 채워져 늘 전 거래일 순위였다는 것(같은 날짜인데 전날 값이
 * 들어 있었다). 다른 하나는 소진율이 매매가 아니라 '보유 비율' 이라 무상증자·분할로
 * 주식수가 늘면 산 사람이 없어도 뚝 떨어졌다는 것이다 — 하루 만에 27.18% → 13.76%
 * 가 되는 종목이 순위 1위로 올라왔다.
 *
 * 지금은 순매수 주수를 그대로 받는다. 실제로 사고판 수량이라 증자로 흔들리지 않고,
 * 종가를 곱하면 금액이 되므로 지어낸 값 없이 '얼마어치 샀나' 를 적을 수 있다.
 *
 * 없는 날은 0 이 아니라 null 이다. 0 은 '사지도 팔지도 않았다' 는 뜻이라 그 종목을
 * 순위 한복판에 세우게 된다.
 */
export function investorAt(inv, date, spans = [5, 10]) {
  const out = { fnb: null, forgn: null, organ: null, indiv: null };
  for (const n of spans) out['fnb' + n] = null;
  if (!inv || !Array.isArray(inv.dates)) return out;
  const i = inv.dates.lastIndexOf(date);
  if (i < 0) return out;

  const at = (arr) => (Array.isArray(arr) && Number.isFinite(arr[i]) ? arr[i] : null);
  out.fnb = at(inv.foreign);          // 외국인 순매수 주수
  out.organ = at(inv.organ);          // 기관
  out.indiv = at(inv.individual);     // 개인
  const r = at(inv.ratio);
  out.forgn = r === null ? null : Math.round(r * 100) / 100;   // 그날 외국인 보유율(%)

  for (const n of spans) {
    // 누적은 '그 기간이 통째로 있을 때만' 낸다. 사흘치로 20일 누적을 내면
    // 자료가 짧은 종목이 늘 위쪽에 서거나 아래쪽에 깔린다.
    if (i + 1 < n) continue;
    let sum = 0, okAll = true;
    for (let k = i - n + 1; k <= i; k++) {
      const v = inv.foreign && inv.foreign[k];
      if (!Number.isFinite(v)) { okAll = false; break; }
      sum += v;
    }
    if (okAll) out['fnb' + n] = sum;
  }
  return out;
}

/**
 * 순매수를 견줄 기준일을 고른다.
 *
 * 그날 저녁이면 그날 것이 와 있지만(실측), 장 마감 직후에 받으면 아직 아닐 수도
 * 있다. 그래서 '절반 넘는 종목이 가지고 있는 가장 최근 날' 을 쓰고, 그 날짜를
 * 화면이 밝힌다. 시세 기준일과 다를 수 있다는 것을 감추지 않는다.
 */
export function pickInvestorDate(series, date, maxBack = 3) {
  let days = [];
  for (const s of series) {
    const d = s.investor && s.investor.dates;
    if (Array.isArray(d) && d.length > days.length) days = d;
  }
  const idx = days.lastIndexOf(date);
  const from = idx >= 0 ? idx : days.length - 1;
  const total = series.filter((s) => s.investor && Array.isArray(s.investor.dates)).length;
  if (!total) return null;
  for (let back = 0; back <= maxBack; back++) {
    const d = days[from - back];
    if (!d) return null;
    const have = series.filter((s) => {
      const inv = s.investor;
      if (!inv || !Array.isArray(inv.dates)) return false;
      const i = inv.dates.lastIndexOf(d);
      return i >= 0 && Number.isFinite(inv.foreign && inv.foreign[i]);
    }).length;
    if (have / total >= 0.5) return d;
  }
  return null;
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

  // 순매수를 견줄 날. 보통 시세 기준일과 같지만, 아직 안 올라온 날이면 물러선다.
  const foreignDate = pickInvestorDate(series, date);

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
      // 외국인 순매수 주수(당일·5일·20일 누적), 기관·개인, 그날 외국인 보유율
      ...(() => {
        const iv = investorAt(s.investor, foreignDate);
        /*
         * 금액도 함께 낸다. 주수만으로는 종목끼리 견줄 수 없다 — 1,000원짜리
         * 10만 주와 30만원짜리 10만 주는 자릿수가 다른 이야기다.
         * 당일치는 그날 종가를 곱한 정확한 값이고, 20일 누적은 기준일 종가로
         * 환산한 어림이다(그동안 값이 움직였다). 화면이 그렇다고 밝힌다.
         */
        const amt = (v) => (v === null ? null : Math.round(v * close));
        return { ...iv, fnbValue: amt(iv.fnb), fnbValue5: amt(iv.fnb5), fnbValue10: amt(iv.fnb10) };
      })(),
    });
  }
  stocks.sort((a, b) => b.volume - a.volume);
  // 순매수가 몇 종목이나 붙었는지 — 화면이 '아직 자료가 없다' 를 말할 근거가 된다
  const withForeign = stocks.filter((s) => s.fnb !== null).length;
  return { date, foreignDate, stocks, skipped, withForeign };
}

/**
 * volume.json 에 그대로 쓸 값. 수집기(fetch-prices.mjs)와 이 스크립트가 같은
 * 것을 쓰도록 여기서 한 번만 만든다 — 두 군데서 따로 조립했더니 한쪽에만
 * 새 칸(withForeign)이 빠져 화면이 '자료 없음' 으로 읽는 일이 있었다.
 */
export function buildVolumeFile(series) {
  const { date, foreignDate, stocks, skipped, withForeign } = buildVolume(series);
  return {
    file: {
      date,
      generatedAt: new Date().toISOString(),
      source: '네이버 일별 시세(siseJson) — 저장소에 받아 둔 자료',
      count: stocks.length,
      basePeriod: BASE_PERIOD,
      foreignDate: foreignDate || null,
      withForeign,
      stocks,
    },
    skipped,
  };
}

/**
 * 내용이 같으면 파일을 건드리지 않고 쓴다. generatedAt 만 매번 달라지므로 그대로
 * 쓰면 '아무것도 안 바뀐 날' 에도 커밋이 생긴다 — 예약이 늦거나 솎일 때를 대비해
 * 하루에 여러 번 돌리므로, 그때마다 자료 커밋이 쌓이면 저장소만 불어난다.
 *
 * @returns {Promise<boolean>} 실제로 썼으면 true
 */
export async function writeVolumeFile(dest, file) {
  const bare = (o) => JSON.stringify({ ...o, generatedAt: '' });
  try {
    if (bare(JSON.parse(await readFile(dest, 'utf8'))) === bare(file)) return false;
  } catch { /* 없거나 깨졌으면 그냥 쓴다 */ }
  await writeFile(dest, JSON.stringify(file), 'utf8');
  return true;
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

  const { file: out, skipped } = buildVolumeFile(series);
  const { date, stocks, withForeign, foreignDate } = out;
  const wrote = await writeVolumeFile(path.join(DATA, 'volume.json'), out);
  console.log(`volume.json — ${wrote ? '새로 씀' : '내용이 같아 그대로'} · 기준일 ${date} · ${stocks.length}종목`
    + (skipped ? ` (기준일 자료가 없어 뺀 종목 ${skipped})` : ''));
  console.log('상위 5:', stocks.slice(0, 5).map((s) => `${s.name} ${s.volume.toLocaleString()}주`).join(' · '));
  const span = (k) => stocks.filter((s2) => s2[k] !== null && s2[k] !== undefined).length;
  console.log(`외국인 순매수: ${withForeign}/${stocks.length}종목`
    + (foreignDate ? ` · 기준 ${foreignDate}${foreignDate === date ? '' : ' (시세 기준일보다 앞섭니다)'}`
      : ' — 아직 없습니다 (시세를 다시 받으면 채워집니다)')
    + ` · 5일 누적 ${span('fnb5')}종목 · 10일 누적 ${span('fnb10')}종목`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error('실패:', e.message); process.exit(1); });
}
