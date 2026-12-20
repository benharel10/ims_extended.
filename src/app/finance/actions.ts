'use server'

import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { logError } from '@/lib/errorLogger';
import { DateRange, loadContext, financialOverview } from '@/lib/reporting';

// ─── iCount Sync Logs ─────────────────────────────────────────────────────────

export async function getSyncLogs() {
    try {
        const session = await getSession();
        if (session?.user?.role !== 'Admin') return { success: false, error: 'Unauthorized — Admin only' };

        const logs = await prisma.iCountSyncLog.findMany({
            orderBy: { timestamp: 'desc' },
            take: 50
        });
        return { success: true, data: logs };
    } catch (error) {
        await logError('finance.getSyncLogs', error);
        return { success: false, error: 'Failed to fetch sync logs. Please try again.' };
    }
}

// ─── Finance dashboard ────────────────────────────────────────────────────────

/** KPIs, monthly revenue/COGS/profit, top customers/products, inventory value and open commitments for a period. */
export async function getFinanceDashboard(range?: DateRange) {
    try {
        const session = await getSession();
        if (session?.user?.role !== 'Admin') return { success: false, error: 'Unauthorized — Admin only' };
        return { success: true, data: financialOverview(await loadContext(), range) };
    } catch (error) {
        await logError('finance.getFinanceDashboard', error);
        return { success: false, error: 'Failed to load the finance dashboard. Please try again.' };
    }
}
