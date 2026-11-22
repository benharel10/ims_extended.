'use server'

import { prisma } from '@/lib/prisma';
import { revalidatePath } from 'next/cache';
import { getSession } from '@/lib/auth';
import { logError } from '@/lib/errorLogger';
import { createInvoiceInICount } from '@/lib/icount';
import { CreateSalesOrderSchema, AddSalesLineSchema, UpdateSalesStatusSchema, LinkSalesOrderSchema, parseSchema } from '@/lib/schemas';
import ExcelJS from 'exceljs';

// ─── Read ─────────────────────────────────────────────────────────────────────

export async function getSalesOrders() {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        const orders = await prisma.salesOrder.findMany({
            include: {
                lines: true,
                productionRun: { include: { item: { select: { id: true, name: true, sku: true, isSerialized: true, cost: true } } } },
                item: { select: { id: true, name: true, sku: true, isSerialized: true, cost: true } },
                shipments: true,
                purchaseOrders: true,
                productionRuns: true
            },
            orderBy: { createdAt: 'desc' },
            take: 500
        });
        return { success: true, data: orders };
    } catch (error) {
        await logError('sales.getSalesOrders', error);
        return { success: false, error: 'Failed to fetch sales orders. Please try again.' };
    }
}

export async function updateSalesOrderDate(id: number, newDate: Date) {
    try {
        const session = await getSession();
        if (session?.user?.role !== 'Admin') return { success: false, error: 'Unauthorized — Admin only' };

        await prisma.salesOrder.update({
            where: { id },
            data: { createdAt: newDate }
        });
        
        revalidatePath('/sales');
        return { success: true };
    } catch (error) {
        await logError('sales.updateSalesOrderDate', error);
        return { success: false, error: 'Failed to update order date. Please try again.' };
    }
}

export async function getSellableItems() {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        const items = await prisma.item.findMany({
            where: { deletedAt: null },
            select: {
                id: true,
                sku: true,
                name: true,
                type: true,
                currentStock: true,
                price: true,
                brand: true,
                isSerialized: true
            },
            orderBy: { name: 'asc' }
        });

        return {
            success: true,
            data: items.map(item => ({
                ...item,
                currentStock: Number(item.currentStock),
                price: Number(item.price)
            }))
        };
    } catch (error) {
        await logError('sales.getSellableItems', error);
        return { success: false, error: 'Failed to fetch items. Please try again.' };
    }
}

export async function getRecentProductionRuns() {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        const runs = await prisma.productionRun.findMany({
            take: 20,
            orderBy: { createdAt: 'desc' },
            include: { item: true }
        });
        return { success: true, data: runs };
    } catch (error) {
        await logError('sales.getRecentProductionRuns', error);
        return { success: false, error: 'Failed to get production runs. Please try again.' };
    }
}

// ─── Customers ───────────────────────────────────────────────────────────────

export async function getCustomers() {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };
        const customers = await prisma.customer.findMany({ orderBy: { name: 'asc' } });
        return { success: true, data: customers };
    } catch (error) {
        await logError('sales.getCustomers', error);
        return { success: false, error: 'Failed to fetch customers.' };
    }
}

export async function addCustomer(name: string) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };
        const trimmed = name.trim();
        if (!trimmed) return { success: false, error: 'Customer name cannot be empty.' };
        const customer = await prisma.customer.create({ data: { name: trimmed } });
        return { success: true, data: customer };
    } catch (error: any) {
        if (error?.code === 'P2002') return { success: false, error: 'Customer already exists.' };
        await logError('sales.addCustomer', error);
        return { success: false, error: 'Failed to add customer.' };
    }
}

// ─── Create ───────────────────────────────────────────────────────────────────

export async function createSalesOrder(data: {
    customer: string;
    soNumber: string;
    customerOrderNumber?: string;
    productionRunId?: number;
    itemId?: number;
    quantity?: number;
}) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        const p = parseSchema(CreateSalesOrderSchema, data);
        if (!p.success) return { success: false, error: p.error };

        // Atomic: create order and auto-line together
        const order = await prisma.$transaction(async (tx) => {
            const created = await tx.salesOrder.create({
                data: {
                    customer: p.data.customer,
                    soNumber: p.data.soNumber,
                    customerOrderNumber: data.customerOrderNumber?.trim() || null,
                    status: 'Draft',
                    productionRunId: p.data.productionRunId ?? null,
                    itemId: p.data.itemId ?? null,
                    quantity: p.data.quantity ?? null
                }
            });

            if (p.data.productionRunId) {
                const run = await tx.productionRun.findUnique({
                    where: { id: p.data.productionRunId },
                    include: { item: true }
                });
                if (run) {
                    await tx.salesLine.create({
                        data: {
                            soId: created.id,
                            itemId: run.itemId,
                            quantity: Number(run.quantity),
                            unitPrice: Number(run.item.price) || 0
                        }
                    });
                }
            }
            return created;
        });

        revalidatePath('/sales');
        return { success: true, data: order };
    } catch (error: unknown) {
        await logError('sales.createSalesOrder', error);
        const msg = error instanceof Error && error.message.includes('Unique')
            ? `SO number "${data.soNumber?.trim()}" already exists`
            : 'Failed to create sales order. Please try again.';
        return { success: false, error: msg };
    }
}

export async function linkSalesOrderDetails(data: { id: number, itemId?: number | null, quantity?: number | null, productionRunId?: number | null }) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        const p = parseSchema(LinkSalesOrderSchema, data);
        if (!p.success) return { success: false, error: p.error };

        const so = await prisma.salesOrder.findUnique({ where: { id: p.data.id } });
        if (!so) return { success: false, error: 'Sales order not found' };

        if (so.status !== 'Draft') {
            return { success: false, error: 'Cannot link items to a Sales Order that is not in Draft status' };
        }

        await prisma.salesOrder.update({
            where: { id: p.data.id },
            data: {
                itemId: p.data.itemId,
                quantity: p.data.quantity,
                productionRunId: p.data.productionRunId
            }
        });

        revalidatePath('/sales');
        return { success: true };
    } catch (error) {
        await logError('sales.linkSalesOrderDetails', error);
        return { success: false, error: 'Failed to update order links. Please try again.' };
    }
}

