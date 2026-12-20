/**
 * Report engine shared by /reports and /finance. Everything is computed on the fly from the existing tables.
 *
 * Revenue / COGS are recognised when goods are supplied:
 *  - `SalesSupply` rows (written by Supply and by shipped-qty edits) carry their own date, price and the cost at supply time.
 *  - Quantities shipped before `SalesSupply` existed ("legacy") are dated at the order's last supply log, or its creation
 *    date, and costed at today's cost. They are flagged `estimated`.
 * Costs come from `buildCostMap` (BOM roll-up, like the Production screen).
 * Days and months are bucketed in Israel time.
 */
import { prisma } from '@/lib/prisma';
import { buildCostMap } from '@/lib/costing';
import { canonicalSupplier } from '@/lib/suppliers';

export type DateRange = { from?: string; to?: string }; // 'YYYY-MM-DD', inclusive

const TZ = 'Asia/Jerusalem';
const DAY_MS = 86_400_000;
const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

export const dayKey = (d: Date) => dayFmt.format(d); // YYYY-MM-DD in Israel time
export const monthKey = (d: Date) => dayKey(d).slice(0, 7);
export const todayKey = () => dayKey(new Date());

export function addDays(day: string, n: number): string {
    const [y, m, d] = day.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d) + n * DAY_MS).toISOString().slice(0, 10);
}
export function daysBetween(a: string, b: string): number {
    const pa = a.split('-').map(Number), pb = b.split('-').map(Number);
    return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / DAY_MS);
}
const isDay = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
export function normalizeRange(r?: DateRange): DateRange {
    return { from: isDay(r?.from) ? r!.from : undefined, to: isDay(r?.to) ? r!.to : undefined };
}
export const inRange = (day: string, r: DateRange) => (!r.from || day >= r.from) && (!r.to || day <= r.to);

/** The period of the same length right before `r` (null for open-ended ranges). */
export function previousRange(r: DateRange): DateRange | null {
    if (!r.from || !r.to) return null;
    const len = daysBetween(r.from, r.to) + 1;
    return { from: addDays(r.from, -len), to: addDays(r.from, -1) };
}

/** Month keys from..to inclusive ('YYYY-MM'). */
export function monthsBetween(fromMonth: string, toMonth: string): string[] {
    const out: string[] = [];
    let [y, m] = fromMonth.split('-').map(Number);
    const [ty, tm] = toMonth.split('-').map(Number);
    while ((y < ty || (y === ty && m <= tm)) && out.length < 120) {
        out.push(`${y}-${String(m).padStart(2, '0')}`);
        m++; if (m > 12) { m = 1; y++; }
    }
    return out;
}
export function monthLabel(key: string): string {
    const [y, m] = key.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, 15)).toLocaleString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' });
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const pct = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0);

// ─── Loaders ──────────────────────────────────────────────────────────────────

export type SaleEvent = {
    day: string;
    soId: number; soNumber: string; customer: string;
    itemId: number; sku: string; name: string; type: string;
    qty: number; revenue: number; cost: number;
    estimated: boolean;
};

export type ReportContext = Awaited<ReturnType<typeof loadContext>>;

