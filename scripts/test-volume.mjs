#!/usr/bin/env node
/*
 * test-volume.mjs — 거래량 순위 파일을 만드는 셈 검증
 *
 * 시세 파일을 손으로 지어 넣고 buildVolume 이 무엇을 세우고 무엇을 빼는지 본다.
 * 특히 '없는 값' 을 0 으로 치지 않는지가 이 파일의 주제다 — 거래정지 종목의
 * 거래량 0, 기준일이 없는 종목, 소진율이 오지 않은 날은 모두 순위를 조용히
 * 거짓으로 만들 수 있는 자리다.
 *
 * 실행: node scripts/test-volume.mjs
 */

import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildVolume, buildVolumeFile, foreignChange, foreignCarryRate, pickForeignDate,
  writeVolumeFile } from './build-volume.mjs';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name + (detail ? ' — ' + detail : '')); }
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

/** 며칠치 시세를 지어낸다. 날짜는 2026-01-01 부터 하루씩(주말은 따지지 않는다). */
function series(code, o = {}) {
  const n = o.days ?? 30;
  const dates = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.UTC(2026, 0, 1 + i));
    dates.push(d.toISOString().slice(0, 10));
  }
  return {
    code, name: o.name || code, market: o.market || 'KOSPI', sector: o.sector || '',
    dates,
    close: o.close || dates.map(() => 10000),
    volume: o.volume || dates.map(() => 1000),
    ...(o.foreign ? { foreign: o.foreign } : {}),
  };
}

/* ───────────────── 기준일 고르기 ───────────────── */
console.log('\n[1] 기준일은 가장 많은 종목이 가진 마지막 날짜');
{
  const a = series('A');                       // ~2026-01-30
  const b = series('B');
  const c = series('C', { days: 25 });          // 닷새 일찍 끝난다(거래정지·상장폐지)
  const r = buildVolume([a, b, c]);
  ok('여럿이 가진 마지막 날이 기준일', r.date === a.dates[a.dates.length - 1], r.date);
  ok('기준일 자료가 없는 종목은 뺀다', r.stocks.length === 2 && r.skipped === 1,
    JSON.stringify(r.stocks.map((s) => s.code)));
  /*
   * 이것이 이 파일의 핵심이다. C 의 닷새 전 거래량을 오늘 것인 양 같은 표에
   * 세우면 순위가 통째로 거짓이 된다.
   */
  ok('뺀 종목이 순위에 남지 않는다', !r.stocks.find((s) => s.code === 'C'));
}

/* ───────────────── 거래정지·빈 값 ───────────────── */
console.log('\n[2] 거래량 0 과 종가 0');
{
  const v = new Array(30).fill(1000); v[29] = 0;          // 기준일에 거래정지
  const p = new Array(30).fill(10000);
  const r = buildVolume([series('A'), series('B', { volume: v }), series('C', { close: [...p.slice(0, 29), 0] })]);
  ok('기준일 거래량이 0 이면 뺀다', !r.stocks.find((s) => s.code === 'B'),
    JSON.stringify(r.stocks.map((s) => s.code)));
  ok('기준일 종가가 0 이면 뺀다', !r.stocks.find((s) => s.code === 'C'));
  ok('멀쩡한 종목만 남는다', r.stocks.length === 1 && r.stocks[0].code === 'A');
}

/* ───────────────── 값 계산 ───────────────── */
console.log('\n[3] 거래대금·등락률·평소 대비');
{
  const close = new Array(30).fill(10000); close[29] = 11000;
  const volume = new Array(30).fill(1000); volume[29] = 5000;
  const r = buildVolume([series('A', { close, volume })]);
  const s = r.stocks[0];
  ok('거래대금 = 종가 × 거래량', s.value === 11000 * 5000, String(s.value));
  ok('전일 대비 금액', s.change === 1000, String(s.change));
  ok('전일 대비 비율', near(s.ratio, 0.1), String(s.ratio));
  // 직전 20일이 모두 1000 이므로 중앙값 1000 대비 5배
  ok('평소 대비 = 중앙값 대비 배수', s.volRatio === 5, String(s.volRatio));
  ok('평소(중앙값)도 함께 적는다', s.volBase === 1000, String(s.volBase));

  // 첫날은 전날 종가가 없다. 0 으로 치면 '+무한대%' 가 된다.
  const one = buildVolume([series('A', { days: 1 })]);
  ok('전날이 없으면 등락률은 null', one.stocks[0].ratio === null && one.stocks[0].change === null,
    JSON.stringify(one.stocks[0]));
}

