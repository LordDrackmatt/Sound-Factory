export type OscillatorWave = "sawtooth" | "triangle" | "square" | "sine";
export type FilterMode = "lowpass" | "bandpass" | "highpass";
export type SaturationMode = "clean" | "tape" | "tube" | "fuzz";

export interface SynthCoreParams {
  osc1Wave: OscillatorWave;
  osc2Wave: OscillatorWave;
  osc2DetuneCents: number;
  osc2Mix: number;
  subMix: number;
  pluckBrightness: number;
  harmonicDecay: number;
  noiseBurst: number;
  attackSec: number;
  decaySec: number;
  sustainLevel: number;
  releaseSec: number;
  vibratoRateHz: number;
  vibratoDepthCents: number;
}

export interface DspChainParams {
  pitchShiftSemitones: number;
  fineTuneCents: number;
  filterType: FilterMode;
  filterCutoffHz: number;
  filterResonanceQ: number;
  lowGainDb: number;
  midFreqHz: number;
  midGainDb: number;
  highGainDb: number;
  saturationDrive: number;
  saturationType: SaturationMode;
  chorusRateHz: number;
  chorusDepthMs: number;
  chorusMix: number;
  tremoloRateHz: number;
  tremoloDepth: number;
  delayTimeMs: number;
  delayFeedback: number;
  delayMix: number;
  reverbDecaySec: number;
  reverbDampingHz: number;
  reverbMix: number;
  outputGainDb: number;
}

export interface MidiTransformParams {
  gmProgram: number;
  gmProgramLabel: string;
  transposeSemitones: number;
  velocityScale: number;
  humanizeMs: number;
  ccBrightness: number;
  ccResonance: number;
  ccAttack: number;
  ccRelease: number;
  ccReverb: number;
  ccChorus: number;
  ghostHarmonySemitones: number;
}

export interface Sf2MetaParams {
  keyRangeLow: number;
  keyRangeHigh: number;
  suggestedRootNotes: number[];
  loopEnabled: boolean;
}

export interface SoundDesignPatch {
  patchName: string;
  sonicSummary: string;
  category: string;
  synthCore: SynthCoreParams;
  dspChain: DspChainParams;
  midiTransform: MidiTransformParams;
  sf2Meta: Sf2MetaParams;
}

export interface MidiNoteEvent {
  note: number;
  velocity: number;
  startSec: number;
  durationSec: number;
  channel: number;
  trackIndex: number;
}

export interface ParsedMidiFile {
  format: number;
  ticksPerQuarter: number;
  bpm: number;
  durationSec: number;
  notes: MidiNoteEvent[];
  trackNames: string[];
  rawBytes: Uint8Array;
}

export interface LoadedTrack {
  id: string;
  kind: "wav" | "midi";
  fileName: string;
  durationSec: number;
  sampleRate: number;
  channels: number;
  audioBuffer?: AudioBuffer;
  midi?: ParsedMidiFile;
  waveformPeaks: number[];
}

export interface SoundFontSampleZone {
  id: string;
  rootNote: number;
  loKey: number;
  hiKey: number;
  sampleRate: number;
  pcmFloat32: Float32Array;
  loopStart: number;
  loopEnd: number;
}

export interface SoundFontPatch {
  id: string;
  name: string;
  category: string;
  bank: number;
  program: number;
  createdAt: number;
  prompt: string;
  attackSec: number;
  releaseSec: number;
  filterCutoffHz: number;
  filterResonanceQ: number;
  loopEnabled: boolean;
  zones: SoundFontSampleZone[];
  sourcePatch?: SoundDesignPatch;
  sourceReferenceSample?: {
    fileName: string;
    sampleRate: number;
    rootMidiNote: number;
    pcmFloat32: Float32Array;
  };
  isCustom?: boolean;
}

export interface SoundFontBankRecord {
  id: string;
  name: string;
  createdAt: number;
  patches: SoundFontPatch[];
}

export interface ReferenceAudioSample {
  fileName: string;
  sampleRate: number;
  rootMidiNote: number;
  durationSec: number;
  pcmFloat32: Float32Array;
  channelData?: Float32Array[];
  pitchLocked?: boolean;
  geminiBase64Wav: string;
}

export interface ToneResearchInfo {
  summary: string;
  sources: Array<{ title: string; uri: string }>;
}
