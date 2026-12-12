import {
  DspChainParams,
  ParsedMidiFile,
  ReferenceAudioSample,
  SoundDesignPatch,
  SoundFontSampleZone,
  SynthCoreParams,
} from "../types/audio";
import {
  AcousticModelHint,
  getAcousticPeriodicWave,
  getOrCreateAcousticModelBuffer,
  inferAcousticModel,
} from "./acousticSynth";
import { SpectralMatchBand } from "./spectralMatch";
import { ReferenceTimbreProfile, renderTimbreVoiceBuffer } from "./timbreAnalyzer";
import { extractCleanSampleRegion } from "./wavUtils";

export const DEFAULT_DSP_CHAIN: DspChainParams = {
  pitchShiftSemitones: 0,
  fineTuneCents: 0,
  filterType: "lowpass",
  filterCutoffHz: 5200,
  filterResonanceQ: 1.0,
  lowGainDb: 0,
  midFreqHz: 1100,
  midGainDb: 0,
  highGainDb: 0,
  saturationDrive: 0.08,
  saturationType: "tape",
  chorusRateHz: 0.7,
  chorusDepthMs: 2.8,
  chorusMix: 0.14,
  tremoloRateHz: 3.0,
  tremoloDepth: 0,
  delayTimeMs: 320,
  delayFeedback: 0.22,
  delayMix: 0.12,
  reverbDecaySec: 1.9,
  reverbDampingHz: 2000,
  reverbMix: 0.24,
  outputGainDb: 0,
};

export const DEFAULT_SYNTH_CORE: SynthCoreParams = {
  osc1Wave: "triangle",
  osc2Wave: "sawtooth",
  osc2DetuneCents: 4,
  osc2Mix: 0.28,
  subMix: 0.1,
  pluckBrightness: 0.55,
  harmonicDecay: 0.65,
  noiseBurst: 0,
  attackSec: 0.008,
  decaySec: 0.42,
  sustainLevel: 0.35,
  releaseSec: 0.45,
  vibratoRateHz: 4.5,
  vibratoDepthCents: 3,
};

export const TRANSPARENT_DSP_CHAIN: DspChainParams = {
  pitchShiftSemitones: 0,
  fineTuneCents: 0,
  filterType: "lowpass",
  filterCutoffHz: 18000,
  filterResonanceQ: 0.7,
  lowGainDb: 0,
  midFreqHz: 1000,
  midGainDb: 0,
  highGainDb: 0,
  saturationDrive: 0,
  saturationType: "clean",
  chorusRateHz: 0.5,
  chorusDepthMs: 0,
  chorusMix: 0,
  tremoloRateHz: 2.0,
  tremoloDepth: 0,
  delayTimeMs: 320,
  delayFeedback: 0,
  delayMix: 0,
  reverbDecaySec: 1.5,
  reverbDampingHz: 2400,
  reverbMix: 0,
  outputGainDb: 0,
};

export const TRANSPARENT_SYNTH_CORE: SynthCoreParams = {
  osc1Wave: "triangle",
  osc2Wave: "sine",
  osc2DetuneCents: 0,
  osc2Mix: 0,
  subMix: 0,
  pluckBrightness: 0.8,
  harmonicDecay: 1.2,
  noiseBurst: 0,
  attackSec: 0.002,
  decaySec: 0.5,
  sustainLevel: 1.0,
  releaseSec: 0.45,
  vibratoRateHz: 0,
  vibratoDepthCents: 0,
};

export function isTransparentDsp(dsp: DspChainParams): boolean {
  return (
    dsp.pitchShiftSemitones === 0 &&
    Math.abs(dsp.fineTuneCents) < 1 &&
    dsp.filterType === "lowpass" &&
    dsp.filterCutoffHz >= 15000 &&
    Math.abs(dsp.lowGainDb) < 0.1 &&
    Math.abs(dsp.midGainDb) < 0.1 &&
    Math.abs(dsp.highGainDb) < 0.1 &&
    dsp.saturationDrive < 0.02 &&
    dsp.chorusMix < 0.02 &&
    dsp.tremoloDepth < 0.02 &&
    dsp.delayMix < 0.02 &&
    dsp.reverbMix < 0.02 &&
    Math.abs(dsp.outputGainDb) < 0.1
  );
}

export function createSaturationCurve(
  drive: number,
  type: DspChainParams["saturationType"]
): Float32Array<ArrayBuffer> {
  const n = 2048;
  const buffer = new ArrayBuffer(n * 4);
  const curve = new Float32Array(buffer);
  const amount = Math.max(0, Math.min(1, drive));

  if (type === "clean" || amount < 0.01) {
    for (let i = 0; i < n; i++) {
      curve[i] = (i * 2) / n - 1;
    }
    return curve;
  }

  const evalShape = (x: number): number => {
    if (type === "fuzz") {
      // Tight high-gain solid-state / metal diode crunch with controlled 2nd+odd harmonics
      const k = 3.2 + amount * 16.5;
      const asym = x + 0.18 * amount * x * x;
      const stage1 = Math.tanh(asym * k);
      const stage2 = Math.tanh(stage1 * (1.2 + amount * 1.4));
      return stage2;
    }
    if (type === "tube") {
      const k = 1.4 + amount * 7.8;
      const bias = 0.06 * amount;
      return Math.tanh((x + bias) * k);
    }
    const k = 1.1 + amount * 3.6;
    return Math.tanh(x * k);
  };

  const zeroDc = evalShape(0);
  const posMax = evalShape(1) - zeroDc;
  const negMin = evalShape(-1) - zeroDc;
  const norm = Math.max(Math.abs(posMax), Math.abs(negMin), 1e-4);

  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = Math.max(-1, Math.min(1, (evalShape(x) - zeroDc) / norm));
  }
  return curve;
}

export interface DspGraphHandle {
  input: GainNode;
  output: GainNode;
  updateParams: (
    dsp: DspChainParams,
    bypass: boolean,
    matchBands?: SpectralMatchBand[] | null,
    timbreKernel?: Float32Array | null
  ) => void;
  cleanup: () => void;
}

const MATCH_EQ_FREQS = [65, 110, 180, 300, 500, 820, 1300, 2100, 3400, 5400, 8200, 12000];

