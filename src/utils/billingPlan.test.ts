import { describe, expect, it } from 'vitest';
import type { BillingPeriod, ContractLineItem, InvoiceLineBreakdown } from '../models';
import {
  getAccrualMonthStatus,
  parseBillingPeriod,
  parseBillingPlan,
  parseBillingSummary,
  parseInvoiceBreakdown,
  presentInvoiceLine,
  resolveBillingLineLabel,
  sumMarkedPeriods,
  warningLooksPendingAddendum,
} from './billingPlan';
import {
  AMBIGUOUS_CONTRACT_DETAIL_USER_MESSAGE,
  isAmbiguousContractDetailError,
} from './contractReturn';

function period(partial: Partial<BillingPeriod> & Pick<BillingPeriod, 'periodStart' | 'periodEnd'>): BillingPeriod {
  return {
    index: 0,
    isPartial: false,
    isClosed: true,
    accrualSubtotal: 100,
    accrualNetTotal: 120,
    billedAmount: null,
    variance: null,
    varianceReasons: [],
    lines: [],
    ...partial,
  };
}

describe('aylık döküm', () => {
  it('ay durumunu bugüne göre belirler; son gün dahildir', () => {
    expect(getAccrualMonthStatus('2026-11-01', '2026-11-30', '2026-12-19')).toBe('past');
    expect(getAccrualMonthStatus('2026-12-01', '2026-12-19', '2026-12-19')).toBe('current');
    expect(getAccrualMonthStatus('2027-01-01', '2027-01-31', '2026-12-19')).toBe('future');
  });

  it('elle işaretlenmiş dönemleri toplar; 0 tutarlı işaret de sayılır', () => {
    const base = { periodStart: '2026-01-01T00:00:00.000Z', periodEnd: '2026-02-01T00:00:00.000Z' };
    expect(
      sumMarkedPeriods([
        period({ ...base, billedAmount: 100.1 }),
        period({ ...base, billedAmount: 0 }),
        period(base),
      ])
    ).toEqual({ count: 2, total: 100.1 });
  });
});

describe('API parse', () => {
  it('KDV hariç tahakkuku okur; eski sunucu göndermezse alan yoktur', () => {
    const raw = { periodStart: '2026-01-01T00:00:00.000Z', periodEnd: '2026-02-01T00:00:00.000Z', accrualNetTotal: 120 };
    expect(parseBillingPeriod({ ...raw, accrualDiscountedTotal: 100 })?.accrualDiscountedTotal).toBe(100);
    expect(parseBillingPeriod(raw)).not.toHaveProperty('accrualDiscountedTotal');
  });

  it('PascalCase plan yanıtını camelCase modele çevirir', () => {
    const parsed = parseBillingPeriod({
      Index: 1,
      PeriodStart: '2026-01-15T00:00:00.000Z',
      PeriodEnd: '2026-02-01T00:00:00.000Z',
      IsPartial: true,
      IsClosed: true,
      AccrualSubtotal: 200,
      AccrualNetTotal: 240,
      BilledAmount: 240,
      Variance: 0,
      VarianceReasons: [],
      Lines: [{ DetailId: 9, ItemId: 3, Gross: 200, Net: 240 }],
    });
    expect(parsed?.index).toBe(1);
    expect(parsed?.isPartial).toBe(true);
    expect(parsed?.lines[0]).toEqual({ DetailId: 9, ItemId: 3, gross: 200, net: 240 });
    expect(parseBillingPlan(parsed ? [parsed] : []).length).toBe(1);
  });

  it('özet yanıtındaki projeksiyonu korur, tutarı yeniden hesaplamaz', () => {
    const summary = parseBillingSummary({
      asOf: '2026-03-01T00:00:00.000Z',
      dueNow: -12.3456,
      currentPeriodProjection: {
        periodStart: '2026-03-01T00:00:00.000Z',
        periodEnd: '2026-03-31T21:00:00.000Z',
        projectedNetTotal: 88.8888,
      },
      warnings: ['Onay bekleyen zeyilname var'],
    });
    expect(summary.dueNow).toBe(-12.3456);
    expect(summary.currentPeriodProjection?.projectedNetTotal).toBe(88.8888);
    expect(warningLooksPendingAddendum(summary.warnings[0])).toBe(true);
  });
});

