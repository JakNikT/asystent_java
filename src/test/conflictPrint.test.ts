/**
 * src/test/conflictPrint.test.ts: wydruk szczegółowej listy konfliktów
 */

import { describe, it, expect } from 'vitest';
import { buildConflictPrintHtml } from '../utils/conflictPrint';
import type { ConflictAnalysisResult } from '../types/conflict.types';

const side = (klient: string, od: string, do_: string, source: 'reservation' | 'rental') => ({
  klient, od: new Date(od), do: new Date(do_), kod: 'A02549', sprzet: 'NARTY "HEAD" 163cm', source
});

const result: ConflictAnalysisResult = {
  okresOd: new Date('2026-12-01T12:00:00'),
  okresDo: new Date('2027-01-31T12:00:00'),
  lacznaLiczbaKonfliktow: 2,
  lacznaLiczbaSprzetow: 586,
  sprzetyZKonfliktami: [
    {
      kod: 'A02549',
      sprzet: 'NARTY "HEAD" 163cm',
      wszystkieRezerwacje: [],
      konflikty: [
        { rezerwacja1: side('KOWALSKI <JAN>', '2026-12-11T12:00:00', '2026-12-21T12:00:00', 'reservation'),
          rezerwacja2: side('NOWAK ANNA', '2026-12-23T12:00:00', '2027-01-05T12:00:00', 'reservation'), przerwaDni: 2 },
        { rezerwacja1: side('NOWAK ANNA', '2026-12-23T12:00:00', '2027-01-05T12:00:00', 'reservation'),
          rezerwacja2: side('WIŚNIEWSKI PIOTR', '2027-01-03T12:00:00', '2027-01-10T12:00:00', 'rental'), przerwaDni: -2 }
      ]
    }
  ]
};

describe('buildConflictPrintHtml', () => {
  const html = buildConflictPrintHtml(result, new Date('2026-11-30T12:00:00'));

  it('zawiera sprzęt z kodem, klientów, okresy i podsumowanie, a dane z FireSnow są zabezpieczone przed HTML', () => {
    expect(html).toContain('NARTY &quot;HEAD&quot; 163cm (A02549)');
    expect(html).toContain('KOWALSKI &lt;JAN&gt;');
    expect(html).not.toContain('<JAN>');
    expect(html).toContain('wypożyczenie');
    expect(html).toContain('konfliktów: 2 · sprzętów z konfliktami: 1 (z 586)');
  });

  it('opisuje przerwę i oznacza nakładanie się rezerwacji', () => {
    expect(html).toContain('Konflikt #1 · przerwa: 2 dni<');
    expect(html).toContain('Konflikt #2 · przerwa: -2 dni (rezerwacje się nakładają)');
  });
});
