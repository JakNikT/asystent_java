import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import type { SkiData, SearchCriteria, MatchDetails } from '../types/ski.types';
import type { FilterSearchState, FilterKey, FormData } from '../types/dashboard.types';
import type { AvailabilityInfo } from '../types/reservation.types';
import type { FormErrors } from '../utils/formValidation';
import { ReservationApiClient } from '../services/reservationApiClient';
import { SkiEditModal } from './SkiEditModal';
import { useToast, toastService } from '../hooks/useToast';
import { SkiMatchingServiceV2 } from '../services/skiMatchingServiceV2';
import { SkiDataService } from '../services/skiDataService';
import { formatModelName, formatBrandName, extractFlexFromModel } from '../utils/nameFormatter';
import { Input } from './ui/Input';
import { DatePickerButton } from './DatePickerButton';
import { createLogger } from '../utils/logger';
import { ClientPickerBar } from './ClientPickerBar';
import { ClientHistoryPanel } from './ClientHistoryPanel';
import type { ClientGroup } from '../services/historyService';
import {
  validateHeightRealtime,
  validateWeightRealtime,
  validateLevelRealtime
} from '../utils/formValidation';

const logger = createLogger('BrowseSkisComponent');

interface TabInfo {
  id: string;
  label: string;
}

interface BrowseSkisComponentProps {
  allSkis: SkiData[];
  browseCriteria: Partial<SearchCriteria>;
  onBack: () => void;
  initialFilter?: string;
  tabs?: TabInfo[];
  activeTabId?: string;
  onTabChange?: (tabId: string) => void;
  onAddTab?: () => void;
  onRemoveTab?: (tabId: string) => void;
  onRefreshData?: () => Promise<void>;
  isEmployeeMode?: boolean;
  onToggleEmployeeMode?: () => void;
  onCriteriaChange?: (criteria: Partial<SearchCriteria>) => void;
  onFilterSearchChange?: (filterKey: FilterKey, field: 'searchTerm' | 'searchFlex' | 'searchDlugosc', value: string) => void; // NOWE: Callback do aktualizacji stanu wyszukiwania
  filterSearchStates?: Record<FilterKey, FilterSearchState>; // NOWE: Stan pól wyszukiwania z Dashboard
  hasSelectedGroup?: boolean; // NOWE: Czy użytkownik wybrał już grupę
  onGroupSelected?: () => void; // NOWE: Callback wywoływany po wyborze grupy
  formData?: FormData; // NOWE: Dane formularza z datami
  formErrors?: FormErrors; // NOWE: Błędy walidacji formularza
  onDateChange?: (section: 'dateFrom' | 'dateTo', value: string) => void; // NOWE: Callback do aktualizacji dat
  client?: ClientGroup | null; // Klient przypisany do aktywnej karty (osoby)
  onClientChange?: (client: ClientGroup | null) => void;
}

type SortField = 'MARKA' | 'MODEL' | 'DLUGOSC' | 'POZIOM' | 'PRZEZNACZENIE' | 'FLEX';
type SortDirection = 'asc' | 'desc';

/** Zwarta tabela sprzętu przy otwartym panelu historii: minimalne odstępy między kolumnami, zawijanie tekstu, pola filtrów dopasowane do kolumny (rozmiar czcionki bez zmian) */
const HISTORY_PANEL_COMPACT_TABLE =
  '[&_th]:!px-1 [&_td]:!px-1 [&_td]:!py-2 [&_td]:!whitespace-normal [&_th]:!whitespace-normal [&_th_input]:!w-full [&_th_input]:!min-w-0 [&_th_input]:!px-1';

interface SortConfig {
  field: SortField;
  direction: SortDirection;
}

/** Kolumna "Akcja" (przycisk Edytuj) w tabeli - tymczasowo wyłączona */
const SHOW_ACTION_COLUMN = false;

/** Normalizacja nazwy: ignoruje różnice w spacjach i wielkości liter ("HEAD SHAPE 3.0" == "head  shape 3.0") */
const normalizeGroupName = (name: string | undefined | null): string =>
  (name || '').trim().replace(/\s+/g, ' ').toUpperCase();

/**
 * Klucz grupy "ten sam model": marka, model, długość, typ sprzętu i kategoria (nazwy znormalizowane)
 */
const getModelGroupKey = (ski: SkiData): string =>
  [normalizeGroupName(ski.MARKA), normalizeGroupName(ski.MODEL), ski.DLUGOSC || '', ski.TYP_SPRZETU || '', ski.KATEGORIA || ''].join('|');

