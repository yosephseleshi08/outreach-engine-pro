import { ChannelLead, EvidenceImage } from '../types';
import { compressImageFile, base64ToPngBlob } from './imageCompressor';
import { upscaleImageTo4K } from './imageUpscaler';

export const MAX_EVIDENCE_IMAGES = 3;

const ALLOWED_IMAGE_EXTENSIONS = /\.(png|jpe?g|webp)$/i;
const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);

export interface AddEvidenceOptions {
  preserveResolution?: boolean;
  source?: string;
}

export function isSupportedEvidenceFile(file: File): boolean {
  if (ALLOWED_MIME_TYPES.has(file.type.toLowerCase())) return true;
  if (!file.type && ALLOWED_IMAGE_EXTENSIONS.test(file.name)) return true;
  return ALLOWED_IMAGE_EXTENSIONS.test(file.name);
}

export function getEvidenceImageSrc(image: Partial<EvidenceImage> | null | undefined): string {
  if (!image) return '';
  const raw = (image.dataUrl || image.url || image.imageUrl || '').trim();
  if (!raw) return '';
  if (
    raw.startsWith('data:image/') ||
    raw.startsWith('/') ||
    raw.startsWith('https://') ||
    raw.startsWith('http://')
  ) {
    return raw;
  }
  return '';
}

export function getLeadEvidenceImages(lead: ChannelLead): EvidenceImage[] {
  if (!lead || !Array.isArray(lead.evidenceImages)) return [];
  return lead.evidenceImages.filter((img) => Boolean(getEvidenceImageSrc(img)));
}

export function getLeadEvidenceCount(lead: ChannelLead): number {
  return getLeadEvidenceImages(lead).length;
}

