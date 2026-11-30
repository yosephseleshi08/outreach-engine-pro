interface CfD1PreparedStatement {
  bind(...values: unknown[]): CfD1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<{ success?: boolean }>;
}

interface CfD1Database {
  prepare(query: string): CfD1PreparedStatement;
}

interface CfKVNamespace {
  get(key: string, type?: 'text'): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

interface CfEnv {
  CRM_SECRET_TOKEN?: string;
  ALLOWED_ORIGINS?: string;
  DB?: CfD1Database;
  CRM_KV?: CfKVNamespace;
}

interface CfContext {
  request: Request;
  env: CfEnv;
  params: Record<string, string | string[]>;
}

const VALID_LEAD_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

function getCorsHeaders(request: Request, env: CfEnv): Record<string, string> {
  const origin = request.headers.get('origin');
  if (!origin) return {};

  const allowedList = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  let isSameHost = false;
  try {
    const reqUrl = new URL(request.url);
    const originUrl = new URL(origin);
    isSameHost = reqUrl.host === originUrl.host;
  } catch {
    isSameHost = false;
  }

  if (isSameHost || allowedList.includes(origin)) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Vary': 'Origin',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    };
  }

  return {};
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  corsHeaders: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders,
    },
  });
}

async function timingSafeTokenEqual(provided: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [aHash, bHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  const aBytes = new Uint8Array(aHash);
  const bBytes = new Uint8Array(bHash);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0 && provided.length === expected.length;
}

async function verifyBearerAuth(
  request: Request,
  env: CfEnv
): Promise<{ ok: boolean; status: number; error?: string }> {
  const configuredToken = (env.CRM_SECRET_TOKEN || '').trim();
  if (!configuredToken) {
    return {
      ok: false,
      status: 503,
      error: 'CRM_SECRET_TOKEN is not configured on the server.',
    };
  }

  const authHeader = request.headers.get('authorization');
  if (!authHeader) {
    return { ok: false, status: 401, error: 'Missing Authorization Bearer token.' };
  }

  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return { ok: false, status: 401, error: 'Invalid Authorization header format.' };
  }

  const isValid = await timingSafeTokenEqual(match[1].trim(), configuredToken);
  if (!isValid) {
    return { ok: false, status: 401, error: 'Unauthorized: invalid Bearer token.' };
  }

  return { ok: true, status: 200 };
}

function sanitizeAuditPayload(
  input: Record<string, unknown>,
  nowIso: string
): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(input)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (typeof val === 'string') {
      clean[key] = val.slice(0, 4000);
    } else if (typeof val === 'number' || typeof val === 'boolean' || val === null) {
      clean[key] = val;
    } else if (Array.isArray(val)) {
      clean[key] = val.slice(0, 50);
    } else if (val && typeof val === 'object') {
      clean[key] = val;
    }
  }
  clean.updatedAt = nowIso;
  return clean;
}

export async function onRequestOptions(context: CfContext): Promise<Response> {
  const corsHeaders = getCorsHeaders(context.request, context.env);
  return new Response(null, { status: 204, headers: corsHeaders });
}

export async function onRequestPost(context: CfContext): Promise<Response> {
  const { request, env, params } = context;
  const corsHeaders = getCorsHeaders(request, env);

  const auth = await verifyBearerAuth(request, env);
  if (!auth.ok) {
    return jsonResponse({ success: false, error: auth.error || 'Unauthorized' }, auth.status, corsHeaders);
  }

  const rawLeadId = String(Array.isArray(params.leadId) ? params.leadId[0] : params.leadId || '').trim();
  if (!VALID_LEAD_ID_REGEX.test(rawLeadId)) {
    return jsonResponse({ success: false, error: 'Invalid lead ID format.' }, 400, corsHeaders);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ success: false, error: 'Request body must be valid JSON.' }, 400, corsHeaders);
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ success: false, error: 'Request body must be a JSON object.' }, 400, corsHeaders);
  }

  if (Object.keys(body).length === 0) {
    return jsonResponse({ success: false, error: 'Audit JSON payload cannot be empty.' }, 400, corsHeaders);
  }

  const nowIso = new Date().toISOString();
  const sanitizedAudit = sanitizeAuditPayload(body as Record<string, unknown>, nowIso);
  const serializedAudit = JSON.stringify(sanitizedAudit);
  if (new TextEncoder().encode(serializedAudit).byteLength > 32 * 1024) {
    return jsonResponse({ success: false, error: 'Audit payload exceeds 32KB limit.' }, 400, corsHeaders);
  }

  const canonicalLeadId = rawLeadId.toUpperCase();

  if (env.DB) {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS channel_leads (
         id TEXT PRIMARY KEY,
         channel TEXT NOT NULL,
         name TEXT,
         evidence_images TEXT NOT NULL DEFAULT '[]',
         audit_notes TEXT,
         updated_at TEXT NOT NULL
       )`
    ).run();

    const channel = canonicalLeadId.startsWith('IG-') ? 'instagram' : 'combined';
    const existingRow = await env.DB.prepare(
      `SELECT id FROM channel_leads WHERE UPPER(id) = UPPER(?)`
    )
      .bind(canonicalLeadId)
      .first<{ id: string }>();

    if (existingRow) {
      await env.DB.prepare(`UPDATE channel_leads SET audit_notes = ?, updated_at = ? WHERE id = ?`)
        .bind(serializedAudit, nowIso, existingRow.id)
        .run();
    } else {
      await env.DB.prepare(
        `INSERT INTO channel_leads (id, channel, name, evidence_images, audit_notes, updated_at)
         VALUES (?, ?, ?, '[]', ?, ?)`
      )
        .bind(canonicalLeadId, channel, `Lead ${canonicalLeadId}`, serializedAudit, nowIso)
        .run();
    }
  } else if (env.CRM_KV) {
    await env.CRM_KV.put(`lead_audit:${canonicalLeadId}`, serializedAudit);
  }

  return jsonResponse({ success: true, message: 'Audit saved' }, 200, corsHeaders);
}
