import {
  CadenceLeadStatus,
  ChannelLead,
  ManualTouch,
  MockupPipelineState,
  MultiChannelType,
  ReplyOutcome,
} from '../types';
import {
  canonicalizeLeadName,
  getLocalTodayDateString,
  toLocalDateString,
} from './dispatchLog';
import {
  BACKSTAGE_LEADS_KEY,
  COMBINED_LEADS_KEY,
  INSTAGRAM_LEADS_KEY,
  addLocalDays,
  extractInstagramHandle,
} from './leadLifecycle';

export const SALES_PIPELINE_MIGRATION_KEY = 'outreach_sales_pipeline_v2_migrated';
export const SALES_PIPELINE_SEED_KEY = 'outreach_sales_pipeline_v2_seeded';

export const ALL_CADENCE_LEAD_STATUSES: CadenceLeadStatus[] = [
  'uncontacted',
  'contacted',
  'replied',
  'mockup_requested',
  'mockup_building',
  'mockup_delivered',
  'client',
  'closed_no_reply',
  'rejected',
  'hostile',
];

export const CADENCE_STATUS_LABELS: Record<CadenceLeadStatus, string> = {
  uncontacted: 'Uncontacted',
  contacted: 'Contacted',
  replied: 'Replied',
  mockup_requested: 'Mockup Requested',
  mockup_building: 'Mockup Building',
  mockup_delivered: 'Mockup Delivered',
  client: 'Client',
  closed_no_reply: 'Closed (No Reply)',
  rejected: 'Rejected',
  hostile: 'Hostile',
};

export const POST_REPLY_STATUSES = new Set<CadenceLeadStatus>([
  'replied',
  'mockup_requested',
  'mockup_building',
  'mockup_delivered',
  'client',
]);

export const TERMINAL_STATUSES = new Set<CadenceLeadStatus>([
  'closed_no_reply',
  'rejected',
  'hostile',
]);

const VALID_STATUS_SET = new Set<string>(ALL_CADENCE_LEAD_STATUSES);

