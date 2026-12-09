/**
 * src/test/travelAgencyMatcher.test.ts: parser kolumny "Uczestnik" i dopasowanie nazwisk do klientów FireSnow
 */

import { describe, it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import {
  groupByContract,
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
  it('łączy kolumny "name" i "surname", pomija inne kolumny, puste wiersze i wiersze nad nagłówkiem', () => {
    const data = workbook(
      ['Pokój', 'name', 'surname', 'Anna', 'Nowak', 'Jan', 'Kowalski', 'pok. 1', 'Lista'],
      `<row r="6"><c r="B6" t="s"><v>8</v></c></row>
       <row r="7"><c r="A7" t="s"><v>0</v></c><c r="B7" t="s"><v>1</v></c><c r="C7" t="s"><v>2</v></c></row>
       <row r="8"><c r="A8" t="s"><v>7</v></c><c r="B8" t="s"><v>3</v></c><c r="C8" t="s"><v>4</v></c></row>
       <row r="9"><c r="A9" t="s"><v>7</v></c></row>
       <row r="10"><c r="B10" t="s"><v>5</v></c><c r="C10" t="s"><v>6</v></c></row>`
    );
    expect(parseParticipantsFromWorkbook(data)).toEqual(['Anna Nowak', 'Jan Kowalski']);
  });

  it('rozpoznaje nagłówki bez względu na wielkość liter i kolejność kolumn', () => {
    const data = workbook(
      ['Surname', 'Name', 'Zielińska', 'Ewa'],
      `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
       <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row>`
    );
    expect(parseParticipantsFromWorkbook(data)).toEqual(['Ewa Zielińska']);
  });

  it('rzuca czytelny błąd gdy brak kolumn "name" i "surname"', () => {
    const data = workbook(['Uczestnik'], '<row r="1"><c r="A1" t="s"><v>0</v></c></row>');
    expect(() => parseParticipantsFromWorkbook(data)).toThrow(/surname/);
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

  it('liczy unikalnych uczestników, a pozycje jednego klienta trafiają do jego umów', () => {
    const r = matchParticipantsToReservations(
      ['Jan Kowalski', 'Jan Kowalski'],
      [res('Kowalski Jan', 'A'), res('Kowalski Jan', 'B')]
    );
    expect(r.checkedParticipants).toBe(1);
    expect(r.matches).toHaveLength(1);
  });
});

describe('groupByContract', () => {
  const pos = (over: Partial<ReservationData>): ReservationData => ({ ...res('Kowalski Jan'), ...over });

  it('łączy pozycje jednej umowy: kody sprzętu, okres od najwcześniejszej do najpóźniejszej daty, uwagi umowy', () => {
    const groups = groupByContract([
      pos({ numer_umowy: 'R 5/2026', sprzet: 'Narty A', kod: 'N1', od: '2026-12-05T10:00:00', do: '2026-12-12', uwagi_umowy: 'Angelo, odbiór w hotelu' }),
      pos({ numer_umowy: 'R 5/2026', sprzet: 'Buty B', kod: 'B7', od: '2026-12-04', do: '2026-12-13T09:00:00', uwagi_umowy: '' })
    ]);
    expect(groups).toEqual([
      {
        numer: 'R 5/2026',
        source: 'reservation',
        od: '2026-12-04',
        do: '2026-12-13',
        uwagi: 'Angelo, odbiór w hotelu',
        items: [{ sprzet: 'Narty A', kod: 'N1' }, { sprzet: 'Buty B', kod: 'B7' }]
      }
    ]);
  });

  it('rozdziela różne umowy oraz rezerwację i wypożyczenie o tym samym numerze', () => {
    const groups = groupByContract([
      pos({ numer_umowy: 'X', source: 'reservation' }),
      pos({ numer_umowy: 'X', source: 'rental' }),
      pos({ numer_umowy: 'Y', source: 'reservation' })
    ]);
    expect(groups).toHaveLength(3);
  });
});
