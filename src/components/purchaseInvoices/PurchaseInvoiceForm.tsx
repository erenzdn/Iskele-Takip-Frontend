import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { MagnifyingGlassIcon, PackageIcon, PlusIcon, ReceiptIcon, XIcon } from '@phosphor-icons/react';
import type { Customer, Inventory, PurchaseInvoice, Warehouse } from '../../models';
import { customerService } from '../../services/customerService';
import { inventoryService } from '../../services/inventoryService';
import { purchaseInvoiceService } from '../../services/purchaseInvoiceService';
import { warehouseService } from '../../services/warehouseService';
import { toast } from '../../hooks/useToast';
import { useAuthStore } from '../../store/authStore';
import { invalidateData } from '../../store/dataInvalidationStore';
import {
  getUserFacingApiErrorMessage,
  isArchivedInventoryApiError,
  userMessageForCustomerRelatedApiError,
} from '../../utils/apiError';
import {
  buildCreateInvoiceRequest,
  buildUpdateInvoiceRequest,
  calculateInvoiceTotals,
  describeStockEffect,
  emptyInvoiceForm,
  invoiceToForm,
  validateInvoiceForm,
  type PurchaseInvoiceCurrency,
  type PurchaseInvoiceFormValues,
} from '../../utils/purchaseInvoice';
import CustomerSearchField from '../CustomerSearchField';
import { PageActions } from '../PageActions';
import ProductPickerModal from '../modals/ProductPickerModal';
import { useTabDirty, useTabReturn } from '../tabs/TabContext';
import InvoiceTotalsCard from './InvoiceTotalsCard';
import { QuickItemPanel, QuickSupplierPanel } from './QuickCreatePanels';

const card = 'rounded border border-background-border bg-background-panel p-3';
const cardTitle = 'mb-2 text-sm font-semibold';
const input = 'input w-full text-sm py-1.5 px-2';
const numberInput = `${input} text-right tabular-nums`;

const STOCK_TONE = {
  add: 'text-emerald-400',
  change: 'text-amber-400',
  none: 'text-text-secondary',
} as const;

function Field({
  label,
  htmlFor,
  action,
  className = '',
  children,
}: {
  label: string;
  htmlFor?: string;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`min-w-0 ${className}`}>
      <div className="mb-0.5 flex items-baseline justify-between gap-2">
        <label className="text-[11px] text-text-secondary" htmlFor={htmlFor}>
          {label}
        </label>
        {action}
      </div>
      {children}
    </div>
  );
}

interface PurchaseInvoiceFormProps {
  /** null: yeni fatura */
  invoice: PurchaseInvoice | null;
  onCancel: () => void;
  onSaved: () => void;
}

