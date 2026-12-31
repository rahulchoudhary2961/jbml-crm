'use client';

import { useState } from 'react';
import { formatDay } from '@/lib/tasks';

export interface BurnDay { date: string; left: number | null; ideal: number }
const W = 600;
const H = 220;
const L = 40;
const R = 16;
const T = 16;
const B = 28;

/** Story points left each day beside an even pace (TSK-10). */
export function Burndown({ days, committed }: { days: BurnDay[]; committed: number }) {
  const [on, setOn] = useState<number | null>(null);
  const top = Math.max(4, Math.ceil(committed / 4) * 4);
  const x = (i: number) => L + (i / Math.max(1, days.length - 1)) * (W - L - R);
  const y = (v: number) => T + (1 - v / top) * (H - T - B);
  const real = days.flatMap((d, i) => (d.left === null ? [] : [{ i, v: d.left }]));
  const last = real.at(-1);
  const short = (d: string) => formatDay(d).slice(0, 6);
  const marks = [...new Set([0, Math.round((days.length - 1) / 2), days.length - 1])];
  const pick = on === null ? null : days[on];
  return (
    <div>
      <div className="flex justify-end gap-4 text-sm text-ink-700" aria-hidden="true">
        <span className="inline-flex items-center gap-2"><span className="h-0.5 w-4 bg-chart-1" />Actual</span>
        <span className="inline-flex items-center gap-2"><span className="w-4 border-t-2 border-dashed border-ink-500" />Ideal</span>
      </div>
      <div className="relative overflow-x-auto">
        <svg
          viewBox={`0 0 ${W} ${H}`} className="block w-full min-w-96" role="img" aria-label={`Burndown: ${last ? `${last.v} of ${committed} points left` : `${committed} points to do`}. The table below has every day.`}
          onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setOn(Math.max(0, Math.min(days.length - 1, Math.round((((e.clientX - r.left) / r.width) * W - L) / ((W - L - R) / Math.max(1, days.length - 1)))))); }}
          onPointerLeave={() => setOn(null)}
        >
          {[0, 1, 2, 3, 4].map((n) => (
            <g key={n}>
              <line x1={L} x2={W - R} y1={y((top / 4) * n)} y2={y((top / 4) * n)} className={n ? 'stroke-chart-grid' : 'stroke-chart-axis'} />
              <text x={L - 8} y={y((top / 4) * n) + 4} textAnchor="end" className="fill-chart-text-muted text-sm">{(top / 4) * n}</text>
            </g>
          ))}
          {marks.map((i) => <text key={i} x={x(i)} y={H - 8} textAnchor={i === 0 ? 'start' : i === days.length - 1 ? 'end' : 'middle'} className="fill-chart-text-muted text-sm">{short(days[i].date)}</text>)}
          <polyline points={days.map((d, i) => `${x(i)},${y(d.ideal)}`).join(' ')} fill="none" className="stroke-ink-500" strokeWidth="2" strokeDasharray="6 5" />
          <polyline points={real.map((p) => `${x(p.i)},${y(p.v)}`).join(' ')} fill="none" className="stroke-chart-1" strokeWidth="2" strokeLinejoin="round" />
          {on !== null && <line x1={x(on)} x2={x(on)} y1={T} y2={H - B} className="stroke-chart-axis" />}
          {last && <circle cx={x(last.i)} cy={y(last.v)} r="5" className="fill-chart-1 stroke-surface" strokeWidth="2" />}
          {last && <text x={Math.min(x(last.i) + 10, W - 90)} y={Math.max(T + 10, y(last.v) - 8)} className="fill-chart-text text-base font-semibold">{last.v} left</text>}
        </svg>
        {pick && <div className="pointer-events-none absolute top-0 rounded-md border border-line bg-surface px-2 py-1 text-sm shadow-sm" style={{ left: `${Math.min(75, (x(on!) / W) * 100)}%` }}><span className="font-semibold">{formatDay(pick.date)}</span><br />{pick.left !== null && <>Left: {pick.left}<br /></>}Ideal: {pick.ideal}</div>}
      </div>
      <details className="mt-1 text-sm">
        <summary className="text-primary">Show as a table</summary>
        <table className="mt-2 w-full text-left"><thead><tr className="text-ink-500"><th className="font-medium">Day</th><th className="font-medium">Points left</th><th className="font-medium">Ideal</th></tr></thead>
          <tbody>{days.map((d) => <tr key={d.date} className="border-t border-line-subtle"><td className="py-1">{formatDay(d.date)}</td><td>{d.left ?? '—'}</td><td>{d.ideal}</td></tr>)}</tbody></table>
      </details>
    </div>
  );
}
