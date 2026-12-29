import { ChannelLead, EvidenceImage, MultiChannelType } from '../types';
import { extractCleanEmail, normalizeExistingLeadCadence, normDateStr } from './dataRepair';
import {
  getStrictVoiceTypeForId,
  ensureVoiceTypeAssignments,
  isValidWorkspaceVoiceType,
} from './voiceTypeEngine';
import {
  extractInstagramHandle,
  extractCanonicalFacebookKey,
  extractCanonicalPrimaryLinkKey,
  getDuplicateMatchDetail,
  DuplicateMatchKind,
} from './leadLifecycle';
import { isBarePlatformDomain } from './linkLeadParser';
import { getLocalTodayStr, normalizeToLocalDateStr, toCleanDateStr } from './cadenceEngine';
import {
  saveChannelLeadsToIdb,
  loadChannelLeadsFromIdb,
  saveMockupImage,
  saveMockupImagesBatch,
  getMockupImage,
  deleteMockupImage,
  listMockupImageKeys,
  findMockupImageByImageId,
  requestPersistentStorage,
} from './indexedDbVault';
import { invalidateHostileSuppressionCache } from './salesPipeline';
import { getLeadDay0Date, resolveLeadSystemVersion } from './dispatchLog';

const STORAGE_PREFIX = 'outreach_channel_leads_';
const PITCH_BACKUP_PREFIX = 'outreach_pitch_backup_';

interface PitchBackupEntry {
  id: string;
  name?: string;
  prompt?: string;
  leadAnalysis?: string;
  analysisSavedAt?: string;
  initialDM?: string;
  d0_subject?: string;
  d0_specific_fact?: string;
  customPitch?: string;
  stagedDmMiniPitch?: string;
  followupDM_Day4?: string;
  followupDM_Day7?: string;
  followup3DM?: string;
  followupDM_Day8?: string;
  followupDM_Day14?: string;
  followup7DM?: string;
  breakupDM_Day14?: string;
  breakupDM_Day30?: string;
  pitchSavedAt?: string;
  isSequenceConfigured?: boolean;
}

function hasAnySequenceText(lead: Partial<ChannelLead> | PitchBackupEntry): boolean {
  return Boolean(
    lead.initialDM?.trim() ||
      lead.followupDM_Day4?.trim() ||
      lead.followupDM_Day7?.trim() ||
      lead.followup3DM?.trim() ||
      lead.followupDM_Day8?.trim() ||
      lead.followupDM_Day14?.trim() ||
      lead.followup7DM?.trim() ||
      lead.breakupDM_Day14?.trim() ||
      lead.breakupDM_Day30?.trim() ||
      (lead.customPitch?.trim() && lead.customPitch.trim() !== lead.prompt?.trim())
  );
}

function savePitchBackup(channel: MultiChannelType, leads: ChannelLead[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const backupMap: Record<string, PitchBackupEntry> = {};
    for (const l of leads) {
      if (
        hasAnySequenceText(l) ||
        l.prompt?.trim() ||
        l.leadAnalysis?.trim() ||
        l.pitchSavedAt ||
        l.isSequenceConfigured ||
        l.d0_subject?.trim() ||
        l.d0_specific_fact?.trim()
      ) {
        const trimmedAnalysis = l.leadAnalysis?.trim();
        const trimmedPrompt = l.prompt?.trim();
        backupMap[l.id] = {
          id: l.id,
          name: l.name,
          prompt: l.prompt,
          leadAnalysis:
            trimmedAnalysis && trimmedAnalysis !== trimmedPrompt ? l.leadAnalysis : undefined,
          analysisSavedAt: l.analysisSavedAt,
          initialDM: l.initialDM,
          d0_subject: l.d0_subject,
          d0_specific_fact: l.d0_specific_fact,
          customPitch: l.customPitch,
          stagedDmMiniPitch: l.stagedDmMiniPitch,
          followupDM_Day4: l.followupDM_Day4,
          followupDM_Day7: l.followupDM_Day7,
          followup3DM: l.followup3DM,
          followupDM_Day8: l.followupDM_Day8,
          followupDM_Day14: l.followupDM_Day14,
          followup7DM: l.followup7DM,
          breakupDM_Day14: l.breakupDM_Day14,
          breakupDM_Day30: l.breakupDM_Day30,
          pitchSavedAt: l.pitchSavedAt,
          isSequenceConfigured: l.isSequenceConfigured,
        };
      }
    }
    localStorage.setItem(`${PITCH_BACKUP_PREFIX}${channel}`, JSON.stringify(backupMap));
  } catch {
    // Non-fatal: full backup is mirrored in IndexedDB
  }
}

function restoreMissingPitchesFromBackup(
  channel: MultiChannelType,
  leads: ChannelLead[]
): { restoredLeads: ChannelLead[]; wasRestored: boolean } {
  try {
    if (typeof localStorage === 'undefined') return { restoredLeads: leads, wasRestored: false };
    const rawBackup = localStorage.getItem(`${PITCH_BACKUP_PREFIX}${channel}`);
    if (!rawBackup) return { restoredLeads: leads, wasRestored: false };
    const backupMap = JSON.parse(rawBackup) as Record<string, PitchBackupEntry>;
    if (!backupMap || typeof backupMap !== 'object') {
      return { restoredLeads: leads, wasRestored: false };
    }

    let wasRestored = false;
    const restoredLeads = leads.map((lead) => {
      const backup = backupMap[lead.id];
      if (!backup) return lead;

      const leadHasSeq = hasAnySequenceText(lead);
      const backupHasSeq = hasAnySequenceText(backup);

      // Only restore if the lead's main record is missing saved sequence text while backup has saved sequence text,
      // OR if backup's pitchSavedAt is strictly newer than the lead's main record.
      const backupIsNewer =
        Boolean(backup.pitchSavedAt) &&
        (!lead.pitchSavedAt || backup.pitchSavedAt! > lead.pitchSavedAt);

      if ((!leadHasSeq && backupHasSeq) || (backupHasSeq && backupIsNewer)) {
        wasRestored = true;
        return {
          ...lead,
          ...(backup.prompt && !lead.prompt ? { prompt: backup.prompt } : {}),
          ...(backup.leadAnalysis && !lead.leadAnalysis ? { leadAnalysis: backup.leadAnalysis } : {}),
          ...(backup.d0_subject && !lead.d0_subject
            ? { d0_subject: backup.d0_subject }
            : {}),
          ...(backup.d0_specific_fact && !lead.d0_specific_fact
            ? { d0_specific_fact: backup.d0_specific_fact }
            : {}),
          initialDM: backup.initialDM || lead.initialDM,
          d0_subject: lead.d0_subject || backup.d0_subject,
          d0_specific_fact: lead.d0_specific_fact || backup.d0_specific_fact,
          customPitch: backup.customPitch || lead.customPitch,
          stagedDmMiniPitch: backup.stagedDmMiniPitch || lead.stagedDmMiniPitch,
          followupDM_Day4: backup.followupDM_Day4 || lead.followupDM_Day4,
          followupDM_Day7: backup.followupDM_Day7 || lead.followupDM_Day7,
          followup3DM: backup.followup3DM || lead.followup3DM,
          followupDM_Day8: backup.followupDM_Day8 || lead.followupDM_Day8,
          followupDM_Day14: backup.followupDM_Day14 || lead.followupDM_Day14,
          followup7DM: backup.followup7DM || lead.followup7DM,
          breakupDM_Day14: backup.breakupDM_Day14 || lead.breakupDM_Day14,
          breakupDM_Day30: backup.breakupDM_Day30 || lead.breakupDM_Day30,
          pitchSavedAt: backup.pitchSavedAt || lead.pitchSavedAt,
          isSequenceConfigured: backup.isSequenceConfigured ?? lead.isSequenceConfigured,
        };
      }

      return lead;
    });

    return { restoredLeads, wasRestored };
  } catch {
    return { restoredLeads: leads, wasRestored: false };
  }
}

function getEvidenceOffloadKey(channel: MultiChannelType, leadId: string, imageId: string): string {
  return `ev_offload_${channel}_${leadId}_${imageId}`;
}

function getEffectiveImageSrc(img: Partial<EvidenceImage> | null | undefined): string {
  if (!img) return '';
  const src = (img.dataUrl || img.url || img.imageUrl || '').trim();
  return src;
}

// In-memory cache of known full evidence images so rapid/pre-hydration saves never clobber them
const knownImageDataByKey = new Map<string, string>();
const knownImageDataById = new Map<string, string>();
const persistedImageKeys = new Set<string>();
const missingImageIds = new Set<string>();
const idbWriteQueues = new Map<MultiChannelType, Promise<void>>();
const hydrationStatus = new Map<MultiChannelType, 'idle' | 'loading' | 'done'>();

function notifyHydrationChanged(channel: MultiChannelType): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('evidence_hydration_changed', { detail: { channel } }));
  }
}

export function isChannelHydrating(channel?: MultiChannelType): boolean {
  const ch: MultiChannelType =
    channel === 'instagram' ? 'instagram' : 'combined';
  const status = hydrationStatus.get(ch);
  // Before initial startup hydration finishes, treat as hydrating so UI doesn't flash "!2 missing" on reload
  return status !== 'done';
}

function rememberEvidenceImageData(key: string, imageId: string, dataUrl: string): void {
  const clean = dataUrl.trim();
  if (!clean) return;
  if (key) knownImageDataByKey.set(key, clean);
  if (imageId) {
    knownImageDataById.set(imageId, clean);
    missingImageIds.delete(imageId);
  }
}

export function markEvidenceImagePersisted(
  key: string,
  imageId: string,
  dataUrl: string
): void {
  if (key) {
    persistedImageKeys.add(key);
  }
  rememberEvidenceImageData(key, imageId, dataUrl);
}

/**
 * Safely deletes an image blob from IndexedDB ONLY if no active lead or Backstage lead references it.
 */
export async function safeDeleteOrphanedEvidenceImage(
  storageKey?: string,
  imageId?: string
): Promise<void> {
  if (!storageKey && !imageId) return;
  try {
    const channelsToCheck: MultiChannelType[] = ['combined', 'instagram', 'email', 'facebook'];
    for (const ch of channelsToCheck) {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(`${STORAGE_PREFIX}${ch}`) : null;
      if (!raw) continue;
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) continue;
      for (const l of list) {
        if (!Array.isArray(l?.evidenceImages)) continue;
        for (const img of l.evidenceImages) {
          if (
            (storageKey && img?.storageKey === storageKey) ||
            (imageId && img?.id === imageId)
          ) {
            return;
          }
        }
      }
    }

    const backstageRaw =
      typeof localStorage !== 'undefined' ? localStorage.getItem('outreach_backstage_leads_v1') : null;
    if (backstageRaw) {
      const list = JSON.parse(backstageRaw);
      if (Array.isArray(list)) {
        for (const l of list) {
          if (!Array.isArray(l?.evidenceImages)) continue;
          for (const img of l.evidenceImages) {
            if (
              (storageKey && img?.storageKey === storageKey) ||
              (imageId && img?.id === imageId)
            ) {
              return;
            }
          }
        }
      }
    }

    if (storageKey) {
      persistedImageKeys.delete(storageKey);
      knownImageDataByKey.delete(storageKey);
      await deleteMockupImage(storageKey);
    }
    if (imageId) {
      knownImageDataById.delete(imageId);
      missingImageIds.delete(imageId);
    }
  } catch (err) {
    console.warn('Could not clean up removed evidence blob:', err);
  }
}

/**
 * Forces a fresh IndexedDB check for missing evidence images on a channel (clears cached misses).
 */
export async function retryHydrateChannelEvidence(
  channel: MultiChannelType
): Promise<ChannelLead[] | null> {
  missingImageIds.clear();
  return hydrateChannelLeadsFromBackup(channel);
}

function reattachKnownEvidenceImages(
  channel: MultiChannelType,
  leads: ChannelLead[]
): ChannelLead[] {
  let anyChanged = false;
  const next = leads.map((lead) => {
    if (!Array.isArray(lead.evidenceImages) || lead.evidenceImages.length === 0) {
      return lead;
    }
    let leadChanged = false;
    const nextImages = lead.evidenceImages.map((img) => {
      if (getEffectiveImageSrc(img)) return img;
      const key = img.storageKey || getEvidenceOffloadKey(channel, lead.id, img.id);
      const cached = knownImageDataByKey.get(key) || knownImageDataById.get(img.id);
      if (cached) {
        leadChanged = true;
        return { ...img, storageKey: key, dataUrl: cached };
      }
      return img;
    });
    if (leadChanged) {
      anyChanged = true;
      return { ...lead, evidenceImages: nextImages };
    }
    return lead;
  });
  return anyChanged ? next : leads;
}

function rememberLeadEvidenceImages(channel: MultiChannelType, leads: ChannelLead[]): void {
  for (const lead of leads) {
    if (!Array.isArray(lead.evidenceImages)) continue;
    for (const img of lead.evidenceImages) {
      const src = getEffectiveImageSrc(img);
      if (src) {
        const key = img.storageKey || getEvidenceOffloadKey(channel, lead.id, img.id);
        rememberEvidenceImageData(key, img.id, src);
      }
    }
  }
}

