import { NextResponse } from 'next/server';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

/** Payload keys that may hold the expected delivery date, in order of preference. */
const DUE_DATE_KEYS = ['delivery_date', 'delivery_time', 'due_date', 'duedate', 'supply_date', 'supplydate', 'expected_date', 'date_due'];

function findDueDateKey(payload: Record<string, unknown>): string | null {
    for (const key of DUE_DATE_KEYS) {
        if (payload[key] !== undefined && payload[key] !== null && payload[key] !== '') return key;
    }
    // Fallback: any other field whose name mentions due / delivery / supply
    const candidate = Object.keys(payload).find(k => /due|deliver|supply/i.test(k) && payload[k] !== '' && payload[k] !== null);
    return candidate ?? null;
}

/**
 * Parses the date formats iCount documents may use: ISO (2026-12-25), Israeli day-first
 * (25/12/2026, 25.12.2026, 25-12-2026) and compact (20261225). Returns null when it isn't a date.
 */
function parseICountDate(value: unknown): Date | null {
    if (value === undefined || value === null || value === '') return null;
    const str = String(value).trim();

    const dayFirst = str.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/);
    if (dayFirst) {
        const [, d, m, y] = dayFirst;
        const year = y.length === 2 ? 2000 + Number(y) : Number(y);
        const dt = new Date(Date.UTC(year, Number(m) - 1, Number(d)));
        return isNaN(dt.getTime()) ? null : dt;
    }

    const compact = str.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (compact) {
        const [, y, m, d] = compact;
        const dt = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
        return isNaN(dt.getTime()) ? null : dt;
    }

    // A bare number is a count of days, not a date
    if (/^\d+$/.test(str)) return null;

    const dt = new Date(str);
    return isNaN(dt.getTime()) ? null : dt;
}

