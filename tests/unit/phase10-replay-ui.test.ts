import React from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  DeliveryControlsWaypoint,
  type DeliveryControlsWaypointProps,
} from '@/components/demo/DeliveryControlsWaypoint';
import { RiderModeCockpit } from '@/components/rider/RiderModeCockpit';

function makeControlsProps(
  overrides: Partial<DeliveryControlsWaypointProps> = {}
): DeliveryControlsWaypointProps {
  return {
    capabilities: {
      operationalModeLabel: 'Keyless Evaluation Mode',
      database: {
        mode: 'local-docker-postgres',
        tlsVerified: false,
      },
      nlu: {
        mode: 'keyless',
        provider: 'deterministic',
        geminiConfigured: false,
        geminiModel: null,
        deterministicKeylessAvailable: true,
        schemaValidation: 'zod',
      },
      phrasing: {
        mode: 'keyless',
        provider: 'template',
      },
      mapTiles: {
        mode: 'openfreemap',
        styleUrl: 'https://tiles.openfreemap.org/styles/liberty',
        offlineGeoJsonFallback: true,
        attribution: 'OpenStreetMap',
      },
      speechInput: {
        wisprFlow: {
          integrationMethod: 'os-level-focus-dictation',
          osDictationSupported: true,
          runtimeVerified: false,
        },
        webSpeechApiClientDetectable: true,
        localWhisperConfigured: false,
        simulatedFixturesAvailable: true,
      },
      speechOutput: {
        browserTtsClientDetectable: true,
        espeakNgFallbackAvailable: false,
        neuralTtsConfigured: false,
        neuralTtsProvider: null,
        neuralTtsModel: null,
      },
      demoSandbox: {
        runtimeEnvEnabled: true,
      },
    },
    mapEngineStatus: 'offline-geojson',
    activeOrder: {
      id: '33333333-3333-4333-8333-333333330001',
      platformName: 'SwiggyDemo',
      externalOrderId: 'ORD-101',
      partnerId: 'partner-a',
      queuePosition: 1,
      status: 'DELIVERY_COMPLETED',
      pickupName: 'Pickup Hub',
      pickupCoords: { lat: 12.972, lng: 77.642 },
      rawAddressText: 'House A, Indiranagar',
      rawUnitText: 'Flat 3B',
      customerPinCoords: { lat: 12.9718, lng: 77.6431 },
      resolvedAddressId: '11111111-1111-4111-8111-111111110001',
      resolvedUnitId: null,
      resolutionConfidence: 0.92,
      resolutionBand: 'AUTO_ACCEPT',
      resolutionExplanation: null,
      route: null,
      preloadedMemory: null,
      lastProgressM: 400,
    },
    accuracyM: 6,
    jitterEnabled: false,
    offRouteEnabled: false,
    forceOfflineGeoJson: false,
    lastTick: null,
    resetLoading: false,
    replayLoading: null,
    resetMessage: null,
    highlighted: false,
    onSetAccuracyMode: () => {},
    onTriggerLargeJump: () => {},
    onToggleOffRoute: () => {},
    onToggleOfflineMap: () => {},
    onDemoReset: async () => {},
    ...overrides,
  };
}

describe('Phase 10 Cockpit Consolidated Replay vs Progressive Destructive Reset UI', () => {
  it('renders progressive diagnostics & confirmation-gated Reset All Demo Data without duplicating cockpit playback controls', () => {
    const html = renderToString(React.createElement(DeliveryControlsWaypoint, makeControlsProps()));

    expect(html).toContain('Advanced Diagnostics');
    expect(html).toContain('Reset All Demo Data');
    expect(html).not.toContain('Confirm Reset All');
    expect(html).not.toContain('Erase shared memories');
    expect(html).not.toContain('GPS Route Progress Scrubber');
  });

  it('renders scenario switcher, simulation scrubber, safety states, and Restart/Replay controls directly inside RiderModeCockpit', () => {
    const html = renderToString(
      React.createElement(RiderModeCockpit, {
        activePartnerId: 'partner-a',
        partnerName: 'Arjun',
        partnerLang: 'en',
        safetyState: 'MOVING',
        activeOrder: makeControlsProps().activeOrder,
        partnerOrders: [makeControlsProps().activeOrder!],
        routePosition: null,
        lastTick: null,
        mapContext: {
          network: null,
          pickup: null,
          customerPin: null,
          observedEntrance: null,
          pinToEntranceDisplacementM: null,
          landmarks: [],
          maneuverMarkers: [],
        },
        mapStyleUrl: 'https://tiles.openfreemap.org/styles/liberty',
        forceOfflineGeoJson: false,
        onMapEngineStatus: () => {},
        audioUnlocked: false,
        onUnlockAudio: () => {},
        latestSpoken: null,
        progressM: 120,
        totalLengthM: 400,
        replayLoading: 'restart',
        onTogglePlayPause: () => {},
        onChangeSpeed: () => {},
        onSeekProgress: () => {},
        onStepProgress: () => {},
        onSetSafetyState: async () => {},
        onSelectScenario: async () => {},
        onRestartDelivery: async () => {},
        onReplayFinalApproach: async () => {},
        assistant: {
          enabled: false,
          status: 'PAUSED',
          statusLabel: 'Paused',
          statusDetail: null,
          lastHeard: null,
          interimHeard: '',
          lastReply: null,
          pendingDialog: null,
          simulatedCall: null,
          onToggleListening: () => {},
          onSubmitTextCommand: async () => {},
          onRespondConfirmation: async () => {},
          onStartCustomerCall: async () => {},
          onEndCustomerCall: () => {},
        },
        onChangePartnerLanguage: async () => {},
        onSelectActiveOrder: () => {},
        onTriggerLifecycle: async () => ({ ok: true }),
        onOpenVoiceCapture: async () => {},
        onRepeatInstruction: async () => {},
        onQuickValidateMemory: async () => {},
      })
    );

    expect(html).toContain('Rider A · Teach');
    expect(html).toContain('Rider B · Reuse (HI)');
    expect(html).toContain('GPS Route Progress Scrubber');
    expect(html).toContain('Step back 25 meters');
    expect(html).toContain('Step forward 25 meters');
    expect(html).toContain('Restarting…');
    expect(html).toContain('Replay ~100m');
  });
});
