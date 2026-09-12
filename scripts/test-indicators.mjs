/* indicators.js 검증 — `node scripts/test-indicators.mjs` */
import {
  sma, smaSeries, lastCross, bounceOffMa, trendState, withLivePrice, trendBadges, MA_PERIODS,
  volumeStats, pivots, supportResistance, ema, rsi, macd,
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

/* ───────────────── 6. volumeStats ───────────────── */
console.log('\n[6] volumeStats — 평소보다 많았나 적었나');
{
  const flat = new Array(30).fill(1000);
  const s = volumeStats(flat);
  ok('평평하면 배율 1', near(s.ratio, 1), String(s.ratio));
  ok('평평하면 급증도 급감도 아니다', !s.surge && !s.dry);

  const surge = [...new Array(30).fill(1000), 3000];
  ok('3배면 급증', volumeStats(surge).surge, String(volumeStats(surge).ratio));
  const dry = [...new Array(30).fill(1000), 300];
  ok('0.3배면 급감', volumeStats(dry).dry, String(volumeStats(dry).ratio));

  // 중앙값을 쓰는 이유 — 한 번의 폭발이 기준을 끌어올리면 안 된다
  const spiked = [...new Array(19).fill(1000), 100000, 2500];
  const r = volumeStats(spiked);
  ok('과거의 폭발적 하루가 기준을 끌어올리지 않는다 (중앙값)', r.surge,
    `기준 ${r.base} 배율 ${r.ratio && r.ratio.toFixed(2)}`);
  ok('그 기준이 평균이었다면 급증을 놓쳤다',
    2500 / (spiked.slice(0, 20).reduce((a, b) => a + b, 0) / 20) < 2);

  // 0 은 거래정지다. 기준에 섞으면 없는 급증이 보인다
  const halted = [...new Array(10).fill(0), ...new Array(10).fill(1000), 1100];
  ok('거래정지(0)인 날은 기준에서 뺀다', !volumeStats(halted).surge,
    String(volumeStats(halted).ratio));

  // 장중 누적치는 하루가 끝나지 않았다
  const mid = [...new Array(30).fill(1000), 200];
  const pm = volumeStats(mid, { partial: 200 });
  ok('장중 누적치는 판정에서 뺀다', !pm.dry && near(pm.last, 1000), JSON.stringify(pm));
  ok('장중임을 표시한다', pm.partial === true);

  /*
   * 마지막 칸이 비어 있는 경우 — 실제로 여기서 한 번 걸렸다.
   * 일별 파일은 장 마감 뒤에 갱신되므로 오늘 칸이 없고, 장이 닫혀 있으면
   * 실시간 거래량도 받지 않는다. 그 칸을 0 으로 보면 배율이 통째로 사라진다.
   */
  const tailNull = [...new Array(30).fill(1000), null];
  ok('마지막 칸이 비어 있어도 직전 거래일로 센다', near(volumeStats(tailNull).ratio, 1),
    JSON.stringify(volumeStats(tailNull)));
  const tailZero = [...new Array(30).fill(1000), 0];
  ok('마지막 칸이 0 이어도 마찬가지', near(volumeStats(tailZero).ratio, 1),
    JSON.stringify(volumeStats(tailZero)));
  const tailSurge = [...new Array(30).fill(1000), 3000, null];
  ok('비어 있는 칸 앞의 급증을 놓치지 않는다', volumeStats(tailSurge).surge,
    JSON.stringify(volumeStats(tailSurge)));
  ok('끝이 죄다 비어 있으면 배율 없음',
    volumeStats([...new Array(30).fill(null)]).ratio === null);

  ok('빈 배열도 터지지 않는다', volumeStats([]).ratio === null);
  ok('자료가 모자라면 배율 없음', volumeStats([1000, 2000]).ratio === null);
}

/* ───────────────── 7. pivots ───────────────── */
console.log('\n[7] pivots — 스윙 고점·저점');
{
  //            0  1  2  3   4  5  6  7  8   9 10 11 12
  const v =    [1, 2, 3, 4, 10, 4, 3, 2, 1, 2, 3, 4, 5];
  const p = pivots(v, { k: 3 });
  ok('가운데 봉우리를 고점으로 잡는다', p.highs.length === 1 && p.highs[0].i === 4,
    JSON.stringify(p.highs));
  ok('그 골짜기를 저점으로 잡는다', p.lows.some((l) => l.i === 8), JSON.stringify(p.lows));

  // 양끝 k일은 오른쪽/왼쪽 어깨가 없어 피벗이 될 수 없다
  ok('앞뒤 k일은 피벗이 아니다',
    p.highs.every((h) => h.i >= 3 && h.i < v.length - 3)
    && p.lows.every((l) => l.i >= 3 && l.i < v.length - 3));

  // 평평한 구간이 통째로 고점이자 저점이 되면 안 된다
  const flat = new Array(20).fill(500);
  const pf = pivots(flat, { k: 3 });
  ok('죽 평평하면 피벗이 없다', pf.highs.length === 0 && pf.lows.length === 0,
    `${pf.highs.length}/${pf.lows.length}`);

  /*
   * 고가에 며칠 눌러앉은 구간. 이건 '고점이 아니다'가 아니라 **한 번의 사건**이다.
   * 날짜마다 하나씩 세면 뒤에서 '일곱 번 부딪힌 단단한 자리'로 둔갑한다.
   */
  const halt = [1, 2, 3, 7, 7, 7, 7, 7, 7, 7, 3, 2, 1];
  const ph = pivots(halt, { k: 3 });
  ok('눌러앉은 구간은 피벗 하나로 셈한다', ph.highs.length === 1, JSON.stringify(ph.highs));
  ok('남는 날짜는 마지막으로 시험한 날', ph.highs[0] && ph.highs[0].i === 9,
    JSON.stringify(ph.highs));

  // 그 중복이 강도로 새어 나가지 않는지 — 실제로 막고 싶은 건 이것이다
  const plateau = [...new Array(8).fill(0).map((_, i) => 9000 + i * 100),
    12000, 12000, 12000, 12000,
    ...new Array(20).fill(0).map((_, i) => 11800 - i * 40)];
  const srp = supportResistance(plateau, { k: 3 });
  ok('눌러앉은 천장이 여러 번 부딪힌 자리로 둔갑하지 않는다',
    srp.resistance.every((l) => l.touches <= 1), JSON.stringify(srp.resistance));

  ok('한 종목이 고점이면서 저점일 수 없다',
    !p.highs.some((h) => p.lows.some((l) => l.i === h.i)));
  ok('빈 배열도 터지지 않는다', pivots([], { k: 3 }).highs.length === 0);
}

/* ───────────────── 8. supportResistance ───────────────── */
console.log('\n[8] supportResistance — 지지선·저항선');
{
  /*
   * 10,000 과 12,000 사이를 세 번 오간 톱니. 사람 눈에 보이는 자리는
   * 바닥 10,000 과 천장 12,000 두 곳뿐이다.
   */
  const saw = [];
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < 12; i++) saw.push(10000 + (2000 * i) / 11);   // 상승
    for (let i = 0; i < 12; i++) saw.push(12000 - (2000 * i) / 11);   // 하락
  }
  saw.push(11000);   // 지금은 한가운데
  const sr = supportResistance(saw, { k: 4, price: 11000 });

  ok('지지선을 찾는다', sr.support.length > 0, JSON.stringify(sr.support));
  ok('저항선을 찾는다', sr.resistance.length > 0, JSON.stringify(sr.resistance));
  ok('가장 가까운 지지선이 바닥 근처',
    sr.support.length > 0 && Math.abs(sr.support[0].price / 10000 - 1) < 0.05,
    String(sr.support[0] && sr.support[0].price));
  ok('가장 가까운 저항선이 천장 근처',
    sr.resistance.length > 0 && Math.abs(sr.resistance[0].price / 12000 - 1) < 0.05,
    String(sr.resistance[0] && sr.resistance[0].price));
  ok('지지선은 모두 현재가 아래', sr.support.every((l) => l.price < 11000));
  ok('저항선은 모두 현재가 위', sr.resistance.every((l) => l.price >= 11000));
  ok('여러 번 부딪힌 자리는 touches 가 2 이상',
    sr.support[0].touches >= 2 && sr.resistance[0].touches >= 2,
    `${sr.support[0].touches}/${sr.resistance[0].touches}`);
  ok('개수 제한을 지킨다', sr.support.length <= 2 && sr.resistance.length <= 2);

  /*
   * 내놓는 선끼리 붙어 있으면 안 된다. 가격대를 묶는 칸의 폭을 고정해 둔
   * 탓에 칸 경계가 가까운 두 자리를 가르는 일이 있고, 그러면 화면에 1%
   * 차이로 겹친 두 줄이 그려진다 (실제로 NAVER 에서 그랬다).
   */
  const apart = (arr) => arr.every((l, i) => i === 0
    || Math.abs(l.price / arr[i - 1].price - 1) > 0.02);
  ok('지지선끼리 붙어 있지 않다', apart(sr.support), JSON.stringify(sr.support.map((l) => Math.round(l.price))));
  ok('저항선끼리 붙어 있지 않다', apart(sr.resistance), JSON.stringify(sr.resistance.map((l) => Math.round(l.price))));

  // 칸 경계가 가르는 상황을 일부러 만든다 — 191,000 / 193,700 / 195,800
  const split = [];
  for (const lvl of [191000, 193700, 195800, 191000, 193700, 195800]) {
    for (let i = 0; i < 6; i++) split.push(lvl + 9000);   // 위로 갔다가
    for (let i = 0; i < 6; i++) split.push(lvl);          // 그 자리로 내려오고
  }
  split.push(210000);
  const ssr = supportResistance(split, { k: 4, tol: 0.02 });
  ok('칸이 갈라 놓아도 겹친 두 선을 내놓지 않는다', apart(ssr.support),
    JSON.stringify(ssr.support.map((l) => Math.round(l.price))));

  // 가격순 정렬 (화면에 위에서 아래로 그린다)
  ok('반환값은 가격 내림차순',
    sr.support.every((l, i, a) => i === 0 || a[i - 1].price >= l.price)
    && sr.resistance.every((l, i, a) => i === 0 || a[i - 1].price >= l.price));

  // 멀리 있는 자리는 오늘의 판단에 쓸모가 없다
  const far = supportResistance(saw, { k: 4, price: 11000, range: 0.03 });
  ok('range 밖의 자리는 버린다',
    far.support.every((l) => Math.abs(l.price / 11000 - 1) <= 0.03)
    && far.resistance.every((l) => Math.abs(l.price / 11000 - 1) <= 0.03),
    JSON.stringify(far));

  // 한 번 뚫린 저항은 지지가 된다 — 고점도 지지 후보에 들어가야 한다
  const broke = [...saw.slice(0, 72), ...new Array(20).fill(0).map((_, i) => 12000 + i * 60)];
  const sr2 = supportResistance(broke, { k: 4 });
  ok('뚫고 올라가면 옛 천장이 지지선이 된다',
    sr2.support.some((l) => Math.abs(l.price / 12000 - 1) < 0.05),
    JSON.stringify(sr2.support));

  // 거래량이 실린 자리가 더 무겁다
  const volFlat = new Array(saw.length).fill(1000);
  const volHeavy = volFlat.slice();
  saw.forEach((v, i) => { if (v < 10200) volHeavy[i] = 20000; });   // 바닥에서만 대량
  const a = supportResistance(saw, { k: 4, price: 11000, volume: volFlat });
  const b = supportResistance(saw, { k: 4, price: 11000, volume: volHeavy });
  ok('거래량이 실린 지지선은 강도가 더 높다',
    b.support[0].strength > a.support[0].strength,
    `${a.support[0].strength.toFixed(2)} → ${b.support[0].strength.toFixed(2)}`);

  // 한 방향으로만 가면 지지/저항이랄 게 없다
  const ramp = Array.from({ length: 60 }, (_, i) => 10000 + i * 100);
  const sr3 = supportResistance(ramp, { k: 4 });
  ok('내내 오르기만 하면 저항선이 없다', sr3.resistance.length === 0, JSON.stringify(sr3.resistance));

  ok('자료가 모자라면 빈 결과', supportResistance([1, 2, 3], { k: 4 }).support.length === 0);
  ok('빈 배열도 터지지 않는다', supportResistance([]).support.length === 0);
}

