'use server'

import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';

const ADMIN_ONLY = { success: false as const, error: 'Unauthorized — Admin only' };

/** Reports expose costs and margins, so they are restricted to admins (the nav hides them from everyone else). */
async function isAdmin(): Promise<boolean> {
    const session = await getSession();
    return session?.user?.role === 'Admin';
}

export async function getInventoryValuation() {
    try {
        if (!(await isAdmin())) return ADMIN_ONLY;
        const items = await prisma.item.findMany({
            where: { currentStock: { gt: 0 }, deletedAt: null },
            select: { id: true, sku: true, name: true, type: true, currentStock: true, cost: true },
            orderBy: { currentStock: 'desc' }, // Or value
            take: 500
        });

        const report = items.map(item => ({
            id: item.id,
            sku: item.sku,
            name: item.name,
            type: item.type,
            quantity: Number(item.currentStock),
            unitCost: Number(item.cost),
            totalValue: Number(item.currentStock) * Number(item.cost)
        })).sort((a, b) => b.totalValue - a.totalValue);

        return { success: true, data: report };
    } catch (error) {
        return { success: false, error: 'Failed to generate inventory report' };
    }
}

export async function getSalesPerformance() {
    try {
        if (!(await isAdmin())) return ADMIN_ONLY;
        const orders = await prisma.salesOrder.findMany({
            where: { status: { notIn: ['Draft', 'Cancelled'] } },
            include: {
                lines: {
                    include: { item: { select: { cost: true } } }
                }
            },
            orderBy: { createdAt: 'desc' },
            take: 500
        });

        // Compute totals
        const report = orders.map(order => {
            let revenue = 0;
            let cost = 0;

            order.lines.forEach(line => {
                revenue += Number(line.quantity) * Number(line.unitPrice);
                // Use current item cost as proxy for historical cost
                if (line.item) {
                    cost += Number(line.quantity) * Number(line.item.cost);
                }
            });

            return {
                id: order.id,
                soNumber: order.soNumber,
                customer: order.customer,
                status: order.status,
                date: order.createdAt,
                itemCount: order.lines.length,
                totalValue: revenue,
                totalCost: cost,
                margin: revenue - cost
            };
        });

        return { success: true, data: report };
    } catch (error) {
        return { success: false, error: 'Failed to generate sales report' };
    }
}

export async function getProductionReport() {
    try {
        if (!(await isAdmin())) return ADMIN_ONLY;
        const runs = await prisma.productionRun.findMany({
            include: { item: true },
            orderBy: { createdAt: 'desc' },
            take: 100
        });

        const report = runs.map(run => ({
            ...run,
            quantity: Number(run.quantity),
            valueProduced: Number(run.quantity) * Number(run.item?.cost || 0)
        }));

        return { success: true, data: report };
    } catch (error) {
        return { success: false, error: 'Failed to generate production report' };
    }
}

export async function getPurchaseOrderReport() {
    try {
        if (!(await isAdmin())) return ADMIN_ONLY;
        const pos = await prisma.purchaseOrder.findMany({
            include: {
                lines: { include: { item: { select: { cost: true } } } }
            },
            orderBy: { createdAt: 'desc' },
            take: 500
        });

        const report = pos.map(po => {
            let totalOrdered = 0;
            let totalReceived = 0;
            let totalValue = 0;

            po.lines.forEach(line => {
                totalOrdered += Number(line.quantity);
                totalReceived += Number(line.received);
                totalValue += Number(line.quantity) * Number(line.item?.cost || 0);
            });

            const completionPercent = totalOrdered > 0 ? (totalReceived / totalOrdered) * 100 : 0;

            return {
                id: po.id,
                poNumber: po.poNumber,
                supplier: po.supplier,
                status: po.status,
                createdAt: po.createdAt,
                itemCount: po.lines.length,
                totalOrdered,
                totalReceived,
                totalValue,
                completionPercent
            };
        });

        return { success: true, data: report };
    } catch (error) {
        console.error('PO Report error:', error);
        return { success: false, error: 'Failed to generate PO report' };
    }
}

