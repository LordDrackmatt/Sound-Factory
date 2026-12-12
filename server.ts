import "dotenv/config";
import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import zlib from "zlib";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === "production";

function getAiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

const soundDesignSchema = {
  type: Type.OBJECT,
  properties: {
    patchName: {
      type: Type.STRING,
      description: "Concise evocative instrument/patch name in Spanish (max 20 ASCII-friendly characters preferred for SF2 compatibility).",
    },
    sonicSummary: {
      type: Type.STRING,
      description: "2-sentence description in Spanish explaining how the timbre, harmonics, modulation, and space match the prompt.",
    },
    category: {
      type: Type.STRING,
      description: "Instrument category in Spanish (e.g., Cuerda pulsada, Teclado, Sintetizador, Bajo, Viento, Percusión).",
    },
    synthCore: {
      type: Type.OBJECT,
      properties: {
        osc1Wave: {
          type: Type.STRING,
          enum: ["sawtooth", "triangle", "square", "sine"],
        },
        osc2Wave: {
          type: Type.STRING,
          enum: ["sawtooth", "triangle", "square", "sine"],
        },
        osc2DetuneCents: { type: Type.NUMBER },
        osc2Mix: { type: Type.NUMBER, description: "0 to 1" },
        subMix: { type: Type.NUMBER, description: "0 to 0.7" },
        pluckBrightness: { type: Type.NUMBER, description: "0 to 1, controls initial harmonic burst and natural string damping" },
        harmonicDecay: { type: Type.NUMBER, description: "0.05 to 2.5 seconds, how quickly high harmonics decay" },
        noiseBurst: { type: Type.NUMBER, description: "0 to 0.4, pick/bow/breath transient noise" },
        attackSec: { type: Type.NUMBER, description: "0.002 to 1.5" },
        decaySec: { type: Type.NUMBER, description: "0.05 to 3.0" },
        sustainLevel: { type: Type.NUMBER, description: "0 to 1" },
        releaseSec: { type: Type.NUMBER, description: "0.05 to 4.0" },
        vibratoRateHz: { type: Type.NUMBER, description: "0 to 8" },
        vibratoDepthCents: { type: Type.NUMBER, description: "0 to 35" },
      },
      required: [
        "osc1Wave",
        "osc2Wave",
        "osc2DetuneCents",
        "osc2Mix",
        "subMix",
        "pluckBrightness",
        "harmonicDecay",
        "noiseBurst",
        "attackSec",
        "decaySec",
        "sustainLevel",
        "releaseSec",
        "vibratoRateHz",
        "vibratoDepthCents",
      ],
    },
    dspChain: {
      type: Type.OBJECT,
      properties: {
        pitchShiftSemitones: { type: Type.NUMBER, description: "-12 to 12" },
        fineTuneCents: { type: Type.NUMBER, description: "-50 to 50" },
        filterType: {
          type: Type.STRING,
          enum: ["lowpass", "bandpass", "highpass"],
        },
        filterCutoffHz: { type: Type.NUMBER, description: "180 to 14000" },
        filterResonanceQ: { type: Type.NUMBER, description: "0.5 to 12" },
        lowGainDb: { type: Type.NUMBER, description: "-12 to 12" },
        midFreqHz: { type: Type.NUMBER, description: "250 to 4500" },
        midGainDb: { type: Type.NUMBER, description: "-12 to 12" },
        highGainDb: { type: Type.NUMBER, description: "-14 to 12" },
        saturationDrive: { type: Type.NUMBER, description: "0 to 1" },
        saturationType: {
          type: Type.STRING,
          enum: ["clean", "tape", "tube", "fuzz"],
        },
        chorusRateHz: { type: Type.NUMBER, description: "0.1 to 4.5" },
        chorusDepthMs: { type: Type.NUMBER, description: "0 to 12" },
        chorusMix: { type: Type.NUMBER, description: "0 to 0.8" },
        tremoloRateHz: { type: Type.NUMBER, description: "0 to 9" },
        tremoloDepth: { type: Type.NUMBER, description: "0 to 0.7" },
        delayTimeMs: { type: Type.NUMBER, description: "40 to 750" },
        delayFeedback: { type: Type.NUMBER, description: "0 to 0.72" },
        delayMix: { type: Type.NUMBER, description: "0 to 0.65" },
        reverbDecaySec: { type: Type.NUMBER, description: "0.3 to 5.5" },
        reverbDampingHz: { type: Type.NUMBER, description: "800 to 9000" },
        reverbMix: { type: Type.NUMBER, description: "0 to 0.75" },
        outputGainDb: { type: Type.NUMBER, description: "-6 to 6" },
      },
      required: [
        "pitchShiftSemitones",
        "fineTuneCents",
        "filterType",
        "filterCutoffHz",
        "filterResonanceQ",
        "lowGainDb",
        "midFreqHz",
        "midGainDb",
        "highGainDb",
        "saturationDrive",
        "saturationType",
        "chorusRateHz",
        "chorusDepthMs",
        "chorusMix",
        "tremoloRateHz",
        "tremoloDepth",
        "delayTimeMs",
        "delayFeedback",
        "delayMix",
        "reverbDecaySec",
        "reverbDampingHz",
        "reverbMix",
        "outputGainDb",
      ],
    },
    midiTransform: {
      type: Type.OBJECT,
      properties: {
        gmProgram: { type: Type.INTEGER, description: "General MIDI program 0-127 matching the timbre (e.g. 25 Steel Guitar, 26 Jazz Guitar, 27 Clean Electric, 29 Overdrive Guitar, 30 Distortion Guitar, 48 Strings, 89 Warm Pad)" },
        gmProgramLabel: { type: Type.STRING, description: "Human-readable GM instrument name in Spanish" },
        transposeSemitones: { type: Type.INTEGER, description: "-12, 0, or 12 usually" },
        velocityScale: { type: Type.NUMBER, description: "0.5 to 1.35" },
        humanizeMs: { type: Type.NUMBER, description: "0 to 30" },
        ccBrightness: { type: Type.INTEGER, description: "0 to 127 (CC74)" },
        ccResonance: { type: Type.INTEGER, description: "0 to 127 (CC71)" },
        ccAttack: { type: Type.INTEGER, description: "0 to 127 (CC73)" },
        ccRelease: { type: Type.INTEGER, description: "0 to 127 (CC72)" },
        ccReverb: { type: Type.INTEGER, description: "0 to 127 (CC91)" },
        ccChorus: { type: Type.INTEGER, description: "0 to 127 (CC93)" },
        ghostHarmonySemitones: { type: Type.INTEGER, description: "0 for none, or -12, -5, 7, 3, 4 to layer subtle harmonic depth in MIDI export" },
      },
      required: [
        "gmProgram",
        "gmProgramLabel",
        "transposeSemitones",
        "velocityScale",
        "humanizeMs",
        "ccBrightness",
        "ccResonance",
        "ccAttack",
        "ccRelease",
        "ccReverb",
        "ccChorus",
        "ghostHarmonySemitones",
      ],
    },
    sf2Meta: {
      type: Type.OBJECT,
      properties: {
        keyRangeLow: { type: Type.INTEGER, description: "MIDI note 24-60" },
        keyRangeHigh: { type: Type.INTEGER, description: "MIDI note 60-108" },
        suggestedRootNotes: {
          type: Type.ARRAY,
          items: { type: Type.INTEGER },
          description: "3 to 5 MIDI root notes for multisampling, e.g. [40, 48, 55, 62, 69]",
        },
        loopEnabled: { type: Type.BOOLEAN },
      },
      required: ["keyRangeLow", "keyRangeHigh", "suggestedRootNotes", "loopEnabled"],
    },
  },
  required: ["patchName", "sonicSummary", "category", "synthCore", "dspChain", "midiTransform", "sf2Meta"],
};

