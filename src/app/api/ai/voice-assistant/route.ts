import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/auth';
import { getCorsHeaders } from '@/lib/server/clientGuard';
import { parseVoiceIntent, type VoiceContext } from '@/lib/voice/voiceIntentParser';
import { executeVoiceCommand } from '@/lib/server/voiceAssistantService';

export async function OPTIONS(req: NextRequest) {
  return new NextResponse(null, { status: 204, headers: getCorsHeaders(req) });
}

export async function POST(req: NextRequest) {
  const headers = getCorsHeaders(req);
  try {
    const session = await getSessionUser(req);
    if (!session?.authenticated) {
      return NextResponse.json(
        { ok: false, error: 'Sign in to use the voice assistant.', code: 'AUTH_REQUIRED' },
        { status: 401, headers },
      );
    }
    const userId = session.userId;

    const body = await req.json().catch(() => null);
    if (!body) {
      return NextResponse.json({ ok: false, error: 'Invalid JSON body.' }, { status: 400, headers });
    }

    const { command, context = {}, confirmation } = body as {
      command?: string;
      context?: VoiceContext;
      confirmation?: { confirmed: boolean; action: string; targetId?: string; targetTitle?: string };
    };

    let parsed = body.parsedIntent;

    if (confirmation) {
      parsed = {
        intent: confirmation.confirmed ? 'assistant.confirm' : 'assistant.reject',
        params: {
          confirmedIntent: confirmation.action,
          targetId: confirmation.targetId,
          targetTitle: confirmation.targetTitle,
        },
        confidence: 1.0,
        rawText: confirmation.confirmed ? 'confirm' : 'cancel',
      };
    } else if (typeof command === 'string' && command.trim()) {
      parsed = parseVoiceIntent(command, context);
    }

    if (!parsed) {
      return NextResponse.json(
        { ok: false, error: 'Command string or parsedIntent is required.' },
        { status: 400, headers }
      );
    }

    const result = await executeVoiceCommand(userId, parsed, context);
    return NextResponse.json(result, { headers });
  } catch (err: unknown) {
    console.error('[Voice Assistant API Error]:', err);
    const message = err instanceof Error ? err.message : 'Internal voice assistant execution error.';
    return NextResponse.json(
      { ok: false, error: message },
      { status: 500, headers }
    );
  }
}
