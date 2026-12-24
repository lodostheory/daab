/*
 * engine.js — 새넌의 도깨비(Shannon's Demon) 리밸런싱 엔진
 *
 * 순수 계산 모듈. 브라우저(<script type="module">)와 Node(import) 양쪽에서
 * 동일하게 동작하도록 DOM/전역 의존성을 두지 않는다.
 *
 * 핵심 아이디어
 *   기대수익이 크지 않아도 변동성이 큰 자산을 목표비중으로 되돌리는(리밸런싱)
 *   행위 자체가 "오르면 팔고 내리면 사는" 규칙이 되어 초과수익(리밸런싱 보너스)을
 *   만들 수 있다. 이 엔진은 그 보너스를 한국 개별종목 + 현금 포트폴리오에서
 *   거래비용·증권거래세·정수 주수 제약까지 반영해 정량화한다.
 */

export const TRADING_DAYS = 252;

/* ────────────────────────────── 날짜 유틸 ────────────────────────────── */

/** 'YYYY-MM-DD' → 그 주 월요일 키 (주간 경계 판정용) */
function weekKey(d) {
  const dt = new Date(d + 'T00:00:00Z');
  const dow = (dt.getUTCDay() + 6) % 7; // 월=0
  dt.setUTCDate(dt.getUTCDate() - dow);
  return dt.toISOString().slice(0, 10);
}

function periodKey(d, period) {
  switch (period) {
    case 'weekly': return weekKey(d);
    case 'monthly': return d.slice(0, 7);
    case 'quarterly': return d.slice(0, 4) + 'Q' + Math.floor((+d.slice(5, 7) - 1) / 3);
    case 'yearly': return d.slice(0, 4);
    default: return d; // daily
  }
}

/** 두 날짜 사이 연 단위 경과 */
function yearsBetween(a, b) {
  return (Date.parse(b) - Date.parse(a)) / (365.25 * 86400000);
}

/* ────────────────────────── 시계열 정렬 ────────────────────────── */

/**
 * 여러 종목 시계열을 공통 거래일(교집합) 기준으로 정렬한다.
 * 상장일이 다른 종목을 섞으면 가장 늦게 상장한 종목 기준으로 잘린다.
 *
 * @param {Object} seriesMap  { code: { dates:[...], close:[...] } }
 * @param {string[]} codes
 * @returns {{dates:string[], prices:Object<string,number[]>}}
 */
export function alignSeries(seriesMap, codes, { start, end } = {}) {
  if (!codes.length) throw new Error('종목을 1개 이상 선택하세요.');

  const maps = {};
  let common = null;
  for (const c of codes) {
    const s = seriesMap[c];
    if (!s || !s.dates || !s.dates.length) throw new Error(`가격 데이터가 없습니다: ${c}`);
    const m = new Map();
    for (let i = 0; i < s.dates.length; i++) {
      const px = s.close[i];
      if (px > 0) m.set(s.dates[i], px);
    }
    maps[c] = m;
    common = common === null ? new Set(m.keys()) : new Set([...common].filter((d) => m.has(d)));
  }

  let dates = [...common].sort();
  if (start) dates = dates.filter((d) => d >= start);
  if (end) dates = dates.filter((d) => d <= end);
  /*
   * 최소 2일. 예전에는 30일이었는데, 며칠짜리 구간을 직접 지정해 보고 싶다는
   * 요구가 있어 낮췄다. 대신 '짧아서 무의미한 지표'를 계산기가 막는 대신
   * 화면이 경고한다 — 며칠치로 연율화한 CAGR·변동성·샤프는 숫자만 그럴듯하고
   * 아무 뜻이 없기 때문이다(app.js 의 짧은 기간 경고 참고).
   */
  if (dates.length < 2) {
    throw new Error(`공통 거래일이 ${dates.length}일뿐입니다. 최소 2일이 필요합니다.`);
  }

  const prices = {};
  for (const c of codes) prices[c] = dates.map((d) => maps[c].get(d));
  return { dates, prices };
}

/* ────────────────────────── 포트폴리오 상태 ────────────────────────── */

function positionsValue(shares, px) {
  let v = 0;
  for (const c in px) v += shares[c] * px[c];
  return v;
}

function totalValue(state, px) {
  return state.cash + positionsValue(state.shares, px);
}

/**
 * 목표비중까지 실제로 매매한다. 매도를 먼저 처리해 현금을 확보한 뒤 매수하므로
 * 레버리지(현금 마이너스)가 발생하지 않는다.
 *
 * @returns {{cost:number, turnover:number, orders:Array}}
 */
