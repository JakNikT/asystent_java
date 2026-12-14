/**
 * src/components/dashboard/Dashboard.tsx: Główny komponent Dashboard
 * Po refaktoryzacji - używa hooka useDashboardState i mniejszych komponentów
 */

import React, { Suspense, lazy, useMemo, useState } from 'react';
// Lazy: okno konfliktów ciągnie react-calendar-timeline + moment - nie ładujemy ich w głównym bundlu
const ConflictCheckerModal = lazy(() =>
  import('../ConflictCheckerModal').then(m => ({ default: m.ConflictCheckerModal }))
);
// src/components/dashboard/Dashboard.tsx: Lazy loading dla dużych komponentów w celu optymalizacji rozmiaru chunków
// Konwertujemy named exports na default exports dla React.lazy
const BrowseSkisComponent = lazy(() => 
  import('../BrowseSkisComponent').then(module => ({ default: module.BrowseSkisComponent }))
);
const ReservationsView = lazy(() => 
  import('../ReservationsView').then(module => ({ default: module.ReservationsView }))
);
const HistoryView = lazy(() => 
  import('../HistoryView').then(module => ({ default: module.HistoryView }))
);
import TabNavigation from './TabNavigation';
import DashboardHeader from './DashboardHeader';
import { DashboardForm } from './DashboardForm';
import { DashboardActions } from './DashboardActions';
import PasswordModal from '../PasswordModal';
import { Layout } from '../layout/Layout';
import { useDashboardState } from './useDashboardState';
import type { SearchCriteria } from '../../types/ski.types';
import { ConflictAlertBar, CONFLICT_ALERT_BAR_HEIGHT } from '../ConflictAlertBar';
import { useConflictMonitor } from '../../hooks/useConflictMonitor';

