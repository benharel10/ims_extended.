'use client'

import React, { useState } from 'react';
import { BarChart3, Boxes, Factory, Truck } from 'lucide-react';
import { DateRange, PeriodPicker, Preset, presetRange } from './ui';
import { CustomersTab, ProductsTab, ProfitLossTab } from './tabs/Financial';
import { PurchaseOrdersTab, QualityTab, SuppliersTab } from './tabs/Purchasing';
import { AbcAgingTab, ProductionTab, RunwayTab, ValuationTab } from './tabs/Inventory';

type TabDef = { id: string; label: string; usesRange: boolean; render: (r: DateRange) => React.ReactNode };
type GroupDef = { id: string; label: string; icon: React.ReactNode; tabs: TabDef[] };

const GROUPS: GroupDef[] = [
    {
        id: 'finance', label: 'Financial', icon: <BarChart3 size={16} />, tabs: [
            { id: 'pnl', label: 'Profit & Loss', usesRange: true, render: r => <ProfitLossTab range={r} /> },
            { id: 'customers', label: 'By customer', usesRange: true, render: r => <CustomersTab range={r} /> },
            { id: 'products', label: 'By product', usesRange: true, render: r => <ProductsTab range={r} /> }
        ]
    },
    {
        id: 'inventory', label: 'Inventory', icon: <Boxes size={16} />, tabs: [
            { id: 'runway', label: 'Stockout runway', usesRange: false, render: () => <RunwayTab /> },
            { id: 'abc', label: 'ABC & dead stock', usesRange: true, render: r => <AbcAgingTab range={r} /> },
            { id: 'valuation', label: 'Valuation & warehouses', usesRange: false, render: () => <ValuationTab /> }
        ]
    },
    {
        id: 'purchasing', label: 'Purchasing & Quality', icon: <Truck size={16} />, tabs: [
            { id: 'suppliers', label: 'Supplier performance', usesRange: true, render: r => <SuppliersTab range={r} /> },
            { id: 'quality', label: 'Quality control', usesRange: true, render: r => <QualityTab range={r} /> },
            { id: 'pos', label: 'PO tracking', usesRange: true, render: r => <PurchaseOrdersTab range={r} /> }
        ]
    },
    {
        id: 'operations', label: 'Operations', icon: <Factory size={16} />, tabs: [
            { id: 'production', label: 'Production', usesRange: true, render: r => <ProductionTab range={r} /> }
        ]
    }
];

export default function ReportsPage() {
    const [groupId, setGroupId] = useState('finance');
    const [tabByGroup, setTabByGroup] = useState<Record<string, string>>({});
    const [preset, setPreset] = useState<Preset>('Year to date');
    const [range, setRange] = useState<DateRange>(() => presetRange('Year to date'));

    const group = GROUPS.find(g => g.id === groupId) ?? GROUPS[0];
    const tab = group.tabs.find(t => t.id === tabByGroup[group.id]) ?? group.tabs[0];

    return (
        <div className="animate-fade-in">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: '1rem', marginBottom: '1rem' }}>
                <div>
                    <h1>Reports & Analytics</h1>
                    <p style={{ color: 'var(--text-muted)' }}>Financial, inventory, supplier and quality reports. Every table can be sorted, searched and exported to Excel.</p>
                </div>
                {tab.usesRange && <PeriodPicker preset={preset} range={range} onChange={(p, r) => { setPreset(p); setRange(r); }} />}
            </div>

            <div style={{ display: 'flex', gap: '0.25rem', borderBottom: '1px solid var(--border-color)', marginBottom: '0.85rem', overflowX: 'auto' }}>
                {GROUPS.map(g => (
                    <button key={g.id} className={`report-group ${g.id === group.id ? 'active' : ''}`} onClick={() => setGroupId(g.id)}>
                        {g.icon}{g.label}
                    </button>
                ))}
            </div>
            {group.tabs.length > 1 && (
                <div className="report-tabs" style={{ marginBottom: '1.25rem' }}>
                    {group.tabs.map(t => (
                        <button key={t.id} className={`report-tab ${t.id === tab.id ? 'active' : ''}`} onClick={() => setTabByGroup(s => ({ ...s, [group.id]: t.id }))}>
                            {t.label}
                        </button>
                    ))}
                </div>
            )}

            <div key={`${group.id}:${tab.id}`}>{tab.render(range)}</div>
        </div>
    );
}
