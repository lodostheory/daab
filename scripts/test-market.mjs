/* market.js 검증 — `node scripts/test-market.mjs` */
import { kstFields, isKrxOpen, shouldPoll, marketStatus, kstClock, kstDate } from '../dokkaebi/market.js';

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  ✅ ' + n); } else { fail++; console.log('  ❌ ' + n + ' ' + d); } };

// UTC 로 준 시각이 서울(UTC+9)로 바르게 환산되는지가 핵심이다
const at = (iso) => new Date(iso);

console.log('\n[1] 시간대 환산 — 기기가 KST 가 아니어도 서울 기준이어야 한다');
{
  const t = kstFields(at('2026-09-07T00:30:00Z'));   // 서울 09:30 월요일
  ok('UTC→KST +9시간', t.hour === 9 && t.minute === 30, `${t.hour}:${t.minute}`);
  ok('요일 판정(월=1)', t.weekday === 1, String(t.weekday));
  ok('날짜', t.year === 2026 && t.month === 9 && t.day === 7);
  ok('분 환산', t.minutes === 9 * 60 + 30, String(t.minutes));

  // 날짜 경계: UTC 로는 전날이지만 서울은 다음날
  const b = kstFields(at('2026-09-06T16:00:00Z'));   // 서울 9/7 01:00
  ok('날짜 경계 넘김', b.day === 7 && b.hour === 1, `${b.day}일 ${b.hour}시`);

  // 자정을 24시로 주는 구현 방어
  const m = kstFields(at('2026-09-06T15:00:00Z'));   // 서울 9/7 00:00
  ok('자정은 0시', m.hour === 0, String(m.hour));
  ok('시계 표기', kstClock(at('2026-09-07T00:05:00Z')) === '09:05', kstClock(at('2026-09-07T00:05:00Z')));
}

console.log('\n[2] 정규장 판정 (평일 09:00~15:30)');
{
  ok('08:59 은 장전', !isKrxOpen(at('2026-09-06T23:59:00Z')));
  ok('09:00 개장', isKrxOpen(at('2026-09-07T00:00:00Z')));
  ok('12:00 장중', isKrxOpen(at('2026-09-07T03:00:00Z')));
  ok('15:29 장중', isKrxOpen(at('2026-09-07T06:29:00Z')));
  ok('15:30 마감', !isKrxOpen(at('2026-09-07T06:30:00Z')));
  ok('16:00 마감', !isKrxOpen(at('2026-09-07T07:00:00Z')));
}

console.log('\n[3] 주말은 장중이 아니다');
{
  ok('토요일 정오', !isKrxOpen(at('2026-09-05T03:00:00Z')));   // 서울 토 12:00
  ok('일요일 정오', !isKrxOpen(at('2026-09-06T03:00:00Z')));   // 서울 일 12:00
  ok('주말엔 폴링 안 함', !shouldPoll(at('2026-09-05T03:00:00Z')));
}

console.log('\n[4] 폴링 구간 — 개장 5분 전 ~ 마감 10분 후');
{
  ok('08:54 은 아직', !shouldPoll(at('2026-09-06T23:54:00Z')));
  ok('08:55 부터', shouldPoll(at('2026-09-06T23:55:00Z')));
  ok('15:40 까지', shouldPoll(at('2026-09-07T06:40:00Z')));
  ok('15:41 부터 중단', !shouldPoll(at('2026-09-07T06:41:00Z')));
  ok('폴링 구간이 정규장을 포함', shouldPoll(at('2026-09-07T03:00:00Z')));
}

console.log('\n[5] 화면 표시용 상태');
{
  const s = (iso) => marketStatus(at(iso)).key;
  ok('주말', s('2026-09-05T03:00:00Z') === 'weekend');
  ok('장 시작 전', s('2026-09-06T22:00:00Z') === 'before');
  ok('장 시작 직전', s('2026-09-06T23:57:00Z') === 'preopen');
  ok('장중', s('2026-09-07T03:00:00Z') === 'open');
  ok('장 마감 직후', s('2026-09-07T06:35:00Z') === 'closing');
  ok('장 마감', s('2026-09-07T09:00:00Z') === 'after');
  ok('라벨이 한글', /[가-힣]/.test(marketStatus(at('2026-09-07T03:00:00Z')).label));
}

console.log('\n[kstDate] 서울 날짜 문자열');
{
  // 2026-09-08 18:00 UTC = 서울 기준 다음 날 03:00
  const d = new Date('2026-09-08T18:00:00Z');
  ok('UTC 저녁은 서울에서 다음 날', kstDate(d) === '2026-09-09', kstDate(d));
  const d2 = new Date('2026-09-08T00:30:00Z');
  ok('UTC 자정 직후는 서울에서 같은 날 오전', kstDate(d2) === '2026-09-08', kstDate(d2));
  ok('두 자리로 채운다', /^\d{4}-\d{2}-\d{2}$/.test(kstDate(new Date('2026-01-05T02:00:00Z'))),
    kstDate(new Date('2026-01-05T02:00:00Z')));
}

console.log(`\n${'─'.repeat(52)}`);
console.log(`통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
