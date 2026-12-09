import {
  CadenceLeadStatus,
  ChannelLead,
  MockupPipelineState,
} from '../types';
import { loadBackstageLeads } from './backstageStorage';
import { getLocalTodayStr } from './cadenceEngine';
import { toLocalDateString } from './dispatchLog';
import {
  ALL_CADENCE_LEAD_STATUSES,
  CADENCE_STATUS_LABELS,
  computeSalesPipelineMetrics,
  getClosedReferenceDate,
  getEffectiveMockupState,
  getEffectiveProofCapturedDate,
  getReplyReminder,
  getReviveEligibility,
  getSortedManualTouches,
  isLeadPermanentlySuppressed,
  isProtectedPostReplyStatus,
  isTerminalLeadStatus,
  normalizeLegacyLeadStatus,
  validateD8ProofFreshness,
} from './salesPipeline';

const MOCKUP_COLUMNS: { id: MockupPipelineState; label: string }[] = [
  { id: 'requested', label: 'Requested' },
  { id: 'building', label: 'Building' },
  { id: 'delivered', label: 'Delivered' },
  { id: 'responded', label: 'Responded' },
  { id: 'no_response', label: 'No Response' },
];

function formatBlockquote(text: string): string {
  const cleaned = text.trim();
  if (!cleaned) return '';
  return cleaned
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n');
}

function escapeTableCell(value?: string | number | boolean | null): string {
  if (value === undefined || value === null || value === '') return '—';
  return String(value)
    .replace(/\|/g, '\\|')
    .replace(/\r?\n+/g, ' ')
    .trim();
}

function formatChannelName(channel?: string): string {
  if (channel === 'instagram') return 'Instagram';
  if (channel === 'combined') return 'Combined (FB/Email)';
  return channel || 'Unknown';
}

function cleanDate(raw?: string | null): string {
  if (!raw) return '—';
  return toLocalDateString(raw) || raw;
}

function getMockupUrl(lead: ChannelLead): string {
  return (lead.mockup_url || lead.mockupUrl || lead.mockupLink || '').trim();
}

function isMockupLead(lead: ChannelLead, status: CadenceLeadStatus): boolean {
  return (
    status === 'mockup_requested' ||
    status === 'mockup_building' ||
    status === 'mockup_delivered' ||
    status === 'client' ||
    lead.outcome === 'mockup_requested' ||
    Boolean(lead.mockup_state || lead.requested_date || lead.delivered_date)
  );
}

function formatContactLines(lead: ChannelLead): string[] {
  const parts: string[] = [];
  if (lead.city) parts.push(`**City:** ${lead.city}`);
  if (lead.voiceType) parts.push(`**Voice / Type:** ${lead.voiceType}`);
  if (lead.link) parts.push(`**Primary Link:** ${lead.link}`);
  if (lead.platformLink && lead.platformLink !== lead.link) {
    parts.push(`**Platform Link:** ${lead.platformLink}`);
  }
  if (lead.instagram) parts.push(`**Instagram:** ${lead.instagram}`);
  if (lead.facebook) parts.push(`**Facebook:** ${lead.facebook}`);
  if (lead.email) parts.push(`**Email:** ${lead.email}`);
  const phone = typeof lead.rawDetails?.phone === 'string' ? lead.rawDetails.phone.trim() : '';
  if (phone) parts.push(`**Phone:** ${phone}`);
  return parts;
}

function renderManualTouchesSection(lead: ChannelLead): string[] {
  const touches = getSortedManualTouches(lead);
  if (touches.length === 0) {
    return ['- **Manual Touches Log (`manual_touches`):** None logged'];
  }
  const lines: string[] = [
    `- **Manual Touches Log (${touches.length}):**`,
  ];
  touches.forEach((touch, idx) => {
    lines.push(
      `  ${idx + 1}. **${cleanDate(touch.date)}** (${touch.channel || lead.channel})`,
      ...(touch.message_text?.trim()
        ? [
            touch.message_text
              .trim()
              .split(/\r?\n/)
              .map((l) => `     > ${l}`)
              .join('\n'),
          ]
        : ['     > _No message text recorded._'])
    );
  });
  return lines;
}

