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
import { buildVolume, buildVolumeFile, investorAt, pickInvestorDate,
  writeVolumeFile } from './build-volume.mjs';
import { mergeInvestor } from './fetch-prices.mjs';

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
    ...(o.investor ? { investor: o.investor } : {}),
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

/* ───────────────── 외국인 순매수 ───────────────── */
console.log('\n[4] 외국인 순매수');
{
  const dates = series('A').dates;
  const inv = (foreign, ratio) => ({ dates, foreign, organ: dates.map(() => 100), individual: dates.map(() => -50), ratio });
  const buys = dates.map((_, i) => (i + 1) * 1000);          // 1000, 2000, … 30000
  const r = buildVolume([series('A', { investor: inv(buys, dates.map(() => 46.5)) })]);
  const s0 = r.stocks[0];

  ok('기준일 순매수 주수', s0.fnb === 30000, String(s0.fnb));
  ok('그날 외국인 보유율도 적는다', s0.forgn === 46.5, String(s0.forgn));
  ok('기관·개인도 함께', s0.organ === 100 && s0.indiv === -50, JSON.stringify([s0.organ, s0.indiv]));
  // 5일 누적 = 26000+27000+28000+29000+30000
  ok('5일 누적', s0.fnb5 === 140000, String(s0.fnb5));
  ok('20일 누적', s0.fnb20 === buys.slice(-20).reduce((a, b) => a + b, 0), String(s0.fnb20));
  ok('순매수가 붙은 종목 수를 센다', r.withForeign === 1, String(r.withForeign));
  // 금액도 함께 낸다 — 주수만으로는 1,000원짜리와 30만원짜리를 견줄 수 없다
  ok('당일 금액 = 주수 × 그날 종가', s0.fnbValue === 30000 * s0.close, `${s0.fnbValue} vs ${30000 * s0.close}`);
  ok('20일 누적도 금액으로', s0.fnbValue20 === s0.fnb20 * s0.close, String(s0.fnbValue20));

  // 파는 쪽은 음수 그대로다 — 절댓값으로 바꾸면 매도 1위가 매수 1위가 된다
  const sell = buildVolume([series('A', { investor: inv(dates.map(() => -5000), dates.map(() => 3)) })]);
  ok('순매도는 음수로 둔다', sell.stocks[0].fnb === -5000 && sell.stocks[0].fnb5 === -25000,
    JSON.stringify([sell.stocks[0].fnb, sell.stocks[0].fnb5]));

  // 자료가 없는 종목 — 0 으로 채우면 '사지도 팔지도 않은 종목' 으로 순위 한복판에 선다
  const none = buildVolume([series('A')]);
  ok('투자자별이 없으면 null', none.stocks[0].fnb === null && none.stocks[0].fnb20 === null,
    JSON.stringify(none.stocks[0]));
  ok('금액도 null 이다 (0 원이 아니다)', none.stocks[0].fnbValue === null && none.stocks[0].fnbValue20 === null);
  ok('없으면 센 수도 0', none.withForeign === 0);

  // 기간이 모자라면 그 칸만 null (사흘치로 20일 누적을 내지 않는다)
  const short = { dates: dates.slice(-3), foreign: [1, 2, 3], organ: [0, 0, 0], individual: [0, 0, 0], ratio: [1, 1, 1] };
  const sh = buildVolume([series('A', { investor: short })]);
  ok('자료가 짧으면 누적은 null', sh.stocks[0].fnb === 3 && sh.stocks[0].fnb5 === null && sh.stocks[0].fnb20 === null,
    JSON.stringify(sh.stocks[0]));

  // 가운데가 비어 있으면 그 누적도 내지 않는다 — 빠진 날을 0 으로 메우면 없는 매매를 지어낸다
  const holed = buys.slice(); holed[26] = null;
  const hl = buildVolume([series('A', { investor: inv(holed, dates.map(() => 5)) })]);
  ok('가운데가 비면 그 누적만 null', hl.stocks[0].fnb === 30000 && hl.stocks[0].fnb5 === null,
    JSON.stringify([hl.stocks[0].fnb, hl.stocks[0].fnb5, hl.stocks[0].fnb20]));
}

