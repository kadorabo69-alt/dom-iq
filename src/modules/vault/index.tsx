import { ShieldCheck } from 'lucide-react';
import { useI18n } from '../../i18n/I18nContext';

export default function VaultModule() {
  const { t } = useI18n();

  return (
    <section className="space-y-4">
      <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
        <div className="mb-3 inline-flex items-center gap-2 rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t('stage.readyBadge')}</span>
        </div>
        <h1 className="text-xl font-semibold tracking-tight">{t('vault.title')}</h1>
        <p className="mt-1.5 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
          {t('vault.subtitle')}
        </p>
        <p className="mt-4 rounded-2xl bg-zinc-100 px-3.5 py-2.5 text-xs text-zinc-600 dark:bg-zinc-800/80 dark:text-zinc-300">
          {t('security.zeroLeakNote')}
        </p>
      </div>
    </section>
  );
}
