import Link from 'next/link';
import { getHealthSnapshot } from '@/lib/health/snapshot';
import { Phase1DashboardClient } from '@/components/Phase1DashboardClient';

export const dynamic = 'force-dynamic';

export default async function DiagnosticsPage() {
  const initialHealth = await getHealthSnapshot();
  return (
    <div className="min-h-screen bg-slate-50">
      <div className="border-b border-slate-200 bg-white px-4 py-3">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3">
          <div className="text-xs font-medium text-slate-600">
            DeliveryVoice Developer Diagnostics Console (Phases 1–3 Preserved)
          </div>
          <Link
            href="/"
            className="inline-flex items-center rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
          >
            Open Voice-First Cockpit →
          </Link>
        </div>
      </div>
      <Phase1DashboardClient initialHealth={initialHealth} />
    </div>
  );
}
