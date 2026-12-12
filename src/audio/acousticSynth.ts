import { SynthCoreParams } from "../types/audio";

export type AcousticModelKind =
  | "acoustic_pluck"
  | "electric_guitar"
  | "acoustic_bass"
  | "felt_piano"
  | "electric_piano"
  | "bowed_strings"
  | "organ_wind"
  | "bell_mallet"
  | "analog_synth";

export interface AcousticModelHint {
  category?: string;
  patchName?: string;
  gmProgram?: number;
}

const BUFFER_CACHE = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();
const WAVE_CACHE = new WeakMap<BaseAudioContext, Map<string, PeriodicWave>>();

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return (min + max) * 0.5;
  return Math.max(min, Math.min(max, v));
}

// Deterministic pseudo-random PRNG so offline & realtime renders are clean and consistent
function createSeededRng(seed: number) {
  let state = (seed >>> 0) || 1337;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

export function inferAcousticModel(
  core: SynthCoreParams,
  hint?: AcousticModelHint
): AcousticModelKind {
  const text = `${hint?.patchName ?? ""} ${hint?.category ?? ""}`
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  const prog = hint?.gmProgram;

  if (text.includes("rhodes") || text.includes("wurlitzer") || (text.includes("electric") && text.includes("piano"))) {
    return "electric_piano";
  }
  if (text.includes("piano") || text.includes("fieltro") || text.includes("clav")) {
    return "felt_piano";
  }
  if (typeof prog === "number" && Number.isFinite(prog) && prog >= 26 && prog <= 31) {
    return "electric_guitar";
  }
  if (
    text.includes("distors") ||
    text.includes("overdrive") ||
    text.includes("fuzz") ||
    text.includes("crunch") ||
    text.includes("metal") ||
    text.includes("thrash") ||
    text.includes("rock") ||
    text.includes("high gain") ||
    text.includes("humbucker") ||
    text.includes("ampli") ||
    text.includes("dimebag") ||
    text.includes("pantera") ||
    (text.includes("electric") && (text.includes("guitarr") || text.includes("tenebros")))
  ) {
    return "electric_guitar";
  }
  if (text.includes("bajo") || text.includes("bass") || text.includes("sub")) {
    return "acoustic_bass";
  }
  if (
    text.includes("guitarr") ||
    text.includes("acustic") ||
    text.includes("arpa") ||
    text.includes("cuerda pulsada") ||
    text.includes("laud") ||
    text.includes("ukulele")
  ) {
    return "acoustic_pluck";
  }
  if (text.includes("campan") || text.includes("marimba") || text.includes("vibra") || text.includes("celesta") || text.includes("percusion")) {
    return "bell_mallet";
  }
  if (text.includes("organ") || text.includes("viento") || text.includes("flaut") || text.includes("clarinete") || text.includes("sax") || text.includes("tromp")) {
    return "organ_wind";
  }
  if (
    text.includes("cuerdas") ||
    text.includes("violin") ||
    text.includes("chelo") ||
    text.includes("cello") ||
    text.includes("ensamble") ||
    text.includes("orquest")
  ) {
    return "bowed_strings";
  }

  if (typeof prog === "number" && Number.isFinite(prog)) {
    if (prog >= 0 && prog <= 3) return "felt_piano";
    if (prog >= 4 && prog <= 5) return "electric_piano";
    if (prog >= 6 && prog <= 7) return "acoustic_pluck";
    if (prog >= 8 && prog <= 15) return "bell_mallet";
    if (prog >= 16 && prog <= 23) return "organ_wind";
    if (prog >= 24 && prog <= 25) return "acoustic_pluck";
    if (prog >= 26 && prog <= 31) return "electric_guitar";
    if (prog >= 32 && prog <= 39) return "acoustic_bass";
    if (prog >= 40 && prog <= 45) return "bowed_strings";
    if (prog === 46) return "acoustic_pluck";
    if (prog >= 47 && prog <= 55) return "bowed_strings";
    if (prog >= 56 && prog <= 79) return "organ_wind";
  }

  // Heuristic from SynthCoreParams when no metadata is given
  if (core.attackSec >= 0.09 && core.sustainLevel >= 0.55) {
    return "bowed_strings";
  }
  if (core.sustainLevel >= 0.65 && core.attackSec >= 0.025) {
    return core.osc1Wave === "square" ? "organ_wind" : "analog_synth";
  }
  if (core.subMix >= 0.3) {
    return "acoustic_bass";
  }
  return "acoustic_pluck";
}

function applyPeakingEqInPlace(
  samples: Float32Array,
  sampleRate: number,
  freq: number,
  Q: number,
  gainDb: number
) {
  const safeFreq = clamp(freq, 35, sampleRate * 0.42);
  const safeQ = clamp(Q, 0.4, 10);
  const A = Math.pow(10, clamp(gainDb, -14, 14) / 40);
  const w0 = (2 * Math.PI * safeFreq) / sampleRate;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * safeQ);

  const a0 = 1 + alpha / A;
  const b0 = (1 + alpha * A) / a0;
  const b1 = (-2 * cosW0) / a0;
  const b2 = (1 - alpha * A) / a0;
  const a1 = (-2 * cosW0) / a0;
  const a2 = (1 - alpha / A) / a0;

  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < samples.length; i++) {
    const x0 = samples[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    samples[i] = y0;
  }
}

