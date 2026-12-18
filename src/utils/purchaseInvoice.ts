import type { PurchaseInvoice } from '../models';
import type { CreatePurchaseInvoiceRequest, UpdatePurchaseInvoiceRequest } from '../services/purchaseInvoiceService';
import { todayDateInput } from './dateInput';
import { formatMoney } from './formatters';
import { firstValidationError, normalizeText, validateDate, validateNumber, validateRequired } from './validation';

export type PurchaseInvoiceCurrency = 'TL' | 'EUR';

/** Form alanları; sayılar yazarken bozulmasın diye metin olarak tutulur. */
export interface PurchaseInvoiceFormValues {
  invoiceDate: string;
  entryDate: string;
  documentNo: string;
  description: string;
  customerId: number | '';
  itemId: number | '';
  warehouseId: number | '';
  currency: PurchaseInvoiceCurrency;
  exchangeRate: string;
  quantity: string;
  unitPrice: string;
  discount: string;
  vatRate: string;
}

export interface PurchaseInvoiceFilters {
  search: string;
  warehouseId: number | '';
  dateFrom: string;
  dateTo: string;
}

export interface InvoiceTotals {
  gross: number;
  discountAmount: number;
  subtotal: number;
  vatAmount: number;
  total: number;
}

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const num = (value: string) => Number(value) || 0;
const dateOnly = (value: string | null | undefined) => (value ?? '').split('T')[0];
const lower = (value: string | null | undefined) => (value ?? '').toLocaleLowerCase('tr-TR');

export function invoiceCurrency(invoice: Pick<PurchaseInvoice, 'Currency'>): PurchaseInvoiceCurrency {
  return invoice.Currency === 'EUR' ? 'EUR' : 'TL';
}

export function formatInvoiceMoney(amount: number, currency: PurchaseInvoiceCurrency): string {
  return formatMoney(amount, currency === 'EUR' ? 'EUR' : 'TRY');
}

/** Sunucu yalnızca ürün, depo ve miktarın üçü de doluysa stok girişi yapar. */
export function invoiceAffectsStock(
  invoice: Pick<PurchaseInvoice, 'ItemId' | 'WarehouseId' | 'Quantity'>
): boolean {
  return Boolean(invoice.ItemId && invoice.WarehouseId && invoice.Quantity);
}

export function filterPurchaseInvoices(
  invoices: PurchaseInvoice[],
  { search, warehouseId, dateFrom, dateTo }: PurchaseInvoiceFilters
): PurchaseInvoice[] {
  const query = lower(search.trim());
  return invoices.filter((inv) => {
    if (warehouseId !== '' && inv.WarehouseId !== warehouseId) return false;
    const date = dateOnly(inv.InvoiceDate);
    if (dateFrom && date < dateFrom) return false;
    if (dateTo && date > dateTo) return false;
    if (!query) return true;
    return [
      `#${inv.InvoiceId}`,
      inv.DocumentNo,
      inv.CustomerName,
      inv.ItemName,
      inv.WarehouseName,
      inv.Description,
    ].some((value) => lower(value).includes(query));
  });
}

/** Farklı para birimleri birbirine eklenmez; her biri ayrı toplanır. */
export function sumInvoicesByCurrency(invoices: PurchaseInvoice[]) {
  return (['TL', 'EUR'] as const)
    .map((currency) => {
      const rows = invoices.filter((inv) => invoiceCurrency(inv) === currency);
      return {
        currency,
        count: rows.length,
        subtotal: round2(rows.reduce((sum, inv) => sum + inv.Subtotal, 0)),
        vat: round2(rows.reduce((sum, inv) => sum + inv.VatAmount, 0)),
        total: round2(rows.reduce((sum, inv) => sum + inv.TotalAmount, 0)),
      };
    })
    .filter((group) => group.count > 0);
}

export function emptyInvoiceForm(): PurchaseInvoiceFormValues {
  const today = todayDateInput();
  return {
    invoiceDate: today,
    entryDate: today,
    documentNo: '',
    description: '',
    customerId: '',
    itemId: '',
    warehouseId: '',
    currency: 'TL',
    exchangeRate: '',
    quantity: '1',
    unitPrice: '',
    discount: '0',
    vatRate: '20',
  };
}

