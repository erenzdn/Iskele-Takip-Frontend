import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { FilePdfIcon, PencilSimpleIcon, TruckIcon, XCircleIcon } from '@phosphor-icons/react';
import { isContractActive, type Attachment, type Contract, type InventoryContractLineItem, type Shipment } from '../models';
import { shipmentService } from '../services/shipmentService';
import { contractService } from '../services/contractService';
import CancelShipmentModal from '../components/modals/CancelShipmentModal';
import ConfirmDeliveryModal from '../components/modals/ConfirmDeliveryModal';
import ConfirmModal from '../components/modals/ConfirmModal';
import CreateShipmentModal from '../components/modals/CreateShipmentModal';
import DataTable from '../components/DataTable';
import { PageActions } from '../components/PageActions';
import PageLoader from '../components/PageLoader';
import DeliveryStatusBadge from '../components/shipments/DeliveryStatusBadge';
import { ShipmentDeliverySection } from '../components/shipments/ShipmentDetailsPanel';
import { useTab, useTabReturn, useTabTitle } from '../components/tabs/TabContext';
import { useShipmentPdfPreview } from '../hooks/useShipmentPdfPreview';
import { toast } from '../hooks/useToast';
import { useAuthStore } from '../store/authStore';
import { invalidateData } from '../store/dataInvalidationStore';
import { useTabStore } from '../store/tabStore';
import { getApiErrorMessage } from '../utils/apiError';
import { contractPath, customerPath, type ContractTabState } from '../utils/entityNavigation';
import { formatDate, formatDateTime } from '../utils/formatters';
import { contractDetailsToShipmentLines } from '../utils/shipment';

const card = 'rounded border border-background-border bg-background-panel p-3';
const cardTitle = 'mb-2 text-sm font-semibold';
const th = 'text-left py-1.5 px-2 font-medium text-text-secondary whitespace-nowrap';
const td = 'py-1.5 px-2';
const actionButton = 'btn-secondary py-1.5 px-3 text-sm inline-flex items-center gap-1.5 disabled:opacity-60';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-text-secondary">{label}</dt>
      <dd className="text-sm break-words whitespace-pre-wrap">{children || '—'}</dd>
    </div>
  );
}

