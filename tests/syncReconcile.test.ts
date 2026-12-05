import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  createSyncSerializer,
  findUnclaimedContactMatch,
  getVendorBillTombstoneKeys,
  matchesCustomerLedgerEntry,
  matchesVendorLedgerEntry,
  mergeTombstoneLists,
  normalizeInvoiceNumber,
  reconcileCustomers,
  reconcileVendors,
  sanitizeVendorLedgersForSync,
  type ReconcileStore
} from '../src/utils/syncReconcile.ts';
import type { Customer, Vendor, VendorLedgerEntry } from '../src/types';

function createMemoryStore<T extends { id?: number; updatedAt?: number }>(initial: T[] = []): ReconcileStore<T> & { rows: T[] } {
  let nextId = initial.reduce((max, r) => Math.max(max, r.id || 0), 0) + 1;
  const rows = initial.map((r) => ({ ...r }));
  return {
    rows,
    async toArray() {
      return rows.map((r) => ({ ...r }));
    },
    async add(row) {
      const id = nextId++;
      rows.push({ ...(row as T), id });
      return id;
    },
    async update(id, patch) {
      const idx = rows.findIndex((r) => r.id === id);
      if (idx >= 0) rows[idx] = { ...rows[idx], ...patch };
    },
    async delete(id) {
      const idx = rows.findIndex((r) => r.id === id);
      if (idx >= 0) rows.splice(idx, 1);
    }
  };
}

test('reconcileVendors keeps separate suppliers that share the same mobile number', async () => {
  const store = createMemoryStore<Vendor>([
    {
      id: 1,
      name: 'Nilesh ji',
      firmName: 'Kanhalal',
      mobile: '8765456789',
      category: 'Sweets and snack',
      currentBalance: 10828,
      totalPurchased: 20008,
      totalPaid: 9180,
      createdAt: 1000,
      updatedAt: 1000
    }
  ]);

  await reconcileVendors(
    store,
    [
      {
        name: 'Nilesh ji',
        firmName: 'Kanhalal',
        mobile: '8765456789',
        category: 'Sweets and snack',
        currentBalance: 10828,
        totalPurchased: 20008,
        totalPaid: 9180
      },
      {
        name: 'Charan',
        firmName: 'Campa cola',
        mobile: '8765456789',
        category: 'Soft drinks',
        currentBalance: 0,
        totalPurchased: 0,
        totalPaid: 0
      }
    ],
    undefined,
    50_000
  );

  assert.equal(store.rows.length, 2);
  const nilesh = store.rows.find((v) => v.name === 'Nilesh ji');
  const charan = store.rows.find((v) => v.name === 'Charan');
  assert.ok(nilesh);
  assert.equal(nilesh.firmName, 'Kanhalal');
  assert.equal(nilesh.currentBalance, 10828);
  assert.ok(charan);
  assert.equal(charan.firmName, 'Campa cola');
  assert.equal(charan.currentBalance, 0);
});

test('reconcileVendors heals previously duplicated rows when cloud has distinct suppliers', async () => {
  const store = createMemoryStore<Vendor>([
    { id: 1, name: 'Charan', firmName: 'Campa cola', mobile: '8765456789', currentBalance: 0, createdAt: 1000, updatedAt: 1000 },
    { id: 2, name: 'Charan', firmName: 'Campa cola', mobile: '8765456789', currentBalance: 0, createdAt: 1000, updatedAt: 1000 }
  ]);

  await reconcileVendors(
    store,
    [
      { name: 'Nilesh ji', firmName: 'Kanhalal', mobile: '8765456789', currentBalance: 10828, totalPurchased: 20008, totalPaid: 9180 },
      { name: 'Charan', firmName: 'Campa cola', mobile: '8765456789', currentBalance: 0, totalPurchased: 0, totalPaid: 0 }
    ],
    undefined,
    50_000
  );

  assert.equal(store.rows.length, 2);
  assert.equal(store.rows.filter((v) => v.name === 'Charan').length, 1);
  assert.equal(store.rows.find((v) => v.name === 'Nilesh ji')?.firmName, 'Kanhalal');
});

