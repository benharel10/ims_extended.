'use server'

import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { revalidatePath } from 'next/cache';
import { logError } from '@/lib/errorLogger';
import { CreateWarehouseSchema, CreateShipmentSchema, UpdateShipmentStatusSchema, parseSchema } from '@/lib/schemas';

// ─── Warehouses ───────────────────────────────────────────────────────────────

export async function getWarehouses() {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        const warehouses = await prisma.warehouse.findMany({ orderBy: { name: 'asc' } });
        return { success: true, data: warehouses };
    } catch (error) {
        await logError('shipping.getWarehouses', error);
        return { success: false, error: 'Failed to fetch warehouses. Please try again.' };
    }
}

export async function createWarehouse(data: { name: string; location?: string; type?: string }) {
    try {
        const session = await getSession();
        if (session?.user?.role !== 'Admin') return { success: false, error: 'Unauthorized — Admin only' };

        // ── Validation (via Zod schema) ──
        const p = parseSchema(CreateWarehouseSchema, data);
        if (!p.success) return { success: false, error: p.error };

        const validTypes = ['Standard', 'Virtual', 'Retail'];
        const type = validTypes.includes(p.data.type ?? '') ? p.data.type! : 'Standard';

        const warehouse = await prisma.warehouse.create({
            data: {
                name: p.data.name,
                location: p.data.location ?? null,
                type
            }
        });

        revalidatePath('/shipping');
        revalidatePath('/inventory');
        return { success: true, data: warehouse };
    } catch (error: unknown) {
        await logError('shipping.createWarehouse', error);
        // Surface unique-constraint violation with a friendly message
        const msg = error instanceof Error && error.message.includes('Unique')
            ? `A warehouse named "${data.name.trim()}" already exists`
            : 'Failed to create warehouse. Please try again.';
        return { success: false, error: msg };
    }
}

export async function deleteWarehouse(id: number) {
    try {
        const session = await getSession();
        if (session?.user?.role !== 'Admin') return { success: false, error: 'Unauthorized — Admin only' };

        // Prevent deletion if warehouse holds stock
        const stockCount = await prisma.itemStock.count({ where: { warehouseId: id } });
        if (stockCount > 0) {
            return {
                success: false,
                error: 'This warehouse still has stock assigned to it. Transfer or zero out all stock before deleting.'
            };
        }

        await prisma.warehouse.delete({ where: { id } });
        revalidatePath('/shipping');
        revalidatePath('/inventory');
        return { success: true };
    } catch (error) {
        await logError('shipping.deleteWarehouse', error);
        return { success: false, error: 'Failed to delete warehouse. Please try again.' };
    }
}

// ─── Serialized Items & Lightweight Item Search ───────────────────────────────

export async function searchShippingItems(search: string) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        const trimmed = search.trim();
        if (!trimmed) return { success: true, data: [] };

        const items = await prisma.item.findMany({
            where: {
                deletedAt: null,
                OR: [
                    { sku: { contains: trimmed, mode: 'insensitive' } },
                    { name: { contains: trimmed, mode: 'insensitive' } },
                    { brand: { contains: trimmed, mode: 'insensitive' } },
                ]
            },
            select: {
                id: true,
                sku: true,
                name: true,
                isSerialized: true,
                currentStock: true,
                stocks: {
                    select: {
                        warehouseId: true,
                        quantity: true
                    }
                }
            },
            orderBy: { sku: 'asc' },
            take: 15
        });

        const data = items.map(item => ({
            ...item,
            currentStock: Number(item.currentStock),
            stocks: item.stocks.map(s => ({
                warehouseId: s.warehouseId,
                quantity: Number(s.quantity)
            }))
        }));

        return { success: true, data };
    } catch (error) {
        await logError('shipping.searchShippingItems', error);
        return { success: false, error: 'Failed to search items. Please try again.' };
    }
}

export async function getAvailableSerialNumbers(itemId: number) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        const serials = await prisma.serializedItem.findMany({
            where: { itemId, status: 'InStock' },
            orderBy: { sn: 'asc' }
        });
        return { success: true, data: serials };
    } catch (error) {
        await logError('shipping.getAvailableSerialNumbers', error);
        return { success: false, error: 'Failed to fetch serial numbers. Please try again.' };
    }
}

