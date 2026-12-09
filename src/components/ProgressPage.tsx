import React, { useMemo, useState } from 'react';
import {
  Ban,
  BarChart3,
  Clock,
  ExternalLink,
  FileText,
  Layers,
  MessageSquare,
  Plus,
  RotateCcw,
  Send,
  ShieldAlert,
  TrendingUp,
  Zap,
} from 'lucide-react';
import {
  CadenceLeadStatus,
  ChannelLead,
  MockupPipelineState,
} from '../types';
import { getLocalTodayStr } from '../utils/cadenceEngine';
import {
  ALL_CADENCE_LEAD_STATUSES,
  CADENCE_STATUS_LABELS,
  applyMarkBlockedHostile,
  applyMockupTransition,
  applyReviveLead,
  computeSalesPipelineMetrics,
  getEffectiveMockupState,
  getReplyReminder,
  getReviveEligibility,
  isLeadPermanentlySuppressed,
  isProtectedPostReplyStatus,
  isTerminalLeadStatus,
  normalizeLegacyLeadStatus,
  propagateHostileAcrossStores,
} from '../utils/salesPipeline';
import { exportProgressMarkdown } from '../utils/progressExport';
import {
  BulkReplyLoggerModal,
  ManualTouchModal,
  ReplyLoggerModal,
} from './ReplyLoggerModal';

interface ProgressPageProps {
  combinedLeads: ChannelLead[];
  instagramLeads: ChannelLead[];
  onUpdateCombinedLeads: (updated: ChannelLead[]) => void;
  onUpdateInstagramLeads: (updated: ChannelLead[]) => void;
}

type ProgressSubPage = 'replies' | 'mockups' | 'dashboard' | 'dead_blocked';
type ChannelFilter = 'instagram' | 'combined';
type DeadFilter = 'all' | 'closed_no_reply' | 'rejected' | 'hostile';

const MOCKUP_COLUMNS: {
  id: MockupPipelineState;
  label: string;
}[] = [
  { id: 'requested', label: 'Requested' },
  { id: 'building', label: 'Building' },
  { id: 'delivered', label: 'Delivered' },
  { id: 'responded', label: 'Responded' },
  { id: 'no_response', label: 'No Response' },
];

