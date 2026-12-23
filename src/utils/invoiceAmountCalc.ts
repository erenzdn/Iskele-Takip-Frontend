/**
 * Kiralama sözleşmelerinde fatura tutarı otomatik hesaplama.
 *
 * Kural: ilk 30 gün tek seferde ücretlenir; 30 günü aşan her gün aylık fiyat / 30.
 * Tutar backend tahakkuk motorunun birikmiş değerleri arasındaki farktır (bkz.
 * computeInvoiceAmountFromAccrual). Fatura dönem bitiş günü dahildir.
 */

import type { BillingPeriod, ContractInvoice, InvoiceBreakdown } from '../models';
import { addCalendarDays, calendarDaysBetween, formatDateInput, parseDateInput } from './dateInput';
import { distributeCents, roundMoney, roundTo } from './lineDiscount';

/**
 * Billing tarihini takvim günü anahtarına çevirir (YYYY-MM-DD).
 * Tarih alanları saat dilimine kaydırılmaz: `2026-01-31T23:59:59.999Z` 31 Ocak'tır.
 * Türkiye gece yarısının UTC karşılığı (`T21:00:00.000Z`) bir sonraki takvim günüdür.
 */
export function isoToLocalDateKey(iso: string): string {
  const trimmed = String(iso ?? '').trim();
  if (!trimmed) return '';

  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    return parseDateInput(trimmed) ? trimmed : '';
  }

  const match =
    /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(trimmed);
  if (!match) {
    const date = new Date(trimmed);
    if (isNaN(date.getTime())) return '';
    return formatDateInput(date);
  }

  const datePart = match[1];
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  const seconds = Number(match[4]);
  const zone = (match[5] ?? '').toUpperCase().replace(':', '');
  const isUtc = zone === 'Z' || zone === '+0000';

  // Yerel gece yarısı toISOString() ile önceki günün 21:00Z kaydı olarak gelir.
  if (isUtc && hours === 21 && minutes === 0 && seconds === 0) {
    return addCalendarDays(datePart, 1);
  }

  return parseDateInput(datePart) ? datePart : '';
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Tahakkuk motoruna verilecek `asOf` anı: sözleşme başlangıç anı + (gün farkı) × 24 saat.
 * Backend gün sayısını `ceil((asOf - başlangıç) / 1 gün)` ile bulduğu için sınırın başlangıçla
 * aynı saatte olması gerekir; aksi halde saat dilimi farkı fazladan bir gün yazdırır.
 *
 * `dateKey` bir SINIRDIR (o günün başı): `dateKey` günü hesaba dahil DEĞİLDİR.
 */
export function accrualBoundaryIso(contractStartIso: string, dateKey: string): string | null {
  const startMs = new Date(contractStartIso).getTime();
  const startDay = parseDateInput(isoToLocalDateKey(contractStartIso));
  const targetDay = parseDateInput(dateKey);
  if (!Number.isFinite(startMs) || !startDay || !targetDay) return null;
  const days = Math.round((targetDay.getTime() - startDay.getTime()) / MS_PER_DAY);
  return new Date(startMs + days * MS_PER_DAY).toISOString();
}

/**
 * KDV dahil tutarın KDV hariç karşılığı (kuruş). Sunucu genel toplamı İskontolu + yuvarlanmış KDV olarak
 * kurduğu için bölüp yuvarlamak İskontolu tutarı birebir geri verir.
 */
export function excludeVat(grossOfVat: number, vatRate: number): number {
  const vat = Number.isFinite(vatRate) && vatRate > 0 ? vatRate : 0;
  return roundMoney(grossOfVat / (1 + vat / 100));
}

/**
 * Sunucu planını KDV hariç plana çevirir: dönen dönemlerde `accrualNetTotal` KDV HARİÇTİR. Tutar sunucunun
 * `accrualDiscountedTotal` alanından gelir. Alanı göndermeyen eski sunucuda KDV birikmiş toplamdan
 * ayrılır (dönemler tek tek çevrilseydi kuruş artığı kalırdı). Sözleşme faturaları KDV hariç tutulur.
 */
