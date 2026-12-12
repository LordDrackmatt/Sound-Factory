import React, { useMemo } from "react";
import { Download, PlusCircle, Undo2 } from "lucide-react";
import { DspChainParams, LoadedTrack, SoundDesignPatch } from "../types/audio";

interface DspRackProps {
  track: LoadedTrack | null;
  patch: SoundDesignPatch | null;
  isExportingTrack: boolean;
  isCapturingPatch: boolean;
  editingSoundFontId: string | null;
  canUndo: boolean;
  lastUndoLabel: string | null;
  onUndoLastAdjustment: () => void;
  onUpdateDsp: (partial: Partial<DspChainParams>) => void;
  onDownloadWav: () => void;
  onDownloadMidi: () => void;
  onCaptureToSoundFont: (updateExistingId?: string | null) => void;
}

function computeFilterMagnitudeDb(
  freq: number,
  cutoff: number,
  Q: number,
  type: DspChainParams["filterType"]
): number {
  const ratio = freq / Math.max(40, cutoff);
  const safeQ = Math.max(0.4, Q);
  if (type === "lowpass") {
    const r2 = ratio * ratio;
    const denom = Math.sqrt(Math.pow(1 - r2, 2) + Math.pow(ratio / safeQ, 2));
    return 20 * Math.log10(Math.max(1e-4, 1 / Math.max(1e-4, denom)));
  }
  if (type === "highpass") {
    const r2 = ratio * ratio;
    const denom = Math.sqrt(Math.pow(1 - r2, 2) + Math.pow(ratio / safeQ, 2));
    return 20 * Math.log10(Math.max(1e-4, r2 / Math.max(1e-4, denom)));
  }
  // Bandpass normalized around center
  const num = ratio / safeQ;
  const r2 = ratio * ratio;
  const denom = Math.sqrt(Math.pow(1 - r2, 2) + Math.pow(ratio / safeQ, 2));
  return 20 * Math.log10(Math.max(1e-4, num / Math.max(1e-4, denom)));
}

