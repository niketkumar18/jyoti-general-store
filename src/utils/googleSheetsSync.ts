import { db } from '../db';
import type { Invoice, Customer, InventoryItem, LedgerEntry, Vendor, VendorLedgerEntry, ShopSettings, UnitType, InvoiceItem, ProductCategory } from '../types';
import { initialSettings, isHistoricalPastInvoice, healCorruptedInvoiceDates, cleanupLocalDuplicates, purgeSampleDemoDataIfPresent } from '../db/seedData';
import { DEFAULT_CATEGORIES, createCategorySlug } from './categories';
import { calculateRiskLevel } from './formatters';
import {
  createSyncSerializer,
  sanitizeVendorLedgersForSync,
  reconcileVendors,
  reconcileCustomers,
  matchesVendorLedgerEntry,
  normalizeInvoiceNumber,
  getVendorBillTombstoneKeys,
  mergeTombstoneLists,
  getExactHistoricalInvoiceTimestamp,
  getVendorLedgerDedupKey,
  normalizeCustomerName,
  normalizeMobileDigits,
  INITIAL_CLEANUP_CUSTOMER_NAMES,
  resolveCustomerAlias,
  computeManishJhaNetDue,
  fixSwappedDecemberTimestamp,
  getCustomerLedgerDedupKey,
  reconcileDebitLedgerWithInvoice,
  getLegacyManishCreditTimestamp
} from './syncReconcile';

export const KNOWN_CATEGORY_LABELS: Record<string, { nameHi: string; nameEn: string }> = {
  cat_puja_path_5727: { nameHi: 'पूजा पाठ', nameEn: 'Puja Path' },
  cat_colddrink_2746: { nameHi: 'कोल्ड ड्रिंक', nameEn: 'Cold Drink' },
  cat_nasha_0070: { nameHi: 'पान मसाला व सिगरेट', nameEn: 'Paan Masala & Cigarette' },
  cat_electric_7250: { nameHi: 'इलेक्ट्रिक सामान', nameEn: 'Electricals' },
  cat_redy_to_eat_2168: { nameHi: 'रेडी टू ईट / नमकीन', nameEn: 'Ready To Eat & Namkeen' },
  cat_choklet_3468: { nameHi: 'चॉकलेट व टॉफी', nameEn: 'Chocolates & Toffees' },
  cat_fesan_gift_7291: { nameHi: 'फैशन व गिफ्ट', nameEn: 'Fashion & Gifts' },
  cat_biskit_3519: { nameHi: 'बिस्कुट', nameEn: 'Biscuits' }
};

export interface SyncResult {
  success: boolean;
  syncedInvoices: number;
  syncedLedgers: number;
  syncedCustomers?: number;
  syncedItems?: number;
  syncedVendors?: number;
  message: string;
}

// Module-level mutex so concurrent callers (PaymentModal, SettingsContext, focus/timer, billManager)
// never read the same `syncedToGoogle: false` rows and POST duplicate entries.
const runSerializedSync = createSyncSerializer();

export interface TwoWaySyncResult {
  success: boolean;
  pushedInvoices: number;
  pushedLedgers: number;
  pulledInvoices: number;
  pulledLedgers: number;
  updatedCustomers: number;
  updatedItems?: number;
  updatedVendors?: number;
  sheetUrl?: string;
  message: string;
}

export const TOMBSTONE_CATEGORY_ID = '__DEN_TOMBSTONES__';
export const DATES_CATEGORY_ID = '__DEN_DATES__';

export async function getDeletedInvoiceNumbers(): Promise<Set<string>> {
  try {
    const record = await db.settings.get('deleted_invoice_numbers');
    const arr: string[] = record?.value || [];
    return new Set(arr.map(s => normalizeInvoiceNumber(s)).filter(Boolean));
  } catch {
    return new Set();
  }
}

export async function recordDeletedInvoiceNumber(invoiceNumber: string): Promise<void> {
  const num = normalizeInvoiceNumber(invoiceNumber);
  if (!num) return;
  try {
    const record = await db.settings.get('deleted_invoice_numbers');
    const merged = mergeTombstoneLists(record?.value || [], [num]).map(normalizeInvoiceNumber).filter(Boolean);
    await db.settings.put({ key: 'deleted_invoice_numbers', value: Array.from(new Set(merged)) });
  } catch (err) {
    console.error('Failed to record deleted invoice number:', err);
  }
}

export async function getDeletedVendorBills(): Promise<Set<string>> {
  try {
    const record = await db.settings.get('deleted_vendor_bills');
    const arr: string[] = record?.value || [];
    return new Set(arr.map(s => String(s).trim()).filter(Boolean));
  } catch {
    return new Set();
  }
}

export async function recordDeletedVendorBill(
  keysOrEntry:
    | string[]
    | { vendorName?: string; type?: string; amount?: number; billNumber?: string; description?: string }
): Promise<void> {
  const keys = Array.isArray(keysOrEntry)
    ? keysOrEntry
    : getVendorBillTombstoneKeys(keysOrEntry);
  if (keys.length === 0) return;
  try {
    const record = await db.settings.get('deleted_vendor_bills');
    const merged = mergeTombstoneLists(record?.value || [], keys);
    await db.settings.put({ key: 'deleted_vendor_bills', value: merged });
  } catch (err) {
    console.error('Failed to record deleted vendor bill:', err);
  }
}

export async function getDeletedCustomerNames(): Promise<Set<string>> {
  try {
    const record = await db.settings.get('deleted_customers');
    const arr: string[] = record?.value || [];
    const migrated = await db.settings.get('cleanup_demo_customers_v1');
    const defaults = migrated ? [] : INITIAL_CLEANUP_CUSTOMER_NAMES;
    return new Set([...defaults, ...arr].map(normalizeCustomerName).filter(Boolean));
  } catch {
    return new Set(INITIAL_CLEANUP_CUSTOMER_NAMES.map(normalizeCustomerName));
  }
}

export async function recordDeletedCustomerName(name: string): Promise<void> {
  const clean = normalizeCustomerName(name);
  if (!clean) return;
  try {
    const record = await db.settings.get('deleted_customers');
    const merged = mergeTombstoneLists(record?.value || [], [clean]).map(normalizeCustomerName).filter(Boolean);
    await db.settings.put({ key: 'deleted_customers', value: Array.from(new Set(merged)) });
  } catch (err) {
    console.error('Failed to record deleted customer:', err);
  }
}

export async function unrecordDeletedCustomerName(name: string): Promise<void> {
  const clean = normalizeCustomerName(name);
  if (!clean) return;
  try {
    const record = await db.settings.get('deleted_customers');
    const arr: string[] = record?.value || [];
    const filtered = arr.map(normalizeCustomerName).filter((n) => n && n !== clean);
    await db.settings.put({ key: 'deleted_customers', value: Array.from(new Set(filtered)) });
  } catch (err) {
    console.error('Failed to unrecord deleted customer:', err);
  }
}

export function parseDateCell(val: any): number {
  if (!val) return Date.now();
  if (typeof val === 'number' && !isNaN(val)) return val;
  if (val instanceof Date) {
    const t = val.getTime();
    return isNaN(t) ? Date.now() : t;
  }
  const str = String(val).trim();
  const parts = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s*,?\s*(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?\s*(am|pm)?)?/i);
  if (parts) {
    const day = parseInt(parts[1], 10);
    const month = parseInt(parts[2], 10) - 1;
    const year = parseInt(parts[3], 10);
    let hour = parts[4] ? parseInt(parts[4], 10) : 0;
    const min = parts[5] ? parseInt(parts[5], 10) : 0;
    const sec = parts[6] ? parseInt(parts[6], 10) : 0;
    const ampm = parts[7] ? parts[7].toLowerCase() : '';
    if (ampm === 'pm' && hour < 12) hour += 12;
    if (ampm === 'am' && hour === 12) hour = 0;
    const d = new Date(year, month, day, hour, min, sec);
    const dt = d.getTime();
    if (!isNaN(dt)) return dt;
  }
  const parsed = Date.parse(str);
  return isNaN(parsed) ? Date.now() : parsed;
}

export async function fetchWithTimeout(url: string, options: RequestInit = {}, timeoutMs = 35000): Promise<Response> {
  const controller = new AbortController();
  const id = setTimeout(() => {
    try {
      controller.abort();
    } catch {}
  }, timeoutMs);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal
    });
    return response;
  } catch (err: any) {
    if (err?.name === 'AbortError' || String(err?.message || '').toLowerCase().includes('aborted')) {
      throw new Error('Google Sheets सर्वर से संपर्क समय समाप्त (Timeout)। कृपया 5 सेकंड बाद दोबारा "ताज़ा करें" दबाएं।');
    }
    throw err;
  } finally {
    clearTimeout(id);
  }
}

/**
 * Fast direct POST to Google Apps Script Web App.
 * Uses mode: 'no-cors' with Content-Type: text/plain to avoid preflight OPTIONS checks
 * and cross-origin redirect timeouts. Resolves in hundreds of milliseconds.
 */
