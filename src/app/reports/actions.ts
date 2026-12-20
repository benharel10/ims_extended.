'use server'

import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { logError } from '@/lib/errorLogger';
import {
    DateRange, loadContext, financialOverview, customerReport, productReport, supplierPerformance, qualityReport,
    abcAnalysis, stockAging, stockoutRunway, inventoryValuation, warehouseComparison, normalizeRange, dayKey, inRange
} from '@/lib/reporting';
import { buildCostMap } from '@/lib/costing';

const ADMIN_ONLY = { success: false as const, error: 'Unauthorized — Admin only' };

/** Reports expose costs and margins, so they are restricted to admins (the nav hides them from everyone else). */
async function isAdmin(): Promise<boolean> {
    const session = await getSession();
    return session?.user?.role === 'Admin';
}

/** Runs one report builder behind the Admin check, with uniform error handling. */
async function run<T>(name: string, build: () => Promise<T> | T) {
    try {
        if (!(await isAdmin())) return ADMIN_ONLY;
        return { success: true as const, data: await build() };
    } catch (error) {
        await logError(`reports.${name}`, error);
        return { success: false as const, error: `Failed to generate the ${name} report` };
    }
}

// ─── Financial ────────────────────────────────────────────────────────────────

export async function getFinancialOverview(range?: DateRange) {
    return run('financial overview', async () => financialOverview(await loadContext(), range));
}

export async function getCustomerReport(range?: DateRange) {
    return run('customer', async () => customerReport(await loadContext(), range));
}

export async function getProductReport(range?: DateRange) {
    return run('product', async () => productReport(await loadContext(), range));
}

// ─── Purchasing / quality ─────────────────────────────────────────────────────

export async function getSupplierPerformance(range?: DateRange) {
    return run('supplier performance', async () => supplierPerformance(await loadContext(), range));
}

export async function getQualityReport(range?: DateRange) {
    return run('quality', async () => qualityReport(await loadContext(), range));
}

export async function getPurchaseOrderReport(range?: DateRange) {
    return run('purchase order', async () => {
        const ctx = await loadContext();
        const r = normalizeRange(range);
        return ctx.poFacts.filter(p => inRange(p.orderDay, r)).map(p => ({
            id: p.id, poNumber: p.poNumber, supplier: p.supplier, status: p.status,
            orderDay: p.orderDay, dueDay: p.dueDay, finalReceipt: p.finalDay,
            lines: p.lines.length,
            ordered: p.lines.reduce((a, l) => a + Number(l.quantity), 0),
            received: p.lines.reduce((a, l) => a + Number(l.received), 0),
            value: Math.round(p.orderedValue * 100) / 100,
            openValue: Math.round(p.openValue * 100) / 100,
            completion: p.completion, lateOpen: p.lateOpen
        })).sort((a, b) => (b.orderDay > a.orderDay ? 1 : -1));
    });
}

// ─── Inventory ────────────────────────────────────────────────────────────────

export async function getInventoryValuation() {
    return run('inventory valuation', async () => inventoryValuation(await loadContext()));
}

export async function getAbcAnalysis(range?: DateRange) {
    return run('ABC', async () => abcAnalysis(await loadContext(), range));
}

export async function getStockAging() {
    return run('dead stock', async () => stockAging(await loadContext()));
}

export async function getStockoutRunway(windowDays?: number) {
    const w = [30, 60, 90, 180, 365].includes(Number(windowDays)) ? Number(windowDays) : 90;
    return run('stockout runway', async () => stockoutRunway(await loadContext(), w));
}

export async function getWarehouseComparison() {
    return run('warehouse', async () => warehouseComparison(await loadContext()));
}

// ─── Operations ───────────────────────────────────────────────────────────────

export async function getProductionReport(range?: DateRange) {
    return run('production', async () => {
        const r = normalizeRange(range);
        const [costMap, runs] = await Promise.all([
            buildCostMap(prisma),
            prisma.productionRun.findMany({
                include: { item: { select: { sku: true, name: true } }, toWarehouse: { select: { name: true } }, fromWarehouse: { select: { name: true } } },
                orderBy: { createdAt: 'desc' },
                take: 2000
            })
        ]);
        return runs.filter(run => inRange(dayKey(run.createdAt), r)).map(run => ({
            id: run.id,
            day: dayKey(run.createdAt),
            sku: run.item?.sku ?? '?',
            name: run.item?.name ?? '?',
            quantity: Number(run.quantity),
            warehouse: run.toWarehouse?.name ?? run.fromWarehouse?.name ?? '',
            unitCost: Math.round((costMap.get(run.itemId) ?? 0) * 100) / 100,
            valueProduced: Math.round(Number(run.quantity) * (costMap.get(run.itemId) ?? 0) * 100) / 100,
            status: run.status
        }));
    });
}