export function toVatExcludedPlan(plan: BillingPeriod[], vatRate: number): BillingPeriod[] {
  const fromServer = plan.every((period) => period.accrualDiscountedTotal != null);
  let cumulative = 0;
  let legacyCumulative = 0;
  return plan.map((period) => {
    const before = excludeVat(cumulative, vatRate);
    cumulative += period.accrualNetTotal;
    const converted = {
      ...period,
      accrualNetTotal: fromServer
        ? period.accrualDiscountedTotal ?? 0
        : roundTo(excludeVat(cumulative, vatRate) - before, 2),
    };
    if (period.legacyAccrualNetTotal != null) {
      const legacyBefore = excludeVat(legacyCumulative, vatRate);
      legacyCumulative += period.legacyAccrualNetTotal;
      converted.legacyAccrualNetTotal = roundTo(excludeVat(legacyCumulative, vatRate) - legacyBefore, 2);
    }
    return converted;
  });
}

/**
 * Kırılım satırlarını kuruşa yuvarlar; toplamları gösterilen `total`e eşit olsun diye en çok birkaç
 * kuruşluk yuvarlama farkı son satıra yazılır. Daha büyük fark gizlenmez.
 */
export function distributeToTotal(values: number[], total: number): number[] {
  const cents = distributeCents(values);
  if (cents.length === 0) return cents;
  const diff = roundTo(total - cents.reduce((sum, v) => sum + v, 0), 2);
  if (diff !== 0 && Math.abs(diff) <= 0.02) {
    cents[cents.length - 1] = roundTo(cents[cents.length - 1] + diff, 2);
  }
  return cents;
}

/** Plan dönemlerinin toplamı = başlangıçtan planın `asOf` anına kadar birikmiş tahakkuk. */
export function sumPlanAccrual(plan: BillingPeriod[]): number {
  return (plan ?? []).reduce(
    (sum, p) => sum + (Number.isFinite(p.accrualNetTotal) ? p.accrualNetTotal : 0),
    0
  );
}

/** İki tarih arasındaki gün sayısı (iki uç dahil). */
export function inclusiveDayCount(startKey: string, endKey: string): number {
  const start = new Date(startKey + 'T00:00:00');
  const end = new Date(endKey + 'T00:00:00');
  if (isNaN(start.getTime()) || isNaN(end.getTime())) return 0;
  const diffMs = end.getTime() - start.getTime();
  const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));
  return Math.max(0, diffDays + 1);
}

/** Dönem kırılım satırı */
export interface PeriodBreakdownLine {
  /** Fatura aralığının bu dönemdeki ilk günü (YYYY-MM-DD) */
  periodStart: string;
  /** Fatura aralığının bu dönemdeki son günü (YYYY-MM-DD, dahil) */
  periodEnd: string;
  /** Dönemin (plan) tahakkuku */
  accrualNetTotal: number;
  /** Fatura aralığıyla çakışan gün sayısı */
  overlappingDays: number;
  /** Dönemin toplam gün sayısı */
  periodDays: number;
  /** Bu dönemden faturaya katkı */
  contribution: number;
  /** Dönem kapalı mı */
  isClosed: boolean;
  /** Dönem kısmi mi */
  isPartial: boolean;
}

/** Hesaplama sonucu */
export interface InvoiceAmountCalculation {
  /** Hesaplanan toplam tutar (KDV hariç) */
  amount: number;
  /** Kullanıcının istediği toplam gün sayısı */
  requestedDays: number;
  /** Sözleşme süresiyle kapsanan gün sayısı */
  coveredDays: number;
  /** Sözleşme dışında kalan gün sayısı (başlangıçtan önce / gerçek bitişten sonra) */
  uncoveredDays: number;
  /** 30 günlük asgari kira bedeli bu faturaya düştü mü */
  includesMinimumRental: boolean;
  /** Bugün ve sonrasındaki günler var mı (projeksiyon) */
  hasProjection: boolean;
  /** Dönem bazlı kırılım */
  breakdown: PeriodBreakdownLine[];
  /** Ürün bazlı kırılım (backend invoice-breakdown); alınamadıysa null/undefined */
  lineBreakdown?: InvoiceBreakdown | null;
  /**
   * Telafi tutarı (KDV hariç): önceki bir fatura kesildikten sonra eklenen partinin o faturaya
   * düşmesi gereken payı (ilk tam ay). `amount` buna dahildir.
   */
  catchUpAmount?: number;
  /** Fatura aralığının başındaki ve sonundaki birikmiş tahakkuk (KDV hariç) */
  accruedAtStart?: number;
  accruedAtEnd?: number;
  /** Fatura başlangıcına kadarki plan; önceki faturaların yuvarlama sapması bundan ölçülür */
  planAtStart?: BillingPeriod[];
  /** Önceki faturalardan devreden ve bu faturada kapatılan kuruş farkı (KDV hariç, ±). `amount` buna dahildir. */
  roundingCarry?: number;
}