// ─── Lines ────────────────────────────────────────────────────────────────────

export async function addSalesLine(soId: number, itemId: number, quantity: number, unitPrice: number) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        const p = parseSchema(AddSalesLineSchema, { soId, itemId, quantity, unitPrice });
        if (!p.success) return { success: false, error: p.error };

        const so = await prisma.salesOrder.findUnique({ where: { id: soId }, select: { status: true } });
        if (so?.status !== 'Draft') {
            return { success: false, error: 'Cannot modify a Sales Order that is not in Draft status' };
        }

        // Verify item is active
        const item = await prisma.item.findFirst({ where: { id: itemId, deletedAt: null } });
        if (!item) return { success: false, error: 'Item not found or has been deactivated' };

        await prisma.salesLine.create({ data: { soId, itemId, quantity, unitPrice } });
        revalidatePath('/sales');
        return { success: true };
    } catch (error) {
        await logError('sales.addSalesLine', error);
        return { success: false, error: 'Failed to add sales line. Please try again.' };
    }
}

export async function removeSalesLine(lineId: number) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        const line = await prisma.salesLine.findUnique({ where: { id: lineId }, select: { so: { select: { status: true } } } });
        if (line?.so?.status !== 'Draft') {
            return { success: false, error: 'Cannot modify a Sales Order that is not in Draft status' };
        }

        await prisma.salesLine.delete({ where: { id: lineId } });
        revalidatePath('/sales');
        return { success: true };
    } catch (error) {
        await logError('sales.removeSalesLine', error);
        return { success: false, error: 'Failed to remove sales line. Please try again.' };
    }
}

// ─── Status + iCount Sync ─────────────────────────────────────────────────────

const VALID_STATUSES = ['Draft', 'Confirmed', 'Shipped', 'Completed', 'Cancelled'];

export async function updateSalesOrderStatus(id: number, status: string) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        const p = parseSchema(UpdateSalesStatusSchema, { id, status });
        if (!p.success) return { success: false, error: p.error };

        const order = await prisma.$transaction(async (tx) => {
            const currentOrder = await tx.salesOrder.findUnique({
                where: { id },
                include: { lines: true }
            });

            if (!currentOrder) throw new Error('Order not found');

            // ALLOCATION LOGIC:
            if (status === 'Confirmed' && !currentOrder.isAllocated) {
                // If moving into Confirmed state, allocate the stock.
                for (const line of currentOrder.lines) {
                    await tx.item.update({
                        where: { id: line.itemId },
                        data: { allocatedStock: { increment: line.quantity } }
                    });
                }
                await tx.salesOrder.update({ where: { id }, data: { isAllocated: true } });
            }

            if (status === 'Cancelled' && currentOrder.isAllocated) {
                // If moving to Cancelled, drop the reservations (never below 0).
                for (const line of currentOrder.lines) {
                    const remainingAllocated = Number(line.quantity) - Number(line.shipped);
                    if (remainingAllocated > 0) {
                        const itemRec = await tx.item.findUnique({ where: { id: line.itemId }, select: { allocatedStock: true } });
                        const newAlloc = Math.max(0, Number(itemRec?.allocatedStock ?? 0) - remainingAllocated);
                        await tx.item.update({
                            where: { id: line.itemId },
                            data: { allocatedStock: newAlloc }
                        });
                    }
                }
                await tx.salesOrder.update({ where: { id }, data: { isAllocated: false } });
            }

            // If the user manually marks the SO as Completed, deduct whatever hasn't been shipped yet
            if (status === 'Completed' && currentOrder.status !== 'Completed') {
                // Pre-flight check: aggregate remaining quantities by itemId across all lines
                const requiredByItem = new Map<number, number>();
                for (const line of currentOrder.lines) {
                    const rem = Number(line.quantity) - Number(line.shipped);
                    if (rem > 0) {
                        requiredByItem.set(line.itemId, (requiredByItem.get(line.itemId) ?? 0) + rem);
                    }
                }

                for (const [itemId, totalNeeded] of requiredByItem.entries()) {
                    const itemRec = await tx.item.findUnique({ where: { id: itemId }, select: { sku: true, currentStock: true } });
                    const stocks = await tx.itemStock.findMany({ where: { itemId, quantity: { gt: 0 } } });
                    const whAvailable = stocks.reduce((sum, s) => sum + Number(s.quantity), 0);
                    const globalAvail = Number(itemRec?.currentStock ?? 0);
                    const available = Math.min(globalAvail, whAvailable);
                    if (available < totalNeeded) {
                        throw new Error(`Insufficient stock for "${itemRec?.sku ?? itemId}". Available: ${available}, Needed: ${totalNeeded}`);
                    }
                }

                for (const line of currentOrder.lines) {
                    const remainingToDeduct = Number(line.quantity) - Number(line.shipped);

                    if (remainingToDeduct > 0) {
                        // 1. Deduct overall stock
                        const currentItem = await tx.item.findUnique({ where: { id: line.itemId }, select: { version: true, currentStock: true, allocatedStock: true, sku: true } });
                        if (!currentItem) throw new Error(`Item not found for concurrency check`);

                        if (Number(currentItem.currentStock) < remainingToDeduct) {
                            throw new Error(`Insufficient stock for "${currentItem.sku}". Available: ${currentItem.currentStock}, Needed: ${remainingToDeduct}`);
                        }

                        const newAlloc = Math.max(0, Number(currentItem.allocatedStock) - remainingToDeduct);
                        const occResult = await tx.item.updateMany({
                            where: { id: line.itemId, version: currentItem.version },
                            data: { 
                                currentStock: { decrement: remainingToDeduct }, 
                                ...(currentOrder.isAllocated && { allocatedStock: newAlloc }),
                                version: { increment: 1 } 
                            }
                        });
                        if (occResult.count === 0) throw new Error('Concurrency conflict: stock was updated simultaneously. Please try again.');

                        // 2. Deduct from whichever warehouses have it
                        let remainingWhDeduct = remainingToDeduct;
                        const stocks = await tx.itemStock.findMany({
                            where: { itemId: line.itemId, quantity: { gt: 0 } },
                            orderBy: { quantity: 'desc' },
                        });
                        for (const stock of stocks) {
                            if (remainingWhDeduct <= 0) break;
                            const qtyInStock = Number(stock.quantity);
                            const ded = Math.min(qtyInStock, remainingWhDeduct);
                            await tx.itemStock.update({
                                where: { id: stock.id },
                                data: { quantity: { decrement: ded } }
                            });
                            remainingWhDeduct -= ded;
                        }
                        if (remainingWhDeduct > 0) {
                            throw new Error(`Insufficient warehouse stock for "${currentItem.sku}". Missing: ${remainingWhDeduct}`);
                        }

                        // 3. Update shipped quantity so it's not double-deducted
                        await tx.salesLine.update({
                            where: { id: line.id },
                            data: { shipped: line.quantity }
                        });
                    }
                }
            }

            return await tx.salesOrder.update({
                where: { id },
                data: { status }
            });
        });

        // Trigger iCount invoice on confirmation
        if (status === 'Confirmed') {
            let syncStatus = 'Success';
            let syncMessage = '';

            try {
                const result = await createInvoiceInICount(order);
                syncStatus = result.success ? 'Success' : 'Failed';
                syncMessage = result.message || (result.success ? `Created iCount ID: ${result.icountId}` : 'Unknown iCount error');

                if (!result.success) {
                    await logError('sales.iCountSync', new Error(syncMessage));
                }
            } catch (syncError) {
                syncStatus = 'Failed';
                syncMessage = syncError instanceof Error ? syncError.message : 'iCount sync threw an exception';
                await logError('sales.iCountSync', syncError);
            }

            await prisma.iCountSyncLog.create({
                data: {
                    entityType: 'Invoice',
                    entityId: id,
                    action: 'Create',
                    status: syncStatus,
                    message: syncMessage
                }
            });

            if (syncStatus === 'Failed') {
                return {
                    success: true,
                    data: order,
                    warning: 'Order confirmed, but iCount sync failed. The error has been logged — check Settings › System Logs.'
                };
            }
        }

        revalidatePath('/sales');
        return { success: true, data: order };
    } catch (error: unknown) {
        await logError('sales.updateSalesOrderStatus', error);
        const msg = error instanceof Error ? error.message : 'Failed to update sales order status. Please try again.';
        return { success: false, error: msg };
    }
}

