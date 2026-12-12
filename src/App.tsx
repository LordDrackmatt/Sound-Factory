import { useCallback, useEffect, useRef, useState } from "react";
import {
  DspChainParams,
  LoadedTrack,
  MidiNoteEvent,
  ParsedMidiFile,
  ReferenceAudioSample,
  SoundDesignPatch,
  SoundFontBankRecord,
  SoundFontPatch,
  ToneResearchInfo,
} from "./types/audio";
import {
  audioBufferToWavBlob,
  computeWaveformPeaks,
  createDemoWavBuffer,
  detectFundamentalMidiNote,
  downsampleMonoPcm,
  extractCleanSampleRegion,
  extractExactSampleChannels,
  extractMidiNotesFromAudio,
  float32ToWavBytes,
  sliceEnergeticAudioWindow,
  uint8ArrayToBase64,
} from "./audio/wavUtils";
import {
  buildMidiFromNotes,
  createDemoMidiBytes,
  exportTransformedMidi,
  parseMidiBytes,
} from "./audio/midiEngine";
import {
  AcousticModelHint,
} from "./audio/acousticSynth";
import {
  buildDspGraph,
  buildZonesFromWavBuffer,
  DEFAULT_DSP_CHAIN,
  DEFAULT_SYNTH_CORE,
  DspGraphHandle,
  renderMidiToAudioBuffer,
  renderPatchMultisamples,
  renderReferenceSampleZone,
  renderTransformedAudioBuffer,
  scheduleSynthNote,
  scheduleTimbreMidiNote,
  synthesizeDryPatchTimbreBuffer,
  TRANSPARENT_DSP_CHAIN,
  TRANSPARENT_SYNTH_CORE,
} from "./audio/dspEngine";
import {
  computeSpectralTimbreKernel,
  extractMonoFromAudioBuffer,
} from "./audio/spectralMatch";
import {
  analyzeReferenceTimbre,
  ReferenceTimbreProfile,
  renderConditionedWavBuffer,
  synthesizeReferencePreviewMono,
} from "./audio/timbreAnalyzer";
import {
  generateSf2Blob,
  generateSfzText,
  generateSfzZipBlob,
} from "./audio/soundfontExport";
import { parseSfzOrZipFile } from "./audio/soundfontImport";
import { loadLibraryFromDb, saveLibraryToDb } from "./audio/sampleStorage";
import { buildCuratedSoundFontBank } from "./audio/presetBanks";
import {
  clearSelectedExportFolder,
  getSelectedExportFolderName,
  isRunningInsideIframe,
  pickDefaultExportFolder,
  prepareSaveTarget,
  SaveFileTypeOption,
  SaveOutcome,
  shareFileToLocation,
  supportsCustomFolderSelection,
} from "./audio/fileSaver";
import { StudioTab, TopBar } from "./components/TopBar";
import { TrackWorkbench } from "./components/TrackWorkbench";
import { DspRack } from "./components/DspRack";
import { SoundFontStudio } from "./components/SoundFontStudio";
import { OfflineIndicator } from "./components/PWAInstallButton";
import { getApiUrl } from "./utils/apiUrl";

function stripExt(name: string): string {
  return name.replace(/\.[^/.]+$/, "");
}

function isUserSavedPatch(p: SoundFontPatch): boolean {
  return p.isCustom === true || !p.id.startsWith("sf_preset_");
}

interface SoundSnapshot {
  label: string;
  activePatch: SoundDesignPatch | null;
  referenceSample: ReferenceAudioSample | null;
  patchTimbreTarget: ReferenceAudioSample | null;
  abMode: "original" | "ai";
  editingSoundFontId: string | null;
  refineFeedback: string | null;
  toneResearch: ToneResearchInfo | null;
}

function cloneDesignPatch(patch: SoundDesignPatch | null): SoundDesignPatch | null {
  if (!patch) return null;
  return {
    ...patch,
    synthCore: { ...patch.synthCore },
    dspChain: { ...patch.dspChain },
    midiTransform: { ...patch.midiTransform },
    sf2Meta: {
      ...patch.sf2Meta,
      suggestedRootNotes: [...patch.sf2Meta.suggestedRootNotes],
    },
  };
}

function soundFontPatchToDesignPatch(sfPatch: SoundFontPatch): SoundDesignPatch {
  if (sfPatch.sourcePatch) {
    const sp = sfPatch.sourcePatch;
    const unifiedPitch =
      sp.dspChain.pitchShiftSemitones !== 0
        ? sp.dspChain.pitchShiftSemitones
        : sp.midiTransform.transposeSemitones;
    return {
      ...sp,
      patchName: sfPatch.name || sp.patchName,
      dspChain: {
        ...sp.dspChain,
        pitchShiftSemitones: unifiedPitch,
      },
      midiTransform: {
        ...sp.midiTransform,
        transposeSemitones: unifiedPitch,
      },
    };
  }
  const loKey = sfPatch.zones.length > 0 ? Math.min(...sfPatch.zones.map((z) => z.loKey)) : 36;
  const hiKey = sfPatch.zones.length > 0 ? Math.max(...sfPatch.zones.map((z) => z.hiKey)) : 84;
  const roots = sfPatch.zones.length > 0 ? sfPatch.zones.map((z) => z.rootNote) : [48, 60, 72];
  return {
    patchName: sfPatch.name,
    sonicSummary: sfPatch.prompt || `Sonido guardado en SoundFont (${sfPatch.category}).`,
    category: sfPatch.category || "Instrumento",
    synthCore: {
      ...DEFAULT_SYNTH_CORE,
      attackSec: Number.isFinite(sfPatch.attackSec) ? sfPatch.attackSec : DEFAULT_SYNTH_CORE.attackSec,
      releaseSec: Number.isFinite(sfPatch.releaseSec) ? sfPatch.releaseSec : DEFAULT_SYNTH_CORE.releaseSec,
    },
    dspChain: {
      ...DEFAULT_DSP_CHAIN,
      filterCutoffHz: Number.isFinite(sfPatch.filterCutoffHz)
        ? sfPatch.filterCutoffHz
        : DEFAULT_DSP_CHAIN.filterCutoffHz,
      filterResonanceQ: Number.isFinite(sfPatch.filterResonanceQ)
        ? sfPatch.filterResonanceQ
        : DEFAULT_DSP_CHAIN.filterResonanceQ,
    },
    midiTransform: {
      gmProgram: sfPatch.program % 128,
      gmProgramLabel: sfPatch.name,
      transposeSemitones: 0,
      velocityScale: 1,
      humanizeMs: 8,
      ccBrightness: 64,
      ccResonance: 48,
      ccAttack: 32,
      ccRelease: 64,
      ccReverb: 54,
      ccChorus: 32,
      ghostHarmonySemitones: 0,
    },
    sf2Meta: {
      keyRangeLow: loKey,
      keyRangeHigh: hiKey,
      suggestedRootNotes: roots,
      loopEnabled: sfPatch.loopEnabled,
    },
  };
}

function buildReferenceTimbrePatch(
  fileName: string,
  profile: ReferenceTimbreProfile
): SoundDesignPatch {
  const baseName = stripExt(fileName).slice(0, 24) || "Timbre_Muestra";
  const subtleDrive = Math.round(profile.dynamics.saturationDrive * 0.65 * 100) / 100;
  const subtleRoom = Math.round(Math.min(0.18, profile.dynamics.reverbMix * 0.65) * 100) / 100;
  return {
    patchName: baseName,
    sonicSummary: `Transferencia exacta de timbre desde "${fileName}" preservando las notas y el ritmo originales de tu pista.`,
    category: "Muestra WAV Exacta",
    synthCore: {
      ...TRANSPARENT_SYNTH_CORE,
      pluckBrightness: Math.round(profile.dynamics.brightness * 100) / 100,
      harmonicDecay: Math.round(profile.dynamics.harmonicDecay * 100) / 100,
      attackSec: Math.round(profile.envelope.attackSec * 1000) / 1000,
      decaySec: Math.round(profile.envelope.decaySec * 100) / 100,
      sustainLevel: Math.round(profile.envelope.sustainLevel * 100) / 100,
      releaseSec: Math.round(profile.envelope.releaseSec * 100) / 100,
    },
    dspChain: {
      ...TRANSPARENT_DSP_CHAIN,
      filterCutoffHz: 16500,
      lowGainDb: 0,
      midGainDb: 0,
      highGainDb: 0,
      saturationDrive: subtleDrive,
      saturationType: subtleDrive > 0.04 ? profile.dynamics.saturationType : "clean",
      reverbMix: subtleRoom,
      reverbDecaySec: Math.round(profile.dynamics.reverbDecaySec * 100) / 100,
      reverbDampingHz: Math.round(profile.dynamics.reverbDampingHz),
    },
    midiTransform: {
      gmProgram: 0,
      gmProgramLabel: "Timbre de muestra WAV",
      transposeSemitones: 0,
      velocityScale: 1,
      humanizeMs: 7,
      ccBrightness: Math.round(profile.dynamics.brightness * 127),
      ccResonance: 40,
      ccAttack: Math.round(Math.min(127, profile.envelope.attackSec * 400)),
      ccRelease: Math.round(Math.min(127, profile.envelope.releaseSec * 60)),
      ccReverb: Math.round(subtleRoom * 127),
      ccChorus: 0,
      ghostHarmonySemitones: 0,
    },
    sf2Meta: {
      keyRangeLow: 24,
      keyRangeHigh: 96,
      suggestedRootNotes: [profile.rootMidiNote],
      loopEnabled: !profile.envelope.isPercussive,
    },
  };
}