// Flutter-free Diffused Algorithmic Stereo Reverb:
// 4-tap early diffuser -> warm lowpass -> 4 cross-coupled damped delay lines
export function buildDspGraph(
  ctx: BaseAudioContext,
  initialDsp: DspChainParams,
  initialBypass: boolean,
  isOffline = false,
  initialMatchBands: SpectralMatchBand[] | null = null,
  initialTimbreKernel: Float32Array | null = null
): DspGraphHandle {
  const input = ctx.createGain();
  const output = ctx.createGain();

  const dcBlock = ctx.createBiquadFilter();
  dcBlock.type = "highpass";
  dcBlock.frequency.value = 24;

  const timbreConvolver = ctx.createConvolver();
  timbreConvolver.normalize = false;
  const timbreBypassGain = ctx.createGain();
  timbreBypassGain.gain.value = 1;
  const timbreWetGain = ctx.createGain();
  timbreWetGain.gain.value = 0;

  const matchFilters = MATCH_EQ_FREQS.map((freq) => {
    const f = ctx.createBiquadFilter();
    f.type = "peaking";
    f.frequency.value = freq;
    f.Q.value = 1.15;
    f.gain.value = 0;
    return f;
  });

  const lowEq = ctx.createBiquadFilter();
  lowEq.type = "lowshelf";
  lowEq.frequency.value = 160;

  const midEq = ctx.createBiquadFilter();
  midEq.type = "peaking";
  midEq.Q.value = 1.0;

  const highEq = ctx.createBiquadFilter();
  highEq.type = "highshelf";
  highEq.frequency.value = 4200;

  const toneFilter = ctx.createBiquadFilter();

  const shaper = ctx.createWaveShaper();
  shaper.oversample = "none";

  const antiFizz = ctx.createBiquadFilter();
  antiFizz.type = "lowpass";
  antiFizz.frequency.value = 12000;
  antiFizz.Q.value = 0.5;

  // Tremolo
  const tremoloGain = ctx.createGain();
  tremoloGain.gain.value = 1;
  const tremoloLfo = ctx.createOscillator();
  tremoloLfo.frequency.value = 2;
  const tremoloDepthGain = ctx.createGain();
  tremoloDepthGain.gain.value = 0;
  tremoloLfo.connect(tremoloDepthGain);
  tremoloDepthGain.connect(tremoloGain.gain);
  tremoloLfo.start(0);

  // Chorus
  const chorusDry = ctx.createGain();
  chorusDry.gain.value = 1;
  const chorusWet = ctx.createGain();
  chorusWet.gain.value = 0;
  const chorusDelay = ctx.createDelay(0.06);
  chorusDelay.delayTime.value = 0.021;
  const chorusLfo = ctx.createOscillator();
  chorusLfo.frequency.value = 0.5;
  const chorusLfoGain = ctx.createGain();
  chorusLfoGain.gain.value = 0;
  chorusLfo.connect(chorusLfoGain);
  chorusLfoGain.connect(chorusDelay.delayTime);
  chorusLfo.start(0);

  // Dark Tape Delay (min 150ms so no metallic flutter/cricket)
  const delayDry = ctx.createGain();
  delayDry.gain.value = 1;
  const delayWet = ctx.createGain();
  delayWet.gain.value = 0;
  const delayNode = ctx.createDelay(1.5);
  delayNode.delayTime.value = 0.32;
  const delayFb = ctx.createGain();
  delayFb.gain.value = 0;
  const delayDamp = ctx.createBiquadFilter();
  delayDamp.type = "lowpass";
  delayDamp.frequency.value = 1600;
  delayDamp.Q.value = 0.5;
  delayNode.connect(delayDamp);
  delayDamp.connect(delayFb);
  delayFb.connect(delayNode);

  // Pre-diffused Algorithmic Stereo Reverb (eliminates discrete comb-filter chirping)
  const reverbDry = ctx.createGain();
  const reverbWet = ctx.createGain();
  const revDiffuserIn = ctx.createGain();
  const revDiffuserSum = ctx.createGain();

  // 4 micro-taps smear sharp transients before entering the tank
  const earlyTaps = [0.0073, 0.0131, 0.0197, 0.0241];
  const earlyTapNodes: AudioNode[] = [];
  earlyTaps.forEach((tapSec) => {
    const tapDelay = ctx.createDelay(0.05);
    tapDelay.delayTime.value = tapSec;
    const tapGain = ctx.createGain();
    tapGain.gain.value = 0.25;
    revDiffuserIn.connect(tapDelay);
    tapDelay.connect(tapGain);
    tapGain.connect(revDiffuserSum);
    earlyTapNodes.push(tapDelay, tapGain);
  });

  const revPreFilter = ctx.createBiquadFilter();
  revPreFilter.type = "lowpass";
  revPreFilter.frequency.value = 2000;
  revPreFilter.Q.value = 0.5;
  revDiffuserSum.connect(revPreFilter);

  const tankTimes = [0.0531, 0.0677, 0.0833, 0.1019];
  const tankNodes: Array<{
    delaySec: number;
    delayNode: DelayNode;
    fbGain: GainNode;
    dampFilter: BiquadFilterNode;
    outTap: GainNode;
  }> = [];
  const revMerger = ctx.createChannelMerger(2);

  tankTimes.forEach((delaySec, idx) => {
    const d = ctx.createDelay(0.16);
    d.delayTime.value = delaySec;
    const damp = ctx.createBiquadFilter();
    damp.type = "lowpass";
    damp.frequency.value = 1800;
    damp.Q.value = 0.5;
    const fb = ctx.createGain();
    fb.gain.value = 0;

    revPreFilter.connect(d);
    d.connect(damp);
    damp.connect(fb);

    const outTap = ctx.createGain();
    outTap.gain.value = idx % 2 === 0 ? 0.34 : -0.34;
    damp.connect(outTap);
    outTap.connect(revMerger, 0, idx % 2);

    tankNodes.push({ delaySec, delayNode: d, fbGain: fb, dampFilter: damp, outTap });
  });

  // Cross-couple tank lines (0->1->2->3->0) for smooth diffuse stereo tail with zero periodic buzz
  for (let i = 0; i < tankNodes.length; i++) {
    const next = tankNodes[(i + 1) % tankNodes.length];
    tankNodes[i].fbGain.connect(next.delayNode);
  }

  // Master safety dynamics & output gain
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -12;
  compressor.knee.value = 18;
  compressor.ratio.value = 3.0;
  compressor.attack.value = 0.008;
  compressor.release.value = 0.18;

  const masterGain = ctx.createGain();
  masterGain.gain.value = 1;
  const dryBypassGain = ctx.createGain();
  dryBypassGain.gain.value = 1;
  const wetChainGain = ctx.createGain();
  wetChainGain.gain.value = 0;
  const sumBus = ctx.createGain();
  sumBus.gain.value = 1;
  const safetyLimiter = ctx.createDynamicsCompressor();
  safetyLimiter.threshold.value = -1.0;
  safetyLimiter.knee.value = 3;
  safetyLimiter.ratio.value = 12;
  safetyLimiter.attack.value = 0.001;
  safetyLimiter.release.value = 0.08;

  const chorusSum = ctx.createGain();
  const delaySum = ctx.createGain();

  const allNodes: AudioNode[] = [
    input,
    dcBlock,
    timbreConvolver,
    timbreBypassGain,
    timbreWetGain,
    lowEq,
    midEq,
    highEq,
    toneFilter,
    shaper,
    antiFizz,
    tremoloGain,
    tremoloDepthGain,
    chorusDry,
    chorusWet,
    chorusDelay,
    chorusLfoGain,
    chorusSum,
    delayDry,
    delayWet,
    delayNode,
    delayFb,
    delayDamp,
    delaySum,
    reverbDry,
    reverbWet,
    revDiffuserIn,
    revDiffuserSum,
    revPreFilter,
    revMerger,
    compressor,
    masterGain,
    dryBypassGain,
    wetChainGain,
    sumBus,
    safetyLimiter,
    output,
    ...matchFilters,
  ];

  // Connect graph once
  input.connect(dryBypassGain);
  dryBypassGain.connect(sumBus);

  input.connect(dcBlock);
  dcBlock.connect(shaper);
  shaper.connect(timbreBypassGain);
  shaper.connect(timbreConvolver);
  timbreConvolver.connect(timbreWetGain);

  const eqEntry = matchFilters[0] ?? lowEq;
  timbreBypassGain.connect(eqEntry);
  timbreWetGain.connect(eqEntry);

  if (matchFilters.length > 0) {
    for (let i = 0; i < matchFilters.length - 1; i++) {
      matchFilters[i].connect(matchFilters[i + 1]);
    }
    matchFilters[matchFilters.length - 1].connect(lowEq);
  }
  lowEq.connect(midEq);
  midEq.connect(highEq);
  highEq.connect(toneFilter);
  toneFilter.connect(antiFizz);
  antiFizz.connect(tremoloGain);

  tremoloGain.connect(chorusDry);
  tremoloGain.connect(chorusDelay);
  chorusDelay.connect(chorusWet);
  chorusDry.connect(chorusSum);
  chorusWet.connect(chorusSum);

  chorusSum.connect(delayDry);
  chorusSum.connect(delayNode);
  delayDamp.connect(delayWet);
  delayDry.connect(delaySum);
  delayWet.connect(delaySum);

  delaySum.connect(reverbDry);
  delaySum.connect(revDiffuserIn);
  revMerger.connect(reverbWet);
  reverbDry.connect(compressor);
  reverbWet.connect(compressor);

  compressor.connect(masterGain);
  masterGain.connect(wetChainGain);
  wetChainGain.connect(sumBus);
  sumBus.connect(safetyLimiter);
  safetyLimiter.connect(output);

  const setParam = (
    param: AudioParam,
    val: number,
    now: number,
    ramp: number,
    immediate = false
  ) => {
    const safeVal = Number.isFinite(val) ? val : 0;
    if (isOffline || immediate || ramp <= 0) {
      param.value = safeVal;
    } else {
      param.cancelScheduledValues(now);
      param.setTargetAtTime(safeVal, now, ramp);
    }
  };

  let loadedKernelRef: Float32Array | null = null;

  const applyParams = (
    dsp: DspChainParams,
    bypass: boolean,
    matchBands?: SpectralMatchBand[] | null,
    timbreKernel?: Float32Array | null,
    immediate = false
  ) => {
    const now = ctx.currentTime;
    const ramp = isOffline || immediate ? 0 : 0.025;

    const activeKernel =
      timbreKernel !== undefined ? timbreKernel : initialTimbreKernel;
    const activeBands =
      matchBands !== undefined ? matchBands : initialMatchBands;

    let hasValidKernel = false;
    if (activeKernel && activeKernel.length > 0) {
      let sumSq = 0;
      let finite = true;
      for (let i = 0; i < activeKernel.length; i++) {
        const s = activeKernel[i];
        if (!Number.isFinite(s)) {
          finite = false;
          break;
        }
        sumSq += s * s;
      }
      hasValidKernel = finite && sumSq > 1e-12;
    }

    const hasMatchEq = Boolean(
      !hasValidKernel && activeBands && activeBands.some((b) => Math.abs(b.gainDb) >= 0.15)
    );
    const hasTimbreMatch = hasValidKernel || hasMatchEq;

    if (bypass || (isTransparentDsp(dsp) && !hasTimbreMatch)) {
      setParam(dryBypassGain.gain, 1, now, ramp, immediate);
      if (isOffline || immediate) {
        wetChainGain.gain.value = 0;
      } else {
        wetChainGain.gain.cancelScheduledValues(now);
        wetChainGain.gain.setValueAtTime(wetChainGain.gain.value, now);
        wetChainGain.gain.linearRampToValueAtTime(0, now + 0.02);
      }
      setParam(timbreBypassGain.gain, 1, now, ramp, immediate);
      setParam(timbreWetGain.gain, 0, now, ramp, immediate);
      setParam(tremoloGain.gain, 1, now, ramp, immediate);
      setParam(tremoloDepthGain.gain, 0, now, ramp, immediate);
      setParam(chorusDry.gain, 1, now, ramp, immediate);
      setParam(chorusWet.gain, 0, now, ramp, immediate);
      setParam(chorusLfoGain.gain, 0, now, ramp, immediate);
      setParam(delayWet.gain, 0, now, ramp, immediate);
      setParam(delayFb.gain, 0, now, ramp, immediate);
      setParam(reverbDry.gain, 1, now, ramp, immediate);
      setParam(reverbWet.gain, 0, now, ramp, immediate);
      tankNodes.forEach(({ fbGain }) => setParam(fbGain.gain, 0, now, ramp, immediate));
      return;
    }

    if (hasValidKernel && activeKernel) {
      if (loadedKernelRef !== activeKernel) {
        const kBuf = ctx.createBuffer(1, activeKernel.length, ctx.sampleRate);
        kBuf.getChannelData(0).set(activeKernel);
        timbreConvolver.normalize = false;
        timbreConvolver.buffer = kBuf;
        loadedKernelRef = activeKernel;
      }
      setParam(timbreBypassGain.gain, 0, now, ramp, immediate);
      setParam(timbreWetGain.gain, 1, now, ramp, immediate);
    } else {
      setParam(timbreBypassGain.gain, 1, now, ramp, immediate);
      setParam(timbreWetGain.gain, 0, now, ramp, immediate);
    }

    setParam(dryBypassGain.gain, 0, now, ramp, immediate);
    setParam(wetChainGain.gain, 1, now, ramp, immediate);

    matchFilters.forEach((mf, idx) => {
      const targetGain = hasValidKernel ? 0 : activeBands?.[idx]?.gainDb ?? 0;
      setParam(mf.gain, clamp(targetGain, -12, 8), now, ramp, immediate);
    });

    const isMatchOnly = isTransparentDsp(dsp) && hasTimbreMatch;
    setParam(compressor.threshold, isMatchOnly ? 0 : -12, now, ramp, immediate);
    setParam(compressor.ratio, isMatchOnly ? 1 : 3.0, now, ramp, immediate);

    setParam(lowEq.gain, clamp(dsp.lowGainDb, -12, 12), now, ramp, immediate);
    setParam(midEq.frequency, clamp(dsp.midFreqHz, 200, 5000), now, ramp, immediate);
    setParam(midEq.gain, clamp(dsp.midGainDb, -12, 12), now, ramp, immediate);
    setParam(highEq.gain, clamp(dsp.highGainDb, -14, 12), now, ramp, immediate);

    toneFilter.type = dsp.filterType;
    setParam(toneFilter.frequency, clamp(dsp.filterCutoffHz, 120, 18500), now, ramp, immediate);
    setParam(toneFilter.Q, clamp(dsp.filterResonanceQ, 0.3, 10), now, ramp, immediate);

    const useHighGainAmp =
      dsp.saturationType !== "clean" && dsp.saturationDrive >= 0.25;
    shaper.oversample = useHighGainAmp ? (isOffline ? "4x" : "2x") : "none";
    shaper.curve = createSaturationCurve(dsp.saturationDrive, dsp.saturationType);
    const antiFizzHz =
      dsp.saturationDrive < 0.03 && dsp.filterCutoffHz >= 14000
        ? 19500
        : (dsp.saturationType === "fuzz" || dsp.saturationType === "tube") &&
            dsp.saturationDrive >= 0.55
          ? 6400
          : 12000;
    setParam(antiFizz.frequency, antiFizzHz, now, ramp, immediate);

    const tDepth = clamp(dsp.tremoloDepth, 0, 0.45);
    setParam(tremoloGain.gain, 1 - tDepth * 0.4, now, ramp);
    setParam(tremoloLfo.frequency, clamp(dsp.tremoloRateHz, 0.1, 5.2), now, ramp);
    setParam(tremoloDepthGain.gain, tDepth * 0.4, now, ramp);

    const cMix = clamp(dsp.chorusMix, 0, 0.7);
    setParam(chorusDry.gain, 1 - cMix * 0.35, now, ramp);
    setParam(chorusWet.gain, cMix * 0.68, now, ramp);
    setParam(chorusLfo.frequency, clamp(dsp.chorusRateHz, 0.1, 2.2), now, ramp);
    setParam(chorusLfoGain.gain, clamp(dsp.chorusDepthMs, 0, 3.8) * 0.001, now, ramp);

    const dMix = clamp(dsp.delayMix, 0, 0.65);
    setParam(delayWet.gain, dMix * 0.7, now, ramp);
    setParam(delayNode.delayTime, clamp(dsp.delayTimeMs, 150, 900) / 1000, now, ramp);
    setParam(delayFb.gain, clamp(dsp.delayFeedback, 0, 0.48), now, ramp);
    setParam(delayDamp.frequency, Math.max(600, Math.min(2600, dsp.reverbDampingHz * 0.75)), now, ramp);

    const revMix = clamp(dsp.reverbMix, 0, 0.75);
    const decaySec = clamp(dsp.reverbDecaySec, 0.25, 4.5);
    const dampHz = clamp(dsp.reverbDampingHz, 500, 2600);
    setParam(reverbDry.gain, 1 - revMix * 0.2, now, ramp);
    setParam(reverbWet.gain, revMix * 0.85, now, ramp);
    setParam(revPreFilter.frequency, dampHz, now, ramp);

    tankNodes.forEach(({ delaySec: dSec, fbGain, dampFilter }) => {
      const fb = revMix < 0.01 ? 0 : Math.min(0.74, Math.pow(0.001, dSec / decaySec));
      setParam(fbGain.gain, fb, now, ramp);
      setParam(dampFilter.frequency, Math.min(2100, dampHz), now, ramp);
    });

    setParam(masterGain.gain, Math.pow(10, clamp(dsp.outputGainDb, -12, 6) / 20), now, ramp);
  };

  applyParams(initialDsp, initialBypass, initialMatchBands, initialTimbreKernel, true);

  return {
    input,
    output,
    updateParams: (dsp, bypass, matchBands, timbreKernel) =>
      applyParams(dsp, bypass, matchBands, timbreKernel, false),
    cleanup: () => {
      try {
        tremoloLfo.stop();
        chorusLfo.stop();
      } catch {
        // already stopped
      }
      try {
        tremoloLfo.disconnect();
        chorusLfo.disconnect();
      } catch {
        // ignore
      }
      for (const node of allNodes) {
        try {
          node.disconnect();
        } catch {
          // ignore
        }
      }
      for (const node of earlyTapNodes) {
        try {
          node.disconnect();
        } catch {
          // ignore
        }
      }
      for (const t of tankNodes) {
        try {
          t.delayNode.disconnect();
          t.dampFilter.disconnect();
          t.fbGain.disconnect();
          t.outTap.disconnect();
        } catch {
          // ignore
        }
      }
    },
  };
}