interface ToneResearchResult {
  notes: string;
  sources: Array<{ title: string; uri: string }>;
}

const GENERIC_AUDIO_WORDS = new Set([
  "mas", "más", "menos", "algo", "poco", "mucho", "muy", "sin", "con", "para", "que", "quiero",
  "oscuro", "oscura", "brillante", "brillo", "calido", "cálido", "calida", "cálida", "analogico",
  "analógico", "reverb", "reverberacion", "reverberación", "eco", "delay", "chorus", "tremolo",
  "trémolo", "ataque", "suave", "duro", "agresivo", "limpio", "limpia", "sucio", "sucia",
  "saturacion", "saturación", "distorsion", "distorsión", "overdrive", "fuzz", "crunch",
  "grave", "graves", "agudo", "agudos", "medios", "cuerpo", "octava", "semitono", "semitonos",
  "tono", "afinacion", "afinación", "guitarra", "electrica", "eléctrica", "acustica", "acústica",
  "piano", "fieltro", "bajo", "cuerdas", "sintetizador", "sinte", "pad", "organo", "órgano",
  "flauta", "bateria", "batería", "campana", "melancolica", "melancólica", "tenebrosa",
  "cinematografico", "cinematográfico", "espacial", "catedral", "humeda", "húmeda", "barrocas",
  "etereas", "etéreas", "cinta", "valvulas", "válvulas", "subgraves", "sonido", "timbre",
  "pista", "lo", "la", "el", "un", "una", "unos", "unas", "de", "del", "en", "y", "o", "mi",
]);