function applyOnePoleLowpassInPlace(samples: Float32Array, sampleRate: number, cutoffHz: number) {
  const fc = clamp(cutoffHz, 80, sampleRate * 0.44);
  const x = Math.exp((-2 * Math.PI * fc) / sampleRate);
  const a0 = 1 - x;
  let prev = 0;
  for (let i = 0; i < samples.length; i++) {
    prev = a0 * samples[i] + x * prev;
    samples[i] = prev;
  }
}

function normalizePcmPeak(samples: Float32Array, targetPeak = 0.86) {
  let maxVal = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > maxVal) maxVal = a;
  }
  if (maxVal > 1e-5) {
    const scale = targetPeak / maxVal;
    for (let i = 0; i < samples.length; i++) {
      samples[i] *= scale;
    }
  }
}

/**
 * Generates a single physical-modeled Karplus-Strong waveguide string buffer.
 * Supports pluck/hammer position comb filtering, exact fractional delay tuning,
 * brightness-dependent string damping, and organic attack transient.
 */
function renderKarplusStringPass(
  sampleRate: number,
  freq: number,
  durationSec: number,
  bright: number,
  dampingBase: number,
  pickPos: number,
  bodyWarmth: number,
  seed: number
): Float32Array {
  const totalSamples = Math.max(1024, Math.floor(sampleRate * durationSec));
  const out = new Float32Array(totalSamples);
  const rand = createSeededRng(seed);

  // 2-point averager introduces ~0.5 sample group delay
  const exactPeriod = Math.max(4, sampleRate / freq - 0.5);
  const intDelay = Math.floor(exactPeriod);
  const frac = exactPeriod - intDelay;
  const bufLen = intDelay + 2;
  const delayLine = new Float32Array(bufLen);

  // 1. Warm filtered noise + rounded pluck pulse exciter
  let lpState = 0;
  const excCutoff = clamp(700 + bright * 4800 + freq * 2.2, 500, 9500);
  const excX = Math.exp((-2 * Math.PI * excCutoff) / sampleRate);

  for (let i = 0; i < bufLen; i++) {
    const white = rand() * 2 - 1;
    lpState = (1 - excX) * white + excX * lpState;
    const phase = (i / bufLen) * Math.PI * 2;
    // Blend organic wood/string noise with warm fundamental body energy
    const warmHarmonic =
      Math.sin(phase) * (0.45 + 0.35 * bodyWarmth) +
      Math.sin(phase * 2) * (0.16 * bright) +
      Math.sin(phase * 3) * (0.06 * bright);
    delayLine[i] = lpState * (0.68 + 0.25 * bright) + warmHarmonic * 0.42;
  }

  // Remove DC bias from exciter so low notes never drift
  let mean = 0;
  for (let i = 0; i < bufLen; i++) mean += delayLine[i];
  mean /= bufLen;
  for (let i = 0; i < bufLen; i++) delayLine[i] -= mean;

  // 2. Pick/Hammer position comb filter (eliminates artificial buzzy harmonics)
  const combOffset = Math.max(1, Math.min(bufLen - 1, Math.round(bufLen * clamp(pickPos, 0.06, 0.42))));
  const combed = new Float32Array(bufLen);
  for (let i = 0; i < bufLen; i++) {
    const delayed = delayLine[(i - combOffset + bufLen) % bufLen];
    combed[i] = delayLine[i] - 0.72 * delayed;
  }
  delayLine.set(combed);

  // 3. Waveguide loop with fractional delay linear interpolation + pitch-scaled decay
  let writeIdx = 0;
  let prevSample = delayLine[bufLen - 1];
  // Higher notes naturally lose energy slightly faster per cycle than bass strings, balanced carefully
  const freqDampCompensation = Math.pow(clamp(220 / freq, 0.35, 1.45), 0.14);
  const loopGain = clamp(dampingBase * freqDampCompensation, 0.985, 0.99935);
  const smoothStart = clamp(0.42 - bright * 0.28, 0.08, 0.46);
  const smoothEnd = clamp(smoothStart + 0.16, 0.14, 0.49);
  const transitionSamples = Math.floor(sampleRate * 0.28);

  // Tiny soft physical pick/hammer impulse in the first 5 ms
  const attackClickLen = Math.min(totalSamples, Math.floor(sampleRate * 0.006));
  const clickFreq = clamp(freq * 1.4, 110, 420);

  for (let n = 0; n < totalSamples; n++) {
    const readA = (writeIdx - intDelay + bufLen) % bufLen;
    const readB = (readA - 1 + bufLen) % bufLen;
    const interpolated = delayLine[readA] * (1 - frac) + delayLine[readB] * frac;

    const ageRatio = Math.min(1, n / transitionSamples);
    const blend = smoothStart + (smoothEnd - smoothStart) * ageRatio;
    const filtered = ((1 - blend) * interpolated + blend * prevSample) * loopGain;
    prevSample = filtered;

    delayLine[writeIdx] = filtered;
    writeIdx = (writeIdx + 1) % bufLen;

    let sample = filtered;
    if (n < attackClickLen) {
      const env = 1 - n / attackClickLen;
      sample += Math.sin((2 * Math.PI * clickFreq * n) / sampleRate) * env * env * 0.14 * bodyWarmth;
    }
    out[n] = sample;
  }

  return out;
}