async function resolveMissingImageSource(
  channel: MultiChannelType,
  leadId: string,
  img: EvidenceImage,
  idbLeadImagesById: Map<string, EvidenceImage>,
  idbAllImagesById: Map<string, EvidenceImage>,
  preloadedKeys?: string[]
): Promise<{ dataUrl: string; storageKey: string } | null> {
  const primaryKey = img.storageKey || getEvidenceOffloadKey(channel, leadId, img.id);
  const legacyKey = getEvidenceOffloadKey(channel, leadId, img.id);

  // 1. In-memory cache
  const memByKey = knownImageDataByKey.get(primaryKey) || knownImageDataByKey.get(legacyKey);
  if (memByKey) {
    return { dataUrl: memByKey, storageKey: primaryKey };
  }
  const memById = knownImageDataById.get(img.id);
  if (memById) {
    return { dataUrl: memById, storageKey: primaryKey };
  }

  // 2. Existing IndexedDB lead backup (exact lead match, then global imageId fallback for reordered IDs)
  const fromSameLead = idbLeadImagesById.get(img.id);
  const sameLeadSrc = getEffectiveImageSrc(fromSameLead);
  if (sameLeadSrc) {
    return { dataUrl: sameLeadSrc, storageKey: fromSameLead?.storageKey || primaryKey };
  }
  const fromAnyLead = idbAllImagesById.get(img.id);
  const anyLeadSrc = getEffectiveImageSrc(fromAnyLead);
  if (anyLeadSrc) {
    return { dataUrl: anyLeadSrc, storageKey: fromAnyLead?.storageKey || primaryKey };
  }

  // Skip slow IndexedDB scans if we already confirmed this old entry has no stored bytes this session
  if (!preloadedKeys && missingImageIds.has(img.id)) {
    return null;
  }

  // 3. Dedicated mockup_images store by permanent storageKey
  if (img.storageKey) {
    const byStoredKey = await getMockupImage(img.storageKey);
    if (byStoredKey) {
      return { dataUrl: byStoredKey, storageKey: img.storageKey };
    }
  }

  // 4. Dedicated mockup_images store by current channel + alternate channel keys (legacy migrations)
  const candidateChannels: MultiChannelType[] = Array.from(
    new Set<MultiChannelType>([channel, 'combined', 'email', 'facebook', 'instagram'])
  );
  for (const candidateCh of candidateChannels) {
    const candidateKey = getEvidenceOffloadKey(candidateCh, leadId, img.id);
    if (candidateKey === img.storageKey) continue;
    const found = await getMockupImage(candidateKey);
    if (found) {
      return { dataUrl: found, storageKey: img.storageKey || candidateKey };
    }
  }

  // 5. Recovery scan by imageId suffix (only when preloadedKeys succeeded during hydration)
  if (preloadedKeys) {
    const recovered = await findMockupImageByImageId(img.id, preloadedKeys);
    if (recovered) {
      return { dataUrl: recovered.dataUrl, storageKey: recovered.key };
    }
    missingImageIds.add(img.id);
  }

  return null;
}

function buildIdbImageIndexes(idbLeads: ChannelLead[] | undefined): {
  byLeadAndImage: Map<string, Map<string, EvidenceImage>>;
  byImageId: Map<string, EvidenceImage>;
} {
  const byLeadAndImage = new Map<string, Map<string, EvidenceImage>>();
  const byImageId = new Map<string, EvidenceImage>();
  if (!idbLeads) return { byLeadAndImage, byImageId };

  for (const l of idbLeads) {
    if (!l?.id || !Array.isArray(l.evidenceImages)) continue;
    const inner = new Map<string, EvidenceImage>();
    for (const img of l.evidenceImages) {
      if (!img?.id) continue;
      inner.set(img.id, img);
      if (getEffectiveImageSrc(img) && !byImageId.has(img.id)) {
        byImageId.set(img.id, img);
      }
    }
    byLeadAndImage.set(l.id, inner);
  }
  return { byLeadAndImage, byImageId };
}

/**
 * Serialized, non-destructive IndexedDB mirror.
 * Stores every image's bytes ONCE in `mockup_images` (as a lossless Blob), and keeps
 * `channel_leads_backup` lightweight (metadata + storageKey only) so leads never blow past
 * Chromium's structured-clone IPC limit or re-write hundreds of MB on every click.
 */
function queuePersistChannelLeadsToIdb(
  channel: MultiChannelType,
  leadsSnapshot: ChannelLead[]
): Promise<void> {
  const prev = idbWriteQueues.get(channel) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      const hasAnyEvidence = leadsSnapshot.some(
        (l) => Array.isArray(l.evidenceImages) && l.evidenceImages.length > 0
      );
      if (hasAnyEvidence) {
        void requestPersistentStorage();
      }

      const idbData = await loadChannelLeadsFromIdb<ChannelLead>(channel);
      const { byLeadAndImage, byImageId } = buildIdbImageIndexes(idbData?.leads);
      const batchToSave: Array<{ key: string; dataUrl: string }> = [];
      const failedKeys = new Set<string>();

      const compactBackupLeads: ChannelLead[] = await Promise.all(
        leadsSnapshot.map(async (lead) => {
          if (!Array.isArray(lead.evidenceImages) || lead.evidenceImages.length === 0) {
            return lead;
          }

          const leadMap = byLeadAndImage.get(lead.id) || new Map<string, EvidenceImage>();
          const compactImages = await Promise.all(
            lead.evidenceImages.map(async (img) => {
              const existingSrc = getEffectiveImageSrc(img);
              const storageKey = img.storageKey || getEvidenceOffloadKey(channel, lead.id, img.id);

              if (existingSrc) {
                rememberEvidenceImageData(storageKey, img.id, existingSrc);
                if (existingSrc.startsWith('data:') && !persistedImageKeys.has(storageKey)) {
                  batchToSave.push({ key: storageKey, dataUrl: existingSrc });
                }
                return {
                  ...img,
                  storageKey,
                  dataUrl: existingSrc.startsWith('data:') && existingSrc.length > 2048 ? '' : existingSrc,
                };
              }

              // Rescue any inline dataUrl from legacy channel_leads_backup before stripping it
              const legacyMatch = leadMap.get(img.id) || byImageId.get(img.id);
              const legacySrc = getEffectiveImageSrc(legacyMatch);
              if (legacySrc) {
                const resolvedKey = legacyMatch?.storageKey || storageKey;
                rememberEvidenceImageData(resolvedKey, img.id, legacySrc);
                if (legacySrc.startsWith('data:') && !persistedImageKeys.has(resolvedKey)) {
                  batchToSave.push({ key: resolvedKey, dataUrl: legacySrc });
                }
                return {
                  ...img,
                  storageKey: resolvedKey,
                  dataUrl: legacySrc.startsWith('data:') && legacySrc.length > 2048 ? '' : legacySrc,
                };
              }

              return { ...img, storageKey, dataUrl: '' };
            })
          );

          return {
            ...lead,
            evidenceImages: compactImages,
          };
        })
      );

      if (batchToSave.length > 0) {
        const savedOk = await saveMockupImagesBatch(batchToSave);
        if (savedOk) {
          for (const entry of batchToSave) {
            persistedImageKeys.add(entry.key);
          }
        } else {
          for (const entry of batchToSave) {
            failedKeys.add(entry.key);
          }
        }
      }

      // If any blob write failed, preserve its dataUrl inside backup temporarily so nothing is lost
      const finalBackupLeads =
        failedKeys.size === 0
          ? compactBackupLeads
          : compactBackupLeads.map((lead) => {
              if (!Array.isArray(lead.evidenceImages)) return lead;
              return {
                ...lead,
                evidenceImages: lead.evidenceImages.map((img) => {
                  const k = img.storageKey || '';
                  if (failedKeys.has(k)) {
                    const fallback = knownImageDataByKey.get(k) || knownImageDataById.get(img.id);
                    return fallback ? { ...img, dataUrl: fallback } : img;
                  }
                  return img;
                }),
              };
            });

      await saveChannelLeadsToIdb(channel, finalBackupLeads);
    });

  idbWriteQueues.set(channel, next);
  return next;
}

function stripHeavyRawDetails(raw: any): Record<string, any> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const compact: Record<string, any> = {};
  const keepKeys = [
    'instagram',
    'Instagram',
    'ig',
    'instagramUrl',
    'instagram_url',
    'instagramHandle',
    'instagram_handle',
    'ig_handle',
    'facebook',
    'Facebook',
    'facebookUrl',
    'facebook_url',
    'fb',
    'email',
    'Email',
    'emailAddress',
    'email_address',
    'contactEmail',
    'contact_email',
    'city',
    'City',
    'location',
    'Location',
    'market',
    'Market',
    'fb_message_restricted',
    'restricted',
  ];
  for (const key of keepKeys) {
    const val = raw[key];
    if (val !== undefined && val !== null && val !== '') {
      if (typeof val === 'string' && val.length > 400) continue;
      compact[key] = val;
    }
  }
  return Object.keys(compact).length > 0 ? compact : undefined;
}

function buildQuotaSafeLocalLeads(
  channel: MultiChannelType,
  leads: ChannelLead[],
  level: 1 | 2 | 3 = 1
): ChannelLead[] {
  return leads.map((lead) => {
    let nextLead: ChannelLead = { ...lead };

    if (Array.isArray(lead.evidenceImages) && lead.evidenceImages.length > 0) {
      const strippedImages: EvidenceImage[] = lead.evidenceImages.map((img) => {
        const storageKey = img.storageKey || getEvidenceOffloadKey(channel, lead.id, img.id);
        if (img.dataUrl && img.dataUrl.startsWith('data:') && img.dataUrl.length > 2048) {
          rememberEvidenceImageData(storageKey, img.id, img.dataUrl);
          if (!persistedImageKeys.has(storageKey)) {
            void saveMockupImage(storageKey, img.dataUrl).then((ok) => {
              if (ok) persistedImageKeys.add(storageKey);
            });
          }
          return {
            ...img,
            storageKey,
            dataUrl: '',
          };
        }
        return {
          ...img,
          storageKey,
        };
      });
      nextLead.evidenceImages = strippedImages;
    }

    if (nextLead.mockupHtmlContent && nextLead.mockupHtmlContent.length > 2048) {
      nextLead.mockupHtmlContent = undefined;
    }

    // Level 1+: shrink bulky rawDetails and drop duplicate leadAnalysis copy
    if (nextLead.rawDetails) {
      nextLead.rawDetails = level >= 2 ? undefined : stripHeavyRawDetails(nextLead.rawDetails);
    }

    if (
      nextLead.leadAnalysis &&
      nextLead.prompt &&
      nextLead.leadAnalysis.trim() === nextLead.prompt.trim()
    ) {
      nextLead.leadAnalysis = undefined;
    }

    // Level 3: offload large prompts/analyses to IndexedDB (full leads already saved in channel_leads_backup)
    if (level >= 3) {
      if (nextLead.prompt && nextLead.prompt.length > 256) {
        nextLead.prompt = undefined;
      }
      if (nextLead.leadAnalysis && nextLead.leadAnalysis.length > 256) {
        nextLead.leadAnalysis = undefined;
      }
    }

    return nextLead;
  });
}

function reclaimRedundantLocalStorageSpace(channel: MultiChannelType): void {
  try {
    localStorage.removeItem(`${PITCH_BACKUP_PREFIX}${channel}`);
    if (channel === 'combined') {
      localStorage.removeItem(`${STORAGE_PREFIX}email`);
      localStorage.removeItem(`${STORAGE_PREFIX}facebook`);
    }
  } catch {
    // ignore
  }
}

function writeChannelLeadsToLocalStorage(
  channel: MultiChannelType,
  activeOnly: ChannelLead[]
): { ok: boolean; error?: string } {
  const storageKey = `${STORAGE_PREFIX}${channel}`;
  // Always keep rawDetails compact in localStorage copy (full copy is in IndexedDB)
  const level1 = buildQuotaSafeLocalLeads(channel, activeOnly, 1);

  try {
    localStorage.setItem(storageKey, JSON.stringify(level1));
    invalidateHostileSuppressionCache();
    return { ok: true };
  } catch {
    try {
      reclaimRedundantLocalStorageSpace(channel);
      const level2 = buildQuotaSafeLocalLeads(channel, activeOnly, 2);
      localStorage.setItem(storageKey, JSON.stringify(level2));
      return { ok: true };
    } catch {
      try {
        localStorage.removeItem(`${PITCH_BACKUP_PREFIX}instagram`);
        localStorage.removeItem(`${PITCH_BACKUP_PREFIX}combined`);
        const level3 = buildQuotaSafeLocalLeads(channel, activeOnly, 3);
        localStorage.setItem(storageKey, JSON.stringify(level3));
        return { ok: true };
      } catch (finalErr) {
        console.warn(`localStorage quota reached for "${channel}"; full leads safely persisted in IndexedDB:`, finalErr);
        return {
          ok: true,
        };
      }
    }
  }
}

export function getChannelPrefix(channel: MultiChannelType): string {
  switch (channel) {
    case 'combined':
      return 'CM';
    case 'email':
      return 'EM';
    case 'instagram':
      return 'IG';
    case 'facebook':
      return 'FB';
  }
}

export function getChannelLabel(channel: MultiChannelType): string {
  switch (channel) {
    case 'combined':
      return 'Combined Outreach';
    case 'email':
      return 'Email';
    case 'instagram':
      return 'Instagram';
    case 'facebook':
      return 'Facebook';
  }
}

export function normalizeLeadDatesOnLoad(lead: ChannelLead): ChannelLead {
  const cleanScheduled = toCleanDateStr(lead.scheduledDate) ?? normDateStr(lead.scheduledDate);
  const cleanInitial = toCleanDateStr(lead.initialSentDate) ?? normDateStr(lead.initialSentDate);
  const cleanDispatch = toCleanDateStr(lead.dispatchDate) ?? normDateStr(lead.dispatchDate);
  const cleanWarmedUpAt = toCleanDateStr(lead.warmedUpAt) ?? normDateStr(lead.warmedUpAt);
  const cleanReplyDate = toCleanDateStr(lead.reply_date) ?? normDateStr(lead.reply_date);
  const cleanRequestedDate = toCleanDateStr(lead.requested_date) ?? normDateStr(lead.requested_date);
  const cleanBuiltDate = toCleanDateStr(lead.built_date) ?? normDateStr(lead.built_date);
  const cleanDeliveredDate = toCleanDateStr(lead.delivered_date) ?? normDateStr(lead.delivered_date);
  const cleanProofDate = toCleanDateStr(lead.proof_captured_date) ?? normDateStr(lead.proof_captured_date);

  if (
    cleanScheduled === (lead.scheduledDate ?? undefined) &&
    cleanInitial === (lead.initialSentDate ?? undefined) &&
    cleanDispatch === (lead.dispatchDate ?? undefined) &&
    cleanWarmedUpAt === (lead.warmedUpAt ?? undefined) &&
    cleanReplyDate === (lead.reply_date ?? undefined) &&
    cleanRequestedDate === (lead.requested_date ?? undefined) &&
    cleanBuiltDate === (lead.built_date ?? undefined) &&
    cleanDeliveredDate === (lead.delivered_date ?? undefined) &&
    cleanProofDate === (lead.proof_captured_date ?? undefined)
  ) {
    return lead;
  }

  return {
    ...lead,
    scheduledDate: cleanScheduled || undefined,
    initialSentDate: cleanInitial || undefined,
    dispatchDate: cleanDispatch || undefined,
    warmedUpAt: cleanWarmedUpAt || undefined,
    reply_date: cleanReplyDate || undefined,
    requested_date: cleanRequestedDate || undefined,
    built_date: cleanBuiltDate || undefined,
    delivered_date: cleanDeliveredDate || undefined,
    proof_captured_date: cleanProofDate || undefined,
  };
}

