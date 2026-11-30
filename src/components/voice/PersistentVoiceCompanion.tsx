'use client';

import { memo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Compass,
  Mic,
  MicOff,
  Send,
  VolumeX,
  X,
} from 'lucide-react';
import type { WebNavigationTarget } from '@/lib/voice/command-intent';
import type { RiderVoiceAssistantUiProps } from '@/components/rider/RiderModeCockpit';
import { useDocumentVisible } from '@/lib/perf/use-animation-visibility';
import type { VoiceAssistantStatus } from '@/lib/voice/use-voice-assistant';

export interface WebsiteNavFeedback {
  target: WebNavigationTarget;
  label: string;
  heardText: string;
  at: number;
}

function MiniWaveform({ status }: { status: VoiceAssistantStatus }) {
  const isListening = status === 'LISTENING';
  const isSpeaking = status === 'SPEAKING' || status === 'UNDERSTANDING';
  const isActive = isListening || isSpeaking;
  const delays = ['0ms', '120ms', '60ms', '180ms', '90ms'];
  const restHeights = [5, 8, 12, 8, 5];

  return (
    <div className="flex h-4 items-center gap-[2.5px]" aria-hidden="true">
      {delays.map((delay, i) => (
        <span
          key={i}
          className={`w-[2.5px] rounded-full ${
            isListening
              ? 'h-4 dv-wave-bar bg-dv-teal'
              : isSpeaking
                ? 'h-4 dv-wave-bar bg-dv-primary'
                : 'bg-slate-300'
          }`}
          style={{
            height: isActive ? undefined : `${restHeights[i]}px`,
            animationDelay: isActive ? delay : undefined,
          }}
        />
      ))}
    </div>
  );
}

