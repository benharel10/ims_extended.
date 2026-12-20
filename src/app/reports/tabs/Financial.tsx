'use client'

import React from 'react';
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { financialOverview, customerReport, productReport } from '@/lib/reporting';
import { getCustomerReport, getFinancialOverview, getProductReport } from '../actions';
import {
    axisProps, BarList, changePct, Column, DataTable, DateRange, Empty, ErrorBox, ExportButton, Kpi, KpiGrid, Loading, money, moneyShort,
    Note, num, Panel, pct, rangeLabel, SERIES, sheetFromColumns, tooltipStyle, useReport, day
} from '../ui';

type Overview = ReturnType<typeof financialOverview>;
type Customers = ReturnType<typeof customerReport>;
type Products = ReturnType<typeof productReport>;

const marginColor = (m: number) => (m < 0 ? '#dc3c3d' : m < 15 ? '#f18a59' : 'var(--text-main)');
const MarginCell = ({ m }: { m: number }) => <span style={{ color: marginColor(m), fontWeight: 600 }}>{pct(m)}</span>;

export function EstimatedNote({ amount }: { amount: number }) {
    if (!amount) return null;
    return (
        <Note>
            {money(amount)} of this revenue comes from orders supplied before supply history was recorded. Its quantity is spread over the
            supply dates recorded for each order (or the order date) and costed at today&apos;s cost, so it is an estimate. Everything supplied from now on is exact.
        </Note>
    );
}

/** Revenue & COGS bars with the gross profit line, by month. One $ axis. */
export function MonthlyChart({ data, height = 300, showPurchases = false }: { data: Overview['monthly']; height?: number; showPurchases?: boolean }) {
    if (!data.length || data.every(d => !d.revenue && !d.cogs && !d.purchases)) return <Empty>No supplied sales in this period.</Empty>;
    return (
        <div style={{ width: '100%', height }}>
            <ResponsiveContainer>
                <ComposedChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barGap={2}>
                    <CartesianGrid vertical={false} stroke="var(--border-color)" strokeOpacity={0.5} />
                    <XAxis dataKey="label" {...axisProps} />
                    <YAxis {...axisProps} tickFormatter={(v: number) => moneyShort(v)} width={56} />
                    <Tooltip {...tooltipStyle} formatter={(v, name) => [money(Number(v)), String(name)]} />
                    <Legend wrapperStyle={{ fontSize: 12, paddingTop: 8 }} />
                    <Bar isAnimationActive={false} dataKey="revenue" name="Revenue" fill={SERIES.revenue} radius={[4, 4, 0, 0]} maxBarSize={28} />
                    <Bar isAnimationActive={false} dataKey="cogs" name="Cost of goods" fill={SERIES.cost} radius={[4, 4, 0, 0]} maxBarSize={28} />
                    {showPurchases && <Bar isAnimationActive={false} dataKey="purchases" name="Purchases received" fill={SERIES.s6} radius={[4, 4, 0, 0]} maxBarSize={28} />}
                    <Line isAnimationActive={false} dataKey="profit" name="Gross profit" stroke={SERIES.profit} strokeWidth={2} dot={{ r: 4 }} activeDot={{ r: 6 }} />
                </ComposedChart>
            </ResponsiveContainer>
        </div>
    );
}

// ─── P&L ──────────────────────────────────────────────────────────────────────

