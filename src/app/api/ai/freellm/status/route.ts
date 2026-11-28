import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser, verifySession } from '@/lib/server/auth';
import { getCorsHeaders } from '@/lib/server/clientGuard';
import {
  checkGatewayStatus,
  getGatewayConfig,
  persistGatewayRuntimeConfig,
  loadGatewayConfigFromDb,
  POPULAR_FREE_MODELS,
} from '@/lib/server/freellm/gateway';
import { getActiveGeminiKey, getActiveGroqKey } from '@/lib/server/freellm/multimodal';

export async function OPTIONS(req: NextRequest) {
  return new NextResponse(null, {
    status: 204,
    headers: getCorsHeaders(req),
  });
}

export async function GET(req: NextRequest) {
  const headers = getCorsHeaders(req);
  try {
    const session = await getSessionUser(req);
    if (!session?.authenticated) {
      return NextResponse.json(
        { ok: false, error: 'Sign in to inspect AI gateway status.', code: 'AUTH_REQUIRED' },
        { status: 401, headers },
      );
    }

    await loadGatewayConfigFromDb();
    const status = await checkGatewayStatus();

    const hasVision = Boolean(getActiveGeminiKey() || status.online);
    const hasTranscription = Boolean(getActiveGroqKey());

    return NextResponse.json(
      {
        ok: true,
        ...status,
        popularModels: POPULAR_FREE_MODELS,
        totalModelsAvailable: status.catalog?.length ?? 0,
        defaultGatewayUrl: getGatewayConfig().baseUrl,
        capabilities: {
          chat: Boolean(status.online || hasVision || hasTranscription),
          vision: hasVision,
          transcription: hasTranscription,
          imageGeneration: Boolean(status.online),
          videoGeneration: Boolean(status.online),
          voiceMode: true,
          tts: true,
        },
      },
      {
        status: 200,
        headers,
      }
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Status check failed';
    return NextResponse.json(
      {
        ok: false,
        online: false,
        error: message,
        models: [],
        catalog: [],
        popularModels: POPULAR_FREE_MODELS,
        totalModelsAvailable: 0,
        capabilities: {
          chat: false,
          vision: false,
          transcription: false,
          imageGeneration: false,
          videoGeneration: false,
          voiceMode: false,
          tts: false,
        },
      },
      {
        status: 500,
        headers,
      }
    );
  }
}

export async function POST(req: NextRequest) {
  const headers = getCorsHeaders(req);
  try {
    if (!(await verifySession(req))) {
      return NextResponse.json({ ok: false, error: 'Sign in to update AI gateway settings.', code: 'AUTH_REQUIRED' }, { status: 401, headers });
    }
    const body = await req.json().catch(() => ({}));
    if (body.clear) {
      await persistGatewayRuntimeConfig({ clear: true });
    } else {
      const update: { baseUrl?: string; apiKey?: string } = {};
      if (typeof body.baseUrl === 'string') {
        update.baseUrl = body.baseUrl.trim();
      }
      if (typeof body.apiKey === 'string' && body.apiKey.trim().length > 0) {
        update.apiKey = body.apiKey.trim();
      }
      await persistGatewayRuntimeConfig(update);
    }

    const status = await checkGatewayStatus();
    return NextResponse.json(
      {
        ok: true,
        ...status,
        popularModels: POPULAR_FREE_MODELS,
        totalModelsAvailable: status.catalog?.length ?? 0,
        defaultGatewayUrl: getGatewayConfig().baseUrl,
      },
      {
        status: 200,
        headers,
      }
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to update gateway settings';
    return NextResponse.json(
      {
        ok: false,
        online: false,
        error: message,
      },
      {
        status: 500,
        headers,
      }
    );
  }
}
