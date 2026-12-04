import { db } from '../db';
import type { Invoice, ShopSettings, VendorLedgerEntry, UnitType } from '../types';
import { 
  syncTwoWay, 
  deleteInvoiceFromGoogleSheets, 
  deleteVendorBillFromGoogleSheets,
  recordDeletedInvoiceNumber,
  recordDeletedVendorBill
} from './googleSheetsSync';
import { normalizeInvoiceNumber } from './syncReconcile';

/**
 * Deletes a customer sales invoice.
 * Reverts inventory stock for sold items, adjusts customer debt balance,
 * deletes associated ledger debit entry, and triggers cloud sync.
 */
export async function deleteCustomerInvoice(
  invoiceId: number,
  settings: ShopSettings
): Promise<void> {
  const invoice = await db.invoices.get(invoiceId);
  if (!invoice) return;

  await db.transaction('rw', [db.invoices, db.items, db.customers, db.ledger, db.settings], async () => {
    // 1. Restore stock in inventory for each item
    if (invoice.items && invoice.items.length > 0) {
      for (const item of invoice.items) {
        if (item.itemId) {
          const dbItem = await db.items.get(item.itemId);
          if (dbItem) {
            const restoredStock = Number(((dbItem.stockQty || 0) + item.quantity).toFixed(2));
            await db.items.update(item.itemId, {
              stockQty: restoredStock,
              updatedAt: Date.now()
            });
          }
        }
      }
    }

    // 2. Revert customer debt balance if invoice had due amount
    if (invoice.customerId && invoice.dueAmount > 0) {
      const customer = await db.customers.get(invoice.customerId);
      if (customer) {
        const newBalance = Math.max(0, Number((customer.currentBalance - invoice.dueAmount).toFixed(2)));
        await db.customers.update(invoice.customerId, {
          currentBalance: newBalance,
          syncedToGoogle: false,
          updatedAt: Date.now()
        });
      }
    }

    // Always delete associated ledger entries (both by billId and case-insensitive invoiceNumber)
    await db.ledger.where('billId').equals(invoiceId).delete();
    const normInvNum = normalizeInvoiceNumber(invoice.invoiceNumber);
    if (normInvNum) {
      const matchingLedgers = await db.ledger
        .filter((l) => Boolean(l.invoiceNumber && normalizeInvoiceNumber(l.invoiceNumber) === normInvNum))
        .toArray();
      for (const ml of matchingLedgers) {
        if (ml.id) await db.ledger.delete(ml.id);
      }
    }

    // 3. Record invoice in deleted tombstone so it can never be resurrected by cloud pull
    if (invoice.invoiceNumber) {
      await recordDeletedInvoiceNumber(invoice.invoiceNumber);
    }

    // 4. Delete invoice from database
    await db.invoices.delete(invoiceId);
  });

  // 5. Delete from Google Sheets & sync tombstones first, then run 2-way sync
  if (settings.googleSheetsUrl) {
    void (async () => {
      try {
        if (invoice.invoiceNumber) {
          await deleteInvoiceFromGoogleSheets(settings.googleSheetsUrl, invoice.invoiceNumber, settings.googleSheetDocumentUrl);
        }
        await syncTwoWay(settings.googleSheetsUrl, settings.googleSheetDocumentUrl);
      } catch (e) {
        console.error('Cloud sync error after customer invoice delete:', e);
      }
    })();
  }
}

/**
 * Updates an existing customer sales invoice.
 * Adjusts inventory stock differences, updates customer balance and ledger entry,
 * and updates db.invoices.
 */
