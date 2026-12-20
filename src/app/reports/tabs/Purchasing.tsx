'use client'

import React from 'react';
import Link from 'next/link';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { CheckCircle2, Clock, XCircle } from 'lucide-react';
import type { supplierPerformance, qualityReport } from '@/lib/reporting';
import { getPurchaseOrderReport, getQualityReport, getSupplierPerformance } from '../actions';
import {
    axisProps, Column, DataTable, DateRange, day, Empty, ErrorBox, ExportButton, Kpi, KpiGrid, Loading, money, Note, num, Panel, pct, Pill,
    sheetFromColumns, STATUS, tooltipStyle, useReport
} from '../ui';

type Suppliers = ReturnType<typeof supplierPerformance>;
type Quality = ReturnType<typeof qualityReport>;

const rateColor = (r: number | null, good = 95, ok = 85) => (r == null ? 'var(--text-muted)' : r >= good ? STATUS.good : r >= ok ? STATUS.warning : STATUS.critical);
const Rate = ({ value, good, ok }: { value: number | null; good?: number; ok?: number }) =>
    <span style={{ color: rateColor(value, good, ok), fontWeight: 600 }}>{pct(value, 0)}</span>;
const daysTxt = (n: number | null | undefined) => (n == null ? '—' : `${num(n, 1)} d`);

