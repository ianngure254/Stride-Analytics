import Dexie, { type Table } from 'dexie';

// Database interfaces matching backend schema
export interface Product {
  id?: number;
  name: string;
  description?: string;
  price: string;
  stock: string;
  unit: string;
  reorderLevel: string;
  category?: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  _synced?: boolean;
  _deleted?: boolean;
}

export interface Customer {
  id?: number;
  name: string;
  email?: string;
  phone?: string;
  address?: string;
  pendingAmount: string;
  deniStatus: string;
  createdAt: string;
  updatedAt: string;
  _synced?: boolean;
  _deleted?: boolean;
}

export interface Sale {
  id?: number;
  customerId?: number;
  totalAmount: string;
  status: string;
  paymentMethod?: string;
  saleDate: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
  _synced?: boolean;
  _deleted?: boolean;
}

export interface SaleItem {
  id?: number;
  saleId?: number;
  productId?: number;
  quantity: string;
  unitPrice: string;
  totalPrice: string;
  createdAt: string;
  _synced?: boolean;
  _deleted?: boolean;
}

export interface Payment {
  id?: number;
  saleId?: number;
  amount: string;
  paymentMethod: string;
  status: string;
  paymentDate: string;
  transactionId?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
  _synced?: boolean;
  _deleted?: boolean;
}

export interface Credit {
  id?: number;
  customerId?: number;
  amount: string;
  type: string;
  reason?: string;
  status: string;
  balance: string;
  expiryDate?: string;
  createdAt: string;
  updatedAt: string;
  _synced?: boolean;
  _deleted?: boolean;
}

export interface SyncQueue {
  id?: number;
  tableName: string;
  operation: 'create' | 'update' | 'delete';
  data: unknown;
  timestamp: string;
  retryCount: number;
}

export async function cacheServerRecords<T extends { id?: number; _synced?: boolean }>(
  table: Table<T>,
  records: T[],
  replaceSynced = false
): Promise<void> {
  const existingRecords = await table.toArray();
  const unsyncedIds = new Set(
    existingRecords
      .filter(record => record._synced === false && record.id !== undefined)
      .map(record => record.id!)
  );

  if (replaceSynced) {
    await table.filter(record => record._synced === true).delete();
  }

  await table.bulkPut(records.filter(record => record.id === undefined || !unsyncedIds.has(record.id)));
}

export class POSDatabase extends Dexie {
  products!: Table<Product>;
  customers!: Table<Customer>;
  sales!: Table<Sale>;
  saleItems!: Table<SaleItem>;
  payments!: Table<Payment>;
  credits!: Table<Credit>;
  syncQueue!: Table<SyncQueue>;

  constructor() {
    super('StridePOSDB');
    
    // Single version with auto-incrementing IDs for all tables
    this.version(1).stores({
      products: '++id, name, category, unit, isActive, _synced, _deleted',
      customers: '++id, name, email, phone, _synced, _deleted',
      sales: '++id, customerId, status, paymentMethod, saleDate, _synced, _deleted',
      saleItems: '++id, saleId, productId, _synced, _deleted',
      payments: '++id, saleId, status, paymentMethod, paymentDate, _synced, _deleted',
      credits: '++id, customerId, status, type, _synced, _deleted',
      syncQueue: '++id, tableName, operation, timestamp'
    });
  }
}

export const db = new POSDatabase();

// Handle database open errors
db.open().catch(error => {
  console.error('Failed to open IndexedDB:', error);
  if (error.name === 'InvalidStateError') {
    console.error('Database may be corrupted. Try clearing browser data for this site.');
  }
});
