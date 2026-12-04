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
  put(
    key: string,
    value: string,
    options?: { metadata?: Record<string, unknown> }
  ): Promise<void>;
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
}

const COMMAND_CENTER_RECORD_ID = 'default';
const COMMAND_CENTER_KV_KEY = 'command_center_data:default';
const MAX_PAYLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_JSON_DEPTH = 20;

function readEnvString(
  env: CfEnv,
  key: 'CRM_SECRET_TOKEN' | 'ALLOWED_ORIGINS'
): string {
  const fromContextEnv = env?.[key];
  if (typeof fromContextEnv === 'string' && fromContextEnv.trim()) {
    return fromContextEnv.trim();
  }
  if (
    typeof process !== 'undefined' &&
    process.env &&
    typeof process.env[key] === 'string'
  ) {
    return process.env[key]!.trim();
  }
  return '';
}

const COMMAND_CENTER_ALLOWED_ORIGINS = [
  'https://ridge-command-center.ridgewebstudio.com',
];

function normalizeOriginKey(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    return new URL(trimmed).origin.toLowerCase();
  } catch {
    return trimmed.toLowerCase();
  }
}

function getCorsHeaders(request: Request, env: CfEnv): Record<string, string> {
  const origin = request.headers.get('origin');
  if (!origin) {
    return { Vary: 'Origin' };
  }

  const normalizedOrigin = normalizeOriginKey(origin);
  const allowedList = new Set([
    ...COMMAND_CENTER_ALLOWED_ORIGINS.map(normalizeOriginKey),
    ...readEnvString(env, 'ALLOWED_ORIGINS')
      .split(',')
      .map(normalizeOriginKey)
      .filter(Boolean),
  ]);

  let isSameHost = false;
  try {
    const reqUrl = new URL(request.url);
    const originUrl = new URL(origin);
    isSameHost = reqUrl.host.toLowerCase() === originUrl.host.toLowerCase();
  } catch {
    isSameHost = false;
  }

  if (isSameHost || (normalizedOrigin && allowedList.has(normalizedOrigin))) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
  }

  return { Vary: 'Origin' };
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  corsHeaders: Record<string, string>,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders,
      ...extraHeaders,
    },
  });
}

async function timingSafeTokenEqual(
  provided: string,
  expected: string
): Promise<boolean> {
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
  const configuredToken = readEnvString(env, 'CRM_SECRET_TOKEN');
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

function sanitizeJsonValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_JSON_DEPTH) return null;
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        continue;
      }
      if (val !== undefined) {
        clean[key] = sanitizeJsonValue(val, depth + 1);
      }
    }
    return clean;
  }
  return null;
}

function safeParseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

export async function onRequestOptions(context: CfContext): Promise<Response> {
  const corsHeaders = getCorsHeaders(context.request, context.env);
  return new Response(null, { status: 204, headers: corsHeaders });
}

export async function onRequestGet(context: CfContext): Promise<Response> {
  const { request, env } = context;
  const corsHeaders = getCorsHeaders(request, env);

  const auth = await verifyBearerAuth(request, env);
  if (!auth.ok) {
    return jsonResponse(
      { success: false, error: auth.error || 'Unauthorized' },
      auth.status,
      corsHeaders
    );
  }

  try {
    let storedData: Record<string, unknown> = {};

    if (env.DB) {
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS command_center_data (
           id TEXT PRIMARY KEY,
           data TEXT NOT NULL DEFAULT '{}',
           updated_at TEXT NOT NULL
         )`
      ).run();

      const row = await env.DB.prepare(
        `SELECT data FROM command_center_data WHERE id = ?`
      )
        .bind(COMMAND_CENTER_RECORD_ID)
        .first<{ data: string }>();

      storedData = safeParseJsonObject(row?.data);
    } else if (env.CRM_KV) {
      const raw = await env.CRM_KV.get(COMMAND_CENTER_KV_KEY, 'text');
      storedData = safeParseJsonObject(raw);
    }

    return jsonResponse(storedData, 200, corsHeaders, {
      'Cache-Control': 'no-store',
    });
  } catch (err) {
    console.error('Failed to retrieve Command Center data:', err);
    return jsonResponse(
      { success: false, error: 'Failed to retrieve Command Center data.' },
      500,
      corsHeaders
    );
  }
}

export async function onRequestPost(context: CfContext): Promise<Response> {
  const { request, env } = context;
  const corsHeaders = getCorsHeaders(request, env);

  const auth = await verifyBearerAuth(request, env);
  if (!auth.ok) {
    return jsonResponse(
      { success: false, error: auth.error || 'Unauthorized' },
      auth.status,
      corsHeaders
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(
      { success: false, error: 'Request body must be valid JSON.' },
      400,
      corsHeaders
    );
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse(
      { success: false, error: 'Request body must be a JSON object.' },
      400,
      corsHeaders
    );
  }

  const sanitized = sanitizeJsonValue(body) as Record<string, unknown>;
  const serialized = JSON.stringify(sanitized);
  if (new TextEncoder().encode(serialized).byteLength > MAX_PAYLOAD_BYTES) {
    return jsonResponse(
      { success: false, error: 'Payload exceeds 5MB limit.' },
      400,
      corsHeaders
    );
  }

  const nowIso = new Date().toISOString();

  try {
    if (env.DB) {
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS command_center_data (
           id TEXT PRIMARY KEY,
           data TEXT NOT NULL DEFAULT '{}',
           updated_at TEXT NOT NULL
         )`
      ).run();

      await env.DB.prepare(
        `INSERT INTO command_center_data (id, data, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           data = excluded.data,
           updated_at = excluded.updated_at`
      )
        .bind(COMMAND_CENTER_RECORD_ID, serialized, nowIso)
        .run();
    } else if (env.CRM_KV) {
      await env.CRM_KV.put(COMMAND_CENTER_KV_KEY, serialized, {
        metadata: { updatedAt: nowIso },
      });
    } else {
      return jsonResponse(
        {
          success: false,
          error: 'Persistent storage binding (D1 DB or CRM_KV) is not configured in Cloudflare.',
        },
        503,
        corsHeaders
      );
    }

    return jsonResponse({ success: true }, 200, corsHeaders);
  } catch (err) {
    console.error('Failed to save Command Center data:', err);
    return jsonResponse(
      { success: false, error: 'Failed to save Command Center data.' },
      500,
      corsHeaders
    );
  }
}
