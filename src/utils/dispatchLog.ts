import {
  ChannelLead,
  DispatchChannel,
  DispatchLogEntry,
  DispatchSource,
  DispatchStep,
} from '../types';

export const DISPATCH_LOG_STORAGE_KEY = 'ridge_dispatch_log';
export const SYSTEM_VERSION_CUTOFF_DATE = '2026-12-15';

/**
 * Exact case-insensitive lead name normalizer (no fuzzy regex stripping).
 */
export function canonicalizeLeadName(rawName?: string | null): string {
  if (!rawName || typeof rawName !== 'string') return '';
  return rawName.trim().toLowerCase();
}

/**
 * Strictly converts any timestamp or date string into local calendar YYYY-MM-DD
 * using local getters (.getFullYear(), .getMonth(), .getDate()). Never uses .toISOString().split('T')[0].
 */
export function toLocalDateString(rawInput?: string | null): string | null {
  if (!rawInput) return null;
  const trimmed = String(rawInput).trim();
  if (!trimmed) return null;

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }

  if (trimmed.includes('T') || trimmed.includes(':') || trimmed.includes('Z')) {
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      const y = parsed.getFullYear();
      const m = String(parsed.getMonth() + 1).padStart(2, '0');
      const d = String(parsed.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
  }

  const mdy = trimmed.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (mdy) {
    const m = String(parseInt(mdy[1], 10)).padStart(2, '0');
    const d = String(parseInt(mdy[2], 10)).padStart(2, '0');
    return `${mdy[3]}-${m}-${d}`;
  }

  const ymd = trimmed.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (ymd) {
    const m = String(parseInt(ymd[2], 10)).padStart(2, '0');
    const d = String(parseInt(ymd[3], 10)).padStart(2, '0');
    return `${ymd[1]}-${m}-${d}`;
  }

  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const d = String(parsed.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  return null;
}

export function getLocalTodayDateString(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Resolves the canonical Day 0 date (YYYY-MM-DD) for a lead without fabricating one.
 */
export function getLeadDay0Date(lead?: Partial<ChannelLead> | null): string | null {
  if (!lead) return null;
  const legacyContactDate = (lead as Partial<ChannelLead> & { dateFirstContact?: string }).dateFirstContact;
  return (
    toLocalDateString(lead.initialSentDate) ||
    toLocalDateString(lead.dispatchDate) ||
    toLocalDateString(lead.dmSentAt) ||
    toLocalDateString(lead.dispatchedAt) ||
    toLocalDateString(lead.scheduledDate) ||
    toLocalDateString(lead.lastContactDate) ||
    toLocalDateString(legacyContactDate) ||
    null
  );
}

/**
 * System Version Cutoff Rule (12/15/2026):
 * - A lead is 'new' if its D0 date is on or after 2026-12-15 (regardless of when assigned).
 * - A lead is 'legacy' if its D0 date is before 2026-12-15.
 */
export function resolveLeadSystemVersion(lead?: Partial<ChannelLead> | null): 'new' | 'legacy' {
  const d0 = getLeadDay0Date(lead);
  if (d0) {
    return d0 >= SYSTEM_VERSION_CUTOFF_DATE ? 'new' : 'legacy';
  }
  const replyDate = toLocalDateString(lead?.reply_date) || toLocalDateString(lead?.repliedAt);
  if (replyDate) {
    return replyDate >= SYSTEM_VERSION_CUTOFF_DATE ? 'new' : 'legacy';
  }
  if (lead?.system_version === 'new' || lead?.system_version === 'legacy') {
    return lead.system_version;
  }
  const created = toLocalDateString(lead?.createdAt);
  if (created) {
    return created >= SYSTEM_VERSION_CUTOFF_DATE ? 'new' : 'legacy';
  }
  return 'legacy';
}

let cachedDispatchEntries: DispatchLogEntry[] | null = null;
let cachedDispatchByDate: Map<string, DispatchLogEntry[]> | null = null;
let cachedEarliestDate: string | null | undefined = undefined;
let dispatchListenersBound = false;

function invalidateDispatchLogCache(): void {
  cachedDispatchEntries = null;
  cachedDispatchByDate = null;
  cachedEarliestDate = undefined;
}

function ensureDispatchCacheListeners(): void {
  if (dispatchListenersBound || typeof window === 'undefined') return;
  dispatchListenersBound = true;
  window.addEventListener('storage', (e) => {
    if (!e.key || e.key === DISPATCH_LOG_STORAGE_KEY) {
      invalidateDispatchLogCache();
    }
  });
}

function readDispatchLogCached(): DispatchLogEntry[] {
  ensureDispatchCacheListeners();
  if (cachedDispatchEntries !== null) {
    return cachedDispatchEntries;
  }
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(DISPATCH_LOG_STORAGE_KEY);
    if (!raw) {
      cachedDispatchEntries = [];
      return cachedDispatchEntries;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      cachedDispatchEntries = [];
      return cachedDispatchEntries;
    }
    cachedDispatchEntries = parsed.filter(
      (item): item is DispatchLogEntry =>
        Boolean(item && typeof item === 'object' && item.leadId && item.step && item.localDate)
    );
    return cachedDispatchEntries;
  } catch (err) {
    console.error('Failed to load ridge_dispatch_log:', err);
    return [];
  }
}

function getDispatchDateIndex(): Map<string, DispatchLogEntry[]> {
  if (cachedDispatchByDate) return cachedDispatchByDate;
  const entries = readDispatchLogCached();
  const byDate = new Map<string, DispatchLogEntry[]>();
  for (const e of entries) {
    const arr = byDate.get(e.localDate);
    if (arr) arr.push(e);
    else byDate.set(e.localDate, [e]);
  }
  cachedDispatchByDate = byDate;
  return byDate;
}

/**
 * Loads all immutable dispatch log entries from localStorage.
 * APPEND-ONLY STORE: This module intentionally exposes ZERO delete/prune/clear functions.
 */
export function loadDispatchLog(): DispatchLogEntry[] {
  return [...readDispatchLogCached()];
}

function saveDispatchLogInternal(entries: DispatchLogEntry[]): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(DISPATCH_LOG_STORAGE_KEY, JSON.stringify(entries));
    }
    invalidateDispatchLogCache();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ridge_dispatch_log_changed', { detail: { count: entries.length } }));
    }
  } catch (err) {
    console.error('Failed to persist ridge_dispatch_log:', err);
  }
}

