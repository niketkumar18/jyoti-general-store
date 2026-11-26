import React, { useState } from 'react';
import { 
  Printer, 
  Share2, 
  Download, 
  X, 
  CheckCircle, 
  PackageCheck,
  Store,
  Phone,
  Mail,
  MapPin,
  Camera,
  ExternalLink,
  Building2,
  FileText,
  Edit,
  Trash2
} from 'lucide-react';
import type { Invoice, UniversalBill, Vendor, VendorLedgerEntry } from '../../types';
import { useLanguage } from '../../context/LanguageContext';
import { useSettings } from '../../context/SettingsContext';
import { 
  formatCurrency, 
  formatCurrencyPrecise, 
  formatDateDMY, 
  formatDateTime, 
  numberToWordsINR 
} from '../../utils/formatters';
import { 
  invoiceToUniversalBill, 
  vendorLedgerToUniversalBill, 
  generateUniversalBillPdf, 
  printUniversalBill,
  openWhatsAppUniversalBill 
} from '../../utils/universalBill';

export interface InvoiceViewModalProps {
  isOpen: boolean;
  invoice?: Invoice | null;
  bill?: UniversalBill | null;
  vendorBill?: {
    entry: VendorLedgerEntry;
    vendor: Vendor;
  } | null;
  customerTotalBalance?: number;
  onClose: () => void;
  onStartNewBill?: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
}

