import { SoundFontPatch } from "../types/audio";
import { float32ToWavBytes, midiNoteToName } from "./wavUtils";

// SoundFont 2.04 Binary RIFF Generator
export function generateSf2Blob(bankName: string, patches: SoundFontPatch[]): Blob {
  if (patches.length === 0) {
    throw new Error("Añade al menos un sonido al banco antes de exportar.");
  }

  // 1. Gather all samples & build smpl PCM data + shdr descriptors
  const sampleChunks: Int16Array[] = [];
  const shdrEntries: Array<{
    name: string;
    start: number;
    end: number;
    loopStart: number;
    loopEnd: number;
    sampleRate: number;
    pitch: number;
  }> = [];

  let frameCursor = 0;
  const zoneToSampleIdx = new Map<string, number>();

  patches.forEach((patch, pIdx) => {
    patch.zones.forEach((zone, zIdx) => {
      const len = zone.pcmFloat32.length;
      const paddedLen = len + 46; // SF2 §7.1 requires 46 zero samples after each sample
      const int16 = new Int16Array(paddedLen);
      for (let i = 0; i < len; i++) {
        const clamped = Math.max(-1, Math.min(1, zone.pcmFloat32[i]));
        int16[i] = Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff);
      }

      const start = frameCursor;
      const end = start + len;
      const loopStart = start + Math.max(0, Math.min(len - 32, zone.loopStart));
      const loopEnd = start + Math.max(zone.loopStart + 16, Math.min(len - 8, zone.loopEnd));

      const sampleIdx = shdrEntries.length;
      zoneToSampleIdx.set(`${pIdx}:${zIdx}`, sampleIdx);

      const safeBase = sanitizeAscii(patch.name, 14);
      shdrEntries.push({
        name: `${safeBase}_${midiNoteToName(zone.rootNote)}`.slice(0, 20),
        start,
        end,
        loopStart,
        loopEnd,
        sampleRate: zone.sampleRate,
        pitch: Math.max(0, Math.min(127, zone.rootNote)),
      });

      sampleChunks.push(int16);
      frameCursor += paddedLen;
    });
  });

  // Build smpl subchunk payload
  const smplByteLength = frameCursor * 2;
  const smplBytes = new Uint8Array(smplByteLength);
  let smplOffset = 0;
  for (const chunk of sampleChunks) {
    smplBytes.set(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength), smplOffset);
    smplOffset += chunk.byteLength;
  }

  // 2. Build pdta tables
  const phdrRecords: Uint8Array[] = [];
  const pbagRecords: Array<{ genNdx: number; modNdx: number }> = [];
  const pgenRecords: Array<{ oper: number; amount: number }> = [];

  const instRecords: Array<{ name: string; bagNdx: number }> = [];
  const ibagRecords: Array<{ genNdx: number; modNdx: number }> = [];
  const igenRecords: Array<{ oper: number; amount: number }> = [];

  patches.forEach((patch, pIdx) => {
    const presetName = sanitizeAscii(patch.name, 20);
    const presetBagStart = pbagRecords.length;

    phdrRecords.push(
      makePhdrRecord(presetName, patch.program & 0x7f, patch.bank & 0x7f, presetBagStart)
    );

    // Preset bag pointing to instrument
    pbagRecords.push({ genNdx: pgenRecords.length, modNdx: 0 });
    pgenRecords.push({ oper: 41, amount: pIdx }); // instrument generator (#41)

    // Instrument header
    const instBagStart = ibagRecords.length;
    instRecords.push({ name: presetName, bagNdx: instBagStart });

    patch.zones.forEach((zone, zIdx) => {
      ibagRecords.push({ genNdx: igenRecords.length, modNdx: 0 });
      const sampleIdx = zoneToSampleIdx.get(`${pIdx}:${zIdx}`) ?? 0;

      // SF2 Generator IDs:
      // 43 keyRange (lo | hi<<8) — must be first
      igenRecords.push({
        oper: 43,
        amount: (clampByte(zone.loKey) & 0xff) | ((clampByte(zone.hiKey) & 0xff) << 8),
      });
      // 44 velRange
      igenRecords.push({ oper: 44, amount: 0 | (127 << 8) });
      // 8 initialFilterFc (cents relative to 8.176 Hz, 1500..13500)
      const fcCents = Math.round(
        Math.max(1500, Math.min(13500, 1200 * Math.log2(Math.max(20, patch.filterCutoffHz) / 8.176)))
      );
      igenRecords.push({ oper: 8, amount: fcCents });
      // 9 initialFilterQ (centibels)
      const qCb = Math.round(Math.max(0, Math.min(960, 20 * Math.log10(Math.max(0.7, patch.filterResonanceQ)) * 10)));
      igenRecords.push({ oper: 9, amount: qCb });
      // 34 attackVolEnv (timecents)
      const attTc = Math.round(
        Math.max(-12000, Math.min(5000, 1200 * Math.log2(Math.max(0.001, patch.attackSec))))
      );
      igenRecords.push({ oper: 34, amount: attTc & 0xffff });
      // 38 releaseVolEnv (timecents)
      const relTc = Math.round(
        Math.max(-12000, Math.min(5000, 1200 * Math.log2(Math.max(0.01, patch.releaseSec))))
      );
      igenRecords.push({ oper: 38, amount: relTc & 0xffff });
      // 54 sampleModes (1 = loop continuously, 0 = no loop)
      igenRecords.push({ oper: 54, amount: patch.loopEnabled ? 1 : 0 });
      // 58 overridingRootKey
      igenRecords.push({ oper: 58, amount: clampByte(zone.rootNote) });
      // 53 sampleID — must be last!
      igenRecords.push({ oper: 53, amount: sampleIdx });
    });
  });

  // Terminal records
  phdrRecords.push(makePhdrRecord("EOP", 255, 255, pbagRecords.length));
  pbagRecords.push({ genNdx: pgenRecords.length, modNdx: 0 });
  pgenRecords.push({ oper: 0, amount: 0 });

  instRecords.push({ name: "EOI", bagNdx: ibagRecords.length });
  ibagRecords.push({ genNdx: igenRecords.length, modNdx: 0 });
  igenRecords.push({ oper: 0, amount: 0 });

  const phdrBytes = concatBytes(phdrRecords);
  const pbagBytes = serializeBags(pbagRecords);
  const pmodBytes = new Uint8Array(10); // terminal modulator
  const pgenBytes = serializeGens(pgenRecords);
  const instBytes = serializeInsts(instRecords);
  const ibagBytes = serializeBags(ibagRecords);
  const imodBytes = new Uint8Array(10); // terminal modulator
  const igenBytes = serializeGens(igenRecords);
  const shdrBytes = serializeShdrs(shdrEntries);

  // Assemble INFO LIST
  const ifilBytes = new Uint8Array([2, 0, 4, 0]); // v2.04
  const isngBytes = asciiEvenBytes("EMU8000");
  const inamBytes = asciiEvenBytes(sanitizeAscii(bankName || "Sound Factory Bank", 64));
  const isftBytes = asciiEvenBytes("Sound Factory");

  const infoList = makeListChunk("INFO", [
    makeSubChunk("ifil", ifilBytes),
    makeSubChunk("isng", isngBytes),
    makeSubChunk("INAM", inamBytes),
    makeSubChunk("ISFT", isftBytes),
  ]);

  const sdtaList = makeListChunk("sdta", [makeSubChunk("smpl", smplBytes)]);

  const pdtaList = makeListChunk("pdta", [
    makeSubChunk("phdr", phdrBytes),
    makeSubChunk("pbag", pbagBytes),
    makeSubChunk("pmod", pmodBytes),
    makeSubChunk("pgen", pgenBytes),
    makeSubChunk("inst", instBytes),
    makeSubChunk("ibag", ibagBytes),
    makeSubChunk("imod", imodBytes),
    makeSubChunk("igen", igenBytes),
    makeSubChunk("shdr", shdrBytes),
  ]);

  const body = concatBytes([infoList, sdtaList, pdtaList]);
  const riff = new Uint8Array(12 + body.length);
  const riffView = new DataView(riff.buffer);
  writeAsciiAt(riff, 0, "RIFF");
  riffView.setUint32(4, 4 + body.length, true);
  writeAsciiAt(riff, 8, "sfbk");
  riff.set(body, 12);

  return new Blob([riff], { type: "application/octet-stream" });
}

