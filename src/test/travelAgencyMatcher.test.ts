/**
 * src/test/travelAgencyMatcher.test.ts: parser kolumny "Uczestnik" i dopasowanie nazwisk do klientów FireSnow
 */

import { describe, it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import {
  matchParticipantsToReservations,
  nameTokens,
  parseParticipantsFromWorkbook
} from '../utils/travelAgencyMatcher';
import type { ReservationData } from '../types/reservation.types';

const res = (klient: string, numer = 'P 1/1/2026'): ReservationData => ({
  klient, sprzet: 'Narty', kod: 'K1', od: '2026-12-05', do: '2026-12-12', typumowy: 'STANDARD', numer
});

const workbook = (sharedStrings: string[], sheetXml: string) =>
  zipSync({
    'xl/sharedStrings.xml': strToU8(`<sst>${sharedStrings.map(s => `<si><t>${s}</t></si>`).join('')}</sst>`),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet><sheetData>${sheetXml}</sheetData></worksheet>`),
    'xl/vbaProject.bin': strToU8('binary')
  });

describe('parseParticipantsFromWorkbook', () => {
  it('czyta kolumnę pod nagłówkiem "Uczestnik", pomija inne kolumny i puste komórki', () => {
    const data = workbook(
      ['Pokój', 'Uczestnik', 'Anna Nowak', 'Jan Kowalski', 'pok. 1'],
      `<row r="7"><c r="A7" t="s"><v>0</v></c><c r="B7" t="s"><v>1</v></c></row>
       <row r="8"><c r="A8" t="s"><v>4</v></c><c r="B8" t="s"><v>2</v></c></row>
       <row r="9"><c r="A9" t="s"><v>4</v></c></row>
       <row r="10"><c r="B10" t="s"><v>3</v></c></row>`
    );
    expect(parseParticipantsFromWorkbook(data)).toEqual(['Anna Nowak', 'Jan Kowalski']);
  });

  it('rzuca czytelny błąd gdy brak kolumny', () => {
    const data = workbook(['x'], '<row r="1"><c r="A1" t="s"><v>0</v></c></row>');
    expect(() => parseParticipantsFromWorkbook(data)).toThrow(/Uczestnik/);
  });
});

describe('matchParticipantsToReservations', () => {
  it('dopasowuje niezależnie od kolejności, wielkości liter i polskich znaków', () => {
    const r = matchParticipantsToReservations(['Łukasz Żółć'], [res('ZOLC LUKASZ')]);
    expect(r.matches.map(m => m.client)).toEqual(['ZOLC LUKASZ']);
  });

  it('ignoruje dopisek STAFF i traktuje nazwisko dwuczłonowe z myślnikiem', () => {
    expect(nameTokens('Olek Sielicki STAFF')).toEqual(['olek', 'sielicki']);
    const r = matchParticipantsToReservations(
      ['Ewa Cieślak-Zawistowska'],
      [res('Cieślak-Zawistowska Ewa')]
    );
    expect(r.matches).toHaveLength(1);
  });

  it('nie myli osób o tym samym nazwisku ani nie dopasowuje samego nazwiska', () => {
    const r = matchParticipantsToReservations(
      ['Barbara Szpak', 'Szpak'],
      [res('Szpak Hubert'), res('Szpak')]
    );
    expect(r.matches).toEqual([]);
  });

  it('grupuje wszystkie pozycje jednego klienta i liczy unikalnych uczestników', () => {
    const r = matchParticipantsToReservations(
      ['Jan Kowalski', 'Jan Kowalski'],
      [res('Kowalski Jan', 'A'), res('Kowalski Jan', 'B')]
    );
    expect(r.checkedParticipants).toBe(1);
    expect(r.matches[0].reservations).toHaveLength(2);
  });
});