export const ProgressPage: React.FC<ProgressPageProps> = ({
  combinedLeads,
  instagramLeads,
  onUpdateCombinedLeads,
  onUpdateInstagramLeads,
}) => {
  const todayStr = getLocalTodayStr();
  const [subPage, setSubPage] = useState<ProgressSubPage>('replies');
  const [repliesChannel, setRepliesChannel] = useState<ChannelFilter>('instagram');
  const [deadFilter, setDeadFilter] = useState<DeadFilter>('all');

  const [replyModalLead, setReplyModalLead] = useState<ChannelLead | null>(null);
  const [isAddReplyOpen, setIsAddReplyOpen] = useState(false);
  const [isBulkReplyOpen, setIsBulkReplyOpen] = useState(false);
  const [manualTouchLead, setManualTouchLead] = useState<ChannelLead | null>(null);
  const [selectedMockupAddId, setSelectedMockupAddId] = useState<string>('');
  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null);

  const allLeads = useMemo(
    () => [
      ...instagramLeads.filter((l) => !l.isArchived),
      ...combinedLeads.filter((l) => !l.isArchived),
    ],
    [instagramLeads, combinedLeads]
  );

  const updateSingleLead = (updated: ChannelLead) => {
    if (updated.channel === 'instagram') {
      onUpdateInstagramLeads(
        instagramLeads.map((l) => (l.id === updated.id ? updated : l))
      );
    } else {
      onUpdateCombinedLeads(
        combinedLeads.map((l) => (l.id === updated.id ? updated : l))
      );
    }
  };

  const handleBatchRepliesSave = (updatedByKey: Map<string, ChannelLead>) => {
    let nextIg = instagramLeads;
    let nextCombined = combinedLeads;
    const hostileLeads: ChannelLead[] = [];

    nextIg = instagramLeads.map((l) => {
      const updated = updatedByKey.get(`${l.channel}::${l.id}`);
      if (updated) {
        if (isLeadPermanentlySuppressed(updated)) hostileLeads.push(updated);
        return updated;
      }
      return l;
    });

    nextCombined = combinedLeads.map((l) => {
      const updated = updatedByKey.get(`${l.channel}::${l.id}`);
      if (updated) {
        if (isLeadPermanentlySuppressed(updated)) hostileLeads.push(updated);
        return updated;
      }
      return l;
    });

    onUpdateInstagramLeads(nextIg);
    onUpdateCombinedLeads(nextCombined);
    hostileLeads.forEach((hl) => propagateHostileAcrossStores(hl));

    setFeedbackNotice(`Logged ${updatedByKey.size} historical ${updatedByKey.size === 1 ? 'reply' : 'replies'} and exited automated cadence.`);
  };

  const handleMarkHostile = (lead: ChannelLead) => {
    const blocked = applyMarkBlockedHostile(lead, 'hostile');
    updateSingleLead(blocked);
    propagateHostileAcrossStores(blocked);
    setFeedbackNotice(`🚫 ${lead.id} (${lead.name}) marked hostile & permanently suppressed across both channels.`);
  };

  const handleSaveReply = (updated: ChannelLead) => {
    updateSingleLead(updated);
    if (isLeadPermanentlySuppressed(updated)) {
      propagateHostileAcrossStores(updated);
    }
    setFeedbackNotice(`Saved reply state for ${updated.id} (${updated.name}). Automated sequence permanently stopped.`);
  };

  // =========================================================================
  // SUB-PAGE 1 DATA: REPLIES
  // =========================================================================
  const repliedLeadsByChannel = useMemo(() => {
    const pool = repliesChannel === 'instagram' ? instagramLeads : combinedLeads;
    return pool
      .filter((l) => {
        if (l.isArchived) return false;
        const status = normalizeLegacyLeadStatus(l.leadStatus, l);
        return isProtectedPostReplyStatus(status);
      })
      .sort((a, b) => {
        const remA = getReplyReminder(a, todayStr).daysSinceTouch;
        const remB = getReplyReminder(b, todayStr).daysSinceTouch;
        if (remB !== remA) return remB - remA;
        return (a.numericId ?? 99999) - (b.numericId ?? 99999);
      });
  }, [repliesChannel, instagramLeads, combinedLeads, todayStr]);

  const igReplyCount = useMemo(
    () =>
      instagramLeads.filter(
        (l) => !l.isArchived && isProtectedPostReplyStatus(normalizeLegacyLeadStatus(l.leadStatus, l))
      ).length,
    [instagramLeads]
  );

  const combinedReplyCount = useMemo(
    () =>
      combinedLeads.filter(
        (l) => !l.isArchived && isProtectedPostReplyStatus(normalizeLegacyLeadStatus(l.leadStatus, l))
      ).length,
    [combinedLeads]
  );

  // =========================================================================
  // SUB-PAGE 2 DATA: MOCKUPS
  // =========================================================================
  const mockupLeads = useMemo(() => {
    return allLeads.filter((l) => {
      const status = normalizeLegacyLeadStatus(l.leadStatus, l);
      return (
        status === 'mockup_requested' ||
        status === 'mockup_building' ||
        status === 'mockup_delivered' ||
        status === 'client' ||
        l.outcome === 'mockup_requested' ||
        Boolean(l.mockup_state || l.requested_date || l.delivered_date)
      );
    });
  }, [allLeads]);

  const leadsEligibleForMockupAdd = useMemo(() => {
    const existingSet = new Set(mockupLeads.map((l) => `${l.channel}::${l.id}`));
    return allLeads.filter(
      (l) =>
        !existingSet.has(`${l.channel}::${l.id}`) &&
        !isLeadPermanentlySuppressed(l) &&
        !isTerminalLeadStatus(normalizeLegacyLeadStatus(l.leadStatus, l))
    );
  }, [allLeads, mockupLeads]);

  // =========================================================================
  // SUB-PAGE 3 DATA: DASHBOARD METRICS
  // =========================================================================
  const metrics = useMemo(
    () => computeSalesPipelineMetrics(allLeads, todayStr),
    [allLeads, todayStr]
  );

  // =========================================================================
  // SUB-PAGE 4 DATA: DEAD & BLOCKED
  // =========================================================================
  const deadBlockedLeads = useMemo(() => {
    return allLeads
      .filter((l) => {
        const status = normalizeLegacyLeadStatus(l.leadStatus, l);
        const isTerminal = isTerminalLeadStatus(status) || isLeadPermanentlySuppressed(l);
        if (!isTerminal) return false;
        if (deadFilter === 'all') return true;
        if (deadFilter === 'hostile') return status === 'hostile' || Boolean(l.permanent_suppression);
        return status === deadFilter;
      })
      .sort((a, b) => (a.numericId ?? 99999) - (b.numericId ?? 99999));
  }, [allLeads, deadFilter]);

  const handleReviveLead = (lead: ChannelLead) => {
    const eligibility = getReviveEligibility(lead, todayStr);
    if (!eligibility.allowed) {
      setFeedbackNotice(eligibility.reason || 'Lead cannot be revived yet.');
      return;
    }
    const revived = applyReviveLead(lead, todayStr);
    updateSingleLead(revived);
    setFeedbackNotice(`Revived ${lead.id} (${lead.name}) into a fresh thread scheduled for ${revived.scheduledDate}.`);
  };

  const handleExportMarkdown = () => {
    const { filename, activeCount } = exportProgressMarkdown(
      instagramLeads,
      combinedLeads,
      todayStr
    );
    setFeedbackNotice(
      `Exported complete Sales Pipeline Progress report (${filename}) covering ${activeCount} active leads.`
    );
  };

  return (
    <div className="space-y-6">
      {/* Header & Sub-Navigation */}
      <div className="rounded-2xl border border-white/10 bg-slate-900/70 p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-white font-['Outfit'] tracking-tight">
            📈 Sales Pipeline Progress
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Post-outreach reply management, manual touchpoints, mockup fulfillment, funnel metrics, and suppression rules.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <div className="flex items-center gap-1.5 p-1 bg-slate-950/70 border border-white/10 rounded-xl overflow-x-auto no-scrollbar shrink-0">
            {(
              [
                {
                  id: 'replies',
                  label: `Replies (${igReplyCount + combinedReplyCount})`,
                  icon: <MessageSquare className="w-3.5 h-3.5" />,
                },
                {
                  id: 'mockups',
                  label: `Mockups (${mockupLeads.length})`,
                  icon: <Layers className="w-3.5 h-3.5" />,
                },
                {
                  id: 'dashboard',
                  label: 'Dashboard',
                  icon: <BarChart3 className="w-3.5 h-3.5" />,
                },
                {
                  id: 'dead_blocked',
                  label: `Dead & Blocked (${
                    metrics.statusCounts.closed_no_reply +
                    metrics.statusCounts.rejected +
                    metrics.statusCounts.hostile
                  })`,
                  icon: <ShieldAlert className="w-3.5 h-3.5" />,
                },
              ] as { id: ProgressSubPage; label: string; icon: React.ReactNode }[]
            ).map((tab) => {
              const active = subPage === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSubPage(tab.id)}
                  className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition cursor-pointer tabular-nums ${
                    active
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-white hover:bg-white/5'
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={handleExportMarkdown}
            title="Export complete Sales Pipeline Progress report as Markdown (.md)"
            className="px-3.5 py-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-200 hover:text-white text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0"
          >
            <FileText className="w-3.5 h-3.5 text-emerald-400" />
            <span>Export MD</span>
          </button>
        </div>
      </div>

      {feedbackNotice && (
        <div className="rounded-xl border border-indigo-500/30 bg-indigo-950/40 px-4 py-2.5 text-xs text-indigo-100 flex items-center justify-between gap-3">
          <span>{feedbackNotice}</span>
          <button
            type="button"
            onClick={() => setFeedbackNotice(null)}
            className="text-indigo-300 hover:text-white text-xs font-semibold cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* =================================================================== */}
      {/* SUB-PAGE 1: REPLIES                                                 */}
      {/* =================================================================== */}
      {subPage === 'replies' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            {/* Instagram / Combined Channel Toggle */}
            <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-900 border border-white/10 self-start">
              <button
                type="button"
                onClick={() => setRepliesChannel('instagram')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition cursor-pointer tabular-nums ${
                  repliesChannel === 'instagram'
                    ? 'bg-slate-800 text-white border border-white/15'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Instagram ({igReplyCount})
              </button>
              <button
                type="button"
                onClick={() => setRepliesChannel('combined')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition cursor-pointer tabular-nums ${
                  repliesChannel === 'combined'
                    ? 'bg-slate-800 text-white border border-white/15'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Combined ({combinedReplyCount})
              </button>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => setIsAddReplyOpen(true)}
                className="px-3.5 py-2 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-200 transition cursor-pointer flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Log Single Reply</span>
              </button>
              <button
                type="button"
                onClick={() => setIsBulkReplyOpen(true)}
                className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition cursor-pointer flex items-center gap-1.5"
              >
                <Zap className="w-3.5 h-3.5" />
                <span>Bulk Reply Logger</span>
              </button>
            </div>
          </div>

          {repliedLeadsByChannel.length === 0 ? (
            <div className="rounded-2xl border border-white/10 bg-slate-900/50 p-10 text-center space-y-2">
              <p className="text-sm font-semibold text-slate-200">
                No replied leads in {repliesChannel === 'instagram' ? 'Instagram' : 'Combined'} yet
              </p>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                Log a single reply or use the Bulk Reply Logger to bring historical conversations into manual follow-up tracking.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3">
              {repliedLeadsByChannel.map((lead) => {
                const status = normalizeLegacyLeadStatus(lead.leadStatus, lead);
                const reminder = getReplyReminder(lead, todayStr);
                const touches = Array.isArray(lead.manual_touches) ? lead.manual_touches : [];
                const latestTouch = touches.length > 0 ? touches[touches.length - 1] : null;
                const needsAttention = reminder.daysSinceTouch >= 3;

                return (
                  <div
                    key={`${lead.channel}-${lead.id}`}
                    className="rounded-2xl border border-white/10 bg-slate-900/60 p-4 sm:p-5 space-y-3"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-xs font-semibold text-indigo-300">
                            {lead.id}
                          </span>
                          <h3 className="text-base font-bold text-white font-['Outfit']">
                            {lead.name}
                          </h3>
                          <span className="text-xs text-slate-400">
                            · {CADENCE_STATUS_LABELS[status]}
                          </span>
                          {lead.outcome && (
                            <span className="text-xs text-slate-400">
                              · Outcome: <strong className="text-slate-200 font-medium">{lead.outcome}</strong>
                            </span>
                          )}
                          {lead.comment_engaged_before_dm && (
                            <span className="text-xs text-emerald-300">
                              · Comment engaged before DM
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-3 flex-wrap text-xs text-slate-400 font-mono tabular-nums">
                          <span>Last Touch: {reminder.lastTouchDate || '—'}</span>
                          <span>·</span>
                          <span>Replied: {lead.reply_date || '—'}</span>
                          <span>·</span>
                          <span>Manual Touches: {touches.length}</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 flex-wrap shrink-0">
                        <select
                          value={status}
                          onChange={(e) => {
                            const nextStatus = e.target.value as CadenceLeadStatus;
                            if (nextStatus === 'hostile') {
                              handleMarkHostile(lead);
                              return;
                            }
                            updateSingleLead({
                              ...lead,
                              leadStatus: nextStatus,
                              ...(nextStatus === 'mockup_requested'
                                ? {
                                    mockup_state: lead.mockup_state || 'requested',
                                    requested_date: lead.requested_date || todayStr,
                                  }
                                : {}),
                              ...(nextStatus === 'mockup_building'
                                ? {
                                    mockup_state: 'building',
                                    built_date: lead.built_date || todayStr,
                                  }
                                : {}),
                              ...(nextStatus === 'mockup_delivered'
                                ? {
                                    mockup_state: 'delivered',
                                    delivered_date: lead.delivered_date || todayStr,
                                  }
                                : {}),
                            });
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-white/10 text-xs text-slate-200 focus:outline-none focus:border-indigo-500"
                          aria-label={`Pipeline status for ${lead.name}`}
                        >
                          <option value="replied">Replied</option>
                          <option value="mockup_requested">Mockup Requested</option>
                          <option value="mockup_building">Mockup Building</option>
                          <option value="mockup_delivered">Mockup Delivered</option>
                          <option value="client">Client (Won)</option>
                          <option value="rejected">Rejected</option>
                          <option value="hostile">Hostile (Block)</option>
                        </select>

                        <button
                          type="button"
                          onClick={() => setManualTouchLead(lead)}
                          className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition cursor-pointer flex items-center gap-1.5"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>Log Manual Touch</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setReplyModalLead(lead)}
                          className="px-3 py-1.5 rounded-lg border border-white/10 bg-white/5 hover:bg-white/10 text-slate-200 text-xs font-semibold transition cursor-pointer"
                        >
                          Edit Reply
                        </button>

                        <button
                          type="button"
                          onClick={() => handleMarkHostile(lead)}
                          className="px-3 py-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-xs font-semibold transition cursor-pointer"
                          title="Mark hostile & permanently block across both channels"
                        >
                          🚫 Mark Blocked
                        </button>
                      </div>
                    </div>

                    {/* Manual Follow-Up Reminder (never auto-sends) */}
                    <div
                      className={`rounded-xl border px-3.5 py-2 text-xs flex items-center justify-between gap-3 ${
                        needsAttention
                          ? 'border-amber-500/35 bg-amber-950/25 text-amber-200'
                          : 'border-white/10 bg-slate-950/60 text-slate-300'
                      }`}
                    >
                      <span className="flex items-center gap-2 font-medium">
                        <Clock className="w-3.5 h-3.5 shrink-0 opacity-80" />
                        <span>{reminder.message}</span>
                      </span>
                      <span className="font-mono text-[11px] text-slate-400">
                        Manual only · Auto-sequence stopped
                      </span>
                    </div>

                    {(lead.reply_text || latestTouch || lead.mockup_url) && (
                      <div className="text-xs text-slate-300 space-y-1 pt-1">
                        {lead.reply_text && (
                          <p className="text-slate-300">
                            <span className="text-slate-500 mr-1.5">Reply:</span>
                            "{lead.reply_text}"
                          </p>
                        )}
                        {latestTouch && (
                          <p className="text-slate-400">
                            <span className="text-slate-500 mr-1.5">Latest Touch ({latestTouch.date}):</span>
                            {latestTouch.message_text}
                          </p>
                        )}
                        {lead.mockup_url && (
                          <p className="flex items-center gap-1.5 text-indigo-300 font-mono">
                            <span className="text-slate-500 font-sans">Mockup:</span>
                            <a
                              href={lead.mockup_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="hover:underline inline-flex items-center gap-1"
                            >
                              <span>{lead.mockup_url}</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* SUB-PAGE 2: MOCKUPS KANBAN                                          */}
      {/* =================================================================== */}
      {subPage === 'mockups' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs text-slate-400">
              Track requested → building → delivered → responded / no_response without automated sends.
            </p>
            {leadsEligibleForMockupAdd.length > 0 && (
              <div className="flex items-center gap-2">
                <select
                  value={selectedMockupAddId}
                  onChange={(e) => setSelectedMockupAddId(e.target.value)}
                  className="px-3 py-1.5 rounded-lg bg-slate-900 border border-white/10 text-xs text-slate-200 max-w-xs focus:outline-none focus:border-indigo-500"
                >
                  <option value="">-- Add Lead to Mockups --</option>
                  {leadsEligibleForMockupAdd.map((l) => (
                    <option key={`${l.channel}::${l.id}`} value={`${l.channel}::${l.id}`}>
                      {l.id} · {l.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!selectedMockupAddId}
                  onClick={() => {
                    const target = leadsEligibleForMockupAdd.find(
                      (l) => `${l.channel}::${l.id}` === selectedMockupAddId
                    );
                    if (!target) return;
                    const moved = applyMockupTransition(
                      {
                        ...target,
                        cadenceStatus: 'completed',
                        isCompleted: true,
                      },
                      'requested',
                      todayStr
                    );
                    updateSingleLead(moved);
                    setSelectedMockupAddId('');
                    setFeedbackNotice(`Added ${target.id} (${target.name}) to Mockup Requested.`);
                  }}
                  className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-xs font-semibold transition cursor-pointer"
                >
                  Add
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3.5 items-start">
            {MOCKUP_COLUMNS.map((col, colIdx) => {
              const columnLeads = mockupLeads.filter(
                (l) => getEffectiveMockupState(l) === col.id
              );

              return (
                <div
                  key={col.id}
                  className="rounded-2xl border border-white/10 bg-slate-900/50 p-3.5 space-y-3 min-h-[260px]"
                >
                  <div className="flex items-center justify-between pb-2 border-b border-white/10">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                      {col.label}
                    </h3>
                    <span className="font-mono text-xs text-slate-400 tabular-nums">
                      {columnLeads.length}
                    </span>
                  </div>

                  {columnLeads.length === 0 ? (
                    <p className="text-xs text-slate-500 py-6 text-center">
                      No mockups in {col.label.toLowerCase()}
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {columnLeads.map((lead) => (
                        <div
                          key={`${lead.channel}-${lead.id}`}
                          className="rounded-xl border border-white/10 bg-slate-950/70 p-3 space-y-2.5 text-xs"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <span className="font-mono text-[11px] text-indigo-300 block">
                                {lead.id} · {lead.channel === 'instagram' ? 'IG' : 'Combined'}
                              </span>
                              <h4 className="font-bold text-white text-sm font-['Outfit']">
                                {lead.name}
                              </h4>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleMarkHostile(lead)}
                              className="text-slate-500 hover:text-rose-400 text-[11px] cursor-pointer"
                              title="🚫 Mark Blocked (hostile)"
                            >
                              🚫
                            </button>
                          </div>

                          <div className="space-y-1.5">
                            <label className="block">
                              <span className="text-[10px] text-slate-400 font-mono">mockup_url</span>
                              <div className="flex items-center gap-1 mt-0.5">
                                <input
                                  type="url"
                                  value={lead.mockup_url || ''}
                                  onChange={(e) =>
                                    updateSingleLead({
                                      ...lead,
                                      mockup_url: e.target.value,
                                      mockupUrl: e.target.value,
                                      mockupLink: e.target.value,
                                    })
                                  }
                                  placeholder="https://..."
                                  className="w-full px-2 py-1 rounded bg-slate-900 border border-white/10 text-[11px] font-mono text-slate-100 focus:outline-none focus:border-indigo-500"
                                />
                                {lead.mockup_url && (
                                  <a
                                    href={lead.mockup_url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="p-1 text-indigo-400 hover:text-white shrink-0"
                                    title="Open mockup URL"
                                  >
                                    <ExternalLink className="w-3.5 h-3.5" />
                                  </a>
                                )}
                              </div>
                            </label>

                            <div className="grid grid-cols-1 gap-1.5">
                              <label className="flex items-center justify-between gap-2">
                                <span className="text-[10px] text-slate-400 font-mono">Requested</span>
                                <input
                                  type="date"
                                  value={lead.requested_date || ''}
                                  onChange={(e) =>
                                    updateSingleLead({ ...lead, requested_date: e.target.value || undefined })
                                  }
                                  className="px-1.5 py-0.5 rounded bg-slate-900 border border-white/10 text-[11px] font-mono text-slate-200"
                                />
                              </label>
                              <label className="flex items-center justify-between gap-2">
                                <span className="text-[10px] text-slate-400 font-mono">Built</span>
                                <input
                                  type="date"
                                  value={lead.built_date || ''}
                                  onChange={(e) =>
                                    updateSingleLead({ ...lead, built_date: e.target.value || undefined })
                                  }
                                  className="px-1.5 py-0.5 rounded bg-slate-900 border border-white/10 text-[11px] font-mono text-slate-200"
                                />
                              </label>
                              <label className="flex items-center justify-between gap-2">
                                <span className="text-[10px] text-slate-400 font-mono">Delivered</span>
                                <input
                                  type="date"
                                  value={lead.delivered_date || ''}
                                  onChange={(e) =>
                                    updateSingleLead({ ...lead, delivered_date: e.target.value || undefined })
                                  }
                                  className="px-1.5 py-0.5 rounded bg-slate-900 border border-white/10 text-[11px] font-mono text-slate-200"
                                />
                              </label>
                            </div>

                            <label className="flex items-center gap-2 pt-1 text-[11px] text-slate-300 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={Boolean(lead.response_received)}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  updateSingleLead({
                                    ...lead,
                                    response_received: checked,
                                    mockup_state: checked ? 'responded' : 'no_response',
                                  });
                                }}
                                className="rounded border-slate-600 bg-slate-900 text-indigo-500"
                              />
                              <span>Response Received</span>
                            </label>
                          </div>

                          <div className="flex items-center justify-between gap-1.5 pt-2 border-t border-white/10 flex-wrap">
                            <div className="flex items-center gap-1">
                              {colIdx > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateSingleLead(
                                      applyMockupTransition(
                                        lead,
                                        MOCKUP_COLUMNS[colIdx - 1].id,
                                        todayStr
                                      )
                                    )
                                  }
                                  className="px-2 py-1 rounded bg-white/5 hover:bg-white/10 text-[11px] text-slate-300 cursor-pointer"
                                >
                                  ← {MOCKUP_COLUMNS[colIdx - 1].label}
                                </button>
                              )}
                              {colIdx < MOCKUP_COLUMNS.length - 1 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateSingleLead(
                                      applyMockupTransition(
                                        lead,
                                        MOCKUP_COLUMNS[colIdx + 1].id,
                                        todayStr
                                      )
                                    )
                                  }
                                  className="px-2 py-1 rounded bg-indigo-600/25 hover:bg-indigo-600/40 text-[11px] font-semibold text-indigo-200 cursor-pointer"
                                >
                                  {MOCKUP_COLUMNS[colIdx + 1].label} →
                                </button>
                              )}
                            </div>

                            {lead.leadStatus !== 'client' && (
                              <button
                                type="button"
                                onClick={() =>
                                  updateSingleLead({
                                    ...lead,
                                    leadStatus: 'client',
                                    response_received: true,
                                    mockup_state: 'responded',
                                  })
                                }
                                className="px-2 py-1 rounded bg-emerald-600/20 hover:bg-emerald-600/35 text-[11px] font-semibold text-emerald-300 cursor-pointer"
                              >
                                Won (Client)
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* SUB-PAGE 3: DASHBOARD (3 ROWS)                                      */}
      {/* =================================================================== */}
      {subPage === 'dashboard' && (
        <div className="space-y-6">
          {/* Row 1: Counts per Status */}
          <div className="space-y-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
              Row 1 · Counts Per Lead Status ({metrics.totalLeads} active leads)
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              {ALL_CADENCE_LEAD_STATUSES.map((status) => (
                <div
                  key={status}
                  className="rounded-xl border border-white/10 bg-slate-900/60 p-3.5 space-y-1"
                >
                  <span className="text-[11px] text-slate-400 block truncate">
                    {CADENCE_STATUS_LABELS[status]}
                  </span>
                  <span className="text-2xl font-bold text-white font-mono tabular-nums block">
                    {metrics.statusCounts[status]}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Row 2: Conversion Rates */}
          <div className="space-y-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
              Row 2 · Pipeline Conversion Rates
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
              <div className="rounded-xl border border-white/10 bg-slate-900/60 p-4 space-y-1">
                <span className="text-xs text-slate-400">Reply Rate</span>
                <div className="text-2xl font-bold text-white font-mono tabular-nums">
                  {metrics.replyRate}%
                </div>
                <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                  {metrics.repliedCount} replied / {metrics.contactedPoolCount} contacted
                </p>
              </div>

              <div className="rounded-xl border border-white/10 bg-slate-900/60 p-4 space-y-1">
                <span className="text-xs text-slate-400">Mockup-Request Rate</span>
                <div className="text-2xl font-bold text-white font-mono tabular-nums">
                  {metrics.mockupRequestRate}%
                </div>
                <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                  {metrics.mockupRequestedCount} requested / {metrics.repliedCount || metrics.contactedPoolCount} replies
                </p>
              </div>

              <div className="rounded-xl border border-white/10 bg-slate-900/60 p-4 space-y-1">
                <span className="text-xs text-slate-400">Delivery Rate</span>
                <div className="text-2xl font-bold text-white font-mono tabular-nums">
                  {metrics.deliveryRate}%
                </div>
                <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                  {metrics.mockupDeliveredCount} delivered / {metrics.mockupRequestedCount} requested
                </p>
              </div>

              <div className="rounded-xl border border-white/10 bg-slate-900/60 p-4 space-y-1">
                <span className="text-xs text-slate-400">Close Rate</span>
                <div className="text-2xl font-bold text-emerald-300 font-mono tabular-nums">
                  {metrics.closeRate}%
                </div>
                <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                  {metrics.clientCount} clients / {metrics.contactedPoolCount} contacted
                </p>
              </div>
            </div>
          </div>

          {/* Row 3: Median Days Metrics + D8 Proof Guard Readiness */}
          <div className="space-y-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
              Row 3 · Median Velocity (Days) &amp; Proof Guard Readiness
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
              <div className="rounded-xl border border-white/10 bg-slate-900/60 p-4 space-y-1">
                <span className="text-xs text-slate-400">D0 → Reply</span>
                <div className="text-2xl font-bold text-white font-mono tabular-nums">
                  {metrics.medianDaysInitialToReply !== null
                    ? `${metrics.medianDaysInitialToReply}d`
                    : '—'}
                </div>
                <p className="text-[11px] text-slate-500">Median calendar days</p>
              </div>

              <div className="rounded-xl border border-white/10 bg-slate-900/60 p-4 space-y-1">
                <span className="text-xs text-slate-400">Reply → Requested</span>
                <div className="text-2xl font-bold text-white font-mono tabular-nums">
                  {metrics.medianDaysReplyToMockupRequest !== null
                    ? `${metrics.medianDaysReplyToMockupRequest}d`
                    : '—'}
                </div>
                <p className="text-[11px] text-slate-500">Median calendar days</p>
              </div>

              <div className="rounded-xl border border-white/10 bg-slate-900/60 p-4 space-y-1">
                <span className="text-xs text-slate-400">Requested → Delivered</span>
                <div className="text-2xl font-bold text-white font-mono tabular-nums">
                  {metrics.medianDaysRequestToDelivery !== null
                    ? `${metrics.medianDaysRequestToDelivery}d`
                    : '—'}
                </div>
                <p className="text-[11px] text-slate-500">Median calendar days</p>
              </div>

              <div className="rounded-xl border border-white/10 bg-slate-900/60 p-4 space-y-1">
                <span className="text-xs text-slate-400">Delivered → Response</span>
                <div className="text-2xl font-bold text-white font-mono tabular-nums">
                  {metrics.medianDaysDeliveryToResponse !== null
                    ? `${metrics.medianDaysDeliveryToResponse}d`
                    : '—'}
                </div>
                <p className="text-[11px] text-slate-500">Median calendar days</p>
              </div>

              <div className="rounded-xl border border-amber-500/35 bg-amber-950/20 p-4 space-y-1">
                <span className="text-xs font-semibold text-amber-300">D8 Stale Proof</span>
                <div className="text-2xl font-bold text-white font-mono tabular-nums">
                  {metrics.staleOrMissingProofD8Count}
                </div>
                <p className="text-[11px] text-amber-200/80 font-mono tabular-nums">
                  Contacted leads needing fresh ≤7d D8 proof
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* SUB-PAGE 4: DEAD & BLOCKED                                          */}
      {/* =================================================================== */}
      {subPage === 'dead_blocked' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-900 border border-white/10 self-start">
              {(
                [
                  { id: 'all', label: 'All Terminal' },
                  { id: 'closed_no_reply', label: 'Closed (No Reply)' },
                  { id: 'rejected', label: 'Rejected' },
                  { id: 'hostile', label: 'Hostile / Blocked' },
                ] as { id: DeadFilter; label: string }[]
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setDeadFilter(f.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition cursor-pointer ${
                    deadFilter === f.id
                      ? 'bg-slate-800 text-white border border-white/15'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <p className="text-xs text-slate-400">
              `hostile` cannot be revived and blocks both channels. `closed_no_reply` requires ≥ 60 days before starting a new thread.
            </p>
          </div>

          {deadBlockedLeads.length === 0 ? (
            <div className="rounded-2xl border border-white/10 bg-slate-900/50 p-10 text-center space-y-1.5">
              <p className="text-sm font-semibold text-slate-200">No dead or blocked leads in this view</p>
              <p className="text-xs text-slate-400">
                Leads marked hostile, rejected, or closed after Day 14 appear here.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {deadBlockedLeads.map((lead) => {
                const status = normalizeLegacyLeadStatus(lead.leadStatus, lead);
                const isHostile = isLeadPermanentlySuppressed(lead);
                const eligibility = getReviveEligibility(lead, todayStr);

                return (
                  <div
                    key={`${lead.channel}-${lead.id}`}
                    className="rounded-2xl border border-white/10 bg-slate-900/60 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-xs font-semibold text-slate-300">
                          {lead.id}
                        </span>
                        <h4 className="text-sm font-bold text-white font-['Outfit']">
                          {lead.name}
                        </h4>
                        <span
                          className={`text-xs font-semibold ${
                            isHostile
                              ? 'text-rose-300'
                              : status === 'rejected'
                              ? 'text-amber-300'
                              : 'text-slate-400'
                          }`}
                        >
                          · {CADENCE_STATUS_LABELS[status]}
                        </span>
                        {isHostile && (
                          <span className="text-xs text-rose-300 font-mono">
                            · permanent_suppression = true (Both Channels)
                          </span>
                        )}
                      </div>

                      <div className="text-xs text-slate-400 flex items-center gap-3 flex-wrap">
                        {lead.rejection_reason && (
                          <span>Reason: <strong className="text-slate-200 font-medium">{lead.rejection_reason}</strong></span>
                        )}
                        {lead.initialSentDate && (
                          <span className="font-mono tabular-nums">D0: {lead.initialSentDate}</span>
                        )}
                        {!isHostile && eligibility.reason && (
                          <span className="text-slate-400">{eligibility.reason}</span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {isHostile ? (
                        <button
                          type="button"
                          disabled
                          className="px-3.5 py-2 rounded-xl border border-rose-500/25 bg-rose-950/30 text-rose-300/70 text-xs font-semibold cursor-not-allowed flex items-center gap-1.5"
                          title="Hostile suppression cannot be cleared"
                        >
                          <Ban className="w-3.5 h-3.5" />
                          <span>Blocked (Cannot Revive)</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={!eligibility.allowed}
                          onClick={() => handleReviveLead(lead)}
                          className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition ${
                            eligibility.allowed
                              ? 'bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer'
                              : 'bg-slate-800 border border-white/10 text-slate-400 cursor-not-allowed'
                          }`}
                          title={eligibility.reason || 'Revive as a new thread'}
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>
                            {eligibility.allowed
                              ? 'Revive (New Thread)'
                              : eligibility.daysRemaining !== undefined
                              ? `Revive in ${eligibility.daysRemaining}d`
                              : 'Revive Locked'}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Modals */}
      <ReplyLoggerModal
        isOpen={Boolean(replyModalLead) || isAddReplyOpen}
        lead={replyModalLead}
        availableLeads={allLeads.filter((l) => !isLeadPermanentlySuppressed(l))}
        onClose={() => {
          setReplyModalLead(null);
          setIsAddReplyOpen(false);
        }}
        onSave={handleSaveReply}
      />

      <ManualTouchModal
        isOpen={Boolean(manualTouchLead)}
        lead={manualTouchLead}
        onClose={() => setManualTouchLead(null)}
        onSave={(updated) => {
          updateSingleLead(updated);
          setFeedbackNotice(`Logged manual touch for ${updated.id} (${updated.name}). Reminder timer reset.`);
        }}
      />

      <BulkReplyLoggerModal
        isOpen={isBulkReplyOpen}
        allLeads={allLeads}
        onClose={() => setIsBulkReplyOpen(false)}
        onApplyBatch={handleBatchRepliesSave}
      />
    </div>
  );
};