export function getEvidenceSlug(leadName: string): string {
  const cleaned = (leadName || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  return cleaned || 'lead';
}

function sanitizeDownloadLeadName(leadName: string): string {
  const cleaned = (leadName || '')
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .trim();
  return cleaned || 'lead';
}

export function getEvidenceDownloadFilename(leadName: string, slotIndex: number): string {
  const safeName = sanitizeDownloadLeadName(leadName);
  return slotIndex > 0 ? `${safeName} (${slotIndex + 1}).png` : `${safeName}.png`;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.onload = (e) => {
      const result = e.target?.result;
      if (typeof result === 'string' && result.startsWith('data:image/')) {
        resolve(result);
      } else {
        reject(new Error('Invalid image file content.'));
      }
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Converts an uploaded PNG/JPG file into a Base64 data URL suitable for LocalStorage/IndexedDB persistence.
 * Preserves full PNG resolution when preserveResolution is true (e.g. 4K WebGL2 upscaled images).
 */
export async function processEvidenceFileToBase64(
  file: File,
  preserveResolution = false
): Promise<string> {
  if (preserveResolution || file.size <= 180 * 1024) {
    try {
      return await readFileAsDataUrl(file);
    } catch {
      // Fallback to canvas compression
    }
  }
  return compressImageFile(file, 1280, 0.85);
}

export async function addEvidenceImagesToLead(
  lead: ChannelLead,
  files: File[],
  options: AddEvidenceOptions = {}
): Promise<{
  updatedLead: ChannelLead;
  addedCount: number;
  errors: string[];
}> {
  const existing = getLeadEvidenceImages(lead);
  const remainingSlots = MAX_EVIDENCE_IMAGES - existing.length;
  const errors: string[] = [];

  if (remainingSlots <= 0) {
    return {
      updatedLead: lead,
      addedCount: 0,
      errors: [`Evidence locker is full (maximum ${MAX_EVIDENCE_IMAGES} images per lead).`],
    };
  }

  const nextImages = [...existing];
  let addedCount = 0;

  for (const file of files) {
    if (nextImages.length >= MAX_EVIDENCE_IMAGES) {
      errors.push(`Skipped "${file.name}" — max ${MAX_EVIDENCE_IMAGES} screenshots allowed per lead.`);
      continue;
    }

    if (!isSupportedEvidenceFile(file)) {
      errors.push(`"${file.name}" is not a PNG, JPG, or WebP image.`);
      continue;
    }

    try {
      const dataUrl = await processEvidenceFileToBase64(file, options.preserveResolution);
      nextImages.push({
        id: `ev-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        dataUrl,
        fileName: file.name,
        uploadedAt: new Date().toISOString(),
        ...(options.source ? { source: options.source } : {}),
      });
      addedCount++;
    } catch (err) {
      console.error('Failed to process evidence image:', err);
      errors.push(`Could not process "${file.name}".`);
    }
  }

  if (addedCount === 0) {
    return { updatedLead: lead, addedCount: 0, errors };
  }

  const updatedLead: ChannelLead = {
    ...lead,
    evidenceImages: nextImages,
    hasMockup: nextImages.length > 0,
    mockupUploadedAt: new Date().toISOString(),
  };

  return { updatedLead, addedCount, errors };
}

export async function upscaleAndAddEvidenceImagesToLead(
  lead: ChannelLead,
  files: File[]
): Promise<{
  updatedLead: ChannelLead;
  addedCount: number;
  upscaledCount: number;
  errors: string[];
  warnings: string[];
  lastOutputSize?: { width: number; height: number };
}> {
  const existing = getLeadEvidenceImages(lead);
  const remainingSlots = MAX_EVIDENCE_IMAGES - existing.length;
  const errors: string[] = [];
  const warnings: string[] = [];

  if (remainingSlots <= 0) {
    return {
      updatedLead: lead,
      addedCount: 0,
      upscaledCount: 0,
      errors: [`Evidence locker is full (maximum ${MAX_EVIDENCE_IMAGES} images per lead).`],
      warnings,
    };
  }

  let workingLead = lead;
  let totalAdded = 0;
  let upscaledCount = 0;
  let lastOutputSize: { width: number; height: number } | undefined;

  for (const file of files) {
    if (getLeadEvidenceImages(workingLead).length >= MAX_EVIDENCE_IMAGES) {
      errors.push(`Skipped "${file.name}" — max ${MAX_EVIDENCE_IMAGES} screenshots allowed per lead.`);
      continue;
    }

    if (!isSupportedEvidenceFile(file)) {
      errors.push(`"${file.name}" is not a PNG, JPG, or WebP image.`);
      continue;
    }

    try {
      const result = await upscaleImageTo4K(file);
      if (result.warning && !warnings.includes(result.warning)) {
        warnings.push(result.warning);
      }

      const saveResult = await addEvidenceImagesToLead(workingLead, [result.file], {
        preserveResolution: result.usedWebGL2,
        source: result.usedWebGL2 ? 'webgl2-4k' : undefined,
      });

      if (saveResult.addedCount > 0) {
        workingLead = saveResult.updatedLead;
        totalAdded += saveResult.addedCount;
        if (result.usedWebGL2) {
          upscaledCount += saveResult.addedCount;
          lastOutputSize = { width: result.outputWidth, height: result.outputHeight };
        }
      }
      if (saveResult.errors.length > 0) {
        errors.push(...saveResult.errors);
      }
    } catch (err) {
      console.error('Failed to upscale and save evidence image:', err);
      errors.push(`Could not upscale "${file.name}".`);
    }
  }

  return {
    updatedLead: workingLead,
    addedCount: totalAdded,
    upscaledCount,
    errors,
    warnings,
    lastOutputSize,
  };
}

export async function replaceEvidenceImageOnLead(
  lead: ChannelLead,
  imageId: string,
  file: File
): Promise<{ updatedLead: ChannelLead; error?: string }> {
  if (!isSupportedEvidenceFile(file)) {
    return { updatedLead: lead, error: `"${file.name}" must be a PNG or JPG image.` };
  }

  try {
    const dataUrl = await processEvidenceFileToBase64(file);
    const existing = getLeadEvidenceImages(lead);
    const nextImages = existing.map((img) =>
      img.id === imageId
        ? {
            ...img,
            dataUrl,
            fileName: file.name,
            uploadedAt: new Date().toISOString(),
          }
        : img
    );

    return {
      updatedLead: {
        ...lead,
        evidenceImages: nextImages,
        hasMockup: nextImages.length > 0,
        mockupUploadedAt: new Date().toISOString(),
      },
    };
  } catch (err) {
    console.error('Failed to replace evidence image:', err);
    return { updatedLead: lead, error: `Could not process "${file.name}".` };
  }
}

export async function deleteServerEvidenceImage(
  leadId: string,
  imageId: string
): Promise<void> {
  if (typeof fetch === 'undefined') return;
  try {
    await fetch(
      `/api/leads/${encodeURIComponent(leadId)}/evidence/${encodeURIComponent(imageId)}`,
      { method: 'DELETE' }
    );
  } catch {
    // Non-fatal if offline
  }
}

export function deleteEvidenceImageFromLead(
  lead: ChannelLead,
  imageId: string
): ChannelLead {
  const existing = getLeadEvidenceImages(lead);
  const removed = existing.find((img) => img.id === imageId);
  const nextImages = existing.filter((img) => img.id !== imageId);

  if (removed) {
    const src = getEvidenceImageSrc(removed);
    if (removed.source === 'pixelboost' || src.startsWith('/api/evidence/')) {
      void deleteServerEvidenceImage(lead.id, imageId);
    }
  }

  return {
    ...lead,
    evidenceImages: nextImages,
    hasMockup: nextImages.length > 0,
    mockupUploadedAt: nextImages.length > 0 ? lead.mockupUploadedAt : undefined,
  };
}

export async function downloadEvidenceImage(
  image: EvidenceImage,
  leadName: string,
  slotIndex: number
): Promise<void> {
  const filename = getEvidenceDownloadFilename(leadName, slotIndex);
  const src = getEvidenceImageSrc(image);
  if (!src) return;

  try {
    const pngBlob = await base64ToPngBlob(src);
    const url = URL.createObjectURL(pngBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    try {
      const response = await fetch(src);
      if (response.ok) {
        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return;
      }
    } catch {
      // Fallback to direct link below
    }
    const a = document.createElement('a');
    a.href = src;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }
}
