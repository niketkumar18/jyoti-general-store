import { jsPDF } from 'jspdf';
import html2canvas from 'html2canvas';
import type { 
  Invoice, 
  Vendor, 
  VendorLedgerEntry, 
  ShopSettings, 
  UniversalBill, 
  UniversalBillItem,
  UnitType
} from '../types';
import { 
  formatCurrency, 
  formatCurrencyPrecise, 
  formatDateDMY, 
  formatDateTime, 
  numberToWordsINR 
} from './formatters';

/**
 * Converts a customer sales invoice to UniversalBill format.
 */
export function invoiceToUniversalBill(
  invoice: Invoice,
  customerBalance?: number
): UniversalBill {
  const dueDate = invoice.createdAt + 7 * 24 * 60 * 60 * 1000;
  return {
    id: invoice.id,
    billType: 'SALE',
    billNumber: invoice.invoiceNumber,
    createdAt: invoice.createdAt,
    dueDate: dueDate,
    partyType: 'CUSTOMER',
    partyName: invoice.customerName || 'नकद ग्राहक (Walk-in)',
    partyMobile: invoice.customerMobile,
    items: (invoice.items || []).map((it, idx) => ({
      id: it.itemId || idx,
      itemId: it.itemId,
      name: it.nameHi || it.nameEn,
      quantity: Number(it.quantity) || 0,
      unit: it.unit,
      rate: Number(it.unitPrice) || 0,
      discountPercentage: it.discountPercentage,
      isComplementary: it.isComplementary,
      total: Number(it.total) || 0
    })),
    subtotal: Number(invoice.subtotal) || 0,
    discount: Number(invoice.discount) || 0,
    grandTotal: Number(invoice.grandTotal) || 0,
    paidAmount: Number(invoice.paidAmount) || 0,
    dueAmount: Number(invoice.dueAmount) || 0,
    paymentMethod: invoice.paymentMethod,
    partyRunningBalance: customerBalance,
    notes: invoice.notes
  };
}

/**
 * Converts a supplier purchase entry to UniversalBill format.
 */
export function vendorLedgerToUniversalBill(
  entry: VendorLedgerEntry,
  vendor: Vendor,
  shop?: ShopSettings
): UniversalBill {
  let billItems: UniversalBillItem[] = [];

  if (entry.items && entry.items.length > 0) {
    billItems = entry.items.map((it, idx) => ({
      id: it.itemId || idx,
      itemId: it.itemId,
      name: it.name,
      quantity: Number(it.quantity) || 0,
      unit: it.unit,
      rate: Number(it.costPrice) || 0,
      costPrice: Number(it.costPrice) || 0,
      total: Number(it.total) || 0
    }));
  } else if (entry.itemName) {
    const q = Number(entry.itemQuantity) || 1;
    const r = Number(entry.unitCostPrice) || (entry.amount / q);
    billItems = [
      {
        id: entry.itemId || 1,
        itemId: entry.itemId,
        name: entry.itemName,
        quantity: q,
        unit: entry.itemUnit || 'PCS',
        rate: r,
        costPrice: r,
        total: Number(entry.amount) || 0
      }
    ];
  } else {
    billItems = [
      {
        id: 1,
        name: entry.description || 'सप्लायर माल खरीद',
        quantity: 1,
        unit: 'नग',
        rate: Number(entry.amount) || 0,
        costPrice: Number(entry.amount) || 0,
        total: Number(entry.amount) || 0
      }
    ];
  }

  const billNo = entry.billNumber
    ? `${entry.billNumber}`
    : `MJ/PUR/${entry.id || Math.floor(entry.createdAt / 1000)}`;

  const numPaid = typeof entry.paidAmount === 'number' ? entry.paidAmount : 0;
  const numDue = typeof entry.dueAmount === 'number'
    ? entry.dueAmount
    : Math.max(0, Number((entry.amount - numPaid).toFixed(2)));

  const dueDate = entry.createdAt + 7 * 24 * 60 * 60 * 1000;

  return {
    id: entry.id,
    billType: 'PURCHASE',
    billNumber: billNo,
    createdAt: entry.createdAt,
    dueDate: dueDate,
    partyType: 'VENDOR',
    partyName: vendor.name,
    partyFirm: vendor.firmName,
    partyMobile: vendor.mobile,
    partyAddress: vendor.address,
    placeOfSupply: shop?.placeOfSupply || 'Bihar',
    items: billItems,
    subtotal: Number(entry.amount) || 0,
    discount: 0,
    grandTotal: Number(entry.amount) || 0,
    paidAmount: numPaid,
    dueAmount: numDue,
    paymentMethod: entry.paymentMode || 'CASH',
    partyRunningBalance: vendor.currentBalance,
    billImageUrl: entry.billImageUrl,
    notes: entry.description
  };
}