// SFZ Text Definition Generator
export function generateSfzText(bankName: string, patches: SoundFontPatch[]): string {
  const lines: string[] = [
    `// SoundFont SFZ generado por Sound Factory`,
    `// Banco: ${bankName}`,
    ``,
    `<control>`,
    `default_path=samples/`,
    ``,
  ];

  patches.forEach((patch, pIdx) => {
    const safePatch = sanitizeSlug(patch.name) || `instrument_${pIdx + 1}`;
    lines.push(`<group> // ${patch.name} (${patch.category})`);
    lines.push(`ampeg_attack=${patch.attackSec.toFixed(4)}`);
    lines.push(`ampeg_release=${patch.releaseSec.toFixed(4)}`);
    lines.push(`cutoff=${Math.round(patch.filterCutoffHz)}`);
    lines.push(`resonance=${Math.max(0, (patch.filterResonanceQ - 0.7) * 2).toFixed(2)}`);
    if (patch.loopEnabled) {
      lines.push(`loop_mode=loop_continuous`);
    } else {
      lines.push(`loop_mode=no_loop`);
    }

    patch.zones.forEach((zone) => {
      const sampleFile = `${safePatch}_${midiNoteToName(zone.rootNote).replace("#", "s")}.wav`;
      lines.push(
        `<region> sample=${sampleFile} lokey=${zone.loKey} hikey=${zone.hiKey} pitch_keycenter=${zone.rootNote} loop_start=${zone.loopStart} loop_end=${zone.loopEnd}`
      );
    });
    lines.push("");
  });

  return lines.join("\n");
}

