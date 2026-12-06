import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/auth';
import {
  checkTelegramChannel,
  isTelegramConfigured,
  loadTelegramConfigFromDb,
  setTelegramRuntimeConfig,
} from '@/lib/server/telegram';
import { getSchedulerStatus } from '@/lib/server/scheduler';
import { getDeliveryQueueDiagnostics } from '@/lib/server/telegram/deliveryQueue';

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return NextResponse.json({ error: 'Sign in to check Telegram settings.' }, { status: 401 });
  try {
    await loadTelegramConfigFromDb();
    const [channelStatus, queueDiagnostics] = await Promise.all([
      checkTelegramChannel(),
      getDeliveryQueueDiagnostics().catch(() => null),
    ]);
    return NextResponse.json({
      ...channelStatus,
      scheduler: getSchedulerStatus(),
      queue: queueDiagnostics,
    });
  } catch (error) {
    return NextResponse.json(
      {
        configured: isTelegramConfigured(),
        connected: false,
        canPost: false,
        error: error instanceof Error ? error.message : 'Telegram status check failed.',
      },
      { status: 503 },
    );
  }
}

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return NextResponse.json({ error: 'Sign in to update Telegram settings.' }, { status: 401 });
  try {
    const body = (await request.json().catch(() => ({}))) as {
      botToken?: string;
      channelId?: string;
      chatId?: string;
    };
    const channelId = body.channelId ?? body.chatId;
    await setTelegramRuntimeConfig({ botToken: body.botToken, channelId });
    const status = await checkTelegramChannel();
    return NextResponse.json({ ...status, ok: status.canPost }, { status: status.canPost ? 200 : 422 });
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to update Telegram settings.',
      },
      { status: 422 },
    );
  }
}
