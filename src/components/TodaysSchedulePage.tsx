import React, { useState, useEffect, useMemo } from 'react';
import {
  CalendarDays,
  Send,
  Clock,
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Copy,
  Check,
  Mail,
  Instagram,
  Facebook,
  X,
  RotateCcw,
  Target,
  Trophy,
  Sparkles,
  StickyNote,
  Coffee,
  Snowflake,
  Play,
  Flame,
  Layers,
  ArrowRight,
  Lock,
  Timer,
  Bell,
  Zap,
  MessageSquare,
  PauseCircle,
  Camera,
  Download,
} from 'lucide-react';
import { ChannelLead, MultiChannelType } from '../types';
import { QuickNoteModal } from './QuickNoteModal';
import { SundayPrepView } from './SundayPrepView';
import { TestLinkButton } from './TestLinkButton';
import { EvidenceViewerModal } from './EvidenceViewerModal';
import { ReplyLoggerModal } from './ReplyLoggerModal';
import { CooldownTimer } from './CooldownTimer';
import {
  getLeadEvidenceCount,
  getLeadEvidenceImages,
  getEvidenceImageSrc,
  downloadEvidenceImage,
} from '../utils/evidenceStorage';
import {
  applyMarkBlockedHostile,
  isLeadOutOfAutomatedSequence,
  isLeadSuppressedAcrossChannels,
  propagateHostileAcrossStores,
} from '../utils/salesPipeline';
import {
  PauseChannelKey,
  getCalendarDaysDiff,
  resolvePauseChannel,
} from '../utils/globalPause';
import {
  recordTodayCompletion,
  calculateDailyExecutionScore,
  getExecutionTierMeta,
  getQuotaSettings,
} from '../utils/historyStorage';
import { getSupplyGapBadgeMeta } from '../utils/executionTiers';
import { getOrphanedCadences } from '../utils/leadLifecycle';
import { sortLeadsByWavePriority, getIntakeThrottleWarning } from '../utils/dailyObligation';
import {
  playSuccessChime,
  playNotificationChime,
  playGoalAccomplishedFanfare,
} from '../utils/soundEffects';
import {
  getPlatformLink,
  getBlindRouteLink,
  getLeadEmail,
} from '../utils/channelStorage';
import {
  getLocalTodayStr,
  getLocalTomorrowStr,
  normalizeToLocalDateStr,
  toCleanDateStr,
  isDateToday,
  isDateOverdue,
  addDays,
  isTodaySunday,
  markInitialSent,
  markFollowupSent,
  toggleLeadSeen,
  isLeadDismissedToday,
  isInitialSentToday,
  isDay4FollowupDue,
  isDay8FollowupDue,
  isDay14FollowupDue,
  revertInitialSent,
  getCadenceMessageTemplates,
  resolveLeadCadenceStep,
  ResolvedCadenceStep,
  getEffectiveInitialSentDate,
  getMessageForCadenceStage,
  isEmailOnlyLead,
  isLeadWarmedBeforeToday,
  isLeadWarmedToday,
  isManualWarmupOverrideEnabled,
  setManualWarmupOverride,
  resolveLeadSystemVersion,
} from '../utils/cadenceEngine';
import {
  getChannelCooldownExpiresAt,
  getChannelCooldownRemaining,
  startChannelCooldown,
  formatCooldownTime,
  getWarmupCooldownExpiresAt,
  getWarmupCooldownRemaining,
  startWarmupCooldown,
  getLeadWarmupPlatform,
} from '../utils/antiSpamLock';

interface TodaysSchedulePageProps {
  combinedLeads?: ChannelLead[];
  emailLeads?: ChannelLead[];
  instagramLeads: ChannelLead[];
  facebookLeads?: ChannelLead[];
  onUpdateCombinedLeads?: (leads: ChannelLead[]) => void;
  onUpdateEmailLeads?: (leads: ChannelLead[]) => void;
  onUpdateInstagramLeads: (leads: ChannelLead[]) => void;
  onUpdateFacebookLeads?: (leads: ChannelLead[]) => void;
  onNavigateToChannel: (channel: MultiChannelType) => void;
  onNavigateToBackstage?: () => void;
  isFrozen?: boolean;
  onToggleFreeze?: () => void;
  igPaused?: boolean;
  igPauseReason?: string;
  igPauseStartDate?: string;
  combinedPaused?: boolean;
  combinedPauseReason?: string;
  combinedPauseStartDate?: string;
  onRequestPauseChannel?: (channel: PauseChannelKey) => void;
  onResumeChannelPause?: (channel: PauseChannelKey) => void;
}

