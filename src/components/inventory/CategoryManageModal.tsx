import React, { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { X, Plus, Layers, Trash2, Tag, Check, Edit } from 'lucide-react';
import { db } from '../../db';
import { useLanguage } from '../../context/LanguageContext';
import { useSettings } from '../../context/SettingsContext';
import { useCategories } from '../../utils/categories';
import {
  syncCategoriesToGoogleSheets,
  deleteCategoryFromGoogleSheets,
  syncItemsToGoogleSheets
} from '../../utils/googleSheetsSync';

interface CategoryManageModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCategorySelected?: (categoryId: string) => void;
}

export const CategoryManageModal: React.FC<CategoryManageModalProps> = ({
  isOpen,
  onClose,
  onCategorySelected
}) => {
  const { language } = useLanguage();
  const { settings } = useSettings();
  const { categories, addCategory, updateCategory, deleteCategory } = useCategories();
  const items = useLiveQuery(() => db.items.toArray()) || [];

  const [nameHi, setNameHi] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [editNameHi, setEditNameHi] = useState('');
  const [editNameEn, setEditNameEn] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  if (!isOpen) return null;

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');

    if (!nameHi.trim() && !nameEn.trim()) {
      setErrorMsg('कृपया श्रेणी का नाम दर्ज करें');
      return;
    }

    setIsSubmitting(true);
    try {
      const newCat = await addCategory(
        nameHi.trim() || nameEn.trim(),
        nameEn.trim() || nameHi.trim()
      );
      setNameHi('');
      setNameEn('');
      setSuccessMsg(`श्रेणी "${newCat.nameHi}" सफलतापूर्वक जोड़ दी गई!`);

      if (settings.googleSheetsUrl) {
        syncCategoriesToGoogleSheets(settings.googleSheetsUrl, settings.googleSheetDocumentUrl).catch(() => {});
      }

      if (onCategorySelected) {
        onCategorySelected(newCat.id);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'श्रेणी जोड़ने में विफल');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleStartEdit = (cat: { id: string; nameHi: string; nameEn: string }) => {
    setErrorMsg('');
    setSuccessMsg('');
    setEditingCatId(cat.id);
    setEditNameHi(cat.nameHi);
    setEditNameEn(cat.nameEn);
  };

  const handleSaveEdit = async (categoryId: string) => {
    setErrorMsg('');
    setSuccessMsg('');
    if (!editNameHi.trim() && !editNameEn.trim()) {
      setErrorMsg('कृपया श्रेणी का नाम दर्ज करें');
      return;
    }
    setIsSubmitting(true);
    try {
      const updated = await updateCategory(
        categoryId,
        editNameHi.trim() || editNameEn.trim(),
        editNameEn.trim() || editNameHi.trim()
      );
      setEditingCatId(null);
      setSuccessMsg(`श्रेणी "${updated.nameHi}" सफलतापूर्वक अपडेट हो गई!`);
      if (settings.googleSheetsUrl) {
        syncCategoriesToGoogleSheets(settings.googleSheetsUrl, settings.googleSheetDocumentUrl).catch(() => {});
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'श्रेणी अपडेट करने में विफल');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (categoryId: string, categoryName: string) => {
    const matchingItems = items.filter((i) => i.category === categoryId);
    let message = `क्या आप सचमुच श्रेणी "${categoryName}" को हटाना चाहते हैं?`;
    if (matchingItems.length > 0) {
      message += `\n⚠️ इस श्रेणी के ${matchingItems.length} सामान "अन्य सामान" श्रेणी में स्थानांतरित हो जाएंगे।`;
    }

    if (confirm(message)) {
      if (matchingItems.length > 0) {
        await db.items
          .where('category')
          .equals(categoryId)
          .modify({ category: 'other', updatedAt: Date.now() });
      }
      await deleteCategory(categoryId);
      setSuccessMsg(`श्रेणी "${categoryName}" हटाई गई!`);
      if (settings.googleSheetsUrl) {
        deleteCategoryFromGoogleSheets(settings.googleSheetsUrl, categoryId, settings.googleSheetDocumentUrl).catch(() => {});
        if (matchingItems.length > 0) {
          syncItemsToGoogleSheets(settings.googleSheetsUrl, settings.googleSheetDocumentUrl).catch(() => {});
        }
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/75 backdrop-blur-sm animate-in fade-in">
      <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 max-w-xl w-full overflow-hidden flex flex-col max-h-[94dvh]">
        {/* Header */}
        <div className="bg-gradient-to-r from-emerald-800 to-green-900 text-white p-4 sm:p-5 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-emerald-700/80 rounded-xl">
              <Layers className="w-5 h-5 text-emerald-300" />
            </div>
            <div>
              <h3 className="font-black text-lg">
                {language === 'hi' ? 'सामान श्रेणियां प्रबंधित करें' : 'Manage Product Categories'}
              </h3>
              <p className="text-emerald-200 text-xs">
                {language === 'hi'
                  ? 'दुकान के सामान को व्यवस्थित करने हेतु नई श्रेणियां बनाएं'
                  : 'Add or manage custom inventory categories'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-white/80 hover:text-white p-1.5 rounded-xl hover:bg-white/10"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1 min-h-0">
          {/* Quick Add Form */}
          <form
            onSubmit={handleAdd}
            className="bg-emerald-50/60 border border-emerald-200/80 rounded-2xl p-3.5 sm:p-4 space-y-3"
          >
            <div className="flex items-center gap-1.5 text-xs font-black text-emerald-900 uppercase">
              <Plus className="w-4 h-4 text-emerald-700" />
              <span>+ नई श्रेणी जोड़ें (Add New Category)</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  श्रेणी का नाम (हिंदी) *
                </label>
                <input
                  type="text"
                  placeholder="उदा. पूजा सामग्री, बेकरी, सब्जियां"
                  value={nameHi}
                  onChange={(e) => setNameHi(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs sm:text-sm focus:ring-2 focus:ring-emerald-500 font-medium"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Category Name (English)
                </label>
                <input
                  type="text"
                  placeholder="e.g. Pooja Samagri, Bakery"
                  value={nameEn}
                  onChange={(e) => setNameEn(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs sm:text-sm focus:ring-2 focus:ring-emerald-500 font-medium"
                />
              </div>
            </div>

            {errorMsg && (
              <p className="text-xs text-rose-600 font-semibold">{errorMsg}</p>
            )}
            {successMsg && (
              <p className="text-xs text-emerald-700 font-semibold flex items-center gap-1">
                <Check className="w-3.5 h-3.5" />
                <span>{successMsg}</span>
              </p>
            )}

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 active:scale-98 text-white font-extrabold text-xs sm:text-sm rounded-xl shadow-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>+ श्रेणी सुरक्षित करें (Save Category)</span>
            </button>
          </form>

          {/* Existing Categories List */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-bold text-slate-700">
              <span className="flex items-center gap-1.5">
                <Tag className="w-3.5 h-3.5 text-slate-500" />
                <span>मौजूदा श्रेणियां ({categories.length})</span>
              </span>
              <span className="text-slate-400 font-normal">
                डिफ़ॉल्ट व आपके द्वारा जोड़ी गई
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {categories.map((cat) => {
                const count = items.filter((i) => i.category === cat.id).length;
                const isEditing = editingCatId === cat.id;

                if (isEditing) {
                  return (
                    <div
                      key={cat.id}
                      className="sm:col-span-2 p-3 bg-amber-50 border-2 border-amber-400 rounded-xl space-y-2"
                    >
                      <div className="text-[11px] font-black text-amber-900 uppercase">
                        ✏️ श्रेणी संपादित करें (Edit Category)
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={editNameHi}
                          onChange={(e) => setEditNameHi(e.target.value)}
                          placeholder="हिंदी नाम *"
                          className="w-full px-2.5 py-1.5 bg-white border border-amber-300 rounded-lg text-xs font-bold"
                          autoFocus
                        />
                        <input
                          type="text"
                          value={editNameEn}
                          onChange={(e) => setEditNameEn(e.target.value)}
                          placeholder="English Name"
                          className="w-full px-2.5 py-1.5 bg-white border border-amber-300 rounded-lg text-xs font-medium"
                        />
                      </div>
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingCatId(null)}
                          className="px-3 py-1 bg-white border border-slate-300 text-slate-700 text-xs font-bold rounded-lg cursor-pointer"
                        >
                          रद्द करें
                        </button>
                        <button
                          type="button"
                          disabled={isSubmitting}
                          onClick={() => handleSaveEdit(cat.id)}
                          className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg flex items-center gap-1 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>सहेजें (Save)</span>
                        </button>
                      </div>
                    </div>
                  );
                }

                return (
                  <div
                    key={cat.id}
                    className="p-2.5 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between hover:bg-slate-100/80 transition-colors"
                  >
                    <div className="min-w-0 pr-2">
                      <div className="font-bold text-xs sm:text-sm text-slate-900 truncate flex items-center gap-1.5">
                        <span className="truncate">{cat.nameHi}</span>
                        {cat.isDefault && (
                          <span className="text-[9px] bg-slate-200 text-slate-600 px-1.5 py-0.2 rounded-full font-medium shrink-0">
                            डिफ़ॉल्ट
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {cat.nameEn} • {count} सामान
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleStartEdit(cat)}
                        title="श्रेणी बदलें (Edit)"
                        className="p-1.5 text-amber-600 hover:text-amber-800 hover:bg-amber-50 rounded-lg transition-colors cursor-pointer"
                      >
                        <Edit className="w-3.5 h-3.5" />
                      </button>
                      {!cat.isDefault && (
                        <button
                          type="button"
                          onClick={() => handleDelete(cat.id, cat.nameHi)}
                          title="श्रेणी हटाएं (Delete)"
                          className="p-1.5 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="p-3 bg-slate-50 border-t border-slate-200 flex justify-end shrink-0 sticky bottom-0 z-10">
          <button
            onClick={onClose}
            className="py-2 px-4 bg-white border border-slate-300 text-slate-700 text-xs font-bold rounded-xl hover:bg-slate-100 cursor-pointer"
          >
            पूर्ण (Done)
          </button>
        </div>
      </div>
    </div>
  );
};
