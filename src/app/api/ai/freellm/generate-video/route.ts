import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/auth';
import { getCorsHeaders } from '@/lib/server/clientGuard';
import {
  startVideoGeneration,
  getVideoJobStatus,
  cleanMediaPrompt,
} from '@/lib/server/freellm/multimodal';

export async function OPTIONS(req: NextRequest) {
  return new NextResponse(null, {
    status: 204,
    headers: getCorsHeaders(req),
  });
}

export async function POST(req: NextRequest) {
  const headers = getCorsHeaders(req);
  try {
    const session = await getSessionUser(req);
    if (!session?.authenticated) {
      return NextResponse.json(
        { ok: false, error: 'Sign in to generate videos.', code: 'AUTH_REQUIRED' },
        { status: 401, headers },
      );
    }

    const body = await req.json().catch(() => null);
    if (!body?.prompt) {
      return NextResponse.json(
        { ok: false, error: 'Prompt is required.' },
        { status: 400, headers }
      );
    }

    const rawPrompt = String(body.prompt).trim();
    const cleanPrompt = cleanMediaPrompt(rawPrompt);

    const job = await startVideoGeneration(cleanPrompt);

    return NextResponse.json(
      {
        ok: true,
        job,
        provider: 'Pollinations AI (CogVideoX Engine)',
      },
      { headers }
    );
  } catch (err: unknown) {
    console.error('[Generate Video Route] Error:', err);
    const message = err instanceof Error ? err.message : 'Video generation failed.';
    return NextResponse.json(
      {
        ok: false,
        error: message,
      },
      { status: 500, headers }
    );
  }
}

export async function GET(req: NextRequest) {
  const headers = getCorsHeaders(req);
  const session = await getSessionUser(req);
  if (!session?.authenticated) {
    return NextResponse.json(
      { ok: false, error: 'Sign in to view video generation jobs.', code: 'AUTH_REQUIRED' },
      { status: 401, headers },
    );
  }

  const { searchParams } = new URL(req.url);
  const jobId = searchParams.get('jobId');

  if (!jobId) {
    return NextResponse.json(
      { ok: false, error: 'jobId query parameter is required.' },
      { status: 400, headers }
    );
  }

  const job = getVideoJobStatus(jobId);
  if (!job) {
    return NextResponse.json(
      { ok: false, error: 'Video job not found.' },
      { status: 404, headers }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      job,
    },
    { headers }
  );
}