// ─── Supply/Ship Items (Partial Fulfillment) ───────────────────────────────────

export async function supplySOItems(
    soId: number,
    items: { lineId: number; qty: number }[]
) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };
        if (items.every(i => i.qty <= 0)) return { success: false, error: 'At least one item with a positive quantity is required' };

        await prisma.$transaction(async (tx) => {
            const order = await tx.salesOrder.findUnique({
                where: { id: soId },
                include: { lines: true }
            });
            if (!order) throw new Error('Sales order not found');
            if (order.status === 'Cancelled') throw new Error('Cannot supply a cancelled order');
            if (order.status === 'Draft') throw new Error('Order must be Confirmed before supplying');

            let allCompleted = true;

            // Pre-flight check: aggregate requested supply quantities per itemId across all lines
            const requiredByItem = new Map<number, number>();
            for (const req of items) {
                if (req.qty <= 0) continue;
                const line = order.lines.find(l => l.id === req.lineId);
                if (!line) continue;
                requiredByItem.set(line.itemId, (requiredByItem.get(line.itemId) ?? 0) + req.qty);
            }

            for (const [itemId, totalNeeded] of requiredByItem.entries()) {
                const itemRec = await tx.item.findUnique({ where: { id: itemId }, select: { sku: true, currentStock: true } });
                const stocks = await tx.itemStock.findMany({ where: { itemId, quantity: { gt: 0 } } });
                const whAvailable = stocks.reduce((sum, s) => sum + Number(s.quantity), 0);
                const globalAvail = Number(itemRec?.currentStock ?? 0);
                const available = Math.min(globalAvail, whAvailable);
                if (available < totalNeeded) {
                    throw new Error(`Insufficient stock for "${itemRec?.sku ?? itemId}". Available: ${available}, Needed: ${totalNeeded}`);
                }
            }

            for (const req of items) {
                if (req.qty <= 0) continue;

                const line = order.lines.find(l => l.id === req.lineId);
                if (!line) continue;

                const pending = Number(line.quantity) - Number(line.shipped);
                if (req.qty > pending) throw new Error(`Cannot supply more than pending quantity for line ${line.id}`);

                // 1. Deduct overall stock
                const currentItem = await tx.item.findUnique({ where: { id: line.itemId }, select: { version: true, currentStock: true, allocatedStock: true, sku: true } });
                if (!currentItem) throw new Error(`Item not found for concurrency check`);

                if (Number(currentItem.currentStock) < req.qty) {
                    throw new Error(`Insufficient stock for "${currentItem.sku}". Available: ${currentItem.currentStock}, Needed: ${req.qty}`);
                }
                
                const newAlloc = Math.max(0, Number(currentItem.allocatedStock) - req.qty);
                const occResult = await tx.item.updateMany({
                    where: { id: line.itemId, version: currentItem.version },
                    data: { 
                        currentStock: { decrement: req.qty }, 
                        ...(order.isAllocated && { allocatedStock: newAlloc }),
                        version: { increment: 1 } 
                    }
                });
                if (occResult.count === 0) throw new Error('Concurrency conflict: item was updated simultaneously. Please try again.');

                // 2. Deduct from whichever warehouses have it (largest quantity first)
                let remainingWhDeduct = req.qty;
                const stocks = await tx.itemStock.findMany({
                    where: { itemId: line.itemId, quantity: { gt: 0 } },
                    orderBy: { quantity: 'desc' },
                });
                for (const stock of stocks) {
                    if (remainingWhDeduct <= 0) break;
                    const qtyInStock = Number(stock.quantity);
                    const ded = Math.min(qtyInStock, remainingWhDeduct);
                    await tx.itemStock.update({
                        where: { id: stock.id },
                        data: { quantity: { decrement: ded } }
                    });
                    remainingWhDeduct -= ded;
                }
                if (remainingWhDeduct > 0) {
                    throw new Error(`Insufficient warehouse stock for "${currentItem.sku}". Missing: ${remainingWhDeduct}`);
                }

                // 3. Update shipped quantity on the line
                await tx.salesLine.update({
                    where: { id: line.id },
                    data: { shipped: { increment: req.qty } }
                });
            }

            // Determine new SO status
            const updatedLines = await tx.salesLine.findMany({ where: { soId } });
            for (const line of updatedLines) {
                if (Number(line.shipped) < Number(line.quantity)) {
                    allCompleted = false;
                    break;
                }
            }

            // If it was Confirmed and we supplied part, it becomes Shipped (Partial).
            // Actually, we use 'Completed' for fully shipped? Let's use 'Completed' for full, 'Shipped' for partial, or keep what they have.
            // Wait, their VALID_STATUSES are ['Draft', 'Confirmed', 'Shipped', 'Completed', 'Cancelled']
            // Let's set it to 'Shipped' if partial, or 'Completed' if fully completed?
            // "Shipped" might mean fully shipped. Let's look at the UI options. 
            // We'll set to "Shipped" if partially or fully shipped? No, if allCompleted -> 'Completed'. If not -> 'Shipped' or 'Confirmed'.
            // For now, if allCompleted, set to Completed. Else Shipped.
            const newStatus = allCompleted ? 'Completed' : 'Shipped';
            
            await tx.salesOrder.update({
                where: { id: soId },
                data: { status: newStatus }
            });

            await tx.systemLog.create({
                data: {
                    userId: session.user.id,
                    action: 'SUPPLY_SO_ITEMS',
                    entity: 'SalesOrder',
                    entityId: soId,
                    details: JSON.stringify({ itemsSupplied: items.length, status: newStatus })
                }
            });
        }, {
            maxWait: 15000,
            timeout: 30000
        });

        revalidatePath('/sales');
        revalidatePath('/inventory');
        return { success: true };
    } catch (error: unknown) {
        await logError('sales.supplySOItems', error);
        const msg = error instanceof Error ? error.message : 'Failed to supply items';
        return { success: false, error: msg };
    }
}

