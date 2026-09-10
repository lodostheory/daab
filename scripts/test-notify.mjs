#!/usr/bin/env node
/*
 * test-notify.mjs — 텔레그램 알림 스크립트 검증
 *
 * 이 코드는 사람이 보지 않는 동안 자동으로 돌면서 돈에 관한 신호를 보낸다.
 * 잘못된 알림은 잘못된 매매로 이어지므로, 특히 '보내면 안 되는 경우'를 확인한다.
 */
import { parseConfig, signalKey, buildMessage, sendTelegram } from './notify-rebalance.mjs';
import { computeOrders, normalizeWeights } from '../dokkaebi/engine.js';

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

console.log(`\n${'─'.repeat(52)}`);
console.log(`통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
