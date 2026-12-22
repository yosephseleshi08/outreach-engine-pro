import { ChannelLead, MultiChannelType, VoiceType } from '../types';

export const IG_VOICE_TYPES: VoiceType[] = [
  'IG-1',
  'IG-2',
  'IG-3',
  'IG-4',
  'IG-5',
  'IG-6',
  'IG-7',
  'IG-8',
  'IG-9',
  'IG-10',
];
export const EMAIL_VOICE_TYPES: VoiceType[] = [
  'Email-1',
  'Email-2',
  'Email-3',
  'Email-4',
  'Email-5',
  'Email-6',
  'Email-7',
  'Email-8',
  'Email-9',
  'Email-10',
];
export const DEFAULT_IG_AUTO_VOICE_TYPES: VoiceType[] = IG_VOICE_TYPES.slice(0, 6);
export const DEFAULT_EMAIL_AUTO_VOICE_TYPES: VoiceType[] = EMAIL_VOICE_TYPES.slice(0, 4);
export const ALL_VOICE_TYPES: VoiceType[] = [...IG_VOICE_TYPES, ...EMAIL_VOICE_TYPES];

/**
 * Returns all allowed voice types (10 IG or 10 Email) for a given workspace channel.
 */
export function getWorkspaceVoiceTypes(channel: MultiChannelType): VoiceType[] {
  if (channel === 'instagram') {
    return IG_VOICE_TYPES;
  }
  return EMAIL_VOICE_TYPES;
}

/**
 * Checks whether a voice type value is valid for the given workspace channel.
 */
export function isValidWorkspaceVoiceType(
  voiceType: VoiceType | null | undefined,
  channel: MultiChannelType
): voiceType is Exclude<VoiceType, null> {
  if (!voiceType) return false;
  return getWorkspaceVoiceTypes(channel).includes(voiceType);
}

/**
 * Extracts numeric ID from lead or string identifier.
 */
export function extractLeadNumericId(
  leadOrId: ChannelLead | string | number | undefined | null,
  fallbackIndex = 0
): number {
  if (typeof leadOrId === 'number' && !isNaN(leadOrId) && leadOrId > 0) {
    return leadOrId;
  }
  if (typeof leadOrId === 'object' && leadOrId !== null) {
    if (typeof leadOrId.numericId === 'number' && !isNaN(leadOrId.numericId) && leadOrId.numericId > 0) {
      return leadOrId.numericId;
    }
    return extractLeadNumericId(leadOrId.id, fallbackIndex);
  }
  if (typeof leadOrId === 'string') {
    const match = leadOrId.match(/\d+/);
    if (match) {
      const parsed = parseInt(match[0], 10);
      if (!isNaN(parsed) && parsed > 0) return parsed;
    }
  }
  return fallbackIndex + 1;
}

/**
 * STRICT ID-TO-TYPE AUTO-ASSIGNMENT (Requirement 3)
 *
 * Instagram Leads:
 * ID ending in 1, 7, 13, 19 (i.e., (id - 1) % 6 === 0) = Type 1 (IG-1)
 * ID ending in 2, 8, 14, 20 = Type 2 (IG-2)
 * ID ending in 3, 9, 15, 21 = Type 3 (IG-3)
 * ID ending in 4, 10, 16, 22 = Type 4 (IG-4)
 * ID ending in 5, 11, 17, 23 = Type 5 (IG-5)
 * ID ending in 6, 12, 18, 24 = Type 6 (IG-6)
 *
 * Email/Combined Leads:
 * ID ending in 1, 5, 9, 13 (i.e., (id - 1) % 4 === 0) = Type 1 (Email-1)
 * ID ending in 2, 6, 10, 14 = Type 2 (Email-2)
 * ID ending in 3, 7, 11, 15 = Type 3 (Email-3)
 * ID ending in 4, 8, 12, 16 = Type 4 (Email-4)
 */
