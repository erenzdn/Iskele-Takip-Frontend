import { useState, type ReactNode } from 'react';
import { customerService } from '../../services/customerService';
import { inventoryService } from '../../services/inventoryService';
import { toast } from '../../hooks/useToast';
import { invalidateData } from '../../store/dataInvalidationStore';
import { getApiErrorMessage, getUserFacingErrorMessage } from '../../utils/apiError';
import {
  firstValidationError,
  normalizeNumericText,
  normalizeText,
  validateEmail,
  validateName,
  validatePhone,
  validateRequired,
  validateTaxNumber,
} from '../../utils/validation';

const label = 'block text-[11px] text-text-secondary mb-0.5';
const input = 'input w-full text-sm py-1.5 px-2';

interface QuickPanelProps {
  onCancel: () => void;
  onCreated: (id: number) => void | Promise<void>;
}

function Panel({
  title,
  saving,
  error,
  onCancel,
  onSave,
  children,
}: {
  title: string;
  saving: boolean;
  error: string | null;
  onCancel: () => void;
  onSave: () => void;
  children: ReactNode;
}) {
  return (
    <div className="col-span-full rounded border border-background-border bg-background-surface p-3">
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      <div className="grid gap-2 sm:grid-cols-2">{children}</div>
      {error && (
        <p role="alert" className="mt-2 whitespace-pre-wrap text-sm text-red-400">
          {error}
        </p>
      )}
      <div className="mt-3 flex justify-end gap-1.5">
        <button type="button" className="btn-secondary py-1 px-3 text-sm" onClick={onCancel} disabled={saving}>
          Vazgeç
        </button>
        <button type="button" className="btn-primary py-1 px-3 text-sm" onClick={onSave} disabled={saving}>
          {saving ? 'Kaydediliyor…' : 'Ekle ve seç'}
        </button>
      </div>
    </div>
  );
}

/** Fatura ekranından çıkmadan yeni tedarikçi (cari) açar */
export function QuickSupplierPanel({ onCancel, onCreated }: QuickPanelProps) {
  const [name, setName] = useState('');
  const [taxId, setTaxId] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const invalid = firstValidationError([
      validateName(name, 'Ad / ünvan', true),
      validateTaxNumber(taxId, 'Vergi no'),
      validatePhone(phone, 'Telefon'),
      validateEmail(email, 'E-posta'),
    ]);
    setError(invalid);
    if (invalid) return;
    try {
      setSaving(true);
      const created = await customerService.createAsync({
        Name: normalizeText(name),
        TaxId: normalizeNumericText(taxId) || undefined,
        PhoneNumber: normalizeNumericText(phone) || undefined,
        Email: normalizeText(email) || undefined,
        Address: normalizeText(address) || undefined,
      });
      invalidateData('customers');
      toast.success('Tedarikçi eklendi.');
      await onCreated(created.CustomerId);
    } catch (err) {
      setError(getUserFacingErrorMessage(err, 'Tedarikçi kaydedilemedi.'));
      setSaving(false);
    }
  };

  return (
    <Panel title="Yeni tedarikçi" saving={saving} error={error} onCancel={onCancel} onSave={() => void save()}>
      <label className="sm:col-span-2">
        <span className={label}>Ad / ünvan *</span>
        <input autoFocus className={input} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        <span className={label}>Vergi no</span>
        <input
          className={input}
          inputMode="numeric"
          value={taxId}
          onChange={(e) => setTaxId(e.target.value.replace(/\D/g, '').slice(0, 11))}
        />
      </label>
      <label>
        <span className={label}>Telefon</span>
        <input className={input} value={phone} onChange={(e) => setPhone(e.target.value)} />
      </label>
      <label>
        <span className={label}>E-posta</span>
        <input type="email" className={input} value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label>
        <span className={label}>Adres</span>
        <input className={input} value={address} onChange={(e) => setAddress(e.target.value)} />
      </label>
    </Panel>
  );
}

/** Fatura ekranından çıkmadan yeni ürün kartı açar; stoğu faturanın kendisi ekler */
export function QuickItemPanel({ onCancel, onCreated }: QuickPanelProps) {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const invalid = firstValidationError([validateRequired(name, 'Ürün adı')]);
    setError(invalid);
    if (invalid) return;
    try {
      setSaving(true);
      const created = await inventoryService.createAsync({
        ItemName: normalizeText(name),
        ItemCode: normalizeText(code) || undefined,
        TotalStock: 0,
        OnRent: 0,
      });
      invalidateData('inventory');
      toast.success('Ürün eklendi.');
      await onCreated(created.ItemId);
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Ürün kaydedilemedi.');
      setSaving(false);
    }
  };

  return (
    <Panel title="Yeni ürün" saving={saving} error={error} onCancel={onCancel} onSave={() => void save()}>
      <label>
        <span className={label}>Ürün adı *</span>
        <input autoFocus className={input} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        <span className={label}>Ürün kodu</span>
        <input className={input} maxLength={50} value={code} onChange={(e) => setCode(e.target.value)} />
      </label>
      <p className="text-[11px] text-text-secondary sm:col-span-2">
        Ürün sıfır stokla açılır; miktarı bu fatura ekler. Fiyat ve kategoriyi sonra malzeme kartından girebilirsiniz.
      </p>
    </Panel>
  );
}