export const InvoiceViewModal: React.FC<InvoiceViewModalProps> = ({
  isOpen,
  invoice,
  bill,
  vendorBill,
  customerTotalBalance,
  onClose,
  onStartNewBill,
  onEdit,
  onDelete
}) => {
  const { language, t } = useLanguage();
  const { settings } = useSettings();
  const [showAttachedPhoto, setShowAttachedPhoto] = useState(false);

  // Compute active UniversalBill from whichever input was provided
  const activeBill: UniversalBill | null = React.useMemo(() => {
    if (bill) return bill;
    if (vendorBill && vendorBill.entry && vendorBill.vendor) {
      return vendorLedgerToUniversalBill(vendorBill.entry, vendorBill.vendor, settings);
    }
    if (invoice) {
      return invoiceToUniversalBill(invoice, customerTotalBalance);
    }
    return null;
  }, [bill, vendorBill, invoice, customerTotalBalance, settings]);

  if (!isOpen || !activeBill) return null;

  const isPurchase = activeBill.billType === 'PURCHASE';

  const handlePrint = () => {
    printUniversalBill(activeBill, settings);
  };

  const handleDownloadPdf = () => {
    generateUniversalBillPdf(activeBill, settings);
  };

  const handleWhatsApp = () => {
    openWhatsAppUniversalBill(activeBill, settings);
  };

  const totalQty = activeBill.items.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0);
  const formattedQty = Number(totalQty).toFixed(totalQty % 1 === 0 ? 0 : 2);
  const dueDateTimestamp = activeBill.dueDate || (activeBill.createdAt + 7 * 24 * 60 * 60 * 1000);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in print-invoice-modal-overlay print:p-0 print:bg-white print:static print:overflow-visible">
      <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 max-w-3xl w-full overflow-hidden flex flex-col max-h-[95dvh] print-invoice-modal-content print:max-h-none print:shadow-none print:border-none print:w-full print:rounded-none">
        
        {/* Modal Top Header */}
        <div className="bg-slate-900 text-white p-3.5 sm:p-4 flex items-center justify-between shrink-0 print:hidden">
          <div className="flex items-center gap-2.5">
            <div className={`w-8 h-8 rounded-xl flex items-center justify-center border ${
              isPurchase 
                ? 'bg-indigo-500/20 text-indigo-400 border-indigo-500/30' 
                : 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30'
            }`}>
              {isPurchase ? <PackageCheck className="w-5 h-5" /> : <CheckCircle className="w-5 h-5" />}
            </div>
            <div>
              <h3 className="font-black text-sm sm:text-base tracking-tight flex items-center gap-2">
                <span>
                  {isPurchase
                    ? 'सप्लायर खरीद बिल (Purchase Bill)'
                    : language === 'hi' ? 'बिल तैयार है! (Bill of Supply)' : 'Invoice Generated!'}
                </span>
                <span className="text-[10px] bg-slate-800 text-amber-300 px-2 py-0.5 rounded-full border border-slate-700">
                  myBillBook Format
                </span>
              </h3>
              <p className="text-slate-400 text-xs">
                #{activeBill.billNumber} • {formatDateTime(activeBill.createdAt, language)}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {onEdit && (
              <button
                onClick={onEdit}
                className="py-1.5 px-3 bg-amber-500 hover:bg-amber-600 active:scale-95 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow-sm"
                title="बिल में छूटे हुए सामान जोड़ें या बदलें"
              >
                <Edit className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">सुधारें (Edit)</span>
                <span className="sm:hidden">Edit</span>
              </button>
            )}

            {onDelete && (
              <button
                onClick={onDelete}
                className="py-1.5 px-3 bg-rose-600 hover:bg-rose-700 active:scale-95 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow-sm"
                title="बिल हटाएं"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">हटाएं (Delete)</span>
                <span className="sm:hidden">Delete</span>
              </button>
            )}

            <button
              onClick={onClose}
              className="text-slate-400 hover:text-white p-1.5 rounded-xl hover:bg-slate-800 transition-all cursor-pointer"
              title="बंद करें"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Printable Bill Area - EXACT myBillBook Template Matching User's PDF */}
        <div className="p-3 sm:p-6 bg-slate-200/70 overflow-y-auto flex-1 min-h-0 flex justify-center print-invoice-scroll-area print:p-0 print:bg-white print:overflow-visible print:block print:h-auto print:max-h-none">
          <div 
            id="den-printable-receipt" 
            className="bg-white shadow-xl border-2 border-[#b48a44] p-4 sm:p-6 w-full max-w-2xl text-xs text-slate-800 relative rounded-sm print:shadow-none print:border print:w-full print:p-2"
            style={{ fontFamily: "'Noto Sans Devanagari', 'Inter', system-ui, sans-serif" }}
          >
            {/* Inner Double Gold Frame Border Accent */}
            <div className="border border-[#b48a44]/50 p-3 sm:p-5 space-y-4">
              
              {/* Top Header: Shop Avatar + Shop Meta + Badge */}
              <div className="flex flex-col sm:flex-row items-center sm:items-start justify-between gap-3 pb-3 border-b border-[#b48a44]/40">
                {/* Store Avatar / Monogram */}
                <div className="w-16 h-16 sm:w-20 sm:h-20 shrink-0 border border-[#b48a44] p-1 rounded bg-amber-50/30 flex items-center justify-center overflow-hidden">
                  {settings.qrCodeImageUrl ? (
                    <img 
                      src={settings.qrCodeImageUrl} 
                      alt="Shop Logo" 
                      className="w-full h-full object-cover rounded"
                    />
                  ) : (
                    <div className="w-full h-full bg-amber-100/60 rounded flex flex-col items-center justify-center text-[#996d2e]">
                      <span className="text-[10px] font-black uppercase tracking-tight">DEN POS</span>
                      <span className="text-[8px] font-bold uppercase mt-0.5 text-[#b48a44]">KIRANA STORE</span>
                    </div>
                  )}
                </div>

                {/* Shop Center Info */}
                <div className="flex-1 text-center sm:text-left sm:px-3 space-y-0.5">
                  <h1 className="text-base sm:text-xl font-black text-slate-900 tracking-tight uppercase">
                    {settings.shopName || 'DEN KIRANA STORE'}
                  </h1>
                  {settings.gstin && (
                    <div className="text-[11px] font-extrabold text-slate-700 tracking-wide">
                      GSTIN {settings.gstin}
                    </div>
                  )}
                  {(settings.mobile || settings.email) && (
                    <div className="text-[10px] text-slate-600 flex flex-wrap items-center justify-center sm:justify-start gap-x-2">
                      {settings.mobile && <span>📞 {settings.mobile}</span>}
                      {settings.mobile && settings.email && <span>•</span>}
                      {settings.email && <span>✉️ {settings.email}</span>}
                    </div>
                  )}
                  {settings.address && (
                    <div className="text-[10px] text-slate-600 leading-snug">
                      📍 {settings.address}
                    </div>
                  )}
                </div>

                {/* Right Badge: BILL OF SUPPLY vs PURCHASE BILL */}
                <div className="text-center sm:text-right shrink-0">
                  <div className="text-sm sm:text-lg font-black text-slate-950 uppercase tracking-wider">
                    {isPurchase ? 'PURCHASE BILL' : 'BILL OF SUPPLY'}
                  </div>
                  <div className="text-[10px] font-extrabold text-[#996d2e] uppercase mt-0.5">
                    {isPurchase ? 'खरीद बीजक' : 'विक्रय बीजक'}
                  </div>
                  <div className="mt-1 inline-block border border-[#b48a44] bg-[#fdfbf6] px-2 py-0.5 text-[9px] font-black text-slate-700 uppercase rounded tracking-wider shadow-xs">
                    ORIGINAL FOR RECIPIENT
                  </div>
                </div>
              </div>

              {/* Meta 3-Column Strip: INVOICE NO., INVOICE DATE, DUE DATE */}
              <div className="grid grid-cols-3 divide-x divide-[#b48a44]/40 border-y border-[#b48a44]/40 py-2 bg-[#fdfbf7] text-center text-[11px]">
                <div className="px-1">
                  <span className="text-slate-500 block text-[9px] uppercase font-bold">
                    INVOICE NO.
                  </span>
                  <span className="font-black text-slate-900">#{activeBill.billNumber}</span>
                </div>
                <div className="px-1">
                  <span className="text-slate-500 block text-[9px] uppercase font-bold">
                    INVOICE DATE
                  </span>
                  <span className="font-extrabold text-slate-900">{formatDateDMY(activeBill.createdAt)}</span>
                </div>
                <div className="px-1">
                  <span className="text-slate-500 block text-[9px] uppercase font-bold">
                    DUE DATE
                  </span>
                  <span className="font-extrabold text-slate-900">
                    {formatDateDMY(dueDateTimestamp)}
                  </span>
                </div>
              </div>

              {/* 2-Column Party Details Box */}
              <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-[#b48a44]/40 border border-[#b48a44]/40 rounded-sm bg-[#fffdfa] text-xs">
                {isPurchase ? (
                  <>
                    {/* Left: Supplier / Bill From */}
                    <div className="p-2.5 space-y-1">
                      <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 block">
                        BILL FROM (SUPPLIER):
                      </span>
                      <div className="font-black text-sm text-slate-950">
                        {activeBill.partyFirm || activeBill.partyName}
                      </div>
                      {activeBill.partyFirm && activeBill.partyName && activeBill.partyFirm !== activeBill.partyName && (
                        <div className="text-slate-600 text-[11px]">
                          संपर्क: {activeBill.partyName}
                        </div>
                      )}
                      {activeBill.partyMobile && (
                        <div className="text-slate-600 text-[11px]">
                          📞 {activeBill.partyMobile}
                        </div>
                      )}
                      <div className="text-[11px] text-slate-600">
                        <span className="text-slate-500">Place of Supply: </span>
                        <span className="font-bold text-slate-900">{activeBill.placeOfSupply || settings.placeOfSupply || 'Bihar'}</span>
                      </div>
                    </div>

                    {/* Right: Buyer / Bill To */}
                    <div className="p-2.5 space-y-1">
                      <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 block">
                        BILL TO (BUYER):
                      </span>
                      <div className="font-black text-sm text-slate-950">
                        {settings.shopName || 'DEN KIRANA STORE'}
                      </div>
                      {settings.gstin && (
                        <div className="text-slate-600 text-[11px]">
                          GSTIN: <span className="font-bold text-slate-900">{settings.gstin}</span>
                        </div>
                      )}
                      {settings.mobile && (
                        <div className="text-slate-600 text-[11px]">
                          📞 {settings.mobile}
                        </div>
                      )}
                      {settings.address && (
                        <div className="text-slate-500 text-[11px]">
                          {settings.address}
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    {/* Bill To */}
                    <div className="p-2.5 space-y-1">
                      <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 block">
                        BILL TO:
                      </span>
                      <div className="font-black text-sm text-slate-950">
                        {activeBill.partyName || 'नकद ग्राहक (Walk-in)'}
                      </div>
                      {activeBill.partyMobile && (
                        <div className="text-slate-600 text-[11px]">
                          📞 {activeBill.partyMobile}
                        </div>
                      )}
                      <div className="text-[11px] text-slate-600">
                        <span className="text-slate-500">Place of Supply: </span>
                        <span className="font-bold text-slate-900">{activeBill.placeOfSupply || settings.placeOfSupply || 'Bihar'}</span>
                      </div>
                    </div>

                    {/* Ship To */}
                    <div className="p-2.5 space-y-1">
                      <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 block">
                        SHIP TO:
                      </span>
                      <div className="font-black text-sm text-slate-950">
                        {activeBill.partyName || 'नकद ग्राहक (Walk-in)'}
                      </div>
                      {activeBill.partyMobile && (
                        <div className="text-slate-600 text-[11px]">
                          📞 {activeBill.partyMobile}
                        </div>
                      )}
                      <div className="text-[11px] text-slate-500">
                        Bihar, India
                      </div>
                    </div>
                  </>
                )}
              </div>

              {/* Items Table: क्र. | ITEMS | मात्रा (QTY.) | RATE | TOTAL */}
              <div className="overflow-x-auto print:overflow-visible">
                <table className="w-full text-left border-collapse border border-[#b48a44]/60 text-xs">
                  <thead className="bg-[#f9f5ec] text-slate-800 font-black uppercase text-[10px] print:table-header-group">
                    <tr className="border-b border-[#b48a44]/60">
                      <th className="p-2 border-r border-[#b48a44]/40 w-10 text-center">क्र.</th>
                      <th className="p-2 border-r border-[#b48a44]/40">ITEMS</th>
                      <th className="p-2 border-r border-[#b48a44]/40 text-center w-28">मात्रा (QTY.)</th>
                      <th className="p-2 border-r border-[#b48a44]/40 text-right w-24">RATE</th>
                      <th className="p-2 text-right w-28">TOTAL</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {activeBill.items.map((item, idx) => (
                      <tr key={idx} className="hover:bg-slate-50/50 print:break-inside-avoid">
                        <td className="p-2 border-r border-slate-200 text-center text-slate-500 font-semibold">
                          {idx + 1}
                        </td>
                        <td className="p-2 border-r border-slate-200 font-bold text-slate-900">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span>{item.name}</span>
                            {item.isComplementary && (
                              <span className="text-[9px] font-black text-purple-800 bg-purple-100 px-1.5 py-0.2 rounded border border-purple-300">
                                🎁 मुफ्त (Free)
                              </span>
                            )}
                          </div>
                          {!item.isComplementary && item.discountPercentage ? (
                            <span className="text-[9px] text-amber-800 font-semibold block">
                              ({item.discountPercentage}% छूट @ ₹{item.rate})
                            </span>
                          ) : null}
                        </td>
                        <td className="p-2 border-r border-slate-200 text-center text-slate-700 font-semibold">
                          {item.quantity} {item.unit}
                        </td>
                        <td className="p-2 border-r border-slate-200 text-right text-slate-700 font-medium">
                          {item.isComplementary ? '₹0.00' : formatCurrencyPrecise(item.rate)}
                        </td>
                        <td className="p-2 text-right font-black text-slate-900">
                          {item.isComplementary ? '₹0.00' : formatCurrencyPrecise(item.total)}
                        </td>
                      </tr>
                    ))}

                    {/* Subtotal Row */}
                    <tr className="bg-[#faf6ee] font-black border-t-2 border-[#b48a44]/60 text-slate-900 print:break-inside-avoid">
                      <td colSpan={2} className="p-2 border-r border-slate-300 text-right uppercase text-[10px] tracking-wider">
                        SUBTOTAL
                      </td>
                      <td className="p-2 border-r border-slate-300 text-center">
                        {formattedQty}
                      </td>
                      <td className="p-2 border-r border-slate-300"></td>
                      <td className="p-2 text-right font-black">
                        {formatCurrencyPrecise(activeBill.subtotal)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Bottom Section: Terms/Balances (Left) + Totals, In Words, Signature (Right) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 print-avoid-break print:break-inside-avoid">
                {/* Left: Terms and Conditions */}
                <div className="space-y-3">
                  <div>
                    <span className="text-[10px] font-black uppercase tracking-wider text-slate-700 block mb-1">
                      TERMS AND CONDITIONS:
                    </span>
                    <ol className="list-decimal list-inside space-y-1 text-[10px] text-slate-600 font-medium leading-relaxed">
                      {isPurchase ? (
                        <>
                          <li>All purchased goods received in good condition and stock updated in inventory.</li>
                          {settings.placeOfSupply && (
                            <li>All disputes are subject to {settings.placeOfSupply} jurisdiction only.</li>
                          )}
                        </>
                      ) : (
                        <>
                          <li>Goods once sold will not be taken back or exchanged.</li>
                          {settings.placeOfSupply && (
                            <li>All disputes are subject to {settings.placeOfSupply} jurisdiction only.</li>
                          )}
                        </>
                      )}
                    </ol>
                  </div>

                  {typeof activeBill.partyRunningBalance === 'number' && activeBill.partyRunningBalance > 0 && (
                    <div className={`p-2 rounded text-[11px] font-bold border ${
                      isPurchase 
                        ? 'bg-slate-100 border-slate-300 text-slate-800' 
                        : 'bg-amber-50 border-amber-200 text-amber-900'
                    }`}>
                      📌 {isPurchase ? 'सप्लायर खाते में कुल बकाया देनदारी:' : 'ग्राहक खाते में कुल शेष बकाया:'}{' '}
                      {formatCurrencyPrecise(activeBill.partyRunningBalance)}
                    </div>
                  )}

                  {activeBill.dueAmount > 0 && (
                    <div className="p-2 bg-rose-50 border border-rose-200 rounded text-[11px] text-rose-800 font-black">
                      ⚠️ {isPurchase ? 'इस खरीद पर बाकी देनदारी:' : 'इस बिल पर बाज़ार उधारी बाकी:'}{' '}
                      {formatCurrencyPrecise(activeBill.dueAmount)}
                    </div>
                  )}

                  {/* Attached Bill Image Thumbnail if available */}
                  {activeBill.billImageUrl && (
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() => setShowAttachedPhoto(true)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-purple-50 hover:bg-purple-100 text-purple-900 border border-purple-200 rounded-lg text-xs font-bold transition-all cursor-pointer"
                      >
                        <Camera className="w-3.5 h-3.5 text-purple-700" />
                        <span>📸 संलग्न मूल सप्लायर पर्चा देखें</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Right: Amounts Summary + In Words + Signature */}
                <div className="space-y-3">
                  {/* Totals Table */}
                  <div className="border border-slate-300 rounded-sm divide-y divide-slate-200 bg-[#fefdfb] text-xs">
                    {activeBill.discount > 0 && (
                      <div className="flex justify-between p-1.5 text-emerald-700 font-bold">
                        <span>कुल छूट (Discount):</span>
                        <span>-{formatCurrencyPrecise(activeBill.discount)}</span>
                      </div>
                    )}
                    <div className="flex justify-between p-2 bg-[#f8f3e6] font-black text-sm text-slate-950 border-y-2 border-[#b48a44]">
                      <span>Total Amount:</span>
                      <span>{formatCurrencyPrecise(activeBill.grandTotal)}</span>
                    </div>
                    <div className="flex justify-between p-1.5 text-slate-700 font-semibold">
                      <span>{isPurchase ? 'Paid Amount:' : 'Received Amount:'}</span>
                      <span>{formatCurrencyPrecise(activeBill.paidAmount)}</span>
                    </div>
                    <div className="flex justify-between p-1.5 text-slate-700 font-semibold">
                      <span>Balance Due:</span>
                      <span className={activeBill.dueAmount > 0 ? 'text-rose-600 font-black' : 'text-slate-900'}>
                        {formatCurrencyPrecise(activeBill.dueAmount)}
                      </span>
                    </div>
                  </div>

                  {/* Total Amount in Words */}
                  <div className="text-[11px] leading-snug">
                    <span className="text-slate-500 font-medium">Total Amount (in words): </span>
                    <span className="font-extrabold text-slate-900">
                      {numberToWordsINR(activeBill.grandTotal)}
                    </span>
                  </div>

                  {/* Authorized Signature Block */}
                  <div className="pt-4 text-right">
                    <div className="inline-block text-center min-w-[150px]">
                      <div className="font-serif italic text-slate-600 text-sm tracking-wide select-none">
                        {settings.ownerName || settings.shopName || 'DEN POS'}
                      </div>
                      <div className="border-t border-slate-400 mt-1 pt-1 text-[10px] font-black uppercase text-slate-900 tracking-wider">
                        AUTHORIZED SIGNATURE
                      </div>
                      <div className="text-[9px] text-slate-500 font-semibold">
                        For {settings.shopName || 'DEN KIRANA STORE'}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Footer Note */}
              <div className="border-t border-[#b48a44]/30 pt-2 flex items-center justify-between text-[9px] text-slate-400">
                <span>Invoice created using DEN POS</span>
                <span>{settings.placeOfSupply || 'India'}</span>
              </div>
            </div>
          </div>
        </div>

        {/* 1-Click WhatsApp + PDF + Print Actions */}
        <div className="p-3 sm:p-4 bg-white border-t border-slate-200 space-y-2 shrink-0 sticky bottom-0 z-10 print:hidden">
          {/* Primary 1-Click WhatsApp Button */}
          <button
            onClick={handleWhatsApp}
            className="w-full py-3 bg-[#25D366] hover:bg-[#20bd5a] active:scale-98 text-white font-extrabold text-sm rounded-xl shadow-md flex items-center justify-center gap-2 transition-all cursor-pointer"
          >
            <Share2 className="w-4 h-4" />
            <span>
              {isPurchase 
                ? 'सप्लायर को WhatsApp पर रसीद भेजें (1-Click)' 
                : `${t('save_and_whatsapp')} (1-Click)`}
            </span>
          </button>

          {/* Download PDF & Print Grid */}
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={handleDownloadPdf}
              className="py-2.5 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 transition-all cursor-pointer"
            >
              <Download className="w-4 h-4 text-slate-600" />
              <span>डाउनलोड PDF (A4)</span>
            </button>

            <button
              onClick={handlePrint}
              className="py-2.5 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 transition-all cursor-pointer"
            >
              <Printer className="w-4 h-4 text-slate-600" />
              <span>प्रिंट (Print)</span>
            </button>
          </div>

          {/* Optional Edit & Delete Actions Toolbar */}
          {(onEdit || onDelete) && (
            <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-200">
              {onEdit && (
                <button
                  onClick={onEdit}
                  className="py-2.5 px-3 bg-amber-50 hover:bg-amber-100 active:scale-95 text-amber-900 border border-amber-300 text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                >
                  <Edit className="w-4 h-4 text-amber-600" />
                  <span>✏️ बिल सुधारें (Edit Bill)</span>
                </button>
              )}
              {onDelete && (
                <button
                  onClick={onDelete}
                  className="py-2.5 px-3 bg-rose-50 hover:bg-rose-100 active:scale-95 text-rose-900 border border-rose-300 text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                >
                  <Trash2 className="w-4 h-4 text-rose-600" />
                  <span>🗑️ बिल हटाएं (Delete)</span>
                </button>
              )}
            </div>
          )}

          {/* Action Button: Start New Bill or Done */}
          {isPurchase ? (
            <button
              onClick={onClose}
              className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs sm:text-sm rounded-xl shadow-sm transition-all cursor-pointer"
            >
              ✓ खरीद विवरण पूर्ण (Close)
            </button>
          ) : (
            <button
              onClick={onStartNewBill || onClose}
              className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs sm:text-sm rounded-xl shadow-sm transition-all cursor-pointer"
            >
              + नया बिल बनाएं (Next Customer)
            </button>
          )}
        </div>
      </div>

      {/* Attached Bill Photo Preview Modal */}
      {showAttachedPhoto && activeBill.billImageUrl && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-3 sm:p-5 bg-black/90 backdrop-blur-sm animate-in fade-in">
          <div className="relative max-w-3xl w-full max-h-[90vh] bg-slate-900 rounded-3xl overflow-hidden shadow-2xl flex flex-col">
            <div className="p-4 bg-slate-800 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Camera className="w-5 h-5 text-purple-400" />
                <h3 className="font-black text-sm sm:text-base">सप्लायर मूल बिल / पर्चा फोटो</h3>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href={activeBill.billImageUrl}
                  download={`Vendor_Bill_${activeBill.billNumber}.jpg`}
                  className="py-1 px-3 bg-slate-700 hover:bg-slate-600 text-white rounded-lg text-xs font-bold flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>डाउनलोड</span>
                </a>
                <button
                  onClick={() => setShowAttachedPhoto(false)}
                  className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-white/10 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto p-4 flex items-center justify-center bg-black/50">
              <img
                src={activeBill.billImageUrl}
                alt="Supplier Bill"
                className="max-w-full max-h-[75vh] object-contain rounded-xl shadow-lg"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const UniversalBillModal = InvoiceViewModal;
