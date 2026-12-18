import {
  formatInvoiceMoney,
  type InvoiceTotals,
  type PurchaseInvoiceCurrency,
} from '../../utils/purchaseInvoice';

/** Fatura tutar özeti: brüt → iskonto → KDV → genel toplam */
export default function InvoiceTotalsCard({
  totals,
  currency,
  discountRate,
  vatRate,
  exchangeRate,
}: {
  totals: InvoiceTotals;
  currency: PurchaseInvoiceCurrency;
  discountRate: number;
  vatRate: number;
  exchangeRate?: number | null;
}) {
  const money = (amount: number) => formatInvoiceMoney(amount, currency);
  const row = 'flex items-baseline justify-between gap-4';
  return (
    <dl className="space-y-1.5 text-sm tabular-nums">
      {totals.discountAmount > 0 && (
        <>
          <div className={row}>
            <dt className="text-text-secondary">Brüt tutar</dt>
            <dd>{money(totals.gross)}</dd>
          </div>
          <div className={row}>
            <dt className="text-text-secondary">İskonto (%{discountRate.toLocaleString('tr-TR')})</dt>
            <dd>−{money(totals.discountAmount)}</dd>
          </div>
        </>
      )}
      <div className={row}>
        <dt className="text-text-secondary">Ara toplam</dt>
        <dd>{money(totals.subtotal)}</dd>
      </div>
      <div className={row}>
        <dt className="text-text-secondary">KDV (%{vatRate.toLocaleString('tr-TR')})</dt>
        <dd>{money(totals.vatAmount)}</dd>
      </div>
      <div className={`${row} border-t border-background-border pt-2`}>
        <dt className="font-semibold">Genel toplam</dt>
        <dd className="text-xl font-semibold">{money(totals.total)}</dd>
      </div>
      {currency === 'EUR' && exchangeRate ? (
        <div className={`${row} text-xs text-text-secondary`}>
          <dt>TL karşılığı (kur {exchangeRate.toLocaleString('tr-TR', { maximumFractionDigits: 4 })})</dt>
          <dd>{formatInvoiceMoney(totals.total * exchangeRate, 'TL')}</dd>
        </div>
      ) : null}
    </dl>
  );
}
