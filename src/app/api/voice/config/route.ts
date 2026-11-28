import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/auth';
import { getTTSConfig } from '@/lib/server/voice/synthesizer';

export async function GET(request: NextRequest) {
  try {
    const session = await getSessionUser(request);
    if (!session?.authenticated) {
      return NextResponse.json({ ok: false, error: 'Unauthorized.', code: 'AUTH_REQUIRED' }, { status: 401 });
    }
    const config = getTTSConfig();
    return NextResponse.json(config);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Could not load voice configuration.';
    return NextResponse.json(
      { ok: false, error: message },
      { status: 500 }
    );
  }
}