describe('kalem etiketi', () => {
  it('aynı ItemId satırlarını DetailId ile ayırır', () => {
    const items: ContractLineItem[] = [
      {
        kind: 'inventory',
        DetailId: 10,
        ItemId: 5,
        WarehouseId: 1,
        RentedQuantity: 2,
        ReturnedQuantity: 0,
        UnitPriceSnapshot: 1,
        PriceUnit: 'DAY',
        PriceSource: 'INVENTORY',
        ItemName: 'İskele A',
      },
      {
        kind: 'inventory',
        DetailId: 11,
        ItemId: 5,
        WarehouseId: 1,
        RentedQuantity: 1,
        ReturnedQuantity: 0,
        UnitPriceSnapshot: 1,
        PriceUnit: 'DAY',
        PriceSource: 'INVENTORY',
        ItemName: 'İskele A (zeyil)',
      },
    ];
    expect(resolveBillingLineLabel({ DetailId: 11, ItemId: 5 }, items)).toBe('İskele A (zeyil)');
    expect(resolveBillingLineLabel({ DetailId: 99, ItemId: 8 }, [])).toBe('#8');
  });

});

describe('iade DetailId 400', () => {
  it('birden fazla satır mesajını tanır', () => {
    const error = Object.assign(new Error('bad'), {
      status: 400,
      responseText: JSON.stringify({ message: 'Bu ürün için birden fazla satır var, DetailId zorunlu' }),
    });
    expect(isAmbiguousContractDetailError(error)).toBe(true);
    expect(AMBIGUOUS_CONTRACT_DETAIL_USER_MESSAGE).toMatch(/satırı listeden seçin/);
  });

  it('diğer 400 mesajlarını karıştırmaz', () => {
    const error = Object.assign(new Error('bad'), {
      status: 400,
      responseText: JSON.stringify({ message: 'İade miktarı geçersiz' }),
    });
    expect(isAmbiguousContractDetailError(error)).toBe(false);
  });
});

describe('parseInvoiceBreakdown', () => {
  it('ürün bazlı kırılımı ayrıştırır; manuel kalemde dönem null kalır', () => {
    const parsed = parseInvoiceBreakdown({
      lines: [
        { DetailId: 1, ItemId: 7, isManual: false, kind: 'RETURN', quantity: 2, cohortStart: '2026-09-01', exitDate: '2026-10-15', periodStart: '2026-10-01', periodEnd: '2026-10-14', days: 14, gross: 60, net: '54.5' },
        { DetailId: 3, ItemId: 9, isManual: true, quantity: 1, periodStart: null, periodEnd: null, days: null, gross: 500, net: 500 },
        { ItemId: 1 },
      ],
      subtotalNet: 554.5,
      vatAmount: 110.9,
      netTotal: 665.4,
    });
    expect(parsed.lines).toEqual([
      { DetailId: 1, ItemId: 7, isManual: false, kind: 'RETURN', quantity: 2, cohortStart: '2026-09-01', exitDate: '2026-10-15', periodStart: '2026-10-01', periodEnd: '2026-10-14', days: 14, gross: 60, net: 54.5 },
      { DetailId: 3, ItemId: 9, isManual: true, kind: 'MANUAL', quantity: 1, cohortStart: null, exitDate: null, periodStart: null, periodEnd: null, days: null, gross: 500, net: 500 },
    ]);
    expect(parsed.netTotal).toBe(665.4);
  });

  it('geçersiz yanıtta boş kırılım döner', () => {
    expect(parseInvoiceBreakdown(null)).toEqual({
      lines: [],
      subtotalNet: 0,
      vatAmount: 0,
      netTotal: 0,
      catchUpNet: 0,
      catchUpTotal: 0,
    });
  });

  it('telafi satırını ve toplamlarını ayrıştırır', () => {
    const parsed = parseInvoiceBreakdown({
      lines: [
        {
          DetailId: 3, ItemId: 3, isManual: false, kind: 'CATCH_UP', quantity: 1, cohortStart: '2026-10-15',
          exitDate: null, periodStart: '2026-10-15', periodEnd: '2026-11-13', days: 30, gross: 300, net: 300,
          missedInvoiceId: 2, missedInvoiceNumber: 'F-2',
        },
      ],
      subtotalNet: 300,
      vatAmount: 60,
      netTotal: 360,
      catchUpNet: 300,
      catchUpTotal: 360,
    });
    expect(parsed.lines[0]).toMatchObject({ kind: 'CATCH_UP', missedInvoiceId: 2, missedInvoiceNumber: 'F-2', days: 30 });
    expect(parsed.catchUpTotal).toBe(360);
  });
});

