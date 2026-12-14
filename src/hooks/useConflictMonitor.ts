/**
 * src/hooks/useConflictMonitor.ts: Monitor konfliktów w kalendarzu sprzętu działający w tle (tylko pracownik)
 * Co kilka minut pobiera dane z FireSnow, wykrywa konflikty i porównuje je z zapisaną listą znanych konfliktów.
 * Konflikty spoza tej listy to "nowe": czerwony pasek świeci, dopóki konflikt nie zostanie poprawiony w FireSnow
 * albo użytkownik nie zapisze nowych konfliktów.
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
  /** Sprawdza teraz i zapisuje wszystkie aktualne konflikty jako znane (przycisk "Zapisz nowe konflikty") */
  acknowledge: () => Promise<void>;
}

const NO_KEYS: ReadonlySet<string> = new Set();

export function useConflictMonitor(enabled: boolean): ConflictMonitor {
  const [newConflicts, setNewConflicts] = useState<KeyedConflict[]>([]);
  const checking = useRef(false);

  /** Pobiera dane i znaną listę; przy pierwszym uruchomieniu zapisuje aktualne konflikty jako znane (bez fali alarmów) */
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
    if (knownKeys === null) {
      knownKeys = listConflicts(result).map(c => c.key);
      await saveConflictBaseline(knownKeys);
      logger.info(`Pierwsze uruchomienie: zapisano ${knownKeys.length} istniejących konfliktów jako znane`);
    }
    return { result, knownKeys };
  }, []);

  const check = useCallback(async () => {
    if (checking.current) return;
    checking.current = true;
    try {
      const { result, knownKeys } = await evaluate();
      setNewConflicts(findNewConflicts(result, new Set(knownKeys)));
    } catch (error) {
      logger.warn('Nie udało się sprawdzić konfliktów w tle (poprzedni stan pozostaje):', error);
    } finally {
      checking.current = false;
    }
  }, [evaluate]);

  useEffect(() => {
    if (!enabled) {
      setNewConflicts([]);
      return;
    }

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
  }, [enabled, check]);

  const acknowledge = useCallback(async () => {
    const { result } = await evaluate();
    await saveConflictBaseline(listConflicts(result).map(c => c.key));
    setNewConflicts([]);
  }, [evaluate]);

  const newConflictKeys = newConflicts.length > 0 ? new Set(newConflicts.map(c => c.key)) : NO_KEYS;

  return { newConflicts, newConflictKeys, acknowledge };
}
