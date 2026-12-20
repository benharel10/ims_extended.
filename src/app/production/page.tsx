'use client'
import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { PackageCheck, ScanLine, History, Settings, Play, Plus, Trash2, Save, Edit2, Upload, Download, ArrowRightLeft, AlertTriangle, CheckCircle2 } from 'lucide-react';
import * as XLSX from 'xlsx';
import { getAssemblyParents, getComponentOptions, getBOM, saveBOM, runProduction, getProductionRuns, updateProductionRun, deleteProductionRun, bulkDeleteProductionRuns, getWarehouses, exportBOMExcel, getProductionAvailability, addComponentStock } from './actions';
import { createItem, deleteItem, updateItemCost, transferItemStock } from '../inventory/actions';
import { useSystem } from '@/components/SystemProvider';


const round = (n: number) => Math.round(n * 1e8) / 1e8;

export default function ProductionPage() {
    const { user, showAlert, showConfirm } = useSystem();
    const isAdmin = user?.role === 'Admin';
    const [activeTab, setActiveTab] = useState<'define' | 'run'>('define');

    // Data Lists
    const [parents, setParents] = useState<any[]>([]);
    const [components, setComponents] = useState<any[]>([]);
    const [warehouses, setWarehouses] = useState<any[]>([]);
    const [expandedRows, setExpandedRows] = useState<number[]>([]);

    const toggleRow = (id: number) => setExpandedRows(prev => prev.includes(id) ? prev.filter(r => r !== id) : [...prev, id]);

    // --- Define Assembly State ---
    const [selectedParentId, setSelectedParentId] = useState<string>('');
    const [bomLines, setBomLines] = useState<{ childId: string, quantity: number }[]>([]);
    const [bomSearch, setBomSearch] = useState<string[]>([]); // Per-row search filter
    const [isLoadingBOM, setIsLoadingBOM] = useState(false);
    const [isExportingBOM, setIsExportingBOM] = useState(false);
    const importBomRef = useRef<HTMLInputElement>(null);

    // Cost & Price State
    const [parentCost, setParentCost] = useState<number>(0);
    const [parentPrice, setParentPrice] = useState<number>(0);
    const [calculatedCost, setCalculatedCost] = useState<number>(0);

    // --- Run Production State ---
    const [runParentId, setRunParentId] = useState<string>('');
    const [runQuantity, setRunQuantity] = useState<number>(1);
    const [serialNumbers, setSerialNumbers] = useState<string>(''); // Comma separated
    const [runStatus, setRunStatus] = useState<'idle' | 'success' | 'error'>('idle');
    const [runMessage, setRunMessage] = useState('');
    const [productionRuns, setProductionRuns] = useState<any[]>([]);

    const [runToWarehouseId, setRunToWarehouseId] = useState<string>('');

    // --- Component availability for the planned run ---
    type AvailabilityRow = {
        itemId: number; sku: string; name: string; uom: string; missing: boolean; hasBom: boolean;
        qtyPerUnit: number; required: number; available: number; shortage: number;
        elsewhere: { warehouseId: number; name: string; quantity: number }[];
    };
    const [availability, setAvailability] = useState<AvailabilityRow[] | null>(null);
    const [availabilityError, setAvailabilityError] = useState('');
    const [availabilityLoading, setAvailabilityLoading] = useState(false);
    const [availabilityTick, setAvailabilityTick] = useState(0);
    const [transferringKey, setTransferringKey] = useState<string | null>(null);

    // --- Edit Run State ---
    const [editingRunId, setEditingRunId] = useState<number | null>(null);
    const [editRunQty, setEditRunQty] = useState<number>(0);

    // --- Create Parent State ---
    const [isCreatingParent, setIsCreatingParent] = useState(false);
    const [newParent, setNewParent] = useState({ sku: '', name: '' });

    // --- Edit Component Cost State ---
    const [editingCostId, setEditingCostId] = useState<string | null>(null);
    const [editCostValue, setEditCostValue] = useState<number>(0);

    // --- Selection State ---
    const [selectedRunIds, setSelectedRunIds] = useState<Set<number>>(new Set());

    function toggleSelectRun(id: number) {
        const next = new Set(selectedRunIds);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        setSelectedRunIds(next);
    }

    function toggleSelectAllRuns() {
        if (selectedRunIds.size === productionRuns.length) {
            setSelectedRunIds(new Set());
        } else {
            setSelectedRunIds(new Set(productionRuns.map(r => r.id)));
        }
    }

    async function handleDeleteRun(id: number) {
        showConfirm('Are you sure you want to delete this production run? Deleting it will return the BOM components back to warehouse stock and deduct the finished product from inventory.', async () => {
            const res = await deleteProductionRun(id);
            if (res.success) {
                loadData();
                showAlert('Production run deleted and stock returned to warehouse', 'success');
            } else {
                showAlert(res.error || 'Failed to delete run', 'error');
            }
        });
    }

    async function handleBulkDeleteRuns() {
        showConfirm(`Delete ${selectedRunIds.size} production run(s)? Deleting them will return the BOM components back to warehouse stock and deduct the finished products from inventory.`, async () => {
            const res = await bulkDeleteProductionRuns(Array.from(selectedRunIds));
            if (res.success) {
                setSelectedRunIds(new Set());
                loadData();
                showAlert('Production runs deleted and stock returned to warehouse', 'success');
            } else {
                showAlert(res.error || 'Failed to delete records', 'error');
            }
        });
    }

    async function handleUpdateCost(id: number) {
        if (editCostValue < 0) {
            showAlert('Cost cannot be negative', 'warning');
            return;
        }

        const res = await updateItemCost(id, editCostValue);
        if (res.success) {
            setEditingCostId(null);
            loadData(); // Refresh component/parent lists to reflect new cost
            showAlert('Cost updated', 'success');
        } else {
            showAlert(res.error || 'Failed to update cost', 'error');
        }
    }

    async function handleDeleteParent() {
        if (!selectedParentId) return;

        showConfirm('Are you sure you want to delete this product? This will also remove its assembly structure (BOM).', async () => {
            const res = await deleteItem(parseInt(selectedParentId));

            if (res.success) {
                showAlert('Product deleted successfully', 'success');
                setSelectedParentId('');
                setBomLines([]);
                loadData(); // Refresh list
            } else {
                showAlert(res.error || 'Failed to delete product', 'error');
            }
        });
    }

    async function handleCreateParent() {
        if (!newParent.sku || !newParent.name) {
            showAlert('Please enter SKU and Name', 'warning');
            return;
        }

        const res = await createItem({
            sku: newParent.sku,
            name: newParent.name,
            type: 'Product', // Default to Product for assembly parents
            cost: 0,
            price: 0,
            minStock: 0
        });

        if (res.success && res.data) {
            showAlert('Product created!', 'success');
            setNewParent({ sku: '', name: '' });
            setIsCreatingParent(false);
            loadData(); // Reload lists
            setSelectedParentId(String(res.data.id)); // Auto-select new item
        } else {
            showAlert(res.error || 'Failed to create product', 'error');
        }
    }

    useEffect(() => {
        loadData();
    }, []);

    useEffect(() => {
        if (selectedParentId) {
            loadParentBOM(parseInt(selectedParentId));
            // Find parent to set initial cost/price
            const p = parents.find(x => x.id === parseInt(selectedParentId));
            if (p) {
                setParentCost(p.cost || 0);
                setParentPrice(p.price || 0);
            }
        } else {
            setBomLines([]);
            setParentCost(0);
            setParentPrice(0);
        }
    }, [selectedParentId, parents]);

    // Recalculate component cost whenever BOM lines or components change
    useEffect(() => {
        let total = 0;
        bomLines.forEach(line => {
            if (line.childId) {
                const comp = components.find(c => c.id === parseInt(line.childId));
                if (comp) {
                    total += (comp.cost || 0) * line.quantity;
                }
            }
        });
        setCalculatedCost(total);
    }, [bomLines, components]);

    async function loadData() {
        const [pRes, cRes, runRes, whRes] = await Promise.all([
            getAssemblyParents(),
            getComponentOptions(),
            getProductionRuns(),
            getWarehouses()
        ]);
        if (pRes.success) setParents(pRes.data || []);
        if (cRes.success) setComponents(cRes.data || []);
        if (runRes.success) setProductionRuns(runRes.data || []);
        if (whRes.success) {
            setWarehouses(whRes.data || []);
            if (whRes.data && whRes.data.length > 0) {
                // Pre-select defaults if we have them
                setRunToWarehouseId(String(whRes.data[0].id));
            }
        }
    }

    // Re-check component availability whenever the planned run changes (debounced)
    useEffect(() => {
        const parentId = parseInt(runParentId);
        const warehouseId = parseInt(runToWarehouseId);
        let cancelled = false;
        const timer = setTimeout(async () => {
            if (!parentId || !warehouseId || !(runQuantity > 0)) {
                setAvailability(null);
                setAvailabilityError('');
                return;
            }
            setAvailabilityLoading(true);
            const res = await getProductionAvailability(parentId, runQuantity, warehouseId);
            if (cancelled) return;
            setAvailabilityLoading(false);
            if (res.success) {
                setAvailability((res.data || []) as AvailabilityRow[]);
                setAvailabilityError('');
            } else {
                setAvailability(null);
                setAvailabilityError(res.error || 'Failed to check availability');
            }
        }, 300);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [runParentId, runQuantity, runToWarehouseId, availabilityTick]);

    const shortRows = (availability || []).filter(r => r.shortage > 0 || r.missing);
    const canRun = !!availability && availability.length > 0 && shortRows.length === 0 && !availabilityLoading;

    function handleTransferShortage(row: AvailabilityRow, source: { warehouseId: number; name: string; quantity: number }) {
        const toWarehouseId = parseInt(runToWarehouseId);
        const toName = warehouses.find(w => w.id === toWarehouseId)?.name || 'the production warehouse';
        const qty = Math.min(row.shortage, source.quantity);
        showConfirm(`Transfer ${qty} ${row.uom} of ${row.sku} from ${source.name} to ${toName}?`, async () => {
            const key = `${row.itemId}-${source.warehouseId}`;
            setTransferringKey(key);
            const res = await transferItemStock(row.itemId, source.warehouseId, toWarehouseId, qty);
            setTransferringKey(null);
            if (res.success) {
                showAlert(`Transferred ${qty} ${row.uom} of ${row.sku} to ${toName}`, 'success');
                setAvailabilityTick(t => t + 1);
            } else {
                showAlert(res.error || 'Transfer failed', 'error');
            }
        });
    }

    function handleAddShortage(row: AvailabilityRow) {
        const warehouseId = parseInt(runToWarehouseId);
        const whName = warehouses.find(w => w.id === warehouseId)?.name || 'the production warehouse';
        showConfirm(`Add ${row.shortage} ${row.uom} of ${row.sku} to ${whName}? This increases stock without a purchase or transfer.`, async () => {
            const key = `${row.itemId}-add`;
            setTransferringKey(key);
            const res = await addComponentStock(row.itemId, warehouseId, row.shortage);
            setTransferringKey(null);
            if (res.success) {
                showAlert(`Added ${row.shortage} ${row.uom} of ${row.sku} to ${whName}`, 'success');
                setAvailabilityTick(t => t + 1);
            } else {
                showAlert(res.error || 'Failed to add stock', 'error');
            }
        });
    }

    async function loadParentBOM(id: number) {
        setIsLoadingBOM(true);
        const res = await getBOM(id);
        if (res.success && res.data) {
            setBomLines(res.data.map(line => ({
                childId: String(line.childId),
                quantity: Number(line.quantity)
            })));
        } else {
            setBomLines([]);
        }
        setIsLoadingBOM(false);
    }

    // --- Define Handlers ---

    const addBomLine = () => {
        setBomLines([...bomLines, { childId: '', quantity: 1 }]);
        setBomSearch([...bomSearch, '']);
    };

    const updateBomLine = (index: number, field: 'childId' | 'quantity', value: any) => {
        const newLines = [...bomLines];
        newLines[index] = { ...newLines[index], [field]: value };
        setBomLines(newLines);
    };

    const removeBomLine = (index: number) => {
        setBomLines(bomLines.filter((_, i) => i !== index));
        setBomSearch(bomSearch.filter((_, i) => i !== index));
    };

    const handleImportBom = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = async (evt) => {
            try {
                const bstr = evt.target?.result;
                const wb = XLSX.read(bstr, { type: 'binary' });
                const wsname = wb.SheetNames[0];
                const ws = wb.Sheets[wsname];
                
                // Read sheet as a 2D array of rows and columns
                const data = XLSX.utils.sheet_to_json(ws, { header: 1 }) as any[][];

                const newLines: { childId: string, quantity: number }[] = [];
                const newSearches: string[] = [];
                const missingSkus: string[] = [];

                let skuColIndex = -1;
                let qtyColIndex = -1;
                let nameColIndex = -1;

                for (let r = 0; r < data.length; r++) {
                    const row = data[r];
                    if (!row || row.length === 0) continue;

                    // Detect if this row is a header row (e.g. contains SKU or P/N:)
                    const isHeaderRow = row.some(cell => {
                        const val = String(cell || '').trim().toUpperCase();
                        return val === 'SKU' || val === 'P/N:';
                    });

                    if (isHeaderRow) {
                        // Map the column indices based on this header row
                        skuColIndex = row.findIndex(cell => {
                            const val = String(cell || '').trim().toUpperCase();
                            return val === 'SKU' || val === 'P/N:';
                        });
                        qtyColIndex = row.findIndex(cell => {
                            const val = String(cell || '').trim().toUpperCase();
                            return val.startsWith('QTY') || val === 'QUANTITY';
                        });
                        nameColIndex = row.findIndex(cell => {
                            const val = String(cell || '').trim().toUpperCase();
                            return val === 'NAME' || val === 'DESCRIPTION:';
                        });
                        continue; // Skip the header row itself
                    }

                    // If we have mapped columns, attempt to parse the data row
                    if (skuColIndex !== -1 && qtyColIndex !== -1) {
                        const rawSku = row[skuColIndex];
                        const rawQty = row[qtyColIndex];
                        const rawName = nameColIndex !== -1 ? row[nameColIndex] : '';

                        const sku = String(rawSku || '').trim();
                        const itemName = String(rawName || '').trim();
                        let qty = typeof rawQty === 'string' ? parseFloat(rawQty) : Number(rawQty);

                        if (!sku && !itemName) continue; // Empty row or metadata row

                        // If SKU is actually a header value (e.g. "P/N:"), skip
                        if (sku.toUpperCase() === 'P/N:' || sku.toUpperCase() === 'SKU') continue;

                        if (isNaN(qty) || qty <= 0) qty = 1;

                        // Match component by SKU first, then by exact Item Name
                        const comp = components.find(c => 
                            (sku && c.sku.toLowerCase() === sku.toLowerCase()) || 
                            (itemName && c.name.toLowerCase() === itemName.toLowerCase())
                        );

                        if (comp) {
                            newLines.push({ childId: String(comp.id), quantity: qty });
                            newSearches.push('');
                        } else if (sku || itemName) {
                            missingSkus.push(sku || itemName);
                        }
                    }
                }

                if (missingSkus.length > 0) {
                    showAlert(`Error: The following items are unknown. Please add them before importing: ${missingSkus.join(', ')}`, 'error');
                } else if (newLines.length === 0) {
                    showAlert('No valid items found in the Excel sheet.', 'warning');
                } else {
                    setBomLines(prev => [...prev, ...newLines]);
                    setBomSearch(prev => [...prev, ...newSearches]);
                    showAlert('BOM imported successfully', 'success');
                }
            } catch (err) {
                console.error(err);
                showAlert('Failed to parse file', 'error');
            }
            if (importBomRef.current) importBomRef.current.value = '';
        };
        reader.readAsBinaryString(file);
    };

    async function handleExportBOM() {
        if (!selectedParentId) return;
        setIsExportingBOM(true);
        try {
            const res = await exportBOMExcel(parseInt(selectedParentId));
            if (!res.success || !res.data) {
                showAlert(res.error || 'Failed to export BOM structure', 'error');
                return;
            }

            const { base64, fileName } = res.data;

            // Convert base64 to binary and download
            const byteCharacters = atob(base64);
            const byteNumbers = new Array(byteCharacters.length);
            for (let i = 0; i < byteCharacters.length; i++) {
                byteNumbers[i] = byteCharacters.charCodeAt(i);
            }
            const byteArray = new Uint8Array(byteNumbers);
            const blob = new Blob([byteArray], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
            
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = fileName;
            a.click();
            window.URL.revokeObjectURL(url);

            showAlert('BOM Excel downloaded!', 'success');
        } catch (error: any) {
            showAlert('Failed to export BOM: ' + (error?.message || error), 'error');
        } finally {
            setIsExportingBOM(false);
        }
    }

    async function handleSaveBOM() {
        if (!selectedParentId) {
            showAlert('Please select a parent item.', 'warning');
            return;
        }

        // Validation
        const validLines = bomLines.filter(l => l.childId && l.quantity > 0);
        if (validLines.length === 0) {
            showAlert('Please add at least one component.', 'warning');
            return;
        }

        const res = await saveBOM(
            parseInt(selectedParentId),
            validLines.map(l => ({
                childId: parseInt(l.childId),
                quantity: l.quantity
            })),
            { cost: parentCost, price: parentPrice }
        );

        if (res.success) {
            showAlert('Assembly structure & pricing saved successfully!', 'success');
            loadData(); // Refresh parents to update costs in dropdown/state
        } else {
            showAlert(res.error || 'Failed to save.', 'error');
        }
    }

    // --- Run Handlers ---

    async function handleRunProduction() {
        if (!runParentId) {
            showAlert('Please select a product to assemble.', 'warning');
            return;
        }
        if (runQuantity <= 0) {
            showAlert('Quantity must be greater than 0.', 'warning');
            return;
        }

        showConfirm(`Confirm production of ${runQuantity} units? This will deduct component stock.`, async () => {
            const snList = serialNumbers.split(',').map(s => s.trim()).filter(Boolean);
            const parent = parents.find(p => String(p.id) === runParentId);

            if (parent?.isSerialized && snList.length !== runQuantity) {
                showAlert(`This item is serialized. You must provide exactly ${runQuantity} serial numbers.`, 'warning');
                return;
            }

            if (!runToWarehouseId) {
                showAlert('Please select a Destination warehouse.', 'warning');
                return;
            }

            setRunStatus('idle');
            setRunMessage('');

            const res = await runProduction(parseInt(runParentId), runQuantity, snList, parseInt(runToWarehouseId));

            if (res.success) {
                setRunStatus('success');
                setRunMessage('Production complete! Stock updated.');
                setRunQuantity(1);
                setSerialNumbers('');
                setAvailabilityTick(t => t + 1);
            } else {
                setRunStatus('error');
                setRunMessage(res.error || 'Production failed.');
            }
        });
    }

    async function handleUpdateRun(id: number) {
        if (editRunQty <= 0) {
            showAlert('Quantity must be positive', 'warning');
            return;
        }

        const res = await updateProductionRun(id, editRunQty);
        if (res.success) {
            setProductionRuns(prev => prev.map(r => r.id === id ? { ...r, quantity: editRunQty } : r));
            setEditingRunId(null);
            showAlert('Run quantity updated. Stock adjusted automatically.', 'success');
            // Reload parents to see updated stock there too
            const pRes = await getAssemblyParents();
            if (pRes.success) setParents(pRes.data || []);
        } else {
            showAlert(res.error || 'Failed to update run', 'error');
        }
    }

    return (
        <div className="animate-fade-in">
            <div className="flex-header">
                <div>
                    <h1>Production</h1>
                    <p>Define assemblies and run production batches.</p>
                </div>
                <div className="production-tabs" style={{ display: 'flex', gap: '0.5rem', background: 'var(--bg-card)', padding: '0.25rem', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-color)', flexWrap: 'wrap' }}>
                    <button
                        type="button"
                        onClick={() => setActiveTab('define')}
                        className={`btn ${activeTab === 'define' ? 'btn-primary' : 'btn-ghost'}`}
                        style={{ cursor: 'pointer' }}
                    >
                        <Settings size={16} /> Define Assembly
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveTab('run')}
                        className={`btn ${activeTab === 'run' ? 'btn-primary' : 'btn-ghost'}`}
                        style={{ cursor: 'pointer' }}
                    >
                        <Play size={16} /> Run Production
                    </button>
                </div>
            </div>

            {/* --- DEFINE ASSEMBLY TAB --- */}
            {activeTab === 'define' && (
                <div className="card full-width-page" style={{ paddingLeft: 0, paddingRight: 0, borderLeft: 'none', borderRight: 'none', borderRadius: 0 }}>
                    <div style={{ padding: '0 1.5rem' }}>
                        <h3 style={{ marginBottom: '1.5rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <Settings size={20} /> Define Structure (BOM)
                        </h3>

                        <div style={{ marginBottom: '2rem' }}>
                            <label style={{ display: 'block', marginBottom: '0.5rem' }}>Select Product / Assembly (Parent)</label>
                            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                                <select
                                    className="input-group"
                                    style={{ flex: 1, minWidth: '200px', maxWidth: '400px', padding: '0.75rem', background: 'var(--bg-dark)', color: 'white', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-md)' }}
                                    value={selectedParentId}
                                    onChange={(e) => setSelectedParentId(e.target.value)}
                                >
                                    <option value="">-- Select Item --</option>
                                    {parents.map(p => (
                                        <option key={p.id} value={p.id}>{p.sku} - {p.name}</option>
                                    ))}
                                </select>
                                <button
                                    className="btn btn-outline"
                                    onClick={() => setIsCreatingParent(!isCreatingParent)}
                                >
                                    <Plus size={16} /> New Product
                                </button>
                                <button
                                    className="btn btn-outline"
                                    onClick={() => {
                                        if (!selectedParentId) {
                                            showAlert('Please select or create a Product first before importing a BOM.', 'warning');
                                            return;
                                        }
                                        importBomRef.current?.click();
                                    }}
                                >
                                    <Upload size={16} /> Import BOM
                                </button>
                                <input 
                                    type="file" 
                                    ref={importBomRef} 
                                    style={{ display: 'none' }} 
                                    accept=".csv, .xlsx, .xls"
                                    onChange={handleImportBom}
                                />
                                {selectedParentId && (
                                    <button
                                        className="btn btn-outline"
                                        onClick={handleExportBOM}
                                        disabled={isExportingBOM}
                                    >
                                        <Download size={16} /> {isExportingBOM ? 'Exporting...' : 'Export BOM'}
                                    </button>
                                )}
                                {selectedParentId && isAdmin && (
                                    <button
                                        className="btn btn-outline"
                                        onClick={handleDeleteParent}
                                        style={{ borderColor: '#ef4444', color: '#ef4444' }}
                                        title="Delete this Product"
                                    >
                                        <Trash2 size={16} />
                                    </button>
                                )}
                            </div>

                            {isCreatingParent && (
                                <div style={{ marginTop: '1rem', padding: '1rem', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-md)', background: 'var(--bg-dark)' }}>
                                    <h4 style={{ marginBottom: '0.5rem' }}>Create New Product</h4>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', alignItems: 'flex-end' }}>
                                        <div style={{ flex: 1, minWidth: '150px' }}>
                                            <label style={{ fontSize: '0.8rem', display: 'block', marginBottom: '0.25rem' }}>SKU</label>
                                            <input
                                                type="text"
                                                className="input-group"
                                                style={{ width: '100%', padding: '0.5rem', background: 'var(--bg-card)', color: 'white', border: '1px solid var(--border-color)', borderRadius: '4px' }}
                                                value={newParent.sku}
                                                onChange={e => setNewParent({ ...newParent, sku: e.target.value })}
                                            />
                                        </div>
                                        <div style={{ flex: 1, minWidth: '150px' }}>
                                            <label style={{ fontSize: '0.8rem', display: 'block', marginBottom: '0.25rem' }}>Name</label>
                                            <input
                                                type="text"
                                                className="input-group"
                                                style={{ width: '100%', padding: '0.5rem', background: 'var(--bg-card)', color: 'white', border: '1px solid var(--border-color)', borderRadius: '4px' }}
                                                value={newParent.name}
                                                onChange={e => setNewParent({ ...newParent, name: e.target.value })}
                                            />
                                        </div>
                                        <button
                                            className="btn btn-primary"
                                            onClick={handleCreateParent}
                                            style={{ height: '38px' }}
                                        >
                                            Create
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>

                        {selectedParentId && (
                            <div>
                                <h4 style={{ marginBottom: '1rem' }}>Components (Children)</h4>
                                {isLoadingBOM ? (
                                    <p style={{ color: 'var(--text-muted)' }}>Loading existing BOM...</p>
                                ) : (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                        {bomLines.length === 0 && (
                                            <div style={{ padding: '1rem', textAlign: 'center', border: '1px dashed var(--border-color)', borderRadius: 'var(--radius-md)', color: 'var(--text-muted)' }}>
                                                No components defined. Add parts below.
                                            </div>
                                        )}

                                        {bomLines.length > 0 && (
                                            <div className="table-responsive">
                                                <div style={{ minWidth: '600px' }}>
                                                    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(200px, 1fr) 100px 100px 120px 40px', gap: '1rem', marginBottom: '0.5rem', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                                                        <div>Component</div>
                                                        <div>Quantity</div>
                                                        <div>Line Cost</div>
                                                        <div>Unit Cost / Edit</div>
                                                        <div></div>
                                                    </div>

                                                    {bomLines.map((line, index) => {
                                                        const comp = components.find(c => String(c.id) === line.childId);
                                                        const lineCost = comp ? (comp.cost * line.quantity).toFixed(2) : '0.00';
                                                        const search = (bomSearch[index] || '').toLowerCase();
                                                        const filteredComponents = components
                                                            .filter(c => c.id !== parseInt(selectedParentId))
                                                            .filter(c => !search || c.sku.toLowerCase().includes(search) || c.name.toLowerCase().includes(search));

                                                        return (
                                                            <div key={index} style={{ display: 'grid', gridTemplateColumns: 'minmax(200px, 1fr) 100px 100px 120px 40px', gap: '1rem', alignItems: 'center', marginBottom: '0.5rem' }}>
                                                                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                                                                    <input
                                                                        type="text"
                                                                        placeholder="Search SKU or name..."
                                                                        value={bomSearch[index] || ''}
                                                                        onChange={e => {
                                                                            const next = [...bomSearch];
                                                                            next[index] = e.target.value;
                                                                            setBomSearch(next);
                                                                        }}
                                                                        style={{ padding: '0.35rem 0.5rem', background: 'var(--bg-card)', color: 'white', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-md)', fontSize: '0.8rem' }}
                                                                    />
                                                                    <select
                                                                        style={{ width: '100%', padding: '0.5rem', background: 'var(--bg-dark)', color: 'white', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-md)' }}
                                                                        value={line.childId}
                                                                        onChange={(e) => updateBomLine(index, 'childId', e.target.value)}
                                                                    >
                                                                        <option value="">-- Select --</option>
                                                                        {filteredComponents.map(c => (
                                                                            <option key={c.id} value={String(c.id)}>
                                                                                {c.sku} - {c.name} (Stk: {c.currentStock})
                                                                            </option>
                                                                        ))}
                                                                    </select>
                                                                </div>

                                                                <input
                                                                    type="number"
                                                                    placeholder="Qty"
                                                                    min="0"
                                                                    step="any"
                                                                    style={{ width: '100%', padding: '0.5rem', background: 'var(--bg-dark)', color: 'white', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-md)' }}
                                                                    value={line.quantity}
                                                                    onChange={(e) => updateBomLine(index, 'quantity', parseFloat(e.target.value))}
                                                                />

                                                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.9rem' }}>
                                                                    <span style={{ color: 'var(--text-muted)' }}>$</span>
                                                                    {lineCost}
                                                                </div>

                                                                {/* Cost Editing Column */}
                                                                <div>
                                                                    {comp && String(comp.id) === editingCostId ? (
                                                                        <div style={{ display: 'flex', gap: '0.25rem' }}>
                                                                            <input
                                                                                type="number"
                                                                                step="0.01"
                                                                                style={{ width: '60px', padding: '0.25rem', borderRadius: '4px', border: '1px solid var(--border-color)' }}
                                                                                value={editCostValue}
                                                                                onChange={e => setEditCostValue(parseFloat(e.target.value))}
                                                                                autoFocus
                                                                            />
                                                                            <button onClick={() => handleUpdateCost(comp.id)} style={{ color: '#10b981', background: 'none', border: 'none', cursor: 'pointer' }} title="Save"><Save size={16} /></button>
                                                                            <button onClick={() => setEditingCostId(null)} style={{ color: '#ef4444', background: 'none', border: 'none', cursor: 'pointer' }} title="Cancel">✕</button>
                                                                        </div>
                                                                    ) : (
                                                                        <div
                                                                            style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', opacity: 0.8 }}
                                                                            onClick={() => {
                                                                                if (comp) {
                                                                                    setEditingCostId(String(comp.id));
                                                                                    setEditCostValue(comp.cost);
                                                                                }
                                                                            }}
                                                                            title="Click to edit generic item cost"
                                                                        >
                                                                            <span style={{ fontSize: '0.85rem' }}>${comp?.cost.toFixed(2)}/u</span>
                                                                            <Settings size={12} />
                                                                        </div>
                                                                    )}
                                                                </div>

                                                                <button
                                                                    onClick={() => removeBomLine(index)}
                                                                    style={{ color: '#ef4444', background: 'none', border: 'none', cursor: 'pointer', display: 'flex', justifyContent: 'center' }}
                                                                    title="Remove Component"
                                                                >
                                                                    <Trash2 size={18} />
                                                                </button>
                                                            </div>
                                                        )
                                                    })}
                                                </div>
                                            </div>
                                        )}

                                        <div style={{ marginTop: '0.5rem', marginBottom: '2rem' }}>
                                            <button className="btn btn-outline" onClick={addBomLine}>
                                                <Plus size={16} /> Add Component
                                            </button>
                                        </div>

                                        {/* Cost & Price Section */}
                                        <div style={{ background: 'var(--bg-dark)', padding: '1.5rem', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-color)' }}>
                                            <h4 style={{ margin: '0 0 1rem 0' }}>Costing & Pricing</h4>
                                            <div className="grid-cols-3" style={{ alignItems: 'end' }}>

                                                <div>
                                                    <label style={{ display: 'block', fontSize: '0.875rem', color: 'var(--text-muted)', marginBottom: '0.25rem' }}>Sum of Components</label>
                                                    <div style={{ fontSize: '1.25rem', fontWeight: 600 }}>
                                                        ${calculatedCost.toFixed(2)}
                                                    </div>
                                                </div>

                                                <div>
                                                    <label style={{ display: 'block', fontSize: '0.875rem', marginBottom: '0.25rem' }}>Product Cost</label>
                                                    <div style={{ display: 'flex', gap: '0.5rem' }}>
                                                        <input
                                                            type="number"
                                                            step="0.01"
                                                            className="input-group"
                                                            style={{ width: '100%', padding: '0.5rem', background: 'var(--bg-card)', color: 'white', border: '1px solid var(--border-color)', borderRadius: '4px' }}
                                                            value={parentCost}
                                                            onChange={e => setParentCost(parseFloat(e.target.value))}
                                                        />
                                                        <button
                                                            className="btn btn-ghost"
                                                            style={{ padding: '0.5rem', fontSize: '0.8rem' }}
                                                            title="Set from sum"
                                                            onClick={() => setParentCost(calculatedCost)}
                                                        >
                                                            Use Sum
                                                        </button>
                                                    </div>
                                                </div>

                                                <div>
                                                    <label style={{ display: 'block', fontSize: '0.875rem', marginBottom: '0.25rem' }}>Selling Price</label>
                                                    <input
                                                        type="number"
                                                        step="0.01"
                                                        className="input-group"
                                                        style={{ width: '100%', padding: '0.5rem', background: 'var(--bg-card)', color: 'white', border: '1px solid var(--border-color)', borderRadius: '4px' }}
                                                        value={parentPrice}
                                                        onChange={e => setParentPrice(parseFloat(e.target.value))}
                                                    />
                                                </div>
                                            </div>
                                        </div>

                                        <div style={{ marginTop: '2rem', display: 'flex', justifyContent: 'flex-end' }}>
                                            <button className="btn btn-primary" onClick={handleSaveBOM} style={{ padding: '0.75rem 2rem' }}>
                                                <Save size={18} /> Save Structure & Price
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* --- RUN PRODUCTION TAB --- */}
            {activeTab === 'run' && (
                <div className="card full-width-page" style={{ paddingLeft: 0, paddingRight: 0, borderLeft: 'none', borderRight: 'none', borderRadius: 0 }}>
                    <div style={{ padding: '0 1.5rem' }}>
                        <h3 style={{ marginBottom: '1.5rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <Play size={20} /> Execute Assembly
                        </h3>

                        <div className="grid-cols-2" style={{ gap: '2rem' }}>
                            <div>
                                <div style={{ marginBottom: '1.5rem' }}>
                                    <label style={{ display: 'block', marginBottom: '0.5rem' }}>Product to Assemble</label>
                                    <div style={{ display: 'flex', gap: '0.5rem' }}>
                                        <select
                                            className="input-group"
                                            style={{ width: '100%', padding: '0.75rem', background: 'var(--bg-dark)', color: 'white', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-md)' }}
                                            value={runParentId}
                                            onChange={(e) => setRunParentId(e.target.value)}
                                        >
                                            <option value="">-- Select Product --</option>
                                            {parents.map(p => (
                                                <option key={p.id} value={p.id}>{p.sku} - {p.name} (Stock: {p.currentStock})</option>
                                            ))}
                                        </select>
                                        {runParentId && isAdmin && (
                                            <button
                                                className="btn btn-outline"
                                                onClick={async () => {
                                                    showConfirm('Are you sure you want to delete this product? This will also remove its assembly structure (BOM) and production history.', async () => {
                                                        const res = await deleteItem(parseInt(runParentId));
                                                        if (res.success) {
                                                            showAlert('Product deleted successfully', 'success');
                                                            setRunParentId('');
                                                            loadData();
                                                        } else {
                                                            showAlert(res.error || 'Failed to delete product', 'error');
                                                        }
                                                    });
                                                }}
                                                style={{ borderColor: '#ef4444', color: '#ef4444' }}
                                                title="Delete this Product"
                                            >
                                                <Trash2 size={16} />
                                            </button>
                                        )}
                                    </div>
                                </div>

                                <div style={{ marginBottom: '1.5rem' }}>
                                    <label style={{ display: 'block', marginBottom: '0.5rem' }}>Production Warehouse (components are taken from here, the product is added here)</label>
                                    <select
                                        className="input-group"
                                        style={{ width: '100%', padding: '0.75rem', background: 'var(--bg-dark)', color: 'white', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-md)' }}
                                        value={runToWarehouseId}
                                        onChange={(e) => setRunToWarehouseId(e.target.value)}
                                    >
                                        <option value="">-- Select Destination --</option>
                                        {warehouses.map(w => (
                                            <option key={w.id} value={w.id}>{w.name}</option>
                                        ))}
                                    </select>
                                </div>

                                <div style={{ marginBottom: '1.5rem' }}>
                                    <label style={{ display: 'block', marginBottom: '0.5rem' }}>Quantity to Produce</label>
                                    <input
                                        type="number"
                                        className="input-group"
                                        style={{ width: '100%', padding: '0.75rem', background: 'var(--bg-dark)', color: 'white', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-md)' }}
                                        value={runQuantity}
                                        onChange={(e) => setRunQuantity(parseFloat(e.target.value) || 0)}
                                        min="0"
                                        step="any"
                                    />
                                </div>

                                {/* Serial Number Input if Serialized */}
                                {(() => {
                                    const parent = parents.find(p => String(p.id) === runParentId);
                                    if (parent?.isSerialized) {
                                        return (
                                            <div style={{ marginBottom: '1.5rem' }}>
                                                <label style={{ display: 'block', marginBottom: '0.5rem' }}>Serial Numbers (Comma Separated)</label>
                                                <textarea
                                                    className="input-group"
                                                    style={{ width: '100%', padding: '0.75rem', background: 'var(--bg-dark)', color: 'white', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-md)', minHeight: '80px' }}
                                                    value={serialNumbers}
                                                    onChange={(e) => setSerialNumbers(e.target.value)}
                                                    placeholder="SN001, SN002, SN003..."
                                                />
                                                <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
                                                    Entered: {serialNumbers.split(',').map(s => s.trim()).filter(Boolean).length} / Required: {runQuantity}
                                                </p>
                                            </div>
                                        );
                                    }
                                    return null;
                                })()}


                                <button
                                    className="btn btn-primary"
                                    style={{ width: '100%', padding: '1rem', fontSize: '1.1rem', opacity: canRun ? 1 : 0.5, cursor: canRun ? 'pointer' : 'not-allowed' }}
                                    onClick={handleRunProduction}
                                    disabled={!canRun}
                                    title={canRun ? undefined : shortRows.length > 0 ? 'Some components are short in the selected warehouse' : undefined}
                                >
                                    Assemble & Update Stock
                                </button>
                            </div>

                            <div style={{ background: 'var(--bg-dark)', padding: '1.5rem', borderRadius: 'var(--radius-md)' }}>
                                <h4>Info</h4>
                                <p style={{ color: 'var(--text-muted)', marginBottom: '1rem' }}>
                                    Running production will:
                                </p>
                                <ul style={{ paddingLeft: '1.5rem', color: 'var(--text-muted)', lineHeight: '1.6' }}>
                                    <li>Verify sufficient stock for all components.</li>
                                    <li>Deduct component quantities from inventory.</li>
                                    <li>Increase the finished product stock.</li>
                                    <li>Components are taken only from the selected warehouse — move short ones with the buttons below.</li>
                                </ul>

                                {runMessage && (
                                    <div style={{
                                        marginTop: '1.5rem', padding: '1rem', borderRadius: 'var(--radius-md)',
                                        background: runStatus === 'success' ? 'rgba(16, 185, 129, 0.1)' : 'rgba(239, 68, 68, 0.1)',
                                        color: runStatus === 'success' ? '#10b981' : '#ef4444',
                                        border: `1px solid ${runStatus === 'success' ? '#10b981' : '#ef4444'}`
                                    }}>
                                        {runStatus === 'success' ? <PackageCheck size={24} style={{ marginBottom: '0.5rem' }} /> : null}
                                        <div>{runMessage}</div>
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* --- Component availability --- */}
                        {runParentId && runToWarehouseId && runQuantity > 0 && (
                            <div style={{ marginTop: '2rem' }}>
                                <h3 style={{ marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                                    Component Availability
                                    <span style={{ fontSize: '0.85rem', fontWeight: 400, color: 'var(--text-muted)' }}>
                                        for {runQuantity} unit(s) in {warehouses.find(w => String(w.id) === runToWarehouseId)?.name}
                                    </span>
                                    {availabilityLoading && <span style={{ fontSize: '0.85rem', fontWeight: 400, color: 'var(--text-muted)' }}>checking…</span>}
                                </h3>
                                {availabilityError && <div style={{ color: '#ef4444', marginBottom: '0.75rem' }}>{availabilityError}</div>}
                                {availability && availability.length === 0 && (
                                    <div style={{ color: 'var(--text-muted)' }}>This product has no BOM. Define it in the Define Assembly tab first.</div>
                                )}
                                {availability && availability.length > 0 && (
                                    <>
                                        <div style={{
                                            display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem', padding: '0.75rem 1rem',
                                            borderRadius: 'var(--radius-md)',
                                            background: shortRows.length ? 'rgba(239, 68, 68, 0.1)' : 'rgba(16, 185, 129, 0.1)',
                                            color: shortRows.length ? '#ef4444' : '#10b981',
                                            border: `1px solid ${shortRows.length ? '#ef4444' : '#10b981'}`
                                        }}>
                                            {shortRows.length
                                                ? <><AlertTriangle size={18} /> {shortRows.length} of {availability.length} components are short in this warehouse. Move or add them, or change the quantity.</>
                                                : <><CheckCircle2 size={18} /> All {availability.length} components are available.</>}
                                        </div>
                                        <div className="table-responsive">
                                            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
                                                <thead>
                                                    <tr style={{ borderBottom: '1px solid var(--border-color)', textAlign: 'left', color: 'var(--text-muted)' }}>
                                                        <th style={{ padding: '0.6rem' }}>Component</th>
                                                        <th style={{ padding: '0.6rem', textAlign: 'right' }}>Per unit</th>
                                                        <th style={{ padding: '0.6rem', textAlign: 'right' }}>Required</th>
                                                        <th style={{ padding: '0.6rem', textAlign: 'right' }}>In warehouse</th>
                                                        <th style={{ padding: '0.6rem', textAlign: 'right' }}>Short</th>
                                                        <th style={{ padding: '0.6rem' }}>Other warehouses</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {availability.map(row => {
                                                        const short = row.shortage > 0 || row.missing;
                                                        const totalElsewhere = row.elsewhere.reduce((sum, e) => sum + e.quantity, 0);
                                                        return (
                                                            <tr key={row.itemId} style={{ borderBottom: '1px solid var(--border-color)', background: short ? 'rgba(239, 68, 68, 0.06)' : undefined }}>
                                                                <td style={{ padding: '0.6rem' }}>
                                                                    <div style={{ fontWeight: 600 }}>{row.sku}</div>
                                                                    <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{row.name}{row.missing ? ' — item deleted' : ''}</div>
                                                                </td>
                                                                <td style={{ padding: '0.6rem', textAlign: 'right' }}>{row.qtyPerUnit}</td>
                                                                <td style={{ padding: '0.6rem', textAlign: 'right' }}>{row.required}</td>
                                                                <td style={{ padding: '0.6rem', textAlign: 'right' }}>{row.available}</td>
                                                                <td style={{ padding: '0.6rem', textAlign: 'right', fontWeight: 700, color: short ? '#ef4444' : '#10b981' }}>
                                                                    {row.shortage > 0 ? row.shortage : '✓'}
                                                                </td>
                                                                <td style={{ padding: '0.6rem' }}>
                                                                    {row.elsewhere.length === 0 && !(short && !row.missing && !row.hasBom) && <span style={{ color: 'var(--text-muted)' }}>—</span>}
                                                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                                                                        {row.elsewhere.map(src => short && !row.missing ? (
                                                                            <button
                                                                                key={src.warehouseId}
                                                                                className="btn btn-outline"
                                                                                style={{ padding: '0.3rem 0.6rem', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}
                                                                                disabled={transferringKey !== null}
                                                                                onClick={() => handleTransferShortage(row, src)}
                                                                                title={`Move ${Math.min(row.shortage, src.quantity)} from ${src.name}`}
                                                                            >
                                                                                <ArrowRightLeft size={14} />
                                                                                {transferringKey === `${row.itemId}-${src.warehouseId}` ? 'Moving…' : `Move ${Math.min(row.shortage, src.quantity)} from ${src.name}`}
                                                                            </button>
                                                                        ) : (
                                                                            <span key={src.warehouseId} style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{src.name}: {src.quantity}</span>
                                                                        ))}
                                                                        {short && !row.missing && !row.hasBom && (
                                                                            <button
                                                                                className="btn btn-outline"
                                                                                style={{ padding: '0.3rem 0.6rem', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '0.3rem', borderColor: '#f59e0b', color: '#f59e0b' }}
                                                                                disabled={transferringKey !== null}
                                                                                onClick={() => handleAddShortage(row)}
                                                                                title={`Add ${row.shortage} to this warehouse without a transfer (e.g. assemblies built on the line)`}
                                                                            >
                                                                                <Plus size={14} />
                                                                                {transferringKey === `${row.itemId}-add` ? 'Adding…' : `Add ${row.shortage} here`}
                                                                            </button>
                                                                        )}
                                                                    </div>
                                                                    {short && !row.missing && totalElsewhere < row.shortage && (
                                                                        <div style={{ fontSize: '0.8rem', color: '#f59e0b', marginTop: '0.3rem' }}>
                                                                            Not enough stock in other warehouses — {round(row.shortage - totalElsewhere)} still missing after transfers.
                                                                            {row.hasBom ? ' This is an assembly with its own BOM: produce it first (Run Production on it).' : " Use Add if it's built on the line."}
                                                                        </div>
                                                                    )}
                                                                </td>
                                                            </tr>
                                                        );
                                                    })}
                                                </tbody>
                                            </table>
                                        </div>
                                    </>
                                )}
                            </div>
                        )}

                        {/* --- History List --- */}
                        <div style={{ marginTop: '2rem', borderTop: '1px solid var(--border-color)', paddingTop: '2rem' }}>
                            <h3 style={{ marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                <History size={20} /> Recent Production Runs
                            </h3>

                            <div className="table-responsive">
                                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.95rem' }}>
                                    <thead>
                                        <tr style={{ borderBottom: '1px solid var(--border-color)', textAlign: 'left', color: 'var(--text-muted)' }}>
                                            <th style={{ padding: '0.75rem', width: '40px' }}>
                                                <input
                                                    type="checkbox"
                                                    onChange={toggleSelectAllRuns}
                                                    checked={productionRuns.length > 0 && selectedRunIds.size === productionRuns.length}
                                                    style={{ width: '16px', height: '16px', cursor: 'pointer' }}
                                                />
                                            </th>
                                            <th style={{ padding: '0.75rem' }}>ID</th>
                                            <th style={{ padding: '0.75rem' }}>Date</th>
                                            <th style={{ padding: '0.75rem' }}>Product</th>
                                            <th style={{ padding: '0.75rem' }}>Qty Produced</th>
                                            <th style={{ padding: '0.75rem' }}>Status</th>
                                            <th style={{ padding: '0.75rem', textAlign: 'right' }}>
                                                {selectedRunIds.size > 0 && isAdmin && (
                                                    <button
                                                        className="btn btn-sm btn-outline"
                                                        onClick={handleBulkDeleteRuns}
                                                        style={{ color: '#ef4444', borderColor: '#ef4444', padding: '0.25rem 0.5rem' }}
                                                    >
                                                        Delete ({selectedRunIds.size})
                                                    </button>
                                                )}
                                                {selectedRunIds.size === 0 && 'Actions'}
                                            </th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {productionRuns.length === 0 ? (
                                            <tr>
                                                <td colSpan={6} style={{ padding: '1rem', textAlign: 'center', color: 'var(--text-muted)' }}>
                                                    No production history yet.
                                                </td>
                                            </tr>
                                        ) : (
                                            productionRuns.map(run => {
                                                const isExpanded = expandedRows.includes(run.id);
                                                return (
                                                    <tr key={run.id} className={`expandable-row ${isExpanded ? 'expanded' : ''}`} onClick={() => toggleRow(run.id)} style={{ borderBottom: '1px solid var(--border-color)', cursor: 'pointer' }}>
                                                        <td style={{ padding: '0.75rem' }} data-label="Select" onClick={e => e.stopPropagation()}>
                                                            <input
                                                                type="checkbox"
                                                                checked={selectedRunIds.has(run.id)}
                                                                onChange={() => toggleSelectRun(run.id)}
                                                                style={{ width: '16px', height: '16px', cursor: 'pointer' }}
                                                            />
                                                        </td>
                                                        <td style={{ padding: '0.75rem', fontFamily: 'monospace' }}>#{run.id}</td>
                                                        <td style={{ padding: '0.75rem' }}>{new Date(run.createdAt).toLocaleDateString()} {new Date(run.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
                                                        <td style={{ padding: '0.75rem', fontWeight: 500 }}>
                                                            {run.item ? (
                                                                `${run.item.sku} - ${run.item.name}`
                                                            ) : (
                                                                <span style={{ color: '#ef4444', fontStyle: 'italic' }}>
                                                                    Deleted Product (Item #{run.itemId})
                                                                </span>
                                                            )}
                                                            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.25rem', display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
                                                                <span>Produced to {run.toWarehouse?.name || 'Unassigned'}</span>
                                                                {run.salesOrder && (
                                                                    <Link 
                                                                        href={`/sales?id=${run.salesOrderId}`} 
                                                                        onClick={(e) => e.stopPropagation()}
                                                                        style={{ color: 'var(--primary)', textDecoration: 'underline' }}
                                                                    >
                                                                        SO: {run.salesOrder.soNumber}
                                                                    </Link>
                                                                )}
                                                            </div>
                                                        </td>
                                                        <td style={{ padding: '0.75rem' }}>
                                                            {editingRunId === run.id ? (
                                                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                                                    <input
                                                                        type="number"
                                                                        value={editRunQty}
                                                                        onChange={e => setEditRunQty(parseFloat(e.target.value))}
                                                                        style={{ width: '80px', padding: '0.25rem', background: 'var(--bg-card)', border: '1px solid var(--primary)', borderRadius: '4px', color: 'white' }}
                                                                    />
                                                                </div>
                                                            ) : (
                                                                <span style={{ fontSize: '1rem', fontWeight: 600 }}>{run.quantity}</span>
                                                            )}
                                                        </td>
                                                        <td style={{ padding: '0.75rem' }} data-label="Type">
                                                            <span className="badge badge-success" style={{ fontSize: '0.75rem' }}>{run.status}</span>
                                                        </td>
                                                        <td style={{ padding: '0.75rem', textAlign: 'right', display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }} data-label="Actions" onClick={e => e.stopPropagation()}>
                                                            <button
                                                                className="mobile-expand-btn btn btn-sm btn-outline"
                                                                style={{ display: 'none' }}
                                                                onClick={(e) => { e.stopPropagation(); toggleRow(run.id); }}
                                                            >
                                                                {isExpanded ? 'Show Less' : 'Show More'}
                                                            </button>
                                                            {editingRunId === run.id ? (
                                                                <div style={{ display: 'flex', gap: '0.5rem' }}>
                                                                    <button
                                                                        onClick={() => handleUpdateRun(run.id)}
                                                                        className="btn btn-primary"
                                                                        style={{ padding: '0.25rem 0.5rem', fontSize: '0.8rem' }}
                                                                    >
                                                                        Save
                                                                    </button>
                                                                    <button
                                                                        onClick={() => setEditingRunId(null)}
                                                                        className="btn btn-outline"
                                                                        style={{ padding: '0.25rem 0.5rem', fontSize: '0.8rem' }}
                                                                    >
                                                                        Cancel
                                                                    </button>
                                                                </div>
                                                            ) : (
                                                                <>
                                                                    <button
                                                                        onClick={() => {
                                                                            setEditingRunId(run.id);
                                                                            setEditRunQty(run.quantity);
                                                                        }}
                                                                        className="btn btn-sm btn-ghost"
                                                                        title="Edit"
                                                                    >
                                                                        <Edit2 size={16} />
                                                                    </button>
                                                                    {isAdmin && (
                                                                        <button
                                                                            onClick={() => handleDeleteRun(run.id)}
                                                                            className="btn btn-sm btn-ghost"
                                                                            style={{ color: '#ef4444' }}
                                                                            title="Delete"
                                                                        >
                                                                            <Trash2 size={16} />
                                                                        </button>
                                                                    )}
                                                                </>
                                                            )}
                                                        </td>
                                                    </tr>
                                                );
                                            })
                                        )}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
