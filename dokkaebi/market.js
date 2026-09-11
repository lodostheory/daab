/*
 * market.js — 한국 거래소 장 시간 판정
 *
 * 자동 갱신이 장 마감 뒤에도 계속 돌면 네이버만 두드리고 얻는 게 없다.
 * 사용자의 기기 시간대가 KST 가 아닐 수 있으므로 Intl 로 서울 시각을 뽑는다.
 *
 * ⚠ 공휴일은 알 수 없다. 임시공휴일까지 담은 달력을 앱에 넣어 두면 금방
 *   틀리기 때문에 넣지 않았다. 휴장일에는 가격이 그대로 돌아올 뿐이라
 *   해가 되지는 않는다.
 */

const FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Seoul',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hourCycle: 'h23',          // hour12:false 는 자정을 24 로 주는 구현이 있다
  weekday: 'short',
});

const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** 서울 기준 날짜·시각 조각 */
export function kstFields(date = new Date()) {
  const p = {};
  for (const part of FMT.formatToParts(date)) p[part.type] = part.value;
  const hour = +p.hour % 24;
  return {
    year: +p.year, month: +p.month, day: +p.day,
    hour, minute: +p.minute, second: +p.second,
    weekday: WD[p.weekday],
    minutes: hour * 60 + +p.minute,   // 자정부터 흐른 분
  };
}

/* KRX 정규장 09:00 ~ 15:30 */
export const OPEN_MIN = 9 * 60;
export const CLOSE_MIN = 15 * 60 + 30;

/** 지금이 정규장 시간인가 (주말 제외, 공휴일은 판단 못 함) */
export function isKrxOpen(date = new Date()) {
  const t = kstFields(date);
  if (t.weekday === 0 || t.weekday === 6) return false;
  return t.minutes >= OPEN_MIN && t.minutes < CLOSE_MIN;
}

/**
 * 자동 갱신을 돌려도 되는 구간인가.
 * 개장 직전 5분과 마감 직후 10분을 포함한다. 동시호가로 결정된 시·종가가
 * 반영되는 시점을 놓치지 않기 위해서다.
 */
export function shouldPoll(date = new Date()) {
  const t = kstFields(date);
  if (t.weekday === 0 || t.weekday === 6) return false;
  return t.minutes >= OPEN_MIN - 5 && t.minutes <= CLOSE_MIN + 10;
}

/** 화면에 보여줄 장 상태 */
export function marketStatus(date = new Date()) {
  const t = kstFields(date);
  if (t.weekday === 0 || t.weekday === 6) return { key: 'weekend', label: '주말 휴장' };
  if (t.minutes < OPEN_MIN - 5) return { key: 'before', label: '장 시작 전' };
  if (t.minutes < OPEN_MIN) return { key: 'preopen', label: '장 시작 직전' };
  if (t.minutes < CLOSE_MIN) return { key: 'open', label: '장중' };
  if (t.minutes <= CLOSE_MIN + 10) return { key: 'closing', label: '장 마감 직후' };
  return { key: 'after', label: '장 마감' };
}

/** 'YYYY-MM-DD' 서울 날짜. 이평선에 오늘 값을 얹을 때 기준일로 쓴다. */
export function kstDate(date = new Date()) {
  const t = kstFields(date);
  return `${t.year}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}`;
}

/** 'HH:MM' 서울 시각 */
export function kstClock(date = new Date()) {
  const t = kstFields(date);
  return String(t.hour).padStart(2, '0') + ':' + String(t.minute).padStart(2, '0');
}