export function SuppliersTab({ range }: { range: DateRange }) {
    const { data, error, loading } = useReport(() => getSupplierPerformance(range), [range.from, range.to]);
    if (loading && !data) return <Loading />;
    if (error) return <ErrorBox message={error} />;
    if (!data) return null;
    const d = data as Suppliers;
    type Row = Suppliers['rows'][number];
    type PoRow = Suppliers['orders'][number];

    const cols: Column<Row>[] = [
        { key: 'supplier', label: 'Supplier', value: r => r.supplier, exportValue: r => r.supplier, render: r => <div><strong>{r.supplier}</strong>{r.alsoAs && <div style={{ color: 'var(--text-muted)', fontSize: '0.72rem' }}>also as: {r.alsoAs}</div>}</div> },
        { key: 'poCount', label: 'POs', value: r => r.poCount, align: 'right' },
        { key: 'avgLead', label: 'Avg lead time', value: r => r.avgLeadDays, render: r => daysTxt(r.avgLeadDays), align: 'right' },
        { key: 'range', label: 'Min–max', value: r => r.maxLeadDays, render: r => (r.minLeadDays == null ? '—' : `${r.minLeadDays}–${r.maxLeadDays} d`), align: 'right' },
        { key: 'firstLead', label: 'To 1st receipt', value: r => r.avgFirstLeadDays, render: r => daysTxt(r.avgFirstLeadDays), align: 'right' },
        { key: 'onTime', label: 'On time', value: r => r.onTimePct, render: r => (r.withDueDate ? <span><Rate value={r.onTimePct} good={90} ok={75} /> <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>({r.onTime}/{r.withDueDate})</span></span> : <span style={{ color: 'var(--text-muted)' }}>no due dates</span>), align: 'right' },
        { key: 'qc', label: 'QC pass', value: r => r.passRate, render: r => (r.inspections ? <span><Rate value={r.passRate} /> <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>({r.passed}/{r.inspections})</span></span> : '—'), align: 'right' },
        { key: 'failed', label: 'QC fails', value: r => r.failed, render: r => (r.failed ? <span style={{ color: STATUS.critical, fontWeight: 600 }}>{r.failed}</span> : '0'), align: 'right' },
        { key: 'open', label: 'Open', value: r => r.open, render: r => (r.lateOpen ? <span>{r.open} <Pill color={STATUS.critical}>{r.lateOpen} late</Pill></span> : r.open), align: 'right' },
        { key: 'spend', label: 'Spend (received)', value: r => r.spend, render: r => money(r.spend), align: 'right' },
        { key: 'lastOrder', label: 'Last order', value: r => r.lastOrder, render: r => day(r.lastOrder) }
    ];
    const poCols: Column<PoRow>[] = [
        { key: 'po', label: 'PO', value: r => r.poNumber, render: r => <Link href={`/purchasing/${r.id}`} style={{ color: 'var(--primary)' }}>{r.poNumber}</Link> },
        { key: 'supplier', label: 'Supplier', value: r => r.supplier },
        { key: 'status', label: 'Status', value: r => r.status },
        { key: 'order', label: 'Ordered', value: r => r.orderDay, render: r => day(r.orderDay) },
        { key: 'due', label: 'Due date', value: r => r.dueDay, render: r => day(r.dueDay) },
        { key: 'first', label: '1st receipt', value: r => r.firstReceipt, render: r => day(r.firstReceipt) },
        { key: 'final', label: 'Fully received', value: r => r.finalReceipt, render: r => day(r.finalReceipt) },
        { key: 'lead', label: 'Lead time', value: r => r.leadDays, render: r => daysTxt(r.leadDays), align: 'right' },
        {
            key: 'onTime', label: 'On time', value: r => (r.onTime == null ? (r.lateOpen ? 'Late (open)' : '') : r.onTime ? 'Yes' : 'Late'),
            render: r => r.onTime === true ? <Pill color={STATUS.good}><CheckCircle2 size={12} />On time</Pill>
                : r.onTime === false ? <Pill color={STATUS.critical}><XCircle size={12} />Late</Pill>
                    : r.lateOpen ? <Pill color={STATUS.critical}><Clock size={12} />Overdue</Pill> : '—'
        },
        { key: 'qc', label: 'QC', value: r => `${r.qcPass}/${r.qcFail}`, render: r => (r.qcPass + r.qcFail ? <span><span style={{ color: STATUS.good }}>{r.qcPass}✓</span> {r.qcFail > 0 && <span style={{ color: STATUS.critical }}>{r.qcFail}✗</span>}</span> : '—') },
        { key: 'value', label: 'Value', value: r => r.value, render: r => money(r.value), align: 'right' }
    ];

    return (
        <>
            <KpiGrid>
                <Kpi label="Suppliers" value={num(d.summary.suppliers)} sub={`${num(d.summary.pos)} POs ordered in the period`} />
                <Kpi label="Avg lead time" value={daysTxt(d.summary.avgLeadDays)} sub="order date → fully received" icon={<Clock size={14} />} />
                <Kpi label="On-time delivery" value={pct(d.summary.onTimePct, 0)} sub={`${num(d.summary.withDueDate)} POs have a due date`} />
                <Kpi label="Overdue open POs" value={num(d.summary.lateOpen)} accent={d.summary.lateOpen ? STATUS.critical : undefined} />
                <Kpi label="Spend (received)" value={money(d.summary.spend)} />
            </KpiGrid>
            <Note>
                Lead time runs from the PO&apos;s order date to the day you clicked <strong>Confirm Receipt</strong> for the last items
                (&ldquo;To 1st receipt&rdquo; uses the first partial receipt). &ldquo;On time&rdquo; is only scored for POs that have a due date.
                QC uses the Pass/Fail inspections attached to each PO.
            </Note>
            <Panel title="Supplier scorecard"
                actions={<ExportButton filename="supplier_performance" sheets={() => [sheetFromColumns('Suppliers', d.rows, cols), sheetFromColumns('Purchase orders', d.orders, poCols)]} />}>
                <DataTable rows={d.rows} columns={cols} rowKey={r => r.supplier} initialSort={{ key: 'spend', dir: 'desc' }}
                    expand={r => <DataTable rows={d.orders.filter(o => o.supplier === r.supplier)} columns={poCols.filter(c => c.key !== 'supplier')} rowKey={o => o.id} searchable={false} pageSize={20} />} />
            </Panel>
            {d.rows.some(r => r.avgLeadDays != null) && (
                <Panel title="Average lead time by supplier (days)">
                    <div style={{ width: '100%', height: Math.max(160, d.rows.filter(r => r.avgLeadDays != null).length * 34) }}>
                        <ResponsiveContainer>
                            <BarChart layout="vertical" data={d.rows.filter(r => r.avgLeadDays != null).map(r => ({ name: r.supplier, lead: Number((r.avgLeadDays ?? 0).toFixed(1)) })).sort((a, b) => b.lead - a.lead)} margin={{ left: 8, right: 16 }}>
                                <CartesianGrid horizontal={false} stroke="var(--border-color)" strokeOpacity={0.5} />
                                <XAxis type="number" {...axisProps} />
                                <YAxis type="category" dataKey="name" {...axisProps} width={160} />
                                <Tooltip {...tooltipStyle} formatter={v => [`${v} days`, 'Avg lead time']} />
                                <Bar isAnimationActive={false} dataKey="lead" fill="#338ced" radius={[0, 4, 4, 0]} maxBarSize={20} />
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                </Panel>
            )}
        </>
    );
}