/** Loads everything the reports need in one go (a few queries; the data set is a small business's). */
export async function loadContext() {
    const [costMap, items, orders, logs, pos, inspections, runs, boms, shipments, warehouses, stocks] = await Promise.all([
        buildCostMap(prisma),
        prisma.item.findMany({
            select: { id: true, sku: true, name: true, type: true, currentStock: true, allocatedStock: true, minStock: true, cost: true, price: true, brand: true, createdAt: true, deletedAt: true }
        }),
        prisma.salesOrder.findMany({
            where: { status: { not: 'Draft' } },
            select: {
                id: true, soNumber: true, customer: true, status: true, createdAt: true,
                lines: { select: { id: true, itemId: true, quantity: true, shipped: true, unitPrice: true } },
                supplies: { select: { lineId: true, quantity: true, unitPrice: true, unitCost: true, createdAt: true } }
            }
        }),
        prisma.systemLog.findMany({
            where: { action: { in: ['SUPPLY_SO_ITEMS', 'UPDATE_LINE_SHIPPED_QTY', 'RECEIVE_ITEMS'] }, entityId: { not: null } },
            select: { action: true, entityId: true, createdAt: true, details: true }
        }),
        prisma.purchaseOrder.findMany({
            select: {
                id: true, poNumber: true, supplier: true, status: true, createdAt: true, updatedAt: true, orderDate: true, dueDate: true, deliveredAt: true, leadTimeDays: true,
                lines: { select: { itemId: true, quantity: true, received: true, unitCost: true } }
            }
        }),
        prisma.inspectionRecord.findMany({
            select: { id: true, itemId: true, poId: true, status: true, notes: true, createdAt: true, fileName: true }
        }),
        prisma.productionRun.findMany({
            select: { id: true, itemId: true, quantity: true, createdAt: true, components: { select: { itemId: true, qtyPerUnit: true } } }
        }),
        prisma.bOM.findMany({ where: { deletedAt: null }, select: { parentId: true, childId: true, quantity: true, parent: { select: { deletedAt: true } } } }),
        prisma.shipment.findMany({
            where: { type: 'Outbound', status: { in: ['Shipped', 'Delivered', 'Completed'] } },
            select: { shipDate: true, receiveDate: true, updatedAt: true, packages: { select: { items: { select: { itemId: true, quantity: true } } } } }
        }),
        prisma.warehouse.findMany({ select: { id: true, name: true } }),
        prisma.itemStock.findMany({ select: { itemId: true, warehouseId: true, quantity: true } })
    ]);

    const itemById = new Map(items.map(i => [i.id, i]));
    const costOf = (id: number) => costMap.get(id) ?? 0;

    // Supply / receipt logs per entity
    const supplyLogs = new Map<number, { at: Date; weight: number }[]>();
    const receiptLogs = new Map<number, Date[]>();
    for (const l of logs) {
        if (l.entityId == null) continue;
        if (l.action === 'RECEIVE_ITEMS') {
            const arr = receiptLogs.get(l.entityId) ?? [];
            arr.push(l.createdAt);
            receiptLogs.set(l.entityId, arr);
            continue;
        }
        let weight = 1;
        try {
            const d = JSON.parse(l.details ?? '{}');
            if (l.action === 'SUPPLY_SO_ITEMS' && Number(d.itemsSupplied) > 0) weight = Number(d.itemsSupplied);
            if (l.action === 'UPDATE_LINE_SHIPPED_QTY' && !(Number(d.newShipped) > Number(d.oldShipped))) weight = 0; // decreases ship nothing
        } catch { /* keep weight 1 */ }
        if (weight <= 0) continue;
        const arr = supplyLogs.get(l.entityId) ?? [];
        arr.push({ at: l.createdAt, weight });
        supplyLogs.set(l.entityId, arr);
    }
    /**
     * Dates for quantities shipped before SalesSupply existed. The old logs say when an order was supplied but not how much,
     * so the quantity is spread over the order's supply logs written before its first SalesSupply row (weighted by the
     * number of lines each supply touched). Orders with no such log use their creation date.
     */
    const legacySplit = (soId: number, created: Date, firstSupply: Date | null): { day: string; share: number }[] => {
        const before = (supplyLogs.get(soId) ?? []).filter(x => !firstSupply || x.at < firstSupply);
        if (!before.length) return [{ day: dayKey(created), share: 1 }];
        const total = before.reduce((a, x) => a + x.weight, 0);
        return before.map(x => ({ day: dayKey(x.at), share: x.weight / total }));
    };

    // ── Sales events ──
    const sales: SaleEvent[] = [];
    const backlog: { soId: number; soNumber: string; customer: string; itemId: number; qty: number; value: number; cost: number; orderDay: string }[] = [];
    for (const so of orders) {
        const suppliedByLine = new Map<number, number>();
        for (const s of so.supplies) {
            const line = so.lines.find(l => l.id === s.lineId);
            if (!line) continue;
            const it = itemById.get(line.itemId);
            const q = Number(s.quantity);
            suppliedByLine.set(s.lineId, (suppliedByLine.get(s.lineId) ?? 0) + q);
            sales.push({
                day: dayKey(s.createdAt), soId: so.id, soNumber: so.soNumber, customer: so.customer,
                itemId: line.itemId, sku: it?.sku ?? '?', name: it?.name ?? '?', type: it?.type ?? '',
                qty: q, revenue: q * s.unitPrice, cost: q * s.unitCost, estimated: false
            });
        }
        const firstSupply = so.supplies.length ? new Date(Math.min(...so.supplies.map(x => x.createdAt.getTime()))) : null;
        const split = legacySplit(so.id, so.createdAt, firstSupply);
        for (const line of so.lines) {
            const it = itemById.get(line.itemId);
            const legacy = Number(line.shipped) - (suppliedByLine.get(line.id) ?? 0);
            if (legacy > 1e-9) {
                for (const part of split) {
                    const q = legacy * part.share;
                    sales.push({
                        day: part.day, soId: so.id, soNumber: so.soNumber, customer: so.customer,
                        itemId: line.itemId, sku: it?.sku ?? '?', name: it?.name ?? '?', type: it?.type ?? '',
                        qty: q, revenue: q * Number(line.unitPrice), cost: q * costOf(line.itemId), estimated: true
                    });
                }
            }
            const open = Number(line.quantity) - Number(line.shipped);
            if ((so.status === 'Confirmed' || so.status === 'Shipped') && open > 1e-9) {
                backlog.push({
                    soId: so.id, soNumber: so.soNumber, customer: so.customer, itemId: line.itemId, qty: open,
                    value: open * Number(line.unitPrice), cost: open * costOf(line.itemId), orderDay: dayKey(so.createdAt)
                });
            }
        }
    }

    // ── Purchase orders: receipt dates and lead times ──
    const poFacts = pos.map(po => {
        const receipts = (receiptLogs.get(po.id) ?? []).sort((a, b) => a.getTime() - b.getTime());
        const orderDay = dayKey(po.orderDate ?? po.createdAt);
        const completed = po.status === 'Completed';
        const firstReceipt = receipts[0] ?? (completed ? po.deliveredAt ?? po.updatedAt : null);
        const finalReceipt = completed ? po.deliveredAt ?? receipts[receipts.length - 1] ?? po.updatedAt : null;
        const firstDay = firstReceipt ? dayKey(firstReceipt) : null;
        const finalDay = finalReceipt ? dayKey(finalReceipt) : null;
        const dueDay = po.dueDate ? dayKey(po.dueDate) : null;
        const ordered = po.lines.reduce((a, l) => a + Number(l.quantity), 0);
        const received = po.lines.reduce((a, l) => a + Number(l.received), 0);
        const lastReceiptDay = receipts.length ? dayKey(receipts[receipts.length - 1]) : finalDay;
        return {
            id: po.id, poNumber: po.poNumber, supplier: canonicalSupplier(po.supplier), supplierAsTyped: (po.supplier ?? '').replace(/\s+/g, ' ').trim(), status: po.status,
            orderDay, dueDay, firstDay, finalDay, lastReceiptDay,
            leadDays: finalDay ? Math.max(0, daysBetween(orderDay, finalDay)) : null,
            firstLeadDays: firstDay ? Math.max(0, daysBetween(orderDay, firstDay)) : null,
            onTime: finalDay && dueDay ? finalDay <= dueDay : null,
            open: !['Completed', 'Cancelled', 'Draft'].includes(po.status),
            lateOpen: !['Completed', 'Cancelled', 'Draft'].includes(po.status) && !!dueDay && dueDay < todayKey(),
            orderedValue: po.lines.reduce((a, l) => a + Number(l.quantity) * l.unitCost, 0),
            receivedValue: po.lines.reduce((a, l) => a + Number(l.received) * l.unitCost, 0),
            openValue: po.status === 'Cancelled' ? 0 : po.lines.reduce((a, l) => a + Math.max(0, Number(l.quantity) - Number(l.received)) * l.unitCost, 0),
            completion: ordered > 0 ? (received / ordered) * 100 : 0,
            itemIds: po.lines.map(l => l.itemId).filter((x): x is number => x != null),
            lines: po.lines,
            cancelled: po.status === 'Cancelled'
        };
    });
    const poById = new Map(poFacts.map(p => [p.id, p]));

    // ── Stock movements (consumption = goods leaving stock: production use, supply, outbound shipments) ──
    const bomByParent = new Map<number, { childId: number; qty: number }[]>();
    const activeChildren = new Set<number>();
    for (const b of boms) {
        if (b.parent.deletedAt) continue;
        activeChildren.add(b.childId);
        const list = bomByParent.get(b.parentId) ?? [];
        list.push({ childId: b.childId, qty: Number(b.quantity) });
        bomByParent.set(b.parentId, list);
    }
    const usage: { itemId: number; day: string; qty: number }[] = [];
    const inbound: { itemId: number; day: string }[] = [];
    for (const run of runs) {
        const day = dayKey(run.createdAt);
        const recipe = run.components.length
            ? run.components.map(c => ({ childId: c.itemId, qty: Number(c.qtyPerUnit) }))
            : bomByParent.get(run.itemId) ?? [];
        for (const c of recipe) usage.push({ itemId: c.childId, day, qty: c.qty * Number(run.quantity) });
        inbound.push({ itemId: run.itemId, day });
    }
    for (const s of sales) if (s.qty > 0) usage.push({ itemId: s.itemId, day: s.day, qty: s.qty });
    for (const sh of shipments) {
        const day = dayKey(sh.receiveDate ?? sh.shipDate ?? sh.updatedAt);
        for (const p of sh.packages) for (const pi of p.items) usage.push({ itemId: pi.itemId, day, qty: Number(pi.quantity) });
    }
    for (const po of poFacts) {
        if (!po.lastReceiptDay) continue;
        for (const l of po.lines) if (l.itemId && Number(l.received) > 0) inbound.push({ itemId: l.itemId, day: po.lastReceiptDay });
    }

    const openDemand = new Set(backlog.map(b => b.itemId));
    const whName = new Map(warehouses.map(w => [w.id, w.name]));

    return { costMap, costOf, items, itemById, orders, sales, backlog, poFacts, poById, inspections, usage, inbound, activeChildren, openDemand, warehouses, whName, stocks, bomByParent };
}

