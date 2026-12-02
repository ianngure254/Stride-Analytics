import { db, type SyncQueue } from './db';
import { getAuthToken } from '../pages/Firebase/authHelpers';
import type { Table } from 'dexie';
import type { Credit, Customer, Payment, Product, Sale, SaleItem } from './db';

type TableName = 'products' | 'customers' | 'sales' | 'saleItems' | 'payments' | 'credits';
type SyncPayload = Record<string, unknown> & { id: number };
type SyncEntity = { id?: number; updatedAt?: string; _synced?: boolean };

const isSyncPayload = (value: unknown): value is SyncPayload =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  'id' in value &&
  typeof value.id === 'number';

const isTableName = (value: string): value is TableName =>
  ['products', 'customers', 'sales', 'saleItems', 'payments', 'credits'].some(name => name === value);

class SyncService {
  private isOnline: boolean = navigator.onLine;
  private syncInProgress: boolean = false;
  private dbAvailable: boolean = true;

  constructor() {
    this.setupEventListeners();
    this.checkDBAvailability();
  }

  private async checkDBAvailability() {
    try {
      await db.open();
      await db.products.count();
      this.dbAvailable = true;
    } catch (error) {
      console.error('IndexedDB not available:', error);
      this.dbAvailable = false;
      // Show user notification about offline features being unavailable
      if (typeof window !== 'undefined') {
        console.warn('Offline features are disabled. The app will work in online-only mode.');
      }
    }
  }

  private setupEventListeners() {
    window.addEventListener('online', () => {
      this.isOnline = true;
      this.sync();
    });

    window.addEventListener('offline', () => {
      this.isOnline = false;
    });
  }

  getOnlineStatus(): boolean {
    return this.isOnline;
  }

  async addToQueue<T>(tableName: TableName, operation: 'create' | 'update' | 'delete', data: T): Promise<void> {
    if (!this.dbAvailable) {
      console.warn('IndexedDB not available, skipping sync queue');
      return;
    }
    try {
      await db.syncQueue.add({
        tableName,
        operation,
        data,
        timestamp: new Date().toISOString(),
        retryCount: 0
      });
    } catch (error) {
      console.error('Failed to add to sync queue:', error);
    }
  }

  async sync(): Promise<void> {
    if (this.syncInProgress || !this.isOnline || !this.dbAvailable) {
      return;
    }

    this.syncInProgress = true;

    try {
      const queue = await db.syncQueue.toArray();
      
      for (const item of queue) {
        try {
          await this.processQueueItem(item);
          await db.syncQueue.delete(item.id!);
        } catch (error) {
          console.error('Sync failed for item:', item, error);
          
          // Update retry count
          await db.syncQueue.update(item.id!, {
            retryCount: item.retryCount + 1
          });

          // Remove if too many retries
          if (item.retryCount >= 3) {
            console.warn(`Removing sync item after 3 retries:`, item);
            await db.syncQueue.delete(item.id!);
          }
        }
      }

      // Pull latest data from server
      await this.pullFromServer();
    } catch (error) {
      console.error('Sync error:', error);
    } finally {
      this.syncInProgress = false;
    }
  }

  private async processQueueItem(item: SyncQueue): Promise<void> {
    const { tableName, operation, data } = item;
    if (!isTableName(tableName)) {
      throw new Error(`Unknown sync table: ${tableName}`);
    }
    if (!isSyncPayload(data)) {
      throw new Error(`Invalid sync data for ${tableName}`);
    }

    switch (operation) {
      case 'create':
        await this.createServerRecord(tableName, data);
        break;
      case 'update':
        await this.updateServerRecord(tableName, data);
        break;
      case 'delete':
        await this.deleteServerRecord(tableName, data);
        break;
    }
  }