// ─── Delete (hard delete is acceptable for Sales Orders — no soft-delete model) ──
// NOTE: Items (SKUs) and BOMs use soft delete. SalesOrders use hard delete because
// they don't have a deletedAt column and are referenced via foreign keys that cascade.

export async function deleteSalesOrder(id: number) {
    try {
        const session = await getSession();
        if (session?.user?.role !== 'Admin') return { success: false, error: 'Unauthorized — Admin only' };

        // Guard: prevent deletion of non-draft orders
        const order = await prisma.salesOrder.findUnique({
            where: { id },
            select: { status: true }
        });
        if (order?.status !== 'Draft') {
            return { success: false, error: 'Only Draft sales orders can be deleted. Archive others instead.' };
        }

        await prisma.salesOrder.delete({ where: { id } });
        revalidatePath('/sales');
        return { success: true };
    } catch (error) {
        await logError('sales.deleteSalesOrder', error);
        return { success: false, error: 'Failed to delete sales order. Please try again.' };
    }
}

export async function bulkDeleteSalesOrders(ids: number[]) {
    try {
        const session = await getSession();
        if (session?.user?.role !== 'Admin') return { success: false, error: 'Unauthorized — Admin only' };

        // Guard: prevent deletion of any non-draft orders in the selection
        const nonDraft = await prisma.salesOrder.count({
            where: { id: { in: ids }, status: { not: 'Draft' } }
        });
        if (nonDraft > 0) {
            return { success: false, error: `${nonDraft} non-draft sales order(s) cannot be deleted.` };
        }

        await prisma.salesOrder.deleteMany({ where: { id: { in: ids } } });
        revalidatePath('/sales');
        return { success: true };
    } catch (error) {
        await logError('sales.bulkDeleteSalesOrders', error);
        return { success: false, error: 'Failed to delete sales orders. Please try again.' };
    }
}

// ─── Procurement & BOM ────────────────────────────────────────────────────────

