'use client'

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { Truck, Box, Plus, Package as PackageIcon, Trash2, ChevronDown, ChevronRight, Save, Printer, Building, ArrowRightLeft, Search, Loader2, Clock } from 'lucide-react';
import { getShipments, getShippingPageData, searchShippingItems, createShipment, createPackage, addItemToPackage, addItemsToPackage, deletePackage, removeItemFromPackage, updateShipmentStatus, getAvailableSerialNumbers, deleteShipment, bulkDeleteShipments, getWarehouses, createWarehouse, deleteWarehouse, completeTransfer, confirmArrival, importExcelToShipment, validateExcelTransferRows } from './actions';
import { useSystem } from '@/components/SystemProvider';
import { useDebounce } from '@/hooks/useDebounce';

export default function ShippingPage() {
    const { user, showAlert, showConfirm } = useSystem();
    const isAdmin = user?.role === 'Admin';
    const [shipments, setShipments] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [expandedShipmentId, setExpandedShipmentId] = useState<number | null>(null);
    const [activeTab, setActiveTab] = useState<'all' | 'carrier' | 'local' | 'transfer'>('all');

    // Warehouses State
    const [warehouses, setWarehouses] = useState<any[]>([]);
    const [showWarehouseModal, setShowWarehouseModal] = useState(false);
    const [newWarehouseData, setNewWarehouseData] = useState({ name: '', location: '', type: 'Standard' });

    // New Shipment State
    const [showNewModal, setShowNewModal] = useState(false);
    const [shipmentType, setShipmentType] = useState<'carrier' | 'local' | 'transfer'>('carrier');
    const [newShipmentData, setNewShipmentData] = useState({
        shipmentNo: '', carrier: '', trackingNo: '', driverName: '', vehiclePlate: '',
        fromWarehouseId: '', toWarehouseId: '', destination: ''
    });

    // Add Item State (Transient)
    const [addingItemToPkg, setAddingItemToPkg] = useState<number | null>(null); // Package ID
    const [selectedItemToAdd, setSelectedItemToAdd] = useState<any | null>(null);
    const [itemSearch, setItemSearch] = useState(''); // Search filter for item dropdown
    const [searchingItems, setSearchingItems] = useState(false);
    const [searchResults, setSearchResults] = useState<any[]>([]);
    const [showResults, setShowResults] = useState(false);
    const debouncedItemSearch = useDebounce(itemSearch, 250);
    const searchRef = useRef<HTMLDivElement>(null);

    const [qtyToAdd, setQtyToAdd] = useState(1);
    const [availableSerials, setAvailableSerials] = useState<any[]>([]);
    const [selectedSerialId, setSelectedSerialId] = useState('');
    const [isSerializedSelection, setIsSerializedSelection] = useState(false);
    const [pendingPackageItems, setPendingPackageItems] = useState<{ [pkgId: number]: any[] }>({});

    // Excel Preview State
    const [showExcelPreviewModal, setShowExcelPreviewModal] = useState(false);
    const [excelPreviewRows, setExcelPreviewRows] = useState<any[]>([]);
    const [excelShipmentId, setExcelShipmentId] = useState<number | null>(null);

    // Selection State
    const [selectedShipmentIds, setSelectedShipmentIds] = useState<Set<number>>(new Set());

    function toggleSelectShipment(id: number) {
        const next = new Set(selectedShipmentIds);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        setSelectedShipmentIds(next);
    }

    function toggleSelectAllShipments() {
        if (selectedShipmentIds.size === filteredShipments.length) {
            setSelectedShipmentIds(new Set());
        } else {
            setSelectedShipmentIds(new Set(filteredShipments.map(s => s.id)));
        }
    }

    async function handleDeleteShipment(id: number) {
        showConfirm('Are you sure you want to delete this shipment?', async () => {
            const res = await deleteShipment(id);
            if (res.success) {
                setShipments(prev => prev.filter(s => s.id !== id));
                setSelectedShipmentIds(prev => {
                    const next = new Set(prev);
                    next.delete(id);
                    return next;
                });
                showAlert('Shipment deleted', 'success');
            } else {
                showAlert(res.error || 'Failed to delete shipment', 'error');
            }
        });
    }

    async function handleBulkDeleteShipments() {
        showConfirm(`Delete ${selectedShipmentIds.size} shipments?`, async () => {
            const idsToDelete = Array.from(selectedShipmentIds);
            const res = await bulkDeleteShipments(idsToDelete);
            if (res.success) {
                const deletedSet = new Set(idsToDelete);
                setShipments(prev => prev.filter(s => !deletedSet.has(s.id)));
                setSelectedShipmentIds(new Set());
                showAlert('Shipments deleted', 'success');
            } else {
                showAlert(res.error || 'Failed to delete shipments', 'error');
            }
        });
    }

    // Printing State
    const [printingShipment, setPrintingShipment] = useState<any | null>(null);

    // Helper to open Add Item form cleanly
    function openAddItem(pkgId: number) {
        setAddingItemToPkg(pkgId);
        setSelectedItemToAdd('');
        setItemSearch('');
        setQtyToAdd(1);
        setAvailableSerials([]);
        setSelectedSerialId('');
        setIsSerializedSelection(false);
    }

    // Handle clicking outside search results
    useEffect(() => {
        function handleClickOutside(event: MouseEvent) {
            if (searchRef.current && !searchRef.current.contains(event.target as Node)) {
                setShowResults(false);
            }
        }
        document.addEventListener("mousedown", handleClickOutside);
        return () => document.removeEventListener("mousedown", handleClickOutside);
    }, []);

    // Effect to search items when itemSearch changes (lightweight read-only query)
    useEffect(() => {
        if (debouncedItemSearch.trim().length > 0) {
            setSearchingItems(true);
            searchShippingItems(debouncedItemSearch).then(res => {
                if (res.success) {
                    setSearchResults(res.data || []);
                    setShowResults(true);
                }
                setSearchingItems(false);
            });
        } else {
            setSearchResults([]);
            setShowResults(false);
        }
    }, [debouncedItemSearch]);

    useEffect(() => {
        loadData(false);
    }, []);

    async function loadData(silent = false) {
        if (!silent) setLoading(true);
        const res = await getShippingPageData();

        if (res.success && res.data) {
            setShipments(res.data.shipments || []);
            setWarehouses(res.data.warehouses || []);
        }

        if (!silent) setLoading(false);
    }

    async function handleCreateShipment() {
        if (!newShipmentData.shipmentNo) {
            showAlert('Shipment Number is required', 'warning');
            return;
        }

        let finalCarrier = newShipmentData.carrier;
        let finalTracking = newShipmentData.trackingNo;

        if (!newShipmentData.fromWarehouseId) {
            showAlert('Source Warehouse is required', 'warning');
            return;
        }

        if (shipmentType === 'local') {
            if (!newShipmentData.driverName) {
                showAlert('Driver Name is required', 'warning');
                return;
            }
            finalCarrier = `Local: ${newShipmentData.driverName}`;
            finalTracking = newShipmentData.vehiclePlate || 'N/A';
        } else if (shipmentType === 'transfer') {
            if (!newShipmentData.fromWarehouseId || !newShipmentData.toWarehouseId) {
                showAlert('Source and Destination Warehouses are required', 'warning');
                return;
            }
            if (newShipmentData.fromWarehouseId === newShipmentData.toWarehouseId) {
                showAlert('Source and Destination must be different', 'warning');
                return;
            }
            finalCarrier = 'Internal Transfer';
            finalTracking = 'N/A';
        }

        const res = await createShipment({
            shipmentNo: newShipmentData.shipmentNo,
            carrier: finalCarrier,
            trackingNo: finalTracking,
            destination: newShipmentData.destination || undefined,
            type: shipmentType === 'transfer' ? 'Transfer' : 'Outbound',
            fromWarehouseId: parseInt(newShipmentData.fromWarehouseId),
            toWarehouseId: shipmentType === 'transfer' ? parseInt(newShipmentData.toWarehouseId) : undefined
        });

        if (res.success) {
            setShowNewModal(false);
            setNewShipmentData({
                shipmentNo: '', carrier: '', trackingNo: '', driverName: '', vehiclePlate: '',
                fromWarehouseId: '', toWarehouseId: '', destination: ''
            });
            if (res.data) {
                setShipments(prev => [res.data, ...prev]);
            } else {
                loadData(true);
            }
            showAlert('Shipment created', 'success');
        } else {
            showAlert('Failed to create shipment: ' + (res.error || 'Unknown error'), 'error');
        }
    }

    async function handleCreateWarehouse() {
        if (!newWarehouseData.name) {
            showAlert('Warehouse Name is required', 'warning');
            return;
        }
        const res = await createWarehouse(newWarehouseData);
        if (res.success) {
            setNewWarehouseData({ name: '', location: '', type: 'Standard' });
            if (res.data) {
                setWarehouses(prev => [...prev, res.data].sort((a, b) => a.name.localeCompare(b.name)));
            } else {
                loadData(true);
            }
            showAlert('Warehouse added', 'success');
        } else {
            showAlert(res.error || 'Failed to create warehouse', 'error');
        }
    }

    async function handleDeleteWarehouse(id: number) {
        showConfirm('Delete warehouse?', async () => {
            const res = await deleteWarehouse(id);
            if (res.success) {
                setWarehouses(prev => prev.filter(w => w.id !== id));
                showAlert('Warehouse deleted', 'success');
            } else {
                showAlert(res.error || 'Failed to delete warehouse', 'error');
            }
        });
    }

    async function handleCompleteTransfer(shipmentId: number) {
        showConfirm('This will move stock from source to destination warehouse. Continue?', async () => {
            const res = await completeTransfer(shipmentId);
            if (res.success) {
                showAlert('Transfer Completed Successfully', 'success');
                loadData(true);
            } else {
                showAlert('Transfer Failed: ' + (res.error || 'Unknown error'), 'error');
            }
        });
    }

    async function handleAddPackage(shipmentId: number) {
        const res = await createPackage(shipmentId);
        if (res.success && res.data) {
            setShipments(prev => prev.map(s =>
                s.id === shipmentId
                    ? { ...s, packages: [...(s.packages || []), res.data] }
                    : s
            ));
        } else {
            loadData(true);
        }
    }

    async function handleExcelUpload(e: any, shipmentId: number) {
        const file = e.target.files?.[0];
        if (!file) return;

        setLoading(true);
        try {
            const XLSX = await import('xlsx');
            const buffer = await file.arrayBuffer();
            const workbook = XLSX.read(buffer);
            const worksheet = workbook.Sheets[workbook.SheetNames[0]];
            const data = XLSX.utils.sheet_to_json(worksheet, { header: 1 }) as any[][];

            let boxIdx = -1, skuIdx = -1, qtyIdx = -1;
            let startRow = 0;

            // Search for headers in the first few rows
            for (let i = 0; i < Math.min(5, data.length); i++) {
                const row = data[i];
                if (!Array.isArray(row)) continue;

                let tempBox = -1, tempSku = -1, tempQty = -1;
                row.forEach((cell, idx) => {
                    if (typeof cell !== 'string') return;
                    if (/box|package|carton|קופסא|ארגז|מארז|pallet/i.test(cell)) tempBox = idx;
                    if (/sku|item|part|pn|number|מקט|מק"ט|פריט/i.test(cell)) tempSku = idx;
                    if (/qty|quantity|count|amount|כמות/i.test(cell)) tempQty = idx;
                });

                if (tempSku !== -1 && tempQty !== -1) {
                    boxIdx = tempBox;
                    skuIdx = tempSku;
                    qtyIdx = tempQty;
                    startRow = i + 1;
                    break;
                }
            }

            // If no headers found, guess by types in the first valid row
            if (skuIdx === -1 || qtyIdx === -1) {
                const firstValidRowIdx = data.findIndex(r => Array.isArray(r) && r.filter(c => c !== undefined && c !== '').length >= 2);
                if (firstValidRowIdx !== -1) {
                    const row = data[firstValidRowIdx];
                    // Qty is the first numeric column
                    qtyIdx = row.findIndex(cell => typeof cell === 'number' || (typeof cell === 'string' && cell.trim() !== '' && !isNaN(Number(cell))));
                    // SKU is the first non-empty column that isn't Qty
                    skuIdx = row.findIndex((cell, i) => i !== qtyIdx && cell !== undefined && cell !== '');
                    startRow = firstValidRowIdx; // Don't skip it, it's data!
                }
            }

            const rows = data.slice(startRow).map(r => {
                if (!Array.isArray(r) || r.length === 0) return null;
                return {
                    box: boxIdx !== -1 && r[boxIdx] !== undefined ? String(r[boxIdx]) : 'Default Box',
                    sku: skuIdx !== -1 && r[skuIdx] !== undefined ? String(r[skuIdx]) : null,
                    quantity: qtyIdx !== -1 && r[qtyIdx] !== undefined ? Number(r[qtyIdx]) : 0
                };
            }).filter(r => r && r.sku && r.quantity > 0) as { box: string, sku: string, quantity: number }[];

            if (rows.length === 0) {
                showAlert('No valid rows found in Excel. Expected columns for Box, SKU and Quantity.', 'error');
                setLoading(false);
                e.target.value = '';
                return;
            }

            const res = await validateExcelTransferRows(shipmentId, rows);
            if (res.success) {
                setExcelPreviewRows(res.data || []);
                setExcelShipmentId(shipmentId);
                setShowExcelPreviewModal(true);
            } else {
                showAlert(res.error || 'Failed to validate Excel', 'error');
            }

        } catch (error) {
            console.error(error);
            showAlert('Error parsing Excel file', 'error');
        }
        setLoading(false);
        e.target.value = '';
    }

    async function handleConfirmExcelImport() {
        if (!excelShipmentId) return;

        const validRows = excelPreviewRows.filter(r => r.valid).map(r => ({
            box: r.box,
            sku: r.sku,
            quantity: r.quantity
        }));

        if (validRows.length === 0) {
            showAlert('No valid rows to import', 'warning');
            return;
        }

        const res = await importExcelToShipment(excelShipmentId, validRows);

        if (res.success) {
            showAlert(res.message || 'Excel imported successfully', 'success');
            setShowExcelPreviewModal(false);
            setExcelPreviewRows([]);
            setExcelShipmentId(null);
            loadData(true);
        } else {
            showAlert(res.error || 'Failed to import Excel', 'error');
        }
    }

    function handleAddPendingItem(packageId: number) {
        if (!selectedItemToAdd) {
            showAlert('Please select an item', 'warning');
            return;
        }

        const qty = Number(qtyToAdd);
        if (isNaN(qty) || qty <= 0) {
            showAlert('Please enter a valid quantity', 'warning');
            return;
        }

        if (isSerializedSelection && !selectedSerialId) {
            showAlert('Please select a serial number', 'warning');
            return;
        }

        const selectedSerial = availableSerials.find(s => s.id.toString() === selectedSerialId);

        const newItem = {
            id: 'temp-' + Date.now(),
            itemId: selectedItemToAdd.id,
            quantity: qty,
            serializedItemId: selectedSerialId ? parseInt(selectedSerialId) : undefined,
            item: selectedItemToAdd,
            serialText: selectedSerial ? selectedSerial.sn : null
        };

        setPendingPackageItems(prev => ({
            ...prev,
            [packageId]: [...(prev[packageId] || []), newItem]
        }));

        setSelectedItemToAdd(null);
        setItemSearch('');
        setQtyToAdd(1);
        setAvailableSerials([]);
        setSelectedSerialId('');
        setIsSerializedSelection(false);
    }

    async function handleSavePendingItems(packageId: number) {
        const items = pendingPackageItems[packageId];
        if (!items || items.length === 0) return;

        const res = await addItemsToPackage(packageId, items.map((i: any) => ({
            itemId: i.itemId,
            quantity: i.quantity,
            serializedItemId: i.serializedItemId
        })));

        if (res.success) {
            setPendingPackageItems(prev => {
                const next = { ...prev };
                delete next[packageId];
                return next;
            });
            setAddingItemToPkg(null);
            if (res.data) {
                setShipments(prev => prev.map(s => ({
                    ...s,
                    packages: (s.packages || []).map((pkg: any) =>
                        pkg.id === packageId ? res.data : pkg
                    )
                })));
            } else {
                loadData(true);
            }
            showAlert('Items saved to package', 'success');
        } else {
            showAlert('Server Error: ' + (res.error || 'Unknown error'), 'error');
        }
    }

    // Watch for item selection to check serialization
    useEffect(() => {
        if (selectedItemToAdd) {
            if (selectedItemToAdd.isSerialized) {
                setIsSerializedSelection(true);
                setQtyToAdd(1); // Force 1
                getAvailableSerialNumbers(selectedItemToAdd.id).then(res => {
                    if (res.success) setAvailableSerials(res.data || []);
                });
            } else {
                setIsSerializedSelection(false);
                setAvailableSerials([]);
                setSelectedSerialId('');
            }
        }
    }, [selectedItemToAdd]);

    function handlePrint(shipment: any) {
        setPrintingShipment(shipment);
        setTimeout(() => {
            window.print();
            // Optional: clear printing shipment after print, but keeping it is fine
        }, 300);
    }

    // Helper to generate a random Shipment # usually
    function generateShipmentNo() {
        return `SH-${new Date().getFullYear()}-${Math.floor(Math.random() * 10000).toString().padStart(4, '0')}`;
    }

    const filteredShipments = shipments.filter(s => {
        const isLocal = s.carrier?.startsWith('Local:');
        const isTransfer = s.type === 'Transfer';

        if (activeTab === 'local') return isLocal;
        if (activeTab === 'carrier') return !isLocal && !isTransfer;
        if (activeTab === 'transfer') return isTransfer;
        return true;
    });

    return (

        <>
            <div className="animate-fade-in">
                <div className="flex-header hide-print">
                    <div>
                        <h1>Shipping Management</h1>
                        <p>Manage shipments, packages, and packing lists.</p>
                    </div>
                    <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                        <button className="btn btn-outline" onClick={() => setShowWarehouseModal(true)}>
                            <Building size={18} style={{ marginRight: '0.5rem' }} />
                            Warehouses
                        </button>
                        <button className="btn btn-primary" onClick={() => {
                            setNewShipmentData(prev => ({ ...prev, shipmentNo: generateShipmentNo() }));
                            setShowNewModal(true);
                        }}>
                            <Plus size={18} />
                            New Shipment
                        </button>
                    </div>
                </div>

                <div className="hide-print" style={{ display: 'flex', gap: '0.75rem', marginBottom: '1.5rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.5rem', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div className="tab-bar-scroll">
                        {['all', 'carrier', 'local', 'transfer'].map(tab => (
                            <button
                                key={tab}
                                onClick={() => setActiveTab(tab as any)}
                                style={{
                                    background: 'none', border: 'none', padding: '0.5rem 1rem', cursor: 'pointer',
                                    color: activeTab === tab ? 'var(--primary)' : 'var(--text-muted)',
                                    borderBottom: activeTab === tab ? '2px solid var(--primary)' : '2px solid transparent',
                                    fontWeight: activeTab === tab ? 600 : 400,
                                    textTransform: 'capitalize',
                                    whiteSpace: 'nowrap',
                                    flexShrink: 0,
                                }}
                            >
                                {tab === 'local' ? 'Local / Car' : tab === 'carrier' ? 'Carrier (FedEx/DHL)' : tab === 'transfer' ? 'Transfers' : 'All'}
                            </button>
                        ))}
                    </div>
                    {selectedShipmentIds.size > 0 && isAdmin && (
                        <button
                            className="btn btn-sm btn-outline"
                            onClick={handleBulkDeleteShipments}
                            style={{ color: '#ef4444', borderColor: '#ef4444', padding: '0.25rem 0.5rem', flexShrink: 0 }}
                        >
                            <Trash2 size={14} style={{ marginRight: '0.5rem' }} /> Delete ({selectedShipmentIds.size})
                        </button>
                    )}
                </div>

                <div className="hide-print" style={{ marginBottom: '1rem', padding: '0 1rem', display: 'flex', alignItems: 'center' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', fontSize: '0.9rem', color: 'var(--text-muted)' }}>
                        <input
                            type="checkbox"
                            onChange={toggleSelectAllShipments}
                            checked={filteredShipments.length > 0 && selectedShipmentIds.size === filteredShipments.length}
                            style={{ width: '16px', height: '16px', cursor: 'pointer' }}
                        />
                        Select All
                    </label>
                </div>

                {loading ? <div className="hide-print">Loading...</div> : (
                    <div className="space-y-4 hide-print">
                        {filteredShipments.map(shipment => (
                            <div key={shipment.id} className="card" style={{ padding: 0, overflow: 'hidden' }}>
                                <div
                                    style={{
                                        padding: '1rem',
                                        background: 'var(--bg-card)',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        cursor: 'pointer',
                                        borderBottom: expandedShipmentId === shipment.id ? '1px solid var(--border-color)' : 'none'
                                    }}
                                    onClick={() => setExpandedShipmentId(expandedShipmentId === shipment.id ? null : shipment.id)}
                                >
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
                                        <div onClick={(e) => e.stopPropagation()}>
                                            <input
                                                type="checkbox"
                                                checked={selectedShipmentIds.has(shipment.id)}
                                                onChange={() => toggleSelectShipment(shipment.id)}
                                                style={{ width: '16px', height: '16px', cursor: 'pointer' }}
                                            />
                                        </div>
                                        {expandedShipmentId === shipment.id ? <ChevronDown size={20} /> : <ChevronRight size={20} />}
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                            <Truck style={{ color: 'var(--primary)' }} size={20} />
                                            <span style={{ fontWeight: 600, fontSize: '1.1rem' }}>{shipment.shipmentNo}</span>
                                            {shipment.salesOrder && (
                                                <Link 
                                                    href={`/sales?id=${shipment.soId}`} 
                                                    onClick={(e) => e.stopPropagation()}
                                                    style={{ fontSize: '0.8rem', color: 'var(--primary)', textDecoration: 'underline', marginLeft: '0.5rem', fontWeight: 500 }}
                                                >
                                                    SO: {shipment.salesOrder.soNumber}
                                                </Link>
                                            )}
                                        </div>
                                        <span className={`badge ${shipment.status === 'Draft' ? 'badge-warning' : 'badge-success'}`}>{shipment.status}</span>
                                        {shipment.createdAt && (
                                            <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: '0.35rem', background: 'rgba(255,255,255,0.04)', padding: '0.2rem 0.6rem', borderRadius: '6px', border: '1px solid var(--border-color)' }}>
                                                <Clock size={14} style={{ color: 'var(--primary)' }} />
                                                {new Date(shipment.createdAt).toLocaleDateString('en-GB')} {new Date(shipment.createdAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
                                            </span>
                                        )}
                                    </div>
                                    <div style={{ display: 'flex', gap: '2rem', color: 'var(--text-muted)', fontSize: '0.9rem', alignItems: 'center' }}>
                                        {shipment.type === 'Transfer' ? (
                                            <span style={{ color: '#f59e0b', fontWeight: 500, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                                <ArrowRightLeft size={16} />
                                                {shipment.fromWarehouse?.name} → {shipment.toWarehouse?.name}
                                            </span>
                                        ) : (
                                            <>
                                                <span>{shipment.carrier?.startsWith('Local:') ? 'Driver' : 'Carrier'}: {shipment.carrier?.replace('Local: ', '') || '-'}</span>
                                                <span>{shipment.carrier?.startsWith('Local:') ? 'Vehicle' : 'Tracking'}: {shipment.trackingNo || '-'}</span>
                                                {shipment.destination && <span style={{ color: '#a78bfa' }}>→ {shipment.destination}</span>}
                                            </>
                                        )}
                                        <span>Packages: {shipment.packages.length}</span>

                                        {isAdmin && (
                                            <button
                                                onClick={(e) => { e.stopPropagation(); handleDeleteShipment(shipment.id); }}
                                                className="btn btn-sm btn-outline"
                                                style={{ color: '#ef4444', borderColor: '#ef4444', padding: '0.2rem', marginLeft: '1rem' }}
                                                title="Delete Shipment"
                                            >
                                                <Trash2 size={14} />
                                            </button>
                                        )}
                                    </div>
                                </div>

                                {expandedShipmentId === shipment.id && (
                                    <div style={{ padding: '1.5rem', background: 'rgba(0,0,0,0.1)' }}>
                                        <div style={{ marginBottom: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                            <h3>Packages</h3>
                                            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                                                {shipment.type === 'Transfer' && shipment.status !== 'Completed' && (
                                                    <button className="btn btn-sm btn-success" onClick={(e) => { e.stopPropagation(); handleCompleteTransfer(shipment.id); }} style={{ background: '#10b981', color: 'white', border: 'none' }}>
                                                        <ArrowRightLeft size={14} style={{ marginRight: '0.5rem' }} /> Complete Transfer
                                                    </button>
                                                )}
                                                {shipment.type !== 'Transfer' && !['Delivered', 'Completed'].includes(shipment.status) && (
                                                    <button
                                                        className="btn btn-sm btn-success"
                                                        onClick={async (e) => { e.stopPropagation(); const res = await confirmArrival(shipment.id); if (res.success) { loadData(true); showAlert('Shipment marked as Delivered', 'success'); } else showAlert(res.error || 'Failed', 'error'); }}
                                                        style={{ background: '#10b981', color: 'white', border: 'none' }}
                                                    >
                                                        ✓ Confirm Arrival
                                                    </button>
                                                )}
                                                {shipment.status === 'Delivered' && (
                                                    <span style={{ color: '#10b981', fontSize: '0.85rem', fontWeight: 600 }}>
                                                        ✓ Delivered{shipment.receiveDate ? ` on ${new Date(shipment.receiveDate).toLocaleDateString()} ${new Date(shipment.receiveDate).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
                                                    </span>
                                                )}
                                                {shipment.status === 'Completed' && shipment.receiveDate && (
                                                    <span style={{ color: '#10b981', fontSize: '0.85rem', fontWeight: 600 }}>
                                                        ✓ Completed on {new Date(shipment.receiveDate).toLocaleDateString()} {new Date(shipment.receiveDate).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                                    </span>
                                                )}
                                                <button className="btn btn-sm btn-outline" onClick={(e) => { e.stopPropagation(); handlePrint(shipment); }}>
                                                    <Printer size={14} style={{ marginRight: '0.5rem' }} /> Print Packing List
                                                </button>
                                                {shipment.type === 'Transfer' && shipment.status !== 'Completed' && (
                                                    <>
                                                        <input 
                                                            type="file" 
                                                            id={`excel-upload-${shipment.id}`} 
                                                            style={{ display: 'none' }} 
                                                            accept=".xlsx, .xls, .csv" 
                                                            onChange={(e) => handleExcelUpload(e, shipment.id)} 
                                                        />
                                                        <button 
                                                            className="btn btn-sm btn-outline" 
                                                            onClick={(e) => { e.stopPropagation(); document.getElementById(`excel-upload-${shipment.id}`)?.click(); }}
                                                        >
                                                            <Plus size={14} style={{ marginRight: '0.5rem' }} /> Upload Excel
                                                        </button>
                                                    </>
                                                )}
                                                <button className="btn btn-sm btn-primary" onClick={(e) => { e.stopPropagation(); handleAddPackage(shipment.id); }}>
                                                    <Plus size={14} style={{ marginRight: '0.5rem' }} /> Add Box
                                                </button>
                                            </div>
                                        </div>

                                        {shipment.packages.length === 0 && <div className="text-muted">No packages added.</div>}

                                        <div className="grid grid-cols-1 gap-4">
                                            {shipment.packages.map((pkg: any, idx: number) => {
                                                const sourceWarehouseId = shipment.fromWarehouseId;
                                                return (
                                                    <div key={pkg.id} style={{ border: '1px solid var(--border-color)', borderRadius: '0.5rem', background: 'var(--bg-card)', padding: '1rem' }}>
                                                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.5rem' }}>
                                                            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                                                                <Box size={16} />
                                                                <span style={{ fontWeight: 600 }}>
                                                                    {pkg.trackingNo
                                                                        ? (/^box/i.test(pkg.trackingNo) ? pkg.trackingNo : `Box #${pkg.trackingNo}`)
                                                                        : `Box #${idx + 1}`}
                                                                </span>
                                                                <span className="text-muted" style={{ fontSize: '0.8rem' }}>({pkg.type})</span>
                                                            </div>
                                                            {isAdmin && (
                                                                <button onClick={async () => {
                                                                    const res = await deletePackage(pkg.id);
                                                                    if (res.success) {
                                                                        setShipments(prev => prev.map(s =>
                                                                            s.id === shipment.id
                                                                                ? { ...s, packages: (s.packages || []).filter((p: any) => p.id !== pkg.id) }
                                                                                : s
                                                                        ));
                                                                    } else {
                                                                        showAlert('Failed to delete box', 'error');
                                                                    }
                                                                }} style={{ color: '#ef4444', background: 'none', border: 'none', cursor: 'pointer' }}>
                                                                    <Trash2 size={14} />
                                                                </button>
                                                            )}
                                                        </div>
                                                        <div className="table-responsive">
                                                            <table style={{ width: '100%', fontSize: '0.9rem' }}>
                                                                <thead>
                                                                    <tr style={{ color: 'var(--text-muted)', textAlign: 'left' }}>
                                                                        <th>Item</th>
                                                                        <th style={{ width: '100px' }}>Qty</th>
                                                                        <th style={{ width: '40px' }}></th>
                                                                    </tr>
                                                                </thead>
                                                                <tbody>
                                                                    {pkg.items.map((pItem: any) => (
                                                                        <tr key={pItem.id}>
                                                                            <td style={{ padding: '0.25rem 0', color: 'var(--text-main)' }}>{pItem.item.sku} - {pItem.item.name}</td>
                                                                            <td style={{ color: 'var(--text-main)' }}>{pItem.quantity}</td>
                                                                            <td>
                                                                                {isAdmin && (
                                                                                    <button onClick={async () => {
                                                                                        const res = await removeItemFromPackage(pItem.id);
                                                                                        if (res.success) {
                                                                                            setShipments(prev => prev.map(s =>
                                                                                                s.id === shipment.id
                                                                                                    ? {
                                                                                                        ...s,
                                                                                                        packages: (s.packages || []).map((p: any) =>
                                                                                                            p.id === pkg.id
                                                                                                                ? { ...p, items: (p.items || []).filter((i: any) => i.id !== pItem.id) }
                                                                                                                : p
                                                                                                        )
                                                                                                    }
                                                                                                    : s
                                                                                            ));
                                                                                        } else {
                                                                                            showAlert('Failed to remove item', 'error');
                                                                                        }
                                                                                    }} style={{ color: '#ef4444', background: 'none', border: 'none', cursor: 'pointer' }}>×</button>
                                                                                )}
                                                                            </td>
                                                                        </tr>
                                                                    ))}
                                                                    {pendingPackageItems[pkg.id]?.map((pItem: any) => (
                                                                        <tr key={pItem.id} style={{ background: 'rgba(59, 130, 246, 0.1)' }}>
                                                                            <td style={{ padding: '0.25rem 0', color: 'var(--text-main)' }}>
                                                                                <span className="badge badge-warning" style={{ marginRight: '0.5rem', fontSize: '0.65rem' }}>DRAFT</span>
                                                                                {pItem.item.sku} - {pItem.item.name}
                                                                                {pItem.serialText && <span className="text-muted" style={{ marginLeft: '0.5rem', fontSize: '0.8rem' }}>(SN: {pItem.serialText})</span>}
                                                                            </td>
                                                                            <td style={{ color: 'var(--text-main)' }}>{pItem.quantity}</td>
                                                                            <td>
                                                                                <button onClick={() => {
                                                                                    setPendingPackageItems(prev => ({
                                                                                        ...prev,
                                                                                        [pkg.id]: prev[pkg.id].filter((i: any) => i.id !== pItem.id)
                                                                                    }));
                                                                                }} style={{ color: '#ef4444', background: 'none', border: 'none', cursor: 'pointer' }}>×</button>
                                                                            </td>
                                                                        </tr>
                                                                    ))}
                                                                    {addingItemToPkg === pkg.id ? (
                                                                        <tr>
                                                                            <td colSpan={3} style={{ paddingTop: '0.5rem' }}>
                                                                                <div style={{ display: 'flex', gap: '0.5rem' }}>
                                                                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', flex: 1, position: 'relative' }} ref={searchRef}>
                                                                                        {selectedItemToAdd ? (
                                                                                            <div 
                                                                                                className="input-group"
                                                                                                style={{ 
                                                                                                    padding: '0.35rem 0.5rem', 
                                                                                                    fontSize: '0.85rem', 
                                                                                                    background: 'var(--bg-dark)',
                                                                                                    display: 'flex',
                                                                                                    justifyContent: 'space-between',
                                                                                                    alignItems: 'center',
                                                                                                    border: '1px solid var(--primary)'
                                                                                                }}
                                                                                            >
                                                                                                <span><strong>{selectedItemToAdd.sku}</strong> - {selectedItemToAdd.name}</span>
                                                                                                <button 
                                                                                                    onClick={() => { setSelectedItemToAdd(null); setItemSearch(''); }}
                                                                                                    style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', fontSize: '1rem', fontWeight: 'bold' }}
                                                                                                >
                                                                                                    ×
                                                                                                </button>
                                                                                            </div>
                                                                                        ) : (
                                                                                            <>
                                                                                                <div style={{ position: 'relative' }}>
                                                                                                    <input
                                                                                                        type="text"
                                                                                                        placeholder="Search SKU or name..."
                                                                                                        value={itemSearch}
                                                                                                        onChange={e => { setItemSearch(e.target.value); setShowResults(true); }}
                                                                                                        onFocus={() => { if (itemSearch) setShowResults(true); }}
                                                                                                        className="input-group"
                                                                                                        style={{ padding: '0.35rem 0.5rem 0.35rem 2rem', fontSize: '0.85rem' }}
                                                                                                        autoFocus
                                                                                                    />
                                                                                                    <Search size={14} style={{ position: 'absolute', left: '0.6rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                                                                                                    {searchingItems && (
                                                                                                        <Loader2 size={14} className="animate-spin" style={{ position: 'absolute', right: '0.6rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--primary)' }} />
                                                                                                    )}
                                                                                                </div>
                                                                                                
                                                                                                {showResults && (itemSearch.trim().length > 0 || searchResults.length > 0) && (
                                                                                                    <div style={{ 
                                                                                                        position: 'absolute', 
                                                                                                        top: '100%', 
                                                                                                        left: 0, 
                                                                                                        right: 0, 
                                                                                                        zIndex: 50, 
                                                                                                        background: '#1e293b', 
                                                                                                        border: '1px solid var(--border-color)', 
                                                                                                        borderRadius: '0.4rem',
                                                                                                        marginTop: '0.2rem',
                                                                                                        maxHeight: '200px',
                                                                                                        overflowY: 'auto',
                                                                                                        boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.3)'
                                                                                                    }}>
                                                                                                        {searchResults.length > 0 ? (
                                                                                                            searchResults.map(i => {
                                                                                                                let stockLabel = `Total: ${i.currentStock}`;
                                                                                                                if (sourceWarehouseId && i.stocks) {
                                                                                                                    const whStock = i.stocks.find((s: any) => s.warehouseId === sourceWarehouseId)?.quantity || 0;
                                                                                                                    stockLabel = `WH Stock: ${whStock}`;
                                                                                                                }
                                                                                                                return (
                                                                                                                    <div 
                                                                                                                        key={i.id}
                                                                                                                        onClick={() => { setSelectedItemToAdd(i); setShowResults(false); }}
                                                                                                                        style={{ 
                                                                                                                            padding: '0.5rem 0.75rem', 
                                                                                                                            cursor: 'pointer', 
                                                                                                                            borderBottom: '1px solid rgba(255,255,255,0.05)',
                                                                                                                            fontSize: '0.8rem',
                                                                                                                            display: 'flex',
                                                                                                                            flexDirection: 'column'
                                                                                                                        }}
                                                                                                                        className="hover-bg"
                                                                                                                    >
                                                                                                                        <span style={{ fontWeight: 600, color: 'var(--primary)' }}>{i.sku}</span>
                                                                                                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                                                                                            <span style={{ color: 'var(--text-main)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '70%' }}>{i.name}</span>
                                                                                                                            <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>{stockLabel}</span>
                                                                                                                        </div>
                                                                                                                    </div>
                                                                                                                );
                                                                                                            })
                                                                                                        ) : (
                                                                                                            <div style={{ padding: '0.75rem', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.8rem' }}>
                                                                                                                {searchingItems ? 'Searching...' : 'No items found'}
                                                                                                            </div>
                                                                                                        )}
                                                                                                    </div>
                                                                                                )}
                                                                                            </>
                                                                                        )}
                                                                                    </div>

                                                                                    {isSerializedSelection ? (
                                                                                        <select
                                                                                            value={selectedSerialId}
                                                                                            onChange={e => setSelectedSerialId(e.target.value)}
                                                                                            className="input-group"
                                                                                            style={{ width: '150px', padding: '0.25rem' }}
                                                                                        >
                                                                                            <option value="">Select S/N...</option>
                                                                                            {availableSerials.map(s => <option key={s.id} value={s.id}>{s.sn}</option>)}
                                                                                        </select>
                                                                                    ) : (
                                                                                        <input
                                                                                            type="number"
                                                                                            value={qtyToAdd}
                                                                                            onChange={e => setQtyToAdd(parseFloat(e.target.value) || 0)}
                                                                                            style={{ width: '100px' }}
                                                                                            className="input-group"
                                                                                            step="any"
                                                                                        />
                                                                                    )}
                                                                                    <button onClick={() => handleAddPendingItem(pkg.id)} className="btn btn-sm btn-primary">Add Local</button>
                                                                                    <button onClick={() => setAddingItemToPkg(null)} className="btn btn-sm">Close</button>
                                                                                </div>
                                                                            </td>
                                                                        </tr>
                                                                    ) : null}
                                                                    <tr>
                                                                        <td colSpan={3} style={{ paddingTop: '0.5rem' }}>
                                                                            <div style={{ display: 'flex', gap: '1rem', alignItems: 'center' }}>
                                                                                {addingItemToPkg !== pkg.id && (
                                                                                    <button
                                                                                        className="btn btn-sm btn-link"
                                                                                        style={{ padding: 0, textDecoration: 'none', display: 'flex', alignItems: 'center', gap: '0.25rem' }}
                                                                                        onClick={() => openAddItem(pkg.id)}
                                                                                    >
                                                                                        <Plus size={14} /> Add Item
                                                                                    </button>
                                                                                )}
                                                                                {pendingPackageItems[pkg.id]?.length > 0 && (
                                                                                    <button
                                                                                        className="btn btn-sm btn-success"
                                                                                        onClick={() => handleSavePendingItems(pkg.id)}
                                                                                        style={{ background: '#10b981', color: 'white', border: 'none' }}
                                                                                    >
                                                                                        <Save size={14} style={{ marginRight: '0.5rem' }} />
                                                                                        Save {pendingPackageItems[pkg.id].length} Items to DB
                                                                                    </button>
                                                                                )}
                                                                            </div>
                                                                        </td>
                                                                    </tr>
                                                                </tbody>
                                                            </table>
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>
                                )}
                            </div>
                        ))}
                        {filteredShipments.length === 0 && <div className="text-muted text-center py-10">No shipments found for this category.</div>}
                    </div>
                )}
            </div >

            {/* Printing Area (Hidden by default, shown in Print) */}
            {
                printingShipment && (
                    <div className="printable-area">
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '2rem', borderBottom: '2px solid #ccc', paddingBottom: '1rem' }}>
                            <img src="/logo.svg" alt="KSW Inventory" style={{ height: '80px' }} />
                            <h1 style={{ margin: 0, fontSize: '2rem' }}>Packing Slip</h1>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '2rem' }}>
                            <div>
                                <strong>Shipment #:</strong> {printingShipment.shipmentNo}<br />
                                <strong>Date:</strong> {printingShipment.createdAt ? `${new Date(printingShipment.createdAt).toLocaleDateString()} ${new Date(printingShipment.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : `${new Date().toLocaleDateString()} ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`}
                            </div>
                            <div style={{ textAlign: 'right' }}>
                                <strong>Method:</strong> {printingShipment.carrier?.replace('Local: ', '')}<br />
                                <strong>Tracking/Ref:</strong> {printingShipment.trackingNo}
                            </div>
                        </div>

                        {printingShipment.packages.length === 0 ? (
                            <div style={{ padding: '1rem', textAlign: 'center', color: '#666' }}>No packages in this shipment.</div>
                        ) : (
                            <table>
                                <thead>
                                    <tr>
                                        <th style={{ width: '15%' }}>Box</th>
                                        <th style={{ width: '25%' }}>SKU</th>
                                        <th>Description</th>
                                        <th style={{ textAlign: 'right', width: '15%' }}>Quantity</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {printingShipment.packages.flatMap((pkg: any, idx: number) => {
                                        const boxTitle = pkg.trackingNo
                                            ? (/^box/i.test(pkg.trackingNo) ? pkg.trackingNo : `Box #${pkg.trackingNo}`)
                                            : `Box #${idx + 1}`;
                                        const boxLabel = `${boxTitle}${pkg.type && pkg.type !== 'Box' ? ` (${pkg.type})` : ''}`;
                                        if (!pkg.items || pkg.items.length === 0) {
                                            return [{
                                                id: `empty-${pkg.id || idx}`,
                                                boxLabel,
                                                sku: '-',
                                                name: 'Empty Box',
                                                quantity: 0
                                            }];
                                        }
                                        return pkg.items.map((pItem: any) => ({
                                            id: pItem.id,
                                            boxLabel,
                                            sku: pItem.item?.sku || '-',
                                            name: (pItem.item?.name || '-') + (pItem.serializedItem?.sn ? ` (SN: ${pItem.serializedItem.sn})` : ''),
                                            quantity: pItem.quantity
                                        }));
                                    }).map((row: any) => (
                                        <tr key={row.id}>
                                            <td style={{ fontWeight: 600 }}>{row.boxLabel}</td>
                                            <td>{row.sku}</td>
                                            <td>{row.name}</td>
                                            <td style={{ textAlign: 'right' }}>{row.quantity}</td>
                                        </tr>
                                    ))}
                                </tbody>
                                <tfoot>
                                    <tr style={{ borderTop: '2px solid #000', fontWeight: 'bold' }}>
                                        <td colSpan={3} style={{ textAlign: 'right', padding: '0.5rem' }}>Total Quantity:</td>
                                        <td style={{ textAlign: 'right', padding: '0.5rem' }}>
                                            {printingShipment.packages.reduce((sum: number, pkg: any) =>
                                                sum + (pkg.items || []).reduce((pSum: number, item: any) => pSum + Number(item.quantity || 0), 0)
                                            , 0)}
                                        </td>
                                    </tr>
                                </tfoot>
                            </table>
                        )}
                    </div>
                )
            }

            {/* Excel Preview Modal */}
            {
                showExcelPreviewModal && (
                    <div className="modal-overlay">
                        <div className="modal-content" style={{ maxWidth: '800px', width: '90%' }}>
                            <h2 style={{ marginBottom: '1.5rem' }}>Excel Import Preview</h2>

                            <div style={{ maxHeight: '400px', overflowY: 'auto', marginBottom: '1.5rem', border: '1px solid var(--border-color)', borderRadius: '0.5rem' }}>
                                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
                                    <thead style={{ position: 'sticky', top: 0, background: 'var(--bg-dark)', zIndex: 10 }}>
                                        <tr>
                                            <th style={{ padding: '0.75rem', textAlign: 'left', borderBottom: '1px solid var(--border-color)' }}>Row</th>
                                            <th style={{ padding: '0.75rem', textAlign: 'left', borderBottom: '1px solid var(--border-color)' }}>Box</th>
                                            <th style={{ padding: '0.75rem', textAlign: 'left', borderBottom: '1px solid var(--border-color)' }}>SKU</th>
                                            <th style={{ padding: '0.75rem', textAlign: 'left', borderBottom: '1px solid var(--border-color)' }}>Item Name</th>
                                            <th style={{ padding: '0.75rem', textAlign: 'left', borderBottom: '1px solid var(--border-color)' }}>Qty</th>
                                            <th style={{ padding: '0.75rem', textAlign: 'left', borderBottom: '1px solid var(--border-color)' }}>Status</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {excelPreviewRows.map((row, idx) => (
                                            <tr key={idx} style={{ background: row.valid ? 'transparent' : 'rgba(239, 68, 68, 0.1)', borderBottom: '1px solid var(--border-color)' }}>
                                                <td style={{ padding: '0.75rem' }}>{row.originalRow}</td>
                                                <td style={{ padding: '0.75rem' }}>{row.box}</td>
                                                <td style={{ padding: '0.75rem', fontWeight: 600 }}>{row.sku}</td>
                                                <td style={{ padding: '0.75rem', color: 'var(--text-muted)' }}>{row.itemName || '-'}</td>
                                                <td style={{ padding: '0.75rem' }}>{row.quantity}</td>
                                                <td style={{ padding: '0.75rem' }}>
                                                    {row.valid ? (
                                                        <span style={{ color: '#10b981', display: 'flex', alignItems: 'center', gap: '0.25rem' }}>✓ Valid</span>
                                                    ) : (
                                                        <span style={{ color: '#ef4444', display: 'flex', alignItems: 'center', gap: '0.25rem' }}>✕ {row.error}</span>
                                                    )}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>

                            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '1rem' }}>
                                <button
                                    className="btn btn-outline"
                                    onClick={() => { setShowExcelPreviewModal(false); setExcelPreviewRows([]); setExcelShipmentId(null); }}
                                    disabled={loading}
                                >
                                    Cancel
                                </button>
                                <button
                                    className="btn btn-primary"
                                    onClick={handleConfirmExcelImport}
                                    disabled={loading || !excelPreviewRows.some(r => r.valid)}
                                >
                                    {loading ? 'Importing...' : `Confirm & Import (${excelPreviewRows.filter(r => r.valid).length} valid)`}
                                </button>
                            </div>
                        </div>
                    </div>
                )
            }

            {/* Create Modal */}
            {
                showNewModal && (
                    <div className="modal-overlay">
                        <div className="modal-content">
                            <h2 style={{ marginBottom: '1.5rem' }}>New Shipment</h2>

                            {/* Type Toggle */}
                            <div style={{ display: 'flex', background: 'var(--bg-dark)', padding: '0.25rem', borderRadius: '0.5rem', marginBottom: '1.5rem' }}>
                                <button
                                    style={{ flex: 1, padding: '0.5rem', borderRadius: '0.3rem', border: 'none', background: shipmentType === 'carrier' ? 'var(--primary)' : 'transparent', color: shipmentType === 'carrier' ? 'white' : 'var(--text-muted)', cursor: 'pointer', fontWeight: 500 }}
                                    onClick={() => setShipmentType('carrier')}
                                >
                                    Carrier (FedEx/DHL)
                                </button>
                                <button
                                    style={{ flex: 1, padding: '0.5rem', borderRadius: '0.3rem', border: 'none', background: shipmentType === 'local' ? 'var(--primary)' : 'transparent', color: shipmentType === 'local' ? 'white' : 'var(--text-muted)', cursor: 'pointer', fontWeight: 500 }}
                                    onClick={() => setShipmentType('local')}
                                >
                                    Local / Car
                                </button>
                                <button
                                    style={{ flex: 1, padding: '0.5rem', borderRadius: '0.3rem', border: 'none', background: shipmentType === 'transfer' ? 'var(--primary)' : 'transparent', color: shipmentType === 'transfer' ? 'white' : 'var(--text-muted)', cursor: 'pointer', fontWeight: 500 }}
                                    onClick={() => setShipmentType('transfer')}
                                >
                                    Transfer
                                </button>
                            </div>

                            <div className="form-group">
                                <label>Shipment No</label>
                                <input
                                    type="text"
                                    className="input-group"
                                    value={newShipmentData.shipmentNo}
                                    onChange={e => setNewShipmentData({ ...newShipmentData, shipmentNo: e.target.value })}
                                />
                            </div>

                            {shipmentType !== 'transfer' && (
                                <>
                                    <div className="form-group">
                                        <label>Source Warehouse</label>
                                        <select
                                            className="input-group"
                                            value={newShipmentData.fromWarehouseId}
                                            onChange={e => setNewShipmentData({ ...newShipmentData, fromWarehouseId: e.target.value })}
                                        >
                                            <option value="">Select Source Warehouse...</option>
                                            {warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
                                        </select>
                                    </div>
                                    <div className="form-group">
                                        <label>Destination (Customer / Address)</label>
                                        <input
                                            type="text"
                                            className="input-group"
                                            value={newShipmentData.destination}
                                            placeholder="e.g. Acme Corp, Tel Aviv"
                                            onChange={e => setNewShipmentData({ ...newShipmentData, destination: e.target.value })}
                                        />
                                    </div>
                                </>
                            )}

                            {shipmentType === 'carrier' && (
                                <>
                                    <div className="form-group">
                                        <label>Carrier Name</label>
                                        <input
                                            type="text"
                                            className="input-group"
                                            value={newShipmentData.carrier}
                                            placeholder="e.g. FedEx, DHL, UPS"
                                            onChange={e => setNewShipmentData({ ...newShipmentData, carrier: e.target.value })}
                                        />
                                    </div>
                                    <div className="form-group">
                                        <label>Tracking Number</label>
                                        <input
                                            type="text"
                                            className="input-group"
                                            value={newShipmentData.trackingNo}
                                            onChange={e => setNewShipmentData({ ...newShipmentData, trackingNo: e.target.value })}
                                        />
                                    </div>
                                </>
                            )}

                            {shipmentType === 'local' && (
                                <div className="grid-cols-2" style={{ gap: '1rem' }}>
                                    <div className="form-group">
                                        <label>Driver Name</label>
                                        <input
                                            type="text"
                                            className="input-group"
                                            value={newShipmentData.driverName}
                                            placeholder="e.g. John Doe"
                                            onChange={e => setNewShipmentData({ ...newShipmentData, driverName: e.target.value })}
                                        />
                                    </div>
                                    <div className="form-group">
                                        <label>Vehicle Plate</label>
                                        <input
                                            type="text"
                                            className="input-group"
                                            value={newShipmentData.vehiclePlate}
                                            placeholder="e.g. ABC 123"
                                            onChange={e => setNewShipmentData({ ...newShipmentData, vehiclePlate: e.target.value })}
                                        />
                                    </div>
                                </div>
                            )}

                            {shipmentType === 'transfer' && (
                                <div className="grid-cols-2" style={{ gap: '1rem' }}>
                                    <div className="form-group">
                                        <label>Source Warehouse</label>
                                        <select
                                            className="input-group"
                                            value={newShipmentData.fromWarehouseId}
                                            onChange={e => setNewShipmentData({ ...newShipmentData, fromWarehouseId: e.target.value })}
                                        >
                                            <option value="">Select Source...</option>
                                            {warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
                                        </select>
                                    </div>
                                    <div className="form-group">
                                        <label>Destination Warehouse</label>
                                        <select
                                            className="input-group"
                                            value={newShipmentData.toWarehouseId}
                                            onChange={e => setNewShipmentData({ ...newShipmentData, toWarehouseId: e.target.value })}
                                        >
                                            <option value="">Select Destination...</option>
                                            {warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
                                        </select>
                                    </div>
                                </div>
                            )}

                            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '1rem', marginTop: '2rem' }}>
                                <button className="btn btn-outline" onClick={() => setShowNewModal(false)}>Cancel</button>
                                <button className="btn btn-primary" onClick={handleCreateShipment}>Create Shipment</button>
                            </div>
                        </div>
                    </div>
                )
            }

            {/* Warehouse Management Modal */}
            {showWarehouseModal && (
                <div className="modal-overlay">
                    <div className="modal-content">
                        <h2 style={{ marginBottom: '1.5rem' }}>Manage Warehouses</h2>

                        <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '2rem' }}>
                            <input
                                type="text" placeholder="Warehouse Name" className="input-group"
                                value={newWarehouseData.name} onChange={e => setNewWarehouseData({ ...newWarehouseData, name: e.target.value })}
                                style={{ flex: 2 }}
                            />
                            <input
                                type="text" placeholder="Location" className="input-group"
                                value={newWarehouseData.location} onChange={e => setNewWarehouseData({ ...newWarehouseData, location: e.target.value })}
                                style={{ flex: 2 }}
                            />
                            <select
                                className="input-group" style={{ flex: 1 }}
                                value={newWarehouseData.type} onChange={e => setNewWarehouseData({ ...newWarehouseData, type: e.target.value })}
                            >
                                <option value="Standard">Standard</option>
                                <option value="Virtual">Virtual</option>
                            </select>
                            <button className="btn btn-primary" onClick={handleCreateWarehouse}>Add</button>
                        </div>

                        <div className="table-responsive" style={{ maxHeight: '300px', overflowY: 'auto' }}>
                            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                <thead>
                                    <tr style={{ borderBottom: '1px solid var(--border-color)', textAlign: 'left' }}>
                                        <th style={{ padding: '0.5rem' }}>Name</th>
                                        <th style={{ padding: '0.5rem' }}>Location</th>
                                        <th style={{ padding: '0.5rem' }}>Type</th>
                                        <th style={{ width: '40px' }}></th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {warehouses.map(w => (
                                        <tr key={w.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                                            <td style={{ padding: '0.5rem' }}>{w.name}</td>
                                            <td style={{ padding: '0.5rem' }}>{w.location || '-'}</td>
                                            <td style={{ padding: '0.5rem' }}>{w.type}</td>
                                            <td>
                                                {isAdmin && (
                                                    <button onClick={() => handleDeleteWarehouse(w.id)} style={{ color: '#ef4444', background: 'none', border: 'none', cursor: 'pointer' }}>
                                                        <Trash2 size={14} />
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                    {warehouses.length === 0 && (
                                        <tr>
                                            <td colSpan={4} style={{ padding: '1rem', textAlign: 'center', color: 'var(--text-muted)' }}>No warehouses found.</td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>

                        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '2rem' }}>
                            <button className="btn btn-outline" onClick={() => setShowWarehouseModal(false)}>Close</button>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}
