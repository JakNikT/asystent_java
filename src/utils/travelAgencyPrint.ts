// src/utils/travelAgencyPrint.ts: Wydruk listy klientów biura podróży (plik, klient, umowy, sprzęt z kodami, daty, uwagi)

import type { TravelAgencyFileResult, TravelAgencyResult } from './travelAgencyMatcher';

import { escapeHtml } from './printHtml';

const PRINT_STYLES = `
  body { font-family: Arial, sans-serif; font-size: 12px; color: #000; margin: 16px; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  .meta { color: #444; margin-bottom: 14px; }
  .file { margin-bottom: 20px; }
  .file > h2 { font-size: 16px; margin: 0 0 2px; padding: 4px 8px; background: #ddd; break-after: avoid; }
  .file > .meta { margin: 0 0 8px 8px; }
  .client { break-inside: avoid; border-top: 2px solid #000; padding-top: 6px; margin-bottom: 14px; }
  .client h3 { font-size: 14px; margin: 0; }
  .client .fs { color: #444; margin-bottom: 4px; }
  .contract { margin: 6px 0 0 10px; }
  .contract .head { font-weight: bold; }
  .notes { margin: 2px 0; white-space: pre-wrap; }
  table { border-collapse: collapse; margin-top: 3px; }
  td, th { border: 1px solid #888; padding: 2px 8px; text-align: left; }
`;

const clientsCount = (result: TravelAgencyResult): number => new Set(result.matches.map(m => m.client)).size;

/** Jeden plik: nazwa pliku nad uczestnikami, dla każdego klienta jego umowy z okresem, uwagami i sprzętem (nazwa + kod). */
function buildFileSection({ fileName, result }: TravelAgencyFileResult): string {
  const body = result.matches
    .map(m => {
      const contracts = m.contracts
        .map(c => {
          const kind = c.source === 'rental' ? 'Wypożyczenie' : 'Rezerwacja';
          const number = c.numer ? ` ${escapeHtml(c.numer)}` : '';
          const period = `${escapeHtml(c.od || '?')} – ${escapeHtml(c.do || '?')}`;
          const notes = c.uwagi ? `<div class="notes">Uwagi: ${escapeHtml(c.uwagi)}</div>` : '';
          const rows = c.items
            .map(i => `<tr><td>${escapeHtml(i.sprzet)}</td><td>${escapeHtml(i.kod)}</td></tr>`)
            .join('');
          return `<div class="contract"><div class="head">${kind}${number} · ${period}</div>${notes}` +
            `<table><thead><tr><th>Sprzęt</th><th>Kod</th></tr></thead><tbody>${rows}</tbody></table></div>`;
        })
        .join('');
      return `<div class="client"><h3>${escapeHtml(m.participant)}</h3>` +
        `<div class="fs">w FireSnow: ${escapeHtml(m.client)}</div>${contracts}</div>`;
    })
    .join('');

  const empty = result.matches.length === 0 ? '<p>Nikt z listy nie ma aktualnej rezerwacji ani wypożyczenia.</p>' : '';
  return `<section class="file"><h2>Plik: ${escapeHtml(fileName)}</h2>` +
    `<div class="meta">na liście: ${result.checkedParticipants} · wypożycza: ${clientsCount(result)}</div>${body}${empty}</section>`;
}

/** Pełny dokument HTML do wydruku: sekcje per plik, każda z nazwą pliku nad uczestnikami. */
export function buildPrintHtml(files: TravelAgencyFileResult[], printedAt: Date): string {
  return `<!DOCTYPE html><html lang="pl"><head><meta charset="utf-8"><title>Klienci biura podróży</title>` +
    `<style>${PRINT_STYLES}</style></head><body><h1>Klienci biura podróży wypożyczający sprzęt</h1>` +
    `<div class="meta">Wydruk: ${escapeHtml(printedAt.toLocaleString('pl-PL'))}</div>` +
    `${files.map(buildFileSection).join('')}</body></html>`;
}