const SEASONAL_KEYWORDS_REGEX =
  /\b(thanksgiving|black\s*friday|cyber\s*monday|christmas|xmas|holiday\s*special|holiday\s*menu|holiday\s*hours|halloween|new\s*year'?s?|valentine'?s?|easter|hanukkah|kwanzaa|st\.?\s*patrick'?s?|cinco\s*de\s*mayo|super\s*bowl|pumpkin\s*spice|mother'?s\s*day|father'?s\s*day|memorial\s*day|labor\s*day|independence\s*day|4th\s*of\s*july|winter\s*special|summer\s*special|spring\s*special|fall\s*special)\b/i;

/**
 * Maps legacy leadStatus values to the 10-state Sales Pipeline model without wiping any send dates.
 */
export function normalizeLegacyLeadStatus(
  rawStatus?: string | null,
  lead?: Partial<ChannelLead>
): CadenceLeadStatus {
  const raw = String(rawStatus || '').trim().toLowerCase();

  if (lead?.permanent_suppression || raw === 'hostile') {
    return 'hostile';
  }
  if (raw === 'not_sent' || raw === 'uncontacted') {
    return 'uncontacted';
  }
  if (raw === 'waiting_reply' || raw === 'seen' || raw === 'contacted') {
    return 'contacted';
  }
  if (raw === 'completed' || raw === 'closed_no_reply') {
    return 'closed_no_reply';
  }
  if (VALID_STATUS_SET.has(raw)) {
    return raw as CadenceLeadStatus;
  }

  // Fallback inference only when status is missing/unknown
  if (lead) {
    if (lead.outcome === 'hostile') return 'hostile';
    if (lead.outcome === 'rejected' || lead.rejection_reason) return 'rejected';
    if (lead.repliedAt || lead.reply_date) return 'replied';
    if (lead.isCompleted) return 'closed_no_reply';
    if (
      lead.initialSentDate ||
      lead.dmSent ||
      lead.followup1SentDate ||
      lead.followup2SentDate ||
      lead.followup3SentDate ||
      (lead.followupCount && lead.followupCount > 0)
    ) {
      return 'contacted';
    }
  }
  return 'uncontacted';
}

export function isProtectedPostReplyStatus(status?: string | null): boolean {
  const norm = String(status || '').trim().toLowerCase() as CadenceLeadStatus;
  return POST_REPLY_STATUSES.has(norm);
}

export function isTerminalLeadStatus(status?: string | null): boolean {
  const norm = String(status || '').trim().toLowerCase() as CadenceLeadStatus;
  return TERMINAL_STATUSES.has(norm);
}

export function isLeadPermanentlySuppressed(lead: Partial<ChannelLead> | null | undefined): boolean {
  if (!lead) return false;
  const status = String(lead.leadStatus || '').trim().toLowerCase();
  return Boolean(
    lead.permanent_suppression ||
      status === 'hostile' ||
      lead.outcome === 'hostile'
  );
}

/**
 * Returns true if the lead MUST NOT receive automated cadence messages or auto-status transitions.
 */
export function isLeadOutOfAutomatedSequence(lead: Partial<ChannelLead> | null | undefined): boolean {
  if (!lead) return true;
  if (isLeadPermanentlySuppressed(lead)) return true;
  const rawStatus = String(lead.leadStatus || '').trim().toLowerCase();
  if (
    rawStatus === 'completed' ||
    isProtectedPostReplyStatus(rawStatus) ||
    isTerminalLeadStatus(rawStatus)
  ) {
    return true;
  }
  if (lead.isCompleted) return true;
  if (lead.cadenceStatus === 'cancelled' || lead.cadenceStatus === 'completed') return true;
  if (lead.reply_date || lead.repliedAt) return true;
  return false;
}

/**
 * Calendar days elapsed between YYYY-MM-DD dates (laterDate - earlierDate).
 */
export function getCalendarDaysBetween(laterDateStr: string, earlierDateStr: string): number {
  const l = toLocalDateString(laterDateStr);
  const e = toLocalDateString(earlierDateStr);
  if (!l || !e) return 0;
  const [ly, lm, ld] = l.split('-').map(Number);
  const [ey, em, ed] = e.split('-').map(Number);
  const lMs = new Date(ly, lm - 1, ld).getTime();
  const eMs = new Date(ey, em - 1, ed).getTime();
  return Math.round((lMs - eMs) / (1000 * 60 * 60 * 24));
}

// ============================================================================
// CROSS-CHANNEL HOSTILE SUPPRESSION INDEX
// ============================================================================

function normalizeFbIdentity(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || /instagram\.com|instagr\.am/i.test(trimmed)) return '';
  if (!/facebook\.com|fb\.com|fb\.me/i.test(trimmed)) return '';
  return trimmed
    .replace(/^https?:\/\//, '')
    .replace(/^(www\.|m\.|mbasic\.)+/, '')
    .split(/[?#]/)[0]
    .replace(/\/+$/, '');
}

function normalizeEmailIdentity(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(/^mailto:/i, '').toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned) ? cleaned : '';
}

function extractLeadIdentities(lead: Partial<ChannelLead>): {
  ig: string;
  fb: string;
  email: string;
  name: string;
  city: string;
} {
  const ig =
    extractInstagramHandle(lead.instagram) ||
    extractInstagramHandle(lead.platformLink) ||
    extractInstagramHandle(lead.link) ||
    extractInstagramHandle(lead.rawDetails?.instagram) ||
    '';
  const fb =
    normalizeFbIdentity(lead.facebook) ||
    normalizeFbIdentity(lead.platformLink) ||
    normalizeFbIdentity(lead.link) ||
    '';
  const email =
    normalizeEmailIdentity(lead.email) ||
    normalizeEmailIdentity(lead.platformLink) ||
    normalizeEmailIdentity(lead.link) ||
    '';
  const name = canonicalizeLeadName(lead.name || '');
  const city = String(lead.city || lead.rawDetails?.city || lead.rawDetails?.location || '')
    .trim()
    .toLowerCase();
  return { ig, fb, email, name, city };
}

interface HostileIndex {
  hostileLeads: ChannelLead[];
  idChannelMap: Map<string, ChannelLead>;
  igMap: Map<string, ChannelLead>;
  fbMap: Map<string, ChannelLead>;
  emailMap: Map<string, ChannelLead>;
  nameBuckets: Map<string, { lead: ChannelLead; city: string }[]>;
}

const providedPoolIndexCache = new WeakMap<ChannelLead[], HostileIndex>();
let cachedStoredHostileIndex: HostileIndex | null = null;
let hostileCacheListenersBound = false;

export function invalidateHostileSuppressionCache(): void {
  cachedStoredHostileIndex = null;
}

function ensureHostileCacheListeners(): void {
  if (hostileCacheListenersBound || typeof window === 'undefined') return;
  hostileCacheListenersBound = true;
  const invalidate = () => {
    cachedStoredHostileIndex = null;
  };
  window.addEventListener('channel_leads_changed', invalidate);
  window.addEventListener('backstage_leads_changed', invalidate);
  window.addEventListener('crm_data_repaired', invalidate);
  window.addEventListener('storage', invalidate);
}

function buildHostileIndex(pool: ChannelLead[]): HostileIndex {
  const hostileLeads: ChannelLead[] = [];
  const idChannelMap = new Map<string, ChannelLead>();
  const igMap = new Map<string, ChannelLead>();
  const fbMap = new Map<string, ChannelLead>();
  const emailMap = new Map<string, ChannelLead>();
  const nameBuckets = new Map<string, { lead: ChannelLead; city: string }[]>();

  for (const existing of pool) {
    if (!isLeadPermanentlySuppressed(existing)) continue;
    hostileLeads.push(existing);

    if (existing.id && existing.channel) {
      const idKey = `${existing.channel}::${existing.id}`;
      if (!idChannelMap.has(idKey)) idChannelMap.set(idKey, existing);
    }

    const ex = extractLeadIdentities(existing);
    if (ex.ig && !igMap.has(ex.ig)) igMap.set(ex.ig, existing);
    if (ex.fb && !fbMap.has(ex.fb)) fbMap.set(ex.fb, existing);
    if (ex.email && !emailMap.has(ex.email)) emailMap.set(ex.email, existing);
    if (ex.name && ex.name.length >= 4) {
      const list = nameBuckets.get(ex.name);
      if (list) {
        list.push({ lead: existing, city: ex.city });
      } else {
        nameBuckets.set(ex.name, [{ lead: existing, city: ex.city }]);
      }
    }
  }

  return {
    hostileLeads,
    idChannelMap,
    igMap,
    fbMap,
    emailMap,
    nameBuckets,
  };
}

function readAllStoredLeadsSafe(): ChannelLead[] {
  const parseKey = (key: string): ChannelLead[] => {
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
  return [
    ...parseKey(COMBINED_LEADS_KEY),
    ...parseKey(INSTAGRAM_LEADS_KEY),
    ...parseKey(BACKSTAGE_LEADS_KEY),
  ];
}

function getHostileIndexForPool(providedAllLeads?: ChannelLead[]): HostileIndex {
  if (providedAllLeads) {
    let idx = providedPoolIndexCache.get(providedAllLeads);
    if (!idx) {
      idx = buildHostileIndex(providedAllLeads);
      providedPoolIndexCache.set(providedAllLeads, idx);
    }
    return idx;
  }

  ensureHostileCacheListeners();
  if (!cachedStoredHostileIndex) {
    cachedStoredHostileIndex = buildHostileIndex(readAllStoredLeadsSafe());
  }
  return cachedStoredHostileIndex;
}

export function getHostileSuppressedMatch(
  candidate: Partial<ChannelLead>,
  providedAllLeads?: ChannelLead[]
): ChannelLead | null {
  if (isLeadPermanentlySuppressed(candidate)) {
    return candidate as ChannelLead;
  }

  const index = getHostileIndexForPool(providedAllLeads);
  if (index.hostileLeads.length === 0) {
    return null;
  }

  if (candidate.id && candidate.channel) {
    const byId = index.idChannelMap.get(`${candidate.channel}::${candidate.id}`);
    if (byId) return byId;
  }

  const cand = extractLeadIdentities(candidate);
  if (cand.ig) {
    const byIg = index.igMap.get(cand.ig);
    if (byIg) return byIg;
  }
  if (cand.fb) {
    const byFb = index.fbMap.get(cand.fb);
    if (byFb) return byFb;
  }
  if (cand.email) {
    const byEmail = index.emailMap.get(cand.email);
    if (byEmail) return byEmail;
  }
  if (cand.name && cand.name.length >= 4) {
    const bucket = index.nameBuckets.get(cand.name);
    if (bucket) {
      for (const entry of bucket) {
        if (!cand.city || !entry.city || cand.city === entry.city) {
          return entry.lead;
        }
      }
    }
  }
  return null;
}

export function isLeadSuppressedAcrossChannels(
  candidate: Partial<ChannelLead>,
  providedAllLeads?: ChannelLead[]
): boolean {
  return Boolean(getHostileSuppressedMatch(candidate, providedAllLeads));
}

// ============================================================================
// MANUAL TOUCHES & REPLY LOGIC
// ============================================================================

export function getSortedManualTouches(lead: Partial<ChannelLead>): ManualTouch[] {
  if (!Array.isArray(lead.manual_touches)) return [];
  return [...lead.manual_touches]
    .filter((t) => Boolean(t && t.date))
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function getLatestTouchDate(lead: Partial<ChannelLead>): string | null {
  const touches = getSortedManualTouches(lead);
  if (touches.length > 0) {
    return toLocalDateString(touches[touches.length - 1].date) || touches[touches.length - 1].date;
  }
  const replyDate = toLocalDateString(lead.reply_date) || toLocalDateString(lead.repliedAt);
  if (replyDate) return replyDate;
  return toLocalDateString(lead.lastContactDate) || toLocalDateString(lead.initialSentDate) || null;
}

export function getReplyReminder(
  lead: Partial<ChannelLead>,
  todayStr = getLocalTodayDateString()
): {
  lastTouchDate: string | null;
  daysSinceTouch: number;
  message: string;
} {
  const lastTouchDate = getLatestTouchDate(lead);
  if (!lastTouchDate) {
    return {
      lastTouchDate: null,
      daysSinceTouch: 0,
      message: 'No contact in 0 days — review thread.',
    };
  }
  const diff = Math.max(0, getCalendarDaysBetween(todayStr, lastTouchDate));
  return {
    lastTouchDate,
    daysSinceTouch: diff,
    message: `No contact in ${diff} ${diff === 1 ? 'day' : 'days'} — review thread.`,
  };
}

export interface LogReplyPayload {
  reply_date: string;
  reply_text: string;
  reply_channel: string;
  outcome: ReplyOutcome | string;
  rejection_reason?: string;
  comment_engaged_before_dm: boolean;
  mockup_url?: string;
}

/**
 * Permanently removes the lead from all automated sequences and records structured reply data.
 */
export function applyLogReply(lead: ChannelLead, payload: LogReplyPayload): ChannelLead {
  const cleanDate = toLocalDateString(payload.reply_date) || getLocalTodayDateString();
  const outcome = String(payload.outcome || 'interested').trim().toLowerCase() as ReplyOutcome;
  const rejectionReason = (payload.rejection_reason || '').trim();

  let nextStatus: CadenceLeadStatus = 'replied';
  let permanentSuppression = lead.permanent_suppression;
  let mockupState: MockupPipelineState | undefined = lead.mockup_state;
  let requestedDate = lead.requested_date;

  if (outcome === 'rejected') {
    nextStatus = 'rejected';
  } else if (outcome === 'hostile') {
    nextStatus = 'hostile';
    permanentSuppression = true;
  } else if (outcome === 'mockup_requested') {
    nextStatus = 'mockup_requested';
    mockupState = lead.mockup_state || 'requested';
    requestedDate = lead.requested_date || cleanDate;
  } else {
    nextStatus = 'replied';
  }

  const nowIso = new Date().toISOString();

  return {
    ...lead,
    leadStatus: nextStatus,
    reply_date: cleanDate,
    reply_text: payload.reply_text.trim(),
    reply_channel: payload.reply_channel || (lead.channel === 'instagram' ? 'instagram' : 'email'),
    outcome,
    rejection_reason:
      outcome === 'rejected'
        ? rejectionReason
        : outcome === 'hostile'
        ? rejectionReason || 'hostile'
        : lead.rejection_reason,
    comment_engaged_before_dm: Boolean(payload.comment_engaged_before_dm),
    permanent_suppression: permanentSuppression,
    repliedAt: lead.repliedAt || `${cleanDate}T12:00:00`,
    // Permanently exit automated sequences:
    cadenceStatus: outcome === 'hostile' ? 'cancelled' : 'completed',
    isCompleted: true,
    scheduledDate: undefined,
    followup1Date: lead.followup1SentDate ? lead.followup1Date : undefined,
    followup2Date: lead.followup2SentDate ? lead.followup2Date : undefined,
    followup3Date: lead.followup3SentDate ? lead.followup3Date : undefined,
    // Mockup defaults if requested
    ...(mockupState ? { mockup_state: mockupState } : {}),
    ...(requestedDate ? { requested_date: requestedDate } : {}),
    ...(payload.mockup_url?.trim()
      ? {
          mockup_url: payload.mockup_url.trim(),
          mockupUrl: payload.mockup_url.trim(),
          mockupLink: payload.mockup_url.trim(),
        }
      : {}),
    ...(outcome === 'hostile' ? { cancelledAt: nowIso, cancelledReason: rejectionReason || 'hostile' } : {}),
  };
}

export function applyManualTouch(
  lead: ChannelLead,
  touch: ManualTouch
): ChannelLead {
  const cleanDate = toLocalDateString(touch.date) || getLocalTodayDateString();
  const nextEntry: ManualTouch = {
    date: cleanDate,
    message_text: touch.message_text.trim(),
    channel: touch.channel || (lead.channel === 'instagram' ? 'instagram' : 'email'),
  };
  const existing = Array.isArray(lead.manual_touches) ? lead.manual_touches : [];
  const nextTouches = [...existing, nextEntry].sort((a, b) => a.date.localeCompare(b.date));
  return {
    ...lead,
    manual_touches: nextTouches,
    lastContactDate: cleanDate,
  };
}

// ============================================================================
// TERMINAL STATUS, MARK BLOCKED (HOSTILE) & REVIVE RULES
// ============================================================================

export function applyMarkBlockedHostile(
  lead: ChannelLead,
  reason = 'hostile'
): ChannelLead {
  const nowIso = new Date().toISOString();
  const cleanReason = reason.trim() || 'hostile';
  return {
    ...lead,
    leadStatus: 'hostile',
    permanent_suppression: true,
    rejection_reason: cleanReason,
    outcome: 'hostile',
    cadenceStatus: 'cancelled',
    isCompleted: true,
    completedAt: lead.completedAt || nowIso,
    cancelledReason: cleanReason,
    cancelledAt: nowIso,
    scheduledDate: undefined,
    followup1Date: lead.followup1SentDate ? lead.followup1Date : undefined,
    followup2Date: lead.followup2SentDate ? lead.followup2Date : undefined,
    followup3Date: lead.followup3SentDate ? lead.followup3Date : undefined,
  };
}

/**
 * Propagates hostile suppression across BOTH active channel lists and Backstage
 * so matching profiles across Instagram and Combined are immediately blocked.
 */
export function propagateHostileAcrossStores(blockedLead: ChannelLead): void {
  if (typeof localStorage === 'undefined') return;
  const targets = [COMBINED_LEADS_KEY, INSTAGRAM_LEADS_KEY, BACKSTAGE_LEADS_KEY];
  for (const key of targets) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) continue;
      let changed = false;
      const updated = parsed.map((item: ChannelLead) => {
        if (!item) return item;
        if (item.id === blockedLead.id && item.channel === blockedLead.channel) {
          return item;
        }
        if (getHostileSuppressedMatch(item, [blockedLead])) {
          changed = true;
          return applyMarkBlockedHostile(item, blockedLead.rejection_reason || 'hostile');
        }
        return item;
      });
      if (changed) {
        localStorage.setItem(key, JSON.stringify(updated));
        invalidateHostileSuppressionCache();
        if (typeof window !== 'undefined') {
          if (key === COMBINED_LEADS_KEY) {
            window.dispatchEvent(
              new CustomEvent('channel_leads_changed', {
                detail: { channel: 'combined', leads: updated },
              })
            );
          } else if (key === INSTAGRAM_LEADS_KEY) {
            window.dispatchEvent(
              new CustomEvent('channel_leads_changed', {
                detail: { channel: 'instagram', leads: updated },
              })
            );
          } else if (key === BACKSTAGE_LEADS_KEY) {
            window.dispatchEvent(new CustomEvent('backstage_leads_changed', { detail: updated }));
          }
        }
      }
    } catch {
      // ignore storage errors
    }
  }
}

export function getClosedReferenceDate(lead: Partial<ChannelLead>): string | null {
  return (
    toLocalDateString(lead.followup3SentDate) ||
    toLocalDateString(lead.followup2SentDate) ||
    toLocalDateString(lead.followup1SentDate) ||
    toLocalDateString(lead.initialSentDate) ||
    toLocalDateString(lead.lastContactDate) ||
    toLocalDateString(lead.completedAt) ||
    toLocalDateString(lead.createdAt) ||
    null
  );
}

export function getReviveEligibility(
  lead: ChannelLead,
  todayStr = getLocalTodayDateString()
): {
  allowed: boolean;
  reason?: string;
  daysSinceClosed?: number;
  daysRemaining?: number;
  requiresNewThread?: boolean;
} {
  if (isLeadPermanentlySuppressed(lead)) {
    return {
      allowed: false,
      reason: 'Permanently suppressed (hostile — blocked across both channels).',
    };
  }

  const status = normalizeLegacyLeadStatus(lead.leadStatus, lead);
  if (status === 'closed_no_reply') {
    const refDate = getClosedReferenceDate(lead);
    if (!refDate) {
      return {
        allowed: false,
        reason: 'Missing last contact date — 60-day cooling period required before new thread.',
      };
    }
    const elapsed = getCalendarDaysBetween(todayStr, refDate);
    if (elapsed < 60) {
      const remaining = 60 - elapsed;
      return {
        allowed: false,
        daysSinceClosed: elapsed,
        daysRemaining: remaining,
        reason: `Cooldown active: ${elapsed}/60 days elapsed (${remaining}d remaining before new thread).`,
      };
    }
    return {
      allowed: true,
      daysSinceClosed: elapsed,
      daysRemaining: 0,
      requiresNewThread: true,
    };
  }

  if (status === 'rejected') {
    return {
      allowed: true,
      requiresNewThread: true,
    };
  }

  return {
    allowed: false,
    reason: 'Lead is not in a revivable terminal status.',
  };
}

/**
 * Revives a non-hostile terminal lead as a NEW thread (preserving historical notes/logs in notes if needed).
 */
export function applyReviveLead(
  lead: ChannelLead,
  todayStr = getLocalTodayDateString()
): ChannelLead {
  if (isLeadPermanentlySuppressed(lead)) {
    return lead; // Hostile can NEVER clear permanent_suppression
  }
  const eligibility = getReviveEligibility(lead, todayStr);
  if (!eligibility.allowed) {
    return lead;
  }

  const nextThreadCount = (lead.revive_thread_count || 0) + 1;
  const archiveHistoryNote = [
    lead.notes?.trim(),
    `[Thread #${nextThreadCount + 1} started ${todayStr}; prev D0: ${lead.initialSentDate || 'n/a'}, status: ${lead.leadStatus}]`,
  ]
    .filter(Boolean)
    .join('\n');

  return {
    ...lead,
    leadStatus: 'uncontacted',
    isCompleted: false,
    completedAt: undefined,
    cadenceStatus: 'running',
    cancelledAt: undefined,
    cancelledReason: undefined,
    // Reset thread send state for a fresh new thread
    initialSentDate: undefined,
    followup1Date: undefined,
    followup2Date: undefined,
    followup3Date: undefined,
    followup1SentDate: undefined,
    followup2SentDate: undefined,
    followup3SentDate: undefined,
    followupCount: 0,
    dmSent: false,
    dmSentAt: undefined,
    dispatchDate: undefined,
    dispatchedAt: undefined,
    status: undefined,
    isSeen: false,
    repliedAt: undefined,
    reply_date: undefined,
    reply_text: undefined,
    outcome: undefined,
    rejection_reason: undefined,
    scheduledDate: addLocalDays(todayStr, 1),
    revived_at: todayStr,
    revive_thread_count: nextThreadCount,
    notes: archiveHistoryNote,
  };
}

// ============================================================================
// MOCKUP PIPELINE HELPERS
// ============================================================================

export function getEffectiveMockupState(lead: ChannelLead): MockupPipelineState {
  if (lead.mockup_state) return lead.mockup_state;
  if (lead.response_received) return 'responded';
  if (lead.leadStatus === 'mockup_delivered' || lead.delivered_date) return 'delivered';
  if (lead.leadStatus === 'mockup_building' || lead.built_date) return 'building';
  return 'requested';
}

export function applyMockupTransition(
  lead: ChannelLead,
  nextState: MockupPipelineState,
  todayStr = getLocalTodayDateString()
): ChannelLead {
  const next: ChannelLead = {
    ...lead,
    mockup_state: nextState,
  };

  if (nextState === 'requested') {
    next.requested_date = next.requested_date || todayStr;
    next.leadStatus = 'mockup_requested';
  } else if (nextState === 'building') {
    next.requested_date = next.requested_date || todayStr;
    next.built_date = next.built_date || todayStr;
    next.leadStatus = 'mockup_building';
  } else if (nextState === 'delivered') {
    next.requested_date = next.requested_date || todayStr;
    next.built_date = next.built_date || todayStr;
    next.delivered_date = next.delivered_date || todayStr;
    next.leadStatus = 'mockup_delivered';
  } else if (nextState === 'responded') {
    next.delivered_date = next.delivered_date || todayStr;
    next.response_received = true;
    if (lead.leadStatus !== 'client') {
      next.leadStatus = 'mockup_delivered';
    }
  } else if (nextState === 'no_response') {
    next.delivered_date = next.delivered_date || todayStr;
    next.response_received = false;
    next.leadStatus = 'mockup_delivered';
  }

  return next;
}

// ============================================================================
// SEND GUARDS: D8 FRESH SCREENSHOT
// ============================================================================

export function getEffectiveProofCapturedDate(lead: Partial<ChannelLead>): string | null {
  const explicit = toLocalDateString(lead.proof_captured_date);
  if (explicit) return explicit;
  if (Array.isArray(lead.evidenceImages) && lead.evidenceImages.length > 0) {
    const dates = lead.evidenceImages
      .map((img) => toLocalDateString(img.uploadedAt))
      .filter(Boolean) as string[];
    if (dates.length > 0) {
      return dates.sort().reverse()[0];
    }
  }
  return toLocalDateString(lead.mockupUploadedAt) || null;
}

export function findSeasonalProofKeyword(lead: Partial<ChannelLead>): string | null {
  const textSources = [
    lead.proof_text,
    ...(Array.isArray(lead.evidenceImages) ? lead.evidenceImages.map((img) => img.fileName) : []),
    lead.mockupFileName,
  ]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(' ');

  if (!textSources) return null;
  const match = textSources.match(SEASONAL_KEYWORDS_REGEX);
  return match ? match[0] : null;
}

export function validateD8ProofFreshness(
  lead: Partial<ChannelLead>,
  todayStr = getLocalTodayDateString()
): {
  allowed: boolean;
  reason?: string;
  ageDays: number | null;
  capturedDate: string | null;
  seasonalMatch: string | null;
} {
  const capturedDate = getEffectiveProofCapturedDate(lead);
  const seasonalMatch = findSeasonalProofKeyword(lead);

  if (seasonalMatch) {
    const ageDays = capturedDate ? getCalendarDaysBetween(todayStr, capturedDate) : null;
    return {
      allowed: false,
      reason: `Proof text contains seasonal keyword "${seasonalMatch}" — refresh screenshot & proof text before D8.`,
      ageDays,
      capturedDate,
      seasonalMatch,
    };
  }

  if (!capturedDate) {
    return {
      allowed: false,
      reason: 'Missing proof_captured_date — verify or upload screenshot captured within 7 days.',
      ageDays: null,
      capturedDate: null,
      seasonalMatch: null,
    };
  }

  const ageDays = getCalendarDaysBetween(todayStr, capturedDate);
  if (ageDays > 7) {
    return {
      allowed: false,
      reason: `Stale proof screenshot (${ageDays} days old from ${capturedDate}) — must be ≤ 7 days old.`,
      ageDays,
      capturedDate,
      seasonalMatch: null,
    };
  }

  return {
    allowed: true,
    ageDays: Math.max(0, ageDays),
    capturedDate,
    seasonalMatch: null,
  };
}

// ============================================================================
// ONE-TIME MIGRATION & FIRST-RUN SEED (IG-50 & CM-12)
// ============================================================================

export function migrateSingleLeadForSalesPipeline(lead: ChannelLead): {
  lead: ChannelLead;
  changed: boolean;
} {
  const nextStatus = normalizeLegacyLeadStatus(lead.leadStatus, lead);
  let changed = false;

  const next: ChannelLead = { ...lead };

  if (next.leadStatus !== nextStatus) {
    next.leadStatus = nextStatus;
    changed = true;
  }

  // Legacy 'seen' mapped to 'contacted' while preserving isSeen flag
  if (String(lead.leadStatus || '').toLowerCase() === 'seen' && !next.isSeen) {
    next.isSeen = true;
    changed = true;
  }

  // Ensure reply_date is synced if repliedAt exists
  if (isProtectedPostReplyStatus(nextStatus) && !next.reply_date && next.repliedAt) {
    const rd = toLocalDateString(next.repliedAt);
    if (rd) {
      next.reply_date = rd;
      changed = true;
    }
  }

  // Ensure mockup_url / mockupUrl mirror each other when present
  if (next.mockup_url && !next.mockupUrl) {
    next.mockupUrl = next.mockup_url;
    changed = true;
  } else if (next.mockupUrl && !next.mockup_url && isProtectedPostReplyStatus(nextStatus)) {
    next.mockup_url = next.mockupUrl;
    changed = true;
  }

  // Ensure post-reply / terminal leads are permanently out of automated cadence
  if ((isProtectedPostReplyStatus(nextStatus) || isTerminalLeadStatus(nextStatus)) && !next.isCompleted) {
    next.isCompleted = true;
    changed = true;
  }
  if (nextStatus === 'hostile' && !next.permanent_suppression) {
    next.permanent_suppression = true;
    next.cadenceStatus = 'cancelled';
    changed = true;
  }

  // Default proof_captured_date from evidence upload if missing
  if (!next.proof_captured_date) {
    const inferredProofDate = getEffectiveProofCapturedDate(next);
    if (inferredProofDate) {
      next.proof_captured_date = inferredProofDate;
      changed = true;
    }
  }

  return { lead: next, changed };
}

function buildOrPatchIg50ForeignGrill(existing?: ChannelLead): ChannelLead {
  const nowIso = new Date().toISOString();
  return {
    id: 'IG-50',
    numericId: 50,
    channel: 'instagram',
    sortOrder: existing?.sortOrder ?? 49,
    createdAt: existing?.createdAt || '2026-11-28T12:00:00.000Z',
    link: existing?.link || 'https://instagram.com/foreigngrill',
    platformLink: existing?.platformLink || existing?.link || 'https://instagram.com/foreigngrill',
    instagram: existing?.instagram || '@foreigngrill',
    ...existing,
    name: existing?.name || 'Foreign Grill',
    // Required seed fields:
    leadStatus: 'replied',
    reply_date: '2026-12-02',
    repliedAt: existing?.repliedAt || '2026-12-02T12:00:00',
    reply_channel: existing?.reply_channel || 'instagram',
    outcome: 'mockup_requested',
    comment_engaged_before_dm: true,
    mockup_url: 'https://foreign-grill.ridgewebstudio.com',
    mockupUrl: 'https://foreign-grill.ridgewebstudio.com',
    mockupLink: 'https://foreign-grill.ridgewebstudio.com',
    hasMockup: true,
    requested_date: existing?.requested_date || '2026-12-02',
    delivered_date: '2026-12-03',
    mockup_state: 'delivered',
    response_received: existing?.response_received ?? false,
    // Cancel steps 3 & 4 while preserving any existing step 1 & 2 send dates:
    cadenceStatus: 'completed',
    isCompleted: true,
    completedAt: existing?.completedAt || nowIso,
    scheduledDate: undefined,
    followup2Date: undefined,
    followup3Date: undefined,
  };
}

function buildOrPatchCm12PitStop(existing?: ChannelLead): ChannelLead {
  const nowIso = new Date().toISOString();
  return {
    id: 'CM-12',
    numericId: 12,
    channel: 'combined',
    sortOrder: existing?.sortOrder ?? 11,
    createdAt: existing?.createdAt || '2026-11-20T12:00:00.000Z',
    link: existing?.link || '',
    platformLink: existing?.platformLink || existing?.link || '',
    ...existing,
    name: existing?.name || 'Pit Stop Catering',
    // Required seed fields:
    leadStatus: 'hostile',
    permanent_suppression: true,
    rejection_reason: 'hostile',
    outcome: 'hostile',
    // Cancel unsent D14 while preserving existing sent dates:
    cadenceStatus: 'cancelled',
    isCompleted: true,
    completedAt: existing?.completedAt || nowIso,
    cancelledReason: 'hostile',
    cancelledAt: existing?.cancelledAt || nowIso,
    scheduledDate: undefined,
    followup3Date: undefined,
  };
}

/**
 * Runs one-time Sales Pipeline migration (idempotent for status normalization)
 * and first-run seed injection (IG-50 Foreign Grill & CM-12 Pit Stop Catering).
 */
export function runSalesPipelineMigrationAndSeed(forceSeedCheck = false): {
  migratedCount: number;
  seeded: boolean;
} {
  if (typeof localStorage === 'undefined') {
    return { migratedCount: 0, seeded: false };
  }

  let migratedCount = 0;
  let seeded = false;

  const shouldSeed = forceSeedCheck || localStorage.getItem(SALES_PIPELINE_SEED_KEY) !== 'true';

  const loadRaw = (key: string): ChannelLead[] => {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };

  let combined = loadRaw(COMBINED_LEADS_KEY);
  let instagram = loadRaw(INSTAGRAM_LEADS_KEY);
  let backstage = loadRaw(BACKSTAGE_LEADS_KEY);

  let combinedChanged = false;
  let igChanged = false;
  let backstageChanged = false;

  combined = combined.map((lead) => {
    const res = migrateSingleLeadForSalesPipeline(lead);
    if (res.changed) {
      migratedCount++;
      combinedChanged = true;
    }
    return res.lead;
  });

  instagram = instagram.map((lead) => {
    const res = migrateSingleLeadForSalesPipeline(lead);
    if (res.changed) {
      migratedCount++;
      igChanged = true;
    }
    return res.lead;
  });

  backstage = backstage.map((lead) => {
    const res = migrateSingleLeadForSalesPipeline(lead);
    if (res.changed) {
      migratedCount++;
      backstageChanged = true;
    }
    return res.lead;
  });

  if (shouldSeed) {
    // IG-50 (Foreign Grill)
    const ig50Idx = instagram.findIndex(
      (l) =>
        l.id === 'IG-50' ||
        canonicalizeLeadName(l.name) === canonicalizeLeadName('Foreign Grill')
    );
    if (ig50Idx >= 0) {
      instagram[ig50Idx] = buildOrPatchIg50ForeignGrill(instagram[ig50Idx]);
    } else {
      instagram.push(buildOrPatchIg50ForeignGrill());
      instagram.sort((a, b) => (a.numericId ?? 99999) - (b.numericId ?? 99999));
    }
    igChanged = true;

    // CM-12 (Pit Stop Catering)
    const cm12Idx = combined.findIndex(
      (l) =>
        l.id === 'CM-12' ||
        canonicalizeLeadName(l.name) === canonicalizeLeadName('Pit Stop Catering')
    );
    if (cm12Idx >= 0) {
      combined[cm12Idx] = buildOrPatchCm12PitStop(combined[cm12Idx]);
    } else {
      combined.push(buildOrPatchCm12PitStop());
      combined.sort((a, b) => (a.numericId ?? 99999) - (b.numericId ?? 99999));
    }
    combinedChanged = true;
    seeded = true;
    localStorage.setItem(SALES_PIPELINE_SEED_KEY, 'true');
  }

  localStorage.setItem(SALES_PIPELINE_MIGRATION_KEY, 'true');

  if (combinedChanged) {
    localStorage.setItem(COMBINED_LEADS_KEY, JSON.stringify(combined));
  }
  if (igChanged) {
    localStorage.setItem(INSTAGRAM_LEADS_KEY, JSON.stringify(instagram));
  }
  if (backstageChanged) {
    localStorage.setItem(BACKSTAGE_LEADS_KEY, JSON.stringify(backstage));
  }
  if (combinedChanged || igChanged || backstageChanged) {
    invalidateHostileSuppressionCache();
  }

  return { migratedCount, seeded };
}

// ============================================================================
// PROGRESS DASHBOARD METRICS
// ============================================================================

function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(1));
}

