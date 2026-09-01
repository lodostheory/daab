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
  if (dates.length < 30) {
    throw new Error(`공통 거래일이 ${dates.length}일뿐입니다. 기간이나 종목 구성을 조정하세요.`);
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
  buyBps: 1.5,     // 매수 수수료 0.015% (온라인 위탁 기준)
  sellBps: 1.5,    // 매도 수수료 0.015%
  taxBps: 15,      // 증권거래세 0.15% (매도 시에만)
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
  relBand: 25,       // %
  minHoldDays: 0,    // 최소 재실행 간격(거래일)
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
    const wTgt = targets[c];
    const driftAbs = (wNow - wTgt) * 100;                       // %p
    const driftRel = wTgt > 0 ? (wNow / wTgt - 1) * 100 : 0;    // %
    const breached =
      (absBand > 0 && Math.abs(driftAbs) >= absBand) ||
      (relBand > 0 && wTgt > 0 && Math.abs(driftRel) >= relBand);
    if (breached) anyBreach = true;

    let want = px > 0 ? (wTgt * total) / px : 0;
    if (integerShares) want = Math.floor(want + 1e-9);
    const qty = want - sh;
    const side = qty > 0 ? 'buy' : qty < 0 ? 'sell' : 'hold';
    const amount = Math.abs(qty) * px;
    if (side === 'sell') estCost += amount * ((costs.sellBps + costs.taxBps) / 1e4 + slipF);
    if (side === 'buy') estCost += amount * (costs.buyBps / 1e4 + slipF);

    rows.push({
      code: c, price: px, shares: sh, value,
      weightNow: wNow, weightTarget: wTgt,
      driftAbs, driftRel, breached,
      side, qty: Math.abs(qty), amount, targetShares: want,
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

/* ────────────────────────────── 비중 헬퍼 ────────────────────────────── */

/** 입력된 비중(%)들을 합 100%가 되도록 정규화해 소수 비중 맵으로 변환 */
export function normalizeWeights(rawPct, cashPct) {
  const sum = Object.values(rawPct).reduce((a, b) => a + b, 0) + cashPct;
  if (sum <= 0) throw new Error('비중 합계가 0입니다.');
  const targets = {};
  for (const c in rawPct) targets[c] = rawPct[c] / sum;
  return { targets, cashTarget: cashPct / sum };
}