/**
 * İki birikmiş tahakkuk arasındaki fatura tutarı. Fark değil, birikmiş tutarlar kuruşa
 * yuvarlanır: böylece ardışık faturaların toplamı sözleşme tutarına kuruşu kuruşuna eşit olur
 * (her farkı ayrı yuvarlamak 3 × 33,335 → 100,02 gibi kuruş artığı bırakırdı).
 */
function amountBetween(accruedAtStart: number, accruedAtEnd: number): number {
  return roundTo(Math.max(0, roundMoney(accruedAtEnd) - roundMoney(accruedAtStart)), 2);
}

/**
 * Tahakkuk farkı hesabına ürün kırılımını ekler. Kesilmiş faturadan sonra giren partilerin
 * kaçırılan payı (telafi, KDV hariç) tutara eklenir: zeyilname/sevk fatura kesildikten sonra
 * girildiyse ilk tam ay yeni faturaya yazılır, sonra parti normal döngüye girer.
 */
export function applyLineBreakdown(
  calc: InvoiceAmountCalculation,
  lineBreakdown: InvoiceBreakdown | null
): InvoiceAmountCalculation {
  const catchUpNet = lineBreakdown?.catchUpNet ?? 0;
  const catchUpAmount = roundTo(catchUpNet, 2);
  const { accruedAtStart, accruedAtEnd } = calc;
  return {
    ...calc,
    lineBreakdown,
    catchUpAmount,
    // Telafi, önceki faturaların kapsamadığı tahakkuktur: başlangıç birikiminden düşülür.
    amount:
      accruedAtStart != null && accruedAtEnd != null
        ? amountBetween(accruedAtStart - catchUpNet, accruedAtEnd)
        : roundTo(calc.amount + catchUpAmount, 2),
  };
}

export interface InvoiceAccrualInput {
  /** Fatura bitiş gününün ERTESİ sınırına kadar (asOf) alınmış, KDV hariç plan (bkz. toVatExcludedPlan) */
  planAtEnd: BillingPeriod[];
  /** Fatura başlangıç sınırına kadar birikmiş tahakkuk (başlangıç sözleşmeden önceyse 0) */
  accruedAtStart: number;
  /** Fatura başlangıç günü (YYYY-MM-DD, dahil) */
  startKey: string;
  /** Fatura bitiş günü (YYYY-MM-DD, dahil) */
  endKey: string;
  /** Sözleşme başlangıç günü (YYYY-MM-DD) */
  contractStartKey: string;
  /** Bugünün günü (YYYY-MM-DD); projeksiyon uyarısı için */
  todayKey: string;
}

/**
 * Kiralama kuralı (backend tahakkuk motoru ile aynı):
 * - İlk 30 gün tek seferde ücretlenir (müşteri 2 gün kullansa da 30 gün öder).
 * - 30 günü aşan her gün için aylık fiyat / 30 eklenir.
 *
 * Bu yüzden bir aralığın tutarı gün oranlamasıyla değil, birikmiş tahakkuk farkıyla bulunur:
 *   tutar = tahakkuk(bitiş gününün ertesi) − tahakkuk(başlangıç günü)
 * Böylece asgari 30 günlük bedel ilk faturaya düşer ve ardışık faturaların toplamı sözleşme
 * tutarına birebir eşit olur. Fatura bitiş günü dahildir (25 Ocak – 23 Şubat = 30 gün).
 */
