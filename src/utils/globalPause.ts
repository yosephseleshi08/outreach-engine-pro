import { ChannelLead, MultiChannelType } from '../types';
import { getLocalTodayDateString, resolveLeadSystemVersion, toLocalDateString } from './dispatchLog';

export const GLOBAL_PAUSE_KEY = 'crm_global_pause_v1';

export type PauseChannelKey = 'instagram' | 'combined';

export interface GlobalPausePeriod {
  channel?: PauseChannelKey | 'all';
  startDate: string; // YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD (inclusive last paused calendar day)
  pausedAt: string; // ISO string
  resumedAt?: string; // ISO string
  reason?: string;
  daysShifted?: number;
}

export interface ChannelPauseEntry {
  isPaused: boolean;
  pausedAt?: string; // ISO timestamp when pause started
  pauseStartDate?: string; // Local YYYY-MM-DD when pause started
  reason?: string;
  pausedDates: string[]; // Completed historical paused YYYY-MM-DD dates for this channel
  pausedReasonsByDate: Record<string, string>;
}

export interface GlobalPauseState {
  channels: {
    instagram: ChannelPauseEntry;
    combined: ChannelPauseEntry;
  };
  // Summary fields (isPaused is true ONLY when BOTH channels are paused)
  isPaused: boolean;
  pausedAt?: string;
  pauseStartDate?: string;
  reason?: string;
  pausedDates: string[]; // Dates where BOTH channels were paused
  pausedReasonsByDate: Record<string, string>;
  history: GlobalPausePeriod[];
}

function createEmptyChannelEntry(): ChannelPauseEntry {
  return {
    isPaused: false,
    pausedDates: [],
    pausedReasonsByDate: {},
  };
}

function createDefaultPauseState(): GlobalPauseState {
  return {
    channels: {
      instagram: createEmptyChannelEntry(),
      combined: createEmptyChannelEntry(),
    },
    isPaused: false,
    pausedDates: [],
    pausedReasonsByDate: {},
    history: [],
  };
}

const OUT_OF_SEQUENCE_STATUSES = new Set([
  'replied',
  'mockup_requested',
  'mockup_building',
  'mockup_delivered',
  'client',
  'closed_no_reply',
  'rejected',
  'hostile',
  'completed',
]);

/**
 * Resolves any lead, channel string, or workspace key to its pause channel ('instagram' | 'combined').
 */
export function resolvePauseChannel(
  leadOrChannel?: Partial<ChannelLead> | MultiChannelType | string | null
): PauseChannelKey {
  if (!leadOrChannel) return 'combined';
  if (typeof leadOrChannel === 'string') {
    return leadOrChannel.trim().toLowerCase() === 'instagram' ? 'instagram' : 'combined';
  }
  if (leadOrChannel.channel === 'instagram') return 'instagram';
  if (leadOrChannel.channel === 'combined' || leadOrChannel.channel === 'email' || leadOrChannel.channel === 'facebook') {
    return 'combined';
  }
  if (
    Boolean(leadOrChannel.instagram?.trim()) &&
    !leadOrChannel.email?.trim() &&
    !leadOrChannel.facebook?.trim()
  ) {
    return 'instagram';
  }
  return 'combined';
}

function addCalendarDaysLocal(dateStr: string, days: number): string {
  const norm = toLocalDateString(dateStr) || getLocalTodayDateString();
  const [y, m, d] = norm.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  const ry = dt.getFullYear();
  const rm = String(dt.getMonth() + 1).padStart(2, '0');
  const rd = String(dt.getDate()).padStart(2, '0');
  return `${ry}-${rm}-${rd}`;
}

export function getCalendarDaysDiff(laterDateStr: string, earlierDateStr: string): number {
  const l = toLocalDateString(laterDateStr);
  const e = toLocalDateString(earlierDateStr);
  if (!l || !e) return 0;
  const [ly, lm, ld] = l.split('-').map(Number);
  const [ey, em, ed] = e.split('-').map(Number);
  const lMs = new Date(ly, lm - 1, ld).getTime();
  const eMs = new Date(ey, em - 1, ed).getTime();
  return Math.round((lMs - eMs) / (1000 * 60 * 60 * 24));
}

