import React, { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useDeferredValue } from 'react';
import {
  Trash2,
  Download,
  Search,
  Filter,
  FileSpreadsheet,
  FileCode,
  AlertCircle,
  X,
  ArrowRight,
  Upload,
  FileText,
  Copy,
  Check,
  CheckCircle2,
  Sparkles,
  ShieldCheck,
  Save,
  MessageSquare,
  ChevronDown,
  Plus,
  Instagram,
  Facebook,
  Mail,
  Calendar,
  GripVertical,
  Lock,
  ClipboardPaste,
  Camera,
  FileDown,
  Loader2,
} from 'lucide-react';
import {
  DndContext,
  PointerSensor,
  KeyboardSensor,
  closestCenter,
  useSensor,
  useSensors,
  DragEndEvent,
  DragStartEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  verticalListSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ChannelLead, MultiChannelType, VoiceType } from '../../types';
import {
  getChannelPrefix,
  getNextLeadId,
  extractSuggestedName,
  exportChannelData,
  exportSingleLeadMarkdown,
  getChannelLabel,
  removeAndResequenceActiveLeads,
  findDuplicateLead,
  detectLinkChannel,
  validateChannelLink,
  getLeadLockReason,
  reorderChannelLeadsWithFixedLocks,
  moveChannelLeadToNumericId,
  loadChannelLeads,
  saveChannelLeads,
  isChannelHydrating,
  findChannelDuplicateGroups,
  mergeChannelDuplicateIntoKept,
  LeadLockReason,
} from '../../utils/channelStorage';
import {
  importPitchesFromJsonText,
  PitchImportSkippedEntry,
} from '../../utils/pitchJsonImporter';
import {
  archiveLeadsWithChoice,
  restoreLeadsFromBackstage,
} from '../../utils/backstageStorage';
import {
  getLocalTodayStr,
  getScheduleDayStyle,
  isDateToday,
  getNextAvailableScheduleDate,
  resolveLeadSystemVersion,
} from '../../utils/cadenceEngine';
import {
  findNormalizedDuplicateMatches,
  hasLeadSentHistory,
  mergeLeadIntoExisting,
  DuplicateMatchResult,
} from '../../utils/leadLifecycle';
import {
  getOrCreateObligation,
  recordMidDayRemoval,
} from '../../utils/dailyObligation';
import {
  getStrictVoiceTypeForId,
  getEffectiveVoiceType,
  ensureVoiceTypeAssignments,
  recalculateAllVoiceTypes,
  getVoiceTypeBadgeStyle,
  getWorkspaceVoiceTypes,
  getVoiceTypeDisplayLabel,
  getWorkspaceFilterOptions,
} from '../../utils/voiceTypeEngine';
import { extractCleanEmail } from '../../utils/dataRepair';
import { playWarningChime } from '../../utils/soundEffects';
import { getLeadEvidenceCount, getUnloadedEvidenceCount } from '../../utils/evidenceStorage';
import { EvidenceViewerModal } from '../EvidenceViewerModal';
import { ChannelDuplicateFinderModal } from './ChannelDuplicateFinderModal';
import {
  CADENCE_STATUS_LABELS,
  getHostileSuppressedMatch,
  normalizeLegacyLeadStatus,
} from '../../utils/salesPipeline';

interface LeadsSubPageProps {
  channel: MultiChannelType;
  leads: ChannelLead[];
  onUpdateLeads: (leads: ChannelLead[]) => void;
  onNavigateToChannel?: (channel: MultiChannelType) => void;
  onNavigateToBackstage?: () => void;
  focusedLeadId?: string | null;
  onClearFocusedLead?: () => void;
  onOpenExportLeadMd?: (preselectedIds?: string[]) => void;
}

interface SortableLeadRowProps {
  lead: ChannelLead;
  channel: MultiChannelType;
  lockReason: LeadLockReason;
  isDndEnabled: boolean;
  isSelected: boolean;
  isHighlighted?: boolean;
  isHydratingEvidence?: boolean;
  registerRowRef?: (id: string, el: HTMLTableRowElement | null) => void;
  onToggleSelect: (id: string) => void;
  onMoveToNumber: (leadId: string, targetNumber: number) => void;
  onOpenVoicePicker: (lead: ChannelLead, anchorRect: DOMRect) => void;
  onOpenEditPrompt: (lead: ChannelLead) => void;
  onOpenEditSequence: (lead: ChannelLead) => void;
  onOpenEvidence: (lead: ChannelLead) => void;
  onExportLeadMd: (lead: ChannelLead) => void;
  onDeleteLead: (id: string) => void;
}

