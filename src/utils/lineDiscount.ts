/**
 * Satır bazlı iskonto ↔ net tutar dönüşümleri.
 * Sektör standardı: brüt sabit kalır; iskonto % veya net tutar birbirinden türetilir.
 *
 * Net (yeşil toplam) yazıldığında yüzde, hedef kuruşu birebir üretecek kadar
 * incelikte saklanır. 2 hane yetiyorsa (ör. %10) 2 hanede kalır.
 * Backend Quotes/QuoteDetails/Contracts/ContractDetails.Iskonto = NUMERIC(14,10) → kayıtta en fazla 10 hane;
 * ekrandaki yüzde kayıttan sonra aynen geri gelir, toplam kaymaz.
 */

export const MONEY_DECIMALS = 2;
export const PERCENT_DECIMALS = 2;
/** Backend NUMERIC(14,10) ile hizalı kayıt hassasiyeti (= PERCENT_MAX_DECIMALS). */
export const PERSISTED_PERCENT_DECIMALS = 10;
/** Kuruşluk net farkını yüzdeye çevirmek için üst sınır (1 kuruş / ~10^8). */
export const PERCENT_MAX_DECIMALS = 10;

/** Half-up yuvarlama (para / yüzde için). */
export function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0;
  const f = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * f) / f;
}

/**
 * Para tutarını kuruşa yuvarlar; önce 6 haneye sabitleyerek kayan nokta gürültüsünü siler.
 * (fiyat/30)×adet×gün ile fiyat×adet×(gün/30) aynı tutardır ama float'ta yarım kuruş sınırında
 * farklı yöne düşebilir. Backend lineIskonto.moneyRound ile birebir aynı kural.
 */
export function roundMoney(value: number): number {
  return roundTo(roundTo(value, 6), MONEY_DECIMALS);
}

/**
 * Alt alta gösterilen tutarları kuruşa yuvarlar; yuvarlanmış satırların toplamı, toplamın
 * yuvarlanmışına eşit olur. Her satır birikmiş toplamın farkıdır: satır başına sapma 1 kuruşu aşmaz.
 * Backend lineIskonto.distributeCents ile birebir aynı kural.
 */
export function distributeCents<T extends number | null>(values: T[]): T[] {
  let running = 0;
  let shown = 0;
  return values.map((value) => {
    if (value == null || !Number.isFinite(value)) return value;
    running += value;
    const cents = roundMoney(roundMoney(running) - shown);
    shown = roundMoney(shown + cents);
    return cents as T;
  });
}

/** Kiralama aylık fiyat günü (1 ay = 30 gün). */
export const RENTAL_MONTH_DAYS = 30;

/**
 * Kayıtlı günlük fiyattan aylık fiyat. Sunucu günlük fiyatı 4 haneye kırpar: 100,00 / 30 = 3,3333 ve
 * ham × 30 = 99,999 (100 adette 10 kuruş eksik). Aylık liste fiyatları kuruş hassasiyetinde olduğu için
 * kuruşa yuvarlamak asıl aylık fiyatı birebir geri verir. Backend lineIskonto.rentalMonthlyFromDaily ile aynı.
 */
export function rentalMonthlyFromDaily(daily: number | null | undefined): number {
  const n = Number(daily);
  return Number.isFinite(n) ? roundMoney(n * RENTAL_MONTH_DAYS) : 0;
}

/** Kiralama satırının aylık birim fiyatı: elle girilen fiyat, yoksa kayıtlı override, yoksa günlük fiyattan. */
export function rentalMonthlyUnitPrice(line: {
  OverrideMonthlyPrice?: number | null;
  MonthlyPriceOverride?: number | null;
  UnitPriceSnapshot?: number | null;
}): number {
  return line.OverrideMonthlyPrice ?? line.MonthlyPriceOverride ?? rentalMonthlyFromDaily(line.UnitPriceSnapshot);
}

/** Günlük fiyat her zaman aylık fiyattan türetilir. */
export function rentalDailyUnitPrice(line: Parameters<typeof rentalMonthlyUnitPrice>[0]): number {
  return rentalMonthlyUnitPrice(line) / RENTAL_MONTH_DAYS;
}

