import { db } from './index';
import type { InventoryItem, Customer, ShopSettings, Vendor } from '../types';
import {
  isHistoricalPastInvoice,
  getExactHistoricalInvoiceTimestamp,
  getVendorLedgerDedupKey,
  normalizeInvoiceNumber,
  getVendorBillTombstoneKeys,
  INITIAL_CLEANUP_CUSTOMER_NAMES,
  normalizeCustomerName,
  mergeTombstoneLists,
  resolveCustomerAlias,
  fixSwappedDecemberTimestamp,
  getCustomerLedgerDedupKey,
  getLegacyManishCreditTimestamp
} from '../utils/syncReconcile';

export { isHistoricalPastInvoice };

export const TARGET_GOOGLE_SHEETS_SCRIPT_URL =
  'https://script.google.com/macros/s/AKfycbzVGTSQ5uPzPnaa3eoXMDE7xKbJLMBADS5gn9wZY3MtmM0QprLSfGxXGzZifxlUavgd/exec';
export const DEFAULT_GOOGLE_SHEETS_URL = TARGET_GOOGLE_SHEETS_SCRIPT_URL;

export const TARGET_GOOGLE_SHEET_DOCUMENT_URL =
  'https://docs.google.com/spreadsheets/d/1_RZUvzdgP4TUIVl0M0DyUTyyIgjkSmQ_nhlvgm781N0/edit?gid=1510877048#gid=1510877048';
export const DEFAULT_GOOGLE_SHEET_DOCUMENT_URL = TARGET_GOOGLE_SHEET_DOCUMENT_URL;

export const LEGACY_SCRIPT_IDS = ['AKfycbzPkVZvXdW3', 'AKfycbw4sp2mUWde', 'AKfycby_s5N-5quHZNzSzEn5xu25ZHiuBBGNBPrvVIy10J5FgSThUbtaQ3At_-vnfCcrIneJ'];

export const initialSettings: ShopSettings = {
  shopName: 'M/S JYOTI GENERAL STORE',
  shopNameHi: 'ज्योति जनरल स्टोर',
  tagline: 'किराना एवं जनरल स्टोर',
  ownerName: 'Niket Kumar',
  mobile: '8050832752',
  email: 'jyotigeneralstore11@gmail.com',
  address: '',
  placeOfSupply: 'Bihar (10)',
  gstin: '',
  upiId: '8050832752@ybl',
  qrCodeImageUrl: undefined,
  defaultCreditLimit: 2000,
  thermalPaperWidth: '80mm',
  enableSound: true,
  autoSync: true,
  googleSheetsUrl: TARGET_GOOGLE_SHEETS_SCRIPT_URL,
  googleSheetDocumentUrl: TARGET_GOOGLE_SHEET_DOCUMENT_URL
};

// Kept empty so no demo/sample data is seeded in production
export const sampleItems: Omit<InventoryItem, 'id'>[] = [];
export const sampleCustomers: Omit<Customer, 'id'>[] = [];
export const sampleVendors: Omit<Vendor, 'id'>[] = [];

export async function purgeSampleDemoDataIfPresent() {
  try {
    const sampleBarcodes = new Set([
      '8901001', '8901002', '8901003', '8901004', '8901005', '8901030', '8901031', '8901032',
      '8901033', '8901034', '8901035', '8901036', '8906007', '8906008', '8901262', '8901058',
      '8901725', '8901726', '8901727', '8901728', '8901057', '8901059', '8901060', '8901038',
      '8901039', '8901040', '8901041', '8901719', '8901720', '8901721', '8901722'
    ]);
    const itemsToDelete = await db.items.filter(it => Boolean(it.barcode && sampleBarcodes.has(it.barcode))).toArray();
    for (const it of itemsToDelete) {
      if (it.id) await db.items.delete(it.id);
    }

    // One-time cleanup for legacy demo/deleted customers requested by shop owner (v2 includes सुनील गुप्ता)
    const migratedV2 = await db.settings.get('cleanup_demo_customers_v2');
    if (!migratedV2) {
      const existingDelCust = await db.settings.get('deleted_customers');
      const mergedCusts = mergeTombstoneLists(
        existingDelCust?.value || [],
        INITIAL_CLEANUP_CUSTOMER_NAMES
      ).map(normalizeCustomerName).filter(Boolean);
      await db.settings.put({ key: 'deleted_customers', value: mergedCusts });
      const demoSet = new Set(INITIAL_CLEANUP_CUSTOMER_NAMES.map(normalizeCustomerName));
      const allCusts = await db.customers.toArray();
      for (const c of allCusts) {
        if (c.id && demoSet.has(normalizeCustomerName(c.name))) {
          await db.customers.delete(c.id);
        }
      }
      await db.settings.put({ key: 'cleanup_demo_customers_v1', value: true });
      await db.settings.put({ key: 'cleanup_demo_customers_v2', value: true });
    }
  } catch (e) {
    console.warn('Error purging demo data:', e);
  }
}