// ─── Shipments ────────────────────────────────────────────────────────────────

const shipmentInclude = {
    salesOrder: {
        select: {
            id: true,
            soNumber: true,
            customer: true,
            status: true
        }
    },
    fromWarehouse: {
        select: {
            id: true,
            name: true,
            location: true,
            type: true
        }
    },
    toWarehouse: {
        select: {
            id: true,
            name: true,
            location: true,
            type: true
        }
    },
    packages: {
        orderBy: { id: 'asc' as const },
        include: {
            items: {
                orderBy: { id: 'asc' as const },
                include: {
                    item: {
                        select: {
                            id: true,
                            sku: true,
                            name: true,
                            isSerialized: true,
                            uom: true
                        }
                    },
                    serializedItem: {
                        select: {
                            id: true,
                            sn: true,
                            status: true
                        }
                    }
                }
            }
        }
    }
};

function serializeShipments(shipments: any[]) {
    return shipments.map(s => ({
        ...s,
        packages: (s.packages || []).map((pkg: any) => ({
            ...pkg,
            items: (pkg.items || []).map((pItem: any) => ({
                ...pItem,
                quantity: Number(pItem.quantity)
            }))
        }))
    }));
}

export async function getShipments() {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        const shipments = await prisma.shipment.findMany({
            include: shipmentInclude,
            orderBy: { createdAt: 'desc' }
        });
        return { success: true, data: serializeShipments(shipments) };
    } catch (error) {
        await logError('shipping.getShipments', error);
        return { success: false, error: 'Failed to fetch shipments. Please try again.' };
    }
}

export async function getShippingPageData() {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        const [shipments, warehouses] = await Promise.all([
            prisma.shipment.findMany({
                include: shipmentInclude,
                orderBy: { createdAt: 'desc' }
            }),
            prisma.warehouse.findMany({ orderBy: { name: 'asc' } })
        ]);

        return {
            success: true,
            data: {
                shipments: serializeShipments(shipments),
                warehouses
            }
        };
    } catch (error) {
        await logError('shipping.getShippingPageData', error);
        return { success: false, error: 'Failed to fetch shipping data. Please try again.' };
    }
}

export async function createShipment(data: {
    shipmentNo: string;
    soId?: number;
    carrier?: string;
    trackingNo?: string;
    destination?: string;
    type?: string;
    fromWarehouseId?: number;
    toWarehouseId?: number;
}) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        // ── Validation (via Zod schema) ──
        const p = parseSchema(CreateShipmentSchema, data);
        if (!p.success) return { success: false, error: p.error };

        const type = p.data.type ?? 'Outbound';

        const shipment = await prisma.shipment.create({
            data: {
                shipmentNo: p.data.shipmentNo,
                soId: p.data.soId ?? null,
                carrier: p.data.carrier ?? null,
                trackingNo: p.data.trackingNo ?? null,
                destination: data.destination?.trim() || null,
                status: 'Draft',
                type,
                fromWarehouseId: p.data.fromWarehouseId ?? null,
                toWarehouseId: p.data.toWarehouseId ?? null
            },
            include: shipmentInclude
        });

        revalidatePath('/shipping');
        return { success: true, data: serializeShipments([shipment])[0] };
    } catch (error: unknown) {
        await logError('shipping.createShipment', error);
        const msg = error instanceof Error && error.message.includes('Unique')
            ? `Shipment number "${data.shipmentNo?.trim()}" already exists`
            : 'Failed to create shipment. Please try again.';
        return { success: false, error: msg };
    }
}