/* ───────────────── 9. 실데이터 ───────────────── */
console.log('\n[9] 실데이터 — 삼성전자');
{
  const { readFile } = await import('node:fs/promises');
  const raw = await readFile('dokkaebi/data/prices/005930.json', 'utf8')
    .then(JSON.parse).catch(() => null);
  if (!raw) console.log('  (시세 파일 없음 — 건너뜀)');
  else {
    const win = raw.close.slice(-250);
    const sr = supportResistance(win, { k: 5, volume: raw.volume ? raw.volume.slice(-250) : null });
    const lo = Math.min(...win), hi = Math.max(...win);
    ok('모든 선이 최근 1년 가격 범위 안',
      [...sr.support, ...sr.resistance].every((l) => l.price >= lo && l.price <= hi),
      JSON.stringify([...sr.support, ...sr.resistance].map((l) => Math.round(l.price))));
    ok('지지선이 저항선보다 낮다',
      !sr.support.length || !sr.resistance.length
      || sr.support[0].price < sr.resistance[sr.resistance.length - 1].price);
    ok('강도는 유한한 양수',
      [...sr.support, ...sr.resistance].every((l) => Number.isFinite(l.strength) && l.strength > 0));

    if (raw.volume) {
      const v = volumeStats(raw.volume);
      ok('거래량 배율이 말이 되는 범위', v.ratio > 0.05 && v.ratio < 50, String(v.ratio));
    } else {
      console.log('  (거래량 아직 수집 전 — 워크플로 실행 후 채워짐)');
    }
  }
}

