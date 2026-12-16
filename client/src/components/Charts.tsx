import { useEffect, useRef } from 'react';
import type { Candle } from '../types';
import { formatPrice } from '../format';

function useCanvas(
  draw: (ctx: CanvasRenderingContext2D, width: number, height: number) => void,
  deps: unknown[],
) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const paint = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width < 2 || height < 2) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw(ctx, width, height);
    };
    paint();
    const observer = new ResizeObserver(paint);
    observer.observe(canvas);
    return () => observer.disconnect();
    // The draw closure is refreshed whenever deps change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return ref;
}

function sma(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i]!;
    if (i >= period) sum -= values[i - period]!;
    out.push(i >= period - 1 ? sum / period : null);
  }
  return out;
}

export function Sparkline({ values, up }: { values: number[]; up: boolean }) {
  const ref = useCanvas((ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    if (values.length < 2) return;
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || Math.abs(max) * 0.001 || 1;
    ctx.beginPath();
    values.forEach((value, index) => {
      const x = (index / (values.length - 1)) * (w - 1);
      const y = h - 1 - ((value - min) / span) * (h - 2);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = up ? '#3dff9a' : '#ff4d9a';
    ctx.lineWidth = 1.25;
    ctx.stroke();
  }, [values, up]);
  return <canvas ref={ref} className="spark" />;
}

export function PriceChart({ candles }: { candles: Candle[] }) {
  const ref = useCanvas((ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    const rows = candles.slice(-90);
    if (rows.length < 2) {
      ctx.fillStyle = '#8aa0b8';
      ctx.font = '12px Share Tech Mono, monospace';
      ctx.fillText('Kerzen werden geladen …', 12, 24);
      return;
    }
    const pad = { l: 8, r: 58, t: 10, b: 18 };
    const plotW = w - pad.l - pad.r;
    const plotH = h - pad.t - pad.b;
    let min = Math.min(...rows.map((c) => c.l));
    let max = Math.max(...rows.map((c) => c.h));
    const padPx = (max - min) * 0.08 || max * 0.002;
    min -= padPx;
    max += padPx;
    const yOf = (price: number) => pad.t + ((max - price) / (max - min)) * plotH;
    const slot = plotW / rows.length;

    ctx.strokeStyle = 'rgba(120, 190, 255, 0.08)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 4; i++) {
      const y = pad.t + (plotH * i) / 3;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(w - pad.r, y);
      ctx.stroke();
      const price = max - ((max - min) * i) / 3;
      ctx.fillStyle = '#8aa0b8';
      ctx.font = '11px Share Tech Mono, monospace';
      ctx.textAlign = 'left';
      ctx.fillText(formatPrice(price), w - pad.r + 6, y + 4);
    }

    const volMax = Math.max(...rows.map((c) => c.v), 1);
    rows.forEach((candle, index) => {
      const x = pad.l + index * slot + slot / 2;
      const up = candle.c >= candle.o;
      ctx.strokeStyle = up ? 'rgba(61, 255, 154, 0.9)' : 'rgba(255, 77, 154, 0.9)';
      ctx.fillStyle = up ? 'rgba(61, 255, 154, 0.8)' : 'rgba(255, 77, 154, 0.75)';
      ctx.beginPath();
      ctx.moveTo(x, yOf(candle.h));
      ctx.lineTo(x, yOf(candle.l));
      ctx.stroke();
      const bodyTop = yOf(Math.max(candle.o, candle.c));
      const bodyBot = yOf(Math.min(candle.o, candle.c));
      ctx.fillRect(x - Math.max(1, slot * 0.28), bodyTop, Math.max(2, slot * 0.56), Math.max(1, bodyBot - bodyTop));
      const vh = (candle.v / volMax) * 16;
      ctx.fillStyle = up ? 'rgba(61, 255, 154, 0.25)' : 'rgba(255, 77, 154, 0.22)';
      ctx.fillRect(x - slot * 0.22, h - pad.b - vh, slot * 0.44, vh);
    });

    const closes = rows.map((c) => c.c);
    drawLine(ctx, sma(closes, 8), '#7af6ff', yOf, pad.l, slot);
    drawLine(ctx, sma(closes, 21), '#ffc14a', yOf, pad.l, slot);
  }, [candles]);
  return <canvas ref={ref} className="plot" />;
}

function drawLine(
  ctx: CanvasRenderingContext2D,
  values: (number | null)[],
  color: string,
  yOf: (price: number) => number,
  left: number,
  slot: number,
) {
  ctx.beginPath();
  let started = false;
  values.forEach((value, index) => {
    if (value == null) return;
    const x = left + index * slot + slot / 2;
    const y = yOf(value);
    if (!started) {
      ctx.moveTo(x, y);
      started = true;
    } else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.2;
  ctx.stroke();
}

export function DepthChart({ bids, asks }: { bids: [number, number][]; asks: [number, number][] }) {
  const ref = useCanvas((ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    if (!bids.length && !asks.length) return;
    const bidCum: [number, number][] = [];
    const askCum: [number, number][] = [];
    let acc = 0;
    for (const [price, qty] of bids) {
      acc += qty;
      bidCum.push([price, acc]);
    }
    acc = 0;
    for (const [price, qty] of asks) {
      acc += qty;
      askCum.push([price, acc]);
    }
    const max = Math.max(bidCum.at(-1)?.[1] ?? 0, askCum.at(-1)?.[1] ?? 0, 1);
    const mid = w / 2;
    const drawSide = (rows: [number, number][], color: string, dir: -1 | 1) => {
      if (!rows.length) return;
      ctx.beginPath();
      ctx.moveTo(mid, h);
      rows.forEach((row, index) => {
        const x = mid + dir * ((index + 1) / rows.length) * (mid - 4);
        const y = h - (row[1] / max) * (h - 4);
        ctx.lineTo(x, y);
      });
      ctx.lineTo(dir < 0 ? 4 : w - 4, h);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    };
    drawSide(bidCum, 'rgba(61, 255, 154, 0.28)', -1);
    drawSide(askCum, 'rgba(255, 77, 154, 0.28)', 1);
  }, [bids, asks]);
  return <canvas ref={ref} className="depth" />;
}

export function EdgeOscillator({ points }: { points: { pUp: number; ask: number | null }[] }) {
  const ref = useCanvas((ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(120, 180, 255, 0.16)';
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();
    if (points.length < 2) {
      ctx.fillStyle = '#8aa0b8';
      ctx.font = '12px Share Tech Mono, monospace';
      ctx.fillText(points.length === 0 ? '—' : 'zu wenig Entscheide', 8, 20);
      return;
    }
    const yOf = (value: number) => 6 + (1 - Math.min(1, Math.max(0, value))) * (h - 12);
    const xOf = (index: number) => (index / (points.length - 1)) * (w - 2) + 1;
    const stroke = (pick: (point: { pUp: number; ask: number | null }) => number | null, color: string) => {
      ctx.beginPath();
      let moved = false;
      points.forEach((point, index) => {
        const value = pick(point);
        if (value == null) return;
        const x = xOf(index);
        const y = yOf(value);
        if (!moved) {
          ctx.moveTo(x, y);
          moved = true;
        } else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    };
    stroke((point) => point.ask, '#ffc14a');
    stroke((point) => point.pUp, '#39f3ff');
  }, [points]);
  return <canvas ref={ref} className="osc" />;
}

export function FillHeat({
  fills,
  symbols,
  now,
}: {
  fills: { ts: number; symbol: string; realizedPnl: number | null }[];
  symbols: string[];
  now: number;
}) {
  const ref = useCanvas((ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    const hours = 8;
    const hourMs = 3_600_000;
    const end = Math.floor(now / hourMs) * hourMs;
    const start = end - (hours - 1) * hourMs;
    if (!symbols.length) return;
    const labelW = 36;
    const cellW = (w - labelW) / hours;
    const cellH = (h - 14) / symbols.length;
    let peak = 0;
    const cells: number[][] = symbols.map(() => Array.from({ length: hours }, () => 0));
    const seen: boolean[][] = symbols.map(() => Array.from({ length: hours }, () => false));
    for (const fill of fills) {
      const row = symbols.indexOf(fill.symbol);
      const col = Math.floor((fill.ts - start) / hourMs);
      if (row < 0 || col < 0 || col >= hours) continue;
      seen[row]![col] = true;
      if (fill.realizedPnl != null) {
        cells[row]![col]! += fill.realizedPnl;
        peak = Math.max(peak, Math.abs(cells[row]![col]!));
      }
    }
    ctx.font = '10px Share Tech Mono, monospace';
    ctx.textBaseline = 'middle';
    symbols.forEach((symbol, row) => {
      ctx.fillStyle = '#93a8c2';
      ctx.fillText(symbol, 0, 8 + row * cellH + cellH / 2);
      for (let col = 0; col < hours; col++) {
        const x = labelW + col * cellW + 1;
        const y = 8 + row * cellH + 1;
        const value = cells[row]![col]!;
        if (!seen[row]![col]) {
          ctx.fillStyle = 'rgba(120, 180, 255, 0.06)';
        } else if (value === 0 || peak === 0) {
          ctx.fillStyle = 'rgba(57, 243, 255, 0.28)';
        } else {
          const alpha = 0.25 + Math.min(1, Math.abs(value) / peak) * 0.7;
          ctx.fillStyle = value > 0 ? `rgba(61, 255, 154, ${alpha})` : `rgba(255, 61, 120, ${alpha})`;
        }
        ctx.fillRect(x, y, Math.max(1, cellW - 2), Math.max(1, cellH - 2));
      }
    });
  }, [fills, symbols, now]);
  return <canvas ref={ref} className="heat" />;
}

export function SimHist({ bins, min, max }: { bins: number[]; min: number | null; max: number | null }) {
  const ref = useCanvas((ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    if (!bins.length || min == null || max == null) {
      ctx.fillStyle = '#93a8c2';
      ctx.font = '12px Share Tech Mono, monospace';
      ctx.textBaseline = 'middle';
      ctx.fillText('—', 8, h / 2);
      return;
    }
    const peak = Math.max(1, ...bins);
    const gap = 2;
    const barW = (w - 4) / bins.length;
    const span = max - min || 1;
    bins.forEach((count, index) => {
      const center = min + ((index + 0.5) / bins.length) * span;
      const height = Math.max(1, (count / peak) * (h - 8));
      ctx.fillStyle = center > 0 ? 'rgba(61, 255, 154, 0.85)' : center < 0 ? 'rgba(255, 51, 85, 0.85)' : 'rgba(57, 243, 255, 0.7)';
      ctx.fillRect(2 + index * barW, h - 4 - height, Math.max(1, barW - gap), height);
    });
  }, [bins, min, max]);
  return <canvas ref={ref} className="sim-hist" />;
}

export function FlowTimeline({ points }: { points: { t: number; net: number }[] }) {
  const ref = useCanvas((ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    if (points.length < 2) {
      ctx.fillStyle = '#93a8c2';
      ctx.font = '12px Share Tech Mono, monospace';
      ctx.textBaseline = 'middle';
      ctx.fillText('—', 8, h / 2);
      return;
    }
    const values = points.map((point) => point.net);
    let min = Math.min(0, ...values);
    let max = Math.max(0, ...values);
    if (max === min) {
      min -= 1;
      max += 1;
    }
    const yOf = (value: number) => 4 + ((max - value) / (max - min)) * (h - 8);
    const xOf = (index: number) => (index / (points.length - 1)) * (w - 2) + 1;
    const last = values[values.length - 1] ?? 0;
    ctx.beginPath();
    points.forEach((point, index) => {
      const x = xOf(index);
      const y = yOf(point.net);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = last > 0 ? '#3dff9a' : last < 0 ? '#ff3355' : '#39f3ff';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    const zero = yOf(0);
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = 'rgba(147, 168, 194, 0.45)';
    ctx.beginPath();
    ctx.moveTo(0, zero);
    ctx.lineTo(w, zero);
    ctx.stroke();
    ctx.setLineDash([]);
  }, [points]);
  return <canvas ref={ref} className="flow-line" />;
}

export function EquityChart({ points, baseline }: { points: { t: number; equity: number }[]; baseline: number }) {
  const ref = useCanvas((ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    if (points.length < 2) return;
    const values = points.map((p) => p.equity);
    let min = Math.min(...values, baseline);
    let max = Math.max(...values, baseline);
    if (max === min) {
      min -= 1;
      max += 1;
    }
    const yOf = (v: number) => 6 + ((max - v) / (max - min)) * (h - 12);
    const xOf = (i: number) => (i / (points.length - 1)) * (w - 2) + 1;
    ctx.beginPath();
    ctx.moveTo(xOf(0), h);
    points.forEach((point, index) => ctx.lineTo(xOf(index), yOf(point.equity)));
    ctx.lineTo(xOf(points.length - 1), h);
    ctx.closePath();
    const last = points[points.length - 1]!.equity;
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, last >= baseline ? 'rgba(61, 255, 154, 0.28)' : 'rgba(255, 77, 154, 0.28)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.beginPath();
    points.forEach((point, index) => {
      const x = xOf(index);
      const y = yOf(point.equity);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = last >= baseline ? '#3dff9a' : '#ff4d9a';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    const baseY = yOf(baseline);
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = 'rgba(255, 193, 74, 0.7)';
    ctx.beginPath();
    ctx.moveTo(0, baseY);
    ctx.lineTo(w, baseY);
    ctx.stroke();
    ctx.setLineDash([]);
  }, [points, baseline]);
  return <canvas ref={ref} className="equity" />;
}
