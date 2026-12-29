import { ChannelLead, MultiChannelType } from '../types';

export interface PitchJsonImportItem {
  lead_id: string;
  lead_name?: string;
  d0_pitch?: string | null;
  d4_pitch?: string | null;
  d8_pitch?: string | null;
  d14_pitch?: string | null;
  d0_specific_fact?: string | null;
}

export type PitchImportSkipReason =
  | 'not_found'
  | 'missing_required_field'
  | 'invalid_entry';

export interface PitchImportSkippedEntry {
  index: number;
  leadId: string;
  leadName?: string;
  channel?: MultiChannelType;
  reason: PitchImportSkipReason;
  missingFields?: string[];
  message: string;
}

export interface PitchImportSuccessResult {
  ok: true;
  totalRows: number;
  importedCount: number;
  notFoundCount: number;
  validationSkippedCount: number;
  totalSkippedCount: number;
  skippedLogs: PitchImportSkippedEntry[];
  summaryMessage: string;
  updatedCombinedLeads: ChannelLead[];
  updatedInstagramLeads: ChannelLead[];
  combinedChanged: boolean;
  instagramChanged: boolean;
}

export interface PitchImportErrorResult {
  ok: false;
  error: string;
}

export type PitchImportResult = PitchImportSuccessResult | PitchImportErrorResult;

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readFirstString(
  obj: Record<string, unknown>,
  keys: string[]
): string | null {
  for (const key of keys) {
    const val = readNonEmptyString(obj[key]);
    if (val) return val;
  }
  return null;
}

function canonicalLeadId(id: string): string {
  const trimmed = id.trim().toLowerCase();
  const match = trimmed.match(/^([a-z]+)[-_\s]*0*(\d+)$/);
  if (match) {
    return `${match[1]}-${parseInt(match[2], 10)}`;
  }
  return trimmed.replace(/[\s_]+/g, '-');
}

function normalizeLeadName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getWorkspaceHintFromId(
  leadId?: string
): 'combined' | 'instagram' | null {
  if (!leadId) return null;
  const lower = leadId.trim().toLowerCase();
  if (/^ig([-_\s]|\d|$)/.test(lower)) return 'instagram';
  if (/^(cm|em|fb)([-_\s]|\d|$)/.test(lower)) return 'combined';
  return null;
}

function hasUnwrittenPitch(lead: ChannelLead): boolean {
  return !(lead.initialDM && lead.initialDM.trim().length > 0);
}

interface LeadCandidateRef {
  workspace: 'combined' | 'instagram';
  arrayIndex: number;
  lead: ChannelLead;
  normId: string;
  canonId: string;
  normName: string;
  tokens: string[];
}

function scoreNameMatch(
  jsonNormName: string,
  jsonTokens: string[],
  candidate: LeadCandidateRef
): number {
  if (!jsonNormName || !candidate.normName) return 0;

  if (candidate.normName === jsonNormName) {
    return 1.0;
  }

  // Substring containment (e.g. "Bella Napoli" <-> "Bella Napoli Ristorante")
  if (jsonNormName.length >= 4 && candidate.normName.length >= 4) {
    if (
      candidate.normName.includes(jsonNormName) ||
      jsonNormName.includes(candidate.normName)
    ) {
      const shorter = Math.min(jsonNormName.length, candidate.normName.length);
      const longer = Math.max(jsonNormName.length, candidate.normName.length);
      return 0.78 + 0.2 * (shorter / longer);
    }
  }

  // Significant token overlap (>= 2 chars)
  const aTokens = jsonTokens.filter((t) => t.length >= 2);
  const bTokens = candidate.tokens.filter((t) => t.length >= 2);
  if (aTokens.length === 0 || bTokens.length === 0) return 0;

  const bSet = new Set(bTokens);
  let overlap = 0;
  for (const t of aTokens) {
    if (bSet.has(t)) overlap++;
  }
  if (overlap === 0) return 0;

  const containmentScore = overlap / Math.min(aTokens.length, bTokens.length);
  const jaccardScore = overlap / (aTokens.length + bTokens.length - overlap);
  const combined = containmentScore * 0.65 + jaccardScore * 0.35;

  return combined >= 0.65 ? combined : 0;
}

