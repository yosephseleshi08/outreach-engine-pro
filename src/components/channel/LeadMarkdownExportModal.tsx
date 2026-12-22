import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Download,
  FileText,
  Search,
  X,
} from 'lucide-react';
import { ChannelLead, MultiChannelType } from '../../types';
import {
  exportSelectedLeadsMarkdown,
  getChannelLabel,
  getLeadPromptText,
  getLeadSequenceSteps,
} from '../../utils/channelStorage';
import { resolveLeadSystemVersion } from '../../utils/dispatchLog';

interface LeadMarkdownExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  channel: MultiChannelType;
  leads: ChannelLead[];
  initialSelectedIds?: string[];
}

export function LeadMarkdownExportModal({
  isOpen,
  onClose,
  channel,
  leads,
  initialSelectedIds,
}: LeadMarkdownExportModalProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [separateFiles, setSeparateFiles] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<string | null>(null);

  const orderedLeads = useMemo(() => {
    return [...leads].sort((a, b) => {
      const diff = (a.numericId || 0) - (b.numericId || 0);
      if (diff !== 0) return diff;
      return (a.sortOrder || 0) - (b.sortOrder || 0);
    });
  }, [leads]);

  const orderedLeadsRef = useRef(orderedLeads);
  orderedLeadsRef.current = orderedLeads;
  const initialSelectedIdsRef = useRef(initialSelectedIds);
  initialSelectedIdsRef.current = initialSelectedIds;

  useEffect(() => {
    if (!isOpen) return;
    setSearchQuery('');
    setSeparateFiles(false);
    setExportFeedback(null);

    const validIds = new Set(orderedLeadsRef.current.map((l) => l.id));
    const preselected = (initialSelectedIdsRef.current || []).filter((id) => validIds.has(id));
    setSelectedIds(new Set(preselected));
  }, [isOpen, channel]);

  const leadMetaMap = useMemo(() => {
    const map = new Map<
      string,
      {
        hasPrompt: boolean;
        steps: ReturnType<typeof getLeadSequenceSteps>;
      }
    >();

    for (const lead of orderedLeads) {
      const promptText = getLeadPromptText(lead);
      const steps = getLeadSequenceSteps(lead, channel);
      map.set(lead.id, {
        hasPrompt: promptText.length > 0,
        steps,
      });
    }
    return map;
  }, [orderedLeads, channel]);

  const filteredLeads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return orderedLeads;
    return orderedLeads.filter(
      (lead) =>
        lead.id.toLowerCase().includes(q) ||
        (lead.name || '').toLowerCase().includes(q) ||
        (lead.link || '').toLowerCase().includes(q) ||
        (lead.city || '').toLowerCase().includes(q)
    );
  }, [orderedLeads, searchQuery]);

  const selectedLeads = useMemo(() => {
    return orderedLeads.filter((l) => selectedIds.has(l.id));
  }, [orderedLeads, selectedIds]);

  if (!isOpen) return null;

  const allVisibleSelected =
    filteredLeads.length > 0 && filteredLeads.every((l) => selectedIds.has(l.id));
  const allLeadsSelected =
    orderedLeads.length > 0 && selectedLeads.length === orderedLeads.length;

  const toggleLeadSelection = (id: string) => {
    setExportFeedback(null);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAll = () => {
    setExportFeedback(null);
    if (allVisibleSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        filteredLeads.forEach((l) => next.delete(l.id));
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        filteredLeads.forEach((l) => next.add(l.id));
        return next;
      });
    }
  };

  const handleClearSelection = () => {
    setExportFeedback(null);
    setSelectedIds(new Set());
  };

  const handleExport = () => {
    if (selectedLeads.length === 0) return;
    const mode = separateFiles && selectedLeads.length > 1 ? 'individual' : 'combined';
    const result = exportSelectedLeadsMarkdown(channel, selectedLeads, mode);

    if (result.exportedCount === 1 || mode === 'combined') {
      setExportFeedback(
        `Exported ${result.filenames[0]} (${result.exportedCount} lead${
          result.exportedCount === 1 ? '' : 's'
        })`
      );
    } else {
      setExportFeedback(`Exported ${result.exportedCount} separate .md files`);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/85 backdrop-blur-md animate-fade-in"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[88vh] rounded-3xl bg-slate-900 border border-white/10 shadow-2xl flex flex-col overflow-hidden text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 sm:px-6 py-4 border-b border-white/10 bg-slate-950/70 flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold font-mono uppercase tracking-wider px-2.5 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                <FileText className="w-3.5 h-3.5" />
                <span>{getChannelLabel(channel)} Workspace</span>
              </span>
              <span className="text-[11px] font-mono text-slate-400">
                {orderedLeads.length} total lead{orderedLeads.length === 1 ? '' : 's'}
              </span>
            </div>
            <h2 className="text-lg sm:text-xl font-black text-white font-['Outfit'] mt-1">
              Choose Leads to Export (.md)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {channel === 'instagram'
                ? 'Click to choose 1, multiple, or all leads — then click Export MD to download their Prompt and Day 0 DM.'
                : 'Click to choose 1, multiple, or all leads — then click Export MD to download their Prompt and Day 0, 4, 8, and 14 sequence pitch.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer shrink-0"
            aria-label="Close export modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Search & Select All Bar */}
        <div className="px-5 py-3 border-b border-white/[0.08] bg-slate-950/35 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search leads by ID or name..."
              className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div className="flex items-center gap-2 shrink-0 justify-end">
            <button
              type="button"
              onClick={handleSelectAll}
              disabled={filteredLeads.length === 0}
              className="px-3 py-2 rounded-xl border border-indigo-500/30 bg-indigo-500/15 hover:bg-indigo-500/25 disabled:opacity-40 text-indigo-200 text-xs font-semibold transition cursor-pointer"
            >
              {allVisibleSelected
                ? 'Unselect All'
                : `Select All (${filteredLeads.length})`}
            </button>
            {selectedLeads.length > 0 && (
              <button
                type="button"
                onClick={handleClearSelection}
                className="px-3 py-2 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white text-xs font-semibold transition cursor-pointer"
              >
                Clear ({selectedLeads.length})
              </button>
            )}
          </div>
        </div>

        {/* Lead Checklist */}
        <div className="flex-1 overflow-y-auto divide-y divide-white/[0.05] bg-slate-950/20">
          {filteredLeads.length === 0 ? (
            <div className="py-12 px-4 text-center text-xs text-slate-500">
              No leads match "{searchQuery}".
            </div>
          ) : (
            filteredLeads.map((lead) => {
              const meta = leadMetaMap.get(lead.id)!;
              const isSelected = selectedIds.has(lead.id);

              return (
                <button
                  key={lead.id}
                  type="button"
                  onClick={() => toggleLeadSelection(lead.id)}
                  className={`w-full text-left px-5 py-3 flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-emerald-500/15 hover:bg-emerald-500/20'
                      : 'hover:bg-white/[0.04]'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <span
                      className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                        isSelected
                          ? 'bg-emerald-500 border-emerald-400 text-slate-950'
                          : 'bg-slate-950 border-slate-600 text-transparent'
                      }`}
                    >
                      <Check className="w-3.5 h-3.5 stroke-[3]" />
                    </span>

                    <span className="font-mono text-xs font-bold text-indigo-300 bg-indigo-500/15 px-2 py-0.5 rounded border border-indigo-500/25 shrink-0">
                      {lead.id}
                    </span>

                    <span className="text-xs sm:text-sm font-semibold text-slate-100 truncate">
                      {lead.name || 'Unnamed Lead'}
                    </span>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {(() => {
                      const sysVer = resolveLeadSystemVersion(lead);
                      return (
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                            sysVer === 'new'
                              ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30'
                              : 'bg-white/[0.03] text-slate-400 border-white/10'
                          }`}
                        >
                          {sysVer}
                        </span>
                      );
                    })()}
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                        meta.hasPrompt
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                          : 'bg-white/[0.03] text-slate-600 border-white/[0.06]'
                      }`}
                    >
                      Prompt
                    </span>
                    {meta.steps.map((st) => (
                      <span
                        key={st.dayNumber}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                          st.message.length > 0
                            ? 'bg-indigo-500/15 text-indigo-200 border-indigo-500/30'
                            : 'bg-white/[0.03] text-slate-600 border-white/[0.06]'
                        }`}
                      >
                        D{st.dayNumber}
                      </span>
                    ))}
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="px-5 sm:px-6 py-4 border-t border-white/10 bg-slate-950/85 space-y-3">
          {exportFeedback && (
            <div className="px-3 py-2 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-emerald-200 text-xs font-semibold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{exportFeedback}</span>
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-col gap-1">
              <span className="text-xs text-slate-300 font-medium">
                {selectedLeads.length === 0 ? (
                  <span className="text-slate-400">
                    Select 1, 2, 3, or all leads above to export
                  </span>
                ) : (
                  <>
                    <strong className="text-emerald-300 font-mono">
                      {allLeadsSelected
                        ? `All ${selectedLeads.length}`
                        : selectedLeads.length}
                    </strong>{' '}
                    lead{selectedLeads.length === 1 ? '' : 's'} chosen
                  </>
                )}
              </span>

              {selectedLeads.length > 1 && (
                <label className="inline-flex items-center gap-2 text-[11px] text-slate-400 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={separateFiles}
                    onChange={(e) => setSeparateFiles(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-900 text-emerald-500 focus:ring-emerald-500"
                  />
                  <span>Download as separate .md file for each lead</span>
                </label>
              )}
            </div>

            <div className="flex items-center gap-2.5 justify-end">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 text-slate-300 text-xs font-semibold transition cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                disabled={selectedLeads.length === 0}
                onClick={handleExport}
                className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold flex items-center gap-2 shadow-lg shadow-emerald-600/25 transition cursor-pointer active:scale-95"
              >
                <Download className="w-4 h-4" />
                <span>
                  {selectedLeads.length === 0
                    ? 'Export MD'
                    : selectedLeads.length === 1
                    ? 'Export MD (1 Lead)'
                    : allLeadsSelected
                    ? `Export MD (All ${selectedLeads.length})`
                    : `Export MD (${selectedLeads.length} Leads)`}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