export function QualityTab({ range }: { range: DateRange }) {
    const { data, error, loading } = useReport(() => getQualityReport(range), [range.from, range.to]);
    if (loading && !data) return <Loading />;
    if (error) return <ErrorBox message={error} />;
    if (!data) return null;
    const d = data as Quality;
    type S = Quality['bySupplier'][number];
    type I = Quality['byItem'][number];
    type R = Quality['records'][number];
    const supCols: Column<S>[] = [
        { key: 'supplier', label: 'Supplier', value: r => r.supplier, render: r => <strong>{r.supplier}</strong> },
        { key: 'inspections', label: 'Inspections', value: r => r.inspections, align: 'right' },
        { key: 'passed', label: 'Pass', value: r => r.passed, align: 'right' },
        { key: 'failed', label: 'Fail', value: r => r.failed, render: r => (r.failed ? <span style={{ color: STATUS.critical, fontWeight: 600 }}>{r.failed}</span> : '0'), align: 'right' },
        { key: 'rate', label: 'Pass rate', value: r => r.passRate, render: r => <Rate value={r.passRate} />, align: 'right' }
    ];
    const itemCols: Column<I>[] = [
        { key: 'sku', label: 'SKU', value: r => r.sku },
        { key: 'name', label: 'Item', value: r => r.name },
        { key: 'suppliers', label: 'Supplier(s)', value: r => r.suppliers },
        { key: 'inspections', label: 'Inspections', value: r => r.inspections, align: 'right' },
        { key: 'failed', label: 'Fail', value: r => r.failed, render: r => (r.failed ? <span style={{ color: STATUS.critical, fontWeight: 600 }}>{r.failed}</span> : '0'), align: 'right' },
        { key: 'rate', label: 'Pass rate', value: r => r.passRate, render: r => <Rate value={r.passRate} />, align: 'right' }
    ];
    const recCols: Column<R>[] = [
        { key: 'day', label: 'Date', value: r => r.day, render: r => day(r.day) },
        { key: 'status', label: 'Result', value: r => r.status, render: r => (r.status === 'Fail' ? <Pill color={STATUS.critical}><XCircle size={12} />Fail</Pill> : <Pill color={STATUS.good}><CheckCircle2 size={12} />Pass</Pill>) },
        { key: 'sku', label: 'SKU', value: r => r.sku },
        { key: 'name', label: 'Item', value: r => r.name },
        { key: 'po', label: 'PO', value: r => r.poNumber },
        { key: 'supplier', label: 'Supplier', value: r => r.supplier },
        { key: 'notes', label: 'Notes', value: r => r.notes }
    ];
    return (
        <>
            <KpiGrid>
                <Kpi label="Inspections" value={num(d.summary.inspections)} />
                <Kpi label="Pass rate" value={pct(d.summary.passRate)} accent={rateColor(d.summary.passRate)} />
                <Kpi label="Failed" value={num(d.summary.failed)} accent={d.summary.failed ? STATUS.critical : undefined} />
                <Kpi label="Suppliers with fails" value={num(d.bySupplier.filter(s => s.failed > 0).length)} />
            </KpiGrid>
            {d.monthly.length > 0 && (
                <Panel title="Inspections by month">
                    <div style={{ width: '100%', height: 240 }}>
                        <ResponsiveContainer>
                            <BarChart data={d.monthly} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                                <CartesianGrid vertical={false} stroke="var(--border-color)" strokeOpacity={0.5} />
                                <XAxis dataKey="label" {...axisProps} />
                                <YAxis {...axisProps} allowDecimals={false} width={36} />
                                <Tooltip {...tooltipStyle} />
                                <Legend wrapperStyle={{ fontSize: 12 }} />
                                <Bar isAnimationActive={false} dataKey="passed" name="Pass" stackId="a" fill="#00a888" maxBarSize={28} />
                                <Bar isAnimationActive={false} dataKey="failed" name="Fail" stackId="a" fill="#e76624" radius={[4, 4, 0, 0]} maxBarSize={28} />
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                </Panel>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))', gap: '1.25rem' }}>
                <Panel title="By supplier"><DataTable rows={d.bySupplier} columns={supCols} rowKey={r => r.supplier} searchable={false} /></Panel>
                <Panel title="By item"><DataTable rows={d.byItem} columns={itemCols} rowKey={r => r.sku} pageSize={15} /></Panel>
            </div>
            <Panel title="Inspection log" subtitle={d.failures.length ? `${d.failures.length} failed inspection(s) in the period` : undefined}
                actions={<ExportButton filename="quality" sheets={() => [sheetFromColumns('Inspections', d.records, recCols), sheetFromColumns('By supplier', d.bySupplier, supCols), sheetFromColumns('By item', d.byItem, itemCols)]} />}>
                {d.records.length ? <DataTable rows={d.records} columns={recCols} rowKey={r => r.id} initialSort={{ key: 'day', dir: 'desc' }} /> : <Empty>No inspections in this period.</Empty>}
            </Panel>
        </>
    );
}

