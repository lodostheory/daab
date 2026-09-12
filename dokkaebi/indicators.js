/*
 * indicators.js — 이동평균 기반 추세 지표
 *
 * 무엇에 쓰나: ④ 리밸런싱 탭에서 밴드를 벗어난 종목을 실제로 매매할지
 * 사람이 판단할 때 곁들여 보는 참고 정보다. **매매를 막지 않는다.**
 *
 * 왜 막지 않나: 도깨비의 매수 신호는 '떨어져서 비중이 목표 아래로 갔다'이고
 * 정배열·20일선 반등은 '오르는 중이다'라서 정면으로 어긋난다. 실데이터로 세어
 * 보면(삼성전자·SK하이닉스·NAVER·현대차, 2018~2026, 상대밴드 25%) 매수 60건 중
 * 정배열은 4건(6.7%), 20일선 반등도 4건(6.7%)뿐이다. 추세 동의를 매수 조건으로
 * 걸면 매수의 90% 이상이 막혀 전략의 한쪽 다리가 끊긴다. 반대로 매도 시점에는
 * 정배열이 62.5%, 20일선 위가 75%로 자연히 겹친다 — 올라서 파는 것이니 당연하다.
 *
 * 그래서 이 모듈은 판단 재료만 내놓고, 결정은 화면 앞의 사람에게 맡긴다.
 *
 * 입력은 '오래된 것 → 최신' 순서의 종가 배열이다. 일봉만 있으므로 고가·저가를
 * 쓰는 지표(예: 진짜 의미의 이격도·스토캐스틱)는 여기 없다.
 */

/** 기간별 이동평균. 자료가 모자라면 null. */
export function sma(closes, period, endIndex = closes.length - 1) {
  if (!Array.isArray(closes) || period < 1) return null;
  if (endIndex < 0 || endIndex >= closes.length) return null;
  if (endIndex + 1 < period) return null;
  let sum = 0;
  for (let i = endIndex - period + 1; i <= endIndex; i++) {
    const v = closes[i];
    if (!Number.isFinite(v)) return null;
    sum += v;
  }
  return sum / period;
}

/**
 * 이동평균을 시계열 전체로. 자료가 모자라는 앞부분은 null 이다.
 * 차트에 그대로 넘기면 그 구간은 선이 그려지지 않는다 — 0 으로 채우면
 * 바닥에서 치솟는 가짜 선이 생기므로 null 로 둔다.
 */
export function smaSeries(closes, period) {
  const out = new Array(closes.length).fill(null);
  if (period < 1 || closes.length < period) return out;
  let sum = 0;
  let bad = 0;                       // 창 안에 들어 있는 '숫자가 아닌 값'의 개수
  for (let i = 0; i < closes.length; i++) {
    const v = closes[i];
    if (Number.isFinite(v)) sum += v; else bad++;
    if (i >= period) {
      const drop = closes[i - period];
      if (Number.isFinite(drop)) sum -= drop; else bad--;
    }
    if (i >= period - 1 && bad === 0) out[i] = sum / period;
  }
  return out;
}

/** 기본 이평 기간. 국내에서 흔히 쓰는 조합이다. */
export const MA_PERIODS = [5, 20, 60, 120];

/**
 * 20일선이 60일선을 상향 돌파한 가장 최근 시점을 찾는다(골든크로스).
 * 아래로 뚫은 것(데드크로스)은 dir 을 -1 로 준다.
 *
 * @returns {number|null} 며칠 전인지. 오늘 일어났으면 0. 못 찾으면 null.
 */
export function lastCross(closes, { fast = 20, slow = 60, dir = 1, lookback = 120 } = {}) {
  const last = closes.length - 1;
  const from = Math.max(slow, last - lookback);
  for (let i = last; i > from; i--) {
    const f0 = sma(closes, fast, i - 1);
    const s0 = sma(closes, slow, i - 1);
    const f1 = sma(closes, fast, i);
    const s1 = sma(closes, slow, i);
    if (f0 === null || s0 === null || f1 === null || s1 === null) break;
    const crossedUp = f0 <= s0 && f1 > s1;
    const crossedDown = f0 >= s0 && f1 < s1;
    if (dir > 0 ? crossedUp : crossedDown) return last - i;
  }
  return null;
}