export async function getLowStockReport() {
    try {
        if (!(await isAdmin())) return ADMIN_ONLY;
        const items = await prisma.item.findMany({
            where: {
                currentStock: {
                    lt: prisma.item.fields.minStock
                },
                deletedAt: null
            },
            select: { id: true, sku: true, name: true, type: true, currentStock: true, minStock: true, cost: true },
            orderBy: { currentStock: 'asc' },
            take: 500
        });

        const report = items.map(item => {
            const deficit = Number(item.minStock) - Number(item.currentStock);
            const deficitValue = deficit * Number(item.cost);

            return {
                id: item.id,
                sku: item.sku,
                name: item.name,
                type: item.type,
                currentStock: Number(item.currentStock),
                minStock: Number(item.minStock),
                deficit,
                unitCost: Number(item.cost),
                deficitValue,
                urgency: Number(item.currentStock) === 0 ? 'Critical' : Number(item.currentStock) < Number(item.minStock) * 0.5 ? 'High' : 'Medium'
            };
        });

        return { success: true, data: report };
    } catch (error) {
        return { success: false, error: 'Failed to generate low stock report' };
    }
}

export async function getWarehouseComparison() {
    try {
        if (!(await isAdmin())) return ADMIN_ONLY;
        const warehouses = await prisma.warehouse.findMany({
            include: {
                stocks: {
                    where: { item: { deletedAt: null } },
                    include: { item: true }
                }
            }
        });

        const report = warehouses.map(wh => {
            let totalItems = 0;
            let totalUnits = 0;
            let totalValue = 0;

            wh.stocks.forEach(stock => {
                totalItems++;
                totalUnits += Number(stock.quantity);
                totalValue += Number(stock.quantity) * Number(stock.item?.cost || 0);
            });

            return {
                id: wh.id,
                name: wh.name,
                location: wh.location || 'N/A',
                totalItems,
                totalUnits,
                totalValue,
                avgValuePerItem: totalItems > 0 ? totalValue / totalItems : 0
            };
        });

        return { success: true, data: report };
    } catch (error) {
        console.error('Warehouse comparison error:', error);
        return { success: false, error: 'Failed to generate warehouse report' };
    }
}

export async function getReportSummary() {
    try {
        if (!(await isAdmin())) return ADMIN_ONLY;
        const [
            inventoryValueRes,
            lowStockRes,
            revenueRes,
            productionRes,
            totalItemsRes,
            pendingPOs,
            warehouseCount
        ] = await Promise.all([
            prisma.$queryRaw<[{ value: number }]>`SELECT COALESCE(SUM(CAST(cost AS DOUBLE PRECISION) * CAST("currentStock" AS DOUBLE PRECISION)), 0) as value FROM "Item" WHERE "deletedAt" IS NULL`,
            prisma.$queryRaw<[{ count: bigint }]>`SELECT COUNT(*) as count FROM "Item" WHERE "currentStock" < "minStock" AND "deletedAt" IS NULL`,
            prisma.$queryRaw<[{ value: number }]>`SELECT COALESCE(SUM(CAST(l.quantity AS DOUBLE PRECISION) * CAST(l."unitPrice" AS DOUBLE PRECISION)), 0) as value FROM "SalesLine" l JOIN "SalesOrder" o ON l."soId" = o.id WHERE o.status NOT IN ('Draft', 'Cancelled')`,
            prisma.$queryRaw<[{ value: number }]>`SELECT COALESCE(SUM(CAST(r.quantity AS DOUBLE PRECISION) * CAST(i.cost AS DOUBLE PRECISION)), 0) as value FROM "ProductionRun" r JOIN "Item" i ON r."itemId" = i.id`,
            prisma.$queryRaw<[{ count: bigint }]>`SELECT COUNT(*) as count FROM "Item" WHERE "deletedAt" IS NULL`,
            prisma.purchaseOrder.count({ where: { status: { not: 'Completed' } } }),
            prisma.warehouse.count()
        ]);

        const totalInventoryValue = Number(inventoryValueRes[0]?.value || 0);
        const lowStockCount = Number(lowStockRes[0]?.count || 0);
        const totalRevenue = Number(revenueRes[0]?.value || 0);
        const totalProductionValue = Number(productionRes[0]?.value || 0);
        const totalItems = Number(totalItemsRes[0]?.count || 0);

        return {
            success: true,
            data: {
                totalInventoryValue,
                totalItems,
                lowStockCount,
                pendingPOs,
                totalRevenue,
                totalProductionValue,
                warehouseCount
            }
        };
    } catch (error) {
        console.error('Summary error:', error);
        return { success: false, error: 'Failed to generate summary' };
    }
}

