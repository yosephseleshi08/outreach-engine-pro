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
  delete(key: string): Promise<void>;
}

interface CfR2Bucket {
  delete(key: string): Promise<void>;
}

interface CfEnv {
  DB?: CfD1Database;
  CRM_KV?: CfKVNamespace;
  EVIDENCE_BUCKET?: CfR2Bucket;
}

interface CfContext {
  env: CfEnv;
  params: Record<string, string | string[]>;
}

interface StoredEvidenceImage {
  id: string;
  dataUrl?: string;
  url?: string;
}

const VALID_LEAD_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

function safeParseEvidenceArray(raw: unknown): StoredEvidenceImage[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function onRequestDelete(context: CfContext): Promise<Response> {
  const { env, params } = context;
  const rawLeadId = String(Array.isArray(params.leadId) ? params.leadId[0] : params.leadId || '').trim();
  const rawImageId = String(Array.isArray(params.imageId) ? params.imageId[0] : params.imageId || '').trim();

  if (!VALID_LEAD_ID_REGEX.test(rawLeadId) || !VALID_LEAD_ID_REGEX.test(rawImageId)) {
    return new Response(JSON.stringify({ success: false, error: 'Invalid leadId or imageId.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let removed: StoredEvidenceImage | undefined;
  const canonicalLeadId = rawLeadId.toUpperCase();

  if (env.DB) {
    const row = await env.DB.prepare(
      `SELECT id, evidence_images FROM channel_leads WHERE UPPER(id) = UPPER(?)`
    )
      .bind(canonicalLeadId)
      .first<{ id: string; evidence_images: string }>();

    if (row) {
      const existing = safeParseEvidenceArray(row.evidence_images);
      removed = existing.find((img) => img.id === rawImageId);
      const remaining = existing.filter((img) => img.id !== rawImageId);
      await env.DB.prepare(
        `UPDATE channel_leads SET evidence_images = ?, updated_at = ? WHERE id = ?`
      )
        .bind(JSON.stringify(remaining), new Date().toISOString(), row.id)
        .run();
    }
  } else if (env.CRM_KV) {
    const kvKey = `lead_evidence:${canonicalLeadId}`;
    const existing = safeParseEvidenceArray(await env.CRM_KV.get(kvKey, 'text'));
    removed = existing.find((img) => img.id === rawImageId);
    const remaining = existing.filter((img) => img.id !== rawImageId);
    await env.CRM_KV.put(kvKey, JSON.stringify(remaining));
  }

  if (removed) {
    const src = removed.url || removed.dataUrl || '';
    const fileMatch = src.match(/\/api\/evidence\/files\/([a-zA-Z0-9_-]+\.(?:png|jpg|jpeg|webp|gif))$/);
    if (fileMatch) {
      const filename = fileMatch[1];
      if (env.EVIDENCE_BUCKET) {
        await env.EVIDENCE_BUCKET.delete(filename);
      } else if (env.CRM_KV) {
        await env.CRM_KV.delete(`evidence_file:${filename}`);
      }
    }
  }

  return new Response(JSON.stringify({ success: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}