export const BrowseSkisComponent: React.FC<BrowseSkisComponentProps> = ({
  allSkis,
  browseCriteria,
  onBack,
  initialFilter = 'all',
  tabs = [],
  activeTabId,
  onTabChange,
  onAddTab,
  onRemoveTab,
  onRefreshData,
  isEmployeeMode = false,
  onToggleEmployeeMode,
  onCriteriaChange,
  onFilterSearchChange,
  filterSearchStates,
  hasSelectedGroup = true, // Domyślnie true dla kompatybilności wstecznej
  onGroupSelected,
  formData,
  onDateChange,
  client = null,
  onClientChange
}) => {
  const [sortConfig, setSortConfig] = useState<SortConfig>({
    field: 'DLUGOSC',
    direction: 'asc'
  });

  const [currentPage, setCurrentPage] = useState(1);
  const [availabilityStatuses, setAvailabilityStatuses] = useState<Map<string, AvailabilityInfo>>(new Map());
  const [matchDetails, setMatchDetails] = useState<Map<string, MatchDetails>>(new Map());
  const [expandedCards, setExpandedCards] = useState<Set<string>>(new Set());
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  // Panel historii zajmuje prawą część ekranu: tabela przechodzi w tryb zwarty, żeby mieściła się cała
  const isHistoryPanelOpen = !!client && isHistoryOpen;
  // src/components/BrowseSkisComponent.tsx: Stan dla filtrów długości (mobile view dla VIP/TOP)
  const [selectedLengthFilters, setSelectedLengthFilters] = useState<Set<string>>(new Set());
  // ZMIENIONE: Wyświetl wszystkie wyniki na jednej stronie (paginacja wyłączona)
  // Ustawiono na bardzo dużą liczbę, aby praktycznie wyłączyć paginację
  const itemsPerPage = 10000;


  // NOWY STAN: Filtry typu i kategorii sprzętu - inicjalizuj z initialFilter
  const [activeFilter, setActiveFilter] = useState<string>(initialFilter);

  // Pomocnicze funkcje do pobierania i aktualizowania wartości wyszukiwania dla aktywnego filtra

  // Lokalny stan pól wyszukiwania, który będzie aktualizowany przez callback z Dashboard
  const [localSearchStates, setLocalSearchStates] = useState<Record<FilterKey, FilterSearchState>>({
    all: { searchTerm: '', searchFlex: '', searchDlugosc: '' },
    TOP: { searchTerm: '', searchFlex: '', searchDlugosc: '' },
    VIP: { searchTerm: '', searchFlex: '', searchDlugosc: '' },
    JUNIOR: { searchTerm: '', searchFlex: '', searchDlugosc: '' },
    BUTY_JUNIOR: { searchTerm: '', searchFlex: '', searchDlugosc: '' },
    DOROSLE: { searchTerm: '', searchFlex: '', searchDlugosc: '' },
    DESKI: { searchTerm: '', searchFlex: '', searchDlugosc: '' },
    BUTY_SNOWBOARD: { searchTerm: '', searchFlex: '', searchDlugosc: '' },
  });

  // Synchronizuj lokalny stan z propsami, gdy się zmieniają (w tym przy przełączaniu kart)
  useEffect(() => {
    if (filterSearchStates) {
      logger.info('BrowseSkisComponent: Synchronizuję stan wyszukiwania z propsów dla karty:', activeTabId, filterSearchStates);
      setLocalSearchStates(filterSearchStates);
    } else {
      // Jeśli filterSearchStates nie jest przekazany, użyj domyślnych wartości
      logger.info('BrowseSkisComponent: filterSearchStates nie jest przekazany, używam domyślnych wartości');
      setLocalSearchStates({
        all: { searchTerm: '', searchFlex: '', searchDlugosc: '' },
        TOP: { searchTerm: '', searchFlex: '', searchDlugosc: '' },
        VIP: { searchTerm: '', searchFlex: '', searchDlugosc: '' },
        JUNIOR: { searchTerm: '', searchFlex: '', searchDlugosc: '' },
        BUTY_JUNIOR: { searchTerm: '', searchFlex: '', searchDlugosc: '' },
        DOROSLE: { searchTerm: '', searchFlex: '', searchDlugosc: '' },
        DESKI: { searchTerm: '', searchFlex: '', searchDlugosc: '' },
        BUTY_SNOWBOARD: { searchTerm: '', searchFlex: '', searchDlugosc: '' },
      });
    }
  }, [filterSearchStates, activeTabId]);

  // Pobierz aktualny stan wyszukiwania z lokalnego stanu
  const getLocalSearchState = (): FilterSearchState => {
    const filterKey = activeFilter as FilterKey;
    return localSearchStates[filterKey] || { searchTerm: '', searchFlex: '', searchDlugosc: '' };
  };

  const updateSearchState = (field: 'searchTerm' | 'searchFlex' | 'searchDlugosc', value: string) => {
    const filterKey = activeFilter as FilterKey;

    // Aktualizuj lokalny stan natychmiast
    setLocalSearchStates(prev => ({
      ...prev,
      [filterKey]: {
        ...prev[filterKey],
        [field]: value
      }
    }));

    // Wywołaj callback do Dashboard
    if (onFilterSearchChange) {
      onFilterSearchChange(filterKey, field, value);
    }
  };

  // Zmienna pomocnicza do sprawdzania czy wyświetlamy buty (dla ukrywania kolumn)
  // Dla butów junior, snowboard i dorosłych ukrywamy kolumny: Wzrost, Waga, Poziom, Przeznaczenie, Atuty
  const shouldHideColumns = activeFilter === 'BUTY_JUNIOR' || activeFilter === 'BUTY_SNOWBOARD' || activeFilter === 'DOROSLE';
  // Dla nart junior ukrywamy tylko: Przeznaczenie, Atuty (Wzrost, Waga, Poziom pozostają widoczne)
  const shouldHideJuniorSkiColumns = activeFilter === 'JUNIOR';
  // Widoki "Narty VIP" i "Narty TOP": dostępność pod pozycją (bez osobnej kolumny)
  const isAvailabilityUnderRow = activeFilter === 'VIP' || activeFilter === 'TOP';
  const showAvailabilityColumn = !isAvailabilityUnderRow;

  // Aktualizuj activeFilter gdy initialFilter się zmienia (np. przy przełączaniu między kartami)
  useEffect(() => {
    if (initialFilter) {
      logger.info(`BrowseSkisComponent: Ustawiam aktywny filtr z initialFilter: ${initialFilter}`);
      setActiveFilter(initialFilter);
    }
  }, [initialFilter]);

  // src/components/BrowseSkisComponent.tsx: Wyczyść filtry długości przy zmianie kategorii
  useEffect(() => {
    // Wyczyść filtry długości gdy zmienia się kategoria
    if (selectedLengthFilters.size > 0) {
      logger.info(`BrowseSkisComponent: Czyszczenie filtrów długości przy zmianie kategorii na: ${activeFilter}`);
      setSelectedLengthFilters(new Set());
    }
  }, [activeFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  // Synchronizacja pól edycji z browseCriteria (gdy zmienia się z Dashboard)
  useEffect(() => {
    logger.info('BrowseSkisComponent: Synchronizuję pola edycji z browseCriteria:', browseCriteria);
    setEditWzrost(browseCriteria.wzrost?.toString() || '');
    setEditWaga(browseCriteria.waga?.toString() || '');
    setEditPoziom(browseCriteria.poziom?.toString() || '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [browseCriteria.wzrost, browseCriteria.waga, browseCriteria.poziom]);

  // NOWY STAN: Modal edycji/dodawania
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<'edit' | 'add'>('edit');
  const [selectedSki, setSelectedSki] = useState<SkiData | undefined>(undefined);

  // Toast notifications - używamy useToast hook
  const { showSuccess } = useToast();

  // NOWY STAN: Pola edycji kryteriów (wzrost, waga, poziom)
  const [editWzrost, setEditWzrost] = useState<string>('');
  const [editWaga, setEditWaga] = useState<string>('');
  const [editPoziom, setEditPoziom] = useState<string>('');

  // NOWY STAN: Auto-refresh dostępności
  const [isRefreshingAvailability, setIsRefreshingAvailability] = useState<boolean>(false);
  const [lastRefreshTime, setLastRefreshTime] = useState<Date | null>(null);
  const [autoRefreshEnabled, setAutoRefreshEnabled] = useState<boolean>(true);
  // Ukrywanie zarezerwowanych (czerwonych) numerków; w pełni zajęty sprzęt trafia na koniec tabeli
  const [hideReserved, setHideReserved] = useState<boolean>(false);
  // Błąd pobierania dostępności: zostawia poprzednie kolory, pokazuje baner; ref pozwala zgłosić toast tylko przy przejściu false→true
  const [availabilityError, setAvailabilityError] = useState<boolean>(false);
  const availabilityErrorRef = useRef<boolean>(false);
  // Numer ostatniego żądania - odpowiedź starszego żądania nie nadpisuje nowszego stanu
  const requestIdRef = useRef(0);
  // Daty jako prymitywy: obiekty Date mają nową tożsamość przy każdym renderze rodzica
  const dateFromMs = browseCriteria?.dateFrom?.getTime();
  const dateToMs = browseCriteria?.dateTo?.getTime();

  // Grupy nart tego samego modelu - budowane raz na zmianę allSkis (zamiast filtrowania allSkis w każdym wierszu)
  const skisByModel = useMemo(() => {
    const groups = new Map<string, SkiData[]>();
    for (const s of allSkis) {
      if (!s) continue;
      const key = getModelGroupKey(s);
      const group = groups.get(key);
      if (group) group.push(s);
      else groups.set(key, [s]);
    }
    for (const group of groups.values()) {
      group.sort((a, b) => (a.NUMER ?? Number.MAX_SAFE_INTEGER) - (b.NUMER ?? Number.MAX_SAFE_INTEGER));
    }
    return groups;
  }, [allSkis]);

  // src/components/BrowseSkisComponent.tsx: Funkcja wielokrotnego użytku do ładowania statusów dostępności
  const loadAvailabilityStatuses = useCallback(async () => {
    const myId = ++requestIdRef.current;
    setIsRefreshingAvailability(true);
    const startTime = Date.now();

    const statusMap = new Map<string, AvailabilityInfo>();

    try {
      // Sprawdź czy użytkownik wpisał daty
      const hasUserDates = dateFromMs !== undefined && dateToMs !== undefined;

      if (!hasUserDates) {
        logger.info('BrowseSkisComponent: Brak dat - wszystkie narty dostępne (zielone kwadraciki)');
        setAvailabilityStatuses(new Map());
        availabilityErrorRef.current = false;
        setAvailabilityError(false);
        return;
      }

      // Użyj dat z formularza użytkownika
      const startDate = new Date(dateFromMs);
      const endDate = new Date(dateToMs);


      // Policz ile nart ma kod
      const skisWithCode = allSkis.filter(ski => ski.KOD && ski.KOD !== 'NO_CODE');
      const totalSkis = skisWithCode.length;

      logger.info('═══════════════════════════════════════════════════════');
      logger.info('BrowseSkisComponent: 📋 PRZEGLĄDAJ - Rozpoczęcie sprawdzania dostępności');
      logger.info('BrowseSkisComponent:   Okres:', startDate.toLocaleDateString(), '-', endDate.toLocaleDateString());
      logger.info('BrowseSkisComponent:   Nart do sprawdzenia:', totalSkis);

      // OPTYMALIZACJA: Pobierz dane dostępności RAZ dla całego okresu
      logger.info('BrowseSkisComponent:   Pobieram dane dostępności z API (jedno zapytanie)...');
      const allAvailabilityData = await ReservationApiClient.loadAvailabilityForPeriod(startDate, endDate);
      logger.info(`BrowseSkisComponent:   ✅ Pobrano ${allAvailabilityData.length} pozycji (dostępne dla wszystkich nart)`);
      logger.info('BrowseSkisComponent:   Rozpoczynam sprawdzanie dostępności...');

      let checkedCount = 0;
      let availableCount = 0;
      let warningCount = 0;
      let reservedCount = 0;

      // Sprawdź status dla każdej narty z kodem (NOWY SYSTEM 3-KOLOROWY)
      // Używamy już pobranych danych zamiast pobierać dla każdej narty osobno
      for (const ski of skisWithCode) {
        try {
          checkedCount++;
          // OPTYMALIZACJA: Przekaż już pobrane dane zamiast pobierać ponownie
          const availabilityInfo = await ReservationApiClient.getSkiAvailabilityStatus(
            ski.KOD,
            startDate,
            endDate,
            allAvailabilityData  // Użyj już pobranych danych
          );
          statusMap.set(ski.KOD, availabilityInfo);

          if (availabilityInfo.status === 'available') availableCount++;
          else if (availabilityInfo.status === 'warning') warningCount++;
          else if (availabilityInfo.status === 'reserved') reservedCount++;

          // Loguj co 100 nart (żeby nie spamować konsoli)
          if (checkedCount % 100 === 0 || checkedCount === totalSkis) {
            logger.info(`BrowseSkisComponent:   Postęp: ${checkedCount}/${totalSkis} nart sprawdzonych`);
          }
        } catch (error) {
          logger.error(`BrowseSkisComponent:   ❌ Błąd dla kodu ${ski.KOD}:`, error);
        }
      }

      const duration = Date.now() - startTime;
      logger.info('BrowseSkisComponent:   ✅ Zakończono sprawdzanie dostępności:');
      logger.info('BrowseSkisComponent:      - Sprawdzonych nart:', checkedCount);
      logger.info('BrowseSkisComponent:      - 🟢 Dostępne:', availableCount);
      logger.info('BrowseSkisComponent:      - 🟡 Ostrzeżenie:', warningCount);
      logger.info('BrowseSkisComponent:      - 🔴 Zarezerwowane:', reservedCount);
      logger.info('BrowseSkisComponent:   ⏱️  Czas wykonania:', duration, 'ms');
      logger.info('═══════════════════════════════════════════════════════');

      if (myId !== requestIdRef.current) return;
      setAvailabilityStatuses(statusMap);
      setLastRefreshTime(new Date());
      availabilityErrorRef.current = false;
      setAvailabilityError(false);
    } catch (error) {
      if (myId !== requestIdRef.current) return;
      logger.error('BrowseSkisComponent: ❌ Błąd ładowania statusów dostępności:', error);
      // Poprzedni stan availabilityStatuses zostaje (nie nadpisujemy go pustymi/zielonymi danymi)
      if (!availabilityErrorRef.current) {
        toastService.showError('Nie udało się pobrać dostępności sprzętu');
      }
      availabilityErrorRef.current = true;
      setAvailabilityError(true);
    } finally {
      if (myId === requestIdRef.current) setIsRefreshingAvailability(false);
    }
  }, [allSkis, dateFromMs, dateToMs]);

  // src/components/BrowseSkisComponent.tsx: Początkowe załadowanie statusów dostępności
  useEffect(() => {
    loadAvailabilityStatuses();
  }, [loadAvailabilityStatuses]);

  // src/components/BrowseSkisComponent.tsx: Automatyczne odświeżanie dostępności co 30 sekund
  useEffect(() => {
    if (!autoRefreshEnabled || dateFromMs === undefined || dateToMs === undefined) {
      return;
    }

    const interval = setInterval(() => {
      logger.info('BrowseSkisComponent: 🔄 Automatyczne odświeżanie dostępności...');
      loadAvailabilityStatuses();
    }, 30000); // 30 sekund

    return () => clearInterval(interval);
  }, [autoRefreshEnabled, loadAvailabilityStatuses, dateFromMs, dateToMs]);

  // src/components/BrowseSkisComponent.tsx: Funkcja ręcznego odświeżania dostępności
  const handleManualRefresh = useCallback(async () => {
    logger.info('BrowseSkisComponent: 🔄 Ręczne odświeżanie dostępności...');
    await loadAvailabilityStatuses();
    showSuccess('Dostępność zaktualizowana');
  }, [loadAvailabilityStatuses, showSuccess]);

  // NOWA ZMIANA: Efekt do obliczania kolorów dopasowania
  useEffect(() => {
    logger.info('BrowseSkisComponent: Obliczanie kolorów dopasowania dla kryteriów:', browseCriteria);
    const newMatchDetails = new Map<string, MatchDetails>();

    // Jeśli nie ma żadnych kryteriów, nie rób nic (wszystko będzie zielone/domyślne)
    if (Object.keys(browseCriteria).filter(k => browseCriteria[k as keyof typeof browseCriteria] !== undefined).length === 0) {
      setMatchDetails(new Map()); // Wyczyść szczegóły, jeśli formularz jest pusty
      return;
    }

    allSkis.forEach(ski => {
      // Dla każdej narty wywołaj nową funkcję z serwisu dopasowania
      const details = SkiMatchingServiceV2.getMatchDetails(ski, browseCriteria);
      if (Object.keys(details).length > 0) {
        newMatchDetails.set(ski.ID, details);
      }
    });

    logger.info(`BrowseSkisComponent: Znaleziono ${newMatchDetails.size} szczegółów dopasowania.`);
    setMatchDetails(newMatchDetails);
  }, [browseCriteria, allSkis]);

  const isSkiReserved = (s: SkiData): boolean =>
    !!s.KOD && availabilityStatuses.get(s.KOD)?.color === 'red';

  // Numerki grupy widoczne w danej sekcji: przy ukrywaniu sekcja główna pokazuje tylko niezarezerwowane,
  // sekcja "Zajęty sprzęt" (busy) tylko zarezerwowane
  const getVisibleGroupSkis = (ski: SkiData, busy: boolean): SkiData[] => {
    const group = skisByModel.get(getModelGroupKey(ski)) ?? [];
    return hideReserved ? group.filter(s => isSkiReserved(s) === busy) : group;
  };

  // Funkcja generowania kwadracików dla grupowanych nart (NOWY SYSTEM 3-KOLOROWY)
  // src/components/BrowseSkisComponent.tsx: Znajduje narty tego samego modelu, typu i kategorii
  const generateAvailabilitySquares = (ski: SkiData, busy: boolean = false): React.ReactElement => {
    // Narty tego samego modelu, długości, typu i kategorii (w sekcji zajętych tylko zarezerwowane)
    const sameModelSkis = getVisibleGroupSkis(ski, busy);

    const squares = sameModelSkis.map((s, index) => {
      const availabilityInfo = s.KOD ? availabilityStatuses.get(s.KOD) : null;

      // Określ kolor tła na podstawie statusu (3 kolory)
      let bgColor = 'bg-green-500'; // Domyślnie zielony (brak dat lub brak rezerwacji)
      let statusEmoji = '🟢';
      let statusText = 'Dostępne';

      if (availabilityInfo) {
        if (availabilityInfo.color === 'red') {
          bgColor = 'bg-red-500';
          statusEmoji = '🔴';
          statusText = 'Zarezerwowane';
        } else if (availabilityInfo.color === 'yellow') {
          bgColor = 'bg-yellow-500';
          statusEmoji = '🟡';
          statusText = 'Uwaga';
        } else {
          bgColor = 'bg-green-500';
          statusEmoji = '🟢';
          statusText = 'Dostępne';
        }
      }

      // Stwórz tooltip z informacjami
      let tooltip = `Sztuka ${s.NUMER ?? index + 1} - ${statusText}\nKod: ${s.KOD || 'Brak kodu'}`;

      if (availabilityInfo) {
        tooltip += `\n\n${statusEmoji} ${availabilityInfo.message}`;

        // Dodaj informacje o rezerwacjach/wypożyczeniach z datami
        if (availabilityInfo.reservations && availabilityInfo.reservations.length > 0) {
          tooltip += `\n\n📅 Rezerwacje/Wypożyczenia:`;
          availabilityInfo.reservations.forEach((reservation: {
            startDate: Date | string;
            endDate: Date | string;
            clientName?: string;
            id?: string;
            equipment?: string;
            notes?: string;
            price?: number;
          }, resIndex: number) => {
            // Sprawdź czy reservation ma pola startDate i endDate
            if (reservation.startDate && reservation.endDate) {
              const startDate = reservation.startDate instanceof Date
                ? reservation.startDate
                : new Date(reservation.startDate);
              const endDate = reservation.endDate instanceof Date
                ? reservation.endDate
                : new Date(reservation.endDate);

              const startDateStr = startDate.toLocaleDateString('pl-PL', {
                day: '2-digit',
                month: '2-digit',
                year: 'numeric'
              });
              const endDateStr = endDate.toLocaleDateString('pl-PL', {
                day: '2-digit',
                month: '2-digit',
                year: 'numeric'
              });
              tooltip += `\n  ${resIndex + 1}. ${startDateStr} - ${endDateStr}`;
              if (reservation.clientName) {
                tooltip += `\n     Klient: ${reservation.clientName}`;
              }
            }
          });
        }
      }

      return (
        <span
          key={s.KOD || `no-code-${index}`}
          className={`inline-block w-4 h-4 text-white text-xs font-bold rounded mr-1 ${bgColor}`}
          title={tooltip}
        >
          {s.NUMER ?? index + 1}
        </span>
      );
    });

    return <div className="flex flex-wrap">{squares}</div>;
  };

  // Funkcja do przełączania stanu rozwiniętej karty
  const toggleCardExpanded = (skiId: string) => {
    setExpandedCards(prev => {
      const newSet = new Set(prev);
      if (newSet.has(skiId)) {
        newSet.delete(skiId);
      } else {
        newSet.add(skiId);
      }
      return newSet;
    });
  };

  // NOWE FUNKCJE: Obsługa edycji i dodawania

  // src/components/BrowseSkisComponent.tsx: Funkcja obsługi zmian pól edycji kryteriów
  const handleFieldChange = (field: 'wzrost' | 'waga' | 'poziom', value: string) => {
    logger.info(`BrowseSkisComponent: Zmiana pola ${field} - wartość: ${value}`);

    // Walidacja w czasie rzeczywistym
    let isValid = true;
    let errorMessage = '';

    if (field === 'wzrost') {
      const validation = validateHeightRealtime(value);
      isValid = validation.isValid;
      errorMessage = validation.message;
    } else if (field === 'waga') {
      const validation = validateWeightRealtime(value);
      isValid = validation.isValid;
      errorMessage = validation.message;
    } else if (field === 'poziom') {
      const validation = validateLevelRealtime(value);
      isValid = validation.isValid;
      errorMessage = validation.message;
    }

    // Jeśli walidacja nie przeszła, nie aktualizuj wartości
    if (!isValid) {
      logger.info(`BrowseSkisComponent: Walidacja nie przeszła dla ${field} - ${errorMessage}`);
      return;
    }

    // Aktualizuj lokalny stan
    if (field === 'wzrost') {
      setEditWzrost(value);
    } else if (field === 'waga') {
      setEditWaga(value);
    } else if (field === 'poziom') {
      setEditPoziom(value);
    }

    // Przygotuj zaktualizowane kryteria
    const updatedCriteria: Partial<SearchCriteria> = {
      ...browseCriteria,
    };

    if (field === 'wzrost') {
      updatedCriteria.wzrost = value ? parseInt(value) : undefined;
    } else if (field === 'waga') {
      updatedCriteria.waga = value ? parseInt(value) : undefined;
    } else if (field === 'poziom') {
      updatedCriteria.poziom = value ? parseInt(value) : undefined;
    }

    // Wywołaj callback do aktualizacji w Dashboard
    if (onCriteriaChange) {
      logger.info(`BrowseSkisComponent: Aktualizuję kryteria w Dashboard:`, updatedCriteria);
      onCriteriaChange(updatedCriteria);
    }
  };

  // src/components/BrowseSkisComponent.tsx: Funkcja otwierania modala edycji
  const handleEdit = (ski: SkiData) => {
    logger.info('BrowseSkisComponent: Otwieranie modala edycji dla narty:', ski.ID);
    setSelectedSki(ski);
    setModalMode('edit');
    setIsModalOpen(true);
  };

  // src/components/BrowseSkisComponent.tsx: Funkcja zapisywania zmian
  const handleSave = async (
    skiData: Partial<SkiData>,
    targetSkiId?: string,
    updateAll?: boolean
  ): Promise<void> => {
    try {
      logger.info('BrowseSkisComponent: Zapisuję zmiany:', { skiData, targetSkiId, updateAll });

      if (updateAll && targetSkiId === undefined) {
        // Aktualizacja wszystkich nart w grupie
        // src/components/BrowseSkisComponent.tsx: Uwzględnia również typ sprzętu i kategorię
        const sameModelSkis = selectedSki ? skisByModel.get(getModelGroupKey(selectedSki)) ?? [] : [];

        if (sameModelSkis.length === 0) {
          throw new Error('Nie znaleziono nart w grupie');
        }

        const ids = sameModelSkis.map(s => s.ID);
        const result = await SkiDataService.updateMultipleSkis(ids, skiData);

        if (result) {
          // src/components/BrowseSkisComponent.tsx: Toast success jest już pokazywany przez skiDataService
          logger.info('BrowseSkisComponent: Zaktualizowano wszystkie narty w grupie:', ids.length);
          // NIE pokazujemy Toast tutaj - skiDataService już to zrobił
        } else {
          throw new Error('Błąd aktualizacji wielu nart');
        }
      } else if (targetSkiId) {
        // Aktualizacja pojedynczej narty
        const result = await SkiDataService.updateSki(targetSkiId, skiData);

        if (result) {
          // src/components/BrowseSkisComponent.tsx: Toast success jest już pokazywany przez skiDataService
          logger.info('BrowseSkisComponent: Zaktualizowano nartę:', targetSkiId);
          // NIE pokazujemy Toast tutaj - skiDataService już to zrobił
        } else {
          throw new Error('Błąd aktualizacji narty');
        }
      } else if (selectedSki) {
        // Fallback: aktualizacja wybranej narty
        const result = await SkiDataService.updateSki(selectedSki.ID, skiData);

        if (result) {
          // src/components/BrowseSkisComponent.tsx: Toast success jest już pokazywany przez skiDataService
          logger.info('BrowseSkisComponent: Zaktualizowano nartę:', selectedSki.ID);
          // NIE pokazujemy Toast tutaj - skiDataService już to zrobił
        } else {
          throw new Error('Błąd aktualizacji narty');
        }
      }

      // Odśwież dane jeśli funkcja jest dostępna
      if (onRefreshData) {
        await onRefreshData();
      }

      // Zamykamy modal po udanym zapisie (onSave w modalu już wywołuje onClose)
    } catch (error) {
      // src/components/BrowseSkisComponent.tsx: Logowanie błędu (Toast jest już pokazany przez skiDataService)
      logger.error('BrowseSkisComponent: Błąd zapisywania:', error);
      // NIE pokazujemy Toast tutaj - skiDataService już to zrobił
      throw error; // Rzuć błąd aby modal mógł go obsłużyć
    }
  };

  // Zamknij modal
  const handleCloseModal = () => {
    setIsModalOpen(false);
    setSelectedSki(undefined);
  };

  // Funkcja pomocnicza: znajdź wszystkie narty w grupie (dla modala edycji)
  // src/components/BrowseSkisComponent.tsx: Uwzględnia również typ sprzętu i kategorię
  const getSkisInGroup = (ski: SkiData): SkiData[] => {
    return skisByModel.get(getModelGroupKey(ski)) ?? [];
  };

  // src/components/BrowseSkisComponent.tsx: Funkcja przełączania filtra długości (mobile view)
  const toggleLengthFilter = (prefix: string) => {
    setSelectedLengthFilters(prev => {
      const newSet = new Set(prev);
      if (newSet.has(prefix)) {
        newSet.delete(prefix);
        logger.debug(`BrowseSkisComponent: Usunięto filtr długości: ${prefix}`);
      } else {
        newSet.add(prefix);
        logger.debug(`BrowseSkisComponent: Dodano filtr długości: ${prefix}`);
      }
      return newSet;
    });
  };

  // src/components/BrowseSkisComponent.tsx: Funkcja filtrowania sprzętu
  const filterSkis = (
    skis: SkiData[],
    searchTerm: string,
    activeFilter: string,
    flexFilter: string = '',
    dlugoscFilter: string = ''
  ): SkiData[] => {
    // Zabezpieczenie: sprawdź czy skis jest tablicą
    if (!Array.isArray(skis) || skis.length === 0) {
      logger.warn('BrowseSkisComponent: filterSkis otrzymał pustą tablicę lub nie-tablicę:', skis);
      return [];
    }

    let filtered = skis;

    // Filtruj po przyciskach
    if (activeFilter !== 'all') {
      filtered = filtered.filter(ski => {
        // Zabezpieczenie: sprawdź czy ski ma wymagane pola
        if (!ski || !ski.TYP_SPRZETU) {
          return false;
        }

        // Filtrowanie według typu sprzętu i kategorii (zgodne z Dashboard)
        switch (activeFilter) {
          case 'TOP':
            return ski.TYP_SPRZETU === 'NARTY' && (ski.KATEGORIA || '') === 'TOP';
          case 'VIP':
            return ski.TYP_SPRZETU === 'NARTY' && (ski.KATEGORIA || '') === 'VIP';
          case 'JUNIOR':
            return ski.TYP_SPRZETU === 'NARTY' && (ski.KATEGORIA || '') === 'JUNIOR';
          case 'BUTY_JUNIOR':
            return ski.TYP_SPRZETU === 'BUTY' && (ski.KATEGORIA || '') === 'JUNIOR';
          case 'DOROSLE':
            return ski.TYP_SPRZETU === 'BUTY' && (ski.KATEGORIA || '') === 'DOROSLE';
          case 'DESKI':
            return ski.TYP_SPRZETU === 'DESKI';
          case 'BUTY_SNOWBOARD':
            return ski.TYP_SPRZETU === 'BUTY_SNOWBOARD';
          default:
            // Fallback - spróbuj dopasować do KATEGORIA (dla kompatybilności wstecznej)
            return ski.KATEGORIA === activeFilter;
        }
      });
    }

    // src/components/BrowseSkisComponent.tsx: Filtruj po długości (mobile view - przyciski 14-18)
    if (selectedLengthFilters.size > 0) {
      filtered = filtered.filter(ski => {
        if (!ski.DLUGOSC) return false;
        const lengthStr = ski.DLUGOSC.toString();
        // Sprawdź czy długość zaczyna się którymś z wybranych prefiksów
        return Array.from(selectedLengthFilters).some(prefix =>
          lengthStr.startsWith(prefix)
        );
      });
      logger.debug(`BrowseSkisComponent: Filtrowanie po długości - aktywne filtry: [${Array.from(selectedLengthFilters).join(', ')}], wyników: ${filtered.length}`);
    }

    // Filtruj po tekście wyszukiwania
    if (searchTerm.trim()) {
      const term = searchTerm.toLowerCase();
      // Pomocnicza funkcja do mapowania przeznaczenia na pełne nazwy (dla wyszukiwania)
      const getPurposeFullName = (purpose: string): string => {
        switch (purpose) {
          case 'SL': return 'slalom';
          case 'G': return 'gigant';
          case 'SLG': return 'pomiędzy';
          case 'OFF': return 'poza trasę';
          default: return purpose.toLowerCase();
        }
      };

      filtered = filtered.filter(ski => {
        // Zabezpieczenie: wszystkie pola mogą być null/undefined z MySQL
        const marka = (ski.MARKA || '').toLowerCase();
        const model = (ski.MODEL || '').toLowerCase();
        const poziom = (ski.POZIOM || '').toLowerCase();
        const przeznaczenieRaw = (ski.PRZEZNACZENIE || '').toLowerCase();
        // Dodatkowe: sprawdź również pełne nazwy przeznaczenia (dla lepszego wyszukiwania)
        const przeznaczenieFormatted = getPurposeFullName(ski.PRZEZNACZENIE || '');
        const atuty = (ski.ATUTY || '').toLowerCase();
        const dlugosc = (ski.DLUGOSC !== null && ski.DLUGOSC !== undefined) ? ski.DLUGOSC.toString() : '';

        // Rok jest teraz w MODEL (np. "SHAPE 3.0 (2025)"), więc będzie wyszukiwany przez model.includes(term)
        return marka.includes(term) ||
          model.includes(term) ||
          poziom.includes(term) ||
          przeznaczenieRaw.includes(term) ||
          przeznaczenieFormatted.includes(term) || // Wyszukiwanie po pełnych nazwach (Slalom, Gigant, itp.)
          atuty.includes(term) ||
          dlugosc.includes(term);
      });
    }

    // Filtruj po Flex (tylko dla butów dorosłych)
    if (flexFilter.trim()) {
      const flexTerm = flexFilter.trim().toLowerCase();
      filtered = filtered.filter(ski => {
        // Jeśli to but dorosły, sprawdź Flex
        if (ski.TYP_SPRZETU === 'BUTY' && ski.KATEGORIA === 'DOROSLE') {
          const flex = extractFlexFromModel(ski.MODEL);
          return flex ? flex.toLowerCase().includes(flexTerm) : false;
        }
        // Jeśli nie jest butem dorosłym, nie filtruj (pozostaw w wynikach)
        return true;
      });
    }

    // Filtruj po Długość
    if (dlugoscFilter.trim()) {
      const dlugoscTerm = dlugoscFilter.trim();
      filtered = filtered.filter(ski => {
        const dlugosc = (ski.DLUGOSC !== null && ski.DLUGOSC !== undefined) ? ski.DLUGOSC.toString() : '';
        return dlugosc.includes(dlugoscTerm);
      });
    }

    return filtered;
  };

  // Funkcja sortowania nart
  const sortSkis = (skis: SkiData[], config: SortConfig): SkiData[] => {
    return [...skis].sort((a, b) => {
      let aValue: string | number;
      let bValue: string | number;

      // Sortowanie po flexie - wyciągnij flex z nazwy modelu
      if (config.field === 'FLEX') {
        const aFlex = extractFlexFromModel(a.MODEL);
        const bFlex = extractFlexFromModel(b.MODEL);
        // Traktuj brak flexu jako 0 (będzie na początku/końcu w zależności od kierunku)
        aValue = aFlex ? Number(aFlex) : 0;
        bValue = bFlex ? Number(bFlex) : 0;
      } else {
        // Dla pozostałych pól odczytaj wartość z obiektu
        const aRaw = a[config.field as keyof SkiData];
        const bRaw = b[config.field as keyof SkiData];
        aValue = aRaw !== undefined ? aRaw : '';
        bValue = bRaw !== undefined ? bRaw : '';

        // Konwersja dla pól numerycznych
        if (config.field === 'DLUGOSC') {
          aValue = Number(aValue);
          bValue = Number(bValue);
        }
        // Konwersja dla pól tekstowych (zabezpieczenie przed null/undefined)
        else {
          if (typeof aValue === 'string' && aValue) {
            aValue = aValue.toLowerCase();
          } else if (aValue === null || aValue === undefined) {
            aValue = '';
          }
          if (typeof bValue === 'string' && bValue) {
            bValue = bValue.toLowerCase();
          } else if (bValue === null || bValue === undefined) {
            bValue = '';
          }
        }
      }

      if (aValue < bValue) {
        return config.direction === 'asc' ? -1 : 1;
      }
      if (aValue > bValue) {
        return config.direction === 'asc' ? 1 : -1;
      }

      // Remis: kolejność dodatkowa zawsze rosnąco - najpierw rozmiar (długość), potem flex
      const lengthDiff = Number(a.DLUGOSC) - Number(b.DLUGOSC);
      if (config.field !== 'DLUGOSC' && lengthDiff !== 0) return lengthDiff;
      return Number(extractFlexFromModel(a.MODEL) ?? 0) - Number(extractFlexFromModel(b.MODEL) ?? 0);
    });
  };

  // Obsługa kliknięcia w nagłówek kolumny
  const handleSort = (field: SortField) => {
    setSortConfig(prev => ({
      field,
      direction: prev.field === field && prev.direction === 'asc' ? 'desc' : 'asc'
    }));
  };

  // Funkcja grupowania nart po modelu (MARKA + MODEL + DLUGOSC + TYP_SPRZETU + KATEGORIA)
  // src/components/BrowseSkisComponent.tsx: Grupowanie uwzględnia również typ sprzętu i kategorię
  // NORMALIZACJA: Normalizuje MARKA i MODEL przed grupowaniem, aby ignorować różnice w spacji/wielkości liter
  const groupSkisByModel = (skis: SkiData[]): SkiData[] => {
    const grouped = new Map<string, SkiData>();

    skis.forEach(ski => {
      // Ten sam klucz co w skisByModel (z normalizacją nazw), żeby wiersz i jego numerki obejmowały tę samą grupę
      const key = getModelGroupKey(ski);

      // Jeśli nie ma jeszcze tej grupy, dodaj pierwszą nartę jako reprezentanta
      if (!grouped.has(key)) {
        grouped.set(key, ski);
      }
    });

    // Zwróć tylko reprezentantów grup (jedna narta na kombinację modelu, typu i kategorii)
    return Array.from(grouped.values());
  };

  // Sortowanie i paginacja z grupowaniem
  // Pobierz wartości wyszukiwania dla aktywnego filtra
  const currentSearchState = getLocalSearchState();
  const filteredSkis = filterSkis(allSkis, currentSearchState.searchTerm, activeFilter, currentSearchState.searchFlex, currentSearchState.searchDlugosc);
  const groupedSkis = groupSkisByModel(filteredSkis); // Grupowanie po modelu
  // Po wybraniu rozmiaru (filtr długości) domyślne sortowanie po długości traci sens - sortuj po flexie, potem rozmiarze
  const isLengthFilterActive = currentSearchState.searchDlugosc.trim() !== '' || selectedLengthFilters.size > 0;
  const effectiveSortConfig: SortConfig = isLengthFilterActive && sortConfig.field === 'DLUGOSC'
    ? { field: 'FLEX', direction: 'asc' }
    : sortConfig;
  const sortedByConfig = sortSkis(groupedSkis, effectiveSortConfig);
  // Przy ukrywaniu zarezerwowanych: najpierw pozycje z wolnymi numerkami (tylko wolne),
  // potem sekcja "Zajęty sprzęt": pozycje z zarezerwowanymi numerkami (tylko zarezerwowane).
  // Pozycja częściowo zajęta występuje w obu sekcjach.
  const sortedSkis = sortedByConfig;
  const displayEntries: { ski: SkiData; busy: boolean }[] = hideReserved
    ? [
      ...sortedByConfig.filter(s => getVisibleGroupSkis(s, false).length > 0).map(s => ({ ski: s, busy: false })),
      ...sortedByConfig.filter(s => getVisibleGroupSkis(s, true).length > 0).map(s => ({ ski: s, busy: true }))
    ]
    : sortedByConfig.map(s => ({ ski: s, busy: false }));
  const totalPages = Math.ceil(displayEntries.length / itemsPerPage);
  const startIndex = (currentPage - 1) * itemsPerPage;
  const endIndex = startIndex + itemsPerPage;
  const currentEntries = displayEntries.slice(startIndex, endIndex);
  const currentSkis = currentEntries.map(e => e.ski);

  // Sprawdź czy w tabeli są buty dorosłe (dla wyświetlania kolumny Flex)
  const hasAdultBoots = currentSkis.some(ski => ski.TYP_SPRZETU === 'BUTY' && ski.KATEGORIA === 'DOROSLE');
  const tableColSpan = 2 + (hasAdultBoots ? 1 : 0) + 1
    + (!shouldHideColumns ? 3 : 0)
    + (!shouldHideColumns && !shouldHideJuniorSkiColumns ? 2 : 0)
    + (showAvailabilityColumn ? 1 : 0)
    + (SHOW_ACTION_COLUMN && isEmployeeMode ? 1 : 0);
  const firstBusyIndex = currentEntries.findIndex(e => e.busy);

  // Funkcja renderowania ikony sortowania
  const renderSortIcon = (field: SortField) => {
    if (sortConfig.field !== field) {
      return <span className="text-gray-400">↕</span>;
    }
    return sortConfig.direction === 'asc' ?
      <span className="text-blue-600">↑</span> :
      <span className="text-blue-600">↓</span>;
  };

  // Funkcja formatowania poziomu
  const formatLevel = (level: string) => {
    return level.replace(/(\d+)([MK])/g, '$1$2 ').trim();
  };

  // Funkcja formatowania przeznaczenia
  const formatPurpose = (purpose: string) => {
    switch (purpose) {
      case 'SL': return 'Slalom';
      case 'G': return 'Gigant';
      case 'SLG': return 'Pomiędzy';
      case 'OFF': return 'Poza trasę';
      default: return purpose;
    }
  };

  // src/components/BrowseSkisComponent.tsx: Funkcje obsługi szybkich filtrów
  const handleQuickFilter = (filter: string) => {
    logger.info(`BrowseSkisComponent: Szybki filtr - ${filter}`);
    setActiveFilter(filter);
    setCurrentPage(1); // Reset do pierwszej strony

    // Jeśli użytkownik jeszcze nie wybrał grupy, wywołaj callback
    if (!hasSelectedGroup && onGroupSelected) {
      onGroupSelected();
    }
  };

  // NOWA ZMIANA: Funkcja pomocnicza do pobierania klasy koloru
  const getCellColorClass = (skiId: string, field: 'wzrost' | 'waga' | 'poziom'): string => {
    const details = matchDetails.get(skiId);
    const color = details?.[field]?.color;

    if (!color) {
      return 'bg-green-200/30'; // Domyślny kolor, jeśli brak danych lub pasuje
    }

    switch (color) {
      case 'green': return 'bg-green-300/80';
      case 'yellow': return 'bg-yellow-300/80';
      case 'red': return 'bg-red-300/80';
      default: return 'bg-green-200/30';
    }
  };

  // Przyciski odświeżania dostępności (w nagłówku kolumny Dostępność albo, w widokach VIP/TOP, kolumny Model)
  const renderAvailabilityControls = () => (
    <>
      <button
        onClick={() => setHideReserved(v => !v)}
        className={`p-1 rounded transition-colors text-xs font-bold normal-case ${hideReserved
          ? 'bg-red-500/40 hover:bg-red-500/50'
          : 'bg-gray-500/20 hover:bg-gray-500/30'
          }`}
        title={hideReserved ? 'Pokaż zarezerwowane numerki' : 'Ukryj zarezerwowane numerki (zajęty sprzęt na końcu listy)'}
      >
        {hideReserved ? '🔴 ukryte' : '🔴 ukryj'}
      </button>
      <button
        onClick={handleManualRefresh}
        disabled={isRefreshingAvailability}
        className="p-1 rounded hover:bg-white/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        title={lastRefreshTime
          ? `Odśwież dostępność (ostatnie: ${Math.floor((Date.now() - lastRefreshTime.getTime()) / 1000)}s temu)`
          : 'Odśwież dostępność'}
      >
        {isRefreshingAvailability ? (
          <span className="animate-spin">⟳</span>
        ) : (
          <span>🔄</span>
        )}
      </button>
      <button
        onClick={() => setAutoRefreshEnabled(!autoRefreshEnabled)}
        className={`p-1 rounded transition-colors ${autoRefreshEnabled
          ? 'bg-green-500/20 hover:bg-green-500/30'
          : 'bg-gray-500/20 hover:bg-gray-500/30'
          }`}
        title={autoRefreshEnabled ? 'Wyłącz auto-odświeżanie' : 'Włącz auto-odświeżanie'}
      >
        {autoRefreshEnabled ? (
          <span className="text-green-400">⏱️</span>
        ) : (
          <span className="text-gray-400">⏸️</span>
        )}
      </button>
    </>
  );

  return (
    <div
      className="min-h-screen bg-cover bg-top bg-no-repeat bg-fixed relative"
      style={{
        backgroundImage: "url('/images/background.png')",
      }}
    >
      {/* Overlay dla lepszej czytelności */}
      <div className="absolute inset-0 bg-black/20 pointer-events-none z-0"></div>

      <div className="relative z-10">
        {/* Tabs Navigation - System kart responsywny, scrollowalny poziomo na mobile */}
        {tabs.length > 0 && (
          <div className="relative w-full bg-[#194576] border-b-2 border-[#2C699F] py-2 px-4">
            <div className="max-w-[1100px] mx-auto flex items-center gap-2 overflow-x-auto scrollbar-thin scrollbar-thumb-[#2C699F] scrollbar-track-[#194576]">
              {/* Renderuj karty */}
              {tabs.map(tab => (
                <button
                  key={tab.id}
                  onClick={() => onTabChange?.(tab.id)}
                  className={`group relative px-4 py-2 rounded-lg font-['Inter'] font-bold text-sm transition-all whitespace-nowrap min-w-[100px] ${activeTabId === tab.id
                    ? 'bg-[#386BB2] text-white'
                    : 'bg-[#2C699F] text-[#A6C2EF] hover:bg-[#194576] hover:text-white'
                    }`}
                >
                  {tab.label}
                  {/* Przycisk usuwania karty (tylko jeśli jest więcej niż 1 karta) */}
                  {tabs.length > 1 && (
                    <span
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveTab?.(tab.id);
                      }}
                      className="ml-2 text-red-400 hover:text-red-600 cursor-pointer"
                    >
                      ✕
                    </span>
                  )}
                </button>
              ))}

              {/* Przycisk dodawania nowej karty - sticky na mobile */}
              {onAddTab && (
                <button
                  onClick={onAddTab}
                  className="px-3 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg font-['Inter'] font-bold text-sm transition-all flex items-center gap-1 whitespace-nowrap sticky right-0 shadow-lg"
                  title="Dodaj nową osobę"
                >
                  +
                </button>
              )}
            </div>
          </div>
        )}

        {/* Wybór klienta dla aktywnej osoby + historia (panel boczny) */}
        {onClientChange && (
          <ClientPickerBar
            client={client}
            onClientChange={(next) => {
              onClientChange(next);
              if (!next) setIsHistoryOpen(false);
            }}
            isHistoryOpen={isHistoryOpen}
            onToggleHistory={() => setIsHistoryOpen(open => !open)}
          />
        )}

        {/* lg:pr-[400px] osobno: lg:p-6 (skrót padding) nadpisałby sm:pr-[400px] i panel zasłaniałby tabelę */}
        <div className={`p-3 lg:p-6 ${isHistoryPanelOpen ? 'sm:pr-[400px] lg:pr-[400px]' : ''}`}>
          <div className="max-w-8xl mx-auto">
            {/* Header z wyszukiwaniem - responsywny */}
            <div className="bg-black/20 rounded-xl border border-white/10 shadow-lg backdrop-blur-md p-4 lg:p-6 mb-6">
              {/* Wszystkie elementy w jednym wierszu poziomo */}
              <div className="flex flex-wrap items-center gap-6">
                {/* 1. Napis "Przeglądaj sprzęt" */}
                <div className="flex-shrink-0">
                  <h1 className="text-2xl lg:text-3xl font-bold text-white mb-1">
                    Przeglądaj sprzęt
                  </h1>
                  <div className="flex items-center gap-3">
                    <p className="text-white/70 text-sm">
                      Znaleziono {sortedSkis.length} nart
                    </p>
                    {lastRefreshTime && browseCriteria?.dateFrom && browseCriteria?.dateTo && (
                      <p className="text-white/50 text-xs flex items-center gap-1">
                        {isRefreshingAvailability ? (
                          <>
                            <span className="animate-pulse">⟳</span>
                            <span>Odświeżanie...</span>
                          </>
                        ) : (
                          <>
                            <span>Ostatnie odświeżenie:</span>
                            <span>{Math.floor((Date.now() - lastRefreshTime.getTime()) / 1000)}s temu</span>
                          </>
                        )}
                      </p>
                    )}
                  </div>
                </div>

                {/* 2. Pola daty w dwóch wierszach */}
                {formData && onDateChange && (
                  <div className="flex flex-col gap-2 mr-24">
                    <DatePickerButton
                      label="Data od"
                      icon="📅"
                      value={formData.dateFrom || ''}
                      onChange={(date) => onDateChange('dateFrom', date)}
                      maxDate={formData.dateTo || undefined}
                      nextFieldLabel="Data do"
                    />
                    <DatePickerButton
                      label="Data do"
                      icon="📅"
                      value={formData.dateTo || ''}
                      onChange={(date) => onDateChange('dateTo', date)}
                      minDate={formData.dateFrom || undefined}
                      quickFrom={formData.dateFrom || undefined}
                    />
                  </div>
                )}

                {/* 3. Przyciski filtrów w dwóch wierszach */}
                <div className="flex flex-col gap-2 mr-2">
                  {/* Pierwszy wiersz - pierwsze 4 przyciski */}
                  <div className="flex flex-wrap gap-2">
                    <button onClick={() => handleQuickFilter('TOP')} className={`px-4 py-2 text-sm rounded-lg font-bold uppercase tracking-wider transition-all duration-200 whitespace-nowrap ${activeFilter === 'TOP' ? 'bg-blue-600 text-white border border-white/20 shadow-lg' : 'bg-[#0f2744]/50 text-white border border-white/5 hover:bg-[#0f2744]/70 hover:border-white/20 shadow-sm'}`}>🎿 NARTY TOP</button>
                    <button onClick={() => handleQuickFilter('VIP')} className={`px-4 py-2 text-sm rounded-lg font-bold uppercase tracking-wider transition-all duration-200 whitespace-nowrap ${activeFilter === 'VIP' ? 'bg-blue-700 text-white border border-white/20 shadow-lg' : 'bg-[#0f2744]/50 text-white border border-white/5 hover:bg-[#0f2744]/70 hover:border-white/20 shadow-sm'}`}>🎿 NARTY VIP</button>
                    <button onClick={() => handleQuickFilter('JUNIOR')} className={`px-4 py-2 text-sm rounded-lg font-bold uppercase tracking-wider transition-all duration-200 whitespace-nowrap ${activeFilter === 'JUNIOR' ? 'bg-green-600 text-white border border-white/20 shadow-lg' : 'bg-[#0f2744]/50 text-white border border-white/5 hover:bg-[#0f2744]/70 hover:border-white/20 shadow-sm'}`}>👶 NARTY JUNIOR</button>
                    <button onClick={() => handleQuickFilter('BUTY_JUNIOR')} className={`px-4 py-2 text-sm rounded-lg font-bold uppercase tracking-wider transition-all duration-200 whitespace-nowrap ${activeFilter === 'BUTY_JUNIOR' ? 'bg-green-600 text-white border border-white/20 shadow-lg' : 'bg-[#0f2744]/50 text-white border border-white/5 hover:bg-[#0f2744]/70 hover:border-white/20 shadow-sm'}`}>👶 BUTY JUNIOR</button>
                  </div>
                  {/* Drugi wiersz - pozostałe 4 przyciski */}
                  <div className="flex flex-wrap gap-2">
                    <button onClick={() => handleQuickFilter('DOROSLE')} className={`px-4 py-2 text-sm rounded-lg font-bold uppercase tracking-wider transition-all duration-200 whitespace-nowrap ${activeFilter === 'DOROSLE' ? 'bg-purple-600 text-white border border-white/20 shadow-lg' : 'bg-[#0f2744]/50 text-white border border-white/5 hover:bg-[#0f2744]/70 hover:border-white/20 shadow-sm'}`}>🥾 BUTY DOROSŁE</button>
                    <button onClick={() => handleQuickFilter('DESKI')} className={`px-4 py-2 text-sm rounded-lg font-bold uppercase tracking-wider transition-all duration-200 whitespace-nowrap ${activeFilter === 'DESKI' ? 'bg-orange-600 text-white border border-white/20 shadow-lg' : 'bg-[#0f2744]/50 text-white border border-white/5 hover:bg-[#0f2744]/70 hover:border-white/20 shadow-sm'}`}>🏂 DESKI</button>
                    <button onClick={() => handleQuickFilter('BUTY_SNOWBOARD')} className={`px-4 py-2 text-sm rounded-lg font-bold uppercase tracking-wider transition-all duration-200 whitespace-nowrap ${activeFilter === 'BUTY_SNOWBOARD' ? 'bg-red-600 text-white border border-white/20 shadow-lg' : 'bg-[#0f2744]/50 text-white border border-white/5 hover:bg-[#0f2744]/70 hover:border-white/20 shadow-sm'}`}>👢 BUTY SB</button>
                    <button onClick={() => handleQuickFilter('all')} className={`px-4 py-2 text-sm rounded-lg font-bold uppercase tracking-wider transition-all duration-200 whitespace-nowrap ${activeFilter === 'all' ? 'bg-gray-600 text-white border border-white/20 shadow-lg' : 'bg-[#0f2744]/50 text-white border border-white/5 hover:bg-[#0f2744]/70 hover:border-white/20 shadow-sm'}`}>📦 CAŁY SPRZĘT</button>
                  </div>
                </div>

                {/* 4. Przycisk powrotu i logowania pracownika */}
                <div className="flex-shrink-0 ml-auto flex items-center gap-2">
                  {onToggleEmployeeMode && (
                    <button
                      onClick={onToggleEmployeeMode}
                      className={`px-4 py-2 rounded-lg text-sm font-bold uppercase tracking-wider transition-all shadow-sm flex items-center justify-center gap-1.5 ${
                        isEmployeeMode
                          ? 'bg-green-600 hover:bg-green-700 text-white border border-green-500'
                          : 'bg-blue-600 hover:bg-blue-700 text-white border border-blue-500'
                      }`}
                      title={isEmployeeMode ? 'Tryb pracownika aktywny - kliknij aby wylogować' : 'Kliknij aby zalogować się jako pracownik (PIN)'}
                    >
                      <span>{isEmployeeMode ? '🔓 Pracownik' : '🔒 Zaloguj'}</span>
                    </button>
                  )}
                  <button
                    onClick={onBack}
                    className="bg-[#0f2744]/50 hover:bg-[#0f2744]/70 text-white px-6 py-2 rounded-lg border border-white/5 hover:border-white/20 text-sm font-bold uppercase tracking-wider transition-all shadow-sm flex items-center justify-center gap-2"
                  >
                    ← Wróć
                  </button>
                </div>
              </div>

            </div>

            {/* Wyświetl napis "Wybierz grupę" jeśli użytkownik jeszcze nie wybrał grupy */}
            {!hasSelectedGroup ? (
              <div className="bg-black/20 rounded-xl border border-white/10 shadow-lg backdrop-blur-md p-8 text-center">
                <p className="text-white text-xl font-bold">Wybierz grupę</p>
              </div>
            ) : (
              <>
                {availabilityError && (
                  <div role="alert" className="mb-4 p-3 rounded-xl border border-yellow-500/40 bg-yellow-500/10 text-yellow-200 text-sm">
                    Nie udało się pobrać dostępności – kolory mogą być nieaktualne.
                  </div>
                )}
                {/* Tabela sprzętu - widoczna tylko na desktop */}
                <div className="hidden lg:block bg-black/20 rounded-xl border border-white/10 shadow-lg backdrop-blur-md overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className={`w-full ${isHistoryPanelOpen ? HISTORY_PANEL_COMPACT_TABLE : ''}`}>
                      <thead className="bg-[#0f2744]/50 border-b border-white/10">
                        {/* Wiersz z polami edycji nad nagłówkami kolumn */}
                        <tr className="bg-[#0f2744]/70 border-b border-white/10">
                          {/* Pole wyszukiwania rozciągnięte na kolumny Marka i Model */}
                          <th colSpan={2} className="px-4 py-2">
                            <Input
                              type="text"
                              placeholder="Wpisz markę, model, poziom, przeznaczenie (Slalom, Gigant)..."
                              value={currentSearchState.searchTerm}
                              onChange={(e) => {
                                updateSearchState('searchTerm', e.target.value);
                                setCurrentPage(1);
                              }}
                              className="w-full h-8 text-center font-bold text-sm bg-primary text-white border-transparent focus:border-blue-400 placeholder:text-white/30 rounded-md shadow-md shadow-black/30"
                            />
                          </th>
                          {/* Pole wyszukiwania Flex - opcjonalnie */}
                          {hasAdultBoots && (
                            <th className="px-4 py-2">
                              <Input
                                type="text"
                                placeholder="Flex"
                                value={currentSearchState.searchFlex}
                                onChange={(e) => {
                                  updateSearchState('searchFlex', e.target.value);
                                  setCurrentPage(1);
                                }}
                                className="w-20 h-8 text-center font-bold text-sm bg-primary text-white border-transparent focus:border-blue-400 placeholder:text-white/30 rounded-md shadow-md shadow-black/30"
                              />
                            </th>
                          )}
                          {/* Pole wyszukiwania Długość */}
                          <th className="px-4 py-2">
                            <Input
                              type="text"
                              placeholder="Długość"
                              value={currentSearchState.searchDlugosc}
                              onChange={(e) => {
                                updateSearchState('searchDlugosc', e.target.value);
                                setCurrentPage(1);
                              }}
                              className="w-20 h-8 text-center font-bold text-sm bg-primary text-white border-transparent focus:border-blue-400 placeholder:text-white/30 rounded-md shadow-md shadow-black/30"
                            />
                          </th>
                          {/* Pole Wzrost - tylko gdy !shouldHideColumns */}
                          {!shouldHideColumns && (
                            <th className="px-4 py-2">
                              <Input
                                type="text"
                                placeholder="180"
                                value={editWzrost}
                                onChange={(e) => handleFieldChange('wzrost', e.target.value)}
                                className="w-20 h-8 text-center font-bold text-sm bg-primary text-white border-transparent focus:border-blue-400 placeholder:text-white/30 rounded-md shadow-md shadow-black/30"
                                maxLength={3}
                              />
                            </th>
                          )}
                          {/* Pole Waga - tylko gdy !shouldHideColumns */}
                          {!shouldHideColumns && (
                            <th className="px-4 py-2">
                              <Input
                                type="text"
                                placeholder="70"
                                value={editWaga}
                                onChange={(e) => handleFieldChange('waga', e.target.value)}
                                className="w-20 h-8 text-center font-bold text-sm bg-primary text-white border-transparent focus:border-blue-400 placeholder:text-white/30 rounded-md shadow-md shadow-black/30"
                                maxLength={3}
                              />
                            </th>
                          )}
                          {/* Pole Poziom - tylko gdy !shouldHideColumns */}
                          {!shouldHideColumns && (
                            <th className="px-4 py-2">
                              <Input
                                type="text"
                                placeholder="1-6"
                                value={editPoziom}
                                onChange={(e) => handleFieldChange('poziom', e.target.value)}
                                className="w-20 h-8 text-center font-bold text-sm bg-primary text-white border-transparent focus:border-blue-400 placeholder:text-white/30 rounded-md shadow-md shadow-black/30"
                                maxLength={1}
                              />
                            </th>
                          )}
                          {/* Puste komórki dla pozostałych kolumn: Przeznaczenie, Atuty (gdy widoczne) */}
                          {!shouldHideColumns && !shouldHideJuniorSkiColumns && (
                            <>
                              <th className="px-4 py-2"></th>
                              <th className="px-4 py-2"></th>
                            </>
                          )}
                          {/* Dostępność */}
                          {showAvailabilityColumn && <th className="px-4 py-2"></th>}
                          {/* Akcja - opcjonalnie */}
                          {SHOW_ACTION_COLUMN && isEmployeeMode && <th className="px-4 py-2"></th>}
                        </tr>
                        {/* NOWA ZMIANA: Nowy układ kolumn */}
                        <tr>
                          <th
                            className="px-4 py-3 text-center text-xs font-bold text-white uppercase tracking-wider cursor-pointer hover:bg-[#0f2744]/70 transition-colors"
                            onClick={() => handleSort('MARKA')}
                          >
                            <div className="flex items-center justify-center gap-2">
                              Marka {renderSortIcon('MARKA')}
                            </div>
                          </th>
                          <th
                            className="px-4 py-3 text-center text-xs font-bold text-white uppercase tracking-wider cursor-pointer hover:bg-[#0f2744]/70 transition-colors"
                            onClick={() => handleSort('MODEL')}
                          >
                            <div className="flex items-center justify-center gap-2">
                              Model {renderSortIcon('MODEL')}
                              {isAvailabilityUnderRow && (
                                <span className="flex items-center gap-1 ml-2" onClick={(e) => e.stopPropagation()}>
                                  <span className="normal-case text-white/70">Dostępność:</span>
                                  {renderAvailabilityControls()}
                                </span>
                              )}
                            </div>
                          </th>
                          {hasAdultBoots && (
                            <th
                              className="px-4 py-3 text-left text-xs font-bold text-white uppercase tracking-wider cursor-pointer hover:bg-[#0f2744]/70 transition-colors"
                              onClick={() => handleSort('FLEX')}
                            >
                              <div className="flex items-center gap-2">
                                Flex {renderSortIcon('FLEX')}
                              </div>
                            </th>
                          )}
                          <th
                            className="px-4 py-3 text-center text-xs font-bold text-white uppercase tracking-wider cursor-pointer hover:bg-[#0f2744]/70 transition-colors"
                            onClick={() => handleSort('DLUGOSC')}
                          >
                            <div className="flex items-center justify-center gap-2">
                              Długość {renderSortIcon('DLUGOSC')}
                            </div>
                          </th>
                          {!shouldHideColumns && (
                            <>
                              <th className="px-4 py-3 text-center text-xs font-bold text-white uppercase tracking-wider">Wzrost (cm)</th>
                              <th className="px-4 py-3 text-left text-xs font-bold text-white uppercase tracking-wider">Waga (kg)</th>
                              <th
                                className="px-4 py-3 text-center text-xs font-bold text-white uppercase tracking-wider cursor-pointer hover:bg-[#0f2744]/70 transition-colors"
                                onClick={() => handleSort('POZIOM')}
                              >
                                <div className="flex items-center justify-center gap-2">
                                  Poziom {renderSortIcon('POZIOM')}
                                </div>
                              </th>
                            </>
                          )}
                          {!shouldHideColumns && !shouldHideJuniorSkiColumns && (
                            <>
                              <th
                                className="px-4 py-3 text-left text-xs font-bold text-white uppercase tracking-wider cursor-pointer hover:bg-[#0f2744]/70 transition-colors"
                                onClick={() => handleSort('PRZEZNACZENIE')}
                              >
                                <div className="flex items-center gap-2">
                                  Przeznaczenie {renderSortIcon('PRZEZNACZENIE')}
                                </div>
                              </th>
                              <th className="px-4 py-3 text-left text-xs font-bold text-white uppercase tracking-wider">
                                Atuty
                              </th>
                            </>
                          )}
                          {showAvailabilityColumn && (
                            <th className="px-4 py-3 text-left text-xs font-bold text-white uppercase tracking-wider">
                              <div className="flex items-center gap-2">
                                <span>Dostępność</span>
                                {renderAvailabilityControls()}
                              </div>
                            </th>
                          )}
                          {SHOW_ACTION_COLUMN && isEmployeeMode && (
                            <th className="px-4 py-3 text-left text-xs font-bold text-white uppercase tracking-wider">Akcja</th>
                          )}
                        </tr>
                      </thead>
                      <tbody className="bg-white/5 divide-y divide-white/10">
                        {currentEntries.map(({ ski, busy }, skiIndex) => (
                          <React.Fragment key={`${ski.ID}-${busy}`}>
                          {skiIndex === firstBusyIndex && (
                            <tr className="bg-red-900/40">
                              <td colSpan={tableColSpan} className="px-4 py-2 text-sm font-bold text-white uppercase tracking-wider">
                                🔴 Zajęty sprzęt
                              </td>
                            </tr>
                          )}
                          <tr className="hover:bg-white/10 transition-colors">
                            <td className="px-4 py-4 whitespace-nowrap text-sm text-white font-medium">
                              {formatBrandName(ski)}
                            </td>
                            <td className={`px-4 py-4 whitespace-nowrap text-sm text-white font-medium ${isAvailabilityUnderRow ? 'text-center' : ''}`}>
                              {formatModelName(ski)}
                              {/* Widoki VIP/TOP: dostępność pod pozycją, wyśrodkowana z modelem; w-0 min-w-full = zawijanie w szerokości komórki */}
                              {isAvailabilityUnderRow && (
                                <div className="mt-2 w-0 min-w-full [&>div]:justify-center">
                                  {generateAvailabilitySquares(ski, busy)}
                                </div>
                              )}
                            </td>
                            {hasAdultBoots && (
                              <td className="px-4 py-4 whitespace-nowrap text-sm text-white font-medium">
                                {(ski.TYP_SPRZETU === 'BUTY' && ski.KATEGORIA === 'DOROSLE')
                                  ? (extractFlexFromModel(ski.MODEL) || '-')
                                  : '-'
                                }
                              </td>
                            )}
                            <td className="px-4 py-4 whitespace-nowrap text-sm text-white font-medium">
                              {/* src/components/BrowseSkisComponent.tsx: Wyświetlanie rozmiarów z połówkami (24.5 → "24,5 cm") */}
                              {typeof ski.DLUGOSC === 'number' && ski.DLUGOSC % 1 !== 0
                                ? ski.DLUGOSC.toFixed(1).replace('.', ',') + ' cm'  // 24.5 → "24,5 cm"
                                : ski.DLUGOSC + ' cm'}  {/* 24 → "24 cm" */}
                            </td>
                            {!shouldHideColumns && (
                              <>
                                <td className={`px-4 py-4 whitespace-nowrap text-sm text-black font-semibold ${getCellColorClass(ski.ID, 'wzrost')}`}>
                                  {ski.WZROST_MIN}-{ski.WZROST_MAX}
                                </td>
                                <td className={`px-4 py-4 whitespace-nowrap text-sm text-black font-semibold ${getCellColorClass(ski.ID, 'waga')}`}>
                                  {ski.WAGA_MIN}-{ski.WAGA_MAX}
                                </td>
                                <td className={`px-4 py-4 whitespace-nowrap text-sm text-black font-semibold ${getCellColorClass(ski.ID, 'poziom')}`}>
                                  {formatLevel(ski.POZIOM)}
                                </td>
                              </>
                            )}
                            {!shouldHideColumns && !shouldHideJuniorSkiColumns && (
                              <>
                                <td className="px-4 py-4 whitespace-nowrap text-sm text-white font-medium">
                                  {formatPurpose(ski.PRZEZNACZENIE)}
                                </td>
                                <td className="px-4 py-4 whitespace-nowrap text-sm text-white font-medium">
                                  {ski.ATUTY || '-'}
                                </td>
                              </>
                            )}
                            {showAvailabilityColumn && (
                              <td className="px-4 py-4 whitespace-nowrap text-sm">
                                {generateAvailabilitySquares(ski, busy)}
                              </td>
                            )}
                            {SHOW_ACTION_COLUMN && isEmployeeMode && (
                              <td className="px-4 py-4 whitespace-nowrap text-sm">
                                <button
                                  onClick={() => handleEdit(ski)}
                                  className="bg-blue-600 hover:bg-blue-700 text-white px-3 py-1 rounded-lg text-sm font-bold uppercase tracking-wider transition-all shadow-sm border border-white/10 flex items-center gap-1"
                                  title="Edytuj sprzęt"
                                >
                                  ✏️ Edytuj
                                </button>
                              </td>
                            )}
                          </tr>
                          </React.Fragment>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Paginacja */}
                  {totalPages > 1 && (
                    <div className="bg-[#0f2744]/50 px-4 py-3 flex items-center justify-between border-t border-white/10 sm:px-6">
                      <div className="flex-1 flex justify-between sm:hidden">
                        <button
                          onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                          disabled={currentPage === 1}
                          className="relative inline-flex items-center px-4 py-2 border border-white/10 text-sm font-bold rounded-md text-white bg-[#0f2744]/50 hover:bg-[#0f2744]/70 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                        >
                          Poprzednia
                        </button>
                        <button
                          onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
                          disabled={currentPage === totalPages}
                          className="ml-3 relative inline-flex items-center px-4 py-2 border border-white/10 text-sm font-bold rounded-md text-white bg-[#0f2744]/50 hover:bg-[#0f2744]/70 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                        >
                          Następna
                        </button>
                      </div>
                      <div className="hidden sm:flex-1 sm:flex sm:items-center sm:justify-between">
                        <div>
                          <p className="text-sm text-white/90">
                            Pokazuję <span className="font-bold">{startIndex + 1}</span> do{' '}
                            <span className="font-bold">{Math.min(endIndex, displayEntries.length)}</span> z{' '}
                            <span className="font-bold">{displayEntries.length}</span> wyników
                          </p>
                        </div>
                        <div>
                          <nav className="relative z-0 inline-flex rounded-md shadow-sm -space-x-px" aria-label="Pagination">
                            <button
                              onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                              disabled={currentPage === 1}
                              className="relative inline-flex items-center px-2 py-2 rounded-l-md border border-white/10 bg-[#0f2744]/50 text-sm font-bold text-white hover:bg-[#0f2744]/70 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                            >
                              ←
                            </button>

                            {/* Numery stron */}
                            {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
                              const pageNum = Math.max(1, Math.min(totalPages - 4, currentPage - 2)) + i;
                              if (pageNum > totalPages) return null;

                              return (
                                <button
                                  key={pageNum}
                                  onClick={() => setCurrentPage(pageNum)}
                                  className={`relative inline-flex items-center px-4 py-2 border text-sm font-bold transition-all ${currentPage === pageNum
                                    ? 'z-10 bg-[#0f2744]/70 border-white/20 text-white'
                                    : 'bg-[#0f2744]/50 border-white/10 text-white hover:bg-[#0f2744]/70'
                                    }`}
                                >
                                  {pageNum}
                                </button>
                              );
                            })}

                            <button
                              onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
                              disabled={currentPage === totalPages}
                              className="relative inline-flex items-center px-2 py-2 rounded-r-md border border-white/10 bg-[#0f2744]/50 text-sm font-bold text-white hover:bg-[#0f2744]/70 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                            >
                              →
                            </button>
                          </nav>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Nagłówek dostępności - mobile */}
                <div className="block lg:hidden mb-4 flex items-center justify-between bg-black/20 rounded-xl border border-white/10 p-3">
                  <span className="text-white font-bold text-sm">Dostępność:</span>
                  <div className="flex gap-2">
                    <button
                      onClick={() => setHideReserved(v => !v)}
                      className={`px-2 rounded text-xs font-bold text-white ${hideReserved ? 'bg-red-500/40' : 'bg-gray-500/20'}`}
                      title={hideReserved ? 'Pokaż zarezerwowane numerki' : 'Ukryj zarezerwowane numerki'}
                    >
                      {hideReserved ? '🔴 ukryte' : '🔴 ukryj'}
                    </button>
                    <button
                      onClick={handleManualRefresh}
                      disabled={isRefreshingAvailability}
                      className="p-2 rounded bg-white/10 hover:bg-white/20 transition-colors disabled:opacity-50"
                      title="Odśwież dostępność"
                    >
                      {isRefreshingAvailability ? (
                        <span className="animate-spin">⟳</span>
                      ) : (
                        <span>🔄</span>
                      )}
                    </button>
                    <button
                      onClick={() => setAutoRefreshEnabled(!autoRefreshEnabled)}
                      className={`p-2 rounded transition-colors ${autoRefreshEnabled
                        ? 'bg-green-500/20'
                        : 'bg-gray-500/20'
                        }`}
                      title={autoRefreshEnabled ? 'Wyłącz auto-odświeżanie' : 'Włącz auto-odświeżanie'}
                    >
                      {autoRefreshEnabled ? (
                        <span className="text-green-400">⏱️</span>
                      ) : (
                        <span className="text-gray-400">⏸️</span>
                      )}
                    </button>
                  </div>
                </div>

                {/* Przyciski filtrowania długości - tylko dla VIP/TOP w mobile */}
                {(activeFilter === 'VIP' || activeFilter === 'TOP') && (
                  <div className="block lg:hidden mb-4 bg-black/20 rounded-xl border border-white/10 p-3">
                    <div className="text-white/80 text-sm font-bold uppercase mb-2">
                      Filtruj długość (cm):
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {['14', '15', '16', '17', '18'].map(prefix => (
                        <button
                          key={prefix}
                          onClick={() => toggleLengthFilter(prefix)}
                          className={`px-4 py-2 rounded-lg font-bold transition-all ${selectedLengthFilters.has(prefix)
                            ? 'bg-blue-600 text-white border-2 border-white/30 shadow-lg'
                            : 'bg-white/10 text-white border-2 border-white/20 hover:bg-white/20'
                            }`}
                        >
                          {prefix}0-{prefix}9
                        </button>
                      ))}
                    </div>
                    {selectedLengthFilters.size > 0 && (
                      <button
                        onClick={() => setSelectedLengthFilters(new Set())}
                        className="mt-2 w-full px-3 py-1.5 bg-red-600/80 hover:bg-red-700 text-white rounded-lg text-xs font-bold uppercase transition-all"
                      >
                        🗑️ Wyczyść filtry długości
                      </button>
                    )}
                  </div>
                )}

                {/* Karty - widoczne tylko na mobile */}
                <div className="block lg:hidden space-y-3">
                  {currentEntries.map(({ ski, busy }, skiIndex) => (
                    <React.Fragment key={`${ski.ID}-${busy}`}>
                    {skiIndex === firstBusyIndex && (
                      <div className="px-4 py-2 rounded-xl bg-red-900/40 text-white text-sm font-bold uppercase tracking-wider">
                        🔴 Zajęty sprzęt
                      </div>
                    )}
                    <div
                      className="bg-black/20 rounded-xl border border-white/10 shadow-lg backdrop-blur-md p-4"
                    >
                      {/* Nagłówek karty - Marka, Model */}
                      <div className="mb-3 border-b border-white/10 pb-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex-1">
                            <div className="text-white font-bold text-lg">
                              {formatBrandName(ski)} {formatModelName(ski)}
                            </div>
                            {/* Długość - pomiędzy nazwą a kodem */}
                            <div className="text-white font-bold text-base mt-1">
                              {typeof ski.DLUGOSC === 'number' && ski.DLUGOSC % 1 !== 0
                                ? ski.DLUGOSC.toFixed(1).replace('.', ',') + ' cm'
                                : ski.DLUGOSC + ' cm'}
                            </div>
                            <div className="text-white/60 text-xs mt-1">
                              KOD: {ski.KOD}
                            </div>
                          </div>
                          {/* Przycisk rozwijania/zwijania szczegółów */}
                          <button
                            onClick={() => toggleCardExpanded(ski.ID)}
                            className="flex-shrink-0 p-2 rounded-lg bg-white/10 hover:bg-white/20 transition-colors"
                            title={expandedCards.has(ski.ID) ? "Zwiń szczegóły" : "Rozwiń szczegóły"}
                          >
                            <span className="text-white text-lg">
                              {expandedCards.has(ski.ID) ? '▲' : '▼'}
                            </span>
                          </button>
                        </div>
                      </div>

                      {/* Grid ze szczegółami - widoczny tylko gdy rozwinięty */}
                      {expandedCards.has(ski.ID) && (
                        <div className="grid grid-cols-2 gap-3 mb-3">

                          {/* Flex (tylko dla butów dorosłych) */}
                          {hasAdultBoots && ski.TYP_SPRZETU === 'BUTY' && ski.KATEGORIA === 'DOROSLE' && (
                            <div>
                              <div className="text-white/60 text-xs uppercase">Flex</div>
                              <div className="text-white font-medium">
                                {extractFlexFromModel(ski.MODEL) || '-'}
                              </div>
                            </div>
                          )}

                          {/* Wzrost, Waga, Poziom - jeśli nie ukryte */}
                          {!shouldHideColumns && (
                            <>
                              <div>
                                <div className="text-white/60 text-xs uppercase">Wzrost</div>
                                <div className={`font-medium ${getCellColorClass(ski.ID, 'wzrost')}`}>
                                  {ski.WZROST_MIN}-{ski.WZROST_MAX} cm
                                </div>
                              </div>
                              <div>
                                <div className="text-white/60 text-xs uppercase">Waga</div>
                                <div className={`font-medium ${getCellColorClass(ski.ID, 'waga')}`}>
                                  {ski.WAGA_MIN}-{ski.WAGA_MAX} kg
                                </div>
                              </div>
                              <div>
                                <div className="text-white/60 text-xs uppercase">Poziom</div>
                                <div className={`font-medium ${getCellColorClass(ski.ID, 'poziom')}`}>
                                  {formatLevel(ski.POZIOM)}
                                </div>
                              </div>
                            </>
                          )}

                          {/* Przeznaczenie, Atuty - jeśli nie ukryte */}
                          {!shouldHideColumns && !shouldHideJuniorSkiColumns && (
                            <>
                              <div>
                                <div className="text-white/60 text-xs uppercase">Przeznaczenie</div>
                                <div className="text-white font-medium">
                                  {formatPurpose(ski.PRZEZNACZENIE)}
                                </div>
                              </div>
                              <div>
                                <div className="text-white/60 text-xs uppercase">Atuty</div>
                                <div className="text-white font-medium">
                                  {ski.ATUTY || '-'}
                                </div>
                              </div>
                            </>
                          )}
                        </div>
                      )}

                      {/* SEKCJA DOSTĘPNOŚCI - wyróżniona, zawsze widoczna */}
                      <div className="mt-3 pt-3 border-t border-white/10">
                        <div className="flex items-center justify-between mb-2">
                          <div className="text-white/80 text-sm font-bold uppercase">
                            Dostępność
                          </div>
                        </div>
                        <div className="bg-black/30 rounded-lg p-3">
                          {/* Widok zwinięty: tylko kwadraty */}
                          {!expandedCards.has(ski.ID) && generateAvailabilitySquares(ski, busy)}
                          {/* Widok rozwinięty: kwadraty z kodami w 3 kolumnach */}
                          {expandedCards.has(ski.ID) && (() => {
                            const sameModelSkis = getVisibleGroupSkis(ski, busy);
                            return (
                              <div className="grid grid-cols-3 gap-2">
                                {sameModelSkis.map((s, index) => {
                                  const availabilityInfo = s.KOD ? availabilityStatuses.get(s.KOD) : null;
                                  let bgColor = 'bg-green-500';
                                  if (availabilityInfo) {
                                    if (availabilityInfo.color === 'red') {
                                      bgColor = 'bg-red-500';
                                    } else if (availabilityInfo.color === 'yellow') {
                                      bgColor = 'bg-yellow-500';
                                    }
                                  }
                                  return (
                                    <div key={s.KOD || `no-code-${index}`} className="flex items-center gap-1 text-xs">
                                      <span className={`inline-block w-5 h-5 text-white text-xs font-bold rounded flex items-center justify-center ${bgColor}`}>
                                        {s.NUMER ?? index + 1}
                                      </span>
                                      <span className="text-white/80 truncate" title={s.KOD || 'Brak kodu'}>
                                        {s.KOD || '-'}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            );
                          })()}
                        </div>
                      </div>

                      {/* Przycisk Edytuj - tylko dla pracowników */}
                      {isEmployeeMode && (
                        <div className="mt-3 pt-3 border-t border-white/10">
                          <button
                            onClick={() => handleEdit(ski)}
                            className="w-full bg-blue-600 hover:bg-blue-700 text-white px-3 py-2 rounded-lg text-sm font-bold uppercase tracking-wider transition-all shadow-sm border border-white/10 flex items-center justify-center gap-1"
                          >
                            ✏️ Edytuj
                          </button>
                        </div>
                      )}
                    </div>
                    </React.Fragment>
                  ))}

                  {/* Paginacja - mobile */}
                  {totalPages > 1 && (
                    <div className="bg-[#0f2744]/50 rounded-xl border border-white/10 px-4 py-3 flex items-center justify-between">
                      <button
                        onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                        disabled={currentPage === 1}
                        className="relative inline-flex items-center px-4 py-2 border border-white/10 text-sm font-bold rounded-md text-white bg-[#0f2744]/50 hover:bg-[#0f2744]/70 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                      >
                        Poprzednia
                      </button>
                      <div className="text-sm text-white/90">
                        <span className="font-bold">{currentPage}</span> / <span className="font-bold">{totalPages}</span>
                      </div>
                      <button
                        onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
                        disabled={currentPage === totalPages}
                        className="relative inline-flex items-center px-4 py-2 border border-white/10 text-sm font-bold rounded-md text-white bg-[#0f2744]/50 hover:bg-[#0f2744]/70 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                      >
                        Następna
                      </button>
                    </div>
                  )}
                </div>

                {/* Informacje o sortowaniu */}
                {hasSelectedGroup && (
                  <div className="mt-4 text-sm text-white/80">
                    <p>
                      Sortowanie: <span className="font-bold">{sortConfig.field}</span> (
                      {sortConfig.direction === 'asc' ? 'rosnąco' : 'malejąco'})
                    </p>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* Modal edycji/dodawania - tylko w trybie pracownika */}
        {isEmployeeMode && (
          <SkiEditModal
            isOpen={isModalOpen}
            mode={modalMode}
            ski={selectedSki}
            allSkisInGroup={selectedSki ? getSkisInGroup(selectedSki) : undefined}
            onClose={handleCloseModal}
            onSave={handleSave}
          />
        )}

        {isHistoryPanelOpen && client && (
          <ClientHistoryPanel client={client} onClose={() => setIsHistoryOpen(false)} />
        )}

        {/* Toast notifications są teraz obsługiwane przez ToastProvider w App.tsx */}
      </div>
    </div>
  );
};

