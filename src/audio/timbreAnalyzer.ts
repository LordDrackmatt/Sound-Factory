import { DspChainParams } from "../types/audio";

export interface ReferenceTimbreProfile {
  sampleRate: number;
  rootMidiNote: number;
  clarity: number;
  isCleanSingleNote: boolean;
  harmonicAmps: Float32Array; // Normalized amplitudes for harmonics 1..24
  envelope: {
    attackSec: number;
    decaySec: number;
    sustainLevel: number;
    releaseSec: number;
    isPercussive: boolean;
  };
  dynamics: {
    spectralCentroidHz: number;
    brightness: number;
    harmonicDecay: number;
    saturationDrive: number;
    saturationType: DspChainParams["saturationType"];
    reverbMix: number;
    reverbDecaySec: number;
    reverbDampingHz: number;
    crestFactor: number;
  };
  attackTransientPcm: Float32Array | null;
}

const ANA_FFT = 4096;
const ANA_HANN = (() => {
  const w = new Float32Array(ANA_FFT);
  for (let i = 0; i < ANA_FFT; i++) {
    w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (ANA_FFT - 1)));
  }
  return w;
})();

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return (min + max) * 0.5;
  return Math.max(min, Math.min(max, v));
}

function fftMagnitude(frame: Float32Array, start: number): Float32Array {
  const n = ANA_FFT;
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  const avail = Math.min(n, Math.max(0, frame.length - start));
  for (let i = 0; i < avail; i++) {
    re[i] = frame[start + i] * ANA_HANN[i];
  }

  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const t = re[i];
      re[i] = re[j];
      re[j] = t;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wStepRe = Math.cos(angle);
    const wStepIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < half; k++) {
        const idxE = i + k;
        const idxO = idxE + half;
        const tRe = wRe * re[idxO] - wIm * im[idxO];
        const tIm = wRe * im[idxO] + wIm * re[idxO];
        re[idxO] = re[idxE] - tRe;
        im[idxO] = im[idxE] - tIm;
        re[idxE] += tRe;
        im[idxE] += tIm;
        const nextRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextRe;
      }
    }
  }

  const mag = new Float32Array(n >> 1);
  for (let k = 0; k < mag.length; k++) {
    mag[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
  }
  return mag;
}

function fastYinPitch(
  samples: Float32Array,
  sr: number,
  start: number,
  winSize: number
): { freq: number; midi: number; clarity: number } | null {
  if (start + winSize > samples.length || winSize < 512) return null;
  const stride = sr >= 32000 ? 2 : 1;
  const effSr = sr / stride;
  const effWin = Math.floor(winSize / stride);
  const minLag = Math.max(3, Math.floor(effSr / 1350));
  const maxLag = Math.min(Math.floor(effSr / 40), Math.floor(effWin * 0.52));
  if (maxLag <= minLag + 4) return null;

  const half = effWin - maxLag;
  const diff = new Float32Array(maxLag + 1);
  for (let tau = minLag; tau <= maxLag; tau++) {
    let sum = 0;
    for (let j = 0; j < half; j++) {
      const d = samples[start + j * stride] - samples[start + (j + tau) * stride];
      sum += d * d;
    }
    diff[tau] = sum;
  }

  const cmndf = new Float32Array(maxLag + 1);
  cmndf[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= maxLag; tau++) {
    running += diff[tau];
    cmndf[tau] = running > 1e-9 ? (diff[tau] * tau) / running : 1;
  }

  let bestTau = -1;
  let bestVal = 1;
  for (let tau = minLag + 1; tau < maxLag; tau++) {
    if (cmndf[tau] < 0.2) {
      while (tau + 1 < maxLag && cmndf[tau + 1] < cmndf[tau]) tau++;
      bestTau = tau;
      bestVal = cmndf[tau];
      break;
    }
  }
  if (bestTau === -1) {
    for (let tau = minLag; tau <= maxLag; tau++) {
      if (cmndf[tau] < bestVal) {
        bestVal = cmndf[tau];
        bestTau = tau;
      }
    }
  }
  if (bestTau <= minLag || bestVal > 0.42) return null;

  const dbl = bestTau * 2;
  if (dbl + 2 < maxLag) {
    let subTau = dbl;
    let subVal = cmndf[dbl];
    for (let t = Math.max(minLag, dbl - 3); t <= Math.min(maxLag - 1, dbl + 3); t++) {
      if (cmndf[t] < subVal) {
        subVal = cmndf[t];
        subTau = t;
      }
    }
    if (subVal < bestVal * 0.78) {
      bestTau = subTau;
      bestVal = subVal;
    }
  }

  const freq = effSr / bestTau;
  if (!Number.isFinite(freq) || freq < 36 || freq > 1400) return null;
  const midi = Math.round(69 + 12 * Math.log2(freq / 440));
  return { freq, midi: clamp(midi, 24, 96), clarity: clamp(1 - bestVal, 0, 1) };
}