function synthesizePluckedOrPianoBuffer(
  sampleRate: number,
  rootMidi: number,
  model: "acoustic_pluck" | "electric_guitar" | "acoustic_bass" | "felt_piano",
  core: SynthCoreParams
): Float32Array {
  const freq = clamp(440 * Math.pow(2, (rootMidi - 69) / 12), 27.5, 4200);
  const durationSec = model === "felt_piano" || model === "acoustic_bass" ? 2.8 : 2.5;
  const bright = clamp(core.pluckBrightness, 0.08, 0.95);
  const decayFactor = clamp(core.harmonicDecay, 0.15, 2.5);
  const baseLoop =
    model === "felt_piano"
      ? 0.9968 + Math.min(0.0022, decayFactor * 0.0012)
      : model === "acoustic_bass"
      ? 0.9972 + Math.min(0.0018, decayFactor * 0.001)
      : 0.996 + Math.min(0.0026, decayFactor * 0.0014);

  const pickPos =
    model === "felt_piano"
      ? 0.125
      : model === "electric_guitar"
      ? 0.19
      : model === "acoustic_bass"
      ? 0.27
      : 0.15;

  const bodyWarmth = model === "acoustic_bass" ? 1.15 : model === "electric_guitar" ? 0.75 : 1.0;

  let pcm = renderKarplusStringPass(
    sampleRate,
    freq,
    durationSec,
    model === "felt_piano" ? bright * 0.72 : model === "acoustic_bass" ? bright * 0.55 : bright,
    baseLoop,
    pickPos,
    bodyWarmth,
    rootMidi * 97 + 19
  );

  // Real pianos & lush guitars have sympathetic / unison strings!
  if (model === "felt_piano" || model === "electric_guitar") {
    const detuneSemis = model === "felt_piano" ? 0.009 : 0.006; // ~0.9 / ~0.6 cents unison
    const unison = renderKarplusStringPass(
      sampleRate,
      freq * Math.pow(2, detuneSemis / 12),
      durationSec,
      bright * 0.68,
      baseLoop,
      pickPos * 1.05,
      bodyWarmth,
      rootMidi * 131 + 53
    );
    for (let i = 0; i < pcm.length; i++) {
      pcm[i] = pcm[i] * 0.62 + unison[i] * 0.45;
    }
  }

  // Acoustic body / soundboard / speaker cabinet resonance shaping
  if (model === "acoustic_pluck") {
    applyPeakingEqInPlace(pcm, sampleRate, 112, 2.6, 4.5); // air cavity resonance
    applyPeakingEqInPlace(pcm, sampleRate, 228, 2.2, 3.2); // wooden top plate
    applyPeakingEqInPlace(pcm, sampleRate, 480, 1.5, 1.8); // body warmth
    applyPeakingEqInPlace(pcm, sampleRate, 1650, 1.2, -2.5); // reduce plastic string nasalness
    applyOnePoleLowpassInPlace(pcm, sampleRate, 4600 + bright * 2800);
  } else if (model === "electric_guitar") {
    applyPeakingEqInPlace(pcm, sampleRate, 135, 1.4, 2.2);
    applyPeakingEqInPlace(pcm, sampleRate, 680, 1.3, 2.6); // humbucker coil thickness
    applyPeakingEqInPlace(pcm, sampleRate, 2400, 1.6, 3.4); // pick bite feeding distortion
    applyOnePoleLowpassInPlace(pcm, sampleRate, 4400 + bright * 2200);
  } else if (model === "acoustic_bass") {
    applyPeakingEqInPlace(pcm, sampleRate, 78, 2.0, 5.0);
    applyPeakingEqInPlace(pcm, sampleRate, 230, 1.8, 2.8);
    applyOnePoleLowpassInPlace(pcm, sampleRate, 1300 + bright * 900);
  } else if (model === "felt_piano") {
    applyPeakingEqInPlace(pcm, sampleRate, 145, 1.8, 3.8); // piano soundboard bloom
    applyPeakingEqInPlace(pcm, sampleRate, 420, 1.4, 1.8);
    applyPeakingEqInPlace(pcm, sampleRate, 2600, 1.2, -4.2); // soft felt hammer damping
    applyOnePoleLowpassInPlace(pcm, sampleRate, 3200 + bright * 2200);
  }

  // Subtle fade-in (2.5ms) & smooth tail fade-out (60ms)
  const fadeIn = Math.min(pcm.length, Math.floor(sampleRate * 0.0025));
  for (let i = 0; i < fadeIn; i++) pcm[i] *= i / fadeIn;
  const fadeOut = Math.min(pcm.length, Math.floor(sampleRate * 0.08));
  for (let i = 0; i < fadeOut; i++) {
    pcm[pcm.length - 1 - i] *= i / fadeOut;
  }

  normalizePcmPeak(pcm, 0.86);
  return pcm;
}