/* ───────────────── 외국인 소진율 ───────────────── */
console.log('\n[4] 외국인 소진율 변화');
{
  const dates = series('A').dates;
  // 20일 전 50.00 → 어제 54.00 → 오늘 54.25
  const ratio = dates.map((_, i) => 50 + i * 0.2);
  const f = { dates, ratio: [...ratio.slice(0, 29), 54.25] };
  const r = buildVolume([series('A', { foreign: f })]);
  const s = r.stocks[0];
  ok('기준일 소진율', s.fr === 54.25, String(s.fr));
  ok('전일 대비 변화(%p)', near(s.frD1, 54.25 - ratio[28], 1e-9), `${s.frD1} vs ${(54.25 - ratio[28]).toFixed(2)}`);
  ok('20거래일 전 대비도 낸다', near(s.frD20, 54.25 - ratio[9], 1e-9), String(s.frD20));
  ok('소진율이 붙은 종목 수를 센다', r.withForeign === 1, String(r.withForeign));

  // 소진율이 아예 없는 종목 — 0 으로 채우면 '외국인이 다 팔았다' 가 된다
  const none = buildVolume([series('A')]);
  ok('소진율이 없으면 null', none.stocks[0].fr === null && none.stocks[0].frD1 === null,
    JSON.stringify(none.stocks[0]));
  ok('없으면 센 수도 0', none.withForeign === 0);

  // 하루만 비어 있는 경우 — 그 하루를 건너뛰고 이어 붙이면 없는 매매를 지어내는 셈이다
  const gap = { dates, ratio: [...ratio.slice(0, 28), null, 54.25] };
  const g = buildVolume([series('A', { foreign: gap })]);
  ok('견줄 날이 비어 있으면 그 칸만 null', g.stocks[0].frD1 === null && g.stocks[0].frD20 !== null,
    JSON.stringify({ d1: g.stocks[0].frD1, d20: g.stocks[0].frD20 }));

  // 기준일 자체가 소진율에 없을 때(시세는 왔는데 소진율만 하루 늦는 경우)
  const short = { dates: dates.slice(0, 29), ratio: ratio.slice(0, 29) };
  const sh = buildVolume([series('A', { foreign: short })]);
  ok('기준일 소진율이 없으면 통째로 null', sh.stocks[0].fr === null && sh.stocks[0].frD1 === null,
    JSON.stringify(sh.stocks[0]));
}

console.log('\n[5] 소진율은 하루 늦게 채워진다');
{
  /*
   * 장 마감 직후에 받으면 그날 칸에 전날 값이 그대로 들어 있다. 실측한 것이
   * 그렇다 — 기준일은 299/299 종목이 전일과 같은 값이었고, 그 앞 나흘은 7~10%
   * 였다. 그 상태로 '전일 대비' 를 내면 온 시장이 +0.00%p 가 되어 외국인이
   * 아무것도 하지 않은 날처럼 보인다.
   */
  const dates = series('A').dates;
  const mk = (code, last) => {
    const ratio = dates.map((_, i) => 40 + i * 0.1 + (code === 'B' ? 5 : 0));
    ratio[29] = last === 'carry' ? ratio[28] : ratio[28] + 0.3;
    return series(code, { foreign: { dates, ratio } });
  };
  const carried = [mk('A', 'carry'), mk('B', 'carry'), mk('C', 'carry')];
  const r = buildVolume(carried);
  ok('마지막 날이 통째로 그대로면 하루 물러선다', r.foreignDate === dates[28],
    `${r.foreignDate} (기준일 ${r.date})`);
  ok('물러선 날로 변화를 낸다', r.stocks.every((s) => s.frD1 !== null && s.frD1 !== 0),
    JSON.stringify(r.stocks.map((s) => s.frD1)));
  ok('시세 기준일은 그대로다', r.date === dates[29]);

  const moved = [mk('A', 'move'), mk('B', 'move'), mk('C', 'move')];
  const m = buildVolume(moved);
  ok('실제로 움직인 날은 물러서지 않는다', m.foreignDate === dates[29], m.foreignDate);

  // 몇 종목만 그대로인 것은 흔한 일이다 — 그걸로 물러서면 안 된다
  const mixed = [mk('A', 'carry'), mk('B', 'move'), mk('C', 'move')];
  ok('일부만 그대로면 그날을 그대로 쓴다', buildVolume(mixed).foreignDate === dates[29]);

  const rate = foreignCarryRate(carried, dates[29]);
  ok('그대로인 비율을 센다', rate.rate === 1 && rate.total === 3, JSON.stringify(rate));
  ok('일부만 그대로면 비율도 그만큼', Math.abs(foreignCarryRate(mixed, dates[29]).rate - 1 / 3) < 1e-9);

  ok('소진율이 아예 없으면 기준일도 없다', buildVolume([series('A'), series('B')]).foreignDate === null);
  ok('물러설 만큼 물러섰는데 그대로면 포기한다',
    pickForeignDate([series('A', { foreign: { dates, ratio: dates.map(() => 50) } })], dates[29]) === null);
}