export function getStrictVoiceTypeForId(
  leadOrId: ChannelLead | string | number | undefined | null,
  channel: MultiChannelType,
  fallbackIndex = 0
): VoiceType {
  const numericId = extractLeadNumericId(leadOrId, fallbackIndex);

  if (channel === 'instagram') {
    const slot = (((numericId - 1) % 6) + 6) % 6; // 0..5 (default auto-assign cycles 6 IG types)
    return DEFAULT_IG_AUTO_VOICE_TYPES[slot]; // IG-1..IG-6
  }

  // Combined / Email (default auto-assign cycles 4 Email types)
  const slot = (((numericId - 1) % 4) + 4) % 4; // 0..3
  return DEFAULT_EMAIL_AUTO_VOICE_TYPES[slot]; // Email-1..Email-4
}

/**
 * Resolves the effective voice type for a lead:
 * - Respects a valid manual override (`isVoiceTypeOverridden === true`)
 * - Otherwise falls back to the default auto-assigned ID cycle (6 IG / 4 Email)
 */
export function getEffectiveVoiceType(
  lead: ChannelLead,
  channel: MultiChannelType,
  fallbackIndex = 0
): VoiceType {
  if (lead.isVoiceTypeOverridden && isValidWorkspaceVoiceType(lead.voiceType, channel)) {
    return lead.voiceType;
  }
  return getStrictVoiceTypeForId(lead, channel, fallbackIndex);
}

/**
 * Backward compatibility alias for sequential ID calls
 */
export function getRoundRobinVoiceType(
  indexOrLead: number | ChannelLead,
  channel: MultiChannelType
): VoiceType {
  if (typeof indexOrLead === 'number') {
    return getStrictVoiceTypeForId(indexOrLead + 1, channel, indexOrLead);
  }
  return getStrictVoiceTypeForId(indexOrLead, channel);
}

/**
 * Returns user-facing label for a voice type in the current workspace.
 * Supports IG-1..IG-10 for Instagram and Email-1..Email-10 for Combined/Email.
 */
export function getVoiceTypeDisplayLabel(
  voiceType: VoiceType | 'all' | null | undefined,
  channel: MultiChannelType
): string {
  if (!voiceType || voiceType === 'all') return 'All Types';
  if (channel === 'instagram') {
    if (IG_VOICE_TYPES.includes(voiceType)) return voiceType;
    return 'IG-1';
  }
  if (EMAIL_VOICE_TYPES.includes(voiceType)) return voiceType;
  return 'Email-1';
}

export interface WorkspaceFilterOption {
  value: VoiceType | 'all';
  label: string;
}

/**
 * Returns the exact filter dropdown options for the given workspace.
 * Instagram: All Types, IG-1 through IG-10.
 * Combined: All Types, Email-1 through Email-10.
 */
export function getWorkspaceFilterOptions(channel: MultiChannelType): WorkspaceFilterOption[] {
  const types = getWorkspaceVoiceTypes(channel).filter(
    (vt): vt is Exclude<VoiceType, null> => vt !== null
  );
  return [
    { value: 'all', label: 'All Types' },
    ...types.map((vt) => ({ value: vt, label: vt })),
  ];
}

/**
 * Recalculates auto-assigned ID-based voice types (6 IG / 4 Email) for leads
 * that have NOT been manually overridden. Manual voice type assignments are preserved.
 */
export function recalculateAllVoiceTypes(
  leads: ChannelLead[],
  channel: MultiChannelType
): ChannelLead[] {
  return leads.map((lead, idx) => {
    if (lead.isVoiceTypeOverridden && isValidWorkspaceVoiceType(lead.voiceType, channel)) {
      return lead;
    }
    const expectedType = getStrictVoiceTypeForId(lead, channel, idx);
    if (lead.voiceType === expectedType && !lead.isVoiceTypeOverridden) {
      return lead;
    }
    return {
      ...lead,
      voiceType: expectedType,
      isVoiceTypeOverridden: false,
    };
  });
}

/**
 * Ensures all leads have a valid assigned voiceType.
 * Preserves valid manual overrides; auto-assigns remaining leads using the 6 IG / 4 Email cycle.
 */
export function ensureVoiceTypeAssignments(
  leads: ChannelLead[],
  channel: MultiChannelType
): { updatedLeads: ChannelLead[]; hasChanges: boolean } {
  let hasChanges = false;

  const updatedLeads = leads.map((lead, idx) => {
    if (lead.isVoiceTypeOverridden && isValidWorkspaceVoiceType(lead.voiceType, channel)) {
      return lead;
    }
    const expectedType = getStrictVoiceTypeForId(lead, channel, idx);
    if (lead.voiceType !== expectedType || lead.isVoiceTypeOverridden) {
      hasChanges = true;
      return {
        ...lead,
        voiceType: expectedType,
        isVoiceTypeOverridden: false,
      };
    }

    return lead;
  });

  return { updatedLeads, hasChanges };
}