export async function explodeOrderBOM(orderId: number) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        const order = await prisma.salesOrder.findUnique({
            where: { id: orderId },
            include: { lines: true }
        });
        if (!order) return { success: false, error: 'Order not found' };

        // Requirements map: key -> { item, baseQuantity }
        const requirements = new Map<number, { item: any; baseQuantity: number }>();

        async function traverse(currentId: number, multiplier: number) {
            // Bugfix: Verify the component itself is active and not soft-deleted
            const currentItem = await prisma.item.findUnique({ where: { id: currentId } });
            if (!currentItem || currentItem.deletedAt !== null) return;

            const boms = await prisma.bOM.findMany({
                where: { parentId: currentId, deletedAt: null },
                include: { child: true }
            });

            // Filter out any BOM links referencing inactive/deleted child items
            const activeBoms = boms.filter(bom => bom.child && bom.child.deletedAt === null);

            if (activeBoms.length === 0) {
                // It's a leaf node -> raw material / base component
                const existing = requirements.get(currentId);
                if (existing) {
                    existing.baseQuantity += multiplier;
                } else {
                    requirements.set(currentId, { item: currentItem, baseQuantity: multiplier });
                }
                return;
            }

            // It has children, traverse them
            for (const bom of activeBoms) {
                await traverse(bom.childId, multiplier * Number(bom.quantity));
            }
        }

        // We only explode if it's NOT a raw item initially, but let the traverse handle it.
        // If the item itself has no BOM, it just becomes the sole requirement.
        for (const line of order.lines) {
            if (line.itemId) {
                await traverse(line.itemId, Number(line.quantity));
            }
        }

        // Calculate buffered quantity (10% extra)
        const exploded = Array.from(requirements.values()).map(req => ({
            item: req.item,
            baseQuantity: req.baseQuantity,
            requiredQuantity: Math.ceil(req.baseQuantity * 1.10)
        }));

        return { success: true, data: exploded };
    } catch (error) {
        await logError('sales.explodeOrderBOM', error);
        return { success: false, error: 'Failed to calculate BOM explosion' };
    }
}

// ─── Procurement Wizard ───────────────────────────────────────────────────────

export async function previewMissingRequirements(orderId: number) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        const explodeRes = await explodeOrderBOM(orderId);
        if (!explodeRes.success || !explodeRes.data) {
            return { success: false, error: 'Failed to calculate BOM requirements' };
        }

        const shortages = explodeRes.data
            .map((req) => {
                const current = Number(req.item.currentStock || 0);
                const allocated = Number(req.item.allocatedStock || 0);
                const available = Math.max(0, current - allocated);
                const shortfall = req.requiredQuantity - available;
                return {
                    item: req.item,
                    requiredQty: req.requiredQuantity,
                    available,
                    shortfall
                };
            })
            .filter((r) => r.shortfall > 0);

        return { success: true, data: shortages };
    } catch (error) {
        await logError('sales.previewMissingRequirements', error);
        return { success: false, error: 'Failed to preview requirements.' };
    }
}

export async function autoProcureMissingRequirements(orderId: number) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        const order = await prisma.salesOrder.findUnique({ where: { id: orderId } });
        if (!order) return { success: false, error: 'Order not found' };

        const previewRes = await previewMissingRequirements(orderId);
        if (!previewRes.success || !previewRes.data) {
            return { success: false, error: previewRes.error || 'Failed to compute shortages' };
        }

        const shortages = previewRes.data;
        if (shortages.length === 0) {
            return { success: true, message: 'No shortages detected — you have sufficient available stock!' };
        }

        // Group shortages by supplier (item brand) to create one PO per supplier
        const supplierGroups = new Map<string, typeof shortages>();
        for (const s of shortages) {
            const supplier = s.item.brand?.trim() || 'Unspecified Supplier';
            if (!supplierGroups.has(supplier)) supplierGroups.set(supplier, []);
            supplierGroups.get(supplier)!.push(s);
        }

        let createdCount = 0;
        await prisma.$transaction(async (tx) => {
            for (const [supplier, items] of Array.from(supplierGroups.entries())) {
                const timestamp = Date.now();
                const rand = Math.floor(Math.random() * 9000) + 1000;
                const poNumber = `PO-AUTO-${timestamp}-${rand}`;
                await tx.purchaseOrder.create({
                    data: {
                        poNumber,
                        supplier,
                        status: 'Draft',
                        salesOrderId: orderId,
                        lines: {
                            create: items.map((s) => ({
                                itemId: s.item.id,
                                quantity: s.shortfall,
                                unitCost: s.item.cost || 0
                            }))
                        }
                    }
                });
                createdCount++;
            }
        });

        revalidatePath('/purchasing');
        revalidatePath('/sales');
        return {
            success: true,
            message: `Created ${createdCount} Purchase Order draft(s) covering ${shortages.length} missing component(s). Review them in Purchasing.`
        };
    } catch (error) {
        await logError('sales.autoProcureMissingRequirements', error);
        return { success: false, error: 'Failed to auto-procure. Please try again.' };
    }
}

