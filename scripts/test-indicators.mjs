/* indicators.js 검증 — `node scripts/test-indicators.mjs` */
import {
  sma, smaSeries, lastCross, bounceOffMa, trendState, withLivePrice, trendBadges, MA_PERIODS,
} from '../dokkaebi/indicators.js';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log('  ✅', name); }
  else { fail++; console.log('  ❌', name, detail ? '—' + detail : ''); }
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

/* ───────────────── 1. sma ───────────────── */
console.log('\n[1] sma — 손으로 셀 수 있는 값과 맞는가');
{
  const v = [1, 2, 3, 4, 5, 6];
  ok('마지막 3개 평균 = 5', near(sma(v, 3), 5), String(sma(v, 3)));
  ok('전체 평균 = 3.5', near(sma(v, 6), 3.5), String(sma(v, 6)));
  ok('중간 지점도 계산', near(sma(v, 3, 2), 2), String(sma(v, 3, 2)));
  ok('자료가 모자라면 null', sma(v, 7) === null);
  ok('기간보다 앞선 지점은 null', sma(v, 3, 1) === null);
  ok('범위 밖 인덱스는 null', sma(v, 3, 99) === null);
  ok('빈 배열도 터지지 않는다', sma([], 3) === null);
  // 값 하나가 망가지면 평균도 믿을 수 없다 — 조용히 NaN 을 내놓지 않는다
  ok('NaN 이 섞이면 null', sma([1, NaN, 3], 3) === null);
}

/* ───────────────── 1-2. smaSeries ───────────────── */
console.log('\n[1-2] smaSeries — 시계열 전체 (차트용)');
{
  const v = [1, 2, 3, 4, 5, 6];
  const s3 = smaSeries(v, 3);
  ok('길이가 원본과 같다', s3.length === v.length);
  ok('앞부분은 null', s3[0] === null && s3[1] === null);
  ok('세 번째부터 값', near(s3[2], 2) && near(s3[3], 3) && near(s3[5], 5), JSON.stringify(s3));

  // 한 점씩 구한 sma 와 완전히 같아야 한다 — 굴림(rolling) 계산이 어긋나지 않는지
  const long = Array.from({ length: 300 }, (_, i) => 1000 + Math.sin(i / 7) * 200 + i);
  const rolled = smaSeries(long, 20);
  let same = true;
  for (let i = 0; i < long.length; i++) {
    const one = sma(long, 20, i);
    if (one === null ? rolled[i] !== null : Math.abs(one - rolled[i]) > 1e-7) { same = false; break; }
  }
  ok('한 점씩 구한 값과 전부 일치', same);

  ok('기간이 길면 전부 null', smaSeries([1, 2], 5).every((x) => x === null));
  ok('빈 배열도 터지지 않는다', smaSeries([], 3).length === 0);

  // 값이 망가진 구간은 건너뛰되, 창을 벗어나면 다시 계산돼야 한다
  const withNaN = [1, 2, NaN, 4, 5, 6, 7, 8];
  const sn = smaSeries(withNaN, 3);
  ok('NaN 이 창에 있는 동안은 null', sn[2] === null && sn[3] === null && sn[4] === null);
  ok('창을 벗어나면 다시 값이 나온다', near(sn[5], 5) && near(sn[7], 7), JSON.stringify(sn));
}

/* ───────────────── 2. 골든크로스 ───────────────── */
console.log('\n[2] lastCross — 교차 시점을 정확히 집어내는가');
{
  /*
   * 앞은 내리막, 뒤는 오르막으로 만들어 20일선이 60일선을 반드시 한 번 넘게 한다.
   * 교차가 '일어났다'가 아니라 '며칠 전에 일어났다'까지 확인한다.
   */
  const down = Array.from({ length: 120 }, (_, i) => 10000 - i * 20);
  const up = Array.from({ length: 60 }, (_, i) => down[down.length - 1] + i * 80);
  const v = [...down, ...up];

  const g = lastCross(v, { dir: 1 });
  ok('골든크로스를 찾는다', g !== null, String(g));
  // 직접 훑어 구한 값과 같아야 한다
  let expect = null;
  for (let i = v.length - 1; i > 60; i--) {
    const f0 = sma(v, 20, i - 1), s0 = sma(v, 60, i - 1);
    const f1 = sma(v, 20, i), s1 = sma(v, 60, i);
    if (f0 <= s0 && f1 > s1) { expect = v.length - 1 - i; break; }
  }
  ok('찾은 날이 직접 훑은 값과 같다', g === expect, `${g} vs ${expect}`);
  ok('같은 구간에 데드크로스는 없다', lastCross(v, { dir: -1, lookback: 60 }) === null);

  /*
   * 데드크로스는 '내내 내리막'에서는 안 나온다 — 20일선이 처음부터 60일선
   * 아래면 뚫고 내려갈 일이 없기 때문이다. 올랐다가 꺾여야 교차가 생긴다.
   * (처음에 내리막만 이어 붙였다가 이 사실에 걸렸다.)
   */
  const rise = Array.from({ length: 120 }, (_, i) => 5000 + i * 20);
  const fall = Array.from({ length: 60 }, (_, i) => rise[rise.length - 1] - i * 80);
  const turned = [...rise, ...fall];
  ok('올랐다 꺾이면 데드크로스를 찾는다', lastCross(turned, { dir: -1 }) !== null,
    String(lastCross(turned, { dir: -1 })));
  ok('내내 내리막이면 교차가 없다', lastCross(down, { dir: -1 }) === null);

  ok('lookback 밖은 안 본다', lastCross(v, { dir: 1, lookback: 1 }) === null);
  ok('자료가 짧으면 null', lastCross([1, 2, 3], { dir: 1 }) === null);
}