function synthesizeModalElectricOrBellBuffer(
  sampleRate: number,
  rootMidi: number,
  model: "electric_piano" | "bell_mallet",
  core: SynthCoreParams
): Float32Array {
  const freq = clamp(440 * Math.pow(2, (rootMidi - 69) / 12), 40, 4200);
  const durationSec = 2.6;
  const len = Math.floor(sampleRate * durationSec);
  const pcm = new Float32Array(len);
  const bright = clamp(core.pluckBrightness, 0.1, 1);

  if (model === "electric_piano") {
    // Rhodes/Wurlitzer: warm fundamental tine + gentle 2nd harmonic + short glassy tine chime at attack
    const twoPiF = (2 * Math.PI * freq) / sampleRate;
    for (let i = 0; i < len; i++) {
      const t = i / sampleRate;
      const bodyEnv = Math.exp(-t * 1.15);
      const warm2Env = Math.exp(-t * 2.4);
      const tineEnv = Math.exp(-t * 19.0);
      const fund = Math.sin(twoPiF * i) * bodyEnv;
      const second = Math.sin(twoPiF * 2 * i) * warm2Env * 0.28;
      const third = Math.sin(twoPiF * 3 * i) * Math.exp(-t * 5.2) * 0.09 * bright;
      const tineBell = Math.sin(twoPiF * 7.02 * i) * tineEnv * (0.14 * bright);
      // Gentle asymmetrical tine saturation for warm vintage character
      const raw = fund + second + third + tineBell;
      pcm[i] = Math.tanh(raw * 1.15) * 0.85;
    }
    applyPeakingEqInPlace(pcm, sampleRate, 240, 1.4, 2.5);
  } else {
    // Tubular bells / Celesta / Marimba modal partials with inharmonic overtones decaying quickly
    const partials: Array<[number, number, number]> = [
      [1.0, 1.0, 1.1],
      [2.0, 0.42, 2.2],
      [2.76, 0.24 * bright, 3.8],
      [3.98, 0.14 * bright, 5.8],
      [5.4, 0.07 * bright, 9.5],
    ];
    for (let i = 0; i < len; i++) {
      const t = i / sampleRate;
      let sum = 0;
      for (const [ratio, amp, damp] of partials) {
        if (freq * ratio < sampleRate * 0.42) {
          sum += Math.sin(2 * Math.PI * freq * ratio * t) * amp * Math.exp(-t * damp);
        }
      }
      // Soft felt mallet strike
      if (t < 0.008) {
        sum += Math.sin(2 * Math.PI * 190 * t) * (1 - t / 0.008) * 0.16;
      }
      pcm[i] = sum;
    }
  }

  const fadeIn = Math.min(len, Math.floor(sampleRate * 0.002));
  for (let i = 0; i < fadeIn; i++) pcm[i] *= i / fadeIn;
  const fadeOut = Math.min(len, Math.floor(sampleRate * 0.08));
  for (let i = 0; i < fadeOut; i++) pcm[len - 1 - i] *= i / fadeOut;

  normalizePcmPeak(pcm, 0.85);
  return pcm;
}

