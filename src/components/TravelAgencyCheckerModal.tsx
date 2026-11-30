// src/components/TravelAgencyCheckerModal.tsx: Modal porównujący listę uczestników biura podróży (xlsx/xlsm)
// z klientami z aktualnymi rezerwacjami i wypożyczeniami w FireSnow

import React, { useState } from 'react';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';
import { ReservationApiClient } from '../services/reservationApiClient';
import {
  matchParticipantsToReservations,
  parseParticipantsFromWorkbook,
  type TravelAgencyResult
} from '../utils/travelAgencyMatcher';
import { createLogger } from '../utils/logger';

const logger = createLogger('TravelAgencyCheckerModal');

interface TravelAgencyCheckerModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const TravelAgencyCheckerModal: React.FC<TravelAgencyCheckerModalProps> = ({ isOpen, onClose }) => {
  const [fileName, setFileName] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TravelAgencyResult | null>(null);

  const handleFile = async (file: File) => {
    setFileName(file.name);
    setIsLoading(true);
    setError(null);
    setResult(null);

    try {
      const participants = parseParticipantsFromWorkbook(new Uint8Array(await file.arrayBuffer()));
      if (participants.length === 0) {
        throw new Error('Kolumna "Uczestnik" jest pusta');
      }

      // Świeże dane - sprawdzamy stan na teraz
      ReservationApiClient.clearCache();
      const reservations = await ReservationApiClient.loadAll();

      setResult(matchParticipantsToReservations(participants, reservations));
    } catch (err) {
      logger.error('Błąd porównywania listy biura podróży:', err);
      setError(err instanceof Error ? err.message : 'Nie udało się odczytać pliku');
    } finally {
      setIsLoading(false);
    }
  };

  const clientsCount = result ? new Set(result.matches.map(m => m.client)).size : 0;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Klienci biura podróży"
      description="Wybierz plik z listą uczestników (kolumna „Uczestnik”) - sprawdzimy kto ma rezerwację lub wypożyczenie sprzętu"
      className="max-w-[95vw] w-full max-h-[95vh] overflow-y-auto bg-brand-dark/50 backdrop-blur-sm border-white/10"
      footer={<Button variant="outline" onClick={onClose}>Zamknij</Button>}
    >
      <div className="space-y-6">
        <div>
          <label className="inline-flex items-center gap-3 cursor-pointer">
            <span className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold">
              📂 Wybierz plik z listą klientów
            </span>
            <input
              type="file"
              accept=".xlsx,.xlsm"
              className="hidden"
              onChange={e => {
                const file = e.target.files?.[0];
                if (file) void handleFile(file);
                e.target.value = ''; // pozwala wybrać ten sam plik ponownie
              }}
            />
            <span className="text-sm text-white/70">{fileName ?? 'Nie wybrano pliku (.xlsx / .xlsm)'}</span>
          </label>
        </div>

        {isLoading && <p className="text-white/70">Analizuję…</p>}

        {error && (
          <div className="p-4 bg-red-500/20 border border-red-400/30 rounded-lg text-red-300">{error}</div>
        )}

        {result && (
          <div className="space-y-4">
            <div className="p-4 bg-brand-dark/40 rounded-[20px] border border-white/10 text-white/90">
              Uczestników na liście: <b>{result.checkedParticipants}</b> · wypożycza sprzęt:{' '}
              <b className="text-green-400">{clientsCount}</b>
            </div>

            {result.matches.length === 0 ? (
              <div className="p-8 text-center bg-brand-dark/40 rounded-[20px] border border-white/10">
                <p className="text-white/70">Nikt z listy nie ma aktualnej rezerwacji ani wypożyczenia.</p>
              </div>
            ) : (
              result.matches.map(m => (
                <div
                  key={`${m.participant}|${m.client}`}
                  className="p-4 bg-brand-dark/40 rounded-[20px] border border-white/10 shadow-lg shadow-black/20"
                >
                  <div className="font-semibold text-lg text-white">{m.participant}</div>
                  <div className="text-sm text-white/60 mb-2">w FireSnow: {m.client}</div>
                  <ul className="space-y-1 text-sm text-white/90">
                    {m.reservations.map((r, i) => (
                      <li key={`${r.numer}-${r.kod}-${i}`}>
                        <span className="text-white/60">
                          {r.source === 'rental' ? 'wypożyczenie' : 'rezerwacja'} {r.numer} · {r.od} – {r.do}
                        </span>{' '}
                        {r.sprzet}
                      </li>
                    ))}
                  </ul>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </Modal>
  );
};
