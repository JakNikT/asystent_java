// src/components/ConflictAlertBar.tsx: Czerwony pasek na górze ekranu o nowych konfliktach w kalendarzu sprzętu

import React from 'react';
import type { KeyedConflict } from '../utils/conflictBaseline';

/** Wysokość paska w px - widoki pełnoekranowe przesuwamy o tyle w dół, żeby ich nagłówki nie były zasłonięte */
export const CONFLICT_ALERT_BAR_HEIGHT = 40;

interface ConflictAlertBarProps {
  newConflicts: KeyedConflict[];
  onOpen: () => void;
}

export const ConflictAlertBar: React.FC<ConflictAlertBarProps> = ({ newConflicts, onOpen }) => {
  if (newConflicts.length === 0) return null;

  const first = newConflicts[0]!;
  const preview = `${first.sprzet}: ${first.conflict.rezerwacja1.klient || '?'} ↔ ${first.conflict.rezerwacja2.klient || '?'}`;
  const label = newConflicts.length === 1 ? 'Nowy konflikt' : `Nowe konflikty: ${newConflicts.length}`;

  return (
    <div
      role="alert"
      style={{ height: CONFLICT_ALERT_BAR_HEIGHT }}
      className="fixed top-0 inset-x-0 z-[60] flex items-center justify-between gap-3 px-4 bg-red-600 text-white text-sm shadow-lg shadow-black/40"
    >
      <span className="truncate">
        🚨 <strong>{label}</strong> w kalendarzu sprzętu
        <span className="hidden md:inline text-white/85"> · {preview}{newConflicts.length > 1 ? ' …' : ''}</span>
      </span>
      <button
        onClick={onOpen}
        className="shrink-0 px-3 py-1 rounded-md bg-white/20 hover:bg-white/30 font-bold uppercase tracking-wider text-xs transition-colors"
      >
        Sprawdź konflikty
      </button>
    </div>
  );
};
