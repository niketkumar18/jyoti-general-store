export type UnitType = 'KG' | 'GM' | 'LITRE' | 'ML' | 'PACKET' | 'PIECE' | 'DOZEN';

export type DefaultCategoryType = 
  | 'dal_pulses'      // दाल व दलहन
  | 'oil_ghee'        // तेल व घी
  | 'spices_masala'   // मसाले
  | 'soap_detergent'  // साबुन व सर्फ
  | 'snacks_biscuit'  // नाश्ता व बिस्कुट
  | 'flour_grains'    // आटा, चावल व अनाज
  | 'beverages'       // चाय, कॉफी व पेय
  | 'dairy'           // दूध व डेयरी
  | 'personal_care'   // व्यक्तिगत देखभाल
  | 'household'       // घरेलू सामान
  | 'other';          // अन्य

export type CategoryType = DefaultCategoryType | (string & {});

export interface ProductCategory {
  id: string;
  nameHi: string;
  nameEn: string;
  isDefault?: boolean;
  createdAt?: number;
}

export interface InventoryItem {
  id?: number;
  nameEn: string;
  nameHi: string;
  category: CategoryType;
  unit: UnitType;
  salePrice: number;
  costPrice?: number;
  stockQty: number;
  lowStockThreshold: number;
  barcode?: string;
  imageUrl?: string;
  bulkDiscountThreshold?: number; // e.g. 30 (यदि मात्रा इस सीमा या इससे ज्यादा हो)
  bulkDiscountPercentage?: number; // e.g. 10 (10% छूट दर)
  bulkDiscountRate?: number; // e.g. 4.5 (यदि मात्रा >= threshold हो तो नया थोक रेट प्रति पीस/किग्रा)
  isComplementary?: boolean; // उपहार / कॉम्प्लीमेंट्री उत्पाद टैग (Optional)
  preferredVendorId?: number; // सप्लायर / महाजन ID (सिंक हेतु)
  preferredVendorName?: string; // सप्लायर का नाम
  createdAt: number;
  updatedAt: number;
}

export type RiskLevel = 'safe' | 'warning' | 'danger';

export interface Customer {
  id?: number;
  name: string;
  mobile: string;
  address?: string;
  creditLimit: number; // Default e.g. ₹2000
  currentBalance: number; // Positive = Outstanding debt (उधार), Negative = Advance (जमा)
  riskLevel: RiskLevel; // calculated: safe (<50%), warning (50-100%), danger (>100%)
  syncedToGoogle?: boolean;
  createdAt: number;
  updatedAt: number;
  notes?: string;
}

export type PaymentMethod = 'CASH' | 'UPI' | 'CREDIT' | 'SPLIT';

export interface CartItem {
  itemId: number;
  nameEn: string;
  nameHi: string;
  unit: UnitType;
  quantity: number; // Can be fractional e.g. 0.25 for 250 gm, 0.9 for 900 gm
  salePrice: number; // Base sale price (e.g. 20)
  costPrice?: number;
  bulkDiscountThreshold?: number; // e.g. 30
  bulkDiscountPercentage?: number; // e.g. 10
  bulkDiscountRate?: number; // e.g. 4.5
  effectivePrice?: number; // Calculated price after bulk discount (e.g. 4.5 or 16)
  isBulkDiscountApplied?: boolean;
  isComplementary?: boolean; // मुफ्त / कॉम्प्लीमेंट्री सामान (₹0)
  total: number;
}

export interface InvoiceItem {
  itemId: number;
  nameEn: string;
  nameHi: string;
  unit: UnitType;
  quantity: number;
  unitPrice: number;
  originalPrice?: number;
  discountPercentage?: number;
  bulkDiscountRate?: number;
  isComplementary?: boolean;
  costPrice?: number;
  total: number;
}

export interface Invoice {
  id?: number;
  invoiceNumber: string; // e.g. DEN-1042
  customerId?: number;
  customerName: string;
  customerMobile: string;
  items: InvoiceItem[];
  subtotal: number;
  discount: number;
  grandTotal: number;
  paidAmount: number;     // Amount paid now
  dueAmount: number;      // Added to Udhar
  paymentMethod: PaymentMethod;
  notes?: string;
  syncedToGoogle: boolean;
  createdAt: number;
}

export type BillType = 'SALE' | 'PURCHASE';

export interface UniversalBillItem {
  id?: number | string;
  itemId?: number;
  name: string;
  quantity: number;
  unit: string;
  rate: number;
  costPrice?: number;
  discountPercentage?: number;
  isComplementary?: boolean;
  total: number;
}

