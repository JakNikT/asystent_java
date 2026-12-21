/**
 * src/server/utils/equipmentMapper.ts: Mapowanie danych sprzętu z FireSnow
 * Konwersja danych z FireSnow API na format aplikacji
 */

import logger from '../config/logger.js';
import type { FireSnowEquipment, Equipment } from '../types/services.types.js';
import type { ReturnedEquipmentCategory } from '../../types/reservation.types.js';

/**
 * Typ dla mapowania typu i kategorii sprzętu
 */
interface EquipmentTypeMapping {
    TYP_SPRZETU: 'NARTY' | 'BUTY' | 'DESKI' | 'BUTY_SNOWBOARD';
    KATEGORIA: 'VIP' | 'TOP' | 'JUNIOR' | 'DOROSLE' | '';
}

function findEquipmentTypeByGroupId(groupId: number | null | undefined): EquipmentTypeMapping | undefined {
    switch (groupId) {
        // NARTY - TOP
        case 130615: // TOP27
        case 82293:  // TOP (26)
            return { TYP_SPRZETU: 'NARTY', KATEGORIA: 'TOP' };

        // NARTY - VIP
        case 130679: // VIP27
        case 82412:  // VIP (26)
            return { TYP_SPRZETU: 'NARTY', KATEGORIA: 'VIP' };

        // NARTY - JUNIOR
        case 131174: // NJR27
        case 82758:  // JUNIOR (26)
            return { TYP_SPRZETU: 'NARTY', KATEGORIA: 'JUNIOR' };

        // BUTY - DOROSLE
        case 131361: // DR27
        case 82738:  // BUTY DOROSLE (26)
            return { TYP_SPRZETU: 'BUTY', KATEGORIA: 'DOROSLE' };

        // BUTY - JUNIOR
        case 131364: // JR27
        case 82827:  // BUTY JUNIOR (26)
            return { TYP_SPRZETU: 'BUTY', KATEGORIA: 'JUNIOR' };

        // SNOWBOARD - DESKI
        case 131534: // DESKI27
        case 83762:  // DESKI (26)
            return { TYP_SPRZETU: 'DESKI', KATEGORIA: '' };

        // SNOWBOARD - BUTY S
        case 131533: // BUTY S27
        case 83760:  // BUTY S (26)
            return { TYP_SPRZETU: 'BUTY_SNOWBOARD', KATEGORIA: '' };
    }
    return undefined;
}

function categoryByGroupId(groupId: number | null): ReturnedEquipmentCategory | null {
    switch (findEquipmentTypeByGroupId(groupId)?.TYP_SPRZETU) {
        case 'NARTY': return 'narty';
        case 'DESKI': return 'deski';
        case 'BUTY':
        case 'BUTY_SNOWBOARD': return 'buty';
    }

    switch (groupId) {
        case 82291:
        case 85528: return 'narty';
        case 82737: return 'buty';
        case 85813: return 'deski';
        default: return null;
    }
}

export function mapReturnedEquipmentCategory(groupId: number | null, parentGroupId: number | null): ReturnedEquipmentCategory | null {
    return categoryByGroupId(groupId) ?? categoryByGroupId(parentGroupId);
}

/**
 * Mapuje ID grupy z FireSnow na TYP_SPRZETU i KATEGORIA
 * Mapuje bezpośrednio po parentGroupId (parent grup podrzędnych)
 */
export function mapGroupToEquipmentType(
    subGroupId: number | undefined,
    parentGroupId: number | undefined,
    parentGroupName?: string
): EquipmentTypeMapping {
    const byId = findEquipmentTypeByGroupId(parentGroupId);
    if (byId) return byId;

    // Fallback po nazwie grupy (zabezpieczenie na kolejne sezony)
    if (parentGroupName) {
        const nameUpper = parentGroupName.toUpperCase().trim();
        if (nameUpper.includes('TOP')) {
            return { TYP_SPRZETU: 'NARTY', KATEGORIA: 'TOP' };
        }
        if (nameUpper.includes('VIP')) {
            return { TYP_SPRZETU: 'NARTY', KATEGORIA: 'VIP' };
        }
        if (nameUpper.includes('NJR') || nameUpper.includes('NARTY J')) {
            return { TYP_SPRZETU: 'NARTY', KATEGORIA: 'JUNIOR' };
        }
        if (nameUpper.includes('DR') || nameUpper.includes('DOROSL') || nameUpper.includes('DOROSŁ')) {
            return { TYP_SPRZETU: 'BUTY', KATEGORIA: 'DOROSLE' };
        }
        if (nameUpper.includes('JR') || nameUpper.includes('JUNIOR')) {
            return { TYP_SPRZETU: 'BUTY', KATEGORIA: 'JUNIOR' };
        }
        if (nameUpper.includes('DESKI') || nameUpper.includes('SNOWBOARD DESKI')) {
            return { TYP_SPRZETU: 'DESKI', KATEGORIA: '' };
        }
        if (nameUpper.includes('BUTY S') || nameUpper.includes('SNOWBOARD BUTY')) {
            return { TYP_SPRZETU: 'BUTY_SNOWBOARD', KATEGORIA: '' };
        }
    }

    // Domyślnie (nie powinno się zdarzyć, ale na wszelki wypadek)
    logger.warn('src/server/utils/equipmentMapper.ts: Nieznany parentGroupId/parentGroupName:', { parentGroupId, subGroupId, parentGroupName });
    return { TYP_SPRZETU: 'NARTY', KATEGORIA: '' };
}

