#!/usr/bin/env node
/*
 * notify-rebalance.mjs — 밴드를 벗어나면 텔레그램으로 주문 지시서를 보낸다
 *
 * 왜 필요한가: 앱의 이탈 판정과 알림은 브라우저 안에서만 돈다. 탭을 닫으면
 * 아무 일도 일어나지 않는다. 이 스크립트는 GitHub Actions 에서 장중 주기적으로
 * 돌면서, 보고 있지 않을 때도 대신 검사해 준다.
 *
 * 계산은 앱과 같은 코드를 쓴다 — 워커의 collectPrices(시세)와 엔진의
 * computeOrders(주문). 화면에서 보는 것과 다른 결과가 나오면 안 되기 때문이다.
 *
 * 환경변수
 *   DOKKAEBI_PORTFOLIO   앱 ③ 의 '알림 설정 내보내기' 가 만든 JSON (GitHub Secret)
 *   DOKKAEBI_SHORT       앱 한국 주식(예전 이름 관심종목·초단기) 의 '알림 설정 내보내기' 가 만든 JSON (선택)
 *                        — 둘은 따로 검사하고 따로 보낸다. 하나만 있어도 된다.
 *   TELEGRAM_TOKEN       @BotFather 가 준 봇 토큰
 *   TELEGRAM_CHAT_ID     받을 대화방 id
 *   NOTIFY_STATE         직전 신호를 적어 두는 파일 경로 (선택)
 *
 * 사용법
 *   node scripts/notify-rebalance.mjs            # 검사 후 이탈이면 전송
 *   node scripts/notify-rebalance.mjs --dry-run  # 보내지 않고 메시지만 출력
 *
 * 중복 억제는 없다 — 밴드를 벗어나 있으면 돌 때마다 보낸다. 직전 신호는 여전히
 * 적어 두지만, 보낼지 말지를 가르는 데 쓰지 않고 로그에 '같은 신호인지' 만
 * 알려 준다. 다시 억제하고 싶으면 main() 의 그 한 줄을 조건문으로 되돌리면 된다.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeOrders, normalizeWeights, DEFAULT_COSTS, driftSeverity, driftLabel,
  computeShortOrders, DEFAULT_SHORT_RULE,
} from '../dokkaebi/engine.js';
import { collectPrices, CODE_RE } from '../worker.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const has = (n) => process.argv.includes('--' + n);
const DRY = has('dry-run');
const STATE = process.env.NOTIFY_STATE || path.join(ROOT, '.notify-state', 'last.json');

const won = (v) => Math.round(v).toLocaleString('ko-KR');
const kst = () => new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short',
}).format(new Date());

/* ───────────────────────────── 설정 읽기 ───────────────────────────── */

