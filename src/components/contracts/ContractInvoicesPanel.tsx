import { useState, useEffect, useMemo, useReducer, useRef } from 'react';
import { ReceiptIcon, TrashIcon, NotePencilIcon, ChartBarIcon, ArrowCounterClockwiseIcon } from '@phosphor-icons/react';
import { contractService } from '../../services/contractService';
import {
  BillingPeriod,
  ContractInvoice,
  ContractInvoicingSummary,
  ContractLineItem,
  CreateInvoiceRequest,
  UpdateInvoiceRequest,
} from '../../models';
import { presentInvoiceLine, resolveBillingLineLabel, sumMarkedPeriods, warningLooksPendingAddendum } from '../../utils/billingPlan';
import { toast } from '../../hooks/useToast';
import { getApiErrorMessage } from '../../utils/apiError';
import { formatMoney, formatShortDateTime } from '../../utils/formatters';
import { useAuthStore } from '../../store/authStore';
import { clearInvoicePlanCache, useInvoiceAmountSuggestion } from '../../hooks/useInvoiceAmountSuggestion';
import { addCalendarDays, calendarDaysBetween, todayDateInput } from '../../utils/dateInput';
import { roundMoney, roundTo } from '../../utils/lineDiscount';
import {
  invoiceAmountReducer,
  createInitialInvoiceAmountState,
  parseAmountInput,
  findOverlappingInvoices,
  isoToLocalDateKey,
  accrualBoundaryIso,
  sumPlanAccrual,
  toVatExcludedPlan,
  excludeVat,
  distributeToTotal,
  computeInvoicingStatus,
  invoiceRoundingTolerance,
  applyRoundingCarry,
  contractTotalBoundaryKey,
} from '../../utils/invoiceAmountCalc';
import { useTabReturn } from '../tabs/TabContext';
import ContractMonthlyAccrual from './ContractMonthlyAccrual';

interface ContractInvoicesPanelProps {
  contractId: number;
  contractCode?: string; // Şu an kullanılmıyor ama gelecekte başlıkta gösterilebilir
  contractCurrency?: 'TRY' | 'EUR' | 'USD';
  /** Backend NetTotal (iskontolu, KDV dahil). Satış sözleşmesinde KDV'si düşülüp sözleşme tutarı olarak kullanılır. */
  contractNetTotal?: number;
  /** Sözleşme KDV oranı (%); kayıtlı değilse sunucu gibi 0. Bu paneldeki tüm tutarlar KDV hariçtir. */
  contractVatRate?: number;
  /**
   * Kira başlangıcı. Sevkiyat modunda ilk sevk tarihidir (varsayılan dönem ve tahakkuk
   * sınırları buna göre hesaplanır); anında modda sözleşme başlangıcı.
   */
  contractStartDate?: string | null;
  contractPlannedEndDate?: string | null; // Sözleşme planlanan bitiş tarihi (uzatmalar dahil güncel)
  isRentalContract?: boolean; // Kiralama sözleşmesi mi?
  /** Sevkiyat modunda henüz sevk yoksa true: kira başlamadı, faturalanacak tahakkuk yok. */
  awaitingShipment?: boolean;
  /** İptal edilmiş sözleşmeye yeni fatura kesilemez; kayıtlı faturalar görüntülenir, düzeltilir, silinir. */
  isCancelled?: boolean;
  /** Ürün bazlı hesap kırılımında satır adları için */
  contractItems?: ContractLineItem[];
  /** Onay bekleyen zeyilname uyarısından zeyilnamelere geçiş */
  onOpenAddenda?: () => void;
}