console.log('\n[6] 파일 한 벌 만들기');
{
  /*
   * 수집기(fetch-prices.mjs)와 이 스크립트가 같은 것을 쓰도록 한 곳에서 만든다.
   * 예전에 두 군데서 따로 조립했다가 새로 생긴 칸이 한쪽에만 빠져, 화면이
   * '외국인 자료가 없다' 고 말하는 일이 있었다.
   */
  const dates = series('A').dates;
  const ratio = dates.map((_, i) => 40 + i * 0.1);
  const { file } = buildVolumeFile([series('A', { foreign: { dates, ratio } })]);
  for (const k of ['date', 'generatedAt', 'source', 'count', 'basePeriod', 'foreignDate', 'withForeign', 'stocks']) {
    ok(`파일에 ${k} 가 있다`, file[k] !== undefined, JSON.stringify(Object.keys(file)));
  }
  ok('count 는 실제 종목 수', file.count === file.stocks.length);
}

console.log('\n[7] 같은 내용이면 파일을 건드리지 않는다');
{
  /*
   * 예약이 늦거나 솎이는 것을 대비해 하루에 여러 번 돌린다. generatedAt 만
   * 매번 달라지므로 그대로 쓰면 아무것도 안 바뀐 날에도 14MB 짜리 자료 커밋이
   * 그 횟수만큼 쌓인다.
   */
  const dir = await mkdtemp(path.join(tmpdir(), 'vol-'));
  const dest = path.join(dir, 'volume.json');
  const dates = series('A').dates;
  const { file } = buildVolumeFile([series('A', { foreign: { dates, ratio: dates.map((_, i) => 40 + i * 0.1) } })]);

  ok('없으면 새로 쓴다', await writeVolumeFile(dest, file) === true);
  const first = await readFile(dest, 'utf8');

  // 같은 자료로 다시 — generatedAt 만 다른 새 파일
  await new Promise((r) => setTimeout(r, 5));
  const again = buildVolumeFile([series('A', { foreign: { dates, ratio: dates.map((_, i) => 40 + i * 0.1) } })]).file;
  ok('generatedAt 만 다르면 그 시각이 실제로 다르다', again.generatedAt !== file.generatedAt,
    `${file.generatedAt} vs ${again.generatedAt}`);
  ok('그래도 파일은 건드리지 않는다', await writeVolumeFile(dest, again) === false);
  ok('내용도 그대로다', await readFile(dest, 'utf8') === first);

  // 값이 하나라도 달라지면 쓴다
  const moved = buildVolumeFile([series('A', {
    volume: new Array(30).fill(1000).map((v, i) => (i === 29 ? 9999 : v)),
    foreign: { dates, ratio: dates.map((_, i) => 40 + i * 0.1) },
  })]).file;
  ok('자료가 달라지면 쓴다', await writeVolumeFile(dest, moved) === true);
  ok('새 값이 들어갔다', JSON.parse(await readFile(dest, 'utf8')).stocks[0].volume === 9999);

  // 깨진 파일이 있어도 던지지 않고 덮어쓴다
  await writeFile(dest, '{망가진', 'utf8');
  ok('깨진 파일은 그냥 덮어쓴다', await writeVolumeFile(dest, file) === true);
}

console.log('\n[8] foreignChange 단독');
{
  const f = { dates: ['2026-01-01', '2026-01-02', '2026-01-03'], ratio: [50, 51, 52.5] };
  const r = foreignChange(f, '2026-01-03', [1, 2]);
  ok('1일 전 대비', near(r.frD1, 1.5), String(r.frD1));
  ok('2일 전 대비', near(r.frD2, 2.5), String(r.frD2));
  ok('구간이 자료보다 길면 null', foreignChange(f, '2026-01-03', [5]).frD5 === null);
  ok('없는 날짜를 물으면 전부 null', foreignChange(f, '2026-02-01').fr === null);
  ok('자료가 없어도 던지지 않는다', foreignChange(undefined, '2026-01-03').fr === null);
  ok('모양이 이상해도 던지지 않는다', foreignChange({ dates: null, ratio: 3 }, '2026-01-03').fr === null);
  // 소수 셋째 자리는 눈금에 없다 — 반올림해서 적는다
  const round = foreignChange({ dates: ['2026-01-01', '2026-01-02'], ratio: [50, 50.129] }, '2026-01-02', [1]);
  ok('둘째 자리로 반올림', round.fr === 50.13 && round.frD1 === 0.13, JSON.stringify(round));
}

/* ───────────────── 결과 ───────────────── */
console.log(`\n${'─'.repeat(52)}`);
console.log(`통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