function synthesizeSustainedAcousticBuffer(
  sampleRate: number,
  rootMidi: number,
  model: "bowed_strings" | "organ_wind" | "analog_synth",
  core: SynthCoreParams
): Float32Array {
  const freq = clamp(440 * Math.pow(2, (rootMidi - 69) / 12), 32, 3800);
  const durationSec = 2.9;
  const len = Math.floor(sampleRate * durationSec);
  const pcm = new Float32Array(len);
  const rand = createSeededRng(rootMidi * 173 + model.length * 31);
  const bright = clamp(core.pluckBrightness, 0.12, 0.95);
  const nyquistSafe = sampleRate * 0.42;

  const numHarm = model === "bowed_strings" ? 18 : model === "organ_wind" ? 12 : 16;
  const harmWeights = new Float64Array(numHarm);
  for (let h = 0; h < numHarm; h++) {
    const k = h + 1;
    if (model === "bowed_strings") {
      const formantBoost = 1 + 0.42 * Math.exp(-Math.pow((k - 2.4) / 1.4, 2));
      harmWeights[h] = (formantBoost / Math.pow(k, 1.44 - bright * 0.28)) * Math.exp(-k * 0.05);
    } else if (model === "organ_wind") {
      const isDrawbar = k === 1 || k === 2 || k === 3 || k === 4 || k === 6 || k === 8;
      const base = isDrawbar ? 1.0 : core.osc1Wave === "square" && k % 2 === 1 ? 0.36 : 0.14;
      harmWeights[h] = (base / Math.pow(k, 1.38)) * Math.exp(-k * 0.06);
    } else {
      harmWeights[h] = (1 / Math.pow(k, 1.28 - bright * 0.25)) * Math.exp(-k * 0.045);
    }
  }

  // Organic 3-voice micro-detuned ensemble eliminates sterile oscillator buzz
  const voices =
    model === "organ_wind"
      ? [1.0, 1.0011]
      : [0.9978, 1.0, 1.0024];
  const voicePhaseOffsets = [0, 1.7, 3.5];

  let noiseLp = 0;
  const noiseCutoff = model === "bowed_strings" ? 2100 : 1600;
  const nx = Math.exp((-2 * Math.PI * noiseCutoff) / sampleRate);

  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    // Slight realistic pitch settle into tune + gentle delayed vibrato
    const settle = t < 0.04 ? -0.0045 * (1 - t / 0.04) : 0;
    const vibDepth = model === "analog_synth" ? 0.0018 : 0.0024;
    const vibRamp = t > 0.22 ? Math.min(1, (t - 0.22) / 0.42) : 0;
    const pitchMod = 1 + settle + vibRamp * vibDepth * Math.sin(2 * Math.PI * 4.7 * t);

    let voiceSum = 0;
    for (let v = 0; v < voices.length; v++) {
      const fBase = freq * voices[v] * pitchMod;
      const pOff = voicePhaseOffsets[v];
      let s = 0;
      for (let h = 0; h < numHarm; h++) {
        const pf = fBase * (h + 1);
        if (pf >= nyquistSafe) break;
        s += harmWeights[h] * Math.sin(2 * Math.PI * pf * t + pOff + h * 0.65);
      }
      voiceSum += s;
    }
    voiceSum /= voices.length;

    // Subtle bow rosin / breath air attack texture (never synthetic click)
    const white = rand() * 2 - 1;
    noiseLp = (1 - nx) * white + nx * noiseLp;
    const bowBreathEnv =
      model === "analog_synth"
        ? 0
        : (t < 0.055 ? t / 0.055 : Math.exp(-(t - 0.055) * 12)) * 0.075;

    pcm[i] = Math.tanh((voiceSum * 0.8 + noiseLp * bowBreathEnv) * 1.08);
  }

  if (model === "bowed_strings") {
    applyPeakingEqInPlace(pcm, sampleRate, 225, 1.5, 3.2);
    applyPeakingEqInPlace(pcm, sampleRate, 520, 1.3, 1.8);
    applyPeakingEqInPlace(pcm, sampleRate, 1850, 1.4, -2.0);
    applyOnePoleLowpassInPlace(pcm, sampleRate, 3800 + bright * 2400);
  } else if (model === "organ_wind") {
    applyPeakingEqInPlace(pcm, sampleRate, 320, 1.4, 2.5);
    applyOnePoleLowpassInPlace(pcm, sampleRate, 3400 + bright * 2200);
  } else {
    applyOnePoleLowpassInPlace(pcm, sampleRate, 4600 + bright * 2800);
  }

  const fadeIn = Math.min(len, Math.floor(sampleRate * 0.012));
  for (let i = 0; i < fadeIn; i++) pcm[i] *= i / fadeIn;
  const fadeOut = Math.min(len, Math.floor(sampleRate * 0.12));
  for (let i = 0; i < fadeOut; i++) pcm[len - 1 - i] *= i / fadeOut;

  normalizePcmPeak(pcm, 0.84);
  return pcm;
}

