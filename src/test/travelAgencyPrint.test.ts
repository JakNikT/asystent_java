/**
 * src/test/travelAgencyPrint.test.ts: wydruk listy klientów biura podróży
 */

import { describe, it, expect } from 'vitest';
import { buildPrintHtml } from '../utils/travelAgencyPrint';
import type { TravelAgencyResult } from '../utils/travelAgencyMatcher';

const result: TravelAgencyResult = {
  checkedParticipants: 40,
  matches: [
    {
      participant: 'Jan Kowalski',
      client: 'Kowalski Jan',
      contracts: [
        {
          numer: 'R 5/2026',
          source: 'reservation',
          od: '2026-12-05',
          do: '2026-12-12',
          uwagi: 'Odbiór <b>w hotelu</b> & zwrot',
          items: [{ sprzet: 'Narty "Rossignol"', kod: 'N-101' }]
        }
      ]
    }
  ]
};

describe('buildPrintHtml', () => {
  it('zawiera klienta, daty, uwagi, sprzęt i kod, a tekst z FireSnow jest zabezpieczony przed HTML', () => {
    const html = buildPrintHtml([{ fileName: 'Angelo.xlsm', result }], new Date('2026-11-30T12:00:00'));
    expect(html).toContain('Jan Kowalski');
    expect(html).toContain('2026-12-05 – 2026-12-12');
    expect(html).toContain('N-101');
    expect(html).toContain('Odbiór &lt;b&gt;w hotelu&lt;/b&gt; &amp; zwrot');
    expect(html).toContain('Narty &quot;Rossignol&quot;');
    expect(html).not.toContain('<b>w hotelu</b>');
    expect(html).toContain('na liście: 40 · wypożycza: 1');
  });

  it('każdy plik ma własną sekcję z nazwą pliku nad uczestnikami', () => {
    const second: TravelAgencyResult = { checkedParticipants: 5, matches: [] };
    const html = buildPrintHtml(
      [{ fileName: 'Angelo.xlsm', result }, { fileName: 'Drugi <lista>.xlsx', result: second }],
      new Date('2026-11-30T12:00:00')
    );
    expect(html.indexOf('Plik: Angelo.xlsm')).toBeGreaterThan(-1);
    expect(html.indexOf('Plik: Angelo.xlsm')).toBeLessThan(html.indexOf('Jan Kowalski'));
    expect(html).toContain('Plik: Drugi &lt;lista&gt;.xlsx');
    expect(html).toContain('na liście: 5 · wypożycza: 0');
    expect(html).toContain('Nikt z listy nie ma aktualnej rezerwacji ani wypożyczenia.');
  });
});