/**
 * Loads leads for a specific channel from localStorage with full isolation.
 * For 'combined', automatically merges existing email and facebook stores if combined store is empty.
 */
export function loadChannelLeads(channel: MultiChannelType): ChannelLead[] {
  try {
    const storageKey = `${STORAGE_PREFIX}${channel}`;
    const raw = localStorage.getItem(storageKey);

    // Merge existing Facebook and Email data into outreach_channel_leads_combined if not initialized
    if (channel === 'combined' && (!raw || raw === '[]')) {
      const rawEmail = localStorage.getItem(`${STORAGE_PREFIX}email`);
      const rawFb = localStorage.getItem(`${STORAGE_PREFIX}facebook`);
      const emailList: ChannelLead[] = rawEmail ? JSON.parse(rawEmail) : [];
      const fbList: ChannelLead[] = rawFb ? JSON.parse(rawFb) : [];

      if (emailList.length > 0 || fbList.length > 0) {
        const mergedRaw: ChannelLead[] = normalizeEmailOnlyWarmupStatus([
          ...fbList.map((l, i) => ({
            ...l,
            channel: 'combined' as MultiChannelType,
            sortOrder: i,
          })),
          ...emailList.map((l, i) => ({
            ...l,
            channel: 'combined' as MultiChannelType,
            sortOrder: fbList.length + i,
          })),
        ]).map((l) => normalizeLeadDatesOnLoad(normalizeExistingLeadCadence(l).normalizedLead));
        const { updatedLeads: merged } = ensureVoiceTypeAssignments(mergedRaw, channel);
        writeChannelLeadsToLocalStorage(channel, merged);
        savePitchBackup(channel, merged);
        return [...merged].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
      }
    }

    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const activeOnly = parsed.filter((l: ChannelLead) => !l?.isArchived);
        const { restoredLeads: pitchRestored, wasRestored: pitchWasRestored } =
          restoreMissingPitchesFromBackup(channel, activeOnly);

        let cadenceChanged = false;
        const cadenceMigrated = pitchRestored.map((l: ChannelLead) => {
          const { normalizedLead, wasChanged } = normalizeExistingLeadCadence(l);
          const cleanDated = normalizeLeadDatesOnLoad(normalizedLead);
          if (wasChanged || cleanDated !== normalizedLead) cadenceChanged = true;
          return cleanDated;
        });
        const normalized = normalizeEmailOnlyWarmupStatus(cadenceMigrated);
        const { updatedLeads: voiceNormalized, hasChanges: voiceChanged } =
          ensureVoiceTypeAssignments(normalized, channel);
        if (
          pitchWasRestored ||
          cadenceChanged ||
          voiceChanged ||
          normalized !== cadenceMigrated ||
          activeOnly.length !== parsed.length
        ) {
          writeChannelLeadsToLocalStorage(channel, voiceNormalized);
        }
        // Re-attach any already-loaded in-memory image bytes so event-driven reloads never wipe thumbnails back to ''
        const hydratedFromMemory = reattachKnownEvidenceImages(channel, voiceNormalized);
        // Sort by sortOrder ascending
        return [...hydratedFromMemory].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
      }
    }
  } catch (err) {
    console.error(`Failed to load leads for channel "${channel}":`, err);
  }
  return [];
}

/**
 * Hydrates leads asynchronously from IndexedDB backup if:
 * 1. localStorage lost leads completely while IndexedDB has a saved copy,
 * 2. IndexedDB has newer saved 4-step sequences (`pitchSavedAt`) missing from localStorage,
 * 3. Any evidenceImages were offloaded to IndexedDB due to localStorage quota limits.
 */
export async function hydrateChannelLeadsFromBackup(
  channel: MultiChannelType
): Promise<ChannelLead[] | null> {
  hydrationStatus.set(channel, 'loading');
  notifyHydrationChanged(channel);

  try {
    void requestPersistentStorage();

    // Ensure any pending IDB write finishes before reading so we hydrate against the latest snapshot
    const pendingWrite = idbWriteQueues.get(channel);
    if (pendingWrite) {
      await pendingWrite.catch(() => {});
    }

    const idbData = await loadChannelLeadsFromIdb<ChannelLead>(channel);
    const localLeads = loadChannelLeads(channel);

    if (localLeads.length === 0 && idbData && idbData.leads.length > 0) {
      const restored = idbData.leads.map((l) =>
        normalizeLeadDatesOnLoad(normalizeExistingLeadCadence(l).normalizedLead)
      );
      rememberLeadEvidenceImages(channel, restored);
      writeChannelLeadsToLocalStorage(channel, restored);
      savePitchBackup(channel, restored);
      return [...restored].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    }

    if (localLeads.length === 0) return null;

    const idbMap = new Map<string, ChannelLead>();
    if (idbData?.leads) {
      for (const item of idbData.leads) {
        if (item?.id) idbMap.set(item.id, item);
      }
    }

    // Check if any local lead has a missing evidence image before loading extra recovery indexes
    const hasMissingLocalImage = localLeads.some(
      (l) =>
        Array.isArray(l.evidenceImages) &&
        l.evidenceImages.some((img) => !getEffectiveImageSrc(img))
    );

    const allBackupLeads: ChannelLead[] = [...(idbData?.leads || [])];
    let preloadedKeys: string[] | undefined;

    if (hasMissingLocalImage) {
      const fallbackChannels: MultiChannelType[] = (
        ['combined', 'instagram', 'email', 'facebook'] as MultiChannelType[]
      ).filter((c) => c !== channel);

      const [keys, ...otherBackups] = await Promise.all([
        listMockupImageKeys(),
        ...fallbackChannels.map((c) => loadChannelLeadsFromIdb<ChannelLead>(c)),
      ]);
      // Keep preloadedKeys undefined if IDB listing failed transiently so we don't blacklist images
      preloadedKeys = keys ?? undefined;
      for (const other of otherBackups) {
        if (other?.leads) {
          allBackupLeads.push(...other.leads);
        }
      }
    }

    const { byLeadAndImage, byImageId } = buildIdbImageIndexes(allBackupLeads);

    let changed = false;
    const repairBatch: Array<{ key: string; dataUrl: string }> = [];
    const hydrated = await Promise.all(
      localLeads.map(async (lead) => {
        let nextLead = lead;
        const idbLead = idbMap.get(lead.id);

        // Restore missing/newer saved prompt, analysis, or sequence messages from IndexedDB backup non-destructively
        if (idbLead) {
          if (idbLead.prompt && !nextLead.prompt) {
            nextLead = { ...nextLead, prompt: idbLead.prompt };
            changed = true;
          }
          if (idbLead.leadAnalysis && !nextLead.leadAnalysis) {
            nextLead = { ...nextLead, leadAnalysis: idbLead.leadAnalysis };
            changed = true;
          }

          if (hasAnySequenceText(idbLead)) {
            const localHasSeq = hasAnySequenceText(nextLead);
            const idbIsNewer =
              Boolean(idbLead.pitchSavedAt) &&
              (!nextLead.pitchSavedAt || idbLead.pitchSavedAt! > nextLead.pitchSavedAt);

            if ((!localHasSeq && Boolean(idbLead.pitchSavedAt)) || idbIsNewer) {
              nextLead = {
                ...nextLead,
                ...(idbLead.prompt && !nextLead.prompt ? { prompt: idbLead.prompt } : {}),
                ...(idbLead.leadAnalysis && !nextLead.leadAnalysis ? { leadAnalysis: idbLead.leadAnalysis } : {}),
                initialDM: idbLead.initialDM || nextLead.initialDM,
                d0_subject: nextLead.d0_subject || idbLead.d0_subject,
                d0_specific_fact: nextLead.d0_specific_fact || idbLead.d0_specific_fact,
                customPitch: idbLead.customPitch || nextLead.customPitch,
                stagedDmMiniPitch: idbLead.stagedDmMiniPitch || nextLead.stagedDmMiniPitch,
                followupDM_Day4: idbLead.followupDM_Day4 || nextLead.followupDM_Day4,
                followupDM_Day7: idbLead.followupDM_Day7 || nextLead.followupDM_Day7,
                followup3DM: idbLead.followup3DM || nextLead.followup3DM,
                followupDM_Day8: idbLead.followupDM_Day8 || nextLead.followupDM_Day8,
                followupDM_Day14: idbLead.followupDM_Day14 || nextLead.followupDM_Day14,
                followup7DM: idbLead.followup7DM || nextLead.followup7DM,
                breakupDM_Day14: idbLead.breakupDM_Day14 || nextLead.breakupDM_Day14,
                breakupDM_Day30: idbLead.breakupDM_Day30 || nextLead.breakupDM_Day30,
                pitchSavedAt: idbLead.pitchSavedAt || nextLead.pitchSavedAt,
                isSequenceConfigured: idbLead.isSequenceConfigured ?? nextLead.isSequenceConfigured,
              };
              changed = true;
            }
          }
        }

        // Hydrate any offloaded or orphaned evidenceImages (even if lead was reordered/re-ID'd/restored)
        if (
          Array.isArray(nextLead.evidenceImages) &&
          nextLead.evidenceImages.length > 0
        ) {
          const leadImgMap = byLeadAndImage.get(nextLead.id) || new Map<string, EvidenceImage>();
          let leadImagesChanged = false;

          const restoredImages = await Promise.all(
            nextLead.evidenceImages.map(async (img) => {
              const existingSrc = getEffectiveImageSrc(img);
              if (existingSrc) {
                const permanentKey = img.storageKey || getEvidenceOffloadKey(channel, nextLead.id, img.id);
                rememberEvidenceImageData(permanentKey, img.id, existingSrc);
                if (existingSrc.startsWith('data:') && !persistedImageKeys.has(permanentKey)) {
                  repairBatch.push({ key: permanentKey, dataUrl: existingSrc });
                }
                if (!img.storageKey) {
                  leadImagesChanged = true;
                  return { ...img, storageKey: permanentKey };
                }
                return img;
              }

              const recovered = await resolveMissingImageSource(
                channel,
                nextLead.id,
                img,
                leadImgMap,
                byImageId,
                preloadedKeys
              );
              if (recovered) {
                leadImagesChanged = true;
                rememberEvidenceImageData(recovered.storageKey, img.id, recovered.dataUrl);
                if (recovered.dataUrl.startsWith('data:') && !persistedImageKeys.has(recovered.storageKey)) {
                  repairBatch.push({ key: recovered.storageKey, dataUrl: recovered.dataUrl });
                }
                return {
                  ...img,
                  storageKey: recovered.storageKey,
                  dataUrl: recovered.dataUrl,
                };
              }
              return img;
            })
          );

          if (leadImagesChanged) {
            changed = true;
            nextLead = { ...nextLead, evidenceImages: restoredImages };
          }
        }

        return nextLead;
      })
    );

    if (repairBatch.length > 0) {
      const savedOk = await saveMockupImagesBatch(repairBatch);
      if (savedOk) {
        for (const entry of repairBatch) {
          persistedImageKeys.add(entry.key);
        }
      }
    }

    let idbDateSyncNeeded = false;
    if (idbData?.leads) {
      for (const localLead of hydrated) {
        const idbMatch = idbMap.get(localLead.id);
        if (
          idbMatch &&
          (idbMatch.followup1Date !== localLead.followup1Date ||
            idbMatch.followup2Date !== localLead.followup2Date ||
            idbMatch.followup3Date !== localLead.followup3Date)
        ) {
          idbDateSyncNeeded = true;
          break;
        }
      }
    }

    if (idbDateSyncNeeded && !changed) {
      void queuePersistChannelLeadsToIdb(channel, hydrated);
      return null;
    }

    if (!changed) return null;

    savePitchBackup(channel, hydrated);
    writeChannelLeadsToLocalStorage(channel, hydrated);
    void queuePersistChannelLeadsToIdb(channel, hydrated);
    return [...hydrated].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  } catch (err) {
    console.warn(`IndexedDB hydration skipped for "${channel}":`, err);
    return null;
  } finally {
    hydrationStatus.set(channel, 'done');
    notifyHydrationChanged(channel);
  }
}

/**
 * Saves leads for a specific channel to localStorage (with quota-safe image offload),
 * lightweight pitch backup, and IndexedDB full mirror, then notifies listeners.
 */
export function saveChannelLeads(channel: MultiChannelType, leads: ChannelLead[]): void {
  try {
    const activeOnly = leads
      .filter((l) => !l.isArchived)
      .map((l) => normalizeLeadDatesOnLoad(l));
    invalidateHostileSuppressionCache();

    // 1. Always mirror full leads (including rawDetails, prompts, images) into IndexedDB via serialized non-destructive queue
    rememberLeadEvidenceImages(channel, activeOnly);
    void queuePersistChannelLeadsToIdb(channel, activeOnly);

    // 2. Persist primary localStorage copy (with progressive quota compaction if storage is tight)
    const writeRes = writeChannelLeadsToLocalStorage(channel, activeOnly);

    // 3. Write lightweight pitch backup only after primary write succeeds
    savePitchBackup(channel, activeOnly);

    if (!writeRes.ok && typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('crm_storage_error', {
          detail: { channel, message: writeRes.error },
        })
      );
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('channel_leads_changed', {
          detail: { channel, leads: activeOnly },
        })
      );
    }
  } catch (err) {
    console.error(`Failed to save leads for channel "${channel}":`, err);
  }
}

/**
 * Computes the next available ID for the channel.
 */
export function getNextLeadId(
  channel: MultiChannelType,
  currentLeads: ChannelLead[]
): { id: string; numericId: number } {
  const prefix = getChannelPrefix(channel);
  let highest = 0;
  for (const lead of currentLeads) {
    if (lead.numericId && lead.numericId > highest) {
      highest = lead.numericId;
    } else {
      const match = lead.id.match(new RegExp(`^${prefix}-(\\d+)$`, 'i'));
      if (match) {
        const num = parseInt(match[1], 10);
        if (!isNaN(num) && num > highest) {
          highest = num;
        }
      }
    }
  }
  const nextNum = highest + 1;
  return {
    numericId: nextNum,
    id: `${prefix}-${nextNum}`,
  };
}

