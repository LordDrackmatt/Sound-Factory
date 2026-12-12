import { MidiNoteEvent, ParsedMidiFile, SoundDesignPatch } from "../types/audio";

interface RawTempoEvent {
  tick: number;
  microsPerQuarter: number;
}

export function parseMidiBytes(bytes: Uint8Array): ParsedMidiFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;

  const headerId = readStr(bytes, offset, 4);
  if (headerId !== "MThd") {
    throw new Error("Archivo MIDI inválido: cabecera MThd no encontrada.");
  }
  const headerLen = view.getUint32(offset + 4, false);
  const format = view.getUint16(offset + 8, false);
  const numTracks = view.getUint16(offset + 10, false);
  const division = view.getUint16(offset + 12, false);
  const ticksPerQuarter = (division & 0x8000) === 0 ? division : 480;
  offset += 8 + headerLen;

  const tempoEvents: RawTempoEvent[] = [{ tick: 0, microsPerQuarter: 500000 }];
  const trackNames: string[] = [];
  const rawNotes: Array<{
    note: number;
    velocity: number;
    startTick: number;
    endTick: number;
    channel: number;
    trackIndex: number;
  }> = [];

  for (let trackIdx = 0; trackIdx < numTracks && offset + 8 <= bytes.length; trackIdx++) {
    const chunkId = readStr(bytes, offset, 4);
    const chunkLen = view.getUint32(offset + 4, false);
    offset += 8;
    const trackEnd = Math.min(bytes.length, offset + chunkLen);

    if (chunkId !== "MTrk") {
      offset = trackEnd;
      continue;
    }

    let pos = offset;
    let absTick = 0;
    let runningStatus = 0;
    const activeNotes = new Map<string, { startTick: number; velocity: number }>();

    while (pos < trackEnd) {
      const delta = readVarLen(bytes, pos);
      pos = delta.nextPos;
      absTick += delta.value;
      if (pos >= trackEnd) break;

      let status = bytes[pos];
      if (status < 0x80) {
        status = runningStatus;
      } else {
        pos++;
        if (status < 0xf0) {
          runningStatus = status;
        }
      }

      if (status === 0xff) {
        // Meta event
        if (pos >= trackEnd) break;
        const metaType = bytes[pos++];
        const lenInfo = readVarLen(bytes, pos);
        pos = lenInfo.nextPos;
        const dataEnd = Math.min(trackEnd, pos + lenInfo.value);

        if (metaType === 0x51 && lenInfo.value === 3 && pos + 3 <= trackEnd) {
          const mpq = (bytes[pos] << 16) | (bytes[pos + 1] << 8) | bytes[pos + 2];
          tempoEvents.push({ tick: absTick, microsPerQuarter: mpq });
        } else if (metaType === 0x03) {
          trackNames.push(readStr(bytes, pos, dataEnd - pos));
        }
        pos = dataEnd;
      } else if (status === 0xf0 || status === 0xf7) {
        const lenInfo = readVarLen(bytes, pos);
        pos = Math.min(trackEnd, lenInfo.nextPos + lenInfo.value);
      } else {
        const msgType = status & 0xf0;
        const channel = status & 0x0f;

        if (msgType === 0xc0 || msgType === 0xd0) {
          pos += 1;
        } else {
          if (pos + 1 >= trackEnd) break;
          const d1 = bytes[pos++];
          const d2 = bytes[pos++];

          if (msgType === 0x90 && d2 > 0) {
            const key = `${channel}:${d1}`;
            if (!activeNotes.has(key)) {
              activeNotes.set(key, { startTick: absTick, velocity: d2 });
            }
          } else if (msgType === 0x80 || (msgType === 0x90 && d2 === 0)) {
            const key = `${channel}:${d1}`;
            const open = activeNotes.get(key);
            if (open) {
              rawNotes.push({
                note: d1,
                velocity: open.velocity,
                startTick: open.startTick,
                endTick: Math.max(open.startTick + 1, absTick),
                channel,
                trackIndex: trackIdx,
              });
              activeNotes.delete(key);
            }
          }
        }
      }
    }

    for (const [key, open] of activeNotes.entries()) {
      const [chStr, noteStr] = key.split(":");
      rawNotes.push({
        note: Number(noteStr),
        velocity: open.velocity,
        startTick: open.startTick,
        endTick: Math.max(open.startTick + ticksPerQuarter / 2, absTick),
        channel: Number(chStr),
        trackIndex: trackIdx,
      });
    }

    offset = trackEnd;
  }

  tempoEvents.sort((a, b) => a.tick - b.tick);
  const tickToSec = (targetTick: number): number => {
    let sec = 0;
    let lastTick = 0;
    let currentMpq = 500000;
    for (const ev of tempoEvents) {
      if (ev.tick >= targetTick) break;
      sec += ((ev.tick - lastTick) / ticksPerQuarter) * (currentMpq / 1_000_000);
      lastTick = ev.tick;
      currentMpq = ev.microsPerQuarter;
    }
    sec += ((targetTick - lastTick) / ticksPerQuarter) * (currentMpq / 1_000_000);
    return sec;
  };

  const notes: MidiNoteEvent[] = rawNotes
    .filter((n) => n.channel !== 9) // skip percussion channel for melodic timbres unless only percussion exists
    .map((n) => {
      const startSec = tickToSec(n.startTick);
      const endSec = tickToSec(n.endTick);
      return {
        note: n.note,
        velocity: n.velocity,
        startSec,
        durationSec: Math.max(0.05, endSec - startSec),
        channel: n.channel,
        trackIndex: n.trackIndex,
      };
    });

  const finalNotes =
    notes.length > 0
      ? notes
      : rawNotes.map((n) => {
          const startSec = tickToSec(n.startTick);
          const endSec = tickToSec(n.endTick);
          return {
            note: n.note,
            velocity: n.velocity,
            startSec,
            durationSec: Math.max(0.05, endSec - startSec),
            channel: n.channel,
            trackIndex: n.trackIndex,
          };
        });

  finalNotes.sort((a, b) => a.startSec - b.startSec);

  const durationSec = finalNotes.reduce((max, n) => Math.max(max, n.startSec + n.durationSec), 0.5);
  const initialMpq = tempoEvents[0]?.microsPerQuarter || 500000;
  const bpm = Math.round(60_000_000 / initialMpq);

  return {
    format,
    ticksPerQuarter,
    bpm,
    durationSec,
    notes: finalNotes,
    trackNames,
    rawBytes: bytes,
  };
}

