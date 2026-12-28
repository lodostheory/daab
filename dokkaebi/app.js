/*
 * app.js — 화면 로직
 */

import { store } from './data.js';
import {
  alignSeries, runComparison, sweepBands, computeOrders, driftSeverity, driftLabel,
  accrueCashInterest,
  normalizeWeights, DEFAULT_COSTS, TRADING_DAYS,
  estimateMoments, kellyWeights, kellyGrowthRatio,
  computeShortOrders, shortSell, usSell, DEFAULT_SHORT_RULE,
} from './engine.js';
import { lineChart, stackedArea, barChart, LEVEL_COLOR } from './chart.js';
import { shouldPoll, marketStatus, kstClock, kstDate, isKrxOpen } from './market.js';
import {
  trendState, withLivePrice, trendBadges, smaSeries,
  volumeStats, rsi, macd,
} from './indicators.js';
import { cloud } from './auth.js';

const $ = (id) => document.getElementById(id);
/*
 * 저장은 로그인한 계정(클라우드)에만 한다. 이 기기에는 아무것도 적지 않는다.
 *
 * 아래 두 자리는 예전 판이 이 기기에 적어 두던 곳이다. **읽고 지우기만 한다** — 로그인할 때
 * 계정에 없는 것이면 옮기고 비운다(retireDeviceCopy).
 *   dokkaebi.state.v1          로그인하지 않은 채 쓴 것
 *   dokkaebi.state.v1.<uid>    계정 사본
 */
const LS_GUEST = 'dokkaebi.state.v1';
const lsKey = (uid) => `${LS_GUEST}.${uid}`;

const PALETTE = ['#3b5bdb', '#c0392b', '#1f7a4d', '#b7791f', '#7b4fbf', '#0e8ea3', '#d1568d', '#5a6b7a', '#8a6d3b', '#2c8c5a'];

const won = (v) => Math.round(v).toLocaleString('ko-KR');

/* ─────────────────── 천 단위 쉼표가 붙는 금액 입력칸 ───────────────────
 * <input type="number"> 는 쉼표를 표시할 수 없다. 브라우저가 "265,500" 을
 * 유효한 값으로 인정하지 않아 value 가 통째로 비어 버린다. 그래서 text 로
 * 두고 서식을 직접 넣는다. 대신 숫자만 통과시키고 inputmode 로 모바일에서
 * 숫자 키패드가 뜨게 한다.
 */
const onlyDigits = (s) => String(s ?? '').replace(/[^\d]/g, '');

/**
 * 보유 현금은 마이너스가 될 수 있다. 주수를 늘리면 그만큼 현금이 줄어드는데,
 * 가진 돈보다 많이 사면 음수가 된다. 그 사실을 감추지 않고 그대로 보여 준다.
 * (감추려고 0 으로 자르면 총평가금액이 맞지 않게 되고, 주수를 되돌려도
 *  현금이 복구되지 않는다.)
 */
const groupNum = (v, allowNeg = false) => {
  const s = String(v ?? '');
  const neg = allowNeg && /^\s*-/.test(s);
  const d = onlyDigits(s).replace(/^0+(?=\d)/, '');
  if (!d) return neg ? '-' : '';
  return (neg ? '-' : '') + Number(d).toLocaleString('ko-KR');
};
const parseNum = (s, allowNeg = false) => {
  const neg = allowNeg && /^\s*-/.test(String(s ?? ''));
  const n = Number(onlyDigits(s)) || 0;
  return neg ? -n : n;
};

/**
 * 입력 중에도 쉼표를 유지한다. 서식을 다시 넣으면 캐럿이 끝으로 튀므로,
 * 커서 앞의 '숫자 개수'를 세어 두었다가 같은 자리에 되돌려 놓는다.
 */
function attachMoneyInput(el, onChange, { allowNegative = false } = {}) {
  el.addEventListener('input', () => {
    const head = el.value.slice(0, el.selectionStart ?? el.value.length);
    const before = onlyDigits(head).length;
    el.value = groupNum(el.value, allowNegative);
    let pos = 0, seen = 0;
    if (el.value.startsWith('-')) pos = 1;
    while (pos < el.value.length && seen < before) {
      if (/\d/.test(el.value[pos])) seen++;
      pos++;
    }
    try { el.setSelectionRange(pos, pos); } catch { /* 지원 안 하면 무시 */ }
    onChange(parseNum(el.value, allowNegative));
  });
}

/* ─────────────────────────── 기간 프리셋 ───────────────────────────
 * ④ 백테스트 기간과 ② 켈리 추정 기간이 같은 방식으로 동작한다.
 * 다만 두 값은 서로 독립이다 — 하나는 전략을 검증할 구간이고,
 * 다른 하나는 μ·Σ 를 뽑을 구간이라 목적이 다르다.
 */
const PERIOD_LABEL = {
  '1m': '최근 1개월', '3m': '최근 3개월', '6m': '최근 6개월',
  '1y': '최근 1년', '2y': '최근 2년', '3y': '최근 3년', '5y': '최근 5년',
  all: '전체 기간', custom: '직접 지정',
};

/**
 * 프리셋을 실제 날짜 구간으로 바꾼다.
 * '최근 N년'의 기준점은 오늘이 아니라 **자료의 마지막 날**이다. 시세가 며칠
 * 밀려 있어도 표본 길이가 들쭉날쭉해지지 않는다.
 * 빈 문자열은 alignSeries 에서 '제한 없음'을 뜻한다.
 */
function rangeFor(period, lastDate, customStart = '', customEnd = '') {
  if (period === 'custom') return { start: customStart || '', end: customEnd || '' };
  // 개월로 센다. 6개월처럼 해 단위로 떨어지지 않는 구간이 생겼기 때문이다.
  const months = { '1m': 1, '3m': 3, '6m': 6, '1y': 12, '2y': 24, '3y': 36, '5y': 60 }[period];
  if (!months || !lastDate) return { start: '', end: '' };

  /*
   * 달을 빼면 말일이 넘칠 수 있다 — 8월 31일에서 6개월을 빼면 2월 31일이 되고
   * 자바스크립트는 이를 3월 초로 굴려 버린다. 그러면 구간이 이틀쯤 짧아진다.
   * 1일로 옮겨 달을 뺀 뒤, 그 달의 말일을 넘지 않게 되돌린다.
   */
  const d = new Date(lastDate + 'T00:00:00Z');
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - months);
  const lastOfMonth = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastOfMonth));
  return { start: d.toISOString().slice(0, 10), end: lastDate };
}

/** 지표 카드처럼 폭이 좁은 곳에서 쓰는 축약 금액 표기 (1,299만원 / 1.25억원) */
function wonShort(v) {
  const a = Math.abs(v);
  /*
   * 조 단위까지 센다. 거래대금은 대형주 하루치가 조를 넘는데(삼성전자 3.6조),
   * 억으로만 적으면 '36170.86억원' 이 되어 자릿수를 눈으로 셀 수 없다.
   */
  if (a >= 1e12) return (v / 1e12).toFixed(2).replace(/\.?0+$/, '') + '조원';
  /*
   * 100억을 넘으면 소수점을 버린다. '1215.12억원' 은 소수점이 자릿수를 세는 눈을
   * 가로막아 1215억인지 121억인지가 한눈에 들어오지 않는다. 그 아래에서만
   * 소수 둘째 자리가 뜻을 가진다(3.62억 ↔ 3.6억).
   */
  if (a >= 1e10) return Math.round(v / 1e8).toLocaleString('ko-KR') + '억원';
  if (a >= 1e8) return (v / 1e8).toFixed(2).replace(/\.?0+$/, '') + '억원';
  if (a >= 1e6) return Math.round(v / 1e4).toLocaleString('ko-KR') + '만원';
  return Math.round(v).toLocaleString('ko-KR') + '원';
}
const pct = (v, d = 2) => (v * 100).toFixed(d) + '%';
const signPct = (v, d = 2) => (v >= 0 ? '+' : '') + (v * 100).toFixed(d) + '%';

/** 현재 활성화된 밴드 기준을 사람이 읽는 문구로 */
function bandLabel() {
  const { absBand, relBand } = state.rule;
  const parts = [];
  if (relBand > 0) parts.push(`목표 대비 ±${relBand}%`);
  if (absBand > 0) parts.push(`±${absBand}%p`);
  return parts.join(' 또는 ') || '밴드 미설정';
}

/** 밴드 민감도 분석을 상대/절대 중 어느 쪽으로 돌릴지 */
function sweepType() {
  return state.rule.absBand > 0 && state.rule.relBand === 0 ? 'abs' : 'rel';
}

const bandTick = (s) => (s.type === 'abs' ? `±${s.band}%p` : `±${s.band}%`);

/* ────────────────────────────── 상태 ────────────────────────────── */

const state = {
  holdings: [],        // [{code, weight}]  weight = 목표비중(%)
  cashWeight: 40,
  capital: 10000000,
  rule: { mode: 'band', period: 'monthly', absBand: 0, relBand: 10, minHoldDays: 1 },
  costs: { ...DEFAULT_COSTS },
  cashYieldPct: 3.0,
  backPeriod: 'all',   // 백테스트 기간 프리셋 ('custom' 일 때만 아래 날짜를 쓴다)
  startDate: '',
  endDate: '',
  // prevClose 는 '전일 대비'를 계산하기 위한 전일종가다. 등락률을 그대로
  // 담아 두지 않는 이유는 사용자가 현재가를 직접 고칠 수 있기 때문이다 —
  // 기준가를 들고 있어야 고친 값에 맞춰 등락률이 따라 움직인다.
  // volume 은 '오늘 장 시작부터 지금까지' 누적 거래량이다. 아직 끝나지 않은
  // 값이라 추세 차트의 마지막 막대를 흐리게 그리고, 급증 판정에서는 뺀다.
  live: { shares: {}, prices: {}, prevClose: {}, volume: {}, cash: 10000000 },
  autoCash: true,      // 주수를 바꾸면 현금을 그만큼 자동으로 조정한다
  /*
   * 보유 현금을 사람이 직접 건드렸는가. 건드리기 전까지는 ① 초기 자본을 그대로
   * 따라간다 — 처음 여는 사람이 ① 에 5천만원을 적어 놓고 ③ 로 갔을 때 400만원이
   * 놓여 있으면 주문 지시서가 통째로 헛것이 되기 때문이다. 한 번 손대면(또는
   * 주수를 넣어 현금이 실제 잔고를 뜻하게 되면) 다시는 따라가지 않는다.
   */
  cashTouched: false,
  /*
   * 현금 이자를 마지막으로 붙인 날(서울 기준 'YYYY-MM-DD'). 비어 있으면 처음
   * 여는 것이므로 소급하지 않고 오늘을 기준으로 잡는다 — 언제부터 들고 있던
   * 돈인지 알 길이 없는데 지난 날짜를 지어내 붙일 수는 없다.
   */
  cashInterestDate: '',
  kelly: { fraction: 0.5, rfPct: 3.0, shrink: 0.2, maxPct: 50,
           period: '1y', startDate: '', endDate: '' },
  /*
   * 초단기 탭. 도깨비와 갈래가 다르다 — 목표비중 없이 종목마다 기준단가(base)를
   * 적고, 거기서 오르면·내리면 전량 판다. ① 의 holdings 와 섞이지 않는다.
   * 현재가는 state.live.prices 를 같이 쓴다(같은 종목이면 같은 값이어야 한다).
   */
  short: { holdings: [], rule: { ...DEFAULT_SHORT_RULE } },   // holdings: [{code, shares, base}]
  /*
   * 초단기 매매 원장. '매매기록 반영' 을 누른 순간의 값을 그대로 적어 둔다 — 나중에
   * 종목을 지우거나 기준을 다시 잡아도 지난 기록이 따라 움직이면 안 된다.
   * [{at, code, name, signal, qty, base, price, ret, gross, cost, net}]
   */
  shortLog: [],
  /*
   * 미국 주식 탭의 종목. shares(소수점 가능)·base(달러)는 보유할 때만 있다.
   * code 는 네이버(로이터) 코드라 대소문자가 뜻을 가진다(NVDA.O · KO · BRKb).
   */
  usStocks: [{ code: 'NVDA.O', name: '엔비디아' }],
  usFeePct: 0.25,             // 미국 주식 매도 수수료(%) — 국내 증권사 온라인 기본 수수료가 대개 이 값
};

/** 마지막으로 주입된 상태 이후 사용자가 실제로 입력했는가 */
let stateDirty = false;

/** 아무것도 입력하지 않은 처음 상태. 로그아웃할 때 이 값으로 되돌린다. */
const DEFAULT_STATE = JSON.parse(JSON.stringify(state));

const freshState = () => JSON.parse(JSON.stringify(DEFAULT_STATE));
/** worker 의 usstock.js 와 같은 규칙 — 로이터 코드(NVDA.O · KO · BRKb), 최대 10개 */
const US_CODE_RE = /^[A-Za-z0-9]{1,10}(?:\.[A-Z]{1,2})?$/;
const US_MAX = 10;
const DEFAULT_US_CODES = DEFAULT_STATE.usStocks.map((x) => x.code).join();

/** 바뀐 것을 알린다. 로그인했으면 계정에 올리고, 아니면 화면에만 남는다(안내 바가 그렇게 말한다). */
function saveState() {
  stateDirty = true;          // 로그아웃 상태의 입력도 '건드렸다'로 친다
  scheduleCloudSave();        // 로그인하지 않았으면 이 안에서 조용히 지나간다
}

/**
 * 하루 한 번 현금에 이자를 붙인다.
 *
 * 붙이고 나면 cashTouched 를 세운다. 안 그러면 ① 초기 자본을 따라가는 상태로
 * 남아, collectConfig 가 '현금이 초기 자본과 다르다'며 곧바로 되돌려 놓는다 —
 * 붙인 이자가 다음 설정 입력 한 번에 사라진다.
 *
 * @returns {{gain:number, days:number}|null} 실제로 붙였을 때만
 */
function applyCashInterest() {
  const today = kstDate();
  const r = accrueCashInterest({
    cash: Number(state.live.cash) || 0,
    annualPct: Number(state.cashYieldPct) || 0,
    from: state.cashInterestDate,
    to: today,
  });
  const moved = r.date !== state.cashInterestDate;
  state.cashInterestDate = r.date;
  if (!r.gain) {
    if (moved) saveState();
    return null;
  }
  state.live.cash = r.cash;
  state.cashTouched = true;
  syncCashInput();
  refreshSignalCells({ notify: false });
  saveState();
  setCashInterestNote(r.gain, r.days);
  return { gain: r.gain, days: r.days };
}

/** 이자가 붙었다고 알린다. 잔고가 저 혼자 움직이면 놀라기 때문이다. */
function setCashInterestNote(gain, days) {
  const el = $('cashInterestNote');
  if (!el) return;
  el.textContent = `현금 이자 ${groupNum(gain)}원이 붙었습니다`
    + (days > 1 ? ` (${days}일치)` : '');
  el.hidden = false;
}

/** 적어 둘 만한 것이 있는가. 빈 상태를 적으면 멀쩡한 사본을 지우는 셈이 된다. */
function worthSaving(st = state) {
  return (st.holdings || []).length > 0
    || ((st.short || {}).holdings || []).length > 0
    || (st.shortLog || []).length > 0
    || usStocksChanged(st);
}

/** 미국 주식 목록을 처음(엔비디아 하나)에서 바꿨는가 — 지운 것도 바꾼 것이다 */
function usStocksChanged(st = state) {
  if (!Array.isArray(st.usStocks)) return false;
  return st.usStocks.map((x) => x.code).join() !== DEFAULT_US_CODES
    || st.usStocks.some((x) => x.shares > 0 || x.base > 0);
}

/** 저장본의 미국 종목 목록을 믿을 만한 모양으로. 없으면(예전 저장본) 처음 목록. */
function cleanUsStocks(list, fallback) {
  if (!Array.isArray(list)) return fallback;
  const out = [];
  for (const x of list) {
    const code = x && String(x.code || '');
    if (!US_CODE_RE.test(code) || out.some((y) => y.code === code)) continue;
    const pos = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
    out.push({ code, name: String((x && x.name) || code).slice(0, 80), shares: pos(x.shares), base: pos(x.base) });
    if (out.length >= US_MAX) break;
  }
  return out;
}

/* ── 예전 판이 이 기기에 남긴 것 — 읽고 지우기만 한다 ── */
function readOld(key) {
  try {
    const x = JSON.parse(localStorage.getItem(key) || 'null');
    return x && worthSaving(x) ? x : null;
  } catch { return null; }
}
const loadGuest = () => readOld(LS_GUEST);
const loadLocal = (uid) => readOld(lsKey(uid));
function dropOld(...keys) {
  for (const k of keys) { try { localStorage.removeItem(k); } catch { /* noop */ } }
}

let lastResult = null; // 마지막 백테스트 결과 (리사이즈 시 재그리기)

/* ──────────────────── 구글 로그인 · 클라우드 동기화 ──────────────────── */
/*
 * 저장은 로그인한 계정에만 붙는다. 로그인하지 않아도 계산은 전부 되지만 아무것도
 * 남지 않는다 — 공용 PC 에서 앞사람의 보유 수량·현금이 다음 사람에게 보이지
 * 않게 하려는 것이다.
 * 네트워크나 Firebase 설정이 잘못돼 있어도 앱 본체(계산)는 멈추지 않아야 한다.
 */

let cloudTimer = null;
let cloudLoading = false;   // 화면을 갈아 끼우는 중에는 되쓰기를 막는다
/*
 * 계정 자료를 불러와 맞춘 뒤에만 true. 그 전에는(불러오는 중이거나 실패했으면) 올리지 않는다 —
 * 이 기기에 사본이 없으므로, 빈 화면이 한 번 올라가면 계정 자료를 되찾을 곳이 없다.
 */
let cloudReady = false;
let cloudDirty = false;     // 아직 올리지 않은 변경이 있다
let cloudSaving = 0;        // 올리는 중인 요청 수
let cloudFailed = false;    // 마지막 저장이 실패했다
let signInRetry = null;
let lastTouch = 0;          // 사람이 마지막으로 만진 때(ms)

function setSync(text, isError = false) {
  const el = $('syncState');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('err', isError);
}

/** 앱 설정만 추려낸다. 클라우드에 올릴 대상 */
function syncPayload() {
  return {
    holdings: state.holdings,
    cashWeight: state.cashWeight,
    capital: state.capital,
    rule: state.rule,
    costs: state.costs,
    cashYieldPct: state.cashYieldPct,
    backPeriod: state.backPeriod,
    startDate: state.startDate,
    endDate: state.endDate,
    live: state.live,
    autoCash: state.autoCash,
    cashTouched: state.cashTouched,
    cashInterestDate: state.cashInterestDate,
    kelly: state.kelly,
    short: state.short,
    shortLog: state.shortLog,
    usStocks: state.usStocks,
    usFeePct: state.usFeePct,
  };
}

/** 입력할 때마다 쓰지 않도록 묶어서 저장 */
function scheduleCloudSave(ms = 1200) {
  if (!cloud.user || cloudLoading || !cloudReady) return;
  cloudDirty = true;
  clearTimeout(cloudTimer);
  if (!cloudFailed) setSync('저장 중…');
  cloudTimer = setTimeout(flushCloud, ms);
}

/** 남은 변경을 지금 올린다. 올릴 것이 없거나 올렸으면 true, 실패하면 false */
async function flushCloud() {
  clearTimeout(cloudTimer);
  if (!cloud.user || !cloudReady || !cloudDirty) return true;
  cloudDirty = false;
  cloudSaving++;
  try {
    await cloud.save(syncPayload());
    cloudFailed = false;
    if (!cloudDirty) setSync(`동기화됨 · ${new Date().toLocaleTimeString('ko-KR')}`);
    return true;
  } catch (e) {
    cloudDirty = true;
    cloudFailed = true;
    setSync('저장 실패 — 다시 시도합니다', true);
    console.warn('[sync] 저장 실패', e);
    clearTimeout(cloudTimer);
    cloudTimer = setTimeout(flushCloud, 10 * 1000);
    return false;
  } finally { cloudSaving--; }
}

/** 창을 닫거나 다른 앱으로 넘어갈 때 — 이 기기에 남지 않으므로 묶어 둔 것을 그 자리에서 올린다 */
function setupLeaveGuard() {
  const touch = () => { lastTouch = Date.now(); };
  document.addEventListener('input', touch, true);
  document.addEventListener('click', touch, true);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushCloud(); });
  window.addEventListener('pagehide', () => { flushCloud(); });
  window.addEventListener('beforeunload', (e) => {
    if (!cloud.user || !(cloudDirty || cloudSaving)) return;
    flushCloud();
    // 시세 갱신이 저절로 저장하는 중이라면 붙잡지 않는다. 방금 사람이 고쳤거나 저장이 막혀 있을 때만.
    if (!cloudFailed && Date.now() - lastTouch > 5000) return;
    e.preventDefault();
    e.returnValue = '';
  });
}

/**
 * 화면 상태를 통째로 갈아 끼운다. 기존 값에 얹지 않고 기본값에서 다시 쌓기
 * 때문에, 앞 사용자의 보유 수량이 남아 있는 일이 없다.
 */
/*
 * 시세 파일이 없는 한국 주식(ETF 등)의 저장된 현재가는 버린다. 예전 판에서는 그 자리에
 * 가상(데모) 종가가 들어가 저장됐을 수 있고, 저장분은 계정에도 올라가 있어 로그인할
 * 때 되돌아온다. 지우면 곧바로 네이버 현재가나 워커의 일별 시세(실제 값)로 다시 채워진다.
 */
function dropUnbackedShortPrices() {
  for (const h of state.short.holdings) {
    if (!store.available.has(h.code)) delete state.live.prices[h.code];
  }
}

function replaceState(incoming = {}) {
  cloudLoading = true;                 // 이 과정에서 되쓰기가 일어나지 않도록
  const d = freshState();
  Object.assign(state, d, incoming, {
    rule: { ...d.rule, ...(incoming.rule || {}) },
    costs: { ...d.costs, ...(incoming.costs || {}) },
    live: { ...d.live, ...(incoming.live || {}) },
    kelly: { ...d.kelly, ...(incoming.kelly || {}) },
    short: {
      holdings: Array.isArray(incoming.short && incoming.short.holdings) ? incoming.short.holdings : [],
      rule: { ...d.short.rule, ...((incoming.short && incoming.short.rule) || {}) },
    },
    shortLog: Array.isArray(incoming.shortLog) ? incoming.shortLog : [],
    usStocks: cleanUsStocks(incoming.usStocks, d.usStocks),
    usFeePct: Number.isFinite(incoming.usFeePct) && incoming.usFeePct >= 0 ? incoming.usFeePct : d.usFeePct,
  });
  dropUnbackedShortPrices();
  /*
   * cashTouched 가 생기기 전에 저장된 설정에는 이 값이 없다. 그런 설정의
   * 보유 현금은 사람이 넣어 둔 실제 잔고이므로 '이미 손댄 것'으로 본다 —
   * false 로 두면 ① 초기 자본을 건드리는 순간 남의 잔고를 덮어쓴다.
   */
  if (incoming.cashTouched === undefined) {
    state.cashTouched = Number.isFinite(incoming.live && incoming.live.cash);
  }
  applyStateToInputs();
  applyCashInterest();        // 불러온 설정 기준으로 그동안의 이자를 얹는다
  renderPort();
  renderSignal();
  renderShort();
  renderShortLog();
  if (usShown()) loadUs(); else renderUs();      // 계정의 미국 종목 목록으로
  updatePeriodBounds();

  signalRowsKey = '';        // 계정이 바뀌면 표를 새로 만든다
  shortRowsKey = '';
  cloudLoading = false;
  stateDirty = false;

  /*
   * 종목이 방금 들어왔으므로 곧바로 한 번 받아온다. 타이머는 화면이 뜰 때부터
   * 돌고 있지만, 그때는 아직 로그인 전이라 담긴 종목이 없어 그냥 지나갔다.
   * 이걸 빼먹으면 로그인한 뒤 한 차례를(장 밖이라면 다음 개장까지) 기다려야
   * 첫 시세가 들어온다. 그래서 여기서는 장 시간을 따지지 않는다.
   */
  autoTick(true);
}

function describeState(st) {
  const parts = [];
  const n = (st.holdings || []).length;
  if (n) {
    const names = (st.holdings || []).slice(0, 3).map((h) => store.meta(h.code).name).join(', ');
    parts.push(`보유 ${n}종목 (${names}${n > 3 ? ' 외' : ''})`);
  }
  // 초단기도 말해야 한다. 안 적으면 '종목 없음' 으로 보여 멀쩡한 자료를 버리게 된다.
  const sn = ((st.short || {}).holdings || []).length;
  if (sn) parts.push(`한국 주식 ${sn}종목`);
  const ln = (st.shortLog || []).length;
  if (ln) parts.push(`매매기록 ${ln}줄`);
  const un = (st.usStocks || []).filter((x) => x.shares > 0).length;
  if (un) parts.push(`미국 주식 보유 ${un}종목`);
  return parts.join(' · ') || '내용 없음';
}

/** 두 저장본의 사람이 적은 내용이 같은가 (시세 같은 저절로 바뀌는 값은 보지 않는다) */
function sameContent(a, b) {
  const pick = (x) => JSON.stringify([x.holdings || [], (x.short || {}).holdings || [], x.shortLog || [],
    cleanUsStocks(x.usStocks, freshState().usStocks), x.cashWeight]);
  return pick(a) === pick(b);
}

/**
 * 로그인 직후: 계정 자료와 화면을 맞춘다. 이것이 끝나야 저장이 열린다(cloudReady).
 * @returns {Promise<boolean>} 맞췄으면 true, 불러오기·저장이 실패했으면 false
 */
async function reconcileOnSignIn(uid) {
  setSync('불러오는 중…');
  let remote = null;
  try {
    remote = await cloud.load();
  } catch (e) {
    setSync('불러오지 못했습니다 — 다시 시도합니다 (그동안 저장하지 않습니다)', true);
    console.warn('[sync] 불러오기 실패', e);
    return false;
  }
  if (!cloud.user || cloud.user.uid !== uid) return false;     // 그사이 로그아웃했다
  const push = async (done) => {
    try { await cloud.save(syncPayload()); setSync(done); return true; }
    catch (e) { setSync('저장하지 못했습니다 — 다시 시도합니다', true); console.warn('[sync] 저장 실패', e); return false; }
  };

  /*
   * '내용이 있는가' 를 ① 보유 종목만으로 따지면 안 된다. 초단기만 쓰는 사람의
   * 자료가 그 조건에서 통째로 버려졌다 — 사라졌다는 신고의 정체가 이것이었다.
   */
  if (!remoteHasAny(remote)) {
    // 계정이 비어 있다. 화면에 적은 것이 없으면 예전 판이 이 기기에 남긴 것을 옮긴다.
    const old = worthSaving() ? null : loadLocal(uid) || loadGuest();
    if (old) replaceState(old);
    return push(old ? '이 기기에 있던 자료를 계정으로 옮겼습니다' : worthSaving() ? '화면의 내용을 계정에 저장했습니다' : '동기화 준비됨');
  }

  if (!worthSaving() || sameContent(remote.state, syncPayload())) {
    replaceState(remote.state);
    setSync('클라우드에서 불러왔습니다');
    return true;
  }

  // 로그인하기 전에 화면에 적은 것과 계정 자료가 다르다. 재무 데이터라 조용히 한쪽을 날리면 안 된다.
  const useCloud = confirm(
    '로그인하기 전에 적은 내용과 계정에 저장된 내용이 다릅니다.\n\n' +
    `계정: ${describeState(remote.state)}\n` +
    `지금 화면: ${describeState(state)}\n\n` +
    '[확인] 계정에 저장된 것을 불러오기\n' +
    '[취소] 지금 화면의 것으로 계정을 덮어쓰기'
  );
  if (useCloud) {
    replaceState(remote.state);
    setSync('클라우드에서 불러왔습니다');
    return true;
  }
  return push('지금 화면의 내용으로 계정을 덮어썼습니다');
}

/**
 * 예전 판이 이 기기에 남긴 것을 정리한다. 계정과 맞춘 뒤에만 부른다.
 * 계정 사본(uid)은 계정이 원본이므로 그냥 지운다. 로그인 전에 쓰던 것은 계정에 없는
 * 내용일 수 있어, 다르면 한 번 묻고 지운다.
 */
