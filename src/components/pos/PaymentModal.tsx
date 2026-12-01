import React, { useState, useEffect, useRef } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { QRCodeSVG } from 'qrcode.react';
import confetti from 'canvas-confetti';
import { 
  Banknote, 
  QrCode, 
  BookMarked, 
  GitFork, 
  CheckCircle2, 
  X, 
  AlertTriangle,
  ArrowRight,
  Copy,
  Check,
  Edit2,
  ShoppingBag,
  Minus,
  Plus,
  Trash2,
  Gift,
  Search,
  Tag,
  Percent
} from 'lucide-react';
import type { Customer, CartItem, PaymentMethod, Invoice, ShopSettings, InventoryItem } from '../../types';
import { useLanguage } from '../../context/LanguageContext';
import { useSettings } from '../../context/SettingsContext';
import { formatCurrency, formatUnit, calculateRiskLevel } from '../../utils/formatters';
import { playSuccessChime } from '../../utils/audio';
import { db } from '../../db';
import { syncTwoWay, syncPendingToGoogleSheets, syncItemsToGoogleSheets, syncCustomersToGoogleSheets, getDeletedInvoiceNumbers } from '../../utils/googleSheetsSync';
import { getNextInvoiceNumber } from '../../utils/syncReconcile';

interface PaymentModalProps {
  isOpen: boolean;
  cart: CartItem[];
  subtotal: number;
  discount: number;
  grandTotal: number;
  customer: Customer | null;
  onClose: () => void;
  onInvoiceCreated: (invoice: Invoice, updatedCustomerBal?: number) => void;
  onTriggerRiskWarning: (customer: Customer, requestedCredit: number, onConfirm: () => void) => void;
  onOpenCustomerSelect: () => void;
  onSetDiscount?: (discount: number) => void;
  onUpdatePrice?: (itemId: number, newPrice: number, updateCatalog?: boolean) => void;
  onUpdateQuantity?: (itemId: number, newQty: number) => void;
  onToggleComplementary?: (itemId: number) => void;
  onAddComplementaryItem?: (item: InventoryItem, qty?: number) => void;
  onRemoveItem?: (itemId: number) => void;
}

