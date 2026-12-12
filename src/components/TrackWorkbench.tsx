import React, { useEffect, useRef, useState } from "react";
import {
  Upload,
  Play,
  Pause,
  Square,
  Repeat,
  Wand2,
  Music,
  AudioWaveform,
  X,
  Pencil,
  Check,
  Undo2,
  Globe,
  SlidersHorizontal,
} from "lucide-react";
import {
  LoadedTrack,
  ReferenceAudioSample,
  SoundDesignPatch,
  SoundFontPatch,
  ToneResearchInfo,
} from "../types/audio";
import { midiNoteToName } from "../audio/wavUtils";
import { StudioTab } from "./TopBar";

interface TrackWorkbenchProps {
  activeTab: StudioTab;
  track: LoadedTrack | null;
  isPlaying: boolean;
  currentTimeSec: number;
  loopEnabled: boolean;
  abMode: "original" | "ai";
  hasPatch: boolean;
  prompt: string;
  isGenerating: boolean;
  isRefining: boolean;
  refinePrompt: string;
  refineFeedback: string | null;
  editingSoundFontId: string | null;
  editingSoundFontName: string | null;
  savedPatches: SoundFontPatch[];
  soundFontCount: number;
  errorMessage: string | null;
  activePatch: SoundDesignPatch | null;
  referenceSample: ReferenceAudioSample | null;
  toneResearch: ToneResearchInfo | null;
  canUndo: boolean;
  lastUndoLabel: string | null;
  isCapturingPatch: boolean;
  onSelectTab: (tab: StudioTab) => void;
  onUploadFile: (file: File) => void;
  onUploadReferenceSample: (file: File) => void;
  onClearReferenceSample: () => void;
  onAuditionReferenceSample: () => void;
  onLoadDemoWav: () => void;
  onLoadDemoMidi: () => void;
  onTogglePlay: () => void;
  onStop: () => void;
  onSeek: (sec: number) => void;
  onToggleLoop: () => void;
  onChangeAbMode: (mode: "original" | "ai") => void;
  onChangePrompt: (val: string) => void;
  onChangeRefinePrompt: (val: string) => void;
  onGenerateSound: () => void;
  onRefineSound: (customInstruction?: string) => void;
  onUndoLastAdjustment: () => void;
  onRenameActivePatch: (name: string) => void;
  onSelectSavedPatch: (patch: SoundFontPatch) => void;
  onCaptureToSoundFont: (updateExistingId?: string | null) => void;
}

