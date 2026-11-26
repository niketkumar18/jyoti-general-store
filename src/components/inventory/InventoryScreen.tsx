import React, { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { 
  Package, 
  Plus, 
  Search, 
  AlertTriangle, 
  DollarSign, 
  Layers, 
  Edit3, 
  Trash2, 
  ArrowUpDown,
  Barcode,
  Tag,
  PackagePlus
} from 'lucide-react';
import { db } from '../../db';
import type { InventoryItem, Vendor, VendorLedgerEntry } from '../../types';
import { useLanguage } from '../../context/LanguageContext';
import { formatCurrency, formatUnit } from '../../utils/formatters';
import { useCategories } from '../../utils/categories';
import { useSettings } from '../../context/SettingsContext';
import { deleteItemFromGoogleSheets } from '../../utils/googleSheetsSync';
import { ItemFormModal } from './ItemFormModal';
import { QuickStockAdjustModal } from './QuickStockAdjustModal';
import { CategoryManageModal } from './CategoryManageModal';
import { VendorPurchaseModal } from '../khata/VendorPurchaseModal';
import { InvoiceViewModal } from '../bill/InvoiceViewModal';
import { deleteSupplierBill } from '../../utils/billManager';

export const InventoryScreen: React.FC = () => {
  const { language, t } = useLanguage();
  const { settings } = useSettings();
  const { categories, getLabel } = useCategories();
  const items = useLiveQuery(() => db.items.toArray()) || [];

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [onlyLowStock, setOnlyLowStock] = useState(false);

  const [isFormOpen, setIsFormOpen] = useState(false);
  const [itemToEdit, setItemToEdit] = useState<InventoryItem | null>(null);

  const [isAdjustOpen, setIsAdjustOpen] = useState(false);
  const [itemToAdjust, setItemToAdjust] = useState<InventoryItem | null>(null);

  const [isCategoryModalOpen, setIsCategoryModalOpen] = useState(false);
  const [isVendorPurchaseOpen, setIsVendorPurchaseOpen] = useState(false);
  const [selectedPurchaseItemId, setSelectedPurchaseItemId] = useState<number | null>(null);
  const [entryToEditForPurchase, setEntryToEditForPurchase] = useState<VendorLedgerEntry | null>(null);
  const [createdPurchaseBill, setCreatedPurchaseBill] = useState<{ entry: VendorLedgerEntry; vendor: Vendor } | null>(null);

  // Filter items
  const filteredItems = items.filter((item) => {
    const matchesSearch =
      item.nameHi.toLowerCase().includes(searchQuery.toLowerCase()) ||
      item.nameEn.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (item.barcode && item.barcode.includes(searchQuery));

    const matchesCategory =
      selectedCategory === 'all' || item.category === selectedCategory;

    const matchesLowStock = !onlyLowStock || item.stockQty <= item.lowStockThreshold;

    return matchesSearch && matchesCategory && matchesLowStock;
  });

  // Calculate metrics
  const totalStockValue = items.reduce(
    (sum, i) => sum + (i.stockQty * (i.costPrice || i.salePrice)),
    0
  );
  const lowStockCount = items.filter((i) => i.stockQty <= i.lowStockThreshold).length;

  const handleDeleteItem = async (item: InventoryItem) => {
    if (confirm(`क्या आप सचमुच "${item.nameHi || item.nameEn}" को हटाना चाहते हैं?`)) {
      if (item.id) {
        await db.items.delete(item.id);
        if (settings.googleSheetsUrl) {
          deleteItemFromGoogleSheets(settings.googleSheetsUrl, item, settings.googleSheetDocumentUrl);
        }
      }
    }
  };

  return (
    <div className="max-w-7xl mx-auto p-3 sm:p-6 space-y-4 pb-24 sm:pb-6">
      {/* Top Banner / Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {/* Total Items */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
              {language === 'hi' ? 'कुल दर्ज सामान' : 'Total Catalog Items'}
            </p>
            <p className="text-2xl font-black text-slate-900 mt-1">{items.length}</p>
          </div>
          <div className="w-11 h-11 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center">
            <Package className="w-6 h-6" />
          </div>
        </div>

        {/* Stock Valuation */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
              {t('total_stock_value')}
            </p>
            <p className="text-2xl font-black text-emerald-800 mt-1">
              {formatCurrency(totalStockValue)}
            </p>
          </div>
          <div className="w-11 h-11 rounded-xl bg-green-50 text-green-700 flex items-center justify-center">
            <DollarSign className="w-6 h-6" />
          </div>
        </div>

        {/* Low Stock Alerts */}
        <div 
          onClick={() => setOnlyLowStock(!onlyLowStock)}
          className={`cursor-pointer rounded-2xl border p-4 shadow-sm flex items-center justify-between transition-all ${
            onlyLowStock 
              ? 'bg-rose-100 border-rose-400 ring-2 ring-rose-500' 
              : 'bg-white border-slate-200 hover:border-rose-300'
          }`}
        >
          <div>
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
              {t('low_stock_alert')}
            </p>
            <p className="text-2xl font-black text-rose-600 mt-1">{lowStockCount}</p>
            {lowStockCount > 0 && (
              <p className="text-[11px] text-rose-700 underline font-medium">
                {onlyLowStock ? 'सभी सामान देखें' : 'कम स्टॉक वाले सामान फ़िल्टर करें'}
              </p>
            )}
          </div>
          <div className="w-11 h-11 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center">
            <AlertTriangle className="w-6 h-6" />
          </div>
        </div>
      </div>

      {/* Control Bar: Search + Category Selector + Manage Categories + Add Product */}
      <div className="bg-white rounded-2xl border border-slate-200 p-3 sm:p-4 shadow-sm space-y-3">
        <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
          {/* Search Bar */}
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={language === 'hi' ? 'सामान का नाम या बारकोड खोजें...' : 'Search item name or barcode...'}
              className="w-full pl-9 pr-4 py-2 border border-slate-300 rounded-xl text-sm focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          {/* Controls: Category Filter + Manage + Add Product */}
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 w-full md:w-auto">
            {/* Category Dropdown */}
            <select
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className="flex-1 sm:flex-initial py-2 px-3 bg-slate-50 border border-slate-300 rounded-xl text-xs sm:text-sm font-semibold text-slate-800 cursor-pointer focus:ring-2 focus:ring-emerald-500 min-w-[130px]"
            >
              <option value="all">
                {language === 'hi' ? '📂 सभी श्रेणियां' : '📂 All Categories'}
              </option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nameHi} ({c.nameEn})
                </option>
              ))}
            </select>

            {/* Manage Categories Button */}
            <button
              onClick={() => setIsCategoryModalOpen(true)}
              className="py-2 px-3 bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-800 text-xs sm:text-sm font-bold rounded-xl flex items-center justify-center gap-1.5 transition-all cursor-pointer whitespace-nowrap"
            >
              <Layers className="w-4 h-4 text-emerald-600" />
              <span>{language === 'hi' ? 'श्रेणियां (+ नई)' : 'Categories (+)'}</span>
            </button>

            {/* Vendor Stock Purchase Button */}
            <button
              onClick={() => {
                setSelectedPurchaseItemId(null);
                setIsVendorPurchaseOpen(true);
              }}
              className="py-2 px-3 bg-indigo-600 hover:bg-indigo-700 active:scale-95 text-white text-xs sm:text-sm font-extrabold rounded-xl shadow-sm flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-all"
              title="सप्लायर से नया माल खरीद कर स्टॉक व खाता अपडेट करें"
            >
              <PackagePlus className="w-4 h-4 shrink-0" />
              <span>+ सप्लायर से माल खरीद</span>
            </button>

            {/* Quick Add Product Button */}
            <button
              onClick={() => {
                setItemToEdit(null);
                setIsFormOpen(true);
              }}
              className="w-full sm:w-auto py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white text-xs sm:text-sm font-extrabold rounded-xl shadow-md flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-all"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span>{t('add_10sec_item')}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Inventory Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-600 uppercase">
              <tr>
                <th className="p-3 sm:p-4">सामान का नाम</th>
                <th className="p-3">श्रेणी (Category)</th>
                <th className="p-3">बिक्री दर (₹)</th>
                <th className="p-3">खरीद दर (₹)</th>
                <th className="p-3">स्टॉक स्थिति</th>
                <th className="p-3 text-right">कार्य (Actions)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredItems.length > 0 ? (
                filteredItems.map((item) => {
                  const isLow = item.stockQty <= item.lowStockThreshold;

                  return (
                    <tr key={item.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="p-3 sm:p-4">
                        <div className="font-bold text-slate-900">
                          {item.nameHi || item.nameEn}
                        </div>
                        {item.nameEn && item.nameHi && (
                          <div className="text-xs text-slate-500">{item.nameEn}</div>
                        )}
                        {item.barcode && (
                          <div className="text-[10px] text-slate-400 font-mono flex items-center gap-1 mt-0.5">
                            <Barcode className="w-3 h-3" />
                            <span>{item.barcode}</span>
                          </div>
                        )}
                      </td>

                      <td className="p-3 text-xs text-slate-600">
                        <span className="bg-emerald-50 border border-emerald-200 text-emerald-900 px-2.5 py-1 rounded-lg font-semibold inline-block">
                          {getLabel(item.category, language)}
                        </span>
                      </td>

                      <td className="p-3">
                        <div className="font-extrabold text-emerald-800">
                          {formatCurrency(item.salePrice)}
                          <span className="text-xs font-normal text-slate-500 ml-1">
                            / {formatUnit(item.unit, language)}
                          </span>
                        </div>
                        {item.bulkDiscountThreshold && item.bulkDiscountPercentage && (
                          <span className="inline-block mt-1 text-[10px] font-black text-amber-900 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                            🔥 {item.bulkDiscountThreshold}+ पर {item.bulkDiscountPercentage}% छूट
                          </span>
                        )}
                      </td>

                      <td className="p-3 text-slate-600 font-semibold text-xs">
                        {item.costPrice ? formatCurrency(item.costPrice) : '—'}
                      </td>

                      <td className="p-3">
                        <div className="flex items-center gap-2">
                          <span
                            className={`font-black text-sm ${
                              isLow ? 'text-rose-600' : 'text-slate-800'
                            }`}
                          >
                            {item.stockQty} {item.unit}
                          </span>
                          {isLow && (
                            <span className="text-[10px] font-bold bg-rose-100 text-rose-700 px-1.5 py-0.5 rounded flex items-center gap-0.5">
                              <AlertTriangle className="w-3 h-3" />
                              <span>कम स्टॉक</span>
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="p-3 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {/* Primary Action: Buy Stock via Supplier (Syncs Stock, Rate & Vendor Khata) */}
                          <button
                            onClick={() => {
                              setSelectedPurchaseItemId(item.id || null);
                              setIsVendorPurchaseOpen(true);
                            }}
                            className="py-1 px-2.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-bold rounded-lg border border-indigo-200 flex items-center gap-1 transition-all cursor-pointer shadow-2xs"
                            title="सप्लायर बिल से नया स्टॉक जोड़ें (दर व खाता सिंक रहेगा)"
                          >
                            <PackagePlus className="w-3.5 h-3.5 text-indigo-600" />
                            <span className="hidden sm:inline">+ स्टॉक खरीद</span>
                          </button>

                          {/* Secondary: Quick Stock Adjust */}
                          <button
                            onClick={() => {
                              setItemToAdjust(item);
                              setIsAdjustOpen(true);
                            }}
                            className="py-1 px-2 bg-slate-100 hover:bg-slate-200 text-slate-600 text-xs font-medium rounded-lg flex items-center gap-1 cursor-pointer"
                            title={t('quick_adjust_stock')}
                          >
                            <ArrowUpDown className="w-3.5 h-3.5 text-slate-500" />
                            <span className="hidden md:inline">सुधार</span>
                          </button>

                          <button
                            onClick={() => {
                              setItemToEdit(item);
                              setIsFormOpen(true);
                            }}
                            className="p-1.5 bg-slate-100 hover:bg-emerald-50 text-slate-700 hover:text-emerald-700 rounded-lg cursor-pointer"
                            title="संपादित करें"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>

                          <button
                            onClick={() => handleDeleteItem(item)}
                            className="p-1.5 bg-slate-100 hover:bg-rose-50 text-slate-700 hover:text-rose-700 rounded-lg cursor-pointer"
                            title="हटाएं"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={6} className="text-center py-12 text-slate-400 text-sm">
                    {searchQuery || selectedCategory !== 'all' || onlyLowStock
                      ? 'कोई सामान फ़िल्टर से मेल नहीं खाता।'
                      : 'कैटलॉग में कोई सामान नहीं मिला। ऊपर "नया सामान जोड़ें" पर क्लिक करें।'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Item Form Modal (Add / Edit) */}
      <ItemFormModal
        isOpen={isFormOpen}
        itemToEdit={itemToEdit}
        onClose={() => setIsFormOpen(false)}
      />

      {/* Quick Stock Adjust Modal */}
      <QuickStockAdjustModal
        isOpen={isAdjustOpen}
        item={itemToAdjust}
        onClose={() => setIsAdjustOpen(false)}
        onOpenVendorPurchase={(itemId) => {
          setSelectedPurchaseItemId(itemId);
          setIsVendorPurchaseOpen(true);
        }}
      />

      {/* Category Manager Modal */}
      <CategoryManageModal
        isOpen={isCategoryModalOpen}
        onClose={() => setIsCategoryModalOpen(false)}
      />

      {/* Vendor Stock Purchase Modal */}
      <VendorPurchaseModal
        isOpen={isVendorPurchaseOpen}
        initialItemId={selectedPurchaseItemId}
        entryToEdit={entryToEditForPurchase}
        onClose={() => {
          setIsVendorPurchaseOpen(false);
          setSelectedPurchaseItemId(null);
          setEntryToEditForPurchase(null);
        }}
        onPurchaseComplete={async (createdEntry) => {
          if (createdEntry) {
            const v = await db.vendors.get(createdEntry.vendorId);
            if (v) {
              setCreatedPurchaseBill({ entry: createdEntry, vendor: v });
            }
          }
          setEntryToEditForPurchase(null);
        }}
      />

      {/* Generated Purchase Bill Receipt Modal */}
      <InvoiceViewModal
        isOpen={Boolean(createdPurchaseBill)}
        vendorBill={createdPurchaseBill}
        onClose={() => setCreatedPurchaseBill(null)}
        onEdit={() => {
          if (createdPurchaseBill) {
            setEntryToEditForPurchase(createdPurchaseBill.entry);
            setCreatedPurchaseBill(null);
            setIsVendorPurchaseOpen(true);
          }
        }}
        onDelete={async () => {
          if (!createdPurchaseBill?.entry.id) return;
          const confirmMsg = `क्या आप वाकई खरीद बिल #${createdPurchaseBill.entry.billNumber || createdPurchaseBill.entry.id} (कुल: ₹${createdPurchaseBill.entry.amount}) को हटाना चाहते हैं?\n\n• इस बिल का खरीदा गया सामान इन्वेंटरी (Stock) से घट जाएगा।\n• सप्लायर का बकाया हिसाब (Debt) स्वतः कम हो जाएगा।`;
          if (!window.confirm(confirmMsg)) return;

          try {
            await deleteSupplierBill(createdPurchaseBill.entry.id, settings);
            setCreatedPurchaseBill(null);
          } catch (err: any) {
            console.error('Failed to delete supplier bill:', err);
            alert('सप्लायर बिल हटाने में त्रुटि: ' + (err?.message || 'अज्ञात समस्या'));
          }
        }}
      />

      {/* Mobile Floating Action Button (+ नया सामान) - Always visible when scrolling on mobile */}
      <div className="sm:hidden fixed bottom-6 right-4 z-30 animate-in slide-in-from-bottom-5 duration-200">
        <button
          onClick={() => {
            setItemToEdit(null);
            setIsFormOpen(true);
          }}
          className="py-3 px-4.5 bg-gradient-to-r from-emerald-600 to-green-600 hover:from-emerald-700 active:scale-95 text-white font-black text-sm rounded-full shadow-2xl shadow-emerald-950/50 flex items-center gap-2 border-2 border-emerald-300/40 cursor-pointer"
        >
          <Plus className="w-5 h-5 stroke-[3]" />
          <span>+ नया सामान</span>
        </button>
      </div>
    </div>
  );
};
