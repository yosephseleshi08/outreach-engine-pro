interface CfKVNamespace {
  getWithMetadata<Metadata = Record<string, unknown>>(
    key: string,
    type: 'arrayBuffer'
  ): Promise<{ value: ArrayBuffer | null; metadata: Metadata | null }>;
}

interface CfR2ObjectBody {
  body: ReadableStream;
  httpMetadata?: { contentType?: string };
}

interface CfR2Bucket {
  get(key: string): Promise<CfR2ObjectBody | null>;
}

interface CfEnv {
  CRM_KV?: CfKVNamespace;
  EVIDENCE_BUCKET?: CfR2Bucket;
}

interface CfContext {
  env: CfEnv;
  params: Record<string, string | string[]>;
}

const SAFE_EVIDENCE_FILENAME_REGEX = /^[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp|gif)$/;

function inferContentType(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return 'application/octet-stream';
}

export async function onRequestGet(context: CfContext): Promise<Response> {
  const { env, params } = context;
  const filename = String(Array.isArray(params.filename) ? params.filename[0] : params.filename || '').trim();

  if (!SAFE_EVIDENCE_FILENAME_REGEX.test(filename)) {
    return new Response(JSON.stringify({ error: 'Invalid filename.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (env.EVIDENCE_BUCKET) {
    const obj = await env.EVIDENCE_BUCKET.get(filename);
    if (!obj) {
      return new Response(JSON.stringify({ error: 'Evidence image not found.' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(obj.body, {
      status: 200,
      headers: {
        'Content-Type': obj.httpMetadata?.contentType || inferContentType(filename),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    });
  }

  if (env.CRM_KV) {
    const { value, metadata } = await env.CRM_KV.getWithMetadata<{ contentType?: string }>(
      `evidence_file:${filename}`,
      'arrayBuffer'
    );
    if (!value) {
      return new Response(JSON.stringify({ error: 'Evidence image not found.' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(value, {
      status: 200,
      headers: {
        'Content-Type': metadata?.contentType || inferContentType(filename),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    });
  }

  return new Response(JSON.stringify({ error: 'Evidence storage binding not configured.' }), {
    status: 404,
    headers: { 'Content-Type': 'application/json' },
  });
}
