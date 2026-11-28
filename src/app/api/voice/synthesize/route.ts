import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/auth';
import { synthesizeSpeech } from '@/lib/server/voice/synthesizer';
import type { TTSProviderId } from '@/lib/server/voice/types';

export async function POST(request: NextRequest) {
  const session = await getSessionUser(request).catch(() => null);
  if (!session?.authenticated) {
    return NextResponse.json({ ok: false, error: 'Sign in to use voice synthesis.', code: 'AUTH_REQUIRED' }, { status: 401 });
  }

  let body: { text?: unknown; voiceId?: unknown; provider?: unknown; speed?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Invalid JSON request payload.', code: 'INVALID_REQUEST' },
      { status: 400 }
    );
  }

  const rawText = typeof body?.text === 'string' ? body.text.trim() : '';
  if (!rawText) {
    return NextResponse.json(
      { ok: false, error: 'Text is required for speech synthesis.', code: 'EMPTY_TEXT' },
      { status: 400 }
    );
  }

  if (rawText.length > 10000) {
    return NextResponse.json(
      { ok: false, error: 'Speech text exceeds maximum limit of 10,000 characters.', code: 'TEXT_TOO_LONG' },
      { status: 413 }
    );
  }

  const voiceId =
    typeof body?.voiceId === 'string' && body.voiceId.trim()
      ? body.voiceId.trim()
      : process.env.ELEVENLABS_VOICE_ID?.trim() || undefined;
  const provider = (typeof body?.provider === 'string' ? body.provider.trim() : undefined) as TTSProviderId | undefined;
  const speed = typeof body?.speed === 'number' && body.speed >= 0.5 && body.speed <= 2.0 ? body.speed : undefined;

  try {
    const result = await synthesizeSpeech({
      text: rawText,
      voiceId,
      provider,
      speed,
      signal: request.signal,
    });

    const toSafeHeaderAscii = (val: string | number | boolean | null | undefined): string => {
      if (val === null || val === undefined) return '';
      return String(val).replace(/•/g, '*').replace(/[^\x20-\x7E]/g, '');
    };

    const headers: Record<string, string> = {
      'Content-Type': result.contentType || 'audio/mpeg',
      'Content-Length': String(result.audioBuffer.byteLength),
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'X-Voice-Provider': toSafeHeaderAscii(result.provider),
      'X-Voice-Provider-Id': toSafeHeaderAscii(result.providerId),
      'X-Voice-Id': toSafeHeaderAscii(result.voiceId),
      'X-Voice-Name': encodeURIComponent(result.voiceName || ''),
      'X-Voice-Characters': String(result.characterCount || 0),
    };

    if (result.keyUsedMasked) {
      headers['X-Voice-Key-Used'] = toSafeHeaderAscii(result.keyUsedMasked);
    }
    if (typeof result.keysActive === 'number') {
      headers['X-Voice-Keys-Active'] = String(result.keysActive);
    }
    if (typeof result.keysTotal === 'number') {
      headers['X-Voice-Keys-Total'] = String(result.keysTotal);
    }
    if (result.fallbackTriggered) {
      headers['X-Voice-Fallback'] = 'true';
      if (result.originalProviderId) {
        headers['X-Voice-Fallback-From'] = toSafeHeaderAscii(result.originalProviderId);
      }
      headers['X-Voice-Fallback-To'] = toSafeHeaderAscii(result.providerId);
      if (result.fallbackReason) {
        headers['X-Voice-Fallback-Reason'] = encodeURIComponent(result.fallbackReason);
      }
    }

    if (result.notice) {
      headers['X-Voice-Notice'] = encodeURIComponent(result.notice);
    }
    if (result.autoHealedVoice) {
      headers['X-Voice-Auto-Healed'] = 'true';
      if (result.originalVoiceId) {
        headers['X-Voice-Original-Id'] = encodeURIComponent(result.originalVoiceId);
      }
    }

    return new Response(new Uint8Array(result.audioBuffer), {
      status: 200,
      headers,
    });
  } catch (error: unknown) {
    if (request.signal.aborted) {
      return new Response(null, { status: 499 });
    }

    const errObj = error as {
      message?: string;
      code?: string;
      provider?: string;
      keysTotal?: number;
      keysActive?: number;
    } | null;

    console.warn('[Voice Route] Synthesis error:', errObj?.message || error);

    let status = 502;
    if (errObj?.code === 'CONFIG_MISSING') status = 503;
    else if (errObj?.code === 'UNAUTHORIZED' || errObj?.code === 'MISSING_PERMISSIONS') status = 401;
    else if (errObj?.code === 'QUOTA_EXCEEDED' || errObj?.code === 'ALL_ELEVENLABS_KEYS_EXHAUSTED') status = 429;
    else if (errObj?.code === 'EMPTY_TEXT') status = 400;
    else if (errObj?.code === 'PAID_VOICE_REQUIRED') status = 402;

    return NextResponse.json(
      {
        ok: false,
        error: errObj?.message || 'Voice synthesis failed.',
        code: errObj?.code || 'SYNTHESIS_FAILED',
        provider: errObj?.provider || provider || 'unknown',
        keysTotal: errObj?.keysTotal,
        keysActive: errObj?.keysActive,
      },
      { status }
    );
  }
}
