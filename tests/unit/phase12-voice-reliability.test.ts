import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  classifyVoiceCandidates,
  classifyVoiceCommand,
  parseConfirmationReply,
} from '@/lib/voice/command-intent';
import { englishPhoneticKey, normalizeCommandText } from '@/lib/voice/command-vocabulary';
import { evaluateBargeInCandidate, normalizeEchoToken } from '@/lib/voice/echo-guard';
import { renderMultilingualGuidance } from '@/lib/voice/guidance-renderer';
import { AUTO_ACOUSTIC_TRAFFIC_ENABLED_BY_DEFAULT } from '@/lib/voice/traffic-noise-engine';
import { HANDS_FREE_BARGE_IN_ENABLED } from '@/lib/voice/use-voice-assistant';
import { VoiceAudioQueue } from '@/lib/voice/audio-queue';
import { VoicePlaybackController } from '@/lib/voice/audio-controller';
import { evaluateVoiceHealthAnomaly } from '@/lib/voice/recovery-watchdog';
import type { OrchestratedCue } from '@/lib/voice/orchestrator/decision-engine';

function makeCue(partial: Partial<OrchestratedCue>): OrchestratedCue {
  return {
    cueKey: partial.cueKey ?? 'cue-1',
    orderId: partial.orderId ?? 'order-1',
    priority: partial.priority ?? 50,
    category: partial.category ?? 'BASELINE_ROUTE_CUE',
    source: partial.source ?? 'BASELINE_ROUTING',
    provenance: ['BASELINE_ROUTING'],
    language: partial.language ?? 'en',
    spokenText: partial.spokenText ?? 'Turn left ahead',
    triggerStartM: partial.triggerStartM ?? 50,
    expiresAtProgressM: partial.expiresAtProgressM ?? 200,
    ttlMs: partial.ttlMs ?? 12000,
  };
}