function formatTimecode(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const secs = Math.floor(rem);
  const hundredths = Math.floor((rem - secs) * 100);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(hundredths).padStart(2, "0")}`;
}

export const TrackWorkbench: React.FC<TrackWorkbenchProps> = ({
  activeTab,
  track,
  isPlaying,
  currentTimeSec,
  loopEnabled,
  abMode,
  hasPatch,
  prompt,
  isGenerating,
  isRefining,
  refinePrompt,
  refineFeedback,
  editingSoundFontId,
  editingSoundFontName,
  savedPatches,
  soundFontCount,
  errorMessage,
  activePatch,
  referenceSample,
  toneResearch,
  canUndo,
  lastUndoLabel,
  isCapturingPatch,
  onSelectTab,
  onUploadFile,
  onUploadReferenceSample,
  onClearReferenceSample,
  onAuditionReferenceSample,
  onLoadDemoWav,
  onLoadDemoMidi,
  onTogglePlay,
  onStop,
  onSeek,
  onToggleLoop,
  onChangeAbMode,
  onChangePrompt,
  onChangeRefinePrompt,
  onGenerateSound,
  onRefineSound,
  onUndoLastAdjustment,
  onRenameActivePatch,
  onSelectSavedPatch,
  onCaptureToSoundFont,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const refSampleInputRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [quickPatchId, setQuickPatchId] = useState<string>("");

  useEffect(() => {
    if (savedPatches.length === 0) {
      setQuickPatchId("");
    } else if (!savedPatches.some((p) => p.id === quickPatchId)) {
      setQuickPatchId(savedPatches[0].id);
    }
  }, [savedPatches, quickPatchId]);

  // Render waveform or MIDI piano-roll canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    canvas.width = Math.floor(rect.width * dpr);
    canvas.height = Math.floor(rect.height * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.scale(dpr, dpr);
    const w = rect.width;
    const h = rect.height;

    // Studio grid background
    ctx.fillStyle = "#101318";
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = "rgba(255, 255, 255, 0.045)";
    ctx.lineWidth = 1;
    for (let x = 0; x < w; x += 56) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let row = 1; row <= 3; row++) {
      const yLine = (h / 4) * row;
      ctx.beginPath();
      ctx.moveTo(0, yLine);
      ctx.lineTo(w, yLine);
      ctx.stroke();
    }

    if (!track) return;

    const progress = track.durationSec > 0 ? Math.min(1, currentTimeSec / track.durationSec) : 0;

    if (track.kind === "wav") {
      const peaks = track.waveformPeaks;
      const barCount = peaks.length;
      const step = w / barCount;
      const barW = Math.max(2, step * 0.66);
      const midY = h / 2;

      for (let i = 0; i < barCount; i++) {
        const x = i * step;
        const amp = Math.max(0.04, peaks[i]) * (h * 0.43);
        const isPassed = i / barCount <= progress;
        if (isPassed) {
          ctx.fillStyle = abMode === "ai" && hasPatch ? "#F59E0B" : "#E5E7EB";
        } else {
          ctx.fillStyle =
            abMode === "ai" && hasPatch ? "rgba(245, 158, 11, 0.28)" : "rgba(255, 255, 255, 0.18)";
        }
        ctx.fillRect(x, midY - amp, barW, amp * 2);
      }
    } else if (track.midi) {
      const notes = track.midi.notes;
      if (notes.length > 0) {
        let minNote = 127;
        let maxNote = 0;
        for (const n of notes) {
          if (n.note < minNote) minNote = n.note;
          if (n.note > maxNote) maxNote = n.note;
        }
        const span = Math.max(12, maxNote - minNote + 4);
        const padBottom = minNote - 2;
        const noteH = Math.max(5, Math.min(11, (h - 24) / span));

        for (const n of notes) {
          const x = (n.startSec / track.durationSec) * w;
          const nw = Math.max(5, (n.durationSec / track.durationSec) * w);
          const normY = (n.note - padBottom) / span;
          const y = h - 12 - normY * (h - 24) - noteH / 2;
          const isActive =
            currentTimeSec >= n.startSec && currentTimeSec <= n.startSec + n.durationSec;

          if (isActive) {
            ctx.fillStyle = "#FDE68A";
          } else if (n.startSec / track.durationSec <= progress) {
            ctx.fillStyle = abMode === "ai" && hasPatch ? "#F59E0B" : "#D1D5DB";
          } else {
            ctx.fillStyle =
              abMode === "ai" && hasPatch
                ? "rgba(245, 158, 11, 0.36)"
                : "rgba(255, 255, 255, 0.24)";
          }
          ctx.fillRect(x, y, nw, noteH);
        }
      }
    }

    // Playhead
    const playheadX = Math.max(1, Math.min(w - 1, progress * w));
    ctx.strokeStyle = "#F59E0B";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(playheadX, 0);
    ctx.lineTo(playheadX, h);
    ctx.stroke();

    ctx.fillStyle = "#F59E0B";
    ctx.fillRect(playheadX - 4, 0, 8, 5);
  }, [track, currentTimeSec, abMode, hasPatch]);

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!track || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeek(ratio * track.durationSec);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onUploadFile(file);
  };

  const noteRangeLabel =
    track?.midi && track.midi.notes.length > 0
      ? `${midiNoteToName(Math.min(...track.midi.notes.map((n) => n.note)))}–${midiNoteToName(
          Math.max(...track.midi.notes.map((n) => n.note))
        )}`
      : null;

  const dsp = activePatch?.dspChain;
  const timbreMeters = dsp
    ? [
        {
          label: "Filtro",
          value: `${Math.round(dsp.filterCutoffHz)} Hz`,
          pct: Math.max(6, Math.min(100, (Math.log10(Math.max(180, dsp.filterCutoffHz) / 180) / Math.log10(14000 / 180)) * 100)),
        },
        {
          label: `Saturación (${dsp.saturationType})`,
          value: `${Math.round(dsp.saturationDrive * 100)}%`,
          pct: Math.max(4, Math.min(100, dsp.saturationDrive * 100)),
        },
        {
          label: "Medios",
          value: `${dsp.midGainDb > 0 ? "+" : ""}${dsp.midGainDb.toFixed(1)} dB`,
          pct: Math.max(6, Math.min(100, ((dsp.midGainDb + 12) / 24) * 100)),
        },
        {
          label: "Reverb",
          value: `${Math.round(dsp.reverbMix * 100)}%`,
          pct: Math.max(4, Math.min(100, (dsp.reverbMix / 0.75) * 100)),
        },
      ]
    : [];

  return (
    <section id="estudio" className="border border-white/[0.08] bg-[#15181E] rounded-lg overflow-hidden">
      {/* Studio Header & Track Mode Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 sm:px-6 py-3 border-b border-white/[0.07]">
        <div>
          <h1 className="font-display text-lg sm:text-xl font-semibold tracking-tight text-white">
            Pista y reproducción
          </h1>
          <p className="text-xs text-neutral-400">
            Carga tu archivo WAV o MIDI y compara en directo el original con el sonido transformado.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onLoadDemoWav}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5 ${
              track?.kind === "wav"
                ? "bg-amber-500/15 border-amber-500/60 text-amber-300"
                : "text-neutral-300 bg-white/[0.04] border-white/[0.09] hover:bg-white/[0.09] hover:text-white"
            }`}
          >
            <AudioWaveform className="w-3.5 h-3.5 text-amber-400" />
            Demo WAV
          </button>
          <button
            type="button"
            onClick={onLoadDemoMidi}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5 ${
              track?.kind === "midi"
                ? "bg-amber-500/15 border-amber-500/60 text-amber-300"
                : "text-neutral-300 bg-white/[0.04] border-white/[0.09] hover:bg-white/[0.09] hover:text-white"
            }`}
          >
            <Music className="w-3.5 h-3.5 text-amber-400" />
            Demo MIDI
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="px-3 py-1.5 text-xs font-semibold text-[#0D0F12] bg-amber-500 hover:bg-amber-400 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5"
          >
            <Upload className="w-3.5 h-3.5" />
            Subir pista
          </button>
        </div>
      </div>

      {/* Hidden File Inputs */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".wav,.mp3,.ogg,.flac,.m4a,.mid,.midi"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onUploadFile(f);
          e.target.value = "";
        }}
      />
      <input
        ref={refSampleInputRef}
        type="file"
        accept=".wav,.mp3,.ogg,.flac,.m4a"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onUploadReferenceSample(f);
          e.target.value = "";
        }}
      />

      {/* Visual Track Stage */}
      {!track ? (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") fileInputRef.current?.click();
          }}
          className={`flex flex-col items-center justify-center border-b border-dashed px-6 py-14 text-center transition-colors cursor-pointer ${
            isDragging
              ? "border-amber-500 bg-amber-500/10"
              : "border-white/10 bg-[#101318] hover:bg-[#13171E]"
          }`}
        >
          <Upload className="w-6 h-6 text-amber-500 mb-3" />
          <p className="text-sm font-medium text-white">
            Arrastra tu pista WAV o MIDI aquí, o haz clic para seleccionar
          </p>
          <p className="mt-1 text-xs text-neutral-400 font-mono">
            WAV · MP3 · OGG · MID · MIDI
          </p>
        </div>
      ) : (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`border-b border-white/[0.08] transition-colors ${
            isDragging ? "bg-amber-500/5" : "bg-[#101318]"
          }`}
        >
          {/* Unboxed Metadata Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 sm:px-6 py-2 border-b border-white/[0.06] text-xs">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="font-semibold text-white truncate max-w-[170px] sm:max-w-[280px]">
                {track.fileName}
              </span>
              <span className="text-neutral-600" aria-hidden="true">·</span>
              <span className="font-mono text-neutral-400 uppercase tabular-nums">
                {track.kind === "midi" ? "MIDI" : "Audio WAV"}
              </span>
              <span className="text-neutral-600" aria-hidden="true">·</span>
              {track.kind === "midi" && track.midi ? (
                <span className="font-mono text-neutral-400 tabular-nums">
                  {track.midi.bpm} BPM · {track.midi.notes.length} notas
                  {noteRangeLabel ? ` · ${noteRangeLabel}` : ""}
                </span>
              ) : (
                <span className="font-mono text-neutral-400 tabular-nums">
                  {(track.sampleRate / 1000).toFixed(1)} kHz · {track.channels === 2 ? "Estéreo" : "Mono"}
                </span>
              )}
            </div>

            <span className="text-[11px] text-neutral-500 font-mono tabular-nums">
              Haz clic en la onda para mover el cabezal
            </span>
          </div>

          {/* Waveform / Piano-roll Canvas */}
          <div className="relative h-24 sm:h-32 w-full">
            <canvas
              ref={canvasRef}
              onClick={handleCanvasClick}
              className="w-full h-full block cursor-crosshair"
            />
          </div>

          {/* Integrated Transport & A/B Comparison Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 sm:px-6 py-2.5 sm:py-3 border-t border-white/[0.06] bg-[#13161C]">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onTogglePlay}
                className="px-4 py-2 text-xs font-semibold text-[#0D0F12] bg-amber-500 hover:bg-amber-400 rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                {isPlaying ? "Pausar" : "Reproducir"}
              </button>
              <button
                type="button"
                onClick={onStop}
                aria-label="Detener y volver al inicio"
                className="p-2 text-neutral-300 hover:text-white bg-white/[0.05] border border-white/[0.09] rounded-md transition-colors cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onToggleLoop}
                aria-label="Repetir en bucle"
                className={`px-3 py-2 text-xs font-medium rounded-md border transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                  loopEnabled
                    ? "bg-amber-500/15 border-amber-500/50 text-amber-300"
                    : "bg-white/[0.04] border-white/[0.08] text-neutral-400 hover:text-white"
                }`}
              >
                <Repeat className="w-3.5 h-3.5" />
                Bucle
              </button>

              <span className="ml-2 text-xs font-mono text-neutral-200 tabular-nums">
                {formatTimecode(currentTimeSec)} / {formatTimecode(track.durationSec)}
              </span>
            </div>

            <div className="flex items-center gap-1 p-1 bg-[#0D0F12] border border-white/[0.08] rounded-md">
              <button
                type="button"
                onClick={() => onChangeAbMode("original")}
                className={`px-3.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  abMode === "original"
                    ? "bg-white/15 text-white"
                    : "text-neutral-400 hover:text-white"
                }`}
              >
                Original
              </button>
              <button
                type="button"
                onClick={() => onChangeAbMode("ai")}
                disabled={!hasPatch}
                className={`px-3.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  abMode === "ai" && hasPatch
                    ? "bg-amber-500 text-[#0D0F12] font-semibold"
                    : "text-neutral-400 hover:text-white"
                }`}
              >
                Sonido aplicado
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Calm 3-Tab Studio Bar */}
      <div className="flex flex-wrap items-center gap-1 px-3 sm:px-6 pt-2 bg-[#0D0F12]/70 border-b border-white/[0.08]">
        {(
          [
            { id: "design", label: "1. Diseño de sonido" },
            { id: "dsp", label: "2. Mezcla y efectos (DSP)" },
            { id: "soundfont", label: `3. Banco SoundFont (${soundFontCount})` },
          ] as Array<{ id: StudioTab; label: string }>
        ).map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectTab(tab.id)}
              className={`px-2.5 sm:px-4 py-2 text-[11px] sm:text-xs font-semibold rounded-t-md border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                isActive
                  ? "border-amber-500 bg-[#15181E] text-white"
                  : "border-transparent text-neutral-400 hover:text-white hover:bg-white/[0.03]"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Tab 1 Content: Sound Design & AI Timbre Refinement */}
      {activeTab === "design" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch">
          {/* Left Column: Sound Creation & Reference */}
          <div className="lg:col-span-6 min-w-0 p-3.5 sm:p-6 lg:border-r border-b lg:border-b-0 border-white/[0.07] flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-white">
                  Describe el sonido o sube una muestra WAV
                </h2>
                <button
                  type="button"
                  onClick={() => refSampleInputRef.current?.click()}
                  className="px-3 py-1.5 text-xs font-medium text-amber-200 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/35 rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {referenceSample ? "Cambiar muestra WAV" : "Subir WAV de muestra"}
                </button>
              </div>

              {referenceSample && (
                <div className="flex flex-wrap items-center justify-between gap-2 py-2 px-3 rounded-md bg-amber-500/[0.07] border border-amber-500/25 text-xs">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="font-medium text-white truncate max-w-[180px]">
                      {referenceSample.fileName}
                    </span>
                    <span className="text-neutral-500" aria-hidden="true">·</span>
                    <span className="text-amber-300">Timbre real aplicado</span>
                    <span className="text-neutral-500" aria-hidden="true">·</span>
                    <span className="font-mono text-neutral-300 tabular-nums">
                      {referenceSample.durationSec.toFixed(1)} s
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={onAuditionReferenceSample}
                      className="px-2.5 py-1 text-[11px] font-medium text-neutral-200 hover:text-white bg-white/[0.06] rounded transition-colors flex items-center gap-1 cursor-pointer"
                    >
                      <Play className="w-3 h-3 text-amber-400" />
                      Probar
                    </button>
                    <button
                      type="button"
                      onClick={onClearReferenceSample}
                      aria-label="Quitar muestra de referencia"
                      className="px-2 py-1 text-[11px] text-neutral-400 hover:text-red-300 bg-white/[0.04] rounded transition-colors flex items-center gap-1 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                      Quitar
                    </button>
                  </div>
                </div>
              )}

              <div>
                <label htmlFor="sound-prompt" className="sr-only">
                  Descripción del sonido deseado
                </label>
                <textarea
                  id="sound-prompt"
                  rows={3}
                  value={prompt}
                  onChange={(e) => onChangePrompt(e.target.value)}
                  placeholder="Introduce aquí cómo quieres tu sonido..."
                  className="w-full rounded-md border border-white/12 bg-[#101318] px-3.5 py-3 text-sm text-white placeholder:text-neutral-500 focus:placeholder:text-transparent focus:border-amber-500 focus:outline-none resize-none"
                />
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={onGenerateSound}
                  disabled={!track || isGenerating || isRefining || (!prompt.trim() && !referenceSample)}
                  className="px-5 py-2.5 text-xs font-semibold text-[#0D0F12] bg-amber-500 hover:bg-amber-400 disabled:bg-white/10 disabled:text-neutral-500 disabled:cursor-not-allowed rounded-md transition-colors flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Wand2 className="w-4 h-4" />
                  {isGenerating
                    ? "Creando timbre..."
                    : activePatch
                    ? "Aplicar nuevo sonido"
                    : "Transformar sonido"}
                </button>
                <span className="text-xs text-neutral-500">
                  Puedes pedir instrumentos o tonos de artistas reales.
                </span>
              </div>

              {errorMessage && (
                <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
                  Error: {errorMessage}
                </div>
              )}
            </div>

            {/* Clean Dropdown Preset Loader (No Cluttered Chip Wall) */}
            {savedPatches.length > 0 && (
              <div className="pt-4 border-t border-white/[0.06] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <label htmlFor="quick-preset-select" className="text-xs font-medium text-neutral-400 whitespace-nowrap">
                  O cargar del SoundFont:
                </label>
                <div className="flex flex-1 items-center gap-2 min-w-0">
                  <select
                    id="quick-preset-select"
                    value={quickPatchId}
                    onChange={(e) => setQuickPatchId(e.target.value)}
                    className="flex-1 min-w-0 w-full rounded-md border border-white/12 bg-[#101318] px-3 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                  >
                    {savedPatches.map((sp) => {
                      const isCustom = sp.isCustom === true || !sp.id.startsWith("sf_preset_");
                      return (
                        <option key={sp.id} value={sp.id}>
                          {sp.name}{isCustom ? " ★" : ""} ({sp.category})
                        </option>
                      );
                    })}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      const chosen = savedPatches.find((p) => p.id === quickPatchId);
                      if (chosen) onSelectSavedPatch(chosen);
                    }}
                    disabled={!quickPatchId}
                    className="px-3.5 py-1.5 text-xs font-medium text-white bg-white/[0.07] border border-white/[0.12] hover:bg-white/[0.14] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Aplicar
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Right Column: Active Timbre Visual Profile & AI Editing */}
          <div className="lg:col-span-6 min-w-0 p-3.5 sm:p-6 flex flex-col justify-between gap-5 bg-[#13161C]/60">
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-white">
                  Sonido activo y ajustes con IA
                </h2>
                <button
                  type="button"
                  onClick={onUndoLastAdjustment}
                  disabled={!canUndo || isRefining || isGenerating}
                  title={lastUndoLabel ? `Deshacer: ${lastUndoLabel}` : "No hay ajustes recientes para deshacer"}
                  className="px-3 py-1.5 text-xs font-medium text-neutral-200 bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.1] disabled:opacity-40 disabled:cursor-not-allowed rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Undo2 className="w-3.5 h-3.5 text-amber-400" />
                  Deshacer último ajuste
                </button>
              </div>

              {!activePatch ? (
                <div className="flex flex-col items-center justify-center py-10 px-4 text-center border border-dashed border-white/[0.08] rounded-md bg-[#101318]/60">
                  <SlidersHorizontal className="w-6 h-6 text-neutral-500 mb-2.5" />
                  <p className="text-sm font-medium text-neutral-300">
                    Aún no hay ningún sonido aplicado
                  </p>
                  <p className="mt-1 text-xs text-neutral-500 max-w-sm">
                    Describe cómo quieres el sonido a la izquierda, sube una muestra WAV o aplica uno desde tu SoundFont.
                  </p>
                </div>
              ) : (
                <>
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2.5 text-xs text-neutral-400">
                      <div className="inline-flex items-center gap-1.5 rounded border border-white/15 bg-[#101318] px-2.5 py-1 focus-within:border-amber-500 max-w-full min-w-0">
                        <Pencil className="w-3 h-3 text-amber-400 shrink-0" />
                        <input
                          type="text"
                          value={activePatch.patchName}
                          maxLength={40}
                          onChange={(e) => onRenameActivePatch(e.target.value)}
                          aria-label="Nombre del sonido activo"
                          placeholder="Nombre del sonido"
                          className="bg-transparent font-semibold text-amber-300 text-sm focus:outline-none focus:placeholder:text-transparent w-36 sm:w-52 min-w-0"
                        />
                      </div>
                      <span>{activePatch.category}</span>
                      {editingSoundFontName && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-emerald-400">Preset: {editingSoundFontName}</span>
                        </>
                      )}
                    </div>

                    <p className="text-xs text-neutral-300 leading-relaxed">
                      {activePatch.sonicSummary}
                    </p>
                  </div>

                  {/* Live Visual Timbre Profile Bars */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                    {timbreMeters.map((m) => (
                      <div key={m.label} className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-neutral-400 truncate">{m.label}</span>
                          <span className="font-mono text-amber-300 tabular-nums ml-1">{m.value}</span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-white/[0.08] overflow-hidden">
                          <div
                            className="h-full bg-amber-500 rounded-full transition-all duration-200"
                            style={{ width: `${m.pct}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => onCaptureToSoundFont(editingSoundFontId ?? null)}
                      disabled={!track || isCapturingPatch || !activePatch.patchName.trim()}
                      className="px-3 py-1.5 text-xs font-medium text-amber-200 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 rounded-md transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                    >
                      {isCapturingPatch
                        ? "Guardando..."
                        : editingSoundFontId
                        ? "Actualizar en SoundFont"
                        : "Guardar en SoundFont"}
                    </button>
                    <button
                      type="button"
                      onClick={() => onSelectTab("dsp")}
                      className="px-3 py-1.5 text-xs font-medium text-neutral-300 hover:text-white bg-white/[0.05] border border-white/[0.09] rounded-md transition-colors cursor-pointer whitespace-nowrap"
                    >
                      Ajustar en Mezcla DSP →
                    </button>
                  </div>

                  {toneResearch && (
                    <div className="rounded border border-amber-500/25 bg-amber-500/[0.05] px-3 py-2 text-xs text-neutral-200 space-y-1">
                      <div className="flex items-center gap-1.5 text-amber-300 font-medium">
                        <Globe className="w-3.5 h-3.5 shrink-0" />
                        <span>Referencia de tono real encontrada</span>
                      </div>
                      <p className="text-[11px] text-neutral-300 leading-relaxed whitespace-pre-line">
                        {toneResearch.summary}
                      </p>
                      {toneResearch.sources.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-neutral-400">
                          <span>Fuentes:</span>
                          {toneResearch.sources.map((src) => (
                            <a
                              key={src.uri}
                              href={src.uri}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-amber-300 hover:text-amber-200 underline underline-offset-2 truncate max-w-[200px]"
                            >
                              {src.title}
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Iterative AI Adjustment Input */}
            <div className="pt-4 border-t border-white/[0.06] space-y-2.5">
              <div className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-center">
                <label htmlFor="refine-prompt" className="sr-only">
                  Instrucción para ajustar el sonido actual con IA
                </label>
                <input
                  id="refine-prompt"
                  type="text"
                  value={refinePrompt}
                  disabled={!activePatch}
                  onChange={(e) => onChangeRefinePrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && activePatch && refinePrompt.trim() && !isRefining && !isGenerating) {
                      onRefineSound();
                    }
                  }}
                  placeholder="Introduce aquí qué ajuste quieres hacer en el sonido..."
                  className="flex-1 rounded-md border border-white/12 bg-[#101318] px-3.5 py-2 text-sm text-white placeholder:text-neutral-500 focus:placeholder:text-transparent focus:border-amber-500 focus:outline-none disabled:opacity-45 disabled:cursor-not-allowed"
                />
                <button
                  type="button"
                  onClick={() => onRefineSound()}
                  disabled={!activePatch || isRefining || isGenerating || !refinePrompt.trim()}
                  className="px-4 py-2 text-xs font-semibold text-[#0D0F12] bg-amber-500 hover:bg-amber-400 disabled:bg-white/10 disabled:text-neutral-500 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer h-[38px]"
                >
                  {isRefining ? "Aplicando ajuste..." : "Ajustar sonido con IA"}
                </button>
              </div>

              {refineFeedback && (
                <div className="flex items-center gap-2 rounded border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                  <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>{refineFeedback}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