/**
 * Re-sequences all lead IDs and sort orders sequentially with no gaps.
 * e.g., if IG-3 is deleted, subsequent leads become IG-3, IG-4, etc.
 * The format stays: IG-1, IG-2, FB-1, EM-1, etc.
 */
export function resequenceLeadIds(
  leads: ChannelLead[],
  channel: MultiChannelType
): ChannelLead[] {
  const prefix = getChannelPrefix(channel);
  return leads.map((lead, index) => {
    const seq = index + 1;
    const keepManual =
      Boolean(lead.isVoiceTypeOverridden) && isValidWorkspaceVoiceType(lead.voiceType, channel);
    return {
      ...lead,
      numericId: seq,
      id: `${prefix}-${seq}`,
      voiceType: keepManual ? lead.voiceType : getStrictVoiceTypeForId(seq, channel),
      isVoiceTypeOverridden: keepManual,
      sortOrder: index,
    };
  });
}

/**
 * Removes soft-deleted/archived lead IDs from active leads and resequences
 * unlocked leads into sequential available slots while keeping already warmed-up
 * and already sent leads strictly fixed at their exact numericId and ID.
 */
export function removeAndResequenceActiveLeads(
  leads: ChannelLead[],
  idsToRemove: Set<string>,
  channel: MultiChannelType
): ChannelLead[] {
  const remaining = leads
    .filter((l) => !idsToRemove.has(l.id))
    .sort((a, b) => (a.numericId ?? a.sortOrder ?? 0) - (b.numericId ?? b.sortOrder ?? 0));

  const prefix = getChannelPrefix(channel);
  const fixedReservedNums = new Set<number>();
  const fixedLeads: ChannelLead[] = [];
  const movableLeads: ChannelLead[] = [];

  for (const lead of remaining) {
    if (isLeadPositionFixed(lead) && lead.numericId && lead.numericId > 0) {
      fixedReservedNums.add(lead.numericId);
      const keepManual =
        Boolean(lead.isVoiceTypeOverridden) && isValidWorkspaceVoiceType(lead.voiceType, channel);
      fixedLeads.push({
        ...lead,
        voiceType: keepManual ? lead.voiceType : getStrictVoiceTypeForId(lead.numericId, channel),
        isVoiceTypeOverridden: keepManual,
      });
    } else {
      movableLeads.push(lead);
    }
  }

  let nextFreeSeq = 1;
  const assignedMovables: ChannelLead[] = movableLeads.map((lead) => {
    while (fixedReservedNums.has(nextFreeSeq)) {
      nextFreeSeq++;
    }
    const seq = nextFreeSeq;
    nextFreeSeq++;
    const keepManual =
      Boolean(lead.isVoiceTypeOverridden) && isValidWorkspaceVoiceType(lead.voiceType, channel);
    return {
      ...lead,
      numericId: seq,
      id: `${prefix}-${seq}`,
      voiceType: keepManual ? lead.voiceType : getStrictVoiceTypeForId(seq, channel),
      isVoiceTypeOverridden: keepManual,
    };
  });

  const combined = [...fixedLeads, ...assignedMovables].sort(
    (a, b) => (a.numericId ?? 0) - (b.numericId ?? 0)
  );

  return combined.map((lead, idx) => ({
    ...lead,
    sortOrder: idx,
  }));
}

export type LeadLockReason = 'warmed' | 'sent' | null;

/**
 * Determines whether a lead's ID & queue position are locked (fixed).
 * Already warmed-up or already sent/replied/completed leads CANNOT be moved or renumbered.
 */
export function getLeadLockReason(lead: ChannelLead): LeadLockReason {
  if (!lead) return null;

  const normInitial = normalizeToLocalDateStr(lead.initialSentDate);
  const isPastInitialSent = Boolean(normInitial && normInitial < getLocalTodayStr());

  const isSent = Boolean(
    isPastInitialSent ||
      lead.initialSentDate ||
      lead.dmSent ||
      lead.dmSentAt ||
      lead.lastContactDate ||
      lead.isCompleted ||
      lead.completedAt ||
      lead.repliedAt ||
      lead.followup1SentDate ||
      lead.followup2SentDate ||
      lead.followup3SentDate ||
      (lead.followupCount && lead.followupCount > 0) ||
      Boolean(lead.reply_date) ||
      Boolean(lead.permanent_suppression) ||
      (lead.leadStatus && lead.leadStatus !== 'uncontacted')
  );
  if (isSent) return 'sent';

  const isWarmed = Boolean(
    hasSocialWarmupLink(lead) &&
      (lead.isWarmedUp ||
        lead.warmupStatus === 'warmed' ||
        lead.warmedUpAt)
  );
  if (isWarmed) return 'warmed';

  return null;
}

export function isLeadPositionFixed(lead: ChannelLead): boolean {
  return getLeadLockReason(lead) !== null;
}

/**
 * Reorders movable leads via drag-and-drop while keeping already warmed-up
 * and already sent leads strictly fixed at their exact indices and IDs.
 * Updates sequential IDs, sortOrder, strict ID-to-Type assignments, and keeps
 * daily schedule slot dates balanced across movable positions.
 */
export function reorderChannelLeadsWithFixedLocks(
  leads: ChannelLead[],
  activeLeadId: string,
  overLeadId: string,
  channel: MultiChannelType
): {
  reorderedLeads: ChannelLead[];
  movedLead?: ChannelLead;
  oldId?: string;
  newId?: string;
} {
  if (!leads || leads.length === 0 || activeLeadId === overLeadId) {
    return { reorderedLeads: leads };
  }

  const ordered = [...leads].sort(
    (a, b) => (a.numericId ?? a.sortOrder ?? 0) - (b.numericId ?? b.sortOrder ?? 0)
  );

  const activeIndex = ordered.findIndex((l) => l.id === activeLeadId);
  const overIndex = ordered.findIndex((l) => l.id === overLeadId);

  if (activeIndex === -1 || overIndex === -1) {
    return { reorderedLeads: leads };
  }

  // Strictly refuse to move warmed-up or sent leads
  if (isLeadPositionFixed(ordered[activeIndex])) {
    return { reorderedLeads: leads };
  }

  const movableSlotIndices: number[] = [];
  for (let i = 0; i < ordered.length; i++) {
    if (!isLeadPositionFixed(ordered[i])) {
      movableSlotIndices.push(i);
    }
  }

  const fromMovablePos = movableSlotIndices.indexOf(activeIndex);
  if (fromMovablePos === -1) {
    return { reorderedLeads: leads };
  }

  let toMovablePos = movableSlotIndices.indexOf(overIndex);
  if (toMovablePos === -1) {
    if (overIndex < activeIndex) {
      toMovablePos = movableSlotIndices.findIndex((slotIdx) => slotIdx >= overIndex);
    } else {
      for (let m = movableSlotIndices.length - 1; m >= 0; m--) {
        if (movableSlotIndices[m] <= overIndex) {
          toMovablePos = m;
          break;
        }
      }
    }
  }

  if (toMovablePos === -1 || toMovablePos === fromMovablePos) {
    return { reorderedLeads: leads };
  }

  const movableSlotDates = movableSlotIndices.map((idx) => ordered[idx].scheduledDate);
  const movableLeads = movableSlotIndices.map((idx) => ordered[idx]);

  const [dragged] = movableLeads.splice(fromMovablePos, 1);
  movableLeads.splice(toMovablePos, 0, dragged);

  const merged = [...ordered];
  movableSlotIndices.forEach((slotIdx, mIdx) => {
    merged[slotIdx] = {
      ...movableLeads[mIdx],
      scheduledDate: movableSlotDates[mIdx],
    };
  });

  const prefix = getChannelPrefix(channel);
  let movedLead: ChannelLead | undefined;
  let newId: string | undefined;

  const fixedNums = new Set<number>();
  for (const l of merged) {
    if (isLeadPositionFixed(l) && l.numericId && l.numericId > 0) {
      fixedNums.add(l.numericId);
    }
  }

  let nextMovableNum = 1;
  const reorderedLeads = merged.map((lead, idx) => {
    const keepManual =
      Boolean(lead.isVoiceTypeOverridden) && isValidWorkspaceVoiceType(lead.voiceType, channel);
    if (isLeadPositionFixed(lead)) {
      const fixedSeq = lead.numericId && lead.numericId > 0 ? lead.numericId : idx + 1;
      return {
        ...lead,
        numericId: fixedSeq,
        id: `${prefix}-${fixedSeq}`,
        voiceType: keepManual ? lead.voiceType : getStrictVoiceTypeForId(fixedSeq, channel),
        isVoiceTypeOverridden: keepManual,
        sortOrder: idx,
      };
    }

    while (fixedNums.has(nextMovableNum)) {
      nextMovableNum++;
    }
    const seq = nextMovableNum;
    nextMovableNum++;
    const computedId = `${prefix}-${seq}`;

    const updated: ChannelLead = {
      ...lead,
      numericId: seq,
      id: computedId,
      sortOrder: idx,
      voiceType: keepManual ? lead.voiceType : getStrictVoiceTypeForId(seq, channel),
      isVoiceTypeOverridden: keepManual,
    };

    if (lead.id === activeLeadId) {
      movedLead = updated;
      newId = computedId;
    }

    return updated;
  });

  return {
    reorderedLeads,
    movedLead,
    oldId: activeLeadId,
    newId,
  };
}

/**
 * Moves an unlocked lead directly to a target numeric ID (e.g. moving #100 -> #3 shifts #3 -> #4, #4 -> #5, ...)
 * while keeping already warmed-up and already sent leads strictly fixed at their exact indices and IDs.
 */
export function moveChannelLeadToNumericId(
  leads: ChannelLead[],
  activeLeadId: string,
  targetNumericId: number,
  channel: MultiChannelType
): {
  reorderedLeads: ChannelLead[];
  movedLead?: ChannelLead;
  oldId?: string;
  newId?: string;
  requestedId?: string;
  adjustedForLock?: boolean;
} {
  if (!leads || leads.length === 0 || !Number.isFinite(targetNumericId)) {
    return { reorderedLeads: leads };
  }

  const normalizedTarget = Math.max(1, Math.floor(targetNumericId));
  const prefix = getChannelPrefix(channel);
  const requestedId = `${prefix}-${normalizedTarget}`;

  const ordered = [...leads].sort(
    (a, b) => (a.numericId ?? a.sortOrder ?? 0) - (b.numericId ?? b.sortOrder ?? 0)
  );

  const activeIndex = ordered.findIndex((l) => l.id === activeLeadId);
  if (activeIndex === -1 || isLeadPositionFixed(ordered[activeIndex])) {
    return { reorderedLeads: leads };
  }

  const movableSlotIndices: number[] = [];
  const fixedNums = new Set<number>();
  for (let i = 0; i < ordered.length; i++) {
    if (isLeadPositionFixed(ordered[i])) {
      const fixedSeq = ordered[i].numericId && ordered[i].numericId! > 0 ? ordered[i].numericId! : i + 1;
      fixedNums.add(fixedSeq);
    } else {
      movableSlotIndices.push(i);
    }
  }

  const fromMovablePos = movableSlotIndices.indexOf(activeIndex);
  if (fromMovablePos === -1 || movableSlotIndices.length <= 1) {
    return { reorderedLeads: leads };
  }

  // Compute the sequential free numeric IDs assigned to each movable slot
  const slotFreeNums: number[] = [];
  let nextFree = 1;
  for (let m = 0; m < movableSlotIndices.length; m++) {
    while (fixedNums.has(nextFree)) {
      nextFree++;
    }
    slotFreeNums.push(nextFree);
    nextFree++;
  }

  let toMovablePos = slotFreeNums.indexOf(normalizedTarget);
  const adjustedForLock = fixedNums.has(normalizedTarget);
  if (toMovablePos === -1) {
    const firstAtOrAfter = slotFreeNums.findIndex((num) => num >= normalizedTarget);
    toMovablePos = firstAtOrAfter !== -1 ? firstAtOrAfter : slotFreeNums.length - 1;
  }

  if (toMovablePos === fromMovablePos) {
    return { reorderedLeads: leads };
  }

  const movableSlotDates = movableSlotIndices.map((idx) => ordered[idx].scheduledDate);
  const movableLeads = movableSlotIndices.map((idx) => ordered[idx]);

  const [movedItem] = movableLeads.splice(fromMovablePos, 1);
  movableLeads.splice(toMovablePos, 0, movedItem);

  const merged = [...ordered];
  movableSlotIndices.forEach((slotIdx, mIdx) => {
    merged[slotIdx] = {
      ...movableLeads[mIdx],
      scheduledDate: movableSlotDates[mIdx],
    };
  });

  let movedLead: ChannelLead | undefined;
  let newId: string | undefined;
  let nextMovableNum = 1;

  const reorderedLeads = merged.map((lead, idx) => {
    const keepManual =
      Boolean(lead.isVoiceTypeOverridden) && isValidWorkspaceVoiceType(lead.voiceType, channel);
    if (isLeadPositionFixed(lead)) {
      const fixedSeq = lead.numericId && lead.numericId > 0 ? lead.numericId : idx + 1;
      return {
        ...lead,
        numericId: fixedSeq,
        id: `${prefix}-${fixedSeq}`,
        voiceType: keepManual ? lead.voiceType : getStrictVoiceTypeForId(fixedSeq, channel),
        isVoiceTypeOverridden: keepManual,
        sortOrder: idx,
      };
    }

    while (fixedNums.has(nextMovableNum)) {
      nextMovableNum++;
    }
    const seq = nextMovableNum;
    nextMovableNum++;
    const computedId = `${prefix}-${seq}`;

    const updated: ChannelLead = {
      ...lead,
      numericId: seq,
      id: computedId,
      sortOrder: idx,
      voiceType: keepManual ? lead.voiceType : getStrictVoiceTypeForId(seq, channel),
      isVoiceTypeOverridden: keepManual,
    };

    if (lead.id === activeLeadId) {
      movedLead = updated;
      newId = computedId;
    }

    return updated;
  });

  return {
    reorderedLeads,
    movedLead,
    oldId: activeLeadId,
    newId,
    requestedId,
    adjustedForLock,
  };
}

