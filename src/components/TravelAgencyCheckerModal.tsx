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
import { buildPrintHtml } from '../utils/travelAgencyPrint';
import { printHtml } from '../utils/printHtml';

const logger = createLogger('TravelAgencyCheckerModal');

interface TravelAgencyCheckerModalProps {
  isOpen: boolean;
  onClose: () => void;
}

// Wynik jednego pliku: albo porównanie, albo błąd odczytu
interface FileEntry {
  fileName: string;
  result?: TravelAgencyResult;
  error?: string;
}

export const TravelAgencyCheckerModal: React.FC<TravelAgencyCheckerModalProps> = ({ isOpen, onClose }) => {
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFiles = async (files: File[]) => {
    setIsLoading(true);
    setError(null);
    setEntries([]);

    try {
      // Świeże dane - sprawdzamy stan na teraz (jedno pobranie dla wszystkich plików)
      ReservationApiClient.clearCache();
      const reservations = await ReservationApiClient.loadAll();

      const next: FileEntry[] = [];
      for (const file of files) {
        try {
          const participants = parseParticipantsFromWorkbook(new Uint8Array(await file.arrayBuffer()));
          if (participants.length === 0) {
            throw new Error('Kolumny "name" i "surname" są puste');
          }
          next.push({ fileName: file.name, result: matchParticipantsToReservations(participants, reservations) });
        } catch (err) {
          logger.error(`Błąd porównywania listy biura podróży (${file.name}):`, err);
          next.push({ fileName: file.name, error: err instanceof Error ? err.message : 'Nie udało się odczytać pliku' });
        }
      }
      setEntries(next);
    } catch (err) {
      logger.error('Błąd pobierania rezerwacji dla listy biura podróży:', err);
      setError(err instanceof Error ? err.message : 'Nie udało się pobrać danych z FireSnow');
    } finally {
      setIsLoading(false);
    }
  };

  // Pliki odczytane bez błędu - trafiają na wydruk (z nazwą pliku nad uczestnikami)
  const printable = entries.flatMap(e => (e.result ? [{ fileName: e.fileName, result: e.result }] : []));

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Klienci biura podróży"
      description="Wybierz jeden lub kilka plików z listą uczestników (kolumny „name” i „surname”) - sprawdzimy kto ma rezerwację lub wypożyczenie sprzętu"
      className="max-w-[95vw] w-full max-h-[95vh] overflow-y-auto bg-brand-dark/50 backdrop-blur-sm border-white/10"
      footer={<Button variant="outline" onClick={onClose}>Zamknij</Button>}
    >
      <div className="space-y-6">
        <div>
          <label className="inline-flex items-center gap-3 cursor-pointer">
            <span className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold">
              📂 Wybierz pliki z listą klientów
            </span>
            <input
              type="file"
              accept=".xlsx,.xlsm"
              multiple
              className="hidden"
              onChange={e => {
                const selected = Array.from(e.target.files ?? []);
                if (selected.length > 0) void handleFiles(selected);
                e.target.value = ''; // pozwala wybrać te same pliki ponownie
              }}
            />
            <span className="text-sm text-white/70">
              {entries.length > 0 ? `Wybrane pliki: ${entries.length}` : 'Nie wybrano plików (.xlsx / .xlsm)'}
            </span>
          </label>
        </div>

        {isLoading && <p className="text-white/70">Analizuję…</p>}

        {error && (
          <div className="p-4 bg-red-500/20 border border-red-400/30 rounded-lg text-red-300">{error}</div>
        )}

        {printable.some(f => f.result.matches.length > 0) && (
          <div>
            <Button variant="outline" onClick={() => printHtml(buildPrintHtml(printable, new Date()))}>
              🖨️ Drukuj listę
            </Button>
          </div>
        )}

        {entries.map((entry, index) => (
          <div key={`${entry.fileName}-${index}`} className="space-y-4">
            <h3 className="text-lg font-bold text-white border-b border-white/20 pb-1">📄 {entry.fileName}</h3>

            {entry.error && (
              <div className="p-4 bg-red-500/20 border border-red-400/30 rounded-lg text-red-300">{entry.error}</div>
            )}

            {entry.result && (
              <>
                <div className="p-4 bg-brand-dark/40 rounded-[20px] border border-white/10 text-white/90">
                  Uczestników na liście: <b>{entry.result.checkedParticipants}</b> · wypożycza sprzęt:{' '}
                  <b className="text-green-400">{new Set(entry.result.matches.map(m => m.client)).size}</b>
                </div>

                {entry.result.matches.length === 0 ? (
                  <div className="p-8 text-center bg-brand-dark/40 rounded-[20px] border border-white/10">
                    <p className="text-white/70">Nikt z listy nie ma aktualnej rezerwacji ani wypożyczenia.</p>
                  </div>
                ) : (
                  entry.result.matches.map(m => (
                    <div
                      key={`${m.participant}|${m.client}`}
                      className="p-4 bg-brand-dark/40 rounded-[20px] border border-white/10 shadow-lg shadow-black/20"
                    >
                      <div className="font-semibold text-lg text-white">{m.participant}</div>
                      <div className="text-sm text-white/60 mb-2">w FireSnow: {m.client}</div>
                      <div className="space-y-3">
                        {m.contracts.map((c, ci) => (
                          <div key={`${c.source}-${c.numer}-${ci}`} className="text-sm text-white/90">
                            <div className="text-white/60">
                              {c.source === 'rental' ? 'wypożyczenie' : 'rezerwacja'}
                              {c.numer ? ` ${c.numer}` : ''} · {c.od || '?'} – {c.do || '?'}
                            </div>
                            {c.uwagi && (
                              <div className="whitespace-pre-wrap text-yellow-200/90">Uwagi: {c.uwagi}</div>
                            )}
                            <ul className="mt-1 space-y-0.5">
                              {c.items.map((item, ii) => (
                                <li key={`${item.kod}-${ii}`}>
                                  {item.sprzet} <span className="text-white/60">· kod: {item.kod || '—'}</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))
                )}
              </>
            )}
          </div>
        ))}
      </div>
    </Modal>
  );
};
