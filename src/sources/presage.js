// presage.js
// Wraps the SmartSpectra renderer SDK. Video is processed on this machine by
// the SDK; Tell only receives the decoded numbers and keeps them in memory.

import sdkRenderer from '@smartspectra/node-sdk/renderer';
import sdkMessages from '@smartspectra/node-sdk/messages';
import { ingestMetrics, Clock } from '../core/ingest.js';

const { SmartSpectraSDK, ProcessingStatus, SmartSpectraErrorCode, MetricType } = sdkRenderer;
const { decodeMetrics } = sdkMessages;

const M = MetricType;
const BREATH = [M.CHEST_BREATHING, M.ABDOMEN_BREATHING, M.BREATHING_RATE];

// Tried in order. Some API keys aren't allowed every metric, so if the SDK
// refuses a set we drop the extras and try again, and tell the player which
// tells are switched off.
const LADDER = [
  { name: 'full', metrics: [...BREATH, M.PULSE_RATE, M.BLINKING, M.EXPRESSIONS], has: ['breath', 'pulse', 'blink', 'face'] },
  { name: 'no-face-expr', metrics: [...BREATH, M.PULSE_RATE, M.BLINKING], has: ['breath', 'pulse', 'blink'] },
  { name: 'no-pulse', metrics: [...BREATH, M.BLINKING, M.EXPRESSIONS], has: ['breath', 'blink', 'face'] },
  { name: 'breath-blink', metrics: [...BREATH, M.BLINKING], has: ['breath', 'blink'] },
  { name: 'breath-pulse', metrics: [...BREATH, M.PULSE_RATE], has: ['breath', 'pulse'] },
  { name: 'breath', metrics: [...BREATH], has: ['breath'] },
];

const RETRY_CODES = new Set([SmartSpectraErrorCode.kMetricNotAuthorized, SmartSpectraErrorCode.kConfigurationFailed]);
// Errors that leave the session unusable until it is restarted, even when the
// SDK marks them "retryable" (retryable means the player can try again).
const SESSION_ENDING = new Set([2, 3, 4, 5, 6, 7, 8, 13]);
const FATAL_MESSAGES = {
  [SmartSpectraErrorCode.kAuthenticationFailed]: 'Presage rejected this API key. Copy it again from your Presage dashboard and paste it below.',
  [SmartSpectraErrorCode.kCreditExhausted]: 'Your Presage account is out of credits for now.',
  [SmartSpectraErrorCode.kNetworkError]: 'SmartSpectra couldn\'t reach Presage to check the API key. Check your internet connection and turn off any VPN.',
  [SmartSpectraErrorCode.kServerError]: 'Presage\'s server returned an error.',
  [SmartSpectraErrorCode.kInputUnavailable]: 'The camera isn\'t available. Is another app using it?',
  [SmartSpectraErrorCode.kProcessingFailed]: 'SmartSpectra stopped processing.',
  [SmartSpectraErrorCode.kMetricNotAuthorized]: 'This API key isn\'t allowed one of the signals.',
};

export function friendlyError(code, message) {
  return FATAL_MESSAGES[code] || message || 'SmartSpectra stopped.';
}

export function endsSession(code, retryable) {
  return !retryable || SESSION_ENDING.has(code);
}

export function isMetricRefusal(code) {
  return RETRY_CODES.has(code);
}

export class PresageSource {
  constructor({ apiKey, store, on = {}, startRung = 0 }) {
    this.kind = 'presage';
    this.startRung = Math.max(0, Math.min(LADDER.length - 1, startRung));
    this.rungIndex = null;
    this.apiKey = apiKey;
    this.store = store;
    this.on = on; // { status, validation, stream, error, metrics }
    this.sdk = null;
    this.clock = new Clock();
    this.available = { pulse: false, breath: false, blink: false, face: false };
    this.ladderName = null;
    this.lastError = null;
  }