/** Alış faturası oluşturma / düzenleme formu */
export default function PurchaseInvoiceForm({ invoice, onCancel, onSaved }: PurchaseInvoiceFormProps) {
  const permissions = useAuthStore((s) => s.user)?.permissions ?? [];
  const [initial] = useState<PurchaseInvoiceFormValues>(() => (invoice ? invoiceToForm(invoice) : emptyInvoiceForm()));
  const [form, setForm] = useState(initial);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [items, setItems] = useState<Inventory[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [listsLoaded, setListsLoaded] = useState(false);
  const [quickPanel, setQuickPanel] = useState<'supplier' | 'item' | null>(null);
  const [showProductPicker, setShowProductPicker] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof PurchaseInvoiceFormValues>(key: K, value: PurchaseInvoiceFormValues[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setError(null);
  };

  const dirty = (Object.keys(initial) as Array<keyof PurchaseInvoiceFormValues>).some(
    (key) => form[key] !== initial[key]
  );
  useTabDirty(dirty);

  const loadLists = useCallback(async () => {
    const [customerRows, itemRows, warehouseRows] = await Promise.allSettled([
      customerService.getAllAsync(),
      inventoryService.getAllAsync(),
      warehouseService.getActiveAsync(),
    ]);
    const failed: string[] = [];
    if (customerRows.status === 'fulfilled') setCustomers(customerRows.value);
    else failed.push('tedarikçi');
    if (itemRows.status === 'fulfilled') setItems(itemRows.value);
    else failed.push('ürün');
    if (warehouseRows.status === 'fulfilled') setWarehouses(warehouseRows.value);
    else failed.push('depo');
    if (failed.length > 0) toast.error(`Liste yüklenemedi: ${failed.join(', ')}.`);
    setListsLoaded(true);
  }, []);

  useEffect(() => {
    void loadLists();
  }, [loadLists]);

  // Başka sekmede eklenen tedarikçi/ürün listede çıksın; girilen form korunur.
  useTabReturn(() => void loadLists());

  // Faturadaki kayıt arşivlenmişse aktif listede yoktur; yine de adıyla görünsün.
  const customerOptions = useMemo(() => {
    if (!invoice || customers.some((c) => c.CustomerId === invoice.CustomerId)) return customers;
    const archived = { CustomerId: invoice.CustomerId, Name: invoice.CustomerName || `#${invoice.CustomerId}` };
    return [archived as Customer, ...customers];
  }, [customers, invoice]);
  const showInvoiceWarehouse =
    invoice?.WarehouseId != null && !warehouses.some((w) => w.WarehouseId === invoice.WarehouseId);

  const canCreateItem = permissions.includes('inventory_create');
  const selectedItem = items.find((item) => item.ItemId === form.itemId);
  const itemName =
    selectedItem?.ItemName ??
    (form.itemId === '' ? null : (invoice?.ItemId === form.itemId && invoice.ItemName) || `#${form.itemId}`);
  const pickedItemIds = useMemo(() => new Set(form.itemId === '' ? [] : [form.itemId]), [form.itemId]);
  const closeProductPicker = useCallback(() => setShowProductPicker(false), []);

  const totals = calculateInvoiceTotals(form);
  const stockEffect = describeStockEffect(form, invoice);

  const save = async () => {
    const invalid = validateInvoiceForm(form, invoice);
    setError(invalid);
    if (invalid) return;
    try {
      setSaving(true);
      if (invoice) {
        const changes = buildUpdateInvoiceRequest(form, invoice);
        if (Object.keys(changes).length > 0) {
          await purchaseInvoiceService.updateAsync(invoice.InvoiceId, changes);
          toast.success('Fatura güncellendi.');
        }
      } else {
        await purchaseInvoiceService.createAsync(buildCreateInvoiceRequest(form));
        toast.success('Alış faturası kaydedildi.');
      }
      if (stockEffect.tone !== 'none') invalidateData('inventory');
      onSaved();
    } catch (err) {
      setError(
        isArchivedInventoryApiError(err)
          ? getUserFacingApiErrorMessage(err, 'purchase-invoice')
          : userMessageForCustomerRelatedApiError(err, 'Fatura kaydedilemedi.')
      );
      setSaving(false);
    }
  };

  const quickAdd = (panel: 'supplier' | 'item', label: string) => (
    <button
      type="button"
      className="inline-flex items-center gap-0.5 text-[11px] text-primary hover:underline"
      onClick={() => setQuickPanel((prev) => (prev === panel ? null : panel))}
      aria-expanded={quickPanel === panel}
    >
      <PlusIcon size={10} weight="bold" /> {label}
    </button>
  );

  return (
    <div className="space-y-2">
      <div className={`${card} flex flex-wrap items-center gap-x-3 gap-y-2`}>
        <ReceiptIcon size={22} className="text-accent" />
        <h1 className="text-lg font-semibold">
          {invoice ? `Alış Faturası #${invoice.InvoiceId} düzenleniyor` : 'Yeni alış faturası'}
        </h1>
        <PageActions>
          <button type="button" className="btn-secondary py-1.5 px-3 text-sm" onClick={onCancel} disabled={saving}>
            Vazgeç
          </button>
          <button
            type="button"
            className="btn-primary py-1.5 px-3 text-sm"
            onClick={() => void save()}
            disabled={saving || !listsLoaded}
          >
            {saving ? 'Kaydediliyor…' : invoice ? 'Değişiklikleri kaydet' : 'Faturayı kaydet'}
          </button>
        </PageActions>
      </div>

      {error && (
        <div
          className="whitespace-pre-wrap rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400"
          role="alert"
        >
          {error}
        </div>
      )}

      <div className="grid gap-2 xl:grid-cols-[3fr_2fr] items-start">
        <div className="space-y-2 min-w-0">
          <section className={card}>
            <h2 className={cardTitle}>Fatura bilgileri</h2>
            <div className="grid grid-cols-1 gap-x-4 gap-y-2.5 sm:grid-cols-3">
              <Field
                className="sm:col-span-3"
                label="Tedarikçi *"
                htmlFor="purchase-supplier"
                action={permissions.includes('customers_create') && quickAdd('supplier', 'Yeni tedarikçi')}
              >
                <CustomerSearchField
                  id="purchase-supplier"
                  customers={customerOptions}
                  value={form.customerId}
                  onChange={(id) => set('customerId', id)}
                />
              </Field>
              {quickPanel === 'supplier' && (
                <QuickSupplierPanel
                  onCancel={() => setQuickPanel(null)}
                  onCreated={async (id) => {
                    await loadLists();
                    set('customerId', id);
                    setQuickPanel(null);
                  }}
                />
              )}
              <Field label="Fatura tarihi *" htmlFor="purchase-invoice-date">
                <input
                  id="purchase-invoice-date"
                  type="date"
                  className={input}
                  value={form.invoiceDate}
                  onChange={(e) => set('invoiceDate', e.target.value)}
                />
              </Field>
              <Field label="Giriş tarihi *" htmlFor="purchase-entry-date">
                <input
                  id="purchase-entry-date"
                  type="date"
                  className={input}
                  value={form.entryDate}
                  onChange={(e) => set('entryDate', e.target.value)}
                />
              </Field>
              <Field label="Evrak no" htmlFor="purchase-document-no">
                <input
                  id="purchase-document-no"
                  className={input}
                  maxLength={100}
                  value={form.documentNo}
                  onChange={(e) => set('documentNo', e.target.value)}
                />
              </Field>
              <Field label="Açıklama" htmlFor="purchase-description" className="sm:col-span-3">
                <input
                  id="purchase-description"
                  className={input}
                  maxLength={500}
                  value={form.description}
                  onChange={(e) => set('description', e.target.value)}
                />
              </Field>
            </div>
          </section>

          <section className={card}>
            <h2 className={cardTitle}>Ürün ve stok girişi</h2>
            <div className="grid grid-cols-1 gap-x-4 gap-y-2.5 sm:grid-cols-3">
              <Field
                className="sm:col-span-2"
                label="Ürün"
                htmlFor="purchase-item"
                action={canCreateItem && quickAdd('item', 'Yeni ürün')}
              >
                <div className="flex gap-1.5">
                  <button
                    id="purchase-item"
                    type="button"
                    className={`${input} h-[42px] min-w-0 flex items-center gap-2 text-left hover:bg-background-hover disabled:opacity-60`}
                    onClick={() => setShowProductPicker(true)}
                    disabled={!listsLoaded}
                    aria-haspopup="dialog"
                  >
                    <MagnifyingGlassIcon size={16} className="shrink-0 text-text-secondary" />
                    {itemName ? (
                      <>
                        <span className="truncate">{itemName}</span>
                        {selectedItem?.ItemCode && (
                          <span className="shrink-0 text-xs text-text-secondary">{selectedItem.ItemCode}</span>
                        )}
                        <span className="ml-auto shrink-0 text-xs text-primary">Değiştir</span>
                      </>
                    ) : (
                      <span className="text-text-secondary">Ürün seç</span>
                    )}
                  </button>
                  {/* Kayıtlı faturadan ürün kaldırılamaz (bkz. validateInvoiceForm) */}
                  {form.itemId !== '' && !invoice?.ItemId && (
                    <button
                      type="button"
                      className="btn-secondary h-[42px] shrink-0 px-3 py-0"
                      onClick={() => set('itemId', '')}
                      title="Ürünü kaldır"
                      aria-label="Ürünü kaldır"
                    >
                      <XIcon size={16} />
                    </button>
                  )}
                </div>
              </Field>
              <Field label="Depo" htmlFor="purchase-warehouse">
                <select
                  id="purchase-warehouse"
                  className={`${input} h-[42px]`}
                  value={form.warehouseId}
                  onChange={(e) => set('warehouseId', e.target.value ? Number(e.target.value) : '')}
                >
                  <option value="">Depo seçin</option>
                  {showInvoiceWarehouse && (
                    <option value={invoice.WarehouseId}>{invoice.WarehouseName || `#${invoice.WarehouseId}`}</option>
                  )}
                  {warehouses.map((w) => (
                    <option key={w.WarehouseId} value={w.WarehouseId}>
                      {w.WarehouseName}
                    </option>
                  ))}
                </select>
              </Field>
              {quickPanel === 'item' && (
                <QuickItemPanel
                  onCancel={() => setQuickPanel(null)}
                  onCreated={async (id) => {
                    await loadLists();
                    set('itemId', id);
                    setQuickPanel(null);
                  }}
                />
              )}
            </div>
            <p
              className={`mt-3 flex items-center gap-1.5 border-t border-background-border pt-2 text-xs ${STOCK_TONE[stockEffect.tone]}`}
            >
              <PackageIcon size={14} className="shrink-0" /> {stockEffect.text}
            </p>
          </section>
        </div>

        <section className={`${card} min-w-0`}>
          <h2 className={cardTitle}>Tutar</h2>
          <div className="grid grid-cols-2 gap-x-4 gap-y-2.5">
            <Field label="Miktar *" htmlFor="purchase-quantity">
              <input
                id="purchase-quantity"
                type="number"
                min="1"
                step="1"
                className={numberInput}
                value={form.quantity}
                onChange={(e) => set('quantity', e.target.value)}
              />
            </Field>
            <Field label={`Birim fiyat (${form.currency}, KDV hariç) *`} htmlFor="purchase-unit-price">
              <input
                id="purchase-unit-price"
                type="number"
                min="0"
                step="any"
                placeholder="0,00"
                className={numberInput}
                value={form.unitPrice}
                onChange={(e) => set('unitPrice', e.target.value)}
              />
            </Field>
            <Field label="İskonto %" htmlFor="purchase-discount">
              <input
                id="purchase-discount"
                type="number"
                min="0"
                max="100"
                step="0.01"
                className={numberInput}
                value={form.discount}
                onChange={(e) => set('discount', e.target.value)}
              />
            </Field>
            <Field label="KDV %" htmlFor="purchase-vat">
              <input
                id="purchase-vat"
                type="number"
                min="0"
                max="100"
                step="1"
                className={numberInput}
                value={form.vatRate}
                onChange={(e) => set('vatRate', e.target.value)}
              />
            </Field>
            <Field label="Para birimi" htmlFor="purchase-currency">
              <select
                id="purchase-currency"
                className={input}
                value={form.currency}
                onChange={(e) => set('currency', e.target.value as PurchaseInvoiceCurrency)}
              >
                <option value="TL">TL</option>
                <option value="EUR">EUR</option>
              </select>
            </Field>
            {form.currency === 'EUR' && (
              <Field label="Kur (1 EUR = ? TL)" htmlFor="purchase-exchange-rate">
                <input
                  id="purchase-exchange-rate"
                  type="number"
                  min="0"
                  step="0.0001"
                  className={numberInput}
                  value={form.exchangeRate}
                  onChange={(e) => set('exchangeRate', e.target.value)}
                />
              </Field>
            )}
          </div>
          <div className="mt-3 border-t border-background-border pt-3">
            <InvoiceTotalsCard
              totals={totals}
              currency={form.currency}
              discountRate={Number(form.discount) || 0}
              vatRate={Number(form.vatRate) || 0}
              exchangeRate={Number(form.exchangeRate) || null}
            />
          </div>
        </section>
      </div>

      <ProductPickerModal
        open={showProductPicker}
        onClose={closeProductPicker}
        items={items}
        singleSelect
        displayMode="quote"
        quotePricing="sale"
        currency={form.currency === 'EUR' ? 'EUR' : 'TRY'}
        pickedItemIds={pickedItemIds}
        onItemSelect={(item) => {
          set('itemId', item.ItemId);
          setQuickPanel((prev) => (prev === 'item' ? null : prev));
        }}
        onAddNewItem={
          canCreateItem
            ? () => {
                closeProductPicker();
                setQuickPanel('item');
              }
            : null
        }
      />
    </div>
  );
}
