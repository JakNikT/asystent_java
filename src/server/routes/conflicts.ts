/**
 * src/server/routes/conflicts.ts: Route'y współdzielonej listy znanych konfliktów
 */

import express from 'express';
import { conflictController } from '../controllers/conflictController.js';
import { requireEmployeeAuth } from '../middleware/authMiddleware.js';

const router = express.Router();

// Odczyt jest publiczny: konto wylogowane też pokazuje czerwony pasek o nowym konflikcie (przypomnienie o zalogowaniu).
// Lista zawiera wyłącznie skróty (sprzęt + terminy), bez nazwisk i innych danych klientów.
router.get('/baseline', conflictController.getBaseline);

// Zapis (zatwierdzenie nowych konfliktów) - tylko pracownik
router.put('/baseline', requireEmployeeAuth, conflictController.saveBaseline);

export default router;
