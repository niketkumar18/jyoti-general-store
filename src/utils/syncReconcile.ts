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
  if (targetMobile && targetMobile !== '0000000000') {
    return available.find((row) => {
      const localMob = (row.mobile || '').trim();
      const localName = (row.name || '').trim().toLowerCase();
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
      const isLocallyFresh = Boolean(existing.updatedAt && nowTs - existing.updatedAt < 10000);
      await store.update(existing.id, {
        name: nameTrim || existing.name,
        mobile: mobileTrim || existing.mobile,
        currentBalance: isLocallyFresh
          ? existing.currentBalance
          : (cloudCust.currentBalance !== undefined ? cloudCust.currentBalance : existing.currentBalance),
        creditLimit: cloudCust.creditLimit || existing.creditLimit,
        riskLevel: cloudCust.riskLevel || existing.riskLevel,
        address: cloudCust.address || existing.address,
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
  const targetName = (customer.name || '').trim().toLowerCase();
  return Boolean(targetName && (entry.customerName || '').trim().toLowerCase() === targetName);
}

export function isHistoricalPastInvoice(invNum?: string): boolean {
  if (!invNum) return false;
  const clean = invNum.trim().toUpperCase();
  if (clean.startsWith('DEN-') || clean.startsWith('INV-')) return true;
  const match = clean.match(/MJ\/SL\/(\d+)/i);
  if (match) {
    const seq = parseInt(match[1], 10);
    // Invoices up to MJ/SL/715 were created on past dates (before Nov 29, 2026)
    if (seq <= 715) return true;
  }
  return false;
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
