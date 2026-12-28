import React, { useState, useMemo, useCallback } from 'react';
import { Header } from './components/Header';
import { ChannelWorkspace } from './components/channel/ChannelWorkspace';
import { TodaysSchedulePage } from './components/TodaysSchedulePage';
import { ExecutiveDashboard } from './components/ExecutiveDashboard';
import { HistoryPage } from './components/HistoryPage';
import { LeadInboxView } from './components/LeadInboxView';
import { BackstagePage } from './components/BackstagePage';
import { ProgressPage } from './components/ProgressPage';
import { OfflineIndicator } from './components/OfflineIndicator';
import { GlobalPauseModal } from './components/GlobalPauseModal';
import {
  ChannelLead,
  GlobalNavTab,
  MultiChannelType,
} from './types';
import {
  loadChannelLeads,
  saveChannelLeads,
  hydrateChannelLeadsFromBackup,
} from './utils/channelStorage';
import { loadInboxLeads } from './utils/inboxStorage';
import { loadBackstageLeads } from './utils/backstageStorage';
import {
  getLocalTodayStr,
  isDateToday,
  isDateOverdue,
  isLeadDismissedToday,
  isTodaySunday,
  isLeadWarmedBeforeToday,
  isEmailOnlyLead,
  resolveLeadCadenceStep,
} from './utils/cadenceEngine';
import { isPipelineFrozenNow, togglePipelineFreeze } from './utils/pipelineFreeze';
import {
  GlobalPauseState,
  PauseChannelKey,
  getGlobalPauseState,
  activateChannelPause,
  resumeChannelPauseAndShiftLeads,
  resolvePauseChannel,
} from './utils/globalPause';
import { runDiagnosticDataRepair } from './utils/dataRepair';
import { backfillDispatchLogFromLeads } from './utils/dispatchLog';
import { checkAndFreezeRolloverObligations } from './utils/dailyObligation';
import {
  runSalesPipelineMigrationAndSeed,
  isLeadOutOfAutomatedSequence,
  isLeadSuppressedAcrossChannels,
  isProtectedPostReplyStatus,
  normalizeLegacyLeadStatus,
} from './utils/salesPipeline';

