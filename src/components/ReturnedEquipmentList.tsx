import { useEffect, useState } from 'react';
import { ReservationApiClient } from '../services/reservationApiClient';
import type { ReturnedEquipment } from '../types/reservation.types';

// Daty z FireSnow są już w czasie lokalnym wypożyczalni.
const formatDateTime = (value: string) =>
  `${value.slice(8, 10)}.${value.slice(5, 7)}.${value.slice(0, 4)}, ${value.slice(11, 16)}`;

type LoadState =
  | { status: 'loading' | 'error' }
  | { status: 'ready'; items: ReturnedEquipment[] };

export function ReturnedEquipmentList({ date }: { date: string }) {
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

  return (
    <section aria-labelledby="returned-equipment-heading" className="rounded-xl bg-black/30 border border-white/10 p-4 text-white">
      <h3 id="returned-equipment-heading" className="text-xl font-bold mb-3">Zwrócony sprzęt i najbliższe rezerwacje</h3>
      {state.status === 'ready' ? (
        state.items.length === 0 ? (
          <p role="status">Tego dnia nie odnotowano zwrotów sprzętu.</p>
        ) : (
          <div className="overflow-x-auto">
            <table aria-labelledby="returned-equipment-heading" className="w-full text-left text-sm">
              <thead className="bg-[#0f2744]/90">
                <tr>
                  <th scope="col" className="p-3">Sprzęt</th>
                  <th scope="col" className="p-3">Godzina zwrotu</th>
                  <th scope="col" className="p-3">Najbliższa rezerwacja (od – do)</th>
                </tr>
              </thead>
              <tbody>
                {state.items.map(item => {
                  const next = item.nastepna_rezerwacja;
                  return (
                    <tr key={item.obiekt_id} className="border-t border-white/10 align-top">
                      <th scope="row" className="p-3 font-medium">
                        {item.sprzet || item.kod || `Sprzęt #${item.obiekt_id}`}
                        {item.sprzet && item.kod && <span className="block text-white/70">{item.kod}</span>}
                      </th>
                      <td className="p-3">{item.zwrot.slice(11, 16)}</td>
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
            </table>
          </div>
        )
      ) : state.status === 'loading' ? (
        <p role="status">Pobieranie zwróconego sprzętu…</p>
      ) : (
        <p role="alert" className="text-red-200">Nie udało się pobrać zwróconego sprzętu. Użyj przycisku „Odśwież”.</p>
      )}
    </section>
  );
}