function isSundayLocal(dateStr: string): boolean {
  const norm = toLocalDateString(dateStr);
  if (!norm) return false;
  const [y, m, d] = norm.split('-').map(Number);
  return new Date(y, m - 1, d).getDay() === 0;
}

function isFrozenDirect(dateStr: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    const raw = localStorage.getItem('crm_pipeline_freeze_v1');
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.frozenDates) && parsed.frozenDates.includes(dateStr)) {
      return true;
    }
    if (parsed?.isFrozen && parsed?.frozenStartDate) {
      const todayStr = getLocalTodayDateString();
      if (dateStr >= parsed.frozenStartDate && dateStr <= todayStr) {
        return true;
      }
    }
  } catch {
    // ignore storage errors
  }
  return false;
}

function addWorkingDaysExcludingPause(
  startDateStr: string,
  workingDays: number,
  pausedDateSet: Set<string>
): string {
  let cursor = toLocalDateString(startDateStr) || getLocalTodayDateString();
  let remaining = workingDays;
  let guard = 0;
  while (remaining > 0 && guard < 365) {
    cursor = addCalendarDaysLocal(cursor, 1);
    guard++;
    if (!isSundayLocal(cursor) && !isFrozenDirect(cursor) && !pausedDateSet.has(cursor)) {
      remaining--;
    }
  }
  return cursor;
}

function normalizeChannelEntry(raw: any): ChannelPauseEntry {
  if (!raw || typeof raw !== 'object') return createEmptyChannelEntry();
  return {
    isPaused: Boolean(raw.isPaused),
    pausedAt: typeof raw.pausedAt === 'string' ? raw.pausedAt : undefined,
    pauseStartDate: typeof raw.pauseStartDate === 'string' ? raw.pauseStartDate : undefined,
    reason: typeof raw.reason === 'string' ? raw.reason : undefined,
    pausedDates: Array.isArray(raw.pausedDates) ? raw.pausedDates : [],
    pausedReasonsByDate:
      raw.pausedReasonsByDate && typeof raw.pausedReasonsByDate === 'object'
        ? { ...raw.pausedReasonsByDate }
        : {},
  };
}

function recomputeSummaryFields(
  channels: { instagram: ChannelPauseEntry; combined: ChannelPauseEntry },
  history: GlobalPausePeriod[]
): GlobalPauseState {
  const ig = channels.instagram;
  const comb = channels.combined;
  const bothPaused = ig.isPaused && comb.isPaused;

  const igDates = new Set(ig.pausedDates || []);
  const bothPausedDates = (comb.pausedDates || []).filter((d) => igDates.has(d));

  const combinedReasons: Record<string, string> = {};
  for (const d of bothPausedDates) {
    const rIg = ig.pausedReasonsByDate?.[d];
    const rComb = comb.pausedReasonsByDate?.[d];
    if (rIg && rComb && rIg !== rComb) {
      combinedReasons[d] = `IG: ${rIg} · Combined: ${rComb}`;
    } else if (rIg || rComb) {
      combinedReasons[d] = rIg || rComb;
    }
  }

  let combinedReasonSummary: string | undefined;
  if (bothPaused) {
    if (ig.reason && comb.reason && ig.reason !== comb.reason) {
      combinedReasonSummary = `IG: ${ig.reason} · Combined: ${comb.reason}`;
    } else {
      combinedReasonSummary = ig.reason || comb.reason;
    }
  }

  const pauseStartDate = bothPaused
    ? [ig.pauseStartDate, comb.pauseStartDate].filter(Boolean).sort().pop()
    : undefined;

  return {
    channels,
    isPaused: bothPaused,
    pausedAt: bothPaused ? ig.pausedAt || comb.pausedAt : undefined,
    pauseStartDate,
    reason: combinedReasonSummary,
    pausedDates: Array.from(new Set(bothPausedDates)).sort(),
    pausedReasonsByDate: combinedReasons,
    history,
  };
}

/**
 * Loads the current Global & Per-Channel Pause state from localStorage,
 * automatically migrating any legacy single-toggle global pause payload.
 */
