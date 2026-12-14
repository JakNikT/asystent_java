/**
 * src/test/conflictBaseline.test.ts: tożsamość konfliktów i wykrywanie "nowych" względem listy znanych
 */

import { describe, it, expect } from 'vitest';
import { conflictKey, defaultConflictPeriod, findNewConflicts, listConflicts, CONFLICT_MONITOR_DAYS } from '../utils/conflictBaseline';
import { detectConflicts } from '../utils/conflictDetector';
import type { ReservationData } from '../types/reservation.types';
import type { Conflict } from '../types/conflict.types';

const res = (kod: string, klient: string, od: string, doDay: string): ReservationData => ({
  kod, sprzet: 'NARTY TEST', klient, od, do: doDay, cena: '0', zaplacono: '0', numer: '', typumowy: 'STANDARD'
});

const conflictOf = (klient1: string, klient2: string, od2 = '2026-12-12'): Conflict => ({
  rezerwacja1: { klient: klient1, od: new Date(2026, 11, 1), do: new Date(2026, 11, 10), kod: 'N1', sprzet: 'NARTY TEST' },
  rezerwacja2: { klient: klient2, od: new Date(od2 + 'T12:00:00'), do: new Date(2026, 11, 20), kod: 'N1', sprzet: 'NARTY TEST' },
  przerwaDni: 1
});

const period = { from: new Date('2026-12-01'), to: new Date('2027-01-31') };
const analyze = (data: ReservationData[]) => detectConflicts(data, period.from, period.to);

describe('conflictKey', () => {
  it('jest stały dla tego samego konfliktu i krótki', () => {
    const key = conflictKey('N1', conflictOf('Kowalski Jan', 'Nowak Anna'));
    expect(conflictKey('N1', conflictOf('Kowalski Jan', 'Nowak Anna'))).toBe(key);
    expect(key).toMatch(/^[0-9a-f]{14}$/);
  });

  it('zmiana terminu albo sprzętu daje inny klucz, a nazwisko klienta nie wpływa na klucz', () => {
    const base = conflictKey('N1', conflictOf('Kowalski Jan', 'Nowak Anna'));
    expect(conflictKey('N1', conflictOf('Kowalski Jan', 'Wiśniewski Piotr'))).toBe(base);
    expect(conflictKey('N1', conflictOf('Kowalski Jan', 'Nowak Anna', '2026-12-13'))).not.toBe(base);
    expect(conflictKey('N2', conflictOf('Kowalski Jan', 'Nowak Anna'))).not.toBe(base);
  });
});

describe('findNewConflicts', () => {
  const data = [
    res('N1', 'Kowalski Jan', '2026-12-01', '2026-12-10'),
    res('N1', 'Nowak Anna', '2026-12-11', '2026-12-20')
  ];

  it('pierwszy konflikt jest nowy, gdy lista znanych jej nie zawiera', () => {
    const result = analyze(data);
    expect(listConflicts(result)).toHaveLength(1);
    expect(findNewConflicts(result, new Set())).toHaveLength(1);
  });

  it('znany konflikt nie jest nowy; dodanie kolejnego daje tylko ten kolejny', () => {
    const known = new Set(listConflicts(analyze(data)).map(c => c.key));
    expect(findNewConflicts(analyze(data), known)).toHaveLength(0);

    const more = [...data, res('N2', 'Zielińska Ewa', '2026-12-01', '2026-12-10'), res('N2', 'Lis Adam', '2026-12-12', '2026-12-20')];
    const fresh = findNewConflicts(analyze(more), known);
    expect(fresh).toHaveLength(1);
    expect(fresh[0]!.kod).toBe('N2');
  });

  it('naprawiony konflikt (przesunięty termin) znika, a nowy termin w konflikcie jest oznaczony jako nowy', () => {
    const known = new Set(listConflicts(analyze(data)).map(c => c.key));
    const fixed = [data[0]!, res('N1', 'Nowak Anna', '2026-12-20', '2026-12-28')];
    expect(findNewConflicts(analyze(fixed), known)).toHaveLength(0);

    const stillBad = [data[0]!, res('N1', 'Nowak Anna', '2026-12-12', '2026-12-20')];
    expect(findNewConflicts(analyze(stillBad), known)).toHaveLength(1);
  });

  it('konto wylogowane (API bez nazwisk) daje te same klucze co pracownik - pasek porównuje się z tą samą listą', () => {
    const named = analyze(data);
    const anonymous = analyze(data.map(r => ({ ...r, klient: '' })));
    expect(listConflicts(anonymous).map(c => c.key)).toEqual(listConflicts(named).map(c => c.key));

    const known = new Set(listConflicts(named).map(c => c.key));
    expect(findNewConflicts(anonymous, known)).toHaveLength(0);
  });
});

describe('defaultConflictPeriod', () => {
  it('zaczyna się dziś i obejmuje CONFLICT_MONITOR_DAYS dni do przodu (daty lokalne ISO)', () => {
    const { from, to } = defaultConflictPeriod(new Date(2026, 11, 14, 15, 30));
    expect(from).toBe('2026-12-14');
    const days = Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86400000);
    expect(days).toBe(CONFLICT_MONITOR_DAYS);
  });
});