  async start() {
    if (!window.__smartspectraBridge) {
      return { ok: false, message: 'The SmartSpectra bridge is missing (run Tell with npm start).' };
    }
    if (!this.apiKey) {
      return { ok: false, needsKey: true, message: 'The game needs your Presage API key. Paste it below. You only have to do this once.' };
    }
    for (let i = this.startRung; i < LADDER.length; i++) {
      const rung = LADDER[i];
      this.rungIndex = i;
      const res = await this.tryRung(rung);
      if (res.ok) return res;
      if (!res.retry) return res;
      console.warn(`[tell] metric set "${rung.name}" refused (${res.message}); trying a smaller one`);
    }
    return { ok: false, message: 'SmartSpectra refused every metric set for this API key.' };
  }

  async tryRung(rung) {
    this.destroy();
    this.lastError = null;
    this.lastCode = null;
    const sdk = new SmartSpectraSDK({
      apiKey: this.apiKey,
      requestedMetrics: rung.metrics,
      enableTelemetry: false,          // privacy default: no SDK telemetry
      enableAccumulatedOutput: false,
    });
    this.sdk = sdk;

    // Ignore anything a torn-down session still emits.
    const live = () => this.sdk === sdk;
    sdk.on('processingStatus', (st) => { if (live()) this.on.status?.(st); });
    sdk.on('validationStatus', (code, tsUs, hint) => {
      if (!live() || code === this.lastCode) return; // the SDK repeats the same code every frame
      this.lastCode = code;
      const t = this.clock.map(Number(tsUs) / 1000);
      this.store.push('valid', { t: Number.isFinite(t) ? t : Date.now(), code });
      this.on.validation?.(code, hint);
    });
    sdk.on('streamAvailable', (stream) => { if (live()) this.on.stream?.(stream); });
    sdk.on('metrics', (buf) => {
      if (!live()) return;
      let decoded;
      try { decoded = decodeMetrics(buf); } catch (e) { console.error('[tell] decode failed', e); return; }
      const added = ingestMetrics(this.store, decoded, this.clock);
      this.on.metrics?.(added);
    });
    sdk.on('error', (code, message, retryable) => {
      if (!live()) return;
      this.lastError = { code, message, retryable };
      this.on.error?.(code, message, retryable);
    });

    try {
      await sdk.start();
    } catch (err) {
      const code = typeof err.code === 'number' ? err.code : null;
      const message = err.message || String(err);
      this.destroy();
      if (code !== null && RETRY_CODES.has(code)) return { ok: false, retry: true, message };
      return { ok: false, retry: false, code, message: FATAL_MESSAGES[code] || message };
    }

    // Some refusals arrive as an 'error' event just after start resolves.
    await sleep(1500);
    if (this.lastError && RETRY_CODES.has(this.lastError.code)) {
      const message = this.lastError.message;
      this.destroy();
      return { ok: false, retry: true, message };
    }
    if (this.lastError && FATAL_MESSAGES[this.lastError.code]) {
      const { code } = this.lastError;
      this.destroy();
      return { ok: false, retry: false, code, message: FATAL_MESSAGES[code] };
    }
    this.ladderName = rung.name;
    this.available = {
      pulse: rung.has.includes('pulse'),
      breath: rung.has.includes('breath'),
      blink: rung.has.includes('blink'),
      face: rung.has.includes('face'),
    };
    return { ok: true, available: { ...this.available }, ladder: rung.name };
  }

  isRunning() {
    return !!this.sdk && this.sdk.processingStatus === ProcessingStatus.kRunning;
  }

  // Where to resume if this metric set is refused after it started.
  nextRung() {
    return this.rungIndex === null ? 0 : this.rungIndex + 1;
  }

  static get rungCount() { return LADDER.length; }

  async stop() {
    const sdk = this.sdk;
    if (!sdk) return;
    try { await sdk.stop(); } catch { /* already stopped */ }
    this.destroy();
  }

  destroy() {
    if (this.sdk) {
      try { this.sdk.destroy(); } catch { /* already destroyed */ }
      this.sdk = null;
    }
  }
}

export { ProcessingStatus };

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
