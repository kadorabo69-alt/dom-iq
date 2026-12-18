import {
  AlertTriangle,
  Check,
  ChevronRight,
  Cloud,
  CloudOff,
  Home,
  Languages,
  Package,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  Share2,
  ShieldCheck,
  ShoppingCart,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../i18n/I18nContext';
import { GeminiRouterError } from '../../lib/ai/geminiRouter';
import { triggerHaptic } from '../../lib/haptics';
import {
  computeWarrantyStatus,
  loadAppliances,
  type ApplianceRecord,
} from '../diagnostics/applianceService';
import {
  loadInventoryBoxes,
  type InventoryBoxRecord,
} from '../inventory/inventoryService';
import {
  fetchReceipts,
  type ReceiptCurrency,
  type SavedReceiptRecord,
} from '../receipts/receiptsService';
import {
  addShoppingItem,
  askHouseholdAssistant,
  buildShoppingListWhatsAppUrl,
  clearCheckedShoppingItems,
  deleteShoppingItem,
  deriveFrequentReceiptSuggestions,
  loadShoppingItems,
  needsBilingualTranslation,
  searchHouseholdInstant,
  toggleShoppingItem,
  translateMissingShoppingNames,
  type FrequentSuggestion,
  type ShoppingItemRecord,
} from './hubService';

export default function HubModule() {
  const { locale, t } = useI18n();
  const { session, refreshStatus } = useAuth();
  const navigate = useNavigate();

  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  const [boxes, setBoxes] = useState<InventoryBoxRecord[]>([]);
  const [receipts, setReceipts] = useState<SavedReceiptRecord[]>([]);
  const [appliances, setAppliances] = useState<ApplianceRecord[]>([]);
  const [shoppingItems, setShoppingItems] = useState<ShoppingItemRecord[]>([]);
  const [isRefreshingShop, setIsRefreshingShop] = useState(false);

  // Ask / Search State
  const [askQuery, setAskQuery] = useState('');
  const [isAskingAi, setIsAskingAi] = useState(false);
  const [aiAnswer, setAiAnswer] = useState<string | null>(null);
  const [aiError, setAiError] = useState<{
    message: string;
    isUnauth: boolean;
  } | null>(null);

  // Shopping Input & Translation State
  const [newItemName, setNewItemName] = useState('');
  const [newItemQty, setNewItemQty] = useState('');
  const [isAddingItem, setIsAddingItem] = useState(false);
  const [isTranslating, setIsTranslating] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);

  const refreshAllData = useCallback(async () => {
    const [loadedBoxes, loadedReceipts, loadedAppliances, loadedShop] =
      await Promise.all([
        loadInventoryBoxes(session.householdId),
        fetchReceipts(session.householdId),
        loadAppliances(session.householdId),
        loadShoppingItems(session.householdId),
      ]);
    setBoxes(loadedBoxes);
    setReceipts(loadedReceipts);
    setAppliances(loadedAppliances);
    setShoppingItems(loadedShop);
  }, [session.householdId]);

  useEffect(() => {
    let active = true;
    async function init() {
      const [loadedBoxes, loadedReceipts, loadedAppliances, loadedShop] =
        await Promise.all([
          loadInventoryBoxes(session.householdId),
          fetchReceipts(session.householdId),
          loadAppliances(session.householdId),
          loadShoppingItems(session.householdId),
        ]);
      if (active) {
        setBoxes(loadedBoxes);
        setReceipts(loadedReceipts);
        setAppliances(loadedAppliances);
        setShoppingItems(loadedShop);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [session.householdId]);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      void refreshAllData();
    };
    const onOffline = () => {
      setIsOnline(false);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [refreshAllData]);

  const instantResult = useMemo(
    () => searchHouseholdInstant(askQuery, boxes, receipts, appliances),
    [askQuery, boxes, receipts, appliances],
  );

  const openItems = useMemo(
    () => shoppingItems.filter((item) => !item.checked),
    [shoppingItems],
  );

  const doneItems = useMemo(
    () => shoppingItems.filter((item) => item.checked),
    [shoppingItems],
  );

  const hasUntranslatedItems = useMemo(
    () => shoppingItems.some(needsBilingualTranslation),
    [shoppingItems],
  );

  const frequentSuggestions = useMemo(() => {
    const activeNames = new Set(
      openItems.flatMap((i) => [
        i.nameDe.trim().toLowerCase(),
        i.namePl.trim().toLowerCase(),
      ]),
    );
    return deriveFrequentReceiptSuggestions(receipts, 8).filter(
      (s) =>
        !activeNames.has(s.nameDe.toLowerCase()) &&
        !activeNames.has(s.namePl.toLowerCase()),
    );
  }, [receipts, openItems]);

  const formatMoney = (amount: number, currency: ReceiptCurrency): string => {
    try {
      return new Intl.NumberFormat(locale === 'pl' ? 'pl-PL' : 'de-DE', {
        style: 'currency',
        currency,
      }).format(amount);
    } catch {
      const symbol = currency === 'PLN' ? 'zł' : '€';
      return `${amount.toFixed(2)} ${symbol}`;
    }
  };

  const mapAiError = (err: unknown): { message: string; isUnauth: boolean } => {
    if (err instanceof GeminiRouterError) {
      if (err.code === 'UNAUTHENTICATED') {
        return { message: t('hub.ask.errUnauth'), isUnauth: true };
      }
      if (err.code === 'DAILY_QUOTA_EXCEEDED') {
        return { message: t('hub.ask.errQuota'), isUnauth: false };
      }
    }
    return { message: t('hub.ask.errGeneric'), isUnauth: false };
  };

  const handleAskSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const clean = askQuery.trim();
    if (!clean) {
      return;
    }

    triggerHaptic('light');
    setIsAskingAi(true);
    setAiError(null);
    setAiAnswer(null);

    try {
      const answer = await askHouseholdAssistant({
        query: clean,
        locale,
        boxes,
        receipts,
        appliances,
      });
      setAiAnswer(answer);
      triggerHaptic('success');
      void refreshStatus();
    } catch (err) {
      setAiError(mapAiError(err));
    } finally {
      setIsAskingAi(false);
    }
  };

  const handleChipClick = (chipText: string) => {
    triggerHaptic('light');
    setAskQuery(chipText);
    setAiAnswer(null);
    setAiError(null);
  };

  const handleRefreshShopping = async () => {
    triggerHaptic('light');
    setIsRefreshingShop(true);
    try {
      const loaded = await loadShoppingItems(session.householdId);
      setShoppingItems(loaded);
    } finally {
      setIsRefreshingShop(false);
    }
  };

  const handleAddShoppingSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const clean = newItemName.trim();
    if (!clean) {
      return;
    }

    triggerHaptic('light');
    setIsAddingItem(true);
    setTranslateError(null);
    try {
      const created = await addShoppingItem({
        rawName: clean,
        quantity: newItemQty,
        locale,
        householdId: session.householdId,
      });
      setShoppingItems((prev) => [created, ...prev.filter((i) => i.id !== created.id)]);
      setNewItemName('');
      setNewItemQty('');
      triggerHaptic('success');
    } finally {
      setIsAddingItem(false);
    }
  };

  const handleAddSuggestion = async (suggestion: FrequentSuggestion) => {
    triggerHaptic('light');
    const rawName =
      suggestion.nameDe.toLowerCase() === suggestion.namePl.toLowerCase()
        ? suggestion.nameDe
        : `${suggestion.nameDe} / ${suggestion.namePl}`;

    const created = await addShoppingItem({
      rawName,
      quantity: '1x',
      locale: 'de',
      householdId: session.householdId,
    });
    setShoppingItems((prev) => [created, ...prev.filter((i) => i.id !== created.id)]);
    triggerHaptic('success');
  };

  const handleToggleItem = async (item: ShoppingItemRecord) => {
    triggerHaptic('light');
    const optimistic: ShoppingItemRecord = {
      ...item,
      checked: !item.checked,
      updatedAt: new Date().toISOString(),
    };
    setShoppingItems((prev) =>
      prev.map((entry) => (entry.id === item.id ? optimistic : entry)),
    );
    const saved = await toggleShoppingItem(item, session.householdId);
    setShoppingItems((prev) =>
      prev.map((entry) => (entry.id === saved.id ? saved : entry)),
    );
  };

  const handleDeleteItem = async (id: string) => {
    triggerHaptic('medium');
    setShoppingItems((prev) => prev.filter((item) => item.id !== id));
    await deleteShoppingItem(id, session.householdId);
  };

  const handleClearDone = async () => {
    triggerHaptic('medium');
    const snapshot = doneItems;
    if (snapshot.length === 0) {
      return;
    }
    setShoppingItems((prev) => prev.filter((item) => !item.checked));
    await clearCheckedShoppingItems(snapshot, session.householdId);
  };

  const handleTranslateMissing = async () => {
    triggerHaptic('light');
    setIsTranslating(true);
    setTranslateError(null);
    try {
      const updated = await translateMissingShoppingNames({
        items: shoppingItems,
        locale,
        householdId: session.householdId,
      });
      setShoppingItems(updated);
      triggerHaptic('success');
      void refreshStatus();
    } catch (err) {
      setTranslateError(mapAiError(err).message);
    } finally {
      setIsTranslating(false);
    }
  };

  const askChips = [
    t('hub.ask.chipDrill'),
    t('hub.ask.chipCable'),
    t('hub.ask.chipBorrowed'),
    t('hub.ask.chipLastSpend'),
  ];

  const hasInstantHits =
    instantResult.boxHits.length > 0 ||
    instantResult.applianceHits.length > 0 ||
    instantResult.receiptHits.length > 0;

  return (
    <section className="space-y-4">
      {/* 1. Smart Household Header & "Wo liegt eigentlich…?" Search Card */}
      <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
        <div className="mb-2 inline-flex items-center gap-2 rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
          <Home className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t('hub.badge')}</span>
        </div>
        <h1 className="text-xl font-semibold tracking-tight">{t('hub.title')}</h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          {t('hub.subtitle')}
        </p>

        <form onSubmit={(e) => void handleAskSubmit(e)} className="mt-4 space-y-2.5">
          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
              {t('hub.ask.title')}
            </span>
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-400"
                aria-hidden="true"
              />
              <input
                type="text"
                value={askQuery}
                onChange={(e) => {
                  setAskQuery(e.target.value);
                  setAiError(null);
                }}
                placeholder={t('hub.ask.placeholder')}
                className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 py-2.5 pr-10 pl-10 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
              />
              {askQuery.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setAskQuery('');
                    setAiAnswer(null);
                    setAiError(null);
                  }}
                  aria-label={t('hub.ask.clear')}
                  className="absolute top-1/2 right-2.5 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-xl text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
          </label>

          {/* Quick Suggestion Chips */}
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5">
            {askChips.map((chip) => (
              <button
                key={chip}
                type="button"
                onClick={() => handleChipClick(chip)}
                className="shrink-0 rounded-full border border-zinc-200 bg-zinc-50 px-3 py-1 text-xs font-medium text-zinc-700 transition active:scale-95 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
              >
                {chip}
              </button>
            ))}
          </div>

          <button
            type="submit"
            disabled={isAskingAi || !askQuery.trim()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition active:scale-[0.99] disabled:opacity-50"
          >
            <Sparkles className="h-4 w-4" aria-hidden="true" />
            <span>{isAskingAi ? t('hub.ask.aiThinking') : t('hub.ask.aiBtn')}</span>
          </button>
        </form>

        {/* AI Answer or Error */}
        {aiError && (
          <div className="mt-3 space-y-2 rounded-2xl bg-rose-500/10 p-3 text-xs font-medium text-rose-700 dark:text-rose-300">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{aiError.message}</span>
            </div>
            {aiError.isUnauth && (
              <button
                type="button"
                onClick={() => navigate('/vault')}
                className="inline-flex items-center rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition active:scale-95"
              >
                {t('diagnostics.errUnauthLink')}
              </button>
            )}
          </div>
        )}

        {aiAnswer && (
          <div className="mt-3 rounded-2xl border border-emerald-200/80 bg-emerald-50/70 p-3.5 text-xs leading-relaxed text-emerald-950 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-100">
            <div className="mb-1 flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>DomIQ</span>
            </div>
            <p>{aiAnswer}</p>
          </div>
        )}

        {/* Instant Local Search Results */}
        {askQuery.trim().length > 0 && (
          <div className="mt-3.5 space-y-2 border-t border-zinc-200/70 pt-3 dark:border-zinc-800">
            <p className="text-xs font-semibold text-zinc-600 dark:text-zinc-400">
              {t('hub.ask.instantTitle')}
            </p>

            {!hasInstantHits ? (
              !aiAnswer && (
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  {t('hub.ask.noLocalMatch')}
                </p>
              )
            ) : (
              <div className="space-y-2">
                {instantResult.boxHits.map(({ box, matchedItemLabels }) => {
                  const boxTitle = locale === 'pl' ? box.titlePl : box.titleDe;
                  return (
                    <button
                      key={box.id}
                      type="button"
                      onClick={() => {
                        triggerHaptic('light');
                        navigate(`/inventory?box=${encodeURIComponent(box.boxCode)}`);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-2xl border border-zinc-200/70 bg-zinc-50/80 px-3 py-2.5 text-left transition active:scale-[0.99] dark:border-zinc-800 dark:bg-zinc-800/50"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <Package
                            className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                            aria-hidden="true"
                          />
                          <span className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white dark:bg-zinc-100 dark:text-zinc-900">
                            {box.boxCode}
                          </span>
                          <span className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            {boxTitle}
                          </span>
                        </div>
                        {matchedItemLabels.length > 0 && (
                          <p className="mt-0.5 truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                            {matchedItemLabels.join(' · ')}
                          </p>
                        )}
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                        <span>{t('hub.ask.openBox')}</span>
                        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                    </button>
                  );
                })}

                {instantResult.applianceHits.map((appliance) => {
                  const deviceName =
                    locale === 'pl' ? appliance.namePl : appliance.nameDe;
                  const warranty = computeWarrantyStatus(
                    appliance.purchaseDate,
                    appliance.warrantyMonths,
                  );
                  const subtitle = [
                    appliance.brand,
                    appliance.modelNumber,
                    warranty.expiresOn
                      ? `${t('appliances.untilLabel')} ${warranty.expiresOn}`
                      : '',
                  ]
                    .filter(Boolean)
                    .join(' · ');

                  return (
                    <button
                      key={appliance.id}
                      type="button"
                      onClick={() => {
                        triggerHaptic('light');
                        navigate('/diagnostics?tab=appliances');
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-2xl border border-zinc-200/70 bg-zinc-50/80 px-3 py-2.5 text-left transition active:scale-[0.99] dark:border-zinc-800 dark:bg-zinc-800/50"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <ShieldCheck
                            className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                            aria-hidden="true"
                          />
                          <span className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            {deviceName}
                          </span>
                        </div>
                        {subtitle && (
                          <p className="mt-0.5 truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                            {subtitle}
                          </p>
                        )}
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                        <span>{t('hub.ask.openAppliances')}</span>
                        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                    </button>
                  );
                })}

                {instantResult.receiptHits.map(({ receipt, matchedItemNames }) => (
                  <button
                    key={receipt.id}
                    type="button"
                    onClick={() => {
                      triggerHaptic('light');
                      navigate('/receipts');
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-2xl border border-zinc-200/70 bg-zinc-50/80 px-3 py-2.5 text-left transition active:scale-[0.99] dark:border-zinc-800 dark:bg-zinc-800/50"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <Receipt
                          className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400"
                          aria-hidden="true"
                        />
                        <span className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                          {receipt.merchant} ({receipt.receiptDate})
                        </span>
                        <span className="shrink-0 text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
                          {formatMoney(receipt.totalAmount, receipt.currency)}
                        </span>
                      </div>
                      {matchedItemNames.length > 0 && (
                        <p className="mt-0.5 truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                          {matchedItemNames.join(', ')}
                        </p>
                      )}
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-semibold text-sky-600 dark:text-sky-400">
                      <span>{t('hub.ask.openReceipts')}</span>
                      <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 2. Shared Bilingual Shopping List Card */}
      <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShoppingCart
              className="h-4 w-4 text-emerald-600 dark:text-emerald-400"
              aria-hidden="true"
            />
            <h2 className="text-base font-semibold tracking-tight">
              {t('hub.shop.title')}
            </h2>
          </div>

          <div className="flex items-center gap-1.5">
            {isOnline && session.householdId ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                <Cloud className="h-3 w-3" aria-hidden="true" />
                <span>{t('hub.shop.syncCloud')}</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full bg-zinc-200/80 px-2.5 py-1 text-[11px] font-semibold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                <CloudOff className="h-3 w-3" aria-hidden="true" />
                <span>{t('hub.shop.syncLocal')}</span>
              </span>
            )}

            <button
              type="button"
              onClick={() => void handleRefreshShopping()}
              disabled={isRefreshingShop}
              aria-label={t('hub.shop.refresh')}
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-700 transition active:scale-95 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isRefreshingShop ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        {/* Add Shopping Item Form */}
        <form onSubmit={(e) => void handleAddShoppingSubmit(e)} className="mt-3.5 space-y-2">
          <div className="flex gap-2">
            <input
              type="text"
              value={newItemName}
              onChange={(e) => setNewItemName(e.target.value)}
              placeholder={t('hub.shop.inputPlaceholder')}
              className="min-w-0 flex-1 rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
            />
            <input
              type="text"
              value={newItemQty}
              onChange={(e) => setNewItemQty(e.target.value)}
              placeholder={t('hub.shop.qtyPlaceholder')}
              className="w-20 shrink-0 rounded-2xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
            />
          </div>

          <button
            type="submit"
            disabled={isAddingItem || !newItemName.trim()}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-2xl bg-zinc-900 px-4 py-2.5 text-xs font-semibold text-white transition active:scale-[0.99] disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>{t('hub.shop.addBtn')}</span>
          </button>
        </form>

        {/* Frequent Receipt Suggestions */}
        {frequentSuggestions.length > 0 && (
          <div className="mt-3.5 space-y-1.5">
            <p className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
              {t('hub.shop.suggestionsTitle')}
            </p>
            <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
              {frequentSuggestions.map((s) => {
                const label = locale === 'pl' ? s.namePl : s.nameDe;
                return (
                  <button
                    key={s.key}
                    type="button"
                    onClick={() => void handleAddSuggestion(s)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-zinc-200 bg-zinc-50 px-3 py-1 text-xs font-medium text-zinc-700 transition active:scale-95 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                  >
                    <Plus
                      className="h-3 w-3 text-emerald-600 dark:text-emerald-400"
                      aria-hidden="true"
                    />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* AI Translate Button */}
        {hasUntranslatedItems && (
          <div className="mt-3 space-y-2">
            <button
              type="button"
              onClick={() => void handleTranslateMissing()}
              disabled={isTranslating}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-2xl border border-emerald-200 bg-emerald-50/80 px-3.5 py-2 text-xs font-semibold text-emerald-800 transition active:scale-[0.99] disabled:opacity-60 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200"
            >
              <Languages className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {isTranslating
                  ? t('hub.shop.translating')
                  : t('hub.shop.translateBtn')}
              </span>
            </button>

            {translateError && (
              <p className="rounded-xl bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-600 dark:text-rose-400">
                {translateError}
              </p>
            )}
          </div>
        )}

        {/* Open Shopping Items */}
        {openItems.length === 0 && doneItems.length === 0 ? (
          <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
            {t('hub.shop.empty')}
          </p>
        ) : (
          <div className="mt-4 space-y-2">
            {openItems.map((item) => {
              const primary = locale === 'pl' ? item.namePl : item.nameDe;
              const secondary = locale === 'pl' ? item.nameDe : item.namePl;
              return (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2.5 rounded-2xl border border-zinc-200/70 bg-zinc-50/80 px-3 py-2.5 dark:border-zinc-800 dark:bg-zinc-800/40"
                >
                  <button
                    type="button"
                    onClick={() => void handleToggleItem(item)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 border-zinc-300 bg-white dark:border-zinc-600 dark:bg-zinc-900" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                          {primary}
                        </span>
                        <span className="shrink-0 rounded-md bg-zinc-200/80 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200">
                          {item.quantity}
                        </span>
                      </div>
                      {secondary.toLowerCase() !== primary.toLowerCase() && (
                        <p className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                          {secondary}
                        </p>
                      )}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleDeleteItem(item.id)}
                    aria-label={t('hub.shop.deleteItem')}
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-rose-600 transition hover:bg-rose-500/10 active:scale-95 dark:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              );
            })}

            {openItems.length > 0 && (
              <a
                href={buildShoppingListWhatsAppUrl(shoppingItems, locale)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white transition active:scale-[0.99]"
              >
                <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('hub.shop.shareWhatsapp')}</span>
              </a>
            )}
          </div>
        )}

        {/* Done / Checked Items */}
        {doneItems.length > 0 && (
          <div className="mt-4 space-y-2 border-t border-zinc-200/70 pt-3.5 dark:border-zinc-800">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">
                {t('hub.shop.doneTitle')} ({doneItems.length})
              </span>
              <button
                type="button"
                onClick={() => void handleClearDone()}
                className="text-xs font-semibold text-rose-600 transition active:opacity-70 dark:text-rose-400"
              >
                {t('hub.shop.clearDone')}
              </button>
            </div>

            <div className="space-y-1.5">
              {doneItems.map((item) => {
                const primary = locale === 'pl' ? item.namePl : item.nameDe;
                return (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-2xl bg-zinc-50/50 px-3 py-2 opacity-70 dark:bg-zinc-800/25"
                  >
                    <button
                      type="button"
                      onClick={() => void handleToggleItem(item)}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left"
                    >
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white">
                        <Check className="h-3 w-3" aria-hidden="true" />
                      </span>
                      <span className="truncate text-xs font-medium text-zinc-700 line-through dark:text-zinc-300">
                        {primary} ({item.quantity})
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleDeleteItem(item.id)}
                      aria-label={t('hub.shop.deleteItem')}
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-xl text-rose-600 transition hover:bg-rose-500/10 dark:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}