// ─── Financial ────────────────────────────────────────────────────────────────

function sumSales(ev: SaleEvent[]) {
    const revenue = ev.reduce((a, e) => a + e.revenue, 0);
    const cogs = ev.reduce((a, e) => a + e.cost, 0);
    const orders = new Set(ev.map(e => e.soId)).size;
    return {
        revenue: round2(revenue), cogs: round2(cogs), grossProfit: round2(revenue - cogs), margin: pct(revenue - cogs, revenue),
        orders, customers: new Set(ev.map(e => e.customer)).size, units: ev.reduce((a, e) => a + e.qty, 0),
        avgOrder: orders > 0 ? round2(revenue / orders) : 0,
        estimatedRevenue: round2(ev.filter(e => e.estimated).reduce((a, e) => a + e.revenue, 0))
    };
}

function monthSeries(ctx: ReportContext, r: DateRange, ev: SaleEvent[]) {
    const days = ev.map(e => e.day).sort();
    const from = r.from ?? days[0] ?? todayKey();
    const to = r.to ?? todayKey();
    const months = monthsBetween(from.slice(0, 7), to.slice(0, 7));
    const buckets = new Map(months.map(m => [m, { revenue: 0, cogs: 0, purchases: 0 }]));
    for (const e of ev) {
        const b = buckets.get(e.day.slice(0, 7));
        if (b) { b.revenue += e.revenue; b.cogs += e.cost; }
    }
    for (const po of ctx.poFacts) {
        if (!po.lastReceiptDay || !inRange(po.lastReceiptDay, r)) continue;
        const b = buckets.get(po.lastReceiptDay.slice(0, 7));
        if (b) b.purchases += po.receivedValue;
    }
    return months.map(m => {
        const b = buckets.get(m)!;
        return { month: m, label: monthLabel(m), revenue: round2(b.revenue), cogs: round2(b.cogs), profit: round2(b.revenue - b.cogs), margin: pct(b.revenue - b.cogs, b.revenue), purchases: round2(b.purchases) };
    });
}

