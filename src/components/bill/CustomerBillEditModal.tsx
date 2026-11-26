import React, { useState, useEffect, useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import confetti from 'canvas-confetti';
import { 
  X, 
  Plus, 
  Trash2, 
  CheckCircle, 
  Search, 
  ShoppingBag, 
  User, 
  CreditCard, 
  Banknote, 
  Calculator,
  Percent
} from 'lucide-react';
import { db } from '../../db';
import type { Invoice, InvoiceItem, UnitType, PaymentMethod } from '../../types';
import { useLanguage } from '../../context/LanguageContext';
import { useSettings } from '../../context/SettingsContext';
import { formatCurrency } from '../../utils/formatters';
import { playSuccessChime } from '../../utils/audio';
import { updateCustomerInvoice } from '../../utils/billManager';

interface CustomerBillEditModalProps {
  isOpen: boolean;
  invoice: Invoice | null;
  onClose: () => void;
  onSaved: (invoice: Invoice) => void;
}

export const CustomerBillEditModal: React.FC<CustomerBillEditModalProps> = ({
  isOpen,
  invoice,
  onClose,
  onSaved
}) => {
  const { language } = useLanguage();
  const { settings } = useSettings();

  const customers = useLiveQuery(() => db.customers.toArray()) || [];
  const inventoryItems = useLiveQuery(() => db.items.toArray()) || [];

  // Form State
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | 'WALK_IN'>('WALK_IN');
  const [customerName, setCustomerName] = useState('');
  const [customerMobile, setCustomerMobile] = useState('');
  const [billItems, setBillItems] = useState<InvoiceItem[]>([]);
  const [discount, setDiscount] = useState<number>(0);
  const [paidAmount, setPaidAmount] = useState<number>(0);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('CASH');
  const [notes, setNotes] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Quick Add Item search state
  const [itemSearchText, setItemSearchText] = useState('');
  const [showItemDropdown, setShowItemDropdown] = useState(false);

  // Prepopulate form when invoice changes
  useEffect(() => {
    if (invoice && isOpen) {
      setSelectedCustomerId(invoice.customerId || 'WALK_IN');
      setCustomerName(invoice.customerName || 'नकद ग्राहक (Walk-in)');
      setCustomerMobile(invoice.customerMobile || '');
      setBillItems(invoice.items.map(it => ({ ...it })));
      setDiscount(invoice.discount || 0);
      setPaidAmount(invoice.paidAmount || 0);
      setPaymentMethod(invoice.paymentMethod || 'CASH');
      setNotes(invoice.notes || '');
      setItemSearchText('');
      setShowItemDropdown(false);
    }
  }, [invoice, isOpen]);

  // Handle customer selection change
  const handleCustomerChange = (val: string) => {
    if (val === 'WALK_IN') {
      setSelectedCustomerId('WALK_IN');
      setCustomerName('नकद ग्राहक (Walk-in)');
      setCustomerMobile('');
    } else {
      const cId = Number(val);
      setSelectedCustomerId(cId);
      const matched = customers.find(c => c.id === cId);
      if (matched) {
        setCustomerName(matched.name);
        setCustomerMobile(matched.mobile || '');
      }
    }
  };

  // Filtered inventory items for fast adding
  const filteredInventory = useMemo(() => {
    if (!itemSearchText.trim()) return [];
    const q = itemSearchText.toLowerCase();
    return inventoryItems
      .filter(it => 
        it.nameHi.toLowerCase().includes(q) || 
        it.nameEn.toLowerCase().includes(q) ||
        (it.barcode && it.barcode.includes(q))
      )
      .slice(0, 8);
  }, [itemSearchText, inventoryItems]);

  // Add item from inventory search
  const handleAddInventoryItem = (item: typeof inventoryItems[0]) => {
    const existingIndex = billItems.findIndex(it => it.itemId === item.id);
    if (existingIndex >= 0) {
      // Increase quantity
      setBillItems(prev => prev.map((it, idx) => {
        if (idx === existingIndex) {
          const newQ = Number((it.quantity + 1).toFixed(2));
          return {
            ...it,
            quantity: newQ,
            total: Number((newQ * it.unitPrice).toFixed(2))
          };
        }
        return it;
      }));
    } else {
      // Add new row
      const newItem: InvoiceItem = {
        itemId: item.id!,
        nameHi: item.nameHi,
        nameEn: item.nameEn,
        unit: item.unit,
        quantity: 1,
        unitPrice: item.salePrice,
        costPrice: item.costPrice,
        total: item.salePrice
      };
      setBillItems(prev => [...prev, newItem]);
    }
    setItemSearchText('');
    setShowItemDropdown(false);
  };

  // Add custom manual item
  const handleAddCustomItem = () => {
    if (!itemSearchText.trim()) return;
    const newItem: InvoiceItem = {
      itemId: 0,
      nameHi: itemSearchText.trim(),
      nameEn: itemSearchText.trim(),
      unit: 'PCS',
      quantity: 1,
      unitPrice: 10,
      total: 10
    };
    setBillItems(prev => [...prev, newItem]);
    setItemSearchText('');
    setShowItemDropdown(false);
  };

  // Update item quantity
  const handleQuantityChange = (idx: number, qty: number) => {
    const validQty = Math.max(0.01, qty);
    setBillItems(prev => prev.map((it, i) => {
      if (i === idx) {
        return {
          ...it,
          quantity: validQty,
          total: Number((validQty * it.unitPrice).toFixed(2))
        };
      }
      return it;
    }));
  };

  // Update item unit price
  const handleUnitPriceChange = (idx: number, price: number) => {
    const validPrice = Math.max(0, price);
    setBillItems(prev => prev.map((it, i) => {
      if (i === idx) {
        return {
          ...it,
          unitPrice: validPrice,
          total: Number((it.quantity * validPrice).toFixed(2))
        };
      }
      return it;
    }));
  };

  // Remove item
  const handleRemoveItem = (idx: number) => {
    setBillItems(prev => prev.filter((_, i) => i !== idx));
  };

  // Calculations
  const subtotal = useMemo(() => {
    return Number(billItems.reduce((sum, it) => sum + (it.total || 0), 0).toFixed(2));
  }, [billItems]);

  const grandTotal = useMemo(() => {
    return Math.max(0, Number((subtotal - (Number(discount) || 0)).toFixed(2)));
  }, [subtotal, discount]);

  const dueAmount = useMemo(() => {
    if (paymentMethod === 'CREDIT') return grandTotal;
    if (paymentMethod === 'CASH' || paymentMethod === 'UPI') return 0;
    return Math.max(0, Number((grandTotal - (Number(paidAmount) || 0)).toFixed(2)));
  }, [grandTotal, paidAmount, paymentMethod]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invoice || !invoice.id) return;

    if (billItems.length === 0) {
      alert('कृपया कम से कम एक सामान जोड़ें');
      return;
    }

    setIsSubmitting(true);
    try {
      const effectivePaid = paymentMethod === 'CREDIT' ? 0 : (paymentMethod === 'SPLIT' ? paidAmount : grandTotal);

      const updatedPayload: Omit<Invoice, 'id'> = {
        invoiceNumber: invoice.invoiceNumber,
        customerId: selectedCustomerId === 'WALK_IN' ? undefined : selectedCustomerId,
        customerName: customerName.trim() || 'नकद ग्राहक (Walk-in)',
        customerMobile: customerMobile.trim(),
        items: billItems,
        subtotal,
        discount: Number(discount) || 0,
        grandTotal,
        paidAmount: effectivePaid,
        dueAmount,
        paymentMethod,
        notes: notes.trim() || undefined,
        syncedToGoogle: false,
        createdAt: invoice.createdAt
      };

      const saved = await updateCustomerInvoice(invoice.id, updatedPayload, settings);

      if (settings.enableSound) {
        playSuccessChime();
      }
      try {
        confetti({ particleCount: 40, spread: 60 });
      } catch (err) {}

      onSaved(saved);
      onClose();
    } catch (err: any) {
      console.error('Failed to update customer invoice:', err);
      alert('बिल अपडेट करने में त्रुटि: ' + (err?.message || 'अज्ञात समस्या'));
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen || !invoice) return null;

  return (
    <div className="fixed inset-0 z-60 flex items-center justify-center p-2 sm:p-4 bg-slate-900/80 backdrop-blur-sm animate-in fade-in">
      <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 max-w-2xl w-full overflow-hidden flex flex-col max-h-[94dvh]">
        
        {/* Header */}
        <div className="bg-gradient-to-r from-emerald-800 to-green-900 text-white p-4 sm:p-5 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-emerald-700/80 rounded-xl">
              <ShoppingBag className="w-5 h-5 text-emerald-200" />
            </div>
            <div>
              <h3 className="font-black text-base sm:text-lg">
                ✏️ ग्राहक बिल सुधारें (Edit Customer Bill)
              </h3>
              <p className="text-emerald-200 text-xs font-mono">
                #{invoice.invoiceNumber} • छूटा सामान जोड़ें, मात्रा या छूट सुधारें
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-white/80 hover:text-white p-1.5 rounded-xl hover:bg-white/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1 min-h-0">
            
            {/* 1. Customer Selector Row */}
            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 space-y-2">
              <label className="block text-xs font-bold text-slate-700 flex items-center gap-1.5">
                <User className="w-3.5 h-3.5 text-slate-500" />
                <span>ग्राहक (Customer):</span>
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <select
                  value={selectedCustomerId}
                  onChange={(e) => handleCustomerChange(e.target.value)}
                  className="w-full bg-white border border-slate-300 rounded-xl py-2 px-3 text-xs font-bold text-slate-800 focus:outline-emerald-500"
                >
                  <option value="WALK_IN">🚶‍♂️ नकद ग्राहक (Walk-in / Cash)</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      👤 {c.name} ({c.mobile}) - बकाया: ₹{c.currentBalance}
                    </option>
                  ))}
                </select>

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="ग्राहक का नाम"
                    className="flex-1 bg-white border border-slate-300 rounded-xl py-2 px-3 text-xs font-semibold text-slate-800 focus:outline-emerald-500"
                  />
                  <input
                    type="tel"
                    value={customerMobile}
                    onChange={(e) => setCustomerMobile(e.target.value)}
                    placeholder="मोबाइल नं."
                    className="w-32 bg-white border border-slate-300 rounded-xl py-2 px-3 text-xs font-semibold text-slate-800 focus:outline-emerald-500"
                  />
                </div>
              </div>
            </div>

            {/* 2. Fast Item Search & Add Row */}
            <div className="relative">
              <label className="block text-xs font-bold text-slate-800 mb-1.5 flex items-center justify-between">
                <span className="flex items-center gap-1.5">
                  <Plus className="w-3.5 h-3.5 text-emerald-600" />
                  <span>छूटा हुआ नया सामान जोड़ें (Add Missed Item):</span>
                </span>
                <span className="text-[11px] text-slate-400 font-normal">
                  इन्वेंटरी से सर्च करें या नया नाम लिखें
                </span>
              </label>

              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    value={itemSearchText}
                    onChange={(e) => {
                      setItemSearchText(e.target.value);
                      setShowItemDropdown(true);
                    }}
                    onFocus={() => setShowItemDropdown(true)}
                    placeholder="सामान का नाम टाइप करें (जैसे चीनी, दाल, तेल)..."
                    className="w-full bg-white border border-slate-300 rounded-xl py-2 pl-9 pr-3 text-xs font-medium text-slate-800 focus:outline-emerald-500"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleAddCustomItem}
                  disabled={!itemSearchText.trim()}
                  className="py-2 px-4 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold rounded-xl transition-all cursor-pointer whitespace-nowrap"
                >
                  + जोड़ें
                </button>
              </div>

              {/* Autocomplete Dropdown */}
              {showItemDropdown && itemSearchText.trim() && filteredInventory.length > 0 && (
                <div className="absolute left-0 right-0 top-full mt-1 bg-white border border-slate-200 rounded-2xl shadow-xl z-20 overflow-hidden divide-y divide-slate-100 max-h-48 overflow-y-auto">
                  {filteredInventory.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleAddInventoryItem(item)}
                      className="w-full text-left p-2.5 hover:bg-emerald-50 flex items-center justify-between transition-colors cursor-pointer"
                    >
                      <div>
                        <div className="font-bold text-xs text-slate-900">
                          {item.nameHi || item.nameEn}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          स्टॉक: {item.stockQty} {item.unit}
                        </div>
                      </div>
                      <div className="font-black text-xs text-emerald-700">
                        ₹{item.salePrice} / {item.unit}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* 3. Items List Table */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs font-bold text-slate-700">
                <span>बिल का सामान ({billItems.length} आइटम्स):</span>
                <span>कुल मूल्य: {formatCurrency(subtotal)}</span>
              </div>

              <div className="space-y-2">
                {billItems.map((item, idx) => (
                  <div
                    key={idx}
                    className="bg-slate-50 border border-slate-200 hover:border-slate-300 rounded-2xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 transition-all"
                  >
                    <div className="flex-1 min-w-0">
                      <div className="font-black text-xs sm:text-sm text-slate-900 truncate">
                        {item.nameHi || item.nameEn}
                      </div>
                      <div className="text-[10px] text-slate-500 font-semibold mt-0.5">
                        इकाई: {item.unit}
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      {/* Quantity input with stepper */}
                      <div className="flex items-center gap-1 bg-white border border-slate-300 rounded-xl p-0.5">
                        <button
                          type="button"
                          onClick={() => handleQuantityChange(idx, Math.max(0.5, item.quantity - 1))}
                          className="w-7 h-7 flex items-center justify-center text-slate-600 hover:bg-slate-100 rounded-lg font-black text-xs cursor-pointer"
                        >
                          -
                        </button>
                        <input
                          type="number"
                          step="any"
                          value={item.quantity}
                          onChange={(e) => handleQuantityChange(idx, parseFloat(e.target.value) || 0)}
                          className="w-14 text-center text-xs font-black text-slate-900 border-none focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => handleQuantityChange(idx, item.quantity + 1)}
                          className="w-7 h-7 flex items-center justify-center text-slate-600 hover:bg-slate-100 rounded-lg font-black text-xs cursor-pointer"
                        >
                          +
                        </button>
                      </div>

                      {/* Rate / Unit Price */}
                      <div className="flex items-center gap-1">
                        <span className="text-[11px] text-slate-500 font-bold">@ ₹</span>
                        <input
                          type="number"
                          step="any"
                          value={item.unitPrice}
                          onChange={(e) => handleUnitPriceChange(idx, parseFloat(e.target.value) || 0)}
                          className="w-16 bg-white border border-slate-300 rounded-xl py-1 px-1.5 text-xs font-bold text-slate-900 text-right focus:outline-emerald-500"
                        />
                      </div>

                      {/* Item Total */}
                      <div className="w-20 text-right font-black text-xs sm:text-sm text-slate-900">
                        {formatCurrency(item.total)}
                      </div>

                      {/* Remove */}
                      <button
                        type="button"
                        onClick={() => handleRemoveItem(idx)}
                        className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                        title="हटाएं"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}

                {billItems.length === 0 && (
                  <div className="p-8 text-center bg-slate-50 border border-dashed border-slate-300 rounded-2xl text-slate-400 text-xs">
                    कोई सामान नहीं है। ऊपर से सामान जोड़ें।
                  </div>
                )}
              </div>
            </div>

            {/* 4. Discount & Payment Details */}
            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {/* Discount */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    कुल छूट (Discount ₹):
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={discount}
                    onChange={(e) => setDiscount(Math.max(0, parseFloat(e.target.value) || 0))}
                    className="w-full bg-white border border-slate-300 rounded-xl py-2 px-3 text-xs font-bold text-emerald-700 focus:outline-emerald-500"
                  />
                </div>

                {/* Payment Method */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    भुगतान माध्यम (Method):
                  </label>
                  <select
                    value={paymentMethod}
                    onChange={(e) => {
                      const m = e.target.value as PaymentMethod;
                      setPaymentMethod(m);
                      if (m === 'CASH' || m === 'UPI') setPaidAmount(grandTotal);
                      if (m === 'CREDIT') setPaidAmount(0);
                    }}
                    className="w-full bg-white border border-slate-300 rounded-xl py-2 px-3 text-xs font-bold text-slate-800 focus:outline-emerald-500"
                  >
                    <option value="CASH">💵 नकद (Cash)</option>
                    <option value="UPI">📱 UPI / QR</option>
                    <option value="CREDIT">📝 पूरा उधार (Credit)</option>
                    <option value="SPLIT">⚖️ आधा नकद / आधा उधार</option>
                  </select>
                </div>

                {/* Paid Amount */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    जमा राशि (Paid Amount ₹):
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    disabled={paymentMethod === 'CREDIT' || paymentMethod === 'CASH' || paymentMethod === 'UPI'}
                    value={paymentMethod === 'CREDIT' ? 0 : (paymentMethod === 'CASH' || paymentMethod === 'UPI' ? grandTotal : paidAmount)}
                    onChange={(e) => setPaidAmount(Math.max(0, parseFloat(e.target.value) || 0))}
                    className="w-full bg-white border border-slate-300 disabled:bg-slate-100 rounded-xl py-2 px-3 text-xs font-bold text-slate-800 focus:outline-emerald-500"
                  />
                </div>
              </div>

              {/* Financial Calculation Summary Bar */}
              <div className="bg-emerald-50 border border-emerald-200/80 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <span className="text-slate-500 font-semibold">उप-कुल (Subtotal): </span>
                  <span className="font-bold text-slate-900">{formatCurrency(subtotal)}</span>
                  {discount > 0 && (
                    <span className="text-emerald-700 ml-2 font-bold">
                      - छूट: {formatCurrency(discount)}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-3">
                  <div>
                    <span className="text-slate-500 font-semibold">कुल बिल: </span>
                    <span className="font-black text-sm text-slate-900">{formatCurrency(grandTotal)}</span>
                  </div>

                  {dueAmount > 0 ? (
                    <span className="px-2 py-0.5 rounded-md font-black bg-rose-100 text-rose-700 text-xs">
                      उधार: {formatCurrency(dueAmount)}
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-md font-bold bg-emerald-100 text-emerald-800 text-xs">
                      पूर्ण चुकता ✓
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Footer Action Buttons */}
          <div className="p-3 sm:p-4 bg-white border-t border-slate-200 flex items-center justify-between gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="py-2.5 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition-all cursor-pointer"
            >
              रद्द करें (Cancel)
            </button>

            <button
              type="submit"
              disabled={isSubmitting || billItems.length === 0}
              className="py-2.5 px-6 bg-emerald-600 hover:bg-emerald-700 active:scale-95 disabled:opacity-50 text-white text-xs sm:text-sm font-black rounded-xl shadow-md transition-all cursor-pointer flex items-center gap-2"
            >
              <CheckCircle className="w-4 h-4" />
              <span>{isSubmitting ? 'सुरक्षित हो रहा है...' : '✓ बिल अपडेट करें (Save Changes)'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