async function retireDeviceCopy(uid) {
  const guest = loadGuest();
  if (guest && !sameContent(guest, syncPayload()) && confirm(
    '예전에 이 기기에만 저장된 자료가 남아 있습니다. 이제 이 기기에는 저장하지 않으므로 정리합니다.\n\n' +
    `이 기기: ${describeState(guest)}\n` +
    `계정: ${describeState(state)}\n\n` +
    '[확인] 이 기기 자료로 계정을 바꾼 뒤 지웁니다\n' +
    '[취소] 계정 자료를 그대로 쓰고, 이 기기 자료는 지웁니다'
  )) {
    replaceState(guest);
    try { await cloud.save(syncPayload()); setSync('이 기기에 있던 자료를 계정으로 옮겼습니다'); }
    catch (e) { cloudDirty = true; setSync('저장하지 못했습니다 — 다시 시도합니다', true); scheduleCloudSave(5000); return; }   // 올라가기 전에는 지우지 않는다
  }
  dropOld(LS_GUEST, lsKey(uid));
}

/** 클라우드 문서에 쓸 만한 내용이 들어 있는가 */
function remoteHasAny(remote) {
  return !!(remote && remote.state && worthSaving(remote.state));
}

/** 로그아웃 상태에서 "저장되지 않는다"는 사실을 숨기지 않는다 */
function renderGuestBar(user) {
  const bar = $('guestBar');
  if (!bar) return;
  bar.hidden = !!user;
  if (user) return;

  const msg = bar.querySelector('.g-msg');
  /*
   * 오류 문구로 덮어쓰기 전에 원래 문구를 챙겨 둔다. 예전에는 덮어쓰기만 하고
   * 되돌리는 쪽이 없어서, 한 번 오류가 나면 그 뒤로는 평상시 안내가 영영
   * 돌아오지 않았다.
   */
  if (msg.dataset.plain === undefined) msg.dataset.plain = msg.innerHTML;

  if (cloud.error) {
    bar.classList.add('err');
    // 한 줄로 둔다. 원인 문자열은 길이가 제각각이라 붙이면 줄이 넘치므로 tooltip 으로.
    msg.innerHTML = '<b>로그인 기능을 불러오지 못했습니다.</b> 지금 입력하는 내용은 <b>저장되지 않습니다.</b>';
    msg.title = '원인: ' + cloud.error;
  } else {
    bar.classList.remove('err');
    msg.innerHTML = msg.dataset.plain;
    msg.removeAttribute('title');
  }
  // 예전 판이 이 기기에 남긴 것이 있으면 알리고, 지울 단추를 내준다
  const old = !!loadGuest();
  if (old) msg.innerHTML += ' 이 기기에 <b>예전 저장분</b>이 남아 있습니다 — 로그인하면 계정으로 옮길 수 있습니다.';
  $('guestWipe').hidden = !old;
}

/** 로그인 직후. 계정 자료를 불러와 맞추고, 실패하면 될 때까지 다시 한다. */
async function onSignedIn(user) {
  clearTimeout(signInRetry);
  cloudReady = false;
  const ok = await reconcileOnSignIn(user.uid);
  if (!cloud.user || cloud.user.uid !== user.uid) return;
  if (!ok) {
    signInRetry = setTimeout(() => { if (cloud.user && cloud.user.uid === user.uid && !cloudReady) onSignedIn(cloud.user); }, 10 * 1000);
    return;
  }
  cloudReady = true;
  cloudFailed = false;
  await retireDeviceCopy(user.uid);
}

/** 로그아웃(또는 처음부터 비로그인). 화면을 처음 상태로 되돌린다. */
function onSignedOut() {
  clearTimeout(cloudTimer);
  clearTimeout(signInRetry);
  cloudReady = false; cloudDirty = false; cloudFailed = false;
  replaceState();
  setSync('동기화 대기');
}

function renderAuth(user) {
  renderGuestBar(user);
  renderUsHold();             // 미국 주식 보유 현황은 로그인했을 때만 보인다
  const inBtn = $('signInBtn');
  const box = $('authUser');
  if (!inBtn || !box) return;

  if (user) {
    inBtn.hidden = true;
    box.hidden = false;
    $('authName').textContent = user.displayName || user.email || '로그인됨';
    const photo = $('authPhoto');
    if (user.photoURL) { photo.src = user.photoURL; photo.hidden = false; }
    else photo.hidden = true;
  } else {
    box.hidden = true;
    inBtn.hidden = false;
    /*
     * 로그인 단추는 이제 헤더의 이것 하나뿐이다(안내 바에 있던 같은 단추는
     * 없앴다). 그래서 한 번 잠그면 반드시 풀어 주는 쪽도 있어야 한다 —
     * 없애기 전에는 안내 바 쪽이 그 일을 하고 있었다.
     */
    inBtn.disabled = !!cloud.error;
    if (cloud.error) inBtn.title = cloud.error;
    else inBtn.removeAttribute('title');
  }
}

async function setupAuth() {
  setupLeaveGuard();
  $('signInBtn').addEventListener('click', async () => {
    const b = $('signInBtn');
    b.disabled = true;
    try {
      await cloud.signIn();
    } catch (e) {
      alert('로그인하지 못했습니다.\n\n' + (e.message || e));
    } finally {
      b.disabled = false;
    }
  });


  const wipe = $('guestWipe');
  if (wipe) {
    wipe.addEventListener('click', () => {
      /*
       * 예전 판이 이 기기에 남긴 것을 로그인하지 않고도 지울 수 있어야 한다(공용 PC).
       * 남은 것이 없으면 단추가 보이지 않는다.
       */
      if (!confirm('이 브라우저에 저장된 내용을 지웁니다.\n\n'
        + `지금 저장된 것: ${describeState(loadGuest() || {})}\n\n`
        + '클라우드(로그인 계정)에 있는 것은 지워지지 않습니다.')) return;
      dropOld(LS_GUEST);
      renderGuestBar(cloud.user);
    });
  }

  $('signOutBtn').addEventListener('click', async () => {
    // 이 기기에 남지 않으므로, 방금 고친 것까지 올린 뒤에 나간다
    const saved = await Promise.race([flushCloud(), new Promise((r) => { setTimeout(() => r(false), 5000); })]);
    if (!saved && !confirm('마지막 변경을 계정에 저장하지 못했습니다. 그래도 로그아웃할까요?\n\n로그아웃하면 그 변경은 사라집니다.')) return;
    if (cloud.user) dropOld(lsKey(cloud.user.uid));
    try { await cloud.signOut(); } catch { /* noop */ }
  });

  await cloud.watch(async (user) => {
    renderAuth(user);
    if (user) await onSignedIn(user);
    else onSignedOut();
  });
}

/* ────────────────────────────── 탭 ────────────────────────────── */

/*
 * 탭은 두 줄이다. 윗줄은 한국 주식·매매기록·거래량 정보·환율·금시세와
 * 오른쪽 끝의 '새넌의 도깨비', 아랫줄은 새넌의 도깨비 안의 ①~④·이론 설명이다.
 * 새넌의 도깨비를 누르면 마지막으로 보던 ①~④ 탭(처음에는 ①)을 연다.
 */
const DEMON_TABS = ['port', 'kelly', 'signal', 'back', 'about'];
const ALL_TABS = ['short', 'us', 'shortlog', 'vol', 'fx', ...DEMON_TABS];
let demonLast = 'port';

/**
 * 탭 하나를 연다. byUser 는 사람이 누른 것인가 — 알림 권한은 사용자 제스처 안에서만
 * 물어볼 수 있어서, 처음 열 때(코드가 연 것)에는 묻지 않는다.
 */
function showTab(tab, byUser = false) {
  if (tab === 'demon') tab = demonLast;
  if (!ALL_TABS.includes(tab)) return;
  const inDemon = DEMON_TABS.includes(tab);
  if (inDemon) demonLast = tab;

  document.querySelectorAll('nav.tabs button').forEach((x) => {
    x.classList.toggle('on', x.dataset.tab === tab || (inDemon && x.dataset.tab === 'demon'));
  });
  $('demonTabs').hidden = !inDemon;
  ALL_TABS.forEach((t) => $('tab-' + t).classList.toggle('hide', t !== tab));

  if (tab === 'signal') { if (byUser) ensureNotifyPermission(); renderSignal(); }
  // 폭은 보이게 된 뒤라야 제대로 잰다. 여기서 받아서 그린다.
  if (tab === 'port') renderTrendCard();
  if (tab === 'back' && lastResult) drawCharts();
  if (tab === 'kelly') $('kellyNote').textContent =
    state.holdings.length ? '' : '① 포트폴리오 탭에서 종목을 먼저 추가하세요.';
  if (tab === 'short') { if (byUser) ensureNotifyPermission(); renderShort(); renderTrendCard('strend'); }
  if (tab === 'shortlog') renderShortLog();
  if (tab === 'vol') renderVolume();
  if (tab === 'fx') { loadFxGold(); loadGoldHistory(); }
  if (tab === 'us') { renderUs(); loadUs(); }
}

function setupTabs() {
  document.querySelectorAll('nav.tabs button').forEach((b) => {
    b.addEventListener('click', () => showTab(b.dataset.tab, true));
  });
}

/* ────────────────────────── 포트폴리오 탭 ────────────────────────── */

function renderStockList() {
  const dl = $('stockList');
  dl.innerHTML = '';
  for (const s of store.universe) {
    const o = document.createElement('option');
    o.value = `${s.name} (${s.code})`;
    o.label = `${s.market || ''} ${s.sector || ''}`.trim();
    dl.appendChild(o);
  }
  /*
   * 한국 주식의 목록에는 ETF 도 넣는다. ① 포트폴리오는 백테스트에 오래된 일별 시세가
   * 있어야 해서 그대로 주식만 둔다 — ETF 는 그 시세를 쌓아 두지 않는다.
   */
  const sl = $('shortList');
  if (sl) {
    sl.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (const s of [...store.universe, ...store.etfs]) {
      const o = document.createElement('option');
      o.value = `${s.name} (${s.code})`;
      o.label = s.market === 'ETF' ? `ETF ${s.sector || ''}`.trim() : `${s.market || ''} ${s.sector || ''}`.trim();
      frag.appendChild(o);
    }
    sl.appendChild(frag);
  }
}

/**
 * KRX 단축코드 — 6자리, 숫자로 시작, 숫자·영문 대문자. 새로 상장한 ETF 는 0167A0 처럼
 * 영문이 섞인다(2026-12 기준 ETF 1,194개 중 340개). 워커의 CODE_RE 와 같은 규칙이다.
 */
const SHORT_CODE_RE = /^\d[0-9A-Z]{5}$/;

/**
 * 입력칸의 글자 → 종목코드.
 * etf: 한국 주식에서 부를 때. 영문 섞인 코드와 ETF 이름도 찾는다.
 */
function resolveInput(text, { etf = false } = {}) {
  const t = (text || '').trim();
  if (!t) return null;
  if (etf) {
    const up = t.toUpperCase();
    const picked = up.match(/\((\d[0-9A-Z]{5})\)\s*$/);   // 목록에서 고른 '이름 (코드)'
    if (picked) return picked[1];
    if (SHORT_CODE_RE.test(up)) return up;                 // 코드만 쳤을 때
  }
  const m = t.match(/(\d{6})/);
  if (m) return m[1];
  const pool = etf ? [...store.universe, ...store.etfs] : store.universe;
  const low = t.toLowerCase();
  const hit = pool.find((s) => s.name === t)
    || pool.find((s) => s.name.toLowerCase().startsWith(low))
    || pool.find((s) => s.name.toLowerCase().includes(low));
  return hit ? hit.code : null;
}

function addStock(code) {
  if (!code || !/^\d{6}$/.test(code)) {
    alert('종목명을 목록에서 고르거나 6자리 종목코드를 입력하세요.');
    return;
  }
  if (state.holdings.find((h) => h.code === code)) return;
  /*
   * 새 종목의 목표비중은 0% 다. 예전에는 담자마자 전 종목을 균등 분배했는데,
   * 손으로 맞춰 둔(또는 ② 켈리로 적용한) 비중이 종목 하나 담는 순간 통째로
   * 사라졌다. 비중을 정하는 것은 별개의 일이므로 섞지 않는다 — 균등 분배가
   * 필요하면 '동일비중' 단추가 그대로 있다.
   *
   * 0% 로 넣으면 합계도 그대로라(더해지는 값이 0) 100% 를 흩뜨리지 않는다.
   */
  state.holdings.push({ code, weight: 0 });
  renderPort();
  saveState();
  updatePeriodBounds();
  // 담자마자 현재가가 '-' 로 비어 있지 않도록 한 번 받아온다(초단기 탭과 같다).
  fillLivePrices().catch(() => { /* 실패하면 renderTrendCard 가 저장된 종가로 채운다 */ });
}

/** 주식 몫을 종목 수로 균등 분배한다. '동일비중' 단추가 부른다. */
function equalizeIfNeeded() {
  const stockShare = Math.max(0, 100 - Number(state.cashWeight || 0));
  const n = state.holdings.length;
  if (!n) return;
  const w = Math.round((stockShare / n) * 10) / 10;
  state.holdings.forEach((h) => { h.weight = w; });
}

function renderPort() {
  const tb = $('portTable').querySelector('tbody');
  tb.innerHTML = '';
  $('portEmpty').classList.toggle('hide', state.holdings.length > 0);
  $('portTable').classList.toggle('hide', state.holdings.length === 0);

  refreshWeightWarn();

  state.holdings.forEach((h, i) => {
    const m = store.meta(h.code);
    const isDemo = store.isDemo(h.code);
    const tr = document.createElement('tr');
    tr.dataset.c = h.code;
    tr.innerHTML = `
      <td class="l"><b>${m.name}</b>${m.sector ? ` <span class="dim" style="font-size:11.5px">${m.sector}</span>` : ''}</td>
      <td class="l num">${h.code}</td>
      <td class="l dim">${m.market || '-'}</td>
      <td class="num v-px">-</td>
      <td class="num dim v-day">-</td>
      <td><input type="number" class="w-in" data-i="${i}" value="${h.weight}" min="0" max="100" step="0.5" style="width:88px"></td>
      <td>${isDemo ? '<span class="pill demo">데모</span>' : '<span class="pill hold">실데이터</span>'}</td>
      <td><button class="btn sm danger del" data-i="${i}">삭제</button></td>`;
    tb.appendChild(tr);
  });

  tb.querySelectorAll('.w-in').forEach((inp) => {
    /*
     * ① 목표비중이 곧 ③ 리밸런싱의 '목표' 열이자 이탈 판정의 기준이다.
     * 예전에는 여기서 합계만 고쳐, ③ 탭을 다시 열 때까지 옛 목표가 남아 있었다.
     */
    inp.addEventListener('input', () => {
      state.holdings[+inp.dataset.i].weight = Number(inp.value) || 0;
      updateSum();
      refreshSignalCells({ notify: false });
      saveState();
    });
  });
  tb.querySelectorAll('.del').forEach((b) => {
    b.addEventListener('click', () => {
      const code = state.holdings[+b.dataset.i].code;
      state.holdings.splice(+b.dataset.i, 1);
      delete state.live.shares[code];
      delete state.live.prices[code];
      renderPort();
      saveState();
      updatePeriodBounds();
    });
  });

  updateSum();
  refreshPortPrices();
  // 종목이 바뀌면 차트의 종목 목록도 따라가야 한다 (받아 둔 시세를 다시 쓴다)
  renderTrendCard();
}

/**
 * ① 표의 현재가·전일 대비만 제자리에서 갱신한다.
 *
 * 표를 통째로 다시 그리면 목표비중 칸의 포커스가 날아가므로, 시세가 들어올
 * 때마다 부르는 경로는 이 함수로 한정한다. 값의 출처와 규칙은 ③ 과 같다
 * (state.live.prices / prevClose · fillDayCell).
 */
function refreshPortPrices() {
  const tb = $('portTable') && $('portTable').querySelector('tbody');
  if (!tb) return;
  for (const tr of tb.querySelectorAll('tr[data-c]')) {
    const px = state.live.prices[tr.dataset.c] || 0;
    const el = tr.querySelector('.v-px');
    if (el) el.textContent = px > 0 ? groupNum(px) : '-';
    fillDayCell(tr.querySelector('.v-day'), tr.dataset.c);
  }
}

/*
 * 음수 목표비중 경고.
 *
 * 지금은 새로 들어올 길이 없다 — 입력칸은 min="0" 이고 켈리는 늘 롱온리다.
 * 하지만 '공매도 없이 계산' 체크를 풀 수 있던 시절에 저장해 둔 설정에는 남아
 * 있을 수 있고, 그런 종목은 computeOrders 의 `wTgt > 0` 가드 때문에 이탈률
 * 0% 로 보고돼 주문 지시서에도 알림에도 나오지 않는다. 조용히 빠지는 것이 제일
 * 나쁘므로 눈에 띄게 말한다.
 *
 * 현금은 state 가 아니라 입력칸에서 읽는다 — '-' 처럼 아직 숫자가 아닌 중간
 * 입력은 Number() 가 0 으로 깎아 state 에 담기므로, 원문을 봐야 음수를 잡는다.
 */
function refreshWeightWarn() {
  const el = $('weightWarn');
  if (!el) return;
  const negW = state.holdings.filter((h) => (h.weight || 0) < 0);
  const cashEl = $('cashWeight');
  const cash = cashEl ? Number(cashEl.value) : Number(state.cashWeight);
  const negCash = Number.isFinite(cash) && cash < 0;

  el.classList.toggle('hide', !negW.length && !negCash);
  if (!negW.length && !negCash) return;

  const parts = negW.map((h) => `${store.meta(h.code).name} ${h.weight}%`);
  if (negCash) parts.push(`현금 ${cash}%`);
  $('weightWarnDetail').textContent = parts.join(' · ') + '.';
}

/** 목표비중 합계(주식 + 현금, %). 0 이면 정규화할 수 없다. */
function weightSum() {
  return state.holdings.reduce((a, h) => a + (h.weight || 0), 0) + Number(state.cashWeight || 0);
}

function updateSum() {
  const sum = weightSum();
  const e = $('weightSum');
  e.textContent = sum.toFixed(1) + '%';
  e.className = 'num ' + (Math.abs(sum - 100) < 0.05 ? '' : 'pos');
  e.title = Math.abs(sum - 100) < 0.05 ? '' : '합계가 100%가 아니면 실행 시 자동으로 정규화됩니다.';
  // 두 비중 입력칸 모두 여기를 거치므로, 경고 갱신도 같이 태운다.
  refreshWeightWarn();
}

async function updatePeriodBounds() {
  const codes = state.holdings.map((h) => h.code);
  const note = $('periodNote');
  if (!codes.length) { note.textContent = ''; return; }
  try {
    const map = await store.seriesMap(codes);
    const a = alignSeries(map, codes);
    const lo = a.dates[0];
    const hi = a.dates[a.dates.length - 1];
    $('startDate').min = lo; $('startDate').max = hi;
    $('endDate').min = lo; $('endDate').max = hi;
    $('kellyStart').min = lo; $('kellyStart').max = hi;
    $('kellyEnd').min = lo; $('kellyEnd').max = hi;
    if (!state.kelly.startDate) $('kellyStart').value = lo;
    if (!state.kelly.endDate) $('kellyEnd').value = hi;
    if (!state.startDate || state.startDate < lo || state.startDate > hi) { state.startDate = lo; $('startDate').value = lo; }
    if (!state.endDate || state.endDate > hi || state.endDate < lo) { state.endDate = hi; $('endDate').value = hi; }
    note.textContent = `사용 가능 기간: ${lo} ~ ${hi} (공통 거래일 ${a.dates.length.toLocaleString()}일)`;
  } catch (e) {
    note.textContent = '⚠️ ' + e.message;
  }
}

/* ────────────────────────── 백테스트 실행 ────────────────────────── */

function collectConfig() {
  state.cashWeight = Number($('cashWeight').value) || 0;
  state.capital = parseNum($('capital').value) || 10000000;
  // 아직 손대지 않은 보유 현금은 초기 자본을 그대로 따라간다
  if (!state.cashTouched && state.live.cash !== state.capital) {
    state.live.cash = state.capital;
    syncCashInput();
    refreshSignalCells({ notify: false });
  }
  state.rule = {
    mode: $('ruleMode').value,
    period: $('rulePeriod').value,
    absBand: Number($('absBand').value) || 0,
    relBand: Number($('relBand').value) || 0,
    minHoldDays: Number($('minHold').value) || 0,
  };
  state.costs = {
    buyBps: Number($('buyBps').value) || 0,
    sellBps: Number($('sellBps').value) || 0,
    taxBps: Number($('taxBps').value) || 0,
    slippageBps: Number($('slipBps').value) || 0,
  };
  state.cashYieldPct = Number($('cashYield').value) || 0;
  state.backPeriod = $('backPeriod').value;
  state.startDate = $('startDate').value;
  state.endDate = $('endDate').value;
  saveState();
}

async function onRunBacktest() {
  collectConfig();
  const codes = state.holdings.map((h) => h.code);
  if (!codes.length) { alert('종목을 1개 이상 추가하세요.'); return; }

  const btn = $('runBacktest');
  btn.disabled = true;
  btn.textContent = '계산 중…';

  try {
    const map = await store.seriesMap(codes);
    const full = alignSeries(map, codes);
    const { dates, prices } = alignSeries(map, codes,
      rangeFor(state.backPeriod, full.dates[full.dates.length - 1], state.startDate, state.endDate));

    const rawPct = {};
    state.holdings.forEach((h) => { rawPct[h.code] = h.weight || 0; });
    const { targets, cashTarget } = normalizeWeights(rawPct, state.cashWeight);

    const opts = {
      dates, prices, targets, cashTarget,
      initialCapital: state.capital,
      integerShares: true,   // 국내 주식은 1주 단위. 앱에서는 고를 수 없다
      rule: state.rule,
      costs: state.costs,
      cashYieldPct: state.cashYieldPct,
    };

    const cmp = runComparison(opts);
    const sweep = state.rule.mode === 'none' ? [] : sweepBands(opts, sweepType());

    lastResult = { cmp, sweep, codes, dates, targets, cashTarget, opts };
    renderBacktest();

    document.querySelector('nav.tabs button[data-tab="back"]').click();
  } catch (e) {
    alert('백테스트 실패: ' + e.message);
    console.error(e);
  } finally {
    btn.disabled = false;
    btn.textContent = '▶ 백테스트 실행';
  }
}

function renderBacktest() {
  const { cmp, sweep, codes } = lastResult;
  $('backEmpty').classList.add('hide');
  $('backResult').classList.remove('hide');

  const anyDemo = codes.some((c) => store.isDemo(c));
  $('demoWarn').classList.toggle('hide', !anyDemo);

  /*
   * 며칠짜리 구간도 돌려볼 수 있게 엔진의 최소 거래일을 2일로 낮췄다.
   * 그러면 CAGR = (총수익)^(1/기간) 이 폭주한다 — 5거래일에 +2% 면 연 330% 가
   * 되어 버린다. 계산을 막는 대신, 짧으면 그 지표를 믿지 말라고 화면이 말한다.
   * 기준은 3개월 이하. 3개월이 딱 0.25년(약 63거래일)이라 '미만'으로 두면
   * 프리셋 '최근 3개월'이 거래일 하루 차이로 경고를 보였다 안 보였다 한다.
   * 분기를 연율화하는 것도 충분히 위태로우므로 포함시키고, 거래일 흔들림을
   * 흡수하도록 경계에 여유를 조금 뒀다. 반년(0.5년)은 걸리지 않는다.
   */
  const short = lastResult.cmp.demon.metrics.years <= 0.26;
  $('shortWarn').classList.toggle('hide', !short);
  if (short) {
    const n = lastResult.dates.length;
    $('shortWarnDetail').textContent =
      `이 구간은 거래일 ${n.toLocaleString()}일(약 ${(lastResult.cmp.demon.metrics.years * 12).toFixed(1)}개월)입니다.`;
  }

  const d = cmp.demon.metrics;
  const h = cmp.hold.metrics;

  $('summaryNote').innerHTML =
    `<b>${PERIOD_LABEL[state.backPeriod] || '전체 기간'}</b> · ` +
    `${lastResult.dates[0]} ~ ${lastResult.dates[lastResult.dates.length - 1]} · ` +
    `${d.years.toFixed(1)}년 · 초기자본 ${won(d.start)}원 · ` +
    `<b>도깨비 = 목표비중 리밸런싱</b>, <b>단순 보유 = 최초 매수 후 방치</b>`;

  const bonus = d.cagr - h.cagr;

  // 결과 해석 — 도깨비는 수익률보다 '위험 대비 효율'에서 이기는 경우가 많다
  const riskBetter = d.mdd > h.mdd && d.volAnn < h.volAnn;
  let verdict;
  if (bonus >= 0 && riskBetter) {
    verdict = `<b style="color:var(--good)">리밸런싱이 수익과 위험 모두에서 우위</b>입니다. 변동성 수확이 비용을 넘어섰습니다.`;
  } else if (bonus >= 0) {
    verdict = `<b style="color:var(--good)">리밸런싱이 수익에서 우위</b>입니다(CAGR ${signPct(bonus)}).`;
  } else if (riskBetter) {
    verdict = `수익률은 단순 보유가 앞서지만(CAGR ${signPct(bonus)}), <b>도깨비는 낙폭 ${pct(Math.abs(d.mdd - h.mdd), 1)}·변동성 ${pct(h.volAnn - d.volAnn, 1)}를 줄였고 샤프는 ${d.sharpe.toFixed(2)} vs ${h.sharpe.toFixed(2)}</b>입니다. 강한 상승장에서는 현금 비중이 수익을 눌러 흔히 나타나는 결과입니다.`;
  } else {
    verdict = `이 구간에서는 <b style="color:var(--up)">단순 보유가 더 낫습니다</b>. 밴드를 넓히거나 현금 비중·거래비용을 다시 보세요.`;
  }
  $('verdict').innerHTML = verdict;

  const cards = [
    { k: '도깨비 최종자산', v: wonShort(d.end), t: won(d.end) + '원', d: `총 ${signPct(d.totalReturn)}`, hl: true },
    { k: '단순 보유 최종자산', v: wonShort(h.end), t: won(h.end) + '원', d: `총 ${signPct(h.totalReturn)}` },
    { k: '리밸런싱 보너스 (CAGR)', v: signPct(bonus), d: bonus >= 0 ? '도깨비 우위' : '단순 보유 우위', hl: true },
    { k: '도깨비 CAGR', v: pct(d.cagr), d: `보유 ${pct(h.cagr)}` },
    { k: '도깨비 MDD', v: pct(d.mdd), d: `보유 ${pct(h.mdd)}` },
    { k: '연변동성', v: pct(d.volAnn), d: `보유 ${pct(h.volAnn)}` },
    { k: '샤프(무위험 3%)', v: d.sharpe.toFixed(2), d: `보유 ${h.sharpe.toFixed(2)}` },
    { k: '리밸런싱 횟수', v: d.rebalances.toLocaleString() + '회', d: `연 ${(d.rebalances / d.years).toFixed(1)}회` },
    { k: '누적 거래비용', v: wonShort(d.totalCost), t: won(d.totalCost) + '원', d: `초기자본의 ${pct(d.costDrag, 1)}` },
  ];
  $('metricCards').innerHTML = cards.map((c) =>
    `<div class="metric${c.hl ? ' hl' : ''}"><div class="k">${c.k}</div>` +
    `<div class="v"${c.t ? ` title="${c.t}"` : ''}>${c.v}</div><div class="d">${c.d}</div></div>`
  ).join('');

  // 밴드 민감도 표
  const sb = $('sweepTable').querySelector('tbody');
  sb.innerHTML = sweep.map((s) =>
    `<tr><td class="l">${bandTick(s)}</td><td class="num">${pct(s.cagr)}</td><td class="num">${pct(s.mdd)}</td>` +
    `<td class="num">${s.rebalances}</td><td class="num">${won(s.cost)}</td></tr>`
  ).join('') || '<tr><td colspan="5" class="dim l">리밸런싱 없음 모드에서는 계산하지 않습니다.</td></tr>';

  /*
   * 이벤트 표 (최근 40건)
   *
   * events[].valueBefore 는 그날 '매매 직전' 총평가금액이다.
   * valueBefore − cost = equity[그날] 이 정확히 성립한다(엔진 테스트 [5-3]).
   * 이 값은 기록만 되고 화면에 쓰이지 않고 있었다.
   *
   * '직전 대비'는 지난 리밸런싱 이후 자산이 얼마나 움직였는지다. 첫 이벤트는
   * 비교 대상이 없으므로 최초 매수 직후 자산(equity[0])을 기준으로 삼는다.
   * 누적 비용은 자르기 전에 전체를 훑어야 하므로 slice 앞에서 계산한다.
   *
   * '누적 수익률'은 시작부터 그날까지다. 기준은 위 요약의 총수익률과 같은
   * equity[0] 이라 두 숫자를 나란히 놓고 볼 수 있다. 분자로 valueBefore 를
   * 그대로 쓰는 이유는 옆 칸의 '자산'과 같은 값이어야 하기 때문이다 —
   * 자산을 최초 자산으로 나누면 이 숫자가 나와야 독자가 검산할 수 있다.
   * 그래서 마지막 행의 누적은 요약의 총수익률과 미세하게 다르다. 요약은
   * 마지막 '날'의 비용까지 뺀 값이고 여기는 그 매매 '직전'이기 때문이다.
   */
  const ev = cmp.demon.events;
  const totalCost = ev.reduce((a, e) => a + e.cost, 0);
  const endValue = cmp.demon.equity[cmp.demon.equity.length - 1];
  $('eventCount').textContent = ev.length
    ? `총 ${ev.length}회 중 최근 ${Math.min(ev.length, 40)}건 · 누적 비용 ${won(totalCost)}원`
      + (endValue > 0 ? ` (최종자산의 ${pct(totalCost / endValue, 2)})` : '')
    : '';

  const startValue = cmp.demon.equity[0];
  const prevValue = new Map();
  let prev = startValue;
  for (const e of ev) { prevValue.set(e, prev); prev = e.valueBefore - e.cost; }

  const eb = $('eventTable').querySelector('tbody');
  eb.innerHTML = ev.slice(-40).reverse().map((e) => {
    const orders = e.orders.map((o) => {
      const nm = store.meta(o.code).name;
      const q = o.qty.toLocaleString();
      return `<span class="pill ${o.side}">${nm} ${q}주 ${o.side === 'buy' ? '매수' : '매도'}</span>`;
    }).join(' ');

    const base = prevValue.get(e);
    const diff = base > 0 ? e.valueBefore - base : 0;
    const chg = base > 0 ? e.valueBefore / base - 1 : 0;
    const cls = chg >= 0 ? 'pos' : 'neg';
    const diffCell = base > 0
      ? `<td class="num ${cls}">${diff >= 0 ? '+' : '-'}${won(Math.abs(diff))}</td>`
      : '<td class="num dim">-</td>';
    const chgCell = base > 0
      ? `<td class="num ${cls}">${signPct(chg, 1)}</td>`
      : '<td class="num dim">-</td>';

    const cum = startValue > 0 ? e.valueBefore / startValue - 1 : 0;
    const cumCell = startValue > 0
      ? `<td class="num ${cum >= 0 ? 'pos' : 'neg'}">${signPct(cum, 1)}</td>`
      : '<td class="num dim">-</td>';

    const bp = e.valueBefore > 0 ? (e.cost / e.valueBefore) * 1e4 : 0;

    return `<tr><td class="l num">${e.date}</td><td class="l dim">${e.trigger}</td>` +
      `<td class="l" style="white-space:normal;line-height:2">${orders}</td>` +
      `<td class="num">${won(e.turnover)}</td>` +
      `<td class="num" title="매매 직전 총평가금액">${won(e.valueBefore)}</td>` +
      diffCell + chgCell + cumCell +
      `<td class="num">${won(e.cost)} <span class="dim" style="font-size:11px">(${bp.toFixed(1)}bp)</span></td></tr>`;
  }).join('') || '<tr><td colspan="9" class="dim l">리밸런싱이 한 번도 발생하지 않았습니다.</td></tr>';

  drawCharts();
}

