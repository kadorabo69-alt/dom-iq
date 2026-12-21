export const MAX_MULTI_PHOTOS = 3;

export interface CompressedImageResult {
  base64Data: string;
  mimeType: 'image/webp' | 'image/jpeg';
  width: number;
  height: number;
  byteSize: number;
  previewUrl: string;
}

function decodeImageFromUrl(objectUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode image'));
    img.src = objectUrl;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('FileReader did not produce a data URL'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
    reader.readAsDataURL(blob);
  });
}

export async function compressImageForAi(
  file: File | Blob,
  maxDimension = 1920,
  quality = 0.88,
): Promise<CompressedImageResult> {
  const objectUrl = URL.createObjectURL(file);
  let img: HTMLImageElement;

  try {
    img = await decodeImageFromUrl(objectUrl);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }

  const srcWidth = img.naturalWidth || img.width;
  const srcHeight = img.naturalHeight || img.height;
  if (srcWidth <= 0 || srcHeight <= 0) {
    throw new Error('Image has invalid dimensions');
  }

  const longestEdge = Math.max(srcWidth, srcHeight);
  const scale = longestEdge > maxDimension ? maxDimension / longestEdge : 1;
  const targetWidth = Math.max(1, Math.round(srcWidth * scale));
  const targetHeight = Math.max(1, Math.round(srcHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;

  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable');
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

    let finalMimeType: 'image/webp' | 'image/jpeg' = 'image/webp';
    let encodedBlob = await canvasToBlob(canvas, 'image/webp', quality);

    if (!encodedBlob || encodedBlob.type !== 'image/webp') {
      finalMimeType = 'image/jpeg';
      const jpegQuality = Math.min(0.92, Math.max(0.85, quality));
      encodedBlob = await canvasToBlob(canvas, 'image/jpeg', jpegQuality);
    }

    if (!encodedBlob) {
      throw new Error('Image compression failed');
    }

    const previewUrl = await blobToDataUrl(encodedBlob);
    const commaIndex = previewUrl.indexOf(',');
    if (commaIndex === -1) {
      throw new Error('Invalid data URL generated');
    }

    const base64Data = previewUrl.slice(commaIndex + 1);

    return {
      base64Data,
      mimeType: finalMimeType,
      width: targetWidth,
      height: targetHeight,
      byteSize: encodedBlob.size,
      previewUrl,
    };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function compressFilesForAi(
  files: FileList | ReadonlyArray<File>,
  remainingSlots: number,
  maxDimension = 1920,
  quality = 0.88,
): Promise<Array<CompressedImageResult>> {
  const limitedFiles = Array.from(files).slice(0, Math.max(0, remainingSlots));
  const results: Array<CompressedImageResult> = [];

  for (const file of limitedFiles) {
    const compressed = await compressImageForAi(file, maxDimension, quality);
    results.push(compressed);
  }

  return results;
}