import type { Locale } from '../../i18n/dictionaries';

export interface PrintableBoxLabelParams {
  boxCode: string;
  zoneLabel: string;
  title: string;
  itemNames: string[];
  deepLink: string;
  locale: Locale;
}

interface QrVersionSpec {
  size: number;
  totalCodewords: number;
  dataCodewords: number;
  ecCodewords: number;
  maxBytes: number;
  alignCenters: readonly number[];
}

const QR_VERSIONS_L: readonly QrVersionSpec[] = [
  { size: 21, totalCodewords: 26, dataCodewords: 19, ecCodewords: 7, maxBytes: 17, alignCenters: [] },
  { size: 25, totalCodewords: 44, dataCodewords: 34, ecCodewords: 10, maxBytes: 32, alignCenters: [6, 18] },
  { size: 29, totalCodewords: 70, dataCodewords: 55, ecCodewords: 15, maxBytes: 53, alignCenters: [6, 22] },
  { size: 33, totalCodewords: 100, dataCodewords: 80, ecCodewords: 20, maxBytes: 78, alignCenters: [6, 26] },
  { size: 37, totalCodewords: 134, dataCodewords: 108, ecCodewords: 26, maxBytes: 106, alignCenters: [6, 30] },
] as const;

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if ((x & 0x100) !== 0) {
      x ^= 0x11d;
    }
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255] ?? 0;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) {
    return 0;
  }
  const logSum = (GF_LOG[a] ?? 0) + (GF_LOG[b] ?? 0);
  return GF_EXP[logSum] ?? 0;
}

function rsComputeEc(data: readonly number[], ecCount: number): number[] {
  let gen: number[] = [1];
  for (let i = 0; i < ecCount; i += 1) {
    const factor = GF_EXP[i] ?? 0;
    const next = new Array<number>(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j += 1) {
      const coeff = gen[j] ?? 0;
      next[j] = (next[j] ?? 0) ^ coeff;
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(coeff, factor);
    }
    gen = next;
  }

  const buffer = new Array<number>(data.length + ecCount).fill(0);
  for (let i = 0; i < data.length; i += 1) {
    buffer[i] = data[i] ?? 0;
  }

  for (let i = 0; i < data.length; i += 1) {
    const lead = buffer[i] ?? 0;
    if (lead !== 0) {
      for (let j = 0; j < gen.length; j += 1) {
        buffer[i + j] = (buffer[i + j] ?? 0) ^ gfMul(gen[j] ?? 0, lead);
      }
    }
  }

  return buffer.slice(data.length);
}