export async function healCorruptedInvoiceDates() {
  try {
    // 1. Heal historical invoices (Nov 18–30, 2026) to their exact sheet timestamps
    const allInvoices = await db.invoices.toArray();
    for (const inv of allInvoices) {
      if (!inv.id || !inv.invoiceNumber) continue;
      const exactTs = getExactHistoricalInvoiceTimestamp(inv.invoiceNumber);
      if (exactTs !== undefined) {
        if (inv.createdAt !== exactTs) {
          await db.invoices.update(inv.id, { createdAt: exactTs });
        }
      } else if (inv.createdAt) {
        const fixedTs = fixSwappedDecemberTimestamp(inv.createdAt);
        if (fixedTs !== inv.createdAt) {
          await db.invoices.update(inv.id, { createdAt: fixedTs });
        }
      }
    }

    // 2. Heal customer ledger timestamps linked to historical or US-swapped Dec dates
    const allLedgers = await db.ledger.toArray();
    for (const led of allLedgers) {
      if (!led.id) continue;
      const updates: Record<string, any> = {};
      const exactTs = led.invoiceNumber ? getExactHistoricalInvoiceTimestamp(led.invoiceNumber) : undefined;
      const legacyCreditTs = getLegacyManishCreditTimestamp(led);
      if (exactTs !== undefined && led.createdAt !== exactTs) {
        updates.createdAt = exactTs;
      } else if (legacyCreditTs !== undefined && led.createdAt !== legacyCreditTs) {
        updates.createdAt = legacyCreditTs;
      } else if (led.createdAt) {
        const fixedTs = fixSwappedDecemberTimestamp(led.createdAt);
        if (fixedTs !== led.createdAt) {
          updates.createdAt = fixedTs;
        }
      }
      // CREDIT payment rows never represent purchased items
      if (led.type === 'CREDIT' && ((led.items && led.items.length > 0) || led.itemsSummary)) {
        updates.items = undefined;
        updates.itemsSummary = undefined;
      }
      if (Object.keys(updates).length > 0) {
        await db.ledger.update(led.id, updates);
      }
    }

    // 3. Heal corrupted Dec-1 fallback timestamps on pre-Dec-1 synced vendor ledger rows
    const dec1Start = Date.parse('2026-12-01T00:00:00+05:30');
    const preDecFallback = Date.parse('2026-11-30T12:00:00+05:30');
    const legacyVendorKeys = new Set([
      'घर गृहस्थी_PURCHASE_1719.84',
      'mhadev_PURCHASE_750',
      'satish chaudhary_PURCHASE_1000',
      'श्री राम ट्रेडिंग कंपनी_PURCHASE_3500',
      'अग्रवाल ऑयल्स डिपो_PURCHASE_3100'
    ]);
    const allVL = await db.vendorLedger.toArray();
    for (const vl of allVL) {
      if (!vl.id || !vl.syncedToGoogle) continue;
      const sig = `${(vl.vendorName || '').trim().toLowerCase()}_${(vl.type || '').toUpperCase()}_${Number(vl.amount) || 0}`;
      if (legacyVendorKeys.has(sig) && (!vl.createdAt || vl.createdAt >= dec1Start)) {
        await db.vendorLedger.update(vl.id, { createdAt: preDecFallback });
      }
    }
  } catch (err) {
    console.warn('Error healing invoice dates:', err);
  }
}

