import { apiClient } from './apiClient';
import { PurchaseInvoice } from '../models';

export interface CreatePurchaseInvoiceRequest {
  InvoiceDate: string;
  EntryDate: string;
  CustomerId: number;
  Description?: string;
  Subtotal: number;
  VatAmount: number;
  TotalAmount: number;
  Iskonto?: number;
  VatRate?: number;
  DocumentNo?: string;
  ItemId?: number;
  WarehouseId?: number;
  Quantity?: number;
  Currency?: string;
  ExchangeRate?: number;
}

export interface UpdatePurchaseInvoiceRequest {
  InvoiceDate?: string;
  EntryDate?: string;
  CustomerId?: number;
  Description?: string;
  Subtotal?: number;
  VatAmount?: number;
  TotalAmount?: number;
  Iskonto?: number;
  VatRate?: number;
  DocumentNo?: string;
  ItemId?: number;
  WarehouseId?: number;
  Quantity?: number;
  Currency?: string;
  ExchangeRate?: number;
}

export interface CreatePurchaseInvoiceResponse {
  InvoiceId: number;
}

export const purchaseInvoiceService = {
  async getAllAsync(): Promise<PurchaseInvoice[]> {
    return apiClient.get<PurchaseInvoice[]>('/purchase-invoices');
  },

  async getByIdAsync(id: number): Promise<PurchaseInvoice> {
    return apiClient.get<PurchaseInvoice>(`/purchase-invoices/${id}`);
  },

  async createAsync(data: CreatePurchaseInvoiceRequest): Promise<CreatePurchaseInvoiceResponse> {
    return apiClient.post<CreatePurchaseInvoiceResponse>('/purchase-invoices', data);
  },

  async updateAsync(id: number, data: UpdatePurchaseInvoiceRequest): Promise<void> {
    return apiClient.patch<void>(`/purchase-invoices/${id}`, data);
  },

  async deleteAsync(id: number): Promise<void> {
    return apiClient.delete<void>(`/purchase-invoices/${id}`);
  },
};