/**
 * 20일선 반등 — 최근 window 일 안에 종가가 20일선 아래로 눌렸다가 지금은 위에 있다.
 *
 * 일봉 종가만 있으므로 '장중에 20일선을 찍고 올라왔다'는 잡아내지 못한다.
 * 종가 기준으로 아래에 있었던 날이 있어야 반등으로 친다.
 */
export function bounceOffMa(closes, { period = 20, window = 5 } = {}) {
  const last = closes.length - 1;
  const now = sma(closes, period, last);
  if (now === null || !(closes[last] > now)) return false;
  for (let i = Math.max(period - 1, last - window); i < last; i++) {
    const m = sma(closes, period, i);
    if (m !== null && closes[i] < m) return true;
  }
  return false;
}

/**
 * 종가 배열 하나에서 추세 상태를 한 번에 뽑는다.
 *
 * @param {number[]} closes 오래된 것 → 최신 순서의 종가
 * @param {Object} [o]
 * @param {number} [o.crossLookback=120] 골든/데드크로스를 며칠까지 거슬러 볼지
 * @param {number} [o.bounceWindow=5]    20일선 반등을 며칠 안으로 볼지
 */
export function trendState(closes, o = {}) {
  const { crossLookback = 120, bounceWindow = 5 } = o;
  const last = closes.length - 1;
  const out = {
    price: last >= 0 ? closes[last] : null,
    ma: {},
    ready: false,        // 120일선까지 다 나오는가
    aligned: false,      // 정배열 5 > 20 > 60 > 120
    alignedDown: false,  // 역배열 5 < 20 < 60 < 120
    aboveMa20: false,
    distMa20: null,      // 20일선 대비 위치 (비율, +면 위)
    goldenCross: null,   // 며칠 전
    deadCross: null,
    bounce20: false,
  };
  if (last < 0) return out;

  for (const p of MA_PERIODS) out.ma[p] = sma(closes, p, last);

  const [m5, m20, m60, m120] = MA_PERIODS.map((p) => out.ma[p]);
  if (m20 !== null) {
    out.aboveMa20 = out.price > m20;
    out.distMa20 = out.price / m20 - 1;
    out.bounce20 = bounceOffMa(closes, { period: 20, window: bounceWindow });
  }
  if (m5 !== null && m20 !== null && m60 !== null && m120 !== null) {
    out.ready = true;
    out.aligned = m5 > m20 && m20 > m60 && m60 > m120;
    out.alignedDown = m5 < m20 && m20 < m60 && m60 < m120;
  }
  out.goldenCross = lastCross(closes, { dir: 1, lookback: crossLookback });
  out.deadCross = lastCross(closes, { dir: -1, lookback: crossLookback });
  return out;
}

/**
 * 저장된 일별 종가에 '오늘의 값'을 얹어 준다.
 *
 * 일별 파일은 장 마감 뒤에 갱신되므로 장중에는 마지막 줄이 어제다. 그대로 쓰면
 * 이평선이 하루 늦는다. 오늘 날짜가 이미 들어 있으면 덮어쓰고, 없으면 덧붙인다.
 *
 * @param {string[]} dates  'YYYY-MM-DD'
 * @param {number[]} closes
 * @param {number} livePrice  현재가 (0 이나 없으면 그대로 둔다)
 * @param {string} today      서울 기준 오늘 'YYYY-MM-DD'
 */
export function withLivePrice(dates, closes, livePrice, today) {
  const out = closes.slice();
  if (!Number.isFinite(livePrice) || livePrice <= 0) return out;
  if (!dates.length) return [livePrice];
  if (dates[dates.length - 1] === today) out[out.length - 1] = livePrice;
  else out.push(livePrice);
  return out;
}

/**
 * 화면에 한 줄로 요약. 배지로 쓸 짧은 말과 색을 함께 준다.
 * 색은 앱의 기존 규칙을 따른다 — 오름세 빨강(pos), 내림세 파랑(neg).
 */
