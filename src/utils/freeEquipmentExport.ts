// src/utils/freeEquipmentExport.ts: Zapis (CSV) i wydruk listy wolnego sprzętu z wyborem grup i kolumn

export const EXPORT_COLUMNS = [
  { key: 'marka', label: 'Marka' },
  { key: 'model', label: 'Model' },
  { key: 'dlugosc', label: 'Długość' },
  { key: 'wolne', label: 'Wolne' },
  { key: 'numeryWolne', label: 'Numery wolne' },
  { key: 'numeryZajete', label: 'Numery zajęte' },
] as const;

export type ExportColumnKey = (typeof EXPORT_COLUMNS)[number]['key'];

export type ExportRow = Record<ExportColumnKey, string>;

export interface ExportGroup {
  label: string;
  rows: ExportRow[];
}

// Etykiety grup zaczynają się od emoji - w pliku i na wydruku zostaje sam tekst
const plainLabel = (label: string): string => label.replace(/^[^\p{L}\p{N}]+/u, '');

const escapeHtml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const escapeCsv = (value: string): string => (/[;"\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

const selectedColumns = (columns: ExportColumnKey[]) => EXPORT_COLUMNS.filter(c => columns.includes(c.key));

// Średnik + BOM: polski Excel otwiera taki plik poprawnie (kolumny, polskie znaki)
export const buildCsv = (groups: ExportGroup[], columns: ExportColumnKey[]): string => {
  const cols = selectedColumns(columns);
  const lines = [['Grupa', ...cols.map(c => c.label)].map(escapeCsv).join(';')];
  for (const group of groups) {
    for (const row of group.rows) {
      // Excel zamienia "2/6" na datę - formuła ="2/6" wymusza tekst
      lines.push([plainLabel(group.label), ...cols.map(c => (c.key === 'wolne' ? `="${row[c.key]}"` : row[c.key]))].map(escapeCsv).join(';'));
    }
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
};

export const downloadCsv = (groups: ExportGroup[], columns: ExportColumnKey[]): void => {
  const blob = new Blob([buildCsv(groups, columns)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `wolny_sprzet_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
};

// Zwraca false, gdy przeglądarka zablokowała okno wydruku
export const printGroups = (groups: ExportGroup[], columns: ExportColumnKey[]): boolean => {
  const cols = selectedColumns(columns);
  const sections = groups
    .map(group => {
      const head = cols.map(c => `<th>${c.label}</th>`).join('');
      const body = group.rows
        .map(row => `<tr>${cols.map(c => `<td>${escapeHtml(row[c.key])}</td>`).join('')}</tr>`)
        .join('');
      return `<h2>${escapeHtml(plainLabel(group.label))}</h2><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
    })
    .join('');

  const win = window.open('', '_blank');
  if (!win) return false;
  win.document.write(`<!DOCTYPE html><html lang="pl"><head><meta charset="utf-8"><title>Wolny sprzęt</title>
<style>
body{font-family:Arial,sans-serif;font-size:12px;color:#000;margin:16px}
h1{font-size:18px;margin:0 0 4px}
p{margin:0 0 12px;color:#555}
h2{font-size:14px;margin:16px 0 4px;break-after:avoid}
table{border-collapse:collapse;width:100%}
th,td{border:1px solid #999;padding:3px 6px;text-align:left;vertical-align:top}
th{background:#eee}
tr{break-inside:avoid}
</style></head><body>
<h1>Wolny sprzęt</h1><p>${new Date().toLocaleString('pl-PL')}</p>${sections}</body></html>`);
  win.document.close();
  win.focus();
  win.print();
  return true;
};
