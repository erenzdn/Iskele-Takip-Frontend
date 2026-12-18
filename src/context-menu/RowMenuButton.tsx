import type { MouseEvent } from 'react';
import { DotsThreeVerticalIcon } from '@phosphor-icons/react';

/** Sağ tık menüsünü düğmenin altında açar (fare kullanmayanlar ve sağ tıkı bilmeyenler için) */
export function RowMenuButton({ onClick, label }: { onClick: (event: MouseEvent<HTMLElement>) => void; label: string }) {
  return (
    <button
      type="button"
      className="p-1 rounded hover:bg-background-secondary text-text-secondary hover:text-text-primary"
      onClick={onClick}
      title="Tüm işlemler (sağ tık ile de açılır)"
      aria-label={label}
      aria-haspopup="menu"
    >
      <DotsThreeVerticalIcon size={16} weight="bold" />
    </button>
  );
}

/** Sağ tıkta imleç konumu; düğmeyle açılınca düğmenin sol altı */
export function menuPosition(event: MouseEvent<HTMLElement>): { x: number; y: number } {
  if (event.type === 'click') {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: rect.left, y: rect.bottom + 2 };
  }
  return { x: event.clientX, y: event.clientY };
}
