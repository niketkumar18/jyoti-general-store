import type { Customer, LedgerEntry, Vendor, VendorLedgerEntry } from '../types';

export interface ReconcileStore<T extends { id?: number; updatedAt?: number }> {
  toArray: () => Promise<T[]>;
  add: (row: Omit<T, 'id'>) => Promise<number>;
  update: (id: number, patch: Partial<T>) => Promise<unknown>;
  delete: (id: number) => Promise<unknown>;
}

/**
 * Creates a promise-chain mutex so concurrent sync calls run strictly one at a time.
 */
export function createSyncSerializer() {
  let tail: Promise<unknown> = Promise.resolve();
  return function runSerialized<T>(task: () => Promise<T>): Promise<T> {
    const next = tail.then(task, task);
    tail = next.catch(() => undefined);
    return next;
  };
}

export function sanitizeVendorLedgersForSync(entries: VendorLedgerEntry[]) {
  return entries.map(({ billImageUrl: _img, ...rest }) => rest);
}

/**
 * Matches a local contact (Vendor or Customer) without letting a shared phone number
 * overwrite a different named contact. Never reuses an already-claimed local id.
 */
export function findUnclaimedContactMatch<
  T extends { id?: number; name?: string; mobile?: string; firmName?: string }
>(
  localList: T[],
  claimedIds: Set<number>,
  cloudName: string,
  cloudMobile?: string,
  cloudFirmName?: string
): T | undefined {
  const targetName = cloudName.trim().toLowerCase();
  const targetFirm = (cloudFirmName || '').trim().toLowerCase();
  const targetMobile = (cloudMobile || '').trim();

  const available = localList.filter((row) => !(row.id && claimedIds.has(row.id)));

  // 1. Exact name + firmName match (strongest match for vendors)
  if (targetName && targetFirm) {
    const exactBoth = available.find(
      (row) =>
        (row.name || '').trim().toLowerCase() === targetName &&
        (row.firmName || '').trim().toLowerCase() === targetFirm
    );
    if (exactBoth) return exactBoth;
  }

  // 2. Exact name match (case-insensitive)
  if (targetName) {
    const byName = available.find(
      (row) => (row.name || '').trim().toLowerCase() === targetName
    );
    if (byName) return byName;
  }

  // 3. Mobile match ONLY when the local row has no conflicting name
  if (targetMobile && targetMobile !== '0000000000' && targetMobile !== '-') {
    return available.find((row) => {
      const localMob = String(row.mobile || '').trim();
      const localName = String(row.name || '').trim().toLowerCase();
      return localMob === targetMobile && (!localName || localName === targetName);
    });
  }

  return undefined;
}