export function buildMidiFromNotes(
  notes: MidiNoteEvent[],
  bpm = 112,
  patch?: SoundDesignPatch | null
): Uint8Array {
  const tpq = 480;
  const mpq = Math.round(60_000_000 / Math.max(30, Math.min(240, bpm)));

  const events: Array<{ tick: number; bytes: number[] }> = [];

  // Tempo meta event
  events.push({
    tick: 0,
    bytes: [0xff, 0x51, 0x03, (mpq >> 16) & 0xff, (mpq >> 8) & 0xff, mpq & 0xff],
  });

  if (patch) {
    const mt = patch.midiTransform;
    const ch = 0;
    events.push({ tick: 0, bytes: [0xc0 | ch, clamp7(mt.gmProgram)] });
    events.push({ tick: 0, bytes: [0xb0 | ch, 74, clamp7(mt.ccBrightness)] });
    events.push({ tick: 0, bytes: [0xb0 | ch, 71, clamp7(mt.ccResonance)] });
    events.push({ tick: 0, bytes: [0xb0 | ch, 73, clamp7(mt.ccAttack)] });
    events.push({ tick: 0, bytes: [0xb0 | ch, 72, clamp7(mt.ccRelease)] });
    events.push({ tick: 0, bytes: [0xb0 | ch, 91, clamp7(mt.ccReverb)] });
    events.push({ tick: 0, bytes: [0xb0 | ch, 93, clamp7(mt.ccChorus)] });
  }

  const secToTick = (sec: number) => Math.max(0, Math.round((sec * bpm * tpq) / 60));

  notes.forEach((n, idx) => {
    const transpose = patch ? patch.midiTransform.transposeSemitones : 0;
    const velScale = patch ? patch.midiTransform.velocityScale : 1;
    const humanizeSec =
      patch && patch.midiTransform.humanizeMs > 0
        ? (((idx * 37) % 11) - 5) * 0.001 * (patch.midiTransform.humanizeMs / 5)
        : 0;

    const midiNote = Math.max(0, Math.min(127, n.note + transpose));
    const velocity = Math.max(12, Math.min(127, Math.round(n.velocity * velScale)));
    const startTick = secToTick(Math.max(0, n.startSec + humanizeSec));
    const endTick = Math.max(startTick + 24, secToTick(Math.max(0, n.startSec + humanizeSec + n.durationSec)));

    events.push({ tick: startTick, bytes: [0x90, midiNote, velocity] });
    events.push({ tick: endTick, bytes: [0x80, midiNote, 0] });

    if (patch && patch.midiTransform.ghostHarmonySemitones !== 0) {
      const harmonyNote = Math.max(0, Math.min(127, midiNote + patch.midiTransform.ghostHarmonySemitones));
      const harmonyVel = Math.max(12, Math.min(110, Math.round(velocity * 0.58)));
      events.push({ tick: startTick + 10, bytes: [0x90, harmonyNote, harmonyVel] });
      events.push({ tick: endTick, bytes: [0x80, harmonyNote, 0] });
    }
  });

  events.sort((a, b) => a.tick - b.tick);

  const trackData: number[] = [];
  let prevTick = 0;
  for (const ev of events) {
    const delta = Math.max(0, ev.tick - prevTick);
    prevTick = ev.tick;
    writeVarLen(trackData, delta);
    trackData.push(...ev.bytes);
  }
  // End of track
  trackData.push(0x00, 0xff, 0x2f, 0x00);

  const header = [
    0x4d, 0x54, 0x68, 0x64, // MThd
    0x00, 0x00, 0x00, 0x06,
    0x00, 0x00, // Format 0
    0x00, 0x01, // 1 track
    (tpq >> 8) & 0xff, tpq & 0xff,
    0x4d, 0x54, 0x72, 0x6b, // MTrk
    (trackData.length >> 24) & 0xff,
    (trackData.length >> 16) & 0xff,
    (trackData.length >> 8) & 0xff,
    trackData.length & 0xff,
  ];

  return new Uint8Array([...header, ...trackData]);
}