/* ───────────────── 3. 20일선 반등 ───────────────── */
console.log('\n[3] bounceOffMa — 눌렸다 올라온 것만 반등으로 치는가');
{
  const flat = Array.from({ length: 40 }, () => 1000);

  // 쭉 평평하면 20일선과 같으므로 반등이 아니다
  ok('평평하면 반등 아님', bounceOffMa(flat) === false);

  // 며칠 눌렀다가 오늘 크게 올라온 모양
  const dip = [...flat.slice(0, 34), 900, 900, 900, 900, 900, 1200];
  ok('눌렸다 올라오면 반등', bounceOffMa(dip) === true);

  // 계속 위에만 있었으면 반등이 아니다 (누른 적이 없다)
  const rising = Array.from({ length: 40 }, (_, i) => 1000 + i * 10);
  ok('계속 위였으면 반등 아님', bounceOffMa(rising) === false);

  // 지금 20일선 아래면 반등이 아니다
  const stillDown = [...flat.slice(0, 35), 900, 900, 900, 900, 850];
  ok('아직 아래면 반등 아님', bounceOffMa(stillDown) === false);

  // 창 밖의 눌림은 세지 않는다
  const oldDip = [...flat.slice(0, 25), 700, 700, ...Array.from({ length: 13 }, () => 1100)];
  ok('창(기본 5일) 밖의 눌림은 제외', bounceOffMa(oldDip, { window: 3 }) === false);
}

/* ───────────────── 4. trendState ───────────────── */
console.log('\n[4] trendState — 정배열·역배열 판정');
{
  const up = Array.from({ length: 200 }, (_, i) => 1000 + i * 10);
  const t = trendState(up);
  ok('120일선까지 나온다', t.ready === true);
  ok('꾸준히 오르면 정배열', t.aligned === true);
  ok('그때는 역배열이 아니다', t.alignedDown === false);
  ok('20일선 위', t.aboveMa20 === true);
  ok('20일선 대비 거리 > 0', t.distMa20 > 0, String(t.distMa20));
  ok('모든 기간의 이평이 채워진다', MA_PERIODS.every((p) => t.ma[p] !== null));
  // 오름세에서는 짧은 선이 긴 선보다 위
  ok('5일선 > 20일선 > 60일선 > 120일선',
    t.ma[5] > t.ma[20] && t.ma[20] > t.ma[60] && t.ma[60] > t.ma[120]);

  const down = Array.from({ length: 200 }, (_, i) => 4000 - i * 10);
  const d = trendState(down);
  ok('꾸준히 내리면 역배열', d.alignedDown === true);
  ok('그때는 정배열이 아니다', d.aligned === false);
  ok('20일선 아래', d.aboveMa20 === false);
  ok('20일선 대비 거리 < 0', d.distMa20 < 0, String(d.distMa20));

  // 자료가 짧으면 '모른다'로 남고 터지지 않는다
  const short = trendState([100, 101, 102]);
  ok('짧은 자료는 ready=false', short.ready === false);
  ok('짧아도 정배열이라 우기지 않는다', short.aligned === false);
  ok('120일선은 null', short.ma[120] === null);
  ok('빈 배열도 터지지 않는다', trendState([]).price === null);
}