/**
 * Generates the exact DeepSeek outreach strategy prompt for Ridge Creative Web Studio,
 * wrapping the pasted Gemini lead analysis directly without automatic alteration.
 */
export function generateLeadPrompt(
  lead: ChannelLead,
  _channel?: MultiChannelType
): string {
  const restaurantName = lead?.name?.trim() || '[Restaurant Name]';
  const pastedAnalysis = (lead?.leadAnalysis || '').trim() || '[MY PASTED ANALYSIS GOES HERE]';

  return `Act as an elite B2B cold outreach strategist for Ridge Creative Web Studio.

I will provide you with a detailed lead analysis. Your goal is to generate a complete 3-message outreach sequence (Initial DM, 3-Day Follow-Up, 7-Day Breakup) based on that analysis.

THE STRATEGY RULES:
1. Initial DM (Under 75 words): Start with "Hey ${restaurantName} team,". Include the brand compliment from the analysis. Pivot to the core revenue leak and quantify the loss. Mention the custom mockup. End with "Mind if I send the live link?"
2. 3-Day Follow-Up (Under 60 words): Mention the screenshot. Add a quick case study. Include a chart emoji. CTA: "Want me to send the live link?"
3. 7-Day Breakup (Under 60 words): Acknowledge they are busy. Close the file. CTA: "Reply Yes, Later, or No."

Lead Analysis:
${pastedAnalysis}`;
}


/**
 * Extracts a suggested business name from a URL or handle.
 */