export async function confirmArrival(id: number) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        await prisma.$transaction(async (tx) => {
            const shipment = await tx.shipment.findUnique({
                where: { id },
                include: {
                    packages: {
                        include: { items: { include: { item: true } } }
                    }
                }
            });

            if (!shipment) throw new Error('Shipment not found');
            if (['Delivered', 'Completed'].includes(shipment.status)) {
                throw new Error('Shipment already marked as delivered.');
            }

            // Only deduct stock for Outbound shipments
            if (shipment.type === 'Outbound') {
                if (!shipment.fromWarehouseId) {
                    throw new Error('A source warehouse must be defined on the shipment before deducting stock.');
                }

                const allPkgItems = shipment.packages.flatMap(pkg => pkg.items);

                // Pre-flight check: aggregate required quantity per itemId across all packages
                const requiredByItem = new Map<number, { qty: number; sku: string }>();
                for (const pItem of allPkgItems) {
                    const prev = requiredByItem.get(pItem.itemId);
                    requiredByItem.set(pItem.itemId, {
                        qty: (prev?.qty ?? 0) + Number(pItem.quantity),
                        sku: pItem.item.sku
                    });
                }

                for (const [itemId, req] of requiredByItem.entries()) {
                    const stock = await tx.itemStock.findUnique({
                        where: { itemId_warehouseId: { itemId, warehouseId: shipment.fromWarehouseId } }
                    });
                    const available = Number(stock?.quantity ?? 0);
                    if (available < req.qty) {
                        throw new Error(`Insufficient stock for "${req.sku}" in the selected source warehouse. Required: ${req.qty}, Available: ${available}`);
                    }
                }

                for (const pkg of shipment.packages) {
                    for (const pItem of pkg.items) {
                        await tx.itemStock.update({
                            where: { itemId_warehouseId: { itemId: pItem.itemId, warehouseId: shipment.fromWarehouseId } },
                            data: { quantity: { decrement: pItem.quantity } }
                        });

                        // Deduct overall item currentStock (and allocatedStock if linked to SO)
                        const currentItem = await tx.item.findUnique({ where: { id: pItem.itemId }, select: { version: true, currentStock: true, allocatedStock: true, sku: true } });
                        if (!currentItem) throw new Error('Item not found');
                        if (Number(currentItem.currentStock) < Number(pItem.quantity)) {
                            throw new Error(`Insufficient stock for "${currentItem.sku}". Required: ${pItem.quantity}, Available: ${currentItem.currentStock}`);
                        }

                        const newAllocated = Math.max(0, Number(currentItem.allocatedStock) - Number(pItem.quantity));
                        const occResult = await tx.item.updateMany({
                            where: { id: pItem.itemId, version: currentItem.version },
                            data: { 
                                currentStock: { decrement: pItem.quantity }, 
                                ...(shipment.soId && { allocatedStock: newAllocated }),
                                version: { increment: 1 } 
                            }
                        });
                        if (occResult.count === 0) throw new Error('Concurrency conflict — please try again.');

                        // Mark serial as Sold
                        if (pItem.serializedItemId) {
                            await tx.serializedItem.update({
                                where: { id: pItem.serializedItemId },
                                data: { status: 'Sold', soldAt: new Date() }
                            });
                        }

                        // Mark SalesLine as Shipped (if linked to SO)
                        if (shipment.soId) {
                            const sLine = await tx.salesLine.findFirst({
                                where: { soId: shipment.soId, itemId: pItem.itemId }
                            });
                            if (sLine) {
                                await tx.salesLine.update({
                                    where: { id: sLine.id },
                                    data: { shipped: { increment: pItem.quantity } }
                                });
                            }
                        }
                    }
                }
            }

            await tx.shipment.update({
                where: { id },
                data: { status: 'Delivered', receiveDate: new Date() }
            });
        });

        revalidatePath('/shipping');
        revalidatePath('/inventory');
        revalidatePath('/sales');
        return { success: true };
    } catch (error) {
        await logError('shipping.confirmArrival', error);
        const msg = error instanceof Error ? error.message : 'Failed to confirm arrival. Please try again.';
        return { success: false, error: msg };
    }
}

