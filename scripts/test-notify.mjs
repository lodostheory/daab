#!/usr/bin/env node
/*
 * test-notify.mjs — 텔레그램 알림 스크립트 검증
 *
 * 이 코드는 사람이 보지 않는 동안 자동으로 돌면서 돈에 관한 신호를 보낸다.
 * 잘못된 알림은 잘못된 매매로 이어지므로, 특히 '보내면 안 되는 경우'를 확인한다.
 */
import { parseConfig, signalKey, buildMessage, sendTelegram, parseShortConfig, buildShortMessage } from './notify-rebalance.mjs';
import { computeOrders, normalizeWeights, computeShortOrders } from '../dokkaebi/engine.js';

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  ✅ ' + n); } else { fail++; console.log('  ❌ ' + n + ' ' + d); } };
const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;

const CFG = {
  v: 1,
  holdings: [{ code: '005930', weight: 30 }, { code: '000660', weight: 30 }],
  cashWeight: 40,
  shares: { '005930': 50, '000660': 15 },
  cash: 4000000,
  rule: { absBand: 0, relBand: 25 },
  integerShares: true,
};

console.log('\n[1] 설정 파싱 — 잘못된 입력을 조용히 넘기지 않는가');
{
  const c = parseConfig(JSON.stringify(CFG));
  ok('정상 설정', c.holdings.length === 2 && c.cashWeight === 40 && c.cash === 4000000);
  ok('거래비용 기본값이 채워진다', c.costs.taxBps === 20, JSON.stringify(c.costs));
  ok('integerShares 는 항상 true', c.integerShares === true);
  // 앱에서 고를 수 없게 했으므로, 예전 시크릿이 false 를 들고 있어도 무시한다.
  ok('예전 시크릿의 integerShares:false 는 무시',
    parseConfig(JSON.stringify({ ...CFG, integerShares: false })).integerShares === true);

  const bad = (raw, why) => {
    try { parseConfig(raw); return false; } catch { return true; }
  };
  ok('빈 값은 거부', bad(''));
  ok('undefined 는 거부', bad(undefined));
  ok('JSON 아닌 값은 거부', bad('{종목: 삼성}'));
  ok('종목 없으면 거부', bad(JSON.stringify({ ...CFG, holdings: [] })));
  // 초단기 JSON 을 ③ 시크릿에 넣는 실수 — '비중 합계가 0' 이 아니라 어디가 바뀌었는지 말해야 한다
  const swapped = (() => { try { parseConfig(JSON.stringify({ kind: 'short', holdings: [{ code: '005930', shares: 10, base: 100000 }] })); return ''; } catch (e) { return e.message; } })();
  ok('관심종목 JSON 이 들어오면 어디에 넣어야 하는지 말한다', /DOKKAEBI_SHORT/.test(swapped) && /한국 주식/.test(swapped), swapped);
  const noweight = (() => { try { parseConfig(JSON.stringify({ holdings: [{ code: '005930' }], cashWeight: 0 })); return ''; } catch (e) { return e.message; } })();
  ok("목표비중이 없으면 '비중 합계가 0' 대신 설정을 확인하라고 말한다", /목표비중이 없습니다/.test(noweight), noweight);
  ok('6자리 아닌 코드는 걸러진다',
    parseConfig(JSON.stringify({ ...CFG, holdings: [{ code: 'ABC', weight: 10 }, { code: '005930', weight: 30 }] })).holdings.length === 1);
}

/** 주어진 가격으로 주문 결과를 만든다 */
function ordersAt(prices, cfg = parseConfig(JSON.stringify(CFG))) {
  const rawPct = {};
  cfg.holdings.forEach((h) => { rawPct[h.code] = h.weight; });
  const { targets, cashTarget } = normalizeWeights(rawPct, cfg.cashWeight);
  return computeOrders({
    holdings: cfg.shares, cash: cfg.cash, prices, targets, cashTarget,
    absBand: cfg.rule.absBand, relBand: cfg.rule.relBand,
    costs: cfg.costs, integerShares: cfg.integerShares,
  });
}