function renderReplyLeadDetail(lead: ChannelLead, todayStr: string): string {
  const status = normalizeLegacyLeadStatus(lead.leadStatus, lead);
  const reminder = getReplyReminder(lead, todayStr);
  const touches = getSortedManualTouches(lead);
  const needsAttention = reminder.daysSinceTouch >= 3;
  const mockupUrl = getMockupUrl(lead);

  const lines: string[] = [
    `#### ${lead.id} — ${lead.name || 'Unnamed Lead'} (${formatChannelName(lead.channel)})`,
    '',
    `- **Pipeline Status:** ${CADENCE_STATUS_LABELS[status]} (\`${status}\`)`,
    `- **Outcome:** ${lead.outcome || '—'}${lead.rejection_reason ? ` · **Rejection Reason:** ${lead.rejection_reason}` : ''}`,
    `- **Comment Engaged Before DM:** ${lead.comment_engaged_before_dm ? 'Yes' : 'No'}`,
    `- **Permanent Suppression:** ${isLeadPermanentlySuppressed(lead) ? 'Yes (Hostile)' : 'No'}`,
    `- **Automation State:** ${lead.cadenceStatus || 'completed'} · **Completed:** ${lead.isCompleted ? 'Yes' : 'No'}`,
    `- **Reminder Status:** ${reminder.message}${needsAttention ? ' ⚠️ **NEEDS ATTENTION (≥ 3 days)**' : ''}`,
    `- **Last Touch:** ${reminder.lastTouchDate || '—'} · **Days Since Touch:** ${reminder.daysSinceTouch} · **Manual Touches Count:** ${touches.length}`,
    `- **Reply Date:** ${cleanDate(lead.reply_date || lead.repliedAt)} · **Reply Channel:** ${lead.reply_channel || '—'}`,
  ];

  const contactParts = formatContactLines(lead);
  if (contactParts.length > 0) {
    lines.push(`- ${contactParts.join(' · ')}`);
  }

  lines.push(
    `- **Cadence History:** Scheduled: ${cleanDate(lead.scheduledDate)} · D0 Sent: ${cleanDate(lead.initialSentDate || lead.dmSentAt)} · D4 Sent: ${cleanDate(lead.followup1SentDate)} · D8 Sent: ${cleanDate(lead.followup2SentDate)} · D14 Sent: ${cleanDate(lead.followup3SentDate)} · Followups: ${lead.followupCount ?? 0} · Seen: ${lead.isSeen ? 'Yes' : 'No'}`
  );

  if (
    mockupUrl ||
    lead.mockup_state ||
    lead.requested_date ||
    lead.built_date ||
    lead.delivered_date ||
    lead.response_received !== undefined
  ) {
    lines.push(
      `- **Mockup Details:** State: ${lead.mockup_state || getEffectiveMockupState(lead)} · URL: ${mockupUrl || '—'} · Requested: ${cleanDate(lead.requested_date)} · Built: ${cleanDate(lead.built_date)} · Delivered: ${cleanDate(lead.delivered_date)} · Response Received: ${lead.response_received ? 'Yes' : 'No'}`
    );
  }

  if (lead.D0_Specific_Fact) {
    lines.push(`- **D0 Specific Fact:** ${lead.D0_Specific_Fact}`);
  }
  if (lead.proof_captured_date || lead.proof_text) {
    lines.push(
      `- **Proof Info:** Captured: ${cleanDate(getEffectiveProofCapturedDate(lead))}${lead.proof_text ? ` · Proof Text: ${lead.proof_text}` : ''}`
    );
  }
  if (lead.revive_thread_count || lead.revived_at) {
    lines.push(
      `- **Revive History:** Thread Count: ${(lead.revive_thread_count ?? 0) + 1} · Last Revived: ${cleanDate(lead.revived_at)}`
    );
  }

  lines.push('', '**Reply Text:**', lead.reply_text?.trim() ? formatBlockquote(lead.reply_text) : '> _No reply text recorded._', '');
  lines.push(...renderManualTouchesSection(lead));

  if (lead.quickNote?.trim()) {
    lines.push(
      '',
      `**Quick Note${lead.quickNoteSavedAt ? ` (${cleanDate(lead.quickNoteSavedAt)})` : ''}:**`,
      formatBlockquote(lead.quickNote)
    );
  }

  if (lead.notes?.trim()) {
    lines.push('', '**Lead Notes:**', formatBlockquote(lead.notes));
  }

  return lines.join('\n');
}

