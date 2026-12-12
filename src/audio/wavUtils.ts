import { MidiNoteEvent, SynthCoreParams } from "../types/audio";
import { getOrCreateAcousticModelBuffer } from "./acousticSynth";

export function audioBufferToWavBlob(buffer: AudioBuffer): Blob {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const sampleRate = buffer.sampleRate;
  const numFrames = buffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  const pcm = new Int16Array(arrayBuffer, 44);
  if (numChannels === 1) {
    const ch0 = buffer.getChannelData(0);
    for (let i = 0; i < numFrames; i++) {
      const s = ch0[i];
      const clamped = s > 1 ? 1 : s < -1 ? -1 : s;
      pcm[i] = clamped < 0 ? (clamped * 0x8000) | 0 : (clamped * 0x7fff) | 0;
    }
  } else {
    const ch0 = buffer.getChannelData(0);
    const ch1 = buffer.getChannelData(1);
    let idx = 0;
    for (let i = 0; i < numFrames; i++) {
      const s0 = ch0[i];
      const c0 = s0 > 1 ? 1 : s0 < -1 ? -1 : s0;
      pcm[idx++] = c0 < 0 ? (c0 * 0x8000) | 0 : (c0 * 0x7fff) | 0;

      const s1 = ch1[i];
      const c1 = s1 > 1 ? 1 : s1 < -1 ? -1 : s1;
      pcm[idx++] = c1 < 0 ? (c1 * 0x8000) | 0 : (c1 * 0x7fff) | 0;
    }
  }

  return new Blob([arrayBuffer], { type: "audio/wav" });
}

export function float32ToWavBytes(samples: Float32Array, sampleRate: number): Uint8Array {
  const numFrames = samples.length;
  const dataSize = numFrames * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  const pcm = new Int16Array(buffer, 44);
  for (let i = 0; i < numFrames; i++) {
    const s = samples[i];
    const clamped = s > 1 ? 1 : s < -1 ? -1 : s;
    pcm[i] = clamped < 0 ? (clamped * 0x8000) | 0 : (clamped * 0x7fff) | 0;
  }

  return new Uint8Array(buffer);
}

export function sliceEnergeticAudioWindow(
  buffer: AudioBuffer,
  maxDurationSec = 4.2
): AudioBuffer {
  if (buffer.duration <= maxDurationSec) {
    return buffer;
  }
  const sr = buffer.sampleRate;
  const ch0 = buffer.getChannelData(0);
  let startSample = 0;
  for (let i = 0; i < ch0.length; i += 64) {
    if (Math.abs(ch0[i]) > 0.015) {
      startSample = Math.max(0, i - Math.floor(sr * 0.02));
      break;
    }
  }
  const length = Math.min(buffer.length - startSample, Math.floor(sr * maxDurationSec));
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const sliced = new AudioBuffer({
    length,
    numberOfChannels: numChannels,
    sampleRate: sr,
  });
  for (let ch = 0; ch < numChannels; ch++) {
    const src = buffer.getChannelData(ch);
    sliced.copyToChannel(src.subarray(startSample, startSample + length), ch);
  }
  return sliced;
}

function writeAscii(view: DataView, offset: number, str: string) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

export function computeWaveformPeaks(buffer: AudioBuffer, bars = 160): number[] {
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
  const blockSize = Math.max(1, Math.floor(ch0.length / bars));
  const peaks: number[] = [];

  for (let i = 0; i < bars; i++) {
    const start = i * blockSize;
    const end = Math.min(ch0.length, start + blockSize);
    let maxVal = 0;
    const step = Math.max(1, Math.floor((end - start) / 64));
    for (let j = start; j < end; j += step) {
      const sample = (Math.abs(ch0[j]) + Math.abs(ch1[j])) * 0.5;
      if (sample > maxVal) maxVal = sample;
    }
    peaks.push(Math.min(1, maxVal));
  }
  return peaks;
}