function drawCharts() {
  if (!lastResult) return;
  const { cmp, sweep, codes } = lastResult;
  const dates = cmp.demon.dates;

  lineChart($('equityChart'), {
    dates,
    log: $('logScale').checked,
    format: wonShort,
    tipFormat: (v) => won(v) + '원',
    series: [
      { name: '도깨비(리밸런싱)', color: '#3b5bdb', values: cmp.demon.equity, width: 2.2 },
      { name: '단순 보유', color: '#98a2ad', values: cmp.hold.equity, width: 1.8, dash: '5 4' },
    ],
  });
  $('equityLegend').innerHTML =
    `<span><i style="background:#3b5bdb"></i>도깨비(리밸런싱)</span><span><i style="background:#98a2ad"></i>단순 보유</span>`;

  const wser = codes.map((c, i) => ({
    name: store.meta(c).name,
    color: PALETTE[i % PALETTE.length],
    values: cmp.demon.weights[c],
  }));
  stackedArea($('weightChart'), { dates, series: wser });
  $('weightLegend').innerHTML =
    wser.map((s) => `<span><i style="background:${s.color};height:9px;border-radius:2px"></i>${s.name}</span>`).join('') +
    `<span><i style="background:#eef1f4;height:9px;border-radius:2px"></i>현금(나머지)</span>`;

  if (sweep.length) {
    const best = Math.max(...sweep.map((s) => s.cagr));
    barChart($('sweepChart'), {
      labels: sweep.map(bandTick),
      values: sweep.map((s) => s.cagr),
      colors: sweep.map((s) => (s.cagr === best ? '#1f7a4d' : s.cagr >= 0 ? '#8fa4d8' : '#d8a29c')),
      format: (v) => pct(v, 2),
    });
  } else $('sweepChart').innerHTML = '';
}

/* ──────────────────────────── 리밸런싱 탭 ──────────────────────────── */

/*
 * 표를 매 입력마다 innerHTML 로 다시 그리면 타이핑 중인 입력칸이 파괴돼
 * 포커스를 잃는다. 실제로 현재가 칸에 "265500" 을 치면 "2" 만 남았다.
 * 그래서 행 골격은 종목 구성이 바뀔 때만 다시 만들고, 값과 계산 결과는
 * 제자리에서 갱신한다.
 */
let signalRowsKey = '';

function signalRowHtml(h) {
  const m = store.meta(h.code);
  return `<tr data-c="${h.code}">
      <td class="l"><b>${m.name}</b> <span class="dim num" style="font-size:11.5px">${h.code}</span></td>
      <td class="num dim v-want">-</td>
      <td><input type="text" class="sh-in num-in" data-c="${h.code}" inputmode="numeric" autocomplete="off" value="0" style="width:92px"></td>
      <td class="num v-px">-</td>
      <td class="num dim v-day">-</td>
      <td class="num v-val">-</td>
      <td class="num v-now">-</td>
      <td class="num dim v-tgt">-</td>
      <td class="num dim v-drift">-</td>
    </tr>`;
}

/**
 * 보유 현금 칸을 상태에 맞춰 다시 그린다. 마이너스면 눈에 띄게 표시한다.
 * 타이핑 중인 칸은 건드리지 않는다.
 */
function syncCashInput() {
  const note = $('cashMirrorNote');
  // 값이 왜 저절로 움직이는지 밝혀 둔다. 손대는 순간 이 안내도 사라진다.
  if (note) note.hidden = !!state.cashTouched;
  const el = $('holdCash');
  if (!el || el === document.activeElement) return;
  el.value = groupNum(Math.round(state.live.cash), true);
  el.classList.toggle('neg-val', state.live.cash < 0);
}

function bindSignalInputs(tb) {
  tb.querySelectorAll('.sh-in').forEach((i) => attachMoneyInput(i, (v) => {
    const code = i.dataset.c;
    const prev = state.live.shares[code] || 0;
    state.live.shares[code] = v;
    // 주수를 늘린 만큼 현금이 나가고, 줄인 만큼 들어온다. 총평가금액은 그대로다.
    // 한 글자씩 칠 때마다 증분으로 계산하므로 되돌리면 현금도 정확히 복구된다.
    if (state.autoCash) {
      state.live.cash = Math.round(state.live.cash - (v - prev) * (state.live.prices[code] || 0));
      // 주수를 넣은 순간 현금은 '실제 잔고'가 된다. 초기 자본을 따라가면 덮어쓴다.
      state.cashTouched = true;
      syncCashInput();
    }
    saveState();
    refreshSignalCells();
  }));
}

/** 상태 → 입력칸. 지금 타이핑 중인 칸은 건드리지 않는다 */
function syncSignalInputs(tb) {
  const focused = document.activeElement;
  tb.querySelectorAll('.sh-in').forEach((i) => {
    if (i !== focused) i.value = groupNum(state.live.shares[i.dataset.c] || 0);
  });
  tb.querySelectorAll('.v-px').forEach((td) => {
    const v = state.live.prices[td.closest('tr').dataset.c] || 0;
    td.textContent = v > 0 ? groupNum(v) : '-';
  });
}

/**
 * '전일 대비' 칸. ③ 과 초단기 표가 같은 규칙으로 쓴다 — 기준가(전일종가)에서
 * 매번 다시 계산하므로 현재가가 바뀌면 곧바로 따라 움직인다. 색은 한국 관행대로
 * 상승 빨강·하락 파랑(.pos / .neg)이고, 기준가가 없으면 숫자를 지어내지 않고
 * '-' 로 둔다.
 */
function fillDayCell(day, code) {
  if (!day) return;
  const basePx = state.live.prevClose[code] || 0;
  const nowPx = state.live.prices[code] || 0;
  if (basePx > 0 && nowPx > 0) {
    const r = nowPx / basePx - 1;
    day.textContent = `${r >= 0 ? '+' : ''}${(r * 100).toFixed(2)}%`;
    day.className = 'num v-day ' + (r > 0 ? 'pos' : r < 0 ? 'neg' : 'dim');
    day.title = `전일종가 ${won(basePx)}원 대비 ${r >= 0 ? '+' : ''}${won(nowPx - basePx)}원`;
  } else {
    day.textContent = '-';
    day.className = 'num dim v-day';
    day.title = '전일종가를 받아 두지 못해 계산할 수 없습니다';
  }
}

/**
 * 보유 표의 값들과 주문 지시서를 제자리에서 다시 그린다. 행 구조는 건드리지
 * 않으므로 입력칸의 포커스가 살아 있다.
 *
 * @param {Object} [o]
 * @param {boolean} [o.notify=true] 지시가 바뀌었을 때 브라우저 알림을 띄울지.
 *   설정을 만지다 다시 그리는 경우에는 끈다 — ① 탭에서 밴드를 조절하는 중에
 *   알림이 튀어나오면 놀라기만 한다.
 */
function refreshSignalCells(o = {}) {
  const tb = $('holdTable').querySelector('tbody');
  /*
   * 목표비중이 하나도 없으면(주식도 현금도 0) 정규화할 수가 없다 —
   * normalizeWeights 가 던진다. 새 종목이 0% 로 들어오게 된 뒤로 이 상태가
   * 흔해졌으므로(현금까지 0 으로 둔 경우), 예외를 그대로 터뜨리는 대신
   * 화면이 무엇을 해야 하는지 말한다.
   */
  if (!(weightSum() > 0)) {
    for (const tr of tb.querySelectorAll('tr[data-c]')) {
      fillDayCell(tr.querySelector('.v-day'), tr.dataset.c);
      for (const sel of ['.v-want', '.v-val', '.v-now', '.v-tgt', '.v-drift']) {
        const td = tr.querySelector(sel);
        if (!td) continue;
        td.textContent = '-';
        td.className = `num dim ${sel.slice(1)}`;
        td.title = '① 에서 목표비중을 정하면 계산됩니다';
      }
    }
    const st = $('signalStatus');
    st.className = 'status-big alert';
    st.innerHTML = '<span class="ico">✍️</span><div>'
      + '<div class="t">목표비중을 먼저 정하세요</div>'
      + '<div class="s">① 포트폴리오에서 종목과 현금의 목표비중이 모두 0% 입니다 — '
      + "무엇을 얼마나 들고 있어야 하는지가 없으면 이탈을 잴 수 없습니다. '동일비중' 단추나 ② 켈리 비중을 쓰면 한 번에 채워집니다.</div></div>";
    $('orderTable').querySelector('tbody').innerHTML =
      '<tr><td colspan="6" class="dim l">목표비중이 없어 계산하지 않았습니다.</td></tr>';
    $('orderSummary').innerHTML = '';
    return;
  }
  const res = currentOrders();
  for (const tr of tb.querySelectorAll('tr[data-c]')) {
    const row = res.rows.find((r) => r.code === tr.dataset.c);
    const drift = row ? row.driftRel : 0;

    fillDayCell(tr.querySelector('.v-day'), tr.dataset.c);

    /*
     * 목표 주수 — 목표비중을 그대로 주수로 옮기면 몇 주인가(밴드와 무관).
     * 보유 주수와의 차이를 같이 일러 두면 '몇 주 사고팔면 목표인가'가 바로
     * 읽힌다. 다만 그 차이가 곧 주문은 아니다 — 밴드 안이면 주문은 나가지
     * 않으므로, 그 사정은 제목에 적어 둔다.
     */
    const want = tr.querySelector('.v-want');
    if (row && row.price > 0) {
      const gap = row.idealShares - row.shares;
      want.textContent = row.idealShares.toLocaleString() + '주';
      want.className = 'num v-want' + (gap === 0 ? ' dim' : '');
      want.title = gap === 0
        ? '보유 주수와 같습니다'
        : `보유 ${row.shares.toLocaleString()}주 → ${gap > 0 ? '+' : ''}${gap.toLocaleString()}주`
          + (row.breached ? '' : ' (밴드 안이라 이번 지시서에는 넣지 않습니다)');
    } else {
      want.textContent = '-';
      want.className = 'num dim v-want';
      want.title = '현재가를 몰라 계산할 수 없습니다';
    }

    tr.querySelector('.v-val').textContent = won(row ? row.value : 0);
    tr.querySelector('.v-now').textContent = row ? pct(row.weightNow, 1) : '-';
    tr.querySelector('.v-tgt').textContent = row ? pct(row.weightTarget, 1) : '-';
    const d = tr.querySelector('.v-drift');
    d.textContent = row ? driftLabel(row) : '-';
    // 목표 0% 인데 보유 중이면 '조금 벗어났다'가 아니라 전량 정리 대상이다.
    d.className = 'num v-drift '
      + (row && row.mustExit ? 'neg' : row && row.breached ? (drift > 0 ? 'pos' : 'neg') : 'dim');
    d.title = row && row.mustExit
      ? '목표비중이 0% 입니다 — 전량 정리 대상'
      : `절대 편차 ${row ? (row.driftAbs >= 0 ? '+' : '') + row.driftAbs.toFixed(1) : '0'}%p`;
  }
  renderOrders(res, o);
}

/**
 * 저장된 종가로 현재가를 채워도 되는가. 현재가(state.live.prices)는 ③ 과 한국 주식이
 * 함께 쓴다. ①~④ 는 시세 파일이 없는 종목을 데모(가상) 시세로 연습하게 두지만, 같은
 * 종목이 한국 주식에도 담겨 있으면 그 가상 값이 한국 주식의 현재가·기준단가로 새어 든다.
 * 그래서 한국 주식에 있는 종목에는 데모 값을 채우지 않는다.
 */
function mayFillPrice(code, s) {
  if (!s || !Array.isArray(s.close) || !s.close.length) return false;
  return !s.demo || !state.short.holdings.some((h) => h.code === code);
}

/** @param {boolean} live 시세가 새로 들어와서 부르는 것인가 */
async function renderSignal(live = false) {
  const codes = state.holdings.map((h) => h.code);
  $('signalEmpty').classList.toggle('hide', codes.length > 0);
  $('signalBody').classList.toggle('hide', codes.length === 0);
  if (!codes.length) { signalRowsKey = ''; return; }

  collectConfig();

  // 현재가를 비워 두면 저장된 최신 종가로 채운다
  const map = await store.seriesMap(codes);
  for (const c of codes) {
    if (!state.live.prices[c] && mayFillPrice(c, map[c])) {
      const s = map[c];
      state.live.prices[c] = s.close[s.close.length - 1];
    }
    if (state.live.shares[c] === undefined) state.live.shares[c] = 0;
  }

  refreshTrends(map);

  const tb = $('holdTable').querySelector('tbody');
  const key = codes.join(',');
  if (key !== signalRowsKey) {
    signalRowsKey = key;
    tb.innerHTML = state.holdings.map(signalRowHtml).join('');
    bindSignalInputs(tb);
  }
  syncSignalInputs(tb);
  syncCashInput();
  refreshSignalCells();
  /*
   * 추세 차트는 ① 로 옮겼지만, 여기서 갱신한 현재가가 차트의 마지막 점이다.
   * ① 이 열려 있는 동안 시세가 들어오면 그림도 따라가야 한다.
   */
  if (live) drawTrendOnTick(); else drawTrendIfVisible();
}

/**
 * ① 의 추세 차트를 채운다.
 *
 * 차트가 ③ 에 있던 시절에는 renderSignal 이 시계열까지 같이 받아 왔다. ① 로
 * 옮긴 뒤로는 ③ 을 한 번도 열지 않아도 그려져야 하므로, 여기서 따로 받는다
 * (store.seriesMap 은 받아 둔 것을 다시 쓰므로 네이버를 거듭 부르지 않는다).
 */
const trendLoadingBy = {};
async function renderTrendCard(p = 'trend') {
  const card = trendEl(p, 'Card');
  const codes = TREND_VIEWS[p].codes();
  if (card) card.classList.toggle('hide', codes.length === 0);
  if (!codes.length || trendLoadingBy[p]) return;

  trendLoadingBy[p] = true;
  try {
    // 한국 주식의 추세는 실제 시세로만 그린다(없으면 '그릴 시세가 없습니다').
    const map = p === 'strend' ? await store.realSeriesMap(codes) : await store.seriesMap(codes);
    // 현재가를 아직 못 받았으면 저장된 최신 종가로 채운다 (renderSignal 과 같은 규칙)
    for (const c of codes) {
      if (!state.live.prices[c] && map[c] && mayFillPrice(c, map[c])) {
        state.live.prices[c] = map[c].close[map[c].close.length - 1];
      }
    }
    refreshTrends(map);
    if (p === 'trend') refreshPortPrices();   // 저장된 종가로 채운 값도 ① 표에 보여 준다
    syncTrendPick(p);
    drawTrendChart(p);
  } catch (e) {
    console.error('[추세] 시세를 받지 못했습니다', e);
  } finally {
    trendLoadingBy[p] = false;
  }
}

/*
 * 숨어 있는 동안에는 그리지 않는다. display:none 인 칸은 폭이 0 이라 720px 로
 * 넘어가 버리고, 그 폭이 viewBox 에 박혀 탭을 열면 그림만 늘어나 보인다.
 */
function drawTrendIfVisible(p = 'trend') {
  const tab = $(TREND_VIEWS[p].tab);
  if (!tab || tab.classList.contains('hide')) return;
  syncTrendPick(p);
  drawTrendChart(p);
}

/** 시세가 들어올 때의 차트는 1분에 한 번만. 7초마다 다시 그리면 짚어 보던 설명이 사라진다 */
const trendTickAt = {};
function drawTrendOnTick(p = 'trend') {
  if (Date.now() - (trendTickAt[p] || 0) < 55 * 1000) return;
  trendTickAt[p] = Date.now();
  drawTrendIfVisible(p);
}

/*
 * 종목별 추세 상태. 추세 차트 제목 옆의 배지가 이것이다 — 참고일 뿐 매매를
 * 막지는 않는다(주문 지시서에도 한 칸 있었으나 걷어냈다).
 * 계산은 이미 받아 둔 일별 종가로 하므로 네이버를 새로 부르지 않는다.
 * 시세가 갱신되면 그 값을 오늘 자리에 얹어 다시 센다(장중에 이평이 하루 늦지 않게).
 */
const trendMap = {};
const trendSeries = {};      // 차트에 쓸 원본 시계열 (code → {dates, close})

function refreshTrends(seriesMap) {
  const today = kstDate();
  for (const code of Object.keys(seriesMap)) {
    const s = seriesMap[code];
    if (!s || !Array.isArray(s.close)) continue;
    trendSeries[code] = s;
    const closes = withLivePrice(s.dates, s.close, state.live.prices[code], today);
    trendMap[code] = trendState(closes);
    // 데모(가상) 시세로 계산한 추세는 현실과 무관하다. 화면에서 가려 두려고 표시해 둔다.
    trendMap[code].demo = !!s.demo;
  }
}

/* 이평선 색 — 짧은 선일수록 진하게. 종가는 회색 가는 선으로 뒤에 깔린다. */
const MA_COLOR = { 5: '#e8590c', 20: '#c0392b', 60: '#3b5bdb', 120: '#1f7a4d' };

/*
 * 차트에 그리는 이평선. 지표가 쓰는 MA_PERIODS(5·20·60·120) 와 **일부러 다르다.**
 * 정배열 판정은 네 선을 다 봐야 하므로 계산은 그대로 두고, 그림에서는 120일선만
 * 뺐다 — 6개월 창에서도 거의 직선이라 자리만 차지한다. 5일선은 짧은 창(1주일·
 * 1개월)에서 종가의 방향을 읽는 데 쓰인다.
 */
const TREND_MA = [5, 20, 60];

/*
 * 이번 접속에서 실제로 시세를 받아 온 종목. state.live 는 통째로 저장됐다가
 * 다음에 열 때 되살아나므로, 저장된 거래량을 그대로 '오늘 장중 누적'이라고
 * 그리면 월요일 아침에 지난 금요일치 막대가 오늘 것인 양 서 있게 된다.
 * 가격은 '마지막으로 알던 값'으로 보여 주는 게 맞지만, 거래량 막대는
 * 날짜가 붙은 사실이라 지어내면 안 된다.
 */
const liveVolFresh = new Set();

/**
 * 차트에 얹을 거래량 — 저장된 일별 거래량에 오늘 누적치를 붙인다.
 * 종가에 현재가를 얹는 withLivePrice 와 같은 이치이고, 길이도 반드시 맞춘다.
 *
 * @returns {{values:number[], partialLast:boolean}|null} 거래량이 없으면 null
 */
function trendVolume(code, s, len) {
  if (!Array.isArray(s.volume) || s.volume.length !== s.close.length) return null;
  const out = s.volume.slice();
  /*
   * 종가 쪽에서 오늘 칸이 새로 붙었으면 거래량도 한 칸 늘려 길이를 맞춘다.
   * 채우는 값은 0 이 아니라 null 이다 — 0 은 '거래정지'라는 뜻이라, 아직
   * 모르는 칸에 써 넣으면 막대가 사라지고 배율도 통째로 날아간다.
   */
  while (out.length < len) out.push(null);
  out.length = len;

  const live = state.live.volume[code];
  let partialLast = false;
  if (liveVolFresh.has(code) && Number.isFinite(live) && live > 0) {
    out[len - 1] = live;
    partialLast = isKrxOpen();      // 장이 끝났으면 그날 최종치라 흐리게 그릴 이유가 없다
  }
  return { values: out, partialLast };
}

/*
 * 추세 차트는 두 곳에 있다 — ① 포트폴리오(prefix 'trend')와 ⚡ 초단기('strend').
 * 그리는 코드는 하나이고, 어느 칸에 그릴지와 어느 종목 목록을 쓸지만 다르다.
 * 칸 id 는 prefix + 고정 이름으로 맞춰 두었다(trendChart / strendChart …).
 */
const TREND_VIEWS = {
  trend: { tab: 'tab-port', codes: () => state.holdings.map((h) => h.code) },
  strend: { tab: 'tab-short', codes: () => state.short.holdings.map((h) => h.code) },
};
const trendEl = (p, name) => $(p + name);

/**
 * 추세 차트 — 종가 + 5/20/60일선.
 *
 * 제목 옆 배지가 어떤 모양에서 나온 것인지 눈으로 확인하는 용도다.
 * 이평선의 앞부분은 null 이라 선이 늦게 시작한다(60일선은 60거래일째부터).
 *
 * 다시 그리는 시점을 한정한다 — 주수를 한 글자씩 칠 때마다 차트를 새로 그리면
 * 타이핑이 버벅인다.
 *
 * @param {'trend'|'strend'} [p] 어느 칸에 그릴지
 */
function drawTrendChart(p = 'trend') {
  const host = trendEl(p, 'Chart');
  const pick = trendEl(p, 'Pick');
  if (!host || !pick) return;

  const code = pick.value;
  const s = trendSeries[code];
  const line = trendEl(p, 'BadgeLine');

  if (!s || !Array.isArray(s.close) || s.close.length < 2) {
    host.innerHTML = '<div class="empty">그릴 시세가 없습니다.</div>';
    trendEl(p, 'Legend').innerHTML = '';
    if (trendEl(p, 'VolNote')) trendEl(p, 'VolNote').textContent = '';
    if (line) line.textContent = '';
    return;
  }

  const closes = withLivePrice(s.dates, s.close, state.live.prices[code], kstDate());
  // 오늘 값을 얹었으면 날짜도 한 칸 늘려야 길이가 맞는다
  const dates = closes.length > s.dates.length ? [...s.dates, kstDate()] : s.dates;
  const vol = trendVolume(code, s, closes.length);

  // 이평은 '전체'로 구한 뒤 자른다. 잘라 놓고 구하면 앞부분이 사라진다 —
  // 최근 60일만 보려는데 120일선이 통째로 없어지는 일이 생긴다.
  const full = TREND_MA.map((p) => ({ p, v: smaSeries(closes, p) }));
  const n = Number(pick.dataset.range || trendEl(p, 'Range').value) || 120;
  const from = Math.max(0, closes.length - n);

  const winClose = closes.slice(from);
  const winVol = vol ? vol.values.slice(from) : null;

  // 거래량 막대 색 — 그날 올랐으면 빨강, 내렸으면 파랑 (국내 관행)
  const up = closes.map((v, i) => (i === 0 ? null : v >= closes[i - 1]));

  /*
   * RSI·MACD 는 **전체**로 계산한 뒤 자른다. 잘라 놓고 구하면 6개월 창에서
   * RSI 앞 14칸과 MACD 앞 33칸이 통째로 비어 버린다(이평선과 같은 이유다).
   */
  const rsiOn = trendEl(p, 'Rsi') && trendEl(p, 'Rsi').checked;
  const macdOn = trendEl(p, 'Macd') && trendEl(p, 'Macd').checked;
  /*
   * 칸 차례는 MACD 가 먼저, RSI 가 아래다. 아래로 갈수록 눈금이 좁은 것이
   * 아니라, 요청대로 둘의 자리를 맞바꾼 것이다.
   */
  const panels = [];
  if (macdOn) {
    const m = macd(closes);
    panels.push({
      /*
       * 셋은 단위가 같아(히스토그램 = MACD − 신호선) 한 축에 얹는 것이 관행이다.
       * 다만 두 선의 진폭이 막대보다 훨씬 커서, 같은 축에 두면 막대가 칸의
       * 16~29% 밖에 못 쓴다(삼성전자 16 · SK하이닉스 18 · NAVER 29). 그만큼
       * 칸을 넓게 잡아 절대 높이로 벌충한다 — 비율은 어쩔 수 없다.
       */
      h: 0.26, name: 'MACD', symmetric: true,
      fmt: (v) => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('ko-KR') : v.toFixed(1)),
      bars: m.hist.slice(from),
      // 0 위로 올라오면 단기가 장기를 앞지르는 중 — 국내 관행대로 빨강/파랑
      barColor: (i, v) => (v >= 0 ? '#e03131' : '#1971c2'),
      barOpacity: () => 0.55,
      /*
       * 빨강·파랑은 이미 막대(와 위쪽 20·60일선)가 쓰고 있다. 두 선까지 같은 색을
       * 주면 범례에 똑같은 색 네 개가 서고 어느 것이 어느 것인지 알 수 없다.
       * 여기서는 색이 방향을 뜻하지 않으므로 다른 계열로 뺀다.
       */
      lines: [
        { values: m.macd.slice(from), color: '#1c2126', width: 1.5, name: 'MACD' },
        { values: m.signal.slice(from), color: '#f08c00', width: 1.4, name: '신호선' },
      ],
      guides: [{ value: 0, color: '#adb5bd', dash: false }],
    });
  }

  if (rsiOn) {
    const r = rsi(closes, 14);
    panels.push({
      h: 0.20, name: 'RSI', domain: [0, 100],
      fmt: (v) => v.toFixed(1),
      lines: [{ values: r.slice(from), color: '#7048e8', width: 1.5, name: 'RSI(14)' }],
      // 30 아래는 과매도, 70 위는 과매수로 흔히 본다. 눈금 대신 이 두 줄만 긋는다.
      guides: [{ value: 70, label: '70' }, { value: 50, color: '#e9ecef' }, { value: 30, label: '30' }],
    });
  }
  /*
   * 펼친 상태에서는 화면 높이에 맞춘다. 창 높이에서 위쪽 조작줄과 아래쪽
   * 범례·요약줄이 차지하는 만큼(대략 260px)을 빼고 나머지를 그림에 준다.
   */
  const expanded = trendEl(p, 'Card') && trendEl(p, 'Card').classList.contains('chart-full');
  const baseH = vol ? 340 : 300;
  const height = expanded
    ? Math.max(360, Math.min(window.innerHeight - 260, 900))
    : baseH + panels.length * 100;

  lineChart(host, {
    dates: dates.slice(from),
    format: wonShort,
    tipFormat: (v) => won(v) + '원',
    height,
    series: [
      { name: '종가', color: '#98a2ad', values: winClose, width: 1.4 },
      ...full.map(({ p, v }) => ({
        name: `${p}일선`, color: MA_COLOR[p], values: v.slice(from), width: p <= 20 ? 1.9 : 1.6,
      })),
    ],
    volume: vol ? { values: winVol, up: up.slice(from), partialLast: vol.partialLast } : null,
    panels,
    levels: shortLevels(p, code),
  });

  trendEl(p, 'Legend').innerHTML =
    `<span><i style="background:#98a2ad"></i>종가</span>`
    + TREND_MA.map((p) => `<span><i style="background:${MA_COLOR[p]}"></i>${p}일선</span>`).join('')
    + (vol ? '<span><i style="background:#adb5bd"></i>거래량</span>' : '')
    + (shortLevels(p, code).length
      ? `<span><i style="background:${LEVEL_COLOR.resistance}"></i>익절선</span>`
        + `<span><i style="background:${LEVEL_COLOR.support}"></i>손절선</span>` : '')
    // 범례도 칸 차례대로 — MACD 가 먼저, RSI 가 뒤
    + (macdOn ? '<span><i style="background:#e03131"></i>MACD 히스토그램</span>'
      + '<span><i style="background:#1c2126"></i>MACD</span>'
      + '<span><i style="background:#f08c00"></i>신호선</span>' : '')
    + (rsiOn ? '<span><i style="background:#7048e8"></i>RSI(14)</span>' : '');

  renderTrendVolNote(vol, p);

  if (line) {
    const badges = trendBadges(trendMap[code]);
    line.textContent = badges.length ? badges.map((b) => b.label).join(' · ') : '';
  }
}