function shouldResearchToneOnline(textPrompt: string): boolean {
  if (!textPrompt || textPrompt.length < 4) return false;
  if (
    /\b(tipo|estilo|como|parecido a|parecida a|similar a|inspirado en|inspirada en|suena a|guitarra de|sonido de|tono de|bajo de|sinte de|ampli|amplificador|pedal|cancion|canción|album|álbum|banda|grupo)\b/i.test(
      textPrompt
    )
  ) {
    return true;
  }
  const words = textPrompt
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3);
  // Proper noun beyond first word OR unknown non-generic word (likely artist/band/song/gear name)
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const lower = w.toLowerCase();
    if (!GENERIC_AUDIO_WORDS.has(lower)) {
      if (i > 0 && /^[A-ZÁÉÍÓÚÑ]/.test(w)) {
        return true;
      }
      if (words.length >= 2 && !/^\d+$/.test(w) && lower.length >= 5) {
        return true;
      }
    }
  }
  return false;
}

async function researchSignatureTone(
  ai: GoogleGenAI,
  textPrompt: string
): Promise<ToneResearchResult | null> {
  const researchPrompt = `Busca información real sobre el tono, equipo (amplificadores, pastillas, pedales, distorsión, altavoces) y ajuste de ecualización/efectos descrito en: "${textPrompt}".
Resume de manera técnica y concreta (máximo 7 líneas en español) para replicarlo en un procesador de guitarra/audio DSP:
1) Tipo de instrumento y carácter (ej. estado sólido vs válvulas, pastillas humbucker/single-coil, sinte analógico, acústico).
2) Nivel y tipo de saturación/distorsión (clean, tape, tube, fuzz; crunch ligero, overdrive clásico, high-gain apretado).
3) Curva EQ aproximada en dB y Hz (graves, si los medios están recortados/scooped y en qué Hz ej. 600-900 Hz -6 a -10 dB o realzados, agudos/presencia).
4) Corte de cabina/filtro lowpass aproximado en Hz (ej. 4500-6200 Hz en cabina de guitarra metal/rock).
5) Modulación o ambiente característico (chorus, doubler, delay corto/largo, reverb).`;

  const searchModels = ["gemini-4-hydrogen", "gemini-3.5-flash-lite"];
  for (const model of searchModels) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: researchPrompt,
        config: {
          tools: [{ googleSearch: {} }],
        },
      });
      const notes = (response.text ?? "").trim();
      if (!notes) continue;

      const rawChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
      const seenUris = new Set<string>();
      const sources: Array<{ title: string; uri: string }> = [];
      for (const chunk of rawChunks) {
        const uri = chunk?.web?.uri;
        if (typeof uri === "string" && uri.startsWith("http") && !seenUris.has(uri)) {
          seenUris.add(uri);
          sources.push({
            title: typeof chunk.web?.title === "string" && chunk.web.title.trim() ? chunk.web.title.trim() : uri,
            uri,
          });
          if (sources.length >= 3) break;
        }
      }
      return { notes, sources };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[/api/sound-design] search grounding (${model}) skipped:`, msg);
      if (msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED")) {
        break;
      }
    }
  }
  return null;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32Buffer(buf: Buffer): number {
  let c = -1;
  for (let i = 0; i < buf.length; i++) {
    c = (c >>> 8) ^ CRC32_TABLE[(c ^ buf[i]) & 0xff];
  }
  return (c ^ -1) >>> 0;
}

function collectFilesRecursive(
  baseDir: string,
  relPrefix: string,
  out: Array<{ zipPath: string; fullPath: string }>
) {
  if (!fs.existsSync(baseDir)) return;
  const entries = fs.readdirSync(baseDir, { withFileTypes: true });
  for (const entry of entries) {
    if (
      entry.name === "node_modules" ||
      entry.name === ".git" ||
      entry.name === ".aistudio" ||
      entry.name === "dist" ||
      entry.name === "dev-dist" ||
      entry.name === "android" ||
      entry.name === ".DS_Store" ||
      entry.name.endsWith(".jks") ||
      entry.name.endsWith(".keystore") ||
      entry.name.endsWith(".apk") ||
      (entry.name.startsWith(".env") && entry.name !== ".env.example")
    ) {
      continue;
    }
    const full = path.join(baseDir, entry.name);
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      collectFilesRecursive(full, rel, out);
    } else if (entry.isFile()) {
      out.push({ zipPath: rel, fullPath: full });
    }
  }
}

function buildProjectZipBuffer(projectRoot: string): Buffer {
  const allowRootFiles = [
    ".env.example",
    ".gitignore",
    "GITHUB_APK_SETUP.md",
    "bun.lock",
    "capacitor.config.json",
    "index.html",
    "metadata.json",
    "package.json",
    "server.ts",
    "tsconfig.json",
    "vite.config.ts",
  ];
  const allowDirs = [".github", "public", "scripts", "src"];

  const files: Array<{ zipPath: string; fullPath: string }> = [];
  for (const name of allowRootFiles) {
    const full = path.join(projectRoot, name);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      files.push({ zipPath: name, fullPath: full });
    }
  }
  for (const dir of allowDirs) {
    collectFilesRecursive(path.join(projectRoot, dir), dir, files);
  }

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const item of files) {
    const raw = fs.readFileSync(item.fullPath);
    const compressed = zlib.deflateRawSync(raw, { level: 6 });
    const useDeflate = compressed.length < raw.length;
    const payload = useDeflate ? compressed : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32Buffer(raw);
    const nameBytes = Buffer.from(item.zipPath.replace(/\\/g, "/"), "utf8");

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0x5421, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBytes, payload);
    centralParts.push(centralHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "16mb" }));

  app.use("/api", (req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get("/api/download-project-zip", (_req, res) => {
    try {
      const zipBuf = buildProjectZipBuffer(__dirname);
      res.setHeader("Content-Type", "application/zip");
      res.setHeader(
        "Content-Disposition",
        'attachment; filename="SoundFactory_GitHub_APK.zip"'
      );
      res.setHeader("Content-Length", String(zipBuf.length));
      res.setHeader("Cache-Control", "no-store");
      res.send(zipBuf);
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : "No se pudo empaquetar el proyecto ZIP.",
      });
    }
  });

  app.post("/api/sound-design", async (req, res) => {
    const ai = getAiClient();
    if (!ai) {
      res.status(500).json({
        error: "Falta configurar GEMINI_API_KEY en el entorno del servidor (Settings > Secrets).",
      });
      return;
    }

    const { prompt, sourceType, trackContext, mode, currentPatch, referenceAudio } = req.body ?? {};
    const hasRefAudio =
      referenceAudio &&
      typeof referenceAudio === "object" &&
      typeof referenceAudio.base64 === "string" &&
      referenceAudio.base64.length > 0;
    const textPrompt = typeof prompt === "string" ? prompt.trim() : "";

    if (!textPrompt && !hasRefAudio) {
      res.status(400).json({
        error: "Describe el sonido deseado o sube un archivo WAV de muestra antes de transformar la pista.",
      });
      return;
    }

    const isRefine = mode === "refine" && currentPatch && typeof currentPatch === "object";

    let toneResearch: ToneResearchResult | null = null;
    if (textPrompt && shouldResearchToneOnline(textPrompt)) {
      toneResearch = await researchSignatureTone(ai, textPrompt);
    }

    const systemInstruction = `Eres un diseñador sonoro experto en modelado físico acústico, amplificadores reales de guitarra/bajo, pedales, procesamiento DSP, General MIDI y creación de bancos SoundFont (SF2/SFZ).