export function getGlobalPauseState(): GlobalPauseState {
  try {
    if (typeof localStorage === 'undefined') {
      return createDefaultPauseState();
    }
    const raw = localStorage.getItem(GLOBAL_PAUSE_KEY);
    if (!raw) return createDefaultPauseState();
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      if (parsed.channels && typeof parsed.channels === 'object') {
        const channels = {
          instagram: normalizeChannelEntry(parsed.channels.instagram),
          combined: normalizeChannelEntry(parsed.channels.combined),
        };
        const history = Array.isArray(parsed.history) ? parsed.history : [];
        return recomputeSummaryFields(channels, history);
      }

      // Legacy single-pause migration: copy top-level global state into both channels
      const legacyEntry: ChannelPauseEntry = {
        isPaused: Boolean(parsed.isPaused),
        pausedAt: typeof parsed.pausedAt === 'string' ? parsed.pausedAt : undefined,
        pauseStartDate:
          typeof parsed.pauseStartDate === 'string' ? parsed.pauseStartDate : undefined,
        reason: typeof parsed.reason === 'string' ? parsed.reason : undefined,
        pausedDates: Array.isArray(parsed.pausedDates) ? [...parsed.pausedDates] : [],
        pausedReasonsByDate:
          parsed.pausedReasonsByDate && typeof parsed.pausedReasonsByDate === 'object'
            ? { ...parsed.pausedReasonsByDate }
            : {},
      };
      const channels = {
        instagram: { ...legacyEntry, pausedDates: [...legacyEntry.pausedDates], pausedReasonsByDate: { ...legacyEntry.pausedReasonsByDate } },
        combined: { ...legacyEntry, pausedDates: [...legacyEntry.pausedDates], pausedReasonsByDate: { ...legacyEntry.pausedReasonsByDate } },
      };
      const history = Array.isArray(parsed.history) ? parsed.history : [];
      return recomputeSummaryFields(channels, history);
    }
  } catch {
    // ignore parse errors
  }
  return createDefaultPauseState();
}

export function saveGlobalPauseState(state: GlobalPauseState): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(GLOBAL_PAUSE_KEY, JSON.stringify(state));
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('global_pause_changed', { detail: state }));
    }
  } catch {
    // ignore storage errors
  }
}

export function isChannelPauseActive(channel: PauseChannelKey): boolean {
  return getGlobalPauseState().channels[channel].isPaused;
}

export function isAnyChannelPaused(): boolean {
  const s = getGlobalPauseState();
  return s.channels.instagram.isPaused || s.channels.combined.isPaused;
}

export function areAllChannelsPaused(): boolean {
  const s = getGlobalPauseState();
  return s.channels.instagram.isPaused && s.channels.combined.isPaused;
}

export function isGlobalPauseActive(): boolean {
  return areAllChannelsPaused();
}

/**
 * Checks if a specific local YYYY-MM-DD date was paused for a specific channel.
 */
export function isDatePausedForChannel(
  dateStr: string,
  channel: PauseChannelKey,
  state: GlobalPauseState = getGlobalPauseState()
): boolean {
  const normalized = toLocalDateString(dateStr);
  if (!normalized) return false;
  const entry = state.channels[channel];
  if (!entry) return false;

  if (entry.pausedDates.includes(normalized)) {
    return true;
  }

  if (entry.isPaused && entry.pauseStartDate) {
    const todayStr = getLocalTodayDateString();
    if (normalized >= entry.pauseStartDate && normalized <= todayStr) {
      return true;
    }
  }

  return false;
}

/**
 * Checks if BOTH channels were paused on a specific date (whole day paused).
 */
export function isDatePaused(dateStr: string): boolean {
  const state = getGlobalPauseState();
  return (
    isDatePausedForChannel(dateStr, 'instagram', state) &&
    isDatePausedForChannel(dateStr, 'combined', state)
  );
}

export function getPauseReasonForDate(
  dateStr: string,
  channel?: PauseChannelKey,
  state: GlobalPauseState = getGlobalPauseState()
): string | undefined {
  const normalized = toLocalDateString(dateStr);
  if (!normalized) return undefined;

  if (channel) {
    const entry = state.channels[channel];
    if (!entry) return undefined;
    if (entry.pausedReasonsByDate[normalized]) {
      return entry.pausedReasonsByDate[normalized];
    }
    if (entry.isPaused && entry.pauseStartDate) {
      const todayStr = getLocalTodayDateString();
      if (normalized >= entry.pauseStartDate && normalized <= todayStr) {
        return entry.reason;
      }
    }
    return undefined;
  }

  const igR = getPauseReasonForDate(normalized, 'instagram', state);
  const combR = getPauseReasonForDate(normalized, 'combined', state);
  if (igR && combR && igR !== combR) {
    return `IG: ${igR} · Combined: ${combR}`;
  }
  return igR || combR;
}