export function scheduleSynthNote(
  ctx: BaseAudioContext,
  dest: AudioNode,
  midiNote: number,
  velocity: number,
  startTime: number,
  durationSec: number,
  core: SynthCoreParams,
  pitchOffsetSemitones = 0,
  modelHint?: AcousticModelHint,
  exactPitch = false
) {
  const effectiveMidi = clamp(midiNote + pitchOffsetSemitones, 12, 116);
  const freq = clamp(440 * Math.pow(2, (effectiveMidi - 69) / 12), 20, 12000);
  const velNorm = clamp(velocity / 127, 0.08, 1);

  const model = inferAcousticModel(core, modelHint);
  const acousticBuf = getOrCreateAcousticModelBuffer(
    ctx,
    model,
    effectiveMidi,
    core,
    exactPitch
  );

  const noteFilter = ctx.createBiquadFilter();
  noteFilter.type = "lowpass";
  noteFilter.Q.value = model === "electric_guitar" ? 1.15 : 0.72;
  const pluck = clamp(core.pluckBrightness, 0.05, 1);
  const velBrightness = 0.48 + 0.52 * velNorm;
  const brightMax = clamp(freq * (2.6 + pluck * 8.2 * velBrightness), 320, 11500);
  const brightEnd = clamp(freq * (1.25 + pluck * 2.1 * velBrightness), 180, brightMax);
  const harmDecay = clamp(core.harmonicDecay, 0.08, 2.5);
  noteFilter.frequency.setValueAtTime(brightMax, startTime);
  noteFilter.frequency.exponentialRampToValueAtTime(brightEnd, startTime + harmDecay);

  const amp = ctx.createGain();
  const holdDur = clamp(durationSec, 0.06, 12);
  const requestedAttack = clamp(core.attackSec, 0.004, 0.9);
  const attack = Math.min(requestedAttack, Math.max(0.012, holdDur * 0.7));
  const decay = clamp(core.decaySec, 0.05, 3.0);
  const release = clamp(core.releaseSec, 0.06, 2.8);
  const noteOff = startTime + holdDur;
  const peakTime = startTime + attack;

  if (acousticBuf) {
    const velGain = velNorm * 0.88;
    const sustain = clamp(Math.max(0.24, core.sustainLevel), 0.15, 1) * velGain;

    amp.gain.setValueAtTime(0.0001, startTime);
    amp.gain.linearRampToValueAtTime(velGain, peakTime);
    if (noteOff > peakTime + 0.01) {
      amp.gain.setTargetAtTime(sustain, peakTime, Math.max(0.03, decay / 2.6));
    }
    amp.gain.setTargetAtTime(0.0001, noteOff, Math.max(0.025, release / 3.2));

    const src = ctx.createBufferSource();
    src.buffer = acousticBuf.buffer;
    const playbackRate = clamp(
      Math.pow(2, (effectiveMidi - acousticBuf.rootMidi) / 12),
      0.18,
      5.5
    );
    src.playbackRate.setValueAtTime(playbackRate, startTime);

    src.connect(noteFilter);
    noteFilter.connect(amp);

    const panner = ctx.createStereoPanner();
    panner.pan.value = clamp(((effectiveMidi - 60) / 36) * 0.22, -0.28, 0.28);
    amp.connect(panner);
    panner.connect(dest);

    const stopTime = noteOff + release + 0.08;
    src.onended = () => {
      try {
        src.disconnect();
        noteFilter.disconnect();
        amp.disconnect();
        panner.disconnect();
      } catch {
        // ignore
      }
    };

    src.start(startTime);
    src.stop(stopTime);
    return;
  }

  // Warm multi-voice acoustic PeriodicWave synthesis for bowed strings, organ/wind & lush pads
  const velGain = velNorm * 0.32;
  const sustain = clamp(core.sustainLevel, 0.08, 1) * velGain;
  const waveKind =
    model === "bowed_strings" || model === "organ_wind" || model === "analog_synth"
      ? model
      : "bowed_strings";
  const wave = getAcousticPeriodicWave(ctx, waveKind, core);

  amp.gain.setValueAtTime(0.0001, startTime);
  amp.gain.linearRampToValueAtTime(velGain, peakTime);
  if (noteOff > peakTime + 0.01) {
    amp.gain.setTargetAtTime(sustain, peakTime, Math.max(0.03, decay / 3));
  }
  amp.gain.setTargetAtTime(0.0001, noteOff, Math.max(0.025, release / 3.4));

  const osc1 = ctx.createOscillator();
  osc1.setPeriodicWave(wave);
  osc1.frequency.setValueAtTime(freq, startTime);

  const osc2 = ctx.createOscillator();
  osc2.setPeriodicWave(wave);
  osc2.frequency.setValueAtTime(freq, startTime);
  const detune = clamp(Math.abs(core.osc2DetuneCents) < 2 ? 7 : core.osc2DetuneCents, -35, 35);
  osc2.detune.setValueAtTime(detune, startTime);

  const osc2Gain = ctx.createGain();
  osc2Gain.gain.value = clamp(Math.max(0.32, core.osc2Mix), 0.1, 0.85);

  osc1.connect(noteFilter);
  osc2.connect(osc2Gain);
  osc2Gain.connect(noteFilter);

  let subOsc: OscillatorNode | null = null;
  let subGain: GainNode | null = null;
  const subMix = clamp(core.subMix, 0, 0.45);
  if (subMix > 0.03) {
    subOsc = ctx.createOscillator();
    subOsc.type = "sine";
    subOsc.frequency.setValueAtTime(freq * 0.5, startTime);
    subGain = ctx.createGain();
    subGain.gain.value = subMix;
    subOsc.connect(subGain);
    subGain.connect(noteFilter);
  }

  noteFilter.connect(amp);
  amp.connect(dest);

  const stopTime = noteOff + release + 0.08;
  osc1.onended = () => {
    try {
      osc1.disconnect();
      osc2.disconnect();
      osc2Gain.disconnect();
      subOsc?.disconnect();
      subGain?.disconnect();
      noteFilter.disconnect();
      amp.disconnect();
    } catch {
      // ignore
    }
  };

  osc1.start(startTime);
  osc2.start(startTime);
  osc1.stop(stopTime);
  osc2.stop(stopTime);
  if (subOsc) {
    subOsc.start(startTime);
    subOsc.stop(stopTime);
  }
}

