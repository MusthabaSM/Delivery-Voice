import { getHealthSnapshot } from '@/lib/health/snapshot';
import { DeliveryVoiceApp } from '@/components/DeliveryVoiceApp';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const initialHealth = await getHealthSnapshot();
  return <DeliveryVoiceApp initialHealth={initialHealth} />;
}