export function analyzeReferenceTimbre(
  samples: Float32Array,
  sampleRate: number,
  rootMidiHint = 60
): ReferenceTimbreProfile {
  const numHarmonics = 24;
  const harmonicAmps = new Float32Array(numHarmonics);

  if (samples.length < 512) {
    harmonicAmps[0] = 1;
    harmonicAmps[1] = 0.42;
    harmonicAmps[2] = 0.2;
    return {
      sampleRate,
      rootMidiNote: rootMidiHint,
      clarity: 0.5,
      isCleanSingleNote: false,
      harmonicAmps,
      envelope: {
        attackSec: 0.008,
        decaySec: 0.55,
        sustainLevel: 0.35,
        releaseSec: 0.45,
        isPercussive: true,
      },
      dynamics: {
        spectralCentroidHz: 1400,
        brightness: 0.55,
        harmonicDecay: 0.75,
        saturationDrive: 0.1,
        saturationType: "tape",
        reverbMix: 0.16,
        reverbDecaySec: 1.4,
        reverbDampingHz: 2200,
        crestFactor: 4.5,
      },
      attackTransientPcm: null,
    };
  }

  // 1. 5ms RMS envelope & onset analysis
  const envHop = Math.max(64, Math.floor(sampleRate * 0.005));
  const envWin = Math.max(128, Math.floor(sampleRate * 0.012));
  const envRms: number[] = [];
  let maxEnvRms = 0;
  let globalPeak = 0;
  let globalSumSq = 0;
  let activeCount = 0;

  for (let pos = 0; pos + envWin <= samples.length; pos += envHop) {
    let sSq = 0;
    for (let i = 0; i < envWin; i += 2) {
      const v = samples[pos + i];
      sSq += v * v;
      const av = Math.abs(v);
      if (av > globalPeak) globalPeak = av;
    }
    const rms = Math.sqrt(sSq / (envWin / 2));
    envRms.push(rms);
    if (rms > maxEnvRms) maxEnvRms = rms;
  }

  const activeCutoff = Math.max(1e-4, maxEnvRms * 0.16);
  for (let i = 0; i < samples.length; i += 2) {
    const v = samples[i];
    if (Math.abs(v) > activeCutoff * 0.3) {
      globalSumSq += v * v;
      activeCount++;
    }
  }
  const activeRms = activeCount > 0 ? Math.sqrt(globalSumSq / activeCount) : maxEnvRms;
  const crestFactor = activeRms > 1e-5 ? globalPeak / activeRms : 4.5;

  // Count distinct attack surges & locate first/strongest onset
  const onsetIndices: number[] = [];
  let trailing = 0;
  let inActive = false;
  for (let f = 0; f < envRms.length; f++) {
    const r = envRms[f];
    if (!inActive && r >= activeCutoff) {
      inActive = true;
      onsetIndices.push(f);
    } else if (inActive) {
      if (r < activeCutoff * 0.35) {
        inActive = false;
      } else if (
        r > trailing * 1.52 &&
        r - trailing > maxEnvRms * 0.14 &&
        (onsetIndices.length === 0 || (f - onsetIndices[onsetIndices.length - 1]) * envHop / sampleRate >= 0.14)
      ) {
        onsetIndices.push(f);
      }
    }
    trailing = trailing * 0.65 + r * 0.35;
  }

  // Measure attack rise time and early decay from the loudest onset
  let mainOnsetFrame = onsetIndices[0] ?? 0;
  let mainPeakFrame = mainOnsetFrame;
  let mainPeakVal = 0;
  const searchEnd =
    onsetIndices.length > 1
      ? Math.min(envRms.length, onsetIndices[1])
      : Math.min(envRms.length, mainOnsetFrame + Math.floor(0.28 / 0.005));

  for (let f = mainOnsetFrame; f < searchEnd; f++) {
    if (envRms[f] > mainPeakVal) {
      mainPeakVal = envRms[f];
      mainPeakFrame = f;
    }
  }
  let thresh10Frame = mainOnsetFrame;
  for (let f = mainOnsetFrame; f <= mainPeakFrame; f++) {
    if (envRms[f] >= mainPeakVal * 0.12) {
      thresh10Frame = f;
      break;
    }
  }
  let thresh90Frame = mainPeakFrame;
  for (let f = thresh10Frame; f <= mainPeakFrame; f++) {
    if (envRms[f] >= mainPeakVal * 0.88) {
      thresh90Frame = f;
      break;
    }
  }
  const rawAttackSec = Math.max(0.003, ((thresh90Frame - thresh10Frame) + 0.6) * (envHop / sampleRate));
  const attackSec = clamp(rawAttackSec, 0.003, 0.32);

  // Sustain check 0.3s - 0.55s after main peak
  const sustainSampleStart = mainPeakFrame + Math.floor(0.26 / 0.005);
  const sustainSampleEnd = Math.min(
    onsetIndices.length > 1 ? onsetIndices[1] : envRms.length,
    mainPeakFrame + Math.floor(0.55 / 0.005)
  );
  let sustainSum = 0;
  let sustainCount = 0;
  for (let f = sustainSampleStart; f < sustainSampleEnd; f++) {
    sustainSum += envRms[f];
    sustainCount++;
  }
  const sustainRatio =
    sustainCount > 0 && mainPeakVal > 1e-5 ? (sustainSum / sustainCount) / mainPeakVal : 0.42;
  const sustainLevel = clamp(sustainRatio, 0.18, 0.96);
  const isPercussive = attackSec < 0.025 && sustainLevel < 0.65;
  const decaySec = isPercussive ? clamp(0.45 + sustainLevel * 1.4, 0.35, 1.9) : clamp(0.7 + sustainLevel * 1.5, 0.5, 2.4);
  const releaseSec = isPercussive ? clamp(0.32 + sustainLevel * 0.5, 0.25, 0.9) : clamp(0.45 + sustainLevel * 0.65, 0.35, 1.3);

  // Measure tail decay for subtle natural room estimate
  const tailFrames = envRms.slice(Math.max(0, envRms.length - Math.floor(0.35 / 0.005)));
  const tailAvg = tailFrames.reduce((a, b) => a + b, 0) / Math.max(1, tailFrames.length);
  const tailRatio = maxEnvRms > 1e-5 ? tailAvg / maxEnvRms : 0.08;

  // 2. Pitch-tracked 24-harmonic profile & broadband spectral centroid
  const yinWin = Math.min(2048, Math.max(512, Math.floor(sampleRate * 0.046)));
  const frameHop = Math.max(512, Math.floor((samples.length - ANA_FFT) / 24));
  const avgMag = new Float32Array(ANA_FFT >> 1);
  let magCount = 0;

  const accumHarm = new Float64Array(numHarmonics);
  let harmWeightSum = 0;
  const pitchVotes = new Map<number, number>();
  const pitchList: number[] = [];
  let maxClarity = 0;

  const padded =
    samples.length >= ANA_FFT
      ? samples
      : (() => {
          const p = new Float32Array(ANA_FFT);
          p.set(samples);
          return p;
        })();

  for (let pos = 0; pos + ANA_FFT <= padded.length; pos += frameHop) {
    let sSq = 0;
    for (let i = 0; i < ANA_FFT; i += 4) {
      const v = padded[pos + i];
      sSq += v * v;
    }
    const rms = Math.sqrt(sSq / (ANA_FFT / 4));
    if (rms < activeCutoff) continue;

    const mag = fftMagnitude(padded, pos);
    for (let k = 0; k < avgMag.length; k++) {
      avgMag[k] += mag[k];
    }
    magCount++;

    const yin = fastYinPitch(padded, sampleRate, pos, yinWin);
    if (yin && yin.clarity >= 0.72) {
      if (yin.clarity > maxClarity) maxClarity = yin.clarity;
      pitchList.push(yin.midi);
      pitchVotes.set(yin.midi, (pitchVotes.get(yin.midi) ?? 0) + yin.clarity * rms);

      const binHz = sampleRate / ANA_FFT;
      const frameHarms = new Float64Array(numHarmonics);
      let h1 = 0;
      for (let h = 1; h <= numHarmonics; h++) {
        const targetHz = yin.freq * h;
        if (targetHz >= sampleRate * 0.44) break;
        const tolHz = Math.max(binHz * 1.4, targetHz * 0.035);
        const kLo = Math.max(1, Math.floor((targetHz - tolHz) / binHz));
        const kHi = Math.min(mag.length - 1, Math.ceil((targetHz + tolHz) / binHz));
        let pk = 0;
        for (let k = kLo; k <= kHi; k++) {
          if (mag[k] > pk) pk = mag[k];
        }
        frameHarms[h - 1] = pk;
        if (h === 1) h1 = pk;
      }

      const normBase = Math.max(h1, frameHarms[1] * 0.85, 1e-6);
      const w = yin.clarity * rms;
      for (let h = 0; h < numHarmonics; h++) {
        accumHarm[h] += clamp(frameHarms[h] / normBase, 0, 2.5) * w;
      }
      harmWeightSum += w;
    }
  }

  let bestRoot = rootMidiHint;
  let bestVote = -1;
  for (const [m, v] of pitchVotes.entries()) {
    if (v > bestVote) {
      bestVote = v;
      bestRoot = m;
    }
  }

  // Spectral centroid & mid-high density
  const binHz = sampleRate / ANA_FFT;
  let centNum = 0;
  let centDen = 0;
  let midEnergy = 0;
  let highEnergy = 0;
  if (magCount > 0) {
    for (let k = 1; k < avgMag.length; k++) {
      const hz = k * binHz;
      if (hz < 40 || hz > 12500) continue;
      const e = avgMag[k] / magCount;
      centNum += hz * e;
      centDen += e;
      if (hz >= 140 && hz <= 650) midEnergy += e;
      if (hz > 700 && hz <= 3800) highEnergy += e;
    }
  }
  const spectralCentroidHz = centDen > 1e-6 ? clamp(centNum / centDen, 180, 5800) : 1400;
  const upperRatio = midEnergy > 1e-6 ? highEnergy / midEnergy : 0.45;
  const brightness = clamp((spectralCentroidHz - 320) / 2600, 0.12, 0.96);

  if (harmWeightSum > 1e-6) {
    let maxH = 0;
    for (let h = 0; h < numHarmonics; h++) {
      harmonicAmps[h] = accumHarm[h] / harmWeightSum;
      if (harmonicAmps[h] > maxH) maxH = harmonicAmps[h];
    }
    if (maxH > 1e-5) {
      for (let h = 0; h < numHarmonics; h++) harmonicAmps[h] /= maxH;
    }
  } else {
    // Fallback smooth acoustic harmonic profile matching measured brightness
    for (let h = 0; h < numHarmonics; h++) {
      const k = h + 1;
      harmonicAmps[h] = (1 / Math.pow(k, 1.65 - brightness * 0.8)) * Math.exp(-k * 0.05);
    }
  }

  // Ensure fundamental always anchors warmly so notes stay solid
  harmonicAmps[0] = Math.max(harmonicAmps[0], 0.52);

  // Single-note validation: max 1 distinct onset, steady pitch within <= 2 semitones, max 5.5s
  let minP = 127;
  let maxP = 0;
  for (const p of pitchList) {
    if (p < minP) minP = p;
    if (p > maxP) maxP = p;
  }
  const durationSec = samples.length / sampleRate;
  const isCleanSingleNote =
    durationSec <= 5.5 &&
    onsetIndices.length <= 1 &&
    maxClarity >= 0.78 &&
    pitchList.length >= 2 &&
    maxP - minP <= 2;

  // Estimate warmth/drive from crest factor + dense upper-mid harmonics
  let saturationDrive = 0.06;
  let saturationType: DspChainParams["saturationType"] = "clean";
  if (crestFactor < 3.1 && upperRatio > 0.65) {
    saturationType = "fuzz";
    saturationDrive = clamp(0.32 + (3.1 - crestFactor) * 0.22, 0.28, 0.62);
  } else if (crestFactor < 4.1 && upperRatio > 0.35) {
    saturationType = "tube";
    saturationDrive = clamp(0.16 + (4.1 - crestFactor) * 0.14, 0.14, 0.38);
  } else if (crestFactor < 5.8) {
    saturationType = "tape";
    saturationDrive = clamp(0.06 + (5.8 - crestFactor) * 0.04, 0.05, 0.18);
  }

  const reverbMix = clamp(0.08 + tailRatio * 0.45, 0.08, 0.28);
  const reverbDecaySec = clamp(0.95 + tailRatio * 2.2, 0.85, 2.3);
  const reverbDampingHz = clamp(1200 + brightness * 1400, 1100, 2600);
  const harmonicDecay = isPercussive
    ? clamp(0.42 + sustainLevel * 1.1, 0.3, 1.5)
    : clamp(1.1 + sustainLevel * 1.1, 0.9, 2.4);

  // Extract 32ms high-passed onset micro-transient texture from the cleanest onset
  let attackTransientPcm: Float32Array | null = null;
  const onsetSampleStart = Math.max(0, mainOnsetFrame * envHop - Math.floor(sampleRate * 0.002));
  const transientLen = Math.min(samples.length - onsetSampleStart, Math.floor(sampleRate * 0.036));
  if (transientLen >= Math.floor(sampleRate * 0.015) && activeRms > 0.01) {
    const rawSlice = samples.subarray(onsetSampleStart, onsetSampleStart + transientLen);
    const hp = new Float32Array(transientLen);
    // 1-pole highpass ~480 Hz to isolate pick/bow/hammer texture without pitched low boom
    const rc = 1 / (2 * Math.PI * 480);
    const dt = 1 / sampleRate;
    const alpha = rc / (rc + dt);
    let prevIn = rawSlice[0];
    let prevOut = 0;
    let pk = 0;
    for (let i = 0; i < transientLen; i++) {
      prevOut = alpha * (prevOut + rawSlice[i] - prevIn);
      prevIn = rawSlice[i];
      const env = Math.sin((Math.PI * i) / transientLen);
      const decay = Math.exp((-i / sampleRate) * 75);
      hp[i] = prevOut * env * decay;
      const a = Math.abs(hp[i]);
      if (a > pk) pk = a;
    }
    if (pk > 1e-4) {
      const targetPk = isPercussive ? 0.18 : 0.1;
      const scale = targetPk / pk;
      for (let i = 0; i < transientLen; i++) hp[i] *= scale;
      attackTransientPcm = hp;
    }
  }

  return {
    sampleRate,
    rootMidiNote: bestRoot,
    clarity: maxClarity,
    isCleanSingleNote,
    harmonicAmps,
    envelope: {
      attackSec,
      decaySec,
      sustainLevel,
      releaseSec,
      isPercussive,
    },
    dynamics: {
      spectralCentroidHz,
      brightness,
      harmonicDecay,
      saturationDrive,
      saturationType,
      reverbMix,
      reverbDecaySec,
      reverbDampingHz,
      crestFactor,
    },
    attackTransientPcm,
  };
}