export function computeInvoiceAmountFromAccrual(input: InvoiceAccrualInput): InvoiceAmountCalculation {
  const { planAtEnd, accruedAtStart, startKey, endKey, contractStartKey, todayKey } = input;
  const requestedDays = inclusiveDayCount(startKey, endKey);
  const empty: InvoiceAmountCalculation = {
    amount: 0,
    requestedDays,
    coveredDays: 0,
    uncoveredDays: requestedDays,
    includesMinimumRental: false,
    hasProjection: false,
    breakdown: [],
  };
  if (requestedDays <= 0 || !planAtEnd || planAtEnd.length === 0) return empty;

  // Fatura aralığı [rangeStart, rangeEndExclusive); sözleşme başlangıcından önceki günler kapsam dışı.
  const rangeStart = startKey > contractStartKey ? startKey : contractStartKey;
  const rangeEndExclusive = addCalendarDays(endKey, 1);

  const ordered = [...planAtEnd].sort((a, b) =>
    isoToLocalDateKey(a.periodStart).localeCompare(isoToLocalDateKey(b.periodStart))
  );

  const breakdown: PeriodBreakdownLine[] = [];
  let cumulative = 0;
  let coveredDays = 0;

  for (const period of ordered) {
    const before = cumulative;
    cumulative += period.accrualNetTotal;
    const pStart = isoToLocalDateKey(period.periodStart);
    const pEndExclusive = isoToLocalDateKey(period.periodEnd);
    if (!pStart || !pEndExclusive || pEndExclusive <= pStart) continue;
    if (pEndExclusive <= rangeStart || pStart >= rangeEndExclusive) continue;

    const overlapStart = pStart > rangeStart ? pStart : rangeStart;
    const overlapEndExclusive = pEndExclusive < rangeEndExclusive ? pEndExclusive : rangeEndExclusive;
    const overlappingDays = calendarDaysBetween(overlapStart, overlapEndExclusive);
    if (!(overlappingDays > 0)) continue;

    // Fatura başlangıcı bu dönemin içindeyse, dönem başından fatura başlangıcına kadarki kısım düşülür.
    const from = overlapStart > pStart ? Math.max(before, accruedAtStart) : before;
    coveredDays += overlappingDays;

    breakdown.push({
      periodStart: overlapStart,
      periodEnd: addCalendarDays(overlapEndExclusive, -1),
      accrualNetTotal: period.accrualNetTotal,
      overlappingDays,
      periodDays: calendarDaysBetween(pStart, pEndExclusive),
      contribution: roundTo(cumulative - from, 2),
      isClosed: period.isClosed,
      isPartial: period.isPartial,
    });
  }

  const startsAtContractStart = startKey <= contractStartKey;

  return {
    amount: amountBetween(accruedAtStart, cumulative),
    accruedAtStart,
    accruedAtEnd: cumulative,
    requestedDays,
    coveredDays,
    uncoveredDays: Math.max(0, requestedDays - coveredDays),
    // İlk fatura sözleşmenin 30. gününden önce bitiyorsa asgari 30 günlük bedel devrededir.
    includesMinimumRental:
      startsAtContractStart && coveredDays > 0 && calendarDaysBetween(contractStartKey, rangeEndExclusive) < 30,
    hasProjection: endKey >= todayKey,
    breakdown,
  };
}

/** Fatura Durumu kartının değerleri */
export interface InvoicingStatus {
  /** Sözleşme para birimindeki faturaların toplamı */
  totalInvoiced: number;
  /** Başka para biriminde kesildiği için toplama katılmayan fatura sayısı */
  otherCurrencyCount: number;
  /** Sözleşme tutarı − kesilen; negatifse fazla fatura kesilmiştir. Tutar bilinmiyorsa null */
  remaining: number | null;
  /** Tamamlanma yüzdesi (0–100). 100 yalnızca kalan tutar yoksa döner. */
  percent: number | null;
  /** Yuvarlama farkı sayıldığı için `remaining`e yazılmayan tutar (sözleşme − kesilen); yoksa 0 */
  roundingDifference: number;
}

/** Sözleşme tutarı ile faturalar arasında yalnızca yuvarlamadan doğabilecek en büyük farklar (ikisi de ≥ 0). */
export interface RoundingTolerance {
  /** Faturalar sözleşme tutarından en çok bu kadar eksik kalabilir */
  under: number;
  /** Faturalar sözleşme tutarını en çok bu kadar aşabilir */
  over: number;
}

