/**
 * Sözleşme satırı kimliği ve satır iskontosu kuralları.
 *
 * Zeyilname, sözleşmede zaten bulunan bir ürünü aynı depodan AYRI satır olarak ekleyebilir.
 * Bu yüzden satır durumu (iskonto, fiyat taslağı vb.) ürün+depo ile değil satır kimliğiyle
 * tutulur; aksi halde ana satır ile zeyilname satırı birbirinin iskontosunu ezer.
 */

import type { Addendum, ContractLineItem } from '../models';
import { clampDiscountRange, lineIskontoFromApi } from './lineDiscount';

/** Satırın ekrandaki kimliği: kayıtlı satırda DetailId, yeni satırda ürün+depo. */
export function contractLineKey(item: ContractLineItem): string {
  if (item.kind === 'manual') return `man-${item.ClientId}`;
  return Number(item.DetailId) > 0
    ? `d-${item.DetailId}`
    : `${item.ItemId}-${item.WarehouseId}`;
}

/** API satırlarından (items ile aynı sırada) satır iskontosu haritası. */
export function buildLineDiscountMap(
  items: ContractLineItem[],
  details: unknown[],
  headerDiscount: number
): Record<string, number> {
  const next: Record<string, number> = {};
  items.forEach((item, index) => {
    next[contractLineKey(item)] = lineIskontoFromApi(details[index], headerDiscount);
  });
  return next;
}

/** Zeyilname ADD kalemlerinin fiyat türü; anahtar sözleşme satırının DetailId'si. */
export type AddendumLinePricing = {
  /** İskontosu ayrı kayıtlı: satır fiyatı brüttür. */
  gross: ReadonlySet<number>;
  /** İskontosu kayıtlı değil (eski kayıt): satır fiyatı zaten anlaşılan net fiyattır. */
  net: ReadonlySet<number>;
};

export function collectAddendumLinePricing(addenda: Addendum[]): AddendumLinePricing {
  const gross = new Set<number>();
  const net = new Set<number>();
  for (const addendum of addenda) {
    if (addendum.Status !== 'approved') continue;
    for (const detail of addendum.details ?? addendum.Details ?? []) {
      if (detail.ChangeType !== 'ADD') continue;
      const detailId = Number(detail.ContractDetailId);
      if (!(detailId > 0)) continue;
      (detail.Iskonto != null ? gross : net).add(detailId);
    }
  }
  return { gross, net };
}

/**
 * Toplu iskonto (genel iskonto / hedef toplam) bu satıra uygulanmamalı mı?
 * Net fiyatlı zeyilname satırına uygulanırsa iskonto ikinci kez düşülür. Zeyilname bilgisi
 * yüklenemediyse zeyilname satırı güvenli tarafta kalıp korunur. Satırın kendi iskonto
 * alanı her durumda elle değiştirilebilir.
 */
export function isBulkDiscountLocked(item: ContractLineItem, pricing: AddendumLinePricing): boolean {
  const detailId = Number(item.DetailId);
  if (!(detailId > 0)) return false;
  if (pricing.gross.has(detailId)) return false;
  return pricing.net.has(detailId) || item.SourceAddendumId != null;
}

/** Toplu iskontoyu uygular; korunan satırların mevcut iskontosu aynen kalır. */
export function applyBulkDiscount(params: {
  items: ContractLineItem[];
  percent: number;
  /** Satıra özel yüzdeler (hedef toplamın kuruş kapatması); yoksa percent. */
  lineDiscounts?: ReadonlyMap<string, number>;
  isLocked: (item: ContractLineItem) => boolean;
  currentDiscount: (item: ContractLineItem) => number;
}): Record<string, number> {
  const next: Record<string, number> = {};
  for (const item of params.items) {
    const key = contractLineKey(item);
    next[key] = clampDiscountRange(
      params.isLocked(item)
        ? params.currentDiscount(item)
        : params.lineDiscounts?.get(key) ?? params.percent
    );
  }
  return next;
}