export async function updateSalesLineShippedQty(lineId: number, newShipped: number) {
    try {
        const session = await getSession();
        if (session?.user?.role !== 'Admin') return { success: false, error: 'Unauthorized — Admin only' };

        if (typeof newShipped !== 'number' || isNaN(newShipped) || newShipped < 0) {
            return { success: false, error: 'Invalid shipped quantity' };
        }

        await prisma.$transaction(async (tx) => {
            const line = await tx.salesLine.findUnique({
                where: { id: lineId },
                include: { so: true }
            });
            if (!line) throw new Error('Sales line not found');

            const oldShipped = Number(line.shipped);
            if (newShipped === oldShipped) return;

            if (newShipped > Number(line.quantity)) {
                throw new Error(`Shipped quantity cannot exceed ordered quantity (${line.quantity})`);
            }

            if (newShipped > oldShipped) {
                const diff = newShipped - oldShipped;

                const currentItem = await tx.item.findUnique({ where: { id: line.itemId }, select: { version: true, currentStock: true, allocatedStock: true, sku: true } });
                if (!currentItem) throw new Error(`Item not found for concurrency check`);

                const stocks = await tx.itemStock.findMany({
                    where: { itemId: line.itemId, quantity: { gt: 0 } },
                    orderBy: { quantity: 'desc' }
                });
                const whAvailable = stocks.reduce((sum, s) => sum + Number(s.quantity), 0);
                const globalAvail = Number(currentItem.currentStock);
                const available = Math.min(globalAvail, whAvailable);

                if (available < diff) {
                    throw new Error(`Insufficient stock for "${currentItem.sku}". Available: ${available}, Needed: ${diff}`);
                }

                // 1. Deduct from warehouses (largest quantity first)
                let remainingWhDeduct = diff;
                for (const stock of stocks) {
                    if (remainingWhDeduct <= 0) break;
                    const qtyInStock = Number(stock.quantity);
                    const ded = Math.min(qtyInStock, remainingWhDeduct);
                    await tx.itemStock.update({
                        where: { id: stock.id },
                        data: { quantity: { decrement: ded } }
                    });
                    remainingWhDeduct -= ded;
                }
                if (remainingWhDeduct > 0) {
                    throw new Error(`Insufficient warehouse stock for "${currentItem.sku}". Missing: ${remainingWhDeduct}`);
                }

                // 2. Deduct overall currentStock and decrement allocatedStock
                const newAllocatedStock = Math.max(0, Number(currentItem.allocatedStock) - diff);

                const occResult = await tx.item.updateMany({
                    where: { id: line.itemId, version: currentItem.version },
                    data: {
                        currentStock: { decrement: diff },
                        ...(line.so.isAllocated && { allocatedStock: newAllocatedStock }),
                        version: { increment: 1 }
                    }
                });
                if (occResult.count === 0) throw new Error('Concurrency conflict: stock was updated simultaneously. Please try again.');
            } else {
                // If newShipped < oldShipped, do nothing to the stock as requested:
                // "BUT IF I REDUCE THE SHIPPED QUANTITY DONT RAISE IT IN THE STOCK"
            }

            // Update the shipped quantity in database
            await tx.salesLine.update({
                where: { id: lineId },
                data: { shipped: newShipped }
            });

            // Recalculate order status
            const updatedLines = await tx.salesLine.findMany({ where: { soId: line.soId } });
            let allCompleted = true;
            let anyShipped = false;
            for (const ul of updatedLines) {
                const ulQty = Number(ul.quantity);
                const ulShipped = Number(ul.shipped);
                if (ulShipped < ulQty) {
                    allCompleted = false;
                }
                if (ulShipped > 0) {
                    anyShipped = true;
                }
            }

            let newStatus = line.so.status;
            if (line.so.status !== 'Draft' && line.so.status !== 'Cancelled') {
                if (allCompleted) {
                    newStatus = 'Completed';
                } else if (anyShipped) {
                    newStatus = 'Shipped';
                } else {
                    newStatus = 'Confirmed';
                }
            }

            await tx.salesOrder.update({
                where: { id: line.soId },
                data: { status: newStatus }
            });

            await tx.systemLog.create({
                data: {
                    userId: session.user.id,
                    action: 'UPDATE_LINE_SHIPPED_QTY',
                    entity: 'SalesOrder',
                    entityId: line.soId,
                    details: JSON.stringify({ lineId, oldShipped, newShipped, newStatus })
                }
            });
        }, {
            maxWait: 15000,
            timeout: 30000
        });

        revalidatePath('/sales');
        revalidatePath('/inventory');
        return { success: true };
    } catch (error: any) {
        await logError('sales.updateSalesLineShippedQty', error);
        return { success: false, error: error.message || 'Failed to update shipped quantity' };
    }
}

