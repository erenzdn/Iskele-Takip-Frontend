import { Fragment, useState } from 'react';
import { CaretDownIcon, CaretRightIcon } from '@phosphor-icons/react';
import type { BillingPeriod, ContractLineItem, CurrencyCode } from '../../models';
import { getAccrualMonthStatus, resolveBillingLineLabel } from '../../utils/billingPlan';
import { addCalendarDays } from '../../utils/dateInput';
import { formatMoney } from '../../utils/formatters';
import { distributeCents } from '../../utils/lineDiscount';
import { isoToLocalDateKey } from '../../utils/invoiceAmountCalc';

interface ContractMonthlyAccrualProps {
  /** Sözleşme tutarının hesaplandığı plan; ayların toplamı sözleşme tutarına eşittir */
  plan: BillingPeriod[];
  currency: CurrencyCode;
  contractItems: ContractLineItem[];
  /** Bugünün günü (YYYY-MM-DD) */
  todayKey: string;
}

const displayDay = (key: string) => key.split('-').reverse().join('.');

/** Sözleşme tutarının aylara ve ürünlere dağılımı (salt okunur, kapalı başlar). */
export default function ContractMonthlyAccrual({
  plan,
  currency,
  contractItems,
  todayKey,
}: ContractMonthlyAccrualProps) {
  const [open, setOpen] = useState(false);
  const [openMonth, setOpenMonth] = useState<string | null>(null);

  if (plan.length === 0) return null;

  return (
    <div className="mt-3 border-t border-background-border pt-2">
      <button
        type="button"
        className="flex items-center gap-1.5 text-xs font-medium text-text-secondary hover:text-text-primary"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        {open ? <CaretDownIcon size={12} /> : <CaretRightIcon size={12} />}
        Aylık kira dökümü
      </button>

      {open && (
        <>
          <table className="mt-2 w-full text-xs">
            <thead>
              <tr className="text-text-secondary">
                <th className="py-1 text-left font-medium">Dönem</th>
                <th className="py-1 text-right font-medium">Tutar (KDV dahil)</th>
              </tr>
            </thead>
            <tbody>
              {plan.map((period) => {
                const startKey = isoToLocalDateKey(period.periodStart);
                const endExclusiveKey = isoToLocalDateKey(period.periodEnd);
                const lastKey = endExclusiveKey > startKey ? addCalendarDays(endExclusiveKey, -1) : startKey;
                const status = getAccrualMonthStatus(startKey, lastKey, todayKey);
                const expanded = openMonth === period.periodStart;
                const lineNets = distributeCents(period.lines.map((line) => line.net));
                const linesNet = lineNets.reduce((sum, net) => sum + net, 0);
                return (
                  <Fragment key={period.periodStart}>
                    <tr className="border-t border-background-border/60">
                      <td className="py-1">
                        <button
                          type="button"
                          className="flex items-center gap-1.5 hover:text-primary"
                          onClick={() => setOpenMonth(expanded ? null : period.periodStart)}
                          aria-expanded={expanded}
                        >
                          {expanded ? <CaretDownIcon size={12} /> : <CaretRightIcon size={12} />}
                          <span className="tabular-nums">
                            {displayDay(startKey)} – {displayDay(lastKey)}
                          </span>
                          {status !== 'past' && (
                            <span className="rounded border border-sky-500/40 bg-sky-500/15 px-1.5 text-[10px] text-sky-200">
                              {status === 'current' ? 'Devam ediyor' : 'İleri tarih'}
                            </span>
                          )}
                        </button>
                      </td>
                      <td className="py-1 text-right font-medium tabular-nums">
                        {formatMoney(period.accrualNetTotal, currency)}
                      </td>
                    </tr>
                    {expanded && (
                      <>
                        {period.lines.map((line, index) => (
                          <tr key={line.DetailId} className="text-text-secondary">
                            <td className="py-0.5 pl-6">{resolveBillingLineLabel(line, contractItems)}</td>
                            <td className="py-0.5 text-right tabular-nums">{formatMoney(lineNets[index], currency)}</td>
                          </tr>
                        ))}
                        <tr className="text-text-secondary">
                          <td className="py-0.5 pb-2 pl-6">KDV</td>
                          <td className="py-0.5 pb-2 text-right tabular-nums">
                            {formatMoney(period.accrualNetTotal - linesNet, currency)}
                          </td>
                        </tr>
                      </>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          <p className="mt-2 text-[11px] text-text-secondary">
            İlk 30 günlük asgari kira, malzemenin geldiği ayda görünür. Kayıp/hasar bedeli dahildir; gecikme
            bedeli ve depozito dahil değildir.
          </p>
        </>
      )}
    </div>
  );
}
