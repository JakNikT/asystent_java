/**
 * src/server/routes/conflicts.ts: Route'y współdzielonej listy znanych konfliktów
 */

import express from 'express';
import { conflictController } from '../controllers/conflictController.js';
import { requireEmployeeAuth } from '../middleware/authMiddleware.js';

const router = express.Router();

// Konflikty dotyczą danych klientów - tylko pracownik
router.use(requireEmployeeAuth);

router.get('/baseline', conflictController.getBaseline);
router.put('/baseline', conflictController.saveBaseline);

export default router;