export function ProfitLossTab({ range }: { range: DateRange }) {
    const { data, error, loading } = useReport(() => getFinancialOverview(range), [range.from, range.to]);
    if (loading && !data) return <Loading />;
    if (error) return <ErrorBox message={error} />;
    if (!data) return null;
    const d = data as Overview;
    const c = d.current;
    // Only compare when the previous period actually has activity
    const p = d.prior && (d.prior.revenue > 0 || d.prior.purchases > 0) ? d.prior : null;

    const statement: { label: string; cur: string; prev: string; change: number | null; strong?: boolean; goodWhenUp?: boolean }[] = [
        { label: 'Revenue', cur: money(c.revenue), prev: p ? money(p.revenue) : '—', change: changePct(c.revenue, p?.revenue), strong: true },
        { label: 'Cost of goods sold', cur: money(c.cogs), prev: p ? money(p.cogs) : '—', change: changePct(c.cogs, p?.cogs), goodWhenUp: false },
        { label: 'Gross profit', cur: money(c.grossProfit), prev: p ? money(p.grossProfit) : '—', change: changePct(c.grossProfit, p?.grossProfit), strong: true },
        { label: 'Gross margin', cur: pct(c.margin), prev: p ? pct(p.margin) : '—', change: p ? c.margin - p.margin : null },
        { label: 'Orders supplied', cur: num(c.orders), prev: p ? num(p.orders) : '—', change: changePct(c.orders, p?.orders) },
        { label: 'Units supplied', cur: num(c.units, 2), prev: p ? num(p.units, 2) : '—', change: changePct(c.units, p?.units) },
        { label: 'Average order value', cur: money(c.avgOrder), prev: p ? money(p.avgOrder) : '—', change: changePct(c.avgOrder, p?.avgOrder) },
        { label: 'Purchases received', cur: money(c.purchases), prev: p ? money(p.purchases) : '—', change: changePct(c.purchases, p?.purchases), goodWhenUp: false }
    ];
    const monthCols: Column<Overview['monthly'][number]>[] = [
        { key: 'month', label: 'Month', value: r => r.month, render: r => r.label },
        { key: 'revenue', label: 'Revenue', value: r => r.revenue, render: r => money(r.revenue), align: 'right' },
        { key: 'cogs', label: 'COGS', value: r => r.cogs, render: r => money(r.cogs), align: 'right' },
        { key: 'profit', label: 'Gross profit', value: r => r.profit, render: r => money(r.profit), align: 'right' },
        { key: 'margin', label: 'Margin', value: r => r.margin, render: r => (r.revenue ? <MarginCell m={r.margin} /> : '—'), align: 'right' },
        { key: 'purchases', label: 'Purchases received', value: r => r.purchases, render: r => money(r.purchases), align: 'right' }
    ];

    return (
        <>
            <KpiGrid>
                <Kpi label="Revenue" value={money(c.revenue)} delta={changePct(c.revenue, p?.revenue)} sub={p ? 'vs previous period' : undefined} accent={SERIES.revenue} />
                <Kpi label="Cost of goods" value={money(c.cogs)} delta={changePct(c.cogs, p?.cogs)} goodWhenUp={false} accent={SERIES.cost} />
                <Kpi label="Gross profit" value={money(c.grossProfit)} delta={changePct(c.grossProfit, p?.grossProfit)} accent={SERIES.profit} />
                <Kpi label="Gross margin" value={pct(c.margin)} sub={p ? `${(c.margin - p.margin >= 0 ? '+' : '')}${(c.margin - p.margin).toFixed(1)} pts` : undefined} />
            </KpiGrid>
            <EstimatedNote amount={c.estimatedRevenue} />

            <Panel title="Revenue, cost and gross profit by month" subtitle={`Revenue is counted when goods are supplied · ${rangeLabel(d.range)}`}>
                <MonthlyChart data={d.monthly} showPurchases />
            </Panel>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '1.25rem' }}>
                <Panel title="Profit & loss statement" subtitle={d.previous ? (p ? `Compared with ${rangeLabel(d.previous)}` : `No activity in the previous period (${rangeLabel(d.previous)})`) : 'All time — no previous period to compare with'}
                    actions={<ExportButton filename="profit_and_loss" sheets={() => [
                        { name: 'P&L', rows: statement.map(s => ({ Line: s.label, [rangeLabel(d.range)]: s.cur, Previous: s.prev, 'Change %': s.change == null ? '' : Number(s.change.toFixed(1)) })) },
                        sheetFromColumns('By month', d.monthly, monthCols)
                    ]} />}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
                        <thead>
                            <tr style={{ color: 'var(--text-muted)', fontSize: '0.75rem', textTransform: 'uppercase' }}>
                                <th style={{ textAlign: 'left', padding: '0.5rem' }}>Line</th>
                                <th style={{ textAlign: 'right', padding: '0.5rem' }}>This period</th>
                                <th style={{ textAlign: 'right', padding: '0.5rem' }}>Previous</th>
                                <th style={{ textAlign: 'right', padding: '0.5rem' }}>Change</th>
                            </tr>
                        </thead>
                        <tbody>
                            {statement.map(s => {
                                const good = s.change == null ? null : (s.goodWhenUp === false ? s.change <= 0 : s.change >= 0);
                                return (
                                    <tr key={s.label} style={{ borderTop: '1px solid var(--border-color)', fontWeight: s.strong ? 700 : 400 }}>
                                        <td style={{ padding: '0.55rem 0.5rem' }}>{s.label}</td>
                                        <td style={{ padding: '0.55rem 0.5rem', textAlign: 'right' }}>{s.cur}</td>
                                        <td style={{ padding: '0.55rem 0.5rem', textAlign: 'right', color: 'var(--text-muted)' }}>{s.prev}</td>
                                        <td style={{ padding: '0.55rem 0.5rem', textAlign: 'right', color: good == null ? 'var(--text-muted)' : good ? '#0aac23' : '#dc3c3d' }}>
                                            {s.change == null ? '—' : `${s.change >= 0 ? '+' : ''}${s.change.toFixed(1)}${s.label === 'Gross margin' ? ' pts' : '%'}`}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </Panel>
                <Panel title="Where the profit comes from" subtitle="Top 5 customers and products by revenue">
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: 8 }}>Customers</div>
                    <BarList rows={d.topCustomers.map(t => ({ name: t.name, value: t.revenue, sub: pct(t.margin, 0) }))} />
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: '1.25rem 0 8px' }}>Products</div>
                    <BarList rows={d.topProducts.map(t => ({ name: t.name, value: t.revenue, sub: pct(t.margin, 0) }))} color={SERIES.profit} />
                </Panel>
            </div>

            <Panel title="Monthly breakdown">
                <DataTable rows={d.monthly} columns={monthCols} rowKey={r => r.month} searchable={false} />
            </Panel>
        </>
    );
}

