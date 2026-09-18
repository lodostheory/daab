/*
 * chart.js — 외부 라이브러리 없이 SVG로 그리는 최소 차트 모듈.
 * CDN 의존성을 없애 오프라인/사내망에서도 그대로 동작하게 한다.
 */

const NS = 'http://www.w3.org/2000/svg';

function el(tag, attrs = {}, parent = null) {
  const n = document.createElementNS(NS, tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(n);
  return n;
}

const fmtPct = (v) => (v * 100).toFixed(1) + '%';
const fmtWon = (v) => Math.round(v).toLocaleString('ko-KR') + '원';

/** 거래량은 자릿수가 커서 그대로 쓰면 축이 숫자로 뒤덮인다. */
const fmtVol = (v) => {
  if (!Number.isFinite(v)) return '-';
  if (v >= 1e8) return (v / 1e8).toFixed(1) + '억';
  if (v >= 1e4) return Math.round(v / 1e4).toLocaleString('ko-KR') + '만';
  return Math.round(v).toLocaleString('ko-KR');
};

/* 지지·저항 선 색. 국내 관행대로 저항(천장)은 빨강, 지지(바닥)는 파랑. */
export const LEVEL_COLOR = { resistance: '#e03131', support: '#1971c2', base: '#868e96' };

function niceTicks(min, max, count = 5) {
  if (!Number.isFinite(min) || !Number.isFinite(max) || min === max) return [min];
  const span = max - min;
  const raw = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm >= 7.5 ? 10 : norm >= 3.5 ? 5 : norm >= 1.5 ? 2 : 1) * mag;
  const out = [];
  for (let t = Math.ceil(min / step) * step; t <= max + 1e-9; t += step) out.push(t);
  return out;
}

/**
 * 다중 시계열 선 그래프.
 * @param {HTMLElement} host
 * @param {Object} o
 * @param {string[]} o.dates
 * @param {Array<{name:string,color:string,values:number[],dash?:string}>} o.series
 * @param {boolean} [o.log]  로그 스케일 (자산곡선 비교에 적합)
 * @param {Function} [o.format]
 * @param {Object} [o.volume]  아래 자락에 깔 거래량 막대
 *   @param {number[]} o.volume.values      dates 와 길이가 같아야 한다
 *   @param {boolean[]} [o.volume.up]       그날 올랐는지 (빨강/파랑). 없으면 회색
 *   @param {boolean} [o.volume.partialLast] 마지막 칸이 장중 누적치라 흐리게 그린다
 * @param {Array<{price:number,kind:'support'|'resistance',title?:string}>} [o.levels]
 *   가로 점선으로 얹을 지지·저항
 */
/**
 * x축 라벨 만들기.
 * 기본은 '연-월'인데, 구간이 짧으면 고른 지점이 전부 같은 달이라 라벨이
 * 모두 같은 값이 되어 아무 정보도 주지 못한다. 중복이 생기면 '월-일'로 내린다.
 */
function axisLabeler(dates, idxs) {
  const ym = idxs.map((i) => dates[i].slice(2, 7));
  return new Set(ym).size < ym.length
    ? (i) => dates[i].slice(5, 10)
    : (i) => dates[i].slice(2, 7);
}

