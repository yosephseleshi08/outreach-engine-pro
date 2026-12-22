import { ChannelLead, MultiChannelType } from '../types';
import { getStrictVoiceTypeForId, isValidWorkspaceVoiceType } from './voiceTypeEngine';
import { getLeadInstagram, getLeadFacebook } from './channelStorage';
import {
  addCadenceDays,
  isLocalSunday,
  isDateFrozenDirect,
  shiftDueDateOffRestDay,
} from './leadLifecycle';
export { addCadenceDays };
import {
  appendDispatchEntry,
  resolveLeadDispatchChannel,
  SYSTEM_VERSION_CUTOFF_DATE,
  getLeadDay0Date,
  resolveLeadSystemVersion,
} from './dispatchLog';
export { SYSTEM_VERSION_CUTOFF_DATE, getLeadDay0Date, resolveLeadSystemVersion };
import { lockObligationOnFirstDispatch } from './dailyObligation';
import {
  isLeadOutOfAutomatedSequence,
  isLeadPermanentlySuppressed,
  isLeadSuppressedAcrossChannels,
  isProtectedPostReplyStatus,
  isTerminalLeadStatus,
} from './salesPipeline';
import {
  isChannelPauseActive,
  isDatePaused,
  isDatePausedForChannel,
  PauseChannelKey,
  resolvePauseChannel,
} from './globalPause';

/**
 * Returns today's date formatted as YYYY-MM-DD strictly in user's local timezone
 */