Tu tarea es traducir una descripción emocional, de artista/amplificador o tímbrica del usuario (y/o un audio de muestra adjunto o investigación técnica web) en parámetros técnicos que suenen orgánicos, reales y expresivos (NUNCA a teclado MIDI barato ni oscilador artificial).
Considera cuidadosamente:
- Prioriza siempre el realismo instrumental y de amplificación:
  * Elige con precisión "category" (Cuerda pulsada, Guitarra Eléctrica, Teclado, Cuerdas, Bajo, Viento, Percusión, Sintetizador) y "midiTransform.gmProgram" acorde al instrumento real solicitado (ej: 25 Guitarra Acústica, 27 Guitarra Eléctrica Limpia, 29 Overdrive Guitar, 30 Distortion Guitar, 0 Piano Acústico/Fieltro, 4 Rhodes, 32 Bajo Acústico, 34 Picked Electric Bass, 46 Arpa, 48 Cuerdas Orquestales, 19 Órgano, 73 Flauta), ya que el motor de audio selecciona automáticamente modelado físico de guitarra eléctrica, cuerda pulsada, piano de fieltro, Rhodes o ensamble acústico según esos datos.
  * Usa humanizeMs entre 8 y 18 ms en instrumentos acústicos o rasgueados (6 a 12 ms en riffs rápidos de metal/rock) para evitar el toque mecánico tipo MIDI.
  * noiseBurst debe ser sutil (0.01 a 0.05 máximo).
  * Saturación / Distorsión:
    - Para sonidos limpios o acústicos, mantén saturationDrive controlado (0.04 a 0.28 en clean/tape).
    - ¡IMPORTANTE! Si el usuario pide distorsión, overdrive, metal, thrash, rock pesado, fuzz o el sonido de un guitarrista/banda con distorsión (ej. Pantera/Dimebag, Metallica, Slayer, Hendrix, Megadeth, Nirvana, etc.), SÉ DECIDIDO con la ganancia: usa saturationType "fuzz" (para estado sólido/metal high-gain agresivo tipo Dimebag/Randall o fuzz) o "tube" (para válvulas cálidas/rock), saturationDrive entre 0.65 y 0.96, ajusta la ecualización real del amplificador (por ejemplo midFreqHz 650-900 Hz con midGainDb -6 a -10 dB para el famoso "mid-scoop" metalero tipo Pantera/Metallica, o midGainDb +4 a +7 dB para rock clásico/Marshall), usa filterType "lowpass" con filterCutoffHz realista de cabina de guitarra (4200 a 6200 Hz, ¡NO la dejes abierta a 14000 Hz con fuzz porque sonaría a siseo digital!), y mantén reverbMix contenida (0.06 a 0.18) para que el riff suene apretado y contundente.
  * Para ambientes y salas limpias/acústicas, reverbMix equilibrada (0.16 a 0.42) con reverbDampingHz entre 1200 y 3200 Hz.
  * filterResonanceQ entre 0.7 y 2.8 para naturalidad (1.0-1.6 en cabinas de guitarra).