export function lineChart(host, o) {
  host.innerHTML = '';
  const { dates, series, log = false, format = fmtWon, height = 320 } = o;
  const tipFormat = o.tipFormat || format;
  if (!series.length || !dates.length) return;

  /*
   * 거래량이 있으면 아래쪽 한 자락을 떼어 막대를 깐다. 가격과 거래량은
   * 단위가 전혀 달라 한 축에 얹을 수 없지만, 같은 x축을 나눠 써야
   * '이 날 이만큼 오르며 이만큼 거래됐다'가 한눈에 읽힌다.
   */
  const levels = Array.isArray(o.levels) ? o.levels : [];

  /*
   * 가격 그림 아래에 쌓는 보조 패널. 거래량·RSI·MACD 가 모두 여기로 들어온다.
   * 예전에는 거래량 전용 코드가 따로 있었는데, 지표가 늘 때마다 같은 뼈대를
   * 베껴 쓰게 되므로 하나로 합쳤다 — o.volume 은 그 지름길로 남겨 둔다.
   */
  const panels = [];
  if (o.volume && Array.isArray(o.volume.values)) {
    const v = o.volume;
    panels.push({
      h: 0.22, fmt: fmtVol, name: '거래량', unit: '주',
      bars: v.values,
      // 오른 날 빨강, 내린 날 파랑. up 이 없으면 회색.
      barColor: (i) => (v.up && v.up[i] != null ? (v.up[i] ? '#e03131' : '#1971c2') : '#adb5bd'),
      // 장중 누적치인 마지막 칸은 아직 끝나지 않은 값이라 흐리게 둔다
      barOpacity: (i) => (v.partialLast && i === v.values.length - 1 ? 0.35 : 0.5),
      zeroBase: true, partialLast: v.partialLast,
    });
  }
  for (const p of (Array.isArray(o.panels) ? o.panels : [])) {
    if (p && (Array.isArray(p.bars) || (p.lines && p.lines.length))) panels.push(p);
  }

  const W = Math.max(host.clientWidth || 720, 320);
  const H = height;
  /*
   * 지지·저항 이름표가 오른쪽 끝에 붙으므로 그만큼 여백을 넓힌다.
   * 폰 폭에서는 이름표에 76px 을 떼 주면 정작 그림이 설 자리가 없어져,
   * 좁을 때는 '원'을 떼고 여백도 줄인다.
   */
  const tight = W < 560;
  const M = { t: 14, r: levels.length ? (tight ? 50 : 76) : 14, b: 26, l: 62 };
  const levelLabel = (v) => (tight ? String(format(v)).replace(/원$/, '') : format(v));
  const iw = W - M.l - M.r;
  const ih = H - M.t - M.b;

  // 패널마다 제 몫의 높이를 떼어 주고, 사이에 12px 씩 띄운다
  const PANEL_GAP = 12;
  let used = 0;
  for (const p of panels) {
    p.height = Math.round(ih * (p.h || 0.2));
    used += p.height + PANEL_GAP;
  }
  const ph = ih - used;                   // 가격 그림이 쓰는 높이
  // 패널의 아래쪽 y 좌표를 미리 정해 둔다 (위에서부터 차례로)
  let cursor = M.t + ph;
  for (const p of panels) {
    cursor += PANEL_GAP;
    p.top = cursor;
    p.bottom = cursor + p.height;
    cursor = p.bottom;
  }

  const svg = el('svg', { width: '100%', height: H, viewBox: `0 0 ${W} ${H}`, class: 'chart' }, host);

  let lo = Infinity, hi = -Infinity;
  for (const s of series) for (const v of s.values) {
    if (!Number.isFinite(v) || (log && v <= 0)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (!Number.isFinite(lo)) return;
  const pad = (hi - lo) * 0.06 || Math.abs(hi) * 0.06 || 1;
  lo -= pad; hi += pad;
  if (log && lo <= 0) lo = Math.max(1e-9, hi / 1000);

  const tf = (v) => (log ? Math.log(Math.max(v, 1e-9)) : v);
  const y = (v) => M.t + ph - ((tf(v) - tf(lo)) / (tf(hi) - tf(lo) || 1)) * ph;
  const x = (i) => M.l + (i / Math.max(dates.length - 1, 1)) * iw;

  // y축 격자
  const ticks = log
    ? (() => {
        const out = [];
        const a = Math.log10(lo), b = Math.log10(hi);
        for (let e = Math.floor(a); e <= Math.ceil(b); e++) {
          for (const m of [1, 2, 5]) {
            const v = m * Math.pow(10, e);
            if (v >= lo && v <= hi) out.push(v);
          }
        }
        return out.length > 1 ? out : niceTicks(lo, hi, 5);
      })()
    : niceTicks(lo, hi, 5);

  for (const t of ticks) {
    const yy = y(t);
    el('line', { x1: M.l, x2: M.l + iw, y1: yy, y2: yy, class: 'grid' }, svg);
    const lbl = el('text', { x: M.l - 8, y: yy + 4, class: 'axis', 'text-anchor': 'end' }, svg);
    lbl.textContent = format(t);
  }

  // x축 라벨 (연/월 경계) — 마지막 라벨이 직전 라벨과 겹치면 직전 것을 버린다
  const xLabels = [];
  const stepGuess = Math.max(1, Math.floor(dates.length / 6));
  for (let i = 0; i < dates.length; i += stepGuess) xLabels.push(i);
  const last = dates.length - 1;
  if (xLabels[xLabels.length - 1] !== last) {
    if (last - xLabels[xLabels.length - 1] < stepGuess * 0.6) xLabels.pop();
    xLabels.push(last);
  }
  const labelOf = axisLabeler(dates, xLabels);
  for (const i of xLabels) {
    const t = el('text', { x: x(i), y: H - 8, class: 'axis', 'text-anchor': 'middle' }, svg);
    t.textContent = labelOf(i);
  }

  /*
   * 지지·저항 — 가로 점선. 선보다 **먼저** 그려 뒤에 깔리게 한다.
   * 위에 얹으면 이평선을 가로질러 끊어 놓는다.
   */
  const placed = levels
    .map((lv) => ({ lv, y: y(lv.price) }))
    .filter((o) => Number.isFinite(o.y))
    .sort((a, b) => a.y - b.y);

  /*
   * 선은 제자리에 두고 **이름표만** 겹치지 않게 아래로 민다.
   * 값이 2~3% 밖에 차이 나지 않는 두 자리는 세로로 10px 도 안 떨어져서,
   * 그대로 찍으면 두 숫자가 포개져 둘 다 못 읽게 된다.
   */
  const LBL_GAP = 13;
  let prevY = -Infinity;
  for (const o of placed) {
    o.ly = Math.max(o.y, prevY + LBL_GAP);
    prevY = o.ly;
  }
  // 아래로 밀다 그림 밖으로 나가면 뭉치 전체를 그만큼 올린다
  const overflow = placed.length ? placed[placed.length - 1].ly - (M.t + ph) : 0;
  if (overflow > 0) for (const o of placed) o.ly -= overflow;

  for (const o of placed) {
    const col = LEVEL_COLOR[o.lv.kind] || '#868e96';
    el('line', {
      x1: M.l, x2: M.l + iw, y1: o.y, y2: o.y,
      stroke: col, 'stroke-width': 1.3, opacity: 0.75,
      // 점선이 기본이다. '이미 일어난 일'을 가리키는 줄(기준단가처럼)만 실선으로
      // 둬서, 앞으로 닿을지 모르는 줄(익절·손절선)과 눈으로 갈라 놓는다.
      ...(o.lv.solid ? {} : { 'stroke-dasharray': '6 4' }),
    }, svg);
    const t = el('text', {
      x: M.l + iw + 5, y: o.ly + 3.5, class: 'axis', fill: col, 'text-anchor': 'start',
    }, svg);
    t.textContent = levelLabel(o.lv.price);
    // 설명은 이름표에 붙인다. 선 위에는 크로스헤어용 투명 사각형이 덮여 있어
    // 거기 붙이면 마우스가 닿지 않는다. 이름표는 그 사각형 바깥이라 닿는다.
    if (o.lv.title) {
      const ttl = el('title', {}, t);
      ttl.textContent = o.lv.title;
    }
  }

  /*
   * 보조 패널. 값의 크기가 제각각(거래량은 수백만, RSI 는 0~100, MACD 는
   * 종가 단위)이라 패널마다 제 축을 따로 잡는다.
   */
  const panelY = [];      // 패널별 y 변환 함수 — 나중에 툴팁에서도 쓴다
  for (const p of panels) {
    let lo = Infinity, hi = -Infinity;
    const scan = (arr) => { for (const v of arr) { if (!Number.isFinite(v)) continue; if (v < lo) lo = v; if (v > hi) hi = v; } };
    if (p.bars) scan(p.bars);
    for (const ln of p.lines || []) scan(ln.values);
    if (Array.isArray(p.domain)) { lo = p.domain[0]; hi = p.domain[1]; }
    else {
      if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
      if (p.zeroBase) lo = Math.min(0, lo);
      // 0 을 가운데 두어야 읽히는 지표(MACD 히스토그램)는 위아래를 맞춘다
      if (p.symmetric) { const m = Math.max(Math.abs(lo), Math.abs(hi)) || 1; lo = -m; hi = m; }
      if (lo === hi) { lo -= 1; hi += 1; }
      const pad = (hi - lo) * 0.08;
      lo -= pad; hi += pad;
    }
    const py = (v) => p.bottom - ((v - lo) / (hi - lo || 1)) * p.height;
    panelY.push(py);

    // 패널 윗변 — 여기까지가 이 패널의 자리라는 표시
    el('line', { x1: M.l, x2: M.l + iw, y1: p.top, y2: p.top, class: 'grid' }, svg);

    // 기준선 (RSI 30/70, MACD 0 같은 것)
    for (const g of p.guides || []) {
      const gy = py(g.value);
      if (gy < p.top - 0.5 || gy > p.bottom + 0.5) continue;
      el('line', {
        x1: M.l, x2: M.l + iw, y1: gy, y2: gy,
        stroke: g.color || '#c8ced6', 'stroke-width': 1,
        ...(g.dash === false ? {} : { 'stroke-dasharray': '3 3' }),
      }, svg);
      if (g.label) {
        const t = el('text', { x: M.l - 8, y: gy + 3.5, class: 'axis', 'text-anchor': 'end' }, svg);
        t.textContent = g.label;
      }
    }

    // 막대
    if (p.bars) {
      /*
       * 막대 너비는 칸 간격에서 실선 하나만큼 뺀 값이다. 다만 위아래로 한계를
       * 둔다 — 1주일 창처럼 점이 다섯 개뿐이면 간격이 200px 가까이 벌어져,
       * 그대로 두면 막대가 차트를 가득 메운 색 덩어리가 된다. 24px 로 끊는다.
       */
      const bw = Math.max(1, Math.min((iw / Math.max(dates.length, 1)) - 0.6, 24));
      const zeroY = py(Math.max(lo, Math.min(0, hi)));
      for (let i2 = 0; i2 < p.bars.length; i2++) {
        const v = p.bars[i2];
        if (!Number.isFinite(v)) continue;
        if (p.zeroBase && v <= 0) continue;
        const vy = py(v);
        const top = Math.min(vy, zeroY);
        const hgt = Math.max(0.8, Math.abs(vy - zeroY));
        // 첫·마지막 막대는 중심이 그림 끝에 놓여 절반이 잘린다. 안쪽으로 민다.
        const bx = Math.max(M.l, Math.min(M.l + iw - bw, x(i2) - bw / 2));
        el('rect', {
          x: bx.toFixed(2), y: top.toFixed(2),
          width: bw.toFixed(2), height: hgt.toFixed(2),
          fill: p.barColor ? p.barColor(i2, v) : '#adb5bd',
          opacity: p.barOpacity ? p.barOpacity(i2, v) : 0.6,
        }, svg);
      }
    }

    // 선
    for (const ln of p.lines || []) {
      let d = '', started = false;
      for (let i2 = 0; i2 < ln.values.length; i2++) {
        const v = ln.values[i2];
        if (!Number.isFinite(v)) { started = false; continue; }
        d += (started ? 'L' : 'M') + x(i2).toFixed(2) + ' ' + py(v).toFixed(2) + ' ';
        started = true;
      }
      el('path', {
        d, fill: 'none', stroke: ln.color, 'stroke-width': ln.width || 1.5,
        'stroke-linejoin': 'round', 'stroke-linecap': 'round',
        ...(ln.dash ? { 'stroke-dasharray': ln.dash } : {}),
      }, svg);
    }

    // 패널 이름 — 왼쪽 축 자리에 작게
    const nm = el('text', { x: M.l - 8, y: p.top + 10, class: 'axis', 'text-anchor': 'end' }, svg);
    nm.textContent = p.name || '';
  }

  // 선
  for (const s of series) {
    let d = '';
    let started = false;
    for (let i = 0; i < s.values.length; i++) {
      const v = s.values[i];
      if (!Number.isFinite(v)) { started = false; continue; }
      d += (started ? 'L' : 'M') + x(i).toFixed(2) + ' ' + y(v).toFixed(2) + ' ';
      started = true;
    }
    el('path', {
      d, fill: 'none', stroke: s.color, 'stroke-width': s.width || 2,
      'stroke-linejoin': 'round', 'stroke-linecap': 'round',
      ...(s.dash ? { 'stroke-dasharray': s.dash } : {}),
    }, svg);
  }

  // 호버 크로스헤어
  const hair = el('line', { y1: M.t, y2: M.t + ih, class: 'hair', opacity: 0 }, svg);
  const dots = series.map((s) => el('circle', { r: 3.5, fill: s.color, opacity: 0 }, svg));

  const tip = document.createElement('div');
  tip.className = 'chart-tip';
  tip.style.display = 'none';
  host.style.position = 'relative';
  host.appendChild(tip);

  const overlay = el('rect', { x: M.l, y: M.t, width: iw, height: ih, fill: 'transparent' }, svg);

  overlay.addEventListener('mousemove', (ev) => {
    const rect = svg.getBoundingClientRect();
    const px = ((ev.clientX - rect.left) / rect.width) * W;
    const i = Math.round(((px - M.l) / iw) * (dates.length - 1));
    if (i < 0 || i >= dates.length) return;
    hair.setAttribute('x1', x(i));
    hair.setAttribute('x2', x(i));
    hair.setAttribute('opacity', 1);

    let html = `<b>${dates[i]}</b>`;
    series.forEach((s, k) => {
      const v = s.values[i];
      if (Number.isFinite(v)) {
        dots[k].setAttribute('cx', x(i));
        dots[k].setAttribute('cy', y(v));
        dots[k].setAttribute('opacity', 1);
        html += `<span><i style="background:${s.color}"></i>${s.name} <b>${tipFormat(v)}</b></span>`;
      } else dots[k].setAttribute('opacity', 0);
    });
    // 보조 패널 값도 같은 날짜 칸에서 읽어 보여 준다
    for (const p of panels) {
      const fmt = p.fmt || ((v) => v.toFixed(2));
      if (p.bars && Number.isFinite(p.bars[i])) {
        const partial = p.partialLast && i === p.bars.length - 1;
        const col = p.barColor ? p.barColor(i, p.bars[i]) : '#adb5bd';
        html += `<span><i style="background:${col}"></i>${p.name || ''} `
          + `<b>${fmt(p.bars[i])}${p.unit || ''}</b>${partial ? ' <em>장중</em>' : ''}</span>`;
      }
      for (const ln of p.lines || []) {
        if (!Number.isFinite(ln.values[i])) continue;
        html += `<span><i style="background:${ln.color}"></i>${ln.name || p.name || ''} `
          + `<b>${fmt(ln.values[i])}${p.unit || ''}</b></span>`;
      }
    }
    tip.innerHTML = html;
    tip.style.display = 'block';
    const left = (x(i) / W) * host.clientWidth;
    tip.style.left = Math.min(Math.max(left + 12, 4), Math.max(host.clientWidth - tip.offsetWidth - 4, 4)) + 'px';
    tip.style.top = '8px';
  });

  overlay.addEventListener('mouseleave', () => {
    hair.setAttribute('opacity', 0);
    dots.forEach((d) => d.setAttribute('opacity', 0));
    tip.style.display = 'none';
  });
}

/** 누적 영역 그래프 — 비중 변화 시각화용 */
export function stackedArea(host, o) {
  host.innerHTML = '';
  const { dates, series, height = 190 } = o;
  if (!series.length || !dates.length) return;

  const W = Math.max(host.clientWidth || 720, 320);
  const H = height;
  const M = { t: 8, r: 14, b: 22, l: 62 };
  const iw = W - M.l - M.r;
  const ih = H - M.t - M.b;
  const svg = el('svg', { width: '100%', height: H, viewBox: `0 0 ${W} ${H}`, class: 'chart' }, host);

  const x = (i) => M.l + (i / Math.max(dates.length - 1, 1)) * iw;
  const y = (v) => M.t + ih - v * ih;

  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    el('line', { x1: M.l, x2: M.l + iw, y1: y(t), y2: y(t), class: 'grid' }, svg);
    const lbl = el('text', { x: M.l - 8, y: y(t) + 4, class: 'axis', 'text-anchor': 'end' }, svg);
    lbl.textContent = (t * 100).toFixed(0) + '%';
  }

  // 샘플링 — 점이 많으면 경로가 무거워진다
  const step = Math.max(1, Math.floor(dates.length / 600));
  const idx = [];
  for (let i = 0; i < dates.length; i += step) idx.push(i);
  if (idx[idx.length - 1] !== dates.length - 1) idx.push(dates.length - 1);

  const base = new Array(dates.length).fill(0);
  for (const s of series) {
    let up = '';
    let down = '';
    for (const i of idx) {
      const top = Math.min(1, base[i] + (s.values[i] || 0));
      up += (up ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(top).toFixed(1) + ' ';
    }
    for (let k = idx.length - 1; k >= 0; k--) {
      const i = idx[k];
      down += 'L' + x(i).toFixed(1) + ' ' + y(base[i]).toFixed(1) + ' ';
    }
    el('path', { d: up + down + 'Z', fill: s.color, opacity: 0.85, stroke: 'none' }, svg);
    for (let i = 0; i < dates.length; i++) base[i] = Math.min(1, base[i] + (s.values[i] || 0));
  }

  const step2 = Math.max(1, Math.floor(dates.length / 6));
  const idxs2 = [];
  for (let i = 0; i < dates.length; i += step2) idxs2.push(i);
  const labelOf2 = axisLabeler(dates, idxs2);
  for (const i of idxs2) {
    const t = el('text', { x: x(i), y: H - 6, class: 'axis', 'text-anchor': 'middle' }, svg);
    t.textContent = labelOf2(i);
  }
}

/** 가로 막대 — 밴드 민감도 비교용 */
export function barChart(host, o) {
  host.innerHTML = '';
  const { labels, values, colors, format = fmtPct, height = 30 } = o;
  const max = Math.max(...values.map(Math.abs), 1e-9);
  const wrap = document.createElement('div');
  wrap.className = 'bars';
  labels.forEach((lb, i) => {
    const row = document.createElement('div');
    row.className = 'bar-row';
    const pos = values[i] >= 0;
    row.innerHTML =
      `<span class="bar-label">${lb}</span>` +
      `<span class="bar-track"><span class="bar-fill" style="width:${(Math.abs(values[i]) / max) * 100}%;background:${colors?.[i] || (pos ? '#2f7d5c' : '#c0392b')}"></span></span>` +
      `<span class="bar-value">${format(values[i])}</span>`;
    wrap.appendChild(row);
  });
  host.appendChild(wrap);
  host.style.setProperty('--bar-h', height + 'px');
}

export const fmt = { pct: fmtPct, won: fmtWon };
