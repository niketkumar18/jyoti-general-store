import React, { useState, useEffect, useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { 
  X, 
  Share2, 
  ArrowUpRight, 
  PackagePlus, 
  Calendar, 
  FileText,
  Clock,
  Building2,
  Phone,
  FileSpreadsheet,
  Plus,
  Tag,
  ArrowDownLeft,
  CheckCircle2,
  AlertCircle,
  Camera,
  Download,
  ExternalLink,
  Receipt,
  Eye,
  ShoppingBag,
  Edit,
  Trash2
} from 'lucide-react';
import type { Vendor, VendorLedgerEntry, UnitType } from '../../types';
import { useLanguage } from '../../context/LanguageContext';
import { useSettings } from '../../context/SettingsContext';
import { db } from '../../db';
import { formatCurrency, formatDateTime } from '../../utils/formatters';
import { openWhatsAppVendorLedger } from '../../utils/whatsapp';
import { exportVendorKhataToCsv } from '../../utils/excelExport';
import { matchesVendorLedgerEntry } from '../../utils/syncReconcile';
import { VendorPaymentModal } from './VendorPaymentModal';
import { VendorPurchaseModal } from './VendorPurchaseModal';
import { InvoiceViewModal } from '../bill/InvoiceViewModal';
import { deleteSupplierBill } from '../../utils/billManager';

interface VendorLedgerModalProps {
  isOpen: boolean;
  vendor: Vendor | null;
  onClose: () => void;
  initialTab?: 'LEDGER' | 'BILLS';
}

export const VendorLedgerModal: React.FC<VendorLedgerModalProps> = ({
  isOpen,
  vendor,
  onClose,
  initialTab = 'LEDGER'
}) => {
  const { language, t } = useLanguage();
  const { settings } = useSettings();

  const [activeTab, setActiveTab] = useState<'LEDGER' | 'BILLS'>(initialTab);
  const [activeFilter, setActiveFilter] = useState<'ALL' | 'PURCHASE' | 'PAYMENT'>('ALL');
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [showPurchaseModal, setShowPurchaseModal] = useState(false);
  const [selectedBillImage, setSelectedBillImage] = useState<string | null>(null);
  const [selectedPurchaseEntry, setSelectedPurchaseEntry] = useState<VendorLedgerEntry | null>(null);
  const [entryToEdit, setEntryToEdit] = useState<VendorLedgerEntry | null>(null);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  // Live query for current vendor state (so balance updates immediately)
  const currentVendor = useLiveQuery(
    () => {
      if (!vendor || !vendor.id) return Promise.resolve(null);
      return db.vendors.get(vendor.id);
    },
    [vendor?.id]
  ) || vendor;

  // Live query for ledger entries for this vendor (matches vendorId OR vendorName/firmName)
  const ledgerEntries = useLiveQuery(
    async () => {
      if (!currentVendor) return [];
      const all = await db.vendorLedger.toArray();
      return all
        .filter((entry) => matchesVendorLedgerEntry(currentVendor, entry))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    },
    [currentVendor?.id, currentVendor?.name, currentVendor?.firmName]
  ) || [];

  const effectiveLedgerEntries = useMemo(() => {
    if (ledgerEntries.length > 0) {
      const seen = new Set<string>();
      const list: VendorLedgerEntry[] = [];
      for (const entry of ledgerEntries) {
        const bNum = entry.billNumber ? entry.billNumber.trim().toUpperCase() : '';
        const k = (bNum && entry.type === 'PURCHASE')
          ? `bill_${bNum}`
          : `${entry.type}_${entry.amount}_${(entry.description || '').trim()}`;
        if (!seen.has(k)) {
          seen.add(k);
          list.push(entry);
        }
      }
      return list;
    }
    if (currentVendor && (currentVendor.currentBalance || currentVendor.totalPurchased || currentVendor.totalPaid)) {
      const openingEntry: VendorLedgerEntry = {
        id: -999,
        vendorId: currentVendor.id || 0,
        vendorName: currentVendor.firmName || currentVendor.name,
        type: 'PURCHASE',
        amount: currentVendor.totalPurchased || currentVendor.currentBalance,
        paidAmount: currentVendor.totalPaid || 0,
        dueAmount: currentVendor.currentBalance,
        billNumber: 'OPENING',
        description: currentVendor.address === 'पहले का'
          ? 'पूर्व बकाया खाता हिसाब (Previous Opening Balance)'
          : 'प्रारंभिक उधारी / खाता बैलेंस (Opening Balance)',
        runningBalance: currentVendor.currentBalance,
        createdAt: currentVendor.createdAt || Date.now(),
        syncedToGoogle: true
      };
      return [openingEntry];
    }
    return [];
  }, [ledgerEntries, currentVendor]);

  if (!isOpen || !currentVendor) return null;

  const handleShareWhatsApp = () => {
    openWhatsAppVendorLedger(currentVendor, ledgerEntries, settings);
  };

  const handleExportCsv = () => {
    exportVendorKhataToCsv(currentVendor, ledgerEntries);
  };

  const handleEditPurchase = (entry: VendorLedgerEntry) => {
    setEntryToEdit(entry);
    setShowPurchaseModal(true);
  };

  const handleDeletePurchase = async (entry: VendorLedgerEntry) => {
    if (!entry.id) return;
    const billNum = entry.billNumber || entry.id;
    const confirmMsg = `क्या आप वाकई खरीद बिल #${billNum} (कुल: ₹${entry.amount}) को हटाना चाहते हैं?\n\n• इस बिल का खरीदा गया सामान इन्वेंटरी (Stock) से घट जाएगा।\n• सप्लायर को देना बाकी हिसाब (Debt) स्वतः कम हो जाएगा।`;
    if (!window.confirm(confirmMsg)) return;

    try {
      await deleteSupplierBill(entry.id, settings);
      if (selectedPurchaseEntry?.id === entry.id) {
        setSelectedPurchaseEntry(null);
      }
    } catch (err: any) {
      console.error('Failed to delete supplier bill:', err);
      alert('सप्लायर बिल हटाने में त्रुटि: ' + (err?.message || 'अज्ञात समस्या'));
    }
  };

  const filteredEntries = effectiveLedgerEntries.filter((entry) => {
    if (activeFilter === 'ALL') return true;
    return entry.type === activeFilter;
  });

  const purchaseEntries = effectiveLedgerEntries.filter((entry) => entry.type === 'PURCHASE');

  const getEntryItems = (entry: VendorLedgerEntry) => {
    if (entry.items && entry.items.length > 0) {
      return entry.items;
    }
    if (entry.itemName) {
      const q = entry.itemQuantity || 1;
      const r = entry.unitCostPrice || (entry.amount / q);
      return [
        {
          name: entry.itemName,
          quantity: q,
          unit: entry.itemUnit || ('PCS' as UnitType),
          costPrice: r,
          total: entry.amount
        }
      ];
    }
    return [
      {
        name: entry.description || 'माल खरीद',
        quantity: 1,
        unit: 'नग' as UnitType,
        costPrice: entry.amount,
        total: entry.amount
      }
    ];
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/70 backdrop-blur-sm animate-in fade-in">
      <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[94dvh] flex flex-col overflow-hidden">
        
        {/* Header */}
        <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-indigo-950 text-white p-4 sm:p-5 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-indigo-500/20 text-indigo-300 flex items-center justify-center border border-indigo-400/20">
              <Building2 className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg sm:text-xl font-black tracking-tight">
                  {currentVendor.firmName || currentVendor.name}
                </h2>
                {currentVendor.firmName && (
                  <span className="text-xs bg-indigo-900/60 text-indigo-200 border border-indigo-700/50 px-2 py-0.5 rounded-full font-semibold">
                    {currentVendor.name}
                  </span>
                )}
              </div>
              <div className="text-xs text-slate-300 flex items-center gap-3 mt-0.5">
                {currentVendor.mobile && (
                  <span>📞 {currentVendor.mobile}</span>
                )}
                {currentVendor.category && (
                  <span>🏷️ {currentVendor.category}</span>
                )}
                {currentVendor.address && (
                  <span className="hidden sm:inline">📍 {currentVendor.address}</span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleExportCsv}
              className="p-2 sm:px-3 sm:py-2 bg-slate-800/80 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer"
              title="CSV डाउनलोड करें"
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
              <span className="hidden sm:inline">CSV</span>
            </button>

            <button
              onClick={handleShareWhatsApp}
              className="p-2 sm:px-3 sm:py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all shadow-sm cursor-pointer"
              title="WhatsApp पर हिसाब भेजें"
            >
              <Share2 className="w-4 h-4" />
              <span className="hidden sm:inline">WhatsApp</span>
            </button>

            <button
              onClick={onClose}
              className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Balance Metric Cards */}
        <div className="p-3 sm:p-4 bg-slate-50 border-b border-slate-200 shrink-0">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {/* Current Balance (Owed) */}
            <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-sm">
              <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
                बाकी हिसाब (देना बाकी / Debt)
              </span>
              <p
                className={`text-xl sm:text-2xl font-black mt-0.5 ${
                  currentVendor.currentBalance > 0
                    ? 'text-rose-600'
                    : currentVendor.currentBalance < 0
                    ? 'text-emerald-600'
                    : 'text-slate-700'
                }`}
              >
                {formatCurrency(Math.abs(currentVendor.currentBalance))}
                <span className="text-xs font-semibold ml-1.5 text-slate-500">
                  {currentVendor.currentBalance > 0
                    ? '(देना है)'
                    : currentVendor.currentBalance < 0
                    ? '(एडवांस जमा)'
                    : '(हिसाब चुकता)'}
                </span>
              </p>
              <p className="text-[11px] text-slate-400 mt-1">
                सप्लायर को बकाया भुगतान
              </p>
            </div>

            {/* Total Purchases */}
            <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-sm">
              <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
                कुल माल खरीद (Total Purchases)
              </span>
              <p className="text-xl sm:text-2xl font-black text-slate-900 mt-0.5">
                {formatCurrency(currentVendor.totalPurchased || 0)}
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                कुल खरीद प्रविष्टियाँ: {purchaseEntries.length}
              </p>
            </div>

            {/* Total Paid */}
            <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-sm">
              <span className="text-[11px] font-bold text-emerald-600 uppercase tracking-wider block">
                कुल भुगतान किया (Total Paid)
              </span>
              <p className="text-xl sm:text-2xl font-black text-emerald-700 mt-0.5">
                {formatCurrency(currentVendor.totalPaid || 0)}
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                भुगतान प्रविष्टियाँ: {ledgerEntries.filter(e => e.type === 'PAYMENT').length}
              </p>
            </div>
          </div>

          {/* Tab Switcher & Quick Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2 mt-3 pt-3 border-t border-slate-200/80">
            {/* Primary Tab Pills: Ledger vs Purchase Bills */}
            <div className="flex items-center gap-1.5 bg-slate-200/70 p-1 rounded-2xl border border-slate-300">
              <button
                type="button"
                onClick={() => setActiveTab('LEDGER')}
                className={`py-1.5 px-3 rounded-xl text-xs font-extrabold flex items-center gap-1.5 transition-all cursor-pointer ${
                  activeTab === 'LEDGER'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileText className="w-3.5 h-3.5 text-slate-500" />
                <span>📋 लेन-देन लेजर ({ledgerEntries.length})</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('BILLS')}
                className={`py-1.5 px-3 rounded-xl text-xs font-extrabold flex items-center gap-1.5 transition-all cursor-pointer ${
                  activeTab === 'BILLS'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Receipt className="w-3.5 h-3.5" />
                <span>🧾 खरीद बिल रसीदें ({purchaseEntries.length})</span>
              </button>
            </div>

            {/* Quick Action Buttons */}
            <div className="flex items-center gap-2">
              <button
                onClick={() => setShowPurchaseModal(true)}
                className="py-1.5 px-3 bg-indigo-600 hover:bg-indigo-700 active:scale-95 text-white text-xs font-black rounded-xl shadow-sm flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <PackagePlus className="w-3.5 h-3.5" />
                <span>+ नया माल खरीद बिल</span>
              </button>

              <button
                onClick={() => setShowPaymentModal(true)}
                className="py-1.5 px-3 bg-blue-600 hover:bg-blue-700 active:scale-95 text-white text-xs font-black rounded-xl shadow-sm flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <ArrowUpRight className="w-3.5 h-3.5" />
                <span>रुपये भुगतान करें</span>
              </button>
            </div>
          </div>

          {/* Subfilter for Ledger Tab */}
          {activeTab === 'LEDGER' && (
            <div className="flex items-center gap-1.5 text-xs mt-3 pt-2 border-t border-slate-200/60">
              <span className="text-[11px] font-bold text-slate-500 mr-1">फ़िल्टर:</span>
              <button
                onClick={() => setActiveFilter('ALL')}
                className={`px-2.5 py-1 rounded-lg font-bold transition-all ${
                  activeFilter === 'ALL'
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                }`}
              >
                सभी ({ledgerEntries.length})
              </button>
              <button
                onClick={() => setActiveFilter('PURCHASE')}
                className={`px-2.5 py-1 rounded-lg font-bold transition-all ${
                  activeFilter === 'PURCHASE'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100'
                }`}
              >
                📦 माल खरीद ({purchaseEntries.length})
              </button>
              <button
                onClick={() => setActiveFilter('PAYMENT')}
                className={`px-2.5 py-1 rounded-lg font-bold transition-all ${
                  activeFilter === 'PAYMENT'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100'
                }`}
              >
                💰 भुगतान ({ledgerEntries.filter(e => e.type === 'PAYMENT').length})
              </button>
            </div>
          )}
        </div>

        {/* Tab Content: 1. Ledger Entries */}
        {activeTab === 'LEDGER' && (
          <div className="flex-1 overflow-y-auto p-3 sm:p-5">
            {filteredEntries.length > 0 ? (
              <div className="space-y-3">
                {filteredEntries.map((entry) => {
                  const isPurchase = entry.type === 'PURCHASE';
                  const purchaseItems = isPurchase ? getEntryItems(entry) : [];

                  return (
                    <div
                      key={entry.id}
                      className="bg-white rounded-2xl border border-slate-200 hover:border-slate-300 p-3.5 sm:p-4 shadow-sm transition-all"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                        {/* Left: Type badge + Description + Items */}
                        <div className="flex items-start gap-3 flex-1 min-w-0">
                          <div
                            className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
                              isPurchase
                                ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                                : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            }`}
                          >
                            {isPurchase ? (
                              <PackagePlus className="w-5 h-5" />
                            ) : (
                              <CheckCircle2 className="w-5 h-5" />
                            )}
                          </div>

                          <div className="flex-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`text-[11px] font-black px-2 py-0.5 rounded-md ${
                                  isPurchase
                                    ? 'bg-indigo-100 text-indigo-800'
                                    : 'bg-emerald-100 text-emerald-800'
                                }`}
                              >
                                {isPurchase ? '📦 माल खरीद' : '💰 भुगतान'}
                              </span>
                              <span className="text-xs text-slate-500 font-medium flex items-center gap-1">
                                <Clock className="w-3 h-3" />
                                {formatDateTime(entry.createdAt)}
                              </span>
                              {entry.paymentMode && (
                                <span className="text-[11px] bg-slate-100 text-slate-700 px-2 py-0.2 font-semibold rounded">
                                  {entry.paymentMode === 'CASH' ? 'नकद' : entry.paymentMode === 'UPI' ? 'UPI' : 'बैंक'}
                                </span>
                              )}
                              {entry.billNumber && (
                                <span className="text-[11px] bg-indigo-50 text-indigo-700 font-bold border border-indigo-200 px-2 py-0.2 rounded font-mono">
                                  बिल #{entry.billNumber}
                                </span>
                              )}
                            </div>

                            {/* Item or description */}
                            <div className="mt-1">
                              <div className="font-extrabold text-slate-900 text-sm sm:text-base">
                                {isPurchase ? (entry.itemName || 'सप्लायर माल खरीद') : (entry.description || 'सप्लायर भुगतान')}
                              </div>
                              {entry.referenceNo && (
                                <div className="text-xs text-slate-500 mt-0.5">
                                  UTR / Ref: {entry.referenceNo}
                                </div>
                              )}
                            </div>

                            {/* Itemized purchased products display */}
                            {isPurchase && purchaseItems.length > 0 && (
                              <div className="mt-2 space-y-1.5">
                                <div className="text-[11px] font-bold text-indigo-900 flex items-center gap-1">
                                  <ShoppingBag className="w-3.5 h-3.5 text-indigo-600" />
                                  <span>खरीदा गया सामान ({purchaseItems.length} प्रकार के आइटम):</span>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                  {purchaseItems.map((it, idx) => (
                                    <span
                                      key={idx}
                                      className="inline-flex items-center gap-1.5 bg-indigo-50 hover:bg-indigo-100/70 border border-indigo-200/90 text-indigo-950 px-2 py-1 rounded-lg text-xs font-medium shadow-2xs"
                                    >
                                      <span className="font-bold text-slate-900">{it.name}</span>
                                      <span className="bg-indigo-200/70 text-indigo-900 px-1.5 py-0.2 rounded font-bold text-[10px]">
                                        {it.quantity} {it.unit}
                                      </span>
                                      <span className="text-indigo-800 font-semibold text-[11px]">
                                        @ ₹{it.costPrice} = ₹{Math.round(it.total)}
                                      </span>
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}

                            {/* Action Buttons: View Full Bill, Edit, Delete & Attached Photo */}
                            {isPurchase && (
                              <div className="mt-2.5 flex items-center gap-2 flex-wrap">
                                <button
                                  type="button"
                                  onClick={() => setSelectedPurchaseEntry(entry)}
                                  className="inline-flex items-center gap-1.5 text-xs font-extrabold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 active:scale-95 px-3 py-1.5 rounded-xl border border-indigo-200 transition-all cursor-pointer shadow-xs"
                                >
                                  <Receipt className="w-3.5 h-3.5 text-indigo-600" />
                                  <span>🧾 पूरी बिल रसीद देखें व डाउनलोड</span>
                                </button>

                                {entry.id && entry.id > 0 && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => handleEditPurchase(entry)}
                                      className="inline-flex items-center gap-1 text-xs font-extrabold text-amber-800 bg-amber-50 hover:bg-amber-100 active:scale-95 px-2.5 py-1.5 rounded-xl border border-amber-200 transition-colors cursor-pointer"
                                      title="बिल में छूटे हुए सामान जोड़ें या बदलें"
                                    >
                                      <Edit className="w-3.5 h-3.5 text-amber-600" />
                                      <span>✏️ एडिट</span>
                                    </button>

                                    <button
                                      type="button"
                                      onClick={() => handleDeletePurchase(entry)}
                                      className="inline-flex items-center gap-1 text-xs font-extrabold text-rose-800 bg-rose-50 hover:bg-rose-100 active:scale-95 px-2.5 py-1.5 rounded-xl border border-rose-200 transition-colors cursor-pointer"
                                      title="बिल हटाएं"
                                    >
                                      <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                                      <span>🗑️ हटाएं</span>
                                    </button>
                                  </>
                                )}

                                {entry.billImageUrl && (
                                  <button
                                    type="button"
                                    onClick={() => setSelectedBillImage(entry.billImageUrl!)}
                                    className="inline-flex items-center gap-1 text-xs font-extrabold bg-purple-100 hover:bg-purple-200 text-purple-900 px-2.5 py-1.5 rounded-xl border border-purple-200 transition-colors cursor-pointer"
                                    title="सप्लायर का मूल पर्चा फोटो देखें"
                                  >
                                    <Camera className="w-3.5 h-3.5 text-purple-700" />
                                    <span>📸 मूल पर्चा फोटो</span>
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Right: Amounts & Remaining Balance */}
                        <div className="text-left sm:text-right shrink-0 bg-slate-50 sm:bg-transparent p-2.5 sm:p-0 rounded-xl sm:rounded-none">
                          <div className="text-xs text-slate-500 font-semibold">
                            {isPurchase ? 'कुल खरीद लागत' : 'भुगतान राशि'}
                          </div>
                          <div
                            className={`text-lg sm:text-xl font-black ${
                              isPurchase ? 'text-indigo-950' : 'text-emerald-700'
                            }`}
                          >
                            {formatCurrency(entry.amount)}
                          </div>

                          {/* If purchase had partial paid & remaining due */}
                          {isPurchase && (
                            <div className="text-xs space-y-0.5 mt-0.5">
                              <span className="text-emerald-700 font-bold mr-2">
                                दिया: {formatCurrency(entry.paidAmount || 0)}
                              </span>
                              {(entry.dueAmount || 0) > 0 && (
                                <span className="text-rose-600 font-extrabold">
                                  बाकी: {formatCurrency(entry.dueAmount || 0)}
                                </span>
                              )}
                            </div>
                          )}

                          {typeof entry.runningBalance === 'number' && (
                            <div className="text-[11px] text-slate-500 font-medium mt-1">
                              खाता बकाया: <span className="font-bold text-slate-700">{formatCurrency(entry.runningBalance)}</span>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="text-center py-16 text-slate-400">
                <Building2 className="w-12 h-12 mx-auto text-slate-300 mb-2" />
                <p className="font-bold text-slate-600">कोई लेन-देन नहीं मिला</p>
                <p className="text-xs text-slate-400 mt-1">
                  इस सप्लायर से नया माल खरीद या भुगतान दर्ज करें।
                </p>
              </div>
            )}
          </div>
        )}

        {/* Tab Content: 2. Purchase Bills Table (Matching Customer Billing Module) */}
        {activeTab === 'BILLS' && (
          <div className="p-3 sm:p-4 overflow-y-auto flex-1 min-h-0">
            <div className="border border-slate-200 rounded-2xl overflow-x-auto shadow-sm">
              <table className="w-full text-left text-xs sm:text-sm min-w-[620px]">
                <thead className="bg-slate-100 text-slate-700 font-bold uppercase text-[11px] border-b border-slate-200">
                  <tr>
                    <th className="p-2.5 sm:p-3">बिल # एवं तारीख</th>
                    <th className="p-2.5 sm:p-3">खरीदा गया सामान (Items & Qty)</th>
                    <th className="p-2.5 sm:p-3 text-right">कुल खरीद (Cost)</th>
                    <th className="p-2.5 sm:p-3 text-right">चुकाया (Paid)</th>
                    <th className="p-2.5 sm:p-3 text-right text-rose-600">देना बाकी (Due)</th>
                    <th className="p-2.5 sm:p-3 text-center">कार्रवाई</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {purchaseEntries.length > 0 ? (
                    purchaseEntries.map((entry) => {
                      const itemsList = getEntryItems(entry);
                      const billNo = entry.billNumber || `PUR-${entry.id}`;
                      return (
                        <tr key={entry.id} className="hover:bg-slate-50 transition-colors">
                          <td className="p-2.5 sm:p-3 align-top whitespace-nowrap">
                            <div className="font-extrabold text-indigo-900 font-mono">
                              #{billNo}
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              {formatDateTime(entry.createdAt, language)}
                            </div>
                            <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 inline-block mt-1">
                              {entry.paymentMode || 'CASH'}
                            </span>
                          </td>

                          <td className="p-2.5 sm:p-3 align-top">
                            <div className="text-xs font-semibold text-slate-800">
                              {itemsList.length} प्रकार के सामान:
                            </div>
                            <div className="flex flex-wrap gap-1 mt-1">
                              {itemsList.map((it, idx) => (
                                <span
                                  key={idx}
                                  className="inline-block bg-slate-100 text-slate-800 text-[10px] px-2 py-0.5 rounded font-medium"
                                >
                                  {it.name} ({it.quantity} {it.unit} @ ₹{it.costPrice})
                                </span>
                              ))}
                            </div>
                          </td>

                          <td className="p-2.5 sm:p-3 text-right font-black text-slate-900 align-top">
                            {formatCurrency(entry.amount)}
                          </td>

                          <td className="p-2.5 sm:p-3 text-right font-bold text-emerald-700 align-top">
                            {formatCurrency(entry.paidAmount || 0)}
                          </td>

                          <td className="p-2.5 sm:p-3 text-right font-bold text-rose-600 align-top">
                            {(entry.dueAmount || 0) > 0 ? formatCurrency(entry.dueAmount || 0) : '—'}
                          </td>

                          <td className="p-2.5 sm:p-3 text-center align-top whitespace-nowrap">
                            <div className="flex items-center justify-center gap-1.5">
                              <button
                                onClick={() => setSelectedPurchaseEntry(entry)}
                                className="py-1 px-2.5 bg-indigo-600 hover:bg-indigo-700 active:scale-95 text-white text-[11px] font-bold rounded-lg shadow-2xs flex items-center gap-1 transition-all cursor-pointer"
                                title="बिल पर्ची देखें व डाउनलोड करें"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>देखें</span>
                              </button>

                              <button
                                onClick={() => handleEditPurchase(entry)}
                                className="py-1 px-2.5 bg-amber-500 hover:bg-amber-600 active:scale-95 text-white text-[11px] font-bold rounded-lg shadow-2xs flex items-center gap-1 transition-all cursor-pointer"
                                title="बिल में छूटे हुए सामान जोड़ें या बदलें"
                              >
                                <Edit className="w-3.5 h-3.5" />
                                <span>एडिट</span>
                              </button>

                              <button
                                onClick={() => handleDeletePurchase(entry)}
                                className="py-1 px-2 bg-rose-500 hover:bg-rose-600 active:scale-95 text-white text-[11px] font-bold rounded-lg shadow-2xs flex items-center gap-1 transition-all cursor-pointer"
                                title="बिल हटाएं (स्टॉक व बकाया वापस होगा)"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>हटाएं</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr>
                      <td colSpan={6} className="text-center py-12 text-slate-400">
                        <Receipt className="w-8 h-8 mx-auto text-slate-300 mb-1" />
                        <p className="font-semibold text-xs">कोई माल खरीद बिल उपलब्ध नहीं है</p>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="p-3 sm:p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between shrink-0">
          <div className="text-xs text-slate-500 font-medium">
            सप्लायर खाता - कुल प्रविष्टियाँ: <span className="font-bold text-slate-800">{ledgerEntries.length}</span> • खरीद बिल: <span className="font-bold text-indigo-700">{purchaseEntries.length}</span>
          </div>
          <button
            onClick={onClose}
            className="py-2 px-4 bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-xs rounded-xl transition-all cursor-pointer"
          >
            बंद करें (Close)
          </button>
        </div>
      </div>

      {/* Submodals */}
      <VendorPurchaseModal
        isOpen={showPurchaseModal}
        initialVendorId={currentVendor.id}
        entryToEdit={entryToEdit}
        onClose={() => {
          setShowPurchaseModal(false);
          setEntryToEdit(null);
        }}
        onPurchaseComplete={(createdEntry) => {
          if (createdEntry) {
            setSelectedPurchaseEntry(createdEntry);
          }
          setEntryToEdit(null);
        }}
      />

      <VendorPaymentModal
        isOpen={showPaymentModal}
        vendor={currentVendor}
        onClose={() => setShowPaymentModal(false)}
      />

      {/* Shared Billing Module: Vendor Purchase Bill Modal */}
      <InvoiceViewModal
        isOpen={Boolean(selectedPurchaseEntry)}
        vendorBill={
          selectedPurchaseEntry && currentVendor
            ? { entry: selectedPurchaseEntry, vendor: currentVendor }
            : null
        }
        onClose={() => setSelectedPurchaseEntry(null)}
        onEdit={() => {
          if (selectedPurchaseEntry) {
            const toEdit = selectedPurchaseEntry;
            setSelectedPurchaseEntry(null);
            handleEditPurchase(toEdit);
          }
        }}
        onDelete={() => {
          if (selectedPurchaseEntry) {
            handleDeletePurchase(selectedPurchaseEntry);
          }
        }}
      />

      {/* Bill Image Viewer Modal */}
      {selectedBillImage && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-3 sm:p-5 bg-black/85 backdrop-blur-sm animate-in fade-in">
          <div className="relative max-w-3xl w-full max-h-[90vh] bg-slate-900 rounded-3xl overflow-hidden shadow-2xl flex flex-col">
            <div className="p-4 bg-slate-800 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Camera className="w-5 h-5 text-purple-400" />
                <h3 className="font-black text-sm sm:text-base">सप्लायर बिल / पर्चा फोटो</h3>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href={selectedBillImage}
                  download="Vendor_Bill.jpg"
                  className="py-1 px-3 bg-slate-700 hover:bg-slate-600 text-white rounded-lg text-xs font-bold flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>डाउनलोड</span>
                </a>
                <button
                  onClick={() => setSelectedBillImage(null)}
                  className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-white/10 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto p-3 flex items-center justify-center bg-black/40">
              <img
                src={selectedBillImage}
                alt="Full Vendor Bill"
                className="max-h-[75vh] w-auto object-contain rounded-xl shadow-lg"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
