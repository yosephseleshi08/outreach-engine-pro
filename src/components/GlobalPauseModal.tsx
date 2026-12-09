import React, { useState, useEffect } from 'react';
import { PauseCircle, ShieldCheck, X } from 'lucide-react';
import { PauseChannelKey } from '../utils/globalPause';

interface GlobalPauseModalProps {
  channel: PauseChannelKey | null;
  onClose: () => void;
  onConfirmPause: (channel: PauseChannelKey, reason?: string) => void;
}

const CHANNEL_PRESETS: Record<PauseChannelKey, string[]> = {
  instagram: ['IG Ban', 'Account Locked', 'Phone Verification', 'Sick'],
  combined: ['Email Deliverability', 'FB Account Locked', 'Schedule Break', 'Sick'],
};

export const GlobalPauseModal: React.FC<GlobalPauseModalProps> = ({
  channel,
  onClose,
  onConfirmPause,
}) => {
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (channel) {
      setReason('');
    }
  }, [channel]);

  if (!channel) return null;

  const isIg = channel === 'instagram';
  const titleText = isIg ? '⏸️ Pause Instagram' : '⏸️ Pause Combined Outreach';
  const subtitleText = isIg
    ? 'Instagram Vacation Clock & Cadence Freeze'
    : 'Combined Outreach (Email & FB) Vacation Clock & Freeze';
  const presets = CHANNEL_PRESETS[channel];
  const resumeLabel = isIg ? 'Resume Instagram' : 'Resume Combined Outreach';

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onConfirmPause(channel, reason.trim() || undefined);
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-150">
      <div
        className={`w-full max-w-lg rounded-3xl border bg-slate-900 p-6 sm:p-7 shadow-2xl space-y-5 text-slate-100 ${
          isIg ? 'border-pink-500/35' : 'border-indigo-500/35'
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className={`w-11 h-11 rounded-2xl border flex items-center justify-center shrink-0 ${
                isIg
                  ? 'bg-pink-500/15 border-pink-500/35 text-pink-300'
                  : 'bg-indigo-500/15 border-indigo-500/35 text-indigo-300'
              }`}
            >
              <PauseCircle className={`w-6 h-6 ${isIg ? 'text-pink-400' : 'text-indigo-400'}`} />
            </div>
            <div>
              <h3 className="text-lg font-black text-white font-['Outfit']">
                {titleText}
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                {subtitleText}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div
            className={`rounded-2xl border p-4 text-sm text-slate-200 leading-relaxed ${
              isIg
                ? 'border-pink-500/25 bg-pink-950/20'
                : 'border-indigo-500/25 bg-indigo-950/20'
            }`}
          >
            {isIg ? (
              <>
                Are you sure? This will freeze <strong>ONLY Instagram</strong> cadences and Instagram warm-ups until you resume.{' '}
                <strong className="text-indigo-200">Combined Outreach (Email &amp; Facebook)</strong> will continue running normally.
              </>
            ) : (
              <>
                Are you sure? This will freeze <strong>ONLY Combined Outreach (Email &amp; Facebook)</strong> cadences and Facebook warm-ups until you resume.{' '}
                <strong className="text-pink-200">Instagram outreach</strong> will continue running normally.
              </>
            )}
          </div>

          <div className="space-y-2">
            <label className="block">
              <span className="text-xs font-semibold text-slate-300 block mb-1.5">
                Pause Reason <span className="text-slate-500 font-normal">(Optional — stored in History ledger)</span>
              </span>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={
                  isIg
                    ? 'e.g. "IG Ban", "Account Locked", "Phone Verification"'
                    : 'e.g. "Email Deliverability", "FB Account Locked", "Schedule Break"'
                }
                maxLength={100}
                autoFocus
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-white/10 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500/60"
              />
            </label>

            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {presets.map((preset) => {
                const selected = reason.trim().toLowerCase() === preset.toLowerCase();
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setReason(preset)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer border ${
                      selected
                        ? 'bg-amber-500/20 text-amber-200 border-amber-500/50'
                        : 'bg-white/5 text-slate-400 hover:text-slate-200 border-white/10 hover:bg-white/10'
                    }`}
                  >
                    {preset}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="rounded-xl border border-white/10 bg-slate-950/60 px-3.5 py-2.5 text-xs text-slate-400 flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-slate-300 shrink-0 mt-0.5" />
            <span>
              Paused days set this channel&apos;s daily quota to <strong className="text-slate-200">0/0 (Paused)</strong> so your overall streak stays protected when the other channel hits target. When you click <strong className="text-slate-200">{resumeLabel}</strong>, only this channel&apos;s active due dates shift forward by the exact number of paused days.
            </span>
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-white/10">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold shadow-lg shadow-amber-950/50 transition cursor-pointer flex items-center gap-1.5"
            >
              <span>{titleText}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
