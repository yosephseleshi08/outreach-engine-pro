import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { DatabaseSync } from 'node:sqlite';
import multer from 'multer';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '5mb' }));

// Persistent SQLite database & local evidence file store
const DB_PATH = path.resolve(__dirname, 'leads.db');
const EVIDENCE_UPLOAD_DIR = path.resolve(__dirname, 'uploads', 'evidence');
fs.mkdirSync(EVIDENCE_UPLOAD_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec(`
  CREATE TABLE IF NOT EXISTS channel_leads (
    id TEXT PRIMARY KEY,
    channel TEXT NOT NULL,
    name TEXT,
    evidence_images TEXT NOT NULL DEFAULT '[]',
    audit_notes TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS command_center_data (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
  );
`);

// Ensure channel_leads and legacy leads tables have required columns
try {
  const channelCols = db.prepare(`PRAGMA table_info(channel_leads)`).all() as Array<{ name: string }>;
  if (channelCols.length > 0 && !channelCols.some((col) => col.name === 'audit_notes')) {
    db.exec(`ALTER TABLE channel_leads ADD COLUMN audit_notes TEXT`);
  }
  const leadColumns = db.prepare(`PRAGMA table_info(leads)`).all() as Array<{ name: string }>;
  if (leadColumns.length > 0 && !leadColumns.some((col) => col.name === 'evidence_images')) {
    db.exec(`ALTER TABLE leads ADD COLUMN evidence_images TEXT NOT NULL DEFAULT '[]'`);
  }
  if (leadColumns.length > 0 && !leadColumns.some((col) => col.name === 'audit_notes')) {
    db.exec(`ALTER TABLE leads ADD COLUMN audit_notes TEXT`);
  }
} catch (err) {
  console.warn('Could not inspect SQLite tables:', err);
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
const CHANNEL_LEAD_ID_REGEX = /^(IG|CM|FB|EM)-(\d+)$/i;
const SAFE_EVIDENCE_FILENAME_REGEX = /^[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp|gif)$/;

const evidenceUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10 MB max
    files: 1,
  },
});

