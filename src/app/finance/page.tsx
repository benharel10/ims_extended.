'use client'

import React, { useState } from 'react';
import Link from 'next/link';
import { Activity, ChevronDown, ChevronRight, RefreshCw, Wallet } from 'lucide-react';
import type { financialOverview } from '@/lib/reporting';
import { getFinanceDashboard, getSyncLogs } from './actions';
import { MonthlyChart, EstimatedNote } from '../reports/tabs/Financial';
import {
    BarList, changePct, DateRange, ErrorBox, ExportButton, Kpi, KpiGrid, Loading, money, num, Panel, pct, PeriodPicker, Preset, presetRange,
    rangeLabel, SERIES, STATUS, useReport
} from '../reports/ui';

type Overview = ReturnType<typeof financialOverview>;
type SyncLog = { id: number; timestamp: string | Date; entityType: string; entityId: number; action: string; status: string; message: string | null };

export default function FinancePage() {
    const [preset, setPreset] = useState<Preset>('Year to date');
    const [range, setRange] = useState<DateRange>(() => presetRange('Year to date'));
    const [logsOpen, setLogsOpen] = useState(false);
    const [logs, setLogs] = useState<SyncLog[]>([]);
    const [logsLoading, setLogsLoading] = useState(false);
    const { data, error, loading } = useReport(() => getFinanceDashboard(range), [range.from, range.to]);

    async function loadLogs() {
        setLogsLoading(true);
        const res = await getSyncLogs();
        if (res.success) setLogs((res.data ?? []) as SyncLog[]);
        setLogsLoading(false);
    }

    const d = data as Overview | null;
    const c = d?.current;
    const p = d?.prior && (d.prior.revenue > 0 || d.prior.purchases > 0) ? d.prior : null;

    return (
        <div className="animate-fade-in">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: '1rem', marginBottom: '1.5rem' }}>
                <div>
                    <h1>Finance</h1>
                    <p style={{ color: 'var(--text-muted)' }}>Revenue, margins, inventory value and open commitments. Detailed reports are in <Link href="/reports" style={{ color: 'var(--primary)' }}>Reports</Link>.</p>
                </div>
                <PeriodPicker preset={preset} range={range} onChange={(pr, r) => { setPreset(pr); setRange(r); }} />
            </div>

            {loading && !d && <Loading />}
            {error && <ErrorBox message={error} />}
            {d && c && (
                <>
                    <KpiGrid>
                        <Kpi label="Revenue" value={money(c.revenue)} delta={changePct(c.revenue, p?.revenue)} sub={p ? 'vs previous period' : rangeLabel(d.range)} accent={SERIES.revenue} />
                        <Kpi label="Gross profit" value={money(c.grossProfit)} delta={changePct(c.grossProfit, p?.grossProfit)} accent={SERIES.profit} />
                        <Kpi label="Gross margin" value={pct(c.margin)} sub={p ? `${c.margin - p.margin >= 0 ? '+' : ''}${(c.margin - p.margin).toFixed(1)} pts` : undefined} />
                        <Kpi label="Orders supplied" value={num(c.orders)} delta={changePct(c.orders, p?.orders)} sub={`avg ${money(c.avgOrder)}`} />
                        <Kpi label="Purchases received" value={money(c.purchases)} delta={changePct(c.purchases, p?.purchases)} goodWhenUp={false} accent={SERIES.s6} />
                    </KpiGrid>
                    <EstimatedNote amount={c.estimatedRevenue} />

                    <Panel title="Revenue, cost and gross profit" subtitle={`By month · revenue is counted when goods are supplied · ${rangeLabel(d.range)}`}
                        actions={<ExportButton filename="finance" sheets={() => [
                            { name: 'Summary', rows: [
                                { Metric: 'Revenue', Value: c.revenue }, { Metric: 'Cost of goods', Value: c.cogs }, { Metric: 'Gross profit', Value: c.grossProfit },
                                { Metric: 'Gross margin %', Value: Number(c.margin.toFixed(1)) }, { Metric: 'Orders supplied', Value: c.orders },
                                { Metric: 'Purchases received', Value: c.purchases }, { Metric: 'Open backlog', Value: d.backlog.value },
                                { Metric: 'Open purchase orders', Value: d.openPurchases.value }, { Metric: 'Inventory value', Value: d.inventory.total }
                            ] },
                            { name: 'By month', rows: d.monthly.map(m => ({ Month: m.label, Revenue: m.revenue, COGS: m.cogs, 'Gross profit': m.profit, 'Margin %': Number(m.margin.toFixed(1)), 'Purchases received': m.purchases })) },
                            { name: 'Top customers', rows: d.topCustomers.map(t => ({ Customer: t.name, Revenue: t.revenue, 'Gross profit': t.profit, 'Margin %': Number(t.margin.toFixed(1)) })) }
                        ]} />}>
                        <MonthlyChart data={d.monthly} height={320} />
                    </Panel>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '1.25rem' }}>
                        <Panel title="Top customers" subtitle="By revenue · margin after the dot" actions={<Link href="/reports" className="btn btn-ghost" style={{ fontSize: '0.8rem' }}>All customers →</Link>}>
                            <BarList rows={d.topCustomers.map(t => ({ name: t.name, value: t.revenue, sub: pct(t.margin, 0) }))} />
                        </Panel>
                        <Panel title="Top products" subtitle="By revenue · margin after the dot">
                            <BarList rows={d.topProducts.map(t => ({ name: t.name, value: t.revenue, sub: pct(t.margin, 0) }))} color={SERIES.profit} />
                        </Panel>
                    </div>

                    <h3 style={{ margin: '0.5rem 0 1rem', display: 'flex', alignItems: 'center', gap: 8 }}><Wallet size={18} /> Balance today</h3>
                    <KpiGrid>
                        <Kpi label="Inventory value" value={money(d.inventory.total)} sub="at BOM / item cost" accent={SERIES.revenue} />
                        <Kpi label="Open sales backlog" value={money(d.backlog.value)} sub={`${num(d.backlog.orders)} orders · ${money(d.backlog.profit)} expected profit`} accent={SERIES.profit} />
                        <Kpi label="Open purchase orders" value={money(d.openPurchases.value)} sub={`${num(d.openPurchases.orders)} POs still to receive`} accent={SERIES.cost} />
                    </KpiGrid>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '1.25rem' }}>
                        <Panel title="Inventory value by type"><BarList rows={d.inventory.byType} /></Panel>
                        <Panel title="Inventory value by warehouse"><BarList rows={d.inventory.byWarehouse} color={SERIES.profit} /></Panel>
                    </div>
                </>
            )}

            <div className="card" style={{ marginTop: '0.5rem' }}>
                <button onClick={() => { if (!logsOpen && logs.length === 0) loadLogs(); setLogsOpen(o => !o); }} style={{ all: 'unset', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
                    {logsOpen ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                    <Activity size={18} /> <strong>iCount sync log</strong>
                    <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>webhook events and the due date found in each PO</span>
                </button>
                {logsOpen && (
                    <div style={{ marginTop: '1rem' }}>
                        <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
                            <button onClick={loadLogs} className="btn btn-ghost" title="Refresh"><RefreshCw size={16} /></button>
                        </div>
                        {logsLoading ? <Loading /> : (
                            <div className="table-responsive">
                                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                                    <thead>
                                        <tr style={{ textAlign: 'left', color: 'var(--text-muted)' }}>
                                            {['Time', 'Entity', 'Ref', 'Action', 'Status', 'Message'].map(h => <th key={h} style={{ padding: '0.6rem' }}>{h}</th>)}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {logs.length === 0 ? (
                                            <tr><td colSpan={6} style={{ padding: '1rem', textAlign: 'center', color: 'var(--text-muted)' }}>No logs found.</td></tr>
                                        ) : logs.map(log => (
                                            <tr key={log.id} style={{ borderTop: '1px solid var(--border-color)' }}>
                                                <td style={{ padding: '0.6rem', whiteSpace: 'nowrap' }}>{new Date(log.timestamp).toLocaleString('en-GB')}</td>
                                                <td style={{ padding: '0.6rem' }}>{log.entityType}</td>
                                                <td style={{ padding: '0.6rem' }}>#{log.entityId}</td>
                                                <td style={{ padding: '0.6rem' }}>{log.action}</td>
                                                <td style={{ padding: '0.6rem', color: log.status === 'Success' ? STATUS.good : log.status === 'NoDueDate' ? STATUS.warning : STATUS.critical, fontWeight: 600 }}>{log.status}</td>
                                                <td style={{ padding: '0.6rem', color: 'var(--text-muted)', wordBreak: 'break-word' }}>{log.message}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