/** Birim fiyat kayıtta tutulmaz; ara toplam, iskonto ve miktardan geri hesaplanır. */
export function invoiceUnitPrice(invoice: PurchaseInvoice): number {
  const rate = (invoice.Iskonto ?? 0) / 100;
  const gross = rate < 1 ? invoice.Subtotal / (1 - rate) : invoice.Subtotal;
  const unit = gross / (invoice.Quantity || 1);
  return Math.round(unit * 1e6) / 1e6;
}

export function invoiceVatRate(invoice: PurchaseInvoice): number {
  if (invoice.VatRate != null) return invoice.VatRate;
  return invoice.Subtotal > 0 ? Math.round((invoice.VatAmount / invoice.Subtotal) * 100) : 0;
}

export function invoiceToForm(invoice: PurchaseInvoice): PurchaseInvoiceFormValues {
  return {
    invoiceDate: dateOnly(invoice.InvoiceDate),
    entryDate: dateOnly(invoice.EntryDate),
    documentNo: invoice.DocumentNo ?? '',
    description: invoice.Description ?? '',
    customerId: invoice.CustomerId,
    itemId: invoice.ItemId ?? '',
    warehouseId: invoice.WarehouseId ?? '',
    currency: invoiceCurrency(invoice),
    exchangeRate: invoice.ExchangeRate != null ? String(invoice.ExchangeRate) : '',
    quantity: String(invoice.Quantity ?? 1),
    unitPrice: String(invoiceUnitPrice(invoice)),
    discount: String(invoice.Iskonto ?? 0),
    vatRate: String(invoiceVatRate(invoice)),
  };
}

export function calculateInvoiceTotals(
  form: Pick<PurchaseInvoiceFormValues, 'quantity' | 'unitPrice' | 'discount' | 'vatRate'>
): InvoiceTotals {
  const gross = num(form.quantity) * num(form.unitPrice);
  const subtotal = round2(gross * (1 - num(form.discount) / 100));
  const vatAmount = round2(subtotal * (num(form.vatRate) / 100));
  return {
    gross: round2(gross),
    discountAmount: round2(round2(gross) - subtotal),
    subtotal,
    vatAmount,
    total: round2(subtotal + vatAmount),
  };
}

export function validateInvoiceForm(
  form: PurchaseInvoiceFormValues,
  original?: PurchaseInvoice | null
): string | null {
  const error = firstValidationError([
    validateDate(form.invoiceDate, 'Fatura tarihi', true),
    validateDate(form.entryDate, 'Giriş tarihi', true),
    validateRequired(String(form.customerId), 'Tedarikçi'),
    validateNumber(form.quantity, 'Miktar', { min: 1, required: true }),
    validateNumber(form.unitPrice, 'Birim fiyat', { min: 0.000001, required: true }),
    validateNumber(form.discount, 'İskonto', { min: 0, max: 100 }),
    validateNumber(form.vatRate, 'KDV', { min: 0, max: 100 }),
    ...(form.currency === 'EUR' ? [validateNumber(form.exchangeRate, 'Kur', { min: 0.0001 })] : []),
  ]);
  if (error) return error;
  // Sunucu miktarı tam sayı olarak saklar.
  if (!Number.isInteger(Number(form.quantity))) return 'Miktar tam sayı olmalıdır.';
  // Güncelleme isteği bu alanları boşaltamaz; sessizce eski değerde kalmasın.
  if (original?.ItemId && form.itemId === '') {
    return 'Kayıtlı faturadan ürün kaldırılamaz. Başka bir ürün seçin ya da faturayı silip yeniden girin.';
  }
  if (original?.WarehouseId && form.warehouseId === '') {
    return 'Kayıtlı faturadan depo kaldırılamaz. Başka bir depo seçin ya da faturayı silip yeniden girin.';
  }
  if (original?.ExchangeRate != null && form.currency === 'EUR' && !form.exchangeRate) {
    return 'Kayıtlı kur boş bırakılamaz.';
  }
  return null;
}

const toIso = (date: string) => new Date(date).toISOString();

