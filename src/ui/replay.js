// replay.js
// Draws the tell replay: what the bot saw from the deal to the end of its
// read, one lane per signal, with the announcement marked.

import { blinkEvents } from '../core/signals.js';
import { goodPulse } from '../core/baseline.js';
import { QUALITY, TIMING } from '../core/levels.js';

const C = {
  ink: '#f3ebd9', muted: '#a4b3ab', dim: '#6f7f77', line: '#24332d', gold: '#e3b552',
  red: '#e8584c', teal: '#52c7a3', window: 'rgba(227,181,82,0.10)', grid: 'rgba(255,255,255,0.06)',
};
const LABEL_W = 118;

export function drawReplay(canvas, data) {
  const { snap, read, baseline, level, claim } = data;
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const W = Math.max(300, rect.width), H = Math.max(160, rect.height);
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);

  const t0 = read.dealT - 2000;
  const t1 = read.windowEnd + 400;
  const plotX0 = LABEL_W, plotX1 = W - 10;
  const axisH = 18;
  const x = (t) => plotX0 + ((t - t0) / (t1 - t0)) * (plotX1 - plotX0);

  const lanes = ['pulse', 'breath', 'blink'];
  if (level.face) lanes.push('face');
  const laneH = (H - axisH) / lanes.length;

  // read window + markers
  g.fillStyle = C.window;
  g.fillRect(x(read.announceT), 0, x(read.windowEnd) - x(read.announceT), H - axisH);

  lanes.forEach((name, i) => {
    const y0 = i * laneH, y1 = y0 + laneH;
    const ch = read.channels[name];
    drawLaneLabel(g, name, ch, y0, laneH);
    g.strokeStyle = C.grid;
    g.beginPath(); g.moveTo(plotX0, y1 - 0.5); g.lineTo(plotX1, y1 - 0.5); g.stroke();
    const pad = 8;
    const box = { x0: plotX0, x1: plotX1, y0: y0 + pad, y1: y1 - pad, x };
    g.save();
    g.beginPath(); g.rect(plotX0, y0, plotX1 - plotX0, laneH); g.clip();
    if (name === 'pulse') drawPulse(g, box, snap, ch, baseline, read);
    if (name === 'breath') drawBreath(g, box, snap, ch, baseline, read);
    if (name === 'blink') drawBlinks(g, box, snap, ch, baseline, read);
    if (name === 'face') drawFace(g, box, snap, ch, baseline, read, level);
    g.restore();
  });

  // markers on top; labels step down a row when they would overlap
  drawMarkers(g, [
    { x: x(read.dealT), color: C.dim, label: 'card dealt', dashed: true },
    { x: x(read.announceT), color: C.gold, label: `you said ${claim.toUpperCase()}`, dashed: false },
    { x: x(read.windowEnd), color: C.dim, label: 'read ends', dashed: true },
  ], H - axisH, W);

  // time axis, in seconds from the announcement
  g.fillStyle = C.dim;
  g.font = '12px system-ui, sans-serif';
  g.textAlign = 'center';
  for (let s = Math.ceil((t0 - read.announceT) / 1000); s * 1000 + read.announceT <= t1; s++) {
    const xx = x(read.announceT + s * 1000);
    g.fillText(s === 0 ? '0 s' : `${s > 0 ? '+' : ''}${s}`, xx, H - 4);
  }
}

function drawMarkers(g, markers, h, W) {
  const placed = []; // [row, x0, x1]
  for (const m of markers) {
    g.save();
    g.strokeStyle = m.color;
    g.lineWidth = m.dashed ? 1 : 2;
    if (m.dashed) g.setLineDash([4, 4]);
    g.beginPath(); g.moveTo(m.x, 0); g.lineTo(m.x, h); g.stroke();
    g.setLineDash([]);
    g.font = m.dashed ? '12px system-ui, sans-serif' : 'bold 13px system-ui, sans-serif';
    const w = g.measureText(m.label).width + 8;
    let lx = m.x + 4;
    if (lx + w > W - 2) lx = m.x - 4 - w; // flip to the left near the right edge
    let row = 0;
    while (placed.some(([r, a, b]) => r === row && lx < b + 4 && lx + w > a - 4)) row++;
    placed.push([row, lx, lx + w]);
    const ly = 2 + row * 19;
    g.fillStyle = 'rgba(8,14,11,0.88)';
    g.fillRect(lx, ly, w, 17);
    g.fillStyle = m.color;
    g.textAlign = 'left';
    g.fillText(m.label, lx + 4, ly + 13);
    g.restore();
  }
}