const QUANTIZED_ZONE_ROOTS = [28, 32, 36, 40, 44, 48, 52, 56, 60, 64, 68, 72, 76, 80, 84, 88];

function pickZoneRoot(midiNote: number): number {
  let best = QUANTIZED_ZONE_ROOTS[0];
  let bestDist = Math.abs(midiNote - best);
  for (let i = 1; i < QUANTIZED_ZONE_ROOTS.length; i++) {
    const d = Math.abs(midiNote - QUANTIZED_ZONE_ROOTS[i]);
    if (d < bestDist) {
      bestDist = d;
      best = QUANTIZED_ZONE_ROOTS[i];
    }
  }
  return best;
}

export function getOrCreateAcousticModelBuffer(
  ctx: BaseAudioContext,
  model: AcousticModelKind,
  targetMidiNote: number,
  core: SynthCoreParams,
  exactPitch = false
): { buffer: AudioBuffer; rootMidi: number } | null {
  const rootMidi = exactPitch ? clamp(Math.round(targetMidiNote), 21, 108) : pickZoneRoot(targetMidiNote);
  const brightKey = Math.round(clamp(core.pluckBrightness, 0, 1) * 12);
  const decayKey = Math.round(clamp(core.harmonicDecay, 0, 2.5) * 8);
  const cacheKey = `${model}:${rootMidi}:${brightKey}:${decayKey}`;

  let ctxMap = BUFFER_CACHE.get(ctx);
  if (!ctxMap) {
    ctxMap = new Map();
    BUFFER_CACHE.set(ctx, ctxMap);
  }
  const existing = ctxMap.get(cacheKey);
  if (existing) {
    return { buffer: existing, rootMidi };
  }

  let pcm: Float32Array;
  if (model === "bowed_strings" || model === "organ_wind" || model === "analog_synth") {
    pcm = synthesizeSustainedAcousticBuffer(ctx.sampleRate, rootMidi, model, core);
  } else if (model === "electric_piano" || model === "bell_mallet") {
    pcm = synthesizeModalElectricOrBellBuffer(ctx.sampleRate, rootMidi, model, core);
  } else {
    pcm = synthesizePluckedOrPianoBuffer(ctx.sampleRate, rootMidi, model, core);
  }

  const audioBuf = ctx.createBuffer(1, pcm.length, ctx.sampleRate);
  audioBuf.getChannelData(0).set(pcm);

  if (ctxMap.size > 64) {
    const firstKey = ctxMap.keys().next().value;
    if (firstKey) ctxMap.delete(firstKey);
  }
  ctxMap.set(cacheKey, audioBuf);
  return { buffer: audioBuf, rootMidi };
}