export async function updateCustomerInvoice(
  invoiceId: number,
  updatedData: Omit<Invoice, 'id'>,
  settings: ShopSettings
): Promise<Invoice> {
  const oldInvoice = await db.invoices.get(invoiceId);
  if (!oldInvoice) throw new Error('बिल नहीं मिला');

  const savedInvoice: Invoice = { ...updatedData, id: invoiceId };

  await db.transaction('rw', [db.invoices, db.items, db.customers, db.ledger], async () => {
    // 1. Inventory stock delta
    const oldQtyMap = new Map<number, number>();
    (oldInvoice.items || []).forEach((it) => {
      if (it.itemId) oldQtyMap.set(it.itemId, (oldQtyMap.get(it.itemId) || 0) + it.quantity);
    });

    const newQtyMap = new Map<number, number>();
    (updatedData.items || []).forEach((it) => {
      if (it.itemId) newQtyMap.set(it.itemId, (newQtyMap.get(it.itemId) || 0) + it.quantity);
    });

    const allItemIds = new Set([...oldQtyMap.keys(), ...newQtyMap.keys()]);
    for (const itemId of allItemIds) {
      const oldQ = oldQtyMap.get(itemId) || 0;
      const newQ = newQtyMap.get(itemId) || 0;
      const diff = newQ - oldQ; // If diff > 0, sold more => stock decreases. If diff < 0, stock increases.

      if (diff !== 0) {
        const dbItem = await db.items.get(itemId);
        if (dbItem) {
          const newStock = Math.max(0, Number(((dbItem.stockQty || 0) - diff).toFixed(2)));
          await db.items.update(itemId, {
            stockQty: newStock,
            updatedAt: Date.now()
          });
        }
      }
    }

    // 2. Customer balance and ledger update
    const oldCustId = oldInvoice.customerId;
    const newCustId = updatedData.customerId;
    const oldDue = oldInvoice.dueAmount || 0;
    const newDue = updatedData.dueAmount || 0;

    if (oldCustId === newCustId) {
      const dueDiff = newDue - oldDue;
      if (oldCustId && dueDiff !== 0) {
        const cust = await db.customers.get(oldCustId);
        if (cust) {
          const newBal = Math.max(0, Number((cust.currentBalance + dueDiff).toFixed(2)));
        await db.customers.update(oldCustId, {
          currentBalance: newBal,
          syncedToGoogle: false,
          updatedAt: Date.now()
        });
        }
      }

      if (oldCustId) {
        const itemsSummary = (updatedData.items || [])
          .map((it) => `${it.nameHi || it.nameEn} (${it.quantity} ${it.unit})`)
          .join(', ');

        const normInv = normalizeInvoiceNumber(updatedData.invoiceNumber || oldInvoice.invoiceNumber);
        const matchingLedgers = (await db.ledger.toArray()).filter(
          (l) =>
            l.type === 'DEBIT' &&
            (l.billId === invoiceId || (normInv && l.invoiceNumber && normalizeInvoiceNumber(l.invoiceNumber) === normInv))
        );
        const existingLedger = matchingLedgers[0];
        if (existingLedger && existingLedger.id) {
          if (newDue > 0) {
            await db.ledger.update(existingLedger.id, {
              amount: newDue,
              itemsSummary,
              items: updatedData.items,
              description: `बिल #${updatedData.invoiceNumber}: ${itemsSummary}`,
              syncedToGoogle: false,
              updatedAt: Date.now()
            });
            for (let i = 1; i < matchingLedgers.length; i++) {
              if (matchingLedgers[i].id) await db.ledger.delete(matchingLedgers[i].id!);
            }
          } else {
            for (const ml of matchingLedgers) {
              if (ml.id) await db.ledger.delete(ml.id);
            }
          }
        } else if (newDue > 0) {
          const cust = await db.customers.get(oldCustId);
          await db.ledger.add({
            customerId: oldCustId,
            customerName: cust?.name || updatedData.customerName,
            type: 'DEBIT',
            amount: newDue,
            paymentMode: 'BILL',
            billId: invoiceId,
            invoiceNumber: updatedData.invoiceNumber,
            itemsSummary,
            items: updatedData.items,
            description: `बिल #${updatedData.invoiceNumber}: ${itemsSummary}`,
            runningBalance: cust?.currentBalance || newDue,
            syncedToGoogle: false,
            createdAt: Date.now()
          });
        }
      }
    } else {
      // Customer changed
      if (oldCustId && oldDue > 0) {
        const oldCust = await db.customers.get(oldCustId);
        if (oldCust) {
          await db.customers.update(oldCustId, {
            currentBalance: Math.max(0, Number((oldCust.currentBalance - oldDue).toFixed(2))),
            updatedAt: Date.now()
          });
        }
        await db.ledger.where('billId').equals(invoiceId).delete();
      }

      if (newCustId && newDue > 0) {
        const newCust = await db.customers.get(newCustId);
        if (newCust) {
          const newBal = Number((newCust.currentBalance + newDue).toFixed(2));
          await db.customers.update(newCustId, {
            currentBalance: newBal,
            updatedAt: Date.now()
          });

          const itemsSummary = (updatedData.items || [])
            .map((it) => `${it.nameHi || it.nameEn} (${it.quantity} ${it.unit})`)
            .join(', ');

          await db.ledger.add({
            customerId: newCustId,
            customerName: newCust.name,
            type: 'DEBIT',
            amount: newDue,
            paymentMode: 'BILL',
            billId: invoiceId,
            invoiceNumber: updatedData.invoiceNumber,
            itemsSummary,
            items: updatedData.items,
            description: `बिल #${updatedData.invoiceNumber}: ${itemsSummary}`,
            runningBalance: newBal,
            syncedToGoogle: false,
            createdAt: Date.now()
          });
        }
      }
    }

    // 3. Update invoice in db.invoices
    await db.invoices.update(invoiceId, {
      ...updatedData,
      syncedToGoogle: false
    });
  });

  if (settings.googleSheetsUrl) {
    syncTwoWay(settings.googleSheetsUrl, settings.googleSheetDocumentUrl)
      .catch((e) => console.error('Cloud sync error after customer invoice update:', e));
  }

  return savedInvoice;
}