export default function App() {
  const [track, setTrack] = useState<LoadedTrack | null>(null);
  const [prompt, setPrompt] = useState("");
  const [activePatch, setActivePatch] = useState<SoundDesignPatch | null>(null);
  const [referenceSample, setReferenceSample] = useState<ReferenceAudioSample | null>(null);
  const [patchTimbreTarget, setPatchTimbreTarget] = useState<ReferenceAudioSample | null>(null);
  const [abMode, setAbMode] = useState<"original" | "ai">("ai");
  const [isGenerating, setIsGenerating] = useState(false);
  const [isRefining, setIsRefining] = useState(false);
  const [refinePrompt, setRefinePrompt] = useState("");
  const [refineFeedback, setRefineFeedback] = useState<string | null>(null);
  const [editingSoundFontId, setEditingSoundFontId] = useState<string | null>(null);
  const [toneResearch, setToneResearch] = useState<ToneResearchInfo | null>(null);
  const [undoStack, setUndoStack] = useState<SoundSnapshot[]>([]);
  const [isExportingTrack, setIsExportingTrack] = useState(false);
  const [isCapturingPatch, setIsCapturingPatch] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [iframeFolderHelp, setIframeFolderHelp] = useState(false);
  const [pendingShareFile, setPendingShareFile] = useState<File | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [loopEnabled, setLoopEnabled] = useState(false);

  const [activeTab, setActiveTab] = useState<StudioTab>("design");
  const [exportFolderName, setExportFolderName] = useState<string | null>(() =>
    getSelectedExportFolderName()
  );
  const supportsFolderPicker = supportsCustomFolderSelection();
  const insideIframe = isRunningInsideIframe();

  const [banks, setBanks] = useState<SoundFontBankRecord[]>([
    {
      id: "bank_default_1",
      name: "SoundFactory_Custom_Bank",
      createdAt: Date.now(),
      patches: [],
    },
  ]);
  const [activeBankId, setActiveBankId] = useState("bank_default_1");
  const [selectedPatchId, setSelectedPatchId] = useState<string | null>(null);
  const [bankLoaded, setBankLoaded] = useState(false);
  const [isLoadingBank, setIsLoadingBank] = useState(false);
  const [isImportingBank, setIsImportingBank] = useState(false);
  const [isExportingZip, setIsExportingZip] = useState(false);

  const activeBank = banks.find((b) => b.id === activeBankId) ?? banks[0];
  const bankName = activeBank?.name ?? "SoundFactory_Custom_Bank";
  const patches = activeBank?.patches ?? [];

  const updateActiveBankPatches = useCallback(
    (updater: (prev: SoundFontPatch[]) => SoundFontPatch[]) => {
      setBanks((prevBanks) =>
        prevBanks.map((b) =>
          b.id === activeBankId ? { ...b, patches: updater(b.patches) } : b
        )
      );
    },
    [activeBankId]
  );

  const handleChangeBankName = useCallback(
    (name: string) => {
      setBanks((prevBanks) =>
        prevBanks.map((b) => (b.id === activeBankId ? { ...b, name } : b))
      );
    },
    [activeBankId]
  );

  const audioCtxRef = useRef<AudioContext | null>(null);
  const playbackStopRef = useRef<(() => void) | null>(null);
  const dspGraphRef = useRef<DspGraphHandle | null>(null);
  const wavSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const playStartAudioTimeRef = useRef<number>(0);
  const playOffsetRef = useRef<number>(0);
  const playGenRef = useRef<number>(0);
  const wavRateRef = useRef<number>(1);
  const wavAnchorSongPosRef = useRef<number>(0);
  const wavAnchorAudioTimeRef = useRef<number>(0);

  // Live refs so lookahead MIDI scheduler & UI updates never cause audio restarts
  const activePatchRef = useRef<SoundDesignPatch | null>(activePatch);
  const referenceSampleRef = useRef<ReferenceAudioSample | null>(referenceSample);
  const patchTimbreTargetRef = useRef<ReferenceAudioSample | null>(patchTimbreTarget);
  const abModeRef = useRef<"original" | "ai">(abMode);
  const editingSoundFontIdRef = useRef<string | null>(editingSoundFontId);
  const refineFeedbackRef = useRef<string | null>(refineFeedback);
  const toneResearchRef = useRef<ToneResearchInfo | null>(toneResearch);
  const undoStackRef = useRef<SoundSnapshot[]>(undoStack);
  const lastDspEditKeyRef = useRef<string>("");
  const lastDspEditAtRef = useRef<number>(0);
  const loopEnabledRef = useRef<boolean>(loopEnabled);
  const refSampleBufCacheRef = useRef<{
    ctx: AudioContext;
    sample: ReferenceAudioSample;
    buffer: AudioBuffer;
  } | null>(null);
  const timbreProfileCacheRef = useRef<{
    sample: ReferenceAudioSample;
    profile: ReferenceTimbreProfile;
  } | null>(null);
  const conditionedWavCacheRef = useRef<{
    wavBuf: AudioBuffer;
    sample: ReferenceAudioSample;
    conditioned: AudioBuffer;
  } | null>(null);
  const timbreKernelCacheRef = useRef<{
    wavBuf: AudioBuffer;
    sample: ReferenceAudioSample;
    outputSampleRate: number;
    kernel: Float32Array;
  } | null>(null);
  const midiKernelCacheRef = useRef<{
    midi: ParsedMidiFile;
    sample: ReferenceAudioSample;
    outputSampleRate: number;
    kernel: Float32Array | null;
  } | null>(null);
  const dryPatchSampleCacheRef = useRef<Map<string, ReferenceAudioSample>>(new Map());
  activePatchRef.current = activePatch;
  referenceSampleRef.current = referenceSample;
  patchTimbreTargetRef.current = patchTimbreTarget;
  abModeRef.current = abMode;
  editingSoundFontIdRef.current = editingSoundFontId;
  refineFeedbackRef.current = refineFeedback;
  toneResearchRef.current = toneResearch;
  undoStackRef.current = undoStack;
  loopEnabledRef.current = loopEnabled;

  const pushUndoSnapshot = useCallback((label: string) => {
    const snap: SoundSnapshot = {
      label,
      activePatch: cloneDesignPatch(activePatchRef.current),
      referenceSample: referenceSampleRef.current,
      patchTimbreTarget: patchTimbreTargetRef.current,
      abMode: abModeRef.current,
      editingSoundFontId: editingSoundFontIdRef.current,
      refineFeedback: refineFeedbackRef.current,
      toneResearch: toneResearchRef.current,
    };
    const next = [...undoStackRef.current, snap].slice(-25);
    undoStackRef.current = next;
    setUndoStack(next);
  }, []);

  const buildOrGetPatchTimbreTarget = useCallback(
    async (patch: SoundDesignPatch): Promise<ReferenceAudioSample> => {
      const cacheKey = [
        patch.category,
        patch.midiTransform.gmProgram,
        patch.synthCore.osc1Wave,
        patch.synthCore.osc2Wave,
        patch.synthCore.pluckBrightness.toFixed(2),
        patch.synthCore.harmonicDecay.toFixed(2),
        patch.synthCore.attackSec.toFixed(3),
        patch.synthCore.sustainLevel.toFixed(2),
        patch.synthCore.releaseSec.toFixed(2),
      ].join("|");
      const existing = dryPatchSampleCacheRef.current.get(cacheKey);
      if (existing) {
        return existing;
      }
      const dry = await synthesizeDryPatchTimbreBuffer(patch, 44100);
      const target: ReferenceAudioSample = {
        fileName: `${patch.patchName}.wav`,
        sampleRate: dry.sampleRate,
        rootMidiNote: dry.rootMidiNote,
        durationSec: dry.pcmFloat32.length / dry.sampleRate,
        pcmFloat32: dry.pcmFloat32,
        geminiBase64Wav: "",
      };
      dryPatchSampleCacheRef.current.set(cacheKey, target);
      return target;
    },
    []
  );

  const getTimbreProfile = useCallback(
    (sample: ReferenceAudioSample): ReferenceTimbreProfile => {
      const cached = timbreProfileCacheRef.current;
      if (cached && cached.sample === sample) {
        return cached.profile;
      }
      const profile = analyzeReferenceTimbre(
        sample.pcmFloat32,
        sample.sampleRate,
        sample.rootMidiNote
      );
      timbreProfileCacheRef.current = { sample, profile };
      return profile;
    },
    []
  );

  const getConditionedWav = useCallback(
    (wavBuffer: AudioBuffer, sample: ReferenceAudioSample): AudioBuffer => {
      const cached = conditionedWavCacheRef.current;
      if (cached && cached.wavBuf === wavBuffer && cached.sample === sample) {
        return cached.conditioned;
      }
      const profile = getTimbreProfile(sample);
      const conditioned = renderConditionedWavBuffer(wavBuffer, profile);
      conditionedWavCacheRef.current = { wavBuf: wavBuffer, sample, conditioned };
      return conditioned;
    },
    [getTimbreProfile]
  );

  const getWavTimbreKernel = useCallback(
    (
      wavBuffer: AudioBuffer,
      sample: ReferenceAudioSample,
      outputSampleRate: number
    ): Float32Array => {
      const cached = timbreKernelCacheRef.current;
      if (
        cached &&
        cached.wavBuf === wavBuffer &&
        cached.sample === sample &&
        cached.outputSampleRate === outputSampleRate
      ) {
        return cached.kernel;
      }
      const conditioned = getConditionedWav(wavBuffer, sample);
      const sourceMono = extractMonoFromAudioBuffer(conditioned);
      const kernel = computeSpectralTimbreKernel(
        sourceMono,
        conditioned.sampleRate,
        sample.pcmFloat32,
        sample.sampleRate,
        outputSampleRate
      );
      timbreKernelCacheRef.current = {
        wavBuf: wavBuffer,
        sample,
        outputSampleRate,
        kernel,
      };
      return kernel;
    },
    [getConditionedWav]
  );

  const getMidiTimbreKernel = useCallback(
    (
      midi: ParsedMidiFile,
      sample: ReferenceAudioSample,
      outputSampleRate: number
    ): Float32Array | null => {
      const cached = midiKernelCacheRef.current;
      if (
        cached &&
        cached.midi === midi &&
        cached.sample === sample &&
        cached.outputSampleRate === outputSampleRate
      ) {
        return cached.kernel;
      }
      const profile = getTimbreProfile(sample);
      let kernel: Float32Array | null = null;
      if (!profile.isCleanSingleNote) {
        const previewMono = synthesizeReferencePreviewMono(
          midi.notes,
          profile,
          outputSampleRate
        );
        kernel = computeSpectralTimbreKernel(
          previewMono,
          outputSampleRate,
          sample.pcmFloat32,
          sample.sampleRate,
          outputSampleRate
        );
      }
      midiKernelCacheRef.current = { midi, sample, outputSampleRate, kernel };
      return kernel;
    },
    [getTimbreProfile]
  );

  const getOrCreateRefSampleBuffer = useCallback(
    (ctx: AudioContext, sample: ReferenceAudioSample): AudioBuffer => {
      const cached = refSampleBufCacheRef.current;
      if (cached && cached.ctx === ctx && cached.sample === sample) {
        return cached.buffer;
      }
      const channels =
        sample.channelData && sample.channelData.length > 0
          ? sample.channelData
          : [sample.pcmFloat32];
      const buf = ctx.createBuffer(channels.length, channels[0].length, sample.sampleRate);
      channels.forEach((ch, idx) => {
        buf.getChannelData(idx).set(ch);
      });
      refSampleBufCacheRef.current = { ctx, sample, buffer: buf };
      return buf;
    },
    []
  );

  const getAudioContext = useCallback(async (): Promise<AudioContext> => {
    if (!audioCtxRef.current || audioCtxRef.current.state === "closed") {
      audioCtxRef.current = new AudioContext();
    }
    if (audioCtxRef.current.state === "suspended") {
      await audioCtxRef.current.resume();
    }
    return audioCtxRef.current;
  }, []);

  useEffect(() => {
    loadLibraryFromDb().then(async (stored) => {
      if (stored && stored.banks.length > 0) {
        let resolvedBanks = stored.banks;
        const alreadyAcousticV2 =
          typeof window !== "undefined" &&
          window.localStorage.getItem("timbreforge_acoustic_v2") === "1";

        if (!alreadyAcousticV2) {
          try {
            resolvedBanks = await Promise.all(
              stored.banks.map(async (bank) => ({
                ...bank,
                patches: await Promise.all(
                  bank.patches.map(async (p) => {
                    if (!isUserSavedPatch(p) && p.sourcePatch) {
                      const upgradedZones = await renderPatchMultisamples(p.sourcePatch, 44100);
                      return { ...p, zones: upgradedZones };
                    }
                    return p;
                  })
                ),
              }))
            );
            window.localStorage.setItem("timbreforge_acoustic_v2", "1");
          } catch {
            resolvedBanks = stored.banks;
          }
        }

        setBanks(resolvedBanks);
        const resolvedId =
          resolvedBanks.find((b) => b.id === stored.activeBankId)?.id ?? resolvedBanks[0].id;
        setActiveBankId(resolvedId);
        const active = resolvedBanks.find((b) => b.id === resolvedId) ?? resolvedBanks[0];
        if (active.patches.length > 0) {
          setSelectedPatchId(active.patches[0].id);
        }
      } else {
        try {
          const initial = await buildCuratedSoundFontBank("guitarras_oscuras");
          const initialId = "bank_default_1";
          setBanks([
            {
              id: initialId,
              name: initial.bankName,
              createdAt: Date.now(),
              patches: initial.patches,
            },
          ]);
          setActiveBankId(initialId);
          if (initial.patches.length > 0) {
            setSelectedPatchId(initial.patches[0].id);
          }
          if (typeof window !== "undefined") {
            window.localStorage.setItem("timbreforge_acoustic_v2", "1");
          }
        } catch {
          // ignore if offline audio init deferred
        }
      }
      setBankLoaded(true);
    });
  }, []);

  useEffect(() => {
    if (!bankLoaded) return;
    const timer = window.setTimeout(() => {
      saveLibraryToDb(activeBankId, banks);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [activeBankId, banks, bankLoaded]);

  const stopPlayback = useCallback((resetCursor = false) => {
    playGenRef.current += 1;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (playbackStopRef.current) {
      playbackStopRef.current();
      playbackStopRef.current = null;
    }
    dspGraphRef.current = null;
    wavSourceRef.current = null;
    setIsPlaying(false);
    if (resetCursor) {
      playOffsetRef.current = 0;
      setCurrentTimeSec(0);
    }
  }, []);

  // Smooth live DSP param updates without restarting or cutting audio
  useEffect(() => {
    if (!isPlaying || !dspGraphRef.current) return;
    const bypass = abMode === "original" || (!activePatch && !referenceSample);
    const dsp = activePatch
      ? activePatch.dspChain
      : referenceSample
      ? TRANSPARENT_DSP_CHAIN
      : DEFAULT_DSP_CHAIN;
    const wavTimbreSource = referenceSample ?? patchTimbreTarget;
    const timbreKernel =
      !bypass && audioCtxRef.current
        ? track?.kind === "wav" && track.audioBuffer && wavTimbreSource
          ? getWavTimbreKernel(
              track.audioBuffer,
              wavTimbreSource,
              audioCtxRef.current.sampleRate
            )
          : track?.kind === "midi" && track.midi && referenceSample
          ? getMidiTimbreKernel(
              track.midi,
              referenceSample,
              audioCtxRef.current.sampleRate
            )
          : null
        : null;
    dspGraphRef.current.updateParams(dsp, bypass, null, timbreKernel);

    if (wavSourceRef.current && audioCtxRef.current) {
      const ctxNow = audioCtxRef.current.currentTime;
      const elapsedSinceAnchor = Math.max(0, ctxNow - wavAnchorAudioTimeRef.current);
      wavAnchorSongPosRef.current += elapsedSinceAnchor * wavRateRef.current;
      wavAnchorAudioTimeRef.current = ctxNow;

      const nextRate = bypass
        ? 1
        : Math.pow(2, (dsp.pitchShiftSemitones * 100 + dsp.fineTuneCents) / 1200);
      wavRateRef.current = Number.isFinite(nextRate) ? Math.max(0.25, Math.min(4, nextRate)) : 1;
      wavSourceRef.current.playbackRate.setTargetAtTime(wavRateRef.current, ctxNow, 0.03);
    }
  }, [
    isPlaying,
    abMode,
    activePatch,
    referenceSample,
    patchTimbreTarget,
    track,
    getWavTimbreKernel,
    getMidiTimbreKernel,
  ]);

  const startPlaybackAt = useCallback(
    async (startOffsetSec: number) => {
      if (!track) return;
      stopPlayback(false);
      const myGen = playGenRef.current;

      let ctx: AudioContext;
      try {
        ctx = await getAudioContext();
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : "No se pudo inicializar el motor de audio."
        );
        return;
      }

      if (myGen !== playGenRef.current) {
        return;
      }

      const initialPatch = activePatchRef.current;
      const hasAiOrSample = Boolean(initialPatch || referenceSampleRef.current);
      const initialBypass = abModeRef.current === "original" || !hasAiOrSample;
      const initialDsp = initialPatch
        ? initialPatch.dspChain
        : referenceSampleRef.current
        ? TRANSPARENT_DSP_CHAIN
        : DEFAULT_DSP_CHAIN;

      const isUsingWavSource = track.kind === "wav" && Boolean(track.audioBuffer);
      let activeWavTarget = referenceSampleRef.current ?? patchTimbreTargetRef.current;
      if (!initialBypass && isUsingWavSource && !activeWavTarget && initialPatch) {
        try {
          activeWavTarget = await buildOrGetPatchTimbreTarget(initialPatch);
          if (myGen !== playGenRef.current) return;
          patchTimbreTargetRef.current = activeWavTarget;
          setPatchTimbreTarget(activeWavTarget);
        } catch {
          // proceed with DSP only if dry patch render fails
        }
      }

      let graph: DspGraphHandle;
      try {
        const initialTimbreKernel =
          !initialBypass
            ? isUsingWavSource && track.audioBuffer && activeWavTarget
              ? getWavTimbreKernel(
                  track.audioBuffer,
                  activeWavTarget,
                  ctx.sampleRate
                )
              : track.kind === "midi" && track.midi && referenceSampleRef.current
              ? getMidiTimbreKernel(
                  track.midi,
                  referenceSampleRef.current,
                  ctx.sampleRate
                )
              : null
            : null;
        graph = buildDspGraph(ctx, initialDsp, initialBypass, false, null, initialTimbreKernel);
        graph.output.connect(ctx.destination);
        dspGraphRef.current = graph;
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : "No se pudo iniciar la cadena de efectos."
        );
        return;
      }

      const offset = Math.max(0, Math.min(Math.max(0, track.durationSec - 0.05), startOffsetSec));

      let stopped = false;
      let schedulerTimer: number | null = null;
      let wavSource: AudioBufferSourceNode | null = null;
      const audioStartTime = ctx.currentTime + 0.035;

      const handleTrackFinished = () => {
        if (stopped || myGen !== playGenRef.current) return;
        if (loopEnabledRef.current) {
          void startPlaybackAt(0);
        } else {
          stopPlayback(true);
        }
      };

      if (isUsingWavSource && track.audioBuffer) {
        const src = ctx.createBufferSource();
        src.buffer =
          !initialBypass && activeWavTarget
            ? getConditionedWav(track.audioBuffer, activeWavTarget)
            : track.audioBuffer;
        const initRate = initialBypass
          ? 1
          : Math.pow(2, (initialDsp.pitchShiftSemitones * 100 + initialDsp.fineTuneCents) / 1200);
        const safeRate = Number.isFinite(initRate) ? Math.max(0.25, Math.min(4, initRate)) : 1;
        src.playbackRate.value = safeRate;
        wavRateRef.current = safeRate;
        wavAnchorSongPosRef.current = offset;
        wavAnchorAudioTimeRef.current = audioStartTime;

        src.onended = () => {
          if (!stopped && myGen === playGenRef.current) {
            handleTrackFinished();
          }
        };
        src.connect(graph.input);
        src.start(audioStartTime, offset);
        wavSource = src;
        wavSourceRef.current = src;
      } else if (track.kind === "midi" && track.midi) {
        const rawNotes = track.midi.notes;
        const notes: MidiNoteEvent[] =
          rawNotes.length > 0
            ? rawNotes
            : [
                {
                  note: referenceSampleRef.current?.rootMidiNote ?? 60,
                  velocity: 100,
                  startSec: 0.02,
                  durationSec: Math.min(2.4, track.durationSec),
                  channel: 0,
                  trackIndex: 0,
                },
              ];
        let nextNoteIdx = notes.findIndex((n) => n.startSec >= offset - 0.02);
        if (nextNoteIdx === -1) nextNoteIdx = notes.length;

        const spanningNotes: MidiNoteEvent[] =
          offset > 0.02
            ? notes
                .slice(0, nextNoteIdx)
                .filter((n) => n.startSec + n.durationSec > offset + 0.05)
                .slice(-6)
                .map((n) => ({
                  ...n,
                  startSec: offset,
                  durationSec: Math.max(0.08, n.startSec + n.durationSec - offset),
                }))
            : [];
        let spanningTriggered = false;

        const lookaheadSec = 0.22;
        const pumpMidi = () => {
          if (stopped || myGen !== playGenRef.current) return;
          const nowAudio = ctx.currentTime;
          const songPos = offset + (nowAudio - audioStartTime);
          const horizon = songPos + lookaheadSec;

          const patchNow = activePatchRef.current;
          const refSampleNow =
            abModeRef.current !== "original" ? referenceSampleRef.current : null;
          const bypassNow =
            abModeRef.current === "original" || (!patchNow && !refSampleNow);
          const core =
            !bypassNow && patchNow
              ? patchNow.synthCore
              : refSampleNow
              ? TRANSPARENT_SYNTH_CORE
              : DEFAULT_SYNTH_CORE;
          const transpose =
            !bypassNow && patchNow
              ? patchNow.dspChain.pitchShiftSemitones !== 0
                ? patchNow.dspChain.pitchShiftSemitones
                : patchNow.midiTransform.transposeSemitones
              : 0;
          const harmony = !bypassNow && patchNow ? patchNow.midiTransform.ghostHarmonySemitones : 0;
          const velScale = !bypassNow && patchNow ? patchNow.midiTransform.velocityScale : 1;
          const rawHumanize =
            !bypassNow && patchNow
              ? patchNow.midiTransform.humanizeMs
              : refSampleNow
              ? 7
              : 9;
          const humanizeSec = Math.max(0, Math.min(28, rawHumanize)) / 1000;
          const modelHint: AcousticModelHint =
            !bypassNow && patchNow
              ? {
                  category: patchNow.category,
                  patchName: patchNow.patchName,
                  gmProgram: patchNow.midiTransform.gmProgram,
                }
              : {
                  category: "Cuerda pulsada",
                  patchName: "Guitarra Acustica",
                  gmProgram: 25,
                };
          const refProfile = !bypassNow && refSampleNow ? getTimbreProfile(refSampleNow) : null;
          const refBuf =
            !bypassNow && refSampleNow && refSampleNow.pcmFloat32.length > 0
              ? getOrCreateRefSampleBuffer(ctx, refSampleNow)
              : null;

          if (!spanningTriggered) {
            spanningTriggered = true;
            for (const n of spanningNotes) {
              const vel = Math.max(16, Math.min(127, Math.round(n.velocity * velScale)));
              if (refProfile && refSampleNow) {
                scheduleTimbreMidiNote(
                  ctx,
                  graph.input,
                  n.note,
                  vel,
                  audioStartTime,
                  n.durationSec,
                  refProfile,
                  refBuf,
                  core,
                  transpose,
                  false
                );
              } else {
                scheduleSynthNote(
                  ctx,
                  graph.input,
                  n.note,
                  vel,
                  audioStartTime,
                  n.durationSec,
                  core,
                  transpose,
                  modelHint,
                  false
                );
              }
            }
          }

          while (nextNoteIdx < notes.length && notes[nextNoteIdx].startSec <= horizon) {
            const idx = nextNoteIdx++;
            const n = notes[idx];
            const microOffset = (((idx * 37 + n.note * 13) % 11) / 10) * humanizeSec;
            const when = Math.max(
              nowAudio + 0.01,
              audioStartTime + (n.startSec - offset) + microOffset
            );
            const vel = Math.max(16, Math.min(127, Math.round(n.velocity * velScale)));
            if (refProfile && refSampleNow) {
              scheduleTimbreMidiNote(
                ctx,
                graph.input,
                n.note,
                vel,
                when,
                n.durationSec,
                refProfile,
                refBuf,
                core,
                transpose,
                false
              );
              if (harmony !== 0) {
                scheduleTimbreMidiNote(
                  ctx,
                  graph.input,
                  n.note + harmony,
                  Math.round(vel * 0.52),
                  when + 0.008,
                  n.durationSec,
                  refProfile,
                  refBuf,
                  core,
                  transpose,
                  false
                );
              }
            } else {
              scheduleSynthNote(
                ctx,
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
                  ctx,
                  graph.input,
                  n.note + harmony,
                  Math.round(vel * 0.52),
                  when + 0.008,
                  n.durationSec,
                  core,
                  transpose,
                  modelHint,
                  false
                );
              }
            }
          }

          if (songPos >= track.durationSec + 0.06) {
            handleTrackFinished();
          }
        };

        pumpMidi();
        schedulerTimer = window.setInterval(pumpMidi, 40);
      }

      playbackStopRef.current = () => {
        if (stopped) return;
        stopped = true;
        if (schedulerTimer !== null) {
          window.clearInterval(schedulerTimer);
          schedulerTimer = null;
        }
        if (wavSource) {
          wavSource.onended = null;
          try {
            wavSource.stop();
          } catch {
            // ignore
          }
          try {
            wavSource.disconnect();
          } catch {
            // ignore
          }
        }
        graph.cleanup();
        try {
          graph.output.disconnect();
        } catch {
          // ignore
        }
      };

      playOffsetRef.current = offset;
      playStartAudioTimeRef.current = audioStartTime;
      setIsPlaying(true);

      const tick = () => {
        if (stopped || myGen !== playGenRef.current) return;
        const nowAudio = ctx.currentTime;
        const pos = isUsingWavSource
          ? wavAnchorSongPosRef.current +
            Math.max(0, nowAudio - wavAnchorAudioTimeRef.current) * wavRateRef.current
          : offset + Math.max(0, nowAudio - audioStartTime);

        if (pos >= track.durationSec) {
          handleTrackFinished();
          return;
        }
        playOffsetRef.current = pos;
        setCurrentTimeSec(pos);
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    },
    [
      track,
      getAudioContext,
      getOrCreateRefSampleBuffer,
      getTimbreProfile,
      getConditionedWav,
      getWavTimbreKernel,
      getMidiTimbreKernel,
      buildOrGetPatchTimbreTarget,
      stopPlayback,
    ]
  );

  const handleUploadFile = async (file: File) => {
    stopPlayback(true);
    setErrorMessage(null);
    setStatusNotice(null);

    try {
      const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
      const arrayBuf = await file.arrayBuffer();

      if (ext === "mid" || ext === "midi") {
        const parsed = parseMidiBytes(new Uint8Array(arrayBuf));
        if (parsed.notes.length === 0) {
          throw new Error("El archivo MIDI no contiene notas melódicas reproducibles.");
        }
        setTrack({
          id: `track_${Date.now()}`,
          kind: "midi",
          fileName: file.name,
          durationSec: parsed.durationSec,
          sampleRate: 44100,
          channels: 2,
          midi: parsed,
          waveformPeaks: [],
        });
      } else {
        const ctx = await getAudioContext();
        const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
        setTrack({
          id: `track_${Date.now()}`,
          kind: "wav",
          fileName: file.name,
          durationSec: decoded.duration,
          sampleRate: decoded.sampleRate,
          channels: decoded.numberOfChannels,
          audioBuffer: decoded,
          waveformPeaks: computeWaveformPeaks(decoded, 160),
        });
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "No se pudo leer el archivo de audio o MIDI."
      );
    }
  };

  const handleLoadDemoMidi = useCallback(() => {
    stopPlayback(true);
    setErrorMessage(null);
    const bytes = createDemoMidiBytes();
    const parsed = parseMidiBytes(bytes);
    setTrack({
      id: `demo_midi_${Date.now()}`,
      kind: "midi",
      fileName: "Arpegio_Melancolico_Demo.mid",
      durationSec: parsed.durationSec,
      sampleRate: 44100,
      channels: 2,
      midi: parsed,
      waveformPeaks: [],
    });
  }, [stopPlayback]);

  const handleLoadDemoWav = useCallback(async () => {
    stopPlayback(true);
    setErrorMessage(null);
    const buffer = await createDemoWavBuffer();
    setTrack({
      id: `demo_wav_${Date.now()}`,
      kind: "wav",
      fileName: "Guitarra_Limpia_Demo.wav",
      durationSec: buffer.duration,
      sampleRate: buffer.sampleRate,
      channels: buffer.numberOfChannels,
      audioBuffer: buffer,
      waveformPeaks: computeWaveformPeaks(buffer, 160),
    });
  }, [stopPlayback]);

  useEffect(() => {
    handleLoadDemoMidi();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleUploadReferenceSample = async (file: File) => {
    setErrorMessage(null);
    setStatusNotice(null);

    try {
      const ctx = await getAudioContext();
      const arrayBuf = await file.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
      const channelData = extractExactSampleChannels(decoded, 12);
      if (channelData.length === 0 || channelData[0].length < 64) {
        throw new Error("El archivo de muestra está vacío o no contiene audio detectable.");
      }

      const len = channelData[0].length;
      const monoForAnalysis = new Float32Array(len);
      if (channelData.length >= 2) {
        const l = channelData[0];
        const r = channelData[1];
        for (let i = 0; i < len; i++) {
          monoForAnalysis[i] = (l[i] + r[i]) * 0.5;
        }
      } else {
        monoForAnalysis.set(channelData[0]);
      }

      const rootMidiNote = detectFundamentalMidiNote(monoForAnalysis, decoded.sampleRate);
      const geminiMaxSamples = Math.min(len, Math.floor(decoded.sampleRate * 2.4));
      const geminiSnippet = monoForAnalysis.subarray(0, geminiMaxSamples);
      const geminiSr = Math.min(decoded.sampleRate, 22050);
      const geminiMono = downsampleMonoPcm(geminiSnippet, decoded.sampleRate, geminiSr);
      const wavBytes = float32ToWavBytes(geminiMono, geminiSr);
      const geminiBase64Wav = uint8ArrayToBase64(wavBytes);

      const profile = analyzeReferenceTimbre(
        monoForAnalysis,
        decoded.sampleRate,
        rootMidiNote
      );
      const sample: ReferenceAudioSample = {
        fileName: file.name,
        sampleRate: decoded.sampleRate,
        rootMidiNote: profile.rootMidiNote,
        durationSec: len / decoded.sampleRate,
        pcmFloat32: monoForAnalysis,
        channelData,
        pitchLocked: false,
        geminiBase64Wav,
      };
      const exactPatch = buildReferenceTimbrePatch(file.name, profile);

      if (activePatchRef.current || referenceSampleRef.current) {
        pushUndoSnapshot(`Cargar muestra "${file.name}"`);
      }
      lastDspEditAtRef.current = 0;
      lastDspEditKeyRef.current = "";

      referenceSampleRef.current = sample;
      abModeRef.current = "ai";
      activePatchRef.current = exactPatch;
      toneResearchRef.current = null;
      timbreProfileCacheRef.current = { sample, profile };
      conditionedWavCacheRef.current = null;
      timbreKernelCacheRef.current = null;
      midiKernelCacheRef.current = null;
      refSampleBufCacheRef.current = null;

      patchTimbreTargetRef.current = null;
      setPatchTimbreTarget(null);
      setReferenceSample(sample);
      setActivePatch(exactPatch);
      setEditingSoundFontId(null);
      setRefineFeedback(null);
      setToneResearch(null);
      setAbMode("ai");
      setPrompt("");

      if (track?.kind === "wav" && track.audioBuffer) {
        getWavTimbreKernel(track.audioBuffer, sample, ctx.sampleRate);
        if (isPlaying) {
          void startPlaybackAt(playOffsetRef.current);
        }
      } else if (track?.kind === "midi" && track.midi) {
        getMidiTimbreKernel(track.midi, sample, ctx.sampleRate);
      }

      setStatusNotice(
        `Timbre exacto de "${file.name}" aplicado conservando las notas y el ritmo originales de tu pista.`
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "No se pudo cargar el WAV de muestra de referencia."
      );
    }
  };

  const handleClearReferenceSample = () => {
    if (activePatchRef.current || referenceSampleRef.current) {
      pushUndoSnapshot("Quitar muestra de referencia");
    }
    lastDspEditAtRef.current = 0;
    lastDspEditKeyRef.current = "";
    referenceSampleRef.current = null;
    setReferenceSample(null);
    refSampleBufCacheRef.current = null;
    timbreProfileCacheRef.current = null;
    conditionedWavCacheRef.current = null;
    timbreKernelCacheRef.current = null;
    midiKernelCacheRef.current = null;
    if (activePatchRef.current?.category === "Muestra WAV Exacta") {
      activePatchRef.current = null;
      setActivePatch(null);
    }
    if (isPlaying && track?.kind === "wav") {
      void startPlaybackAt(playOffsetRef.current);
    }
    setStatusNotice("Muestra de sonido de referencia retirada.");
  };

  const handleAuditionReferenceSample = async () => {
    if (!referenceSample) return;
    setErrorMessage(null);
    try {
      const ctx = await getAudioContext();
      const buf = getOrCreateRefSampleBuffer(ctx, referenceSample);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const gain = ctx.createGain();
      gain.gain.value = 0.85;
      src.connect(gain);
      gain.connect(ctx.destination);
      src.onended = () => {
        try {
          src.disconnect();
          gain.disconnect();
        } catch {
          // ignore
        }
      };
      src.start(ctx.currentTime);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "No se pudo reproducir la muestra de referencia."
      );
    }
  };

  const parseApiJson = async (
    res: Response
  ): Promise<{ patch?: SoundDesignPatch; toneResearch?: ToneResearchInfo | null; error?: string }> => {
    const raw = await res.text();
    try {
      return JSON.parse(raw) as {
        patch?: SoundDesignPatch;
        toneResearch?: ToneResearchInfo | null;
        error?: string;
      };
    } catch {
      const lower = raw.trim().toLowerCase();
      if (lower.startsWith("<!doctype") || lower.startsWith("<html")) {
        throw new Error(
          `El servidor devolvió una página HTML (HTTP ${res.status}) en lugar de datos JSON. Recarga la página o abre la aplicación desde la URL de desarrollo.`
        );
      }
      throw new Error(`Respuesta inesperada del servidor (HTTP ${res.status}).`);
    }
  };

  const handleGenerateSound = async () => {
    if (!track || (!prompt.trim() && !referenceSample)) return;
    setErrorMessage(null);
    setStatusNotice(null);
    setRefineFeedback(null);

    if (referenceSample && !prompt.trim()) {
      pushUndoSnapshot(`Timbre de "${referenceSample.fileName}"`);
      lastDspEditAtRef.current = 0;
      lastDspEditKeyRef.current = "";
      const profile = getTimbreProfile(referenceSample);
      const exactPatch = buildReferenceTimbrePatch(referenceSample.fileName, profile);
      activePatchRef.current = exactPatch;
      abModeRef.current = "ai";
      toneResearchRef.current = null;
      setActivePatch(exactPatch);
      setEditingSoundFontId(null);
      setToneResearch(null);
      setAbMode("ai");
      setStatusNotice(
        `Timbre exacto de "${referenceSample.fileName}" aplicado conservando las notas y el ritmo de tu pista.`
      );
      return;
    }

    setIsGenerating(true);

    try {
      const trackContext =
        track.kind === "midi" && track.midi
          ? {
              bpm: track.midi.bpm,
              noteCount: track.midi.notes.length,
              durationSec: Number(track.durationSec.toFixed(2)),
            }
          : {
              sampleRate: track.sampleRate,
              channels: track.channels,
              durationSec: Number(track.durationSec.toFixed(2)),
            };

      const res = await fetch(getApiUrl("/api/sound-design"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: prompt.trim(),
          sourceType: track.kind,
          trackContext,
          referenceAudio: referenceSample
            ? {
                base64: referenceSample.geminiBase64Wav,
                mimeType: "audio/wav",
                fileName: referenceSample.fileName,
              }
            : undefined,
        }),
      });

      const data = await parseApiJson(res);
      if (!res.ok || !data.patch) {
        throw new Error(data.error || "No se pudo generar el perfil sonoro.");
      }

      const rawPatch = data.patch as SoundDesignPatch;
      const generated: SoundDesignPatch = referenceSample
        ? (() => {
            const baseTimbre = buildReferenceTimbrePatch(
              referenceSample.fileName,
              getTimbreProfile(referenceSample)
            );
            return {
              ...rawPatch,
              synthCore: { ...baseTimbre.synthCore },
              midiTransform: {
                ...rawPatch.midiTransform,
                transposeSemitones: 0,
                ghostHarmonySemitones: 0,
                humanizeMs: 7,
              },
            };
          })()
        : rawPatch;

      pushUndoSnapshot(`Crear "${generated.patchName}"`);
      lastDspEditAtRef.current = 0;
      lastDspEditKeyRef.current = "";

      activePatchRef.current = generated;
      abModeRef.current = "ai";
      toneResearchRef.current = data.toneResearch ?? null;
      setActivePatch(generated);
      setEditingSoundFontId(null);
      setToneResearch(data.toneResearch ?? null);
      setAbMode("ai");

      if (!referenceSample) {
        const dryTarget = await buildOrGetPatchTimbreTarget(generated);
        patchTimbreTargetRef.current = dryTarget;
        setPatchTimbreTarget(dryTarget);
        if (isPlaying && track.kind === "wav") {
          void startPlaybackAt(playOffsetRef.current);
        }
      }

      setStatusNotice(
        referenceSample
          ? `Muestra "${referenceSample.fileName}" combinada con tus indicaciones (${generated.patchName}).`
          : data.toneResearch
          ? `Sonido "${generated.patchName}" investigado en la web y aplicado a la pista.`
          : `Timbre "${generated.patchName}" aplicado a la pista.`
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Error de conexión con la IA.");
    } finally {
      setIsGenerating(false);
    }
  };

  const handleRefineSound = async (customInstruction?: string) => {
    const instruction = (customInstruction ?? refinePrompt).trim();
    if (!track || !activePatch || !instruction) return;
    setIsRefining(true);
    setErrorMessage(null);
    setStatusNotice(null);
    setRefineFeedback(null);

    try {
      const res = await fetch(getApiUrl("/api/sound-design"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: instruction,
          mode: "refine",
          currentPatch: activePatch,
          sourceType: track.kind,
        }),
      });

      const data = await parseApiJson(res);
      if (!res.ok || !data.patch) {
        throw new Error(data.error || "No se pudo ajustar el timbre.");
      }

      const rawRefined = data.patch as SoundDesignPatch;
      const askedOctaveOrPitch = /octava|grave|agud|semitono|transp|afin|tono|pitch/i.test(
        instruction
      );
      const syncedTranspose = askedOctaveOrPitch
        ? rawRefined.dspChain.pitchShiftSemitones !== 0
          ? rawRefined.dspChain.pitchShiftSemitones
          : rawRefined.midiTransform.transposeSemitones
        : activePatch.dspChain.pitchShiftSemitones !== 0
        ? activePatch.dspChain.pitchShiftSemitones
        : activePatch.midiTransform.transposeSemitones;

      const preserveExistingName =
        !data.toneResearch &&
        (Boolean(editingSoundFontId) || activePatch.patchName !== "Timbre_Muestra");

      const refined: SoundDesignPatch = {
        ...rawRefined,
        patchName: (preserveExistingName ? activePatch.patchName : rawRefined.patchName) || rawRefined.patchName,
        dspChain: {
          ...rawRefined.dspChain,
          pitchShiftSemitones: syncedTranspose,
        },
        midiTransform: {
          ...rawRefined.midiTransform,
          transposeSemitones: syncedTranspose,
          ghostHarmonySemitones: referenceSample ? 0 : rawRefined.midiTransform.ghostHarmonySemitones,
          humanizeMs: referenceSample ? 7 : rawRefined.midiTransform.humanizeMs,
        },
      };

      pushUndoSnapshot(`Ajuste IA "${instruction.slice(0, 32)}"`);
      lastDspEditAtRef.current = 0;
      lastDspEditKeyRef.current = "";

      activePatchRef.current = refined;
      abModeRef.current = "ai";
      toneResearchRef.current = data.toneResearch ?? null;
      setActivePatch(refined);
      setToneResearch(data.toneResearch ?? null);
      setAbMode("ai");
      if (!customInstruction) {
        setRefinePrompt("");
      }

      if (!referenceSample) {
        const prevDryTarget = patchTimbreTargetRef.current;
        const nextDryTarget = await buildOrGetPatchTimbreTarget(refined);
        patchTimbreTargetRef.current = nextDryTarget;
        setPatchTimbreTarget(nextDryTarget);
        if (isPlaying && track.kind === "wav" && nextDryTarget !== prevDryTarget) {
          void startPlaybackAt(playOffsetRef.current);
        }
      }

      const summaryParts = [
        `Filtro ${Math.round(refined.dspChain.filterCutoffHz)} Hz`,
        `Saturación ${Math.round(refined.dspChain.saturationDrive * 100)}% (${refined.dspChain.saturationType})`,
        `Medios ${refined.dspChain.midGainDb > 0 ? "+" : ""}${refined.dspChain.midGainDb.toFixed(1)} dB`,
        `Reverb ${Math.round(refined.dspChain.reverbMix * 100)}%`,
      ];
      if (syncedTranspose !== 0) {
        summaryParts.push(`Tono ${syncedTranspose > 0 ? `+${syncedTranspose}` : syncedTranspose} st`);
      }
      setRefineFeedback(`Ajuste "${instruction}" aplicado · ${summaryParts.join(" · ")}`);
      setStatusNotice(`Ajuste "${instruction}" aplicado a "${refined.patchName}".`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Error al refinar el sonido con la IA.");
    } finally {
      setIsRefining(false);
    }
  };

  const handleRenameActivePatch = (name: string) => {
    const clean = name.slice(0, 40);
    if (activePatchRef.current) {
      activePatchRef.current = { ...activePatchRef.current, patchName: clean };
    }
    setActivePatch((prev) => (prev ? { ...prev, patchName: clean } : prev));
  };

  const handleUpdateDsp = (partial: Partial<DspChainParams>) => {
    const current = activePatchRef.current;
    if (!current) return;

    const editKey = Object.keys(partial).sort().join(",");
    const now = Date.now();
    if (
      editKey !== lastDspEditKeyRef.current ||
      now - lastDspEditAtRef.current > 650
    ) {
      pushUndoSnapshot("Ajuste manual DSP");
    }
    lastDspEditKeyRef.current = editKey;
    lastDspEditAtRef.current = now;

    const nextPitch =
      partial.pitchShiftSemitones !== undefined
        ? partial.pitchShiftSemitones
        : current.dspChain.pitchShiftSemitones;
    const updated: SoundDesignPatch = {
      ...current,
      dspChain: {
        ...current.dspChain,
        ...partial,
      },
      midiTransform: {
        ...current.midiTransform,
        transposeSemitones: nextPitch,
      },
    };
    activePatchRef.current = updated;
    setActivePatch(updated);
  };

  const handleUndoSoundAdjustment = useCallback(() => {
    const stack = undoStackRef.current;
    if (stack.length === 0) return;

    const prevSnap = stack[stack.length - 1];
    const remaining = stack.slice(0, -1);
    undoStackRef.current = remaining;
    setUndoStack(remaining);

    lastDspEditAtRef.current = 0;
    lastDspEditKeyRef.current = "";

    const prevRef = referenceSampleRef.current;
    const prevTarget = patchTimbreTargetRef.current;
    const prevAb = abModeRef.current;

    const restoredPatch = cloneDesignPatch(prevSnap.activePatch);
    activePatchRef.current = restoredPatch;
    referenceSampleRef.current = prevSnap.referenceSample;
    patchTimbreTargetRef.current = prevSnap.patchTimbreTarget;
    abModeRef.current = prevSnap.abMode;
    editingSoundFontIdRef.current = prevSnap.editingSoundFontId;
    refineFeedbackRef.current = prevSnap.refineFeedback;
    toneResearchRef.current = prevSnap.toneResearch;

    if (
      prevRef !== prevSnap.referenceSample ||
      prevTarget !== prevSnap.patchTimbreTarget
    ) {
      refSampleBufCacheRef.current = null;
      timbreProfileCacheRef.current = null;
      conditionedWavCacheRef.current = null;
      timbreKernelCacheRef.current = null;
      midiKernelCacheRef.current = null;
    }

    setActivePatch(restoredPatch);
    setReferenceSample(prevSnap.referenceSample);
    setPatchTimbreTarget(prevSnap.patchTimbreTarget);
    setAbMode(prevSnap.abMode);
    setEditingSoundFontId(prevSnap.editingSoundFontId);
    setRefineFeedback(prevSnap.refineFeedback);
    setToneResearch(prevSnap.toneResearch);
    setErrorMessage(null);
    setStatusNotice(`Se deshizo el último ajuste (${prevSnap.label}).`);

    if (
      isPlaying &&
      track?.kind === "wav" &&
      (prevRef !== prevSnap.referenceSample ||
        prevTarget !== prevSnap.patchTimbreTarget ||
        prevAb !== prevSnap.abMode)
    ) {
      void startPlaybackAt(playOffsetRef.current);
    }
  }, [isPlaying, track, startPlaybackAt]);

  const handleChangeAbMode = (mode: "original" | "ai") => {
    abModeRef.current = mode;
    setAbMode(mode);
    if (
      isPlaying &&
      track?.kind === "wav" &&
      (referenceSampleRef.current || patchTimbreTargetRef.current)
    ) {
      void startPlaybackAt(playOffsetRef.current);
    }
  };

  const applySaveOutcome = (outcome: SaveOutcome, filename: string, label: string) => {
    if (outcome.method === "directory") {
      setIframeFolderHelp(false);
      setPendingShareFile(null);
      setStatusNotice(
        `${label} guardado en la carpeta "${outcome.directoryName ?? "elegida"}": ${filename}`
      );
      return;
    }
    if (outcome.method === "picker") {
      setIframeFolderHelp(false);
      setPendingShareFile(null);
      setStatusNotice(`${label} guardado en la carpeta elegida: ${filename}`);
      return;
    }
    if (outcome.method === "share") {
      setIframeFolderHelp(false);
      setPendingShareFile(null);
      setStatusNotice(`${label} guardado en la ubicación elegida (${filename}).`);
      return;
    }

    setPendingShareFile(outcome.shareFile ?? null);
    if (outcome.iframeBlocked) {
      setIframeFolderHelp(true);
      setStatusNotice(
        `${label} descargado (${filename}). El navegador bloquea elegir carpetas dentro de la vista integrada; ábrela en pestaña nueva para guardar en cualquier carpeta.`
      );
    } else if (outcome.mobileFolderUnsupported) {
      setIframeFolderHelp(false);
      setStatusNotice(
        `${label} descargado (${filename}). En navegadores móviles, la descarga directa solo ofrece Descargas o Tarjeta SD; pulsa «Guardar en otra carpeta...» para enviarlo a Archivos, Drive o cualquier carpeta.`
      );
    } else {
      setIframeFolderHelp(false);
      setStatusNotice(
        `${label} descargado (${filename}). Activa «Elegir carpeta de destino» en SoundFont o abre en pestaña nueva para seleccionar carpeta.`
      );
    }
  };

  const handleChooseExportFolder = async () => {
    setErrorMessage(null);
    const res = await pickDefaultExportFolder();
    if (res.ok && res.folderName) {
      setExportFolderName(res.folderName);
      setIframeFolderHelp(false);
      setStatusNotice(
        `Carpeta de destino fijada en "${res.folderName}". Los próximos archivos WAV, MIDI y SoundFont se guardarán ahí directamente.`
      );
    } else if (res.iframeBlocked) {
      setIframeFolderHelp(true);
      setStatusNotice(
        "El navegador bloquea elegir carpetas dentro de esta vista integrada. Abre el estudio en una pestaña nueva para elegir cualquier carpeta de tu equipo."
      );
    } else if (res.unsupported) {
      setStatusNotice(
        "Este navegador no permite fijar carpetas locales; usa «Guardar en otra carpeta...» tras exportar para enviarlo a Archivos o Drive."
      );
    }
  };

  const handleClearExportFolder = () => {
    clearSelectedExportFolder();
    setExportFolderName(null);
    setStatusNotice("Carpeta fija retirada: volverás a elegir ubicación al exportar.");
  };

  const handleSaveBlobToTarget = async (
    filename: string,
    types: SaveFileTypeOption[],
    mimeType: string,
    label: string,
    buildBlob: () => Promise<Blob> | Blob
  ) => {
    const target = await prepareSaveTarget(filename, types, mimeType);
    if (target.cancelled) return;

    const blob = await buildBlob();
    const outcome = await target.commit(blob);
    if (outcome.status === "cancelled") return;
    applySaveOutcome(outcome, filename, label);
  };

  const handleDownloadWav = async () => {
    if (!track) return;
    setErrorMessage(null);
    const bypass = abMode === "original" || (!activePatch && !referenceSample);
    const suffix =
      activePatch && !bypass
        ? `_${stripExt(activePatch.patchName).replace(/\s+/g, "_")}`
        : referenceSample && !bypass
        ? `_${stripExt(referenceSample.fileName).replace(/\s+/g, "_")}`
        : "_transformado";
    const filename = `${stripExt(track.fileName)}${suffix}.wav`;
    const wavTypes: SaveFileTypeOption[] = [
      { description: "Audio WAV PCM", accept: { "audio/wav": [".wav"] } },
    ];

    try {
      const target = await prepareSaveTarget(filename, wavTypes, "audio/wav");
      if (target.cancelled) return;

      setIsExportingTrack(true);
      let rendered: AudioBuffer;
      if (track.kind === "wav" && track.audioBuffer) {
        const wavTimbreSource =
          !bypass
            ? referenceSample ??
              patchTimbreTarget ??
              (activePatch ? await buildOrGetPatchTimbreTarget(activePatch) : null)
            : null;
        const wavSourceBuf =
          !bypass && wavTimbreSource
            ? getConditionedWav(track.audioBuffer, wavTimbreSource)
            : track.audioBuffer;
        const timbreKernel =
          !bypass && wavTimbreSource
            ? getWavTimbreKernel(
                track.audioBuffer,
                wavTimbreSource,
                track.audioBuffer.sampleRate
              )
            : null;
        rendered = bypass
          ? track.audioBuffer
          : await renderTransformedAudioBuffer(
              wavSourceBuf,
              activePatch?.dspChain ?? TRANSPARENT_DSP_CHAIN,
              false,
              null,
              timbreKernel
            );
      } else if (track.kind === "midi" && track.midi) {
        const refProfile = !bypass && referenceSample ? getTimbreProfile(referenceSample) : null;
        const midiKernel =
          !bypass && referenceSample ? getMidiTimbreKernel(track.midi, referenceSample, 44100) : null;
        rendered = await renderMidiToAudioBuffer(
          track.midi,
          activePatch,
          bypass,
          referenceSample,
          refProfile,
          midiKernel
        );
      } else {
        return;
      }

      const blob = audioBufferToWavBlob(rendered);
      const outcome = await target.commit(blob);
      if (outcome.status === "cancelled") return;
      applySaveOutcome(outcome, filename, "WAV");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "No se pudo renderizar el WAV.");
    } finally {
      setIsExportingTrack(false);
    }
  };

  const handleDownloadMidi = async () => {
    if (!track) return;
    setErrorMessage(null);
    const suffix = activePatch ? `_${activePatch.patchName.replace(/\s+/g, "_")}` : "_ia";
    const filename = `${stripExt(track.fileName)}${suffix}.mid`;
    const midiTypes: SaveFileTypeOption[] = [
      { description: "Archivo MIDI estándar", accept: { "audio/midi": [".mid", ".midi"] } },
    ];

    try {
      const target = await prepareSaveTarget(filename, midiTypes, "audio/midi");
      if (target.cancelled) return;

      setIsExportingTrack(true);
      let bytes: Uint8Array;
      if (track.kind === "midi" && track.midi) {
        bytes = activePatch
          ? exportTransformedMidi(track.midi, activePatch)
          : track.midi.rawBytes;
      } else if (track.kind === "wav" && track.audioBuffer) {
        const rendered =
          activePatch && abMode === "ai"
            ? await renderTransformedAudioBuffer(track.audioBuffer, activePatch.dspChain, false)
            : track.audioBuffer;
        const notes = extractMidiNotesFromAudio(rendered);
        if (notes.length === 0) {
          throw new Error("No se detectaron notas melódicas claras para exportar como MIDI.");
        }
        bytes = buildMidiFromNotes(notes, 112, activePatch);
      } else {
        return;
      }

      const blob = new Blob([bytes.slice().buffer], { type: "audio/midi" });
      const outcome = await target.commit(blob);
      if (outcome.status === "cancelled") return;
      applySaveOutcome(outcome, filename, "MIDI");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "No se pudo exportar el MIDI.");
    } finally {
      setIsExportingTrack(false);
    }
  };

  const handleCaptureToSoundFont = async (updateExistingId?: string | null) => {
    if (!track || !activePatch) return;
    setIsCapturingPatch(true);
    setErrorMessage(null);
    setStatusNotice(null);

    try {
      let zones;
      if (referenceSample) {
        const profile = getTimbreProfile(referenceSample);
        zones = await renderReferenceSampleZone(referenceSample, activePatch, profile);
      } else if (track.kind === "wav" && track.audioBuffer) {
        const windowBuf = sliceEnergeticAudioWindow(track.audioBuffer, 3.6);
        const transformed = await renderTransformedAudioBuffer(
          windowBuf,
          activePatch.dspChain,
          false
        );
        const cleanMono = extractCleanSampleRegion(transformed, 2.6);
        const rootNote = detectFundamentalMidiNote(cleanMono, transformed.sampleRate);
        zones = buildZonesFromWavBuffer(
          transformed,
          rootNote,
          activePatch.sf2Meta.keyRangeLow,
          activePatch.sf2Meta.keyRangeHigh
        );
      } else {
        zones = await renderPatchMultisamples(activePatch, 44100);
      }

      const cleanPatchName = activePatch.patchName.trim().slice(0, 40) || "Sonido_Personalizado";
      const normalizedActivePatch =
        cleanPatchName !== activePatch.patchName
          ? { ...activePatch, patchName: cleanPatchName }
          : activePatch;
      if (normalizedActivePatch !== activePatch) {
        activePatchRef.current = normalizedActivePatch;
        setActivePatch(normalizedActivePatch);
      }

      const savedRefSource = referenceSample
        ? {
            fileName: referenceSample.fileName,
            sampleRate: referenceSample.sampleRate,
            rootMidiNote: referenceSample.rootMidiNote,
            pcmFloat32: new Float32Array(referenceSample.pcmFloat32),
          }
        : undefined;

      if (updateExistingId) {
        updateActiveBankPatches((prev) =>
          prev.map((p) =>
            p.id === updateExistingId
              ? {
                  ...p,
                  name: cleanPatchName,
                  category: normalizedActivePatch.category,
                  attackSec: normalizedActivePatch.synthCore.attackSec,
                  releaseSec: normalizedActivePatch.synthCore.releaseSec,
                  filterCutoffHz: normalizedActivePatch.dspChain.filterCutoffHz,
                  filterResonanceQ: normalizedActivePatch.dspChain.filterResonanceQ,
                  loopEnabled: normalizedActivePatch.sf2Meta.loopEnabled,
                  zones,
                  sourcePatch: normalizedActivePatch,
                  sourceReferenceSample: savedRefSource ?? p.sourceReferenceSample,
                }
              : p
          )
        );
        setSelectedPatchId(updateExistingId);
        setStatusNotice(`Preset "${cleanPatchName}" actualizado en "${bankName}".`);
      } else {
        const nextProgram = patches.length % 128;
        const nextBank = Math.floor(patches.length / 128);

        const newPatch: SoundFontPatch = {
          id: `sf_${Date.now()}`,
          name: cleanPatchName,
          category: normalizedActivePatch.category,
          bank: nextBank,
          program: nextProgram,
          createdAt: Date.now(),
          prompt: prompt.trim(),
          attackSec: normalizedActivePatch.synthCore.attackSec,
          releaseSec: normalizedActivePatch.synthCore.releaseSec,
          filterCutoffHz: normalizedActivePatch.dspChain.filterCutoffHz,
          filterResonanceQ: normalizedActivePatch.dspChain.filterResonanceQ,
          loopEnabled: normalizedActivePatch.sf2Meta.loopEnabled,
          zones,
          sourcePatch: normalizedActivePatch,
          sourceReferenceSample: savedRefSource,
          isCustom: true,
        };

        updateActiveBankPatches((prev) =>
          [newPatch, ...prev].map((p, idx) => ({
            ...p,
            program: idx % 128,
            bank: Math.floor(idx / 128),
          }))
        );
        setSelectedPatchId(newPatch.id);
        setEditingSoundFontId(newPatch.id);
        setStatusNotice(`"${newPatch.name}" guardado en "${bankName}" (${zones.length} zonas).`);
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "No se pudo capturar el sonido para el SoundFont."
      );
    } finally {
      setIsCapturingPatch(false);
    }
  };

  const handleLoadPatchToEditor = (sfPatch: SoundFontPatch) => {
    if (activePatchRef.current || referenceSampleRef.current) {
      pushUndoSnapshot(`Cargar "${sfPatch.name}"`);
    }
    lastDspEditAtRef.current = 0;
    lastDspEditKeyRef.current = "";
    let resolvedPatch = soundFontPatchToDesignPatch(sfPatch);
    setRefineFeedback(null);
    toneResearchRef.current = null;
    setToneResearch(null);

    const clearTimbreCaches = () => {
      refSampleBufCacheRef.current = null;
      timbreProfileCacheRef.current = null;
      conditionedWavCacheRef.current = null;
      timbreKernelCacheRef.current = null;
      midiKernelCacheRef.current = null;
    };

    const rawStoredRef = sfPatch.sourceReferenceSample;
    const rawStoredPcm =
      rawStoredRef && rawStoredRef.pcmFloat32
        ? rawStoredRef.pcmFloat32 instanceof Float32Array
          ? new Float32Array(rawStoredRef.pcmFloat32)
          : new Float32Array(Object.values(rawStoredRef.pcmFloat32) as number[])
        : null;

    const midZone =
      sfPatch.zones.length > 0
        ? sfPatch.zones[Math.floor(sfPatch.zones.length / 2)]
        : undefined;
    const midZonePcm =
      midZone && midZone.pcmFloat32
        ? midZone.pcmFloat32 instanceof Float32Array
          ? new Float32Array(midZone.pcmFloat32)
          : new Float32Array(Object.values(midZone.pcmFloat32) as number[])
        : null;

    let restoredRefMode = false;
    if (rawStoredRef && rawStoredPcm && rawStoredPcm.length > 0) {
      const restoredSample: ReferenceAudioSample = {
        fileName: rawStoredRef.fileName || `${sfPatch.name}.wav`,
        sampleRate: rawStoredRef.sampleRate,
        rootMidiNote: rawStoredRef.rootMidiNote,
        durationSec: rawStoredPcm.length / rawStoredRef.sampleRate,
        pcmFloat32: rawStoredPcm,
        geminiBase64Wav: "",
      };
      referenceSampleRef.current = restoredSample;
      patchTimbreTargetRef.current = null;
      setReferenceSample(restoredSample);
      setPatchTimbreTarget(null);
      clearTimbreCaches();
      restoredRefMode = true;
    } else if (
      isUserSavedPatch(sfPatch) &&
      !sfPatch.sourcePatch?.midiTransform?.gmProgramLabel &&
      midZone &&
      midZonePcm &&
      midZonePcm.length > 0
    ) {
      // Legacy custom WAV-captured patch without dry sourceReferenceSample: avoid double DSP
      resolvedPatch = {
        ...resolvedPatch,
        dspChain: { ...TRANSPARENT_DSP_CHAIN },
      };
      const restoredSample: ReferenceAudioSample = {
        fileName: `${sfPatch.name}.wav`,
        sampleRate: midZone.sampleRate,
        rootMidiNote: midZone.rootNote,
        durationSec: midZonePcm.length / midZone.sampleRate,
        pcmFloat32: midZonePcm,
        geminiBase64Wav: "",
      };
      referenceSampleRef.current = restoredSample;
      patchTimbreTargetRef.current = null;
      setReferenceSample(restoredSample);
      setPatchTimbreTarget(null);
      clearTimbreCaches();
      restoredRefMode = true;
    } else {
      referenceSampleRef.current = null;
      setReferenceSample(null);
      clearTimbreCaches();
      void buildOrGetPatchTimbreTarget(resolvedPatch).then((target) => {
        if (activePatchRef.current !== resolvedPatch) return;
        patchTimbreTargetRef.current = target;
        setPatchTimbreTarget(target);
        if (isPlaying && track?.kind === "wav") {
          void startPlaybackAt(playOffsetRef.current);
        }
      });
    }

    activePatchRef.current = resolvedPatch;
    abModeRef.current = "ai";
    setActivePatch(resolvedPatch);
    setEditingSoundFontId(sfPatch.id);
    setSelectedPatchId(sfPatch.id);
    setAbMode("ai");
    if (restoredRefMode && isPlaying && track?.kind === "wav") {
      void startPlaybackAt(playOffsetRef.current);
    }
    setStatusNotice(
      restoredRefMode
        ? `Sonido guardado "${sfPatch.name}" cargado con su muestra real para WAV y MIDI.`
        : `Sonido "${sfPatch.name}" aplicado a la pista (WAV y MIDI sincronizados).`
    );
  };

  const handleDeletePatch = useCallback(
    (id: string) => {
      updateActiveBankPatches((prev) => {
        const next = prev
          .filter((p) => p.id !== id)
          .map((p, idx) => ({
            ...p,
            program: idx % 128,
            bank: Math.floor(idx / 128),
          }));
        setSelectedPatchId((curr) => (curr === id ? next[0]?.id ?? null : curr));
        return next;
      });
      if (editingSoundFontId === id) {
        setEditingSoundFontId(null);
      }
      setStatusNotice("Sonido eliminado del banco SoundFont.");
    },
    [editingSoundFontId, updateActiveBankPatches]
  );

  const handleCreateNewBank = (rawName: string) => {
    const cleanName = rawName.trim() || `SoundFont_${banks.length + 1}`;
    const newBank: SoundFontBankRecord = {
      id: `bank_${Date.now()}`,
      name: cleanName,
      createdAt: Date.now(),
      patches: [],
    };
    setBanks((prev) => [...prev, newBank]);
    setActiveBankId(newBank.id);
    setSelectedPatchId(null);
    setEditingSoundFontId(null);
    setStatusNotice(`Nuevo SoundFont "${cleanName}" creado. Añade timbres con «Incorporar al SoundFont».`);
  };

  const handleSelectBank = (bankId: string) => {
    const target = banks.find((b) => b.id === bankId);
    if (!target) return;
    setActiveBankId(target.id);
    setSelectedPatchId(target.patches[0]?.id ?? null);
    setEditingSoundFontId(null);
    setStatusNotice(`SoundFont activo cambiado a "${target.name}".`);
  };

  const handleDeleteBank = (bankId: string) => {
    if (banks.length <= 1) return;
    const remaining = banks.filter((b) => b.id !== bankId);
    setBanks(remaining);
    if (activeBankId === bankId) {
      const fallback = remaining[0];
      setActiveBankId(fallback.id);
      setSelectedPatchId(fallback.patches[0]?.id ?? null);
      setEditingSoundFontId(null);
    }
    setStatusNotice("Banco SoundFont eliminado.");
  };

  const handleLoadCuratedBank = async (templateId: string) => {
    setIsLoadingBank(true);
    setErrorMessage(null);
    try {
      const built = await buildCuratedSoundFontBank(templateId);
      setBanks((prevBanks) =>
        prevBanks.map((b) => {
          if (b.id !== activeBankId) return b;
          const userCustom = b.patches.filter(isUserSavedPatch);
          const merged = [...userCustom, ...built.patches].map((p, idx) => ({
            ...p,
            program: idx % 128,
            bank: Math.floor(idx / 128),
          }));
          setSelectedPatchId(merged[0]?.id ?? null);
          return {
            ...b,
            name: userCustom.length === 0 ? built.bankName : b.name,
            patches: merged,
          };
        })
      );
      setStatusNotice(
        `Banco "${built.bankName.replace(/_/g, " ")}" cargado en el SoundFont activo.`
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "No se pudo cargar el banco predefinido.");
    } finally {
      setIsLoadingBank(false);
    }
  };

  const handleImportSoundFont = async (file: File) => {
    setIsImportingBank(true);
    setErrorMessage(null);
    setStatusNotice(null);
    try {
      const ctx = await getAudioContext();
      const imported = await parseSfzOrZipFile(file, ctx);
      const newBank: SoundFontBankRecord = {
        id: `bank_imp_${Date.now()}`,
        name: imported.bankName,
        createdAt: Date.now(),
        patches: imported.patches,
      };
      setBanks((prev) => [...prev, newBank]);
      setActiveBankId(newBank.id);
      setSelectedPatchId(imported.patches[0]?.id ?? null);
      setEditingSoundFontId(null);
      setStatusNotice(
        `SoundFont "${imported.bankName}" importado (${imported.patches.length} instrumentos). Selecciona uno y pulsa «Usar en pista» para modificarlo.`
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "No se pudo importar el archivo SoundFont."
      );
    } finally {
      setIsImportingBank(false);
    }
  };

  const handleClearBank = () => {
    updateActiveBankPatches(() => []);
    setSelectedPatchId(null);
    setEditingSoundFontId(null);
    setStatusNotice(`Banco "${bankName}" vaciado.`);
  };

  const handleAuditionNote = async (patch: SoundFontPatch, midiNote: number) => {
    if (patch.zones.length === 0) return;
    const ctx = await getAudioContext();

    let bestZone = patch.zones.find((z) => midiNote >= z.loKey && midiNote <= z.hiKey);
    if (!bestZone) {
      bestZone = patch.zones.reduce((best, z) =>
        Math.abs(z.rootNote - midiNote) < Math.abs(best.rootNote - midiNote) ? z : best
      );
    }
    if (!bestZone.pcmFloat32 || bestZone.pcmFloat32.length === 0) return;

    const audioBuf = ctx.createBuffer(1, bestZone.pcmFloat32.length, bestZone.sampleRate);
    audioBuf.getChannelData(0).set(bestZone.pcmFloat32);

    const src = ctx.createBufferSource();
    src.buffer = audioBuf;
    const rate = Math.pow(2, (midiNote - bestZone.rootNote) / 12);
    const safeRate = Number.isFinite(rate) ? Math.max(0.25, Math.min(4, rate)) : 1;
    src.playbackRate.value = safeRate;

    const cutoff = Number.isFinite(patch.filterCutoffHz) ? patch.filterCutoffHz : 2800;
    const isTransparent = cutoff >= 15000;

    const env = ctx.createGain();
    const now = ctx.currentTime;
    const naturalDur = audioBuf.duration / safeRate;
    const att = isTransparent
      ? 0.002
      : Number.isFinite(patch.attackSec)
      ? Math.max(0.004, Math.min(0.6, patch.attackSec))
      : 0.01;
    const rel = isTransparent
      ? 0.25
      : Number.isFinite(patch.releaseSec)
      ? Math.max(0.08, Math.min(1.6, patch.releaseSec))
      : 0.5;
    const holdUntil = isTransparent
      ? Math.min(4.0, Math.max(0.25, naturalDur - 0.08))
      : Math.max(att + 0.05, 0.55);

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(isTransparent ? 0.92 : 0.65, now + att);
    env.gain.setTargetAtTime(0.0005, now + holdUntil, rel / 3.5);

    let filter: BiquadFilterNode | null = null;
    if (isTransparent) {
      src.connect(env);
    } else {
      filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      const qVal = Number.isFinite(patch.filterResonanceQ) ? patch.filterResonanceQ : 1;
      filter.frequency.value = Math.max(200, Math.min(18500, cutoff));
      filter.Q.value = Math.max(0.5, Math.min(8, qVal));
      src.connect(filter);
      filter.connect(env);
    }
    env.connect(ctx.destination);

    src.onended = () => {
      try {
        src.disconnect();
        filter?.disconnect();
        env.disconnect();
      } catch {
        // ignore
      }
    };

    src.start(now);
    src.stop(now + holdUntil + rel + 0.15);
  };

  const handleExportSf2 = async () => {
    try {
      const safe = (bankName.trim() || "SoundFactory_Bank").replace(/\s+/g, "_");
      await handleSaveBlobToTarget(
        `${safe}.sf2`,
        [{ description: "SoundFont 2.04 (.sf2)", accept: { "application/octet-stream": [".sf2"] } }],
        "application/octet-stream",
        "SoundFont SF2",
        () => generateSf2Blob(bankName, patches)
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Error al generar el archivo SF2.");
    }
  };

  const handleExportSfzZip = async () => {
    try {
      const safe = (bankName.trim() || "SoundFactory_Bank").replace(/\s+/g, "_");
      await handleSaveBlobToTarget(
        `${safe}_SFZ.zip`,
        [{ description: "Paquete ZIP (SFZ + WAV)", accept: { "application/zip": [".zip"] } }],
        "application/zip",
        "Paquete SFZ",
        () => generateSfzZipBlob(bankName, patches)
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Error al generar el paquete SFZ.");
    }
  };

  const handleExportSfzText = async () => {
    try {
      const safe = (bankName.trim() || "SoundFactory_Bank").replace(/\s+/g, "_");
      await handleSaveBlobToTarget(
        `${safe}.sfz`,
        [{ description: "Definición SFZ", accept: { "text/plain": [".sfz"] } }],
        "text/plain",
        "Definición SFZ",
        () => new Blob([generateSfzText(bankName, patches)], { type: "text/plain;charset=utf-8" })
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Error al generar el archivo SFZ.");
    }
  };

  const handleDownloadProjectZip = async () => {
    setErrorMessage(null);
    setIsExportingZip(true);
    try {
      await handleSaveBlobToTarget(
        "SoundFactory_GitHub_APK.zip",
        [{ description: "Proyecto ZIP (GitHub / APK)", accept: { "application/zip": [".zip"] } }],
        "application/zip",
        "Proyecto ZIP",
        async () => {
          const res = await fetch(getApiUrl("/api/download-project-zip"));
          if (!res.ok) {
            throw new Error("No se pudo descargar el archivo ZIP del proyecto.");
          }
          return await res.blob();
        }
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "No se pudo generar el ZIP del proyecto."
      );
    } finally {
      setIsExportingZip(false);
    }
  };

  return (
    <div className="min-h-[100dvh] bg-[#0D0F12] text-[#F3F4F6] flex flex-col">
      <TopBar
        activeTab={activeTab}
        bankCount={patches.length}
        isExportingZip={isExportingZip}
        onSelectTab={setActiveTab}
        onQuickExportSf2={handleExportSf2}
        onDownloadProjectZip={handleDownloadProjectZip}
      />

      <main className="mx-auto w-full max-w-[1440px] flex-1 px-2.5 sm:px-5 lg:px-6 py-3 sm:py-5 space-y-4">
        {statusNotice && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3.5 sm:px-4 py-2.5 text-xs text-emerald-200">
            <div className="flex flex-wrap items-center gap-3">
              <span>{statusNotice}</span>
              {pendingShareFile && (
                <button
                  type="button"
                  onClick={async () => {
                    const res = await shareFileToLocation(pendingShareFile);
                    if (res.ok) {
                      setPendingShareFile(null);
                      setStatusNotice("Archivo enviado al gestor de archivos / ubicación elegida.");
                    } else if (res.iframeBlocked) {
                      setIframeFolderHelp(true);
                    }
                  }}
                  className="px-2.5 py-1 font-semibold text-[#0D0F12] bg-amber-400 hover:bg-amber-300 rounded transition-colors whitespace-nowrap cursor-pointer"
                >
                  Guardar en otra carpeta...
                </button>
              )}
              {iframeFolderHelp && (
                <a
                  href={typeof window !== "undefined" ? window.location.href : "/"}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-2.5 py-1 font-semibold text-[#0D0F12] bg-amber-400 hover:bg-amber-300 rounded transition-colors whitespace-nowrap"
                >
                  Abrir en pestaña nueva para elegir carpeta
                </a>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setStatusNotice(null);
                setIframeFolderHelp(false);
                setPendingShareFile(null);
              }}
              className="text-emerald-300 hover:text-white cursor-pointer"
            >
              Cerrar
            </button>
          </div>
        )}

        <TrackWorkbench
          activeTab={activeTab}
          track={track}
          isPlaying={isPlaying}
          currentTimeSec={currentTimeSec}
          loopEnabled={loopEnabled}
          abMode={abMode}
          hasPatch={Boolean(activePatch || referenceSample)}
          prompt={prompt}
          isGenerating={isGenerating}
          isRefining={isRefining}
          refinePrompt={refinePrompt}
          refineFeedback={refineFeedback}
          editingSoundFontId={editingSoundFontId}
          editingSoundFontName={
            editingSoundFontId
              ? patches.find((p) => p.id === editingSoundFontId)?.name ?? null
              : null
          }
          savedPatches={patches}
          soundFontCount={patches.length}
          errorMessage={errorMessage}
          activePatch={activePatch}
          referenceSample={referenceSample}
          toneResearch={toneResearch}
          canUndo={undoStack.length > 0}
          lastUndoLabel={undoStack[undoStack.length - 1]?.label ?? null}
          isCapturingPatch={isCapturingPatch}
          onSelectTab={setActiveTab}
          onUploadFile={handleUploadFile}
          onUploadReferenceSample={handleUploadReferenceSample}
          onClearReferenceSample={handleClearReferenceSample}
          onAuditionReferenceSample={handleAuditionReferenceSample}
          onLoadDemoWav={handleLoadDemoWav}
          onLoadDemoMidi={handleLoadDemoMidi}
          onTogglePlay={() => {
            if (isPlaying) {
              stopPlayback(false);
            } else {
              startPlaybackAt(playOffsetRef.current);
            }
          }}
          onStop={() => stopPlayback(true)}
          onSeek={(sec) => {
            playOffsetRef.current = sec;
            setCurrentTimeSec(sec);
            if (isPlaying) {
              startPlaybackAt(sec);
            }
          }}
          onToggleLoop={() => setLoopEnabled((v) => !v)}
          onChangeAbMode={handleChangeAbMode}
          onChangePrompt={setPrompt}
          onChangeRefinePrompt={setRefinePrompt}
          onGenerateSound={handleGenerateSound}
          onRefineSound={handleRefineSound}
          onUndoLastAdjustment={handleUndoSoundAdjustment}
          onRenameActivePatch={handleRenameActivePatch}
          onSelectSavedPatch={handleLoadPatchToEditor}
          onCaptureToSoundFont={handleCaptureToSoundFont}
        />

        {activeTab === "dsp" && (
          <DspRack
            track={track}
            patch={activePatch}
            isExportingTrack={isExportingTrack}
            isCapturingPatch={isCapturingPatch}
            editingSoundFontId={editingSoundFontId}
            canUndo={undoStack.length > 0}
            lastUndoLabel={undoStack[undoStack.length - 1]?.label ?? null}
            onUndoLastAdjustment={handleUndoSoundAdjustment}
            onUpdateDsp={handleUpdateDsp}
            onDownloadWav={handleDownloadWav}
            onDownloadMidi={handleDownloadMidi}
            onCaptureToSoundFont={handleCaptureToSoundFont}
          />
        )}

        {activeTab === "soundfont" && (
          <SoundFontStudio
            banks={banks}
            activeBankId={activeBankId}
            bankName={bankName}
            patches={patches}
            selectedPatchId={selectedPatchId}
            editingSoundFontId={editingSoundFontId}
            isLoadingBank={isLoadingBank}
            isImportingBank={isImportingBank}
            exportFolderName={exportFolderName}
            supportsFolderPicker={supportsFolderPicker}
            insideIframe={insideIframe}
            onSelectBank={handleSelectBank}
            onCreateNewBank={handleCreateNewBank}
            onDeleteBank={handleDeleteBank}
            onChangeBankName={handleChangeBankName}
            onSelectPatch={setSelectedPatchId}
            onLoadCuratedBank={handleLoadCuratedBank}
            onImportSoundFont={handleImportSoundFont}
            onClearBank={handleClearBank}
            onLoadPatchToEditor={(patch) => {
              handleLoadPatchToEditor(patch);
              setActiveTab("design");
            }}
            onRenamePatch={(id, name) => {
              const clean = name.slice(0, 40);
              updateActiveBankPatches((prev) =>
                prev.map((p) =>
                  p.id === id
                    ? {
                        ...p,
                        name: clean,
                        sourcePatch: p.sourcePatch
                          ? { ...p.sourcePatch, patchName: clean }
                          : p.sourcePatch,
                      }
                    : p
                )
              );
              if (editingSoundFontId === id) {
                handleRenameActivePatch(clean);
              }
            }}
            onDeletePatch={handleDeletePatch}
            onAuditionNote={handleAuditionNote}
            onChooseExportFolder={handleChooseExportFolder}
            onClearExportFolder={handleClearExportFolder}
            onExportSf2={handleExportSf2}
            onExportSfzZip={handleExportSfzZip}
            onExportSfzText={handleExportSfzText}
          />
        )}
      </main>

      <footer className="border-t border-white/[0.06] py-4 px-4 sm:px-6 pb-[max(1rem,env(safe-area-inset-bottom))] text-xs text-neutral-500">
        <div className="mx-auto max-w-[1440px] flex flex-wrap items-center justify-between gap-3">
          <span>Sound Factory · Transformación de audio WAV, MIDI y bancos SoundFont SF2/SFZ</span>
          <span>Estudio de diseño sonoro</span>
        </div>
      </footer>

      <OfflineIndicator />
    </div>
  );
}
