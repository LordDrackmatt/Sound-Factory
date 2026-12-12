import React, { useEffect, useState } from "react";
import { SoundFontPatch } from "../types/audio";
import { midiNoteToName } from "../audio/wavUtils";

interface MiniKeyboardProps {
  patch: SoundFontPatch | null;
  onPlayNote: (midiNote: number) => void;
}

const WHITE_NOTES = [48, 50, 52, 53, 55, 57, 59, 60, 62, 64, 65, 67, 69, 71];
const BLACK_KEYS: Array<{ note: number; whiteIndex: number }> = [
  { note: 49, whiteIndex: 0 },
  { note: 51, whiteIndex: 1 },
  { note: 54, whiteIndex: 3 },
  { note: 56, whiteIndex: 4 },
  { note: 58, whiteIndex: 5 },
  { note: 61, whiteIndex: 7 },
  { note: 63, whiteIndex: 8 },
  { note: 66, whiteIndex: 10 },
  { note: 68, whiteIndex: 11 },
  { note: 70, whiteIndex: 12 },
];

const KEYBOARD_MAP: Record<string, number> = {
  z: 48, s: 49, x: 50, d: 51, c: 52, v: 53, g: 54, b: 55, h: 56, n: 57, j: 58, m: 59,
  q: 60, "2": 61, w: 62, "3": 63, e: 64, r: 65, "5": 66, t: 67, "6": 68, y: 69, "7": 70, u: 71,
};

export const MiniKeyboard: React.FC<MiniKeyboardProps> = ({ patch, onPlayNote }) => {
  const [activeNote, setActiveNote] = useState<number | null>(null);

  const trigger = (midi: number) => {
    if (!patch) return;
    setActiveNote(midi);
    onPlayNote(midi);
    window.setTimeout(() => {
      setActiveNote((curr) => (curr === midi ? null : curr));
    }, 180);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.repeat ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      const mapped = KEYBOARD_MAP[e.key.toLowerCase()];
      if (mapped !== undefined && patch) {
        trigger(mapped);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  return (
    <div className="pt-1">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="text-xs text-neutral-300">
          {patch ? (
            <>
              Probador SoundFont: <span className="font-semibold text-amber-400">{patch.name}</span>
              <span className="text-neutral-500 ml-2 font-mono">
                ({patch.zones.length} {patch.zones.length === 1 ? "zona" : "zonas"})
              </span>
            </>
          ) : (
            <span className="text-neutral-500">
              Selecciona o incorpora un instrumento para probarlo en el teclado
            </span>
          )}
        </div>
        <span className="text-[11px] font-mono text-neutral-500">
          C3–B4 · Teclas Z–M / Q–U
        </span>
      </div>

      <div className="relative h-24 sm:h-28 w-full select-none touch-manipulation">
        {/* White Keys */}
        <div className="grid grid-cols-14 gap-0.5 sm:gap-1 h-full">
          {WHITE_NOTES.map((midi) => {
            const isPressed = activeNote === midi;
            return (
              <button
                key={midi}
                type="button"
                disabled={!patch}
                onPointerDown={(e) => {
                  e.preventDefault();
                  trigger(midi);
                }}
                className={`relative flex flex-col justify-end items-center pb-1.5 sm:pb-2 rounded-b border text-[8px] sm:text-[10px] font-mono transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  isPressed
                    ? "bg-amber-400 border-amber-300 text-[#0D0F12] font-semibold"
                    : "bg-[#EAECEF] hover:bg-white border-neutral-400 text-neutral-700"
                }`}
              >
                <span>{midiNoteToName(midi)}</span>
              </button>
            );
          })}
        </div>

        {/* Black Keys */}
        {BLACK_KEYS.map(({ note, whiteIndex }) => {
          const isPressed = activeNote === note;
          const leftPct = ((whiteIndex + 0.68) / 14) * 100;
          const widthPct = (0.64 / 14) * 100;
          return (
            <button
              key={note}
              type="button"
              disabled={!patch}
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                trigger(note);
              }}
              aria-label={midiNoteToName(note)}
              style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
              className={`absolute top-0 h-[58%] sm:h-[60%] rounded-b border border-black/80 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed z-10 ${
                isPressed ? "bg-amber-500" : "bg-[#1A1D24] hover:bg-[#262B35]"
              }`}
            />
          );
        })}
      </div>
    </div>
  );
};