/**
 * Deletes a supplier purchase bill entry from db.vendorLedger.
 * Reverts inventory stock (deducts what was purchased), reverts vendor debt balance,
 * and triggers cloud sync.
 */
export async function deleteSupplierBill(
  entryId: number,
  settings: ShopSettings
): Promise<void> {
  const entry = await db.vendorLedger.get(entryId);
  if (!entry) return;

  let resolvedVendorName = entry.vendorName;

  await db.transaction('rw', [db.vendorLedger, db.items, db.vendors, db.settings], async () => {
    // 1. Deduct purchased items from inventory stock
    const itemsList = (entry.items && entry.items.length > 0)
      ? entry.items
      : entry.itemName
        ? [{
            name: entry.itemName,
            quantity: entry.itemQuantity || 1,
            unit: entry.itemUnit || ('PCS' as UnitType),
            costPrice: entry.unitCostPrice || 0,
            total: entry.amount,
            itemId: entry.itemId
          }]
        : [];

    for (const it of itemsList) {
      if (it.itemId) {
        const dbItem = await db.items.get(it.itemId);
        if (dbItem) {
          const revertedStock = Math.max(0, Number(((dbItem.stockQty || 0) - it.quantity).toFixed(2)));
          await db.items.update(it.itemId, {
            stockQty: revertedStock,
            updatedAt: Date.now()
          });
        }
      }
    }

    // 2. Revert vendor balance and totals
    const vendor = await db.vendors.get(entry.vendorId);
    if (vendor) {
      if (!resolvedVendorName && vendor.name) resolvedVendorName = vendor.name;
      const dueToRevert = entry.dueAmount || 0;
      const paidToRevert = entry.paidAmount || 0;
      const amountToRevert = entry.amount || 0;

      const newBalance = Math.max(0, Number((vendor.currentBalance - dueToRevert).toFixed(2)));
      const newPurchased = Math.max(0, Number(((vendor.totalPurchased || 0) - amountToRevert).toFixed(2)));
      const newPaid = Math.max(0, Number(((vendor.totalPaid || 0) - paidToRevert).toFixed(2)));

      await db.vendors.update(vendor.id!, {
        currentBalance: newBalance,
        totalPurchased: newPurchased,
        totalPaid: newPaid,
        updatedAt: Date.now()
      });
    }

    // 3. Record vendor bill in deleted tombstone so it can never be resurrected by cloud pull
    await recordDeletedVendorBill({
      vendorName: resolvedVendorName,
      type: entry.type,
      amount: entry.amount,
      billNumber: entry.billNumber,
      description: entry.description
    });

    // 4. Delete entry from db.vendorLedger
    await db.vendorLedger.delete(entryId);
  });

  if (settings.googleSheetsUrl) {
    void (async () => {
      try {
        await deleteVendorBillFromGoogleSheets(
          settings.googleSheetsUrl,
          {
            vendorName: resolvedVendorName,
            billNumber: entry.billNumber,
            amount: entry.amount
          },
          settings.googleSheetDocumentUrl
        );
        await syncTwoWay(settings.googleSheetsUrl, settings.googleSheetDocumentUrl);
      } catch (e) {
        console.error('Cloud sync error after supplier bill delete:', e);
      }
    })();
  }
}

/**
 * Updates an existing supplier purchase bill.
 * Adjusts inventory stock differences, updates vendor balance, and updates db.vendorLedger.
 */