function groupBy<T>(arr: T[], key: (t: T) => string | number) {
    const m = new Map<string | number, T[]>();
    for (const x of arr) { const k = key(x); const l = m.get(k) ?? []; l.push(x); m.set(k, l); }
    return m;
}

export function inventoryValue(ctx: ReportContext) {
    const byType = new Map<string, number>();
    const byWarehouse = new Map<string, number>();
    let total = 0;
    for (const s of ctx.stocks) {
        const it = ctx.itemById.get(s.itemId);
        if (!it || it.deletedAt) continue;
        const v = Number(s.quantity) * ctx.costOf(s.itemId);
        if (v <= 0) continue;
        total += v;
        const type = it.type === 'Raw Material' ? 'Raw' : it.type || 'Other';
        byType.set(type, (byType.get(type) ?? 0) + v);
        const wh = ctx.whName.get(s.warehouseId) ?? 'Unknown';
        byWarehouse.set(wh, (byWarehouse.get(wh) ?? 0) + v);
    }
    const toList = (m: Map<string, number>) => [...m.entries()].map(([name, value]) => ({ name, value: round2(value) })).sort((a, b) => b.value - a.value);
    return { total: round2(total), byType: toList(byType), byWarehouse: toList(byWarehouse) };
}

export function financialOverview(ctx: ReportContext, rIn?: DateRange) {
    const r = normalizeRange(rIn);
    const prev = previousRange(r);
    const cur = ctx.sales.filter(e => inRange(e.day, r));
    const prevEv = prev ? ctx.sales.filter(e => inRange(e.day, prev)) : [];

    const top = (key: 'customer' | 'itemId') => [...groupBy(cur, e => e[key]).entries()]
        .map(([k, ev]) => {
            const s = sumSales(ev);
            return { key: String(k), name: key === 'customer' ? String(k) : `${ev[0].sku} — ${ev[0].name}`, revenue: s.revenue, profit: s.grossProfit, margin: s.margin };
        })
        .sort((a, b) => b.revenue - a.revenue).slice(0, 5);

    const purchasesInRange = ctx.poFacts.filter(p => p.lastReceiptDay && inRange(p.lastReceiptDay, r)).reduce((a, p) => a + p.receivedValue, 0);
    const purchasesPrev = prev ? ctx.poFacts.filter(p => p.lastReceiptDay && inRange(p.lastReceiptDay, prev)).reduce((a, p) => a + p.receivedValue, 0) : 0;

    return {
        range: r, previous: prev,
        current: { ...sumSales(cur), purchases: round2(purchasesInRange) },
        prior: prev ? { ...sumSales(prevEv), purchases: round2(purchasesPrev) } : null,
        monthly: monthSeries(ctx, r, cur),
        topCustomers: top('customer'),
        topProducts: top('itemId'),
        backlog: { value: round2(ctx.backlog.reduce((a, b) => a + b.value, 0)), profit: round2(ctx.backlog.reduce((a, b) => a + b.value - b.cost, 0)), orders: new Set(ctx.backlog.map(b => b.soId)).size },
        openPurchases: { value: round2(ctx.poFacts.filter(p => p.open).reduce((a, p) => a + p.openValue, 0)), orders: ctx.poFacts.filter(p => p.open).length },
        inventory: inventoryValue(ctx)
    };
}

