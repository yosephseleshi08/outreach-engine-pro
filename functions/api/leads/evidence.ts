interface CfD1PreparedStatement {
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<{ success?: boolean }>;
}

interface CfD1Database {
  prepare(query: string): CfD1PreparedStatement;
}

interface CfKvListResult {
  keys: Array<{ name: string }>;
  list_complete: boolean;
  cursor?: string;
}

interface CfKVNamespace {
  list(options?: { prefix?: string; cursor?: string }): Promise<CfKvListResult>;
  get(key: string, type?: 'text'): Promise<string | null>;
}

interface CfEnv {
  DB?: CfD1Database;
  CRM_KV?: CfKVNamespace;
}

interface CfContext {
  env: CfEnv;
}

function safeParseArray(raw: unknown): unknown[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function safeParseObject(raw: unknown): Record<string, unknown> | null {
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

export async function onRequestGet(context: CfContext): Promise<Response> {
  const { env } = context;
  const evidenceByLeadId: Record<string, unknown[]> = {};
  const auditByLeadId: Record<string, Record<string, unknown>> = {};

  try {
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

      const result = await env.DB.prepare(
        `SELECT id, evidence_images, audit_notes FROM channel_leads`
      ).all<{ id: string; evidence_images: string; audit_notes: string | null }>();

      for (const row of result.results || []) {
        const imgs = safeParseArray(row.evidence_images);
        if (imgs.length > 0) {
          evidenceByLeadId[row.id] = imgs;
        }
        const audit = safeParseObject(row.audit_notes);
        if (audit) {
          auditByLeadId[row.id] = audit;
        }
      }
    } else if (env.CRM_KV) {
      let cursor: string | undefined;
      do {
        const page: CfKvListResult = await env.CRM_KV.list({ prefix: 'lead_evidence:', cursor });
        for (const k of page.keys) {
          const leadId = k.name.slice('lead_evidence:'.length);
          const imgs = safeParseArray(await env.CRM_KV.get(k.name, 'text'));
          if (imgs.length > 0) evidenceByLeadId[leadId] = imgs;
        }
        cursor = page.list_complete ? undefined : page.cursor;
      } while (cursor);

      cursor = undefined;
      do {
        const page: CfKvListResult = await env.CRM_KV.list({ prefix: 'lead_audit:', cursor });
        for (const k of page.keys) {
          const leadId = k.name.slice('lead_audit:'.length);
          const audit = safeParseObject(await env.CRM_KV.get(k.name, 'text'));
          if (audit) auditByLeadId[leadId] = audit;
        }
        cursor = page.list_complete ? undefined : page.cursor;
      } while (cursor);
    }

    return new Response(JSON.stringify({ evidenceByLeadId, auditByLeadId }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    console.error('Failed to query Cloudflare lead evidence:', err);
    return new Response(JSON.stringify({ error: 'Failed to load lead evidence.' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