/**
 * Warm, non-buzzy acoustic PeriodicWave tables for bowed strings, pipe organs,
 * flutes/winds, and warm analog pads (replaces sterile sawtooth/square buzz).
 */
export function getAcousticPeriodicWave(
  ctx: BaseAudioContext,
  model: "bowed_strings" | "organ_wind" | "analog_synth",
  core: SynthCoreParams
): PeriodicWave {
  const brightKey = Math.round(clamp(core.pluckBrightness, 0, 1) * 10);
  const key = `${model}:${core.osc1Wave}:${brightKey}`;

  let waveMap = WAVE_CACHE.get(ctx);
  if (!waveMap) {
    waveMap = new Map();
    WAVE_CACHE.set(ctx, waveMap);
  }
  const cached = waveMap.get(key);
  if (cached) return cached;

  const numHarmonics = 28;
  const real = new Float32Array(numHarmonics);
  const imag = new Float32Array(numHarmonics);
  const bright = clamp(core.pluckBrightness, 0.1, 1);

  for (let k = 1; k < numHarmonics; k++) {
    let amp = 0;
    if (model === "bowed_strings") {
      // Cello/Violin spectrum: strong 1-3 harmonics, warm body resonance around harmonic 2-4, steep high rolloff
      const formantBoost = 1 + 0.35 * Math.exp(-Math.pow((k - 2.5) / 1.5, 2));
      amp = (formantBoost / Math.pow(k, 1.48 - bright * 0.28)) * Math.exp(-k * 0.045);
    } else if (model === "organ_wind") {
      // Pipe organ / woodwind drawbar profile (rich octaves 1, 2, 3, 4, 6, 8, mellow highs)
      const isDrawbar = k === 1 || k === 2 || k === 3 || k === 4 || k === 6 || k === 8;
      const base = isDrawbar ? 1.0 : core.osc1Wave === "square" && k % 2 === 1 ? 0.45 : 0.16;
      amp = (base / Math.pow(k, 1.35)) * Math.exp(-k * 0.055);
    } else {
      // Warm analog brass/pad without harsh brickwall aliasing
      amp = (1 / Math.pow(k, 1.28 - bright * 0.22)) * Math.exp(-k * 0.04);
    }
    // Slight phase scatter sounds more organic than pure all-sine phase
    real[k] = amp * Math.sin(k * 0.7) * 0.25;
    imag[k] = amp * Math.cos(k * 0.7);
  }

  const wave = ctx.createPeriodicWave(real, imag, { disableNormalization: false });
  waveMap.set(key, wave);
  return wave;
}