function tradeToTarget(state, targets, px, costs, integerShares) {
  const V = totalValue(state, px);
  const buyF = costs.buyBps / 1e4;
  const sellF = costs.sellBps / 1e4;
  const taxF = costs.taxBps / 1e4;
  const slipF = costs.slippageBps / 1e4;

  const desired = {};
  for (const c in px) {
    let q = (targets[c] * V) / px[c];
    desired[c] = integerShares ? Math.floor(q + 1e-9) : q;
  }

  let cost = 0;
  let turnover = 0;
  const orders = [];

  // 1) 매도 — 수수료 + 증권거래세 + 슬리피지
  for (const c in px) {
    const diff = desired[c] - state.shares[c];
    if (diff >= -1e-12) continue;
    const q = -diff;
    const p = px[c] * (1 - slipF);
    const notional = q * p;
    const fee = notional * (sellF + taxF);
    state.cash += notional - fee;
    state.shares[c] -= q;
    cost += fee + q * px[c] * slipF;
    turnover += notional;
    orders.push({ code: c, side: 'sell', qty: q, price: p, amount: notional });
  }

  // 2) 매수 — 보유 현금 한도 내에서만
  for (const c in px) {
    const diff = desired[c] - state.shares[c];
    if (diff <= 1e-12) continue;
    const p = px[c] * (1 + slipF);
    const unit = p * (1 + buyF);
    let q = diff;
    if (q * unit > state.cash) {
      q = state.cash / unit;
      if (integerShares) q = Math.floor(q + 1e-9);
    }
    if (q <= 0) continue;
    const notional = q * p;
    const fee = notional * buyF;
    state.cash -= notional + fee;
    state.shares[c] += q;
    cost += fee + q * px[c] * slipF;
    turnover += notional;
    orders.push({ code: c, side: 'buy', qty: q, price: p, amount: notional });
  }

  if (state.cash < 0) state.cash = 0; // 부동소수점 잔차 방어
  return { cost, turnover, orders };
}

/* ────────────────────────── 리밸런싱 판정 ────────────────────────── */

/**
 * 현재 비중이 밴드를 벗어났는지 판정.
 * absBand: 목표 대비 절대 편차(%p) / relBand: 목표 대비 상대 편차(%)
 * 둘 중 하나라도 초과하면 이탈로 본다. 0이면 해당 기준은 사용 안 함.
 */
export function checkBands(weightsNow, targets, absBand, relBand) {
  let worst = null;
  for (const c in targets) {
    const w = weightsNow[c] ?? 0;
    const t = targets[c];
    const abs = Math.abs(w - t) * 100;            // %p
    const rel = t > 0 ? Math.abs(w / t - 1) * 100 : 0; // %
    const hitAbs = absBand > 0 && abs >= absBand;
    const hitRel = relBand > 0 && t > 0 && rel >= relBand;
    const score = Math.max(absBand > 0 ? abs / absBand : 0, relBand > 0 && t > 0 ? rel / relBand : 0);
    if (!worst || score > worst.score) worst = { code: c, abs, rel, score };
    if (hitAbs || hitRel) return { breached: true, code: c, abs, rel };
  }
  return { breached: false, ...(worst || {}) };
}

/* ────────────────────────────── 백테스트 ────────────────────────────── */

export const DEFAULT_COSTS = {
  buyBps: 1.2,     // 매수 수수료 0.012% (온라인 위탁 기준)
  sellBps: 1.2,    // 매도 수수료 0.012%
  taxBps: 20,      // 증권거래세 + 농어촌특별세 합계 0.20% (매도 시에만)
  slippageBps: 5,  // 슬리피지 0.05%
};

/*
 * 개별종목은 목표비중이 제각각(어떤 건 5%, 어떤 건 25%)이라
 * "목표 대비 몇 % 벗어났나"인 상대 밴드가 기본값으로 더 적절하다.
 * 절대 밴드(%p)는 비중이 큰 자산에만 사실상 작동한다.
 */
export const DEFAULT_RULE = {
  mode: 'band',      // 'none' | 'periodic' | 'band' | 'both'
  period: 'monthly', // 점검 주기 (periodic/both에서 사용)
  absBand: 0,        // %p — 0이면 사용 안 함
  relBand: 10,       // %
  minHoldDays: 1,    // 최소 재실행 간격(거래일)
};

/**
 * @param {Object} o
 * @param {string[]} o.dates
 * @param {Object<string,number[]>} o.prices
 * @param {Object<string,number>} o.targets  종목 목표비중(합 + cashTarget = 1)
 * @param {number} o.cashTarget
 * @returns {Object} 자산곡선과 성과지표
 */