/**
 * Wyciąga płeć z pola POZIOM
 * Parsowanie płci z poziomu (4m→M, 4k→K, 4k/5m→U, 1-2u→U)
 */
export function extractPlecFromPoziom(poziomText: string | null | undefined): 'M' | 'K' | 'U' {
    if (!poziomText) return 'U';

    const clean = poziomText.trim().toLowerCase();

    // Format unisex z zakresem: "1-2u"
    if (/^\d+-\d+u$/i.test(clean)) return 'U';

    // Format unisex: "4k/5m" lub "5m/4k"
    if (clean.includes('/') && (clean.includes('m') || clean.includes('k'))) {
        return 'U';
    }

    // Format męski: "4m"
    if (clean.endsWith('m') && !clean.includes('k')) return 'M';

    // Format kobiecy: "4k"
    if (clean.endsWith('k') && !clean.includes('m')) return 'K';

    // Domyślnie unisex
    return 'U';
}

/**
 * Wynik parsowania nazwy sprzętu
 */
interface ParsedEquipmentName {
    NAZWA: string;  // Marka + model (bez długości, rozmiaru, roku, kodu, typu)
    DLUGOSC: number | null;
    ROK: number | null;
    NUMER: number | null;  // Numer sztuki z nazwy (//09, /09, #09)
}

/**
 * Parsuje nazwę sprzętu z FireSnow
 * Wyciąganie marki, modelu, długości/rozmiaru i roku z nazwy
 * Usuwa z nazwy: typ sprzętu (NARTY, BUTY), długość (144cm), rozmiar butów (rozm23), rok (/2025), numer narty (//01, /01, #01)
 */