test('reconcileCustomers keeps distinct customers sharing a phone and cleans stale records on empty sheet', async () => {
  const store = createMemoryStore<Customer>([
    { id: 1, name: 'Amit', mobile: '9999999999', creditLimit: 2000, currentBalance: 500, riskLevel: 'safe', createdAt: 1000, updatedAt: 1000 }
  ]);

  await reconcileCustomers(
    store,
    [
      { name: 'Amit', mobile: '9999999999', currentBalance: 500 },
      { name: 'Sumit', mobile: '9999999999', currentBalance: 1200 }
    ],
    undefined,
    50_000
  );
  assert.equal(store.rows.length, 2);
  assert.equal(store.rows.find((c) => c.name === 'Amit')?.currentBalance, 500);
  assert.equal(store.rows.find((c) => c.name === 'Sumit')?.currentBalance, 1200);

  // Add a fresh local customer (< 10s old) and simulate empty sheet after >10s: stale rows are cleared, fresh kept
  const freshId = await store.add({
    name: 'Fresh Local',
    mobile: '8888888888',
    creditLimit: 2000,
    currentBalance: 0,
    riskLevel: 'safe',
    createdAt: 62_000,
    updatedAt: 62_000
  });
  await reconcileCustomers(store, [], undefined, 65_000);
  assert.deepEqual(store.rows.map((r) => r.id), [freshId]);
});

test('findUnclaimedContactMatch refuses to overwrite a named record when only mobile matches', () => {
  const match = findUnclaimedContactMatch(
    [{ id: 1, name: 'Nilesh ji', firmName: 'Kanhalal', mobile: '8765456789' }],
    new Set(),
    'Charan',
    '8765456789',
    'Campa cola'
  );
  assert.equal(match, undefined);
});

test('matchesVendorLedgerEntry and matchesCustomerLedgerEntry handle orphaned synced IDs and firm labels', () => {
  const vendor = { id: 4, name: 'Nilesh ji', firmName: 'Kanhalal' };
  assert.equal(matchesVendorLedgerEntry(vendor, { vendorId: 4, vendorName: 'Other' }), true);
  assert.equal(matchesVendorLedgerEntry(vendor, { vendorId: 0, vendorName: 'Nilesh ji' }), true);
  assert.equal(matchesVendorLedgerEntry(vendor, { vendorId: 0, vendorName: 'Kanhalal (Nilesh ji)' }), true);
  assert.equal(matchesVendorLedgerEntry(vendor, { vendorId: 0, vendorName: 'Charan' }), false);

  const customer = { id: 7, name: 'Ramesh' };
  assert.equal(matchesCustomerLedgerEntry(customer, { customerId: 7, customerName: 'X' }), true);
  assert.equal(matchesCustomerLedgerEntry(customer, { customerId: 0, customerName: ' ramesh ' }), true);
  assert.equal(matchesCustomerLedgerEntry(customer, { customerId: 0, customerName: 'Suresh' }), false);
});

test('createSyncSerializer prevents overlapping calls from posting the same unsynced record twice', async () => {
  const runSerialized = createSyncSerializer();
  const rows = [{ id: 1, syncedToGoogle: false }];
  let postCount = 0;

  async function pushOnce() {
    return runSerialized(async () => {
      const unsynced = rows.filter((r) => !r.syncedToGoogle);
      if (unsynced.length === 0) return 0;
      await new Promise((r) => setTimeout(r, 20));
      postCount++;
      unsynced.forEach((r) => { r.syncedToGoogle = true; });
      return unsynced.length;
    });
  }

  const [first, second] = await Promise.all([pushOnce(), pushOnce()]);
  assert.equal(postCount, 1);
  assert.equal(first, 1);
  assert.equal(second, 0);
});

test('sanitizeVendorLedgersForSync strips billImageUrl without mutating source objects', () => {
  const entry: VendorLedgerEntry = {
    id: 1,
    vendorId: 2,
    vendorName: 'Nilesh ji',
    type: 'PURCHASE',
    amount: 4880,
    paidAmount: 1000,
    dueAmount: 3880,
    description: 'Sweets',
    runningBalance: 3880,
    billImageUrl: 'data:image/jpeg;base64,HUGE_STRING',
    createdAt: 1234
  };
  const sanitized = sanitizeVendorLedgersForSync([entry]);
  assert.equal('billImageUrl' in sanitized[0], false);
  assert.equal(entry.billImageUrl, 'data:image/jpeg;base64,HUGE_STRING');
});