describe('Phase 12 Voice Assistant Reliability, Fuzzy NLU & Recovery Watchdog', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('recovers from imperfect ASR transcriptions using normalization, word split/join repair & phonetics', () => {
    expect(classifyVoiceCommand('Start the livery', { orderStatus: 'ASSIGNED' }).type).toBe(
      'START_DELIVERY'
    );
    expect(classifyVoiceCommand('Start movie', { orderStatus: 'STOP_ACTIVATED' }).type).toBe(
      'START_MOVING'
    );
    expect(classifyVoiceCommand('Park hear', { orderStatus: 'DESTINATION_ARRIVED' }).type).toBe(
      'PARK_VEHICLE'
    );
    expect(classifyVoiceCommand('Add land mark').type).toBe('START_LANDMARK_CONTRIBUTION');
    expect(classifyVoiceCommand('Traffic clear', { trafficMode: true }).type).toBe(
      'TRAFFIC_CLEAR'
    );
    expect(classifyVoiceCommand('Save hit', { pendingDialogKind: 'CONFIRM_CONTRIBUTION' }).type).toBe(
      'CONFIRM_YES'
    );
    expect(parseConfirmationReply('Yas')).toBe('YES');
  });

  it('keeps Tamil and Hindi native-script inputs free of English phonetic mangling while understanding multilingual commands', () => {
    // Tamil & Hindi tokens must pass through untouched (never mangled into English consonant keys)
    expect(englishPhoneticKey('டெலிவரி')).toBe('டெலிவரி');
    expect(englishPhoneticKey('पार्क')).toBe('पार्क');
    expect(normalizeCommandText('  Start   the   Livery!!  ')).toBe('start the livery');

    expect(classifyVoiceCommand('டெலிவரி தொடங்கு', { orderStatus: 'ASSIGNED' }).type).toBe(
      'START_DELIVERY'
    );
    expect(classifyVoiceCommand('डिलीवरी शुरू करो', { orderStatus: 'ASSIGNED' }).type).toBe(
      'START_DELIVERY'
    );
    expect(classifyVoiceCommand('Delivery aarambam', { orderStatus: 'ASSIGNED' }).type).toBe(
      'START_DELIVERY'
    );
  });

  it('evaluates multiple SpeechRecognition alternatives and picks the clearest context-fit command', () => {
    const res = classifyVoiceCandidates(
      [
        { transcript: 'start the garden', confidence: 0.45 },
        { transcript: 'start delivery', confidence: 0.72 },
      ],
      { orderStatus: 'ASSIGNED' }
    );
    expect(res.chosenTranscript).toBe('start delivery');
    expect(res.confidenceBand).toBe('HIGH');
    expect(res.intent.type).toBe('START_DELIVERY');
    expect(res.alternativesConsidered).toHaveLength(2);
  });

  it('asks for clarification on medium confidence, silently ignores low-confidence noise, and enforces negation & safety guards', () => {
    // Medium confidence: should propose "Did you mean ...?" without auto-executing
    const ambiguous = classifyVoiceCandidates(
      [{ transcript: 'show parked menu', confidence: 0.65 }],
      { orderStatus: 'DESTINATION_ARRIVED' }
    );
    expect(['MEDIUM', 'LOW']).toContain(ambiguous.confidenceBand);
    if (ambiguous.confidenceBand === 'MEDIUM') {
      expect(ambiguous.clarificationQuestion).toMatch(/^Did you mean /i);
    }

    // Low confidence ambient noise: safely unrecognized
    const noise = classifyVoiceCandidates(
      [{ transcript: 'banana umbrella window keyboard', confidence: 0.9 }],
      { orderStatus: 'STOP_ACTIVATED' }
    );
    expect(noise.confidenceBand).toBe('LOW');
    expect(noise.intent.type).toBe('UNRECOGNIZED_COMMAND');

    // Negation blocks command execution even with exact keywords
    expect(classifyVoiceCommand("Don't start delivery").type).toBe('UNRECOGNIZED_COMMAND');
    expect(classifyVoiceCommand('Not parked yet').type).toBe('UNRECOGNIZED_COMMAND');
    expect(classifyVoiceCommand('No, do not save it', { pendingDialogKind: 'CONFIRM_CONTRIBUTION' }).type).not.toBe('CONFIRM_YES');

    // Pending confirmation commands must NEVER fire when idle
    expect(classifyVoiceCommand('Yes').type).toBe('UNRECOGNIZED_COMMAND');
    expect(classifyVoiceCommand('Save hit').type).toBe('UNRECOGNIZED_COMMAND');

    // Safety-critical commands reject blurry low/medium fuzzy guesses unless very crisp
    const blurryComplete = classifyVoiceCandidates(
      [{ transcript: 'compete liver', confidence: 0.5 }],
      { orderStatus: 'STOP_ACTIVATED' }
    );
    expect(blurryComplete.confidenceBand).not.toBe('HIGH');
  });

  it('preserves free-form landmark names & destination visual descriptions cleanly during capture dialogs', () => {
    const landmarkEntry = classifyVoiceCandidates(
      [{ transcript: 'Near Sri Sai Medical opposite to start', confidence: 0.88 }],
      { pendingDialogKind: 'AWAITING_LANDMARK_NAME', orderStatus: 'DESTINATION_ARRIVED' }
    );
    expect(landmarkEntry.intent.type).toBe('UNRECOGNIZED_COMMAND');
    expect(landmarkEntry.rejectionReason).toMatch(/free-form descriptive text/i);

    const visualEntry = classifyVoiceCandidates(
      [{ transcript: 'Yellow three storey house grey gate first floor bell', confidence: 0.91 }],
      { pendingDialogKind: 'AWAITING_ENTRANCE_DESCRIPTION', orderStatus: 'DESTINATION_ARRIVED' }
    );
    expect(visualEntry.intent.type).toBe('UNRECOGNIZED_COMMAND');
    expect(visualEntry.rejectionReason).toMatch(/free-form descriptive text/i);

    // Even when idle, multi-word visual descriptions are not hijacked as fuzzy commands
    const idleVisual = classifyVoiceCandidates(
      [{ transcript: 'Blue gate yellow colour building beside park', confidence: 0.85 }],
      { orderStatus: 'DESTINATION_ARRIVED' }
    );
    expect(idleVisual.intent.type).toBe('UNRECOGNIZED_COMMAND');
  });

  it('recovers VoiceAudioQueue cleanly after a stalled drain and allows immediate subsequent cues', async () => {
    const queue = new VoiceAudioQueue();
    queue.setContext('order-1', 100);
    queue.enqueue([makeCue({ cueKey: 'stuck-cue', expiresAtProgressM: 250 })], 1000);

    // Start a drain that never resolves on its own
    let releaseHungDrain: () => void = () => {};
    const hungPromise = queue.drain(
      {
        play: () =>
          new Promise((resolve) => {
            releaseHungDrain = () => resolve({ ok: true, outcome: 'SPOKEN' });
          }),
      },
      () => 1000
    );

    expect(queue.isPlaying()).toBe(true);
    expect(queue.getPlayingElapsedMs(8000)).toBe(7000);

    // Watchdog unblocks queue without dropping order context
    queue.forceRecoverStuckQueue('Watchdog recovered stalled queue');
    expect(queue.isPlaying()).toBe(false);

    // Even if the zombie promise settles late, drainGeneration prevents overwriting state
    releaseHungDrain();
    await hungPromise;

    // Next cue plays cleanly!
    const played: string[] = [];
    queue.enqueue([makeCue({ cueKey: 'fresh-cue', expiresAtProgressM: 250 })], 9000);
    await queue.drain(
      {
        play: async (cue) => {
          played.push(cue.cueKey);
          return { ok: true, outcome: 'SPOKEN' };
        },
      },
      () => 9000
    );
    expect(played).toEqual(['fresh-cue']);
  });

  it('recovers VoicePlaybackController from stalled browser speech synthesis & cleans up listeners cleanly', async () => {
    vi.useFakeTimers();
    const cancelSpy = vi.fn();
    const speakSpy = vi.fn();

    class MockSpeechSynthesisUtterance {
      text: string;
      lang = 'en-IN';
      voice: unknown = null;
      rate = 1;
      onend: (() => void) | null = null;
      onerror: ((ev: { error?: string }) => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }

    vi.stubGlobal('window', {
      speechSynthesis: {
        speaking: false,
        pending: false,
        getVoices: () => [
          { lang: 'en-IN', name: 'English India', voiceURI: 'en-IN', default: true, localService: true },
        ],
        speak: speakSpy,
        cancel: cancelSpy,
      },
    });
    vi.stubGlobal('SpeechSynthesisUtterance', MockSpeechSynthesisUtterance);

    const controller = new VoicePlaybackController();
    controller.unlockAudio();

    const speakingEvents: boolean[] = [];
    controller.setSpeakingListener((speaking) => speakingEvents.push(speaking));

    // Force /api/voice/tts to fall back cleanly to browser speechSynthesis
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Unavailable', { status: 503 })) as unknown as typeof fetch
    );

    const playPromise = controller.playCueNow(makeCue({ spokenText: 'Turn right in 40 meters' }));

    // Let microtasks run so SpeechSynthesisUtterance.speak is invoked and stalls (never fires onend, speaking=false)
    await vi.advanceTimersByTimeAsync(100);
    expect(speakSpy).toHaveBeenCalledTimes(1);
    expect(controller.isActivelyPlaying()).toBe(true);

    // Advance past 4500ms silent SpeechSynthesis liveness check
    await vi.advanceTimersByTimeAsync(4600);
    const res = await playPromise;

    expect(res.ok).toBe(false);
    expect(res.outcome).toBe('FAILED');
    expect(cancelSpy).toHaveBeenCalled();
    expect(controller.isActivelyPlaying()).toBe(false);
    expect(controller.getLastPlaybackError()).toBeTruthy();
    expect(speakingEvents).toEqual([true, false]);

    vi.useRealTimers();
  });

  it('detects stuck UNDERSTANDING/SPEAKING/queue/IDLE states in watchdog without interrupting active legitimate playback', () => {
    // 1. Active legitimate speech (< 24s with active playback) must NOT be interrupted
    const healthySpeaking = evaluateVoiceHealthAnomaly({
      micEnabled: true,
      unavailable: false,
      processingInFlight: false,
      processingElapsedMs: 0,
      isSpeakingState: true,
      speakingElapsedMs: 3200,
      speakSettlePending: false,
      playbackActivelyPlaying: true,
      playbackElapsedMs: 3200,
      speechSynthesisBusy: true,
      queuePlaying: true,
      queueElapsedMs: 3200,
      recognitionStatus: 'IDLE',
      restartScheduled: false,
    });
    expect(healthySpeaking.recoverPlayback).toBe(false);
    expect(healthySpeaking.recoverProcessingLock).toBe(false);
    expect(healthySpeaking.resumeRecognition).toBe(false);

    // 2. Hung processing lock (>12s while nothing is playing)
    const stuckProcessing = evaluateVoiceHealthAnomaly({
      micEnabled: true,
      unavailable: false,
      processingInFlight: true,
      processingElapsedMs: 13500,
      isSpeakingState: false,
      speakingElapsedMs: 0,
      speakSettlePending: false,
      playbackActivelyPlaying: false,
      playbackElapsedMs: 0,
      speechSynthesisBusy: false,
      queuePlaying: false,
      queueElapsedMs: 0,
      recognitionStatus: 'IDLE',
      restartScheduled: false,
    });
    expect(stuckProcessing.recoverProcessingLock).toBe(true);
    expect(stuckProcessing.resumeRecognition).toBe(true);

    // 3. Stalled isSpeakingState after playback died + silent IDLE mic
    const stuckSpeaking = evaluateVoiceHealthAnomaly({
      micEnabled: true,
      unavailable: false,
      processingInFlight: false,
      processingElapsedMs: 0,
      isSpeakingState: true,
      speakingElapsedMs: 2600,
      speakSettlePending: false,
      playbackActivelyPlaying: false,
      playbackElapsedMs: 0,
      speechSynthesisBusy: false,
      queuePlaying: true,
      queueElapsedMs: 7500,
      recognitionStatus: 'IDLE',
      restartScheduled: false,
    });
    expect(stuckSpeaking.recoverPlayback).toBe(true);
    expect(stuckSpeaking.recoverQueue).toBe(true);
    expect(stuckSpeaking.resumeRecognition).toBe(true);
  });

  it('supports streamlined parking, single-shot landmark/house capture, and undo commands cleanly', () => {
    // Explicit parked statements map directly to CONFIRM_PARKED (accepted without another confirmation prompt)
    expect(classifyVoiceCommand("I'm parked").type).toBe('CONFIRM_PARKED');
    expect(classifyVoiceCommand("I've safely parked").type).toBe('CONFIRM_PARKED');
    expect(classifyVoiceCommand('Park the vehicle').type).toBe('PARK_VEHICLE');

    // Single-shot landmark & house descriptions preserve full details upfront
    const inlineLandmark = classifyVoiceCommand(
      'Add landmark: Ganesh Medical, turn right after it'
    );
    expect(inlineLandmark.type).toBe('START_LANDMARK_CONTRIBUTION');
    if (inlineLandmark.type === 'START_LANDMARK_CONTRIBUTION') {
      expect(inlineLandmark.initialDescription).toContain('Ganesh Medical');
    }

    const inlineHouse = classifyVoiceCommand(
      'Remember that this house is yellow with a black gate near the temple'
    );
    expect(inlineHouse.type).toBe('START_ENTRANCE_CONTRIBUTION');
    if (inlineHouse.type === 'START_ENTRANCE_CONTRIBUTION') {
      expect(inlineHouse.initialDescription).toContain('yellow');
    }

    // Undo commands
    expect(classifyVoiceCommand('Undo last contribution').type).toBe('UNDO_LAST_CONTRIBUTION');
    expect(classifyVoiceCommand('Undo save').type).toBe('UNDO_LAST_CONTRIBUTION');
    expect(classifyVoiceCommand('Remove last landmark').type).toBe('UNDO_LAST_CONTRIBUTION');
  });

  it('protects active conversational playback from non-essential interruption and settles superseded calls cleanly', async () => {
    vi.useFakeTimers();

    class MockSpeechSynthesisUtterance {
      text: string;
      lang = 'en-IN';
      voice: unknown = null;
      rate = 1;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: ((ev: { error?: string }) => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }

    const utterances: MockSpeechSynthesisUtterance[] = [];
    vi.stubGlobal('window', {
      speechSynthesis: {
        speaking: true,
        pending: false,
        getVoices: () => [
          { lang: 'en-IN', name: 'English India', voiceURI: 'en-IN', default: true, localService: true },
        ],
        speak: (utt: MockSpeechSynthesisUtterance) => {
          utterances.push(utt);
        },
        cancel: vi.fn(),
      },
    });
    vi.stubGlobal('SpeechSynthesisUtterance', MockSpeechSynthesisUtterance);

    const controller = new VoicePlaybackController();
    controller.unlockAudio();

    // Start protected conversational playback
    const p1 = controller.playCueNow(makeCue({ spokenText: 'Turn right in 40 metres after Ganesh Medical' }), {
      conversational: true,
      essential: false,
    });
    await vi.advanceTimersByTimeAsync(20);
    expect(controller.isConversationalActive()).toBe(true);

    // Trigger onstart (legitimate long speech stays active past 4500ms without aborting!)
    utterances[0]?.onstart?.();
    await vi.advanceTimersByTimeAsync(5000);
    expect(controller.isConversationalActive()).toBe(true);

    // Non-essential interruption must NOT abort active conversation
    expect(controller.interruptNonEssential('Routine nav telemetry')).toBe(false);
    expect(controller.isConversationalActive()).toBe(true);

    // If a brand new response supersedes p1 directly, p1 MUST settle cleanly as CANCELLED (never hang forever!)
    const p2 = controller.playCueNow(makeCue({ spokenText: 'Landmark saved.' }), {
      conversational: true,
      essential: false,
    });
    const res1 = await p1;
    expect(res1.outcome).toBe('CANCELLED');

    utterances[1]?.onend?.();
    const res2 = await p2;
    expect(res2.ok).toBe(true);
    expect(res2.outcome).toBe('SPOKEN');
    expect(controller.isConversationalActive()).toBe(false);

    vi.useRealTimers();
  });

  it('enforces safe hands-free barge-in against self-echo and ambient noise while cancelling playback on genuine rider commands', () => {
    const activeTts = 'Continue straight along 12th Main Road for 120 metres';
    const now = 10000;

    // 1. Rider interrupts navigation speech with crisp command ("Traffic.", "Repeat.")
    const trafficBarge = evaluateBargeInCandidate({
      transcript: 'Traffic.',
      isFinal: true,
      confidence: 0.88,
      recentSpoken: [{ norm: normalizeEchoToken(activeTts), at: now - 500 }],
      activeSpokenText: activeTts,
      nowMs: now,
      ttsStartedAtMs: now - 1200,
      isHighConfidenceCommand: true,
      isDirectConfirmOrControl: true,
    });
    expect(trafficBarge.allow).toBe(true);

    // 2. Early rider "Yes" during active confirmation prompt
    const earlyConfirmPrompt = 'Navigation paused. Confirm once safely parked?';
    const yesBarge = evaluateBargeInCandidate({
      transcript: 'Yes',
      isFinal: false,
      recentSpoken: [{ norm: normalizeEchoToken(earlyConfirmPrompt), at: now - 200 }],
      activeSpokenText: earlyConfirmPrompt,
      nowMs: now,
      ttsStartedAtMs: now - 600,
      pendingDialogKind: 'CONFIRM_PARKING',
      isHighConfidenceCommand: true,
      isDirectConfirmOrControl: true,
    });
    expect(yesBarge.allow).toBe(true);

    // 3. Assistant hearing its own speaker leakage MUST NEVER barge in on itself
    const selfEcho = evaluateBargeInCandidate({
      transcript: 'straight along 12th Main Road',
      isFinal: true,
      confidence: 0.85,
      recentSpoken: [{ norm: normalizeEchoToken(activeTts), at: now - 300 }],
      activeSpokenText: activeTts,
      nowMs: now,
      ttsStartedAtMs: now - 1000,
      isHighConfidenceCommand: false,
      isDirectConfirmOrControl: false,
    });
    expect(selfEcho.allow).toBe(false);

    // 4. Background filler / random ambient chatter MUST NOT interrupt assistant speech
    const bgNoise = evaluateBargeInCandidate({
      transcript: 'um yeah whatever outside noise',
      isFinal: false,
      recentSpoken: [{ norm: normalizeEchoToken(activeTts), at: now - 300 }],
      activeSpokenText: activeTts,
      nowMs: now,
      ttsStartedAtMs: now - 1000,
      isHighConfidenceCommand: false,
      isDirectConfirmOrControl: false,
    });
    expect(bgNoise.allow).toBe(false);
  });

  it('cancels queued and active speech cleanly on cancelAllForBargeIn without erasing queue history', async () => {
    const queue = new VoiceAudioQueue();
    queue.setContext('order-1', 100);
    queue.enqueue(
      [makeCue({ cueKey: 'already-spoken', expiresAtProgressM: 250 })],
      1000
    );
    await queue.drain({
      play: async () => ({ ok: true, outcome: 'SPOKEN' }),
    });

    const controller = new VoicePlaybackController();
    controller.queue.setContext('order-1', 100);
    controller.queue.enqueue([makeCue({ cueKey: 'queued-chatter', expiresAtProgressM: 250 })], 2000);
    const hadAudioToCancel = controller.cancelAllForBargeIn('Rider interrupted');
    expect(hadAudioToCancel).toBe(true);
    expect(controller.queue.getPending()).toHaveLength(0);
    expect(controller.getLastCancellationReason()).toBe('Rider interrupted');
    expect(queue.getHistory().some((h) => h.cue.cueKey === 'already-spoken')).toBe(true);
  });

  it('recognizes fast local multilingual confirmations, manual traffic commands, default-disabled acoustic flag, and named landmark conflicts', () => {
    // Fast local confirmations across EN, TA, HI
    for (const yesExpr of ['Yes', 'Yeah', 'Yep', 'Okay', 'Correct', 'Sure', 'ஆமா', 'ஆம்', 'சரி', 'हाँ', 'ठीक है', 'सही है', 'Yas']) {
      expect(parseConfirmationReply(yesExpr), `YES: ${yesExpr}`).toBe('YES');
    }
    for (const noExpr of ['No', 'Nope', 'இல்லை', 'नहीं']) {
      expect(parseConfirmationReply(noExpr), `NO: ${noExpr}`).toBe('NO');
    }

    // Automatic acoustic detection disabled by default; manual voice traffic controls intact
    expect(AUTO_ACOUSTIC_TRAFFIC_ENABLED_BY_DEFAULT).toBe(false);
    expect(classifyVoiceCommand("There's traffic").type).toBe('TRAFFIC_STOP');
    expect(classifyVoiceCommand('Traffic is clear').type).toBe('TRAFFIC_CLEAR');
    expect(classifyVoiceCommand('Resume navigation').type).toBe('RESUME_NAVIGATION');
    expect(classifyVoiceCommand('Continue moving').type).toBe('RESUME_NAVIGATION');

    // Named conflicting landmark warnings in EN, TA, HI
    const enConflict = renderMultilingualGuidance({
      kind: 'CONFLICT_CAUTION',
      lang: 'en',
      landmarkName: 'Ganesh Medical',
    });
    expect(enConflict).toBe('Conflicting landmark: Ganesh Medical. Please check visually.');

    const taConflict = renderMultilingualGuidance({
      kind: 'CONFLICT_CAUTION',
      lang: 'ta',
      landmarkName: 'Ganesh Medical',
    });
    expect(taConflict).toContain('Ganesh Medical');

    const hiConflict = renderMultilingualGuidance({
      kind: 'CONFLICT_CAUTION',
      lang: 'hi',
      landmarkName: 'Lotus Residency entrance',
    });
    expect(hiConflict).toContain('Lotus Residency entrance');
  });

  it('keeps hands-free mic-during-TTS disabled to protect automatic navigation cues across all route stages', async () => {
    expect(HANDS_FREE_BARGE_IN_ENABLED).toBe(false);

    // Every automatic navigation cue priority drains in order without dropping turn, landmark, or arrival cues
    const queue = new VoiceAudioQueue();
    queue.setContext('order-1', 0);

    const allNavCues: OrchestratedCue[] = [
      makeCue({ cueKey: 'start-orient', category: 'STOP_ORIENTATION', priority: 30, expiresAtProgressM: 25 }),
      makeCue({ cueKey: 'straight-1', category: 'CONTINUE_STRAIGHT', priority: 45, expiresAtProgressM: 40 }),
      makeCue({ cueKey: 'turn-1', category: 'BASELINE_ROUTE_CUE', priority: 50, expiresAtProgressM: 180 }),
      makeCue({ cueKey: 'lm-1', category: 'LANDMARK_PASS', priority: 60, expiresAtProgressM: 150 }),
      makeCue({ cueKey: 'final-1', category: 'FINAL_APPROACH_ENTRANCE', priority: 80, expiresAtProgressM: 350 }),
      makeCue({ cueKey: 'conflict-1', category: 'CONFLICT_CAUTION', priority: 100, expiresAtProgressM: 200 }),
      makeCue({ cueKey: 'arrived-1', category: 'DESTINATION_ARRIVED', priority: 40, expiresAtProgressM: 400 }),
    ];

    queue.enqueue(allNavCues, 1000);
    const playedKeys: string[] = [];
    await queue.drain({
      getLiveProgressM: () => 5,
      play: async (cue) => {
        playedKeys.push(cue.cueKey);
        return { ok: true, outcome: 'SPOKEN' };
      },
    }, () => 1000);

    // Must play every single navigation category without starving low-priority start/straight/arrival cues
    expect(playedKeys).toEqual([
      'conflict-1',
      'final-1',
      'lm-1',
      'turn-1',
      'straight-1',
      'arrived-1',
      'start-orient',
    ]);
  });
});