export function customerReport(ctx: ReportContext, rIn?: DateRange) {
    const r = normalizeRange(rIn);
    const cur = ctx.sales.filter(e => inRange(e.day, r));
    const total = cur.reduce((a, e) => a + e.revenue, 0);
    const lastSupply = new Map<string, string>();
    for (const e of ctx.sales) if (!lastSupply.has(e.customer) || e.day > lastSupply.get(e.customer)!) lastSupply.set(e.customer, e.day);
    const lastOrder = new Map<string, string>();
    for (const so of ctx.orders) {
        const d = dayKey(so.createdAt);
        if (!lastOrder.has(so.customer) || d > lastOrder.get(so.customer)!) lastOrder.set(so.customer, d);
    }
    const backlogBy = groupBy(ctx.backlog, b => b.customer);
    const months = monthSeries(ctx, r, cur).map(m => m.month);

    const names = new Set<string>([...cur.map(e => e.customer), ...backlogBy.keys()].map(String));
    const rows = [...names].map(name => {
        const ev = cur.filter(e => e.customer === name);
        const s = sumSales(ev);
        const bl = backlogBy.get(name) ?? [];
        const byMonth = new Map<string, number>();
        for (const e of ev) byMonth.set(e.day.slice(0, 7), (byMonth.get(e.day.slice(0, 7)) ?? 0) + e.revenue);
        const products = [...groupBy(ev, e => e.itemId).values()].map(pe => {
            const ps = sumSales(pe);
            return { sku: pe[0].sku, name: pe[0].name, units: ps.units, revenue: ps.revenue, profit: ps.grossProfit, margin: ps.margin };
        }).sort((a, b) => b.revenue - a.revenue);
        return {
            customer: name,
            revenue: s.revenue, cogs: s.cogs, profit: s.grossProfit, margin: s.margin, share: pct(s.revenue, total),
            orders: s.orders, units: s.units, avgOrder: s.avgOrder, estimatedRevenue: s.estimatedRevenue,
            backlogValue: round2(bl.reduce((a, b) => a + b.value, 0)), backlogOrders: new Set(bl.map(b => b.soId)).size,
            lastSupply: lastSupply.get(name) ?? null, lastOrder: lastOrder.get(name) ?? null,
            monthly: months.map(m => ({ month: m, label: monthLabel(m), revenue: round2(byMonth.get(m) ?? 0) })),
            products
        };
    }).sort((a, b) => b.revenue - a.revenue || b.backlogValue - a.backlogValue);
    return { range: r, totalRevenue: round2(total), rows };
}

export function productReport(ctx: ReportContext, rIn?: DateRange) {
    const r = normalizeRange(rIn);
    const cur = ctx.sales.filter(e => inRange(e.day, r));
    const total = cur.reduce((a, e) => a + e.revenue, 0);
    const rows = [...groupBy(cur, e => e.itemId).values()].map(ev => {
        const s = sumSales(ev);
        const it = ctx.itemById.get(ev[0].itemId);
        return {
            itemId: ev[0].itemId, sku: ev[0].sku, name: ev[0].name, type: ev[0].type,
            units: s.units, revenue: s.revenue, cogs: s.cogs, profit: s.grossProfit, margin: s.margin, share: pct(s.revenue, total),
            avgPrice: s.units > 0 ? round2(s.revenue / s.units) : 0,
            avgCost: s.units > 0 ? round2(s.cogs / s.units) : 0,
            currentCost: round2(ctx.costOf(ev[0].itemId)),
            listPrice: it ? Number(it.price) : 0,
            customers: new Set(ev.map(e => e.customer)).size
        };
    }).sort((a, b) => b.revenue - a.revenue);
    return { range: r, totalRevenue: round2(total), rows };
}

// ─── Purchasing / quality ─────────────────────────────────────────────────────

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function supplierPerformance(ctx: ReportContext, rIn?: DateRange) {
    const r = normalizeRange(rIn);
    const pos = ctx.poFacts.filter(p => !p.cancelled && p.status !== 'Draft' && inRange(p.orderDay, r));
    const inspBySupplier = new Map<string, { pass: number; fail: number }>();
    const inspByPo = new Map<number, { pass: number; fail: number }>();
    for (const ins of ctx.inspections) {
        if (ins.poId == null) continue;
        const po = ctx.poById.get(ins.poId);
        if (!po || !inRange(po.orderDay, r)) continue;
        const isFail = ins.status === 'Fail';
        for (const [m, k] of [[inspBySupplier, po.supplier], [inspByPo, po.id]] as const) {
            const map = m as Map<string | number, { pass: number; fail: number }>;
            const cur = map.get(k) ?? { pass: 0, fail: 0 };
            if (isFail) cur.fail++; else cur.pass++;
            map.set(k, cur);
        }
    }

    const rows = [...groupBy(pos, p => p.supplier).entries()].map(([supplier, list]) => {
        const leads = list.map(p => p.leadDays).filter((x): x is number => x != null);
        const firstLeads = list.map(p => p.firstLeadDays).filter((x): x is number => x != null);
        const withDue = list.filter(p => p.onTime !== null);
        const qc = inspBySupplier.get(String(supplier)) ?? { pass: 0, fail: 0 };
        const inspected = qc.pass + qc.fail;
        return {
            supplier: String(supplier),
            alsoAs: [...new Set(list.map(p => p.supplierAsTyped).filter(n => n && n !== supplier))].join(', '),
            poCount: list.length,
            completed: list.filter(p => p.status === 'Completed').length,
            open: list.filter(p => p.open).length,
            lateOpen: list.filter(p => p.lateOpen).length,
            avgLeadDays: avg(leads), minLeadDays: leads.length ? Math.min(...leads) : null, maxLeadDays: leads.length ? Math.max(...leads) : null,
            avgFirstLeadDays: avg(firstLeads),
            withDueDate: withDue.length, onTime: withDue.filter(p => p.onTime).length,
            onTimePct: withDue.length ? pct(withDue.filter(p => p.onTime).length, withDue.length) : null,
            inspections: inspected, passed: qc.pass, failed: qc.fail, passRate: inspected ? pct(qc.pass, inspected) : null,
            spend: round2(list.reduce((a, p) => a + p.receivedValue, 0)),
            openValue: round2(list.reduce((a, p) => a + (p.open ? p.openValue : 0), 0)),
            lastOrder: list.map(p => p.orderDay).sort().pop() ?? null
        };
    }).sort((a, b) => b.spend - a.spend || b.poCount - a.poCount);

    const orders = pos.map(p => ({
        id: p.id, poNumber: p.poNumber, supplier: p.supplier, status: p.status,
        orderDay: p.orderDay, dueDay: p.dueDay, firstReceipt: p.firstDay, finalReceipt: p.finalDay,
        leadDays: p.leadDays, onTime: p.onTime, lateOpen: p.lateOpen,
        qcPass: inspByPo.get(p.id)?.pass ?? 0, qcFail: inspByPo.get(p.id)?.fail ?? 0,
        value: round2(p.orderedValue), completion: p.completion
    })).sort((a, b) => (b.orderDay > a.orderDay ? 1 : -1));

    const allLeads = pos.map(p => p.leadDays).filter((x): x is number => x != null);
    const allDue = pos.filter(p => p.onTime !== null);
    return {
        range: r,
        summary: {
            suppliers: rows.length, pos: pos.length,
            avgLeadDays: avg(allLeads),
            onTimePct: allDue.length ? pct(allDue.filter(p => p.onTime).length, allDue.length) : null,
            withDueDate: allDue.length,
            lateOpen: pos.filter(p => p.lateOpen).length,
            spend: round2(pos.reduce((a, p) => a + p.receivedValue, 0))
        },
        rows, orders
    };
}