// Spec-compliant uncompressed ZIP packager containing .sfz + samples/*.wav
export function generateSfzZipBlob(bankName: string, patches: SoundFontPatch[]): Blob {
  if (patches.length === 0) {
    throw new Error("Añade al menos un sonido al banco antes de exportar.");
  }

  const slugBank = sanitizeSlug(bankName) || "sound_factory_bank";
  const sfzContent = new TextEncoder().encode(generateSfzText(bankName, patches));

  const entries: Array<{ name: string; data: Uint8Array }> = [
    { name: `${slugBank}.sfz`, data: sfzContent },
  ];

  patches.forEach((patch, pIdx) => {
    const safePatch = sanitizeSlug(patch.name) || `instrument_${pIdx + 1}`;
    patch.zones.forEach((zone) => {
      const sampleFile = `samples/${safePatch}_${midiNoteToName(zone.rootNote).replace("#", "s")}.wav`;
      entries.push({
        name: sampleFile,
        data: float32ToWavBytes(zone.pcmFloat32, zone.sampleRate),
      });
    });
  });

  return buildZipBlob(entries);
}

function buildZipBlob(files: Array<{ name: string; data: Uint8Array }>): Blob {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = new TextEncoder().encode(file.name);
    const crc = crc32(file.data);
    const size = file.data.length;

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, 0, true); // store
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, file.data);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    centralParts.push(central);
    offset += localHeader.length + size;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const combined = concatBytes([...localParts, ...centralParts, eocd]);
  return new Blob([combined], { type: "application/zip" });
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePhdrRecord(name: string, preset: number, bank: number, bagNdx: number): Uint8Array {
  const rec = new Uint8Array(38);
  writeFixedString(rec, 0, name, 20);
  const view = new DataView(rec.buffer);
  view.setUint16(20, preset, true);
  view.setUint16(22, bank, true);
  view.setUint16(24, bagNdx, true);
  view.setUint32(26, 0, true);
  view.setUint32(30, 0, true);
  view.setUint32(34, 0, true);
  return rec;
}