export function exportTransformedMidi(parsed: ParsedMidiFile, patch: SoundDesignPatch): Uint8Array {
  return buildMidiFromNotes(parsed.notes, parsed.bpm, patch);
}

export function createDemoMidiBytes(): Uint8Array {
  const pattern: MidiNoteEvent[] = [];
  const chords = [
    [45, 52, 57, 60, 64, 60, 57, 52], // Am
    [41, 48, 53, 57, 60, 57, 53, 48], // F
    [48, 55, 60, 64, 67, 64, 60, 55], // C
    [43, 50, 55, 59, 62, 59, 55, 50], // G
  ];

  let time = 0.05;
  const step = 0.22;
  chords.forEach((chord) => {
    chord.forEach((note, i) => {
      pattern.push({
        note,
        velocity: i === 0 ? 96 : 76 + (i % 3) * 6,
        startSec: time,
        durationSec: i === 0 ? 1.55 : 0.68,
        channel: 0,
        trackIndex: 0,
      });
      time += step;
    });
  });

  return buildMidiFromNotes(pattern, 104, null);
}

function readStr(bytes: Uint8Array, start: number, len: number): string {
  let out = "";
  for (let i = 0; i < len && start + i < bytes.length; i++) {
    out += String.fromCharCode(bytes[start + i]);
  }
  return out;
}

function readVarLen(bytes: Uint8Array, start: number): { value: number; nextPos: number } {
  let value = 0;
  let pos = start;
  for (let i = 0; i < 4 && pos < bytes.length; i++) {
    const b = bytes[pos++];
    value = (value << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) break;
  }
  return { value, nextPos: pos };
}

function writeVarLen(out: number[], value: number) {
  let buffer = value & 0x7f;
  let v = value >> 7;
  while (v > 0) {
    buffer <<= 8;
    buffer |= (v & 0x7f) | 0x80;
    v >>= 7;
  }
  while (true) {
    out.push(buffer & 0xff);
    if (buffer & 0x80) buffer >>= 8;
    else break;
  }
}

function clamp7(val: number): number {
  return Math.max(0, Math.min(127, Math.round(val)));
}