export function PurchaseOrdersTab({ range }: { range: DateRange }) {
    const { data, error, loading } = useReport(() => getPurchaseOrderReport(range), [range.from, range.to]);
    if (loading && !data) return <Loading />;
    if (error) return <ErrorBox message={error} />;
    const rows = (data ?? []) as Extract<Awaited<ReturnType<typeof getPurchaseOrderReport>>, { success: true }>['data'];
    type Row = typeof rows[number];
    const cols: Column<Row>[] = [
        { key: 'po', label: 'PO', value: r => r.poNumber, render: r => <Link href={`/purchasing/${r.id}`} style={{ color: 'var(--primary)' }}>{r.poNumber}</Link> },
        { key: 'supplier', label: 'Supplier', value: r => r.supplier },
        { key: 'status', label: 'Status', value: r => r.status, render: r => <span>{r.status} {r.lateOpen && <Pill color={STATUS.critical}>Overdue</Pill>}</span> },
        { key: 'order', label: 'Ordered', value: r => r.orderDay, render: r => day(r.orderDay) },
        { key: 'due', label: 'Due', value: r => r.dueDay, render: r => day(r.dueDay) },
        { key: 'received', label: 'Fully received', value: r => r.finalReceipt, render: r => day(r.finalReceipt) },
        { key: 'lines', label: 'Lines', value: r => r.lines, align: 'right' },
        { key: 'completion', label: 'Received', value: r => r.completion, align: 'right',
            render: r => (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'flex-end' }}>
                    <div style={{ width: 60, height: 6, background: 'rgba(148,163,184,0.15)', borderRadius: 4 }}>
                        <div style={{ width: `${Math.min(100, r.completion)}%`, height: '100%', background: r.completion >= 100 ? STATUS.good : '#338ced', borderRadius: 4 }} />
                    </div>
                    {pct(r.completion, 0)}
                </div>
            ) },
        { key: 'value', label: 'Value', value: r => r.value, render: r => money(r.value), align: 'right' },
        { key: 'openValue', label: 'Still to receive', value: r => r.openValue, render: r => (r.openValue ? money(r.openValue) : '—'), align: 'right' }
    ];
    const open = rows.filter(r => !['Completed', 'Cancelled', 'Draft'].includes(r.status));
    return (
        <>
            <KpiGrid>
                <Kpi label="POs" value={num(rows.length)} />
                <Kpi label="Open" value={num(open.length)} />
                <Kpi label="Overdue" value={num(rows.filter(r => r.lateOpen).length)} accent={rows.some(r => r.lateOpen) ? STATUS.critical : undefined} />
                <Kpi label="Still to receive" value={money(open.reduce((a, r) => a + r.openValue, 0))} />
            </KpiGrid>
            <Panel title="Purchase order tracking" subtitle="Values use the PO line unit cost"
                actions={<ExportButton filename="purchase_orders" sheets={() => [sheetFromColumns('Purchase orders', rows, cols)]} />}>
                <DataTable rows={rows} columns={cols} rowKey={r => r.id} initialSort={{ key: 'order', dir: 'desc' }} />
            </Panel>
        </>
    );
}