export function getLocalTodayStr(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Returns tomorrow's date formatted as YYYY-MM-DD strictly in user's local timezone
 */
export function getLocalTomorrowStr(): string {
  const now = new Date();
  now.setDate(now.getDate() + 1);
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// Backward-compatibility alias
export const getTodayStr = getLocalTodayStr;

/**
 * Normalizes any date format (YYYY-MM-DD, ISO timestamps, Date objects, MM/DD/YYYY, YYYY/MM/DD)
 * into a clean YYYY-MM-DD string with no time component.
 * Strips time from ISO strings (e.g. "2026-11-24T00:00:00.000Z" -> "2026-11-24") without UTC shifting.
 */
export function normalizeToLocalDateStr(rawInput?: string | Date | null): string | null {
  if (!rawInput) return null;

  if (rawInput instanceof Date) {
    if (isNaN(rawInput.getTime())) return null;
    const y = rawInput.getFullYear();
    const m = String(rawInput.getMonth() + 1).padStart(2, '0');
    const d = String(rawInput.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  const str = String(rawInput).trim();
  if (!str) return null;

  // 1. Plain local date format or ISO timestamp: strip 'T...' time component directly
  const strippedT = str.includes('T') ? str.split('T')[0].trim() : str;
  if (/^\d{4}-\d{2}-\d{2}$/.test(strippedT)) {
    return strippedT;
  }

  // 2. Date with space and time prefix (e.g., "2026-11-24 14:30:00")
  const spaceTimeMatch = str.match(/^(\d{4}-\d{2}-\d{2})\s+/);
  if (spaceTimeMatch) {
    return spaceTimeMatch[1];
  }

  // 3. US format (MM/DD/YYYY or M/D/YYYY)
  const mdyMatch = str.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (mdyMatch) {
    const m = String(parseInt(mdyMatch[1], 10)).padStart(2, '0');
    const d = String(parseInt(mdyMatch[2], 10)).padStart(2, '0');
    const y = mdyMatch[3];
    return `${y}-${m}-${d}`;
  }

  // 4. Standard date prefix (YYYY/MM/DD or YYYY.MM.DD)
  const ymdMatch = str.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (ymdMatch) {
    const y = ymdMatch[1];
    const m = String(parseInt(ymdMatch[2], 10)).padStart(2, '0');
    const d = String(parseInt(ymdMatch[3], 10)).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  // 5. Fallback: parse through Date object using local calendar getters
  const parsed = new Date(str);
  if (!isNaN(parsed.getTime())) {
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const d = String(parsed.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  return null;
}

/**
 * Strips any time component or converts Date objects into a clean YYYY-MM-DD string.
 */
export function toCleanDateStr(rawInput?: unknown): string | null {
  if (!rawInput) return null;
  if (rawInput instanceof Date) {
    return normalizeToLocalDateStr(rawInput);
  }
  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    if (!trimmed) return null;
    const stripped = trimmed.split('T')[0].trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(stripped)) {
      return stripped;
    }
    return normalizeToLocalDateStr(trimmed);
  }
  return null;
}

/**
 * Adds exact days to a date string using local calendar math
 */
export function addDays(dateStr: string, days: number): string {
  const normalized = normalizeToLocalDateStr(dateStr) || getLocalTodayStr();
  const parts = normalized.split('-');
  const year = parseInt(parts[0], 10);
  const month = parseInt(parts[1], 10) - 1;
  const day = parseInt(parts[2], 10);

  const d = new Date(year, month, day);
  d.setDate(d.getDate() + days);

  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dt = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dt}`;
}

/**
 * Adds N working days to a start date (Day 0), skipping Sundays and any Freeze Days.
 * Example (with no freeze days):
 * - Day 0: 2026-11-27 (Fri) -> Day 4: 2026-12-02, Day 8: 2026-12-07, Day 14: 2026-12-14
 */
export function addWorkingDays(
  startDateStr: string,
  workingDays: number,
  channel?: PauseChannelKey
): string {
  const normStart = normalizeToLocalDateStr(startDateStr) || getLocalTodayStr();
  if (workingDays <= 0) {
    return shiftDueDateOffRestDay(normStart, undefined, channel);
  }

  let cursor = normStart;
  let remaining = workingDays;
  let guard = 0;

  while (remaining > 0 && guard < 365) {
    cursor = addDays(cursor, 1);
    guard++;
    const paused = channel ? isDatePausedForChannel(cursor, channel) : isDatePaused(cursor);
    if (!isLocalSunday(cursor) && !isDateFrozenDirect(cursor) && !paused) {
      remaining--;
    }
  }

  return cursor;
}

/**
 * Calculates Day 4, Day 8, and Day 14 follow-up dates from a Day 0 start date
 * using working days (skipping Sundays and any Freeze Days).
 */
export function calculateCadenceFollowupDates(
  day0DateStr: string,
  channel?: PauseChannelKey
): {
  followup1Date: string;
  followup2Date: string;
  followup3Date: string;
} {
  const norm = normalizeToLocalDateStr(day0DateStr) || getLocalTodayStr();
  return {
    followup1Date: addWorkingDays(norm, 4, channel),
    followup2Date: addWorkingDays(norm, 8, channel),
    followup3Date: addWorkingDays(norm, 14, channel),
  };
}

/**
 * Returns integer days difference from today:
 * positive = in future, 0 = today, negative = in past (overdue)
 */
export function getDayDifference(targetDateStr: string, fromDateStr = getLocalTodayStr()): number {
  const normalizedTarget = normalizeToLocalDateStr(targetDateStr);
  const normalizedFrom = normalizeToLocalDateStr(fromDateStr);
  if (!normalizedTarget || !normalizedFrom) return 0;

  const p1 = normalizedTarget.split('-').map(Number);
  const p2 = normalizedFrom.split('-').map(Number);

  const d1 = new Date(p1[0], p1[1] - 1, p1[2]).getTime();
  const d2 = new Date(p2[0], p2[1] - 1, p2[2]).getTime();

  return Math.round((d1 - d2) / (1000 * 60 * 60 * 24));
}

/**
 * Checks if target date matches the user's local timezone today
 */
export function isDateToday(dateStr?: string | null): boolean {
  if (!dateStr) return false;
  const normalized = normalizeToLocalDateStr(dateStr);
  return normalized === getLocalTodayStr();
}

/**
 * Checks if target date is before today in the user's local timezone
 */
export function isDateOverdue(dateStr?: string | null): boolean {
  if (!dateStr) return false;
  const normalized = normalizeToLocalDateStr(dateStr);
  if (!normalized) return false;
  return normalized < getLocalTodayStr();
}

/**
 * Non-Destructive Daily Queue Dismissal:
 * Stamps dismissedDate with today's local date so lead is hidden for today only.
 * The lead remains safely preserved in the database and Leads tab.
 */
export function dismissLeadForToday(lead: ChannelLead): ChannelLead {
  return {
    ...lead,
    dismissedDate: getLocalTodayStr(),
  };
}

/**
 * Restores a previously dismissed lead back to the daily queue.
 */
export function restoreDismissedLead(lead: ChannelLead): ChannelLead {
  return {
    ...lead,
    dismissedDate: undefined,
  };
}

/**
 * Checks if a lead was dismissed for today's local date
 */
export function isLeadDismissedToday(lead: ChannelLead): boolean {
  if (!lead.dismissedDate) return false;
  return normalizeToLocalDateStr(lead.dismissedDate) === getLocalTodayStr();
}

/**
 * Instagram leads are strictly 1-touch (Day 0 Initial DM only; no D4/D8/D14 follow-ups).
 * Combined/Email leads keep the 4-step D0/D4/D8/D14 cadence.
 */
export function isSingleTouchInstagram(lead?: Partial<ChannelLead> | null): boolean {
  if (!lead) return false;
  return Boolean(lead.channel === 'instagram' || getLeadInstagram(lead as ChannelLead));
}

/**
 * Cadence Transition: Mark initial outreach as Sent.
 * - Instagram: 1-touch only -> completes Day 0 directly to 'closed_no_reply' with no follow-up dates.
 * - Email/Combined: automatically schedules Closed-System 4/8/14 Follow-Up timeline.
 */
export function markInitialSent(lead: ChannelLead, sentDate = getLocalTodayStr()): ChannelLead {
  const normSentDate = normalizeToLocalDateStr(sentDate) || getLocalTodayStr();
  const nowIso = new Date().toISOString();

  lockObligationOnFirstDispatch(normSentDate);
  appendDispatchEntry({
    leadId: lead.id,
    leadName: lead.name,
    channel: resolveLeadDispatchChannel(lead),
    step: 'D0',
    localDate: normSentDate,
    timestamp: nowIso,
    source: 'live',
  });

  if (isSingleTouchInstagram(lead)) {
    const isProtectedOrTerminal =
      isProtectedPostReplyStatus(lead.leadStatus) || isTerminalLeadStatus(lead.leadStatus);

    const nextLead: ChannelLead = {
      ...lead,
      initialSentDate: normSentDate,
      dispatchDate: normSentDate,
      dispatchedAt: lead.dmSentAt || nowIso,
      status: 'dispatched',
      dmSent: true,
      dmSentAt: lead.dmSentAt || nowIso,
      followup1Date: lead.followup1SentDate ? lead.followup1Date : undefined,
      followup2Date: lead.followup2SentDate ? lead.followup2Date : undefined,
      followup3Date: lead.followup3SentDate ? lead.followup3Date : undefined,
      followupCount:
        typeof lead.followupCount === 'number' && lead.followupCount > 0 ? lead.followupCount : 0,
      scheduledDate: undefined,
      leadStatus: isProtectedOrTerminal ? lead.leadStatus : 'closed_no_reply',
      cadenceStatus: 'completed',
      cancelledReason: undefined,
      cancelledAt: undefined,
      isCompleted: true,
      completedAt: lead.completedAt || nowIso,
      dismissedDate: undefined,
    };
    return {
      ...nextLead,
      system_version: resolveLeadSystemVersion(nextLead),
    };
  }

  const existingFu1 = normalizeToLocalDateStr(lead.followup1Date);
  const existingFu2 = normalizeToLocalDateStr(lead.followup2Date);
  const existingFu3 = normalizeToLocalDateStr(lead.followup3Date);
  const calculated = calculateCadenceFollowupDates(normSentDate, resolvePauseChannel(lead));
  const fu1 = existingFu1 || calculated.followup1Date;
  const fu2 = existingFu2 || calculated.followup2Date;
  const fu3 = existingFu3 || calculated.followup3Date;

  const nextLead: ChannelLead = {
    ...lead,
    initialSentDate: normSentDate,
    dispatchDate: normSentDate,
    dispatchedAt: lead.dmSentAt || nowIso,
    status: 'dispatched',
    dmSent: true,
    dmSentAt: lead.dmSentAt || nowIso,
    followup1Date: fu1,
    followup2Date: fu2,
    followup3Date: fu3,
    followupCount: 0,
    leadStatus:
      isProtectedPostReplyStatus(lead.leadStatus) || isTerminalLeadStatus(lead.leadStatus)
        ? lead.leadStatus
        : 'contacted',
    cadenceStatus: 'running',
    cancelledReason: undefined,
    cancelledAt: undefined,
    isCompleted: false,
    dismissedDate: undefined, // Clear dismissal on action
  };
  return {
    ...nextLead,
    system_version: resolveLeadSystemVersion(nextLead),
  };
}

/**
 * Returns the base outreach contact date for a lead.
 * Prefers initialSentDate, then lastContactDate, dmSentAt, createdAt, or scheduledDate.
 */
export function getLeadBaseContactDate(lead: ChannelLead): string {
  return (
    normalizeToLocalDateStr(lead.initialSentDate) ||
    normalizeToLocalDateStr(lead.lastContactDate) ||
    normalizeToLocalDateStr(lead.dmSentAt) ||
    normalizeToLocalDateStr(lead.createdAt) ||
    normalizeToLocalDateStr(lead.scheduledDate) ||
    getLocalTodayStr()
  );
}

/**
 * Calculates days elapsed since the lead's initial outreach or contact
 */
export function getDaysSinceContact(lead: ChannelLead, today = getLocalTodayStr()): number {
  const baseDate = getLeadBaseContactDate(lead);
  const diff = getDayDifference(baseDate, today);
  return Math.max(0, -diff);
}

/**
 * Cadence Transition: Mark a follow-up step as Sent (Step 1 = Day 4, Step 2 = Day 8, Step 3 = Day 14).
 */
export function markFollowupSent(
  lead: ChannelLead,
  step: 1 | 2 | 3,
  sentDate = getLocalTodayStr()
): ChannelLead {
  const normSentDate = normalizeToLocalDateStr(sentDate) || getLocalTodayStr();

  const nowIso = new Date().toISOString();
  const dispatchStep = step === 1 ? 'D4' : step === 2 ? 'D8' : 'D14';

  lockObligationOnFirstDispatch(normSentDate);
  appendDispatchEntry({
    leadId: lead.id,
    leadName: lead.name,
    channel: resolveLeadDispatchChannel(lead),
    step: dispatchStep,
    localDate: normSentDate,
    timestamp: nowIso,
    source: 'live',
  });

  if (step === 1) {
    return {
      ...lead,
      followup1SentDate: normSentDate,
      dispatchDate: normSentDate,
      dispatchedAt: nowIso,
      status: 'dispatched',
      followupCount: 1,
      leadStatus:
        isProtectedPostReplyStatus(lead.leadStatus) || isTerminalLeadStatus(lead.leadStatus)
          ? lead.leadStatus
          : 'contacted',
      cadenceStatus: 'running',
      isCompleted: false,
      dismissedDate: undefined,
    };
  }

  if (step === 2) {
    return {
      ...lead,
      followup2SentDate: normSentDate,
      dispatchDate: normSentDate,
      dispatchedAt: nowIso,
      status: 'dispatched',
      followupCount: 2,
      leadStatus:
        isProtectedPostReplyStatus(lead.leadStatus) || isTerminalLeadStatus(lead.leadStatus)
          ? lead.leadStatus
          : 'contacted',
      cadenceStatus: 'running',
      isCompleted: false,
      dismissedDate: undefined,
    };
  }

  // Step 3: Final Day 14 touchpoint done - Auto-Close Guard applies ONLY to 'contacted' leads
  const currentRawStatus = String(lead.leadStatus || '').trim().toLowerCase();
  const shouldAutoClose =
    !currentRawStatus ||
    currentRawStatus === 'contacted' ||
    currentRawStatus === 'uncontacted' ||
    currentRawStatus === 'waiting_reply' ||
    currentRawStatus === 'seen' ||
    currentRawStatus === 'not_sent' ||
    currentRawStatus === 'completed';

  return {
    ...lead,
    followup3SentDate: normSentDate,
    dispatchDate: normSentDate,
    dispatchedAt: nowIso,
    status: 'dispatched',
    followupCount: 3,
    leadStatus: shouldAutoClose ? 'closed_no_reply' : lead.leadStatus,
    cadenceStatus: 'completed',
    isCompleted: true,
    completedAt: nowIso,
    dismissedDate: undefined,
  };
}

/**
 * Cadence Transition: Mark lead as Replied and permanently exit automated sequences.
 */
export function markLeadReplied(lead: ChannelLead): ChannelLead {
  const todayStr = getLocalTodayStr();
  return {
    ...lead,
    leadStatus: 'replied',
    cadenceStatus: 'completed',
    isCompleted: true,
    completedAt: new Date().toISOString(),
    repliedAt: new Date().toISOString(),
    reply_date: lead.reply_date || todayStr,
    reply_channel: lead.reply_channel || (lead.channel === 'instagram' ? 'instagram' : 'email'),
    scheduledDate: undefined,
    followup1Date: lead.followup1SentDate ? lead.followup1Date : undefined,
    followup2Date: lead.followup2SentDate ? lead.followup2Date : undefined,
    followup3Date: lead.followup3SentDate ? lead.followup3Date : undefined,
    dismissedDate: undefined,
  };
}

/**
 * Toggles the 'Seen' indicator for a lead while keeping follow-up timers and 'contacted' status intact.
 */
export function toggleLeadSeen(lead: ChannelLead): ChannelLead {
  const nextSeen = !lead.isSeen;
  return {
    ...lead,
    isSeen: nextSeen,
  };
}

/**
 * Checks if a lead's initial outreach was marked sent today in the user's local timezone.
 */
export function isInitialSentToday(lead: ChannelLead, today = getLocalTodayStr()): boolean {
  if (!lead.initialSentDate) return false;
  return normalizeToLocalDateStr(lead.initialSentDate) === today;
}

/**
 * Resolves the effective initial outreach sent date (YYYY-MM-DD in local timezone)
 * from initialSentDate or fallback sent timestamps when initial outreach was already logged.
 */
export function getEffectiveInitialSentDate(lead: ChannelLead): string | null {
  const normInitial = normalizeToLocalDateStr(lead.initialSentDate);
  if (normInitial) return normInitial;

  const fuCount =
    typeof lead.followupCount === 'number' && !Number.isNaN(lead.followupCount)
      ? lead.followupCount
      : 0;
  const f1Sent = normalizeToLocalDateStr(lead.followup1SentDate);
  const f2Sent = normalizeToLocalDateStr(lead.followup2SentDate);
  const f3Sent = normalizeToLocalDateStr(lead.followup3SentDate);
  const normDmSentAt = normalizeToLocalDateStr(lead.dmSentAt);
  const normDispatchDate = normalizeToLocalDateStr(lead.dispatchDate);
  const normDispatchedAt = normalizeToLocalDateStr(lead.dispatchedAt);
  const normLastContact = normalizeToLocalDateStr(lead.lastContactDate);
  const normFirstContact = normalizeToLocalDateStr((lead as any).dateFirstContact);
  const normF1Date = normalizeToLocalDateStr(lead.followup1Date);
  const normF2Date = normalizeToLocalDateStr(lead.followup2Date);
  const normF3Date = normalizeToLocalDateStr(lead.followup3Date);

  const rawStatus = String(lead.status || '').trim().toLowerCase();
  const rawLeadStatus = String(lead.leadStatus || '').trim().toLowerCase();

  const hasSentSignal = Boolean(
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
      normLastContact ||
      normFirstContact ||
      fuCount > 0 ||
      f1Sent ||
      f2Sent ||
      f3Sent
  );

  if (!hasSentSignal) return null;

  if (fuCount > 0 || f1Sent || f2Sent || f3Sent) {
    return (
      normDmSentAt ||
      normFirstContact ||
      (f1Sent ? addDays(f1Sent, -4) : null) ||
      (f2Sent ? addDays(f2Sent, -8) : null) ||
      (f3Sent ? addDays(f3Sent, -14) : null) ||
      (normF1Date ? addDays(normF1Date, -4) : null) ||
      (normF2Date ? addDays(normF2Date, -8) : null) ||
      (normF3Date ? addDays(normF3Date, -14) : null) ||
      normDispatchDate ||
      normDispatchedAt ||
      normLastContact ||
      null
    );
  }

  return (
    normDispatchDate ||
    normDmSentAt ||
    normDispatchedAt ||
    normLastContact ||
    normFirstContact ||
    (normF1Date ? addDays(normF1Date, -4) : null) ||
    (normF2Date ? addDays(normF2Date, -8) : null) ||
    (normF3Date ? addDays(normF3Date, -14) : null) ||
    null
  );
}

export interface ResolvedCadenceStep {
  stageNumber: 0 | 4 | 8 | 14 | null;
  step: 0 | 1 | 2 | 3 | null;
  daysSinceInitial: number;
  effectiveInitialSentDate: string | null;
  isFollowupDue: boolean;
}

/**
 * Calculates the lead's actual current cadence step based on exact days passed since initialSentDate
 * and followupCount. Only exact Day 4, Day 8, or Day 14 touchpoints are due; all other days stay
 * hidden until the next exact cadence day arrives.
 */
export function resolveLeadCadenceStep(
  lead: ChannelLead,
  today = getLocalTodayStr()
): ResolvedCadenceStep {
  const effectiveInitial = getEffectiveInitialSentDate(lead);

  if (
    isChannelPauseActive(resolvePauseChannel(lead)) ||
    isLeadOutOfAutomatedSequence(lead) ||
    isLeadSuppressedAcrossChannels(lead)
  ) {
    const days = effectiveInitial ? Math.max(0, getDayDifference(today, effectiveInitial)) : 0;
    return {
      stageNumber: null,
      step: null,
      daysSinceInitial: days,
      effectiveInitialSentDate: effectiveInitial,
      isFollowupDue: false,
    };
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

  const hasInitialSentFlag = Boolean(
    effectiveInitial ||
      lead.dmSent ||
      rawStatus === 'dispatched' ||
      rawStatus === 'sent' ||
      rawStatus === 'mockup_sent' ||
      rawLeadStatus === 'contacted' ||
      rawLeadStatus === 'waiting_reply' ||
      rawLeadStatus === 'seen' ||
      fuCount > 0
  );

  // Day 0 = Initial DM (no initialSentDate / sent signal exists)
  if (!hasInitialSentFlag) {
    return {
      stageNumber: 0,
      step: 0,
      daysSinceInitial: 0,
      effectiveInitialSentDate: null,
      isFollowupDue: false,
    };
  }

  // Instagram = single D0 touch only (once sent, never queued for D4/D8/D14)
  if (isSingleTouchInstagram(lead)) {
    const days = effectiveInitial ? Math.max(0, getDayDifference(today, effectiveInitial)) : 0;
    return {
      stageNumber: null,
      step: null,
      daysSinceInitial: days,
      effectiveInitialSentDate: effectiveInitial,
      isFollowupDue: false,
    };
  }

  if (fuCount >= 3) {
    const days = effectiveInitial ? Math.max(0, getDayDifference(today, effectiveInitial)) : 14;
    return {
      stageNumber: null,
      step: null,
      daysSinceInitial: days,
      effectiveInitialSentDate: effectiveInitial,
      isFollowupDue: false,
    };
  }

  if (effectiveInitial) {
    const rawDiff = getDayDifference(today, effectiveInitial);
    if (rawDiff < 0) {
      return {
        stageNumber: null,
        step: null,
        daysSinceInitial: 0,
        effectiveInitialSentDate: effectiveInitial,
        isFollowupDue: false,
      };
    }
  }

  const daysSinceInitial = effectiveInitial
    ? Math.max(0, getDayDifference(today, effectiveInitial))
    : fuCount === 0
    ? 4
    : fuCount === 1
    ? 8
    : 14;

  const normF1Date = normalizeToLocalDateStr(lead.followup1Date);
  const normF2Date = normalizeToLocalDateStr(lead.followup2Date);
  const normF3Date = normalizeToLocalDateStr(lead.followup3Date);

  // Day 14 = explicit followup3Date match (when stored) OR exact 14 days passed, with followupCount <= 2
  const isDay14Due = normF3Date ? today === normF3Date : daysSinceInitial === 14;
  if (isDay14Due && fuCount <= 2) {
    return {
      stageNumber: 14,
      step: 3,
      daysSinceInitial,
      effectiveInitialSentDate: effectiveInitial,
      isFollowupDue: true,
    };
  }

  // Day 8 = explicit followup2Date match (when stored) OR exact 8 days passed, with followupCount <= 1
  const isDay8Due = normF2Date ? today === normF2Date : daysSinceInitial === 8;
  if (isDay8Due && fuCount <= 1) {
    return {
      stageNumber: 8,
      step: 2,
      daysSinceInitial,
      effectiveInitialSentDate: effectiveInitial,
      isFollowupDue: true,
    };
  }

  // Day 4 = explicit followup1Date match (when stored) OR exact 4 days passed, with followupCount === 0
  const isDay4Due = normF1Date ? today === normF1Date : daysSinceInitial === 4;
  if (isDay4Due && fuCount === 0) {
    return {
      stageNumber: 4,
      step: 1,
      daysSinceInitial,
      effectiveInitialSentDate: effectiveInitial,
      isFollowupDue: true,
    };
  }

  // Non-cadence days stay hidden until the next exact cadence day (4, 8, or 14)
  return {
    stageNumber: null,
    step: null,
    daysSinceInitial,
    effectiveInitialSentDate: effectiveInitial,
    isFollowupDue: false,
  };
}

/**
 * Day 4 Follow-Up (Value Check-In):
 * True when resolved cadence step is exact Day 4 (4 days passed and followupCount === 0).
 */
export function isDay4FollowupDue(lead: ChannelLead, today = getLocalTodayStr()): boolean {
  return resolveLeadCadenceStep(lead, today).stageNumber === 4;
}

/**
 * Day 8 Follow-Up (Social Proof / Quick Bump):
 * True when resolved cadence step is exact Day 8 (8 days passed and followupCount <= 1).
 */
export function isDay8FollowupDue(lead: ChannelLead, today = getLocalTodayStr()): boolean {
  return resolveLeadCadenceStep(lead, today).stageNumber === 8;
}

/**
 * Day 14 Follow-Up (Breakup / Final Nudge):
 * True when resolved cadence step is exact Day 14 (14 days passed and followupCount <= 2).
 */
export function isDay14FollowupDue(lead: ChannelLead, today = getLocalTodayStr()): boolean {
  return resolveLeadCadenceStep(lead, today).stageNumber === 14;
}

/**
 * Checks if any follow-up touchpoint (exact Day 4, Day 8, or Day 14) is due today.
 */
export function isAnyFollowupDueToday(lead: ChannelLead, today = getLocalTodayStr()): boolean {
  return resolveLeadCadenceStep(lead, today).isFollowupDue;
}

// Backwards-compatibility aliases for legacy 7/14/30 and 3/7 callers
export const isDay7FollowupDue = isDay4FollowupDue;
export const isDay30FollowupDue = isDay14FollowupDue;
export const isDay3FollowupDue = isDay4FollowupDue;

/**
 * Auto-calculates and persists the exact Day 4 reminder date (shifted off Sunday/Frozen).
 */
export function setDay3Reminder(lead: ChannelLead, daysAhead = 4): ChannelLead {
  const baseDate = getLeadBaseContactDate(lead);
  const reminderDate = addWorkingDays(baseDate, daysAhead, resolvePauseChannel(lead));
  return {
    ...lead,
    followup1Date: reminderDate,
  };
}

/**
 * Reverts an initial send back to un-sent status if clicked accidentally.
 */
export function revertInitialSent(lead: ChannelLead): ChannelLead {
  const reverted: ChannelLead = {
    ...lead,
    initialSentDate: undefined,
    dispatchDate: undefined,
    dispatchedAt: undefined,
    status: undefined,
    dmSent: false,
    dmSentAt: undefined,
    followup1Date: undefined,
    followup2Date: undefined,
    followup3Date: undefined,
    followupCount: 0,
    leadStatus: 'uncontacted',
    isCompleted: false,
  };
  return {
    ...reverted,
    system_version: resolveLeadSystemVersion(reverted),
  };
}

/**
 * Returns high-converting pre-staged copy templates for Closed-System 4/8/14 outreach cadence:
 * - STAGE A (Initial Contact - Day 0)
 * - STAGE B (Post-Reaction - "Send it")
 * - Day 4 Trigger (Value Check-In: kitchen ticket PDF)
 * - Day 8 Trigger (Social Proof / Case Study: 12% jump in takeout)
 * - Day 14 Trigger (The "Breakup" / Final Audit: 60-second Loom)
 */
export function getCadenceMessageTemplates(lead: ChannelLead) {
  const recipient = lead.name?.trim() || 'there';
  const city = lead.city?.trim() || 'your area';
  const liveLink = lead.mockupLink || (lead.link ? (lead.link.startsWith('http') ? lead.link : `https://${lead.link}`) : '[Live Link]');

  // Stage A & Stage B Video Value scripts
  const stageAMessage =
    `Hey ${recipient}! I just posted a quick video on my story/feed breaking down your menu design/website and how you could easily add 15-20 more covers this weekend. Tagged you guys! Mind if I send the direct link to the full breakdown here?`;

  const stageBMessage =
    `Here you go: ${liveLink}. Let me know what you think of the online ordering tip at 1:12! If you want the full kitchen ticket PDF I mentioned, happy to send that over too.`;

  // Value-Based Timeline Triggers (4/8/14 Sequence)
  const day4Message =
    lead.followupDM_Day4?.trim() ||
    lead.followupDM_Day7?.trim() ||
    lead.followup3DM?.trim() ||
    `Hey ${recipient}, did you get a chance to see that breakdown video? We just put together a quick PDF on 3 ways to speed up kitchen ticket times on Friday nights—want me to drop it here?`;

  const day8Message =
    lead.followupDM_Day8?.trim() ||
    lead.followupDM_Day14?.trim() ||
    lead.followup7DM?.trim() ||
    `Hey ${recipient}! Quick update—another spot in ${city} implemented that online ordering tweak from the video we tagged you in and saw a 12% jump in takeout orders last week. Thought of you guys!`;

  const day14Message =
    lead.breakupDM_Day14?.trim() ||
    lead.breakupDM_Day30?.trim() ||
    `Hey ${recipient}, I know you're super busy running service. I'm archiving our video breakdown this week, but I recorded a quick 60-second Loom showing the #1 leak on your mobile checkout. Should I send the Loom or would you rather I close your file?`;

  return {
    initialPitch: stageAMessage,
    stageAMessage,
    stageBMessage,
    day4Message,
    day8Message,
    day14Message,
    // Backwards-compatible aliases
    day7Message: day4Message,
    day30Message: day14Message,
    day3Bump: day4Message,
    day7Loom: day8Message,
  };
}

/**
 * Returns the exact saved or template message for a specific cadence stage (0, 4, 8, or 14).
 * Never falls back to Initial DM when a follow-up stage (4, 8, 14) is active.
 */
export function getMessageForCadenceStage(
  lead: ChannelLead,
  stageNumber: 0 | 4 | 8 | 14
): string {
  const templates = getCadenceMessageTemplates(lead);
  if (stageNumber === 0) {
    return (
      lead.initialDM?.trim() ||
      lead.customPitch?.trim() ||
      lead.stagedDmMiniPitch?.trim() ||
      templates.stageAMessage
    );
  }
  if (stageNumber === 4) {
    return (
      lead.followupDM_Day4?.trim() ||
      lead.followupDM_Day7?.trim() ||
      lead.followup3DM?.trim() ||
      templates.day4Message
    );
  }
  if (stageNumber === 8) {
    return (
      lead.followupDM_Day8?.trim() ||
      lead.followupDM_Day14?.trim() ||
      lead.followup7DM?.trim() ||
      templates.day8Message
    );
  }
  return (
    lead.breakupDM_Day14?.trim() ||
    lead.breakupDM_Day30?.trim() ||
    templates.day14Message
  );
}

/**
 * Checks if the current local day is Sunday (day 0)
 */
export function isTodaySunday(date = new Date()): boolean {
  return date.getDay() === 0;
}

/**
 * Calculates the upcoming Monday date string (YYYY-MM-DD).
 * If fromDateStr is a Sunday, returns tomorrow (+1 day).
 * Otherwise returns the next calendar Monday.
 */
export function getMondayDateStr(fromDateStr = getLocalTodayStr()): string {
  const norm = normalizeToLocalDateStr(fromDateStr) || getLocalTodayStr();
  const parts = norm.split('-');
  const d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
  const day = d.getDay(); // 0 is Sunday, 1 is Monday, etc.
  const daysUntilMonday = day === 0 ? 1 : (8 - day) % 7 || 7;
  return addDays(norm, daysUntilMonday);
}

export interface WeeklyOutreachStats {
  dmsSentLast7Days: number;
  repliesReceived: number;
  mockupsAuditsCount: number;
}

/**
 * Computes weekly outreach performance metrics from the actual lead database.
 */
export function getWeeklyOutreachStats(
  allLeads: ChannelLead[],
  referenceDateStr = getLocalTodayStr()
): WeeklyOutreachStats {
  const cutoffDateStr = addDays(referenceDateStr, -7);

  let dmsSentLast7Days = 0;
  let repliesReceived = 0;
  let mockupsAuditsCount = 0;

  for (const lead of allLeads) {
    // 1. Initial outreach sent within last 7 days
    if (lead.initialSentDate) {
      const normSent = normalizeToLocalDateStr(lead.initialSentDate);
      if (normSent && normSent >= cutoffDateStr && normSent <= referenceDateStr) {
        dmsSentLast7Days++;
      }
    }
    // 2. Follow-ups sent within last 7 days
    if (lead.followup1SentDate) {
      const normF1 = normalizeToLocalDateStr(lead.followup1SentDate);
      if (normF1 && normF1 >= cutoffDateStr && normF1 <= referenceDateStr) {
        dmsSentLast7Days++;
      }
    }
    if (lead.followup2SentDate) {
      const normF2 = normalizeToLocalDateStr(lead.followup2SentDate);
      if (normF2 && normF2 >= cutoffDateStr && normF2 <= referenceDateStr) {
        dmsSentLast7Days++;
      }
    }

    // 3. Replied & Post-Reply leads
    if (isProtectedPostReplyStatus(lead.leadStatus) || Boolean(lead.reply_date || lead.repliedAt)) {
      repliesReceived++;
    }

    // 4. Mockups & Analysis ready
    if ((lead.evidenceImages && lead.evidenceImages.length > 0) || lead.hasMockup || lead.mockupFileName || lead.leadAnalysis) {
      mockupsAuditsCount++;
    }
  }

  return {
    dmsSentLast7Days,
    repliesReceived,
    mockupsAuditsCount,
  };
}

export interface ScheduleDayStyle {
  dayName: string;
  dayShort: string;
  borderClass: string;
  tintClass: string;
  badgeClass: string;
  textClass: string;
}

/**
 * Color-codes leads based on scheduled day:
 * - Monday: Blue
 * - Tuesday: Purple
 * - Wednesday: Green
 * - Thursday: Amber
 * - Friday: Rose
 * - Saturday: Cyan
 * - Sunday: Rest (no color)
 * - Unscheduled: Grey
 */
export function getScheduleDayStyle(dateStr?: string | null): ScheduleDayStyle {
  if (!dateStr) {
    return {
      dayName: 'Unscheduled',
      dayShort: 'None',
      borderClass: 'border-l-4 border-l-slate-700/60',
      tintClass: 'hover:bg-slate-900/30',
      badgeClass: 'bg-slate-800 text-slate-400 border-white/5',
      textClass: 'text-slate-500',
    };
  }

  const normalized = normalizeToLocalDateStr(dateStr);
  if (!normalized) {
    return {
      dayName: 'Unscheduled',
      dayShort: 'None',
      borderClass: 'border-l-4 border-l-slate-700/60',
      tintClass: 'hover:bg-slate-900/30',
      badgeClass: 'bg-slate-800 text-slate-400 border-white/5',
      textClass: 'text-slate-500',
    };
  }

  const [y, m, d] = normalized.split('-').map(Number);
  const dateObj = new Date(y, m - 1, d);
  const dayIndex = dateObj.getDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat

  switch (dayIndex) {
    case 1: // Monday: Blue
      return {
        dayName: 'Monday',
        dayShort: 'Mon',
        borderClass: 'border-l-4 border-l-blue-500',
        tintClass: 'bg-blue-500/[0.04] hover:bg-blue-500/[0.07]',
        badgeClass: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
        textClass: 'text-blue-400',
      };
    case 2: // Tuesday: Purple
      return {
        dayName: 'Tuesday',
        dayShort: 'Tue',
        borderClass: 'border-l-4 border-l-purple-500',
        tintClass: 'bg-purple-500/[0.04] hover:bg-purple-500/[0.07]',
        badgeClass: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
        textClass: 'text-purple-400',
      };
    case 3: // Wednesday: Green
      return {
        dayName: 'Wednesday',
        dayShort: 'Wed',
        borderClass: 'border-l-4 border-l-emerald-500',
        tintClass: 'bg-emerald-500/[0.04] hover:bg-emerald-500/[0.07]',
        badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
        textClass: 'text-emerald-400',
      };
    case 4: // Thursday: Amber
      return {
        dayName: 'Thursday',
        dayShort: 'Thu',
        borderClass: 'border-l-4 border-l-amber-500',
        tintClass: 'bg-amber-500/[0.04] hover:bg-amber-500/[0.07]',
        badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
        textClass: 'text-amber-400',
      };
    case 5: // Friday: Rose
      return {
        dayName: 'Friday',
        dayShort: 'Fri',
        borderClass: 'border-l-4 border-l-rose-500',
        tintClass: 'bg-rose-500/[0.04] hover:bg-rose-500/[0.07]',
        badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
        textClass: 'text-rose-400',
      };
    case 6: // Saturday: Cyan
      return {
        dayName: 'Saturday',
        dayShort: 'Sat',
        borderClass: 'border-l-4 border-l-cyan-500',
        tintClass: 'bg-cyan-500/[0.04] hover:bg-cyan-500/[0.07]',
        badgeClass: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
        textClass: 'text-cyan-400',
      };
    case 0: // Sunday: Rest (no color)
    default:
      return {
        dayName: 'Sunday',
        dayShort: 'Sun',
        borderClass: 'border-l-4 border-l-transparent',
        tintClass: 'hover:bg-slate-900/30',
        badgeClass: 'bg-slate-800/80 text-slate-400 border-white/5',
        textClass: 'text-slate-400',
      };
  }
}

/**
 * Resolves tomorrow's warmup target date string (YYYY-MM-DD).
 * - Mon-Fri: tomorrow is next calendar day (+1).
 * - Saturday: Sunday is rest day, so tomorrow's dispatch target is Monday (+2).
 * - Sunday: tomorrow is Monday (+1).
 */
export function getTomorrowWarmupTargetDate(referenceDateStr = getLocalTodayStr()): string {
  const norm = normalizeToLocalDateStr(referenceDateStr) || getLocalTodayStr();
  const [y, m, d] = norm.split('-').map(Number);
  const currentDay = new Date(y, m - 1, d).getDay(); // 0 = Sun, 6 = Sat

  if (currentDay === 6) {
    // Saturday -> next dispatch is Monday (+2 days)
    return addDays(norm, 2);
  }
  return addDays(norm, 1);
}

/**
 * Checks if a lead has been marked as warmed up.
 */
export function isLeadWarmed(lead: ChannelLead): boolean {
  return lead.warmupStatus === 'warmed' || Boolean(lead.isWarmedUp);
}

export const WARMUP_MANUAL_OVERRIDE_KEY = 'crm_warmup_manual_override_unlocked';

export function isManualWarmupOverrideEnabled(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    return localStorage.getItem(WARMUP_MANUAL_OVERRIDE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setManualWarmupOverride(enabled: boolean): void {
  try {
    if (typeof window === 'undefined') return;
    if (enabled) {
      localStorage.setItem(WARMUP_MANUAL_OVERRIDE_KEY, 'true');
    } else {
      localStorage.removeItem(WARMUP_MANUAL_OVERRIDE_KEY);
    }
    window.dispatchEvent(new CustomEvent('crm_warmup_override_changed', { detail: { enabled } }));
  } catch (err) {
    console.error('Failed to update manual warm-up override', err);
  }
}

/**
 * Checks if a lead was warmed up TODAY.
 * If warmed today (or if warmed with no timestamp), it CANNOT be sent today; it unlocks at midnight tomorrow.
 */
export function isLeadWarmedToday(lead: ChannelLead, referenceDateStr = getLocalTodayStr()): boolean {
  // Email-only leads do not require social warm-up or midnight wait
  if (isEmailOnlyLead(lead)) {
    return false;
  }
  // If manual testing override is enabled in settings, unlock for testing
  if (isManualWarmupOverrideEnabled()) {
    return false;
  }
  if (!lead.isWarmedUp && lead.warmupStatus !== 'warmed') {
    return false;
  }
  // STRICT RULE 1: If no date stamp was explicitly recorded, strictly default to warmed today
  // (Safety first - prevents accidental same-day dispatch and Instagram bans)
  if (!lead.warmedUpAt) {
    return true;
  }
  const warmedDate = normalizeToLocalDateStr(lead.warmedUpAt);
  // If normalization failed or matches today or in the future: strictly warmed today
  if (!warmedDate || warmedDate >= referenceDateStr) {
    return true;
  }
  return false;
}

/**
 * Checks if a lead was warmed up strictly BEFORE today (e.g. yesterday or earlier).
 * A lead can ONLY be dispatched if it was warmed up before today.
 * Warming up a lead today is strictly for tomorrow's dispatch. Same-day send is prohibited.
 */
export function isLeadWarmedBeforeToday(lead: ChannelLead, referenceDateStr = getLocalTodayStr()): boolean {
  // If manual testing override is enabled, allow immediate dispatch
  if (isManualWarmupOverrideEnabled()) {
    return true;
  }
  if (!lead.isWarmedUp && lead.warmupStatus !== 'warmed') {
    return false;
  }
  // If warmed today (or missing timestamp defaulting to today), strictly prohibited from same-day dispatch
  if (isLeadWarmedToday(lead, referenceDateStr)) {
    return false;
  }
  if (lead.warmedUpAt) {
    const warmedDate = normalizeToLocalDateStr(lead.warmedUpAt);
    if (warmedDate) {
      // Must be strictly earlier than reference date (yesterday or older)
      return warmedDate < referenceDateStr;
    }
  }
  // Safe default: cannot dispatch today without verified past date
  return false;
}

/**
 * Checks if a lead's dispatch is locked (warm-up required).
 * A lead is locked if not warmed up, or if only warmed up today (same-day dispatch prohibited).
 */
export function isLeadDispatchLocked(lead: ChannelLead, referenceDateStr = getLocalTodayStr()): boolean {
  if (isManualWarmupOverrideEnabled()) {
    return false;
  }
  if (isEmailOnlyLead(lead)) {
    return false;
  }
  return !isLeadWarmedBeforeToday(lead, referenceDateStr);
}

/**
 * Smart Warm-Up Alert Logic:
 * - If already warmed up: false
 * - If Saturday: do NOT show warm-up alerts for Sunday (rest day)
 * - If Sunday: show warm-up alerts for Monday's leads (to prep for Monday launch)
 * - On normal weekdays: show warm-up alert for leads scheduled for today or overdue
 */
export function shouldShowWarmupAlert(lead: ChannelLead): boolean {
  if (isChannelPauseActive(resolvePauseChannel(lead))) {
    return false;
  }
  if (isEmailOnlyLead(lead)) {
    return false;
  }
  if (
    lead.isWarmedUp ||
    lead.warmupStatus === 'warmed' ||
    isLeadOutOfAutomatedSequence(lead) ||
    isLeadSuppressedAcrossChannels(lead)
  ) {
    return false;
  }

  const now = new Date();
  const currentDay = now.getDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat

  if (!lead.scheduledDate) return false;
  const normDate = normalizeToLocalDateStr(lead.scheduledDate);
  if (!normDate) return false;

  const [y, m, d] = normDate.split('-').map(Number);
  const leadDay = new Date(y, m - 1, d).getDay();

  // Smart Rule 1: If today is Saturday, do NOT show warm-up alerts for Sunday
  if (currentDay === 6) {
    if (leadDay === 0) return false;
    return isDateToday(lead.scheduledDate);
  }

  // Smart Rule 2: If today is Sunday, show warm-up alerts for Monday's leads
  if (currentDay === 0) {
    return leadDay === 1;
  }

  // Normal weekdays: show alert if lead is due today or overdue
  return isDateToday(lead.scheduledDate) || isDateOverdue(lead.scheduledDate);
}

/**
 * Auto-Schedule Engine: Flat Capacity Model
 * 1. Strictly enforces the daily quota:
 *    - Instagram: 6 leads / day
 *    - Combined Outreach (Email/Facebook): 4 leads / day
 * 2. SKIPS Sundays entirely:
 *    - If today is Sunday, the first scheduled date MUST be Monday.
 *    - Any subsequent Sunday is also completely skipped.
 * 3. Evenly distributes unsent leads across Mon, Tue, Wed, Thu, Fri, Sat, (skip Sun), Mon...
 *    until all leads are assigned.
 */
/**
 * Auto-Schedule Engine: Closed-System Flat Capacity Model
 * 1. Requirement 4: Starts TOMORROW (never today). Today is strictly reserved for warming up tomorrow's leads.
 * 2. Strictly enforces the daily quota:
 *    - Instagram: 6 leads / day
 *    - Combined Outreach (Email/Facebook): 4 leads / day
 * 3. SKIPS Sundays entirely:
 *    - If tomorrow is Sunday, the first scheduled date MUST be Monday (+2 days).
 *    - Any subsequent Sunday is also completely skipped.
 * 4. Evenly distributes unsent leads across Mon, Tue, Wed, Thu, Fri, Sat, (skip Sun), Mon...
 *    until all leads are assigned.
 */
export function autoScheduleLeads(
  leads: ChannelLead[],
  channel: MultiChannelType,
  startDateStr?: string
): ChannelLead[] {
  // Quota definition: Instagram = 6/day, Combined Outreach = 4/day
  const dailyQuota = channel === 'instagram' ? 6 : 4;
  const pauseChannel = resolvePauseChannel(channel);

  // Starts TOMORROW by default, shifted off Sundays & frozen days
  const tomorrowStr = addDays(getLocalTodayStr(), 1);
  let cursorDateStr = shiftDueDateOffRestDay(
    normalizeToLocalDateStr(startDateStr) || tomorrowStr,
    undefined,
    pauseChannel
  );

  // Preserve leads where initial outreach was already sent OR out of automated sequence
  const unsentLeads = leads.filter(
    (l) =>
      !l.initialSentDate &&
      !l.dmSent &&
      !l.dispatchedAt &&
      !isLeadOutOfAutomatedSequence(l) &&
      !isLeadPermanentlySuppressed(l) &&
      !l.isArchived
  );
  const assignments: Record<string, string> = {};

  let currentSlotCount = 0;

  for (const lead of unsentLeads) {
    const safeDate = shiftDueDateOffRestDay(cursorDateStr, undefined, pauseChannel);
    if (safeDate !== cursorDateStr) {
      cursorDateStr = safeDate;
      currentSlotCount = 0;
    }

    assignments[lead.id] = cursorDateStr;
    currentSlotCount++;

    if (currentSlotCount >= dailyQuota) {
      cursorDateStr = shiftDueDateOffRestDay(addDays(cursorDateStr, 1), undefined, pauseChannel);
      currentSlotCount = 0;
    }
  }

  return leads.map((lead, idx) => {
    const keepManual =
      Boolean(lead.isVoiceTypeOverridden) && isValidWorkspaceVoiceType(lead.voiceType, channel);
    const assignedVoice = keepManual
      ? lead.voiceType
      : getStrictVoiceTypeForId(lead, channel, idx);
    const emailOnly = isEmailOnlyLead(lead);

    if (assignments[lead.id]) {
      const isIg = channel === 'instagram' || isSingleTouchInstagram(lead);
      if (isIg) {
        const nextLead: ChannelLead = {
          ...lead,
          scheduledDate: assignments[lead.id],
          followup1Date: lead.followup1SentDate ? lead.followup1Date : undefined,
          followup2Date: lead.followup2SentDate ? lead.followup2Date : undefined,
          followup3Date: lead.followup3SentDate ? lead.followup3Date : undefined,
          warmupStatus: emailOnly ? 'warmed' : (lead.warmupStatus || (lead.isWarmedUp ? 'warmed' : 'locked')),
          isWarmedUp: emailOnly ? true : lead.isWarmedUp,
          voiceType: assignedVoice,
          isVoiceTypeOverridden: keepManual,
          dismissedDate: undefined,
        };
        return {
          ...nextLead,
          system_version: resolveLeadSystemVersion(nextLead),
        };
      }
      const followupDates = calculateCadenceFollowupDates(assignments[lead.id], pauseChannel);
      const nextLead: ChannelLead = {
        ...lead,
        scheduledDate: assignments[lead.id],
        followup1Date: followupDates.followup1Date,
        followup2Date: followupDates.followup2Date,
        followup3Date: followupDates.followup3Date,
        warmupStatus: emailOnly ? 'warmed' : (lead.warmupStatus || (lead.isWarmedUp ? 'warmed' : 'locked')),
        isWarmedUp: emailOnly ? true : lead.isWarmedUp,
        voiceType: assignedVoice,
        isVoiceTypeOverridden: keepManual,
        dismissedDate: undefined,
      };
      return {
        ...nextLead,
        system_version: resolveLeadSystemVersion(nextLead),
      };
    }
    return {
      ...lead,
      system_version: resolveLeadSystemVersion(lead),
      warmupStatus: emailOnly ? 'warmed' : lead.warmupStatus,
      isWarmedUp: emailOnly ? true : lead.isWarmedUp,
      voiceType: assignedVoice,
      isVoiceTypeOverridden: keepManual,
    };
  });
}

/**
 * Calculates the next available schedule date for a new lead based on current channel leads.
 * Starts TOMORROW (never today). Skips Sundays and frozen pipeline days.
 */
export function getNextAvailableScheduleDate(
  currentLeads: ChannelLead[],
  channel: MultiChannelType,
  startDateStr?: string
): string {
  const dailyQuota = channel === 'instagram' ? 6 : 4;
  const pauseChannel = resolvePauseChannel(channel);

  const tomorrowStr = addDays(getLocalTodayStr(), 1);
  let cursorDateStr = shiftDueDateOffRestDay(
    normalizeToLocalDateStr(startDateStr) || tomorrowStr,
    undefined,
    pauseChannel
  );

  // Count scheduled unsent leads by date (excluding cancelled / out-of-sequence / archived)
  const countsByDate: Record<string, number> = {};
  currentLeads.forEach((l) => {
    if (
      l.scheduledDate &&
      !l.initialSentDate &&
      !l.dmSent &&
      !isLeadOutOfAutomatedSequence(l) &&
      !isLeadPermanentlySuppressed(l) &&
      !l.isArchived
    ) {
      countsByDate[l.scheduledDate] = (countsByDate[l.scheduledDate] || 0) + 1;
    }
  });

  let guard = 0;
  while (guard < 365) {
    guard++;
    cursorDateStr = shiftDueDateOffRestDay(cursorDateStr, undefined, pauseChannel);
    const count = countsByDate[cursorDateStr] || 0;
    if (count < dailyQuota) {
      return cursorDateStr;
    }
    cursorDateStr = shiftDueDateOffRestDay(addDays(cursorDateStr, 1), undefined, pauseChannel);
  }
  return cursorDateStr;
}

/**
 * Determines if a lead is strictly Email-only (no social Instagram or Facebook profile link).
 * Email-only leads (and legacy Facebook-labeled leads lacking a FB link) do not undergo social warm-up engagement.
 */
export function isEmailOnlyLead(lead?: ChannelLead | null): boolean {
  if (!lead) return false;
  if (getLeadInstagram(lead) || lead.channel === 'instagram') return false;
  if (getLeadFacebook(lead)) return false;
  return true;
}

/**
 * Intelligent Channel Routing: Returns the dispatch channel for a given touchpoint step.
 * - Any lead with an Instagram link routes strictly to 'instagram' for ALL 4 steps (Day 0, 4, 8, 14).
 * - Facebook and Email-only leads route strictly to 'email' for ALL 4 steps (Day 0, 4, 8, 14).
 */
export function getTouchpointChannel(
  lead?: ChannelLead | null,
  _step: 0 | 1 | 2 | 3 | number = 0
): 'instagram' | 'email' | 'facebook' {
  if (!lead) return 'email';

  if (getLeadInstagram(lead) || lead.channel === 'instagram') {
    return 'instagram';
  }

  return 'email';
}

/**
 * Returns formatted badge label for a touchpoint step.
 */
export function getTouchpointLabel(
  lead?: ChannelLead | null,
  step: 0 | 1 | 2 | 3 | number = 0
): string {
  const channel = getTouchpointChannel(lead, step);
  switch (channel) {
    case 'instagram':
      return '📱 Instagram DM';
    case 'email':
      return '✉️ Email Dispatch';
    case 'facebook':
      return '👤 Facebook';
    default:
      return '✉️ Email Dispatch';
  }
}
