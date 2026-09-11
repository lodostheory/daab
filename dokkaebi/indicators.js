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
