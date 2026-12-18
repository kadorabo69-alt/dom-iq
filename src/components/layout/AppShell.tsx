import { Home, Package, Receipt, ShieldCheck, Sprout, type LucideIcon } from 'lucide-react';
import { NavLink, Outlet } from 'react-router-dom';
import { useI18n } from '../../i18n/I18nContext';
import type { TranslationKey } from '../../i18n/dictionaries';
import { triggerHaptic } from '../../lib/haptics';

interface TabItem {
  to: string;
  labelKey: TranslationKey;
  icon: LucideIcon;
}

const TABS: readonly TabItem[] = [
  { to: '/hub', labelKey: 'nav.hub', icon: Home },
  { to: '/diagnostics', labelKey: 'nav.diagnostics', icon: Sprout },
  { to: '/receipts', labelKey: 'nav.receipts', icon: Receipt },
  { to: '/inventory', labelKey: 'nav.inventory', icon: Package },
  { to: '/vault', labelKey: 'nav.vault', icon: ShieldCheck },
] as const;

export function AppShell() {
  const { locale, toggleLocale, t } = useI18n();

  const handleToggleLocale = () => {
    triggerHaptic('light');
    toggleLocale();
  };

  return (
    <div className="flex min-h-dvh flex-col bg-zinc-50 text-zinc-950 dark:bg-zinc-950 dark:text-zinc-50">
      <header className="sticky top-0 z-40 border-b border-zinc-200/70 bg-white/80 pt-[env(safe-area-inset-top)] backdrop-blur-xl dark:border-zinc-800/70 dark:bg-zinc-950/80">
        <div className="mx-auto flex h-14 max-w-2xl items-center justify-between px-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
              <Sprout className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="text-base font-semibold tracking-tight">{t('app.name')}</span>
          </div>

          <button
            type="button"
            onClick={handleToggleLocale}
            aria-label={t('lang.toggleAria')}
            className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-zinc-100/90 px-3 py-1.5 text-xs font-semibold tracking-wide transition active:scale-95 dark:border-zinc-800 dark:bg-zinc-900"
          >
            <span className={locale === 'de' ? 'text-emerald-600 dark:text-emerald-400' : 'text-zinc-400'}>
              DE
            </span>
            <span className="text-zinc-300 dark:text-zinc-700">|</span>
            <span className={locale === 'pl' ? 'text-emerald-600 dark:text-emerald-400' : 'text-zinc-400'}>
              PL
            </span>
          </button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-2xl flex-1 px-4 pt-5 pb-[calc(5.5rem+env(safe-area-inset-bottom))]">
        <Outlet />
      </main>

      <nav
        aria-label="Primary Navigation"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-zinc-200/70 bg-white/80 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl dark:border-zinc-800/70 dark:bg-zinc-950/80"
      >
        <div className="mx-auto grid h-16 max-w-2xl grid-cols-5 px-1">
          {TABS.map(({ to, labelKey, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              onClick={() => triggerHaptic('light')}
              className={({ isActive }) =>
                [
                  'flex flex-col items-center justify-center gap-1 rounded-2xl px-0.5 text-[10px] font-medium transition',
                  isActive
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200',
                ].join(' ')
              }
            >
              <Icon className="h-5 w-5" aria-hidden="true" />
              <span className="max-w-full truncate">{t(labelKey)}</span>
            </NavLink>
          ))}
        </div>
      </nav>
    </div>
  );
}