function findMatchingLead(
  rawLeadId: string | undefined,
  rawLeadName: string | undefined,
  candidates: LeadCandidateRef[],
  exactIdMap: Map<string, LeadCandidateRef>,
  canonIdMap: Map<string, LeadCandidateRef>
): LeadCandidateRef | null {
  // 1. Exact or canonical lead_id match
  if (rawLeadId) {
    const exactMatch = exactIdMap.get(rawLeadId.trim().toLowerCase());
    if (exactMatch) return exactMatch;

    const canonMatch = canonIdMap.get(canonicalLeadId(rawLeadId));
    if (canonMatch) return canonMatch;
  }

  // 2. Fallback to normalized / fuzzy lead_name match
  if (!rawLeadName) return null;
  const jsonNormName = normalizeLeadName(rawLeadName);
  if (!jsonNormName) return null;

  const jsonTokens = jsonNormName.split(' ').filter(Boolean);
  const workspaceHint = getWorkspaceHintFromId(rawLeadId);

  let bestCandidate: LeadCandidateRef | null = null;
  let bestScore = -1;

  for (const candidate of candidates) {
    const baseSimilarity = scoreNameMatch(jsonNormName, jsonTokens, candidate);
    if (baseSimilarity <= 0) continue;

    let rankScore = baseSimilarity * 100;
    if (workspaceHint && candidate.workspace === workspaceHint) {
      rankScore += 15;
    }
    if (hasUnwrittenPitch(candidate.lead)) {
      rankScore += 8;
    }

    if (rankScore > bestScore) {
      bestScore = rankScore;
      bestCandidate = candidate;
    }
  }

  return bestCandidate;
}

/**
 * Pure importer function (testable without DOM) that parses & validates a bulk pitch JSON string
 * and non-destructively merges pitches into combined & instagram lead arrays.
 *
 * Guarantees:
 * - Malformed JSON or non-array root aborts immediately without modifying any leads.
 * - Matches leads by exact/canonical lead_id, falling back to normalized/fuzzy lead_name (preferring unwritten leads).
 * - Only blocks import when d0_pitch is missing (or d14_pitch for email/combined leads).
 * - Existing pitches are never deleted or overwritten unless the JSON explicitly provides a non-empty value.
 * - Instagram leads only update initialDM (+ d0_specific_fact / customPitch / stagedDmMiniPitch); D4/D8/D14 remain untouched/null.
 * - Lead statuses, scheduledDates, sentDates, and cadence timers are never modified.
 */