export function parseEquipmentName(nazwa: string | null | undefined): ParsedEquipmentName {
    const result: ParsedEquipmentName = {
        NAZWA: '',  // Marka + model (bez długości, rozmiaru, roku, kodu, typu)
        DLUGOSC: null,
        ROK: null,
        NUMER: null
    };

    if (!nazwa) return result;

    let cleanName = nazwa.trim();

    // Usuń typ sprzętu z początku (NARTY, BUTY, DESKI, etc.)
    cleanName = cleanName.replace(/^(NARTY|BUTY|DESKI|DESKA|BUTY\s+SNOWBOARD)\s+/i, '');

    // Wyciągnij rozmiar butów (np. "rozm23", "rozm 23", "rozm23,5", "rozm 23,5")
    // Priorytet: najpierw sprawdź rozmiar butów, potem długość nart
    const bootSizeMatch = cleanName.match(/rozm\s*(\d+)(?:[,.](\d+))?/i);
    if (bootSizeMatch) {
        const wholePart = parseInt(bootSizeMatch[1]!);
        const decimalPart = bootSizeMatch[2] ? parseInt(bootSizeMatch[2]) : 0;
        // Jeśli jest część dziesiętna, zapisz jako liczbę zmiennoprzecinkową
        if (decimalPart > 0) {
            // Jeśli część dziesiętna ma 1 cyfrę, dziel przez 10 (np. 5 → 0.5)
            // Jeśli ma 2 cyfry, dziel przez 100 (np. 50 → 0.50)
            const divisor = decimalPart < 10 ? 10 : 100;
            result.DLUGOSC = wholePart + (decimalPart / divisor);
        } else {
            result.DLUGOSC = wholePart;
        }
        // Usuń rozmiar z nazwy (cały wzorzec: "rozm23", "rozm 23", "rozm23,5", "rozm 23,5")
        cleanName = cleanName.replace(/rozm\s*\d+(?:[,.]\d+)?/gi, ' ').trim();
    } else {
        // Jeśli nie znaleziono rozmiaru butów, szukaj długości nart (np. "144cm", "156cm" lub "144")
        const lengthMatch = cleanName.match(/(\d{2,4})\s*cm/i) || cleanName.match(/\s(\d{2,4})\s/);
        if (lengthMatch) {
            result.DLUGOSC = parseInt(lengthMatch[1]!);
            // Usuń długość z nazwy (obsługuje różne formaty: "156cm", " 156cm ", "156 cm")
            cleanName = cleanName.replace(/\s*\d{2,4}\s*cm\s*/i, ' ').replace(/\s+\d{2,4}\s+/g, ' ');
        }
    }

    // WAŻNE: Najpierw wyciągnij rok (4 cyfry po "/") - to musi być PRZED usuwaniem numerów nart
    const yearMatch = cleanName.match(/\/(\d{4})(?!\d)/);
    if (yearMatch) {
        result.ROK = parseInt(yearMatch[1]!);
        // Usuń rok z nazwy
        cleanName = cleanName.replace(/\s*\/\d{4}(?!\d)\s*/g, ' ');
    }

    // Wyciągnij numer sztuki (np. "//09" → 9) przed jego usunięciem z nazwy
    const itemNumberMatch = cleanName.match(/(?:\/\/|\/|#)(\d{2,3})(?!\d)/);
    if (itemNumberMatch) {
        result.NUMER = parseInt(itemNumberMatch[1]!, 10);
    }

    // Usuń numery nart w różnych formatach (2-3 cyfry po "//", "/" lub "#")
    cleanName = cleanName.replace(/\s*\/\/\d{2,3}(?!\d)\s*/g, ' ');  // "//01", "//123"
    cleanName = cleanName.replace(/\s*\/\d{2,3}(?!\d)\s*/g, ' ');    // "/01", "/123" (ale nie "/2025" bo już usunięte)
    cleanName = cleanName.replace(/\s*#\d{2,3}(?!\d)\s*/g, ' ');     // "#01", "#123"

    // Usuń dodatkowe spacje i trim
    result.NAZWA = cleanName.replace(/\s+/g, ' ').trim();

    return result;
}

/**
 * Mapuje dane z FireSnow API na format SkiData aplikacji
 */
export function mapFireSnowToSkiData(fireSnowItem: FireSnowEquipment): Equipment {
    // Mapuj grupę na TYP_SPRZETU i KATEGORIA
    const typeMapping = mapGroupToEquipmentType(
        fireSnowItem.sub_group_id as number | undefined,
        fireSnowItem.parent_group_id as number | undefined,
        fireSnowItem.parent_group_name as string | undefined
    );

    // Wyciągnij płeć z poziomu (sprawdź obie wersje: poziom i POZIOM)
    const poziomValue = fireSnowItem.poziom || fireSnowItem.POZIOM || '';
    const plec = extractPlecFromPoziom(poziomValue);

    // Parsuj nazwę sprzętu (sprawdź obie wersje: nazwa_sprzetu i NAZWA_SPRZETU)
    const nazwaValue = fireSnowItem.nazwa_sprzetu || '';
    const parsedName = parseEquipmentName(nazwaValue);

    // Generuj ID w formacie: N-{obiekt_id}, B-{obiekt_id}, D-{obiekt_id}, BS-{obiekt_id}
    let idPrefix = 'N';
    if (typeMapping.TYP_SPRZETU === 'BUTY') idPrefix = 'B';
    else if (typeMapping.TYP_SPRZETU === 'DESKI') idPrefix = 'D';
    else if (typeMapping.TYP_SPRZETU === 'BUTY_SNOWBOARD') idPrefix = 'BS';

    const obiektId = fireSnowItem.obiekt_id ? String(fireSnowItem.obiekt_id) : '0';
    const id = `${idPrefix}-${obiektId.padStart(4, '0')}`;

    // Rozdziel nazwę na markę (pierwsze słowo) i model (reszta)
    const words = parsedName.NAZWA.split(/\s+/).filter(w => w.trim() !== '');
    const marka = words[0] || '';  // Pierwsze słowo to marka
    const model = words.slice(1).join(' ') || '';  // Reszta to model

    // Dodaj rok do modelu jeśli istnieje (format: "SHAPE 3.0 (2025)")
    const modelWithYear = parsedName.ROK
        ? `${model} (${parsedName.ROK})`
        : model;

    // Mapuj dane
    return {
        ID: id,
        TYP_SPRZETU: typeMapping.TYP_SPRZETU,
        KATEGORIA: typeMapping.KATEGORIA,
        MARKA: marka,  // Tylko pierwsze słowo (np. "HEAD")
        MODEL: modelWithYear,  // Reszta + rocznik (np. "SHAPE 3.0 (2025)")
        DLUGOSC: parsedName.DLUGOSC || 0,
        NUMER: parsedName.NUMER ?? undefined,
        ILOSC: 1,  // Zawsze 1 (każda sztuka osobno)
        POZIOM: poziomValue,
        PLEC: plec,
        WAGA_MIN: fireSnowItem.waga_min || fireSnowItem.WAGA_MIN,
        WAGA_MAX: fireSnowItem.waga_max || fireSnowItem.WAGA_MAX,
        WZROST_MIN: fireSnowItem.wzrost_min || fireSnowItem.WZROST_MIN,
        WZROST_MAX: fireSnowItem.wzrost_max || fireSnowItem.WZROST_MAX,
        PRZEZNACZENIE: fireSnowItem.przeznaczenie || fireSnowItem.PRZEZNACZENIE || '',
        ATUTY: (fireSnowItem.typ as string) || fireSnowItem.ATUTY || '',  // PARAM7 to typ/atuty
        KOD: fireSnowItem.kod || fireSnowItem.KOD || ''
    };
}