function detectSafeImageFormat(
  buffer: Buffer,
  mimeType: string,
  originalName: string
): { ext: '.png' | '.jpg' | '.webp' | '.gif'; contentType: string } | null {
  if (!buffer || buffer.length < 12) return null;

  // Magic-byte verification first
  const isPng =
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a;
  if (isPng) return { ext: '.png', contentType: 'image/png' };

  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (isJpeg) return { ext: '.jpg', contentType: 'image/jpeg' };

  const isGif =
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38;
  if (isGif) return { ext: '.gif', contentType: 'image/gif' };

  const isWebp =
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP';
  if (isWebp) return { ext: '.webp', contentType: 'image/webp' };

  // Fallback check if strictly declared image mimetype + extension (never svg/html)
  const lowerMime = (mimeType || '').toLowerCase();
  const lowerExt = path.extname(originalName || '').toLowerCase();
  if (lowerMime === 'image/png' && lowerExt === '.png') return { ext: '.png', contentType: 'image/png' };
  if ((lowerMime === 'image/jpeg' || lowerMime === 'image/jpg') && (lowerExt === '.jpg' || lowerExt === '.jpeg')) {
    return { ext: '.jpg', contentType: 'image/jpeg' };
  }

  return null;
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

function safeParseAuditObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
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

function sanitizeJsonValue(value: unknown, depth = 0): unknown {
  if (depth > 20) return null;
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

function inferChannelFromLeadId(leadId: string): 'instagram' | 'combined' {
  return /^IG-/i.test(leadId) ? 'instagram' : 'combined';
}

interface ChannelLeadRow {
  id: string;
  channel: string;
  name: string | null;
  evidence_images: string;
  audit_notes: string | null;
}

interface LegacyLeadRow {
  id: number;
  restaurant_name: string;
  evidence_images: string;
  audit_notes: string | null;
}

function findOrProvisionLeadRows(rawLeadId: string): {
  channelRow?: ChannelLeadRow;
  legacyLeadRow?: LegacyLeadRow;
} {
  let channelRow = db
    .prepare(
      `SELECT id, channel, name, evidence_images, audit_notes FROM channel_leads WHERE UPPER(id) = UPPER(?)`
    )
    .get(rawLeadId) as ChannelLeadRow | undefined;

  let legacyLeadRow: LegacyLeadRow | undefined;

  if (!channelRow) {
    const channelMatch = rawLeadId.match(CHANNEL_LEAD_ID_REGEX);
    const numericId = /^\d+$/.test(rawLeadId)
      ? Number(rawLeadId)
      : channelMatch
      ? Number(channelMatch[2])
      : null;

    if (numericId && Number.isInteger(numericId) && numericId > 0) {
      try {
        legacyLeadRow = db
          .prepare(`SELECT id, restaurant_name, evidence_images, audit_notes FROM leads WHERE id = ?`)
          .get(numericId) as LegacyLeadRow | undefined;
      } catch {
        legacyLeadRow = undefined;
      }
    }

    if (channelMatch) {
      const canonicalId = `${channelMatch[1].toUpperCase()}-${channelMatch[2]}`;
      const inferredChannel = inferChannelFromLeadId(canonicalId);
      const syncedCountRow = db
        .prepare(`SELECT COUNT(*) AS cnt FROM channel_leads WHERE channel = ?`)
        .get(inferredChannel) as { cnt: number };

      if (legacyLeadRow || syncedCountRow.cnt === 0) {
        const nowIso = new Date().toISOString();
        const leadName = legacyLeadRow?.restaurant_name || `Lead ${canonicalId}`;
        db.prepare(
          `INSERT INTO channel_leads (id, channel, name, evidence_images, updated_at)
           VALUES (?, ?, ?, '[]', ?)
           ON CONFLICT(id) DO NOTHING`
        ).run(canonicalId, inferredChannel, leadName, nowIso);

        channelRow = db
          .prepare(
            `SELECT id, channel, name, evidence_images, audit_notes FROM channel_leads WHERE UPPER(id) = UPPER(?)`
          )
          .get(canonicalId) as ChannelLeadRow | undefined;
      }
    }
  }

  return { channelRow, legacyLeadRow };
}

function verifyCrmBearerToken(authHeader: string | undefined): {
  ok: boolean;
  status: number;
  error?: string;
} {
  const configuredToken = (process.env.CRM_SECRET_TOKEN || '').trim();
  if (!configuredToken) {
    return {
      ok: false,
      status: 503,
      error: 'CRM_SECRET_TOKEN is not configured on the server.',
    };
  }

  if (!authHeader || typeof authHeader !== 'string') {
    return { ok: false, status: 401, error: 'Missing Authorization Bearer token.' };
  }

  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return { ok: false, status: 401, error: 'Invalid Authorization header format.' };
  }

  const providedBuf = Buffer.from(match[1].trim(), 'utf8');
  const expectedBuf = Buffer.from(configuredToken, 'utf8');

  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { ok: false, status: 401, error: 'Unauthorized: invalid Bearer token.' };
  }

  return { ok: true, status: 200 };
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

function applyAllowlistedCors(
  req: Request,
  res: Response,
  allowedMethods = 'POST, OPTIONS',
  extraAllowedOrigins: string[] = []
): void {
  res.setHeader('Vary', 'Origin');
  const origin = req.get('origin');
  if (!origin) return;

  const normalizedOrigin = normalizeOriginKey(origin);
  const forwardedHost = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim().toLowerCase();
  const allowedList = new Set([
    ...extraAllowedOrigins.map(normalizeOriginKey).filter(Boolean),
    ...(process.env.ALLOWED_ORIGINS || '')
      .split(',')
      .map(normalizeOriginKey)
      .filter(Boolean),
  ]);

  let isSameHost = false;
  try {
    const parsedOrigin = new URL(origin);
    isSameHost = Boolean(forwardedHost && parsedOrigin.host.toLowerCase() === forwardedHost);
  } catch {
    isSameHost = false;
  }

  if (isSameHost || (normalizedOrigin && allowedList.has(normalizedOrigin))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', allowedMethods);
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');
  }
}

function resolvePublicImageUrl(req: Request, relativePath: string): string {
  const host = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  if (!host) return relativePath;
  const proto = (req.get('x-forwarded-proto') || req.protocol || 'http').split(',')[0].trim();
  return `${proto}://${host}${relativePath}`;
}

function sanitizeOriginalFilename(originalName: string | undefined, ext: string): string {
  const base = path
    .basename(originalName || `evidence${ext}`)
    .replace(/[^a-zA-Z0-9._ -]/g, '_')
    .trim();
  if (!base) return `evidence${ext}`;
  return base.slice(0, 120);
}

// Helper to extract clean name from URL/handle
function extractNameFromHandle(handleOrUrl: string): string {
  const clean = handleOrUrl
    .replace(/https?:\/\/(www\.)?(instagram|facebook|fb)\.com\//i, '')
    .replace(/[\/?#].*$/, '')
    .replace(/[^a-zA-Z0-9_\-.]/g, '')
    .replace(/^[_\-.]+|[_\-.]+$/g, '');

  if (!clean) return 'Artisan Restaurant';

  return clean
    .split(/[_\-.]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

// 0. PixelBoost -> CRM Evidence Receiver & Lead Evidence Store
app.options('/api/leads/:leadId/evidence', (req: Request, res: Response) => {
  applyAllowlistedCors(req, res);
  return res.status(204).end();
});

app.post(
  '/api/leads/:leadId/evidence',
  (req: Request, res: Response, next: NextFunction) => {
    applyAllowlistedCors(req, res);
    const auth = verifyCrmBearerToken(req.get('authorization'));
    if (!auth.ok) {
      return res.status(auth.status).json({ success: false, error: auth.error });
    }
    next();
  },
  (req: Request, res: Response, next: NextFunction) => {
    evidenceUpload.single('file')(req, res, (err: any) => {
      if (err) {
        const message =
          err?.code === 'LIMIT_FILE_SIZE'
            ? 'File exceeds 10MB limit.'
            : err?.message || 'Invalid multipart form upload.';
        return res.status(400).json({ success: false, error: message });
      }
      next();
    });
  },
  (req: Request, res: Response) => {
    const rawLeadId = String(req.params.leadId || '').trim();
    if (!VALID_LEAD_ID_REGEX.test(rawLeadId)) {
      return res.status(400).json({ success: false, error: 'Invalid lead ID format.' });
    }

    if (!req.file || !req.file.buffer) {
      return res.status(400).json({
        success: false,
        error: 'Missing image file in multipart field "file".',
      });
    }

    const detectedFormat = detectSafeImageFormat(
      req.file.buffer,
      req.file.mimetype,
      req.file.originalname
    );
    if (!detectedFormat) {
      return res.status(400).json({
        success: false,
        error: 'Unsupported file type. Only PNG, JPEG, WebP, or GIF images are allowed.',
      });
    }

    const { channelRow, legacyLeadRow } = findOrProvisionLeadRows(rawLeadId);

    if (!channelRow && !legacyLeadRow) {
      return res.status(404).json({
        success: false,
        error: `Lead "${rawLeadId}" was not found in the CRM database.`,
      });
    }

    const storedFilename = `${crypto.randomUUID()}${detectedFormat.ext}`;
    const resolvedTarget = path.resolve(EVIDENCE_UPLOAD_DIR, storedFilename);
    if (!resolvedTarget.startsWith(EVIDENCE_UPLOAD_DIR + path.sep)) {
      return res.status(400).json({ success: false, error: 'Invalid storage path.' });
    }

    fs.writeFileSync(resolvedTarget, req.file.buffer);

    const relativeUrl = `/api/evidence/files/${storedFilename}`;
    const publicUrl = resolvePublicImageUrl(req, relativeUrl);
    const nowIso = new Date().toISOString();

    const newEvidenceEntry: StoredEvidenceImage = {
      id: `ev-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
      dataUrl: relativeUrl,
      url: relativeUrl,
      imageUrl: publicUrl,
      fileName: sanitizeOriginalFilename(req.file.originalname, detectedFormat.ext),
      uploadedAt: nowIso,
      source: 'pixelboost',
    };

    if (channelRow) {
      const existingImages = safeParseEvidenceArray(channelRow.evidence_images);
      const updatedImages = [...existingImages, newEvidenceEntry];
      db.prepare(
        `UPDATE channel_leads SET evidence_images = ?, updated_at = ? WHERE id = ?`
      ).run(JSON.stringify(updatedImages), nowIso, channelRow.id);
    }

    if (legacyLeadRow) {
      const existingLegacyImages = safeParseEvidenceArray(legacyLeadRow.evidence_images);
      const updatedLegacyImages = [...existingLegacyImages, newEvidenceEntry];
      db.prepare(`UPDATE leads SET evidence_images = ? WHERE id = ?`).run(
        JSON.stringify(updatedLegacyImages),
        legacyLeadRow.id
      );
    }

    return res.status(201).json({
      success: true,
      leadId: channelRow?.id || String(legacyLeadRow?.id),
      imageUrl: publicUrl,
      evidenceImage: newEvidenceEntry,
    });
  }
);

app.get('/api/evidence/files/:filename', (req: Request, res: Response) => {
  const filename = String(req.params.filename || '').trim();
  if (!SAFE_EVIDENCE_FILENAME_REGEX.test(filename)) {
    return res.status(400).json({ error: 'Invalid filename.' });
  }

  const resolvedFile = path.resolve(EVIDENCE_UPLOAD_DIR, filename);
  if (!resolvedFile.startsWith(EVIDENCE_UPLOAD_DIR + path.sep)) {
    return res.status(403).json({ error: 'Forbidden.' });
  }

  if (!fs.existsSync(resolvedFile)) {
    return res.status(404).json({ error: 'Evidence image not found.' });
  }

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  return res.sendFile(resolvedFile);
});

// 0.5. Lead Qualifier -> CRM Technical Audit Receiver
app.options('/api/leads/:leadId/audit', (req: Request, res: Response) => {
  applyAllowlistedCors(req, res);
  return res.status(204).end();
});

app.post('/api/leads/:leadId/audit', (req: Request, res: Response) => {
  applyAllowlistedCors(req, res);
  const auth = verifyCrmBearerToken(req.get('authorization'));
  if (!auth.ok) {
    return res.status(auth.status).json({ success: false, error: auth.error });
  }

  const rawLeadId = String(req.params.leadId || '').trim();
  if (!VALID_LEAD_ID_REGEX.test(rawLeadId)) {
    return res.status(400).json({ success: false, error: 'Invalid lead ID format.' });
  }

  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({
      success: false,
      error: 'Request body must be a valid JSON object.',
    });
  }

  if (Object.keys(req.body).length === 0) {
    return res.status(400).json({
      success: false,
      error: 'Audit JSON payload cannot be empty.',
    });
  }

  const { channelRow, legacyLeadRow } = findOrProvisionLeadRows(rawLeadId);
  if (!channelRow && !legacyLeadRow) {
    return res.status(404).json({
      success: false,
      error: `Lead "${rawLeadId}" was not found in the CRM database.`,
    });
  }

  const nowIso = new Date().toISOString();
  const sanitizedAudit = sanitizeAuditPayload(req.body as Record<string, unknown>, nowIso);
  const serializedAudit = JSON.stringify(sanitizedAudit);
  if (Buffer.byteLength(serializedAudit, 'utf8') > 32 * 1024) {
    return res.status(400).json({
      success: false,
      error: 'Audit payload exceeds 32KB limit.',
    });
  }

  if (channelRow) {
    db.prepare(`UPDATE channel_leads SET audit_notes = ?, updated_at = ? WHERE id = ?`).run(
      serializedAudit,
      nowIso,
      channelRow.id
    );
  }

  if (legacyLeadRow) {
    db.prepare(`UPDATE leads SET audit_notes = ? WHERE id = ?`).run(
      serializedAudit,
      legacyLeadRow.id
    );
  }

  return res.json({
    success: true,
    message: 'Audit saved',
  });
});

app.get('/api/leads/evidence', (_req: Request, res: Response) => {
  try {
    const rows = db
      .prepare(`SELECT id, channel, name, evidence_images, audit_notes, updated_at FROM channel_leads`)
      .all() as Array<{
      id: string;
      channel: string;
      name: string | null;
      evidence_images: string;
      audit_notes: string | null;
      updated_at: string;
    }>;

    const evidenceByLeadId: Record<string, StoredEvidenceImage[]> = {};
    const auditByLeadId: Record<string, Record<string, unknown>> = {};
    for (const row of rows) {
      const imgs = safeParseEvidenceArray(row.evidence_images);
      if (imgs.length > 0) {
        evidenceByLeadId[row.id] = imgs;
      }
      const auditObj = safeParseAuditObject(row.audit_notes);
      if (auditObj) {
        auditByLeadId[row.id] = auditObj;
      }
    }

    return res.json({ evidenceByLeadId, auditByLeadId });
  } catch (err) {
    console.error('Failed to query lead evidence:', err);
    return res.status(500).json({ error: 'Failed to load lead evidence.' });
  }
});

app.post('/api/leads/sync', (req: Request, res: Response) => {
  const { channel, leads } = (req.body || {}) as {
    channel?: string;
    leads?: Array<{ id?: string; name?: string }>;
  };

  if (channel !== 'combined' && channel !== 'instagram') {
    return res.status(400).json({ error: 'Invalid channel.' });
  }

  if (!Array.isArray(leads)) {
    return res.status(400).json({ error: 'leads must be an array.' });
  }

  const nowIso = new Date().toISOString();
  const upsertStmt = db.prepare(
    `INSERT INTO channel_leads (id, channel, name, evidence_images, updated_at)
     VALUES (?, ?, ?, '[]', ?)
     ON CONFLICT(id) DO UPDATE SET
       channel = excluded.channel,
       name = excluded.name,
       updated_at = excluded.updated_at`
  );

  const validIds = new Set<string>();
  db.exec('BEGIN');
  try {
    for (const item of leads) {
      const id = String(item?.id || '').trim();
      if (!VALID_LEAD_ID_REGEX.test(id)) continue;
      const name = typeof item?.name === 'string' ? item.name.trim().slice(0, 200) : '';
      upsertStmt.run(id, channel, name, nowIso);
      validIds.add(id.toUpperCase());
    }

    // Prune stale rows only when they have neither evidence images nor audit notes
    const existingChannelRows = db
      .prepare(`SELECT id, evidence_images, audit_notes FROM channel_leads WHERE channel = ?`)
      .all(channel) as Array<{ id: string; evidence_images: string; audit_notes: string | null }>;
    const deleteStmt = db.prepare(`DELETE FROM channel_leads WHERE id = ?`);
    for (const row of existingChannelRows) {
      if (
        !validIds.has(row.id.toUpperCase()) &&
        safeParseEvidenceArray(row.evidence_images).length === 0 &&
        !safeParseAuditObject(row.audit_notes)
      ) {
        deleteStmt.run(row.id);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('Failed to sync leads metadata:', err);
    return res.status(500).json({ error: 'Failed to sync leads.' });
  }

  return res.json({ success: true, syncedCount: validIds.size });
});

app.delete('/api/leads/:leadId/evidence/:imageId', (req: Request, res: Response) => {
  const rawLeadId = String(req.params.leadId || '').trim();
  const rawImageId = String(req.params.imageId || '').trim();
  if (!VALID_LEAD_ID_REGEX.test(rawLeadId) || !VALID_LEAD_ID_REGEX.test(rawImageId)) {
    return res.status(400).json({ success: false, error: 'Invalid leadId or imageId.' });
  }

  const row = db
    .prepare(`SELECT id, evidence_images FROM channel_leads WHERE UPPER(id) = UPPER(?)`)
    .get(rawLeadId) as { id: string; evidence_images: string } | undefined;

  if (!row) {
    return res.status(404).json({ success: false, error: 'Lead not found.' });
  }

  const existing = safeParseEvidenceArray(row.evidence_images);
  const removed = existing.find((img) => img.id === rawImageId);
  const remaining = existing.filter((img) => img.id !== rawImageId);

  db.prepare(`UPDATE channel_leads SET evidence_images = ?, updated_at = ? WHERE id = ?`).run(
    JSON.stringify(remaining),
    new Date().toISOString(),
    row.id
  );

  // Safely clean up orphaned local file if no other lead references it
  if (removed) {
    const src = removed.dataUrl || removed.url || '';
    const fileMatch = src.match(/^\/api\/evidence\/files\/([a-zA-Z0-9_-]+\.(?:png|jpg|jpeg|webp|gif))$/);
    if (fileMatch) {
      const filename = fileMatch[1];
      const allRows = db
        .prepare(`SELECT evidence_images FROM channel_leads`)
        .all() as Array<{ evidence_images: string }>;
      const stillReferenced = allRows.some((r) =>
        safeParseEvidenceArray(r.evidence_images).some((img) =>
          (img.dataUrl || img.url || '').endsWith(`/${filename}`)
        )
      );
      if (!stillReferenced) {
        const resolvedFile = path.resolve(EVIDENCE_UPLOAD_DIR, filename);
        if (resolvedFile.startsWith(EVIDENCE_UPLOAD_DIR + path.sep) && fs.existsSync(resolvedFile)) {
          try {
            fs.unlinkSync(resolvedFile);
          } catch {
            // Non-fatal cleanup error
          }
        }
      }
    }
  }

  return res.json({ success: true });
});

// 0.75. Command Center Workspace State Sync
app.options('/api/command-center/data', (req: Request, res: Response) => {
  applyAllowlistedCors(req, res, 'GET, POST, OPTIONS', COMMAND_CENTER_ALLOWED_ORIGINS);
  return res.status(204).end();
});

app.get('/api/command-center/data', (req: Request, res: Response) => {
  applyAllowlistedCors(req, res, 'GET, POST, OPTIONS', COMMAND_CENTER_ALLOWED_ORIGINS);
  const auth = verifyCrmBearerToken(req.get('authorization'));
  if (!auth.ok) {
    return res.status(auth.status).json({ success: false, error: auth.error });
  }

  try {
    const row = db
      .prepare(`SELECT data FROM command_center_data WHERE id = ?`)
      .get('default') as { data: string } | undefined;

    res.setHeader('Cache-Control', 'no-store');
    return res.json(safeParseJsonObject(row?.data));
  } catch (err) {
    console.error('Failed to read Command Center data:', err);
    return res.status(500).json({
      success: false,
      error: 'Failed to retrieve Command Center data.',
    });
  }
});

app.post('/api/command-center/data', (req: Request, res: Response) => {
  applyAllowlistedCors(req, res, 'GET, POST, OPTIONS', COMMAND_CENTER_ALLOWED_ORIGINS);
  const auth = verifyCrmBearerToken(req.get('authorization'));
  if (!auth.ok) {
    return res.status(auth.status).json({ success: false, error: auth.error });
  }

  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({
      success: false,
      error: 'Request body must be a valid JSON object.',
    });
  }

  const sanitized = sanitizeJsonValue(req.body) as Record<string, unknown>;
  const serialized = JSON.stringify(sanitized);
  if (Buffer.byteLength(serialized, 'utf8') > 5 * 1024 * 1024) {
    return res.status(400).json({
      success: false,
      error: 'Payload exceeds 5MB limit.',
    });
  }

  try {
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO command_center_data (id, data, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         data = excluded.data,
         updated_at = excluded.updated_at`
    ).run('default', serialized, nowIso);

    return res.json({ success: true });
  } catch (err) {
    console.error('Failed to save Command Center data:', err);
    return res.status(500).json({
      success: false,
      error: 'Failed to save Command Center data.',
    });
  }
});

// 1. Instagram Lead Extractor (Pure Heuristic / Regex, No LLM)
app.post('/api/instagram/extract', async (req: Request, res: Response) => {
  const { url = '', rawBioText = '' } = req.body || {};
  const handleMatch = url.match(/(?:instagram\.com\/)([\w._]+)/i);
  const handle = handleMatch ? `@${handleMatch[1].replace(/\/$/, '')}` : '@localbusiness';
  const inferredName = extractNameFromHandle(url || handle);

  // Pure Deterministic Manual Extractor
  return res.json({
    restaurantName: inferredName,
    contactName: 'Owner / GM',
    category: 'italian',
    city: 'Local Area',
    handle,
    phone: '',
    email: '',
    detectedBio: rawBioText || 'Local culinary establishment focused on hospitality and dining experiences.',
    frictionPoints: [
      'Bio links to PDF menu causing mobile dropoff',
      'Missing 0-commission direct reservation engine',
      'Losing 30% margin to third-party delivery aggregators',
    ],
    auditChecklist: [true, true, true],
    notes: 'Profile demonstrates strong foot-traffic potential. Ideal candidate for the $299 high-velocity conversion mockup.',
    mockupLink: `https://demo.closer.app/${handle.replace('@', '') || 'showcase'}`,
    estimatedDealValue: 299,
    pitchHook: `Hey! Built a 0.3s mobile ordering & reservation prototype for ${inferredName} that saves 30% aggregator commissions.`,
    source: 'preset',
  });
});

// 2. Facebook Profile Extractor (Pure Deterministic, No LLM)
app.post('/api/facebook/extract', async (req: Request, res: Response) => {
  const { url = '', rawText = '' } = req.body || {};
  let restaurantName = extractNameFromHandle(url);

  if (rawText && rawText.trim().length > 0) {
    const firstLine = rawText.trim().split('\n')[0].trim();
    if (firstLine.length > 1 && firstLine.length < 60) {
      restaurantName = firstLine;
    }
  }

  return res.json({ restaurantName });
});

// 3. Preset Pitch Provider (Pure Template, No LLM)
app.post('/api/gemini/pitch', async (req: Request, res: Response) => {
  const {
    leadName = 'The Restaurant',
    ownerName = '',
    followupCount = 0,
    mockupUrl = '',
  } = req.body || {};

  const recipient = ownerName ? `Hey ${ownerName}` : 'Hey there';
  let defaultPitch = `${recipient}, love what you're doing at ${leadName}! I put together a quick 0.3s interactive mobile reservation prototype: ${mockupUrl || 'https://demo.closer.app'} - wanted to see if you'd like the direct link to check it out? (Zero commitment, $299 turnkey if you ever want it live).`;

  if (followupCount > 0) {
    defaultPitch = `${recipient}, bumping this quick! Wondering if you had 30 seconds to click through the interactive demo I put together for ${leadName}: ${mockupUrl || 'https://demo.closer.app'}. No pressure at all!`;
  }

  return res.json({
    pitch: defaultPitch,
    source: 'preset',
  });
});

// 3.5. 3-Step Sequence Preset Provider (Pure Template, No LLM)
app.post('/api/gemini/sequence', async (req: Request, res: Response) => {
  const {
    leadName = 'The Prospect',
    ownerName = '',
  } = req.body || {};

  const recipient = ownerName ? ownerName.trim() : leadName.trim();
  const initial = `Hey ${recipient}! Love what you're doing. Built a 0.3s interactive prototype specifically for ${leadName}: mind if I share the 20-second preview? (Zero commitment, $299 turnkey if you ever want it live).`;
  const followup3 = `Hey ${recipient}, bumping this quick! Wondering if you had 30 seconds to click through the interactive demo I put together for ${leadName}? No pressure at all!`;
  const followup7 = `Hey ${recipient}, wanted to send one final quick note! Recorded a 45-second screen recording showing how the direct booking upgrade works for ${leadName}. Should I drop the link here or leave you be?`;

  return res.json({
    initialDM: initial,
    followup3DM: followup3,
    followup7DM: followup7,
    source: 'preset',
  });
});

// 4. Objection Buster Preset Provider (Pure Template, No LLM)
app.post('/api/gemini/objection', async (req: Request, res: Response) => {
  const { leadName = 'The Restaurant' } = req.body || {};

  return res.json({
    reframe: 'Reframe to immediate weekend booking revenue and zero owner workload.',
    response: `I hear you completely. Our entire system for ${leadName} is fully managed and designed to bring in 5-10 extra covers this weekend without taking any of your time.`,
    closeQuestion: 'Would you be open to taking 60 seconds to see the interactive preview before deciding?',
    source: 'preset',
  });
});

// Vite or Static handling
async function startServer() {
  const isProduction = process.env.NODE_ENV === 'production';

  if (isProduction) {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  } else {
    // Serve dist assets or service worker if requested by cached browser clients
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use('/assets', express.static(path.resolve(distPath, 'assets')));
      app.get(['/registerSW.js', '/sw.js', '/manifest.webmanifest', '/workbox-*.js'], (req: Request, res: Response, next) => {
        const filePath = path.resolve(distPath, req.path.replace(/^\//, ''));
        if (fs.existsSync(filePath)) {
          return res.sendFile(filePath);
        }
        next();
      });
    }

    const { createServer } = await import('vite');
    const vite = await createServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);

    // Fallback for HTML pages transformed with Vite in dev
    app.use('*', async (req: Request, res: Response, next) => {
      const url = req.originalUrl;
      try {
        const templatePath = path.resolve(__dirname, 'index.html');
        if (fs.existsSync(templatePath)) {
          let template = fs.readFileSync(templatePath, 'utf-8');
          template = await vite.transformIndexHtml(url, template);
          res.status(200).set({ 'Content-Type': 'text/html' }).end(template);
          return;
        }
        next();
      } catch (e) {
        vite.ssrFixStacktrace(e as Error);
        next(e);
      }
    });
  }

  // Port resolution:
  // 1. CLI flag --port takes precedence (e.g. server.ts --port 3000)
  // 2. In AI Studio, the dev server must run on port 3000 (port 8080 is reserved by NGINX reverse-proxy).
  const portArgIndex = process.argv.indexOf('--port');
  const cliPort = portArgIndex !== -1 && process.argv[portArgIndex + 1] ? Number(process.argv[portArgIndex + 1]) : null;

  let PORT = 3000;
  if (cliPort && !isNaN(cliPort)) {
    PORT = cliPort;
  } else if (process.env.DEFAULT_APP_PORT && !isNaN(Number(process.env.DEFAULT_APP_PORT))) {
    PORT = Number(process.env.DEFAULT_APP_PORT);
  } else if (process.env.PORT && !isNaN(Number(process.env.PORT)) && Number(process.env.PORT) !== 8080) {
    PORT = Number(process.env.PORT);
  } else {
    PORT = 3000;
  }

  const hostArgIndex = process.argv.indexOf('--host');
  const cliHost = hostArgIndex !== -1 && process.argv[hostArgIndex + 1] ? process.argv[hostArgIndex + 1] : null;
  const HOST = cliHost || process.env.HOST || '0.0.0.0';

  const server = app.listen(PORT, HOST, () => {
    console.log(`Outreach Engine Pro running at http://${HOST}:${PORT}`);
  });

  server.on('error', (err: any) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already in use.`);
    } else {
      console.error('Server error:', err);
    }
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
