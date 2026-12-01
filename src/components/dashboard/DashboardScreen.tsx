import React, { useState, useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { 
  TrendingUp, 
  TrendingDown, 
  Users, 
  Building2, 
  Package, 
  ShoppingCart, 
  ArrowUpRight, 
  ArrowDownLeft, 
  Clock, 
  AlertTriangle, 
  Plus, 
  Receipt, 
  Scale, 
  Crown,
  ChevronRight,
  PackagePlus,
  Calculator,
  Calendar,
  Wallet,
  Gift,
  Monitor,
  CheckCircle2,
  FileText,
  X,
  CreditCard,
  UserPlus
} from 'lucide-react';
import { db } from '../../db';
import { isHistoricalPastInvoice } from '../../db/seedData';
import type { ActiveTab } from '../common/Navbar';
import type { Customer, Vendor, Invoice, LedgerEntry, VendorLedgerEntry } from '../../types';
import { useLanguage } from '../../context/LanguageContext';
import { useSettings } from '../../context/SettingsContext';
import { formatCurrency, formatDateTime } from '../../utils/formatters';
import { parseDateCell } from '../../utils/googleSheetsSync';
import { getVendorLedgerDedupKey, normalizeInvoiceNumber } from '../../utils/syncReconcile';
import { deleteCustomerInvoice } from '../../utils/billManager';
import { VendorPurchaseModal } from '../khata/VendorPurchaseModal';
import { ReceivePaymentModal } from '../khata/ReceivePaymentModal';
import { CalculatorModal } from '../common/CalculatorModal';
import { CustomerLedgerModal } from '../khata/CustomerLedgerModal';
import { VendorLedgerModal } from '../khata/VendorLedgerModal';
import { InvoiceViewModal } from '../bill/InvoiceViewModal';
import { CustomerBillEditModal } from '../bill/CustomerBillEditModal';

interface DashboardScreenProps {
  onNavigate: (tab: ActiveTab) => void;
}

export const DashboardScreen: React.FC<DashboardScreenProps> = ({ onNavigate }) => {
  const { language, t } = useLanguage();
  const { settings, isSyncing, forceResetFromCloud } = useSettings();

  // Modals state
  const [isVendorPurchaseModalOpen, setIsVendorPurchaseModalOpen] = useState(false);
  const [isReceivePaymentOpen, setIsReceivePaymentOpen] = useState(false);
  const [isCalculatorOpen, setIsCalculatorOpen] = useState(false);
  const [selectedCustomerForReceive, setSelectedCustomerForReceive] = useState<Customer | null>(null);
  const [showQuickActionMenu, setShowQuickActionMenu] = useState(false);
  const [showBanner, setShowBanner] = useState(true);
  const [dateFilter, setDateFilter] = useState<'TODAY' | 'ALL'>('TODAY');
  const [dashboardViewTab, setDashboardViewTab] = useState<'TRANSACTIONS' | 'CUSTOMERS' | 'VENDORS'>('TRANSACTIONS');
  const [selectedCustomerForLedger, setSelectedCustomerForLedger] = useState<Customer | null>(null);
  const [selectedVendorForLedger, setSelectedVendorForLedger] = useState<Vendor | null>(null);
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [invoiceToEdit, setInvoiceToEdit] = useState<Invoice | null>(null);

  // Live queries
  const invoices = useLiveQuery(() => db.invoices.toArray()) || [];
  const customers = useLiveQuery(() => db.customers.toArray()) || [];
  const vendors = useLiveQuery(() => db.vendors.toArray()) || [];
  const inventoryItems = useLiveQuery(() => db.items.toArray()) || [];
  const vendorLedgerEntries = useLiveQuery(() => db.vendorLedger.reverse().sortBy('createdAt')) || [];
  const customerLedgerEntries = useLiveQuery(() => db.ledger.reverse().sortBy('createdAt')) || [];

  // Date boundaries
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

  // Inventory Cost Map
  const itemCostMap = useMemo(() => {
    const map = new Map<number, number>();
    inventoryItems.forEach((item) => {
      if (item.id) map.set(item.id, item.costPrice || 0);
    });
    return map;
  }, [inventoryItems]);

  // Financial Metrics (आप लेंगे, आप देंगे, स्टॉक, बिक्री, बैलेंस)
  const metrics = useMemo(() => {
    // 1. आप लेंगे (Customer Receivables)
    const aapLenge = customers.reduce(
      (sum, c) => sum + (c.currentBalance > 0 ? c.currentBalance : 0),
      0
    );

    // 2. आप देंगे (Vendor Payables)
    const aapDenge = vendors.reduce(
      (sum, v) => sum + (v.currentBalance > 0 ? v.currentBalance : 0),
      0
    );

    // 3. स्टॉक का मूल्य (Inventory Asset Value)
    const stockValuation = inventoryItems.reduce(
      (sum, item) => sum + ((item.costPrice || item.salePrice) * (item.stockQty || 0)),
      0
    );

    // 4. बिक्री (Sales)
    let todaySales = 0;
    let allTimeSales = 0;
    let totalCashReceived = 0;
    let totalUpiReceived = 0;

    const seenInvNums = new Set<string>();

    invoices.forEach((inv) => {
      const invNum = inv.invoiceNumber ? normalizeInvoiceNumber(inv.invoiceNumber) : `id_${inv.id}`;
      if (seenInvNums.has(invNum)) return;
      seenInvNums.add(invNum);

      allTimeSales += inv.grandTotal;
      const invCreatedAt = parseDateCell(inv.createdAt);
      const isPastInv = isHistoricalPastInvoice(invNum);

      // Only count as today's sale if created after start of today AND not a historical past invoice
      if (invCreatedAt >= startOfToday && !isPastInv) {
        todaySales += inv.grandTotal;
      }
      if (inv.paymentMethod === 'CASH') totalCashReceived += inv.paidAmount;
      else if (inv.paymentMethod === 'UPI') totalUpiReceived += inv.paidAmount;
      else if (inv.paymentMethod === 'SPLIT') {
        totalCashReceived += (inv.paidAmount / 2);
        totalUpiReceived += (inv.paidAmount / 2);
      }
    });

    // 5. कुल बैलेंस (Cash + Bank Balance)
    const totalBalance = totalCashReceived + totalUpiReceived;

    return {
      aapLenge,
      aapDenge,
      stockValuation,
      todaySales,
      allTimeSales,
      totalBalance
    };
  }, [customers, vendors, inventoryItems, invoices, startOfToday]);

  // Unified Transactions List (Customers + Vendors combined)
  const allTransactions = useMemo(() => {
    type UnifiedTx = {
      id: string;
      title: string;
      subtitle: string;
      date: number;
      amount: number;
      type: 'INVOICE' | 'CUSTOMER_PAYMENT' | 'VENDOR_PURCHASE' | 'VENDOR_PAYMENT';
      isDue: boolean;
      dueAmount?: number;
      rawCustomer?: Customer;
      rawInvoice?: Invoice;
      rawVendor?: Vendor;
    };

    const customerMapByName = new Map<string, Customer>();
    const customerMapByMobile = new Map<string, Customer>();
    customers.forEach((c) => {
      if (c.name) customerMapByName.set(c.name.trim().toLowerCase(), c);
      if (c.mobile) customerMapByMobile.set(c.mobile.trim(), c);
    });

    const vendorMapByName = new Map<string, Vendor>();
    vendors.forEach((v) => {
      if (v.name) vendorMapByName.set(v.name.trim().toLowerCase(), v);
      if (v.firmName) vendorMapByName.set(v.firmName.trim().toLowerCase(), v);
    });

    const list: UnifiedTx[] = [];
    const seenTxInvs = new Set<string>();
    const seenCustPayKeys = new Set<string>();
    const seenVLKeys = new Set<string>();

    // Invoices
    invoices.forEach((inv) => {
      const invNum = inv.invoiceNumber ? normalizeInvoiceNumber(inv.invoiceNumber) : `id_${inv.id}`;
      if (seenTxInvs.has(invNum)) return;
      seenTxInvs.add(invNum);

      const isDue = inv.dueAmount > 0;
      const cMob = inv.customerMobile?.trim();
      const cName = inv.customerName?.trim().toLowerCase();
      const matchedCust = (cMob && customerMapByMobile.get(cMob)) || (cName && customerMapByName.get(cName));
      list.push({
        id: `inv-${inv.id}`,
        title: inv.customerName || 'नकद ग्राहक (Walk-in)',
        subtitle: `बिल इनवॉइस #${inv.invoiceNumber}`,
        date: parseDateCell(inv.createdAt),
        amount: inv.grandTotal,
        type: 'INVOICE',
        isDue,
        dueAmount: inv.dueAmount,
        rawInvoice: inv,
        rawCustomer: matchedCust
      });
    });

    // Customer payments
    customerLedgerEntries.forEach((e) => {
      if (e.type === 'CREDIT') {
        const cName = e.customerName?.trim().toLowerCase();
        const ts = parseDateCell(e.createdAt);
        const payKey = `${cName}_${e.amount}_${(e.paymentMode || '').trim()}_${(e.description || '').trim()}_${Math.floor(ts / 60000)}`;
        if (seenCustPayKeys.has(payKey)) return;
        seenCustPayKeys.add(payKey);
        const matchedCust = cName ? customerMapByName.get(cName) : undefined;
        list.push({
          id: `pay-${e.id}`,
          title: e.customerName,
          subtitle: `पेमेंट-इन जमा (${e.paymentMode || 'नकद'})`,
          date: ts,
          amount: e.amount,
          type: 'CUSTOMER_PAYMENT',
          isDue: false,
          rawCustomer: matchedCust
        });
      }
    });

    // Vendor purchases & payments (deduplicated)
    vendorLedgerEntries.forEach((v) => {
      const vlKey = getVendorLedgerDedupKey(v);
      if (seenVLKeys.has(vlKey)) return;
      seenVLKeys.add(vlKey);

      const vName = v.vendorName?.trim().toLowerCase();
      const matchedVend = vName ? vendorMapByName.get(vName) : undefined;
      if (v.type === 'PURCHASE') {
        list.push({
          id: `vp-${v.id}`,
          title: v.vendorName,
          subtitle: `माल खरीद: ${v.itemName || v.description} ${v.billNumber ? `(#${v.billNumber})` : ''}`,
          date: parseDateCell(v.createdAt),
          amount: v.amount,
          type: 'VENDOR_PURCHASE',
          isDue: (v.dueAmount || 0) > 0,
          dueAmount: v.dueAmount,
          rawVendor: matchedVend
        });
      } else if (v.type === 'PAYMENT') {
        list.push({
          id: `vpay-${v.id}`,
          title: v.vendorName,
          subtitle: `सप्लायर भुगतान: ${v.description || 'कैश/ऑनलाइन'}`,
          date: parseDateCell(v.createdAt),
          amount: v.amount,
          type: 'VENDOR_PAYMENT',
          isDue: false,
          rawVendor: matchedVend
        });
      }
    });

    // Sort newest first
    list.sort((a, b) => b.date - a.date);

    if (dateFilter === 'TODAY') {
      return list.filter((tx) => tx.date >= startOfToday);
    }
    return list.slice(0, 30);
  }, [invoices, customers, vendors, customerLedgerEntries, vendorLedgerEntries, dateFilter, startOfToday]);

  return (
    <div className="max-w-2xl mx-auto p-3 sm:p-5 space-y-4 pb-28 animate-in fade-in duration-200">
      {/* ========================================================================= */}
      {/* 1. TOP HEADER (BRAND & QUICK SHORTCUTS)                                    */}
      {/* ========================================================================= */}
      <div className="flex items-center justify-between pt-1">
        <div className="flex items-center gap-1.5 cursor-pointer">
          <h1 className="text-base sm:text-lg font-black tracking-tight text-slate-900 uppercase">
            {settings.shopName?.toUpperCase().startsWith('M/S')
              ? settings.shopName
              : `M/S ${settings.shopName || 'JYOTI GENERAL STORE'}`}
          </h1>
          <span className="text-slate-400 text-xs">▼</span>
        </div>

        {/* Quick App Icons (Calculator, Gift, Desktop View) */}
        <div className="flex items-center gap-3 text-indigo-900">
          <button
            onClick={() => setIsCalculatorOpen(true)}
            className="p-1.5 rounded-full hover:bg-slate-100 text-slate-700 transition-colors cursor-pointer"
            title="किराना कैलकुलेटर (Calculator)"
          >
            <Calculator className="w-5 h-5 text-indigo-700" />
          </button>
          <button
            onClick={() => onNavigate('inventory')}
            className="p-1.5 rounded-full hover:bg-slate-100 text-slate-700 transition-colors"
            title="स्टॉक व ऑफर्स"
          >
            <Gift className="w-5 h-5 text-indigo-700" />
          </button>
          <button
            onClick={() => onNavigate('reports')}
            className="p-1.5 rounded-full hover:bg-slate-100 text-slate-700 transition-colors"
            title="डेस्कटॉप / रिपोर्ट्स"
          >
            <Monitor className="w-5 h-5 text-indigo-700" />
          </button>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* 2. PROMO BANNER (Google Sheet One Source of Truth)                         */}
      {/* ========================================================================= */}
      {showBanner && (
        <div className="bg-gradient-to-r from-emerald-800 to-teal-900 text-white rounded-2xl p-3.5 sm:p-4 shadow-md relative overflow-hidden">
          <button
            onClick={() => setShowBanner(false)}
            className="absolute top-2 right-2 text-white/70 hover:text-white p-1 rounded-full text-xs"
          >
            <X className="w-4 h-4" />
          </button>
          <div className="pr-6 space-y-2">
            <div className="flex items-center gap-1.5 font-bold text-xs sm:text-sm">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse"></span>
              <span>🟢 Google Sheet डेटाबेस (One Source of Truth) सक्रिय है!</span>
            </div>
            <p className="text-xs text-emerald-100">
              लैपटॉप, मोबाइल या सीधे Google Sheet में सामान, ग्राहक या बिल अपडेट करें — सब जगह तुरंत लाइव दिखेगा।
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {settings.googleSheetDocumentUrl && (
                <a
                  href={settings.googleSheetDocumentUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="px-3.5 py-1.5 bg-emerald-300 hover:bg-emerald-200 active:scale-95 text-emerald-950 font-black text-xs rounded-lg transition-all inline-flex items-center gap-1 shadow-sm cursor-pointer"
                >
                  <span>📊 Google Sheet खोलें ↗</span>
                </a>
              )}
              <button
                onClick={async () => {
                  const msg = await forceResetFromCloud();
                  alert(msg);
                }}
                disabled={isSyncing}
                title="Google Sheet से पूरा डेटा दोबारा लोड करें"
                className="px-3.5 py-1.5 bg-amber-400 hover:bg-amber-300 active:scale-95 text-amber-950 font-black text-xs rounded-lg transition-all inline-flex items-center gap-1 shadow-sm cursor-pointer disabled:opacity-50"
              >
                <span>{isSyncing ? 'सिंक हो रहा है...' : '⚡ सभी डिवाइस एक समान करें (Force Cloud Sync)'}</span>
              </button>
              <button
                onClick={() => onNavigate('settings')}
                className="px-3 py-1.5 bg-white/15 hover:bg-white/25 active:scale-95 text-white font-bold text-xs rounded-lg transition-all inline-flex items-center gap-1 cursor-pointer"
              >
                <span>सेटिंग्स →</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 3. CORE 6-GRID FINANCIAL CARDS (EXACT MATCH TO USER SCREENSHOT)          */}
      {/* ========================================================================= */}
      <div className="grid grid-cols-2 gap-3">
        {/* CARD 1: आप लेंगे (RECEIVABLES) - LIGHT GREEN */}
        <div
          onClick={() => {
            setDashboardViewTab('CUSTOMERS');
          }}
          className={`bg-[#EDF8F2] border ${
            dashboardViewTab === 'CUSTOMERS' ? 'border-emerald-600 ring-2 ring-emerald-500/30 shadow-md' : 'border-[#CDEEDC] shadow-2xs'
          } rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between hover:shadow-sm cursor-pointer transition-all active:scale-[0.98] group`}
        >
          <div className="flex items-start justify-between">
            <p className="text-xl sm:text-2xl font-black text-slate-900">
              {formatCurrency(metrics.aapLenge)}
            </p>
            <ChevronRight className="w-4 h-4 text-emerald-600 group-hover:translate-x-0.5 transition-transform" />
          </div>
          <div className="mt-2 flex items-center justify-between">
            <div className="flex items-center gap-1 text-emerald-800 font-extrabold text-xs sm:text-sm">
              <span>आप लेंगे</span>
              <span className="text-emerald-700 text-base font-black">↓</span>
            </div>
            <span className="text-[10px] font-bold text-emerald-800 bg-emerald-100/90 px-1.5 py-0.5 rounded">
              {customers.filter(c => c.currentBalance > 0).length} ग्राहक
            </span>
          </div>
        </div>

        {/* CARD 2: आप देंगे (PAYABLES) - LIGHT PINK */}
        <div
          onClick={() => {
            setDashboardViewTab('VENDORS');
          }}
          className={`bg-[#FDEEED] border ${
            dashboardViewTab === 'VENDORS' ? 'border-rose-500 ring-2 ring-rose-500/30 shadow-md' : 'border-[#F9D2D0] shadow-2xs'
          } rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between hover:shadow-sm cursor-pointer transition-all active:scale-[0.98] group`}
        >
          <div className="flex items-start justify-between">
            <p className="text-xl sm:text-2xl font-black text-slate-900">
              {formatCurrency(metrics.aapDenge)}
            </p>
            <ChevronRight className="w-4 h-4 text-rose-600 group-hover:translate-x-0.5 transition-transform" />
          </div>
          <div className="mt-2 flex items-center justify-between">
            <div className="flex items-center gap-1 text-rose-700 font-extrabold text-xs sm:text-sm">
              <span>आप देंगे</span>
              <span className="text-rose-600 text-base font-black">↑</span>
            </div>
            <span className="text-[10px] font-bold text-rose-800 bg-rose-100/90 px-1.5 py-0.5 rounded">
              {vendors.filter(v => v.currentBalance > 0).length} सप्लायर
            </span>
          </div>
        </div>

        {/* CARD 3: स्टॉक का मूल्य (STOCK ASSET) - WHITE CARD */}
        <div
          onClick={() => onNavigate('inventory')}
          className="bg-white border border-slate-200 rounded-2xl p-3.5 flex flex-col justify-between shadow-2xs hover:border-slate-300 cursor-pointer transition-all group"
        >
          <div className="flex items-start justify-between">
            <div>
              <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                स्टॉक का मूल्य
              </p>
              <p className="text-base sm:text-lg font-black text-slate-900 mt-0.5">
                {formatCurrency(metrics.stockValuation)}
              </p>
            </div>
            <ChevronRight className="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform" />
          </div>
          <p className="text-[11px] text-slate-500 mt-1">
            {inventoryItems.length} आइटम्स का कुल मूल्य
          </p>
        </div>

        {/* CARD 4: बिक्री (TODAY'S SALE) - WHITE CARD */}
        <div
          onClick={() => onNavigate('reports')}
          className="bg-white border border-slate-200 rounded-2xl p-3.5 flex flex-col justify-between shadow-2xs hover:border-slate-300 cursor-pointer transition-all group"
        >
          <div className="flex items-start justify-between">
            <div>
              <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                आज की बिक्री
              </p>
              <p className="text-base sm:text-lg font-black text-slate-900 mt-0.5">
                {formatCurrency(metrics.todaySales)}
              </p>
            </div>
            <ChevronRight className="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform" />
          </div>
          <p className="text-[11px] text-slate-500 mt-1">
            ऑल-टाइम: {formatCurrency(metrics.allTimeSales)}
          </p>
        </div>

        {/* CARD 5: कुल बैलेंस (CASH + BANK) - WHITE CARD */}
        <div
          onClick={() => onNavigate('reports')}
          className="bg-white border border-slate-200 rounded-2xl p-3.5 flex flex-col justify-between shadow-2xs hover:border-slate-300 cursor-pointer transition-all group"
        >
          <div className="flex items-start justify-between">
            <div>
              <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                कुल बैलेंस
              </p>
              <p className="text-base sm:text-lg font-black text-slate-900 mt-0.5">
                {formatCurrency(metrics.totalBalance)}
              </p>
            </div>
            <ChevronRight className="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform" />
          </div>
          <p className="text-[11px] text-slate-500 mt-1">
            कैश + ऑनलाइन बैलेंस
          </p>
        </div>

        {/* CARD 6: रिपोर्ट (REPORTS & PROFIT) - WHITE CARD */}
        <div
          onClick={() => onNavigate('reports')}
          className="bg-white border border-slate-200 rounded-2xl p-3.5 flex flex-col justify-between shadow-2xs hover:border-slate-300 cursor-pointer transition-all group"
        >
          <div className="flex items-start justify-between">
            <div>
              <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                रिपोर्ट
              </p>
              <p className="text-base sm:text-lg font-black text-slate-900 mt-0.5">
                दुकान ऑडिट
              </p>
            </div>
            <ChevronRight className="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform" />
          </div>
          <p className="text-[11px] text-slate-500 mt-1">
            सेल्स, पार्टी, मुनाफा...
          </p>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* 4. UNLIMITED REPORTS STRIP (CROWN PROMO)                                  */}
      {/* ========================================================================= */}
      <div
        onClick={() => onNavigate('reports')}
        className="bg-white border border-slate-200 hover:border-amber-400 rounded-2xl p-3.5 flex items-center justify-between cursor-pointer transition-all shadow-2xs"
      >
        <div className="flex items-center gap-2.5">
          <Crown className="w-5 h-5 text-amber-500 fill-amber-400" />
          <span className="text-xs sm:text-sm font-extrabold text-slate-900">
            विस्तृत दैनिक व मासिक मुनाफा रिपोर्ट्स देखें
          </span>
        </div>
        <ChevronRight className="w-4 h-4 text-slate-400" />
      </div>

      {/* ========================================================================= */}
      {/* 5. TABBED SECTION (TRANSACTIONS | CUSTOMERS | SUPPLIERS)                   */}
      {/* ========================================================================= */}
      <div className="space-y-3 pt-1">
        {/* Navigation Tabs */}
        <div className="flex items-center justify-between gap-1 overflow-x-auto pb-0.5">
          <div className="flex items-center bg-slate-100 p-1 rounded-xl gap-1">
            <button
              onClick={() => setDashboardViewTab('TRANSACTIONS')}
              className={`px-3 py-1.5 rounded-lg text-xs font-black transition-all cursor-pointer flex items-center gap-1.5 ${
                dashboardViewTab === 'TRANSACTIONS'
                  ? 'bg-white text-indigo-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <span>📋 लेन-देन</span>
              <span className="text-[10px] px-1.5 py-0.2 bg-slate-200 rounded-full font-bold">
                {allTransactions.length}
              </span>
            </button>
            <button
              onClick={() => setDashboardViewTab('CUSTOMERS')}
              className={`px-3 py-1.5 rounded-lg text-xs font-black transition-all cursor-pointer flex items-center gap-1.5 ${
                dashboardViewTab === 'CUSTOMERS'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <span>👥 ग्राहक ग्रिड</span>
              <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-bold ${
                dashboardViewTab === 'CUSTOMERS' ? 'bg-emerald-700 text-white' : 'bg-slate-200 text-slate-700'
              }`}>
                {customers.length}
              </span>
            </button>
            <button
              onClick={() => setDashboardViewTab('VENDORS')}
              className={`px-3 py-1.5 rounded-lg text-xs font-black transition-all cursor-pointer flex items-center gap-1.5 ${
                dashboardViewTab === 'VENDORS'
                  ? 'bg-rose-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <span>🏭 सप्लायर ग्रिड</span>
              <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-bold ${
                dashboardViewTab === 'VENDORS' ? 'bg-rose-700 text-white' : 'bg-slate-200 text-slate-700'
              }`}>
                {vendors.length}
              </span>
            </button>
          </div>

          {/* Action on right of tabs */}
          {dashboardViewTab === 'TRANSACTIONS' ? (
            <button
              onClick={() => setDateFilter(dateFilter === 'ALL' ? 'TODAY' : 'ALL')}
              className="flex items-center gap-1.5 px-2.5 py-1.5 bg-white border border-slate-200 text-indigo-900 rounded-xl text-xs font-extrabold shadow-2xs cursor-pointer hover:bg-slate-50 shrink-0"
            >
              <Calendar className="w-3.5 h-3.5 text-indigo-600" />
              <span>{dateFilter === 'TODAY' ? 'आज का' : 'सब'}</span>
            </button>
          ) : dashboardViewTab === 'CUSTOMERS' ? (
            <button
              onClick={() => onNavigate('khata')}
              className="text-xs font-bold text-emerald-700 hover:underline shrink-0 flex items-center gap-0.5"
            >
              <span>पूरा खाता</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              onClick={() => onNavigate('vendors')}
              className="text-xs font-bold text-rose-700 hover:underline shrink-0 flex items-center gap-0.5"
            >
              <span>पूरा खाता</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* 5A. TAB CONTENT: TRANSACTIONS LIST */}
        {dashboardViewTab === 'TRANSACTIONS' && (
          <div className="space-y-2">
            {allTransactions.length > 0 ? (
              allTransactions.map((tx) => (
                <div
                  key={tx.id}
                  onClick={() => {
                    if (tx.type === 'INVOICE' && tx.rawInvoice) {
                      setSelectedInvoice(tx.rawInvoice);
                    } else if (tx.rawCustomer) {
                      setSelectedCustomerForLedger(tx.rawCustomer);
                    } else if (tx.rawVendor) {
                      setSelectedVendorForLedger(tx.rawVendor);
                    }
                  }}
                  className="bg-white border border-slate-200 hover:border-indigo-300 rounded-2xl p-3.5 flex items-center justify-between gap-3 shadow-2xs hover:shadow-xs transition-all cursor-pointer active:scale-[0.99]"
                >
                  <div className="min-w-0 truncate">
                    <h3 className="font-extrabold text-sm text-slate-900 leading-tight truncate">
                      {tx.title}
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5 truncate">
                      {tx.subtitle}
                    </p>
                    <p className="text-[10px] text-slate-400 mt-1">
                      {formatDateTime(tx.date)}
                    </p>
                  </div>

                  <div className="text-right shrink-0">
                    <span className="text-base font-black text-slate-900 block">
                      {formatCurrency(tx.amount)}
                    </span>
                    {tx.isDue ? (
                      <span className="inline-block mt-0.5 px-2 py-0.5 rounded text-[10px] font-black bg-rose-100 text-rose-700">
                        बक़ाया ({formatCurrency(tx.dueAmount || 0)})
                      </span>
                    ) : (
                      <span className="inline-block mt-0.5 px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800">
                        चुकता
                      </span>
                    )}
                  </div>
                </div>
              ))
            ) : (
              <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-slate-400">
                <FileText className="w-10 h-10 mx-auto text-slate-300 mb-2" />
                <p className="text-xs font-bold text-slate-600">कोई लेन-देन नहीं मिला</p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  नया बिल बनाने के लिए नीचे '+ बिल / इन्वॉइस' दबाएँ।
                </p>
              </div>
            )}
          </div>
        )}

        {/* 5B. TAB CONTENT: CUSTOMERS GRID */}
        {dashboardViewTab === 'CUSTOMERS' && (
          <div className="space-y-2">
            {customers.length > 0 ? (
              [...customers]
                .sort((a, b) => {
                  if ((b.currentBalance > 0) !== (a.currentBalance > 0)) {
                    return (b.currentBalance > 0 ? 1 : 0) - (a.currentBalance > 0 ? 1 : 0);
                  }
                  return (b.currentBalance || 0) - (a.currentBalance || 0);
                })
                .map((c) => (
                  <div
                    key={c.id}
                    onClick={() => setSelectedCustomerForLedger(c)}
                    className="bg-white border border-slate-200 hover:border-emerald-500 rounded-2xl p-3.5 flex items-center justify-between gap-3 shadow-2xs hover:shadow-xs cursor-pointer transition-all active:scale-[0.99]"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center font-black text-sm shrink-0 border border-emerald-100">
                        {c.name ? c.name.charAt(0).toUpperCase() : 'G'}
                      </div>
                      <div className="min-w-0 truncate">
                        <h3 className="font-extrabold text-sm text-slate-900 leading-tight truncate">
                          {c.name}
                        </h3>
                        <p className="text-xs text-slate-500 mt-0.5 truncate">
                          {c.mobile || c.address || 'नियमित ग्राहक'}
                        </p>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      {c.currentBalance > 0 ? (
                        <div>
                          <span className="text-base font-black text-rose-600 block">
                            {formatCurrency(c.currentBalance)}
                          </span>
                          <span className="inline-block mt-0.5 px-2 py-0.5 rounded text-[10px] font-black bg-rose-100 text-rose-700">
                            बाकी लेना है ↓
                          </span>
                        </div>
                      ) : (
                        <div>
                          <span className="text-sm font-black text-slate-700 block">
                            ₹0
                          </span>
                          <span className="inline-block mt-0.5 px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800">
                            हिसाब चुकता
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                ))
            ) : (
              <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-slate-400">
                <Users className="w-10 h-10 mx-auto text-slate-300 mb-2" />
                <p className="text-xs font-bold text-slate-600">कोई ग्राहक नहीं मिला</p>
              </div>
            )}
          </div>
        )}

        {/* 5C. TAB CONTENT: SUPPLIERS GRID */}
        {dashboardViewTab === 'VENDORS' && (
          <div className="space-y-2">
            {vendors.length > 0 ? (
              [...vendors]
                .sort((a, b) => {
                  if ((b.currentBalance > 0) !== (a.currentBalance > 0)) {
                    return (b.currentBalance > 0 ? 1 : 0) - (a.currentBalance > 0 ? 1 : 0);
                  }
                  return (b.currentBalance || 0) - (a.currentBalance || 0);
                })
                .map((v) => (
                  <div
                    key={v.id}
                    onClick={() => setSelectedVendorForLedger(v)}
                    className="bg-white border border-slate-200 hover:border-rose-500 rounded-2xl p-3.5 flex items-center justify-between gap-3 shadow-2xs hover:shadow-xs cursor-pointer transition-all active:scale-[0.99]"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-700 flex items-center justify-center font-black text-sm shrink-0 border border-rose-100">
                        <Building2 className="w-5 h-5" />
                      </div>
                      <div className="min-w-0 truncate">
                        <h3 className="font-extrabold text-sm text-slate-900 leading-tight truncate">
                          {v.firmName || v.name}
                        </h3>
                        <p className="text-xs text-slate-500 mt-0.5 truncate">
                          {v.firmName && v.name && v.firmName !== v.name ? `${v.name} • ` : ''}
                          {v.mobile || v.address || 'सप्लायर / महाजन'}
                        </p>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      {v.currentBalance > 0 ? (
                        <div>
                          <span className="text-base font-black text-rose-600 block">
                            {formatCurrency(v.currentBalance)}
                          </span>
                          <span className="inline-block mt-0.5 px-2 py-0.5 rounded text-[10px] font-black bg-rose-100 text-rose-700">
                            बाकी देना है ↑
                          </span>
                        </div>
                      ) : (
                        <div>
                          <span className="text-sm font-black text-slate-700 block">
                            ₹0
                          </span>
                          <span className="inline-block mt-0.5 px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800">
                            हिसाब चुकता
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                ))
            ) : (
              <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-slate-400">
                <Building2 className="w-10 h-10 mx-auto text-slate-300 mb-2" />
                <p className="text-xs font-bold text-slate-600">कोई सप्लायर नहीं मिला</p>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ========================================================================= */}
      {/* 6. STICKY FLOATING BOTTOM ACTION BAR (EXACT MATCH TO USER SCREENSHOT)     */}
      {/* ========================================================================= */}
      <div className="fixed bottom-14 left-0 right-0 z-30 px-4 py-2 pointer-events-none">
        <div className="max-w-md mx-auto flex items-center justify-between gap-2 pointer-events-auto">
          {/* LEFT BUTTON: पेमेंट-इन (Receive Payment) */}
          <button
            onClick={() => {
              setSelectedCustomerForReceive(null);
              setIsReceivePaymentOpen(true);
            }}
            className="flex-1 py-3 px-3 bg-[#242A38] hover:bg-slate-800 active:scale-95 text-white font-extrabold text-xs sm:text-sm rounded-2xl shadow-xl flex items-center justify-center gap-1.5 transition-all cursor-pointer"
          >
            <ArrowDownLeft className="w-4 h-4 text-emerald-400" />
            <span>पेमेंट-इन</span>
          </button>

          {/* CENTER CIRCULAR PLUS BUTTON (+) */}
          <button
            onClick={() => setShowQuickActionMenu(true)}
            className="w-12 h-12 rounded-full bg-[#48BB78] hover:bg-emerald-600 active:scale-90 text-white flex items-center justify-center shadow-xl border-2 border-white transition-all cursor-pointer shrink-0"
            title="त्वरित मेन्यू"
          >
            <Plus className="w-7 h-7 stroke-[3]" />
          </button>

          {/* RIGHT BUTTON: + बिल / इन्वॉइस (Create New Bill) */}
          <button
            onClick={() => onNavigate('pos')}
            className="flex-1 py-3 px-3 bg-[#4C51BF] hover:bg-indigo-700 active:scale-95 text-white font-extrabold text-xs sm:text-sm rounded-2xl shadow-xl flex items-center justify-center gap-1.5 transition-all cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>+ बिल / इन्वॉइस</span>
          </button>
        </div>
      </div>

      {/* Quick Action Popup Menu (When Green Center + Button is clicked) */}
      {showQuickActionMenu && (
        <div 
          onClick={() => setShowQuickActionMenu(false)}
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end justify-center p-3 animate-in fade-in"
        >
          <div 
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-3xl p-4 w-full max-w-sm space-y-2 mb-16 shadow-2xl border border-slate-200 animate-in slide-in-from-bottom-5"
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <span className="text-xs font-black uppercase text-slate-500">त्वरित कार्य (Quick Action)</span>
              <button onClick={() => setShowQuickActionMenu(false)} className="text-slate-400 p-1">
                <X className="w-4 h-4" />
              </button>
            </div>

            <button
              onClick={() => {
                setShowQuickActionMenu(false);
                onNavigate('pos');
              }}
              className="w-full p-3 bg-indigo-50 hover:bg-indigo-100 rounded-2xl flex items-center gap-3 text-left transition-all"
            >
              <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center">
                <ShoppingCart className="w-5 h-5" />
              </div>
              <div>
                <span className="text-sm font-black text-indigo-950 block">+ नया ग्राहक बिल बनाएं</span>
                <span className="text-[11px] text-indigo-700 font-medium">POS काउंटर बिक्री</span>
              </div>
            </button>

            <button
              onClick={() => {
                setShowQuickActionMenu(false);
                setIsVendorPurchaseModalOpen(true);
              }}
              className="w-full p-3 bg-emerald-50 hover:bg-emerald-100 rounded-2xl flex items-center gap-3 text-left transition-all"
            >
              <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center">
                <PackagePlus className="w-5 h-5" />
              </div>
              <div>
                <span className="text-sm font-black text-emerald-950 block">+ सप्लायर माल खरीद व बिल फोटो</span>
                <span className="text-[11px] text-emerald-700 font-medium">स्टॉक जोड़ें व सप्लायर उधारी</span>
              </div>
            </button>

            <button
              onClick={() => {
                setShowQuickActionMenu(false);
                onNavigate('khata');
              }}
              className="w-full p-3 bg-slate-50 hover:bg-slate-100 rounded-2xl flex items-center gap-3 text-left transition-all"
            >
              <div className="w-10 h-10 rounded-xl bg-slate-800 text-white flex items-center justify-center">
                <Users className="w-5 h-5" />
              </div>
              <div>
                <span className="text-sm font-black text-slate-900 block">ग्राहक खाता बही</span>
                <span className="text-[11px] text-slate-500 font-medium">उधारी वसूली व WhatsApp तकादा</span>
              </div>
            </button>

            <button
              onClick={() => {
                setShowQuickActionMenu(false);
                onNavigate('vendors');
              }}
              className="w-full p-3 bg-slate-50 hover:bg-slate-100 rounded-2xl flex items-center gap-3 text-left transition-all"
            >
              <div className="w-10 h-10 rounded-xl bg-indigo-900 text-white flex items-center justify-center">
                <Building2 className="w-5 h-5" />
              </div>
              <div>
                <span className="text-sm font-black text-slate-900 block">सप्लायर / महाजन खाता</span>
                <span className="text-[11px] text-slate-500 font-medium">महाजन बकाया व भुगतान</span>
              </div>
            </button>
          </div>
        </div>
      )}

      {/* Submodal: Vendor Purchase with Bill Photo Upload */}
      <VendorPurchaseModal
        isOpen={isVendorPurchaseModalOpen}
        onClose={() => setIsVendorPurchaseModalOpen(false)}
      />

      {/* Submodal: Receive Payment (पेमेंट-इन) */}
      <ReceivePaymentModal
        isOpen={isReceivePaymentOpen}
        customer={selectedCustomerForReceive}
        onClose={() => {
          setIsReceivePaymentOpen(false);
          setSelectedCustomerForReceive(null);
        }}
      />

      {/* Submodal: Actual Interactive Calculator */}
      <CalculatorModal
        isOpen={isCalculatorOpen}
        onClose={() => setIsCalculatorOpen(false)}
      />

      {/* Customer Ledger Modal (ग्राहक खाता बही) */}
      {selectedCustomerForLedger && (
        <CustomerLedgerModal
          isOpen={Boolean(selectedCustomerForLedger)}
          customer={selectedCustomerForLedger}
          onClose={() => setSelectedCustomerForLedger(null)}
        />
      )}

      {/* Vendor Ledger Modal (सप्लायर खाता बही) */}
      {selectedVendorForLedger && (
        <VendorLedgerModal
          isOpen={Boolean(selectedVendorForLedger)}
          vendor={selectedVendorForLedger}
          onClose={() => setSelectedVendorForLedger(null)}
        />
      )}

      {/* Invoice View Modal (बिल रसीद) */}
      {selectedInvoice && (
        <InvoiceViewModal
          isOpen={Boolean(selectedInvoice)}
          invoice={selectedInvoice}
          customerTotalBalance={
            selectedInvoice.customerId
              ? customers.find((c) => c.id === selectedInvoice.customerId)?.currentBalance
              : undefined
          }
          onClose={() => setSelectedInvoice(null)}
          onEdit={() => {
            const inv = selectedInvoice;
            setSelectedInvoice(null);
            setInvoiceToEdit(inv);
          }}
          onDelete={async () => {
            if (!selectedInvoice?.id) return;
            const num = selectedInvoice.invoiceNumber || selectedInvoice.id;
            if (!window.confirm(`क्या आप वाकई बिल #${num} को हटाना चाहते हैं?\n• बिके हुए सभी सामान की मात्रा इन्वेंटरी में वापस जुड़ जाएगी।\n• ग्राहक का बकाया बैलेंस स्वतः कम हो जाएगा।`)) return;
            await deleteCustomerInvoice(selectedInvoice.id, settings);
            setSelectedInvoice(null);
          }}
        />
      )}

      {/* Customer Bill Edit Modal (बिल सुधार) */}
      {invoiceToEdit && (
        <CustomerBillEditModal
          isOpen={Boolean(invoiceToEdit)}
          invoice={invoiceToEdit}
          onClose={() => setInvoiceToEdit(null)}
          onSaved={(updated) => {
            setInvoiceToEdit(null);
            setSelectedInvoice(updated);
          }}
        />
      )}
    </div>
  );
};