export function scheduleSampleNote(
  ctx: BaseAudioContext,
  dest: AudioNode,
  sampleBuffer: AudioBuffer,
  rootMidiNote: number,
  midiNote: number,
  velocity: number,
  startTime: number,
  durationSec: number,
  core: SynthCoreParams,
  pitchOffsetSemitones = 0,
  fixedPitch = false
) {
  const effectiveMidi = clamp(midiNote + pitchOffsetSemitones, 12, 116);
  const playbackRate = fixedPitch
    ? 1
    : clamp(Math.pow(2, (effectiveMidi - rootMidiNote) / 12), 0.4, 2.5);
  const velNorm = clamp(velocity / 127, 0.15, 1);
  const isExactCore =
    core.sustainLevel >= 0.99 && core.attackSec <= 0.004 && core.vibratoDepthCents === 0;
  const velGain = isExactCore ? 0.52 + 0.33 * velNorm : velNorm * 0.72;

  const src = ctx.createBufferSource();
  src.buffer = sampleBuffer;
  src.playbackRate.setValueAtTime(playbackRate, startTime);

  const amp = ctx.createGain();
  const sampleNaturalDur = sampleBuffer.duration / playbackRate;
  const holdDur = Math.min(sampleNaturalDur, clamp(durationSec, 0.05, 12));
  const requestedAttack = clamp(core.attackSec, 0.001, 0.6);
  const attack = Math.min(requestedAttack, Math.max(0.001, holdDur * 0.45));
  const decay = clamp(core.decaySec, 0.05, 2.5);
  const sustain = clamp(Math.max(0.35, core.sustainLevel), 0.25, 1) * velGain;
  const release = isExactCore
    ? clamp(Math.min(0.42, Math.max(0.14, durationSec * 0.7)), 0.12, 0.45)
    : clamp(core.releaseSec, 0.12, 2.8);
  const noteOff = startTime + holdDur;
  const peakTime = startTime + attack;

  amp.gain.setValueAtTime(0.0001, startTime);
  amp.gain.linearRampToValueAtTime(velGain, peakTime);
  if (noteOff > peakTime + 0.01 && sustain < velGain * 0.98) {
    amp.gain.setTargetAtTime(sustain, peakTime, Math.max(0.03, decay / 2.5));
  }
  amp.gain.setTargetAtTime(0.0001, noteOff, Math.max(0.03, release / 3.2));

  src.connect(amp);
  const panner = ctx.createStereoPanner();
  panner.pan.value = clamp(((effectiveMidi - 60) / 36) * 0.2, -0.25, 0.25);
  amp.connect(panner);
  panner.connect(dest);

  const stopTime = Math.min(startTime + sampleNaturalDur + 0.04, noteOff + release + 0.12);
  src.onended = () => {
    try {
      src.disconnect();
      amp.disconnect();
      panner.disconnect();
    } catch {
      // ignore
    }
  };

  src.start(startTime);
  src.stop(Math.max(startTime + 0.04, stopTime));
}