export const TodaysSchedulePage: React.FC<TodaysSchedulePageProps> = ({
  combinedLeads,
  emailLeads = [],
  instagramLeads,
  facebookLeads = [],
  onUpdateCombinedLeads,
  onUpdateEmailLeads,
  onUpdateInstagramLeads,
  onUpdateFacebookLeads,
  onNavigateToChannel,
  onNavigateToBackstage,
  isFrozen = false,
  onToggleFreeze,
  igPaused = false,
  igPauseReason,
  igPauseStartDate,
  combinedPaused = false,
  combinedPauseReason,
  combinedPauseStartDate,
  onResumeChannelPause,
}) => {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [noteModalLead, setNoteModalLead] = useState<ChannelLead | null>(null);
  const [evidenceModalLead, setEvidenceModalLead] = useState<ChannelLead | null>(null);
  const [replyModalLead, setReplyModalLead] = useState<ChannelLead | null>(null);
  const [showFrozenOverride, setShowFrozenOverride] = useState(false);
  const [editingPricePairLeadId, setEditingPricePairLeadId] = useState<string | null>(null);
  const [pricePairDraft, setPricePairDraft] = useState('');

  // Dedicated Modal State for Requirement 2
  // 'none' | 'ig_leads' | 'combined_leads' | 'warmup_leads'
  const [activeModal, setActiveModal] = useState<'none' | 'ig_leads' | 'combined_leads' | 'warmup_leads'>('none');

  // Verification Toast for Warm-Up Actions
  const [warmupToast, setWarmupToast] = useState<{
    id: string;
    leadName: string;
    action: 'warmed' | 'locked';
    channel: string;
    timestamp: string;
    notice?: string;
  } | null>(null);

  // Friendly Feedback Toast when user clicks a button during an 8-minute cooling break
  const [coolingToast, setCoolingToast] = useState<{
    platform: 'Instagram' | 'Facebook';
    remainingTime: string;
    timestamp: string;
  } | null>(null);

  // Toast for Native Scheduling actions ("X leads scheduled. D4 follow-ups queued.")
  const [scheduledToast, setScheduledToast] = useState<{
    count: number;
    channelLabel: string;
    timestamp: string;
  } | null>(null);

  // Toast for Copy Email action ("Email address copied to clipboard. Verify before sending.")
  const [emailCopiedToast, setEmailCopiedToast] = useState<{
    email: string;
    leadName: string;
    timestamp: string;
  } | null>(null);

  useEffect(() => {
    if (!warmupToast) return;
    const timer = setTimeout(() => {
      setWarmupToast(null);
    }, 4500);
    return () => clearTimeout(timer);
  }, [warmupToast]);

  useEffect(() => {
    if (!coolingToast) return;
    const timer = setTimeout(() => {
      setCoolingToast(null);
    }, 4000);
    return () => clearTimeout(timer);
  }, [coolingToast]);

  useEffect(() => {
    if (!scheduledToast) return;
    const timer = setTimeout(() => {
      setScheduledToast(null);
    }, 5500);
    return () => clearTimeout(timer);
  }, [scheduledToast]);

  useEffect(() => {
    if (!emailCopiedToast) return;
    const timer = setTimeout(() => {
      setEmailCopiedToast(null);
    }, 4500);
    return () => clearTimeout(timer);
  }, [emailCopiedToast]);

  // Anti-Spam 12-Minute Countdown Cooldown Expiry Timestamps (Direct Messages)
  const [igCooldownExpiresAt, setIgCooldownExpiresAt] = useState<number>(() =>
    getChannelCooldownExpiresAt('instagram')
  );
  const [combinedCooldownExpiresAt, setCombinedCooldownExpiresAt] = useState<number>(() =>
    getChannelCooldownExpiresAt('combined')
  );

  // Randomized 2-3 Minute Platform-Independent Warm-Up Cooling Expiry Timestamps
  const [igWarmupExpiresAt, setIgWarmupExpiresAt] = useState<number>(() =>
    getWarmupCooldownExpiresAt('instagram')
  );
  const [fbWarmupExpiresAt, setFbWarmupExpiresAt] = useState<number>(() =>
    getWarmupCooldownExpiresAt('facebook')
  );

  const nowSnapshot = Date.now();
  const isIgCooldownActive = igCooldownExpiresAt > nowSnapshot;
  const isCombinedCooldownActive = combinedCooldownExpiresAt > nowSnapshot;
  const isIgWarmupCooling = igWarmupExpiresAt > nowSnapshot;
  const isFbWarmupCooling = fbWarmupExpiresAt > nowSnapshot;

  // Testing Override & Execution Quota Settings State
  const [warmupOverrideActive, setWarmupOverrideActive] = useState<boolean>(() => isManualWarmupOverrideEnabled());
  const [quotaSettings, setQuotaSettings] = useState(() => getQuotaSettings());
  const [ledgerTick, setLedgerTick] = useState(0);

  useEffect(() => {
    const handleOverrideChanged = (e: Event) => {
      const customEvent = e as CustomEvent<{ enabled: boolean }>;
      setWarmupOverrideActive(customEvent.detail?.enabled ?? isManualWarmupOverrideEnabled());
    };
    const handleQuotaChanged = () => {
      setQuotaSettings(getQuotaSettings());
      setLedgerTick((t) => t + 1);
    };
    const handleLedgerRefresh = () => {
      setLedgerTick((t) => t + 1);
    };
    window.addEventListener('crm_warmup_override_changed', handleOverrideChanged);
    window.addEventListener('crm_quota_settings_changed', handleQuotaChanged);
    window.addEventListener('ridge_dispatch_log_changed', handleLedgerRefresh);
    window.addEventListener('ridge_daily_obligations_changed', handleLedgerRefresh);
    window.addEventListener('backstage_leads_changed', handleLedgerRefresh);
    window.addEventListener('crm_data_repaired', handleLedgerRefresh);
    window.addEventListener('global_pause_changed', handleLedgerRefresh);
    return () => {
      window.removeEventListener('crm_warmup_override_changed', handleOverrideChanged);
      window.removeEventListener('crm_quota_settings_changed', handleQuotaChanged);
      window.removeEventListener('ridge_dispatch_log_changed', handleLedgerRefresh);
      window.removeEventListener('ridge_daily_obligations_changed', handleLedgerRefresh);
      window.removeEventListener('backstage_leads_changed', handleLedgerRefresh);
      window.removeEventListener('crm_data_repaired', handleLedgerRefresh);
      window.removeEventListener('global_pause_changed', handleLedgerRefresh);
    };
  }, []);

  // Event-driven & exact-expiry cooldown sync (zero 1s parent page polling)
  useEffect(() => {
    const syncExpiries = () => {
      setIgCooldownExpiresAt(getChannelCooldownExpiresAt('instagram'));
      setCombinedCooldownExpiresAt(getChannelCooldownExpiresAt('combined'));
      setIgWarmupExpiresAt(getWarmupCooldownExpiresAt('instagram'));
      setFbWarmupExpiresAt(getWarmupCooldownExpiresAt('facebook'));
    };

    const now = Date.now();
    const futureExpiries = [
      igCooldownExpiresAt,
      combinedCooldownExpiresAt,
      igWarmupExpiresAt,
      fbWarmupExpiresAt,
    ].filter((ts) => ts > now);

    const expiryTimer =
      futureExpiries.length > 0
        ? setTimeout(syncExpiries, Math.max(50, Math.min(...futureExpiries) - now + 60))
        : null;

    window.addEventListener('outreach_cooldown_changed', syncExpiries);
    window.addEventListener('outreach_warmup_cooldown_changed', syncExpiries);
    window.addEventListener('focus', syncExpiries);
    document.addEventListener('visibilitychange', syncExpiries);
    return () => {
      if (expiryTimer) clearTimeout(expiryTimer);
      window.removeEventListener('outreach_cooldown_changed', syncExpiries);
      window.removeEventListener('outreach_warmup_cooldown_changed', syncExpiries);
      window.removeEventListener('focus', syncExpiries);
      document.removeEventListener('visibilitychange', syncExpiries);
    };
  }, [igCooldownExpiresAt, combinedCooldownExpiresAt, igWarmupExpiresAt, fbWarmupExpiresAt]);

  const isActualSunday = isTodaySunday();
  const [forceSundayPreview, setForceSundayPreview] = useState<boolean>(() => isActualSunday);
  const [showQueuesOverride, setShowQueuesOverride] = useState<boolean>(false);

  const todayStr = getLocalTodayStr();
  const isSundayMode = (isActualSunday || forceSundayPreview) && !showQueuesOverride;

  const handleToggleSundayMode = () => {
    if (isSundayMode) {
      setForceSundayPreview(false);
      setShowQueuesOverride(true);
    } else {
      setForceSundayPreview(true);
      setShowQueuesOverride(false);
    }
  };

  const effectiveCombinedLeads = combinedLeads ?? [...emailLeads, ...facebookLeads];

  // Helper to accurately update a lead in its respective channel store
  const handleUpdateLead = (updated: ChannelLead) => {
    // 1. Check if lead belongs to Instagram
    const isInstagram = updated.channel === 'instagram' || instagramLeads.some((l) => l.id === updated.id);
    if (isInstagram) {
      onUpdateInstagramLeads(instagramLeads.map((l) => (l.id === updated.id ? updated : l)));
      return;
    }

    // 2. Combined Leads Store (unified FB + Email pipeline)
    if (onUpdateCombinedLeads) {
      onUpdateCombinedLeads(effectiveCombinedLeads.map((l) => (l.id === updated.id ? updated : l)));
      return;
    }

    // 3. Fallback for standalone legacy stores if provided
    if (updated.channel === 'email' && onUpdateEmailLeads) {
      onUpdateEmailLeads(emailLeads.map((l) => (l.id === updated.id ? updated : l)));
      return;
    }
    if (updated.channel === 'facebook' && onUpdateFacebookLeads) {
      onUpdateFacebookLeads(facebookLeads.map((l) => (l.id === updated.id ? updated : l)));
      return;
    }
  };

  const handleCopyText = (key: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const handleCopyLeadEmail = (lead: ChannelLead, fallbackLink?: string) => {
    const rawEmail = getLeadEmail(lead) || fallbackLink || lead.email || lead.link || '';
    const emailToCopy = rawEmail.replace(/^mailto:/i, '').trim();
    if (!emailToCopy) return;

    navigator.clipboard.writeText(emailToCopy);
    setCopiedKey(`email-${lead.id}`);
    setTimeout(() => setCopiedKey(null), 2000);
    setEmailCopiedToast({
      email: emailToCopy,
      leadName: lead.name,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    });
  };

  const handleUndoSent = (lead: ChannelLead) => {
    const updated = revertInitialSent(lead);
    handleUpdateLead(updated);
  };

  const handleSaveQuickNote = (leadId: string, noteText: string) => {
    const targetLead = allLeads.find((l) => l.id === leadId);
    if (!targetLead) return;
    const updated: ChannelLead = {
      ...targetLead,
      quickNote: noteText || undefined,
      quickNoteSavedAt: noteText ? new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : undefined,
    };
    handleUpdateLead(updated);
  };

  const handleDeleteQuickNote = (leadId: string) => {
    const targetLead = allLeads.find((l) => l.id === leadId);
    if (!targetLead) return;
    const updated: ChannelLead = {
      ...targetLead,
      quickNote: undefined,
      quickNoteSavedAt: undefined,
    };
    handleUpdateLead(updated);
  };

  const allLeads: (ChannelLead & { channelLabel: string })[] = useMemo(
    () => [
      ...effectiveCombinedLeads.map((l) => ({ ...l, channelLabel: 'Combined Outreach' })),
      ...instagramLeads.map((l) => ({ ...l, channelLabel: 'Instagram' })),
    ],
    [effectiveCombinedLeads, instagramLeads]
  );

  // 1. Sent Today Counts (memoized single pass)
  const {
    sentTodayLeads,
    initialSentTodayCount,
    day4SentTodayLeads,
    day8SentTodayLeads,
    day14SentTodayLeads,
    followupsSentTodayCount,
    totalTasksCompletedToday,
  } = useMemo(() => {
    const sentToday: (ChannelLead & { channelLabel: string })[] = [];
    const d4: (ChannelLead & { channelLabel: string })[] = [];
    const d8: (ChannelLead & { channelLabel: string })[] = [];
    const d14: (ChannelLead & { channelLabel: string })[] = [];

    for (const l of allLeads) {
      if (isInitialSentToday(l, todayStr)) sentToday.push(l);
      if (normalizeToLocalDateStr(l.followup1SentDate) === todayStr) d4.push(l);
      if (normalizeToLocalDateStr(l.followup2SentDate) === todayStr) d8.push(l);
      if (normalizeToLocalDateStr(l.followup3SentDate) === todayStr) d14.push(l);
    }

    const fuTotal = d4.length + d8.length + d14.length;
    return {
      sentTodayLeads: sentToday,
      initialSentTodayCount: sentToday.length,
      day4SentTodayLeads: d4,
      day8SentTodayLeads: d8,
      day14SentTodayLeads: d14,
      followupsSentTodayCount: fuTotal,
      totalTasksCompletedToday: sentToday.length + fuTotal,
    };
  }, [allLeads, todayStr]);

  // Automated Daily Rollover:
  // If an initial social lead is scheduled for today or earlier, but was NOT warmed up yesterday,
  // it CANNOT be sent today. It automatically rolls over to tomorrow (the next dispatch day)
  // so the user can warm it up today in the Warm-Up queue!
  useEffect(() => {
    if (isFrozen) return;
    const targetTomorrow = normalizeToLocalDateStr(getLocalTomorrowStr()) || getLocalTomorrowStr();

    if (!igPaused) {
      let igNeedsUpdate = false;
      const nextIgLeads = instagramLeads.map((lead) => {
        if (
          lead.isCompleted ||
          lead.isArchived ||
          lead.cadenceStatus === 'cancelled' ||
          resolveLeadCadenceStep(lead, todayStr).stageNumber !== 0
        ) {
          return lead;
        }
        const normScheduledDate = normalizeToLocalDateStr(lead.scheduledDate);
        if (!normScheduledDate) return lead;
        // If scheduled for today or overdue, but wasn't warmed up before today
        if (normScheduledDate <= todayStr && !isLeadWarmedBeforeToday(lead, todayStr)) {
          igNeedsUpdate = true;
          const warmedToday = isLeadWarmedToday(lead, todayStr);
          return {
            ...lead,
            scheduledDate: targetTomorrow,
            warmupStatus: warmedToday ? ('warmed' as const) : ('locked' as const),
            isWarmedUp: warmedToday,
          };
        }
        return lead;
      });

      if (igNeedsUpdate) {
        onUpdateInstagramLeads(nextIgLeads);
      }
    }

    if (!combinedPaused && onUpdateCombinedLeads) {
      let combinedNeedsUpdate = false;
      const nextCombinedLeads = effectiveCombinedLeads.map((lead) => {
        if (
          lead.isCompleted ||
          lead.isArchived ||
          lead.cadenceStatus === 'cancelled' ||
          resolveLeadCadenceStep(lead, todayStr).stageNumber !== 0
        ) {
          return lead;
        }
        const normScheduledDate = normalizeToLocalDateStr(lead.scheduledDate);
        if (!normScheduledDate) return lead;
        if (isEmailOnlyLead(lead)) return lead;
        if (normScheduledDate <= todayStr && !isLeadWarmedBeforeToday(lead, todayStr)) {
          combinedNeedsUpdate = true;
          const warmedToday = isLeadWarmedToday(lead, todayStr);
          return {
            ...lead,
            scheduledDate: targetTomorrow,
            warmupStatus: warmedToday ? ('warmed' as const) : ('locked' as const),
            isWarmedUp: warmedToday,
          };
        }
        return lead;
      });

      if (combinedNeedsUpdate) {
        onUpdateCombinedLeads(nextCombinedLeads);
      }
    }
  }, [todayStr, igPaused, combinedPaused, isFrozen]);

  // Pre-compute cadence step per lead once per leads/day change
  const resolvedStepByLeadKey = useMemo(() => {
    const map = new Map<string, ResolvedCadenceStep>();
    for (const l of allLeads) {
      map.set(`${l.channel}::${l.id}`, resolveLeadCadenceStep(l, todayStr));
    }
    return map;
  }, [allLeads, todayStr]);

  // 2. Initial Outreach Due Today
  // STRICT RULE: Social leads (IG / FB) MUST have been warmed up BEFORE today (yesterday or older).
  // Same-day warm-up or un-warmed leads cannot be dispatched today.
  const newOutreachDueToday = useMemo(
    () =>
      sortLeadsByWavePriority(
        allLeads.filter((l) => {
          const ch = resolvePauseChannel(l);
          if ((ch === 'instagram' && igPaused) || (ch === 'combined' && combinedPaused)) {
            return false;
          }
          if (isLeadOutOfAutomatedSequence(l) || isLeadSuppressedAcrossChannels(l, allLeads) || l.isArchived) {
            return false;
          }
          if (l.channel === 'instagram' && (l.initialSentDate || l.dmSent)) return false;
          if (isLeadDismissedToday(l)) return false;
          const resolved = resolvedStepByLeadKey.get(`${l.channel}::${l.id}`) ?? resolveLeadCadenceStep(l, todayStr);
          if (resolved.stageNumber !== 0) return false;
          if (!l.scheduledDate) return false;
          if (isEmailOnlyLead(l)) {
            return isDateToday(l.scheduledDate) || isDateOverdue(l.scheduledDate);
          }
          if (!isDateToday(l.scheduledDate)) return false;
          return isLeadWarmedBeforeToday(l, todayStr);
        })
      ),
    [allLeads, resolvedStepByLeadKey, todayStr, warmupOverrideActive, igPaused, combinedPaused]
  );

  // 3. Follow-Ups Due Today (advances automatically past skipped days)
  const followupsDueToday = useMemo(
    () =>
      sortLeadsByWavePriority(
        allLeads.filter((l) => {
          const ch = resolvePauseChannel(l);
          if ((ch === 'instagram' && igPaused) || (ch === 'combined' && combinedPaused)) {
            return false;
          }
          if (isLeadOutOfAutomatedSequence(l) || isLeadSuppressedAcrossChannels(l, allLeads) || l.isArchived) {
            return false;
          }
          if (isLeadDismissedToday(l)) return false;
          const resolved = resolvedStepByLeadKey.get(`${l.channel}::${l.id}`) ?? resolveLeadCadenceStep(l, todayStr);
          return resolved.isFollowupDue;
        })
      ),
    [allLeads, resolvedStepByLeadKey, todayStr, igPaused, combinedPaused]
  );

  const newDueTodayCount = newOutreachDueToday.length;
  const followupsDueTodayCount = followupsDueToday.length;
  const totalTasksRemainingToday = newDueTodayCount + followupsDueTodayCount;

  // Model A Auditable Execution Score (from immutable ridge_dispatch_log + daily_obligations)
  const todayAuditScore = useMemo(
    () => calculateDailyExecutionScore(todayStr, allLeads, quotaSettings),
    [todayStr, allLeads, quotaSettings, ledgerTick]
  );
  const todayTierMeta = useMemo(
    () =>
      getExecutionTierMeta(todayAuditScore.percentageOrNull, {
        isSunday: todayAuditScore.isRestDay,
        isFrozen: todayAuditScore.isFrozen,
        isPaused: todayAuditScore.isPaused,
        isPreLaunch: todayAuditScore.zeroState === 'pre_launch',
        isEmpty: todayAuditScore.zeroState === 'empty',
        streakThreshold: quotaSettings.streakThreshold,
        streakMinPercent: quotaSettings.streakMinPercent,
      }),
    [todayAuditScore, quotaSettings.streakThreshold, quotaSettings.streakMinPercent]
  );
  const supplyGapMeta = useMemo(
    () => getSupplyGapBadgeMeta(todayAuditScore.supplyGap),
    [todayAuditScore.supplyGap]
  );
  const orphanedCadences = useMemo(() => getOrphanedCadences(todayStr), [todayStr, ledgerTick]);
  const intakeThrottle = useMemo(
    () => getIntakeThrottleWarning(todayStr, allLeads),
    [todayStr, allLeads, ledgerTick]
  );

  // 4. WARM-UP NEEDS TODAY (Tracking for tomorrow's dispatch)
  const tomorrowStr = getLocalTomorrowStr(); // e.g., "2026-11-24"

  // Warm-Up Queue strictly strips time from scheduledDate and compares against tomorrowStr
  const warmUpToday = useMemo(() => {
    return allLeads.filter((lead) => {
      const ch = resolvePauseChannel(lead);
      if ((ch === 'instagram' && igPaused) || (ch === 'combined' && combinedPaused)) {
        return false;
      }
      if (isLeadOutOfAutomatedSequence(lead) || isLeadSuppressedAcrossChannels(lead, allLeads) || lead.isArchived) {
        return false;
      }
      const cleanScheduledDate =
        typeof lead.scheduledDate === 'string'
          ? lead.scheduledDate.split('T')[0].trim()
          : toCleanDateStr(lead.scheduledDate);
      const normalizedDate =
        cleanScheduledDate && /^\d{4}-\d{2}-\d{2}$/.test(cleanScheduledDate)
          ? cleanScheduledDate
          : toCleanDateStr(lead.scheduledDate);
      return normalizedDate === tomorrowStr && lead.warmupStatus !== 'warmed';
    });
  }, [allLeads, tomorrowStr, igPaused, combinedPaused]);

  const warmupForTomorrowLeads = warmUpToday;

  const warmupCompletedCount = useMemo(() => {
    return allLeads.filter((lead) => {
      const ch = resolvePauseChannel(lead);
      if ((ch === 'instagram' && igPaused) || (ch === 'combined' && combinedPaused)) {
        return false;
      }
      if (isLeadOutOfAutomatedSequence(lead) || isLeadSuppressedAcrossChannels(lead, allLeads) || lead.isArchived) {
        return false;
      }
      if (isEmailOnlyLead(lead)) return false;
      const cleanScheduledDate = toCleanDateStr(lead.scheduledDate);
      return cleanScheduledDate === tomorrowStr && lead.warmupStatus === 'warmed';
    }).length;
  }, [allLeads, tomorrowStr, igPaused, combinedPaused]);

  const warmupTotalNeeded = warmUpToday.length;
  const warmupTotalScheduled = warmupCompletedCount + warmupTotalNeeded;
  const warmupPercent = warmupTotalScheduled > 0
    ? Math.min(100, Math.round((warmupCompletedCount / warmupTotalScheduled) * 100))
    : 100;
  const isWarmupFinished = warmupTotalScheduled > 0 && warmupTotalNeeded === 0;

  const handleToggleLeadWarmup = (lead: ChannelLead) => {
    const isCurrentlyWarmed = lead.warmupStatus === 'warmed';
    const platform = getLeadWarmupPlatform(lead);
    const currentCooldown = getWarmupCooldownRemaining(platform);

    // If attempting to warm up a lead while this platform is in an active cooling break:
    if (!isCurrentlyWarmed && currentCooldown > 0) {
      const platLabel = platform === 'instagram' ? 'Instagram' : 'Facebook';
      setCoolingToast({
        platform: platLabel,
        remainingTime: formatCooldownTime(currentCooldown),
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      });
      playNotificationChime();
      return;
    }

    const nextVal = !isCurrentlyWarmed;
    const normScheduledDate = normalizeToLocalDateStr(lead.scheduledDate);

    const updated: ChannelLead = {
      ...lead,
      warmupStatus: nextVal ? 'warmed' : 'locked',
      isWarmedUp: nextVal,
      warmedUpAt: nextVal ? todayStr : undefined,
      // If warming up today, strictly set scheduled date to tomorrow's dispatch date
      scheduledDate: nextVal
        ? (normScheduledDate && normScheduledDate > todayStr ? normScheduledDate : tomorrowStr)
        : lead.scheduledDate,
    };
    handleUpdateLead(updated);

    if (nextVal) {
      // Start randomized 2-3 minute cooling gap strictly for this platform
      const cooldownMs = startWarmupCooldown(platform);
      const nextExp = Date.now() + cooldownMs;
      if (platform === 'instagram') {
        setIgWarmupExpiresAt(nextExp);
      } else {
        setFbWarmupExpiresAt(nextExp);
      }

      if (warmupTotalNeeded <= 1 && warmupTotalScheduled > 0) {
        playGoalAccomplishedFanfare();
      } else {
        playSuccessChime();
      }
    } else {
      playNotificationChime();
    }

    const platName = platform === 'instagram' ? 'Instagram' : 'Facebook';
    setWarmupToast({
      id: lead.id,
      leadName: lead.name,
      action: nextVal ? 'warmed' : 'locked',
      channel: lead.channel,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      notice: nextVal ? `${platName}: Randomized 2-3 minute gap to protect account health.` : undefined,
    });
  };

  // Strict Dispatch Queue Eligibility:
  // - Unsent Day 0 leads: only if scheduled today (or overdue for email-only leads); never pull tomorrow's warmups
  // - Sent leads: ONLY if on exact Day 4, 8, or 14 from initialSentDate (stays hidden on all other days)
  const isStrictDispatchQueueEligible = (lead: ChannelLead, allowOverdueInitialEmail: boolean): boolean => {
    if (lead.channel === 'instagram' && (lead.initialSentDate || lead.dmSent)) {
      return false;
    }
    if (isLeadOutOfAutomatedSequence(lead) || isLeadSuppressedAcrossChannels(lead, allLeads) || lead.isArchived) {
      return false;
    }
    if (isLeadDismissedToday(lead)) return false;

    const resolved = resolvedStepByLeadKey.get(`${lead.channel}::${lead.id}`) ?? resolveLeadCadenceStep(lead, todayStr);

    if (resolved.stageNumber === 0) {
      if (!lead.scheduledDate) return false;
      const isScheduledToday = isDateToday(lead.scheduledDate);
      if (allowOverdueInitialEmail && isEmailOnlyLead(lead)) {
        return isScheduledToday || isDateOverdue(lead.scheduledDate);
      }
      return isScheduledToday;
    }

    if (!resolved.isFollowupDue || resolved.stageNumber === null) {
      return false;
    }

    const daysSinceSent = resolved.daysSinceInitial;
    if (resolved.stageNumber === 14) {
      const explicitD14 = normalizeToLocalDateStr(lead.followup3Date);
      return explicitD14 ? explicitD14 === todayStr : daysSinceSent === 14;
    }
    if (resolved.stageNumber === 8) {
      const explicitD8 = normalizeToLocalDateStr(lead.followup2Date);
      return explicitD8 ? explicitD8 === todayStr : daysSinceSent === 8;
    }
    if (resolved.stageNumber === 4) {
      const explicitD4 = normalizeToLocalDateStr(lead.followup1Date);
      return explicitD4 ? explicitD4 === todayStr : daysSinceSent === 4;
    }

    return false;
  };

  // Channel Specific Lists for Dedicated Modals (Sorted strictly D14 -> D8 -> D4 -> D0)
  const todayIgLeads = useMemo(() => {
    if (igPaused) return [];
    const filtered = instagramLeads.filter((l) => isStrictDispatchQueueEligible(l, false));
    return sortLeadsByWavePriority(filtered);
  }, [instagramLeads, resolvedStepByLeadKey, todayStr, warmupOverrideActive, igPaused]);

  const todayCombinedLeads = useMemo(() => {
    if (combinedPaused) return [];
    const filtered = effectiveCombinedLeads.filter((l) => isStrictDispatchQueueEligible(l, true));
    return sortLeadsByWavePriority(filtered);
  }, [effectiveCombinedLeads, resolvedStepByLeadKey, todayStr, warmupOverrideActive, combinedPaused]);

  // Quota and Stats: single-pass cadence resolution across every due lead in each dispatch queue
  const summarizeDispatchQueue = (leads: ChannelLead[], targetDate: string) => {
    let initialDue = 0;
    let followupsDue = 0;

    for (const lead of leads) {
      const resolved =
        resolvedStepByLeadKey.get(`${lead.channel}::${lead.id}`) ?? resolveLeadCadenceStep(lead, targetDate);
      if (
        resolved.isFollowupDue ||
        resolved.stageNumber === 4 ||
        resolved.stageNumber === 8 ||
        resolved.stageNumber === 14
      ) {
        followupsDue += 1;
      } else if (resolved.stageNumber === 0) {
        initialDue += 1;
      }
    }

    return { initialDue, followupsDue };
  };

  const igQueueSummary = useMemo(
    () => summarizeDispatchQueue(todayIgLeads, todayStr),
    [todayIgLeads, todayStr]
  );
  const combinedQueueSummary = useMemo(
    () => summarizeDispatchQueue(todayCombinedLeads, todayStr),
    [todayCombinedLeads, todayStr]
  );

  const igInitialDue = igQueueSummary.initialDue;
  const igFollowupsDue = igQueueSummary.followupsDue;

  const combinedInitialDue = combinedQueueSummary.initialDue;
  const combinedFollowupsDue = combinedQueueSummary.followupsDue;

  // Eligible leads ready for native bulk scheduling (respecting Previous-Day Warm-Up Law & Channel Isolation)
  const eligibleIgScheduledLeads = useMemo(() => {
    return todayIgLeads.filter((lead) => {
      if (lead.channel !== 'instagram') return false;
      const resolved = resolveLeadCadenceStep(lead, todayStr);
      const isStage0 = resolved.stageNumber === 0;
      const lockedByWarmup = isStage0 && !isLeadWarmedBeforeToday(lead, todayStr);
      return !lockedByWarmup;
    });
  }, [todayIgLeads, todayStr, warmupOverrideActive]);

  const eligibleCombinedScheduledLeads = useMemo(() => {
    return todayCombinedLeads.filter((lead) => {
      if (lead.channel !== 'combined') return false;
      const resolved = resolveLeadCadenceStep(lead, todayStr);
      const isStage0 = resolved.stageNumber === 0;
      const isFbLead = !isEmailOnlyLead(lead);
      const lockedByWarmup = isFbLead && isStage0 && !isLeadWarmedBeforeToday(lead, todayStr);
      return !lockedByWarmup;
    });
  }, [todayCombinedLeads, todayStr, warmupOverrideActive]);

  // Requirement 5: "Mark as Sent" with 12-Minute Spaced Out Cooldown (Manual live sends only)
  const handleMarkLeadSentWithCooldown = (lead: ChannelLead, stepNumber: 0 | 1 | 2 | 3 = 0) => {
    const channelKey = lead.channel === 'instagram' ? 'instagram' : 'combined';
    const currentCooldown = getChannelCooldownRemaining(channelKey);

    if (currentCooldown > 0) {
      alert(`⏱️ 12-Minute Spaced Out Lock Active! Please wait ${formatCooldownTime(currentCooldown)} before sending the next DM.`);
      return;
    }

    let updated: ChannelLead;
    if (stepNumber === 0) {
      updated = markInitialSent(lead, todayStr);
    } else {
      updated = markFollowupSent(lead, stepNumber as 1 | 2 | 3, todayStr);
    }

    handleUpdateLead(updated);

    // Trigger the 12-minute anti-spam cooldown for this channel!
    startChannelCooldown(channelKey);
    const nextExp = getChannelCooldownExpiresAt(channelKey) || Date.now() + 12 * 60 * 1000;
    if (channelKey === 'instagram') {
      setIgCooldownExpiresAt(nextExp);
    } else {
      setCombinedCooldownExpiresAt(nextExp);
    }
  };

  // Requirement 1 & 3: "✅ Scheduled" single lead handler (Bypasses 12-minute lock completely)
  const handleScheduleLeadNoLock = (lead: ChannelLead, stepNumber: 0 | 1 | 2 | 3 = 0) => {
    const updated =
      stepNumber === 0
        ? markInitialSent(lead, todayStr)
        : markFollowupSent(lead, stepNumber as 1 | 2 | 3, todayStr);

    handleUpdateLead(updated);
    const remainingCount =
      lead.channel === 'instagram' ? todayIgLeads.length - 1 : todayCombinedLeads.length - 1;
    if (remainingCount <= 0) {
      setActiveModal('none');
      playGoalAccomplishedFanfare();
    } else {
      playSuccessChime();
    }
    setScheduledToast({
      count: 1,
      channelLabel: lead.channel === 'instagram' ? 'Instagram' : 'Combined Outreach',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    });
  };

  // Requirement 2, 3 & 4: Bulk "Log All Scheduled as Sent" for Instagram ONLY (channel === 'instagram')
  const handleLogAllInstagramScheduled = () => {
    if (eligibleIgScheduledLeads.length === 0) return;

    const eligibleIds = new Set(eligibleIgScheduledLeads.map((l) => l.id));
    let processedCount = 0;

    const nextIgLeads = instagramLeads.map((lead) => {
      // Strict Channel Isolation: ONLY process leads where channel === 'instagram'
      if (lead.channel !== 'instagram' || !eligibleIds.has(lead.id)) {
        return lead;
      }
      processedCount++;
      const resolved = resolveLeadCadenceStep(lead, todayStr);
      if (resolved.stageNumber === 0) {
        return markInitialSent(lead, todayStr);
      }
      const step: 1 | 2 | 3 =
        resolved.step === 1 || resolved.step === 2 || resolved.step === 3 ? resolved.step : 1;
      return markFollowupSent(lead, step, todayStr);
    });

    onUpdateInstagramLeads(nextIgLeads);
    setActiveModal('none');
    playGoalAccomplishedFanfare();
    setScheduledToast({
      count: processedCount,
      channelLabel: 'Instagram',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    });
  };

  // Requirement 2, 3 & 4: Bulk "Log All Scheduled as Sent" for Combined Outreach ONLY (channel === 'combined')
  const handleLogAllCombinedScheduled = () => {
    if (eligibleCombinedScheduledLeads.length === 0) return;

    const eligibleIds = new Set(eligibleCombinedScheduledLeads.map((l) => l.id));
    let processedCount = 0;

    const nextCombinedLeads = effectiveCombinedLeads.map((lead) => {
      // Strict Channel Isolation: ONLY process leads where channel === 'combined'
      if (lead.channel !== 'combined' || !eligibleIds.has(lead.id)) {
        return lead;
      }
      processedCount++;
      const resolved = resolveLeadCadenceStep(lead, todayStr);
      if (resolved.stageNumber === 0) {
        return markInitialSent(lead, todayStr);
      }
      const step: 1 | 2 | 3 =
        resolved.step === 1 || resolved.step === 2 || resolved.step === 3 ? resolved.step : 1;
      return markFollowupSent(lead, step, todayStr);
    });

    if (onUpdateCombinedLeads) {
      onUpdateCombinedLeads(nextCombinedLeads);
    }
    setActiveModal('none');
    playGoalAccomplishedFanfare();
    setScheduledToast({
      count: processedCount,
      channelLabel: 'Combined Outreach',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    });
  };

  // Sync today's auditable schedule execution to persistent daily history
  useEffect(() => {
    recordTodayCompletion({
      totalCompleted: todayAuditScore.actual,
      totalRemainingDue: Math.max(0, todayAuditScore.expected - todayAuditScore.actual),
      initialSent: initialSentTodayCount,
      initialRemainingDue: newDueTodayCount,
      followupsSent: followupsSentTodayCount,
      followupsRemainingDue: followupsDueTodayCount,
      warmupCompleted: warmupCompletedCount,
      warmupTarget: warmupTotalScheduled,
      warmupPercentage: warmupPercent,
    });
  }, [
    todayAuditScore.actual,
    todayAuditScore.expected,
    todayAuditScore.percentage,
    initialSentTodayCount,
    newDueTodayCount,
    followupsSentTodayCount,
    followupsDueTodayCount,
    warmupCompletedCount,
    warmupTotalScheduled,
    warmupPercent,
  ]);

  // Full-Page Pause Screen ONLY when BOTH channels are paused simultaneously
  if (igPaused && combinedPaused) {
    const igStartRef = igPauseStartDate || todayStr;
    const combStartRef = combinedPauseStartDate || todayStr;
    const igElapsed = Math.max(0, getCalendarDaysDiff(todayStr, igStartRef));
    const combElapsed = Math.max(0, getCalendarDaysDiff(todayStr, combStartRef));
    return (
      <div className="space-y-6 animate-in fade-in duration-200">
        <div className="rounded-3xl border-2 border-slate-400/40 bg-gradient-to-r from-slate-900 via-slate-900/95 to-slate-950 p-6 sm:p-8 backdrop-blur-xl shadow-2xl">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div className="flex items-start gap-4">
              <div className="w-14 h-14 rounded-2xl bg-slate-500/20 border border-slate-400/40 flex items-center justify-center text-slate-200 shadow-xl shadow-black/40 shrink-0">
                <PauseCircle className="w-7 h-7 text-slate-300" />
              </div>
              <div className="space-y-2.5">
                <div className="flex items-center gap-3 flex-wrap">
                  <h1 className="text-2xl sm:text-3xl font-black text-white font-['Outfit']">
                    ⏸️ Pipeline Paused (All Channels)
                  </h1>
                  <span className="px-3 py-1 rounded-full bg-slate-500/25 border border-slate-400/40 text-slate-200 text-xs font-mono font-bold flex items-center gap-1.5 shadow-sm">
                    PAUSED / PROTECTED · STREAK 100% SAFE
                  </span>
                </div>
                <p className="text-sm text-slate-300 max-w-2xl leading-relaxed">
                  Both Instagram and Combined Outreach are paused. Today&apos;s Schedule and Warm-Up Progress are frozen so no new messages are queued and paused days never count against your streak or cadence deadlines.
                </p>
                <div className="flex flex-wrap items-center gap-3 pt-1 text-xs font-mono text-slate-400">
                  <span className="px-2.5 py-1 rounded-lg bg-slate-950/70 border border-white/10">
                    Instagram: <strong className="text-pink-200">Since {igStartRef} (+{igElapsed}d)</strong>
                    {igPauseReason ? ` · ${igPauseReason}` : ''}
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-slate-950/70 border border-white/10">
                    Combined: <strong className="text-indigo-200">Since {combStartRef} (+{combElapsed}d)</strong>
                    {combinedPauseReason ? ` · ${combinedPauseReason}` : ''}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0">
              {onResumeChannelPause && (
                <>
                  <button
                    type="button"
                    onClick={() => onResumeChannelPause('instagram')}
                    className="px-5 py-3 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-white font-bold text-xs shadow-xl shadow-emerald-950/60 transition cursor-pointer flex items-center justify-center gap-2 active:scale-95"
                  >
                    <Play className="w-4 h-4 fill-white" />
                    <span>▶️ Resume Instagram</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onResumeChannelPause('combined')}
                    className="px-5 py-3 rounded-2xl bg-gradient-to-r from-indigo-500 to-sky-600 hover:from-indigo-400 hover:to-sky-500 text-white font-bold text-xs shadow-xl shadow-indigo-950/60 transition cursor-pointer flex items-center justify-center gap-2 active:scale-95"
                  >
                    <Play className="w-4 h-4 fill-white" />
                    <span>▶️ Resume Combined Outreach</span>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Dedicated Freeze Mode Screen
  if (isFrozen && !showFrozenOverride) {
    return (
      <div className="space-y-6 animate-in fade-in duration-200">
        <div className="rounded-3xl border-2 border-cyan-500/40 bg-gradient-to-r from-cyan-950/70 via-slate-900/95 to-slate-900/95 p-6 sm:p-8 backdrop-blur-xl shadow-2xl">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div className="flex items-start gap-4">
              <div className="w-14 h-14 rounded-2xl bg-cyan-500/20 border border-cyan-500/40 flex items-center justify-center text-cyan-300 shadow-xl shadow-cyan-950/50 shrink-0">
                <Snowflake className="w-7 h-7 text-cyan-400 animate-pulse" />
              </div>
              <div className="space-y-2">
                <div className="flex items-center gap-3 flex-wrap">
                  <h1 className="text-2xl sm:text-3xl font-black text-white font-['Outfit']">
                    Pipeline Frozen For This Week
                  </h1>
                  <span className="px-3 py-1 rounded-full bg-cyan-500/20 border border-cyan-500/40 text-cyan-300 text-xs font-mono font-bold flex items-center gap-1.5 shadow-sm">
                    <span className="w-2 h-2 rounded-full bg-cyan-400 animate-ping" />
                    PAUSED &amp; STREAK PROTECTED
                  </span>
                </div>
                <p className="text-sm text-slate-300 max-w-2xl leading-relaxed">
                  You paused outreach for this week. No daily tasks count as missed or overdue, and your streak is 100% protected.
                </p>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 shrink-0">
              {onToggleFreeze && (
                <button
                  type="button"
                  onClick={onToggleFreeze}
                  className="px-6 py-3.5 rounded-2xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-white font-bold text-sm shadow-xl shadow-cyan-950/60 transition cursor-pointer flex items-center justify-center gap-2 hover:scale-[1.02] active:scale-95"
                >
                  <Play className="w-4 h-4 fill-white" />
                  <span>Resume / Start Pipeline</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowFrozenOverride(true)}
                className="px-4 py-3 rounded-2xl bg-white/5 hover:bg-white/10 text-slate-300 border border-white/10 text-xs font-bold transition flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>👁️ View Dashboard Anyway</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Sunday Prep Screen
  if (isSundayMode) {
    return (
      <div className="space-y-6">
        <div className="rounded-3xl border border-emerald-500/30 bg-gradient-to-r from-emerald-950/40 via-slate-900/90 to-slate-900/90 p-5 sm:p-6 backdrop-blur-xl shadow-2xl flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5 flex-wrap">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-300 shadow-lg shadow-emerald-950/40">
                <Coffee className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="text-xl sm:text-2xl font-black text-white font-['Outfit']">
                    Sunday Rest &amp; Strategy Mode
                  </h1>
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 text-xs font-mono font-bold">
                    {isActualSunday ? `${todayStr} (Rest)` : `${todayStr} (Preview)`}
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-0.5">
                  Rest day active. Outreach triggers are paused to protect energy. Lead research and prompt drafting remain active.
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 self-start md:self-auto flex-wrap">
            <button
              type="button"
              onClick={handleToggleSundayMode}
              className="px-3.5 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer border bg-emerald-500/25 text-emerald-300 border-emerald-500/40 shadow-md"
            >
              <Coffee className="w-3.5 h-3.5 text-emerald-400" />
              <span>🌿 Sunday Mode: ON</span>
            </button>
          </div>
        </div>

        <SundayPrepView
          emailLeads={emailLeads}
          instagramLeads={instagramLeads}
          facebookLeads={facebookLeads}
          onNavigateToChannel={onNavigateToChannel}
          isPreviewMode={!isActualSunday && forceSundayPreview}
          onExitPreview={() => {
            setForceSundayPreview(false);
            setShowQueuesOverride(true);
          }}
          onShowQueuesAnyway={() => setShowQueuesOverride(true)}
        />
      </div>
    );
  }

  // Live pending actions count across all queues
  const pendingActionsCount =
    newDueTodayCount +
    followupsDueTodayCount +
    warmupTotalNeeded;

  return (
    <div className="space-y-6">
      {/* ========================================================================= */}
      {/* COPY EMAIL FLOATING TOAST (Always visible above open modals)              */}
      {/* ========================================================================= */}
      {emailCopiedToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-5 right-5 z-[60] max-w-md w-[calc(100vw-2.5rem)] p-4 rounded-2xl border border-indigo-400/50 bg-slate-900/95 backdrop-blur-xl text-slate-100 shadow-2xl shadow-black/70 flex items-start justify-between gap-3 animate-in fade-in slide-in-from-top-2 duration-200"
        >
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-indigo-500/20 border border-indigo-400/40 text-indigo-300 flex items-center justify-center shrink-0">
              <Mail className="w-4 h-4 text-indigo-300" />
            </div>
            <div className="min-w-0">
              <div className="font-bold text-white text-xs sm:text-sm leading-snug">
                Email address copied to clipboard. Verify before sending.
              </div>
              <div className="mt-1 flex items-center gap-2 flex-wrap">
                <code className="text-[11px] font-mono px-2 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-200 truncate max-w-[260px]">
                  {emailCopiedToast.email}
                </code>
                <span className="text-[10px] font-mono text-slate-400">
                  {emailCopiedToast.timestamp}
                </span>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setEmailCopiedToast(null)}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer shrink-0"
            title="Dismiss notification"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* ========================================================================= */}
      {/* NATIVE SCHEDULING CONFIRMATION TOAST                                      */}
      {/* ========================================================================= */}
      {scheduledToast && (
        <div
          role="status"
          className="p-4 rounded-2xl border border-emerald-500/50 bg-gradient-to-r from-emerald-950/95 via-slate-900/95 to-slate-900/95 text-emerald-100 shadow-2xl flex items-center justify-between gap-4 animate-in fade-in slide-in-from-top-2 duration-200"
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 flex items-center justify-center shrink-0 shadow-lg shadow-emerald-950/50">
              <CheckCircle2 className="w-5 h-5 text-emerald-400" />
            </div>
            <div>
              <div className="font-bold text-white text-sm flex items-center gap-2 flex-wrap">
                <span>
                  {scheduledToast.channelLabel === 'Instagram'
                    ? `✅ ${scheduledToast.count} Instagram ${scheduledToast.count === 1 ? 'lead' : 'leads'} logged as Day 0 complete (single touch only).`
                    : `✅ ${scheduledToast.count} ${scheduledToast.count === 1 ? 'lead' : 'leads'} scheduled. D4 follow-ups queued.`}
                </span>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-white/10 text-slate-300">
                  {scheduledToast.timestamp}
                </span>
                <span className="text-[10px] uppercase font-mono font-bold text-emerald-300 bg-emerald-500/15 px-2 py-0.5 rounded border border-emerald-500/30">
                  {scheduledToast.channelLabel}
                </span>
              </div>
              <p className="text-xs text-slate-300 mt-0.5">
                {scheduledToast.channelLabel === 'Instagram'
                  ? 'Day 0 DM logged natively and closed cleanly (Instagram is single-touch D0 only).'
                  : 'D0 outreach logged natively and automated +4 day cadence timers updated across your dashboard.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setScheduledToast(null)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer shrink-0"
            title="Dismiss notification"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* ========================================================================= */}
      {/* VERIFICATION TOAST BANNER (Requirement 1 Fix)                             */}
      {/* ========================================================================= */}
      {warmupToast && (
        <div
          className={`p-4 rounded-2xl border shadow-2xl flex items-center justify-between gap-4 animate-in fade-in slide-in-from-top-2 duration-200 ${
            warmupToast.action === 'warmed'
              ? 'border-emerald-500/50 bg-gradient-to-r from-emerald-950/90 via-slate-900/95 to-slate-900/95 text-emerald-200'
              : 'border-amber-500/50 bg-gradient-to-r from-amber-950/90 via-slate-900/95 to-slate-900/95 text-amber-200'
          }`}
        >
          <div className="flex items-center gap-3">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border shadow-lg ${
                warmupToast.action === 'warmed'
                  ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300 shadow-emerald-950/50'
                  : 'bg-amber-500/20 border-amber-500/40 text-amber-300 shadow-amber-950/50'
              }`}
            >
              {warmupToast.action === 'warmed' ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-400" />
              ) : (
                <Lock className="w-5 h-5 text-amber-400" />
              )}
            </div>
            <div>
              <div className="font-bold text-white text-sm flex items-center gap-2 flex-wrap">
                <span>
                  {warmupToast.action === 'warmed'
                    ? '🔥 Warm-Up Verified & Saved!'
                    : '🔒 Warm-Up Reverted to Locked'}
                </span>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-white/10 text-slate-300">
                  {warmupToast.timestamp}
                </span>
                <span className="text-[10px] uppercase font-mono font-bold text-slate-400">
                  {warmupToast.channel}
                </span>
              </div>
              <p className="text-xs text-slate-300 mt-0.5">
                {warmupToast.action === 'warmed' ? (
                  <>
                    Lead <strong className="text-white font-semibold">"{warmupToast.leadName}"</strong> is verified as warmed up. Tomorrow's dispatch lock is released and warm-up progress is updated.
                  </>
                ) : (
                  <>
                    Lead <strong className="text-white font-semibold">"{warmupToast.leadName}"</strong> returned to locked status.
                  </>
                )}
              </p>
              {warmupToast.notice && (
                <div className="mt-1 text-[11px] font-mono text-emerald-300/90 font-semibold flex items-center gap-1">
                  <span>⏱️</span>
                  <span>{warmupToast.notice}</span>
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setWarmupToast(null)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer shrink-0"
            title="Dismiss notification"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Friendly Cooling Break Toast Banner */}
      {coolingToast && (
        <div className="p-4 rounded-2xl border border-amber-500/50 bg-gradient-to-r from-amber-950/95 via-slate-900/95 to-slate-900/95 text-amber-200 shadow-2xl flex items-center justify-between gap-4 animate-in fade-in slide-in-from-top-2 duration-200">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-500/40 text-amber-300 flex items-center justify-center shrink-0 shadow-lg shadow-amber-950/50">
              <Timer className="w-5 h-5 text-amber-400 animate-spin" />
            </div>
            <div>
              <div className="font-bold text-white text-sm flex items-center gap-2 flex-wrap">
                <span>⏱️ {coolingToast.platform} Cooling Break Active</span>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 font-bold border border-amber-500/30">
                  {coolingToast.remainingTime} remaining
                </span>
                <span className="text-[10px] font-mono text-slate-400">
                  {coolingToast.timestamp}
                </span>
              </div>
              <p className="text-xs text-slate-300 mt-0.5">
                Randomized 2-3 minute gap to protect account health. Draft tomorrow&apos;s DM while the timer counts down!
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setCoolingToast(null)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer shrink-0"
            title="Dismiss notification"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* ========================================================================= */}
      {/* SECTION 0: TODAY'S ACTION DIRECTIVES & NOTIFICATIONS (Requirement 2 Fix)   */}
      {/* ========================================================================= */}
      <div className="rounded-3xl border border-indigo-500/30 bg-gradient-to-br from-slate-900/95 via-indigo-950/20 to-slate-900/95 p-5 sm:p-6 backdrop-blur-xl shadow-2xl space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/10 pb-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-indigo-500/20 border border-indigo-500/30 text-indigo-400 flex items-center justify-center shrink-0 shadow-lg shadow-indigo-950/50">
              <Bell className="w-5 h-5 text-indigo-300" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base sm:text-lg font-black text-white font-['Outfit']">
                  Today's Action Directives &amp; Notifications
                </h2>
                {pendingActionsCount > 0 ? (
                  <span className="px-2.5 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/30 text-amber-300 text-xs font-bold font-mono flex items-center gap-1.5 animate-pulse shadow-sm">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                    {pendingActionsCount} Actions Required Today
                  </span>
                ) : (
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 text-xs font-bold font-mono flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                    All Queues Cleared
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Priority notifications and 1-click execution queues for today's cadence.
              </p>
            </div>
          </div>

          {(isIgCooldownActive || isCombinedCooldownActive) && (
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-200 text-xs font-mono font-bold self-start sm:self-auto shadow-sm">
              <Timer className="w-4 h-4 text-amber-400 animate-spin shrink-0" />
              <span>
                12-Min Spacing Active:{' '}
                {isIgCooldownActive && <CooldownTimer expiresAt={igCooldownExpiresAt} prefix="IG (" suffix=")" />}
                {isIgCooldownActive && isCombinedCooldownActive ? ' · ' : ''}
                {isCombinedCooldownActive && (
                  <CooldownTimer expiresAt={combinedCooldownExpiresAt} prefix="Combined (" suffix=")" />
                )}
              </span>
            </div>
          )}
        </div>

        {/* Action Directives Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {/* Directive 1: Instagram Outreach */}
          {igPaused ? (
            <div className="p-4 rounded-2xl border border-slate-400/40 bg-slate-900/90 flex flex-col justify-between gap-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-bold font-['Outfit'] text-slate-200">
                    <Instagram className="w-3.5 h-3.5 text-pink-400" />
                    Instagram Dispatch
                  </span>
                  <span className="px-2 py-0.5 rounded bg-slate-500/25 border border-slate-400/40 text-slate-200 text-[10px] font-mono font-bold">
                    ⏸️ Pipeline Paused
                  </span>
                </div>
                <p className="text-xs text-slate-300 leading-snug">
                  Instagram cadences frozen{igPauseReason ? ` (${igPauseReason})` : ''}. Since {igPauseStartDate || todayStr} (+
                  {Math.max(0, getCalendarDaysDiff(todayStr, igPauseStartDate || todayStr))}d). Combined remains active.
                </p>
              </div>
              {onResumeChannelPause && (
                <button
                  type="button"
                  onClick={() => onResumeChannelPause('instagram')}
                  className="w-full py-2 px-3 rounded-xl bg-emerald-600/80 hover:bg-emerald-600 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer shadow-sm active:scale-95"
                >
                  <Play className="w-3.5 h-3.5 fill-white" />
                  <span>▶️ Resume Instagram</span>
                </button>
              )}
            </div>
          ) : (
            <div
              className={`p-4 rounded-2xl border transition-all flex flex-col justify-between gap-3 ${
                todayIgLeads.length > 0
                  ? 'border-pink-500/40 bg-pink-950/20 shadow-md'
                  : 'border-white/5 bg-slate-950/40 opacity-70'
              }`}
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-bold font-['Outfit'] text-pink-300">
                    <Instagram className="w-3.5 h-3.5 text-pink-400" />
                    Instagram Dispatch
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold ${
                      todayIgLeads.length > 0
                        ? 'bg-pink-500/20 text-pink-300 border border-pink-500/30'
                        : 'bg-white/5 text-slate-400'
                    }`}
                  >
                    {todayIgLeads.length} Due
                  </span>
                </div>
                <p className="text-xs text-slate-300 leading-snug">
                  {todayIgLeads.length > 0
                    ? `${igInitialDue} Initial DMs scheduled for dispatch (Single D0 touch only).`
                    : 'All Instagram outreach tasks are finished for today.'}
                </p>
              </div>
              {todayIgLeads.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setActiveModal('ig_leads')}
                  className="w-full py-2 px-3 rounded-xl bg-pink-600/80 hover:bg-pink-600 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer shadow-sm active:scale-95"
                >
                  <span>⚡ Launch IG Outreach</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              ) : (
                <span className="text-[11px] font-mono text-emerald-400 flex items-center gap-1 py-1">
                  <Check className="w-3.5 h-3.5" /> IG Dispatches Up to Date
                </span>
              )}
            </div>
          )}

          {/* Directive 2: Combined Outreach */}
          {combinedPaused ? (
            <div className="p-4 rounded-2xl border border-slate-400/40 bg-slate-900/90 flex flex-col justify-between gap-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-bold font-['Outfit'] text-slate-200">
                    <Layers className="w-3.5 h-3.5 text-indigo-400" />
                    Combined Outreach
                  </span>
                  <span className="px-2 py-0.5 rounded bg-slate-500/25 border border-slate-400/40 text-slate-200 text-[10px] font-mono font-bold">
                    ⏸️ Pipeline Paused
                  </span>
                </div>
                <p className="text-xs text-slate-300 leading-snug">
                  Combined cadences frozen{combinedPauseReason ? ` (${combinedPauseReason})` : ''}. Since {combinedPauseStartDate || todayStr} (+
                  {Math.max(0, getCalendarDaysDiff(todayStr, combinedPauseStartDate || todayStr))}d). Instagram remains active.
                </p>
              </div>
              {onResumeChannelPause && (
                <button
                  type="button"
                  onClick={() => onResumeChannelPause('combined')}
                  className="w-full py-2 px-3 rounded-xl bg-emerald-600/80 hover:bg-emerald-600 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer shadow-sm active:scale-95"
                >
                  <Play className="w-3.5 h-3.5 fill-white" />
                  <span>▶️ Resume Combined Outreach</span>
                </button>
              )}
            </div>
          ) : (
            <div
              className={`p-4 rounded-2xl border transition-all flex flex-col justify-between gap-3 ${
                todayCombinedLeads.length > 0
                  ? 'border-indigo-500/40 bg-indigo-950/20 shadow-md'
                  : 'border-white/5 bg-slate-950/40 opacity-70'
              }`}
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-bold font-['Outfit'] text-indigo-300">
                    <Layers className="w-3.5 h-3.5 text-indigo-400" />
                    Combined Outreach
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold ${
                      todayCombinedLeads.length > 0
                        ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/30'
                        : 'bg-white/5 text-slate-400'
                    }`}
                  >
                    {todayCombinedLeads.length} Due
                  </span>
                </div>
                <p className="text-xs text-slate-300 leading-snug">
                  {todayCombinedLeads.length > 0
                    ? `${combinedInitialDue} Initial DMs and ${combinedFollowupsDue} Follow-Ups scheduled for dispatch (FB & Email).`
                    : 'All Combined outreach tasks are finished for today.'}
                </p>
              </div>
              {todayCombinedLeads.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setActiveModal('combined_leads')}
                  className="w-full py-2 px-3 rounded-xl bg-indigo-600/80 hover:bg-indigo-600 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer shadow-sm active:scale-95"
                >
                  <span>⚡ Launch Combined Outreach</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              ) : (
                <span className="text-[11px] font-mono text-emerald-400 flex items-center gap-1 py-1">
                  <Check className="w-3.5 h-3.5" /> Combined Dispatches Up to Date
                </span>
              )}
            </div>
          )}

          {/* Directive 3: Warm-Up Queue */}
          <div
            className={`p-4 rounded-2xl border transition-all flex flex-col justify-between gap-3 ${
              warmupTotalNeeded > 0
                ? 'border-amber-500/50 bg-amber-950/20 shadow-[0_0_15px_rgba(245,158,11,0.15)] ring-1 ring-amber-500/30'
                : 'border-white/5 bg-slate-950/40 opacity-70'
            }`}
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-bold font-['Outfit'] text-amber-300">
                  <Flame className="w-3.5 h-3.5 text-amber-400" />
                  Pre-Outreach Warm-Up
                </span>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold ${
                    warmupTotalNeeded > 0
                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                      : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                  }`}
                >
                  {warmupCompletedCount} / {warmupTotalScheduled} Verified
                </span>
              </div>
              <p className="text-xs text-slate-300 leading-snug">
                {igPaused
                  ? `${warmupTotalNeeded > 0 ? `${warmupTotalNeeded} FB warm-ups active. ` : ''}Instagram warm-ups paused.`
                  : combinedPaused
                  ? `${warmupTotalNeeded > 0 ? `${warmupTotalNeeded} IG warm-ups active. ` : ''}Facebook warm-ups paused.`
                  : warmupTotalNeeded > 0
                  ? `${warmupTotalNeeded} leads need warm-up today to unlock tomorrow's dispatch.`
                  : warmupTotalScheduled > 0
                  ? 'All prospects scheduled for tomorrow are verified and unlocked!'
                  : 'No warm-ups needed today.'}
              </p>
            </div>
            {warmupTotalNeeded > 0 ? (
              <button
                type="button"
                onClick={() => setActiveModal('warmup_leads')}
                className="w-full py-2 px-3 rounded-xl bg-amber-600/80 hover:bg-amber-600 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer shadow-sm active:scale-95"
              >
                <span>🔥 Verify Pending Warm-Ups</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            ) : (
              <span className="text-[11px] font-mono text-emerald-400 flex items-center gap-1 py-1">
                <Check className="w-3.5 h-3.5" /> All Active Warm-Ups Prepped
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Orphaned Cadences & 3-Day Intake Throttle Alerts */}
      {(orphanedCadences.length > 0 || intakeThrottle.active) && (
        <div className="space-y-3">
          {orphanedCadences.length > 0 && (
            <div className="rounded-2xl border border-amber-500/40 bg-amber-950/25 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-xs text-amber-200">
                <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <strong className="font-bold text-amber-100">
                    Orphaned Cadences ({orphanedCadences.length})
                  </strong>
                  <p className="text-[11px] text-amber-200/80 mt-0.5">
                    Archived leads in Backstage still have active D4/D8/D14 follow-ups due within 7 days. Review to restore or cancel.
                  </p>
                </div>
              </div>
              {onNavigateToBackstage && (
                <button
                  type="button"
                  onClick={onNavigateToBackstage}
                  className="px-3.5 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 text-xs font-bold transition cursor-pointer shrink-0 flex items-center gap-1.5"
                >
                  <span>Review in Backstage</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          {intakeThrottle.active && (
            <div className="rounded-2xl border border-rose-500/40 bg-rose-950/25 p-4 flex items-start gap-2.5 text-xs text-rose-200">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div>
                <strong className="font-bold text-rose-100">
                  Intake Throttle Recommended · Backlog &gt; 15 for {intakeThrottle.consecutiveDays} Working Days
                </strong>
                <p className="text-[11px] text-rose-200/80 mt-0.5">
                  Latest backlog sits at {intakeThrottle.latestBacklog} queued touchpoints. Clear D14/D8/D4 waves before importing new D0 leads.
                </p>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* SECTION 1: TWO PROGRESS BARS (Today's Progress + Warm-Up Progress)        */}
      {/* ========================================================================= */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Progress Bar 1: Today's Model A Auditable Outreach Progress */}
        <div
          className="rounded-3xl border bg-gradient-to-br from-slate-900/95 via-slate-900/95 to-slate-950/95 p-5 sm:p-6 backdrop-blur-xl shadow-2xl space-y-3.5"
          style={{ borderColor: `${todayTierMeta.colorHex}55` }}
          title={todayAuditScore.shortfallReason}
        >
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3">
              <div
                className="w-10 h-10 rounded-2xl border flex items-center justify-center shrink-0 shadow-md"
                style={{
                  backgroundColor: `${todayTierMeta.colorHex}22`,
                  borderColor: `${todayTierMeta.colorHex}55`,
                  color: todayTierMeta.colorHex,
                }}
              >
                <Target className="w-5 h-5" />
              </div>
              <div>
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider font-mono block">
                  Model A Daily Capacity Execution
                </span>
                <h3 className="text-base sm:text-lg font-black text-white font-['Outfit'] flex items-center gap-2 mt-0.5 flex-wrap">
                  <span>Today&apos;s Progress:</span>
                  <span
                    className="font-mono tabular-nums"
                    style={{ color: todayTierMeta.colorHex }}
                  >
                    {todayAuditScore.isRestDay || todayAuditScore.isFrozen || todayAuditScore.isPaused
                      ? '100%'
                      : todayAuditScore.zeroState === 'empty'
                      ? 'Empty'
                      : todayAuditScore.zeroState === 'pre_launch'
                      ? '—'
                      : `${todayAuditScore.percentage}%`}
                  </span>
                  <span className="text-xs font-mono text-slate-300 font-semibold tabular-nums">
                    {todayAuditScore.isRestDay || todayAuditScore.isFrozen || todayAuditScore.isPaused
                      ? '(Protected)'
                      : todayAuditScore.zeroState === 'empty' || todayAuditScore.zeroState === 'pre_launch'
                      ? '(0/0 Due)'
                      : `(${todayAuditScore.actual}/${todayAuditScore.capacityTarget} Cap)`}
                  </span>
                  {todayAuditScore.backlog > 0 && (
                    <span className="px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 text-[10px] font-mono font-bold">
                      +{todayAuditScore.backlog} backlog
                    </span>
                  )}
                </h3>
              </div>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              {supplyGapMeta && todayAuditScore.zeroState === 'normal' && (
                <span
                  className={`px-2 py-0.5 rounded-lg text-[10px] font-bold font-mono ${supplyGapMeta.badgeClass}`}
                  title={supplyGapMeta.tooltip}
                >
                  {supplyGapMeta.label}
                </span>
              )}
              <span
                className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg border text-xs font-bold font-mono shrink-0"
                style={{
                  backgroundColor: `${todayTierMeta.colorHex}1F`,
                  borderColor: `${todayTierMeta.colorHex}55`,
                  color: todayTierMeta.colorHex,
                }}
              >
                {todayTierMeta.tier === 'elite' && <Trophy className="w-3.5 h-3.5" />}
                <span>{todayTierMeta.label}</span>
              </span>
            </div>
          </div>

          <div className="w-full h-3 bg-slate-950/80 rounded-full overflow-hidden border border-white/10 p-0.5 shadow-inner">
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{
                width: `${
                  todayAuditScore.zeroState === 'empty' || todayAuditScore.zeroState === 'pre_launch'
                    ? 0
                    : Math.min(100, todayAuditScore.percentage)
                }%`,
                backgroundColor: todayTierMeta.colorHex,
              }}
            />
          </div>

          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400 font-mono flex-wrap">
            <span className="tabular-nums flex items-center gap-2 flex-wrap">
              {igPaused ? (
                <span className="px-1.5 py-0.5 rounded bg-slate-500/25 border border-slate-400/40 text-slate-200 font-bold text-[10px]">
                  ⏸️ IG: Paused (0/0)
                </span>
              ) : (
                <span>
                  IG: <strong className="text-pink-300">{todayAuditScore.igActual}/{todayAuditScore.igExpected}</strong>
                </span>
              )}
              <span>·</span>
              {combinedPaused ? (
                <span className="px-1.5 py-0.5 rounded bg-slate-500/25 border border-slate-400/40 text-slate-200 font-bold text-[10px]">
                  ⏸️ Combined: Paused (0/0)
                </span>
              ) : (
                <span>
                  Combined:{' '}
                  <strong className="text-indigo-300">{todayAuditScore.combinedActual}/{todayAuditScore.combinedExpected}</strong>
                </span>
              )}
            </span>
            <span className="text-slate-300">{todayAuditScore.shortfallReason}</span>
          </div>
        </div>

        {/* Progress Bar 2: Warm-Up Progress (Requirement 2) */}
        <div className="rounded-3xl border border-amber-500/30 bg-gradient-to-br from-amber-950/40 via-slate-900/95 to-slate-900/95 p-5 sm:p-6 backdrop-blur-xl shadow-2xl space-y-3.5">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-amber-500/20 text-amber-400 border border-amber-500/30 flex items-center justify-center shrink-0 shadow-md">
                <Flame className="w-5 h-5 text-amber-400" />
              </div>
              <div>
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider font-mono block">
                  Pre-Outreach Preparation
                </span>
                <h3 className="text-base sm:text-lg font-black text-white font-['Outfit'] flex items-center gap-2 mt-0.5">
                  <span>Warm-Up Progress:</span>
                  <span className="font-mono text-amber-400">
                    {warmupCompletedCount} / {warmupTotalScheduled}
                  </span>
                  <span className="text-xs font-mono text-slate-400 font-semibold">
                    ({warmupPercent}%)
                  </span>
                </h3>
              </div>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              {igPaused && (
                <span className="px-2 py-0.5 rounded-full bg-slate-500/25 border border-slate-400/40 text-slate-200 text-[10px] font-bold font-mono">
                  ⏸️ IG Warm-Up Paused
                </span>
              )}
              {combinedPaused && (
                <span className="px-2 py-0.5 rounded-full bg-slate-500/25 border border-slate-400/40 text-slate-200 text-[10px] font-bold font-mono">
                  ⏸️ FB Warm-Up Paused
                </span>
              )}
              {isWarmupFinished && warmupTotalScheduled > 0 && (
                <span className="flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 text-xs font-bold font-mono shrink-0">
                  <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                  <span>Prepped!</span>
                </span>
              )}
            </div>
          </div>

          <div className="w-full h-3 bg-slate-950/80 rounded-full overflow-hidden border border-white/10 p-0.5 shadow-inner">
            <div
              className="h-full rounded-full transition-all duration-500 bg-gradient-to-r from-amber-500 via-orange-500 to-amber-300 shadow-md shadow-amber-500/40"
              style={{ width: `${warmupTotalScheduled === 0 ? 0 : warmupPercent}%` }}
            />
          </div>

          <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono">
            <span>Needed for tomorrow: {warmupTotalNeeded} Pending</span>
            <span className="text-amber-300">{warmupCompletedCount} Warmed Up</span>
          </div>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* SECTION 2: 3 MAIN CARDS (Instagram, Combined Outreach, Warm-Up Today)     */}
      {/* ========================================================================= */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* Card 1: Instagram */}
        {igPaused ? (
          <div className="rounded-3xl border-2 border-slate-400/40 bg-gradient-to-br from-slate-900 via-slate-900/95 to-slate-950 p-6 backdrop-blur-xl shadow-xl flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-2xl bg-slate-500/20 text-slate-300 border border-slate-400/30 flex items-center justify-center shadow-lg">
                    <PauseCircle className="w-6 h-6 text-slate-200" />
                  </div>
                  <div>
                    <h3 className="font-bold text-white text-lg font-['Outfit']">Instagram</h3>
                    <span className="text-xs font-mono text-slate-300 uppercase font-semibold">
                      Quota: 0/0 (Paused)
                    </span>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-full bg-slate-500/25 border border-slate-400/40 text-slate-200 text-[11px] font-mono font-bold shrink-0">
                  ⏸️ Pipeline Paused
                </span>
              </div>

              <div className="p-4 rounded-2xl bg-slate-950/75 border border-slate-400/25 space-y-1.5">
                <div className="text-sm font-bold text-slate-100 font-['Outfit']">
                  Instagram Cadence &amp; Warm-Up Frozen
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  {igPauseReason ? `Reason: ${igPauseReason}. ` : ''}Paused since{' '}
                  <strong className="text-white">{igPauseStartDate || todayStr}</strong> (+
                  {Math.max(0, getCalendarDaysDiff(todayStr, igPauseStartDate || todayStr))}d). Combined Outreach remains active.
                </p>
              </div>
            </div>

            {onResumeChannelPause && (
              <button
                type="button"
                onClick={() => onResumeChannelPause('instagram')}
                className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-bold uppercase tracking-wider transition flex items-center justify-center gap-2 cursor-pointer shadow-lg shadow-emerald-600/25 active:scale-95"
              >
                <Play className="w-3.5 h-3.5 fill-white" />
                <span>▶️ Resume Instagram</span>
              </button>
            )}
          </div>
        ) : (
          <div className="rounded-3xl border border-pink-500/30 bg-gradient-to-br from-pink-950/25 via-slate-900/90 to-slate-900 p-6 backdrop-blur-xl shadow-xl flex flex-col justify-between gap-5 group hover:border-pink-500/50 transition-all">
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-2xl bg-pink-500/20 text-pink-400 border border-pink-500/30 flex items-center justify-center shadow-lg shadow-pink-950/50">
                    <Instagram className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="font-bold text-white text-lg font-['Outfit']">Instagram</h3>
                    <span className="text-xs font-mono text-pink-300/80 uppercase font-semibold">Quota: 6 DMs/Day</span>
                  </div>
                </div>
                {isIgCooldownActive && (
                  <span className="px-2 py-1 rounded-lg bg-amber-500/20 border border-amber-500/30 text-amber-300 text-xs font-mono font-bold flex items-center gap-1">
                    <Timer className="w-3.5 h-3.5 animate-spin" />
                    <CooldownTimer expiresAt={igCooldownExpiresAt} />
                  </span>
                )}
              </div>

              <div className="p-4 rounded-2xl bg-slate-950/60 border border-white/5 space-y-1">
                <div className="text-base sm:text-lg font-bold text-white font-mono tracking-tight">
                  <span className="text-pink-300 font-black text-xl">{igInitialDue}</span> Initial DMs
                </div>
                <p className="text-[11px] text-slate-400">
                  Single D0 touch only · No follow-ups.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setActiveModal('ig_leads')}
              className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-pink-600 to-rose-600 hover:from-pink-500 hover:to-rose-500 text-white text-xs font-bold uppercase tracking-wider transition flex items-center justify-center gap-2 cursor-pointer shadow-lg shadow-pink-600/25 active:scale-95"
            >
              <span>View IG Leads</span>
              <span>→</span>
            </button>
          </div>
        )}

        {/* Card 2: Combined Outreach */}
        {combinedPaused ? (
          <div className="rounded-3xl border-2 border-slate-400/40 bg-gradient-to-br from-slate-900 via-slate-900/95 to-slate-950 p-6 backdrop-blur-xl shadow-xl flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-2xl bg-slate-500/20 text-slate-300 border border-slate-400/30 flex items-center justify-center shadow-lg">
                    <PauseCircle className="w-6 h-6 text-slate-200" />
                  </div>
                  <div>
                    <h3 className="font-bold text-white text-lg font-['Outfit']">Combined Outreach</h3>
                    <span className="text-xs font-mono text-slate-300 uppercase font-semibold">
                      Quota: 0/0 (Paused)
                    </span>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-full bg-slate-500/25 border border-slate-400/40 text-slate-200 text-[11px] font-mono font-bold shrink-0">
                  ⏸️ Pipeline Paused
                </span>
              </div>

              <div className="p-4 rounded-2xl bg-slate-950/75 border border-slate-400/25 space-y-1.5">
                <div className="text-sm font-bold text-slate-100 font-['Outfit']">
                  Combined Cadence &amp; FB Warm-Up Frozen
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  {combinedPauseReason ? `Reason: ${combinedPauseReason}. ` : ''}Paused since{' '}
                  <strong className="text-white">{combinedPauseStartDate || todayStr}</strong> (+
                  {Math.max(0, getCalendarDaysDiff(todayStr, combinedPauseStartDate || todayStr))}d). Instagram Outreach remains active.
                </p>
              </div>
            </div>

            {onResumeChannelPause && (
              <button
                type="button"
                onClick={() => onResumeChannelPause('combined')}
                className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-bold uppercase tracking-wider transition flex items-center justify-center gap-2 cursor-pointer shadow-lg shadow-emerald-600/25 active:scale-95"
              >
                <Play className="w-3.5 h-3.5 fill-white" />
                <span>▶️ Resume Combined Outreach</span>
              </button>
            )}
          </div>
        ) : (
          <div className="rounded-3xl border border-indigo-500/30 bg-gradient-to-br from-indigo-950/25 via-slate-900/90 to-slate-900 p-6 backdrop-blur-xl shadow-xl flex flex-col justify-between gap-5 group hover:border-indigo-500/50 transition-all">
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-2xl bg-indigo-500/20 text-indigo-400 border border-indigo-500/30 flex items-center justify-center shadow-lg shadow-indigo-950/50">
                    <Layers className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="font-bold text-white text-lg font-['Outfit']">Combined Outreach</h3>
                    <span className="text-xs font-mono text-indigo-300/80 uppercase font-semibold">Quota: 4 Messages/Day (FB + Email)</span>
                  </div>
                </div>
                {isCombinedCooldownActive && (
                  <span className="px-2 py-1 rounded-lg bg-amber-500/20 border border-amber-500/30 text-amber-300 text-xs font-mono font-bold flex items-center gap-1">
                    <Timer className="w-3.5 h-3.5 animate-spin" />
                    <CooldownTimer expiresAt={combinedCooldownExpiresAt} />
                  </span>
                )}
              </div>

              <div className="p-4 rounded-2xl bg-slate-950/60 border border-white/5 space-y-1">
                <div className="text-base sm:text-lg font-bold text-white font-mono tracking-tight">
                  <span className="text-indigo-300 font-black text-xl">{combinedInitialDue}</span> Initial DMs ·{' '}
                  <span className="text-indigo-300 font-black text-xl">{combinedFollowupsDue}</span> Follow-Ups
                </div>
                <p className="text-[11px] text-slate-400">
                  Intelligently routes FB &amp; Email leads.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setActiveModal('combined_leads')}
              className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-indigo-600 to-sky-600 hover:from-indigo-500 hover:to-sky-500 text-white text-xs font-bold uppercase tracking-wider transition flex items-center justify-center gap-2 cursor-pointer shadow-lg shadow-indigo-600/25 active:scale-95"
            >
              <span>View Combined Leads</span>
              <span>→</span>
            </button>
          </div>
        )}

        {/* Card 3: Warm-Up Needs Today */}
        <div className="rounded-3xl border border-amber-500/30 bg-gradient-to-br from-amber-950/25 via-slate-900/90 to-slate-900 p-6 backdrop-blur-xl shadow-xl flex flex-col justify-between gap-5 group hover:border-amber-500/50 transition-all">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-amber-500/20 text-amber-400 border border-amber-500/30 flex items-center justify-center shadow-lg shadow-amber-950/50">
                  <Flame className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="font-bold text-white text-lg font-['Outfit']">Warm-Up Needs Today</h3>
                  <span className="text-xs font-mono text-amber-300/80 uppercase font-semibold">Prep for Tomorrow</span>
                </div>
              </div>
              <span className="px-2.5 py-1 rounded-full bg-amber-500/20 border border-amber-500/30 text-amber-300 text-xs font-bold font-mono">
                {warmupTotalNeeded} Due
              </span>
            </div>

            <div className="p-4 rounded-2xl bg-slate-950/60 border border-white/5 space-y-1">
              <div className="text-base sm:text-lg font-bold text-amber-200 font-mono tracking-tight">
                <span className="text-amber-300 font-black text-xl">{warmupTotalNeeded}</span> leads to warm up for tomorrow
              </div>
              <p className="text-[11px] text-slate-400">
                {igPaused
                  ? 'Instagram warm-ups paused. Active Facebook warm-ups remain open.'
                  : combinedPaused
                  ? 'Facebook warm-ups paused. Active Instagram warm-ups remain open.'
                  : "Engage stories/posts today to unlock tomorrow's dispatch."}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setActiveModal('warmup_leads')}
            className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-amber-600 via-orange-600 to-amber-600 hover:from-amber-500 hover:to-orange-500 text-white text-xs font-bold uppercase tracking-wider transition flex items-center justify-center gap-2 cursor-pointer shadow-lg shadow-amber-600/25 active:scale-95"
          >
            <span>Engage Leads</span>
            <span>→</span>
          </button>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* SECTION 3: WARM UP FOR TOMORROW QUICK LIST                                */}
      {/* ========================================================================= */}
      <div className="rounded-3xl border border-amber-500/30 bg-gradient-to-br from-amber-950/25 via-slate-900/90 to-slate-900 p-5 sm:p-6 backdrop-blur-xl shadow-2xl space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-amber-500/20 pb-3 gap-2">
          <div className="flex items-center gap-2.5">
            <span className="p-2 rounded-xl bg-amber-500/20 text-amber-400 border border-amber-500/30">
              <Flame className="w-5 h-5 text-amber-400" />
            </span>
            <div>
              <h2 className="text-base sm:text-lg font-black text-white font-['Outfit'] flex items-center gap-2 flex-wrap">
                <span>🔥 Warm Up for Tomorrow</span>
                <span className="text-xs font-mono font-bold text-amber-300 bg-amber-500/20 px-2.5 py-0.5 rounded border border-amber-500/30">
                  {warmupTotalNeeded} Due Today
                </span>
                {igPaused && (
                  <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-slate-500/25 border border-slate-400/40 text-slate-200">
                    ⏸️ IG Warm-Up Paused
                  </span>
                )}
                {combinedPaused && (
                  <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-slate-500/25 border border-slate-400/40 text-slate-200">
                    ⏸️ FB Warm-Up Paused
                  </span>
                )}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Engage active prospects today so they recognize your profile when outreach sends tomorrow ({tomorrowStr}).
              </p>
            </div>
          </div>

          {/* Randomized 2-3 Minute Platform Cooling Gap Status Banners */}
          {(isIgWarmupCooling || isFbWarmupCooling) && (
            <div className="flex items-center gap-2 flex-wrap self-start sm:self-auto">
              {isIgWarmupCooling && !igPaused && (
                <div
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-pink-500/15 border border-pink-500/30 text-pink-200 text-xs font-mono font-bold shadow-sm"
                  title="Randomized 2-3 minute gap to protect account health."
                >
                  <CooldownTimer expiresAt={igWarmupExpiresAt} prefix="🔥 IG " />
                </div>
              )}
              {isFbWarmupCooling && !combinedPaused && (
                <div
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-500/15 border border-sky-500/30 text-sky-200 text-xs font-mono font-bold shadow-sm"
                  title="Randomized 2-3 minute gap to protect account health."
                >
                  <CooldownTimer expiresAt={fbWarmupExpiresAt} prefix="🔥 FB " />
                </div>
              )}
            </div>
          )}
        </div>

        {(igPaused || combinedPaused) && (
          <div className="rounded-xl border border-slate-400/30 bg-slate-900/80 px-3.5 py-2.5 text-xs text-slate-300 flex items-center justify-between gap-2 flex-wrap">
            <span>
              <strong className="text-slate-100">⏸️ Channel Warm-Up Freeze:</strong>{' '}
              {igPaused && `Instagram warm-ups are frozen${igPauseReason ? ` (${igPauseReason})` : ''}. `}
              {combinedPaused && `Facebook warm-ups are frozen${combinedPauseReason ? ` (${combinedPauseReason})` : ''}. `}
              The unpaused channel&apos;s warm-ups remain active below.
            </span>
          </div>
        )}

        {warmupTotalNeeded === 0 ? (
          <div className="py-6 text-center text-slate-500 text-xs flex flex-col items-center justify-center gap-1">
            <CheckCircle2 className="w-5 h-5 text-emerald-400 mb-1" />
            <span className="text-slate-300 font-semibold">
              All active prospects scheduled for tomorrow ({tomorrowStr}) are warmed up, or none scheduled.
            </span>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {warmupForTomorrowLeads.map((lead) => {
              const leadPlat = getLeadWarmupPlatform(lead);
              const leadExpiresAt = leadPlat === 'instagram' ? igWarmupExpiresAt : fbWarmupExpiresAt;
              const isLeadWarmedNow = lead.warmupStatus === 'warmed';
              const isCooling = !isLeadWarmedNow && leadExpiresAt > nowSnapshot;

              return (
                <div
                  key={`warmup-${lead.channel}-${lead.id}`}
                  className={`p-3.5 rounded-2xl border transition-all flex items-center justify-between gap-3 ${
                    isLeadWarmedNow
                      ? 'border-emerald-500/40 bg-emerald-950/20 shadow-sm'
                      : isCooling
                      ? 'border-amber-500/40 bg-amber-950/15'
                      : 'border-amber-500/50 bg-amber-950/20 shadow-[0_0_15px_rgba(245,158,11,0.15)] ring-1 ring-amber-500/30'
                  }`}
                >
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-xs font-bold text-indigo-400 bg-indigo-500/10 px-2 py-0.5 rounded border border-indigo-500/20">
                        {lead.id}
                      </span>
                      <span className="text-[10px] uppercase font-mono font-bold text-slate-400">{lead.channel}</span>
                      {isCooling && (
                        <span className="px-1.5 py-0.2 rounded text-[9px] font-mono font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                          Cooling
                        </span>
                      )}
                    </div>
                    <div className="font-semibold text-sm text-slate-100 truncate font-['Outfit']">
                      {lead.name}
                    </div>
                    {(() => {
                      const route = getBlindRouteLink(lead, 'warmup');
                      if (!route) return null;

                      const isFb = route.channelType === 'facebook';
                      return (
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <a
                            href={route.href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={`inline-flex items-center gap-1 text-[11px] truncate max-w-full font-medium ${
                              isFb ? 'text-sky-400 hover:text-sky-300' : 'text-pink-400 hover:text-pink-300'
                            }`}
                            title={`${route.actionLabel}: ${route.link}`}
                          >
                            {isFb ? (
                              <Facebook className="w-3 h-3 text-sky-400 shrink-0" />
                            ) : (
                              <Instagram className="w-3 h-3 text-pink-400 shrink-0" />
                            )}
                            <span className="font-bold text-[10px] bg-white/10 px-1 rounded font-mono">
                              {route.badgeLabel}
                            </span>
                            <span className="truncate max-w-[130px]">{route.link}</span>
                            <ExternalLink className="w-3 h-3 shrink-0" />
                          </a>
                          <TestLinkButton lead={lead} platform={route.channelType} label={`Test ${route.badgeLabel}`} />
                        </div>
                      );
                    })()}
                  </div>

                  {lead.warmupStatus === 'warmed' ? (
                    <button
                      type="button"
                      onClick={() => handleToggleLeadWarmup(lead)}
                      className="px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer shadow-sm active:scale-95 shrink-0 bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                      title="Profile Warmed Up (Click to toggle)"
                    >
                      <span>✅</span>
                      <span>Warmed</span>
                    </button>
                  ) : isCooling ? (
                    <button
                      type="button"
                      onClick={() => handleToggleLeadWarmup(lead)}
                      className="px-3 py-1.5 rounded-xl text-xs font-bold font-mono transition flex items-center gap-1.5 cursor-pointer shadow-sm active:scale-95 shrink-0 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/40"
                      title="Randomized 2-3 minute gap to protect account health."
                    >
                      <CooldownTimer expiresAt={leadExpiresAt} prefix="🔥 " />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleToggleLeadWarmup(lead)}
                      className="px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer shadow-sm active:scale-95 shrink-0 bg-amber-500/25 hover:bg-amber-500/35 text-amber-200 border border-amber-500/50 shadow-amber-950/40 animate-pulse"
                      title="Mark profile as Warmed Up"
                    >
                      <span>🔥</span>
                      <span>Warm Up</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ========================================================================= */}
      {/* MODAL 1: TODAY'S INSTAGRAM LEADS (Requirement 2 & 5)                      */}
      {/* ========================================================================= */}
      {activeModal === 'ig_leads' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-fade-in">
          <div className="w-full max-w-4xl rounded-3xl bg-slate-900 border border-pink-500/30 p-6 sm:p-7 shadow-2xl space-y-5 text-slate-100 max-h-[92vh] overflow-y-auto">
            <div className="flex items-start justify-between border-b border-white/10 pb-4">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono text-xs font-bold text-pink-400 bg-pink-500/10 px-2.5 py-0.5 rounded border border-pink-500/20">
                    Instagram Workspace
                  </span>
                  <span className="text-xs font-mono text-pink-300/80 font-bold">
                    Quota: 6 DMs/Day
                  </span>
                  <span className="text-[11px] font-mono font-bold text-slate-200 bg-white/5 px-2.5 py-0.5 rounded border border-white/10">
                    {igInitialDue} Initial DMs · Single D0 Touch Only
                  </span>
                </div>
                <h3 className="text-xl font-black text-white font-['Outfit'] mt-1">
                  Today's Instagram Leads Queue ({todayIgLeads.length})
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setActiveModal('none')}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Inline Scheduled Confirmation Banner */}
            {scheduledToast && (
              <div
                role="status"
                className="p-3 rounded-2xl border border-emerald-500/40 bg-emerald-950/50 text-emerald-100 flex items-center justify-between gap-3 text-xs animate-in fade-in"
              >
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="font-semibold">
                    ✅ {scheduledToast.count} Instagram {scheduledToast.count === 1 ? 'lead' : 'leads'} logged as Day 0 complete (single touch only).
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setScheduledToast(null)}
                  className="p-1 rounded text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Anti-Spam Cooldown Active Notice */}
            {isIgCooldownActive && (
              <div className="p-4 rounded-2xl bg-amber-500/15 border border-amber-500/40 text-amber-200 text-xs font-mono flex items-center justify-between gap-3 shadow-lg animate-in fade-in">
                <div className="flex items-center gap-2.5">
                  <Timer className="w-5 h-5 text-amber-400 animate-spin shrink-0" />
                  <div>
                    <strong className="text-white block font-sans">⏱️ 12-Minute Spaced Out Lock Active (Live Sends Only)</strong>
                    <span>
                      Applies to manual "Mark as Sent" only. Use "✅ Scheduled" or "Log All Scheduled as Sent" to bypass lock. Unlocks in{' '}
                      <CooldownTimer expiresAt={igCooldownExpiresAt} />.
                    </span>
                  </div>
                </div>
                <CooldownTimer
                  expiresAt={igCooldownExpiresAt}
                  className="text-lg font-black font-mono text-amber-300 tabular-nums"
                />
              </div>
            )}

            {/* Native Instagram Bulk Scheduling Bar (12-min native gaps) */}
            {eligibleIgScheduledLeads.length > 0 && (
              <div className="p-4 rounded-2xl border border-emerald-500/40 bg-gradient-to-r from-emerald-950/50 via-slate-950/90 to-pink-950/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-lg">
                <div className="space-y-0.5">
                  <div className="text-xs font-bold text-emerald-300 flex items-center gap-1.5 font-['Outfit']">
                    <Zap className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Native Instagram Scheduling (12-Min Gaps)</span>
                  </div>
                  <p className="text-[11px] text-slate-300">
                    Already queued these DMs natively on Instagram? Log all {eligibleIgScheduledLeads.length} ready IG leads as Day 0 complete (single touch only, bypasses 12-min lock).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleLogAllInstagramScheduled}
                  className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-bold shadow-lg shadow-emerald-600/30 transition flex items-center justify-center gap-2 cursor-pointer active:scale-95 shrink-0"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Log All Scheduled as Sent ({eligibleIgScheduledLeads.length})</span>
                </button>
              </div>
            )}

            {todayIgLeads.length === 0 ? (
              <div className="py-12 text-center text-slate-400 text-sm space-y-2.5">
                <CheckCircle2 className="w-8 h-8 text-emerald-400 mx-auto opacity-80" />
                <div className="text-white font-bold text-base font-['Outfit']">No Instagram Leads Ready for Dispatch Today</div>
                <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                  Initial DMs require previous-day warm-up verification. Un-warmed leads have rolled forward to tomorrow's schedule so you can warm them up today.
                </p>
                <button
                  type="button"
                  onClick={() => setActiveModal('warmup_leads')}
                  className="mt-2 px-4 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 text-xs font-bold transition inline-flex items-center gap-1.5 cursor-pointer shadow-sm active:scale-95"
                >
                  <span>🔥 Open Warm-Up Command Center</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                {todayIgLeads.map((lead) => {
                  const cadenceStep =
                    resolvedStepByLeadKey.get(`${lead.channel}::${lead.id}`) ??
                    resolveLeadCadenceStep(lead, todayStr);
                  if (cadenceStep.stageNumber === null) return null;
                  const stageNumber: 0 | 4 | 8 | 14 = cadenceStep.stageNumber;
                  const stepNumber: 0 | 1 | 2 | 3 =
                    stageNumber === 0 ? 0 : stageNumber === 4 ? 1 : stageNumber === 8 ? 2 : 3;

                  const blindRoute = getBlindRouteLink(lead, 'dispatch', stageNumber);
                  const activeMessage = getMessageForCadenceStage(lead, stageNumber);

                  const isWarmedBeforeToday = isLeadWarmedBeforeToday(lead, todayStr);
                  const isWarmedToday = isLeadWarmedToday(lead, todayStr);
                  const isLockedByWarmup = !isWarmedBeforeToday && stageNumber === 0;
                  const isLockedByTimer = isIgCooldownActive;

                  const stepBadgeStyle =
                    stageNumber === 0
                      ? 'bg-pink-500/15 text-pink-300 border-pink-500/30'
                      : stageNumber === 4
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                      : stageNumber === 8
                      ? 'bg-purple-500/20 text-purple-300 border-purple-500/40'
                      : 'bg-rose-500/20 text-rose-300 border-rose-500/40';

                  const stepBadgeLabel =
                    stageNumber === 0
                      ? 'Day 0 Initial'
                      : stageNumber === 4
                      ? 'Day 4 Follow-Up'
                      : stageNumber === 8
                      ? 'Day 8 Follow-Up'
                      : 'Day 14 Breakup';

                  return (
                    <div
                      key={lead.id}
                      className="p-5 rounded-2xl border border-white/10 bg-slate-950/70 space-y-3.5 shadow-lg"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-white/5 pb-2.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-xs font-bold text-pink-400 bg-pink-500/10 px-2.5 py-0.5 rounded border border-pink-500/20">
                            {lead.id}
                          </span>
                          <span className="text-base font-bold text-white font-['Outfit']">
                            {lead.name}
                          </span>
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${stepBadgeStyle}`}>
                            <Instagram className="w-3 h-3 shrink-0" />
                            <span>{stepBadgeLabel}</span>
                          </span>
                        </div>

                        {/* Requirement 6: Blind Route Link (ONLY one link shown) */}
                        {blindRoute && (
                          <div className="flex items-center gap-2">
                            <a
                              href={blindRoute.href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-pink-500/15 text-pink-300 hover:text-white border border-pink-500/30 text-xs font-bold font-mono transition"
                            >
                              <Instagram className="w-3.5 h-3.5" />
                              <span>Open IG Profile</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                            <TestLinkButton lead={lead} platform="instagram" label="Test Link" />
                          </div>
                        )}
                      </div>

                      {/* Auto-Served Message Copy */}
                      <div className="p-3.5 rounded-xl bg-slate-900 border border-white/5 space-y-2">
                        <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono">
                          <span>
                            {stageNumber === 0
                              ? 'Pre-Configured Message for Today (Day 0 Initial):'
                              : stageNumber === 14
                              ? 'Pre-Configured Message for Today (Day 14 Breakup):'
                              : `Pre-Configured Message for Today (Day ${stageNumber} Follow-Up):`}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopyText(`dm-${lead.id}`, activeMessage)}
                            className="px-2.5 py-1 rounded bg-white/5 hover:bg-white/10 text-xs text-indigo-300 hover:text-white flex items-center gap-1 transition"
                          >
                            {copiedKey === `dm-${lead.id}` ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-400" />
                                <span className="text-emerald-400 font-bold">Copied!</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                <span>Copy Message</span>
                              </>
                            )}
                          </button>
                        </div>
                        <p className="text-xs text-slate-200 leading-relaxed font-sans whitespace-pre-wrap">
                          {activeMessage}
                        </p>
                      </div>

                      {/* Action Bar */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <button
                            type="button"
                            onClick={() => handleUpdateLead(toggleLeadSeen(lead))}
                            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                              lead.isSeen
                                ? 'bg-sky-500/20 text-sky-300 border border-sky-500/30'
                                : 'bg-white/5 text-slate-400 hover:text-white border border-white/10'
                            }`}
                          >
                            <span>{lead.isSeen ? '👁️ Seen' : 'Mark Seen'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setNoteModalLead(lead)}
                            className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 border border-white/10 text-xs font-bold transition flex items-center gap-1.5 cursor-pointer"
                          >
                            <StickyNote className="w-3.5 h-3.5 text-amber-400" />
                            <span>{lead.quickNote ? 'Edit Note' : 'Add Note'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setReplyModalLead(lead)}
                            className="px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 text-xs font-bold transition flex items-center gap-1.5 cursor-pointer"
                          >
                            <MessageSquare className="w-3.5 h-3.5 text-emerald-400" />
                            <span>Log Reply</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              const blocked = applyMarkBlockedHostile(lead);
                              handleUpdateLead(blocked);
                              propagateHostileAcrossStores(blocked);
                            }}
                            className="px-3 py-1.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/30 text-xs font-bold transition cursor-pointer"
                            title="Permanently suppress as hostile across both channels"
                          >
                            🚫 Mark Blocked
                          </button>

                          {stageNumber === 8 && (
                            <button
                              type="button"
                              onClick={() => setEvidenceModalLead(lead)}
                              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer border ${
                                getLeadEvidenceCount(lead) > 0
                                  ? 'bg-purple-500/20 hover:bg-purple-500/30 text-purple-200 border-purple-500/40 shadow-sm'
                                  : 'bg-white/5 hover:bg-white/10 text-slate-300 border-white/10'
                              }`}
                              title="View and download stored mockup screenshots"
                            >
                              <span>📸 View Evidence</span>
                              {getLeadEvidenceCount(lead) > 0 && (
                                <span className="px-1.5 py-0.2 rounded-full bg-purple-500/30 text-[10px] font-mono text-purple-100">
                                  {getLeadEvidenceCount(lead)}
                                </span>
                              )}
                            </button>
                          )}
                        </div>

                        {/* Dispatch Buttons: ✅ Scheduled (No 12-Min Lock) + Mark as Sent (12-Min Lock) */}
                        {isLockedByWarmup ? (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled
                              className="px-4 py-2 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-300 text-xs font-mono font-bold flex items-center gap-2 cursor-not-allowed opacity-90 shadow-none"
                              title="Warmed today. Dispatch unlocks automatically at midnight (00:00)."
                            >
                              <Lock className="w-3.5 h-3.5 text-amber-400" />
                              <span>{isWarmedToday ? '🔒 Locked - Unlocks at Midnight' : '🔒 Day-Before Warm-Up Required'}</span>
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2 flex-wrap justify-end">
                            {/* ✅ Scheduled Button (Bypasses 12-min cooldown completely) */}
                            <button
                              type="button"
                              onClick={() => handleScheduleLeadNoLock(lead, stepNumber)}
                              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition shadow-lg shadow-indigo-600/25 flex items-center gap-1.5 cursor-pointer active:scale-95"
                              title={
                                stageNumber === 0
                                  ? 'Log Day 0 Initial DM as sent (single touch only — marks lead complete, bypasses 12-min lock)'
                                  : `Log Day ${stageNumber} Follow-Up as sent (bypasses 12-minute lock)`
                              }
                            >
                              <span>✅ Scheduled</span>
                            </button>

                            {isLockedByTimer ? (
                              <button
                                type="button"
                                disabled
                                className="px-4 py-2 rounded-xl bg-slate-800 border border-white/10 text-slate-400 text-xs font-bold flex items-center gap-2 cursor-not-allowed"
                                title="Manual live send locked for 12 minutes to prevent spam."
                              >
                                <Lock className="w-3.5 h-3.5 text-amber-400" />
                                <CooldownTimer expiresAt={igCooldownExpiresAt} prefix="⏱️ Locked (" suffix=")" />
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleMarkLeadSentWithCooldown(lead, stepNumber)}
                                className="px-5 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-bold transition shadow-lg shadow-emerald-600/30 flex items-center gap-2 cursor-pointer active:scale-95"
                              >
                                <Send className="w-3.5 h-3.5" />
                                <span>
                                  {stageNumber === 0 ? 'Mark as Sent' : `Mark Day ${stageNumber} Sent`}
                                </span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 2: TODAY'S COMBINED LEADS (Requirement 2 & 5)                       */}
      {/* ========================================================================= */}
      {activeModal === 'combined_leads' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-fade-in">
          <div className="w-full max-w-4xl rounded-3xl bg-slate-900 border border-indigo-500/30 p-6 sm:p-7 shadow-2xl space-y-5 text-slate-100 max-h-[92vh] overflow-y-auto">
            <div className="flex items-start justify-between border-b border-white/10 pb-4">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono text-xs font-bold text-indigo-400 bg-indigo-500/10 px-2.5 py-0.5 rounded border border-indigo-500/20">
                    Combined Outreach Workspace
                  </span>
                  <span className="text-xs font-mono text-indigo-300/80 font-bold">
                    Quota: 4 Messages/Day (Email + FB)
                  </span>
                  <span className="text-[11px] font-mono font-bold text-slate-200 bg-white/5 px-2.5 py-0.5 rounded border border-white/10">
                    {combinedInitialDue} Initial DMs · {combinedFollowupsDue} Follow-Ups
                  </span>
                </div>
                <h3 className="text-xl font-black text-white font-['Outfit'] mt-1">
                  Today's Combined Outreach Queue ({todayCombinedLeads.length})
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setActiveModal('none')}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Inline Scheduled Confirmation Banner */}
            {scheduledToast && (
              <div
                role="status"
                className="p-3 rounded-2xl border border-emerald-500/40 bg-emerald-950/50 text-emerald-100 flex items-center justify-between gap-3 text-xs animate-in fade-in"
              >
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="font-semibold">
                    ✅ {scheduledToast.count} {scheduledToast.count === 1 ? 'lead' : 'leads'} scheduled. D4 follow-ups queued.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setScheduledToast(null)}
                  className="p-1 rounded text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Anti-Spam Cooldown Active Notice */}
            {isCombinedCooldownActive && (
              <div className="p-4 rounded-2xl bg-amber-500/15 border border-amber-500/40 text-amber-200 text-xs font-mono flex items-center justify-between gap-3 shadow-lg animate-in fade-in">
                <div className="flex items-center gap-2.5">
                  <Timer className="w-5 h-5 text-amber-400 animate-spin shrink-0" />
                  <div>
                    <strong className="text-white block font-sans">⏱️ 12-Minute Spaced Out Lock Active (Live Sends Only)</strong>
                    <span>
                      Applies to manual "Mark as Sent" only. Use "✅ Scheduled" or "Log All Scheduled as Sent" to bypass lock. Unlocks in{' '}
                      <CooldownTimer expiresAt={combinedCooldownExpiresAt} />.
                    </span>
                  </div>
                </div>
                <CooldownTimer
                  expiresAt={combinedCooldownExpiresAt}
                  className="text-lg font-black font-mono text-amber-300 tabular-nums"
                />
              </div>
            )}

            {/* Native Gmail Bulk Scheduling Bar (45-min native gaps) */}
            {eligibleCombinedScheduledLeads.length > 0 && (
              <div className="p-4 rounded-2xl border border-emerald-500/40 bg-gradient-to-r from-emerald-950/50 via-slate-950/90 to-indigo-950/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-lg">
                <div className="space-y-0.5">
                  <div className="text-xs font-bold text-emerald-300 flex items-center gap-1.5 font-['Outfit']">
                    <Zap className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Native Gmail Scheduling (45-Min Gaps)</span>
                  </div>
                  <p className="text-[11px] text-slate-300">
                    Already scheduled these emails natively in Gmail? Log all {eligibleCombinedScheduledLeads.length} ready Combined leads as D0 and queue D4 follow-ups immediately (bypasses 12-min lock).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleLogAllCombinedScheduled}
                  className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-bold shadow-lg shadow-emerald-600/30 transition flex items-center justify-center gap-2 cursor-pointer active:scale-95 shrink-0"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Log All Scheduled as Sent ({eligibleCombinedScheduledLeads.length})</span>
                </button>
              </div>
            )}

            {todayCombinedLeads.length === 0 ? (
              <div className="py-12 text-center text-slate-400 text-sm space-y-2.5">
                <CheckCircle2 className="w-8 h-8 text-emerald-400 mx-auto opacity-80" />
                <div className="text-white font-bold text-base font-['Outfit']">No Combined Outreach Leads Ready for Dispatch Today</div>
                <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                  Facebook initial DMs require previous-day warm-up verification. Un-warmed leads have rolled forward to tomorrow's schedule so you can warm them up today.
                </p>
                <button
                  type="button"
                  onClick={() => setActiveModal('warmup_leads')}
                  className="mt-2 px-4 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 text-xs font-bold transition inline-flex items-center gap-1.5 cursor-pointer shadow-sm active:scale-95"
                >
                  <span>🔥 Open Warm-Up Command Center</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                {todayCombinedLeads.map((lead) => {
                  const cadenceStep =
                    resolvedStepByLeadKey.get(`${lead.channel}::${lead.id}`) ??
                    resolveLeadCadenceStep(lead, todayStr);
                  if (cadenceStep.stageNumber === null) return null;
                  const stageNumber: 0 | 4 | 8 | 14 = cadenceStep.stageNumber;
                  const stepNumber: 0 | 1 | 2 | 3 =
                    stageNumber === 0 ? 0 : stageNumber === 4 ? 1 : stageNumber === 8 ? 2 : 3;

                  const blindRoute = getBlindRouteLink(lead, 'dispatch', stageNumber);
                  const activeMessage = getMessageForCadenceStage(lead, stageNumber);

                  const isFbLead = !isEmailOnlyLead(lead);
                  const isWarmedBeforeToday = isLeadWarmedBeforeToday(lead, todayStr);
                  const isWarmedToday = isLeadWarmedToday(lead, todayStr);
                  const isLockedByWarmup = isFbLead && !isWarmedBeforeToday && stageNumber === 0;
                  const isLockedByTimer = isCombinedCooldownActive;

                  const stepBadgeStyle =
                    stageNumber === 0
                      ? 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30'
                      : stageNumber === 4
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                      : stageNumber === 8
                      ? 'bg-purple-500/20 text-purple-300 border-purple-500/40'
                      : 'bg-rose-500/20 text-rose-300 border-rose-500/40';

                  const stepBadgeLabel =
                    stageNumber === 0
                      ? 'Day 0 Initial'
                      : stageNumber === 4
                      ? 'Day 4 Follow-Up'
                      : stageNumber === 8
                      ? 'Day 8 Follow-Up'
                      : 'Day 14 Breakup';

                  return (
                    <div
                      key={lead.id}
                      className="p-5 rounded-2xl border border-white/10 bg-slate-950/70 space-y-3.5 shadow-lg"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-white/5 pb-2.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-xs font-bold text-indigo-400 bg-indigo-500/10 px-2.5 py-0.5 rounded border border-indigo-500/20">
                            {lead.id}
                          </span>
                          <span className="text-base font-bold text-white font-['Outfit']">
                            {lead.name}
                          </span>
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${stepBadgeStyle}`}>
                            <Mail className="w-3 h-3 shrink-0" />
                            <span>{stepBadgeLabel}</span>
                          </span>
                          {(() => {
                            const sysVer = resolveLeadSystemVersion(lead);
                            return (
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${
                                  sysVer === 'new'
                                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                    : 'bg-slate-800/80 text-slate-300 border-white/10'
                                }`}
                              >
                                {sysVer === 'new' ? 'NEW · D0 Evidence' : 'LEGACY · D8 Evidence'}
                              </span>
                            );
                          })()}
                        </div>

                        {/* Requirement 6: Blind Route Link / Copy Email for Manual Verification */}
                        {blindRoute && (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleCopyLeadEmail(lead, blindRoute.link)}
                              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 hover:text-white border border-indigo-500/30 text-xs font-bold font-mono transition cursor-pointer active:scale-95"
                              title="Copy email address to clipboard to verify manually before sending in Gmail"
                            >
                              {copiedKey === `email-${lead.id}` ? (
                                <>
                                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                                  <span className="text-emerald-300">Copied!</span>
                                </>
                              ) : (
                                <>
                                  <Mail className="w-3.5 h-3.5 text-indigo-400" />
                                  <span>Copy Email</span>
                                </>
                              )}
                            </button>
                            <TestLinkButton lead={lead} platform="email" label="Test Email" />
                          </div>
                        )}
                      </div>

                      {/* Day 0 Subject Line (Initial Email Only — D4/D8/D14 are thread replies) */}
                      {stageNumber === 0 && (
                        lead.d0_subject?.trim() ? (
                          <div className="p-3 rounded-xl bg-emerald-950/20 border border-emerald-500/30 space-y-1.5">
                            <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                              <span className="text-emerald-300 font-bold">
                                Subject Line (Day 0 Only):
                              </span>
                              <button
                                type="button"
                                onClick={() => handleCopyText(`subj-${lead.id}`, lead.d0_subject!.trim())}
                                className="px-2.5 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 text-xs text-emerald-200 hover:text-white border border-emerald-500/30 flex items-center gap-1 transition cursor-pointer"
                              >
                                {copiedKey === `subj-${lead.id}` ? (
                                  <>
                                    <Check className="w-3 h-3 text-emerald-400" />
                                    <span className="text-emerald-300 font-bold">Copied!</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3 h-3" />
                                    <span>Copy Subject</span>
                                  </>
                                )}
                              </button>
                            </div>
                            <p className="text-xs sm:text-sm font-semibold text-white select-all break-words">
                              {lead.d0_subject.trim()}
                            </p>
                          </div>
                        ) : (
                          <div className="px-3 py-2 rounded-xl bg-amber-950/20 border border-amber-500/25 text-[11px] font-mono text-amber-300 flex items-center gap-1.5">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
                            <span>No Day 0 Subject saved yet — add one in Edit Sequence.</span>
                          </div>
                        )
                      )}

                      {/* Auto-Served Message Copy */}
                      <div className="p-3.5 rounded-xl bg-slate-900 border border-white/5 space-y-2">
                        <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono">
                          <span>
                            {stageNumber === 0
                              ? 'Pre-Configured Message for Today (Day 0 Initial):'
                              : stageNumber === 14
                              ? 'Pre-Configured Message for Today (Day 14 Breakup):'
                              : `Pre-Configured Message for Today (Day ${stageNumber} Follow-Up):`}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopyText(`dm-${lead.id}`, activeMessage)}
                            className="px-2.5 py-1 rounded bg-white/5 hover:bg-white/10 text-xs text-indigo-300 hover:text-white flex items-center gap-1 transition"
                          >
                            {copiedKey === `dm-${lead.id}` ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-400" />
                                <span className="text-emerald-400 font-bold">Copied!</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                <span>Copy Message</span>
                              </>
                            )}
                          </button>
                        </div>
                        <p className="text-xs text-slate-200 leading-relaxed font-sans whitespace-pre-wrap">
                          {activeMessage}
                        </p>
                      </div>

                      {/* Day 0 Screenshot Evidence + Verified Price Pair for NEW Email/Combined Leads (no lock) */}
                      {stageNumber === 0 && resolveLeadSystemVersion(lead) === 'new' && (() => {
                        const evidenceImages = getLeadEvidenceImages(lead);
                        const isEditingPrice = editingPricePairLeadId === lead.id;
                        return (
                          <div className="p-3.5 rounded-xl bg-purple-950/20 border border-purple-500/30 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 text-xs font-bold text-purple-200 font-['Outfit']">
                                <Camera className="w-4 h-4 text-purple-400 shrink-0" />
                                <span>Day 0 Evidence &amp; Verified Price Pair</span>
                              </div>
                              <button
                                type="button"
                                onClick={() => setEvidenceModalLead(lead)}
                                className="px-3 py-1 rounded-lg bg-purple-600/80 hover:bg-purple-500 text-white text-[11px] font-bold transition cursor-pointer"
                              >
                                {evidenceImages.length > 0 ? '+ Add / Manage Screenshots' : '+ Upload Evidence'}
                              </button>
                            </div>

                            {/* Verified Price Pair Row */}
                            <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-900/80 border border-white/10 rounded-lg px-3 py-2 text-xs">
                              {isEditingPrice ? (
                                <div className="flex flex-wrap items-center gap-2 w-full">
                                  <span className="text-[11px] font-mono text-emerald-300 font-semibold">
                                    Verified Price Pair:
                                  </span>
                                  <input
                                    type="text"
                                    value={pricePairDraft}
                                    onChange={(e) => setPricePairDraft(e.target.value)}
                                    placeholder="e.g. $299 / $199"
                                    className="flex-1 min-w-[160px] px-2.5 py-1 rounded bg-slate-950 border border-emerald-500/40 text-xs text-white focus:outline-none focus:border-emerald-400"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => {
                                      handleUpdateLead({
                                        ...lead,
                                        verifiedPricePair: pricePairDraft.trim() || undefined,
                                      });
                                      setEditingPricePairLeadId(null);
                                      setPricePairDraft('');
                                    }}
                                    className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold cursor-pointer"
                                  >
                                    Save
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingPricePairLeadId(null);
                                      setPricePairDraft('');
                                    }}
                                    className="px-2.5 py-1 rounded bg-white/10 hover:bg-white/15 text-slate-300 text-[11px] font-bold cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <>
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="text-[11px] font-mono text-slate-400">Verified Price Pair:</span>
                                    {lead.verifiedPricePair ? (
                                      <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono font-bold text-[11px]">
                                        💰 {lead.verifiedPricePair}
                                      </span>
                                    ) : (
                                      <span className="text-[11px] font-mono text-amber-300/80">
                                        Not set (optional — add manually if needed)
                                      </span>
                                    )}
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingPricePairLeadId(lead.id);
                                      setPricePairDraft(lead.verifiedPricePair || '');
                                    }}
                                    className="px-2.5 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-bold text-indigo-300 cursor-pointer"
                                  >
                                    {lead.verifiedPricePair ? 'Edit Price Pair' : '+ Add Price Pair'}
                                  </button>
                                </>
                              )}
                            </div>

                            {/* Day 0 Screenshot Thumbnails */}
                            {evidenceImages.length > 0 ? (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                {evidenceImages.map((img, idx) => (
                                  <div
                                    key={img.id || idx}
                                    className="flex items-center gap-2.5 p-2 rounded-lg bg-slate-900/90 border border-purple-500/25"
                                  >
                                    <button
                                      type="button"
                                      onClick={() => setEvidenceModalLead(lead)}
                                      className="w-16 h-12 rounded overflow-hidden border border-white/10 bg-black shrink-0 cursor-pointer hover:opacity-90 transition"
                                      title="Click to inspect full screenshot"
                                    >
                                      <img
                                        src={getEvidenceImageSrc(img)}
                                        alt={img.fileName || `Evidence ${idx + 1}`}
                                        className="w-full h-full object-cover"
                                      />
                                    </button>
                                    <div className="min-w-0 flex-1">
                                      <div className="text-[11px] font-bold text-white truncate">
                                        {img.fileName || `Screenshot ${idx + 1}`}
                                      </div>
                                      <div className="text-[10px] font-mono text-slate-400">
                                        Ready for Day 0 attachment
                                      </div>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => downloadEvidenceImage(img, lead.name, idx)}
                                      className="px-2.5 py-1.5 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-500/30 text-indigo-200 text-[11px] font-bold flex items-center gap-1 cursor-pointer shrink-0"
                                      title="Download raw screenshot"
                                    >
                                      <Download className="w-3 h-3" />
                                      <span>Download</span>
                                    </button>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <div className="text-[11px] text-slate-300 bg-slate-900/60 border border-dashed border-purple-500/30 rounded-lg px-3 py-2">
                                No Day 0 screenshot uploaded yet — add manually before sending if needed (no system lock).
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      {/* Action Bar */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <button
                            type="button"
                            onClick={() => handleUpdateLead(toggleLeadSeen(lead))}
                            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                              lead.isSeen
                                ? 'bg-sky-500/20 text-sky-300 border border-sky-500/30'
                                : 'bg-white/5 text-slate-400 hover:text-white border border-white/10'
                            }`}
                          >
                            <span>{lead.isSeen ? '👁️ Seen' : 'Mark Seen'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setNoteModalLead(lead)}
                            className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 border border-white/10 text-xs font-bold transition flex items-center gap-1.5 cursor-pointer"
                          >
                            <StickyNote className="w-3.5 h-3.5 text-amber-400" />
                            <span>{lead.quickNote ? 'Edit Note' : 'Add Note'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setReplyModalLead(lead)}
                            className="px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 text-xs font-bold transition flex items-center gap-1.5 cursor-pointer"
                          >
                            <MessageSquare className="w-3.5 h-3.5 text-emerald-400" />
                            <span>Log Reply</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              const blocked = applyMarkBlockedHostile(lead);
                              handleUpdateLead(blocked);
                              propagateHostileAcrossStores(blocked);
                            }}
                            className="px-3 py-1.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/30 text-xs font-bold transition cursor-pointer"
                            title="Permanently suppress as hostile across both channels"
                          >
                            🚫 Mark Blocked
                          </button>

                          {((stageNumber === 0 && resolveLeadSystemVersion(lead) === 'new') || stageNumber === 8) && (
                            <button
                              type="button"
                              onClick={() => setEvidenceModalLead(lead)}
                              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer border ${
                                getLeadEvidenceCount(lead) > 0
                                  ? 'bg-purple-500/20 hover:bg-purple-500/30 text-purple-200 border-purple-500/40 shadow-sm'
                                  : 'bg-white/5 hover:bg-white/10 text-slate-300 border-white/10'
                              }`}
                              title="View and download stored mockup screenshots"
                            >
                              <span>📸 View Evidence</span>
                              {getLeadEvidenceCount(lead) > 0 && (
                                <span className="px-1.5 py-0.2 rounded-full bg-purple-500/30 text-[10px] font-mono text-purple-100">
                                  {getLeadEvidenceCount(lead)}
                                </span>
                              )}
                            </button>
                          )}
                        </div>

                        {/* Dispatch Buttons: ✅ Scheduled (No 12-Min Lock) + Mark as Sent (12-Min Lock) */}
                        {isLockedByWarmup ? (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled
                              className="px-4 py-2 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-300 text-xs font-mono font-bold flex items-center gap-2 cursor-not-allowed opacity-90 shadow-none"
                              title="Warmed today. Dispatch unlocks automatically at midnight (00:00)."
                            >
                              <Lock className="w-3.5 h-3.5 text-amber-400" />
                              <span>{isWarmedToday ? '🔒 Locked - Unlocks at Midnight' : '🔒 FB Day-Before Warm-Up Required'}</span>
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2 flex-wrap justify-end">
                            {/* ✅ Scheduled Button (Bypasses 12-min cooldown completely) */}
                            <button
                              type="button"
                              onClick={() => handleScheduleLeadNoLock(lead, stepNumber)}
                              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition shadow-lg shadow-indigo-600/25 flex items-center gap-1.5 cursor-pointer active:scale-95"
                              title={
                                stageNumber === 0
                                  ? 'Log as scheduled natively in Gmail (bypasses 12-minute lock and queues D4 follow-up)'
                                  : `Log Day ${stageNumber} Follow-Up as sent (bypasses 12-minute lock)`
                              }
                            >
                              <span>✅ Scheduled</span>
                            </button>

                            {isLockedByTimer ? (
                              <button
                                type="button"
                                disabled
                                className="px-4 py-2 rounded-xl bg-slate-800 border border-white/10 text-slate-400 text-xs font-bold flex items-center gap-2 cursor-not-allowed"
                                title="Manual live send locked for 12 minutes to space out outreach."
                              >
                                <Lock className="w-3.5 h-3.5 text-amber-400" />
                                <CooldownTimer expiresAt={combinedCooldownExpiresAt} prefix="⏱️ Locked (" suffix=")" />
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleMarkLeadSentWithCooldown(lead, stepNumber)}
                                className="px-5 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-bold transition shadow-lg shadow-emerald-600/30 flex items-center gap-2 cursor-pointer active:scale-95"
                              >
                                <Send className="w-3.5 h-3.5" />
                                <span>
                                  {stageNumber === 0 ? 'Mark as Sent' : `Mark Day ${stageNumber} Sent`}
                                </span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 3: ENGAGE WARM-UP LEADS (Requirement 2 & 6)                         */}
      {/* ========================================================================= */}
      {activeModal === 'warmup_leads' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-fade-in">
          <div className="w-full max-w-4xl rounded-3xl bg-slate-900 border border-amber-500/30 p-6 sm:p-7 shadow-2xl space-y-5 text-slate-100 max-h-[92vh] overflow-y-auto">
            <div className="flex items-start justify-between border-b border-white/10 pb-4">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono text-xs font-bold text-amber-400 bg-amber-500/10 px-2.5 py-0.5 rounded border border-amber-500/20">
                    Warm-Up Command Center
                  </span>
                  <span className="text-xs font-mono text-amber-300 font-bold">
                    Target: Tomorrow Outreach ({tomorrowStr})
                  </span>
                </div>
                <h3 className="text-xl font-black text-white font-['Outfit'] mt-1">
                  Engage Prospects Scheduled for Tomorrow ({warmupTotalNeeded})
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Categorized by Instagram and Combined leads. Email-only leads do not require social warm-up and are excluded.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveModal('none')}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {warmupTotalNeeded === 0 && !igPaused && !combinedPaused ? (
              <div className="py-12 text-center text-slate-500 text-sm">
                No leads needing warm-up for tomorrow. You are fully prepped!
              </div>
            ) : (
              <div className="space-y-6">
                {/* 1. Instagram Warm-Up Section */}
                <div className="space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-white/5 pb-1">
                    <div className="flex items-center gap-2 text-pink-300 font-bold text-sm font-['Outfit']">
                      <Instagram className="w-4 h-4" />
                      <span>Instagram Leads (for Tomorrow)</span>
                    </div>
                    {isIgWarmupCooling && !igPaused && (
                      <div
                        className="flex items-center gap-1.5 px-3 py-1 rounded-xl bg-pink-500/15 border border-pink-500/30 text-pink-200 text-xs font-mono font-bold shadow-sm"
                        title="Randomized 2-3 minute gap to protect account health."
                      >
                        <CooldownTimer expiresAt={igWarmupExpiresAt} prefix="🔥 " />
                      </div>
                    )}
                  </div>
                  {igPaused ? (
                    <div className="p-3.5 rounded-2xl border border-slate-400/40 bg-slate-950/75 text-slate-200 text-xs flex items-center justify-between gap-3 flex-wrap">
                      <span>
                        <strong className="px-2 py-0.5 rounded bg-slate-500/25 border border-slate-400/40 text-slate-200 font-mono mr-2">
                          ⏸️ Pipeline Paused
                        </strong>
                        Instagram warm-ups are frozen{igPauseReason ? ` (${igPauseReason})` : ''}.
                      </span>
                      {onResumeChannelPause && (
                        <button
                          type="button"
                          onClick={() => onResumeChannelPause('instagram')}
                          className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] cursor-pointer"
                        >
                          ▶️ Resume Instagram
                        </button>
                      )}
                    </div>
                  ) : warmupForTomorrowLeads.filter((l) => l.channel === 'instagram').length === 0 ? (
                    <p className="text-xs text-slate-500 italic pl-1">No Instagram leads scheduled for tomorrow.</p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {warmupForTomorrowLeads
                        .filter((l) => l.channel === 'instagram')
                        .map((lead) => {
                          const route = getBlindRouteLink(lead, 'warmup');
                          const isLeadWarmedNow = lead.warmupStatus === 'warmed';
                          const isCooling = !isLeadWarmedNow && isIgWarmupCooling;
                          return (
                            <div
                              key={lead.id}
                              className={`p-4 rounded-2xl border flex items-center justify-between gap-3 ${
                                isLeadWarmedNow
                                  ? 'border-emerald-500/40 bg-emerald-950/20'
                                  : isCooling
                                  ? 'border-pink-500/30 bg-pink-950/15'
                                  : 'border-pink-500/40 bg-pink-950/20 shadow-md'
                              }`}
                            >
                              <div className="space-y-1 min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                  <span className="font-mono text-xs font-bold text-pink-400 bg-pink-500/10 px-2 py-0.5 rounded border border-pink-500/20">
                                    {lead.id}
                                  </span>
                                  <span className="text-sm font-bold text-white truncate font-['Outfit']">
                                    {lead.name}
                                  </span>
                                  {isCooling && (
                                    <span className="px-1.5 py-0.2 rounded text-[9px] font-mono font-bold bg-pink-500/20 text-pink-300 border border-pink-500/30">
                                      Cooling
                                    </span>
                                  )}
                                </div>
                                {route && (
                                  <a
                                    href={route.href}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-xs font-mono text-pink-300 hover:text-white flex items-center gap-1 truncate"
                                  >
                                    <Instagram className="w-3.5 h-3.5 shrink-0" />
                                    <span className="truncate">{route.link}</span>
                                    <ExternalLink className="w-3 h-3 shrink-0" />
                                  </a>
                                )}
                              </div>
                              {isLeadWarmedNow ? (
                                <button
                                  type="button"
                                  onClick={() => handleToggleLeadWarmup(lead)}
                                  className="px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer shrink-0 bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                                >
                                  ✅ Warmed
                                </button>
                              ) : isCooling ? (
                                <button
                                  type="button"
                                  onClick={() => handleToggleLeadWarmup(lead)}
                                  className="px-3 py-1.5 rounded-xl text-xs font-bold font-mono transition flex items-center gap-1.5 cursor-pointer shrink-0 bg-pink-500/15 hover:bg-pink-500/25 text-pink-300 border border-pink-500/40"
                                  title="Randomized 2-3 minute gap to protect account health."
                                >
                                  <CooldownTimer expiresAt={igWarmupExpiresAt} prefix="🔥 " />
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleToggleLeadWarmup(lead)}
                                  className="px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer shrink-0 bg-amber-500/25 hover:bg-amber-500/35 text-amber-200 border border-amber-500/50"
                                >
                                  🔥 Warm Up
                                </button>
                              )}
                            </div>
                          );
                        })}
                    </div>
                  )}
                </div>

                {/* 2. Combined (Facebook) Warm-Up Section */}
                <div className="space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-white/5 pb-1">
                    <div className="flex items-center gap-2 text-sky-300 font-bold text-sm font-['Outfit']">
                      <Facebook className="w-4 h-4" />
                      <span>Combined Outreach (Facebook - for Tomorrow)</span>
                    </div>
                    {isFbWarmupCooling && !combinedPaused && (
                      <div
                        className="flex items-center gap-1.5 px-3 py-1 rounded-xl bg-sky-500/15 border border-sky-500/30 text-sky-200 text-xs font-mono font-bold shadow-sm"
                        title="Randomized 2-3 minute gap to protect account health."
                      >
                        <CooldownTimer expiresAt={fbWarmupExpiresAt} prefix="🔥 " />
                      </div>
                    )}
                  </div>
                  {combinedPaused ? (
                    <div className="p-3.5 rounded-2xl border border-slate-400/40 bg-slate-950/75 text-slate-200 text-xs flex items-center justify-between gap-3 flex-wrap">
                      <span>
                        <strong className="px-2 py-0.5 rounded bg-slate-500/25 border border-slate-400/40 text-slate-200 font-mono mr-2">
                          ⏸️ Pipeline Paused
                        </strong>
                        Facebook (Combined Outreach) warm-ups are frozen{combinedPauseReason ? ` (${combinedPauseReason})` : ''}.
                      </span>
                      {onResumeChannelPause && (
                        <button
                          type="button"
                          onClick={() => onResumeChannelPause('combined')}
                          className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] cursor-pointer"
                        >
                          ▶️ Resume Combined Outreach
                        </button>
                      )}
                    </div>
                  ) : warmupForTomorrowLeads.filter((l) => l.channel !== 'instagram').length === 0 ? (
                    <p className="text-xs text-slate-500 italic pl-1">No Facebook leads scheduled for tomorrow.</p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {warmupForTomorrowLeads
                        .filter((l) => l.channel !== 'instagram')
                        .map((lead) => {
                          const route = getBlindRouteLink(lead, 'warmup');
                          const isLeadWarmedNow = lead.warmupStatus === 'warmed';
                          const isCooling = !isLeadWarmedNow && isFbWarmupCooling;
                          return (
                            <div
                              key={lead.id}
                              className={`p-4 rounded-2xl border flex items-center justify-between gap-3 ${
                                isLeadWarmedNow
                                  ? 'border-emerald-500/40 bg-emerald-950/20'
                                  : isCooling
                                  ? 'border-sky-500/30 bg-sky-950/15'
                                  : 'border-sky-500/40 bg-sky-950/20 shadow-md'
                              }`}
                            >
                              <div className="space-y-1 min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                  <span className="font-mono text-xs font-bold text-indigo-400 bg-indigo-500/10 px-2 py-0.5 rounded border border-indigo-500/20">
                                    {lead.id}
                                  </span>
                                  <span className="text-sm font-bold text-white truncate font-['Outfit']">
                                    {lead.name}
                                  </span>
                                  {isCooling && (
                                    <span className="px-1.5 py-0.2 rounded text-[9px] font-mono font-bold bg-sky-500/20 text-sky-300 border border-sky-500/30">
                                      Cooling
                                    </span>
                                  )}
                                </div>
                                {route && (
                                  <a
                                    href={route.href}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-xs font-mono text-sky-300 hover:text-white flex items-center gap-1 truncate"
                                  >
                                    <Facebook className="w-3.5 h-3.5 shrink-0" />
                                    <span className="truncate">{route.link}</span>
                                    <ExternalLink className="w-3 h-3 shrink-0" />
                                  </a>
                                )}
                              </div>
                              {isLeadWarmedNow ? (
                                <button
                                  type="button"
                                  onClick={() => handleToggleLeadWarmup(lead)}
                                  className="px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer shrink-0 bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                                >
                                  ✅ Warmed
                                </button>
                              ) : isCooling ? (
                                <button
                                  type="button"
                                  onClick={() => handleToggleLeadWarmup(lead)}
                                  className="px-3 py-1.5 rounded-xl text-xs font-bold font-mono transition flex items-center gap-1.5 cursor-pointer shrink-0 bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/40"
                                  title="Randomized 2-3 minute gap to protect account health."
                                >
                                  <CooldownTimer expiresAt={fbWarmupExpiresAt} prefix="🔥 " />
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleToggleLeadWarmup(lead)}
                                  className="px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer shrink-0 bg-amber-500/25 hover:bg-amber-500/35 text-amber-200 border border-amber-500/50"
                                >
                                  🔥 Warm Up
                                </button>
                              )}
                            </div>
                          );
                        })}
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="flex justify-end pt-3 border-t border-white/10">
              <button
                type="button"
                onClick={() => setActiveModal('none')}
                className="px-5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold transition cursor-pointer"
              >
                Done Engaging
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Note Modal */}
      <QuickNoteModal
        isOpen={Boolean(noteModalLead)}
        lead={noteModalLead}
        onClose={() => setNoteModalLead(null)}
        onSave={handleSaveQuickNote}
        onDelete={handleDeleteQuickNote}
      />

      {/* Evidence Locker Viewer Modal (Dispatch Verification & Instant Download) */}
      <EvidenceViewerModal
        lead={
          evidenceModalLead
            ? [...(combinedLeads || []), ...(instagramLeads || [])].find(
                (l) => l.id === evidenceModalLead.id
              ) || evidenceModalLead
            : null
        }
        isOpen={Boolean(evidenceModalLead)}
        onClose={() => setEvidenceModalLead(null)}
        onUpdateLead={(updated) => {
          setEvidenceModalLead(updated);
          handleUpdateLead(updated);
        }}
      />

      {/* Reply Logger Modal */}
      <ReplyLoggerModal
        isOpen={Boolean(replyModalLead)}
        lead={replyModalLead}
        onClose={() => setReplyModalLead(null)}
        onSave={(updated) => {
          handleUpdateLead(updated);
          if (updated.leadStatus === 'hostile') {
            propagateHostileAcrossStores(updated);
          }
          setReplyModalLead(null);
        }}
      />
    </div>
  );
};