export function runBacktest(o) {
  const {
    dates,
    prices,
    targets,
    cashTarget = 0,
    initialCapital = 10000000,
    integerShares = true,
    rule = DEFAULT_RULE,
    costs = DEFAULT_COSTS,
    cashYieldPct = 3.0,
    rebalance = true,
    riskFreePct = 3.0,
  } = o;

  const codes = Object.keys(targets);
  const n = dates.length;
  const dailyCash = Math.pow(1 + cashYieldPct / 100, 1 / 365) - 1; // 현금 파킹 이자(일할)

  const pxAt = (i) => {
    const p = {};
    for (const c of codes) p[c] = prices[c][i];
    return p;
  };

  const state = { cash: initialCapital, shares: {} };
  for (const c of codes) state.shares[c] = 0;

  // 최초 매수
  let totCost = 0;
  let totTurnover = 0;
  const first = tradeToTarget(state, targets, pxAt(0), costs, integerShares);
  totCost += first.cost;
  totTurnover += first.turnover;

  const equity = new Array(n);
  const cashSeries = new Array(n);
  const weightSeries = {};
  for (const c of codes) weightSeries[c] = new Array(n);

  const events = [];
  let lastRebalIdx = 0;
  equity[0] = totalValue(state, pxAt(0));
  cashSeries[0] = state.cash;
  {
    const p0 = pxAt(0);
    for (const c of codes) weightSeries[c][0] = (state.shares[c] * p0[c]) / equity[0];
  }

  for (let i = 1; i < n; i++) {
    // 현금 이자 (달력일 기준 경과일만큼)
    const gapDays = Math.max(1, Math.round((Date.parse(dates[i]) - Date.parse(dates[i - 1])) / 86400000));
    state.cash *= Math.pow(1 + dailyCash, gapDays);

    const px = pxAt(i);
    let V = totalValue(state, px);
    const wNow = {};
    for (const c of codes) wNow[c] = (state.shares[c] * px[c]) / V;

    if (rebalance && rule.mode !== 'none') {
      const periodic = periodKey(dates[i - 1], rule.period) !== periodKey(dates[i], rule.period);
      const band = checkBands(wNow, targets, rule.absBand, rule.relBand);
      const cooled = i - lastRebalIdx >= (rule.minHoldDays || 0);

      let go = false;
      if (rule.mode === 'periodic') go = periodic;
      else if (rule.mode === 'band') go = band.breached;
      else if (rule.mode === 'both') go = periodic && band.breached;

      if (go && cooled) {
        const r = tradeToTarget(state, targets, px, costs, integerShares);
        if (r.orders.length) {
          totCost += r.cost;
          totTurnover += r.turnover;
          lastRebalIdx = i;
          events.push({
            date: dates[i],
            trigger: rule.mode === 'periodic' ? '주기' : band.breached ? `밴드(${band.code})` : '주기',
            cost: r.cost,
            turnover: r.turnover,
            orders: r.orders,
            valueBefore: V,
          });
        }
        V = totalValue(state, px);
        for (const c of codes) wNow[c] = (state.shares[c] * px[c]) / V;
      }
    }

    equity[i] = V;
    cashSeries[i] = state.cash;
    for (const c of codes) weightSeries[c][i] = wNow[c];
  }

  return {
    dates,
    equity,
    cash: cashSeries,
    weights: weightSeries,
    events,
    metrics: computeMetrics(dates, equity, {
      rebalances: events.length,
      totalCost: totCost,
      turnover: totTurnover,
      riskFreePct,
    }),
    final: { cash: state.cash, shares: { ...state.shares } },
  };
}

/** 자산곡선에서 성과지표 산출 */
export function computeMetrics(dates, equity, extra = {}) {
  const n = equity.length;
  const start = equity[0];
  const end = equity[n - 1];
  const years = Math.max(yearsBetween(dates[0], dates[n - 1]), 1 / 365);

  const rets = [];
  for (let i = 1; i < n; i++) rets.push(equity[i] / equity[i - 1] - 1);
  const mean = rets.reduce((a, b) => a + b, 0) / (rets.length || 1);
  const varr = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(rets.length - 1, 1);
  const volAnn = Math.sqrt(varr * TRADING_DAYS);

  let peak = -Infinity;
  let mdd = 0;
  let mddDate = dates[0];
  for (let i = 0; i < n; i++) {
    if (equity[i] > peak) peak = equity[i];
    const dd = equity[i] / peak - 1;
    if (dd < mdd) { mdd = dd; mddDate = dates[i]; }
  }

  const cagr = Math.pow(end / start, 1 / years) - 1;
  const rf = (extra.riskFreePct ?? 3.0) / 100;

  return {
    start, end,
    totalReturn: end / start - 1,
    cagr,
    volAnn,
    mdd,
    mddDate,
    sharpe: volAnn > 0 ? (cagr - rf) / volAnn : 0,
    calmar: mdd < 0 ? cagr / -mdd : 0,
    years,
    rebalances: extra.rebalances ?? 0,
    totalCost: extra.totalCost ?? 0,
    turnover: extra.turnover ?? 0,
    costDrag: extra.totalCost ? extra.totalCost / start : 0,
  };
}

/**
 * 도깨비 전략 + 비교군(Buy&Hold)을 함께 돌려 "리밸런싱 보너스"를 계산한다.
 * Buy&Hold는 동일한 초기 배분 후 한 번도 리밸런싱하지 않는 포트폴리오.
 */
export function runComparison(o) {
  const demon = runBacktest({ ...o, rebalance: true });
  const hold = runBacktest({ ...o, rebalance: false, rule: { ...DEFAULT_RULE, mode: 'none' } });
  return {
    demon,
    hold,
    bonus: {
      cagr: demon.metrics.cagr - hold.metrics.cagr,
      totalReturn: demon.metrics.totalReturn - hold.metrics.totalReturn,
      mdd: demon.metrics.mdd - hold.metrics.mdd, // 양수면 도깨비 쪽 낙폭이 더 얕음
      vol: demon.metrics.volAnn - hold.metrics.volAnn,
    },
  };
}

/**
 * 밴드 값을 바꿔가며 최적 구간을 훑는다(민감도 분석).
 * 비용이 있으면 밴드가 너무 좁을 때 오히려 손해라는 걸 눈으로 확인시켜 준다.
 *
 * @param {'rel'|'abs'} type  상대 밴드(%) / 절대 밴드(%p)
 */
