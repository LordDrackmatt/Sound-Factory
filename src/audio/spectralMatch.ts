export interface SpectralMatchBand {
  freqHz: number;
  q: number;
  gainDb: number;
}

const FFT_SIZE = 4096;
const BAND_CENTERS_HZ = [65, 110, 180, 300, 500, 820, 1300, 2100, 3400, 5400, 8200, 12000];
const KERNEL_LEN = 1025; // Odd length symmetric linear-phase FIR (~23.2ms @ 44.1kHz)

const HANN_WINDOW = (() => {
  const w = new Float32Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) {
    w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
  }
  return w;
})();

const KERNEL_BLACKMAN = (() => {
  const w = new Float32Array(KERNEL_LEN);
  for (let i = 0; i < KERNEL_LEN; i++) {
    const x = (2 * Math.PI * i) / (KERNEL_LEN - 1);
    w[i] = 0.42 - 0.5 * Math.cos(x) + 0.08 * Math.cos(2 * x);
  }
  return w;
})();

// 48 ERB/Bark-spaced perceptual band centers covering 45 Hz - 15500 Hz
const TIMBRE_BANDS_HZ = [
  45, 58, 74, 92, 114, 138, 165, 196, 232, 272, 318, 370, 428, 492, 564, 644,
  732, 830, 940, 1060, 1195, 1345, 1510, 1690, 1890, 2110, 2350, 2620, 2915,
  3240, 3600, 3995, 4430, 4910, 5440, 6025, 6670, 7380, 8165, 9030, 9980,
  11030, 12190, 13470, 14880,
];

function fftInPlace(re: Float32Array, im: Float32Array, inverse: boolean) {
  const n = re.length;
  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tmpRe = re[i];
      re[i] = re[j];
      re[j] = tmpRe;
      const tmpIm = im[i];
      im[i] = im[j];
      im[j] = tmpIm;
    }
  }

  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (sign * 2 * Math.PI) / len;
    const wStepRe = Math.cos(angle);
    const wStepIm = Math.sin(angle);

    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < half; k++) {
        const idxEven = i + k;
        const idxOdd = idxEven + half;
        const tRe = wRe * re[idxOdd] - wIm * im[idxOdd];
        const tIm = wRe * im[idxOdd] + wIm * re[idxOdd];

        re[idxOdd] = re[idxEven] - tRe;
        im[idxOdd] = im[idxEven] - tIm;
        re[idxEven] += tRe;
        im[idxEven] += tIm;

        const nextRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextRe;
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

function fftRealMagnitudeSq(frame: Float32Array): Float32Array {
  const n = FFT_SIZE;
  const re = new Float32Array(n);
  const im = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    re[i] = (frame[i] ?? 0) * HANN_WINDOW[i];
  }

  fftInPlace(re, im, false);

  const magSq = new Float32Array(n >> 1);
  for (let k = 0; k < magSq.length; k++) {
    magSq[k] = re[k] * re[k] + im[k] * im[k];
  }
  return magSq;
}