// ─── Customers ────────────────────────────────────────────────────────────────

export function CustomersTab({ range }: { range: DateRange }) {
    const { data, error, loading } = useReport(() => getCustomerReport(range), [range.from, range.to]);
    if (loading && !data) return <Loading />;
    if (error) return <ErrorBox message={error} />;
    if (!data) return null;
    const d = data as Customers;
    type Row = Customers['rows'][number];
    const totalProfit = d.rows.reduce((a, r) => a + r.profit, 0);
    const totalBacklog = d.rows.reduce((a, r) => a + r.backlogValue, 0);
    const estimated = d.rows.reduce((a, r) => a + r.estimatedRevenue, 0);
    const cols: Column<Row>[] = [
        { key: 'customer', label: 'Customer', value: r => r.customer, render: r => <strong>{r.customer}</strong> },
        { key: 'revenue', label: 'Revenue', value: r => r.revenue, render: r => money(r.revenue), align: 'right' },
        { key: 'share', label: 'Share', value: r => r.share, render: r => pct(r.share), align: 'right' },
        { key: 'cogs', label: 'COGS', value: r => r.cogs, render: r => money(r.cogs), align: 'right' },
        { key: 'profit', label: 'Gross profit', value: r => r.profit, render: r => money(r.profit), align: 'right' },
        { key: 'margin', label: 'Margin', value: r => r.margin, render: r => (r.revenue ? <MarginCell m={r.margin} /> : '—'), align: 'right' },
        { key: 'orders', label: 'Orders', value: r => r.orders, align: 'right' },
        { key: 'avgOrder', label: 'Avg order', value: r => r.avgOrder, render: r => money(r.avgOrder), align: 'right' },
        { key: 'backlog', label: 'Open backlog', value: r => r.backlogValue, render: r => (r.backlogValue ? money(r.backlogValue) : '—'), align: 'right' },
        { key: 'lastSupply', label: 'Last supply', value: r => r.lastSupply, render: r => day(r.lastSupply) },
        { key: 'lastOrder', label: 'Last order', value: r => r.lastOrder, render: r => day(r.lastOrder) }
    ];
    const productCols: Column<Row['products'][number]>[] = [
        { key: 'sku', label: 'SKU', value: r => r.sku },
        { key: 'name', label: 'Product', value: r => r.name },
        { key: 'units', label: 'Units', value: r => r.units, render: r => num(r.units, 2), align: 'right' },
        { key: 'revenue', label: 'Revenue', value: r => r.revenue, render: r => money(r.revenue), align: 'right' },
        { key: 'profit', label: 'Gross profit', value: r => r.profit, render: r => money(r.profit), align: 'right' },
        { key: 'margin', label: 'Margin', value: r => r.margin, render: r => <MarginCell m={r.margin} />, align: 'right' }
    ];

    return (
        <>
            <KpiGrid>
                <Kpi label="Active customers" value={num(d.rows.filter(r => r.revenue > 0).length)} sub="with supplies in the period" />
                <Kpi label="Revenue" value={money(d.totalRevenue)} accent={SERIES.revenue} />
                <Kpi label="Gross profit" value={money(totalProfit)} sub={pct(d.totalRevenue ? (totalProfit / d.totalRevenue) * 100 : 0) + ' margin'} accent={SERIES.profit} />
                <Kpi label="Open backlog" value={money(totalBacklog)} sub="confirmed, not yet supplied" />
            </KpiGrid>
            <EstimatedNote amount={estimated} />
            <Panel title="Revenue by customer" subtitle="Click a customer to see its products and monthly trend"
                actions={<ExportButton filename="customers" sheets={() => [
                    sheetFromColumns('Customers', d.rows, cols),
                    { name: 'Customer products', rows: d.rows.flatMap(r => r.products.map(p => ({ Customer: r.customer, SKU: p.sku, Product: p.name, Units: p.units, Revenue: p.revenue, 'Gross profit': p.profit, 'Margin %': Number(p.margin.toFixed(1)) }))) }
                ]} />}>
                <DataTable rows={d.rows} columns={cols} rowKey={r => r.customer} initialSort={{ key: 'revenue', dir: 'desc' }}
                    expand={r => (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '1.25rem' }}>
                            <div>
                                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: 8 }}>Revenue by month</div>
                                <div style={{ width: '100%', height: 180 }}>
                                    <ResponsiveContainer>
                                        <ComposedChart data={r.monthly} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
                                            <CartesianGrid vertical={false} stroke="var(--border-color)" strokeOpacity={0.5} />
                                            <XAxis dataKey="label" {...axisProps} />
                                            <YAxis {...axisProps} tickFormatter={(v: number) => moneyShort(v)} width={50} />
                                            <Tooltip {...tooltipStyle} formatter={v => [money(Number(v)), 'Revenue']} />
                                            <Bar isAnimationActive={false} dataKey="revenue" fill={SERIES.revenue} radius={[4, 4, 0, 0]} maxBarSize={24} />
                                        </ComposedChart>
                                    </ResponsiveContainer>
                                </div>
                            </div>
                            <div>
                                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: 8 }}>Products</div>
                                <DataTable rows={r.products} columns={productCols} rowKey={p => p.sku} searchable={false} pageSize={10} initialSort={{ key: 'revenue', dir: 'desc' }} />
                            </div>
                        </div>
                    )} />
            </Panel>
        </>
    );
}

