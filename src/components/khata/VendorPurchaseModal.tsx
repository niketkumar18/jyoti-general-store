import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import confetti from 'canvas-confetti';
import { 
  X, 
  PackagePlus, 
  CheckCircle, 
  Building2, 
  Plus, 
  ArrowRight,
  Calculator,
  Camera,
  Upload,
  Trash2,
  Search
} from 'lucide-react';
import { db } from '../../db';
import type { Vendor, InventoryItem, UnitType, VendorLedgerEntry, ProductCategory } from '../../types';
import { useLanguage } from '../../context/LanguageContext';
import { useSettings } from '../../context/SettingsContext';
import { useCategories } from '../../utils/categories';
import { formatCurrency } from '../../utils/formatters';
import { playSuccessChime } from '../../utils/audio';
import { syncTwoWay, syncItemsToGoogleSheets, syncVendorsToGoogleSheets } from '../../utils/googleSheetsSync';
import { updateSupplierBill } from '../../utils/billManager';

export interface PurchaseItemRow {
  rowId: string;
  itemId: number | 'NEW' | '';
  name: string;
  category: string;
  quantity: number | '';
  unit: UnitType;
  ratePerUnit: number | '';
  totalCost: number | '';
  newSellingPrice?: number | '';
  updateSellingPriceInGrid?: boolean;
}

interface PurchaseItemRowEditorProps {
  row: PurchaseItemRow;
  index: number;
  totalRows: number;
  items: InventoryItem[];
  categories: ProductCategory[];
  onSelect: (rowId: string, itemId: string) => void;
  onRemove: (rowId: string) => void;
  onQuantityChange: (rowId: string, qty: number | '') => void;
  onRateChange: (rowId: string, rate: number | '') => void;
  onTotalChange: (rowId: string, total: number | '') => void;
  onUpdateRow: (rowId: string, updates: Partial<PurchaseItemRow>) => void;
}

