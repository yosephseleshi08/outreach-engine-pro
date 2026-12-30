import {
  ChannelLead,
  DailyObligationSnapshot,
  ExecutionTier,
  ObligationZeroState,
} from '../types';
import {
  countDispatches,
  countDispatchesByChannel,
  countDispatchesByStep,
  getDispatchEntriesForDate,
  getEarliestDispatchLogDate,
  getLocalTodayDateString,
  loadDispatchLog,
  toLocalDateString,
} from './dispatchLog';
import {
  evaluateExecutionTier,
  getGradeablePercentage,
} from './executionTiers';
import {
  addLocalDays,
  BACKSTAGE_LEADS_KEY,
  COMBINED_LEADS_KEY,
  getCadenceDaysElapsed,
  INSTAGRAM_LEADS_KEY,
  isDateFrozenDirect,
  isLocalSunday,
  subtractCadenceDays,
} from './leadLifecycle';
import {
  getPauseReasonForDate,
  isDatePaused,
  isDatePausedForChannel,
  PauseChannelKey,
  resolvePauseChannel,
} from './globalPause';

export const DAILY_OBLIGATIONS_STORAGE_KEY = 'ridge_daily_obligations';
const QUOTA_SETTINGS_KEY = 'outreach_execution_quota_settings_v1';

export interface QuotaConfig {
  igQuota: number;
  combinedQuota: number;
  dailyQuota: number;
  dailyCapacity: number;
  streakThreshold: number;
  streakMinPercent: number;
}

export function readQuotaConfig(): QuotaConfig {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(QUOTA_SETTINGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const igQuota = Math.max(0, Math.round(Number(parsed.igQuota ?? 6)));
        const combinedQuota = Math.max(0, Math.round(Number(parsed.combinedQuota ?? 4)));
        const dailyQuota = igQuota + combinedQuota > 0 ? igQuota + combinedQuota : 10;
        const dailyCapacity = Math.max(1, Math.round(Number(parsed.dailyCapacity ?? 20)));
        const streakMinPercent = Math.min(
          100,
          Math.max(1, Math.round(Number(parsed.streakMinPercent ?? parsed.streakThreshold ?? 50)))
        );
        return {
          igQuota,
          combinedQuota,
          dailyQuota,
          dailyCapacity,
          streakThreshold: streakMinPercent,
          streakMinPercent,
        };
      }
    }
  } catch {
    // fallback to defaults
  }
  return {
    igQuota: 6,
    combinedQuota: 4,
    dailyQuota: 10,
    dailyCapacity: 20,
    streakThreshold: 50,
    streakMinPercent: 50,
  };
}

let cachedDailyObligations: Record<string, DailyObligationSnapshot> | null = null;
let obligationListenersBound = false;

function ensureObligationCacheListeners(): void {
  if (obligationListenersBound || typeof window === 'undefined') return;
  obligationListenersBound = true;
  window.addEventListener('storage', (e) => {
    if (!e.key || e.key === DAILY_OBLIGATIONS_STORAGE_KEY) {
      cachedDailyObligations = null;
    }
  });
}

export function loadAllDailyObligations(): Record<string, DailyObligationSnapshot> {
  ensureObligationCacheListeners();
  if (cachedDailyObligations !== null) {
    return { ...cachedDailyObligations };
  }
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(DAILY_OBLIGATIONS_STORAGE_KEY);
    if (!raw) {
      cachedDailyObligations = {};
      return {};
    }
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      cachedDailyObligations = parsed;
      return { ...parsed };
    }
  } catch (err) {
    console.error('Failed to load ridge_daily_obligations:', err);
  }
  return {};
}

export function saveAllDailyObligations(
  map: Record<string, DailyObligationSnapshot>
): void {
  try {
    cachedDailyObligations = { ...map };
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(DAILY_OBLIGATIONS_STORAGE_KEY, JSON.stringify(map));
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ridge_daily_obligations_changed'));
    }
  } catch (err) {
    console.error('Failed to persist ridge_daily_obligations:', err);
  }
}

function readLeadsFromStorage(): {
  combined: ChannelLead[];
  instagram: ChannelLead[];
  backstage: ChannelLead[];
} {
  const safeParse = (key: string): ChannelLead[] => {
    try {
      if (typeof localStorage === 'undefined') return [];
      const raw = localStorage.getItem(key);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };
  return {
    combined: safeParse(COMBINED_LEADS_KEY).filter((l) => !l?.isArchived),
    instagram: safeParse(INSTAGRAM_LEADS_KEY).filter((l) => !l?.isArchived),
    backstage: safeParse(BACKSTAGE_LEADS_KEY),
  };
}

function isEmailOnlyCheck(lead: ChannelLead): boolean {
  if (lead.channel === 'instagram' || (lead.instagram && lead.instagram.trim())) return false;
  if (lead.facebook && lead.facebook.trim()) return false;
  if (lead.platformLink && /facebook\.com|fb\.com|fb\.me/i.test(lead.platformLink)) return false;
  if (lead.link && /facebook\.com|fb\.com|fb\.me/i.test(lead.link)) return false;
  return true;
}

function isWarmedBeforeDate(lead: ChannelLead, dateStr: string): boolean {
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    if (localStorage.getItem('crm_warmup_manual_override_unlocked') === 'true') {
      return true;
    }
  }
  if (!lead.isWarmedUp && lead.warmupStatus !== 'warmed') return false;
  const warmedDate = toLocalDateString(lead.warmedUpAt);
  return Boolean(warmedDate && warmedDate < dateStr);
}