const SortableLeadRow = React.memo(function SortableLeadRow({
  lead,
  channel,
  lockReason,
  isDndEnabled,
  isSelected,
  isHighlighted,
  isHydratingEvidence,
  registerRowRef,
  onToggleSelect,
  onMoveToNumber,
  onOpenVoicePicker,
  onOpenEditPrompt,
  onOpenEditSequence,
  onOpenEvidence,
  onExportLeadMd,
  onDeleteLead,
}: SortableLeadRowProps) {
  const isFixed = lockReason !== null;
  const canDrag = isDndEnabled && !isFixed;
  const [isEditingId, setIsEditingId] = useState(false);
  const [idInputValue, setIdInputValue] = useState('');
  const skipBlurCommitRef = useRef(false);
  const channelPrefix = getChannelPrefix(channel);
  const currentNumericId =
    typeof lead.numericId === 'number' && Number.isFinite(lead.numericId) && lead.numericId > 0
      ? lead.numericId
      : (() => {
          const match = String(lead.id || '').match(/(\d+)$/);
          return match ? parseInt(match[1], 10) : 1;
        })();

  const startEditingId = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isFixed) return;
    skipBlurCommitRef.current = false;
    setIdInputValue(String(currentNumericId));
    setIsEditingId(true);
  };

  const cancelEditingId = () => {
    skipBlurCommitRef.current = true;
    setIsEditingId(false);
    setIdInputValue('');
  };

  const commitIdMove = () => {
    if (skipBlurCommitRef.current) return;
    skipBlurCommitRef.current = true;
    const parsed = parseInt(idInputValue.trim(), 10);
    setIsEditingId(false);
    setIdInputValue('');
    if (!Number.isFinite(parsed) || parsed < 1 || parsed === currentNumericId) return;
    onMoveToNumber(lead.id, parsed);
  };

  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: lead.id,
    disabled: !canDrag ? { draggable: true, droppable: true } : false,
  });

  const dayStyle = getScheduleDayStyle(lead.scheduledDate);
  const isDueToday = isDateToday(lead.scheduledDate);

  const hasPrompt = (
    lead.prompt ||
    lead.leadAnalysis ||
    (lead.customPitch && lead.customPitch !== lead.initialDM ? lead.customPitch : '') ||
    ''
  ).trim().length > 0;

  const initial = (lead.initialDM || lead.customPitch || '').trim();
  const d4 = (lead.followupDM_Day4 || lead.followupDM_Day7 || lead.followup3DM || '').trim();
  const d8 = (lead.followupDM_Day8 || lead.followupDM_Day14 || lead.followup7DM || '').trim();
  const d14 = (lead.breakupDM_Day14 || lead.breakupDM_Day30 || '').trim();
  const evidenceCount = getLeadEvidenceCount(lead);
  const rawMissingEvidenceCount = getUnloadedEvidenceCount(lead);
  const missingEvidenceCount = isHydratingEvidence ? 0 : rawMissingEvidenceCount;
  const loadingEvidenceCount = isHydratingEvidence ? rawMissingEvidenceCount : 0;

  const subject = (lead.d0_subject || '').trim();
  const isIgLead = channel === 'instagram' || lead.channel === 'instagram';
  const hasAll4Sequences =
    subject.length > 0 &&
    initial.length > 0 &&
    d4.length > 0 &&
    d8.length > 0 &&
    d14.length > 0;

  const isGreen = isIgLead ? initial.length > 0 : hasAll4Sequences;

  const dragStyle =
    transform || transition
      ? {
          transform: CSS.Translate.toString(transform),
          transition,
        }
      : undefined;

  const lockTooltip =
    lockReason === 'sent'
      ? 'Locked: Already sent — position & ID cannot be changed'
      : lockReason === 'warmed'
      ? 'Locked: Already warmed up — position & ID cannot be changed'
      : '';

  const combinedRowRef = (el: HTMLTableRowElement | null) => {
    setNodeRef(el);
    registerRowRef?.(lead.id, el);
  };

  return (
    <tr
      ref={combinedRowRef}
      data-lead-row-id={lead.id}
      style={dragStyle}
      {...(canDrag ? attributes : {})}
      {...(canDrag ? listeners : {})}
      className={`group border-b border-white/[0.06] transition-colors ${
        canDrag
          ? 'cursor-grab active:cursor-grabbing hover:bg-white/[0.03]'
          : isFixed
          ? 'bg-slate-950/25 hover:bg-white/[0.015]'
          : 'hover:bg-white/[0.02]'
      } ${dayStyle.borderClass} ${dayStyle.tintClass} ${
        isDueToday ? 'ring-1 ring-emerald-500/40 bg-emerald-950/20' : ''
      } ${
        isHighlighted
          ? 'ring-2 ring-inset ring-indigo-400 bg-indigo-500/20 shadow-lg shadow-indigo-500/20'
          : ''
      } ${
        isDragging
          ? 'relative z-20 bg-slate-800/95 ring-2 ring-indigo-500/70 shadow-2xl shadow-black/70 opacity-95'
          : ''
      }`}
      title={canDrag ? 'Click and drag to change lead ID order' : lockTooltip || undefined}
    >
      {/* 1. Selection + Drag Handle / Lock Status + ID */}
      <td className="py-3.5 px-4 text-left font-mono text-xs tabular-nums text-slate-300 whitespace-nowrap">
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={isSelected}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onChange={() => onToggleSelect(lead.id)}
            aria-label={`Select ${lead.name}`}
            className="rounded border-slate-600 bg-slate-900 text-indigo-500 focus:ring-indigo-500 cursor-pointer shrink-0"
          />
          {isFixed ? (
            <span
              className={`inline-flex items-center justify-center w-5 h-5 rounded border shrink-0 cursor-not-allowed ${
                lockReason === 'sent'
                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                  : 'bg-amber-500/15 border-amber-500/30 text-amber-400'
              }`}
              title={lockTooltip}
              aria-label={lockTooltip}
            >
              <Lock className="w-3 h-3" />
            </span>
          ) : (
            <span
              className={`inline-flex items-center justify-center w-5 h-5 rounded shrink-0 transition-colors ${
                canDrag
                  ? 'text-slate-500 group-hover:text-indigo-400'
                  : 'text-slate-700 cursor-not-allowed'
              }`}
              title={
                canDrag
                  ? 'Drag to reorder lead ID'
                  : 'Clear filter/search to reorder leads'
              }
            >
              <GripVertical className="w-3.5 h-3.5" />
            </span>
          )}

          {isFixed ? (
            <span className="font-semibold text-indigo-400 bg-indigo-500/10 px-2.5 py-1 rounded border border-indigo-500/20">
              {lead.id}
            </span>
          ) : isEditingId ? (
            <div
              className="inline-flex items-center gap-1 bg-slate-900 border border-indigo-500/70 rounded px-1.5 py-0.5 shadow-sm shadow-indigo-500/20"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <span className="text-indigo-400 font-semibold text-xs select-none">{channelPrefix}-</span>
              <input
                type="number"
                min={1}
                autoFocus
                value={idInputValue}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setIdInputValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitIdMove();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    cancelEditingId();
                  }
                }}
                onBlur={commitIdMove}
                aria-label={`Move ${lead.name} to ID number`}
                className="w-12 bg-transparent text-white font-bold text-xs font-mono tabular-nums focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
              />
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  commitIdMove();
                }}
                className="text-emerald-400 hover:text-emerald-300 text-[11px] font-bold px-1 cursor-pointer"
                title="Move to this ID number (Enter)"
                aria-label="Confirm ID move"
              >
                ✓
              </button>
            </div>
          ) : (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={startEditingId}
              className="font-semibold text-indigo-400 bg-indigo-500/10 hover:bg-indigo-500/25 hover:text-indigo-200 px-2.5 py-1 rounded border border-indigo-500/20 hover:border-indigo-400/60 transition-colors cursor-pointer"
              title="Click to type a new ID number (e.g. type 3 to jump straight to #3)"
            >
              {lead.id}
            </button>
          )}

          {isFixed && (
            <span
              className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider border ${
                lockReason === 'sent'
                  ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25'
                  : 'bg-amber-500/10 text-amber-300 border-amber-500/25'
              }`}
              title={lockTooltip}
            >
              {lockReason === 'sent' ? 'Sent' : 'Warmed'}
            </span>
          )}

          {isDueToday && (
            <span className="px-1.5 py-0.5 rounded text-[10px] font-black uppercase font-mono bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shadow-sm">
              TODAY
            </span>
          )}
        </div>
      </td>

      {/* 2. Prospect Name + Strict ID-Governed Voice Type Badge (Read-Only) */}
      <td className="py-3.5 px-4 text-left">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-medium text-slate-100 font-['Outfit'] truncate max-w-xs">
            {lead.name}
          </span>

          {/* Manual / Auto Voice Type Badge (Click to assign 1–10 manually) */}
          {(() => {
            const effectiveVoice = getEffectiveVoiceType(lead, channel);
            const autoVoice = getStrictVoiceTypeForId(lead, channel);
            const isManual = Boolean(lead.isVoiceTypeOverridden && effectiveVoice === lead.voiceType);
            const displayLabel = getVoiceTypeDisplayLabel(effectiveVoice, channel);
            return (
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenVoicePicker(lead, e.currentTarget.getBoundingClientRect());
                }}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold font-mono border shadow-sm cursor-pointer transition hover:brightness-125 hover:ring-1 hover:ring-white/30 active:scale-95 ${
                  getVoiceTypeBadgeStyle(effectiveVoice).badgeClass
                }`}
                title={
                  isManual
                    ? `Voice Type: ${displayLabel} (Manual override · Auto default: ${getVoiceTypeDisplayLabel(autoVoice, channel)}). Click to change.`
                    : `Voice Type: ${displayLabel} (Auto-assigned from ID ${lead.id}). Click to assign manually.`
                }
                aria-label={`Change voice type for ${lead.name} (currently ${displayLabel})`}
              >
                <span>{displayLabel}</span>
                {isManual && (
                  <span
                    className="w-1.5 h-1.5 rounded-full bg-current opacity-85"
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })()}

          {lead.scheduledDate && (
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold font-mono border ${dayStyle.badgeClass}`}
              title={`Scheduled for ${dayStyle.dayName} (${lead.scheduledDate})`}
            >
              <span>{dayStyle.dayShort}</span>
              <span className="opacity-75">· {lead.scheduledDate.split('-').slice(1).join('/')}</span>
            </span>
          )}
          {lead.fb_message_restricted && (
            <span className="inline-flex items-center gap-1 text-[10px] font-bold font-mono px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
              ✉️ Email Default
            </span>
          )}
          {channel !== 'instagram' && (() => {
            const leadSys = resolveLeadSystemVersion(lead);
            return (
              <span
                className={`inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold font-mono border uppercase ${
                  leadSys === 'new'
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    : 'bg-slate-800/80 text-slate-400 border-white/10'
                }`}
                title={
                  leadSys === 'new'
                    ? 'New System (D0 >= 12/15/2026): Screenshot & verified price pair on Day 0'
                    : 'Legacy System (D0 < 12/15/2026): Screenshot on Day 8'
                }
              >
                {leadSys === 'new' ? 'NEW · D0' : 'LEGACY · D8'}
              </span>
            );
          })()}
          {lead.verifiedPricePair && channel !== 'instagram' && (
            <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold font-mono bg-emerald-500/10 text-emerald-300 border border-emerald-500/25">
              💰 {lead.verifiedPricePair}
            </span>
          )}
          {(() => {
            const norm = normalizeLegacyLeadStatus(lead.leadStatus, lead);
            if (norm === 'uncontacted') return null;
            const style =
              norm === 'hostile'
                ? 'bg-rose-500/20 text-rose-200 border-rose-500/40'
                : norm === 'rejected' || norm === 'closed_no_reply'
                ? 'bg-slate-800 text-slate-300 border-white/10'
                : norm === 'contacted'
                ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
            return (
              <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold font-mono border ${style}`}>
                {CADENCE_STATUS_LABELS[norm]}
              </span>
            );
          })()}
        </div>
      </td>

      {/* 3. Separate Prompt & Edit Sequence Buttons */}
      <td className="py-3.5 px-4 text-left">
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onOpenEditPrompt(lead)}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer active:scale-95 shadow-sm ${
              hasPrompt
                ? 'bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 hover:text-white border border-emerald-500/40 shadow-emerald-500/10'
                : 'bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 hover:text-white border border-indigo-500/30 shadow-indigo-500/10'
            }`}
            title={
              hasPrompt
                ? 'Prompt saved! Click to view or edit prompt.'
                : 'Prompt empty. Add a prompt to turn button green.'
            }
          >
            {hasPrompt ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            ) : (
              <FileText className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
            )}
            <span>Prompt</span>
            {hasPrompt && (
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            )}
          </button>

          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onOpenEditSequence(lead)}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer active:scale-95 shadow-sm ${
              isGreen
                ? 'bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 hover:text-white border border-emerald-500/40 shadow-emerald-500/10'
                : 'bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 hover:text-white border border-indigo-500/30 shadow-indigo-500/10'
            }`}
            title={
              isIgLead
                ? isGreen
                  ? 'Day 0 DM written & ready (single-touch)! Click to review or adjust.'
                  : 'Day 0 DM empty. Write the single-touch Day 0 DM to turn button green.'
                : isGreen
                ? 'All 4 sequences written & configured! Click to review or adjust.'
                : 'Sequence incomplete. Write all 4 messages (Initial, Day 4, Day 8, Day 14) to turn button green.'
            }
          >
            {isGreen ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            ) : (
              <Sparkles className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
            )}
            <span>{isIgLead ? 'Day 0 DM' : 'Edit Sequence'}</span>
            {isGreen && (
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            )}
          </button>

          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onOpenEvidence(lead)}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer active:scale-95 shadow-sm ${
              missingEvidenceCount > 0
                ? 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 hover:text-white border border-amber-500/40 shadow-amber-500/10'
                : evidenceCount > 0
                ? 'bg-purple-500/20 hover:bg-purple-500/30 text-purple-200 hover:text-white border border-purple-500/40 shadow-purple-500/10'
                : 'bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white border border-white/10'
            }`}
            title={
              loadingEvidenceCount > 0
                ? `Loading ${loadingEvidenceCount} stored screenshot${loadingEvidenceCount === 1 ? '' : 's'} from browser vault...`
                : missingEvidenceCount > 0
                ? `${missingEvidenceCount} missing evidence screenshot${missingEvidenceCount === 1 ? '' : 's'} for ${lead.name} — click to retry or re-upload`
                : evidenceCount > 0
                ? `View ${evidenceCount} evidence image${evidenceCount === 1 ? '' : 's'} for ${lead.name}`
                : 'View or upload evidence screenshots'
            }
          >
            {loadingEvidenceCount > 0 ? (
              <Loader2 className="w-3.5 h-3.5 shrink-0 text-indigo-300 animate-spin" />
            ) : (
              <Camera
                className={`w-3.5 h-3.5 shrink-0 ${
                  missingEvidenceCount > 0
                    ? 'text-amber-300'
                    : evidenceCount > 0
                    ? 'text-purple-300'
                    : 'text-slate-400'
                }`}
              />
            )}
            <span>Evidence</span>
            {evidenceCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-purple-500/35 text-purple-100 text-[10px] font-mono font-bold tabular-nums">
                {evidenceCount}
              </span>
            )}
            {missingEvidenceCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-amber-500/35 text-amber-100 text-[10px] font-mono font-bold tabular-nums">
                !{missingEvidenceCount}
              </span>
            )}
          </button>
        </div>
      </td>

      {/* 4. Actions: Export Lead .md & Soft Delete to Backstage */}
      <td className="py-3.5 px-4 text-right">
        <div className="flex items-center justify-end gap-1">
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onExportLeadMd(lead)}
            className="p-2 rounded-lg text-slate-400 hover:text-emerald-300 hover:bg-emerald-500/10 transition-colors cursor-pointer"
            title={
              isIgLead
                ? `Export ${lead.id} (${lead.name}) Prompt & Day 0 DM as .md`
                : `Export ${lead.id} (${lead.name}) Prompt & Day 0/4/8/14 Sequence as .md`
            }
            aria-label={`Export ${lead.name} as Markdown`}
          >
            <FileDown className="w-4 h-4" />
          </button>
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onDeleteLead(lead.id)}
            className="p-2 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
            title="Move to Backstage (soft delete — restore anytime)"
            aria-label={`Move ${lead.name} to Backstage`}
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </td>
    </tr>
  );
});

export function LeadsSubPage({
  channel,
  leads,
  onUpdateLeads,
  onNavigateToChannel,
  onNavigateToBackstage,
  focusedLeadId,
  onClearFocusedLead,
  onOpenExportLeadMd,
}: LeadsSubPageProps) {
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedLeadIds, setSelectedLeadIds] = useState<Set<string>>(new Set());
  const [highlightedLeadId, setHighlightedLeadId] = useState<string | null>(null);
  const rowRefs = useRef<Record<string, HTMLTableRowElement | null>>({});
  const leadsRef = useRef(leads);
  leadsRef.current = leads;
  const [backstageToast, setBackstageToast] = useState<string | null>(null);
  const [duplicateAlert, setDuplicateAlert] = useState<{
    message: string;
    timestamp: number;
    detectedChannel?: MultiChannelType;
  } | null>(null);

  // Batch Import Modal State
  const [isBatchModalOpen, setIsBatchModalOpen] = useState(false);
  const [batchInputText, setBatchInputText] = useState('');
  const [batchError, setBatchError] = useState<string | null>(null);

  // Bulk Pitch JSON Import State
  const pitchJsonInputRef = useRef<HTMLInputElement | null>(null);
  const [isImportingPitches, setIsImportingPitches] = useState(false);
  const [pitchImportProgress, setPitchImportProgress] = useState<{
    processed: number;
    total: number;
  } | null>(null);
  const [pitchImportToast, setPitchImportToast] = useState<{
    summaryMessage: string;
    skippedLogs: PitchImportSkippedEntry[];
    showDetails: boolean;
  } | null>(null);
  const [pitchImportError, setPitchImportError] = useState<string | null>(null);

  // Manual Add Lead Modal State
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [manualName, setManualName] = useState('');
  const [manualIgLink, setManualIgLink] = useState('');
  const [manualFbLink, setManualFbLink] = useState('');
  const [manualEmail, setManualEmail] = useState('');
  const [manualCity, setManualCity] = useState('');
  const [manualPricePair, setManualPricePair] = useState('');
  const [manualPrompt, setManualPrompt] = useState('');
  const [manualAutoSchedule, setManualAutoSchedule] = useState(true);
  const [manualError, setManualError] = useState<{
    message: string;
    detectedChannel?: MultiChannelType;
    duplicateMatch?: DuplicateMatchResult;
    pendingIncoming?: Partial<ChannelLead>;
  } | null>(null);
  const [addedToast, setAddedToast] = useState<string | null>(null);

  // Duplicate Finder Modal State (works identically on Combined Outreach & Instagram)
  const [isDuplicateFinderOpen, setIsDuplicateFinderOpen] = useState(false);

  // Archive-First Cadence Choice Modal State (for sent/active-cadence leads)
  const [pendingArchiveModal, setPendingArchiveModal] = useState<{
    leadsToArchive: ChannelLead[];
    ids: string[];
    cancelReason: string;
  } | null>(null);

  // Voice Type Filtering & Manual Picker States
  const [selectedVoiceFilter, setSelectedVoiceFilter] = useState<VoiceType | 'all'>('all');
  const [isFilterDropdownOpen, setIsFilterDropdownOpen] = useState(false);
  const [voicePickerState, setVoicePickerState] = useState<{
    leadId: string;
    top: number;
    left: number;
    openUpward: boolean;
  } | null>(null);

  const [, setHydrationTick] = useState(0);
  useEffect(() => {
    const onHydration = () => setHydrationTick((t) => t + 1);
    window.addEventListener('evidence_hydration_changed', onHydration);
    return () => window.removeEventListener('evidence_hydration_changed', onHydration);
  }, []);
  const isHydratingEvidence = isChannelHydrating(channel);

  // Reset filter, picker, and selection when switching between workspaces
  useEffect(() => {
    setSelectedVoiceFilter('all');
    setIsFilterDropdownOpen(false);
    setVoicePickerState(null);
    setSelectedLeadIds(new Set());
  }, [channel]);

  useEffect(() => {
    if (!voicePickerState) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setVoicePickerState(null);
    };
    const handleScrollOrResize = () => setVoicePickerState(null);
    window.addEventListener('keydown', handleKey);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    return () => {
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [voicePickerState]);

  useEffect(() => {
    const activeIds = new Set(leads.map((l) => l.id));
    setSelectedLeadIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (activeIds.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [leads]);

  // Auto-assign round-robin voice types to existing leads immediately on mount if missing
  useEffect(() => {
    if (leads.length === 0) return;
    const { updatedLeads, hasChanges } = ensureVoiceTypeAssignments(leads, channel);
    if (hasChanges) {
      onUpdateLeads(updatedLeads);
    }
  }, [leads, channel]);

  // Sync sequence readiness without ever erasing saved sequence messages.
  // (Removed destructive sanitization pass that wiped 4-step sequences on ID 7+ / ID 5+.)

  // Prompt Modal State
  const [editingPromptLead, setEditingPromptLead] = useState<ChannelLead | null>(null);
  const [rawPromptText, setRawPromptText] = useState('');
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [pastedPrompt, setPastedPrompt] = useState(false);
  const [promptPasteError, setPromptPasteError] = useState<string | null>(null);
  const [promptSaveSuccess, setPromptSaveSuccess] = useState(false);
  const [promptDeletedFeedback, setPromptDeletedFeedback] = useState(false);
  const promptModalRef = useRef<HTMLDivElement | null>(null);
  const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingPromptScrollRef = useRef<{
    textareaTop: number;
    modalTop: number;
    windowX: number;
    windowY: number;
    resetCaretToStart: boolean;
  } | null>(null);

  // Edit Sequence Modal State (Requirement 4)
  const [editingLead, setEditingLead] = useState<ChannelLead | null>(null);
  const [evidenceModalLead, setEvidenceModalLead] = useState<ChannelLead | null>(null);
  const [d0SubjectText, setD0SubjectText] = useState('');
  const [d0FactText, setD0FactText] = useState('');
  const [copiedSubject, setCopiedSubject] = useState(false);
  const [initialDmText, setInitialDmText] = useState('');
  const [day4Text, setDay4Text] = useState('');
  const [day8Text, setDay8Text] = useState('');
  const [day14Text, setDay14Text] = useState('');
  const [pastedSequenceStep, setPastedSequenceStep] = useState<
    'subject' | 'initial' | 'day4' | 'day8' | 'day14' | null
  >(null);
  const [sequencePasteError, setSequencePasteError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const d0SubjectRef = useRef<HTMLInputElement | null>(null);
  const initialDmRef = useRef<HTMLTextAreaElement | null>(null);
  const day4Ref = useRef<HTMLTextAreaElement | null>(null);
  const day8Ref = useRef<HTMLTextAreaElement | null>(null);
  const day14Ref = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!duplicateAlert) return;
    const timer = setTimeout(() => {
      setDuplicateAlert(null);
    }, 4500);
    return () => clearTimeout(timer);
  }, [duplicateAlert]);

  useEffect(() => {
    if (!addedToast) return;
    const timer = setTimeout(() => {
      setAddedToast(null);
    }, 4500);
    return () => clearTimeout(timer);
  }, [addedToast]);

  useEffect(() => {
    if (!backstageToast) return;
    const timer = setTimeout(() => {
      setBackstageToast(null);
    }, 5000);
    return () => clearTimeout(timer);
  }, [backstageToast]);

  useEffect(() => {
    if (!pitchImportError) return;
    const timer = setTimeout(() => {
      setPitchImportError(null);
    }, 7000);
    return () => clearTimeout(timer);
  }, [pitchImportError]);

  useEffect(() => {
    if (!pitchImportToast || pitchImportToast.showDetails) return;
    const duration = pitchImportToast.skippedLogs.length > 0 ? 10000 : 6000;
    const timer = setTimeout(() => {
      setPitchImportToast(null);
    }, duration);
    return () => clearTimeout(timer);
  }, [pitchImportToast]);

  // Workspace-specific voice options and allowed types
  const workspaceVoiceTypes = useMemo(() => {
    return getWorkspaceVoiceTypes(channel);
  }, [channel]);

  const workspaceFilterOptions = useMemo(() => {
    return getWorkspaceFilterOptions(channel);
  }, [channel]);

  const currentFilterLabel = useMemo(() => {
    return getVoiceTypeDisplayLabel(selectedVoiceFilter, channel);
  }, [selectedVoiceFilter, channel]);

  // Compute Voice Type counts for the current workspace (respects manual overrides)
  const voiceCounts = useMemo(() => {
    const counts: Record<string, number> = { all: leads.length };
    workspaceVoiceTypes.forEach((vt) => {
      if (vt) counts[vt] = 0;
    });
    leads.forEach((l) => {
      const effective = getEffectiveVoiceType(l, channel);
      if (effective) {
        counts[effective] = (counts[effective] || 0) + 1;
      }
    });
    return counts;
  }, [leads, workspaceVoiceTypes, channel]);

  // Requirement 4: Always order leads by ID from least to highest (1, 2, 3...)
  const sortedLeads = useMemo(() => {
    return [...leads].sort((a, b) => (a.numericId || 0) - (b.numericId || 0));
  }, [leads]);

  // Combined Voice Type & Search Query filter
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const isFiltered = selectedVoiceFilter !== 'all' || searchQuery.trim().length > 0;

  const filteredLeads = useMemo(() => {
    let result = sortedLeads;
    if (selectedVoiceFilter !== 'all') {
      result = result.filter((l) => getEffectiveVoiceType(l, channel) === selectedVoiceFilter);
    }
    if (deferredSearchQuery.trim()) {
      const q = deferredSearchQuery.toLowerCase();
      result = result.filter(
        (l) =>
          l.id.toLowerCase().includes(q) ||
          l.name.toLowerCase().includes(q) ||
          (l.link && l.link.toLowerCase().includes(q))
      );
    }
    return result;
  }, [sortedLeads, selectedVoiceFilter, deferredSearchQuery, channel]);

  // Deep-link focus: scroll to & highlight a lead navigated from the Evidence tab
  useEffect(() => {
    if (!focusedLeadId) return;
    const existsInWorkspace = leads.some((l) => l.id === focusedLeadId);
    if (!existsInWorkspace) {
      onClearFocusedLead?.();
      return;
    }

    const isVisible = filteredLeads.some((l) => l.id === focusedLeadId);
    if (!isVisible) {
      setSearchQuery('');
      setSelectedVoiceFilter('all');
      return;
    }

    setHighlightedLeadId(focusedLeadId);
    const rafId = requestAnimationFrame(() => {
      const rowEl = rowRefs.current[focusedLeadId];
      if (rowEl) {
        rowEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
    onClearFocusedLead?.();

    return () => cancelAnimationFrame(rafId);
  }, [focusedLeadId, leads, filteredLeads, onClearFocusedLead]);

  useEffect(() => {
    if (!highlightedLeadId) return;
    const timer = setTimeout(() => {
      setHighlightedLeadId(null);
    }, 3500);
    return () => clearTimeout(timer);
  }, [highlightedLeadId]);

  // Drag-and-drop ID reordering sensors & handlers
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 6,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const movableLeadIds = useMemo(() => {
    if (isFiltered) return [];
    return filteredLeads
      .filter((lead) => getLeadLockReason(lead) === null)
      .map((lead) => lead.id);
  }, [filteredLeads, isFiltered]);

  const { lockReasonMap, lockCounts } = useMemo(() => {
    const map = new Map<string, LeadLockReason>();
    let fixedCount = 0;
    let movableCount = 0;
    for (let i = 0; i < sortedLeads.length; i++) {
      const l = sortedLeads[i];
      const reason = getLeadLockReason(l);
      map.set(l.id, reason);
      if (reason !== null) fixedCount++;
      else movableCount++;
    }
    return { lockReasonMap: map, lockCounts: { fixedCount, movableCount } };
  }, [sortedLeads]);

  const handleDragStart = (_event: DragStartEvent) => {
    // Drag started
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id || isFiltered) return;

    const result = reorderChannelLeadsWithFixedLocks(
      leads,
      String(active.id),
      String(over.id),
      channel
    );

    if (result.movedLead && result.newId && result.oldId !== result.newId) {
      onUpdateLeads(result.reorderedLeads);
      setAddedToast(
        `Reordered "${result.movedLead.name}": ${result.oldId} → ${result.newId}`
      );
    }
  };

  const handleMoveLeadToNumber = useCallback(
    (leadId: string, targetNumber: number) => {
      const result = moveChannelLeadToNumericId(leadsRef.current, leadId, targetNumber, channel);
      if (result.movedLead && result.newId && result.oldId !== result.newId) {
        onUpdateLeads(result.reorderedLeads);
        setAddedToast(
          result.adjustedForLock && result.requestedId
            ? `Moved "${result.movedLead.name}": ${result.oldId} → ${result.newId} (${result.requestedId} is locked)`
            : `Moved "${result.movedLead.name}": ${result.oldId} → ${result.newId}`
        );
      }
    },
    [channel, onUpdateLeads]
  );

  const registerRowRef = useCallback((id: string, el: HTMLTableRowElement | null) => {
    rowRefs.current[id] = el;
  }, []);

  const handleOpenEvidence = useCallback((lead: ChannelLead) => {
    setEvidenceModalLead(lead);
  }, []);

  const handleExportLeadMd = useCallback(
    (lead: ChannelLead) => {
      const filename = exportSingleLeadMarkdown(lead, channel);
      setAddedToast(`Exported ${filename}`);
    },
    [channel]
  );

  // Keep Prompt Modal & textarea scroll stable on paste
  useLayoutEffect(() => {
    const pending = pendingPromptScrollRef.current;
    if (!pending) return;

    const restoreScroll = () => {
      if (promptTextareaRef.current) {
        if (pending.resetCaretToStart) {
          promptTextareaRef.current.setSelectionRange(0, 0);
        }
        promptTextareaRef.current.scrollTop = pending.textareaTop;
      }
      if (promptModalRef.current) {
        promptModalRef.current.scrollTop = pending.modalTop;
      }
      if (window.scrollY !== pending.windowY || window.scrollX !== pending.windowX) {
        window.scrollTo(pending.windowX, pending.windowY);
      }
    };

    restoreScroll();
    const rafId = requestAnimationFrame(() => {
      restoreScroll();
      pendingPromptScrollRef.current = null;
    });
    return () => cancelAnimationFrame(rafId);
  }, [rawPromptText]);

  // Reset scroll to top when opening Prompt Modal for a lead
  useLayoutEffect(() => {
    if (!editingPromptLead) return;
    if (promptTextareaRef.current) {
      promptTextareaRef.current.scrollTop = 0;
    }
    if (promptModalRef.current) {
      promptModalRef.current.scrollTop = 0;
    }
  }, [editingPromptLead?.id]);

  // Open Prompt Modal
  const handleOpenEditPrompt = useCallback((lead: ChannelLead) => {
    pendingPromptScrollRef.current = null;
    setEditingPromptLead(lead);
    const initialRawPrompt =
      lead.prompt ||
      lead.leadAnalysis ||
      (lead.customPitch && lead.customPitch !== lead.initialDM ? lead.customPitch : '') ||
      '';
    setRawPromptText(initialRawPrompt);
    setCopiedPrompt(false);
    setPastedPrompt(false);
    setPromptPasteError(null);
    setPromptSaveSuccess(false);
    setPromptDeletedFeedback(false);
  }, []);

  const getClipboardBlockedMessage = () => {
    const isIframe = typeof window !== 'undefined' && window.self !== window.top;
    return isIframe
      ? 'Preview iframe blocks clipboard read — press Ctrl+V now (works directly on your live site / full tab).'
      : 'Clipboard permission blocked — allow Clipboard in the address bar, or press Ctrl+V now.';
  };

  const handlePastePromptFromClipboard = async () => {
    setPromptPasteError(null);
    if (!navigator.clipboard?.readText) {
      setPromptPasteError(getClipboardBlockedMessage());
      promptTextareaRef.current?.focus({ preventScroll: true });
      return;
    }

    try {
      const clipboardText = await navigator.clipboard.readText();
      if (!clipboardText) {
        setPromptPasteError('Clipboard is empty.');
        return;
      }

      pendingPromptScrollRef.current = {
        textareaTop: 0,
        modalTop: promptModalRef.current?.scrollTop ?? 0,
        windowX: window.scrollX,
        windowY: window.scrollY,
        resetCaretToStart: true,
      };
      setRawPromptText(clipboardText);
      setPromptDeletedFeedback(false);
      setPastedPrompt(true);
      setTimeout(() => setPastedPrompt(false), 1800);
    } catch {
      setPromptPasteError(getClipboardBlockedMessage());
      promptTextareaRef.current?.focus({ preventScroll: true });
    }
  };

  const handlePromptPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    const isReplacingAllOrEmpty =
      el.value.length === 0 ||
      (el.selectionStart === 0 && el.selectionEnd === el.value.length);
    pendingPromptScrollRef.current = {
      textareaTop: isReplacingAllOrEmpty ? 0 : el.scrollTop,
      modalTop: promptModalRef.current?.scrollTop ?? 0,
      windowX: window.scrollX,
      windowY: window.scrollY,
      resetCaretToStart: isReplacingAllOrEmpty,
    };
  };

  const handleDeletePrompt = () => {
    if (!editingPromptLead) return;

    pendingPromptScrollRef.current = null;
    setRawPromptText('');
    setCopiedPrompt(false);
    setPromptSaveSuccess(false);

    const updated = leads.map((l) => {
      if (l.id === editingPromptLead.id) {
        return {
          ...l,
          prompt: undefined,
          leadAnalysis: undefined,
          analysisSavedAt: undefined,
          customPitch:
            l.customPitch && l.customPitch !== l.initialDM
              ? l.initialDM || ''
              : l.customPitch,
        };
      }
      return l;
    });

    onUpdateLeads(updated);
    setEditingPromptLead((prev) =>
      prev
        ? {
            ...prev,
            prompt: undefined,
            leadAnalysis: undefined,
            analysisSavedAt: undefined,
          }
        : null
    );
    setPromptDeletedFeedback(true);

    requestAnimationFrame(() => {
      if (promptTextareaRef.current) {
        promptTextareaRef.current.scrollTop = 0;
        promptTextareaRef.current.focus({ preventScroll: true });
      }
    });

    setTimeout(() => {
      setPromptDeletedFeedback(false);
    }, 2500);
  };

  const handleSavePrompt = () => {
    if (!editingPromptLead) return;

    const trimmedPrompt = rawPromptText.trim();
    const updated = leads.map((l) => {
      if (l.id === editingPromptLead.id) {
        return {
          ...l,
          prompt: trimmedPrompt || undefined,
          leadAnalysis: trimmedPrompt || undefined,
          analysisSavedAt: trimmedPrompt ? new Date().toISOString() : undefined,
          customPitch:
            !trimmedPrompt && l.customPitch && l.customPitch !== l.initialDM
              ? l.initialDM || ''
              : l.customPitch,
        };
      }
      return l;
    });

    onUpdateLeads(updated);
    setPromptDeletedFeedback(false);
    setPromptSaveSuccess(true);
    setTimeout(() => {
      setPromptSaveSuccess(false);
      setEditingPromptLead(null);
    }, 1000);
  };

  // Open Edit Sequence Modal (starts empty unless operator has written text)
  const handleOpenEditSequence = useCallback((lead: ChannelLead) => {
    setEditingLead(lead);
    setD0SubjectText(lead.d0_subject || '');
    setD0FactText(lead.d0_specific_fact || '');
    setCopiedSubject(false);
    setInitialDmText(lead.initialDM || lead.customPitch || '');
    setDay4Text(lead.followupDM_Day4 || lead.followupDM_Day7 || lead.followup3DM || '');
    setDay8Text(lead.followupDM_Day8 || lead.followupDM_Day14 || lead.followup7DM || '');
    setDay14Text(lead.breakupDM_Day14 || lead.breakupDM_Day30 || '');
    setPastedSequenceStep(null);
    setSequencePasteError(null);
    setSaveSuccess(false);
  }, []);

  const handleCopySubject = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    navigator.clipboard.writeText(trimmed);
    setCopiedSubject(true);
    setTimeout(() => setCopiedSubject(false), 1800);
  };

  const focusSequenceStep = (step: 'subject' | 'initial' | 'day4' | 'day8' | 'day14') => {
    if (step === 'subject') {
      d0SubjectRef.current?.focus({ preventScroll: true });
      return;
    }
    const targetRef =
      step === 'initial'
        ? initialDmRef
        : step === 'day4'
        ? day4Ref
        : step === 'day8'
        ? day8Ref
        : day14Ref;
    targetRef.current?.focus({ preventScroll: true });
  };

  const handlePasteSequenceStep = async (
    step: 'subject' | 'initial' | 'day4' | 'day8' | 'day14'
  ) => {
    setSequencePasteError(null);
    if (!navigator.clipboard?.readText) {
      setSequencePasteError(getClipboardBlockedMessage());
      focusSequenceStep(step);
      return;
    }

    try {
      const clipboardText = await navigator.clipboard.readText();
      if (!clipboardText) {
        setSequencePasteError('Clipboard is empty.');
        return;
      }

      if (step === 'subject') setD0SubjectText(clipboardText.replace(/\r?\n+/g, ' ').trim());
      else if (step === 'initial') setInitialDmText(clipboardText);
      else if (step === 'day4') setDay4Text(clipboardText);
      else if (step === 'day8') setDay8Text(clipboardText);
      else setDay14Text(clipboardText);

      setPastedSequenceStep(step);
      setTimeout(() => {
        setPastedSequenceStep((prev) => (prev === step ? null : prev));
      }, 1600);
    } catch {
      setSequencePasteError(getClipboardBlockedMessage());
      focusSequenceStep(step);
    }
  };

  const handleSaveSequence = () => {
    if (!editingLead) return;

    const isIgLead = channel === 'instagram' || editingLead.channel === 'instagram';
    const trimmedSubject = isIgLead ? '' : d0SubjectText.trim();
    const trimmedInitial = initialDmText.trim();
    const trimmedDay4 = isIgLead ? '' : day4Text.trim();
    const trimmedDay8 = isIgLead ? '' : day8Text.trim();
    const trimmedDay14 = isIgLead ? '' : day14Text.trim();

    // Instagram: single Day 0 DM only; Combined/Email: Day 0 Subject + all 4 sequence steps must have content
    const isAllWritten =
      trimmedSubject.length > 0 &&
      trimmedInitial.length > 0 &&
      trimmedDay4.length > 0 &&
      trimmedDay8.length > 0 &&
      trimmedDay14.length > 0;

    const isComplete = isIgLead ? trimmedInitial.length > 0 : isAllWritten;
    const hasAnyStep = isIgLead
      ? Boolean(trimmedInitial)
      : Boolean(trimmedSubject || trimmedInitial || trimmedDay4 || trimmedDay8 || trimmedDay14);
    const savedAtIso = hasAnyStep ? new Date().toISOString() : editingLead.pitchSavedAt;

    const updated = leads.map((l) => {
      if (l.id === editingLead.id) {
        return {
          ...l,
          d0_subject: isIgLead ? l.d0_subject : (trimmedSubject || undefined),
          initialDM: trimmedInitial,
          customPitch: trimmedInitial,
          stagedDmMiniPitch: trimmedInitial,
          followupDM_Day4: isIgLead ? l.followupDM_Day4 : trimmedDay4,
          followupDM_Day7: isIgLead ? l.followupDM_Day7 : trimmedDay4,
          followup3DM: isIgLead ? l.followup3DM : trimmedDay4,
          followupDM_Day8: isIgLead ? l.followupDM_Day8 : trimmedDay8,
          followupDM_Day14: isIgLead ? l.followupDM_Day14 : trimmedDay8,
          followup7DM: isIgLead ? l.followup7DM : trimmedDay8,
          breakupDM_Day14: isIgLead ? l.breakupDM_Day14 : trimmedDay14,
          breakupDM_Day30: isIgLead ? l.breakupDM_Day30 : trimmedDay14,
          d0_specific_fact: isIgLead ? (d0FactText.trim() || undefined) : l.d0_specific_fact,
          pitchSavedAt: savedAtIso,
          isSequenceConfigured: isComplete,
        };
      }
      return l;
    });

    onUpdateLeads(updated);
    setSaveSuccess(true);
    setTimeout(() => {
      setSaveSuccess(false);
      setEditingLead(null);
    }, 1200);
  };

  const toggleSelectLead = useCallback((id: string) => {
    setSelectedLeadIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const allFilteredSelected =
    filteredLeads.length > 0 && filteredLeads.every((l) => selectedLeadIds.has(l.id));

  const toggleSelectAllFiltered = () => {
    setSelectedLeadIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        filteredLeads.forEach((l) => next.delete(l.id));
      } else {
        filteredLeads.forEach((l) => next.add(l.id));
      }
      return next;
    });
  };

  const finalizeSoftDelete = (
    toArchive: ChannelLead[],
    ids: string[],
    choice: 'keep_running' | 'cancel_cadence',
    cancelReason?: string
  ) => {
    if (toArchive.length === 0) return;

    const todayStr = getLocalTodayStr();
    const obligation = getOrCreateObligation(todayStr);
    if (obligation.status === 'locked') {
      const scheduledTodayCount = toArchive.filter(
        (l) => !l.initialSentDate && l.scheduledDate === todayStr
      ).length;
      if (scheduledTodayCount > 0) {
        recordMidDayRemoval(todayStr, scheduledTodayCount);
      }
    }

    const idSet = new Set(ids);
    archiveLeadsWithChoice(toArchive, channel, choice, cancelReason);
    const remaining = removeAndResequenceActiveLeads(leadsRef.current, idSet, channel);
    onUpdateLeads(remaining);

    setSelectedLeadIds((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => next.delete(id));
      return next;
    });

    if (toArchive.length === 1) {
      setBackstageToast(
        choice === 'cancel_cadence'
          ? `Archived "${toArchive[0].name}" (${toArchive[0].id}) & cancelled future follow-up cadence.`
          : `Archived "${toArchive[0].name}" (${toArchive[0].id}) to Backstage (cadence preserved).`
      );
    } else {
      setBackstageToast(
        choice === 'cancel_cadence'
          ? `Archived ${toArchive.length} leads to Backstage & cancelled their follow-up cadences.`
          : `Moved ${toArchive.length} leads to Backstage. Restore anytime from 🗑️ Backstage.`
      );
    }
  };

  const handleSoftDeleteLeads = useCallback(
    (ids: string[]) => {
      const idSet = new Set(ids);
      const toArchive = leadsRef.current.filter((l) => idSet.has(l.id));
      if (toArchive.length === 0) return;

      if (toArchive.some((l) => hasLeadSentHistory(l))) {
        setPendingArchiveModal({
          leadsToArchive: toArchive,
          ids,
          cancelReason: 'Cancelled by operator',
        });
        return;
      }

      finalizeSoftDelete(toArchive, ids, 'keep_running');
    },
    [channel, onUpdateLeads]
  );

  const handleDeleteLead = useCallback(
    (id: string) => {
      handleSoftDeleteLeads([id]);
    },
    [handleSoftDeleteLeads]
  );

  const handleCopyPrompt = (text: string) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopiedPrompt(true);
    setTimeout(() => setCopiedPrompt(false), 2000);
  };

  // Batch import handler with normalized duplicate detection across active + Backstage + dispatchLog
  const handleBatchImportText = (rawText: string) => {
    const lines = rawText.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) {
      setBatchError('Please paste at least one lead link or line.');
      return;
    }

    let currentList = [...leads];
    let addedCount = 0;
    let mergedCount = 0;
    let duplicateCount = 0;

    for (const line of lines) {
      const parts = line.split(',').map((p) => p.trim());
      if (parts.length === 0 || !parts[0]) continue;

      let rawUrl = parts[0];
      let customName = '';
      let detectedFb: string | undefined = undefined;
      let detectedEmail: string | undefined = undefined;

      if (channel === 'combined') {
        for (const part of parts) {
          const ch = detectLinkChannel(part);
          if (ch === 'facebook' && !detectedFb) {
            detectedFb = part;
          } else if (ch === 'email' && !detectedEmail) {
            detectedEmail = part;
          } else if (!customName && !part.startsWith('http') && !part.includes('/') && !part.includes('@')) {
            customName = part;
          }
        }
        if (!detectedFb && !detectedEmail) {
          if (parts[0].includes('@')) detectedEmail = parts[0];
          else detectedFb = parts[0];
          customName = parts[1] || '';
        } else if (!customName && parts.length > 2) {
          customName = parts[parts.length - 1];
        }
        rawUrl = detectedFb || detectedEmail || parts[0];
      } else {
        customName = parts[1] || '';
      }

      const businessName = customName || extractSuggestedName(rawUrl);

      const duplicateFb = detectedFb ? findDuplicateLead(detectedFb, currentList) : undefined;
      const duplicateEmail = detectedEmail ? findDuplicateLead(detectedEmail, currentList) : undefined;
      const duplicateUrl = findDuplicateLead(rawUrl, currentList);

      const normCheck = findNormalizedDuplicateMatches(
        {
          name: businessName,
          link: rawUrl,
          platformLink: rawUrl,
          email: detectedEmail,
          facebook: detectedFb,
          instagram: channel === 'instagram' ? rawUrl : undefined,
        },
        {
          activeCombined: channel === 'combined' ? currentList : undefined,
          activeInstagram: channel === 'instagram' ? currentList : undefined,
        }
      );

      const hostileMatch = getHostileSuppressedMatch({
        name: businessName,
        link: rawUrl,
        platformLink: rawUrl,
        email: detectedEmail,
        facebook: detectedFb,
        instagram: channel === 'instagram' ? rawUrl : undefined,
      });

      if (hostileMatch) {
        duplicateCount++;
        continue;
      }

      if (duplicateFb || duplicateEmail || duplicateUrl || normCheck.hasMatch) {
        // If matched to an active lead in THIS workspace, merge metadata cleanly WITHOUT resetting sent dates
        const activeTarget =
          duplicateFb ||
          duplicateEmail ||
          duplicateUrl ||
          normCheck.activeMatches.find((m) => m.channel === channel);

        if (activeTarget) {
          currentList = currentList.map((item) =>
            item.id === activeTarget.id
              ? mergeLeadIntoExisting(item, {
                  email: detectedEmail,
                  facebook: detectedFb,
                  instagram: channel === 'instagram' ? rawUrl : undefined,
                })
              : item
          );
          mergedCount++;
        } else {
          duplicateCount++;
        }
        continue;
      }

      const nextIdData = getNextLeadId(channel, currentList);
      const assignedScheduleDate = getNextAvailableScheduleDate(currentList, channel);
      const isEmailOnly = channel !== 'instagram' && !detectedFb;

      const nowIso = new Date().toISOString();
      const newLead: ChannelLead = {
        id: nextIdData.id,
        numericId: nextIdData.numericId,
        name: businessName,
        link: rawUrl,
        platformLink: rawUrl,
        facebook: detectedFb,
        email: detectedEmail,
        channel,
        system_version: resolveLeadSystemVersion({
          scheduledDate: assignedScheduleDate,
          createdAt: nowIso,
        }),
        voiceType: getStrictVoiceTypeForId(nextIdData.numericId, channel),
        isVoiceTypeOverridden: false,
        scheduledDate: assignedScheduleDate,
        sortOrder: currentList.length,
        createdAt: nowIso,
        warmupStatus: isEmailOnly ? 'warmed' : 'locked',
        isWarmedUp: isEmailOnly,
      };

      currentList.push(newLead);
      addedCount++;
    }

    if (duplicateCount > 0 || mergedCount > 0) {
      playWarningChime();
      const parts: string[] = [];
      if (mergedCount > 0) {
        parts.push(`${mergedCount} existing ${mergedCount === 1 ? 'lead' : 'leads'} merged cleanly (sent dates preserved)`);
      }
      if (duplicateCount > 0) {
        parts.push(`${duplicateCount} historical/archived ${duplicateCount === 1 ? 'duplicate was' : 'duplicates were'} blocked to prevent D0 re-pitching`);
      }
      setDuplicateAlert({
        message: parts.join(' · '),
        timestamp: Date.now(),
      });
    }

    if (addedCount > 0 || mergedCount > 0) {
      const recalculated = recalculateAllVoiceTypes(currentList, channel);
      onUpdateLeads(recalculated);
      setIsBatchModalOpen(false);
      setBatchInputText('');
      setBatchError(null);
      if (addedCount > 0) {
        setAddedToast(
          `Imported ${addedCount} ${addedCount === 1 ? 'lead' : 'leads'} into ${getChannelLabel(channel)}${mergedCount > 0 ? ` & merged ${mergedCount}` : ''}.`
        );
      }
    } else if (duplicateCount === 0) {
      setBatchError('No valid leads found to import.');
    }
  };

  // Preview next ID, strict Type, and next available schedule slot for Manual Add modal
  const nextLeadPreview = useMemo(() => {
    const nextIdData = getNextLeadId(channel, leads);
    const voiceType = getStrictVoiceTypeForId(nextIdData.numericId, channel);
    const nextDate = getNextAvailableScheduleDate(leads, channel);
    return {
      ...nextIdData,
      voiceType,
      voiceLabel: getVoiceTypeDisplayLabel(voiceType, channel),
      nextDate,
    };
  }, [channel, leads]);

  // Live duplicate scan across all active leads in THIS workspace (links, emails, handles, & names)
  const workspaceDuplicateGroups = useMemo(
    () => findChannelDuplicateGroups(leads),
    [leads]
  );

  const redundantDuplicateCount = useMemo(
    () => workspaceDuplicateGroups.reduce((sum, g) => sum + (g.leads.length - 1), 0),
    [workspaceDuplicateGroups]
  );

  // Live inline duplicate check while typing/pasting inside the Add Lead modal (Combined & Instagram)
  const liveManualDuplicate = useMemo(() => {
    if (!isAddModalOpen) return null;
    const trimmedName = manualName.trim();
    const trimmedCity = manualCity.trim();
    const igInput = channel === 'instagram' ? manualIgLink.trim() : '';
    const fbInput = channel !== 'instagram' ? manualFbLink.trim() : '';
    const rawEmailInput = manualEmail.trim();
    const cleanedEmail = rawEmailInput ? extractCleanEmail(rawEmailInput) || undefined : undefined;
    const rawPrimaryLink = channel === 'instagram' ? igInput : fbInput || cleanedEmail || '';

    const hasSignal = Boolean(
      (trimmedName && trimmedName.length >= 3) ||
        (igInput && igInput.length >= 3) ||
        (fbInput && fbInput.length >= 8) ||
        cleanedEmail
    );
    if (!hasSignal) return null;

    const match = findNormalizedDuplicateMatches(
      {
        name: trimmedName || undefined,
        city: trimmedCity || undefined,
        link: rawPrimaryLink || undefined,
        platformLink: rawPrimaryLink || undefined,
        instagram: igInput || undefined,
        facebook: fbInput || undefined,
        email: cleanedEmail,
      },
      {
        activeCombined: channel === 'combined' ? leads : undefined,
        activeInstagram: channel === 'instagram' ? leads : undefined,
      }
    );

    const hostile = getHostileSuppressedMatch({
      name: trimmedName || undefined,
      city: trimmedCity || undefined,
      link: rawPrimaryLink || undefined,
      platformLink: rawPrimaryLink || undefined,
      instagram: igInput || undefined,
      facebook: fbInput || undefined,
      email: cleanedEmail,
    });

    if (hostile) {
      return {
        isHostile: true as const,
        message: `Blocked (Hostile): "${hostile.name}" (${hostile.id}) is permanently suppressed across both channels.`,
        match: null,
      };
    }

    if (!match.hasMatch) return null;

    return {
      isHostile: false as const,
      message: match.summaryReason || 'Duplicate lead detected.',
      match,
      incoming: {
        email: cleanedEmail,
        facebook: fbInput || undefined,
        instagram: igInput || undefined,
        city: trimmedCity || undefined,
        prompt: manualPrompt.trim() || undefined,
        leadAnalysis: manualPrompt.trim() || undefined,
      },
    };
  }, [
    isAddModalOpen,
    channel,
    manualName,
    manualCity,
    manualIgLink,
    manualFbLink,
    manualEmail,
    manualPrompt,
    leads,
  ]);

  const applyDuplicateMerges = useCallback(
    (mergeSpecs: Array<{ keepLeadId: string; duplicateIds: string[] }>) => {
      if (mergeSpecs.length === 0) return;

      let workingLeads = [...leadsRef.current];
      const allExtraLeadsToArchive: ChannelLead[] = [];
      const allDuplicateIds = new Set<string>();

      for (const spec of mergeSpecs) {
        const kept = workingLeads.find((l) => l.id === spec.keepLeadId);
        if (!kept) continue;
        const extras = workingLeads.filter(
          (l) => l.id !== spec.keepLeadId && spec.duplicateIds.includes(l.id)
        );
        if (extras.length === 0) continue;

        const merged = mergeChannelDuplicateIntoKept(kept, extras);
        workingLeads = workingLeads.map((l) => (l.id === kept.id ? merged : l));
        extras.forEach((e) => {
          allExtraLeadsToArchive.push(e);
          allDuplicateIds.add(e.id);
        });
      }

      if (allDuplicateIds.size === 0) return;

      // Preserve history in Backstage safely without letting duplicate cadence keep firing
      archiveLeadsWithChoice(
        allExtraLeadsToArchive,
        channel,
        'cancel_cadence',
        'Merged duplicate'
      );

      const resequenced = removeAndResequenceActiveLeads(
        workingLeads,
        allDuplicateIds,
        channel
      );
      const recalculated = recalculateAllVoiceTypes(resequenced, channel);
      onUpdateLeads(recalculated);
      setSelectedLeadIds((prev) => {
        const next = new Set(prev);
        allDuplicateIds.forEach((id) => next.delete(id));
        return next;
      });
      setAddedToast(
        `Merged ${allDuplicateIds.size} duplicate ${
          allDuplicateIds.size === 1 ? 'copy' : 'copies'
        } cleanly — sent dates, links, prompts & screenshots preserved.`
      );
    },
    [channel, onUpdateLeads]
  );

  const handleMergeDuplicateGroup = useCallback(
    (keepLeadId: string, duplicateIds: string[]) => {
      applyDuplicateMerges([{ keepLeadId, duplicateIds }]);
    },
    [applyDuplicateMerges]
  );

  const handleMergeAllDuplicateGroups = useCallback(
    (preferredKeeps: Record<string, string>) => {
      const specs = workspaceDuplicateGroups.map((g) => {
        const keepId = preferredKeeps[g.key] || g.recommendedKeepId;
        const validKeepId = g.leads.some((l) => l.id === keepId) ? keepId : g.leads[0].id;
        return {
          keepLeadId: validKeepId,
          duplicateIds: g.leads.filter((l) => l.id !== validKeepId).map((l) => l.id),
        };
      });
      applyDuplicateMerges(specs);
    },
    [workspaceDuplicateGroups, applyDuplicateMerges]
  );

  const handleOpenAddModal = () => {
    setManualName('');
    setManualIgLink('');
    setManualFbLink('');
    setManualEmail('');
    setManualCity('');
    setManualPricePair('');
    setManualPrompt('');
    setManualAutoSchedule(true);
    setManualError(null);
    setIsAddModalOpen(true);
  };

  const handleManualAddLead = (e: React.FormEvent) => {
    e.preventDefault();
    setManualError(null);

    const trimmedName = manualName.trim();
    const trimmedCity = manualCity.trim();
    const trimmedPrompt = manualPrompt.trim();

    let rawPrimaryLink = '';
    let instagramField: string | undefined = undefined;
    let facebookField: string | undefined = undefined;
    let emailField: string | undefined = undefined;

    if (channel === 'instagram') {
      const igInput = manualIgLink.trim();
      if (!igInput) {
        setManualError({ message: 'Please enter an Instagram handle (e.g. @bistro) or profile URL.' });
        return;
      }

      const validation = validateChannelLink(igInput, 'instagram');
      if (!validation.isValid) {
        setManualError({
          message: validation.errorMessage || 'Please enter a valid Instagram link or @handle.',
          detectedChannel: validation.detectedChannel === 'facebook' || validation.detectedChannel === 'email' ? 'combined' : validation.detectedChannel,
        });
        return;
      }

      instagramField = igInput;
      rawPrimaryLink = igInput;

      // Optional email on IG lead (used by Blind Rule on Day 8 / Day 14)
      const rawEmailInput = manualEmail.trim();
      if (rawEmailInput) {
        const cleaned = extractCleanEmail(rawEmailInput);
        if (!cleaned) {
          setManualError({ message: 'The optional email address you entered is not valid. Please check it or leave it blank.' });
          return;
        }
        emailField = cleaned;
      }
    } else {
      // Combined Outreach (Facebook and/or Email)
      const fbInput = manualFbLink.trim();
      const rawEmailInput = manualEmail.trim();

      if (!fbInput && !rawEmailInput) {
        setManualError({ message: 'Please enter at least a Facebook Page URL or an Email address.' });
        return;
      }

      if (fbInput) {
        const detectedFb = detectLinkChannel(fbInput);
        if (detectedFb === 'instagram') {
          setManualError({
            message: 'Error: This is an Instagram link. Switch to the Instagram workspace to add Instagram leads.',
            detectedChannel: 'instagram',
          });
          return;
        }
        if (detectedFb === 'email') {
          setManualError({
            message: 'You entered an email address in the Facebook URL field. Please put emails in the Email Address box below.',
          });
          return;
        }
        facebookField = fbInput;
      }

      if (rawEmailInput) {
        const detectedEm = detectLinkChannel(rawEmailInput);
        if (detectedEm === 'instagram') {
          setManualError({
            message: 'Error: This is an Instagram link. Switch to the Instagram workspace to add Instagram leads.',
            detectedChannel: 'instagram',
          });
          return;
        }
        const cleanedEmail = extractCleanEmail(rawEmailInput);
        if (!cleanedEmail) {
          setManualError({ message: 'Please enter a valid email address (e.g. contact@restaurant.com).' });
          return;
        }
        emailField = cleanedEmail;
      }

      rawPrimaryLink = facebookField || emailField || '';
    }

    const businessName = trimmedName || extractSuggestedName(rawPrimaryLink);

    // Duplicate protection across active leads, Backstage archive, and immutable dispatchLog
    const dupPrimary = rawPrimaryLink ? findDuplicateLead(rawPrimaryLink, leads) : undefined;
    const dupFb = facebookField ? findDuplicateLead(facebookField, leads) : undefined;
    const dupEmail = emailField ? findDuplicateLead(emailField, leads) : undefined;
    const existingDup = dupPrimary || dupFb || dupEmail;

    const normDup = findNormalizedDuplicateMatches(
      {
        name: businessName,
        city: trimmedCity,
        link: rawPrimaryLink,
        platformLink: rawPrimaryLink,
        email: emailField,
        facebook: facebookField,
        instagram: instagramField,
      },
      {
        activeCombined: channel === 'combined' ? leads : undefined,
        activeInstagram: channel === 'instagram' ? leads : undefined,
      }
    );

    const hostileMatch = getHostileSuppressedMatch({
      name: businessName,
      city: trimmedCity,
      link: rawPrimaryLink,
      platformLink: rawPrimaryLink,
      email: emailField,
      facebook: facebookField,
      instagram: instagramField,
    });

    if (hostileMatch) {
      playWarningChime();
      setManualError({
        message: `Permanent Suppression Blocked: "${hostileMatch.name}" (${hostileMatch.id}) is marked HOSTILE and blocked across both channels.`,
      });
      return;
    }

    if (existingDup || normDup.hasMatch) {
      playWarningChime();
      setManualError({
        message: existingDup
          ? `Duplicate Blocked: Already in ${getChannelLabel(channel)} as ${existingDup.id} (${existingDup.name}).`
          : `Duplicate / Prior Outreach Guard: ${normDup.summaryReason}`,
        duplicateMatch: normDup,
        pendingIncoming: {
          email: emailField,
          facebook: facebookField,
          instagram: instagramField,
          city: trimmedCity || undefined,
          prompt: trimmedPrompt || undefined,
          leadAnalysis: trimmedPrompt || undefined,
        },
      });
      return;
    }

    const nextIdData = getNextLeadId(channel, leads);
    const assignedScheduleDate = manualAutoSchedule
      ? getNextAvailableScheduleDate(leads, channel)
      : undefined;

    const nowIso = new Date().toISOString();
    const isEmailOnly = channel !== 'instagram' && !facebookField;

    const newLead: ChannelLead = {
      id: nextIdData.id,
      numericId: nextIdData.numericId,
      name: businessName,
      link: rawPrimaryLink,
      platformLink: rawPrimaryLink,
      instagram: instagramField,
      facebook: facebookField,
      email: emailField,
      hasInvalidEmail: false,
      city: trimmedCity || undefined,
      channel,
      system_version: resolveLeadSystemVersion({
        scheduledDate: assignedScheduleDate,
        createdAt: nowIso,
      }),
      verifiedPricePair: channel !== 'instagram' ? (manualPricePair.trim() || undefined) : undefined,
      voiceType: getStrictVoiceTypeForId(nextIdData.numericId, channel),
      isVoiceTypeOverridden: false,
      scheduledDate: assignedScheduleDate,
      sortOrder: leads.length,
      createdAt: nowIso,
      warmupStatus: isEmailOnly ? 'warmed' : 'locked',
      isWarmedUp: isEmailOnly,
      prompt: trimmedPrompt || undefined,
      leadAnalysis: trimmedPrompt || undefined,
      analysisSavedAt: trimmedPrompt ? nowIso : undefined,
      initialDM: '',
      customPitch: '',
      stagedDmMiniPitch: '',
      followupDM_Day4: '',
      followupDM_Day7: '',
      followup3DM: '',
      followupDM_Day8: '',
      followupDM_Day14: '',
      followup7DM: '',
      breakupDM_Day14: '',
      breakupDM_Day30: '',
      isSequenceConfigured: false,
    };

    const recalculated = recalculateAllVoiceTypes([...leads, newLead], channel);
    onUpdateLeads(recalculated);
    setIsAddModalOpen(false);
    setManualError(null);
    setAddedToast(
      assignedScheduleDate
        ? `Added ${newLead.id} (${newLead.name}) · Auto-scheduled for ${assignedScheduleDate}`
        : `Added ${newLead.id} (${newLead.name}) to ${getChannelLabel(channel)}`
    );
  };

  const handleMergeManualDuplicate = () => {
    if (!manualError?.duplicateMatch?.bestMatch || !manualError.pendingIncoming) return;
    const match = manualError.duplicateMatch.bestMatch;

    if (match.isArchived && match.archiveUid) {
      const restored = restoreLeadsFromBackstage([match.archiveUid]);
      const targetCh = channel === 'instagram' ? 'instagram' : 'combined';
      const updatedList = (targetCh === 'instagram' ? restored.updatedInstagram : restored.updatedCombined).map((l) =>
        l.name === match.name && l.initialSentDate === match.initialSentDate
          ? mergeLeadIntoExisting(l, manualError.pendingIncoming!)
          : l
      );
      onUpdateLeads(updatedList);
      setIsAddModalOpen(false);
      setManualError(null);
      setAddedToast(`Restored & merged "${match.name}" with sent dates preserved.`);
      return;
    }

    if (match.channel === channel) {
      const updatedList = leads.map((l) =>
        l.id === match.id ? mergeLeadIntoExisting(l, manualError.pendingIncoming!) : l
      );
      onUpdateLeads(updatedList);
      setIsAddModalOpen(false);
      setManualError(null);
      setAddedToast(`Merged new contact details into ${match.id} (${match.name}) without resetting sent dates.`);
    }
  };

  const handlePitchJsonFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setPitchImportError(null);
    setPitchImportToast(null);
    setIsImportingPitches(true);
    setPitchImportProgress({ processed: 0, total: 0 });

    try {
      const jsonText = await file.text();
      const combinedList =
        channel === 'combined' ? leadsRef.current : loadChannelLeads('combined');
      const instagramList =
        channel === 'instagram' ? leadsRef.current : loadChannelLeads('instagram');

      const result = await importPitchesFromJsonText(
        jsonText,
        combinedList,
        instagramList,
        (processed, total) => {
          setPitchImportProgress({ processed, total });
        }
      );

      if (!result.ok) {
        setPitchImportError(result.error);
        return;
      }

      if (channel === 'combined') {
        if (result.instagramChanged) {
          saveChannelLeads('instagram', result.updatedInstagramLeads);
        }
        if (result.combinedChanged) {
          onUpdateLeads(result.updatedCombinedLeads);
        }
      } else if (channel === 'instagram') {
        if (result.combinedChanged) {
          saveChannelLeads('combined', result.updatedCombinedLeads);
        }
        if (result.instagramChanged) {
          onUpdateLeads(result.updatedInstagramLeads);
        }
      } else {
        if (result.combinedChanged) {
          saveChannelLeads('combined', result.updatedCombinedLeads);
        }
        if (result.instagramChanged) {
          saveChannelLeads('instagram', result.updatedInstagramLeads);
        }
      }

      setPitchImportToast({
        summaryMessage: result.summaryMessage,
        skippedLogs: result.skippedLogs,
        showDetails: false,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to read JSON file.';
      setPitchImportError(`Failed to import pitches: ${msg}`);
    } finally {
      setIsImportingPitches(false);
      setPitchImportProgress(null);
    }
  };

  return (
    <div className="space-y-6">
      <input
        ref={pitchJsonInputRef}
        type="file"
        accept=".json,application/json"
        onChange={handlePitchJsonFileChange}
        className="hidden"
        aria-label="Import Pitches JSON file"
      />
      {/* Toast Alert */}
      {duplicateAlert && (
        <div
          role="alert"
          aria-live="assertive"
          className="fixed top-5 right-5 z-50 max-w-lg w-[calc(100vw-2.5rem)] rounded-2xl border border-rose-500/50 bg-rose-950/95 p-4 text-xs sm:text-sm font-semibold text-rose-100 shadow-2xl shadow-rose-950/60 backdrop-blur-md animate-in slide-in-from-top-3 flex items-start gap-3"
        >
          <AlertCircle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
          <div className="flex-1 space-y-2">
            <p className="leading-snug">{duplicateAlert.message}</p>
            {duplicateAlert.detectedChannel && onNavigateToChannel && (
              <button
                type="button"
                onClick={() => {
                  onNavigateToChannel(duplicateAlert.detectedChannel!);
                  setDuplicateAlert(null);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold transition shadow-sm cursor-pointer"
              >
                <span>Switch to {getChannelLabel(duplicateAlert.detectedChannel)} Workspace</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setDuplicateAlert(null)}
            className="text-rose-400 hover:text-white p-1 rounded-lg transition-colors cursor-pointer shrink-0"
            aria-label="Dismiss alert"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Success Toast Banner for Manual Add */}
      {addedToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-5 right-5 z-50 max-w-lg w-[calc(100vw-2.5rem)] rounded-2xl border border-emerald-500/50 bg-emerald-950/95 p-4 text-xs sm:text-sm font-semibold text-emerald-100 shadow-2xl shadow-emerald-950/60 backdrop-blur-md animate-in slide-in-from-top-3 flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
            <span>{addedToast}</span>
          </div>
          <button
            type="button"
            onClick={() => setAddedToast(null)}
            className="text-emerald-400 hover:text-white p-1 rounded-lg transition-colors cursor-pointer shrink-0"
            aria-label="Dismiss confirmation"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Soft Delete -> Backstage Toast Banner */}
      {backstageToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-5 right-5 z-50 max-w-lg w-[calc(100vw-2.5rem)] rounded-2xl border border-amber-500/40 bg-slate-900/95 p-4 text-xs sm:text-sm font-semibold text-slate-100 shadow-2xl shadow-black/70 backdrop-blur-md animate-in slide-in-from-top-3 flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5 flex-1">
            <Trash2 className="w-5 h-5 text-amber-400 shrink-0" />
            <span className="leading-snug">{backstageToast}</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {onNavigateToBackstage && (
              <button
                type="button"
                onClick={() => {
                  setBackstageToast(null);
                  onNavigateToBackstage();
                }}
                className="px-2.5 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/35 text-amber-200 text-xs font-bold transition cursor-pointer whitespace-nowrap"
              >
                Open Backstage
              </button>
            )}
            <button
              type="button"
              onClick={() => setBackstageToast(null)}
              className="text-slate-400 hover:text-white p-1 rounded-lg transition-colors cursor-pointer shrink-0"
              aria-label="Dismiss notification"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Bulk Pitch JSON Import Progress Banner */}
      {isImportingPitches && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-5 right-5 z-50 max-w-md w-[calc(100vw-2.5rem)] rounded-2xl border border-indigo-500/40 bg-slate-900/95 p-4 text-xs sm:text-sm font-semibold text-indigo-100 shadow-2xl shadow-black/70 backdrop-blur-md space-y-2"
        >
          <div className="flex items-center gap-2.5">
            <Loader2 className="w-4 h-4 text-indigo-400 animate-spin shrink-0" />
            <span>
              Importing pitches from JSON
              {pitchImportProgress && pitchImportProgress.total > 0
                ? ` (${pitchImportProgress.processed} / ${pitchImportProgress.total})`
                : '...'}
            </span>
          </div>
          {pitchImportProgress && pitchImportProgress.total > 0 && (
            <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-indigo-500 transition-all duration-150"
                style={{
                  width: `${Math.min(
                    100,
                    Math.round((pitchImportProgress.processed / pitchImportProgress.total) * 100)
                  )}%`,
                }}
              />
            </div>
          )}
        </div>
      )}

      {/* Bulk Pitch JSON Import Error Alert */}
      {pitchImportError && (
        <div
          role="alert"
          aria-live="assertive"
          className="fixed top-5 right-5 z-50 max-w-lg w-[calc(100vw-2.5rem)] rounded-2xl border border-rose-500/50 bg-rose-950/95 p-4 text-xs sm:text-sm font-semibold text-rose-100 shadow-2xl shadow-rose-950/60 backdrop-blur-md animate-in slide-in-from-top-3 flex items-start gap-3"
        >
          <AlertCircle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
          <p className="flex-1 leading-snug">{pitchImportError}</p>
          <button
            type="button"
            onClick={() => setPitchImportError(null)}
            className="text-rose-400 hover:text-white p-1 rounded-lg transition-colors cursor-pointer shrink-0"
            aria-label="Dismiss import error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Bulk Pitch JSON Import Summary Toast */}
      {pitchImportToast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed top-5 right-5 z-50 max-w-lg w-[calc(100vw-2.5rem)] rounded-2xl border p-4 text-xs sm:text-sm font-semibold shadow-2xl backdrop-blur-md animate-in slide-in-from-top-3 space-y-2.5 ${
            pitchImportToast.skippedLogs.length > 0
              ? 'border-amber-500/45 bg-slate-900/95 text-slate-100 shadow-black/75'
              : 'border-emerald-500/50 bg-emerald-950/95 text-emerald-100 shadow-emerald-950/60'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 flex-1">
              <CheckCircle2
                className={`w-5 h-5 shrink-0 mt-0.5 ${
                  pitchImportToast.skippedLogs.length > 0 ? 'text-amber-400' : 'text-emerald-400'
                }`}
              />
              <div className="space-y-1">
                <p className="leading-snug">{pitchImportToast.summaryMessage}</p>
                {pitchImportToast.skippedLogs.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setPitchImportToast((prev) =>
                        prev ? { ...prev, showDetails: !prev.showDetails } : null
                      )
                    }
                    className="text-[11px] font-mono text-amber-300 hover:text-amber-200 underline underline-offset-2 cursor-pointer"
                  >
                    {pitchImportToast.showDetails
                      ? 'Hide skipped log'
                      : `View skipped log (${pitchImportToast.skippedLogs.length})`}
                  </button>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setPitchImportToast(null)}
              className="text-slate-400 hover:text-white p-1 rounded-lg transition-colors cursor-pointer shrink-0"
              aria-label="Dismiss import summary"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {pitchImportToast.showDetails && pitchImportToast.skippedLogs.length > 0 && (
            <ul className="max-h-40 overflow-y-auto rounded-xl bg-slate-950/80 border border-white/10 p-2.5 space-y-1 text-[11px] font-mono font-normal text-slate-300">
              {pitchImportToast.skippedLogs.map((entry, idx) => (
                <li key={`${entry.leadId}-${idx}`} className="leading-snug">
                  • {entry.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Toolbar: Closed-System Notice & Manual Add / Batch / Search Bar */}
      <div className="relative z-30 rounded-2xl border border-white/[0.08] bg-slate-900/60 p-4 sm:p-5 backdrop-blur-sm shadow-xl space-y-4">
        <div className="p-3.5 rounded-xl bg-indigo-950/30 border border-indigo-500/20 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-4 h-4 text-indigo-400 shrink-0" />
            <span className="text-slate-300 font-medium">
              <strong className="text-indigo-200">Closed-System CRM:</strong> Leads ordered chronologically by ID (1, 2, 3...). Profile links are hidden to enforce Warm-Up discipline.{' '}
              {channel === 'instagram'
                ? 'Write your single-touch Day 0 Initial DM below (no follow-ups on Instagram).'
                : 'Write and configure your 4-step sequence below.'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleOpenAddModal}
              className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold transition cursor-pointer flex items-center gap-1.5 shadow-lg shadow-emerald-600/30 text-xs shrink-0 active:scale-95"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Lead</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setBatchInputText('');
                setBatchError(null);
                setIsBatchModalOpen(true);
              }}
              className="px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold transition cursor-pointer flex items-center gap-1.5 shadow-lg shadow-indigo-600/30 text-xs shrink-0 active:scale-95"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Batch Import</span>
            </button>
            <button
              type="button"
              disabled={isImportingPitches}
              onClick={() => pitchJsonInputRef.current?.click()}
              title="Bulk-import Day 0/4/8/14 pitches and D0 specific facts from a JSON file"
              className="px-3.5 py-1.5 rounded-xl border border-purple-500/35 bg-purple-600/20 hover:bg-purple-600/35 disabled:opacity-50 text-purple-100 font-semibold transition cursor-pointer flex items-center gap-1.5 shadow-lg shadow-purple-950/30 text-xs shrink-0 active:scale-95"
            >
              {isImportingPitches ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-purple-300" />
              ) : (
                <FileCode className="w-3.5 h-3.5 text-purple-300" />
              )}
              <span>{isImportingPitches ? 'Importing...' : 'Import Pitches (JSON)'}</span>
            </button>
            <button
              type="button"
              onClick={() => setIsDuplicateFinderOpen(true)}
              title="Scan all leads in this workspace for duplicates by Facebook link, Email, Instagram handle, URL, or Business Name"
              className={`px-3.5 py-1.5 rounded-xl border font-semibold transition cursor-pointer flex items-center gap-1.5 shadow-lg text-xs shrink-0 active:scale-95 ${
                redundantDuplicateCount > 0
                  ? 'border-amber-500/45 bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 shadow-amber-950/30'
                  : 'border-white/15 bg-slate-800/70 hover:bg-slate-700/80 text-slate-200 shadow-black/20'
              }`}
            >
              <Search
                className={`w-3.5 h-3.5 ${
                  redundantDuplicateCount > 0 ? 'text-amber-300' : 'text-slate-400'
                }`}
              />
              <span>Find Duplicates</span>
              {redundantDuplicateCount > 0 && (
                <span className="ml-0.5 px-1.5 py-0.5 rounded-full bg-amber-500 text-slate-950 font-mono font-black text-[10px] leading-none">
                  {redundantDuplicateCount}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Search Bar, Filter by Type Dropdown & Export Menu */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-1 border-t border-white/5">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 flex-1 max-w-xl">
            {/* Search Input */}
            <div className="relative flex-1">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-500">
                <Search className="w-3.5 h-3.5" />
              </div>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search leads by name or ID..."
                className="w-full pl-9 pr-3 py-2 bg-slate-950/50 border border-white/10 rounded-xl text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
              />
            </div>

            {/* Clean Dropdown: Filter by Type: [All Types] */}
            <div className="relative z-40">
              <button
                type="button"
                onClick={() => setIsFilterDropdownOpen((prev) => !prev)}
                className="h-9 px-3.5 bg-slate-950/60 hover:bg-slate-900 border border-white/10 hover:border-white/20 rounded-xl text-xs font-medium text-slate-200 flex items-center justify-between gap-2 transition cursor-pointer shadow-sm shrink-0"
              >
                <div className="flex items-center gap-1.5">
                  <Filter className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span className="text-slate-400 font-normal">Filter by Type:</span>
                  <span className="font-semibold text-slate-100">{currentFilterLabel}</span>
                </div>
                <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform ${isFilterDropdownOpen ? 'rotate-180' : ''}`} />
              </button>

              {isFilterDropdownOpen && (
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => setIsFilterDropdownOpen(false)}
                  />
                  <div className="absolute left-0 mt-2 w-56 max-h-80 overflow-y-auto rounded-xl border border-slate-700/80 bg-slate-900 shadow-2xl shadow-black/80 p-1.5 z-50 text-xs">
                    <div className="text-[10px] uppercase font-bold tracking-wider text-slate-400 px-2.5 py-1.5 border-b border-white/5 mb-1">
                      {channel === 'instagram' ? 'Instagram Voice Types (1–10)' : 'Email Voice Types (1–10)'}
                    </div>
                    {workspaceFilterOptions.map((opt) => {
                      const isSelected = selectedVoiceFilter === opt.value;
                      const style = opt.value && opt.value !== 'all' ? getVoiceTypeBadgeStyle(opt.value) : null;
                      const count = !opt.value || opt.value === 'all' ? leads.length : (voiceCounts[opt.value] || 0);

                      return (
                        <button
                          key={opt.value ?? 'all'}
                          type="button"
                          onClick={() => {
                            setSelectedVoiceFilter(opt.value);
                            setIsFilterDropdownOpen(false);
                          }}
                          className={`w-full text-left px-2.5 py-1.5 rounded-lg font-medium flex items-center justify-between transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-indigo-600/30 text-indigo-200 font-bold border border-indigo-500/30'
                              : 'text-slate-300 hover:bg-white/5 hover:text-white'
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            {style ? (
                              <span className={`w-2 h-2 rounded-full ${style.dotColor}`} />
                            ) : (
                              <span className="w-2 h-2 rounded-full bg-slate-400" />
                            )}
                            <span>{opt.label}</span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <span className="text-[10px] font-mono text-slate-500">({count})</span>
                            {isSelected && <Check className="w-3.5 h-3.5 text-indigo-400 shrink-0" />}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 self-end sm:self-auto">
            {selectedLeadIds.size > 0 && (
              <button
                type="button"
                onClick={() => handleSoftDeleteLeads(Array.from(selectedLeadIds))}
                className="px-3.5 py-2 rounded-xl border border-rose-500/35 bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                <span>Move Selected to Backstage ({selectedLeadIds.size})</span>
              </button>
            )}

            <div className="relative">
              <button
                type="button"
                onClick={() => setShowExportMenu(!showExportMenu)}
                disabled={leads.length === 0}
                className="px-3.5 py-2 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 disabled:opacity-40 text-slate-300 hover:text-white text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-indigo-400" />
                <span>Export</span>
              </button>

              {showExportMenu && (
                <>
                  <div
                    className="fixed inset-0 z-20"
                    onClick={() => setShowExportMenu(false)}
                  />
                  <div className="absolute right-0 mt-2 w-48 rounded-xl border border-white/10 bg-slate-900 p-1 shadow-2xl z-30 text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        exportChannelData(channel, 'csv', leads);
                        setShowExportMenu(false);
                      }}
                      className="w-full px-3 py-2 text-left rounded-lg hover:bg-white/10 text-slate-200 hover:text-white flex items-center gap-2 transition"
                    >
                      <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
                      <span>Download CSV</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        exportChannelData(channel, 'json', leads);
                        setShowExportMenu(false);
                      }}
                      className="w-full px-3 py-2 text-left rounded-lg hover:bg-white/10 text-slate-200 hover:text-white flex items-center gap-2 transition"
                    >
                      <FileCode className="w-4 h-4 text-indigo-400" />
                      <span>Download JSON</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        exportChannelData(channel, 'md', leads);
                        setShowExportMenu(false);
                      }}
                      className="w-full px-3 py-2 text-left rounded-lg hover:bg-white/10 text-slate-200 hover:text-white flex items-center gap-2 transition"
                    >
                      <FileText className="w-4 h-4 text-emerald-300" />
                      <span>Download All MD</span>
                    </button>
                  </div>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                if (onOpenExportLeadMd) {
                  onOpenExportLeadMd(Array.from(selectedLeadIds));
                } else {
                  exportChannelData(channel, 'md', leads);
                }
              }}
              disabled={leads.length === 0}
              title={
                channel === 'instagram'
                  ? 'Choose 1, multiple, or all leads and export their Prompt & Day 0 DM (.md)'
                  : 'Choose 1, multiple, or all leads and export their Prompt & Day 0, 4, 8, 14 sequence (.md)'
              }
              className="px-3.5 py-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 hover:bg-emerald-500/20 disabled:opacity-40 text-emerald-200 hover:text-white text-xs font-medium flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
            >
              <FileText className="w-3.5 h-3.5 text-emerald-400" />
              <span>
                {selectedLeadIds.size > 0
                  ? `Export MD (${selectedLeadIds.size})`
                  : 'Export MD'}
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* Simplified Clean Table: ID, Name, Prompt / Edit Sequence, Delete */}
      <div className="relative z-10 rounded-2xl border border-white/[0.08] bg-slate-900/50 backdrop-blur-sm overflow-hidden shadow-xl min-h-[360px]">
        {leads.length > 0 && (
          <div className="px-4 py-2.5 border-b border-white/[0.06] bg-slate-950/40 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
            <div className="flex items-center gap-2">
              {isFiltered ? (
                <span className="text-amber-300 font-medium">
                  Clear search or type filter to drag-reorder — or click any unlocked ID badge to jump to a #
                </span>
              ) : (
                <span className="flex items-center gap-1.5">
                  <GripVertical className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span>
                    Drag any unlocked lead row, or click an ID badge to type a target # (e.g. 3).
                  </span>
                </span>
              )}
            </div>
            <div className="flex items-center gap-3 font-mono text-[10px]">
              <span className="inline-flex items-center gap-1 text-slate-300">
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" />
                <span>{lockCounts.movableCount} Movable</span>
              </span>
              <span className="inline-flex items-center gap-1 text-amber-300">
                <Lock className="w-3 h-3 text-amber-400" />
                <span>{lockCounts.fixedCount} Fixed (Warmed / Sent)</span>
              </span>
            </div>
          </div>
        )}
        <div className="overflow-x-auto">
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
          >
            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b border-white/[0.08] bg-slate-950/60 text-slate-400 text-xs font-semibold uppercase tracking-wider">
                  <th className="py-3 px-4 text-left w-44">
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={allFilteredSelected}
                        onChange={toggleSelectAllFiltered}
                        disabled={filteredLeads.length === 0}
                        aria-label="Select all visible leads"
                        className="rounded border-slate-600 bg-slate-900 text-indigo-500 focus:ring-indigo-500 cursor-pointer disabled:opacity-40"
                      />
                      <span>ID</span>
                    </div>
                  </th>
                  <th className="py-3 px-4 text-left">Prospect Name</th>
                  <th className="py-3 px-4 text-left w-72">Prompt &amp; Sequence</th>
                  <th className="py-3 px-4 text-right w-24">Action</th>
                </tr>
              </thead>
              <SortableContext
                items={movableLeadIds}
                strategy={verticalListSortingStrategy}
              >
                <tbody className="divide-y divide-white/[0.04]">
                  {filteredLeads.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-12 text-center">
                        <div className="max-w-sm mx-auto space-y-2">
                          <p className="text-sm font-medium text-slate-400">No leads in {getChannelLabel(channel)} yet</p>
                          <p className="text-xs text-slate-500">
                            Use <strong>+ Add Lead</strong>, <strong>Batch Import</strong>, or the <strong>📥 Lead Inbox</strong> to add prospects.
                          </p>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    filteredLeads.map((lead) => (
                      <SortableLeadRow
                        key={lead.id}
                        lead={lead}
                        channel={channel}
                        lockReason={lockReasonMap.get(lead.id) ?? null}
                        isDndEnabled={!isFiltered}
                        isSelected={selectedLeadIds.has(lead.id)}
                        isHighlighted={highlightedLeadId === lead.id}
                        isHydratingEvidence={isHydratingEvidence}
                        registerRowRef={registerRowRef}
                        onToggleSelect={toggleSelectLead}
                        onMoveToNumber={handleMoveLeadToNumber}
                        onOpenVoicePicker={(targetLead, rect) => {
                          const popoverWidth = 248;
                          const estimatedHeight = 290;
                          const spaceBelow = window.innerHeight - rect.bottom;
                          const openUpward = spaceBelow < estimatedHeight && rect.top > estimatedHeight;
                          const left = Math.max(12, Math.min(rect.left, window.innerWidth - popoverWidth - 12));
                          const top = openUpward ? rect.top - 6 : rect.bottom + 6;
                          setVoicePickerState({
                            leadId: targetLead.id,
                            top,
                            left,
                            openUpward,
                          });
                        }}
                        onOpenEditPrompt={handleOpenEditPrompt}
                        onOpenEditSequence={handleOpenEditSequence}
                        onOpenEvidence={handleOpenEvidence}
                        onExportLeadMd={handleExportLeadMd}
                        onDeleteLead={handleDeleteLead}
                      />
                    ))
                  )}
                </tbody>
              </SortableContext>
            </table>
          </DndContext>
        </div>
      </div>

      {/* Prompt Modal */}
      {editingPromptLead && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-fade-in">
          <div
            ref={promptModalRef}
            className="w-full max-w-2xl rounded-3xl bg-slate-900 border border-white/10 p-6 sm:p-7 shadow-2xl space-y-5 text-slate-100 max-h-[92vh] overflow-y-auto [overflow-anchor:none]"
          >
            {/* Header */}
            <div className="flex items-start justify-between border-b border-white/10 pb-4">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono text-xs font-bold text-indigo-400 bg-indigo-500/10 px-2.5 py-0.5 rounded border border-indigo-500/20">
                    {editingPromptLead.id}
                  </span>
                  <span className="text-xs text-slate-400 font-mono">
                    {getChannelLabel(editingPromptLead.channel)} Workspace
                  </span>
                </div>
                <h3 className="text-xl font-black text-white font-['Outfit'] mt-1">
                  Lead Prompt: {editingPromptLead.name}
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Store or edit the raw strategy prompt and Gemini lead analysis. Button turns green once a prompt is saved.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingPromptLead(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Prompt Editor */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-bold uppercase tracking-wider text-indigo-300 font-mono flex items-center gap-1.5">
                  <FileText className="w-4 h-4 text-indigo-400" />
                  <span>Raw Strategy Prompt &amp; Lead Analysis</span>
                </span>
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className={`text-[10px] font-mono px-2.5 py-1 rounded-lg font-bold border flex items-center gap-1.5 ${
                      rawPromptText.trim().length > 0
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                        : 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30'
                    }`}
                  >
                    {rawPromptText.trim().length > 0 ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Prompt Ready (Button will be Green)</span>
                      </>
                    ) : (
                      <>
                        <AlertCircle className="w-3.5 h-3.5 text-indigo-400" />
                        <span>Empty (Add prompt to turn Green)</span>
                      </>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={handlePastePromptFromClipboard}
                    className="px-2.5 py-1 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 text-xs font-medium text-indigo-200 hover:text-white border border-indigo-500/30 flex items-center gap-1 transition cursor-pointer"
                    title="Paste prompt directly from clipboard"
                  >
                    {pastedPrompt ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Pasted!</span>
                      </>
                    ) : (
                      <>
                        <ClipboardPaste className="w-3.5 h-3.5 text-indigo-300" />
                        <span>Paste</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={!rawPromptText.trim()}
                    onClick={() => handleCopyPrompt(rawPromptText)}
                    className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed text-xs font-medium text-slate-300 hover:text-white border border-white/10 flex items-center gap-1 transition cursor-pointer"
                  >
                    {copiedPrompt ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5 text-slate-400" />
                        <span>Copy Prompt</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={!rawPromptText.trim()}
                    onClick={handleDeletePrompt}
                    className="px-2.5 py-1 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 disabled:opacity-40 disabled:cursor-not-allowed text-xs font-medium text-rose-300 hover:text-rose-200 border border-rose-500/25 flex items-center gap-1 transition cursor-pointer"
                    title="Delete prompt from this lead"
                  >
                    <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                    <span>Delete Prompt</span>
                  </button>
                </div>
              </div>

              <textarea
                ref={promptTextareaRef}
                rows={9}
                value={rawPromptText}
                onPaste={handlePromptPaste}
                onChange={(e) => {
                  setRawPromptText(e.target.value);
                  if (promptDeletedFeedback) setPromptDeletedFeedback(false);
                  if (promptPasteError) setPromptPasteError(null);
                }}
                placeholder="Paste or edit the raw strategy prompt / Gemini lead analysis..."
                className="w-full h-64 min-h-[180px] p-3.5 rounded-xl bg-slate-950/80 border border-white/10 text-xs text-slate-100 font-mono placeholder-slate-600 leading-relaxed focus:outline-none focus:border-indigo-500 resize-y overflow-y-auto [overflow-anchor:none]"
              />
            </div>

            {/* Footer */}
            <div className="flex items-center justify-between pt-4 border-t border-white/10">
              {promptSaveSuccess ? (
                <span className="text-xs text-emerald-400 font-bold font-mono flex items-center gap-1.5 animate-in fade-in">
                  <Check className="w-4 h-4 text-emerald-400" />
                  <span>
                    {rawPromptText.trim()
                      ? 'Prompt saved (Button is Green)!'
                      : 'Prompt cleared (Button is Blue).'}
                  </span>
                </span>
              ) : promptDeletedFeedback ? (
                <span className="text-xs text-rose-300 font-bold font-mono flex items-center gap-1.5 animate-in fade-in">
                  <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                  <span>Prompt deleted (Button is Blue).</span>
                </span>
              ) : promptPasteError ? (
                <span className="text-xs text-amber-300 font-medium flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>{promptPasteError}</span>
                </span>
              ) : (
                <span className="text-[11px] text-slate-500">
                  Use Copy Prompt to paste into your AI writer when drafting the 4-step sequence.
                </span>
              )}

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setEditingPromptLead(null)}
                  className="px-4 py-2 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 text-slate-300 text-xs font-semibold transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSavePrompt}
                  className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 via-purple-600 to-indigo-600 hover:from-indigo-500 hover:to-purple-500 text-white text-xs font-bold transition flex items-center gap-1.5 shadow-lg shadow-indigo-600/30 cursor-pointer active:scale-95"
                >
                  <Save className="w-4 h-4" />
                  <span>Save Prompt</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Requirement 4: Edit Sequence / Day 0 DM Modal */}
      {editingLead && (() => {
        const isIgEditing = channel === 'instagram' || editingLead.channel === 'instagram';
        const filled = isIgEditing
          ? (initialDmText.trim() ? 1 : 0)
          : [
              d0SubjectText.trim(),
              initialDmText.trim(),
              day4Text.trim(),
              day8Text.trim(),
              day14Text.trim(),
            ].filter(Boolean).length;
        const isReady = isIgEditing ? filled === 1 : filled === 5;

        return (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-fade-in">
          <div className="w-full max-w-3xl rounded-3xl bg-slate-900 border border-white/10 p-6 sm:p-7 shadow-2xl space-y-5 text-slate-100 max-h-[92vh] overflow-y-auto">
            {/* Header */}
            <div className="flex items-start justify-between border-b border-white/10 pb-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-bold text-indigo-400 bg-indigo-500/10 px-2.5 py-0.5 rounded border border-indigo-500/20">
                    {editingLead.id}
                  </span>
                  <span className="text-xs text-slate-400 font-mono">
                    {getChannelLabel(editingLead.channel)} Workspace
                  </span>
                  {!isIgEditing && (() => {
                    const editingSys = resolveLeadSystemVersion(editingLead);
                    return (
                      <span
                        className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded border uppercase ${
                          editingSys === 'new'
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                            : 'bg-slate-800 text-slate-400 border-white/10'
                        }`}
                      >
                        {editingSys === 'new' ? 'NEW · D0 Evidence' : 'LEGACY · D8 Evidence'}
                      </span>
                    );
                  })()}
                </div>
                <h3 className="text-xl font-black text-white font-['Outfit'] mt-1">
                  {isIgEditing ? `Day 0 DM Writer: ${editingLead.name}` : `Cadence Writer: ${editingLead.name}`}
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  {isIgEditing
                    ? 'Instagram uses a single Day 0 Initial DM only (no D4/D8/D14 follow-ups).'
                    : 'Write and customize the 4 cadence messages for this lead. When the scheduled dispatch day arrives, the CRM will automatically serve the saved message.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingLead(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Sequence Messages */}
            <div className="space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <h4 className="text-sm font-bold text-white font-['Outfit'] flex items-center gap-2">
                  <MessageSquare className="w-4 h-4 text-indigo-400" />
                  <span>{isIgEditing ? 'Single-Touch Instagram DM (Day 0 Only)' : '4-Step Multi-Channel Sequence'}</span>
                </h4>
                <span className={`text-[10px] font-mono px-2.5 py-1 rounded-lg font-bold border flex items-center gap-1.5 ${
                  isReady
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                    : 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                }`}>
                  {isReady ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                      <span>{isIgEditing ? 'Day 0 DM Ready (Button will be Green)' : 'Subject & All 4 Sequences Ready (Green)'}</span>
                    </>
                  ) : (
                    <>
                      <AlertCircle className="w-3.5 h-3.5 text-amber-400" />
                      <span>{isIgEditing ? '0 / 1 Written (Write Day 0 DM to turn Green)' : `${filled} / 5 Written (Subject + 4 steps to turn Green)`}</span>
                    </>
                  )}
                </span>
              </div>

              {isIgEditing ? (
                /* Instagram: optional Day 0 Specific Fact note (no email subject needed for DMs) */
                <div className="space-y-1 p-3 rounded-xl bg-indigo-950/20 border border-indigo-500/20">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-mono font-bold text-indigo-300">
                      Day 0 Specific Fact
                    </label>
                    <span className="text-[10px] text-slate-400 font-mono">Optional</span>
                  </div>
                  <input
                    type="text"
                    value={d0FactText}
                    onChange={(e) => setD0FactText(e.target.value)}
                    placeholder="Specific menu/page observation imported from JSON or added manually..."
                    className="w-full px-3 py-2 bg-slate-950 border border-white/10 rounded-xl text-xs font-sans text-slate-100 placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              ) : (
                /* Combined / Email: Required Subject Line for Day 0 Pitch Only */
                <div
                  className={`space-y-1.5 p-3.5 rounded-xl border transition ${
                    d0SubjectText.trim()
                      ? 'bg-emerald-950/15 border-emerald-500/30'
                      : 'bg-amber-950/15 border-amber-500/30'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <label className="text-xs font-mono font-bold text-emerald-200 flex items-center gap-1.5">
                      <span
                        className={`w-2 h-2 rounded-full ${
                          d0SubjectText.trim() ? 'bg-emerald-400' : 'bg-amber-400'
                        }`}
                      />
                      <span>Day 0 Subject Line</span>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                        Required · Day 0 Only
                      </span>
                    </label>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handlePasteSequenceStep('subject')}
                        className="px-2 py-0.5 rounded-md bg-indigo-500/15 hover:bg-indigo-500/25 text-[11px] font-medium text-indigo-200 hover:text-white border border-indigo-500/30 flex items-center gap-1 transition cursor-pointer"
                        title="Paste clipboard into Day 0 Subject"
                      >
                        {pastedSequenceStep === 'subject' ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-400" />
                            <span>Pasted!</span>
                          </>
                        ) : (
                          <>
                            <ClipboardPaste className="w-3 h-3 text-indigo-300" />
                            <span>Paste</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={!d0SubjectText.trim()}
                        onClick={() => handleCopySubject(d0SubjectText)}
                        className="px-2 py-0.5 rounded-md bg-white/5 hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed text-[11px] font-medium text-slate-200 hover:text-white border border-white/10 flex items-center gap-1 transition cursor-pointer"
                        title="Copy Day 0 Subject"
                      >
                        {copiedSubject ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-400" />
                            <span className="text-emerald-300">Copied!</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3 text-slate-300" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                  <input
                    ref={d0SubjectRef}
                    type="text"
                    value={d0SubjectText}
                    onChange={(e) => {
                      setD0SubjectText(e.target.value);
                      if (sequencePasteError) setSequencePasteError(null);
                    }}
                    placeholder="Write subject line for Day 0 / Initial email pitch..."
                    className="w-full px-3 py-2 bg-slate-950 border border-white/10 rounded-xl text-xs font-sans text-slate-100 placeholder-slate-600 focus:outline-none focus:border-emerald-500"
                  />
                  <p className="text-[11px] text-slate-400">
                    Used on Day 0 only — Day 4, Day 8, and Day 14 are replies in the same email thread so no subject is needed for them.
                  </p>
                </div>
              )}

              {/* Step 1: Initial DM (Day 0) */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs font-mono font-semibold text-slate-300 gap-2">
                  <span className="flex items-center gap-1.5 text-indigo-300">
                    <span className="w-2 h-2 rounded-full bg-indigo-400" />
                    <span>{isIgEditing ? 'Day 0 Initial DM (Single Touch)' : 'Step 1: Initial DM (Day 0 Pitch Hook)'}</span>
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-slate-500 hidden sm:inline">Under 75 words</span>
                    <button
                      type="button"
                      onClick={() => handlePasteSequenceStep('initial')}
                      className="px-2 py-0.5 rounded-md bg-indigo-500/15 hover:bg-indigo-500/25 text-[11px] font-medium text-indigo-200 hover:text-white border border-indigo-500/30 flex items-center gap-1 transition cursor-pointer"
                      title="Paste clipboard into Step 1"
                    >
                      {pastedSequenceStep === 'initial' ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-400" />
                          <span>Pasted!</span>
                        </>
                      ) : (
                        <>
                          <ClipboardPaste className="w-3 h-3 text-indigo-300" />
                          <span>Paste</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
                <textarea
                  ref={initialDmRef}
                  rows={isIgEditing ? 5 : 3}
                  value={initialDmText}
                  onChange={(e) => {
                    setInitialDmText(e.target.value);
                    if (sequencePasteError) setSequencePasteError(null);
                  }}
                  placeholder="Write Initial DM pitch (Day 0)..."
                  className="w-full p-3 bg-slate-950 border border-white/10 rounded-xl text-xs font-sans text-slate-100 placeholder-slate-600 focus:outline-none focus:border-indigo-500 leading-relaxed"
                />
              </div>

              {!isIgEditing && (
                <>
                  {/* Step 2: Day 4 Follow-Up */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs font-mono font-semibold text-slate-300 gap-2">
                      <span className="flex items-center gap-1.5 text-purple-300">
                        <span className="w-2 h-2 rounded-full bg-purple-400" />
                        <span>Step 2: Day 4 Follow-Up (Value Check-In)</span>
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] text-slate-500 hidden sm:inline">Kitchen Ticket PDF / Quick Win</span>
                        <button
                          type="button"
                          onClick={() => handlePasteSequenceStep('day4')}
                          className="px-2 py-0.5 rounded-md bg-purple-500/15 hover:bg-purple-500/25 text-[11px] font-medium text-purple-200 hover:text-white border border-purple-500/30 flex items-center gap-1 transition cursor-pointer"
                          title="Paste clipboard into Step 2"
                        >
                          {pastedSequenceStep === 'day4' ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-400" />
                              <span>Pasted!</span>
                            </>
                          ) : (
                            <>
                              <ClipboardPaste className="w-3 h-3 text-purple-300" />
                              <span>Paste</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                    <textarea
                      ref={day4Ref}
                      rows={3}
                      value={day4Text}
                      onChange={(e) => {
                        setDay4Text(e.target.value);
                        if (sequencePasteError) setSequencePasteError(null);
                      }}
                      placeholder="Write Day 4 Value Check-In (e.g. kitchen ticket speed-up PDF)..."
                      className="w-full p-3 bg-slate-950 border border-white/10 rounded-xl text-xs font-sans text-slate-100 placeholder-slate-600 focus:outline-none focus:border-purple-500 leading-relaxed"
                    />
                  </div>

                  {/* Step 3: Day 8 Follow-Up */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs font-mono font-semibold text-slate-300 gap-2">
                      <span className="flex items-center gap-1.5 text-amber-300">
                        <span className="w-2 h-2 rounded-full bg-amber-400" />
                        <span>Step 3: Day 8 Follow-Up (Social Proof / Case Study)</span>
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] text-slate-500 hidden sm:inline">12% Takeout Surge</span>
                        <button
                          type="button"
                          onClick={() => handlePasteSequenceStep('day8')}
                          className="px-2 py-0.5 rounded-md bg-amber-500/15 hover:bg-amber-500/25 text-[11px] font-medium text-amber-200 hover:text-white border border-amber-500/30 flex items-center gap-1 transition cursor-pointer"
                          title="Paste clipboard into Step 3"
                        >
                          {pastedSequenceStep === 'day8' ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-400" />
                              <span>Pasted!</span>
                            </>
                          ) : (
                            <>
                              <ClipboardPaste className="w-3 h-3 text-amber-300" />
                              <span>Paste</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                    <textarea
                      ref={day8Ref}
                      rows={3}
                      value={day8Text}
                      onChange={(e) => {
                        setDay8Text(e.target.value);
                        if (sequencePasteError) setSequencePasteError(null);
                      }}
                      placeholder="Write Day 8 Social Proof reminder (e.g. 12% takeout surge case study)..."
                      className="w-full p-3 bg-slate-950 border border-white/10 rounded-xl text-xs font-sans text-slate-100 placeholder-slate-600 focus:outline-none focus:border-amber-500 leading-relaxed"
                    />
                  </div>

                  {/* Step 4: Day 14 Final Breakup */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs font-mono font-semibold text-slate-300 gap-2">
                      <span className="flex items-center gap-1.5 text-rose-300">
                        <span className="w-2 h-2 rounded-full bg-rose-400" />
                        <span>Step 4: Day 14 Breakup (Final Nudge / 60s Loom)</span>
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] text-slate-500 hidden sm:inline">Close File or Loom</span>
                        <button
                          type="button"
                          onClick={() => handlePasteSequenceStep('day14')}
                          className="px-2 py-0.5 rounded-md bg-rose-500/15 hover:bg-rose-500/25 text-[11px] font-medium text-rose-200 hover:text-white border border-rose-500/30 flex items-center gap-1 transition cursor-pointer"
                          title="Paste clipboard into Step 4"
                        >
                          {pastedSequenceStep === 'day14' ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-400" />
                              <span>Pasted!</span>
                            </>
                          ) : (
                            <>
                              <ClipboardPaste className="w-3 h-3 text-rose-300" />
                              <span>Paste</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                    <textarea
                      ref={day14Ref}
                      rows={3}
                      value={day14Text}
                      onChange={(e) => {
                        setDay14Text(e.target.value);
                        if (sequencePasteError) setSequencePasteError(null);
                      }}
                      placeholder="Write Day 14 Final Breakup (e.g. archiving video breakdown or 60s Loom audit)..."
                      className="w-full p-3 bg-slate-950 border border-white/10 rounded-xl text-xs font-sans text-slate-100 placeholder-slate-600 focus:outline-none focus:border-rose-500 leading-relaxed"
                    />
                  </div>
                </>
              )}

              {isIgEditing && (day4Text.trim() || day8Text.trim() || day14Text.trim()) && (
                <div className="p-3.5 rounded-xl bg-slate-950/70 border border-white/10 space-y-2.5">
                  <div className="text-[11px] font-mono font-bold text-slate-300">
                    Historical D4 / D8 / D14 Pitch Record (Preserved Read-Only)
                  </div>
                  {day4Text.trim() && (
                    <div className="text-xs text-slate-400 whitespace-pre-wrap border-l-2 border-purple-500/40 pl-2.5">
                      <span className="font-mono text-[10px] text-purple-300 block mb-0.5">Day 4 (Historical):</span>
                      {day4Text}
                    </div>
                  )}
                  {day8Text.trim() && (
                    <div className="text-xs text-slate-400 whitespace-pre-wrap border-l-2 border-amber-500/40 pl-2.5">
                      <span className="font-mono text-[10px] text-amber-300 block mb-0.5">Day 8 (Historical):</span>
                      {day8Text}
                    </div>
                  )}
                  {day14Text.trim() && (
                    <div className="text-xs text-slate-400 whitespace-pre-wrap border-l-2 border-rose-500/40 pl-2.5">
                      <span className="font-mono text-[10px] text-rose-300 block mb-0.5">Day 14 (Historical):</span>
                      {day14Text}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="flex items-center justify-between pt-4 border-t border-white/10">
              {saveSuccess ? (
                <span className="text-xs text-emerald-400 font-bold font-mono flex items-center gap-1.5 animate-in fade-in">
                  <Check className="w-4 h-4 text-emerald-400" />
                  <span>
                    {isIgEditing
                      ? initialDmText.trim()
                        ? 'Day 0 DM saved to Instagram lead!'
                        : 'Draft cleared.'
                      : isReady
                      ? 'Subject & all 4 sequence messages saved to lead!'
                      : 'Draft saved (add Day 0 Subject + all 4 steps to turn Green).'}
                  </span>
                </span>
              ) : sequencePasteError ? (
                <span className="text-xs text-amber-300 font-medium flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>{sequencePasteError}</span>
                </span>
              ) : (
                <span className="text-[11px] text-slate-500">
                  {isIgEditing
                    ? 'Served in Today’s Schedule on Day 0 (lead closes after D0 send).'
                    : 'Messages auto-serve in Today\'s Schedule on their respective dispatch days.'}
                </span>
              )}

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setEditingLead(null)}
                  className="px-4 py-2 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 text-slate-300 text-xs font-semibold transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSaveSequence}
                  className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 via-purple-600 to-indigo-600 hover:from-indigo-500 hover:to-purple-500 text-white text-xs font-bold transition flex items-center gap-1.5 shadow-lg shadow-indigo-600/30 cursor-pointer active:scale-95"
                >
                  <Save className="w-4 h-4" />
                  <span>{isIgEditing ? 'Save Day 0 DM' : 'Save Sequence to Lead'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
        );
      })()}

      {/* Batch Import Modal */}
      {isBatchModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-fade-in">
          <div className="w-full max-w-lg rounded-3xl bg-slate-900 border border-white/10 p-6 sm:p-7 shadow-2xl space-y-5 text-slate-100">
            <div className="flex items-start justify-between">
              <div>
                <span className="text-xs font-bold uppercase tracking-wider text-indigo-400 font-mono">
                  Batch Pipeline Intake
                </span>
                <h3 className="text-xl font-black text-white font-['Outfit'] mt-0.5">
                  Import {getChannelLabel(channel)} Leads
                </h3>
                <p className="text-xs text-slate-400 mt-1">
                  Paste links line-by-line (format: <code className="text-indigo-300">URL</code> or <code className="text-indigo-300">URL, Business Name</code>).
                  Duplicates are strictly blocked, and new leads are auto-scheduled.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsBatchModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {batchError && (
              <div className="p-3 rounded-xl bg-rose-500/20 border border-rose-500/40 text-rose-200 text-xs font-medium flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                <span>{batchError}</span>
              </div>
            )}

            <div className="space-y-4">
              <textarea
                rows={8}
                value={batchInputText}
                onChange={(e) => {
                  setBatchInputText(e.target.value);
                  setBatchError(null);
                }}
                placeholder={
                  channel === 'instagram'
                    ? "https://instagram.com/restaurant_one, Restaurant One\n@restaurant_two\nhttps://instagram.com/restaurant_three"
                    : "https://facebook.com/bistro_one, Bistro One\ncontact@grillhouse.com, Grill House\nhttps://facebook.com/cafe_three"
                }
                className="w-full p-3.5 bg-slate-950 border border-white/10 rounded-xl text-xs font-mono text-slate-100 placeholder-slate-600 focus:outline-none focus:border-indigo-500 leading-relaxed"
              />

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setIsBatchModalOpen(false)}
                  className="px-4 py-2.5 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 text-slate-300 text-xs font-semibold transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => handleBatchImportText(batchInputText)}
                  disabled={!batchInputText.trim()}
                  className="flex-1 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 disabled:opacity-50 text-white text-xs font-bold transition cursor-pointer flex items-center justify-center gap-1.5 shadow-lg shadow-indigo-600/30 active:scale-95"
                >
                  <Upload className="w-4 h-4" />
                  <span>Import &amp; Auto-Schedule</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Manual Single Lead Entry Modal (Instagram & Combined Outreach) */}
      {isAddModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-fade-in">
          <div className="w-full max-w-lg rounded-3xl bg-slate-900 border border-white/10 p-6 sm:p-7 shadow-2xl space-y-5 text-slate-100 max-h-[92vh] overflow-y-auto">
            <div className="flex items-start justify-between border-b border-white/10 pb-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-bold text-emerald-300 bg-emerald-500/15 px-2.5 py-0.5 rounded border border-emerald-500/30">
                    {nextLeadPreview.id}
                  </span>
                  <span className={`font-mono text-[10px] font-bold px-2 py-0.5 rounded border ${getVoiceTypeBadgeStyle(nextLeadPreview.voiceType).pillClass}`}>
                    {nextLeadPreview.voiceLabel}
                  </span>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 font-mono">
                    {getChannelLabel(channel)}
                  </span>
                </div>
                <h3 className="text-xl font-black text-white font-['Outfit'] mt-1.5">
                  Add Lead Manually
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Create a verified prospect directly in {getChannelLabel(channel)}. Duplicates are blocked and ID/Type are assigned automatically.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsAddModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {manualError && (
              <div className="p-3.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs font-medium space-y-2">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <span>{manualError.message}</span>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  {manualError.duplicateMatch?.bestMatch &&
                    (manualError.duplicateMatch.bestMatch.isArchived ||
                      manualError.duplicateMatch.bestMatch.channel === channel) && (
                      <button
                        type="button"
                        onClick={handleMergeManualDuplicate}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition cursor-pointer"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                        <span>
                          {manualError.duplicateMatch.bestMatch.isArchived
                            ? 'Restore & Merge Metadata (Keep Sent Dates)'
                            : 'Merge Into Existing Lead (Keep Sent Dates)'}
                        </span>
                      </button>
                    )}
                  {manualError.detectedChannel && onNavigateToChannel && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsAddModalOpen(false);
                        onNavigateToChannel(manualError.detectedChannel!);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold transition cursor-pointer"
                    >
                      <span>Switch to {getChannelLabel(manualError.detectedChannel)} Workspace</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            )}

            {!manualError && liveManualDuplicate && (
              <div
                className={`p-3.5 rounded-xl border text-xs font-medium space-y-2 ${
                  liveManualDuplicate.isHostile
                    ? 'bg-rose-500/15 border-rose-500/40 text-rose-200'
                    : 'bg-amber-500/15 border-amber-500/40 text-amber-100'
                }`}
              >
                <div className="flex items-start gap-2">
                  <AlertCircle
                    className={`w-4 h-4 shrink-0 mt-0.5 ${
                      liveManualDuplicate.isHostile ? 'text-rose-400' : 'text-amber-400'
                    }`}
                  />
                  <span>
                    <strong className="font-bold">Live Duplicate Check:</strong>{' '}
                    {liveManualDuplicate.message}
                  </span>
                </div>
                {!liveManualDuplicate.isHostile &&
                  liveManualDuplicate.match?.bestMatch &&
                  liveManualDuplicate.incoming &&
                  (liveManualDuplicate.match.bestMatch.isArchived ||
                    liveManualDuplicate.match.bestMatch.channel === channel) && (
                    <button
                      type="button"
                      onClick={() => {
                        const best = liveManualDuplicate.match!.bestMatch!;
                        if (best.isArchived && best.archiveUid) {
                          const restored = restoreLeadsFromBackstage([best.archiveUid]);
                          const targetCh = channel === 'instagram' ? 'instagram' : 'combined';
                          const updatedList = (
                            targetCh === 'instagram'
                              ? restored.updatedInstagram
                              : restored.updatedCombined
                          ).map((l) =>
                            l.name === best.name && l.initialSentDate === best.initialSentDate
                              ? mergeLeadIntoExisting(l, liveManualDuplicate.incoming!)
                              : l
                          );
                          onUpdateLeads(updatedList);
                          setIsAddModalOpen(false);
                          setManualError(null);
                          setAddedToast(`Restored & merged "${best.name}" with sent dates preserved.`);
                        } else {
                          const updatedList = leads.map((l) =>
                            l.id === best.id
                              ? mergeLeadIntoExisting(l, liveManualDuplicate.incoming!)
                              : l
                          );
                          onUpdateLeads(updatedList);
                          setIsAddModalOpen(false);
                          setManualError(null);
                          setAddedToast(
                            `Merged new contact details into ${best.id} (${best.name}) without resetting sent dates.`
                          );
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition cursor-pointer"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>
                        {liveManualDuplicate.match.bestMatch.isArchived
                          ? 'Restore & Merge Into Existing'
                          : `Merge Into ${liveManualDuplicate.match.bestMatch.id}`}
                      </span>
                    </button>
                  )}
              </div>
            )}

            <form onSubmit={handleManualAddLead} className="space-y-4">
              {/* Prospect / Business Name */}
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-300 font-mono uppercase tracking-wider">
                  Prospect / Business Name
                </label>
                <input
                  type="text"
                  value={manualName}
                  onChange={(e) => setManualName(e.target.value)}
                  placeholder="e.g. Gigi's On Fairmount (auto-filled from link if blank)"
                  className="w-full px-3.5 py-2.5 bg-slate-950 border border-white/10 rounded-xl text-xs text-slate-100 placeholder-slate-600 focus:outline-none focus:border-emerald-500"
                />
              </div>

              {/* Channel-Specific Link / Contact Fields */}
              {channel === 'instagram' ? (
                <>
                  <div className="space-y-1.5">
                    <label className="flex items-center gap-1.5 text-xs font-bold text-pink-300 font-mono uppercase tracking-wider">
                      <Instagram className="w-3.5 h-3.5 text-pink-400" />
                      <span>Instagram Handle or Profile URL *</span>
                    </label>
                    <input
                      type="text"
                      value={manualIgLink}
                      onChange={(e) => {
                        setManualIgLink(e.target.value);
                        setManualError(null);
                      }}
                      placeholder="https://instagram.com/restaurant or @handle"
                      required
                      className="w-full px-3.5 py-2.5 bg-slate-950 border border-white/10 rounded-xl text-xs font-mono text-slate-100 placeholder-slate-600 focus:outline-none focus:border-pink-500"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="flex items-center gap-1.5 text-xs font-bold text-slate-400 font-mono uppercase tracking-wider">
                      <Mail className="w-3.5 h-3.5 text-slate-500" />
                      <span>Backup Email (Optional · Reference Only)</span>
                    </label>
                    <input
                      type="text"
                      value={manualEmail}
                      onChange={(e) => {
                        setManualEmail(e.target.value);
                        setManualError(null);
                      }}
                      placeholder="contact@restaurant.com"
                      className="w-full px-3.5 py-2.5 bg-slate-950 border border-white/10 rounded-xl text-xs font-mono text-slate-100 placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="space-y-1.5">
                    <label className="flex items-center gap-1.5 text-xs font-bold text-sky-300 font-mono uppercase tracking-wider">
                      <Facebook className="w-3.5 h-3.5 text-sky-400" />
                      <span>Facebook Page URL</span>
                    </label>
                    <input
                      type="text"
                      value={manualFbLink}
                      onChange={(e) => {
                        setManualFbLink(e.target.value);
                        setManualError(null);
                      }}
                      placeholder="https://facebook.com/restaurant"
                      className="w-full px-3.5 py-2.5 bg-slate-950 border border-white/10 rounded-xl text-xs font-mono text-slate-100 placeholder-slate-600 focus:outline-none focus:border-sky-500"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="flex items-center gap-1.5 text-xs font-bold text-indigo-300 font-mono uppercase tracking-wider">
                      <Mail className="w-3.5 h-3.5 text-indigo-400" />
                      <span>Email Address</span>
                    </label>
                    <input
                      type="text"
                      value={manualEmail}
                      onChange={(e) => {
                        setManualEmail(e.target.value);
                        setManualError(null);
                      }}
                      placeholder="owner@restaurant.com"
                      className="w-full px-3.5 py-2.5 bg-slate-950 border border-white/10 rounded-xl text-xs font-mono text-slate-100 placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                    />
                    <p className="text-[11px] text-slate-500">
                      Provide a Facebook URL, an Email address, or both (at least one is required).
                    </p>
                  </div>
                </>
              )}

              {/* City / Location */}
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-400 font-mono uppercase tracking-wider">
                  City / Market (Optional)
                </label>
                <input
                  type="text"
                  value={manualCity}
                  onChange={(e) => setManualCity(e.target.value)}
                  placeholder="e.g. Dallas, TX"
                  className="w-full px-3.5 py-2.5 bg-slate-950 border border-white/10 rounded-xl text-xs text-slate-100 placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                />
              </div>

              {/* Verified Price Pair (Day 0 Evidence for New Combined/Email Leads) */}
              {channel !== 'instagram' && (
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-emerald-300 font-mono uppercase tracking-wider">
                    Verified Price Pair (Optional · Day 0 Evidence)
                  </label>
                  <input
                    type="text"
                    value={manualPricePair}
                    onChange={(e) => setManualPricePair(e.target.value)}
                    placeholder="e.g. $18.99 Combo / $14.50 Plate (or add later on Day 0)"
                    className="w-full px-3.5 py-2.5 bg-slate-950 border border-emerald-500/25 rounded-xl text-xs font-mono text-slate-100 placeholder-slate-600 focus:outline-none focus:border-emerald-500"
                  />
                </div>
              )}

              {/* Optional Lead Analysis / Prompt */}
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-400 font-mono uppercase tracking-wider">
                  Lead Analysis / Prompt Notes (Optional)
                </label>
                <textarea
                  rows={3}
                  value={manualPrompt}
                  onChange={(e) => setManualPrompt(e.target.value)}
                  placeholder="Paste research notes or Gemini/DeepSeek analysis here..."
                  className="w-full p-3 bg-slate-950 border border-white/10 rounded-xl text-xs font-mono text-slate-100 placeholder-slate-600 focus:outline-none focus:border-indigo-500 leading-relaxed"
                />
              </div>

              {/* Auto-Schedule Toggle */}
              <label className="flex items-start gap-3 p-3 rounded-xl bg-slate-950/70 border border-white/10 cursor-pointer hover:border-emerald-500/30 transition">
                <input
                  type="checkbox"
                  checked={manualAutoSchedule}
                  onChange={(e) => setManualAutoSchedule(e.target.checked)}
                  className="mt-0.5 rounded border-slate-600 bg-slate-900 text-emerald-500 focus:ring-emerald-500"
                />
                <div className="text-xs space-y-0.5">
                  <div className="font-semibold text-slate-200 flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Auto-Schedule Starting Tomorrow</span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    {manualAutoSchedule ? (
                      <>
                        Next available slot:{' '}
                        <strong className="text-emerald-300 font-mono">{nextLeadPreview.nextDate}</strong>{' '}
                        (respects daily quota &amp; warm-up rhythm)
                      </>
                    ) : (
                      'Lead will be added without a scheduled dispatch date.'
                    )}
                  </p>
                </div>
              </label>

              <div className="flex items-center justify-end gap-3 pt-2 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => setIsAddModalOpen(false)}
                  className="px-4 py-2.5 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 text-slate-300 text-xs font-semibold transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-bold transition cursor-pointer flex items-center justify-center gap-1.5 shadow-lg shadow-emerald-600/30 active:scale-95"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add Lead to {getChannelLabel(channel)}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Archive-First Cadence Choice Modal (preserves immutable dispatchLog history) */}
      {pendingArchiveModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-150">
          <div className="w-full max-w-md rounded-2xl border border-amber-500/35 bg-slate-900 p-6 shadow-2xl space-y-4 text-slate-100">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-500/35 flex items-center justify-center text-amber-400 shrink-0">
                  <Trash2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-white">
                    Archive {pendingArchiveModal.leadsToArchive.length === 1 ? `"${pendingArchiveModal.leadsToArchive[0].name}"` : `${pendingArchiveModal.leadsToArchive.length} Leads`}?
                  </h3>
                  <p className="text-xs text-slate-400">
                    Past verified dispatches stay permanently in your ledger
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPendingArchiveModal(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              {channel === 'instagram'
                ? 'This selection includes already-pitched lead(s). Choose whether to preserve or cancel their Day 0 record:'
                : 'This selection includes already-pitched lead(s). Choose whether their D4/D8/D14 follow-ups should continue running or be cancelled:'}
            </p>

            <div className="space-y-1.5">
              <label className="block text-[11px] font-mono uppercase font-bold text-slate-400">
                Cancel Reason (used only if cancelling cadence)
              </label>
              <input
                type="text"
                value={pendingArchiveModal.cancelReason}
                onChange={(e) =>
                  setPendingArchiveModal((prev) =>
                    prev ? { ...prev, cancelReason: e.target.value } : null
                  )
                }
                placeholder="e.g. Out of business, Duplicate, Bounced"
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-xs text-slate-100 focus:outline-none focus:border-amber-500"
              />
            </div>

            <div className="flex flex-col gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  const { leadsToArchive, ids } = pendingArchiveModal;
                  setPendingArchiveModal(null);
                  finalizeSoftDelete(leadsToArchive, ids, 'keep_running');
                }}
                className="w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition cursor-pointer"
              >
                Archive (Keep Follow-Ups Running)
              </button>
              <button
                type="button"
                onClick={() => {
                  const { leadsToArchive, ids, cancelReason } = pendingArchiveModal;
                  setPendingArchiveModal(null);
                  finalizeSoftDelete(leadsToArchive, ids, 'cancel_cadence', cancelReason.trim() || 'Cancelled by operator');
                }}
                className="w-full py-2.5 px-4 rounded-xl bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/40 text-rose-200 text-xs font-bold transition cursor-pointer"
              >
                Archive &amp; Cancel Cadence
              </button>
              <button
                type="button"
                onClick={() => setPendingArchiveModal(null)}
                className="w-full py-2 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition cursor-pointer"
              >
                Cancel Action
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Floating Manual Voice Type Picker Popover (10 IG / 10 Email) */}
      {voicePickerState && (() => {
        const targetLead = leads.find((l) => l.id === voicePickerState.leadId);
        if (!targetLead) return null;
        const effectiveVoice = getEffectiveVoiceType(targetLead, channel);
        const autoVoice = getStrictVoiceTypeForId(targetLead, channel);
        const isManual = Boolean(targetLead.isVoiceTypeOverridden && effectiveVoice === targetLead.voiceType);

        const applyManualVoiceType = (nextVoice: Exclude<VoiceType, null>) => {
          const updated = leadsRef.current.map((l) =>
            l.id === targetLead.id
              ? {
                  ...l,
                  voiceType: nextVoice,
                  isVoiceTypeOverridden: true,
                }
              : l
          );
          onUpdateLeads(updated);
          setVoicePickerState(null);
          setAddedToast(`Set ${targetLead.id} (${targetLead.name}) to ${nextVoice} (manual)`);
        };

        const resetToAutoVoiceType = () => {
          const updated = leadsRef.current.map((l) =>
            l.id === targetLead.id
              ? {
                  ...l,
                  voiceType: autoVoice,
                  isVoiceTypeOverridden: false,
                }
              : l
          );
          onUpdateLeads(updated);
          setVoicePickerState(null);
          setAddedToast(`Reset ${targetLead.id} (${targetLead.name}) to auto (${autoVoice})`);
        };

        return (
          <>
            <div
              className="fixed inset-0 z-40"
              onClick={() => setVoicePickerState(null)}
            />
            <div
              className="fixed z-50 w-[248px] rounded-2xl border border-slate-700/80 bg-slate-900/98 backdrop-blur-md shadow-2xl shadow-black/80 p-2.5 text-xs"
              style={{
                left: `${voicePickerState.left}px`,
                top: `${voicePickerState.top}px`,
                transform: voicePickerState.openUpward ? 'translateY(-100%)' : undefined,
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-2 pb-2 mb-2 border-b border-white/10 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Assign Voice Type
                  </div>
                  <div className="text-[11px] font-mono text-indigo-300 truncate">
                    {targetLead.id} · {targetLead.name}
                  </div>
                </div>
                {isManual && (
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-bold font-mono uppercase bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0">
                    Manual
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {workspaceVoiceTypes.map((vt) => {
                  if (!vt) return null;
                  const style = getVoiceTypeBadgeStyle(vt);
                  const isActive = effectiveVoice === vt;
                  return (
                    <button
                      key={vt}
                      type="button"
                      onClick={() => applyManualVoiceType(vt)}
                      className={`px-2.5 py-1.5 rounded-lg font-mono text-[11px] font-semibold flex items-center justify-between gap-1.5 border transition cursor-pointer ${
                        isActive
                          ? `${style.activeFilterClass}`
                          : 'bg-slate-950/60 border-white/[0.06] text-slate-300 hover:bg-white/10 hover:text-white hover:border-white/20'
                      }`}
                    >
                      <span className="flex items-center gap-1.5">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            isActive ? 'bg-current opacity-80' : style.dotColor
                          }`}
                        />
                        <span>{vt}</span>
                      </span>
                      {isActive && <Check className="w-3 h-3 shrink-0" />}
                    </button>
                  );
                })}
              </div>

              {isManual && (
                <button
                  type="button"
                  onClick={resetToAutoVoiceType}
                  className="w-full mt-2 pt-2 border-t border-white/10 px-2 py-1.5 rounded-lg text-[11px] font-medium text-slate-300 hover:text-white hover:bg-white/10 transition cursor-pointer text-center"
                >
                  Reset to Auto ({autoVoice})
                </button>
              )}
            </div>
          </>
        );
      })()}

      {/* Evidence Locker Viewer Modal */}
      <EvidenceViewerModal
        lead={
          evidenceModalLead
            ? leads.find((l) => l.id === evidenceModalLead.id) || evidenceModalLead
            : null
        }
        isOpen={Boolean(evidenceModalLead)}
        onClose={() => setEvidenceModalLead(null)}
        onUpdateLead={(updated) => {
          setEvidenceModalLead(updated);
          onUpdateLeads(leadsRef.current.map((l) => (l.id === updated.id ? updated : l)));
        }}
      />

      {/* Workspace Duplicate Lead Finder Modal (Links, Emails, Handles & Business Names) */}
      <ChannelDuplicateFinderModal
        isOpen={isDuplicateFinderOpen}
        onClose={() => setIsDuplicateFinderOpen(false)}
        channel={channel}
        totalLeads={leads.length}
        duplicateGroups={workspaceDuplicateGroups}
        onMergeGroup={handleMergeDuplicateGroup}
        onMergeAllGroups={handleMergeAllDuplicateGroups}
        onRemoveSingleDuplicate={(duplicateId) => handleSoftDeleteLeads([duplicateId])}
      />
    </div>
  );
}