const TIMBRE_VOICE_ZONE_ROOTS = [30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85];
const TIMBRE_VOICE_CACHE = new WeakMap<
  BaseAudioContext,
  WeakMap<ReferenceTimbreProfile, Map<number, AudioBuffer>>
>();

function getOrCreateTimbreVoiceBuffer(
  ctx: BaseAudioContext,
  profile: ReferenceTimbreProfile,
  midiNote: number
): { buffer: AudioBuffer; rootMidi: number } {
  let rootMidi = TIMBRE_VOICE_ZONE_ROOTS[0];
  let bestDist = Math.abs(midiNote - rootMidi);
  for (let i = 1; i < TIMBRE_VOICE_ZONE_ROOTS.length; i++) {
    const d = Math.abs(midiNote - TIMBRE_VOICE_ZONE_ROOTS[i]);
    if (d < bestDist) {
      bestDist = d;
      rootMidi = TIMBRE_VOICE_ZONE_ROOTS[i];
    }
  }

  let ctxMap = TIMBRE_VOICE_CACHE.get(ctx);
  if (!ctxMap) {
    ctxMap = new WeakMap();
    TIMBRE_VOICE_CACHE.set(ctx, ctxMap);
  }
  let profileMap = ctxMap.get(profile);
  if (!profileMap) {
    profileMap = new Map();
    ctxMap.set(profile, profileMap);
  }
  const existing = profileMap.get(rootMidi);
  if (existing) {
    return { buffer: existing, rootMidi };
  }

  const pcm = renderTimbreVoiceBuffer(ctx.sampleRate, rootMidi, profile, 2.7);
  const buf = ctx.createBuffer(1, pcm.length, ctx.sampleRate);
  buf.getChannelData(0).set(pcm);
  profileMap.set(rootMidi, buf);
  return { buffer: buf, rootMidi };
}

