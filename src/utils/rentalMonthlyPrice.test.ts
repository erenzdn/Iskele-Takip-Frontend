import { describe, expect, it } from 'vitest';
import { rentalDailyUnitPrice, rentalMonthlyFromDaily, rentalMonthlyUnitPrice, roundMoney } from './lineDiscount';

/** Sunucudaki NUMERIC(18,4) kırpması */
const stored = (value: number) => Number(value.toFixed(4));

describe('kiralama aylık fiyatı', () => {
  it('kayıtlı günlük fiyattan aylık fiyat kuruşu kuruşuna geri gelir', () => {
    for (let cents = 1; cents <= 300000; cents += 7) {
      expect(rentalMonthlyFromDaily(stored(cents / 100 / 30))).toBe(cents / 100);
    }
  });

  it('100 adet × 100 TL × 30 gün = 10.000,00 (9.999,90 değil)', () => {
    const daily = rentalDailyUnitPrice({ UnitPriceSnapshot: 3.3333, MonthlyPriceOverride: null });
    expect(roundMoney(daily * 100 * 30)).toBe(10000);
  });

  it('elle girilen fiyat > kayıtlı override > günlük fiyat', () => {
    const line = { UnitPriceSnapshot: 3.3333, MonthlyPriceOverride: 90.125, OverrideMonthlyPrice: 80 };
    expect(rentalMonthlyUnitPrice(line)).toBe(80);
    expect(rentalMonthlyUnitPrice({ ...line, OverrideMonthlyPrice: null })).toBe(90.125);
    expect(rentalMonthlyUnitPrice({ UnitPriceSnapshot: 3.3333 })).toBe(100);
  });

  it('sıfır fiyat geçerlidir, boş fiyat 0 sayılır', () => {
    expect(rentalMonthlyUnitPrice({ UnitPriceSnapshot: 5, MonthlyPriceOverride: 0 })).toBe(0);
    expect(rentalMonthlyFromDaily(undefined)).toBe(0);
  });
});
