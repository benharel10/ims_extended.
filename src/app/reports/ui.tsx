'use client'

import React, { useMemo, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, ChevronDown, ChevronUp, Download, Search } from 'lucide-react';
import * as XLSX from 'xlsx';

/* Shared building blocks for the Reports and Finance screens. */

export type DateRange = { from?: string; to?: string };

// Chart colours (validated categorical slots for the dark surface) and status colours.
export const SERIES = { revenue: '#338ced', cost: '#e76624', profit: '#00a888', s4: '#d28e05', s5: '#e24d8b', s6: '#9887ef' };
export const SERIES_LIST = [SERIES.revenue, SERIES.cost, SERIES.profit, SERIES.s4, SERIES.s5, SERIES.s6];
export const STATUS = { good: '#0aac23', warning: '#fbb315', serious: '#f18a59', critical: '#dc3c3d' };

export const tooltipStyle = {
    contentStyle: { backgroundColor: 'var(--bg-dark)', border: '1px solid var(--border-color)', borderRadius: 8, color: 'var(--text-main)', fontSize: 13 },
    itemStyle: { color: 'var(--text-main)' },
    labelStyle: { color: 'var(--text-muted)', marginBottom: 4 },
    cursor: { fill: 'rgba(148,163,184,0.08)' }
};
export const axisProps = { stroke: 'var(--text-muted)', fontSize: 12, tickLine: false, axisLine: false };

// ─── Formatting ───────────────────────────────────────────────────────────────

export const money = (n: number | null | undefined, digits = 0) =>
    n == null || !isFinite(n) ? '—' : `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
export const moneyShort = (n: number) => {
    const a = Math.abs(n);
    const s = a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${(a / 1e3).toFixed(a >= 1e4 ? 0 : 1)}K` : a.toFixed(0);
    return `${n < 0 ? '-' : ''}$${s}`;
};
export const pct = (n: number | null | undefined, digits = 1) => (n == null || !isFinite(n) ? '—' : `${n.toFixed(digits)}%`);
export const num = (n: number | null | undefined, digits = 0) =>
    n == null || !isFinite(n) ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
export const day = (d: string | null | undefined) => {
    if (!d) return '—';
    const [y, m, dd] = d.split('-');
    return `${dd}/${m}/${y}`;
};
export const changePct = (cur: number, prev: number | null | undefined) =>
    prev == null ? null : prev === 0 ? (cur === 0 ? 0 : null) : ((cur - prev) / Math.abs(prev)) * 100;

// ─── Period picker ────────────────────────────────────────────────────────────

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export const PRESETS = ['This month', 'Last month', 'This quarter', 'Year to date', 'Last 12 months', 'Last year', 'All time', 'Custom'] as const;
export type Preset = typeof PRESETS[number];

export function presetRange(p: Preset): DateRange {
    const now = new Date();
    const y = now.getFullYear(), m = now.getMonth();
    switch (p) {
        case 'This month': return { from: iso(new Date(y, m, 1)), to: iso(new Date(y, m + 1, 0)) };
        case 'Last month': return { from: iso(new Date(y, m - 1, 1)), to: iso(new Date(y, m, 0)) };
        case 'This quarter': { const q = Math.floor(m / 3) * 3; return { from: iso(new Date(y, q, 1)), to: iso(new Date(y, q + 3, 0)) }; }
        case 'Year to date': return { from: iso(new Date(y, 0, 1)), to: iso(now) };
        case 'Last 12 months': return { from: iso(new Date(y, m - 11, 1)), to: iso(new Date(y, m + 1, 0)) };
        case 'Last year': return { from: iso(new Date(y - 1, 0, 1)), to: iso(new Date(y - 1, 11, 31)) };
        default: return {};
    }
}

export function rangeLabel(r: DateRange) {
    if (!r.from && !r.to) return 'All time';
    return `${day(r.from) ?? '…'} – ${r.to ? day(r.to) : 'today'}`;
}

export function PeriodPicker({ preset, range, onChange }: { preset: Preset; range: DateRange; onChange: (p: Preset, r: DateRange) => void }) {
    return (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
            <select
                className="input"
                aria-label="Period"
                value={preset}
                onChange={e => {
                    const p = e.target.value as Preset;
                    onChange(p, p === 'Custom' ? range : presetRange(p));
                }}
                style={{ width: 'auto', minWidth: 150 }}
            >
                {PRESETS.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
            {preset === 'Custom' ? (
                <>
                    <input type="date" className="input" aria-label="From" value={range.from ?? ''} onChange={e => onChange('Custom', { ...range, from: e.target.value || undefined })} style={{ width: 'auto' }} />
                    <span style={{ color: 'var(--text-muted)' }}>to</span>
                    <input type="date" className="input" aria-label="To" value={range.to ?? ''} onChange={e => onChange('Custom', { ...range, to: e.target.value || undefined })} style={{ width: 'auto' }} />
                </>
            ) : (
                <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>{rangeLabel(range)}</span>
            )}
        </div>
    );
}

// ─── Cards ────────────────────────────────────────────────────────────────────

export function Kpi({ label, value, delta, goodWhenUp = true, sub, accent, icon }: {
    label: string; value: string; delta?: number | null; goodWhenUp?: boolean; sub?: React.ReactNode; accent?: string; icon?: React.ReactNode;
}) {
    const showDelta = delta != null && isFinite(delta);
    const good = showDelta && (goodWhenUp ? delta! >= 0 : delta! <= 0);
    return (
        <div className="card" style={{ padding: '1.1rem 1.25rem', display: 'flex', flexDirection: 'column', gap: '0.35rem', borderTop: accent ? `3px solid ${accent}` : undefined }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: 'var(--text-muted)', fontSize: '0.8rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                {icon}{label}
            </div>
            <div style={{ fontSize: '1.6rem', fontWeight: 700, lineHeight: 1.15 }}>{value}</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.8rem', color: 'var(--text-muted)', minHeight: '1.1rem' }}>
                {showDelta && (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2, fontWeight: 600, color: good ? STATUS.good : STATUS.critical }}>
                        {delta! >= 0 ? <ArrowUpRight size={14} /> : <ArrowDownRight size={14} />}{Math.abs(delta!).toFixed(1)}%
                    </span>
                )}
                {sub}
            </div>
        </div>
    );
}