export function qualityReport(ctx: ReportContext, rIn?: DateRange) {
    const r = normalizeRange(rIn);
    const list = ctx.inspections.filter(i => inRange(dayKey(i.createdAt), r)).map(i => {
        const it = ctx.itemById.get(i.itemId);
        const po = i.poId != null ? ctx.poById.get(i.poId) : undefined;
        return {
            id: i.id, day: dayKey(i.createdAt), status: i.status === 'Fail' ? 'Fail' : 'Pass', notes: i.notes ?? '',
            itemId: i.itemId, sku: it?.sku ?? '?', name: it?.name ?? '?',
            poNumber: po?.poNumber ?? null, supplier: po?.supplier ?? 'No PO', fileName: i.fileName
        };
    }).sort((a, b) => (b.day > a.day ? 1 : -1));

    const summarize = (xs: typeof list) => {
        const fail = xs.filter(x => x.status === 'Fail').length;
        return { inspections: xs.length, passed: xs.length - fail, failed: fail, passRate: xs.length ? pct(xs.length - fail, xs.length) : null };
    };
    const bySupplier = [...groupBy(list, x => x.supplier).entries()].map(([supplier, xs]) => ({ supplier: String(supplier), ...summarize(xs) }))
        .sort((a, b) => b.failed - a.failed || b.inspections - a.inspections);
    const byItem = [...groupBy(list, x => x.itemId).values()].map(xs => ({
        sku: xs[0].sku, name: xs[0].name, suppliers: [...new Set(xs.map(x => x.supplier))].join(', '), ...summarize(xs)
    })).sort((a, b) => b.failed - a.failed || b.inspections - a.inspections);
    const days = list.map(x => x.day).sort();
    const months = days.length ? monthsBetween((r.from ?? days[0]).slice(0, 7), (r.to ?? todayKey()).slice(0, 7)) : [];
    const monthly = months.map(m => {
        const xs = list.filter(x => x.day.startsWith(m));
        return { month: m, label: monthLabel(m), ...summarize(xs) };
    });
    return { range: r, summary: summarize(list), bySupplier, byItem, monthly, failures: list.filter(x => x.status === 'Fail'), records: list };
}

// ─── Inventory analysis ───────────────────────────────────────────────────────