export async function updateShipmentStatus(id: number, status: string) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        const p = parseSchema(UpdateShipmentStatusSchema, { id, status });
        if (!p.success) return { success: false, error: p.error };

        await prisma.$transaction(async (tx) => {
            const shipment = await tx.shipment.findUnique({
                where: { id },
                include: {
                    packages: {
                        include: { items: { include: { item: true } } }
                    }
                }
            });

            if (!shipment) throw new Error('Shipment not found');

            const isShipping = ['Draft', 'Packed'].includes(shipment.status) && ['Shipped', 'Delivered', 'Completed'].includes(status);

            if (shipment.type === 'Outbound' && isShipping) {
                if (!shipment.fromWarehouseId) {
                    throw new Error('A source warehouse must be defined on the shipment before deducting stock.');
                }

                const allPkgItems = shipment.packages.flatMap(pkg => pkg.items);

                // Pre-flight check: aggregate required quantity per itemId across all packages
                const requiredByItem = new Map<number, { qty: number; sku: string }>();
                for (const pItem of allPkgItems) {
                    const prev = requiredByItem.get(pItem.itemId);
                    requiredByItem.set(pItem.itemId, {
                        qty: (prev?.qty ?? 0) + Number(pItem.quantity),
                        sku: pItem.item.sku
                    });
                }

                for (const [itemId, req] of requiredByItem.entries()) {
                    const stock = await tx.itemStock.findUnique({
                        where: { itemId_warehouseId: { itemId, warehouseId: shipment.fromWarehouseId } }
                    });
                    const available = Number(stock?.quantity ?? 0);
                    if (available < req.qty) {
                        throw new Error(`Insufficient stock for "${req.sku}" in the selected source warehouse. Required: ${req.qty}, Available: ${available}`);
                    }
                }

                // Deduct stock and update serial numbers!
                for (const pkg of shipment.packages) {
                    for (const pItem of pkg.items) {
                        // 1. Deduct from fromWarehouseStock
                        await tx.itemStock.update({
                            where: { itemId_warehouseId: { itemId: pItem.itemId, warehouseId: shipment.fromWarehouseId } },
                            data: { quantity: { decrement: pItem.quantity } }
                        });

                        // 2. Deduct overall item currentStock (and allocatedStock)
                        const currentItem = await tx.item.findUnique({ where: { id: pItem.itemId }, select: { version: true, currentStock: true, allocatedStock: true, sku: true } });
                        if (!currentItem) throw new Error('Item not found for concurrency check');

                        if (Number(currentItem.currentStock) < Number(pItem.quantity)) {
                            throw new Error(`Insufficient stock for "${currentItem.sku}". Available: ${currentItem.currentStock}, Needed: ${pItem.quantity}`);
                        }

                        const newAllocated = Math.max(0, Number(currentItem.allocatedStock) - Number(pItem.quantity));
                        const occResult = await tx.item.updateMany({
                            where: { id: pItem.itemId, version: currentItem.version },
                            data: { 
                                currentStock: { decrement: pItem.quantity }, 
                                ...(shipment.soId && { allocatedStock: newAllocated }),
                                version: { increment: 1 } 
                            }
                        });
                        if (occResult.count === 0) throw new Error('Concurrency conflict: stock was updated simultaneously. Please try again.');

                        // 3. Mark Serial Number as 'Sold'
                        if (pItem.serializedItemId) {
                            await tx.serializedItem.update({
                                where: { id: pItem.serializedItemId },
                                data: { status: 'Sold', soldAt: new Date() }
                            });
                        }

                        // 4. Mark SalesLine as Shipped (if applicable)
                        if (shipment.soId) {
                            const sLine = await tx.salesLine.findFirst({
                                where: { soId: shipment.soId, itemId: pItem.itemId }
                            });
                            if (sLine) {
                                await tx.salesLine.update({
                                    where: { id: sLine.id },
                                    data: { shipped: { increment: pItem.quantity } }
                                });
                            }
                        }
                    }
                }
            }

            await tx.shipment.update({ where: { id }, data: { status } });
        });

        revalidatePath('/shipping');
        revalidatePath('/inventory');
        revalidatePath('/sales');
        return { success: true };
    } catch (error: unknown) {
        await logError('shipping.updateShipmentStatus', error);
        const msg = error instanceof Error ? error.message : 'Failed to update shipment status. Please try again.';
        return { success: false, error: msg };
    }
}

// ─── Warehouse Transfer (fully transactional + version bumps) ─────────────────