function detectPitchYin(
  samples: Float32Array,
  sampleRate: number,
  startOffset: number,
  windowSize: number
): { midi: number; clarity: number } | null {
  if (windowSize < 256 || startOffset + windowSize > samples.length) {
    return null;
  }

  // Stride 2 when sampleRate >= 32kHz keeps YIN fast while retaining precision
  const stride = sampleRate >= 32000 ? 2 : 1;
  const effSr = sampleRate / stride;
  const effWin = Math.floor(windowSize / stride);
  const minLag = Math.max(2, Math.floor(effSr / 1400));
  const maxLag = Math.min(Math.floor(effSr / 32), Math.floor(effWin * 0.55));
  if (maxLag <= minLag + 2) return null;

  const halfLen = effWin - maxLag;
  if (halfLen < 32) return null;

  const diff = new Float32Array(maxLag + 1);
  for (let tau = minLag; tau <= maxLag; tau++) {
    let sum = 0;
    for (let j = 0; j < halfLen; j++) {
      const a = samples[startOffset + j * stride];
      const b = samples[startOffset + (j + tau) * stride];
      const d = a - b;
      sum += d * d;
    }
    diff[tau] = sum;
  }

  const cmndf = new Float32Array(maxLag + 1);
  cmndf[0] = 1;
  let runningSum = 0;
  for (let tau = 1; tau <= maxLag; tau++) {
    runningSum += diff[tau];
    cmndf[tau] = runningSum > 1e-9 ? (diff[tau] * tau) / runningSum : 1;
  }

  let bestTau = -1;
  let bestVal = 1;
  const threshold = 0.18;
  for (let tau = minLag + 1; tau < maxLag; tau++) {
    if (cmndf[tau] < threshold) {
      while (tau + 1 < maxLag && cmndf[tau + 1] < cmndf[tau]) {
        tau++;
      }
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

  if (bestTau <= minLag || bestVal > 0.45) {
    return null;
  }

  // Octave disambiguation: only drop an octave if 2*bestTau is genuinely cleaner than bestTau
  const doubleTauCenter = bestTau * 2;
  if (doubleTauCenter + 2 < maxLag) {
    let subTau = doubleTauCenter;
    let subVal = cmndf[doubleTauCenter];
    for (let t = Math.max(minLag, doubleTauCenter - 3); t <= Math.min(maxLag - 1, doubleTauCenter + 3); t++) {
      if (cmndf[t] < subVal) {
        subVal = cmndf[t];
        subTau = t;
      }
    }
    if (subVal < bestVal * 0.78 || (bestVal > 0.1 && subVal < Math.min(0.16, bestVal * 0.96))) {
      bestTau = subTau;
      bestVal = subVal;
    }
  }

  // Parabolic interpolation for fractional lag accuracy
  const s0 = cmndf[bestTau - 1];
  const s1 = cmndf[bestTau];
  const s2 = cmndf[Math.min(maxLag, bestTau + 1)];
  const denom = 2 * (2 * s1 - s2 - s0);
  const shift = Math.abs(denom) > 1e-9 ? (s2 - s0) / denom : 0;
  const refinedTau = bestTau + Math.max(-0.5, Math.min(0.5, shift));

  const freq = effSr / refinedTau;
  if (!Number.isFinite(freq) || freq < 32 || freq > 1600) return null;
  const midi = Math.round(69 + 12 * Math.log2(freq / 440));
  return {
    midi: Math.max(24, Math.min(96, midi)),
    clarity: Math.max(0, 1 - bestVal),
  };
}

export function detectFundamentalMidiNote(samples: Float32Array, sampleRate: number): number {
  const windowSize = Math.min(4096, samples.length);
  if (windowSize < 512) return 60;

  // Skip initial 25ms transient when sample is long enough so pitch reads steady body
  const minOffset = samples.length > sampleRate * 0.25 ? Math.floor(sampleRate * 0.025) : 0;
  const usable = samples.length - minOffset;
  if (usable < windowSize) {
    const res = detectPitchYin(samples, sampleRate, 0, windowSize);
    return res ? res.midi : 60;
  }

  const hop = Math.max(256, Math.floor((usable - windowSize) / 16));
  const candidates: Array<{ start: number; rms: number }> = [];
  let maxRms = 0;

  for (let s = minOffset; s + windowSize <= samples.length; s += hop) {
    let e = 0;
    for (let i = 0; i < windowSize; i += 4) {
      e += samples[s + i] * samples[s + i];
    }
    const rms = Math.sqrt(e / (windowSize / 4));
    candidates.push({ start: s, rms });
    if (rms > maxRms) maxRms = rms;
  }

  const active = candidates.filter((c) => c.rms >= maxRms * 0.28);
  const votes = new Map<number, number>();
  for (const c of active.slice(0, 10)) {
    const res = detectPitchYin(samples, sampleRate, c.start, windowSize);
    if (res && res.clarity >= 0.55) {
      const weight = res.clarity * c.rms;
      votes.set(res.midi, (votes.get(res.midi) ?? 0) + weight);
    }
  }

  if (votes.size === 0) {
    const best = candidates.reduce((a, b) => (b.rms > a.rms ? b : a), candidates[0]);
    const fallback = detectPitchYin(samples, sampleRate, best?.start ?? 0, windowSize);
    return fallback ? fallback.midi : 60;
  }

  let bestMidi = 60;
  let bestScore = -1;
  for (const [midi, score] of votes.entries()) {
    if (score > bestScore) {
      bestScore = score;
      bestMidi = midi;
    }
  }
  return bestMidi;
}

/**
 * Extracts exact decoded audio channels (preserving stereo & original levels/timbre)
 * trimming only pure digital silence at the start/end without amplitude normalization.
 */
export function extractExactSampleChannels(buffer: AudioBuffer, maxSec = 12): Float32Array[] {
  const sr = buffer.sampleRate;
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const channels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(buffer.getChannelData(c));
  }

  const totalLen = buffer.length;
  let maxPeak = 0;
  const scanStep = Math.max(1, Math.floor(totalLen / 120000));
  for (let i = 0; i < totalLen; i += scanStep) {
    let peak = Math.abs(channels[0][i]);
    if (channels[1]) peak = Math.max(peak, Math.abs(channels[1][i]));
    if (peak > maxPeak) maxPeak = peak;
  }

  let startIdx = 0;
  const startThreshold = Math.max(0.0015, Math.min(0.025, maxPeak * 0.045));
  for (let i = 0; i < totalLen; i++) {
    let peak = Math.abs(channels[0][i]);
    if (channels[1]) peak = Math.max(peak, Math.abs(channels[1][i]));
    if (peak > startThreshold) {
      startIdx = Math.max(0, i - Math.floor(sr * 0.008));
      break;
    }
  }

  const maxLen = Math.min(totalLen - startIdx, Math.floor(sr * maxSec));
  let endIdx = startIdx + maxLen;
  const endThreshold = Math.max(0.0005, Math.min(0.008, maxPeak * 0.01));
  const minEndIdx = startIdx + Math.min(maxLen, Math.floor(sr * 0.08));
  while (endIdx > minEndIdx) {
    const idx = endIdx - 1;
    let peak = Math.abs(channels[0][idx]);
    if (channels[1]) peak = Math.max(peak, Math.abs(channels[1][idx]));
    if (peak > endThreshold) {
      endIdx = Math.min(startIdx + maxLen, idx + Math.floor(sr * 0.04));
      break;
    }
    endIdx--;
  }

  const outLen = Math.max(1, endIdx - startIdx);
  const fadeIn = Math.min(outLen, Math.floor(sr * 0.0015));
  const wasTruncated = endIdx < totalLen - Math.floor(sr * 0.05);
  const fadeOut = wasTruncated
    ? Math.min(outLen, Math.floor(sr * 0.025))
    : Math.min(outLen, Math.floor(sr * 0.004));

  return channels.map((ch) => {
    const copy = ch.slice(startIdx, startIdx + outLen);
    for (let i = 0; i < fadeIn; i++) {
      copy[i] *= i / fadeIn;
    }
    for (let i = 0; i < fadeOut; i++) {
      copy[copy.length - 1 - i] *= i / fadeOut;
    }
    return copy;
  });
}

export function extractCleanSampleRegion(buffer: AudioBuffer, maxSec = 3.2): Float32Array {
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
  const sr = buffer.sampleRate;
  const mono = new Float32Array(ch0.length);
  for (let i = 0; i < ch0.length; i++) {
    mono[i] = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
  }

  // Trim leading silence below -42 dB
  let startIdx = 0;
  const threshold = 0.008;
  for (let i = 0; i < mono.length; i++) {
    if (Math.abs(mono[i]) > threshold) {
      startIdx = Math.max(0, i - Math.floor(sr * 0.005));
      break;
    }
  }

  const maxLen = Math.min(mono.length - startIdx, Math.floor(sr * maxSec));
  const slice = mono.slice(startIdx, startIdx + maxLen);

  // Normalize peak to 0.92
  let peak = 0;
  for (let i = 0; i < slice.length; i++) {
    const a = Math.abs(slice[i]);
    if (a > peak) peak = a;
  }
  const scale = peak > 0.0001 ? 0.92 / peak : 1;
  for (let i = 0; i < slice.length; i++) {
    slice[i] *= scale;
  }

  // Smooth fade-in (3ms) and fade-out (45ms)
  const fadeIn = Math.min(slice.length, Math.floor(sr * 0.003));
  for (let i = 0; i < fadeIn; i++) {
    slice[i] *= i / fadeIn;
  }
  const fadeOut = Math.min(slice.length, Math.floor(sr * 0.045));
  for (let i = 0; i < fadeOut; i++) {
    slice[slice.length - 1 - i] *= i / fadeOut;
  }

  return slice;
}

function medianNumber(values: number[]): number {
  if (values.length === 0) return 60;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

const ONSET_FFT_N = 4096;
const ONSET_HANN = (() => {
  const w = new Float32Array(ONSET_FFT_N);
  for (let i = 0; i < ONSET_FFT_N; i++) {
    w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (ONSET_FFT_N - 1)));
  }
  return w;
})();