export async function postToAppsScript(
  webhookUrl: string,
  payload: any,
  timeoutMs = 35000
): Promise<boolean> {
  const cleanUrl = webhookUrl.trim();
  const bodyStr = JSON.stringify(payload);

  const controller = new AbortController();
  const timer = setTimeout(() => {
    try {
      controller.abort();
    } catch {}
  }, timeoutMs);

  try {
    await fetch(cleanUrl, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: bodyStr,
      signal: controller.signal
    });
    return true;
  } catch (err: any) {
    console.warn('postToAppsScript failed:', err);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export const GOOGLE_APPS_SCRIPT_TEMPLATE = `/**
 * DEN Kirana POS - 100% Free Google Sheets Cloud Database (2-Way Multi-Device Sync)
 * 
 * Setup Instructions (2-Minute Setup):
 * 1. Open your Google Sheet (or create a new one at https://sheets.new)
 * 2. Extensions (एक्सटेंशन) > Apps Script
 * 3. Delete existing code and paste this entire code
 * 4. Click Save (💾)
 * 5. (⚡ ONE-CLICK TEMPLATE): Select "setupAllTabsNow" from top dropdown and click Run (▶️)
 *    -> All 6 project tabs + dashboard tab will be created with clean headers!
 * 6. Click Deploy > New deployment (or Manage deployments > New version)
 *    -> Select type: "Web app"
 *    -> Execute as: "Me"
 *    -> Who has access: "Anyone" (VERY IMPORTANT)
 * 7. Copy the Web App URL (ends with /exec) into DEN Settings on Laptop & Mobile!
 */

var TEMPLATE_TABS = [
  { name: 'Invoices', headers: ['तारीख व समय', 'बिल संख्या', 'ग्राहक का नाम', 'मोबाइल', 'उप-योग (₹)', 'छूट (₹)', 'कुल राशि (₹)', 'जमा राशि (₹)', 'उधार (₹)', 'भुगतान माध्यम', 'सामान विवरण', 'सामान डेटा (JSON)'] },
  { name: 'Ledger', headers: ['तारीख व समय', 'ग्राहक का नाम', 'प्रकार (उधार/जमा)', 'राशि (₹)', 'माध्यम', 'बिल सं.', 'विवरण', 'शेष उधारी (₹)'] },
  { name: 'Customers', headers: ['ग्राहक का नाम', 'मोबाइल नंबर', 'उधारी सीमा (₹)', 'वर्तमान बकाया (₹)', 'जोखिम स्थिति', 'पता / विवरण'] },
  { name: 'Inventory', headers: ['सामान का नाम (हिंदी)', 'सामान का नाम (English)', 'श्रेणी', 'इकाई', 'बिक्री दर (₹)', 'खरीद दर (₹)', 'स्टॉक मात्रा', 'न्यूनतम स्टॉक चेतावनी', 'बारकोड', 'थोक सीमा', 'थोक दर (₹)', 'उपहार (मुफ्त)'] },
  { name: 'Vendors', headers: ['सप्लायर का नाम', 'फर्म / एजेंसी का नाम', 'मोबाइल नंबर', 'श्रेणी', 'बकाया देना (₹)', 'कुल खरीद (₹)', 'कुल भुगतान (₹)', 'पता / विवरण'] },
  { name: 'VendorLedger', headers: ['तारीख व समय', 'सप्लायर का नाम', 'लेनदेन प्रकार', 'कुल राशि (₹)', 'भुगतान (₹)', 'बाकी (₹)', 'बिल सं.', 'सामान विवरण', 'शेष बकाया (₹)'] },
  { name: 'Categories', headers: ['आईडी (ID)', 'श्रेणी नाम (हिंदी)', 'Category Name (English)', 'डिफ़ॉल्ट श्रेणी'] },
  { name: 'Settings', headers: ['सेटिंग कुंजी (Key)', 'मान (Value)', 'विवरण (Description)'] }
];

function ensureTemplateSheets(ss) {
  try {
    if (ss.getName() === 'Untitled spreadsheet' || ss.getName() === 'बिना शीर्षक वाली स्प्रेडशीट') {
      ss.setName('DEN Kirana Cloud Ledger');
    }
  } catch (e) {}

  var sheets = {};
  for (var i = 0; i < TEMPLATE_TABS.length; i++) {
    var cfg = TEMPLATE_TABS[i];
    sheets[cfg.name] = getOrCreateSheet(ss, cfg.name, cfg.headers);
  }

  try {
    var homeSheet = ss.getSheetByName('मुख्य डैशबोर्ड') || ss.getSheetByName('Sheet1') || ss.getSheetByName('शीट1') || ss.insertSheet('मुख्य डैशबोर्ड', 0);
    if (homeSheet) {
      homeSheet.setName('मुख्य डैशबोर्ड');
      var homeRows = [
        ['🏪 DEN किराना POS एवं डिजिटल खाता बही (2-Way Live Sync Active)', ''],
        ['', ''],
        ['📌 आपकी दुकान का सारा रिकॉर्ड नीचे दिए गए 8 अलग-अलग टैब्स (Tabs) में सुरक्षित है:', ''],
        ['1. 🧾 Invoices टैब:', 'दुकान के सभी बिक्री बिल, छूट, नकद व उधार राशि'],
        ['2. 📒 Ledger टैब:', 'तारीख अनुसार ग्राहक उधारी (Debit) एवं जमा (Credit) का पूरा हिसाब'],
        ['3. 👥 Customers टैब:', 'ग्राहकों के नाम, फोन, उधारी सीमा व वर्तमान कुल बकाया'],
        ['4. 📦 Inventory टैब:', 'दुकान का सारा सामान, खरीद/बिक्री दर और मौजूदा स्टॉक'],
        ['5. 🏭 Vendors टैब:', 'थोक सप्लायर, डीलर, फर्म नाम और उनका बकाया हिसाब'],
        ['6. 🚚 VendorLedger टैब:', 'सप्लायर खरीद इनवर्ड बिल व भुगतान बहीखाता'],
        ['7. 🏷️ Categories टैब:', 'दुकान के सामान की सभी श्रेणियां (Custom Categories)'],
        ['8. ⚙️ Settings टैब:', 'दुकान की सेटिंग्स, मोबाइल नंबर, UPI ID एवं पता'],
        ['', ''],
        ['👉 मोबाइल, लैपटॉप या टैबलेट — सभी डिवाइस इसी गूगल शीट से 100% सिंक रहते हैं।', ''],
        ['अंतिम सिंक समय:', new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })]
      ];
      homeSheet.clear();
      homeSheet.getRange(1, 1, homeRows.length, 2).setValues(homeRows);
    }
  } catch (errH) {}

  return sheets;
}

function resolveSpreadsheet(e, payload) {
  var ss = null;
  if (payload && payload.sheetId) {
    try { ss = SpreadsheetApp.openById(payload.sheetId); } catch (err) {}
  }
  if (!ss && e && e.parameter && e.parameter.sheetId) {
    try { ss = SpreadsheetApp.openById(e.parameter.sheetId); } catch (err) {}
  }
  if (!ss) {
    try { ss = SpreadsheetApp.getActiveSpreadsheet(); } catch (err) {}
  }
  return ss;
}

function numOrFallback(val, fallback) {
  if (val !== '' && val !== null && val !== undefined && !isNaN(Number(val))) {
    return Number(val);
  }
  return Number(fallback) || 0;
}

function parseDateCell(val) {
  if (!val) return Date.now();
  if (val instanceof Date) {
    var t = val.getTime();
    return isNaN(t) ? Date.now() : t;
  }
  if (typeof val === 'number' && !isNaN(val)) return val;
  var str = String(val).trim();
  var parts = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s*,?\s*(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?\s*(am|pm)?)?/i);
  if (parts) {
    var day = parseInt(parts[1], 10);
    var month = parseInt(parts[2], 10) - 1;
    var year = parseInt(parts[3], 10);
    var hour = parts[4] ? parseInt(parts[4], 10) : 0;
    var min = parts[5] ? parseInt(parts[5], 10) : 0;
    var sec = parts[6] ? parseInt(parts[6], 10) : 0;
    var ampm = parts[7] ? parts[7].toLowerCase() : '';
    if (ampm === 'pm' && hour < 12) hour += 12;
    if (ampm === 'am' && hour === 12) hour = 0;
    var d = new Date(year, month, day, hour, min, sec);
    var dt = d.getTime();
    if (!isNaN(dt)) return dt;
  }
  var parsed = Date.parse(str);
  return isNaN(parsed) ? Date.now() : parsed;
}

function doGet(e) {
  var action = (e && e.parameter && e.parameter.action) ? e.parameter.action : 'STATUS';

  // 1. FAST STATUS CHECK (Sub-second response, zero sheet overhead)
  if (action === 'STATUS') {
    return ContentService.createTextOutput(JSON.stringify({
      status: 'online',
      app: 'DEN Kirana POS',
      timestamp: Date.now()
    })).setMimeType(ContentService.MimeType.JSON);
  }

  var ss = resolveSpreadsheet(e, null);

  if (action === 'SETUP_TEMPLATE') {
    if (!ss) {
      return ContentService.createTextOutput(JSON.stringify({ status: 'error', error: 'Spreadsheet not found' }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    ensureTemplateSheets(ss);
    return ContentService.createTextOutput(JSON.stringify({
      status: 'success',
      sheetUrl: ss.getUrl(),
      message: 'Google Sheet template created successfully!'
    })).setMimeType(ContentService.MimeType.JSON);
  }

  // 1b. DEDUPLICATE ALL ACTION (GET support)
  if (action === 'CLEAN_DUPLICATES' || action === 'DEDUPLICATE_ALL') {
    if (!ss) {
      return ContentService.createTextOutput(JSON.stringify({ status: 'error', error: 'Spreadsheet not found' }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    cleanupDuplicatesNow(ss);
    return ContentService.createTextOutput(JSON.stringify({
      status: 'success',
      message: 'All duplicate rows removed from Google Sheet successfully!'
    })).setMimeType(ContentService.MimeType.JSON);
  }

  // 1c. DELETE INVOICE / VENDOR BILL ACTION (GET support)
  if (action === 'DELETE_INVOICE' && e.parameter.invoiceNumber) {
    if (ss) {
      purgeDeletedRows(ss, [String(e.parameter.invoiceNumber).trim()], []);
    }
    return ContentService.createTextOutput(JSON.stringify({
      status: 'success',
      message: 'Invoice deleted from Google Sheet'
    })).setMimeType(ContentService.MimeType.JSON);
  }

  if (action === 'DELETE_VENDOR_BILL' && (e.parameter.billNumber || e.parameter.vendorName)) {
    if (ss) {
      purgeDeletedVendorRows(ss, [{
        vendorName: String(e.parameter.vendorName || '').trim(),
        billNumber: String(e.parameter.billNumber || '').trim(),
        amount: e.parameter.amount ? Number(e.parameter.amount) : undefined
      }]);
    }
    return ContentService.createTextOutput(JSON.stringify({
      status: 'success',
      message: 'Vendor bill deleted from Google Sheet'
    })).setMimeType(ContentService.MimeType.JSON);
  }

  // ==========================================================
  // 🔄 2-WAY SYNC: PULL CLOUD DATA TO MOBILE & LAPTOP
  // ==========================================================
  if (action === 'PULL' || action === 'GET_DATA') {
    if (!ss) {
      return ContentService.createTextOutput(JSON.stringify({ status: 'error', error: 'Spreadsheet not found' }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    ensureTemplateSheets(ss);

    // 1. Read Invoices
    var invoices = [];
    var sheetInv = ss.getSheetByName('Invoices');
    if (sheetInv && sheetInv.getLastRow() > 1) {
      var numColsInv = Math.max(12, sheetInv.getLastColumn());
      var dataInv = sheetInv.getRange(2, 1, sheetInv.getLastRow() - 1, numColsInv).getValues();
      for (var i = 0; i < dataInv.length; i++) {
        var r = dataInv[i];
        if (r[1]) { // invoiceNumber
          var rawItemsJson = (numColsInv >= 12 && r[11]) ? String(r[11]) : (numColsInv >= 10 ? String(r[9]) : '');
          var parsedItems = [];
          if (rawItemsJson && rawItemsJson.charAt(0) === '[') {
            try { parsedItems = JSON.parse(rawItemsJson); } catch(errP) {}
          }
          invoices.push({
            dateStr: String(r[0] || ''),
            createdAt: parseDateCell(r[0]),
            invoiceNumber: String(r[1]).trim(),
            customerName: String(r[2] || 'नकद ग्राहक'),
            customerMobile: String(r[3] || ''),
            subtotal: numOrFallback(r[4], r[6]),
            discount: Number(r[5]) || 0,
            grandTotal: numOrFallback(r[6], r[4]),
            paidAmount: numOrFallback(r[7], r[5]),
            dueAmount: numOrFallback(r[8], r[6]),
            paymentMethod: String(r[9] || r[7] || 'CASH'),
            itemsSummary: String(r[10] || r[8] || ''),
            items: parsedItems
          });
        }
      }
    }

    // Deduplicate Invoices by invoiceNumber (keep latest)
    var seenInv = {};
    var cleanInvoices = [];
    for (var iInv = invoices.length - 1; iInv >= 0; iInv--) {
      var invNum = invoices[iInv].invoiceNumber;
      if (invNum && !seenInv[invNum]) {
        seenInv[invNum] = true;
        cleanInvoices.push(invoices[iInv]);
      }
    }
    cleanInvoices.reverse();

    // 2. Read Customer Ledger
    var ledgers = [];
    var sheetLed = ss.getSheetByName('Ledger');
    if (sheetLed && sheetLed.getLastRow() > 1) {
      var dataLed = sheetLed.getRange(2, 1, sheetLed.getLastRow() - 1, 8).getValues();
      for (var j = 0; j < dataLed.length; j++) {
        var rL = dataLed[j];
        if (rL[1]) {
          var typeStr = String(rL[2]).toUpperCase();
          var isDebit = typeStr.indexOf('DEBIT') > -1 || typeStr.indexOf('उधार') > -1;
          ledgers.push({
            dateStr: String(rL[0] || ''),
            createdAt: parseDateCell(rL[0]),
            customerName: String(rL[1]),
            type: isDebit ? 'DEBIT' : 'CREDIT',
            amount: Number(rL[3]) || 0,
            paymentMode: String(rL[4] || ''),
            invoiceNumber: String(rL[5] || ''),
            description: String(rL[6] || ''),
            runningBalance: Number(rL[7]) || 0
          });
        }
      }
    }

    // Deduplicate Ledgers
    var seenLed = {};
    var cleanLedgers = [];
    for (var iLed = ledgers.length - 1; iLed >= 0; iLed--) {
      var l = ledgers[iLed];
      var lKey = l.customerName + '_' + l.type + '_' + l.amount + '_' + (l.invoiceNumber || '') + '_' + (l.description || '');
      if (!seenLed[lKey]) {
        seenLed[lKey] = true;
        cleanLedgers.push(l);
      }
    }
    cleanLedgers.reverse();

    // 3. Read Customers
    var customers = [];
    var sheetCust = ss.getSheetByName('Customers');
    if (sheetCust && sheetCust.getLastRow() > 1) {
      var dataCust = sheetCust.getRange(2, 1, sheetCust.getLastRow() - 1, 6).getValues();
      for (var k = 0; k < dataCust.length; k++) {
        var rC = dataCust[k];
        if (rC[0]) {
          var riskStr = String(rC[4]).toLowerCase();
          var riskLevel = riskStr.indexOf('danger') > -1 || riskStr.indexOf('रेड') > -1 ? 'danger'
            : (riskStr.indexOf('warn') > -1 || riskStr.indexOf('ध्यान') > -1 ? 'warning' : 'safe');
          customers.push({
            name: String(rC[0]),
            mobile: String(rC[1] || ''),
            creditLimit: Number(rC[2]) || 2000,
            currentBalance: Number(rC[3]) || 0,
            riskLevel: riskLevel,
            address: String(rC[5] || '')
          });
        }
      }
    }

    // 4. Read Inventory (Items & Stock)
    var items = [];
    var sheetItems = ss.getSheetByName('Inventory');
    if (sheetItems && sheetItems.getLastRow() > 1) {
      var numColsI = Math.max(12, sheetItems.getLastColumn());
      var dataItems = sheetItems.getRange(2, 1, sheetItems.getLastRow() - 1, numColsI).getValues();
      for (var m = 0; m < dataItems.length; m++) {
        var rI = dataItems[m];
        if (rI[0] || rI[1]) {
          items.push({
            nameHi: String(rI[0] || ''),
            nameEn: String(rI[1] || ''),
            category: String(rI[2] || 'other'),
            unit: String(rI[3] || 'PIECE'),
            salePrice: Number(rI[4]) || 0,
            costPrice: Number(rI[5]) || 0,
            stockQty: Number(rI[6]) || 0,
            lowStockThreshold: Number(rI[7]) || 5,
            barcode: String(rI[8] || ''),
            bulkDiscountThreshold: Number(rI[9]) || undefined,
            bulkDiscountRate: Number(rI[10]) || undefined,
            isComplementary: Boolean(rI[11] === 'हां' || rI[11] === true || rI[11] === 'YES')
          });
        }
      }
    }

    // 5. Read Vendors (Suppliers)
    var vendors = [];
    var sheetVendors = ss.getSheetByName('Vendors');
    if (sheetVendors && sheetVendors.getLastRow() > 1) {
      var dataV = sheetVendors.getRange(2, 1, sheetVendors.getLastRow() - 1, 8).getValues();
      for (var v = 0; v < dataV.length; v++) {
        var rV = dataV[v];
        if (rV[0]) {
          vendors.push({
            name: String(rV[0]),
            firmName: String(rV[1] || ''),
            mobile: String(rV[2] || ''),
            category: String(rV[3] || ''),
            currentBalance: Number(rV[4]) || 0,
            totalPurchased: Number(rV[5]) || 0,
            totalPaid: Number(rV[6]) || 0,
            address: String(rV[7] || '')
          });
        }
      }
    }

    // 6. Read VendorLedger
    var vendorLedgers = [];
    var sheetVL = ss.getSheetByName('VendorLedger');
    if (sheetVL && sheetVL.getLastRow() > 1) {
      var dataVL = sheetVL.getRange(2, 1, sheetVL.getLastRow() - 1, 9).getValues();
      for (var vl = 0; vl < dataVL.length; vl++) {
        var rVL = dataVL[vl];
        if (rVL[1]) {
          vendorLedgers.push({
            dateStr: String(rVL[0] || ''),
            createdAt: parseDateCell(rVL[0]),
            vendorName: String(rVL[1]),
            type: String(rVL[2]).indexOf('खरीद') > -1 ? 'PURCHASE' : 'PAYMENT',
            amount: Number(rVL[3]) || 0,
            paidAmount: Number(rVL[4]) || 0,
            dueAmount: Number(rVL[5]) || 0,
            billNumber: String(rVL[6] || ''),
            description: String(rVL[7] || ''),
            runningBalance: Number(rVL[8]) || 0
          });
        }
      }
    }

    // Deduplicate VendorLedger
    var seenVL = {};
    var cleanVL = [];
    for (var iVL = vendorLedgers.length - 1; iVL >= 0; iVL--) {
      var entryVL = vendorLedgers[iVL];
      var keyVL = entryVL.vendorName + '_' + entryVL.type + '_' + entryVL.amount + '_' + (entryVL.billNumber || '') + '_' + (entryVL.description || '');
      if (!seenVL[keyVL]) {
        seenVL[keyVL] = true;
        cleanVL.push(entryVL);
      }
    }
    cleanVL.reverse();

    // 7. Read Categories
    var categories = [];
    var sheetCat = ss.getSheetByName('Categories');
    if (sheetCat && sheetCat.getLastRow() > 1) {
      var dataCat = sheetCat.getRange(2, 1, sheetCat.getLastRow() - 1, 4).getValues();
      for (var ci = 0; ci < dataCat.length; ci++) {
        var rc = dataCat[ci];
        if (rc[0] || rc[1]) {
          categories.push({
            id: String(rc[0] || '').trim(),
            nameHi: String(rc[1] || '').trim(),
            nameEn: String(rc[2] || '').trim(),
            isDefault: rc[3] === true || String(rc[3]).toLowerCase() === 'true' || String(rc[3]) === 'हाँ'
          });
        }
      }
    }

    // 8. Read Settings
    var settingsObj = {};
    var sheetSet = ss.getSheetByName('Settings');
    if (sheetSet && sheetSet.getLastRow() > 1) {
      var dataSet = sheetSet.getRange(2, 1, sheetSet.getLastRow() - 1, 2).getValues();
      for (var si = 0; si < dataSet.length; si++) {
        var sk = String(dataSet[si][0] || '').trim();
        var sv = String(dataSet[si][1] || '').trim();
        if (sk) {
          settingsObj[sk] = sv;
        }
      }
    }

    return ContentService.createTextOutput(JSON.stringify({
      status: 'success',
      sheetUrl: ss.getUrl(),
      invoices: cleanInvoices,
      ledgers: cleanLedgers,
      customers: customers,
      items: items,
      vendors: vendors,
      vendorLedgers: cleanVL,
      categories: categories,
      settings: settingsObj,
      timestamp: Date.now()
    })).setMimeType(ContentService.MimeType.JSON);
  }

  return ContentService.createTextOutput(JSON.stringify({
    status: 'online',
    app: 'DEN Kirana POS',
    message: 'Google Sheets Webhook is active and 2-way sync is ready!'
  })).setMimeType(ContentService.MimeType.JSON);
}

function getOrCreateSheet(ss, name, headerRow) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (headerRow && sheet.getLastRow() === 0) {
    sheet.appendRow(headerRow);
  }
  return sheet;
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  var hasLock = false;
  try {
    lock.waitLock(15000);
    hasLock = true;
    var payload = {};
    if (e && e.postData && e.postData.contents) {
      payload = JSON.parse(e.postData.contents);
    } else if (e && e.parameter && e.parameter.data) {
      payload = JSON.parse(e.parameter.data);
    } else if (e && e.parameter) {
      payload = e.parameter;
    }

    var ss = resolveSpreadsheet(e, payload);
    if (!ss) {
      return ContentService.createTextOutput(JSON.stringify({
        status: 'error',
        error: 'Spreadsheet not found'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 1. GUARANTEE ALL TEMPLATE TABS & DASHBOARD EXIST
    var sheets = ensureTemplateSheets(ss);
    var sheetInvoices = sheets['Invoices'];
    var sheetLedger = sheets['Ledger'];
    var sheetCust = sheets['Customers'];
    var sheetItems = sheets['Inventory'];
    var sheetVendors = sheets['Vendors'];
    var sheetVL = sheets['VendorLedger'];

    if (payload.action === 'SETUP_TEMPLATE') {
      return ContentService.createTextOutput(JSON.stringify({
        status: 'success',
        sheetUrl: ss.getUrl(),
        message: 'Google Sheet template created with all 6 tabs!'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // DEDUPLICATE ALL ACTION
    if (payload.action === 'DEDUPLICATE_ALL' || payload.action === 'CLEAN_DUPLICATES') {
      cleanupDuplicatesNow(ss);
      return ContentService.createTextOutput(JSON.stringify({
        status: 'success',
        message: 'All duplicate rows removed from Google Sheet successfully!'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 3. WRITE INVOICES (Smart update or append - NO DUPLICATES)
    if (payload.invoices && payload.invoices.length > 0) {
      // First deduplicate incoming payload by invoiceNumber
      var cleanInvs = [];
      var seenInPayload = {};
      for (var ci = payload.invoices.length - 1; ci >= 0; ci--) {
        var cInv = payload.invoices[ci];
        if (cInv && cInv.invoiceNumber) {
          var cNum = String(cInv.invoiceNumber).trim();
          if (!seenInPayload[cNum]) {
            seenInPayload[cNum] = true;
            cleanInvs.push(cInv);
          }
        }
      }
      cleanInvs.reverse();

      var lastRowInv = sheetInvoices.getLastRow();
      var existingRowMap = {};
      if (lastRowInv > 1) {
        var existingNums = sheetInvoices.getRange(2, 2, lastRowInv - 1, 1).getValues();
        for (var ex = 0; ex < existingNums.length; ex++) {
          var n = String(existingNums[ex][0] || '').trim();
          if (n && !existingRowMap[n]) existingRowMap[n] = ex + 2;
        }
      }

      var invRowsToAppend = [];
      cleanInvs.forEach(function(inv) {
        if (!inv.invoiceNumber) return;
        var invNum = String(inv.invoiceNumber).trim();
        var itemsSummary = (inv.items || []).map(function(it) {
          return (it.nameHi || it.nameEn) + ' (' + it.quantity + ' ' + it.unit + ' @ ₹' + it.unitPrice + ')';
        }).join(', ');

        var rowValues = [
          new Date(inv.createdAt || Date.now()).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
          inv.invoiceNumber,
          inv.customerName || 'नकद ग्राहक',
          inv.customerMobile || '',
          (inv.subtotal !== undefined && inv.subtotal !== null) ? inv.subtotal : inv.grandTotal,
          inv.discount || 0,
          inv.grandTotal,
          inv.paidAmount,
          inv.dueAmount,
          inv.paymentMethod,
          itemsSummary,
          JSON.stringify(inv.items || [])
        ];

        if (existingRowMap[invNum] && existingRowMap[invNum] > 1) {
          sheetInvoices.getRange(existingRowMap[invNum], 1, 1, 12).setValues([rowValues]);
        } else if (!existingRowMap[invNum]) {
          invRowsToAppend.push(rowValues);
          existingRowMap[invNum] = -1; // Queued for append; do not append twice in same batch
        }
      });

      if (invRowsToAppend.length > 0) {
        sheetInvoices.getRange(sheetInvoices.getLastRow() + 1, 1, invRowsToAppend.length, 12).setValues(invRowsToAppend);
      }
      SpreadsheetApp.flush();
    }

    // 4. WRITE LEDGERS (Deduplicated write)
    if (payload.ledgers && payload.ledgers.length > 0) {
      var lastRowL = sheetLedger.getLastRow();
      var existingLedMap = {};
      if (lastRowL > 1) {
        var currentLedData = sheetLedger.getRange(2, 2, lastRowL - 1, 6).getValues();
        for (var el = 0; el < currentLedData.length; el++) {
          var lKey = String(currentLedData[el][0] || '').trim() + '_' + String(currentLedData[el][1] || '').trim() + '_' + Number(currentLedData[el][2] || 0) + '_' + String(currentLedData[el][4] || '').trim();
          existingLedMap[lKey] = true;
        }
      }

      var ledRowsToAppend = [];
      payload.ledgers.forEach(function(led) {
        if (!led.customerName) return;
        var ledType = led.type === 'DEBIT' ? 'उधार (DEBIT)' : 'जमा (CREDIT)';
        var ledKey = String(led.customerName).trim() + '_' + ledType + '_' + Number(led.amount || 0) + '_' + String(led.invoiceNumber || '').trim();
        if (!existingLedMap[ledKey]) {
          ledRowsToAppend.push([
            new Date(led.createdAt || Date.now()).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
            led.customerName,
            ledType,
            led.amount,
            led.paymentMode || '',
            led.invoiceNumber || '',
            led.description,
            led.runningBalance
          ]);
          existingLedMap[ledKey] = true;
        }
      });

      if (ledRowsToAppend.length > 0) {
        sheetLedger.getRange(sheetLedger.getLastRow() + 1, 1, ledRowsToAppend.length, 8).setValues(ledRowsToAppend);
      }
      SpreadsheetApp.flush();
    }

    // 5. WRITE CUSTOMERS (Fast Bulk write)
    if (payload.customers && payload.customers.length > 0) {
      sheetCust.clear();
      var cRows = [['ग्राहक का नाम', 'मोबाइल नंबर', 'उधारी सीमा (₹)', 'वर्तमान बकाया (₹)', 'जोखिम स्थिति', 'पता / विवरण']];
      for (var ci = 0; ci < payload.customers.length; ci++) {
        var c = payload.customers[ci];
        cRows.push([
          c.name || '',
          c.mobile || '',
          Number(c.creditLimit) || 2000,
          Number(c.currentBalance) || 0,
          c.riskLevel ? String(c.riskLevel).toUpperCase() : 'SAFE',
          c.address || c.notes || ''
        ]);
      }
      sheetCust.getRange(1, 1, cRows.length, 6).setValues(cRows);
    }

    // 6. WRITE INVENTORY (Fast Bulk write)
    if (payload.items && payload.items.length > 0) {
      sheetItems.clear();
      var iRows = [['सामान का नाम (हिंदी)', 'सामान का नाम (English)', 'श्रेणी', 'इकाई', 'बिक्री दर (₹)', 'खरीद दर (₹)', 'स्टॉक मात्रा', 'न्यूनतम स्टॉक चेतावनी', 'बारकोड', 'थोक सीमा', 'थोक दर (₹)', 'उपहार (मुफ्त)']];
      for (var ii = 0; ii < payload.items.length; ii++) {
        var it = payload.items[ii];
        iRows.push([
          it.nameHi || '',
          it.nameEn || '',
          it.category || 'other',
          it.unit || 'PIECE',
          Number(it.salePrice) || 0,
          Number(it.costPrice) || 0,
          Number(it.stockQty) || 0,
          Number(it.lowStockThreshold) || 5,
          it.barcode || '',
          it.bulkDiscountThreshold || '',
          it.bulkDiscountRate || '',
          it.isComplementary ? 'हां' : 'नहीं'
        ]);
      }
      sheetItems.getRange(1, 1, iRows.length, 12).setValues(iRows);
    }

    // 7. WRITE VENDORS (Fast Bulk write)
    if (payload.vendors && payload.vendors.length > 0) {
      sheetVendors.clear();
      var vRows = [['सप्लायर का नाम', 'फर्म / एजेंसी का नाम', 'मोबाइल नंबर', 'श्रेणी', 'बकाया देना (₹)', 'कुल खरीद (₹)', 'कुल भुगतान (₹)', 'पता / विवरण']];
      for (var vi = 0; vi < payload.vendors.length; vi++) {
        var v = payload.vendors[vi];
        vRows.push([
          v.name || '',
          v.firmName || '',
          v.mobile || '',
          v.category || '',
          Number(v.currentBalance) || 0,
          Number(v.totalPurchased) || 0,
          Number(v.totalPaid) || 0,
          v.address || v.notes || ''
        ]);
      }
      sheetVendors.getRange(1, 1, vRows.length, 8).setValues(vRows);
    }

    // 8. WRITE VENDOR LEDGER (Deduplicated write)
    if (payload.vendorLedgers && payload.vendorLedgers.length > 0) {
      var lastRowVL = sheetVL.getLastRow();
      var existingVLMap = {};
      if (lastRowVL > 1) {
        var currentVLData = sheetVL.getRange(2, 1, lastRowVL - 1, 8).getValues();
        for (var evl = 0; evl < currentVLData.length; evl++) {
          var bNo = String(currentVLData[evl][6] || '').trim();
          var vlK = String(currentVLData[evl][1] || '').trim() + '_' + String(currentVLData[evl][2] || '').trim() + '_' + Number(currentVLData[evl][3] || 0) + '_' + (bNo || (String(currentVLData[evl][0] || '').trim() + '_' + String(currentVLData[evl][7] || '').trim()));
          existingVLMap[vlK] = true;
        }
      }

      var vlRowsToAppend = [];
      payload.vendorLedgers.forEach(function(vl) {
        if (!vl.vendorName) return;
        var vlType = vl.type === 'PURCHASE' ? 'माल खरीदा (PURCHASE)' : 'रुपये चुकाए (PAYMENT)';
        var formattedDate = new Date(vl.createdAt || Date.now()).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
        var vlBillNo = String(vl.billNumber || '').trim();
        var vlDesc = String(vl.description || '').trim();
        var vlK = String(vl.vendorName).trim() + '_' + vlType + '_' + Number(vl.amount || 0) + '_' + (vlBillNo || (formattedDate + '_' + vlDesc));
        var vlRunBal = (vl.runningBalance !== undefined && vl.runningBalance !== null) ? vl.runningBalance : (vl.balanceAfter || 0);
        if (!existingVLMap[vlK]) {
          vlRowsToAppend.push([
            formattedDate,
            vl.vendorName,
            vlType,
            vl.amount,
            vl.paidAmount || 0,
            vl.dueAmount || 0,
            vlBillNo,
            vlDesc,
            vlRunBal
          ]);
          existingVLMap[vlK] = true;
        }
      });

      if (vlRowsToAppend.length > 0) {
        sheetVL.getRange(sheetVL.getLastRow() + 1, 1, vlRowsToAppend.length, 9).setValues(vlRowsToAppend);
      }
      SpreadsheetApp.flush();
    }

    // 8b. WRITE CATEGORIES (Smart update or append)
    if (payload.categories && payload.categories.length > 0) {
      var sheetCategories = getOrCreateSheet(ss, 'Categories', ['आईडी (ID)', 'श्रेणी नाम (हिंदी)', 'Category Name (English)', 'डिफ़ॉल्ट श्रेणी']);
      var lastRowCat = sheetCategories.getLastRow();
      var existingCatMap = {};
      if (lastRowCat > 1) {
        var existingCatData = sheetCategories.getRange(2, 1, lastRowCat - 1, 1).getValues();
        for (var cxi = 0; cxi < existingCatData.length; cxi++) {
          var cid = String(existingCatData[cxi][0] || '').trim();
          if (cid) existingCatMap[cid] = cxi + 2;
        }
      }
      var newCatRows = [];
      for (var pci = 0; pci < payload.categories.length; pci++) {
        var cat = payload.categories[pci];
        if (!cat || (!cat.id && !cat.nameHi)) continue;
        var catId = String(cat.id || '').trim();
        var catRow = [
          catId,
          String(cat.nameHi || '').trim(),
          String(cat.nameEn || '').trim(),
          cat.isDefault ? 'हाँ' : 'नहीं'
        ];
        if (catId && existingCatMap[catId] && existingCatMap[catId] > 1) {
          sheetCategories.getRange(existingCatMap[catId], 1, 1, 4).setValues([catRow]);
        } else if (!existingCatMap[catId]) {
          newCatRows.push(catRow);
          existingCatMap[catId] = -1;
        }
      }
      if (newCatRows.length > 0) {
        sheetCategories.getRange(sheetCategories.getLastRow() + 1, 1, newCatRows.length, 4).setValues(newCatRows);
      }
      SpreadsheetApp.flush();
    }

    // 8c. WRITE SETTINGS
    if (payload.settings && typeof payload.settings === 'object') {
      var sheetSettings = getOrCreateSheet(ss, 'Settings', ['सेटिंग कुंजी (Key)', 'मान (Value)', 'विवरण (Description)']);
      var settingKeys = [
        ['shopName', 'दुकान का नाम (English)'],
        ['shopNameHi', 'दुकान का नाम (हिंदी)'],
        ['ownerName', 'मालिक का नाम'],
        ['mobile', 'मोबाइल नंबर'],
        ['email', 'ईमेल पता'],
        ['upiId', 'UPI ID / VPA'],
        ['address', 'दुकान का पता'],
        ['placeOfSupply', 'सप्लाई का राज्य'],
        ['gstin', 'GSTIN'],
        ['tagline', 'टैगलाइन / विवरण'],
        ['thermalPaperWidth', 'प्रिंटर पेपर साइज़ (58mm/80mm)'],
        ['defaultCreditLimit', 'डिफ़ॉल्ट उधार सीमा (₹)'],
        ['deleted_invoices', 'हटाए गए बिल'],
        ['deleted_vendor_bills', 'हटाए गए सप्लायर बिल'],
        ['deleted_customers', 'हटाए गए ग्राहक']
      ];
      var lastRowSet = sheetSettings.getLastRow();
      var existingSetMap = {};
      if (lastRowSet > 1) {
        var existingSetData = sheetSettings.getRange(2, 1, lastRowSet - 1, 1).getValues();
        for (var sxi = 0; sxi < existingSetData.length; sxi++) {
          var sk = String(existingSetData[sxi][0] || '').trim();
          if (sk) existingSetMap[sk] = sxi + 2;
        }
      }
      var newSetRows = [];
      for (var ski = 0; ski < settingKeys.length; ski++) {
        var k = settingKeys[ski][0];
        var desc = settingKeys[ski][1];
        if (payload.settings[k] !== undefined && payload.settings[k] !== null && String(payload.settings[k]).trim() !== '') {
          var valStr = String(payload.settings[k]).trim();
          var setRow = [k, valStr, desc];
          if (existingSetMap[k] && existingSetMap[k] > 1) {
            sheetSettings.getRange(existingSetMap[k], 1, 1, 3).setValues([setRow]);
          } else if (!existingSetMap[k]) {
            newSetRows.push(setRow);
            existingSetMap[k] = -1;
          }
        }
      }
      if (newSetRows.length > 0) {
        sheetSettings.getRange(sheetSettings.getLastRow() + 1, 1, newSetRows.length, 3).setValues(newSetRows);
      }
      SpreadsheetApp.flush();
    }

    // 9. DELETE ITEM ACTION
    if (payload.action === 'DELETE_ITEM' && (payload.barcode || payload.nameHi || payload.nameEn)) {
      var lastRowI = sheetItems.getLastRow();
      if (lastRowI > 1) {
        var dataI = sheetItems.getRange(2, 1, lastRowI - 1, 9).getValues();
        for (var di = dataI.length - 1; di >= 0; di--) {
          var bc = String(dataI[di][8] || '').trim();
          var hi = String(dataI[di][0] || '').trim().toLowerCase();
          var en = String(dataI[di][1] || '').trim().toLowerCase();
          if (
            (payload.barcode && bc && bc === String(payload.barcode).trim()) ||
            (payload.nameHi && hi && hi === String(payload.nameHi).trim().toLowerCase()) ||
            (payload.nameEn && en && en === String(payload.nameEn).trim().toLowerCase())
          ) {
            sheetItems.deleteRow(di + 2);
          }
        }
      }
    }

    // 10. DELETE CUSTOMER ACTION
    if (payload.action === 'DELETE_CUSTOMER' && (payload.name || payload.mobile)) {
      var targetMobC = String(payload.mobile || '').trim();
      var targetNameC = String(payload.name || '').trim().toLowerCase();
      var lastRowC = sheetCust.getLastRow();
      if (lastRowC > 1) {
        var dataC = sheetCust.getRange(2, 1, lastRowC - 1, 2).getValues();
        for (var dc = dataC.length - 1; dc >= 0; dc--) {
          var cName = String(dataC[dc][0] || '').trim().toLowerCase();
          var cMob = String(dataC[dc][1] || '').trim();
          if (
            (targetMobC && targetMobC !== '0000000000' && cMob === targetMobC) ||
            (targetNameC && cName === targetNameC)
          ) {
            sheetCust.deleteRow(dc + 2);
          }
        }
      }
      if (targetNameC && sheetLedger && sheetLedger.getLastRow() > 1) {
        var dataLC = sheetLedger.getRange(2, 2, sheetLedger.getLastRow() - 1, 1).getValues();
        for (var dlc = dataLC.length - 1; dlc >= 0; dlc--) {
          if (String(dataLC[dlc][0] || '').trim().toLowerCase() === targetNameC) {
            sheetLedger.deleteRow(dlc + 2);
          }
        }
      }
      SpreadsheetApp.flush();
    }

    // 11. DELETE VENDOR ACTION
    if (payload.action === 'DELETE_VENDOR' && (payload.name || payload.mobile)) {
      var lastRowV = sheetVendors.getLastRow();
      if (lastRowV > 1) {
        var dataV = sheetVendors.getRange(2, 1, lastRowV - 1, 3).getValues();
        for (var dv = dataV.length - 1; dv >= 0; dv--) {
          var vName = String(dataV[dv][0] || '').trim().toLowerCase();
          var vMob = String(dataV[dv][2] || '').trim();
          if (
            (payload.mobile && vMob && vMob === String(payload.mobile).trim()) ||
            (payload.name && vName && vName === String(payload.name).trim().toLowerCase())
          ) {
            sheetVendors.deleteRow(dv + 2);
          }
        }
      }
    }

    // 11b. DELETE CATEGORY ACTION
    if (payload.action === 'DELETE_CATEGORY' && payload.categoryId) {
      var sheetCatDel = ss.getSheetByName('Categories');
      if (sheetCatDel && sheetCatDel.getLastRow() > 1) {
        var dataCatDel = sheetCatDel.getRange(2, 1, sheetCatDel.getLastRow() - 1, 1).getValues();
        var targetCatId = String(payload.categoryId).trim();
        for (var dci = dataCatDel.length - 1; dci >= 0; dci--) {
          if (String(dataCatDel[dci][0] || '').trim() === targetCatId) {
            sheetCatDel.deleteRow(dci + 2);
          }
        }
        SpreadsheetApp.flush();
      }
    }

    // 11c. PURGE TOMBSTONED INVOICES & VENDOR BILLS DURING ANY SYNC
    var tombstoneInvs = [];
    if (payload.deletedInvoices && payload.deletedInvoices.length > 0) {
      tombstoneInvs = tombstoneInvs.concat(payload.deletedInvoices);
    }
    if (payload.settings && payload.settings.deleted_invoices) {
      var partsInv = String(payload.settings.deleted_invoices).split(',');
      for (var pi = 0; pi < partsInv.length; pi++) {
        if (String(partsInv[pi]).trim()) tombstoneInvs.push(String(partsInv[pi]).trim());
      }
    }
    if (tombstoneInvs.length > 0) {
      purgeDeletedRows(ss, tombstoneInvs);
    }

    var tombstoneVBs = [];
    if (payload.deletedVendorBills && payload.deletedVendorBills.length > 0) {
      tombstoneVBs = payload.deletedVendorBills;
    } else if (payload.settings && payload.settings.deleted_vendor_bills) {
      var partsVB = String(payload.settings.deleted_vendor_bills).split(',');
      for (var pv = 0; pv < partsVB.length; pv++) {
        if (String(partsVB[pv]).trim()) tombstoneVBs.push(String(partsVB[pv]).trim());
      }
    }
    if (tombstoneVBs.length > 0) {
      purgeDeletedVendorRows(ss, tombstoneVBs);
    }

    // 11d. DELETE INVOICE ACTION
    if (payload.action === 'DELETE_INVOICE' && payload.invoiceNumber) {
      var targetNumDel = String(payload.invoiceNumber).trim();
      purgeDeletedRows(ss, [targetNumDel]);
      return ContentService.createTextOutput(JSON.stringify({
        status: 'success',
        message: 'Invoice #' + targetNumDel + ' deleted from Google Sheet'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 11e. DELETE VENDOR BILL ACTION
    if (payload.action === 'DELETE_VENDOR_BILL') {
      purgeDeletedVendorRows(ss, [{
        vendorName: payload.vendorName || '',
        billNumber: payload.billNumber || '',
        amount: payload.amount
      }]);
      return ContentService.createTextOutput(JSON.stringify({
        status: 'success',
        message: 'Vendor bill deleted from Google Sheet'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 12. CLEANUP DUPLICATES ACTION
    if (payload.action === 'DEDUPLICATE_ALL' || payload.action === 'CLEAN_DUPLICATES') {
      cleanupDuplicatesNow(ss);
      return ContentService.createTextOutput(JSON.stringify({
        status: 'success',
        message: 'All duplicate rows removed from Google Sheet successfully!'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    return ContentService.createTextOutput(JSON.stringify({
      status: 'success',
      message: 'All 7 tabs synced successfully!'
    })).setMimeType(ContentService.MimeType.JSON);

  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({
      status: 'error',
      error: err.toString()
    })).setMimeType(ContentService.MimeType.JSON);
  } finally {
    if (hasLock) {
      try { lock.releaseLock(); } catch (errL) {}
    }
  }
}

function purgeDeletedRows(ss, invoiceNumbers) {
  if (!ss || !invoiceNumbers || invoiceNumbers.length === 0) return;
  var delMap = {};
  for (var i = 0; i < invoiceNumbers.length; i++) {
    var k = String(invoiceNumbers[i] || '').trim().toUpperCase();
    if (k) delMap[k] = true;
  }
  var sheetInvoicesDel = ss.getSheetByName('Invoices');
  if (sheetInvoicesDel && sheetInvoicesDel.getLastRow() > 1) {
    var invDataDel = sheetInvoicesDel.getRange(2, 2, sheetInvoicesDel.getLastRow() - 1, 1).getValues();
    for (var di = invDataDel.length - 1; di >= 0; di--) {
      if (delMap[String(invDataDel[di][0] || '').trim().toUpperCase()]) {
        sheetInvoicesDel.deleteRow(di + 2);
      }
    }
  }
  var sheetLedgerDel = ss.getSheetByName('Ledger');
  if (sheetLedgerDel && sheetLedgerDel.getLastRow() > 1) {
    var ledDataDel = sheetLedgerDel.getRange(2, 6, sheetLedgerDel.getLastRow() - 1, 1).getValues();
    for (var dl = ledDataDel.length - 1; dl >= 0; dl--) {
      if (delMap[String(ledDataDel[dl][0] || '').trim().toUpperCase()]) {
        sheetLedgerDel.deleteRow(dl + 2);
      }
    }
  }
  SpreadsheetApp.flush();
}

function purgeDeletedVendorRows(ss, keysOrTargets) {
  if (!ss || !keysOrTargets || keysOrTargets.length === 0) return;
  var sheetVLDel = ss.getSheetByName('VendorLedger');
  if (!sheetVLDel || sheetVLDel.getLastRow() <= 1) return;
  var dataVL = sheetVLDel.getRange(2, 1, sheetVLDel.getLastRow() - 1, 9).getValues();
  var keySet = {};
  var targets = [];
  for (var i = 0; i < keysOrTargets.length; i++) {
    var item = keysOrTargets[i];
    if (typeof item === 'string') {
      keySet[String(item).trim()] = true;
    } else if (item && typeof item === 'object') {
      targets.push(item);
    }
  }
  for (var dv = dataVL.length - 1; dv >= 0; dv--) {
    var row = dataVL[dv];
    var vName = String(row[1] || '').trim().toLowerCase();
    var vType = String(row[2] || '').indexOf('खरीद') > -1 ? 'PURCHASE' : 'PAYMENT';
    var vAmt = Number(row[3]) || 0;
    var vBill = String(row[6] || '').trim().toUpperCase();
    var vDesc = String(row[7] || '').trim();
    var shouldDelete = false;
    if (vBill && keySet['VB:' + vName + ':' + vBill]) shouldDelete = true;
    if (keySet['VB_AMT:' + vName + ':' + vType + ':' + vAmt + ':' + vDesc]) shouldDelete = true;
    for (var t = 0; t < targets.length && !shouldDelete; t++) {
      var tgt = targets[t];
      var tVend = String(tgt.vendorName || '').trim().toLowerCase();
      var tBill = String(tgt.billNumber || '').trim().toUpperCase();
      if (tBill && vBill === tBill && (!tVend || vName === tVend)) {
        shouldDelete = true;
      } else if (!tBill && tVend && vName === tVend && tgt.amount !== undefined && vAmt === Number(tgt.amount)) {
        shouldDelete = true;
      }
    }
    if (shouldDelete) {
      sheetVLDel.deleteRow(dv + 2);
    }
  }
  SpreadsheetApp.flush();
}

/**
 * 🧹 One-Click Duplicate Cleaner Function
 * Removes repeated/duplicate invoices and ledger entries in Google Sheet
 */
function cleanupDuplicatesNow(ss) {
  if (!ss) {
    ss = resolveSpreadsheet(null, null);
  }
  if (!ss) return;

  // 1. Deduplicate Invoices (keep latest row per invoiceNumber)
  var sInv = ss.getSheetByName('Invoices');
  if (sInv && sInv.getLastRow() > 1) {
    var numCols = Math.max(12, sInv.getLastColumn());
    var data = sInv.getRange(2, 1, sInv.getLastRow() - 1, numCols).getValues();
    var seen = {};
    var uniqueRows = [];
    for (var i = data.length - 1; i >= 0; i--) {
      var num = String(data[i][1] || '').trim();
      if (num && !seen[num]) {
        seen[num] = true;
        uniqueRows.push(data[i]);
      }
    }
    uniqueRows.reverse();
    sInv.clearContents();
    sInv.getRange(1, 1, 1, 12).setValues([['तारीख व समय', 'बिल संख्या', 'ग्राहक का नाम', 'मोबाइल', 'उप-योग (₹)', 'छूट (₹)', 'कुल राशि (₹)', 'जमा राशि (₹)', 'उधार (₹)', 'भुगतान माध्यम', 'सामान विवरण', 'सामान डेटा (JSON)']]);
    if (uniqueRows.length > 0) {
      sInv.getRange(2, 1, uniqueRows.length, 12).setValues(uniqueRows);
    }
  }

  // 2. Deduplicate Ledger
  var sLed = ss.getSheetByName('Ledger');
  if (sLed && sLed.getLastRow() > 1) {
    var dataL = sLed.getRange(2, 1, sLed.getLastRow() - 1, 8).getValues();
    var seenL = {};
    var uniqueL = [];
    for (var j = dataL.length - 1; j >= 0; j--) {
      var keyL = String(dataL[j][1] || '').trim() + '_' + String(dataL[j][2] || '').trim() + '_' + Number(dataL[j][3] || 0) + '_' + String(dataL[j][5] || '').trim();
      if (!seenL[keyL]) {
        seenL[keyL] = true;
        uniqueL.push(dataL[j]);
      }
    }
    uniqueL.reverse();
    sLed.clearContents();
    sLed.getRange(1, 1, 1, 8).setValues([['तारीख व समय', 'ग्राहक का नाम', 'प्रकार (उधार/जमा)', 'राशि (₹)', 'माध्यम', 'बिल सं.', 'विवरण', 'शेष उधारी (₹)']]);
    if (uniqueL.length > 0) {
      sLed.getRange(2, 1, uniqueL.length, 8).setValues(uniqueL);
    }
  }

  // 3. Deduplicate VendorLedger
  var sVL = ss.getSheetByName('VendorLedger');
  if (sVL && sVL.getLastRow() > 1) {
    var dataVL = sVL.getRange(2, 1, sVL.getLastRow() - 1, 9).getValues();
    var seenVL = {};
    var uniqueVL = [];
    for (var k = dataVL.length - 1; k >= 0; k--) {
      var keyVL = String(dataVL[k][1] || '').trim() + '_' + String(dataVL[k][2] || '').trim() + '_' + Number(dataVL[k][3] || 0) + '_' + String(dataVL[k][6] || '').trim();
      if (!seenVL[keyVL]) {
        seenVL[keyVL] = true;
        uniqueVL.push(dataVL[k]);
      }
    }
    uniqueVL.reverse();
    sVL.clearContents();
    sVL.getRange(1, 1, 1, 9).setValues([['तारीख व समय', 'सप्लायर का नाम', 'लेनदेन प्रकार', 'कुल राशि (₹)', 'भुगतान (₹)', 'बाकी (₹)', 'बिल सं.', 'सामान विवरण', 'शेष बकाया (₹)']]);
    if (uniqueVL.length > 0) {
      sVL.getRange(2, 1, uniqueVL.length, 9).setValues(uniqueVL);
    }
  }

  // 4. Deduplicate Categories
  var sCat = ss.getSheetByName('Categories');
  if (sCat && sCat.getLastRow() > 1) {
    var dataCatC = sCat.getRange(2, 1, sCat.getLastRow() - 1, 4).getValues();
    var seenCatC = {};
    var uniqueCatC = [];
    for (var m = dataCatC.length - 1; m >= 0; m--) {
      var catKey = String(dataCatC[m][0] || dataCatC[m][1] || '').trim();
      if (catKey && !seenCatC[catKey]) {
        seenCatC[catKey] = true;
        uniqueCatC.push(dataCatC[m]);
      }
    }
    uniqueCatC.reverse();
    sCat.clearContents();
    sCat.getRange(1, 1, 1, 4).setValues([['आईडी (ID)', 'श्रेणी नाम (हिंदी)', 'Category Name (English)', 'डिफ़ॉल्ट श्रेणी']]);
    if (uniqueCatC.length > 0) {
      sCat.getRange(2, 1, uniqueCatC.length, 4).setValues(uniqueCatC);
    }
  }

  SpreadsheetApp.flush();
}

/**
 * ⚡ ONE-CLICK SETUP FUNCTION (Creates clean template tabs & headers without demo data)
 */
function setupAllTabsNow() {
  var ss = resolveSpreadsheet(null, null);
  if (!ss) return;
  ensureTemplateSheets(ss);
  Logger.log('Success! Clean Google Sheet template created with all 7 tabs.');
}
`;

export function extractSheetId(url?: string): string | undefined {
  if (!url) return undefined;
  const match = url.match(/\/d\/([a-zA-Z0-9-_]+)/);
  return match ? match[1] : undefined;
}

export function validateWebhookUrl(url?: string): { valid: boolean; error?: string } {
  if (!url || !url.trim()) {
    return { valid: false, error: 'कृपया पहले Google Sheets Webhook URL दर्ज करें' };
  }
  const clean = url.trim();
  if (clean.includes('docs.google.com/spreadsheets')) {
    return {
      valid: false,
      error: '⚠️ आपने Google Sheet का लिंक Webhook बॉक्स में डाल दिया है! नीचे "आपकी Google Sheet का सीधा लिंक" में इसे डालें और Webhook में Apps Script वाला लिंक (जो /exec पर खत्म होता है) डालें।'
    };
  }
  if (clean.endsWith('/edit') || clean.includes('/edit#')) {
    return {
      valid: false,
      error: '⚠️ यह Apps Script कोड एडिटर का लिंक है (/edit)। आपको Deploy करने के बाद मिला Web App URL डालना है जो /exec पर खत्म होता है।'
    };
  }
  if (!clean.endsWith('/exec')) {
    return {
      valid: false,
      error: '⚠️ Web App URL अंत में /exec होना चाहिए (उदा. https://script.google.com/macros/s/.../exec)।'
    };
  }
  return { valid: true };
}

export async function getAllCategoriesForSync(): Promise<ProductCategory[]> {
  try {
    const record = await db.settings.get('custom_categories');
    const customList: ProductCategory[] = (record?.value || []).filter(
      (c: ProductCategory) => Boolean(c && c.id && !String(c.id).startsWith('__DEN_'))
    );
    const defaultIds = new Set(DEFAULT_CATEGORIES.map((c) => c.id));
    const customMap = new Map(customList.map((c) => [c.id, c]));
    const mergedDefaults = DEFAULT_CATEGORIES.map((d) =>
      customMap.has(d.id) ? { ...d, ...customMap.get(d.id)!, isDefault: true } : d
    );
    const pureCustoms = customList.filter((c) => !defaultIds.has(c.id));
    const list: ProductCategory[] = [...mergedDefaults, ...pureCustoms];
    const [delInv, delVB, delCust, allInvs, allVL, savedDatesRec] = await Promise.all([
      getDeletedInvoiceNumbers(),
      getDeletedVendorBills(),
      getDeletedCustomerNames(),
      db.invoices.toArray(),
      db.vendorLedger.toArray(),
      db.settings.get('cloud_record_dates')
    ]);
    if (delInv.size > 0 || delVB.size > 0 || delCust.size > 0) {
      list.push({
        id: TOMBSTONE_CATEGORY_ID,
        nameHi: 'SYSTEM_DELETED_RECORDS',
        nameEn: JSON.stringify({
          inv: Array.from(delInv),
          vb: Array.from(delVB),
          cust: Array.from(delCust)
        }),
        isDefault: false
      });
    }

    const savedDates = (savedDatesRec?.value as { inv?: Record<string, number>; vl?: Record<string, number> }) || {};
    const invDates: Record<string, number> = { ...(savedDates.inv || {}) };
    const vlDates: Record<string, number> = { ...(savedDates.vl || {}) };

    for (const inv of allInvs) {
      if (!inv.invoiceNumber || !inv.createdAt) continue;
      if (getExactHistoricalInvoiceTimestamp(inv.invoiceNumber) !== undefined) continue;
      const k = normalizeInvoiceNumber(inv.invoiceNumber);
      if (k && !delInv.has(k)) {
        invDates[k] = inv.createdAt;
      }
    }
    for (const vl of allVL) {
      if (!vl.createdAt) continue;
      const k = getVendorLedgerDedupKey(vl);
      if (k) vlDates[k] = vl.createdAt;
    }

    const trimMap = (m: Record<string, number>, max = 300) => {
      const entries = Object.entries(m);
      if (entries.length <= max) return m;
      return Object.fromEntries(entries.slice(-max));
    };

    const trimmedInv = trimMap(invDates);
    const trimmedVl = trimMap(vlDates);
    if (Object.keys(trimmedInv).length > 0 || Object.keys(trimmedVl).length > 0) {
      list.push({
        id: DATES_CATEGORY_ID,
        nameHi: 'SYSTEM_RECORD_DATES',
        nameEn: JSON.stringify({ inv: trimmedInv, vl: trimmedVl }),
        isDefault: false
      });
    }

    return list;
  } catch (err) {
    return DEFAULT_CATEGORIES;
  }
}

async function buildTombstoneSyncData() {
  const [delInvSet, delVBSet, delCustSet] = await Promise.all([
    getDeletedInvoiceNumbers(),
    getDeletedVendorBills(),
    getDeletedCustomerNames()
  ]);
  const deletedInvoices = Array.from(delInvSet);
  const deletedVendorBills = Array.from(delVBSet);
  const deletedCustomers = Array.from(delCustSet);
  return { deletedInvoices, deletedVendorBills, deletedCustomers };
}

/**
 * 1. PUSH: Syncs only pending / unsynced invoices and ledger transactions to Google Sheets
 */
async function pushPendingInternal(
  webhookUrl: string,
  sheetDocumentUrl?: string
): Promise<SyncResult> {
  const check = validateWebhookUrl(webhookUrl);
  if (!check.valid) {
    return {
      success: false,
      syncedInvoices: 0,
      syncedLedgers: 0,
      message: check.error || 'अमान्य Webhook URL'
    };
  }

  try {
    const allInvoices = await db.invoices.toArray();
    const unsyncedInvoices = allInvoices.filter((inv) => !inv.syncedToGoogle);

    const allLedgers = await db.ledger.toArray();
    const unsyncedLedgers = allLedgers.filter((led) => !led.syncedToGoogle);

    const allVendorLedgers = await db.vendorLedger.toArray();
    const unsyncedVendorLedgers = allVendorLedgers.filter((vl) => !vl.syncedToGoogle);

    const allCustomers = await db.customers.toArray();
    const unsyncedCustomers = allCustomers.filter((c) => c.syncedToGoogle === false);

    if (
      unsyncedInvoices.length === 0 &&
      unsyncedLedgers.length === 0 &&
      unsyncedVendorLedgers.length === 0 &&
      unsyncedCustomers.length === 0
    ) {
      return {
        success: true,
        syncedInvoices: 0,
        syncedLedgers: 0,
        message: 'सभी स्थानीय बिल पहले से गूगल शीट में सिंक हैं।'
      };
    }

    const allItems = await db.items.toArray();
    const allVendors = await db.vendors.toArray();
    const allCategories = await getAllCategoriesForSync();

    // Deduplicate unsyncedInvoices by invoiceNumber (keep latest)
    const uniqueUnsyncedInvoices: Invoice[] = [];
    const seenInvNums = new Set<string>();
    for (let i = unsyncedInvoices.length - 1; i >= 0; i--) {
      const inv = unsyncedInvoices[i];
      const num = inv.invoiceNumber ? inv.invoiceNumber.trim() : '';
      if (!num || !seenInvNums.has(num)) {
        if (num) seenInvNums.add(num);
        uniqueUnsyncedInvoices.push(inv);
      }
    }
    uniqueUnsyncedInvoices.reverse();

    // Deduplicate unsyncedLedgers by unique composite key
    const uniqueUnsyncedLedgers: LedgerEntry[] = [];
    const seenLedgerKeys = new Set<string>();
    for (let j = unsyncedLedgers.length - 1; j >= 0; j--) {
      const led = unsyncedLedgers[j];
      const key = `${led.customerName}_${led.type}_${led.amount}_${led.invoiceNumber || ''}_${led.description || ''}`;
      if (!seenLedgerKeys.has(key)) {
        seenLedgerKeys.add(key);
        uniqueUnsyncedLedgers.push(led);
      }
    }
    uniqueUnsyncedLedgers.reverse();

    // Deduplicate unsyncedVendorLedgers by unique composite key
    const uniqueUnsyncedVendorLedgers: VendorLedgerEntry[] = [];
    const seenVLKeys = new Set<string>();
    for (let k = unsyncedVendorLedgers.length - 1; k >= 0; k--) {
      const vl = unsyncedVendorLedgers[k];
      const vlKey = `${vl.vendorName}_${vl.type}_${vl.amount}_${vl.billNumber || ''}_${vl.description || ''}`;
      if (!seenVLKeys.has(vlKey)) {
        seenVLKeys.add(vlKey);
        uniqueUnsyncedVendorLedgers.push(vl);
      }
    }
    uniqueUnsyncedVendorLedgers.reverse();

    const settingsRec = await db.settings.get('shop_settings');
    const currentSettings: ShopSettings = settingsRec?.value || initialSettings;
    const { deletedInvoices, deletedVendorBills, deletedCustomers } = await buildTombstoneSyncData();
    const deletedInvSet = new Set(deletedInvoices);
    const deletedVBSet = new Set(deletedVendorBills);
    const deletedCustSet = new Set(deletedCustomers);

    const safeUnsyncedInvoices = uniqueUnsyncedInvoices.filter(
      (inv) => !inv.invoiceNumber || !deletedInvSet.has(normalizeInvoiceNumber(inv.invoiceNumber))
    );
    const safeUnsyncedLedgers = uniqueUnsyncedLedgers.filter(
      (led) =>
        (!led.invoiceNumber || !deletedInvSet.has(normalizeInvoiceNumber(led.invoiceNumber))) &&
        (!led.customerName || !deletedCustSet.has(normalizeCustomerName(led.customerName)))
    );
    const safeUnsyncedVendorLedgers = uniqueUnsyncedVendorLedgers.filter(
      (vl) => !getVendorBillTombstoneKeys(vl).some((k) => deletedVBSet.has(k))
    );

    const payload = {
      action: 'SYNC_PENDING',
      sheetId: extractSheetId(sheetDocumentUrl),
      invoices: safeUnsyncedInvoices,
      ledgers: safeUnsyncedLedgers,
      vendorLedgers: sanitizeVendorLedgersForSync(safeUnsyncedVendorLedgers),
      items: allItems,
      customers: allCustomers,
      vendors: allVendors,
      categories: allCategories,
      deletedInvoices,
      deletedVendorBills,
      deletedCustomers,
      settings: {
        ...currentSettings,
        deleted_invoices: deletedInvoices.join(','),
        deleted_vendor_bills: deletedVendorBills.join(','),
        deleted_customers: deletedCustomers.join(',')
      },
      timestamp: Date.now()
    };

    const ok = await postToAppsScript(webhookUrl, payload, 30000);
    if (!ok) {
      throw new Error('Google Sheets में डेटा भेजने में विफल');
    }

    await db.transaction('rw', [db.invoices, db.ledger, db.vendorLedger, db.customers], async () => {
      for (const inv of unsyncedInvoices) {
        if (inv.id) await db.invoices.update(inv.id, { syncedToGoogle: true });
      }
      for (const led of unsyncedLedgers) {
        if (led.id) await db.ledger.update(led.id, { syncedToGoogle: true });
      }
      for (const vl of unsyncedVendorLedgers) {
        if (vl.id) await db.vendorLedger.update(vl.id, { syncedToGoogle: true });
      }
      for (const c of unsyncedCustomers) {
        if (c.id) await db.customers.update(c.id, { syncedToGoogle: true });
      }
    });

    return {
      success: true,
      syncedInvoices: unsyncedInvoices.length,
      syncedLedgers: unsyncedLedgers.length,
      message: `सफलतापूर्वक ${unsyncedInvoices.length} नए बिल गूगल शीट में भेज दिए गए!`
    };
  } catch (error: any) {
    console.error('Pending sync failed:', error);
    return {
      success: false,
      syncedInvoices: 0,
      syncedLedgers: 0,
      message: error?.message || 'सिंक करने में त्रुटि आई'
    };
  }
}

export function syncPendingToGoogleSheets(
  webhookUrl: string,
  sheetDocumentUrl?: string
): Promise<SyncResult> {
  return runSerializedSync(() => pushPendingInternal(webhookUrl, sheetDocumentUrl));
}

export function normalizeUnit(raw?: string): UnitType {
  if (!raw) return 'PIECE';
  const u = raw.trim().toUpperCase();
  if (u === 'KG' || u === 'KILO' || u === 'किलो' || u === 'किग्रा') return 'KG';
  if (u === 'GM' || u === 'GRAM' || u === 'ग्राम') return 'GM';
  if (u === 'LTR' || u === 'LITRE' || u === 'LITER' || u === 'लीटर') return 'LITRE';
  if (u === 'ML' || u === 'एमएल') return 'ML';
  if (u === 'PKT' || u === 'PACKET' || u === 'पैकेट') return 'PACKET';
  if (u === 'DOZEN' || u === 'दर्जन') return 'DOZEN';
  return 'PIECE';
}

/**
 * 📦 Robust parser for string items summary (e.g. "अरहर दाल (1 KG @ ₹160), फॉर्च्यून तेल (1 LTR @ ₹155)")
 */
export function parseItemsSummary(summary?: string, totalAmount: number = 0): InvoiceItem[] {
  if (!summary || !summary.trim()) return [];
  let clean = summary.trim();
  if (clean.includes(':')) {
    const partsColon = clean.split(':');
    if (partsColon[0].toLowerCase().includes('बिल') || partsColon[0].toLowerCase().includes('bill')) {
      clean = partsColon.slice(1).join(':').trim();
    }
  }
  const parts = clean.split(',').map(s => s.trim()).filter(Boolean);
  const items: InvoiceItem[] = [];

  for (const part of parts) {
    const match = part.match(/^(.+?)\s*\(\s*([\d.]+)\s*([A-Za-z\u0900-\u097F]+)?(?:\s*@\s*₹?\s*([\d.]+))?\s*\)$/);
    if (match) {
      const name = match[1].trim();
      const qty = parseFloat(match[2]) || 1;
      const unit = normalizeUnit(match[3]);
      const price = match[4] ? parseFloat(match[4]) : (totalAmount / (parts.length || 1));
      items.push({
        itemId: 0,
        nameHi: name,
        nameEn: name,
        unit: unit,
        quantity: qty,
        unitPrice: price,
        total: Math.round(qty * price)
      });
    } else {
      items.push({
        itemId: 0,
        nameHi: part,
        nameEn: part,
        unit: 'PIECE',
        quantity: 1,
        unitPrice: Math.round(totalAmount / (parts.length || 1)),
        total: Math.round(totalAmount / (parts.length || 1))
      });
    }
  }

  return items.length > 0 ? items : [
    {
      itemId: 0,
      nameHi: clean,
      nameEn: clean,
      unit: 'PIECE',
      quantity: 1,
      unitPrice: totalAmount,
      total: totalAmount
    }
  ];
}

/**
 * 🔗 Self-healing backfill function
 * Automatically links any invoices, customer ledgers, and vendor ledgers
 * that are missing customerId / vendorId or items/billId across devices.
 */
export async function repairCustomerLinks(options?: {
  allowBalanceRepair?: boolean;
}): Promise<{ balanceRepaired: boolean }> {
  let balanceRepaired = false;
  try {
    const [allCustomers, allInvoices, allLedgers, allVendors, allVL, delInvSet] = await Promise.all([
      db.customers.toArray(),
      db.invoices.toArray(),
      db.ledger.toArray(),
      db.vendors.toArray(),
      db.vendorLedger.toArray(),
      getDeletedInvoiceNumbers()
    ]);

    // Build customer lookup maps
    const custByName = new Map<string, Customer>();
    const custByMobile = new Map<string, Customer>();
    const knownCustomerNames = new Set<string>();
    for (const c of allCustomers) {
      if (c.id) {
        if (c.name) {
          const norm = normalizeCustomerName(c.name);
          custByName.set(norm, c);
          knownCustomerNames.add(c.name.trim());
        }
        const mobDigits = normalizeMobileDigits(c.mobile);
        const mobRaw = String(c.mobile || '').trim();
        if (/^[6-9]\d{9}$/.test(mobDigits)) {
          custByMobile.set(mobDigits, c);
        } else if (mobRaw && mobRaw !== '0000000000' && mobRaw !== '-') {
          custByMobile.set(mobRaw, c);
        }
      }
    }

    // Build invoice lookup map by invoiceNumber
    const invByNumber = new Map<string, Invoice>();
    for (const inv of allInvoices) {
      if (inv.invoiceNumber) {
        invByNumber.set(inv.invoiceNumber.trim(), inv);
      }
    }

    // 1. Repair Invoices missing customerId or using an alias name (e.g. MANISH JHA -> मनीष झा)
    for (const inv of allInvoices) {
      if (!inv.id) continue;
      const mob = normalizeMobileDigits(inv.customerMobile);
      const aliasedName = resolveCustomerAlias(inv.customerName, knownCustomerNames);
      const normName = normalizeCustomerName(aliasedName);
      const matched =
        ((/^[6-9]\d{9}$/.test(mob) && custByMobile.get(mob)) ||
          (inv.customerMobile && custByMobile.get(inv.customerMobile.trim())) ||
          (normName && custByName.get(normName))) ||
        undefined;

      if (matched && matched.id) {
        const invUpdates: Partial<Invoice> = {};
        if (inv.customerId !== matched.id) invUpdates.customerId = matched.id;
        if (inv.customerName !== matched.name) invUpdates.customerName = matched.name;
        if ((!inv.customerMobile || inv.customerMobile === '0') && matched.mobile && matched.mobile !== '0000000000') {
          invUpdates.customerMobile = matched.mobile;
        }
        if (Object.keys(invUpdates).length > 0) {
          await db.invoices.update(inv.id, invUpdates);
          Object.assign(inv, invUpdates);
        }
      }
    }

    // 2. Repair Ledgers missing customerId, canonical alias name, items, or billId
    for (const led of allLedgers) {
      if (!led.id) continue;
      const updates: any = {};
      const aliasedName = resolveCustomerAlias(led.customerName, knownCustomerNames);
      const normName = normalizeCustomerName(aliasedName);
      const matchedCust = normName ? custByName.get(normName) : undefined;

      if (matchedCust?.id) {
        if (led.customerId !== matchedCust.id) updates.customerId = matchedCust.id;
        if (led.customerName !== matchedCust.name) updates.customerName = matchedCust.name;
      }

      const invNum = led.invoiceNumber?.trim();
      if (invNum && invByNumber.has(invNum)) {
        const matchedInv = invByNumber.get(invNum)!;
        const rec = reconcileDebitLedgerWithInvoice(led, matchedInv);
        if (!rec.keep) {
          await db.ledger.delete(led.id);
          continue;
        }
        if (led.amount !== rec.amount) {
          updates.amount = rec.amount;
        }
        if (!led.billId && matchedInv.id) {
          updates.billId = matchedInv.id;
        }
        if ((!led.items || led.items.length === 0) && matchedInv.items && matchedInv.items.length > 0) {
          updates.items = matchedInv.items;
        }
        if (!led.itemsSummary && matchedInv.itemsSummary) {
          updates.itemsSummary = matchedInv.itemsSummary;
        }
      } else if ((!led.items || led.items.length === 0) && (led.itemsSummary || led.description)) {
        const parsed = parseItemsSummary(led.itemsSummary || led.description, led.amount);
        if (parsed.length > 0) {
          updates.items = parsed;
        }
      }

      if (Object.keys(updates).length > 0) {
        await db.ledger.update(led.id, updates);
        Object.assign(led, updates);
      }
    }

    // 2b. Reconcile Manish Jha (मनीष झा) balance whenever alias bills exist and local balance dropped below net unpaid bills
    if (options?.allowBalanceRepair !== false) {
      const manishCust = custByName.get(normalizeCustomerName('मनीष झा'));
      if (manishCust && manishCust.id) {
        const netDue = computeManishJhaNetDue(allInvoices, delInvSet, manishCust.id, allLedgers);
        const currentBal = Number(manishCust.currentBalance) || 0;
        const hasPendingLocalCredit = allLedgers.some(
          (l) =>
            l.type === 'CREDIT' &&
            l.syncedToGoogle === false &&
            (l.customerId === manishCust.id ||
              normalizeCustomerName(resolveCustomerAlias(l.customerName, knownCustomerNames)) ===
                normalizeCustomerName('मनीष झा'))
        );
        if (netDue > 0 && currentBal < netDue && !hasPendingLocalCredit) {
          await db.customers.update(manishCust.id, {
            currentBalance: netDue,
            riskLevel: calculateRiskLevel(netDue, manishCust.creditLimit),
            updatedAt: Date.now()
          });
          balanceRepaired = true;
        }
      }
    }

    // 3. Repair VendorLedger missing vendorId
    const vendorByName = new Map<string, Vendor>();
    for (const v of allVendors) {
      if (v.id) {
        if (v.name) vendorByName.set(v.name.trim().toLowerCase(), v);
        if (v.firmName) vendorByName.set(v.firmName.trim().toLowerCase(), v);
      }
    }

    for (const vl of allVL) {
      if (!vl.id) continue;
      const vName = vl.vendorName?.trim().toLowerCase();
      const matchedV = vName ? vendorByName.get(vName) : undefined;
      if ((!vl.vendorId || vl.vendorId === 0) && matchedV?.id) {
        await db.vendorLedger.update(vl.id, { vendorId: matchedV.id });
      }
    }
  } catch (err) {
    console.error('repairCustomerLinks error:', err);
  }
  return { balanceRepaired };
}

/**
 * 2. PULL: Pulls latest bills, customers, ledger, items & vendors from Google Sheets into local IndexedDB
 */
async function pullInternal(
  webhookUrl: string,
  sheetDocumentUrl?: string,
  options?: { clearLocalFirst?: boolean }
): Promise<{
  success: boolean;
  isLegacyScript?: boolean;
  newInvoices: number;
  newLedgers: number;
  updatedCustomers: number;
  updatedItems: number;
  updatedVendors: number;
  sheetUrl?: string;
  message: string;
}> {
  const check = validateWebhookUrl(webhookUrl);
  if (!check.valid) {
    return {
      success: false,
      newInvoices: 0,
      newLedgers: 0,
      updatedCustomers: 0,
      updatedItems: 0,
      updatedVendors: 0,
      message: check.error || 'अमान्य Webhook URL'
    };
  }

  try {
    const sheetId = extractSheetId(sheetDocumentUrl) || '';
    const fetchUrl = `${webhookUrl.trim()}${webhookUrl.includes('?') ? '&' : '?'}action=PULL&sheetId=${encodeURIComponent(sheetId)}&_t=${Date.now()}`;

    const resp = await fetchWithTimeout(fetchUrl, {}, 55000);
    if (!resp.ok) {
      if (resp.status === 403) {
        throw new Error('Google Apps Script अनुमति त्रुटि (HTTP 403): कृपया Apps Script में "Who has access" को "Anyone" चुनें।');
      }
      if (resp.status === 404) {
        throw new Error('Google Apps Script URL नहीं मिला (HTTP 404)');
      }
      throw new Error(`Google Sheets सर्वर से संपर्क नहीं हो सका (HTTP ${resp.status})`);
    }

    const text = await resp.text();
    let data: any;
    try {
      data = JSON.parse(text);
    } catch (parseErr) {
      throw new Error('Google Apps Script ने अमान्य डेटा लौटाया (Page not found / HTML error)। कृपया Google Sheet में नया Web App डिप्लॉय करें (Who has access: Anyone)।');
    }

    // Check if old Apps Script is running (returns status 'online' instead of 'success')
    if (data.status === 'online' && !data.invoices) {
      return {
        success: false,
        isLegacyScript: true,
        newInvoices: 0,
        newLedgers: 0,
        updatedCustomers: 0,
        updatedItems: 0,
        updatedVendors: 0,
        message: '⚠️ Google Sheet में अभी पुराना Apps Script चल रहा है। कृपया Settings > Advanced से नया कोड कॉपी करके Manage deployments > New version डिप्लॉय करें।'
      };
    }

    if (data.status !== 'success') {
      throw new Error(data.error || 'Google Sheets से डेटा प्राप्त करने में त्रुटि');
    }

    if (options?.clearLocalFirst) {
      await db.items.clear();
      await db.customers.clear();
      await db.vendors.clear();
      await db.invoices.clear();
      await db.ledger.clear();
      await db.vendorLedger.clear();
    }

    let newInvoicesCount = 0;
    let newLedgersCount = 0;
    let updatedCustomersCount = 0;
    let updatedItemsCount = 0;
    let updatedVendorsCount = 0;

    // Ensure latest demo-customer cleanup migration (including सुनील गुप्ता) ran before merging tombstones
    await purgeSampleDemoDataIfPresent();

    // 0. Merge Cloud Tombstones & Record Dates (Settings + Categories markers) FIRST
    const [localDeletedInvSet, localDeletedVBSet, localDeletedCustSet, localDatesRec] = await Promise.all([
      getDeletedInvoiceNumbers(),
      getDeletedVendorBills(),
      getDeletedCustomerNames(),
      db.settings.get('cloud_record_dates')
    ]);
    let cloudTombstoneInvs: string[] = [];
    let cloudTombstoneVBs: string[] = [];
    let cloudTombstoneCusts: string[] = [];
    const localDatesVal = (localDatesRec?.value as { inv?: Record<string, number>; vl?: Record<string, number> }) || {};
    const cloudDateMap: { inv: Record<string, number>; vl: Record<string, number> } = {
      inv: { ...(localDatesVal.inv || {}) },
      vl: { ...(localDatesVal.vl || {}) }
    };

    if (data.settings && typeof data.settings === 'object') {
      if (data.settings.deleted_invoices) {
        cloudTombstoneInvs = mergeTombstoneLists(cloudTombstoneInvs, data.settings.deleted_invoices).map(normalizeInvoiceNumber).filter(Boolean);
      }
      if (data.settings.deleted_vendor_bills) {
        cloudTombstoneVBs = mergeTombstoneLists(cloudTombstoneVBs, data.settings.deleted_vendor_bills);
      }
      if (data.settings.deleted_customers) {
        cloudTombstoneCusts = mergeTombstoneLists(cloudTombstoneCusts, data.settings.deleted_customers).map(normalizeCustomerName).filter(Boolean);
      }
    }
    if (Array.isArray(data.categories)) {
      const marker = data.categories.find((c: any) => String(c?.id || '').trim() === TOMBSTONE_CATEGORY_ID);
      if (marker && marker.nameEn) {
        try {
          const parsed = JSON.parse(String(marker.nameEn));
          if (Array.isArray(parsed?.inv)) {
            cloudTombstoneInvs = mergeTombstoneLists(cloudTombstoneInvs, parsed.inv).map(normalizeInvoiceNumber).filter(Boolean);
          }
          if (Array.isArray(parsed?.vb)) {
            cloudTombstoneVBs = mergeTombstoneLists(cloudTombstoneVBs, parsed.vb);
          }
          if (Array.isArray(parsed?.cust)) {
            cloudTombstoneCusts = mergeTombstoneLists(cloudTombstoneCusts, parsed.cust).map(normalizeCustomerName).filter(Boolean);
          }
        } catch {}
      }
      const datesMarker = data.categories.find((c: any) => String(c?.id || '').trim() === DATES_CATEGORY_ID);
      if (datesMarker && datesMarker.nameEn) {
        try {
          const parsedDates = JSON.parse(String(datesMarker.nameEn));
          if (parsedDates?.inv && typeof parsedDates.inv === 'object') {
            for (const [k, v] of Object.entries(parsedDates.inv)) {
              if (typeof v === 'number' && !isNaN(v)) cloudDateMap.inv[normalizeInvoiceNumber(k)] = v;
            }
          }
          if (parsedDates?.vl && typeof parsedDates.vl === 'object') {
            for (const [k, v] of Object.entries(parsedDates.vl)) {
              if (typeof v === 'number' && !isNaN(v)) cloudDateMap.vl[k] = v;
            }
          }
          await db.settings.put({ key: 'cloud_record_dates', value: cloudDateMap });
        } catch {}
      }
    }

    const mergedDelInvs = mergeTombstoneLists(Array.from(localDeletedInvSet), cloudTombstoneInvs).map(normalizeInvoiceNumber).filter(Boolean);
    const mergedDelVBs = mergeTombstoneLists(Array.from(localDeletedVBSet), cloudTombstoneVBs);
    const mergedDelCusts = mergeTombstoneLists(Array.from(localDeletedCustSet), cloudTombstoneCusts).map(normalizeCustomerName).filter(Boolean);
    const unsyncedLocalCustNames = new Set(
      (await db.customers.toArray())
        .filter((c) => c.syncedToGoogle === false)
        .map((c) => normalizeCustomerName(c.name))
        .filter(Boolean)
    );
    const deletedInvoiceSet = new Set<string>(mergedDelInvs);
    const deletedVendorBillsSet = new Set<string>(mergedDelVBs);
    const deletedCustomerSet = new Set<string>(
      mergedDelCusts.filter((n) => !unsyncedLocalCustNames.has(n))
    );

    if (mergedDelInvs.length > localDeletedInvSet.size) {
      await db.settings.put({ key: 'deleted_invoice_numbers', value: mergedDelInvs });
    }
    if (mergedDelVBs.length > localDeletedVBSet.size) {
      await db.settings.put({ key: 'deleted_vendor_bills', value: mergedDelVBs });
    }
    if (mergedDelCusts.length > localDeletedCustSet.size) {
      await db.settings.put({ key: 'deleted_customers', value: mergedDelCusts });
    }

    let needsManishCloudPush = false;

    // 1. Sync Customers from Cloud FIRST (Google Sheet Customers tab is Source of Truth)
    if (Array.isArray(data.customers)) {
      const mergedCustomers = data.customers.filter(
        (c) => c && c.name && !deletedCustomerSet.has(normalizeCustomerName(c.name))
      );

      // Heal Manish Jha (मनीष झा) balance in cloud if overwritten below real net due (e.g. ₹0 or ₹90 from a single latest bill)
      const manishCloudRow = mergedCustomers.find(
        (c) => normalizeCustomerName(c.name) === normalizeCustomerName('मनीष झा')
      );
      if (manishCloudRow && Array.isArray(data.invoices)) {
        const localAllInvs = await db.invoices.toArray();
        const localAllLeds = await db.ledger.toArray();
        const cloudLeds = Array.isArray(data.ledgers) ? data.ledgers : [];
        const netDue = computeManishJhaNetDue(
          [...data.invoices, ...localAllInvs],
          deletedInvoiceSet,
          undefined,
          [...cloudLeds, ...localAllLeds]
        );
        const cloudBal = Number(manishCloudRow.currentBalance) || 0;
        const hasPendingLocalManishCredit = localAllLeds.some(
          (l) =>
            l.type === 'CREDIT' &&
            l.syncedToGoogle === false &&
            normalizeCustomerName(resolveCustomerAlias(l.customerName, new Set(['मनीष झा']))) ===
              normalizeCustomerName('मनीष झा')
        );
        if (netDue > 0 && cloudBal < netDue && !hasPendingLocalManishCredit) {
          manishCloudRow.currentBalance = netDue;
          manishCloudRow.riskLevel = calculateRiskLevel(netDue, Number(manishCloudRow.creditLimit) || 2000);
          needsManishCloudPush = true;
          await db.settings.put({ key: 'manish_jha_cloud_repaired_v2', value: true });
        }
      }
      const mergedCustByNorm = new Map<string, any>();
      const seenCustMobiles = new Set<string>();
      for (const mc of mergedCustomers) {
        if (!mc?.name) continue;
        mergedCustByNorm.set(normalizeCustomerName(mc.name), mc);
        const m = normalizeMobileDigits(mc.mobile);
        if (/^[6-9]\d{9}$/.test(m)) seenCustMobiles.add(m);
      }

      // Only backfill brand-new (post-Nov-30) non-deleted customers if Customers tab hasn't caught up yet;
      // accumulate dueAmount across all their non-deleted invoices instead of taking only the first!
      const knownMergedSet = new Set(mergedCustomers.map((c) => String(c.name).trim()).filter(Boolean));
      const backfilledByNorm = new Map<string, any>();
      if (Array.isArray(data.invoices)) {
        for (const inv of data.invoices) {
          const invNum = inv.invoiceNumber ? normalizeInvoiceNumber(inv.invoiceNumber) : '';
          if (invNum && (deletedInvoiceSet.has(invNum) || invNum.startsWith('INV-') || (mergedCustomers.length > 0 && isHistoricalPastInvoice(invNum)))) continue;
          if (inv.customerName && !inv.customerName.includes('Walk-in') && !inv.customerName.includes('नकद')) {
            const canonical = resolveCustomerAlias(inv.customerName, knownMergedSet);
            const k = normalizeCustomerName(canonical);
            const mob = normalizeMobileDigits(inv.customerMobile);
            if (deletedCustomerSet.has(k)) continue;
            if (mergedCustByNorm.has(k)) continue;
            if (/^[6-9]\d{9}$/.test(mob) && seenCustMobiles.has(mob)) continue;
            const existingBackfill = backfilledByNorm.get(k);
            if (existingBackfill) {
              existingBackfill.currentBalance = Number((existingBackfill.currentBalance + (Number(inv.dueAmount) || 0)).toFixed(2));
            } else {
              if (/^[6-9]\d{9}$/.test(mob)) seenCustMobiles.add(mob);
              const row = {
                name: canonical,
                mobile: inv.customerMobile || '0000000000',
                currentBalance: Number(inv.dueAmount) || 0,
                creditLimit: 2000,
                riskLevel: 'safe',
                address: 'दुकान ग्राहक'
              };
              backfilledByNorm.set(k, row);
              mergedCustomers.push(row);
              mergedCustByNorm.set(k, row);
            }
          }
        }
      }

      if (Array.isArray(data.ledgers)) {
        for (const led of data.ledgers) {
          const ledInvNum = led.invoiceNumber ? normalizeInvoiceNumber(led.invoiceNumber) : '';
          if (ledInvNum && (deletedInvoiceSet.has(ledInvNum) || ledInvNum.startsWith('INV-'))) continue;
          if (mergedCustomers.length > 0 && (!ledInvNum || isHistoricalPastInvoice(ledInvNum))) continue;
          if (led.customerName && !led.customerName.includes('Walk-in') && !led.customerName.includes('नकद')) {
            const canonical = resolveCustomerAlias(led.customerName, knownMergedSet);
            const k = normalizeCustomerName(canonical);
            if (deletedCustomerSet.has(k)) continue;
            if (!mergedCustByNorm.has(k)) {
              const row = {
                name: canonical,
                mobile: '0000000000',
                currentBalance: Number(led.runningBalance) || Number(led.amount) || 0,
                creditLimit: 2000,
                riskLevel: 'safe',
                address: 'दुकान ग्राहक'
              };
              mergedCustomers.push(row);
              mergedCustByNorm.set(k, row);
            }
          }
        }
      }

      updatedCustomersCount = await reconcileCustomers(
        db.customers,
        mergedCustomers
      );
    }

    // Populate lookup maps for fast customer linking
    const allLocalCust = await db.customers.toArray();
    const customerMapByName = new Map<string, Customer>();
    const customerMapByMobile = new Map<string, Customer>();
    const knownCustomerNames = new Set<string>();
    allLocalCust.forEach(c => {
      if (c.id) {
        if (c.name) {
          customerMapByName.set(c.name.trim().toLowerCase(), c);
          knownCustomerNames.add(c.name.trim());
        }
        const mobRaw = String(c.mobile || '').trim();
        if (mobRaw && mobRaw !== '0000000000' && mobRaw !== '-') customerMapByMobile.set(mobRaw, c);
      }
    });

    // 2. Sync Invoices from Cloud into Local IndexedDB (Deduplicated & Customer-Linked)
    const allLocalInvoices = await db.invoices.toArray();

    // Auto-prune any local duplicate invoices by invoiceNumber (keep latest ID, delete older duplicate IDs)
    const localInvoicesByNum = new Map<string, Invoice[]>();
    for (const inv of allLocalInvoices) {
      if (inv.invoiceNumber) {
        const n = normalizeInvoiceNumber(inv.invoiceNumber);
        const arr = localInvoicesByNum.get(n) || [];
        arr.push(inv);
        localInvoicesByNum.set(n, arr);
      }
    }
    for (const [, list] of localInvoicesByNum.entries()) {
      if (list.length > 1) {
        list.sort((a, b) => (b.id || 0) - (a.id || 0));
        for (let i = 1; i < list.length; i++) {
          if (list[i].id) {
            await db.invoices.delete(list[i].id!);
          }
        }
      }
    }

    if (Array.isArray(data.invoices) && data.invoices.length > 0) {
      // Deduplicate cloud invoices by invoiceNumber (keep latest)
      const cleanCloudInvoices: any[] = [];
      const cloudInvNums = new Set<string>();
      for (let i = data.invoices.length - 1; i >= 0; i--) {
        const inv = data.invoices[i];
        if (inv && inv.invoiceNumber) {
          const num = String(inv.invoiceNumber).trim();
          const normNum = normalizeInvoiceNumber(num);
          if (!cloudInvNums.has(normNum)) {
            cloudInvNums.add(normNum);
            cleanCloudInvoices.push(inv);
          }
        }
      }
      cleanCloudInvoices.reverse();

      for (const cloudInv of cleanCloudInvoices) {
        const invNum = String(cloudInv.invoiceNumber).trim();
        const normInvNum = normalizeInvoiceNumber(invNum);
        const exists = allLocalInvoices.find(i => (i.invoiceNumber && normalizeInvoiceNumber(i.invoiceNumber) === normInvNum));

        // 1. If invoice was deleted, do not re-add, and delete locally if still present
        if (deletedInvoiceSet.has(normInvNum)) {
          if (exists && exists.id) {
            await db.invoices.delete(exists.id);
          }
          continue;
        }

        const rawDate = cloudInv.dateStr || cloudInv.createdAt;
        const parsedCreatedAt = fixSwappedDecemberTimestamp(parseDateCell(rawDate), Boolean(cloudInv.dateStr));
        const isCloudFallbackDate = Boolean(data.timestamp && Math.abs(parsedCreatedAt - data.timestamp) < 60000);
        const exactHistTs = getExactHistoricalInvoiceTimestamp(invNum);
        const mappedInvTs = cloudDateMap.inv?.[normInvNum];
        const isPastInvoice = isHistoricalPastInvoice(invNum);
        const existingFixedCreatedAt = exists?.createdAt ? fixSwappedDecemberTimestamp(exists.createdAt) : undefined;
        const safeCreatedAt = exactHistTs !== undefined
          ? exactHistTs
          : cloudInv.dateStr
            ? parsedCreatedAt
            : mappedInvTs !== undefined
              ? mappedInvTs
              : (isCloudFallbackDate && isPastInvoice)
                ? (existingFixedCreatedAt || new Date(2026, 10, 27, 21, 0, 0).getTime())
                : (!isCloudFallbackDate ? parsedCreatedAt : (existingFixedCreatedAt || parsedCreatedAt));

        // Only auto-create brand-new non-deleted customers if Customers tab hasn't synced yet
        const cMob = cloudInv.customerMobile ? String(cloudInv.customerMobile).trim() : '';
        const normMob = normalizeMobileDigits(cMob);
        const cName = cloudInv.customerName ? normalizeCustomerName(cloudInv.customerName) : '';
        const hasValidMob = /^[6-9]\d{9}$/.test(normMob);
        const matchedByMob = hasValidMob
          ? (customerMapByMobile.get(cMob) || customerMapByMobile.get(normMob))
          : undefined;
        if (
          cName &&
          !customerMapByName.has(cName) &&
          !matchedByMob &&
          !deletedCustomerSet.has(cName) &&
          !isPastInvoice &&
          !normInvNum.startsWith('INV-') &&
          !cName.includes('walk-in') &&
          !cName.includes('नकद')
        ) {
          const newCust: Omit<Customer, 'id'> = {
            name: cloudInv.customerName.trim(),
            mobile: cMob || '0000000000',
            address: 'दुकान ग्राहक',
            creditLimit: 2000,
            currentBalance: Number(cloudInv.dueAmount) || 0,
            riskLevel: 'safe',
            createdAt: safeCreatedAt,
            updatedAt: Date.now()
          };
          const newId = await db.customers.add(newCust as any);
          const created = { ...newCust, id: newId as number };
          customerMapByName.set(cName, created);
          if (hasValidMob) customerMapByMobile.set(normMob, created);
        }

        const matchedCust = matchedByMob || (cName && customerMapByName.get(cName));
        const resolvedCustomerId = matchedCust?.id || cloudInv.customerId || undefined;

        // Parse items cleanly from JSON array or itemsSummary string
        let items: InvoiceItem[] = [];
        if (Array.isArray(cloudInv.items) && cloudInv.items.length > 0) {
          items = cloudInv.items;
        } else if (cloudInv.itemsSummary) {
          items = parseItemsSummary(cloudInv.itemsSummary, cloudInv.grandTotal);
        } else {
          items = [
            {
              itemId: 0,
              nameEn: 'General Kirana Items',
              nameHi: 'दुकान का राशन',
              unit: 'PIECE' as const,
              quantity: 1,
              unitPrice: cloudInv.grandTotal || 0,
              total: cloudInv.grandTotal || 0
            }
          ];
        }

        const resolvedInvCustName = cloudInv.customerName
          ? resolveCustomerAlias(cloudInv.customerName, knownCustomerNames)
          : 'नकद ग्राहक';

        if (!exists) {
          const newInvoiceData = {
            invoiceNumber: invNum,
            customerId: resolvedCustomerId,
            customerName: resolvedInvCustName || 'नकद ग्राहक',
            customerMobile: cloudInv.customerMobile || '',
            items: items,
            subtotal: cloudInv.subtotal || cloudInv.grandTotal,
            discount: cloudInv.discount || 0,
            grandTotal: cloudInv.grandTotal,
            paidAmount: cloudInv.paidAmount,
            dueAmount: cloudInv.dueAmount,
            paymentMethod: cloudInv.paymentMethod || 'CASH',
            syncedToGoogle: true,
            createdAt: safeCreatedAt
          };
          const newId = await db.invoices.add(newInvoiceData as any);
          allLocalInvoices.push({
            id: newId,
            ...newInvoiceData
          });
          newInvoicesCount++;
        } else if (exists && exists.id) {
          const updates: any = {};
          if (resolvedCustomerId && exists.customerId !== resolvedCustomerId) {
            updates.customerId = resolvedCustomerId;
            exists.customerId = resolvedCustomerId;
          }
          if ((!exists.items || exists.items.length <= 1) && items.length > 0) {
            updates.items = items;
            exists.items = items;
          }
          if (exists.paidAmount !== cloudInv.paidAmount) updates.paidAmount = cloudInv.paidAmount;
          if (exists.dueAmount !== cloudInv.dueAmount) updates.dueAmount = cloudInv.dueAmount;
          if (exists.grandTotal !== cloudInv.grandTotal) updates.grandTotal = cloudInv.grandTotal;
          if (exists.discount !== cloudInv.discount) updates.discount = cloudInv.discount || 0;
          if (exists.customerName !== resolvedInvCustName) updates.customerName = resolvedInvCustName || exists.customerName;
          if (cloudInv.customerMobile && exists.customerMobile !== cloudInv.customerMobile) updates.customerMobile = cloudInv.customerMobile;
          if (exists.createdAt && isCloudFallbackDate && exactHistTs === undefined && mappedInvTs === undefined) {
            // Keep existing local createdAt to prevent fake today sales!
          } else if (exists.createdAt !== safeCreatedAt) {
            updates.createdAt = safeCreatedAt;
            exists.createdAt = safeCreatedAt;
          }

          if (Object.keys(updates).length > 0) {
            await db.invoices.update(exists.id, updates);
          }
        }
      }

    }

    // If an invoice was explicitly deleted by user or is a demo sample invoice, delete it locally
    for (const localInv of allLocalInvoices) {
      if (!localInv.id) continue;
      const isSampleInvoice = localInv.invoiceNumber && localInv.invoiceNumber.startsWith('INV-');
      const isTombstoned = Boolean(localInv.invoiceNumber && deletedInvoiceSet.has(normalizeInvoiceNumber(localInv.invoiceNumber)));

      if (isSampleInvoice || isTombstoned) {
        await db.invoices.delete(localInv.id);
      }
    }

    // 3. Sync Ledger from Cloud (Deduplicated, Linked to Customer & Invoices)
    if (Array.isArray(data.ledgers) && data.ledgers.length > 0) {
      const allLocalLedgers = await db.ledger.toArray();

      // Auto-prune local ledgers belonging to deleted/sample invoices, deleted customers, + duplicate DEBIT ledgers
      const localLedgersByInv = new Map<string, LedgerEntry[]>();
      for (const led of allLocalLedgers) {
        const invN = led.invoiceNumber ? normalizeInvoiceNumber(led.invoiceNumber) : '';
        const ledCustName = normalizeCustomerName(resolveCustomerAlias(led.customerName, knownCustomerNames));
        if (
          led.id &&
          ((invN && (invN.startsWith('INV-') || deletedInvoiceSet.has(invN))) ||
            (ledCustName && deletedCustomerSet.has(ledCustName)))
        ) {
          await db.ledger.delete(led.id);
          continue;
        }
        if (led.invoiceNumber && led.type === 'DEBIT') {
          const n = invN;
          const arr = localLedgersByInv.get(n) || [];
          arr.push(led);
          localLedgersByInv.set(n, arr);
        }
      }
      for (const [, list] of localLedgersByInv.entries()) {
        if (list.length > 1) {
          list.sort((a, b) => (b.id || 0) - (a.id || 0));
          for (let i = 1; i < list.length; i++) {
            if (list[i].id) {
              await db.ledger.delete(list[i].id!);
            }
          }
        }
      }

      const cleanLedgers: any[] = [];
      const seenLedKeys = new Set<string>();
      const claimedLedgerIds = new Set<number>();

      for (let j = data.ledgers.length - 1; j >= 0; j--) {
        const l = data.ledgers[j];
        if (l && l.customerName) {
          const rawTs = parseDateCell(l.dateStr || l.createdAt);
          const isFallback = Boolean(!l.dateStr && data.timestamp && Math.abs(rawTs - data.timestamp) < 120000);
          const lTs = isFallback
            ? (getLegacyManishCreditTimestamp({ ...l, syncedToGoogle: true }) || 0)
            : fixSwappedDecemberTimestamp(rawTs, Boolean(l.dateStr));
          const lKey = getCustomerLedgerDedupKey({ ...l, createdAt: lTs }, knownCustomerNames, true);
          if (!seenLedKeys.has(lKey)) {
            seenLedKeys.add(lKey);
            cleanLedgers.push(l);
          }
        }
      }
      cleanLedgers.reverse();

      for (const cloudLed of cleanLedgers) {
        const cleanInvNum = cloudLed.invoiceNumber ? String(cloudLed.invoiceNumber).trim() : '';
        const normCleanInv = cleanInvNum ? normalizeInvoiceNumber(cleanInvNum) : '';
        const canonicalCustName = cloudLed.customerName ? resolveCustomerAlias(cloudLed.customerName, knownCustomerNames) : '';
        const cName = canonicalCustName ? normalizeCustomerName(canonicalCustName) : '';

        // Skip ledger entries for sample INV- rows, deleted invoices, or deleted customers
        if (normCleanInv && (normCleanInv.startsWith('INV-') || deletedInvoiceSet.has(normCleanInv))) {
          continue;
        }
        if (cName && deletedCustomerSet.has(cName)) {
          continue;
        }

        const matchedInv = cleanInvNum
          ? allLocalInvoices.find(i => (i.invoiceNumber && normalizeInvoiceNumber(i.invoiceNumber) === normCleanInv))
          : undefined;
        const debitRec = reconcileDebitLedgerWithInvoice(cloudLed, matchedInv);
        if (!debitRec.keep) {
          for (const stale of allLocalLedgers) {
            if (
              stale.id &&
              stale.type === 'DEBIT' &&
              stale.invoiceNumber &&
              normalizeInvoiceNumber(stale.invoiceNumber) === normCleanInv
            ) {
              await db.ledger.delete(stale.id);
            }
          }
          continue;
        }
        const effectiveLedAmount = debitRec.amount;
        const exactHistLedTs = cleanInvNum ? getExactHistoricalInvoiceTimestamp(cleanInvNum) : undefined;
        const mappedLedInvTs = cleanInvNum ? cloudDateMap.inv?.[normCleanInv] : undefined;
        const rawLedDate = cloudLed.dateStr || cloudLed.createdAt;
        const rawParsedLedTs = parseDateCell(rawLedDate);
        const isLedFallbackDate = Boolean(
          !cloudLed.dateStr &&
          data.timestamp &&
          Math.abs(rawParsedLedTs - data.timestamp) < 120000
        );
        const legacyCreditTs = getLegacyManishCreditTimestamp({
          ...cloudLed,
          customerName: canonicalCustName || cloudLed.customerName,
          syncedToGoogle: true
        });
        const parsedRawLedTs = fixSwappedDecemberTimestamp(rawParsedLedTs, Boolean(cloudLed.dateStr));
        const parsedCreatedAt = exactHistLedTs !== undefined
          ? exactHistLedTs
          : legacyCreditTs !== undefined
            ? legacyCreditTs
            : mappedLedInvTs !== undefined
              ? mappedLedInvTs
              : (matchedInv?.createdAt || parsedRawLedTs);

        // Only auto-create brand-new non-deleted customers if Customers tab has not synced yet
        if (
          cName &&
          !deletedCustomerSet.has(cName) &&
          !(Array.isArray(data.customers) && data.customers.length > 0 && (!cleanInvNum || isHistoricalPastInvoice(cleanInvNum))) &&
          !cName.includes('walk-in') &&
          !cName.includes('नकद')
        ) {
          const rawCName = cloudLed.customerName.trim();
          if (!customerMapByName.has(cName)) {
            const newCust: Omit<Customer, 'id'> = {
              name: rawCName,
              mobile: '0000000000',
              address: 'दुकान ग्राहक',
              creditLimit: 2000,
              currentBalance: Number(cloudLed.runningBalance) || Number(cloudLed.amount) || 0,
              riskLevel: 'safe',
              createdAt: parsedCreatedAt,
              updatedAt: Date.now()
            };
            const newId = await db.customers.add(newCust as any);
            const created = { ...newCust, id: newId as number };
            customerMapByName.set(cName, created);
          }
        }

        const matchedCust = cName ? customerMapByName.get(cName) : undefined;
        const resolvedCustomerId = matchedCust?.id || 0;

        const billId = matchedInv?.id;
        // Never treat CREDIT payment descriptions as purchased items
        const ledgerItems = cloudLed.type === 'DEBIT'
          ? (matchedInv?.items && matchedInv.items.length > 0
              ? matchedInv.items
              : (cloudLed.description ? parseItemsSummary(cloudLed.description, effectiveLedAmount) : undefined))
          : undefined;
        const ledgerItemsSummary = cloudLed.type === 'DEBIT'
          ? (matchedInv?.itemsSummary || (ledgerItems ? ledgerItems.map(it => `${it.nameHi || it.nameEn} (${it.quantity} ${it.unit})`).join(', ') : ''))
          : '';

        const matchUnclaimedBase = (l: LedgerEntry) => {
          if (l.id && claimedLedgerIds.has(l.id)) return false;
          if (normalizeCustomerName(resolveCustomerAlias(l.customerName, knownCustomerNames)) !== cName) return false;
          if (l.type !== cloudLed.type) return false;
          if (cleanInvNum) {
            return normalizeInvoiceNumber(l.invoiceNumber) === normCleanInv;
          }
          if (Number(l.amount) !== effectiveLedAmount) return false;
          return String(l.description || '').trim() === String(cloudLed.description || '').trim();
        };

        // Prefer exact timestamp match when cloud date is reliable; fall back to any unclaimed identical fallback row
        // so Apps Script Date.now() fallback never inserts a new duplicate copy every 2 minutes!
        const existing =
          allLocalLedgers.find((l) => {
            if (!matchUnclaimedBase(l)) return false;
            if (cleanInvNum || isLedFallbackDate || legacyCreditTs !== undefined) return true;
            return Math.abs((Number(l.createdAt) || 0) - parsedCreatedAt) < 120000;
          }) ||
          (
            !cleanInvNum
              ? allLocalLedgers.find((l) => matchUnclaimedBase(l) && l.syncedToGoogle)
              : undefined
          );

        if (!existing) {
          const newEntry: LedgerEntry = {
            customerId: resolvedCustomerId,
            customerName: canonicalCustName || cloudLed.customerName,
            type: cloudLed.type,
            amount: effectiveLedAmount,
            paymentMode: cloudLed.paymentMode,
            invoiceNumber: cleanInvNum || undefined,
            billId: billId,
            items: ledgerItems,
            itemsSummary: ledgerItemsSummary || undefined,
            description: cloudLed.description || '',
            runningBalance: Number(cloudLed.runningBalance) || 0,
            syncedToGoogle: true,
            createdAt: parsedCreatedAt
          };
          const newId = await db.ledger.add(newEntry);
          claimedLedgerIds.add(newId as number);
          allLocalLedgers.push({ ...newEntry, id: newId });
          newLedgersCount++;
        } else if (existing && existing.id) {
          claimedLedgerIds.add(existing.id);
          const updates: any = {};
          if (Number(existing.amount) !== effectiveLedAmount) {
            updates.amount = effectiveLedAmount;
            existing.amount = effectiveLedAmount;
          }
          if (legacyCreditTs !== undefined && existing.createdAt !== legacyCreditTs) {
            updates.createdAt = legacyCreditTs;
            existing.createdAt = legacyCreditTs;
          } else if (!isLedFallbackDate && exactHistLedTs === undefined && mappedLedInvTs === undefined && existing.createdAt !== parsedCreatedAt && !matchedInv) {
            updates.createdAt = parsedCreatedAt;
            existing.createdAt = parsedCreatedAt;
          } else if ((exactHistLedTs !== undefined || mappedLedInvTs !== undefined || matchedInv?.createdAt) && existing.createdAt !== parsedCreatedAt) {
            updates.createdAt = parsedCreatedAt;
            existing.createdAt = parsedCreatedAt;
          }
          if ((!existing.customerId || existing.customerId === 0) && resolvedCustomerId > 0) {
            updates.customerId = resolvedCustomerId;
          }
          if (!existing.billId && billId) {
            updates.billId = billId;
          }
          if (cloudLed.type === 'CREDIT') {
            if ((existing.items && existing.items.length > 0) || existing.itemsSummary) {
              updates.items = undefined;
              updates.itemsSummary = undefined;
            }
          } else {
            if ((!existing.items || existing.items.length === 0) && ledgerItems && ledgerItems.length > 0) {
              updates.items = ledgerItems;
            }
            if (!existing.itemsSummary && ledgerItemsSummary) {
              updates.itemsSummary = ledgerItemsSummary;
            }
          }
          if (Object.keys(updates).length > 0) {
            await db.ledger.update(existing.id, updates);
          }
        }
      }

      // Prune any excess local syncedToGoogle duplicates not backed by a distinct row in Google Sheets
      for (const localLed of allLocalLedgers) {
        if (localLed.id && localLed.syncedToGoogle && !claimedLedgerIds.has(localLed.id)) {
          await db.ledger.delete(localLed.id);
        }
      }
    }

    // D. Sync Inventory Items & Stock from Cloud (Google Sheet is Source of Truth)
    if (Array.isArray(data.items)) {
      const allLocalItems = await db.items.toArray();
      const cloudItemKeys = new Set<string>();

      for (const cloudItem of data.items) {
        if (!cloudItem.nameHi && !cloudItem.nameEn) continue;
        const nameHiTrim = String(cloudItem.nameHi || '').trim();
        const nameEnTrim = String(cloudItem.nameEn || '').trim();
        const barcodeTrim = String(cloudItem.barcode || '').trim();

        if (barcodeTrim) cloudItemKeys.add(`bc:${barcodeTrim}`);
        if (nameHiTrim) cloudItemKeys.add(`hi:${nameHiTrim.toLowerCase()}`);
        if (nameEnTrim) cloudItemKeys.add(`en:${nameEnTrim.toLowerCase()}`);

        let existing = barcodeTrim
          ? allLocalItems.find(it => it.barcode && it.barcode.trim() === barcodeTrim)
          : null;

        if (!existing && nameHiTrim) {
          existing = allLocalItems.find(it => it.nameHi && it.nameHi.trim().toLowerCase() === nameHiTrim.toLowerCase());
        }
        if (!existing && nameEnTrim) {
          existing = allLocalItems.find(it => it.nameEn && it.nameEn.trim().toLowerCase() === nameEnTrim.toLowerCase());
        }
        if (!existing && (nameHiTrim || nameEnTrim)) {
          existing = allLocalItems.find(it =>
            (nameHiTrim && (it.nameHi?.trim().toLowerCase() === nameHiTrim.toLowerCase() || it.nameEn?.trim().toLowerCase() === nameHiTrim.toLowerCase())) ||
            (nameEnTrim && (it.nameEn?.trim().toLowerCase() === nameEnTrim.toLowerCase() || it.nameHi?.trim().toLowerCase() === nameEnTrim.toLowerCase()))
          );
        }

        if (existing && existing.id) {
          const isLocallyFresh = existing.updatedAt && (Date.now() - existing.updatedAt < 10000);
          const effectiveStock = (isLocallyFresh && existing.stockQty !== undefined)
            ? existing.stockQty
            : (cloudItem.stockQty !== undefined ? cloudItem.stockQty : existing.stockQty);

          await db.items.update(existing.id, {
            nameHi: nameHiTrim || existing.nameHi,
            nameEn: nameEnTrim || existing.nameEn,
            salePrice: cloudItem.salePrice !== undefined ? cloudItem.salePrice : existing.salePrice,
            costPrice: cloudItem.costPrice !== undefined ? cloudItem.costPrice : existing.costPrice,
            stockQty: effectiveStock,
            unit: cloudItem.unit || existing.unit,
            category: cloudItem.category || existing.category,
            lowStockThreshold: cloudItem.lowStockThreshold || existing.lowStockThreshold,
            barcode: barcodeTrim || existing.barcode,
            bulkDiscountThreshold: cloudItem.bulkDiscountThreshold ?? existing.bulkDiscountThreshold,
            bulkDiscountRate: cloudItem.bulkDiscountRate ?? existing.bulkDiscountRate,
            isComplementary: cloudItem.isComplementary ?? existing.isComplementary,
            updatedAt: isLocallyFresh ? existing.updatedAt : Date.now()
          });
          updatedItemsCount++;
        } else {
          const newItem = {
            nameHi: nameHiTrim || nameEnTrim,
            nameEn: nameEnTrim || nameHiTrim,
            category: cloudItem.category || 'other',
            unit: cloudItem.unit || 'PIECE',
            salePrice: cloudItem.salePrice || 0,
            costPrice: cloudItem.costPrice || 0,
            stockQty: cloudItem.stockQty || 0,
            lowStockThreshold: cloudItem.lowStockThreshold || 5,
            barcode: barcodeTrim,
            bulkDiscountThreshold: cloudItem.bulkDiscountThreshold,
            bulkDiscountRate: cloudItem.bulkDiscountRate,
            isComplementary: Boolean(cloudItem.isComplementary),
            createdAt: Date.now(),
            updatedAt: Date.now()
          };
          const newId = await db.items.add(newItem as any);
          allLocalItems.push({ ...newItem, id: newId } as any);
          updatedItemsCount++;
        }
      }

      // Remove local items that were deleted from Google Sheet
      const nowItemTs = Date.now();
      for (const localItem of allLocalItems) {
        if (!localItem.id) continue;
        if (localItem.updatedAt && (nowItemTs - localItem.updatedAt < 10000)) continue;
        const bc = localItem.barcode ? `bc:${localItem.barcode.trim()}` : '';
        const hi = localItem.nameHi ? `hi:${localItem.nameHi.trim().toLowerCase()}` : '';
        const en = localItem.nameEn ? `en:${localItem.nameEn.trim().toLowerCase()}` : '';

        const inCloud = (bc && cloudItemKeys.has(bc)) || (hi && cloudItemKeys.has(hi)) || (en && cloudItemKeys.has(en));
        if (!inCloud) {
          await db.items.delete(localItem.id);
        }
      }
    }

    // E. Sync Vendors from Cloud (Google Sheet is Source of Truth)
    if (Array.isArray(data.vendors)) {
      updatedVendorsCount = await reconcileVendors(
        db.vendors,
        data.vendors,
        async (localV) => {
          if (localV.name) {
            await db.vendorLedger.where('vendorName').equals(localV.name).delete().catch(() => {});
          }
        }
      );
    }

    // F. Sync VendorLedger from Cloud (Deduplicated & Tombstone-Protected)
    if (Array.isArray(data.vendorLedgers)) {
      const rawLocalVL = await db.vendorLedger.toArray();

      // Auto-prune any local tombstoned or duplicate vendor ledger entries using composite key
      const localVLByKey = new Map<string, VendorLedgerEntry[]>();
      for (const vl of rawLocalVL) {
        if (!vl.id) continue;
        if (getVendorBillTombstoneKeys(vl).some((k) => deletedVendorBillsSet.has(k))) {
          await db.vendorLedger.delete(vl.id);
          continue;
        }
        const k = getVendorLedgerDedupKey(vl);
        const arr = localVLByKey.get(k) || [];
        arr.push(vl);
        localVLByKey.set(k, arr);
      }

      const allLocalVL: VendorLedgerEntry[] = [];
      for (const [, list] of localVLByKey.entries()) {
        if (list.length > 1) {
          list.sort((a, b) => (a.createdAt || Number.MAX_SAFE_INTEGER) - (b.createdAt || Number.MAX_SAFE_INTEGER) || (a.id || 0) - (b.id || 0));
          for (let i = 1; i < list.length; i++) {
            if (list[i].id) {
              await db.vendorLedger.delete(list[i].id!);
            }
          }
        }
        if (list[0]) allLocalVL.push(list[0]);
      }

      const allLocalVendors = await db.vendors.toArray();
      const cleanVL: any[] = [];
      const seenVLKeys = new Set<string>();

      for (let k = data.vendorLedgers.length - 1; k >= 0; k--) {
        const vl = data.vendorLedgers[k];
        if (vl && vl.vendorName) {
          const kKey = getVendorLedgerDedupKey(vl);
          if (!seenVLKeys.has(kKey)) {
            seenVLKeys.add(kKey);
            cleanVL.push(vl);
          }
        }
      }
      cleanVL.reverse();

      const preDecFallback = Date.parse('2026-11-30T12:00:00+05:30');

      for (const cloudVL of cleanVL) {
        if (getVendorBillTombstoneKeys(cloudVL).some((k) => deletedVendorBillsSet.has(k))) {
          continue;
        }

        const cloudVLKey = getVendorLedgerDedupKey(cloudVL);
        const rawVLDate = cloudVL.dateStr || cloudVL.createdAt;
        const parsedVLCreatedAt = parseDateCell(rawVLDate);
        const isVLFallback = Boolean(data.timestamp && Math.abs(parsedVLCreatedAt - data.timestamp) < 60000);
        const mappedVLTs = cloudDateMap.vl?.[cloudVLKey];

        const existing = allLocalVL.find((l) => getVendorLedgerDedupKey(l) === cloudVLKey);

        const safeVLCreatedAt = cloudVL.dateStr
          ? parsedVLCreatedAt
          : mappedVLTs !== undefined
            ? mappedVLTs
            : isVLFallback
              ? (existing?.createdAt && existing.createdAt < Date.parse('2026-12-01T00:00:00+05:30')
                  ? existing.createdAt
                  : preDecFallback)
              : parsedVLCreatedAt;

        const matchedVendor = allLocalVendors.find(v =>
          matchesVendorLedgerEntry(v, { vendorId: 0, vendorName: cloudVL.vendorName })
        );

        if (!existing) {
          const newVLEntry = {
            vendorId: matchedVendor?.id || 0,
            vendorName: cloudVL.vendorName,
            type: cloudVL.type,
            amount: Number(cloudVL.amount) || 0,
            paidAmount: Number(cloudVL.paidAmount) || 0,
            dueAmount: Number(cloudVL.dueAmount) || 0,
            billNumber: cloudVL.billNumber,
            description: cloudVL.description || '',
            runningBalance: Number(cloudVL.runningBalance) || 0,
            syncedToGoogle: true,
            createdAt: safeVLCreatedAt
          };
          const newId = await db.vendorLedger.add(newVLEntry);
          allLocalVL.push({ ...newVLEntry, id: newId });
        } else if (existing.id) {
          const updates: Partial<VendorLedgerEntry> = {};
          if ((!existing.vendorId || existing.vendorId === 0) && matchedVendor?.id) {
            updates.vendorId = matchedVendor.id;
          }
          if (mappedVLTs !== undefined && existing.createdAt !== mappedVLTs) {
            updates.createdAt = mappedVLTs;
          } else if (cloudVL.dateStr && !isVLFallback && existing.createdAt !== parsedVLCreatedAt) {
            updates.createdAt = parsedVLCreatedAt;
          } else if (isVLFallback && (!existing.createdAt || existing.createdAt >= Date.parse('2026-12-01T00:00:00+05:30')) && existing.createdAt !== safeVLCreatedAt) {
            updates.createdAt = safeVLCreatedAt;
          }
          if (Object.keys(updates).length > 0) {
            await db.vendorLedger.update(existing.id, updates);
          }
        }
      }

      if (cleanVL.length === 0 && (!Array.isArray(data.vendors) || data.vendors.length === 0)) {
        for (const localVL of allLocalVL) {
          if (localVL.id && localVL.syncedToGoogle) {
            await db.vendorLedger.delete(localVL.id);
          }
        }
      }
    }

    // 8. Sync Categories from Cloud into local custom_categories + Auto-discover from Items
    const defaultCatIds = new Set(DEFAULT_CATEGORIES.map(c => c.id));
    const currentCatRec = await db.settings.get('custom_categories');
    const existingList: ProductCategory[] = currentCatRec?.value || [];
    const catMap = new Map<string, ProductCategory>();
    for (const ec of existingList) {
      if (ec && ec.id && !String(ec.id).startsWith('__DEN_')) catMap.set(ec.id, ec);
    }

    if (Array.isArray(data.categories)) {
      const defaultCatById = new Map(DEFAULT_CATEGORIES.map(c => [c.id, c]));
      for (const cat of data.categories) {
        const id = String(cat.id || '').trim();
        const nameHi = String(cat.nameHi || '').trim();
        const nameEn = String(cat.nameEn || '').trim();
        if (!id && !nameHi) continue;
        if (id.startsWith('__DEN_')) continue;
        const builtin = defaultCatById.get(id);
        if (builtin && nameHi === builtin.nameHi && nameEn === builtin.nameEn) continue;
        const catId = id || createCategorySlug(nameHi);
        catMap.set(catId, {
          id: catId,
          nameHi: nameHi || nameEn,
          nameEn: nameEn || nameHi,
          isDefault: Boolean(builtin)
        });
      }
    }

    // Auto-discover custom categories from cloud items (works even if Categories tab hasn't synced yet)
    if (Array.isArray(data.items)) {
      for (const item of data.items) {
        const catId = String(item.category || '').trim();
        if (catId && !defaultCatIds.has(catId) && !catMap.has(catId)) {
          const known = KNOWN_CATEGORY_LABELS[catId];
          if (known) {
            catMap.set(catId, {
              id: catId,
              nameHi: known.nameHi,
              nameEn: known.nameEn,
              isDefault: false
            });
          } else if (catId.startsWith('cat_')) {
            const raw = catId.replace(/^cat_/, '').replace(/_\d+$/, '').replace(/_/g, ' ');
            const label = raw.charAt(0).toUpperCase() + raw.slice(1);
            catMap.set(catId, {
              id: catId,
              nameHi: label,
              nameEn: label,
              isDefault: false
            });
          }
        }
      }
    }

    const mergedCategories = Array.from(catMap.values());
    if (mergedCategories.length > 0 || (Array.isArray(data.categories) && data.categories.length === 0)) {
      await db.settings.put({
        key: 'custom_categories',
        value: mergedCategories
      });
    }

    // 9. Sync Settings from Cloud into local shop_settings
    if (data.settings && typeof data.settings === 'object') {
      const currentRec = await db.settings.get('shop_settings');
      const currentSettings: ShopSettings = currentRec?.value || initialSettings;
      const cloudSettings = data.settings;
      let settingsChanged = false;
      const updatedSettings = { ...currentSettings };

      const stringFields: (keyof ShopSettings)[] = [
        'shopName', 'shopNameHi', 'ownerName', 'mobile', 'email',
        'address', 'placeOfSupply', 'gstin', 'upiId', 'tagline', 'thermalPaperWidth'
      ];

      for (const field of stringFields) {
        if (cloudSettings[field] && typeof cloudSettings[field] === 'string' && cloudSettings[field].trim()) {
          const cloudVal = cloudSettings[field].trim();
          if (updatedSettings[field] !== cloudVal) {
            (updatedSettings as any)[field] = cloudVal;
            settingsChanged = true;
          }
        }
      }

      if (cloudSettings.defaultCreditLimit) {
        const limitNum = Number(cloudSettings.defaultCreditLimit);
        if (!isNaN(limitNum) && limitNum > 0 && updatedSettings.defaultCreditLimit !== limitNum) {
          updatedSettings.defaultCreditLimit = limitNum;
          settingsChanged = true;
        }
      }

      if (settingsChanged) {
        await db.settings.put({
          key: 'shop_settings',
          value: updatedSettings
        });
      }
    }

    // 10. Auto-heal dates, repair orphaned links, and prune local duplicates
    await healCorruptedInvoiceDates();
    const { balanceRepaired } = await repairCustomerLinks();
    await cleanupLocalDuplicates();
    if (balanceRepaired || needsManishCloudPush) {
      await postToAppsScript(
        webhookUrl,
        {
          action: 'SYNC_CUSTOMERS',
          sheetId: extractSheetId(sheetDocumentUrl),
          customers: await db.customers.toArray(),
          categories: await getAllCategoriesForSync(),
          timestamp: Date.now()
        },
        25000
      ).catch(() => false);
    }

    await db.settings.put({ key: 'initial_cloud_pull_ok', value: true });

    return {
      success: true,
      newInvoices: newInvoicesCount,
      newLedgers: newLedgersCount,
      updatedCustomers: updatedCustomersCount,
      updatedItems: updatedItemsCount,
      updatedVendors: updatedVendorsCount,
      sheetUrl: typeof data.sheetUrl === 'string' && data.sheetUrl ? data.sheetUrl : undefined,
      message: (newInvoicesCount > 0 || updatedCustomersCount > 0 || updatedItemsCount > 0 || updatedVendorsCount > 0)
        ? `📥 Google Sheets से ${newInvoicesCount} नए बिल, ${updatedCustomersCount} ग्राहक, ${updatedItemsCount} सामान, व ${updatedVendorsCount} सप्लायर सिंक हुए!`
        : 'Google Sheets के साथ सभी बिल व सामान पहले से सिंक हैं।'
    };
  } catch (err: any) {
    console.error('Pull from Google Sheets failed:', err);
    return {
      success: false,
      newInvoices: 0,
      newLedgers: 0,
      updatedCustomers: 0,
      updatedItems: 0,
      updatedVendors: 0,
      message: err?.message || 'Google Sheets से डेटा प्राप्त नहीं हो सका'
    };
  }
}

export function pullFromGoogleSheets(
  webhookUrl: string,
  sheetDocumentUrl?: string
) {
  return runSerializedSync(() => pullInternal(webhookUrl, sheetDocumentUrl));
}

/**
 * 3. 2-WAY SYNC: First PUSH local pending changes, then PULL changes from other devices!
 */
export function syncTwoWay(
  webhookUrl: string,
  sheetDocumentUrl?: string
): Promise<TwoWaySyncResult> {
  return runSerializedSync(async () => {
    const check = validateWebhookUrl(webhookUrl);
    if (!check.valid) {
      return {
        success: false,
        pushedInvoices: 0,
        pushedLedgers: 0,
        pulledInvoices: 0,
        pulledLedgers: 0,
        updatedCustomers: 0,
        message: check.error || 'अमान्य Webhook URL'
      };
    }

    // Prevent stale/un-initialized device from overwriting cloud Customers tab before its first pull
    const initialPullRec = await db.settings.get('initial_cloud_pull_ok');
    if (!initialPullRec?.value) {
      await pullInternal(webhookUrl, sheetDocumentUrl);
    }

    // Step 1: PUSH local unsynced records
    const pushRes = await pushPendingInternal(webhookUrl, sheetDocumentUrl);

    // Step 2: PULL cloud records from other devices
    const pullRes = await pullInternal(webhookUrl, sheetDocumentUrl);

    const summaryParts: string[] = [];
    if (pushRes.syncedInvoices > 0) {
      summaryParts.push(`📤 ${pushRes.syncedInvoices} बिल भेजे गए`);
    }
    if (pullRes.newInvoices > 0) {
      summaryParts.push(`📥 ${pullRes.newInvoices} नए बिल प्राप्त हुए`);
    }
    if (pullRes.updatedCustomers > 0) {
      summaryParts.push(`👥 ${pullRes.updatedCustomers} ग्राहक अपडेट`);
    }
    if (pullRes.updatedItems && pullRes.updatedItems > 0) {
      summaryParts.push(`📦 ${pullRes.updatedItems} सामान अपडेट`);
    }
    if (pullRes.updatedVendors && pullRes.updatedVendors > 0) {
      summaryParts.push(`🏭 ${pullRes.updatedVendors} सप्लायर अपडेट`);
    }

    let finalMsg = '';
    if (pullRes.isLegacyScript) {
      finalMsg = pullRes.message;
    } else if (summaryParts.length > 0) {
      finalMsg = `✅ 2-तरफा सिंक सफल: ${summaryParts.join(' • ')}`;
    } else if (pushRes.success && pullRes.success) {
      finalMsg = '✅ मोबाइल और लैपटॉप दोनों पूरी तरह सिंक हैं!';
    } else {
      finalMsg = pullRes.message || pushRes.message || 'सिंक पूर्ण';
    }

    return {
      success: pushRes.success && pullRes.success,
      pushedInvoices: pushRes.syncedInvoices,
      pushedLedgers: pushRes.syncedLedgers,
      pulledInvoices: pullRes.newInvoices,
      pulledLedgers: pullRes.newLedgers,
      updatedCustomers: pullRes.updatedCustomers,
      updatedItems: pullRes.updatedItems,
      updatedVendors: pullRes.updatedVendors,
      sheetUrl: pullRes.sheetUrl,
      message: finalMsg
    };
  });
}

/**
 * Creates all 6 template tabs + dashboard tab in the connected Google Sheet (headers only).
 */
export async function setupGoogleSheetTemplate(
  webhookUrl: string,
  sheetDocumentUrl?: string
): Promise<{ success: boolean; message: string; sheetUrl?: string }> {
  const check = validateWebhookUrl(webhookUrl);
  if (!check.valid) {
    return { success: false, message: check.error || 'अमान्य Webhook URL' };
  }

  try {
    const sheetId = extractSheetId(sheetDocumentUrl) || '';
    const getUrl = `${webhookUrl.trim()}${webhookUrl.includes('?') ? '&' : '?'}action=SETUP_TEMPLATE&sheetId=${encodeURIComponent(sheetId)}&_t=${Date.now()}`;
    const resp = await fetchWithTimeout(getUrl, {}, 30000);
    if (resp.ok) {
      const data = await resp.json().catch(() => null);
      if (data && data.status === 'success') {
        return {
          success: true,
          sheetUrl: typeof data.sheetUrl === 'string' && data.sheetUrl ? data.sheetUrl : undefined,
          message: '✅ Google Sheet टेम्पलेट (सभी 6 टैब + डैशबोर्ड) तैयार हो गया!'
        };
      }
      if (data && data.status === 'online') {
        return {
          success: false,
          message: '⚠️ आपका Apps Script URL अभी पुराना संस्करण चला रहा है — पहले नया कोड पेस्ट करके "Manage deployments > New version" डिप्लॉय करें!'
        };
      }
    }

    // Fallback to POST for deployments that create tabs inside doPost
    const ok = await postToAppsScript(
      webhookUrl,
      { action: 'SETUP_TEMPLATE', sheetId: extractSheetId(sheetDocumentUrl), timestamp: Date.now() },
      30000
    );
    if (!ok) {
      throw new Error('Google Sheet टेम्पलेट बनाने में विफल');
    }
    return {
      success: true,
      message: '✅ Google Sheet टेम्पलेट अनुरोध भेज दिया गया है! अपनी Google Sheet जांचें।'
    };
  } catch (err: any) {
    return {
      success: false,
      message: err?.message || 'Google Sheet टेम्पलेट बनाने में त्रुटि आई'
    };
  }
}

/**
 * ⚡ FORCE CLOUD RESET: Clears any stuck/stale local IndexedDB cache
 * and pulls the fresh single source of truth from Google Sheets!
 */
export function forceCloudResetFromGoogleSheets(
  webhookUrl: string,
  sheetDocumentUrl?: string
): Promise<{ success: boolean; message: string; sheetUrl?: string }> {
  return runSerializedSync(async () => {
    try {
      // Fresh pull from Google Sheets; clearLocalFirst wipes local stores ONLY after cloud fetch succeeds
      const pullRes = await pullInternal(webhookUrl, sheetDocumentUrl, { clearLocalFirst: true });
      if (!pullRes.success) {
        throw new Error(pullRes.message);
      }

      return {
        success: true,
        sheetUrl: pullRes.sheetUrl,
        message: `✅ गूगल शीट से लाइव डेटा लोड हुआ! (${pullRes.updatedItems || 0} सामान, ${pullRes.updatedCustomers || 0} ग्राहक, ${pullRes.updatedVendors || 0} सप्लायर, ${pullRes.newInvoices || 0} बिल)`
      };
    } catch (err: any) {
      return {
        success: false,
        message: err?.message || 'डेटा लोड करने में विफल'
      };
    }
  });
}

/**
 * ⚡ CLEAN DUPLICATES: Deduplicates local IndexedDB and triggers
 * cleanupDuplicatesNow in connected Google Sheet (Invoices, Ledger, VendorLedger)
 */
export function cleanDuplicatesInGoogleSheets(
  webhookUrl: string,
  sheetDocumentUrl?: string
): Promise<{ success: boolean; message: string }> {
  const check = validateWebhookUrl(webhookUrl);
  if (!check.valid) {
    return Promise.resolve({ success: false, message: check.error || 'अमान्य Webhook URL' });
  }

  return runSerializedSync(async () => {
    try {
      // 1. Prune local duplicates in IndexedDB first
      const allLocalInvoices = await db.invoices.toArray();
      const localInvoicesByNum = new Map<string, Invoice[]>();
      for (const inv of allLocalInvoices) {
        if (inv.invoiceNumber) {
          const n = inv.invoiceNumber.trim();
          const arr = localInvoicesByNum.get(n) || [];
          arr.push(inv);
          localInvoicesByNum.set(n, arr);
        }
      }
      let prunedInvs = 0;
      for (const [, list] of localInvoicesByNum.entries()) {
        if (list.length > 1) {
          list.sort((a, b) => (b.id || 0) - (a.id || 0));
          for (let i = 1; i < list.length; i++) {
            if (list[i].id) {
              await db.invoices.delete(list[i].id!);
              prunedInvs++;
            }
          }
        }
      }

      const allLocalLedgers = await db.ledger.toArray();
      const localLedgersByInv = new Map<string, LedgerEntry[]>();
      for (const led of allLocalLedgers) {
        if (led.invoiceNumber && led.type === 'DEBIT') {
          const n = led.invoiceNumber.trim();
          const arr = localLedgersByInv.get(n) || [];
          arr.push(led);
          localLedgersByInv.set(n, arr);
        }
      }
      let prunedLed = 0;
      for (const [, list] of localLedgersByInv.entries()) {
        if (list.length > 1) {
          list.sort((a, b) => (b.id || 0) - (a.id || 0));
          for (let i = 1; i < list.length; i++) {
            if (list[i].id) {
              await db.ledger.delete(list[i].id!);
              prunedLed++;
            }
          }
        }
      }

      // 2. Trigger Apps Script to cleanup duplicate rows in Google Sheet
      const sheetId = extractSheetId(sheetDocumentUrl) || '';
      const cleanUrl = `${webhookUrl.trim()}${webhookUrl.includes('?') ? '&' : '?'}action=CLEAN_DUPLICATES&sheetId=${encodeURIComponent(sheetId)}&_t=${Date.now()}`;
      const resp = await fetchWithTimeout(cleanUrl, {}, 30000).catch(() => null);
      if (resp && resp.ok) {
        const data = await resp.json().catch(() => null);
        if (data && data.status === 'success') {
          return {
            success: true,
            message: `✅ Google Sheet और स्थानीय ऐप से सभी डुप्लीकेट बिल व लेजर प्रविष्टियां हटा दी गईं! (${prunedInvs} डुप्लीकेट बिल, ${prunedLed} लेजर साफ)`
          };
        }
      }

      // Fallback POST
      const ok = await postToAppsScript(
        webhookUrl,
        { action: 'CLEAN_DUPLICATES', sheetId: extractSheetId(sheetDocumentUrl), timestamp: Date.now() },
        30000
      );
      if (ok) {
        return {
          success: true,
          message: '✅ Google Sheet में डुप्लीकेट हटाने का अनुरोध भेज दिया गया है।'
        };
      }

      return {
        success: true,
        message: `✅ स्थानीय डेटाबेस से ${prunedInvs} डुप्लीकेट बिल हटा दिए गए।`
      };
    } catch (err: any) {
      console.error('cleanDuplicatesInGoogleSheets error:', err);
      return {
        success: false,
        message: err?.message || 'डुप्लीकेट हटाने में त्रुटि आई'
      };
    }
  });
}

/**
 * 4. FULL SYNC: Overwrite Google Sheet with full local catalog & data
 */
export function syncFullDatabaseToGoogleSheets(
  webhookUrl: string,
  sheetDocumentUrl?: string
): Promise<SyncResult> {
  return runSerializedSync(async () => {
    const check = validateWebhookUrl(webhookUrl);
    if (!check.valid) {
      return {
        success: false,
        syncedInvoices: 0,
        syncedLedgers: 0,
        message: check.error || 'अमान्य Webhook URL'
      };
    }

    try {
      // Verify Webhook URL is alive and running V2 (6-tab) Apps Script
      const sheetIdParam = encodeURIComponent(extractSheetId(sheetDocumentUrl) || '');
      const testUrl = `${webhookUrl.trim()}${webhookUrl.includes('?') ? '&' : '?'}action=PULL&sheetId=${sheetIdParam}&_t=${Date.now()}`;
      const pingResp = await fetchWithTimeout(testUrl, {}, 8000).catch(() => null);
      if (pingResp && !pingResp.ok) {
        if (pingResp.status === 403) {
          throw new Error('Google Apps Script अनुमति त्रुटि (403): कृपया Apps Script में "Who has access" को "Anyone" सेट करें और New version डिप्लॉय करें।');
        }
        if (pingResp.status === 404) {
          throw new Error('Google Apps Script URL नहीं मिला (404): कृपया नया Web App URL बनाएं और DEN सेटिंग्स में पेस्ट करें।');
        }
        throw new Error(`Google Sheets सर्वर से संपर्क नहीं हो सका (HTTP ${pingResp.status})`);
      }
      if (pingResp && pingResp.ok) {
        const pingData = await pingResp.json().catch(() => null);
        if (pingData && pingData.status === 'online' && !pingData.invoices) {
          throw new Error('⚠️ Google Sheet में अभी पुराना V1 Apps Script चल रहा है (VendorLedger सपोर्ट नहीं है)। कृपया Settings > Advanced से नया कोड कॉपी करके "Manage deployments > Edit > New version" डिप्लॉय करें।');
        }
      }

      const allInvoices = await db.invoices.toArray();
      const allLedgers = await db.ledger.toArray();
      const allCustomers = await db.customers.toArray();
      const allItems = await db.items.toArray();
      const allVendors = await db.vendors.toArray();
      const allVendorLedgers = await db.vendorLedger.toArray();
      const allCategories = await getAllCategoriesForSync();
      const settingsRec = await db.settings.get('shop_settings');
      const currentSettings: ShopSettings = settingsRec?.value || initialSettings;
      const { deletedInvoices, deletedVendorBills, deletedCustomers } = await buildTombstoneSyncData();
      const deletedInvSet = new Set(deletedInvoices);
      const deletedVBSet = new Set(deletedVendorBills);
      const deletedCustSet = new Set(deletedCustomers);

      const safeInvoices = allInvoices.filter(
        (inv) => !inv.invoiceNumber || !deletedInvSet.has(normalizeInvoiceNumber(inv.invoiceNumber))
      );
      const safeLedgers = allLedgers.filter(
        (led) =>
          (!led.invoiceNumber || !deletedInvSet.has(normalizeInvoiceNumber(led.invoiceNumber))) &&
          (!led.customerName || !deletedCustSet.has(normalizeCustomerName(led.customerName)))
      );
      const safeVendorLedgers = allVendorLedgers.filter(
        (vl) => !getVendorBillTombstoneKeys(vl).some((k) => deletedVBSet.has(k))
      );

      const payload = {
        action: 'SYNC_FULL',
        sheetId: extractSheetId(sheetDocumentUrl),
        invoices: safeInvoices,
        ledgers: safeLedgers,
        customers: allCustomers,
        items: allItems,
        vendors: allVendors,
        vendorLedgers: sanitizeVendorLedgersForSync(safeVendorLedgers),
        categories: allCategories,
        deletedInvoices,
        deletedVendorBills,
        deletedCustomers,
        settings: {
          ...currentSettings,
          deleted_invoices: deletedInvoices.join(','),
          deleted_vendor_bills: deletedVendorBills.join(','),
          deleted_customers: deletedCustomers.join(',')
        },
        timestamp: Date.now()
      };

      const ok = await postToAppsScript(webhookUrl, payload, 35000);
      if (!ok) {
        throw new Error('Google Sheets में पूर्ण डेटा सिंक करने में विफल');
      }

      await db.transaction('rw', [db.invoices, db.ledger, db.vendorLedger, db.customers], async () => {
        for (const inv of allInvoices) {
          if (inv.id) await db.invoices.update(inv.id, { syncedToGoogle: true });
        }
        for (const led of allLedgers) {
          if (led.id) await db.ledger.update(led.id, { syncedToGoogle: true });
        }
        for (const vl of allVendorLedgers) {
          if (vl.id) await db.vendorLedger.update(vl.id, { syncedToGoogle: true });
        }
        for (const c of allCustomers) {
          if (c.id) await db.customers.update(c.id, { syncedToGoogle: true });
        }
      });

      return {
        success: true,
        syncedInvoices: allInvoices.length,
        syncedLedgers: allLedgers.length,
        syncedCustomers: allCustomers.length,
        syncedItems: allItems.length,
        syncedVendors: allVendors.length,
        message: `✅ गूगल शीट में पूरा डेटा सिंक हुआ! (${allCustomers.length} ग्राहक, ${allItems.length} सामान, ${allVendors.length} सप्लायर, ${allInvoices.length} बिल)`
      };
    } catch (error: any) {
      console.error('Full sync failed:', error);
      return {
        success: false,
        syncedInvoices: 0,
        syncedLedgers: 0,
        message: error?.message || 'सिंक विफल रहा'
      };
    }
  });
}

function postEntityAction(
  webhookUrl: string | undefined,
  sheetDocumentUrl: string | undefined,
  buildPayload: () => Promise<Record<string, any>>,
  onSuccess?: () => Promise<void>
): Promise<boolean> {
  if (!webhookUrl) return Promise.resolve(false);
  const check = validateWebhookUrl(webhookUrl);
  if (!check.valid) return Promise.resolve(false);
  return runSerializedSync(async () => {
    try {
      const extra = await buildPayload();
      const ok = await postToAppsScript(
        webhookUrl,
        {
          sheetId: extractSheetId(sheetDocumentUrl),
          timestamp: Date.now(),
          ...extra
        },
        30000
      );
      if (ok && onSuccess) {
        await onSuccess();
      }
      return ok;
    } catch (err) {
      console.error('Entity sync failed:', err);
      return false;
    }
  });
}

/**
 * 4. SYNC ITEMS: Push current inventory items to Google Sheets
 */
export function syncItemsToGoogleSheets(
  webhookUrl?: string,
  sheetDocumentUrl?: string
): Promise<boolean> {
  return postEntityAction(webhookUrl, sheetDocumentUrl, async () => ({
    action: 'SYNC_ITEMS',
    items: await db.items.toArray()
  }));
}

/**
 * 5. DELETE ITEM: Remove item from Google Sheets immediately
 */
export function deleteItemFromGoogleSheets(
  webhookUrl: string | undefined,
  item: InventoryItem,
  sheetDocumentUrl?: string
): Promise<boolean> {
  return postEntityAction(webhookUrl, sheetDocumentUrl, async () => ({
    action: 'DELETE_ITEM',
    barcode: item.barcode || '',
    nameHi: item.nameHi || '',
    nameEn: item.nameEn || '',
    items: await db.items.toArray()
  }));
}

/**
 * 6. SYNC CUSTOMERS: Push current customers to Google Sheets
 */
export function syncCustomersToGoogleSheets(
  webhookUrl?: string,
  sheetDocumentUrl?: string
): Promise<boolean> {
  let pushedIds: number[] = [];
  return postEntityAction(
    webhookUrl,
    sheetDocumentUrl,
    async () => {
      const initialPullRec = await db.settings.get('initial_cloud_pull_ok');
      if (!initialPullRec?.value && webhookUrl) {
        await pullInternal(webhookUrl, sheetDocumentUrl);
      }
      const [customers, categories, tombstones, settingsRec] = await Promise.all([
        db.customers.toArray(),
        getAllCategoriesForSync(),
        buildTombstoneSyncData(),
        db.settings.get('shop_settings')
      ]);
      pushedIds = customers.map((c) => c.id).filter((id): id is number => Boolean(id));
      const currentSettings: ShopSettings = settingsRec?.value || initialSettings;
      return {
        action: 'SYNC_CUSTOMERS',
        customers,
        categories,
        deletedCustomers: tombstones.deletedCustomers,
        settings: {
          ...currentSettings,
          deleted_invoices: tombstones.deletedInvoices.join(','),
          deleted_vendor_bills: tombstones.deletedVendorBills.join(','),
          deleted_customers: tombstones.deletedCustomers.join(',')
        }
      };
    },
    async () => {
      if (pushedIds.length === 0) return;
      await db.transaction('rw', db.customers, async () => {
        for (const id of pushedIds) {
          await db.customers.update(id, { syncedToGoogle: true });
        }
      });
    }
  );
}

/**
 * 7. DELETE CUSTOMER: Remove customer from Google Sheets & sync cross-device tombstones
 */
export function deleteCustomerFromGoogleSheets(
  webhookUrl: string | undefined,
  customer: Customer,
  sheetDocumentUrl?: string
): Promise<boolean> {
  return postEntityAction(webhookUrl, sheetDocumentUrl, async () => {
    const [{ deletedInvoices, deletedVendorBills, deletedCustomers }, categories, customers, settingsRec] = await Promise.all([
      buildTombstoneSyncData(),
      getAllCategoriesForSync(),
      db.customers.toArray(),
      db.settings.get('shop_settings')
    ]);
    const currentSettings: ShopSettings = settingsRec?.value || initialSettings;
    return {
      action: 'DELETE_CUSTOMER',
      name: customer.name || '',
      mobile: customer.mobile || '',
      customers,
      categories,
      deletedCustomers,
      settings: {
        ...currentSettings,
        deleted_invoices: deletedInvoices.join(','),
        deleted_vendor_bills: deletedVendorBills.join(','),
        deleted_customers: deletedCustomers.join(',')
      }
    };
  });
}

/**
 * 8. SYNC VENDORS: Push current vendors to Google Sheets
 */
export function syncVendorsToGoogleSheets(
  webhookUrl?: string,
  sheetDocumentUrl?: string
): Promise<boolean> {
  return postEntityAction(webhookUrl, sheetDocumentUrl, async () => ({
    action: 'SYNC_VENDORS',
    vendors: await db.vendors.toArray()
  }));
}

/**
 * 8b. DELETE INVOICE: Remove sales bill from Google Sheets & sync cross-device tombstones
 */
export function deleteInvoiceFromGoogleSheets(
  webhookUrl: string | undefined,
  invoiceNumber: string,
  sheetDocumentUrl?: string
): Promise<boolean> {
  if (!invoiceNumber) return Promise.resolve(false);
  return postEntityAction(webhookUrl, sheetDocumentUrl, async () => {
    const [{ deletedInvoices, deletedVendorBills }, categories, customers, items, settingsRec] = await Promise.all([
      buildTombstoneSyncData(),
      getAllCategoriesForSync(),
      db.customers.toArray(),
      db.items.toArray(),
      db.settings.get('shop_settings')
    ]);
    const currentSettings: ShopSettings = settingsRec?.value || initialSettings;
    return {
      action: 'DELETE_INVOICE',
      invoiceNumber: invoiceNumber.trim(),
      deletedInvoices,
      deletedVendorBills,
      categories,
      customers,
      items,
      settings: {
        ...currentSettings,
        deleted_invoices: deletedInvoices.join(','),
        deleted_vendor_bills: deletedVendorBills.join(',')
      }
    };
  });
}

/**
 * 8c. DELETE VENDOR BILL: Remove supplier bill from Google Sheets & sync cross-device tombstones
 */
export function deleteVendorBillFromGoogleSheets(
  webhookUrl: string | undefined,
  entry: { vendorName?: string; billNumber?: string; amount?: number },
  sheetDocumentUrl?: string
): Promise<boolean> {
  return postEntityAction(webhookUrl, sheetDocumentUrl, async () => {
    const [{ deletedInvoices, deletedVendorBills }, categories, vendors, items, settingsRec] = await Promise.all([
      buildTombstoneSyncData(),
      getAllCategoriesForSync(),
      db.vendors.toArray(),
      db.items.toArray(),
      db.settings.get('shop_settings')
    ]);
    const currentSettings: ShopSettings = settingsRec?.value || initialSettings;
    return {
      action: 'DELETE_VENDOR_BILL',
      vendorName: (entry.vendorName || '').trim(),
      billNumber: (entry.billNumber || '').trim(),
      amount: entry.amount,
      deletedInvoices,
      deletedVendorBills,
      categories,
      vendors,
      items,
      settings: {
        ...currentSettings,
        deleted_invoices: deletedInvoices.join(','),
        deleted_vendor_bills: deletedVendorBills.join(',')
      }
    };
  });
}

/**
 * 9. DELETE VENDOR: Remove vendor from Google Sheets immediately
 */
export function deleteVendorFromGoogleSheets(
  webhookUrl: string | undefined,
  vendor: Vendor,
  sheetDocumentUrl?: string
): Promise<boolean> {
  return postEntityAction(webhookUrl, sheetDocumentUrl, async () => ({
    action: 'DELETE_VENDOR',
    name: vendor.name || '',
    mobile: vendor.mobile || '',
    vendors: await db.vendors.toArray()
  }));
}

/**
 * 10. SYNC CATEGORIES: Push current categories to Google Sheets
 */
export async function syncCategoriesToGoogleSheets(
  webhookUrl?: string,
  sheetDocumentUrl?: string
): Promise<boolean> {
  if (!webhookUrl) return false;
  const check = validateWebhookUrl(webhookUrl);
  if (!check.valid) return false;
  try {
    const categories = await getAllCategoriesForSync();
    return await postToAppsScript(
      webhookUrl,
      {
        action: 'SYNC_PENDING',
        sheetId: extractSheetId(sheetDocumentUrl),
        categories,
        timestamp: Date.now()
      },
      8000
    );
  } catch (err) {
    console.error('syncCategoriesToGoogleSheets error:', err);
    return false;
  }
}

/**
 * 11. DELETE CATEGORY: Remove category from Google Sheets immediately
 */
export async function deleteCategoryFromGoogleSheets(
  webhookUrl: string | undefined,
  categoryId: string,
  sheetDocumentUrl?: string
): Promise<boolean> {
  if (!webhookUrl) return false;
  const check = validateWebhookUrl(webhookUrl);
  if (!check.valid) return false;
  try {
    return await postToAppsScript(
      webhookUrl,
      {
        action: 'DELETE_CATEGORY',
        categoryId,
        sheetId: extractSheetId(sheetDocumentUrl),
        timestamp: Date.now()
      },
      8000
    );
  } catch (err) {
    console.error('deleteCategoryFromGoogleSheets error:', err);
    return false;
  }
}

/**
 * 12. SYNC SETTINGS: Push shop profile and settings to Google Sheets
 */
export async function syncSettingsToGoogleSheets(
  webhookUrl?: string,
  settingsToPush?: Partial<ShopSettings>,
  sheetDocumentUrl?: string
): Promise<boolean> {
  if (!webhookUrl) return false;
  const check = validateWebhookUrl(webhookUrl);
  if (!check.valid) return false;
  try {
    const settingsRec = await db.settings.get('shop_settings');
    const settings = settingsToPush || settingsRec?.value || initialSettings;
    return await postToAppsScript(
      webhookUrl,
      {
        action: 'SYNC_SETTINGS',
        sheetId: extractSheetId(sheetDocumentUrl),
        settings,
        timestamp: Date.now()
      },
      8000
    );
  } catch (err) {
    console.error('syncSettingsToGoogleSheets error:', err);
    return false;
  }
}