test('GOOGLE_APPS_SCRIPT_TEMPLATE writes VendorLedger, prevents duplicates, and preserves 0 dueAmount on CASH bills', () => {
  const syncSrc = fs.readFileSync(new URL('../src/utils/googleSheetsSync.ts', import.meta.url), 'utf8');
  const match = syncSrc.match(/export const GOOGLE_APPS_SCRIPT_TEMPLATE = `([\s\S]*?)\n`;/);
  assert.ok(match);

  // Minimal in-memory Google Apps Script runtime mock
  const sheets = new Map<string, any[][]>();
  let ssName = 'Untitled spreadsheet';

  function makeSheet(name: string) {
    if (!sheets.has(name)) sheets.set(name, []);
    let currentName = name;
    const api = {
      getName: () => currentName,
      setName: (next: string) => {
        const data = sheets.get(currentName) || [];
        sheets.delete(currentName);
        currentName = next;
        sheets.set(next, data);
      },
      getLastRow: () => (sheets.get(currentName) || []).length,
      getLastColumn: () => {
        const rows = sheets.get(currentName) || [];
        return rows.reduce((m, r) => Math.max(m, r.length), 0);
      },
      appendRow: (row: any[]) => {
        sheets.get(currentName)!.push([...row]);
      },
      clear: () => {
        sheets.set(currentName, []);
      },
      clearContents: () => {
        sheets.set(currentName, []);
      },
      getRange: (r: number, c: number, numRows: number, numCols: number) => ({
        getValues: () => {
          const data = sheets.get(currentName) || [];
          const out: any[][] = [];
          for (let i = 0; i < numRows; i++) {
            const row = data[r - 1 + i] || [];
            const slice: any[] = [];
            for (let j = 0; j < numCols; j++) {
              slice.push(row[c - 1 + j] !== undefined ? row[c - 1 + j] : '');
            }
            out.push(slice);
          }
          return out;
        },
        setValues: (vals: any[][]) => {
          const data = sheets.get(currentName)!;
          for (let i = 0; i < vals.length; i++) {
            const targetRowIdx = r - 1 + i;
            while (data.length <= targetRowIdx) data.push([]);
            for (let j = 0; j < vals[i].length; j++) {
              data[targetRowIdx][c - 1 + j] = vals[i][j];
            }
          }
        }
      }),
      deleteRow: (rowIndex1Based: number) => {
        sheets.get(currentName)!.splice(rowIndex1Based - 1, 1);
      }
    };
    return api;
  }

  const ssMock = {
    getName: () => ssName,
    setName: (n: string) => { ssName = n; },
    getUrl: () => 'https://docs.google.com/spreadsheets/d/test-sheet/edit',
    getSheetByName: (n: string) => (sheets.has(n) ? makeSheet(n) : null),
    insertSheet: (n: string) => makeSheet(n)
  };

  const sandbox = {
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ssMock,
      openById: () => ssMock,
      flush: () => {}
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (txt: string) => ({
        setMimeType: () => ({ getContent: () => txt })
      })
    },
    LockService: {
      getScriptLock: () => ({
        waitLock: () => {},
        releaseLock: () => {}
      })
    },
    Logger: { log: () => {} }
  };

  const fn = new Function(
    'SpreadsheetApp',
    'ContentService',
    'LockService',
    'Logger',
    `${match[1]}; return { doGet, doPost, setupAllTabsNow };`
  );
  const gas = fn(sandbox.SpreadsheetApp, sandbox.ContentService, sandbox.LockService, sandbox.Logger);

  // 1. Setup clean template creates 6 tabs + dashboard with headers only (0 data rows)
  gas.setupAllTabsNow();
  assert.equal(sheets.get('Invoices')!.length, 1);
  assert.equal(sheets.get('VendorLedger')!.length, 1);

  // 2. doPost writes CASH invoice (dueAmount = 0) + Vendors + VendorLedger (PURCHASE & PAYMENT)
  const postPayload = {
    action: 'SYNC_FULL',
    invoices: [
      {
        invoiceNumber: 'MJ/SL/674',
        customerName: 'Walk-in',
        subtotal: 700,
        discount: 0,
        grandTotal: 700,
        paidAmount: 700,
        dueAmount: 0,
        paymentMethod: 'CASH',
        items: [{ nameEn: 'Kaju Katli', nameHi: 'Kaju Katli', unit: 'KG', quantity: 1, unitPrice: 700 }],
        createdAt: 1795695670000
      }
    ],
    vendors: [
      { name: 'Nilesh ji', firmName: 'Kanhalal', mobile: '8765456789', currentBalance: 3880, totalPurchased: 4880, totalPaid: 1000 },
      { name: 'Charan', firmName: 'Campa cola', mobile: '8765456789', currentBalance: 0, totalPurchased: 0, totalPaid: 0 }
    ],
    vendorLedgers: [
      { vendorName: 'Nilesh ji', type: 'PURCHASE', amount: 4880, paidAmount: 0, dueAmount: 4880, billNumber: 'BILL-1', description: 'Sweets', runningBalance: 4880, createdAt: 1795695600000 },
      { vendorName: 'Nilesh ji', type: 'PAYMENT', amount: 1000, paidAmount: 1000, dueAmount: 0, description: 'Cash paid', runningBalance: 3880, createdAt: 1795695650000 },
      { vendorName: 'Nilesh ji', type: 'PAYMENT', amount: 1000, paidAmount: 1000, dueAmount: 0, description: 'Second cash paid', runningBalance: 2880, createdAt: 1795695690000 }
    ]
  };
  gas.doPost({ postData: { contents: JSON.stringify(postPayload) } });
  // Re-posting identical payload must not duplicate rows
  gas.doPost({ postData: { contents: JSON.stringify(postPayload) } });

  assert.equal(sheets.get('Invoices')!.length, 2); // header + 1 invoice
  assert.equal(sheets.get('Vendors')!.length, 3); // header + 2 vendors
  assert.equal(sheets.get('VendorLedger')!.length, 4); // header + 1 purchase + 2 distinct payments

  // 3. doGet PULL returns exact 0 dueAmount and all 3 VendorLedger entries
  const pullRes = JSON.parse(gas.doGet({ parameter: { action: 'PULL' } }).getContent());
  assert.equal(pullRes.status, 'success');
  assert.equal(pullRes.invoices[0].dueAmount, 0);
  assert.equal(pullRes.invoices[0].paidAmount, 700);
  assert.equal(pullRes.vendors.length, 2);
  assert.equal(pullRes.vendorLedgers.length, 3);
  assert.equal(pullRes.vendorLedgers[1].runningBalance, 3880);

  // 4. Test duplicate invoice payload elimination (e.g. MJ/SL/715 sent twice in same payload)
  const dupPayload = {
    action: 'SYNC_PENDING',
    invoices: [
      {
        invoiceNumber: 'MJ/SL/715',
        customerName: 'Niket',
        customerMobile: '8050832752',
        subtotal: 50,
        discount: 0,
        grandTotal: 50,
        paidAmount: 0,
        dueAmount: 50,
        paymentMethod: 'CREDIT',
        items: [{ itemId: 81, nameEn: '3pin sokit', nameHi: '3पिन शौक़ीत', unit: 'PIECE', quantity: 1, unitPrice: 25 }],
        createdAt: 1795695700000
      },
      {
        invoiceNumber: 'MJ/SL/715',
        customerName: 'Niket',
        customerMobile: '8050832752',
        subtotal: 50,
        discount: 0,
        grandTotal: 50,
        paidAmount: 0,
        dueAmount: 50,
        paymentMethod: 'CREDIT',
        items: [{ itemId: 81, nameEn: '3pin sokit', nameHi: '3पिन शौक़ीत', unit: 'PIECE', quantity: 1, unitPrice: 25 }],
        createdAt: 1795695700000
      }
    ]
  };
  gas.doPost({ postData: { contents: JSON.stringify(dupPayload) } });
  assert.equal(sheets.get('Invoices')!.length, 3); // header + INV-1 + MJ/SL/715 (exactly 1 row for MJ/SL/715, NOT 2)

  // 5. Test CLEAN_DUPLICATES action
  const cleanRes = JSON.parse(gas.doGet({ parameter: { action: 'CLEAN_DUPLICATES' } }).getContent());
  assert.equal(cleanRes.status, 'success');
  assert.equal(sheets.get('Invoices')!.length, 3);

  // 6. Test Categories and Settings sync via GOOGLE_APPS_SCRIPT_TEMPLATE
  const catAndSettingsPayload = {
    action: 'SYNC_PENDING',
    categories: [
      { id: 'cat_puja_path_5727', nameHi: 'पूजा पाठ', nameEn: 'Puja Path', isDefault: false },
      { id: 'dal_pulses', nameHi: 'दाल व दलहन', nameEn: 'Dal & Pulses', isDefault: true }
    ],
    settings: {
      shopName: 'M/S JYOTI GENERAL STORE',
      shopNameHi: 'ज्योति जनरल स्टोर',
      mobile: '8050832752',
      upiId: '8050832752@ybl'
    }
  };
  gas.doPost({ postData: { contents: JSON.stringify(catAndSettingsPayload) } });

  // Verify Categories and Settings tabs were created and populated
  assert.ok(sheets.has('Categories'), 'Categories sheet should exist');
  assert.ok(sheets.has('Settings'), 'Settings sheet should exist');
  assert.equal(sheets.get('Categories')!.length, 3); // header + 2 categories
  assert.ok(sheets.get('Settings')!.length >= 5); // header + 4 settings

  // Verify doGet PULL returns categories and settings
  const pullWithCatsAndSettings = JSON.parse(gas.doGet({ parameter: { action: 'PULL' } }).getContent());
  assert.equal(pullWithCatsAndSettings.status, 'success');
  assert.equal(pullWithCatsAndSettings.categories.length, 2);
  assert.equal(pullWithCatsAndSettings.categories[0].id, 'cat_puja_path_5727');
  assert.equal(pullWithCatsAndSettings.settings.mobile, '8050832752');
  assert.equal(pullWithCatsAndSettings.settings.upiId, '8050832752@ybl');
  assert.equal(pullWithCatsAndSettings.settings.shopName, 'M/S JYOTI GENERAL STORE');

  // 7. Test DELETE_INVOICE and DELETE_VENDOR_BILL remove rows permanently from Google Sheet
  const delInvRes = JSON.parse(
    gas.doPost({ postData: { contents: JSON.stringify({ action: 'DELETE_INVOICE', invoiceNumber: 'den-101' }) } }).getContent()
  );
  assert.equal(delInvRes.status, 'success');
  const pullAfterInvDelete = JSON.parse(gas.doGet({ parameter: { action: 'PULL' } }).getContent());
  assert.equal(pullAfterInvDelete.invoices.some((i: any) => i.invoiceNumber === 'DEN-101'), false);

  const delVBRes = JSON.parse(
    gas.doPost({
      postData: {
        contents: JSON.stringify({
          action: 'DELETE_VENDOR_BILL',
          vendorName: 'Nilesh ji',
          billNumber: '4780'
        })
      }
    }).getContent()
  );
  assert.equal(delVBRes.status, 'success');
  const pullAfterVBDelete = JSON.parse(gas.doGet({ parameter: { action: 'PULL' } }).getContent());
  assert.equal(pullAfterVBDelete.vendorLedgers.some((v: any) => v.billNumber === '4780'), false);
});

