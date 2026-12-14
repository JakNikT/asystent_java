/**
 * src/services/conflictBaselineClient.ts: Klient API współdzielonej listy znanych konfliktów
 */

import { AuthService } from './authService';
import { parseApiError } from '../utils/apiErrorHandler';

const BASELINE_URL = '/api/konflikty/baseline';

export interface RemoteConflictBaseline {
  /** null = lista nigdy nie była zapisana (pierwsze uruchomienie) */
  keys: string[] | null;
  savedAt: string | null;
}

export async function fetchConflictBaseline(): Promise<RemoteConflictBaseline> {
  const response = await AuthService.fetch(BASELINE_URL);
  if (!response.ok) throw new Error(await parseApiError(response));
  return await response.json() as RemoteConflictBaseline;
}

export async function saveConflictBaseline(keys: string[]): Promise<void> {
  const response = await AuthService.fetch(BASELINE_URL, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ keys })
  });
  if (!response.ok) throw new Error(await parseApiError(response));
}
