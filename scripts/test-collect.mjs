#!/usr/bin/env node
/*
 * test-collect.mjs — '지금 시세를 받을 때인가' 판정 검증
 *
 * 수집 워크플로는 예약 네 번과 알림 워크플로, 손으로 돌리기까지 여러 길로
 * 깨어난다. 겹쳐 떠도 헛돌지 않아야 하고, 무엇보다 **그날 종가를 놓치지 않아야**
 * 한다. 놓쳐도 아무도 알려 주지 않는 자리라(화면은 그냥 어제 순위를 보여 준다)
 * 이 파일이 대신 지킨다.
 *
 * 실행: node scripts/test-collect.mjs
 */

import { shouldCollect, kst, SETTLED_MIN } from './should-collect.mjs';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name + (detail ? ' — ' + detail : '')); }
};

/** 한국 시각 문자열을 ms 로. '2026-09-21 16:30' → Date */
const at = (s) => Date.parse(s.replace(' ', 'T') + ':00+09:00');
const decide = (o) => shouldCollect(o);

console.log('\n[1] 한국 시각으로 센다');
{
  const t = kst(at('2026-09-21 16:30'));
  ok('날짜와 분을 낸다', t.date === '2026-09-21' && t.minutes === 16 * 60 + 30, JSON.stringify(t));
  // UTC 로 세면 하루가 어긋나는 자리 — 한국 시각 09-22 00:30 은 UTC 로 09-21 15:30 이다
  const late = kst(at('2026-09-22 00:30'));
  ok('자정을 넘긴 시각도 한국 날짜로', late.date === '2026-09-22' && late.minutes === 30, JSON.stringify(late));
  ok('마감 기준은 15:40', SETTLED_MIN === 15 * 60 + 40, String(SETTLED_MIN));
}

console.log('\n[2] 받을 때');
{
  const base = { volumeDate: '2026-09-18', updatedAt: '2026-09-18T07:40:00Z' };
  for (const [label, when] of [
    ['예약 16:30', '2026-09-21 16:30'],
    ['예약 18:30', '2026-09-21 18:30'],
    ['예약 22:30', '2026-09-21 22:30'],
    ['알림이 깨움 15:45', '2026-09-21 15:45'],
    ['새벽 01:00 (전날 것이 빠졌다)', '2026-09-22 01:00'],
    ['개장 직전 08:30', '2026-09-21 08:30'],
  ]) {
    const r = decide({ ...base, now: at(when), event: 'schedule' });
    ok(`${label} → 받는다`, r.skip === false, r.why);
  }
  const empty = decide({ now: at('2026-09-21 16:30'), event: 'schedule', volumeDate: null, updatedAt: null });
  ok('자료가 아예 없으면 받는다', empty.skip === false, empty.why);
}

console.log('\n[3] 그냥 보낼 때');
{
  const done = decide({
    now: at('2026-09-21 18:30'), event: 'schedule',
    volumeDate: '2026-09-21', updatedAt: '2026-09-21T07:40:00Z',
  });
  ok('오늘 종가가 이미 들어와 있으면 건너뛴다', done.skip === true, done.why);

  for (const when of ['2026-09-21 09:00', '2026-09-21 12:55', '2026-09-21 15:39']) {
    const r = decide({ now: at(when), event: 'workflow_run', volumeDate: '2026-09-18', updatedAt: null });
    ok(`장중 ${when.slice(-5)} 에는 받지 않는다`, r.skip === true, r.why);
  }
  // 09:00 직전과 15:40 정각은 장 밖이다
  ok('08:59 는 장중이 아니다',
    decide({ now: at('2026-09-21 08:59'), event: 'workflow_run', volumeDate: '2026-09-18' }).skip === false);
  ok('15:40 정각은 받는다',
    decide({ now: at('2026-09-21 15:40'), event: 'workflow_run', volumeDate: '2026-09-18' }).skip === false);
}

console.log('\n[4] 휴장일에 여섯 번씩 되풀이하지 않는다');
{
  /*
   * 휴장일에는 새 종가가 없으므로 순위 기준일이 계속 지난 거래일에 머문다.
   * 그것만 보고 판단하면 예약이 뜰 때마다 300종목을 다시 받는다.
   */
  const holiday = { volumeDate: '2026-09-18', event: 'schedule' };
  const first = decide({ ...holiday, now: at('2026-09-21 16:30'), updatedAt: null });
  ok('마감 뒤 첫 번째는 받아 본다', first.skip === false, first.why);
  const second = decide({ ...holiday, now: at('2026-09-21 18:30'), updatedAt: at('2026-09-21 16:35') && '2026-09-21T07:35:00Z' });
  ok('같은 날 두 번째부터는 건너뛴다', second.skip === true, second.why);
  ok('이유를 휴장으로 짚는다', /휴장/.test(second.why), second.why);
}

console.log('\n[5] 개장 전에 한 번 돈 날 — 그날 종가를 놓치지 않는다');
{
  /*
   * 이 파일이 있는 까닭이다. 예약이 크게 밀려 개장 전(08:30)에 뜨면 어제 종가를
   * 다시 받고 '오늘 받았다' 는 기록만 남는다. 그 기록만 보고 오후 수집을
   * 건너뛰면 그날 종가가 통째로 빠진다 — 날짜만 적어 두면 실제로 그렇게 된다.
   */
  const morningRun = '2026-09-21T23:30:00Z';           // KST 09-22 08:30
  const afternoon = decide({
    now: at('2026-09-22 16:30'), event: 'schedule',
    volumeDate: '2026-09-18',                           // 아직 어제(금) 것
    updatedAt: morningRun,                              // 오늘 새벽에 받아는 봤다
  });
  ok('개장 전에 받아 본 날도 오후에 다시 받는다', afternoon.skip === false, afternoon.why);

  // 반대로 마감 뒤에 받아 본 것이면 건너뛰는 것이 맞다
  const afterClose = decide({
    now: at('2026-09-22 20:30'), event: 'schedule',
    volumeDate: '2026-09-18', updatedAt: '2026-09-22T07:00:00Z',   // KST 16:00
  });
  ok('마감 뒤에 받아 본 것이면 건너뛴다', afterClose.skip === true, afterClose.why);
}

console.log('\n[6] 손으로 돌릴 때는 무엇도 따지지 않는다');
{
  for (const when of ['2026-09-21 11:00', '2026-09-21 18:00']) {
    const r = decide({
      now: at(when), event: 'workflow_dispatch',
      volumeDate: '2026-09-21', updatedAt: '2026-09-21T09:00:00Z',
    });
    ok(`${when.slice(-5)} 에 손으로 돌리면 받는다`, r.skip === false, r.why);
  }
}

console.log('\n[7] 이상한 값에도 던지지 않는다');
{
  ok('updatedAt 이 망가져도', decide({ now: at('2026-09-21 16:30'), volumeDate: '2026-09-18', updatedAt: '망가짐' }).skip === false);
  ok('아무것도 안 주어도', decide({ now: at('2026-09-21 16:30') }).skip === false);
}

console.log(`\n${'─'.repeat(52)}`);
console.log(`통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