export function scheduleTimbreMidiNote(
  ctx: BaseAudioContext,
  dest: AudioNode,
  midiNote: number,
  velocity: number,
  startTime: number,
  durationSec: number,
  timbreProfile: ReferenceTimbreProfile,
  sampleBuffer: AudioBuffer | null,
  core: SynthCoreParams,
  pitchOffsetSemitones = 0,
  fixedPitch = false
) {
  if (timbreProfile.isCleanSingleNote && sampleBuffer) {
    scheduleSampleNote(
      ctx,
      dest,
      sampleBuffer,
      timbreProfile.rootMidiNote,
      midiNote,
      velocity,
      startTime,
      durationSec,
      core,
      pitchOffsetSemitones,
      fixedPitch
    );
    return;
  }

  const effectiveMidi = clamp(midiNote + pitchOffsetSemitones, 12, 116);
  const { buffer, rootMidi } = getOrCreateTimbreVoiceBuffer(ctx, timbreProfile, effectiveMidi);
  const playbackRate = fixedPitch
    ? 1
    : clamp(Math.pow(2, (effectiveMidi - rootMidi) / 12), 0.35, 3.0);
  const velNorm = clamp(velocity / 127, 0.12, 1);
  const velGain = 0.25 + 0.65 * velNorm;

  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.playbackRate.setValueAtTime(playbackRate, startTime);

  // Subtle velocity-coupled natural brightness contour driven by active synthCore overrides
  const effBrightness = clamp(core.pluckBrightness, 0.05, 1);
  const effHarmDecay = clamp(core.harmonicDecay, 0.08, 2.5);
  const freq = clamp(440 * Math.pow(2, (effectiveMidi - 69) / 12), 30, 10000);
  const velFilter = ctx.createBiquadFilter();
  velFilter.type = "lowpass";
  velFilter.Q.value = 0.65;
  const maxCut = clamp(freq * (3.0 + effBrightness * 8.5 * velNorm), 550, 15500);
  const endCut = clamp(freq * (1.6 + effBrightness * 3.5 * velNorm), 360, maxCut);
  velFilter.frequency.setValueAtTime(maxCut, startTime);
  velFilter.frequency.exponentialRampToValueAtTime(
    endCut,
    startTime + Math.max(0.2, effHarmDecay)
  );

  const sampleNaturalDur = buffer.duration / playbackRate;
  const holdDur = Math.min(sampleNaturalDur, clamp(durationSec, 0.06, 12));
  const attack = Math.min(clamp(core.attackSec, 0.002, 0.9), Math.max(0.002, holdDur * 0.55));
  const decay = clamp(core.decaySec, 0.05, 3.0);
  const sustain = clamp(core.sustainLevel, 0.14, 1) * velGain;
  const release = clamp(core.releaseSec, 0.1, 3.2);
  const noteOff = startTime + holdDur;
  const peakTime = startTime + attack;

  const amp = ctx.createGain();
  amp.gain.setValueAtTime(0.0001, startTime);
  amp.gain.linearRampToValueAtTime(velGain, peakTime);
  if (noteOff > peakTime + 0.01 && sustain < velGain * 0.98) {
    amp.gain.setTargetAtTime(sustain, peakTime, Math.max(0.03, decay / 2.5));
  }
  amp.gain.setTargetAtTime(0.0001, noteOff, Math.max(0.03, release / 3.0));

  const panner = ctx.createStereoPanner();
  panner.pan.value = clamp(((effectiveMidi - 60) / 36) * 0.22, -0.26, 0.26);

  src.connect(velFilter);
  velFilter.connect(amp);
  amp.connect(panner);
  panner.connect(dest);

  const stopTime = Math.min(startTime + sampleNaturalDur + 0.05, noteOff + release + 0.14);
  src.onended = () => {
    try {
      src.disconnect();
      velFilter.disconnect();
      amp.disconnect();
      panner.disconnect();
    } catch {
      // ignore
    }
  };

  src.start(startTime);
  src.stop(Math.max(startTime + 0.05, stopTime));
}

export async function renderTransformedAudioBuffer(
  sourceBuffer: AudioBuffer,
  dsp: DspChainParams,
  bypass = false,
  matchBands: SpectralMatchBand[] | null = null,
  timbreKernel: Float32Array | null = null
): Promise<AudioBuffer> {
  const sr = sourceBuffer.sampleRate;
  const hasTimbreKernel = Boolean(timbreKernel && timbreKernel.length > 0);
  const hasMatchEq = Boolean(
    !hasTimbreKernel && matchBands && matchBands.some((b) => Math.abs(b.gainDb) >= 0.15)
  );
  const isBypassed = bypass || (isTransparentDsp(dsp) && !hasTimbreKernel && !hasMatchEq);
  const tailSec = isBypassed
    ? 0.05
    : isTransparentDsp(dsp) && (hasTimbreKernel || hasMatchEq)
    ? Math.max(0.08, (timbreKernel?.length ?? 0) / sr + 0.04)
    : Math.min(2.2, Math.max(0.5, dsp.reverbDecaySec * 0.65));
  const rate =
    bypass
      ? 1
      : Math.pow(2, (dsp.pitchShiftSemitones * 100 + dsp.fineTuneCents) / 1200);
  const outDuration = sourceBuffer.duration / rate + tailSec;
  const offline = new OfflineAudioContext(
    Math.min(2, Math.max(1, sourceBuffer.numberOfChannels)),
    Math.ceil(outDuration * sr),
    sr
  );

  const src = offline.createBufferSource();
  src.buffer = sourceBuffer;
  src.playbackRate.value = rate;

  const graph = buildDspGraph(offline, dsp, bypass, true, matchBands, timbreKernel);
  src.connect(graph.input);
  graph.output.connect(offline.destination);
  src.start(0);

  return offline.startRendering();
}