/**
 * Synthesizes a natural multi-partial + organic-transient voice buffer at `midiNote`
 * directly matching `profile.harmonicAmps`, dispersion, attack contour, and micro-texture.
 */
export function renderTimbreVoiceBuffer(
  sampleRate: number,
  midiNote: number,
  profile: ReferenceTimbreProfile,
  durationSec = 2.6
): Float32Array {
  const freq = clamp(440 * Math.pow(2, (midiNote - 69) / 12), 27.5, 4200);
  const len = Math.max(2048, Math.floor(sampleRate * durationSec));
  const out = new Float32Array(len);
  const { harmonicAmps, envelope, dynamics, attackTransientPcm } = profile;

  // Dual-detuned voice phase modulation gives living acoustic richness instead of sterile mono buzzer
  const detuneRatio = envelope.isPercussive ? 1.00055 : 1.0022;
  const detuneMix = envelope.isPercussive ? 0.34 : 0.52;
  const maxHarm = harmonicAmps.length;
  const nyquistSafe = sampleRate * 0.43;

  // Precompute partial decay & slight realistic string stiffness inharmonicity
  const inharmCoeff = envelope.isPercussive ? 0.00028 : 0.00004;
  const baseDecayRate = envelope.isPercussive
    ? clamp(1.35 / Math.max(0.25, envelope.decaySec), 0.5, 3.6)
    : clamp(0.18 / Math.max(0.3, envelope.sustainLevel), 0.12, 0.85);

  const partialFreqs = new Float64Array(maxHarm);
  const partialDamp = new Float64Array(maxHarm);
  const partialPhases = new Float64Array(maxHarm);

  for (let h = 0; h < maxHarm; h++) {
    const k = h + 1;
    const f = freq * k * Math.sqrt(1 + inharmCoeff * k * k);
    partialFreqs[h] = f < nyquistSafe ? f : 0;
    // Upper harmonics naturally attenuate faster than fundamentals
    partialDamp[h] = baseDecayRate * (1 + Math.pow(k - 1, 0.72) * (envelope.isPercussive ? 0.32 : 0.08));
    // Deterministic natural phase scatter avoids artificial sawtooth spike
    partialPhases[h] = ((k * 1.6180339 + midiNote * 0.37) % 1) * Math.PI * 2;
  }

  const attackPitchDrift = !envelope.isPercussive;
  const vibFreq = 4.6 + (midiNote % 5) * 0.15;

  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    const attackMult =
      t < envelope.attackSec
        ? 0.5 - 0.5 * Math.cos((Math.PI * t) / Math.max(0.002, envelope.attackSec))
        : 1;

    // Gentle expressive pitch settle + subtle late vibrato for sustained winds/strings
    let vibratoMult = 1;
    if (attackPitchDrift) {
      const pitchSettle = t < 0.045 ? -0.004 * (1 - t / 0.045) : 0;
      const vibRamp = t > 0.25 ? Math.min(1, (t - 0.25) / 0.45) * 0.0022 * Math.sin(2 * Math.PI * vibFreq * t) : 0;
      vibratoMult = 1 + pitchSettle + vibRamp;
    }

    let sum = 0;
    for (let h = 0; h < maxHarm; h++) {
      const pf = partialFreqs[h];
      if (pf <= 0) break;
      const amp = harmonicAmps[h];
      if (amp < 0.003) continue;
      const env = Math.exp(-t * partialDamp[h]);
      if (env < 0.001) continue;

      const angle1 = 2 * Math.PI * pf * vibratoMult * t + partialPhases[h];
      const angle2 = 2 * Math.PI * pf * detuneRatio * vibratoMult * t + partialPhases[h] + 0.9;
      sum += amp * env * (Math.sin(angle1) + detuneMix * Math.sin(angle2));
    }

    // Subtle organic onset texture sampled from the user's real WAV onset
    if (attackTransientPcm && i < attackTransientPcm.length) {
      sum += attackTransientPcm[i] * 0.72;
    }

    // Gentle warm body saturation when sample is driven/saturated
    if (dynamics.saturationDrive > 0.14) {
      const kDrive = 1 + dynamics.saturationDrive * 2.2;
      sum = Math.tanh(sum * 0.55 * kDrive) / Math.tanh(kDrive * 0.55);
    }

    out[i] = sum * attackMult;
  }

  // Smooth fade-in (2ms) and fade-out (90ms)
  const fadeIn = Math.min(len, Math.floor(sampleRate * 0.002));
  for (let i = 0; i < fadeIn; i++) out[i] *= i / fadeIn;
  const fadeOut = Math.min(len, Math.floor(sampleRate * 0.09));
  for (let i = 0; i < fadeOut; i++) out[len - 1 - i] *= i / fadeOut;

  let peak = 0;
  for (let i = 0; i < len; i++) {
    const a = Math.abs(out[i]);
    if (a > peak) peak = a;
  }
  const scale = peak > 1e-5 ? 0.85 / peak : 1;
  for (let i = 0; i < len; i++) out[i] *= scale;

  return out;
}

