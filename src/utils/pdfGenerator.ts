import type { Invoice, ShopSettings } from '../types';
import { 
  invoiceToUniversalBill, 
  getUniversalBillBodyHtml, 
  getUniversalBillFullDocumentHtml, 
  generateUniversalBillPdf, 
  printUniversalBill 
} from './universalBill';

export {
  getUniversalBillBodyHtml,
  getUniversalBillFullDocumentHtml,
  generateUniversalBillPdf,
  printUniversalBill
};

/**
 * Generates the clean A4 Bill of Supply HTML body matching the official myBillBook template.
 */
export function getInvoiceBodyHtml(
  invoice: Invoice,
  shop: ShopSettings,
  customerTotalBalance?: number
): string {
  const universal = invoiceToUniversalBill(invoice, customerTotalBalance);
  return getUniversalBillBodyHtml(universal, shop);
}

/**
 * Returns full standalone HTML document for iframe printing with proper @page rules.
 */
export function getInvoiceFullDocumentHtml(
  invoice: Invoice,
  shop: ShopSettings,
  customerTotalBalance?: number
): string {
  const universal = invoiceToUniversalBill(invoice, customerTotalBalance);
  return getUniversalBillFullDocumentHtml(universal, shop);
}

/**
 * Generates high-definition A4 PDF.
 * Never produces blank pages and cleanly handles large item lists with multi-page slicing.
 */
export async function generateInvoicePdf(
  invoice: Invoice,
  shop: ShopSettings,
  customerTotalBalance?: number
): Promise<void> {
  const universal = invoiceToUniversalBill(invoice, customerTotalBalance);
  return generateUniversalBillPdf(universal, shop);
}

/**
 * 1-Click Zero-Flicker Print using isolated hidden iframe.
 * Never gives blank pages and cleanly supports multi-page table pagination.
 */
export function printInvoice(
  invoice: Invoice,
  shop: ShopSettings,
  customerTotalBalance?: number
): void {
  const universal = invoiceToUniversalBill(invoice, customerTotalBalance);
  return printUniversalBill(universal, shop);
}
