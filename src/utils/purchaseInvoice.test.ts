import { describe, expect, it } from 'vitest';
import type { PurchaseInvoice } from '../models';
import {
  buildCreateInvoiceRequest,
  buildUpdateInvoiceRequest,
  calculateInvoiceTotals,
  describeStockEffect,
  emptyInvoiceForm,
  filterPurchaseInvoices,
  invoiceToForm,
  sumInvoicesByCurrency,
  validateInvoiceForm,
} from './purchaseInvoice';

const invoice = (patch: Partial<PurchaseInvoice> = {}): PurchaseInvoice => ({
  InvoiceId: 1,
  InvoiceDate: '2026-12-10T00:00:00.000Z',
  EntryDate: '2026-12-11T00:00:00.000Z',
  CustomerId: 5,
  CustomerName: 'İnci Demir',
  Subtotal: 900,
  VatAmount: 180,
  TotalAmount: 1080,
  Iskonto: 10,
  VatRate: 20,
  ItemId: 7,
  WarehouseId: 3,
  Quantity: 10,
  Currency: 'TL',
  ...patch,
});

const noFilter = { search: '', warehouseId: '' as const, dateFrom: '', dateTo: '' };

describe('filterPurchaseInvoices', () => {
  const list = [invoice(), invoice({ InvoiceId: 2, CustomerName: 'Beta', WarehouseId: 4, InvoiceDate: '2026-11-01T00:00:00.000Z' })];
  const ids = (patch: object) => filterPurchaseInvoices(list, { ...noFilter, ...patch }).map((i) => i.InvoiceId);

  it('Türkçe harf duyarsız arar, depo ve uçlar dahil tarihe göre süzer', () => {
    expect(ids({ search: 'inci' })).toEqual([1]);
    expect(ids({ search: '#2' })).toEqual([2]);
    expect(ids({ warehouseId: 4 })).toEqual([2]);
    expect(ids({ dateFrom: '2026-12-10', dateTo: '2026-12-10' })).toEqual([1]);
  });
});

describe('tutarlar', () => {
  it('para birimlerini ayrı toplar', () => {
    const groups = sumInvoicesByCurrency([invoice(), invoice(), invoice({ Currency: 'EUR', TotalAmount: 50 })]);
    expect(groups.map((g) => [g.currency, g.count, g.total])).toEqual([
      ['TL', 2, 2160],
      ['EUR', 1, 50],
    ]);
  });

  it('kayıttan türetilen form aynı toplamları verir', () => {
    expect(invoiceToForm(invoice()).unitPrice).toBe('100');
    for (const row of [invoice(), invoice({ Subtotal: 100, VatAmount: 20, TotalAmount: 120, Iskonto: 0, Quantity: 3 })]) {
      const totals = calculateInvoiceTotals(invoiceToForm(row));
      expect([totals.subtotal, totals.vatAmount, totals.total]).toEqual([row.Subtotal, row.VatAmount, row.TotalAmount]);
    }
  });
});

describe('kayıt istekleri', () => {
  it('TL faturada eski kuru göndermez', () => {
    const form = { ...emptyInvoiceForm(), customerId: 5, unitPrice: '10', exchangeRate: '40' };
    expect(buildCreateInvoiceRequest(form).ExchangeRate).toBeUndefined();
  });

  it('güncellemede yalnızca değişeni gönderir', () => {
    const original = invoice({ Description: 'eski' });
    const form = invoiceToForm(original);
    expect(buildUpdateInvoiceRequest(form, original)).toEqual({});
    expect(buildUpdateInvoiceRequest({ ...form, description: '' }, original)).toEqual({ Description: '' });
  });

  it('miktarı boş eski kayıtta depo seçilince miktarı da gönderir', () => {
    const original = invoice({ WarehouseId: undefined, Quantity: undefined });
    const form = { ...invoiceToForm(original), warehouseId: 3 };
    expect(buildUpdateInvoiceRequest(form, original)).toEqual({ WarehouseId: 3, Quantity: 1 });
  });
});

describe('validateInvoiceForm', () => {
  const valid = { ...emptyInvoiceForm(), customerId: 5, unitPrice: '10' };
  it('geçerli formu kabul eder, eksikleri ve kesirli miktarı reddeder', () => {
    expect(validateInvoiceForm(valid)).toBeNull();
    expect(validateInvoiceForm({ ...valid, customerId: '' })).toContain('Tedarikçi');
    expect(validateInvoiceForm({ ...valid, quantity: '1.5' })).toContain('tam sayı');
    expect(validateInvoiceForm({ ...valid, unitPrice: '' })).toContain('Birim fiyat');
  });
  it('kayıtlı ürün ve deponun boşaltılmasını engeller', () => {
    const form = invoiceToForm(invoice());
    expect(validateInvoiceForm({ ...form, itemId: '' }, invoice())).toContain('ürün');
    expect(validateInvoiceForm({ ...form, warehouseId: '' }, invoice())).toContain('depo');
  });
});

describe('describeStockEffect', () => {
  it('yeni, değişen ve değişmeyen kaydı ayırır', () => {
    const original = invoice();
    const form = invoiceToForm(original);
    expect(describeStockEffect(form).tone).toBe('add');
    expect(describeStockEffect(form, original).tone).toBe('none');
    expect(describeStockEffect({ ...form, quantity: '4' }, original).tone).toBe('change');
    expect(describeStockEffect({ ...form, warehouseId: '' }).tone).toBe('none');
  });
});