const NO_ROUNDING_TOLERANCE: RoundingTolerance = { under: 0, over: 0 };

/**
 * Kesilmiş faturaların sözleşme tutarından yalnızca yuvarlama yüzünden sapabileceği aralık.
 * Eski faturalarda iki kaynak vardır:
 * - Her fatura kendi başına kuruşa yuvarlanıyordu: fatura başına en fazla 1 kuruş.
 * - Aylık fiyat, 4 haneye kırpılmış günlük fiyat × 30 ile bulunuyordu (100,00 → 99,999). Sunucu aynı planı
 *   eski kuralla da hesaplar; aradaki fark, yönüyle birlikte bu sapmanın kendisidir.
 * Fatura yoksa 0'dır: kesilmemiş tutar hiçbir zaman yuvarlama farkı sayılmaz.
 */
export function invoiceRoundingTolerance(
  invoiceCount: number,
  plan: Pick<BillingPeriod, 'accrualNetTotal' | 'legacyAccrualNetTotal'>[] = []
): RoundingTolerance {
  if (invoiceCount <= 0) return NO_ROUNDING_TOLERANCE;
  let under = invoiceCount * 0.01;
  let over = invoiceCount * 0.01;
  for (const period of plan) {
    const drift = period.accrualNetTotal - (period.legacyAccrualNetTotal ?? period.accrualNetTotal);
    if (drift > 0) under += drift;
    else over -= drift;
  }
  const ceilCents = (value: number) => Math.ceil(roundTo(value * 100, 4)) / 100;
  return { under: ceilCents(under), over: ceilCents(over) };
}

/** `difference` = olması gereken − kesilen */
function isRoundingDifference(difference: number, tolerance: RoundingTolerance): boolean {
  return difference !== 0 && difference <= tolerance.under && -difference <= tolerance.over;
}

/**
 * Önceki faturalarda kalan kuruş farkını yeni faturada kapatır; böylece son fatura kesildiğinde toplam
 * sözleşme tutarına birebir eşit olur. Fark yuvarlama sınırını aşıyorsa (atlanmış dönem, elle girilmiş
 * tutar), sonraki dönemlerde fatura varsa ya da farklı para birimi karıştıysa tutara dokunulmaz.
 */
export function applyRoundingCarry(
  calc: InvoiceAmountCalculation,
  invoices: Pick<ContractInvoice, 'invoiceRecordId' | 'periodEnd' | 'amount' | 'currency'>[],
  options: { startKey: string; contractCurrency: string; excludeInvoiceId?: number | null }
): InvoiceAmountCalculation {
  const { startKey, contractCurrency, excludeInvoiceId } = options;
  const others = invoices.filter((inv) => inv.invoiceRecordId !== excludeInvoiceId);
  if (others.length === 0 || calc.accruedAtStart == null || calc.amount <= 0) return calc;
  const allPrior = others.every(
    (inv) => isoToLocalDateKey(inv.periodEnd) < startKey && (inv.currency || contractCurrency) === contractCurrency
  );
  if (!allPrior) return calc;

  // Telafi önceki faturalara hiç yazılmamıştı; tutara zaten ayrıca eklendi.
  const expected = roundMoney(calc.accruedAtStart - (calc.lineBreakdown?.catchUpNet ?? 0));
  const roundingCarry = roundTo(expected - others.reduce((sum, inv) => sum + inv.amount, 0), 2);
  if (!isRoundingDifference(roundingCarry, invoiceRoundingTolerance(others.length, calc.planAtStart))) return calc;
  const amount = roundTo(calc.amount + roundingCarry, 2);
  return amount > 0 ? { ...calc, amount, roundingCarry } : calc;
}

/**
 * Kesilen faturaların sözleşme tutarına oranı. Farklı para birimindeki fatura toplanmaz (kur yok);
 * yüzde 100'ü aşmaz (fazlası `remaining` ile gösterilir) ve kalan varken 100'e yuvarlanmaz.
 * `roundingTolerance` (bkz. invoiceRoundingTolerance) içindeki fark kalan sayılmaz, ayrıca döner.
 */
