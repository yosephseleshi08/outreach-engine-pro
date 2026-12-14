import React, { useState, useEffect, useMemo } from 'react';
import {
  Mail,
  Instagram,
  Facebook,
  Users,
  MessageSquare,
  Calendar,
  Clock,
  Layers,
  Flame,
  FileText,
} from 'lucide-react';
import { ChannelLead, MultiChannelType, MultiChannelSubTab } from '../../types';
import { LeadsSubPage } from './LeadsSubPage';
import { DmSubPage } from './DmSubPage';
import { ScheduleSubPage } from './ScheduleSubPage';
import { FollowupScheduleSubPage } from './FollowupScheduleSubPage';
import { MockupSubPage } from './MockupSubPage';
import { LeadMarkdownExportModal } from './LeadMarkdownExportModal';
import { getChannelLabel } from '../../utils/channelStorage';
import { getLeadEvidenceCount } from '../../utils/evidenceStorage';
import { getLocalTodayStr, getLocalTomorrowStr, toCleanDateStr, resolveLeadCadenceStep } from '../../utils/cadenceEngine';
import { isLeadOutOfAutomatedSequence, isLeadSuppressedAcrossChannels } from '../../utils/salesPipeline';

interface ChannelWorkspaceProps {
  channel: MultiChannelType;
  leads: ChannelLead[];
  onUpdateLeads: (leads: ChannelLead[]) => void;
  onNavigateToChannel?: (channel: MultiChannelType) => void;
  onNavigateToBackstage?: () => void;
  allLeads?: {
    combined?: ChannelLead[];
    instagram?: ChannelLead[];
    facebook?: ChannelLead[];
    email?: ChannelLead[];
  };
  onUpdateEmailLeads?: (leads: ChannelLead[]) => void;
  onUpdateInstagramLeads?: (leads: ChannelLead[]) => void;
  onUpdateFacebookLeads?: (leads: ChannelLead[]) => void;
}