/**
 * 차트 아래 한 줄 요약 — 거래량이 평소 대비 어땠는가.
 *
 * 기준(중앙값)은 화면에 보이는 구간이 아니라 **가진 기록 전체**로 잡는다.
 * 1주일 창의 다섯 칸으로 '평소'를 정하면 그 주가 통째로 한산했을 때 한산한
 * 날이 평소가 되어 버린다.
 */
function renderTrendVolNote(vol, p = 'trend') {
  const note = trendEl(p, 'VolNote');
  if (!note) return;
  note.textContent = '';
  if (!vol) return;

  const v = volumeStats(vol.values, { partial: vol.partialLast ? vol.values[vol.values.length - 1] : null });
  if (v.ratio === null) return;
  const tag = v.surge ? '평소보다 많습니다' : v.dry ? '평소보다 적습니다' : '평소 수준입니다';
  note.textContent = `직전 거래일 거래량 ${v.ratio.toFixed(1)}배 — ${tag}`
    + (vol.partialLast ? ' (오늘치는 아직 쌓이는 중이라 뺐습니다)' : '');
}

/**
 * 추세 차트를 화면 가득 펼치거나 되돌린다.
 *
 * SVG 는 그릴 때의 폭·높이로 viewBox 가 박히므로 펼친 **뒤에** 다시 그려야 한다.
 * 그냥 CSS 로 늘리면 그림만 통째로 확대돼 선이 굵어지고 글자가 뭉개진다.
 * 레이아웃이 끝난 다음 크기를 재도록 한 프레임 미룬다.
 */
function toggleTrendFull(want, p = 'trend') {
  const card = trendEl(p, 'Card');
  if (!card) return;
  const on = want === undefined ? !card.classList.contains('chart-full') : !!want;
  card.classList.toggle('chart-full', on);
  // 펼친 동안 뒤쪽 본문이 같이 스크롤되면 어디를 보고 있는지 알 수 없게 된다
  document.body.classList.toggle('no-scroll', on);
  requestAnimationFrame(() => drawTrendChart(p));
}

/**
 * 초단기 차트에 얹는 가로줄 — 기준단가와 그 위아래의 익절선·손절선.
 * ① 차트에는 붙이지 않는다(거기서는 기준단가라는 것이 없다).
 */
function shortLevels(p, code) {
  if (p !== 'strend') return [];
  const h = state.short.holdings.find((x) => x.code === code);
  if (!h || !(h.base > 0)) return [];
  const { takePct, stopPct } = state.short.rule;
  const out = [{ price: h.base, kind: 'base', solid: true, title: `기준단가 ${won(h.base)}원` }];
  if (takePct > 0) {
    const v = h.base * (1 + takePct / 100);
    out.push({ price: v, kind: 'resistance', title: `익절선 +${takePct}% · ${won(v)}원` });
  }
  if (stopPct > 0) {
    const v = h.base * (1 - stopPct / 100);
    out.push({ price: v, kind: 'support', title: `손절선 −${stopPct}% · ${won(v)}원` });
  }
  return out;
}

/**
 * 한 추세 차트의 조작칸을 잇는다. 두 인스턴스가 같은 규칙으로 움직이도록
 * 한 곳에서만 매단다 — 한쪽에만 붙는 손질이 생기면 둘이 조용히 갈린다.
 */
function bindTrendView(p) {
  const on = (name, ev, fn) => {
    const el = trendEl(p, name);
    if (el) el.addEventListener(ev, fn);
  };
  const redraw = () => drawTrendChart(p);
  on('Pick', 'change', redraw);
  on('Range', 'change', redraw);
  on('Rsi', 'change', redraw);
  on('Macd', 'change', redraw);
  /*
   * 그림을 누르면 화면 가득 펼친다. 한 번 더 누르면 닫힌다.
   *
   * 조작칸(종목·기간·체크박스)은 카드째 같이 펼쳐지므로 펼친 채로도 쓸 수 있다.
   * 토글이 걸린 곳은 **그림 자체**뿐이라 그 칸들을 눌러도 닫히지 않는다.
   */
  on('Chart', 'click', () => toggleTrendFull(undefined, p));
  on('FullClose', 'click', (e) => {
    e.stopPropagation();          // 닫기 단추가 카드 안에 있어 클릭이 겹치지 않게
    toggleTrendFull(false, p);
  });
  // 펼친 화면에서 빠져나올 길은 늘 있어야 한다. 닫기 단추를 못 찾아도 Esc.
  document.addEventListener('keydown', (e) => {
    const card = trendEl(p, 'Card');
    if (e.key === 'Escape' && card && card.classList.contains('chart-full')) toggleTrendFull(false, p);
  });
}

/** 종목 고르는 칸을 보유 종목으로 채운다. 고르고 있던 종목은 그대로 둔다. */
function syncTrendPick(p = 'trend') {
  const pick = trendEl(p, 'Pick');
  if (!pick) return;
  const codes = TREND_VIEWS[p].codes();
  const keep = codes.includes(pick.value) ? pick.value : '';
  const key = codes.join(',');
  if (pick.dataset.key !== key) {
    pick.dataset.key = key;
    pick.innerHTML = codes.map((c) => `<option value="${c}">${store.meta(c).name}</option>`).join('');
  }
  if (keep) { pick.value = keep; return; }
  /*
   * 고르던 게 없으면 '지금 판단이 필요한' 종목을 먼저 보여 준다 —
   * ① 은 밴드를 벗어난 종목, 초단기는 익절·손절선에 닿은 종목.
   */
  let first = null;
  try {
    if (p === 'strend') {
      const hit = currentShortOrders().rows.find((r) => r.signal && !r.recorded);
      first = hit && hit.code;
    } else if (codes.length) {
      // 비중 합이 0 이면 normalizeWeights 가 던진다(고치는 중에 잠깐 그럴 수 있다).
      // 어느 종목을 먼저 보여 줄지 못 정하는 것뿐이니, 차트까지 멈추게 두지 않는다.
      const breached = currentOrders().rows.find((r) => r.breached);
      first = breached && breached.code;
    }
  } catch { /* noop */ }
  pick.value = first || codes[0] || '';
}

function currentOrders() {
  const rawPct = {};
  state.holdings.forEach((h) => { rawPct[h.code] = h.weight || 0; });
  const { targets, cashTarget } = normalizeWeights(rawPct, state.cashWeight);
  return computeOrders({
    holdings: state.live.shares,
    cash: Number(state.live.cash) || 0,
    prices: state.live.prices,
    targets, cashTarget,
    absBand: state.rule.absBand,
    relBand: state.rule.relBand,
    costs: state.costs,
    integerShares: true,   // 국내 주식은 1주 단위. 앱에서는 고를 수 없다
  });
}

function renderOrders(res, o = {}) {
  const st = $('signalStatus');
  const worst = res.rows.reduce((a, r) => (driftSeverity(r) > driftSeverity(a) ? r : a), null);

  if (res.breached) {
    st.className = 'status-big alert';
    /*
     * 요약에는 '가장 시급한' 종목을 올린다. 예전에는 배열에서 처음 만난 이탈
     * 종목을 썼는데, 그러면 전량 정리 대상(목표 0%)이 뒤에 있으면 가려진다.
     */
    const b = worst && worst.breached ? worst : res.rows.find((r) => r.breached);
    st.innerHTML = `<span class="ico">🔔</span><div>
      <div class="t">리밸런싱이 필요합니다</div>
      <div class="s">${b ? (b.mustExit
        ? `${store.meta(b.code).name} 의 목표비중이 0% 입니다 — 전량 정리 대상입니다`
        : `${store.meta(b.code).name} 비중이 목표 대비 ${driftLabel(b)} (${b.driftAbs >= 0 ? '+' : ''}${b.driftAbs.toFixed(1)}%p) 벗어났습니다`) : ''}
      · 기준 ${bandLabel()}</div></div>`;
  } else {
    st.className = 'status-big ok';
    st.innerHTML = `<span class="ico">✅</span><div>
      <div class="t">리밸런싱 불필요</div>
      <div class="s">모든 종목이 밴드(${bandLabel()}) 안에 있습니다${worst && !worst.mustExit ? ` · 최대 이탈 ${Math.abs(worst.driftRel).toFixed(1)}% (${store.meta(worst.code).name})` : ''}</div></div>`;
  }

  // 지시서가 만들어지는 바로 그 자리에서 알린다 (설정을 만지는 중에는 뺀다)
  if (o.notify !== false) notifyOrders(res);

  const tb = $('orderTable').querySelector('tbody');
  const actionable = res.rows.filter((r) => r.side !== 'hold' && r.qty > 0);
  tb.innerHTML = actionable.map((r) => {
    const m = store.meta(r.code);
    const after = res.total > 0 ? (r.targetShares * r.price) / res.total : 0;
    return `<tr>
      <td class="l"><b>${m.name}</b> <span class="dim num" style="font-size:11.5px">${r.code}</span></td>
      <td class="l"><span class="pill ${r.side}">${r.side === 'buy' ? '매수' : '매도'}</span></td>
      <td class="num">${r.qty.toLocaleString()}주</td>
      <td class="num">${won(r.price)}</td>
      <td class="num">${won(r.amount)}</td>
      <td class="num dim">${pct(after, 1)} <span style="font-size:11px">(목표 ${pct(r.weightTarget, 1)})</span></td>
    </tr>`;
  }).join('') || '<tr><td colspan="6" class="dim l">조정할 주문이 없습니다.</td></tr>';

  const sellAmt = actionable.filter((r) => r.side === 'sell').reduce((a, r) => a + r.amount, 0);
  const buyAmt = actionable.filter((r) => r.side === 'buy').reduce((a, r) => a + r.amount, 0);
  $('orderSummary').innerHTML = [
    { k: '총 평가금액', v: wonShort(res.total), t: won(res.total) + '원', d: `주식 ${wonShort(res.total - res.cash)} + 현금 ${wonShort(res.cash)}` },
    { k: '현금 비중', v: pct(res.cashNow, 1), d: `목표 ${pct(res.cashTarget, 1)} (${res.cashDrift >= 0 ? '+' : ''}${res.cashDrift.toFixed(1)}%p)` },
    { k: '매도 금액', v: wonShort(sellAmt), t: won(sellAmt) + '원', d: `매수 ${wonShort(buyAmt)}` },
    { k: '예상 거래비용', v: wonShort(res.estCost), t: won(res.estCost) + '원', d: '세금·수수료·슬리피지 포함' },
    { k: '주문 후 현금', v: wonShort(res.cashAfter), t: won(res.cashAfter) + '원', d: res.cashAfter < 0 ? '⚠️ 현금 부족' : '충분' },
  ].map((c) => `<div class="metric"><div class="k">${c.k}</div>` +
    `<div class="v"${c.t ? ` title="${c.t}"` : ''}>${c.v}</div><div class="d">${c.d}</div></div>`).join('');
}

function orderText() {
  const res = currentOrders();
  const lines = [`[도깨비 리밸런서] ${new Date().toLocaleString('ko-KR')}`,
    `총 평가금액 ${won(res.total)}원 / 현금비중 ${pct(res.cashNow, 1)} (목표 ${pct(res.cashTarget, 1)})`, ''];
  const acts = res.rows.filter((r) => r.side !== 'hold' && r.qty > 0);
  if (!acts.length) lines.push('조정할 주문 없음 — 밴드 이내');
  for (const r of acts) {
    lines.push(`${r.side === 'buy' ? '매수' : '매도'}  ${store.meta(r.code).name}(${r.code})  ${r.qty.toLocaleString()}주  @${won(r.price)}원  = ${won(r.amount)}원`);
  }
  lines.push('', `예상 거래비용 ${won(res.estCost)}원`);
  return lines.join('\n');
}

/* ────────────────────────── 브라우저 알림 ────────────────────────── */

let autoTimer = null;
let lastNotifyKey = '';
let lastNotifyWho = '';      // 마지막 알림의 종목·방향 (수량은 빼고)
let lastNotifyAt = 0;

/*
 * 켜고 끄는 버튼은 없앴다. 주문 지시서가 만들어지면 무조건 알린다.
 *
 * 다만 브라우저 권한만은 사용자가 직접 허락해야 하고, requestPermission 은
 * 사용자 제스처 안에서만 부를 수 있다. 그래서 ③ 탭을 누르는 그 클릭에
 * 얹어 한 번만 요청한다. 거절했거나 지원하지 않는 브라우저면 조용히
 * 넘어간다 — 화면의 주문 지시서 자체는 그대로 나오므로 신호를 놓치지 않는다.
 */
let notifyAsked = false;

async function ensureNotifyPermission() {
  if (notifyAsked) return;
  notifyAsked = true;
  if (!('Notification' in window)) return;
  if (Notification.permission !== 'default') return;
  try { await Notification.requestPermission(); } catch { /* 무시 */ }
}

/*
 * 주문 지시서가 만들어지면 알린다. 화면 갱신은 하지 않는다 — 지시서는
 * 이미 renderOrders 가 그려 놓았고, 이 함수는 그 결과를 받아 알리기만 한다.
 *
 * 기준을 '밴드 이탈'이 아니라 '지시서의 내용'으로 잡았다. 사용자가 보는 것은
 * 이탈률이 아니라 '무엇을 몇 주 사고팔라'는 문장이고, 그 문장이 달라졌을
 * 때가 다시 알릴 때다. 이탈률이 소수점만 흔들려 지시가 그대로인 경우에는
 * 알리지 않는다 — 7초마다 같은 말을 반복하면 알림을 꺼 버리게 된다.
 */
function notifyOrders(res) {
  const actionable = res.rows.filter((r) => r.side !== 'hold' && r.qty > 0);
  if (!actionable.length) { lastNotifyKey = ''; return; }

  const key = actionable.map((r) => `${r.code}${r.side}${r.qty}`).join('|');
  if (key === lastNotifyKey) return;
  // 같은 종목·같은 방향인데 수량만 한두 주 바뀐 것은 1분에 한 번까지만 알린다(시세가 7초마다 온다)
  const who = actionable.map((r) => r.code + r.side).join('|');
  if (who === lastNotifyWho && Date.now() - lastNotifyAt < 60 * 1000) return;
  lastNotifyKey = key; lastNotifyWho = who; lastNotifyAt = Date.now();

  const worst = actionable.reduce((a, r) => (driftSeverity(r) > driftSeverity(a) ? r : a), null) || actionable[0];
  const breached = actionable;

  if ('Notification' in window && Notification.permission === 'granted') {
    new Notification('🔔 리밸런싱 신호', {
      body: `${store.meta(worst.code).name} ${worst.mustExit ? '목표 0%' : driftLabel(worst) + ' 이탈'} — ` +
        `${worst.side === 'buy' ? '매수' : '매도'} ${worst.qty.toLocaleString()}주` +
        (breached.length > 1 ? ` 외 ${breached.length - 1}종목` : ''),
      tag: 'dokkaebi-rebalance',
    });
  }
}

/* ───────────────────── 장중 자동 갱신 (실시간) ───────────────────── */
/*
 * 예전 구현은 10분마다 이탈 판정만 다시 했다. 가격을 새로 받지 않으니
 * 같은 값으로 같은 계산을 반복할 뿐 아무 의미가 없었다. 이제는 장 시간에만
 * 실제로 시세를 다시 받아 오고, 그 값으로 이탈을 판정한다.
 *
 * 장 밖에서는 아예 요청을 보내지 않는다. 마감 뒤에 30초마다 네이버를 두드려
 * 봐야 얻는 것이 없고, 남의 서버를 괴롭히는 일이기도 하다.
 */

let autoFails = 0;
let autoBusy = false;      // 응답이 주기보다 느릴 때 요청이 겹치지 않도록

function setAutoNote(text, kind = '') {
  const el = $('autoNote');
  if (!el) return;
  el.textContent = text;
  el.className = kind === 'err' ? 'pos' : 'dim';
  el.style.fontSize = '12.5px';
}

/*
 * 7초. 네이버 실시간 응답이 스스로 적어 보내는 간격(pollingInterval 7000)이다. 2026-12-28 장중에
 * 재 보니 네이버 시세는 체결보다 5초 안쪽으로 늦을 뿐이고, 화면이 늦던 까닭은 1분마다만
 * 받던 이쪽에 있었다. 워커도 같은 값을 5초까지만 다시 쓴다.
 *
 * 1분일 때와 달리 받을 때마다 하면 안 되는 일이 셋 있다 — 계정에 저장(무료 한도), 추세 차트
 * 다시 그리기(짚어 보던 것이 사라진다), 알림. 앞의 둘은 아래에서, 알림은 notifyOrders 에서 막는다.
 */
const AUTO_INTERVAL_MS = 7_000;
const AUTO_BACKOFF_FAILS = 3;         // 이만큼 이어서 실패하면
const AUTO_BACKOFF_MS = 60_000;       // 1분에 한 번으로 늦춘다
let autoSkipUntil = 0;

/*
 * 시세 한 번 받아오기. 켜고 끄는 스위치는 없지만, 장이 열려 있을 때만 돈다 —
 * 주말·휴장 시간에는 값이 움직이지 않으므로 부를 이유가 없다.
 *
 * @param {boolean} force 장 밖이어도 한 번 받아온다. 화면이 처음 뜰 때와
 *   종목이 막 들어왔을 때만 쓴다. 현재가를 손으로 고칠 수 없게 된 뒤로는
 *   이 한 번이 없으면 주말에 연 사용자가 낡은 값만 보고 고칠 방법도 없다.
 *   반복 조회(타이머·탭 복귀)는 force 없이 돌므로 장 밖에서는 조용하다.
 */
async function autoTick(force = false) {
  if (autoBusy) return;
  // 이자는 장 시간과 무관하다. 아래 '장이 닫혔으면 그만' 보다 먼저 본다 —
  // 탭을 열어 둔 채 날이 바뀌는 경우를 여기서 잡는다.
  applyCashInterest();
  if (!force && typeof document !== 'undefined' && document.hidden) return;
  if (!force && Date.now() < autoSkipUntil) return;
  if (!state.holdings.length && !shortCodes().length) {
    setAutoNote('종목을 담으면 장중에 7초마다 자동으로 현재가를 갱신합니다.');
    return;
  }

  const st = marketStatus();
  const open = shouldPoll();
  if (!open && !force) {
    setAutoNote(`${st.label} — 장이 열리면 7초마다 자동으로 갱신합니다. (서울 ${kstClock()})`);
    return;
  }

  autoBusy = true;
  try {
    const ok = await fillLivePrices();
    if (ok) {
      autoFails = 0;
      autoSkipUntil = 0;
      setAutoNote(open
        ? `${st.label} · 서울 ${kstClock()} · 7초마다 자동 갱신 중`
        : `${st.label} — 마지막 시세를 받아 왔습니다. 장이 열리면 다시 갱신합니다. (서울 ${kstClock()})`);
      return;
    }
    /*
     * 예전에는 연속 실패하면 자동 갱신을 껐다. 이제는 다시 켤 스위치가
     * 없으므로 끄면 그대로 막다른 길이다. 계속 재시도하되 몇 번째인지를
     * 알려 준다. 실패가 이어지면 1분에 한 번으로 늦춘다 — 막힌 곳을 7초마다 두드리지 않는다.
     */
    autoFails++;
    const slow = autoFails >= AUTO_BACKOFF_FAILS;
    autoSkipUntil = slow ? Date.now() + AUTO_BACKOFF_MS - 500 : 0;
    setAutoNote(`⚠️ 현재가를 받지 못했습니다 (${autoFails}회 연속) — ${slow ? '1분' : '7초'} 뒤 다시 시도합니다.`, 'err');
  } finally {
    autoBusy = false;
  }
}

/**
 * 화면이 뜨는 순간부터 7초마다 돈다. 멈추는 경로는 없고, 장 밖에서는
 * 타이머는 계속 돌되 조회를 건너뛴다 — 개장 시각을 따로 기다릴 필요가 없다.
 */
function startAutoRefresh() {
  if (autoTimer) clearInterval(autoTimer);
  autoFails = 0;
  autoTick(true);                 // 열자마자 한 번은 장 밖이어도 받아온다
  autoTimer = setInterval(autoTick, AUTO_INTERVAL_MS);
}

/* ─────────────────── 네이버 장중 시세 (/api/price) ─────────────────── */
/*
 * 브라우저에서 네이버를 직접 부르면 CORS 에 막힌다. 배포된 워커의 /api/price
 * 가 서버 쪽에서 대신 받아 준다. 이 경로가 없는 환경(로컬 정적 서버, 단일
 * 파일 버전)에서는 실패한다. 그때는 저장된 최신 종가가 자동으로 채워져 있으므로
 * 필요하면 직접 고쳐 쓰면 된다.
 *
 * 부르는 곳은 자동 갱신 하나뿐이다. 예전에는 '네이버 현재가 불러오기' 버튼이
 * 따로 있었지만, 자동 갱신을 켜는 순간 한 번 받아오게 하면서 없앴다.
 */

function setLiveNote(text, kind = '') {
  const el = $('liveNote');
  if (!el) return;
  el.textContent = text;
  el.className = kind === 'err' ? 'pos' : kind === 'ok' ? 'dim' : 'dim';
  el.style.fontSize = '12.5px';
}