export function trendBadges(t) {
  const out = [];
  if (!t) return out;
  if (t.aligned) out.push({ key: 'aligned', label: '정배열', tone: 'pos', title: '5 > 20 > 60 > 120일선' });
  else if (t.alignedDown) out.push({ key: 'alignedDown', label: '역배열', tone: 'neg', title: '5 < 20 < 60 < 120일선' });

  if (t.goldenCross !== null && (t.deadCross === null || t.goldenCross < t.deadCross)) {
    out.push({
      key: 'golden', label: `골든크로스 ${t.goldenCross}일전`, tone: 'pos',
      title: '20일선이 60일선을 위로 통과했습니다',
    });
  } else if (t.deadCross !== null && (t.goldenCross === null || t.deadCross < t.goldenCross)) {
    out.push({
      key: 'dead', label: `데드크로스 ${t.deadCross}일전`, tone: 'neg',
      title: '20일선이 60일선을 아래로 통과했습니다',
    });
  }

  if (t.bounce20) {
    out.push({ key: 'bounce', label: '20일선 반등', tone: 'pos', title: '최근 20일선 아래로 눌렸다가 위로 올라왔습니다' });
  }
  return out;
}

/* ══════════════════════ 거래량 ══════════════════════ */

/**
 * 거래량 요약 — 최근 하루가 평소보다 많았나 적었나.
 *
 * '평소'는 직전 period 일의 **중앙값**이다. 평균을 쓰면 두어 달 전의 폭발적인
 * 하루가 기준을 통째로 끌어올려, 그 뒤로는 무슨 일이 나도 '평범한 거래량'이
 * 되어 버린다. 중앙값은 그런 하루에 흔들리지 않는다.
 *
 * 거래정지·정리매매로 0 인 날은 '평소'를 계산할 때 빼고 센다. 0 을 섞으면
 * 기준이 실제보다 낮아져 없는 급증이 보인다.
 *
 * @param {number[]} volume 오래된 것 → 최신
 * @param {Object} [o]
 * @param {number} [o.period=20] 비교 기준을 며칠로 잡을지
 * @param {number} [o.partial]   마지막 칸이 '장중 누적'이면 그 값. 급증 판정에서 뺀다.
 */
export function volumeStats(volume, o = {}) {
  const { period = 20, partial = null } = o;
  const out = { last: null, base: null, ratio: null, surge: false, dry: false, partial: partial !== null };
  if (!Array.isArray(volume) || !volume.length) return out;

  // 장중 누적치는 하루가 끝나지 않은 값이라 '적다'가 당연하다. 비교에서 뺀다.
  const done = partial !== null ? volume.slice(0, -1) : volume;
  if (!done.length) return out;

  /*
   * 끝에서부터 '아는 값'을 찾아 내려온다. 마지막 칸이 비어 있는 일이 흔하다 —
   * 일별 파일은 장 마감 뒤에 갱신되므로 그날 칸이 아직 없고, 장이 닫혀 있으면
   * 실시간 거래량도 받아 오지 않는다. 그 칸을 0 으로 보면 '거래정지'가 되어
   * 배율이 통째로 사라진다.
   */
  let end = done.length - 1;
  while (end >= 0 && !(Number.isFinite(done[end]) && done[end] > 0)) end--;
  if (end < 0) return out;

  out.last = done[end];
  const prior = done.slice(Math.max(0, end - period), end)
    .filter((v) => Number.isFinite(v) && v > 0);
  if (prior.length < 5) return out;

  const sorted = prior.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  out.base = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  if (!(out.base > 0)) return out;

  out.ratio = out.last / out.base;
  out.surge = out.ratio >= 2;
  out.dry = out.ratio <= 0.5;
  return out;
}

/* ══════════════════════ 지지선 · 저항선 ══════════════════════ */

/**
 * 스윙 피벗 — 앞뒤 k일을 통틀어 가장 높은(낮은) 종가인 날.
 *
 * 종가만 쓴다. 장중 꼬리는 지나가는 자국일 뿐 '거기서 장이 끝났다'는 합의가
 * 아니고, 이 화면의 이평선이 전부 종가 기준이라 섞으면 눈으로 맞춰볼 수 없다.
 *
 * 값이 죽 평평한 구간은 피벗이 아니다 — 한쪽이라도 **엄격히** 낮아야 고점이다.
 * 그러지 않으면 거래정지로 같은 값이 이어진 구간이 통째로 고점이자 저점이 된다.
 *
 * 마지막 k일은 오른쪽 어깨가 아직 없어 피벗이 될 수 없다. 당연한 한계다 —
 * 고점인지는 그 뒤로 며칠을 더 봐야 알 수 있다.
 */
