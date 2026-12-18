import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import { lazy, Suspense } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/layout/AppShell';
import { AuthProvider, useAuth } from './context/AuthContext';
import { I18nProvider, useI18n } from './i18n/I18nContext';

const HubModule = lazy(() => import('./modules/hub'));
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

function InviteRedeemBanner() {
  const { inviteBanner, dismissInviteBanner } = useAuth();
  const { t } = useI18n();

  if (!inviteBanner) {
    return null;
  }

  const isSuccess = inviteBanner.type === 'success';
  const message = (() => {
    if (isSuccess) {
      return t('invite.banner.success');
    }
    if (inviteBanner.code === 'TOKEN_EXPIRED') {
      return t('invite.banner.expired');
    }
    if (inviteBanner.code === 'TOKEN_ALREADY_USED') {
      return t('invite.banner.used');
    }
    if (
      inviteBanner.code === 'INVALID_TOKEN' ||
      inviteBanner.code === 'TOKEN_NOT_FOUND'
    ) {
      return t('invite.banner.invalid');
    }
    return t('invite.banner.error');
  })();

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+3.75rem)] z-50 mx-auto max-w-2xl px-4"
    >
      <div
        className={[
          'pointer-events-auto flex items-center justify-between gap-3 rounded-2xl border px-3.5 py-2.5 text-xs font-medium shadow-lg backdrop-blur-xl',
          isSuccess
            ? 'border-emerald-200/80 bg-emerald-50/95 text-emerald-900 dark:border-emerald-800/70 dark:bg-emerald-950/90 dark:text-emerald-100'
            : 'border-rose-200/80 bg-rose-50/95 text-rose-900 dark:border-rose-800/70 dark:bg-rose-950/90 dark:text-rose-100',
        ].join(' ')}
      >
        <div className="flex items-center gap-2">
          {isSuccess ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          ) : (
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden="true" />
          )}
          <span>{message}</span>
        </div>

        <button
          type="button"
          onClick={dismissInviteBanner}
          aria-label={t('invite.banner.dismiss')}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-xl transition hover:bg-black/5 active:scale-95 dark:hover:bg-white/10"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export function App() {
  return (
    <I18nProvider>
      <AuthProvider>
        <InviteRedeemBanner />
        <HashRouter>
          <Routes>
            <Route element={<AppShell />}>
              <Route
                path="/hub"
                element={
                  <Suspense fallback={<ModuleFallback />}>
                    <HubModule />
                  </Suspense>
                }
              />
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
              <Route path="*" element={<Navigate to="/hub" replace />} />
            </Route>
          </Routes>
        </HashRouter>
      </AuthProvider>
    </I18nProvider>
  );
}

export default App;