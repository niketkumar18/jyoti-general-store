import assert from 'node:assert/strict';
import fs from 'node:fs';

const EXPECTED_WEB_APP_URL =
  'https://script.google.com/macros/s/AKfycby_s5N-5quHZNzSzEn5xu25ZHiuBBGNBPrvVIy10J5FgSThUbtaQ3At_-vnfCcrIneJ/exec';
const LEGACY_SHEET_ID = '1_RZUvzdgP4TUIVl0M0DyUTyyIgjkSmQ_nhlvgm781N0';
const LEGACY_SCRIPT_ID = 'AKfycbzPkVZvXdW3';

const seedSrc = fs.readFileSync(new URL('../src/db/seedData.ts', import.meta.url), 'utf8');
assert.ok(seedSrc.includes(`'${EXPECTED_WEB_APP_URL}'`), 'DEFAULT_GOOGLE_SHEETS_URL must match new Web App URL');
assert.ok(seedSrc.includes("DEFAULT_GOOGLE_SHEET_DOCUMENT_URL = ''"), 'DEFAULT_GOOGLE_SHEET_DOCUMENT_URL must be empty');
assert.ok(seedSrc.includes('sampleItems: Omit<InventoryItem, \'id\'>[] = []'), 'sampleItems must be empty');
assert.ok(seedSrc.includes('sampleCustomers: Omit<Customer, \'id\'>[] = []'), 'sampleCustomers must be empty');
assert.ok(seedSrc.includes('sampleVendors: Omit<Vendor, \'id\'>[] = []'), 'sampleVendors must be empty');

const syncSrc = fs.readFileSync(new URL('../src/utils/googleSheetsSync.ts', import.meta.url), 'utf8');
const tplMatch = syncSrc.match(/export const GOOGLE_APPS_SCRIPT_TEMPLATE = `([\s\S]*?)\n`;/);
assert.ok(tplMatch, 'GOOGLE_APPS_SCRIPT_TEMPLATE must exist');
const tpl = tplMatch[1];

assert.doesNotMatch(tpl, new RegExp(LEGACY_SHEET_ID), 'Template must not reference legacy sheet ID');
assert.doesNotMatch(tpl, new RegExp(LEGACY_SCRIPT_ID), 'Template must not reference legacy script ID');
assert.doesNotMatch(tpl, /Jyoti|ज्योति|MJ\/SL\//, 'Template must not contain legacy store/demo data');

new Function(tpl);

for (const tab of ['Invoices', 'Ledger', 'Customers', 'Inventory', 'Vendors', 'VendorLedger']) {
  assert.ok(tpl.includes(`name: '${tab}'`), `Template must define ${tab} tab`);
}

assert.ok(tpl.includes('LockService.getScriptLock()'), 'Apps Script doPost must acquire script lock');
assert.ok(tpl.includes('numOrFallback('), 'Apps Script doGet must preserve zero paid/due amounts');
assert.ok(syncSrc.includes('createSyncSerializer()'), 'Frontend sync must serialize concurrent sync calls');

console.log('All DEN-LEN clean config & template checks passed.');