export function sweepBands(o, type = 'rel', bands = null) {
  const list = bands || (type === 'rel' ? [5, 10, 15, 20, 25, 30, 40, 50, 70] : [1, 2, 3, 5, 7, 10, 15, 20, 30]);
  return list.map((b) => {
    const rule = type === 'rel'
      ? { ...o.rule, mode: 'band', absBand: 0, relBand: b }
      : { ...o.rule, mode: 'band', absBand: b, relBand: 0 };
    const r = runBacktest({ ...o, rebalance: true, rule });
    return {
      band: b, type,
      cagr: r.metrics.cagr, mdd: r.metrics.mdd,
      rebalances: r.metrics.rebalances, cost: r.metrics.totalCost,
    };
  });
}

/* ─────────────────────── 실전 리밸런싱 주문 계산 ─────────────────────── */

/**
 * 현재 보유 현황과 목표비중을 비교해 실제 주문 지시서를 만든다.
 *
 * @param {Object} o
 * @param {Object<string,number>} o.holdings 보유 주수 { code: shares }
 * @param {number} o.cash                    보유 현금(원)
 * @param {Object<string,number>} o.prices   현재가 { code: price }
 * @param {Object<string,number>} o.targets  목표비중(0~1)
 * @param {number} o.cashTarget
 */
export function computeOrders(o) {
  const {
    holdings, cash, prices, targets, cashTarget = 0,
    absBand = 5, relBand = 25,
    costs = DEFAULT_COSTS, integerShares = true,
    // 밴드를 벗어난 종목만 주문한다(부분 리밸런싱). false 면 전 종목을 목표로 되돌린다.
    onlyBreached = true,
  } = o;

  const codes = Object.keys(targets);
  const posValue = codes.reduce((a, c) => a + (holdings[c] || 0) * (prices[c] || 0), 0);
  const total = posValue + cash;

  const slipF = costs.slippageBps / 1e4;
  const rows = [];
  let estCost = 0;
  let anyBreach = false;

  for (const c of codes) {
    const px = prices[c] || 0;
    const sh = holdings[c] || 0;
    const value = sh * px;
    const wNow = total > 0 ? value / total : 0;

    /*
     * 공매도가 불가하므로 음수 목표는 낼 수 없는 지시다. 0 으로 보고 전량
     * 정리 대상으로 삼는다 — 팔 수 있는 데까지가 그 목표에 가장 가깝다.
     */
    const rawTgt = targets[c] || 0;
    const wTgt = Math.max(0, rawTgt);

    const driftAbs = (wNow - wTgt) * 100;                       // %p
    // 목표가 0 이면 상대 이탈률은 0 으로 나누는 꼴이라 정의되지 않는다.
    const driftRel = wTgt > 0 ? (wNow / wTgt - 1) * 100 : 0;    // %

    /*
     * 목표가 0 인데 들고 있으면 '전량 정리' 대상이다.
     *
     * 예전에는 상대밴드 조건에 `wTgt > 0` 가드가 붙어 있어 이런 종목이 영영
     * 밴드 안으로 보고됐다. 켈리는 0% 비중을 흔하게 내놓으므로(제외된 종목),
     * 그 비중을 적용하면 정리해야 할 종목을 앱이 '이탈 0%' 라며 계속 들고
     * 있으라고 말하게 된다. 옛 설정의 음수 목표도 여기로 흘러든다.
     */
    const mustExit = wTgt === 0 && sh > 0;

    const breached =
      (absBand > 0 && Math.abs(driftAbs) >= absBand) ||
      (relBand > 0 && wTgt > 0 && Math.abs(driftRel) >= relBand) ||
      ((absBand > 0 || relBand > 0) && mustExit);
    if (breached) anyBreach = true;

    /*
     * 목표비중을 그대로 주수로 옮기면 몇 주인가. 밴드와 무관한 값이라, 밴드
     * 안이라 이번에 주문하지 않는 종목도 '원래 목표는 몇 주'인지 말해 준다
     * (화면의 '목표 주수' 칸이 이것이다).
     */
    let ideal = px > 0 ? (wTgt * total) / px : 0;
    if (integerShares) ideal = Math.floor(ideal + 1e-9);

    // 밴드 안에 있는 종목은 건드리지 않는다. 1주 차이로 사고팔면 세금과
    // 수수료만 나가고 얻는 것이 없다.
    let want = ideal;
    if (onlyBreached && !breached) want = sh;
    const qty = want - sh;
    const side = qty > 0 ? 'buy' : qty < 0 ? 'sell' : 'hold';
    const amount = Math.abs(qty) * px;
    if (side === 'sell') estCost += amount * ((costs.sellBps + costs.taxBps) / 1e4 + slipF);
    if (side === 'buy') estCost += amount * (costs.buyBps / 1e4 + slipF);

    rows.push({
      code: c, price: px, shares: sh, value,
      weightNow: wNow, weightTarget: wTgt,
      driftAbs, driftRel, breached,
      // 목표 0% 인데 보유 중 — 상대 이탈률로는 표현할 수 없는 상태다.
      mustExit,
      // 목표가 음수로 들어왔다(있을 수 없는 지시). 화면이 짚어 줄 수 있게 남긴다.
      targetNegative: rawTgt < 0,
      side, qty: Math.abs(qty), amount, targetShares: want,
      // targetShares 는 '이번 주문 뒤 주수'(밴드 안이면 지금 주수 그대로),
      // idealShares 는 '목표비중대로라면 몇 주'다. 둘을 섞으면 안 된다.
      idealShares: ideal,
    });
  }

  const cashNow = total > 0 ? cash / total : 0;
  const netCashFlow = rows.reduce((a, r) => a + (r.side === 'sell' ? r.amount : r.side === 'buy' ? -r.amount : 0), 0);

  return {
    total, cash, cashNow, cashTarget,
    cashDrift: (cashNow - cashTarget) * 100,
    rows: rows.sort((a, b) => Math.abs(b.driftAbs) - Math.abs(a.driftAbs)),
    breached: anyBreach,
    estCost,
    cashAfter: cash + netCashFlow - estCost,
  };
}

