'use client'

import React, { useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertOctagon, AlertTriangle, CheckCircle2, Clock, PackageX } from 'lucide-react';
import type { abcAnalysis, stockAging, stockoutRunway, inventoryValuation, warehouseComparison } from '@/lib/reporting';
import { getAbcAnalysis, getInventoryValuation, getProductionReport, getStockAging, getStockoutRunway, getWarehouseComparison } from '../actions';
import {
    axisProps, BarList, Column, DataTable, DateRange, day, ErrorBox, ExportButton, Kpi, KpiGrid, Loading, money, moneyShort, Note, num, Panel,
    pct, Pill, SERIES, sheetFromColumns, STATUS, tooltipStyle, useReport
} from '../ui';

type Valuation = ReturnType<typeof inventoryValuation>;
type Abc = ReturnType<typeof abcAnalysis>;
type Aging = ReturnType<typeof stockAging>;
type Runway = ReturnType<typeof stockoutRunway>;
type Warehouses = ReturnType<typeof warehouseComparison>;

// ─── Valuation ────────────────────────────────────────────────────────────────

export function ValuationTab() {
    const { data, error, loading } = useReport(() => getInventoryValuation(), []);
    const wh = useReport(() => getWarehouseComparison(), []);
    if (loading && !data) return <Loading />;
    if (error) return <ErrorBox message={error} />;
    if (!data) return null;
    const d = data as Valuation;
    const warehouses = (wh.data ?? []) as Warehouses;
    type Row = Valuation['rows'][number];
    const cols: Column<Row>[] = [
        { key: 'sku', label: 'SKU', value: r => r.sku },
        { key: 'name', label: 'Item', value: r => r.name },
        { key: 'type', label: 'Type', value: r => r.type },
        { key: 'qty', label: 'Qty', value: r => r.quantity, render: r => num(r.quantity, 2), align: 'right' },
        ...d.warehouses.map(w => ({ key: `wh:${w}`, label: w, value: (r: Row) => r.byWarehouse[w] ?? 0, render: (r: Row) => (r.byWarehouse[w] ? num(r.byWarehouse[w], 2) : '—'), align: 'right' as const })),
        { key: 'cost', label: 'Unit cost', value: r => r.unitCost, render: r => <span title={r.costSource === 'BOM' ? 'Sum of BOM components' : 'Item cost'}>{money(r.unitCost, 2)}{r.costSource === 'BOM' && <span style={{ color: 'var(--text-muted)', fontSize: '0.7rem' }}> BOM</span>}</span>, align: 'right' },
        { key: 'value', label: 'Value', value: r => r.totalValue, render: r => <strong>{money(r.totalValue)}</strong>, align: 'right' },
        { key: 'share', label: 'Share', value: r => r.share, render: r => pct(r.share), align: 'right' }
    ];
    return (
        <>
            <KpiGrid>
                <Kpi label="Inventory value" value={money(d.total)} accent={SERIES.revenue} />
                {d.byType.slice(0, 3).map(t => <Kpi key={t.name} label={t.name} value={money(t.value)} sub={pct(d.total ? (t.value / d.total) * 100 : 0, 0) + ' of total'} />)}
            </KpiGrid>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '1.25rem' }}>
                <Panel title="Value by warehouse">
                    <BarList rows={warehouses.map(w => ({ name: w.name, value: w.value, sub: `${num(w.items)} items` }))} />
                </Panel>
                <Panel title="Value by item type">
                    <BarList rows={d.byType.map(t => ({ name: t.name, value: t.value }))} color={SERIES.profit} />
                </Panel>
            </div>
            <Note>Assemblies and products are valued at the sum of their BOM components (like the Production screen). Items without a BOM use their own cost.</Note>
            <Panel title="Inventory valuation"
                actions={<ExportButton filename="inventory_valuation" sheets={() => [sheetFromColumns('Valuation', d.rows, cols), { name: 'Warehouses', rows: warehouses.map(w => ({ Warehouse: w.name, Items: w.items, Units: w.units, Value: w.value })) }]} />}>
                <DataTable rows={d.rows} columns={cols} rowKey={r => r.itemId} initialSort={{ key: 'value', dir: 'desc' }} />
            </Panel>
        </>
    );
}

// ─── ABC & dead stock ─────────────────────────────────────────────────────────

