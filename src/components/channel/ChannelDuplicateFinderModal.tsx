import React, { useMemo, useState } from 'react';
import {
  X,
  Search,
  AlertTriangle,
  CheckCircle2,
  ShieldCheck,
  Trash2,
  Check,
  GitMerge,
  Facebook,
  Instagram,
  Mail,
  Link2,
  Type,
  Camera,
  FileText,
  Sparkles,
} from 'lucide-react';
import { ChannelLead, MultiChannelType } from '../../types';
import {
  ChannelDuplicateGroup,
  ChannelDuplicateMatchReason,
  getChannelLabel,
} from '../../utils/channelStorage';
import { hasLeadSentHistory } from '../../utils/leadLifecycle';

interface ChannelDuplicateFinderModalProps {
  isOpen: boolean;
  onClose: () => void;
  channel: MultiChannelType;
  totalLeads: number;
  duplicateGroups: ChannelDuplicateGroup[];
  onMergeGroup: (keepLeadId: string, duplicateIds: string[]) => void;
  onMergeAllGroups: (preferredKeeps: Record<string, string>) => void;
  onRemoveSingleDuplicate: (duplicateId: string, leadName: string) => void;
}

type FilterMode = 'all' | 'link' | 'name';

function getReasonBadge(reason: ChannelDuplicateMatchReason) {
  switch (reason.kind) {
    case 'facebook':
      return {
        label: 'Facebook Link',
        icon: <Facebook className="w-3 h-3 text-sky-400 shrink-0" />,
        className: 'bg-sky-500/15 text-sky-200 border-sky-500/30',
      };
    case 'email':
      return {
        label: `Email · ${reason.label}`,
        icon: <Mail className="w-3 h-3 text-indigo-400 shrink-0" />,
        className: 'bg-indigo-500/15 text-indigo-200 border-indigo-500/30',
      };
    case 'instagram':
      return {
        label: `Instagram · ${reason.label}`,
        icon: <Instagram className="w-3 h-3 text-pink-400 shrink-0" />,
        className: 'bg-pink-500/15 text-pink-200 border-pink-500/30',
      };
    case 'link':
      return {
        label: `Link · ${reason.label}`,
        icon: <Link2 className="w-3 h-3 text-cyan-400 shrink-0" />,
        className: 'bg-cyan-500/15 text-cyan-200 border-cyan-500/30',
      };
    case 'name_city':
      return {
        label: 'Name & City',
        icon: <Type className="w-3 h-3 text-amber-400 shrink-0" />,
        className: 'bg-amber-500/15 text-amber-200 border-amber-500/30',
      };
    case 'name':
    default:
      return {
        label: 'Business Name',
        icon: <Type className="w-3 h-3 text-amber-400 shrink-0" />,
        className: 'bg-amber-500/15 text-amber-200 border-amber-500/30',
      };
  }
}