export function pivots(closes, { k = 5 } = {}) {
  const highs = [];
  const lows = [];
  if (!Array.isArray(closes)) return { highs, lows };

  for (let i = k; i < closes.length - k; i++) {
    const v = closes[i];
    if (!Number.isFinite(v)) continue;
    let isHigh = true, isLow = true;
    let strictHigh = false, strictLow = false;
    for (let j = i - k; j <= i + k; j++) {
      if (j === i) continue;
      const w = closes[j];
      if (!Number.isFinite(w)) { isHigh = isLow = false; break; }
      if (w > v) { isHigh = false; strictLow = true; }
      if (w < v) { isLow = false; strictHigh = true; }
    }
    if (isHigh && strictHigh) highs.push({ i, price: v });
    if (isLow && strictLow) lows.push({ i, price: v });
  }
  return { highs: thin(highs, k, 1), lows: thin(lows, k, -1) };
}

/**
 * 붙어 있는 피벗을 하나로 줄인다 — k일 안에 다시 나온 고점은 **같은 한 번의**
 * 출렁임이다. 날짜마다 하나씩 세면 뒤에서 가격대를 묶을 때 '여러 번 부딪힌
 * 단단한 자리'로 둔갑한다. 고가에 며칠 눌러앉은 구간이 대표적이다.
 *
 * (그런 구간은 가운데 날이 판정에서 빠져 앞뒤로 갈라지기까지 한다. 이웃한
 *  날짜만 붙여서는 못 메우고, 이렇게 k일 간격으로 훑어야 하나로 모인다.)
 *
 * 남기는 하나는 무리에서 가장 극단인 날 — 고점이면 가장 높은 날이다.
 * 값이 같으면 **나중 날**을 남긴다. 그 자리를 마지막으로 시험한 날짜라서
 * 최근성 가중과 ageDays 가 둘 다 맞는다.
 */
function thin(list, k, dir) {
  const out = [];
  let best = null;
  for (const p of list) {
    if (best && p.i - best.i <= k) {
      // 같은 무리 — 더 극단이거나, 같은 값이면 더 나중 날로 갈아탄다
      if (dir > 0 ? p.price >= best.price : p.price <= best.price) best = { ...p, i: p.i };
      continue;
    }
    if (best) out.push(best);
    best = p;
  }
  if (best) out.push(best);
  return out;
}

/**
 * 지지선 · 저항선.
 *
 * 스윙 고점과 저점을 **한 통에 넣고** 가격대로 묶은 뒤, 지금 가격보다 아래면
 * 지지, 위면 저항으로 부른다. 고점만 저항이라고 보지 않는 이유는, 한 번 뚫린
 * 저항이 다음에는 지지 노릇을 하기 때문이다 — 그 자리를 기억하는 건 같은
 * 사람들이다.
 *
 * 각 피벗의 무게는 세 가지를 곱한 것이다.
 *   · 최근일수록 무겁다 (오래된 자리는 기억하는 사람이 적다)
 *   · 거래량이 실렸으면 무겁다 (많이 부딪힌 자리일수록 단단하다)
 * 그리고 마지막에 '지금 가격에서 가까울수록' 점수를 올려 순위를 매긴다.
 * 30% 떨어진 자리가 아무리 단단해도 오늘의 판단에는 쓸모가 없다.
 *
 * @param {number[]} closes
 * @param {Object} [o]
 * @param {number}   [o.k=5]          피벗 판정 폭(앞뒤 며칠)
 * @param {number}   [o.tol=0.02]     이 비율 안에 들면 같은 가격대로 본다
 * @param {number[]} [o.volume]       같은 길이의 거래량 (없으면 무게를 1 로)
 * @param {number}   [o.price]        기준가 (기본: 마지막 종가)
 * @param {number}   [o.maxEach=2]    지지·저항 각각 몇 개까지
 * @param {number}   [o.range=0.30]   기준가에서 이 비율 밖은 버린다
 */
