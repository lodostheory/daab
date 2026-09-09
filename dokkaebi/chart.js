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

  const W = Math.max(host.clientWidth || 720, 320);
  const H = height;
  const M = { t: 14, r: 14, b: 26, l: 62 };
  const iw = W - M.l - M.r;
  const ih = H - M.t - M.b;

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
  const y = (v) => M.t + ih - ((tf(v) - tf(lo)) / (tf(hi) - tf(lo) || 1)) * ih;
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