export async function reconcileVendors(
  store: ReconcileStore<Vendor>,
  cloudVendors: Array<Partial<Vendor> & { name?: string }>,
  onDeleteVendor?: (vendor: Vendor) => Promise<void>,
  nowTs = Date.now()
): Promise<number> {
  const allLocal = await store.toArray();
  const claimedIds = new Set<number>();
  let updatedCount = 0;

  for (const cloudV of cloudVendors) {
    if (!cloudV.name) continue;
    const nameTrim = String(cloudV.name).trim();
    const firmTrim = String(cloudV.firmName || '').trim();
    const mobileTrim = String(cloudV.mobile || '').trim();

    const existing = findUnclaimedContactMatch(allLocal, claimedIds, nameTrim, mobileTrim, firmTrim);

    if (existing && existing.id) {
      claimedIds.add(existing.id);
      const isLocallyFresh = Boolean(existing.updatedAt && nowTs - existing.updatedAt < 10000);
      await store.update(existing.id, {
        name: nameTrim || existing.name,
        mobile: mobileTrim || existing.mobile,
        currentBalance: isLocallyFresh
          ? existing.currentBalance
          : (cloudV.currentBalance !== undefined ? cloudV.currentBalance : existing.currentBalance),
        totalPurchased: isLocallyFresh
          ? existing.totalPurchased
          : (cloudV.totalPurchased !== undefined ? cloudV.totalPurchased : existing.totalPurchased),
        totalPaid: isLocallyFresh
          ? existing.totalPaid
          : (cloudV.totalPaid !== undefined ? cloudV.totalPaid : existing.totalPaid),
        firmName: firmTrim || existing.firmName,
        category: cloudV.category || existing.category,
        address: cloudV.address || existing.address,
        updatedAt: isLocallyFresh ? existing.updatedAt : nowTs
      });
      updatedCount++;
    } else {
      const newV: Omit<Vendor, 'id'> = {
        name: nameTrim,
        firmName: firmTrim || '',
        mobile: mobileTrim || '',
        address: cloudV.address || '',
        category: cloudV.category || 'general',
        currentBalance: cloudV.currentBalance || 0,
        totalPurchased: cloudV.totalPurchased || 0,
        totalPaid: cloudV.totalPaid || 0,
        createdAt: nowTs,
        updatedAt: nowTs
      };
      const newId = await store.add(newV);
      claimedIds.add(newId);
      allLocal.push({ ...newV, id: newId });
      updatedCount++;
    }
  }

  for (const localV of allLocal) {
    if (!localV.id) continue;
    if (claimedIds.has(localV.id)) continue;
    if (localV.updatedAt && nowTs - localV.updatedAt < 10000) continue;
    await store.delete(localV.id);
    if (onDeleteVendor) await onDeleteVendor(localV);
  }

  return updatedCount;
}

export async function reconcileCustomers(
  store: ReconcileStore<Customer>,
  cloudCustomers: Array<Partial<Customer> & { name?: string }>,
  onDeleteCustomer?: (customer: Customer) => Promise<void>,
  nowTs = Date.now()
): Promise<number> {
  const allLocal = await store.toArray();
  const claimedIds = new Set<number>();
  let updatedCount = 0;

  for (const cloudCust of cloudCustomers) {
    if (!cloudCust.name) continue;
    const nameTrim = String(cloudCust.name).trim();
    const mobileTrim = String(cloudCust.mobile || '').trim();

    const existing = findUnclaimedContactMatch(allLocal, claimedIds, nameTrim, mobileTrim);

    if (existing && existing.id) {
      claimedIds.add(existing.id);
      const isLocallyFresh = Boolean(
        existing.syncedToGoogle === false ||
        (existing.updatedAt && nowTs - existing.updatedAt < 10000)
      );
      await store.update(existing.id, {
        name: isLocallyFresh ? existing.name : (nameTrim || existing.name),
        mobile: isLocallyFresh ? existing.mobile : (mobileTrim || existing.mobile),
        currentBalance: isLocallyFresh
          ? existing.currentBalance
          : (cloudCust.currentBalance !== undefined ? cloudCust.currentBalance : existing.currentBalance),
        creditLimit: isLocallyFresh ? existing.creditLimit : (cloudCust.creditLimit || existing.creditLimit),
        riskLevel: isLocallyFresh ? existing.riskLevel : (cloudCust.riskLevel || existing.riskLevel),
        address: isLocallyFresh ? existing.address : (cloudCust.address || existing.address),
        syncedToGoogle: isLocallyFresh ? existing.syncedToGoogle : true,
        updatedAt: isLocallyFresh ? existing.updatedAt : nowTs
      });
      updatedCount++;
    } else {
      const newCust: Omit<Customer, 'id'> = {
        name: nameTrim,
        mobile: mobileTrim || '0000000000',
        address: cloudCust.address || '',
        creditLimit: cloudCust.creditLimit || 2000,
        currentBalance: cloudCust.currentBalance || 0,
        riskLevel: cloudCust.riskLevel || 'safe',
        syncedToGoogle: true,
        createdAt: nowTs,
        updatedAt: nowTs
      };
      const newId = await store.add(newCust);
      claimedIds.add(newId);
      allLocal.push({ ...newCust, id: newId });
      updatedCount++;
    }
  }

  for (const localC of allLocal) {
    if (!localC.id) continue;
    if (claimedIds.has(localC.id)) continue;
    if (localC.syncedToGoogle === false) continue;
    if (localC.updatedAt && nowTs - localC.updatedAt < 10000) continue;
    await store.delete(localC.id);
    if (onDeleteCustomer) await onDeleteCustomer(localC);
  }

  return updatedCount;
}

