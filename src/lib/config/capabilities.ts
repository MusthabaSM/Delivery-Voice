import { resolvePostgresConnection } from '@/lib/db/pool';

export type ProviderMode = 'enhanced' | 'keyless';

export interface SystemCapabilities {
  operationalModeLabel: 'Keyless Evaluation Mode' | 'Full Experience Mode' | 'Hybrid Capability Mode';
  database: {
    mode: 'neon-tls' | 'external-tls' | 'local-docker-postgres';
    tlsVerified: boolean;
  };
  nlu: {
    mode: ProviderMode;
    provider: 'gemini' | 'deterministic';
    schemaValidation: 'zod';
  };
  phrasing: {
    mode: ProviderMode;
    provider: 'gemini' | 'template';
  };
  mapTiles: {
    mode: 'openfreemap' | 'custom-style';
    styleUrl: string;
    offlineGeoJsonFallback: true;
    attribution: string;
  };
  speechInput: {
    wisprFlow: {
      integrationMethod: 'os-level-focus-dictation';
      osDictationSupported: true;
      runtimeVerified: false;
    };
    webSpeechApiClientDetectable: true;
    localWhisperConfigured: boolean;
    simulatedFixturesAvailable: true;
  };
  speechOutput: {
    browserTtsClientDetectable: true;
    espeakNgFallbackAvailable: boolean;
    cloudTtsConfigured: boolean;
  };
  demoSandbox: {
    runtimeEnvEnabled: boolean;
  };
}

export function getServerCapabilities(espeakNgAvailable = false): SystemCapabilities {
  const { connectionString, isExternalTls } = resolvePostgresConnection();
  const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
  const hasCloudTts = Boolean(process.env.CLOUD_TTS_API_KEY?.trim());
  const hasLocalWhisper = Boolean(process.env.LOCAL_WHISPER_URL?.trim());
  const customMapStyle = process.env.MAPLIBRE_STYLE_URL?.trim();

  const dbMode = connectionString.includes('.neon.tech')
    ? 'neon-tls'
    : isExternalTls
      ? 'external-tls'
      : 'local-docker-postgres';

  const anyEnhanced = hasGemini || hasCloudTts || hasLocalWhisper || dbMode !== 'local-docker-postgres';
  const allCoreEnhanced = hasGemini && (dbMode === 'neon-tls' || dbMode === 'external-tls');

  const operationalModeLabel = allCoreEnhanced
    ? 'Full Experience Mode'
    : anyEnhanced
      ? 'Hybrid Capability Mode'
      : 'Keyless Evaluation Mode';

  return {
    operationalModeLabel,
    database: {
      mode: dbMode,
      tlsVerified: isExternalTls,
    },
    nlu: {
      mode: hasGemini ? 'enhanced' : 'keyless',
      provider: hasGemini ? 'gemini' : 'deterministic',
      schemaValidation: 'zod',
    },
    phrasing: {
      mode: hasGemini ? 'enhanced' : 'keyless',
      provider: hasGemini ? 'gemini' : 'template',
    },
    mapTiles: {
      mode:
        customMapStyle && customMapStyle !== 'https://tiles.openfreemap.org/styles/liberty'
          ? 'custom-style'
          : 'openfreemap',
      styleUrl: customMapStyle || 'https://tiles.openfreemap.org/styles/liberty',
      offlineGeoJsonFallback: true,
      attribution: '© OpenStreetMap contributors',
    },
    speechInput: {
      wisprFlow: {
        integrationMethod: 'os-level-focus-dictation',
        osDictationSupported: true,
        runtimeVerified: false,
      },
      webSpeechApiClientDetectable: true,
      localWhisperConfigured: hasLocalWhisper,
      simulatedFixturesAvailable: true,
    },
    speechOutput: {
      browserTtsClientDetectable: true,
      espeakNgFallbackAvailable: espeakNgAvailable,
      cloudTtsConfigured: hasCloudTts,
    },
    demoSandbox: {
      runtimeEnvEnabled:
        process.env.ALLOW_DEMO_RESET === 'true' && process.env.APP_ENV === 'demo',
    },
  };
}
