import { useEffect, useMemo, useState } from 'react';
import { ReservationApiClient } from '../services/reservationApiClient';
import type { ReturnedEquipment, ReturnedEquipmentCategory } from '../types/reservation.types';

// Daty z FireSnow są już w czasie lokalnym wypożyczalni.
const formatDateTime = (value: string) =>
  `${value.slice(8, 10)}.${value.slice(5, 7)}.${value.slice(0, 4)}, ${value.slice(11, 16)}`;

type LoadState =
  | { status: 'loading' | 'error' }
  | { status: 'ready'; items: ReturnedEquipment[] };

export type ReturnedEquipmentFilter = 'all' | ReturnedEquipmentCategory;

const filters: ReadonlyArray<{ value: ReturnedEquipmentFilter; label: string }> = [
  { value: 'all', label: 'Wszystko' },
  { value: 'narty', label: 'Narty' },
  { value: 'deski', label: 'Deski' },
  { value: 'buty', label: 'Buty' },
];

interface Props {
  date: string;
  filter: ReturnedEquipmentFilter;
  onFilterChange: (filter: ReturnedEquipmentFilter) => void;
  sortByReturnTime: boolean;
  onSortByReturnTimeChange: (enabled: boolean) => void;
}

export function ReturnedEquipmentList({ date, filter, onFilterChange, sortByReturnTime, onSortByReturnTimeChange }: Props) {
  const [state, setState] = useState<LoadState>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    ReservationApiClient.loadReturnedEquipment(date, signal).then(
      items => {
        if (!signal.aborted) setState({ status: 'ready', items });
      },
      () => {
        if (!signal.aborted) setState({ status: 'error' });
      },
    );
    return () => controller.abort();
  }, [date]);

  const { due, returned } = useMemo(() => {
    const due: ReturnedEquipment[] = [];
    const returned: ReturnedEquipment[] = [];
    if (state.status === 'ready') {
      for (const item of state.items) {
        if (filter !== 'all' && item.kategoria !== filter) continue;
        (item.oczekuje_na_zwrot ? due : returned).push(item);
      }
    }
    due.sort((a, b) => a.zwrot < b.zwrot ? -1 : a.zwrot > b.zwrot ? 1 : 0);
    if (sortByReturnTime) returned.sort((a, b) => a.zwrot < b.zwrot ? 1 : a.zwrot > b.zwrot ? -1 : 0);
    return { due, returned };
  }, [state, filter, sortByReturnTime]);

  return (
    <section aria-labelledby="returned-equipment-heading" className="rounded-xl bg-black/30 border border-white/10 p-4 text-white">
      <h3 id="returned-equipment-heading" className="text-xl font-bold mb-3">Zwrócony sprzęt i najbliższe rezerwacje</h3>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div role="group" aria-label="Rodzaj sprzętu" className="flex flex-wrap gap-2">
          {filters.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => onFilterChange(value)}
              className={`rounded-lg px-4 py-2 text-sm font-semibold border border-white/20 ${
                filter === value ? 'bg-white text-primary' : 'bg-[#0f2744]/90 text-white hover:bg-[#0f2744]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="flex flex-wrap items-center gap-2 text-sm font-semibold">
          Sortuj zwrócone według
          <select
            value={sortByReturnTime ? 'return-time' : 'reservation'}
            onChange={event => onSortByReturnTimeChange(event.target.value === 'return-time')}
            className="max-w-full rounded-lg px-3 py-2 bg-[#0f2744] border border-white/20"
          >
            <option value="reservation">Najbliższej rezerwacji</option>
            <option value="return-time">Godziny zwrotu (od najnowszej)</option>
          </select>
        </label>
      </div>
      {state.status === 'ready' ? (
        due.length === 0 && returned.length === 0 ? (
          <p role="status">
            {state.items.length === 0
              ? 'Brak planowanych lub wykonanych zwrotów tego dnia.'
              : 'Brak planowanych lub wykonanych zwrotów tego rodzaju sprzętu.'}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table aria-labelledby="returned-equipment-heading" className="w-full text-left text-sm">
              <thead className="bg-[#0f2744]/90">
                <tr>
                  <th scope="col" className="p-3">Sprzęt</th>
                  <th scope="col" aria-sort={due.length === 0 && sortByReturnTime ? 'descending' : undefined} className="p-3">Godzina zwrotu</th>
                  <th scope="col" aria-sort={due.length === 0 && !sortByReturnTime ? 'ascending' : undefined} className="p-3">Najbliższa rezerwacja (od – do)</th>
                </tr>
              </thead>
              <ReturnRows items={due} label="Do zwrotu w wybranym dniu" planned />
              <ReturnRows items={returned} label="Zwrócony sprzęt" />
            </table>
          </div>
        )
      ) : state.status === 'loading' ? (
        <p role="status">Pobieranie zwrotów sprzętu…</p>
      ) : (
        <p role="alert" className="text-red-200">Nie udało się pobrać zwrotów sprzętu. Użyj przycisku „Odśwież”.</p>
      )}
    </section>
  );
}

function ReturnRows({ items, label, planned = false }: { items: ReturnedEquipment[]; label: string; planned?: boolean }) {
  if (items.length === 0) return null;

  return (
    <tbody aria-label={label}>
      <tr className={planned ? 'bg-orange-500/25 text-orange-100' : 'bg-[#0f2744]/60'}>
        <th scope="rowgroup" colSpan={3} className="p-3 font-bold">{label}</th>
      </tr>
      {items.map(item => {
        const next = item.nastepna_rezerwacja;
        return (
          <tr key={item.obiekt_id} className="border-t border-white/10 align-top">
            <th scope="row" className="p-3 font-medium">
              {item.sprzet || item.kod || `Sprzęt #${item.obiekt_id}`}
              {item.sprzet && item.kod && <span className="block text-white/70">{item.kod}</span>}
            </th>
            <td className="p-3">{planned ? 'Planowo ' : ''}{item.zwrot.slice(11, 16)}</td>
            <td className="p-3">
              {next ? (
                <>
                  <span className="block font-semibold text-yellow-200">{formatDateTime(next.od)}</span>
                  {next.do && <span className="block text-white/70">do {formatDateTime(next.do)}</span>}
                </>
              ) : <span className="text-white/70">Brak kolejnej rezerwacji</span>}
            </td>
          </tr>
        );
      })}
    </tbody>
  );
}
