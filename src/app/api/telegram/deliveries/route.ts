import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/auth';
import { listTelegramDeliveries } from '@/lib/server/telegram';
import { listDeliveryLogs } from '@/lib/server/telegram/deliveryQueue';

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return NextResponse.json({ error: 'Sign in to view Telegram delivery history.' }, { status: 401 });

  const url = new URL(request.url);
  const courseId = url.searchParams.get('courseId') || undefined;
  const lessonId = url.searchParams.get('lessonId') || undefined;

  const [deliveries, logs] = await Promise.all([
    listTelegramDeliveries(session.userId),
    listDeliveryLogs(session.userId, { courseId, lessonId, limit: 150 }),
  ]);

  return NextResponse.json({ deliveries, logs });
}