/**
 * Generates the clean A4 HTML body matching the official myBillBook template attached by the user.
 */
export function getUniversalBillBodyHtml(
  bill: UniversalBill,
  shop: ShopSettings
): string {
  const isPurchase = bill.billType === 'PURCHASE';
  const totalQty = bill.items.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0);
  const formattedQty = Number(totalQty).toFixed(totalQty % 1 === 0 ? 0 : 2);
  const dueDateTimestamp = bill.dueDate || (bill.createdAt + 7 * 24 * 60 * 60 * 1000);

  const itemsRows = bill.items
    .map(
      (it, idx) => `
      <tr style="border-bottom: 1px solid #e2e8f0; font-size: 11px; page-break-inside: avoid; break-inside: avoid;">
        <td style="padding: 6px 8px; border-right: 1px solid #e2e8f0; text-align: center; color: #64748b; width: 35px;">${idx + 1}</td>
        <td style="padding: 6px 8px; border-right: 1px solid #e2e8f0; font-weight: 700; color: #0f172a;">
          <span>${it.name}</span>
          ${it.isComplementary ? '<span style="font-size: 9px; font-weight: 800; color: #6b21a8; background: #f3e8ff; border: 1px solid #d8b4fe; padding: 1px 5px; border-radius: 3px; margin-left: 6px;">[🎁 मुफ्त / Free]</span>' : ''}
          ${!it.isComplementary && it.discountPercentage ? `<span style="font-size: 9px; color: #b45309; font-weight: 600; display: block; margin-top: 1px;">(${it.discountPercentage}% छूट @ ₹${Number(it.rate).toFixed(2)})</span>` : ''}
        </td>
        <td style="padding: 6px 8px; border-right: 1px solid #e2e8f0; text-align: center; color: #334155; width: 90px; font-weight: 600;">${it.quantity} ${it.unit}</td>
        <td style="padding: 6px 8px; border-right: 1px solid #e2e8f0; text-align: right; color: #334155; width: 85px; font-weight: 500;">${it.isComplementary ? '₹0.00' : '₹' + Number(it.rate).toFixed(2)}</td>
        <td style="padding: 6px 8px; text-align: right; font-weight: 800; color: #0f172a; width: 95px;">${it.isComplementary ? '₹0.00' : '₹' + Number(it.total).toFixed(2)}</td>
      </tr>
    `
    )
    .join('');

  return `
    <div style="border: 2px solid #b48a44; padding: 16px; background: #ffffff; box-sizing: border-box; width: 100%; max-width: 794px; margin: 0 auto; color: #0f172a; font-family: 'Noto Sans Devanagari', 'Inter', system-ui, sans-serif;">
      <!-- Inner Border Accent Frame -->
      <div style="border: 1px solid rgba(180, 138, 68, 0.45); padding: 14px;">
        
        <!-- Header: Avatar + Shop Info + BILL BADGE -->
        <div style="display: flex; justify-content: space-between; align-items: flex-start; padding-bottom: 12px; border-bottom: 1px solid rgba(180, 138, 68, 0.4); gap: 12px;">
          <!-- Shop Monogram Logo -->
          <div style="width: 70px; height: 70px; border: 1.5px solid #b48a44; padding: 3px; border-radius: 4px; text-align: center; background: #fffdf8; display: flex; flex-direction: column; align-items: center; justify-content: center; shrink-0: 0;">
            <div style="font-weight: 900; font-size: 11px; color: #996d2e; line-height: 1.2;">M/S JYOTI</div>
            <div style="font-size: 8px; font-weight: 700; color: #b48a44; text-transform: uppercase;">GEN STORE</div>
          </div>

          <!-- Shop Center Info -->
          <div style="flex: 1; padding: 0 10px; text-align: left;">
            <h1 style="margin: 0; font-size: 17px; font-weight: 900; text-transform: uppercase; color: #0f172a; letter-spacing: -0.2px;">
              ${shop.shopName || 'M/S JYOTI GENERAL STORE'}
            </h1>
            <div style="font-size: 11px; font-weight: 800; color: #334155; margin-top: 2px;">
              GSTIN ${shop.gstin || '10AOGPC3358B2ZR'}
            </div>
            <div style="font-size: 10px; color: #475569; margin-top: 2px;">
              📞 ${shop.mobile || '9931300369'} • ✉️ ${shop.email || 'jyotigeneralstore11@gmail.com'}
            </div>
            <div style="font-size: 10px; color: #475569; margin-top: 2px; line-height: 1.3;">
              📍 ${shop.address || 'महावीर स्थान मेघपुर दीप मार्केट, मेघपुर बड़ा सुरसंड पश्चिमी, Bihar, 843331'}
            </div>
          </div>

          <!-- Right Badge: BILL OF SUPPLY vs PURCHASE BILL -->
          <div style="text-align: right; min-width: 140px;">
            <div style="font-size: 15px; font-weight: 900; text-transform: uppercase; letter-spacing: 0.5px; color: #0f172a;">
              ${isPurchase ? 'PURCHASE BILL' : 'BILL OF SUPPLY'}
            </div>
            <div style="font-size: 10px; font-weight: 800; color: #996d2e; margin-top: 1px;">
              ${isPurchase ? 'खरीद बीजक' : 'विक्रय बीजक'}
            </div>
            <div style="display: inline-block; margin-top: 4px; border: 1px solid #b48a44; background: #fdfbf6; padding: 2px 7px; font-size: 9px; font-weight: 800; text-transform: uppercase; border-radius: 2px; color: #475569;">
              ORIGINAL FOR RECIPIENT
            </div>
          </div>
        </div>

        <!-- Meta 3-Column Strip: INVOICE NO., INVOICE DATE, DUE DATE -->
        <div style="display: flex; justify-content: space-between; border-top: 1px solid rgba(180, 138, 68, 0.4); border-bottom: 1px solid rgba(180, 138, 68, 0.4); padding: 7px 0; background: #fdfbf7; margin: 10px 0; text-align: center; font-size: 11px;">
          <div style="flex: 1; border-right: 1px solid rgba(180, 138, 68, 0.3);">
            <div style="font-size: 9px; color: #64748b; font-weight: 700; text-transform: uppercase;">
              INVOICE NO.
            </div>
            <div style="font-weight: 900; color: #0f172a;">#${bill.billNumber}</div>
          </div>
          <div style="flex: 1; border-right: 1px solid rgba(180, 138, 68, 0.3);">
            <div style="font-size: 9px; color: #64748b; font-weight: 700; text-transform: uppercase;">
              INVOICE DATE
            </div>
            <div style="font-weight: 800; color: #0f172a;">${formatDateDMY(bill.createdAt)}</div>
          </div>
          <div style="flex: 1;">
            <div style="font-size: 9px; color: #64748b; font-weight: 700; text-transform: uppercase;">
              DUE DATE
            </div>
            <div style="font-weight: 800; color: #0f172a;">
              ${formatDateDMY(dueDateTimestamp)}
            </div>
          </div>
        </div>

        <!-- 2-Column Party Details Box -->
        <div style="display: flex; border: 1px solid rgba(180, 138, 68, 0.4); border-radius: 2px; margin-bottom: 10px; font-size: 11px; background: #fffdfa;">
          ${
            isPurchase
              ? `
            <!-- Left: Supplier (Bill From) -->
            <div style="flex: 1; padding: 7px 10px; border-right: 1px solid rgba(180, 138, 68, 0.3);">
              <div style="font-size: 9px; font-weight: 900; color: #64748b; text-transform: uppercase;">
                BILL FROM (SUPPLIER):
              </div>
              <div style="font-size: 13px; font-weight: 900; color: #0f172a; margin-top: 1px;">
                ${bill.partyFirm || bill.partyName}
              </div>
              ${bill.partyFirm && bill.partyName && bill.partyFirm !== bill.partyName ? `<div style="color: #475569; font-weight: 600; font-size: 10px; margin-top: 1px;">संपर्क: ${bill.partyName}</div>` : ''}
              ${bill.partyMobile ? `<div style="color: #475569; margin-top: 1px; font-size: 10px;">📞 ${bill.partyMobile}</div>` : ''}
              <div style="color: #475569; margin-top: 1px; font-size: 10px;">Place of Supply: <b style="color: #0f172a;">${bill.placeOfSupply || shop.placeOfSupply || 'Bihar'}</b></div>
            </div>

            <!-- Right: Bill To (Buyer Store) -->
            <div style="flex: 1; padding: 7px 10px;">
              <div style="font-size: 9px; font-weight: 900; color: #64748b; text-transform: uppercase;">
                BILL TO (BUYER):
              </div>
              <div style="font-size: 13px; font-weight: 900; color: #0f172a; margin-top: 1px;">
                ${shop.shopName || 'M/S JYOTI GENERAL STORE'}
              </div>
              <div style="color: #475569; margin-top: 1px; font-size: 10px;">
                GSTIN: <b style="color: #0f172a;">${shop.gstin || '10AOGPC3358B2ZR'}</b>
              </div>
              <div style="color: #64748b; margin-top: 1px; font-size: 10px;">
                ${shop.address || 'Bihar, India'}
              </div>
            </div>
          `
              : `
            <!-- Left: Bill To -->
            <div style="flex: 1; padding: 7px 10px; border-right: 1px solid rgba(180, 138, 68, 0.3);">
              <div style="font-size: 9px; font-weight: 900; color: #64748b; text-transform: uppercase;">BILL TO:</div>
              <div style="font-size: 13px; font-weight: 900; color: #0f172a; margin-top: 1px;">${bill.partyName || 'नकद ग्राहक (Walk-in)'}</div>
              ${bill.partyMobile ? `<div style="color: #475569; margin-top: 1px; font-size: 10px;">📞 ${bill.partyMobile}</div>` : ''}
              <div style="color: #475569; margin-top: 1px; font-size: 10px;">Place of Supply: <b style="color: #0f172a;">${bill.placeOfSupply || shop.placeOfSupply || 'Bihar'}</b></div>
            </div>

            <!-- Right: Ship To -->
            <div style="flex: 1; padding: 7px 10px;">
              <div style="font-size: 9px; font-weight: 900; color: #64748b; text-transform: uppercase;">SHIP TO:</div>
              <div style="font-size: 13px; font-weight: 900; color: #0f172a; margin-top: 1px;">${bill.partyName || 'नकद ग्राहक (Walk-in)'}</div>
              ${bill.partyMobile ? `<div style="color: #475569; margin-top: 1px; font-size: 10px;">📞 ${bill.partyMobile}</div>` : ''}
              <div style="color: #64748b; margin-top: 1px; font-size: 10px;">Bihar, India</div>
            </div>
          `
          }
        </div>

        <!-- Items Table with exact Headers: क्र. | ITEMS | मात्रा (QTY.) | RATE | TOTAL -->
        <table style="width: 100%; border-collapse: collapse; border: 1px solid rgba(180, 138, 68, 0.6); margin-bottom: 10px;">
          <thead>
            <tr style="background: #f9f5ec; font-size: 10px; font-weight: 900; text-transform: uppercase; border-bottom: 1px solid rgba(180, 138, 68, 0.6);">
              <th style="padding: 6px 8px; border-right: 1px solid rgba(180, 138, 68, 0.4); width: 35px; text-align: center;">क्र.</th>
              <th style="padding: 6px 8px; border-right: 1px solid rgba(180, 138, 68, 0.4); text-align: left;">
                ITEMS
              </th>
              <th style="padding: 6px 8px; border-right: 1px solid rgba(180, 138, 68, 0.4); width: 90px; text-align: center;">
                मात्रा (QTY.)
              </th>
              <th style="padding: 6px 8px; border-right: 1px solid rgba(180, 138, 68, 0.4); width: 85px; text-align: right;">
                RATE
              </th>
              <th style="padding: 6px 8px; width: 95px; text-align: right;">
                TOTAL
              </th>
            </tr>
          </thead>
          <tbody>
            ${itemsRows}
            <tr style="background: #faf6ee; font-weight: 900; border-top: 2px solid rgba(180, 138, 68, 0.6); font-size: 11px; page-break-inside: avoid; break-inside: avoid;">
              <td colspan="2" style="padding: 6px 8px; text-align: right; border-right: 1px solid #cbd5e1; text-transform: uppercase;">
                SUBTOTAL
              </td>
              <td style="padding: 6px 8px; text-align: center; border-right: 1px solid #cbd5e1;">${formattedQty}</td>
              <td style="padding: 6px 8px; border-right: 1px solid #cbd5e1;"></td>
              <td style="padding: 6px 8px; text-align: right;">₹${Number(bill.subtotal).toFixed(2)}</td>
            </tr>
          </tbody>
        </table>

        <!-- Bottom Section: Terms/Balance (Left) + Totals, In Words, Signature (Right) -->
        <div style="display: flex; justify-content: space-between; gap: 16px; margin-top: 6px; page-break-inside: avoid; break-inside: avoid;">
          <!-- Left: Terms & Khata Status -->
          <div style="flex: 1; font-size: 10px; color: #475569;">
            <div style="font-weight: 900; color: #334155; text-transform: uppercase; margin-bottom: 3px;">
              TERMS AND CONDITIONS:
            </div>
            <ol style="margin: 0; padding-left: 14px; line-height: 1.5;">
              ${
                isPurchase
                  ? `
                <li>All purchased goods received in good condition and stock updated in inventory.</li>
                <li>All disputes are subject to Sursand jurisdiction only.</li>
              `
                  : `
                <li>Goods once sold will not be taken back or exchanged.</li>
                <li>All disputes are subject to Sursand jurisdiction only.</li>
              `
              }
            </ol>

            ${
              typeof bill.partyRunningBalance === 'number' && bill.partyRunningBalance > 0
                ? `
              <div style="margin-top: 6px; padding: 5px 8px; background: ${isPurchase ? '#f1f5f9' : '#fef3c7'}; border: 1px solid ${isPurchase ? '#cbd5e1' : '#fde68a'}; border-radius: 4px; font-weight: 700; color: ${isPurchase ? '#1e293b' : '#92400e'}; font-size: 10px;">
                📌 ${isPurchase ? 'सप्लायर खाते में कुल बकाया देनदारी:' : 'ग्राहक खाते में कुल शेष बकाया:'} ₹${Number(bill.partyRunningBalance).toFixed(2)}
              </div>
            `
                : ''
            }

            ${
              bill.dueAmount > 0
                ? `
              <div style="margin-top: 4px; padding: 5px 8px; background: #ffe4e6; border: 1px solid #fecdd3; border-radius: 4px; font-weight: 800; color: #9f1239; font-size: 10px;">
                ⚠️ ${isPurchase ? 'इस खरीद पर बाकी देनदारी:' : 'इस बिल पर बाज़ार उधारी बाकी:'} ₹${Number(bill.dueAmount).toFixed(2)}
              </div>
            `
                : ''
            }
          </div>

          <!-- Right: Totals + Signature -->
          <div style="width: 250px; shrink-0: 0;">
            <div style="border: 1px solid #cbd5e1; border-radius: 2px; background: #fffdfb; font-size: 11px; margin-bottom: 6px;">
              ${
                bill.discount > 0
                  ? `
                <div style="display: flex; justify-content: space-between; padding: 4px 6px; border-bottom: 1px solid #f1f5f9; color: #047857; font-weight: 700;">
                  <span>कुल छूट (Discount):</span>
                  <span>-₹${Number(bill.discount).toFixed(2)}</span>
                </div>
              `
                  : ''
              }
              <div style="display: flex; justify-content: space-between; padding: 5px 6px; font-size: 12px; font-weight: 900; background: #f8f3e6; border-top: 2px solid #b48a44; border-bottom: 2px solid #b48a44;">
                <span>Total Amount:</span>
                <span>₹${Number(bill.grandTotal).toFixed(2)}</span>
              </div>
              <div style="display: flex; justify-content: space-between; padding: 4px 6px; border-bottom: 1px solid #f1f5f9; color: #334155;">
                <span>${isPurchase ? 'Paid Amount:' : 'Received Amount:'}</span>
                <span>₹${Number(bill.paidAmount).toFixed(2)}</span>
              </div>
              <div style="display: flex; justify-content: space-between; padding: 4px 6px;">
                <span>Balance Due:</span>
                <span style="font-weight: 800; ${bill.dueAmount > 0 ? 'color: #e11d48;' : 'color: #0f172a;'}">₹${Number(bill.dueAmount).toFixed(2)}</span>
              </div>
            </div>

            <div style="font-size: 10px; margin-bottom: 12px; line-height: 1.3;">
              <span style="color: #64748b;">Total Amount (in words): </span>
              <span style="font-weight: 800; color: #0f172a;">${numberToWordsINR(bill.grandTotal)}</span>
            </div>

            <div style="text-align: right; padding-top: 4px;">
              <div style="font-family: serif; font-style: italic; color: #475569; font-size: 12px;">Jyoti Gen Store</div>
              <div style="border-top: 1px solid #94a3b8; margin-top: 3px; padding-top: 2px; font-size: 9px; font-weight: 900; text-transform: uppercase;">
                AUTHORIZED SIGNATURE
              </div>
              <div style="font-size: 9px; color: #64748b;">For ${shop.shopName || 'M/S JYOTI GENERAL STORE'}</div>
            </div>
          </div>
        </div>

        <!-- Footer Strip -->
        <div style="border-top: 1px solid rgba(180, 138, 68, 0.3); margin-top: 10px; padding-top: 5px; display: flex; justify-content: space-between; font-size: 9px; color: #94a3b8;">
          <span>Invoice created using myBillBook</span>
          <span>GST Compliant • Sursand, Bihar</span>
        </div>
      </div>
    </div>
  `;
}