  private async createServerRecord(tableName: TableName, data: SyncPayload): Promise<void> {
    const token = await getAuthToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;

    const response = await fetch(`/api/sync/${tableName}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(data)
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: 'Failed to create record on server' }));
      throw new Error(error.error || 'Failed to create record on server');
    }

    const result: unknown = await response.json();
    if (!isSyncPayload(result)) {
      throw new Error('Invalid create response from server');
    }
    
    await this.markRecordSynced(tableName, data.id);

    // If this was a sale with items, mark items as synced too
    if (tableName === 'sales' && Array.isArray(data.items)) {
      const items: unknown[] = data.items;
      for (const item of items) {
        if (isSyncPayload(item)) {
          await db.saleItems.update(item.id, { saleId: result.id, _synced: true });
        }
      }
    }
  }

  private async updateServerRecord(tableName: TableName, data: SyncPayload): Promise<void> {
    const token = await getAuthToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;

    const response = await fetch(`/api/sync/${tableName}/${data.id}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify(data)
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: 'Failed to update record on server' }));
      throw new Error(error.error || 'Failed to update record on server');
    }

    await this.markRecordSynced(tableName, data.id);
  }

  private async deleteServerRecord(tableName: TableName, data: SyncPayload): Promise<void> {
    const token = await getAuthToken();
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;

    const response = await fetch(`/api/sync/${tableName}/${data.id}`, {
      method: 'DELETE',
      headers
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: 'Failed to delete record on server' }));
      throw new Error(error.error || 'Failed to delete record on server');
    }

    await this.deleteLocalRecord(tableName, data.id);
  }

  private async markRecordSynced(tableName: TableName, id: number): Promise<void> {
    switch (tableName) {
      case 'products':
        await db.products.update(id, { _synced: true });
        return;
      case 'customers':
        await db.customers.update(id, { _synced: true });
        return;
      case 'sales':
        await db.sales.update(id, { _synced: true });
        return;
      case 'saleItems':
        await db.saleItems.update(id, { _synced: true });
        return;
      case 'payments':
        await db.payments.update(id, { _synced: true });
        return;
      case 'credits':
        await db.credits.update(id, { _synced: true });
        return;
    }
  }

  private async deleteLocalRecord(tableName: TableName, id: number): Promise<void> {
    switch (tableName) {
      case 'products':
        await db.products.delete(id);
        return;
      case 'customers':
        await db.customers.delete(id);
        return;
      case 'sales':
        await db.sales.delete(id);
        return;
      case 'saleItems':
        await db.saleItems.delete(id);
        return;
      case 'payments':
        await db.payments.delete(id);
        return;
      case 'credits':
        await db.credits.delete(id);
        return;
    }
  }

  private async upsertServerRecords<T extends SyncEntity>(
    table: Table<T>,
    data: unknown
  ): Promise<void> {
    if (!Array.isArray(data)) {
      throw new Error('Invalid sync data from server');
    }

    for (const value of data as unknown[]) {
      if (!isSyncPayload(value)) {
        continue;
      }

      const record = value as T;
      const existing = await table.get(record.id!);
      if (existing) {
        if (
          record.updatedAt &&
          existing.updatedAt &&
          new Date(record.updatedAt) > new Date(existing.updatedAt)
        ) {
          await table.put({ ...record, _synced: true });
        }
      } else {
        await table.put({ ...record, _synced: true });
      }
    }
  }

  private async pullFromServer(): Promise<void> {
    const token = await getAuthToken();
    const tables: TableName[] = ['products', 'customers', 'sales', 'saleItems', 'payments', 'credits'];

    for (const tableName of tables) {
      try {
        const headers: Record<string, string> = {};
        if (token) headers.Authorization = `Bearer ${token}`;

        const response = await fetch(`/api/sync/${tableName}?sync=true`, { headers });
        if (!response.ok) continue;

        const serverData: unknown = await response.json();
        switch (tableName) {
          case 'products':
            await this.upsertServerRecords<Product>(db.products, serverData);
            break;
          case 'customers':
            await this.upsertServerRecords<Customer>(db.customers, serverData);
            break;
          case 'sales':
            await this.upsertServerRecords<Sale>(db.sales, serverData);
            break;
          case 'saleItems':
            await this.upsertServerRecords<SaleItem>(db.saleItems, serverData);
            break;
          case 'payments':
            await this.upsertServerRecords<Payment>(db.payments, serverData);
            break;
          case 'credits':
            await this.upsertServerRecords<Credit>(db.credits, serverData);
            break;
        }
      } catch (error) {
        console.error(`Failed to pull ${tableName}:`, error);
      }
    }
  }

  async getQueueCount(): Promise<number> {
    if (!this.dbAvailable) return 0;
    try {
      return await db.syncQueue.count();
    } catch (error) {
      console.error('Failed to get queue count:', error);
      return 0;
    }
  }

  async getLastSyncTime(): Promise<string | null> {
    if (!this.dbAvailable) return null;
    try {
      const lastItem = await db.syncQueue.orderBy('timestamp').last();
      return lastItem ? lastItem.timestamp : null;
    } catch (error) {
      console.error('Failed to get last sync time:', error);
      return null;
    }
  }
}

export const syncService = new SyncService();
