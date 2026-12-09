import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Check,
  MessageSquare,
  Plus,
  Send,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { ChannelLead, ManualTouch, ReplyOutcome } from '../types';
import { getLocalTodayStr } from '../utils/cadenceEngine';
import {
  LogReplyPayload,
  applyLogReply,
  applyManualTouch,
  getSortedManualTouches,
} from '../utils/salesPipeline';

const OUTCOME_OPTIONS: { value: ReplyOutcome; label: string }[] = [
  { value: 'interested', label: 'Interested' },
  { value: 'mockup_requested', label: 'Mockup Requested' },
  { value: 'question', label: 'Question' },
  { value: 'not_now', label: 'Not Now' },
  { value: 'rejected', label: 'Rejected (requires reason)' },
  { value: 'hostile', label: 'Hostile (permanent block)' },
  { value: 'other', label: 'Other' },
];

const CHANNEL_OPTIONS = [
  { value: 'instagram', label: 'Instagram DM' },
  { value: 'email', label: 'Email' },
  { value: 'facebook', label: 'Facebook DM' },
  { value: 'phone', label: 'Phone / Call' },
  { value: 'other', label: 'Other' },
];

interface ReplyLoggerModalProps {
  isOpen: boolean;
  lead: ChannelLead | null;
  availableLeads?: ChannelLead[];
  onClose: () => void;
  onSave: (updatedLead: ChannelLead) => void;
}