/* ─────────────────────── 초단기: 익절·손절 전량 매도 ─────────────────────── */

/** 초단기 규칙 기본값 — 기준단가에서 +20% 오르면 익절, −10% 내리면 손절. 둘 다 전량 매도. */
export const DEFAULT_SHORT_RULE = { takePct: 20, stopPct: 10 };

/**
 * 초단기 탭의 판정. 도깨비(리밸런싱)와는 갈래가 다르다 — 목표비중이 없고,
 * 종목마다 적어 둔 **기준단가** 에서 얼마나 움직였는가만 본다.
 *
 * 오르면 판다(익절), 내리면 판다(손절). 사는 신호는 없다 — 사는 것은 사람이
 * 정하고, 산 값을 기준단가로 적어 두면 이 함수가 팔 때를 알려 준다.
 * 신호가 나면 **전량** 매도다. 부분 매도는 두지 않는다.
 *
 * @param {Object} o
 * @param {Array<{code:string, shares:number, base:number}>} o.holdings
 *   base = 기준단가(원). 0 이하면 판정하지 않는다.
 * @param {Object<string,number>} o.prices  현재가 { code: price }
 * @param {number} [o.takePct=20]  익절선. 기준단가 대비 +takePct% 이상이면 매도
 * @param {number} [o.stopPct=10]  손절선. 기준단가 대비 −stopPct% 이하이면 매도
 * @param {Object} [o.costs]       매도 비용(수수료·세금·슬리피지)
 */
/**
 * 관심종목 한 건의 매도 결과 — 수량·단가를 사람이 고쳐 넣어도(부분 매도, 실제 체결가)
 * 같은 식으로 센다. 지시서(computeShortOrders)와 매매기록이 이 한 곳을 쓴다.
 * gross 는 비용 전, net 은 비용까지 뺀 실현손익.
 */
export function shortSell({ base, price, qty, costs = DEFAULT_COSTS }) {
  const q = Math.max(0, Math.floor(Number(qty) || 0));
  const p = Number(price) || 0;
  const b = Number(base) || 0;
  const amount = q * p;
  const sellF = (costs.sellBps + costs.taxBps) / 1e4 + costs.slippageBps / 1e4;
  const cost = q > 0 ? amount * sellF : 0;
  const gross = q > 0 ? (p - b) * q : 0;
  return { qty: q, price: p, amount, cost, gross, net: gross - cost, ret: b > 0 && p > 0 ? p / b - 1 : null };
}

/**
 * 미국 주식 한 건의 매도 결과. 단가는 달러, 결과는 원화다 — 매매기록이 국내 종목과 한 원장이라
 * 같은 돈으로 적어야 합계가 맞는다. 환율은 기록하는 순간의 것 하나를 매수·매도에 함께 쓴다
 * (산 때의 환율은 묻지 않는다. 그래서 환차손익은 들어 있지 않다). 비용은 매도 수수료뿐이다 —
 * 국내 증권거래세가 없고, 양도소득세는 1년치를 합쳐 따로 내는 세금이라 한 건에 매길 수 없다.
 * 소수점 매매가 있으므로 수량을 내림하지 않는다.
 */
export function usSell({ base, price, qty, feePct = 0, fx }) {
  const q = Math.max(0, Number(qty) || 0);
  const p = Number(price) || 0, b = Number(base) || 0, r = Number(fx) || 0;
  const usd = q * p;
  const amount = usd * r;
  const cost = amount * (Math.max(0, Number(feePct) || 0) / 100);
  const gross = (p - b) * q * r;
  return { qty: q, price: p, usd, amount, cost, gross, net: gross - cost, ret: b > 0 && p > 0 ? p / b - 1 : null };
}