/**
 * Conditions an input WAV track to match `profile`'s attack transient character
 * (softening sharp plucks for bowed/pad timbres, or adding crisp pick/hammer snap)
 * and harmonic density BEFORE the 1025-tap ERB spectral envelope ConvolverNode,
 * while preserving 100% of the WAV track's notes, chords, polyphony, and timing.
 */
export function renderConditionedWavBuffer(
  sourceBuffer: AudioBuffer,
  profile: ReferenceTimbreProfile
): AudioBuffer {
  const sr = sourceBuffer.sampleRate;
  const numChannels = Math.min(2, sourceBuffer.numberOfChannels);
  const len = sourceBuffer.length;
  const out = new AudioBuffer({
    length: len,
    numberOfChannels: numChannels,
    sampleRate: sr,
  });

  const isSoftTarget = profile.envelope.attackSec >= 0.032 || (!profile.envelope.isPercussive && profile.envelope.sustainLevel >= 0.65);
  const targetSoftAttackSec = clamp(profile.envelope.attackSec, 0.035, 0.14);

  const alphaFast = Math.exp(-1 / (0.003 * sr));
  const alphaSlow = Math.exp(-1 / (targetSoftAttackSec * sr));
  const alphaRel = Math.exp(-1 / (0.085 * sr));
  const driveAmt = profile.dynamics.saturationDrive;

  for (let ch = 0; ch < numChannels; ch++) {
    const src = sourceBuffer.getChannelData(ch);
    const dst = out.getChannelData(ch);

    let fastEnv = 0;
    let slowEnv = 0;
    let srcPeak = 0;
    let dstPeak = 0;

    for (let i = 0; i < len; i++) {
      const x = src[i];
      const ax = Math.abs(x);
      if (ax > srcPeak) srcPeak = ax;

      fastEnv = ax > fastEnv ? alphaFast * fastEnv + (1 - alphaFast) * ax : alphaRel * fastEnv + (1 - alphaRel) * ax;
      slowEnv = ax > slowEnv ? alphaSlow * slowEnv + (1 - alphaSlow) * ax : alphaRel * slowEnv + (1 - alphaRel) * ax;

      let shaped = x;
      if (isSoftTarget && fastEnv > slowEnv * 1.18 && fastEnv > 1e-4) {
        // Gently soften sharp plucky transients to match bowed/sustained reference attack
        const ratio = clamp((slowEnv * 1.15 + 0.002) / (fastEnv + 0.002), 0.28, 1);
        shaped = x * ratio;
      } else if (profile.envelope.isPercussive && fastEnv > slowEnv * 1.35) {
        // Lightly enhance initial attack snap when reference is percussive
        const boost = clamp(1 + (fastEnv / (slowEnv + 0.01) - 1.35) * 0.25, 1, 1.32);
        shaped = x * boost;
      }

      // Clean velocity-tracked harmonic overtone warmth so upper bands have musical partials for the FIR convolver
      if (driveAmt > 0.06) {
        const k = 1 + driveAmt * 2.8;
        const bias = profile.dynamics.saturationType === "tube" ? 0.04 * driveAmt : 0;
        const norm = Math.tanh(k) || 1;
        shaped = (Math.tanh((shaped + bias) * k) - Math.tanh(bias * k)) / norm;
      }

      dst[i] = shaped;
      const ad = Math.abs(shaped);
      if (ad > dstPeak) dstPeak = ad;
    }

    // Match peak level cleanly to original WAV so level stays consistent before ConvolverNode
    if (dstPeak > 1e-5 && srcPeak > 1e-5) {
      const levelScale = clamp(srcPeak / dstPeak, 0.5, 1.6);
      for (let i = 0; i < len; i++) {
        dst[i] *= levelScale;
      }
    }
  }

  return out;
}

