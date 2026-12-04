// src/components/FreeEquipmentView.tsx: Widok sprzętu, który aktualnie nie ma żadnych rezerwacji ani aktywnych wypożyczeń

import React, { useEffect, useMemo, useState } from 'react';
import { SkiDataService } from '../services/skiDataService';
import { ReservationApiClient } from '../services/reservationApiClient';
import type { SkiData } from '../types/ski.types';
import { createLogger } from '../utils/logger';

const logger = createLogger('FreeEquipmentView');

interface FreeEquipmentViewProps {
  // Zmiana wartości wymusza ponowne pobranie danych (przycisk "Odśwież FireSnow" w ReservationsView)
  refreshToken: number;
}

interface EquipmentGroup {
  key: string;
  label: string;
}

// Kolejność i etykiety grup sprzętu
const GROUPS: EquipmentGroup[] = [
  { key: 'NARTY|VIP', label: '🎿 Narty VIP' },
  { key: 'NARTY|TOP', label: '🎿 Narty TOP' },
  { key: 'NARTY|JUNIOR', label: '👶 Narty JUNIOR' },
  { key: 'NARTY|DOROSLE', label: '🎿 Narty dorosłe' },
  { key: 'NARTY|', label: '🎿 Narty (bez kategorii)' },
  { key: 'BUTY|DOROSLE', label: '🥾 Buty dorosłe' },
  { key: 'BUTY|JUNIOR', label: '👶 Buty JUNIOR' },
  { key: 'BUTY|', label: '🥾 Buty (bez kategorii)' },
  { key: 'DESKI|', label: '🏂 Deski' },
  { key: 'BUTY_SNOWBOARD|', label: '👢 Buty SB' },
];

export const FreeEquipmentView: React.FC<FreeEquipmentViewProps> = ({ refreshToken }) => {
  const [freeSkis, setFreeSkis] = useState<SkiData[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filterText, setFilterText] = useState('');

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setIsLoading(true);
      setError(null);
      try {
        // Rezerwacje + aktywne (niezwrócone) wypożyczenia; zwrócone wypożyczenia nie blokują sprzętu
        const [allSkis, busy] = await Promise.all([
          SkiDataService.getAllSkis(),
          ReservationApiClient.loadAll()
        ]);
        if (cancelled) return;
        const busyCodes = new Set(busy.map(r => (r.kod || '').trim()).filter(Boolean));
        const free = allSkis.filter(ski => !busyCodes.has((ski.KOD || '').trim()));
        logger.info(`Wolny sprzęt: ${free.length}/${allSkis.length} (zajętych kodów: ${busyCodes.size})`);
        setTotalCount(allSkis.length);
        setFreeSkis(free);
      } catch (err) {
        logger.error('Błąd wczytywania wolnego sprzętu:', err);
        if (!cancelled) setError('Nie udało się wczytać sprzętu. Sprawdź połączenie z serwerem.');
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [refreshToken]);

  const grouped = useMemo(() => {
    const term = filterText.trim().toLowerCase();

    const byKey = new Map<string, SkiData[]>();
    for (const ski of freeSkis) {
      if (term && !`${ski.MARKA} ${ski.MODEL} ${ski.KOD} ${ski.DLUGOSC}`.toLowerCase().includes(term)) continue;
      const key = `${ski.TYP_SPRZETU}|${ski.KATEGORIA || ''}`;
      const list = byKey.get(key);
      if (list) list.push(ski); else byKey.set(key, [ski]);
    }
    const sortFn = (a: SkiData, b: SkiData) =>
      a.MARKA.localeCompare(b.MARKA, 'pl') || a.MODEL.localeCompare(b.MODEL, 'pl') || a.DLUGOSC - b.DLUGOSC;

    const known = GROUPS
      .filter(g => byKey.has(g.key))
      .map(g => ({ ...g, items: byKey.get(g.key)!.sort(sortFn) }));
    const knownKeys = new Set(GROUPS.map(g => g.key));
    const other = [...byKey.entries()]
      .filter(([key]) => !knownKeys.has(key))
      .flatMap(([, items]) => items)
      .sort(sortFn);
    return other.length > 0 ? [...known, { key: 'OTHER', label: '📦 Inne', items: other }] : known;
  }, [freeSkis, filterText]);

  const shownCount = grouped.reduce((sum, g) => sum + g.items.length, 0);

  if (isLoading) {
    return <div className="text-center text-white text-xl py-20">Ładowanie sprzętu...</div>;
  }

  if (error) {
    return (
      <div className="bg-red-600/30 border border-red-500 rounded-lg p-4 text-red-200 font-medium">
        ⚠️ {error}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="bg-black/20 rounded-xl border border-white/10 shadow-lg backdrop-blur-md p-4 lg:p-6 space-y-3">
        <p className="text-white/70 text-sm lg:text-base">
          🟢 Sprzęt bez żadnej rezerwacji i aktywnego wypożyczenia:{' '}
          <strong className="text-white">{freeSkis.length}</strong> z {totalCount}
          {filterText && ` (wyświetlono: ${shownCount})`}
        </p>
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-4">
          <label className="text-white font-bold text-sm uppercase tracking-wider opacity-90">🔍 Szukaj:</label>
          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Wpisz markę, model, długość lub kod..."
            className="flex-1 px-4 py-2 bg-primary text-white placeholder-white/30 rounded-lg border border-white/10 focus:outline-none focus:border-blue-400 shadow-sm"
          />
          {filterText && (
            <button
              onClick={() => setFilterText('')}
              className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg font-bold uppercase tracking-wider transition-all shadow-sm border border-white/10"
            >
              Wyczyść
            </button>
          )}
        </div>
      </div>

      {grouped.length === 0 ? (
        <div className="bg-black/20 rounded-xl border border-white/10 shadow-lg backdrop-blur-md p-12 text-center text-white/70">
          Brak wolnego sprzętu.
        </div>
      ) : (
        grouped.map(group => (
          <div key={group.key} className="bg-black/20 rounded-xl border border-white/10 shadow-lg backdrop-blur-md p-4 lg:p-6">
            <h3 className="text-white font-black uppercase tracking-wider mb-3">
              {group.label} <span className="text-white/60 font-bold">({group.items.length})</span>
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-white">
                <thead>
                  <tr className="text-left text-white/60 uppercase text-xs tracking-wider">
                    <th className="py-2 pr-4">Marka</th>
                    <th className="py-2 pr-4">Model</th>
                    <th className="py-2 pr-4">Długość</th>
                    <th className="py-2">Kod</th>
                  </tr>
                </thead>
                <tbody>
                  {group.items.map(ski => (
                    <tr key={ski.ID} className="border-t border-white/5">
                      <td className="py-1.5 pr-4">{ski.MARKA}</td>
                      <td className="py-1.5 pr-4">{ski.MODEL}</td>
                      <td className="py-1.5 pr-4">{ski.DLUGOSC}</td>
                      <td className="py-1.5 font-mono">{ski.KOD}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))
      )}
    </div>
  );
};