export function supportResistance(closes, o = {}) {
  const {
    k = 5, tol = 0.02, volume = null, maxEach = 2, range = 0.30,
  } = o;
  const price = Number.isFinite(o.price) ? o.price : closes[closes.length - 1];
  const out = { support: [], resistance: [], price };
  if (!Array.isArray(closes) || closes.length < k * 2 + 3 || !(price > 0)) return out;

  const { highs, lows } = pivots(closes, { k });
  const all = [...highs, ...lows];
  if (!all.length) return out;

  // 거래량 무게의 기준은 중앙값. 평균은 폭발한 하루에 끌려간다.
  let volBase = 0;
  if (Array.isArray(volume) && volume.length === closes.length) {
    const pos = volume.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
    if (pos.length >= 5) volBase = pos[pos.length >> 1];
  }

  const last = closes.length - 1;
  for (const p of all) {
    // 가장 오래된 피벗도 절반의 무게는 남긴다 — 0 이 되면 아예 없는 것과 같다
    const recency = 0.5 + 0.5 * (p.i / Math.max(last, 1));
    let volW = 1;
    if (volBase > 0) {
      const v = volume[p.i];
      // 위아래로 잘라 둔다. 거래량 100배인 하루가 레벨 하나를 독점하지 않도록.
      if (Number.isFinite(v) && v > 0) volW = Math.min(2, Math.max(0.5, v / volBase));
    }
    p.w = recency * volW;
  }

  // 가격순으로 훑으며 묶는다. 묶음의 폭을 tol 로 **고정**해 사슬처럼
  // 끝없이 이어지는 것을 막는다 (이웃끼리만 보면 띠 전체가 한 덩어리가 된다).
  all.sort((a, b) => a.price - b.price);
  const clusters = [];
  let cur = null;
  for (const p of all) {
    if (cur && p.price <= cur.min * (1 + tol)) {
      cur.items.push(p);
    } else {
      cur = { min: p.price, items: [p] };
      clusters.push(cur);
    }
  }

  const levels = [];
  for (const c of clusters) {
    let wsum = 0, psum = 0, newest = 0;
    for (const p of c.items) { wsum += p.w; psum += p.price * p.w; if (p.i > newest) newest = p.i; }
    if (!(wsum > 0)) continue;
    const lv = psum / wsum;
    const dist = Math.abs(lv / price - 1);
    if (dist > range) continue;
    levels.push({
      price: lv,
      touches: c.items.length,
      strength: wsum,
      lastIdx: newest,
      ageDays: last - newest,
      // 가까울수록 높은 점수. 10% 떨어지면 절반으로 친다.
      score: wsum / (1 + dist / 0.10),
    });
  }

  /*
   * 점수 높은 순으로 고르되, 이미 고른 선과 tol 안으로 붙는 것은 버린다.
   *
   * 위에서 가격대를 묶을 때 칸의 폭을 tol 로 고정했더니(사슬처럼 이어지는 걸
   * 막으려고) 칸 경계가 가까운 두 자리 사이를 가르는 일이 생긴다. 실제로
   * NAVER 에서 193,701 과 195,800 이 1% 차이로 따로 잡혀 화면에 겹친 두 줄이
   * 그려졌다. 묶는 규칙은 그대로 두고, 내놓기 직전에 한 번 더 걸러 낸다.
   */
  const pick = (arr) => {
    const out = [];
    for (const l of arr.sort((a, b) => b.score - a.score)) {
      if (out.length >= maxEach) break;
      if (out.some((k) => Math.abs(l.price / k.price - 1) <= tol)) continue;
      out.push(l);
    }
    return out.sort((a, b) => b.price - a.price);
  };

  out.support = pick(levels.filter((l) => l.price < price));
  out.resistance = pick(levels.filter((l) => l.price >= price));
  return out;
}

/* ══════════════════════ RSI · MACD ══════════════════════ */

