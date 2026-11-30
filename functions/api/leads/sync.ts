interface CfD1PreparedStatement {
  bind(...values: unknown[]): CfD1PreparedStatement;
  run(): Promise<{ success?: boolean }>;
}

interface CfD1Database {
  prepare(query: string): CfD1PreparedStatement;
}

interface CfEnv {
  DB?: CfD1Database;
}

interface CfContext {
  request: Request;
  env: CfEnv;
}

const VALID_LEAD_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

export async function onRequestPost(context: CfContext): Promise<Response> {
  const { request, env } = context;

  let payload: { channel?: string; leads?: Array<{ id?: string; name?: string }> };
  try {
    payload = (await request.json()) as {
      channel?: string;
      leads?: Array<{ id?: string; name?: string }>;
    };
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const { channel, leads } = payload || {};
  if (channel !== 'combined' && channel !== 'instagram') {
    return new Response(JSON.stringify({ error: 'Invalid channel.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!Array.isArray(leads)) {
    return new Response(JSON.stringify({ error: 'leads must be an array.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let syncedCount = 0;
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

    const nowIso = new Date().toISOString();
    const stmt = env.DB.prepare(
      `INSERT INTO channel_leads (id, channel, name, evidence_images, updated_at)
       VALUES (?, ?, ?, '[]', ?)
       ON CONFLICT(id) DO UPDATE SET
         channel = excluded.channel,
         name = excluded.name,
         updated_at = excluded.updated_at`
    );

    for (const item of leads) {
      const id = String(item?.id || '').trim();
      if (!VALID_LEAD_ID_REGEX.test(id)) continue;
      const name = typeof item?.name === 'string' ? item.name.trim().slice(0, 200) : '';
      await stmt.bind(id, channel, name, nowIso).run();
      syncedCount++;
    }
  } else {
    syncedCount = leads.filter((item) => VALID_LEAD_ID_REGEX.test(String(item?.id || '').trim())).length;
  }

  return new Response(JSON.stringify({ success: true, syncedCount }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}