/** 0–100 aralığı; ondalık hassasiyeti korunur. */
export function clampDiscountRange(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

/** Kullanıcının iskonto alanına yazdığı değer: 0–100, 2 hane. */
export function clampDiscountPercent(value: number): number {
  return roundTo(clampDiscountRange(value), PERCENT_DECIMALS);
}

/**
 * İskonto yüzdesini TR formatında gösterir.
 * Gereksiz sıfırları kaldırır, anlamlı ondalık basamakları korur.
 * Örnek: 48.534 → "48,534", 10.00 → "10", 12.50 → "12,5"
 */
export function formatDiscountPercent(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const clamped = clampDiscountRange(value);
  
  // Önce maksimum hassasiyetle string'e çevir
  let str = clamped.toFixed(PERCENT_MAX_DECIMALS);
  
  // Sondaki gereksiz sıfırları ve noktayı kaldır
  str = str.replace(/\.?0+$/, '');
  
  // Eğer hala ondalık kısım varsa, noktayı virgüle çevir
  return str.replace('.', ',');
}

/**
 * İskonto yazımı (TR virgül / EN nokta).
 * Boş veya yarım giriş ("" / "," / ".") → null; çağıran eski değeri korumalı.
 */
export function parseDiscountInput(raw: string): number | null {
  const s = String(raw ?? '')
    .trim()
    .replace(/\s+/g, '')
    .replace(',', '.');
  if (!s || s === '+' || s === '-' || s === '.') return null;
  const v = Number(s);
  if (!Number.isFinite(v)) return null;
  return clampDiscountRange(v);
}

/** Brüt satır tutarından iskonto sonrası net tutar. */
export function lineNetFromGross(gross: number, discountPercent: number): number {
  const g = Number.isFinite(gross) ? Math.max(0, gross) : 0;
  const pct = clampDiscountRange(discountPercent);
  return roundMoney(g * (1 - pct / 100));
}

export type NetToDiscountResult = {
  /** 0–100 arası iskonto yüzdesi (hedef neti üreten en kaba hassasiyet) */
  discountPercent: number;
  /** Yüzdeye göre normalize edilmiş net (gösterimle hizalı) */
  normalizedNet: number;
  /** Hedef net sınırlara çekildi mi */
  clamped: boolean;
  /** Neden clamp / özel durum */
  reason: 'ok' | 'gross_zero' | 'net_negative' | 'net_above_gross' | 'full_discount';
};

function percentYieldsNet(gross: number, percent: number, targetNet: number): boolean {
  return lineNetFromGross(gross, percent) === targetNet;
}

/**
 * Hedef neti (2 hane para) birebir üreten iskonto %.
 * Mümkün olan en az ondalık kullanılır; 2 hane yetmezse inceltilir.
 */
function percentThatYieldsNet(gross: number, targetNet: number): number {
  const rawPct = clampDiscountRange(((gross - targetNet) / gross) * 100);

  for (let decimals = PERCENT_DECIMALS; decimals <= PERCENT_MAX_DECIMALS; decimals++) {
    const candidate = clampDiscountRange(roundTo(rawPct, decimals));
    if (percentYieldsNet(gross, candidate, targetNet)) return candidate;
  }

  if (percentYieldsNet(gross, rawPct, targetNet)) {
    return roundTo(rawPct, PERCENT_MAX_DECIMALS);
  }

  let lo = 0;
  let hi = 100;
  let best = rawPct;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    const net = lineNetFromGross(gross, mid);
    if (net === targetNet) {
      best = mid;
      break;
    }
    if (net > targetNet) lo = mid;
    else hi = mid;
    best = mid;
  }

  for (let decimals = PERCENT_DECIMALS; decimals <= PERCENT_MAX_DECIMALS; decimals++) {
    const candidate = clampDiscountRange(roundTo(best, decimals));
    if (percentYieldsNet(gross, candidate, targetNet)) return candidate;
  }

  return roundTo(best, PERCENT_MAX_DECIMALS);
}

/**
 * Hedef net tutardan iskonto % hesaplar.
 * - net > brüt → %0 (net brüte çekilir)
 * - net < 0 → %100 (net 0)
 * - brüt ≤ 0 → %0, net 0
 */
export function discountPercentFromNet(gross: number, targetNet: number): NetToDiscountResult {
  const g = Number.isFinite(gross) ? Math.max(0, gross) : 0;

  if (g <= 0) {
    return {
      discountPercent: 0,
      normalizedNet: 0,
      clamped: true,
      reason: 'gross_zero',
    };
  }

  if (!Number.isFinite(targetNet) || targetNet < 0) {
    return {
      discountPercent: 100,
      normalizedNet: 0,
      clamped: true,
      reason: 'net_negative',
    };
  }

  const netRounded = roundTo(targetNet, MONEY_DECIMALS);
  const grossMoney = roundTo(g, MONEY_DECIMALS);

  if (netRounded <= 0) {
    return {
      discountPercent: 100,
      normalizedNet: 0,
      clamped: netRounded < 0,
      reason: 'full_discount',
    };
  }

  if (netRounded >= grossMoney) {
    const above = netRounded > grossMoney;
    return {
      discountPercent: 0,
      normalizedNet: grossMoney,
      clamped: above,
      reason: above ? 'net_above_gross' : 'ok',
    };
  }

  const discountPercent = percentThatYieldsNet(g, netRounded);
  const normalizedNet = lineNetFromGross(g, discountPercent);

  return {
    discountPercent,
    normalizedNet,
    clamped: false,
    reason: 'ok',
  };
}

/** İskonto tutarı (brüt − net) — özet kırılımı ile uyumlu. */
export function lineDiscountAmount(gross: number, discountPercent: number): number {
  const g = Number.isFinite(gross) ? Math.max(0, gross) : 0;
  return roundTo(g - lineNetFromGross(g, discountPercent), MONEY_DECIMALS);
}