async function fillLivePrices() {
  // ③ 의 종목과 초단기 종목을 한 번에 받는다. 같은 종목이면 값도 하나다.
  const codes = [...new Set([...state.holdings.map((h) => h.code), ...shortCodes()])];
  if (!codes.length) return false;

  try {
    const res = await fetch(`./api/price?codes=${codes.join(',')}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`서버 응답 ${res.status}`);
    const data = await res.json();

    let filled = 0;
    for (const c of codes) {
      const p = data.prices && data.prices[c];
      if (p && p.price > 0) { state.live.prices[c] = p.price; filled++; }
      // 거래량은 안 올 수도 있다. 그때 0 으로 채우면 없는 '거래량 급감'이 보인다.
      if (p && Number.isFinite(p.volume) && p.volume > 0) {
        state.live.volume[c] = p.volume;
        liveVolFresh.add(c);
      }
      /*
       * 전일종가는 실시간 응답에만 들어 있다. 일봉으로 떨어진 종목은 워커가
       * change/ratio 를 0 으로 채워 보내는데, 그걸 그대로 믿으면 '보합'과
       * '모름'을 구별할 수 없다. 둘 다 0 인 경우는 모른다고 보고 손대지
       * 않는다 — 정말 보합인 종목이 '-' 로 보이는 편이, 시세를 못 받은
       * 종목이 0.0% 로 보이는 것보다 낫다.
       */
      if (p && p.price > 0 && Number.isFinite(p.change) && (p.change !== 0 || p.ratio !== 0)) {
        const base = p.price - p.change;
        if (base > 0) state.live.prevClose[c] = base;
      }
    }
    if (!filled) throw new Error('가격을 하나도 받지 못했습니다');

    // 시세만 바뀐 것은 계정에 저장하지 않는다. 열 때마다 다시 받는 값이고, 7초마다 쓰면
    // 무료 한도만 축난다. 사람이 고친 것을 저장할 때 그때의 시세가 함께 올라간다.
    renderSignal(true);
    refreshPortPrices();
    refreshShortView(true);

    const t = new Date(data.asOf).toLocaleTimeString('ko-KR');
    const src = data.source === 'naver-realtime' ? '실시간'
      : data.source === 'naver-daily' ? '당일 종가'
      : '실시간+종가';
    const missed = codes.length - filled;
    setLiveNote(
      `네이버 ${src} · ${t} 기준 · ${filled}/${codes.length}종목 반영` +
      (missed ? ` (${missed}종목은 받지 못해 기존 값 유지)` : ''),
      'ok'
    );
    // 초단기 탭에도 같은 줄을 띄운다 — 어느 시각 시세인지 거기서도 보여야 한다
    const sn = $('shortLiveNote');
    if (sn) sn.textContent = $('liveNote').textContent;
    return true;
  } catch (e) {
    setLiveNote(
      `⚠️ 현재가를 받지 못했습니다 (${e.message}). ` +
      '배포된 주소가 아니면 이 기능이 없습니다 — 저장된 최신 종가가 채워져 있으니 직접 고쳐 쓰세요.',
      'err'
    );
    return false;
  }
}

/* ────────────────────────────── 초단기 탭 ────────────────────────────── */
/*
 * 도깨비(①~④)와 별개의 갈래다. 목표비중이 없고, 종목마다 적어 둔 기준단가에서
 * 현재가가 얼마나 움직였는지만 본다 — 오르면 판다(익절), 내리면 판다(손절),
 * 둘 다 전량. 사는 신호는 없다. 계산은 엔진의 computeShortOrders 가 하고,
 * 텔레그램 스크립트도 같은 함수를 쓴다.
 */
let shortRowsKey = '';

const shortCodes = () => state.short.holdings.map((h) => h.code);

/*
 * 일부만 팔아 기록한 종목은 남은 주수가 여전히 익절선(손절선) 밖이라, 그대로 두면 방금
 * 기록한 줄이 지시서에 다시 뜬다. 그래서 어떤 신호를 기록했는지 보유 줄에 적어 두고
 * (h.done = 'take' | 'stop'), 같은 신호가 이어지는 동안은 주문에서 뺀다(recorded).
 */
function currentShortOrders() {
  const res = computeShortOrders({
    holdings: state.short.holdings,
    prices: state.live.prices,
    takePct: state.short.rule.takePct,
    stopPct: state.short.rule.stopPct,
    costs: state.costs,
  });
  const done = new Map(state.short.holdings.map((h) => [String(h.code), h.done]));
  for (const r of res.rows) {
    if (!r.signal || done.get(r.code) !== r.signal) continue;
    Object.assign(r, { recorded: true, side: 'hold', qty: 0, amount: 0, cost: 0, gross: 0, net: 0 });
  }
  res.estCost = res.rows.reduce((a, r) => a + r.cost, 0);
  res.breached = res.rows.some((r) => r.qty > 0);
  return res;
}

/**
 * 기록했던 신호가 끝났으면(선 안으로 돌아왔거나 반대쪽 선에 닿았으면) 표시를 지운다 —
 * 다음에 선에 닿는 것은 새 신호다. 현재가를 모를 때는 판단하지 않는다.
 */
function clearFinishedShortSignals() {
  if (!state.short.holdings.some((h) => h.done)) return;
  const by = new Map(currentShortOrders().rows.map((r) => [r.code, r]));
  let changed = false;
  for (const h of state.short.holdings) {
    const r = by.get(String(h.code));
    if (h.done && r && r.ret !== null && r.signal !== h.done) { delete h.done; changed = true; }
  }
  if (changed) saveState();
}

function collectShortRule() {
  state.short.rule = {
    takePct: Math.max(0, Number($('shortTake').value) || 0),
    stopPct: Math.max(0, Number($('shortStop').value) || 0),
  };
}

/**
 * 종목을 담는다. 기준단가는 '담는 순간의 현재가'다 — 실시간이 닿으면 그 값,
 * 못 받으면(장 밖·오프라인) 저장된 최신 종가. 실제 매입단가가 다르면 칸에서
 * 직접 고치면 된다.
 */
async function addShortStock(code) {
  code = String(code || '').toUpperCase();
  if (!SHORT_CODE_RE.test(code)) {
    alert('종목·ETF 이름을 목록에서 고르거나 6자리 코드를 입력하세요.');
    return;
  }
  if (state.short.holdings.find((h) => h.code === code)) return;
  state.short.holdings.push({ code, shares: 0, base: 0 });
  /*
   * ① ~ ③ 에서 먼저 쓰던 종목이면 저장된 현재가가 데모(가상) 값이거나 멈춘 파일의
   * 묵은 종가일 수 있다. 비우고 아래에서 실제 시세(네이버 현재가 → 일별 시세)로 다시 채운다.
   */
  delete state.live.prices[code];
  saveState();
  // 먼저 실시간을 시도한다. 실패해도 renderShort 가 저장된 종가로 채운다.
  try { await fillLivePrices(); } catch { /* renderShort 가 대신 채운다 */ }
  await renderShort();
}

function removeShortStock(code) {
  state.short.holdings = state.short.holdings.filter((h) => h.code !== code);
  saveState();
  renderShort();
}

function shortRowHtml(h) {
  const m = store.meta(h.code);
  return `<tr data-c="${h.code}">
      <td class="l"><b>${m.name}</b> <span class="dim num" style="font-size:11.5px">${h.code}</span></td>
      <td><input type="text" class="ss-in num-in" data-c="${h.code}" inputmode="numeric" autocomplete="off" value="0" style="width:88px"></td>
      <td><input type="text" class="sb-in num-in" data-c="${h.code}" inputmode="numeric" autocomplete="off" value="0" style="width:108px"></td>
      <td class="num v-px">-</td>
      <td class="num dim v-day">-</td>
      <td class="num dim v-ret">-</td>
      <td class="num v-fr"><span class="dim">-</span></td>
      <td class="num v-val">-</td>
      <td class="l v-sig"><span class="dim">-</span></td>
      <td style="white-space:nowrap">
        <button class="btn sm reset" data-c="${h.code}" title="기준단가를 지금 현재가로 다시 맞춥니다">기준 재설정</button>
        <button class="btn sm danger del" data-c="${h.code}">삭제</button>
      </td>
    </tr>`;
}

function bindShortInputs(tb) {
  const find = (code) => state.short.holdings.find((h) => h.code === code);
  tb.querySelectorAll('.ss-in').forEach((i) => attachMoneyInput(i, (v) => {
    const h = find(i.dataset.c);
    if (!h) return;
    h.shares = v;
    delete h.done;                  // 주수를 새로 적었다 — 기록했던 신호와는 다른 보유다
    saveState();
    refreshShortCells();
  }));
  tb.querySelectorAll('.sb-in').forEach((i) => attachMoneyInput(i, (v) => {
    const h = find(i.dataset.c);
    if (!h) return;
    h.base = v;
    delete h.done;
    saveState();
    refreshShortCells();
    drawTrendIfVisible('strend');   // 기준단가가 곧 차트의 가로줄이다
  }));
  tb.querySelectorAll('.reset').forEach((b) => b.addEventListener('click', () => {
    const h = find(b.dataset.c);
    const px = state.live.prices[b.dataset.c] || 0;
    if (!h || !(px > 0)) return;
    h.base = px;
    delete h.done;
    saveState();
    syncShortInputs(tb);
    refreshShortCells();
    drawTrendIfVisible('strend');
  }));
  tb.querySelectorAll('.del').forEach((b) => b.addEventListener('click', () => removeShortStock(b.dataset.c)));
}

/** 상태 → 입력칸. 지금 타이핑 중인 칸은 건드리지 않는다 (③ 과 같은 규칙) */
function syncShortInputs(tb) {
  const focused = document.activeElement;
  for (const h of state.short.holdings) {
    const tr = tb.querySelector(`tr[data-c="${h.code}"]`);
    if (!tr) continue;
    const sh = tr.querySelector('.ss-in');
    const sb = tr.querySelector('.sb-in');
    if (sh !== focused) sh.value = groupNum(h.shares || 0);
    if (sb !== focused) sb.value = groupNum(h.base || 0);
    const px = state.live.prices[h.code] || 0;
    tr.querySelector('.v-px').textContent = px > 0 ? groupNum(px) : '-';
  }
}

/** 시세가 새로 들어왔을 때 — 표가 아직 없으면 조용히 지나간다 */
function refreshShortView(live = false) {
  const tb = $('shortTable') && $('shortTable').querySelector('tbody');
  if (!tb || !tb.children.length) return;
  syncShortInputs(tb);
  refreshShortCells();
  loadForeign();
  if (live) drawTrendOnTick('strend'); else drawTrendIfVisible('strend');
}

/* ── 당일 외국인 매수·매도 ── */
/*
 * 워커의 /api/foreign (foreign.js). 장중에는 외국계 창구 추정, 저녁에 거래소 확정치다.
 * 저장하지 않는다 — 날이 바뀌면 뜻을 잃는 값이라, 저장분을 되살리면 어제 것을 오늘인 양
 * 보이게 된다. 한국 주식 탭이 보일 때만, 1분에 한 번까지만 받는다.
 */
const FOREIGN_TTL_MS = 55 * 1000;
const FOREIGN_CHUNK = 20;            // 워커가 한 번에 받는 종목 수
const foreignBy = {};                // code → { today, last } | { error }
const foreignAt = {};                // code → 마지막으로 물어본 때(ms). 실패해도 적어 되풀이를 막는다

async function loadForeign() {
  if (document.hidden || $('tab-short').classList.contains('hide')) return;
  const now = Date.now();
  const need = shortCodes().filter((c) => !(now - foreignAt[c] < FOREIGN_TTL_MS));
  if (!need.length) return;
  for (const c of need) foreignAt[c] = now;
  const chunks = [];
  for (let i = 0; i < need.length; i += FOREIGN_CHUNK) chunks.push(need.slice(i, i + FOREIGN_CHUNK));
  await Promise.all(chunks.map(async (codes) => {
    let j = {}, why = '';
    try {
      const res = await fetch(`./api/foreign?codes=${codes.join(',')}`, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`서버 응답 ${res.status}`);
      j = await res.json();
    } catch (e) { why = e.message; }
    for (const c of codes) {
      const it = j.items && j.items[c];
      if (it) foreignBy[c] = it;
      // 한 번 못 받았다고 받아 둔 값을 지우지는 않는다. 날짜가 함께 있어 묵으면 드러난다.
      else if (!foreignBy[c]) foreignBy[c] = { error: why || (j.errors && j.errors[c]) || '자료 없음' };
    }
  }));
  for (const tr of $('shortTable').querySelectorAll('tbody tr[data-c]')) {
    fillForeignCell(tr.querySelector('.v-fr'), tr.dataset.c);
  }
}

function fillForeignCell(td, code) {
  if (!td) return;
  const it = foreignBy[code];
  const n = (v) => v.toLocaleString('ko-KR');
  const md = (d) => d.slice(5);
  const line = (r) => `매수 ${n(r.buy)} · 매도 ${n(r.sell)}`;
  const net = (r) => `${r.net > 0 ? '+' : r.net < 0 ? '−' : ''}${n(Math.abs(r.net))}`;
  if (!it || it.error || (!it.today && !it.last)) {
    td.innerHTML = '<span class="dim">-</span>';
    td.title = it && it.error ? `외국인 매매를 받지 못했습니다 (${it.error})` : '';
    return;
  }
  const r = it.today;
  if (!r) {
    // 당일 집계가 아직 없다(ETF 장중 등). 직전 확정치는 날짜를 달아 작게만.
    td.innerHTML = `<span class="dim">집계 전</span><span class="fx-sub dim">${md(it.last.date)} 확정 ${net(it.last)}</span>`;
    td.title = `당일 집계가 아직 없습니다. ${it.last.date} 확정: ${line(it.last)}`;
    return;
  }
  const est = r.kind === 'estimate';
  const old = r.date !== kstDate();     // 휴장일·개장 전이면 지난 거래일 값이다
  td.innerHTML = `<span class="fr-tag">${old ? md(r.date) + ' ' : ''}${est ? '추정' : '확정'}</span>`
    + `<b class="${r.net > 0 ? 'pos' : r.net < 0 ? 'neg' : 'dim'}">${net(r)}</b><span class="fx-sub dim">${line(r)}</span>`;
  td.title = est
    ? `${r.date} 거래원 상위의 외국계 증권사 창구를 더한 추정치`
    : `${r.date} 거래소 집계 확정치`;
}

async function renderShort() {
  const codes = shortCodes();
  $('shortEmpty').classList.toggle('hide', codes.length > 0);
  $('shortBody').classList.toggle('hide', codes.length === 0);
  if (!codes.length) {
    // 숨기기만 하면 방금 판 종목의 줄이 DOM 에 남는다. 보이지는 않지만 남겨 둘
    // 이유가 없고, 남아 있으면 '아직 들고 있는 것처럼' 읽히는 자리가 생긴다.
    shortRowsKey = '';
    $('shortTable').querySelector('tbody').innerHTML = '';
    $('shortOrderTable').querySelector('tbody').innerHTML = '';
    $('shortSummary').innerHTML = '';
    if ($('strendCard')) $('strendCard').classList.add('hide');
    return;
  }

  collectShortRule();

  /*
   * 현재가를 아직 못 받았으면 최신 종가로 채운다. 단 **실제 시세만** — 시세 파일이나
   * 워커가 받아 온 네이버 일별 시세(ETF 등)다. 둘 다 없으면 비워 둔다. 예전에는 시세
   * 파일이 없는 종목에 가상(데모) 종가가 들어가, 비어 있던 기준단가로까지 저장됐다.
   */
  try {
    const map = await store.realSeriesMap(codes);
    for (const c of codes) {
      const s = map[c];
      if (!state.live.prices[c] && s && Array.isArray(s.close) && s.close.length) {
        state.live.prices[c] = s.close[s.close.length - 1];
      }
    }
  } catch (e) { console.warn('[한국 주식] 저장된 시세를 읽지 못했습니다', e); }

  // 기준단가가 비어 있으면 지금 아는 현재가가 기준이다 — '담은 값에서 얼마나 움직였나'
  let filled = false;
  for (const h of state.short.holdings) {
    if (!(h.base > 0) && state.live.prices[h.code] > 0) { h.base = state.live.prices[h.code]; filled = true; }
  }
  if (filled) saveState();

  drawShortTables();
  loadForeign();
  renderTrendCard('strend');
}

/** 보유 표와 지시서를 지금 상태로. 시세를 기다리지 않는다(그새 목록이 바뀌었을 수도 있다) */
function drawShortTables() {
  const tb = $('shortTable').querySelector('tbody');
  const key = shortCodes().join(',');
  if (key !== shortRowsKey) {
    shortRowsKey = key;
    tb.innerHTML = state.short.holdings.map(shortRowHtml).join('');
    bindShortInputs(tb);
  }
  syncShortInputs(tb);
  refreshShortCells();
}

/** 계산 칸과 지시서를 제자리에서 다시 그린다. 입력칸은 손대지 않는다. */
function refreshShortCells() {
  const tb = $('shortTable').querySelector('tbody');
  clearFinishedShortSignals();
  const res = currentShortOrders();
  for (const tr of tb.querySelectorAll('tr[data-c]')) {
    const row = res.rows.find((r) => r.code === tr.dataset.c);
    if (!row) continue;
    fillDayCell(tr.querySelector('.v-day'), tr.dataset.c);
    fillForeignCell(tr.querySelector('.v-fr'), tr.dataset.c);
    tr.querySelector('.v-val').textContent = won(row.value);

    const ret = tr.querySelector('.v-ret');
    if (row.ret === null) {
      ret.textContent = '-';
      ret.className = 'num dim v-ret';
      ret.title = '기준단가나 현재가가 없어 계산할 수 없습니다';
    } else {
      ret.textContent = `${row.ret >= 0 ? '+' : ''}${(row.ret * 100).toFixed(2)}%`;
      ret.className = 'num v-ret ' + (row.ret > 0 ? 'pos' : row.ret < 0 ? 'neg' : 'dim');
      ret.title = `기준단가 ${won(row.base)}원 → 현재가 ${won(row.price)}원`;
    }

    const sig = tr.querySelector('.v-sig');
    sig.innerHTML = row.recorded
      ? `<span class="pill" title="이 ${row.signal === 'take' ? '익절' : '손절'} 신호는 일부 매도로 기록해 주문 지시서에서 뺐습니다">일부 매도 기록함</span>`
        + ` <button class="btn ghost sm so-again" type="button" data-c="${row.code}" title="남은 주수도 팔았거나 팔 거라면 주문 지시서에 다시 올립니다">지시서에 다시</button>`
      : row.signal === 'take'
      ? `<span class="pill up" title="기준단가 대비 +${state.short.rule.takePct}% 이상">익절 매도</span>`
      : row.signal === 'stop'
        ? `<span class="pill down" title="기준단가 대비 −${state.short.rule.stopPct}% 이하">손절 매도</span>`
        : '<span class="dim">보유</span>';
  }
  renderShortOrders(res);
}

/*
 * 주문 지시서에서 사람이 고친 값. code → { qty?, price? } — 없는 칸은 지시서 값(보유 전량,
 * 지금 현재가)을 따른다. 저장하지 않는다: 기록하면 원장에 남고, 그 전에는 화면 위의 메모다.
 */
const shortDraft = {};
let shortOrderKey = '';

/** 그 줄에 실제로 기록할 수량·단가 */
function shortOrderVals(r) {
  const d = shortDraft[r.code] || {};
  return { qty: d.qty ?? r.qty, price: d.price ?? r.price };
}

/** 기록할 수 없는 값이면 까닭, 괜찮으면 '' */
function shortOrderProblem(r, v) {
  if (!(v.qty >= 1)) return '수량을 1주 이상 넣으세요';
  if (v.qty > r.shares) return `보유 ${r.shares.toLocaleString()}주보다 많이 팔 수 없습니다`;
  if (!(v.price > 0)) return '단가를 넣으세요';
  return '';
}

function shortOrderRowHtml(r) {
  const m = store.meta(r.code);
  return `<tr data-c="${r.code}">
      <td class="l"><b>${m.name}</b> <span class="dim num" style="font-size:11.5px">${r.code}</span></td>
      <td class="l"><span class="pill ${r.signal === 'take' ? 'up' : 'down'}">${r.signal === 'take' ? '익절 매도' : '손절 매도'}</span></td>
      <td class="num"><input type="text" class="so-qty num-in" data-c="${r.code}" inputmode="numeric" autocomplete="off" style="width:84px" aria-label="${m.name} 매도 수량">
        <span class="fx-sub dim">보유 ${r.shares.toLocaleString()}주</span></td>
      <td class="num"><input type="text" class="so-px num-in" data-c="${r.code}" inputmode="numeric" autocomplete="off" style="width:100px" aria-label="${m.name} 매도 단가">
        <span class="fx-sub dim so-now"></span></td>
      <td class="num so-amt"></td>
      <td class="num so-ret"></td>
      <td style="white-space:nowrap"><button class="btn sm so-apply" type="button" data-c="${r.code}">✅ 매매기록 반영</button>
        <span class="fx-sub neg so-err" style="white-space:normal"></span></td>
    </tr>`;
}

function bindShortOrderInputs(tb) {
  for (const [cls, field] of [['.so-qty', 'qty'], ['.so-px', 'price']]) {
    tb.querySelectorAll(cls).forEach((i) => attachMoneyInput(i, (v) => {
      shortDraft[i.dataset.c] = { ...(shortDraft[i.dataset.c] || {}), [field]: v };
      renderShortOrders(currentShortOrders());     // 줄 구성은 그대로라 표는 다시 만들지 않는다 — 숫자와 요약만
    }));
  }
}

/** 입력칸(치고 있는 칸은 빼고)과 금액·수익률·버튼을 지금 값으로 */
function syncShortOrderRows(acts) {
  const tb = $('shortOrderTable').querySelector('tbody');
  const focused = document.activeElement;
  for (const r of acts) {
    const tr = tb.querySelector(`tr[data-c="${r.code}"]`);
    if (!tr) continue;
    const v = shortOrderVals(r);
    const qi = tr.querySelector('.so-qty');
    const pi = tr.querySelector('.so-px');
    if (qi !== focused) qi.value = groupNum(v.qty || 0);
    if (pi !== focused) pi.value = groupNum(v.price || 0);
    const edited = shortDraft[r.code] && shortDraft[r.code].price !== undefined && v.price !== r.price;
    // 단가를 고쳤으면 지금 현재가를 밑에 남겨 둔다 — 얼마나 다르게 팔았는지 보이게
    tr.querySelector('.so-now').textContent = edited ? `현재가 ${won(r.price)}` : '현재가';
    const t = shortSell({ base: r.base, price: v.price, qty: v.qty, costs: state.costs });
    const amt = tr.querySelector('.so-amt');
    amt.textContent = won(t.amount);
    amt.title = `예상 비용 ${won(t.cost)}원 · 순손익 ${t.net >= 0 ? '+' : ''}${won(t.net)}원`;
    const ret = tr.querySelector('.so-ret');
    ret.textContent = t.ret === null ? '-' : `${t.ret >= 0 ? '+' : ''}${(t.ret * 100).toFixed(2)}%`;
    ret.className = 'num so-ret ' + (t.ret > 0 ? 'pos' : t.ret < 0 ? 'neg' : 'dim');
    const why = shortOrderProblem(r, v);
    const btn = tr.querySelector('.so-apply');
    btn.disabled = !!why;
    btn.title = why || (v.qty < r.shares
      ? `${v.qty.toLocaleString()}주만 기록하고 ${(r.shares - v.qty).toLocaleString()}주는 한국 주식에 남깁니다`
      : '전량 매도로 기록하고 한국 주식에서 뺍니다');
    tr.querySelector('.so-err').textContent = why;
  }
}

function renderShortOrders(res) {
  const st = $('shortStatus');
  const acts = res.rows.filter((r) => r.qty > 0);
  const flagged = res.rows.filter((r) => r.signal && !r.recorded);
  const recorded = res.rows.filter((r) => r.recorded);
  const label = (r) => `${store.meta(r.code).name} ${r.signal === 'take' ? '익절' : '손절'} `
    + `${r.ret >= 0 ? '+' : ''}${(r.ret * 100).toFixed(1)}%`;

  if (flagged.length) {
    st.className = 'status-big alert';
    st.innerHTML = `<span class="ico">🔔</span><div>
      <div class="t">매도 신호 ${flagged.length}종목</div>
      <div class="s">${flagged.map(label).join(' · ')}
      · 기준 +${state.short.rule.takePct}% / −${state.short.rule.stopPct}%</div></div>`;
  } else {
    // 가장 가까운 종목이 어느 선까지 얼마나 남았는지 — 조용할 때도 손 놓고 있지 않다는 표시
    const known = res.rows.filter((r) => r.ret !== null && !r.recorded);
    const near = known.reduce((a, r) => {
      const up = state.short.rule.takePct / 100 - r.ret;     // 익절선까지
      const dn = r.ret + state.short.rule.stopPct / 100;     // 손절선까지
      const d = Math.min(state.short.rule.takePct > 0 ? up : Infinity, state.short.rule.stopPct > 0 ? dn : Infinity);
      return !a || d < a.d ? { r, d, side: d === up ? '익절선' : '손절선' } : a;
    }, null);
    st.className = 'status-big ok';
    st.innerHTML = `<span class="ico">✅</span><div>
      <div class="t">매도 신호 없음</div>
      <div class="s">${recorded.length
        ? `${recorded.map((r) => store.meta(r.code).name).join(', ')} 은(는) 일부 매도를 기록해 지시서에서 뺐습니다${known.length ? ' · 나머지는' : ''}`
        : '모든 종목이'}${known.length || !recorded.length ? ` +${state.short.rule.takePct}% / −${state.short.rule.stopPct}% 안에 있습니다` : ''}${
        near && Number.isFinite(near.d)
          ? ` · ${store.meta(near.r.code).name} 이 ${near.side}까지 ${(near.d * 100).toFixed(1)}%p 남음` : ''}</div></div>`;
  }

  /*
   * 줄마다 수량·단가를 고쳐 넣고 그 줄만 기록할 수 있다. 이 함수는 시세가 들어올 때마다
   * (장중 7초, 보유 수량을 칠 때마다) 불리므로, 줄 구성이 같으면 표를 다시 만들지 않고
   * 숫자 칸만 고친다 — 다시 만들면 치던 값이 날아간다.
   */
  for (const c of Object.keys(shortDraft)) if (!acts.some((r) => r.code === c)) delete shortDraft[c];
  const tb = $('shortOrderTable').querySelector('tbody');
  const key = acts.map((r) => `${r.code}:${r.shares}:${r.signal}`).join(',');
  if (key !== shortOrderKey || !tb.children.length) {
    shortOrderKey = key;
    tb.innerHTML = acts.map(shortOrderRowHtml).join('')
      || '<tr><td colspan="7" class="dim l">익절선·손절선에 닿은 종목이 없습니다.</td></tr>';
    bindShortOrderInputs(tb);
  }
  syncShortOrderRows(acts);

  // 매도 쪽 요약은 지시서에서 고친 수량·단가를 따른다(표에 보이는 그대로)
  const sells = acts.map((r) => ({ r, t: shortSell({ base: r.base, ...shortOrderVals(r), costs: state.costs }) }));
  const sellAmt = sells.reduce((a, x) => a + x.t.amount, 0);
  const gain = sells.reduce((a, x) => a + x.t.gross, 0);
  const sellCost = sells.reduce((a, x) => a + x.t.cost, 0);
  const partial = sells.filter((x) => x.t.qty < x.r.shares).length;
  const sellNote = partial ? `${partial}종목 일부 · ${acts.length - partial}종목 전량` : `${acts.length}종목 전량`;
  /*
   * 평가금액 밑에 매입금액과 수익률을 붙인다. 평가금액만 있으면 '지금 얼마어치를
   * 들고 있다' 는 것만 알 뿐, 그게 딴 것인지 잃은 것인지가 안 보인다.
   *
   * 다만 두 금액은 엔진이 '둘 다 셀 수 있는 줄' 로만 맞춰 낸 값(bought/valued)이다.
   * 기준단가를 아직 안 적은 종목이 있으면 평가금액 합계(total)와 셈의 범위가
   * 달라지므로, 그럴 때는 몇 종목으로 낸 수익률인지 밝힌다.
   */
  const plAmt = res.valued - res.bought;
  const plCls = plAmt > 0 ? 'pos' : plAmt < 0 ? 'neg' : 'dim';
  const some = res.pairs > 0 && res.pairs < res.rows.length ? ` <span class="dim">(${res.pairs}종목 기준)</span>` : '';
  /*
   * 두 줄로 나눈다. 폰에서 이 칸은 150px 남짓이라 한 줄에 몰면 '원)' 한 글자만
   * 다음 줄로 떨어져 금액이 두 동강 난 것처럼 보인다. 같은 이유로 평가손익
   * 금액은 줄에 적지 않고 짚었을 때 뜨게 둔다 — 수익률이 이미 그 말을 한다.
   */
  const buyLine = res.bought > 0
    ? `<div class="d" title="매입금액 ${won(res.bought)}원">매입 ${wonShort(res.bought)}${some}</div>`
      + `<div class="d"><span class="${plCls}"`
      + ` title="평가손익 ${plAmt >= 0 ? '+' : ''}${won(plAmt)}원 (평가 ${won(res.valued)}원 − 매입 ${won(res.bought)}원)">`
      + `${signPct(res.totalRet)}</span></div>`
    : '<div class="d">기준단가를 적으면 매입금액·수익률이 나옵니다</div>';

  $('shortSummary').innerHTML = [
    { k: '총 평가금액', v: wonShort(res.total), t: won(res.total) + '원', d: `${res.rows.length}종목`, x: buyLine },
    { k: '매도 금액', v: wonShort(sellAmt), t: won(sellAmt) + '원', d: sellNote },
    { k: '기준단가 대비 손익', v: (gain >= 0 ? '+' : '') + wonShort(gain), t: won(gain) + '원', d: '매도 대상만 · 비용 제외' },
    { k: '예상 거래비용', v: wonShort(sellCost), t: won(sellCost) + '원', d: '세금·수수료·슬리피지 포함' },
  ].map((c) => `<div class="metric"><div class="k">${c.k}</div>` +
    `<div class="v"${c.t ? ` title="${c.t}"` : ''}>${c.v}</div><div class="d">${c.d}</div>${c.x || ''}</div>`).join('');
}

function shortOrderText() {
  const res = currentShortOrders();
  const lines = [`[도깨비 한국 주식] ${new Date().toLocaleString('ko-KR')}`,
    `기준 +${state.short.rule.takePct}% 익절 / −${state.short.rule.stopPct}% 손절 · 전량 매도`, ''];
  const acts = res.rows.filter((r) => r.qty > 0);
  if (!acts.length) lines.push('매도 신호 없음');
  let cost = 0;
  for (const r of acts) {
    // 지시서에서 고친 수량·단가가 있으면 그 값으로 (화면에 보이는 그대로)
    const v = shortOrderVals(r);
    const t = shortSell({ base: r.base, price: v.price, qty: v.qty, costs: state.costs });
    cost += t.cost;
    lines.push(`매도(${r.signal === 'take' ? '익절' : '손절'})  ${store.meta(r.code).name}(${r.code})  `
      + `${t.qty.toLocaleString()}주${t.qty === r.shares ? '(전량)' : ` / 보유 ${r.shares.toLocaleString()}주`}  @${won(t.price)}원  = ${won(t.amount)}원  `
      + `(기준 ${won(r.base)}원, ${t.ret >= 0 ? '+' : ''}${((t.ret || 0) * 100).toFixed(2)}%)`);
  }
  lines.push('', `예상 거래비용 ${won(cost)}원`);
  return lines.join('\n');
}

/* ────────────────────────────── 거래량 정보 ────────────────────────────── */
/*
 * 저장소에 받아 둔 일별 시세에서 뽑아 둔 순위 파일(data/volume.json)을 그대로
 * 보여 준다. 300개 시세 파일을 브라우저에서 따로 받게 하면 탭을 열 때마다
 * 300번을 부르므로, 갱신 때 한 번 만들어 둔 파일 하나만 받는다.
 *
 * KRX 정보데이터시스템을 직접 부르지는 않는다 — 그래서 '유니버스 종목만',
 * '기준일의 그날 최종 거래량' 이라는 두 한계가 있고, 화면이 그 사실을 밝힌다.
 */
let volumeData = null;
let volumeFailed = false;

/**
 * 외국인 칸 — 그날 순매수 금액을 굵게, 그날의 외국인 보유율을 흐리게.
 *
 * 금액을 앞에 세우는 것은 순위의 기준이 그것이기 때문이다(주수만으로는 종목끼리
 * 견줄 수 없다). 주수·기관·개인·20일 누적은 짚으면 뜬다 — 칸 하나에 다 적으면
 * 폰에서 읽을 수 없다.
 *
 * 값이 없으면 0 원이 아니라 '-' 다. 0 은 '사지도 팔지도 않았다' 는 뜻이다.
 */
function frCell(r, sortBy) {
  /*
   * 줄을 세운 기준이 되는 값을 보여 준다. 5일·20일 누적으로 세워 놓고 당일치를
   * 적으면, 왜 이 차례인지 알 수 없는 표가 된다.
   */
  const key = { frd5: 'fnbValue5', frd10: 'fnbValue10' }[sortBy] || 'fnbValue';
  const v = r[key];
  if (v === undefined || v === null) {
    return `<span class="dim" title="${key === 'fnbValue' ? '이 종목은 투자자별 자료가 오지 않았습니다'
      : '아직 그 기간만큼 쌓이지 않았습니다'}">-</span>`;
  }
  const cls = v > 0 ? 'pos' : v < 0 ? 'neg' : 'dim';
  const sign = (x) => (x >= 0 ? '+' : '');
  const tip = [
    key === 'fnbValue' ? null : `${key === 'fnbValue5' ? '5일' : '10일'} 누적 ${sign(v)}${won(v)}원 (어림)`,
    `당일 순매수 ${sign(r.fnb)}${won(r.fnb)}주 · ${sign(r.fnbValue)}${won(r.fnbValue)}원`,
    r.fnb5 === null || r.fnb5 === undefined ? null : `5일 누적 ${sign(r.fnb5)}${won(r.fnb5)}주`,
    r.fnb10 === null || r.fnb10 === undefined ? null : `10일 누적 ${sign(r.fnb10)}${won(r.fnb10)}주`,
    r.organ === null || r.organ === undefined ? null : `기관 ${sign(r.organ)}${won(r.organ)}주`,
    r.indiv === null || r.indiv === undefined ? null : `개인 ${sign(r.indiv)}${won(r.indiv)}주`,
    r.forgn === null || r.forgn === undefined ? null : `외국인 보유율 ${r.forgn}%`,
  ].filter(Boolean).join(' · ');
  return `<span class="${cls}" title="${tip}">${sign(v)}${wonShort(v)}</span>`
    + `<div class="dim" style="font-size:11px">${r.forgn === null || r.forgn === undefined ? '' : r.forgn.toFixed(1) + '%'}</div>`;
}