export function getElapsedPauseDaysForChannel(
  channel: PauseChannelKey,
  state: GlobalPauseState = getGlobalPauseState(),
  todayStr = getLocalTodayDateString()
): number {
  const entry = state.channels[channel];
  if (!entry?.isPaused || !entry.pauseStartDate) return 0;
  return Math.max(0, getCalendarDaysDiff(todayStr, entry.pauseStartDate));
}

export function getElapsedPauseDays(
  state: GlobalPauseState = getGlobalPauseState(),
  todayStr = getLocalTodayDateString()
): number {
  if (!state.isPaused || !state.pauseStartDate) return 0;
  return Math.max(0, getCalendarDaysDiff(todayStr, state.pauseStartDate));
}

/**
 * Activates pause for a specific channel ('instagram' | 'combined') with an optional reason.
 */
export function activateChannelPause(
  channel: PauseChannelKey,
  reason?: string
): GlobalPauseState {
  const current = getGlobalPauseState();
  const todayStr = getLocalTodayDateString();
  const nowIso = new Date().toISOString();
  const cleanReason = reason?.trim() || undefined;
  const entry = current.channels[channel];

  const updatedReasons = { ...(entry.pausedReasonsByDate || {}) };
  if (cleanReason) {
    updatedReasons[todayStr] = cleanReason;
  }

  const nextEntry: ChannelPauseEntry = {
    isPaused: true,
    pausedAt: entry.isPaused && entry.pausedAt ? entry.pausedAt : nowIso,
    pauseStartDate: entry.isPaused && entry.pauseStartDate ? entry.pauseStartDate : todayStr,
    reason: cleanReason ?? entry.reason,
    pausedDates: entry.pausedDates || [],
    pausedReasonsByDate: updatedReasons,
  };

  const nextChannels = {
    ...current.channels,
    [channel]: nextEntry,
  };

  const updated = recomputeSummaryFields(nextChannels, current.history || []);
  saveGlobalPauseState(updated);
  return updated;
}

/**
 * Activates pause across BOTH channels at once (backward-compatibility helper).
 */
export function activateGlobalPause(reason?: string): GlobalPauseState {
  activateChannelPause('instagram', reason);
  return activateChannelPause('combined', reason);
}

function isLeadActiveForVacationShift(lead: ChannelLead): boolean {
  if (!lead || lead.isArchived) return false;
  if (lead.permanent_suppression || lead.isCompleted) return false;
  if (lead.cadenceStatus === 'cancelled' || lead.cadenceStatus === 'completed') return false;
  if (lead.reply_date || lead.repliedAt) return false;

  const rawStatus = String(lead.leadStatus || '').trim().toLowerCase();
  if (OUT_OF_SEQUENCE_STATUSES.has(rawStatus)) return false;

  const rawOutcome = String(lead.outcome || '').trim().toLowerCase();
  if (rawOutcome === 'hostile' || rawOutcome === 'rejected') return false;

  return true;
}

/**
 * Pushes active `dueDate` fields (`scheduledDate`, `followup1Date`, `followup2Date`,
 * `followup3Date`, and optional `dueDate`) forward by `pausedDays` for leads matching
 * optional `targetChannel` (or all active leads if omitted).
 * Never mutates already-sent historical dates (`initialSentDate`, `followup*SentDate`).
 */