export function parseConfig(raw) {
  if (!raw || !String(raw).trim()) {
    throw new Error('DOKKAEBI_PORTFOLIO 가 비어 있습니다. 앱 ③ 탭의 "알림 설정 내보내기"로 만든 JSON을 넣으세요.');
  }
  let c;
  try { c = JSON.parse(raw); } catch (e) {
    throw new Error('DOKKAEBI_PORTFOLIO 가 올바른 JSON 이 아닙니다: ' + e.message);
  }
  /*
   * 반대 방향의 실수 — 초단기 JSON 을 DOKKAEBI_PORTFOLIO 에 넣은 경우. 목표비중이
   * 없어 '비중 합계가 0' 이라는 엉뚱한 말로 죽는다(실제로 그랬다). 무엇이 어디에
   * 잘못 들어갔는지 그대로 말한다.
   */
  if (c.kind === 'short') {
    throw new Error('DOKKAEBI_PORTFOLIO 에 든 JSON 이 한국 주식(예전 이름 관심종목·초단기) 설정입니다(kind:"short"). '
      + '이건 DOKKAEBI_SHORT 에 넣고, DOKKAEBI_PORTFOLIO 에는 ③ 리밸런싱 탭의 "알림 설정 내보내기"를 넣으세요.');
  }
  const holdings = (c.holdings || []).filter((h) => /^\d{6}$/.test(String(h.code)));
  if (!holdings.length) throw new Error('설정에 종목이 없습니다.');
  // 목표비중이 하나도 없으면 normalizeWeights 가 '비중 합계가 0' 으로 던진다. 여기서 먼저 말한다.
  const wsum = holdings.reduce((a, h) => a + (Number(h.weight) || 0), 0) + (Number(c.cashWeight) || 0);
  if (!(wsum > 0)) {
    throw new Error('설정에 목표비중이 없습니다(합계 0). ③ 리밸런싱 탭의 "알림 설정 내보내기"로 만든 JSON 이 맞는지 확인하세요.');
  }
  return {
    holdings,
    // 언제 내보낸 설정인지. 시크릿은 스냅샷이라 앱에서 주수·현금·밴드를 고치고
    // 다시 내보내지 않으면 낡는다. 그러면 텔레그램이 화면과 다른 지시를 보낸다 —
    // 메시지에 이 날짜를 찍어 사용자가 바로 알아채게 한다.
    exportedAt: typeof c.exportedAt === 'string' ? c.exportedAt : '',
    cashWeight: Number(c.cashWeight) || 0,
    shares: c.shares || {},
    cash: Number(c.cash) || 0,
    rule: { absBand: Number(c.rule?.absBand) || 0, relBand: Number(c.rule?.relBand) || 0 },
    costs: { ...DEFAULT_COSTS, ...(c.costs || {}) },
    // 국내 주식은 1주 단위다. 앱에서 고를 수 없게 했으므로 여기서도 고정한다 —
    // 예전에 내보낸 시크릿에 false 가 들어 있어도 화면과 다른 지시가 나오면 안 된다.
    integerShares: true,
  };
}

/* ─────────────────────── 초단기 설정 (DOKKAEBI_SHORT) ─────────────────────── */

/**
 * 초단기 탭이 내보낸 JSON. 도깨비 설정과 모양이 다르다 — 목표비중·현금이 없고
 * 종목마다 기준단가(base)가 있다. 앱과 같은 computeShortOrders 로 판정한다.
 */
export function parseShortConfig(raw) {
  if (!raw || !String(raw).trim()) {
    throw new Error('DOKKAEBI_SHORT 가 비어 있습니다. 앱 한국 주식 탭의 "알림 설정 내보내기"로 만든 JSON을 넣으세요.');
  }
  let c;
  try { c = JSON.parse(raw); } catch (e) {
    throw new Error('DOKKAEBI_SHORT 가 올바른 JSON 이 아닙니다: ' + e.message);
  }
  // ③ 의 JSON 을 여기에 잘못 넣으면 기준단가가 없어 아무 판정도 못 한다. 조용히 넘기지 않는다.
  if (c.kind !== 'short') {
    throw new Error('DOKKAEBI_SHORT 에 든 JSON 이 한국 주식 설정이 아닙니다 (kind 가 "short" 가 아님). ③ 의 설정과 바뀌어 들어간 것은 아닌지 확인하세요.');
  }
  const holdings = (c.holdings || [])
    // 한국 주식에는 ETF 도 담긴다 — 0167A0 처럼 영문이 섞인 코드도 받는다
    .filter((h) => CODE_RE.test(String(h.code)))
    .map((h) => ({ code: String(h.code), shares: Number(h.shares) || 0, base: Number(h.base) || 0 }));
  if (!holdings.length) throw new Error('한국 주식 설정에 종목이 없습니다.');
  return {
    holdings,
    exportedAt: typeof c.exportedAt === 'string' ? c.exportedAt : '',
    rule: {
      takePct: Number.isFinite(Number(c.rule?.takePct)) ? Number(c.rule.takePct) : DEFAULT_SHORT_RULE.takePct,
      stopPct: Number.isFinite(Number(c.rule?.stopPct)) ? Number(c.rule.stopPct) : DEFAULT_SHORT_RULE.stopPct,
    },
    costs: { ...DEFAULT_COSTS, ...(c.costs || {}) },
  };
}

