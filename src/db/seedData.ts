import { db } from './index';
import type { InventoryItem, Customer, ShopSettings, Vendor } from '../types';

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

    const sampleCustNames = new Set([
      'रमेश कुमार (वर्मा जी)', 'सोनू शर्मा (पंडित जी)', 'विक्रम यादव (ठेकेदार)',
      'सुनील गुप्ता (दुकान वाले)', 'दिनेश कुमार साहू'
    ]);
    const custsToDelete = await db.customers.filter(c => sampleCustNames.has(c.name)).toArray();
    for (const c of custsToDelete) {
      if (c.id) {
        await db.customers.delete(c.id);
        await db.ledger.where('customerName').equals(c.name).delete();
      }
    }

    const sampleVendNames = new Set(['श्री राम ट्रेडिंग कंपनी', 'अग्रवाल ऑयल्स डिपो', 'गुप्ता किराना एजेंसी']);
    const vendsToDelete = await db.vendors.filter(v => sampleVendNames.has(v.name)).toArray();
    for (const v of vendsToDelete) {
      if (v.id) {
        await db.vendors.delete(v.id);
        await db.vendorLedger.where('vendorName').equals(v.name).delete();
      }
    }
  } catch (e) {
    console.warn('Error purging demo data:', e);
  }
}

export async function initializeDatabaseIfEmpty() {
  await purgeSampleDemoDataIfPresent();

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