function computeFormatWord(maskPattern: number): number {
  const data = (1 << 3) | (maskPattern & 7);
  let rem = data << 10;
  for (let bit = 14; bit >= 10; bit -= 1) {
    if ((rem & (1 << bit)) !== 0) {
      rem ^= 0x537 << (bit - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function encodePayloadToFit(rawText: string): {
  bytes: Uint8Array;
  spec: QrVersionSpec;
} {
  const encoder = new TextEncoder();
  const maxAllowed = QR_VERSIONS_L[QR_VERSIONS_L.length - 1]?.maxBytes ?? 78;

  let candidate = rawText;
  let bytes = encoder.encode(candidate);

  if (bytes.length > maxAllowed) {
    const hashIdx = candidate.indexOf('#/inventory');
    if (hashIdx !== -1) {
      candidate = candidate.slice(hashIdx);
      bytes = encoder.encode(candidate);
    }
  }

  while (bytes.length > maxAllowed && candidate.length > 0) {
    candidate = candidate.slice(0, -1);
    bytes = encoder.encode(candidate);
  }

  for (const spec of QR_VERSIONS_L) {
    if (bytes.length <= spec.maxBytes) {
      return { bytes, spec };
    }
  }

  const fallbackSpec = QR_VERSIONS_L[QR_VERSIONS_L.length - 1]!;
  return { bytes: bytes.slice(0, fallbackSpec.maxBytes), spec: fallbackSpec };
}

function buildQrMatrix(rawText: string): boolean[][] {
  const { bytes, spec } = encodePayloadToFit(rawText);
  const { size, dataCodewords, ecCodewords, alignCenters } = spec;

  const bits: number[] = [];
  const pushBits = (value: number, bitCount: number) => {
    for (let i = bitCount - 1; i >= 0; i -= 1) {
      bits.push((value >> i) & 1);
    }
  };

  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (let i = 0; i < bytes.length; i += 1) {
    pushBits(bytes[i] ?? 0, 8);
  }

  const maxDataBits = dataCodewords * 8;
  const terminatorLen = Math.min(4, maxDataBits - bits.length);
  for (let i = 0; i < terminatorLen; i += 1) {
    bits.push(0);
  }
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b += 1) {
      byte = (byte << 1) | (bits[i + b] ?? 0);
    }
    codewords.push(byte);
  }

  let padToggle = true;
  while (codewords.length < dataCodewords) {
    codewords.push(padToggle ? 0xec : 0x11);
    padToggle = !padToggle;
  }

  const ecWords = rsComputeEc(codewords, ecCodewords);
  const allCodewords = [...codewords, ...ecWords];
  const finalBits: number[] = [];
  for (const cw of allCodewords) {
    for (let i = 7; i >= 0; i -= 1) {
      finalBits.push((cw >> i) & 1);
    }
  }

  const modules: boolean[][] = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false),
  );
  const isFunction: boolean[][] = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false),
  );

  const setFunctionModule = (r: number, c: number, dark: boolean) => {
    const row = modules[r];
    const fnRow = isFunction[r];
    if (row && fnRow && c >= 0 && c < size) {
      row[c] = dark;
      fnRow[c] = true;
    }
  };

  const placeFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) {
          continue;
        }
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const isCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunctionModule(r, c, inOuter && (isBorder || isCore));
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  for (const ar of alignCenters) {
    for (const ac of alignCenters) {
      const overlapsFinder =
        (ar < 9 && ac < 9) ||
        (ar < 9 && ac >= size - 8) ||
        (ar >= size - 8 && ac < 9);
      if (overlapsFinder) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunctionModule(ar + dr, ac + dc, dist !== 1);
        }
      }
    }
  }

  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    setFunctionModule(6, i, dark);
    setFunctionModule(i, 6, dark);
  }

  setFunctionModule(size - 8, 8, true);

  const maskPattern = 0;
  const formatWord = computeFormatWord(maskPattern);
  const formatBit = (idx: number): boolean => ((formatWord >> idx) & 1) === 1;

  for (let i = 0; i <= 5; i += 1) {
    setFunctionModule(8, i, formatBit(14 - i));
  }
  setFunctionModule(8, 7, formatBit(8));
  setFunctionModule(8, 8, formatBit(7));
  setFunctionModule(7, 8, formatBit(6));
  for (let i = 0; i <= 5; i += 1) {
    setFunctionModule(5 - i, 8, formatBit(5 - i));
  }

  for (let i = 0; i < 7; i += 1) {
    setFunctionModule(size - 1 - i, 8, formatBit(14 - i));
  }
  for (let i = 0; i < 8; i += 1) {
    setFunctionModule(8, size - 8 + i, formatBit(7 - i));
  }

  let bitIdx = 0;
  let goingUp = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) {
      rightCol -= 1;
    }
    for (let step = 0; step < size; step += 1) {
      const r = goingUp ? size - 1 - step : step;
      for (let offset = 0; offset < 2; offset += 1) {
        const c = rightCol - offset;
        const fnRow = isFunction[r];
        const modRow = modules[r];
        if (!fnRow || !modRow || fnRow[c] === true) {
          continue;
        }
        const dataBit = (finalBits[bitIdx] ?? 0) === 1;
        bitIdx += 1;
        const maskBit = (r + c) % 2 === 0;
        modRow[c] = dataBit !== maskBit;
      }
    }
    goingUp = !goingUp;
  }

  return modules;
}

export function buildBoxDeepLink(boxIdOrCode: string): string {
  return `${window.location.origin}${window.location.pathname}#/inventory?box=${encodeURIComponent(boxIdOrCode)}`;
}