export async function completeTransfer(shipmentId: number) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        await prisma.$transaction(async (tx) => {
            const shipment = await tx.shipment.findUnique({
                where: { id: shipmentId },
                include: {
                    packages: {
                        include: {
                            items: { include: { item: { select: { id: true, sku: true } } } }
                        }
                    }
                }
            });

            if (!shipment) throw new Error('Shipment not found');
            if (shipment.type !== 'Transfer') throw new Error('This shipment is not a warehouse transfer');
            if (shipment.status === 'Completed') throw new Error('Transfer has already been completed');
            if (!shipment.fromWarehouseId || !shipment.toWarehouseId) {
                throw new Error('Transfer is missing source or destination warehouse');
            }

            const allPkgItems = shipment.packages.flatMap(pkg => pkg.items);
            const uniqueItemIds = Array.from(new Set(allPkgItems.map(p => p.itemId)));

            if (uniqueItemIds.length > 0) {
                // Batch-fetch all relevant source stocks in a single query
                const sourceStocks = await tx.itemStock.findMany({
                    where: {
                        warehouseId: shipment.fromWarehouseId,
                        itemId: { in: uniqueItemIds }
                    }
                });
                const stockMap = new Map(sourceStocks.map(s => [s.itemId, Number(s.quantity)]));

                // ── Pre-flight: aggregate required quantity per itemId across ALL boxes before checking stock ──
                const requiredByItem = new Map<number, { totalRequired: number; sku: string }>();
                for (const pItem of allPkgItems) {
                    const prev = requiredByItem.get(pItem.itemId);
                    requiredByItem.set(pItem.itemId, {
                        totalRequired: (prev?.totalRequired ?? 0) + Number(pItem.quantity),
                        sku: pItem.item?.sku ?? `Item #${pItem.itemId}`
                    });
                }

                for (const [itemId, req] of requiredByItem.entries()) {
                    const available = stockMap.get(itemId) ?? 0;
                    if (available < req.totalRequired) {
                        throw new Error(
                            `Insufficient stock for "${req.sku}" in source warehouse. Available: ${available}, Total Required across all boxes: ${req.totalRequired}`
                        );
                    }
                }

                // ── Now apply all stock movements (all checks passed) ──
                for (const pItem of allPkgItems) {
                    // Deduct from source warehouse
                    await tx.itemStock.update({
                        where: {
                            itemId_warehouseId: {
                                itemId: pItem.itemId,
                                warehouseId: shipment.fromWarehouseId!
                            }
                        },
                        data: { quantity: { decrement: pItem.quantity } }
                    });

                    // Add to destination warehouse
                    await tx.itemStock.upsert({
                        where: {
                            itemId_warehouseId: {
                                itemId: pItem.itemId,
                                warehouseId: shipment.toWarehouseId!
                            }
                        },
                        update: { quantity: { increment: pItem.quantity } },
                        create: {
                            itemId: pItem.itemId,
                            warehouseId: shipment.toWarehouseId!,
                            quantity: pItem.quantity
                        }
                    });
                }

                // Sync global currentStock to sum of warehouse stocks + bump item version once per unique item
                for (const itemId of uniqueItemIds) {
                    const allStocks = await tx.itemStock.findMany({ where: { itemId } });
                    const totalStock = allStocks.reduce((sum, s) => sum + Number(s.quantity), 0);

                    const currentItem = await tx.item.findUnique({ where: { id: itemId }, select: { version: true } });
                    if (!currentItem) throw new Error('Item not found for concurrency check');
                    const occResult = await tx.item.updateMany({
                        where: { id: itemId, version: currentItem.version },
                        data: { currentStock: totalStock, version: { increment: 1 } }
                    });
                    if (occResult.count === 0) throw new Error('Concurrency conflict: item was updated simultaneously. Please try again.');
                }
            }

            // Mark shipment complete
            await tx.shipment.update({
                where: { id: shipmentId },
                data: { status: 'Completed', receiveDate: new Date() }
            });
        });

        revalidatePath('/shipping');
        revalidatePath('/inventory');
        return { success: true };
    } catch (error: unknown) {
        await logError('shipping.completeTransfer', error);
        const msg = error instanceof Error ? error.message : 'Transfer failed. Please try again.';
        return { success: false, error: msg };
    }
}

export async function deleteShipment(id: number) {
    try {
        const session = await getSession();
        if (session?.user?.role !== 'Admin') return { success: false, error: 'Unauthorized — Admin only' };

        // Prevent deletion of completed shipments
        const shipment = await prisma.shipment.findUnique({ where: { id }, select: { status: true } });
        if (shipment?.status === 'Completed') {
            return { success: false, error: 'Completed shipments cannot be deleted. Contact your system administrator.' };
        }

        await prisma.shipment.delete({ where: { id } });
        revalidatePath('/shipping');
        return { success: true };
    } catch (error) {
        await logError('shipping.deleteShipment', error);
        return { success: false, error: 'Failed to delete shipment. Please try again.' };
    }
}

