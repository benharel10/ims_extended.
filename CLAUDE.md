# KSW Inventory (ims_extended)

Inventory / light-ERP system for KS Waves: items & BOMs, multi-warehouse stock, production runs,
purchasing (with iCount webhook import), sales orders, shipping/transfers, quality inspections,
finance and reports. UI is English, dark theme.

## Stack
- Next.js 16 (App Router) + React 19, TypeScript, Server Actions (no REST API except the iCount webhook)
- Prisma 5 on PostgreSQL (Neon in production), deployed on Vercel
- Auth: custom JWT (`jose`) in an httpOnly `session` cookie, bcrypt passwords, login rate limit via Upstash Redis (in-memory fallback)
- Zod for input validation, `exceljs` / `xlsx` for Excel import/export, `recharts` for charts, `lucide-react` icons

## Commands
- `npm run dev` – dev server on :3000
- `npx tsc --noEmit` – typecheck (currently passes; run after every change)
- `npm run lint` – ESLint (currently ~280 pre-existing issues, mostly `no-explicit-any`; don't add new ones)
- `npm run build` – **WARNING:** runs `prisma db push --accept-data-loss` against whatever `DATABASE_URL` points to. Never run it locally against production.
- There is no automated test suite.

## Environment variables
`DATABASE_URL`, `JWT_SECRET` (required in prod), `ICOUNT_WEBHOOK_SECRET`, optional `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`. `.env*` is gitignored – never commit secrets.

## Layout
- `src/app/<module>/page.tsx` – large client pages (`'use client'`), one per module: inventory, production, purchasing (+ `[id]`, `receive`, `mapper`), sales, shipping, quality, finance, reports, settings/users, login
- `src/app/<module>/actions.ts` – the module's server actions (all business logic lives here)
- `src/app/actions.ts` – dashboard stats / recent activity; `src/app/auth/actions.ts` – login/logout
- `src/app/api/webhooks/icount/route.ts` – iCount webhook: creates POs from iCount `doctype=po` documents, maps SKUs via `ExternalMapping`, unmapped lines land in `/purchasing/mapper`
- `src/lib/` – `auth.ts` (session), `prisma.ts` (singleton client), `schemas.ts` (Zod + `parseSchema`), `errorLogger.ts` (`logError` → `SystemError` table, sanitized), `rateLimiter.ts`, `icount.ts` (**mock** – invoice creation is simulated)
- `src/components/` – `SystemProvider` (user context + `showAlert` / `showConfirm`), `Sidebar`, `BottomNav` (mobile), `AppHeader`
- `src/middleware.ts` – redirects to `/login` when there is no `session` cookie; refreshes the cookie
- `prisma/schema.prisma` – source of truth for the data model
- Root-level `*.ts` / `*.mjs` files, `scripts/` and `scratch/` are one-off maintenance/debug scripts that connect to whatever DB `DATABASE_URL` points to (often production). Don't run them without explicit permission. Root `*.txt` files are old command output.

## Domain model (key points)
- **Stock is stored twice:** per-warehouse `ItemStock.quantity` and the aggregate `Item.currentStock`. Every stock change must update both in the same `prisma.$transaction`, and `currentStock` should equal the sum of the item's `ItemStock` rows. `reconcile-stock.ts` / `check-stock-sync.ts` exist because they have drifted before.
- `Item.allocatedStock` = quantity reserved by Confirmed sales orders (`SalesOrder.isAllocated`).
- Stock must never go negative – check availability before deducting (pre-flight check, then write).
- Quantities are `Decimal(20,8)` (fractional quantities and UOM supported). Convert with `Number(...)` before arithmetic and before returning to client components (Decimal is not serializable). `cost` / `price` / `unitCost` are `Float`.
- `Item.type`: `Raw`, `Raw Material`, `Assembly`, `Product`. Assemblies/products have a `BOM` (parent → child with quantity); circular BOMs are blocked (`wouldCreateCycle` in inventory actions).
- Production (`runProduction`): consumes BOM components from the selected warehouse and adds the parent to the same warehouse; serialized items require one serial number per unit (`SerializedItem`).
- Soft delete: `Item.deletedAt` and `BOM.deletedAt`. Always filter `deletedAt: null` in queries.
- Optimistic concurrency: `Item.version`. Update items with `updateMany({ where: { id, version }, data: { ..., version: { increment: 1 } } })` and throw on `count === 0`.
- Statuses are plain strings. PO: Draft/Sent/Partial/Completed/Cancelled; SO: Draft/Confirmed/Shipped/Completed/Cancelled (see `schemas.ts`). Shipment `type`: Outbound/Transfer.
- Audit trail: `SystemLog` (via `logAudit` helpers); technical errors: `SystemError` (via `logError`).

## Roles
`Admin`, `Manager`, `Warehouse` (default). Only `Admin` is actually special: it is required for deletes and some edits, and non-admins don't see Finance, Reports and Sales in the nav. `Manager` currently behaves like `Warehouse`. The session is re-read from the DB on each `getSession()` call, so role changes take effect immediately. Login is restricted to `@ks-waves.com` emails (plus `admin@ksw.com`).

## Server action conventions (follow these in new code)
```ts
export async function doThing(...) {
  try {
    const session = await getSession();
    if (!session?.user) return { success: false, error: 'Unauthorized' };
    // if needed: if (session.user.role !== 'Admin') return { success: false, error: 'Unauthorized — Admin only' };
    const p = parseSchema(SomeSchema, input); if (!p.success) return { success: false, error: p.error };
    await prisma.$transaction(async (tx) => { /* validate, then write */ });
    await logAudit(session.user.id, 'ACTION', 'Entity', id, details);
    revalidatePath('/module');
    return { success: true };
  } catch (error) {
    await logError('module.doThing', error);
    return { success: false, error: error instanceof Error ? error.message : 'Friendly message' };
  }
}
```
- Every exported server action is a public endpoint: **always** check the session server-side. Hiding a button in the UI is not authorization.
- Return `{ success, error?, data?, warning? }`; never throw to the client. Show results with `useSystem().showAlert`.
- Import the shared client from `@/lib/prisma` (don't create a `new PrismaClient()` in app code).

## UI conventions
- Styling: global CSS variables in `src/app/globals.css` (`--bg-card`, `--primary`, `--text-muted`, …) plus utility classes (`badge`, `btn`, …) and a lot of inline `style={{}}`. No Tailwind. Reuse the existing variables.
- Must work on mobile and iPad (`BottomNav`, responsive sidebar).
- Use `showConfirm` before destructive actions.

## Schema changes
`prisma/migrations/` exists, but production is actually synced with `prisma db push` during the Vercel build. When changing `schema.prisma`, prefer additive changes (new nullable/defaulted columns); renaming or removing columns will drop data on deploy.
