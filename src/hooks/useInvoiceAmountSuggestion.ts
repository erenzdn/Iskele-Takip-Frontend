/**
 * Kiralama faturası tutarı otomatik hesaplama hook'u.
 * 
 * Dönem tarihleri girilince debounce ile iki billing-plan çeker:
 * 1. asOf = fatura bitiş gününün ertesi (bitiş günü dahil)
 * 2. asOf = fatura başlangıç günü
 * Tutar (KDV hariç) = iki birikmiş tahakkukun farkı (ilk 30 gün asgari, sonrası aylık / 30 günlük).
 * 
 * Önbellekleme ve stale yanıt koruması ile performans optimize edilir.
 */

import { useState, useEffect, useRef } from 'react';
import { useDebouncedValue } from './useDebouncedValue';
import { contractService } from '../services/contractService';
import type { BillingPeriod, InvoiceBreakdown } from '../models';
import {
  accrualBoundaryIso,
  applyLineBreakdown,
  computeInvoiceAmountFromAccrual,
  isoToLocalDateKey,
  sumPlanAccrual,
  toVatExcludedPlan,
  type InvoiceAmountCalculation,
} from '../utils/invoiceAmountCalc';
import { addCalendarDays, todayDateInput } from '../utils/dateInput';

interface UseInvoiceAmountSuggestionParams {
  contractId: number;
  /** Sözleşme başlangıcı (ISO); tahakkuk sınırları bu saate hizalanır */
  contractStartDate: string | null | undefined;
  /** Sözleşme KDV oranı (%); önerilen tutar KDV hariçtir */
  vatRate: number;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  enabled: boolean; // Kiralama sözleşmesi ve aynı para birimi
  /** Düzenlenen fatura: telafi hesabında kendisiyle karşılaştırılmaz */
  excludeInvoiceId?: number | null;
}

interface UseInvoiceAmountSuggestionResult {
  calculation: InvoiceAmountCalculation | null;
  loading: boolean;
  error: string | null;
  retry: () => void;
}

interface CacheEntry {
  asOf: string;
  plan: BillingPeriod[];
  timestamp: number;
}

// Önbellek: contractId + asOf -> plan
const planCache = new Map<string, CacheEntry>();
const CACHE_TTL = 60_000; // 1 dakika

function getCacheKey(contractId: number, asOf: string): string {
  return `${contractId}:${asOf}`;
}

function getCachedPlan(contractId: number, asOf: string): BillingPeriod[] | null {
  const key = getCacheKey(contractId, asOf);
  const entry = planCache.get(key);
  
  if (!entry) return null;
  
  const age = Date.now() - entry.timestamp;
  if (age > CACHE_TTL) {
    planCache.delete(key);
    return null;
  }
  
  return entry.plan;
}

// Ürün bazlı kırılım önbelleği: contractId + from + to -> kırılım
const breakdownCache = new Map<string, { value: InvoiceBreakdown; timestamp: number }>();

/** Sözleşmenin önbellekteki planlarını siler (zeyilname/iade/uzatma sonrası bayat tutar önerilmesin). */
export function clearInvoicePlanCache(contractId: number): void {
  const prefix = `${contractId}:`;
  for (const cache of [planCache, breakdownCache] as Map<string, unknown>[]) {
    for (const key of Array.from(cache.keys())) {
      if (key.startsWith(prefix)) cache.delete(key);
    }
  }
}

/** Ürün bazlı kırılımı getirir; hata tutar önerisini engellemesin diye null döner. */
async function loadBreakdown(
  contractId: number,
  from: string,
  to: string,
  excludeInvoiceId: number | null
): Promise<InvoiceBreakdown | null> {
  const key = `${contractId}:${from}:${to}:${excludeInvoiceId ?? ''}`;
  const cached = breakdownCache.get(key);
  if (cached && Date.now() - cached.timestamp <= CACHE_TTL) return cached.value;
  try {
    const value = await contractService.getInvoiceBreakdownAsync(contractId, from, to, excludeInvoiceId);
    breakdownCache.set(key, { value, timestamp: Date.now() });
    return value;
  } catch (err) {
    console.error('Invoice line breakdown error:', err);
    return null;
  }
}

function setCachedPlan(contractId: number, asOf: string, plan: BillingPeriod[]): void {
  const key = getCacheKey(contractId, asOf);
  planCache.set(key, {
    asOf,
    plan,
    timestamp: Date.now(),
  });
}