export async function updateSupplierBill(
  entryId: number,
  updatedData: {
    vendorId: number;
    amount: number;
    paidAmount: number;
    dueAmount: number;
    paymentMode?: 'CASH' | 'UPI' | 'BANK' | 'CHEQUE';
    billNumber?: string;
    billImageUrl?: string;
    items: Array<{
      name: string;
      quantity: number;
      unit: UnitType;
      costPrice: number;
      total: number;
      itemId?: number;
    }>;
    description: string;
  },
  settings: ShopSettings
): Promise<VendorLedgerEntry> {
  const oldEntry = await db.vendorLedger.get(entryId);
  if (!oldEntry) throw new Error('सप्लायर बिल नहीं मिला');

  let savedEntry: VendorLedgerEntry;

  await db.transaction('rw', [db.vendorLedger, db.items, db.vendors], async () => {
    // 1. Calculate stock difference for purchase items
    // Old items
    const oldQtyMap = new Map<number, number>();
    const oldItems = (oldEntry.items && oldEntry.items.length > 0)
      ? oldEntry.items
      : oldEntry.itemId
        ? [{ itemId: oldEntry.itemId, quantity: oldEntry.itemQuantity || 1 }]
        : [];
    oldItems.forEach((it) => {
      if (it.itemId) oldQtyMap.set(it.itemId, (oldQtyMap.get(it.itemId) || 0) + it.quantity);
    });

    // New items
    const newQtyMap = new Map<number, number>();
    updatedData.items.forEach((it) => {
      if (it.itemId) newQtyMap.set(it.itemId, (newQtyMap.get(it.itemId) || 0) + it.quantity);
    });

    // Stock difference: for purchases, newQ - oldQ > 0 means more stock added!
    const allItemIds = new Set([...oldQtyMap.keys(), ...newQtyMap.keys()]);
    for (const itemId of allItemIds) {
      const oldQ = oldQtyMap.get(itemId) || 0;
      const newQ = newQtyMap.get(itemId) || 0;
      const diff = newQ - oldQ; // If diff > 0, purchased more => stock increases by diff.

      if (diff !== 0) {
        const dbItem = await db.items.get(itemId);
        if (dbItem) {
          const newStock = Math.max(0, Number(((dbItem.stockQty || 0) + diff).toFixed(2)));
          await db.items.update(itemId, {
            stockQty: newStock,
            updatedAt: Date.now()
          });
        }
      }
    }

    // 2. Adjust Vendor Balance
    const vendor = await db.vendors.get(updatedData.vendorId);
    let newBal = vendor?.currentBalance || 0;

    if (vendor) {
      const dueDiff = (updatedData.dueAmount || 0) - (oldEntry.dueAmount || 0);
      const costDiff = (updatedData.amount || 0) - (oldEntry.amount || 0);
      const paidDiff = (updatedData.paidAmount || 0) - (oldEntry.paidAmount || 0);

      newBal = Number((vendor.currentBalance + dueDiff).toFixed(2));
      const newPurchased = Number(((vendor.totalPurchased || 0) + costDiff).toFixed(2));
      const newPaid = Number(((vendor.totalPaid || 0) + paidDiff).toFixed(2));

      await db.vendors.update(vendor.id!, {
        currentBalance: newBal,
        totalPurchased: newPurchased,
        totalPaid: newPaid,
        updatedAt: Date.now()
      });
    }

    // 3. Update entry in db.vendorLedger
    const firstItem = updatedData.items[0];
    const updatePayload: Partial<VendorLedgerEntry> = {
      vendorId: updatedData.vendorId,
      vendorName: vendor ? vendor.name : oldEntry.vendorName,
      amount: updatedData.amount,
      paidAmount: updatedData.paidAmount,
      dueAmount: updatedData.dueAmount,
      paymentMode: updatedData.paymentMode,
      billNumber: updatedData.billNumber,
      billImageUrl: updatedData.billImageUrl,
      items: updatedData.items,
      itemId: firstItem?.itemId,
      itemName: firstItem?.name,
      itemQuantity: firstItem?.quantity,
      itemUnit: firstItem?.unit,
      unitCostPrice: firstItem?.costPrice,
      description: updatedData.description,
      runningBalance: newBal,
      syncedToGoogle: false
    };

    await db.vendorLedger.update(entryId, updatePayload);
    savedEntry = { ...oldEntry, ...updatePayload, id: entryId };
  });

  if (settings.googleSheetsUrl) {
    syncTwoWay(settings.googleSheetsUrl, settings.googleSheetDocumentUrl)
      .catch((e) => console.error('Cloud sync error after supplier bill update:', e));
  }

  return savedEntry!;
}