export function extractSuggestedName(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return 'New Prospect';

  // Handle email
  if (trimmed.includes('@') && !trimmed.includes('/')) {
    const parts = trimmed.split('@');
    const localPart = parts[0].replace(/[._-]+/g, ' ');
    return localPart
      .split(' ')
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
      .join(' ') || 'Prospect';
  }

  // Handle URL
  let pathOnly = trimmed
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/^(instagram\.com|facebook\.com|fb\.com)\//i, '')
    .replace(/\/+$/, '')
    .split(/[?#]/)[0];

  const segments = pathOnly.split('/').filter(Boolean);
  const candidate = segments[segments.length - 1] || pathOnly;

  const cleaned = candidate
    .replace(/[^a-zA-Z0-9_\-\s]/g, '')
    .replace(/[._\-]+/g, ' ')
    .trim();

  if (cleaned.length >= 2) {
    const formatted = cleaned
      .split(' ')
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
      .join(' ');

    if (
      formatted.toLowerCase() === 'profile php' ||
      formatted.toLowerCase() === 'profile' ||
      /^[0-9\s]+$/.test(formatted)
    ) {
      return 'New Prospect';
    }
    return formatted;
  }

  return 'New Prospect';
}

/**
 * Normalizes URLs and handles for duplicate comparison.
 * - Strips protocol (https://, http://) and mailto:
 * - Normalizes subdomains (web., m., mobile., touch., l., lm., www.) to canonical domain
 * - CRITICAL FIX FOR FACEBOOK: If a URL contains "facebook.com/profile.php?id=", it DOES NOT strip the `id` parameter.
 *   Only strips tracking parameters like `&sk=about`, `&mibextid=...`, `&rdc=1`, `&_rdc=...`, etc.
 *   Ensures that `profile.php?id=100094275802002` and `profile.php?id=61586199793829` are recognized as distinct unique links.
 * - For other links, strips all query params and hash fragments
 * - Strips trailing slashes
 * - Normalizes handles (@handle) to domain paths
 */
export function normalizeUrlForDuplicateCheck(
  rawInput: string,
  channel?: MultiChannelType
): string {
  if (!rawInput || typeof rawInput !== 'string') return '';
  let str = rawInput.trim();
  if (!str) return '';

  // Lowercase for comparison
  str = str.toLowerCase();

  // Strip mailto:
  str = str.replace(/^mailto:/i, '');

  // Strip protocol
  str = str.replace(/^https?:\/\//i, '');

  // Normalize common Facebook & Instagram subdomains (web., m., mobile., touch., l., lm., www., etc.)
  str = str.replace(/^(?:[a-z0-9_-]+\.)*(?:facebook\.com|fb\.com|fb\.me)(?:\/|$)/i, 'facebook.com/');
  str = str.replace(/^(?:[a-z0-9_-]+\.)*(?:instagram\.com|instagr\.am)(?:\/|$)/i, 'instagram.com/');
  str = str.replace(/^(?:www\.|m\.|mobile\.|web\.)/i, '');

  // If in Facebook channel and starts with profile.php directly
  if ((channel === 'facebook' || str.startsWith('profile.php')) && !str.startsWith('facebook.com/')) {
    str = `facebook.com/${str}`;
  }

  // Handle Facebook profile links with ?id=... (CRITICAL FIX)
  // Ensures profile.php?id=100094275802002 and profile.php?id=61586199793829 are recognized as distinct unique links
  // while stripping tracking parameters (&sk=about, &mibextid=..., &rdc=1, &_rdc=1, etc.)
  if (
    str.includes('facebook.com/profile.php') ||
    str.includes('/profile.php') ||
    (channel === 'facebook' && str.includes('profile.php'))
  ) {
    const idMatch = str.match(/[?&]id=([0-9a-zA-Z._-]+)/i);
    if (idMatch && idMatch[1]) {
      return `facebook.com/profile.php?id=${idMatch[1]}`;
    }
  }

  // Instagram links: extract exact handle (stripping ?fbclid=..., /reels/, etc.)
  const igHandle = extractInstagramHandle(rawInput);
  if (igHandle) {
    return `instagram.com/${igHandle}`;
  }

  // Strip query parameters and hash fragments for other links
  str = str.split('?')[0].split('#')[0];

  // Strip trailing slashes
  str = str.replace(/\/+$/, '');

  // Channel-specific handle/domain normalization
  if (channel === 'instagram' || str.includes('instagram.com') || str.includes('instagr.am')) {
    if (str.startsWith('@')) {
      str = `instagram.com/${str.slice(1)}`;
    } else if (!str.includes('.') && !str.includes('/')) {
      str = `instagram.com/${str}`;
    } else {
      str = str.replace(/^instagr\.am\//i, 'instagram.com/');
    }
  } else if (channel === 'facebook' || str.includes('facebook.com') || str.includes('fb.com') || str.includes('fb.me')) {
    str = str
      .replace(/^fb\.com\//i, 'facebook.com/')
      .replace(/^fb\.me\//i, 'facebook.com/');
    if (str.startsWith('@')) {
      str = `facebook.com/${str.slice(1)}`;
    }
  }

  // Final trim of any remaining trailing slashes
  str = str.replace(/\/+$/, '');

  return str;
}

/**
 * Checks whether two link inputs represent the exact same lead / profile,
 * ignoring differences in protocol (http/https), www., subdomains, trailing slashes, or query params.
 */
export function areLinksEquivalent(linkA: string, linkB: string): boolean {
  if (!linkA || !linkB) return false;
  const trimmedA = linkA.trim();
  const trimmedB = linkB.trim();
  if (!trimmedA || !trimmedB) return false;

  // 1. Clean Email equality (case-insensitive, ignores mailto:/scraper prefixes)
  const emailA = extractCleanEmail(trimmedA);
  const emailB = extractCleanEmail(trimmedB);
  if (emailA || emailB) {
    return Boolean(emailA && emailB && emailA === emailB);
  }

  // 2. Canonical Facebook equality (preserves profile.php?id=... uniquely)
  const fbA = extractCanonicalFacebookKey(trimmedA);
  const fbB = extractCanonicalFacebookKey(trimmedB);
  if (fbA && fbB) {
    return fbA === fbB;
  }

  // 3. Instagram handle equality
  const igA = extractInstagramHandle(trimmedA);
  const igB = extractInstagramHandle(trimmedB);
  if (igA && igB) {
    return igA === igB;
  }

  // Never equate two different explicit social platforms (e.g. facebook.com/foo vs instagram.com/foo)
  if ((fbA && igB) || (igA && fbB)) {
    return false;
  }

  // Guard against bare platform domains (e.g. "facebook.com" vs "facebook.com")
  if (isBarePlatformDomain(trimmedA) || isBarePlatformDomain(trimmedB)) {
    return false;
  }

  // 4. Primary URL canonical equality (websites, Maps, etc.)
  const urlA = extractCanonicalPrimaryLinkKey(trimmedA);
  const urlB = extractCanonicalPrimaryLinkKey(trimmedB);
  if (urlA && urlB) {
    return urlA === urlB;
  }

  const normA = normalizeUrlForDuplicateCheck(trimmedA);
  const normB = normalizeUrlForDuplicateCheck(trimmedB);
  if (!normA || !normB) return false;
  if (isBarePlatformDomain(normA) || isBarePlatformDomain(normB)) return false;
  if (normA === normB) return true;

  // Only compare bare handle/username when one side has NO domain/slash (e.g. "@bistro" vs "instagram.com/bistro")
  const isBareHandleA = !trimmedA.includes('/') && (!trimmedA.includes('.') || trimmedA.startsWith('@'));
  const isBareHandleB = !trimmedB.includes('/') && (!trimmedB.includes('.') || trimmedB.startsWith('@'));
  if (isBareHandleA !== isBareHandleB) {
    const cleanA = normA.replace(/^(?:facebook\.com|instagram\.com)\//, '').replace(/^@/, '');
    const cleanB = normB.replace(/^(?:facebook\.com|instagram\.com)\//, '').replace(/^@/, '');
    if (cleanA && cleanB && cleanA === cleanB) {
      return true;
    }
  }

  return false;
}

/**
 * Searches an array of leads to find any that match the given link/email/handle
 * across primary fields and rawDetails metadata.
 */
export function findDuplicateLead(
  newLink: string,
  existingLeads: ChannelLead[]
): ChannelLead | undefined {
  if (!newLink || !Array.isArray(existingLeads)) return undefined;
  return existingLeads.find((l) => {
    const rd = l.rawDetails;
    const candidates = [
      l.link,
      l.platformLink,
      l.facebook,
      l.instagram,
      l.email,
      rd?.facebook,
      rd?.Facebook,
      rd?.facebookUrl,
      rd?.facebook_url,
      rd?.fb,
      rd?.socialLinks?.facebook,
      rd?.instagram,
      rd?.Instagram,
      rd?.instagramUrl,
      rd?.instagram_url,
      rd?.instagramHandle,
      rd?.socialLinks?.instagram,
      rd?.email,
      rd?.Email,
      rd?.emailAddress,
      rd?.contactEmail,
      rd?.socialLinks?.email,
      rd?.profileLink,
      rd?.link,
      rd?.platformLink,
      rd?.website,
    ];
    return candidates.some((val) => typeof val === 'string' && val.trim() && areLinksEquivalent(newLink, val));
  });
}

export interface ChannelDuplicateMatchReason {
  kind: DuplicateMatchKind;
  label: string;
}

export interface ChannelDuplicateGroup {
  key: string;
  displayName: string;
  reasons: ChannelDuplicateMatchReason[];
  leads: ChannelLead[];
  recommendedKeepId: string;
  hasLinkMatch: boolean;
  hasNameMatch: boolean;
}

function scoreChannelLeadForKeep(lead: ChannelLead): number {
  let score = 0;
  // Sent / outreach progress ALWAYS wins (never discard sent history)
  if (lead.initialSentDate) score += 10000;
  if (lead.followup1SentDate || lead.followup1Date) score += 3000;
  if (lead.followup2SentDate || lead.followup2Date) score += 3000;
  if (lead.followup3SentDate || lead.followup3Date) score += 3000;
  if (lead.repliedAt || lead.reply_date || lead.repliedSendIt || lead.status === 'replied') {
    score += 5000;
  }
  if (lead.isWarmedUp || lead.warmupStatus === 'warmed') score += 1000;
  if (lead.isSequenceConfigured) score += 500;
  if (lead.initialDM?.trim()) score += 250;
  if (lead.followupDM_Day4?.trim()) score += 100;
  if (lead.followupDM_Day8?.trim()) score += 100;
  if (lead.breakupDM_Day14?.trim()) score += 100;
  if (lead.prompt?.trim() || lead.leadAnalysis?.trim()) score += 200;
  if (Array.isArray(lead.evidenceImages) && lead.evidenceImages.length > 0) {
    score += lead.evidenceImages.length * 120;
  }
  if (lead.facebook?.trim()) score += 40;
  if (lead.email?.trim()) score += 40;
  if (lead.instagram?.trim()) score += 40;
  if (lead.city?.trim()) score += 20;
  // Tie-break: keep the earlier numeric ID
  const num = Number.isFinite(lead.numericId) ? lead.numericId : 999999;
  score -= Math.min(num, 9999) * 0.001;
  return score;
}

/**
 * Scans all active leads in a workspace (Combined Outreach or Instagram) and groups
 * duplicates together by Facebook link, Email, Instagram handle, primary URL, or exact
 * non-generic Business Name (with Union-Find for transitive duplicate clusters).
 */
export function findChannelDuplicateGroups(leads: ChannelLead[]): ChannelDuplicateGroup[] {
  if (!Array.isArray(leads) || leads.length < 2) return [];

  const n = leads.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    let cur = x;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }
    return cur;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const pairReasons = new Map<string, ChannelDuplicateMatchReason[]>();
  const addReason = (root: number, reason: ChannelDuplicateMatchReason) => {
    const existing = pairReasons.get(String(root)) || [];
    if (!existing.some((r) => r.kind === reason.kind && r.label === reason.label)) {
      existing.push(reason);
      pairReasons.set(String(root), existing);
    }
  };

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const detail = getDuplicateMatchDetail(leads[i], leads[j]);
      if (detail.matched && detail.kind && detail.label) {
        const ra = find(i);
        const rb = find(j);
        union(i, j);
        const newRoot = find(i);
        // Merge previously accumulated reasons from old roots
        if (ra !== newRoot) {
          const old = pairReasons.get(String(ra));
          if (old) old.forEach((r) => addReason(newRoot, r));
        }
        if (rb !== newRoot) {
          const old = pairReasons.get(String(rb));
          if (old) old.forEach((r) => addReason(newRoot, r));
        }
        addReason(newRoot, { kind: detail.kind, label: detail.label });
      }
    }
  }

  const buckets = new Map<number, ChannelLead[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const list = buckets.get(r) || [];
    list.push(leads[i]);
    buckets.set(r, list);
  }

  const groups: ChannelDuplicateGroup[] = [];
  buckets.forEach((groupLeads, root) => {
    if (groupLeads.length < 2) return;
    const sorted = [...groupLeads].sort(
      (a, b) => scoreChannelLeadForKeep(b) - scoreChannelLeadForKeep(a)
    );
    const reasons = pairReasons.get(String(root)) || [];
    const hasLinkMatch = reasons.some(
      (r) => r.kind === 'facebook' || r.kind === 'email' || r.kind === 'instagram' || r.kind === 'link'
    );
    const hasNameMatch = reasons.some((r) => r.kind === 'name' || r.kind === 'name_city');

    groups.push({
      key: sorted.map((l) => l.id).sort().join('|'),
      displayName: sorted[0].name || 'Unnamed Prospect',
      reasons,
      leads: sorted,
      recommendedKeepId: sorted[0].id,
      hasLinkMatch,
      hasNameMatch,
    });
  });

  // Sort link-matched groups first, then by group size descending, then by name
  groups.sort((a, b) => {
    if (a.hasLinkMatch !== b.hasLinkMatch) return a.hasLinkMatch ? -1 : 1;
    if (b.leads.length !== a.leads.length) return b.leads.length - a.leads.length;
    return a.displayName.localeCompare(b.displayName);
  });

  return groups;
}

/**
 * Safely merges missing metadata (contact links, city, prompt, sequence steps,
 * evidenceImages) from duplicate copies into the kept lead WITHOUT resetting sent dates.
 */
export function mergeChannelDuplicateIntoKept(
  kept: ChannelLead,
  extras: ChannelLead[]
): ChannelLead {
  const merged: ChannelLead = { ...kept };
  const existingEvIds = new Set(
    (Array.isArray(kept.evidenceImages) ? kept.evidenceImages : [])
      .map((img) => img?.id)
      .filter(Boolean)
  );
  const mergedEvidence = Array.isArray(kept.evidenceImages) ? [...kept.evidenceImages] : [];

  for (const extra of extras) {
    if (!merged.facebook && extra.facebook) merged.facebook = extra.facebook;
    if (!merged.email && extra.email) merged.email = extra.email;
    if (!merged.instagram && extra.instagram) merged.instagram = extra.instagram;
    if (!merged.city && extra.city) merged.city = extra.city;
    if (!merged.verifiedPricePair && extra.verifiedPricePair) {
      merged.verifiedPricePair = extra.verifiedPricePair;
    }
    if (!merged.prompt?.trim() && extra.prompt?.trim()) merged.prompt = extra.prompt;
    if (!merged.leadAnalysis?.trim() && extra.leadAnalysis?.trim()) {
      merged.leadAnalysis = extra.leadAnalysis;
    }
    if (!merged.notes?.trim() && extra.notes?.trim()) merged.notes = extra.notes;
    if (!merged.d0_subject?.trim() && extra.d0_subject?.trim()) merged.d0_subject = extra.d0_subject;
    if (!merged.d0_specific_fact?.trim() && extra.d0_specific_fact?.trim()) {
      merged.d0_specific_fact = extra.d0_specific_fact;
    }
    if (!merged.initialDM?.trim() && extra.initialDM?.trim()) merged.initialDM = extra.initialDM;
    if (!merged.customPitch?.trim() && extra.customPitch?.trim()) {
      merged.customPitch = extra.customPitch;
    }
    if (!merged.stagedDmMiniPitch?.trim() && extra.stagedDmMiniPitch?.trim()) {
      merged.stagedDmMiniPitch = extra.stagedDmMiniPitch;
    }
    if (!merged.followupDM_Day4?.trim() && extra.followupDM_Day4?.trim()) {
      merged.followupDM_Day4 = extra.followupDM_Day4;
    }
    if (!merged.followupDM_Day7?.trim() && extra.followupDM_Day7?.trim()) {
      merged.followupDM_Day7 = extra.followupDM_Day7;
    }
    if (!merged.followup3DM?.trim() && extra.followup3DM?.trim()) {
      merged.followup3DM = extra.followup3DM;
    }
    if (!merged.followupDM_Day8?.trim() && extra.followupDM_Day8?.trim()) {
      merged.followupDM_Day8 = extra.followupDM_Day8;
    }
    if (!merged.followupDM_Day14?.trim() && extra.followupDM_Day14?.trim()) {
      merged.followupDM_Day14 = extra.followupDM_Day14;
    }
    if (!merged.followup7DM?.trim() && extra.followup7DM?.trim()) {
      merged.followup7DM = extra.followup7DM;
    }
    if (!merged.breakupDM_Day14?.trim() && extra.breakupDM_Day14?.trim()) {
      merged.breakupDM_Day14 = extra.breakupDM_Day14;
    }
    if (!merged.breakupDM_Day30?.trim() && extra.breakupDM_Day30?.trim()) {
      merged.breakupDM_Day30 = extra.breakupDM_Day30;
    }
    if (!merged.rawDetails && extra.rawDetails) {
      merged.rawDetails = extra.rawDetails;
    }

    if (Array.isArray(extra.evidenceImages)) {
      for (const img of extra.evidenceImages) {
        if (img && img.id && !existingEvIds.has(img.id)) {
          existingEvIds.add(img.id);
          mergedEvidence.push(img);
        }
      }
    }
  }

  if (mergedEvidence.length > 0) {
    merged.evidenceImages = mergedEvidence;
  }

  return merged;
}

/**
 * Formats a lead's createdAt or added timestamp into a clean date string.
 * Uses local calendar parsing to avoid timezone day-shift bugs.
 */
export function formatAddedDate(rawDate?: string | null): string {
  if (!rawDate) return 'an earlier date';
  const str = String(rawDate).trim();
  if (!str) return 'an earlier date';

  // If ISO string like 2026-10-24T... or YYYY-MM-DD
  const ymdMatch = str.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (ymdMatch) {
    const y = parseInt(ymdMatch[1], 10);
    const m = parseInt(ymdMatch[2], 10) - 1;
    const d = parseInt(ymdMatch[3], 10);
    const dateObj = new Date(y, m, d);
    if (!isNaN(dateObj.getTime())) {
      return dateObj.toLocaleDateString();
    }
  }

  try {
    const parsed = new Date(str);
    if (!isNaN(parsed.getTime())) {
      return parsed.toLocaleDateString();
    }
  } catch {}

  return str.split('T')[0] || str;
}

export interface ChannelValidationResult {
  isValid: boolean;
  detectedChannel?: MultiChannelType;
  errorMessage?: string;
}

const IG_DOMAIN_REGEX = /(?:^|https?:\/\/)(?:[a-z0-9-]+\.)*(?:instagram\.com|instagr\.am)(?:\/|$|\?|#)/i;
const FB_DOMAIN_REGEX = /(?:^|https?:\/\/)(?:[a-z0-9-]+\.)*(?:facebook\.com|fb\.com|fb\.me)(?:\/|$|\?|#)/i;

function isInstagramDomain(input: string): boolean {
  const s = input.trim();
  if (!s || extractCleanEmail(s) || /^mailto:/i.test(s)) return false;
  return IG_DOMAIN_REGEX.test(s) || s.startsWith('@');
}

function isFacebookDomain(input: string): boolean {
  const s = input.trim();
  if (!s || extractCleanEmail(s) || /^mailto:/i.test(s)) return false;
  return FB_DOMAIN_REGEX.test(s);
}

/**
 * Detects if a raw input is an Instagram handle/link, Facebook link, or Email.
 */
export function detectLinkChannel(input: string): MultiChannelType | 'other' {
  const clean = input.trim().toLowerCase();

  // 1. Check Email first if it's a valid email/mailto (prevents domains like @myfb.com from matching fb.com)
  const strippedMailto = clean.replace(/^mailto:/i, '');
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(strippedMailto) || extractCleanEmail(clean)) {
    return 'email';
  }

  // 2. Check Instagram
  if (isInstagramDomain(clean)) {
    return 'instagram';
  }

  // 3. Check Facebook
  if (isFacebookDomain(clean)) {
    return 'facebook';
  }

  return 'other';
}

/**
 * Validates a lead link or handle strictly against the active workspace channel.
 * Returns failure with custom error message and target channel recommendation.
 */
export function validateChannelLink(
  rawInput: string,
  channel: MultiChannelType
): ChannelValidationResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      isValid: false,
      errorMessage: 'Please enter a valid link, handle, or email.',
    };
  }

  const detected = detectLinkChannel(trimmed);

  if (channel === 'combined') {
    if (detected === 'instagram') {
      return {
        isValid: false,
        detectedChannel: 'instagram',
        errorMessage: 'Error: This is an Instagram link. Please switch to the Instagram workspace.',
      };
    }
    return { isValid: true };
  }

  if (channel === 'email') {
    if (detected === 'instagram') {
      return {
        isValid: false,
        detectedChannel: 'instagram',
        errorMessage: 'Error: This is an Instagram link. Please switch to the Instagram workspace.',
      };
    }
    if (detected === 'facebook') {
      return {
        isValid: false,
        detectedChannel: 'facebook',
        errorMessage: 'Error: This is a Facebook link. Please switch to the Facebook workspace.',
      };
    }
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const cleanEmail = trimmed.replace(/^mailto:/i, '').trim();
    if (!emailRegex.test(cleanEmail)) {
      return {
        isValid: false,
        errorMessage: 'Error: This is not an email address. Please enter a valid email address (e.g. contact@business.com).',
      };
    }
    return { isValid: true };
  }

  if (channel === 'instagram') {
    if (detected === 'facebook') {
      return {
        isValid: false,
        detectedChannel: 'facebook',
        errorMessage: 'Error: This is a Facebook link. Please switch to the Facebook workspace.',
      };
    }
    if (detected === 'email') {
      return {
        isValid: false,
        detectedChannel: 'email',
        errorMessage: 'Error: This is an email address. Please switch to the Email workspace.',
      };
    }
    const lower = trimmed.toLowerCase();
    const isInsta = lower.includes('instagram.com') || lower.includes('instagr.am') || lower.startsWith('@');
    if (!isInsta) {
      return {
        isValid: false,
        errorMessage: "Error: This is not an Instagram link or handle. Please enter a link containing 'instagram.com' or starting with '@'.",
      };
    }
    return { isValid: true };
  }

  if (channel === 'facebook') {
    if (detected === 'instagram') {
      return {
        isValid: false,
        detectedChannel: 'instagram',
        errorMessage: 'Error: This is an Instagram link. Please switch to the Instagram workspace.',
      };
    }
    if (detected === 'email') {
      return {
        isValid: false,
        detectedChannel: 'email',
        errorMessage: 'Error: This is an email address. Please switch to the Email workspace.',
      };
    }
    const lower = trimmed.toLowerCase();
    const isFb = lower.includes('facebook.com') || lower.includes('fb.com') || lower.includes('fb.me');
    if (!isFb) {
      return {
        isValid: false,
        errorMessage: "Error: This is not a Facebook link. Please enter a link containing 'facebook.com'.",
      };
    }
    return { isValid: true };
  }

  return { isValid: true };
}


export interface SequenceStepExport {
  dayNumber: 0 | 4 | 8 | 14;
  shortLabel: string;
  label: string;
  message: string;
  sent: boolean;
  sentDate?: string | null;
}

function formatMarkdownBlockquote(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => (line.trim().length > 0 ? `> ${line}` : '>'))
    .join('\n');
}

export function getLeadPromptText(lead: ChannelLead): string {
  return (
    lead.prompt ||
    lead.leadAnalysis ||
    (lead.customPitch && lead.customPitch !== lead.initialDM ? lead.customPitch : '') ||
    ''
  ).trim();
}

export function getLeadExportMetadata(
  lead: ChannelLead,
  channelOverride?: MultiChannelType
): {
  system: 'legacy' | 'new';
  channel: 'email' | 'instagram';
  d0Date: string;
  screenshotOn: 'D0' | 'D8' | 'none';
} {
  const d0Date = getLeadDay0Date(lead) || 'none';
  const system: 'legacy' | 'new' = resolveLeadSystemVersion(lead);
  const effectiveChannel = channelOverride || lead.channel;
  const isIg = effectiveChannel === 'instagram' || Boolean(getLeadInstagram(lead));
  const channel: 'email' | 'instagram' = isIg ? 'instagram' : 'email';
  const screenshotOn: 'D0' | 'D8' | 'none' =
    channel === 'instagram' ? 'none' : system === 'new' ? 'D0' : 'D8';
  return { system, channel, d0Date, screenshotOn };
}

export function formatLeadExportHeader(
  lead: ChannelLead,
  channelOverride?: MultiChannelType
): string {
  const { system, channel, d0Date, screenshotOn } = getLeadExportMetadata(lead, channelOverride);
  return `System: ${system} | Channel: ${channel} | D0: ${d0Date} | Screenshot on: ${screenshotOn}`;
}

export function getLeadSequenceSteps(
  lead: ChannelLead,
  channelOverride?: MultiChannelType
): SequenceStepExport[] {
  const followupCount = typeof lead.followupCount === 'number' ? lead.followupCount : 0;
  const { channel } = getLeadExportMetadata(lead, channelOverride);

  const step1Sent = Boolean(
    lead.initialSentDate ||
      lead.dmSent ||
      lead.dmSentAt ||
      lead.followup1SentDate ||
      lead.followup2SentDate ||
      lead.followup3SentDate ||
      followupCount >= 1
  );

  const day0Step: SequenceStepExport = {
    dayNumber: 0,
    shortLabel: 'Day 0',
    label: channel === 'instagram' ? 'Day 0 — Initial DM (Single-Touch)' : 'Day 0 — Initial Outreach Pitch',
    message: (lead.initialDM || lead.customPitch || lead.stagedDmMiniPitch || '').trim(),
    sent: step1Sent,
    sentDate: toCleanDateStr(lead.initialSentDate) || toCleanDateStr(lead.dmSentAt),
  };

  const step2Msg = (lead.followupDM_Day4 || lead.followupDM_Day7 || lead.followup3DM || '').trim();
  const step3Msg = (lead.followupDM_Day8 || lead.followupDM_Day14 || lead.followup7DM || '').trim();
  const step4Msg = (lead.breakupDM_Day14 || lead.breakupDM_Day30 || '').trim();

  const step2Sent = Boolean(
    lead.followup1SentDate ||
      lead.followup2SentDate ||
      lead.followup3SentDate ||
      followupCount >= 1
  );
  const step3Sent = Boolean(
    lead.followup2SentDate || lead.followup3SentDate || followupCount >= 2
  );
  const step4Sent = Boolean(lead.followup3SentDate || followupCount >= 3);

  if (channel === 'instagram') {
    const steps: SequenceStepExport[] = [day0Step];
    if (step2Msg || step2Sent) {
      steps.push({
        dayNumber: 4,
        shortLabel: 'Day 4',
        label: 'Day 4 — Historical Follow-Up Record',
        message: step2Msg,
        sent: step2Sent,
        sentDate: toCleanDateStr(lead.followup1SentDate),
      });
    }
    if (step3Msg || step3Sent) {
      steps.push({
        dayNumber: 8,
        shortLabel: 'Day 8',
        label: 'Day 8 — Historical Follow-Up Record',
        message: step3Msg,
        sent: step3Sent,
        sentDate: toCleanDateStr(lead.followup2SentDate),
      });
    }
    if (step4Msg || step4Sent) {
      steps.push({
        dayNumber: 14,
        shortLabel: 'Day 14',
        label: 'Day 14 — Historical Breakup Record',
        message: step4Msg,
        sent: step4Sent,
        sentDate: toCleanDateStr(lead.followup3SentDate),
      });
    }
    return steps;
  }

  return [
    day0Step,
    {
      dayNumber: 4,
      shortLabel: 'Day 4',
      label: 'Day 4 — Follow-Up (Value Check-In)',
      message: step2Msg,
      sent: step2Sent,
      sentDate: toCleanDateStr(lead.followup1SentDate),
    },
    {
      dayNumber: 8,
      shortLabel: 'Day 8',
      label: 'Day 8 — Follow-Up (Social Proof / Case Study)',
      message: step3Msg,
      sent: step3Sent,
      sentDate: toCleanDateStr(lead.followup2SentDate),
    },
    {
      dayNumber: 14,
      shortLabel: 'Day 14',
      label: 'Day 14 — Breakup (Final Nudge / 60s Loom)',
      message: step4Msg,
      sent: step4Sent,
      sentDate: toCleanDateStr(lead.followup3SentDate),
    },
  ];
}

export function buildLeadMarkdownFileName(lead: ChannelLead): string {
  const safeId = String(lead.id || 'lead')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_');
  const safeName = String(lead.name || 'unnamed')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return `${safeId}${safeName ? `_${safeName}` : ''}.md`;
}

/**
 * Generates a standalone Markdown file for a single lead containing
 * the System/Channel/Screenshot header, Prompt, and Day 0 (IG) or 4-step (Email) sequence pitch.
 */
export function generateSingleLeadMarkdown(
  lead: ChannelLead,
  channelOverride?: MultiChannelType
): string {
  const workspaceName = getChannelLabel(channelOverride || lead.channel);
  const exportDate = getLocalTodayStr();
  const promptText = getLeadPromptText(lead);
  const metaHeader = formatLeadExportHeader(lead, channelOverride);
  const { channel } = getLeadExportMetadata(lead, channelOverride);
  const steps = getLeadSequenceSteps(lead, channelOverride);

  const metaLines: string[] = [
    `- **Lead ID:** ${lead.id}`,
    `- **Workspace:** ${workspaceName}`,
  ];
  if (lead.voiceType) metaLines.push(`- **Voice Type:** ${lead.voiceType}`);
  if (lead.verifiedPricePair) metaLines.push(`- **Verified Price Pair:** ${lead.verifiedPricePair}`);
  if (lead.link) metaLines.push(`- **Primary Link:** ${lead.link}`);
  if (lead.instagram) metaLines.push(`- **Instagram:** ${lead.instagram}`);
  if (lead.facebook) metaLines.push(`- **Facebook:** ${lead.facebook}`);
  if (lead.email) metaLines.push(`- **Email:** ${lead.email}`);
  if (lead.city) metaLines.push(`- **City:** ${lead.city}`);
  if (lead.scheduledDate) {
    metaLines.push(`- **Scheduled Date:** ${toCleanDateStr(lead.scheduledDate) || lead.scheduledDate}`);
  }
  if (lead.leadStatus) metaLines.push(`- **Status:** ${lead.leadStatus}`);
  metaLines.push(`- **Exported:** ${exportDate}`);

  const lines: string[] = [
    metaHeader,
    `# ${lead.id} — ${lead.name || 'Unnamed Lead'}`,
    '',
    ...metaLines,
    '',
    '---',
    '',
    '## Prompt',
    '',
    promptText ? formatMarkdownBlockquote(promptText) : '_No prompt saved._',
    '',
    '---',
    '',
    channel === 'instagram'
      ? '## Day 0 Initial DM (Single-Touch)'
      : '## 4-Step Outreach Sequence (Day 0, Day 4, Day 8, Day 14)',
    '',
  ];

  for (const step of steps) {
    const sentBadge = step.sent
      ? `✅ Sent${step.sentDate ? ` (${step.sentDate})` : ''}`
      : '⬜ Not Sent';
    lines.push(`### ${step.label} — ${sentBadge}`);
    lines.push('');
    if (step.shortLabel === 'Day 0' && channel !== 'instagram' && lead.d0_subject?.trim()) {
      lines.push(`**Subject:** ${lead.d0_subject.trim()}`);
      lines.push('');
    }
    lines.push(step.message ? formatMarkdownBlockquote(step.message) : '> _No message written._');
    lines.push('');
  }

  return lines.join('\n').trimEnd() + '\n';
}

export function exportSingleLeadMarkdown(
  lead: ChannelLead,
  channelOverride?: MultiChannelType
): string {
  const mdContent = generateSingleLeadMarkdown(lead, channelOverride);
  const filename = buildLeadMarkdownFileName(lead);
  const blob = new Blob([mdContent], { type: 'text/markdown;charset=utf-8;' });
  downloadBlob(blob, filename);
  return filename;
}

export function exportSelectedLeadsMarkdown(
  channel: MultiChannelType,
  selectedLeads: ChannelLead[],
  mode: 'individual' | 'combined' = 'combined'
): { exportedCount: number; filenames: string[] } {
  if (selectedLeads.length === 0) {
    return { exportedCount: 0, filenames: [] };
  }

  const ordered = [...selectedLeads].sort((a, b) => {
    const diff = (a.numericId || 0) - (b.numericId || 0);
    if (diff !== 0) return diff;
    return (a.sortOrder || 0) - (b.sortOrder || 0);
  });

  if (ordered.length === 1) {
    const filename = exportSingleLeadMarkdown(ordered[0], channel);
    return { exportedCount: 1, filenames: [filename] };
  }

  if (mode === 'combined') {
    const timestamp = getLocalTodayStr();
    const filename = `${channel}_selected_${ordered.length}_leads_${timestamp}.md`;
    const mdContent = generateChannelMarkdown(channel, ordered);
    const blob = new Blob([mdContent], { type: 'text/markdown;charset=utf-8;' });
    downloadBlob(blob, filename);
    return { exportedCount: ordered.length, filenames: [filename] };
  }

  const filenames: string[] = [];
  ordered.forEach((lead, index) => {
    const filename = buildLeadMarkdownFileName(lead);
    filenames.push(filename);
    const trigger = () => {
      const mdContent = generateSingleLeadMarkdown(lead, channel);
      const blob = new Blob([mdContent], { type: 'text/markdown;charset=utf-8;' });
      downloadBlob(blob, filename);
    };
    if (index === 0) {
      trigger();
    } else {
      window.setTimeout(trigger, index * 140);
    }
  });

  return { exportedCount: ordered.length, filenames };
}

/**
 * Generates a Markdown document for channel leads with System/Channel/Screenshot header
 * at the top of each lead block, followed by Prompt and D0 (IG) or 4-Step (Email) sequence.
 */
export function generateChannelMarkdown(
  channel: MultiChannelType,
  leads: ChannelLead[]
): string {
  const channelName = getChannelLabel(channel);
  const exportDate = getLocalTodayStr();

  const orderedLeads = [...leads].sort((a, b) => {
    const diff = (a.numericId || 0) - (b.numericId || 0);
    if (diff !== 0) return diff;
    return (a.sortOrder || 0) - (b.sortOrder || 0);
  });

  const sections: string[] = [
    channel === 'instagram'
      ? `# ${channelName} — Leads & Day 0 Single-Touch Export`
      : `# ${channelName} — Leads & 4-Step Sequence Export`,
    `Exported: ${exportDate} · Total Leads: ${orderedLeads.length}`,
  ];

  for (const lead of orderedLeads) {
    const promptText = getLeadPromptText(lead);
    const metaHeader = formatLeadExportHeader(lead, channel);
    const { channel: leadChannel } = getLeadExportMetadata(lead, channel);
    const steps = getLeadSequenceSteps(lead, channel);

    const metaParts: string[] = [];
    if (lead.verifiedPricePair) metaParts.push(`**Verified Price Pair:** ${lead.verifiedPricePair}`);
    if (lead.link) metaParts.push(`**Link:** ${lead.link}`);
    if (lead.scheduledDate) {
      metaParts.push(`**Scheduled:** ${toCleanDateStr(lead.scheduledDate) || lead.scheduledDate}`);
    }
    if (lead.leadStatus) metaParts.push(`**Status:** ${lead.leadStatus}`);

    const leadLines: string[] = [
      '---',
      '',
      metaHeader,
      `## ${lead.id} — ${lead.name || 'Unnamed Lead'}`,
    ];

    if (metaParts.length > 0) {
      leadLines.push(metaParts.join(' · '));
    }

    leadLines.push(
      '',
      '### Prompt',
      '',
      promptText ? formatMarkdownBlockquote(promptText) : '_No prompt saved._',
      '',
      leadChannel === 'instagram' ? '### Day 0 Single-Touch DM' : '### 4-Step Multi-Channel Sequence',
      ''
    );

    for (const step of steps) {
      const sentBadge = step.sent
        ? `✅ Sent${step.sentDate ? ` (${step.sentDate})` : ''}`
        : '⬜ Not Sent';
      leadLines.push(`- [${step.sent ? 'x' : ' '}] **${step.label}** — ${sentBadge}`);
      leadLines.push('');
      if (step.shortLabel === 'Day 0' && leadChannel !== 'instagram' && lead.d0_subject?.trim()) {
        leadLines.push(`> **Subject:** ${lead.d0_subject.trim()}`);
        leadLines.push('>');
      }
      leadLines.push(step.message ? formatMarkdownBlockquote(step.message) : '> _No message written._');
      leadLines.push('');
    }

    sections.push(leadLines.join('\n').trimEnd());
  }

  return sections.join('\n\n') + '\n';
}

/**
 * Exports channel leads as CSV, JSON, or Markdown format.
 */
export function exportChannelData(
  channel: MultiChannelType,
  format: 'csv' | 'json' | 'md',
  leads: ChannelLead[]
): void {
  const channelName = getChannelLabel(channel);
  const timestamp = new Date().toISOString().split('T')[0];
  const filename = `${channel}_leads_${timestamp}.${format}`;

  if (format === 'md') {
    const mdContent = generateChannelMarkdown(channel, leads);
    const blob = new Blob([mdContent], { type: 'text/markdown;charset=utf-8;' });
    downloadBlob(blob, filename);
  } else if (format === 'json') {
    const jsonStr = JSON.stringify(leads, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json' });
    downloadBlob(blob, filename);
  } else {
    // CSV
    const headers = [
      'ID',
      'Name',
      'Link',
      'Channel',
      'Scheduled Date',
      'Completed',
      'Custom Pitch',
      'Has Mockup',
      'Created At',
    ];
    const rows = leads.map((l) => [
      `"${l.id}"`,
      `"${(l.name || '').replace(/"/g, '""')}"`,
      `"${(l.link || '').replace(/"/g, '""')}"`,
      `"${channelName}"`,
      `"${l.scheduledDate || ''}"`,
      `"${l.isCompleted ? 'YES' : 'NO'}"`,
      `"${(l.customPitch || '').replace(/"/g, '""').replace(/\n/g, ' ')}"`,
      `"${l.hasMockup ? 'YES' : 'NO'}"`,
      `"${l.createdAt || ''}"`,
    ]);

    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    downloadBlob(blob, filename);
  }
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function cleanMeaningfulField(value: any): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  if (['n/a', 'na', 'none', 'null', 'undefined', '-', '--'].includes(lower)) {
    return undefined;
  }
  return trimmed;
}

/**
 * Extracts or derives the Instagram profile URL or handle from a lead object.
 */
export function getLeadInstagram(lead?: any): string | undefined {
  if (!lead) return undefined;
  if (typeof lead === 'string') {
    const s = cleanMeaningfulField(lead);
    if (!s) return undefined;
    if (isInstagramDomain(s)) return s;
    return undefined;
  }

  const explicitCandidates = [
    lead.instagram,
    lead.Instagram,
    lead.ig,
    lead.instagramUrl,
    lead.instagram_url,
    lead.instagramLink,
    lead.instagram_link,
    lead.instagramHandle,
    lead.instagram_handle,
    lead.igHandle,
    lead.ig_handle,
  ];
  for (const cand of explicitCandidates) {
    const clean = cleanMeaningfulField(cand);
    if (clean && !extractCleanEmail(clean) && !/^mailto:/i.test(clean)) return clean;
  }

  const rawDetails = lead.rawDetails;
  if (rawDetails) {
    const rawCandidates = [
      rawDetails.instagram,
      rawDetails.Instagram,
      rawDetails.ig,
      rawDetails.instagramUrl,
      rawDetails.instagram_url,
      rawDetails.instagramHandle,
      rawDetails.instagram_handle,
      rawDetails.socialLinks?.instagram,
    ];
    for (const cand of rawCandidates) {
      const clean = cleanMeaningfulField(cand);
      if (clean && !extractCleanEmail(clean) && !/^mailto:/i.test(clean)) return clean;
    }
  }

  const link = cleanMeaningfulField(lead.platformLink || lead.link || lead.profileLink);
  if (link) {
    if (isInstagramDomain(link)) {
      return link;
    }
    if (
      (lead.channel === 'instagram' || lead.platform === 'Instagram') &&
      !isFacebookDomain(link) &&
      !extractCleanEmail(link) &&
      !/^mailto:/i.test(link)
    ) {
      return link;
    }
  }
  return undefined;
}

/**
 * Extracts or derives the Facebook page URL or handle from a lead object.
 */
export function getLeadFacebook(lead?: any): string | undefined {
  if (!lead) return undefined;
  if (typeof lead === 'string') {
    const s = cleanMeaningfulField(lead);
    if (!s) return undefined;
    if (isFacebookDomain(s)) return s;
    if (!s.includes('@') && !extractCleanEmail(s) && !isInstagramDomain(s)) return s;
    return undefined;
  }
  const explicitCandidates = [
    lead.facebook,
    lead.fb,
    lead.facebookUrl,
    lead.facebook_url,
    lead.facebookLink,
    lead.facebook_link,
  ];
  for (const cand of explicitCandidates) {
    const clean = cleanMeaningfulField(cand);
    if (clean && !extractCleanEmail(clean) && !/^mailto:/i.test(clean)) {
      return clean;
    }
  }
  const rawDetails = lead.rawDetails;
  if (rawDetails) {
    const rawCandidates = [
      rawDetails.facebook,
      rawDetails.Facebook,
      rawDetails.facebookUrl,
      rawDetails.facebook_url,
      rawDetails.fb,
      rawDetails.socialLinks?.facebook,
    ];
    for (const cand of rawCandidates) {
      const clean = cleanMeaningfulField(cand);
      if (clean && !extractCleanEmail(clean) && !/^mailto:/i.test(clean)) {
        return clean;
      }
    }
  }
  const link = cleanMeaningfulField(lead.platformLink || lead.link || lead.profileLink);
  if (link) {
    if (isFacebookDomain(link)) {
      return link;
    }
    if (
      (lead.channel === 'facebook' || lead.platform === 'Facebook') &&
      !link.includes('@') &&
      !extractCleanEmail(link) &&
      !/^mailto:/i.test(link) &&
      !isInstagramDomain(link)
    ) {
      return link;
    }
  }
  return undefined;
}

/**
 * Returns true if the lead requires social warm-up (has an Instagram or Facebook profile).
 * Email-only leads (no IG and no FB link) skip warm-up entirely.
 */
export function hasSocialWarmupLink(lead?: any): boolean {
  if (!lead) return false;
  return Boolean(getLeadInstagram(lead) || lead.channel === 'instagram' || getLeadFacebook(lead));
}

/**
 * Automatically sets warmupStatus: 'warmed' and isWarmedUp: true for any Email-only lead
 * (no Instagram and no Facebook link) so existing and imported Email-only leads skip warm-up.
 */
export function normalizeEmailOnlyWarmupStatus(leads: ChannelLead[]): ChannelLead[] {
  let changed = false;
  const next = leads.map((lead) => {
    if (!hasSocialWarmupLink(lead)) {
      if (lead.warmupStatus !== 'warmed' || !lead.isWarmedUp) {
        changed = true;
        return {
          ...lead,
          warmupStatus: 'warmed' as const,
          isWarmedUp: true,
        };
      }
    }
    return lead;
  });
  return changed ? next : leads;
}

/**
 * Extracts or derives the Email address from a lead object.
 */
export function getLeadEmail(lead?: any): string | undefined {
  if (!lead) return undefined;
  if (typeof lead === 'string') {
    const s = lead.trim();
    const cleaned = extractCleanEmail(s);
    if (cleaned) return cleaned;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) || s.startsWith('mailto:')) return s;
    return undefined;
  }
  const explicit =
    lead.email ||
    lead.Email ||
    lead.emailAddress ||
    lead.email_address ||
    lead.contactEmail ||
    lead.contact_email;
  if (explicit && typeof explicit === 'string' && explicit.trim()) {
    return extractCleanEmail(explicit) || explicit.trim();
  }
  const rawDetails = lead.rawDetails;
  if (rawDetails) {
    const fromRaw =
      rawDetails.email ||
      rawDetails.Email ||
      rawDetails.emailAddress ||
      rawDetails.email_address ||
      rawDetails.contactEmail ||
      rawDetails.contact_email ||
      rawDetails.socialLinks?.email;
    if (fromRaw && typeof fromRaw === 'string' && fromRaw.trim()) {
      return extractCleanEmail(fromRaw) || fromRaw.trim();
    }
  }
  const link = lead.platformLink || lead.link || lead.profileLink;
  if (typeof link === 'string') {
    const trimmed = link.trim();
    const cleanedLinkEmail = extractCleanEmail(trimmed);
    if (cleanedLinkEmail && !trimmed.includes('instagram.com') && !trimmed.includes('facebook.com')) {
      return cleanedLinkEmail;
    }
    if ((lead.channel === 'email' || lead.platform === 'Email') && trimmed.includes('@')) {
      return trimmed;
    }
  }
  return undefined;
}

/**
 * Checks if a lead possesses both a Facebook link and an Email address.
 */
export function hasDualChannelLinks(lead?: any): boolean {
  return Boolean(getLeadFacebook(lead) && getLeadEmail(lead));
}

/**
 * Resolves a lead's raw platform/profile link to a safe, valid clickable href URL
 * without mutating or corrupting the underlying stored link.
 *
 * Rules:
 * 1. Never modify or strip the original stored string.
 * 2. If it starts with mailto:, return as-is.
 * 3. Email: If the link is an email address or platform is Email,
 *    prepend mailto: (if not already starting with mailto:).
 * 4. Instagram: If it starts with '@', strip the '@' and prepend 'https://instagram.com/'.
 * 5. Facebook: Use the facebook field/link. If it already has 'https://' or 'http://',
 *    use it as-is (do NOT strip www. or trailing slashes). If not, prepend 'https://'.
 * 6. If already starts with 'http://' or 'https://', return as-is.
 */
export function getPlatformLink(
  linkOrLead?: string | {
    link?: string;
    platformLink?: string;
    profileLink?: string;
    email?: string;
    facebook?: string;
    instagram?: string;
    platform?: string;
    channel?: string;
    rawDetails?: Record<string, any>;
    [key: string]: any;
  },
  explicitPlatform?: string
): string {
  if (!linkOrLead) return '';

  let rawLink = '';
  let platform = (explicitPlatform || '').toLowerCase();

  if (typeof linkOrLead === 'object') {
    const objPlatform = (linkOrLead.platform || linkOrLead.channel || '').toLowerCase();
    platform = platform || objPlatform;

    if (platform.includes('fb') || platform.includes('face')) {
      rawLink = getLeadFacebook(linkOrLead) || linkOrLead.facebook || linkOrLead.link || '';
    } else if (platform.includes('email') || platform.includes('mail')) {
      rawLink = getLeadEmail(linkOrLead) || linkOrLead.email || linkOrLead.link || '';
    } else if (platform.includes('ig') || platform.includes('insta')) {
      rawLink = linkOrLead.instagram || linkOrLead.platformLink || linkOrLead.link || '';
    } else {
      rawLink =
        linkOrLead.platformLink ||
        linkOrLead.link ||
        linkOrLead.profileLink ||
        linkOrLead.facebook ||
        linkOrLead.email ||
        linkOrLead.instagram ||
        '';
    }
  } else {
    rawLink = linkOrLead;
  }

  if (typeof rawLink !== 'string') return '';
  const trimmed = rawLink.trim();
  if (!trimmed) return '';

  // 1. If it starts with mailto:, clean the email portion inside it
  if (/^mailto:/i.test(trimmed)) {
    const cleaned = extractCleanEmail(trimmed);
    return cleaned ? `mailto:${cleaned}` : trimmed;
  }

  const isEmail =
    platform.includes('email') ||
    platform.includes('mail') ||
    (!trimmed.includes('/') && Boolean(extractCleanEmail(trimmed)));

  // 2. Email: Extract clean email and prepend mailto:
  if (isEmail) {
    const cleaned = extractCleanEmail(trimmed);
    if (cleaned) {
      return `mailto:${cleaned}`;
    }
    return `mailto:${trimmed.replace(/^mailto:/i, '')}`;
  }

  // 3. If already has http:// or https://, use exactly as provided (never strip www. or trailing slashes)
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  // 4. Instagram: If it starts with '@', strip '@' and prepend https://instagram.com/
  if (trimmed.startsWith('@')) {
    return `https://instagram.com/${trimmed.slice(1)}`;
  }

  const isInstagram = platform.includes('ig') || platform.includes('insta');
  if (isInstagram) {
    if (!trimmed.includes('/') && !trimmed.includes('.')) {
      return `https://instagram.com/${trimmed}`;
    }
    if (trimmed.startsWith('instagram.com') || trimmed.startsWith('www.instagram.com')) {
      return `https://${trimmed}`;
    }
    return `https://instagram.com/${trimmed.replace(/^\/+/, '')}`;
  }

  // 5. Facebook: If it starts with facebook.com or fb.com, prepend https://
  const isFacebook = platform.includes('fb') || platform.includes('face');
  if (isFacebook) {
    if (trimmed.startsWith('facebook.com') || trimmed.startsWith('fb.com') || trimmed.startsWith('www.facebook.com')) {
      return `https://${trimmed}`;
    }
    if (trimmed.startsWith('profile.php')) {
      return `https://facebook.com/${trimmed}`;
    }
    if (!trimmed.includes('/') && !trimmed.includes('.')) {
      return `https://facebook.com/${trimmed.replace(/^@/, '')}`;
    }
    return `https://${trimmed}`;
  }

  // 6. Generic web fallback: prepend https://
  return `https://${trimmed}`;
}

export interface BlindRouteResult {
  actionLabel: string;
  channelType: 'instagram' | 'facebook' | 'email';
  badgeLabel: 'IG DM' | 'FB Warm-Up' | 'Email';
  link: string;
  href: string;
  isMailto: boolean;
}

/**
 * INTELLIGENT CHANNEL ROUTING (The Blind Rule)
 * The CRM automatically hides the wrong link and only shows the correct one for the current action.
 *
 * Rules:
 * - Warm-Up: Only show Instagram or Facebook links. Email-only leads are hidden (returns null).
 * - Dispatch All Days (IG Leads): For ANY lead with an Instagram link, ALL 4 steps (Day 0, 4, 8, 14)
 *   route strictly to Instagram DM. Ignore email completely to protect conversation momentum.
 * - Dispatch All Days (FB Leads): Show Email link only. Never show Facebook DM link.
 * - Dispatch All Days (Email-Only Leads): Show Email link only.
 *
 * CRITICAL RULE: You will NEVER see both links at the same time.
 */
export function getBlindRouteLink(
  lead: ChannelLead,
  action: 'warmup' | 'dispatch',
  stage: 0 | 4 | 8 | 14 | number = 0
): BlindRouteResult | null {
  if (!lead) return null;

  const ig = getLeadInstagram(lead);
  const fb = getLeadFacebook(lead);
  const email = getLeadEmail(lead);

  const isIgLead = Boolean(ig) || lead.channel === 'instagram';

  // 1. WARM-UP PHASE: Only show Instagram or Facebook links. Email-only leads are hidden.
  if (action === 'warmup') {
    if (isIgLead) {
      const igLink = ig || lead.platformLink || lead.link;
      const href = getPlatformLink(igLink, 'instagram');
      return {
        actionLabel: 'Warm Up on Instagram',
        channelType: 'instagram',
        badgeLabel: 'IG DM',
        link: igLink,
        href,
        isMailto: false,
      };
    }
    if (fb) {
      const href = getPlatformLink(fb, 'facebook');
      return {
        actionLabel: 'Warm Up on Facebook',
        channelType: 'facebook',
        badgeLabel: 'FB Warm-Up',
        link: fb,
        href,
        isMailto: false,
      };
    }
    // Email-only lead: hidden for warm-up
    return null;
  }

  // 2. DISPATCH PHASE
  // Any lead with an Instagram link stays on Instagram across ALL 4 steps (Day 0, 4, 8, 14)
  if (isIgLead) {
    const igLink = ig || lead.platformLink || lead.link;
    const href = getPlatformLink(igLink, 'instagram');
    const actionLabel =
      stage === 0
        ? 'Send Initial IG DM'
        : stage === 4
        ? 'Send Day 4 IG Follow-Up'
        : stage === 8
        ? 'Send Day 8 IG Follow-Up'
        : 'Send Day 14 Final IG DM';
    return {
      actionLabel,
      channelType: 'instagram',
      badgeLabel: 'IG DM',
      link: igLink,
      href,
      isMailto: false,
    };
  }

  // Facebook Leads: Dispatch All Days -> Show Email link only. Never show Facebook DM link.
  if (fb || lead.channel === 'facebook' || lead.channel === 'combined') {
    const targetEmail = email || (lead.link.includes('@') ? lead.link : undefined);
    if (targetEmail) {
      const href = getPlatformLink(targetEmail, 'email');
      return {
        actionLabel: stage === 0 ? 'Dispatch Email Pitch' : `Send Day ${stage} Email`,
        channelType: 'email',
        badgeLabel: 'Email',
        link: targetEmail,
        href,
        isMailto: true,
      };
    }
    // Fallback if no email is explicitly separated
    const fallback = lead.platformLink || lead.link;
    const href = getPlatformLink(fallback, 'email');
    return {
      actionLabel: stage === 0 ? 'Dispatch Email Pitch' : `Send Day ${stage} Email`,
      channelType: 'email',
      badgeLabel: 'Email',
      link: fallback,
      href,
      isMailto: true,
    };
  }

  // Email-Only Leads: Dispatch All Days -> Show Email link only.
  const targetEmail = email || lead.platformLink || lead.link;
  const href = getPlatformLink(targetEmail, 'email');
  return {
    actionLabel: stage === 0 ? 'Dispatch Email Pitch' : `Send Day ${stage} Email`,
    channelType: 'email',
    badgeLabel: 'Email',
    link: targetEmail,
    href,
    isMailto: true,
  };
}