export function ChannelWorkspace({
  channel,
  leads,
  onUpdateLeads,
  onNavigateToChannel,
  onNavigateToBackstage,
  allLeads,
  onUpdateEmailLeads,
  onUpdateInstagramLeads,
  onUpdateFacebookLeads,
}: ChannelWorkspaceProps) {
  const [activeSubTab, setActiveSubTab] = useState<MultiChannelSubTab>('leads');
  const [focusedLeadId, setFocusedLeadId] = useState<string | null>(null);
  const [isLeadMdModalOpen, setIsLeadMdModalOpen] = useState(false);
  const [initialMdSelectedIds, setInitialMdSelectedIds] = useState<string[]>([]);

  useEffect(() => {
    setFocusedLeadId(null);
    setIsLeadMdModalOpen(false);
    setInitialMdSelectedIds([]);
  }, [channel]);

  const handleOpenLeadMdModal = (preselectedIds: string[] = []) => {
    setInitialMdSelectedIds(preselectedIds);
    setIsLeadMdModalOpen(true);
  };

  const getChannelIcon = () => {
    switch (channel) {
      case 'combined':
        return <Layers className="w-5 h-5 text-indigo-400" />;
      case 'email':
        return <Mail className="w-5 h-5 text-indigo-400" />;
      case 'instagram':
        return <Instagram className="w-5 h-5 text-pink-400" />;
      case 'facebook':
        return <Facebook className="w-5 h-5 text-sky-400" />;
    }
  };

  const getChannelTheme = () => {
    switch (channel) {
      case 'combined':
        return {
          gradient: 'from-indigo-500/20 via-sky-500/10 to-transparent',
          border: 'border-indigo-500/30',
          badge: 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20',
          activeTab: 'bg-gradient-to-r from-indigo-600 to-sky-600 text-white shadow-indigo-600/30',
        };
      case 'email':
        return {
          gradient: 'from-indigo-500/20 via-indigo-500/5 to-transparent',
          border: 'border-indigo-500/30',
          badge: 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20',
          activeTab: 'bg-indigo-600 text-white shadow-indigo-600/30',
        };
      case 'instagram':
        return {
          gradient: 'from-pink-500/20 via-pink-500/5 to-transparent',
          border: 'border-pink-500/30',
          badge: 'bg-pink-500/10 text-pink-300 border-pink-500/20',
          activeTab: 'bg-pink-600 text-white shadow-pink-600/30',
        };
      case 'facebook':
        return {
          gradient: 'from-sky-500/20 via-sky-500/5 to-transparent',
          border: 'border-sky-500/30',
          badge: 'bg-sky-500/10 text-sky-300 border-sky-500/20',
          activeTab: 'bg-sky-600 text-white shadow-sky-600/30',
        };
    }
  };

  const theme = useMemo(() => getChannelTheme(), [channel]);
  const todayStr = getLocalTodayStr();

  const { urgentCount, scheduledCount, evidenceCount, dmsReadyCount } = useMemo(() => {
    let urgent = 0;
    let scheduled = 0;
    let evidence = 0;
    let dmsReady = 0;

    for (let i = 0; i < leads.length; i++) {
      const l = leads[i];
      if (l.customPitch) dmsReady++;
      if (l.scheduledDate || l.initialSentDate) scheduled++;
      if (getLeadEvidenceCount(l) > 0) evidence++;

      if (!isLeadOutOfAutomatedSequence(l) && !isLeadSuppressedAcrossChannels(l)) {
        const resolved = resolveLeadCadenceStep(l, todayStr);
        if (resolved.stageNumber === 0) {
          if (l.scheduledDate && l.scheduledDate <= todayStr) urgent++;
        } else if (resolved.isFollowupDue) {
          urgent++;
        }
      }
    }

    return {
      urgentCount: urgent,
      scheduledCount: scheduled,
      evidenceCount: evidence,
      dmsReadyCount: dmsReady,
    };
  }, [leads, todayStr]);

  const subTabs: { id: MultiChannelSubTab; label: string; icon: React.ReactNode; badge?: number }[] = useMemo(
    () => [
      {
        id: 'leads',
        label: 'Leads',
        icon: <Users className="w-4 h-4" />,
        badge: leads.length,
      },
      {
        id: 'schedule',
        label: 'Schedule',
        icon: <Calendar className="w-4 h-4" />,
        badge: scheduledCount,
      },
      {
        id: 'mockup',
        label: '📸 Evidence',
        icon: null,
        badge: evidenceCount,
      },
    ],
    [leads.length, scheduledCount, evidenceCount]
  );

  return (
    <div className="space-y-6">
      {/* Channel Header Banner */}
      <div
        className={`rounded-2xl border ${theme.border} bg-gradient-to-r ${theme.gradient} p-5 backdrop-blur-md flex flex-col sm:flex-row sm:items-center justify-between gap-4`}
      >
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-slate-900 border border-white/10 flex items-center justify-center shadow-lg">
            {getChannelIcon()}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-black text-white font-['Outfit']">
                {getChannelLabel(channel)} Workspace
              </h1>
              <span className={`text-[11px] font-bold px-2 py-0.5 rounded border ${theme.badge}`}>
                {channel === 'combined'
                  ? 'Unified Pipeline · 4 Daily Quota'
                  : channel === 'instagram'
                  ? 'Single D0 Touch · 6 Daily Quota'
                  : 'Independent Store'}
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              {channel === 'combined'
                ? 'Unified outreach pipeline for Email & Facebook prospects. Daily Quota: 4 touchpoints (4-step cadence).'
                : channel === 'instagram'
                ? 'Single-touch Day 0 Instagram DM pipeline (no D4/D8/D14 follow-ups). Daily Quota: 6 DMs.'
                : `Strictly isolated data pipeline for ${getChannelLabel(channel)} outreach and client acquisition.`}
            </p>
          </div>
        </div>

        {/* Top Right: Export Lead MD Button + Quick Stats Strip */}
        <div className="flex flex-wrap items-center gap-3 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => handleOpenLeadMdModal([])}
            disabled={leads.length === 0}
            title={
              channel === 'instagram'
                ? 'Choose 1, multiple, or all leads and export their Prompt & Day 0 DM (.md)'
                : 'Choose 1, multiple, or all leads and export their Prompt & Day 0, 4, 8, 14 sequence (.md)'
            }
            className="px-3.5 py-2.5 rounded-xl border border-emerald-500/35 bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-40 disabled:cursor-not-allowed text-emerald-200 hover:text-white text-xs font-bold flex items-center gap-2 transition cursor-pointer shadow-lg shadow-emerald-950/30 active:scale-95 whitespace-nowrap"
          >
            <FileText className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>Export MD</span>
          </button>

          <div className="flex items-center gap-4 text-xs font-mono text-slate-300 bg-slate-950/40 px-4 py-2 rounded-xl border border-white/5">
            <div>
              <span className="text-slate-500 block text-[10px] uppercase font-sans">Total</span>
              <strong className="text-slate-100 tabular-nums">{leads.length}</strong>
            </div>
            <div className="w-px h-6 bg-white/10" />
            <div>
              <span className="text-slate-500 block text-[10px] uppercase font-sans">DMs Ready</span>
              <strong className="text-indigo-300 tabular-nums">{dmsReadyCount}</strong>
            </div>
            <div className="w-px h-6 bg-white/10" />
            <div>
              <span className="text-slate-500 block text-[10px] uppercase font-sans">Scheduled</span>
              <strong className="text-slate-100 tabular-nums">{scheduledCount}</strong>
            </div>
          </div>
        </div>
      </div>

      {/* Internal Sub-Navigation Tabs (The 5 Sub-Pages) */}
      <div className="flex items-center gap-1.5 p-1 bg-slate-900/90 border border-white/10 rounded-2xl overflow-x-auto no-scrollbar shadow-inner">
        {subTabs.map((tab) => {
          const isActive = activeSubTab === tab.id;
          const isUrgentBadge = tab.id === 'followup' && urgentCount > 0;

          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setFocusedLeadId(null);
                setActiveSubTab(tab.id);
              }}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                isActive
                  ? `${theme.activeTab} shadow-lg`
                  : 'text-slate-400 hover:text-white hover:bg-white/5'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
              {typeof tab.badge !== 'undefined' && (
                <span
                  className={`text-[10px] font-mono font-bold px-1.5 py-0.2 rounded-full ${
                    isUrgentBadge
                      ? 'bg-rose-500 text-white animate-pulse'
                      : isActive
                      ? 'bg-white/20 text-white'
                      : 'bg-white/5 text-slate-400'
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Active Sub-Page Content */}
      <div className="transition-opacity duration-150">
        {activeSubTab === 'leads' && (
          <LeadsSubPage
            channel={channel}
            leads={leads}
            onUpdateLeads={onUpdateLeads}
            onNavigateToChannel={onNavigateToChannel}
            onNavigateToBackstage={onNavigateToBackstage}
            focusedLeadId={focusedLeadId}
            onClearFocusedLead={() => setFocusedLeadId(null)}
            onOpenExportLeadMd={handleOpenLeadMdModal}
          />
        )}

        {activeSubTab === 'dm' && (
          <DmSubPage
            channel={channel}
            leads={leads}
            onUpdateLeads={onUpdateLeads}
          />
        )}

        {activeSubTab === 'schedule' && (
          <ScheduleSubPage
            channel={channel}
            leads={leads}
            onUpdateLeads={onUpdateLeads}
          />
        )}

        {activeSubTab === 'followup' && (
          <FollowupScheduleSubPage
            channel={channel}
            leads={leads}
            onUpdateLeads={onUpdateLeads}
            onNavigateToSchedule={() => setActiveSubTab('schedule')}
          />
        )}

        {activeSubTab === 'mockup' && (
          <MockupSubPage
            channel={channel}
            leads={leads}
            onUpdateLeads={onUpdateLeads}
            onNavigateToLead={(leadId) => {
              setFocusedLeadId(leadId);
              setActiveSubTab('leads');
            }}
          />
        )}
      </div>

      <LeadMarkdownExportModal
        isOpen={isLeadMdModalOpen}
        onClose={() => setIsLeadMdModalOpen(false)}
        channel={channel}
        leads={leads}
        initialSelectedIds={initialMdSelectedIds}
      />
    </div>
  );
}
