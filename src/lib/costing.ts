import { Prisma, PrismaClient } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * Unit cost of every item, the way the Production screen derives it:
 * an item with an active BOM costs the sum of its components (cost × qty, recursively through
 * sub-assemblies); an item without a BOM (or whose BOM sums to 0) uses its own `Item.cost`.
 * Deleted items are included so that old sales still find a cost.
 */
export async function buildCostMap(db: Db): Promise<Map<number, number>> {
    const [items, boms] = await Promise.all([
        db.item.findMany({ select: { id: true, cost: true } }),
        db.bOM.findMany({
            where: { deletedAt: null, parent: { deletedAt: null } },
            select: { parentId: true, childId: true, quantity: true }
        })
    ]);

    const ownCost = new Map(items.map(i => [i.id, Number(i.cost) || 0]));
    const children = new Map<number, { childId: number; qty: number }[]>();
    for (const b of boms) {
        const list = children.get(b.parentId) ?? [];
        list.push({ childId: b.childId, qty: Number(b.quantity) });
        children.set(b.parentId, list);
    }

    const result = new Map<number, number>();
    const visiting = new Set<number>();

    const resolve = (id: number): number => {
        const cached = result.get(id);
        if (cached !== undefined) return cached;
        const own = ownCost.get(id) ?? 0;
        const lines = children.get(id);
        if (!lines || lines.length === 0 || visiting.has(id)) return own; // no BOM, or a cycle guard

        visiting.add(id);
        let sum = 0;
        for (const l of lines) sum += resolve(l.childId) * l.qty;
        visiting.delete(id);

        const cost = sum > 0 ? sum : own;
        result.set(id, cost);
        return cost;
    };

    for (const id of ownCost.keys()) result.set(id, resolve(id));
    return result;
}