export function matchesVendorLedgerEntry(
  vendor: Pick<Vendor, 'id' | 'name' | 'firmName'>,
  entry: Pick<VendorLedgerEntry, 'vendorId' | 'vendorName'>
): boolean {
  if (vendor.id && entry.vendorId === vendor.id) return true;
  const entryName = (entry.vendorName || '').trim().toLowerCase();
  if (!entryName) return false;
  const candidates = [
    vendor.name?.trim().toLowerCase(),
    vendor.firmName?.trim().toLowerCase(),
    vendor.firmName && vendor.name
      ? `${vendor.firmName.trim()} (${vendor.name.trim()})`.toLowerCase()
      : ''
  ].filter(Boolean);
  return candidates.includes(entryName);
}

export function matchesCustomerLedgerEntry(
  customer: Pick<Customer, 'id' | 'name'>,
  entry: Pick<LedgerEntry, 'customerId' | 'customerName'>
): boolean {
  if (customer.id && entry.customerId === customer.id) return true;
  const targetName = normalizeCustomerName(customer.name);
  const aliasedEntryName = normalizeCustomerName(
    resolveCustomerAlias(entry.customerName, customer.name ? new Set([customer.name.trim()]) : undefined)
  );
  return Boolean(targetName && aliasedEntryName === targetName);
}

export function computeManishJhaNetDue(
  invoices: Array<{
    invoiceNumber?: string;
    customerId?: number;
    customerName?: string;
    customerMobile?: string;
    dueAmount?: number;
  }>,
  deletedInvSet: Set<string>,
  manishCustomerId?: number,
  creditLedgers: Array<{
    customerId?: number;
    customerName?: string;
    type?: string;
    amount?: number;
    invoiceNumber?: string;
    runningBalance?: number;
    syncedToGoogle?: boolean;
  }> = []
): number {
  const seenInv = new Set<string>();
  let unpaidBillsDue = 0;
  let hasBill673 = false;
  const targetNorm = normalizeCustomerName('मनीष झा');
  const aliasNorm = normalizeCustomerName('manish jha');

  const isManishNameOrId = (custId?: number, custName?: string, custMob?: string) => {
    const cNorm = normalizeCustomerName(custName);
    const mobDigits = normalizeMobileDigits(custMob);
    return (
      (manishCustomerId !== undefined && custId === manishCustomerId) ||
      cNorm === targetNorm ||
      cNorm === aliasNorm ||
      mobDigits === '8579881958'
    );
  };

  for (const inv of invoices) {
    const invNum = inv.invoiceNumber ? normalizeInvoiceNumber(inv.invoiceNumber) : '';
    if (!invNum || invNum.startsWith('INV-') || deletedInvSet.has(invNum)) continue;
    if (seenInv.has(invNum)) continue;
    if (!isManishNameOrId(inv.customerId, inv.customerName, inv.customerMobile)) continue;

    seenInv.add(invNum);
    if (invNum === 'MJ/SL/673') hasBill673 = true;
    unpaidBillsDue += Number(inv.dueAmount) || 0;
  }

  // Subtract real CREDIT payments while ignoring the 3 legacy pre-Nov-30 exact-zero settlements (560, 80, 125)
  const legacyZeroCreditsRemaining = new Set([560, 80, 125]);
  let realCredits = 0;
  for (const led of creditLedgers) {
    if (led.type !== 'CREDIT') continue;
    if (!isManishNameOrId(led.customerId, led.customerName)) continue;
    const amt = Number(led.amount) || 0;
    if (
      amt > 0 &&
      !led.invoiceNumber &&
      Number(led.runningBalance) === 0 &&
      led.syncedToGoogle !== false &&
      legacyZeroCreditsRemaining.has(amt)
    ) {
      legacyZeroCreditsRemaining.delete(amt);
      continue;
    }
    realCredits += amt;
  }

  return Math.max(0, Number((unpaidBillsDue - (hasBill673 ? 80 : 0) - realCredits).toFixed(2)));
}