export const PaymentModal: React.FC<PaymentModalProps> = ({
  isOpen,
  cart,
  subtotal,
  discount,
  grandTotal,
  customer,
  onClose,
  onInvoiceCreated,
  onTriggerRiskWarning,
  onOpenCustomerSelect,
  onSetDiscount,
  onUpdatePrice,
  onUpdateQuantity,
  onToggleComplementary,
  onAddComplementaryItem,
  onRemoveItem
}) => {
  const { language, t } = useLanguage();
  const { settings } = useSettings();

  const inventoryItems = useLiveQuery(() => db.items.toArray()) || [];
  const complementaryTaggedItems = inventoryItems.filter((i) => i.isComplementary);

  // Fixed rupee discount at final bill
  const [fixedDiscount, setFixedDiscount] = useState<number>(discount || 0);

  useEffect(() => {
    setFixedDiscount(discount || 0);
  }, [discount]);

  const effectiveGrandTotal = Math.max(0, Number((subtotal - (Number(fixedDiscount) || 0)).toFixed(2)));

  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('CASH');
  const [cashTendered, setCashTendered] = useState<number>(effectiveGrandTotal);
  const [splitPaidAmount, setSplitPaidAmount] = useState<number>(Math.floor(effectiveGrandTotal / 2));
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [showUploadedQr, setShowUploadedQr] = useState(Boolean(settings.qrCodeImageUrl));
  const [copiedUpi, setCopiedUpi] = useState(false);

  // Price & Quantity Editing state at final bill
  const [editingItemId, setEditingItemId] = useState<number | null>(null);
  const [tempPrice, setTempPrice] = useState<number | ''>('');
  const [tempQtyStr, setTempQtyStr] = useState<string>('');
  const [updateCatalogPermanently, setUpdateCatalogPermanently] = useState(false);
  const [showItemsSection, setShowItemsSection] = useState(true);

  // Complementary Items selector
  const [showComplementaryPicker, setShowComplementaryPicker] = useState(false);
  const [compSearchQuery, setCompSearchQuery] = useState('');

  // Auto-sync cashTendered and splitPaidAmount when effectiveGrandTotal changes
  useEffect(() => {
    setCashTendered(effectiveGrandTotal);
    setSplitPaidAmount(Math.floor(effectiveGrandTotal / 2));
  }, [effectiveGrandTotal]);

  const handleDiscountChange = (val: number) => {
    const cleanVal = Math.max(0, Math.min(subtotal, val));
    setFixedDiscount(cleanVal);
    onSetDiscount?.(cleanVal);
  };

  // If cart emptied, close payment modal
  useEffect(() => {
    if (isOpen && cart.length === 0) {
      onClose();
    }
  }, [isOpen, cart.length, onClose]);

  const startEditingItem = (item: CartItem) => {
    setEditingItemId(item.itemId);
    setTempPrice(item.salePrice);
    setTempQtyStr(String(item.quantity));
    setUpdateCatalogPermanently(false);
  };

  const handleSaveItemEdit = (itemId: number) => {
    const parsedQty = parseFloat(tempQtyStr);
    if (!isNaN(parsedQty) && parsedQty > 0 && onUpdateQuantity) {
      onUpdateQuantity(itemId, parsedQty);
    }
    if (typeof tempPrice === 'number' && tempPrice > 0 && onUpdatePrice) {
      onUpdatePrice(itemId, tempPrice, updateCatalogPermanently);
    }
    setEditingItemId(null);
  };

  if (!isOpen) return null;

  // Change to return in cash mode
  const changeToReturn = Math.max(0, Number((cashTendered - effectiveGrandTotal).toFixed(2)));
  
  // Calculate paid & due according to method
  let paidAmount = effectiveGrandTotal;
  let dueAmount = 0;

  if (paymentMethod === 'CREDIT') {
    paidAmount = 0;
    dueAmount = effectiveGrandTotal;
  } else if (paymentMethod === 'SPLIT') {
    paidAmount = Math.min(effectiveGrandTotal, Math.max(0, splitPaidAmount));
    dueAmount = Math.max(0, Number((effectiveGrandTotal - paidAmount).toFixed(2)));
  }

  // UPI payment URI for dynamic QR code
  // format: upi://pay?pa=shop@upi&pn=ShopName&am=1250&cu=INR&tn=Bill
  const shopUpi = settings.upiId || 'denpos@upi';
  const shopNameEncoded = encodeURIComponent(settings.shopName || 'DEN Kirana');
  const upiPayUrl = `upi://pay?pa=${shopUpi}&pn=${shopNameEncoded}&am=${effectiveGrandTotal}&cu=INR&tn=DEN-Bill`;

  const processInvoiceCreation = async () => {
    if (submittingRef.current || isSubmitting) return;
    submittingRef.current = true;
    setIsSubmitting(true);
    try {
      // 1. Generate unique sequential invoice number above active & deleted/tombstoned bills
      const [allExistingInvoices, deletedInvSet] = await Promise.all([
        db.invoices.toArray(),
        getDeletedInvoiceNumbers()
      ]);
      const invoiceNumber = getNextInvoiceNumber(
        allExistingInvoices.map((inv) => inv.invoiceNumber),
        deletedInvSet
      );

      const invoiceItems = cart.map((c) => ({
        itemId: c.itemId,
        nameEn: c.nameEn,
        nameHi: c.nameHi,
        unit: c.unit,
        quantity: c.quantity,
        unitPrice: c.isComplementary ? 0 : (c.effectivePrice || c.salePrice),
        originalPrice: c.salePrice,
        discountPercentage: c.isComplementary ? 100 : (c.isBulkDiscountApplied ? c.bulkDiscountPercentage : undefined),
        bulkDiscountRate: c.bulkDiscountRate,
        isComplementary: Boolean(c.isComplementary),
        costPrice: c.costPrice,
        total: c.isComplementary ? 0 : c.total
      }));

      const newInvoice: Omit<Invoice, 'id'> = {
        invoiceNumber,
        customerId: customer?.id,
        customerName: customer ? customer.name : 'नकद ग्राहक (Walk-in)',
        customerMobile: customer ? customer.mobile : '',
        items: invoiceItems,
        subtotal,
        discount: Number(fixedDiscount) || 0,
        grandTotal: effectiveGrandTotal,
        paidAmount,
        dueAmount,
        paymentMethod,
        syncedToGoogle: false,
        createdAt: Date.now()
      };

      const invoiceId = await db.invoices.add(newInvoice as any);
      const createdInvoice: Invoice = { ...newInvoice, id: invoiceId as number };

      let updatedCustomerBal: number | undefined;

      // 2. If Udhar / Due amount exists, update Customer Ledger & balance
      if (dueAmount > 0 && customer && customer.id) {
        const freshCustomer = await db.customers.get(customer.id);
        const baseBalance = freshCustomer ? freshCustomer.currentBalance : customer.currentBalance;
        const creditLimit = freshCustomer ? freshCustomer.creditLimit : customer.creditLimit;
        const newBalance = baseBalance + dueAmount;
        const newRisk = calculateRiskLevel(newBalance, creditLimit);

        await db.customers.update(customer.id, {
          currentBalance: newBalance,
          riskLevel: newRisk,
          syncedToGoogle: false,
          updatedAt: Date.now()
        });

        const itemsSummary = cart.map(c => `${c.nameHi || c.nameEn} (${c.quantity} ${c.unit})`).join(', ');

        // Add DEBIT ledger entry
        await db.ledger.add({
          customerId: customer.id,
          customerName: customer.name,
          type: 'DEBIT',
          amount: dueAmount,
          paymentMode: 'BILL',
          billId: invoiceId as number,
          invoiceNumber,
          itemsSummary,
          items: invoiceItems,
          description: `बिल #${invoiceNumber}: ${itemsSummary}`,
          runningBalance: newBalance,
          syncedToGoogle: false,
          createdAt: Date.now()
        });

        updatedCustomerBal = newBalance;
      }

      // 3. Decrement Inventory Quantities
      for (const item of cart) {
        const dbItem = await db.items.get(item.itemId);
        if (dbItem) {
          const remainingStock = Math.max(0, Number((dbItem.stockQty - item.quantity).toFixed(2)));
          await db.items.update(item.itemId, {
            stockQty: remainingStock,
            updatedAt: Date.now()
          });
        }
      }

      // 4. Instant fast 2-way sync to Google Sheets (Pushes new bill and pulls cloud updates)
      if (settings.googleSheetsUrl) {
        syncTwoWay(settings.googleSheetsUrl, settings.googleSheetDocumentUrl)
          .catch((e) => console.error('Real-time Google Sheets sync error:', e));
      }

      // 5. Confetti and Sound
      if (settings.enableSound) {
        playSuccessChime();
      }
      try {
        confetti({
          particleCount: 70,
          spread: 60,
          origin: { y: 0.7 }
        });
      } catch (e) {
        // ignore
      }

      // Notify parent to open InvoiceViewModal
      onInvoiceCreated(createdInvoice, updatedCustomerBal);
    } catch (err) {
      console.error('Failed to create bill:', err);
      alert('बिल बनाने में त्रुटि हुई');
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleCompleteBill = () => {
    if (submittingRef.current || isSubmitting) return;

    // If an item is currently being edited, auto-save it first so changes aren't lost
    if (editingItemId !== null) {
      handleSaveItemEdit(editingItemId);
    }

    // If Udhar or Split selected but no registered customer chosen
    if ((paymentMethod === 'CREDIT' || (paymentMethod === 'SPLIT' && dueAmount > 0)) && !customer) {
      alert(
        language === 'hi'
          ? 'उधार बिल बनाने के लिए कृपया ग्राहक का नाम चुनें या नया ग्राहक जोड़ें!'
          : 'Please select or add a customer to extend credit/udhar!'
      );
      onOpenCustomerSelect();
      return;
    }

    // Check Credit Limit if Udhar is involved
    if (dueAmount > 0 && customer) {
      const projectedBalance = customer.currentBalance + dueAmount;
      if (projectedBalance > customer.creditLimit || customer.riskLevel === 'danger') {
        // Trigger Red Zone warning popup
        onTriggerRiskWarning(customer, dueAmount, () => {
          processInvoiceCreation();
        });
        return;
      }
    }

    // Otherwise proceed
    processInvoiceCreation();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/70 backdrop-blur-sm animate-in fade-in">
      <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 max-w-lg w-full overflow-hidden flex flex-col max-h-[94dvh]">
        {/* Modal Top Bar */}
        <div className="bg-gradient-to-r from-emerald-800 to-green-900 text-white p-4 sm:p-5 flex items-center justify-between shrink-0">
          <div>
            <h3 className="font-extrabold text-lg sm:text-xl">
              {language === 'hi' ? 'भुगतान एवं बिल पूर्ण करें' : 'Complete Payment & Bill'}
            </h3>
            <p className="text-emerald-200 text-xs sm:text-sm mt-0.5">
              {customer ? `ग्राहक: ${customer.name}` : 'नकद ग्राहक (Cash Walk-in)'}
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-white/80 hover:text-white p-1.5 rounded-xl hover:bg-white/10"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Billing Summary & Flat Discount Display */}
        <div className="bg-emerald-50/80 border-b border-emerald-100 p-3.5 sm:p-4 shrink-0 space-y-2.5">
          {/* Subtotal & Flat Discount Row */}
          <div className="flex items-center justify-between text-xs text-slate-600 px-1 font-semibold">
            <span>उप-योग (Subtotal):</span>
            <span className="font-bold text-slate-900 text-sm">{formatCurrency(subtotal)}</span>
          </div>

          {/* Flat Rupee Discount Interactive Control */}
          <div className="bg-white rounded-2xl border border-emerald-200/90 p-2.5 shadow-2xs space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-black text-emerald-950 flex items-center gap-1.5">
                <Tag className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                <span>कुल छूट (Flat Discount ₹):</span>
              </label>

              <div className="relative w-32 sm:w-36">
                <span className="absolute left-2.5 top-1.5 text-xs text-slate-400 font-bold">₹</span>
                <input
                  type="number"
                  min="0"
                  max={subtotal}
                  step="any"
                  value={fixedDiscount === 0 ? '' : fixedDiscount}
                  onChange={(e) => {
                    const val = e.target.value === '' ? 0 : parseFloat(e.target.value) || 0;
                    handleDiscountChange(val);
                  }}
                  placeholder="0"
                  className="w-full pl-6 pr-2 py-1 bg-amber-50/60 border border-amber-300 rounded-xl font-black text-sm text-amber-950 text-right focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>
            </div>

            {/* Quick Discount Preset Chips */}
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {[0, 5, 10, 20, 50, 100].map((amt) => {
                const isSelected = fixedDiscount === amt;
                return (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => handleDiscountChange(amt)}
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-lg border transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-emerald-700 text-white border-emerald-800 font-black shadow-2xs'
                        : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-200'
                    }`}
                  >
                    {amt === 0 ? 'छूट हटाएं' : `-₹${amt}`}
                  </button>
                );
              })}

              {/* Round-Off Button */}
              <button
                type="button"
                onClick={() => {
                  const paise = Number((subtotal % 1).toFixed(2));
                  if (paise > 0) {
                    handleDiscountChange(paise);
                  } else {
                    const remainder = subtotal % 10;
                    const disc = remainder > 0 ? remainder : (subtotal % 5);
                    handleDiscountChange(disc > 0 ? disc : 0);
                  }
                }}
                className="text-[10px] font-black px-2 py-0.5 rounded-lg border bg-amber-100 hover:bg-amber-200 text-amber-900 border-amber-300 cursor-pointer transition-all shadow-2xs"
                title="अंतिम बिल को सीधे 10 या 5 के गुणांक में राउंड ऑफ करें"
              >
                🎯 राउंड ऑफ
              </button>
            </div>
          </div>

          {/* Grand Total Display */}
          <div className="flex items-center justify-between pt-1 border-t border-emerald-200/60 px-1">
            <div>
              <div className="text-xs font-black text-emerald-900 uppercase tracking-wider">
                {t('grand_total')} (कुल देय):
              </div>
              {fixedDiscount > 0 && (
                <span className="text-[10px] text-emerald-700 font-bold block">
                  (₹{fixedDiscount} छूट घटाने के बाद)
                </span>
              )}
            </div>
            <div className="text-3xl sm:text-4xl font-black text-emerald-950">
              {formatCurrency(effectiveGrandTotal)}
            </div>
          </div>
        </div>

        {/* Payment Methods Grid */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1 min-h-0">
          {/* Item Rates Review & Edit Section at final bill */}
          <div className="bg-slate-50 border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
            <button
              type="button"
              onClick={() => setShowItemsSection(!showItemsSection)}
              className="w-full p-3 bg-slate-100 hover:bg-slate-200/80 flex items-center justify-between text-xs font-bold text-slate-800 transition-all cursor-pointer"
            >
              <div className="flex items-center gap-1.5">
                <ShoppingBag className="w-4 h-4 text-emerald-700" />
                <span>बिल के सामान ({cart.length}) - रेट जांचें / बदलें</span>
              </div>
              <span className="text-emerald-700 text-xs font-extrabold flex items-center gap-1">
                {showItemsSection ? 'छुपाएं ▲' : 'देखें व बदलें ▼'}
              </span>
            </button>

            {showItemsSection && (
              <div className="p-2.5 divide-y divide-slate-100 max-h-64 overflow-y-auto space-y-2">
                {cart.map((item) => {
                  const isWeight = item.unit === 'KG' || item.unit === 'LITRE';
                  const step = isWeight ? 0.25 : 1;
                  const isEditing = editingItemId === item.itemId;

                  return (
                    <div
                      key={item.itemId}
                      className={`p-2.5 rounded-xl border transition-all ${
                        isEditing
                          ? 'bg-amber-50/80 border-amber-300'
                          : 'bg-white border-slate-200/80'
                      }`}
                    >
                      {/* Top Row: Name, Rate & Line Total */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <h4 className="font-extrabold text-xs sm:text-sm text-slate-900 truncate">
                              {item.nameHi || item.nameEn}
                            </h4>
                            {item.isComplementary && (
                              <span className="text-[10px] font-black text-purple-800 bg-purple-100 px-1.5 py-0.5 rounded border border-purple-300">
                                🎁 मुफ्त (₹0)
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 mt-0.5">
                            <span>
                              {item.isComplementary ? (
                                <span className="text-purple-700 font-extrabold">@₹0.00 / {formatUnit(item.unit, language)}</span>
                              ) : (
                                <>@{formatCurrency(item.effectivePrice || item.salePrice)} / {formatUnit(item.unit, language)}</>
                              )}
                            </span>

                            {!item.isComplementary && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (isEditing) {
                                    setEditingItemId(null);
                                  } else {
                                    startEditingItem(item);
                                  }
                                }}
                                className={`inline-flex items-center gap-1 font-bold px-2 py-0.5 rounded-lg border cursor-pointer transition-all ${
                                  isEditing
                                    ? 'bg-amber-200 text-amber-900 border-amber-300'
                                    : 'bg-blue-50 hover:bg-blue-100 text-blue-700 border-blue-200'
                                }`}
                              >
                                <Edit2 className="w-3 h-3" />
                                <span>{isEditing ? 'बंद करें' : 'रेट / मात्रा बदलें'}</span>
                              </button>
                            )}

                            {onToggleComplementary && (
                              <button
                                type="button"
                                onClick={() => onToggleComplementary(item.itemId)}
                                className={`inline-flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.5 rounded-md border transition-all cursor-pointer ${
                                  item.isComplementary
                                    ? 'bg-purple-200 text-purple-950 border-purple-400 font-black'
                                    : 'bg-slate-100 hover:bg-purple-50 text-slate-600 hover:text-purple-700 border-slate-200'
                                }`}
                                title="कॉम्प्लिमेंट्री टॉगल करें"
                              >
                                <Gift className="w-2.5 h-2.5" />
                                <span>{item.isComplementary ? 'मुफ्त उपहार' : 'मुफ्त बनाएं'}</span>
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Line Total & Remove */}
                        <div className="flex items-center gap-1.5 shrink-0">
                          <div className="text-right">
                            <span className="font-black text-sm text-slate-900 block">
                              {item.isComplementary ? '₹0.00' : formatCurrency(item.total)}
                            </span>
                          </div>
                          {onRemoveItem && (
                            <button
                              type="button"
                              onClick={() => onRemoveItem(item.itemId)}
                              className="text-slate-300 hover:text-rose-600 p-1 rounded-md cursor-pointer transition-all"
                              title="सामान हटाएं"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Normal Quick Quantity Control (when not expanded) */}
                      {!isEditing ? (
                        <div className="mt-2 pt-1.5 border-t border-slate-100 flex items-center justify-between text-xs">
                          <span className="text-slate-500 font-medium">
                            मात्रा: <strong className="text-slate-800">{item.quantity} {formatUnit(item.unit, language)}</strong>
                          </span>

                          {onUpdateQuantity && (
                            <div className="flex items-center gap-1 bg-slate-100 rounded-lg p-0.5 border border-slate-200">
                              <button
                                type="button"
                                onClick={() => {
                                  const next = Math.max(0, Number((item.quantity - step).toFixed(3)));
                                  if (next === 0 && onRemoveItem) {
                                    onRemoveItem(item.itemId);
                                  } else {
                                    onUpdateQuantity(item.itemId, next);
                                  }
                                }}
                                className="w-6 h-6 flex items-center justify-center rounded bg-white text-slate-700 hover:bg-rose-50 hover:text-rose-600 shadow-2xs font-bold cursor-pointer"
                                title="मात्रा कम करें"
                              >
                                <Minus className="w-3 h-3" />
                              </button>

                              <span className="w-12 text-center font-black text-xs text-slate-900">
                                {item.quantity}
                              </span>

                              <button
                                type="button"
                                onClick={() => {
                                  const next = Number((item.quantity + step).toFixed(3));
                                  onUpdateQuantity(item.itemId, next);
                                }}
                                className="w-6 h-6 flex items-center justify-center rounded bg-white text-slate-700 hover:bg-emerald-50 hover:text-emerald-700 shadow-2xs font-bold cursor-pointer"
                                title="मात्रा बढ़ाएं"
                              >
                                <Plus className="w-3 h-3" />
                              </button>
                            </div>
                          )}
                        </div>
                      ) : (
                        /* Expanded Full-Width Edit Panel */
                        <div className="mt-2 pt-2 border-t border-amber-200/80 space-y-2 animate-in fade-in">
                          <div className="grid grid-cols-2 gap-2">
                            {/* Quantity Input (Supports 0.900 cleanly!) */}
                            <div>
                              <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
                                मात्रा ({formatUnit(item.unit, language)}):
                              </label>
                              <div className="flex items-center gap-1 bg-white rounded-lg p-1 border border-slate-300">
                                <button
                                  type="button"
                                  onClick={() => {
                                    const current = parseFloat(tempQtyStr) || item.quantity;
                                    const next = Math.max(step, Number((current - step).toFixed(3)));
                                    setTempQtyStr(String(next));
                                  }}
                                  className="w-5 h-5 flex items-center justify-center rounded bg-slate-100 hover:bg-rose-50 text-slate-700 font-bold cursor-pointer"
                                >
                                  <Minus className="w-3 h-3" />
                                </button>
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  value={tempQtyStr}
                                  onChange={(e) => setTempQtyStr(e.target.value)}
                                  placeholder="उदा. 0.900"
                                  className="w-full text-center font-black text-xs text-slate-900 focus:outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={() => {
                                    const current = parseFloat(tempQtyStr) || item.quantity;
                                    const next = Number((current + step).toFixed(3));
                                    setTempQtyStr(String(next));
                                  }}
                                  className="w-5 h-5 flex items-center justify-center rounded bg-slate-100 hover:bg-emerald-50 text-slate-700 font-bold cursor-pointer"
                                >
                                  <Plus className="w-3 h-3" />
                                </button>
                              </div>
                              {isWeight && (
                                <div className="flex gap-1 mt-1 justify-center">
                                  {[0.25, 0.5, 0.9, 1].map((val) => (
                                    <button
                                      key={val}
                                      type="button"
                                      onClick={() => setTempQtyStr(String(val))}
                                      className="text-[9px] px-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded font-bold cursor-pointer"
                                    >
                                      {val >= 1 ? `${val}kg` : `${val * 1000}g`}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>

                            {/* Rate Input */}
                            <div>
                              <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
                                नया रेट (₹):
                              </label>
                              <div className="relative">
                                <span className="absolute left-2 top-1 text-xs text-slate-400 font-bold">₹</span>
                                <input
                                  type="number"
                                  min="0"
                                  step="any"
                                  value={tempPrice}
                                  onChange={(e) => setTempPrice(e.target.value === '' ? '' : parseFloat(e.target.value))}
                                  className="w-full pl-5 pr-2 py-1 bg-white border border-slate-300 rounded-lg font-black text-xs text-slate-900 focus:outline-none focus:ring-1 focus:ring-amber-500"
                                />
                              </div>
                            </div>
                          </div>

                          {/* Checkbox */}
                          <label className="flex items-center gap-2 cursor-pointer select-none text-[11px] font-bold text-amber-950 bg-white/90 p-1.5 rounded-lg border border-amber-200">
                            <input
                              type="checkbox"
                              checked={updateCatalogPermanently}
                              onChange={(e) => setUpdateCatalogPermanently(e.target.checked)}
                              className="w-4 h-4 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500 cursor-pointer shrink-0"
                            />
                            <span>☑️ कैटलॉग में भी हमेशा के लिए यह नया रेट अपडेट करें</span>
                          </label>

                          {/* Buttons */}
                          <div className="flex items-center gap-2 pt-0.5">
                            <button
                              type="button"
                              onClick={() => handleSaveItemEdit(item.itemId)}
                              className="flex-1 py-1.5 px-3 bg-gradient-to-r from-emerald-600 to-green-600 hover:from-emerald-700 active:scale-95 text-white font-extrabold rounded-lg flex items-center justify-center gap-1 text-xs cursor-pointer shadow-xs transition-all"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>लागू करें</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => setEditingItemId(null)}
                              className="py-1.5 px-3 bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 font-bold rounded-lg text-xs cursor-pointer transition-all"
                            >
                              रद्द करें
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Complementary / Free Gifts Section in Final Billing */}
            <div className="p-2.5 bg-purple-50/70 border-t border-purple-200 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-black text-purple-950">
                  <Gift className="w-4 h-4 text-purple-600" />
                  <span>कॉम्प्लिमेंट्री उपहार (Free Complementary Items):</span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowComplementaryPicker(!showComplementaryPicker)}
                  className="text-[11px] font-black text-purple-800 bg-purple-100 hover:bg-purple-200 px-2 py-0.5 rounded-lg border border-purple-300 transition-colors cursor-pointer"
                >
                  {showComplementaryPicker ? 'छुपाएं ▲' : '+ मुफ्त उपहार जोड़ें ▼'}
                </button>
              </div>

              {showComplementaryPicker && (
                <div className="bg-white border border-purple-200 rounded-xl p-2.5 space-y-2 animate-in fade-in">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                    <input
                      type="text"
                      value={compSearchQuery}
                      onChange={(e) => setCompSearchQuery(e.target.value)}
                      placeholder="सामान खोजें (उदा. धनिया, टॉफी, बिस्कुट)..."
                      className="w-full pl-8 pr-3 py-1.5 border border-slate-300 rounded-lg text-xs"
                    />
                  </div>

                  <div className="max-h-36 overflow-y-auto divide-y divide-slate-100 text-xs">
                    {(compSearchQuery
                      ? inventoryItems.filter(
                          (i) =>
                            (i.nameHi && i.nameHi.toLowerCase().includes(compSearchQuery.toLowerCase())) ||
                            (i.nameEn && i.nameEn.toLowerCase().includes(compSearchQuery.toLowerCase()))
                        )
                      : complementaryTaggedItems.length > 0
                      ? complementaryTaggedItems
                      : inventoryItems.slice(0, 10)
                    ).map((compItem) => (
                      <div key={compItem.id} className="py-1.5 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-bold text-slate-800 block truncate">
                            {compItem.nameHi || compItem.nameEn}
                          </span>
                          <span className="text-[10px] text-slate-400">
                            स्टॉक: {compItem.stockQty} {compItem.unit} • लागत: ₹{compItem.costPrice || 0}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            onAddComplementaryItem?.(compItem, 1);
                            setShowComplementaryPicker(false);
                            setCompSearchQuery('');
                          }}
                          className="px-2.5 py-1 bg-purple-600 hover:bg-purple-700 active:scale-95 text-white font-black text-[11px] rounded-lg shadow-xs transition-all cursor-pointer whitespace-nowrap"
                        >
                          + मुफ्त जोड़ें (₹0)
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="text-xs font-bold text-slate-700">
            {t('payment_method')}
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            {/* CASH */}
            <button
              type="button"
              onClick={() => setPaymentMethod('CASH')}
              className={`p-3 rounded-2xl border-2 text-left transition-all flex flex-col justify-between ${
                paymentMethod === 'CASH'
                  ? 'border-emerald-600 bg-emerald-50 text-emerald-950 shadow-sm'
                  : 'border-slate-200 hover:border-slate-300 bg-white text-slate-700'
              }`}
            >
              <Banknote className={`w-6 h-6 ${paymentMethod === 'CASH' ? 'text-emerald-600' : 'text-slate-500'}`} />
              <div className="mt-2">
                <div className="font-bold text-sm">{t('pay_cash')}</div>
                <div className="text-[11px] text-slate-500">हाथों-हाथ नकद</div>
              </div>
            </button>

            {/* UPI QR */}
            <button
              type="button"
              onClick={() => setPaymentMethod('UPI')}
              className={`p-3 rounded-2xl border-2 text-left transition-all flex flex-col justify-between ${
                paymentMethod === 'UPI'
                  ? 'border-emerald-600 bg-emerald-50 text-emerald-950 shadow-sm'
                  : 'border-slate-200 hover:border-slate-300 bg-white text-slate-700'
              }`}
            >
              <QrCode className={`w-6 h-6 ${paymentMethod === 'UPI' ? 'text-emerald-600' : 'text-slate-500'}`} />
              <div className="mt-2">
                <div className="font-bold text-sm">{t('pay_upi')}</div>
                <div className="text-[11px] text-slate-500">PhonePe, GPay, Paytm</div>
              </div>
            </button>

            {/* UDHAR / CREDIT */}
            <button
              type="button"
              onClick={() => {
                if (!customer) {
                  alert('उधार देने के लिए पहले ग्राहक का नाम चुनें!');
                  onOpenCustomerSelect();
                  return;
                }
                setPaymentMethod('CREDIT');
              }}
              className={`p-3 rounded-2xl border-2 text-left transition-all flex flex-col justify-between ${
                paymentMethod === 'CREDIT'
                  ? 'border-amber-600 bg-amber-50 text-amber-950 shadow-sm'
                  : 'border-slate-200 hover:border-slate-300 bg-white text-slate-700'
              }`}
            >
              <BookMarked className={`w-6 h-6 ${paymentMethod === 'CREDIT' ? 'text-amber-600' : 'text-slate-500'}`} />
              <div className="mt-2">
                <div className="font-bold text-sm">{t('pay_credit')}</div>
                <div className="text-[11px] text-slate-500">खाते में जुड़ेगा</div>
              </div>
            </button>

            {/* SPLIT PAY */}
            <button
              type="button"
              onClick={() => {
                if (!customer) {
                  alert('आधा नकद / आधा उधार के लिए पहले ग्राहक का नाम चुनें!');
                  onOpenCustomerSelect();
                  return;
                }
                setPaymentMethod('SPLIT');
              }}
              className={`p-3 rounded-2xl border-2 text-left transition-all flex flex-col justify-between ${
                paymentMethod === 'SPLIT'
                  ? 'border-blue-600 bg-blue-50 text-blue-950 shadow-sm'
                  : 'border-slate-200 hover:border-slate-300 bg-white text-slate-700'
              }`}
            >
              <GitFork className={`w-6 h-6 ${paymentMethod === 'SPLIT' ? 'text-blue-600' : 'text-slate-500'}`} />
              <div className="mt-2">
                <div className="font-bold text-sm">{t('pay_split')}</div>
                <div className="text-[11px] text-slate-500">कुछ नकद + कुछ उधार</div>
              </div>
            </button>
          </div>

          {/* DYNAMIC CONTENT PER METHOD */}
          {paymentMethod === 'CASH' && (
            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200 space-y-3">
              <label className="block text-xs font-bold text-slate-700">
                {t('amount_received')}
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min="0"
                  value={cashTendered}
                  onChange={(e) => setCashTendered(Number(e.target.value) || 0)}
                  className="w-full px-4 py-2.5 bg-white border border-slate-300 rounded-xl font-bold text-lg text-slate-900 focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              {/* Quick Cash Suggestions */}
              <div className="flex items-center gap-1.5 pt-1">
                {[effectiveGrandTotal, Math.ceil(effectiveGrandTotal / 50) * 50, Math.ceil(effectiveGrandTotal / 100) * 100, 500, 2000]
                  .filter((v, idx, arr) => v >= effectiveGrandTotal && arr.indexOf(v) === idx)
                  .slice(0, 4)
                  .map((amount) => (
                    <button
                      key={amount}
                      type="button"
                      onClick={() => setCashTendered(amount)}
                      className="px-2.5 py-1 bg-white hover:bg-emerald-50 text-xs font-bold text-slate-700 rounded-lg border border-slate-200 shadow-sm"
                    >
                      ₹{amount}
                    </button>
                  ))}
              </div>

              {changeToReturn > 0 && (
                <div className="bg-emerald-100 border border-emerald-300 rounded-xl p-3 flex items-center justify-between">
                  <span className="text-xs font-bold text-emerald-900">
                    {t('change_to_return')}
                  </span>
                  <span className="text-lg font-black text-emerald-900">
                    {formatCurrency(changeToReturn)}
                  </span>
                </div>
              )}
            </div>
          )}

          {paymentMethod === 'UPI' && (
            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200 flex flex-col items-center text-center space-y-3">
              {/* Toggle if merchant uploaded a custom QR image */}
              {settings.qrCodeImageUrl && (
                <div className="flex bg-slate-200 p-1 rounded-xl text-xs font-bold gap-1">
                  <button
                    type="button"
                    onClick={() => setShowUploadedQr(false)}
                    className={`px-3 py-1 rounded-lg transition-all cursor-pointer ${
                      !showUploadedQr
                        ? 'bg-white text-emerald-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    ⚡ बिल राशि QR ({formatCurrency(effectiveGrandTotal)})
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowUploadedQr(true)}
                    className={`px-3 py-1 rounded-lg transition-all cursor-pointer ${
                      showUploadedQr
                        ? 'bg-white text-emerald-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    📷 दुकान का QR स्टेंडी
                  </button>
                </div>
              )}

              <div className="p-3 bg-white rounded-2xl shadow-md border border-slate-200">
                {showUploadedQr && settings.qrCodeImageUrl ? (
                  <img
                    src={settings.qrCodeImageUrl}
                    alt="दुकान का QR कोड"
                    className="w-48 h-48 object-contain rounded-xl"
                  />
                ) : (
                  <QRCodeSVG
                    value={upiPayUrl}
                    size={160}
                    level="M"
                    includeMargin={true}
                  />
                )}
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-center gap-1.5 text-xs text-slate-600">
                  <span>दुकान की UPI ID:</span>
                  <strong className="text-slate-900 font-mono bg-slate-100 px-2 py-0.5 rounded border border-slate-200">
                    {shopUpi}
                  </strong>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(shopUpi);
                      setCopiedUpi(true);
                      setTimeout(() => setCopiedUpi(false), 2000);
                    }}
                    className="p-1 hover:bg-slate-200 rounded text-slate-600 cursor-pointer"
                    title="कॉपी करें"
                  >
                    {copiedUpi ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>

                <p className="text-xs text-emerald-700 font-bold mt-1">
                  ग्राहक से कहें कि किसी भी UPI ऐप (GPay, PhonePe, Paytm) से स्कैन कर {formatCurrency(effectiveGrandTotal)} का भुगतान करें।
                </p>
              </div>
            </div>
          )}

          {paymentMethod === 'CREDIT' && (
            <div className="bg-amber-50 rounded-2xl p-4 border border-amber-200 space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="text-amber-900 font-bold">{t('due_balance')}</span>
                <span className="text-base font-extrabold text-amber-900">
                  {formatCurrency(effectiveGrandTotal)}
                </span>
              </div>
              {customer && (
                <div className="text-xs text-amber-800 pt-1 border-t border-amber-200 flex justify-between">
                  <span>खाते में पहले से बकाया: {formatCurrency(customer.currentBalance)}</span>
                  <span>उधारी सीमा: {formatCurrency(customer.creditLimit)}</span>
                </div>
              )}
            </div>
          )}

          {paymentMethod === 'SPLIT' && (
            <div className="bg-blue-50 rounded-2xl p-4 border border-blue-200 space-y-3">
              <div>
                <label className="block text-xs font-bold text-blue-900 mb-1">
                  नकद / UPI द्वारा प्राप्त राशि (₹)
                </label>
                <input
                  type="number"
                  min="0"
                  max={effectiveGrandTotal}
                  value={splitPaidAmount}
                  onChange={(e) => setSplitPaidAmount(Number(e.target.value) || 0)}
                  className="w-full px-4 py-2 bg-white border border-blue-300 rounded-xl font-bold text-base text-slate-900 focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div className="flex items-center justify-between text-xs text-blue-900 font-bold pt-1">
                <span>{t('due_balance')}:</span>
                <span className="text-sm font-extrabold text-rose-600">
                  {formatCurrency(dueAmount)}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Modal Actions */}
        <div className="p-3 sm:p-4 bg-slate-50 border-t border-slate-200 flex gap-2 sm:gap-3 shrink-0 sticky bottom-0 z-10">
          <button
            type="button"
            onClick={onClose}
            className="py-3 px-4 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs sm:text-sm font-bold rounded-2xl transition-all cursor-pointer"
          >
            {language === 'hi' ? 'रद्द करें' : 'Cancel'}
          </button>

          <button
            type="button"
            disabled={isSubmitting}
            onClick={handleCompleteBill}
            className="flex-1 py-3 px-4 bg-gradient-to-r from-emerald-600 to-green-600 hover:from-emerald-700 hover:to-green-700 active:scale-98 text-white font-extrabold text-sm sm:text-base rounded-2xl shadow-lg shadow-emerald-600/30 flex items-center justify-center gap-2 transition-all cursor-pointer"
          >
            <CheckCircle2 className="w-5 h-5" />
            <span>
              {isSubmitting
                ? 'बिल बन रहा है...'
                : language === 'hi'
                ? 'बिल पूर्ण करें और रसीद देखें'
                : 'Confirm & View Receipt'}
            </span>
            <ArrowRight className="w-4 h-4 ml-1" />
          </button>
        </div>
      </div>
    </div>
  );
};