export interface VoiceTypeBadgeStyle {
  badgeClass: string;
  pillClass: string;
  activeFilterClass: string;
  dotColor: string;
  label: string;
}

/**
 * Returns visual color tokens and badge classes for any VoiceType.
 */
export function getVoiceTypeBadgeStyle(voiceType?: VoiceType | null): VoiceTypeBadgeStyle {
  switch (voiceType) {
    case 'IG-1':
      return {
        label: 'IG-1',
        badgeClass: 'bg-pink-500/15 text-pink-300 border-pink-500/30',
        pillClass: 'bg-pink-500/20 text-pink-200 border-pink-500/40 hover:bg-pink-500/30',
        activeFilterClass: 'bg-pink-500 text-slate-950 font-black shadow-lg shadow-pink-500/30 border-pink-400',
        dotColor: 'bg-pink-400',
      };
    case 'IG-2':
      return {
        label: 'IG-2',
        badgeClass: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
        pillClass: 'bg-purple-500/20 text-purple-200 border-purple-500/40 hover:bg-purple-500/30',
        activeFilterClass: 'bg-purple-500 text-white font-black shadow-lg shadow-purple-500/30 border-purple-400',
        dotColor: 'bg-purple-400',
      };
    case 'IG-3':
      return {
        label: 'IG-3',
        badgeClass: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
        pillClass: 'bg-violet-500/20 text-violet-200 border-violet-500/40 hover:bg-violet-500/30',
        activeFilterClass: 'bg-violet-500 text-white font-black shadow-lg shadow-violet-500/30 border-violet-400',
        dotColor: 'bg-violet-400',
      };
    case 'IG-4':
      return {
        label: 'IG-4',
        badgeClass: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
        pillClass: 'bg-indigo-500/20 text-indigo-200 border-indigo-500/40 hover:bg-indigo-500/30',
        activeFilterClass: 'bg-indigo-500 text-white font-black shadow-lg shadow-indigo-500/30 border-indigo-400',
        dotColor: 'bg-indigo-400',
      };
    case 'IG-5':
      return {
        label: 'IG-5',
        badgeClass: 'bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/30',
        pillClass: 'bg-fuchsia-500/20 text-fuchsia-200 border-fuchsia-500/40 hover:bg-fuchsia-500/30',
        activeFilterClass: 'bg-fuchsia-500 text-white font-black shadow-lg shadow-fuchsia-500/30 border-fuchsia-400',
        dotColor: 'bg-fuchsia-400',
      };
    case 'IG-6':
      return {
        label: 'IG-6',
        badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
        pillClass: 'bg-rose-500/20 text-rose-200 border-rose-500/40 hover:bg-rose-500/30',
        activeFilterClass: 'bg-rose-500 text-white font-black shadow-lg shadow-rose-500/30 border-rose-400',
        dotColor: 'bg-rose-400',
      };
    case 'IG-7':
      return {
        label: 'IG-7',
        badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
        pillClass: 'bg-amber-500/20 text-amber-200 border-amber-500/40 hover:bg-amber-500/30',
        activeFilterClass: 'bg-amber-500 text-slate-950 font-black shadow-lg shadow-amber-500/30 border-amber-400',
        dotColor: 'bg-amber-400',
      };
    case 'IG-8':
      return {
        label: 'IG-8',
        badgeClass: 'bg-orange-500/15 text-orange-300 border-orange-500/30',
        pillClass: 'bg-orange-500/20 text-orange-200 border-orange-500/40 hover:bg-orange-500/30',
        activeFilterClass: 'bg-orange-500 text-slate-950 font-black shadow-lg shadow-orange-500/30 border-orange-400',
        dotColor: 'bg-orange-400',
      };
    case 'IG-9':
      return {
        label: 'IG-9',
        badgeClass: 'bg-lime-500/15 text-lime-300 border-lime-500/30',
        pillClass: 'bg-lime-500/20 text-lime-200 border-lime-500/40 hover:bg-lime-500/30',
        activeFilterClass: 'bg-lime-500 text-slate-950 font-black shadow-lg shadow-lime-500/30 border-lime-400',
        dotColor: 'bg-lime-400',
      };
    case 'IG-10':
      return {
        label: 'IG-10',
        badgeClass: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
        pillClass: 'bg-sky-500/20 text-sky-200 border-sky-500/40 hover:bg-sky-500/30',
        activeFilterClass: 'bg-sky-500 text-slate-950 font-black shadow-lg shadow-sky-500/30 border-sky-400',
        dotColor: 'bg-sky-400',
      };
    case 'Email-1':
      return {
        label: 'Email-1',
        badgeClass: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
        pillClass: 'bg-blue-500/20 text-blue-200 border-blue-500/40 hover:bg-blue-500/30',
        activeFilterClass: 'bg-blue-500 text-white font-black shadow-lg shadow-blue-500/30 border-blue-400',
        dotColor: 'bg-blue-400',
      };
    case 'Email-2':
      return {
        label: 'Email-2',
        badgeClass: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
        pillClass: 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40 hover:bg-cyan-500/30',
        activeFilterClass: 'bg-cyan-500 text-slate-950 font-black shadow-lg shadow-cyan-500/30 border-cyan-400',
        dotColor: 'bg-cyan-400',
      };
    case 'Email-3':
      return {
        label: 'Email-3',
        badgeClass: 'bg-teal-500/15 text-teal-300 border-teal-500/30',
        pillClass: 'bg-teal-500/20 text-teal-200 border-teal-500/40 hover:bg-teal-500/30',
        activeFilterClass: 'bg-teal-500 text-slate-950 font-black shadow-lg shadow-teal-500/30 border-teal-400',
        dotColor: 'bg-teal-400',
      };
    case 'Email-4':
      return {
        label: 'Email-4',
        badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
        pillClass: 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40 hover:bg-emerald-500/30',
        activeFilterClass: 'bg-emerald-500 text-slate-950 font-black shadow-lg shadow-emerald-500/30 border-emerald-400',
        dotColor: 'bg-emerald-400',
      };
    case 'Email-5':
      return {
        label: 'Email-5',
        badgeClass: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
        pillClass: 'bg-sky-500/20 text-sky-200 border-sky-500/40 hover:bg-sky-500/30',
        activeFilterClass: 'bg-sky-500 text-slate-950 font-black shadow-lg shadow-sky-500/30 border-sky-400',
        dotColor: 'bg-sky-400',
      };
    case 'Email-6':
      return {
        label: 'Email-6',
        badgeClass: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
        pillClass: 'bg-indigo-500/20 text-indigo-200 border-indigo-500/40 hover:bg-indigo-500/30',
        activeFilterClass: 'bg-indigo-500 text-white font-black shadow-lg shadow-indigo-500/30 border-indigo-400',
        dotColor: 'bg-indigo-400',
      };
    case 'Email-7':
      return {
        label: 'Email-7',
        badgeClass: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
        pillClass: 'bg-violet-500/20 text-violet-200 border-violet-500/40 hover:bg-violet-500/30',
        activeFilterClass: 'bg-violet-500 text-white font-black shadow-lg shadow-violet-500/30 border-violet-400',
        dotColor: 'bg-violet-400',
      };
    case 'Email-8':
      return {
        label: 'Email-8',
        badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
        pillClass: 'bg-amber-500/20 text-amber-200 border-amber-500/40 hover:bg-amber-500/30',
        activeFilterClass: 'bg-amber-500 text-slate-950 font-black shadow-lg shadow-amber-500/30 border-amber-400',
        dotColor: 'bg-amber-400',
      };
    case 'Email-9':
      return {
        label: 'Email-9',
        badgeClass: 'bg-orange-500/15 text-orange-300 border-orange-500/30',
        pillClass: 'bg-orange-500/20 text-orange-200 border-orange-500/40 hover:bg-orange-500/30',
        activeFilterClass: 'bg-orange-500 text-slate-950 font-black shadow-lg shadow-orange-500/30 border-orange-400',
        dotColor: 'bg-orange-400',
      };
    case 'Email-10':
      return {
        label: 'Email-10',
        badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
        pillClass: 'bg-rose-500/20 text-rose-200 border-rose-500/40 hover:bg-rose-500/30',
        activeFilterClass: 'bg-rose-500 text-white font-black shadow-lg shadow-rose-500/30 border-rose-400',
        dotColor: 'bg-rose-400',
      };
    default:
      return {
        label: 'Unassigned',
        badgeClass: 'bg-slate-800/80 text-slate-400 border-white/10',
        pillClass: 'bg-slate-800 text-slate-400 border-white/10 hover:bg-slate-700',
        activeFilterClass: 'bg-slate-700 text-white font-bold border-white/20',
        dotColor: 'bg-slate-500',
      };
  }
}