export function abcAnalysis(ctx: ReportContext, rIn?: DateRange) {
    const r = normalizeRange(rIn);
    const usedQty = new Map<number, number>();
    for (const u of ctx.usage) if (inRange(u.day, r)) usedQty.set(u.itemId, (usedQty.get(u.itemId) ?? 0) + u.qty);

    const rows = ctx.items.filter(i => !i.deletedAt).map(i => {
        const q = usedQty.get(i.id) ?? 0;
        const cost = ctx.costOf(i.id);
        return {
            itemId: i.id, sku: i.sku, name: i.name, type: i.type,
            usageQty: q, usageValue: round2(q * cost), unitCost: round2(cost),
            stockQty: Number(i.currentStock), stockValue: round2(Number(i.currentStock) * cost),
            share: 0, cumShare: 0, cls: 'N' as 'A' | 'B' | 'C' | 'N'
        };
    }).filter(x => x.usageValue > 0 || x.stockValue > 0).sort((a, b) => b.usageValue - a.usageValue);

    const total = rows.reduce((a, x) => a + x.usageValue, 0);
    let cum = 0;
    for (const x of rows) {
        if (x.usageValue <= 0) { x.cls = 'N'; continue; }
        const first = cum === 0;
        cum += x.usageValue;
        x.share = pct(x.usageValue, total);
        x.cumShare = pct(cum, total);
        // Classic cut-offs on the cumulative share: A up to 80%, B up to 95%, C the rest (the top item is always A)
        x.cls = first || x.cumShare <= 80.0001 ? 'A' : x.cumShare <= 95.0001 ? 'B' : 'C';
    }
    const classes = (['A', 'B', 'C', 'N'] as const).map(cls => {
        const xs = rows.filter(x => x.cls === cls);
        return { cls, items: xs.length, usageValue: round2(xs.reduce((a, x) => a + x.usageValue, 0)), stockValue: round2(xs.reduce((a, x) => a + x.stockValue, 0)) };
    });
    return { range: r, totalUsageValue: round2(total), classes, rows };
}

export const AGING_BUCKETS = ['0-90', '91-180', '181-365', '365+', 'Never used'] as const;

export function stockAging(ctx: ReportContext) {
    const today = todayKey();
    const lastOut = new Map<number, string>();
    for (const u of ctx.usage) if (!lastOut.has(u.itemId) || u.day > lastOut.get(u.itemId)!) lastOut.set(u.itemId, u.day);
    const lastIn = new Map<number, string>();
    for (const u of ctx.inbound) if (!lastIn.has(u.itemId) || u.day > lastIn.get(u.itemId)!) lastIn.set(u.itemId, u.day);

    const rows = ctx.items.filter(i => !i.deletedAt && Number(i.currentStock) > 0).map(i => {
        const out = lastOut.get(i.id) ?? null;
        const days = out ? daysBetween(out, today) : null;
        const bucket: typeof AGING_BUCKETS[number] = days == null ? 'Never used' : days <= 90 ? '0-90' : days <= 180 ? '91-180' : days <= 365 ? '181-365' : '365+';
        const cost = ctx.costOf(i.id);
        const inBom = ctx.activeChildren.has(i.id);
        const openOrders = ctx.openDemand.has(i.id);
        return {
            itemId: i.id, sku: i.sku, name: i.name, type: i.type,
            stockQty: Number(i.currentStock), unitCost: round2(cost), stockValue: round2(Number(i.currentStock) * cost),
            lastUsed: out, daysSinceUse: days, lastReceived: lastIn.get(i.id) ?? null,
            ageDays: daysBetween(dayKey(i.createdAt), today), bucket,
            inActiveBom: inBom, onOpenOrder: openOrders,
            noDemand: !inBom && !openOrders
        };
    }).sort((a, b) => (b.daysSinceUse ?? 1e9) - (a.daysSinceUse ?? 1e9) || b.stockValue - a.stockValue);

    const buckets = AGING_BUCKETS.map(bucket => {
        const xs = rows.filter(x => x.bucket === bucket);
        return { bucket, items: xs.length, stockValue: round2(xs.reduce((a, x) => a + x.stockValue, 0)) };
    });
    const noDemand = rows.filter(x => x.noDemand);
    return {
        buckets,
        totalValue: round2(rows.reduce((a, x) => a + x.stockValue, 0)),
        noDemand: { items: noDemand.length, stockValue: round2(noDemand.reduce((a, x) => a + x.stockValue, 0)) },
        rows
    };
}

export const DEFAULT_LEAD_DAYS = 30;

