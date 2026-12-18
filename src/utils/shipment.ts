import type {
  Contract,
  ContractDetail,
  DeliveryMode,
  InventoryContractLineItem,
  Shipment,
  ShipmentItem,
  WarehouseStock,
} from '../models';

/**
 * Sevkiyat (teslim) modu yardımcıları — backend src/utils/deliveryMode.js ile aynı kurallar.
 *
 * SHIPMENT modunda sözleşme malzemeyi yalnızca rezerve eder; kira ve depodan çıkış
 * sevkiyat fişiyle başlar. Parçalı sevkiyatta her parti kendi tarihinden en az 30 gün öder.
 */

export const DELIVERY_MODE_LABELS: Record<DeliveryMode, string> = {
  SHIPMENT: 'Sevkiyat ile',
  IMMEDIATE: 'Anında (sözleşmeyle)',
};

type ModeSource = Pick<Contract, 'Type' | 'DeliveryMode'> | null | undefined;

export function isShipmentContract(contract: ModeSource): boolean {
  if (!contract) return false;
  return contract.Type !== 'SALE' && contract.DeliveryMode === 'SHIPMENT';
}

export type ShipmentState = 'not_applicable' | 'awaiting' | 'partial' | 'shipped';

export const SHIPMENT_STATE_LABELS: Record<Exclude<ShipmentState, 'not_applicable'>, string> = {
  awaiting: 'Sevkiyat bekliyor',
  partial: 'Kısmi sevk',
  shipped: 'Sevk tamamlandı',
};

/**
 * Sözleşmenin sevkiyat durumu (liste/başlık rozeti için). IMMEDIATE ve satış: not_applicable.
 */
export function getShipmentState(
  contract: Pick<Contract, 'Type' | 'DeliveryMode' | 'PendingShipmentQuantity' | 'ShippedQuantityTotal' | 'FirstShipmentDate'>
): ShipmentState {
  if (!isShipmentContract(contract)) return 'not_applicable';
  const pending = Number(contract.PendingShipmentQuantity) || 0;
  const shipped = Number(contract.ShippedQuantityTotal) || 0;
  if (shipped <= 0 && !contract.FirstShipmentDate) return 'awaiting';
  return pending > 0 ? 'partial' : 'shipped';
}

/**
 * Kira başlangıcı (faturalama çapası): SHIPMENT modunda ilk aktif sevk tarihi; sevk yoksa
 * null (henüz kira yok). IMMEDIATE'te sözleşme StartDate'i.
 */
export function getRentalStartIso(
  contract: Pick<Contract, 'Type' | 'DeliveryMode' | 'StartDate' | 'FirstShipmentDate'>
): string | null {
  if (isShipmentContract(contract)) return contract.FirstShipmentDate ?? null;
  return contract.StartDate ?? null;
}

export interface LineShipmentProgress {
  contracted: number;
  shipped: number;
  returned: number;
  /** Sahada (müşteride) olan */
  onSite: number;
  /** Sevk bekleyen (rezerve) */
  pending: number;
}

/**
 * Satır bazlı ilerleme. IMMEDIATE'te sevk = sözleşme miktarı kabul edilir.
 */
export function getLineShipmentProgress(
  detail: Pick<ContractDetail, 'RentedQuantity' | 'ReturnedQuantity' | 'ShippedQuantity'>,
  contract: ModeSource
): LineShipmentProgress {
  const contracted = Number(detail.RentedQuantity) || 0;
  const returned = Number(detail.ReturnedQuantity) || 0;
  const shipped = isShipmentContract(contract) ? Number(detail.ShippedQuantity) || 0 : contracted;
  return {
    contracted,
    shipped,
    returned,
    onSite: Math.max(shipped - returned, 0),
    pending: Math.max(contracted - shipped, 0),
  };
}

/**
 * Sevk tarihi (YYYY-MM-DD) → ISO. Bugün seçildiyse şu anki saat (fiş gerçek çıkış anını
 * taşır); geçmiş bir gün seçildiyse o günün yerel öğlesi (takvim günü sınırına takılmaz).
 */
export function shipmentDateInputToIso(dateInput: string, now: Date = new Date()): string {
  const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  if (!dateInput || dateInput === todayKey) return now.toISOString();
  const [y, m, d] = dateInput.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0).toISOString();
}

// ─── Teslim onayı ─────────────────────────────────────────────────────────

/** Türetilmiş fiş durumu (backend Status yalnızca ACTIVE/CANCELLED tutar). */
export type ShipmentDeliveryState = 'pending' | 'delivered' | 'cancelled';

export const SHIPMENT_DELIVERY_STATE_LABELS: Record<ShipmentDeliveryState, string> = {
  pending: 'Teslim bekliyor',
  delivered: 'Teslim edildi',
  cancelled: 'İptal',
};