/** API satırındaki Iskonto; yoksa başlık yüzdesine düşer. */
export function lineIskontoFromApi(detail: unknown, fallback: number): number {
  const fb = clampDiscountRange(fallback);
  if (!detail || typeof detail !== 'object') return fb;
  const rec = detail as Record<string, unknown>;
  const raw = rec.Iskonto ?? rec.iskonto;
  if (raw == null || raw === '') return fb;
  const n = Number(raw);
  return Number.isFinite(n) ? clampDiscountRange(n) : fb;
}

/**
 * TR (1.234,56) / EN (1234.56) para yazımı.
 * Boş veya geçersiz → null; çağıran eski değeri korumalı.
 */
export function parseMoneyInput(raw: string): number | null {
  const compact = String(raw ?? '')
    .trim()
    .replace(/\s+/g, '');
  if (!compact || compact === ',' || compact === '.' || compact === '+' || compact === '-') return null;
  let normalized = compact;
  if (compact.includes(',')) {
    normalized = compact.replace(/\./g, '').replace(',', '.');
  } else {
    const dotCount = (compact.match(/\./g) ?? []).length;
    if (dotCount > 1 || /^\d{1,3}(\.\d{3})+$/.test(compact)) {
      normalized = compact.replace(/\./g, '');
    }
  }
  const v = Number(normalized);
  if (!Number.isFinite(v) || v < 0) return null;
  return v;
}

export type LinePricingDraftState = {
  itemIskonto: Record<string, number>;
  iskontoInputs: Record<string, string>;
  lineNetInputs: Record<string, string>;
  globalIskontoInput: string | null;
  headerIskonto: number;
};

/** Üst iskonto alanı blur olmadan kaydedilirse taslağı başlığa yaz. */
export function resolveCommittedHeaderDiscount(
  headerIskonto: number,
  globalIskontoInput: string | null
): number {
  if (globalIskontoInput != null) {
    const parsed = parseDiscountInput(globalIskontoInput);
    if (parsed != null) return parsed;
  }
  return clampDiscountRange(Number(headerIskonto) || 0);
}

/**
 * Kaydetmeden önce satır iskontosunu, henüz blur olmamış taslaklardan üretir.
 * Öncelik: yeşil toplam taslağı → satır % taslağı → üst iskonto taslağı → kayıtlı satır % → başlık.
 * Yeşil toplam brütü aşarsa iskonto %0 olur; birim/aylık fiyat değişmez.
 */
export function resolveCommittedLineDiscount(params: {
  key: string;
  gross: number;
  drafts: LinePricingDraftState;
}): number {
  const { key, gross, drafts } = params;
  const header = resolveCommittedHeaderDiscount(drafts.headerIskonto, drafts.globalIskontoInput);

  if (Object.prototype.hasOwnProperty.call(drafts.lineNetInputs, key)) {
    const money = parseMoneyInput(drafts.lineNetInputs[key]);
    if (money != null) {
      return discountPercentFromNet(gross, money).discountPercent;
    }
  }

  if (Object.prototype.hasOwnProperty.call(drafts.iskontoInputs, key)) {
    const parsed = parseDiscountInput(drafts.iskontoInputs[key]);
    if (parsed != null) return parsed;
  }

  if (drafts.globalIskontoInput != null) {
    const parsed = parseDiscountInput(drafts.globalIskontoInput);
    if (parsed != null) return parsed;
  }

  return drafts.itemIskonto[key] ?? header;
}

/** Kaydet / taslak: tüm satırların kayıt iskontosu + başlık iskontosu. */
export function commitQuotePricingDrafts<T>(params: {
  items: T[];
  lineKey: (item: T) => string;
  getGross: (item: T) => number;
  drafts: LinePricingDraftState;
}): { headerIskonto: number; lineIskonto: Record<string, number> } {
  const headerIskonto = resolveCommittedHeaderDiscount(
    params.drafts.headerIskonto,
    params.drafts.globalIskontoInput
  );
  const lineIskonto: Record<string, number> = {};
  for (const item of params.items) {
    const key = params.lineKey(item);
    lineIskonto[key] = resolveCommittedLineDiscount({
      key,
      gross: params.getGross(item),
      drafts: params.drafts,
    });
  }
  return { headerIskonto, lineIskonto };
}

export type EncodedLinePricing = {
  discountPercent: number;
  price: number;
  priceChanged: boolean;
};

function persistedPercent(pct: number): number {
  return roundTo(clampDiscountRange(pct), PERSISTED_PERCENT_DECIMALS);
}

/**
 * Backend Iskonto NUMERIC(14,10); ekranda üretilen yüzde (en fazla 10 hane) aynen saklanır.
 * Sektör standardı: iskonto yüzdesi taşır, fiyat sabittir (snapshot integrity).
 */
export function encodeLinePricingForPersistence(params: {
  currentPrice: number;
  quantity: number;
  discountPercent: number;
}): EncodedLinePricing {
  const currentPrice = Number.isFinite(params.currentPrice) ? Math.max(0, params.currentPrice) : 0;
  return {
    discountPercent: persistedPercent(params.discountPercent),
    price: currentPrice,
    priceChanged: false,
  };
}