export async function bulkDeleteShipments(ids: number[]) {
    try {
        const session = await getSession();
        if (session?.user?.role !== 'Admin') return { success: false, error: 'Unauthorized — Admin only' };

        // Prevent deletion of completed shipments
        const completed = await prisma.shipment.count({
            where: { id: { in: ids }, status: 'Completed' }
        });
        if (completed > 0) {
            return { success: false, error: `${completed} completed shipment(s) cannot be deleted.` };
        }

        await prisma.shipment.deleteMany({ where: { id: { in: ids } } });
        revalidatePath('/shipping');
        return { success: true };
    } catch (error) {
        await logError('shipping.bulkDeleteShipments', error);
        return { success: false, error: 'Failed to delete shipments. Please try again.' };
    }
}

// ─── Packages ─────────────────────────────────────────────────────────────────

export async function createPackage(shipmentId: number, type: string = 'Box') {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        const validTypes = ['Box', 'Pallet', 'Envelope', 'Tube', 'Other'];
        const safeType = validTypes.includes(type) ? type : 'Box';

        const pkg = await prisma.package.create({ data: { shipmentId, type: safeType } });
        revalidatePath('/shipping');
        return { success: true, data: { ...pkg, items: [] } };
    } catch (error) {
        await logError('shipping.createPackage', error);
        return { success: false, error: 'Failed to add package. Please try again.' };
    }
}

export async function deletePackage(id: number) {
    try {
        const session = await getSession();
        if (session?.user?.role !== 'Admin') return { success: false, error: 'Unauthorized — Admin only' };

        await prisma.package.delete({ where: { id } });
        revalidatePath('/shipping');
        return { success: true };
    } catch (error) {
        await logError('shipping.deletePackage', error);
        return { success: false, error: 'Failed to delete package. Please try again.' };
    }
}

// ─── Package Items ────────────────────────────────────────────────────────────

export async function addItemToPackage(
    packageId: number,
    itemId: number,
    quantity: number,
    serializedItemId?: number
) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        if (quantity <= 0) return { success: false, error: 'Quantity must be positive' };

        const item = await prisma.packageItem.create({
            data: {
                packageId,
                itemId,
                quantity,
                serializedItemId: serializedItemId ?? null
            }
        });
        revalidatePath('/shipping');
        return { success: true, data: { ...item, quantity: Number(item.quantity) } };
    } catch (error) {
        await logError('shipping.addItemToPackage', error);
        return { success: false, error: 'Failed to add item to package. Please try again.' };
    }
}

export async function addItemsToPackage(
    packageId: number,
    items: { itemId: number, quantity: number, serializedItemId?: number }[]
) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        await prisma.packageItem.createMany({
            data: items.map(i => ({
                packageId,
                itemId: i.itemId,
                quantity: i.quantity,
                serializedItemId: i.serializedItemId ?? null
            }))
        });

        revalidatePath('/shipping');
        
        const pkg = await prisma.package.findUnique({
            where: { id: packageId },
            include: {
                items: {
                    orderBy: { id: 'asc' },
                    include: {
                        item: {
                            select: {
                                id: true,
                                sku: true,
                                name: true,
                                isSerialized: true,
                                uom: true
                            }
                        },
                        serializedItem: {
                            select: {
                                id: true,
                                sn: true,
                                status: true
                            }
                        }
                    }
                }
            }
        });
        
        const serializedPkg = pkg ? {
            ...pkg,
            items: pkg.items.map(pItem => ({
                ...pItem,
                quantity: Number(pItem.quantity)
            }))
        } : null;

        return { success: true, data: serializedPkg };
    } catch (error) {
        await logError('shipping.addItemsToPackage', error);
        return { success: false, error: 'Failed to add items to package. Please try again.' };
    }
}

export async function removeItemFromPackage(id: number) {
    try {
        const session = await getSession();
        if (session?.user?.role !== 'Admin') return { success: false, error: 'Unauthorized — Admin only' };

        await prisma.packageItem.delete({ where: { id } });
        revalidatePath('/shipping');
        return { success: true };
    } catch (error) {
        await logError('shipping.removeItemFromPackage', error);
        return { success: false, error: 'Failed to remove item. Please try again.' };
    }
}