export function stockoutRunway(ctx: ReportContext, windowDays = 90) {
    const today = todayKey();
    const from = addDays(today, -(windowDays - 1));
    const used = new Map<number, number>();
    for (const u of ctx.usage) if (u.day >= from && u.day <= today) used.set(u.itemId, (used.get(u.itemId) ?? 0) + u.qty);

    // Lead time: the item's own average across completed POs, else its last supplier's average, else the PO's leadTimeDays, else default
    const supplierLeads = new Map<string, number[]>();
    const itemLeads = new Map<number, number[]>();
    const lastSupplier = new Map<number, { day: string; supplier: string }>();
    const incoming = new Map<number, number>();
    for (const p of ctx.poFacts) {
        if (p.cancelled) continue;
        if (p.leadDays != null) {
            const l = supplierLeads.get(p.supplier) ?? []; l.push(p.leadDays); supplierLeads.set(p.supplier, l);
        }
        for (const line of p.lines) {
            if (!line.itemId) continue;
            if (p.leadDays != null) { const l = itemLeads.get(line.itemId) ?? []; l.push(p.leadDays); itemLeads.set(line.itemId, l); }
            const ls = lastSupplier.get(line.itemId);
            if (!ls || p.orderDay > ls.day) lastSupplier.set(line.itemId, { day: p.orderDay, supplier: p.supplier });
            if (p.open) incoming.set(line.itemId, (incoming.get(line.itemId) ?? 0) + Math.max(0, Number(line.quantity) - Number(line.received)));
        }
    }

    const rows = ctx.items.filter(i => !i.deletedAt).map(i => {
        const usedQty = used.get(i.id) ?? 0;
        const daily = usedQty / windowDays;
        const stock = Number(i.currentStock);
        const available = stock - Number(i.allocatedStock);
        const inc = incoming.get(i.id) ?? 0;
        const minStock = Number(i.minStock);
        const sup = lastSupplier.get(i.id)?.supplier ?? null;
        const ownLead = avg(itemLeads.get(i.id) ?? []);
        const supLead = sup ? avg(supplierLeads.get(sup) ?? []) : null;
        const make = ctx.bomByParent.has(i.id) && !ownLead; // assembled in-house (has a BOM and is not bought)
        const leadDays = Math.round(ownLead ?? (make ? null : supLead) ?? DEFAULT_LEAD_DAYS);
        const leadSource = ownLead != null ? 'Item history' : !make && supLead != null ? 'Supplier average' : 'Default';
        const cover = daily > 0 ? Math.max(0, available) / daily : null;
        const coverWithIncoming = daily > 0 ? Math.max(0, available + inc) / daily : null;
        let status: 'Stockout' | 'Order now' | 'Order soon' | 'Below min' | 'OK';
        if (available <= 0 && (daily > 0 || minStock > 0)) status = inc > 0 && coverWithIncoming !== null && coverWithIncoming >= leadDays ? 'Order soon' : 'Stockout';
        else if (coverWithIncoming !== null && coverWithIncoming < leadDays) status = 'Order now';
        else if (coverWithIncoming !== null && coverWithIncoming < leadDays + 30) status = 'Order soon';
        else if (stock < minStock) status = 'Below min';
        else status = 'OK';
        const target = daily * (leadDays + 60) + minStock;
        const suggested = status === 'OK' ? 0 : Math.max(0, Math.ceil(target - available - inc));
        return {
            itemId: i.id, sku: i.sku, name: i.name, type: i.type, supplier: make ? null : sup, source: make ? 'Make' as const : 'Buy' as const,
            stock, allocated: Number(i.allocatedStock), available, incoming: inc, minStock,
            usedQty, dailyUsage: daily, coverDays: cover, coverWithIncomingDays: coverWithIncoming,
            stockoutDay: cover !== null ? addDays(today, Math.floor(cover)) : null,
            leadDays, leadSource, status, suggestedQty: suggested,
            suggestedValue: round2(suggested * ctx.costOf(i.id))
        };
    }).filter(x => x.dailyUsage > 0 || x.minStock > 0);

    const order: Record<string, number> = { 'Stockout': 0, 'Order now': 1, 'Order soon': 2, 'Below min': 3, 'OK': 4 };
    rows.sort((a, b) => order[a.status] - order[b.status] || (a.coverWithIncomingDays ?? 1e9) - (b.coverWithIncomingDays ?? 1e9));
    const counts = Object.keys(order).map(s => ({ status: s, items: rows.filter(r => r.status === s).length }));
    return { windowDays, counts, rows };
}

// ─── Inventory valuation / warehouses / production / PO tracking ─────────────

export function inventoryValuation(ctx: ReportContext) {
    const perItem = new Map<number, Record<string, number>>();
    for (const s of ctx.stocks) {
        const m = perItem.get(s.itemId) ?? {};
        const wh = ctx.whName.get(s.warehouseId) ?? 'Unknown';
        m[wh] = (m[wh] ?? 0) + Number(s.quantity);
        perItem.set(s.itemId, m);
    }
    const total = ctx.items.filter(i => !i.deletedAt).reduce((a, i) => a + Number(i.currentStock) * ctx.costOf(i.id), 0);
    const rows = ctx.items.filter(i => !i.deletedAt && Number(i.currentStock) > 0).map(i => {
        const cost = ctx.costOf(i.id);
        const value = Number(i.currentStock) * cost;
        return {
            itemId: i.id, sku: i.sku, name: i.name, type: i.type,
            quantity: Number(i.currentStock), unitCost: round2(cost), costSource: ctx.bomByParent.has(i.id) ? 'BOM' : 'Item',
            totalValue: round2(value), share: pct(value, total), byWarehouse: perItem.get(i.id) ?? {}
        };
    }).sort((a, b) => b.totalValue - a.totalValue);
    const iv = inventoryValue(ctx);
    return { total: round2(total), warehouses: ctx.warehouses.map(w => w.name), rows, byType: iv.byType, byWarehouse: iv.byWarehouse };
}

export function warehouseComparison(ctx: ReportContext) {
    return ctx.warehouses.map(w => {
        const stocks = ctx.stocks.filter(s => s.warehouseId === w.id && Number(s.quantity) > 0 && !ctx.itemById.get(s.itemId)?.deletedAt);
        const value = stocks.reduce((a, s) => a + Number(s.quantity) * ctx.costOf(s.itemId), 0);
        return { id: w.id, name: w.name, items: stocks.length, units: stocks.reduce((a, s) => a + Number(s.quantity), 0), value: round2(value) };
    }).sort((a, b) => b.value - a.value);
}
