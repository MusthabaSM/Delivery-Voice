import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'DeliveryVoice — Shared Geographical Memory Layer',
  description:
    'Platform-independent, multilingual, voice-first shared geographical knowledge layer for delivery partners.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