async function renderVolume() {
  const tb = $('volTable') && $('volTable').querySelector('tbody');
  if (!tb) return;

  if (!volumeData && !volumeFailed) {
    $('volNote').textContent = '불러오는 중…';
    try {
      const res = await fetch('./data/volume.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error(`서버 응답 ${res.status}`);
      volumeData = await res.json();
    } catch (e) {
      // 단일 파일(standalone)로 열면 ./data 를 못 받는다. 빌드가 심어 둔 것을 쓴다.
      volumeData = globalThis.__DOKKAEBI_VOLUME__ || null;
      volumeFailed = !volumeData;
      if (!volumeData) console.warn('[거래량] 순위 파일을 읽지 못했습니다', e);
    }
  }
  if (!volumeData) {
    $('volAsOf').textContent = '';
    $('volNote').textContent = '';
    tb.innerHTML = '<tr><td colspan="9" class="dim l">거래량 자료를 불러오지 못했습니다 — 배포된 주소가 아니면 이 파일이 없습니다.</td></tr>';
    return;
  }

  const { date, stocks, basePeriod } = volumeData;
  /*
   * 기준일이 오래되었으면 그렇다고 말한다. 이 순위는 시세를 받을 때 같이 만드는
   * 파일이라, 수집이 멈추면 화면은 아무 일 없다는 얼굴로 며칠 전 순위를 보여 준다
   * (실제로 그렇게 일주일 묵은 순위를 띄운 적이 있다). 주말·연휴로 사흘쯤 비는 것은
   * 정상이므로 이레가 넘을 때만 알린다.
   */
  const days = Math.floor((Date.now() - new Date(date + 'T00:00:00+09:00').getTime()) / 864e5);
  $('volAsOf').innerHTML = `기준일 ${date} 종가 · ${stocks.length}종목`
    + (days >= 7 ? ` <span class="neg">· ${days}일 지난 자료입니다 (시세 갱신 확인)</span>` : '');

  const sortBy = $('volSort').value;
  const n = Number($('volCount').value) || 0;
  /*
   * 값이 없는 종목(평소 대비를 낼 수 없거나 등락률을 모르는 경우)은 그 기준으로
   * 줄을 세울 때 맨 뒤로 보낸다. 0 으로 치면 '가장 적게 오른 종목' 인 양 끼어든다.
   */
  const key = {
    volume: (r) => r.volume,
    value: (r) => r.value,
    ratio: (r) => (r.volRatio === null ? -Infinity : r.volRatio),
    gain: (r) => (r.ratio === null ? -Infinity : r.ratio),
    loss: (r) => (r.ratio === null ? -Infinity : -r.ratio),
    /*
     * 외국인 순매수. 금액으로 줄을 세운다 — 주수만으로는 1,000원짜리 10만 주와
     * 30만원짜리 10만 주가 같은 자리에 선다. 값이 없는 종목은 0 이 아니라 맨
     * 뒤다. 0 으로 치면 '사지도 팔지도 않았다' 는 종목들 사이에 끼어든다.
     */
    frd1: (r) => (r.fnbValue === undefined || r.fnbValue === null ? -Infinity : r.fnbValue),
    frd5: (r) => (r.fnbValue5 === undefined || r.fnbValue5 === null ? -Infinity : r.fnbValue5),
    frd10: (r) => (r.fnbValue10 === undefined || r.fnbValue10 === null ? -Infinity : r.fnbValue10),
    frs1: (r) => (r.fnbValue === undefined || r.fnbValue === null ? -Infinity : -r.fnbValue),
  }[sortBy] || ((r) => r.volume);
  const rows = stocks.slice().sort((a, b) => key(b) - key(a));
  const shown = n > 0 ? rows.slice(0, n) : rows;

  const label = {
    volume: '거래량', value: '거래대금', ratio: '평소 대비 배수',
    gain: '상승률', loss: '하락률',
    frd1: '외국인 순매수(당일)', frd5: '외국인 순매수(5일 누적)',
    frd10: '외국인 순매수(10일 누적)', frs1: '외국인 순매도(당일)',
  }[sortBy];
  /*
   * 투자자별 자료는 시세를 새로 받은 뒤에야 붙는다. 아직 없는 것을 '0원' 으로
   * 보여 주면 외국인이 아무것도 안 한 날처럼 읽히므로, 없다고 말한다.
   */
  const fr = Number(volumeData.withForeign || 0);
  /*
   * 투자자별 순매수는 보통 시세와 같은 날 것이지만, 장 마감 직후에 받으면 아직
   * 안 올라와 하루 물러설 때가 있다. 그럴 때는 밝힌다 — 어제 것을 오늘 것인 양
   * 보여 주면 오늘 무슨 일이 있었는지 알아보러 온 사람을 속이는 셈이다.
   */
  const fd = volumeData.foreignDate;
  /*
   * 누적으로 줄을 세웠는데 그만큼 쌓이지 않았으면 빈 표를 내놓는 대신 말해 준다.
   * 네이버가 한 번에 주는 것은 열흘치뿐이라 20일 누적은 열흘쯤 지나야 찬다.
   */
  const spanKey = { frd5: 'fnb5', frd10: 'fnb10' }[sortBy];
  const spanHave = spanKey ? stocks.filter((r) => r[spanKey] !== null && r[spanKey] !== undefined).length : null;
  const frNote = fr === 0
    ? ' · 외국인 순매수는 아직 없습니다 (다음 시세 갱신부터)'
    : (fd && fd !== date ? ` · 외국인 순매수는 ${fd} 기준입니다` : '')
      + (fr < stocks.length ? ` · 외국인 순매수는 ${fr}종목만 있습니다` : '')
      + (spanHave === 0 ? ' · 누적이 아직 그만큼 쌓이지 않았습니다 (날마다 이어 붙입니다)'
        : spanHave !== null && spanHave < fr ? ` · 누적은 ${spanHave}종목만 있습니다` : '');
  $('volTable').dataset.sort = sortBy;
  $('volNote').textContent = `${label} 순 · ${shown.length}종목 표시`
    + ` · 평소 대비는 직전 ${basePeriod}거래일 중앙값 기준${frNote}`;

  tb.innerHTML = shown.map((r, i) => {
    const cls = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : 'dim');
    const day = r.ratio === null
      ? '<span class="dim">-</span>'
      : `<span class="${cls(r.ratio)}">${r.ratio >= 0 ? '+' : ''}${(r.ratio * 100).toFixed(2)}%</span>`;
    // 평소의 두 배가 넘으면 눈에 띄게 — 이 표를 보는 이유가 대개 그것이다
    const vr = r.volRatio === null
      ? '<span class="dim" title="거래정지가 잦아 기준을 낼 수 없습니다">-</span>'
      : `<span class="${r.volRatio >= 2 ? 'pos' : r.volRatio <= 0.5 ? 'dim' : ''}"`
        + ` title="평소(중앙값) ${won(r.volBase)}주">${r.volRatio.toFixed(1)}배</span>`;
    return `<tr>
      <td class="num dim">${i + 1}</td>
      <td class="l"><b>${r.name}</b> <span class="dim num vcode" style="font-size:11.5px">${r.code}</span>${
        r.sector ? ` <span class="dim vsec" style="font-size:11.5px">${r.sector}</span>` : ''}</td>
      <td class="l dim vmkt">${r.market}</td>
      <td class="num vpx">${won(r.close)}</td>
      <td class="num">${day}</td>
      <td class="num">${won(r.volume)}</td>
      <td class="num">${vr}</td>
      <td class="num dim vval">${wonShort(r.value)}</td>
      <td class="num vfr">${frCell(r, sortBy)}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="9" class="dim l">보여 줄 종목이 없습니다.</td></tr>';
}

/* ─────────────────── 코스피·코스닥 (/api/index) ─────────────────── */
/*
 * 머리글 가운데에 띄운다. 장중(개장 5분 전 ~ 마감 10분 뒤, shouldPoll)에는 1분마다,
 * 그 밖에는 10분마다 다시 받는다 — 장 밖에서는 값이 바뀌지 않지만, 창을 띄워 둔 채
 * 아침을 맞으면 개장을 따라잡아야 한다. 창이 가려져 있는 동안은 받지 않고, 다시
 * 보이면 곧바로 받는다. 받지 못하면(단일 파일로 열었을 때 등) 칸을 통째로 숨긴다 —
 * 어제 값을 오늘 값처럼 남겨 두지 않는다.
 */
let idxTimer = null;

function renderIndices(list) {
  const box = $('mktIdx');
  if (!list || !list.length) { box.hidden = true; box.innerHTML = ''; return; }
  const f2 = (v) => v.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  box.innerHTML = list.map((x) => {
    const cls = x.change > 0 ? 'up' : x.change < 0 ? 'down' : 'flat';
    const arrow = x.change > 0 ? '▲' : x.change < 0 ? '▼' : '';
    const chg = x.change === null ? '' : `${arrow}${f2(Math.abs(x.change))}`;
    const pctTxt = x.ratio === null ? '' : ` ${x.ratio > 0 ? '+' : ''}${x.ratio.toFixed(2)}%`;
    const closed = x.marketStatus && x.marketStatus !== 'OPEN';
    const pre = x.marketStatus === 'PREOPEN';
    // 나라마다 현지 시각으로 온다 — 모두 한국 시각으로 바꿔 적는다
    const ms = Date.parse(x.at || '');
    const at = Number.isFinite(ms) ? `한국 ${new Date(ms + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ')} 기준` : '';
    const tip = [x.name, at, x.delay ? `${x.delay}분 지연 시세` : '', pre ? '개장 전' : closed ? '장 마감' : ''].filter(Boolean).join(' · ');
    return `<span class="ix" title="${tip}">`
      + `<span class="r1"><span class="n">${x.name}</span><span class="p">${f2(x.price)}</span></span>`
      + `<span class="c ${cls}">${chg}${pctTxt}${closed ? `<span class="s">${pre ? '개장 전' : '마감'}</span>` : ''}</span></span>`;
  }).join('');
  box.hidden = false;
}

async function loadIndices() {
  clearTimeout(idxTimer);
  if (document.hidden) return;   // 다시 보일 때 visibilitychange 가 부른다
  let worldOpen = false;         // 나스닥은 한국 밤에 열린다 — 그때도 1분마다
  try {
    const res = await fetch('./api/index', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`서버 응답 ${res.status}`);
    const list = (await res.json()).indices || [];
    worldOpen = list.some((x) => x.world && x.marketStatus === 'OPEN');
    renderIndices(list);
  } catch (e) {
    renderIndices(null);
  } finally {
    idxTimer = setTimeout(loadIndices, shouldPoll() || worldOpen ? 60 * 1000 : 10 * 60 * 1000);
  }
}

function setupIndices() {
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadIndices(); });
  loadIndices();
}

/* ─────────────────── 환율·금시세 (/api/fxgold) ─────────────────── */
/*
 * 환율은 무역보험공사 화면의 원천(연합인포맥스 · KEB하나은행 고시)에서, 금은
 * 네이버 증권의 '국제 금'(COMEX 금 선물)에서 온다. 둘 다 브라우저에서 바로 부르면 CORS
 * 에 막혀 워커(/api/fxgold)가 대신 받는다. 워커가 1분 캐시를 두므로 여기서도 1분
 * 넘게 자주 부르지 않는다.
 *
 * 탭이 보이는 동안만 다시 받는다. 다른 탭에 있거나 창을 내려 두었을 때 원천을
 * 부를 까닭이 없다.
 */
const FX_REFRESH_MS = 60 * 1000;
/** 원천이 준 글자(오류 문구 등)를 그대로 innerHTML 에 넣지 않는다 */
const escapeHtml = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let fxTimer = null;
let fxLoading = false;

const fxShown = () => !$('tab-fx').classList.contains('hide') && !document.hidden;

/*
 * 국제 금 1년치 종가 그래프. 하루에 한 번 바뀌는 값이라 1분마다 다시 받지 않는다 —
 * 탭을 처음 열 때 받고, 한 시간이 지났으면 다시 받는다(워커도 엣지에 한 시간 둔다).
 * 그림은 탭이 보일 때만 그린다(숨은 칸은 폭이 0 이라 그림이 찌그러진 채 박힌다).
 */
const GOLD_HIST_TTL = 60 * 60 * 1000;
let goldHist = null;          // { rows, partial, at }
let goldHistError = null;
let goldHistLoading = false;

async function loadGoldHistory(force = false) {
  if (goldHistLoading) return;
  if (!force && goldHist && Date.now() - goldHist.at < GOLD_HIST_TTL) { drawGoldHistory(); return; }
  goldHistLoading = true;
  try {
    const res = await fetch('./api/gold-history', { cache: force ? 'reload' : 'no-cache' });
    if (!res.ok) throw new Error(`서버 응답 ${res.status}`);
    const j = await res.json();
    if (!Array.isArray(j.rows) || !j.rows.length) throw new Error('종가가 비어 있습니다');
    goldHist = { rows: j.rows, partial: !!j.partial, at: Date.now() };
    goldHistError = null;
  } catch (e) {
    goldHistError = `1년 종가를 받지 못했습니다 (${e.message})`;
  } finally {
    goldHistLoading = false;
    drawGoldHistory();
  }
}

function drawGoldHistory() {
  if (!fxShown()) return;
  const host = $('goldHistChart');
  if (!goldHist) {
    host.innerHTML = '';
    $('goldHistSum').textContent = goldHistError || '받는 중…';
    return;
  }
  const rows = goldHist.rows;
  const usd0 = (v) => Math.round(v).toLocaleString('ko-KR');
  const usd2f = (v) => v.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  let hi = rows[0], lo = rows[0];
  for (const r of rows) { if (r.close > hi.close) hi = r; if (r.close < lo.close) lo = r; }
  const first = rows[0], last = rows[rows.length - 1];
  const chg = last.close - first.close;
  const pctv = (chg / first.close) * 100;
  const cls = chg > 0 ? 'pos' : chg < 0 ? 'neg' : '';
  $('goldHistSum').innerHTML = `${first.date} ~ ${last.date} · ${rows.length}거래일`
    + ` · 최고 <b>${usd2f(hi.close)}</b> (${hi.date}) · 최저 <b>${usd2f(lo.close)}</b> (${lo.date})`
    + ` · 기간 등락 <span class="${cls}">${chg > 0 ? '▲' : chg < 0 ? '▼' : ''} ${usd2f(Math.abs(chg))} (${pctv > 0 ? '+' : ''}${pctv.toFixed(2)}%)</span>`
    + (goldHist.partial ? ' · <span class="fx-note">일부 기간만 받았습니다</span>' : '');
  lineChart(host, {
    dates: rows.map((r) => r.date),
    format: usd0,
    tipFormat: (v) => usd2f(v) + ' USD',
    height: window.innerWidth < 560 ? 220 : 280,
    series: [{ name: '국제 금 종가', color: '#c99a06', values: rows.map((r) => r.close), width: 2 }],
  });
}

function setupFxGold() {
  let resizeT = null;
  window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(drawGoldHistory, 200); });
  $('fxRefresh').addEventListener('click', () => loadFxGold(true));
  document.addEventListener('visibilitychange', () => { if (fxShown()) loadFxGold(); });
}

/** 원화 환율은 소수 둘째 자리까지 */
function fxNum(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '-';
  const d = 2;
  return v.toLocaleString('ko-KR', { minimumFractionDigits: d, maximumFractionDigits: d });
}
const usd2 = (v) => (v === null || v === undefined || !Number.isFinite(v)) ? '-'
  : v.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function fxSigned(v, fmt) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '<span class="dim">-</span>';
  const cls = v > 0 ? 'pos' : v < 0 ? 'neg' : 'dim';
  const arrow = v > 0 ? '▲ ' : v < 0 ? '▼ ' : '';
  return `<span class="${cls}">${arrow}${fmt(Math.abs(v))}</span>`;
}
const fxPct = (v) => (v === null || v === undefined || !Number.isFinite(v)) ? '<span class="dim">-</span>'
  : `<span class="${v > 0 ? 'pos' : v < 0 ? 'neg' : 'dim'}">${v > 0 ? '+' : ''}${v.toFixed(2)}%</span>`;
/** '2026-09-28T13:53:03+09:00' → '2026-09-28 13:53' (한국 시각 그대로) */
const kstText = (iso) => (iso ? String(iso).slice(0, 16).replace('T', ' ') : '-');

async function loadFxGold(force = false) {
  clearTimeout(fxTimer);
  if (fxLoading) return;
  fxLoading = true;
  if (force) $('fxAsOf').textContent = '받는 중…';
  try {
    const res = await fetch('./api/fxgold', { cache: force ? 'reload' : 'no-cache' });
    if (!res.ok) throw new Error(`서버 응답 ${res.status}`);
    renderFxGold(await res.json());
  } catch (e) {
    // 단일 파일로 열었거나 워커가 없는 곳 — 받을 길이 없다고 말한다
    renderFxGold({
      fx: { error: `환율을 받지 못했습니다 (${e.message}) — 배포된 주소에서만 됩니다.` },
      gold: { error: '금시세를 받지 못했습니다 — 배포된 주소에서만 됩니다.' },
    });
  } finally {
    fxLoading = false;
    if (fxShown()) fxTimer = setTimeout(() => { if (fxShown()) loadFxGold(); }, FX_REFRESH_MS);
  }
}

function renderFxGold(data) {
  const fx = (data && data.fx) || {};
  const gold = (data && data.gold) || {};

  /* ── 환율 ── */
  noteUsdKrw(fx);
  const tb = $('fxTable').querySelector('tbody');
  if (!fx.rows || !fx.rows.length) {
    $('fxAsOf').textContent = '';
    tb.innerHTML = `<tr><td colspan="8" class="neg l" style="font-weight:500">${escapeHtml(fx.error || '환율을 받지 못했습니다')}</td></tr>`;
  } else {
    /*
     * 제목 옆 시각은 오래되지 않은 줄 가운데 가장 늦은 고시로 적는다.
     */
    const live = fx.rows.filter((r) => !r.stale);
    const latest = live.reduce((a, r) => (!a || (r.at && r.at > a.at) ? r : a), null);
    $('fxAsOf').textContent = latest
      ? `${kstText(latest.at)} 고시${latest.round ? ` · ${latest.round}회차` : ''}`
      : '';
    tb.innerHTML = fx.rows.map((r) => {
      const n = (v) => fxNum(v);
      const stale = r.stale
        ? `<div class="fx-note" title="원천 자료가 이 시각 이후 갱신되지 않았습니다">${kstText(r.at).slice(0, 10)} 고시 · 오래된 값</div>`
        : '';
      const tip = [
        `${r.name} (${r.unit} 기준)`,
        r.open ? `시가 ${n(r.open)} · 고가 ${n(r.high)} · 저가 ${n(r.low)}` : null,
        r.cashBuy ? `현찰 살 때 ${n(r.cashBuy)} · 팔 때 ${n(r.cashSell)}` : null,
        r.sendRate ? `송금 보낼 때 ${n(r.sendRate)} · 받을 때 ${n(r.receiveRate)}` : null,
        `고시 ${kstText(r.at)}`,
      ].filter(Boolean).join('\n');
      return `<tr${r.stale ? ' class="stale"' : ''} title="${escapeHtml(tip)}">`
        + `<td class="l"><b>${r.pair}</b><div class="dim" style="font-size:11px">${r.name} · ${r.unit}</div>${stale}</td>`
        + `<td><b>${n(r.base)}</b></td>`
        + `<td>${fxSigned(r.change, n)}<span class="fx-sub fxr2">${fxPct(r.ratio)}</span></td>`
        + `<td class="fxr">${fxPct(r.ratio)}</td>`
        + ['cashBuy', 'cashSell', 'sendRate', 'receiveRate']
          .map((k) => `<td class="fxx">${r[k] ? n(r[k]) : '<span class="dim">-</span>'}</td>`).join('')
        + '</tr>';
    }).join('');
  }

  /* ── 국제 금 (네이버) ── */
  if (!gold.price) {
    $('goldAsOf').textContent = '';
    $('goldStd').innerHTML = `<div class="metric" style="grid-column:1/-1"><div class="k">국제 금</div>`
      + `<div class="d neg" style="font-size:13px;font-weight:500;margin-top:4px">${escapeHtml(gold.error || '금 시세를 받지 못했습니다')}</div></div>`;
    $('goldDaily').querySelector('tbody').innerHTML = '<tr><td colspan="4" class="dim l">-</td></tr>';
    return;
  }
  const tag = [gold.exchange, gold.contract, gold.delay].filter(Boolean).join(' · ');
  $('goldAsOf').innerHTML = `${kstText(gold.at)} 기준${tag ? ' · ' + escapeHtml(tag) : ''}`
    + (gold.trading ? '' : ' · 장 마감')
    + (gold.stale ? ' <span class="fx-note">· 오래된 시세입니다</span>' : '');
  // 범위는 두 값이라 한 줄에 두면 폰에서 잘린다 — 작은 글씨로 두 줄에 적는다
  const rng = (a, b) => (a && b ? `<span class="rng">${usd2(a)} ~<br>${usd2(b)}</span>` : '-');
  $('goldStd').innerHTML = [
    { k: `${escapeHtml(gold.name)} (${escapeHtml(gold.unit)})`, hl: true, v: usd2(gold.price),
      d: `전일 대비 ${fxSigned(gold.change, usd2)} ${gold.ratio === null ? '' : fxPct(gold.ratio)}` },
    { k: '전일 종가', v: usd2(gold.prevClose), d: gold.open ? `시가 ${usd2(gold.open)}` : '' },
    { k: '오늘 저가 ~ 고가', v: rng(gold.low, gold.high), d: '' },
    { k: '52주 최저 ~ 최고', v: rng(gold.low52, gold.high52), d: '' },
  ].map((c) => `<div class="metric${c.hl ? ' hl' : ''}"><div class="k">${c.k}</div>`
    + `<div class="v">${c.v}</div><div class="d">${c.d}</div></div>`).join('');

  const dt = $('goldDaily').querySelector('tbody');
  const daily = gold.daily || [];
  dt.innerHTML = daily.length
    ? daily.map((r) => `<tr><td class="l">${r.date}</td><td><b>${usd2(r.close)}</b></td>`
      + `<td>${fxSigned(r.change, usd2)}</td><td>${fxPct(r.ratio)}</td></tr>`).join('')
    : `<tr><td colspan="4" class="dim l">${escapeHtml(gold.dailyError || '최근 종가를 받지 못했습니다')}</td></tr>`;
}

/* ─────────────────────────── 미국 주식 ─────────────────────────── */
/*
 * 보기만 하는 탭. 워커의 /api/us 가 네이버 해외주식 실시간 시세(정규장 + 시간외)를,
 * /api/us-search 가 이름·티커 검색을 대신 받아 준다(usstock.js).
 *
 * '지금 값' — 정규장이 열려 있으면 정규장, 아니면 열려 있는 시간외, 둘 다 닫혀 있으면
 * 더 늦게 거래된 쪽. 원화 환산도 그 값으로 한다(환율은 💱 탭과 같은 /api/fxgold).
 * 탭이 보이는 동안만 30초마다 다시 받는다.
 */
const US_REFRESH_MS = 30 * 1000;
const USD_TTL = 10 * 60 * 1000;
let usTimer = null;
let usLoading = false;
let usAgain = false;          // 받는 동안 목록이 바뀌었다 — 끝나면 한 번 더
let usQuotes = {};            // code → 시세
let usMissing = [];           // 원천이 모른다고 한 코드
let usError = null;
let usAsOf = null;
let usdKrw = null;            // { rate, at(고시 시각), got(받은 시각 ms) }

const usShown = () => !$('tab-us').classList.contains('hide') && !document.hidden;

function noteUsdKrw(fx) {
  const r = fx && Array.isArray(fx.rows) && fx.rows.find((x) => x.pair === 'USD/KRW' && !x.stale && x.base > 0);
  if (r) usdKrw = { rate: r.base, at: r.at, got: Date.now() };
}

/** ttl 0 이면 반드시 새로 받는다(매도를 기록할 때). 못 받으면 있던 값이 그대로 남는다 */
async function ensureUsdKrw(ttl = USD_TTL) {
  if (ttl > 0 && usdKrw && Date.now() - usdKrw.got < ttl) return;
  try {
    const res = await fetch('./api/fxgold', { cache: ttl > 0 ? 'no-cache' : 'reload' });
    if (res.ok) noteUsdKrw((await res.json()).fx);
  } catch { /* 환산만 빠진다 */ }
}

/** 정규장·시간외 가운데 지금 값 — 'reg' · 'over' */
function usNowSide(q) {
  if (!q) return null;
  if (q.marketStatus === 'OPEN' || !q.over) return 'reg';
  if (q.over.open) return 'over';
  const t = (iso) => Date.parse(iso || '') || 0;
  return t(q.over.at) > t(q.at) ? 'over' : 'reg';
}

/** '2026-12-17T16:00:00-05:00' → '뉴욕 12-17 16:00 · 한국 12-18 06:00' */
function usTimeText(iso) {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const ny = String(iso).slice(5, 16).replace('T', ' ');
  const kr = new Date(ms + 9 * 3600e3).toISOString().slice(5, 16).replace('T', ' ');
  return `<span class="us-ny">뉴욕 ${ny} · </span>한국 ${kr}`;
}

async function loadUs(force = false) {
  clearTimeout(usTimer);
  const codes = state.usStocks.map((x) => x.code);
  if (!codes.length) { usQuotes = {}; usMissing = []; usError = null; renderUs(); return; }
  /*
   * 받는 도중에 목록이 바뀔 수 있다(종목을 담았거나, 화면이 뜬 뒤에 계정
   * 목록이 들어왔다). 그냥 지나치면 새 종목은 다음 차례(30초 뒤)까지 '받는 중…' 이다.
   */
  if (usLoading) { usAgain = true; return; }
  usLoading = true;
  if (force) $('usAsOf').textContent = '받는 중…';
  try {
    const [res] = await Promise.all([
      fetch(`./api/us?codes=${codes.map(encodeURIComponent).join(',')}`, { cache: force ? 'reload' : 'no-cache' }),
      ensureUsdKrw(),
    ]);
    if (!res.ok) throw new Error(`서버 응답 ${res.status}`);
    const j = await res.json();
    usQuotes = j.quotes || {};
    usMissing = Array.isArray(j.missing) ? j.missing : [];
    usAsOf = j.asOf || null;
    usError = null;
    // 원천의 이름이 더 정확하다 — 저장된 이름을 맞춰 둔다(검색 없이 코드로 넣은 경우)
    let renamed = false;
    for (const x of state.usStocks) {
      const q = usQuotes[x.code];
      if (q && q.name && q.name !== x.name) { x.name = q.name; renamed = true; }
    }
    if (renamed) saveState();
  } catch (e) {
    // 워커가 없는 곳(단일 파일·로컬)이면 404 나 네트워크 오류다. 그 밖에는 원천 쪽 문제라 곧 다시 받는다.
    const local = /404|fetch|network/i.test(e.message);
    usError = `시세를 받지 못했습니다 (${e.message}) — ${local ? '배포된 주소에서만 됩니다.' : '잠시 뒤 다시 받습니다.'}`;
  } finally {
    usLoading = false;
    if (usAgain) { usAgain = false; loadUs(force); return; }
    renderUs();
    if (usShown()) usTimer = setTimeout(() => { if (usShown()) loadUs(); }, US_REFRESH_MS);
  }
}

