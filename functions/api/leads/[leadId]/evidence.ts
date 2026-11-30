interface CfD1PreparedStatement {
  bind(...values: unknown[]): CfD1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<{ success?: boolean }>;
}

interface CfD1Database {
  prepare(query: string): CfD1PreparedStatement;
}

interface CfKVNamespace {
  get(key: string, type?: 'text' | 'json' | 'arrayBuffer'): Promise<any>;
  put(key: string, value: string | ArrayBuffer | ArrayBufferView, options?: { metadata?: Record<string, unknown> }): Promise<void>;
}

interface CfR2Bucket {
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | ReadableStream | string,
    options?: { httpMetadata?: { contentType?: string } }
  ): Promise<unknown>;
}

interface CfEnv {
  CRM_SECRET_TOKEN?: string;
  ALLOWED_ORIGINS?: string;
  DB?: CfD1Database;
  CRM_KV?: CfKVNamespace;
  EVIDENCE_BUCKET?: CfR2Bucket;
}

interface CfContext {
  request: Request;
  env: CfEnv;
  params: Record<string, string | string[]>;
}

interface StoredEvidenceImage {
  id: string;
  dataUrl: string;
  url?: string;
  imageUrl?: string;
  fileName: string;
  uploadedAt: string;
  source?: string;
}

const VALID_LEAD_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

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

  const provided = match[1].trim();
  const isValid = await timingSafeTokenEqual(provided, configuredToken);
  if (!isValid) {
    return { ok: false, status: 401, error: 'Unauthorized: invalid Bearer token.' };
  }

  return { ok: true, status: 200 };
}

function detectSafeImageFormat(
  bytes: Uint8Array
): { ext: '.png' | '.jpg' | '.webp' | '.gif'; contentType: string } | null {
  if (!bytes || bytes.length < 12) return null;

  const isPng =
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a;
  if (isPng) return { ext: '.png', contentType: 'image/png' };

  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (isJpeg) return { ext: '.jpg', contentType: 'image/jpeg' };

  const isGif =
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38;
  if (isGif) return { ext: '.gif', contentType: 'image/gif' };

  const ascii = new TextDecoder('ascii');
  const isWebp =
    ascii.decode(bytes.subarray(0, 4)) === 'RIFF' &&
    ascii.decode(bytes.subarray(8, 12)) === 'WEBP';
  if (isWebp) return { ext: '.webp', contentType: 'image/webp' };

  return null;
}

function sanitizeFilename(rawName: string | undefined, ext: string): string {
  const leaf = (rawName || '').split(/[\\/]/).pop() || '';
  const cleaned = leaf.replace(/[^a-zA-Z0-9._ -]/g, '_').trim();
  return (cleaned || `evidence${ext}`).slice(0, 120);
}

function safeParseEvidenceArray(raw: unknown): StoredEvidenceImage[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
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

  const contentType = (request.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('multipart/form-data')) {
    return jsonResponse(
      { success: false, error: 'Content-Type must be multipart/form-data.' },
      400,
      corsHeaders
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return jsonResponse({ success: false, error: 'Invalid multipart/form-data body.' }, 400, corsHeaders);
  }

  const uploaded = formData.get('file');
  if (!uploaded || typeof uploaded === 'string' || typeof uploaded.arrayBuffer !== 'function') {
    return jsonResponse(
      { success: false, error: 'Missing image file in multipart field "file".' },
      400,
      corsHeaders
    );
  }

  const fileSize = typeof uploaded.size === 'number' ? uploaded.size : 0;
  if (fileSize <= 0) {
    return jsonResponse({ success: false, error: 'Uploaded file is empty.' }, 400, corsHeaders);
  }
  if (fileSize > MAX_UPLOAD_BYTES) {
    return jsonResponse({ success: false, error: 'File exceeds 10MB limit.' }, 400, corsHeaders);
  }

  const arrayBuffer = await uploaded.arrayBuffer();
  if (arrayBuffer.byteLength > MAX_UPLOAD_BYTES) {
    return jsonResponse({ success: false, error: 'File exceeds 10MB limit.' }, 400, corsHeaders);
  }

  const bytes = new Uint8Array(arrayBuffer);
  const originalName = 'name' in uploaded && typeof uploaded.name === 'string' ? uploaded.name : '';
  const detected = detectSafeImageFormat(bytes);
  if (!detected) {
    return jsonResponse(
      {
        success: false,
        error: 'Unsupported file type. Only PNG, JPEG, WebP, or GIF images are allowed.',
      },
      400,
      corsHeaders
    );
  }

  const storedFilename = `${crypto.randomUUID()}${detected.ext}`;
  const relativeUrl = `/api/evidence/files/${storedFilename}`;
  const reqUrl = new URL(request.url);
  const publicUrl = `${reqUrl.origin}${relativeUrl}`;
  const nowIso = new Date().toISOString();
  const canonicalLeadId = rawLeadId.toUpperCase();

  let persistedFile = false;
  if (env.EVIDENCE_BUCKET) {
    await env.EVIDENCE_BUCKET.put(storedFilename, arrayBuffer, {
      httpMetadata: { contentType: detected.contentType },
    });
    persistedFile = true;
  } else if (env.CRM_KV) {
    await env.CRM_KV.put(`evidence_file:${storedFilename}`, arrayBuffer, {
      metadata: { contentType: detected.contentType, leadId: canonicalLeadId },
    });
    persistedFile = true;
  }

  const newEvidenceEntry: StoredEvidenceImage = {
    id: `ev-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
    dataUrl: persistedFile ? relativeUrl : publicUrl,
    url: relativeUrl,
    imageUrl: publicUrl,
    fileName: sanitizeFilename(originalName, detected.ext),
    uploadedAt: nowIso,
    source: 'pixelboost',
  };

  // Persist evidence record to D1 or KV if configured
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
      `SELECT id, evidence_images FROM channel_leads WHERE UPPER(id) = UPPER(?)`
    )
      .bind(canonicalLeadId)
      .first<{ id: string; evidence_images: string }>();

    if (existingRow) {
      const currentImages = safeParseEvidenceArray(existingRow.evidence_images);
      const nextImages = [...currentImages, newEvidenceEntry];
      await env.DB.prepare(
        `UPDATE channel_leads SET evidence_images = ?, updated_at = ? WHERE id = ?`
      )
        .bind(JSON.stringify(nextImages), nowIso, existingRow.id)
        .run();
    } else {
      await env.DB.prepare(
        `INSERT INTO channel_leads (id, channel, name, evidence_images, updated_at)
         VALUES (?, ?, ?, ?, ?)`
      )
        .bind(
          canonicalLeadId,
          channel,
          `Lead ${canonicalLeadId}`,
          JSON.stringify([newEvidenceEntry]),
          nowIso
        )
        .run();
    }
  } else if (env.CRM_KV) {
    const kvKey = `lead_evidence:${canonicalLeadId}`;
    const existingRaw = await env.CRM_KV.get(kvKey, 'text');
    const currentImages = safeParseEvidenceArray(existingRaw);
    await env.CRM_KV.put(kvKey, JSON.stringify([...currentImages, newEvidenceEntry]));
  }

  return jsonResponse(
    {
      success: true,
      leadId: canonicalLeadId,
      imageUrl: publicUrl,
      evidenceImage: newEvidenceEntry,
    },
    201,
    corsHeaders
  );
}