export async function importPitchesFromJsonText(
  jsonText: string,
  combinedLeads: ChannelLead[],
  instagramLeads: ChannelLead[],
  onProgress?: (processed: number, total: number) => void
): Promise<PitchImportResult> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Syntax error';
    return {
      ok: false,
      error: `Malformed JSON file (${detail}). No leads were modified.`,
    };
  }

  let rows: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    rows = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const wrapped = parsed as Record<string, unknown>;
    const candidateArray =
      wrapped.leads ?? wrapped.pitches ?? wrapped.items ?? wrapped.data;
    if (Array.isArray(candidateArray)) {
      rows = candidateArray;
    }
  }

  if (!rows) {
    return {
      ok: false,
      error: 'Invalid JSON format: root value must be an array of lead pitch objects. No leads were modified.',
    };
  }

  const nextCombined = combinedLeads.map((l) => ({ ...l }));
  const nextInstagram = instagramLeads.map((l) => ({ ...l }));

  // Build normalized ID & name lookup index across both workspaces (never alters IDs or order)
  const candidates: LeadCandidateRef[] = [];
  const exactIdMap = new Map<string, LeadCandidateRef>();
  const canonIdMap = new Map<string, LeadCandidateRef>();

  const registerCandidate = (
    workspace: 'combined' | 'instagram',
    lead: ChannelLead,
    arrayIndex: number
  ) => {
    const normId = lead.id?.trim().toLowerCase() || '';
    const canonId = normId ? canonicalLeadId(normId) : '';
    const normName = normalizeLeadName(lead.name || '');
    const tokens = normName ? normName.split(' ').filter(Boolean) : [];

    const ref: LeadCandidateRef = {
      workspace,
      arrayIndex,
      lead,
      normId,
      canonId,
      normName,
      tokens,
    };
    candidates.push(ref);
    if (normId) exactIdMap.set(normId, ref);
    if (canonId && !canonIdMap.has(canonId)) canonIdMap.set(canonId, ref);
  };

  nextCombined.forEach((lead, idx) => registerCandidate('combined', lead, idx));
  nextInstagram.forEach((lead, idx) => registerCandidate('instagram', lead, idx));

  const skippedLogs: PitchImportSkippedEntry[] = [];
  const updatedCombinedIds = new Set<string>();
  const updatedInstagramIds = new Set<string>();

  const total = rows.length;
  if (onProgress) onProgress(0, total);

  for (let i = 0; i < total; i++) {
    const rawItem = rows[i];

    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      const entry: PitchImportSkippedEntry = {
        index: i,
        leadId: `(row ${i + 1})`,
        reason: 'invalid_entry',
        message: `Row ${i + 1}: entry is not a valid JSON object.`,
      };
      skippedLogs.push(entry);
      console.warn('[Pitch JSON Import]', entry.message);
      if (onProgress && (i % 15 === 0 || i === total - 1)) {
        onProgress(i + 1, total);
        await new Promise((r) => setTimeout(r, 0));
      }
      continue;
    }

    const item = rawItem as Record<string, unknown>;
    const rawLeadId =
      readFirstString(item, ['lead_id', 'leadId', 'id']) ?? undefined;
    const rawLeadName =
      readFirstString(item, [
        'lead_name',
        'leadName',
        'name',
        'business_name',
        'businessName',
      ]) ?? undefined;

    if (!rawLeadId && !rawLeadName) {
      const entry: PitchImportSkippedEntry = {
        index: i,
        leadId: `(row ${i + 1})`,
        reason: 'missing_required_field',
        missingFields: ['lead_id / lead_name'],
        message: `Row ${i + 1}: missing both "lead_id" and "lead_name".`,
      };
      skippedLogs.push(entry);
      console.warn('[Pitch JSON Import]', entry.message);
      if (onProgress && (i % 15 === 0 || i === total - 1)) {
        onProgress(i + 1, total);
        await new Promise((r) => setTimeout(r, 0));
      }
      continue;
    }

    const target = findMatchingLead(
      rawLeadId,
      rawLeadName,
      candidates,
      exactIdMap,
      canonIdMap
    );
    if (!target) {
      const entry: PitchImportSkippedEntry = {
        index: i,
        leadId: rawLeadId || `(row ${i + 1})`,
        leadName: rawLeadName,
        reason: 'not_found',
        message: `Lead "${rawLeadId || rawLeadName}"${rawLeadId && rawLeadName ? ` (${rawLeadName})` : ''} not found in CRM.`,
      };
      skippedLogs.push(entry);
      console.warn('[Pitch JSON Import]', entry.message);
      if (onProgress && (i % 15 === 0 || i === total - 1)) {
        onProgress(i + 1, total);
        await new Promise((r) => setTimeout(r, 0));
      }
      continue;
    }

    const currentLead =
      target.workspace === 'combined'
        ? nextCombined[target.arrayIndex]
        : nextInstagram[target.arrayIndex];

    const isInstagramLead =
      target.workspace === 'instagram' || currentLead.channel === 'instagram';

    const d0Pitch = readFirstString(item, [
      'd0_pitch',
      'd0Pitch',
      'd0',
      'initialDM',
      'initial_dm',
    ]);
    const d4Pitch = readFirstString(item, [
      'd4_pitch',
      'd4Pitch',
      'd4',
      'followupDM_Day4',
    ]);
    const d8Pitch = readFirstString(item, [
      'd8_pitch',
      'd8Pitch',
      'd8',
      'followupDM_Day8',
    ]);
    const d14Pitch = readFirstString(item, [
      'd14_pitch',
      'd14Pitch',
      'd14',
      'breakupDM_Day14',
    ]);
    const d0Subject = readFirstString(item, [
      'd0_subject',
      'd0Subject',
      'subject',
      'email_subject',
      'emailSubject',
    ]);
    const d0SpecificFact = readFirstString(item, [
      'd0_specific_fact',
      'd0SpecificFact',
      'specific_fact',
    ]);

    const missingFields: string[] = [];
    if (!d0Pitch) missingFields.push('d0_pitch');

    if (!isInstagramLead) {
      if (!d14Pitch) missingFields.push('d14_pitch');
    }

    if (missingFields.length > 0) {
      const entry: PitchImportSkippedEntry = {
        index: i,
        leadId: currentLead.id,
        leadName: rawLeadName || currentLead.name,
        channel: currentLead.channel,
        reason: 'missing_required_field',
        missingFields,
        message: `Lead "${currentLead.id}" (${currentLead.name}): skipped due to missing required field(s): ${missingFields.join(', ')}.`,
      };
      skippedLogs.push(entry);
      console.warn('[Pitch JSON Import]', entry.message);
      if (onProgress && (i % 15 === 0 || i === total - 1)) {
        onProgress(i + 1, total);
        await new Promise((r) => setTimeout(r, 0));
      }
      continue;
    }

    const savedAtIso = new Date().toISOString();

    if (isInstagramLead) {
      // Instagram = single-touch Day 0 DM only. Never set or overwrite D4/D8/D14.
      const nextInitial = d0Pitch || currentLead.initialDM;
      const nextFact = d0SpecificFact || currentLead.d0_specific_fact;

      const mergedLead: ChannelLead = {
        ...currentLead,
        ...(nextInitial
          ? {
              initialDM: nextInitial,
              customPitch: nextInitial,
              stagedDmMiniPitch: nextInitial,
            }
          : {}),
        ...(nextFact ? { d0_specific_fact: nextFact } : {}),
        pitchSavedAt: savedAtIso,
        isSequenceConfigured: Boolean(nextInitial && nextInitial.trim().length > 0),
      };

      if (target.workspace === 'instagram') {
        nextInstagram[target.arrayIndex] = mergedLead;
        updatedInstagramIds.add(mergedLead.id);
      } else {
        nextCombined[target.arrayIndex] = mergedLead;
        updatedCombinedIds.add(mergedLead.id);
      }
      target.lead = mergedLead;
    } else {
      // Email / Combined = 4-step sequence (D0, D4, D8, D14) + Day 0 subject + d0_specific_fact
      const nextInitial = d0Pitch || currentLead.initialDM;
      const nextSubject = d0Subject || currentLead.d0_subject;
      const nextD4 = d4Pitch || currentLead.followupDM_Day4;
      const nextD8 = d8Pitch || currentLead.followupDM_Day8;
      const nextD14 = d14Pitch || currentLead.breakupDM_Day14;
      const nextFact = d0SpecificFact || currentLead.d0_specific_fact;

      const mergedLead: ChannelLead = {
        ...currentLead,
        ...(nextInitial
          ? {
              initialDM: nextInitial,
              customPitch: nextInitial,
              stagedDmMiniPitch: nextInitial,
            }
          : {}),
        ...(nextD4
          ? {
              followupDM_Day4: nextD4,
              followupDM_Day7: nextD4,
              followup3DM: nextD4,
            }
          : {}),
        ...(nextD8
          ? {
              followupDM_Day8: nextD8,
              followupDM_Day14: nextD8,
              followup7DM: nextD8,
            }
          : {}),
        ...(nextD14
          ? {
              breakupDM_Day14: nextD14,
              breakupDM_Day30: nextD14,
            }
          : {}),
        ...(nextSubject ? { d0_subject: nextSubject } : {}),
        ...(nextFact ? { d0_specific_fact: nextFact } : {}),
        pitchSavedAt: savedAtIso,
        isSequenceConfigured: Boolean(
          nextSubject?.trim() &&
            nextInitial?.trim() &&
            nextD4?.trim() &&
            nextD8?.trim() &&
            nextD14?.trim()
        ),
      };

      nextCombined[target.arrayIndex] = mergedLead;
      updatedCombinedIds.add(mergedLead.id);
      target.lead = mergedLead;
    }

    if (onProgress && (i % 15 === 0 || i === total - 1)) {
      onProgress(i + 1, total);
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  if (onProgress) onProgress(total, total);

  const importedCount = updatedCombinedIds.size + updatedInstagramIds.size;
  const notFoundCount = skippedLogs.filter((s) => s.reason === 'not_found').length;
  const validationSkippedCount = skippedLogs.filter(
    (s) => s.reason === 'missing_required_field' || s.reason === 'invalid_entry'
  ).length;
  const totalSkippedCount = skippedLogs.length;

  let summaryMessage: string;
  if (notFoundCount > 0 && validationSkippedCount === 0) {
    summaryMessage = `Imported pitches for ${importedCount} ${importedCount === 1 ? 'lead' : 'leads'}. ${notFoundCount} ${notFoundCount === 1 ? 'lead' : 'leads'} skipped (not found).`;
  } else if (validationSkippedCount > 0 && notFoundCount === 0) {
    summaryMessage = `Imported pitches for ${importedCount} ${importedCount === 1 ? 'lead' : 'leads'}. ${validationSkippedCount} ${validationSkippedCount === 1 ? 'lead' : 'leads'} skipped (missing required fields).`;
  } else if (notFoundCount > 0 && validationSkippedCount > 0) {
    summaryMessage = `Imported pitches for ${importedCount} ${importedCount === 1 ? 'lead' : 'leads'}. ${totalSkippedCount} leads skipped (${notFoundCount} not found, ${validationSkippedCount} missing required fields).`;
  } else {
    summaryMessage = `Imported pitches for ${importedCount} ${importedCount === 1 ? 'lead' : 'leads'}. 0 leads skipped (not found).`;
  }

  return {
    ok: true,
    totalRows: total,
    importedCount,
    notFoundCount,
    validationSkippedCount,
    totalSkippedCount,
    skippedLogs,
    summaryMessage,
    updatedCombinedLeads: nextCombined,
    updatedInstagramLeads: nextInstagram,
    combinedChanged: updatedCombinedIds.size > 0,
    instagramChanged: updatedInstagramIds.size > 0,
  };
}