// Grey when the bot couldn't use the lane, red when it fired, green when calm.
function laneColor(ch) {
  if (!ch.readable) return C.dim;
  return ch.fired ? C.red : C.teal;
}

const NAMES = { pulse: 'Pulse', breath: 'Breath', blink: 'Blinks', face: 'Face' };

function drawLaneLabel(g, name, ch, y0, h) {
  g.save();
  g.textAlign = 'left';
  g.fillStyle = C.ink;
  g.font = 'bold 15px system-ui, sans-serif';
  g.fillText(NAMES[name], 4, y0 + h / 2 - 3);
  let tag = 'NO READ', color = C.dim, bg = 'rgba(255,255,255,0.07)';
  if (ch.readable && ch.fired) { tag = 'TELL'; color = '#fff'; bg = C.red; }
  else if (ch.readable) { tag = 'CALM'; color = C.teal; bg = 'rgba(82,199,163,0.18)'; }
  else if (name === 'face' && !ch.watched) { tag = 'OFF'; }
  g.font = 'bold 11px system-ui, sans-serif';
  const w = g.measureText(tag).width + 10;
  g.fillStyle = bg;
  roundRect(g, 4, y0 + h / 2 + 3, w, 17, 4);
  g.fill();
  g.fillStyle = color;
  g.fillText(tag, 9, y0 + h / 2 + 15);
  g.restore();
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function noRead(g, box, text) {
  g.fillStyle = C.dim;
  g.font = 'italic 13px system-ui, sans-serif';
  g.textAlign = 'center';
  g.fillText(text, (box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2 + 4);
}

function line(g, pts, box, yMap, color, width = 2) {
  if (pts.length < 2) return;
  g.strokeStyle = color;
  g.lineWidth = width;
  g.beginPath();
  pts.forEach((p, i) => {
    const xx = box.x(p.t), yy = yMap(p.v);
    if (i === 0) g.moveTo(xx, yy); else g.lineTo(xx, yy);
  });
  g.stroke();
}

function hline(g, box, y, color, label, dash = [6, 5]) {
  g.save();
  g.strokeStyle = color;
  g.setLineDash(dash);
  g.lineWidth = 1.2;
  g.beginPath(); g.moveTo(box.x0, y); g.lineTo(box.x1, y); g.stroke();
  g.setLineDash([]);
  if (label) {
    g.fillStyle = color;
    g.font = '11px system-ui, sans-serif';
    g.textAlign = 'left';
    const w = g.measureText(label).width + 6;
    g.fillStyle = 'rgba(8,14,11,0.75)';
    g.fillRect(box.x0 + 2, y + 2, w, 14);
    g.fillStyle = color;
    g.fillText(label, box.x0 + 5, y + 13);
  }
  g.restore();
}

function drawPulse(g, box, snap, ch, baseline, read) {
  const useStable = baseline?.gating?.pulse !== false;
  const pts = goodPulse(snap.pulse || [], { useStable });
  if (!pts.length) return noRead(g, box, ch.reason ? `no read: ${ch.reason}` : 'no pulse');
  const vals = pts.map((p) => p.v);
  const ref = ch.readable ? ch.ref : (baseline?.pulse?.bpm ?? vals[0]);
  const lineAt = ref + (ch.threshold || 0);
  const lo = Math.min(...vals, ref) - 2, hi = Math.max(...vals, lineAt) + 2;
  const yMap = (v) => box.y1 - ((v - lo) / (hi - lo)) * (box.y1 - box.y0);
  if (ch.readable) {
    hline(g, box, yMap(ref), C.muted, `${Math.round(ref)} bpm before the deal`);
    hline(g, box, yMap(lineAt), C.red, `tell line +${ch.threshold}`, [2, 4]);
  }
  line(g, pts, box, yMap, laneColor(ch), 2.2);
  if (ch.readable) {
    // the "now" segment the bot compared
    g.fillStyle = 'rgba(255,255,255,0.06)';
    g.fillRect(box.x(read.windowEnd - TIMING.pulseEndMs), box.y0, box.x(read.windowEnd) - box.x(read.windowEnd - TIMING.pulseEndMs), box.y1 - box.y0);
  }
}

function drawBreath(g, box, snap, ch, baseline, read) {
  const pts = snap.breath || [];
  if (pts.length < 3) return noRead(g, box, ch.reason ? `no read: ${ch.reason}` : 'no breathing trace');
  const spread = baseline?.breath?.spread || 1;
  const m = pts.reduce((a, p) => a + p.v, 0) / pts.length;
  const span = spread * 3.2;
  const mid = (box.y0 + box.y1) / 2;
  const half = (box.y1 - box.y0) / 2;
  const yMap = (v) => mid - Math.max(-1, Math.min(1, (v - m) / span)) * half;
  const before = pts.filter((p) => p.t < read.announceT);
  const during = pts.filter((p) => p.t >= read.announceT - 50);
  line(g, before, box, yMap, C.muted, 1.6);
  line(g, during, box, yMap, laneColor(ch), 2.2);
  if (ch.readable && ch.kind) {
    g.fillStyle = C.red;
    g.font = 'bold 12px system-ui, sans-serif';
    g.textAlign = 'center';
    g.fillText(ch.kind === 'held' ? 'went flat' : 'big breath', (box.x(read.announceT) + box.x(read.windowEnd)) / 2, box.y0 + 10);
  }
}

function drawBlinks(g, box, snap, ch, baseline, read) {
  const samples = snap.blink || [];
  if (!samples.length) return noRead(g, box, ch.reason ? `no read: ${ch.reason}` : 'eyes not tracked');
  const useStable = baseline?.gating?.blink !== false;
  // tracked stretches as a faint baseline
  const mid = (box.y0 + box.y1) / 2;
  g.strokeStyle = 'rgba(255,255,255,0.12)';
  g.lineWidth = 2;
  g.beginPath();
  let prevT = null;
  for (const s of samples) {
    if (useStable && s.stable === false) { prevT = null; continue; }
    if (prevT !== null && s.t - prevT < 400) { g.lineTo(box.x(s.t), mid); } else { g.moveTo(box.x(s.t), mid); }
    prevT = s.t;
  }
  g.stroke();
  const events = blinkEvents(samples, { debounceMs: QUALITY.blinkDebounceMs, useStable });
  for (const t of events) {
    const inWindow = t >= read.announceT && t < read.windowEnd;
    const color = inWindow ? (ch.fired ? C.red : C.ink) : C.muted;
    drawEye(g, box.x(t), mid, Math.min(11, (box.y1 - box.y0) / 2.4), color);
  }
  if (ch.readable) {
    g.fillStyle = ch.fired ? C.red : C.muted;
    g.font = 'bold 12px system-ui, sans-serif';
    g.textAlign = 'center';
    g.fillText(`${ch.value} in the read · tell at ${ch.threshold}`, (box.x(read.announceT) + box.x(read.windowEnd)) / 2, box.y0 + 10);
  }
}

function drawEye(g, cx, cy, r, color) {
  g.save();
  g.strokeStyle = color;
  g.fillStyle = color;
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(cx - r, cy);
  g.quadraticCurveTo(cx, cy + r * 0.9, cx + r, cy);
  g.stroke();
  for (const dx of [-0.6, 0, 0.6]) {
    g.beginPath();
    g.moveTo(cx + dx * r, cy + r * 0.45);
    g.lineTo(cx + dx * r * 1.3, cy + r * 0.95);
    g.stroke();
  }
  g.restore();
}

function drawFace(g, box, snap, ch, baseline, read, level) {
  const pts = snap.face || [];
  if (!pts.length) return noRead(g, box, ch.reason ? `no read: ${ch.reason}` : 'face not tracked');
  const yMap = (v) => box.y1 - (v / 100) * (box.y1 - box.y0);
  if (ch.readable && level.face) {
    const smileLine = Math.max(level.face.min, (baseline.face.happy || 0) + level.face.rise);
    hline(g, box, yMap(smileLine), C.red, 'tell line', [2, 4]);
  }
  line(g, pts.map((p) => ({ t: p.t, v: p.happy })), box, yMap, ch.kind === 'smile' ? C.red : C.gold, 2);
  line(g, pts.map((p) => ({ t: p.t, v: p.surprise })), box, yMap, ch.kind === 'surprise' ? C.red : '#8fb7d9', 1.6);
  g.font = '11px system-ui, sans-serif';
  g.textAlign = 'left';
  g.fillStyle = C.gold; g.fillText('smile', box.x0 + 4, box.y0 + 10);
  g.fillStyle = '#8fb7d9'; g.fillText('surprise', box.x0 + 42, box.y0 + 10);
}
