import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { PencilSimpleIcon, ReceiptIcon, TrashIcon } from '@phosphor-icons/react';
import type { AuditLog, PurchaseInvoice } from '../models';
import { auditLogService } from '../services/auditLogService';
import { purchaseInvoiceService } from '../services/purchaseInvoiceService';
import AuditLogTimeline from '../components/AuditLogTimeline';
import ConfirmModal from '../components/modals/ConfirmModal';
import { PageActions } from '../components/PageActions';
import PageLoader from '../components/PageLoader';
import InvoiceStockBadge from '../components/purchaseInvoices/InvoiceStockBadge';
import InvoiceTotalsCard from '../components/purchaseInvoices/InvoiceTotalsCard';
import PurchaseInvoiceForm from '../components/purchaseInvoices/PurchaseInvoiceForm';
import { useTab, useTabReturn, useTabTitle } from '../components/tabs/TabContext';
import { toast } from '../hooks/useToast';
import { useAuthStore } from '../store/authStore';
import { invalidateData } from '../store/dataInvalidationStore';
import { acknowledgeTabSaved, useTabStore } from '../store/tabStore';
import { getApiErrorMessage } from '../utils/apiError';
import { customerPath, inventoryPath, type PurchaseInvoiceTabState } from '../utils/entityNavigation';
import { formatDate } from '../utils/formatters';
import {
  calculateInvoiceTotals,
  formatInvoiceMoney,
  invoiceAffectsStock,
  invoiceCurrency,
  invoiceDeleteMessage,
  invoiceToForm,
  invoiceUnitPrice,
  invoiceVatRate,
} from '../utils/purchaseInvoice';

const card = 'rounded border border-background-border bg-background-panel p-3';
const cardTitle = 'mb-2 text-sm font-semibold';
const actionButton = 'btn-secondary py-1.5 px-3 text-sm inline-flex items-center gap-1.5 disabled:opacity-60';
const linkClass = 'text-left text-primary hover:underline';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-text-secondary">{label}</dt>
      <dd className="text-sm break-words whitespace-pre-wrap">{children || '—'}</dd>
    </div>
  );
}

/** Alış faturası sayfası: `/new` yeni kayıt formu, `/:id` detay ve aynı sekmede düzenleme. */
export default function PurchaseInvoiceDetailPage() {
  const { id } = useParams();
  const tab = useTab();
  const requestClose = useTabStore((state) => state.requestClose);

  if (id != null) return <PurchaseInvoiceDetail invoiceId={Number(id)} />;
  return (
    <PurchaseInvoiceForm
      invoice={null}
      onCancel={() => requestClose(tab.tabId)}
      onSaved={() => {
        // Kayıt sonrası sekme kapanır, açan listeye dönülür.
        acknowledgeTabSaved(tab.tabId);
        requestClose(tab.tabId);
      }}
    />
  );
}