/**
 * Returns full standalone HTML document for iframe printing.
 */
export function getUniversalBillFullDocumentHtml(
  bill: UniversalBill,
  shop: ShopSettings
): string {
  const bodyHtml = getUniversalBillBodyHtml(bill, shop);
  const cleanNumber = (bill.billNumber || 'bill').replace(/[^a-zA-Z0-9]/g, '_');
  const docTitle = `${cleanNumber}_${bill.billType === 'PURCHASE' ? 'purchase_invoice' : 'sales_invoice'}`;

  return `
    <!DOCTYPE html>
    <html lang="hi">
    <head>
      <meta charset="utf-8">
      <title>${docTitle}</title>
      <style>
        @page {
          size: A4 portrait;
          margin: 6mm;
        }
        * {
          box-sizing: border-box;
          -webkit-print-color-adjust: exact !important;
          print-color-adjust: exact !important;
        }
        body {
          margin: 0;
          padding: 0;
          background: #ffffff;
          color: #0f172a;
          font-family: 'Inter', 'Noto Sans Devanagari', -apple-system, BlinkMacSystemFont, sans-serif;
          font-size: 11px;
        }
        table {
          width: 100%;
          border-collapse: collapse;
          page-break-inside: auto;
        }
        thead {
          display: table-header-group;
        }
        tfoot {
          display: table-footer-group;
        }
        tr {
          page-break-inside: avoid;
          break-inside: avoid;
        }
        td, th {
          page-break-inside: avoid;
          break-inside: avoid;
        }
      </style>
    </head>
    <body>
      ${bodyHtml}
    </body>
    </html>
  `;
}

