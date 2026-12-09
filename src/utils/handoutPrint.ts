// src/utils/handoutPrint.ts: Wydruk sprzętu do wydania w wybranym dniu (klient, okres, sprzęt z kodami, pole "wydano")

import { escapeHtml } from './printHtml';

export interface HandoutPrintClient {
  klient: string;
  /** Okres rezerwacji w postaci gotowej do wyświetlenia */
  period: string;
  items: Array<{ sprzet: string; kod: string }>;
}

const PRINT_STYLES = `
  body { font-family: Arial, sans-serif; font-size: 12px; color: #000; margin: 16px; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  .meta { color: #444; margin-bottom: 14px; }
  .client { break-inside: avoid; border-top: 2px solid #000; padding-top: 6px; margin-bottom: 14px; }
  .client h2 { font-size: 14px; margin: 0; }
  .client .period { color: #444; margin-bottom: 4px; }
  table { border-collapse: collapse; margin-top: 3px; }
  td, th { border: 1px solid #888; padding: 2px 8px; text-align: left; }
  td.done { width: 50px; text-align: center; }
`;

/** Pełny dokument HTML do wydruku: dla każdego klienta sprzęt do wydania (nazwa + kod) z polem do odhaczenia. */
export function buildHandoutPrintHtml(dateLabel: string, clients: HandoutPrintClient[], printedAt: Date): string {
  const totalItems = clients.reduce((sum, c) => sum + c.items.length, 0);

  const body = clients
    .map(c => {
      const rows = c.items
        .map(i => `<tr><td>${escapeHtml(i.sprzet)}</td><td>${escapeHtml(i.kod)}</td><td class="done">☐</td></tr>`)
        .join('');
      return `<div class="client"><h2>${escapeHtml(c.klient)}</h2><div class="period">${escapeHtml(c.period)}</div>` +
        `<table><thead><tr><th>Sprzęt</th><th>Kod</th><th>Wydano</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    })
    .join('');

  return `<!DOCTYPE html><html lang="pl"><head><meta charset="utf-8"><title>Sprzęt do wydania</title>` +
    `<style>${PRINT_STYLES}</style></head><body><h1>Sprzęt do wydania - ${escapeHtml(dateLabel)}</h1>` +
    `<div class="meta">Wydruk: ${escapeHtml(printedAt.toLocaleString('pl-PL'))} · klientów: ${clients.length} · ` +
    `pozycji: ${totalItems}</div>${body}</body></html>`;
}
