import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToString } from 'react-dom/server';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  SharedMemoryInspector,
  type MemoryInspectData,
} from '@/components/inspector/SharedMemoryInspector';
import { SharedLandmarksWaypoint } from '@/components/knowledge/SharedLandmarksWaypoint';
import { DeliveryPhoneLensMap } from '@/components/landing/DeliveryPhoneLensMap';
import {
  RiderModeCockpit,
  type RiderVoiceAssistantUiProps,
} from '@/components/rider/RiderModeCockpit';
import { PersistentVoiceCompanion } from '@/components/voice/PersistentVoiceCompanion';
import { VoiceMapWaypoint } from '@/components/voice/VoiceMapWaypoint';
import type { OrderRecord } from '@/lib/delivery/lifecycle';

const HOOK_NAME_RE = /^use[A-Z]/;

function walkSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkSourceFiles(full));
    } else if (full.endsWith('.ts') || full.endsWith('.tsx')) {
      out.push(full);
    }
  }
  return out;
}

function containsDirectReturn(node: ts.Node): boolean {
  let found = false;
  function walk(n: ts.Node) {
    if (found || ts.isFunctionLike(n)) return;
    if (ts.isReturnStatement(n)) {
      found = true;
      return;
    }
    ts.forEachChild(n, walk);
  }
  walk(node);
  return found;
}

function findHookViolationsInSrc(srcRoot: string): string[] {
  const violations: string[] = [];

  for (const file of walkSourceFiles(srcRoot)) {
    const rel = path.relative(process.cwd(), file);
    const src = fs.readFileSync(file, 'utf8');
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true);

    const checkBlock = (rootFn: ts.SignatureDeclaration) => {
      const visit = (n: ts.Node, cDepth: number, fDepth: number, afterRet: boolean) => {
        if (ts.isFunctionLike(n)) {
          const isMemoOrForwardRef =
            ts.isCallExpression(n.parent) &&
            ts.isIdentifier(n.parent.expression) &&
            (n.parent.expression.text === 'memo' || n.parent.expression.text === 'forwardRef');
          if (isMemoOrForwardRef && fDepth === 1) {
            checkFunctionBody(n, 1);
          } else {
            checkFunctionBody(n, fDepth + 1);
          }
          return;
        }
        if (ts.isCallExpression(n)) {
          const expr = n.expression;
          let name: string | null = null;
          if (ts.isIdentifier(expr)) name = expr.text;
          else if (ts.isPropertyAccessExpression(expr)) name = expr.name.text;
          if (name && HOOK_NAME_RE.test(name)) {
            if (fDepth > 1 || cDepth > 0 || afterRet) {
              const pos = sf.getLineAndCharacterOfPosition(n.getStart());
              violations.push(
                `${rel}:${pos.line + 1}: ${name} (nestedFn=${fDepth > 1}, conditionalOrLoop=${cDepth > 0}, afterEarlyReturn=${afterRet})`
              );
            }
          }
        }
        if (
          ts.isIfStatement(n) ||
          ts.isConditionalExpression(n) ||
          ts.isForStatement(n) ||
          ts.isForInStatement(n) ||
          ts.isForOfStatement(n) ||
          ts.isWhileStatement(n) ||
          ts.isDoStatement(n) ||
          ts.isSwitchStatement(n) ||
          ts.isTryStatement(n)
        ) {
          ts.forEachChild(n, (ch) => visit(ch, cDepth + 1, fDepth, afterRet));
          return;
        }
        if (
          ts.isBinaryExpression(n) &&
          (n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
            n.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
            n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
        ) {
          visit(n.left, cDepth, fDepth, afterRet);
          visit(n.right, cDepth + 1, fDepth, afterRet);
          return;
        }
        ts.forEachChild(n, (ch) => visit(ch, cDepth, fDepth, afterRet));
      };

      const checkFunctionBody = (fn: ts.SignatureDeclaration, fDepth: number) => {
        const body = (fn as ts.FunctionLikeDeclaration).body;
        if (!body) return;
        if (fDepth === 1 && ts.isBlock(body)) {
          let afterRet = false;
          for (const stmt of body.statements) {
            visit(stmt, 0, 1, afterRet);
            if (containsDirectReturn(stmt)) {
              afterRet = true;
            }
          }
        } else {
          visit(body, 0, fDepth, false);
        }
      };

      checkFunctionBody(rootFn, 1);
    };

    const walkTop = (n: ts.Node) => {
      if (
        (ts.isFunctionDeclaration(n) ||
          ts.isFunctionExpression(n) ||
          ts.isArrowFunction(n)) &&
        (!n.parent ||
          ts.isSourceFile(n.parent) ||
          ts.isVariableDeclaration(n.parent) ||
          ts.isExportAssignment(n.parent) ||
          (ts.isCallExpression(n.parent) &&
            ts.isIdentifier(n.parent.expression) &&
            (n.parent.expression.text === 'memo' || n.parent.expression.text === 'forwardRef')))
      ) {
        checkBlock(n);
        return;
      }
      ts.forEachChild(n, walkTop);
    };

    walkTop(sf);
  }

  return violations;
}