const CLASS_COLOR: Record<string, string> = { A: SERIES.revenue, B: SERIES.profit, C: SERIES.s4, N: '#64748b' };
const CLASS_LABEL: Record<string, string> = { A: 'A — top 80% of usage value', B: 'B — next 15%', C: 'C — last 5%', N: 'No usage in period' };
const BUCKET_COLOR: Record<string, string> = { '0-90': STATUS.good, '91-180': STATUS.warning, '181-365': STATUS.serious, '365+': STATUS.critical, 'Never used': '#94a3b8' };

export function AbcAgingTab({ range }: { range: DateRange }) {
    const abc = useReport(() => getAbcAnalysis(range), [range.from, range.to]);
    const aging = useReport(() => getStockAging(), []);
    const [bucket, setBucket] = useState<string | null>(null);
    const [onlyNoDemand, setOnlyNoDemand] = useState(false);
    if ((abc.loading && !abc.data) || (aging.loading && !aging.data)) return <Loading />;
    if (abc.error || aging.error) return <ErrorBox message={abc.error || aging.error || ''} />;
    const a = abc.data as Abc;
    const g = aging.data as Aging;
    if (!a || !g) return null;
    type AbcRow = Abc['rows'][number];
    type AgeRow = Aging['rows'][number];

    const abcCols: Column<AbcRow>[] = [
        { key: 'cls', label: 'Class', value: r => r.cls, render: r => <Pill color={CLASS_COLOR[r.cls]}>{r.cls === 'N' ? '—' : r.cls}</Pill> },
        { key: 'sku', label: 'SKU', value: r => r.sku },
        { key: 'name', label: 'Item', value: r => r.name },
        { key: 'type', label: 'Type', value: r => r.type },
        { key: 'usageQty', label: 'Used', value: r => r.usageQty, render: r => num(r.usageQty, 2), align: 'right' },
        { key: 'usageValue', label: 'Usage value', value: r => r.usageValue, render: r => money(r.usageValue), align: 'right' },
        { key: 'share', label: 'Share', value: r => r.share, render: r => (r.usageValue ? pct(r.share) : '—'), align: 'right' },
        { key: 'cum', label: 'Cumulative', value: r => r.cumShare, render: r => (r.usageValue ? pct(r.cumShare) : '—'), align: 'right' },
        { key: 'stockValue', label: 'Stock value', value: r => r.stockValue, render: r => money(r.stockValue), align: 'right' }
    ];
    const ageCols: Column<AgeRow>[] = [
        { key: 'bucket', label: 'Last used', value: r => r.bucket, render: r => <Pill color={BUCKET_COLOR[r.bucket]}>{r.bucket === 'Never used' ? 'Never' : `${r.bucket} d`}</Pill> },
        { key: 'sku', label: 'SKU', value: r => r.sku },
        { key: 'name', label: 'Item', value: r => r.name },
        { key: 'type', label: 'Type', value: r => r.type },
        { key: 'qty', label: 'Stock', value: r => r.stockQty, render: r => num(r.stockQty, 2), align: 'right' },
        { key: 'value', label: 'Value', value: r => r.stockValue, render: r => money(r.stockValue), align: 'right' },
        { key: 'lastUsed', label: 'Last used', value: r => r.lastUsed, render: r => day(r.lastUsed) },
        { key: 'days', label: 'Days idle', value: r => r.daysSinceUse, render: r => num(r.daysSinceUse), align: 'right' },
        { key: 'lastIn', label: 'Last received', value: r => r.lastReceived, render: r => day(r.lastReceived) },
        { key: 'demand', label: 'Future demand', value: r => (r.noDemand ? 'None' : r.onOpenOrder ? 'Open order' : 'In active BOM'),
            render: r => (r.noDemand ? <Pill color={STATUS.critical}><PackageX size={12} />None</Pill> : <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>{r.onOpenOrder ? 'Open order' : 'In active BOM'}</span>) }
    ];
    const deadValue = g.buckets.filter(b => b.bucket === '181-365' || b.bucket === '365+' || b.bucket === 'Never used').reduce((x, b) => x + b.stockValue, 0);
    const ageRows = g.rows.filter(r => (!bucket || r.bucket === bucket) && (!onlyNoDemand || r.noDemand));

    return (
        <>
            <KpiGrid>
                {a.classes.map(c => (
                    <Kpi key={c.cls} label={`Class ${c.cls === 'N' ? '— (no usage)' : c.cls}`} value={`${num(c.items)} items`} accent={CLASS_COLOR[c.cls]}
                        sub={<span>usage {money(c.usageValue)} · stock {money(c.stockValue)}</span>} />
                ))}
            </KpiGrid>
            <Note>
                ABC ranks items by <strong>usage value</strong> in the selected period (quantity consumed in production, supplied to customers
                or shipped out, × unit cost). Class A items deserve the tightest control: frequent counts, safety stock, supplier follow-up.
            </Note>
            <Panel title="ABC analysis"
                actions={<ExportButton filename="abc_analysis" sheets={() => [sheetFromColumns('ABC', a.rows, abcCols), { name: 'Classes', rows: a.classes.map(c => ({ Class: CLASS_LABEL[c.cls], Items: c.items, 'Usage value': c.usageValue, 'Stock value': c.stockValue })) }]} />}>
                <DataTable rows={a.rows} columns={abcCols} rowKey={r => r.itemId} initialSort={{ key: 'usageValue', dir: 'desc' }} />
            </Panel>

            <Panel title="Dead & slow-moving stock" subtitle="Without serial numbers, stock age is measured by the last time each item left stock (production use, supply or outbound shipment)"
                actions={<ExportButton filename="dead_stock" sheets={() => [sheetFromColumns('Stock aging', g.rows, ageCols), { name: 'Buckets', rows: g.buckets.map(b => ({ 'Last used': b.bucket, Items: b.items, Value: b.stockValue })) }]} />}>
                <KpiGrid min={160}>
                    <Kpi label="Stock idle > 180 days" value={money(deadValue)} sub={pct(g.totalValue ? (deadValue / g.totalValue) * 100 : 0, 0) + ' of stock value'} accent={STATUS.serious} />
                    <Kpi label="No future demand" value={money(g.noDemand.stockValue)} sub={`${num(g.noDemand.items)} items not in any active BOM or open order`} accent={STATUS.critical} />
                </KpiGrid>
                <div style={{ width: '100%', height: 220, marginBottom: '1rem' }}>
                    <ResponsiveContainer>
                        <BarChart data={g.buckets.map(b => ({ ...b, label: b.bucket === 'Never used' ? 'Never used' : `${b.bucket} days` }))} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                            onClick={(e) => {
                                const lbl = e?.activeLabel == null ? null : String(e.activeLabel);
                                if (!lbl) return;
                                const b = lbl === 'Never used' ? lbl : lbl.replace(' days', '');
                                setBucket(cur => (cur === b ? null : b));
                            }}>
                            <CartesianGrid vertical={false} stroke="var(--border-color)" strokeOpacity={0.5} />
                            <XAxis dataKey="label" {...axisProps} />
                            <YAxis {...axisProps} tickFormatter={(v: number) => moneyShort(v)} width={56} />
                            <Tooltip {...tooltipStyle} formatter={(v, _n, p) => [`${money(Number(v))} · ${(p as { payload?: { items?: number } }).payload?.items ?? 0} items`, 'Stock value']} />
                            <Bar isAnimationActive={false} dataKey="stockValue" radius={[4, 4, 0, 0]} maxBarSize={56} style={{ cursor: 'pointer' }}>
                                {g.buckets.map(b => <Cell key={b.bucket} fill={BUCKET_COLOR[b.bucket]} fillOpacity={!bucket || bucket === b.bucket ? 1 : 0.35} />)}
                            </Bar>
                        </BarChart>
                    </ResponsiveContainer>
                </div>
                <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', flexWrap: 'wrap', marginBottom: '0.75rem', fontSize: '0.85rem' }}>
                    <span style={{ color: 'var(--text-muted)' }}>{bucket ? `Showing: last used ${bucket}` : 'Click a bar to filter'}</span>
                    {bucket && <button className="btn btn-ghost" onClick={() => setBucket(null)}>Clear filter</button>}
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                        <input type="checkbox" checked={onlyNoDemand} onChange={e => setOnlyNoDemand(e.target.checked)} /> Only items with no future demand
                    </label>
                </div>
                <DataTable rows={ageRows} columns={ageCols} rowKey={r => r.itemId} initialSort={{ key: 'value', dir: 'desc' }} />
            </Panel>
        </>
    );
}

