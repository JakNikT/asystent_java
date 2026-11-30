// src/utils/travelAgencyPrint.ts: Wydruk listy klientów biura podróży (klient, umowy, sprzęt z kodami, daty, uwagi)

import type { TravelAgencyResult } from './travelAgencyMatcher';

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, ch => HTML_ESCAPES[ch]!);
}

const PRINT_STYLES = `
  body { font-family: Arial, sans-serif; font-size: 12px; color: #000; margin: 16px; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  .meta { color: #444; margin-bottom: 14px; }
  .client { break-inside: avoid; border-top: 2px solid #000; padding-top: 6px; margin-bottom: 14px; }
  .client h2 { font-size: 14px; margin: 0; }
  .client .fs { color: #444; margin-bottom: 4px; }
  .contract { margin: 6px 0 0 10px; }
  .contract .head { font-weight: bold; }
  .notes { margin: 2px 0; white-space: pre-wrap; }
  table { border-collapse: collapse; margin-top: 3px; }
  td, th { border: 1px solid #888; padding: 2px 8px; text-align: left; }
`;

/** Pełny dokument HTML do wydruku: dla każdego klienta jego umowy z okresem, uwagami i sprzętem (nazwa + kod). */
export function buildPrintHtml(result: TravelAgencyResult, fileName: string | null, printedAt: Date): string {
  const clients = new Set(result.matches.map(m => m.client)).size;

  const body = result.matches
    .map(m => {
      const contracts = m.contracts
        .map(c => {
          const kind = c.source === 'rental' ? 'Wypożyczenie' : 'Rezerwacja';
          const number = c.numer ? ` ${escapeHtml(c.numer)}` : '';
          const period = `${escapeHtml(c.od || '?')} – ${escapeHtml(c.do || '?')}`;
          const notes = c.uwagi ? `<div class="notes">Uwagi: ${escapeHtml(c.uwagi)}</div>` : '';
          const rows = c.items
            .map(i => `<tr><td>${escapeHtml(i.sprzet)}</td><td>${escapeHtml(i.kod)}</td><td>${escapeHtml(i.uwagi)}</td></tr>`)
            .join('');
          return `<div class="contract"><div class="head">${kind}${number} · ${period}</div>${notes}` +
            `<table><thead><tr><th>Sprzęt</th><th>Kod</th><th>Uwagi</th></tr></thead><tbody>${rows}</tbody></table></div>`;
        })
        .join('');
      return `<div class="client"><h2>${escapeHtml(m.participant)}</h2>` +
        `<div class="fs">w FireSnow: ${escapeHtml(m.client)}</div>${contracts}</div>`;
    })
    .join('');

  const source = fileName ? ` · plik: ${escapeHtml(fileName)}` : '';
  return `<!DOCTYPE html><html lang="pl"><head><meta charset="utf-8"><title>Klienci biura podróży</title>` +
    `<style>${PRINT_STYLES}</style></head><body><h1>Klienci biura podróży wypożyczający sprzęt</h1>` +
    `<div class="meta">Wydruk: ${escapeHtml(printedAt.toLocaleString('pl-PL'))}${source} · ` +
    `na liście: ${result.checkedParticipants} · wypożycza: ${clients}</div>${body}</body></html>`;
}

/** Drukuje HTML przez ukryty iframe (bez okna pop-up, które blokują przeglądarki). */
export function printHtml(html: string): void {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden';
  frame.srcdoc = html;
  frame.onload = () => {
    const win = frame.contentWindow;
    if (!win) return;
    win.onafterprint = () => frame.remove();
    win.focus();
    win.print();
  };
  document.body.appendChild(frame);
}