export function computeShortOrders(o) {
  const {
    holdings = [], prices = {},
    takePct = DEFAULT_SHORT_RULE.takePct, stopPct = DEFAULT_SHORT_RULE.stopPct,
    costs = DEFAULT_COSTS,
  } = o;
  const take = Math.max(0, Number(takePct) || 0) / 100;
  const stop = Math.max(0, Number(stopPct) || 0) / 100;
  const rows = [];
  let total = 0, estCost = 0, breached = false;
  /*
   * 매입금액과 평가금액은 '둘 다 셀 수 있는 줄' 만 더한다. 기준단가나 현재가가
   * 빠진 종목을 한쪽에만 넣으면 수익률이 그 종목 크기만큼 통째로 틀어진다
   * (기준단가를 아직 안 적은 종목 하나가 전체 수익률을 +30% 로 만드는 식).
   * 몇 줄을 셌는지(pairs)도 함께 돌려주어 화면이 그 사실을 말할 수 있게 한다.
   */
  let bought = 0, valued = 0, pairs = 0;
  for (const h of holdings) {
    const code = String(h.code);
    const shares = Math.max(0, Math.floor(Number(h.shares) || 0));
    const base = Number(h.base) || 0;
    const price = Number(prices[code]) || 0;
    const value = shares * price;
    total += value;
    if (shares > 0 && base > 0 && price > 0) { bought += shares * base; valued += value; pairs++; }

    // 기준단가나 현재가가 없으면 수익률을 지어내지 않는다. '-' 로 둔다.
    const ret = base > 0 && price > 0 ? price / base - 1 : null;
    let signal = null;
    if (ret !== null) {
      // 익절선이 0 이면 그 규칙은 꺼진 것으로 본다(손절도 같다).
      if (take > 0 && ret >= take - 1e-12) signal = 'take';
      else if (stop > 0 && ret <= -stop + 1e-12) signal = 'stop';
    }
    // 신호가 나도 주수가 0 이면 팔 것이 없다 — 판정은 남기고 주문만 비운다.
    const qty = signal && shares > 0 ? shares : 0;
    const side = qty > 0 ? 'sell' : 'hold';
    /*
     * 이 한 건의 매도에 드는 비용과, 그것까지 뺀 실현손익. 원장에 적히는 숫자라
     * 화면이 따로 계산하지 않고 shortSell 한 곳에서 낸다 — 두 곳에서 세면 언젠가
     * 갈린다. 사람이 수량·단가를 고쳐 기록할 때도 같은 함수를 쓴다.
     */
    const { amount, cost, gross } = shortSell({ base, price, qty, costs });
    estCost += cost;
    if (qty > 0) breached = true;

    rows.push({
      code, shares, base, price, value, ret, signal, side, qty, amount,
      cost, gross, net: gross - cost,
    });
  }
  return {
    rows, total, estCost, breached,
    bought, valued, pairs,
    // 기준단가 대비 전체 수익률. 셀 수 있는 줄이 없으면 0 이 아니라 null 이다.
    totalRet: bought > 0 ? valued / bought - 1 : null,
  };
}

/* ────────────────────────────── 비중 헬퍼 ────────────────────────────── */

/** 입력된 비중(%)들을 합 100%가 되도록 정규화해 소수 비중 맵으로 변환 */
/**
 * '얼마나 벗어났나'의 순위. 목표 0% 인데 보유 중인 종목이 가장 시급하다 —
 * 상대 이탈률로는 0 으로 나오지만 실제로는 전량 정리 대상이기 때문이다.
 * 이 판단이 화면과 알림에서 갈리면 안 되므로 한 곳에 둔다.
 */
export function driftSeverity(r) {
  return r && r.mustExit ? Infinity : Math.abs((r && r.driftRel) || 0);
}

/** 사람이 읽는 이탈 표기. 목표 0% 는 %로 말할 수 없다. */
export function driftLabel(r) {
  if (r && r.mustExit) return '목표 0%';
  const d = (r && r.driftRel) || 0;
  return `${d >= 0 ? '+' : ''}${d.toFixed(1)}%`;
}

export function normalizeWeights(rawPct, cashPct) {
  const sum = Object.values(rawPct).reduce((a, b) => a + b, 0) + cashPct;
  if (sum <= 0) throw new Error('비중 합계가 0입니다.');
  const targets = {};
  for (const c in rawPct) targets[c] = rawPct[c] / sum;
  return { targets, cashTarget: cashPct / sum };
}

/* ─────────────────────── 켈리 기준 (Kelly criterion) ─────────────────────── */
/*
 * 켈리 공식은 섀넌의 정보이론에서 나왔다. 벨연구소의 존 켈리가 1956년
 * 정보전송률을 도박의 자금관리에 옮긴 것이고, 에드워드 소프가 이를 실제
 * 시장에 적용했다. 이 앱의 도깨비(리밸런싱)와 뿌리가 같은 셈이다.
 *
 * 연속시간에서 여러 자산에 대한 최적 투자비중은
 *     f* = Σ⁻¹ (μ − r)
 * 이고, 이때 기대 로그성장률은
 *     g(f) = r + fᵀ(μ−r) − ½ fᵀΣf
 * 이다. (μ = 기대수익률 벡터, Σ = 공분산행렬, r = 무위험수익률)
 *
 * f* 는 시간 단위에 대해 불변이다. 단위를 k배 하면 μ→kμ, Σ→kΣ 가 되어
 * (kΣ)⁻¹(kμ) = Σ⁻¹μ 로 상쇄되므로, 일간 추정치를 그대로 써도 된다.
 *
 * ⚠ 실전에서 전체 켈리를 그대로 쓰지 않는 이유:
 *   μ 추정오차가 f* 에 그대로 증폭되어 들어간다. 소프는 이 때문에
 *   하프 켈리(켈리 비율 0.5)를 권했다. 하프 켈리는 초과 성장률의 정확히 3/4 를
 *   유지하면서 변동성은 절반으로 줄인다 (아래 kellyGrowthRatio 참고).
 */