- Si hay una sección "INVESTIGACIÓN WEB DEL TONO SOLICITADO", úsala como guía prioritaria para replicar fielmente la distorsión, el tipo de saturación, la curva EQ exacta (graves/medios/agudos), el corte de cabina y los efectos (chorus, doubler, delay, reverb) de ese artista o equipo real.
- Si el usuario adjunta un audio de muestra de referencia:
  * Analiza cuidadosamente su timbre real: envolvente (ataque percusivo vs suave, decaimiento), brillo espectral, calidez/cuerpo grave, saturación, modulación y reverberación espacial.
  * Ajusta todos los parámetros (synthCore, dspChain, midiTransform, sf2Meta) para recrear fielmente ese carácter tímbrico (y si además escribió indicaciones adicionales en texto, combínalas).
- Si pide editar un sonido existente (por ejemplo: "lo quiero más oscuro", "más reverb", "menos brillo", "distorsión tipo Dimebag de Pantera", "una octava más grave", "ataque más suave"):
  * Aplica cambios CLAROS, DECIDIDOS y CLARAMENTE AUDIBLES sobre currentPatch (evita cambios mínimos imperceptibles de solo 5-10%):
  * "Más oscuro" / "menos brillo": baja filterCutoffHz drásticamente (a 750-1500 Hz), baja highGainDb (-5 a -9 dB), baja pluckBrightness (0.20-0.40) y baja reverbDampingHz (950-1500 Hz).
  * "Más brillante" / "más aire": sube filterCutoffHz (5500-11500 Hz), sube highGainDb (+3 a +6 dB) y pluckBrightness (0.72-0.95).
  * "Más cálido" / "analógico": sube lowGainDb (+3 a +5 dB), usa saturationType "tape" o "tube" (saturationDrive 0.24-0.38), baja filterCutoffHz hacia 1600-2600 Hz y recorta highGainDb (-2 a -4 dB).
  * "Más reverberación" / "espacial": sube reverbMix (0.45-0.65) y reverbDecaySec (2.8-4.2 s), y añade delayMix suave (0.14-0.25).
  * "Más limpio y sin eco": pon reverbMix en 0.02-0.06, delayMix en 0, chorusMix en 0, saturationDrive <= 0.05 y saturationType "clean".
  * "Ataque más suave": sube attackSec (0.10-0.35 s) y reduce pluckBrightness para suavizar el golpe inicial.
  * "Una octava más grave" / "más aguda" o transposición: cambia TANTO dspChain.pitchShiftSemitones COMO midiTransform.transposeSemitones (-12 o +12 según pida) para que funcione en pistas WAV y MIDI por igual.
  * Si en modo edición pide cambiar a la distorsión o sonido de un artista/estilo concreto, actualiza también patchName, category, midiTransform.gmProgram, synthCore y dspChain para lograr ese timbre real.
  * Actualiza sonicSummary explicando qué ajuste concreto aplicaste.
