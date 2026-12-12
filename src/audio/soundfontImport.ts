import { SoundDesignPatch, SoundFontPatch, SoundFontSampleZone } from "../types/audio";
import { DEFAULT_DSP_CHAIN, DEFAULT_SYNTH_CORE } from "./dspEngine";
import { extractCleanSampleRegion } from "./wavUtils";

export interface ImportedSoundFontResult {
  bankName: string;
  patches: SoundFontPatch[];
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = "";
  const end = Math.min(bytes.length, offset + length);
  for (let i = offset; i < end; i++) {
    const ch = bytes[i];
    if (ch === 0) break;
    if (ch >= 32 && ch <= 126) {
      out += String.fromCharCode(ch);
    }
  }
  return out.trim();
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return (min + max) * 0.5;
  return Math.max(min, Math.min(max, v));
}

function signed16(val: number): number {
  return val >= 0x8000 ? val - 0x10000 : val;
}

function timecentsToSec(tc: number, fallback: number): number {
  const s = signed16(tc);
  if (s <= -12000) return 0.002;
  const sec = Math.pow(2, s / 1200);
  return clamp(sec, 0.002, 5.0) || fallback;
}

function filterCentsToHz(cents: number, fallback: number): number {
  const s = signed16(cents);
  const hz = 8.176 * Math.pow(2, s / 1200);
  return clamp(hz, 180, 16500) || fallback;
}

function buildSourcePatchForImported(
  name: string,
  program: number,
  attackSec: number,
  releaseSec: number,
  filterCutoffHz: number,
  filterResonanceQ: number,
  zones: SoundFontSampleZone[]
): {
  sourcePatch: SoundDesignPatch;
  sourceReferenceSample?: {
    fileName: string;
    sampleRate: number;
    rootMidiNote: number;
    pcmFloat32: Float32Array;
  };
} {
  const loKey = zones.length > 0 ? Math.min(...zones.map((z) => z.loKey)) : 24;
  const hiKey = zones.length > 0 ? Math.max(...zones.map((z) => z.hiKey)) : 96;
  const roots = zones.map((z) => z.rootNote).slice(0, 6);
  const midZone = zones[Math.floor(zones.length / 2)] ?? zones[0];

  const sourcePatch: SoundDesignPatch = {
    patchName: name,
    sonicSummary: `Instrumento importado desde SoundFont (${zones.length} ${zones.length === 1 ? "zona" : "zonas"}). Puedes modificar su filtro, saturación, efectos o nombre y volver a exportarlo.`,
    category: "SoundFont Importado",
    synthCore: {
      ...DEFAULT_SYNTH_CORE,
      attackSec,
      releaseSec,
    },
    dspChain: {
      ...DEFAULT_DSP_CHAIN,
      filterCutoffHz: clamp(filterCutoffHz, 180, 16500),
      filterResonanceQ: clamp(filterResonanceQ, 0.5, 12),
      reverbMix: 0,
      chorusMix: 0,
      delayMix: 0,
      tremoloDepth: 0,
      saturationDrive: 0,
      saturationType: "clean",
    },
    midiTransform: {
      gmProgram: program & 0x7f,
      gmProgramLabel: name,
      transposeSemitones: 0,
      velocityScale: 1,
      humanizeMs: 8,
      ccBrightness: Math.round(clamp((filterCutoffHz / 14000) * 127, 16, 127)),
      ccResonance: Math.round(clamp((filterResonanceQ / 12) * 127, 16, 127)),
      ccAttack: Math.round(clamp(attackSec * 200, 4, 127)),
      ccRelease: Math.round(clamp(releaseSec * 50, 8, 127)),
      ccReverb: 20,
      ccChorus: 0,
      ghostHarmonySemitones: 0,
    },
    sf2Meta: {
      keyRangeLow: loKey,
      keyRangeHigh: hiKey,
      suggestedRootNotes: roots.length > 0 ? roots : [60],
      loopEnabled: zones.some((z) => z.loopEnd > z.loopStart + 32),
    },
  };

  const sourceReferenceSample =
    midZone && midZone.pcmFloat32.length > 0
      ? {
          fileName: `${name}.wav`,
          sampleRate: midZone.sampleRate,
          rootMidiNote: midZone.rootNote,
          pcmFloat32: new Float32Array(midZone.pcmFloat32),
        }
      : undefined;

  return { sourcePatch, sourceReferenceSample };
}