function PurchaseInvoiceDetail({ invoiceId }: { invoiceId: number }) {
  const validId = Number.isInteger(invoiceId) && invoiceId > 0;
  const navigate = useNavigate();
  const location = useLocation();
  const tab = useTab();
  const requestClose = useTabStore((state) => state.requestClose);
  const permissions = useAuthStore((state) => state.user)?.permissions ?? [];
  const canUpdate = permissions.includes('purchaseInvoices_update');
  const canDelete = permissions.includes('purchaseInvoices_delete');
  const canViewLogs = permissions.includes('auditLogs_view');

  const [invoice, setInvoice] = useState<PurchaseInvoice | null>(null);
  const [loading, setLoading] = useState(validId);
  const [loadError, setLoadError] = useState<string | null>(validId ? null : 'Alış faturası bulunamadı.');
  const [editing, setEditing] = useState(false);
  const [showDiscard, setShowDiscard] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [logsLoading, setLogsLoading] = useState(true);
  const [logsError, setLogsError] = useState(false);

  useTabTitle(validId ? `Alış Faturası #${invoiceId}` : null);

  const load = useCallback(async () => {
    if (!validId) return;
    try {
      setLoading(true);
      setInvoice(await purchaseInvoiceService.getByIdAsync(invoiceId));
      setLoadError(null);
    } catch (err) {
      setLoadError(getApiErrorMessage(err) || 'Alış faturası yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }, [invoiceId, validId]);

  const loadLogs = useCallback(async () => {
    if (!validId || !canViewLogs) return;
    try {
      const rows = await auditLogService.getAuditLogsAsync({
        tableName: 'PurchaseInvoices',
        recordId: invoiceId,
        limit: 50,
      });
      setLogs(rows ?? []);
      setLogsError(false);
    } catch {
      setLogsError(true);
    } finally {
      setLogsLoading(false);
    }
  }, [invoiceId, validId, canViewLogs]);

  const refresh = useCallback(() => {
    void load();
    void loadLogs();
  }, [load, loadLogs]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useTabReturn(() => {
    // Düzenleme sırasında karşılaştırılan kayıt değişmesin
    if (!editing) refresh();
  });

  // Listeden "Düzenle" ile gelindi; istek bir kez uygulanır ve sekmeden silinir.
  const startInEditMode = Boolean((location.state as PurchaseInvoiceTabState | null)?.startInEditMode);
  useEffect(() => {
    if (!startInEditMode) return;
    if (canUpdate) setEditing(true);
    navigate(location.pathname, { replace: true, state: null });
  }, [startInEditMode, canUpdate, navigate, location.pathname]);

  const deleteInvoice = async () => {
    if (!invoice) return;
    try {
      setDeleting(true);
      await purchaseInvoiceService.deleteAsync(invoiceId);
      toast.success(`#${invoiceId} numaralı fatura silindi.`);
      if (invoiceAffectsStock(invoice)) invalidateData('inventory');
      requestClose(tab.tabId);
    } catch (err) {
      toast.error(getApiErrorMessage(err) || 'Fatura silinemedi.');
      setDeleting(false);
    }
  };

  if (!invoice) {
    if (loading) return <PageLoader />;
    return (
      <div className="flex h-full items-center justify-center gap-3 text-sm text-text-secondary">
        <span>{loadError}</span>
        {validId && (
          <button type="button" className="btn-secondary" onClick={refresh}>
            Yeniden dene
          </button>
        )}
        <button type="button" className="btn-secondary" onClick={() => requestClose(tab.tabId)}>
          Sekmeyi kapat
        </button>
      </div>
    );
  }

  if (editing) {
    return (
      <>
        <PurchaseInvoiceForm
          invoice={invoice}
          onCancel={() => {
            const dirty = useTabStore.getState().tabs.find((t) => t.id === tab.tabId)?.dirty;
            if (dirty) setShowDiscard(true);
            else setEditing(false);
          }}
          onSaved={() => {
            setEditing(false);
            refresh();
          }}
        />
        <ConfirmModal
          open={showDiscard}
          title="Değişiklikler silinsin mi?"
          message="Bu faturada kaydedilmemiş değişiklikler var."
          confirmLabel="Değişiklikleri sil"
          cancelLabel="Düzenlemeye dön"
          variant="danger"
          onConfirm={() => {
            setShowDiscard(false);
            setEditing(false);
          }}
          onCancel={() => setShowDiscard(false)}
        />
      </>
    );
  }

  const inv = invoice;
  const currency = invoiceCurrency(inv);

  return (
    <div className="space-y-2">
      <div className={`${card} flex flex-wrap items-center gap-x-3 gap-y-2`}>
        <ReceiptIcon size={22} className="text-accent" />
        <h1 className="text-lg font-semibold">Alış Faturası #{inv.InvoiceId}</h1>
        <InvoiceStockBadge invoice={inv} />
        <PageActions>
          <button type="button" className={actionButton} onClick={refresh} disabled={loading}>
            Yenile
          </button>
          {canUpdate && (
            <button type="button" className={actionButton} onClick={() => setEditing(true)} disabled={loading}>
              <PencilSimpleIcon size={16} /> Düzenle
            </button>
          )}
          {canDelete && (
            <button type="button" className={`${actionButton} text-red-400`} onClick={() => setShowDelete(true)}>
              <TrashIcon size={16} /> Sil
            </button>
          )}
        </PageActions>
      </div>

      {loadError && (
        <div className="rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400" role="alert">
          Fatura yenilenemedi, son yüklenen bilgiler gösteriliyor: {loadError}
        </div>
      )}

      <div className="grid gap-2 xl:grid-cols-[3fr_2fr] items-start">
        <div className="space-y-2 min-w-0">
          <section className={card}>
            <h2 className={cardTitle}>Fatura bilgileri</h2>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 md:grid-cols-3">
              <div className="col-span-full">
                <Field label="Tedarikçi">
                  {permissions.includes('customers_view') ? (
                    <button type="button" className={linkClass} onClick={() => navigate(customerPath(inv.CustomerId))}>
                      {inv.CustomerName || `#${inv.CustomerId}`}
                    </button>
                  ) : (
                    inv.CustomerName
                  )}
                </Field>
              </div>
              <Field label="Evrak no">{inv.DocumentNo}</Field>
              <Field label="Fatura tarihi">{formatDate(inv.InvoiceDate)}</Field>
              <Field label="Giriş tarihi">{formatDate(inv.EntryDate)}</Field>
              {inv.Description && (
                <div className="col-span-full">
                  <Field label="Açıklama">{inv.Description}</Field>
                </div>
              )}
            </dl>
          </section>

          <section className={card}>
            <h2 className={cardTitle}>Ürün ve stok girişi</h2>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 md:grid-cols-4">
              <Field label="Ürün">
                {inv.ItemId && permissions.includes('inventory_view') ? (
                  <button type="button" className={linkClass} onClick={() => navigate(inventoryPath(inv.ItemId!))}>
                    {inv.ItemName || `#${inv.ItemId}`}
                  </button>
                ) : (
                  inv.ItemName
                )}
              </Field>
              <Field label="Depo">{inv.WarehouseName}</Field>
              <Field label="Miktar">{inv.Quantity}</Field>
              <Field label="Birim fiyat (KDV hariç)">{formatInvoiceMoney(invoiceUnitPrice(inv), currency)}</Field>
            </dl>
          </section>
        </div>

        <section className={`${card} min-w-0`}>
          <h2 className={cardTitle}>Tutar</h2>
          {/* Kayıtlı tutarlar esas alınır; yalnızca brüt ve iskonto satırı türetilir */}
          <InvoiceTotalsCard
            totals={{
              ...calculateInvoiceTotals(invoiceToForm(inv)),
              subtotal: inv.Subtotal,
              vatAmount: inv.VatAmount,
              total: inv.TotalAmount,
            }}
            currency={currency}
            discountRate={inv.Iskonto ?? 0}
            vatRate={invoiceVatRate(inv)}
            exchangeRate={inv.ExchangeRate}
          />
        </section>
      </div>

      {canViewLogs && (
        <section className={card}>
          <h2 className={cardTitle}>İşlem geçmişi</h2>
          {logsError ? (
            <p className="text-sm text-text-secondary">İşlem geçmişi yüklenemedi.</p>
          ) : (
            <AuditLogTimeline logs={logs} loading={logsLoading} />
          )}
        </section>
      )}

      <ConfirmModal
        open={showDelete}
        title="Fatura silinsin mi?"
        message={invoiceDeleteMessage(inv)}
        confirmLabel="Faturayı sil"
        cancelLabel="Vazgeç"
        variant="danger"
        loading={deleting}
        onConfirm={() => void deleteInvoice()}
        onCancel={() => setShowDelete(false)}
      />
    </div>
  );
}