// ─── Products ─────────────────────────────────────────────────────────────────

export function ProductsTab({ range }: { range: DateRange }) {
    const { data, error, loading } = useReport(() => getProductReport(range), [range.from, range.to]);
    if (loading && !data) return <Loading />;
    if (error) return <ErrorBox message={error} />;
    if (!data) return null;
    const d = data as Products;
    type Row = Products['rows'][number];
    const cols: Column<Row>[] = [
        { key: 'sku', label: 'SKU', value: r => r.sku },
        { key: 'name', label: 'Product', value: r => r.name },
        { key: 'units', label: 'Units', value: r => r.units, render: r => num(r.units, 2), align: 'right' },
        { key: 'revenue', label: 'Revenue', value: r => r.revenue, render: r => money(r.revenue), align: 'right' },
        { key: 'share', label: 'Share', value: r => r.share, render: r => pct(r.share), align: 'right' },
        { key: 'avgPrice', label: 'Avg price', value: r => r.avgPrice, render: r => money(r.avgPrice, 2), align: 'right' },
        { key: 'avgCost', label: 'Avg cost', value: r => r.avgCost, render: r => money(r.avgCost, 2), align: 'right' },
        { key: 'currentCost', label: 'Cost today', value: r => r.currentCost, render: r => money(r.currentCost, 2), align: 'right' },
        { key: 'profit', label: 'Gross profit', value: r => r.profit, render: r => money(r.profit), align: 'right' },
        { key: 'margin', label: 'Margin', value: r => r.margin, render: r => <MarginCell m={r.margin} />, align: 'right' },
        { key: 'customers', label: 'Customers', value: r => r.customers, align: 'right' }
    ];
    const lowMargin = d.rows.filter(r => r.margin < 15).length;
    return (
        <>
            <KpiGrid>
                <Kpi label="Products sold" value={num(d.rows.length)} />
                <Kpi label="Revenue" value={money(d.totalRevenue)} accent={SERIES.revenue} />
                <Kpi label="Low-margin products" value={num(lowMargin)} sub="margin under 15%" accent={lowMargin ? '#f18a59' : undefined} />
            </KpiGrid>
            <Panel title="Product profitability" subtitle="Avg cost is the cost when the goods were supplied; Cost today is the current BOM roll-up"
                actions={<ExportButton filename="product_profitability" sheets={() => [sheetFromColumns('Products', d.rows, cols)]} />}>
                <DataTable rows={d.rows} columns={cols} rowKey={r => r.itemId} initialSort={{ key: 'revenue', dir: 'desc' }} />
            </Panel>
        </>
    );
}