export async function renderMidiToAudioBuffer(
  midi: ParsedMidiFile,
  patch: SoundDesignPatch | null,
  bypassAi: boolean,
  referenceSample?: ReferenceAudioSample | null,
  timbreProfile?: ReferenceTimbreProfile | null,
  timbreKernel: Float32Array | null = null
): Promise<AudioBuffer> {
  const sr = 44100;
  const core = !bypassAi && patch ? patch.synthCore : DEFAULT_SYNTH_CORE;
  const dsp = !bypassAi && patch ? patch.dspChain : DEFAULT_DSP_CHAIN;
  const transpose =
    !bypassAi && patch
      ? patch.dspChain.pitchShiftSemitones !== 0
        ? patch.dspChain.pitchShiftSemitones
        : patch.midiTransform.transposeSemitones
      : 0;
  const harmony = !bypassAi && patch ? patch.midiTransform.ghostHarmonySemitones : 0;
  const velScale = !bypassAi && patch ? patch.midiTransform.velocityScale : 1;
  const humanizeSec =
    (!bypassAi && patch ? clamp(patch.midiTransform.humanizeMs, 0, 28) : 9) / 1000;
  const modelHint: AcousticModelHint =
    !bypassAi && patch
      ? {
          category: patch.category,
          patchName: patch.patchName,
          gmProgram: patch.midiTransform.gmProgram,
        }
      : {
          category: "Cuerda pulsada",
          patchName: "Guitarra Acustica",
          gmProgram: 25,
        };

  const tailSec = Math.max(0.8, core.releaseSec + (bypassAi ? 0.35 : dsp.reverbDecaySec * 0.55));
  const totalSec = midi.durationSec + tailSec;
  const offline = new OfflineAudioContext(2, Math.ceil(totalSec * sr), sr);

  const graph = buildDspGraph(offline, dsp, bypassAi, true, null, bypassAi ? null : timbreKernel);
  graph.output.connect(offline.destination);

  let refBuffer: AudioBuffer | null = null;
  if (!bypassAi && referenceSample && referenceSample.pcmFloat32.length > 0) {
    const channels =
      referenceSample.channelData && referenceSample.channelData.length > 0
        ? referenceSample.channelData
        : [referenceSample.pcmFloat32];
    const len = channels[0].length;
    refBuffer = offline.createBuffer(channels.length, len, referenceSample.sampleRate);
    channels.forEach((ch, idx) => {
      refBuffer!.getChannelData(idx).set(ch);
    });
  }

  midi.notes.forEach((n, idx) => {
    const vel = Math.max(16, Math.min(127, Math.round(n.velocity * velScale)));
    const microOffset = (((idx * 37 + n.note * 13) % 11) / 10) * humanizeSec;
    const when = n.startSec + microOffset;
    if (!bypassAi && referenceSample && timbreProfile) {
      scheduleTimbreMidiNote(
        offline,
        graph.input,
        n.note,
        vel,
        when,
        n.durationSec,
        timbreProfile,
        refBuffer,
        core,
        transpose,
        Boolean(referenceSample.pitchLocked)
      );
      if (harmony !== 0) {
        scheduleTimbreMidiNote(
          offline,
          graph.input,
          n.note + harmony,
          Math.round(vel * 0.5),
          when + 0.008,
          n.durationSec,
          timbreProfile,
          refBuffer,
          core,
          transpose,
          Boolean(referenceSample.pitchLocked)
        );
      }
    } else if (refBuffer && referenceSample) {
      scheduleSampleNote(
        offline,
        graph.input,
        refBuffer,
        referenceSample.rootMidiNote,
        n.note,
        vel,
        when,
        n.durationSec,
        core,
        transpose,
        Boolean(referenceSample.pitchLocked)
      );
      if (harmony !== 0) {
        scheduleSampleNote(
          offline,
          graph.input,
          refBuffer,
          referenceSample.rootMidiNote,
          n.note + harmony,
          Math.round(vel * 0.5),
          when + 0.008,
          n.durationSec,
          core,
          transpose,
          Boolean(referenceSample.pitchLocked)
        );
      }
    } else {
      scheduleSynthNote(
        offline,
        graph.input,
        n.note,
        vel,
        when,
        n.durationSec,
        core,
        transpose,
        modelHint,
        false
      );
      if (harmony !== 0) {
        scheduleSynthNote(
          offline,
          graph.input,
          n.note + harmony,
          Math.round(vel * 0.5),
          when + 0.008,
          n.durationSec,
          core,
          transpose,
          modelHint,
          false
        );
      }
    }
  });

  return offline.startRendering();
}

export async function synthesizeDryPatchTimbreBuffer(
  patch: SoundDesignPatch,
  sampleRate = 44100
): Promise<{ pcmFloat32: Float32Array; rootMidiNote: number; sampleRate: number }> {
  const roots =
    patch.sf2Meta.suggestedRootNotes && patch.sf2Meta.suggestedRootNotes.length > 0
      ? [...patch.sf2Meta.suggestedRootNotes].sort((a, b) => a - b)
      : [48, 60, 72];
  const midRoot = clamp(roots[Math.floor(roots.length / 2)] ?? 55, 36, 67);
  const modelHint: AcousticModelHint = {
    category: patch.category,
    patchName: patch.patchName,
    gmProgram: patch.midiTransform.gmProgram,
  };

  const holdSec = 1.15;
  const totalSec = holdSec + Math.min(0.65, Math.max(0.25, patch.synthCore.releaseSec)) + 0.1;
  const offline = new OfflineAudioContext(1, Math.ceil(totalSec * sampleRate), sampleRate);

  scheduleSynthNote(
    offline,
    offline.destination,
    midRoot,
    108,
    0.01,
    holdSec,
    patch.synthCore,
    0,
    modelHint,
    true
  );

  const rendered = await offline.startRendering();
  const pcmFloat32 = extractCleanSampleRegion(rendered, 1.8);
  return { pcmFloat32, rootMidiNote: midRoot, sampleRate };
}