function renderMockupLeadDetail(lead: ChannelLead, todayStr: string): string {
  const status = normalizeLegacyLeadStatus(lead.leadStatus, lead);
  const effectiveState = getEffectiveMockupState(lead);
  const mockupUrl = getMockupUrl(lead);
  const reminder = getReplyReminder(lead, todayStr);
  const touches = getSortedManualTouches(lead);

  const lines: string[] = [
    `#### ${lead.id} — ${lead.name || 'Unnamed Lead'} (${formatChannelName(lead.channel)})`,
    '',
    `- **Mockup Column / State:** ${effectiveState} · **Pipeline Status:** ${CADENCE_STATUS_LABELS[status]} (\`${status}\`)`,
    `- **Mockup URL:** ${mockupUrl || '—'}`,
    `- **Dates:** Requested: ${cleanDate(lead.requested_date)} · Built: ${cleanDate(lead.built_date)} · Delivered: ${cleanDate(lead.delivered_date)}`,
    `- **Response Received:** ${lead.response_received ? 'Yes' : 'No'}`,
    `- **Reply Date:** ${cleanDate(lead.reply_date || lead.repliedAt)} · **Reply Channel:** ${lead.reply_channel || '—'} · **Outcome:** ${lead.outcome || '—'}`,
    `- **Comment Engaged Before DM:** ${lead.comment_engaged_before_dm ? 'Yes' : 'No'}`,
    `- **Last Touch:** ${reminder.lastTouchDate || '—'} (${reminder.message}) · **Manual Touches:** ${touches.length}`,
  ];

  const contactParts = formatContactLines(lead);
  if (contactParts.length > 0) {
    lines.push(`- ${contactParts.join(' · ')}`);
  }

  if (lead.reply_text?.trim()) {
    lines.push('', '**Reply Text:**', formatBlockquote(lead.reply_text));
  }
  if (touches.length > 0) {
    lines.push('', ...renderManualTouchesSection(lead));
  }
  if (lead.quickNote?.trim()) {
    lines.push('', '**Quick Note:**', formatBlockquote(lead.quickNote));
  }
  if (lead.notes?.trim()) {
    lines.push('', '**Notes:**', formatBlockquote(lead.notes));
  }

  return lines.join('\n');
}