export default function ContractInvoicesPanel({
  contractId,
  contractCode: _contractCode,
  contractCurrency = 'TRY',
  contractNetTotal,
  contractVatRate = 0,
  contractStartDate,
  contractPlannedEndDate,
  isRentalContract = false,
  awaitingShipment = false,
  isCancelled = false,
  contractItems = [],
  onOpenAddenda,
}: ContractInvoicesPanelProps) {
  const [loading, setLoading] = useState(true);
  const [invoices, setInvoices] = useState<ContractInvoice[]>([]);
  const [summary, setSummary] = useState<ContractInvoicingSummary | null>(null);
  const [showSummary, setShowSummary] = useState(false);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [editingInvoice, setEditingInvoice] = useState<ContractInvoice | null>(null);
  const [formData, setFormData] = useState<CreateInvoiceRequest>({
    invoiceNumber: '',
    invoiceDate: '',
    periodStart: '',
    periodEnd: '',
    amount: 0,
    currency: contractCurrency,
    notes: '',
  });
  /** KDV durumu bilinmeyen eski kayıt düzenlenirken: tutarın KDV hariç olduğu onaylandı */
  const [vatExcludedConfirmed, setVatExcludedConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const [showBreakdown, setShowBreakdown] = useState(false);
  /** Fatura dönemi gün sayısı (bitiş dahil). Girilince bitiş otomatik hesaplanır. */
  const [periodDaysInput, setPeriodDaysInput] = useState('');

  // Tutar yönetimi için reducer
  const [amountState, dispatchAmount] = useReducer(
    invoiceAmountReducer,
    undefined,
    createInitialInvoiceAmountState
  );

  const user = useAuthStore((state) => state.user);
  const canManageInvoices = Boolean(user?.permissions?.includes('contracts_invoice'));
  const canCreateInvoice = canManageInvoices && !isCancelled;

  // Otomatik hesaplama (sadece kiralama + aynı para birimi)
  const autoCalcEnabled = 
    isRentalContract && 
    formData.currency === contractCurrency &&
    formData.periodStart !== '' &&
    formData.periodEnd !== '';

  const suggestion = useInvoiceAmountSuggestion({
    contractId,
    contractStartDate,
    vatRate: contractVatRate,
    startDate: formData.periodStart,
    endDate: formData.periodEnd,
    enabled: autoCalcEnabled,
    excludeInvoiceId: editingInvoice?.invoiceRecordId ?? null,
  });

  const loadInvoices = async () => {
    try {
      setLoading(true);
      const data = await contractService.getInvoicesAsync(contractId, false);
      setInvoices(data);
    } catch (error) {
      console.error('Load invoices error:', error);
      toast.error(getApiErrorMessage(error) || 'Faturalar yüklenemedi.');
    } finally {
      setLoading(false);
    }
  };

  const loadSummary = async () => {
    try {
      const data = await contractService.getInvoicingSummaryAsync(contractId);
      setSummary(data);
    } catch (error) {
      console.error('Load summary error:', error);
      toast.error(getApiErrorMessage(error) || 'Özet yüklenemedi.');
    }
  };

  useEffect(() => {
    // Zeyilname/iade/uzatma sonrası eski planla tutar önerilmesin.
    clearInvoicePlanCache(contractId);
    void loadInvoices();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contractId]);

  // Başka sekmede yapılan işlemler (sevkiyat, iade, fatura…) sekmeye dönünce yansısın.
  useTabReturn(() => {
    clearInvoicePlanCache(contractId);
    void loadInvoices();
    if (summary) void loadSummary();
    setPlanReloadKey((key) => key + 1);
    suggestion.retry();
  });

  // Kiralamada sözleşme tutarı = başlangıçtan planlanan bitişe (süresi geçtiyse bugüne) kadar tahakkuk (iskontolu, KDV hariç;
  // ilk 30 gün asgari, sonrası aylık / 30). Fatura önerisi de aynı tahakkuktan geldiği için ardışık
  // faturaların toplamı bu tutara birebir eşit olur. Erken iade/kapanışta backend planı gerçek bitişte keser.
  // Sözleşmedeki InitialTotalPrice brüt (iskontosuz) olduğu ve uzatmada güncellenmediği için kullanılmaz.
  /** Sunucudan gelen (KDV dahil) plan; yüklenemediyse null */
  const [rentalPlanWithVat, setRentalPlanWithVat] = useState<BillingPeriod[] | null>(null);
  const rentalPlan = useMemo(
    () => toVatExcludedPlan(rentalPlanWithVat ?? [], contractVatRate),
    [rentalPlanWithVat, contractVatRate]
  );
  const rentalPlanTotal = rentalPlanWithVat ? roundMoney(sumPlanAccrual(rentalPlan)) : null;
  const [rentalPlanTotalLoading, setRentalPlanTotalLoading] = useState(false);
  /** Zeyilname/sevk/iade tutarı değiştirir ama planAsOf'u değiştirmez; yeniden çekmek için artırılır. */
  const [planReloadKey, setPlanReloadKey] = useState(0);
  const plannedEndKeyForTotal = contractPlannedEndDate ? isoToLocalDateKey(contractPlannedEndDate) : '';
  const totalBoundaryKey = plannedEndKeyForTotal
    ? contractTotalBoundaryKey(plannedEndKeyForTotal, todayDateInput())
    : '';
  const planAsOf =
    contractStartDate && totalBoundaryKey ? accrualBoundaryIso(contractStartDate, totalBoundaryKey) : null;

  useEffect(() => {
    if (!isRentalContract || !planAsOf) {
      setRentalPlanWithVat(null);
      setRentalPlanTotalLoading(false);
      return;
    }
    let cancelled = false;
    setRentalPlanTotalLoading(true);
    contractService
      .getBillingPlanAsync(contractId, planAsOf)
      .then((plan) => {
        if (!cancelled) setRentalPlanWithVat(plan);
      })
      .catch((error) => {
        console.error('Load contract planned total error:', error);
        if (!cancelled) setRentalPlanWithVat(null);
      })
      .finally(() => {
        if (!cancelled) setRentalPlanTotalLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [contractId, isRentalContract, planAsOf, planReloadKey]);

  // Bugün dahil işleyen kira: "bugün kesilmesi gereken" bundan kesilen faturalar düşülerek bulunur.
  const todayKey = todayDateInput();
  const todayAsOf =
    isRentalContract && contractStartDate
      ? accrualBoundaryIso(contractStartDate, addCalendarDays(todayKey, 1))
      : null;
  const [todayPlanWithVat, setTodayPlanWithVat] = useState<BillingPeriod[] | null>(null);
  const accruedToday = todayPlanWithVat
    ? roundMoney(sumPlanAccrual(toVatExcludedPlan(todayPlanWithVat, contractVatRate)))
    : null;

  useEffect(() => {
    if (!todayAsOf) {
      setTodayPlanWithVat(null);
      return;
    }
    let cancelled = false;
    contractService
      .getBillingPlanAsync(contractId, todayAsOf)
      .then((plan) => {
        if (!cancelled) setTodayPlanWithVat(plan);
      })
      .catch((error) => {
        console.error('Load accrued today error:', error);
        if (!cancelled) setTodayPlanWithVat(null);
      });
    return () => {
      cancelled = true;
    };
  }, [contractId, todayAsOf, planReloadKey]);

  // Onay bekleyen zeyilname, iptal/arşiv gibi tutarı etkileyen uyarılar.
  const [billingWarnings, setBillingWarnings] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    contractService
      .getBillingSummaryAsync(contractId)
      .then((data) => {
        if (!cancelled) setBillingWarnings(data.warnings);
      })
      .catch((error) => console.error('Load billing warnings error:', error));
    return () => {
      cancelled = true;
    };
  }, [contractId, planReloadKey]);

  const contractTotalAmount: number | null = isRentalContract
    ? rentalPlanTotal
    : contractNetTotal != null
      ? excludeVat(contractNetTotal, contractVatRate)
      : null;

  /** Bu tutara kadarki fark eksik/fazla fatura değil, eski faturaların kuruş yuvarlamasıdır. */
  const roundingTolerance = useMemo(
    () =>
      invoiceRoundingTolerance(
        invoices.filter((inv) => (inv.currency || contractCurrency) === contractCurrency).length,
        rentalPlan
      ),
    [invoices, rentalPlan, contractCurrency]
  );

  // Önceki faturalardan kalan kuruş farkı yeni faturada kapatılır.
  const editingInvoiceId = editingInvoice?.invoiceRecordId ?? null;
  const suggestedCalculation = useMemo(
    () =>
      suggestion.calculation &&
      applyRoundingCarry(suggestion.calculation, invoices, {
        startKey: formData.periodStart,
        contractCurrency,
        excludeInvoiceId: editingInvoiceId,
      }),
    [suggestion.calculation, invoices, formData.periodStart, contractCurrency, editingInvoiceId]
  );

  // Hesaplama sonuçlarını reducer'a gönder
  useEffect(() => {
    if (suggestion.loading) {
      dispatchAmount({ type: 'CALC_LOADING' });
    } else if (suggestion.error) {
      dispatchAmount({ type: 'CALC_ERROR', error: suggestion.error });
    } else if (suggestedCalculation) {
      dispatchAmount({ type: 'CALC_RESULT', calculation: suggestedCalculation });
    } else {
      dispatchAmount({ type: 'CALC_CLEAR' });
    }
  }, [suggestion.loading, suggestion.error, suggestedCalculation]);

  const resetForm = () => {
    setFormData({
      invoiceNumber: '',
      invoiceDate: '',
      periodStart: '',
      periodEnd: '',
      amount: 0,
      currency: contractCurrency,
      notes: '',
    });
    setEditingInvoice(null);
    setVatExcludedConfirmed(false);
    setShowBreakdown(false);
    setPeriodDaysInput('');
    dispatchAmount({ type: 'INIT_CREATE' });
  };

  /** Dönem bitişi dahil: N gün → bitiş = başlangıç + N - 1. */
  const endFromDays = (start: string, days: number) => addCalendarDays(start, days - 1);
  const daysFromRange = (start: string, end: string) => {
    const diff = calendarDaysBetween(start, end);
    return Number.isFinite(diff) && diff >= 0 ? diff + 1 : null;
  };

  /**
   * Yeni faturanın varsayılan dönemi: son faturanın ertesi gününden (yoksa sözleşme başlangıcından)
   * başlar; uzatmalar dahil güncel planlanan bitişe kadar en fazla 30 gün.
   */
  const getDefaultPeriod = (): { start: string; days: number | null } => {
    const lastEnd = invoices
      .map((inv) => isoToLocalDateKey(inv.periodEnd))
      .filter(Boolean)
      .sort()
      .pop();
    const contractStartKey = contractStartDate ? isoToLocalDateKey(contractStartDate) : '';
    const start = lastEnd ? addCalendarDays(lastEnd, 1) : contractStartKey;
    if (!start) return { start: '', days: null };
    const endKey = contractPlannedEndDate ? isoToLocalDateKey(contractPlannedEndDate) : '';
    // Planlanan bitiş günü faturaya dahil değildir (son fatura günü = bitiş - 1).
    const remaining = endKey ? calendarDaysBetween(start, endKey) : NaN;
    if (Number.isFinite(remaining) && remaining >= 1) {
      return { start, days: Math.min(30, remaining) };
    }
    return { start, days: endKey ? null : 30 };
  };

  const openCreateForm = () => {
    resetForm();
    if (isRentalContract) {
      const { start, days } = getDefaultPeriod();
      setFormData((prev) => ({
        ...prev,
        periodStart: start,
        periodEnd: start && days ? endFromDays(start, days) : '',
      }));
      setPeriodDaysInput(days ? String(days) : '');
    }
    setShowCreateForm(true);
    dispatchAmount({ type: 'INIT_CREATE' });
  };

  const handlePeriodStartChange = (nextStart: string) => {
    const days = Math.floor(Number(periodDaysInput));
    setFormData((prev) => ({
      ...prev,
      periodStart: nextStart,
      periodEnd: nextStart && days >= 1 ? endFromDays(nextStart, days) : prev.periodEnd,
    }));
  };

  const handlePeriodDaysChange = (raw: string) => {
    setPeriodDaysInput(raw);
    const days = Math.floor(Number(raw));
    if (!formData.periodStart || !Number.isFinite(days) || days < 1) return;
    setFormData((prev) => ({ ...prev, periodEnd: endFromDays(prev.periodStart, days) }));
  };

  const handlePeriodEndChange = (nextEnd: string) => {
    setFormData((prev) => ({ ...prev, periodEnd: nextEnd }));
    const days = formData.periodStart && nextEnd ? daysFromRange(formData.periodStart, nextEnd) : null;
    setPeriodDaysInput(days != null ? String(days) : '');
  };

  const openEditForm = (invoice: ContractInvoice) => {
    setFormData({
      invoiceNumber: invoice.invoiceNumber || '',
      invoiceDate: isoToLocalDateKey(invoice.invoiceDate),
      periodStart: isoToLocalDateKey(invoice.periodStart),
      periodEnd: isoToLocalDateKey(invoice.periodEnd),
      amount: invoice.amount,
      currency: invoice.currency,
      notes: invoice.notes || '',
    });
    setEditingInvoice(invoice);
    setVatExcludedConfirmed(false);
    setShowCreateForm(true);
    setShowBreakdown(false);
    const editStart = isoToLocalDateKey(invoice.periodStart);
    const editEnd = isoToLocalDateKey(invoice.periodEnd);
    const editDays = editStart && editEnd ? daysFromRange(editStart, editEnd) : null;
    setPeriodDaysInput(editDays != null ? String(editDays) : '');
    
    // Düzenleme modunda elle moddan başla, hesaplanan değeri referans olarak göster
    dispatchAmount({
      type: 'INIT_EDIT',
      amount: invoice.amount,
      calculatedAmount: null, // İlk açılışta hesaplanmış yoksa null
    });

    // Form listenin üstünde açılır; aşağıdaki bir faturada ekran dışında kalıp açılmamış gibi görünüyordu.
    requestAnimationFrame(() => {
      formRef.current?.scrollIntoView({ block: 'start' });
      formRef.current?.querySelector('input')?.focus({ preventScroll: true });
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!formData.invoiceDate || !formData.periodStart || !formData.periodEnd) {
      toast.error('Tarih alanları zorunludur.');
      return;
    }

    // Tutar alanından parse et
    const typedAmount = parseAmountInput(amountState.amountInput);
    const parsedAmount = typedAmount != null ? roundMoney(typedAmount) : null;
    if (parsedAmount == null || parsedAmount <= 0) {
      toast.error('Tutar 0\'dan büyük olmalıdır.');
      return;
    }

    try {
      setSubmitting(true);
      
      // Yeni ve tutarı değişen kayıt KDV hariçtir. Eski kaydın yalnızca notu/numarası düzeltiliyorsa
      // KDV bilgisi gönderilmez, durumu bilinmiyor olarak kalır.
      const isVatExcluded = !editingInvoice || vatExcludedConfirmed || parsedAmount !== editingInvoice.amount;
      const submitData = {
        ...formData,
        amount: parsedAmount,
        ...(isVatExcluded ? { isVatExcluded: true } : {}),
      };

      if (editingInvoice) {
        // Güncelleme
        await contractService.updateInvoiceAsync(
          contractId,
          editingInvoice.invoiceRecordId,
          submitData as UpdateInvoiceRequest
        );
        toast.success('Fatura güncellendi.');
      } else {
        // Yeni oluşturma
        await contractService.createInvoiceAsync(contractId, submitData);
        toast.success('Fatura kaydedildi.');
      }
      // Telafi önceki faturalara bağlı: kayıtlı kırılımlar bayatlar.
      clearInvoicePlanCache(contractId);
      setShowCreateForm(false);
      resetForm();
      await loadInvoices();
      if (summary) void loadSummary();
    } catch (error) {
      console.error('Save invoice error:', error);
      toast.error(getApiErrorMessage(error) || 'Fatura kaydedilemedi.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (invoiceId: number) => {
    if (!confirm('Bu faturayı silmek istediğinizden emin misiniz?')) {
      return;
    }

    try {
      await contractService.deleteInvoiceAsync(contractId, invoiceId);
      clearInvoicePlanCache(contractId);
      toast.success('Fatura silindi.');
      await loadInvoices();
      if (summary) void loadSummary();
    } catch (error) {
      console.error('Delete invoice error:', error);
      toast.error(getApiErrorMessage(error) || 'Fatura silinemedi.');
    }
  };

  const handleToggleSummary = async () => {
    if (!showSummary && !summary) {
      await loadSummary();
    }
    setShowSummary(!showSummary);
  };

  const formatDate = (dateString: string | null | undefined) => {
    if (!dateString) return '-';
    const key = isoToLocalDateKey(dateString);
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
    if (!match) return '-';
    return `${match[3]}.${match[2]}.${match[1]}`;
  };

  const getCurrencySymbol = (curr?: string) => {
    switch (curr) {
      case 'EUR': return '€';
      case 'USD': return '$';
      default: return '₺';
    }
  };

  if (loading) {
    return (
      <div className="p-4 text-center text-text-secondary">
        <div className="animate-spin inline-block w-6 h-6 border-2 border-primary border-t-transparent rounded-full"></div>
        <p className="mt-2">Yükleniyor...</p>
      </div>
    );
  }

  // Fatura durumu hesaplamaları
  const {
    totalInvoiced,
    otherCurrencyCount,
    remaining: remainingAmount,
    percent: invoicingPercentage,
    roundingDifference,
  } = computeInvoicingStatus(invoices, contractTotalAmount, contractCurrency, roundingTolerance);

  const dueToday = computeInvoicingStatus(invoices, accruedToday, contractCurrency, roundingTolerance).remaining;
  const markedPeriods = sumMarkedPeriods(rentalPlan);
  const unverifiedVatCount = invoices.filter((inv) => inv.isVatExcluded === false).length;

  // Kiralama süresi: fiyatlamayla aynı kural (bitiş - başlangıç gün, 1 ay = 30 gün)
  const startKey = contractStartDate ? isoToLocalDateKey(contractStartDate) : '';
  const plannedEndKey = contractPlannedEndDate ? isoToLocalDateKey(contractPlannedEndDate) : '';
  const rentalDaysRaw = startKey && plannedEndKey ? calendarDaysBetween(startKey, plannedEndKey) : NaN;
  const rentalDays = Number.isFinite(rentalDaysRaw) && rentalDaysRaw > 0 ? rentalDaysRaw : null;
  const rentalMonthsLabel =
    rentalDays != null
      ? (rentalDays / 30).toLocaleString('tr-TR', { maximumFractionDigits: 1 })
      : null;
  const hasRentalInfo = isRentalContract && contractStartDate && rentalDays != null;

  return (
    <div>
      <div className="p-4 space-y-4">
      {awaitingShipment && (
        <div className="rounded-lg border border-amber-700/50 bg-amber-900/20 px-3 py-2 text-xs text-amber-100">
          Henüz sevkiyat yapılmadı. Kira ilk sevkiyat fişiyle başlar; o tarihe kadar faturalanacak tahakkuk yoktur.
        </div>
      )}
      {/* Sevk bekleyen sözleşmenin uyarısı yukarıda zaten gösterilir. */}
      {billingWarnings
        .filter((warning) => !(awaitingShipment && warning.includes('sevkiyat')))
        .map((warning) => (
          <div
            key={warning}
            className="flex items-center justify-between gap-3 rounded-lg border border-amber-700/50 bg-amber-900/20 px-3 py-2 text-xs text-amber-100"
          >
            <span>⚠️ {warning}</span>
            {onOpenAddenda && warningLooksPendingAddendum(warning) && (
              <button type="button" className="shrink-0 underline underline-offset-2" onClick={onOpenAddenda}>
                Zeyilnamelere git
              </button>
            )}
          </div>
        ))}
      {/* Fatura Durumu Kartı */}
      {(contractTotalAmount != null || rentalPlanTotalLoading) && (
        <div className="p-4 bg-background-elevated rounded-lg border border-background-border">
          <h4 className="text-sm font-semibold mb-3">Fatura Durumu</h4>
          
          {/* Kiralama Bilgileri (varsa) */}
          {hasRentalInfo && (
            <div className="mb-3 p-2 bg-background-panel rounded-md flex items-center gap-4 text-xs">
              <div className="flex items-center gap-2">
                <span className="text-text-secondary">📅 Başlangıç:</span>
                <span className="font-medium">{formatDate(contractStartDate)}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-text-secondary">⏱️ Süre:</span>
                <span className="font-medium text-primary">{rentalDays} gün (≈ {rentalMonthsLabel} ay)</span>
              </div>
              {contractPlannedEndDate && (
                <div className="flex items-center gap-2">
                  <span className="text-text-secondary">🏁 Bitiş:</span>
                  <span className="font-medium">{formatDate(contractPlannedEndDate)}</span>
                  {plannedEndKeyForTotal && (
                    <span
                      className="text-text-secondary"
                      title="Fatura dönem bitişi dahil sayılır; son faturanın bitiş günü budur."
                    >
                      (son fatura günü {formatDate(addCalendarDays(plannedEndKeyForTotal, -1))})
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-4 gap-4">
            <div>
              <div
                className="text-xs text-text-secondary mb-1"
                title={
                  isRentalContract
                    ? 'Başlangıçtan planlanan bitişe kadar tahakkuk (iskontolu, KDV hariç). Süresi geçmiş sözleşmede bugüne kadar işleyen kira da dahildir. Uzatma, zeyilname ve iadeler dahildir.'
                    : 'İskontolu, KDV hariç sözleşme tutarı.'
                }
              >
                Sözleşme Tutarı <span className="opacity-70">(KDV hariç)</span>
              </div>
              <div className="text-base font-bold text-text-primary">
                {contractTotalAmount != null
                  ? `${getCurrencySymbol(contractCurrency)}${contractTotalAmount.toLocaleString('tr-TR', { minimumFractionDigits: 2 })}`
                  : '…'}
              </div>
            </div>
            <div>
              <div className="text-xs text-text-secondary mb-1">Kesilen Fatura</div>
              <div className="text-base font-bold text-primary">
                {getCurrencySymbol(contractCurrency)}{totalInvoiced.toLocaleString('tr-TR', { minimumFractionDigits: 2 })}
              </div>
            </div>
            <div>
              <div className="text-xs text-text-secondary mb-1">Kalan Tutar</div>
              <div className={`text-base font-bold ${remainingAmount != null && remainingAmount > 0 ? 'text-amber-400' : remainingAmount === 0 ? 'text-green-400' : 'text-red-400'}`}>
                {remainingAmount != null ? `${getCurrencySymbol(contractCurrency)}${remainingAmount.toLocaleString('tr-TR', { minimumFractionDigits: 2 })}` : '-'}
              </div>
            </div>
            <div>
              <div className="text-xs text-text-secondary mb-1">Tamamlanma</div>
              <div className="flex items-center gap-2">
                <div className="flex-1 bg-background-panel rounded-full h-2 overflow-hidden">
                  <div 
                    className={`h-full transition-all ${
                      remainingAmount != null && remainingAmount < 0
                        ? 'bg-red-500'
                        : invoicingPercentage != null && invoicingPercentage >= 100
                        ? 'bg-green-500'
                        : invoicingPercentage != null && invoicingPercentage >= 75
                          ? 'bg-primary'
                          : 'bg-amber-500'
                    }`}
                    style={{ width: `${invoicingPercentage ?? 0}%` }}
                  />
                </div>
                <span className="text-xs font-medium">
                  {invoicingPercentage != null ? `%${invoicingPercentage.toLocaleString('tr-TR', { maximumFractionDigits: 1 })}` : '-'}
                </span>
              </div>
            </div>
          </div>

          {dueToday != null && !awaitingShipment && (
            <div className="mt-3 flex flex-wrap items-baseline gap-x-2 rounded-md bg-background-panel p-2 text-xs">
              {dueToday > 0 ? (
                <>
                  <span
                    className="text-text-secondary"
                    title="Bugün dahil işleyen kira − kesilen faturalar (iskontolu, KDV hariç). İlk 30 gün asgari kira baştan işler."
                  >
                    Bugün kesilmesi gereken (KDV hariç):
                  </span>
                  <span className="text-sm font-bold text-amber-400">{formatMoney(dueToday, contractCurrency)}</span>
                </>
              ) : (
                <span className="text-text-secondary">
                  Bugün kesilecek fatura yok
                  {dueToday < 0 && remainingAmount != null && remainingAmount >= 0
                    ? ` (${formatMoney(Math.abs(dueToday), contractCurrency)} peşin kesilmiş)`
                    : ''}
                </span>
              )}
              {markedPeriods.count > 0 && (
                <span className="w-full text-text-secondary">
                  Eski faturalama planında {markedPeriods.count} dönem ({formatMoney(markedPeriods.total, contractCurrency)})
                  elle işaretlenmiş; bu tutarlara dahil değildir. Faturası burada yoksa ekleyin.
                </span>
              )}
            </div>
          )}

          {/* Uyarı Mesajları */}
          {remainingAmount != null && remainingAmount < 0 && (
            <div className="mt-3 p-2 bg-red-900/30 border border-red-700/50 rounded text-xs text-red-200">
              ⚠️ Kesilen faturalar sözleşme tutarını aşıyor! Fazla: {getCurrencySymbol(contractCurrency)}{Math.abs(remainingAmount).toLocaleString('tr-TR', { minimumFractionDigits: 2 })}
            </div>
          )}
          {otherCurrencyCount > 0 && (
            <div className="mt-3 p-2 bg-amber-900/30 border border-amber-700/50 rounded text-xs text-amber-200">
              ⚠️ Farklı para biriminde kesilmiş {otherCurrencyCount} fatura bu toplama dahil değildir.
            </div>
          )}
          {unverifiedVatCount > 0 && (
            <div className="mt-3 p-2 bg-amber-900/30 border border-amber-700/50 rounded text-xs text-amber-200">
              ⚠️ {unverifiedVatCount} faturanın KDV durumu bilinmiyor (eski kayıt, KDV dahil olabilir). Yukarıdaki
              toplamlar bu tutarları KDV hariç sayar; listeden Düzenle ile kontrol edin.
            </div>
          )}
          {remainingAmount === 0 && (
            <div className="mt-3 p-2 bg-green-900/30 border border-green-700/50 rounded text-xs text-green-200">
              ✓ Sözleşme tutarının tamamı faturalandırıldı.
              {roundingDifference !== 0 && (
                <span
                  className="opacity-80"
                  title="Önceki faturaların kuruşa yuvarlanmasından doğan farktır; ek fatura gerektirmez."
                >
                  {' '}
                  Yuvarlama farkı: {formatMoney(Math.abs(roundingDifference), contractCurrency)}{' '}
                  {roundingDifference > 0 ? 'eksik' : 'fazla'}, ek fatura gerekmez.
                </span>
              )}
            </div>
          )}
          <ContractMonthlyAccrual
            plan={rentalPlan}
            currency={contractCurrency}
            contractItems={contractItems}
            todayKey={todayKey}
          />
        </div>
      )}

      {/* Üst Butonlar */}
      <div className="flex gap-2">
        {canCreateInvoice && (
          <button
            onClick={openCreateForm}
            className="btn-primary flex-1 py-2"
          >
            + Yeni Fatura Ekle
          </button>
        )}
        <button
          onClick={handleToggleSummary}
          className={`btn-secondary py-2 px-4 flex items-center gap-2 ${!canCreateInvoice ? 'flex-1' : ''}`}
        >
          <ChartBarIcon size={16} />
          {showSummary ? 'Özeti Gizle' : 'Aylık Özet'}
        </button>
      </div>

      {canManageInvoices && isCancelled && (
        <div className="text-center py-2 text-xs text-amber-200 bg-amber-900/20 rounded-lg border border-amber-700/50">
          Sözleşme iptal edildiği için yeni fatura kesilemez.
        </div>
      )}

      {!canManageInvoices && (
        <div className="text-center py-2 text-xs text-text-secondary bg-background-elevated rounded-lg border border-background-border">
          Fatura oluşturmak ve düzenlemek için yetkiniz bulunmuyor. Sadece görüntüleme yapabilirsiniz.
        </div>
      )}

      {/* Aylık Özet */}
      {showSummary && summary && (
        <div className="p-4 bg-background-elevated rounded-lg border border-background-border space-y-4">
          <h4 className="text-sm font-semibold">Aylık Fatura Özeti</h4>
          
          {/* Genel İstatistikler */}
          <div className="grid grid-cols-3 gap-4 p-3 bg-background-panel rounded-md">
            <div>
              <div className="text-xs text-text-secondary mb-1">Toplam Fatura</div>
              <div className="text-lg font-bold text-primary">
                {getCurrencySymbol(summary.currency)}{summary.totalInvoiced.toLocaleString('tr-TR', { minimumFractionDigits: 2 })}
              </div>
            </div>
            <div>
              <div className="text-xs text-text-secondary mb-1">Fatura Sayısı</div>
              <div className="text-lg font-bold">{summary.invoiceCount}</div>
            </div>
            <div>
              <div className="text-xs text-text-secondary mb-1">Son Fatura</div>
              <div className="text-sm font-medium">{formatDate(summary.lastInvoiceDate)}</div>
            </div>
          </div>

          {/* Aylık Kırılım */}
          <div className="space-y-2">
            <h5 className="text-xs font-semibold text-text-secondary">Aylık Kırılım</h5>
            {summary.monthlyBreakdown.map((month) => (
              <div key={month.month} className="p-3 bg-background-panel rounded-md">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-sm font-medium">{month.month}</span>
                  <div className="flex items-center gap-4">
                    <span className="text-xs text-text-secondary">{month.count} fatura</span>
                    <span className="text-sm font-semibold text-primary">
                      {getCurrencySymbol(summary.currency)}{month.total.toLocaleString('tr-TR', { minimumFractionDigits: 2 })}
                    </span>
                  </div>
                </div>
                <div className="space-y-1">
                  {month.invoices.map((inv) => (
                    <div key={inv.invoiceRecordId} className="text-xs text-text-secondary flex justify-between">
                      <span>{inv.invoiceNumber || `#${inv.invoiceRecordId}`}</span>
                      <span>{formatDate(inv.invoiceDate)} • {getCurrencySymbol(summary.currency)}{inv.amount.toLocaleString('tr-TR', { minimumFractionDigits: 2 })}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Fatura Formu */}
      {showCreateForm && (
        <form ref={formRef} onSubmit={handleSubmit} className="p-4 bg-background-elevated rounded-lg border border-background-border space-y-3">
          <h4 className="text-sm font-semibold mb-3">
            {editingInvoice ? 'Fatura Düzenle' : 'Yeni Fatura'}
          </h4>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-text-secondary mb-1">Fatura Numarası</label>
              <input
                type="text"
                value={formData.invoiceNumber}
                onChange={(e) => setFormData({ ...formData, invoiceNumber: e.target.value })}
                className="input w-full"
                placeholder="FT-2026-0042"
                disabled={submitting}
              />
            </div>

            <div>
              <label className="block text-xs text-text-secondary mb-1">
                Fatura Tarihi <span className="text-red-500">*</span>
              </label>
              <input
                type="date"
                value={formData.invoiceDate}
                onChange={(e) => setFormData({ ...formData, invoiceDate: e.target.value })}
                className="input w-full"
                required
                disabled={submitting}
              />
            </div>

            <div className="col-span-2 grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs text-text-secondary mb-1">
                  Dönem Başlangıç <span className="text-red-500">*</span>
                </label>
                <input
                  type="date"
                  value={formData.periodStart}
                  onChange={(e) => handlePeriodStartChange(e.target.value)}
                  className="input w-full"
                  required
                  disabled={submitting}
                  title="Varsayılan: son faturanın ertesi günü (fatura yoksa sözleşme başlangıcı). Değiştirebilirsiniz."
                />
              </div>

              <div>
                <label
                  className="block text-xs text-text-secondary mb-1"
                  title="Faturalanacak gün sayısı (başlangıç ve bitiş günü dahil). Bitiş tarihi buna göre hesaplanır."
                >
                  Gün
                </label>
                <input
                  type="number"
                  min={1}
                  max={36500}
                  step={1}
                  value={periodDaysInput}
                  onChange={(e) => handlePeriodDaysChange(e.target.value)}
                  className="input w-full"
                  placeholder="30"
                  disabled={submitting}
                  title="Örn. 30 yazınca bitiş tarihi otomatik gelir."
                />
              </div>

              <div>
                <label className="block text-xs text-text-secondary mb-1">
                  Dönem Bitiş <span className="text-red-500">*</span>
                </label>
                <input
                  type="date"
                  value={formData.periodEnd}
                  min={formData.periodStart || undefined}
                  onChange={(e) => handlePeriodEndChange(e.target.value)}
                  className="input w-full"
                  required
                  disabled={submitting}
                  title="Elle bitiş tarihi de girebilirsiniz; gün sayısı buna göre güncellenir."
                />
              </div>

              {isRentalContract && !editingInvoice && plannedEndKey && formData.periodStart && (
                <p className="col-span-3 text-xs text-text-secondary">
                  Planlanan bitiş (uzatmalar dahil): {formatDate(plannedEndKey)} — son fatura günü{' '}
                  {formatDate(addCalendarDays(plannedEndKey, -1))}
                  {formData.periodStart >= plannedEndKey && (
                    <span className="text-amber-300"> · Başlangıç planlanan bitişten sonra; sözleşme uzatılmamış olabilir.</span>
                  )}
                </p>
              )}
            </div>

            <div className="col-span-2">
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs text-text-secondary">
                  Tutar (KDV hariç) <span className="text-red-500">*</span>
                </label>
                {isRentalContract && (
                  <div className="flex items-center gap-2">
                    {amountState.mode === 'manual' && amountState.calculatedAmount != null && (
                      <button
                        type="button"
                        onClick={() => dispatchAmount({ type: 'RESET_TO_AUTO' })}
                        className="text-xs text-primary hover:text-primary/80 flex items-center gap-1"
                        disabled={submitting}
                      >
                        <ArrowCounterClockwiseIcon size={12} />
                        Hesaplanan tutarı kullan
                      </button>
                    )}
                    {amountState.mode === 'auto' && (
                      <span className="text-xs px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                        Otomatik
                      </span>
                    )}
                    {amountState.mode === 'manual' && (
                      <span className="text-xs px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40">
                        Elle girildi
                      </span>
                    )}
                  </div>
                )}
              </div>
              <div className="relative">
                <input
                  type="text"
                  value={amountState.amountInput}
                  onChange={(e) => dispatchAmount({ type: 'USER_INPUT', value: e.target.value })}
                  className="input w-full pr-24"
                  placeholder="0,00"
                  required
                  disabled={submitting}
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-text-secondary text-sm">
                  {getCurrencySymbol(formData.currency)}
                </span>
                {amountState.loading && (
                  <div className="absolute right-12 top-1/2 -translate-y-1/2">
                    <div className="animate-spin w-4 h-4 border-2 border-primary border-t-transparent rounded-full"></div>
                  </div>
                )}
              </div>
              
              {/* Hesaplanan tutar ve fark (elle modda) */}
              {isRentalContract && amountState.mode === 'manual' && amountState.calculatedAmount != null && (
                <div className="mt-1 text-xs text-text-secondary">
                  Hesaplanan: {getCurrencySymbol(formData.currency)}{amountState.calculatedAmount.toLocaleString('tr-TR', { minimumFractionDigits: 2 })}
                  {(() => {
                    const parsed = parseAmountInput(amountState.amountInput);
                    if (parsed != null) {
                      const diff = parsed - amountState.calculatedAmount;
                      if (Math.abs(diff) > 0.01) {
                        const sign = diff > 0 ? '+' : '';
                        return (
                          <span className={diff > 0 ? 'text-amber-400' : 'text-red-400'}>
                            {' '}(fark {sign}{diff.toLocaleString('tr-TR', { minimumFractionDigits: 2 })})
                          </span>
                        );
                      }
                    }
                    return null;
                  })()}
                </div>
              )}
            </div>

            {editingInvoice?.isVatExcluded === false && (
              <label className="col-span-2 flex items-start gap-2 p-2 bg-amber-900/30 border border-amber-700/50 rounded text-xs text-amber-200">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={vatExcludedConfirmed}
                  onChange={(e) => setVatExcludedConfirmed(e.target.checked)}
                  disabled={submitting}
                />
                <span>
                  Bu eski kaydın tutarı KDV dahil olabilir. KDV dahilse tutarı düzeltin; zaten KDV hariçse bu kutuyu
                  işaretleyip kaydedin.
                </span>
              </label>
            )}

            <div>
              <label className="block text-xs text-text-secondary mb-1">Para Birimi</label>
              <select
                value={formData.currency}
                onChange={(e) => setFormData({ ...formData, currency: e.target.value })}
                className="input w-full"
                disabled={submitting}
              >
                <option value="TRY">TRY (₺)</option>
                <option value="EUR">EUR (€)</option>
                <option value="USD">USD ($)</option>
              </select>
            </div>
          </div>

          {isRentalContract && formData.currency !== contractCurrency && (
            <div className="p-2 bg-amber-900/30 border border-amber-700/50 rounded text-xs text-amber-200">
              ⚠️ Seçilen para birimi sözleşme para biriminden farklı. Otomatik hesaplama devre dışı.
            </div>
          )}

          {(() => {
            if (!isRentalContract || !formData.periodStart || !formData.periodEnd) return null;
            if (formData.periodStart > formData.periodEnd) return null;
            const overlapping = findOverlappingInvoices(
              invoices,
              formData.periodStart,
              formData.periodEnd,
              editingInvoice?.invoiceRecordId
            );
            if (overlapping.length === 0) return null;
            return (
              <div className="p-2 bg-red-900/30 border border-red-700/50 rounded text-xs text-red-200">
                ⚠️ Bu dönemle çakışan fatura var:{' '}
                {overlapping.map((inv) => inv.invoiceNumber || `#${inv.invoiceRecordId}`).join(', ')}
              </div>
            );
          })()}

          {/* Uyarılar */}
          {isRentalContract && amountState.calculation && (
            <div className="space-y-2">
              {/* Kapsam dışı günler */}
              {amountState.calculation.uncoveredDays > 0 && (
                <div className="p-2 bg-amber-900/30 border border-amber-700/50 rounded text-xs text-amber-200">
                  ⚠️ {amountState.calculation.uncoveredDays} gün hesaba dahil edilmedi (sözleşme dönemleri dışında)
                </div>
              )}
              
              {/* Telafi: önceki fatura kesildikten sonra eklenen partinin ilk ayı */}
              {(amountState.calculation.catchUpAmount ?? 0) > 0 && (
                <div className="p-2 bg-amber-900/30 border border-amber-700/50 rounded text-xs text-amber-200">
                  ⚠️ Önceki fatura kesildikten sonra eklenen zeyilname/sevk var: ilk ayı (
                  {getCurrencySymbol(formData.currency)}
                  {(amountState.calculation.catchUpAmount ?? 0).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  , KDV hariç) bu faturaya eklendi. Ayrıntı için Hesap Kırılımı'na bakın.
                </div>
              )}

              {/* Önceki faturalardan devreden kuruş farkı */}
              {(amountState.calculation.roundingCarry ?? 0) !== 0 && (
                <div className="p-2 bg-sky-900/30 border border-sky-700/50 rounded text-xs text-sky-200">
                  ℹ️ Önceki faturaların yuvarlama farkı (
                  {(amountState.calculation.roundingCarry ?? 0) > 0 ? '+' : '−'}
                  {formatMoney(Math.abs(amountState.calculation.roundingCarry ?? 0), contractCurrency)}, KDV hariç) bu
                  faturada kapatıldı.
                </div>
              )}

              {/* Asgari kira süresi */}
              {amountState.calculation.includesMinimumRental && (
                <div className="p-2 bg-sky-900/30 border border-sky-700/50 rounded text-xs text-sky-200">
                  ℹ️ İlk 30 gün asgari kira bedeli olarak tam ücretlendirildi ({amountState.calculation.coveredDays} gün seçili olsa da).
                </div>
              )}
              
              {/* Projeksiyon */}
              {amountState.calculation.hasProjection && (
                <div className="p-2 bg-purple-900/30 border border-purple-700/50 rounded text-xs text-purple-200">
                  📊 Projeksiyon: iade veya zeyilname olursa tutar değişebilir
                </div>
              )}
            </div>
          )}

          {/* API Hatası */}
          {isRentalContract && amountState.error && (
            <div className="p-2 bg-red-900/30 border border-red-700/50 rounded text-xs text-red-200 flex items-center justify-between">
              <span>⚠️ {amountState.error}</span>
              <button
                type="button"
                onClick={suggestion.retry}
                className="text-xs text-primary hover:text-primary/80 underline"
              >
                Tekrar dene
              </button>
            </div>
          )}

          {/* Hesap Kırılımı (ürün bazlı) */}
          {isRentalContract && amountState.calculation?.lineBreakdown && amountState.calculation.lineBreakdown.lines.length > 0 && (() => {
            const lb = amountState.calculation.lineBreakdown;
            const symbol = getCurrencySymbol(formData.currency);
            const money = (v: number) => roundTo(v, 2).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            const roundingCarry = amountState.calculation.roundingCarry ?? 0;
            const total = amountState.calculation.amount;
            const lineNets = distributeToTotal(lb.lines.map((line) => line.net), roundTo(total - roundingCarry, 2));
            // Düzenlenen faturada kesildiği andaki oran geçerlidir.
            const vatRate = editingInvoice?.vatRate ?? contractVatRate;
            const vat = roundMoney(total * (vatRate / 100));
            return (
            <div className="border border-background-border rounded-lg overflow-hidden">
              <button
                type="button"
                onClick={() => setShowBreakdown(!showBreakdown)}
                className="w-full p-2 bg-background-panel hover:bg-background-secondary transition-colors text-left flex items-center justify-between text-xs font-medium"
              >
                <span>Hesap Kırılımı (ürün bazlı)</span>
                <span className={`transform transition-transform ${showBreakdown ? 'rotate-180' : ''}`}>▼</span>
              </button>

              {showBreakdown && (
                <div className="p-2 space-y-1">
                  <div className="grid grid-cols-12 gap-1 text-xs font-semibold text-text-secondary border-b border-background-border pb-1">
                    <div className="col-span-4">Ürün</div>
                    <div className="col-span-1 text-right">Adet</div>
                    <div className="col-span-3">Dönem</div>
                    <div className="col-span-1 text-right">Gün</div>
                    <div className="col-span-3 text-right">Tutar</div>
                  </div>
                  {lb.lines.map((line, idx) => {
                    const { periodText, badges } = presentInvoiceLine(line, lb.lines, formData.periodEnd);
                    const label = resolveBillingLineLabel(line, contractItems);
                    const isSubRow = idx > 0 && lb.lines[idx - 1].DetailId === line.DetailId;
                    return (
                      <div key={idx} className="grid grid-cols-12 gap-1 text-xs py-1 border-b border-background-border last:border-0">
                        <div className={`col-span-4 truncate ${isSubRow ? 'pl-3 text-text-secondary' : ''}`} title={label}>
                          {isSubRow ? '↳ ' : ''}{label}
                        </div>
                        <div className="col-span-1 text-right text-text-secondary">
                          {line.kind === 'ADJUSTMENT' || line.kind === 'SETTLEMENT_CHARGE' ? '' : line.quantity.toLocaleString('tr-TR')}
                        </div>
                        <div className="col-span-3 flex flex-wrap items-center gap-1 text-text-secondary">
                          <span>{periodText}</span>
                          {badges.map((badge) => (
                            <span
                              key={badge}
                              className="px-1 py-0.5 rounded bg-sky-500/20 text-sky-300 border border-sky-500/40 text-[10px]"
                            >
                              {badge}
                            </span>
                          ))}
                        </div>
                        <div className="col-span-1 text-right text-text-secondary">{line.days ?? '—'}</div>
                        <div className="col-span-3 text-right font-medium text-primary">
                          {symbol}{money(lineNets[idx])}
                        </div>
                      </div>
                    );
                  })}
                  <div className="grid grid-cols-12 gap-1 text-xs pt-1 border-t-2 border-primary/30">
                    {roundingCarry !== 0 && (
                      <>
                        <div className="col-span-9 text-right text-text-secondary">Önceki yuvarlama farkı:</div>
                        <div className="col-span-3 text-right">{symbol}{money(roundingCarry)}</div>
                      </>
                    )}
                    <div className="col-span-9 text-right font-bold">Fatura tutarı (KDV hariç):</div>
                    <div className="col-span-3 text-right font-bold text-primary">
                      {symbol}{money(total)}
                    </div>
                    <div className="col-span-9 text-right text-text-secondary">
                      KDV (%{vatRate.toLocaleString('tr-TR')}):
                    </div>
                    <div className="col-span-3 text-right text-text-secondary">{symbol}{money(vat)}</div>
                    <div className="col-span-9 text-right text-text-secondary">KDV dahil:</div>
                    <div className="col-span-3 text-right text-text-secondary">{symbol}{money(total + vat)}</div>
                  </div>
                </div>
              )}
            </div>
            );
          })()}

          {/* Yedek: ürün kırılımı alınamazsa takvim ayı kırılımı */}
          {isRentalContract && amountState.calculation && !amountState.calculation.lineBreakdown && amountState.calculation.breakdown.length > 0 && (
            <div className="border border-background-border rounded-lg overflow-hidden">
              <button
                type="button"
                onClick={() => setShowBreakdown(!showBreakdown)}
                className="w-full p-2 bg-background-panel hover:bg-background-secondary transition-colors text-left flex items-center justify-between text-xs font-medium"
              >
                <span>Hesap Kırılımı</span>
                <span className={`transform transition-transform ${showBreakdown ? 'rotate-180' : ''}`}>▼</span>
              </button>
              
              {showBreakdown && (
                <div className="p-2 space-y-1">
                  <div className="grid grid-cols-12 gap-1 text-xs font-semibold text-text-secondary border-b border-background-border pb-1">
                    <div className="col-span-4">Dönem</div>
                    <div className="col-span-2 text-right">Günler</div>
                    <div className="col-span-3 text-right">Dönem Tutarı</div>
                    <div className="col-span-3 text-right">Katkı</div>
                  </div>
                  {amountState.calculation.breakdown.map((line, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-1 text-xs py-1 border-b border-background-border last:border-0">
                      <div className="col-span-4 flex items-center gap-1">
                        <span className="text-text-secondary">{formatDate(line.periodStart)}</span>
                        <span className="text-text-secondary">-</span>
                        <span className="text-text-secondary">{formatDate(line.periodEnd)}</span>
                        {line.isPartial && (
                          <span className="px-1 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[10px]">
                            Kısmi
                          </span>
                        )}
                        {!line.isClosed && (
                          <span className="px-1 py-0.5 rounded bg-purple-500/20 text-purple-300 border border-purple-500/40 text-[10px]">
                            Proj.
                          </span>
                        )}
                      </div>
                      <div className="col-span-2 text-right text-text-secondary">
                        {line.overlappingDays} / {line.periodDays}
                      </div>
                      <div className="col-span-3 text-right">
                        {getCurrencySymbol(formData.currency)}{line.accrualNetTotal.toLocaleString('tr-TR', { minimumFractionDigits: 2 })}
                      </div>
                      <div className="col-span-3 text-right font-medium text-primary">
                        {getCurrencySymbol(formData.currency)}{line.contribution.toLocaleString('tr-TR', { minimumFractionDigits: 2 })}
                      </div>
                    </div>
                  ))}
                  <div className="grid grid-cols-12 gap-1 text-xs font-bold pt-1 border-t-2 border-primary/30">
                    <div className="col-span-9 text-right">Toplam (KDV hariç):</div>
                    <div className="col-span-3 text-right text-primary">
                      {getCurrencySymbol(formData.currency)}{amountState.calculation.amount.toLocaleString('tr-TR', { minimumFractionDigits: 2 })}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          <div>
            <label className="block text-xs text-text-secondary mb-1">Notlar</label>
            <textarea
              value={formData.notes}
              onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
              className="input w-full h-20 resize-none"
              placeholder="Örn: Kasım ayı kiralama bedeli"
              disabled={submitting}
            />
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setShowCreateForm(false);
                resetForm();
              }}
              className="btn-secondary flex-1"
              disabled={submitting}
            >
              İptal
            </button>
            <button
              type="submit"
              className="btn-primary flex-1"
              disabled={submitting}
            >
              {submitting ? 'Kaydediliyor...' : editingInvoice ? 'Güncelle' : 'Kaydet'}
            </button>
          </div>
        </form>
      )}

      {/* Fatura Listesi */}
      <div>
        <h4 className="text-sm font-semibold mb-3">Faturalar</h4>
        {invoices.length === 0 ? (
          <div className="text-center py-8 text-text-secondary text-sm">
            Henüz fatura kaydı bulunmuyor.
          </div>
        ) : (
          <div className="space-y-2">
            {invoices.map((invoice) => (
              <div
                key={invoice.invoiceRecordId}
                className="p-3 rounded-lg border bg-background-elevated border-background-border hover:border-primary/30 transition-colors"
              >
                <div className="flex items-start justify-between mb-2">
                  <div className="flex items-center gap-2">
                    <ReceiptIcon size={16} className="text-text-secondary" />
                    <span className="text-sm font-medium">
                      {invoice.invoiceNumber || `#${invoice.invoiceRecordId}`}
                    </span>
                  </div>
                  {canManageInvoices && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => openEditForm(invoice)}
                        className="text-xs text-primary hover:text-primary/80 flex items-center gap-1"
                      >
                        <NotePencilIcon size={14} />
                        Düzenle
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(invoice.invoiceRecordId)}
                        className="text-xs text-red-400 hover:text-red-300 flex items-center gap-1"
                      >
                        <TrashIcon size={14} />
                        Sil
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs mb-2">
                  <div>
                    <span className="text-text-secondary">Fatura Tarihi:</span>
                    <span className="ml-1">{formatDate(invoice.invoiceDate)}</span>
                  </div>
                  <div>
                    <span className="text-text-secondary">
                      {invoice.isVatExcluded === false ? 'Tutar:' : 'Tutar (KDV hariç):'}
                    </span>
                    <span className="ml-1 font-semibold text-primary">
                      {getCurrencySymbol(invoice.currency)}{invoice.amount.toLocaleString('tr-TR', { minimumFractionDigits: 2 })}
                    </span>
                    {invoice.isVatExcluded === false && (
                      <span className="ml-2 px-1 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[10px]">
                        KDV durumu bilinmiyor
                      </span>
                    )}
                    {invoice.isVatExcluded === true && invoice.vatRate != null && (
                      <span className="ml-2 text-text-secondary">+ KDV %{invoice.vatRate.toLocaleString('tr-TR')}</span>
                    )}
                  </div>
                  <div className="col-span-2">
                    <span className="text-text-secondary">Dönem:</span>
                    <span className="ml-1">{formatDate(invoice.periodStart)} - {formatDate(invoice.periodEnd)}</span>
                  </div>
                </div>

                {invoice.notes && (
                  <div className="text-xs text-text-secondary pt-2 border-t border-background-border">
                    {invoice.notes}
                  </div>
                )}

                <div className="text-xs text-text-secondary mt-2">
                  {invoice.createdBy || '-'} • {formatShortDateTime(invoice.createdAt)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
    </div>
  );
}
