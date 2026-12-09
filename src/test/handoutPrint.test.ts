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
        { klient: 'Kowalski <Jan>', period: '5.12.2026 → 12.12.2026', items: [{ sprzet: 'Narty "Head"', kod: 'N-1' }, { sprzet: 'Buty', kod: '-' }] },
        { klient: 'Nowak Anna', period: '5.12.2026 → 8.12.2026', items: [{ sprzet: 'Deska', kod: 'D-7' }] }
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
});