test('tombstone helpers normalize keys, deduplicate merges, and guard fresh local balances', async () => {
  assert.equal(normalizeInvoiceNumber(' mj/sl/729 '), 'MJ/SL/729');
  const vbKeys = getVendorBillTombstoneKeys({
    vendorName: ' Nilesh Ji ',
    type: 'purchase',
    amount: 4880,
    billNumber: ' b-102 ',
    description: 'Flour'
  });
  assert.ok(vbKeys.includes('VB:nilesh ji:B-102'));
  assert.ok(vbKeys.includes('VB_AMT:nilesh ji:PURCHASE:4880:Flour'));

  const merged = mergeTombstoneLists(['MJ/SL/700', 'DEN-1'], 'DEN-1, MJ/SL/729, ', undefined);
  assert.deepEqual(merged, ['MJ/SL/700', 'DEN-1', 'MJ/SL/729']);

  // Freshly updated customer balance (<10s) must not be reverted by stale cloud pull
  const custStore = createMemoryStore<Customer>([
    { id: 1, name: 'Ramesh', mobile: '9999999999', creditLimit: 2000, currentBalance: 0, riskLevel: 'safe', createdAt: 1000, updatedAt: 48_000 }
  ]);
  await custStore;
  await reconcileCustomers(
    custStore,
    [{ name: 'Ramesh', mobile: '9999999999', currentBalance: 500 }],
    undefined,
    50_000
  );
  assert.equal(custStore.rows[0].currentBalance, 0);
});