/**
 * Generates high-definition A4 PDF for either Customer Invoice or Vendor Purchase Bill.
 */
export async function generateUniversalBillPdf(
  bill: UniversalBill,
  shop: ShopSettings
): Promise<void> {
  const a4WidthMm = 210;
  const a4HeightMm = 297;

  const tempDiv = document.createElement('div');
  tempDiv.id = 'temp-pdf-render-sandbox';
  tempDiv.style.position = 'fixed';
  tempDiv.style.left = '0';
  tempDiv.style.top = '0';
  tempDiv.style.width = '794px'; // 210mm at 96 DPI
  tempDiv.style.backgroundColor = '#FFFFFF';
  tempDiv.style.padding = '12px';
  tempDiv.style.boxSizing = 'border-box';
  tempDiv.style.zIndex = '-99999';
  tempDiv.style.opacity = '1';
  tempDiv.style.pointerEvents = 'none';
  tempDiv.style.overflow = 'visible';

  tempDiv.innerHTML = getUniversalBillBodyHtml(bill, shop);
  document.body.appendChild(tempDiv);

  try {
    const canvas = await html2canvas(tempDiv, {
      scale: 2,
      useCORS: true,
      allowTaint: true,
      backgroundColor: '#FFFFFF',
      logging: false,
      windowWidth: 794
    });

    const canvasWidth = canvas.width;
    const canvasHeight = canvas.height;
    const totalPdfHeightMm = (canvasHeight * a4WidthMm) / canvasWidth;

    const doc = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4'
    });

    if (totalPdfHeightMm <= a4HeightMm) {
      const imgData = canvas.toDataURL('image/png');
      doc.addImage(imgData, 'PNG', 0, 0, a4WidthMm, totalPdfHeightMm, undefined, 'FAST');
    } else {
      const a4Ratio = a4HeightMm / a4WidthMm;
      const pageHeightPx = Math.floor(canvasWidth * a4Ratio);
      const totalPages = Math.ceil(canvasHeight / pageHeightPx);

      for (let page = 0; page < totalPages; page++) {
        if (page > 0) {
          doc.addPage('a4', 'portrait');
        }

        const sliceCanvas = document.createElement('canvas');
        sliceCanvas.width = canvasWidth;
        sliceCanvas.height = pageHeightPx;

        const ctx = sliceCanvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, sliceCanvas.width, sliceCanvas.height);
          const sourceY = page * pageHeightPx;
          const sourceHeight = Math.min(pageHeightPx, canvasHeight - sourceY);
          ctx.drawImage(
            canvas,
            0, sourceY, canvasWidth, sourceHeight,
            0, 0, canvasWidth, sourceHeight
          );
        }

        const sliceImgData = sliceCanvas.toDataURL('image/png');
        doc.addImage(sliceImgData, 'PNG', 0, 0, a4WidthMm, a4HeightMm, undefined, 'FAST');
      }
    }

    const cleanNumber = (bill.billNumber || 'bill').replace(/[^a-zA-Z0-9]/g, '_');
    const suffix = bill.billType === 'PURCHASE' ? 'purchase_invoice' : 'sales_invoice';
    doc.save(`${cleanNumber}_${suffix}.pdf`);
  } catch (err) {
    console.error('PDF generation error:', err);
    printUniversalBill(bill, shop);
  } finally {
    if (tempDiv.parentNode) {
      tempDiv.parentNode.removeChild(tempDiv);
    }
  }
}

