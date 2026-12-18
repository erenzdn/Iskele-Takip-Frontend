import type { ReactNode } from 'react';

/** Sayılı filtre çipi */
export default function FilterChip({
  active,
  onClick,
  count,
  tone = 'default',
  title,
  children,
}: {
  active: boolean;
  onClick: () => void;
  count?: number;
  tone?: 'default' | 'warn';
  title?: string;
  children: ReactNode;
}) {
  const base = 'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors';
  const cls = active
    ? tone === 'warn'
      ? 'border-amber-400/60 bg-amber-500/20 text-amber-200'
      : 'border-accent/60 bg-accent/20 text-accent'
    : 'border-background-border text-text-secondary hover:bg-background-hover hover:text-text-primary';
  return (
    <button type="button" className={`${base} ${cls}`} onClick={onClick} title={title} aria-pressed={active}>
      {children}
      {count != null && count > 0 && (
        <span
          className={`min-w-[18px] rounded-full px-1 text-[10px] font-semibold text-center ${
            tone === 'warn' ? 'bg-amber-500/30 text-amber-200' : 'bg-background-hover text-text-primary'
          }`}
        >
          {count}
        </span>
      )}
    </button>
  );
}
