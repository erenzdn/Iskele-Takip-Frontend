import { describe, expect, it } from 'vitest';
import type { Addendum, ContractLineItem } from '../models';
import {
  applyBulkDiscount,
  buildLineDiscountMap,
  collectAddendumLinePricing,
  contractLineKey,
  isBulkDiscountLocked,
} from './contractLineDiscount';
import { lineNetFromGross } from './lineDiscount';
import { computePriceBreakdown, solveUniformDiscountForTarget } from './quoteTargetTotal';

function line(partial: Partial<Extract<ContractLineItem, { kind: 'inventory' }>>): ContractLineItem {
  return {
    kind: 'inventory',
    DetailId: 0,
    ItemId: 1,
    WarehouseId: 1,
    RentedQuantity: 1,
    ReturnedQuantity: 0,
    UnitPriceSnapshot: 1,
    PriceUnit: 'DAY',
    PriceSource: 'INVENTORY',
    ItemName: 'Çerçeve',
    ...partial,
  };
}

function addendum(
  details: Array<{ ContractDetailId: number; Iskonto: number | null; ChangeType?: string }>,
  Status = 'approved'
): Addendum {
  return {
    AddendumId: 44,
    Status,
    details: details.map((d) => ({ ChangeType: 'ADD', ...d })),
  } as unknown as Addendum;
}

const PCT = 58.03819445;
const main = line({ DetailId: 10 });
const legacy = line({ DetailId: 20, SourceAddendumId: 44 });
const modern = line({ DetailId: 30, SourceAddendumId: 45 });

describe('contractLineKey', () => {
  it('aynı ürün+depodaki ana ve zeyilname satırını ayırır', () => {
    expect(contractLineKey(main)).not.toBe(contractLineKey(legacy));
  });

  it('kaydedilmemiş satırda ürün+depo anahtarını korur', () => {
    expect(contractLineKey(line({ ItemId: 7, WarehouseId: 3 }))).toBe('7-3');
  });
});

describe('buildLineDiscountMap', () => {
  it('zeyilname satırının %0 iskontosu ana satırınkini ezmez', () => {
    const items = [main, legacy];
    const map = buildLineDiscountMap(items, [{ Iskonto: PCT }, { Iskonto: 0 }], PCT);
    expect(items.map((i) => map[contractLineKey(i)])).toEqual([PCT, 0]);
  });
});

describe('isBulkDiscountLocked', () => {
  const pricing = collectAddendumLinePricing([
    addendum([
      { ContractDetailId: 20, Iskonto: null },
      { ContractDetailId: 30, Iskonto: 10 },
      { ContractDetailId: 31, Iskonto: 0 },
    ]),
  ]);

  it('yalnızca iskontosu fiyata gömülü eski zeyilname satırını korur', () => {
    expect(isBulkDiscountLocked(main, pricing)).toBe(false);
    expect(isBulkDiscountLocked(legacy, pricing)).toBe(true);
    expect(isBulkDiscountLocked(modern, pricing)).toBe(false);
    expect(isBulkDiscountLocked(line({ DetailId: 31, SourceAddendumId: 45 }), pricing)).toBe(false);
  });

  it('zeyilname bilgisi yüklenemediyse zeyilname satırını korur, ana satırı korumaz', () => {
    const unknown = collectAddendumLinePricing([]);
    expect(isBulkDiscountLocked(modern, unknown)).toBe(true);
    expect(isBulkDiscountLocked(main, unknown)).toBe(false);
  });

  it('onaysız zeyilname ve ADD dışı kalem satırı etkilemez', () => {
    const p = collectAddendumLinePricing([
      addendum([{ ContractDetailId: 10, Iskonto: null }], 'draft'),
      addendum([{ ContractDetailId: 10, Iskonto: null, ChangeType: 'INCREASE' }]),
    ]);
    expect(isBulkDiscountLocked(main, p)).toBe(false);
  });
});

describe('applyBulkDiscount', () => {
  it('sözleşme 18: net fiyatlı zeyilname satırına iskonto ikinci kez uygulanmaz', () => {
    const pricing = collectAddendumLinePricing([addendum([{ ContractDetailId: 20, Iskonto: null }])]);
    const next = applyBulkDiscount({
      items: [main, legacy],
      percent: PCT,
      isLocked: (i) => isBulkDiscountLocked(i, pricing),
      currentDiscount: () => 0,
    });
    expect(lineNetFromGross(89.4, next[contractLineKey(main)])).toBe(37.51);
    expect(lineNetFromGross(37.52, next[contractLineKey(legacy)])).toBe(37.52);
  });
});

describe('solveUniformDiscountForTarget fixedNet', () => {
  it.each(['net', 'grand'] as const)('sabit satır dahil %s hedefini kuruşu kuruşuna tutturur', (kind) => {
    const grossList = [62222.4, 11491.2, 36338.4];
    const fixedNet = 2882.49;
    const target = kind === 'net' ? 50000 : 60000;
    const r = solveUniformDiscountForTarget({ grossList, vatRate: 20, target, kind, fixedNet });
    const b = computePriceBreakdown(
      [
        ...grossList.map((gross, i) => ({ gross, discountPercent: r.lineDiscounts[i] })),
        { gross: fixedNet, discountPercent: 0 },
      ],
      20
    );
    expect(r.lineDiscounts).toHaveLength(3);
    expect(kind === 'net' ? b.discountedTotal : b.grandTotal).toBe(target);
  });

  it('sabit tutarın altındaki hedefi uygulanamaz sayar', () => {
    const r = solveUniformDiscountForTarget({ grossList: [100], vatRate: 0, target: 40, kind: 'net', fixedNet: 50 });
    expect(r.reason).toBe('target_below_fixed');
  });

  it('serbest satır yoksa veya brütü 0 ise iskonto türetmez', () => {
    const base = { vatRate: 0, target: 40, kind: 'net' as const, fixedNet: 50 };
    expect(solveUniformDiscountForTarget({ ...base, grossList: [] }).reason).toBe('no_lines');
    expect(solveUniformDiscountForTarget({ ...base, grossList: [0] }).reason).toBe('gross_zero');
  });

  it('fixedNet verilmezse sonuç değişmez (teklif ekranı)', () => {
    const p = { grossList: [100, 250.5], vatRate: 20, target: 300, kind: 'grand' as const };
    expect(solveUniformDiscountForTarget({ ...p, fixedNet: 0 })).toEqual(solveUniformDiscountForTarget(p));
  });
});
