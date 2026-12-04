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

// Pozycja = ten sam model i długość; każda sztuka ma swój numer (NUMER z nazwy w FireSnow, a gdy brak - kod)
interface EquipmentRow {
  key: string;
  marka: string;
  model: string;
  dlugosc: number;
  free: SkiData[];
  busy: SkiData[];
}

const pieceLabel = (ski: SkiData): string => (ski.NUMER !== undefined ? String(ski.NUMER) : ski.KOD);

const comparePieces = (a: SkiData, b: SkiData): number =>
  (a.NUMER ?? Number.MAX_SAFE_INTEGER) - (b.NUMER ?? Number.MAX_SAFE_INTEGER) || a.KOD.localeCompare(b.KOD);

export const FreeEquipmentView: React.FC<FreeEquipmentViewProps> = ({ refreshToken }) => {
  const [allSkis, setAllSkis] = useState<SkiData[]>([]);
  const [busyCodes, setBusyCodes] = useState<Set<string>>(new Set());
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
        const [skis, busy] = await Promise.all([
          SkiDataService.getAllSkis(),
          ReservationApiClient.loadAll()
        ]);
        if (cancelled) return;
        const codes = new Set(busy.map(r => (r.kod || '').trim()).filter(Boolean));
        logger.info(`Sprzęt: ${skis.length} szt., zajętych kodów: ${codes.size}`);
        setAllSkis(skis);
        setBusyCodes(codes);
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

  const { grouped, freeTotal, pieceTotal } = useMemo(() => {
    const term = filterText.trim().toLowerCase();

    // typ|kategoria -> (marka|model|długość -> pozycja)
    const byGroup = new Map<string, Map<string, EquipmentRow>>();
    for (const ski of allSkis) {
      if (term && !`${ski.MARKA} ${ski.MODEL} ${ski.KOD} ${ski.NUMER ?? ''} ${ski.DLUGOSC}`.toLowerCase().includes(term)) continue;
      const groupKey = `${ski.TYP_SPRZETU}|${ski.KATEGORIA || ''}`;
      const rowKey = `${ski.MARKA}|${ski.MODEL}|${ski.DLUGOSC}`;
      let rows = byGroup.get(groupKey);
      if (!rows) byGroup.set(groupKey, rows = new Map());
      let row = rows.get(rowKey);
      if (!row) rows.set(rowKey, row = { key: rowKey, marka: ski.MARKA, model: ski.MODEL, dlugosc: ski.DLUGOSC, free: [], busy: [] });
      (busyCodes.has((ski.KOD || '').trim()) ? row.busy : row.free).push(ski);
    }

    const sortRows = (a: EquipmentRow, b: EquipmentRow) =>
      a.marka.localeCompare(b.marka, 'pl') || a.model.localeCompare(b.model, 'pl') || a.dlugosc - b.dlugosc;
    const toGroup = (key: string, label: string, rows: EquipmentRow[]) => {
      const sorted = rows
        .filter(r => r.free.length > 0) // widok pokazuje tylko pozycje, z których coś jest wolne
        .map(r => ({ ...r, free: r.free.sort(comparePieces), busy: r.busy.sort(comparePieces) }))
        .sort(sortRows);
      return { key, label, rows: sorted };
    };

    const knownKeys = new Set(GROUPS.map(g => g.key));
    const groups = GROUPS
      .filter(g => byGroup.has(g.key))
      .map(g => toGroup(g.key, g.label, [...byGroup.get(g.key)!.values()]));
    const otherRows = [...byGroup.entries()]
      .filter(([key]) => !knownKeys.has(key))
      .flatMap(([, rows]) => [...rows.values()]);
    if (otherRows.length > 0) groups.push(toGroup('OTHER', '📦 Inne', otherRows));

    const visible = groups.filter(g => g.rows.length > 0);
    let free = 0;
    let total = 0;
    for (const g of visible) {
      for (const r of g.rows) {
        free += r.free.length;
        total += r.free.length + r.busy.length;
      }
    }
    return { grouped: visible, freeTotal: free, pieceTotal: total };
  }, [allSkis, busyCodes, filterText]);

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
          🟢 Wolne sztuki (bez rezerwacji i aktywnego wypożyczenia):{' '}
          <strong className="text-white">{freeTotal}</strong> z {pieceTotal} w pozycjach, z których coś jest wolne
        </p>
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-4">
          <label className="text-white font-bold text-sm uppercase tracking-wider opacity-90">🔍 Szukaj:</label>
          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Wpisz markę, model, długość, numer lub kod..."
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
            <h3 className="text-white font-black uppercase tracking-wider mb-3">{group.label}</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-white">
                <thead>
                  <tr className="text-left text-white/60 uppercase text-xs tracking-wider">
                    <th className="py-2 pr-4">Marka</th>
                    <th className="py-2 pr-4">Model</th>
                    <th className="py-2 pr-4">Długość</th>
                    <th className="py-2 pr-4">Wolne</th>
                    <th className="py-2 pr-4">Numery wolne</th>
                    <th className="py-2">Numery zajęte</th>
                  </tr>
                </thead>
                <tbody>
                  {group.rows.map(row => (
                    <tr key={row.key} className="border-t border-white/5 align-top">
                      <td className="py-1.5 pr-4">{row.marka}</td>
                      <td className="py-1.5 pr-4">{row.model}</td>
                      <td className="py-1.5 pr-4">{row.dlugosc}</td>
                      <td className="py-1.5 pr-4 font-bold whitespace-nowrap">
                        wolne {row.free.length}/{row.free.length + row.busy.length}
                      </td>
                      <td className="py-1.5 pr-4 font-mono text-green-300">{row.free.map(pieceLabel).join(', ')}</td>
                      <td className="py-1.5 font-mono text-red-300">{row.busy.map(pieceLabel).join(', ') || '—'}</td>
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