function getLeadStatusBadge(lead: ChannelLead): { label: string; className: string } {
  if (lead.repliedAt || lead.reply_date || lead.repliedSendIt || lead.status === 'replied') {
    return { label: 'REPLIED', className: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30' };
  }
  if (lead.initialSentDate) {
    return { label: `SENT ${lead.initialSentDate}`, className: 'bg-teal-500/20 text-teal-300 border-teal-500/30' };
  }
  if (lead.isWarmedUp || lead.warmupStatus === 'warmed') {
    return { label: 'WARMED', className: 'bg-amber-500/20 text-amber-300 border-amber-500/30' };
  }
  if (lead.scheduledDate) {
    return { label: `SCHED ${lead.scheduledDate}`, className: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30' };
  }
  return { label: 'NEW', className: 'bg-slate-700/60 text-slate-300 border-slate-600/40' };
}

export const ChannelDuplicateFinderModal: React.FC<ChannelDuplicateFinderModalProps> = ({
  isOpen,
  onClose,
  channel,
  totalLeads,
  duplicateGroups,
  onMergeGroup,
  onMergeAllGroups,
  onRemoveSingleDuplicate,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [preferredKeeps, setPreferredKeeps] = useState<Record<string, string>>({});

  const totalRedundantCount = useMemo(
    () => duplicateGroups.reduce((acc, g) => acc + (g.leads.length - 1), 0),
    [duplicateGroups]
  );

  const linkGroupCount = useMemo(
    () => duplicateGroups.filter((g) => g.hasLinkMatch).length,
    [duplicateGroups]
  );

  const nameGroupCount = useMemo(
    () => duplicateGroups.filter((g) => g.hasNameMatch).length,
    [duplicateGroups]
  );

  const filteredGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return duplicateGroups.filter((g) => {
      if (filterMode === 'link' && !g.hasLinkMatch) return false;
      if (filterMode === 'name' && !g.hasNameMatch) return false;
      if (!q) return true;
      return (
        g.displayName.toLowerCase().includes(q) ||
        g.reasons.some((r) => r.label.toLowerCase().includes(q)) ||
        g.leads.some(
          (l) =>
            l.id.toLowerCase().includes(q) ||
            (l.name || '').toLowerCase().includes(q) ||
            (l.facebook || '').toLowerCase().includes(q) ||
            (l.email || '').toLowerCase().includes(q) ||
            (l.instagram || '').toLowerCase().includes(q) ||
            (l.link || '').toLowerCase().includes(q)
        )
      );
    });
  }, [duplicateGroups, filterMode, searchQuery]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/85 backdrop-blur-md animate-in fade-in duration-150">
      <div className="relative w-full max-w-4xl max-h-[92vh] flex flex-col rounded-3xl border border-white/10 bg-slate-900 text-slate-100 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-white/10 px-6 py-4 bg-slate-900/95 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center shrink-0">
              <Search className="w-5 h-5 text-amber-400" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[10px] font-mono font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                  {getChannelLabel(channel)}
                </span>
                <span className="text-[11px] font-mono text-slate-400">
                  {totalLeads} active leads scanned
                </span>
              </div>
              <h3 className="text-xl font-black text-white font-['Outfit'] mt-0.5">
                Duplicate Lead Finder (Links, Emails &amp; Names)
              </h3>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer shrink-0"
            aria-label="Close duplicate finder"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Status Summary Bar */}
        <div className="px-6 py-3.5 bg-slate-950/70 border-b border-white/5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            {totalRedundantCount > 0 ? (
              <>
                <div className="w-8 h-8 rounded-xl bg-amber-500/20 border border-amber-500/30 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-4 h-4 text-amber-400" />
                </div>
                <div>
                  <div className="text-xs sm:text-sm font-bold text-amber-300">
                    Found {duplicateGroups.length} duplicate group{duplicateGroups.length === 1 ? '' : 's'} ({totalRedundantCount} extra {totalRedundantCount === 1 ? 'copy' : 'copies'})
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Merging keeps all sent dates, prompts, sequences, emails, links, and screenshots on the primary lead.
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="w-8 h-8 rounded-xl bg-emerald-500/20 border border-emerald-500/30 flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                </div>
                <div>
                  <div className="text-xs sm:text-sm font-bold text-emerald-300">
                    No duplicates found in {getChannelLabel(channel)}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Every active lead has a unique link, email, handle, and business name.
                  </div>
                </div>
              </>
            )}
          </div>

          {totalRedundantCount > 0 && (
            <button
              type="button"
              onClick={() => onMergeAllGroups(preferredKeeps)}
              className="px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-emerald-600 hover:from-indigo-500 hover:to-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-lg shadow-indigo-950/50 transition cursor-pointer shrink-0 active:scale-95"
            >
              <GitMerge className="w-4 h-4" />
              <span>Merge All ({totalRedundantCount} Extra)</span>
            </button>
          )}
        </div>

        {/* Filter & Search Bar */}
        {duplicateGroups.length > 0 && (
          <div className="px-6 py-3 bg-slate-900/60 border-b border-white/5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shrink-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => setFilterMode('all')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer border ${
                  filterMode === 'all'
                    ? 'bg-indigo-600/30 text-indigo-100 border-indigo-500/40'
                    : 'bg-slate-950/50 text-slate-400 border-white/10 hover:text-white'
                }`}
              >
                All ({duplicateGroups.length})
              </button>
              <button
                type="button"
                onClick={() => setFilterMode('link')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer border ${
                  filterMode === 'link'
                    ? 'bg-sky-600/30 text-sky-100 border-sky-500/40'
                    : 'bg-slate-950/50 text-slate-400 border-white/10 hover:text-white'
                }`}
              >
                By Link / Email ({linkGroupCount})
              </button>
              <button
                type="button"
                onClick={() => setFilterMode('name')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer border ${
                  filterMode === 'name'
                    ? 'bg-amber-600/30 text-amber-100 border-amber-500/40'
                    : 'bg-slate-950/50 text-slate-400 border-white/10 hover:text-white'
                }`}
              >
                By Name ({nameGroupCount})
              </button>
            </div>

            <div className="relative flex-1 sm:max-w-xs">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search ID, name, link, or email..."
                className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-950/70 border border-white/10 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
              />
            </div>
          </div>
        )}

        {/* Group List */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-4">
          {duplicateGroups.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <div className="w-16 h-16 rounded-3xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center mb-4">
                <ShieldCheck className="w-8 h-8 text-emerald-400" />
              </div>
              <h4 className="text-lg font-bold text-white font-['Outfit']">
                Clean Pipeline
              </h4>
              <p className="text-xs text-slate-400 max-w-md mt-1 mb-5">
                New leads added manually, via Batch Import, or from Lead Inbox are now automatically checked by Facebook link, Email, Instagram handle, primary URL, and exact business name.
              </p>
              <button
                type="button"
                onClick={onClose}
                className="px-5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-white transition cursor-pointer"
              >
                Close Finder
              </button>
            </div>
          ) : filteredGroups.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">
              No duplicate groups match your current filter or search.
            </div>
          ) : (
            filteredGroups.map((group) => {
              const keepId = preferredKeeps[group.key] || group.recommendedKeepId;
              const keepLead = group.leads.find((l) => l.id === keepId) || group.leads[0];
              const extras = group.leads.filter((l) => l.id !== keepLead.id);

              return (
                <div
                  key={group.key}
                  className="rounded-2xl border border-amber-500/30 bg-slate-950/75 p-4 space-y-3"
                >
                  {/* Group Header */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-white/10">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
                        {group.leads.length} Copies
                      </span>
                      <span className="text-sm font-bold text-white">
                        {group.displayName}
                      </span>
                      {group.reasons.map((r, idx) => {
                        const badge = getReasonBadge(r);
                        return (
                          <span
                            key={`${r.kind}-${r.label}-${idx}`}
                            className={`inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded border ${badge.className}`}
                          >
                            {badge.icon}
                            <span className="truncate max-w-[200px]">{badge.label}</span>
                          </span>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        onMergeGroup(
                          keepLead.id,
                          extras.map((e) => e.id)
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-bold transition cursor-pointer shrink-0 self-start sm:self-auto"
                    >
                      <GitMerge className="w-3.5 h-3.5" />
                      <span>Merge &amp; Remove {extras.length} Extra</span>
                    </button>
                  </div>

                  {/* Lead Copies */}
                  <div className="space-y-2">
                    {group.leads.map((lead) => {
                      const isKept = lead.id === keepLead.id;
                      const status = getLeadStatusBadge(lead);
                      const evCount = Array.isArray(lead.evidenceImages)
                        ? lead.evidenceImages.length
                        : 0;
                      const hasPrompt = Boolean(lead.prompt?.trim() || lead.leadAnalysis?.trim());
                      const hasSeq = Boolean(lead.initialDM?.trim());
                      const hasSent = hasLeadSentHistory(lead);

                      return (
                        <div
                          key={lead.id}
                          className={`rounded-xl border p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition ${
                            isKept
                              ? 'border-emerald-500/40 bg-emerald-950/20'
                              : 'border-white/10 bg-slate-900/60 hover:border-rose-500/30'
                          }`}
                        >
                          <div className="space-y-1 min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span
                                className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded border ${
                                  isKept
                                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                                    : 'bg-rose-500/15 text-rose-300 border-rose-500/25'
                                }`}
                              >
                                {isKept ? 'KEEP' : 'EXTRA'} · {lead.id}
                              </span>
                              <span className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded border ${status.className}`}>
                                {status.label}
                              </span>
                              {lead.city && (
                                <span className="text-[10px] text-slate-400 font-mono">
                                  {lead.city}
                                </span>
                              )}
                              {hasPrompt && (
                                <span className="inline-flex items-center gap-1 text-[10px] text-emerald-300/90 font-mono">
                                  <FileText className="w-3 h-3" />
                                  Prompt
                                </span>
                              )}
                              {hasSeq && (
                                <span className="inline-flex items-center gap-1 text-[10px] text-indigo-300/90 font-mono">
                                  <Sparkles className="w-3 h-3" />
                                  Sequence
                                </span>
                              )}
                              {evCount > 0 && (
                                <span className="inline-flex items-center gap-1 text-[10px] text-cyan-300/90 font-mono">
                                  <Camera className="w-3 h-3" />
                                  {evCount}
                                </span>
                              )}
                            </div>

                            <div className="text-xs font-bold text-white truncate">
                              {lead.name}
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono text-slate-400">
                              {lead.facebook && (
                                <span className="inline-flex items-center gap-1 truncate max-w-[260px]">
                                  <Facebook className="w-3 h-3 text-sky-400 shrink-0" />
                                  <span className="truncate">{lead.facebook}</span>
                                </span>
                              )}
                              {lead.email && (
                                <span className="inline-flex items-center gap-1 truncate max-w-[240px]">
                                  <Mail className="w-3 h-3 text-indigo-400 shrink-0" />
                                  <span className="truncate">{lead.email}</span>
                                </span>
                              )}
                              {lead.instagram && (
                                <span className="inline-flex items-center gap-1 truncate max-w-[220px]">
                                  <Instagram className="w-3 h-3 text-pink-400 shrink-0" />
                                  <span className="truncate">{lead.instagram}</span>
                                </span>
                              )}
                              {!lead.facebook && !lead.email && !lead.instagram && lead.link && (
                                <span className="inline-flex items-center gap-1 truncate max-w-[260px]">
                                  <Link2 className="w-3 h-3 text-slate-400 shrink-0" />
                                  <span className="truncate">{lead.link}</span>
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                            {isKept ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-300 px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/25">
                                <Check className="w-3.5 h-3.5" />
                                <span>Primary</span>
                              </span>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPreferredKeeps((prev) => ({
                                      ...prev,
                                      [group.key]: lead.id,
                                    }))
                                  }
                                  className="px-2.5 py-1 rounded-lg border border-white/10 bg-white/5 hover:border-emerald-500/40 hover:bg-emerald-500/10 text-[11px] font-semibold text-slate-300 hover:text-emerald-200 transition cursor-pointer"
                                >
                                  Keep Instead
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onRemoveSingleDuplicate(lead.id, lead.name)}
                                  title={
                                    hasSent
                                      ? 'Moves this duplicate copy to Backstage (preserves dispatch history)'
                                      : 'Removes this duplicate copy'
                                  }
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600/80 hover:bg-rose-600 text-white text-[11px] font-bold transition cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  <span>{hasSent ? 'Archive' : 'Remove'}</span>
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="border-t border-white/10 px-6 py-3.5 bg-slate-900/95 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
          <p className="text-[11px] text-slate-400">
            Detects duplicates by Facebook link, Email, Instagram handle, primary URL, and exact business name. Copies with sent history are archived to Backstage safely.
          </p>
          <div className="flex items-center gap-2 self-end sm:self-center">
            {totalRedundantCount > 0 && (
              <button
                type="button"
                onClick={() => onMergeAllGroups(preferredKeeps)}
                className="px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-emerald-600 hover:from-indigo-500 hover:to-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 transition cursor-pointer"
              >
                <GitMerge className="w-3.5 h-3.5" />
                <span>Merge All ({totalRedundantCount})</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-white/10 bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold transition cursor-pointer"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
