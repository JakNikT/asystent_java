// src/utils/travelAgencyMatcher.ts: Parser listy uczestników biura podróży (xlsx/xlsm) i dopasowanie do klientów FireSnow

import { unzipSync, strFromU8 } from 'fflate';
import type { ReservationData } from '../types/reservation.types';

const HEADER_NAMES = ['uczestnik', 'uczestnicy'];
// Dopiski w liście biura, które nie są częścią nazwiska
const IGNORED_TOKENS = ['staff'];

/** Normalizacja do porównań: bez polskich znaków, małe litery, same litery/cyfry. */
export function nameTokens(name: string): string[] {
  const tokens = name
    .replace(/\(.*?\)/g, ' ')
    .replace(/[łŁ]/g, 'l')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(t => t && !IGNORED_TOKENS.includes(t));
  return tokens;
}

function parseXml(xml: string): Document {
  return new DOMParser().parseFromString(xml, 'application/xml');
}

/** Tekst komórki/elementu <si> lub <is>: złączone <t> (z pominięciem podglądu fonetycznego <rPh>). */
function richText(el: Element): string {
  let out = '';
  for (const t of Array.from(el.getElementsByTagName('t'))) {
    if (t.parentElement?.localName === 'rPh') continue;
    out += t.textContent ?? '';
  }
  return out;
}

/**
 * Wyciąga imiona i nazwiska z kolumny "Uczestnik" pliku xlsx/xlsm (pierwszy arkusz z takim nagłówkiem).
 * Makra (vbaProject.bin) są ignorowane - czytamy tylko dane.
 */
export function parseParticipantsFromWorkbook(data: Uint8Array): string[] {
  const files = unzipSync(data, {
    filter: f => f.name === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(f.name)
  });

  const shared: string[] = files['xl/sharedStrings.xml']
    ? Array.from(parseXml(strFromU8(files['xl/sharedStrings.xml'])).getElementsByTagName('si')).map(richText)
    : [];

  const sheetNames = Object.keys(files)
    .filter(n => n.startsWith('xl/worksheets/'))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)![1]) - Number(b.match(/(\d+)\.xml$/)![1]));

  for (const sheetName of sheetNames) {
    const cells = Array.from(parseXml(strFromU8(files[sheetName])).getElementsByTagName('c')).map(c => {
      const ref = c.getAttribute('r') ?? '';
      const type = c.getAttribute('t');
      let text = '';
      if (type === 's') {
        text = shared[Number(c.getElementsByTagName('v')[0]?.textContent)] ?? '';
      } else if (type === 'inlineStr') {
        const is = c.getElementsByTagName('is')[0];
        text = is ? richText(is) : '';
      } else {
        text = c.getElementsByTagName('v')[0]?.textContent ?? '';
      }
      return { ref, col: ref.replace(/\d+/g, ''), row: Number(ref.replace(/\D+/g, '')), text: text.trim() };
    });

    const header = cells.find(c => HEADER_NAMES.includes(c.text.toLowerCase()));
    if (!header) continue;

    return cells
      .filter(c => c.col === header.col && c.row > header.row && c.text)
      .map(c => c.text);
  }

  throw new Error('Nie znaleziono kolumny "Uczestnik" w pliku');
}

export interface ContractItem {
  sprzet: string;
  kod: string;
  /** Uwagi pozycji z rezerwacji (np. hotel, waga, skorupa) */
  uwagi: string;
}

/** Jedna umowa (rezerwacja lub wypożyczenie) klienta: wspólne daty i uwagi, pod nimi sprzęt z kodami. */
export interface ContractGroup {
  numer: string;
  source: 'reservation' | 'rental';
  od: string;
  do: string;
  uwagi: string;
  items: ContractItem[];
}

export interface TravelAgencyMatch {
  participant: string;
  /** Nazwa klienta tak jak w FireSnow */
  client: string;
  contracts: ContractGroup[];
}

export interface TravelAgencyResult {
  checkedParticipants: number;
  matches: TravelAgencyMatch[];
}

/**
 * Dopasowanie: zbiór słów imienia i nazwiska jest taki sam (kolejność bez znaczenia - FireSnow
 * trzyma "Nazwisko Imię", lista biura "Imię Nazwisko") albo jeden zbiór zawiera drugi
 * (min. 2 słowa po stronie krótszego), np. nazwisko dwuczłonowe zapisane tylko częściowo.
 */
export function namesMatch(a: string[], b: string[]): boolean {
  if (a.length < 2 || b.length < 2) return false;
  const [small, big] = a.length <= b.length ? [a, b] : [b, a];
  const bigSet = new Set(big);
  return small.every(t => bigSet.has(t));
}

const isoDay = (value: string): string => value.slice(0, 10);

/** Pozycje jednego dokumentu umowy łączymy w jedną umowę; bez numeru dokumentu grupujemy po źródle i datach. */
export function groupByContract(reservations: ReservationData[]): ContractGroup[] {
  const groups = new Map<string, ContractGroup>();
  for (const r of reservations) {
    const source = r.source ?? 'reservation';
    const od = isoDay(r.od ?? '');
    const doDay = isoDay(r.do ?? '');
    const key = r.numer_umowy ? `${source}|${r.numer_umowy}` : `${source}|${od}|${doDay}`;
    const group = groups.get(key) ?? { numer: r.numer_umowy ?? '', source, od, do: doDay, uwagi: '', items: [] };
    // Pozycje jednej umowy mogą mieć różne daty - pokazujemy cały okres (daty ISO porównują się jako tekst)
    if (od && (!group.od || od < group.od)) group.od = od;
    if (doDay && doDay > group.do) group.do = doDay;
    group.uwagi ||= r.uwagi_umowy?.trim() ?? '';
    group.items.push({ sprzet: r.sprzet, kod: r.kod, uwagi: r.uwagi?.trim() ?? '' });
    groups.set(key, group);
  }
  return Array.from(groups.values());
}

export function matchParticipantsToReservations(
  participants: string[],
  reservations: ReservationData[]
): TravelAgencyResult {
  const unique = Array.from(new Set(participants.map(p => p.trim()).filter(Boolean)));

  const byClient = new Map<string, { tokens: string[]; items: ReservationData[] }>();
  for (const r of reservations) {
    const key = r.klient?.trim();
    if (!key) continue;
    const entry = byClient.get(key) ?? { tokens: nameTokens(key), items: [] };
    entry.items.push(r);
    byClient.set(key, entry);
  }

  const matches: TravelAgencyMatch[] = [];
  for (const participant of unique) {
    const tokens = nameTokens(participant);
    for (const [client, entry] of byClient) {
      if (namesMatch(tokens, entry.tokens)) {
        matches.push({ participant, client, contracts: groupByContract(entry.items) });
      }
    }
  }

  return { checkedParticipants: unique.length, matches };
}