/** Sevkiyat fişi detay sayfası: fiş bilgileri, kalemler, teslim durumu ve belgeler. */
export default function ShipmentDetailPage() {
  const shipmentId = Number(useParams().id);
  const validId = Number.isInteger(shipmentId) && shipmentId > 0;
  const navigate = useNavigate();
  const tab = useTab();
  const requestClose = useTabStore((state) => state.requestClose);
  const permissions = useAuthStore((state) => state.user)?.permissions ?? [];
  const canConfirmDelivery = permissions.includes('shipments_confirm_delivery');
  const canCancel = permissions.includes('shipments_cancel');
  const canUpdate = permissions.includes('shipments_update');

  const [shipment, setShipment] = useState<Shipment | null>(null);
  const [loading, setLoading] = useState(validId);
  const [loadError, setLoadError] = useState<string | null>(validId ? null : 'Sevkiyat fişi bulunamadı.');
  const [showDelivery, setShowDelivery] = useState(false);
  const [showUndo, setShowUndo] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [showCancel, setShowCancel] = useState(false);
  const [preparingEdit, setPreparingEdit] = useState(false);
  const [editTarget, setEditTarget] = useState<{
    contract: Contract;
    lines: InventoryContractLineItem[];
    shipment: Shipment;
  } | null>(null);
  /** Teslim penceresinde yüklenen ekler sayfadaki listeye yansısın diye belge bölümünü yeniden kurar */
  const [attachmentsKey, setAttachmentsKey] = useState(0);
  const { openPreview, loadingId: pdfLoadingId, element: pdfPreviewElement } = useShipmentPdfPreview();

  useTabTitle(shipment?.ShipmentNo);

  const load = useCallback(async () => {
    if (!validId) return;
    try {
      setLoading(true);
      setShipment(await shipmentService.getByIdAsync(shipmentId));
      setLoadError(null);
    } catch (err) {
      setLoadError(getApiErrorMessage(err) || 'Sevkiyat fişi yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }, [shipmentId, validId]);

  useEffect(() => {
    void load();
  }, [load]);

  useTabReturn(() => void load());

  const syncAttachments = useCallback((items: Attachment[]) => {
    setShipment(
      (prev) =>
        prev && {
          ...prev,
          AttachmentCount: items.length,
          HasSignedWaybill: items.some((a) => a.Category === 'SIGNED_WAYBILL'),
        }
    );
  }, []);

  /** Düzenleme penceresi güncel sözleşme satırlarını ve fişin son halini ister */
  const openEdit = async () => {
    if (!shipment || preparingEdit) return;
    try {
      setPreparingEdit(true);
      const [contract, fresh] = await Promise.all([
        contractService.getByIdAsync(shipment.ContractId),
        shipmentService.getByIdAsync(shipmentId),
      ]);
      setShipment(fresh);
      if (fresh.Status === 'CANCELLED') {
        toast.warning('Fiş iptal edilmiş; düzenlenemez.');
        return;
      }
      setEditTarget({ contract, lines: contractDetailsToShipmentLines(contract), shipment: fresh });
    } catch (err) {
      toast.error(getApiErrorMessage(err) || 'Fiş yüklenemedi.');
    } finally {
      setPreparingEdit(false);
    }
  };

  const undoDelivery = async () => {
    try {
      setUndoing(true);
      await shipmentService.undoDeliveryAsync(shipmentId);
      toast.success(`${shipment?.ShipmentNo ?? 'Fiş'} teslim onayı geri alındı.`);
      setShowUndo(false);
      void load();
    } catch (err) {
      toast.error(getApiErrorMessage(err) || 'Teslim onayı geri alınamadı.');
    } finally {
      setUndoing(false);
    }
  };

  const closeDelivery = () => {
    setShowDelivery(false);
    setAttachmentsKey((key) => key + 1);
    void load();
  };

  const afterStockChange = () => {
    invalidateData('contracts');
    void load();
  };

  if (!shipment) {
    if (loading) return <PageLoader />;
    return (
      <div className="flex h-full items-center justify-center gap-3 text-sm text-text-secondary">
        <span>{loadError}</span>
        {validId && (
          <button type="button" className="btn-secondary" onClick={() => void load()}>
            Yeniden dene
          </button>
        )}
        <button type="button" className="btn-secondary" onClick={() => requestClose(tab.tabId)}>
          Sekmeyi kapat
        </button>
      </div>
    );
  }

  const s = shipment;
  const cancelled = s.Status === 'CANCELLED';
  const items = s.items ?? [];
  const totalQuantity = items.reduce((sum, it) => sum + (Number(it.Quantity) || 0), 0);
  const contractLabel = s.ContractCode || `#${s.ContractId}`;

  return (
    <div className="space-y-2">
      <div className={`${card} flex flex-wrap items-center gap-x-3 gap-y-2`}>
        <TruckIcon size={22} className="text-accent" />
        <h1 className={`text-lg font-semibold ${cancelled ? 'line-through' : ''}`}>{s.ShipmentNo}</h1>
        <span className="text-sm">
          <DeliveryStatusBadge shipment={s} />
        </span>
        <PageActions>
          <button type="button" className={actionButton} onClick={() => void load()} disabled={loading}>
            Yenile
          </button>
          <button
            type="button"
            className={actionButton}
            onClick={() => void openPreview(s)}
            disabled={pdfLoadingId != null}
          >
            <FilePdfIcon size={16} /> Sevk fişi PDF
          </button>
          {!cancelled && canUpdate && (
            <button type="button" className={actionButton} onClick={() => void openEdit()} disabled={preparingEdit}>
              <PencilSimpleIcon size={16} /> {preparingEdit ? 'Hazırlanıyor…' : 'Fişi düzenle'}
            </button>
          )}
          {!cancelled && canCancel && (
            <button
              type="button"
              className={`${actionButton} text-red-400`}
              onClick={() => setShowCancel(true)}
              title="Malzeme depoya geri alınır"
            >
              <XCircleIcon size={16} /> Fişi iptal et
            </button>
          )}
        </PageActions>
      </div>

      {loadError && (
        <div className="rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400" role="alert">
          Fiş yenilenemedi, son yüklenen bilgiler gösteriliyor: {loadError}
        </div>
      )}

      <div className="grid gap-2 xl:grid-cols-[3fr_2fr] items-start">
        <div className="space-y-2 min-w-0">
          <section className={card}>
            <h2 className={cardTitle}>Fiş bilgileri</h2>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 md:grid-cols-3">
              <Field label="Sözleşme">
                {permissions.includes('contracts_view') ? (
                  <button
                    type="button"
                    className="text-primary hover:underline"
                    onClick={() =>
                      navigate(contractPath(s.ContractId), {
                        state: { initialTab: 'shipments' } satisfies ContractTabState,
                      })
                    }
                  >
                    {contractLabel}
                  </button>
                ) : (
                  contractLabel
                )}
              </Field>
              <Field label="Müşteri">
                {s.CustomerId && permissions.includes('customers_view') ? (
                  <button
                    type="button"
                    className="text-left text-primary hover:underline"
                    onClick={() => navigate(customerPath(s.CustomerId!))}
                  >
                    {s.CustomerName || `#${s.CustomerId}`}
                  </button>
                ) : (
                  s.CustomerName
                )}
              </Field>
              <Field label="Şantiye">{s.SiteName}</Field>
              <Field label="Sevk tarihi">{formatDate(s.ShipmentDate)}</Field>
              <Field label="Çıkış deposu">{s.WarehouseName}</Field>
              <Field label="İrsaliye no">{s.ExternalWaybillNo}</Field>
              <Field label="Araç plakası">{s.VehiclePlate}</Field>
              <Field label="Şoför">{s.DriverName}</Field>
              <Field label="Teslim alacak">{s.ReceiverName}</Field>
              <div className="col-span-full">
                <Field label="Teslim adresi">{s.DeliveryAddress || s.SiteAddress}</Field>
              </div>
              {s.Notes && (
                <div className="col-span-full">
                  <Field label="Not">{s.Notes}</Field>
                </div>
              )}
            </dl>
            <p className="mt-3 border-t border-background-border pt-2 text-[11px] text-text-secondary">
              {[
                s.CreatedAt && `Düzenleyen: ${s.CreatedByName || '—'} · ${formatDateTime(s.CreatedAt)}`,
                s.UpdatedAt && `Son düzenleme: ${s.UpdatedByName || '—'} · ${formatDateTime(s.UpdatedAt)}`,
              ]
                .filter(Boolean)
                .join('  |  ')}
            </p>
          </section>

          <section className={card}>
            <div className="flex items-baseline justify-between gap-3">
              <h2 className={cardTitle}>Sevk edilen kalemler</h2>
              <span className="text-xs text-text-secondary">
                {items.length} kalem · toplam {totalQuantity}
              </span>
            </div>
            {items.length === 0 ? (
              <p className="text-xs text-text-secondary">Kalem yok.</p>
            ) : (
              <div className="overflow-x-auto">
                <DataTable tableId="ShipmentDetailPage.1" className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-background-border">
                      <th className={th}>Kod</th>
                      <th className={th}>Malzeme</th>
                      <th className={`${th} text-right`}>Bu fişte</th>
                      <th className={th}>Birim</th>
                      <th className={`${th} text-right`}>Sözleşme miktarı</th>
                      <th className={`${th} text-right`} title="Sözleşme satırının tüm geçerli fişlerdeki güncel toplamı">
                        Toplam sevk
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((it) => (
                      <tr key={it.ShipmentItemId} className="border-b border-background-border/50 last:border-b-0">
                        <td className={`${td} text-text-secondary`}>{it.ItemCode || '—'}</td>
                        <td className={td}>{it.ItemName || '—'}</td>
                        <td className={`${td} text-right font-semibold`}>{it.Quantity}</td>
                        <td className={td}>{it.UnitName || '—'}</td>
                        <td className={`${td} text-right`}>{it.ContractQuantity ?? '—'}</td>
                        <td className={`${td} text-right`}>{it.CurrentShippedQuantity ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </DataTable>
              </div>
            )}
          </section>
        </div>

        <section className={`${card} min-w-0`}>
          <h2 className={cardTitle}>Teslim ve belgeler</h2>
          <ShipmentDeliverySection
            key={attachmentsKey}
            shipment={s}
            canConfirmDelivery={canConfirmDelivery}
            onConfirmDelivery={() => setShowDelivery(true)}
            onUndoDelivery={() => setShowUndo(true)}
            onAttachmentsChange={syncAttachments}
          />
        </section>
      </div>

      {pdfPreviewElement}
      {showDelivery && <ConfirmDeliveryModal shipment={s} onClose={closeDelivery} onConfirmed={closeDelivery} />}
      <ConfirmModal
        open={showUndo}
        title="Teslim onayı geri alınsın mı?"
        message={`${s.ShipmentNo} yeniden "Teslim bekliyor" durumuna döner. Eklenen dosyalar silinmez.`}
        confirmLabel="Geri al"
        cancelLabel="Vazgeç"
        variant="danger"
        loading={undoing}
        onConfirm={() => void undoDelivery()}
        onCancel={() => setShowUndo(false)}
      />
      {showCancel && (
        <CancelShipmentModal
          shipment={s}
          onClose={() => setShowCancel(false)}
          onEditInstead={
            canUpdate
              ? () => {
                  setShowCancel(false);
                  void openEdit();
                }
              : undefined
          }
          onCancelled={() => {
            setShowCancel(false);
            afterStockChange();
          }}
        />
      )}
      {editTarget && (
        <CreateShipmentModal
          contract={editTarget.contract}
          lines={editTarget.lines}
          shipment={editTarget.shipment}
          headerOnly={!isContractActive(editTarget.contract)}
          onClose={() => setEditTarget(null)}
          onSaved={() => {
            setEditTarget(null);
            afterStockChange();
          }}
        />
      )}
    </div>
  );
}