function renderDeadBlockedLeadDetail(lead: ChannelLead, todayStr: string): string {
  const status = normalizeLegacyLeadStatus(lead.leadStatus, lead);
  const isHostile = isLeadPermanentlySuppressed(lead);
  const eligibility = getReviveEligibility(lead, todayStr);
  const closedRef = getClosedReferenceDate(lead);
  const touches = getSortedManualTouches(lead);

  let reviveStatusText = 'Revive Locked';
  if (isHostile) {
    reviveStatusText = 'Blocked (Cannot Revive — hostile across both channels)';
  } else if (eligibility.allowed) {
    reviveStatusText = 'Eligible: Revive (New Thread) Ready';
  } else if (eligibility.daysRemaining !== undefined) {
    reviveStatusText = `Locked: Revive in ${eligibility.daysRemaining}d (${eligibility.daysSinceClosed}/60 days elapsed)`;
  } else if (eligibility.reason) {
    reviveStatusText = eligibility.reason;
  }

  const lines: string[] = [
    `#### ${lead.id} — ${lead.name || 'Unnamed Lead'} (${formatChannelName(lead.channel)})`,
    '',
    `- **Terminal Status:** ${CADENCE_STATUS_LABELS[status]} (\`${status}\`)`,
    `- **Permanent Suppression:** ${isHostile ? 'true (Both Channels)' : 'false'}`,
    `- **Rejection / Suppression Reason:** ${lead.rejection_reason || lead.cancelledReason || '—'}`,
    `- **Outcome:** ${lead.outcome || '—'} · **Cancelled At:** ${cleanDate(lead.cancelledAt)} · **Completed At:** ${cleanDate(lead.completedAt)}`,
    `- **Closed Reference Date:** ${closedRef || '—'} · **Revive Eligibility:** ${reviveStatusText}`,
    `- **Cadence Send Dates:** D0: ${cleanDate(lead.initialSentDate || lead.dmSentAt)} · D4: ${cleanDate(lead.followup1SentDate)} · D8: ${cleanDate(lead.followup2SentDate)} · D14: ${cleanDate(lead.followup3SentDate)} · Followups: ${lead.followupCount ?? 0} · Seen: ${lead.isSeen ? 'Yes' : 'No'}`,
  ];

  const contactParts = formatContactLines(lead);
  if (contactParts.length > 0) {
    lines.push(`- ${contactParts.join(' · ')}`);
  }

  if (lead.reply_date || lead.reply_text) {
    lines.push(
      `- **Reply Info:** Date: ${cleanDate(lead.reply_date || lead.repliedAt)} · Channel: ${lead.reply_channel || '—'}`
    );
    if (lead.reply_text?.trim()) {
      lines.push('', '**Reply Text:**', formatBlockquote(lead.reply_text));
    }
  }

  if (touches.length > 0) {
    lines.push('', ...renderManualTouchesSection(lead));
  }
  if (lead.revive_thread_count || lead.revived_at) {
    lines.push(
      `- **Thread History:** Thread Count: ${(lead.revive_thread_count ?? 0) + 1} · Last Revived: ${cleanDate(lead.revived_at)}`
    );
  }
  if (lead.quickNote?.trim()) {
    lines.push('', '**Quick Note:**', formatBlockquote(lead.quickNote));
  }
  if (lead.notes?.trim()) {
    lines.push('', '**Notes:**', formatBlockquote(lead.notes));
  }

  return lines.join('\n');
}

export interface ProgressExportInput {
  instagramLeads: ChannelLead[];
  combinedLeads: ChannelLead[];
  todayStr?: string;
}

/**
 * Generates a full Markdown snapshot containing every metric, card, reminder,
 * manual touch log, mockup state, and terminal suppression rule visible in the
 * Sales Pipeline Progress page.
 */