console.log('\n[5] 순매수를 견줄 날 고르기');
{
  const dates = series('A').dates;
  const full = (last) => ({
    dates, organ: dates.map(() => 0), individual: dates.map(() => 0), ratio: dates.map(() => 5),
    foreign: dates.map((_, i) => (i === dates.length - 1 && last === null ? null : 1000)),
  });
  const all = [series('A', { investor: full(1) }), series('B', { investor: full(1) }), series('C', { investor: full(1) })];
  ok('다들 오늘 것을 가지고 있으면 오늘', buildVolume(all).foreignDate === dates[29], buildVolume(all).foreignDate);

  // 장 마감 직후라 아직 안 올라온 경우 — 하나도 없으면 하루 물러선다
  const none = [series('A', { investor: full(null) }), series('B', { investor: full(null) }), series('C', { investor: full(null) })];
  ok('아무도 없으면 하루 물러선다', buildVolume(none).foreignDate === dates[28], buildVolume(none).foreignDate);

  // 절반은 있으면 그날을 쓴다 (한두 종목이 늦는 것은 흔하다)
  const half = [series('A', { investor: full(1) }), series('B', { investor: full(1) }), series('C', { investor: full(null) })];
  ok('절반 넘게 있으면 그날을 쓴다', buildVolume(half).foreignDate === dates[29], buildVolume(half).foreignDate);

  ok('투자자별이 아예 없으면 기준일도 없다', buildVolume([series('A'), series('B')]).foreignDate === null);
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

console.log('\n[8] investorAt 단독');
{
  const inv = {
    dates: ['2026-01-01', '2026-01-02', '2026-01-03'],
    foreign: [100, 200, 300], organ: [1, 2, 3], individual: [-1, -2, -3], ratio: [10, 11, 12.345],
  };
  const r = investorAt(inv, '2026-01-03', [2]);
  ok('그날 순매수', r.fnb === 300, String(r.fnb));
  ok('2일 누적', r.fnb2 === 500, String(r.fnb2));
  ok('보유율은 둘째 자리로', r.forgn === 12.35, String(r.forgn));
  ok('구간이 자료보다 길면 null', investorAt(inv, '2026-01-03', [5]).fnb5 === null);
  ok('없는 날짜를 물으면 전부 null', investorAt(inv, '2026-02-01').fnb === null);
  ok('자료가 없어도 던지지 않는다', investorAt(undefined, '2026-01-03').fnb === null);
  ok('모양이 이상해도 던지지 않는다', investorAt({ dates: null, foreign: 3 }, '2026-01-03').fnb === null);
}

console.log('\n[9] 열흘치를 이어 붙인다');
{
  /*
   * 네이버는 한 번에 열흘치만 준다. 덮어쓰면 20일 누적을 영영 낼 수 없으므로
   * 받아 둔 것에 이어 붙인다. 같은 날짜는 새 값이 이긴다 — 장 마감 직후 값이
   * 나중에 정정되는 일이 있다.
   */
  const mk = (ds, f) => ({ dates: ds, foreign: f, organ: ds.map(() => 0), individual: ds.map(() => 0), ratio: ds.map(() => 5) });
  const prev = mk(['2026-01-01', '2026-01-02', '2026-01-03'], [1, 2, 3]);
  const fresh = mk(['2026-01-03', '2026-01-04'], [99, 4]);
  const m = mergeInvestor(prev, fresh);
  ok('날짜가 이어 붙고 차례가 지켜진다', m.dates.join() === '2026-01-01,2026-01-02,2026-01-03,2026-01-04', m.dates.join());
  ok('겹치는 날은 새 값이 이긴다', m.foreign[2] === 99, String(m.foreign[2]));
  ok('짝이 어긋나지 않는다', m.foreign.length === m.dates.length && m.ratio.length === m.dates.length);

  const long = mergeInvestor(null, mk(Array.from({ length: 80 }, (_, i) => `2026-03-${String(i + 1).padStart(2, '0')}`), Array.from({ length: 80 }, (_, i) => i)), 60);
  ok('정해 둔 날수만 남긴다', long.dates.length === 60 && long.foreign[59] === 79,
    `${long.dates.length}일 · 마지막 ${long.foreign[59]}`);

  ok('받아 둔 것이 없어도 된다', mergeInvestor(null, fresh).dates.length === 2);
  ok('새로 받은 것이 없으면 있던 것이 남는다', mergeInvestor(prev, null).dates.length === 3);
}

console.log(`\n${'─'.repeat(52)}`);
console.log(`통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