const PurchaseItemRowEditor: React.FC<PurchaseItemRowEditorProps> = ({
  row,
  index,
  totalRows,
  items,
  categories,
  onSelect,
  onRemove,
  onQuantityChange,
  onRateChange,
  onTotalChange,
  onUpdateRow
}) => {
  const [searchText, setSearchText] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [isSearching, setIsSearching] = useState(row.itemId === '');

  const matchedItem = typeof row.itemId === 'number'
    ? items.find((i) => i.id === row.itemId)
    : null;

  const activeCategories = useMemo(() => {
    const usedIds = new Set(items.map((i) => i.category).filter(Boolean));
    return categories.filter((c) => usedIds.has(c.id));
  }, [items, categories]);

  const matchingItems = useMemo(() => {
    const catFiltered =
      selectedCategory === 'ALL'
        ? items
        : items.filter((it) => it.category === selectedCategory);

    if (!searchText.trim()) {
      return catFiltered.slice(0, selectedCategory === 'ALL' ? 10 : 40);
    }
    const q = searchText.toLowerCase().trim();
    return catFiltered
      .filter(
        (it) =>
          (it.nameHi && it.nameHi.toLowerCase().includes(q)) ||
          (it.nameEn && it.nameEn.toLowerCase().includes(q)) ||
          (it.barcode && it.barcode.includes(q)) ||
          (it.category && it.category.toLowerCase().includes(q))
      )
      .slice(0, 20);
  }, [items, selectedCategory, searchText]);

  const rowQty = typeof row.quantity === 'number' && row.quantity > 0 ? row.quantity : 0;
  const rowRate = typeof row.ratePerUnit === 'number' && row.ratePerUnit > 0 ? row.ratePerUnit : 0;

  return (
    <div className="p-3.5 bg-slate-50/95 border border-slate-300 rounded-2xl space-y-3 relative transition-all shadow-2xs">
      {/* Row Header */}
      <div className="flex items-center justify-between pb-1.5 border-b border-slate-200">
        <div className="flex items-center gap-1.5">
          <span className="w-5 h-5 rounded-full bg-emerald-700 text-white text-[11px] font-black flex items-center justify-center">
            {index + 1}
          </span>
          <span className="text-xs font-black text-slate-800">
            सामान #{index + 1} {row.name ? `— ${row.name}` : ''}
          </span>
        </div>
        {totalRows > 1 && (
          <button
            type="button"
            onClick={() => onRemove(row.rowId)}
            className="text-rose-600 hover:text-rose-800 p-1 hover:bg-rose-50 rounded-lg text-xs font-bold flex items-center gap-0.5 cursor-pointer"
            title="इस सामान को बिल से हटाएं"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>हटाएं</span>
          </button>
        )}
      </div>

      {/* Product Selection: 3 States (Selected DB Item / Brand New Item / Live Search) */}
      {typeof row.itemId === 'number' && matchedItem && !isSearching ? (
        <div className="bg-emerald-50/80 border-2 border-emerald-400 rounded-xl p-2.5 flex items-center justify-between shadow-xs">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-emerald-600 text-white font-black text-xs flex items-center justify-center shrink-0">
              📦
            </div>
            <div className="min-w-0">
              <div className="font-extrabold text-xs sm:text-sm text-slate-900 truncate">
                {matchedItem.nameHi || matchedItem.nameEn}
              </div>
              <div className="text-[11px] text-slate-600 flex items-center gap-2 mt-0.5 flex-wrap">
                <span>मौजूदा स्टॉक: <strong className="text-slate-800">{matchedItem.stockQty} {matchedItem.unit}</strong></span>
                <span>•</span>
                <span>पिछली खरीद: <strong className="text-emerald-700">₹{matchedItem.costPrice || 0}</strong></span>
                <span>•</span>
                <span>बिक्री दर: <strong className="text-slate-800">₹{matchedItem.salePrice || 0}</strong></span>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setIsSearching(true);
              setSearchText('');
            }}
            className="ml-2 px-2.5 py-1 text-xs font-bold text-emerald-800 bg-white hover:bg-emerald-100 border border-emerald-300 rounded-lg cursor-pointer transition-colors shrink-0"
          >
            🔍 बदलें
          </button>
        </div>
      ) : row.itemId === 'NEW' ? (
        <div className="p-3 bg-amber-50 border border-amber-300 rounded-xl space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-black text-amber-950 flex items-center gap-1">
              <span>✨ नया सामान (दुकान में पहले से नहीं है):</span>
            </span>
            <button
              type="button"
              onClick={() => {
                onSelect(row.rowId, '');
                setIsSearching(true);
                setSearchText('');
              }}
              className="text-xs text-amber-800 underline font-bold cursor-pointer hover:text-amber-950"
            >
              ↩ मौजूदा सामान में से खोजें
            </button>
          </div>
          <input
            type="text"
            required
            placeholder="उदा. चीनी (Sugar) / फॉर्च्यून तेल 1L"
            value={row.name}
            onChange={(e) => onUpdateRow(row.rowId, { name: e.target.value })}
            className="w-full px-2.5 py-1.5 bg-white border border-amber-300 rounded-lg text-xs font-bold text-slate-900"
            autoFocus
          />
          <div className="grid grid-cols-2 gap-2">
            <select
              value={row.category}
              onChange={(e) => onUpdateRow(row.rowId, { category: e.target.value })}
              className="px-2 py-1.5 bg-white border border-amber-300 rounded-lg text-xs font-medium"
            >
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.nameHi || cat.nameEn}
                </option>
              ))}
            </select>
            <input
              type="number"
              step="any"
              min="0"
              placeholder="अनुमानित बिक्री दर ₹"
              value={row.newSellingPrice || ''}
              onChange={(e) => onUpdateRow(row.rowId, { newSellingPrice: e.target.value ? parseFloat(e.target.value) : '' })}
              className="px-2 py-1.5 bg-white border border-amber-300 rounded-lg text-xs font-medium"
            />
          </div>
        </div>
      ) : (
        /* Live Search Mode */
        <div className="space-y-1.5">
          <label className="block text-[11px] font-bold text-slate-700 flex items-center justify-between">
            <span>दुकान का सामान खोजें (Product Search) *</span>
            {matchedItem && (
              <button
                type="button"
                onClick={() => setIsSearching(false)}
                className="text-[10px] text-emerald-700 underline font-bold"
              >
                रद्द करें
              </button>
            )}
          </label>
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              placeholder="🔍 सामान का नाम, बारकोड या श्रेणी खोजें (उदा. आटा, तेल, Parle)..."
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              className="w-full pl-9 pr-8 py-2 bg-white border-2 border-emerald-400 rounded-xl text-xs sm:text-sm font-bold text-slate-900 focus:ring-2 focus:ring-emerald-500 shadow-xs"
              autoFocus
            />
            {searchText && (
              <button
                type="button"
                onClick={() => setSearchText('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Quick Category Filter Pills */}
          {activeCategories.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
              <button
                type="button"
                onClick={() => setSelectedCategory('ALL')}
                className={`px-2.5 py-1 rounded-full text-[11px] font-bold whitespace-nowrap border transition-colors cursor-pointer shrink-0 ${
                  selectedCategory === 'ALL'
                    ? 'bg-emerald-700 text-white border-emerald-700 shadow-2xs'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                सभी ({items.length})
              </button>
              {activeCategories.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setSelectedCategory(cat.id === selectedCategory ? 'ALL' : cat.id)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-bold whitespace-nowrap border transition-colors cursor-pointer shrink-0 ${
                    selectedCategory === cat.id
                      ? 'bg-emerald-700 text-white border-emerald-700 shadow-2xs'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  {cat.nameHi || cat.nameEn}
                </button>
              ))}
            </div>
          )}

          {/* Search Results List */}
          <div className="bg-white border border-slate-300 rounded-xl shadow-md max-h-48 overflow-y-auto divide-y divide-slate-100">
            {matchingItems.length > 0 ? (
              matchingItems.map((it) => (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => {
                    onSelect(row.rowId, String(it.id));
                    setIsSearching(false);
                    setSearchText('');
                  }}
                  className="w-full p-2 text-left hover:bg-emerald-50 transition-colors flex items-center justify-between cursor-pointer group"
                >
                  <div className="min-w-0 pr-2">
                    <div className="font-extrabold text-xs text-slate-900 group-hover:text-emerald-900 truncate">
                      {it.nameHi || it.nameEn}
                    </div>
                    <div className="text-[10px] text-slate-500 mt-0.5">
                      मौजूदा स्टॉक: <strong className="text-slate-700">{it.stockQty} {it.unit}</strong> • खरीद दर: <strong className="text-emerald-700">₹{it.costPrice || 0}</strong>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="text-[10px] font-bold bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded">
                      {it.unit}
                    </span>
                  </div>
                </button>
              ))
            ) : (
              <div className="p-2.5 text-center text-xs text-slate-500">
                "{searchText}" नाम का कोई सामान इन्वेंटरी में नहीं मिला
              </div>
            )}

            {/* Quick Add New Product button at bottom of search results */}
            <div className="p-1.5 bg-amber-50 text-center border-t border-amber-200">
              <button
                type="button"
                onClick={() => {
                  onSelect(row.rowId, 'NEW');
                  if (searchText.trim()) {
                    onUpdateRow(row.rowId, { name: searchText.trim() });
                  }
                  setIsSearching(false);
                }}
                className="w-full py-1.5 px-3 bg-amber-500 hover:bg-amber-600 active:scale-98 text-white rounded-lg text-xs font-bold flex items-center justify-center gap-1 cursor-pointer transition-all shadow-xs"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>+ नया सामान जोड़ें {searchText.trim() ? `"${searchText.trim()}"` : '(जो दुकान में नहीं है)'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quantity, Unit, Cost Rate & Total in 4-column responsive grid */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
        <div>
          <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
            मात्रा (Qty) *
          </label>
          <input
            type="number"
            step="any"
            min="0.001"
            required
            value={row.quantity}
            onChange={(e) => onQuantityChange(row.rowId, e.target.value ? parseFloat(e.target.value) : '')}
            placeholder="10"
            className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-sm font-black text-slate-900"
          />
        </div>

        <div>
          <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
            इकाई (Unit)
          </label>
          <select
            value={row.unit}
            onChange={(e) => onUpdateRow(row.rowId, { unit: e.target.value as UnitType })}
            className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-bold text-slate-800"
          >
            <option value="KG">किलो (KG)</option>
            <option value="PACKET">पैकेट (PACKET)</option>
            <option value="PIECE">पीस (PIECE)</option>
            <option value="LITRE">लीटर (LITRE)</option>
            <option value="GM">ग्राम (GM)</option>
            <option value="ML">मिलीलीटर (ML)</option>
            <option value="DOZEN">दर्जन (DOZEN)</option>
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
            खरीद दर ₹/इकाई *
          </label>
          <input
            type="number"
            step="any"
            min="0"
            required
            value={row.ratePerUnit}
            onChange={(e) => onRateChange(row.rowId, e.target.value ? parseFloat(e.target.value) : '')}
            placeholder="उदा. 45"
            className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-sm font-black text-slate-900"
          />
        </div>

        <div>
          <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
            कुल लागत (₹) *
          </label>
          <input
            type="number"
            step="any"
            min="0"
            required
            value={row.totalCost}
            onChange={(e) => onTotalChange(row.rowId, e.target.value ? parseFloat(e.target.value) : '')}
            placeholder="उदा. 450"
            className="w-full px-2.5 py-1.5 bg-white border border-emerald-300 rounded-lg text-sm font-black text-emerald-800"
          />
        </div>
      </div>

      {/* Stock Increase Preview */}
      {matchedItem && rowQty > 0 && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-2.5 py-1.5 text-xs text-emerald-950 flex items-center justify-between">
          <span className="font-semibold">📦 स्टॉक प्रभाव:</span>
          <span>
            <strong className="text-slate-800">{matchedItem.stockQty} {row.unit}</strong> + {rowQty} {row.unit} = <strong className="text-emerald-700 font-black text-sm">{Number(((matchedItem.stockQty || 0) + rowQty).toFixed(2))} {row.unit}</strong>
          </span>
        </div>
      )}
    </div>
  );
};

interface VendorPurchaseModalProps {
  isOpen: boolean;
  initialVendorId?: number | null;
  initialItemId?: number | null;
  entryToEdit?: VendorLedgerEntry | null;
  onClose: () => void;
  onPurchaseComplete?: (createdEntry?: VendorLedgerEntry) => void;
}

export const VendorPurchaseModal: React.FC<VendorPurchaseModalProps> = ({
  isOpen,
  initialVendorId,
  initialItemId,
  entryToEdit,
  onClose,
  onPurchaseComplete
}) => {
  const { language } = useLanguage();
  const { settings } = useSettings();
  const { categories } = useCategories();

  const vendors = useLiveQuery(() => db.vendors.toArray()) || [];
  const items = useLiveQuery(() => db.items.toArray()) || [];

  // Form State
  const [selectedVendorId, setSelectedVendorId] = useState<number | ''>('');
  const [purchaseItems, setPurchaseItems] = useState<PurchaseItemRow[]>([
    {
      rowId: 'row-1',
      itemId: '',
      name: '',
      category: 'other',
      quantity: 10,
      unit: 'KG',
      ratePerUnit: '',
      totalCost: '',
      newSellingPrice: '',
      updateSellingPriceInGrid: true
    }
  ]);

  // Overall Bill & Payment details
  const [paidAmount, setPaidAmount] = useState<number | ''>('');
  const [hasManuallyEditedPaid, setHasManuallyEditedPaid] = useState(false);
  const [paymentMode, setPaymentMode] = useState<'CASH' | 'UPI' | 'BANK'>('CASH');
  const [billNumber, setBillNumber] = useState('');
  const [billImage, setBillImage] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Quick Add Vendor inline state
  const [showQuickAddVendor, setShowQuickAddVendor] = useState(false);
  const [newVendorName, setNewVendorName] = useState('');
  const [newVendorFirm, setNewVendorFirm] = useState('');
  const [newVendorMobile, setNewVendorMobile] = useState('');

  // Supplier Search State
  const [vendorSearchQuery, setVendorSearchQuery] = useState('');
  const [isVendorSearchOpen, setIsVendorSearchOpen] = useState(false);

  // Filtered vendors based on search input
  const filteredVendors = useMemo(() => {
    if (!vendorSearchQuery.trim()) return vendors;
    const q = vendorSearchQuery.toLowerCase().trim();
    return vendors.filter(
      (v) =>
        (v.name && v.name.toLowerCase().includes(q)) ||
        (v.firmName && v.firmName.toLowerCase().includes(q)) ||
        (v.mobile && v.mobile.includes(q)) ||
        (v.category && v.category.toLowerCase().includes(q)) ||
        (v.address && v.address.toLowerCase().includes(q))
    );
  }, [vendors, vendorSearchQuery]);

  const handleUpdateRow = (rowId: string, updates: Partial<PurchaseItemRow>) => {
    setPurchaseItems((prev) =>
      prev.map((r) => (r.rowId === rowId ? { ...r, ...updates } : r))
    );
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 8 * 1024 * 1024) {
      alert('फोटो का साइज 8MB से कम होना चाहिए');
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      const result = event.target?.result as string;
      setBillImage(result);
    };
    reader.readAsDataURL(file);
  };

  // Pre-populate form when editing an existing bill
  useEffect(() => {
    if (entryToEdit && isOpen) {
      setSelectedVendorId(entryToEdit.vendorId);
      setBillNumber(entryToEdit.billNumber || '');
      setBillImage(entryToEdit.billImageUrl || null);
      setPaymentMode((entryToEdit.paymentMode as any) || 'CASH');
      setPaidAmount(typeof entryToEdit.paidAmount === 'number' ? entryToEdit.paidAmount : (entryToEdit.amount || 0));
      setHasManuallyEditedPaid(true);
      setNotes(entryToEdit.description || '');

      const itemsList = (entryToEdit.items && entryToEdit.items.length > 0)
        ? entryToEdit.items
        : entryToEdit.itemName
          ? [{
              name: entryToEdit.itemName,
              quantity: entryToEdit.itemQuantity || 1,
              unit: entryToEdit.itemUnit || ('PCS' as UnitType),
              costPrice: entryToEdit.unitCostPrice || 0,
              total: entryToEdit.amount,
              itemId: entryToEdit.itemId
            }]
          : [];

      if (itemsList.length > 0) {
        setPurchaseItems(
          itemsList.map((it, idx) => ({
            rowId: `row-${idx}-${Date.now()}`,
            itemId: it.itemId || 'NEW',
            name: it.name,
            category: 'other',
            quantity: it.quantity,
            unit: it.unit,
            ratePerUnit: it.costPrice,
            totalCost: it.total || Number((it.quantity * it.costPrice).toFixed(2)),
            newSellingPrice: '',
            updateSellingPriceInGrid: false
          }))
        );
      }
    }
  }, [entryToEdit, isOpen]);

  // Synchronize initialVendorId and fallback to first vendor or item vendor
  useEffect(() => {
    if (entryToEdit) return;
    if (initialVendorId) {
      setSelectedVendorId(initialVendorId);
    } else if (vendors.length > 0 && selectedVendorId === '') {
      setSelectedVendorId(vendors[0].id || '');
    }
  }, [initialVendorId, vendors, entryToEdit]);

  // Synchronize initialItemId when opened from stock page
  useEffect(() => {
    if (entryToEdit) return;
    if (initialItemId && items.length > 0) {
      const matched = items.find((i) => i.id === initialItemId);
      if (matched) {
        const qty = 10;
        const rate = matched.costPrice || 0;
        setPurchaseItems([
          {
            rowId: `row-${Date.now()}`,
            itemId: matched.id!,
            name: matched.nameHi || matched.nameEn,
            category: matched.category,
            quantity: qty,
            unit: matched.unit,
            ratePerUnit: rate > 0 ? rate : '',
            totalCost: rate > 0 ? Number((qty * rate).toFixed(2)) : '',
            newSellingPrice: matched.salePrice || '',
            updateSellingPriceInGrid: true
          }
        ]);
        if (matched.preferredVendorId && !initialVendorId) {
          setSelectedVendorId(matched.preferredVendorId);
        }
      }
    } else if (!initialItemId && isOpen) {
      // Default initial empty item
      if (purchaseItems.length === 0 || (purchaseItems.length === 1 && purchaseItems[0].itemId === '')) {
        setPurchaseItems([
          {
            rowId: `row-${Date.now()}`,
            itemId: '',
            name: '',
            category: 'other',
            quantity: 10,
            unit: 'KG',
            ratePerUnit: '',
            totalCost: '',
            newSellingPrice: '',
            updateSellingPriceInGrid: true
          }
        ]);
      }
    }
  }, [initialItemId, isOpen, entryToEdit]);

  // Calculate Total Bill Cost
  const totalBillCost = useMemo(() => {
    return Number(
      purchaseItems
        .reduce((sum, row) => {
          const cost = typeof row.totalCost === 'number' ? row.totalCost : 0;
          return sum + cost;
        }, 0)
        .toFixed(2)
    );
  }, [purchaseItems]);

  // Keep paidAmount matching totalBillCost unless user manually edited it
  useEffect(() => {
    if (!hasManuallyEditedPaid) {
      setPaidAmount(totalBillCost > 0 ? totalBillCost : '');
    }
  }, [totalBillCost, hasManuallyEditedPaid]);

  if (!isOpen) return null;

  const currentVendor = typeof selectedVendorId === 'number'
    ? vendors.find((v) => v.id === selectedVendorId)
    : null;

  const numPaid = typeof paidAmount === 'number' && paidAmount >= 0 ? paidAmount : 0;
  const calculatedDue = Math.max(0, Number((totalBillCost - numPaid).toFixed(2)));

  // Add another item row to the bill
  const handleAddItemRow = () => {
    setPurchaseItems((prev) => [
      ...prev,
      {
        rowId: `row-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        itemId: '',
        name: '',
        category: 'other',
        quantity: 1,
        unit: 'PIECE',
        ratePerUnit: '',
        totalCost: '',
        newSellingPrice: '',
        updateSellingPriceInGrid: true
      }
    ]);
  };

  // Remove an item row from the bill
  const handleRemoveItemRow = (rowId: string) => {
    if (purchaseItems.length <= 1) {
      alert('बिल में कम से कम 1 सामान होना आवश्यक है');
      return;
    }
    setPurchaseItems((prev) => prev.filter((r) => r.rowId !== rowId));
  };

  // Item select handler for a row
  const handleItemSelect = (rowId: string, val: string) => {
    setPurchaseItems((prev) =>
      prev.map((row) => {
        if (row.rowId !== rowId) return row;
        if (val === 'NEW') {
          return {
            ...row,
            itemId: 'NEW',
            name: '',
            unit: 'PIECE',
            ratePerUnit: '',
            totalCost: '',
            newSellingPrice: ''
          };
        }
        if (val === '') {
          return {
            ...row,
            itemId: '',
            name: '',
            ratePerUnit: '',
            totalCost: '',
            newSellingPrice: ''
          };
        }
        const matched = items.find((i) => i.id === Number(val));
        if (!matched) return row;
        const q = typeof row.quantity === 'number' && row.quantity > 0 ? row.quantity : 1;
        const rate = matched.costPrice || 0;
        return {
          ...row,
          itemId: matched.id!,
          name: matched.nameHi || matched.nameEn,
          category: matched.category,
          unit: matched.unit,
          ratePerUnit: rate > 0 ? rate : '',
          totalCost: rate > 0 ? Number((q * rate).toFixed(2)) : '',
          newSellingPrice: matched.salePrice || ''
        };
      })
    );
  };

  // Row quantity change
  const handleRowQuantityChange = (rowId: string, qty: number | '') => {
    setPurchaseItems((prev) =>
      prev.map((row) => {
        if (row.rowId !== rowId) return row;
        const numQ = typeof qty === 'number' && qty > 0 ? qty : 0;
        const numR = typeof row.ratePerUnit === 'number' && row.ratePerUnit > 0 ? row.ratePerUnit : 0;
        return {
          ...row,
          quantity: qty,
          totalCost: numQ > 0 && numR > 0 ? Number((numQ * numR).toFixed(2)) : row.totalCost
        };
      })
    );
  };

  // Row rate per unit change
  const handleRowRateChange = (rowId: string, rate: number | '') => {
    setPurchaseItems((prev) =>
      prev.map((row) => {
        if (row.rowId !== rowId) return row;
        const numQ = typeof row.quantity === 'number' && row.quantity > 0 ? row.quantity : 0;
        const numR = typeof rate === 'number' && rate > 0 ? rate : 0;
        return {
          ...row,
          ratePerUnit: rate,
          totalCost: numQ > 0 && numR > 0 ? Number((numQ * numR).toFixed(2)) : row.totalCost
        };
      })
    );
  };

  // Row total cost change
  const handleRowTotalChange = (rowId: string, total: number | '') => {
    setPurchaseItems((prev) =>
      prev.map((row) => {
        if (row.rowId !== rowId) return row;
        const numQ = typeof row.quantity === 'number' && row.quantity > 0 ? row.quantity : 0;
        const numT = typeof total === 'number' && total >= 0 ? total : 0;
        return {
          ...row,
          totalCost: total,
          ratePerUnit: numQ > 0 && numT > 0 ? Number((numT / numQ).toFixed(2)) : row.ratePerUnit
        };
      })
    );
  };

  // Quick Add Vendor inline
  const handleQuickAddVendorSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newVendorName.trim()) return;

    const newV: Omit<Vendor, 'id'> = {
      name: newVendorName.trim(),
      firmName: newVendorFirm.trim() || undefined,
      mobile: newVendorMobile.trim() || '0000000000',
      currentBalance: 0,
      totalPurchased: 0,
      totalPaid: 0,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };

    const newId = await db.vendors.add(newV as any);
    setSelectedVendorId(newId as number);
    setShowQuickAddVendor(false);
    setNewVendorName('');
    setNewVendorFirm('');
    setNewVendorMobile('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || isSubmitting) return;

    if (!selectedVendorId || typeof selectedVendorId !== 'number') {
      alert('कृपया सप्लायर (Vendor) चुनें या नया जोड़ें');
      return;
    }
    if (purchaseItems.length === 0) {
      alert('कृपया कम से कम एक सामान जोड़ें');
      return;
    }

    // Validate each row
    for (let idx = 0; idx < purchaseItems.length; idx++) {
      const row = purchaseItems[idx];
      if (!row.itemId) {
        alert(`सामान #${idx + 1}: कृपया सामान चुनें या नाम भरें`);
        return;
      }
      if (row.itemId === 'NEW' && !row.name.trim()) {
        alert(`सामान #${idx + 1}: कृपया नए सामान का नाम भरें`);
        return;
      }
      const numQ = typeof row.quantity === 'number' ? row.quantity : 0;
      const numR = typeof row.ratePerUnit === 'number' ? row.ratePerUnit : 0;
      if (numQ <= 0) {
        alert(`सामान #${idx + 1} (${row.name || 'नया'}): कृपया वैध मात्रा (Quantity) दर्ज करें`);
        return;
      }
      if (numR <= 0) {
        alert(`सामान #${idx + 1} (${row.name || 'नया'}): कृपया वैध खरीद दर (Rate per unit) दर्ज करें`);
        return;
      }
    }

    const vendor = await db.vendors.get(selectedVendorId);
    if (!vendor) {
      alert('सप्लायर नहीं मिला');
      return;
    }

    // Branch for Editing an Existing Purchase Bill
    if (entryToEdit && entryToEdit.id) {
      submittingRef.current = true;
      setIsSubmitting(true);
      try {
        const processedItemsForLedger: Array<{
          name: string;
          quantity: number;
          unit: UnitType;
          costPrice: number;
          total: number;
          itemId?: number;
        }> = [];

        for (const row of purchaseItems) {
          const numQty = typeof row.quantity === 'number' && row.quantity > 0 ? row.quantity : 0;
          const numRate = typeof row.ratePerUnit === 'number' && row.ratePerUnit > 0 ? row.ratePerUnit : 0;
          const numTotal = typeof row.totalCost === 'number' && row.totalCost > 0 ? row.totalCost : Number((numQty * numRate).toFixed(2));

          if (row.itemId === 'NEW') {
            const effectiveCost = numRate;
            const effectiveSale = typeof row.newSellingPrice === 'number' && row.newSellingPrice > 0
              ? row.newSellingPrice
              : Math.round(effectiveCost * 1.25);

            const createdId = await db.items.add({
              nameHi: row.name.trim(),
              nameEn: row.name.trim(),
              category: row.category || 'other',
              unit: row.unit,
              salePrice: effectiveSale,
              costPrice: effectiveCost,
              stockQty: 0, // updateSupplierBill adds the qty delta
              lowStockThreshold: 5,
              preferredVendorId: vendor.id,
              preferredVendorName: vendor.firmName || vendor.name,
              createdAt: Date.now(),
              updatedAt: Date.now()
            });

            processedItemsForLedger.push({
              name: row.name.trim(),
              quantity: numQty,
              unit: row.unit,
              costPrice: effectiveCost,
              total: numTotal,
              itemId: createdId as number
            });
          } else if (typeof row.itemId === 'number') {
            const dbItem = await db.items.get(row.itemId);
            if (row.updateSellingPriceInGrid && typeof row.newSellingPrice === 'number' && row.newSellingPrice > 0 && dbItem) {
              await db.items.update(dbItem.id!, {
                salePrice: row.newSellingPrice,
                updatedAt: Date.now()
              });
            }
            processedItemsForLedger.push({
              name: row.name.trim() || dbItem?.nameHi || dbItem?.nameEn || 'Item',
              quantity: numQty,
              unit: row.unit || dbItem?.unit || 'PIECE',
              costPrice: numRate,
              total: numTotal,
              itemId: row.itemId
            });
          }
        }

        const itemsSummaryDesc = processedItemsForLedger
          .map(it => `${it.name} (${it.quantity} ${it.unit} @ ₹${it.costPrice})`)
          .join(', ');

        const updatedEntry = await updateSupplierBill(
          entryToEdit.id,
          {
            vendorId: vendor.id!,
            amount: totalBillCost,
            paidAmount: numPaid,
            dueAmount: calculatedDue,
            paymentMode: paymentMode,
            billNumber: billNumber.trim() || undefined,
            billImageUrl: billImage || undefined,
            items: processedItemsForLedger,
            description: `माल खरीद: ${itemsSummaryDesc} — नकद: ₹${numPaid}, उधार: ₹${calculatedDue}`
          },
          settings
        );

        if (settings.enableSound) {
          playSuccessChime();
        }

        if (onPurchaseComplete) onPurchaseComplete(updatedEntry);
        onClose();
      } catch (err: any) {
        console.error('Failed to update stock purchase bill:', err);
        alert('सप्लायर बिल अपडेट करने में त्रुटि: ' + (err?.message || 'अज्ञात समस्या'));
      } finally {
        submittingRef.current = false;
        setIsSubmitting(false);
      }
      return;
    }

    submittingRef.current = true;
    setIsSubmitting(true);
    try {
      const processedItemsForLedger: Array<{
        name: string;
        quantity: number;
        unit: UnitType;
        costPrice: number;
        total: number;
        itemId?: number;
      }> = [];

      // 1. Process all items and update stock in database
      for (const row of purchaseItems) {
        const numQty = typeof row.quantity === 'number' && row.quantity > 0 ? row.quantity : 0;
        const numRate = typeof row.ratePerUnit === 'number' && row.ratePerUnit > 0 ? row.ratePerUnit : 0;
        const numTotal = typeof row.totalCost === 'number' && row.totalCost > 0 ? row.totalCost : Number((numQty * numRate).toFixed(2));

        if (row.itemId === 'NEW') {
          const effectiveCost = numRate;
          const effectiveSale = typeof row.newSellingPrice === 'number' && row.newSellingPrice > 0
            ? row.newSellingPrice
            : Math.round(effectiveCost * 1.25);

          const createdId = await db.items.add({
            nameHi: row.name.trim(),
            nameEn: row.name.trim(),
            category: row.category || 'other',
            unit: row.unit,
            salePrice: effectiveSale,
            costPrice: effectiveCost,
            stockQty: numQty,
            lowStockThreshold: 5,
            preferredVendorId: vendor.id,
            preferredVendorName: vendor.firmName || vendor.name,
            createdAt: Date.now(),
            updatedAt: Date.now()
          });

          processedItemsForLedger.push({
            name: row.name.trim(),
            quantity: numQty,
            unit: row.unit,
            costPrice: effectiveCost,
            total: numTotal,
            itemId: createdId as number
          });
        } else if (typeof row.itemId === 'number') {
          const dbItem = await db.items.get(row.itemId);
          if (dbItem && dbItem.id) {
            const currentStock = dbItem.stockQty || 0;
            const newStock = Number((currentStock + numQty).toFixed(2));
            const effectiveCost = numRate > 0 ? numRate : dbItem.costPrice;
            const effectiveSale = (row.updateSellingPriceInGrid && typeof row.newSellingPrice === 'number' && row.newSellingPrice > 0)
              ? row.newSellingPrice
              : dbItem.salePrice;

            await db.items.update(dbItem.id, {
              stockQty: newStock,
              costPrice: effectiveCost,
              salePrice: effectiveSale,
              preferredVendorId: vendor.id,
              preferredVendorName: vendor.firmName || vendor.name,
              updatedAt: Date.now()
            });

            processedItemsForLedger.push({
              name: dbItem.nameHi || dbItem.nameEn,
              quantity: numQty,
              unit: row.unit || dbItem.unit,
              costPrice: effectiveCost,
              total: numTotal,
              itemId: dbItem.id
            });
          }
        }
      }

      // 2. Update Vendor Balance and Totals
      const prevBal = vendor.currentBalance || 0;
      const newBal = Number((prevBal + calculatedDue).toFixed(2)); // Increase payable debt
      const newPurchased = Number(((vendor.totalPurchased || 0) + totalBillCost).toFixed(2));
      const newPaidTotal = Number(((vendor.totalPaid || 0) + numPaid).toFixed(2));

      await db.vendors.update(vendor.id!, {
        currentBalance: newBal,
        totalPurchased: newPurchased,
        totalPaid: newPaidTotal,
        updatedAt: Date.now()
      });

      // 3. Create Vendor Ledger Entry
      const itemsSummaryDesc = processedItemsForLedger
        .map(it => `${it.name} (${it.quantity} ${it.unit} @ ₹${it.costPrice})`)
        .join(', ');

      const newLedgerEntryData: Omit<VendorLedgerEntry, 'id'> = {
        vendorId: vendor.id!,
        vendorName: vendor.name,
        type: 'PURCHASE',
        amount: totalBillCost,
        paidAmount: numPaid,
        dueAmount: calculatedDue,
        paymentMode: paymentMode,
        itemId: processedItemsForLedger[0]?.itemId,
        itemName: processedItemsForLedger[0]?.name,
        itemQuantity: processedItemsForLedger[0]?.quantity,
        itemUnit: processedItemsForLedger[0]?.unit,
        unitCostPrice: processedItemsForLedger[0]?.costPrice,
        items: processedItemsForLedger,
        billNumber: billNumber.trim() || undefined,
        billImageUrl: billImage || undefined,
        description: `माल खरीद: ${itemsSummaryDesc} — नकद: ₹${numPaid}, उधार: ₹${calculatedDue}`,
        runningBalance: newBal,
        syncedToGoogle: false,
        createdAt: Date.now()
      };

      const createdLedgerId = await db.vendorLedger.add(newLedgerEntryData as any);
      const createdEntry: VendorLedgerEntry = {
        id: createdLedgerId as number,
        ...newLedgerEntryData
      };

      // 4. Instant 2-way sync to Google Sheets (single serialized push + pull)
      if (settings.googleSheetsUrl) {
        syncTwoWay(settings.googleSheetsUrl, settings.googleSheetDocumentUrl)
          .catch((e) => console.error('Vendor purchase sync error:', e));
      }

      if (settings.enableSound) {
        playSuccessChime();
      }
      try {
        confetti({ particleCount: 50, spread: 60, origin: { y: 0.6 } });
      } catch (err) {}

      if (onPurchaseComplete) onPurchaseComplete(createdEntry);
      onClose();
    } catch (err: any) {
      console.error('Failed to record stock purchase:', err);
      alert('माल खरीद दर्ज करने में त्रुटि: ' + (err?.message || 'अज्ञात समस्या'));
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/75 backdrop-blur-sm animate-in fade-in">
      <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 max-w-2xl w-full overflow-hidden flex flex-col max-h-[94dvh]">
        {/* Header */}
        <div className={`bg-gradient-to-r ${entryToEdit ? 'from-indigo-900 via-indigo-800 to-purple-950' : 'from-emerald-800 to-green-900'} text-white p-4 sm:p-5 flex items-center justify-between shrink-0`}>
          <div className="flex items-center gap-2.5">
            <div className={`p-2 ${entryToEdit ? 'bg-indigo-700/80' : 'bg-emerald-700/80'} rounded-xl`}>
              <PackagePlus className={`w-5 h-5 ${entryToEdit ? 'text-indigo-300' : 'text-emerald-300'}`} />
            </div>
            <div>
              <h3 className="font-black text-base sm:text-lg">
                {entryToEdit ? '✏️ सप्लायर खरीद बिल सुधारें (Edit Bill)' : '📦 सप्लायर माल खरीद बिल (Stock Inward)'}
              </h3>
              <p className={`${entryToEdit ? 'text-indigo-200' : 'text-emerald-200'} text-xs`}>
                {entryToEdit
                  ? 'सामान जोड़ें या हटाएं, दर/मात्रा बदलें - स्टॉक और बकाया स्वतः ठीक होगा'
                  : 'एक ही बिल में कई सामान जोड़ें, स्टॉक बढ़ाएं और खाता अपडेट करें'}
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
            {/* 1. Vendor Selector & Bill Details Row */}
            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <label className="block text-xs font-bold text-slate-800 flex items-center gap-1.5">
                  <Building2 className="w-4 h-4 text-emerald-600" />
                  <span>सप्लायर / महाजन का नाम (Vendor) *</span>
                </label>
                <button
                  type="button"
                  onClick={() => setShowQuickAddVendor(!showQuickAddVendor)}
                  className="text-xs text-emerald-700 font-bold hover:underline cursor-pointer flex items-center gap-0.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>+ नया सप्लायर</span>
                </button>
              </div>

              {!showQuickAddVendor ? (
                <div>
                  {currentVendor && !isVendorSearchOpen ? (
                    <div className="bg-white border-2 border-emerald-500/80 rounded-xl p-2.5 flex items-center justify-between shadow-xs">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white font-black text-sm flex items-center justify-center shrink-0 shadow-xs">
                          {currentVendor.name.charAt(0).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-extrabold text-slate-900 text-sm truncate">
                              {currentVendor.firmName || currentVendor.name}
                            </span>
                            {currentVendor.firmName && (
                              <span className="text-[11px] bg-emerald-100 text-emerald-800 font-semibold px-2 py-0.2 rounded-md truncate">
                                {currentVendor.name}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-600 flex items-center gap-2 mt-0.5 flex-wrap">
                            <span>📞 {currentVendor.mobile || '—'}</span>
                            <span>•</span>
                            <span>
                              वर्तमान बकाया: <strong className={currentVendor.currentBalance > 0 ? 'text-rose-600' : 'text-slate-800'}>{formatCurrency(currentVendor.currentBalance)}</strong>
                            </span>
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          setIsVendorSearchOpen(true);
                          setVendorSearchQuery('');
                        }}
                        className="ml-2 px-2.5 py-1 text-xs font-bold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 rounded-lg cursor-pointer transition-colors shrink-0"
                      >
                        🔍 बदलें
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-1.5 relative">
                      <div className="relative">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          placeholder="🔍 सप्लायर का नाम, फर्म या मोबाइल नंबर खोजें..."
                          value={vendorSearchQuery}
                          onChange={(e) => setVendorSearchQuery(e.target.value)}
                          className="w-full pl-9 pr-8 py-2 bg-white border-2 border-emerald-400 rounded-xl text-xs sm:text-sm font-semibold text-slate-900 focus:ring-2 focus:ring-emerald-500 shadow-xs"
                          autoFocus={isVendorSearchOpen}
                        />
                        {vendorSearchQuery ? (
                          <button
                            type="button"
                            onClick={() => setVendorSearchQuery('')}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        ) : currentVendor ? (
                          <button
                            type="button"
                            onClick={() => setIsVendorSearchOpen(false)}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs font-bold text-emerald-700 hover:text-emerald-900"
                          >
                            रद्द करें
                          </button>
                        ) : null}
                      </div>

                      {/* Dropdown list of matching suppliers */}
                      <div className="bg-white border border-slate-300 rounded-xl shadow-md max-h-48 overflow-y-auto divide-y divide-slate-100">
                        {filteredVendors.length > 0 ? (
                          filteredVendors.map((v) => (
                            <button
                              key={v.id}
                              type="button"
                              onClick={() => {
                                setSelectedVendorId(v.id!);
                                setIsVendorSearchOpen(false);
                                setVendorSearchQuery('');
                              }}
                              className={`w-full p-2.5 text-left hover:bg-emerald-50 transition-colors flex items-center justify-between cursor-pointer group ${
                                selectedVendorId === v.id ? 'bg-emerald-50/70 border-l-4 border-emerald-600' : ''
                              }`}
                            >
                              <div className="min-w-0 pr-2">
                                <div className="font-extrabold text-xs sm:text-sm text-slate-900 group-hover:text-emerald-900 truncate flex items-center gap-1.5">
                                  <span>{v.name}</span>
                                  {v.firmName && (
                                    <span className="text-[11px] font-semibold text-slate-500">
                                      ({v.firmName})
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-slate-500 mt-0.5">
                                  📞 {v.mobile || '—'} {v.address ? `• ${v.address}` : ''}
                                </div>
                              </div>
                              <div className="text-right shrink-0">
                                <span className="text-[10px] text-slate-400 block">बकाया</span>
                                <span className={`text-xs font-black ${v.currentBalance > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                                  {formatCurrency(v.currentBalance)}
                                </span>
                              </div>
                            </button>
                          ))
                        ) : (
                          <div className="p-3 text-center text-xs text-slate-500">
                            "{vendorSearchQuery}" नाम का कोई सप्लायर नहीं मिला
                          </div>
                        )}

                        {/* Inline Button to add a new supplier with the searched name */}
                        <div className="p-2 bg-slate-50 text-center border-t border-slate-200">
                          <button
                            type="button"
                            onClick={() => {
                              setIsVendorSearchOpen(false);
                              setNewVendorName(vendorSearchQuery.trim());
                              setShowQuickAddVendor(true);
                            }}
                            className="w-full py-1.5 px-3 bg-emerald-600 hover:bg-emerald-700 active:scale-98 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1 cursor-pointer transition-all shadow-xs"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>+ नया सप्लायर जोड़ें {vendorSearchQuery.trim() ? `"${vendorSearchQuery.trim()}"` : ''}</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="bg-white border border-emerald-300 rounded-xl p-2.5 space-y-2 animate-in fade-in">
                  <div className="text-xs font-bold text-emerald-900">
                    नया सप्लायर विवरण जोड़ें:
                  </div>
                  <input
                    type="text"
                    placeholder="सप्लायर का नाम * (उदा. श्री राम ट्रेडर्स)"
                    value={newVendorName}
                    onChange={(e) => setNewVendorName(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs"
                    autoFocus
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      placeholder="फर्म / दुकान का नाम"
                      value={newVendorFirm}
                      onChange={(e) => setNewVendorFirm(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs"
                    />
                    <input
                      type="tel"
                      placeholder="10 अंकों का फोन नंबर"
                      value={newVendorMobile}
                      onChange={(e) => setNewVendorMobile(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs"
                    />
                  </div>
                  <div className="flex gap-2 justify-end pt-1">
                    <button
                      type="button"
                      onClick={() => setShowQuickAddVendor(false)}
                      className="px-2.5 py-1 border border-slate-300 text-slate-600 rounded text-xs cursor-pointer"
                    >
                      रद्द करें
                    </button>
                    <button
                      type="button"
                      onClick={handleQuickAddVendorSubmit}
                      className="px-3 py-1 bg-emerald-700 text-white font-bold rounded text-xs shadow-xs cursor-pointer"
                    >
                      सुरक्षित करें
                    </button>
                  </div>
                </div>
              )}

              {/* Bill No & Date */}
              <div className="grid grid-cols-2 gap-3 pt-1 border-t border-slate-200">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-0.5">
                    सप्लायर चालान / बिल सं. (Bill No.)
                  </label>
                  <input
                    type="text"
                    placeholder="उदा. INV-904"
                    value={billNumber}
                    onChange={(e) => setBillNumber(e.target.value)}
                    className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-xl text-xs font-mono font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-0.5">
                    भुगतान माध्यम (Mode)
                  </label>
                  <div className="grid grid-cols-3 gap-1">
                    {(['CASH', 'UPI', 'BANK'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setPaymentMode(mode)}
                        className={`py-1 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                          paymentMode === mode
                            ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {mode === 'CASH' ? 'नकद' : mode}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* 2. Items in this Bill (Multi-Item List) */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black text-slate-900 uppercase tracking-wider flex items-center gap-1.5">
                  <span>🛍️ खरीदे गए सामान ({purchaseItems.length} आइटम्स):</span>
                </span>
                <button
                  type="button"
                  onClick={handleAddItemRow}
                  className="px-2.5 py-1 bg-emerald-100 hover:bg-emerald-200 text-emerald-900 border border-emerald-300 font-extrabold text-xs rounded-xl flex items-center gap-1 transition-all cursor-pointer shadow-2xs"
                >
                  <Plus className="w-3.5 h-3.5 text-emerald-700" />
                  <span>+ और सामान जोड़ें</span>
                </button>
              </div>

              {purchaseItems.map((itemRow, index) => (
                <PurchaseItemRowEditor
                  key={itemRow.rowId}
                  row={itemRow}
                  index={index}
                  totalRows={purchaseItems.length}
                  items={items}
                  categories={categories}
                  onSelect={handleItemSelect}
                  onRemove={handleRemoveItemRow}
                  onQuantityChange={handleRowQuantityChange}
                  onRateChange={handleRowRateChange}
                  onTotalChange={handleRowTotalChange}
                  onUpdateRow={handleUpdateRow}
                />
              ))}

              <button
                type="button"
                onClick={handleAddItemRow}
                className="w-full py-2.5 px-3 border-2 border-dashed border-emerald-400 bg-emerald-50/70 hover:bg-emerald-100 text-emerald-800 font-black rounded-xl text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>+ और सामान जोड़ें (+ Add Another Item to this Bill)</span>
              </button>
            </div>

            {/* 3. Overall Bill Summary & Payment Box */}
            <div className="p-4 bg-indigo-50/80 border border-indigo-200 rounded-2xl space-y-3.5">
              <div className="flex items-center justify-between border-b border-indigo-200/80 pb-2.5">
                <div>
                  <span className="text-xs font-bold text-indigo-900 block">
                    कुल बिल राशि (Total Bill Amount):
                  </span>
                  <span className="text-[10px] text-indigo-700 font-semibold">
                    {purchaseItems.length} सामानों का कुल जोड़
                  </span>
                </div>
                <div className="text-right">
                  <span className="text-xl sm:text-2xl font-black text-indigo-950">
                    {formatCurrency(totalBillCost)}
                  </span>
                </div>
              </div>

              {/* Paid Amount Input */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-black text-slate-800 mb-1">
                    आज चुकाया गया नकद / भुगतान (₹)
                  </label>
                  <div className="relative">
                    <span className="absolute left-3 top-2 text-sm font-bold text-slate-400">₹</span>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={paidAmount}
                      onChange={(e) => {
                        setHasManuallyEditedPaid(true);
                        setPaidAmount(e.target.value ? parseFloat(e.target.value) : '');
                      }}
                      placeholder="उदा. 500"
                      className="w-full pl-7 pr-3 py-2 bg-white border border-slate-300 rounded-xl text-base font-black text-emerald-800 focus:ring-2 focus:ring-emerald-500 shadow-2xs"
                    />
                  </div>
                  <div className="flex gap-1.5 mt-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setHasManuallyEditedPaid(true);
                        setPaidAmount(totalBillCost);
                      }}
                      className="text-[10px] text-emerald-800 bg-emerald-100 hover:bg-emerald-200 px-2 py-0.5 rounded font-bold cursor-pointer"
                    >
                      पूरा नकद (₹{totalBillCost})
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setHasManuallyEditedPaid(true);
                        setPaidAmount(0);
                      }}
                      className="text-[10px] text-rose-800 bg-rose-100 hover:bg-rose-200 px-2 py-0.5 rounded font-bold cursor-pointer"
                    >
                      पूरा उधार (₹0)
                    </button>
                  </div>
                </div>

                {/* Due Amount Banner */}
                <div className={`p-3 rounded-2xl border flex flex-col justify-center ${
                  calculatedDue > 0
                    ? 'bg-amber-100/70 border-amber-300 text-amber-950'
                    : 'bg-emerald-100/70 border-emerald-300 text-emerald-950'
                }`}>
                  <div className="flex items-center gap-1.5 text-xs font-bold">
                    <Calculator className="w-4 h-4" />
                    <span>
                      {calculatedDue > 0 
                        ? 'सप्लायर को बकाया देना बाकी:' 
                        : 'पूरा हिसाब चुकता (Full Paid):'}
                    </span>
                  </div>
                  <div className={`text-xl font-black mt-1 ${calculatedDue > 0 ? 'text-amber-800' : 'text-emerald-700'}`}>
                    {formatCurrency(calculatedDue)}
                  </div>
                </div>
              </div>
            </div>

            {/* 4. 📸 Vendor Bill Image / Receipt Upload */}
            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <Camera className="w-4 h-4 text-indigo-600" />
                  <span className="text-xs font-black text-slate-800 uppercase tracking-wider">
                    सप्लायर बिल / पर्चा फोटो (Bill Photo)
                  </span>
                </div>
                {billImage && (
                  <button
                    type="button"
                    onClick={() => setBillImage(null)}
                    className="text-[11px] font-bold text-rose-600 hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>हटाएं</span>
                  </button>
                )}
              </div>

              {billImage ? (
                <div className="relative rounded-xl overflow-hidden border border-slate-200 bg-black/5 p-2 flex items-center justify-center">
                  <img
                    src={billImage}
                    alt="Vendor Bill"
                    className="max-h-44 w-auto object-contain rounded-lg shadow-sm"
                  />
                </div>
              ) : (
                <div
                  onClick={() => fileInputRef.current?.click()}
                  className="border-2 border-dashed border-slate-300 hover:border-indigo-500 rounded-2xl p-3.5 text-center cursor-pointer transition-colors bg-white group"
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={handleImageUpload}
                    className="hidden"
                  />
                  <div className="w-8 h-8 rounded-full bg-indigo-50 text-indigo-600 flex items-center justify-center mx-auto group-hover:scale-110 transition-transform">
                    <Upload className="w-4 h-4" />
                  </div>
                  <p className="text-xs font-extrabold text-slate-800 mt-1.5">
                    बिल की फोटो खींचें या गैलरी से चुनें
                  </p>
                  <p className="text-[10px] text-slate-400 mt-0.5">
                    सप्लायर का पक्का / कच्चा बिल रिकॉर्ड में सुरक्षित रखें
                  </p>
                </div>
              )}
            </div>

            {/* Notes */}
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                टिप्पणी (Optional Note)
              </label>
              <input
                type="text"
                placeholder="उदा. सामान आया, बाकी 2 दिन बाद देंगे"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-xl text-xs font-medium"
              />
            </div>
          </div>

          {/* Action Buttons (Sticky Footer) */}
          <div className="p-3 sm:p-4 bg-slate-50 border-t border-slate-200 flex gap-3 shrink-0 sticky bottom-0 z-10">
            <button
              type="button"
              onClick={onClose}
              className="py-2.5 px-4 border border-slate-300 text-slate-700 text-xs font-bold rounded-xl hover:bg-slate-100 cursor-pointer"
            >
              रद्द करें
            </button>

            <button
              type="submit"
              disabled={isSubmitting}
              className={`flex-1 py-3 px-4 bg-gradient-to-r ${entryToEdit ? 'from-indigo-600 to-purple-600 hover:from-indigo-700 shadow-indigo-700/30' : 'from-emerald-600 to-green-600 hover:from-emerald-700 shadow-emerald-700/30'} active:scale-98 text-white font-extrabold text-sm rounded-xl shadow-lg flex items-center justify-center gap-2 cursor-pointer transition-all`}
            >
              <CheckCircle className="w-4 h-4" />
              <span>
                {isSubmitting
                  ? (entryToEdit ? 'बिल अपडेट हो रहा है...' : 'स्टॉक अपडेट हो रहा है...')
                  : (entryToEdit ? `✓ सप्लायर बिल अपडेट करें (${purchaseItems.length} सामान)` : `स्टॉक में जोड़ें (${purchaseItems.length} सामान)`)}
              </span>
              <ArrowRight className="w-4 h-4 ml-0.5" />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
