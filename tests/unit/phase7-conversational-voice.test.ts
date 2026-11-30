import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatVisualDetailTags } from '@/components/map/geojson-helpers';
import { VoicePlaybackController } from '@/lib/voice/audio-controller';
import {
  classifyVoiceCommand,
  parseConfirmationReply,
  summarizeObservationsForVoice,
} from '@/lib/voice/command-intent';
import { renderMultilingualGuidance } from '@/lib/voice/guidance-renderer';
import {
  applyDestinationAttributeCorrection,
  extractBuildingVisualAttributes,
  interpretDeterministic,
} from '@/lib/voice/nlu/deterministic-nlu';
import { BuildingEntranceObsSchema } from '@/lib/voice/semantic-contract';

describe('Phase 7 Conversational Voice NLU, Confirmations & Destination Visual Intelligence', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('recognizes semantic intent regardless of word order, synonyms, fillers, polite requests & minor STT typos', () => {
    const startCommands = [
      'Start delivery',
      'Delivery start',
      'Delivery begin please',
      'Begin the delivery',
      'Could you please start the journey',
      'Um start delivry now',
      'Shuru karo delivery',
      'Delivery aarambikkalam',
    ];
    for (const phrase of startCommands) {
      expect(classifyVoiceCommand(phrase).type, `expected START_DELIVERY for "${phrase}"`).toBe(
        'START_DELIVERY'
      );
    }

    const moveCommands = [
      'Start moving',
      "Let's go",
      'Move',
      'Carry on',
      'Continue driving please',
      'Resume navigation',
      'Go ahead',
      'Vandi edunga',
      'Chalte hain',
    ];
    for (const phrase of moveCommands) {
      expect(
        ['RESUME_NAVIGATION', 'START_MOVING'],
        `expected movement intent for "${phrase}"`
      ).toContain(classifyVoiceCommand(phrase).type);
    }

    const pauseCommands = ['Stop', 'Wait a moment', 'Hold on please', 'Pause navigation', 'Ruko'];
    for (const phrase of pauseCommands) {
      expect(classifyVoiceCommand(phrase).type, `expected PAUSE_NAVIGATION for "${phrase}"`).toBe(
        'PAUSE_NAVIGATION'
      );
    }

    const repeatCommands = [
      'Repeat',
      'Say that again',
      'What did you say',
      'Pardon',
      'Reppeat instruction',
      'Dobara bolo',
      'Thirumba sollunga',
    ];
    for (const phrase of repeatCommands) {
      expect(classifyVoiceCommand(phrase).type, `expected REPEAT_INSTRUCTION for "${phrase}"`).toBe(
        'REPEAT_INSTRUCTION'
      );
    }

    const rememberDestinationPhrases = [
      'Remember this house',
      'Save how the house looks',
      'Note down the building description',
      'Ghar yaad rakhna',
    ];
    for (const phrase of rememberDestinationPhrases) {
      expect(
        classifyVoiceCommand(phrase).type,
        `expected START_ENTRANCE_CONTRIBUTION for "${phrase}"`
      ).toBe('START_ENTRANCE_CONTRIBUTION');
    }
    expect(classifyVoiceCommand('Remember this place').type).toBe('START_LANDMARK_CONTRIBUTION');

    const directVisualWithRemember = classifyVoiceCommand(
      'Remember that this house is yellow with a black gate near the temple'
    );
    expect(directVisualWithRemember.type).toBe('START_ENTRANCE_CONTRIBUTION');
    if (directVisualWithRemember.type === 'START_ENTRANCE_CONTRIBUTION') {
      expect(directVisualWithRemember.initialDescription).toContain('yellow');
      expect(directVisualWithRemember.initialDescription).toContain('black gate');
    }
  });

  it('rejects negated or unrelated commands so false positives do not fire', () => {
    expect(classifyVoiceCommand("Don't start delivery yet").type).not.toBe('START_DELIVERY');
    expect(classifyVoiceCommand('Do not park here').type).not.toBe('PARK');
    expect(classifyVoiceCommand('Never resume').type).not.toBe('RESUME_NAVIGATION');
    expect(classifyVoiceCommand('The customer called to ask about billing').type).toBe(
      'UNRECOGNIZED_COMMAND'
    );

    // Idle "Yes" / "Okay" must NEVER accidentally trigger authorization when no dialog is pending
    expect(classifyVoiceCommand('Yes').type).toBe('UNRECOGNIZED_COMMAND');
    expect(classifyVoiceCommand('Okay', { pendingDialogKind: null }).type).toBe(
      'UNRECOGNIZED_COMMAND'
    );
  });

  it('handles context-aware YES/NO confirmations cleanly across EN, TA, HI, Tanglish & Hinglish with strict negation priority', () => {
    const yesInputs = [
      'Yes',
      'Yeah save it',
      'Yes please go ahead',
      'Yes confirm',
      'Haan ji',
      'Theek hai',
      'Seri',
      'Aama',
      'Okay save',
    ];
    for (const phrase of yesInputs) {
      expect(parseConfirmationReply(phrase), `expected YES for "${phrase}"`).toBe('YES');
      expect(classifyVoiceCommand(phrase, { pendingDialogKind: 'CONFIRM_CONTRIBUTION' }).type).toBe(
        'CONFIRM_YES'
      );
    }

    const noInputs = [
      'No',
      "No don't save it",
      'Nope',
      'Not yet',
      'Cancel',
      'Wrong',
      'That is incorrect',
      'Nahi',
      'Illa',
      'Vendam',
    ];
    for (const phrase of noInputs) {
      expect(parseConfirmationReply(phrase), `expected NO for "${phrase}"`).toBe('NO');
      expect(
        ['CONFIRM_NO', 'CANCEL'],
        `expected decline/cancel intent for "${phrase}"`
      ).toContain(classifyVoiceCommand(phrase, { pendingDialogKind: 'CONFIRM_PARKING' }).type);
    }

    const corr = classifyVoiceCommand('Actually, the gate is brown, not black', {
      pendingDialogKind: 'CONFIRM_CONTRIBUTION',
    });
    expect(corr.type).toBe('CORRECTION_REQUEST');
    if (corr.type === 'CORRECTION_REQUEST') {
      expect(corr.attributeHint).toBe('GATE_COLOUR');
      expect(corr.newValue).toContain('brown');
    }
  });

  it('extracts structured destination visual details cleanly and supports incremental attribute corrections', () => {
    const spoken =
      'This is a yellow two-storey house near the temple. It has a black gate and a red nameboard. The entrance is on the left side of the road.';
    const visual = extractBuildingVisualAttributes(spoken);
    expect(visual.houseColour).toBe('yellow');
    expect(visual.gateColour).toBe('black');
    expect(visual.buildingType).toBe('house');
    expect(visual.floorsCount).toBe(2);
    expect(visual.nearbyLandmark?.toLowerCase()).toContain('temple');
    expect(visual.landmarkRelation).toBe('NEAR');
    expect(visual.entranceSide).toBe('LEFT');
    expect(visual.otherFeatures.some((f) => /red nameboard/i.test(f))).toBe(true);

    // Deterministic NLU merges multi-sentence house visual description without emitting fake landmark obs
    const interpreted = interpretDeterministic(spoken);
    expect(interpreted.observations).toHaveLength(1);
    const obs = interpreted.observations[0];
    expect(obs.kind).toBe('BUILDING_ENTRANCE');
    if (obs.kind === 'BUILDING_ENTRANCE') {
      expect(obs.houseColour).toBe('yellow');
      expect(obs.gateColour).toBe('black');
      expect(obs.floorsCount).toBe(2);
      expect(obs.entranceSide).toBe('LEFT');
      expect(obs.nearbyLandmark?.toLowerCase()).toContain('temple');
      expect(() => BuildingEntranceObsSchema.parse(obs)).not.toThrow();
    }

    // Correction replaces black gate with brown gate while retaining house colour, floors, landmark & side
    const correctedDraft = applyDestinationAttributeCorrection(
      spoken,
      'Actually, the gate is brown, not black'
    );
    const correctedVisual = extractBuildingVisualAttributes(correctedDraft);
    expect(correctedVisual.gateColour).toBe('brown');
    expect(correctedVisual.houseColour).toBe('yellow');
    expect(correctedVisual.floorsCount).toBe(2);
    expect(correctedVisual.entranceSide).toBe('LEFT');

    const summary = summarizeObservationsForVoice(interpreted.observations);
    expect(summary.hasPersistableContent).toBe(true);
    expect(summary.summary).toContain('yellow');
    expect(summary.summary).toContain('black gate');

    const pills = formatVisualDetailTags({
      houseColour: visual.houseColour,
      gateColour: visual.gateColour,
      buildingType: visual.buildingType,
      floorsCount: visual.floorsCount,
      nearbyLandmark: visual.nearbyLandmark,
      otherFeatures: visual.otherFeatures,
    });
    expect(pills.length).toBeGreaterThanOrEqual(4);
  });

  it('renders concise multilingual destination guidance for future riders across all 5 languages including unverified notice', () => {
    for (const lang of ['en', 'ta', 'hi', 'tanglish', 'hinglish'] as const) {
      const msg = renderMultilingualGuidance({
        kind: 'FINAL_APPROACH_ENTRANCE',
        lang,
        visualDetails: {
          houseColour: 'yellow',
          gateColour: 'black',
          buildingType: 'house',
          floorsCount: 2,
          nearbyLandmark: 'temple',
          landmarkRelation: 'NEAR',
          side: 'LEFT',
          otherFeatures: ['red nameboard'],
          unverified: true,
        },
      });
      expect(msg.toLowerCase()).toContain('yellow');
      expect(msg.toLowerCase()).toContain('black gate');
      expect(msg.toLowerCase()).toContain('temple');
      expect(msg.length).toBeGreaterThan(25);
    }
  });

  it('keeps VoicePlaybackController speaking state clean with strong utterance retention & cancellation cleanup', async () => {
    const ctrl = new VoicePlaybackController();
    const states: boolean[] = [];
    ctrl.setSpeakingListener((speaking) => states.push(speaking));
    ctrl.unlockAudio();

    const listeners: { onend?: () => void } = {};
    const speakMock = vi.fn((utt: { onend?: () => void }) => {
      listeners.onend = utt.onend ?? undefined;
      queueMicrotask(() => {
        utt.onend?.();
      });
    });

    class MockUtterance {
      text: string;
      lang = '';
      rate = 1;
      voice: unknown = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }

    vi.stubGlobal('SpeechSynthesisUtterance', MockUtterance);
    vi.stubGlobal('window', {
      speechSynthesis: {
        cancel: vi.fn(),
        speak: speakMock,
        getVoices: () => [{ lang: 'en-US', name: 'Mock English' }],
      },
      SpeechSynthesisUtterance: MockUtterance,
    });

    const res = await ctrl.playCueNow({
      cueKey: 'test:confirm',
      orderId: 'order-1',
      priority: 90,
      category: 'BASELINE_ROUTE_CUE',
      source: 'BASELINE_ROUTING',
      provenance: ['BASELINE_ROUTING'],
      language: 'en',
      spokenText: 'Should I save this destination?',
      triggerStartM: 0,
      expiresAtProgressM: 200,
      ttlMs: 10000,
    });
    expect(res.ok).toBe(true);
    expect(speakMock).toHaveBeenCalledTimes(1);
    expect(states[0]).toBe(true);
    expect(states[states.length - 1]).toBe(false);
    expect((ctrl as unknown as { activeUtterance: unknown }).activeUtterance).toBeNull();
  });
});
