import React, { useState, useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { 
  X, 
  Share2, 
  ArrowDownLeft, 
  Receipt, 
  Calendar, 
  FileText,
  Clock,
  ShoppingBag,
  Eye,
  FileSpreadsheet,
  Edit,
  Trash2
} from 'lucide-react';
import type { Customer, Invoice, InvoiceItem, LedgerEntry } from '../../types';
import { useLanguage } from '../../context/LanguageContext';
import { useSettings } from '../../context/SettingsContext';
import { db } from '../../db';
import { formatCurrency, formatDateTime } from '../../utils/formatters';
import { CreditBadge } from '../common/CreditBadge';
import { openWhatsAppReminder } from '../../utils/whatsapp';
import { matchesCustomerLedgerEntry, normalizeCustomerName, normalizeMobileDigits, resolveCustomerAlias, getCustomerLedgerDedupKey, normalizeInvoiceNumber, reconcileDebitLedgerWithInvoice } from '../../utils/syncReconcile';
import { ReceivePaymentModal } from './ReceivePaymentModal';
import { InvoiceViewModal } from '../bill/InvoiceViewModal';
import { CustomerBillEditModal } from '../bill/CustomerBillEditModal';
import { deleteCustomerInvoice } from '../../utils/billManager';
import { repairCustomerLinks, parseItemsSummary } from '../../utils/googleSheetsSync';

interface CustomerLedgerModalProps {
  isOpen: boolean;
  customer: Customer | null;
  onClose: () => void;
}

export const CustomerLedgerModal: React.FC<CustomerLedgerModalProps> = ({
  isOpen,
  customer,
  onClose
}) => {
  const { language, t } = useLanguage();
  const { settings } = useSettings();
  const [showReceiveModal, setShowReceiveModal] = useState(false);
  const [activeTab, setActiveTab] = useState<'LEDGER' | 'INVOICES'>('LEDGER');
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [invoiceToEdit, setInvoiceToEdit] = useState<Invoice | null>(null);

  // Auto-repair any unlinked customer invoices or ledger records on modal open
  React.useEffect(() => {
    repairCustomerLinks({ allowBalanceRepair: false }).catch(() => {});
  }, [customer?.id, customer?.name]);

  // Live Query customer ledger entries sorted chronologically (resilient to customerId & name match)
  const ledgerEntries = useLiveQuery(
    async () => {
      if (!customer) return [];
      const all = await db.ledger.toArray();
      return all
        .filter((entry) => matchesCustomerLedgerEntry(customer, entry))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    },
    [customer?.id, customer?.name]
  ) || [];

  // Live Query customer invoices (resilient to customerId, name, alias & mobile match)
  const customerInvoices = useLiveQuery(
    async () => {
      if (!customer) return [];
      const all = await db.invoices.toArray();
      const cId = customer.id;
      const cName = normalizeCustomerName(customer.name);
      const knownSet = customer.name ? new Set([String(customer.name).trim()]) : undefined;
      const cMobRaw = String(customer.mobile || '').trim();
      const cMobDigits = normalizeMobileDigits(cMobRaw);

      const matched = all.filter(inv => {
        if (cId && inv.customerId && inv.customerId === cId) return true;
        if (cName && inv.customerName) {
          const aliased = normalizeCustomerName(resolveCustomerAlias(inv.customerName, knownSet));
          if (aliased === cName) return true;
        }
        const invMobRaw = String(inv.customerMobile || '').trim();
        const invMobDigits = normalizeMobileDigits(invMobRaw);
        if (
          /^[6-9]\d{9}$/.test(cMobDigits) &&
          /^[6-9]\d{9}$/.test(invMobDigits) &&
          invMobDigits === cMobDigits
        ) {
          return true;
        }
        if (
          cMobRaw &&
          cMobRaw !== '0000000000' &&
          cMobRaw !== '-' &&
          invMobRaw === cMobRaw
        ) {
          return true;
        }
        return false;
      });

      return matched.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    },
    [customer?.id, customer?.name, customer?.mobile]
  ) || [];

  // Live updated customer record
  const currentCustomer = useLiveQuery(
    () => {
      if (!customer || !customer.id) return Promise.resolve(null);
      return db.customers.get(customer.id);
    },
    [customer?.id]
  ) || customer;

  // Invoice lookup map by invoiceId or invoiceNumber
  const invoiceMap = useMemo(() => {
    const map = new Map<string | number, Invoice>();
    customerInvoices.forEach((inv) => {
      if (inv.id) map.set(inv.id, inv);
      if (inv.invoiceNumber) {
        map.set(inv.invoiceNumber, inv);
        map.set(inv.invoiceNumber.trim(), inv);
        map.set(normalizeInvoiceNumber(inv.invoiceNumber), inv);
      }
    });
    return map;
  }, [customerInvoices]);

  // Deduplicate ledger entries (by billId, invoiceNumber, or minute-bucketed CREDIT payment key)
  // Also hides stale DEBIT entries for fully paid invoices (dueAmount <= 0) and aligns edited dues!
  const uniqueLedgerEntries = useMemo(() => {
    const seen = new Set<string>();
    const result: LedgerEntry[] = [];
    for (const entry of ledgerEntries) {
      const key = getCustomerLedgerDedupKey(entry);
      if (seen.has(key)) continue;
      seen.add(key);

      const normInv = entry.invoiceNumber ? normalizeInvoiceNumber(entry.invoiceNumber) : '';
      const matchedInv = (entry.billId ? invoiceMap.get(entry.billId) : undefined) ||
        (normInv ? invoiceMap.get(normInv) : undefined);
      const rec = reconcileDebitLedgerWithInvoice(entry, matchedInv);
      if (!rec.keep) continue;

      result.push(rec.amount !== entry.amount ? { ...entry, amount: rec.amount } : entry);
    }
    return result;
  }, [ledgerEntries, invoiceMap]);

  // Deduplicate customer invoices by invoiceNumber
  const uniqueInvoices = useMemo(() => {
    const seen = new Set<string>();
    const result: Invoice[] = [];
    for (const inv of customerInvoices) {
      const num = inv.invoiceNumber ? inv.invoiceNumber.trim().toUpperCase() : `id_${inv.id}`;
      if (!seen.has(num)) {
        seen.add(num);
        result.push(inv);
      }
    }
    return result;
  }, [customerInvoices]);

  if (!isOpen || !currentCustomer) return null;

  const handleSendReminder = () => {
    openWhatsAppReminder(currentCustomer, settings);
  };

  const handleViewInvoiceDetails = (invoice: Invoice) => {
    setSelectedInvoice(invoice);
  };

  const handleEditInvoice = (invoice: Invoice) => {
    setInvoiceToEdit(invoice);
  };

  const handleDeleteInvoice = async (invoice: Invoice) => {
    if (!invoice.id) return;
    const confirmMsg = `क्या आप वाकई बिल #${invoice.invoiceNumber} (कुल: ₹${invoice.grandTotal}) को हटाना चाहते हैं?\n\n• बिके हुए सभी सामान की मात्रा इन्वेंटरी (Stock) में वापस जुड़ जाएगी।\n• ग्राहक का बकाया (Due) बैलेंस स्वतः कम हो जाएगा।`;
    if (!window.confirm(confirmMsg)) return;

    try {
      await deleteCustomerInvoice(invoice.id, settings);
      if (selectedInvoice?.id === invoice.id) {
        setSelectedInvoice(null);
      }
    } catch (err: any) {
      console.error('Failed to delete customer invoice:', err);
      alert('बिल हटाने में त्रुटि: ' + (err?.message || 'अज्ञात समस्या'));
    }
  };

  const handleViewLedgerBill = async (entry: any) => {
    // Check if matched invoice exists in map
    let inv: Invoice | undefined;
    if (entry.billId && invoiceMap.has(entry.billId)) {
      inv = invoiceMap.get(entry.billId);
    } else if (entry.invoiceNumber) {
      const cleanNum = entry.invoiceNumber.trim();
      inv = invoiceMap.get(cleanNum) || invoiceMap.get(entry.invoiceNumber);
      if (!inv) {
        inv = await db.invoices.where('invoiceNumber').equals(cleanNum).first();
      }
    }

    if (inv) {
      setSelectedInvoice(inv);
      return;
    }

    // Construct fallback invoice object from ledger data
    let fallbackItems: InvoiceItem[] = [];
    if (entry.items && entry.items.length > 0) {
      fallbackItems = entry.items;
    } else if (entry.itemsSummary) {
      fallbackItems = parseItemsSummary(entry.itemsSummary, entry.amount);
    } else if (entry.description) {
      const descPart = entry.description.includes(':')
        ? entry.description.split(':').slice(1).join(':').trim()
        : entry.description;
      fallbackItems = parseItemsSummary(descPart, entry.amount);
    }

    if (fallbackItems.length === 0) {
      fallbackItems = [
        {
          itemId: 0,
          nameEn: entry.description || 'Kirana Items',
          nameHi: entry.description || 'किराना सामान',
          unit: 'PACKET',
          quantity: 1,
          unitPrice: entry.amount,
          total: entry.amount
        }
      ];
    }

    const fallbackInvoice: Invoice = {
      id: entry.billId || entry.id,
      invoiceNumber: entry.invoiceNumber || `BILL-${entry.id}`,
      customerId: currentCustomer.id,
      customerName: currentCustomer.name,
      customerMobile: currentCustomer.mobile,
      items: fallbackItems,
      subtotal: entry.amount,
      discount: 0,
      grandTotal: entry.amount,
      paidAmount: 0,
      dueAmount: entry.amount,
      paymentMethod: 'CREDIT',
      syncedToGoogle: entry.syncedToGoogle || false,
      createdAt: entry.createdAt
    };

    setSelectedInvoice(fallbackInvoice);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/80 backdrop-blur-sm animate-in fade-in">
      <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 max-w-4xl w-full overflow-hidden flex flex-col max-h-[94dvh]">
        {/* Header */}
        <div className="bg-gradient-to-r from-emerald-800 to-green-900 text-white p-4 sm:p-5 flex items-center justify-between shrink-0">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="font-extrabold text-lg sm:text-xl">
                {currentCustomer.name}
              </h3>
              <CreditBadge riskLevel={currentCustomer.riskLevel} />
            </div>
            <p className="text-emerald-200 text-xs sm:text-sm mt-0.5">
              📞 {currentCustomer.mobile} {currentCustomer.address ? `• ${currentCustomer.address}` : ''}
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-white/80 hover:text-white p-1.5 rounded-xl hover:bg-white/10"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Khata Balance Summary Cards */}
        <div className="p-3 sm:p-4 bg-slate-50 border-b border-slate-200 grid grid-cols-2 sm:grid-cols-3 gap-2.5">
          <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-sm">
            <span className="text-[11px] font-semibold text-slate-500 uppercase">कुल बकाया (Due)</span>
            <div className="text-xl font-black text-rose-600 mt-0.5">
              {formatCurrency(currentCustomer.currentBalance)}
            </div>
          </div>

          <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-sm">
            <span className="text-[11px] font-semibold text-slate-500 uppercase">उधारी सीमा (Limit)</span>
            <div className="text-xl font-black text-slate-800 mt-0.5">
              {formatCurrency(currentCustomer.creditLimit)}
            </div>
          </div>

          <div className="col-span-2 sm:col-span-1 flex items-center gap-2">
            <button
              onClick={() => setShowReceiveModal(true)}
              className="flex-1 py-2.5 px-3 bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-extrabold text-xs sm:text-sm rounded-xl shadow flex items-center justify-center gap-1.5 transition-all cursor-pointer"
            >
              <ArrowDownLeft className="w-4 h-4" />
              <span>{t('receive_payment')}</span>
            </button>
          </div>
        </div>

        {/* Tabs: Ledger vs Invoices History */}
        <div className="px-4 pt-3 pb-1 bg-white border-b border-slate-200 flex items-center justify-between">
          <div className="flex gap-2">
            <button
              onClick={() => setActiveTab('LEDGER')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 ${
                activeTab === 'LEDGER'
                  ? 'bg-emerald-100 text-emerald-900 border border-emerald-300 shadow-xs'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <FileText className="w-3.5 h-3.5 text-emerald-700" />
              <span>खाता बही (उधार/जमा)</span>
              <span className="bg-emerald-700 text-white text-[10px] px-1.5 py-0.2 rounded-full">
                {uniqueLedgerEntries.length}
              </span>
            </button>

            <button
              onClick={() => setActiveTab('INVOICES')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 ${
                activeTab === 'INVOICES'
                  ? 'bg-emerald-100 text-emerald-900 border border-emerald-300 shadow-xs'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Receipt className="w-3.5 h-3.5 text-emerald-700" />
              <span>दुकान के सभी बिल (Invoices)</span>
              <span className="bg-emerald-700 text-white text-[10px] px-1.5 py-0.2 rounded-full">
                {uniqueInvoices.length}
              </span>
            </button>
          </div>

          <span className="text-[11px] text-slate-500 hidden sm:inline">
            {activeTab === 'LEDGER' ? 'सामान व उधारी का विवरण' : 'बिल रसीद व प्रिंट'}
          </span>
        </div>

        {/* Tab Content: Ledger */}
        {activeTab === 'LEDGER' && (
          <div className="p-3 sm:p-4 overflow-y-auto flex-1 min-h-0">
            <div className="border border-slate-200 rounded-2xl overflow-x-auto shadow-sm">
              <table className="w-full text-left text-xs sm:text-sm min-w-[580px]">
                <thead className="bg-slate-100 text-slate-700 font-bold uppercase text-[11px] border-b border-slate-200">
                  <tr>
                    <th className="p-2.5 sm:p-3 w-28">{t('date_col')}</th>
                    <th className="p-2.5 sm:p-3">विवरण एवं खरीदा गया सामान (Purchased Items)</th>
                    <th className="p-2.5 sm:p-3 text-right text-rose-700">{t('debit_col')}</th>
                    <th className="p-2.5 sm:p-3 text-right text-emerald-700">{t('credit_col')}</th>
                    <th className="p-2.5 sm:p-3 text-right">{t('running_bal_col')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {uniqueLedgerEntries.length > 0 ? (
                    uniqueLedgerEntries.map((entry) => {
                      const isDebit = entry.type === 'DEBIT';
                      
                      // Look up items ONLY for DEBIT (bill) entries; CREDIT rows are payments received
                      let itemsToDisplay: InvoiceItem[] = [];
                      if (isDebit) {
                        if (entry.items && entry.items.length > 0) {
                          itemsToDisplay = entry.items;
                        } else {
                          const cleanNum = entry.invoiceNumber ? entry.invoiceNumber.trim() : '';
                          const matchedInv = (entry.billId && invoiceMap.get(entry.billId)) ||
                            (cleanNum && (invoiceMap.get(cleanNum) || invoiceMap.get(entry.invoiceNumber)));
                          if (matchedInv && matchedInv.items && matchedInv.items.length > 0) {
                            itemsToDisplay = matchedInv.items;
                          } else if (entry.itemsSummary) {
                            itemsToDisplay = parseItemsSummary(entry.itemsSummary, entry.amount);
                          } else if (entry.description && entry.description.includes(':')) {
                            const descPart = entry.description.split(':').slice(1).join(':').trim();
                            if (descPart) itemsToDisplay = parseItemsSummary(descPart, entry.amount);
                          }
                        }
                      }

                      return (
                        <tr key={entry.id} className="hover:bg-slate-50/80 transition-colors">
                          {/* Date & Time */}
                          <td className="p-2.5 sm:p-3 text-slate-600 text-xs align-top whitespace-nowrap">
                            <div className="font-semibold text-slate-800">
                              {new Date(entry.createdAt).toLocaleDateString(language === 'hi' ? 'hi-IN' : 'en-IN', {
                                day: '2-digit',
                                month: 'short',
                                year: 'numeric'
                              })}
                            </div>
                            <div className="text-[10px] text-slate-400 flex items-center gap-1 mt-0.5">
                              <Clock className="w-3 h-3 text-slate-400" />
                              <span>
                                {new Date(entry.createdAt).toLocaleTimeString([], {
                                  hour: '2-digit',
                                  minute: '2-digit'
                                })}
                              </span>
                            </div>
                          </td>

                          {/* Description & Itemized Products */}
                          <td className="p-2.5 sm:p-3 align-top">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-bold text-slate-900">
                                {entry.description}
                              </span>
                              {entry.invoiceNumber && (
                                <span className="text-[11px] font-mono font-bold bg-slate-100 text-slate-700 px-2 py-0.5 rounded border border-slate-200">
                                  #{entry.invoiceNumber}
                                </span>
                              )}
                            </div>

                            {/* Itemized purchased products display (DEBIT bills only) */}
                            {isDebit && itemsToDisplay.length > 0 ? (
                              <div className="mt-2 space-y-1.5">
                                <div className="text-[11px] font-bold text-amber-900 flex items-center gap-1">
                                  <ShoppingBag className="w-3.5 h-3.5 text-amber-600" />
                                  <span>खरीदा गया सामान ({itemsToDisplay.length} प्रकार के आइटम):</span>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                  {itemsToDisplay.map((it, idx) => (
                                    <span
                                      key={idx}
                                      className="inline-flex items-center gap-1.5 bg-amber-50 hover:bg-amber-100/70 border border-amber-200/90 text-amber-950 px-2 py-1 rounded-lg text-xs font-medium shadow-2xs"
                                    >
                                      <span className="font-bold text-slate-900">
                                        {it.nameHi || it.nameEn}
                                      </span>
                                      <span className="bg-amber-200/70 text-amber-900 px-1.5 py-0.2 rounded font-bold text-[10px]">
                                        {it.quantity} {it.unit}
                                      </span>
                                      <span className="text-amber-800 font-semibold text-[11px]">
                                        @ ₹{it.unitPrice} = ₹{Math.round(it.total)}
                                      </span>
                                    </span>
                                  ))}
                                </div>
                              </div>
                            ) : isDebit && entry.itemsSummary ? (
                              <div className="mt-1.5 text-xs text-amber-900 bg-amber-50 border border-amber-200/80 px-2.5 py-1.5 rounded-lg flex items-center gap-1.5">
                                <ShoppingBag className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                <span className="font-medium">सामान: {entry.itemsSummary}</span>
                              </div>
                            ) : null}

                            {/* View Bill, Edit & Delete Buttons for Debit (Bills) */}
                            {isDebit && (
                              <div className="mt-2 flex items-center gap-2 flex-wrap">
                                <button
                                  onClick={() => handleViewLedgerBill(entry)}
                                  className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1 rounded-lg border border-emerald-200 transition-colors cursor-pointer"
                                >
                                  <Receipt className="w-3 h-3 text-emerald-600" />
                                  <span>🧾 पूरी बिल रसीद देखें</span>
                                </button>

                                <button
                                  onClick={() => {
                                    const inv = (entry.billId && invoiceMap.get(entry.billId)) ||
                                      (entry.invoiceNumber && invoiceMap.get(entry.invoiceNumber));
                                    if (inv) {
                                      handleEditInvoice(inv);
                                    } else {
                                      handleViewLedgerBill(entry);
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-800 bg-amber-50 hover:bg-amber-100 px-2 py-1 rounded-lg border border-amber-200 transition-colors cursor-pointer"
                                  title="बिल में सामान जोड़ें या बदलें"
                                >
                                  <Edit className="w-3 h-3 text-amber-600" />
                                  <span>✏️ एडिट</span>
                                </button>

                                <button
                                  onClick={() => {
                                    const inv = (entry.billId && invoiceMap.get(entry.billId)) ||
                                      (entry.invoiceNumber && invoiceMap.get(entry.invoiceNumber));
                                    if (inv) {
                                      handleDeleteInvoice(inv);
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 text-[11px] font-bold text-rose-800 bg-rose-50 hover:bg-rose-100 px-2 py-1 rounded-lg border border-rose-200 transition-colors cursor-pointer"
                                  title="बिल हटाएं"
                                >
                                  <Trash2 className="w-3 h-3 text-rose-600" />
                                  <span>🗑️ हटाएं</span>
                                </button>
                              </div>
                            )}
                          </td>

                          {/* Debit */}
                          <td className="p-2.5 sm:p-3 text-right font-black text-rose-600 align-top text-xs sm:text-sm whitespace-nowrap">
                            {isDebit ? formatCurrency(entry.amount) : '—'}
                          </td>

                          {/* Credit */}
                          <td className="p-2.5 sm:p-3 text-right font-black text-emerald-600 align-top text-xs sm:text-sm whitespace-nowrap">
                            {!isDebit ? (
                              <div>
                                <div>{formatCurrency(entry.amount)}</div>
                                <span className="text-[10px] text-emerald-700 bg-emerald-50 px-1 rounded font-normal">
                                  रुपये जमा
                                </span>
                              </div>
                            ) : (
                              '—'
                            )}
                          </td>

                          {/* Running Balance */}
                          <td className="p-2.5 sm:p-3 text-right font-black text-slate-900 align-top text-xs sm:text-sm whitespace-nowrap">
                            {formatCurrency(entry.runningBalance)}
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr>
                      <td colSpan={5} className="text-center py-10 text-slate-400 text-xs space-y-2">
                        <div>कोई पूर्व उधार/जमा खाता लेन-देन उपलब्ध नहीं है।</div>
                        {uniqueInvoices.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setActiveTab('INVOICES')}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 rounded-xl font-bold text-xs cursor-pointer transition-all"
                          >
                            <Receipt className="w-3.5 h-3.5" />
                            <span>इस ग्राहक के {uniqueInvoices.length} खरीद बिल उपलब्ध हैं — सभी बिल देखें →</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Tab Content: Invoices History */}
        {activeTab === 'INVOICES' && (
          <div className="p-3 sm:p-4 overflow-y-auto flex-1 min-h-0">
            <div className="border border-slate-200 rounded-2xl overflow-x-auto shadow-sm">
              <table className="w-full text-left text-xs sm:text-sm min-w-[580px]">
                <thead className="bg-slate-100 text-slate-700 font-bold uppercase text-[11px] border-b border-slate-200">
                  <tr>
                    <th className="p-2.5 sm:p-3">बिल # एवं तारीख</th>
                    <th className="p-2.5 sm:p-3">सामान विवरण (Items)</th>
                    <th className="p-2.5 sm:p-3 text-right">कुल बिल (Total)</th>
                    <th className="p-2.5 sm:p-3 text-right">जमा (Paid)</th>
                    <th className="p-2.5 sm:p-3 text-right text-rose-600">उधार (Due)</th>
                    <th className="p-2.5 sm:p-3 text-center">कार्रवाई</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {uniqueInvoices.length > 0 ? (
                    uniqueInvoices.map((inv) => (
                      <tr key={inv.id} className="hover:bg-slate-50 transition-colors">
                        <td className="p-2.5 sm:p-3 align-top whitespace-nowrap">
                          <div className="font-extrabold text-emerald-800 font-mono">
                            #{inv.invoiceNumber}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {formatDateTime(inv.createdAt, language)}
                          </div>
                          <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 inline-block mt-1">
                            {inv.paymentMethod}
                          </span>
                        </td>

                        <td className="p-2.5 sm:p-3 align-top">
                          <div className="text-xs font-semibold text-slate-800">
                            {(Array.isArray(inv.items) ? inv.items : []).length} आइटम्स:
                          </div>
                          <div className="flex flex-wrap gap-1 mt-1">
                            {(Array.isArray(inv.items) ? inv.items : []).map((it, idx) => (
                              <span
                                key={idx}
                                className="inline-block bg-slate-100 text-slate-800 text-[10px] px-2 py-0.5 rounded font-medium"
                              >
                                {it.nameHi || it.nameEn} ({it.quantity} {it.unit})
                              </span>
                            ))}
                          </div>
                        </td>

                        <td className="p-2.5 sm:p-3 text-right font-black text-slate-900 align-top">
                          {formatCurrency(inv.grandTotal)}
                        </td>

                        <td className="p-2.5 sm:p-3 text-right font-bold text-emerald-700 align-top">
                          {formatCurrency(inv.paidAmount)}
                        </td>

                        <td className="p-2.5 sm:p-3 text-right font-bold text-rose-600 align-top">
                          {inv.dueAmount > 0 ? formatCurrency(inv.dueAmount) : '—'}
                        </td>

                        <td className="p-2.5 sm:p-3 text-center align-top whitespace-nowrap">
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              onClick={() => handleViewInvoiceDetails(inv)}
                              className="py-1 px-2.5 bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white text-[11px] font-bold rounded-lg shadow-2xs flex items-center gap-1 transition-all cursor-pointer"
                              title="बिल पर्ची देखें"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>देखें</span>
                            </button>

                            <button
                              onClick={() => handleEditInvoice(inv)}
                              className="py-1 px-2.5 bg-amber-500 hover:bg-amber-600 active:scale-95 text-white text-[11px] font-bold rounded-lg shadow-2xs flex items-center gap-1 transition-all cursor-pointer"
                              title="बिल में सामान जोड़ें या बदलें"
                            >
                              <Edit className="w-3.5 h-3.5" />
                              <span>एडिट</span>
                            </button>

                            <button
                              onClick={() => handleDeleteInvoice(inv)}
                              className="py-1 px-2 bg-rose-500 hover:bg-rose-600 active:scale-95 text-white text-[11px] font-bold rounded-lg shadow-2xs flex items-center gap-1 transition-all cursor-pointer"
                              title="बिल हटाएं (स्टॉक व उधारी वापस होगी)"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>हटाएं</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={6} className="text-center py-10 text-slate-400 text-xs">
                        इस ग्राहक का कोई बिल इतिहास नहीं मिला।
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Footer Actions */}
        <div className="p-3 sm:p-4 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row gap-2 justify-between items-center shrink-0 sticky bottom-0 z-10">
          <button
            onClick={handleSendReminder}
            className="w-full sm:w-auto py-2 px-4 bg-[#25D366] hover:bg-[#20bd5a] text-white text-xs font-bold rounded-xl shadow-sm flex items-center justify-center gap-1.5 transition-all cursor-pointer"
          >
            <Share2 className="w-4 h-4" />
            <span>{t('send_reminder_whatsapp')}</span>
          </button>

          <button
            onClick={onClose}
            className="w-full sm:w-auto py-2 px-4 bg-white border border-slate-300 text-slate-700 text-xs font-bold rounded-xl hover:bg-slate-100 cursor-pointer"
          >
            बंद करें
          </button>
        </div>
      </div>

      {/* Quick Receive Payment Modal */}
      <ReceivePaymentModal
        isOpen={showReceiveModal}
        customer={currentCustomer}
        onClose={() => setShowReceiveModal(false)}
      />

      {/* Printable Thermal Receipt / PDF / WhatsApp Invoice View Modal */}
      {selectedInvoice && (
        <InvoiceViewModal
          isOpen={!!selectedInvoice}
          invoice={selectedInvoice}
          customerTotalBalance={currentCustomer.currentBalance}
          onClose={() => setSelectedInvoice(null)}
          onStartNewBill={() => setSelectedInvoice(null)}
          onEdit={() => {
            const inv = selectedInvoice;
            setSelectedInvoice(null);
            setInvoiceToEdit(inv);
          }}
          onDelete={() => {
            handleDeleteInvoice(selectedInvoice);
          }}
        />
      )}

      {/* Customer Bill Edit Modal */}
      <CustomerBillEditModal
        isOpen={Boolean(invoiceToEdit)}
        invoice={invoiceToEdit}
        onClose={() => setInvoiceToEdit(null)}
        onSaved={(updated) => {
          setInvoiceToEdit(null);
          setSelectedInvoice(updated);
        }}
      />
    </div>
  );
};