export const LEGACY_NOV_18_CREDIT_TS = Date.parse('2026-11-18T13:02:31+05:30');
export const LEGACY_NOV_26_CREDIT_TS = Date.parse('2026-11-26T14:16:21+05:30');

/**
 * Returns a fixed Nov 2026 timestamp for the 3 historical Manish Jha settlement
 * CREDIT rows (₹560, ₹80, ₹125) whose sheet date cells fall back to Date.now()
 * in Apps Script, preventing them from showing up as "today" or duplicating on sync.
 */
export function getLegacyManishCreditTimestamp(entry: {
  customerName?: string;
  type?: string;
  amount?: number;
  invoiceNumber?: string;
  runningBalance?: number;
  description?: string;
  syncedToGoogle?: boolean;
}): number | undefined {
  if (entry.type !== 'CREDIT' || entry.invoiceNumber || entry.syncedToGoogle === false) {
    return undefined;
  }
  const cNorm = normalizeCustomerName(resolveCustomerAlias(entry.customerName, new Set(['मनीष झा'])));
  if (cNorm !== normalizeCustomerName('मनीष झा')) return undefined;
  const amt = Number(entry.amount) || 0;
  if (Number(entry.runningBalance) !== 0) return undefined;
  const desc = String(entry.description || '').trim();
  if (desc && desc !== 'नकद भुगतान जमा किया') return undefined;
  if (amt === 560 || amt === 80) return LEGACY_NOV_18_CREDIT_TS;
  if (amt === 125) return LEGACY_NOV_26_CREDIT_TS;
  return undefined;
}

/**
 * Fixes Dec 1–11, 2026 timestamps that Google Sheets US-locale parsed as MM/DD/YYYY
 * (e.g. "02/12/2026" parsed as Feb 12, 2026) back to Dec 2, 2026.
 * Safe because the store has no pre-Nov-2026 records in Jan–Nov 2026.
 */
export function fixSwappedDecemberTimestamp(ts: number, hasExplicitDateStr = false): number {
  if (hasExplicitDateStr || !ts || isNaN(ts)) return ts;
  const d = new Date(ts);
  if (d.getFullYear() === 2026 && d.getDate() === 12 && d.getMonth() >= 0 && d.getMonth() <= 10) {
    const fixed = new Date(
      2026,
      11,
      d.getMonth() + 1,
      d.getHours(),
      d.getMinutes(),
      d.getSeconds(),
      d.getMilliseconds()
    );
    return fixed.getTime();
  }
  return ts;
}

/**
 * Builds a collision-free deduplication key for customer ledger entries.
 * Keeps distinct CREDIT payments on different minutes/dates even when amounts match.
 */