/**
 * 1-Click Zero-Flicker Print using isolated hidden iframe.
 */
export function printUniversalBill(
  bill: UniversalBill,
  shop: ShopSettings
): void {
  try {
    const iframe = document.createElement('iframe');
    iframe.id = 'den-print-iframe';
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.style.visibility = 'hidden';
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow?.document;
    if (!doc) {
      window.print();
      return;
    }

    const htmlContent = getUniversalBillFullDocumentHtml(bill, shop);
    doc.open();
    doc.write(htmlContent);
    doc.close();

    setTimeout(() => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } catch (e) {
        console.warn('Iframe print failed, falling back to window.print', e);
        window.print();
      } finally {
        setTimeout(() => {
          if (iframe.parentNode) {
            iframe.parentNode.removeChild(iframe);
          }
        }, 1500);
      }
    }, 250);
  } catch (err) {
    console.error('Print initialization error:', err);
    window.print();
  }
}

/**
 * Builds polite WhatsApp message for either Customer Sale Invoice or Vendor Purchase Bill.
 */
export function createWhatsAppUniversalBillMessage(
  bill: UniversalBill,
  shop: ShopSettings
): string {
  const shopName = shop.shopName || 'ज्योति जनरल स्टोर';

  if (bill.billType === 'PURCHASE') {
    const firm = bill.partyFirm ? `${bill.partyFirm} (${bill.partyName})` : bill.partyName;
    const itemsText = bill.items
      .map((it, idx) => `${idx + 1}. ${it.name} (${it.quantity} ${it.unit} @ ₹${it.rate}) - ${formatCurrency(it.total)}`)
      .join('\n');

    let msg = `*नमस्ते ${firm} जी! 🙏*\n`;
    msg += `*${shopName}* द्वारा आपकी माल खरीद रसीद (Purchase Bill):\n\n`;
    msg += `🧾 *बिल संख्या:* #${bill.billNumber}\n`;
    msg += `📅 *तारीख:* ${formatDateTime(bill.createdAt, 'hi')}\n\n`;
    msg += `📦 *खरीदे गए सामान का विवरण:*\n${itemsText}\n\n`;
    msg += `--------------------------------\n`;
    msg += `💰 *कुल खरीद राशि:* ${formatCurrency(bill.grandTotal)}\n`;
    msg += `✅ *जमा / चुकाई राशि:* ${formatCurrency(bill.paidAmount)}\n`;

    if (bill.dueAmount > 0) {
      msg += `⚠️ *इस बिल पर बाकी देनदारी:* ${formatCurrency(bill.dueAmount)}\n`;
    }

    if (typeof bill.partyRunningBalance === 'number' && bill.partyRunningBalance > 0) {
      msg += `📌 *खाते में कुल शेष बाकी देनदारी:* ${formatCurrency(bill.partyRunningBalance)}\n`;
    }

    msg += `--------------------------------\n`;
    if (shop.mobile) {
      msg += `📞 *दुकानदार संपर्क:* ${shop.mobile}\n`;
    }
    msg += `🙏 *धन्यवाद! माल प्राप्त हुआ।*`;
    return msg;
  }

  // Customer Sale Invoice
  const customerName = bill.partyName || 'ग्राहक';
  const itemsText = bill.items
    .map((it, idx) => `${idx + 1}. ${it.name} (${it.quantity} ${it.unit}) - ${formatCurrency(it.total)}`)
    .join('\n');

  let msg = `*नमस्ते ${customerName} जी! 🙏*\n`;
  msg += `*${shopName}* से आपका बिल:\n\n`;
  msg += `🧾 *बिल संख्या:* #${bill.billNumber}\n`;
  msg += `📅 *तारीख:* ${formatDateTime(bill.createdAt, 'hi')}\n\n`;
  msg += `🛒 *सामान का विवरण:*\n${itemsText}\n\n`;
  msg += `--------------------------------\n`;
  msg += `💰 *कुल राशि:* ${formatCurrency(bill.grandTotal)}\n`;
  msg += `✅ *आज जमा:* ${formatCurrency(bill.paidAmount)}\n`;

  if (bill.dueAmount > 0) {
    msg += `⚠️ *इस बिल का उधार:* ${formatCurrency(bill.dueAmount)}\n`;
  }

  if (typeof bill.partyRunningBalance === 'number') {
    msg += `📌 *खाते में कुल शेष बकाया:* ${formatCurrency(bill.partyRunningBalance)}\n`;
  }

  msg += `--------------------------------\n`;
  if (shop.upiId) {
    msg += `💳 *ऑनलाइन भुगतान हेतु UPI ID:* \`${shop.upiId}\`\n`;
  }
  if (shop.mobile) {
    msg += `📞 *संपर्क:* ${shop.mobile}\n`;
  }
  msg += `🙏 *धन्यवाद! फिर पधारें।*`;
  return msg;
}

/**
 * Opens WhatsApp sharing link for the universal bill.
 */
export function openWhatsAppUniversalBill(
  bill: UniversalBill,
  shop: ShopSettings
): void {
  const message = createWhatsAppUniversalBillMessage(bill, shop);
  const cleanMobile = (bill.partyMobile || '').replace(/\D/g, '');

  let phoneParam = '';
  if (cleanMobile.length === 10) {
    phoneParam = `phone=91${cleanMobile}&`;
  } else if (cleanMobile.length > 10) {
    phoneParam = `phone=${cleanMobile}&`;
  }

  const encodedText = encodeURIComponent(message);
  const url = `https://api.whatsapp.com/send?${phoneParam}text=${encodedText}`;
  window.open(url, '_blank');
}
