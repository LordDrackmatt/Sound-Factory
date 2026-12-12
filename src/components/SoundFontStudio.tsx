import React, { useRef, useState } from "react";
import {
  Download,
  ExternalLink,
  FileArchive,
  FileCode2,
  FolderCheck,
  FolderOpen,
  FolderPlus,
  Pencil,
  Play,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { SoundFontBankRecord, SoundFontPatch } from "../types/audio";
import { midiNoteToName } from "../audio/wavUtils";
import { CURATED_BANKS } from "../audio/presetBanks";
import { MiniKeyboard } from "./MiniKeyboard";

interface SoundFontStudioProps {
  banks: SoundFontBankRecord[];
  activeBankId: string;
  bankName: string;
  patches: SoundFontPatch[];
  selectedPatchId: string | null;
  editingSoundFontId: string | null;
  isLoadingBank: boolean;
  isImportingBank: boolean;
  exportFolderName: string | null;
  supportsFolderPicker: boolean;
  insideIframe: boolean;
  onSelectBank: (bankId: string) => void;
  onCreateNewBank: (name: string) => void;
  onDeleteBank: (bankId: string) => void;
  onChangeBankName: (name: string) => void;
  onSelectPatch: (id: string) => void;
  onLoadCuratedBank: (templateId: string) => void;
  onImportSoundFont: (file: File) => void;
  onClearBank: () => void;
  onLoadPatchToEditor: (patch: SoundFontPatch) => void;
  onRenamePatch: (id: string, name: string) => void;
  onDeletePatch: (id: string) => void;
  onAuditionNote: (patch: SoundFontPatch, midiNote: number) => void;
  onChooseExportFolder: () => void;
  onClearExportFolder: () => void;
  onExportSf2: () => void;
  onExportSfzZip: () => void;
  onExportSfzText: () => void;
}

export const SoundFontStudio: React.FC<SoundFontStudioProps> = ({
  banks,
  activeBankId,
  bankName,
  patches,
  selectedPatchId,
  editingSoundFontId,
  isLoadingBank,
  isImportingBank,
  exportFolderName,
  supportsFolderPicker,
  insideIframe,
  onSelectBank,
  onCreateNewBank,
  onDeleteBank,
  onChangeBankName,
  onSelectPatch,
  onLoadCuratedBank,
  onImportSoundFont,
  onClearBank,
  onLoadPatchToEditor,
  onRenamePatch,
  onDeletePatch,
  onAuditionNote,
  onChooseExportFolder,
  onClearExportFolder,
  onExportSf2,
  onExportSfzZip,
  onExportSfzText,
}) => {
  const [isCreatingBank, setIsCreatingBank] = useState(false);
  const [newBankNameInput, setNewBankNameInput] = useState("");
  const importInputRef = useRef<HTMLInputElement>(null);
  const selectedPatch = patches.find((p) => p.id === selectedPatchId) ?? patches[0] ?? null;

  const handleConfirmNewBank = () => {
    const trimmed = newBankNameInput.trim();
    if (!trimmed) return;
    onCreateNewBank(trimmed);
    setNewBankNameInput("");
    setIsCreatingBank(false);
  };

  return (
    <section id="banco-soundfont" className="border border-white/[0.08] bg-[#15181E] rounded-lg p-3.5 sm:p-6 space-y-5">
      {/* Hidden SoundFont Import Input */}
      <input
        ref={importInputRef}
        type="file"
        accept=".sf2,.sfz,.zip"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onImportSoundFont(f);
          e.target.value = "";
        }}
      />

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-white/[0.06]">
        <div>
          <h2 className="font-display text-lg font-semibold text-white">
            Banco SoundFont y teclado de prueba
          </h2>
          <p className="text-xs text-neutral-400 mt-0.5">
            Importa archivos .sf2 o .sfz, pruébalos en el teclado, edítalos en la pista y expórtalos.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-xs font-mono text-neutral-400 tabular-nums">
            {patches.length} {patches.length === 1 ? "instrumento" : "instrumentos"} ·{" "}
            {patches.reduce((acc, p) => acc + p.zones.length, 0)} muestras
          </span>
          <button
            type="button"
            disabled={isImportingBank}
            onClick={() => importInputRef.current?.click()}
            className="px-3 py-1.5 text-xs font-medium text-white bg-white/[0.07] hover:bg-white/[0.13] border border-white/[0.12] rounded-md transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-45"
          >
            <Upload className="w-3.5 h-3.5 text-amber-400" />
            {isImportingBank ? "Importando..." : "Importar (.sf2 / .sfz)"}
          </button>
          <button
            type="button"
            onClick={() => {
              setIsCreatingBank((v) => !v);
              setNewBankNameInput("");
            }}
            className="px-3 py-1.5 text-xs font-semibold text-[#0D0F12] bg-amber-500 hover:bg-amber-400 rounded-md transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            Nuevo SoundFont
          </button>
          {patches.length > 0 && (
            <button
              type="button"
              onClick={onClearBank}
              className="px-2.5 py-1.5 text-xs text-neutral-400 hover:text-red-300 bg-white/[0.04] border border-white/[0.08] rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Vaciar banco
            </button>
          )}
        </div>
      </div>

      {/* Inline New SoundFont Creation */}
      {isCreatingBank && (
        <div className="pb-4 border-b border-white/[0.06] flex flex-col sm:flex-row sm:items-end gap-3">
          <div className="flex-1">
            <label htmlFor="new-bank-name" className="block text-xs font-medium text-amber-300 mb-1.5">
              Nombre del nuevo SoundFont
            </label>
            <input
              id="new-bank-name"
              type="text"
              autoFocus
              value={newBankNameInput}
              onChange={(e) => setNewBankNameInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleConfirmNewBank();
                if (e.key === "Escape") setIsCreatingBank(false);
              }}
              placeholder="Introduce el nombre del nuevo SoundFont..."
              className="w-full rounded-md border border-white/15 bg-[#101318] px-3 py-2 text-sm font-mono text-white placeholder:text-neutral-500 focus:placeholder:text-transparent focus:border-amber-500 focus:outline-none"
            />
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleConfirmNewBank}
              disabled={!newBankNameInput.trim()}
              className="px-4 py-2 text-xs font-semibold text-[#0D0F12] bg-amber-500 hover:bg-amber-400 disabled:bg-white/10 disabled:text-neutral-500 disabled:cursor-not-allowed rounded-md transition-colors cursor-pointer whitespace-nowrap"
            >
              Crear SoundFont
            </button>
            <button
              type="button"
              onClick={() => setIsCreatingBank(false)}
              className="px-3 py-2 text-xs text-neutral-300 bg-white/[0.04] border border-white/[0.08] hover:text-white rounded-md transition-colors cursor-pointer whitespace-nowrap"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {/* Bank Switcher & Ready-Made Banks on 1 clean row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pb-4 border-b border-white/[0.06]">
        <div className="lg:col-span-6 flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-neutral-400 mr-1 whitespace-nowrap">
            Mis SoundFonts:
          </span>
          {banks.map((b) => {
            const isActive = b.id === activeBankId;
            return (
              <div
                key={b.id}
                className={`inline-flex items-center rounded-md border transition-colors ${
                  isActive
                    ? "border-amber-500/70 bg-amber-500/15 text-amber-200"
                    : "border-white/[0.09] bg-white/[0.04] text-neutral-300 hover:border-white/25"
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectBank(b.id)}
                  className="px-3 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer hover:text-white"
                >
                  {b.name} ({b.patches.length})
                </button>
                {banks.length > 1 && (
                  <button
                    type="button"
                    onClick={() => onDeleteBank(b.id)}
                    title={`Eliminar SoundFont "${b.name}"`}
                    aria-label={`Eliminar SoundFont ${b.name}`}
                    className="px-2 py-1.5 text-neutral-400 hover:text-red-300 border-l border-white/[0.08] cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <div className="lg:col-span-6 flex flex-wrap items-center lg:justify-end gap-2">
          <span className="text-xs font-medium text-neutral-400 flex items-center gap-1.5 whitespace-nowrap">
            <FolderOpen className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            Bancos ya hechos:
          </span>
          {CURATED_BANKS.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              disabled={isLoadingBank}
              onClick={() => onLoadCuratedBank(tpl.id)}
              title={tpl.description}
              className="px-3 py-1.5 text-xs font-medium text-neutral-200 bg-white/[0.05] border border-white/[0.1] rounded-md hover:border-amber-500/50 hover:text-white disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isLoadingBank ? "Cargando..." : tpl.name}
            </button>
          ))}
        </div>
      </div>

      {/* Playable Audition Keyboard */}
      <MiniKeyboard
        patch={selectedPatch}
        onPlayNote={(note) => {
          if (selectedPatch) onAuditionNote(selectedPatch, note);
        }}
      />

      {/* Scrollable SoundFont Bank List / Table */}
      <div className="max-h-[360px] overflow-y-auto border border-white/[0.08] rounded-md bg-[#101318]">
        {patches.length === 0 ? (
          <div className="px-4 sm:px-6 py-10 text-center">
            <p className="text-sm text-neutral-300 font-medium">
              Tu banco SoundFont está vacío
            </p>
            <p className="mt-1 text-xs text-neutral-500 max-w-md mx-auto">
              Carga uno de los bancos ya hechos arriba o transforma una pista y pulsa{" "}
              <span className="text-neutral-300">Incorporar al SoundFont</span>.
            </p>
          </div>
        ) : (
          <>
            {/* Mobile & Landscape Card View (no hidden horizontal buttons) */}
            <div className="md:hidden divide-y divide-white/[0.06]">
              {patches.map((patch) => {
                const isSelected = selectedPatch?.id === patch.id;
                const isEditing = editingSoundFontId === patch.id;
                const isCustom = patch.isCustom === true || !patch.id.startsWith("sf_preset_");
                const loKey = Math.min(...patch.zones.map((z) => z.loKey));
                const hiKey = Math.max(...patch.zones.map((z) => z.hiKey));
                return (
                  <div
                    key={patch.id}
                    onClick={() => onSelectPatch(patch.id)}
                    className={`p-3 space-y-2.5 transition-colors cursor-pointer ${
                      isSelected ? "bg-amber-500/10" : "hover:bg-white/[0.03]"
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="text"
                        value={patch.name}
                        maxLength={40}
                        onChange={(e) => onRenamePatch(patch.id, e.target.value)}
                        onBlur={(e) => {
                          if (!e.target.value.trim()) {
                            onRenamePatch(patch.id, "Sonido_Sin_Nombre");
                          }
                        }}
                        aria-label="Nombre del preset"
                        className="flex-1 min-w-0 bg-[#0D0F12]/80 text-white text-xs font-medium border border-white/[0.12] focus:border-amber-500 focus:outline-none rounded px-2.5 py-1.5"
                      />
                      {isCustom && (
                        <span className="text-[11px] text-amber-400/90 whitespace-nowrap shrink-0">
                          ★ Tuyo
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-neutral-400 tabular-nums">
                      <span>
                        {String(patch.bank).padStart(3, "0")}:{String(patch.program).padStart(3, "0")} ·{" "}
                        {midiNoteToName(loKey)}–{midiNoteToName(hiKey)} · {patch.zones.length} z ·{" "}
                        {Math.round(patch.filterCutoffHz)} Hz
                      </span>

                      <div className="flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => onLoadPatchToEditor(patch)}
                          className={`px-2.5 py-1 text-[11px] font-sans rounded transition-colors cursor-pointer flex items-center gap-1 whitespace-nowrap ${
                            isEditing
                              ? "bg-emerald-500/20 text-emerald-300"
                              : "bg-white/[0.08] text-neutral-100 hover:text-amber-300"
                          }`}
                        >
                          <Pencil className="w-3 h-3" />
                          {isEditing ? "En uso" : "Usar en pista"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectPatch(patch.id);
                            onAuditionNote(patch, 60);
                          }}
                          title="Probar nota C4"
                          aria-label={`Probar ${patch.name}`}
                          className="p-1.5 text-neutral-200 hover:text-amber-400 bg-white/[0.06] rounded transition-colors cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeletePatch(patch.id)}
                          title="Eliminar del banco"
                          aria-label={`Eliminar ${patch.name}`}
                          className="px-2 py-1 text-[11px] font-sans text-neutral-300 hover:text-red-300 bg-white/[0.05] rounded transition-colors cursor-pointer flex items-center gap-1"
                        >
                          <Trash2 className="w-3 h-3" />
                          Eliminar
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Table View */}
            <table className="hidden md:table w-full text-left border-collapse">
            <thead className="sticky top-0 bg-[#101318] z-10">
              <tr className="border-b border-white/[0.07] text-[11px] font-medium text-neutral-400">
                <th className="py-2.5 px-4">Preset</th>
                <th className="py-2.5 px-3">Programa</th>
                <th className="py-2.5 px-3">Rango de teclas</th>
                <th className="py-2.5 px-3 text-right">Zonas</th>
                <th className="py-2.5 px-3 text-right">Corte</th>
                <th className="py-2.5 px-4 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05] text-xs">
              {patches.map((patch) => {
                const isSelected = selectedPatch?.id === patch.id;
                const isEditing = editingSoundFontId === patch.id;
                const isCustom = patch.isCustom === true || !patch.id.startsWith("sf_preset_");
                const loKey = Math.min(...patch.zones.map((z) => z.loKey));
                const hiKey = Math.max(...patch.zones.map((z) => z.hiKey));
                return (
                  <tr
                    key={patch.id}
                    onClick={() => onSelectPatch(patch.id)}
                    className={`h-11 transition-colors cursor-pointer ${
                      isSelected ? "bg-amber-500/10" : "hover:bg-white/[0.03]"
                    }`}
                  >
                    <td className="py-2 px-4">
                      <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                        <input
                          id={`sf-name-input-${patch.id}`}
                          type="text"
                          value={patch.name}
                          maxLength={40}
                          onChange={(e) => onRenamePatch(patch.id, e.target.value)}
                          onBlur={(e) => {
                            if (!e.target.value.trim()) {
                              onRenamePatch(patch.id, "Sonido_Sin_Nombre");
                            }
                          }}
                          aria-label="Nombre del preset"
                          className="bg-[#0D0F12]/70 text-white font-medium border border-white/[0.12] hover:border-white/30 focus:border-amber-500 focus:outline-none rounded px-2 py-1 w-48"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const el = document.getElementById(`sf-name-input-${patch.id}`) as HTMLInputElement | null;
                            el?.focus();
                            el?.select();
                          }}
                          title="Modificar nombre del sonido"
                          aria-label={`Modificar nombre de ${patch.name}`}
                          className="p-1 text-neutral-400 hover:text-amber-300 rounded cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        {isCustom && (
                          <span className="text-[11px] text-amber-400/90 whitespace-nowrap">
                            ★ Tuyo
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2 px-3 font-mono text-neutral-300 tabular-nums">
                      {String(patch.bank).padStart(3, "0")}:{String(patch.program).padStart(3, "0")}
                    </td>
                    <td className="py-2 px-3 font-mono text-neutral-300 tabular-nums">
                      {midiNoteToName(loKey)}–{midiNoteToName(hiKey)}
                    </td>
                    <td className="py-2 px-3 font-mono text-neutral-300 text-right tabular-nums">
                      {patch.zones.length}
                    </td>
                    <td className="py-2 px-3 font-mono text-neutral-300 text-right tabular-nums">
                      {Math.round(patch.filterCutoffHz)} Hz
                    </td>
                    <td className="py-2 px-4 text-right">
                      <div className="inline-flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => onLoadPatchToEditor(patch)}
                          title="Usar este sonido en la pista y editarlo"
                          className={`px-2.5 py-1 text-[11px] rounded transition-colors cursor-pointer flex items-center gap-1 whitespace-nowrap ${
                            isEditing
                              ? "bg-emerald-500/20 text-emerald-300"
                              : "bg-white/[0.06] text-neutral-200 hover:text-amber-300"
                          }`}
                        >
                          <Pencil className="w-3 h-3" />
                          {isEditing ? "En uso" : "Usar en pista"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectPatch(patch.id);
                            onAuditionNote(patch, 60);
                          }}
                          title="Probar nota C4"
                          className="p-1.5 text-neutral-300 hover:text-amber-400 bg-white/[0.04] rounded transition-colors cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeletePatch(patch.id)}
                          title="Eliminar del banco"
                          className="px-2 py-1 text-[11px] text-neutral-400 hover:text-red-300 bg-white/[0.04] rounded transition-colors cursor-pointer flex items-center gap-1"
                        >
                          <Trash2 className="w-3 h-3" />
                          Eliminar
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </>
        )}
      </div>

      {/* Fast Export Footer */}
      <div
        id="exportacion"
        className="pt-5 border-t border-white/[0.06] space-y-4"
      >
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="flex-1 max-w-sm">
            <label htmlFor="bank-name" className="block text-xs font-medium text-neutral-300 mb-1.5">
              Nombre del archivo SoundFont
            </label>
            <input
              id="bank-name"
              type="text"
              value={bankName}
              onChange={(e) => onChangeBankName(e.target.value)}
              placeholder="Introduce el nombre del banco..."
              className="w-full rounded-md border border-white/12 bg-[#101318] px-3 py-2 text-sm font-mono text-white placeholder:text-neutral-500 focus:placeholder:text-transparent focus:border-amber-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={onExportSf2}
              disabled={patches.length === 0}
              className="px-4 py-2.5 text-xs font-semibold text-[#0D0F12] bg-amber-500 hover:bg-amber-400 disabled:bg-white/10 disabled:text-neutral-500 disabled:cursor-not-allowed rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Exportar .SF2
            </button>

            <button
              type="button"
              onClick={onExportSfzZip}
              disabled={patches.length === 0}
              className="px-4 py-2.5 text-xs font-medium text-white bg-white/[0.07] border border-white/[0.12] hover:bg-white/[0.12] disabled:opacity-40 disabled:cursor-not-allowed rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileArchive className="w-3.5 h-3.5 text-amber-400" />
              Exportar .SFZ (.zip)
            </button>

            <button
              type="button"
              onClick={onExportSfzText}
              disabled={patches.length === 0}
              className="px-3.5 py-2.5 text-xs font-medium text-neutral-300 bg-white/[0.04] border border-white/[0.08] hover:text-white hover:bg-white/[0.08] disabled:opacity-40 disabled:cursor-not-allowed rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileCode2 className="w-3.5 h-3.5" />
              Solo .SFZ
            </button>
          </div>
        </div>

        {/* Custom Destination Folder Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-white/[0.05] text-xs">
          <div className="flex flex-wrap items-center gap-2.5">
            {supportsFolderPicker && (
              <>
                <button
                  type="button"
                  onClick={onChooseExportFolder}
                  className="px-3 py-1.5 text-xs font-medium text-neutral-200 bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.1] rounded-md transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <FolderCheck className="w-3.5 h-3.5 text-amber-400" />
                  {exportFolderName ? `Carpeta: ${exportFolderName}` : "Elegir carpeta de destino..."}
                </button>
                {exportFolderName && (
                  <button
                    type="button"
                    onClick={onClearExportFolder}
                    className="px-2 py-1.5 text-[11px] text-neutral-400 hover:text-white cursor-pointer flex items-center gap-1"
                  >
                    <X className="w-3 h-3" />
                    Cambiar al exportar
                  </button>
                )}
              </>
            )}

            {insideIframe && (
              <a
                href={typeof window !== "undefined" ? window.location.href : "/"}
                target="_blank"
                rel="noopener noreferrer"
                className="px-3 py-1.5 text-xs font-medium text-amber-300 bg-amber-500/10 border border-amber-500/30 hover:bg-amber-500/20 rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Abrir en pestaña nueva para elegir cualquier carpeta
              </a>
            )}

            {!supportsFolderPicker && !insideIframe && (
              <span className="text-neutral-400">
                En móvil la descarga usa Descargas/SD; pulsa «Guardar en otra carpeta...» al exportar para elegir Drive, Archivos u otra ruta.
              </span>
            )}
          </div>

          <span className="text-neutral-500">
            FluidSynth · MuseScore · FL Studio · Polyphone · Sforzando
          </span>
        </div>
      </div>
    </section>
  );
};
