import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/auth';
import { getCorsHeaders } from '@/lib/server/clientGuard';
import { generateImage, cleanMediaPrompt } from '@/lib/server/freellm/multimodal';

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
        { ok: false, error: 'Sign in to generate images.', code: 'AUTH_REQUIRED' },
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

    const result = await generateImage({
      prompt: cleanPrompt,
      width: Number(body.width) || 1024,
      height: Number(body.height) || 1024,
      model: body.model === 'turbo' ? 'turbo' : 'flux',
      seed: typeof body.seed === 'number' ? body.seed : undefined,
    });

    return NextResponse.json(
      {
        ok: true,
        ...result,
        provider: 'Pollinations AI (Flux Engine)',
      },
      { headers }
    );
  } catch (err: unknown) {
    console.error('[Generate Image Route] Error:', err);
    const message = err instanceof Error ? err.message : 'Image generation failed.';
    return NextResponse.json(
      {
        ok: false,
        error: message,
      },
      { status: 500, headers }
    );
  }
}