export function computeInvoicingStatus(
  invoices: Pick<ContractInvoice, 'amount' | 'currency'>[],
  contractTotal: number | null,
  contractCurrency: string,
  roundingTolerance: RoundingTolerance = NO_ROUNDING_TOLERANCE
): InvoicingStatus {
  const sameCurrency = invoices.filter((inv) => (inv.currency || contractCurrency) === contractCurrency);
  const totalInvoiced = roundTo(sameCurrency.reduce((sum, inv) => sum + inv.amount, 0), 2);
  const difference = contractTotal != null ? roundTo(contractTotal - totalInvoiced, 2) : null;
  const isRounding =
    difference != null && totalInvoiced > 0 && isRoundingDifference(difference, roundingTolerance);
  const remaining = isRounding ? 0 : difference;
  let percent: number | null = null;
  if (contractTotal != null && contractTotal > 0 && remaining != null) {
    percent =
      remaining <= 0 ? 100 : Math.min(99.9, Math.floor(roundTo((totalInvoiced / contractTotal) * 1000, 6)) / 10);
  }
  return {
    totalInvoiced,
    otherCurrencyCount: invoices.length - sameCurrency.length,
    remaining,
    percent,
    roundingDifference: isRounding ? difference : 0,
  };
}

/**
 * Sözleşme tutarının hesaplanacağı sınır günü (hariç): planlanan bitiş; süresi geçmiş sözleşmede
 * bugünün ertesi. Malzeme bitişten sonra da sahadaysa kira işlemeye devam eder; tutar planlanan
 * bitişte kesilirse o günlerin faturası sözleşmeyi aşıyor görünürdü. Kapanmış sözleşmede backend
 * planı gerçek bitişte keser.
 */
export function contractTotalBoundaryKey(plannedEndKey: string, todayKey: string): string {
  return plannedEndKey > todayKey ? plannedEndKey : addCalendarDays(todayKey, 1);
}

/**
 * Fatura aralığıyla çakışan faturaları bulur.
 * @param invoices Sözleşmenin tüm faturaları
 * @param startKey Kontrol edilecek aralık başlangıcı (YYYY-MM-DD)
 * @param endKey Kontrol edilecek aralık bitişi (YYYY-MM-DD)
 * @param excludeId Hariç tutulacak fatura ID (düzenleme modunda)
 */
export function findOverlappingInvoices(
  invoices: ContractInvoice[],
  startKey: string,
  endKey: string,
  excludeId?: number
): ContractInvoice[] {
  if (!invoices || invoices.length === 0) return [];

  const overlapping: ContractInvoice[] = [];

  for (const invoice of invoices) {
    // Düzenlenen faturayı atla
    if (excludeId != null && invoice.invoiceRecordId === excludeId) continue;

    // Silinmiş faturaları atla (eğer böyle bir alan varsa)
    // Şu an için tüm faturaların geçerli olduğunu varsayıyoruz

    const invStartKey = isoToLocalDateKey(invoice.periodStart);
    const invEndKey = isoToLocalDateKey(invoice.periodEnd);

    // Dönem uçları dahildir: aynı günü paylaşan iki fatura o günü iki kez faturalar.
    const hasOverlap = !(endKey < invStartKey || startKey > invEndKey);

    if (hasOverlap) {
      overlapping.push(invoice);
    }
  }

  return overlapping;
}

// ============================================================================
// Durum Yönetimi (Auto/Manual Mode Reducer)
// ============================================================================

export type InvoiceAmountMode = 'auto' | 'manual';

export interface InvoiceAmountState {
  /** Mevcut mod */
  mode: InvoiceAmountMode;
  /** Tutar alanındaki değer (metin) */
  amountInput: string;
  /** Hesaplanan tutar (referans için) */
  calculatedAmount: number | null;
  /** Hesaplama sonucu (kırılım ve uyarılar için) */
  calculation: InvoiceAmountCalculation | null;
  /** Son hesaplama hatası */
  error: string | null;
  /** Hesaplama devam ediyor mu */
  loading: boolean;
}

