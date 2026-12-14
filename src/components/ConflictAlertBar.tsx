// src/components/ConflictAlertBar.tsx: Czerwony pasek na górze ekranu o nowych konfliktach w kalendarzu sprzętu

import React from 'react';
import type { KeyedConflict } from '../utils/conflictBaseline';

/** Wysokość paska w px - widoki pełnoekranowe przesuwamy o tyle w dół, żeby ich nagłówki nie były zasłonięte */
export const CONFLICT_ALERT_BAR_HEIGHT = 40;

interface ConflictAlertBarProps {
  newConflicts: KeyedConflict[];
  /** Pracownik: otwiera okno konfliktów; wylogowany: otwiera logowanie (pasek nie pokazuje wtedy żadnych szczegółów) */
  isEmployee: boolean;
  onOpen: () => void;
}

export const ConflictAlertBar: React.FC<ConflictAlertBarProps> = ({ newConflicts, isEmployee, onOpen }) => {
  if (newConflicts.length === 0) return null;

  const label = newConflicts.length === 1 ? 'Nowy konflikt' : `Nowe konflikty: ${newConflicts.length}`;
  const first = newConflicts[0]!;
  // Tuż po zalogowaniu pasek chwilę pokazuje jeszcze dane sprzed logowania (bez nazwisk) - wtedy tylko sprzęt
  const { klient: client1 } = first.conflict.rezerwacja1;
  const { klient: client2 } = first.conflict.rezerwacja2;
  const preview = client1 || client2 ? `${first.sprzet}: ${client1 || '?'} ↔ ${client2 || '?'}` : first.sprzet;

  return (
    <div
      role="alert"
      style={{ height: CONFLICT_ALERT_BAR_HEIGHT }}
      className="fixed top-0 inset-x-0 z-[60] flex items-center justify-between gap-3 px-4 bg-red-600 text-white text-sm shadow-lg shadow-black/40"
    >
      <span className="truncate">
        🚨 <strong>{label}</strong> w kalendarzu sprzętu
        {isEmployee ? (
          <span className="hidden md:inline text-white/85"> · {preview}{newConflicts.length > 1 ? ' …' : ''}</span>
        ) : (
          <span className="hidden md:inline text-white/85"> · zaloguj się jako pracownik, aby je sprawdzić</span>
        )}
      </span>
      <button
        onClick={onOpen}
        className="shrink-0 px-3 py-1 rounded-md bg-white/20 hover:bg-white/30 font-bold uppercase tracking-wider text-xs transition-colors"
      >
        {isEmployee ? 'Sprawdź konflikty' : 'Zaloguj się'}
      </button>
    </div>
  );
};
