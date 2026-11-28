import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/auth';
import { getBookAsset } from '@/lib/server/books';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string; assetPath: string[] }> },
) {
  const session = await getSessionUser(request);
  if (!session) return NextResponse.json({ error: 'Sign in to access book images.' }, { status: 401 });

  const { id, assetPath } = await context.params;
  const relPath = Array.isArray(assetPath) ? assetPath.join('/') : String(assetPath || '');
  const asset = await getBookAsset(session.userId, id, relPath);
  if (!asset) {
    return NextResponse.json({ error: 'Book asset not found.' }, { status: 404 });
  }

  const extraHeaders: Record<string, string> = {};
  if (asset.mimeType === 'application/octet-stream' || asset.mimeType === 'image/svg+xml') {
    extraHeaders['Content-Disposition'] = 'attachment';
  }

  return new Response(new Uint8Array(asset.bytes), {
    headers: {
      'Content-Type': asset.mimeType === 'image/svg+xml' ? 'application/octet-stream' : asset.mimeType,
      'Content-Length': String(asset.bytes.byteLength),
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}
