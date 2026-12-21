/**
 * src/server/controllers/rentalController.ts: Kontroler do obsługi wypożyczeń
 */

import { rentalService } from '../services/rentalService.js';
import type { NextFunction } from 'express';
import type { AppRequest, AppResponse } from '../types/express.types.js';

export const rentalController = {
    async getReturnedEquipment(req: AppRequest<unknown, unknown, unknown, { date?: unknown }>, res: AppResponse, next: NextFunction): Promise<void> {
        const { date } = req.query;
        if (
            typeof date !== 'string' ||
            !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
            date.startsWith('0000') ||
            new Date(`${date}T00:00:00Z`).toJSON()?.slice(0, 10) !== date
        ) {
            res.status(400).json({ error: 'Podaj prawidłową datę w formacie YYYY-MM-DD' });
            return;
        }

        try {
            res.json(await rentalService.getReturnedEquipment(date));
        } catch (error) {
            next(error);
        }
    },

    /**
     * Pobiera aktywne wypożyczenia
     */
    async getActive(_req: AppRequest, res: AppResponse, next: NextFunction): Promise<void> {
        try {
            const data = await rentalService.getActive();
            res.json(data);
        } catch (error) {
            next(error);
        }
    },

    /**
     * Pobiera przeszłe wypożyczenia
     */
    async getPast(_req: AppRequest, res: AppResponse, next: NextFunction): Promise<void> {
        try {
            const data = await rentalService.getPast();
            res.json(data);
        } catch (error) {
            next(error);
        }
    }
};