function serializeBags(bags: Array<{ genNdx: number; modNdx: number }>): Uint8Array {
  const out = new Uint8Array(bags.length * 4);
  const view = new DataView(out.buffer);
  bags.forEach((b, i) => {
    view.setUint16(i * 4, b.genNdx, true);
    view.setUint16(i * 4 + 2, b.modNdx, true);
  });
  return out;
}

function serializeGens(gens: Array<{ oper: number; amount: number }>): Uint8Array {
  const out = new Uint8Array(gens.length * 4);
  const view = new DataView(out.buffer);
  gens.forEach((g, i) => {
    view.setUint16(i * 4, g.oper, true);
    view.setUint16(i * 4 + 2, g.amount & 0xffff, true);
  });
  return out;
}

function serializeInsts(insts: Array<{ name: string; bagNdx: number }>): Uint8Array {
  const out = new Uint8Array(insts.length * 22);
  const view = new DataView(out.buffer);
  insts.forEach((inst, i) => {
    const base = i * 22;
    writeFixedString(out, base, inst.name, 20);
    view.setUint16(base + 20, inst.bagNdx, true);
  });
  return out;
}

function serializeShdrs(
  shdrs: Array<{
    name: string;
    start: number;
    end: number;
    loopStart: number;
    loopEnd: number;
    sampleRate: number;
    pitch: number;
  }>
): Uint8Array {
  const out = new Uint8Array((shdrs.length + 1) * 46);
  const view = new DataView(out.buffer);
  shdrs.forEach((s, i) => {
    const base = i * 46;
    writeFixedString(out, base, s.name, 20);
    view.setUint32(base + 20, s.start, true);
    view.setUint32(base + 24, s.end, true);
    view.setUint32(base + 28, s.loopStart, true);
    view.setUint32(base + 32, s.loopEnd, true);
    view.setUint32(base + 36, s.sampleRate, true);
    out[base + 40] = s.pitch;
    out[base + 41] = 0; // chPitchCorrection
    view.setUint16(base + 42, 0, true); // wSampleLink
    view.setUint16(base + 44, 1, true); // monoSample
  });
  writeFixedString(out, shdrs.length * 46, "EOS", 20);
  return out;
}

function makeSubChunk(id: string, payload: Uint8Array): Uint8Array {
  const pad = payload.length % 2 === 1 ? 1 : 0;
  const out = new Uint8Array(8 + payload.length + pad);
  writeAsciiAt(out, 0, id);
  new DataView(out.buffer).setUint32(4, payload.length, true);
  out.set(payload, 8);
  return out;
}

function makeListChunk(listType: string, subChunks: Uint8Array[]): Uint8Array {
  const body = concatBytes(subChunks);
  const out = new Uint8Array(12 + body.length);
  writeAsciiAt(out, 0, "LIST");
  new DataView(out.buffer).setUint32(4, 4 + body.length, true);
  writeAsciiAt(out, 8, listType);
  out.set(body, 12);
  return out;
}

function concatBytes(chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(new ArrayBuffer(total));
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

function asciiEvenBytes(str: string): Uint8Array {
  const raw = str + "\0";
  const len = raw.length % 2 === 0 ? raw.length : raw.length + 1;
  const out = new Uint8Array(len);
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw.charCodeAt(i) & 0x7f;
  }
  return out;
}

function writeAsciiAt(target: Uint8Array, offset: number, str: string) {
  for (let i = 0; i < str.length; i++) {
    target[offset + i] = str.charCodeAt(i) & 0xff;
  }
}

function writeFixedString(target: Uint8Array, offset: number, str: string, maxLen: number) {
  for (let i = 0; i < maxLen; i++) {
    target[offset + i] = i < str.length ? str.charCodeAt(i) & 0x7f : 0;
  }
}

function sanitizeAscii(str: string, maxLen: number): string {
  return str
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, "")
    .trim()
    .slice(0, maxLen) || "Instrument";
}

function sanitizeSlug(str: string): string {
  return sanitizeAscii(str, 32)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(127, Math.round(n)));
}
