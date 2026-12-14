// src/components/EquipmentTimeline.tsx: Komponent wizualizacji timeline dla konfliktów sprzętu
// Używa react-calendar-timeline do wyświetlania rezerwacji i wypożyczeń w formie Gantt chart

import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Timeline, { TimelineMarkers, TodayMarker, CustomMarker } from 'react-calendar-timeline';
import 'react-calendar-timeline/dist/style.css';
import type { ConflictInfo } from '../types/conflict.types';

interface EquipmentTimelineProps {
  conflictInfo: ConflictInfo[];
  dateFrom: Date;
  dateTo: Date;
}

// Typy dla react-calendar-timeline
interface TimelineItem {
  id: string;
  group: string;
  title: string;
  start_time: number; // timestamp w milisekundach
  end_time: number; // timestamp w milisekundach
  canMove?: boolean;
  canResize?: boolean;
  className?: string;
}

interface TimelineGroup {
  id: string;
  title: string;
  rightTitle?: string;
  height?: number;
  stackItems?: boolean;
}

/**
 * Konwertuje dane konfliktów na format wymagany przez react-calendar-timeline
 */
function prepareTimelineData(
  conflictInfo: ConflictInfo[]
): { items: TimelineItem[]; groups: TimelineGroup[] } {
  const items: TimelineItem[] = [];
  const groups: TimelineGroup[] = [];
  
  // Dla każdego sprzętu z konfliktami
  for (const info of conflictInfo) {
    // Dodaj grupę (wiersz w timeline)
    groups.push({
      id: info.kod,
      title: `${info.sprzet} (${info.kod})`,
      rightTitle: `${info.konflikty.length} konflikt${info.konflikty.length !== 1 ? 'ów' : ''}`,
      stackItems: true
    });
    
    // Dodaj wszystkie rezerwacje tego sprzętu jako itemy
    for (const reservation of info.wszystkieRezerwacje) {
      const startDate = new Date(reservation.od);
      const endDate = new Date(reservation.do);
      
      // Sprawdź czy rezerwacja jest w konflikcie
      const isInConflict = info.konflikty.some(conflict => 
        (conflict.rezerwacja1.kod === reservation.kod && 
         conflict.rezerwacja1.od.getTime() === startDate.getTime()) ||
        (conflict.rezerwacja2.kod === reservation.kod && 
         conflict.rezerwacja2.od.getTime() === startDate.getTime())
      );
      
      // Tytuł itemu: klient + numer rezerwacji
      const title = `${reservation.klient}${reservation.numer ? ` (${reservation.numer})` : ''}`;
      
      items.push({
        id: `${info.kod}-${startDate.getTime()}`,
        group: info.kod,
        title: title,
        start_time: startDate.getTime(), // Konwersja Date na timestamp
        end_time: endDate.getTime(), // Konwersja Date na timestamp
        canMove: false,
        canResize: false,
        className: isInConflict ? 'timeline-item-conflict' : 'timeline-item-normal'
      });
    }
  }
  
  return { items, groups };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const SIDEBAR_WIDTH_PX = 200;
// Nazwy klientów są wielkimi literami (~9 px/znak przy 12-13 px czcionki) + margines paska
const CHAR_PX = 9;
const ITEM_PADDING_PX = 24;
const MIN_PX_PER_DAY = 16;
const MAX_PX_PER_DAY = 48;
const MIN_VISIBLE_DAYS = 14;

/** Najmniejsza skala (px na dzień), przy której nazwa klienta mieści się w pasku; ograniczona do rozsądnego zakresu */
function requiredPxPerDay(items: TimelineItem[]): number {
  let needed = MIN_PX_PER_DAY;
  for (const item of items) {
    const days = Math.max(1, (item.end_time - item.start_time) / DAY_MS);
    needed = Math.max(needed, (item.title.length * CHAR_PX + ITEM_PADDING_PX) / days);
  }
  return Math.min(needed, MAX_PX_PER_DAY);
}

/** Początek najwcześniejszej rezerwacji uczestniczącej w jakimkolwiek konflikcie */
function firstConflictStartOf(conflictInfo: ConflictInfo[]): number | null {
  let first: number | null = null;
  for (const info of conflictInfo) {
    for (const conflict of info.konflikty) {
      const start = Math.min(conflict.rezerwacja1.od.getTime(), conflict.rezerwacja2.od.getTime());
      if (first === null || start < first) first = start;
    }
  }
  return first;
}

export const EquipmentTimeline: React.FC<EquipmentTimelineProps> = ({
  conflictInfo,
  dateFrom,
  dateTo
}) => {
  // Przygotuj dane dla timeline
  const { items, groups } = useMemo(() => {
    return prepareTimelineData(conflictInfo);
  }, [conflictInfo]);
  
  // Oblicz zakres dat dla timeline (z marginesem) - jako timestampy
  const timelineStart = useMemo(() => {
    const start = new Date(dateFrom);
    start.setDate(start.getDate() - 1); // 1 dzień wcześniej
    return start.getTime(); // Konwersja na timestamp
  }, [dateFrom]);
  
  const timelineEnd = useMemo(() => {
    const end = new Date(dateTo);
    end.setDate(end.getDate() + 1); // 1 dzień później
    return end.getTime(); // Konwersja na timestamp
  }, [dateTo]);

  // Skala czytelności: tyle pikseli na dzień, żeby najdłuższa nazwa klienta mieściła się w swoim pasku
  const pxPerDay = useMemo(() => requiredPxPerDay(items), [items]);
  // Szerokość obszaru wykresu - na jej podstawie liczymy, ile dni widać naraz
  const containerRef = useRef<HTMLDivElement>(null);
  const [viewportPx, setViewportPx] = useState(1100);
  useLayoutEffect(() => {
    if (containerRef.current) setViewportPx(containerRef.current.clientWidth);
  }, [conflictInfo]);

  const visibleMs = Math.max(MIN_VISIBLE_DAYS * DAY_MS, ((viewportPx - SIDEBAR_WIDTH_PX) / pxPerDay) * DAY_MS);
  const firstConflictStart = useMemo(() => firstConflictStartOf(conflictInfo), [conflictInfo]);

  // Widoczny wycinek osi czasu: zaczyna się przy pierwszym konflikcie, szerokość dobrana do czytelności; resztę oglądamy przesuwając
  const [range, setRange] = useState<{ start: number; end: number } | null>(null);
  useLayoutEffect(() => {
    const total = timelineEnd - timelineStart;
    const span = Math.min(visibleMs, total);
    const start = Math.min(Math.max((firstConflictStart ?? timelineStart) - 2 * DAY_MS, timelineStart), timelineEnd - span);
    setRange({ start, end: start + span });
  }, [timelineStart, timelineEnd, visibleMs, firstConflictStart]);

  /** Utrzymuje okno w granicach okresu analizy (przesuwa je, nie skracając) */
  const clampRange = useCallback((start: number, end: number) => {
    const span = Math.min(end - start, timelineEnd - timelineStart);
    const clampedStart = Math.min(Math.max(start, timelineStart), timelineEnd - span);
    return { start: clampedStart, end: clampedStart + span };
  }, [timelineStart, timelineEnd]);

  const handleTimeChange = useCallback(
    (start: number, end: number, updateScrollCanvas: (start: number, end: number) => void) => {
      const next = clampRange(start, end);
      setRange(next);
      updateScrollCanvas(next.start, next.end);
    },
    [clampRange]
  );

  const shiftRange = (direction: -1 | 1) => {
    if (!range) return;
    const step = ((range.end - range.start) / 2) * direction;
    setRange(clampRange(range.start + step, range.end + step));
  };
  
  // src/components/EquipmentTimeline.tsx: Oblicz dynamiczną wysokość na podstawie liczby stackowanych itemów
  const timelineHeight = useMemo(() => {
    // Dla każdej grupy, oblicz ile itemów jest stackowanych (nakładających się czasowo)
    let maxHeight = 0;
    
    for (const group of groups) {
      const groupItems = items.filter(item => item.group === group.id);
      
      // Sortuj itemy po czasie rozpoczęcia
      const sortedItems = [...groupItems].sort((a, b) => a.start_time - b.start_time);
      
      // Oblicz maksymalną liczbę poziomów stackowania dla tej grupy
      let maxLevels = 1;
      const levels: Array<{ end: number }> = [];
      
      for (const item of sortedItems) {
        // Znajdź pierwszy wolny poziom
        let foundLevel = false;
        for (let i = 0; i < levels.length; i++) {
          if (levels[i].end <= item.start_time) {
            // Ten poziom jest wolny, użyj go
            levels[i] = { end: item.end_time };
            foundLevel = true;
            break;
          }
        }
        
        if (!foundLevel) {
          // Wszystkie poziomy zajęte, dodaj nowy
          levels.push({ end: item.end_time });
          maxLevels = Math.max(maxLevels, levels.length);
        }
      }
      
      // Wysokość grupy = lineHeight (60px) + miejsce na stackowane itemy
      const groupHeight = 60 + (maxLevels - 1) * 45; // 45px na każdy dodatkowy poziom
      maxHeight += groupHeight;
    }
    
    // Dodaj margines na nagłówek (około 80px) i minimalną wysokość
    return Math.max(400, maxHeight + 100);
  }, [groups, items]);

  // Jeśli brak danych, wyświetl komunikat
  if (conflictInfo.length === 0) {
    return (
      <div className="flex items-center justify-center h-64 bg-brand-dark/40 backdrop-blur-sm rounded-[20px] border border-white/10 shadow-lg shadow-black/20">
        <p className="text-white/70">Brak konfliktów w wybranym okresie</p>
      </div>
    );
  }
  
  return (
    <div className="w-full bg-brand-dark/40 backdrop-blur-sm rounded-[20px] border border-white/10 shadow-lg shadow-black/20 p-4">
      <div className="mb-4 flex items-center gap-4 text-sm">
        <div className="flex items-center gap-2">
          <div className="w-4 h-4 bg-red-400/70 rounded shadow-sm"></div>
          <span className="text-white/90">Konflikt (przerwa &lt; 2 dni)</span>
        </div>
        <div className="flex items-center gap-2">
          <div className="w-4 h-4 bg-blue-400/70 rounded shadow-sm"></div>
          <span className="text-white/90">Normalna rezerwacja</span>
        </div>
      </div>
      
      <div className="mb-2 flex items-center gap-2 text-sm">
        <button
          onClick={() => shiftRange(-1)}
          className="px-3 py-1 rounded-md bg-white/10 hover:bg-white/20 text-white font-semibold transition-colors"
          title="Przesuń widok wcześniej"
        >
          ◀ Wcześniej
        </button>
        <button
          onClick={() => shiftRange(1)}
          className="px-3 py-1 rounded-md bg-white/10 hover:bg-white/20 text-white font-semibold transition-colors"
          title="Przesuń widok później"
        >
          Później ▶
        </button>
        {range && (
          <span className="text-white/70">
            {new Date(range.start).toLocaleDateString('pl-PL')} – {new Date(range.end).toLocaleDateString('pl-PL')}
          </span>
        )}
      </div>

      <div ref={containerRef} className="timeline-container" style={{ minHeight: timelineHeight, height: 'auto' }}>
        {range && (
        <Timeline
          groups={groups}
          items={items}
          visibleTimeStart={range.start}
          visibleTimeEnd={range.end}
          onTimeChange={handleTimeChange}
          minZoom={24 * 60 * 60 * 1000} // 1 dzień
          maxZoom={365 * 24 * 60 * 60 * 1000} // 1 rok
          lineHeight={60}
          itemHeightRatio={0.75}
          canMove={false}
          canResize={false}
          canChangeGroup={false}
          stackItems={true}
          sidebarWidth={SIDEBAR_WIDTH_PX} // src/components/EquipmentTimeline.tsx: Poszerzenie sidebar do 200px dla lepszej czytelności
        >
          <TimelineMarkers>
            <TodayMarker />
            <CustomMarker date={new Date(dateFrom).getTime()}>
              {({ styles }) => (
                <div
                  style={{
                    ...styles,
                    backgroundColor: '#10b981',
                    width: '2px',
                    zIndex: 1000
                  }}
                />
              )}
            </CustomMarker>
            <CustomMarker date={new Date(dateTo).getTime()}>
              {({ styles }) => (
                <div
                  style={{
                    ...styles,
                    backgroundColor: '#ef4444',
                    width: '2px',
                    zIndex: 1000
                  }}
                />
              )}
            </CustomMarker>
          </TimelineMarkers>
        </Timeline>
        )}
      </div>
      
      <style>{`
        .timeline-container .rct-item.timeline-item-conflict {
          background-color: rgba(248, 113, 113, 0.7) !important;
          border-color: rgba(248, 113, 113, 0.9) !important;
          border-width: 2px !important;
          box-shadow: 0 2px 4px rgba(248, 113, 113, 0.3) !important;
        }
        
        .timeline-container .rct-item.timeline-item-normal {
          background-color: rgba(96, 165, 250, 0.7) !important;
          border-color: rgba(96, 165, 250, 0.9) !important;
          box-shadow: 0 2px 4px rgba(96, 165, 250, 0.2) !important;
        }
        
        .timeline-container .rct-sidebar {
          background-color: rgba(20, 20, 30, 0.9) !important;
          border-right: 1px solid rgba(255, 255, 255, 0.1) !important;
          backdrop-filter: blur(8px) !important;
        }
        
        .timeline-container .rct-sidebar-row {
          border-bottom: 1px solid rgba(255, 255, 255, 0.05) !important;
          color: rgba(255, 255, 255, 0.95) !important;
          white-space: normal !important;      /* src/components/EquipmentTimeline.tsx: Zezwól na zawijanie tekstu */
          word-wrap: break-word !important;    /* src/components/EquipmentTimeline.tsx: Złam długie słowa */
          overflow-wrap: break-word !important; /* src/components/EquipmentTimeline.tsx: Nowoczesna alternatywa */
          padding: 8px 12px !important;        /* src/components/EquipmentTimeline.tsx: Więcej paddingu poziomego dla lepszego odstępu */
          line-height: 1.4 !important;         /* src/components/EquipmentTimeline.tsx: Lepszy line-height dla czytelności */
          display: flex !important;            /* src/components/EquipmentTimeline.tsx: Użyj flexbox */
          align-items: center !important;      /* src/components/EquipmentTimeline.tsx: Wyśrodkuj tekst pionowo */
          font-size: 13px !important;         /* src/components/EquipmentTimeline.tsx: Nieco mniejsza czcionka dla lepszego dopasowania */
          background-color: rgba(30, 30, 40, 0.5) !important;  /* src/components/EquipmentTimeline.tsx: Subtelne tło dla każdego wiersza */
          margin-bottom: 2px !important;      /* src/components/EquipmentTimeline.tsx: Wizualne oddzielenie między wierszami */
        }
        
        .timeline-container .rct-sidebar-row:hover {
          background-color: rgba(255, 255, 255, 0.05) !important;
        }
        
        .timeline-container .rct-header-root {
          background-color: rgba(15, 15, 25, 0.95) !important;
          border-bottom: 1px solid rgba(255, 255, 255, 0.1) !important;
          backdrop-filter: blur(8px) !important;
        }
        
        .timeline-container .rct-calendar-header {
          background-color: rgba(15, 15, 25, 0.95) !important;
          color: rgba(255, 255, 255, 0.95) !important;
        }
        
        .timeline-container .rct-dateHeader {
          background-color: rgba(20, 20, 30, 0.9) !important;
          border-right: 1px solid rgba(255, 255, 255, 0.1) !important;
          color: rgba(255, 255, 255, 0.95) !important;
          backdrop-filter: blur(8px) !important;
        }
        
        .timeline-container .rct-vertical-lines .rct-vl {
          border-right: 1px solid rgba(255, 255, 255, 0.1) !important;
        }
        
        .timeline-container .rct-horizontal-lines .rct-hl {
          border-bottom: 1px solid rgba(255, 255, 255, 0.05) !important;
        }
      `}</style>
    </div>
  );
};

