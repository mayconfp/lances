/**
 * Efeitos sonoros sutis via Web Audio API (zero dependências, seguro para SSR).
 * Nunca lança exceção se o navegador bloquear autoplay.
 */

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    if (!audioCtx) {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return null;
      audioCtx = new Ctx();
    }
    if (audioCtx.state === "suspended") {
      void audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  } catch {
    return null;
  }
}

function playTone(
  ctx: AudioContext,
  freq: number,
  startOffsetSec: number,
  durationSec: number,
  volume: number,
  type: OscillatorType = "sine"
) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  const now = ctx.currentTime + startOffsetSec;

  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(volume, now + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(now);
  osc.stop(now + durationSec + 0.01);
}

export function unlockAudio(): void {
  getAudioContext();
}

export function playBidTick(secondsLeft: number): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const freq = secondsLeft <= 1 ? 1046 : secondsLeft === 2 ? 932 : secondsLeft === 3 ? 830 : 720;
    playTone(ctx, freq, 0, 0.065, 0.04, "triangle");
  } catch {
    // ignore
  }
}

export function playLeadChime(): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    playTone(ctx, 523.25, 0, 0.14, 0.055, "sine");
    playTone(ctx, 659.25, 0.085, 0.2, 0.06, "sine");
  } catch {
    // ignore
  }
}

export function playOutbidAlert(): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    playTone(ctx, 587.33, 0, 0.14, 0.07, "triangle");
    playTone(ctx, 440, 0.11, 0.2, 0.07, "triangle");
  } catch {
    // ignore
  }
}

export function playWinFanfare(): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    playTone(ctx, 523.25, 0, 0.18, 0.07, "sine");
    playTone(ctx, 659.25, 0.12, 0.18, 0.07, "sine");
    playTone(ctx, 783.99, 0.24, 0.36, 0.08, "sine");
  } catch {
    // ignore
  }
}