function makeStubAssistant(overrides?: Partial<RiderVoiceAssistantUiProps>): RiderVoiceAssistantUiProps {
  return {
    enabled: false,
    status: 'PAUSED',
    statusLabel: 'Paused',
    statusDetail: null,
    lastHeard: null,
    interimHeard: '',
    lastReply: null,
    pendingDialog: null,
    simulatedCall: null,
    ambientMonitorActive: false,
    onToggleListening: () => {},
    onSubmitTextCommand: async () => {},
    onRespondConfirmation: async () => {},
    onStartCustomerCall: async () => {},
    onEndCustomerCall: () => {},
    ...overrides,
  };
}

function makeOrder(status: OrderRecord['status']): OrderRecord {
  return {
    id: '33333333-3333-4333-8333-333333330001',
    partnerId: 'partner-a',
    externalOrderId: 'ORD-A1',
    platformName: 'swiggy',
    queuePosition: 1,
    status,
    rawAddressText: 'Flat 3B, #42 10th Main Road, HAL 2nd Stage, Indiranagar',
    rawUnitText: 'Flat 3B',
    pickupName: '9th Main Hub',
    pickupCoords: { lat: 12.972019, lng: 77.641239 },
    customerPinCoords: { lat: 12.971664, lng: 77.64402 },
    resolvedAddressId: 'addr-1',
    resolvedUnitId: 'unit-1',
    resolutionConfidence: 0.96,
    resolutionBand: 'AUTO_HIGH',
    resolutionExplanation: null,
    preloadedMemory: null,
    lastProgressM: 0,
    route: {
      providerName: 'DemoRoadNetworkRoutingProvider',
      isDemoProvider: true,
      originNodeId: 'NODE_1',
      destinationSegmentId: 'SEG_10TH',
      destinationNodeId: 'NODE_2',
      originSnapDistanceM: 0,
      destinationSnapDistanceM: 4,
      totalLengthM: 320,
      steps: [
        {
          segmentId: 'SEG_9TH',
          roadName: '9th Main Road',
          fromNodeId: 'NODE_1',
          toNodeId: 'NODE_2',
          traversalDirection: 'forward',
          bearingDeg: 88.5,
          lengthM: 320,
          startProgressM: 0,
          endProgressM: 320,
          coordinates: [
            [77.641239, 12.972019],
            [77.64402, 12.971664],
          ],
        },
      ],
      polyline: [
        [77.641239, 12.972019],
        [77.64402, 12.971664],
      ],
    },
  };
}