function computeAverageSpectrum(mono: Float32Array): Float32Array {
  if (mono.length < 128) {
    return new Float32Array(FFT_SIZE >> 1);
  }

  const padded =
    mono.length >= FFT_SIZE
      ? mono
      : (() => {
          const tmp = new Float32Array(FFT_SIZE);
          tmp.set(mono);
          return tmp;
        })();

  const hop = Math.max(FFT_SIZE >> 2, Math.floor((padded.length - FFT_SIZE) / 36));
  const frameStats: Array<{ start: number; rms: number }> = [];
  let maxRms = 0;

  for (let pos = 0; pos + FFT_SIZE <= padded.length; pos += hop) {
    let sumSq = 0;
    for (let i = 0; i < FFT_SIZE; i += 4) {
      const s = padded[pos + i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / (FFT_SIZE / 4));
    frameStats.push({ start: pos, rms });
    if (rms > maxRms) maxRms = rms;
  }

  const activeThreshold = Math.max(1e-5, maxRms * 0.12);
  const activeFrames = frameStats.filter((f) => f.rms >= activeThreshold);
  const chosen = activeFrames.length > 0 ? activeFrames : frameStats.slice(0, 1);

  const avgMagSq = new Float32Array(FFT_SIZE >> 1);
  const frameSlice = new Float32Array(FFT_SIZE);

  for (const f of chosen) {
    frameSlice.set(padded.subarray(f.start, f.start + FFT_SIZE));
    const magSq = fftRealMagnitudeSq(frameSlice);
    for (let k = 0; k < avgMagSq.length; k++) {
      avgMagSq[k] += magSq[k];
    }
  }

  const count = Math.max(1, chosen.length);
  for (let k = 0; k < avgMagSq.length; k++) {
    avgMagSq[k] /= count;
  }
  return avgMagSq;
}

function measureBandEnergies(
  avgMagSq: Float32Array,
  sampleRate: number,
  centersHz: number[],
  ratioWidth: number | ((freqHz: number) => number)
): Float64Array {
  const binHz = sampleRate / FFT_SIZE;
  const energies = new Float64Array(centersHz.length);
  let maxBandEnergy = 1e-12;

  for (let i = 0; i < centersHz.length; i++) {
    const center = centersHz[i];
    const width = typeof ratioWidth === "function" ? ratioWidth(center) : ratioWidth;
    const loHz = center / width;
    const hiHz = Math.min(sampleRate * 0.46, center * width);
    const kLo = Math.max(1, Math.floor(loHz / binHz));
    const kHi = Math.min(avgMagSq.length - 1, Math.ceil(hiHz / binHz));

    let sumEnergy = 0;
    let bins = 0;
    for (let k = kLo; k <= kHi; k++) {
      sumEnergy += avgMagSq[k];
      bins++;
    }
    const meanEnergy = bins > 0 ? sumEnergy / bins : 1e-12;
    energies[i] = meanEnergy;
    if (meanEnergy > maxBandEnergy) maxBandEnergy = meanEnergy;
  }

  // Gate ultra-quiet air bands at -48 dB below peak so silence/noise floor is never amplified
  const floor = maxBandEnergy * 1.6e-5;
  for (let i = 0; i < energies.length; i++) {
    if (energies[i] < floor) energies[i] = floor;
  }
  return energies;
}

export function extractMonoFromAudioBuffer(buffer: AudioBuffer): Float32Array {
  const ch0 = buffer.getChannelData(0);
  if (buffer.numberOfChannels < 2) return ch0;
  const ch1 = buffer.getChannelData(1);
  const mono = new Float32Array(ch0.length);
  for (let i = 0; i < ch0.length; i++) {
    mono[i] = (ch0[i] + ch1[i]) * 0.5;
  }
  return mono;
}

export function computeSpectralMatchBands(
  sourceBuffer: AudioBuffer,
  targetSamples: Float32Array,
  targetSampleRate: number
): SpectralMatchBand[] {
  const sourceMono = extractMonoFromAudioBuffer(sourceBuffer);
  const srcAvg = computeAverageSpectrum(sourceMono);
  const refAvg = computeAverageSpectrum(targetSamples);

  const srcE = measureBandEnergies(srcAvg, sourceBuffer.sampleRate, BAND_CENTERS_HZ, 1.28);
  const refE = measureBandEnergies(refAvg, targetSampleRate, BAND_CENTERS_HZ, 1.28);

  const rawDeltas = BAND_CENTERS_HZ.map((_, i) => 10 * Math.log10(refE[i] / srcE[i]));
  const midSlice = rawDeltas.slice(2, 9);
  const meanOffset = midSlice.reduce((a, b) => a + b, 0) / Math.max(1, midSlice.length);

  return BAND_CENTERS_HZ.map((freqHz, i) => {
    const centered = (rawDeltas[i] - meanOffset) * 0.78;
    const maxBoost = freqHz >= 4000 ? 5.5 : 8;
    const gainDb = Math.max(-12, Math.min(maxBoost, centered));
    return {
      freqHz,
      q: 1.15,
      gainDb: Number.isFinite(gainDb) ? Number(gainDb.toFixed(2)) : 0,
    };
  });
}

/**
 * Computes a 1025-tap linear-phase FIR impulse response that strips the original
 * WAV track's spectral coloration and imprints the exact ERB-smoothed formant and
 * tonal envelope of `targetSamples` without inventing notes or adding hiss.
 */
export function computeSpectralTimbreKernel(
  sourceMono: Float32Array,
  sourceSampleRate: number,
  targetSamples: Float32Array,
  targetSampleRate: number,
  outputSampleRate = sourceSampleRate
): Float32Array {
  const srcAvg = computeAverageSpectrum(sourceMono);
  const refAvg = computeAverageSpectrum(targetSamples);

  // Wider smoothing in low frequencies avoids carving notches between the reference
  // sample's root-note harmonics, while preserving crisp formant resolution above 600 Hz.
  const adaptiveWidth = (freqHz: number) =>
    freqHz < 260 ? 1.48 : freqHz < 650 ? 1.26 : 1.13;

  const srcE = measureBandEnergies(srcAvg, sourceSampleRate, TIMBRE_BANDS_HZ, adaptiveWidth);
  const refE = measureBandEnergies(refAvg, targetSampleRate, TIMBRE_BANDS_HZ, adaptiveWidth);

  const bandDbDeltas = new Float64Array(TIMBRE_BANDS_HZ.length);
  let weightedSum = 0;
  let weightTotal = 0;
  let refPeak = 0;
  for (let i = 0; i < refE.length; i++) {
    if (refE[i] > refPeak) refPeak = refE[i];
  }

  for (let i = 0; i < TIMBRE_BANDS_HZ.length; i++) {
    const deltaDb = 10 * Math.log10((refE[i] + 1e-12) / (srcE[i] + 1e-12));
    bandDbDeltas[i] = deltaDb;
    const w = Math.sqrt(Math.max(0, refE[i] / (refPeak + 1e-12)));
    if (TIMBRE_BANDS_HZ[i] >= 110 && TIMBRE_BANDS_HZ[i] <= 4800) {
      weightedSum += deltaDb * w;
      weightTotal += w;
    }
  }
  const offsetDb = weightTotal > 1e-6 ? weightedSum / weightTotal : 0;

  // Lightly smooth low-band deltas so pitch differences between source and sample stay natural
  const smoothedDeltas = new Float64Array(TIMBRE_BANDS_HZ.length);
  for (let i = 0; i < TIMBRE_BANDS_HZ.length; i++) {
    if (TIMBRE_BANDS_HZ[i] < 500 && i > 0 && i < TIMBRE_BANDS_HZ.length - 1) {
      smoothedDeltas[i] =
        0.25 * bandDbDeltas[i - 1] + 0.5 * bandDbDeltas[i] + 0.25 * bandDbDeltas[i + 1];
    } else {
      smoothedDeltas[i] = bandDbDeltas[i];
    }
  }

  const bandGains = new Float64Array(TIMBRE_BANDS_HZ.length);
  for (let i = 0; i < TIMBRE_BANDS_HZ.length; i++) {
    const freqHz = TIMBRE_BANDS_HZ[i];
    const centeredDb = smoothedDeltas[i] - offsetDb;
    const maxBoostDb =
      freqHz >= 9000 ? 1.5 : freqHz >= 4500 ? 4.5 : freqHz >= 2800 ? 9.5 : 16.0;
    const minCutDb = -38.0;
    const clampedDb = Math.max(minCutDb, Math.min(maxBoostDb, centeredDb));
    bandGains[i] = Math.pow(10, clampedDb / 20);
  }

  const n = FFT_SIZE;
  const half = n >> 1;
  const specRe = new Float32Array(n);
  const specIm = new Float32Array(n);
  const outBinHz = outputSampleRate / n;
  const logCenters = TIMBRE_BANDS_HZ.map((f) => Math.log(f));

  for (let k = 0; k <= half; k++) {
    const f = Math.max(25, k * outBinHz);
    const lf = Math.log(f);
    let gain = 1;
    if (lf <= logCenters[0]) {
      gain = bandGains[0] * (k === 0 ? 0.55 : 1);
    } else if (lf >= logCenters[logCenters.length - 1]) {
      gain = bandGains[bandGains.length - 1];
    } else {
      for (let b = 0; b < logCenters.length - 1; b++) {
        if (lf >= logCenters[b] && lf <= logCenters[b + 1]) {
          const t = (lf - logCenters[b]) / (logCenters[b + 1] - logCenters[b]);
          gain = bandGains[b] * (1 - t) + bandGains[b + 1] * t;
          break;
        }
      }
    }
    specRe[k] = gain;
    if (k > 0 && k < half) {
      specRe[n - k] = gain;
    }
  }

  fftInPlace(specRe, specIm, true);

  const kernel = new Float32Array(KERNEL_LEN);
  const halfKernel = (KERNEL_LEN - 1) >> 1;
  for (let i = 0; i < KERNEL_LEN; i++) {
    const srcIdx = (i - halfKernel + n) % n;
    kernel[i] = specRe[srcIdx] * KERNEL_BLACKMAN[i];
  }

  // Loudness calibration weighted across perceptual core band (120 Hz - 5500 Hz)
  // so cutting excess highs or sub-rumble never over-boosts remaining frequencies into the limiter
  const kFftRe = new Float32Array(n);
  const kFftIm = new Float32Array(n);
  kFftRe.set(kernel);
  fftInPlace(kFftRe, kFftIm, false);

  const srcBinHz = sourceSampleRate / n;
  let inEnergy = 0;
  let outEnergy = 0;
  for (let k = 1; k < half; k++) {
    const physHz = k * srcBinHz;
    if (physHz < 110 || physHz > 5800) continue;
    const kernelBin = Math.min(half - 1, Math.max(1, Math.round(physHz / outBinHz)));
    const magSq =
      kFftRe[kernelBin] * kFftRe[kernelBin] + kFftIm[kernelBin] * kFftIm[kernelBin];
    inEnergy += srcAvg[k];
    outEnergy += srcAvg[k] * magSq;
  }

  let normScale =
    outEnergy > 1e-12 && inEnergy > 1e-12
      ? Math.max(0.35, Math.min(1.85, Math.sqrt(inEnergy / outEnergy)))
      : 1;

  // Guard total impulse energy so broadband transients never clip downstream
  let kernelSumSq = 0;
  for (let i = 0; i < KERNEL_LEN; i++) {
    kernelSumSq += kernel[i] * kernel[i];
  }
  const scaledSumSq = kernelSumSq * normScale * normScale;
  if (scaledSumSq > 2.6) {
    normScale *= Math.sqrt(2.6 / scaledSumSq);
  }

  for (let i = 0; i < KERNEL_LEN; i++) {
    kernel[i] *= normScale;
  }

  return kernel;
}
