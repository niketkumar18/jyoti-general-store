import { db } from './index';
import type { InventoryItem, Customer, ShopSettings, Vendor } from '../types';

export const DEFAULT_GOOGLE_SHEETS_URL =
  'https://script.google.com/macros/s/AKfycby_s5N-5quHZNzSzEn5xu25ZHiuBBGNBPrvVIy10J5FgSThUbtaQ3At_-vnfCcrIneJ/exec';
export const DEFAULT_GOOGLE_SHEET_DOCUMENT_URL = '';

export const LEGACY_JYOTI_SCRIPT_ID = 'AKfycbzPkVZvXdW3';
export const LEGACY_SCRIPT_IDS = [LEGACY_JYOTI_SCRIPT_ID, 'AKfycbw4sp2mUWde'];
export const LEGACY_JYOTI_SHEET_ID = '1_RZUvzdgP4TUIVl0M0DyUTyyIgjkSmQ_nhlvgm781N0';

export const initialSettings: ShopSettings = {
  shopName: 'DEN Kirana Store',
  shopNameHi: 'DEN किराना स्टोर',
  tagline: 'DEN POS & डिजिटल खाता',
  ownerName: '',
  mobile: '',
  email: '',
  address: '',
  placeOfSupply: '',
  gstin: '',
  upiId: '',
  qrCodeImageUrl: undefined,
  defaultCreditLimit: 2000,
  thermalPaperWidth: '80mm',
  enableSound: true,
  autoSync: true,
  googleSheetsUrl: DEFAULT_GOOGLE_SHEETS_URL,
  googleSheetDocumentUrl: DEFAULT_GOOGLE_SHEET_DOCUMENT_URL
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
  const hasLegacyExternalConfig =
    Boolean(current.googleSheetsUrl?.includes(LEGACY_JYOTI_SCRIPT_ID)) ||
    Boolean(current.googleSheetDocumentUrl?.includes(LEGACY_JYOTI_SHEET_ID)) ||
    current.shopName === 'M/S JYOTI GENERAL STORE' ||
    current.shopName === 'JYOTI GENERAL STORE' ||
    current.shopName === 'श्री भोग किराना एवं जनरल स्टोर' ||
    current.email === 'jyotigeneralstore11@gmail.com' ||
    current.qrCodeImageUrl === '/jyoti-qr-standee.jpg';

  if (hasLegacyExternalConfig) {
    // Wipe locally cached records pulled from the previous hardcoded sheet so DEN-LEN starts clean
    await Promise.all([
      db.items.clear(),
      db.customers.clear(),
      db.vendors.clear(),
      db.invoices.clear(),
      db.ledger.clear(),
      db.vendorLedger.clear()
    ]);
    await db.settings.put({ key: 'shop_settings', value: initialSettings });
  }
}
