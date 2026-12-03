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

import { shouldCollect, kst, SETTLED_MIN, INVESTOR_MIN } from './should-collect.mjs';
import { findPrunable, STALE_DAYS } from './fetch-prices.mjs';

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
  const base = { volumeDate: '2026-09-18', foreignDate: '2026-09-18', updatedAt: '2026-09-18T07:40:00Z' };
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
    volumeDate: '2026-09-21', foreignDate: '2026-09-21', updatedAt: '2026-09-21T07:40:00Z',
  });
  ok('종가도 투자자별도 오늘 것이면 건너뛴다', done.skip === true, done.why);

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

console.log('\n[5-2] 투자자별은 저녁에야 올라온다');
{
  /*
   * 이 절이 있는 까닭. 종가·거래량은 장 마감 직후에 오지만 투자자별 순매수는
   * 저녁에야 올라온다 — 2026-09-22 16:23 수집에서 네이버가 준 마지막 줄은
   * 09-21 이었고 17:33 에도 그대로였다(전날 23:33 에는 있었다). 그런데 '오늘
   * 종가가 있으면 건너뛴다' 는 규칙이 저녁 수집까지 막아, 외국인 순위가 하루
   * 내내 전 거래일 기준으로 남았다.
   */
  const day = { volumeDate: '2026-09-22', foreignDate: '2026-09-21', event: 'schedule' };
  const early = decide({ ...day, now: at('2026-09-22 16:30') });
  ok('마감 직후에는 받아 봐야 없으므로 건너뛴다', early.skip === true, early.why);

  const evening = decide({ ...day, now: at('2026-09-22 18:30') });
  ok('저녁이면 다시 받는다', evening.skip === false, evening.why);
  ok('그때는 투자자별만 받는다', evening.mode === 'investor', evening.mode);

  const late = decide({ ...day, now: at('2026-09-22 22:30') });
  ok('늦은 시각도 마찬가지', late.skip === false && late.mode === 'investor', late.why);

  // 다 들어오면 그 뒤로는 조용하다
  const full = decide({ volumeDate: '2026-09-22', foreignDate: '2026-09-22', event: 'schedule',
    now: at('2026-09-22 20:30') });
  ok('둘 다 오늘 것이면 더 받지 않는다', full.skip === true, full.why);

  // 장중에는 그 무엇도 받지 않는다 — 투자자별을 메우러 가지도 않는다
  const noon = decide({ ...day, now: at('2026-09-22 12:00') });
  ok('장중에는 메우러도 가지 않는다', noon.skip === true && /장중/.test(noon.why), noon.why);

  ok('메우러 가는 시각은 18:00', INVESTOR_MIN === 18 * 60, String(INVESTOR_MIN));

  // 종가부터 없으면 투자자별만 받아서는 안 된다 — 통째로 받아야 한다
  const nothing = decide({ volumeDate: '2026-09-18', foreignDate: '2026-09-18', event: 'schedule',
    now: at('2026-09-22 18:30') });
  ok('종가가 빠진 날은 통째로 받는다', nothing.skip === false && nothing.mode === 'full', nothing.mode);
}

console.log('\n[6] 손으로 돌릴 때는 무엇도 따지지 않는다');
{
  for (const when of ['2026-09-21 11:00', '2026-09-21 18:00']) {
    const r = decide({
      now: at(when), event: 'workflow_dispatch',
      volumeDate: '2026-09-21', foreignDate: '2026-09-21', updatedAt: '2026-09-21T09:00:00Z',
    });
    ok(`${when.slice(-5)} 에 손으로 돌리면 받는다`, r.skip === false && r.mode === 'full', r.why);
  }
}

console.log('\n[7] 이상한 값에도 던지지 않는다');
{
  ok('updatedAt 이 망가져도', decide({ now: at('2026-09-21 16:30'), volumeDate: '2026-09-18', updatedAt: '망가짐' }).skip === false);
  ok('아무것도 안 주어도', decide({ now: at('2026-09-21 16:30') }).skip === false);
}

console.log('\n[8] 멈춘 시세 파일 — 목록 밖 종목·상장폐지 종목을 걸러낸다');
{
  const live = Array.from({ length: 60 }, (_, i) => ({ code: String(100000 + i), name: 'S' + i, to: '2026-12-02' }));
  const uni = live.map((s) => s.code);
  const codes = (l) => l.map((s) => s.code).join();
  // 실제로 있었던 두 경우: 069500(목록에서 빠짐, 09-04) · 046070(정리매매 끝, 09-18)
  let r = findPrunable([...live, { code: '069500', name: 'KODEX 200', to: '2026-09-04' }, { code: '046070', name: '코다코', to: '2026-09-18' }], [...uni, '046070']);
  ok('기준일은 가장 많은 파일이 끝나는 날', r.ref === '2026-12-02', r.ref);
  ok('목록에 없는 069500 은 목록 밖', codes(r.orphans) === '069500', codes(r.orphans));
  ok('목록에 있어도 석 달 멈춘 046070 은 멈춘 것', codes(r.stale) === '046070', codes(r.stale));
  ok('둘뿐이면 지운다', r.skipped === false);
  // 며칠 늦은 종목(연휴·하루 늦게 올라온 것)은 건드리지 않는다 — 딱 14일(11-18)까지는 둔다
  r = findPrunable([...live, { code: '200000', name: '늦음', to: '2026-11-18' }, { code: '200001', name: '멈춤', to: '2026-11-17' }], [...uni, '200000', '200001']);
  ok(`${STALE_DAYS}일까지는 두고 넘으면 멈춘 것`, codes(r.stale) === '200001' && STALE_DAYS === 14, codes(r.stale));
  // 가장 늦은 날이 아니라 최빈값 — 이상하게 앞선 파일 하나에 끌려가지 않는다
  r = findPrunable([...live, { code: '300000', name: '이상', to: '2027-06-01' }], [...uni, '300000']);
  ok('앞서 나간 파일 하나에 기준이 끌려가지 않는다', r.ref === '2026-12-02' && r.stale.length === 0);
  // 원천이 이상해 여러 종목이 한꺼번에 멈춘 것처럼 보이면(60개 중 6개) 아무것도 지우지 않는다
  const many = live.map((s, i) => (i < 6 ? { ...s, to: '2026-08-01' } : s));
  r = findPrunable(many, uni);
  ok('너무 많으면(5% 넘게) 지우지 않는다', r.skipped === true);
  ok('목록이 비어도 던지지 않는다', findPrunable([], []).skipped === false);
}

console.log(`\n${'─'.repeat(52)}`);
console.log(`통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