test('isHistoricalPastInvoice & exact historical invoice dates prevent Nov bills from leaking into Dec 1', async () => {
  const {
    isHistoricalPastInvoice,
    getExactHistoricalInvoiceTimestamp,
    getVendorLedgerDedupKey
  } = await import('../src/utils/syncReconcile.ts');

  // Historical invoices through Nov 30, 2026 (up to MJ/SL/729)
  assert.equal(isHistoricalPastInvoice('DEN-1001'), true);
  assert.equal(isHistoricalPastInvoice('INV-1001'), true);
  assert.equal(isHistoricalPastInvoice('MJ/SL/671'), true);
  assert.equal(isHistoricalPastInvoice('MJ/SL/716'), true);
  assert.equal(isHistoricalPastInvoice('MJ/SL/728'), true);
  assert.equal(isHistoricalPastInvoice('MJ/SL/729'), true);

  // Dec 1+ new invoices
  assert.equal(isHistoricalPastInvoice('MJ/SL/730'), false);

  // Exact timestamp checks (all must fall before Dec 1, 2026 00:00 IST)
  const dec1Start = Date.parse('2026-12-01T00:00:00+05:30');
  assert.equal(getExactHistoricalInvoiceTimestamp('DEN-1001'), Date.parse('2026-11-19T13:02:31+05:30'));
  assert.equal(getExactHistoricalInvoiceTimestamp('MJ/SL/716'), Date.parse('2026-11-28T11:27:52+05:30'));
  assert.equal(getExactHistoricalInvoiceTimestamp('MJ/SL/729'), Date.parse('2026-11-30T12:21:47+05:30'));
  assert.ok((getExactHistoricalInvoiceTimestamp('MJ/SL/729') || 0) < dec1Start);
  assert.equal(getExactHistoricalInvoiceTimestamp('MJ/SL/730'), undefined);

  // VendorLedger dedup key ignores blank vs undefined billNumber and trims whitespace/case
  const k1 = getVendorLedgerDedupKey({
    vendorName: ' SATISH CHAUDHARY ',
    type: 'PURCHASE',
    amount: 1000,
    billNumber: '',
    description: 'माल खरीद: थाली 30'
  });
  const k2 = getVendorLedgerDedupKey({
    vendorName: 'satish chaudhary',
    type: 'purchase',
    amount: 1000,
    description: 'माल खरीद: थाली 30'
  });
  assert.equal(k1, k2);
});