- Solo en la creación inicial de pistas WAV (no en modo refine si el usuario pide cambiar de octava o tono), mantén pitchShiftSemitones en 0.`;

    const researchBlock = toneResearch
      ? `\n\nINVESTIGACIÓN WEB DEL TONO SOLICITADO (úsala como referencia técnica exacta):\n${toneResearch.notes}`
      : "";

    const userContent = isRefine
      ? `MODO EDICIÓN ITERATIVA DEL SONIDO ACTUAL:
Configuración actual del sonido:
${JSON.stringify(currentPatch)}

Instrucción de cambio del usuario: "${textPrompt}"${researchBlock}
Tipo de pista: ${sourceType === "midi" ? "MIDI" : "WAV / Audio"}
Devuelve la nueva configuración completa aplicando cambios claramente audibles sobre currentPatch que cumplan exactamente esta petición.`
      : `Descripción del sonido deseado: "${
          textPrompt || "Replica exactamente el carácter sonoro, envolvente, ecualización y espacio del audio de muestra adjunto."
        }"${researchBlock}
${
  hasRefAudio
    ? `Audio de muestra de referencia adjunto (${String(referenceAudio.fileName || "muestra.wav")}). Analiza este sonido y replica su timbre y espacio en los parámetros.`
    : ""
}
Tipo de pista cargada: ${sourceType === "midi" ? "MIDI" : "WAV / Audio"}
Contexto de la pista: ${JSON.stringify(trackContext ?? {})}
Genera la configuración completa de síntesis, DSP, transformación MIDI y metadatos SoundFont.`;

    const safeMime =
      hasRefAudio && typeof referenceAudio.mimeType === "string" && referenceAudio.mimeType.startsWith("audio/")
        ? referenceAudio.mimeType
        : "audio/wav";

    const contentsPayload = hasRefAudio
      ? {
          parts: [
            {
              inlineData: {
                mimeType: safeMime,
                data: String(referenceAudio.base64),
              },
            },
            { text: userContent },
          ],
        }
      : userContent;

    let lastError: unknown = null;
    const attempts: Array<{ model: string; useLowThinking: boolean }> =
      isRefine && !toneResearch
        ? [
            { model: "gemini-3.5-flash-lite", useLowThinking: false },
            { model: "gemini-4-hydrogen", useLowThinking: false },
          ]
        : [
            { model: "gemini-4-hydrogen", useLowThinking: true },
            { model: "gemini-3.5-flash-lite", useLowThinking: false },
            { model: "gemini-4-hydrogen", useLowThinking: false },
          ];

    for (let i = 0; i < attempts.length; i++) {
      const { model, useLowThinking } = attempts[i];
      try {
        const response = await ai.models.generateContent({
          model,
          contents: contentsPayload,
          config: {
            systemInstruction,
            responseMimeType: "application/json",
            responseSchema: soundDesignSchema,
            ...(useLowThinking
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
          },
        });

        const raw = (response.text ?? "").trim();
        if (!raw) {
          throw new Error("Respuesta vacía del modelo.");
        }
        const parsed = JSON.parse(raw);
        res.json({
          patch: parsed,
          toneResearch: toneResearch
            ? {
                summary: toneResearch.notes,
                sources: toneResearch.sources,
              }
            : null,
        });
        return;
      } catch (err) {
        lastError = err;
        console.error(`[/api/sound-design] attempt ${i + 1} (${model}) failed:`, err instanceof Error ? err.message : err);
        if (i < attempts.length - 1) {
          await new Promise((r) => setTimeout(r, 350));
        }
      }
    }

    const rawMsg = lastError instanceof Error ? lastError.message : "Error al consultar el servicio de IA.";
    const friendlyMsg = rawMsg.includes("503") || rawMsg.includes("UNAVAILABLE")
      ? "El servicio de IA está saturado temporalmente. Inténtalo de nuevo en unos segundos."
      : rawMsg;
    res.status(502).json({ error: friendlyMsg });
  });

  // Ensure /api/* errors and unknown API paths always return JSON, never HTML
  app.use("/api", (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status =
      typeof err === "object" && err !== null && "status" in err && typeof (err as { status: unknown }).status === "number"
        ? (err as { status: number }).status
        : 400;
    const msg =
      status === 413
        ? "El archivo de muestra es demasiado grande para enviarlo al servidor. Prueba con un audio más corto."
        : err instanceof Error
        ? err.message
        : "Error al procesar la petición API.";
    res.status(status).json({ error: msg });
  });

  app.all("/api/*", (_req, res) => {
    res.status(404).json({ error: "Ruta API no encontrada." });
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`TimbreForge Studio listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
