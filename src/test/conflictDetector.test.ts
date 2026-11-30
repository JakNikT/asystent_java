/**
 * src/test/conflictDetector.test.ts: wykrywanie konfliktów w kalendarzu sprzętu (okno "Sprawdzanie konfliktów")
 */

import { describe, it, expect } from 'vitest';
import { detectConflicts } from '../utils/conflictDetector';
import type { ReservationData } from '../types/reservation.types';

const pos = (over: Partial<ReservationData>): ReservationData => ({
  klient: 'KOWALSKI JAN',
  sprzet: 'NARTY HEAD SHAPE 3.0 163cm',
  kod: 'A1',
  od: '2026-12-01T11:00:00',
  do: '2026-12-05T19:00:00',
  typumowy: 'STANDARD',
  numer: '',
  parent_group_id: 130615,
  source: 'reservation',
  ...over
});

const period = [new Date('2026-11-30'), new Date('2027-01-31')] as const;
const run = (data: ReservationData[]) => detectConflicts(data, period[0], period[1]);

describe('detectConflicts: które grupy sprzętu są analizowane', () => {
  it.each([
    ['narty TOP sezon 27', 130615],
    ['narty VIP sezon 27', 130679],
    ['narty JUNIOR sezon 27', 131174],
    ['buty dorosłe sezon 27', 131361],
    ['buty junior sezon 27', 131364],
    ['narty TOP sezon 26', 82293]
  ])('%s', (_name, group) => {
    const r = run([
      pos({ parent_group_id: group }),
      pos({ klient: 'NOWAK ANNA', parent_group_id: group, od: '2026-12-06T11:00:00', do: '2026-12-10T19:00:00' })
    ]);
    expect(r.lacznaLiczbaKonfliktow).toBe(1);
  });

  it.each([
    ['kijki', 82565],
    ['kaski', 132510],
    ['wiązania', 131627],
    ['deski', 131534],
    ['buty snowboardowe', 131533]
  ])('pomija %s', (_name, group) => {
    const r = run([
      pos({ parent_group_id: group }),
      pos({ klient: 'NOWAK ANNA', parent_group_id: group, od: '2026-12-02T11:00:00', do: '2026-12-10T19:00:00' })
    ]);
    expect(r.lacznaLiczbaSprzetow).toBe(0);
    expect(r.lacznaLiczbaKonfliktow).toBe(0);
  });
});

describe('detectConflicts: bufor serwisowy', () => {
  const next = (od: string) => pos({ klient: 'NOWAK ANNA', od, do: '2026-12-20T19:00:00' });

  it('przerwa 2 dni (koniec 5.12, start 7.12) to konflikt', () => {
    expect(run([pos({}), next('2026-12-07T11:00:00')]).lacznaLiczbaKonfliktow).toBe(1);
  });

  it('przerwa 3 dni (start 8.12) nie jest konfliktem', () => {
    expect(run([pos({}), next('2026-12-08T11:00:00')]).lacznaLiczbaKonfliktow).toBe(0);
  });

  it('nakładanie się dat to konflikt z ujemną przerwą', () => {
    const r = run([pos({}), next('2026-12-03T11:00:00')]);
    expect(r.sprzetyZKonfliktami[0].konflikty[0].przerwaDni).toBeLessThan(0);
  });
});

describe('detectConflicts: nakładanie się z wcześniejszą, długą rezerwacją', () => {
  it('wykrywa konflikt A-C, gdy pomiędzy jest krótka B kończąca się wcześniej', () => {
    const r = run([
      pos({ klient: 'A', od: '2026-12-01T11:00:00', do: '2026-12-20T19:00:00' }),
      pos({ klient: 'B', od: '2026-12-03T11:00:00', do: '2026-12-05T19:00:00' }),
      pos({ klient: 'C', od: '2026-12-10T11:00:00', do: '2026-12-12T19:00:00' })
    ]);
    const pairs = r.sprzetyZKonfliktami[0].konflikty.map(c => `${c.rezerwacja1.klient}-${c.rezerwacja2.klient}`);
    expect(pairs).toEqual(['A-B', 'A-C']);
  });
});
