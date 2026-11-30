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
    geminiConfigured: boolean;
    geminiModel: string | null;
    deterministicKeylessAvailable: true;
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
    neuralTtsConfigured: boolean;
    neuralTtsProvider: 'sarvam-ai' | null;
    neuralTtsModel: string | null;
  };
  demoSandbox: {
    runtimeEnvEnabled: boolean;
  };
}

export function getServerCapabilities(espeakNgAvailable = false): SystemCapabilities {
  const { connectionString, isExternalTls } = resolvePostgresConnection();
  const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
  const geminiModel = process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash';
  const hasSarvam = Boolean(process.env.SARVAM_API_KEY?.trim());
  const sarvamModel = process.env.SARVAM_TTS_MODEL?.trim() || 'bulbul:v3';
  const hasLocalWhisper = Boolean(process.env.LOCAL_WHISPER_URL?.trim());
  const customMapStyle = process.env.MAPLIBRE_STYLE_URL?.trim();

  const dbMode = connectionString.includes('.neon.tech')
    ? 'neon-tls'
    : isExternalTls
      ? 'external-tls'
      : 'local-docker-postgres';

  const anyEnhanced = hasGemini || hasSarvam || hasLocalWhisper || dbMode !== 'local-docker-postgres';
  const allCoreEnhanced = hasGemini && hasSarvam;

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
      geminiConfigured: hasGemini,
      geminiModel: hasGemini ? geminiModel : null,
      deterministicKeylessAvailable: true,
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
      neuralTtsConfigured: hasSarvam,
      neuralTtsProvider: hasSarvam ? 'sarvam-ai' : null,
      neuralTtsModel: hasSarvam ? sarvamModel : null,
    },
    demoSandbox: {
      runtimeEnvEnabled:
        !isExternalTls &&
        process.env.ALLOW_DEMO_RESET === 'true' &&
        process.env.APP_ENV === 'demo',
    },
  };
}