export function KpiGrid({ children, min = 200 }: { children: React.ReactNode; min?: number }) {
    return <div style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(${min}px, 1fr))`, gap: '1rem', marginBottom: '1.25rem' }}>{children}</div>;
}

export function Panel({ title, subtitle, actions, children, style }: { title: string; subtitle?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; style?: React.CSSProperties }) {
    return (
        <div className="card" style={{ marginBottom: '1.25rem', ...style }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
                <div>
                    <h3 style={{ margin: 0, fontSize: '1.05rem' }}>{title}</h3>
                    {subtitle && <div style={{ color: 'var(--text-muted)', fontSize: '0.82rem', marginTop: 4 }}>{subtitle}</div>}
                </div>
                {actions && <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>{actions}</div>}
            </div>
            {children}
        </div>
    );
}

export function Note({ children }: { children: React.ReactNode }) {
    return <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', background: 'rgba(148,163,184,0.08)', borderRadius: 8, padding: '0.6rem 0.8rem', marginBottom: '1rem' }}>{children}</div>;
}

export function Pill({ color, children, title }: { color: string; children: React.ReactNode; title?: string }) {
    return (
        <span title={title} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 999, fontSize: '0.75rem', fontWeight: 600, whiteSpace: 'nowrap', color, background: `${color}22`, border: `1px solid ${color}55` }}>
            {children}
        </span>
    );
}

export function Empty({ children = 'No data for this period.' }: { children?: React.ReactNode }) {
    return <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>{children}</div>;
}

export function Loading() {
    return <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-muted)' }}>Loading…</div>;
}

/** Horizontal bar list: label, value, share bar. Lighter than a chart for "top N". */
export function BarList({ rows, color = SERIES.revenue, format = money }: { rows: { name: string; value: number; sub?: string }[]; color?: string; format?: (n: number) => string }) {
    const max = Math.max(1, ...rows.map(r => Math.abs(r.value)));
    if (rows.length === 0) return <Empty />;
    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            {rows.map(r => (
                <div key={r.name} title={`${r.name}: ${format(r.value)}`}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', fontSize: '0.85rem', marginBottom: 4 }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name}</span>
                        <span style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{format(r.value)}{r.sub && <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> · {r.sub}</span>}</span>
                    </div>
                    <div style={{ height: 6, background: 'rgba(148,163,184,0.12)', borderRadius: 4 }}>
                        <div style={{ width: `${(Math.abs(r.value) / max) * 100}%`, height: '100%', background: color, borderRadius: 4 }} />
                    </div>
                </div>
            ))}
        </div>
    );
}

// ─── Table ────────────────────────────────────────────────────────────────────

export type Column<T> = {
    key: string;
    label: string;
    value: (row: T) => string | number | null | undefined; // used for sorting, search and export
    render?: (row: T) => React.ReactNode;
    align?: 'left' | 'right' | 'center';
    exportValue?: (row: T) => string | number | null | undefined;
};

export function DataTable<T>({ rows, columns, initialSort, pageSize = 50, searchable = true, rowKey, expand, footer }: {
    rows: T[]; columns: Column<T>[]; initialSort?: { key: string; dir: 'asc' | 'desc' }; pageSize?: number; searchable?: boolean;
    rowKey: (row: T) => string | number; expand?: (row: T) => React.ReactNode; footer?: React.ReactNode;
}) {
    const [sort, setSort] = useState(initialSort);
    const [q, setQ] = useState('');
    const [limit, setLimit] = useState(pageSize);
    const [open, setOpen] = useState<string | number | null>(null);

    const shown = useMemo(() => {
        let out = rows;
        if (q.trim()) {
            const needle = q.trim().toLowerCase();
            out = out.filter(r => columns.some(c => String(c.value(r) ?? '').toLowerCase().includes(needle)));
        }
        if (sort) {
            const col = columns.find(c => c.key === sort.key);
            if (col) {
                out = [...out].sort((a, b) => {
                    const va = col.value(a), vb = col.value(b);
                    if (va == null && vb == null) return 0;
                    if (va == null) return 1;
                    if (vb == null) return -1;
                    const cmp = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb));
                    return sort.dir === 'asc' ? cmp : -cmp;
                });
            }
        }
        return out;
    }, [rows, columns, q, sort]);

    const th: React.CSSProperties = { padding: '0.6rem 0.75rem', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.03em', color: 'var(--text-muted)', fontWeight: 600, whiteSpace: 'nowrap', cursor: 'pointer', userSelect: 'none', position: 'sticky', top: 0, background: 'var(--bg-card)' };
    const td: React.CSSProperties = { padding: '0.6rem 0.75rem', fontSize: '0.88rem', borderTop: '1px solid var(--border-color)', verticalAlign: 'top' };

    return (
        <div>
            {searchable && rows.length > 8 && (
                <div style={{ position: 'relative', maxWidth: 280, marginBottom: '0.75rem' }}>
                    <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                    <input className="input" placeholder="Search…" value={q} onChange={e => setQ(e.target.value)} style={{ paddingLeft: 30 }} />
                </div>
            )}
            <div className="table-responsive" style={{ maxHeight: 640, overflow: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                    <thead>
                        <tr>
                            {columns.map(c => (
                                <th key={c.key} style={{ ...th, textAlign: c.align ?? 'left' }}
                                    onClick={() => setSort(s => ({ key: c.key, dir: s?.key === c.key && s.dir === 'desc' ? 'asc' : 'desc' }))}>
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                                        {c.label}
                                        {sort?.key === c.key && (sort.dir === 'desc' ? <ChevronDown size={12} /> : <ChevronUp size={12} />)}
                                    </span>
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {shown.length === 0 && <tr><td colSpan={columns.length}><Empty /></td></tr>}
                        {shown.slice(0, limit).map(r => {
                            const k = rowKey(r);
                            return (
                                <React.Fragment key={k}>
                                    <tr onClick={expand ? () => setOpen(o => (o === k ? null : k)) : undefined}
                                        style={{ cursor: expand ? 'pointer' : undefined, background: open === k ? 'rgba(148,163,184,0.06)' : undefined }}>
                                        {columns.map(c => (
                                            <td key={c.key} style={{ ...td, textAlign: c.align ?? 'left' }}>{c.render ? c.render(r) : (c.value(r) ?? '—')}</td>
                                        ))}
                                    </tr>
                                    {expand && open === k && (
                                        <tr><td colSpan={columns.length} style={{ ...td, background: 'rgba(15,23,42,0.5)', padding: '1rem' }}>{expand(r)}</td></tr>
                                    )}
                                </React.Fragment>
                            );
                        })}
                    </tbody>
                    {footer}
                </table>
            </div>
            {shown.length > limit && (
                <div style={{ textAlign: 'center', marginTop: '0.75rem' }}>
                    <button className="btn btn-ghost" onClick={() => setLimit(l => l + pageSize * 4)}>Show more ({shown.length - limit} left)</button>
                </div>
            )}
        </div>
    );
}

// ─── Export ───────────────────────────────────────────────────────────────────

export type Sheet = { name: string; rows: Record<string, unknown>[] };

export function sheetFromColumns<T>(name: string, rows: T[], columns: Column<T>[]): Sheet {
    return { name, rows: rows.map(r => Object.fromEntries(columns.map(c => [c.label, (c.exportValue ?? c.value)(r) ?? '']))) };
}

export function exportSheets(filename: string, sheets: Sheet[]) {
    const wb = XLSX.utils.book_new();
    for (const s of sheets) {
        const ws = XLSX.utils.json_to_sheet(s.rows.length ? s.rows : [{ '': 'No data' }]);
        XLSX.utils.book_append_sheet(wb, ws, s.name.slice(0, 31));
    }
    XLSX.writeFile(wb, `${filename}_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

export function ExportButton({ filename, sheets, disabled }: { filename: string; sheets: () => Sheet[]; disabled?: boolean }) {
    return (
        <button className="btn btn-outline" disabled={disabled} onClick={() => exportSheets(filename, sheets())} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Download size={16} /> Excel
        </button>
    );
}

// ─── Data loading ─────────────────────────────────────────────────────────────

type ActionResult<T> = { success: boolean; data?: T; error?: string };

/** Calls a report server action whenever `deps` change; ignores stale responses. */
export function useReport<T>(load: () => Promise<ActionResult<T>>, deps: React.DependencyList) {
    const [state, setState] = React.useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
    React.useEffect(() => {
        let live = true;
        setState(s => ({ ...s, loading: true }));
        load().then(res => {
            if (!live) return;
            setState({ data: res.success ? (res.data ?? null) : null, error: res.success ? null : res.error ?? 'Failed to load', loading: false });
        }).catch(() => live && setState({ data: null, error: 'Failed to load', loading: false }));
        return () => { live = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, deps);
    return state;
}

export function ErrorBox({ message }: { message: string }) {
    return <div className="card" style={{ color: STATUS.critical, borderColor: `${STATUS.critical}55` }}>{message}</div>;
}