/* ───────────────── 10. ema ───────────────── */
console.log('\n[10] ema — 지수이동평균');
{
  const v = [1, 2, 3, 4, 5, 6];
  const e3 = ema(v, 3);
  ok('앞부분은 null', e3[0] === null && e3[1] === null);
  // 시작점은 앞 3개의 단순평균 = 2
  ok('첫 값은 단순평균으로 앉힌다', near(e3[2], 2), String(e3[2]));
  // k = 2/4 = 0.5 → 4*0.5 + 2*0.5 = 3
  ok('그 다음부터 지수평활', near(e3[3], 3), String(e3[3]));
  ok('계속 이어진다', near(e3[4], 4) && near(e3[5], 5), JSON.stringify(e3));
  ok('길이가 원본과 같다', e3.length === v.length);

  // 값이 죽 같으면 EMA 도 그 값에 머문다
  const flat = new Array(20).fill(7);
  ok('평평하면 그 값 그대로', ema(flat, 5).slice(4).every((x) => near(x, 7)));
  ok('자료가 모자라면 전부 null', ema([1, 2], 5).every((x) => x === null));
  ok('빈 배열도 터지지 않는다', ema([], 5).length === 0);
}

/* ───────────────── 11. rsi ───────────────── */
console.log('\n[11] rsi — 와일더 방식');
{
  // 끝까지 오르기만 하면 내린 날이 없다 → RS 가 무한대 → 100
  const up = Array.from({ length: 40 }, (_, i) => 100 + i);
  const ru = rsi(up, 14);
  ok('내내 오르면 100', near(ru[ru.length - 1], 100), String(ru[ru.length - 1]));
  const down = Array.from({ length: 40 }, (_, i) => 100 - i);
  ok('내내 내리면 0', near(rsi(down, 14).at(-1), 0), String(rsi(down, 14).at(-1)));

  /*
   * 같은 폭으로 오르내리면 평균상승과 평균하락이 거의 같아 50 언저리에 머문다.
   * 정확히 50 은 아니다 — 와일더 평활은 마지막 날이 오른 날이냐 내린 날이냐에
   * 따라 한쪽으로 조금 기운 채 끝난다. 그래서 '한 점이 50'이 아니라
   * '띠 안에서 논다'로 확인한다.
   */
  const zig = [];
  for (let i = 0; i < 40; i++) zig.push(100 + (i % 2 ? 1 : 0));
  const rz = rsi(zig, 14).slice(-10);
  ok('같은 폭으로 오르내리면 50 언저리에 머문다',
    rz.every((x) => x > 45 && x < 55), JSON.stringify(rz.map((x) => x.toFixed(1))));

  ok('앞 period 칸은 null', rsi(up, 14).slice(0, 14).every((x) => x === null));
  ok('첫 값이 period 자리에서 나온다', rsi(up, 14)[14] !== null);
  ok('길이가 원본과 같다', rsi(up, 14).length === up.length);
  ok('자료가 모자라면 전부 null', rsi([1, 2, 3], 14).every((x) => x === null));

  /*
   * 널리 도는 예제 수열로 손계산과 맞춰 본다. 손으로 센 값은
   *   상승합 3.34 / 하락합 1.40 → 평균 0.238571 / 0.100000
   *   RS = 2.385714 → RSI = 100 − 100/3.385714 = 70.4641
   * 이고, 다음 날(−0.28)까지 평활하면 66.2496 이다.
   *
   * 이 두 값이 '평활 계수를 EMA 것(2/(n+1))으로 잘못 쓴' 흔한 실수를 걸러낸다.
   * 그렇게 쓰면 두 번째 값이 66.25 가 아니라 62.51 로 나온다.
   */
  const wilder = [
    44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08,
    45.89, 46.03, 45.61, 46.28, 46.28, 46.00, 46.03, 46.41, 46.22, 45.64,
  ];
  const rw = rsi(wilder, 14);
  ok('손계산 첫 값 70.4641 과 맞는다', Math.abs(rw[14] - 70.4641) < 0.001, String(rw[14]));
  ok('그 다음 값 66.2496 과 맞는다', Math.abs(rw[15] - 66.2496) < 0.001, String(rw[15]));
  // EMA 계수를 썼다면 62.51 이 나온다 — 그 자리와 확실히 떨어져 있는지 본다
  ok('EMA 계수(2/15)를 쓴 값(62.51)이 아니다', Math.abs(rw[15] - 62.51) > 3, String(rw[15]));

  ok('모든 값이 0~100 사이', rsi(wilder, 14).filter((x) => x !== null).every((x) => x >= 0 && x <= 100));
}

