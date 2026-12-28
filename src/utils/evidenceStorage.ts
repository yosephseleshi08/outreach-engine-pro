import { ChannelLead, EvidenceImage } from '../types';
import { base64ToPngBlob } from './imageCompressor';
import { requestPersistentStorage, saveMockupImage } from './indexedDbVault';
import {
  markEvidenceImagePersisted,
  safeDeleteOrphanedEvidenceImage,
} from './channelStorage';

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

export function getAllLeadEvidenceEntries(lead: ChannelLead): EvidenceImage[] {
  if (!lead || !Array.isArray(lead.evidenceImages)) return [];
  return lead.evidenceImages.filter((img) => Boolean(img && img.id));
}

export function getLeadEvidenceImages(lead: ChannelLead): EvidenceImage[] {
  if (!lead || !Array.isArray(lead.evidenceImages)) return [];
  return lead.evidenceImages.filter((img) => Boolean(getEvidenceImageSrc(img)));
}

export function getMissingEvidenceEntries(lead: ChannelLead): EvidenceImage[] {
  if (!lead || !Array.isArray(lead.evidenceImages)) return [];
  return lead.evidenceImages.filter((img) => Boolean(img && img.id) && !getEvidenceImageSrc(img));
}

export function getUnloadedEvidenceCount(lead: ChannelLead): number {
  return getMissingEvidenceEntries(lead).length;
}

export function getLeadEvidenceCount(lead: ChannelLead): number {
  return getLeadEvidenceImages(lead).length;
}

function buildPermanentStorageKey(lead: ChannelLead, imageId: string): string {
  const ch = lead.channel || 'combined';
  return `ev_offload_${ch}_${lead.id}_${imageId}`;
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
 * Reads an uploaded PNG/JPG/WebP file directly as a raw Base64 data URL (no compression or upscaling).
 */
export async function processEvidenceFileToBase64(
  file: File,
  _preserveResolution = false
): Promise<string> {
  return readFileAsDataUrl(file);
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
  const existing = getAllLeadEvidenceEntries(lead);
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
      const imageId = `ev-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const storageKey = buildPermanentStorageKey(lead, imageId);
      const persisted = await saveMockupImage(storageKey, dataUrl);
      if (!persisted) {
        errors.push(`Could not permanently save "${file.name}" to browser storage. Please try again.`);
        continue;
      }
      markEvidenceImagePersisted(storageKey, imageId, dataUrl);
      nextImages.push({
        id: imageId,
        storageKey,
        dataUrl,
        fileName: file.name,
        uploadedAt: new Date().toISOString(),
        ...(options.source ? { source: options.source } : {}),
      });
      addedCount++;
      void requestPersistentStorage();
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
    const existing = getAllLeadEvidenceEntries(lead);
    const targetImg = existing.find((img) => img.id === imageId);
    const storageKey = targetImg?.storageKey || buildPermanentStorageKey(lead, imageId);
    const persisted = await saveMockupImage(storageKey, dataUrl);
    if (!persisted) {
      return {
        updatedLead: lead,
        error: `Could not permanently save "${file.name}" to browser storage. Please try again.`,
      };
    }
    markEvidenceImagePersisted(storageKey, imageId, dataUrl);
    const nextImages = existing.map((img) =>
      img.id === imageId
        ? {
            ...img,
            storageKey,
            dataUrl,
            fileName: file.name,
            uploadedAt: new Date().toISOString(),
          }
        : img
    );
    void requestPersistentStorage();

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

export function deleteEvidenceImageFromLead(
  lead: ChannelLead,
  imageId: string
): ChannelLead {
  const existing = getAllLeadEvidenceEntries(lead);
  const nextImages = existing.filter((img) => img.id !== imageId);

  return {
    ...lead,
    evidenceImages: nextImages,
    hasMockup: nextImages.length > 0,
    mockupUploadedAt: nextImages.length > 0 ? lead.mockupUploadedAt : undefined,
  };
}

/**
 * Call after persisting a lead deletion/removal so the underlying IndexedDB Blob
 * is reclaimed if no other active or Backstage lead references it.
 */
export function cleanupRemovedEvidenceImage(image: EvidenceImage | undefined): void {
  if (!image) return;
  void safeDeleteOrphanedEvidenceImage(image.storageKey, image.id);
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