/**
 * Formats a clean, high-converting DeepSeek batch prompt with voice instructions
 * and numbered prospect lead analyses.
 */
export function formatDeepSeekBatchPrompt(
  leads: ChannelLead[],
  activeVoiceFilter: VoiceType | 'all',
  channel: MultiChannelType
): string {
  const targetTypeLabel: string = !activeVoiceFilter || activeVoiceFilter === 'all' ? 'Multi-Voice Batch' : activeVoiceFilter;
  const channelLabel = channel === 'instagram' ? 'Instagram DMs' : 'Email & Dual-Channel Outreach';

  const header = [
    `# DEEPSEEK BATCH OUTREACH PROMPT: ${targetTypeLabel.toUpperCase()}`,
    `Channel: ${channelLabel}`,
    `Batch Size: ${leads.length} Prospects`,
    `Voice Persona: ${targetTypeLabel}`,
    '',
    '## INSTRUCTIONS FOR DEEPSEEK:',
    `You are an elite B2B sales copywriter writing personalized outreach in the "${targetTypeLabel}" persona.`,
    'Write a concise, high-converting 4-step sequence for each prospect based on their specific Lead Analysis breakdown below:',
    '- Step 1: Initial Pitch (<280 characters for IG, punchy & conversational, value-first).',
    '- Step 2: Day 4 Follow-Up (Value Check-In: kitchen ticket PDF / quick win tip).',
    '- Step 3: Day 8 Follow-Up (Social proof / 12% takeout surge case study).',
    '- Step 4: Day 14 Final Breakup (60-second Loom audit offer or archive file notice).',
    '',
    'STRICT RULES:',
    '1. Do not use generic filler ("Hope this email finds you well", "I stumbled across your profile").',
    '2. Directly mention specific hooks, menu items, or website flaws from each prospect\'s analysis.',
    '3. Output each prospect clearly numbered with separate fields for Step 1, Step 2, Step 3, and Step 4.',
    '',
    '=================================================================',
    '## PROSPECTS TO GENERATE MESSAGES FOR:',
    '=================================================================',
    '',
  ].join('\n');

  const prospectsBlock = leads
    .map((lead, idx) => {
      const link = lead.link || lead.instagram || lead.email || 'N/A';
      const city = lead.city || 'Local area';
      const voice = lead.voiceType || targetTypeLabel;

      // Extract existing analysis or fallback details
      const analysisContent =
        lead.leadAnalysis?.trim() ||
        lead.prompt?.trim() ||
        lead.customPitch?.trim() ||
        (lead.rawDetails ? JSON.stringify(lead.rawDetails, null, 2) : 'No lead analysis text currently recorded.');

      return [
        `### PROSPECT ${idx + 1}: ${lead.name}`,
        `- Lead ID: ${lead.id}`,
        `- Assigned Voice: ${voice}`,
        `- Channel Link: ${link}`,
        `- City / Market: ${city}`,
        `- Lead Analysis & Business Breakdown:`,
        analysisContent,
        '',
        '---',
        '',
      ].join('\n');
    })
    .join('\n');

  const footer = [
    '',
    '=================================================================',
    '## OUTPUT FORMAT REQUIRED FROM DEEPSEEK:',
    'For each Prospect (1 to ' + leads.length + '), return:',
    'Prospect [Number]: [Name]',
    '- Initial DM (Day 0): [Pitch < 280 chars]',
    '- Day 4 Follow-Up: [Value Check-In < 60 words]',
    '- Day 8 Follow-Up: [Social Proof < 60 words]',
    '- Day 14 Breakup: [Final Loom Nudge < 60 words]',
    '=================================================================',
  ].join('\n');

  return header + prospectsBlock + footer;
}