/* ───────────────── 12. macd ───────────────── */
console.log('\n[12] macd — 12/26/9');
{
  const v = Array.from({ length: 120 }, (_, i) => 100 + Math.sin(i / 7) * 10 + i * 0.2);
  const m = macd(v);
  ok('세 줄 다 원본 길이', m.macd.length === v.length && m.signal.length === v.length && m.hist.length === v.length);
  ok('MACD 는 26번째부터', m.macd[24] === null && m.macd[25] !== null, `${m.macd[24]} / ${m.macd[25]}`);
  ok('신호선은 MACD 보다 늦게 시작', m.signal.findIndex((x) => x !== null) > m.macd.findIndex((x) => x !== null));

  // 히스토그램은 정의상 MACD − 신호선이다
  const bad = m.hist.map((h, i) => (h === null ? 0 : Math.abs(h - (m.macd[i] - m.signal[i])))).filter((d) => d > 1e-12);
  ok('히스토그램 = MACD − 신호선', bad.length === 0, String(bad.length));
  ok('둘 다 있는 칸에서만 히스토그램이 나온다',
    m.hist.every((h, i) => (h === null) === (m.macd[i] === null || m.signal[i] === null)));

  // 죽 오르기만 하면 단기 EMA 가 장기 EMA 위에 있다 → MACD 양수
  const rise = Array.from({ length: 80 }, (_, i) => 100 + i);
  ok('내내 오르면 MACD 가 양수', macd(rise).macd.at(-1) > 0, String(macd(rise).macd.at(-1)));
  ok('내내 내리면 MACD 가 음수', macd(rise.slice().reverse()).macd.at(-1) < 0);

  // 평평하면 둘 다 0
  const flat = new Array(80).fill(50);
  const mf = macd(flat);
  ok('평평하면 MACD 도 히스토그램도 0', near(mf.macd.at(-1), 0) && near(mf.hist.at(-1), 0),
    `${mf.macd.at(-1)} / ${mf.hist.at(-1)}`);

  ok('자료가 모자라면 전부 null', macd([1, 2, 3]).macd.every((x) => x === null));
  ok('빈 배열도 터지지 않는다', macd([]).macd.length === 0);
}