export function generateProgressMarkdown({
  instagramLeads,
  combinedLeads,
  todayStr = getLocalTodayStr(),
}: ProgressExportInput): string {
  const exportedIso = new Date().toISOString();

  const activeIgLeads = instagramLeads.filter((l) => !l.isArchived);
  const activeCombinedLeads = combinedLeads.filter((l) => !l.isArchived);
  const allActiveLeads = [...activeIgLeads, ...activeCombinedLeads];

  const metrics = computeSalesPipelineMetrics(allActiveLeads, todayStr);

  // Replied leads (sorted identically to ProgressPage.tsx)
  const sortReplies = (pool: ChannelLead[]) =>
    pool
      .filter((l) => isProtectedPostReplyStatus(normalizeLegacyLeadStatus(l.leadStatus, l)))
      .sort((a, b) => {
        const remA = getReplyReminder(a, todayStr).daysSinceTouch;
        const remB = getReplyReminder(b, todayStr).daysSinceTouch;
        if (remB !== remA) return remB - remA;
        return (a.numericId ?? 99999) - (b.numericId ?? 99999);
      });

  const igReplies = sortReplies(activeIgLeads);
  const combinedReplies = sortReplies(activeCombinedLeads);

  // Mockups (exact match with ProgressPage.tsx)
  const mockupLeads = allActiveLeads
    .filter((l) => isMockupLead(l, normalizeLegacyLeadStatus(l.leadStatus, l)))
    .sort((a, b) => (a.numericId ?? 99999) - (b.numericId ?? 99999));

  // Dead & Blocked (exact match with ProgressPage.tsx)
  const deadBlockedLeads = allActiveLeads
    .filter((l) => {
      const status = normalizeLegacyLeadStatus(l.leadStatus, l);
      return isTerminalLeadStatus(status) || isLeadPermanentlySuppressed(l);
    })
    .sort((a, b) => (a.numericId ?? 99999) - (b.numericId ?? 99999));

  // D8 Stale Proof failing leads (exact match with computeSalesPipelineMetrics)
  const staleD8Leads = allActiveLeads
    .filter((lead) => {
      const status = normalizeLegacyLeadStatus(lead.leadStatus, lead);
      if (status !== 'contacted') return false;
      if ((lead.followupCount ?? 0) !== 1 || lead.followup2SentDate) return false;
      return !validateD8ProofFreshness(lead, todayStr).allowed;
    })
    .sort((a, b) => (a.numericId ?? 99999) - (b.numericId ?? 99999));

  // Remaining active pipeline leads (contacted & uncontacted)
  const contactedLeads = allActiveLeads
    .filter((l) => normalizeLegacyLeadStatus(l.leadStatus, l) === 'contacted')
    .sort((a, b) => (a.numericId ?? 99999) - (b.numericId ?? 99999));

  const uncontactedLeads = allActiveLeads
    .filter((l) => normalizeLegacyLeadStatus(l.leadStatus, l) === 'uncontacted')
    .sort((a, b) => (a.numericId ?? 99999) - (b.numericId ?? 99999));

  // Archived / Backstage leads carrying pipeline records
  let backstageStored: ChannelLead[] = [];
  try {
    backstageStored = loadBackstageLeads();
  } catch {
    backstageStored = [];
  }
  const archivedFromProps = [
    ...instagramLeads.filter((l) => l.isArchived),
    ...combinedLeads.filter((l) => l.isArchived),
  ];
  const archivedMap = new Map<string, ChannelLead>();
  [...archivedFromProps, ...backstageStored].forEach((lead) => {
    if (!lead || !lead.id) return;
    archivedMap.set(`${lead.channel}::${lead.id}`, lead);
  });
  const archivedPipelineLeads = Array.from(archivedMap.values()).filter((l) => {
    const st = normalizeLegacyLeadStatus(l.leadStatus, l);
    return (
      isProtectedPostReplyStatus(st) ||
      isTerminalLeadStatus(st) ||
      isLeadPermanentlySuppressed(l) ||
      isMockupLead(l, st)
    );
  });

  const sections: string[] = [];

  // =========================================================================
  // HEADER & SUMMARY
  // =========================================================================
  sections.push(
    [
      '# Sales Pipeline Progress — Complete Export',
      '',
      `- **Export Date (Local):** ${todayStr}`,
      `- **Exported Timestamp (UTC):** ${exportedIso}`,
      `- **Active Leads Total:** ${metrics.totalLeads} (Instagram: ${activeIgLeads.length} · Combined: ${activeCombinedLeads.length})`,
      `- **Post-Reply Leads:** ${igReplies.length + combinedReplies.length} (Instagram: ${igReplies.length} · Combined: ${combinedReplies.length})`,
      `- **Mockups in Pipeline:** ${mockupLeads.length}`,
      `- **Dead & Blocked Leads:** ${deadBlockedLeads.length} (Closed No Reply: ${metrics.statusCounts.closed_no_reply} · Rejected: ${metrics.statusCounts.rejected} · Hostile: ${metrics.statusCounts.hostile})`,
      `- **In-Cadence Contacted:** ${contactedLeads.length} · **Uncontacted:** ${uncontactedLeads.length}`,
    ].join('\n')
  );

  // =========================================================================
  // SECTION 1: DASHBOARD METRICS (3 ROWS)
  // =========================================================================
  const statusRows = ALL_CADENCE_LEAD_STATUSES.map((st) => {
    const count = metrics.statusCounts[st] || 0;
    const pct = metrics.totalLeads > 0 ? ((count / metrics.totalLeads) * 100).toFixed(1) : '0.0';
    return `| ${CADENCE_STATUS_LABELS[st]} | \`${st}\` | ${count} | ${pct}% |`;
  });

  const dashboardLines: string[] = [
    '---',
    '',
    '## 1. Dashboard Metrics',
    '',
    `### Row 1 · Counts Per Lead Status (${metrics.totalLeads} active leads)`,
    '',
    '| Label | Status Key | Count | Share |',
    '| --- | --- | ---: | ---: |',
    ...statusRows,
    '',
    '### Row 2 · Pipeline Conversion Rates',
    '',
    '| Metric | Value | Formula / Breakdown |',
    '| --- | ---: | --- |',
    `| Reply Rate | ${metrics.replyRate}% | ${metrics.repliedCount} replied / ${metrics.contactedPoolCount} contacted |`,
    `| Mockup-Request Rate | ${metrics.mockupRequestRate}% | ${metrics.mockupRequestedCount} requested / ${metrics.repliedCount || metrics.contactedPoolCount} replies |`,
    `| Delivery Rate | ${metrics.deliveryRate}% | ${metrics.mockupDeliveredCount} delivered / ${metrics.mockupRequestedCount} requested |`,
    `| Close Rate | ${metrics.closeRate}% | ${metrics.clientCount} clients / ${metrics.contactedPoolCount} contacted |`,
    '',
    '### Row 3 · Median Velocity (Days) & Proof Guard Readiness',
    '',
    '| Metric | Value | Notes |',
    '| --- | ---: | --- |',
    `| D0 → Reply | ${metrics.medianDaysInitialToReply !== null ? `${metrics.medianDaysInitialToReply}d` : '—'} | Median calendar days |`,
    `| Reply → Requested | ${metrics.medianDaysReplyToMockupRequest !== null ? `${metrics.medianDaysReplyToMockupRequest}d` : '—'} | Median calendar days |`,
    `| Requested → Delivered | ${metrics.medianDaysRequestToDelivery !== null ? `${metrics.medianDaysRequestToDelivery}d` : '—'} | Median calendar days |`,
    `| Delivered → Response | ${metrics.medianDaysDeliveryToResponse !== null ? `${metrics.medianDaysDeliveryToResponse}d` : '—'} | Median calendar days |`,
    `| D8 Stale Proof | ${metrics.staleOrMissingProofD8Count} | Contacted leads needing fresh ≤7d D8 proof |`,
  ];

  if (staleD8Leads.length > 0) {
    dashboardLines.push(
      '',
      '#### Contacted Leads Failing D8 Proof Freshness Check',
      '',
      '| ID | Channel | Name | Proof Captured Date | Age (Days) | Seasonal Match | Guard Reason |',
      '| --- | --- | --- | --- | ---: | --- | --- |'
    );
    staleD8Leads.forEach((lead) => {
      const check = validateD8ProofFreshness(lead, todayStr);
      dashboardLines.push(
        `| ${escapeTableCell(lead.id)} | ${escapeTableCell(lead.channel)} | ${escapeTableCell(lead.name)} | ${escapeTableCell(check.capturedDate)} | ${check.ageDays !== null ? check.ageDays : '—'} | ${escapeTableCell(check.seasonalMatch)} | ${escapeTableCell(check.reason)} |`
      );
    });
  }

  sections.push(dashboardLines.join('\n'));

  // =========================================================================
  // SECTION 2: REPLIED LEADS (INSTAGRAM & COMBINED)
  // =========================================================================
  const repliesLines: string[] = [
    '---',
    '',
    `## 2. Replied Leads & Manual Touchpoints (${igReplies.length + combinedReplies.length} total)`,
    '',
    `### 2A. Instagram Replies (${igReplies.length})`,
    '',
  ];

  if (igReplies.length === 0) {
    repliesLines.push('_No replied leads in Instagram._', '');
  } else {
    igReplies.forEach((lead, idx) => {
      if (idx > 0) repliesLines.push('');
      repliesLines.push(renderReplyLeadDetail(lead, todayStr));
    });
    repliesLines.push('');
  }

  repliesLines.push(`### 2B. Combined Replies (${combinedReplies.length})`, '');

  if (combinedReplies.length === 0) {
    repliesLines.push('_No replied leads in Combined._');
  } else {
    combinedReplies.forEach((lead, idx) => {
      if (idx > 0) repliesLines.push('');
      repliesLines.push(renderReplyLeadDetail(lead, todayStr));
    });
  }

  sections.push(repliesLines.join('\n').trimEnd());

  // =========================================================================
  // SECTION 3: MOCKUPS PIPELINE (5 KANBAN COLUMNS)
  // =========================================================================
  const mockupLines: string[] = [
    '---',
    '',
    `## 3. Mockups Pipeline (${mockupLeads.length} total)`,
    '',
    '| Kanban Stage | State Key | Count |',
    '| --- | --- | ---: |',
  ];

  MOCKUP_COLUMNS.forEach((col) => {
    const count = mockupLeads.filter((l) => getEffectiveMockupState(l) === col.id).length;
    mockupLines.push(`| ${col.label} | \`${col.id}\` | ${count} |`);
  });

  if (mockupLeads.length === 0) {
    mockupLines.push('', '_No leads in the Mockups pipeline._');
  } else {
    MOCKUP_COLUMNS.forEach((col) => {
      const colLeads = mockupLeads.filter((l) => getEffectiveMockupState(l) === col.id);
      mockupLines.push('', `### 3.${MOCKUP_COLUMNS.indexOf(col) + 1} ${col.label} (${colLeads.length})`, '');
      if (colLeads.length === 0) {
        mockupLines.push(`_No mockups in ${col.label.toLowerCase()}._`);
      } else {
        colLeads.forEach((lead, idx) => {
          if (idx > 0) mockupLines.push('');
          mockupLines.push(renderMockupLeadDetail(lead, todayStr));
        });
      }
    });
  }

  sections.push(mockupLines.join('\n').trimEnd());

  // =========================================================================
  // SECTION 4: DEAD & BLOCKED (TERMINAL STATUS LEADS)
  // =========================================================================
  const deadLines: string[] = [
    '---',
    '',
    `## 4. Dead & Blocked Leads (${deadBlockedLeads.length} total)`,
    '',
    '- **Rules:** `hostile` sets `permanent_suppression = true`, cannot be revived, and blocks both channels. `closed_no_reply` requires ≥ 60 days before starting a new thread.',
    '',
  ];

  if (deadBlockedLeads.length === 0) {
    deadLines.push('_No dead or blocked leads._');
  } else {
    deadBlockedLeads.forEach((lead, idx) => {
      if (idx > 0) deadLines.push('');
      deadLines.push(renderDeadBlockedLeadDetail(lead, todayStr));
    });
  }

  sections.push(deadLines.join('\n').trimEnd());

  // =========================================================================
  // SECTION 5: ACTIVE OUTREACH PIPELINE INDEX (CONTACTED & UNCONTACTED)
  // =========================================================================
  const activeIndexLines: string[] = [
    '---',
    '',
    `## 5. Active Cadence & Uncontacted Index (${contactedLeads.length + uncontactedLeads.length} leads)`,
    '',
    `### 5A. Contacted (In-Cadence) (${contactedLeads.length})`,
    '',
  ];

  if (contactedLeads.length === 0) {
    activeIndexLines.push('_No leads currently in active contacted cadence._');
  } else {
    activeIndexLines.push(
      '| ID | Channel | Name | Scheduled | D0 Sent | D4 Sent | D8 Sent | D14 Sent | Followups | Seen | D8 Proof Date | Quick Note |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | ---: | --- | --- | --- |'
    );
    contactedLeads.forEach((lead) => {
      activeIndexLines.push(
        `| ${escapeTableCell(lead.id)} | ${escapeTableCell(lead.channel)} | ${escapeTableCell(lead.name)} | ${escapeTableCell(cleanDate(lead.scheduledDate))} | ${escapeTableCell(cleanDate(lead.initialSentDate || lead.dmSentAt))} | ${escapeTableCell(cleanDate(lead.followup1SentDate))} | ${escapeTableCell(cleanDate(lead.followup2SentDate))} | ${escapeTableCell(cleanDate(lead.followup3SentDate))} | ${lead.followupCount ?? 0} | ${lead.isSeen ? 'Yes' : 'No'} | ${escapeTableCell(getEffectiveProofCapturedDate(lead))} | ${escapeTableCell(lead.quickNote)} |`
      );
    });
  }

  activeIndexLines.push('', `### 5B. Uncontacted (${uncontactedLeads.length})`, '');

  if (uncontactedLeads.length === 0) {
    activeIndexLines.push('_No uncontacted leads._');
  } else {
    activeIndexLines.push(
      '| ID | Channel | Name | Scheduled | Warmed Up | Link | Quick Note |',
      '| --- | --- | --- | --- | --- | --- | --- |'
    );
    uncontactedLeads.forEach((lead) => {
      activeIndexLines.push(
        `| ${escapeTableCell(lead.id)} | ${escapeTableCell(lead.channel)} | ${escapeTableCell(lead.name)} | ${escapeTableCell(cleanDate(lead.scheduledDate))} | ${lead.isWarmedUp ? 'Yes' : 'No'} | ${escapeTableCell(lead.link || lead.platformLink)} | ${escapeTableCell(lead.quickNote)} |`
      );
    });
  }

  sections.push(activeIndexLines.join('\n').trimEnd());

  // =========================================================================
  // SECTION 6: ARCHIVED / BACKSTAGE PIPELINE RECORDS (IF ANY)
  // =========================================================================
  if (archivedPipelineLeads.length > 0) {
    const archivedLines: string[] = [
      '---',
      '',
      `## 6. Archived / Backstage Pipeline Records (${archivedPipelineLeads.length})`,
      '',
      '_Note: Archived leads are excluded from active Dashboard counts above, listed here for completeness._',
      '',
      '| ID | Channel | Name | Status | Permanent Suppression | Reply Date | Mockup URL | Archived At |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ];
    archivedPipelineLeads
      .sort((a, b) => (a.numericId ?? 99999) - (b.numericId ?? 99999))
      .forEach((lead) => {
        const st = normalizeLegacyLeadStatus(lead.leadStatus, lead);
        archivedLines.push(
          `| ${escapeTableCell(lead.id)} | ${escapeTableCell(lead.channel)} | ${escapeTableCell(lead.name)} | ${escapeTableCell(CADENCE_STATUS_LABELS[st])} | ${isLeadPermanentlySuppressed(lead) ? 'Yes' : 'No'} | ${escapeTableCell(cleanDate(lead.reply_date || lead.repliedAt))} | ${escapeTableCell(getMockupUrl(lead))} | ${escapeTableCell(cleanDate(lead.archivedAt))} |`
        );
      });
    sections.push(archivedLines.join('\n').trimEnd());
  }

  return sections.join('\n\n') + '\n';
}

export function exportProgressMarkdown(
  instagramLeads: ChannelLead[],
  combinedLeads: ChannelLead[],
  todayStr = getLocalTodayStr()
): { filename: string; activeCount: number } {
  const mdContent = generateProgressMarkdown({
    instagramLeads,
    combinedLeads,
    todayStr,
  });
  const filename = `sales_pipeline_progress_${todayStr}.md`;
  const blob = new Blob([mdContent], { type: 'text/markdown;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  const activeCount =
    instagramLeads.filter((l) => !l.isArchived).length +
    combinedLeads.filter((l) => !l.isArchived).length;

  return { filename, activeCount };
}