function getDaysElapsedLocal(
  fromDateStr: string,
  toDateStr: string,
  channel?: PauseChannelKey
): number {
  return getCadenceDaysElapsed(fromDateStr, toDateStr, undefined, channel);
}

function resolveEffectiveInitialDate(lead: ChannelLead): string | null {
  const direct = toLocalDateString(lead.initialSentDate);
  if (direct) return direct;
  const fuCount =
    typeof lead.followupCount === 'number' && !Number.isNaN(lead.followupCount)
      ? lead.followupCount
      : 0;
  const f1Sent = toLocalDateString(lead.followup1SentDate);
  const f2Sent = toLocalDateString(lead.followup2SentDate);
  const f3Sent = toLocalDateString(lead.followup3SentDate);
  const normDmSentAt = toLocalDateString(lead.dmSentAt);
  const normDispatchDate = toLocalDateString(lead.dispatchDate);
  const normDispatchedAt = toLocalDateString(lead.dispatchedAt);
  const normLastContact = toLocalDateString(lead.lastContactDate);
  const normFirstContact = toLocalDateString((lead as any).dateFirstContact);
  const normF1Date = toLocalDateString(lead.followup1Date);
  const normF2Date = toLocalDateString(lead.followup2Date);
  const normF3Date = toLocalDateString(lead.followup3Date);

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
  const pauseChannel = resolvePauseChannel(lead);
  if (fuCount > 0 || f1Sent || f2Sent || f3Sent) {
    return (
      normDmSentAt ||
      normFirstContact ||
      (f1Sent ? subtractCadenceDays(f1Sent, 4, undefined, pauseChannel) : null) ||
      (f2Sent ? subtractCadenceDays(f2Sent, 8, undefined, pauseChannel) : null) ||
      (f3Sent ? subtractCadenceDays(f3Sent, 14, undefined, pauseChannel) : null) ||
      (normF1Date ? subtractCadenceDays(normF1Date, 4, undefined, pauseChannel) : null) ||
      (normF2Date ? subtractCadenceDays(normF2Date, 8, undefined, pauseChannel) : null) ||
      (normF3Date ? subtractCadenceDays(normF3Date, 14, undefined, pauseChannel) : null) ||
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
    (normF1Date ? subtractCadenceDays(normF1Date, 4, undefined, pauseChannel) : null) ||
    (normF2Date ? subtractCadenceDays(normF2Date, 8, undefined, pauseChannel) : null) ||
    (normF3Date ? subtractCadenceDays(normF3Date, 14, undefined, pauseChannel) : null) ||
    null
  );
}

function countFollowupsDueForDate(leads: ChannelLead[], dateStr: string): number {
  let count = 0;
  for (const lead of leads) {
    if (!lead || lead.channel === 'instagram' || lead.cadenceStatus === 'cancelled' || lead.cadenceStatus === 'completed') {
      continue;
    }
    if (
      lead.isCompleted ||
      lead.permanent_suppression ||
      lead.leadStatus === 'replied' ||
      lead.leadStatus === 'mockup_requested' ||
      lead.leadStatus === 'mockup_building' ||
      lead.leadStatus === 'mockup_delivered' ||
      lead.leadStatus === 'client' ||
      lead.leadStatus === 'closed_no_reply' ||
      lead.leadStatus === 'rejected' ||
      lead.leadStatus === 'hostile'
    ) {
      continue;
    }

    const effectiveInitial = resolveEffectiveInitialDate(lead);
    let fuCount =
      typeof lead.followupCount === 'number' && !Number.isNaN(lead.followupCount)
        ? lead.followupCount
        : 0;
    if (lead.followup3SentDate) fuCount = Math.max(fuCount, 3);
    else if (lead.followup2SentDate) fuCount = Math.max(fuCount, 2);
    else if (lead.followup1SentDate) fuCount = Math.max(fuCount, 1);

    const rawStatus = String(lead.status || '').trim().toLowerCase();
    const rawLeadStatus = String(lead.leadStatus || '').trim().toLowerCase();

    const hasSentFlag = Boolean(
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
    if (!hasSentFlag) continue;

    if (fuCount >= 3) continue;

    if (effectiveInitial && dateStr < effectiveInitial) continue;

    const pauseChannel = resolvePauseChannel(lead);
    const daysElapsed = effectiveInitial
      ? getDaysElapsedLocal(effectiveInitial, dateStr, pauseChannel)
      : fuCount === 0
      ? 4
      : fuCount === 1
      ? 8
      : 14;

    const normF1 = toLocalDateString(lead.followup1Date);
    const normF2 = toLocalDateString(lead.followup2Date);
    const normF3 = toLocalDateString(lead.followup3Date);

    const isDay14Due = normF3 ? dateStr === normF3 : daysElapsed === 14;
    const isDay8Due = normF2 ? dateStr === normF2 : daysElapsed === 8;
    const isDay4Due = normF1 ? dateStr === normF1 : daysElapsed === 4;

    if (
      (isDay14Due && fuCount <= 2) ||
      (isDay8Due && fuCount <= 1) ||
      (isDay4Due && fuCount === 0)
    ) {
      count++;
    }
  }
  return count;
}

/**
 * Computes a live Model A obligation snapshot from current queue + dispatch history for an 'open' date.
 */
export function computeOpenObligationSnapshot(
  dateStr: string,
  providedLeads?: ChannelLead[],
  customQuota?: Partial<QuotaConfig>
): DailyObligationSnapshot {
  const normDate = toLocalDateString(dateStr) || getLocalTodayDateString();
  const todayStr = getLocalTodayDateString();
  const quota = { ...readQuotaConfig(), ...customQuota };
  const nowIso = new Date().toISOString();

  const isRestDay = isLocalSunday(normDate);
  const igPaused = isDatePausedForChannel(normDate, 'instagram');
  const combinedPaused = isDatePausedForChannel(normDate, 'combined');
  const igPauseReason = igPaused ? getPauseReasonForDate(normDate, 'instagram') : undefined;
  const combinedPauseReason = combinedPaused ? getPauseReasonForDate(normDate, 'combined') : undefined;
  const isPausedDay = igPaused && combinedPaused;
  const pauseReason = isPausedDay
    ? getPauseReasonForDate(normDate)
    : igPaused
    ? igPauseReason
    : combinedPaused
    ? combinedPauseReason
    : undefined;
  const isFrozenDay =
    isDateFrozenDirect(normDate) ||
    (normDate === todayStr &&
      typeof localStorage !== 'undefined' &&
      Boolean((() => {
        try {
          const raw = localStorage.getItem('crm_pipeline_freeze_v1');
          return raw ? JSON.parse(raw)?.isFrozen : false;
        } catch {
          return false;
        }
      })()));

  if (isPausedDay || isRestDay || isFrozenDay) {
    return {
      date: normDate,
      expectedTotal: 0,
      expectedInitialIG: 0,
      expectedInitialCombined: 0,
      expectedFollowups: 0,
      isRestDay,
      isFrozenDay,
      isPausedDay,
      pauseReason,
      igPaused,
      combinedPaused,
      igPauseReason,
      combinedPauseReason,
      status: normDate < todayStr ? 'frozen' : 'open',
      frozenAt: normDate < todayStr ? nowIso : undefined,
      removedMidDay: 0,
      supplyGap: false,
      zeroState: isPausedDay ? 'paused' : isFrozenDay ? 'frozen' : 'rest',
      updatedAt: nowIso,
    };
  }

  let activeCombined: ChannelLead[];
  let activeInstagram: ChannelLead[];
  let backstage: ChannelLead[];

  if (providedLeads) {
    activeCombined = providedLeads.filter((l) => l.channel !== 'instagram' && !l.isArchived);
    activeInstagram = providedLeads.filter((l) => l.channel === 'instagram' && !l.isArchived);
    backstage = providedLeads.filter((l) => l.isArchived);
  } else {
    const stored = readLeadsFromStorage();
    activeCombined = stored.combined;
    activeInstagram = stored.instagram;
    backstage = stored.backstage;
  }

  // Due D0 IG leads (0 when Instagram channel is paused)
  const igDueCount = igPaused
    ? 0
    : activeInstagram.filter((l) => {
        if (
          l.isCompleted ||
          l.permanent_suppression ||
          l.leadStatus === 'hostile' ||
          l.leadStatus === 'rejected' ||
          l.leadStatus === 'replied' ||
          l.cadenceStatus === 'cancelled' ||
          l.initialSentDate
        ) {
          return false;
        }
        if (!l.scheduledDate) return false;
        const sd = toLocalDateString(l.scheduledDate);
        if (!sd) return false;
        if (normDate === todayStr) {
          return sd === normDate && isWarmedBeforeDate(l, normDate);
        }
        return sd === normDate;
      }).length;

  // Due D0 Combined/Email leads (0 when Email channel is paused)
  // Warm-up is strictly Instagram-only; Email leads are eligible on or before normDate with no warm-up gate.
  const combinedDueCount = combinedPaused
    ? 0
    : activeCombined.filter((l) => {
        if (
          l.isCompleted ||
          l.permanent_suppression ||
          l.leadStatus === 'hostile' ||
          l.leadStatus === 'rejected' ||
          l.leadStatus === 'replied' ||
          l.leadStatus === 'mockup_requested' ||
          l.leadStatus === 'mockup_building' ||
          l.leadStatus === 'mockup_delivered' ||
          l.leadStatus === 'client' ||
          l.leadStatus === 'closed_no_reply' ||
          l.cadenceStatus === 'cancelled' ||
          l.cadenceStatus === 'completed' ||
          l.initialSentDate ||
          l.dmSent
        ) {
          return false;
        }
        if (!l.scheduledDate) return false;
        const sd = toLocalDateString(l.scheduledDate);
        if (!sd) return false;
        return sd <= normDate;
      }).length;

  // Follow-ups due on active + running archived leads (excluding leads from paused channels)
  const runningBackstage = backstage.filter((l) => l.cadenceStatus !== 'cancelled');
  const allFollowupPool = [
    ...(combinedPaused ? [] : activeCombined),
    ...(igPaused ? [] : activeInstagram),
    ...runningBackstage.filter((l) => {
      const ch = resolvePauseChannel(l);
      return !(ch === 'instagram' ? igPaused : combinedPaused);
    }),
  ];
  const dueFollowupsPending = countFollowupsDueForDate(allFollowupPool, normDate);

  // Include follow-ups & initial sends ALREADY dispatched on unpaused channels for normDate
  const entriesOnDate = getDispatchEntriesForDate(normDate);
  let igD0Dispatched = 0;
  let igFuDispatched = 0;
  let combinedD0Dispatched = 0;
  let combinedFuDispatched = 0;
  for (const e of entriesOnDate) {
    const isIgEntry = e.channel === 'instagram';
    if (e.step === 'D0') {
      if (isIgEntry) igD0Dispatched++;
      else combinedD0Dispatched++;
    } else {
      if (isIgEntry) igFuDispatched++;
      else combinedFuDispatched++;
    }
  }

  // Schedule-based totals: every lead assigned for today (initial + follow-ups), uncapped by daily quota/cap
  const effectiveIgInitial = igPaused ? 0 : igDueCount + igD0Dispatched;
  const effectiveCombinedInitial = combinedPaused ? 0 : combinedDueCount + combinedD0Dispatched;

  const activeFollowupsSentOnDate =
    (igPaused ? 0 : igFuDispatched) + (combinedPaused ? 0 : combinedFuDispatched);
  const totalFollowupsExpected = dueFollowupsPending + activeFollowupsSentOnDate;
  const expectedTotal = effectiveIgInitial + effectiveCombinedInitial + totalFollowupsExpected;

  const supplyGap = false;

  const earliestDate = getEarliestDispatchLogDate();
  const hasAnyDispatches = countDispatches(normDate) > 0;
  let zeroState: ObligationZeroState = 'normal';

  if (expectedTotal === 0 && !hasAnyDispatches) {
    if (!earliestDate || normDate < earliestDate) {
      zeroState = 'pre_launch';
    } else {
      zeroState = 'empty';
    }
  }

  return {
    date: normDate,
    expectedTotal,
    expectedInitialIG: effectiveIgInitial,
    expectedInitialCombined: effectiveCombinedInitial,
    expectedFollowups: totalFollowupsExpected,
    isRestDay: false,
    isFrozenDay: false,
    isPausedDay: false,
    pauseReason,
    igPaused,
    combinedPaused,
    igPauseReason,
    combinedPauseReason,
    status: 'open',
    removedMidDay: 0,
    supplyGap,
    zeroState,
    scheduleBased: true,
    updatedAt: nowIso,
  };
}

/**
 * Retrieves an existing snapshot for `dateStr`, or creates an 'open' snapshot.
 * Strictly respects immutability of 'locked' and 'frozen' snapshots, while refreshing
 * if channel-specific pause states changed on that date so paused channels never penalize streaks.
 */
export function getOrCreateObligation(
  dateStr: string,
  providedLeads?: ChannelLead[],
  customQuota?: Partial<QuotaConfig>
): DailyObligationSnapshot {
  const normDate = toLocalDateString(dateStr) || getLocalTodayDateString();
  const todayStr = getLocalTodayDateString();
  const all = loadAllDailyObligations();
  const existing = all[normDate];
  const igPausedNow = isDatePausedForChannel(normDate, 'instagram');
  const combinedPausedNow = isDatePausedForChannel(normDate, 'combined');

  // Strictly preserve past frozen snapshots; for today/future recalculate from live assigned schedule
  if (
    existing &&
    existing.status === 'frozen' &&
    Boolean(existing.igPaused) === igPausedNow &&
    Boolean(existing.combinedPaused) === combinedPausedNow
  ) {
    return existing;
  }

  const computed = computeOpenObligationSnapshot(normDate, providedLeads, customQuota);
  if (existing) {
    if (existing.removedMidDay > 0) {
      computed.removedMidDay = existing.removedMidDay;
    }
    if (existing.status === 'frozen') {
      computed.status = existing.status;
      computed.lockedAt = existing.lockedAt;
      computed.frozenAt = existing.frozenAt;
    } else if (normDate === todayStr && existing.status === 'locked') {
      computed.status = 'locked';
      computed.lockedAt = existing.lockedAt;
    }
  }
  return computed;
}

/**
 * Transitions today's snapshot from 'open' -> 'locked' upon the first dispatch of the day.
 * Past frozen snapshots stay strictly immutable.
 */
export function lockObligationOnFirstDispatch(
  dateStr = getLocalTodayDateString(),
  providedLeads?: ChannelLead[]
): DailyObligationSnapshot {
  const normDate = toLocalDateString(dateStr) || getLocalTodayDateString();
  const all = loadAllDailyObligations();
  const existing = all[normDate];
  const igPausedNow = isDatePausedForChannel(normDate, 'instagram');
  const combinedPausedNow = isDatePausedForChannel(normDate, 'combined');

  if (
    existing &&
    existing.status === 'frozen' &&
    Boolean(existing.igPaused) === igPausedNow &&
    Boolean(existing.combinedPaused) === combinedPausedNow
  ) {
    return existing;
  }

  const computed = computeOpenObligationSnapshot(normDate, providedLeads);
  const nowIso = new Date().toISOString();
  const loggedTotal = countDispatches(normDate);
  const effectiveExpected =
    computed.isPausedDay || computed.isRestDay || computed.isFrozenDay
      ? 0
      : Math.max(computed.expectedTotal, loggedTotal);

  const locked: DailyObligationSnapshot = {
    ...computed,
    expectedTotal: effectiveExpected,
    scheduleBased: true,
    zeroState:
      computed.isPausedDay
        ? 'paused'
        : computed.isFrozenDay
        ? 'frozen'
        : computed.isRestDay
        ? 'rest'
        : effectiveExpected > 0
        ? 'normal'
        : computed.zeroState,
    status: normDate < getLocalTodayDateString() ? 'frozen' : 'locked',
    lockedAt: existing?.lockedAt || nowIso,
    frozenAt: normDate < getLocalTodayDateString() ? nowIso : undefined,
    updatedAt: nowIso,
  };

  all[normDate] = locked;
  saveAllDailyObligations(all);
  return locked;
}

/**
 * Records that a scheduled lead was archived or cancelled mid-day after the day locked.
 * Increments removedMidDay WITHOUT decreasing expectedTotal.
 */
export function recordMidDayRemoval(
  dateStr = getLocalTodayDateString(),
  count = 1
): DailyObligationSnapshot | null {
  const normDate = toLocalDateString(dateStr) || getLocalTodayDateString();
  const all = loadAllDailyObligations();
  const existing = all[normDate];
  if (!existing || existing.status !== 'locked') {
    return existing || null;
  }

  const updated: DailyObligationSnapshot = {
    ...existing,
    removedMidDay: (existing.removedMidDay || 0) + Math.max(1, count),
    updatedAt: new Date().toISOString(),
  };

  all[normDate] = updated;
  saveAllDailyObligations(all);
  return updated;
}

/**
 * Transitions all past working/rest/frozen snapshots (< todayStr) to 'frozen'.
 * Never overwrites an already 'frozen' snapshot!
 */
export function checkAndFreezeRolloverObligations(
  todayStr = getLocalTodayDateString()
): Record<string, DailyObligationSnapshot> {
  const normToday = toLocalDateString(todayStr) || getLocalTodayDateString();
  const all = loadAllDailyObligations();
  const nowIso = new Date().toISOString();
  let changed = false;

  // Freeze any unlocked/open past snapshot
  for (const [dateKey, snap] of Object.entries(all)) {
    if (dateKey < normToday && snap.status !== 'frozen') {
      all[dateKey] = {
        ...snap,
        status: 'frozen',
        frozenAt: snap.frozenAt || nowIso,
        updatedAt: nowIso,
      };
      changed = true;
    }
  }

  // Also ensure any past dates present in dispatchLog have a frozen snapshot
  const entries = loadDispatchLog();
  const pastDatesWithLogs = new Set<string>();
  for (const e of entries) {
    if (e.localDate && e.localDate < normToday) {
      pastDatesWithLogs.add(e.localDate);
    }
  }

  for (const dateKey of pastDatesWithLogs) {
    if (!all[dateKey]) {
      const snap = computeOpenObligationSnapshot(dateKey);
      const logged = countDispatches(dateKey);
      const quota = readQuotaConfig();
      const inferredExpected =
        snap.isPausedDay || snap.isRestDay || snap.isFrozenDay
          ? 0
          : Math.max(snap.expectedTotal, Math.min(logged, quota.dailyCapacity), logged);
      all[dateKey] = {
        ...snap,
        expectedTotal: inferredExpected,
        zeroState: snap.isPausedDay
          ? 'paused'
          : snap.isFrozenDay
          ? 'frozen'
          : snap.isRestDay
          ? 'rest'
          : 'normal',
        status: 'frozen',
        frozenAt: nowIso,
        updatedAt: nowIso,
      };
      changed = true;
    }
  }

  if (changed) {
    saveAllDailyObligations(all);
  }
  return all;
}

export interface ObligationGradeResult {
  date: string;
  actual: number;
  expectedTotal: number;
  capacityTarget: number;
  expectedInitialIG?: number;
  expectedInitialCombined?: number;
  expectedFollowups?: number;
  percentage: number | null;
  tier: ExecutionTier;
  backlog: number;
  supplyGap: boolean;
  removedMidDay: number;
  isRestDay: boolean;
  isFrozenDay: boolean;
  isPausedDay: boolean;
  pauseReason?: string;
  igPaused: boolean;
  combinedPaused: boolean;
  igPauseReason?: string;
  combinedPauseReason?: string;
  zeroState: ObligationZeroState;
  frozen: boolean;
  scheduleBased?: boolean;
}

/**
 * Pure Model A grade calculation for any ObligationSnapshot + DispatchLog actual count.
 */
export function computeObligationGrade(
  snapshot: DailyObligationSnapshot,
  actualDispatches: number,
  customQuota?: Partial<QuotaConfig>
): ObligationGradeResult {
  const quota = { ...readQuotaConfig(), ...customQuota };
  const dailyCapacity = Math.max(1, quota.dailyCapacity);
  const igPaused = Boolean(snapshot.igPaused);
  const combinedPaused = Boolean(snapshot.combinedPaused);
  const igPauseReason = snapshot.igPauseReason;
  const combinedPauseReason = snapshot.combinedPauseReason;

  if (snapshot.isPausedDay || snapshot.zeroState === 'paused' || (igPaused && combinedPaused)) {
    return {
      date: snapshot.date,
      actual: actualDispatches,
      expectedTotal: 0,
      capacityTarget: 0,
      percentage: 100,
      tier: 'protected',
      backlog: 0,
      supplyGap: false,
      removedMidDay: snapshot.removedMidDay || 0,
      isRestDay: false,
      isFrozenDay: false,
      isPausedDay: true,
      pauseReason: snapshot.pauseReason || getPauseReasonForDate(snapshot.date),
      igPaused: true,
      combinedPaused: true,
      igPauseReason: igPauseReason || getPauseReasonForDate(snapshot.date, 'instagram'),
      combinedPauseReason: combinedPauseReason || getPauseReasonForDate(snapshot.date, 'combined'),
      zeroState: 'paused',
      frozen: snapshot.status === 'frozen',
    };
  }

  if (snapshot.isFrozenDay || snapshot.zeroState === 'frozen') {
    return {
      date: snapshot.date,
      actual: actualDispatches,
      expectedTotal: 0,
      capacityTarget: 0,
      percentage: 100,
      tier: 'protected',
      backlog: 0,
      supplyGap: false,
      removedMidDay: snapshot.removedMidDay || 0,
      isRestDay: false,
      isFrozenDay: true,
      isPausedDay: false,
      igPaused,
      combinedPaused,
      igPauseReason,
      combinedPauseReason,
      zeroState: 'frozen',
      frozen: snapshot.status === 'frozen',
    };
  }

  if (snapshot.isRestDay || snapshot.zeroState === 'rest') {
    return {
      date: snapshot.date,
      actual: actualDispatches,
      expectedTotal: 0,
      capacityTarget: 0,
      percentage: 100,
      tier: 'protected',
      backlog: 0,
      supplyGap: false,
      removedMidDay: snapshot.removedMidDay || 0,
      isRestDay: true,
      isFrozenDay: false,
      isPausedDay: false,
      igPaused,
      combinedPaused,
      igPauseReason,
      combinedPauseReason,
      zeroState: 'rest',
      frozen: snapshot.status === 'frozen',
    };
  }

  if (snapshot.zeroState === 'pre_launch') {
    return {
      date: snapshot.date,
      actual: actualDispatches,
      expectedTotal: 0,
      capacityTarget: 0,
      percentage: null,
      tier: 'pre_launch',
      backlog: 0,
      supplyGap: false,
      removedMidDay: 0,
      isRestDay: false,
      isFrozenDay: false,
      isPausedDay: false,
      igPaused,
      combinedPaused,
      igPauseReason,
      combinedPauseReason,
      zeroState: 'pre_launch',
      frozen: snapshot.status === 'frozen',
    };
  }

  if (snapshot.expectedTotal <= 0 && actualDispatches === 0) {
    return {
      date: snapshot.date,
      actual: 0,
      expectedTotal: 0,
      capacityTarget: 0,
      percentage: null,
      tier: 'empty',
      backlog: 0,
      supplyGap: snapshot.supplyGap,
      removedMidDay: snapshot.removedMidDay || 0,
      isRestDay: false,
      isFrozenDay: false,
      isPausedDay: false,
      pauseReason: snapshot.pauseReason,
      igPaused,
      combinedPaused,
      igPauseReason,
      combinedPauseReason,
      zeroState: 'empty',
      frozen: snapshot.status === 'frozen',
    };
  }

  const effectiveExpected = Math.max(
    snapshot.expectedTotal,
    actualDispatches > 0 && snapshot.expectedTotal === 0 ? actualDispatches : 0
  );
  // From this fix forward (scheduleBased or open/non-frozen), grade out of 100% of total leads assigned for today (including follow-ups).
  // Past pre-fix frozen records retain their original capacity-capped denominator.
  const useScheduleTotal = snapshot.status !== 'frozen' || Boolean(snapshot.scheduleBased);
  const capacityTarget = useScheduleTotal
    ? Math.max(1, effectiveExpected)
    : Math.max(1, Math.min(effectiveExpected, dailyCapacity));
  const percentage = getGradeablePercentage(actualDispatches, capacityTarget, 'normal');
  const tier = evaluateExecutionTier(percentage, {
    streakMinPercent: quota.streakMinPercent,
  });
  const backlog = Math.max(0, effectiveExpected - actualDispatches);

  return {
    date: snapshot.date,
    actual: actualDispatches,
    expectedTotal: effectiveExpected,
    capacityTarget,
    expectedInitialIG: snapshot.expectedInitialIG,
    expectedInitialCombined: snapshot.expectedInitialCombined,
    expectedFollowups: snapshot.expectedFollowups,
    percentage,
    tier,
    backlog,
    supplyGap: useScheduleTotal ? false : Boolean(snapshot.supplyGap),
    removedMidDay: snapshot.removedMidDay || 0,
    isRestDay: false,
    isFrozenDay: false,
    isPausedDay: false,
    pauseReason: snapshot.pauseReason,
    igPaused,
    combinedPaused,
    igPauseReason,
    combinedPauseReason,
    zeroState: 'normal',
    frozen: snapshot.status === 'frozen',
    scheduleBased: useScheduleTotal,
  };
}

/**
 * Evaluates a specific date's Model A grade using immutable dispatchLog counts + obligation snapshot.
 */
export function evaluateDateObligationGrade(
  dateStr: string,
  providedLeads?: ChannelLead[],
  customQuota?: Partial<QuotaConfig>
): ObligationGradeResult {
  const normDate = toLocalDateString(dateStr) || getLocalTodayDateString();
  const actual = countDispatches(normDate);
  const igPaused = isDatePausedForChannel(normDate, 'instagram');
  const combinedPaused = isDatePausedForChannel(normDate, 'combined');

  if (isDatePaused(normDate) || (igPaused && combinedPaused)) {
    return {
      date: normDate,
      actual,
      expectedTotal: 0,
      capacityTarget: 0,
      percentage: 100,
      tier: 'protected',
      backlog: 0,
      supplyGap: false,
      removedMidDay: 0,
      isRestDay: false,
      isFrozenDay: false,
      isPausedDay: true,
      pauseReason: getPauseReasonForDate(normDate),
      igPaused: true,
      combinedPaused: true,
      igPauseReason: getPauseReasonForDate(normDate, 'instagram'),
      combinedPauseReason: getPauseReasonForDate(normDate, 'combined'),
      zeroState: 'paused',
      frozen: normDate < getLocalTodayDateString(),
    };
  }
  const snapshot = getOrCreateObligation(normDate, providedLeads, customQuota);
  return computeObligationGrade(snapshot, actual, customQuota);
}

/**
 * Wave priority sorting for Daily Queue: D14 -> D8 -> D4 -> D0.
 * Accounts for skipped days using elapsed days since initial outreach.
 */
export function getLeadWaveRank(lead: ChannelLead, todayStr = getLocalTodayDateString()): number {
  if (lead.channel === 'instagram') {
    return 4; // Instagram is strictly D0 single-touch
  }
  const effectiveInitial = resolveEffectiveInitialDate(lead);
  let fuCount =
    typeof lead.followupCount === 'number' && !Number.isNaN(lead.followupCount)
      ? lead.followupCount
      : 0;
  if (lead.followup3SentDate) fuCount = Math.max(fuCount, 3);
  else if (lead.followup2SentDate) fuCount = Math.max(fuCount, 2);
  else if (lead.followup1SentDate) fuCount = Math.max(fuCount, 1);

  const rawStatus = String(lead.status || '').trim().toLowerCase();
  const rawLeadStatus = String(lead.leadStatus || '').trim().toLowerCase();

  const hasSent = Boolean(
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
  if (hasSent) {
    const normF1 = toLocalDateString(lead.followup1Date);
    const normF2 = toLocalDateString(lead.followup2Date);
    const normF3 = toLocalDateString(lead.followup3Date);
    const daysElapsed = effectiveInitial
      ? getDaysElapsedLocal(effectiveInitial, todayStr)
      : fuCount === 0
      ? 4
      : fuCount === 1
      ? 8
      : 14;
    if ((normF3 ? todayStr >= normF3 : daysElapsed >= 14) && fuCount <= 2) return 1; // D14
    if ((normF2 ? todayStr >= normF2 : daysElapsed >= 8) && fuCount <= 1) return 2; // D8
    if ((normF1 ? todayStr >= normF1 : daysElapsed >= 4) && fuCount === 0) return 3; // D4
    if (fuCount === 2) return 1;
    if (fuCount === 1) return 2;
    return 3; // D4
  }
  return 4; // D0
}

export function sortLeadsByWavePriority<T extends ChannelLead>(leads: T[]): T[] {
  return [...leads].sort((a, b) => {
    const rankA = getLeadWaveRank(a);
    const rankB = getLeadWaveRank(b);
    if (rankA !== rankB) return rankA - rankB;

    // Earlier scheduled / due dates first
    const dueA =
      rankA === 1
        ? a.followup3Date
        : rankA === 2
        ? a.followup2Date
        : rankA === 3
        ? a.followup1Date
        : a.scheduledDate;
    const dueB =
      rankB === 1
        ? b.followup3Date
        : rankB === 2
        ? b.followup2Date
        : rankB === 3
        ? b.followup1Date
        : b.scheduledDate;

    const normA = toLocalDateString(dueA) || '9999-99-99';
    const normB = toLocalDateString(dueB) || '9999-99-99';
    if (normA !== normB) return normA.localeCompare(normB);

    return (a.numericId ?? 99999) - (b.numericId ?? 99999);
  });
}

/**
 * Detects 3 consecutive working days where backlog > 15 to warn operator to throttle intake.
 */
export function getIntakeThrottleWarning(
  todayStr = getLocalTodayDateString(),
  providedLeads?: ChannelLead[]
): {
  active: boolean;
  consecutiveDays: number;
  latestBacklog: number;
} {
  let workingChecked = 0;
  let consecutiveHigh = 0;
  let latestBacklog = 0;

  for (let i = 0; i < 21 && workingChecked < 3; i++) {
    const d = addLocalDays(todayStr, -i);
    const grade = evaluateDateObligationGrade(d, providedLeads);
    if (grade.isPausedDay || grade.isRestDay || grade.isFrozenDay || grade.zeroState === 'pre_launch') {
      continue;
    }
    workingChecked++;
    if (workingChecked === 1) {
      latestBacklog = grade.backlog;
    }
    if (grade.backlog > 15) {
      consecutiveHigh++;
    } else {
      break;
    }
  }

  return {
    active: workingChecked >= 3 && consecutiveHigh >= 3,
    consecutiveDays: consecutiveHigh,
    latestBacklog,
  };
}

/**
 * Generates strict 10-column CSV export for the 30-day obligation ledger:
 * date,expected_total,capacity_target,actual,percentage,tier,backlog,supply_gap,removed_mid_day,frozen
 */
export function exportObligationLedgerCsv(
  days = 30,
  todayStr = getLocalTodayDateString(),
  providedLeads?: ChannelLead[]
): string {
  const headers = [
    'date',
    'expected_total',
    'capacity_target',
    'actual',
    'percentage',
    'tier',
    'backlog',
    'supply_gap',
    'removed_mid_day',
    'frozen',
  ];

  const rows: string[] = [];
  for (let i = 0; i < days; i++) {
    const dateStr = addLocalDays(todayStr, -i);
    const grade = evaluateDateObligationGrade(dateStr, providedLeads);
    rows.push(
      [
        grade.date,
        grade.expectedTotal,
        grade.capacityTarget,
        grade.actual,
        grade.percentage === null ? '' : grade.percentage,
        grade.tier,
        grade.backlog,
        grade.supplyGap ? 'true' : 'false',
        grade.removedMidDay,
        grade.frozen ? 'true' : 'false',
      ].join(',')
    );
  }

  return [headers.join(','), ...rows].join('\n');
}