/** 일간 단순수익률의 표본 평균(μ)과 공분산(Σ) */
export function estimateMoments(prices, codes) {
  const n = prices[codes[0]].length;
  const T = n - 1;
  if (T < 30) throw new Error(`수익률 표본이 ${T}개뿐입니다. 기간을 늘리세요.`);

  const rets = codes.map((c) => {
    const p = prices[c];
    const r = new Array(T);
    for (let i = 1; i < n; i++) r[i - 1] = p[i] / p[i - 1] - 1;
    return r;
  });

  const m = codes.length;
  const mu = rets.map((r) => r.reduce((a, b) => a + b, 0) / T);
  const cov = [];
  for (let i = 0; i < m; i++) {
    cov[i] = new Array(m);
    for (let j = 0; j <= i; j++) {
      let s = 0;
      for (let t = 0; t < T; t++) s += (rets[i][t] - mu[i]) * (rets[j][t] - mu[j]);
      cov[i][j] = cov[j][i] = s / (T - 1);
    }
  }
  return { codes, mu, cov, samples: T };
}

/**
 * 공분산 축소(shrinkage). 비대각 원소만 (1−λ) 배 한다.
 *
 * 상관이 높은 종목쌍(예: 삼성전자와 삼성전자우, 상관 0.9+)이 섞이면 Σ가
 * 특이행렬에 가까워져 Σ⁻¹ 이 폭주하고, 켈리 비중이 ±수백 %로 튄다.
 * 표본 공분산을 대각행렬 쪽으로 조금 당겨두면 이 불안정이 크게 줄어든다.
 */
export function shrinkCov(cov, lambda = 0.2) {
  const k = Math.min(Math.max(lambda, 0), 1);
  return cov.map((row, i) => row.map((v, j) => (i === j ? v : v * (1 - k))));
}

/** 가우스-조던 역행렬. 특이행렬이면 null */
function invertMatrix(A) {
  const n = A.length;
  const M = A.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);

  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    }
    if (Math.abs(M[piv][col]) < 1e-14) return null;
    if (piv !== col) { const t = M[col]; M[col] = M[piv]; M[piv] = t; }

    const d = M[col][col];
    for (let j = 0; j < 2 * n; j++) M[col][j] /= d;

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (f === 0) continue;
      for (let j = 0; j < 2 * n; j++) M[r][j] -= f * M[col][j];
    }
  }
  return M.map((row) => row.slice(n));
}

/**
 * 켈리 비중 계산.
 *
 * @param {Object} o
 * @param {number[]} o.mu            일간 기대수익률
 * @param {number[][]} o.cov         일간 공분산
 * @param {number} [o.riskFree]      일간 무위험수익률
 * @param {number} [o.fraction]      켈리 비율. 소프의 하프 켈리 = 0.5
 * @param {boolean} [o.longOnly]     공매도 불가(국내 개인 계좌 기준) → 음수 비중 제거
 * @param {number} [o.maxTotal]      주식 합계 상한. 1이면 레버리지 없음
 * @param {number} [o.shrink]        공분산 축소 계수
 */
export function kellyWeights(o) {
  const {
    mu, cov,
    riskFree = 0, fraction = 0.5,
    longOnly = true, maxTotal = 1, shrink = 0.2,
  } = o;

  const n = mu.length;
  const S = shrinkCov(cov, shrink);
  const excess = mu.map((m) => m - riskFree);

  // 부분집합 idx 에 대해 f = Σ⁻¹(μ−r) 를 푼다
  const solve = (idx) => {
    const sub = idx.map((i) => idx.map((j) => S[i][j]));
    const inv = invertMatrix(sub);
    if (!inv) return null;
    return idx.map((_, a) => idx.reduce((s, __, b) => s + inv[a][b] * excess[idx[b]], 0));
  };

  let idx = mu.map((_, i) => i);
  let sol = solve(idx);
  if (!sol) {
    return { error: '공분산 행렬이 특이행렬입니다. 축소 계수를 높이거나 종목 수를 줄이세요.' };
  }

  // 공매도가 불가하므로 음수 비중이 나온 종목을 빼고 다시 푼다.
  // 남은 종목만으로 재계산해야 비중 합이 어긋나지 않는다.
  const dropped = [];
  if (longOnly) {
    for (let guard = 0; guard < n + 1; guard++) {
      const keep = [];
      let hasNeg = false;
      idx.forEach((i, a) => {
        if (sol[a] < 0) { dropped.push(i); hasNeg = true; }
        else keep.push(i);
      });
      if (!hasNeg) break;
      idx = keep;
      if (!idx.length) { sol = []; break; }
      sol = solve(idx);
      if (!sol) return { error: '공분산 행렬이 특이행렬입니다. 축소 계수를 높이세요.' };
    }
  }

  const full = new Array(n).fill(0);
  idx.forEach((i, a) => { full[i] = sol[a]; });

  // 켈리 비율 적용 (소프의 하프 켈리 = 0.5)
  let scaled = full.map((f) => f * fraction);

  // 레버리지 상한. 넘으면 비례 축소 — 켈리 비율을 더 낮춘 것과 같다.
  const rawTotal = scaled.reduce((a, b) => a + b, 0);
  let capped = false;
  if (maxTotal > 0 && rawTotal > maxTotal) {
    const k = maxTotal / rawTotal;
    scaled = scaled.map((f) => f * k);
    capped = true;
  }

  const growth = (f) => {
    let g = riskFree;
    for (let i = 0; i < n; i++) g += f[i] * excess[i];
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) g -= 0.5 * f[i] * S[i][j] * f[j];
    }
    return g;
  };
  const variance = (f) => {
    let v = 0;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) v += f[i] * S[i][j] * f[j];
    return Math.max(v, 0);
  };

  const total = scaled.reduce((a, b) => a + b, 0);

  // 상한에 걸리면 이론 항등식(초과성장 2c−c², 변동성 c배)이 더는 성립하지 않는다.
  // 화면이 이론값을 그대로 떠들지 않도록 실제 비율을 함께 돌려준다.
  const exFull = growth(full) - riskFree;
  const exScaled = growth(scaled) - riskFree;
  const volFull = Math.sqrt(variance(full));
  const volScaled = Math.sqrt(variance(scaled));

  return {
    full, scaled,
    retention: exFull > 0 ? exScaled / exFull : 0,
    volRatio: volFull > 0 ? volScaled / volFull : 0,
    cashWeight: Math.max(0, 1 - total),
    stockWeight: total,
    fraction, capped,
    dropped: [...new Set(dropped)],
    // 표시는 연 환산이 읽기 편하다
    muAnn: mu.map((m) => m * TRADING_DAYS),
    volAnn: cov.map((row, i) => Math.sqrt(Math.max(row[i], 0) * TRADING_DAYS)),
    growthFullAnn: growth(full) * TRADING_DAYS,
    growthScaledAnn: growth(scaled) * TRADING_DAYS,
    volFullAnn: Math.sqrt(variance(full) * TRADING_DAYS),
    volScaledAnn: Math.sqrt(variance(scaled) * TRADING_DAYS),
    riskFreeAnn: riskFree * TRADING_DAYS,
  };
}