export async function cleanupLocalDuplicates() {
  try {
    const [delInvRec, delVBRec, delCustRec] = await Promise.all([
      db.settings.get('deleted_invoice_numbers'),
      db.settings.get('deleted_vendor_bills'),
      db.settings.get('deleted_customers')
    ]);
    const deletedInvSet = new Set<string>(
      ((delInvRec?.value as string[]) || []).map(normalizeInvoiceNumber).filter(Boolean)
    );
    const deletedVBSet = new Set<string>(
      ((delVBRec?.value as string[]) || []).map((s) => String(s).trim()).filter(Boolean)
    );
    const deletedCustSet = new Set<string>(
      ((delCustRec?.value as string[]) || []).map(normalizeCustomerName).filter(Boolean)
    );

    // 0. Prune tombstoned deleted customers
    const allCustomers = await db.customers.toArray();
    const knownCustomerNames = new Set<string>();
    for (const c of allCustomers) {
      if (c.id && c.syncedToGoogle !== false && deletedCustSet.has(normalizeCustomerName(c.name))) {
        await db.customers.delete(c.id);
      } else if (c.name) {
        knownCustomerNames.add(c.name.trim());
      }
    }

    // 1. Prune tombstoned or duplicate db.invoices (keep newest by ID)
    const allInvs = await db.invoices.toArray();
    const invMap = new Map<string, typeof allInvs>();
    for (const inv of allInvs) {
      if (inv.invoiceNumber) {
        const k = normalizeInvoiceNumber(inv.invoiceNumber);
        if (deletedInvSet.has(k)) {
          if (inv.id) await db.invoices.delete(inv.id);
          continue;
        }
        const arr = invMap.get(k) || [];
        arr.push(inv);
        invMap.set(k, arr);
      }
    }
    for (const [, list] of invMap.entries()) {
      if (list.length > 1) {
        list.sort((a, b) => (b.id || 0) - (a.id || 0));
        for (let i = 1; i < list.length; i++) {
          if (list[i].id) await db.invoices.delete(list[i].id!);
        }
      }
    }

    // 2. Prune tombstoned or duplicate db.ledger (keep newest by ID)
    const allLed = await db.ledger.toArray();
    const ledMap = new Map<string, typeof allLed>();
    for (const led of allLed) {
      const invNum = led.invoiceNumber ? normalizeInvoiceNumber(led.invoiceNumber) : '';
      const matchInv = !invNum && led.description ? led.description.match(/बिल\s*#?([A-Za-z0-9\/\-_]+)/i) : null;
      const effectiveInv = invNum || (matchInv ? normalizeInvoiceNumber(matchInv[1]) : '');
      const cust = normalizeCustomerName(resolveCustomerAlias(led.customerName, knownCustomerNames));
      if (
        (effectiveInv && (effectiveInv.startsWith('INV-') || deletedInvSet.has(effectiveInv))) ||
        (cust && deletedCustSet.has(cust))
      ) {
        if (led.id) await db.ledger.delete(led.id);
        continue;
      }
      const k = getCustomerLedgerDedupKey(led, knownCustomerNames, true);
      const arr = ledMap.get(k) || [];
      arr.push(led);
      ledMap.set(k, arr);
    }
    for (const [, list] of ledMap.entries()) {
      if (list.length > 1) {
        list.sort((a, b) => (b.id || 0) - (a.id || 0));
        for (let i = 1; i < list.length; i++) {
          if (list[i].id) await db.ledger.delete(list[i].id!);
        }
      }
    }

    // 3. Prune tombstoned AND duplicate db.vendorLedger entries
    const allVL = await db.vendorLedger.toArray();
    const vlMap = new Map<string, typeof allVL>();
    for (const vl of allVL) {
      if (!vl.id) continue;
      if (deletedVBSet.size > 0 && getVendorBillTombstoneKeys(vl).some((k) => deletedVBSet.has(k))) {
        await db.vendorLedger.delete(vl.id);
        continue;
      }
      const key = getVendorLedgerDedupKey(vl);
      const arr = vlMap.get(key) || [];
      arr.push(vl);
      vlMap.set(key, arr);
    }
    for (const [, list] of vlMap.entries()) {
      if (list.length > 1) {
        // Prefer lowest createdAt (preserves original timestamp instead of later sync-fallback duplicates)
        list.sort((a, b) => (a.createdAt || Number.MAX_SAFE_INTEGER) - (b.createdAt || Number.MAX_SAFE_INTEGER) || (a.id || 0) - (b.id || 0));
        for (let i = 1; i < list.length; i++) {
          if (list[i].id) await db.vendorLedger.delete(list[i].id!);
        }
      }
    }
  } catch (err) {
    console.warn('cleanupLocalDuplicates error:', err);
  }
}

export async function initializeDatabaseIfEmpty() {
  await purgeSampleDemoDataIfPresent();
  await healCorruptedInvoiceDates();
  await cleanupLocalDuplicates();

  const settingsRecord = await db.settings.get('shop_settings');
  if (!settingsRecord) {
    await db.settings.put({ key: 'shop_settings', value: initialSettings });
    return;
  }

  const current = settingsRecord.value as ShopSettings;
  let dirty = false;

  // Ensure default values are populated if missing or if pointing to legacy/wrong endpoints
  if (
    !current.googleSheetsUrl ||
    !current.googleSheetsUrl.includes('AKfycbzVGTSQ5uPzPnaa3eoXMDE7xKbJLMBADS5gn9wZY3MtmM0QprLSfGxXGzZifxlUavgd')
  ) {
    current.googleSheetsUrl = TARGET_GOOGLE_SHEETS_SCRIPT_URL;
    dirty = true;
  }
  if (!current.googleSheetDocumentUrl || !current.googleSheetDocumentUrl.includes('1_RZUvzdgP4TUIVl0M0DyUTyyIgjkSmQ_nhlvgm781N0')) {
    current.googleSheetDocumentUrl = TARGET_GOOGLE_SHEET_DOCUMENT_URL;
    dirty = true;
  }
  if (!current.shopName) {
    current.shopName = initialSettings.shopName;
    dirty = true;
  }
  if (!current.shopNameHi) {
    current.shopNameHi = initialSettings.shopNameHi;
    dirty = true;
  }
  if (!current.mobile && initialSettings.mobile) {
    current.mobile = initialSettings.mobile;
    dirty = true;
  }
  if (!current.upiId && initialSettings.upiId) {
    current.upiId = initialSettings.upiId;
    dirty = true;
  }

  if (dirty) {
    await db.settings.put({ key: 'shop_settings', value: current });
  }
}
