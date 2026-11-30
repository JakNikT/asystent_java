// src/components/dashboard/DashboardHeader.tsx: Komponent layoutowy nagłówka z logo i kontenerem formularza

import React, { Suspense, lazy, useState } from 'react';
import EquipmentFilters from './EquipmentFilters';
// Lazy: modal ciągnie react-calendar-timeline + moment - nie ładujemy ich w głównym bundlu
const ConflictCheckerModal = lazy(() =>
  import('../ConflictCheckerModal').then(m => ({ default: m.ConflictCheckerModal }))
);
const TravelAgencyCheckerModal = lazy(() =>
  import('../TravelAgencyCheckerModal').then(m => ({ default: m.TravelAgencyCheckerModal }))
);
import type { AppMode } from '../../types/dashboard.types';

interface DashboardHeaderProps {
  children: React.ReactNode;
  equipmentTypeFilter?: string;
  categoryFilter?: string;
  appMode?: AppMode;
  onQuickFilter?: (type: string, category: string) => void;
  onShowAllEquipment?: () => void;
  isEmployeeMode: boolean;
}

const DashboardHeader: React.FC<DashboardHeaderProps> = ({ 
  children,
  equipmentTypeFilter = '',
  categoryFilter = '',
  appMode = 'search',
  onQuickFilter,
  onShowAllEquipment,
  isEmployeeMode
}) => {
  const [isConflictModalOpen, setIsConflictModalOpen] = useState(false);
  const [isTravelAgencyModalOpen, setIsTravelAgencyModalOpen] = useState(false);
  
  return (
    <>
      {/* Logo "narty poznań" - POWIĘKSZONE okrągłe logo z cieniem - NAD całym layoutem */}
      <div className="flex items-center justify-center mt-4 lg:mt-6 mb-4 lg:mb-6">
        <img 
          src="/images/logo.png" 
          alt="Narty Poznań Logo" 
          className={`w-[180px] h-[180px] lg:w-[220px] lg:h-[220px] rounded-full object-cover shadow-2xl shadow-black/50 border-4 border-white/10 ${isEmployeeMode ? 'cursor-pointer hover:opacity-80 transition-opacity' : ''}`}
          style={{ clipPath: 'circle(50%)' }}
          onClick={isEmployeeMode ? () => setIsConflictModalOpen(true) : undefined}
          title={isEmployeeMode ? 'Kliknij aby sprawdzić konflikty w kalendarzu sprzętu' : undefined}
        />
      </div>

      {/* Porównanie listy biura podróży z klientami FireSnow (tylko pracownik - dane osobowe) */}
      {isEmployeeMode && (
        <div className="flex justify-center -mt-2 mb-2">
          <button
            onClick={() => setIsTravelAgencyModalOpen(true)}
            className="px-4 py-2 rounded-lg bg-black/20 hover:bg-black/40 text-white/80 hover:text-white text-sm font-semibold transition-all"
          >
            🚌 Klienci biura podróży
          </button>
        </div>
      )}
      {isEmployeeMode && isTravelAgencyModalOpen && (
        <Suspense fallback={null}>
          <TravelAgencyCheckerModal
            isOpen={isTravelAgencyModalOpen}
            onClose={() => setIsTravelAgencyModalOpen(false)}
          />
        </Suspense>
      )}
      
      {/* Modal sprawdzania konfliktów (tylko dla pracownika - zawiera dane klientów) */}
      {isEmployeeMode && isConflictModalOpen && (
        <Suspense fallback={null}>
          <ConflictCheckerModal
            isOpen={isConflictModalOpen}
            onClose={() => setIsConflictModalOpen(false)}
          />
        </Suspense>
      )}
      
      {/* Main Content Container - bez zewnętrznego layoutu */}
      <div className="w-full max-w-[1100px] mx-auto my-4 lg:my-6 flex flex-col gap-4 px-3 lg:px-0">
        <div className="w-full bg-brand-dark/50 backdrop-blur-sm rounded-[20px] flex flex-col lg:flex-row items-center justify-center gap-3 p-3 lg:p-6 border border-white/10 shadow-xl shadow-black/30">
          {children}
        </div>

        {/* Equipment Filters Container - na dole z tym samym stylem */}
        {onQuickFilter && onShowAllEquipment && (
          <div className="w-full bg-brand-dark/50 backdrop-blur-sm rounded-[20px] flex flex-col items-center justify-center gap-3 p-4 lg:p-6 border border-white/10 shadow-xl shadow-black/30">
            <EquipmentFilters
              equipmentTypeFilter={equipmentTypeFilter}
              categoryFilter={categoryFilter}
              appMode={appMode}
              onQuickFilter={onQuickFilter}
              onShowAllEquipment={onShowAllEquipment}
            />
          </div>
        )}
      </div>
    </>
  );
};

export default DashboardHeader;




