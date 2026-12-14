/**
 * src/test/handoutPrint.test.ts: wydruk sprzętu do wydania
 */

import { describe, it, expect } from 'vitest';
import { buildHandoutPrintHtml } from '../utils/handoutPrint';

describe('buildHandoutPrintHtml', () => {
  it('zawiera datę, klienta, sprzęt z kodami i sumy; tekst z FireSnow jest zabezpieczony przed HTML', () => {
    const html = buildHandoutPrintHtml(
      '5 grudnia 2026',
      [
        { klient: 'Kowalski <Jan>', period: '5.12.2026 → 12.12.2026', uwagi: '', total: 0, paid: 0, hasMoney: true, items: [{ sprzet: 'Narty "Head"', kod: 'N-1' }, { sprzet: 'Buty', kod: '-' }] },
        { klient: 'Nowak Anna', period: '5.12.2026 → 8.12.2026', uwagi: '', total: 0, paid: 0, hasMoney: true, items: [{ sprzet: 'Deska', kod: 'D-7' }] }
      ],
      new Date('2026-12-05T08:00:00')
    );
    expect(html).toContain('Sprzęt do wydania - 5 grudnia 2026');
    expect(html).toContain('Kowalski &lt;Jan&gt;');
    expect(html).not.toContain('<Jan>');
    expect(html).toContain('Narty &quot;Head&quot;');
    expect(html).toContain('N-1');
    expect(html).toContain('klientów: 2 · pozycji: 3');
  });

  it('przy kliencie pokazuje wpłacono i pozostało do zapłaty oraz uwagi z umowy (zabezpieczone przed HTML)', () => {
    const html = buildHandoutPrintHtml(
      '5 grudnia 2026',
      [{ klient: 'Kowalski Jan', period: '-', uwagi: 'Odbiór <b>w hotelu</b>\nkaucja', total: 270, paid: 50, hasMoney: true, items: [{ sprzet: 'Narty', kod: 'N-1' }] }],
      new Date('2026-12-05T08:00:00')
    );
    expect(html).toContain('wpłacono 50,00 zł · pozostało do zapłaty 220,00 zł');
    expect(html).toContain('Uwagi: Odbiór &lt;b&gt;w hotelu&lt;/b&gt;\nkaucja');
    expect(html).not.toContain('<b>w hotelu</b>');
  });

  it('gdy źródło nie podało płatności, nie wymyśla 0,00 zł ani kwoty do zapłaty', () => {
    const html = buildHandoutPrintHtml(
      'x',
      [{ klient: 'A B', period: '-', uwagi: '', total: 210, paid: 0, hasMoney: false, items: [{ sprzet: 'S', kod: 'K' }] }],
      new Date()
    );
    expect(html).toContain('płatność: brak danych');
    expect(html).not.toContain('wpłacono');
    expect(html).not.toContain('do zapłaty');
  });

  it('nadpłata nie daje ujemnej kwoty do zapłaty', () => {
    const html = buildHandoutPrintHtml(
      'x',
      [{ klient: 'A B', period: '-', uwagi: '', total: 100, paid: 150, hasMoney: true, items: [{ sprzet: 'S', kod: 'K' }] }],
      new Date()
    );
    expect(html).toContain('pozostało do zapłaty 0,00 zł');
  });
});
