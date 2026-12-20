/**
 * Supplier names on POs are free text (typed manually or copied from iCount), so one supplier can appear under
 * several spellings. Reports group them under one canonical name. Add new spellings to SUPPLIER_ALIASES
 * (key: the spelling in UPPER CASE with single spaces, value: the name to show).
 */
const SUPPLIER_ALIASES: Record<string, string> = {
    'PEI GENESIS': 'PEI GENESIS ISRAEL LTD',
    'PEI GENESIS ISRAELLTD': 'PEI GENESIS ISRAEL LTD',
    'BEST': 'Best Technology Circuit Co., Ltd',
    'DEWOZ': 'Kunshan DEWOZ Precision Machinery Co., Ltd',
    'MOUSER': 'Mouser Electronics, Inc.',
    'OBT': 'OBT Global',
    'OHAD': 'אוהד שביט שירותי תכנון ופיתוח',
    'SS-WHITE': 'S.S. White Technologies Inc.',
};

/** Trims and collapses whitespace, then maps known aliases to one canonical supplier name. */
export function canonicalSupplier(raw: string | null | undefined): string {
    const clean = (raw ?? '').replace(/\s+/g, ' ').trim();
    if (!clean) return 'Unknown';
    return SUPPLIER_ALIASES[clean.toUpperCase()] ?? clean;
}