test('validateCustomerMobile requires 10-digit mobile on creation and prevents duplicates across normalization', async () => {
  const { normalizeMobileDigits, validateCustomerMobile } = await import('../src/utils/syncReconcile.ts');

  assert.equal(normalizeMobileDigits('+91 85798 81958'), '8579881958');
  assert.equal(normalizeMobileDigits('08579881958'), '8579881958');

  const existing = [
    { id: 1, name: 'मनीष झा', mobile: '8579881958' },
    { id: 2, name: 'भिट्ठा वाली', mobile: '-' }
  ];

  // Blank or dummy mobile rejected on create
  assert.equal(validateCustomerMobile({ mobile: '', existingCustomers: existing, isEdit: false }).ok, false);
  assert.equal(validateCustomerMobile({ mobile: '0000000000', existingCustomers: existing, isEdit: false }).ok, false);
  assert.equal(validateCustomerMobile({ mobile: '12345', existingCustomers: existing, isEdit: false }).ok, false);

  // Duplicate mobile rejected even with +91 prefix
  const dupRes = validateCustomerMobile({ mobile: '+91 8579881958', existingCustomers: existing, isEdit: false });
  assert.equal(dupRes.ok, false);
  assert.ok(dupRes.error?.includes('मनीष झा'));

  // Same customer editing their own number is allowed
  const selfEdit = validateCustomerMobile({ mobile: '8579881958', existingCustomers: existing, excludeId: 1, isEdit: true });
  assert.equal(selfEdit.ok, true);
  assert.equal(selfEdit.mobile, '8579881958');

  // New unique valid 10-digit number allowed
  const okNew = validateCustomerMobile({ mobile: '9911223344', existingCustomers: existing, isEdit: false });
  assert.equal(okNew.ok, true);
  assert.equal(okNew.mobile, '9911223344');

  const { resolveCustomerAlias, computeManishJhaNetDue, matchesCustomerLedgerEntry } = await import('../src/utils/syncReconcile.ts');
  const known = new Set(['मनीष झा', 'रितेश चौधरी']);
  assert.equal(resolveCustomerAlias('MANISH JHA', known), 'मनीष झा');
  assert.equal(resolveCustomerAlias(' manish jha ', known), 'मनीष झा');
  assert.equal(resolveCustomerAlias('रितेश चौधरी', known), 'रितेश चौधरी');

  // matchesCustomerLedgerEntry resolves MANISH JHA alias against मनीष झा customer
  assert.equal(
    matchesCustomerLedgerEntry({ id: 5, name: 'मनीष झा' }, { customerName: 'MANISH JHA' }),
    true
  );

  // computeManishJhaNetDue sums non-deleted Manish bills (including alias & ID match) minus ₹80 settled MJ/SL/673
  const manishInvoices = [
    { invoiceNumber: 'MJ/SL/673', customerName: 'MANISH JHA', dueAmount: 80 },
    { invoiceNumber: 'MJ/SL/674', customerName: 'manish jha', dueAmount: 80 },
    { invoiceNumber: 'MJ/SL/709', customerName: 'मनीष झा', dueAmount: 538 },
    { invoiceNumber: 'MJ/SL/710', customerName: 'मनीष झा', dueAmount: 185 },
    { invoiceNumber: 'MJ/SL/711', customerName: 'मनीष झा', dueAmount: 2385 },
    { invoiceNumber: 'MJ/SL/712', customerName: 'मनीष झा', dueAmount: 15 },
    { invoiceNumber: 'MJ/SL/713', customerName: 'मनीष झा', dueAmount: 185 },
    { invoiceNumber: 'MJ/SL/718', customerName: 'मनीष झा', dueAmount: 280 },
    { invoiceNumber: 'MJ/SL/724', customerName: 'मनीष झा', dueAmount: 80 },
    { invoiceNumber: 'MJ/SL/726', customerName: 'मनीष झा', dueAmount: 225 },
    { invoiceNumber: 'MJ/SL/708', customerName: 'मनीष झा', dueAmount: 999 }, // tombstoned
    { invoiceNumber: 'DEN-1005', customerName: 'मनीष झा', dueAmount: 270 }, // tombstoned
    { invoiceNumber: 'INV-1001', customerName: 'मनीष झा', dueAmount: 500 }  // sample invoice
  ];
  const deletedSet = new Set(['MJ/SL/708', 'DEN-1005', 'DEN-1006', 'MJ/SL/732']);
  assert.equal(computeManishJhaNetDue(manishInvoices, deletedSet, 5), 3973);
});