describe('presentInvoiceLine', () => {
  const row = (o: Partial<InvoiceLineBreakdown>): InvoiceLineBreakdown => ({
    DetailId: 1, ItemId: 1, isManual: false, kind: 'RENTAL', quantity: 1, cohortStart: null, exitDate: null,
    periodStart: null, periodEnd: null, days: null, gross: 0, net: 0, ...o,
  });

  it('asgari 30 gün fatura bitişini aşınca etiketlenir (B 29.09–28.10, fatura 30.09)', () => {
    const b = row({ DetailId: 2, cohortStart: '2026-09-29', periodStart: '2026-09-29', periodEnd: '2026-10-28', days: 30 });
    expect(presentInvoiceLine(b, [b], '2026-09-30')).toEqual({ periodText: '29.09.2026 - 28.10.2026', badges: ['Asgari 30 gün'] });
  });

  it('aynı üründe birden çok parti: partinin ilk dönemi "Parti" etiketi alır', () => {
    const base = row({ cohortStart: '2026-09-01', periodStart: '2026-10-01', periodEnd: '2026-10-31', days: 31 });
    const added = row({ quantity: 5, cohortStart: '2026-10-20', periodStart: '2026-10-20', periodEnd: '2026-11-18', days: 30 });
    const all = [base, added];
    expect(presentInvoiceLine(base, all, '2026-10-31').badges).toEqual([]);
    expect(presentInvoiceLine(added, all, '2026-10-31').badges).toEqual(['Parti 20.10.2026', 'Asgari 30 gün']);
  });

  it('telafi satırı: hangi faturadan sonra eklendiği yazılır, asgari/parti etiketi tekrarlanmaz', () => {
    const cu = row({
      DetailId: 3, kind: 'CATCH_UP', cohortStart: '2026-10-15', periodStart: '2026-10-15', periodEnd: '2026-11-13',
      days: 30, missedInvoiceNumber: 'F-2',
    });
    const normal = row({ DetailId: 3, cohortStart: '2026-11-01', periodStart: '2026-11-14', periodEnd: '2026-11-30', days: 17 });
    expect(presentInvoiceLine(cu, [cu, normal], '2026-11-30')).toEqual({
      periodText: '15.10.2026 - 13.11.2026',
      badges: ['İlk ay · F-2 kesildikten sonra eklendi'],
    });
  });

  it('iade / satış-kayıp / malzeme bedeli / manuel / düzeltme metinleri', () => {
    const ret = row({ kind: 'RETURN', cohortStart: '2026-09-01', exitDate: '2026-10-15', periodStart: '2026-10-01', periodEnd: '2026-10-14', days: 14 });
    expect(presentInvoiceLine(ret, [ret], '2026-10-31').badges).toEqual(['İade 15.10.2026']);
    const st = row({ kind: 'SETTLEMENT', exitDate: '2026-10-10', periodStart: '2026-10-01', periodEnd: '2026-10-09', days: 9 });
    expect(presentInvoiceLine(st, [st], '2026-10-31').badges).toEqual(['Satış/kayıp 10.10.2026']);
    expect(presentInvoiceLine(row({ kind: 'SETTLEMENT_CHARGE', exitDate: '2026-10-10' }), [], '2026-10-31').periodText).toBe('Malzeme bedeli');
    expect(presentInvoiceLine(row({ kind: 'MANUAL', isManual: true }), [], '2026-10-31').periodText).toBe('Tek seferlik');
    expect(presentInvoiceLine(row({ kind: 'ADJUSTMENT' }), [], '2026-10-31').periodText).toBe('Düzeltme (geçmiş kayıt)');
  });
});