function renderUs() {
  renderUsHold();
  const tb = $('usTable').querySelector('tbody');
  $('usAsOf').textContent = usAsOf ? `${kstText(new Date(Date.parse(usAsOf) + 9 * 3600e3).toISOString())} 받음` : '';
  if (!state.usStocks.length) {
    tb.innerHTML = '<tr><td colspan="5" class="dim l">종목을 추가하세요. 이름(엔비디아)이나 티커(NVDA)로 찾습니다.</td></tr>';
    return;
  }
  const sub = (t) => `<span class="fx-sub dim">${t}</span>`;
  tb.innerHTML = (usError ? `<tr><td colspan="5" class="neg l" style="font-weight:500">${escapeHtml(usError)}</td></tr>` : '')
    + state.usStocks.map((x) => {
      const q = usQuotes[x.code];
      const del = `<td><button class="btn ghost sm us-del" data-c="${escapeHtml(x.code)}" type="button" title="목록에서 빼기">✕</button></td>`;
      const head = (sym, ex, krwM = '') => `<td class="l"><b>${escapeHtml(x.name)}</b>`
        + `<span class="fx-sub dim">${escapeHtml(sym)}${ex ? `<span class="us-ex"> · ${escapeHtml(ex)}</span>` : ''}</span>${krwM}</td>`;
      if (!q) {
        const why = usMissing.includes(x.code) ? '원천에 없는 코드입니다' : (usError ? '-' : '받는 중…');
        return `<tr>${head(x.code, '')}<td colspan="2" class="dim l">${why}</td><td class="usk"></td>${del}</tr>`;
      }
      const side = usNowSide(q);
      const now = '<span class="us-now">지금</span>';
      const reg = `<b>${usd2(q.price)}</b>${side === 'reg' ? now : ''}`
        + sub(`${fxSigned(q.change, usd2)} ${fxPct(q.ratio)}`)
        + sub(`${q.marketStatus === 'OPEN' ? '장중' : '종가'} · ${usTimeText(q.at)}`);
      const o = q.over;
      const over = o
        ? `<span class="us-ses">${escapeHtml(o.sessionName)}</span><b>${usd2(o.price)}</b>${side === 'over' ? now : ''}`
          + sub(`${fxSigned(o.change, usd2)} ${fxPct(o.ratio)}`)
          + sub(`${o.open ? '거래 중' : '마감'} · ${usTimeText(o.at)}`)
        : '<span class="dim">-</span>';
      const px = side === 'over' ? o.price : q.price;
      const hasKrw = usdKrw && q.currency === 'USD';
      const krwV = hasKrw ? `${won(Math.round(px * usdKrw.rate))}원` : '';
      const krw = hasKrw ? `<b>${krwV}</b>` + sub(`1달러 ${fxNum(usdKrw.rate)}원`) : '<span class="dim">-</span>';
      const krwM = hasKrw ? `<span class="fx-sub us-krw-m">≈ <b>${krwV}</b></span>` : '';
      return `<tr>${head(q.symbol, q.exchangeName, krwM)}<td>${reg}</td><td>${over}</td><td class="usk">${krw}</td>${del}</tr>`;
    }).join('');
}

/* ── 미국 주식 보유 현황 · 매도 기록 ── */
/*
 * 한국 주식의 '현재 보유 현황' 과 같은 셈이다. 다른 점은 셋 — 값이 달러이고, 소수점 주식이
 * 있고, 파는 신호를 기다리지 않고 아무 때나 기록할 수 있다. 기록은 🧾 매매기록에
 * 원화로 들어간다. 환율은 **기록하는 순간** 다시 받아 그 값을 원장에 함께 적는다.
 */
const usd4 = (v) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const qtyText = (v) => (Number(v) || 0).toLocaleString('ko-KR', { maximumFractionDigits: 6 });
const signWon = (v) => `${v >= 0 ? '+' : '−'}${won(Math.abs(v))}`;
const upDown = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : 'dim');
let usHoldKey = '';
let usSellForm = null;           // 열려 있는 매도 기록 칸 { code, qty, price|null } — price null 이면 지금 값
let usRecording = false;

/** 지금 값과 그 바로 앞 종가 — { px, prev, tag } */
function usNow(code) {
  const q = usQuotes[code];
  const side = usNowSide(q);
  if (!side) return null;
  if (side === 'reg') return { px: q.price, prev: q.price - (q.change || 0), tag: q.marketStatus === 'OPEN' ? '정규장' : '정규장 종가' };
  // 애프터마켓은 오늘 장이 끝난 뒤라 '전일' 은 어제 종가고, 프리·데이마켓은 마지막 종가가 전일이다
  const after = /AFTER/.test(String(q.over.session || ''));
  return { px: q.over.price, prev: after ? q.price - (q.change || 0) : q.price, tag: q.over.sessionName };
}

/** 소수점까지 받는 입력칸. 치는 동안 쉼표를 넣지 않는다 */
function attachDecimalInput(el, decimals, onChange) {
  el.addEventListener('input', () => {
    let v = el.value.replace(/[^\d.]/g, '');
    const dot = v.indexOf('.');
    if (dot >= 0) v = v.slice(0, dot + 1) + v.slice(dot + 1).replace(/\./g, '').slice(0, decimals);
    v = v.replace(/^0+(?=\d)/, '');
    if (v !== el.value) el.value = v;
    onChange(Number(v) || 0);
  });
}

function usHoldRowHtml(x) {
  const c = escapeHtml(x.code);
  return `<tr data-c="${c}">
      <td class="l"><b>${escapeHtml(x.name)}</b> <span class="dim num" style="font-size:11.5px">${escapeHtml(x.code.split('.')[0])}</span></td>
      <td><input type="text" class="uh-qty num-in" inputmode="decimal" autocomplete="off" placeholder="0" style="width:88px" aria-label="${escapeHtml(x.name)} 보유 주수"></td>
      <td><input type="text" class="uh-base num-in" inputmode="decimal" autocomplete="off" placeholder="0" style="width:100px" aria-label="${escapeHtml(x.name)} 기준단가 달러"></td>
      <td class="num u-px">-</td>
      <td class="num u-day">-</td>
      <td class="num u-ret">-</td>
      <td class="num u-val">-</td>
      <td class="l u-sig">-</td>
      <td style="white-space:nowrap">
        <button class="btn sm uh-reset" type="button" title="기준단가를 지금 가격으로 맞춥니다">기준 재설정</button>
        <button class="btn sm uh-sell" type="button">매도 기록</button>
      </td>
    </tr>`;
}

function bindUsHold(tb) {
  tb.querySelectorAll('tr[data-c]').forEach((tr) => {
    const find = () => state.usStocks.find((x) => x.code === tr.dataset.c);
    const set = (field) => (v) => { const h = find(); if (h) { h[field] = v; saveState(); renderUsHold(); } };
    attachDecimalInput(tr.querySelector('.uh-qty'), 6, set('shares'));
    attachDecimalInput(tr.querySelector('.uh-base'), 4, set('base'));
    tr.querySelector('.uh-reset').addEventListener('click', () => {
      const now = usNow(tr.dataset.c);
      if (now) set('base')(now.px);
    });
    tr.querySelector('.uh-sell').addEventListener('click', () => {
      const h = find();
      if (!h) return;
      usSellForm = usSellForm && usSellForm.code === h.code ? null : { code: h.code, qty: h.shares, price: null };
      renderUsHold();
      if (usSellForm) { $('usSellQty').focus(); $('usSellBox').scrollIntoView({ block: 'nearest' }); }
    });
  });
}

/** 보유 현황을 지금 상태로. 종목 구성이 같으면 표를 다시 만들지 않는다 — 치던 값이 날아간다 */
function renderUsHold() {
  const list = state.usStocks;
  $('usHoldCard').classList.toggle('hide', !list.length);
  /*
   * 보유 종목은 로그인했을 때만 보여 준다. 로그인하지 않았으면 줄을 만들지도 않는다 —
   * 숨기기만 하면 로그아웃한 뒤에도 문서에 주수·기준단가가 남는다. 적어 둔 것은 지우지 않는다.
   */
  const signedIn = !!cloud.user;
  $('usHoldLogin').hidden = signedIn;
  $('usHoldBody').hidden = !signedIn;
  if (!signedIn) {
    usSellForm = null; usHoldKey = '';
    $('usHoldTable').querySelector('tbody').innerHTML = '';
    $('usHoldSummary').innerHTML = '';
    $('usSellNote').textContent = '';
    renderUsSell();
    return;
  }
  if (usSellForm && !list.some((x) => x.code === usSellForm.code)) usSellForm = null;
  const tb = $('usHoldTable').querySelector('tbody');
  const key = list.map((x) => `${x.code}:${x.name}`).join('|');
  if (key !== usHoldKey) {
    usHoldKey = key;
    tb.innerHTML = list.map(usHoldRowHtml).join('');
    bindUsHold(tb);
  }
  const focused = document.activeElement;
  const fee = $('usFee');
  if (fee !== focused) fee.value = String(state.usFeePct);
  const rate = usdKrw ? usdKrw.rate : 0;
  const take = (Number(state.short.rule.takePct) || 0) / 100, stop = (Number(state.short.rule.stopPct) || 0) / 100;
  let val = 0, bought = 0, valued = 0, pairs = 0, held = 0;
  for (const h of list) {
    const tr = tb.querySelector(`tr[data-c="${h.code}"]`);
    if (!tr) continue;
    const shares = h.shares || 0, base = h.base || 0;
    const qi = tr.querySelector('.uh-qty'), bi = tr.querySelector('.uh-base');
    if (qi !== focused) qi.value = shares ? String(shares) : '';
    if (bi !== focused) bi.value = base ? String(base) : '';
    const now = usNow(h.code);
    const px = now ? now.px : 0;
    const ret = base > 0 && px > 0 ? px / base - 1 : null;
    if (shares > 0) held++;
    val += shares * px;
    if (shares > 0 && ret !== null) { bought += shares * base; valued += shares * px; pairs++; }
    const cell = (c, html, title = '') => { const td = tr.querySelector(c); td.innerHTML = html; td.title = title; };
    const pctHtml = (r) => (r === null ? '<span class="dim">-</span>' : `<span class="${upDown(r)}">${r >= 0 ? '+' : ''}${(r * 100).toFixed(2)}%</span>`);
    cell('.u-px', px ? `$${usd4(px)}<span class="fx-sub dim">${escapeHtml(now.tag)}</span>` : '<span class="dim">-</span>');
    cell('.u-ret', pctHtml(ret), ret === null ? '기준단가나 현재가가 없어 계산할 수 없습니다' : `기준단가 $${usd4(base)} → 현재가 $${usd4(px)}`);
    cell('.u-val', !px ? '<span class="dim">-</span>'
      : `${rate ? won(shares * px * rate) + '원' : '-'}<span class="fx-sub dim">$${usd2(shares * px)}</span>`);
    const day = now && now.prev > 0 ? px / now.prev - 1 : null;
    cell('.u-day', pctHtml(day), day === null ? '' : `전일 종가 $${usd4(now.prev)} 대비`);
    // 한국 주식에 적어 둔 익절·손절선을 같이 쓴다
    const sig = ret === null ? null : take > 0 && ret >= take - 1e-12 ? 'take' : stop > 0 && ret <= -stop + 1e-12 ? 'stop' : null;
    cell('.u-sig', sig === 'take' ? '<span class="pill up">익절 매도</span>' : sig === 'stop' ? '<span class="pill down">손절 매도</span>'
      : `<span class="dim">${ret === null ? '-' : '보유'}</span>`, `기준 +${state.short.rule.takePct}% / −${state.short.rule.stopPct}% (한국 주식 탭의 규칙)`);
    const sell = tr.querySelector('.uh-sell');
    sell.disabled = !(shares > 0);
    sell.title = shares > 0 ? '판 수량·단가를 넣어 매매기록에 남깁니다' : '보유 주수를 먼저 넣으세요';
  }
  const pl = valued - bought;
  $('usHoldSummary').innerHTML = !held ? '' : [
    { k: '총 평가금액', v: rate ? wonShort(val * rate) : '-', d: `$${usd2(val)} · ${held}종목` },
    { k: '기준단가 대비 손익', v: pairs && rate ? `<span class="${upDown(pl)}">${pl >= 0 ? '+' : ''}${wonShort(pl * rate)}</span>` : '-',
      d: pairs ? `${pl >= 0 ? '+' : '−'}$${usd2(Math.abs(pl))} · ${signPct(valued / bought - 1)}${pairs < held ? ` (${pairs}종목 기준)` : ''}` : '기준단가를 적으면 나옵니다' },
    { k: '적용 환율', v: rate ? `${fxNum(rate)}원` : '-', d: rate ? `1달러 · ${kstText(usdKrw.at)} 고시` : '환율을 받지 못했습니다' },
  ].map((c) => `<div class="metric"><div class="k">${c.k}</div><div class="v">${c.v}</div><div class="d">${c.d}</div></div>`).join('');
  renderUsSell();
}

/** 매도 기록 칸의 지금 값과, 기록할 수 없으면 그 까닭 */
function usSellNow() {
  const h = usSellForm && state.usStocks.find((x) => x.code === usSellForm.code);
  if (!h) return null;
  const now = usNow(h.code);
  const price = usSellForm.price === null ? (now ? now.px : 0) : usSellForm.price;
  const qty = usSellForm.qty;
  const why = !(qty > 0) ? '매도 수량을 넣으세요'
    : qty > (h.shares || 0) + 1e-9 ? `보유 ${qtyText(h.shares)}주보다 많이 팔 수 없습니다`
      : !(price > 0) ? '매도 단가를 넣으세요'
        : !(h.base > 0) ? '위 표에 기준단가를 먼저 넣으세요 — 손익을 계산할 수 없습니다'
          : !usdKrw ? '환율을 받지 못해 원화로 적을 수 없습니다' : '';
  return { h, now, price, qty, why };
}

function renderUsSell() {
  const box = $('usSellBox');
  const s = usSellNow();
  box.hidden = !s;
  if (!s) return;
  const { h, now, price, qty, why } = s;
  const focused = document.activeElement;
  $('usSellName').textContent = `${h.name} 매도 기록`;
  if ($('usSellQty') !== focused) $('usSellQty').value = qty ? String(qty) : '';
  if ($('usSellPx') !== focused) $('usSellPx').value = price ? String(price) : '';
  $('usSellHold').textContent = `보유 ${qtyText(h.shares)}주`;
  $('usSellRef').textContent = now ? `현재가 $${usd4(now.px)} (${now.tag})` : '현재가를 받지 못했습니다';
  const rate = usdKrw ? usdKrw.rate : 0;
  const t = usSell({ base: h.base, price, qty, feePct: state.usFeePct, fx: rate });
  $('usSellSum').innerHTML = why && !(qty > 0 && price > 0 && rate && h.base > 0) ? ''
    : `매도금액 <b>${won(t.amount)}원</b> ($${usd2(t.usd)}) · 수익률 <b class="${upDown(t.ret)}">${signPct(t.ret)}</b>`
      + ` · 손익 ${signWon(t.gross)}원 − 비용 ${won(t.cost)}원 = 순손익 <b class="${upDown(t.net)}">${signWon(t.net)}원</b>`
      + `<br>지금 환율 1달러 ${fxNum(rate)}원 — 반영을 누르는 순간의 환율로 다시 계산합니다.`;
  $('usSellErr').textContent = why;
  $('usSellApply').disabled = !!why || usRecording;
}

/**
 * 매매기록에 적는다. 단가는 달러 그대로, 손익·비용은 원화로. 남은 것이 있으면 주수만 줄이고
 * (기준단가 그대로), 다 팔았으면 주수·기준단가를 비운다 — 시세는 계속 볼 수 있게 종목은 남긴다.
 */
async function applyUsSell() {
  if (usRecording) return;
  const first = usSellNow();
  if (!first || first.why) return;
  usRecording = true;
  renderUsSell();
  // 누른 순간 화면에 있던 수량·단가를 적는다. 환율을 받는 사이 시세가 바뀌어도 따라가지 않는다.
  const { qty, price } = first;
  const code = first.h.code;
  const note = (t, ms = 9000) => { $('usSellNote').textContent = t; setTimeout(() => { if ($('usSellNote').textContent === t) $('usSellNote').textContent = ''; }, ms); };
  try {
    await ensureUsdKrw(0);
    if (!usdKrw || Date.now() - usdKrw.got > USD_TTL) { note('지금 환율을 받지 못해 기록하지 않았습니다. 잠시 뒤 다시 눌러 주세요.'); return; }
    const h = state.usStocks.find((x) => x.code === code);
    if (!h || qty > (h.shares || 0) + 1e-9 || !(h.base > 0)) return;    // 그사이 표가 바뀌었다
    const fx = usdKrw.rate;
    const t = usSell({ base: h.base, price, qty, feePct: state.usFeePct, fx });
    state.shortLog.push({
      at: new Date().toISOString(), code: h.code, name: h.name,
      signal: t.ret >= 0 ? 'take' : 'stop', qty, base: h.base, price,
      ret: t.ret, gross: t.gross, cost: t.cost, net: t.net,
      cur: 'USD', fx, fxAt: usdKrw.at || null,
    });
    const left = Math.round(((h.shares || 0) - qty) * 1e6) / 1e6;
    h.shares = Math.max(0, left);
    if (!(h.shares > 0)) { h.shares = 0; h.base = 0; }
    usSellForm = null;
    saveState();
    renderShortLog();
    note(`${h.name} ${qtyText(qty)}주를 매매기록에 적었습니다 — 환율 ${fxNum(fx)}원, 순손익 ${signWon(t.net)}원.`
      + (h.shares > 0 ? ` 남은 ${qtyText(h.shares)}주는 그대로 둡니다.` : ' 전량 매도라 보유 주수를 비웠습니다.'));
  } finally {
    usRecording = false;
    renderUsHold();
  }
}

function setupUsHold() {
  attachDecimalInput($('usSellQty'), 6, (v) => { if (usSellForm) { usSellForm.qty = v; renderUsSell(); } });
  attachDecimalInput($('usSellPx'), 4, (v) => { if (usSellForm) { usSellForm.price = v; renderUsSell(); } });
  $('usSellApply').addEventListener('click', applyUsSell);
  $('usSellCancel').addEventListener('click', () => { usSellForm = null; renderUsHold(); });
  attachDecimalInput($('usFee'), 4, (v) => { state.usFeePct = Math.min(100, v); saveState(); renderUsSell(); });
}

function addUsStock(code, name) {
  if (!US_CODE_RE.test(code)) return false;
  if (state.usStocks.some((x) => x.code === code)) { $('usPick').value = ''; return true; }
  if (state.usStocks.length >= US_MAX) { alert(`미국 주식은 ${US_MAX}종목까지 담을 수 있습니다.`); return true; }
  state.usStocks.push({ code, name: name || code, shares: 0, base: 0 });
  saveState();
  $('usPick').value = '';
  $('usHits').innerHTML = '';
  renderUs();
  loadUs();
  return true;
}

/** 검색 결과가 하나면 바로 담고, 여럿이면 고르게 한다 */
async function searchUs() {
  const q = $('usPick').value.trim();
  if (!q) return;
  const hits = $('usHits');
  hits.innerHTML = '<span class="dim">찾는 중…</span>';
  let items = [];
  try {
    const res = await fetch(`./api/us-search?q=${encodeURIComponent(q)}`);
    if (!res.ok) throw new Error(`서버 응답 ${res.status}`);
    items = (await res.json()).items || [];
  } catch (e) {
    hits.innerHTML = `<span class="neg">찾지 못했습니다 (${escapeHtml(e.message)})</span>`;
    return;
  }
  // 티커를 그대로 친 경우(대소문자 무시)는 그 종목을 고른다
  const exact = items.filter((it) => it.symbol.toUpperCase() === q.toUpperCase() || it.name === q);
  if (exact.length === 1 || items.length === 1) {
    const it = exact.length === 1 ? exact[0] : items[0];
    addUsStock(it.code, it.name);
    return;
  }
  if (!items.length) { hits.innerHTML = '<span class="dim">미국 종목에서 찾지 못했습니다.</span>'; return; }
  hits.innerHTML = '<span class="dim">고르세요:</span>' + items.slice(0, 8).map((it) =>
    `<button class="btn sm" type="button" data-c="${escapeHtml(it.code)}" data-n="${escapeHtml(it.name)}">`
    + `${escapeHtml(it.name)} <span class="dim">${escapeHtml(it.symbol)} · ${escapeHtml(it.exchange)}</span></button>`).join('');
}

function setupUs() {
  setupUsHold();
  $('usAdd').addEventListener('click', searchUs);
  $('usPick').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); searchUs(); } });
  $('usHits').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-c]');
    if (b) addUsStock(b.dataset.c, b.dataset.n);
  });
  $('usTable').addEventListener('click', (e) => {
    const b = e.target.closest('.us-del');
    if (!b) return;
    const x = state.usStocks.find((y) => y.code === b.dataset.c);
    if (x && x.shares > 0 && !confirm(`${x.name} 보유 ${qtyText(x.shares)}주가 적혀 있습니다. 목록에서 빼면 함께 지워집니다. 뺄까요?`)) return;
    state.usStocks = state.usStocks.filter((y) => y.code !== b.dataset.c);
    saveState();
    renderUs();
  });
  $('usRefresh').addEventListener('click', () => loadUs(true));
  document.addEventListener('visibilitychange', () => { if (usShown()) loadUs(); });
}

function setupVolume() {
  for (const id of ['volSort', 'volCount']) {
    const el = $(id);
    if (el) el.addEventListener('change', renderVolume);
  }
}

/* ─────────────────────── 초단기 결과 (매매 원장) ─────────────────────── */
/*
 * '매매기록 반영' 을 누른 지시서가 한 줄씩 쌓인다. 적어 두는 값은 누른 순간의 것이다 —
 * 기준단가·매도단가·수량을 그대로 박아 두므로, 나중에 종목을 지우거나 기준을
 * 다시 잡아도 지난 기록은 움직이지 않는다. 손익 계산은 엔진이 한 번만 낸다
 * (computeShortOrders 의 gross/cost/net).
 */

/** 지시서를 원장에 옮겨 적고, 전량 판 종목은 목록에서 뺀다. */
/**
 * 지시서의 한 줄을 매매기록에 적는다 — 고친 수량·단가 그대로. 보유를 다 팔면 한국 주식에서
 * 빼고, 일부만 팔면 남은 주수로 줄인다(기준단가는 그대로 — 남은 것은 같은 값에 산 것이다).
 * 적었으면 그 결과를, 못 적으면 null 을 돌려준다. 저장·다시 그리기는 부른 쪽이 한다.
 */
function recordShortSale(r, at = new Date().toISOString()) {
  const v = shortOrderVals(r);
  if (shortOrderProblem(r, v)) return null;
  const t = shortSell({ base: r.base, price: v.price, qty: v.qty, costs: state.costs });
  const h = state.short.holdings.find((x) => x.code === r.code);
  const left = Math.max(0, Math.floor(Number(h && h.shares) || 0) - t.qty);
  state.shortLog.push({
    at, code: r.code, name: store.meta(r.code).name,
    signal: r.signal, qty: t.qty, base: r.base, price: t.price,
    ret: t.ret, gross: t.gross, cost: t.cost, net: t.net,
  });
  if (!h || left <= 0) state.short.holdings = state.short.holdings.filter((x) => x.code !== r.code);
  else { h.shares = left; h.done = r.signal; }
  delete shortDraft[r.code];
  return { ...t, left };
}

function afterShortRecord(done, skipped = []) {
  saveState();
  shortRowsKey = '';            // 남은 주수가 바뀐 줄이 있다 — 입력칸까지 새로
  shortOrderKey = '';
  // 기록한 줄은 곧바로 지운다. renderShort 는 시세를 받은 뒤에야 표를 그리므로, 그것만
  // 부르면 연결이 느릴 때 이미 기록한 줄이 한동안 그대로 보인다.
  drawShortTables();
  renderShort();
  renderShortLog();
  const net = done.reduce((a, t) => a + t.net, 0);
  const sold = done.filter((t) => t.left <= 0).length;
  const part = done.length - sold;
  $('shortNote').textContent =
    `${done.length}건을 매매기록에 적었습니다 (순손익 ${net >= 0 ? '+' : ''}${won(net)}원). `
    + (sold ? `전량 매도 ${sold}종목은 목록에서 뺐습니다. ` : '')
    + (part ? `일부 매도 ${part}종목은 남은 주수로 줄이고 지시서에서 뺐습니다. ` : '')
    + (skipped.length ? `${skipped.join(', ')} 은(는) 값이 맞지 않아 건너뛰었습니다. ` : '')
    + '🧾 매매기록 탭에서 볼 수 있습니다.';
  setTimeout(() => { $('shortNote').textContent = ''; }, 8000);
}

/** 한 종목만 */
function applyShortOrder(code) {
  const r = currentShortOrders().rows.find((x) => x.code === code && x.qty > 0);
  if (!r) return;
  const t = recordShortSale(r);
  if (t) afterShortRecord([t]);
}

/** 지시서의 모든 줄 — 줄마다 고친 값 그대로 */
function applyShortOrders() {
  const acts = currentShortOrders().rows.filter((r) => r.qty > 0);
  if (!acts.length) {
    $('shortNote').textContent = '반영할 주문이 없습니다.';
    setTimeout(() => { $('shortNote').textContent = ''; }, 2500);
    return;
  }
  const at = new Date().toISOString();
  const done = [], skipped = [];
  for (const r of acts) {
    const t = recordShortSale(r, at);
    if (t) done.push(t); else skipped.push(store.meta(r.code).name);
  }
  if (!done.length) {
    $('shortNote').textContent = '기록할 수 있는 줄이 없습니다 — 수량·단가를 확인하세요.';
    setTimeout(() => { $('shortNote').textContent = ''; }, 4000);
    return;
  }
  afterShortRecord(done, skipped);
}

/** 원장 한 줄의 단가를 원화로 바꾸는 배율. 국내는 1, 미국 주식은 기록할 때의 환율 */
const logFx = (r) => (r.cur === 'USD' ? Number(r.fx) || 0 : 1);
const logPx = (r, v) => (r.cur === 'USD' ? '$' + usd4(v || 0) : won(v || 0));

