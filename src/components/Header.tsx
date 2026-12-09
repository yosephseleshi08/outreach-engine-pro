import React, { useState } from 'react';
import {
  Instagram,
  CalendarDays,
  LayoutDashboard,
  LineChart,
  Layers,
  History,
  Inbox,
  Settings,
  Trash2,
  TrendingUp,
  PauseCircle,
  Play,
} from 'lucide-react';
import { GlobalNavTab } from '../types';
import { PauseChannelKey } from '../utils/globalPause';
import { PWAInstallButton } from './PWAInstallButton';
import { SettingsModal } from './SettingsModal';

interface HeaderProps {
  activeTab: GlobalNavTab;
  setActiveTab: (tab: GlobalNavTab) => void;
  combinedLeadCount?: number;
  instagramLeadCount?: number;
  inboxCount?: number;
  todayTaskCount?: number;
  progressCount?: number;
  backstageCount?: number;
  isFrozen?: boolean;
  onToggleFreeze?: () => void;
  igPaused?: boolean;
  igPauseReason?: string;
  combinedPaused?: boolean;
  combinedPauseReason?: string;
  onRequestPauseChannel?: (channel: PauseChannelKey) => void;
  onResumeChannelPause?: (channel: PauseChannelKey) => void;
}

export const Header: React.FC<HeaderProps> = ({
  activeTab,
  setActiveTab,
  combinedLeadCount = 0,
  instagramLeadCount = 0,
  inboxCount = 0,
  todayTaskCount = 0,
  progressCount = 0,
  backstageCount = 0,
  isFrozen = false,
  onToggleFreeze,
  igPaused = false,
  igPauseReason,
  combinedPaused = false,
  combinedPauseReason,
  onRequestPauseChannel,
  onResumeChannelPause,
}) => {
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const allChannelsPaused = igPaused && combinedPaused;
  const anyChannelPaused = igPaused || combinedPaused;

  const navButtons: {
    id: GlobalNavTab;
    label: string;
    icon: React.ReactNode;
    badge?: number | string;
    badgeColor?: string;
    colorClass: string;
  }[] = [
    {
      id: 'combined',
      label: 'Combined Outreach',
      icon: <Layers className="w-4 h-4" />,
      badge: combinedLeadCount,
      colorClass: 'text-indigo-400',
    },
    {
      id: 'instagram',
      label: 'Instagram',
      icon: <Instagram className="w-4 h-4" />,
      badge: instagramLeadCount,
      colorClass: 'text-pink-400',
    },
    {
      id: 'inbox',
      label: '📥 Lead Inbox',
      icon: <Inbox className="w-4 h-4" />,
      badge: inboxCount > 0 ? inboxCount : undefined,
      badgeColor: inboxCount > 0 ? 'bg-purple-500 text-white font-bold' : undefined,
      colorClass: 'text-purple-400',
    },
    {
      id: 'today',
      label: "Today's Schedule",
      icon: <CalendarDays className="w-4 h-4" />,
      badge: allChannelsPaused ? '⏸️ Paused' : isFrozen ? '❄️ Paused' : todayTaskCount,
      badgeColor: allChannelsPaused
        ? 'bg-slate-500/25 text-slate-200 border border-amber-500/40 font-bold'
        : isFrozen
        ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 font-bold'
        : todayTaskCount > 0
        ? 'bg-amber-500 text-slate-950 font-black animate-pulse'
        : undefined,
      colorClass: allChannelsPaused ? 'text-amber-300' : isFrozen ? 'text-cyan-400' : 'text-amber-400',
    },
    {
      id: 'progress',
      label: '📈 Progress',
      icon: <TrendingUp className="w-4 h-4" />,
      badge: progressCount > 0 ? progressCount : undefined,
      badgeColor:
        progressCount > 0
          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-bold'
          : undefined,
      colorClass: 'text-emerald-400',
    },
    {
      id: 'dashboard',
      label: 'Executive Dashboard',
      icon: <LayoutDashboard className="w-4 h-4" />,
      colorClass: 'text-purple-400',
    },
    {
      id: 'history',
      label: '📊 History',
      icon: <History className="w-4 h-4" />,
      colorClass: 'text-orange-400',
    },
    {
      id: 'backstage',
      label: '🗑️ Backstage',
      icon: <Trash2 className="w-4 h-4" />,
      badge: backstageCount > 0 ? backstageCount : undefined,
      badgeColor: backstageCount > 0 ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30 font-bold' : undefined,
      colorClass: 'text-rose-400',
    },
  ];

  return (
    <>
      <header className="mb-6 rounded-2xl border border-white/10 bg-slate-900/80 p-4 sm:p-5 backdrop-blur-xl shadow-2xl shadow-black/50">
      <div className="flex flex-col gap-3.5">
        {/* Top Row: Brand Zone + Utility Controls */}
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500/20 via-pink-500/20 to-sky-500/20 border border-white/10 flex items-center justify-center shadow-lg">
              <Layers className="w-5 h-5 text-indigo-400" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-xl font-black tracking-tight text-white font-['Outfit']">
                  Outreach Engine Pro
                </h1>
                {igPaused && (
                  <span
                    className="px-2 py-0.5 rounded-full bg-slate-500/25 border border-pink-500/40 text-pink-200 text-[10px] font-bold font-mono"
                    title={igPauseReason ? `IG Pause Reason: ${igPauseReason}` : 'Instagram cadence paused'}
                  >
                    ⏸️ IG Paused{igPauseReason ? ` · ${igPauseReason}` : ''}
                  </span>
                )}
                {combinedPaused && (
                  <span
                    className="px-2 py-0.5 rounded-full bg-slate-500/25 border border-indigo-500/40 text-indigo-200 text-[10px] font-bold font-mono"
                    title={combinedPauseReason ? `Combined Pause Reason: ${combinedPauseReason}` : 'Combined Outreach cadence paused'}
                  >
                    ⏸️ Combined Paused{combinedPauseReason ? ` · ${combinedPauseReason}` : ''}
                  </span>
                )}
                {isFrozen && (
                  <span className="px-2 py-0.5 rounded-full bg-cyan-500/20 border border-cyan-500/30 text-cyan-300 text-[10px] font-bold font-mono">
                    ❄️ Frozen
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400">
                Multi-Channel Outreach &amp; Sales Cadence Command Center
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 md:hidden flex-wrap justify-end">
            {(onRequestPauseChannel || onResumeChannelPause) && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    igPaused
                      ? onResumeChannelPause?.('instagram')
                      : onRequestPauseChannel?.('instagram')
                  }
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1 ${
                    igPaused
                      ? 'border border-emerald-500/40 bg-emerald-500/20 text-emerald-200'
                      : 'border border-pink-500/35 bg-pink-500/15 text-pink-200'
                  }`}
                  title={
                    igPaused
                      ? 'Resume Instagram and shift IG due dates by paused days'
                      : 'Pause ONLY Instagram cadences and IG warm-ups'
                  }
                >
                  <span>{igPaused ? '▶️ Resume Instagram' : '⏸️ Pause Instagram'}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    combinedPaused
                      ? onResumeChannelPause?.('combined')
                      : onRequestPauseChannel?.('combined')
                  }
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1 ${
                    combinedPaused
                      ? 'border border-emerald-500/40 bg-emerald-500/20 text-emerald-200'
                      : 'border border-indigo-500/35 bg-indigo-500/15 text-indigo-200'
                  }`}
                  title={
                    combinedPaused
                      ? 'Resume Combined Outreach and shift Combined due dates by paused days'
                      : 'Pause ONLY Combined Outreach (Email & FB) cadences'
                  }
                >
                  <span>
                    {combinedPaused ? '▶️ Resume Combined Outreach' : '⏸️ Pause Combined Outreach'}
                  </span>
                </button>
              </>
            )}
            {onToggleFreeze && (
              <button
                type="button"
                onClick={onToggleFreeze}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1 ${
                  isFrozen
                    ? 'border border-cyan-500/40 bg-cyan-500/20 text-cyan-300'
                    : 'border border-white/10 bg-white/5 text-slate-400'
                }`}
                title={isFrozen ? 'Pipeline Frozen (Click to Resume)' : 'Freeze Week'}
              >
                <span>{isFrozen ? '❄️ Frozen' : '❄️ Freeze'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsSettingsOpen(true)}
              className="p-1.5 rounded-lg border border-white/10 bg-white/5 text-slate-400 hover:text-white transition cursor-pointer"
              title="CRM Settings & Testing Station"
            >
              <Settings className="w-4 h-4" />
            </button>
            <PWAInstallButton />
          </div>
          {/* Desktop Utility */}
          <div className="hidden md:flex items-center gap-2 flex-wrap justify-end">
            {(onRequestPauseChannel || onResumeChannelPause) && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    igPaused
                      ? onResumeChannelPause?.('instagram')
                      : onRequestPauseChannel?.('instagram')
                  }
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-1.5 active:scale-95 whitespace-nowrap ${
                    igPaused
                      ? 'border border-emerald-500/45 bg-emerald-500/20 text-emerald-200 shadow-md shadow-emerald-950/50 hover:bg-emerald-500/30'
                      : 'border border-pink-500/35 bg-pink-500/15 text-pink-200 hover:text-white hover:border-pink-400/50 hover:bg-pink-500/25'
                  }`}
                  title={
                    igPaused
                      ? 'Resume Instagram: pushes ONLY Instagram active due dates forward automatically.'
                      : 'Pause ONLY Instagram cadences and Instagram warm-ups (Combined Outreach keeps running).'
                  }
                >
                  {igPaused ? (
                    <Play className="w-3.5 h-3.5 text-emerald-300 fill-emerald-300" />
                  ) : (
                    <PauseCircle className="w-3.5 h-3.5 text-pink-300" />
                  )}
                  <span>{igPaused ? '▶️ Resume Instagram' : '⏸️ Pause Instagram'}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    combinedPaused
                      ? onResumeChannelPause?.('combined')
                      : onRequestPauseChannel?.('combined')
                  }
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-1.5 active:scale-95 whitespace-nowrap ${
                    combinedPaused
                      ? 'border border-emerald-500/45 bg-emerald-500/20 text-emerald-200 shadow-md shadow-emerald-950/50 hover:bg-emerald-500/30'
                      : 'border border-indigo-500/35 bg-indigo-500/15 text-indigo-200 hover:text-white hover:border-indigo-400/50 hover:bg-indigo-500/25'
                  }`}
                  title={
                    combinedPaused
                      ? 'Resume Combined Outreach: pushes ONLY Combined (Email & FB) active due dates forward automatically.'
                      : 'Pause ONLY Combined Outreach (Email & FB) cadences (Instagram keeps running).'
                  }
                >
                  {combinedPaused ? (
                    <Play className="w-3.5 h-3.5 text-emerald-300 fill-emerald-300" />
                  ) : (
                    <PauseCircle className="w-3.5 h-3.5 text-indigo-300" />
                  )}
                  <span>
                    {combinedPaused ? '▶️ Resume Combined Outreach' : '⏸️ Pause Combined Outreach'}
                  </span>
                </button>
              </>
            )}
            {onToggleFreeze && (
              <button
                type="button"
                onClick={onToggleFreeze}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-1.5 active:scale-95 whitespace-nowrap ${
                  isFrozen
                    ? 'border border-cyan-500/40 bg-cyan-500/20 text-cyan-300 shadow-md shadow-cyan-950/50 hover:bg-cyan-500/30'
                    : 'border border-white/10 bg-white/5 text-slate-400 hover:text-cyan-300 hover:border-cyan-500/30 hover:bg-white/10'
                }`}
                title={
                  isFrozen
                    ? 'Pipeline is currently frozen. Click to resume and start your week!'
                    : 'Freeze pipeline for this week: pauses daily tasks, protects streaks, and prevents missed penalties.'
                }
              >
                <span>{isFrozen ? '❄️ Frozen (Click to Resume)' : '❄️ Freeze Week'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsSettingsOpen(true)}
              className="px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-1.5 border border-white/10 bg-white/5 text-slate-400 hover:text-white hover:bg-white/10 active:scale-95 whitespace-nowrap"
              title="CRM Settings & Testing Station"
            >
              <Settings className="w-4 h-4 text-slate-400" />
              <span>Settings</span>
            </button>
            <PWAInstallButton />
            {anyChannelPaused && !allChannelsPaused && (
              <span className="sr-only">Channel-specific pause active</span>
            )}
          </div>
        </div>

        {/* Global Top Navigation */}
        <nav className="flex items-center gap-1.5 overflow-x-auto no-scrollbar [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden p-1 bg-slate-950/60 rounded-xl border border-white/5">
          {navButtons.map((btn) => {
            const isActive = activeTab === btn.id;
            return (
              <button
                key={btn.id}
                type="button"
                onClick={() => setActiveTab(btn.id)}
                className={`flex items-center gap-2 px-3 py-2 text-xs sm:text-sm font-bold transition-all rounded-lg cursor-pointer whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'bg-slate-800 text-white border border-white/20 shadow-md'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-white/5 border border-transparent'
                }`}
              >
                <span className={isActive ? btn.colorClass : 'text-slate-400'}>
                  {btn.icon}
                </span>
                <span>{btn.label}</span>
                {typeof btn.badge !== 'undefined' && (typeof btn.badge === 'string' || btn.badge > 0) && (
                  <span
                    className={`font-mono text-[10px] px-1.5 py-0.2 rounded-full tabular-nums ${
                      btn.badgeColor || 'bg-white/10 text-slate-300'
                    }`}
                  >
                    {btn.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>
      </header>

      {/* Settings Modal */}
      <SettingsModal isOpen={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} />
    </>
  );
};