test('reconcileCustomers never deletes un-synced local customers even after 60s grace period', async () => {
  const nowTs = 10_000_000;
  const store = createMemoryStore<Customer>([
    {
      id: 1,
      name: 'नया ग्राहक',
      mobile: '9876500001',
      creditLimit: 2000,
      currentBalance: 0,
      riskLevel: 'safe',
      syncedToGoogle: false,
      createdAt: nowTs - 120_000,
      updatedAt: nowTs - 120_000
    },
    {
      id: 2,
      name: 'पुराना हटाया गया',
      mobile: '9876500002',
      creditLimit: 2000,
      currentBalance: 0,
      riskLevel: 'safe',
      syncedToGoogle: true,
      createdAt: nowTs - 120_000,
      updatedAt: nowTs - 120_000
    },
    {
      id: 3,
      name: 'मनीष झा',
      mobile: '8579881958',
      creditLimit: 3000,
      currentBalance: 3893,
      riskLevel: 'danger',
      syncedToGoogle: false,
      createdAt: nowTs - 120_000,
      updatedAt: nowTs - 120_000
    }
  ]);

  await reconcileCustomers(
    store,
    [{ name: 'मनीष झा', mobile: '8579881958', creditLimit: 2000, currentBalance: 0, riskLevel: 'safe' }],
    undefined,
    nowTs
  );

  // Un-synced customer #1 must survive even though absent from cloud and >60s old
  assert.ok(store.rows.find((c) => c.id === 1 && c.name === 'नया ग्राहक'));
  // Already-synced customer #2 absent from cloud >60s old is pruned
  assert.equal(store.rows.find((c) => c.id === 2), undefined);
  // Un-synced edit on #3 is preserved against stale cloud data
  const manish = store.rows.find((c) => c.id === 3);
  assert.equal(manish?.creditLimit, 3000);
  assert.equal(manish?.currentBalance, 3893);

  // getNextInvoiceNumber skips over tombstoned deleted invoice numbers
  const { getNextInvoiceNumber } = await import('../src/utils/syncReconcile.ts');
  assert.equal(
    getNextInvoiceNumber(['MJ/SL/728', 'MJ/SL/729'], ['MJ/SL/730', 'MJ/SL/731', 'MJ/SL/732']),
    'MJ/SL/733'
  );
  assert.equal(getNextInvoiceNumber([], []), 'MJ/SL/671');
});