/**
 * 지수이동평균. 앞 period 개의 단순평균으로 시작한다.
 *
 * 첫 값 하나로 시작하는 구현도 흔하지만, 그러면 초반 수십 개가 그 한 값에
 * 끌려다닌다. 단순평균으로 앉히면 빨리 제자리를 찾는다.
 * 자료가 모자라는 앞부분은 null 이라 차트에서 선이 늦게 시작한다.
 */
export function ema(values, period) {
  const out = new Array(values.length).fill(null);
  if (period < 1 || values.length < period) return out;

  let sum = 0;
  for (let i = 0; i < period; i++) {
    if (!Number.isFinite(values[i])) return out;   // 앞부분이 비면 시작점을 못 잡는다
    sum += values[i];
  }
  let prev = sum / period;
  out[period - 1] = prev;

  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) { out[i] = null; continue; }
    prev = v * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/**
 * RSI — 와일더 방식.
 *
 * 오른 날의 상승폭 평균과 내린 날의 하락폭 평균을 견준다.
 *   RS = 평균상승 / 평균하락,  RSI = 100 − 100/(1+RS)
 * 첫 평균은 period 일의 단순평균, 이후는 와일더 평활
 *   평균 = (직전평균 × (period−1) + 오늘값) / period
 * 이다. 흔히 쓰는 EMA(period) 와는 계수가 달라서(1/period vs 2/(period+1))
 * 섞으면 값이 눈에 띄게 어긋난다.
 *
 * 내린 날이 하나도 없으면 RS 가 무한대라 RSI 는 100 이다. 0 으로 나누는 꼴을
 * 피하려고 따로 잡아 준다. 반대로 오른 날이 없으면 0.
 */
export function rsi(closes, period = 14) {
  const out = new Array(closes.length).fill(null);
  if (period < 1 || closes.length <= period) return out;

  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    if (!Number.isFinite(closes[i]) || !Number.isFinite(closes[i - 1])) return out;
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d; else loss -= d;
  }
  let avgG = gain / period;
  let avgL = loss / period;
  const level = () => (avgL === 0 ? (avgG === 0 ? 50 : 100) : 100 - 100 / (1 + avgG / avgL));
  out[period] = level();

  for (let i = period + 1; i < closes.length; i++) {
    if (!Number.isFinite(closes[i]) || !Number.isFinite(closes[i - 1])) { out[i] = null; continue; }
    const d = closes[i] - closes[i - 1];
    avgG = (avgG * (period - 1) + (d > 0 ? d : 0)) / period;
    avgL = (avgL * (period - 1) + (d < 0 ? -d : 0)) / period;
    out[i] = level();
  }
  return out;
}

/**
 * MACD — 빠른 EMA 와 느린 EMA 의 차, 그리고 그 차의 EMA(신호선).
 * 히스토그램은 둘의 간격이다: 0 위로 올라오면 단기가 장기를 앞지르는 중이다.
 *
 * 신호선은 MACD 선이 **생긴 뒤부터** 세어야 한다. null 을 0 으로 채워 넣고
 * 평균을 내면 신호선이 한참 눌린 채 시작해 히스토그램에 가짜 봉우리가 생긴다.
 *
 * @returns {{macd:(number|null)[], signal:(number|null)[], hist:(number|null)[]}}
 */
export function macd(closes, o = {}) {
  const { fast = 12, slow = 26, signal = 9 } = o;
  const n = closes.length;
  const out = {
    macd: new Array(n).fill(null),
    signal: new Array(n).fill(null),
    hist: new Array(n).fill(null),
  };

  const ef = ema(closes, fast);
  const es = ema(closes, slow);
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(ef[i]) && Number.isFinite(es[i])) out.macd[i] = ef[i] - es[i];
  }

  // MACD 가 시작되는 자리부터 잘라 신호선을 구한 뒤, 제자리에 되돌려 놓는다
  const from = out.macd.findIndex((v) => Number.isFinite(v));
  if (from < 0) return out;
  const sig = ema(out.macd.slice(from), signal);
  for (let i = 0; i < sig.length; i++) {
    if (!Number.isFinite(sig[i])) continue;
    out.signal[from + i] = sig[i];
    out.hist[from + i] = out.macd[from + i] - sig[i];
  }
  return out;
}