const EqResponseVisualizer: React.FC<{ dsp: DspChainParams }> = ({ dsp }) => {
  const { pathD, areaD, cutoffX } = useMemo(() => {
    const w = 960;
    const h = 112;
    const fMin = 40;
    const fMax = 16000;
    const logSpan = Math.log10(fMax / fMin);
    const steps = 84;
    const points: Array<{ x: number; y: number }> = [];

    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const freq = fMin * Math.pow(10, t * logSpan);

      // Smooth shelf & peaking approximation matching dspEngine EQ nodes
      const lowShelf =
        dsp.lowGainDb / (1 + Math.pow(freq / 160, 2));
      const midDist = Math.log2(freq / Math.max(200, dsp.midFreqHz));
      const midBell =
        dsp.midGainDb * Math.exp(-(midDist * midDist) / 0.55);
      const highShelf =
        dsp.highGainDb / (1 + Math.pow(4200 / freq, 2));
      const filterMag = Math.max(
        -24,
        Math.min(14, computeFilterMagnitudeDb(freq, dsp.filterCutoffHz, dsp.filterResonanceQ, dsp.filterType))
      );

      const totalDb = Math.max(-18, Math.min(15, lowShelf + midBell + highShelf + filterMag));
      const normY = 0.5 - totalDb / 34;
      const x = t * w;
      const y = Math.max(6, Math.min(h - 6, normY * h));
      points.push({ x, y });
    }

    const line = points
      .map((p, idx) => `${idx === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(" ");
    const area = `${line} L ${w} ${h} L 0 ${h} Z`;
    const cutNorm = Math.max(0, Math.min(1, Math.log10(Math.max(fMin, Math.min(fMax, dsp.filterCutoffHz)) / fMin) / logSpan));
    return { pathD: line, areaD: area, cutoffX: cutNorm * w };
  }, [dsp]);

  const gridFreqs = [
    { label: "100 Hz", freq: 100 },
    { label: "500 Hz", freq: 500 },
    { label: "1 kHz", freq: 1000 },
    { label: "4 kHz", freq: 4000 },
    { label: "10 kHz", freq: 10000 },
  ];

  return (
    <div className="mt-4 rounded-md border border-white/[0.07] bg-[#101318] px-3 pt-2.5 pb-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] mb-1.5">
        <span className="font-medium text-neutral-300">
          Curva de respuesta y tono en tiempo real
        </span>
        <div className="flex flex-wrap items-center gap-3 font-mono text-neutral-400 tabular-nums">
          <span>{dsp.filterType.toUpperCase()} {Math.round(dsp.filterCutoffHz)} Hz</span>
          <span>Medios {Math.round(dsp.midFreqHz)} Hz ({dsp.midGainDb > 0 ? "+" : ""}{dsp.midGainDb.toFixed(1)} dB)</span>
          <span className="text-amber-300">Drive {Math.round(dsp.saturationDrive * 100)}% ({dsp.saturationType})</span>
        </div>
      </div>

      <div className="relative h-24 w-full overflow-hidden">
        <svg viewBox="0 0 960 112" preserveAspectRatio="none" className="w-full h-full block">
          <defs>
            <linearGradient id="eqAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#F59E0B" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#F59E0B" stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {/* 0 dB center line */}
          <line x1="0" y1="56" x2="960" y2="56" stroke="rgba(255,255,255,0.08)" strokeDasharray="4 4" />

          {/* Frequency grid lines */}
          {gridFreqs.map((gf) => {
            const x =
              (Math.log10(gf.freq / 40) / Math.log10(16000 / 40)) * 960;
            return (
              <line
                key={gf.label}
                x1={x}
                y1="0"
                x2={x}
                y2="112"
                stroke="rgba(255,255,255,0.05)"
              />
            );
          })}

          {/* Cutoff marker */}
          <line
            x1={cutoffX}
            y1="0"
            x2={cutoffX}
            y2="112"
            stroke="rgba(245, 158, 11, 0.35)"
            strokeDasharray="3 3"
          />

          <path d={areaD} fill="url(#eqAreaGrad)" />
          <path d={pathD} fill="none" stroke="#F59E0B" strokeWidth="2.2" />
        </svg>
      </div>

      <div className="flex items-center justify-between text-[10px] font-mono text-neutral-500 mt-1 px-1">
        <span>40 Hz</span>
        {gridFreqs.map((gf) => (
          <span key={gf.label}>{gf.label}</span>
        ))}
        <span>16 kHz</span>
      </div>
    </div>
  );
};

export const DspRack: React.FC<DspRackProps> = ({
  track,
  patch,
  isExportingTrack,
  isCapturingPatch,
  editingSoundFontId,
  canUndo,
  lastUndoLabel,
  onUndoLastAdjustment,
  onUpdateDsp,
  onDownloadWav,
  onDownloadMidi,
  onCaptureToSoundFont,
}) => {
  const dsp = patch?.dspChain;

  return (
    <section id="cadena-dsp" className="border border-white/[0.08] bg-[#15181E] rounded-lg p-3.5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-white/[0.06]">
        <div>
          <h2 className="font-display text-lg font-semibold text-white">
            Mezcla, ecualización y exportación de pista
          </h2>
          <p className="text-xs text-neutral-400 mt-0.5">
            {patch
              ? `Editando "${patch.patchName}". Ajusta el filtro, la distorsión o el espacio en tiempo real y guarda tu pista.`
              : "Aplica primero un sonido en la pestaña Diseño de sonido para ajustar la cadena DSP."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onUndoLastAdjustment}
            disabled={!canUndo}
            title={lastUndoLabel ? `Deshacer: ${lastUndoLabel}` : "No hay ajustes recientes para deshacer"}
            className="px-3 py-2 text-xs font-medium text-neutral-200 bg-white/[0.05] border border-white/[0.1] rounded-md hover:bg-white/[0.1] disabled:opacity-40 disabled:cursor-not-allowed transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Undo2 className="w-3.5 h-3.5 text-amber-400" />
            Deshacer último ajuste
          </button>

          <button
            type="button"
            onClick={onDownloadWav}
            disabled={!track || isExportingTrack}
            className="px-3 py-2 text-xs font-medium text-white bg-white/[0.06] border border-white/[0.12] rounded-md hover:bg-white/[0.12] disabled:opacity-40 disabled:cursor-not-allowed transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-amber-400" />
            {isExportingTrack ? "Renderizando..." : "Guardar WAV"}
          </button>

          <button
            type="button"
            onClick={onDownloadMidi}
            disabled={!track || isExportingTrack}
            className="px-3 py-2 text-xs font-medium text-white bg-white/[0.06] border border-white/[0.12] rounded-md hover:bg-white/[0.12] disabled:opacity-40 disabled:cursor-not-allowed transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-amber-400" />
            Guardar MIDI
          </button>

          {editingSoundFontId && (
            <button
              type="button"
              onClick={() => onCaptureToSoundFont(editingSoundFontId)}
              disabled={!track || !patch || isCapturingPatch || !patch.patchName.trim()}
              className="px-3.5 py-2 text-xs font-semibold text-[#0D0F12] bg-emerald-400 hover:bg-emerald-300 disabled:bg-white/10 disabled:text-neutral-500 disabled:cursor-not-allowed rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <PlusCircle className="w-3.5 h-3.5" />
              {isCapturingPatch ? "Guardando..." : "Actualizar preset"}
            </button>
          )}

          <button
            type="button"
            onClick={() => onCaptureToSoundFont(null)}
            disabled={!track || !patch || isCapturingPatch || !patch.patchName.trim()}
            className="px-4 py-2 text-xs font-semibold text-[#0D0F12] bg-amber-500 hover:bg-amber-400 disabled:bg-white/10 disabled:text-neutral-500 disabled:cursor-not-allowed rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <PlusCircle className="w-3.5 h-3.5" />
            {isCapturingPatch ? "Muestreando..." : editingSoundFontId ? "Guardar como nuevo" : "Incorporar al SoundFont"}
          </button>
        </div>
      </div>

      {!dsp ? (
        <div className="py-10 text-center text-sm text-neutral-400">
          Carga una pista WAV o MIDI y pulsa <span className="text-neutral-200 font-medium">Transformar sonido</span> para ver la curva espectral y ajustar los controles DSP.
        </div>
      ) : (
        <>
          <EqResponseVisualizer dsp={dsp} />

          <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 sm:gap-6">
            {/* Column 1: Filter & Pitch */}
            <div className="space-y-4 sm:pr-5 sm:border-r sm:border-white/[0.06]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-neutral-200">Filtro y afinación</span>
                <div className="flex items-center gap-1 bg-[#0D0F12] p-0.5 rounded border border-white/[0.08]">
                  {(["lowpass", "bandpass", "highpass"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => onUpdateDsp({ filterType: mode })}
                      className={`px-2 py-0.5 text-[11px] font-mono rounded transition-colors cursor-pointer ${
                        dsp.filterType === mode
                          ? "bg-amber-500 text-[#0D0F12] font-semibold"
                          : "text-neutral-400 hover:text-white"
                      }`}
                    >
                      {mode === "lowpass" ? "LPF" : mode === "bandpass" ? "BPF" : "HPF"}
                    </button>
                  ))}
                </div>
              </div>

              <SliderControl
                label="Corte de filtro"
                valueDisplay={`${Math.round(dsp.filterCutoffHz)} Hz`}
                min={180}
                max={14000}
                step={20}
                value={dsp.filterCutoffHz}
                onChange={(v) => onUpdateDsp({ filterCutoffHz: v })}
              />
              <SliderControl
                label="Resonancia (Q)"
                valueDisplay={dsp.filterResonanceQ.toFixed(1)}
                min={0.5}
                max={12}
                step={0.1}
                value={dsp.filterResonanceQ}
                onChange={(v) => onUpdateDsp({ filterResonanceQ: v })}
              />
              <SliderControl
                label="Transposición"
                valueDisplay={`${dsp.pitchShiftSemitones > 0 ? "+" : ""}${dsp.pitchShiftSemitones} st`}
                min={-12}
                max={12}
                step={1}
                value={dsp.pitchShiftSemitones}
                onChange={(v) => onUpdateDsp({ pitchShiftSemitones: v })}
              />
              <SliderControl
                label="Calidez grave / bajos"
                valueDisplay={`${dsp.lowGainDb > 0 ? "+" : ""}${dsp.lowGainDb.toFixed(1)} dB`}
                min={-12}
                max={12}
                step={0.5}
                value={dsp.lowGainDb}
                onChange={(v) => onUpdateDsp({ lowGainDb: v })}
              />
            </div>

            {/* Column 2: Saturation & Modulation */}
            <div className="space-y-4 lg:pr-5 lg:border-r lg:border-white/[0.06]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-neutral-200">Carácter y modulación</span>
                <div className="flex items-center gap-1 bg-[#0D0F12] p-0.5 rounded border border-white/[0.08]">
                  {(["clean", "tape", "tube", "fuzz"] as const).map((sat) => (
                    <button
                      key={sat}
                      type="button"
                      onClick={() => onUpdateDsp({ saturationType: sat })}
                      className={`px-2 py-0.5 text-[11px] font-mono rounded transition-colors cursor-pointer ${
                        dsp.saturationType === sat
                          ? "bg-amber-500 text-[#0D0F12] font-semibold"
                          : "text-neutral-400 hover:text-white"
                      }`}
                    >
                      {sat}
                    </button>
                  ))}
                </div>
              </div>

              <SliderControl
                label="Saturación / distorsión"
                valueDisplay={`${Math.round(dsp.saturationDrive * 100)}%`}
                min={0}
                max={1}
                step={0.02}
                value={dsp.saturationDrive}
                onChange={(v) => onUpdateDsp({ saturationDrive: v })}
              />
              <SliderControl
                label="Chorus estéreo"
                valueDisplay={`${Math.round(dsp.chorusMix * 100)}%`}
                min={0}
                max={0.8}
                step={0.02}
                value={dsp.chorusMix}
                onChange={(v) => onUpdateDsp({ chorusMix: v })}
              />
              <SliderControl
                label="Profundidad trémolo"
                valueDisplay={`${Math.round(dsp.tremoloDepth * 100)}%`}
                min={0}
                max={0.7}
                step={0.02}
                value={dsp.tremoloDepth}
                onChange={(v) => onUpdateDsp({ tremoloDepth: v })}
              />
              <SliderControl
                label={`Medios (${Math.round(dsp.midFreqHz)} Hz)`}
                valueDisplay={`${dsp.midGainDb > 0 ? "+" : ""}${dsp.midGainDb.toFixed(1)} dB`}
                min={-12}
                max={12}
                step={0.5}
                value={dsp.midGainDb}
                onChange={(v) => onUpdateDsp({ midGainDb: v })}
              />
            </div>

            {/* Column 3: Space & Output */}
            <div className="space-y-4 sm:col-span-2 lg:col-span-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-neutral-200">Espacio y salida</span>
                <span className="text-[11px] font-mono text-neutral-400 tabular-nums">
                  Damp {Math.round(dsp.reverbDampingHz)} Hz
                </span>
              </div>

              <SliderControl
                label="Reverberación"
                valueDisplay={`${Math.round(dsp.reverbMix * 100)}%`}
                min={0}
                max={0.75}
                step={0.02}
                value={dsp.reverbMix}
                onChange={(v) => onUpdateDsp({ reverbMix: v })}
              />
              <SliderControl
                label="Cola de reverb"
                valueDisplay={`${dsp.reverbDecaySec.toFixed(1)} s`}
                min={0.3}
                max={5.5}
                step={0.1}
                value={dsp.reverbDecaySec}
                onChange={(v) => onUpdateDsp({ reverbDecaySec: v })}
              />
              <SliderControl
                label="Eco de cinta (Delay)"
                valueDisplay={`${Math.round(dsp.delayMix * 100)}% · ${Math.round(dsp.delayTimeMs)} ms`}
                min={0}
                max={0.65}
                step={0.02}
                value={dsp.delayMix}
                onChange={(v) => onUpdateDsp({ delayMix: v })}
              />
              <SliderControl
                label="Nivel de salida"
                valueDisplay={`${dsp.outputGainDb > 0 ? "+" : ""}${dsp.outputGainDb.toFixed(1)} dB`}
                min={-8}
                max={6}
                step={0.5}
                value={dsp.outputGainDb}
                onChange={(v) => onUpdateDsp({ outputGainDb: v })}
              />
            </div>
          </div>
        </>
      )}
    </section>
  );
};

interface SliderControlProps {
  label: string;
  valueDisplay: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (val: number) => void;
}

const SliderControl: React.FC<SliderControlProps> = ({
  label,
  valueDisplay,
  min,
  max,
  step,
  value,
  onChange,
}) => {
  return (
    <div>
      <div className="flex items-center justify-between text-xs mb-1.5">
        <span className="text-neutral-300">{label}</span>
        <span className="font-mono text-amber-300 tabular-nums">{valueDisplay}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full studio-slider"
      />
    </div>
  );
};
