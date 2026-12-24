/*
 * 엔진 검증 스크립트 — 의존성 없이 `node scripts/test-engine.mjs`로 실행.
 *
 * 백테스트 엔진은 눈으로 검증하기 어려우므로, 결과를 손으로 계산할 수 있는
 * 케이스(섀넌의 원래 사고실험 등)와 회계 항등식으로 검증한다.
 */

import {
  runBacktest, runComparison, computeOrders, alignSeries, driftSeverity, driftLabel,
  computeShortOrders, shortSell, usSell, DEFAULT_SHORT_RULE,
  normalizeWeights, checkBands, DEFAULT_COSTS,
  estimateMoments, shrinkCov, kellyWeights, kellyGrowthRatio,
  accrueCashInterest,
} from '../dokkaebi/engine.js';

let pass = 0, fail = 0;
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${detail}`); }
}

/** 연속 영업일 날짜 n개 생성 */
function mkDates(n, from = '2020-01-01') {
  const out = [];
  const d = new Date(from + 'T00:00:00Z');
  while (out.length < n) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

const NOCOST = { buyBps: 0, sellBps: 0, taxBps: 0, slippageBps: 0 };

/* ───────────────── 1. 섀넌의 사고실험 (×2 / ×0.5 교대) ───────────────── */
console.log('\n[1] 섀넌의 도깨비 — 기대성장 0인 자산에서 리밸런싱이 수익을 만드는가');
{
  const N = 201;
  const dates = mkDates(N);
  const px = [100];
  for (let i = 1; i < N; i++) px.push(i % 2 === 1 ? px[i - 1] * 2 : px[i - 1] / 2);

  const base = {
    dates, prices: { A: px },
    targets: { A: 0.5 }, cashTarget: 0.5,
    initialCapital: 1e6, integerShares: false,
    costs: NOCOST, cashYieldPct: 0,
    rule: { mode: 'periodic', period: 'daily', absBand: 0, relBand: 0, minHoldDays: 0 },
  };

  const cmp = runComparison(base);

  // Buy&Hold: 주가가 제자리(짝수 스텝)로 돌아오므로 원금 그대로
  ok('Buy&Hold는 제자리(수익률 ≈ 0)', near(cmp.hold.metrics.totalReturn, 0, 1e-9),
    `실제=${cmp.hold.metrics.totalReturn}`);

  // 도깨비: 2스텝마다 ×1.125 → 100스텝(=50사이클) 후 1.125^100
  const expected = Math.pow(1.125, (N - 1) / 2);
  ok('도깨비는 이론값 1.125^n 과 일치', near(cmp.demon.metrics.end / 1e6, expected, 1e-9),
    `실제=${cmp.demon.metrics.end / 1e6} 기대=${expected}`);

  ok('리밸런싱 보너스 > 0', cmp.bonus.cagr > 0, `보너스=${cmp.bonus.cagr}`);
  console.log(`     → 도깨비 CAGR ${(cmp.demon.metrics.cagr * 100).toFixed(1)}% vs 보유 ${(cmp.hold.metrics.cagr * 100).toFixed(1)}%`);
}

/* ───────────────── 2. 회계 항등식 ───────────────── */
console.log('\n[2] 회계 항등식 — 평가금액 = 현금 + 보유주식 평가액');
{
  const N = 300;
  const dates = mkDates(N);
  let s = 50000;
  const px = [s];
  let seed = 42;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  for (let i = 1; i < N; i++) { s *= Math.exp((rnd() - 0.5) * 0.08); px.push(s); }

  const r = runBacktest({
    dates, prices: { A: px },
    targets: { A: 0.6 }, cashTarget: 0.4,
    initialCapital: 1e7, integerShares: true,
    costs: DEFAULT_COSTS, cashYieldPct: 0,
    rule: { mode: 'band', period: 'monthly', absBand: 5, relBand: 0, minHoldDays: 0 },
  });

  const lastVal = r.final.cash + r.final.shares.A * px[N - 1];
  ok('최종 평가금액이 자산곡선 마지막 값과 일치', near(lastVal, r.metrics.end, 1e-9));
  ok('현금이 음수가 된 적 없음', r.cash.every((c) => c >= -1e-6));
  ok('보유 주수가 정수', Number.isInteger(r.final.shares.A), `실제=${r.final.shares.A}`);
  ok('리밸런싱이 실제로 발생', r.metrics.rebalances > 0, `횟수=${r.metrics.rebalances}`);
}

/* ───────────────── 3. 거래비용은 성과를 깎는다 ───────────────── */
console.log('\n[3] 거래비용 — 비용이 크면 CAGR이 낮아지고, 밴드가 좁을수록 매매가 잦다');
{
  const N = 500;
  const dates = mkDates(N);
  let seed = 7;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  let s = 70000;
  const px = [s];
  for (let i = 1; i < N; i++) { s *= Math.exp((rnd() - 0.5) * 0.10); px.push(s); }

  const common = {
    dates, prices: { A: px }, targets: { A: 0.5 }, cashTarget: 0.5,
    initialCapital: 1e7, integerShares: false, cashYieldPct: 0,
    rule: { mode: 'band', period: 'monthly', absBand: 3, relBand: 0, minHoldDays: 0 },
  };
  const free = runBacktest({ ...common, costs: NOCOST });
  const paid = runBacktest({ ...common, costs: { buyBps: 15, sellBps: 15, taxBps: 50, slippageBps: 20 } });

  ok('무비용 성과 > 고비용 성과', free.metrics.cagr > paid.metrics.cagr,
    `${free.metrics.cagr} vs ${paid.metrics.cagr}`);
  ok('비용 합계가 0보다 큼', paid.metrics.totalCost > 0);

  const tight = runBacktest({ ...common, costs: NOCOST, rule: { ...common.rule, absBand: 1 } });
  const wide = runBacktest({ ...common, costs: NOCOST, rule: { ...common.rule, absBand: 15 } });
  ok('좁은 밴드가 넓은 밴드보다 매매 잦음', tight.metrics.rebalances > wide.metrics.rebalances,
    `${tight.metrics.rebalances} vs ${wide.metrics.rebalances}`);
}

/* ───────────────── 4. 시계열 정렬 ───────────────── */
console.log('\n[4] alignSeries — 상장일이 다른 종목은 공통 거래일로 교집합');
{
  const d1 = mkDates(100);
  const d2 = d1.slice(40);
  const map = {
    A: { dates: d1, close: d1.map(() => 1000) },
    B: { dates: d2, close: d2.map(() => 2000) },
  };
  const a = alignSeries(map, ['A', 'B']);
  ok('교집합 길이가 짧은 쪽과 같음', a.dates.length === d2.length, `${a.dates.length} vs ${d2.length}`);
  ok('두 종목 가격 배열 길이 일치', a.prices.A.length === a.prices.B.length);

  // 며칠짜리 구간을 직접 지정해 보고 싶다는 요구로 하한을 30일 → 2일로 낮췄다.
  // 대신 '짧아서 무의미한 연율화 지표'는 화면이 경고한다(app.js 의 shortWarn).
  const wk = mkDates(100).slice(10, 15);              // 5거래일
  const short = alignSeries(
    { A: { dates: d1, close: d1.map((_, i) => 1000 + i) } },
    ['A'], { start: wk[0], end: wk[wk.length - 1] });
  ok('5거래일 구간도 통과', short.dates.length === 5, `${short.dates.length}일`);

  // 그래도 1일은 수익률이 하나도 안 나오므로 막아야 한다
  let blocked = '';
  try {
    alignSeries({ A: { dates: d1, close: d1.map(() => 1000) } }, ['A'],
      { start: d1[10], end: d1[10] });
  } catch (e) { blocked = e.message; }
  ok('1거래일은 거부', blocked.includes('최소 2일'), blocked || '예외가 안 났다');
}

/* ───────────────── 4-2. 목표 0% / 음수 목표 ───────────────── */
console.log('\n[4-2] 목표비중 0% 인데 들고 있으면 — 전량 정리 대상인가');
{
  /*
   * 예전에는 상대밴드 조건에 `wTgt > 0` 가드가 있어 목표 0% 인 종목이 영영
   * 밴드 안으로 보고됐다. 켈리는 0% 비중을 흔하게 내놓으므로(제외된 종목)
   * 그 비중을 적용하면 정리해야 할 종목을 계속 들고 있으라고 말하게 된다.
   */
  const targets = { A: 0.4, B: 0.3, C: 0 };
  const prices = { A: 100, B: 100, C: 100 };
  const base = { holdings: { A: 300, B: 200, C: 500 }, cash: 0, prices, targets,
    cashTarget: 0.3, costs: NOCOST, integerShares: true };

  const r = computeOrders({ ...base, absBand: 0, relBand: 25 });
  const c = r.rows.find((x) => x.code === 'C');
  ok('목표 0% 인데 보유 중 → mustExit', c.mustExit === true);
  ok('밴드 이탈로 잡힌다', c.breached === true);
  ok('전량 매도 지시', c.side === 'sell' && c.qty === 500, `${c.side} ${c.qty}`);
  ok('목표 주수는 0', c.targetShares === 0, String(c.targetShares));
  ok('목표비중이 0 이면 목표 주수도 0', c.idealShares === 0, String(c.idealShares));

  // 안 들고 있으면 정리할 것도 없다
  const none = computeOrders({ ...base, holdings: { A: 300, B: 200, C: 0 }, absBand: 0, relBand: 25 });
  const c2 = none.rows.find((x) => x.code === 'C');
  ok('목표 0% 이고 보유도 0 이면 조용하다', c2.mustExit === false && c2.breached === false);

  // 밴드를 아예 끄면(둘 다 0) 판정하지 않는다 — 기존 규칙과 어긋나지 않게
  const off = computeOrders({ ...base, absBand: 0, relBand: 0 });
  ok('밴드를 끄면 전량 정리도 발동하지 않는다',
    off.rows.find((x) => x.code === 'C').breached === false);

  // 절대밴드만 켜도 잡힌다
  const abs = computeOrders({ ...base, absBand: 5, relBand: 0 });
  ok('절대밴드만 켜도 잡힌다', abs.rows.find((x) => x.code === 'C').breached === true);

  /*
   * 음수 목표는 공매도 지시라 낼 수 없다. 0 으로 보고 전량 정리로 다룬다 —
   * 팔 수 있는 데까지가 그 목표에 가장 가깝다.
   */
  const neg = computeOrders({ ...base, targets: { A: 0.4, B: 0.3, C: -0.2 }, absBand: 0, relBand: 25 });
  const cn = neg.rows.find((x) => x.code === 'C');
  ok('음수 목표는 0 으로 본다', cn.weightTarget === 0, String(cn.weightTarget));
  ok('음수였다는 사실은 남긴다', cn.targetNegative === true);
  ok('음수 목표도 전량 정리', cn.side === 'sell' && cn.qty === 500, `${cn.side} ${cn.qty}`);
  ok('양수 목표에는 표시가 안 붙는다',
    neg.rows.find((x) => x.code === 'A').targetNegative === false);

  // 순위와 표기 — 화면과 알림이 같은 판단을 쓰도록 엔진이 정한다
  const a = r.rows.find((x) => x.code === 'A');
  ok('전량 정리가 가장 시급하다', driftSeverity(c) > driftSeverity(a),
    `${driftSeverity(c)} vs ${driftSeverity(a)}`);
  ok('전량 정리는 %로 말하지 않는다', driftLabel(c) === '목표 0%', driftLabel(c));
  ok('보통 종목은 부호 붙은 %', /^[+-]\d+\.\d%$/.test(driftLabel(a)), driftLabel(a));
}

/* ───────────────── 5. 실전 주문 계산 ───────────────── */
console.log('\n[5] computeOrders — 주문 실행 후 비중이 목표에 수렴하는가');
{
  const targets = { '005930': 0.3, '000660': 0.3 };
  const prices = { '005930': 70000, '000660': 180000 };
  const holdings = { '005930': 100, '000660': 10 }; // 700만 + 180만
  const cash = 3000000;

  const res = computeOrders({ holdings, cash, prices, targets, cashTarget: 0.4, absBand: 5, relBand: 0 });

  ok('총 평가금액 계산', near(res.total, 700e4 + 180e4 + 300e4, 1e-9), `실제=${res.total}`);
  ok('과대 비중 종목은 매도 지시', res.rows.find((r) => r.code === '005930').side === 'sell');
  ok('과소 비중 종목은 매수 지시', res.rows.find((r) => r.code === '000660').side === 'buy');
  ok('밴드 이탈 감지', res.breached === true);

  // 주문을 실제로 반영했을 때 비중이 목표에 근접해야 한다
  const after = {};
  for (const r of res.rows) after[r.code] = r.targetShares;
  const afterVal = Object.keys(after).reduce((a, c) => a + after[c] * prices[c], 0);
  const afterCash = res.total - afterVal;
  for (const c in targets) {
    const w = (after[c] * prices[c]) / res.total;
    ok(`  ${c} 비중이 목표에 수렴(정수 주수 오차 이내)`, Math.abs(w - targets[c]) < 0.02,
      `w=${w.toFixed(4)} 목표=${targets[c]}`);
  }
  ok('잔여 현금이 음수가 아님', afterCash >= -1e-6, `현금=${afterCash}`);
}

console.log('\n[5-2] computeOrders — 밴드를 벗어난 종목만 주문하는가');
{
  /*
   * 세 종목 중 하나만 상대밴드(±25%)를 벗어나게 만든다.
   * 나머지 둘은 목표에서 조금 어긋나 있어 "전 종목 되돌리기" 였다면
   * 주문이 나왔을 상태다.
   */
  const targets = { A: 0.3, B: 0.3, C: 0.3 };
  const prices = { A: 10000, B: 10000, C: 10000 };
  // 총 1,000만원 기준: 목표는 각 300주(300만원)
  const holdings = { A: 450, B: 310, C: 290 };   // A만 +50% 이탈, B/C 는 ±3.3%
  const cash = 1000000 - 0;                       // 100만
  const base = { holdings, cash, prices, targets, cashTarget: 0.1, absBand: 0, relBand: 25 };

  const res = computeOrders(base);
  const byCode = Object.fromEntries(res.rows.map((r) => [r.code, r]));

  ok('A 만 밴드를 벗어났다', byCode.A.breached === true && !byCode.B.breached && !byCode.C.breached,
    `A=${byCode.A.driftRel.toFixed(1)}% B=${byCode.B.driftRel.toFixed(1)}% C=${byCode.C.driftRel.toFixed(1)}%`);
  ok('A 에만 주문이 난다', byCode.A.side === 'sell' && byCode.A.qty > 0);
  ok('B 는 건드리지 않는다', byCode.B.side === 'hold' && byCode.B.qty === 0, `side=${byCode.B.side} qty=${byCode.B.qty}`);
  ok('C 도 건드리지 않는다', byCode.C.side === 'hold' && byCode.C.qty === 0, `side=${byCode.C.side} qty=${byCode.C.qty}`);
  ok('건드리지 않은 종목의 목표주수 = 현재주수', byCode.B.targetShares === 310 && byCode.C.targetShares === 290);
  /*
   * idealShares 는 '목표비중대로라면 몇 주'다. 밴드 안이라 주문하지 않는
   * 종목도 이 값은 목표를 가리켜야 한다 — targetShares 와 섞이면 화면의
   * '목표 주수' 칸이 '지금 주수'를 되풀이하게 된다.
   */
  // 총자산은 주식 1,050만 + 현금 100만 = 1,150만. 목표 30% 는 345만원 = 345주다.
  const want30 = Math.floor((0.3 * res.total) / prices.A);
  ok('밴드 안이어도 목표 주수는 목표비중을 가리킨다',
    want30 === 345 && byCode.B.idealShares === 345 && byCode.C.idealShares === 345,
    `기대=${want30} B=${byCode.B.idealShares}(보유 310) C=${byCode.C.idealShares}(보유 290)`);
  ok('이탈 종목은 목표 주수와 주문 후 주수가 같다',
    byCode.A.idealShares === byCode.A.targetShares,
    `ideal=${byCode.A.idealShares} target=${byCode.A.targetShares}`);
  ok('목표 주수는 내림 — 없는 주수를 지어내지 않는다',
    res.rows.every((r) => r.idealShares <= (r.weightTarget * res.total) / r.price + 1e-9),
    JSON.stringify(res.rows.map((r) => [r.code, r.idealShares])));
  ok('이탈 종목은 목표비중으로 수렴', Math.abs((byCode.A.targetShares * prices.A) / res.total - 0.3) < 0.02,
    `w=${((byCode.A.targetShares * prices.A) / res.total).toFixed(4)}`);

  // 비용과 잔여 현금이 실제로 낼 주문만 반영해야 한다 — 안 내는 주문의 비용이 섞이면 안 된다
  const all = computeOrders({ ...base, onlyBreached: false });
  ok('부분 리밸런싱 비용 < 전 종목 리밸런싱 비용', res.estCost < all.estCost,
    `부분=${res.estCost.toFixed(0)} 전체=${all.estCost.toFixed(0)}`);
  const sold = byCode.A.amount;
  ok('주문 후 현금이 A 매도분만 반영', Math.abs(res.cashAfter - (cash + sold - res.estCost)) < 1e-6,
    `cashAfter=${res.cashAfter.toFixed(2)}`);

  // onlyBreached:false 는 종전대로 전 종목을 되돌린다
  const allBy = Object.fromEntries(all.rows.map((r) => [r.code, r]));
  ok('onlyBreached:false 면 B/C 에도 주문이 난다', allBy.B.side !== 'hold' && allBy.C.side !== 'hold',
    `B=${allBy.B.side} C=${allBy.C.side}`);

  // 아무것도 벗어나지 않으면 주문이 없다
  const calm = computeOrders({ ...base, holdings: { A: 300, B: 305, C: 295 } });
  ok('밴드 안이면 주문 없음', calm.rows.every((r) => r.side === 'hold' && r.qty === 0));
  ok('그때 예상 비용은 0', calm.estCost === 0, `estCost=${calm.estCost}`);
  ok('그때 breached 도 false', calm.breached === false);
}

console.log('\n[5-3] 리밸런싱 이력의 자산 기록 — 화면에 올리기 전에 의미를 못박는다');
{
  /*
   * 이력 표에 '자산'을 표시하려면 events[].valueBefore 가 정확히 무엇인지
   * 정해져 있어야 한다. 라벨을 잘못 붙이면 사용자가 매매 후 잔액으로 오해한다.
   *
   * 회계상 성립해야 하는 식:  valueBefore − cost = equity[그날]
   * (매매 자체는 자산을 옮길 뿐이고, 줄어드는 것은 비용뿐이다)
   */
  const n = 240;
  // 실제로 이어지는 날짜여야 한다. %12/%28 같은 식으로 만들면 날짜가 중복되고
  // 역순이 섞여서, 날짜로 인덱스를 찾는 검증 자체가 성립하지 않는다.
  const dates = Array.from({ length: n }, (_, i) =>
    new Date(Date.UTC(2020, 0, 2 + i)).toISOString().slice(0, 10));
  // 서로 반대로 움직이게 만들어 리밸런싱이 자주 일어나게 한다
  const A = [], B = [];
  for (let i = 0; i < n; i++) { A.push(10000 * (1 + 0.6 * Math.sin(i / 7))); B.push(10000 * (1 + 0.6 * Math.cos(i / 5))); }
  const r = runBacktest({
    dates, prices: { A, B }, targets: { A: 0.3, B: 0.3 }, cashTarget: 0.4,
    initialCapital: 10000000,
    rule: { mode: 'band', period: 'monthly', absBand: 0, relBand: 10, minHoldDays: 0 },
  });
  ok('리밸런싱이 여러 번 일어난다', r.events.length >= 5, `${r.events.length}회`);

  const idx = Object.fromEntries(dates.map((d, i) => [d, i]));
  let worst = 0;
  for (const e of r.events) worst = Math.max(worst, Math.abs(e.valueBefore - e.cost - r.equity[idx[e.date]]));
  ok('valueBefore − cost = 그날 자산 (매매 직전 자산이 맞다)', worst < 1e-6, `최대 오차 ${worst}`);

  ok('valueBefore 는 모두 양수', r.events.every((e) => e.valueBefore > 0));
  ok('비용은 자산보다 훨씬 작다', r.events.every((e) => e.cost < e.valueBefore * 0.05));

  // 이력에 표시할 '직전 대비'가 계산 가능한지 — 날짜 순서가 보장되어야 한다
  const asc = r.events.every((e, i, a) => i === 0 || a[i - 1].date <= e.date);
  ok('이벤트는 날짜 오름차순', asc);
}

/* ───────────────── 6. 밴드 판정 / 비중 정규화 ───────────────── */
console.log('\n[6] 유틸 — checkBands, normalizeWeights');
{
  ok('절대 밴드 초과 감지', checkBands({ A: 0.60 }, { A: 0.50 }, 5, 0).breached === true);
  ok('절대 밴드 이내는 통과', checkBands({ A: 0.52 }, { A: 0.50 }, 5, 0).breached === false);
  ok('상대 밴드 초과 감지', checkBands({ A: 0.13 }, { A: 0.10 }, 0, 25).breached === true);

  const { targets, cashTarget } = normalizeWeights({ A: 30, B: 30 }, 40);
  ok('정규화 합 = 1', near(targets.A + targets.B + cashTarget, 1, 1e-12));
  ok('정규화 비율 유지', near(targets.A, 0.3, 1e-12));
}

/* ───────────────── 7. 켈리 기준 ───────────────── */
console.log('\n[6-2] 도깨비와 켈리가 같은 답에 도달하는가 — 이론 설명 탭이 주장하는 값');
{
  /*
   * 이론 설명 탭에 "섀넌의 50:50 이 사실 이 자산의 전체 켈리 비중"이라고 써 두었다.
   * 화면에 숫자를 적어 놓고 검증하지 않으면 나중에 틀린 채로 남는다. 여기서 확인한다.
   *
   * 자산: 50% 확률로 ×2(수익률 +1), 50% 확률로 ×0.5(수익률 −0.5)
   * 기하성장률 g(f) = ½·ln(1+f) + ½·ln(1−f/2)
   */
  const g = (f) => 0.5 * Math.log(1 + f) + 0.5 * Math.log(1 - f / 2);

  // 해석해: g'(f) = 0.5/(1+f) − 0.25/(1−f/2) = 0  →  f = 0.5
  let best = 0, bestG = -Infinity;
  for (let f = 0; f <= 0.99; f += 0.0001) {
    const v = g(f);
    if (v > bestG) { bestG = v; best = f; }
  }
  ok('섀넌 자산의 전체 켈리 비중 f* = 0.5', near(best, 0.5, 1e-3), `실제=${best.toFixed(4)}`);
  ok("f*에서 도함수가 0", near(0.5 / (1 + 0.5) - 0.25 / (1 - 0.25), 0, 1e-12));

  // 그 성장률은 사고실험의 ×1.125 와 같은 값이어야 한다
  ok('g(0.5) = 0.058892', near(g(0.5), 0.0588915, 1e-6), `실제=${g(0.5).toFixed(7)}`);
  ok('2스텝 성장 = ln(1.125) — 도깨비의 ×1.125 와 일치',
    near(2 * g(0.5), Math.log(1.125), 1e-12), `실제=${(2 * g(0.5)).toFixed(9)} vs ${Math.log(1.125).toFixed(9)}`);

  // 과대 베팅의 벌칙이 비대칭이라는 주장도 확인한다
  ok('켈리의 2배(f=1)를 걸면 성장률 0', near(g(1), 0, 1e-12), `실제=${g(1)}`);
  ok('그 너머는 마이너스', g(1.2) < 0);
  ok('절반만 걸면 성장률은 조금만 준다', g(0.25) > 0.75 * g(0.5));
}

console.log('\n[7] 켈리 기준 — 소프의 하프 켈리');
{
  // 단일자산 이론값: f* = (μ−r)/σ²
  const mu = [0.0008], cov = [[0.0004]], rf = 0.0001;
  const k = kellyWeights({ mu, cov, riskFree: rf, fraction: 1, longOnly: false, maxTotal: 0, shrink: 0 });
  ok('단일자산 전체 켈리 = (μ−r)/σ²', near(k.full[0], (0.0008 - 0.0001) / 0.0004, 1e-9),
    `실제=${k.full[0]}`);

  const half = kellyWeights({ mu, cov, riskFree: rf, fraction: 0.5, longOnly: false, maxTotal: 0, shrink: 0 });
  ok('하프 켈리는 전체의 정확히 절반', near(half.scaled[0], k.full[0] / 2, 1e-12));

  // 소프의 근거: 초과 성장률은 3/4 유지, 변동성은 절반
  const exFull = k.growthFullAnn - k.riskFreeAnn;
  const exHalf = half.growthScaledAnn - half.riskFreeAnn;
  ok('하프 켈리 초과성장률 = 전체의 3/4', near(exHalf / exFull, 0.75, 1e-9),
    `비율=${(exHalf / exFull).toFixed(6)}`);
  ok('하프 켈리 변동성 = 전체의 절반', near(half.volScaledAnn, k.volFullAnn / 2, 1e-9));
  ok('kellyGrowthRatio(0.5) = 0.75', near(kellyGrowthRatio(0.5), 0.75, 1e-12));
  ok('kellyGrowthRatio(1) = 1', near(kellyGrowthRatio(1), 1, 1e-12));
  console.log(`     → 전체 켈리 성장률 ${(k.growthFullAnn * 100).toFixed(1)}% / 변동성 ${(k.volFullAnn * 100).toFixed(1)}%`);
  console.log(`     → 하프 켈리 성장률 ${(half.growthScaledAnn * 100).toFixed(1)}% / 변동성 ${(half.volScaledAnn * 100).toFixed(1)}%`);
}
{
  // 무상관 동일자산 2개는 각각 단일자산과 같은 비중을 가진다
  const k = kellyWeights({
    mu: [0.0006, 0.0006], cov: [[0.0004, 0], [0, 0.0004]],
    riskFree: 0, fraction: 1, longOnly: false, maxTotal: 0, shrink: 0,
  });
  ok('무상관 동일자산은 각각 μ/σ²', near(k.full[0], 0.0006 / 0.0004, 1e-9) && near(k.full[1], k.full[0], 1e-12));
}
{
  // 기대수익이 음수인 종목은 롱온리에서 제외된다
  const k = kellyWeights({
    mu: [0.0008, -0.0005], cov: [[0.0004, 0], [0, 0.0004]],
    riskFree: 0, fraction: 0.5, longOnly: true, maxTotal: 0, shrink: 0,
  });
  ok('음수 기대수익 종목은 롱온리에서 제외', k.scaled[1] === 0 && k.dropped.includes(1),
    `비중=${k.scaled[1]} dropped=${k.dropped}`);
  ok('남은 종목 비중은 유지', k.scaled[0] > 0);
}
{
  // 레버리지 상한
  const k = kellyWeights({
    mu: [0.002], cov: [[0.0002]], riskFree: 0,
    fraction: 0.5, longOnly: true, maxTotal: 1, shrink: 0,
  });
  ok('주식 합계가 상한을 넘지 않음', k.stockWeight <= 1 + 1e-12, `합계=${k.stockWeight}`);
  ok('상한 적용 표시', k.capped === true);
  ok('현금비중 = 1 − 주식비중', near(k.cashWeight, 1 - k.stockWeight, 1e-12));
  // 상한에 걸리면 이론 항등식이 깨지므로 실제 비율을 따로 알려줘야 한다
  ok('상한 시 실제 유지율 ≠ 이론값', Math.abs(k.retention - kellyGrowthRatio(0.5)) > 1e-6,
    `실제=${k.retention.toFixed(4)} 이론=${kellyGrowthRatio(0.5)}`);
  ok('상한 시 실제 변동성비 ≠ 켈리 비율', Math.abs(k.volRatio - 0.5) > 1e-6,
    `실제=${k.volRatio.toFixed(4)}`);
}
{
  // 상한에 걸리지 않으면 실제 비율이 이론값과 정확히 일치해야 한다
  const k = kellyWeights({
    mu: [0.0004], cov: [[0.0004]], riskFree: 0,
    fraction: 0.5, longOnly: true, maxTotal: 1, shrink: 0,
  });
  ok('상한 미적용', k.capped === false, `합계=${k.stockWeight}`);
  ok('실제 유지율 = 2c−c² = 0.75', near(k.retention, 0.75, 1e-9), `실제=${k.retention}`);
  ok('실제 변동성비 = c = 0.5', near(k.volRatio, 0.5, 1e-9), `실제=${k.volRatio}`);
}
{
  // 축소는 비대각만 줄인다
  const c = shrinkCov([[4, 2], [2, 9]], 0.25);
  ok('축소: 대각 보존', c[0][0] === 4 && c[1][1] === 9);
  ok('축소: 비대각 (1−λ)배', near(c[0][1], 1.5, 1e-12) && near(c[1][0], 1.5, 1e-12));
}
{
  // 상관 1에 가까운 쌍은 축소 없이는 역행렬이 폭주한다 → 축소가 이를 억제하는가
  const cov = [[0.0004, 0.000399], [0.000399, 0.0004]];
  const mu = [0.0008, 0.0006];
  const raw = kellyWeights({ mu, cov, riskFree: 0, fraction: 0.5, longOnly: false, maxTotal: 0, shrink: 0 });
  const shr = kellyWeights({ mu, cov, riskFree: 0, fraction: 0.5, longOnly: false, maxTotal: 0, shrink: 0.3 });
  const mag = (k) => Math.abs(k.scaled[0]) + Math.abs(k.scaled[1]);
  ok('고상관 쌍: 축소가 비중 폭주를 억제', mag(shr) < mag(raw),
    `축소없음=${mag(raw).toFixed(0)} 축소0.3=${mag(shr).toFixed(0)}`);
}
{
  // 실제 가격 시계열에서 모멘트 추정
  const n = 400;
  let seed = 11;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const p = [50000];
  for (let i = 1; i < n; i++) p.push(p[i - 1] * Math.exp((rnd() - 0.5) * 0.04));
  const m = estimateMoments({ A: p }, ['A']);
  ok('표본 수 = 가격수 − 1', m.samples === n - 1);
  ok('분산이 양수', m.cov[0][0] > 0);
  ok('평균이 유한', Number.isFinite(m.mu[0]));
}

/* ───────────────── 현금 파킹 이자 ───────────────── */
console.log('\n[현금 이자] 하루 한 번, 백테스트와 같은 식으로');
{
  const YR = 3.0;
  const daily = Math.pow(1 + YR / 100, 1 / 365) - 1;

  const one = accrueCashInterest({ cash: 10000000, annualPct: YR, from: '2026-09-11', to: '2026-09-12' });
  ok('하루치가 붙는다', one.gain === Math.round(10000000 * daily), `${one.gain} vs ${Math.round(10000000*daily)}`);
  ok('현금이 그만큼 는다', one.cash === 10000000 + one.gain);
  ok('날짜가 오늘로 넘어간다', one.date === '2026-09-12');
  ok('하루치가 810원 언저리', one.gain > 700 && one.gain < 900, String(one.gain));

  /* 백테스트 엔진과 같은 식인가 — 다르면 같은 설정으로 다른 답이 나온다 */
  const ten = accrueCashInterest({ cash: 10000000, annualPct: YR, from: '2026-09-01', to: '2026-09-11' });
  ok('열흘은 복리로 한꺼번에',
    ten.gain === Math.round(10000000 * (Math.pow(1 + daily, 10) - 1)), String(ten.gain));
  ok('열흘치가 하루치의 열 배보다 아주 조금 크다 (복리)',
    ten.gain > one.gain * 10 - 1 && ten.gain < one.gain * 10 + 20, `${ten.gain} vs ${one.gain*10}`);
  ok('며칠인지 알려 준다', ten.days === 10, String(ten.days));

  /* 달력일 기준 — 주말에도 붙는다 (예금 이자가 그렇다) */
  const wk = accrueCashInterest({ cash: 10000000, annualPct: YR, from: '2026-09-11', to: '2026-09-14' });
  ok('금→월 사이 주말도 센다', wk.days === 3, String(wk.days));

  /* 같은 날 두 번 불러도 한 번만 */
  const same = accrueCashInterest({ cash: 10000000, annualPct: YR, from: '2026-09-12', to: '2026-09-12' });
  ok('같은 날에는 붙지 않는다', same.gain === 0 && same.cash === 10000000);
  ok('날짜도 그대로', same.date === '2026-09-12');

  /* 시계가 거꾸로 갔을 때 (시간대 장난) */
  const back = accrueCashInterest({ cash: 10000000, annualPct: YR, from: '2026-09-12', to: '2026-09-10' });
  ok('과거로 가면 아무 일도 없다', back.gain === 0 && back.date === '2026-09-12');

  /* 마이너스 잔고에 예금 이자를 붙이면 빚이 불어난다 — 붙이지 않는다 */
  const neg = accrueCashInterest({ cash: -5000000, annualPct: YR, from: '2026-09-11', to: '2026-09-12' });
  ok('마이너스 잔고에는 붙이지 않는다', neg.gain === 0 && neg.cash === -5000000);
  ok('그래도 날짜는 넘긴다 — 나중에 한꺼번에 터지지 않게', neg.date === '2026-09-12');
  const zero = accrueCashInterest({ cash: 0, annualPct: YR, from: '2026-09-11', to: '2026-09-12' });
  ok('0 원도 마찬가지', zero.gain === 0 && zero.date === '2026-09-12');

  /*
   * 잔고가 적어 하루치가 1원도 안 될 때. 날짜를 넘겨 버리면 영원히 한 푼도
   * 안 붙으므로, 1원이 될 때까지 날짜를 붙잡아 둬야 한다.
   */
  const tiny = accrueCashInterest({ cash: 1000, annualPct: YR, from: '2026-09-11', to: '2026-09-12' });
  ok('하루치가 1원 미만이면 붙이지 않는다', tiny.gain === 0, String(tiny.gain));
  ok('날짜를 붙잡아 둔다', tiny.date === '2026-09-11', tiny.date);
  const tinyLater = accrueCashInterest({ cash: 1000, annualPct: YR, from: '2026-09-11', to: '2026-10-11' });
  ok('며칠 모이면 그때 붙는다', tinyLater.gain >= 1, String(tinyLater.gain));

  /* 이율 0 이면 아무 일도 없다 */
  const off = accrueCashInterest({ cash: 10000000, annualPct: 0, from: '2026-09-11', to: '2026-09-12' });
  ok('이율 0 이면 붙지 않는다', off.gain === 0 && off.cash === 10000000);

  /* 처음이라 기준 날짜가 없으면 — 소급하지 않고 오늘부터 센다 */
  const first = accrueCashInterest({ cash: 10000000, annualPct: YR, from: '', to: '2026-09-12' });
  ok('기준 날짜가 없으면 소급하지 않는다', first.gain === 0 && first.cash === 10000000);
  ok('대신 오늘을 기준으로 잡는다', first.date === '2026-09-12');

  /* 백테스트가 쓰는 식과 문자 그대로 같은지 */
  const engineWay = 10000000 * Math.pow(1 + daily, 7);
  const ours = accrueCashInterest({ cash: 10000000, annualPct: YR, from: '2026-09-05', to: '2026-09-12' });
  ok('백테스트의 복리식과 같은 값', Math.abs(ours.cash - engineWay) < 1,
    `${ours.cash} vs ${engineWay.toFixed(2)}`);
}

/* ───────────────── 초단기: 익절·손절 전량 매도 ───────────────── */
console.log('\n[초단기] 기준단가 대비 +20% 익절 · −10% 손절, 둘 다 전량 매도');
{
  const holdings = [
    { code: 'A', shares: 10, base: 10000 },   // +25% → 익절
    { code: 'B', shares: 20, base: 10000 },   // −12% → 손절
    { code: 'C', shares: 30, base: 10000 },   // +5%  → 그대로
    { code: 'D', shares: 40, base: 10000 },   // 정확히 +20% → 익절 (경계 포함)
    { code: 'E', shares: 50, base: 10000 },   // 정확히 −10% → 손절 (경계 포함)
    { code: 'F', shares: 0,  base: 10000 },   // +30% 인데 주수 0 → 판정만, 주문 없음
    { code: 'G', shares: 10, base: 0 },       // 기준단가 없음 → 판정 안 함
  ];
  const prices = { A: 12500, B: 8800, C: 10500, D: 12000, E: 9000, F: 13000, G: 12000 };
  const res = computeShortOrders({ holdings, prices });
  const by = Object.fromEntries(res.rows.map((r) => [r.code, r]));

  ok('기본 규칙은 +20 / −10', DEFAULT_SHORT_RULE.takePct === 20 && DEFAULT_SHORT_RULE.stopPct === 10);
  ok('+25% 는 익절 매도 전량', by.A.signal === 'take' && by.A.side === 'sell' && by.A.qty === 10,
    JSON.stringify(by.A));
  ok('−12% 는 손절 매도 전량', by.B.signal === 'stop' && by.B.side === 'sell' && by.B.qty === 20,
    JSON.stringify(by.B));
  ok('+5% 는 신호 없음', by.C.signal === null && by.C.side === 'hold' && by.C.qty === 0);
  ok('정확히 +20% 도 익절이다(경계 포함)', by.D.signal === 'take' && by.D.qty === 40, `ret=${by.D.ret}`);
  ok('정확히 −10% 도 손절이다(경계 포함)', by.E.signal === 'stop' && by.E.qty === 50, `ret=${by.E.ret}`);
  ok('주수 0 이면 신호는 남되 주문은 비어 있다', by.F.signal === 'take' && by.F.qty === 0 && by.F.side === 'hold');
  ok('기준단가가 없으면 수익률을 지어내지 않는다', by.G.ret === null && by.G.signal === null);
  ok('수익률은 현재가÷기준단가−1', near(by.A.ret, 0.25) && near(by.B.ret, -0.12));
  ok('신호가 하나라도 있으면 breached', res.breached === true);
  ok('총 평가금액 = Σ 주수×현재가',
    near(res.total, 10 * 12500 + 20 * 8800 + 30 * 10500 + 40 * 12000 + 50 * 9000 + 0 + 10 * 12000));
  // 매도 비용: 수수료 1.2bp + 세금 20bp + 슬리피지 5bp = 26.2bp, 팔 것만 센다
  const sellAmt = by.A.amount + by.B.amount + by.D.amount + by.E.amount;
  ok('비용은 실제로 파는 금액에만 붙는다', near(res.estCost, sellAmt * 26.2 / 1e4, 1e-6),
    `${res.estCost} vs ${sellAmt * 26.2 / 1e4}`);

  /*
   * 원장에 적히는 한 건의 손익. gross 는 비용 전, net 은 비용까지 뺀 값이다.
   * 화면이 따로 세지 않도록 엔진이 한 번만 낸다.
   */
  ok('익절 한 건의 비용·손익', near(by.A.cost, 12500 * 10 * 26.2 / 1e4, 1e-9)
    && near(by.A.gross, (12500 - 10000) * 10) && near(by.A.net, by.A.gross - by.A.cost),
    `cost=${by.A.cost} gross=${by.A.gross} net=${by.A.net}`);
  ok('손절은 손익이 음수', by.B.gross === (8800 - 10000) * 20 && by.B.net < by.B.gross,
    `gross=${by.B.gross} net=${by.B.net}`);
  ok('팔지 않는 종목은 비용도 손익도 0',
    by.C.cost === 0 && by.C.gross === 0 && by.C.net === 0 && by.F.cost === 0 && by.F.gross === 0);
  ok('행의 비용 합 = estCost', near(res.rows.reduce((a, r) => a + r.cost, 0), res.estCost, 1e-9));

  /*
   * 매입금액과 전체 수익률 — 화면이 평가금액 밑에 적는 값이다. 두 금액은 '기준단가와
   * 현재가가 둘 다 있고 주수가 0 이 아닌 줄' 로만 맞춘다. F(주수 0)와 G(기준단가 없음)를
   * 한쪽에만 넣으면 수익률이 그 종목 크기만큼 통째로 틀어진다.
   */
  const paired = ['A', 'B', 'C', 'D', 'E'];
  const wantBought = paired.reduce((a, c) => a + by[c].shares * by[c].base, 0);
  const wantValued = paired.reduce((a, c) => a + by[c].shares * by[c].price, 0);
  ok('매입금액 = Σ 주수×기준단가 (셀 수 있는 줄만)', near(res.bought, wantBought),
    `${res.bought} vs ${wantBought}`);
  ok('그 줄들의 평가금액도 따로 센다', near(res.valued, wantValued), `${res.valued} vs ${wantValued}`);
  ok('기준단가 없는 종목은 양쪽 모두에서 뺀다', res.pairs === 5 && res.total > res.valued,
    `pairs=${res.pairs} total=${res.total} valued=${res.valued}`);
  ok('전체 수익률 = 평가÷매입−1', near(res.totalRet, wantValued / wantBought - 1),
    `${res.totalRet} vs ${wantValued / wantBought - 1}`);
  // 0 으로 나눈 값(NaN·Infinity)이나 '0%' 를 돌려주면 화면이 '본전' 으로 읽는다
  const noBase = computeShortOrders({ holdings: [{ code: 'A', shares: 10, base: 0 }], prices: { A: 12000 } });
  ok('셀 수 있는 줄이 없으면 수익률은 null', noBase.totalRet === null && noBase.bought === 0 && noBase.pairs === 0,
    JSON.stringify({ r: noBase.totalRet, b: noBase.bought }));
  // 시세를 못 받은 종목도 마찬가지다 — 평가금액이 0 이라 '-100%' 가 되어 버린다
  const noPx = computeShortOrders({ holdings: [{ code: 'A', shares: 10, base: 10000 }], prices: {} });
  ok('시세가 없는 종목도 수익률 셈에서 뺀다', noPx.totalRet === null && noPx.pairs === 0,
    JSON.stringify({ r: noPx.totalRet, p: noPx.pairs }));

  // 선을 0 으로 두면 그 규칙은 꺼진다
  const off = computeShortOrders({ holdings, prices, takePct: 0, stopPct: 10 });
  ok('익절선 0 이면 오른 종목을 팔지 않는다',
    off.rows.filter((r) => r.signal === 'take').length === 0 && off.rows.find((r) => r.code === 'B').signal === 'stop');
  const quiet = computeShortOrders({ holdings, prices, takePct: 50, stopPct: 50 });
  ok('선을 넓히면 아무 신호도 없다', quiet.breached === false && quiet.rows.every((r) => r.qty === 0));

  // 음수·문자열 같은 이상한 입력은 0 으로 본다 — 던지지 않는다
  const weird = computeShortOrders({ holdings: [{ code: 'A', shares: '3', base: '10000' }], prices: { A: 13000 }, takePct: '20', stopPct: -5 });
  ok('문자열 숫자도 받는다 · 음수 손절선은 꺼진 것으로', weird.rows[0].qty === 3 && weird.rows[0].signal === 'take');
}

console.log('\n[초단기 기록] 수량·단가를 고쳐 적어도 지시서와 같은 식');
{
  const res = computeShortOrders({ holdings: [{ code: 'A', shares: 10, base: 10000 }], prices: { A: 12500 } });
  const r = res.rows[0];
  const same = shortSell({ base: 10000, price: 12500, qty: 10 });
  ok('고치지 않으면 지시서 줄과 똑같다', same.amount === r.amount && near(same.cost, r.cost) && same.gross === r.gross && near(same.net, r.net) && near(same.ret, r.ret),
    JSON.stringify({ same, r: { a: r.amount, c: r.cost, g: r.gross, n: r.net } }));
  // 4주만, 실제 체결가 12,400원에 — 비용은 매도 금액 × (수수료 0.012% + 세금 0.20% + 슬리피지 0.05%)
  const part = shortSell({ base: 10000, price: 12400, qty: 4 });
  ok('일부·다른 단가 — 금액 49,600 · 손익 +9,600', part.qty === 4 && part.amount === 49600 && part.gross === 9600, JSON.stringify(part));
  ok('비용 = 49,600 × 0.2620% · 순손익 = 손익 − 비용', near(part.cost, 49600 * 0.00262) && near(part.net, 9600 - 49600 * 0.00262), `${part.cost} ${part.net}`);
  ok('수익률은 고친 단가 기준 +24%', near(part.ret, 0.24), String(part.ret));
  ok('수량 0 이면 비용·손익도 0', shortSell({ base: 10000, price: 12400, qty: 0 }).cost === 0 && shortSell({ base: 10000, price: 12400, qty: 0 }).gross === 0);
  ok('소수 수량은 내린다 · 문자열도 받는다', shortSell({ base: '10000', price: '11000', qty: '3.9' }).qty === 3);
  ok('기준단가가 없으면 수익률은 null', shortSell({ base: 0, price: 11000, qty: 1 }).ret === null);
}

console.log('\n[미국 주식 매도] 단가는 달러, 결과는 원화 — 환율 하나로');
{
  // 100달러에 산 2.5주를 134.05달러에 — 환율 1,321.50 · 수수료 0.25%
  const t = usSell({ base: 100, price: 134.05, qty: 2.5, feePct: 0.25, fx: 1321.5 });
  ok('소수점 주식도 그대로 · 매도금액 = 수량 × 단가 × 환율', t.qty === 2.5 && near(t.usd, 335.125) && near(t.amount, 335.125 * 1321.5), JSON.stringify(t));
  ok('손익 = (매도 − 기준) × 수량 × 환율', near(t.gross, 34.05 * 2.5 * 1321.5));
  ok('비용은 수수료만 · 순손익 = 손익 − 비용', near(t.cost, 335.125 * 1321.5 * 0.0025) && near(t.net, t.gross - t.cost));
  ok('수익률은 달러 기준 +34.05%', near(t.ret, 0.3405));
  ok('손실이면 음수', usSell({ base: 150, price: 120, qty: 1, fx: 1300 }).gross === -39000);
  ok('환율·기준단가가 없으면 지어내지 않는다', usSell({ base: 100, price: 120, qty: 1 }).amount === 0 && usSell({ base: 0, price: 120, qty: 1, fx: 1300 }).ret === null);
}

/* ───────────────── 결과 ───────────────── */
console.log(`\n${'─'.repeat(52)}`);
console.log(`통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
