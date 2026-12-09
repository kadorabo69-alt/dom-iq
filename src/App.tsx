import { lazy, Suspense } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/layout/AppShell';
import { I18nProvider, useI18n } from './i18n/I18nContext';

const DiagnosticsModule = lazy(() => import('./modules/diagnostics'));
const ReceiptsModule = lazy(() => import('./modules/receipts'));
const InventoryModule = lazy(() => import('./modules/inventory'));
const VaultModule = lazy(() => import('./modules/vault'));

function ModuleFallback() {
  const { t } = useI18n();
  return (
    <div className="flex h-40 items-center justify-center text-sm text-zinc-500 dark:text-zinc-400">
      {t('app.loading')}
    </div>
  );
}

export function App() {
  return (
    <I18nProvider>
      <HashRouter>
        <Routes>
          <Route element={<AppShell />}>
            <Route
              path="/diagnostics"
              element={
                <Suspense fallback={<ModuleFallback />}>
                  <DiagnosticsModule />
                </Suspense>
              }
            />
            <Route
              path="/receipts"
              element={
                <Suspense fallback={<ModuleFallback />}>
                  <ReceiptsModule />
                </Suspense>
              }
            />
            <Route
              path="/inventory"
              element={
                <Suspense fallback={<ModuleFallback />}>
                  <InventoryModule />
                </Suspense>
              }
            />
            <Route
              path="/vault"
              element={
                <Suspense fallback={<ModuleFallback />}>
                  <VaultModule />
                </Suspense>
              }
            />
            <Route path="*" element={<Navigate to="/diagnostics" replace />} />
          </Route>
        </Routes>
      </HashRouter>
    </I18nProvider>
  );
}

export default App;