export function getCustomerLedgerDedupKey(
  entry: {
    customerName?: string;
    type?: string;
    amount?: number;
    paymentMode?: string;
    invoiceNumber?: string;
    billId?: number;
    description?: string;
    createdAt?: number;
  },
  knownCustomerNames?: Set<string>,
  includeCustomerPrefix = false
): string {
  const invNum = entry.invoiceNumber ? normalizeInvoiceNumber(entry.invoiceNumber) : '';
  const matchInv =
    !invNum && entry.description
      ? String(entry.description).match(/बिल\s*#?([A-Za-z0-9\/\-_]+)/i)
      : null;
  const effectiveInvNum = invNum || (matchInv ? normalizeInvoiceNumber(matchInv[1]) : '');

  if (effectiveInvNum && entry.type === 'DEBIT') {
    return `inv_${effectiveInvNum}`;
  }
  if (entry.billId && entry.type === 'DEBIT') {
    return `bill_${entry.billId}`;
  }
  const custNorm = includeCustomerPrefix
    ? `${normalizeCustomerName(resolveCustomerAlias(entry.customerName, knownCustomerNames))}_`
    : '';
  const minuteBucket = entry.createdAt ? Math.floor(Number(entry.createdAt) / 60000) : 0;
  return `${custNorm}${entry.type}_${Number(entry.amount) || 0}_${String(entry.paymentMode || '').trim()}_${String(entry.description || '').trim()}_${minuteBucket}`;
}

// Exact IST timestamps from the store's Google Sheet for Nov 18–30, 2026 bills
// so legacy Apps Script fallback dates can never shift historical bills into "today".
const HISTORICAL_INVOICE_ISO: Record<string, string> = {
  'DEN-1001': '2026-11-19T13:02:31+05:30',
  'DEN-1002': '2026-11-18T00:36:53+05:30',
  'DEN-1003': '2026-11-18T11:21:13+05:30',
  'DEN-1004': '2026-11-18T11:21:28+05:30',
  'DEN-1005': '2026-11-18T11:01:21+05:30',
  'DEN-1006': '2026-11-18T12:14:34+05:30',
  'MJ/SL/671': '2026-11-18T15:09:50+05:30',
  'MJ/SL/672': '2026-11-18T15:16:48+05:30',
  'MJ/SL/673': '2026-11-18T15:30:31+05:30',
  'MJ/SL/674': '2026-11-18T22:09:37+05:30',
  'MJ/SL/675': '2026-11-19T18:29:35+05:30',
  'MJ/SL/676': '2026-11-19T18:48:13+05:30',
  'MJ/SL/677': '2026-11-19T19:30:50+05:30',
  'MJ/SL/678': '2026-11-19T19:31:20+05:30',
  'MJ/SL/679': '2026-11-18T22:20:06+05:30',
  'MJ/SL/680': '2026-11-18T22:21:44+05:30',
  'MJ/SL/682': '2026-11-19T13:46:12+05:30',
  'MJ/SL/683': '2026-11-19T14:20:02+05:30',
  'MJ/SL/684': '2026-11-19T14:54:42+05:30',
  'MJ/SL/689': '2026-11-19T15:21:48+05:30',
  'MJ/SL/690': '2026-11-19T18:27:22+05:30',
  'MJ/SL/691': '2026-11-19T18:29:16+05:30',
  'MJ/SL/692': '2026-11-19T18:33:53+05:30',
  'MJ/SL/694': '2026-11-19T21:40:34+05:30',
  'MJ/SL/695': '2026-11-19T21:47:10+05:30',
  'MJ/SL/696': '2026-11-19T21:48:56+05:30',
  'MJ/SL/697': '2026-11-20T13:21:03+05:30',
  'MJ/SL/698': '2026-11-20T18:42:30+05:30',
  'MJ/SL/699': '2026-11-21T20:27:04+05:30',
  'MJ/SL/700': '2026-11-21T20:31:27+05:30',
  'MJ/SL/701': '2026-11-21T21:01:09+05:30',
  'MJ/SL/702': '2026-11-21T21:01:41+05:30',
  'MJ/SL/703': '2026-11-21T21:30:15+05:30',
  'MJ/SL/704': '2026-11-21T21:32:19+05:30',
  'MJ/SL/705': '2026-11-22T20:34:24+05:30',
  'MJ/SL/706': '2026-11-23T16:19:50+05:30',
  'MJ/SL/707': '2026-11-24T10:15:26+05:30',
  'MJ/SL/708': '2026-11-26T14:16:21+05:30',
  'MJ/SL/709': '2026-11-26T16:02:40+05:30',
  'MJ/SL/710': '2026-11-26T18:27:08+05:30',
  'MJ/SL/711': '2026-11-26T18:21:32+05:30',
  'MJ/SL/712': '2026-11-27T18:21:15+05:30',
  'MJ/SL/713': '2026-11-27T18:57:18+05:30',
  'MJ/SL/714': '2026-11-27T19:41:45+05:30',
  'MJ/SL/715': '2026-11-27T21:16:04+05:30',
  'MJ/SL/716': '2026-11-28T11:27:52+05:30',
  'MJ/SL/717': '2026-11-28T11:28:46+05:30',
  'MJ/SL/718': '2026-11-28T14:58:48+05:30',
  'MJ/SL/719': '2026-11-28T19:00:30+05:30',
  'MJ/SL/720': '2026-11-28T19:17:20+05:30',
  'MJ/SL/721': '2026-11-28T19:25:06+05:30',
  'MJ/SL/722': '2026-11-28T19:35:07+05:30',
  'MJ/SL/723': '2026-11-28T19:31:50+05:30',
  'MJ/SL/724': '2026-11-28T21:20:41+05:30',
  'MJ/SL/725': '2026-11-29T09:56:27+05:30',
  'MJ/SL/726': '2026-11-29T17:11:06+05:30',
  'MJ/SL/727': '2026-11-29T20:08:03+05:30',
  'MJ/SL/728': '2026-11-30T12:15:08+05:30',
  'MJ/SL/729': '2026-11-30T12:21:47+05:30'
};

export function getExactHistoricalInvoiceTimestamp(invNum?: string): number | undefined {
  if (!invNum) return undefined;
  const iso = HISTORICAL_INVOICE_ISO[invNum.trim().toUpperCase()];
  if (!iso) return undefined;
  const ts = Date.parse(iso);
  return isNaN(ts) ? undefined : ts;
}

export function isHistoricalPastInvoice(invNum?: string): boolean {
  if (!invNum) return false;
  const clean = invNum.trim().toUpperCase();
  if (HISTORICAL_INVOICE_ISO[clean]) return true;
  if (clean.startsWith('DEN-') || clean.startsWith('INV-')) return true;
  const match = clean.match(/MJ\/SL\/(\d+)/i);
  if (match) {
    const seq = parseInt(match[1], 10);
    // Invoices up to MJ/SL/729 were created on or before Nov 30, 2026
    if (seq <= 729) return true;
  }
  return false;
}

export function getVendorLedgerDedupKey(entry: {
  vendorName?: string;
  type?: string;
  amount?: number;
  billNumber?: string;
  description?: string;
}): string {
  const vendor = String(entry.vendorName || '').trim().toLowerCase();
  const type = String(entry.type || '').trim().toUpperCase();
  const amt = Number(entry.amount) || 0;
  const billNo = String(entry.billNumber || '').trim().toUpperCase();
  const desc = String(entry.description || '').trim();
  return `${vendor}_${type}_${amt}_${billNo}_${desc}`;
}

export function normalizeInvoiceNumber(invNum?: string): string {
  return String(invNum || '').trim().toUpperCase();
}

export function getVendorBillTombstoneKeys(entry: {
  vendorName?: string;
  type?: string;
  amount?: number;
  billNumber?: string;
  description?: string;
}): string[] {
  const keys: string[] = [];
  const vendor = String(entry.vendorName || '').trim().toLowerCase();
  const billNo = String(entry.billNumber || '').trim().toUpperCase();
  if (billNo) {
    keys.push(`VB:${vendor}:${billNo}`);
  }
  const type = String(entry.type || '').trim().toUpperCase();
  const amt = Number(entry.amount) || 0;
  const desc = String(entry.description || '').trim();
  if (vendor && type) {
    keys.push(`VB_AMT:${vendor}:${type}:${amt}:${desc}`);
  }
  return keys;
}

export function mergeTombstoneLists(
  ...sources: Array<string[] | string | undefined | null>
): string[] {
  const seen = new Set<string>();
  for (const src of sources) {
    if (!src) continue;
    const arr = Array.isArray(src) ? src : String(src).split(',');
    for (const item of arr) {
      const clean = String(item || '').trim();
      if (clean) seen.add(clean);
    }
  }
  return Array.from(seen);
}

export const INITIAL_CLEANUP_CUSTOMER_NAMES = [
  'विक्रम यादव (ठेकेदार)',
  'सोनू शर्मा (पंडित जी)',
  'दिनेश कुमार साहू',
  'रमेश कुमार (वर्मा जी)',
  'सुनील गुप्ता (दुकान वाले)'
];

export function normalizeCustomerName(name?: string): string {
  return String(name || '').trim().toLowerCase();
}

const CUSTOMER_NAME_ALIASES: Record<string, string> = {
  'manish jha': 'मनीष झा'
};

export function resolveCustomerAlias(
  rawName?: string,
  knownCustomerNames?: Set<string>
): string {
  const norm = normalizeCustomerName(rawName);
  const aliased = CUSTOMER_NAME_ALIASES[norm];
  if (aliased && (!knownCustomerNames || knownCustomerNames.has(aliased))) {
    return aliased;
  }
  return String(rawName || '').trim();
}

export function normalizeMobileDigits(mobile?: string): string {
  let digits = String(mobile || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  return digits;
}

export function validateCustomerMobile(params: {
  mobile: string;
  existingCustomers: Array<Pick<Customer, 'id' | 'name' | 'mobile'>>;
  excludeId?: number;
  isEdit?: boolean;
}): { ok: boolean; mobile: string; error?: string } {
  const rawTrimmed = String(params.mobile || '').trim();
  const normalized = normalizeMobileDigits(rawTrimmed);
  const isLegacyPlaceholder = !rawTrimmed || rawTrimmed === '-' || rawTrimmed === '0000000000';

  if (!params.isEdit || !isLegacyPlaceholder) {
    if (!/^[6-9]\d{9}$/.test(normalized)) {
      return {
        ok: false,
        mobile: rawTrimmed,
        error: 'कृपया सही 10 अंकों का मोबाइल नंबर दर्ज करें (उदा. 9876543210)।'
      };
    }
  }

  if (/^[6-9]\d{9}$/.test(normalized)) {
    const dup = params.existingCustomers.find(
      (c) => c.id !== params.excludeId && normalizeMobileDigits(c.mobile) === normalized
    );
    if (dup) {
      return {
        ok: false,
        mobile: normalized,
        error: `यह मोबाइल नंबर (${normalized}) पहले से ग्राहक "${dup.name}" के नाम से दर्ज है! एक नंबर से दो ग्राहक नहीं बना सकते।`
      };
    }
    return { ok: true, mobile: normalized };
  }

  return { ok: true, mobile: rawTrimmed || '0000000000' };
}

/**
 * Generates the next unique MJ/SL/<n> invoice number above both active invoices
 * and deleted tombstones so a new bill can never reuse a tombstoned number.
 */
export function getNextInvoiceNumber(
  existingInvoiceNumbers: Array<string | undefined | null>,
  deletedInvoiceNumbers: Iterable<string> = [],
  baseSeq = 670
): string {
  let maxSeq = baseSeq;
  for (const raw of existingInvoiceNumbers) {
    if (!raw) continue;
    const m = String(raw).match(/MJ\/SL\/(\d+)/i);
    if (m) {
      const num = parseInt(m[1], 10);
      if (num > maxSeq) maxSeq = num;
    }
  }
  for (const raw of deletedInvoiceNumbers) {
    if (!raw) continue;
    const m = String(raw).match(/MJ\/SL\/(\d+)/i);
    if (m) {
      const num = parseInt(m[1], 10);
      if (num > maxSeq) maxSeq = num;
    }
  }
  return `MJ/SL/${maxSeq + 1}`;
}

/**
 * Reconciles a DEBIT ledger entry with its linked invoice's dueAmount.
 * Drops stale DEBIT rows for fully paid bills (dueAmount <= 0) and aligns
 * mismatched amounts (e.g., edited bills) with invoice.dueAmount.
 */
export function reconcileDebitLedgerWithInvoice(
  entry: { type?: string; amount?: number },
  matchedInvoice?: { dueAmount?: number } | null
): { keep: boolean; amount: number } {
  const amt = Number(entry.amount) || 0;
  if (entry.type !== 'DEBIT' || !matchedInvoice) return { keep: true, amount: amt };
  const invDue = Number(matchedInvoice.dueAmount) || 0;
  if (invDue <= 0) return { keep: false, amount: 0 };
  return { keep: true, amount: invDue };
}
