import React from 'react';
import { ShieldCheck } from 'lucide-react';
import { AuditNotesData } from '../types';

interface AuditNotesPanelProps {
  auditNotes?: AuditNotesData | null;
  compact?: boolean;
}

function formatAuditValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export const AuditNotesPanel: React.FC<AuditNotesPanelProps> = ({
  auditNotes,
  compact = false,
}) => {
  if (!auditNotes || typeof auditNotes !== 'object') return null;

  const statusText =
    typeof auditNotes.status === 'string' ? auditNotes.status.trim() : '';
  const scoreText =
    auditNotes.score !== undefined && auditNotes.score !== null
      ? String(auditNotes.score).trim()
      : '';
  const evidenceText =
    typeof auditNotes.evidence === 'string' ? auditNotes.evidence.trim() : '';
  const updatedAt =
    typeof auditNotes.updatedAt === 'string' ? auditNotes.updatedAt : '';

  const extraEntries = Object.entries(auditNotes).filter(
    ([key, val]) =>
      key !== 'status' &&
      key !== 'score' &&
      key !== 'evidence' &&
      key !== 'updatedAt' &&
      val !== undefined &&
      val !== null &&
      String(val).trim() !== ''
  );

  if (!statusText && !scoreText && !evidenceText && extraEntries.length === 0) {
    return null;
  }

  const normalizedStatus = statusText.toUpperCase();
  const statusBadgeClass =
    normalizedStatus.includes('CONFIRM') || normalizedStatus.includes('PASS') || normalizedStatus.includes('QUALIFIED')
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
      : normalizedStatus.includes('FAIL') || normalizedStatus.includes('REJECT')
      ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
      : 'bg-amber-500/15 text-amber-300 border-amber-500/35';

  return (
    <div
      className={`rounded-xl border border-emerald-500/25 bg-slate-950/75 ${
        compact ? 'p-3' : 'p-3.5'
      } space-y-2`}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-emerald-300 font-mono">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>Technical Audit</span>
          </span>
          {statusText && (
            <span
              className={`px-2 py-0.5 rounded-md text-[10px] font-mono font-bold uppercase border ${statusBadgeClass}`}
            >
              {statusText}
            </span>
          )}
          {scoreText && (
            <span className="px-2 py-0.5 rounded-md text-[10px] font-mono font-bold bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
              Score: {scoreText}
            </span>
          )}
        </div>
        {updatedAt && (
          <span className="text-[10px] font-mono text-slate-500">
            {new Date(updatedAt).toLocaleDateString()}
          </span>
        )}
      </div>

      {evidenceText && (
        <p className="text-xs text-slate-200 leading-relaxed whitespace-pre-wrap">
          {evidenceText}
        </p>
      )}

      {extraEntries.length > 0 && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1 border-t border-white/[0.06] text-[11px] text-slate-300">
          {extraEntries.map(([key, val]) => (
            <div key={key} className="flex items-center gap-1.5">
              <span className="font-mono text-slate-500">{key}:</span>
              <span className="text-slate-200">{formatAuditValue(val)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