console.log('\n[2] 신호 키 — 같은 이탈을 반복해 보내지 않기 위한 기준');
{
  const a = ordersAt({ '005930': 200000, '000660': 200000 });
  const b = ordersAt({ '005930': 200000, '000660': 200000 });
  ok('같은 상황이면 같은 키', signalKey(a) === signalKey(b), signalKey(a));

  const c = ordersAt({ '005930': 400000, '000660': 200000 });
  ok('이탈이 달라지면 키도 달라진다', signalKey(a) !== signalKey(c), `${signalKey(a)} vs ${signalKey(c)}`);

  /*
   * 목표에 정확히 맞는 가격을 역산한다.
   * 총자산 T 에서 005930 이 30% → 50주 × p1 = 0.3T, 000660 30% → 15주 × p2 = 0.3T,
   * 현금 400만이 40% → T = 1,000만. 따라서 p1 = 60,000, p2 = 200,000.
   */
  const calm = ordersAt({ '005930': 60000, '000660': 200000 });
  ok('밴드 이내면 키가 비어 있다', calm.breached === false && signalKey(calm) === '',
    `breached=${calm.breached} key=${signalKey(calm)}`);
  ok('그때 총자산은 1,000만원', near(calm.total, 10000000), String(calm.total));

  // 종목 순서가 바뀌어도 같은 키여야 한다 (정렬해서 만든다)
  ok('키는 정렬되어 순서에 영향받지 않는다', signalKey(a) === signalKey(a).split('|').sort().join('|'));

  /*
   * 회귀: 키가 메시지보다 성기면 안 된다.
   *
   * 예전 키는 `코드:Math.round(이탈률)` 이었다. 이탈률 177.78% 와 178.06% 는
   * 둘 다 '178' 로 반올림되지만 주문은 64주와 65주로 다르다. 그래서 수량이
   * 바뀌었는데도 새 알림이 나가지 않았고, 손에 남은 마지막 텔레그램 메시지가
   * 화면의 주문 지시서와 어긋났다 — 사용자가 '간혹 다르게 뜬다'고 한 증상이다.
   *
   * 이제 키는 '무엇을 몇 주 사고팔라'는 지시 그 자체다. 가격을 훑으면서
   * 주문 수량이 달라지는 지점마다 키도 반드시 달라져야 한다.
   */
  const qtyOf = (r) => r.rows.filter((x) => x.side !== 'hold' && x.qty > 0)
    .map((x) => `${x.code}:${x.side}:${x.qty}`).sort().join('|');
  let mismatch = null;
  let prev = null;
  for (let p = 300000; p <= 500000; p += 500) {
    const r = ordersAt({ '005930': p, '000660': 200000 });
    if (!r.breached) { prev = null; continue; }
    const cur = { key: signalKey(r), qty: qtyOf(r) };
    if (prev && prev.qty !== cur.qty && prev.key === cur.key) {
      mismatch = `단가 ${p.toLocaleString()}: 주문은 [${prev.qty}] → [${cur.qty}] 인데 키는 그대로 (${cur.key})`;
      break;
    }
    prev = cur;
  }
  ok('주문 수량이 바뀌면 키도 반드시 바뀐다', mismatch === null, mismatch || '');

  // 반대로, 지시가 같으면 가격이 흔들려도 다시 보내지 않아야 한다
  const q1 = ordersAt({ '005930': 400000, '000660': 200000 });
  const q2 = ordersAt({ '005930': 400500, '000660': 200000 });
  if (qtyOf(q1) === qtyOf(q2)) {
    ok('지시가 같으면 키도 같다 (불필요한 재전송 없음)', signalKey(q1) === signalKey(q2),
      `${signalKey(q1)} vs ${signalKey(q2)}`);
  } else {
    ok('지시가 같으면 키도 같다 (불필요한 재전송 없음)', signalKey(q1) !== signalKey(q2),
      '이 가격대에서는 지시가 달라져 비교 불가 — 키도 달라야 한다');
  }

  // 키가 곧 지시다 — 메시지의 주문 줄과 키가 같은 것을 가리키는지
  const nm = (c) => c;
  const msgQ = buildMessage(q1, nm, { at: '-' })
    .split('\n').filter((l) => l.startsWith('매수') || l.startsWith('매도'))
    .map((l) => l.match(/([\d,]+)주/)[1].replace(/,/g, '')).sort().join(',');
  const keyQ = signalKey(q1).split('|').map((x) => x.split(':')[2]).sort().join(',');
  ok('키의 수량과 메시지의 수량이 같다', msgQ === keyQ, `${msgQ} vs ${keyQ}`);
}

