// src/utils/conflictBaseline.ts: Tożsamość konfliktów i wykrywanie "nowych" względem zapisanej listy znanych konfliktów

import type { Conflict, ConflictAnalysisResult } from '../types/conflict.types';
import { dateToISO } from './dateParts';

/** Okres monitorowania: od dziś na rok do przodu ("wszystkie aktualne konflikty") */
export const CONFLICT_MONITOR_DAYS = 365;

export interface KeyedConflict {
  key: string;
  kod: string;
  sprzet: string;
  conflict: Conflict;
}

/** Domyślny okres analizy jako daty ISO (YYYY-MM-DD, lokalny dzień) - wspólny dla okna i monitora w tle */
export function defaultConflictPeriod(today: Date = new Date()): { from: string; to: string } {
  const end = new Date(today);
  end.setDate(end.getDate() + CONFLICT_MONITOR_DAYS);
  return { from: dateToISO(today), to: dateToISO(end) };
}

/** 53-bitowy skrót tekstu (cyrb53) - krótki, stabilny klucz zamiast długiego opisu konfliktu */
function hash53(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

/**
 * Klucz konfliktu: sprzęt + dni obu rezerwacji. Bez nazwisk klientów, bo konto wylogowane nie dostaje ich z API,
 * a klucze muszą być takie same w trybie pracownika i klienta. Zmiana terminu w FireSnow to inny konflikt,
 * naprawiony konflikt znika z listy.
 */
export function conflictKey(kod: string, conflict: Conflict): string {
  const { rezerwacja1: a, rezerwacja2: b } = conflict;
  return hash53([kod, dateToISO(a.od), dateToISO(a.do), dateToISO(b.od), dateToISO(b.do)].join('|'));
}

/** Płaska lista konfliktów wyniku analizy, każdy z kluczem */
export function listConflicts(result: ConflictAnalysisResult): KeyedConflict[] {
  return result.sprzetyZKonfliktami.flatMap(info =>
    info.konflikty.map(conflict => ({ key: conflictKey(info.kod, conflict), kod: info.kod, sprzet: info.sprzet, conflict }))
  );
}

/** Konflikty obecne w wyniku, których nie ma na liście znanych (czyli nowe) */
export function findNewConflicts(result: ConflictAnalysisResult, known: ReadonlySet<string>): KeyedConflict[] {
  return listConflicts(result).filter(c => !known.has(c.key));
}