// ─── Stockout runway ──────────────────────────────────────────────────────────

const RUNWAY_STYLE: Record<string, { color: string; icon: React.ReactNode }> = {
    'Stockout': { color: STATUS.critical, icon: <AlertOctagon size={12} /> },
    'Order now': { color: STATUS.critical, icon: <AlertTriangle size={12} /> },
    'Order soon': { color: STATUS.warning, icon: <Clock size={12} /> },
    'Below min': { color: STATUS.serious, icon: <AlertTriangle size={12} /> },
    'OK': { color: STATUS.good, icon: <CheckCircle2 size={12} /> }
};

export function RunwayTab() {
    const [windowDays, setWindowDays] = useState(90);
    const [status, setStatus] = useState<string>('Needs action');
    const { data, error, loading } = useReport(() => getStockoutRunway(windowDays), [windowDays]);
    if (loading && !data) return <Loading />;
    if (error) return <ErrorBox message={error} />;
    if (!data) return null;
    const d = data as Runway;
    type Row = Runway['rows'][number];
    const cols: Column<Row>[] = [
        { key: 'status', label: 'Status', value: r => r.status, render: r => <Pill color={RUNWAY_STYLE[r.status].color}>{RUNWAY_STYLE[r.status].icon}{r.status}</Pill> },
        { key: 'sku', label: 'SKU', value: r => r.sku },
        { key: 'name', label: 'Item', value: r => r.name },
        { key: 'source', label: 'Make / Buy', value: r => r.source, render: r => <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>{r.source === 'Make' ? 'Make (BOM)' : 'Buy'}</span> },
        { key: 'available', label: 'Available', value: r => r.available, render: r => <span title={`Stock ${num(r.stock, 2)} − reserved ${num(r.allocated, 2)}`}>{num(r.available, 2)}</span>, align: 'right' },
        { key: 'incoming', label: 'On order', value: r => r.incoming, render: r => (r.incoming ? num(r.incoming, 2) : '—'), align: 'right' },
        { key: 'daily', label: 'Use / day', value: r => r.dailyUsage, render: r => (r.dailyUsage ? num(r.dailyUsage, 2) : '—'), align: 'right' },
        { key: 'cover', label: 'Days left', value: r => r.coverDays, render: r => (r.coverDays == null ? '—' : <strong style={{ color: r.coverDays < r.leadDays ? STATUS.critical : undefined }}>{num(r.coverDays, 0)}</strong>), align: 'right' },
        { key: 'stockout', label: 'Runs out', value: r => r.stockoutDay, render: r => day(r.stockoutDay) },
        { key: 'coverInc', label: 'Days incl. on order', value: r => r.coverWithIncomingDays, render: r => num(r.coverWithIncomingDays, 0), align: 'right' },
        { key: 'lead', label: 'Lead time', value: r => r.leadDays, render: r => <span title={r.leadSource}>{r.leadDays} d{r.leadSource === 'Default' && <span style={{ color: 'var(--text-muted)' }}>*</span>}</span>, align: 'right' },
        { key: 'supplier', label: 'Last supplier', value: r => r.supplier },
        { key: 'min', label: 'Min', value: r => r.minStock, render: r => (r.minStock ? num(r.minStock, 2) : '—'), align: 'right' },
        { key: 'suggested', label: 'Suggested qty', value: r => r.suggestedQty, render: r => (r.suggestedQty ? <strong>{num(r.suggestedQty)}</strong> : '—'), align: 'right' },
        { key: 'suggestedValue', label: 'Est. cost', value: r => r.suggestedValue, render: r => (r.suggestedValue ? money(r.suggestedValue) : '—'), align: 'right' }
    ];
    const needs = ['Stockout', 'Order now', 'Order soon', 'Below min'];
    const rows = d.rows.filter(r => status === 'All' || (status === 'Needs action' ? needs.includes(r.status) : r.status === status));
    return (
        <>
            <KpiGrid>
                {d.counts.map(c => (
                    <button key={c.status} onClick={() => setStatus(s => (s === c.status ? 'Needs action' : c.status))} style={{ all: 'unset', cursor: 'pointer' }}>
                        <Kpi label={c.status} value={num(c.items)} accent={status === c.status ? RUNWAY_STYLE[c.status].color : `${RUNWAY_STYLE[c.status].color}66`} icon={RUNWAY_STYLE[c.status].icon} />
                    </button>
                ))}
            </KpiGrid>
            <Note>
                Consumption is the average daily usage over the last {d.windowDays} days. &ldquo;Days left&rdquo; = available stock (stock − reserved) ÷ usage.
                Items are <strong>Order now</strong> when stock plus open POs won&apos;t last the supplier&apos;s lead time, and <strong>Order soon</strong>{' '}
                within 30 days of that. Lead time comes from the item&apos;s own PO history, else the supplier&apos;s average, else {30} days (*).
                The suggested quantity (to buy, or to produce for items with a BOM) covers lead time + 60 days plus the minimum stock.
            </Note>
            <Panel title="Stockout runway"
                actions={<>
                    <select className="input" value={status} onChange={e => setStatus(e.target.value)} style={{ width: 'auto' }} aria-label="Status filter">
                        {['Needs action', 'All', ...d.counts.map(c => c.status)].map(s => <option key={s}>{s}</option>)}
                    </select>
                    <select className="input" value={windowDays} onChange={e => setWindowDays(Number(e.target.value))} style={{ width: 'auto' }} aria-label="Usage window">
                        {[30, 60, 90, 180, 365].map(w => <option key={w} value={w}>Usage: last {w} days</option>)}
                    </select>
                    <ExportButton filename="stockout_runway" sheets={() => [sheetFromColumns('Runway', rows, cols)]} />
                </>}>
                <DataTable rows={rows} columns={cols} rowKey={r => r.itemId} />
            </Panel>
        </>
    );
}