const Dashboard: React.FC = () => {
  // src/components/dashboard/Dashboard.tsx: Użycie hooka zarządzania stanem
  const dashboardState = useDashboardState();
  
  // Destrukturyzacja stanu i funkcji z hooka
  const {
    tabs,
    activeTabId,
    activeTab,
    appMode,
    hasSelectedGroup,
    setHasSelectedGroup,
    equipmentTypeFilter,
    categoryFilter,
    isPasswordModalOpen,
    passwordError,
    isEmployeeMode,
    skisDatabase,
    formData,
    formErrors,
    addNewTab,
    removeTab,
    setActiveTabId,
    handleInputChange,
    handleClear,
    setAppMode,
    handleBrowseMode,
    handleBackToSearch,
    handleShowAllEquipment,
    handleQuickFilterInSearch,
    handleToggleEmployeeMode,
    updateActiveTab,
    handlePasswordSubmit,
    setIsPasswordModalOpen,
    setPasswordError,
    parseDate,
    handleDateChange,
    handleBrowseCriteriaChange,
    handleFilterSearchChange,
    loadDatabase,
    computedInitialFilter,
    heightRef,
    weightRef,
    levelRef,
    genderRef,
    shoeSizeRef,
  } = dashboardState;

  // Kryteria dla Przeglądaj: stabilna tożsamość (zależności prymitywne) - nowe obiekty Date z parseDate
  // co render zmieniały tożsamość callbacków w BrowseSkisComponent i wywoływały refetch przy każdym znaku
  const browseCriteria = useMemo<Partial<SearchCriteria>>(() => ({
    wzrost: formData.height.value ? parseInt(formData.height.value) : undefined,
    waga: formData.weight.value ? parseInt(formData.weight.value) : undefined,
    poziom: formData.level ? parseInt(formData.level) : undefined,
    plec: formData.gender ? (formData.gender.toUpperCase() as 'M' | 'K' | 'W') : undefined,
    dateFrom: parseDate(formData.dateFrom),
    dateTo: parseDate(formData.dateTo)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- parseDate jest czystą funkcją parsującą string
  }), [formData.height.value, formData.weight.value, formData.level, formData.gender, formData.dateFrom, formData.dateTo]);

  // Monitor konfliktów w tle: czerwony pasek na górze, gdy pojawi się nowy konflikt.
  // Gdy okno konfliktów jest otwarte, nowe konflikty widać w nim, więc pasek jest ukryty.
  const [isConflictModalOpen, setIsConflictModalOpen] = useState(false);
  const conflictMonitor = useConflictMonitor(isEmployeeMode);
  // Pasek świeci też na koncie wylogowanym (bez szczegółów) - przypomina, żeby się zalogować
  const showAlertBar = !isConflictModalOpen && conflictMonitor.newConflicts.length > 0;
  // Widoki pełnoekranowe zaczynają się pod paskiem, żeby ich nagłówki nie były zasłonięte
  const overlayStyle = showAlertBar ? { top: CONFLICT_ALERT_BAR_HEIGHT } : undefined;

  return (
    <>
    {showAlertBar && (
      <>
        <ConflictAlertBar
          newConflicts={conflictMonitor.newConflicts}
          isEmployee={isEmployeeMode}
          onOpen={isEmployeeMode ? () => setIsConflictModalOpen(true) : handleToggleEmployeeMode}
        />
        <div style={{ height: CONFLICT_ALERT_BAR_HEIGHT }} aria-hidden="true" />
      </>
    )}
    <Layout
      stickyTop={showAlertBar ? CONFLICT_ALERT_BAR_HEIGHT : 0}
      navigation={
        /* Tabs Navigation - System kart osób i przycisk logowania pracownika */
        appMode !== 'history' && appMode !== 'reservations' ? (
          <TabNavigation
            tabs={tabs}
            activeTabId={activeTabId}
            onTabChange={setActiveTabId}
            onAddTab={addNewTab}
            onRemoveTab={removeTab}
            isEmployeeMode={isEmployeeMode}
            onToggleEmployeeMode={handleToggleEmployeeMode}
            appMode={appMode}
          />
        ) : null
      }
      header={
        /* Header Section - responsywne - NOWY LAYOUT: Logo ponad formularzem */
        <DashboardHeader
          equipmentTypeFilter={equipmentTypeFilter}
          categoryFilter={categoryFilter}
          appMode={appMode}
          onQuickFilter={handleQuickFilterInSearch}
          onShowAllEquipment={handleShowAllEquipment}
          isEmployeeMode={isEmployeeMode}
          onOpenConflicts={() => setIsConflictModalOpen(true)}
        >
          <DashboardForm
            formData={formData}
            formErrors={formErrors}
            onFieldChange={handleInputChange as (section: keyof FormData | string, field: string, value: string, el?: HTMLInputElement) => void}
            onDateChange={handleDateChange}
            heightRef={heightRef}
            weightRef={weightRef}
            levelRef={levelRef}
            genderRef={genderRef}
            shoeSizeRef={shoeSizeRef}
          />
          <DashboardActions
            isEmployeeMode={isEmployeeMode}
            appMode={appMode}
            onClear={handleClear}
            onBrowse={() => handleBrowseMode(false)}
            onHistory={() => setAppMode('history')}
            onReservations={() => setAppMode('reservations')}
          />
        </DashboardHeader>
      }
    >
        {/* Results Section - responsywna */}
        {/* WYŁĄCZONE: Inteligentne sugestie i Results Container z kartami nart */}
        {/* Kod został wyłączony - w nowym systemie wyniki są wyświetlane tylko w widoku "Przeglądaj" (BrowseSkisComponent) */}
        {/* Użyj przycisku "Przeglądaj" aby zobaczyć wszystkie narty z filtrowaniem */}
        
        {/* Wyniki są wyświetlane w widoku "Przeglądaj" (BrowseSkisComponent) */}
      
      {/* Renderowanie komponentu przeglądania */}
      {appMode === 'browse' && (
        <div className="fixed inset-0 bg-background z-50 overflow-auto" style={overlayStyle}>
          <Suspense fallback={
            <div className="flex items-center justify-center h-full">
              <span className="text-white text-xl font-black font-['Inter'] italic">
                ⏳ Ładowanie...
              </span>
            </div>
          }>
            <BrowseSkisComponent
              allSkis={skisDatabase}
              browseCriteria={browseCriteria}
              onBack={handleBackToSearch}
              initialFilter={computedInitialFilter}
              tabs={tabs.map(tab => ({ id: tab.id, label: tab.client?.pelna_nazwa ?? tab.label }))}
              activeTabId={activeTabId}
              onTabChange={(tabId) => setActiveTabId(tabId)}
              onAddTab={addNewTab}
              onRemoveTab={removeTab}
              onRefreshData={loadDatabase}
              isEmployeeMode={isEmployeeMode}
              onToggleEmployeeMode={handleToggleEmployeeMode}
              onCriteriaChange={handleBrowseCriteriaChange}
              onFilterSearchChange={handleFilterSearchChange}
              filterSearchStates={activeTab.filterSearchStates}
              hasSelectedGroup={hasSelectedGroup}
              onGroupSelected={() => setHasSelectedGroup(true)}
              formData={formData}
              formErrors={formErrors}
              onDateChange={handleDateChange}
              client={activeTab.client ?? null}
              onClientChange={(client) => updateActiveTab({ client })}
            />
          </Suspense>
        </div>
      )}

      {/* Renderowanie widoku rezerwacji */}
      {appMode === 'reservations' && (
        <div className="fixed inset-0 bg-background z-50 overflow-auto" style={overlayStyle}>
          <Suspense fallback={
            <div className="flex items-center justify-center h-full">
              <span className="text-white text-xl font-black font-['Inter'] italic">
                ⏳ Ładowanie rezerwacji...
              </span>
            </div>
          }>
            <ReservationsView 
              onBackToSearch={() => setAppMode('search')}
            />
          </Suspense>
        </div>
      )}

      {/* Renderowanie widoku historii */}
      {appMode === 'history' && (
        <div className="fixed inset-0 bg-background z-50 overflow-auto" style={overlayStyle}>
          <Suspense fallback={
            <div className="flex items-center justify-center h-full">
              <span className="text-white text-xl font-black font-['Inter'] italic">
                ⏳ Ładowanie historii...
              </span>
            </div>
          }>
            <HistoryView 
              onBack={() => setAppMode('search')}
            />
          </Suspense>
        </div>
      )}

      {/* Renderowanie modala hasła */}
      {isPasswordModalOpen && (
        <PasswordModal
          onClose={() => {
            setIsPasswordModalOpen(false);
            setPasswordError(''); // Wyczyść błąd przy zamykaniu
          }}
          onSubmit={handlePasswordSubmit}
          errorMessage={passwordError}
        />
      )}
      {/* Okno sprawdzania konfliktów (tylko pracownik - zawiera dane klientów); otwiera je logo i czerwony pasek */}
      {isEmployeeMode && isConflictModalOpen && (
        <Suspense fallback={null}>
          <ConflictCheckerModal
            isOpen={isConflictModalOpen}
            onClose={() => setIsConflictModalOpen(false)}
            newConflictKeys={conflictMonitor.newConflictKeys}
            onSaveNewConflicts={conflictMonitor.acknowledge}
          />
        </Suspense>
      )}
    </Layout>
    </>
  );
};

export default Dashboard;