export async function renderPatchMultisamples(
  patch: SoundDesignPatch,
  sampleRate = 44100
): Promise<SoundFontSampleZone[]> {
  const rawRoots =
    patch.sf2Meta.suggestedRootNotes && patch.sf2Meta.suggestedRootNotes.length > 0
      ? [...patch.sf2Meta.suggestedRootNotes].sort((a, b) => a - b)
      : [40, 52, 64, 76];

  const roots =
    rawRoots.length > 4
      ? [rawRoots[0], rawRoots[1], rawRoots[rawRoots.length - 2], rawRoots[rawRoots.length - 1]]
      : rawRoots;

  const keyLow = Math.max(0, Math.min(127, patch.sf2Meta.keyRangeLow));
  const keyHigh = Math.max(keyLow, Math.min(127, patch.sf2Meta.keyRangeHigh));
  const modelHint: AcousticModelHint = {
    category: patch.category,
    patchName: patch.patchName,
    gmProgram: patch.midiTransform.gmProgram,
  };

  const zones = await Promise.all(
    roots.map(async (rawRoot, i) => {
      const rootNote = Math.max(21, Math.min(108, Math.round(rawRoot)));
      const prevMid = i === 0 ? keyLow : Math.floor((roots[i - 1] + rootNote) / 2) + 1;
      const nextMid = i === roots.length - 1 ? keyHigh : Math.floor((rootNote + roots[i + 1]) / 2);
      const loKey = Math.min(rootNote, Math.max(keyLow, prevMid));
      const hiKey = Math.max(rootNote, Math.min(keyHigh, nextMid));

      const holdSec = 0.95;
      const totalSec = holdSec + Math.min(0.85, Math.max(0.3, patch.synthCore.releaseSec)) + 0.1;
      const offline = new OfflineAudioContext(1, Math.ceil(totalSec * sampleRate), sampleRate);

      const graph = buildDspGraph(offline, patch.dspChain, false, true);
      graph.output.connect(offline.destination);

      scheduleSynthNote(
        offline,
        graph.input,
        rootNote,
        108,
        0.01,
        holdSec,
        patch.synthCore,
        0,
        modelHint,
        true
      );

      const rendered = await offline.startRendering();
      const pcmFloat32 = extractCleanSampleRegion(rendered, 1.9);

      const loopStart = Math.floor(pcmFloat32.length * 0.38);
      const loopEnd = Math.max(loopStart + 256, Math.floor(pcmFloat32.length * 0.78));

      return {
        id: `zone_${rootNote}_${i}`,
        rootNote,
        loKey,
        hiKey,
        sampleRate,
        pcmFloat32,
        loopStart,
        loopEnd: Math.min(pcmFloat32.length - 4, loopEnd),
      };
    })
  );

  return zones;
}

export function buildZonesFromWavBuffer(
  buffer: AudioBuffer,
  rootMidiNote: number,
  keyLow = 24,
  keyHigh = 96
): SoundFontSampleZone[] {
  const pcmFloat32 = extractCleanSampleRegion(buffer, 2.6);
  const sr = buffer.sampleRate;
  const loopStart = Math.floor(pcmFloat32.length * 0.35);
  const loopEnd = Math.max(loopStart + 256, Math.floor(pcmFloat32.length * 0.78));

  return [
    {
      id: `zone_wav_${rootMidiNote}_${Date.now()}`,
      rootNote: rootMidiNote,
      loKey: keyLow,
      hiKey: keyHigh,
      sampleRate: sr,
      pcmFloat32,
      loopStart,
      loopEnd: Math.min(pcmFloat32.length - 4, loopEnd),
    },
  ];
}

export async function renderReferenceSampleZone(
  referenceSample: ReferenceAudioSample,
  patch: SoundDesignPatch,
  timbreProfile?: ReferenceTimbreProfile | null
): Promise<SoundFontSampleZone[]> {
  const keyLow = Math.max(0, Math.min(127, patch.sf2Meta.keyRangeLow));
  const keyHigh = Math.max(keyLow, Math.min(127, patch.sf2Meta.keyRangeHigh));

  if (timbreProfile && !timbreProfile.isCleanSingleNote) {
    const roots = [40, 52, 64, 76];
    const sr = 44100;
    const zones = await Promise.all(
      roots.map(async (rootNote, i) => {
        const prevMid = i === 0 ? keyLow : Math.floor((roots[i - 1] + rootNote) / 2) + 1;
        const nextMid = i === roots.length - 1 ? keyHigh : Math.floor((rootNote + roots[i + 1]) / 2);
        const loKey = Math.min(rootNote, Math.max(keyLow, prevMid));
        const hiKey = Math.max(rootNote, Math.min(keyHigh, nextMid));
        const rawPcm = renderTimbreVoiceBuffer(sr, rootNote, timbreProfile, 2.2);
        const srcBuf = new AudioBuffer({ length: rawPcm.length, numberOfChannels: 1, sampleRate: sr });
        srcBuf.copyToChannel(new Float32Array(rawPcm), 0);
        const transformed = await renderTransformedAudioBuffer(srcBuf, patch.dspChain, false);
        const cleanPcm = extractCleanSampleRegion(transformed, 2.1);
        const loopStart = Math.floor(cleanPcm.length * 0.36);
        const loopEnd = Math.max(loopStart + 256, Math.floor(cleanPcm.length * 0.78));
        return {
          id: `zone_timbre_${rootNote}_${i}_${Date.now()}`,
          rootNote,
          loKey,
          hiKey,
          sampleRate: sr,
          pcmFloat32: cleanPcm,
          loopStart,
          loopEnd: Math.min(cleanPcm.length - 4, loopEnd),
        };
      })
    );
    return zones;
  }

  // If no DSP effects are applied, preserve the exact uploaded WAV PCM untouched
  if (isTransparentDsp(patch.dspChain)) {
    const pcm = new Float32Array(referenceSample.pcmFloat32);
    const loopStart = Math.floor(pcm.length * 0.35);
    const loopEnd = Math.max(loopStart + 256, Math.floor(pcm.length * 0.8));
    return [
      {
        id: `zone_wav_${referenceSample.rootMidiNote}_${Date.now()}`,
        rootNote: referenceSample.rootMidiNote,
        loKey: keyLow,
        hiKey: keyHigh,
        sampleRate: referenceSample.sampleRate,
        pcmFloat32: pcm,
        loopStart,
        loopEnd: Math.min(pcm.length - 4, loopEnd),
      },
    ];
  }

  const srcBuf = new AudioBuffer({
    length: referenceSample.pcmFloat32.length,
    numberOfChannels: 1,
    sampleRate: referenceSample.sampleRate,
  });
  srcBuf.copyToChannel(new Float32Array(referenceSample.pcmFloat32), 0);

  const transformed = await renderTransformedAudioBuffer(srcBuf, patch.dspChain, false);
  return buildZonesFromWavBuffer(
    transformed,
    referenceSample.rootMidiNote,
    keyLow,
    keyHigh
  );
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) {
    return (min + max) * 0.5;
  }
  return Math.max(min, Math.min(max, v));
}