export function shiftLeadsForPausedDays(
  leads: ChannelLead[],
  pausedDays: number,
  priorPausedDates: string[] = [],
  targetChannel?: PauseChannelKey
): { updatedLeads: ChannelLead[]; shiftedCount: number } {
  if (pausedDays <= 0 || leads.length === 0) {
    return { updatedLeads: leads, shiftedCount: 0 };
  }

  const pausedSet = new Set(priorPausedDates);
  let shiftedCount = 0;

  const updatedLeads = leads.map((lead) => {
    if (targetChannel && resolvePauseChannel(lead) !== targetChannel) {
      return lead;
    }
    if (!isLeadActiveForVacationShift(lead)) {
      return lead;
    }

    let fuCount =
      typeof lead.followupCount === 'number' && !Number.isNaN(lead.followupCount)
        ? lead.followupCount
        : 0;
    if (lead.followup3SentDate) fuCount = Math.max(fuCount, 3);
    else if (lead.followup2SentDate) fuCount = Math.max(fuCount, 2);
    else if (lead.followup1SentDate) fuCount = Math.max(fuCount, 1);

    const rawStatus = String(lead.status || '').trim().toLowerCase();
    const rawLeadStatus = String(lead.leadStatus || '').trim().toLowerCase();
    const normInitial = toLocalDateString(lead.initialSentDate);
    const normDmSentAt = toLocalDateString(lead.dmSentAt);
    const normDispatchDate = toLocalDateString(lead.dispatchDate);
    const normDispatchedAt = toLocalDateString(lead.dispatchedAt);
    const normLastContact = toLocalDateString(lead.lastContactDate);

    const hasInitialSent = Boolean(
      normInitial ||
        lead.dmSent ||
        rawStatus === 'dispatched' ||
        rawStatus === 'sent' ||
        rawStatus === 'mockup_sent' ||
        rawLeadStatus === 'contacted' ||
        rawLeadStatus === 'waiting_reply' ||
        rawLeadStatus === 'seen' ||
        normDmSentAt ||
        normDispatchDate ||
        normDispatchedAt ||
        fuCount > 0
    );

    if (hasInitialSent && (lead.channel === 'instagram' || fuCount >= 3)) {
      return lead;
    }

    const next: ChannelLead = { ...lead };
    let changed = false;

    if (!hasInitialSent) {
      const normScheduled = toLocalDateString(lead.scheduledDate);
      if (normScheduled) {
        next.scheduledDate = addCalendarDaysLocal(normScheduled, pausedDays);
        changed = true;
      }
      if (lead.channel !== 'instagram') {
        const normF1 = toLocalDateString(lead.followup1Date);
        if (normF1) {
          next.followup1Date = addCalendarDaysLocal(normF1, pausedDays);
          changed = true;
        }
        const normF2 = toLocalDateString(lead.followup2Date);
        if (normF2) {
          next.followup2Date = addCalendarDaysLocal(normF2, pausedDays);
          changed = true;
        }
        const normF3 = toLocalDateString(lead.followup3Date);
        if (normF3) {
          next.followup3Date = addCalendarDaysLocal(normF3, pausedDays);
          changed = true;
        }
      }
    } else {
      const baseInitial =
        normInitial ||
        normDmSentAt ||
        normDispatchDate ||
        normDispatchedAt ||
        normLastContact ||
        toLocalDateString(lead.createdAt);

      if (fuCount === 0 && !lead.followup1SentDate) {
        const curF1 =
          toLocalDateString(lead.followup1Date) ||
          (baseInitial ? addWorkingDaysExcludingPause(baseInitial, 4, pausedSet) : null);
        if (curF1) {
          next.followup1Date = addCalendarDaysLocal(curF1, pausedDays);
          changed = true;
        }
      }

      if (fuCount <= 1 && !lead.followup2SentDate) {
        const curF2 =
          toLocalDateString(lead.followup2Date) ||
          (baseInitial ? addWorkingDaysExcludingPause(baseInitial, 8, pausedSet) : null);
        if (curF2) {
          next.followup2Date = addCalendarDaysLocal(curF2, pausedDays);
          changed = true;
        }
      }

      if (fuCount <= 2 && !lead.followup3SentDate) {
        const curF3 =
          toLocalDateString(lead.followup3Date) ||
          (baseInitial ? addWorkingDaysExcludingPause(baseInitial, 14, pausedSet) : null);
        if (curF3) {
          next.followup3Date = addCalendarDaysLocal(curF3, pausedDays);
          changed = true;
        }
      }
    }

    const customDue = toLocalDateString((lead as ChannelLead & { dueDate?: string }).dueDate);
    if (customDue) {
      (next as ChannelLead & { dueDate?: string }).dueDate = addCalendarDaysLocal(
        customDue,
        pausedDays
      );
      changed = true;
    }

    if (changed) {
      next.system_version = resolveLeadSystemVersion(next);
      shiftedCount += 1;
      return next;
    }
    return lead;
  });

  return { updatedLeads, shiftedCount };
}