test('demo customer cleanup, Manish net balance recovery, swapped Dec dates, and CREDIT dedup keys', async () => {
  const {
    INITIAL_CLEANUP_CUSTOMER_NAMES,
    computeManishJhaNetDue,
    fixSwappedDecemberTimestamp,
    getCustomerLedgerDedupKey
  } = await import('../src/utils/syncReconcile.ts');
  assert.ok(INITIAL_CLEANUP_CUSTOMER_NAMES.includes('सुनील गुप्ता (दुकान वाले)'));

  // computeManishJhaNetDue heals even when sheet fell back to ₹90 and accounts for post-repair CREDIT payments
  const manishAfter738 = [
    { invoiceNumber: 'MJ/SL/673', customerName: 'MANISH JHA', dueAmount: 80 },
    { invoiceNumber: 'MJ/SL/674', customerName: 'manish jha', dueAmount: 80 },
    { invoiceNumber: 'MJ/SL/709', customerName: 'मनीष झा', dueAmount: 538 },
    { invoiceNumber: 'MJ/SL/710', customerName: 'मनीष झा', dueAmount: 185 },
    { invoiceNumber: 'MJ/SL/711', customerName: 'मनीष झा', dueAmount: 2385 },
    { invoiceNumber: 'MJ/SL/712', customerName: 'मनीष झा', dueAmount: 15 },
    { invoiceNumber: 'MJ/SL/713', customerName: 'मनीष झा', dueAmount: 185 },
    { invoiceNumber: 'MJ/SL/718', customerName: 'मनीष झा', dueAmount: 280 },
    { invoiceNumber: 'MJ/SL/724', customerName: 'मनीष झा', dueAmount: 80 },
    { invoiceNumber: 'MJ/SL/726', customerName: 'मनीष झा', dueAmount: 225 },
    { invoiceNumber: 'MJ/SL/738', customerName: 'मनीष झा', dueAmount: 90 }
  ];
  const deletedWith673 = new Set(['MJ/SL/708', 'DEN-1005', 'DEN-1006', 'MJ/SL/732', 'MJ/SL/673']);
  assert.equal(computeManishJhaNetDue(manishAfter738, deletedWith673, 5), 4063);
  assert.equal(
    computeManishJhaNetDue(manishAfter738, deletedWith673, 5, [
      // Legacy exact-zero credit rows are skipped
      { customerName: 'मनीष झा', type: 'CREDIT', amount: 80, runningBalance: 0, syncedToGoogle: true },
      // Real new payment reduces balance
      { customerName: 'मनीष झा', type: 'CREDIT', amount: 500, runningBalance: 3563, syncedToGoogle: true }
    ]),
    3563
  );

  // fixSwappedDecemberTimestamp restores Feb 12, 2026 (from "02/12/2026") to Dec 2, 2026
  const swappedFeb12 = new Date(2026, 1, 12, 10, 30, 0).getTime();
  const fixedDec2 = new Date(fixSwappedDecemberTimestamp(swappedFeb12));
  assert.equal(fixedDec2.getFullYear(), 2026);
  assert.equal(fixedDec2.getMonth(), 11);
  assert.equal(fixedDec2.getDate(), 2);

  // getCustomerLedgerDedupKey keeps two separate CREDIT payments of the same amount on different minutes
  const k1 = getCustomerLedgerDedupKey({
    customerName: 'मनीष झा',
    type: 'CREDIT',
    amount: 500,
    paymentMode: 'CASH',
    description: 'नकद भुगतान जमा किया',
    createdAt: 1796360000000
  });
  const k2 = getCustomerLedgerDedupKey({
    customerName: 'मनीष झा',
    type: 'CREDIT',
    amount: 500,
    paymentMode: 'CASH',
    description: 'नकद भुगतान जमा किया',
    createdAt: 1796360120000
  });
  assert.notEqual(k1, k2);

  // reconcileDebitLedgerWithInvoice drops stale DEBIT rows on paid bills (dueAmount=0) and aligns edited dues
  const { reconcileDebitLedgerWithInvoice } = await import('../src/utils/syncReconcile.ts');
  assert.deepEqual(
    reconcileDebitLedgerWithInvoice({ type: 'DEBIT', amount: 65 }, { dueAmount: 0 }),
    { keep: false, amount: 0 }
  );
  assert.deepEqual(
    reconcileDebitLedgerWithInvoice({ type: 'DEBIT', amount: 170 }, { dueAmount: 185 }),
    { keep: true, amount: 185 }
  );
  assert.deepEqual(
    reconcileDebitLedgerWithInvoice({ type: 'CREDIT', amount: 150 }, { dueAmount: 0 }),
    { keep: true, amount: 150 }
  );

  // getLegacyManishCreditTimestamp pins legacy 560/80/125 credits to Nov 2026 so they never show as today
  const { getLegacyManishCreditTimestamp, LEGACY_NOV_18_CREDIT_TS, LEGACY_NOV_26_CREDIT_TS } = await import(
    '../src/utils/syncReconcile.ts'
  );
  assert.equal(
    getLegacyManishCreditTimestamp({
      customerName: 'मनीष झा',
      type: 'CREDIT',
      amount: 560,
      runningBalance: 0,
      description: 'नकद भुगतान जमा किया',
      syncedToGoogle: true
    }),
    LEGACY_NOV_18_CREDIT_TS
  );
  assert.equal(
    getLegacyManishCreditTimestamp({
      customerName: 'MANISH JHA',
      type: 'CREDIT',
      amount: 125,
      runningBalance: 0,
      description: 'नकद भुगतान जमा किया',
      syncedToGoogle: true
    }),
    LEGACY_NOV_26_CREDIT_TS
  );
  assert.equal(
    getLegacyManishCreditTimestamp({
      customerName: 'मनीष झा',
      type: 'CREDIT',
      amount: 500,
      runningBalance: 3618,
      description: 'नकद भुगतान जमा किया',
      syncedToGoogle: true
    }),
    undefined
  );
});
