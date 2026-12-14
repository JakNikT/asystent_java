/**
 * src/server/controllers/conflictController.ts: Kontroler współdzielonej listy znanych konfliktów
 */

import type { NextFunction } from 'express';
import { conflictBaselineStore, parseBaselineKeys } from '../services/conflictBaselineService.js';
import type { AppRequest, AppResponse } from '../types/express.types.js';

interface SaveBaselineBody {
    keys?: unknown;
}

export const conflictController = {
    /**
     * GET /api/konflikty/baseline
     * keys = null oznacza, że lista nigdy nie była zapisana
     */
    async getBaseline(_req: AppRequest, res: AppResponse, next: NextFunction): Promise<void> {
        try {
            const baseline = await conflictBaselineStore.read();
            res.json({ keys: baseline?.keys ?? null, savedAt: baseline?.savedAt ?? null });
        } catch (error) {
            next(error);
        }
    },

    /**
     * PUT /api/konflikty/baseline  { keys: string[] }
     * Zastępuje listę znanych konfliktów (przycisk "Zapisz nowe konflikty")
     */
    async saveBaseline(req: AppRequest<unknown, unknown, SaveBaselineBody>, res: AppResponse, next: NextFunction): Promise<void> {
        try {
            const keys = parseBaselineKeys(req.body?.keys);
            if (!keys) {
                res.status(400).json({ error: 'Pole "keys" musi być tablicą krótkich tekstów (maks. 5000)' });
                return;
            }
            const baseline = await conflictBaselineStore.write(keys);
            res.json({ keys: baseline.keys, savedAt: baseline.savedAt });
        } catch (error) {
            next(error);
        }
    }
};