export async function getCustomerMRPExcel(customerName: string) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        // Fetch all open sales orders for the customer
        const openOrders = await prisma.salesOrder.findMany({
            where: {
                customer: customerName,
                status: { in: ['Draft', 'Confirmed', 'Shipped'] }
            },
            include: { lines: true }
        });

        // Requirements map: key -> { item, baseQuantity }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const requirements = new Map<number, { item: any; baseQuantity: number }>();
        
        // Track consumed stocks of assemblies and raw materials: key -> consumedQuantity
        const consumedStock = new Map<number, number>();

        // Check if exporting for DFEND customer
        const isDFEND = customerName.trim().toUpperCase().replace(/-/g, '').includes('DFEND');
        const shortItemIds = new Set<number>();
        const longItemIds = new Set<number>();

        if (isDFEND) {
            try {
                // Fetch all active BOM links to map the entire product structure
                const allActiveBoms = await prisma.bOM.findMany({
                    where: { deletedAt: null },
                    select: { parentId: true, childId: true }
                });

                const bomChildrenMap = new Map<number, number[]>();
                for (const b of allActiveBoms) {
                    const list = bomChildrenMap.get(b.parentId) || [];
                    list.push(b.childId);
                    bomChildrenMap.set(b.parentId, list);
                }

                function getDescendantIds(rootIds: number[]): Set<number> {
                    const result = new Set<number>();
                    const seen = new Set<number>();
                    function dfs(currId: number) {
                        if (seen.has(currId)) return;
                        seen.add(currId);
                        const children = bomChildrenMap.get(currId) || [];
                        for (const cId of children) {
                            result.add(cId);
                            dfs(cId);
                        }
                    }
                    for (const rId of rootIds) {
                        dfs(rId);
                    }
                    return result;
                }

                const dfendCandidates = await prisma.item.findMany({
                    where: {
                        deletedAt: null,
                        OR: [
                            { name: { contains: 'DFEND', mode: 'insensitive' } },
                            { sku: { contains: '017KNW18ICD', mode: 'insensitive' } }
                        ]
                    },
                    select: { id: true, sku: true, name: true }
                });

                const shortRootIds: number[] = [];
                const longRootIds: number[] = [];

                for (const item of dfendCandidates) {
                    const upperName = item.name.toUpperCase();
                    const upperSku = item.sku.toUpperCase();
                    if (upperName.includes('SHORT') || upperSku.includes('ICD02')) {
                        shortRootIds.push(item.id);
                        shortItemIds.add(item.id);
                    }
                    if (upperName.includes('LONG') || upperSku.includes('ICD01')) {
                        longRootIds.push(item.id);
                        longItemIds.add(item.id);
                    }
                }

                const shortDescendants = getDescendantIds(shortRootIds);
                const longDescendants = getDescendantIds(longRootIds);

                for (const id of shortDescendants) shortItemIds.add(id);
                for (const id of longDescendants) longItemIds.add(id);
            } catch (err) {
                console.error('Error precomputing DFEND BOM sets:', err);
            }
        }

        // To generate Sheet 2: a flat array of tree nodes to be appended
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const treeRows: any[] = [];
        const visited = new Set<number>();

        async function buildTree(
            itemId: number,
            depth: number,
            parentTotalNeeded: number,
            parentNetNeeded: number,
            qtyPerParent: number,
            rootType: 'SHORT' | 'LONG' | 'UNKNOWN' = 'UNKNOWN'
        ) {
            if (visited.has(itemId)) return;
            visited.add(itemId);

            const item = await prisma.item.findUnique({ where: { id: itemId } });
            if (!item || item.deletedAt !== null) {
                visited.delete(itemId);
                return;
            }

            if (rootType === 'SHORT') shortItemIds.add(itemId);
            if (rootType === 'LONG') longItemIds.add(itemId);

            const boms = await prisma.bOM.findMany({
                where: { parentId: itemId, deletedAt: null },
                include: { child: true }
            });
            const activeBoms = boms.filter(bom => bom.child && bom.child.deletedAt === null);

            const currentStock = Number(item.currentStock || 0);
            const allocatedStock = Number(item.allocatedStock || 0);
            const availableStock = Math.max(0, currentStock - allocatedStock);

            // Calculate total needed (gross quantity needed at this level)
            const totalNeeded = depth === 0 ? parentTotalNeeded : parentTotalNeeded * qtyPerParent;

            // Calculate net multiplier (net quantity needed from parent level to build the parent)
            const netMultiplier = depth === 0 ? parentNetNeeded : parentNetNeeded * qtyPerParent;

            // Determine stock consumption for this node
            const alreadyConsumed = consumedStock.get(itemId) || 0;
            const availableToUse = Math.max(0, availableStock - alreadyConsumed);
            const fulfilled = Math.min(netMultiplier, availableToUse);

            if (fulfilled > 0) {
                consumedStock.set(itemId, alreadyConsumed + fulfilled);
            }
            const netNeeded = netMultiplier - fulfilled;

            // Add raw materials to Sheet 1 requirements if this is a leaf node
            if (activeBoms.length === 0) {
                const existing = requirements.get(itemId);
                if (existing) {
                    existing.baseQuantity += netMultiplier;
                } else {
                    requirements.set(itemId, { item, baseQuantity: netMultiplier });
                }
            }

            // Indent SKU for visual tree representation
            const prefix = depth === 0 ? '' : '  '.repeat(depth - 1) + '└─ ';
            const skuWithIndent = prefix + item.sku;

            treeRows.push({
                sku: skuWithIndent,
                name: item.name,
                type: item.type,
                qtyPerParent: depth === 0 ? '-' : qtyPerParent,
                totalNeeded,
                availableStock,
                fulfilledFromStock: fulfilled,
                netNeeded,
                depth,
                isSubAssembly: depth > 0 && activeBoms.length > 0
            });

            // Recurse into children
            for (const bom of activeBoms) {
                await buildTree(bom.childId, depth + 1, totalNeeded, netNeeded, Number(bom.quantity), rootType);
            }

            visited.delete(itemId);
        }

        // Group open sales order line items by unique top-level item to prevent duplicate trees
        const topLevelItems = new Map<number, number>();
        for (const order of openOrders) {
            for (const line of order.lines) {
                if (line.itemId) {
                    const pendingQty = Number(line.quantity) - Number(line.shipped || 0);
                    if (pendingQty > 0) {
                        topLevelItems.set(line.itemId, (topLevelItems.get(line.itemId) || 0) + pendingQty);
                    }
                }
            }
        }

        // Traverse each unique top-level item to populate the tree
        for (const [itemId, pendingQty] of topLevelItems.entries()) {
            let rootType: 'SHORT' | 'LONG' | 'UNKNOWN' = 'UNKNOWN';
            if (isDFEND) {
                const rootItem = await prisma.item.findUnique({ where: { id: itemId } });
                if (rootItem) {
                    const uName = rootItem.name.toUpperCase();
                    const uSku = rootItem.sku.toUpperCase();
                    if (uName.includes('SHORT') || uSku.includes('ICD02')) {
                        rootType = 'SHORT';
                        shortItemIds.add(itemId);
                    } else if (uName.includes('LONG') || uSku.includes('ICD01')) {
                        rootType = 'LONG';
                        longItemIds.add(itemId);
                    }
                }
            }
            await buildTree(itemId, 0, pendingQty, pendingQty, 1, rootType);
        }

        // Fetch all open purchase order lines with status 'Synced', 'Sent', 'Partial', or 'Pending SKU Mapping' to calculate "Quantity in Delivery"
        const openPOLines = await prisma.pOLine.findMany({
            where: {
                po: {
                    status: { in: ['Synced', 'Sent', 'Partial', 'Pending SKU Mapping'] }
                },
                itemId: { not: null }
            },
            select: {
                itemId: true,
                quantity: true,
                received: true
            }
        });

        const inDeliveryMap = new Map<number, number>();
        for (const line of openPOLines) {
            if (!line.itemId) continue;
            const pending = Math.max(0, Number(line.quantity) - Number(line.received || 0));
            if (pending > 0) {
                inDeliveryMap.set(line.itemId, (inDeliveryMap.get(line.itemId) || 0) + pending);
            }
        }

        // Excel Generation using exceljs
        const workbook = new ExcelJS.Workbook();
        
        // ── Sheet 1: Raw Materials to Order ──
        const sheet1 = workbook.addWorksheet('Raw Materials to Order');
        sheet1.columns = [
            { header: 'SKU', key: 'sku', width: 25 },
            { header: 'Name', key: 'name', width: 40 },
            { header: 'Brand', key: 'brand', width: 20 },
            { header: 'Cost', key: 'cost', width: 15 },
            ...(isDFEND ? [{ header: 'BOM (S/L/B)', key: 'bomType', width: 16 }] : []),
            { header: 'Base Qty Needed', key: 'baseQty', width: 18 },
            { header: 'Available Stock', key: 'availableStock', width: 18 },
            { header: 'Quantity in Delivery', key: 'quantityInDelivery', width: 20 },
            { header: 'Quantity to Order', key: 'quantityToOrder', width: 18 }
        ];

        // Format header row for Sheet 1
        const headerRow1 = sheet1.getRow(1);
        headerRow1.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        headerRow1.eachCell(cell => {
            cell.fill = {
                type: 'pattern',
                pattern: 'solid',
                fgColor: { argb: 'FF4F81BD' } // Nice corporate blue
            };
        });
        if (isDFEND) {
            headerRow1.getCell('bomType').alignment = { horizontal: 'center' };
        }

        const baseCol = isDFEND ? 'F' : 'E';
        const availCol = isDFEND ? 'G' : 'F';
        const delivCol = isDFEND ? 'H' : 'G';

        // Add raw material data
        for (const req of requirements.values()) {
            const current = Number(req.item.currentStock || 0);
            const allocated = Number(req.item.allocatedStock || 0);
            const available = Math.max(0, current - allocated);
            const baseQty = req.baseQuantity;
            const inDelivery = inDeliveryMap.get(req.item.id) || 0;
            const quantityToOrder = Math.max(0, baseQty - available - inDelivery);

            let bomSign = '-';
            if (isDFEND) {
                const inShort = shortItemIds.has(req.item.id);
                const inLong = longItemIds.has(req.item.id);
                if (inShort && inLong) {
                    bomSign = 'B';
                } else if (inShort) {
                    bomSign = 'S';
                } else if (inLong) {
                    bomSign = 'L';
                }
            }

            const itemCost = Number(req.item.cost || 0);

            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const rowData: Record<string, any> = {
                sku: req.item.sku,
                name: req.item.name,
                brand: req.item.brand || '',
                cost: itemCost,
                baseQty,
                availableStock: available,
                quantityInDelivery: inDelivery,
                quantityToOrder
            };

            if (isDFEND) {
                rowData.bomType = bomSign;
            }

            const row = sheet1.addRow(rowData);
            const rNum = row.number;

            // Set dynamic Excel formula with fallback precalculated result
            row.getCell('quantityToOrder').value = {
                formula: `MAX(0, ${baseCol}${rNum} - ${availCol}${rNum} - ${delivCol}${rNum})`,
                result: quantityToOrder
            };

            // Format cost cell
            const costCell = row.getCell('cost');
            costCell.numFmt = '$#,##0.00##';

            // Center-align the S/L/B indicator
            if (isDFEND) {
                const bomCell = row.getCell('bomType');
                bomCell.alignment = { horizontal: 'center' };
            }

            // If quantity to order is > 0, highlight the entire row in red
            if (quantityToOrder > 0) {
                row.eachCell(cell => {
                    cell.fill = {
                        type: 'pattern',
                        pattern: 'solid',
                        fgColor: { argb: 'FFFFC7CE' } // Light red fill
                    };
                    cell.font = {
                        color: { argb: 'FF9C0006' }, // Dark red text
                        bold: true
                    };
                });
            }
        }

        // ── Sheet 2: Sub-Assembly Consumption ──
        const sheet2 = workbook.addWorksheet('Sub-Assembly Consumption');
        sheet2.columns = [
            { header: 'SKU', key: 'sku', width: 35 },
            { header: 'Name', key: 'name', width: 45 },
            { header: 'Type', key: 'type', width: 15 },
            { header: 'Qty Per Parent', key: 'qtyPerParent', width: 15 },
            { header: 'Total Needed', key: 'totalNeeded', width: 15 },
            { header: 'Available Stock', key: 'availableStock', width: 18 },
            { header: 'Fulfilled From Stock', key: 'fulfilledFromStock', width: 20 },
            { header: 'Net Needed to Build', key: 'netNeeded', width: 20 }
        ];

        // Format header row for Sheet 2
        const headerRow2 = sheet2.getRow(1);
        headerRow2.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        headerRow2.eachCell(cell => {
            cell.fill = {
                type: 'pattern',
                pattern: 'solid',
                fgColor: { argb: 'FF7030A0' } // Purple header
            };
        });

        // Add assembly tree rows
        for (const rowData of treeRows) {
            const row = sheet2.addRow({
                sku: rowData.sku,
                name: rowData.name,
                type: rowData.type,
                qtyPerParent: rowData.qtyPerParent,
                totalNeeded: rowData.totalNeeded,
                availableStock: rowData.availableStock,
                fulfilledFromStock: rowData.fulfilledFromStock,
                netNeeded: rowData.netNeeded
            });

            // Format root products vs sub-assemblies vs raw components
            if (rowData.depth === 0) {
                row.eachCell(cell => {
                    cell.font = { bold: true };
                    cell.fill = {
                        type: 'pattern',
                        pattern: 'solid',
                        fgColor: { argb: 'FFE8F1F5' } // Very light blue/gray background for root products
                    };
                });
            } else if (rowData.isSubAssembly) {
                row.eachCell(cell => {
                    cell.fill = {
                        type: 'pattern',
                        pattern: 'solid',
                        fgColor: { argb: 'FFFFF2CC' } // Soft yellow fill for sub-assemblies
                    };
                });
            }
        }

        const buffer = await workbook.xlsx.writeBuffer();
        const base64 = Buffer.from(buffer).toString('base64');
        const fileName = `${customerName.replace(/[^a-z0-9]/gi, '_')}_MRP.xlsx`;

        return { success: true, data: { base64, fileName } };
    } catch (error) {
        await logError('sales.getCustomerMRPExcel', error);
        return { success: false, error: 'Failed to generate customer MRP Excel file' };
    }
}