/**
 * Fatura tutarı otomatik hesaplama hook'u
 */
export function useInvoiceAmountSuggestion(
  params: UseInvoiceAmountSuggestionParams
): UseInvoiceAmountSuggestionResult {
  const { contractId, contractStartDate, vatRate, startDate, endDate, enabled } = params;
  const excludeInvoiceId = params.excludeInvoiceId ?? null;

  // 400ms debounce - kullanıcı tarih değiştirirken gereksiz istek atılmasın
  const debouncedStartDate = useDebouncedValue(startDate, 400);
  const debouncedEndDate = useDebouncedValue(endDate, 400);

  const [calculation, setCalculation] = useState<InvoiceAmountCalculation | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryTrigger, setRetryTrigger] = useState(0);

  // Stale yanıt koruması - sadece son isteğin yanıtını kullan
  const requestIdRef = useRef(0);

  const retry = () => {
    setRetryTrigger((prev) => prev + 1);
  };

  useEffect(() => {
    // Etkin değilse veya tarihler eksikse hesaplama
    if (!enabled || !contractStartDate || !debouncedStartDate || !debouncedEndDate) {
      setCalculation(null);
      setLoading(false);
      setError(null);
      return;
    }

    // Başlangıç > bitiş kontrolü
    if (debouncedStartDate > debouncedEndDate) {
      setCalculation(null);
      setLoading(false);
      setError('Başlangıç tarihi bitiş tarihinden sonra olamaz');
      return;
    }

    let cancelled = false;
    const currentRequestId = ++requestIdRef.current;

    const fetchAndCompute = async () => {
      try {
        setLoading(true);
        setError(null);

        const contractStartKey = isoToLocalDateKey(contractStartDate);
        const endBoundary = accrualBoundaryIso(contractStartDate, addCalendarDays(debouncedEndDate, 1));
        const startBoundary = accrualBoundaryIso(contractStartDate, debouncedStartDate);
        if (!contractStartKey || !endBoundary || !startBoundary) {
          throw new Error('Geçersiz tarih');
        }

        const loadPlan = async (asOf: string): Promise<BillingPeriod[]> => {
          const cached = getCachedPlan(contractId, asOf);
          if (cached) return toVatExcludedPlan(cached, vatRate);
          const fetched = await contractService.getBillingPlanAsync(contractId, asOf);
          setCachedPlan(contractId, asOf, fetched);
          return toVatExcludedPlan(fetched, vatRate);
        };

        // Başlangıç sözleşmeden önce/aynı gündeyse birikmiş tahakkuk 0'dır; istek gerekmez.
        const needsStartPlan = debouncedStartDate > contractStartKey;
        const [planAtEnd, planAtStart, lineBreakdown] = await Promise.all([
          loadPlan(endBoundary),
          needsStartPlan ? loadPlan(startBoundary) : Promise.resolve([] as BillingPeriod[]),
          loadBreakdown(contractId, startBoundary, endBoundary, excludeInvoiceId),
        ]);

        if (cancelled || currentRequestId !== requestIdRef.current) {
          return; // Stale yanıt, kullanma
        }

        const accrualResult = computeInvoiceAmountFromAccrual({
          planAtEnd,
          accruedAtStart: sumPlanAccrual(planAtStart),
          startKey: debouncedStartDate,
          endKey: debouncedEndDate,
          contractStartKey,
          todayKey: todayDateInput(),
        });
        // Telafi (fatura kesildikten sonra eklenen partinin ilk ayı) tutara eklenir.
        const result: InvoiceAmountCalculation = applyLineBreakdown({ ...accrualResult, planAtStart }, lineBreakdown);

        if (!cancelled && currentRequestId === requestIdRef.current) {
          setCalculation(result);
          setLoading(false);
        }
      } catch (err) {
        console.error('Invoice amount calculation error:', err);
        
        if (!cancelled && currentRequestId === requestIdRef.current) {
          setError(
            err instanceof Error 
              ? err.message 
              : 'Tutar hesaplanamadı. Lütfen tekrar deneyin.'
          );
          setCalculation(null);
          setLoading(false);
        }
      }
    };

    void fetchAndCompute();

    return () => {
      cancelled = true;
    };
  }, [contractId, contractStartDate, vatRate, debouncedStartDate, debouncedEndDate, enabled, excludeInvoiceId, retryTrigger]);

  return {
    calculation,
    loading,
    error,
    retry,
  };
}