export const PersistentVoiceCompanion = memo(function PersistentVoiceCompanion({
  assistant,
  webNavFeedback,
  onClearNavFeedback,
}: {
  assistant: RiderVoiceAssistantUiProps;
  webNavFeedback: WebsiteNavFeedback | null;
  onClearNavFeedback?: () => void;
}) {
  const tabVisible = useDocumentVisible();
  const [trayOpen, setTrayOpen] = useState(false);
  const [cmdText, setCmdText] = useState('');

  const unavailable = assistant.status === 'UNAVAILABLE';
  const activeListening = assistant.status === 'LISTENING';
  const activeBusy = assistant.status === 'SPEAKING' || assistant.status === 'UNDERSTANDING';
  const waitingConfirm = assistant.status === 'WAITING_CONFIRMATION';
  const traffic = assistant.trafficTelemetry;
  const trafficActive =
    traffic?.state === 'TRAFFIC_NOISE_MODE' || traffic?.state === 'RECOVERING';

  function handleSend(e: FormEvent) {
    e.preventDefault();
    const t = cmdText.trim();
    if (!t) return;
    setCmdText('');
    void assistant.onSubmitTextCommand(t);
  }

  return (
    <aside
      aria-label="Persistent Voice Navigation Companion"
      className={`pointer-events-none fixed bottom-4 right-4 z-40 flex max-w-[calc(100vw-2rem)] flex-col items-end gap-2 sm:bottom-6 sm:right-6 ${
        tabVisible ? '' : 'dv-anim-paused'
      }`}
    >
      {/* Feedback Toast for Spoken Commands, Traffic Noise, & Website Navigation */}
      {(trafficActive || webNavFeedback || assistant.interimHeard || assistant.pendingDialog) && (
        <div className="pointer-events-auto max-w-xs rounded-2xl border border-slate-200/90 bg-white/98 px-3.5 py-2.5 text-xs shadow-[0_12px_28px_rgba(15,23,42,0.12)]">
          {trafficActive && (
            <div className="mb-1.5 flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-950">
              <span className="inline-flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                {traffic?.state === 'RECOVERING'
                  ? `Traffic quieting (${traffic.recoverySecondsRemaining}s)`
                  : 'Traffic noise · voice limited'}
              </span>
              {assistant.onClearTrafficMode && (
                <button
                  type="button"
                  onClick={() => void assistant.onClearTrafficMode?.()}
                  className="rounded-md border border-amber-300 bg-white px-2 py-0.5 text-[10px] font-bold text-amber-900 hover:bg-amber-100"
                >
                  Clear
                </button>
              )}
            </div>
          )}
          {assistant.interimHeard ? (
            <div className="font-medium text-dv-teal">
              Hearing: &ldquo;{assistant.interimHeard}&rdquo;
            </div>
          ) : assistant.pendingDialog ? (
            <div className="space-y-2">
              <div className="font-semibold text-amber-800">
                {assistant.lastReply ?? 'Confirm voice action'}
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => void assistant.onRespondConfirmation('CONFIRM')}
                  className="rounded-full bg-dv-teal px-3 py-1 text-[11px] font-bold text-white"
                >
                  Yes
                </button>
                <button
                  type="button"
                  onClick={() => void assistant.onRespondConfirmation('REJECT')}
                  className="rounded-full border border-slate-300 bg-white px-3 py-1 text-[11px] font-semibold text-dv-text"
                >
                  No
                </button>
                <button
                  type="button"
                  onClick={() => void assistant.onRespondConfirmation('CANCEL')}
                  className="rounded-full px-2.5 py-1 text-[11px] font-medium text-dv-text-secondary hover:text-dv-text"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : webNavFeedback ? (
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 text-dv-text">
                <Compass className="h-3.5 w-3.5 shrink-0 text-dv-primary" />
                <span>
                  <span className="text-dv-text-secondary">&ldquo;{webNavFeedback.heardText}&rdquo;</span>
                  {' → '}
                  <strong className="text-dv-primary">{webNavFeedback.label}</strong>
                </span>
              </div>
              {onClearNavFeedback && (
                <button
                  type="button"
                  onClick={onClearNavFeedback}
                  aria-label="Dismiss feedback"
                  className="text-slate-400 hover:text-dv-text"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ) : null}
        </div>
      )}

      {/* Expandable Quick Command Drawer (Wispr Flow / Typed Commands) */}
      {trayOpen && (
        <div className="pointer-events-auto w-72 rounded-2xl border border-slate-200/90 bg-white/98 p-3 shadow-[0_16px_36px_rgba(15,23,42,0.14)] sm:w-80">
          <div className="mb-2 flex items-center justify-between text-[11px] font-semibold text-dv-text-secondary">
            <span>Voice / Wispr Flow Command</span>
            <button
              type="button"
              onClick={() => setTrayOpen(false)}
              className="rounded-full p-1 hover:bg-slate-100 hover:text-dv-text"
              aria-label="Close command drawer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <form onSubmit={handleSend} className="flex items-center gap-1.5">
            <input
              type="text"
              value={cmdText}
              onChange={(e) => setCmdText(e.target.value)}
              placeholder="e.g. Show me the navigation map"
              className="dv-tactile-groove h-9 min-w-0 flex-1 rounded-xl border border-slate-200/80 px-3 text-xs text-dv-text outline-none placeholder:text-slate-400"
            />
            <button
              type="submit"
              disabled={!cmdText.trim()}
              aria-label="Send command"
              className="dv-tactile-cap-blue flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          </form>
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {[
              'Show navigation map',
              'Show shared landmarks',
              'Delivery controls',
              'Back to beginning',
            ].map((phrase) => (
              <button
                key={phrase}
                type="button"
                onClick={() => void assistant.onSubmitTextCommand(phrase)}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-dv-text-secondary transition hover:border-dv-primary/40 hover:bg-blue-50/50 hover:text-dv-primary"
              >
                {phrase}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Persistent Map-Instrument Transponder Pill */}
      <div className="dv-tactile-bar pointer-events-auto flex items-center gap-2 rounded-full p-1.5 pr-3.5">
        <button
          type="button"
          disabled={unavailable}
          onClick={() => {
            if (assistant.status === 'SPEAKING' && assistant.onStopSpeaking) {
              const interrupted = assistant.onStopSpeaking();
              if (interrupted) return;
            }
            assistant.onToggleListening();
          }}
          aria-label={
            unavailable
              ? 'Microphone unavailable'
              : assistant.status === 'SPEAKING'
                ? 'Tap to interrupt assistant'
                : assistant.enabled
                  ? 'Stop voice listening'
                  : 'Activate voice companion'
          }
          title={assistant.status === 'SPEAKING' ? 'Tap to interrupt assistant' : undefined}
          className={`flex h-10 w-10 items-center justify-center rounded-full border transition-all ${
            unavailable
              ? 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400'
              : activeListening
                ? 'dv-tactile-cap-teal border-teal-700/20'
                : activeBusy
                  ? 'dv-tactile-cap-blue border-blue-700/20'
                  : waitingConfirm
                    ? 'border-amber-700/20 bg-amber-600 text-white'
                    : 'dv-tactile-cap border-slate-300/80 text-dv-text hover:text-dv-teal'
          }`}
        >
          {assistant.status === 'SPEAKING' ? (
            <VolumeX className="h-[18px] w-[18px]" />
          ) : assistant.enabled ? (
            <Mic className="h-[18px] w-[18px]" />
          ) : (
            <MicOff className="h-[18px] w-[18px]" />
          )}
        </button>

        <button
          type="button"
          onClick={() => setTrayOpen((v) => !v)}
          className="flex items-center gap-2.5 text-left focus:outline-none"
        >
          <MiniWaveform status={assistant.status} />
          <div className="leading-tight">
            <div className="flex items-center gap-1 text-xs font-bold text-dv-text">
              <span>{assistant.enabled ? assistant.statusLabel : 'Voice'}</span>
              {webNavFeedback && <CheckCircle2 className="h-3 w-3 text-dv-teal" />}
            </div>
            <div className="max-w-[130px] truncate text-[10px] text-dv-text-secondary">
              {assistant.lastHeard ? `“${assistant.lastHeard}”` : 'Tap mic or type cue'}
            </div>
          </div>
        </button>
      </div>
    </aside>
  );
});