function computeFftMag(samples: Float32Array, startOffset: number): Float32Array {
  const n = ONSET_FFT_N;
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  const avail = Math.max(0, Math.min(n, samples.length - startOffset));
  for (let i = 0; i < avail; i++) {
    re[i] = samples[startOffset + i] * ONSET_HANN[i];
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
      const tmp = re[i];
      re[i] = re[j];
      re[j] = tmp;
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

function detectOnsetSpectralPitch(
  samples: Float32Array,
  sampleRate: number,
  onsetSec: number
): number | null {
  const onsetSample = Math.max(0, Math.floor(onsetSec * sampleRate));
  const currOffset = Math.min(
    Math.max(0, samples.length - ONSET_FFT_N),
    onsetSample + Math.floor(sampleRate * 0.008)
  );
  if (currOffset + ONSET_FFT_N > samples.length) return null;

  const currMag = computeFftMag(samples, currOffset);
  const diffMag = new Float32Array(currMag.length);
  const prevGap = Math.floor(sampleRate * 0.095);

  if (onsetSample >= prevGap) {
    const prevMag = computeFftMag(samples, onsetSample - prevGap);
    for (let k = 1; k < diffMag.length; k++) {
      diffMag[k] = Math.max(0, currMag[k] - prevMag[k] * 0.85);
    }
  } else {
    diffMag.set(currMag);
  }

  const binHz = sampleRate / ONSET_FFT_N;
  const binEnergyAt = (hz: number): number => {
    const exactBin = hz / binHz;
    const lo = Math.max(1, Math.floor(exactBin));
    const hi = Math.min(diffMag.length - 1, lo + 1);
    const frac = exactBin - lo;
    return diffMag[lo] * (1 - frac) + diffMag[hi] * frac;
  };

  let bestMidi: number | null = null;
  let bestScore = 0;
  for (let m = 36; m <= 84; m++) {
    const f0 = 440 * Math.pow(2, (m - 69) / 12);
    const e1 = binEnergyAt(f0);
    const e2 = binEnergyAt(f0 * 2);
    const e3 = binEnergyAt(f0 * 3);
    // Prevent subharmonic octave errors: fundamental must have real energy relative to 2nd harmonic
    if (e1 < e2 * 0.45 && e1 < e3 * 0.45) continue;
    const score = e1 + 0.45 * e2 + 0.22 * e3;
    if (score > bestScore) {
      bestScore = score;
      bestMidi = m;
    }
  }

  return bestScore > 0.5 ? bestMidi : null;
}

export function extractMidiNotesFromAudio(buffer: AudioBuffer): MidiNoteEvent[] {
  const sr = buffer.sampleRate;
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
  const mono = new Float32Array(ch0.length);

  let sumSqCh0 = 0;
  let sumSqMix = 0;
  let dcSum = 0;
  for (let i = 0; i < ch0.length; i++) {
    const m = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
    mono[i] = m;
    dcSum += m;
    if ((i & 7) === 0) {
      sumSqCh0 += ch0[i] * ch0[i];
      sumSqMix += m * m;
    }
  }

  // Fallback to left channel if L/R are phase-inverted and cancel out in mono sum
  if (ch1 && sumSqCh0 > 1e-6 && sumSqMix < sumSqCh0 * 0.08) {
    dcSum = 0;
    for (let i = 0; i < ch0.length; i++) {
      mono[i] = ch0[i];
      dcSum += ch0[i];
    }
  }

  const dcMean = mono.length > 0 ? dcSum / mono.length : 0;
  if (Math.abs(dcMean) > 1e-4) {
    for (let i = 0; i < mono.length; i++) {
      mono[i] -= dcMean;
    }
  }

  const hopSec = 0.012;
  const hopSamples = Math.max(128, Math.floor(sr * hopSec));
  const onsetWinSamples = Math.max(256, Math.floor(sr * 0.016));
  const yinWinSamples = Math.min(2048, Math.max(512, Math.floor(sr * 0.046)));

  const frameRmsList: number[] = [];
  let globalMaxRms = 0;

  for (let pos = 0; pos + onsetWinSamples <= mono.length; pos += hopSamples) {
    let sumSq = 0;
    for (let i = 0; i < onsetWinSamples; i += 2) {
      const s = mono[pos + i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / (onsetWinSamples / 2));
    frameRmsList.push(rms);
    if (rms > globalMaxRms) globalMaxRms = rms;
  }

  if (globalMaxRms < 0.0015 || frameRmsList.length === 0) {
    return [];
  }

  const nonSilentRms = frameRmsList.filter((r) => r >= Math.max(0.002, globalMaxRms * 0.02));
  const medianRms = nonSilentRms.length > 0 ? medianNumber(nonSilentRms) : globalMaxRms;
  const refRms = Math.min(globalMaxRms, Math.max(medianRms * 2.4, globalMaxRms * 0.3));
  const activeThreshold = Math.max(0.003, refRms * 0.09);
  const releaseThreshold = activeThreshold * 0.45;
  const notes: MidiNoteEvent[] = [];

  let isActive = false;
  let activeStart = 0;
  let activePeak = 0;
  let segPitches: number[] = [];
  let segMaxClarity = 0;
  let pendingChangePitch: number | null = null;
  let pendingChangeCount = 0;
  let trailingRms = 0;
  let lastReliablePitch = 60;

  const commitNote = (endSec: number) => {
    if (!isActive) return;
    const dur = endSec - activeStart;
    if (dur >= 0.04) {
      const yinPitch = segPitches.length > 0 ? medianNumber(segPitches) : null;
      let chosenPitch: number;
      if (yinPitch !== null && segMaxClarity >= 0.86 && yinPitch >= 36) {
        chosenPitch = yinPitch;
      } else {
        const specPitch = detectOnsetSpectralPitch(mono, sr, activeStart);
        chosenPitch = specPitch ?? yinPitch ?? lastReliablePitch;
      }
      lastReliablePitch = chosenPitch;
      const vel = Math.max(
        45,
        Math.min(120, Math.round((activePeak / globalMaxRms) * 112))
      );
      notes.push({
        note: chosenPitch,
        velocity: vel,
        startSec: activeStart,
        durationSec: Math.max(0.08, dur),
        channel: 0,
        trackIndex: 0,
      });
    }
    isActive = false;
    segPitches = [];
    segMaxClarity = 0;
    pendingChangePitch = null;
    pendingChangeCount = 0;
  };

  for (let f = 0; f < frameRmsList.length; f++) {
    const pos = f * hopSamples;
    const timeSec = pos / sr;
    const rms = frameRmsList[f];

    if (!isActive) {
      if (rms >= activeThreshold) {
        isActive = true;
        activeStart = timeSec;
        activePeak = rms;
        segPitches = [];
        segMaxClarity = 0;
        pendingChangePitch = null;
        pendingChangeCount = 0;
      }
      trailingRms = trailingRms * 0.6 + rms * 0.4;
      continue;
    }

    if (rms < releaseThreshold) {
      commitNote(timeSec);
      trailingRms = trailingRms * 0.6 + rms * 0.4;
      continue;
    }

    // Genuine amplitude surge onset (>= 140ms after previous note start)
    const isReattack =
      rms > trailingRms * 1.42 &&
      rms - trailingRms > activeThreshold * 1.35 &&
      timeSec - activeStart >= 0.14;

    if (isReattack) {
      commitNote(timeSec);
      isActive = true;
      activeStart = timeSec;
      activePeak = rms;
      segPitches = [];
      segMaxClarity = 0;
      pendingChangePitch = null;
      pendingChangeCount = 0;
      trailingRms = rms;
      continue;
    }

    activePeak = Math.max(activePeak, rms);

    // Sample YIN only after initial 22ms attack transient and while energy is in steady body
    const sinceOnset = timeSec - activeStart;
    if (
      sinceOnset >= 0.022 &&
      rms >= activePeak * 0.26 &&
      pos + yinWinSamples <= mono.length
    ) {
      const yin = detectPitchYin(mono, sr, pos, yinWinSamples);
      if (yin && yin.clarity >= 0.66) {
        if (yin.clarity > segMaxClarity) segMaxClarity = yin.clarity;
        const currentPitch = yin.midi;
        const currentMedian = segPitches.length > 0 ? medianNumber(segPitches) : null;
        if (currentMedian === null || Math.abs(currentPitch - currentMedian) <= 1) {
          segPitches.push(currentPitch);
          pendingChangePitch = null;
          pendingChangeCount = 0;
        } else {
          const interval = Math.abs(currentPitch - currentMedian);
          // Ignore brief harmonic/octave overtone jumps (octave or fifth) during a decaying note
          const isLikelyOvertone = interval === 12 || interval === 7 || interval === 19;
          if (!isLikelyOvertone && yin.clarity >= 0.72) {
            if (pendingChangePitch !== null && Math.abs(currentPitch - pendingChangePitch) <= 1) {
              pendingChangeCount++;
            } else {
              pendingChangePitch = currentPitch;
              pendingChangeCount = 1;
            }
            if (pendingChangeCount >= 5 && sinceOnset >= 0.16) {
              const splitSec = timeSec - hopSec * 4;
              commitNote(splitSec);
              isActive = true;
              activeStart = splitSec;
              activePeak = rms;
              segPitches = [currentPitch];
              segMaxClarity = yin.clarity;
              pendingChangePitch = null;
              pendingChangeCount = 0;
            }
          }
        }
      }
    }

    trailingRms = trailingRms * 0.72 + rms * 0.28;
  }

  commitNote(buffer.duration);

  if (notes.length > 1) {
    const medianPitch = medianNumber(notes.map((n) => n.note));
    return notes.map((n) => {
      let adjusted = n.note;
      while (adjusted - medianPitch > 15) adjusted -= 12;
      while (adjusted - medianPitch < -15) adjusted += 12;
      return { ...n, note: adjusted };
    });
  }

  return notes;
}

export async function createDemoWavBuffer(): Promise<AudioBuffer> {
  const sampleRate = 44100;
  const durationSec = 6.8;
  const offline = new OfflineAudioContext(2, Math.floor(sampleRate * durationSec), sampleRate);

  const acousticCore: SynthCoreParams = {
    osc1Wave: "triangle",
    osc2Wave: "sine",
    osc2DetuneCents: 4,
    osc2Mix: 0.25,
    subMix: 0.1,
    pluckBrightness: 0.56,
    harmonicDecay: 0.85,
    noiseBurst: 0.02,
    attackSec: 0.005,
    decaySec: 0.9,
    sustainLevel: 0.3,
    releaseSec: 0.75,
    vibratoRateHz: 0,
    vibratoDepthCents: 0,
  };

  // Warm wood lowpass & subtle room warmth
  const masterGain = offline.createGain();
  masterGain.gain.value = 0.75;
  masterGain.connect(offline.destination);

  // Expressive plucked acoustic guitar arpeggio in A minor (Am - F - C - G)
  const midiNotes = [
    45, 52, 57, 60, 64, 60, 57, 52,
    41, 48, 53, 57, 60, 57, 53, 48,
    48, 55, 60, 64, 67, 64, 60, 55,
    43, 50, 55, 59, 62, 59, 55, 50,
  ];
  const stepSec = 0.19;

  midiNotes.forEach((midi, idx) => {
    const isBassThumb = idx % 8 === 0;
    const isPeak = idx % 8 === 4;
    const humanShift = (((idx * 23) % 7) - 3) * 0.0025;
    const start = Math.max(0.02, 0.08 + idx * stepSec + humanShift);
    const velNorm = isBassThumb ? 0.86 : isPeak ? 0.78 : 0.62 + ((idx % 3) * 0.05);

    const modelBuf = getOrCreateAcousticModelBuffer(
      offline,
      "acoustic_pluck",
      midi,
      acousticCore,
      false
    );
    if (!modelBuf) return;

    const src = offline.createBufferSource();
    src.buffer = modelBuf.buffer;
    src.playbackRate.setValueAtTime(Math.pow(2, (midi - modelBuf.rootMidi) / 12), start);

    const filter = offline.createBiquadFilter();
    filter.type = "lowpass";
    filter.Q.value = 0.7;
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    filter.frequency.setValueAtTime(Math.min(7200, freq * (4.5 + velNorm * 3.0)), start);
    filter.frequency.exponentialRampToValueAtTime(Math.max(420, freq * 1.9), start + 0.75);

    const amp = offline.createGain();
    amp.gain.setValueAtTime(0.0001, start);
    amp.gain.linearRampToValueAtTime(velNorm * 0.78, start + 0.005);
    amp.gain.setTargetAtTime(0.0008, start + (isBassThumb ? 0.85 : 0.55), 0.32);

    const panner = offline.createStereoPanner();
    panner.pan.value = ((midi - 56) / 24) * 0.28;

    src.connect(filter);
    filter.connect(amp);
    amp.connect(panner);
    panner.connect(masterGain);

    src.start(start);
    src.stop(start + 1.45);
  });

  return offline.startRendering();
}

export function midiNoteToName(midi: number): string {
  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const octave = Math.floor(midi / 12) - 1;
  return `${names[((midi % 12) + 12) % 12]}${octave}`;
}

export function downsampleMonoPcm(
  samples: Float32Array,
  fromRate: number,
  toRate = 22050
): Float32Array {
  if (fromRate <= toRate || samples.length < 2) {
    return samples;
  }
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = samples[idx] ?? 0;
    const s1 = samples[Math.min(samples.length - 1, idx + 1)] ?? s0;
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}
