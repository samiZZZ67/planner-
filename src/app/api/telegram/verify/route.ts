import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/auth';
import { verifyTelegramChannel } from '@/lib/server/telegram/client';
import { loadTelegramConfigFromDb, getEffectiveChannelCredentials } from '@/lib/server/telegram';

async function handleVerify(request: Request) {
  const session = await getSessionUser(request);
  if (!session) {
    return NextResponse.json({ error: 'Sign in to verify Telegram channel configuration.' }, { status: 401 });
  }

  await loadTelegramConfigFromDb();
  const creds = getEffectiveChannelCredentials();
  const result = await verifyTelegramChannel({
    botToken: creds.botToken,
    channelId: creds.channelId,
  });

  const status = result.ok
    ? 200
    : !result.configured
      ? 503
      : result.connected
        ? 422
        : result.errorCode === 'INVALID_CHANNEL_ID' || result.errorCode === 'INVALID_BOT_TOKEN' || result.errorCode === 'CHANNEL_NOT_FOUND'
          ? 422
          : 503;

  return NextResponse.json(result, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function GET(request: Request) {
  return handleVerify(request);
}

export async function POST(request: Request) {
  return handleVerify(request);
}
