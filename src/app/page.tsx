import { getHealthSnapshot } from '@/lib/health/snapshot';
import { Phase1DashboardClient } from '@/components/Phase1DashboardClient';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const initialHealth = await getHealthSnapshot();
  return <Phase1DashboardClient initialHealth={initialHealth} />;
}