export interface UniversalBill {
  id?: number | string;
  billType: BillType;            // SALE = Customer Invoice, PURCHASE = Vendor Inward Bill
  billNumber: string;            // e.g. DEN-1042 or PUR-1002 / Bill #
  createdAt: number;             // Timestamp ms
  dueDate?: number;
  partyType: 'CUSTOMER' | 'VENDOR';
  partyName: string;             // Customer Name or Vendor Name
  partyFirm?: string;            // Vendor Firm Name (e.g. "श्री राम ट्रेडर्स")
  partyMobile?: string;          // Mobile number
  partyAddress?: string;         // Address
  placeOfSupply?: string;
  items: UniversalBillItem[];
  subtotal: number;
  discount: number;
  grandTotal: number;
  paidAmount: number;
  dueAmount: number;
  paymentMethod?: string;        // CASH, UPI, BANK, etc.
  notes?: string;
  partyRunningBalance?: number;  // Current balance owed / receivable
  billImageUrl?: string;         // Uploaded bill photo/scan if any
}

export type LedgerEntryType = 'DEBIT' | 'CREDIT'; // DEBIT = सामान लिया (उधार), CREDIT = रुपये जमा किये (जमा)

export interface LedgerEntry {
  id?: number;
  customerId: number;
  customerName: string;
  type: LedgerEntryType;
  amount: number;
  paymentMode?: 'CASH' | 'UPI' | 'BILL';
  billId?: number;
  invoiceNumber?: string;
  itemsSummary?: string; // Formatted list e.g. "अरहर दाल (1 KG), तेल (1 PKT)"
  items?: InvoiceItem[];  // Full array of items purchased
  description: string;
  runningBalance: number;
  syncedToGoogle: boolean;
  createdAt: number;
}

export interface Vendor {
  id?: number;
  name: string; // e.g. "श्री राम ट्रेडर्स"
  firmName?: string; // e.g. "श्री राम दाल व चीनी सप्लायर"
  mobile: string; // e.g. "9826123456"
  address?: string; // e.g. "अनाज मंडी, मेघपुर"
  category?: string; // e.g. "दाल, चीनी, अनाज"
  currentBalance: number; // Positive = Shopkeeper owes vendor (दुकानदार को देना है), 0 = चुकता
  totalPurchased?: number; // Total stock purchased in ₹
  totalPaid?: number; // Total payments made to vendor in ₹
  notes?: string;
  createdAt: number;
  updatedAt: number;
}

export type VendorTransactionType = 'PURCHASE' | 'PAYMENT';

export interface VendorLedgerEntry {
  id?: number;
  vendorId: number;
  vendorName: string;
  type: VendorTransactionType; // PURCHASE = माल खरीदा, PAYMENT = रुपये चुकाए
  amount: number; // Total purchase cost or payment amount
  paidAmount?: number; // Amount paid immediately
  dueAmount?: number; // Remaining due added to vendor balance
  paymentMode?: 'CASH' | 'UPI' | 'BANK' | 'CHEQUE';
  // Product details if stock purchase
  itemId?: number;
  itemName?: string;
  itemQuantity?: number;
  itemUnit?: UnitType;
  unitCostPrice?: number;
  items?: Array<{
    name: string;
    quantity: number;
    unit: UnitType;
    costPrice: number;
    total: number;
    itemId?: number;
  }>;
  billNumber?: string; // Vendor bill / challan number
  billImageUrl?: string; // Uploaded photo/scan of vendor bill (Base64 data URL)
  description: string;
  runningBalance: number; // Outstanding balance owed to vendor after this transaction
  syncedToGoogle?: boolean;
  createdAt: number;
}

export interface ShopSettings {
  shopName: string;
  shopNameHi: string;
  tagline: string;
  ownerName: string;
  mobile: string;
  email?: string;
  address: string;
  placeOfSupply?: string;
  gstin?: string;
  upiId: string; // e.g. "kirana@okaxis" for QR code generation
  qrCodeImageUrl?: string; // Custom uploaded QR code image (Base64 data URL)
  defaultCreditLimit: number;
  thermalPaperWidth: '58mm' | '80mm';
  enableSound: boolean;
  googleSheetsUrl?: string; // Google Apps Script web app endpoint (e.g. https://script.google.com/macros/s/.../exec)
  googleSheetDocumentUrl?: string; // Direct spreadsheet link (e.g. https://docs.google.com/spreadsheets/d/.../edit)
  autoSync: boolean;
  lastSyncedAt?: number;
}