export async function getProfitLossReport(year?: number, month?: number) {
    try {
        if (!(await isAdmin())) return ADMIN_ONLY;
        // Build date filter
        let dateFilter: any = {};

        if (year && month) {
            // Specific month
            const startDate = new Date(year, month - 1, 1);
            const endDate = new Date(year, month, 0, 23, 59, 59);
            dateFilter = {
                createdAt: {
                    gte: startDate,
                    lte: endDate
                }
            };
        } else if (year) {
            // Entire year
            const startDate = new Date(year, 0, 1);
            const endDate = new Date(year, 11, 31, 23, 59, 59);
            dateFilter = {
                createdAt: {
                    gte: startDate,
                    lte: endDate
                }
            };
        }

        // Fetch sales orders with filter
        const salesOrders = await prisma.salesOrder.findMany({
            where: {
                ...dateFilter,
                status: { notIn: ['Draft', 'Cancelled'] }
            },
            include: {
                lines: {
                    include: { item: true }
                }
            },
            orderBy: { createdAt: 'desc' }
        });

        // Fetch production runs with filter
        const productionRuns = await prisma.productionRun.findMany({
            where: dateFilter,
            include: { item: true }
        });

        // Fetch purchase orders with filter
        const purchaseOrders = await prisma.purchaseOrder.findMany({
            where: dateFilter,
            include: {
                lines: {
                    include: { item: true }
                }
            }
        });

        // Calculate Revenue (from sales)
        let totalRevenue = 0;
        let totalCOGS = 0; // Cost of Goods Sold

        salesOrders.forEach(so => {
            so.lines.forEach(line => {
                totalRevenue += Number(line.quantity) * Number(line.unitPrice);
                // COGS is the cost of items sold
                if (line.item) {
                    totalCOGS += Number(line.quantity) * Number(line.item.cost);
                }
            });
        });

        // Calculate Production Costs
        let totalProductionCost = 0;
        productionRuns.forEach(run => {
            if (run.item) {
                totalProductionCost += Number(run.quantity) * Number(run.item.cost);
            }
        });

        // Calculate Purchase Costs (received items)
        let totalPurchaseCost = 0;
        purchaseOrders.forEach(po => {
            po.lines.forEach(line => {
                // Only count received items
                totalPurchaseCost += Number(line.received) * line.unitCost;
            });
        });

        // Calculate Operating Expenses (simplified - could be expanded)
        const operatingExpenses = 0; // Placeholder for future expense tracking

        // P&L Calculations
        const grossProfit = totalRevenue - totalCOGS;
        const grossMargin = totalRevenue > 0 ? (grossProfit / totalRevenue) * 100 : 0;
        const netProfit = grossProfit - operatingExpenses;
        const netMargin = totalRevenue > 0 ? (netProfit / totalRevenue) * 100 : 0;

        // Monthly breakdown if viewing a full year
        let monthlyBreakdown: any[] = [];

        if (year && !month) {
            // Generate monthly data for the year
            for (let m = 1; m <= 12; m++) {
                const monthStart = new Date(year, m - 1, 1);
                const monthEnd = new Date(year, m, 0, 23, 59, 59);

                const monthSales = await prisma.salesOrder.findMany({
                    where: {
                        createdAt: {
                            gte: monthStart,
                            lte: monthEnd
                        },
                        status: { notIn: ['Draft', 'Cancelled'] }
                    },
                    include: {
                        lines: {
                            include: { item: true }
                        }
                    }
                });

                let monthRevenue = 0;
                let monthCOGS = 0;

                monthSales.forEach(so => {
                    so.lines.forEach(line => {
                        monthRevenue += Number(line.quantity) * Number(line.unitPrice);
                        if (line.item) {
                            monthCOGS += Number(line.quantity) * Number(line.item.cost);
                        }
                    });
                });

                const monthProfit = monthRevenue - monthCOGS;

                monthlyBreakdown.push({
                    month: m,
                    monthName: new Date(year, m - 1).toLocaleString('default', { month: 'long' }),
                    revenue: monthRevenue,
                    cogs: monthCOGS,
                    profit: monthProfit,
                    margin: monthRevenue > 0 ? (monthProfit / monthRevenue) * 100 : 0
                });
            }
        }

        return {
            success: true,
            data: {
                period: month ? `${new Date(year!, month - 1).toLocaleString('default', { month: 'long' })} ${year}` : year ? `Year ${year}` : 'All Time',
                revenue: totalRevenue,
                cogs: totalCOGS,
                grossProfit,
                grossMargin,
                operatingExpenses,
                netProfit,
                netMargin,
                productionCost: totalProductionCost,
                purchaseCost: totalPurchaseCost,
                salesCount: salesOrders.length,
                productionCount: productionRuns.length,
                monthlyBreakdown
            }
        };
    } catch (error) {
        console.error('P&L Report error:', error);
        return { success: false, error: 'Failed to generate P&L report' };
    }
}
