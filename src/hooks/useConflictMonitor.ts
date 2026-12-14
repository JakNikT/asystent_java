/**
 * src/hooks/useConflictMonitor.ts: Monitor konfliktów w kalendarzu sprzętu działający w tle
 * Co kilka minut pobiera dane z FireSnow, wykrywa konflikty i porównuje je z zapisaną listą znanych konfliktów.
 * Konflikty spoza tej listy to "nowe": czerwony pasek świeci, dopóki konflikt nie zostanie poprawiony w FireSnow
 * albo pracownik nie zapisze nowych konfliktów.
 * Działa także na koncie wylogowanym (przypomnienie, by się zalogować): bez danych klientów, tylko liczba nowych konfliktów.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { ReservationApiClient } from '../services/reservationApiClient';
import { fetchConflictBaseline, saveConflictBaseline } from '../services/conflictBaselineClient';
import { detectConflicts } from '../utils/conflictDetector';
import { defaultConflictPeriod, findNewConflicts, listConflicts } from '../utils/conflictBaseline';
import type { KeyedConflict } from '../utils/conflictBaseline';
import { createLogger } from '../utils/logger';

const logger = createLogger('useConflictMonitor');

export const CONFLICT_POLL_INTERVAL_MS = 2 * 60 * 1000;

export interface ConflictMonitor {
  newConflicts: KeyedConflict[];
  /** Klucze nowych konfliktów - do oznaczania ich w oknie "Sprawdź konflikty" */
  newConflictKeys: ReadonlySet<string>;
  /** Sprawdza teraz i zapisuje wszystkie aktualne konflikty jako znane (przycisk "Zapisz nowe konflikty", tylko pracownik) */
  acknowledge: () => Promise<void>;
}

const NO_KEYS: ReadonlySet<string> = new Set();

export function useConflictMonitor(isEmployee: boolean): ConflictMonitor {
  const [newConflicts, setNewConflicts] = useState<KeyedConflict[]>([]);
  const checking = useRef(false);
  // Zmiana trybu (logowanie/wylogowanie) unieważnia sprawdzenie w toku - jego wynik pochodzi z danych innego trybu
  const generation = useRef(0);

  /**
   * Pobiera dane i znaną listę. Przy pierwszym uruchomieniu (lista nigdy niezapisana) pracownik zapisuje aktualne
   * konflikty jako znane (bez fali alarmów); konto wylogowane nie może zapisywać, więc wtedy nie ma z czym porównywać.
   */
  const evaluate = useCallback(async () => {
    const { from, to } = defaultConflictPeriod();
    const dateFrom = new Date(from);
    const dateTo = new Date(to);

    const [data, remote] = await Promise.all([
      ReservationApiClient.loadAvailabilityForPeriod(dateFrom, dateTo),
      fetchConflictBaseline()
    ]);
    const result = detectConflicts(data, dateFrom, dateTo);

    let knownKeys = remote.keys;
    if (knownKeys === null && isEmployee) {
      knownKeys = listConflicts(result).map(c => c.key);
      await saveConflictBaseline(knownKeys);
      logger.info(`Pierwsze uruchomienie: zapisano ${knownKeys.length} istniejących konfliktów jako znane`);
    }
    return { result, knownKeys };
  }, [isEmployee]);

  const check = useCallback(async () => {
    if (checking.current) return;
    checking.current = true;
    const startedIn = generation.current;
    try {
      const { result, knownKeys } = await evaluate();
      if (startedIn !== generation.current) return;
      setNewConflicts(knownKeys === null ? [] : findNewConflicts(result, new Set(knownKeys)));
    } catch (error) {
      logger.warn('Nie udało się sprawdzić konfliktów w tle (poprzedni stan pozostaje):', error);
    } finally {
      if (startedIn === generation.current) checking.current = false;
    }
  }, [evaluate]);

  useEffect(() => {
    generation.current += 1;
    checking.current = false;
    void check();

    const timer = window.setInterval(() => {
      if (!document.hidden) void check();
    }, CONFLICT_POLL_INTERVAL_MS);
    // Po powrocie do karty odświeżamy od razu zamiast czekać na kolejny cykl
    const onVisible = () => {
      if (!document.hidden) void check();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [check]);

  const acknowledge = useCallback(async () => {
    const { result } = await evaluate();
    await saveConflictBaseline(listConflicts(result).map(c => c.key));
    setNewConflicts([]);
  }, [evaluate]);

  const newConflictKeys = newConflicts.length > 0 ? new Set(newConflicts.map(c => c.key)) : NO_KEYS;

  return { newConflicts, newConflictKeys, acknowledge };
}
