import { NextResponse } from 'next/server';
import { getServerCapabilities } from '@/lib/config/capabilities';
import { probeEspeakAvailability } from '@/lib/speech/tts-espeak';

export const dynamic = 'force-dynamic';

export async function GET() {
  const espeak = await probeEspeakAvailability();
  return NextResponse.json(getServerCapabilities(espeak.available));
}
