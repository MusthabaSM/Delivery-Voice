import React from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PersistentVoiceCompanion } from '@/components/voice/PersistentVoiceCompanion';
import { VoiceMapWaypoint } from '@/components/voice/VoiceMapWaypoint';
import { VoicePlaybackController } from '@/lib/voice/audio-controller';
import { classifyVoiceCommand } from '@/lib/voice/command-intent';
import {
  isAssistantSelfEcho,
  isNoiseOrIncompleteUtterance,
  normalizeEchoToken,
} from '@/lib/voice/echo-guard';

describe('Phase 9 Voice Self-Echo Prevention, Non-Looping Errors & Interruption Control', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('catches short/partial/fuzzy self-echo fragments while allowing genuine crisp confirmations & commands', () => {
    const now = 100_000;
    const recent = [
      {
        norm: normalizeEchoToken('Are you safely parked?'),
        at: now - 600,
      },
      {
        norm: normalizeEchoToken('Command not recognized. Try start delivery or park.'),
        at: now - 1500,
      },
      {
        norm: normalizeEchoToken('Traffic detected. Pausing navigation.'),
        at: now - 900,
      },
    ];

    // Previously bypassed wordCount >= 4 guard:
    expect(
      isAssistantSelfEcho({
        transcript: 'Command not recognized',
        recentSpoken: recent,
        nowMs: now,
        ttsActive: false,
        ttsEndedAtMs: now - 350,
      })
    ).toBe(true);

    expect(
      isAssistantSelfEcho({
        transcript: 'command not recognised',
        recentSpoken: recent,
        nowMs: now,
        ttsActive: false,
        ttsEndedAtMs: now - 400,
      })
    ).toBe(true);

    expect(
      isAssistantSelfEcho({
        transcript: 'safely parked',
        recentSpoken: recent,
        nowMs: now,
        ttsActive: false,
        ttsEndedAtMs: now - 300,
      })
    ).toBe(true);

    expect(
      isAssistantSelfEcho({
        transcript: 'traffic detected pausing',
        recentSpoken: recent,
        nowMs: now,
        ttsActive: false,
        ttsEndedAtMs: now - 450,
      })
    ).toBe(true);

    // Any speech while TTS is actively playing is ignored
    expect(
      isAssistantSelfEcho({
        transcript: 'yes',
        recentSpoken: recent,
        nowMs: now,
        ttsActive: true,
        ttsEndedAtMs: now - 1000,
      })
    ).toBe(true);

    // Delayed decay single long token inside 550ms window is ignored
    expect(
      isAssistantSelfEcho({
        transcript: 'navigation',
        recentSpoken: recent,
        nowMs: now,
        ttsActive: false,
        ttsEndedAtMs: now - 300,
      })
    ).toBe(true);

    // Genuine crisp rider responses pass through cleanly after grace settle (including commands spoken >1s after a prompt!)
    for (const genuine of [
      'Yes',
      'No',
      'Yes save it',
      "No don't save it",
      'Repeat',
      'Left side',
      'Haan ji',
      'Seri',
      'Cancel',
      'Start delivery',
    ]) {
      expect(
        isAssistantSelfEcho({
          transcript: genuine,
          recentSpoken: recent,
          nowMs: now,
          ttsActive: false,
          ttsEndedAtMs: now - 1100,
        }),
        `expected "${genuine}" not to be suppressed as echo`
      ).toBe(false);
    }
  });

  it('filters background fillers and incomplete noise silently without breaking pending dialogs', () => {
    for (const filler of ['', '...', 'um', 'uh hmm', 'erm', 'a']) {
      expect(isNoiseOrIncompleteUtterance(filler)).toBe(true);
    }
    for (const real of ['yes', 'no', 'stop', 'start delivery', 'park safely', 'left side']) {
      expect(isNoiseOrIncompleteUtterance(real)).toBe(false);
    }

    // Pending context stays unambiguous when rider says confirmation phrases
    expect(
      classifyVoiceCommand('Yes, save it', { pendingDialogKind: 'CONFIRM_CONTRIBUTION' }).type
    ).toBe('CONFIRM_YES');
    expect(
      classifyVoiceCommand('Repeat', { pendingDialogKind: 'CONFIRM_PARKING' }).type
    ).toBe('REPEAT_INSTRUCTION');
    expect(
      classifyVoiceCommand('Cancel', { pendingDialogKind: 'CONFIRM_COMPLETE_DELIVERY' }).type
    ).toBe('CANCEL');
  });

  it('interrupts non-essential assistant speech cleanly with single speakingListener(false) while protecting essential safety cues', async () => {
    const ctrl = new VoicePlaybackController();
    ctrl.unlockAudio();

    const speakingEvents: Array<{ speaking: boolean; text?: string }> = [];
    ctrl.setSpeakingListener((speaking, spokenText) => {
      speakingEvents.push({ speaking, text: spokenText });
    });

    const cancelMock = vi.fn();
    class MockUtterance {
      text: string;
      lang = '';
      rate = 1;
      voice: unknown = null;
      onend: (() => void) | null = null;
      onerror: ((e: { error: string }) => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }

    vi.stubGlobal('SpeechSynthesisUtterance', MockUtterance);
    vi.stubGlobal('window', {
      speechSynthesis: {
        cancel: cancelMock,
        speak: vi.fn(),
        getVoices: () => [{ lang: 'en-US', name: 'Mock English' }],
      },
      SpeechSynthesisUtterance: MockUtterance,
    });

    // 1. Non-essential assistant speech can be interrupted cleanly without double-firing speakingListener(false)
    const nonEssentialPromise = ctrl.playCueNow(
      {
        cueKey: 'assistant:non-essential',
        orderId: 'order-1',
        priority: 90,
        category: 'STOP_ORIENTATION',
        source: 'BASELINE_ROUTING',
        provenance: ['BASELINE_ROUTING'],
        language: 'en',
        spokenText: 'Showing shared landmarks.',
        triggerStartM: 0,
        expiresAtProgressM: 200,
        ttlMs: 10000,
      },
      { essential: false }
    );

    expect(ctrl.isEssentialPlaybackActive()).toBe(false);
    const didInterrupt = ctrl.interruptNonEssential('Stopped by rider');
    expect(didInterrupt).toBe(true);
    expect(cancelMock).toHaveBeenCalledTimes(1);

    const resNonEssential = await nonEssentialPromise;
    expect(resNonEssential.ok).toBe(false);
    expect(resNonEssential.outcome).toBe('CANCELLED');
    expect(speakingEvents.filter((e) => e.speaking === false)).toHaveLength(1);

    // 2. Essential navigation / safety cue is protected from non-essential interruption
    speakingEvents.length = 0;
    let activeUtt: MockUtterance | null = null;
    vi.stubGlobal('window', {
      speechSynthesis: {
        cancel: cancelMock,
        speak: (utt: MockUtterance) => {
          activeUtt = utt;
        },
        getVoices: () => [{ lang: 'en-US', name: 'Mock English' }],
      },
      SpeechSynthesisUtterance: MockUtterance,
    });

    const essentialPromise = ctrl.playCueNow(
      {
        cueKey: 'nav:turn:1',
        orderId: 'order-1',
        priority: 100,
        category: 'IMMINENT_TURN',
        source: 'FUSED',
        provenance: ['BASELINE_ROUTING', 'RIDER_MEMORY'],
        language: 'en',
        spokenText: 'Turn right in 40 metres after Ganesh Medical.',
        triggerStartM: 50,
        expiresAtProgressM: 120,
        ttlMs: 10000,
      },
      { essential: true }
    );

    expect(ctrl.isEssentialPlaybackActive()).toBe(true);
    expect(ctrl.interruptNonEssential('Attempted skip')).toBe(false);

    // Natural finish completes essential speech cleanly
    activeUtt!.onend?.();
    const resEssential = await essentialPromise;
    expect(resEssential.ok).toBe(true);
    expect(resEssential.outcome).toBe('SPOKEN');
    expect(speakingEvents.filter((e) => e.speaking === false)).toHaveLength(1);
  });

  it('renders Stop Speaking controls cleanly when status is SPEAKING without violating React hooks', () => {
    const speakingAssistant = {
      enabled: true,
      status: 'SPEAKING' as const,
      statusLabel: 'Speaking',
      statusDetail: null,
      lastHeard: 'Start delivery',
      interimHeard: '',
      lastReply: 'Starting navigation.',
      pendingDialog: null,
      simulatedCall: null,
      onToggleListening: () => {},
      onStopSpeaking: () => true,
      onSubmitTextCommand: async () => {},
      onRespondConfirmation: async () => {},
      onStartCustomerCall: async () => {},
      onEndCustomerCall: () => {},
    };

    const wpHtml = renderToString(
      React.createElement(VoiceMapWaypoint, {
        assistant: speakingAssistant,
        activeOrder: null,
        safetyState: 'MOVING',
        isGpsPlaying: false,
        canRepeat: false,
        activeCapture: null,
        voiceTrace: null,
        recentPersistedKnowledge: null,
        latestSpoken: null,
        webNavFeedback: null,
        onRepeatInstruction: async () => {},
        onStartOrResume: async () => {},
        onPauseMovement: async () => {},
      })
    );
    expect(wpHtml).toContain('Tap to Interrupt');

    const compHtml = renderToString(
      React.createElement(PersistentVoiceCompanion, {
        assistant: speakingAssistant,
        webNavFeedback: null,
      })
    );
    expect(compHtml).toContain('Tap to interrupt assistant');
  });
});