/* ──────────────────── 현금 파킹 이자 ──────────────────── */

/** 'YYYY-MM-DD' 두 개 사이의 달력 일수. 시간대에 휘둘리지 않도록 UTC 로 센다. */
function daysBetween(a, b) {
  const p = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
  return Math.round((p(b) - p(a)) / 86400000);
}

/**
 * 보유 현금에 하루치 이자를 붙인다.
 *
 * 일할 이자율은 백테스트와 **같은 식**을 쓴다 — (1+연이율)^(1/365) − 1.
 * 달력일 기준이라 주말·휴일에도 붙는다(예금 이자가 그렇다). 화면과 백테스트가
 * 다른 식을 쓰면 같은 설정으로 다른 답이 나온다.
 *
 * 며칠 만에 열었으면 그 사이 날짜를 한꺼번에 복리로 쳐 준다.
 *
 * @param {Object} o
 * @param {number} o.cash       지금 보유 현금
 * @param {number} o.annualPct  연 이율(%)
 * @param {string} o.from       마지막으로 이자를 붙인 날 'YYYY-MM-DD'
 * @param {string} o.to         오늘 'YYYY-MM-DD'
 * @returns {{cash:number, gain:number, days:number, date:string}}
 *   date 는 **다음에 기억해 둘 날짜**다. 아래 '날짜를 붙잡아 두는' 경우가 있어
 *   그냥 to 를 쓰면 안 된다.
 */
export function accrueCashInterest(o) {
  const { cash, annualPct, from, to } = o;
  const none = { cash, gain: 0, days: 0, date: from };

  if (!from || !to || !(annualPct > 0)) return { ...none, date: from || to };
  const days = daysBetween(from, to);
  // 시계가 거꾸로 갔거나(시간대 장난) 같은 날이면 아무 일도 없다
  if (days <= 0) return none;

  /*
   * 잔고가 0 이거나 마이너스면 붙일 이자가 없다. 마이너스에 예금 이율을 곱하면
   * 빚이 불어나는 꼴인데, 이 칸의 이율은 예금 이율이지 신용 이자가 아니다.
   * 대신 날짜는 오늘로 넘겨 둔다 — 안 그러면 나중에 현금을 채웠을 때
   * 그동안 쌓인 날수가 한꺼번에 터진다.
   */
  if (!(cash > 0)) return { ...none, date: to };

  const daily = Math.pow(1 + annualPct / 100, 1 / 365) - 1;
  const gain = Math.round(cash * (Math.pow(1 + daily, days) - 1));

  /*
   * 반올림해서 0 원이면 날짜를 **붙잡아 둔다.** 잔고가 적으면 하루치가 1원도
   * 안 되는데, 그때마다 날짜를 넘기면 영원히 한 푼도 붙지 않는다. 며칠 모아
   * 1원이 될 때까지 기다린다.
   */
  if (gain === 0) return none;

  return { cash: cash + gain, gain, days, date: to };
}

/* ──────────────────── 밴드가 발동하는 가격 ──────────────────── */

/**
 * 켈리 비율 c 를 썼을 때 초과 성장률이 전체 켈리 대비 몇 배인가.
 *   g(c·f*) − r = c·f*ᵀμₑ − ½c²f*ᵀΣf*  이고 Σf* = μₑ 이므로
 *   = (c − c²/2)·f*ᵀμₑ,  전체 켈리(c=1)는 ½·f*ᵀμₑ
 *   → 비율 = 2c − c²
 * 하프 켈리(c=0.5)면 정확히 0.75. 변동성은 c배(=절반)로 줄어든다.
 */
export function kellyGrowthRatio(c) {
  return 2 * c - c * c;
}