// ─── Production ───────────────────────────────────────────────────────────────

export function ProductionTab({ range }: { range: DateRange }) {
    const { data, error, loading } = useReport(() => getProductionReport(range), [range.from, range.to]);
    if (loading && !data) return <Loading />;
    if (error) return <ErrorBox message={error} />;
    const rows = (data ?? []) as Extract<Awaited<ReturnType<typeof getProductionReport>>, { success: true }>['data'];
    type Row = typeof rows[number];
    const cols: Column<Row>[] = [
        { key: 'day', label: 'Date', value: r => r.day, render: r => day(r.day) },
        { key: 'sku', label: 'SKU', value: r => r.sku },
        { key: 'name', label: 'Product', value: r => r.name },
        { key: 'warehouse', label: 'Warehouse', value: r => r.warehouse },
        { key: 'qty', label: 'Qty', value: r => r.quantity, render: r => num(r.quantity, 2), align: 'right' },
        { key: 'unitCost', label: 'Unit cost', value: r => r.unitCost, render: r => money(r.unitCost, 2), align: 'right' },
        { key: 'value', label: 'Value', value: r => r.valueProduced, render: r => money(r.valueProduced), align: 'right' }
    ];
    const byProduct = new Map<string, { name: string; qty: number; value: number }>();
    for (const r of rows) {
        const p = byProduct.get(r.sku) ?? { name: `${r.sku} — ${r.name}`, qty: 0, value: 0 };
        p.qty += r.quantity; p.value += r.valueProduced;
        byProduct.set(r.sku, p);
    }
    const top = [...byProduct.values()].sort((a, b) => b.value - a.value).slice(0, 8);
    return (
        <>
            <KpiGrid>
                <Kpi label="Production runs" value={num(rows.length)} />
                <Kpi label="Units produced" value={num(rows.reduce((a, r) => a + r.quantity, 0), 2)} />
                <Kpi label="Value produced" value={money(rows.reduce((a, r) => a + r.valueProduced, 0))} sub="at today's BOM cost" />
            </KpiGrid>
            <Panel title="Most produced (by value)"><BarList rows={top.map(t => ({ name: t.name, value: t.value, sub: `${num(t.qty, 2)} units` }))} /></Panel>
            <Panel title="Production history" actions={<ExportButton filename="production" sheets={() => [sheetFromColumns('Production', rows, cols)]} />}>
                <DataTable rows={rows} columns={cols} rowKey={r => r.id} initialSort={{ key: 'day', dir: 'desc' }} />
            </Panel>
        </>
    );
}