function renderShortLog() {
  const log = state.shortLog;
  const card = $('shortLogCard');
  if (!card) return;
  card.classList.toggle('hide', log.length === 0);
  $('shortLogEmpty').classList.toggle('hide', log.length > 0);

  const net = log.reduce((a, r) => a + (r.net || 0), 0);
  const gross = log.reduce((a, r) => a + (r.gross || 0), 0);
  const cost = log.reduce((a, r) => a + (r.cost || 0), 0);
  const wins = log.filter((r) => (r.net || 0) > 0).length;
  const takes = log.filter((r) => r.signal === 'take').length;
  // 투입 원금(기준단가 × 수량)의 합 대비 순손익 — '얼마를 넣어 얼마를 벌었나'
  const cap = log.reduce((a, r) => a + (r.base || 0) * (r.qty || 0) * logFx(r), 0);

  $('shortLogSummary').innerHTML = [
    { k: '누적 순손익', v: (net >= 0 ? '+' : '') + wonShort(net), t: won(net) + '원',
      d: `손익 ${(gross >= 0 ? '+' : '') + wonShort(gross)} − 비용 ${wonShort(cost)}`, hl: true },
    { k: '기록', v: `${log.length}건`, d: `익절 ${takes} · 손절 ${log.length - takes}` },
    { k: '이긴 건', v: log.length ? `${Math.round((wins / log.length) * 100)}%` : '-',
      d: `${wins} / ${log.length}건 · 비용까지 뺀 기준` },
    { k: '투입 대비', v: cap > 0 ? `${net >= 0 ? '+' : ''}${((net / cap) * 100).toFixed(2)}%` : '-',
      d: `기준단가 기준 ${wonShort(cap)}` },
  ].map((c) => `<div class="metric${c.hl ? ' hl' : ''}"><div class="k">${c.k}</div>`
    + `<div class="v"${c.t ? ` title="${c.t}"` : ''}>${c.v}</div><div class="d">${c.d}</div></div>`).join('');

  const tb = $('shortLogTable').querySelector('tbody');
  // 최근 것이 위로. 원장 자체는 시간 순서로 쌓고, 보여 줄 때만 뒤집는다.
  tb.innerHTML = log.map((r, i) => ({ r, i })).reverse().map(({ r, i }) => {
    const d = new Date(r.at);
    const when = Number.isNaN(d.getTime()) ? '-'
      : `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} `
        + `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const cls = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : 'dim');
    return `<tr data-i="${i}">
      <td class="l dim num" style="font-size:12px">${when}</td>
      <td class="l"><b>${escapeHtml(r.name || r.code)}</b> <span class="dim num" style="font-size:11.5px">${r.cur === 'USD' ? '<span class="us-flag s" title="미국 주식"></span>' + escapeHtml(String(r.code).split('.')[0]) : r.code}</span></td>
      <td class="l"><span class="pill ${r.signal === 'take' ? 'up' : 'down'}">${r.signal === 'take' ? '익절' : '손절'}</span></td>
      <td class="num">${qtyText(r.qty)}주</td>
      <td class="num">${logPx(r, r.base)}</td>
      <td class="num">${logPx(r, r.price)}</td>
      <td class="num"${r.cur === 'USD' ? ` title="$${usd2(r.qty * r.price)} × ${fxNum(r.fx)}원 (${kstText(r.fxAt)} 고시)"` : ''}>${won((r.qty || 0) * (r.price || 0) * logFx(r))}${
        r.cur === 'USD' ? `<span class="fx-sub dim">환율 ${fxNum(r.fx)}</span>` : ''}</td>
      <td class="num ${cls(r.ret)}">${r.ret >= 0 ? '+' : ''}${((r.ret || 0) * 100).toFixed(2)}%</td>
      <td class="num ${cls(r.gross)}">${r.gross >= 0 ? '+' : ''}${won(r.gross || 0)}</td>
      <td class="num dim">${won(r.cost || 0)}</td>
      <td class="num ${cls(r.net)}"><b>${r.net >= 0 ? '+' : ''}${won(r.net || 0)}</b></td>
      <td><button class="btn sm danger del" data-i="${i}" title="이 한 줄만 지웁니다">삭제</button></td>
    </tr>`;
  }).join('');

  tb.querySelectorAll('.del').forEach((b) => b.addEventListener('click', () => {
    state.shortLog.splice(Number(b.dataset.i), 1);
    saveState();
    renderShortLog();
  }));
}

function shortLogText() {
  const lines = [`[도깨비 매매기록] ${new Date().toLocaleString('ko-KR')}`, ''];
  for (const r of state.shortLog) {
    lines.push(`${String(r.at).slice(0, 16).replace('T', ' ')}  ${r.name || r.code}(${r.code})  `
      + `${r.signal === 'take' ? '익절' : '손절'} ${qtyText(r.qty)}주  `
      + `${logPx(r, r.base)} → ${logPx(r, r.price)} (${r.ret >= 0 ? '+' : ''}${(r.ret * 100).toFixed(2)}%)  `
      + `매도금액 ${won(r.qty * r.price * logFx(r))}원${r.cur === 'USD' ? ` (환율 ${fxNum(r.fx)})` : ''}  순손익 ${r.net >= 0 ? '+' : ''}${won(r.net)}원`);
  }
  const net = state.shortLog.reduce((a, r) => a + (r.net || 0), 0);
  lines.push('', `${state.shortLog.length}건 · 누적 순손익 ${net >= 0 ? '+' : ''}${won(net)}원`);
  return lines.join('\n');
}

function setupShortLog() {
  $('shortLogClear').addEventListener('click', () => {
    if (!state.shortLog.length) return;
    // 되돌릴 수 없는 일이라 반드시 묻는다.
    if (!confirm(`매매기록 ${state.shortLog.length}건을 모두 지웁니다.\n되돌릴 수 없습니다. 계속할까요?`)) return;
    state.shortLog = [];
    saveState();
    renderShortLog();
  });
  $('shortLogCopy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(shortLogText());
      $('shortNote').textContent = '';
    } catch { console.log(shortLogText()); }
  });
}

/** 초단기 탭의 입력·버튼을 잇는다. init 에서 한 번 부른다. */
function setupShort() {
  // 장 밖에는 시세 갱신이 멈춘다. 저녁에 확정치로 바뀌는 것을 보려면 따로 물어야 한다.
  setInterval(loadForeign, 5 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { loadForeign(); });
  $('shortAdd').addEventListener('click', () => {
    const code = resolveInput($('shortPick').value, { etf: true });
    if (!code) { alert('종목·ETF 를 찾을 수 없습니다. 목록에서 고르거나 6자리 코드를 입력하세요.'); return; }
    addShortStock(code);
    $('shortPick').value = '';
  });
  $('shortPick').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('shortAdd').click(); });

  // 규칙은 치는 즉시 따라간다 (밴드 입력칸과 같은 이유 — change 는 포커스가 빠져야 뜬다)
  for (const id of ['shortTake', 'shortStop']) {
    const apply = () => {
      collectShortRule(); saveState(); refreshShortView();
      drawTrendIfVisible('strend');   // 익절선·손절선이 차트에도 그어져 있다
    };
    $(id).addEventListener('input', apply);
    $(id).addEventListener('change', apply);
  }

  $('shortApply').addEventListener('click', applyShortOrders);
  $('shortTable').addEventListener('click', (e) => {
    const b = e.target.closest('.so-again');
    const h = b && state.short.holdings.find((x) => x.code === b.dataset.c);
    if (!h) return;
    delete h.done;
    saveState();
    refreshShortCells();
  });
  $('shortOrderTable').addEventListener('click', (e) => {
    const b = e.target.closest('.so-apply');
    if (b && !b.disabled) applyShortOrder(b.dataset.c);
  });

  $('shortCopy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(shortOrderText());
      $('shortNote').textContent = '복사되었습니다.';
    } catch {
      $('shortNote').textContent = '복사 실패 — 표를 직접 선택해 복사하세요.';
    }
    setTimeout(() => { $('shortNote').textContent = ''; }, 2500);
  });

  $('shortExport').addEventListener('click', async () => {
    /*
     * 텔레그램 스크립트가 이 화면과 똑같이 계산하는 데 필요한 값만 담는다.
     * ③ 의 DOKKAEBI_PORTFOLIO 와는 다른 시크릿(DOKKAEBI_SHORT)에 들어간다.
     */
    collectShortRule();
    const cfg = {
      v: 1,
      kind: 'short',
      exportedAt: new Date().toISOString(),
      holdings: state.short.holdings.map((h) => ({ code: h.code, shares: h.shares || 0, base: h.base || 0 })),
      rule: { ...state.short.rule },
      costs: state.costs,
    };
    const json = JSON.stringify(cfg);
    try {
      await navigator.clipboard.writeText(json);
      $('shortNote').textContent = `복사되었습니다 (${cfg.holdings.length}종목). GitHub Secret DOKKAEBI_SHORT 에 붙여넣으세요.`;
    } catch {
      $('shortNote').textContent = '복사 실패 — 콘솔에 출력했습니다.';
      console.log(json);
    }
    setTimeout(() => { $('shortNote').textContent = ''; }, 8000);
  });
}

/* ────────────────────────── 켈리 비중 탭 ────────────────────────── */

let lastKelly = null;

/** 백테스트 기간: '직접 지정'일 때만 날짜 칸을 보여 준다 */
function toggleBackDates() {
  const custom = $('backPeriod').value === 'custom';
  $('backStartWrap').classList.toggle('hide', !custom);
  $('backEndWrap').classList.toggle('hide', !custom);
}

/** '직접 지정'일 때만 날짜 칸을 보여 준다 */
function toggleKellyDates() {
  const custom = $('kellyPeriod').value === 'custom';
  $('kellyStartWrap').classList.toggle('hide', !custom);
  $('kellyEndWrap').classList.toggle('hide', !custom);
}

function kellyFractionValue() {
  const sel = $('kellyFraction').value;
  return sel === 'custom' ? Math.max(0.01, Number($('kellyCustom').value) || 0.5) : Number(sel);
}

function collectKellyConfig() {
  state.kelly = {
    fraction: kellyFractionValue(),
    rfPct: Number($('kellyRf').value) || 0,
    shrink: Number($('kellyShrink').value) || 0,
    maxPct: Number($('kellyMax').value) || 50,
    period: $('kellyPeriod').value,
    startDate: $('kellyStart').value,
    endDate: $('kellyEnd').value,
  };
  saveState();
  return state.kelly;
}

/** 켈리 추정 기간 → 날짜 구간 */
function kellyRange(lastDate) {
  const k = state.kelly;
  return rangeFor(k.period, lastDate, k.startDate, k.endDate);
}

/** 표본이 이만큼도 안 되면 공분산 추정이 의미가 없다 (약 3개월) */
const KELLY_MIN_SAMPLES = 60;

async function runKelly() {
  const codes = state.holdings.map((h) => h.code);
  if (!codes.length) { alert('① 포트폴리오 탭에서 종목을 먼저 추가하세요.'); return; }

  collectConfig();
  const k = collectKellyConfig();
  const btn = $('runKelly');
  btn.disabled = true;
  btn.textContent = '계산 중…';

  try {
    const map = await store.seriesMap(codes);
    // ④ 백테스트 기간이 아니라 이 탭의 '추정 기간'을 쓴다. 두 설정은 별개다.
    const full = alignSeries(map, codes);
    const { dates, prices } = alignSeries(map, codes, kellyRange(full.dates[full.dates.length - 1]));
    if (dates.length < KELLY_MIN_SAMPLES) {
      throw new Error(
        `추정 기간의 공통 거래일이 ${dates.length}일뿐입니다 (최소 ${KELLY_MIN_SAMPLES}일). ` +
        '기간을 늘리거나 상장 기간이 짧은 종목을 빼세요.'
      );
    }
    const mom = estimateMoments(prices, codes);

    const opts = {
      mu: mom.mu, cov: mom.cov,
      riskFree: k.rfPct / 100 / TRADING_DAYS,
      /*
       * 국내 개인 계좌는 공매도를 못 한다. 고를 수 있게 두면 음수 목표비중이
       * ① 포트폴리오까지 흘러가는데, 그 상태에서는 computeOrders 의 상대밴드
       * 판정이 `wTgt > 0` 에서 막혀 이탈률을 0 으로 보고한다 — 목표를 한참
       * 벗어난 종목을 '밴드 이내'라고 말하게 된다. 낼 수 없는 답이다.
       */
      longOnly: true,
      maxTotal: k.maxPct / 100,
      shrink: k.shrink,
    };
    const res = kellyWeights({ ...opts, fraction: k.fraction });
    if (res.error) throw new Error(res.error);

    // 켈리 비율별 비교표 — 소프의 논거를 눈으로 확인시켜 준다
    const ladder = [0.25, 0.5, 1].map((c) => ({
      c, ...kellyWeights({ ...opts, fraction: c }),
    }));

    lastKelly = { codes, res, ladder, dates, mom, k };
    renderKelly();
  } catch (e) {
    $('kellyNote').textContent = '⚠️ ' + e.message;
    console.error(e);
  } finally {
    btn.disabled = false;
    btn.textContent = '▶ 켈리 비중 계산';
  }
}

function renderKelly() {
  if (!lastKelly) return;
  const { codes, res, ladder, dates, mom, k } = lastKelly;
  $('kellyResult').classList.remove('hide');
  $('kellyNote').textContent = '';

  const years = mom.samples / TRADING_DAYS;
  $('kellyBasis').textContent =
    `${PERIOD_LABEL[k.period] || '전체 기간'} · ${dates[0]} ~ ${dates[dates.length - 1]} · ` +
    `표본 ${mom.samples.toLocaleString()}일(약 ${years.toFixed(1)}년) 기준`;

  const label = k.fraction === 0.5 ? '하프 켈리' : k.fraction === 1 ? '전체 켈리'
    : k.fraction === 0.25 ? '쿼터 켈리' : `켈리 비율 ${k.fraction}`;
  const keep = kellyGrowthRatio(k.fraction);

  let verdict = `<b>${label}</b> 기준 주식 ${pct(res.stockWeight, 1)} · 현금 ${pct(res.cashWeight, 1)}. `;
  if (res.capped) {
    // 상한이 걸리면 2c−c² 항등식은 성립하지 않는다. 이론값 대신 실제값을 말해야 한다.
    verdict += `<b style="color:var(--warn)">주식비중이 상한(${k.maxPct}%)에 걸려 비례 축소됐습니다</b> — ` +
      `원래 계산값은 레버리지를 요구합니다. 상한에 걸린 탓에 "성장률 ${pct(keep, 0)} 유지" 같은 ` +
      `켈리 비율의 이론 항등식은 여기서 성립하지 않으며, <b>실제로는 전체 켈리 대비 초과성장률 ` +
      `${pct(res.retention, 0)} · 변동성 ${pct(res.volRatio, 0)}</b> 입니다. ` +
      /*
       * 상한에 걸리면 비례 축소가 켈리 비율을 그대로 상쇄한다 —
       *   f·c·(상한 / Σf·c) = f·(상한 / Σf)
       * 로 c 가 약분되어 사라진다. 그래서 비율을 하프에서 쿼터로 낮춰도 비중이
       * 한 칸도 움직이지 않는다. 맞는 계산이지만 화면만 보면 칸이 고장 난 것처럼
       * 보이므로, 왜 안 움직이는지 여기서 밝혀 둔다.
       */
      `이 상태에서는 <b>켈리 비율을 바꿔도 비중이 그대로입니다</b> — 상한이 먼저 걸려 ` +
      `켈리 비율이 하는 일이 없기 때문입니다. 비중을 실제로 줄이려면 최대 주식비중을 ` +
      `내리고, 늘리려면 올리세요.`;
  } else {
    verdict += `전체 켈리 대비 초과성장률 <b>${pct(res.retention, 0)}</b>를 유지하면서 ` +
      `변동성은 <b>${pct(res.volRatio, 0)}</b> 수준으로 낮춥니다.`;
  }
  if (res.dropped.length) {
    const names = res.dropped.map((i) => store.meta(codes[i]).name).join(', ');
    verdict += ` 공매도 없이 계산하느라 <b>${names}</b> 는 비중 0으로 제외됐습니다.`;
  }
  $('kellyVerdict').innerHTML = verdict;

  $('kellyCards').innerHTML = [
    { k: '주식 합계 비중', v: pct(res.stockWeight, 1), d: `현금 ${pct(res.cashWeight, 1)}`, hl: true },
    { k: `기대 성장률(연) · ${label}`, v: pct(res.growthScaledAnn, 2), d: `전체 켈리 ${pct(res.growthFullAnn, 2)}`, hl: true },
    { k: '변동성(연)', v: pct(res.volScaledAnn, 1), d: `전체 켈리 ${pct(res.volFullAnn, 1)}` },
    { k: '무위험수익률', v: pct(res.riskFreeAnn, 1), d: '초과수익 계산 기준' },
    { k: '공분산 축소 λ', v: k.shrink.toFixed(2), d: k.shrink > 0 ? '추정 불안정 완화' : '축소 없음' },
  ].map((c) => `<div class="metric${c.hl ? ' hl' : ''}"><div class="k">${c.k}</div>` +
    `<div class="v">${c.v}</div><div class="d">${c.d}</div></div>`).join('');

  const tb = $('kellyTable').querySelector('tbody');
  tb.innerHTML = codes.map((c, i) => {
    const m = store.meta(c);
    const applied = res.scaled[i];
    const dropped = res.dropped.includes(i);
    return `<tr>
      <td class="l"><b>${m.name}</b> <span class="dim num" style="font-size:11.5px">${c}</span></td>
      <td class="num ${res.muAnn[i] >= 0 ? 'pos' : 'neg'}">${signPct(res.muAnn[i], 1)}</td>
      <td class="num dim">${pct(res.volAnn[i], 1)}</td>
      <td class="num dim">${pct(res.full[i], 1)}</td>
      <td class="num"><b>${pct(applied, 1)}</b>${dropped ? ' <span class="pill hold">제외</span>' : ''}</td>
    </tr>`;
  }).join('');
  $('kellyCash').textContent = pct(res.cashWeight, 1);

  const lb = $('kellyLadder').querySelector('tbody');
  lb.innerHTML = ladder.map((r) => {
    const on = Math.abs(r.c - k.fraction) < 1e-9;
    const name = r.c === 0.5 ? '하프 켈리 (0.5)' : r.c === 1 ? '전체 켈리 (1.0)' : '쿼터 켈리 (0.25)';
    // 상한에 걸린 행은 이론 항등식이 깨진다. 실제 유지율을 쓰고 그 사실을 표시한다.
    const theo = kellyGrowthRatio(r.c);
    const off = Math.abs(r.retention - theo) > 0.005;
    return `<tr${on ? ' style="background:var(--accent-weak);font-weight:600"' : ''}>
      <td class="l">${name}${on ? ' ←' : ''}${r.capped ? ' <span class="pill demo">상한</span>' : ''}</td>
      <td class="num">${pct(r.stockWeight, 1)}</td>
      <td class="num">${pct(r.growthScaledAnn, 2)}</td>
      <td class="num">${pct(r.volScaledAnn, 1)}</td>
      <td class="num"${off ? ` title="이론값 ${pct(theo, 0)} — 상한에 걸려 실제는 다릅니다"` : ''}>${pct(r.retention, 0)}${off ? ' <span class="dim" style="font-size:11px">*</span>' : ''}</td>
    </tr>`;
  }).join('');
}

function applyKellyWeights() {
  if (!lastKelly) return;
  const { codes, res } = lastKelly;
  // 소수점 1자리로 반올림해 넣고, 잔차는 현금이 흡수한다
  state.holdings.forEach((h) => {
    const i = codes.indexOf(h.code);
    h.weight = i >= 0 ? Math.round(res.scaled[i] * 1000) / 10 : 0;
  });
  /*
   * 0.1%p 로 반올림하다 보면 종목 합이 100 을 살짝 넘는다 (33.35 셋이면
   * 33.4 × 3 = 100.2). 그대로 두면 현금비중이 음수가 되어 '가진 것보다 조금
   * 더 사라'는 말이 된다 — 신용거래를 쓰지 않는 이 앱에서는 낼 수 없는 지시다.
   * 넘친 만큼은 가장 큰 종목에서 덜어 낸다. 거기서 빼는 게 비율로 가장 덜
   * 아프고, 0.1%p 를 빼다 음수가 되는 일도 없다.
   */
  const stock = state.holdings.reduce((a, h) => a + h.weight, 0);
  const over = Math.round((stock - 100) * 10) / 10;
  if (over > 0 && state.holdings.length) {
    const big = state.holdings.reduce((m, h) => (h.weight > m.weight ? h : m));
    big.weight = Math.max(0, Math.round((big.weight - over) * 10) / 10);
  }
  const total = state.holdings.reduce((a, h) => a + h.weight, 0);
  state.cashWeight = Math.round((100 - total) * 10) / 10;
  $('cashWeight').value = state.cashWeight;
  renderPort();
  saveState();
  /*
   * ③ 의 목표·이탈도 새 비중으로 맞춰 둔다. 적용 직후에는 ① 로 넘어가므로
   * 낡은 값이 눈에 띄지는 않지만, 그 사이 ③ 의 칸들은 실제로 옛 목표를 들고
   * 있다 — 비중을 바꾼 순간 화면과 상태가 갈리지 않게 한다.
   */
  refreshSignalCells({ notify: false });
  $('applyNote').textContent = '적용했습니다.';
  setTimeout(() => { $('applyNote').textContent = ''; }, 2500);
  document.querySelector('nav.tabs button[data-tab="port"]').click();
}

/* ────────────────────────── 데이터 탭 ────────────────────────── */

/*
 * 헤더의 데이터 배지. 예전에는 ④ 데이터 탭이 이 배지와 종목별 데이터 상태표를
 * 함께 그렸는데, 탭을 없애면서 배지만 남겼다. 어느 종목이 데모(가상)인지는
 * ① 포트폴리오 표의 칩과 ④ 백테스트의 경고가 이미 알려 준다.
 */
function renderDataBadge() {
  const badge = $('dataBadge');
  if (!badge) return;
  if (store.mode === 'demo') {
    badge.className = 'badge demo';
    badge.textContent = '데모 데이터';
    badge.title = '실제 시세가 연결돼 있지 않습니다. 백테스트 결과는 가상 데이터 기준입니다.';
    return;
  }
  const n = store.realCount || store.available.size;
  badge.className = 'badge ' + (store.mode === 'real' ? 'real' : 'mixed');
  badge.textContent = store.mode === 'real' ? `실데이터 (${store.updated || '갱신일 미상'})` : `실데이터 ${n}종목`;
  badge.title = `${n}개 종목 · 최종 갱신 ${store.updated || '미상'}. 목록에 없는 종목은 데모(가상) 데이터로 대체됩니다.`;
}

/* ────────────────────────────── 초기화 ────────────────────────────── */

function bindConfigInputs() {
  const ids = ['cashWeight', 'ruleMode', 'rulePeriod', 'absBand', 'relBand', 'minHold',
    'buyBps', 'sellBps', 'taxBps', 'slipBps', 'cashYield', 'startDate', 'endDate'];
  for (const id of ids) {
    /*
     * 밴드·비용을 바꾸면 ③ 리밸런싱의 이탈 판정과 주문 지시서가 곧바로 달라진다.
     * 예전에는 여기서 state.rule 만 고치고 화면은 그대로 두어, ③ 탭을 다시 열
     * 때까지 옛 밴드로 내린 판정이 남아 있었다.
     *
     * change 만으로는 늦다 — number 입력칸의 change 는 포커스가 빠질 때(또는
     * 엔터) 비로소 뜨기 때문에, 밴드를 고쳐 놓고 그 칸에 그대로 있으면 화면은
     * 옛 밴드 그대로였다. 그래서 input 도 같이 받아 타이핑 즉시 따라가게 한다.
     * (지우는 중이라 칸이 비면 그 순간만 0 으로 읽히고, 마저 치면 돌아온다.)
     */
    const apply = () => {
      collectConfig();
      updateSum();
      refreshSignalCells({ notify: false });
    };
    $(id).addEventListener('change', apply);
    $(id).addEventListener('input', apply);
  }
  $('backPeriod').addEventListener('change', () => { toggleBackDates(); collectConfig(); });
  // 초기자본은 쉼표가 붙는 text 라 change 목록이 아니라 여기서 따로 받는다
  attachMoneyInput($('capital'), () => { collectConfig(); updateSum(); });
}

function applyStateToInputs() {
  $('shortTake').value = state.short.rule.takePct;
  $('shortStop').value = state.short.rule.stopPct;
  $('cashWeight').value = state.cashWeight;
  $('capital').value = groupNum(state.capital);
  $('ruleMode').value = state.rule.mode;
  $('rulePeriod').value = state.rule.period;
  $('absBand').value = state.rule.absBand;
  $('relBand').value = state.rule.relBand;
  $('minHold').value = state.rule.minHoldDays;
  $('buyBps').value = state.costs.buyBps;
  $('sellBps').value = state.costs.sellBps;
  $('taxBps').value = state.costs.taxBps;
  $('slipBps').value = state.costs.slippageBps;
  $('cashYield').value = state.cashYieldPct;
  $('holdCash').value = groupNum(Math.round(state.live.cash), true);
  $('holdCash').classList.toggle('neg-val', state.live.cash < 0);
  // 설정을 통째로 갈아 끼웠으니 '초기 자본을 따라가는 중' 안내도 다시 판정한다
  if ($('cashMirrorNote')) $('cashMirrorNote').hidden = !!state.cashTouched;
  $('autoCash').checked = state.autoCash !== false;
  const kf = String(state.kelly.fraction);
  const preset = ['1', '0.5', '0.25'].includes(kf);
  $('kellyFraction').value = preset ? kf : 'custom';
  $('kellyCustom').value = state.kelly.fraction;
  $('kellyCustomWrap').classList.toggle('hide', preset);
  $('kellyRf').value = state.kelly.rfPct;
  $('kellyShrink').value = state.kelly.shrink;
  $('kellyMax').value = state.kelly.maxPct;
  $('kellyPeriod').value = state.kelly.period || 'all';
  $('kellyStart').value = state.kelly.startDate || '';
  $('kellyEnd').value = state.kelly.endDate || '';
  toggleKellyDates();
  $('backPeriod').value = state.backPeriod || 'all';
  toggleBackDates();
  if (state.startDate) $('startDate').value = state.startDate;
  if (state.endDate) $('endDate').value = state.endDate;
}

async function init() {
  // 상태는 로그인해야 들어온다. 여기서는 기본값으로 시작한다.
  await store.init();
  renderStockList();
  applyStateToInputs();
  setupTabs();
  bindConfigInputs();
  renderPort();
  renderDataBadge();
  setupShort();
  setupShortLog();
  setupVolume();
  setupFxGold();
  setupUs();
  setupIndices();
  renderShort();
  renderShortLog();
  dropUnbackedShortPrices();
  // 맨 왼쪽인 한국 주식이 처음 보이는 탭이다. 추세 차트는 보이게 된 뒤에 그려야
  // 폭을 제대로 잰다 — showTab 이 renderShort·renderTrendCard('strend') 까지 한다.
  showTab('short');
  // 탭을 다시 보게 되면 기다리지 않고 즉시 한 번 갱신한다
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) autoTick();
  });
  startAutoRefresh();
  updatePeriodBounds();
  setupAuth();

  $('addStock').addEventListener('click', () => {
    const code = resolveInput($('stockPick').value);
    if (!code) { alert('종목을 찾을 수 없습니다. 목록에서 고르거나 6자리 코드를 입력하세요.'); return; }
    addStock(code);
    $('stockPick').value = '';
  });
  $('stockPick').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('addStock').click(); });

  $('equalWeight').addEventListener('click', () => { equalizeIfNeeded(); renderPort(); saveState(); });
  $('normalize').addEventListener('click', () => {
    const sum = state.holdings.reduce((a, h) => a + (h.weight || 0), 0) + Number(state.cashWeight || 0);
    if (sum <= 0) return;
    state.holdings.forEach((h) => { h.weight = Math.round((h.weight / sum) * 1000) / 10; });
    state.cashWeight = Math.round((state.cashWeight / sum) * 1000) / 10;
    $('cashWeight').value = state.cashWeight;
    renderPort(); saveState();
  });

  $('runBacktest').addEventListener('click', onRunBacktest);

  $('kellyFraction').addEventListener('change', () => {
    $('kellyCustomWrap').classList.toggle('hide', $('kellyFraction').value !== 'custom');
  });
  $('kellyPeriod').addEventListener('change', () => { toggleKellyDates(); collectKellyConfig(); });
  $('runKelly').addEventListener('click', runKelly);
  $('applyKelly').addEventListener('click', applyKellyWeights);
  $('logScale').addEventListener('change', drawCharts);

  attachMoneyInput($('holdCash'), (v) => {
    state.live.cash = v;
    state.cashTouched = true;          // 이제부터는 초기 자본을 따라가지 않는다
    if ($('cashMirrorNote')) $('cashMirrorNote').hidden = true;
    $('holdCash').classList.toggle('neg-val', v < 0);
    saveState();
    refreshSignalCells();     // 표를 다시 그리면 타이핑이 끊긴다
  }, { allowNegative: true });
  $('autoCash').addEventListener('change', (e) => { state.autoCash = e.target.checked; saveState(); });
  for (const p of Object.keys(TREND_VIEWS)) bindTrendView(p);

  /*
   * 그림을 눌러 펼치고, 한 번 더 눌러 닫는다.
   *
   * 조작칸(종목·기간·체크박스)은 카드째 같이 펼쳐지므로 펼친 채로도 쓸 수 있다.
   * 토글이 걸린 곳은 **그림 자체**뿐이라 그 칸들을 눌러도 닫히지 않는다.
   */
  $('exportNotify').addEventListener('click', async () => {
    /*
     * 서버(GitHub Actions)가 이 화면과 똑같이 계산하려면 필요한 값만 추린다.
     * 로그인 정보나 알림 설정은 넣지 않는다 — 시크릿에 들어갈 내용은 적을수록 좋다.
     */
    collectConfig();
    const cfg = {
      v: 1,
      exportedAt: new Date().toISOString(),
      holdings: state.holdings.map((h) => ({ code: h.code, weight: h.weight })),
      cashWeight: state.cashWeight,
      shares: state.live.shares,
      cash: state.live.cash,
      rule: { absBand: state.rule.absBand, relBand: state.rule.relBand },
      costs: state.costs,
    };
    const json = JSON.stringify(cfg);
    try {
      await navigator.clipboard.writeText(json);
      $('copyNote').textContent = `복사되었습니다 (${cfg.holdings.length}종목). GitHub Secret DOKKAEBI_PORTFOLIO 에 붙여넣으세요.`;
    } catch {
      $('copyNote').textContent = '복사 실패 — 콘솔에 출력했습니다.';
      console.log(json);
    }
    setTimeout(() => { $('copyNote').textContent = ''; }, 8000);
  });

  $('copyOrders').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(orderText());
      $('copyNote').textContent = '복사되었습니다.';
    } catch {
      $('copyNote').textContent = '복사 실패 — 표를 직접 선택해 복사하세요.';
    }
    setTimeout(() => { $('copyNote').textContent = ''; }, 2500);
  });

  /*
   * SVG 는 그릴 때의 폭으로 viewBox 가 박히므로, 창이 바뀌면 다시 그려야 한다.
   * 안 그러면 화면을 좁혔을 때 그림만 통째로 줄어들어 위아래에 빈 자리가 남는다
   * (폰을 가로세로로 돌리면 바로 이 꼴이 된다).
   */
  let rt = null;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => { drawCharts(); drawTrendIfVisible(); drawTrendIfVisible('strend'); }, 180);
  });
}

init();