/** Bu kadar günden uzun süredir teslim onayı bekleyen fiş uyarı rengiyle gösterilir. */
export const DELIVERY_OVERDUE_DAYS = 2;

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const BUSINESS_UTC_OFFSET_MS = 3 * 60 * 60 * 1000;

/** Takvim günü indeksi (Europe/Istanbul, sabit UTC+3) — backend businessDayIndex ile aynı. */
export function businessDayIndex(date: string | Date): number {
  return Math.floor((new Date(date).getTime() + BUSINESS_UTC_OFFSET_MS) / MS_PER_DAY);
}

export function getShipmentDeliveryState(shipment: Pick<Shipment, 'Status' | 'DeliveredAt'>): ShipmentDeliveryState {
  if (shipment.Status === 'CANCELLED') return 'cancelled';
  return shipment.DeliveredAt ? 'delivered' : 'pending';
}

/** Teslim bekleyen fişin sevkten bu yana geçen takvim günü; teslim bekliyor değilse null. */
export function getPendingDeliveryDays(
  shipment: Pick<Shipment, 'Status' | 'DeliveredAt' | 'ShipmentDate'>,
  now: Date = new Date()
): number | null {
  if (getShipmentDeliveryState(shipment) !== 'pending') return null;
  return Math.max(0, businessDayIndex(now) - businessDayIndex(shipment.ShipmentDate));
}

