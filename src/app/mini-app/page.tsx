import type { Metadata } from 'next';
import { TelegramMiniAppClient } from '@/components/Telegram/TelegramMiniAppClient';

export const metadata: Metadata = {
  title: "Sam's AI | Sam'Space Planner",
  description: 'Sam’s Planner AI chat in Telegram.',
};

export default function TelegramMiniAppPage() {
  return <TelegramMiniAppClient />;
}
