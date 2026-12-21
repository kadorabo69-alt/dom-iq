import {
  AlertTriangle,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  CloudOff,
  ImagePlus,
  MapPin,
  Package,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  Search,
  ShoppingCart,
  Sparkles,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../i18n/I18nContext';
import { GeminiRouterError } from '../../lib/ai/geminiRouter';
import { triggerHaptic } from '../../lib/haptics';
import {
  compressFilesForAi,
  createBoxMicroThumbnail,
  MAX_MULTI_PHOTOS,
  type CompressedImageResult,
} from '../../lib/media/imageCompressor';
import { addBilingualItemFromInventory } from '../hub/hubService';
import {
  analyzeBoxPhoto,
  appendBoxPhotoItems,
  createUuid,
  deleteInventoryBox,
  flushInventoryOutbox,
  loadInventoryBoxes,
  matchesInventorySearch,
  saveInventoryBox,
  type InventoryBoxRecord,
  type InventoryItem,
  type InventoryZone,
} from './inventoryService';
import {
  buildBoxDeepLink,
  openPrintableBoxLabel,
} from './qrLabelPrinter';
import { QrScannerModal } from './qrScannerModal';

const ZONES: readonly InventoryZone[] = [
  'basement',
  'garage',
  'attic',
  'shed',
  'home',
] as const;

interface NewItemDraft {
  nameDe: string;
  namePl: string;
  quantity: string;
}

const EMPTY_ITEM_DRAFT: NewItemDraft = {
  nameDe: '',
  namePl: '',
  quantity: '',
};

export default function InventoryModule() {
  const { locale, t } = useI18n();
  const { session, refreshStatus } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const appendCameraInputRef = useRef<HTMLInputElement | null>(null);
  const appendGalleryInputRef = useRef<HTMLInputElement | null>(null);

  const [boxes, setBoxes] = useState<InventoryBoxRecord[]>([]);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [isSyncing, setIsSyncing] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [zoneFilter, setZoneFilter] = useState<'all' | InventoryZone>('all');
  const [expandedBoxIds, setExpandedBoxIds] = useState<Set<string>>(() => new Set());
  const [qrScannerOpen, setQrScannerOpen] = useState(false);

  // Composer State
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerZone, setComposerZone] = useState<InventoryZone>('basement');
  const [composerCode, setComposerCode] = useState('');
  const [composerShelf, setComposerShelf] = useState('');
  const [composerTitleDe, setComposerTitleDe] = useState('');
  const [composerTitlePl, setComposerTitlePl] = useState('');
  const [composerNote, setComposerNote] = useState('');
  const [selectedImages, setSelectedImages] = useState<Array<CompressedImageResult>>([]);
  const [isCompressing, setIsCompressing] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [composerError, setComposerError] = useState<{
    message: string;
    isUnauth: boolean;
  } | null>(null);

  // Append-Scan State (per active box)
  const [appendBoxId, setAppendBoxId] = useState<string | null>(null);
  const [appendImages, setAppendImages] = useState<Array<CompressedImageResult>>([]);
  const [isCompressingAppend, setIsCompressingAppend] = useState(false);
  const [isAppendingAi, setIsAppendingAi] = useState(false);
  const [appendError, setAppendError] = useState<{
    boxId: string;
    message: string;
    isUnauth: boolean;
  } | null>(null);
  const [appendNotice, setAppendNotice] = useState<{
    boxId: string;
    count: number;
  } | null>(null);

  // Per-Box Drafts & Restock Feedback
  const [newItemDrafts, setNewItemDrafts] = useState<Record<string, NewItemDraft>>({});
  const [borrowedNoteDrafts, setBorrowedNoteDrafts] = useState<Record<string, string>>({});
  const [shelfDrafts, setShelfDrafts] = useState<Record<string, string>>({});
  const [addedToShopIds, setAddedToShopIds] = useState<Record<string, boolean>>({});

  const qrFilterParam = searchParams.get('box')?.trim() ?? '';

  const zoneLabels = useMemo<Record<InventoryZone, string>>(
    () => ({
      basement: t('inventory.zone.basement'),
      garage: t('inventory.zone.garage'),
      attic: t('inventory.zone.attic'),
      shed: t('inventory.zone.shed'),
      home: t('inventory.zone.home'),
    }),
    [t],
  );

  const reloadBoxes = useCallback(async () => {
    const loaded = await loadInventoryBoxes(session.householdId);
    setBoxes(loaded);
  }, [session.householdId]);

  useEffect(() => {
    let active = true;
    async function initLoad() {
      const loaded = await loadInventoryBoxes(session.householdId);
      if (active) {
        setBoxes(loaded);
      }
    }
    void initLoad();
    return () => {
      active = false;
    };
  }, [session.householdId]);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      void (async () => {
        setIsSyncing(true);
        try {
          await flushInventoryOutbox(session.householdId);
          await reloadBoxes();
        } finally {
          setIsSyncing(false);
        }
      })();
    };

    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [reloadBoxes, session.householdId]);

  useEffect(() => {
    if (!qrFilterParam || boxes.length === 0) {
      return;
    }
    const targetLower = qrFilterParam.toLowerCase();
    const matched = boxes.find(
      (b) => b.id === qrFilterParam || b.boxCode.toLowerCase() === targetLower,
    );
    if (matched) {
      setExpandedBoxIds((prev) => {
        if (prev.has(matched.id)) {
          return prev;
        }
        const next = new Set(prev);
        next.add(matched.id);
        return next;
      });
    }
  }, [qrFilterParam, boxes]);

  const handleQrDetected = useCallback(
    (boxCodeOrId: string) => {
      setQrScannerOpen(false);
      setSearchQuery('');
      setZoneFilter('all');
      setSearchParams({ box: boxCodeOrId });
    },
    [setSearchParams],
  );

  const handleCloseQrModal = useCallback(() => {
    setQrScannerOpen(false);
  }, []);

  const pendingCount = useMemo(
    () => boxes.filter((b) => b.pendingSync).length,
    [boxes],
  );

  const handleManualFlush = async () => {
    triggerHaptic('light');
    setIsSyncing(true);
    try {
      await flushInventoryOutbox(session.householdId);
      await reloadBoxes();
      triggerHaptic('success');
    } finally {
      setIsSyncing(false);
    }
  };

  const mapRouterError = (err: unknown): { message: string; isUnauth: boolean } => {
    if (err instanceof GeminiRouterError) {
      if (err.code === 'UNAUTHENTICATED') {
        return { message: t('inventory.errUnauth'), isUnauth: true };
      }
      if (err.code === 'DAILY_QUOTA_EXCEEDED') {
        return { message: t('inventory.errQuota'), isUnauth: false };
      }
      if (err.code === 'RATE_LIMITED') {
        return { message: t('inventory.errRate'), isUnauth: false };
      }
    }
    return { message: t('inventory.errGeneric'), isUnauth: false };
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const pickedFiles = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = '';
    const remainingSlots = MAX_MULTI_PHOTOS - selectedImages.length;
    if (pickedFiles.length === 0 || remainingSlots <= 0) {
      return;
    }

    setComposerError(null);
    setIsCompressing(true);
    try {
      const compressedList = await compressFilesForAi(
        pickedFiles,
        remainingSlots,
        1920,
        0.88,
      );
      if (compressedList.length > 0) {
        setSelectedImages((prev) =>
          [...prev, ...compressedList].slice(0, MAX_MULTI_PHOTOS),
        );
        triggerHaptic('light');
      }
    } catch {
      setComposerError({ message: t('inventory.errImage'), isUnauth: false });
    } finally {
      setIsCompressing(false);
    }
  };

  const handleRemovePhotoAt = (index: number) => {
    triggerHaptic('light');
    setSelectedImages((prev) => prev.filter((_, idx) => idx !== index));
  };

  const resetComposer = () => {
    setComposerOpen(false);
    setComposerCode('');
    setComposerShelf('');
    setComposerTitleDe('');
    setComposerTitlePl('');
    setComposerNote('');
    setSelectedImages([]);
    setComposerError(null);
  };

  const handleScanBox = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setComposerError(null);

    if (selectedImages.length === 0) {
      setComposerError({ message: t('inventory.errPhotoRequired'), isUnauth: false });
      return;
    }

    triggerHaptic('light');
    setIsScanning(true);

    try {
      const analyzed = await analyzeBoxPhoto({
        locale,
        images: selectedImages,
        locationZone: composerZone,
        boxCodeHint: composerCode,
        note: composerNote,
      });

      const firstImg = selectedImages.at(0);
      const thumbDataUrl = firstImg
        ? await createBoxMicroThumbnail(firstImg.previewUrl)
        : '';

      const now = new Date().toISOString();
      const draftBox: InventoryBoxRecord = {
        id: createUuid(),
        boxCode: composerCode.trim() || analyzed.boxCode,
        locationZone: composerZone,
        shelfLabel: composerShelf.trim(),
        thumbDataUrl,
        titleDe: composerTitleDe.trim() || analyzed.titleDe,
        titlePl: composerTitlePl.trim() || analyzed.titlePl,
        notes: analyzed.notes || composerNote.trim(),
        items: analyzed.items,
        createdAt: now,
        updatedAt: now,
        pendingSync: Boolean(session.householdId),
      };

      const saved = await saveInventoryBox(draftBox, session.householdId);
      setBoxes((prev) => [saved, ...prev.filter((b) => b.id !== saved.id)]);
      setExpandedBoxIds((prev) => new Set(prev).add(saved.id));
      resetComposer();
      triggerHaptic('success');
      void refreshStatus();
    } catch (err) {
      setComposerError(mapRouterError(err));
    } finally {
      setIsScanning(false);
    }
  };

  const handleCreateManualBox = async () => {
    triggerHaptic('light');
    setComposerError(null);

    const now = new Date().toISOString();
    const fallbackCode = composerCode.trim();
    const titleDe =
      composerTitleDe.trim() ||
      (fallbackCode ? `Box ${fallbackCode}` : zoneLabels[composerZone]);
    const titlePl =
      composerTitlePl.trim() ||
      (fallbackCode ? `Pudełko ${fallbackCode}` : zoneLabels[composerZone]);

    const manualBox: InventoryBoxRecord = {
      id: createUuid(),
      boxCode: fallbackCode,
      locationZone: composerZone,
      shelfLabel: composerShelf.trim(),
      thumbDataUrl: '',
      titleDe,
      titlePl,
      notes: composerNote.trim(),
      items: [],
      createdAt: now,
      updatedAt: now,
      pendingSync: Boolean(session.householdId),
    };

    const saved = await saveInventoryBox(manualBox, session.householdId);
    setBoxes((prev) => [saved, ...prev.filter((b) => b.id !== saved.id)]);
    setExpandedBoxIds((prev) => new Set(prev).add(saved.id));
    resetComposer();
    triggerHaptic('success');
  };

  const persistBoxUpdate = async (updated: InventoryBoxRecord) => {
    setBoxes((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
    const saved = await saveInventoryBox(updated, session.householdId);
    setBoxes((prev) => prev.map((b) => (b.id === saved.id ? saved : b)));
  };

  const handleToggleExpand = (boxId: string) => {
    triggerHaptic('light');
    setExpandedBoxIds((prev) => {
      const next = new Set(prev);
      if (next.has(boxId)) {
        next.delete(boxId);
      } else {
        next.add(boxId);
      }
      return next;
    });
  };

  const handleDeleteBox = async (boxId: string) => {
    triggerHaptic('medium');
    if (appendBoxId === boxId) {
      setAppendBoxId(null);
      setAppendImages([]);
      setAppendError(null);
    }
    setBoxes((prev) => prev.filter((b) => b.id !== boxId));
    await deleteInventoryBox(boxId, session.householdId);
  };

  const handlePrintQr = (box: InventoryBoxRecord) => {
    triggerHaptic('light');
    const isUniqueCode =
      boxes.filter((b) => b.boxCode.toLowerCase() === box.boxCode.toLowerCase())
        .length === 1;
    const deepLink = buildBoxDeepLink(isUniqueCode ? box.boxCode : box.id);
    const title = locale === 'pl' ? box.titlePl : box.titleDe;
    const itemNames = box.items.map((item) =>
      locale === 'pl' ? item.namePl : item.nameDe,
    );

    openPrintableBoxLabel({
      boxCode: box.boxCode,
      zoneLabel: zoneLabels[box.locationZone],
      title,
      itemNames,
      deepLink,
      locale,
    });
  };

  const handleSaveShelf = (box: InventoryBoxRecord) => {
    const nextShelf = (shelfDrafts[box.id] ?? box.shelfLabel ?? '').trim();
    triggerHaptic('light');
    setShelfDrafts((prev) => ({ ...prev, [box.id]: nextShelf }));
    void persistBoxUpdate({ ...box, shelfLabel: nextShelf });
    triggerHaptic('success');
  };

  const handleToggleAppendPanel = (boxId: string) => {
    triggerHaptic('light');
    setAppendError(null);
    setAppendNotice(null);
    if (appendBoxId === boxId) {
      setAppendBoxId(null);
      setAppendImages([]);
    } else {
      setAppendBoxId(boxId);
      setAppendImages([]);
    }
  };

  const handleAppendFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const pickedFiles = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = '';
    const remainingSlots = MAX_MULTI_PHOTOS - appendImages.length;
    if (!appendBoxId || pickedFiles.length === 0 || remainingSlots <= 0) {
      return;
    }

    setAppendError(null);
    setIsCompressingAppend(true);
    try {
      const compressedList = await compressFilesForAi(
        pickedFiles,
        remainingSlots,
        1920,
        0.88,
      );
      if (compressedList.length > 0) {
        setAppendImages((prev) =>
          [...prev, ...compressedList].slice(0, MAX_MULTI_PHOTOS),
        );
        triggerHaptic('light');
      }
    } catch {
      setAppendError({
        boxId: appendBoxId,
        message: t('inventory.errImage'),
        isUnauth: false,
      });
    } finally {
      setIsCompressingAppend(false);
    }
  };

  const handleRunAppendScan = async (box: InventoryBoxRecord) => {
    if (appendImages.length === 0) {
      setAppendError({
        boxId: box.id,
        message: t('inventory.errPhotoRequired'),
        isUnauth: false,
      });
      return;
    }

    triggerHaptic('light');
    setAppendError(null);
    setIsAppendingAi(true);

    try {
      const result = await appendBoxPhotoItems({
        locale,
        images: appendImages,
        existingBox: box,
      });

      let nextThumb = box.thumbDataUrl;
      if (!nextThumb) {
        if (result.updatedThumbDataUrl) {
          nextThumb = result.updatedThumbDataUrl;
        } else {
          const firstAppend = appendImages.at(0);
          if (firstAppend) {
            nextThumb = await createBoxMicroThumbnail(firstAppend.previewUrl);
          }
        }
      }

      const updatedBox: InventoryBoxRecord = {
        ...box,
        thumbDataUrl: nextThumb,
        items:
          result.addedItems.length > 0
            ? [...box.items, ...result.addedItems]
            : box.items,
      };

      if (result.addedItems.length > 0 || nextThumb !== box.thumbDataUrl) {
        await persistBoxUpdate(updatedBox);
      }

      setAppendImages([]);
      setAppendBoxId(null);
      setAppendNotice({ boxId: box.id, count: result.addedItems.length });
      triggerHaptic('success');
      void refreshStatus();
      window.setTimeout(() => {
        setAppendNotice((prev) => (prev?.boxId === box.id ? null : prev));
      }, 4500);
    } catch (err) {
      const mapped = mapRouterError(err);
      setAppendError({
        boxId: box.id,
        message: mapped.message,
        isUnauth: mapped.isUnauth,
      });
    } finally {
      setIsAppendingAi(false);
    }
  };

  const handleAddToShopping = async (item: InventoryItem) => {
    triggerHaptic('light');
    await addBilingualItemFromInventory({
      nameDe: item.nameDe,
      namePl: item.namePl,
      quantity: item.quantity || '1x',
      householdId: session.householdId,
    });
    triggerHaptic('success');
    setAddedToShopIds((prev) => ({ ...prev, [item.id]: true }));
    window.setTimeout(() => {
      setAddedToShopIds((prev) => {
        if (!prev[item.id]) {
          return prev;
        }
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }, 2000);
  };

  const handleToggleBorrowed = (box: InventoryBoxRecord, itemId: string) => {
    triggerHaptic('light');
    const updatedItems = box.items.map((item) => {
      if (item.id !== itemId) {
        return item;
      }
      const nextBorrowed = !item.borrowed;
      return {
        ...item,
        borrowed: nextBorrowed,
        borrowedNote: nextBorrowed ? item.borrowedNote : '',
      };
    });
    void persistBoxUpdate({ ...box, items: updatedItems });
  };

  const handleSaveBorrowedNote = (box: InventoryBoxRecord, itemId: string) => {
    const draft = borrowedNoteDrafts[itemId];
    if (draft === undefined) {
      return;
    }
    triggerHaptic('light');
    const updatedItems = box.items.map((item) =>
      item.id === itemId ? { ...item, borrowedNote: draft.trim() } : item,
    );
    void persistBoxUpdate({ ...box, items: updatedItems });
  };

  const handleRemoveItem = (box: InventoryBoxRecord, itemId: string) => {
    triggerHaptic('light');
    const updatedItems = box.items.filter((item) => item.id !== itemId);
    void persistBoxUpdate({ ...box, items: updatedItems });
  };

  const handleAddItem = (
    event: FormEvent<HTMLFormElement>,
    box: InventoryBoxRecord,
  ) => {
    event.preventDefault();
    const draft = newItemDrafts[box.id] ?? EMPTY_ITEM_DRAFT;
    const nameDe = draft.nameDe.trim();
    const namePl = draft.namePl.trim();
    if (!nameDe && !namePl) {
      return;
    }

    triggerHaptic('light');
    const newItem: InventoryItem = {
      id: createUuid(),
      nameDe: nameDe || namePl,
      namePl: namePl || nameDe,
      quantity: draft.quantity.trim() || '1x',
      tagsDe: [],
      tagsPl: [],
      borrowed: false,
      borrowedNote: '',
    };

    setNewItemDrafts((prev) => ({ ...prev, [box.id]: EMPTY_ITEM_DRAFT }));
    void persistBoxUpdate({ ...box, items: [...box.items, newItem] });
  };

  const filteredBoxes = useMemo(() => {
    const results: Array<{
      box: InventoryBoxRecord;
      matchingItemIds: Set<string>;
    }> = [];

    for (const box of boxes) {
      if (qrFilterParam) {
        const lower = qrFilterParam.toLowerCase();
        if (box.id !== qrFilterParam && box.boxCode.toLowerCase() !== lower) {
          continue;
        }
      }

      if (zoneFilter !== 'all' && box.locationZone !== zoneFilter) {
        continue;
      }

      const match = matchesInventorySearch(box, searchQuery);
      if (!match.boxMatches) {
        continue;
      }

      results.push({ box, matchingItemIds: match.matchingItemIds });
    }

    return results;
  }, [boxes, qrFilterParam, zoneFilter, searchQuery]);

  const hasActiveSearch = searchQuery.trim().length > 0;
  const isPhotoSlotsFull = selectedImages.length >= MAX_MULTI_PHOTOS;
  const cameraButtonLabel =
    selectedImages.length > 0 && selectedImages.length < MAX_MULTI_PHOTOS
      ? `${t('vision.addAngleCamera')} (${selectedImages.length}/${MAX_MULTI_PHOTOS})`
      : t('inventory.cameraBtn');

  const isAppendSlotsFull = appendImages.length >= MAX_MULTI_PHOTOS;
  const appendCameraLabel =
    appendImages.length > 0 && appendImages.length < MAX_MULTI_PHOTOS
      ? `${t('vision.addAngleCamera')} (${appendImages.length}/${MAX_MULTI_PHOTOS})`
      : t('inventory.cameraBtn');

  return (
    <section className="space-y-4">
      <QrScannerModal
        open={qrScannerOpen}
        onClose={handleCloseQrModal}
        onDetected={handleQrDetected}
      />

      {/* Shared hidden inputs for inline Append-Scan */}
      <input
        ref={appendCameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => void handleAppendFileChange(e)}
      />
      <input
        ref={appendGalleryInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => void handleAppendFileChange(e)}
      />

      {/* 1. Search, Zone Filter & Sync Status Card */}
      <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="mb-2 inline-flex items-center gap-2 rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
              <Package className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('nav.inventory')}</span>
            </div>
            <h1 className="text-xl font-semibold tracking-tight">{t('inventory.title')}</h1>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              {t('inventory.subtitle')}
            </p>
          </div>
        </div>

        {/* Sync Status Pill */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          {!isOnline ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-3 py-1 text-xs font-semibold text-amber-700 dark:text-amber-300">
              <CloudOff className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {t('inventory.sync.offlineMode')}
                {pendingCount > 0 ? ` (${pendingCount})` : ''}
              </span>
            </span>
          ) : pendingCount > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-3 py-1 text-xs font-semibold text-amber-700 dark:text-amber-300">
                <CloudOff className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {t('inventory.sync.queued')} ({pendingCount})
                </span>
              </span>
              <button
                type="button"
                onClick={() => void handleManualFlush()}
                disabled={isSyncing}
                className="inline-flex items-center gap-1 rounded-full bg-zinc-900 px-3 py-1 text-xs font-semibold text-white transition active:scale-95 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900"
              >
                <RefreshCw
                  className={`h-3 w-3 ${isSyncing ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>{t('inventory.sync.flushNow')}</span>
              </button>
            </div>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('inventory.sync.synced')}</span>
            </span>
          )}
        </div>

        {/* Action Buttons: QR Scan & Add Box */}
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              setQrScannerOpen(true);
            }}
            className="inline-flex items-center justify-center gap-1.5 rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-xs font-semibold text-zinc-800 transition active:scale-95 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
          >
            <QrCode className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            <span>{t('inventory.scanQrBtn')}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              if (composerOpen) {
                resetComposer();
              } else {
                setComposerOpen(true);
              }
            }}
            className="inline-flex items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 px-3.5 py-2.5 text-xs font-semibold text-white transition active:scale-95"
          >
            {composerOpen ? (
              <X className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Plus className="h-4 w-4" aria-hidden="true" />
            )}
            <span>
              {composerOpen ? t('inventory.closeComposer') : t('inventory.addBoxBtn')}
            </span>
          </button>
        </div>

        {/* Instant Cross-Language Search */}
        <div className="relative mt-3.5">
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-400"
            aria-hidden="true"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('inventory.searchPlaceholder')}
            className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 py-2.5 pr-10 pl-10 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
          />
          {hasActiveSearch && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label={t('inventory.clearSearch')}
              className="absolute top-1/2 right-2.5 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-xl text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Zone Filter Pills */}
        <div className="-mx-1 mt-3 flex gap-1.5 overflow-x-auto px-1 pb-1">
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              setZoneFilter('all');
            }}
            className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold transition ${
              zoneFilter === 'all'
                ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300'
            }`}
          >
            {t('inventory.zone.all')}
          </button>
          {ZONES.map((zone) => (
            <button
              key={zone}
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setZoneFilter(zone);
              }}
              className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                zoneFilter === zone
                  ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                  : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300'
              }`}
            >
              {zoneLabels[zone]}
            </button>
          ))}
        </div>

        {/* QR Deep-Link Filter Banner */}
        {qrFilterParam && (
          <div className="mt-3 flex items-center justify-between gap-2 rounded-2xl border border-emerald-200 bg-emerald-50/80 px-3.5 py-2 text-xs font-medium text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-100">
            <div className="flex items-center gap-2">
              <QrCode className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              <span>
                {t('inventory.qrBanner')} <strong>{qrFilterParam}</strong>
              </span>
            </div>
            <button
              type="button"
              onClick={() => setSearchParams({})}
              className="rounded-xl bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white transition active:scale-95"
            >
              {t('inventory.qrShowAll')}
            </button>
          </div>
        )}
      </div>

      {/* 2. Collapsible Add / Scan Box Card */}
      {composerOpen && (
        <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => void handleFileChange(e)}
          />
          <input
            ref={galleryInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => void handleFileChange(e)}
          />

          <form onSubmit={(e) => void handleScanBox(e)} className="space-y-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  {t('inventory.zoneLabel')}
                </span>
                <select
                  value={composerZone}
                  onChange={(e) => setComposerZone(e.target.value as InventoryZone)}
                  className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                >
                  {ZONES.map((z) => (
                    <option key={z} value={z}>
                      {zoneLabels[z]}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  {t('inventory.boxCodeLabel')}
                </span>
                <input
                  type="text"
                  value={composerCode}
                  onChange={(e) => setComposerCode(e.target.value)}
                  placeholder={t('inventory.boxCodePlaceholder')}
                  className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                {t('inventory.shelfLabel')}
              </span>
              <input
                type="text"
                value={composerShelf}
                onChange={(e) => setComposerShelf(e.target.value)}
                placeholder={t('inventory.shelfPlaceholder')}
                className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
              />
            </label>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  {t('inventory.titleDeLabel')}
                </span>
                <input
                  type="text"
                  value={composerTitleDe}
                  onChange={(e) => setComposerTitleDe(e.target.value)}
                  className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  {t('inventory.titlePlLabel')}
                </span>
                <input
                  type="text"
                  value={composerTitlePl}
                  onChange={(e) => setComposerTitlePl(e.target.value)}
                  className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                />
              </label>
            </div>

            <div className="space-y-1.5 rounded-2xl border border-emerald-200/70 bg-emerald-50/50 p-3 dark:border-emerald-900/50 dark:bg-emerald-950/20">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                <span>{t('vision.hdBadge')}</span>
              </span>
              <p className="text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-300">
                {t('vision.multiHintInventory')}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                disabled={isCompressing || isScanning || isPhotoSlotsFull}
                className="inline-flex items-center justify-center gap-2 rounded-2xl bg-zinc-900 px-3.5 py-3 text-xs font-semibold text-white transition active:scale-[0.98] disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900"
              >
                <Camera className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{cameraButtonLabel}</span>
              </button>

              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                disabled={isCompressing || isScanning || isPhotoSlotsFull}
                className="inline-flex items-center justify-center gap-2 rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-3 text-xs font-semibold text-zinc-800 transition active:scale-[0.98] disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
              >
                <ImagePlus className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{t('inventory.libraryBtn')}</span>
              </button>
            </div>

            {isCompressing && (
              <p className="rounded-2xl bg-zinc-100 px-3.5 py-2.5 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                {t('inventory.compressing')}
              </p>
            )}

            {selectedImages.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 px-0.5">
                  <span className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
                    {selectedImages.length}/{MAX_MULTI_PHOTOS} {t('vision.photosCount')}
                  </span>
                  {selectedImages.length > 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        triggerHaptic('light');
                        setSelectedImages([]);
                      }}
                      className="text-[11px] font-semibold text-rose-600 transition active:scale-95 dark:text-rose-400"
                    >
                      {t('vision.clearAllPhotos')}
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {selectedImages.map((img, idx) => (
                    <div
                      key={`${img.width}-${img.byteSize}-${idx}`}
                      className="relative aspect-square overflow-hidden rounded-2xl border border-zinc-200 bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950"
                    >
                      <img
                        src={img.previewUrl}
                        alt={`${t('inventory.photoPreviewAlt')} #${idx + 1}`}
                        className="h-full w-full object-cover"
                      />
                      <span className="absolute top-1.5 left-1.5 rounded-full bg-black/70 px-1.5 py-0.5 text-[10px] font-bold text-white backdrop-blur-md">
                        #{idx + 1}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemovePhotoAt(idx)}
                        aria-label={`${t('inventory.removePhoto')} #${idx + 1}`}
                        className="absolute top-1.5 right-1.5 inline-flex h-6 w-6 items-center justify-center rounded-full bg-black/75 text-white backdrop-blur-md transition active:scale-95"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <span className="absolute inset-x-1.5 bottom-1.5 truncate rounded-full bg-black/70 px-1.5 py-0.5 text-center text-[10px] font-medium text-white backdrop-blur-md">
                        {Math.max(1, Math.round(img.byteSize / 1024))} KB
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <label className="block space-y-1">
              <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                {t('inventory.noteLabel')}
              </span>
              <input
                type="text"
                value={composerNote}
                onChange={(e) => setComposerNote(e.target.value)}
                placeholder={t('inventory.notePlaceholder')}
                className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
              />
            </label>

            {composerError && (
              <div className="space-y-2 rounded-2xl bg-rose-500/10 p-3 text-xs font-medium text-rose-700 dark:text-rose-300">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{composerError.message}</span>
                </div>
                {composerError.isUnauth && (
                  <button
                    type="button"
                    onClick={() => navigate('/vault')}
                    className="inline-flex items-center rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition active:scale-95"
                  >
                    {t('inventory.errUnauthLink')}
                  </button>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="submit"
                disabled={isScanning || isCompressing}
                className="inline-flex items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-xs font-semibold text-white transition active:scale-[0.99] disabled:opacity-60"
              >
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                <span>
                  {isScanning ? t('inventory.scanning') : t('inventory.scanBtn')}
                </span>
              </button>

              <button
                type="button"
                onClick={() => void handleCreateManualBox()}
                disabled={isScanning}
                className="inline-flex items-center justify-center gap-2 rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3 text-xs font-semibold text-zinc-800 transition active:scale-[0.99] disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{t('inventory.manualBtn')}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 3. Box Cards & Interactive Item List */}
      {filteredBoxes.length === 0 ? (
        <div className="rounded-3xl border border-zinc-200/80 bg-white p-6 text-center shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
          <Package className="mx-auto h-8 w-8 text-zinc-400" aria-hidden="true" />
          <p className="mt-2.5 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
            {boxes.length === 0 ? t('inventory.emptyBoxes') : t('inventory.noMatches')}
          </p>
        </div>
      ) : (
        <div className="space-y-3.5">
          {filteredBoxes.map(({ box, matchingItemIds }) => {
            const isExpanded =
              expandedBoxIds.has(box.id) ||
              (hasActiveSearch && matchingItemIds.size > 0);
            const borrowedCount = box.items.filter((i) => i.borrowed).length;
            const primaryTitle = locale === 'pl' ? box.titlePl : box.titleDe;
            const secondaryTitle = locale === 'pl' ? box.titleDe : box.titlePl;
            const itemDraft = newItemDrafts[box.id] ?? EMPTY_ITEM_DRAFT;
            const shelfValue = shelfDrafts[box.id] ?? box.shelfLabel ?? '';
            const isAppendOpen = appendBoxId === box.id;
            const boxAppendError =
              appendError?.boxId === box.id ? appendError : null;
            const boxAppendNotice =
              appendNotice?.boxId === box.id ? appendNotice : null;

            return (
              <div
                key={box.id}
                className="rounded-3xl border border-zinc-200/80 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70"
              >
                <button
                  type="button"
                  onClick={() => handleToggleExpand(box.id)}
                  className="flex w-full items-start justify-between gap-3 text-left"
                >
                  {box.thumbDataUrl && (
                    <img
                      src={box.thumbDataUrl}
                      alt={primaryTitle}
                      className="h-12 w-12 shrink-0 rounded-2xl border border-zinc-200 object-cover dark:border-zinc-700"
                    />
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded-lg bg-zinc-900 px-2 py-0.5 font-mono text-xs font-bold text-white dark:bg-zinc-100 dark:text-zinc-900">
                        {box.boxCode}
                      </span>
                      <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 text-[11px] font-semibold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                        {zoneLabels[box.locationZone]}
                      </span>
                      <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                        {box.items.length} {t('inventory.itemsCount')}
                      </span>
                      {borrowedCount > 0 && (
                        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                          {borrowedCount} {t('inventory.borrowedCount')}
                        </span>
                      )}
                      {box.pendingSync && (
                        <CloudOff
                          className="h-3.5 w-3.5 text-amber-500"
                          aria-hidden="true"
                        />
                      )}
                    </div>

                    {box.shelfLabel && (
                      <div className="mt-1.5 inline-flex max-w-full items-center gap-1 rounded-full bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-300">
                        <MapPin className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span className="truncate">{box.shelfLabel}</span>
                      </div>
                    )}

                    <h2 className="mt-1.5 truncate text-base font-semibold tracking-tight">
                      {primaryTitle}
                    </h2>
                    {secondaryTitle !== primaryTitle && (
                      <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                        {secondaryTitle}
                      </p>
                    )}
                  </div>

                  <span className="mt-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                    {isExpanded ? (
                      <ChevronUp className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="h-4 w-4" aria-hidden="true" />
                    )}
                  </span>
                </button>

                {isExpanded && (
                  <div className="mt-4 space-y-3 border-t border-zinc-200/70 pt-3.5 dark:border-zinc-800">
                    {/* Inline Exact Shelf / Drawer Editor */}
                    <div className="flex items-center gap-2">
                      <div className="relative min-w-0 flex-1">
                        <MapPin
                          className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400"
                          aria-hidden="true"
                        />
                        <input
                          type="text"
                          value={shelfValue}
                          onChange={(e) =>
                            setShelfDrafts((prev) => ({
                              ...prev,
                              [box.id]: e.target.value,
                            }))
                          }
                          placeholder={t('inventory.editShelfPlaceholder')}
                          className="w-full rounded-xl border border-zinc-200 bg-zinc-50 py-2 pr-3 pl-8 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => handleSaveShelf(box)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-zinc-900 px-3 py-2 text-xs font-semibold text-white transition active:scale-95 dark:bg-zinc-100 dark:text-zinc-900"
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t('inventory.saveShelfBtn')}</span>
                      </button>
                    </div>

                    {box.notes && (
                      <p className="rounded-2xl bg-zinc-50 px-3 py-2 text-xs text-zinc-600 dark:bg-zinc-800/50 dark:text-zinc-300">
                        {box.notes}
                      </p>
                    )}

                    {/* Box Actions: QR Print & Delete */}
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => handlePrintQr(box)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs font-semibold text-zinc-800 transition active:scale-95 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                      >
                        <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t('inventory.printQr')}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleDeleteBox(box.id)}
                        className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-rose-600 transition hover:bg-rose-500/10 active:scale-95 dark:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t('inventory.deleteBox')}</span>
                      </button>
                    </div>

                    {/* Inline AI Append-Scan Toggle & Panel */}
                    <div className="space-y-2.5">
                      <button
                        type="button"
                        onClick={() => handleToggleAppendPanel(box.id)}
                        className={[
                          'inline-flex w-full items-center justify-center gap-1.5 rounded-2xl border px-3.5 py-2.5 text-xs font-semibold transition active:scale-[0.99]',
                          isAppendOpen
                            ? 'border-zinc-300 bg-zinc-100 text-zinc-800 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100'
                            : 'border-emerald-200 bg-emerald-50/80 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200',
                        ].join(' ')}
                      >
                        {isAppendOpen ? (
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>
                          {isAppendOpen
                            ? t('inventory.closeComposer')
                            : t('inventory.appendOpenBtn')}
                        </span>
                      </button>

                      {boxAppendNotice && (
                        <div className="flex items-center gap-2 rounded-2xl bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-800 dark:text-emerald-200">
                          <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                          <span>
                            {t('inventory.appendAddedNotice')} {boxAppendNotice.count}
                          </span>
                        </div>
                      )}

                      {isAppendOpen && (
                        <div className="space-y-2.5 rounded-2xl border border-emerald-200/80 bg-emerald-50/40 p-3 dark:border-emerald-900/50 dark:bg-emerald-950/20">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                              {t('inventory.appendTitle')}
                            </span>
                            <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                              {t('vision.hdBadge')}
                            </span>
                          </div>

                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              onClick={() => appendCameraInputRef.current?.click()}
                              disabled={
                                isCompressingAppend || isAppendingAi || isAppendSlotsFull
                              }
                              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-zinc-900 px-3 py-2.5 text-xs font-semibold text-white transition active:scale-95 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900"
                            >
                              <Camera className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                              <span className="truncate">{appendCameraLabel}</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => appendGalleryInputRef.current?.click()}
                              disabled={
                                isCompressingAppend || isAppendingAi || isAppendSlotsFull
                              }
                              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-xs font-semibold text-zinc-800 transition active:scale-95 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                            >
                              <ImagePlus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                              <span className="truncate">{t('inventory.libraryBtn')}</span>
                            </button>
                          </div>

                          {isCompressingAppend && (
                            <p className="text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                              {t('inventory.compressing')}
                            </p>
                          )}

                          {appendImages.length > 0 && (
                            <div className="space-y-2">
                              <div className="flex items-center justify-between px-0.5">
                                <span className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
                                  {appendImages.length}/{MAX_MULTI_PHOTOS}{' '}
                                  {t('vision.photosCount')}
                                </span>
                                {appendImages.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      triggerHaptic('light');
                                      setAppendImages([]);
                                    }}
                                    className="text-[11px] font-semibold text-rose-600 dark:text-rose-400"
                                  >
                                    {t('vision.clearAllPhotos')}
                                  </button>
                                )}
                              </div>

                              <div className="grid grid-cols-3 gap-2">
                                {appendImages.map((img, idx) => (
                                  <div
                                    key={`append-${img.width}-${img.byteSize}-${idx}`}
                                    className="relative aspect-square overflow-hidden rounded-xl border border-zinc-200 bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900"
                                  >
                                    <img
                                      src={img.previewUrl}
                                      alt={`${t('inventory.appendTitle')} #${idx + 1}`}
                                      className="h-full w-full object-cover"
                                    />
                                    <span className="absolute top-1 left-1 rounded-full bg-black/70 px-1.5 py-0.5 text-[10px] font-bold text-white">
                                      #{idx + 1}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        triggerHaptic('light');
                                        setAppendImages((prev) =>
                                          prev.filter((_, i) => i !== idx),
                                        );
                                      }}
                                      aria-label={`${t('inventory.removePhoto')} #${idx + 1}`}
                                      className="absolute top-1 right-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-black/75 text-white"
                                    >
                                      <X className="h-3 w-3" aria-hidden="true" />
                                    </button>
                                  </div>
                                ))}
                              </div>

                              <button
                                type="button"
                                onClick={() => void handleRunAppendScan(box)}
                                disabled={isAppendingAi || isCompressingAppend}
                                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2.5 text-xs font-semibold text-white transition active:scale-[0.99] disabled:opacity-60"
                              >
                                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>
                                  {isAppendingAi
                                    ? t('inventory.appendScanning')
                                    : t('inventory.appendRunBtn')}
                                </span>
                              </button>
                            </div>
                          )}

                          {boxAppendError && (
                            <div className="space-y-2 rounded-xl bg-rose-500/10 p-2.5 text-xs font-medium text-rose-700 dark:text-rose-300">
                              <div className="flex items-start gap-1.5">
                                <AlertTriangle
                                  className="mt-0.5 h-3.5 w-3.5 shrink-0"
                                  aria-hidden="true"
                                />
                                <span>{boxAppendError.message}</span>
                              </div>
                              {boxAppendError.isUnauth && (
                                <button
                                  type="button"
                                  onClick={() => navigate('/vault')}
                                  className="inline-flex items-center rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white"
                                >
                                  {t('inventory.errUnauthLink')}
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Items List */}
                    {box.items.length === 0 ? (
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        {t('inventory.emptyItems')}
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {box.items.map((item) => {
                          const isHighlighted = matchingItemIds.has(item.id);
                          const itemPrimary =
                            locale === 'pl' ? item.namePl : item.nameDe;
                          const itemSecondary =
                            locale === 'pl' ? item.nameDe : item.namePl;
                          const itemTags =
                            locale === 'pl' ? item.tagsPl : item.tagsDe;
                          const noteValue =
                            borrowedNoteDrafts[item.id] ?? item.borrowedNote;
                          const isAddedToShop = Boolean(addedToShopIds[item.id]);

                          return (
                            <div
                              key={item.id}
                              className={[
                                'rounded-2xl border p-3',
                                isHighlighted
                                  ? 'border-emerald-400 bg-emerald-50/60 dark:border-emerald-700 dark:bg-emerald-950/30'
                                  : 'border-zinc-200/70 bg-zinc-50/70 dark:border-zinc-800 dark:bg-zinc-800/40',
                              ].join(' ')}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                                      {itemPrimary}
                                    </span>
                                    <span className="rounded-md bg-zinc-200/80 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200">
                                      {item.quantity}
                                    </span>
                                  </div>

                                  {itemSecondary !== itemPrimary && (
                                    <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                                      {itemSecondary}
                                    </p>
                                  )}

                                  {itemTags.length > 0 && (
                                    <div className="mt-1.5 flex flex-wrap gap-1">
                                      {itemTags.slice(0, 4).map((tag) => (
                                        <span
                                          key={tag}
                                          className="rounded-full bg-white px-2 py-0.5 text-[10px] text-zinc-600 ring-1 ring-zinc-200/70 dark:bg-zinc-900 dark:text-zinc-400 dark:ring-zinc-700"
                                        >
                                          #{tag}
                                        </span>
                                      ))}
                                    </div>
                                  )}

                                  {isAddedToShop && (
                                    <p className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                                      <Check className="h-3 w-3" aria-hidden="true" />
                                      <span>{t('inventory.toShoppingAdded')}</span>
                                    </p>
                                  )}
                                </div>

                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => void handleAddToShopping(item)}
                                    aria-label={t('inventory.toShoppingAria')}
                                    className={[
                                      'inline-flex h-8 w-8 items-center justify-center rounded-xl transition active:scale-95',
                                      isAddedToShop
                                        ? 'bg-emerald-600 text-white'
                                        : 'border border-zinc-200 bg-white text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200',
                                    ].join(' ')}
                                  >
                                    {isAddedToShop ? (
                                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                    ) : (
                                      <ShoppingCart
                                        className="h-3.5 w-3.5"
                                        aria-hidden="true"
                                      />
                                    )}
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => handleToggleBorrowed(box, item.id)}
                                    className={[
                                      'inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-[11px] font-semibold transition active:scale-95',
                                      item.borrowed
                                        ? 'bg-amber-500/20 text-amber-800 dark:text-amber-200'
                                        : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
                                    ].join(' ')}
                                  >
                                    {item.borrowed ? (
                                      <Tag className="h-3 w-3" aria-hidden="true" />
                                    ) : (
                                      <Check className="h-3 w-3" aria-hidden="true" />
                                    )}
                                    <span>
                                      {item.borrowed
                                        ? t('inventory.statusBorrowed')
                                        : t('inventory.statusInStock')}
                                    </span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => handleRemoveItem(box, item.id)}
                                    aria-label={t('inventory.removeItem')}
                                    className="inline-flex h-8 w-8 items-center justify-center rounded-xl text-rose-600 transition hover:bg-rose-500/10 active:scale-95 dark:text-rose-400"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                </div>
                              </div>

                              {item.borrowed && (
                                <div className="mt-2 flex gap-2">
                                  <input
                                    type="text"
                                    value={noteValue}
                                    onChange={(e) =>
                                      setBorrowedNoteDrafts((prev) => ({
                                        ...prev,
                                        [item.id]: e.target.value,
                                      }))
                                    }
                                    placeholder={t('inventory.borrowedNotePlaceholder')}
                                    className="min-w-0 flex-1 rounded-xl border border-amber-300/70 bg-white px-2.5 py-1.5 text-base text-zinc-900 outline-none focus:border-amber-500 dark:border-amber-800 dark:bg-zinc-900 dark:text-zinc-100"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => handleSaveBorrowedNote(box, item.id)}
                                    aria-label={t('inventory.saveBorrowedNote')}
                                    className="inline-flex shrink-0 items-center justify-center rounded-xl bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white transition active:scale-95"
                                  >
                                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Quick Manual Add Item */}
                    <form
                      onSubmit={(e) => handleAddItem(e, box)}
                      className="space-y-2 rounded-2xl border border-dashed border-zinc-300 p-3 dark:border-zinc-700"
                    >
                      <p className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-400">
                        {t('inventory.addItemTitle')}
                      </p>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                        <input
                          type="text"
                          value={itemDraft.nameDe}
                          onChange={(e) =>
                            setNewItemDrafts((prev) => ({
                              ...prev,
                              [box.id]: { ...itemDraft, nameDe: e.target.value },
                            }))
                          }
                          placeholder={t('inventory.addItemDePlaceholder')}
                          className="rounded-xl border border-zinc-200 bg-zinc-50 px-2.5 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                        />
                        <input
                          type="text"
                          value={itemDraft.namePl}
                          onChange={(e) =>
                            setNewItemDrafts((prev) => ({
                              ...prev,
                              [box.id]: { ...itemDraft, namePl: e.target.value },
                            }))
                          }
                          placeholder={t('inventory.addItemPlPlaceholder')}
                          className="rounded-xl border border-zinc-200 bg-zinc-50 px-2.5 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                        />
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={itemDraft.quantity}
                            onChange={(e) =>
                              setNewItemDrafts((prev) => ({
                                ...prev,
                                [box.id]: { ...itemDraft, quantity: e.target.value },
                              }))
                            }
                            placeholder={t('inventory.addItemQtyPlaceholder')}
                            className="min-w-0 flex-1 rounded-xl border border-zinc-200 bg-zinc-50 px-2.5 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                          />
                          <button
                            type="submit"
                            className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-zinc-900 px-3 py-2 text-xs font-semibold text-white transition active:scale-95 dark:bg-zinc-100 dark:text-zinc-900"
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{t('inventory.addItemBtn')}</span>
                          </button>
                        </div>
                      </div>
                    </form>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}