export function renderQrSvgMarkup(text: string): string {
  const matrix = buildQrMatrix(text);
  const size = matrix.length;
  const quiet = 4;
  const totalSize = size + quiet * 2;

  const pathSegments: string[] = [];
  for (let r = 0; r < size; r += 1) {
    const row = matrix[r];
    if (!row) {
      continue;
    }
    for (let c = 0; c < size; c += 1) {
      if (row[c] === true) {
        pathSegments.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalSize} ${totalSize}" shape-rendering="crispEdges"><rect width="${totalSize}" height="${totalSize}" fill="#ffffff"/><path d="${pathSegments.join('')}" fill="#000000"/></svg>`;
}

export function renderQrSvgDataUrl(text: string): string {
  const svg = renderQrSvgMarkup(text);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function openPrintableBoxLabel(params: PrintableBoxLabelParams): void {
  const qrSvg = renderQrSvgMarkup(params.deepLink);
  const previewItems = params.itemNames.slice(0, 6);
  const pageTitle =
    params.locale === 'pl' ? 'Etykieta QR DomIQ' : 'DomIQ QR-Etikett';
  const printBtnLabel = params.locale === 'pl' ? 'Drukuj' : 'Drucken';

  const itemsHtml =
    previewItems.length > 0
      ? `<ul class="items">${previewItems.map((name) => `<li>${escapeHtml(name)}</li>`).join('')}</ul>`
      : '';

  const html = `<!doctype html>
<html lang="${params.locale}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(pageTitle)} – ${escapeHtml(params.boxCode)}</title>
    <style>
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif; }
      body { margin: 0; padding: 20px; background: #f4f4f5; color: #09090b; display: flex; flex-direction: column; align-items: center; gap: 16px; }
      .label { width: 340px; max-width: 100%; background: #ffffff; border: 2px solid #09090b; border-radius: 16px; padding: 18px; display: flex; flex-direction: column; gap: 12px; }
      .top { display: flex; align-items: center; gap: 14px; }
      .qr { width: 124px; height: 124px; flex-shrink: 0; }
      .qr svg { width: 100%; height: 100%; display: block; }
      .meta { min-width: 0; flex: 1; }
      .code { font-size: 30px; font-weight: 800; letter-spacing: -0.02em; line-height: 1.05; }
      .zone { display: inline-block; margin-top: 6px; padding: 3px 8px; border-radius: 999px; background: #09090b; color: #ffffff; font-size: 11px; font-weight: 700; text-transform: uppercase; }
      .title { font-size: 15px; font-weight: 700; margin-top: 4px; word-break: break-word; }
      .items { margin: 0; padding-left: 16px; font-size: 12px; line-height: 1.45; color: #27272a; border-top: 1px dashed #d4d4d8; padding-top: 10px; }
      .actions { display: flex; gap: 8px; }
      button { padding: 10px 18px; border: 0; border-radius: 12px; background: #059669; color: #ffffff; font-size: 14px; font-weight: 600; cursor: pointer; }
      @media print {
        body { background: #ffffff; padding: 0; }
        .actions { display: none; }
      }
    </style>
  </head>
  <body>
    <div class="label">
      <div class="top">
        <div class="qr">${qrSvg}</div>
        <div class="meta">
          <div class="code">${escapeHtml(params.boxCode)}</div>
          <div class="zone">${escapeHtml(params.zoneLabel)}</div>
          <div class="title">${escapeHtml(params.title)}</div>
        </div>
      </div>
      ${itemsHtml}
    </div>
    <div class="actions">
      <button type="button" onclick="window.print()">${escapeHtml(printBtnLabel)}</button>
    </div>
    <script>
      window.setTimeout(function () { window.print(); }, 250);
    </script>
  </body>
</html>`;

  const popup = window.open('', '_blank', 'width=460,height=620');
  if (popup) {
    popup.document.open();
    popup.document.write(html);
    popup.document.close();
    popup.focus();
    return;
  }

  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument;
  if (doc) {
    doc.open();
    doc.write(html);
    doc.close();
  }

  window.setTimeout(() => {
    iframe.contentWindow?.focus();
    iframe.contentWindow?.print();
    window.setTimeout(() => {
      if (iframe.parentNode) {
        iframe.parentNode.removeChild(iframe);
      }
    }, 60000);
  }, 300);
}