export async function POST(req: Request) {
    let payload: any = {};
    let rawPayload = '';

    try {
        // Security Verification: validate request using ICOUNT_WEBHOOK_SECRET
        const expectedSecret = process.env.ICOUNT_WEBHOOK_SECRET;
        if (!expectedSecret) {
            console.error('ICOUNT_WEBHOOK_SECRET is not configured on the server.');
            return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
        }

        // Parse Payload
        const contentType = req.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
            payload = await req.json();
            rawPayload = JSON.stringify(payload);
        } else if (contentType.includes('application/x-www-form-urlencoded')) {
            const formData = await req.formData();
            formData.forEach((value, key) => { payload[key] = value; });
            rawPayload = JSON.stringify(payload);
        } else {
            return NextResponse.json({ error: 'Unsupported Media Type' }, { status: 415 });
        }

        // Token checks
        const urlParams = new URL(req.url).searchParams;
        const receivedSecret = urlParams.get('secret') || 
                               req.headers.get('x-icount-secret') || 
                               req.headers.get('x-icount-signature') || 
                               payload.secret || 
                               payload.token;
                               
        if (receivedSecret !== expectedSecret) {
            console.warn('Webhook unauthorized: secret mismatch');
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        // Filter Logic:
        // Inside the route, verify the payload: if (req.body.doctype !== "po") { return res.sendStatus(200); }.
        if (payload.doctype !== 'po') {
            return NextResponse.json({ message: 'OK' }, { status: 200 }); 
        }

        // Data Translation (Mapping):
        // doc_id (from iCount) ➔ order_number (in our DB conceptually mapped to poNumber)
        // client_name ➔ vendor_name (mapped to supplier)
        // total_amount ➔ total_cost
        const order_number = String(payload.docnum || payload.doc_id); // docnum prioritized as per user request
        const vendor_name = payload.client_name;
        const total_cost = Number(payload.total_amount) || 0;
        
        const docDate = parseICountDate(payload.doc_date);
        let lead_time_days = 0;
        let dueDate: Date | null = null;
        const dueDateKey = findDueDateKey(payload);
        const rawDeliveryDate = dueDateKey ? payload[dueDateKey] : undefined;
        if (rawDeliveryDate !== undefined && rawDeliveryDate !== null && rawDeliveryDate !== '') {
            const dt = parseICountDate(rawDeliveryDate);
            if (dt) {
                dueDate = dt;
                const diffTime = dt.getTime() - new Date().getTime();
                lead_time_days = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
            } else {
                // Some documents send a number of days instead of a date
                lead_time_days = Number(rawDeliveryDate) || 0;
            }
        }

        // items_array ➔ Loop through and map item_sku to our sku, and item_quantity to our quantity
        let items_array = payload.items;
        if (typeof items_array === 'string') {
            try { items_array = JSON.parse(items_array); } catch(e) { items_array = []; }
        }
        if (!Array.isArray(items_array)) {
            items_array = [];
        }

        if (!order_number || !vendor_name) {
             throw new Error("Missing required mapping fields (doc_id, client_name). Payload: " + rawPayload);
        }

        let hasUnidentifiedSku = false;
        const lineData: any[] = [];

        for (const item of items_array) {
            const item_sku = item.makat || item.sku || item.item_code || item.item_name || item.description;
            const item_quantity = Number(item.quantity) || 1;
            const unit_cost = Number(item.unit_price || item.price) || 0;

            if (item_sku) {
                // First check external mappings table
                const mapping = await prisma.externalMapping.findFirst({
                    where: { externalSku: String(item_sku), source: 'iCount' },
                    include: { item: true }
                });

                if (mapping) {
                    // Match found in mapping table -> auto map it!
                    lineData.push({
                        quantity: item_quantity,
                        unitCost: mapping.item.cost > 0 ? mapping.item.cost : unit_cost,
                        isAutoMapped: true,
                        internalItemId: mapping.internalItemId,
                        item: { connect: { id: mapping.internalItemId } }
                    });
                } else {
                    // Fallback to strict DB search by our internal SKU
                    const dbItem = await prisma.item.findUnique({ where: { sku: String(item_sku) } });
                    if (dbItem) {
                        // SKU exists directly -> proper linkage
                        lineData.push({
                            quantity: item_quantity,
                            unitCost: dbItem.cost > 0 ? dbItem.cost : unit_cost,
                            internalItemId: dbItem.id,
                            item: { connect: { id: dbItem.id } }
                        });
                    } else {
                        // Unidentified SKU
                        hasUnidentifiedSku = true;
                        lineData.push({
                            quantity: item_quantity,
                            unitCost: unit_cost,
                            newItemName: String(item.item_name || item_sku), 
                            newItemSku: String(item_sku)
                        });
                    }
                }
            } else {
                hasUnidentifiedSku = true;
                lineData.push({
                    quantity: item_quantity,
                    unitCost: unit_cost,
                    newItemName: item.item_name || 'Unknown Item'
                });
            }
        }

        // Database Action (Upsert)
        // Ensure the entire process is wrapped in a SQL Transaction to maintain data integrity.
        const finalStatus = hasUnidentifiedSku ? 'Pending SKU Mapping' : 'Synced';
        
        await prisma.$transaction(async (tx) => {
             // If the doc_id already exists, update the record
             const existingPo = await tx.purchaseOrder.findUnique({ 
                 where: { poNumber: order_number },
                 include: { lines: true }
             });

             if (existingPo) {
                 // Calculate leadTimeDays relative to the original createdAt to keep the Due Date correct
                 let updatedLeadTime = lead_time_days;
                 if (dueDate) {
                     const diffTime = dueDate.getTime() - new Date(existingPo.createdAt).getTime();
                     updatedLeadTime = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
                 }

                 // Preserve already-received quantities per line (match by internalItemId, or newItemSku, or newItemName)
                 const usedOldLineIds = new Set<number>();
                 const mergedLines = lineData.map((ld) => {
                     const { internalItemId, ...prismaLine } = ld;
                     let matchedOldLine = existingPo.lines.find(ol =>
                         !usedOldLineIds.has(ol.id) &&
                         ((internalItemId && ol.itemId === internalItemId) ||
                          (prismaLine.newItemSku && ol.newItemSku === prismaLine.newItemSku) ||
                          (prismaLine.newItemName && ol.newItemName === prismaLine.newItemName))
                     );
                     if (matchedOldLine) {
                         usedOldLineIds.add(matchedOldLine.id);
                     }
                     const preservedReceived = matchedOldLine ? Number(matchedOldLine.received) : 0;
                     return {
                         ...prismaLine,
                         received: preservedReceived
                     };
                 });

                 // Also preserve any existing line that had received > 0 even if removed from the new webhook payload
                 for (const ol of existingPo.lines) {
                     if (!usedOldLineIds.has(ol.id) && Number(ol.received) > 0) {
                         mergedLines.push({
                             quantity: Number(ol.quantity),
                             received: Number(ol.received),
                             unitCost: ol.unitCost,
                             isAutoMapped: ol.isAutoMapped,
                             ...(ol.itemId ? { item: { connect: { id: ol.itemId } } } : {
                                 newItemName: ol.newItemName,
                                 newItemSku: ol.newItemSku
                             })
                         });
                     }
                 }

                 const anyReceived = mergedLines.some(l => Number(l.received) > 0);
                 const allReceived = mergedLines.length > 0 && mergedLines.every(l => Number(l.received) >= Number(l.quantity));
                 let computedStatus = finalStatus;
                 if (hasUnidentifiedSku) {
                     computedStatus = 'Pending SKU Mapping';
                 } else if (allReceived && anyReceived) {
                     computedStatus = 'Completed';
                 } else if (anyReceived) {
                     computedStatus = 'Partial';
                 }

                 await tx.purchaseOrder.update({
                     where: { id: existingPo.id },
                     data: {
                         supplier: vendor_name,
                         totalCost: total_cost,
                         leadTimeDays: updatedLeadTime,
                         orderDate: docDate,
                         dueDate: dueDate,
                         status: computedStatus,
                         pendingManualMapping: hasUnidentifiedSku,
                         deliveredAt: computedStatus === 'Completed' ? (existingPo.deliveredAt ?? new Date()) : null,
                         lines: {
                             deleteMany: {}, // Replace lines while preserving received quantities
                             create: mergedLines
                         }
                     }
                 });
             } else {
                 const cleanNewLines = lineData.map(({ internalItemId, ...rest }) => rest);
                 // If not, create a new PO entry
                 await tx.purchaseOrder.create({
                     data: {
                          poNumber: order_number,
                          supplier: vendor_name,
                          totalCost: total_cost,
                          leadTimeDays: lead_time_days,
                          orderDate: docDate,
                          dueDate: dueDate,
                          status: finalStatus,
                          pendingManualMapping: hasUnidentifiedSku,
                         lines: {
                             create: cleanNewLines
                         }
                     }
                 });
             }
        });

        // Diagnostic trail: which fields arrived and which one (if any) was used as the due date.
        // Visible to admins under Finance › iCount sync logs.
        try {
            await prisma.iCountSyncLog.create({
                data: {
                    entityType: 'PurchaseOrder',
                    entityId: 0,
                    action: 'Webhook',
                    status: dueDate ? 'Success' : 'NoDueDate',
                    message: `PO ${order_number}: due date ${dueDate ? `${dueDate.toISOString().slice(0, 10)} (from "${dueDateKey}")` : `not found (raw: ${JSON.stringify(rawDeliveryDate ?? null)})`}. Fields: ${Object.keys(payload).filter(k => k !== 'secret' && k !== 'token').join(', ')}`
                }
            });
        } catch { /* never fail the webhook because of logging */ }

        // Response: Return res.sendStatus(200) only after the data has been successfully committed to Neon.
        return NextResponse.json({ message: 'OK' }, { status: 200 });

    } catch (error: any) {
        console.error('Webhook processing error:', error);
        // Error logging fallback
        try {
            await prisma.webhookError.create({
                data: {
                    payload: rawPayload || 'Error parsing payload',
                    error: error.message || String(error),
                    source: 'iCount'
                }
            });
        } catch (_) {} // Ignore logging errors here
        
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
