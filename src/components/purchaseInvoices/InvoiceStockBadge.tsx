import type { PurchaseInvoice } from '../../models';
import { invoiceAffectsStock } from '../../utils/purchaseInvoice';

/** Faturanın stok girişi yapıp yapmadığını gösterir */
export default function InvoiceStockBadge({ invoice }: { invoice: PurchaseInvoice }) {
  const inStock = invoiceAffectsStock(invoice);
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
        inStock ? 'bg-emerald-500/15 text-emerald-400' : 'bg-background-hover text-text-secondary'
      }`}
      title={inStock ? 'Miktar, seçili deponun stoğuna eklendi' : 'Ürün veya depo seçilmediği için stok girişi yapılmadı'}
    >
      {inStock ? 'Stoğa işlendi' : 'Stok girişi yok'}
    </span>
  );
}
