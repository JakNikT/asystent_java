// @vitest-environment node
/**
 * src/test/conflictBaselineStore.test.ts: plikowy magazyn znanych konfliktów i walidacja kluczy
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

vi.mock('../server/config/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}));

import { createConflictBaselineStore, parseBaselineKeys, MAX_BASELINE_KEYS } from '../server/services/conflictBaselineService';

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'conflict-baseline-'));
  file = path.join(dir, 'nested', 'baseline.json');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('conflictBaselineStore', () => {
  it('brak pliku = null (pierwsze uruchomienie), a zapis tworzy katalog i daje się odczytać', async () => {
    const store = createConflictBaselineStore(file);
    expect(await store.read()).toBeNull();

    const saved = await store.write(['aaa', 'bbb']);
    expect(saved.keys).toEqual(['aaa', 'bbb']);
    expect(await store.read()).toEqual(saved);
  });

  it('kolejny zapis zastępuje listę, a zapisana pusta lista to nie null', async () => {
    const store = createConflictBaselineStore(file);
    await store.write(['aaa']);
    await store.write([]);
    expect((await store.read())?.keys).toEqual([]);
  });

  it('równoległe zapisy nie psują pliku i nie zostawiają plików tymczasowych', async () => {
    const store = createConflictBaselineStore(file);
    await Promise.all([store.write(['a']), store.write(['b']), store.write(['c'])]);
    expect(['a', 'b', 'c']).toContain((await store.read())?.keys[0]);
    expect(await readdir(path.dirname(file))).toEqual(['baseline.json']);
  });

  it('uszkodzony plik jest traktowany jak brak zapisu zamiast rzucać błąd', async () => {
    const store = createConflictBaselineStore(file);
    await store.write(['aaa']);
    await writeFile(file, '{ucięty json', 'utf8');
    expect(await store.read()).toBeNull();
  });
});

describe('parseBaselineKeys', () => {
  it('przyjmuje tablicę tekstów i usuwa duplikaty', () => {
    expect(parseBaselineKeys(['a', 'b', 'a'])).toEqual(['a', 'b']);
    expect(parseBaselineKeys([])).toEqual([]);
  });

  it('odrzuca nie-tablice, nie-teksty, puste i zbyt długie klucze oraz zbyt długą listę', () => {
    expect(parseBaselineKeys(undefined)).toBeNull();
    expect(parseBaselineKeys('abc')).toBeNull();
    expect(parseBaselineKeys([1])).toBeNull();
    expect(parseBaselineKeys([''])).toBeNull();
    expect(parseBaselineKeys(['x'.repeat(65)])).toBeNull();
    expect(parseBaselineKeys(Array.from({ length: MAX_BASELINE_KEYS + 1 }, (_, i) => String(i)))).toBeNull();
  });
});