function isEntryDuplicate(
  existing: DispatchLogEntry[],
  leadId: string,
  leadName: string,
  step: DispatchStep,
  localDate: string
): DispatchLogEntry | undefined {
  const normName = canonicalizeLeadName(leadName);
  return existing.find((e) => {
    if (e.step !== step || e.localDate !== localDate) return false;
    if (e.leadId === leadId) return true;
    const existingNorm = canonicalizeLeadName(e.leadName);
    return Boolean(normName && existingNorm && normName === existingNorm);
  });
}

export interface AppendDispatchInput {
  id?: string;
  leadId: string;
  leadName: string;
  channel: DispatchChannel;
  step: DispatchStep;
  localDate?: string;
  timestamp?: string;
  source?: DispatchSource;
  city?: string;
  instagram?: string;
  link?: string;
}

/**
 * Appends a verified dispatch entry to 'ridge_dispatch_log' if not already logged
 * for the same (leadId, step, localDate) or (normalizedLeadName, step, localDate).
 */
export function appendDispatchEntry(input: AppendDispatchInput): {
  added: boolean;
  entry: DispatchLogEntry;
} {
  const existing = loadDispatchLog();
  const timestamp = input.timestamp || new Date().toISOString();
  const localDate =
    toLocalDateString(input.localDate) ||
    toLocalDateString(timestamp) ||
    getLocalTodayDateString();

  const dup = isEntryDuplicate(existing, input.leadId, input.leadName, input.step, localDate);
  if (dup) {
    return { added: false, entry: dup };
  }

  const entry: DispatchLogEntry = {
    id:
      input.id ||
      `dsp_${localDate}_${input.leadId}_${input.step}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    leadId: input.leadId,
    leadName: input.leadName || input.leadId,
    channel: input.channel,
    step: input.step,
    localDate,
    timestamp,
    source: input.source || 'live',
    ...(input.city ? { city: input.city } : {}),
    ...(input.instagram ? { instagram: input.instagram } : {}),
    ...(input.link ? { link: input.link } : {}),
  };

  existing.push(entry);
  saveDispatchLogInternal(existing);
  return { added: true, entry };
}

/**
 * Appends multiple entries in a single localStorage write while honoring dedupe rules.
 */
export function appendDispatchEntriesBatch(inputs: AppendDispatchInput[]): {
  addedCount: number;
  totalCount: number;
} {
  if (!inputs || inputs.length === 0) {
    const current = loadDispatchLog();
    return { addedCount: 0, totalCount: current.length };
  }

  const existing = loadDispatchLog();
  let addedCount = 0;

  for (const input of inputs) {
    const timestamp = input.timestamp || new Date().toISOString();
    const localDate =
      toLocalDateString(input.localDate) ||
      toLocalDateString(timestamp) ||
      getLocalTodayDateString();

    if (isEntryDuplicate(existing, input.leadId, input.leadName, input.step, localDate)) {
      continue;
    }

    existing.push({
      id:
        input.id ||
        `dsp_${localDate}_${input.leadId}_${input.step}_${addedCount}_${Math.random().toString(36).slice(2, 6)}`,
      leadId: input.leadId,
      leadName: input.leadName || input.leadId,
      channel: input.channel,
      step: input.step,
      localDate,
      timestamp,
      source: input.source || 'live',
      ...(input.city ? { city: input.city } : {}),
      ...(input.instagram ? { instagram: input.instagram } : {}),
      ...(input.link ? { link: input.link } : {}),
    });
    addedCount++;
  }

  if (addedCount > 0) {
    saveDispatchLogInternal(existing);
  }

  return { addedCount, totalCount: existing.length };
}

export function resolveLeadDispatchChannel(lead: ChannelLead): DispatchChannel {
  if (lead.channel === 'instagram' || (lead.instagram && lead.instagram.trim().length > 0)) {
    return 'instagram';
  }
  if (lead.channel === 'facebook' || (lead.facebook && !lead.email && !lead.fb_message_restricted)) {
    return 'facebook';
  }
  return 'email';
}

/**
 * Idempotently backfills 'ridge_dispatch_log' from an array of leads (active + Backstage).
 * Inspects initialSentDate, dmSent+dmSentAt, dispatchedAt, dispatchDate+'sent'|'dispatched',
 * followup1SentDate, followup2SentDate, followup3SentDate.
 */
export function backfillDispatchLogFromLeads(leads: ChannelLead[]): {
  addedCount: number;
  totalCount: number;
} {
  const candidates: AppendDispatchInput[] = [];

  for (const lead of leads) {
    if (!lead || !lead.id) continue;
    const channel = resolveLeadDispatchChannel(lead);
    const leadName = lead.name || lead.id;
    const leadCity = lead.city || lead.rawDetails?.city || lead.rawDetails?.location;
    const leadInstagram = lead.instagram || lead.rawDetails?.instagram;
    const leadLink = lead.platformLink || lead.link;

    // D0 Initial Dispatch
    const d0Raw =
      lead.initialSentDate ||
      (lead.dmSent ? lead.dmSentAt : undefined) ||
      (lead.status === 'sent' || lead.status === 'dispatched'
        ? lead.dispatchDate || lead.dispatchedAt
        : undefined) ||
      (!lead.followup1SentDate && !lead.followup2SentDate && !lead.followup3SentDate
        ? lead.dispatchedAt
        : undefined);

    const d0Date = toLocalDateString(d0Raw);
    if (d0Date) {
      candidates.push({
        leadId: lead.id,
        leadName,
        channel,
        step: 'D0',
        localDate: d0Date,
        timestamp: lead.dispatchedAt || lead.dmSentAt || `${d0Date}T12:00:00`,
        source: 'backfill',
        city: leadCity,
        instagram: leadInstagram,
        link: leadLink,
      });
    }

    // D4 Follow-Up
    const d4Date = toLocalDateString(lead.followup1SentDate);
    if (d4Date) {
      candidates.push({
        leadId: lead.id,
        leadName,
        channel,
        step: 'D4',
        localDate: d4Date,
        timestamp: `${d4Date}T12:00:00`,
        source: 'backfill',
        city: leadCity,
        instagram: leadInstagram,
        link: leadLink,
      });
    }

    // D8 Follow-Up
    const d8Date = toLocalDateString(lead.followup2SentDate);
    if (d8Date) {
      candidates.push({
        leadId: lead.id,
        leadName,
        channel,
        step: 'D8',
        localDate: d8Date,
        timestamp: `${d8Date}T12:00:00`,
        source: 'backfill',
        city: leadCity,
        instagram: leadInstagram,
        link: leadLink,
      });
    }

    // D14 Follow-Up
    const d14Date = toLocalDateString(lead.followup3SentDate);
    if (d14Date) {
      candidates.push({
        leadId: lead.id,
        leadName,
        channel,
        step: 'D14',
        localDate: d14Date,
        timestamp: `${d14Date}T12:00:00`,
        source: 'backfill',
        city: leadCity,
        instagram: leadInstagram,
        link: leadLink,
      });
    }
  }

  return appendDispatchEntriesBatch(candidates);
}

export function getDispatchEntriesForDate(dateStr: string): DispatchLogEntry[] {
  const norm = toLocalDateString(dateStr) || dateStr;
  return getDispatchDateIndex().get(norm) ?? [];
}

export function countDispatches(dateStr: string): number {
  return getDispatchEntriesForDate(dateStr).length;
}

export function countDispatchesByStep(dateStr: string): {
  D0: number;
  D4: number;
  D8: number;
  D14: number;
  total: number;
} {
  const entries = getDispatchEntriesForDate(dateStr);
  let D0 = 0;
  let D4 = 0;
  let D8 = 0;
  let D14 = 0;

  for (const e of entries) {
    if (e.step === 'D0') D0++;
    else if (e.step === 'D4') D4++;
    else if (e.step === 'D8') D8++;
    else if (e.step === 'D14') D14++;
  }

  return { D0, D4, D8, D14, total: entries.length };
}

export function countDispatchesByChannel(dateStr: string): {
  instagram: number;
  combined: number;
  email: number;
  facebook: number;
  total: number;
} {
  const entries = getDispatchEntriesForDate(dateStr);
  let instagram = 0;
  let email = 0;
  let facebook = 0;

  for (const e of entries) {
    if (e.channel === 'instagram') instagram++;
    else if (e.channel === 'facebook') facebook++;
    else email++;
  }

  return {
    instagram,
    combined: email + facebook,
    email,
    facebook,
    total: entries.length,
  };
}

export function getLifetimeDispatchCount(step?: DispatchStep): number {
  const all = readDispatchLogCached();
  if (!step) return all.length;
  let count = 0;
  for (const e of all) {
    if (e.step === step) count++;
  }
  return count;
}

export function getEarliestDispatchLogDate(): string | null {
  if (cachedEarliestDate !== undefined) {
    return cachedEarliestDate;
  }
  const all = readDispatchLogCached();
  if (all.length === 0) {
    cachedEarliestDate = null;
    return null;
  }
  let earliest = all[0].localDate;
  for (const e of all) {
    if (e.localDate && e.localDate < earliest) {
      earliest = e.localDate;
    }
  }
  cachedEarliestDate = earliest || null;
  return cachedEarliestDate;
}

export function findLeadDispatchHistoryByName(rawName: string): DispatchLogEntry[] {
  const target = canonicalizeLeadName(rawName);
  if (!target) return [];
  return readDispatchLogCached().filter((e) => canonicalizeLeadName(e.leadName) === target);
}