describe('Phase 8 React Rules of Hooks & Null-to-Populated Render Transition Regression Suite', () => {
  it('enforces React Rules of Hooks across every .ts/.tsx file under src/ (no hooks in .map, conditionals, loops, or after early returns)', () => {
    const violations = findHookViolationsInSrc(path.resolve(process.cwd(), 'src'));
    expect(violations).toEqual([]);
  });

  it('renders RiderModeCockpit safely across null -> populated activeOrder and all lifecycle status transitions', () => {
    const emptyHtml = renderToString(
      React.createElement(RiderModeCockpit, {
        partnerName: 'Arjun',
        partnerLang: 'en',
        safetyState: 'MOVING',
        activeOrder: null,
        partnerOrders: [],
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
        assistant: makeStubAssistant(),
        onChangePartnerLanguage: async () => {},
        onSelectActiveOrder: () => {},
        onTriggerLifecycle: async () => ({ ok: true }),
        onOpenVoiceCapture: async () => {},
        onRepeatInstruction: async () => {},
        onQuickValidateMemory: async () => {},
      })
    );
    expect(emptyHtml).toContain('Ready to start delivery');

    for (const status of ['ASSIGNED', 'STOP_ACTIVATED', 'DESTINATION_ARRIVED', 'DELIVERY_COMPLETED'] as const) {
      const ord = makeOrder(status);
      const html = renderToString(
        React.createElement(RiderModeCockpit, {
          partnerName: 'Arjun',
          partnerLang: 'en',
          safetyState: status === 'DESTINATION_ARRIVED' ? 'SAFELY_PARKED' : 'MOVING',
          activeOrder: ord,
          partnerOrders: [ord],
          routePosition: {
            progressM: 120,
            remainingRouteM: 200,
            totalLengthM: 320,
            segmentId: 'SEG_9TH',
            roadName: '9th Main Road',
            traversalDirection: 'forward',
            lat: 12.972,
            lng: 77.642,
            bearingDeg: 88.5,
            completed: false,
            upcomingTurn: null,
          },
          lastTick: null,
          mapContext: {
            network: null,
            pickup: { lat: ord.pickupCoords.lat, lng: ord.pickupCoords.lng, label: ord.pickupName },
            customerPin: { lat: ord.customerPinCoords.lat, lng: ord.customerPinCoords.lng, label: 'Customer Pin' },
            observedEntrance: {
              lat: 12.97168,
              lng: 77.64405,
              description: 'Yellow two-storey house with black gate',
              reliabilityLabel: 'Single Rider Observation',
              conflictWarning: false,
              unitNotes: [],
              visualDetails: {
                houseColour: 'yellow',
                gateColour: 'black',
                floorsCount: 2,
              },
            },
            pinToEntranceDisplacementM: 4,
            landmarks: [
              {
                landmarkId: 'lm-1',
                name: 'Ganesh Medical',
                category: 'PHARMACY',
                lat: 12.97205,
                lng: 77.64277,
                reliabilityState: 'VERIFIED',
                reliabilityLabel: 'Verified',
                conflictWarning: false,
              },
            ],
            maneuverMarkers: [],
          },
          mapStyleUrl: 'https://tiles.openfreemap.org/styles/liberty',
          forceOfflineGeoJson: false,
          onMapEngineStatus: () => {},
          audioUnlocked: true,
          onUnlockAudio: () => {},
          latestSpoken: null,
          assistant: makeStubAssistant({
            enabled: true,
            status: 'WAITING_CONFIRMATION',
            pendingDialog: {
              kind: 'CONFIRM_CONTRIBUTION',
              contributionMode: 'ENTRANCE',
              rawTranscript: 'Yellow house',
              sourceType: 'WISPR_FLOW_DICTATION',
              interpretation: {
                rawTranscript: 'Yellow house',
                detectedLanguage: 'en',
                nluProvider: 'deterministic',
                fallbackUsed: false,
                fallbackReason: null,
                confidence: 0.9,
                observations: [],
              },
              capture: {
                captureId: 'cap-1',
                matchedSegmentId: 'SEG_9TH',
                routeProgressM: 120,
                captureAccuracyM: 5,
                poorGpsAccuracyWarning: false,
                expiresAt: new Date(Date.now() + 60000).toISOString(),
              },
              summaryPrompt: 'Should I save this yellow house?',
              contextKey: 'partner-a:ord-1',
              contextEpoch: 1,
            },
          }),
          onChangePartnerLanguage: async () => {},
          onSelectActiveOrder: () => {},
          onTriggerLifecycle: async () => ({ ok: true }),
          onOpenVoiceCapture: async () => {},
          onRepeatInstruction: async () => {},
          onQuickValidateMemory: async () => {},
        })
      );
      expect(html).toContain('ORD-A1');
      expect(html).toContain('Yellow two-storey house with black gate');
      expect(html).toContain('yellow 2-storey');
    }
  });

  it('renders SharedMemoryInspector, SharedLandmarksWaypoint, VoiceMapWaypoint, DeliveryPhoneLensMap & PersistentVoiceCompanion cleanly across empty and populated states', () => {
    const nullInspectorHtml = renderToString(
      React.createElement(SharedMemoryInspector, {
        data: null,
        activePartnerId: 'partner-a',
        onValidateMemory: async () => {},
      })
    );
    expect(nullInspectorHtml).toContain('Loading shared memory state');

    const populatedData: MemoryInspectData = {
      physicalAddresses: [],
      voiceContributions: [
        {
          id: 'vc-1',
          raw_transcript: 'Yellow house with black gate',
          source_type: 'WISPR_FLOW_DICTATION',
          contributor_language: 'en',
          nlu_provider: 'deterministic',
          fallback_used: false,
          fallback_reason: null,
          lisr_payload: null,
          capture_accuracy_m: 5,
          incoming_segment_id: 'SEG_9TH',
          outgoing_segment_id: null,
          lat: 12.972,
          lng: 77.642,
          contributor_partner_id: 'partner-a',
          contributor_name: 'Arjun',
          source_order_id: 'ord-1',
          captured_at: new Date().toISOString(),
        },
      ],
      landmarks: [
        {
          id: 'lm-1',
          source_contribution_id: 'vc-1',
          canonical_name: 'Ganesh Medical',
          landmark_category: 'PHARMACY',
          status: 'VERIFIED',
          verification_count: 2,
          unresolved_reason: null,
          anchor_lat: 12.97205,
          anchor_lng: 77.64277,
        },
      ],
      routeInstructions: [],
      destinationObservations: [
        {
          id: 'do-1',
          voice_contribution_id: 'vc-1',
          physical_address_id: 'addr-1',
          unit_id: null,
          observation_scope: 'ENTRANCE',
          semantic_payload: {
            houseColour: 'yellow',
            gateColour: 'black',
            accessNote: 'Yellow house with black gate',
          },
          raw_transcript: 'Yellow house with black gate',
          contributor_language: 'en',
          reliability_state: 'SINGLE_OBSERVATION',
          contributor_partner_id: 'partner-a',
          lat: 12.97168,
          lng: 77.64405,
          captured_at: new Date().toISOString(),
        },
      ],
      memoryValidations: [],
      retrievalAudit: {
        orderId: 'ord-2',
        externalOrderId: 'ORD-A2',
        partnerId: 'partner-b',
        routeAudit: [],
        destinationAudit: [
          {
            observationId: 'do-1',
            physicalAddressId: 'addr-1',
            observationScope: 'ENTRANCE',
            status: 'INCLUDED',
            reasonCode: 'MATCHED_ADDRESS',
            explanation: 'Matched physical address',
          },
        ],
      },
    };

    const popInspectorHtml = renderToString(
      React.createElement(SharedMemoryInspector, {
        data: populatedData,
        activePartnerId: 'partner-b',
        onValidateMemory: async () => {},
      })
    );
    expect(popInspectorHtml).toContain('Ganesh Medical');
    expect(popInspectorHtml).toContain('Arjun');

    const landmarksHtml = renderToString(
      React.createElement(SharedLandmarksWaypoint, {
        activePartnerId: 'partner-b',
        activeOrder: makeOrder('STOP_ACTIVATED'),
        inspectData: populatedData,
        addressEvidence: null,
        voiceTrace: null,
        spokenHistory: [],
        recentPersistedKnowledge: null,
        onSelectScenario: async () => {},
        onValidateMemory: async () => {},
      })
    );
    expect(landmarksHtml).toContain('Ganesh Medical');

    const voiceHtml = renderToString(
      React.createElement(VoiceMapWaypoint, {
        assistant: makeStubAssistant(),
        activeOrder: makeOrder('STOP_ACTIVATED'),
        safetyState: 'SAFELY_PARKED',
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
    expect(voiceHtml).toContain('Describe Destination');

    const heroHtml = renderToString(React.createElement(DeliveryPhoneLensMap));
    expect(heroHtml).toContain('Speak to navigate.');

    const companionHtml = renderToString(
      React.createElement(PersistentVoiceCompanion, {
        assistant: makeStubAssistant(),
        webNavFeedback: null,
      })
    );
    expect(companionHtml).toContain('Persistent Voice Navigation Companion');
  });
});