/** 초단기 메시지 — 익절선·손절선에 닿은 종목의 전량 매도 지시 */
export function buildShortMessage(res, rule, nameOf, meta = {}) {
  const acts = res.rows.filter((r) => r.qty > 0);
  const flagged = res.rows.filter((r) => r.signal);
  const pct = (v) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`;

  const L = [];
  L.push('도깨비 한국 주식 — 매도 신호');
  L.push(meta.at || kst());
  L.push('');
  L.push(`기준 +${rule.takePct}% 익절 / −${rule.stopPct}% 손절 · 전량 매도`);
  L.push('');
  if (!acts.length) {
    // 신호는 났는데 주수가 0 인 경우. 앱에 주수를 안 적은 것이니 그 말을 한다.
    L.push('(신호가 난 종목에 보유 주수가 적혀 있지 않습니다 — 앱에서 주수를 넣고 다시 내보내세요)');
    for (const r of flagged) L.push(`  ${nameOf(r.code)}(${r.code}) ${pct(r.ret)} — ${r.signal === 'take' ? '익절선' : '손절선'}`);
  } else {
    for (const r of acts) {
      L.push(`매도(${r.signal === 'take' ? '익절' : '손절'})  ${nameOf(r.code)}(${r.code})  `
        + `${r.qty.toLocaleString()}주  @${won(r.price)}원 = ${won(r.amount)}원`);
      L.push(`         기준 ${won(r.base)}원 → ${pct(r.ret)}`);
    }
    const sellAmt = acts.reduce((a, r) => a + r.amount, 0);
    const gain = acts.reduce((a, r) => a + (r.price - r.base) * r.qty, 0);
    L.push('');
    L.push(`매도 금액 ${won(sellAmt)}원 · 기준단가 대비 ${gain >= 0 ? '+' : ''}${won(gain)}원 · 예상 거래비용 ${won(res.estCost)}원`);
  }
  L.push('');
  L.push('판 뒤에는 앱에서 삭제하거나 기준을 재설정하고 설정을 다시 내보내세요. 그대로 두면 다음 검사에도 같은 신호가 옵니다.');

  if (meta.source || meta.configAt) L.push('');
  if (meta.source) L.push(`시세: ${meta.source}`);
  if (meta.configAt) {
    const days = meta.configDays;
    L.push(`설정 기준: ${String(meta.configAt).slice(0, 10)}`
      + (Number.isFinite(days) ? ` (${days}일 전)` : ''));
  }
  return L.join('\n');
}

/* ─────────────────────────── 메시지 만들기 ─────────────────────────── */

/**
 * 이번 신호를 한 줄로 요약한 키. 같은 지시가 매시간 반복해서 오지 않도록
 * 직전에 보낸 키와 비교한다.
 *
 * 키는 '무엇을 몇 주 사고팔라'는 지시 그 자체다. 예전에는 이탈률을 정수 %로
 * 반올림해서 썼는데(`코드:Math.round(driftRel)`), 그러면 키보다 메시지가
 * 촘촘해서 문제가 생겼다 — 이탈률 177.78% 와 178.06% 는 둘 다 '178'이지만
 * 주문은 64주와 65주로 다르다. 수량이 바뀌었는데 새 알림이 안 나가고, 손에
 * 남은 마지막 메시지가 화면의 주문 지시서와 어긋났다.
 *
 * 이제 앱의 브라우저 알림(notifyOrders)과 같은 기준을 쓴다. 두 알림 경로가
 * 다른 규칙으로 돌면 어느 쪽이 맞는지 알 수 없다.
 */
export function signalKey(res) {
  if (!res.breached) return '';
  const acts = res.rows.filter((r) => r.side !== 'hold' && r.qty > 0);
  /*
   * 밴드는 벗어났지만 정수 주수로는 낼 주문이 없는 경우. 메시지도 '조정할
   * 주문이 없다'고 나가고 그 내용은 이탈률이 조금 흔들려도 그대로이므로,
   * 종목 구성만 키로 삼는다.
   */
  if (!acts.length) {
    return 'noop:' + res.rows.filter((r) => r.breached).map((r) => r.code).sort().join(',');
  }
  return acts.map((r) => `${r.code}:${r.side}:${r.qty}`).sort().join('|');
}

export function buildMessage(res, nameOf, meta = {}) {
  const breached = res.rows.filter((r) => r.breached);
  const acts = res.rows.filter((r) => r.side !== 'hold' && r.qty > 0);
  const worst = breached.reduce((a, r) => (driftSeverity(r) > driftSeverity(a) ? r : a), breached[0]);

  const L = [];
  L.push('🔔 도깨비 리밸런싱 신호');
  L.push(meta.at || kst());
  L.push('');
  L.push((worst.mustExit
    ? `${nameOf(worst.code)} 목표비중 0% — 전량 정리`
    : `${nameOf(worst.code)} ${driftLabel(worst)} 이탈`)
    + (breached.length > 1 ? ` 외 ${breached.length - 1}종목` : ''));
  L.push('');

  if (!acts.length) {
    L.push('(정수 주수로는 조정할 주문이 없습니다)');
  } else {
    for (const r of acts) {
      L.push(`${r.side === 'buy' ? '매수' : '매도'}  ${nameOf(r.code)}(${r.code})  `
        + `${r.qty.toLocaleString()}주  @${won(r.price)}원 = ${won(r.amount)}원`);
    }
  }
  L.push('');
  L.push(`총 평가금액 ${won(res.total)}원 · 현금비중 ${(res.cashNow * 100).toFixed(1)}% (목표 ${(res.cashTarget * 100).toFixed(1)}%)`);
  L.push(`예상 거래비용 ${won(res.estCost)}원 · 주문 후 현금 ${won(res.cashAfter)}원`);
  if (res.cashAfter < 0) L.push('⚠️ 현금이 모자랍니다. 매수 수량을 줄여야 합니다.');

  if (meta.source || meta.configAt) L.push('');
  if (meta.source) L.push(`시세: ${meta.source}`);
  /*
   * 설정이 언제 것인지 밝힌다. 보유 주수·현금·밴드는 시크릿에 담긴 스냅샷이라,
   * 앱에서 고치고 다시 내보내지 않으면 이 알림만 옛 값으로 계산한다. 그러면
   * 화면의 주문 지시서와 어긋나는데, 날짜가 찍혀 있지 않으면 알아챌 방법이 없다.
   */
  if (meta.configAt) {
    const days = meta.configDays;
    L.push(`설정 기준: ${String(meta.configAt).slice(0, 10)}`
      + (Number.isFinite(days) ? ` (${days}일 전)` : ''));
    if (Number.isFinite(days) && days >= 14) {
      L.push('⚠️ 설정이 오래됐습니다. 보유 주수나 현금이 바뀌었다면 앱에서 다시 내보내세요.');
    }
  }
  return L.join('\n');
}

/* ─────────────────────────────── 전송 ─────────────────────────────── */

export async function sendTelegram(token, chatId, text, f = fetch) {
  const res = await f(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // parse_mode 를 쓰지 않는다. 종목명에 특수문자가 있어도 이스케이프 걱정이 없다.
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.ok === false) {
    throw new Error(`텔레그램 전송 실패 ${res.status} ${j.description || ''}`.trim());
  }
  return j;
}

/* ─────────────────────────────── 본체 ─────────────────────────────── */

async function readState() {
  try { return JSON.parse(await readFile(STATE, 'utf8')); } catch { return {}; }
}
async function writeState(s) {
  await mkdir(path.dirname(STATE), { recursive: true });
  await writeFile(STATE, JSON.stringify(s, null, 1) + '\n', 'utf8');
}

/** 종목명 — universe.json 과 ETF 목록(etf.json)에서. 둘 다 없으면 코드로 표시 */
async function loadNames() {
  const names = {};
  const read = async (f) => JSON.parse(await readFile(path.join(ROOT, 'dokkaebi', 'data', f), 'utf8'));
  try { for (const s of (await read('universe.json')).stocks) names[s.code] = s.name; } catch { /* 없으면 코드로 */ }
  try { for (const e of (await read('etf.json')).etfs) if (!names[e.code]) names[e.code] = e.name; } catch { /* 없으면 코드로 */ }
  return (c) => names[c] || c;
}

const srcLabelOf = (source) => (source === 'naver-realtime' ? '네이버 실시간'
  : source === 'naver-daily' ? '네이버 당일 종가' : '네이버 실시간+종가');

const daysSince = (iso) => (iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86400000) : undefined);

async function send(text) {
  console.log('\n' + text + '\n');
  if (DRY) { console.log('dry-run — 보내지 않았습니다.'); return false; }
  const token = process.env.TELEGRAM_TOKEN;
  const chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) throw new Error('TELEGRAM_TOKEN / TELEGRAM_CHAT_ID 가 설정되지 않았습니다.');
  await sendTelegram(token, chat, text);
  console.log('✅ 텔레그램 전송 완료');
  return true;
}

/**
 * ⚡ 초단기 — 기준단가 대비 익절·손절. ③ 과 따로 검사하고 따로 보낸다.
 * 중복 억제는 여기도 없다: 선에 닿아 있으면 돌 때마다 보낸다(팔고 나서
 * 설정을 갱신하라는 뜻이다).
 */
async function runShort(raw) {
  const cfg = parseShortConfig(raw);
  const codes = cfg.holdings.map((h) => h.code);
  console.log(`\n[한국 주식] 서울 ${kst()} · ${codes.length}종목 검사`);

  const { prices, source, errors } = await collectPrices(codes);
  const missing = codes.filter((c) => !(prices[c] && prices[c].price > 0));
  if (missing.length) {
    // 시세가 없는 종목은 수익률을 못 재므로 그 종목만 빼고 본다 — 나머지 신호까지 묻히면 안 된다.
    console.log(`[한국 주식] 시세를 받지 못한 종목은 이번에 건너뜁니다: ${missing.join(', ')}`);
    if (errors && Object.keys(errors).length) console.log('오류:', JSON.stringify(errors));
  }
  const px = {};
  for (const c of codes) if (prices[c] && prices[c].price > 0) px[c] = prices[c].price;

  const res = computeShortOrders({
    holdings: cfg.holdings.filter((h) => px[h.code] > 0),
    prices: px, takePct: cfg.rule.takePct, stopPct: cfg.rule.stopPct, costs: cfg.costs,
  });
  const flagged = res.rows.filter((r) => r.signal);
  if (!flagged.length) {
    const rets = res.rows.filter((r) => r.ret !== null).map((r) => (r.ret * 100).toFixed(1) + '%');
    console.log(`[한국 주식] 선 안 — 보낼 것 없음 (수익률 ${rets.join(', ') || '-'})`);
    return;
  }
  const nameOf = await loadNames();
  const text = buildShortMessage(res, cfg.rule, nameOf, {
    at: kst(), source: srcLabelOf(source),
    configAt: cfg.exportedAt, configDays: daysSince(cfg.exportedAt),
  });
  await send(text);
}

/** ③ 리밸런싱 — 예전부터 있던 본체 */
async function runRebalance(raw) {
  const cfg = parseConfig(raw);
  const codes = cfg.holdings.map((h) => h.code);
  console.log(`서울 ${kst()} · ${codes.length}종목 검사`);

  const { prices, source, errors } = await collectPrices(codes);

  /*
   * 가격을 못 받은 종목이 하나라도 있으면 아무것도 보내지 않는다.
   * 가격이 0 이면 그 종목 비중이 0 으로 계산돼 '엄청난 이탈'로 보이고,
   * 있지도 않은 신호를 알림으로 보내게 된다. 조용히 넘어가는 편이 낫다.
   */
  const missing = codes.filter((c) => !(prices[c] && prices[c].price > 0));
  if (missing.length) {
    console.log(`시세를 받지 못한 종목이 있어 이번 검사는 건너뜁니다: ${missing.join(', ')}`);
    if (errors && Object.keys(errors).length) console.log('오류:', JSON.stringify(errors));
    return;
  }

  const px = {};
  for (const c of codes) px[c] = prices[c].price;

  const rawPct = {};
  cfg.holdings.forEach((h) => { rawPct[h.code] = Number(h.weight) || 0; });
  const { targets, cashTarget } = normalizeWeights(rawPct, cfg.cashWeight);

  const res = computeOrders({
    holdings: cfg.shares, cash: cfg.cash, prices: px,
    targets, cashTarget,
    absBand: cfg.rule.absBand, relBand: cfg.rule.relBand,
    costs: cfg.costs, integerShares: cfg.integerShares,
  });

  if (!res.breached) {
    console.log(`밴드 이내 — 보낼 것 없음 (최대 이탈 ${Math.max(0, ...res.rows.map((r) => Math.abs(r.driftRel))).toFixed(1)}%)`);
    await writeState({ key: '', at: new Date().toISOString() });
    return;
  }

  const key = signalKey(res);
  const prev = await readState();
  // 억제하지 않는다. 같은 신호인지만 로그에 남긴다 — 밴드를 벗어나 있으면
  // 돌 때마다 보내는 것이 지금의 약속이다.
  console.log(prev.key === key
    ? '직전과 같은 신호입니다 — 억제 없이 그대로 보냅니다.'
    : '새 신호입니다.');

  const nameOf = await loadNames();
  const configDays = daysSince(cfg.exportedAt);
  const text = buildMessage(res, nameOf, {
    at: kst(), source: srcLabelOf(source),
    configAt: cfg.exportedAt, configDays: Number.isFinite(configDays) ? configDays : undefined,
  });
  const sent = await send(text);
  if (sent) await writeState({ key, at: new Date().toISOString() });
}

/**
 * 두 시크릿을 각각 돈다. 하나가 비어 있으면 그쪽은 건너뛰고, 하나가 실패해도
 * 다른 쪽은 끝까지 간다 — 초단기 설정이 잘못됐다고 도깨비 알림까지 멈추면 안 된다.
 */
async function main() {
  const jobs = [
    ['DOKKAEBI_PORTFOLIO', process.env.DOKKAEBI_PORTFOLIO, runRebalance],
    ['DOKKAEBI_SHORT', process.env.DOKKAEBI_SHORT, runShort],
  ];
  const failures = [];
  let ran = 0;
  for (const [name, raw, fn] of jobs) {
    if (!raw || !String(raw).trim()) { console.log(`${name} 시크릿이 없습니다 — 건너뜁니다.`); continue; }
    ran++;
    try { await fn(raw); } catch (e) { failures.push(`${name}: ${e.message}`); console.error(`실패(${name}):`, e.message); }
  }
  if (!ran) console.log('검사할 설정이 하나도 없습니다. DOKKAEBI_PORTFOLIO 나 DOKKAEBI_SHORT 를 넣으세요.');
  if (failures.length) throw new Error(failures.join(' | '));
}

// 다른 곳에서 import 할 때는 실행하지 않는다 (테스트용)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error('실패:', e.message); process.exit(1); });
}