export function parseSf2Bytes(bytes: Uint8Array, fileName: string): ImportedSoundFontResult {
  if (bytes.length < 32) {
    throw new Error("El archivo .sf2 está vacío o dañado.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (readAscii(bytes, 0, 4) !== "RIFF" || readAscii(bytes, 8, 4) !== "sfbk") {
    throw new Error("El archivo no tiene una cabecera RIFF/sfbk válida de SoundFont 2.");
  }

  let bankName = fileName.replace(/\.[^/.]+$/, "");
  let smplOffset = -1;
  let smplLength = 0;

  const pdtaChunks: Record<string, { offset: number; length: number }> = {};

  const parseSubChunks = (start: number, end: number, onChunk: (id: string, offset: number, len: number) => void) => {
    let cursor = start;
    while (cursor + 8 <= end) {
      const id = readAscii(bytes, cursor, 4);
      const len = view.getUint32(cursor + 4, true);
      const payloadStart = cursor + 8;
      if (payloadStart + len > end) break;
      onChunk(id, payloadStart, len);
      cursor = payloadStart + len + (len % 2 === 1 ? 1 : 0);
    }
  };

  parseSubChunks(12, bytes.length, (id, offset, len) => {
    if (id !== "LIST" || len < 4) return;
    const listType = readAscii(bytes, offset, 4);
    if (listType === "INFO") {
      parseSubChunks(offset + 4, offset + len, (subId, sOff, sLen) => {
        if (subId === "INAM") {
          const parsedName = readAscii(bytes, sOff, sLen);
          if (parsedName) bankName = parsedName;
        }
      });
    } else if (listType === "sdta") {
      parseSubChunks(offset + 4, offset + len, (subId, sOff, sLen) => {
        if (subId === "smpl") {
          smplOffset = sOff;
          smplLength = sLen;
        }
      });
    } else if (listType === "pdta") {
      parseSubChunks(offset + 4, offset + len, (subId, sOff, sLen) => {
        pdtaChunks[subId] = { offset: sOff, length: sLen };
      });
    }
  });

  if (smplOffset < 0 || smplLength < 4) {
    throw new Error("El archivo .sf2 no contiene muestras de audio (smpl).");
  }
  const required = ["phdr", "pbag", "pgen", "inst", "ibag", "igen", "shdr"];
  for (const key of required) {
    if (!pdtaChunks[key]) {
      throw new Error(`El archivo .sf2 no contiene la tabla requerida "${key}".`);
    }
  }

  // Read phdr (38 bytes)
  const phdrInfo = pdtaChunks.phdr;
  const phdrCount = Math.floor(phdrInfo.length / 38);
  const phdrs: Array<{ name: string; preset: number; bank: number; bagNdx: number }> = [];
  for (let i = 0; i < phdrCount; i++) {
    const base = phdrInfo.offset + i * 38;
    phdrs.push({
      name: readAscii(bytes, base, 20) || `Preset_${i + 1}`,
      preset: view.getUint16(base + 20, true),
      bank: view.getUint16(base + 22, true),
      bagNdx: view.getUint16(base + 24, true),
    });
  }

  // Read pbag (4 bytes)
  const pbagInfo = pdtaChunks.pbag;
  const pbags: Array<{ genNdx: number }> = [];
  for (let i = 0; i < Math.floor(pbagInfo.length / 4); i++) {
    pbags.push({ genNdx: view.getUint16(pbagInfo.offset + i * 4, true) });
  }

  // Read pgen (4 bytes)
  const pgenInfo = pdtaChunks.pgen;
  const pgens: Array<{ oper: number; amount: number }> = [];
  for (let i = 0; i < Math.floor(pgenInfo.length / 4); i++) {
    pgens.push({
      oper: view.getUint16(pgenInfo.offset + i * 4, true),
      amount: view.getUint16(pgenInfo.offset + i * 4 + 2, true),
    });
  }

  // Read inst (22 bytes)
  const instInfo = pdtaChunks.inst;
  const insts: Array<{ name: string; bagNdx: number }> = [];
  for (let i = 0; i < Math.floor(instInfo.length / 22); i++) {
    const base = instInfo.offset + i * 22;
    insts.push({
      name: readAscii(bytes, base, 20) || `Inst_${i + 1}`,
      bagNdx: view.getUint16(base + 20, true),
    });
  }

  // Read ibag (4 bytes)
  const ibagInfo = pdtaChunks.ibag;
  const ibags: Array<{ genNdx: number }> = [];
  for (let i = 0; i < Math.floor(ibagInfo.length / 4); i++) {
    ibags.push({ genNdx: view.getUint16(ibagInfo.offset + i * 4, true) });
  }

  // Read igen (4 bytes)
  const igenInfo = pdtaChunks.igen;
  const igens: Array<{ oper: number; amount: number }> = [];
  for (let i = 0; i < Math.floor(igenInfo.length / 4); i++) {
    igens.push({
      oper: view.getUint16(igenInfo.offset + i * 4, true),
      amount: view.getUint16(igenInfo.offset + i * 4 + 2, true),
    });
  }

  // Read shdr (46 bytes)
  const shdrInfo = pdtaChunks.shdr;
  const shdrs: Array<{
    name: string;
    start: number;
    end: number;
    loopStart: number;
    loopEnd: number;
    sampleRate: number;
    pitch: number;
    sampleType: number;
  }> = [];
  for (let i = 0; i < Math.floor(shdrInfo.length / 46); i++) {
    const base = shdrInfo.offset + i * 46;
    shdrs.push({
      name: readAscii(bytes, base, 20) || `Sample_${i}`,
      start: view.getUint32(base + 20, true),
      end: view.getUint32(base + 24, true),
      loopStart: view.getUint32(base + 28, true),
      loopEnd: view.getUint32(base + 32, true),
      sampleRate: view.getUint32(base + 36, true) || 44100,
      pitch: bytes[base + 40],
      sampleType: view.getUint16(base + 44, true),
    });
  }

  const totalSmplSamples = Math.floor(smplLength / 2);
  const patches: SoundFontPatch[] = [];
  const maxPresets = Math.min(48, Math.max(0, phdrs.length - 1));

  for (let pIdx = 0; pIdx < maxPresets; pIdx++) {
    const phdr = phdrs[pIdx];
    const nextPhdr = phdrs[pIdx + 1];
    if (!phdr || phdr.name === "EOP") break;

    const pBagStart = phdr.bagNdx;
    const pBagEnd = nextPhdr ? Math.min(pbags.length - 1, nextPhdr.bagNdx) : pbags.length - 1;

    const zones: SoundFontSampleZone[] = [];
    let presetCutoff = 12000;
    let presetQ = 1.0;
    let presetAttack = 0.01;
    let presetRelease = 0.45;
    let presetLoop = false;

    for (let pb = pBagStart; pb < pBagEnd; pb++) {
      const gStart = pbags[pb]?.genNdx ?? 0;
      const gEnd = pbags[pb + 1]?.genNdx ?? pgens.length;
      let instIndex: number | null = null;
      let pKeyLo = 0;
      let pKeyHi = 127;

      for (let g = gStart; g < gEnd; g++) {
        const gen = pgens[g];
        if (!gen) continue;
        if (gen.oper === 41) instIndex = gen.amount;
        else if (gen.oper === 43) {
          pKeyLo = gen.amount & 0xff;
          pKeyHi = (gen.amount >> 8) & 0xff;
        }
      }

      if (instIndex === null || !insts[instIndex] || instIndex >= insts.length - 1) {
        continue;
      }

      const inst = insts[instIndex];
      const nextInst = insts[instIndex + 1];
      const iBagStart = inst.bagNdx;
      const iBagEnd = nextInst ? Math.min(ibags.length - 1, nextInst.bagNdx) : ibags.length - 1;

      let globalCutoff = 12000;
      let globalQ = 1.0;
      let globalAttack: number = 0.01;
      let globalRelease: number = 0.45;
      let globalLoop: boolean = false;

      for (let ib = iBagStart; ib < iBagEnd; ib++) {
        const igStart = ibags[ib]?.genNdx ?? 0;
        const igEnd = ibags[ib + 1]?.genNdx ?? igens.length;

        let loKey: number = pKeyLo;
        let hiKey: number = pKeyHi;
        let cutoff: number = globalCutoff;
        let resQ: number = globalQ;
        let attack: number = globalAttack;
        let release: number = globalRelease;
        let loopFlag: boolean = globalLoop;
        let rootOverride: number | null = null;
        let sampleId: number | null = null;

        for (let g = igStart; g < igEnd; g++) {
          const gen = igens[g];
          if (!gen) continue;
          switch (gen.oper) {
            case 8:
              cutoff = filterCentsToHz(gen.amount, cutoff);
              break;
            case 9:
              resQ = clamp(Math.pow(10, signed16(gen.amount) / 200), 0.5, 12);
              break;
            case 34:
              attack = timecentsToSec(gen.amount, attack);
              break;
            case 38:
              release = timecentsToSec(gen.amount, release);
              break;
            case 43:
              loKey = Math.max(pKeyLo, gen.amount & 0xff);
              hiKey = Math.min(pKeyHi, (gen.amount >> 8) & 0xff);
              break;
            case 54:
              loopFlag = (gen.amount & 1) === 1;
              break;
            case 58:
              rootOverride = gen.amount & 0x7f;
              break;
            case 53:
              sampleId = gen.amount;
              break;
          }
        }

        // Global zone (no sampleID in first bag)
        if (sampleId === null) {
          if (ib === iBagStart) {
            globalCutoff = cutoff;
            globalQ = resQ;
            globalAttack = attack;
            globalRelease = release;
            globalLoop = loopFlag;
          }
          continue;
        }

        const shdr = shdrs[sampleId];
        if (!shdr || shdr.name === "EOS") continue;
        // Skip right-channel stereo duplicates to avoid double zones per key
        if (shdr.sampleType === 2) continue;

        const sStart = Math.max(0, Math.min(totalSmplSamples, shdr.start));
        const maxLen = Math.min(totalSmplSamples - sStart, Math.floor(shdr.sampleRate * 5));
        const rawLen = Math.max(0, shdr.end - sStart);
        const copyLen = Math.min(rawLen, maxLen);
        if (copyLen < 64) continue;

        const pcm = new Float32Array(copyLen);
        for (let s = 0; s < copyLen; s++) {
          const bytePos = smplOffset + (sStart + s) * 2;
          pcm[s] = view.getInt16(bytePos, true) / 32768;
        }

        const relLoopStart = Math.max(0, Math.min(copyLen - 32, shdr.loopStart - sStart));
        const relLoopEnd = Math.max(
          relLoopStart + 16,
          Math.min(copyLen - 4, shdr.loopEnd - sStart)
        );
        const rootNote = clamp(
          rootOverride !== null ? rootOverride : shdr.pitch <= 127 ? shdr.pitch : 60,
          12,
          115
        );

        zones.push({
          id: `imp_z_${pIdx}_${zones.length}_${Date.now()}`,
          rootNote: Math.round(rootNote),
          loKey: Math.min(loKey, hiKey),
          hiKey: Math.max(loKey, hiKey),
          sampleRate: clamp(shdr.sampleRate, 8000, 96000),
          pcmFloat32: pcm,
          loopStart: relLoopStart,
          loopEnd: relLoopEnd,
        });

        presetCutoff = cutoff;
        presetQ = resQ;
        presetAttack = attack;
        presetRelease = release;
        presetLoop = presetLoop || loopFlag;

        if (zones.length >= 16) break;
      }
      if (zones.length >= 16) break;
    }

    if (zones.length === 0) continue;

    const { sourcePatch, sourceReferenceSample } = buildSourcePatchForImported(
      phdr.name,
      phdr.preset,
      presetAttack,
      presetRelease,
      presetCutoff,
      presetQ,
      zones
    );

    patches.push({
      id: `sf_imp_${Date.now()}_${pIdx}`,
      name: phdr.name.slice(0, 40),
      category: "SoundFont Importado",
      bank: phdr.bank,
      program: phdr.preset,
      createdAt: Date.now(),
      prompt: `Importado de ${fileName}`,
      attackSec: presetAttack,
      releaseSec: presetRelease,
      filterCutoffHz: presetCutoff,
      filterResonanceQ: presetQ,
      loopEnabled: presetLoop,
      zones,
      sourcePatch,
      sourceReferenceSample,
      isCustom: true,
    });
  }

  if (patches.length === 0) {
    throw new Error("No se encontraron instrumentos válidos dentro del archivo .sf2.");
  }

  return { bankName, patches };
}

interface ZipEntry {
  name: string;
  compression: number;
  data: Uint8Array;
}

async function unzipEntries(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Locate End of Central Directory (0x06054b50)
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("El archivo .zip no tiene una estructura ZIP válida.");
  }

  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const entries: ZipEntry[] = [];

  let cursor = cdOffset;
  for (let i = 0; i < totalEntries && cursor + 46 <= bytes.length; i++) {
    if (view.getUint32(cursor, true) !== 0x02014b50) break;
    const compression = view.getUint16(cursor + 10, true);
    const compSize = view.getUint32(cursor + 20, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const name = new TextDecoder().decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    cursor += 46 + nameLen + extraLen + commentLen;

    if (localHeaderOffset + 30 > bytes.length) continue;
    const lhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    if (dataStart + compSize > bytes.length) continue;

    entries.push({
      name,
      compression,
      data: bytes.subarray(dataStart, dataStart + compSize),
    });
  }

  const result = new Map<string, Uint8Array>();
  for (const entry of entries) {
    if (entry.name.endsWith("/")) continue;
    if (entry.compression === 0) {
      result.set(entry.name.replace(/\\/g, "/"), entry.data);
    } else if (entry.compression === 8 && typeof DecompressionStream !== "undefined") {
      const ds = new DecompressionStream("deflate-raw");
      const stream = new Blob([entry.data.slice().buffer]).stream().pipeThrough(ds);
      const decompressed = new Uint8Array(await new Response(stream).arrayBuffer());
      result.set(entry.name.replace(/\\/g, "/"), decompressed);
    }
  }
  return result;
}

export async function parseSfzOrZipFile(
  file: File,
  audioCtx: AudioContext
): Promise<ImportedSoundFontResult> {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  const bytes = new Uint8Array(await file.arrayBuffer());

  if (ext === "sf2") {
    return parseSf2Bytes(bytes, file.name);
  }

  if (ext === "zip") {
    const files = await unzipEntries(bytes);
    let sfzKey: string | null = null;
    for (const k of files.keys()) {
      if (k.toLowerCase().endsWith(".sfz")) {
        sfzKey = k;
        break;
      }
    }
    if (!sfzKey) {
      throw new Error("El paquete .zip no contiene ningún archivo .sfz.");
    }
    const sfzText = new TextDecoder().decode(files.get(sfzKey)!);
    const baseDir = sfzKey.includes("/") ? sfzKey.slice(0, sfzKey.lastIndexOf("/") + 1) : "";
    return await parseSfzWithSamples(
      sfzText,
      file.name.replace(/\.zip$/i, ""),
      files,
      baseDir,
      audioCtx
    );
  }

  if (ext === "sfz") {
    const sfzText = new TextDecoder().decode(bytes);
    return await parseSfzWithSamples(
      sfzText,
      file.name.replace(/\.sfz$/i, ""),
      new Map(),
      "",
      audioCtx
    );
  }

  throw new Error("Formato no compatible. Sube un archivo SoundFont .sf2 o un paquete .sfz (.zip).");
}

async function parseSfzWithSamples(
  sfzText: string,
  bankName: string,
  files: Map<string, Uint8Array>,
  baseDir: string,
  audioCtx: AudioContext
): Promise<ImportedSoundFontResult> {
  const lines = sfzText.split(/\r?\n/);
  let defaultPath = "";
  let currentGroupName = bankName;
  let groupAttack = 0.01;
  let groupRelease = 0.45;
  let groupCutoff = 12000;
  let groupQ = 1.0;
  let groupLoop = false;

  interface RawRegion {
    groupName: string;
    samplePath: string;
    loKey: number;
    hiKey: number;
    rootNote: number;
    loopStart: number;
    loopEnd: number;
    attackSec: number;
    releaseSec: number;
    cutoffHz: number;
    resQ: number;
    loopEnabled: boolean;
  }

  const regions: RawRegion[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith("<group>")) {
      const commentIdx = trimmed.indexOf("//");
      if (commentIdx !== -1) {
        const comment = trimmed.slice(commentIdx + 2).trim();
        currentGroupName = comment.replace(/\([^)]*\)\s*$/, "").trim() || bankName;
      }
      continue;
    }

    const clean = trimmed.replace(/\/\/.*$/, "").trim();
    if (!clean) continue;

    const dpMatch = clean.match(/default_path=([^\s]+)/i);
    if (dpMatch) {
      defaultPath = dpMatch[1].replace(/\\/g, "/");
      continue;
    }

    const attMatch = clean.match(/ampeg_attack=([\d.]+)/i);
    if (attMatch && !clean.includes("<region>")) groupAttack = clamp(parseFloat(attMatch[1]), 0.002, 4);
    const relMatch = clean.match(/ampeg_release=([\d.]+)/i);
    if (relMatch && !clean.includes("<region>")) groupRelease = clamp(parseFloat(relMatch[1]), 0.01, 5);
    const cutMatch = clean.match(/cutoff=([\d.]+)/i);
    if (cutMatch && !clean.includes("<region>")) groupCutoff = clamp(parseFloat(cutMatch[1]), 180, 16500);
    const resMatch = clean.match(/resonance=([\d.]+)/i);
    if (resMatch && !clean.includes("<region>")) groupQ = clamp(0.7 + parseFloat(resMatch[1]) * 0.5, 0.5, 12);
    if (clean.includes("loop_mode=loop_continuous")) groupLoop = true;
    if (clean.includes("loop_mode=no_loop")) groupLoop = false;

    if (clean.includes("<region>")) {
      const sampleMatch = clean.match(/sample=([^\n]+?)(?=\s+[a-z_]+=|$)/i);
      if (!sampleMatch) continue;
      const samplePath = sampleMatch[1].trim().replace(/\\/g, "/");
      const loMatch = clean.match(/lokey=(\d+)/i);
      const hiMatch = clean.match(/hikey=(\d+)/i);
      const rootMatch = clean.match(/pitch_keycenter=(\d+)/i);
      const lsMatch = clean.match(/loop_start=(\d+)/i);
      const leMatch = clean.match(/loop_end=(\d+)/i);

      regions.push({
        groupName: currentGroupName,
        samplePath,
        loKey: loMatch ? clamp(parseInt(loMatch[1], 10), 0, 127) : 24,
        hiKey: hiMatch ? clamp(parseInt(hiMatch[1], 10), 0, 127) : 96,
        rootNote: rootMatch ? clamp(parseInt(rootMatch[1], 10), 0, 127) : 60,
        loopStart: lsMatch ? parseInt(lsMatch[1], 10) : 0,
        loopEnd: leMatch ? parseInt(leMatch[1], 10) : 0,
        attackSec: groupAttack,
        releaseSec: groupRelease,
        cutoffHz: groupCutoff,
        resQ: groupQ,
        loopEnabled: groupLoop,
      });
    }
  }

  if (regions.length === 0) {
    throw new Error("El archivo .sfz no contiene regiones de audio reproducibles.");
  }

  const grouped = new Map<string, RawRegion[]>();
  for (const r of regions) {
    const arr = grouped.get(r.groupName) ?? [];
    arr.push(r);
    grouped.set(r.groupName, arr);
  }

  const patches: SoundFontPatch[] = [];
  let pIdx = 0;
  for (const [groupName, grpRegions] of grouped.entries()) {
    const zones: SoundFontSampleZone[] = [];
    for (const r of grpRegions) {
      const candidates = [
        `${baseDir}${defaultPath}${r.samplePath}`,
        `${defaultPath}${r.samplePath}`,
        `${baseDir}${r.samplePath}`,
        r.samplePath,
      ];
      let foundBytes: Uint8Array | undefined;
      for (const c of candidates) {
        const hit = files.get(c.replace(/\/+/g, "/"));
        if (hit) {
          foundBytes = hit;
          break;
        }
      }
      if (!foundBytes) continue;
      try {
        const decoded = await audioCtx.decodeAudioData(foundBytes.slice().buffer);
        const pcm = extractCleanSampleRegion(decoded, 4.5);
        zones.push({
          id: `sfz_z_${pIdx}_${zones.length}_${Date.now()}`,
          rootNote: Math.round(r.rootNote),
          loKey: Math.min(r.loKey, r.hiKey),
          hiKey: Math.max(r.loKey, r.hiKey),
          sampleRate: decoded.sampleRate,
          pcmFloat32: pcm,
          loopStart: Math.min(pcm.length - 32, r.loopStart),
          loopEnd: r.loopEnd > r.loopStart ? Math.min(pcm.length - 4, r.loopEnd) : Math.floor(pcm.length * 0.8),
        });
      } catch {
        // skip unreadable audio sample
      }
    }

    if (zones.length === 0) continue;
    const first = grpRegions[0];
    const { sourcePatch, sourceReferenceSample } = buildSourcePatchForImported(
      groupName,
      pIdx % 128,
      first.attackSec,
      first.releaseSec,
      first.cutoffHz,
      first.resQ,
      zones
    );

    patches.push({
      id: `sfz_imp_${Date.now()}_${pIdx}`,
      name: groupName.slice(0, 40),
      category: "SFZ Importado",
      bank: Math.floor(pIdx / 128),
      program: pIdx % 128,
      createdAt: Date.now(),
      prompt: `Importado de SFZ (${bankName})`,
      attackSec: first.attackSec,
      releaseSec: first.releaseSec,
      filterCutoffHz: first.cutoffHz,
      filterResonanceQ: first.resQ,
      loopEnabled: first.loopEnabled,
      zones,
      sourcePatch,
      sourceReferenceSample,
      isCustom: true,
    });
    pIdx++;
  }

  if (patches.length === 0) {
    throw new Error(
      "Para importar archivos .sfz con sus muestras WAV, súbelos juntos en un archivo .zip (por ejemplo, el .zip exportado por la app)."
    );
  }

  return { bankName, patches };
}
