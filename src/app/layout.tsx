import type { Metadata, Viewport } from 'next';
import { SmoothScrollProvider } from '@/components/Layout/SmoothScrollProvider';
import { ScrollRevealController } from '@/components/Layout/ScrollRevealController';
import './globals.css';

export const metadata: Metadata = {
  title: "Sam'Space",
  description: "A private, offline-first workspace for daily plans, tasks, notes, and reading.",
  manifest: '/manifest.json',
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: 'any' },
      { url: '/favicon.png', type: 'image/png' },
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    ],
    apple: [
      { url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
    ],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: "Sam'Space",
  },
};

export const viewport: Viewport = {
  themeColor: '#11120f',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
  viewportFit: 'cover',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" data-theme="dark">
      <head>
        <link rel="icon" href="/favicon.ico" sizes="any" />
        <link rel="icon" type="image/png" sizes="32x32" href="/favicon.png" />
        <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />
      </head>
      <body className="min-h-full font-body antialiased">
        <SmoothScrollProvider />
        <ScrollRevealController />
        {children}
      </body>
    </html>
  );
}