console.log('\n[3] 메시지 — 사람이 보고 바로 주문할 수 있는가');
{
  const res = ordersAt({ '005930': 400000, '000660': 200000 });
  const nameOf = (c) => ({ '005930': '삼성전자', '000660': 'SK하이닉스' }[c] || c);
  const msg = buildMessage(res, nameOf, { at: '26. 9. 9. 오후 2:30', source: '네이버 실시간' });

  ok('제목이 있다', msg.startsWith('🔔 도깨비 리밸런싱 신호'));
  ok('시각이 들어간다', msg.includes('26. 9. 9. 오후 2:30'));
  ok('종목명이 코드가 아니라 이름으로', msg.includes('삼성전자'));
  ok('매도/매수 구분이 있다', /매도|매수/.test(msg));
  ok('수량·단가·금액이 있다', /\d+주  @[\d,]+원 = [\d,]+원/.test(msg), msg);
  ok('총평가금액과 현금비중', msg.includes('총 평가금액') && msg.includes('현금비중'));
  ok('예상 거래비용', msg.includes('예상 거래비용'));
  ok('시세 출처를 밝힌다', msg.includes('네이버 실시간'));
  ok('마크다운 특수문자를 쓰지 않는다 (이스케이프 사고 방지)', !/[*_`\[\]]/.test(msg), msg);

  /*
   * 현금 부족 경고. computeOrders 로는 이 상황을 만들기 어렵다 —
   * 비중 합이 1이라 현금이 목표보다 적으면 주식이 많다는 뜻이고, 그러면
   * 리밸런싱은 팔아서 현금을 늘리는 쪽이 된다. 그래서 메시지 쪽만 직접 확인한다.
   */
  const short = { ...res, cashAfter: -500000 };
  ok('현금 부족이면 경고를 붙인다', buildMessage(short, nameOf).includes('현금이 모자랍니다'));
  ok('충분하면 경고가 없다', !buildMessage(res, nameOf).includes('현금이 모자랍니다'));

  // 주문이 없는 경우(정수 주수로 조정 불가)에도 메시지가 깨지지 않아야 한다
  const noAct = { ...res, rows: res.rows.map((r) => ({ ...r, side: 'hold', qty: 0 })) };
  ok('조정할 주문이 없어도 메시지가 나온다', buildMessage(noAct, nameOf).includes('조정할 주문이 없습니다'));
}

console.log('\n[3-1] 목표 0% 종목 — 메시지가 %로 얼버무리지 않는가');
{
  // 035420 목표를 0 으로 두고 보유하게 만든다
  const cfg = parseConfig(JSON.stringify({
    ...CFG,
    holdings: [{ code: '005930', weight: 40 }, { code: '000660', weight: 30 }, { code: '035420', weight: 0 }],
    shares: { '005930': 30, '000660': 10, '035420': 50 },
  }));
  const rawPct = {}; cfg.holdings.forEach((h) => { rawPct[h.code] = h.weight; });
  const { targets, cashTarget } = normalizeWeights(rawPct, cfg.cashWeight);
  const res = computeOrders({
    holdings: cfg.shares, cash: cfg.cash,
    prices: { '005930': 270000, '000660': 500000, '035420': 180000 },
    targets, cashTarget, absBand: cfg.rule.absBand, relBand: cfg.rule.relBand,
    costs: cfg.costs, integerShares: true,
  });

  const z = res.rows.find((r) => r.code === '035420');
  ok('목표 0% 종목이 전량 정리로 잡힌다', z.mustExit === true && z.side === 'sell', `${z.side} ${z.qty}`);

  const msg = buildMessage(res, (c) => c, { at: '-' });
  ok('제목 줄이 전량 정리를 알린다', msg.includes('목표비중 0% — 전량 정리'), msg.split('\n')[3]);
  ok("'+0.0% 이탈' 같은 말이 안 나온다", !msg.includes('0.0% 이탈'), msg.split('\n')[3]);
  ok('매도 줄에 그 종목이 있다', /매도\s+035420/.test(msg), msg.split('\n').find((l) => l.startsWith('매도')) || '(없음)');

  // 키에도 들어가야 새 알림이 나간다
  ok('신호 키에 포함된다', signalKey(res).includes('035420:sell:50'), signalKey(res));
}

console.log('\n[3-2] 설정 기준일 — 시크릿이 낡았는지 알아챌 수 있는가');
{
  const res = ordersAt({ '005930': 400000, '000660': 200000 });
  const nm = (c) => c;

  // 없으면 아예 찍지 않는다 (없는 정보를 지어내지 않는다)
  ok('설정 기준일이 없으면 줄도 없다', !buildMessage(res, nm, { at: '-' }).includes('설정 기준'));

  const fresh = buildMessage(res, nm, { at: '-', configAt: '2026-09-10T00:00:00Z', configDays: 1 });
  ok('있으면 날짜를 찍는다', fresh.includes('설정 기준: 2026-09-10'), fresh.split('\n').slice(-2).join(' / '));
  ok('며칠 전인지도 알려 준다', fresh.includes('(1일 전)'));
  ok('최근 설정이면 경고는 없다', !fresh.includes('오래됐습니다'));

  const stale = buildMessage(res, nm, { at: '-', configAt: '2026-08-01T00:00:00Z', configDays: 41 });
  ok('오래됐으면 경고한다', stale.includes('⚠️ 설정이 오래됐습니다'), stale.split('\n').slice(-1)[0]);

  // 14일이 경계
  ok('13일은 경고 없음', !buildMessage(res, nm, { at: '-', configAt: 'x', configDays: 13 }).includes('오래됐습니다'));
  ok('14일부터 경고', buildMessage(res, nm, { at: '-', configAt: 'x', configDays: 14 }).includes('오래됐습니다'));

  // parseConfig 가 exportedAt 을 흘리지 않는가
  const c = parseConfig(JSON.stringify({ ...CFG, exportedAt: '2026-09-01T05:00:00.000Z' }));
  ok('parseConfig 가 exportedAt 을 지킨다', c.exportedAt === '2026-09-01T05:00:00.000Z', c.exportedAt);
  ok('없으면 빈 문자열', parseConfig(JSON.stringify(CFG)).exportedAt === '');
}

console.log('\n[4] 전송 — 실패를 조용히 삼키지 않는가');
{
  let sent = null;
  const okFetch = async (url, init) => { sent = { url, body: JSON.parse(init.body) }; return { ok: true, json: async () => ({ ok: true }) }; };
  await sendTelegram('TOKEN', '123', '안녕', okFetch);
  ok('올바른 주소로 보낸다', sent.url === 'https://api.telegram.org/botTOKEN/sendMessage', sent.url);
  ok('chat_id 와 본문을 담는다', sent.body.chat_id === '123' && sent.body.text === '안녕');
  ok('parse_mode 를 쓰지 않는다', sent.body.parse_mode === undefined);

  const badFetch = async () => ({ ok: false, status: 401, json: async () => ({ ok: false, description: 'Unauthorized' }) });
  let threw = false;
  try { await sendTelegram('X', '1', 'y', badFetch); } catch (e) { threw = /401|Unauthorized/.test(e.message); }
  ok('HTTP 오류는 예외로 올린다', threw);

  // 200 인데 ok:false 인 경우도 텔레그램은 실패다
  const sneaky = async () => ({ ok: true, json: async () => ({ ok: false, description: 'chat not found' }) });
  let threw2 = false;
  try { await sendTelegram('X', '1', 'y', sneaky); } catch (e) { threw2 = /chat not found/.test(e.message); }
  ok('200 이어도 ok:false 면 실패로 본다', threw2);
}

console.log('\n[5] 화면과 같은 계산인가 — 앱의 currentOrders 와 같은 인자로 같은 결과');
{
  const prices = { '005930': 400000, '000660': 200000 };
  const res = ordersAt(prices);
  const total = 50 * 400000 + 15 * 200000 + 4000000;
  ok('총 평가금액이 손계산과 일치', near(res.total, total), `${res.total} vs ${total}`);
  const row = res.rows.find((r) => r.code === '005930');
  ok('현재비중이 손계산과 일치', near(row.weightNow, (50 * 400000) / total, 1e-12));
  ok('이탈 종목만 주문이 난다', res.rows.every((r) => r.breached || (r.side === 'hold' && r.qty === 0)));
}

console.log('\n[6] 초단기 설정 — DOKKAEBI_SHORT');
{
  const SHORT = {
    v: 1, kind: 'short', exportedAt: '2026-09-18T00:00:00.000Z',
    holdings: [{ code: '005930', shares: 10, base: 100000 }, { code: '000660', shares: 5, base: 200000 }],
    rule: { takePct: 20, stopPct: 10 },
  };
  const c = parseShortConfig(JSON.stringify(SHORT));
  ok('정상 설정', c.holdings.length === 2 && c.rule.takePct === 20 && c.rule.stopPct === 10);
  ok('기준단가·주수가 숫자로 들어온다', c.holdings[0].base === 100000 && c.holdings[0].shares === 10);
  ok('거래비용 기본값이 채워진다', c.costs.taxBps === 20);
  const bad = (raw) => { try { parseShortConfig(raw); return false; } catch { return true; } };
  ok('빈 값은 거부', bad(''));
  ok('종목 없으면 거부', bad(JSON.stringify({ ...SHORT, holdings: [] })));
  /*
   * ③ 의 JSON 을 초단기 시크릿에 잘못 넣는 실수. 기준단가가 없어 모든 종목이
   * '판정 불가'가 되어 영영 조용해진다 — 조용히 넘어가지 않고 거부해야 한다.
   */
  ok("③ 의 설정(kind 없음)을 넣으면 거부한다", bad(JSON.stringify(CFG)));
  ok('규칙이 빠지면 기본 +20/−10', (() => { const x = parseShortConfig(JSON.stringify({ ...SHORT, rule: undefined })); return x.rule.takePct === 20 && x.rule.stopPct === 10; })());

  const nameOf = (x) => ({ '005930': '삼성전자', '000660': 'SK하이닉스' }[x] || x);
  // +25% 익절, −12% 손절
  const res = computeShortOrders({ holdings: c.holdings, prices: { '005930': 125000, '000660': 176000 }, ...c.rule, costs: c.costs });
  const msg = buildShortMessage(res, c.rule, nameOf, { at: '테스트 시각', source: '네이버 실시간', configAt: c.exportedAt, configDays: 0 });
  console.log('   ' + msg.split('\n').join('\n   '));
  ok('제목이 도깨비 알림과 다르다', /한국 주식/.test(msg.split('\n')[0]) && !/리밸런싱 신호/.test(msg));
  ok('익절 매도 줄 — 전량 10주 @125,000', /매도\(익절\)\s+삼성전자\(005930\)\s+10주\s+@125,000원 = 1,250,000원/.test(msg));
  ok('손절 매도 줄 — 전량 5주 @176,000', /매도\(손절\)\s+SK하이닉스\(000660\)\s+5주\s+@176,000원 = 880,000원/.test(msg));
  ok('기준단가와 수익률을 같이 적는다', /기준 100,000원 → \+25\.0%/.test(msg) && /기준 200,000원 → -12\.0%/.test(msg));
  ok('매도 금액 합 2,130,000', /매도 금액 2,130,000원/.test(msg));
  ok('기준단가 대비 손익 +250,000 −120,000 = +130,000', /대비 \+130,000원/.test(msg));
  ok('판 뒤 설정을 갱신하라고 말한다', /다시 내보내세요/.test(msg));
  ok('설정 기준일이 찍힌다', /설정 기준: 2026-09-18/.test(msg));

  // 신호는 났는데 주수가 0 — 팔 것이 없다고 분명히 말한다
  const zero = computeShortOrders({ holdings: [{ code: '005930', shares: 0, base: 100000 }], prices: { '005930': 125000 } });
  const zmsg = buildShortMessage(zero, c.rule, nameOf);
  ok('주수 0 이면 주수를 넣으라고 말한다', /보유 주수가 적혀 있지 않습니다/.test(zmsg) && /삼성전자\(005930\) \+25\.0%/.test(zmsg), zmsg);

  // 선 안이면 breached 가 아니다 — 보내면 안 되는 경우
  const calm = computeShortOrders({ holdings: c.holdings, prices: { '005930': 110000, '000660': 190000 }, ...c.rule });
  ok('+10% / −5% 는 신호가 아니다', calm.breached === false && calm.rows.every((r) => !r.signal));
}

console.log(`\n${'─'.repeat(52)}`);
console.log(`통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