// ─── Import from Excel ────────────────────────────────────────────────────────
export async function validateExcelTransferRows(shipmentId: number, rows: { box: string, sku: string, quantity: number }[]) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        const shipment = await prisma.shipment.findUnique({ where: { id: shipmentId } });
        if (!shipment) return { success: false, error: 'Shipment not found' };

        // Get unique SKUs
        const skus = Array.from(new Set(rows.map(r => (r.sku || '').toString().trim()))).filter(Boolean);

        // Fetch all matching items and all their stocks to provide better errors
        const items = await prisma.item.findMany({
            where: { sku: { in: skus } },
            include: {
                stocks: {
                    include: { warehouse: true }
                }
            }
        });

        const itemMap = new Map();
        for (const i of items) {
            const lowerSku = i.sku.toLowerCase();
            if (!itemMap.has(lowerSku)) {
                itemMap.set(lowerSku, i);
            } else {
                // If duplicate SKUs exist, prioritize the one that actually has stock in the source warehouse
                const existing = itemMap.get(lowerSku);
                const existingStock = existing.stocks?.find((s: any) => s.warehouseId === shipment.fromWarehouseId)?.quantity || 0;
                const newStock = i.stocks?.find((s: any) => s.warehouseId === shipment.fromWarehouseId)?.quantity || 0;
                
                if (Number(newStock) > Number(existingStock)) {
                    itemMap.set(lowerSku, i);
                }
            }
        }

        // Pre-calculate cumulative quantities per SKU and detect summary rows (like Box "-")
        const hasNumberedBoxesForSku = new Set<string>();
        for (const r of rows) {
            const s = (r.sku || '').toString().trim().toLowerCase();
            const b = (r.box || 'Box 1').toString().trim();
            if (s && b !== '-' && !/^(total|sum|סה"כ|סיכום)$/i.test(b)) {
                hasNumberedBoxesForSku.add(s);
            }
        }

        const cumulativeRequiredBySku = new Map<string, number>();

        const validatedRows = rows.map((row, idx) => {
            const sku = (row.sku || '').toString().trim().toLowerCase();
            const box = (row.box || 'Box 1').toString().trim();
            const qty = Number(row.quantity);

            const result = {
                originalRow: idx + 1,
                box,
                sku: row.sku,
                quantity: qty,
                valid: true,
                itemName: '',
                error: ''
            };

            if (!sku) {
                result.valid = false;
                result.error = 'Missing SKU';
                return result;
            }

            if (isNaN(qty) || qty <= 0) {
                result.valid = false;
                result.error = 'Invalid quantity';
                return result;
            }

            // Guard against summary rows in Excel (e.g., Box = "-" or "Total") when numbered boxes exist for the same SKU
            if ((box === '-' || /^(total|sum|סה"כ|סיכום)$/i.test(box)) && hasNumberedBoxesForSku.has(sku)) {
                result.valid = false;
                result.error = 'Summary row ("-") ignored because individual boxes exist for this SKU';
                return result;
            }

            const item = itemMap.get(sku);
            if (!item) {
                result.valid = false;
                result.error = 'SKU not found in system';
                return result;
            }

            result.itemName = item.name;

            const prevCumulative = cumulativeRequiredBySku.get(sku) ?? 0;
            const newCumulative = prevCumulative + qty;
            cumulativeRequiredBySku.set(sku, newCumulative);

            // Check cumulative stock across all rows in this Excel if it's a transfer
            if (shipment.type === 'Transfer' && shipment.fromWarehouseId) {
                const sourceStockRecord = item.stocks?.find((s: any) => s.warehouseId === shipment.fromWarehouseId);
                const stock = sourceStockRecord?.quantity ? Number(sourceStockRecord.quantity) : 0;
                
                if (stock < newCumulative) {
                    result.valid = false;
                    const calculatedTotalStock = item.stocks?.reduce((sum: number, s: any) => sum + (Number(s.quantity) || 0), 0) || 0;
                    
                    if (calculatedTotalStock >= newCumulative) {
                        const otherLocations = item.stocks
                            ?.filter((s: any) => Number(s.quantity) > 0 && s.warehouseId !== shipment.fromWarehouseId)
                            .map((s: any) => `${s.warehouse?.name}: ${Number(s.quantity)}`)
                            .join(', ');
                            
                        if (otherLocations) {
                            result.error = `Stock is in a different warehouse! (Available here: ${stock}, Cumulative needed: ${newCumulative}, found ${otherLocations})`;
                        } else {
                            result.error = `Insufficient stock in this warehouse (Available: ${stock}, Cumulative needed: ${newCumulative}, Global Total: ${calculatedTotalStock})`;
                        }
                    } else {
                        result.error = prevCumulative > 0
                            ? `Insufficient stock for cumulative quantity across boxes (Available: ${stock}, Cumulative needed: ${newCumulative})`
                            : `Insufficient stock (Available: ${stock}, Needed: ${qty})`;
                    }
                }
            }

            return result;
        });

        return { success: true, data: validatedRows };
    } catch (error) {
        await logError('shipping.validateExcelTransferRows', error);
        return { success: false, error: 'Failed to validate Excel. Please try again.' };
    }
}

export async function importExcelToShipment(shipmentId: number, rows: { box: string, sku: string, quantity: number }[]) {
    try {
        const session = await getSession();
        if (!session?.user) return { success: false, error: 'Unauthorized' };

        if (!rows || rows.length === 0) return { success: false, error: 'No data to import' };

        const shipment = await prisma.shipment.findUnique({ where: { id: shipmentId } });
        if (!shipment) return { success: false, error: 'Shipment not found' };

        // Get unique SKUs
        const skus = Array.from(new Set(rows.map(r => r.sku.trim())));

        // Fetch all matching items and their stocks
        const items = await prisma.item.findMany({
            where: { sku: { in: skus } },
            include: {
                stocks: {
                    include: { warehouse: true }
                }
            }
        });

        const skuToItemId = new Map();
        for (const i of items) {
            const lowerSku = i.sku.toLowerCase();
            if (!skuToItemId.has(lowerSku)) {
                skuToItemId.set(lowerSku, i.id);
            } else {
                // If duplicate SKUs exist, prioritize the one that actually has stock in the source warehouse
                const existingStockQty = items.find(x => x.id === skuToItemId.get(lowerSku))?.stocks?.find((s: any) => s.warehouseId === shipment.fromWarehouseId)?.quantity || 0;
                const newStockQty = i.stocks?.find((s: any) => s.warehouseId === shipment.fromWarehouseId)?.quantity || 0;
                
                if (Number(newStockQty) > Number(existingStockQty)) {
                    skuToItemId.set(lowerSku, i.id);
                }
            }
        }

        // Group rows by box
        const boxMap = new Map<string, typeof rows>();
        for (const row of rows) {
            const b = (row.box || 'Default Box').toString().trim();
            if (!boxMap.has(b)) boxMap.set(b, []);
            boxMap.get(b)!.push(row);
        }

        const errors: string[] = [];

        await prisma.$transaction(async (tx) => {
            for (const [boxName, boxRows] of boxMap.entries()) {
                // Create package for this box, storing the Excel box number/name in trackingNo
                const pkg = await tx.package.create({
                    data: {
                        shipmentId,
                        type: 'Box',
                        trackingNo: boxName,
                    }
                });

                const itemsToInsert: { packageId: number; itemId: number; quantity: number }[] = [];

                for (const row of boxRows) {
                    const sku = row.sku.trim().toLowerCase();
                    const itemId = skuToItemId.get(sku);

                    if (!itemId) {
                        errors.push(`SKU not found: ${row.sku}`);
                        continue;
                    }

                    if (row.quantity <= 0) {
                        errors.push(`Invalid quantity for SKU ${row.sku}`);
                        continue;
                    }

                    itemsToInsert.push({
                        packageId: pkg.id,
                        itemId,
                        quantity: row.quantity
                    });
                }

                if (itemsToInsert.length > 0) {
                    await tx.packageItem.createMany({
                        data: itemsToInsert
                    });
                }
            }
        });

        revalidatePath('/shipping');
        if (errors.length > 0) {
            return { success: true, message: `Imported with some errors: ${errors.join(', ')}` };
        }
        return { success: true };
    } catch (error) {
        await logError('shipping.importExcelToShipment', error);
        return { success: false, error: 'Failed to import Excel. Please try again.' };
    }
}
