// src/utils/conflictPrint.ts: Wydruk szczegółowej listy konfliktów w kalendarzu sprzętu

import type { Conflict, ConflictAnalysisResult } from '../types/conflict.types';
import { SERVICE_BUFFER_DAYS } from './availability';
import { escapeHtml } from './printHtml';

const PRINT_STYLES = `
  body { font-family: Arial, sans-serif; font-size: 12px; color: #000; margin: 16px; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  .meta { color: #444; margin-bottom: 14px; }
  .equipment { break-inside: avoid; border-top: 2px solid #000; padding-top: 6px; margin-bottom: 14px; }
  .equipment h2 { font-size: 14px; margin: 0 0 4px; }
  .conflict { margin: 6px 0 0 10px; }
  .conflict .head { font-weight: bold; }
  table { border-collapse: collapse; margin-top: 3px; }
  td, th { border: 1px solid #888; padding: 2px 8px; text-align: left; }
`;

const day = (d: Date): string => d.toLocaleDateString('pl-PL');

function reservationRow(label: string, r: Conflict['rezerwacja1']): string {
  const kind = r.source === 'rental' ? 'wypożyczenie' : 'rezerwacja';
  return `<tr><td>${label}</td><td>${escapeHtml(r.klient)}</td><td>${kind}</td>` +
    `<td>${day(r.od)} – ${day(r.do)}</td></tr>`;
}

/** Pełny dokument HTML: dla każdego sprzętu z konfliktami wszystkie jego konflikty (obie rezerwacje, daty, przerwa). */
export function buildConflictPrintHtml(result: ConflictAnalysisResult, printedAt: Date): string {
  const body = result.sprzetyZKonfliktami
    .map(info => {
      const conflicts = info.konflikty
        .map((c, i) => {
          const gap = `${c.przerwaDni} ${Math.abs(c.przerwaDni) === 1 ? 'dzień' : 'dni'}`;
          const overlap = c.przerwaDni < 0 ? ' (rezerwacje się nakładają)' : '';
          return `<div class="conflict"><div class="head">Konflikt #${i + 1} · przerwa: ${gap}${overlap}</div>` +
            `<table><thead><tr><th></th><th>Klient</th><th>Typ</th><th>Okres</th></tr></thead><tbody>` +
            `${reservationRow('1', c.rezerwacja1)}${reservationRow('2', c.rezerwacja2)}</tbody></table></div>`;
        })
        .join('');
      return `<div class="equipment"><h2>${escapeHtml(info.sprzet)} (${escapeHtml(info.kod)})</h2>${conflicts}</div>`;
    })
    .join('');

  return `<!DOCTYPE html><html lang="pl"><head><meta charset="utf-8"><title>Konflikty w kalendarzu sprzętu</title>` +
    `<style>${PRINT_STYLES}</style></head><body><h1>Konflikty w kalendarzu sprzętu</h1>` +
    `<div class="meta">Okres: ${day(result.okresOd)} – ${day(result.okresDo)} · bufor serwisowy: ${SERVICE_BUFFER_DAYS} dni · ` +
    `konfliktów: ${result.lacznaLiczbaKonfliktow} · sprzętów z konfliktami: ${result.sprzetyZKonfliktami.length} ` +
    `(z ${result.lacznaLiczbaSprzetow}) · wydruk: ${escapeHtml(printedAt.toLocaleString('pl-PL'))}</div>${body}</body></html>`;
}