export default function App() {
  const [activeNavTab, setActiveNavTab] = useState<GlobalNavTab>('today');
  const [isFrozen, setIsFrozen] = useState<boolean>(() => isPipelineFrozenNow());
  const [pauseState, setPauseState] = useState<GlobalPauseState>(() => getGlobalPauseState());
  const [pauseModalChannel, setPauseModalChannel] = useState<PauseChannelKey | null>(null);
  const [inboxCount, setInboxCount] = useState<number>(() => loadInboxLeads().length);

  // Channel Leads State (Instagram & Unified Combined Outreach)
  const [combinedLeads, setCombinedLeads] = useState<ChannelLead[]>(() =>
    loadChannelLeads('combined')
  );

  const [instagramLeads, setInstagramLeads] = useState<ChannelLead[]>(() =>
    loadChannelLeads('instagram')
  );

  const [backstageLeads, setBackstageLeads] = useState<ChannelLead[]>(() =>
    loadBackstageLeads()
  );

  const hasBootstrappedRef = React.useRef(false);

  // Run one-time Sales Pipeline migration & seed, diagnostic data repair, dispatch backfill, and rollover freeze outside render
  React.useEffect(() => {
    if (hasBootstrappedRef.current) return;
    hasBootstrappedRef.current = true;

    const migResult = runSalesPipelineMigrationAndSeed(false);
    const repairResult = runDiagnosticDataRepair(false);
    const latestCombined = loadChannelLeads('combined');
    const latestInstagram = loadChannelLeads('instagram');
    const latestBackstage = loadBackstageLeads();

    backfillDispatchLogFromLeads([
      ...latestCombined,
      ...latestInstagram,
      ...latestBackstage,
    ]);
    checkAndFreezeRolloverObligations(getLocalTodayStr());

    if (
      migResult.migratedCount > 0 ||
      migResult.seeded ||
      repairResult.emailsCleaned > 0 ||
      repairResult.invalidFlagged > 0 ||
      repairResult.repairedNames.length > 0
    ) {
      setCombinedLeads(latestCombined);
      setInstagramLeads(latestInstagram);
      setBackstageLeads(latestBackstage);
      setInboxCount(loadInboxLeads().length);
    }
  }, []);

  const isInternalSaveRef = React.useRef(false);

  // Hydrate any missing sequences or offloaded evidence images from IndexedDB backup on startup
  React.useEffect(() => {
    let cancelled = false;
    const runHydration = async () => {
      const [hydratedCombined, hydratedIg] = await Promise.all([
        hydrateChannelLeadsFromBackup('combined'),
        hydrateChannelLeadsFromBackup('instagram'),
      ]);
      if (cancelled) return;
      if (hydratedCombined) {
        setCombinedLeads(hydratedCombined);
      }
      if (hydratedIg) {
        setInstagramLeads(hydratedIg);
      }
      if (hydratedCombined || hydratedIg) {
        const res = runSalesPipelineMigrationAndSeed(false);
        if (res.migratedCount > 0 || res.seeded) {
          setCombinedLeads(loadChannelLeads('combined'));
          setInstagramLeads(loadChannelLeads('instagram'));
          setBackstageLeads(loadBackstageLeads());
        }
      }
    };
    void runHydration();

    const handleVisibility = () => {
      if (document.visibilityState !== 'visible' || cancelled) return;
      const hasMissing = (list: ChannelLead[]) =>
        list.some(
          (l) =>
            Array.isArray(l.evidenceImages) &&
            l.evidenceImages.some((img) => img?.id && !(img.dataUrl || img.url || img.imageUrl)?.trim())
        );
      if (hasMissing(loadChannelLeads('combined')) || hasMissing(loadChannelLeads('instagram'))) {
        void runHydration();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  // Listen for pipeline freeze, global pause, inbox, backstage, channel storage, and diagnostic data repair changes across components
  React.useEffect(() => {
    const handleFreeze = () => setIsFrozen(isPipelineFrozenNow());
    const handlePauseChanged = () => setPauseState(getGlobalPauseState());
    const handleInbox = () => setInboxCount(loadInboxLeads().length);
    const handleBackstage = () => setBackstageLeads(loadBackstageLeads());
    const handleChannelLeadsChanged = (e: Event) => {
      if (isInternalSaveRef.current) return;
      const customEvent = e as CustomEvent<{ channel?: MultiChannelType; leads?: ChannelLead[] }>;
      const ch = customEvent.detail?.channel;
      const detailLeads = Array.isArray(customEvent.detail?.leads)
        ? customEvent.detail!.leads
        : undefined;
      if (ch === 'combined') {
        setCombinedLeads(detailLeads ?? loadChannelLeads('combined'));
      } else if (ch === 'instagram') {
        setInstagramLeads(detailLeads ?? loadChannelLeads('instagram'));
      }
    };
    const handleRepaired = () => {
      setCombinedLeads(loadChannelLeads('combined'));
      setInstagramLeads(loadChannelLeads('instagram'));
      setInboxCount(loadInboxLeads().length);
      setBackstageLeads(loadBackstageLeads());
    };
    window.addEventListener('pipeline_freeze_changed', handleFreeze);
    window.addEventListener('global_pause_changed', handlePauseChanged);
    window.addEventListener('inbox_leads_changed', handleInbox);
    window.addEventListener('backstage_leads_changed', handleBackstage);
    window.addEventListener('channel_leads_changed', handleChannelLeadsChanged);
    window.addEventListener('crm_data_repaired', handleRepaired);
    window.addEventListener('storage', handleFreeze);
    window.addEventListener('storage', handlePauseChanged);
    window.addEventListener('storage', handleInbox);
    window.addEventListener('storage', handleBackstage);
    window.addEventListener('storage', handleRepaired);
    return () => {
      window.removeEventListener('pipeline_freeze_changed', handleFreeze);
      window.removeEventListener('global_pause_changed', handlePauseChanged);
      window.removeEventListener('inbox_leads_changed', handleInbox);
      window.removeEventListener('backstage_leads_changed', handleBackstage);
      window.removeEventListener('channel_leads_changed', handleChannelLeadsChanged);
      window.removeEventListener('crm_data_repaired', handleRepaired);
      window.removeEventListener('storage', handleFreeze);
      window.removeEventListener('storage', handlePauseChanged);
      window.removeEventListener('storage', handleInbox);
      window.removeEventListener('storage', handleBackstage);
      window.removeEventListener('storage', handleRepaired);
    };
  }, []);

  const handleToggleFreeze = useCallback(() => {
    const updated = togglePipelineFreeze();
    setIsFrozen(updated.isFrozen);
    runDiagnosticDataRepair(true);
  }, []);

  const handleUpdateCombinedLeads = useCallback((updated: ChannelLead[]) => {
    setCombinedLeads(updated);
    isInternalSaveRef.current = true;
    saveChannelLeads('combined', updated);
    isInternalSaveRef.current = false;
  }, []);

  const handleUpdateInstagramLeads = useCallback((updated: ChannelLead[]) => {
    setInstagramLeads(updated);
    isInternalSaveRef.current = true;
    saveChannelLeads('instagram', updated);
    isInternalSaveRef.current = false;
  }, []);

  const handleRequestPauseChannel = useCallback((channel: PauseChannelKey) => {
    setPauseModalChannel(channel);
  }, []);

  const handleConfirmChannelPause = useCallback((channel: PauseChannelKey, reason?: string) => {
    const next = activateChannelPause(channel, reason);
    setPauseState(next);
    setPauseModalChannel(null);
    checkAndFreezeRolloverObligations(getLocalTodayStr());
  }, []);

  const handleResumeChannelPause = useCallback(
    (channel: PauseChannelKey) => {
      const targetLeads = channel === 'instagram' ? instagramLeads : combinedLeads;
      const res = resumeChannelPauseAndShiftLeads(channel, targetLeads, getLocalTodayStr());
      if (res.shiftedCount > 0) {
        if (channel === 'instagram') {
          handleUpdateInstagramLeads(res.updatedLeads);
        } else {
          handleUpdateCombinedLeads(res.updatedLeads);
        }
      }
      setPauseState(res.state);
      runDiagnosticDataRepair(true);
    },
    [combinedLeads, instagramLeads, handleUpdateCombinedLeads, handleUpdateInstagramLeads]
  );

  const handleNavigateToChannel = useCallback((channel: MultiChannelType) => {
    if (channel === 'email' || channel === 'facebook') {
      setActiveNavTab('combined');
    } else {
      setActiveNavTab(channel as GlobalNavTab);
    }
  }, []);

  const handleNavigateToBackstage = useCallback(() => {
    setActiveNavTab('backstage');
  }, []);

  const allLeadsMap = useMemo(
    () => ({ combined: combinedLeads, instagram: instagramLeads }),
    [combinedLeads, instagramLeads]
  );

  const todayStr = getLocalTodayStr();

  const igPauseEntry = pauseState.channels.instagram;
  const combinedPauseEntry = pauseState.channels.combined;
  const igPaused = igPauseEntry.isPaused;
  const combinedPaused = combinedPauseEntry.isPaused;

  // Calculate live daily tasks due across active (unpaused) channels
  const todayTaskCount = useMemo(() => {
    if (isTodaySunday() || isFrozen || (igPaused && combinedPaused)) return 0;
    const all = [...combinedLeads, ...instagramLeads];
    return all.filter((l) => {
      const ch = resolvePauseChannel(l);
      if ((ch === 'instagram' && igPaused) || (ch === 'combined' && combinedPaused)) {
        return false;
      }
      if (isLeadOutOfAutomatedSequence(l) || isLeadSuppressedAcrossChannels(l, all)) {
        return false;
      }
      if (l.channel === 'instagram' && (l.initialSentDate || l.dmSent)) return false;
      if (l.isArchived) return false;
      if (isLeadDismissedToday(l)) return false;

      const resolved = resolveLeadCadenceStep(l, todayStr);

      // 1. Initial outreach due today: Email-only leads dispatch directly on/after scheduled date;
      // social leads require today schedule + previous-day warm-up
      if (resolved.stageNumber === 0) {
        if (!l.scheduledDate) return false;
        if (isEmailOnlyLead(l)) {
          return isDateToday(l.scheduledDate) || isDateOverdue(l.scheduledDate);
        }
        if (isDateToday(l.scheduledDate)) {
          return isLeadWarmedBeforeToday(l, todayStr);
        }
        return false;
      }

      // 2. Follow-ups (Day 4, Day 8, or Day 14 — handles skipped days automatically)
      return resolved.isFollowupDue;
    }).length;
  }, [combinedLeads, instagramLeads, todayStr, isFrozen, igPaused, combinedPaused]);

  const progressCount = useMemo(() => {
    return [...combinedLeads, ...instagramLeads].filter((l) => {
      if (l.isArchived) return false;
      const st = normalizeLegacyLeadStatus(l.leadStatus, l);
      return isProtectedPostReplyStatus(st);
    }).length;
  }, [combinedLeads, instagramLeads]);

  return (
    <div className="min-h-screen bg-[#080c14] text-slate-100 flex flex-col selection:bg-indigo-500/30 selection:text-indigo-200">
      <OfflineIndicator />

      <div className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 lg:p-8 space-y-6">
        {/* Global Top Navigation (Combined Outreach, Instagram, Inbox, Today, Dashboard, Insights, History) */}
        <Header
          activeTab={activeNavTab}
          setActiveTab={setActiveNavTab}
          combinedLeadCount={combinedLeads.length}
          instagramLeadCount={instagramLeads.length}
          inboxCount={inboxCount}
          todayTaskCount={todayTaskCount}
          progressCount={progressCount}
          backstageCount={backstageLeads.length}
          isFrozen={isFrozen}
          onToggleFreeze={handleToggleFreeze}
          igPaused={igPaused}
          igPauseReason={igPauseEntry.reason}
          combinedPaused={combinedPaused}
          combinedPauseReason={combinedPauseEntry.reason}
          onRequestPauseChannel={handleRequestPauseChannel}
          onResumeChannelPause={handleResumeChannelPause}
        />

        {/* Workspace or Overview Views */}
        <main className="transition-all duration-150">
          {activeNavTab === 'combined' && (
            <ChannelWorkspace
              channel="combined"
              leads={combinedLeads}
              onUpdateLeads={handleUpdateCombinedLeads}
              onNavigateToChannel={handleNavigateToChannel}
              onNavigateToBackstage={handleNavigateToBackstage}
              allLeads={allLeadsMap}
              onUpdateInstagramLeads={handleUpdateInstagramLeads}
            />
          )}

          {activeNavTab === 'instagram' && (
            <ChannelWorkspace
              channel="instagram"
              leads={instagramLeads}
              onUpdateLeads={handleUpdateInstagramLeads}
              onNavigateToChannel={handleNavigateToChannel}
              onNavigateToBackstage={handleNavigateToBackstage}
              allLeads={allLeadsMap}
              onUpdateInstagramLeads={handleUpdateInstagramLeads}
            />
          )}

          {activeNavTab === 'inbox' && (
            <LeadInboxView
              onLeadAccepted={(targetChannel, updatedLeads) => {
                if (targetChannel === 'combined' || targetChannel === 'email' || targetChannel === 'facebook') {
                  handleUpdateCombinedLeads(updatedLeads);
                } else if (targetChannel === 'instagram') {
                  handleUpdateInstagramLeads(updatedLeads);
                }
              }}
              onBatchAccepted={(cLeads, igLeads) => {
                handleUpdateCombinedLeads(cLeads);
                handleUpdateInstagramLeads(igLeads);
              }}
              onNavigateToChannel={handleNavigateToChannel}
              channelLeads={allLeadsMap}
            />
          )}

          {activeNavTab === 'today' && (
            <TodaysSchedulePage
              combinedLeads={combinedLeads}
              instagramLeads={instagramLeads}
              onUpdateCombinedLeads={handleUpdateCombinedLeads}
              onUpdateInstagramLeads={handleUpdateInstagramLeads}
              onNavigateToChannel={handleNavigateToChannel}
              onNavigateToBackstage={handleNavigateToBackstage}
              isFrozen={isFrozen}
              onToggleFreeze={handleToggleFreeze}
              igPaused={igPaused}
              igPauseReason={igPauseEntry.reason}
              igPauseStartDate={igPauseEntry.pauseStartDate}
              combinedPaused={combinedPaused}
              combinedPauseReason={combinedPauseEntry.reason}
              combinedPauseStartDate={combinedPauseEntry.pauseStartDate}
              onRequestPauseChannel={handleRequestPauseChannel}
              onResumeChannelPause={handleResumeChannelPause}
            />
          )}

          {activeNavTab === 'progress' && (
            <ProgressPage
              combinedLeads={combinedLeads}
              instagramLeads={instagramLeads}
              onUpdateCombinedLeads={handleUpdateCombinedLeads}
              onUpdateInstagramLeads={handleUpdateInstagramLeads}
            />
          )}

          {activeNavTab === 'dashboard' && (
            <ExecutiveDashboard
              combinedLeads={combinedLeads}
              instagramLeads={instagramLeads}
              onNavigateToChannel={handleNavigateToChannel}
              onNavigateToToday={() => setActiveNavTab('today')}
              onNavigateToBackstage={handleNavigateToBackstage}
              isFrozen={isFrozen}
              onToggleFreeze={handleToggleFreeze}
              igPaused={igPaused}
              igPauseReason={igPauseEntry.reason}
              combinedPaused={combinedPaused}
              combinedPauseReason={combinedPauseEntry.reason}
              onRequestPauseChannel={handleRequestPauseChannel}
              onResumeChannelPause={handleResumeChannelPause}
            />
          )}

          {activeNavTab === 'history' && (
            <HistoryPage
              onNavigateToToday={() => setActiveNavTab('today')}
              combinedLeads={combinedLeads}
              instagramLeads={instagramLeads}
            />
          )}

          {activeNavTab === 'backstage' && (
            <BackstagePage
              backstageLeads={backstageLeads}
              combinedLeads={combinedLeads}
              instagramLeads={instagramLeads}
              onRestored={(updatedCombined, updatedInstagram, remainingBackstage) => {
                setCombinedLeads(updatedCombined);
                setInstagramLeads(updatedInstagram);
                setBackstageLeads(remainingBackstage);
                void Promise.all([
                  hydrateChannelLeadsFromBackup('combined'),
                  hydrateChannelLeadsFromBackup('instagram'),
                ]).then(([hydratedC, hydratedIg]) => {
                  if (hydratedC) setCombinedLeads(hydratedC);
                  if (hydratedIg) setInstagramLeads(hydratedIg);
                });
              }}
              onBackstageUpdated={(remainingBackstage) => {
                setBackstageLeads(remainingBackstage);
              }}
              onNavigateToChannel={(ch) => setActiveNavTab(ch)}
            />
          )}
        </main>
      </div>

      {/* Subtle Bottom Bar */}
      <footer className="border-t border-white/[0.06] bg-slate-950/60 py-4 px-6 text-center text-xs text-slate-500">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-emerald-400" />
            <span>Cadence Engine &amp; Unified Multi-Channel Storage Active</span>
          </div>
          <span className="font-mono text-[11px] text-slate-400">
            Combined Outreach ({combinedLeads.length}) · Instagram ({instagramLeads.length}) · Today's Queue ({todayTaskCount})
          </span>
        </div>
      </footer>
      <GlobalPauseModal
        channel={pauseModalChannel}
        onClose={() => setPauseModalChannel(null)}
        onConfirmPause={handleConfirmChannelPause}
      />
    </div>
  );
}