export const ReplyLoggerModal: React.FC<ReplyLoggerModalProps> = ({
  isOpen,
  lead,
  availableLeads = [],
  onClose,
  onSave,
}) => {
  const todayStr = getLocalTodayStr();
  const [selectedLeadId, setSelectedLeadId] = useState<string>('');
  const [replyDate, setReplyDate] = useState<string>(todayStr);
  const [replyChannel, setReplyChannel] = useState<string>('instagram');
  const [outcome, setOutcome] = useState<ReplyOutcome>('interested');
  const [rejectionReason, setRejectionReason] = useState<string>('');
  const [commentEngaged, setCommentEngaged] = useState<boolean>(false);
  const [replyText, setReplyText] = useState<string>('');
  const [mockupUrl, setMockupUrl] = useState<string>('');
  const [error, setError] = useState<string | null>(null);

  const activeLead = useMemo(() => {
    if (lead) return lead;
    return availableLeads.find((l) => l.id === selectedLeadId) || null;
  }, [lead, availableLeads, selectedLeadId]);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    if (lead) {
      setSelectedLeadId(lead.id);
      setReplyDate(lead.reply_date || todayStr);
      setReplyChannel(
        lead.reply_channel || (lead.channel === 'instagram' ? 'instagram' : lead.email ? 'email' : 'facebook')
      );
      setOutcome((lead.outcome as ReplyOutcome) || 'interested');
      setRejectionReason(lead.rejection_reason || '');
      setCommentEngaged(Boolean(lead.comment_engaged_before_dm));
      setReplyText(lead.reply_text || '');
      setMockupUrl(lead.mockup_url || lead.mockupUrl || '');
    } else {
      const firstCandidate = availableLeads[0];
      setSelectedLeadId(firstCandidate?.id || '');
      setReplyDate(todayStr);
      setReplyChannel(firstCandidate?.channel === 'instagram' ? 'instagram' : 'email');
      setOutcome('interested');
      setRejectionReason('');
      setCommentEngaged(false);
      setReplyText('');
      setMockupUrl('');
    }
  }, [isOpen, lead, availableLeads, todayStr]);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLead) {
      setError('Select a lead to log this reply.');
      return;
    }
    if (!replyDate) {
      setError('Reply date is required.');
      return;
    }
    if (outcome === 'rejected' && !rejectionReason.trim()) {
      setError('Rejection reason is required when outcome is "rejected".');
      return;
    }

    const payload: LogReplyPayload = {
      reply_date: replyDate,
      reply_text: replyText,
      reply_channel: replyChannel,
      outcome,
      rejection_reason: rejectionReason,
      comment_engaged_before_dm: commentEngaged,
      mockup_url: mockupUrl,
    };

    const updated = applyLogReply(activeLead, payload);
    onSave(updated);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <div className="w-full max-w-xl rounded-2xl bg-slate-900 border border-white/15 p-6 shadow-2xl space-y-5 text-slate-100 max-h-[92vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-3.5">
          <div>
            <h3 className="text-lg font-bold text-white font-['Outfit']">
              Log Prospect Reply
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Permanently exits automated cadence. Future follow-ups become manual reminders only.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {!lead && (
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Lead
              </label>
              <select
                value={selectedLeadId}
                onChange={(e) => {
                  const chosen = availableLeads.find((l) => l.id === e.target.value);
                  setSelectedLeadId(e.target.value);
                  if (chosen) {
                    setReplyChannel(chosen.channel === 'instagram' ? 'instagram' : 'email');
                  }
                }}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-xs text-slate-100 focus:outline-none focus:border-indigo-500"
              >
                {availableLeads.map((l) => (
                  <option key={`${l.channel}-${l.id}`} value={l.id}>
                    {l.id} — {l.name} ({l.channel === 'instagram' ? 'Instagram' : 'Combined'})
                  </option>
                ))}
              </select>
            </div>
          )}

          {lead && (
            <div className="rounded-xl border border-white/10 bg-slate-950/70 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-white">
                <span className="font-mono text-indigo-300 mr-2">{lead.id}</span>
                {lead.name}
              </span>
              <span className="text-slate-400 font-mono">
                {lead.channel === 'instagram' ? 'Instagram' : 'Combined'}
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Reply Date
              </label>
              <input
                type="date"
                value={replyDate}
                onChange={(e) => setReplyDate(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-xs font-mono text-slate-100 focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Reply Channel
              </label>
              <select
                value={replyChannel}
                onChange={(e) => setReplyChannel(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-xs text-slate-100 focus:outline-none focus:border-indigo-500"
              >
                {CHANNEL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              Outcome
            </label>
            <select
              value={outcome}
              onChange={(e) => setOutcome(e.target.value as ReplyOutcome)}
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-xs text-slate-100 focus:outline-none focus:border-indigo-500"
            >
              {OUTCOME_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {(outcome === 'rejected' || outcome === 'hostile') && (
            <div>
              <label className="block text-xs font-semibold text-rose-300 mb-1.5">
                Rejection Reason {outcome === 'rejected' ? '(Required)' : '(Optional — defaults to hostile)'}
              </label>
              <input
                type="text"
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                placeholder={outcome === 'hostile' ? 'e.g. hostile / asked never to contact' : 'e.g. already have an agency, no budget'}
                required={outcome === 'rejected'}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-rose-500/30 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-rose-400"
              />
              {outcome === 'hostile' && (
                <p className="text-[11px] text-rose-300 mt-1.5 flex items-center gap-1.5">
                  <Ban className="w-3.5 h-3.5 shrink-0" />
                  <span>Sets permanent_suppression = true and blocks this lead across both Instagram and Combined Outreach.</span>
                </p>
              )}
            </div>
          )}

          {outcome === 'mockup_requested' && (
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Mockup URL (Optional)
              </label>
              <input
                type="url"
                value={mockupUrl}
                onChange={(e) => setMockupUrl(e.target.value)}
                placeholder="https://business.ridgewebstudio.com"
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              Reply Text / Notes
            </label>
            <textarea
              rows={3}
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
              placeholder="Paste exact prospect reply or key context..."
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
            />
          </div>

          <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={commentEngaged}
              onChange={(e) => setCommentEngaged(e.target.checked)}
              className="rounded border-slate-600 bg-slate-950 text-indigo-500 focus:ring-indigo-500"
            />
            <span>Comment engaged before DM (`comment_engaged_before_dm`)</span>
          </label>

          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs text-rose-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-white/10">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-300 transition cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition cursor-pointer flex items-center gap-1.5"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Save Reply &amp; Stop Sequence</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

// ============================================================================
// MANUAL TOUCH MODAL
// ============================================================================

interface ManualTouchModalProps {
  isOpen: boolean;
  lead: ChannelLead | null;
  onClose: () => void;
  onSave: (updatedLead: ChannelLead) => void;
}

export const ManualTouchModal: React.FC<ManualTouchModalProps> = ({
  isOpen,
  lead,
  onClose,
  onSave,
}) => {
  const todayStr = getLocalTodayStr();
  const [date, setDate] = useState<string>(todayStr);
  const [channel, setChannel] = useState<string>('instagram');
  const [messageText, setMessageText] = useState<string>('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || !lead) return;
    setDate(todayStr);
    setChannel(
      lead.reply_channel || (lead.channel === 'instagram' ? 'instagram' : lead.email ? 'email' : 'facebook')
    );
    setMessageText('');
    setError(null);
  }, [isOpen, lead, todayStr]);

  if (!isOpen || !lead) return null;

  const history: ManualTouch[] = getSortedManualTouches(lead).reverse();

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!date) {
      setError('Touch date is required.');
      return;
    }
    if (!messageText.trim()) {
      setError('Enter the message or touchpoint note you sent.');
      return;
    }
    const updated = applyManualTouch(lead, {
      date,
      message_text: messageText.trim(),
      channel,
    });
    onSave(updated);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <div className="w-full max-w-lg rounded-2xl bg-slate-900 border border-white/15 p-6 shadow-2xl space-y-4 text-slate-100 max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-3">
          <div>
            <h3 className="text-base font-bold text-white font-['Outfit']">
              Log Manual Touch · {lead.name}
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Resets the manual follow-up reminder timer based on the latest touch date.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">
                Touch Date
              </label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-xs font-mono text-slate-100 focus:outline-none focus:border-indigo-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">
                Channel
              </label>
              <select
                value={channel}
                onChange={(e) => setChannel(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-xs text-slate-100 focus:outline-none focus:border-indigo-500"
              >
                {CHANNEL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1">
              Message Sent / Touch Summary
            </label>
            <textarea
              rows={3}
              value={messageText}
              onChange={(e) => setMessageText(e.target.value)}
              placeholder="e.g. Sent updated mobile menu preview + asked if Friday works for a quick walkthrough"
              required
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
            />
          </div>

          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl border border-white/10 bg-white/5 text-xs font-semibold text-slate-300 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition cursor-pointer flex items-center gap-1.5"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Save Manual Touch</span>
            </button>
          </div>
        </form>

        {history.length > 0 && (
          <div className="pt-3 border-t border-white/10 space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Previous Manual Touches ({history.length})
            </p>
            <div className="space-y-1.5 max-h-40 overflow-y-auto">
              {history.map((t, idx) => (
                <div
                  key={`${t.date}-${idx}`}
                  className="rounded-lg border border-white/10 bg-slate-950/60 px-3 py-2 text-xs space-y-0.5"
                >
                  <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono">
                    <span>{t.date}</span>
                    <span>{t.channel}</span>
                  </div>
                  <p className="text-slate-200">{t.message_text}</p>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

// ============================================================================
// BULK REPLY LOGGER MODAL (~20 historical replies in seconds)
// ============================================================================

interface BulkReplyRow {
  rowKey: string;
  leadKey: string; // `${channel}::${id}`
  reply_date: string;
  reply_channel: string;
  outcome: ReplyOutcome;
  rejection_reason: string;
  comment_engaged_before_dm: boolean;
  reply_text: string;
}

interface BulkReplyLoggerModalProps {
  isOpen: boolean;
  allLeads: ChannelLead[];
  onClose: () => void;
  onApplyBatch: (updatedByKey: Map<string, ChannelLead>) => void;
}

const createEmptyBulkRow = (defaultDate: string, idx: number): BulkReplyRow => ({
  rowKey: `row-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
  leadKey: '',
  reply_date: defaultDate,
  reply_channel: 'instagram',
  outcome: 'interested',
  rejection_reason: '',
  comment_engaged_before_dm: false,
  reply_text: '',
});

export const BulkReplyLoggerModal: React.FC<BulkReplyLoggerModalProps> = ({
  isOpen,
  allLeads,
  onClose,
  onApplyBatch,
}) => {
  const todayStr = getLocalTodayStr();
  const [rows, setRows] = useState<BulkReplyRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  const sortedCandidates = useMemo(() => {
    return [...allLeads]
      .filter((l) => !l.isArchived)
      .sort((a, b) => {
        if (a.channel !== b.channel) return a.channel.localeCompare(b.channel);
        return (a.numericId ?? 99999) - (b.numericId ?? 99999);
      });
  }, [allLeads]);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setRows(Array.from({ length: 10 }, (_, idx) => createEmptyBulkRow(todayStr, idx)));
  }, [isOpen, todayStr]);

  if (!isOpen) return null;

  const updateRow = (rowKey: string, patch: Partial<BulkReplyRow>) => {
    setRows((prev) =>
      prev.map((r) => (r.rowKey === rowKey ? { ...r, ...patch } : r))
    );
  };

  const handleSelectLead = (rowKey: string, leadKey: string) => {
    const found = sortedCandidates.find((l) => `${l.channel}::${l.id}` === leadKey);
    updateRow(rowKey, {
      leadKey,
      reply_channel: found?.channel === 'instagram' ? 'instagram' : found?.email ? 'email' : 'facebook',
    });
  };

  const handleAddRows = (count: number) => {
    setRows((prev) => [
      ...prev,
      ...Array.from({ length: count }, (_, idx) => createEmptyBulkRow(todayStr, prev.length + idx)),
    ]);
  };

  const handleRemoveRow = (rowKey: string) => {
    setRows((prev) => prev.filter((r) => r.rowKey !== rowKey));
  };

  const filledRows = rows.filter((r) => r.leadKey);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (filledRows.length === 0) {
      setError('Select at least one lead row to log.');
      return;
    }

    for (let i = 0; i < filledRows.length; i++) {
      const r = filledRows[i];
      if (!r.reply_date) {
        setError(`Row #${i + 1}: Reply date is required.`);
        return;
      }
      if (r.outcome === 'rejected' && !r.rejection_reason.trim()) {
        setError(`Row #${i + 1}: Rejection reason is required when outcome is "rejected".`);
        return;
      }
    }

    const leadLookup = new Map<string, ChannelLead>();
    for (const l of sortedCandidates) {
      leadLookup.set(`${l.channel}::${l.id}`, l);
    }

    const updatedByKey = new Map<string, ChannelLead>();
    for (const r of filledRows) {
      const target = updatedByKey.get(r.leadKey) || leadLookup.get(r.leadKey);
      if (!target) continue;
      updatedByKey.set(
        r.leadKey,
        applyLogReply(target, {
          reply_date: r.reply_date,
          reply_text: r.reply_text,
          reply_channel: r.reply_channel,
          outcome: r.outcome,
          rejection_reason: r.rejection_reason,
          comment_engaged_before_dm: r.comment_engaged_before_dm,
        })
      );
    }

    onApplyBatch(updatedByKey);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/85 backdrop-blur-md">
      <div className="w-full max-w-6xl rounded-2xl bg-slate-900 border border-white/15 p-5 sm:p-6 shadow-2xl space-y-4 text-slate-100 max-h-[92vh] flex flex-col">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/10 pb-3.5 shrink-0">
          <div>
            <h3 className="text-lg font-bold text-white font-['Outfit'] flex items-center gap-2">
              <Zap className="w-4 h-4 text-amber-400" />
              <span>Bulk Reply Logger</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Quick-entry grid to log historical replies in seconds. Every logged lead permanently exits automated sequences.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleAddRows(5)}
              className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200 cursor-pointer flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>+5 Rows</span>
            </button>
            <button
              type="button"
              onClick={() => handleAddRows(10)}
              className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200 cursor-pointer flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>+10 Rows</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col gap-3">
          <div className="flex-1 min-h-0 overflow-auto rounded-xl border border-white/10 bg-slate-950/60">
            <table className="w-full border-collapse text-xs min-w-[920px]">
              <thead className="sticky top-0 bg-slate-950 border-b border-white/10 text-slate-400 text-[11px] uppercase tracking-wider">
                <tr>
                  <th className="py-2.5 px-2.5 text-left w-8">#</th>
                  <th className="py-2.5 px-2.5 text-left w-56">Lead (ID · Name)</th>
                  <th className="py-2.5 px-2.5 text-left w-36">Reply Date</th>
                  <th className="py-2.5 px-2.5 text-left w-32">Channel</th>
                  <th className="py-2.5 px-2.5 text-left w-44">Outcome</th>
                  <th className="py-2.5 px-2.5 text-left w-44">Rejection Reason</th>
                  <th className="py-2.5 px-2.5 text-center w-20" title="Comment engaged before DM">Comment?</th>
                  <th className="py-2.5 px-2.5 text-left">Reply Text / Notes</th>
                  <th className="py-2.5 px-2 text-right w-10"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {rows.map((row, idx) => (
                  <tr key={row.rowKey} className="hover:bg-white/[0.02]">
                    <td className="py-2 px-2.5 font-mono text-slate-500 tabular-nums">
                      {idx + 1}
                    </td>
                    <td className="py-2 px-2.5">
                      <select
                        value={row.leadKey}
                        onChange={(e) => handleSelectLead(row.rowKey, e.target.value)}
                        className="w-full px-2 py-1.5 rounded-lg bg-slate-900 border border-white/10 text-xs text-slate-100 focus:outline-none focus:border-indigo-500"
                      >
                        <option value="">-- Select Lead --</option>
                        {sortedCandidates.map((l) => (
                          <option key={`${l.channel}::${l.id}`} value={`${l.channel}::${l.id}`}>
                            {l.id} · {l.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2 px-2.5">
                      <input
                        type="date"
                        value={row.reply_date}
                        onChange={(e) => updateRow(row.rowKey, { reply_date: e.target.value })}
                        className="w-full px-2 py-1.5 rounded-lg bg-slate-900 border border-white/10 text-xs font-mono text-slate-100 focus:outline-none focus:border-indigo-500"
                      />
                    </td>
                    <td className="py-2 px-2.5">
                      <select
                        value={row.reply_channel}
                        onChange={(e) => updateRow(row.rowKey, { reply_channel: e.target.value })}
                        className="w-full px-2 py-1.5 rounded-lg bg-slate-900 border border-white/10 text-xs text-slate-100 focus:outline-none focus:border-indigo-500"
                      >
                        {CHANNEL_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2 px-2.5">
                      <select
                        value={row.outcome}
                        onChange={(e) =>
                          updateRow(row.rowKey, { outcome: e.target.value as ReplyOutcome })
                        }
                        className="w-full px-2 py-1.5 rounded-lg bg-slate-900 border border-white/10 text-xs text-slate-100 focus:outline-none focus:border-indigo-500"
                      >
                        {OUTCOME_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2 px-2.5">
                      <input
                        type="text"
                        value={row.rejection_reason}
                        onChange={(e) => updateRow(row.rowKey, { rejection_reason: e.target.value })}
                        placeholder={row.outcome === 'rejected' ? 'Required...' : 'Optional'}
                        className={`w-full px-2 py-1.5 rounded-lg bg-slate-900 border text-xs text-slate-100 placeholder-slate-500 focus:outline-none ${
                          row.outcome === 'rejected' && !row.rejection_reason.trim() && row.leadKey
                            ? 'border-rose-500/60 focus:border-rose-400'
                            : 'border-white/10 focus:border-indigo-500'
                        }`}
                      />
                    </td>
                    <td className="py-2 px-2.5 text-center">
                      <input
                        type="checkbox"
                        checked={row.comment_engaged_before_dm}
                        onChange={(e) =>
                          updateRow(row.rowKey, { comment_engaged_before_dm: e.target.checked })
                        }
                        className="rounded border-slate-600 bg-slate-900 text-indigo-500 focus:ring-indigo-500 cursor-pointer"
                      />
                    </td>
                    <td className="py-2 px-2.5">
                      <input
                        type="text"
                        value={row.reply_text}
                        onChange={(e) => updateRow(row.rowKey, { reply_text: e.target.value })}
                        placeholder="Quick reply snippet..."
                        className="w-full px-2 py-1.5 rounded-lg bg-slate-900 border border-white/10 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                      />
                    </td>
                    <td className="py-2 px-2 text-right">
                      <button
                        type="button"
                        onClick={() => handleRemoveRow(row.rowKey)}
                        className="p-1 text-slate-500 hover:text-rose-400 transition cursor-pointer"
                        title="Remove row"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs text-rose-200 flex items-center gap-2 shrink-0">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-between gap-3 pt-2 border-t border-white/10 shrink-0">
            <span className="text-xs text-slate-400 font-mono tabular-nums">
              {filledRows.length} {filledRows.length === 1 ? 'reply' : 'replies'} ready to log
            </span>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition cursor-pointer flex items-center gap-1.5"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>Log {filledRows.length} {filledRows.length === 1 ? 'Reply' : 'Replies'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
