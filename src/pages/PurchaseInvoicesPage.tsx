import { useCallback, useEffect, useMemo, useState, type MouseEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { FunnelSimpleXIcon, PencilSimpleIcon, PlusIcon, ReceiptIcon } from '@phosphor-icons/react';
import type { PurchaseInvoice } from '../models';
import { purchaseInvoiceService } from '../services/purchaseInvoiceService';
import ConfirmModal from '../components/modals/ConfirmModal';
import DataTable from '../components/DataTable';
import FilterChip from '../components/FilterChip';
import { PageActions } from '../components/PageActions';
import InvoiceStockBadge from '../components/purchaseInvoices/InvoiceStockBadge';
import { useTabReturn } from '../components/tabs/TabContext';
import { useContextMenu, type ContextMenuActionHandlers } from '../context-menu';
import { RowMenuButton, menuPosition } from '../context-menu/RowMenuButton';
import { copyWithToast } from '../context-menu/shipmentMenu';
import { SortIndicator, sortRows, useTableSort } from '../hooks/useTableSort';
import { toast } from '../hooks/useToast';
import { useAuthStore } from '../store/authStore';
import { invalidateData } from '../store/dataInvalidationStore';
import { getApiErrorMessage } from '../utils/apiError';
import {
  customerPath,
  inventoryPath,
  purchaseInvoicePath,
  type PurchaseInvoiceTabState,
} from '../utils/entityNavigation';
import { formatDate } from '../utils/formatters';
import {
  filterPurchaseInvoices,
  formatInvoiceMoney,
  invoiceAffectsStock,
  invoiceCurrency,
  invoiceDeleteMessage,
  sumInvoicesByCurrency,
} from '../utils/purchaseInvoice';

type StockFilter = '' | 'stock' | 'noStock';

const th =
  'text-left py-1 px-2 font-medium text-text-secondary whitespace-nowrap border-r border-background-border last:border-r-0 bg-background-hover';
const td = 'py-1 px-2 align-middle border-r border-background-border/60 last:border-r-0';

const SORT_VALUES = {
  id: (inv: PurchaseInvoice) => inv.InvoiceId,
  documentNo: (inv: PurchaseInvoice) => inv.DocumentNo,
  date: (inv: PurchaseInvoice) => new Date(inv.InvoiceDate),
  supplier: (inv: PurchaseInvoice) => inv.CustomerName,
  item: (inv: PurchaseInvoice) => inv.ItemName,
  warehouse: (inv: PurchaseInvoice) => inv.WarehouseName,
  quantity: (inv: PurchaseInvoice) => inv.Quantity,
  subtotal: (inv: PurchaseInvoice) => inv.Subtotal,
  vat: (inv: PurchaseInvoice) => inv.VatAmount,
  total: (inv: PurchaseInvoice) => inv.TotalAmount,
};
type SortKey = keyof typeof SORT_VALUES;

/**
 * Alış faturaları listesi. Satıra tıklayınca faturanın detay sayfası açılır;
 * sağ tık menüsü ve "⋯" düğmesi aynı işlem listesini açar.
 */
export default function PurchaseInvoicesPage() {
  const navigate = useNavigate();
  const permissions = useAuthStore((s) => s.user)?.permissions ?? [];
  const canCreate = permissions.includes('purchaseInvoices_create');
  const canUpdate = permissions.includes('purchaseInvoices_update');
  const { openContextMenu } = useContextMenu();

  const [invoices, setInvoices] = useState<PurchaseInvoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [warehouseId, setWarehouseId] = useState<number | ''>('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [stockFilter, setStockFilter] = useState<StockFilter>('');
  const { sort, toggleSort } = useTableSort<SortKey>({ key: 'date', dir: 'desc' });

  const [deleteTarget, setDeleteTarget] = useState<PurchaseInvoice | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    try {
      setLoading(true);
      setInvoices(await purchaseInvoiceService.getAllAsync());
      setLoadError(null);
    } catch (err) {
      setLoadError(getApiErrorMessage(err) || 'Alış faturaları yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Detay sekmesinde yapılan değişiklikler, bu sekmeye dönüldüğünde yansısın.
  useTabReturn(() => void load());

  const filtersActive = Boolean(search.trim() || warehouseId !== '' || dateFrom || dateTo || stockFilter);
  const clearFilters = () => {
    setSearch('');
    setWarehouseId('');
    setDateFrom('');
    setDateTo('');
    setStockFilter('');
  };

  /** Depo seçenekleri faturalardan gelir: arşivlenmiş depoların faturaları da süzülebilsin */
  const warehouses = useMemo(() => {
    const names = new Map<number, string>();
    for (const inv of invoices) {
      if (inv.WarehouseId) names.set(inv.WarehouseId, inv.WarehouseName || `#${inv.WarehouseId}`);
    }
    return [...names].sort((a, b) => a[1].localeCompare(b[1], 'tr-TR'));
  }, [invoices]);

  // Çiplerdeki sayılar, stok durumu dışındaki filtrelere uyar.
  const matching = useMemo(
    () => filterPurchaseInvoices(invoices, { search, warehouseId, dateFrom, dateTo }),
    [invoices, search, warehouseId, dateFrom, dateTo]
  );
  const stockCount = useMemo(() => matching.filter(invoiceAffectsStock).length, [matching]);
  const visible = useMemo(() => {
    const rows = stockFilter
      ? matching.filter((inv) => invoiceAffectsStock(inv) === (stockFilter === 'stock'))
      : matching;
    return sortRows(rows, sort, (inv, key) => SORT_VALUES[key](inv));
  }, [matching, stockFilter, sort]);
  const sums = useMemo(() => sumInvoicesByCurrency(visible), [visible]);

  const openNew = () => navigate(purchaseInvoicePath('new'));
  const openInvoice = (id: number) => navigate(purchaseInvoicePath(id));
  const openEdit = (id: number) =>
    navigate(purchaseInvoicePath(id), { state: { startInEditMode: true } satisfies PurchaseInvoiceTabState });

  const deleteInvoice = async () => {
    if (!deleteTarget) return;
    try {
      setDeleting(true);
      await purchaseInvoiceService.deleteAsync(deleteTarget.InvoiceId);
      toast.success(`#${deleteTarget.InvoiceId} numaralı fatura silindi.`);
      if (invoiceAffectsStock(deleteTarget)) invalidateData('inventory');
      setDeleteTarget(null);
      void load();
    } catch (err) {
      toast.error(getApiErrorMessage(err) || 'Fatura silinemedi.');
    } finally {
      setDeleting(false);
    }
  };

  const openMenu = (event: MouseEvent<HTMLElement>, inv: PurchaseInvoice) => {
    event.preventDefault();
    event.stopPropagation();
    const handlers: ContextMenuActionHandlers = {
      'purchaseInvoice.open': () => openInvoice(inv.InvoiceId),
      'purchaseInvoice.edit': () => openEdit(inv.InvoiceId),
      'purchaseInvoice.openSupplier': () => navigate(customerPath(inv.CustomerId)),
      'purchaseInvoice.openItem': () => {
        if (inv.ItemId) navigate(inventoryPath(inv.ItemId));
      },
      'purchaseInvoice.copyDocumentNo': () => copyWithToast(inv.DocumentNo, 'Evrak no'),
      'purchaseInvoice.delete': () => setDeleteTarget(inv),
    };
    if (inv.CustomerName) {
      const supplier = inv.CustomerName;
      handlers['purchaseInvoice.filterSupplier'] = () => {
        clearFilters();
        setSearch(supplier);
      };
    }
    openContextMenu({
      menuKey: 'purchaseInvoiceRow',
      ...menuPosition(event),
      target: {
        entityType: 'purchaseInvoice',
        entityId: inv.InvoiceId,
        itemName: `#${inv.InvoiceId}`,
        rawData: { InvoiceId: inv.InvoiceId, DocumentNo: inv.DocumentNo, ItemId: inv.ItemId },
      },
      handlers,
    });
  };

  /** DataTable başlıkta doğrudan <th> bekler; bu yüzden bileşen değil fonksiyon */
  const sortTh = (key: SortKey, label: string, className = '') => (
    <th
      className={`${th} cursor-pointer select-none hover:text-text-primary ${className}`}
      onClick={() => toggleSort(key)}
      aria-sort={sort.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
    >
      {label}
      <SortIndicator active={sort.key === key} dir={sort.dir} />
    </th>
  );

  return (
    <div>
      <div className="mb-1.5 rounded border border-background-border bg-background-panel p-1.5 space-y-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Ara: tedarikçi, evrak no, ürün, açıklama"
            aria-label="Alış faturalarında ara"
            className="input py-1.5 px-2 text-sm min-w-[300px]"
          />
          <select
            value={warehouseId}
            onChange={(e) => setWarehouseId(e.target.value === '' ? '' : Number(e.target.value))}
            className="input py-1.5 px-2 text-sm min-w-[140px]"
            title="Depo"
          >
            <option value="">Tüm depolar</option>
            {warehouses.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          <span className="text-xs text-text-secondary">Fatura tarihi</span>
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="input py-1.5 px-2 text-sm w-[130px]"
            title="Başlangıç"
          />
          <span className="text-text-secondary text-xs">–</span>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="input py-1.5 px-2 text-sm w-[130px]"
            title="Bitiş"
          />
          {filtersActive && (
            <button
              type="button"
              className="inline-flex items-center gap-1 text-xs text-text-secondary hover:text-text-primary px-1.5 py-1"
              onClick={clearFilters}
              title="Tüm filtreleri temizle"
            >
              <FunnelSimpleXIcon size={14} /> Temizle
            </button>
          )}
          <PageActions>
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className="btn-secondary py-1.5 px-3 text-sm"
            >
              Yenile
            </button>
            {canCreate && (
              <button
                type="button"
                onClick={openNew}
                className="btn-primary py-1.5 px-3 text-sm inline-flex items-center gap-1.5"
              >
                <PlusIcon size={14} weight="bold" /> Yeni fatura
              </button>
            )}
          </PageActions>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <FilterChip active={stockFilter === ''} onClick={() => setStockFilter('')}>
            Tümü
          </FilterChip>
          <FilterChip
            active={stockFilter === 'stock'}
            onClick={() => setStockFilter('stock')}
            count={stockCount}
            title="Ürün ve depo seçilmiş, miktarı stoğa eklenmiş faturalar"
          >
            Stoğa işlenen
          </FilterChip>
          <FilterChip
            active={stockFilter === 'noStock'}
            onClick={() => setStockFilter('noStock')}
            count={matching.length - stockCount}
            title="Ürün veya depo seçilmediği için stok girişi yapmayan faturalar"
          >
            Stok girişi olmayan
          </FilterChip>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-x-4 gap-y-0.5 text-text-secondary">
            <span>{visible.length} fatura</span>
            {sums.map((sum) => (
              <span key={sum.currency} className="whitespace-nowrap tabular-nums">
                Ara toplam {formatInvoiceMoney(sum.subtotal, sum.currency)} · KDV{' '}
                {formatInvoiceMoney(sum.vat, sum.currency)} · Toplam{' '}
                <strong className="text-text-primary">{formatInvoiceMoney(sum.total, sum.currency)}</strong>
              </span>
            ))}
          </div>
        </div>
      </div>

      {loadError && (
        <div
          className="mb-1.5 flex flex-wrap items-center gap-3 rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400"
          role="alert"
        >
          <span>
            {invoices.length > 0 ? `Liste yenilenemedi, son yüklenen kayıtlar gösteriliyor: ${loadError}` : loadError}
          </span>
          <button
            type="button"
            className="btn-secondary py-1 px-3 text-xs"
            onClick={() => void load()}
            disabled={loading}
          >
            Yeniden dene
          </button>
        </div>
      )}

      {invoices.length === 0 && loading ? (
        <div className="flex items-center justify-center py-16 text-text-secondary">Yükleniyor...</div>
      ) : invoices.length === 0 && loadError ? null : visible.length === 0 ? (
        <div className="card flex flex-col items-center justify-center py-16 gap-2">
          <ReceiptIcon size={48} weight="duotone" className="text-text-secondary" />
          <div className="text-lg opacity-50">
            {filtersActive ? 'Filtrelere uyan fatura yok' : 'Henüz alış faturası yok'}
          </div>
          <div className="text-sm opacity-40">
            {filtersActive
              ? 'Filtreleri değiştirin ya da temizleyin.'
              : 'Ürün ve depo seçerek girilen faturalar stoğu da günceller.'}
          </div>
          {filtersActive ? (
            <button type="button" className="btn-secondary py-1 px-3 text-sm mt-2" onClick={clearFilters}>
              Filtreleri temizle
            </button>
          ) : (
            canCreate && (
              <button type="button" className="btn-primary py-1 px-3 text-sm mt-2" onClick={openNew}>
                Yeni fatura
              </button>
            )
          )}
        </div>
      ) : (
        <div className="border border-background-border rounded-panel overflow-hidden bg-background-panel">
          <div className="overflow-auto max-h-[calc(100vh-190px)] min-h-[200px]">
            <DataTable tableId="PurchaseInvoicesPage.list" className="w-full text-xs border-collapse text-text-primary">
              <thead className="sticky top-0 z-10 border-b border-background-border">
                <tr>
                  {sortTh('id', 'Fatura no')}
                  {sortTh('documentNo', 'Evrak no')}
                  {sortTh('date', 'Fatura tarihi')}
                  {sortTh('supplier', 'Tedarikçi')}
                  {sortTh('item', 'Ürün')}
                  {sortTh('quantity', 'Miktar', 'text-right')}
                  {sortTh('warehouse', 'Depo')}
                  <th className={th}>Stok</th>
                  <th className={th}>Açıklama</th>
                  {sortTh('subtotal', 'Ara toplam', 'text-right')}
                  {sortTh('vat', 'KDV', 'text-right')}
                  {sortTh('total', 'Toplam', 'text-right')}
                  <th className={`${th} text-center w-20`}>İşlem</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((inv, index) => {
                  const currency = invoiceCurrency(inv);
                  return (
                    <tr
                      key={inv.InvoiceId}
                      className={`border-b border-background-border hover:bg-background-hover cursor-pointer ${
                        index % 2 === 0 ? 'bg-background-panel' : 'bg-background-surface'
                      }`}
                      onClick={() => openInvoice(inv.InvoiceId)}
                      onContextMenu={(event) => openMenu(event, inv)}
                      title="Tıkla: fatura detayı · Sağ tık: işlemler"
                    >
                      <td className={td}>
                        <span className="font-medium text-primary">#{inv.InvoiceId}</span>
                      </td>
                      <td className={td}>{inv.DocumentNo || '—'}</td>
                      <td className={td}>{formatDate(inv.InvoiceDate)}</td>
                      <td className={`${td} font-medium`}>{inv.CustomerName || '—'}</td>
                      <td className={td}>{inv.ItemName || '—'}</td>
                      <td className={`${td} text-right tabular-nums`}>{inv.Quantity ?? '—'}</td>
                      <td className={td}>{inv.WarehouseName || '—'}</td>
                      <td className={td}>
                        <InvoiceStockBadge invoice={inv} />
                      </td>
                      <td
                        className={`${td} max-w-[220px] truncate text-text-secondary`}
                        title={inv.Description || undefined}
                      >
                        {inv.Description || '—'}
                      </td>
                      <td className={`${td} text-right tabular-nums whitespace-nowrap`}>
                        {formatInvoiceMoney(inv.Subtotal, currency)}
                      </td>
                      <td className={`${td} text-right tabular-nums whitespace-nowrap text-text-secondary`}>
                        {formatInvoiceMoney(inv.VatAmount, currency)}
                      </td>
                      <td className={`${td} text-right tabular-nums whitespace-nowrap font-semibold`}>
                        {formatInvoiceMoney(inv.TotalAmount, currency)}
                      </td>
                      <td className={`${td} whitespace-nowrap`} onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-0.5">
                          {canUpdate && (
                            <button
                              type="button"
                              className="p-1 rounded hover:bg-background-secondary text-text-secondary hover:text-text-primary"
                              onClick={() => openEdit(inv.InvoiceId)}
                              title="Faturayı düzenle"
                              aria-label={`#${inv.InvoiceId} düzenle`}
                            >
                              <PencilSimpleIcon size={16} />
                            </button>
                          )}
                          <RowMenuButton onClick={(e) => openMenu(e, inv)} label={`#${inv.InvoiceId} işlemleri`} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </DataTable>
          </div>
        </div>
      )}

      <ConfirmModal
        open={deleteTarget != null}
        title="Fatura silinsin mi?"
        message={deleteTarget ? invoiceDeleteMessage(deleteTarget) : ''}
        confirmLabel="Faturayı sil"
        cancelLabel="Vazgeç"
        variant="danger"
        loading={deleting}
        onConfirm={() => void deleteInvoice()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