export function buildCreateInvoiceRequest(form: PurchaseInvoiceFormValues): CreatePurchaseInvoiceRequest {
  const totals = calculateInvoiceTotals(form);
  return {
    InvoiceDate: toIso(form.invoiceDate),
    EntryDate: toIso(form.entryDate),
    CustomerId: Number(form.customerId),
    Description: normalizeText(form.description) || undefined,
    DocumentNo: normalizeText(form.documentNo) || undefined,
    Subtotal: totals.subtotal,
    VatAmount: totals.vatAmount,
    TotalAmount: totals.total,
    Iskonto: num(form.discount),
    VatRate: num(form.vatRate),
    ItemId: form.itemId || undefined,
    WarehouseId: form.warehouseId || undefined,
    Quantity: num(form.quantity),
    Currency: form.currency,
    ExchangeRate: form.currency === 'EUR' && form.exchangeRate ? num(form.exchangeRate) : undefined,
  };
}

/**
 * Yalnızca değişen alanları gönderir: arşivlenmiş tedarikçi/ürün taşıyan eski faturada
 * açıklama gibi alanlar düzenlenebilsin ve dokunulmayan tutar/stok yeniden yazılmasın.
 */
export function buildUpdateInvoiceRequest(
  form: PurchaseInvoiceFormValues,
  original: PurchaseInvoice
): UpdatePurchaseInvoiceRequest {
  const before = invoiceToForm(original);
  const changed = (...keys: Array<keyof PurchaseInvoiceFormValues>) =>
    keys.some((key) => form[key] !== before[key]);
  const full = buildCreateInvoiceRequest(form);
  const data: UpdatePurchaseInvoiceRequest = {};

  if (changed('invoiceDate')) data.InvoiceDate = full.InvoiceDate;
  if (changed('entryDate')) data.EntryDate = full.EntryDate;
  if (changed('customerId')) data.CustomerId = full.CustomerId;
  if (changed('description')) data.Description = full.Description ?? '';
  if (changed('documentNo')) data.DocumentNo = full.DocumentNo ?? '';
  if (changed('itemId')) data.ItemId = full.ItemId;
  if (changed('warehouseId')) data.WarehouseId = full.WarehouseId;
  if (changed('quantity', 'itemId', 'warehouseId')) data.Quantity = full.Quantity;
  if (changed('quantity', 'unitPrice', 'discount', 'vatRate')) {
    data.Subtotal = full.Subtotal;
    data.VatAmount = full.VatAmount;
    data.TotalAmount = full.TotalAmount;
    data.Iskonto = full.Iskonto;
    data.VatRate = full.VatRate;
  }
  if (changed('currency')) data.Currency = full.Currency;
  if (changed('currency', 'exchangeRate') && full.ExchangeRate != null) data.ExchangeRate = full.ExchangeRate;
  return data;
}

/** Kaydedince stoğa ne olacağını anlatır. */
export function describeStockEffect(
  form: PurchaseInvoiceFormValues,
  original?: PurchaseInvoice | null
): { tone: 'add' | 'change' | 'none'; text: string } {
  const before = original ? invoiceToForm(original) : null;
  const unchanged =
    before &&
    before.itemId === form.itemId &&
    before.warehouseId === form.warehouseId &&
    before.quantity === form.quantity;
  if (unchanged) return { tone: 'none', text: 'Stok değişmez.' };
  if (!form.itemId || !form.warehouseId) {
    return { tone: 'none', text: 'Stok girişi yapılmaz; stoğa işlemek için ürün ve depo seçin.' };
  }
  const quantity = num(form.quantity);
  if (original && invoiceAffectsStock(original)) {
    return {
      tone: 'change',
      text: `Önceki ${original.Quantity} adetlik giriş geri alınır, seçili depoya ${quantity} adet işlenir.`,
    };
  }
  return { tone: 'add', text: `Kaydedince seçili depoya ${quantity} adet stok girer.` };
}

export function invoiceDeleteMessage(invoice: PurchaseInvoice): string {
  const label = [`#${invoice.InvoiceId}`, invoice.CustomerName].filter(Boolean).join(' · ');
  const stock = invoiceAffectsStock(invoice)
    ? `\n${invoice.WarehouseName || 'Depo'} stoğundan ${invoice.Quantity} adet ${invoice.ItemName || 'ürün'} düşülür.`
    : '';
  return `${label} faturası kalıcı olarak silinir.${stock}`;
}