/** Date → `<input type="datetime-local">` değeri (yerel saat, dakika hassasiyeti). */
export function toDateTimeLocalValue(date: string | Date): string {
  const d = new Date(date);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** `<input type="datetime-local">` değeri → ISO; boş/geçersizse null. */
export function dateTimeLocalToIso(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export type DeliveryDraftValidation = { ok: true; deliveredAtIso: string } | { ok: false; message: string };

/** Backend confirmShipmentDelivery kurallarının istemci tarafı kopyası (erken ve anlaşılır hata için). */
export function validateDeliveryDraft(
  draft: { deliveredAt: string; receiverName: string },
  shipmentDate: string,
  now: Date = new Date()
): DeliveryDraftValidation {
  if (draft.receiverName.trim().length < 2) return { ok: false, message: 'Teslim alan kişinin adını girin.' };
  const iso = dateTimeLocalToIso(draft.deliveredAt);
  if (!iso) return { ok: false, message: 'Teslim tarihini girin.' };
  if (new Date(iso).getTime() > now.getTime() + 10 * 60 * 1000) {
    return { ok: false, message: 'Teslim tarihi ileri bir tarih olamaz.' };
  }
  if (businessDayIndex(iso) < businessDayIndex(shipmentDate)) {
    return { ok: false, message: 'Teslim tarihi sevk tarihinden önce olamaz.' };
  }
  return { ok: true, deliveredAtIso: iso };
}

export interface ShipmentDraftLine {
  DetailId: number;
  ItemName: string;
  /** Sevk edilebilecek kalan (sözleşme − sevk edilen) */
  remaining: number;
  /** Kullanıcının girdiği miktar (metin) */
  quantityInput: string;
}

export type ShipmentDraftValidation =
  | { ok: true; items: Array<{ DetailId: number; Quantity: number }> }
  | { ok: false; error: string };

/**
 * Sevkiyat taslağını doğrular ve API kalemlerine çevirir: 0 miktarlı satırlar atılır,
 * kalan miktarı aşan veya tam sayı olmayan girişler reddedilir.
 */
export function validateShipmentDraft(lines: ShipmentDraftLine[]): ShipmentDraftValidation {
  const items: Array<{ DetailId: number; Quantity: number }> = [];
  for (const line of lines) {
    const raw = line.quantityInput.trim();
    if (raw === '') continue;
    const qty = Number(raw);
    if (!Number.isInteger(qty) || qty < 0) {
      return { ok: false, error: `${line.ItemName}: miktar pozitif tam sayı olmalıdır.` };
    }
    if (qty > line.remaining) {
      return { ok: false, error: `${line.ItemName}: en fazla ${line.remaining} adet sevk edilebilir.` };
    }
    if (qty > 0) items.push({ DetailId: line.DetailId, Quantity: qty });
  }
  if (items.length === 0) return { ok: false, error: 'En az bir kalem için sevk miktarı girin.' };
  return { ok: true, items };
}

/** Fiş kalemlerinin DetailId → miktar haritası (aynı satır birden çok kez varsa toplanır). */
export function shipmentQtyByDetail(items: Array<Pick<ShipmentItem, 'DetailId' | 'Quantity'>> | undefined): Map<number, number> {
  const map = new Map<number, number>();
  for (const it of items ?? []) {
    map.set(it.DetailId, (map.get(it.DetailId) ?? 0) + (Number(it.Quantity) || 0));
  }
  return map;
}

export interface ShipmentLineAllowance {
  contracted: number;
  /** Diğer aktif fişlerle sevk edilen (düzenlenen fiş hariç) */
  otherShipped: number;
  /** Düzenlenen fişteki mevcut miktar (yeni fişte 0) */
  inThisShipment: number;
  /** Bu fişe yazılabilecek en fazla miktar */
  max: number;
}

/**
 * Fiş penceresinde bir satırın sınırları. Düzenlemede fişin kendi miktarı serbest kalır:
 * en fazla = sözleşme − diğer fişlerle sevk edilen.
 */
export function getShipmentLineAllowance(
  detail: Pick<ContractDetail, 'RentedQuantity' | 'ReturnedQuantity' | 'ShippedQuantity'>,
  contract: ModeSource,
  inThisShipment = 0
): ShipmentLineAllowance {
  const progress = getLineShipmentProgress(detail, contract);
  const otherShipped = Math.max(progress.shipped - inThisShipment, 0);
  return {
    contracted: progress.contracted,
    otherShipped,
    inThisShipment,
    max: Math.max(progress.contracted - otherShipped, 0),
  };
}

/**
 * Depo stoklarını bu sözleşmenin fişi açısından düzeltir (sunucudaki sevk kontrolüyle aynı kural):
 * sözleşmenin kendi sevk bekleyen rezervi kullanılabilir sayılır; düzenlenen fişin mevcut miktarı
 * kaydederken önce kendi deposuna geri döner.
 */
export function adjustStocksForShipment(
  itemId: number,
  stocks: WarehouseStock[],
  lines: Array<Pick<InventoryContractLineItem, 'ItemId' | 'WarehouseId' | 'RentedQuantity' | 'ShippedQuantity'>>,
  shipment?: Pick<Shipment, 'WarehouseId' | 'items'> | null
): WarehouseStock[] {
  return stocks.map((row) => {
    const ownReserved = lines
      .filter((l) => l.ItemId === itemId && l.WarehouseId === row.WarehouseId)
      .reduce((sum, l) => sum + Math.max((Number(l.RentedQuantity) || 0) - (Number(l.ShippedQuantity) || 0), 0), 0);
    const returning =
      shipment?.WarehouseId === row.WarehouseId
        ? (shipment.items ?? [])
            .filter((it) => it.ItemId === itemId)
            .reduce((sum, it) => sum + (Number(it.Quantity) || 0), 0)
        : 0;
    return {
      ...row,
      Quantity: (Number(row.Quantity) || 0) + returning,
      Reserved: Math.max((Number(row.Reserved) || 0) - ownReserved, 0),
    };
  });
}

/** İade/kapama formunda girilebilecek azami miktar (sahadaki). */
export function getMaxReturnableQuantity(
  detail: Pick<ContractDetail, 'RentedQuantity' | 'ReturnedQuantity' | 'ShippedQuantity'>,
  contract: ModeSource
): number {
  return getLineShipmentProgress(detail, contract).onSite;
}

/**
 * GET /contracts/:id yanıtındaki ham detayları sevkiyat fişi penceresinin beklediği
 * envanter satırlarına çevirir (manuel kalemler sevk edilmez, atlanır).
 */
export function contractDetailsToShipmentLines(contract: unknown): InventoryContractLineItem[] {
  const src = (contract ?? {}) as Record<string, unknown>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const raw = (src.details ?? src.ContractDetails ?? src.contractDetails ?? []) as Record<string, any>[];
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((d) => !(d.IsManual === true || d.is_manual === true || d.IsManual === 1 || d.is_manual === 1))
    .map((d): InventoryContractLineItem => ({
      kind: 'inventory',
      DetailId: Number(d.DetailId ?? d.detailId),
      ItemId: Number(d.ItemId ?? d.itemId),
      WarehouseId: Number(d.WarehouseId ?? d.warehouseId ?? 0) || 0,
      WarehouseName: d.WarehouseName ?? d.warehouseName ?? '',
      RentedQuantity: Number(d.RentedQuantity ?? d.rentedQuantity ?? 0) || 0,
      ReturnedQuantity: Number(d.ReturnedQuantity ?? d.returnedQuantity ?? 0) || 0,
      ShippedQuantity: Number(d.ShippedQuantity ?? d.shippedQuantity ?? 0) || 0,
      UnitPriceSnapshot: Number(d.UnitPriceSnapshot ?? d.unitPriceSnapshot ?? 0) || 0,
      PriceUnit: d.PriceUnit ?? d.priceUnit ?? 'DAY',
      PriceSource: d.PriceSource ?? d.priceSource ?? 'INVENTORY',
      ItemName: d.ItemName ?? d.itemName ?? '',
      ItemNameEn: d.ItemNameEn ?? d.itemNameEn ?? undefined,
      ItemCode: d.ItemCode ?? d.itemCode ?? undefined,
    }))
    .filter((l) => Number.isFinite(l.DetailId) && l.DetailId > 0);
}