/**
 * Generates a short (~1.8s) representative mono render of the MIDI track's notes
 * using `renderTimbreVoiceBuffer` so `computeSpectralTimbreKernel` compares the actual
 * synthesized MIDI spectrum directly against the uploaded reference WAV.
 */
export function synthesizeReferencePreviewMono(
  notes: Array<{ note: number; durationSec: number; velocity: number }>,
  profile: ReferenceTimbreProfile,
  sampleRate: number
): Float32Array {
  const stepSec = 0.16;
  const maxNotes = Math.min(10, notes.length);
  if (maxNotes === 0) {
    return renderTimbreVoiceBuffer(sampleRate, profile.rootMidiNote, profile, 1.4);
  }

  const stride = Math.max(1, Math.floor(notes.length / maxNotes));
  const chosen: typeof notes = [];
  for (let i = 0; i < notes.length && chosen.length < maxNotes; i += stride) {
    chosen.push(notes[i]);
  }

  const totalSec = chosen.length * stepSec + 0.85;
  const mix = new Float32Array(Math.floor(totalSec * sampleRate));

  chosen.forEach((n, idx) => {
    const noteBuf = renderTimbreVoiceBuffer(sampleRate, n.note, profile, 0.9);
    const startSample = Math.floor(idx * stepSec * sampleRate);
    const gain = clamp(n.velocity / 127, 0.25, 1) * 0.45;
    const copyLen = Math.min(noteBuf.length, mix.length - startSample);
    for (let i = 0; i < copyLen; i++) {
      mix[startSample + i] += noteBuf[i] * gain;
    }
  });

  return mix;
}