/**
 * Resumes outreach for a single channel ('instagram' | 'combined'):
 * 1. Calculates exact calendar days elapsed since that channel's pauseStartDate.
 * 2. Marks all elapsed paused days ([pauseStartDate, todayStr)) as Paused/Protected for that channel.
 * 3. Shifts ONLY that channel's active leads' due dates forward by `pausedDays`.
 */
export function resumeChannelPauseAndShiftLeads(
  channel: PauseChannelKey,
  channelLeads: ChannelLead[],
  todayStr = getLocalTodayDateString()
): {
  state: GlobalPauseState;
  pausedDays: number;
  shiftedCount: number;
  updatedLeads: ChannelLead[];
  reason?: string;
} {
  const current = getGlobalPauseState();
  const entry = current.channels[channel];
  const nowIso = new Date().toISOString();
  const startDate = entry.pauseStartDate || todayStr;
  const pausedDays = entry.isPaused ? Math.max(0, getCalendarDaysDiff(todayStr, startDate)) : 0;

  const priorPausedDates = [...(entry.pausedDates || [])];
  const nextPausedDateSet = new Set(priorPausedDates);
  const nextReasonsByDate = { ...(entry.pausedReasonsByDate || {}) };

  if (pausedDays > 0) {
    for (let i = 0; i < pausedDays; i++) {
      const d = addCalendarDaysLocal(startDate, i);
      nextPausedDateSet.add(d);
      if (entry.reason) {
        nextReasonsByDate[d] = entry.reason;
      }
    }
  } else {
    if (!priorPausedDates.includes(todayStr)) {
      delete nextReasonsByDate[todayStr];
    }
  }

  const shifted = shiftLeadsForPausedDays(channelLeads, pausedDays, priorPausedDates, channel);

  const nextHistory = [...(current.history || [])];
  if (entry.isPaused) {
    nextHistory.unshift({
      channel,
      startDate,
      endDate: pausedDays > 0 ? addCalendarDaysLocal(todayStr, -1) : startDate,
      pausedAt: entry.pausedAt || nowIso,
      resumedAt: nowIso,
      reason: entry.reason,
      daysShifted: pausedDays,
    });
  }

  const nextEntry: ChannelPauseEntry = {
    isPaused: false,
    pausedAt: undefined,
    pauseStartDate: undefined,
    reason: undefined,
    pausedDates: Array.from(nextPausedDateSet).sort(),
    pausedReasonsByDate: nextReasonsByDate,
  };

  const nextChannels = {
    ...current.channels,
    [channel]: nextEntry,
  };

  const updatedState = recomputeSummaryFields(nextChannels, nextHistory.slice(0, 60));
  saveGlobalPauseState(updatedState);

  return {
    state: updatedState,
    pausedDays,
    shiftedCount: shifted.shiftedCount,
    updatedLeads: shifted.updatedLeads,
    reason: entry.reason,
  };
}

/**
 * Resumes both channels at once (backward-compatibility wrapper).
 */
export function resumeGlobalPauseAndShiftLeads(
  combinedLeads: ChannelLead[],
  instagramLeads: ChannelLead[],
  todayStr = getLocalTodayDateString()
): {
  state: GlobalPauseState;
  pausedDays: number;
  shiftedCount: number;
  nextCombined: ChannelLead[];
  nextInstagram: ChannelLead[];
  reason?: string;
} {
  const combRes = resumeChannelPauseAndShiftLeads('combined', combinedLeads, todayStr);
  const igRes = resumeChannelPauseAndShiftLeads('instagram', instagramLeads, todayStr);

  return {
    state: igRes.state,
    pausedDays: Math.max(combRes.pausedDays, igRes.pausedDays),
    shiftedCount: combRes.shiftedCount + igRes.shiftedCount,
    nextCombined: combRes.updatedLeads,
    nextInstagram: igRes.updatedLeads,
    reason: igRes.reason || combRes.reason,
  };
}