export interface SalesPipelineMetrics {
  statusCounts: Record<CadenceLeadStatus, number>;
  totalLeads: number;
  contactedPoolCount: number;
  repliedCount: number;
  mockupRequestedCount: number;
  mockupDeliveredCount: number;
  clientCount: number;
  replyRate: number; // %
  mockupRequestRate: number; // % of replies (or contacted) that requested mockup
  deliveryRate: number; // % of requested mockups delivered
  closeRate: number; // % of contacted/replied converted to client
  medianDaysInitialToReply: number | null;
  medianDaysReplyToMockupRequest: number | null;
  medianDaysRequestToDelivery: number | null;
  medianDaysDeliveryToResponse: number | null;
  staleOrMissingProofD8Count: number;
}

export function computeSalesPipelineMetrics(
  allLeads: ChannelLead[],
  todayStr = getLocalTodayDateString()
): SalesPipelineMetrics {
  const statusCounts: Record<CadenceLeadStatus, number> = {
    uncontacted: 0,
    contacted: 0,
    replied: 0,
    mockup_requested: 0,
    mockup_building: 0,
    mockup_delivered: 0,
    client: 0,
    closed_no_reply: 0,
    rejected: 0,
    hostile: 0,
  };

  const d0ToReplySamples: number[] = [];
  const replyToReqSamples: number[] = [];
  const reqToDelivSamples: number[] = [];
  const delivToRespSamples: number[] = [];

  let staleOrMissingProofD8Count = 0;
  let contactedPoolCount = 0;
  let repliedEverCount = 0;
  let mockupRequestedEverCount = 0;
  let mockupDeliveredEverCount = 0;
  let clientCount = 0;

  for (const lead of allLeads) {
    if (!lead || lead.isArchived) continue;
    const status = normalizeLegacyLeadStatus(lead.leadStatus, lead);
    statusCounts[status] = (statusCounts[status] || 0) + 1;

    const hasContacted =
      status !== 'uncontacted' ||
      Boolean(lead.initialSentDate || lead.dmSent || lead.followup1SentDate);
    if (hasContacted) {
      contactedPoolCount++;
    }

    const hasReplied =
      isProtectedPostReplyStatus(status) ||
      Boolean(lead.reply_date || lead.repliedAt) ||
      status === 'rejected' ||
      (status === 'hostile' && Boolean(lead.reply_date));
    if (hasReplied) {
      repliedEverCount++;
    }

    const hasRequestedMockup =
      status === 'mockup_requested' ||
      status === 'mockup_building' ||
      status === 'mockup_delivered' ||
      status === 'client' ||
      lead.outcome === 'mockup_requested' ||
      Boolean(lead.requested_date || lead.mockup_state);
    if (hasRequestedMockup) {
      mockupRequestedEverCount++;
    }

    const hasDeliveredMockup =
      status === 'mockup_delivered' ||
      status === 'client' ||
      lead.mockup_state === 'delivered' ||
      lead.mockup_state === 'responded' ||
      lead.mockup_state === 'no_response' ||
      Boolean(lead.delivered_date);
    if (hasDeliveredMockup) {
      mockupDeliveredEverCount++;
    }

    if (status === 'client') {
      clientCount++;
    }

    // Median day samples
    const initialDate = toLocalDateString(lead.initialSentDate) || toLocalDateString(lead.dmSentAt);
    const replyDate = toLocalDateString(lead.reply_date) || toLocalDateString(lead.repliedAt);
    const reqDate = toLocalDateString(lead.requested_date);
    const delivDate = toLocalDateString(lead.delivered_date);
    const latestTouch = getLatestTouchDate(lead);

    if (initialDate && replyDate && replyDate >= initialDate) {
      d0ToReplySamples.push(getCalendarDaysBetween(replyDate, initialDate));
    }
    if (replyDate && reqDate && reqDate >= replyDate) {
      replyToReqSamples.push(getCalendarDaysBetween(reqDate, replyDate));
    }
    if (reqDate && delivDate && delivDate >= reqDate) {
      reqToDelivSamples.push(getCalendarDaysBetween(delivDate, reqDate));
    }
    if (delivDate && lead.response_received && latestTouch && latestTouch >= delivDate) {
      delivToRespSamples.push(getCalendarDaysBetween(latestTouch, delivDate));
    }

    // Contacted leads with D8 guard failures
    if (status === 'contacted' && (lead.followupCount ?? 0) === 1 && !lead.followup2SentDate) {
      if (!validateD8ProofFreshness(lead, todayStr).allowed) {
        staleOrMissingProofD8Count++;
      }
    }
  }

  const pct = (num: number, den: number) =>
    den > 0 ? Number(((num / den) * 100).toFixed(1)) : 0;

  return {
    statusCounts,
    totalLeads: allLeads.filter((l) => !l.isArchived).length,
    contactedPoolCount,
    repliedCount: repliedEverCount,
    mockupRequestedCount: mockupRequestedEverCount,
    mockupDeliveredCount: mockupDeliveredEverCount,
    clientCount,
    replyRate: pct(repliedEverCount, contactedPoolCount),
    mockupRequestRate: pct(mockupRequestedEverCount, repliedEverCount || contactedPoolCount),
    deliveryRate: pct(mockupDeliveredEverCount, mockupRequestedEverCount),
    closeRate: pct(clientCount, contactedPoolCount),
    medianDaysInitialToReply: computeMedian(d0ToReplySamples),
    medianDaysReplyToMockupRequest: computeMedian(replyToReqSamples),
    medianDaysRequestToDelivery: computeMedian(reqToDelivSamples),
    medianDaysDeliveryToResponse: computeMedian(delivToRespSamples),
    staleOrMissingProofD8Count,
  };
}
