import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/auth';
import { cleanupStagedBookUpload, saveStagedBookChunk } from '@/lib/server/books';

const MAX_CHUNK_BYTES = 12 * 1024 * 1024;

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) {
    return NextResponse.json({ error: 'Sign in to upload book chunks.' }, { status: 401 });
  }

  try {
    const contentType = request.headers.get('content-type') || '';
    let uploadId = '';
    let chunkIndex = -1;
    let totalChunks = 0;
    let chunkBytes: Uint8Array | null = null;

    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      uploadId = String(form.get('uploadId') || '').trim();
      chunkIndex = Number(form.get('chunkIndex'));
      totalChunks = Number(form.get('totalChunks'));
      const chunkFile = form.get('chunk');
      if (chunkFile instanceof File) {
        chunkBytes = new Uint8Array(await chunkFile.arrayBuffer());
      }
    } else {
      const url = new URL(request.url);
      uploadId = String(url.searchParams.get('uploadId') || request.headers.get('x-upload-id') || '').trim();
      chunkIndex = Number(url.searchParams.get('chunkIndex') ?? request.headers.get('x-chunk-index'));
      totalChunks = Number(url.searchParams.get('totalChunks') ?? request.headers.get('x-total-chunks'));
      chunkBytes = new Uint8Array(await request.arrayBuffer());
    }

    if (!/^[A-Za-z0-9_-]{8,64}$/.test(uploadId)) {
      return NextResponse.json({ error: 'Invalid upload identifier.' }, { status: 400 });
    }
    if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > 500 || !Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= totalChunks) {
      return NextResponse.json({ error: 'Invalid upload chunk sequence.' }, { status: 400 });
    }
    if (!chunkBytes || chunkBytes.length < 1 || chunkBytes.length > MAX_CHUNK_BYTES) {
      return NextResponse.json({ error: 'Uploaded chunk size is out of bounds.' }, { status: 400 });
    }

    await saveStagedBookChunk(session.userId, uploadId, chunkIndex, chunkBytes);
    return NextResponse.json({ ok: true, uploadId, chunkIndex, totalChunks, bytes: chunkBytes.length });
  } catch (err) {
    console.error('[Books Chunk Upload] Failed saving chunk:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed saving upload chunk.' },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  const session = await getSessionUser(request);
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }
  const url = new URL(request.url);
  const uploadId = String(url.searchParams.get('uploadId') || '').trim();
  if (/^[A-Za-z0-9_-]{8,64}$/.test(uploadId)) {
    await cleanupStagedBookUpload(session.userId, uploadId);
  }
  return NextResponse.json({ ok: true });
}
