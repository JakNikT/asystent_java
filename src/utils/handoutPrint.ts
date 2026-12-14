// src/utils/handoutPrint.ts: Wydruk sprzętu do wydania w wybranym dniu (klient, okres, sprzęt z kodami, pole "wydano")

import { escapeHtml } from './printHtml';

export interface HandoutPrintClient {
  klient: string;
  /** Okres rezerwacji w postaci gotowej do wyświetlenia */
  period: string;
  /** Uwagi z umowy (puste = brak) */
  uwagi: string;
  /** Wartość umowy po rabatach */
  total: number;
  /** Wpłacona kwota (zaliczki) */
  paid: number;
  /** Czy znamy płatność; false = na wydruku "brak danych" zamiast mylącego 0,00 zł */
  hasMoney: boolean;
  items: Array<{ sprzet: string; kod: string }>;
}

const PRINT_STYLES = `
  body { font-family: Arial, sans-serif; font-size: 12px; color: #000; margin: 16px; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  .meta { color: #444; margin-bottom: 14px; }
  .client { break-inside: avoid; border-top: 2px solid #000; padding-top: 6px; margin-bottom: 14px; }
  .client .top { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; }
  .client h2 { font-size: 14px; margin: 0; }
  .client .money { font-weight: bold; white-space: nowrap; }
  .client .period { color: #444; margin-bottom: 4px; }
  .client .notes { margin: 2px 0 4px; white-space: pre-wrap; }
  table { border-collapse: collapse; margin-top: 3px; }
  td, th { border: 1px solid #888; padding: 2px 8px; text-align: left; }
  td.done { width: 50px; text-align: center; }
`;

const formatMoney = (amount: number): string => `${amount.toFixed(2).replace('.', ',')} zł`;

/** Pełny dokument HTML do wydruku: dla każdego klienta kwoty, uwagi z umowy i sprzęt do wydania (nazwa + kod) z polem do odhaczenia. */
export function buildHandoutPrintHtml(dateLabel: string, clients: HandoutPrintClient[], printedAt: Date): string {
  const totalItems = clients.reduce((sum, c) => sum + c.items.length, 0);

  const body = clients
    .map(c => {
      const rows = c.items
        .map(i => `<tr><td>${escapeHtml(i.sprzet)}</td><td>${escapeHtml(i.kod)}</td><td class="done">☐</td></tr>`)
        .join('');
      const remaining = Math.max(0, c.total - c.paid);
      const money = c.hasMoney
        ? `wpłacono ${formatMoney(c.paid)} · pozostało do zapłaty ${formatMoney(remaining)}`
        : 'płatność: brak danych';
      const notes = c.uwagi ? `<div class="notes">Uwagi: ${escapeHtml(c.uwagi)}</div>` : '';
      return `<div class="client"><div class="top"><h2>${escapeHtml(c.klient)}</h2><span class="money">${money}</span></div>` +
        `<div class="period">${escapeHtml(c.period)}</div>${notes}` +
        `<table><thead><tr><th>Sprzęt</th><th>Kod</th><th>Wydano</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    })
    .join('');

  return `<!DOCTYPE html><html lang="pl"><head><meta charset="utf-8"><title>Sprzęt do wydania</title>` +
    `<style>${PRINT_STYLES}</style></head><body><h1>Sprzęt do wydania - ${escapeHtml(dateLabel)}</h1>` +
    `<div class="meta">Wydruk: ${escapeHtml(printedAt.toLocaleString('pl-PL'))} · klientów: ${clients.length} · ` +
    `pozycji: ${totalItems}</div>${body}</body></html>`;
}