/* ───────────────── 5. 오늘 값 얹기 ───────────────── */
console.log('\n[5] withLivePrice — 장중에 이평선이 하루 늦지 않게');
{
  const dates = ['2026-09-07', '2026-09-08'];
  const closes = [1000, 1100];

  const appended = withLivePrice(dates, closes, 1200, '2026-09-09');
  ok('오늘 자료가 없으면 덧붙인다', appended.length === 3 && appended[2] === 1200);

  const replaced = withLivePrice(dates, closes, 1200, '2026-09-08');
  ok('오늘 자료가 이미 있으면 덮어쓴다', replaced.length === 2 && replaced[1] === 1200);

  ok('원본을 건드리지 않는다', closes[1] === 1100);
  ok('현재가가 없으면 그대로', withLivePrice(dates, closes, 0, '2026-09-09').length === 2);
  ok('현재가가 숫자가 아니면 그대로', withLivePrice(dates, closes, NaN, '2026-09-09').length === 2);
  ok('빈 자료에 현재가만 있으면 한 점', withLivePrice([], [], 500, '2026-09-09').length === 1);

  // 덧붙인 값이 실제로 이평에 반영되는가
  const flat = Array.from({ length: 30 }, () => 1000);
  const fd = flat.map((_, i) => `2026-0${1 + Math.floor(i / 28)}-${String((i % 28) + 1).padStart(2, '0')}`);
  const before = sma(flat, 5);
  const after = sma(withLivePrice(fd, flat, 2000, '2026-12-31'), 5);
  ok('얹은 값이 이평을 실제로 움직인다', after > before, `${before} → ${after}`);
}

/* ───────────────── 6. 화면 배지 ───────────────── */
console.log('\n[6] trendBadges — 사람이 읽는 요약');
{
  const up = Array.from({ length: 200 }, (_, i) => 1000 + i * 10);
  const b = trendBadges(trendState(up));
  ok('정배열 배지가 나온다', b.some((x) => x.key === 'aligned'));
  ok('정배열은 오름세 색', b.find((x) => x.key === 'aligned').tone === 'pos');

  const down = Array.from({ length: 200 }, (_, i) => 4000 - i * 10);
  const bd = trendBadges(trendState(down));
  ok('역배열 배지가 나온다', bd.some((x) => x.key === 'alignedDown'));
  ok('역배열은 내림세 색', bd.find((x) => x.key === 'alignedDown').tone === 'neg');
  ok('정배열과 역배열이 같이 나오지 않는다',
    !(bd.some((x) => x.key === 'aligned') && bd.some((x) => x.key === 'alignedDown')));

  // 골든과 데드는 더 최근 것만
  const t = { aligned: false, alignedDown: false, goldenCross: 3, deadCross: 40, bounce20: false };
  const bb = trendBadges(t);
  ok('더 최근 교차만 보여 준다', bb.some((x) => x.key === 'golden') && !bb.some((x) => x.key === 'dead'));
  const t2 = trendBadges({ goldenCross: 40, deadCross: 3 });
  ok('반대 경우도 마찬가지', t2.some((x) => x.key === 'dead') && !t2.some((x) => x.key === 'golden'));

  ok('빈 상태면 빈 목록', trendBadges(null).length === 0);
}

/* ───────────────── 7. 실데이터 ───────────────── */
console.log('\n[7] 실제 종가로 — 계산이 현실에서도 도는가');
{
  const { readFile } = await import('node:fs/promises');
  let s = null;
  try {
    s = JSON.parse(await readFile('dokkaebi/data/prices/005930.json', 'utf8'));
  } catch { /* 자료가 없으면 건너뛴다 */ }

  if (!s) {
    console.log('  (시세 파일이 없어 건너뜀)');
  } else {
    const t = trendState(s.close);
    ok('삼성전자 120일선이 나온다', t.ma[120] !== null && t.ma[120] > 0, String(t.ma[120]));
    ok('5일선이 현재가 근처다', Math.abs(t.ma[5] / t.price - 1) < 0.3, `${t.ma[5]} vs ${t.price}`);
    ok('정배열과 역배열이 동시에 참일 수 없다', !(t.aligned && t.alignedDown));
    ok('20일선 거리와 위/아래 판정이 어긋나지 않는다',
      t.aboveMa20 === (t.distMa20 > 0), `${t.aboveMa20} / ${t.distMa20}`);
    // 이평은 종가들의 최소~최대 사이에 있어야 한다
    const win = s.close.slice(-120);
    const lo = Math.min(...win), hi = Math.max(...win);
    ok('120일선이 최근 120일 범위 안', t.ma[120] >= lo && t.ma[120] <= hi, `${lo} ≤ ${t.ma[120]} ≤ ${hi}`);
  }
}

console.log('\n' + '─'.repeat(52));
console.log(`통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
