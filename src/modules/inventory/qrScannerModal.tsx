import { AlertTriangle, Camera, QrCode, Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useI18n } from '../../i18n/I18nContext';
import { parseJsonFromAi, routeGeminiRequest } from '../../lib/ai/geminiRouter';
import { triggerHaptic } from '../../lib/haptics';
import { compressImageForAi } from '../../lib/media/imageCompressor';

interface DetectedBarcode {
  rawValue?: string;
}

interface BarcodeDetectorInstance {
  detect(source: ImageBitmapSource): Promise<DetectedBarcode[]>;
}

interface BarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): BarcodeDetectorInstance;
}

interface RawLabelOcrPayload {
  boxCode?: unknown;
}

export interface QrScannerModalProps {
  open: boolean;
  onClose: () => void;
  onDetected: (boxCodeOrId: string) => void;
}

function getBarcodeDetectorCtor(): BarcodeDetectorConstructor | null {
  const candidate = (
    globalThis as unknown as { BarcodeDetector?: unknown }
  ).BarcodeDetector;
  return typeof candidate === 'function'
    ? (candidate as BarcodeDetectorConstructor)
    : null;
}

export function extractBoxCodeFromQrValue(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return '';
  }

  const queryIdx = trimmed.indexOf('?box=');
  if (queryIdx !== -1) {
    const rest = trimmed.slice(queryIdx + 5);
    const ampIdx = rest.indexOf('&');
    const encoded = ampIdx !== -1 ? rest.slice(0, ampIdx) : rest;
    try {
      return decodeURIComponent(encoded).trim();
    } catch {
      return encoded.trim();
    }
  }

  return trimmed;
}

export function QrScannerModal({
  open,
  onClose,
  onDetected,
}: QrScannerModalProps) {
  const { locale, t } = useI18n();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  const [liveActive, setLiveActive] = useState(false);
  const [liveSupported, setLiveSupported] = useState(true);
  const [isReadingPhoto, setIsReadingPhoto] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setLiveActive(false);
      setErrorMsg(null);
      return;
    }

    const DetectorCtor = getBarcodeDetectorCtor();
    const hasMedia =
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices?.getUserMedia);

    if (!DetectorCtor || !hasMedia) {
      setLiveSupported(false);
      setLiveActive(false);
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;
    let scanTimer: number | null = null;

    async function startLiveScan(Ctor: BarcodeDetectorConstructor) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });

        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        const videoEl = videoRef.current;
        if (!videoEl) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        videoEl.srcObject = stream;
        await videoEl.play();
        if (cancelled) {
          return;
        }

        setLiveSupported(true);
        setLiveActive(true);

        const detector = new Ctor({ formats: ['qr_code'] });
        scanTimer = window.setInterval(() => {
          void (async () => {
            if (cancelled || !videoRef.current || videoRef.current.readyState < 2) {
              return;
            }
            try {
              const detected = await detector.detect(videoRef.current);
              const first = detected.at(0);
              const raw = first?.rawValue?.trim();
              if (!raw) {
                return;
              }

              const extracted = extractBoxCodeFromQrValue(raw);
              if (extracted) {
                triggerHaptic('success');
                onDetected(extracted);
              }
            } catch {
              // Einzelne Frame-Dekodierfehler still ignorieren
            }
          })();
        }, 260);
      } catch {
        if (!cancelled) {
          setLiveSupported(false);
          setLiveActive(false);
        }
      }
    }

    void startLiveScan(DetectorCtor);

    return () => {
      cancelled = true;
      if (scanTimer !== null) {
        window.clearInterval(scanTimer);
      }
      if (stream) {
        stream.getTracks().forEach((track) => track.stop());
      }
      setLiveActive(false);
    };
  }, [open, onDetected]);

  if (!open) {
    return null;
  }

  const handlePhotoFallbackChange = async (
    event: ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }

    setErrorMsg(null);
    setIsReadingPhoto(true);
    try {
      const compressed = await compressImageForAi(file, 1024, 0.82);

      const systemInstruction = [
        'You are reading a printed DomIQ storage box QR label photo.',
        'Read either the large printed box code (e.g. "K-01", "G-01", "D-02", "S-01", "H-01") or any QR/URL parameter ?box=... visible on the label.',
        'Return ONLY valid JSON: { "boxCode": string | null }.',
      ].join('\n');

      const response = await routeGeminiRequest({
        module: 'inventory',
        locale,
        systemInstruction,
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType: compressed.mimeType,
                  data: compressed.base64Data,
                },
              },
              { text: 'Extract the boxCode from this label.' },
            ],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          maxOutputTokens: 128,
        },
      });

      const parsed = parseJsonFromAi<RawLabelOcrPayload>(response.text);
      const code =
        typeof parsed.boxCode === 'string'
          ? extractBoxCodeFromQrValue(parsed.boxCode)
          : '';

      if (!code) {
        setErrorMsg(t('inventory.qrErrNotFound'));
        return;
      }

      triggerHaptic('success');
      onDetected(code);
    } catch {
      setErrorMsg(t('inventory.qrErrNotFound'));
    } finally {
      setIsReadingPhoto(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('inventory.qrModalTitle')}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] backdrop-blur-sm sm:items-center"
    >
      <div className="w-full max-w-md space-y-4 rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-2xl dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <QrCode className="h-5 w-5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            <h2 className="text-base font-semibold tracking-tight">
              {t('inventory.qrModalTitle')}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={t('inventory.closeComposer')}
            className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-zinc-100 text-zinc-700 transition active:scale-95 dark:bg-zinc-800 dark:text-zinc-200"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <p className="text-xs text-zinc-600 dark:text-zinc-400">
          {liveSupported ? t('inventory.qrModalHint') : t('inventory.qrFallbackHint')}
        </p>

        {liveSupported && (
          <div className="relative aspect-square w-full overflow-hidden rounded-2xl bg-zinc-950">
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className="h-full w-full object-cover"
            />
            {liveActive && (
              <div className="pointer-events-none absolute inset-6 rounded-2xl border-2 border-emerald-400/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.28)]" />
            )}
          </div>
        )}

        <input
          ref={photoInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => void handlePhotoFallbackChange(e)}
        />

        {isReadingPhoto && (
          <div className="flex items-center gap-2 rounded-2xl bg-emerald-500/10 px-3.5 py-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
            <Sparkles className="h-4 w-4 animate-pulse" aria-hidden="true" />
            <span>{t('inventory.qrReadingPhoto')}</span>
          </div>
        )}

        {errorMsg && (
          <div className="flex items-start gap-2 rounded-2xl bg-rose-500/10 p-3 text-xs font-medium text-rose-700 dark:text-rose-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}

        <button
          type="button"
          onClick={() => photoInputRef.current?.click()}
          disabled={isReadingPhoto}
          className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-xs font-semibold text-white transition active:scale-[0.99] disabled:opacity-60"
        >
          <Camera className="h-4 w-4" aria-hidden="true" />
          <span>{t('inventory.qrPhotoFallbackBtn')}</span>
        </button>
      </div>
    </div>
  );
}