export type InvoiceAmountAction =
  | { type: 'CALC_RESULT'; calculation: InvoiceAmountCalculation }
  | { type: 'CALC_ERROR'; error: string }
  | { type: 'CALC_LOADING' }
  | { type: 'CALC_CLEAR' }
  | { type: 'USER_INPUT'; value: string }
  | { type: 'RESET_TO_AUTO' }
  | { type: 'INIT_CREATE'; initialAmount?: number }
  | { type: 'INIT_EDIT'; amount: number; calculatedAmount: number | null };

/**
 * Tutar alanı için tr-TR formatında gösterim
 */
export function formatAmountInput(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  return new Intl.NumberFormat('tr-TR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(rounded);
}

/**
 * Tutar girişini parse eder (tr-TR virgül desteği)
 */
export function parseAmountInput(raw: string): number | null {
  const compact = String(raw ?? '')
    .trim()
    .replace(/\s+/g, '');
  
  if (!compact || compact === ',' || compact === '.' || compact === '+' || compact === '-') {
    return null;
  }

  let normalized = compact;
  
  if (compact.includes(',')) {
    // TR formatı: 1.234,56 -> 1234.56
    normalized = compact.replace(/\./g, '').replace(',', '.');
  } else {
    // EN formatı veya bin ayracı: 1,234.56 veya 1.234
    const dotCount = (compact.match(/\./g) ?? []).length;
    if (dotCount > 1 || /^\d{1,3}(\.\d{3})+$/.test(compact)) {
      normalized = compact.replace(/\./g, '');
    }
  }

  const v = Number(normalized);
  if (!Number.isFinite(v) || v < 0) return null;
  
  return v;
}

/**
 * Tutar durum yöneticisi
 */
export function invoiceAmountReducer(
  state: InvoiceAmountState,
  action: InvoiceAmountAction
): InvoiceAmountState {
  switch (action.type) {
    case 'CALC_LOADING':
      return {
        ...state,
        loading: true,
        error: null,
      };

    case 'CALC_RESULT':
      // Otomatik modda hesaplanan tutarı alana yaz
      if (state.mode === 'auto') {
        return {
          ...state,
          calculatedAmount: action.calculation.amount,
          calculation: action.calculation,
          amountInput: formatAmountInput(action.calculation.amount),
          loading: false,
          error: null,
        };
      }
      // Elle modda sadece referans olarak sakla
      return {
        ...state,
        calculatedAmount: action.calculation.amount,
        calculation: action.calculation,
        loading: false,
        error: null,
      };

    case 'CALC_ERROR':
      return {
        ...state,
        error: action.error,
        calculatedAmount: null,
        calculation: null,
        loading: false,
      };

    case 'CALC_CLEAR':
      // Tarihler silindi veya hesap devre dışı: tutar alanı korunur, eski hesap temizlenir
      return {
        ...state,
        calculatedAmount: null,
        calculation: null,
        error: null,
        loading: false,
      };

    case 'USER_INPUT':
      // Kullanıcı yazdığında elle moda geç
      return {
        ...state,
        mode: 'manual',
        amountInput: action.value,
      };

    case 'RESET_TO_AUTO':
      // "Hesaplanan tutarı kullan" butonu
      const newAmount = state.calculatedAmount ?? 0;
      return {
        ...state,
        mode: 'auto',
        amountInput: formatAmountInput(newAmount),
      };

    case 'INIT_CREATE':
      // Yeni fatura oluşturma - otomatik moddan başla
      const initialAmt = action.initialAmount ?? 0;
      return {
        mode: 'auto',
        amountInput: formatAmountInput(initialAmt),
        calculatedAmount: null,
        calculation: null,
        error: null,
        loading: false,
      };

    case 'INIT_EDIT':
      // Düzenleme - kayıtlı tutarla elle moddan başla
      return {
        mode: 'manual',
        amountInput: formatAmountInput(action.amount),
        calculatedAmount: action.calculatedAmount,
        calculation: null,
        error: null,
        loading: false,
      };

    default:
      return state;
  }
}

/**
 * İlk durum oluşturur
 */
export function createInitialInvoiceAmountState(): InvoiceAmountState {
  return {
    mode: 'auto',
    amountInput: formatAmountInput(0),
    calculatedAmount: null,
    calculation: null,
    error: null,
    loading: false,
  };
}
