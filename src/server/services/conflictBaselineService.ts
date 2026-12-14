/**
 * src/server/services/conflictBaselineService.ts: Współdzielona lista "znanych" konfliktów w kalendarzu sprzętu
 * Zapisywana w pliku JSON, więc wszystkie urządzenia pracowników widzą ten sam stan (zapisanie nowych konfliktów
 * na jednym urządzeniu wyłącza czerwony pasek na pozostałych).
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import logger from '../config/logger.js';

export interface ConflictBaseline {
    keys: string[];
    savedAt: string;
}

// Klucze to krótkie skróty konfliktów (14 znaków); limit trzyma żądanie PUT w granicach 100 kB parsera JSON
export const MAX_BASELINE_KEYS = 5000;
const MAX_KEY_LENGTH = 64;

/**
 * Waliduje listę kluczy z żądania lub pliku. Zwraca unikalne klucze albo null, gdy dane są niepoprawne.
 */
export function parseBaselineKeys(value: unknown): string[] | null {
    if (!Array.isArray(value) || value.length > MAX_BASELINE_KEYS) return null;
    if (!value.every(key => typeof key === 'string' && key.length > 0 && key.length <= MAX_KEY_LENGTH)) return null;
    return [...new Set(value as string[])];
}

export function createConflictBaselineStore(filePath: string) {
    let writeQueue: Promise<void> = Promise.resolve();

    return {
        /** null = nigdy nie zapisano (pierwsze uruchomienie) albo plik jest uszkodzony */
        async read(): Promise<ConflictBaseline | null> {
            let raw: string;
            try {
                raw = await fs.readFile(filePath, 'utf8');
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
                throw error;
            }

            try {
                const parsed = JSON.parse(raw) as Partial<ConflictBaseline>;
                const keys = parseBaselineKeys(parsed.keys);
                if (keys && typeof parsed.savedAt === 'string') return { keys, savedAt: parsed.savedAt };
            } catch {
                // przechodzi do ostrzeżenia poniżej
            }
            logger.warn('conflictBaselineService: Uszkodzony plik znanych konfliktów - traktuję jak brak zapisu', { filePath });
            return null;
        },
        async write(keys: string[]): Promise<ConflictBaseline> {
            const baseline: ConflictBaseline = { keys, savedAt: new Date().toISOString() };
            // Zapisy idą jeden po drugim: równoległy rename na ten sam plik kończy się na Windowsie błędem EPERM
            const result = writeQueue.then(async () => {
                await fs.mkdir(path.dirname(filePath), { recursive: true });
                // Zapis przez plik tymczasowy + rename: przerwany zapis nie zostawia uciętego JSON-a
                const tmp = `${filePath}.${process.pid}.tmp`;
                await fs.writeFile(tmp, JSON.stringify(baseline), 'utf8');
                await fs.rename(tmp, filePath);
                return baseline;
            });
            writeQueue = result.then(() => undefined, () => undefined);
            return result;
        }
    };
}

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../');

export const conflictBaselineStore = createConflictBaselineStore(path.join(rootDir, 'data', 'conflict-baseline.json'));