/* ───────────────── 13. 실데이터 RSI·MACD ───────────────── */
console.log('\n[13] 실데이터 — 삼성전자 RSI·MACD');
{
  const { readFile: rf } = await import('node:fs/promises');
  const raw = await rf('dokkaebi/data/prices/005930.json', 'utf8').then(JSON.parse).catch(() => null);
  if (!raw) console.log('  (시세 파일 없음 — 건너뜀)');
  else {
    const r = rsi(raw.close, 14).filter((x) => x !== null);
    ok('RSI 가 전부 0~100 사이', r.every((x) => x >= 0 && x <= 100),
      `${Math.min(...r).toFixed(1)} ~ ${Math.max(...r).toFixed(1)}`);
    ok('RSI 가 한 값에 붙박이지 않는다', new Set(r.map((x) => x.toFixed(0))).size > 20);

    const m = macd(raw.close);
    const h = m.hist.filter((x) => x !== null);
    ok('히스토그램에 양수와 음수가 모두 있다', h.some((x) => x > 0) && h.some((x) => x < 0));
    ok('MACD 가 종가 대비 지나치게 크지 않다',
      Math.max(...m.macd.filter((x) => x !== null).map(Math.abs)) < raw.close.at(-1) * 0.5);
  }
}

console.log('\n' + '─'.repeat(52));
console.log(`통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
