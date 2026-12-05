import dotenv from 'dotenv';
dotenv.config({ override: true });
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import type { Request, Response } from 'express';
import { GoogleGenAI } from '@google/genai';

const IS_PROD =
  process.env.NODE_ENV === 'production' || process.argv.includes('--prod');
const PORT = process.argv.includes('--port=8000')
  ? 8000
  : Number(process.env.PORT) || (IS_PROD ? 8000 : 3000);

const DATA_DIR = path.resolve(process.cwd(), 'data');
const VOICES_DIR = path.resolve(DATA_DIR, 'voices');
const AVATARS_DIR = path.resolve(DATA_DIR, 'avatars');
const TELEGRAM_DATA_DIR = path.resolve(DATA_DIR, 'telegram');
const WORKSPACE_FILE = path.resolve(DATA_DIR, 'workspace.json');
const SETTINGS_FILE = path.resolve(DATA_DIR, 'settings.json');

function ensureDataDirs(): void {
  fs.mkdirSync(VOICES_DIR, { recursive: true });
  fs.mkdirSync(AVATARS_DIR, { recursive: true });
  fs.mkdirSync(TELEGRAM_DATA_DIR, { recursive: true });
}

function sanitizeAvatarFilename(raw: string): string {
  const extMatch = path.basename(raw.trim()).match(/\.(png|jpe?g|webp|gif)$/i);
  const ext = extMatch ? extMatch[0].toLowerCase().replace('jpeg', 'jpg') : '.png';
  const base = path.basename(raw.trim()).replace(/\.(png|jpe?g|webp|gif)$/i, '');
  const clean = base.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return `${clean || 'avatar'}-${Date.now().toString(36)}${ext}`;
}

function sanitizeWavFilename(raw: string): string {
  const base = path.basename(raw.trim()).replace(/\.wav$/i, '');
  const clean = base.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return `${clean || 'voz'}.wav`;
}

function listWavVoices(): Array<{
  filename: string;
  sizeBytes: number;
  updatedAt: string;
  url: string;
}> {
  ensureDataDirs();
  const files = fs.readdirSync(VOICES_DIR, { withFileTypes: true });
  return files
    .filter((f) => f.isFile() && f.name.toLowerCase().endsWith('.wav'))
    .map((f) => {
      const full = path.join(VOICES_DIR, f.name);
      const stat = fs.statSync(full);
      return {
        filename: f.name,
        sizeBytes: stat.size,
        updatedAt: stat.mtime.toISOString(),
        url: `/api/wav-voices/file/${encodeURIComponent(f.name)}`,
      };
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function normalizeHttpUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (
    lower === 'chatterbox' ||
    lower === 'elevenlabs' ||
    lower === 'gemini' ||
    lower === 'native'
  ) {
    return trimmed;
  }
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z0-9.-]+(:\d+)?(\/.*)?$/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  return trimmed;
}

function isBrokenAiStudioPreviewUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname.startsWith('ais-pre-') &&
      parsed.hostname.endsWith('.run.app')
    );
  } catch {
    return false;
  }
}

function getElevenLabsApiKey(): string {
  const cleaned = (process.env.ELEVENLABS_API_KEY || '')
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .replace(/^Bearer\s+/i, '')
    .trim();
  if (!cleaned || cleaned === 'TU_CLAVE_SK_REAL' || cleaned === 'TU_ELEVENLABS_API_KEY') {
    return '';
  }
  return cleaned;
}

const DEFAULT_RENDER_TTS_URL = 'https://tts-delivery.onrender.com';

function getConfiguredChatterboxUrl(): string {
  const explicit = normalizeHttpUrl(process.env.CHATTERBOX_URL || '');
  if (explicit && !isBrokenAiStudioPreviewUrl(explicit)) return explicit;
  const rawLegacy = (process.env.TTS_ENDPOINT_URL || '').trim();
  const legacy = normalizeHttpUrl(rawLegacy);
  if (
    (legacy.startsWith('http://') || legacy.startsWith('https://')) &&
    !isBrokenAiStudioPreviewUrl(legacy)
  ) {
    return legacy;
  }
  const lowerLegacy = rawLegacy.toLowerCase();
  if (
    lowerLegacy === 'elevenlabs' ||
    lowerLegacy === 'gemini' ||
    lowerLegacy === 'native' ||
    lowerLegacy === 'local'
  ) {
    return '';
  }
  return DEFAULT_RENDER_TTS_URL;
}

function getDefaultTtsEngine(): 'chatterbox' | 'elevenlabs' | 'gemini' | 'custom' {
  const raw = (process.env.TTS_ENDPOINT_URL || '').trim().toLowerCase();
  if (raw === 'elevenlabs') return 'elevenlabs';
  if (raw === 'gemini' || raw === 'native') return 'gemini';
  if (
    process.env.CHATTERBOX_URL?.trim() ||
    raw.startsWith('http://') ||
    raw.startsWith('https://') ||
    raw === 'chatterbox'
  ) {
    return 'chatterbox';
  }
  if (getElevenLabsApiKey()) return 'elevenlabs';
  return getConfiguredChatterboxUrl() ? 'chatterbox' : getGeminiTtsClient() ? 'gemini' : 'chatterbox';
}

interface GeminiVoiceProfile {
  id: string;
  name: string;
  region: string;
  baseVoice: 'Kore' | 'Zephyr' | 'Puck' | 'Charon' | 'Fenrir';
  style: string;
}

const GEMINI_TTS_VOICES: GeminiVoiceProfile[] = [
  {
    id: 'camila-ar',
    name: 'Camila Pereyra',
    region: 'Buenos Aires / Litoral (Argentina)',
    baseVoice: 'Zephyr',
    style:
      'Cálida, natural y expresiva mujer argentina. Habla con voseo rioplatense fluido, ritmo cercano y natural.',
  },
  {
    id: 'valentina-ar',
    name: 'Valentina Gómez',
    region: 'Buenos Aires (Argentina)',
    baseVoice: 'Kore',
    style:
      'Voz femenina argentina cálida y empática, articulación clara y entonación cercana.',
  },
  {
    id: 'lucia-ar',
    name: 'Lucía Ferreyra',
    region: 'Córdoba (Argentina)',
    baseVoice: 'Zephyr',
    style:
      'Voz femenina argentina luminosa y conversacional con leve tonada cordobesa.',
  },
  {
    id: 'sofia-ar',
    name: 'Sofía Benítez',
    region: 'Rosario (Argentina)',
    baseVoice: 'Kore',
    style: 'Voz femenina serena y clara con cadencia pausada.',
  },
  {
    id: 'julieta-misiones-ar',
    name: 'Julieta Acosta',
    region: 'Posadas (Misiones)',
    baseVoice: 'Kore',
    style:
      'Voz femenina cálida y cercana de Posadas, Misiones, entonación suave del litoral.',
  },
];

const GEMINI_PREBUILT_ALIASES: Record<string, GeminiVoiceProfile['baseVoice']> = {
  kore: 'Kore',
  zephyr: 'Zephyr',
  puck: 'Puck',
  charon: 'Charon',
  fenrir: 'Fenrir',
};

function resolveGeminiVoice(rawVoice: string): {
  voiceName: GeminiVoiceProfile['baseVoice'];
  style: string;
} {
  const normalized = rawVoice.trim().toLowerCase();
  const profile = GEMINI_TTS_VOICES.find(
    (v) => v.id.toLowerCase() === normalized || v.name.toLowerCase() === normalized
  );
  if (profile) {
    return { voiceName: profile.baseVoice, style: profile.style };
  }
  const alias = GEMINI_PREBUILT_ALIASES[normalized];
  if (alias) {
    return {
      voiceName: alias,
      style: 'Voz natural y expresiva acorde al idioma del texto.',
    };
  }
  return {
    voiceName: 'Zephyr',
    style: 'Voz femenina argentina natural, cálida y expresiva.',
  };
}

function ensureWavBuffer(buf: Buffer, mimeType?: string): Buffer {
  if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'RIFF') {
    return buf;
  }
  const rateMatch = (mimeType || '').match(/rate=(\d+)/i);
  const sampleRate = rateMatch ? Number(rateMatch[1]) || 24000 : 24000;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + buf.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(buf.length, 40);
  return Buffer.concat([header, buf]);
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getGeminiTtsClient(): GoogleGenAI | null {
  const apiKey =
    process.env.GEMINI_TTS_API_KEY?.trim() ||
    process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function runGeminiTtsModel(params: {
  ai: GoogleGenAI;
  modelId: string;
  text: string;
  voiceName: GeminiVoiceProfile['baseVoice'];
  style: string;
}): Promise<{ audioBuffer: Buffer; modelUsed: string }> {
  const supportsSpeechMetadata = params.modelId.startsWith('gemini-3.8-');
  const response = await params.ai.models.generateContent({
    model: params.modelId,
    contents: [
      {
        role: 'user',
        parts: [
          supportsSpeechMetadata
            ? {
                text: params.text,
                speechMetadata: { style: params.style },
              }
            : { text: params.text },
        ],
      },
    ],
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: params.voiceName },
        },
      },
    },
  });

  const inlinePart =
    response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
  if (!inlinePart?.data) {
    throw new Error('Gemini TTS no devolvió datos de audio.');
  }
  const rawBuffer = Buffer.from(inlinePart.data, 'base64');
  return {
    audioBuffer: ensureWavBuffer(rawBuffer, inlinePart.mimeType),
    modelUsed: params.modelId,
  };
}

async function synthesizeGeminiSpeech(params: {
  text: string;
  voice: string;
  model?: string;
}): Promise<{ audioBuffer: Buffer; modelUsed: string }> {
  const ai = getGeminiTtsClient();
  if (!ai) {
    throw new Error(
      'GEMINI_API_KEY no está configurada en el servidor para la voz integrada.'
    );
  }
  const requested = (params.model || '').trim();
  const explicitPreviewModels = new Set([
    'gemini-2.5-flash-preview-tts',
    'gemini-2.5-pro-preview-tts',
    'gemini-3.1-flash-tts-preview',
    'gemini-3.8-flash-tts',
    'gemini-3.8-flash-lite-tts',
  ]);
  const modelUsed = explicitPreviewModels.has(requested)
    ? requested
    : 'gemini-3.8-flash-lite-tts';
  const { voiceName, style } = resolveGeminiVoice(params.voice);

  try {
    return await runGeminiTtsModel({
      ai,
      modelId: modelUsed,
      text: params.text,
      voiceName,
      style,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const shouldRetryPreview =
      modelUsed.startsWith('gemini-3.8-') &&
      (msg.includes('speechMetadata') ||
        msg.includes('speechConfig') ||
        msg.includes('INVALID_ARGUMENT') ||
        msg.includes('NOT_FOUND') ||
        msg.includes('PERMISSION_DENIED') ||
        msg.includes('RESOURCE_EXHAUSTED') ||
        msg.includes('UNAVAILABLE') ||
        msg.includes('404') ||
        msg.includes('429') ||
        msg.includes('503'));
    if (!shouldRetryPreview) {
      throw err;
    }
    return runGeminiTtsModel({
      ai,
      modelId: 'gemini-2.5-flash-preview-tts',
      text: params.text,
      voiceName,
      style,
    });
  }
}

function resolveVoiceWavAsset(voiceWavFile?: string): {
  wavBuffer: Buffer | null;
  wavName: string;
  mtimeMs: number;
} {
  if (!voiceWavFile?.trim()) {
    return { wavBuffer: null, wavName: '', mtimeMs: 0 };
  }
  const requested = path.basename(voiceWavFile.trim());
  const safeName = sanitizeWavFilename(voiceWavFile);
  const candidates = [safeName, requested].filter(
    (name, idx, arr) => Boolean(name) && arr.indexOf(name) === idx
  );
  for (const name of candidates) {
    const full = path.join(VOICES_DIR, name);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      const stat = fs.statSync(full);
      return {
        wavBuffer: fs.readFileSync(full),
        wavName: name,
        mtimeMs: Math.round(stat.mtimeMs),
      };
    }
  }
  return { wavBuffer: null, wavName: '', mtimeMs: 0 };
}

interface ElevenLabsVoiceItem {
  voice_id: string;
  name: string;
  category: string;
  labels?: Record<string, string>;
}

let elevenLabsVoicesCache: {
  key: string;
  expiresAt: number;
  voices: ElevenLabsVoiceItem[];
} | null = null;

async function fetchElevenLabsVoices(
  apiKey: string,
  forceRefresh = false
): Promise<ElevenLabsVoiceItem[]> {
  if (
    !forceRefresh &&
    elevenLabsVoicesCache &&
    elevenLabsVoicesCache.key === apiKey &&
    elevenLabsVoicesCache.expiresAt > Date.now()
  ) {
    return elevenLabsVoicesCache.voices;
  }

  const res = await fetch('https://api.elevenlabs.io/v1/voices', {
    headers: {
      'xi-api-key': apiKey,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(
      `ElevenLabs devolvió HTTP ${res.status}${errText ? `: ${errText.slice(0, 240)}` : ''}`
    );
  }

  const data = (await res.json()) as { voices?: ElevenLabsVoiceItem[] };
  const priority = (cat: string): number => {
    const c = (cat || '').toLowerCase();
    if (c === 'cloned' || c === 'professional') return 0;
    if (c === 'generated') return 1;
    return 2;
  };
  const voices = (Array.isArray(data.voices) ? data.voices : [])
    .map((v) => ({
      voice_id: v.voice_id,
      name: v.name,
      category: v.category || 'premade',
      labels: v.labels,
    }))
    .sort((a, b) => priority(a.category) - priority(b.category));

  elevenLabsVoicesCache = {
    key: apiKey,
    expiresAt: Date.now() + 60_000,
    voices,
  };
  return voices;
}

const GEMINI_PRESET_IDS = new Set([
  'camila-ar',
  'valentina-ar',
  'lucia-ar',
  'sofia-ar',
  'julieta-misiones-ar',
  'kore',
  'zephyr',
  'puck',
  'charon',
  'fenrir',
]);

function isElevenLabsVoiceId(raw: string): boolean {
  const trimmed = raw.trim();
  if (/^(clone|sample|clip)-/i.test(trimmed)) return false;
  return (
    /^[A-Za-z0-9]{15,36}$/.test(trimmed) &&
    !GEMINI_PRESET_IDS.has(trimmed.toLowerCase())
  );
}

const CUSTOM_ELEVENLABS_VOICES: ElevenLabsVoiceItem[] = [
  {
    voice_id: 'IJwM6jaXXaJ834MtUle6',
    name: 'Cami',
    category: 'cloned',
  },
];

const CUSTOM_ELEVENLABS_ALIASES: Record<string, string> = {
  cami: 'IJwM6jaXXaJ834MtUle6',
};

const renderClonedVoiceCache = new Map<string, string>();

async function synthesizeElevenLabsSpeech(params: {
  text: string;
  voice: string;
  exaggeration?: number;
  cfgWeight?: number;
}): Promise<{ audioBuffer: Buffer; contentType: string; voiceUsed: string }> {
  const apiKey = getElevenLabsApiKey();
  if (!apiKey) {
    throw new Error(
      'Falta ELEVENLABS_API_KEY en el archivo .env del servidor.'
    );
  }

  const requested = params.voice.trim();
  const requestedLower = requested.toLowerCase();
  const aliasVoiceId = CUSTOM_ELEVENLABS_ALIASES[requestedLower] || '';
  const looksLikeVoiceId = isElevenLabsVoiceId(requested);

  let matched: ElevenLabsVoiceItem | undefined = CUSTOM_ELEVENLABS_VOICES.find(
    (v) => v.voice_id === (aliasVoiceId || requested)
  );
  let resolvedVoiceId =
    aliasVoiceId ||
    (looksLikeVoiceId ? requested : process.env.ELEVENLABS_VOICE_ID?.trim() || '');

  if (!resolvedVoiceId) {
    let voices: ElevenLabsVoiceItem[] = [];
    try {
      voices = await fetchElevenLabsVoices(apiKey);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('voices_read')) {
        throw new Error(
          'Tu clave de ElevenLabs no tiene permiso voices_read para listar voces. Pega el voice_id de tu voz clonada en Personajes y Voz (o en ELEVENLABS_VOICE_ID en .env).'
        );
      }
      throw err;
    }

    matched =
      voices.find(
        (v) =>
          v.voice_id === requested ||
          v.name.trim().toLowerCase() === requestedLower
      ) ||
      voices.find((v) =>
        ['cloned', 'professional', 'generated'].includes(
          v.category.toLowerCase()
        )
      ) ||
      voices[0];
    resolvedVoiceId = matched?.voice_id || '';
  }

  if (!resolvedVoiceId) {
    throw new Error(
      'Tu cuenta de ElevenLabs no devolvió ninguna voz disponible. Pega un voice_id en el personaje.'
    );
  }

  const stability =
    typeof params.cfgWeight === 'number'
      ? Math.min(0.9, Math.max(0.2, 1.0 - params.cfgWeight * 0.45))
      : 0.45;
  const similarityBoost =
    typeof params.cfgWeight === 'number'
      ? Math.min(0.95, Math.max(0.5, 0.5 + params.cfgWeight * 0.45))
      : 0.82;
  const style =
    typeof params.exaggeration === 'number'
      ? Math.min(1.0, Math.max(0.0, params.exaggeration * 0.7))
      : 0.3;

  const primaryModelId =
    process.env.ELEVENLABS_MODEL_ID?.trim() || 'eleven_multilingual_v2';
  const candidateModels =
    primaryModelId === 'eleven_multilingual_v2'
      ? ['eleven_multilingual_v2']
      : [primaryModelId, 'eleven_multilingual_v2'];

  let ttsRes: globalThis.Response | null = null;
  let lastErrText = '';
  for (const modelId of candidateModels) {
    const voiceSettings: Record<string, unknown> = {
      stability,
      similarity_boost: similarityBoost,
      style,
    };
    if (modelId !== 'eleven_v3') {
      voiceSettings.use_speaker_boost = true;
    }

    ttsRes = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(resolvedVoiceId)}?output_format=mp3_44100_128`,
      {
        method: 'POST',
        headers: {
          'xi-api-key': apiKey,
          'Content-Type': 'application/json',
          Accept: 'audio/mpeg',
        },
        body: JSON.stringify({
          text: params.text,
          model_id: modelId,
          voice_settings: voiceSettings,
        }),
        signal: AbortSignal.timeout(45000),
      }
    );

    if (ttsRes.ok) break;
    lastErrText = await ttsRes.text().catch(() => '');
    if (![400, 404, 422].includes(ttsRes.status)) {
      break;
    }
  }

  if (!ttsRes || !ttsRes.ok) {
    throw new Error(
      `ElevenLabs devolvió HTTP ${ttsRes?.status || 502}${lastErrText ? `: ${lastErrText.slice(0, 260)}` : ''}`
    );
  }

  const audioBuffer = Buffer.from(await ttsRes.arrayBuffer());
  const contentType = ttsRes.headers.get('content-type') || 'audio/mpeg';
  return {
    audioBuffer,
    contentType: contentType.includes('audio') ? contentType : 'audio/mpeg',
    voiceUsed: matched ? `${matched.name} (${resolvedVoiceId})` : resolvedVoiceId,
  };
}

async function synthesizeChatterboxSpeech(params: {
  endpointUrl: string;
  text: string;
  voice: string;
  voiceWavFile?: string;
  exaggeration?: number;
  cfgWeight?: number;
  speed?: number;
}): Promise<{ audioBuffer: Buffer; contentType: string; wavUsed: string }> {
  const trustedEnv = getConfiguredChatterboxUrl();
  const normalizedInput = normalizeHttpUrl(params.endpointUrl);
  if (isBrokenAiStudioPreviewUrl(normalizedInput)) {
    throw new Error(
      'La URL actual apunta a un preview privado de AI Studio (ais-pre-...). Cambia la URL por tu servidor Chatterbox real (ej. http://127.0.0.1:8004 o Render).'
    );
  }
  const validated = await validateExternalUrl(normalizedInput, trustedEnv);
  const baseStr = validated.toString().replace(/\/+$/, '');

  const { wavBuffer, wavName, mtimeMs } = resolveVoiceWavAsset(params.voiceWavFile);

  const ttsApiKey = process.env.TTS_API_KEY?.trim() || '';
  const authHeaders: Record<string, string> = {};
  if (ttsApiKey) {
    authHeaders.Authorization = `Bearer ${ttsApiKey}`;
    authHeaders['x-api-key'] = ttsApiKey;
  }

  const exaggeration =
    typeof params.exaggeration === 'number'
      ? Math.min(1.5, Math.max(0.1, params.exaggeration))
      : 0.5;
  const cfgWeight =
    typeof params.cfgWeight === 'number'
      ? Math.min(1.0, Math.max(0.1, params.cfgWeight))
      : 0.5;
  const speed =
    typeof params.speed === 'number'
      ? Math.min(1.5, Math.max(0.6, params.speed))
      : 1.0;

  const isOpenAiSpeechPath = baseStr.endsWith('/v1/audio/speech');
  const isExplicitTtsPath =
    baseStr.endsWith('/tts') ||
    baseStr.endsWith('/api/tts') ||
    baseStr.endsWith('/synthesize');
  const serverRoot = baseStr.replace(
    /\/(v1\/audio\/speech|api\/tts|tts|synthesize)$/i,
    ''
  );

  // Native support for Chatterbox TTS Server v2.x (devnen/Chatterbox-TTS-Server)
  let detectedChatterboxV2 = false;
  try {
    const refRes = await fetch(`${serverRoot}/get_reference_files`, {
      headers: authHeaders,
      signal: AbortSignal.timeout(7000),
    });
    const refCt = refRes.headers.get('content-type') || '';
    const parsedRefs =
      refRes.ok && refCt.includes('json')
        ? await refRes.json().catch(() => null)
        : null;
    if (Array.isArray(parsedRefs)) {
      detectedChatterboxV2 = true;
      const refList = parsedRefs as string[];
      let chosenRef = '';

      if (wavBuffer && wavName) {
        const existingMatch = refList.find(
          (f) => f.toLowerCase() === wavName.toLowerCase()
        );
        if (existingMatch) {
          chosenRef = existingMatch;
        } else {
          const uploadForm = new FormData();
          const arrayBuf = wavBuffer.buffer.slice(
            wavBuffer.byteOffset,
            wavBuffer.byteOffset + wavBuffer.byteLength
          ) as ArrayBuffer;
          uploadForm.append(
            'files',
            new Blob([arrayBuf], { type: 'audio/wav' }),
            wavName
          );
          const upRes = await fetch(`${serverRoot}/upload_reference`, {
            method: 'POST',
            headers: authHeaders,
            body: uploadForm,
            signal: AbortSignal.timeout(30000),
          });
          if (upRes.ok) {
            chosenRef = wavName;
          }
        }
      } else if (params.voice) {
        const directRef = refList.find(
          (f) =>
            f.toLowerCase() === params.voice.toLowerCase() ||
            f.toLowerCase() === `${params.voice.toLowerCase()}.wav`
        );
        if (directRef) chosenRef = directRef;
      }

      const ttsPayload: Record<string, unknown> = {
        text: params.text,
        output_format: 'wav',
        exaggeration,
        cfg_weight: cfgWeight,
        speed_factor: speed,
        language: 'es',
        split_text: true,
        chunk_size: 220,
      };

      if (chosenRef) {
        ttsPayload.voice_mode = 'clone';
        ttsPayload.reference_audio_filename = chosenRef;
      } else {
        const predRes = await fetch(`${serverRoot}/get_predefined_voices`, {
          headers: authHeaders,
          signal: AbortSignal.timeout(7000),
        }).catch(() => null);
        const predList = predRes?.ok
          ? ((await predRes.json().catch(() => [])) as Array<{
              display_name?: string;
              filename?: string;
            }>)
          : [];
        const predMatch =
          predList.find(
            (v) =>
              v.filename?.toLowerCase() === params.voice.toLowerCase() ||
              v.display_name?.toLowerCase() === params.voice.toLowerCase()
          ) ||
          predList.find((v) =>
            /elena|olivia|abigail|gianna/i.test(v.filename || '')
          ) ||
          predList[0];

        if (predMatch?.filename) {
          ttsPayload.voice_mode = 'predefined';
          ttsPayload.predefined_voice_id = predMatch.filename;
        } else if (refList[0]) {
          ttsPayload.voice_mode = 'clone';
          ttsPayload.reference_audio_filename = refList[0];
        }
      }

      const upstream = await fetch(`${serverRoot}/tts`, {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
          Accept: 'audio/wav, audio/mpeg, audio/*',
        },
        body: JSON.stringify(ttsPayload),
        signal: AbortSignal.timeout(120000),
      });

      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => '');
        throw new Error(
          `Chatterbox devolvió HTTP ${upstream.status}${errText ? `: ${errText.slice(0, 300)}` : ''}`
        );
      }

      const contentType = upstream.headers.get('content-type') || 'audio/wav';
      if (contentType.includes('text/html')) {
        throw new Error(
          'La URL de Chatterbox devolvió HTML en lugar de audio.'
        );
      }

      const audioBuffer = Buffer.from(await upstream.arrayBuffer());
      return {
        audioBuffer,
        contentType: contentType.includes('audio') ? contentType : 'audio/wav',
        wavUsed:
          chosenRef ||
          (ttsPayload.predefined_voice_id as string) ||
          params.voice ||
          'chatterbox',
      };
    }
  } catch (err) {
    if (detectedChatterboxV2) {
      if (
        err instanceof Error &&
        (err.name === 'TimeoutError' || /aborted|timed out/i.test(err.message))
      ) {
        throw new Error(
          'Chatterbox tardó más de 120s en responder (procesando en CPU o frase muy larga).'
        );
      }
      throw err;
    }
  }

  // Native support for VozSur Studio / Render endpoints (e.g. https://tts-delivery.onrender.com)
  let detectedVozSur = false;
  try {
    const healthRes = await fetch(`${serverRoot}/api/health`, {
      headers: authHeaders,
      signal: AbortSignal.timeout(10000),
    });
    if (healthRes.ok) {
      const healthData = (await healthRes.json().catch(() => null)) as {
        modelTts?: string;
        elevenlabsConfigured?: boolean;
        chatterboxConfigured?: boolean;
        chatterboxBackend?: string;
      } | null;
      if (
        healthData &&
        (typeof healthData.chatterboxBackend === 'string' ||
          typeof healthData.modelTts === 'string' ||
          typeof healthData.elevenlabsConfigured === 'boolean')
      ) {
        detectedVozSur = true;
        const voicesRes = await fetch(`${serverRoot}/api/voices`, {
          headers: authHeaders,
          signal: AbortSignal.timeout(8000),
        }).catch(() => null);
        const voicesJson = voicesRes?.ok
          ? ((await voicesRes.json().catch(() => null)) as {
              voices?: Array<{
                id?: string;
                name?: string;
                sampleAudioUrl?: string;
              }>;
            } | null)
          : null;
        const voicesList = voicesJson?.voices || [];
        const targetLower = params.voice.toLowerCase();
        const matchedVoice =
          voicesList.find(
            (v) =>
              v.id?.toLowerCase() === targetLower ||
              v.name?.toLowerCase() === targetLower
          ) || voicesList[0];

        const parseVozSurClip = async (
          resp: globalThis.Response,
          voiceLabel?: string
        ): Promise<{ audioBuffer: Buffer; contentType: string; wavUsed: string }> => {
          const ct = resp.headers.get('content-type') || '';
          if (ct.includes('audio')) {
            return {
              audioBuffer: Buffer.from(await resp.arrayBuffer()),
              contentType: ct,
              wavUsed: voiceLabel || matchedVoice?.id || params.voice || 'render',
            };
          }
          const json = (await resp.json().catch(() => ({}))) as {
            error?: string;
            code?: string;
            clip?: { audioUrl?: string };
            audioUrl?: string;
            audioBase64?: string;
            audio?: string;
          };
          if (!resp.ok) {
            throw new Error(json.error || `HTTP ${resp.status}`);
          }
          const clipUrl = json.clip?.audioUrl || json.audioUrl;
          if (clipUrl) {
            const fullUrl = clipUrl.startsWith('http')
              ? clipUrl
              : `${serverRoot}${clipUrl.startsWith('/') ? '' : '/'}${clipUrl}`;
            const audioRes = await fetch(fullUrl, {
              headers: authHeaders,
              signal: AbortSignal.timeout(30000),
            });
            if (!audioRes.ok) {
              throw new Error(`No se pudo descargar audio de Render (HTTP ${audioRes.status}).`);
            }
            return {
              audioBuffer: Buffer.from(await audioRes.arrayBuffer()),
              contentType: audioRes.headers.get('content-type') || 'audio/wav',
              wavUsed: voiceLabel || matchedVoice?.id || params.voice || 'render',
            };
          }
          const b64 = json.audioBase64 || json.audio;
          if (b64) {
            return {
              audioBuffer: Buffer.from(b64, 'base64'),
              contentType: 'audio/wav',
              wavUsed: voiceLabel || matchedVoice?.id || params.voice || 'render',
            };
          }
          throw new Error(json.error || 'Render no devolvió audio.');
        };

        const isKnownRenderVoice = voicesList.some(
          (v) =>
            v.id?.toLowerCase() === targetLower ||
            v.name?.toLowerCase() === targetLower
        );
        const explicitElevenVoiceId =
          !isKnownRenderVoice && isElevenLabsVoiceId(params.voice)
            ? params.voice.trim()
            : !wavBuffer && !isKnownRenderVoice && !params.voice.toLowerCase().startsWith('clone-')
              ? process.env.ELEVENLABS_VOICE_ID?.trim() || ''
              : '';

        // 1. Render ElevenLabs route (when an ElevenLabs voice_id is assigned and Render has ElevenLabs active)
        if (healthData.elevenlabsConfigured && explicitElevenVoiceId) {
          const primaryModelId =
            process.env.ELEVENLABS_MODEL_ID?.trim() || 'eleven_multilingual_v2';
          const candidateModels =
            primaryModelId === 'eleven_multilingual_v2'
              ? ['eleven_multilingual_v2']
              : [primaryModelId, 'eleven_multilingual_v2'];
          let elRes: globalThis.Response | null = null;
          for (const modelId of candidateModels) {
            elRes = await fetch(`${serverRoot}/api/tts/elevenlabs`, {
              method: 'POST',
              headers: {
                ...authHeaders,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                voiceId: explicitElevenVoiceId,
                modelId,
                text: params.text,
                voiceSettings: {
                  stability: Math.min(0.9, Math.max(0.2, 1.0 - cfgWeight * 0.45)),
                  similarity_boost: Math.min(0.95, Math.max(0.5, 0.5 + cfgWeight * 0.45)),
                  style: Math.min(1.0, Math.max(0.0, exaggeration * 0.7)),
                },
              }),
              signal: AbortSignal.timeout(45000),
            });
            if (elRes.ok || ![400, 404, 422].includes(elRes.status)) {
              break;
            }
          }
          if (elRes) {
            return await parseVozSurClip(elRes, `render-elevenlabs:${explicitElevenVoiceId}`);
          }
        }

        // 2. Render Chatterbox route (auto-uploads local .wav via /api/voices/clone once and caches voiceId)
        if (healthData.chatterboxConfigured) {
          let renderChatterboxVoiceId = '';
          if (wavBuffer && wavName) {
            const cacheKey = `${serverRoot}|${wavName}|${mtimeMs}`;
            const cachedId = renderClonedVoiceCache.get(cacheKey);
            const wavBase = wavName.replace(/\.wav$/i, '').toLowerCase();
            const existingRemote = cachedId
              ? voicesList.find((v) => v.id === cachedId && Boolean(v.sampleAudioUrl))
              : voicesList.find(
                  (v) =>
                    Boolean(v.sampleAudioUrl) &&
                    (v.id?.toLowerCase() === wavBase || v.name?.toLowerCase() === wavBase)
                );

            if (existingRemote?.id) {
              renderChatterboxVoiceId = existingRemote.id;
              renderClonedVoiceCache.set(cacheKey, existingRemote.id);
            } else {
              const cloneRes = await fetch(`${serverRoot}/api/voices/clone`, {
                method: 'POST',
                headers: {
                  ...authHeaders,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                  wavOnly: true,
                  cloningEngine: 'chatterbox',
                  name: wavName.replace(/\.wav$/i, ''),
                  chatterboxSettings: {
                    exaggeration,
                    cfgWeight,
                    temperature: 0.7,
                    language: 'es',
                  },
                  sampleFilename: wavName,
                  sampleBase64: wavBuffer.toString('base64'),
                  sampleMimeType: 'audio/wav',
                }),
                signal: AbortSignal.timeout(45000),
              });
              const cloneData = (await cloneRes.json().catch(() => ({}))) as {
                error?: string;
                voice?: { id?: string };
              };
              if (cloneRes.ok && cloneData.voice?.id) {
                renderChatterboxVoiceId = cloneData.voice.id;
                renderClonedVoiceCache.set(cacheKey, cloneData.voice.id);
              } else if (cloneData.error) {
                throw new Error(`Render no pudo registrar ${wavName}: ${cloneData.error}`);
              }
            }
          }

          if (!renderChatterboxVoiceId) {
            const clonedVoice =
              voicesList.find((v) => v.sampleAudioUrl && v.id === matchedVoice?.id) ||
              voicesList.find((v) => Boolean(v.sampleAudioUrl));
            renderChatterboxVoiceId = clonedVoice?.id || '';
          }

          if (renderChatterboxVoiceId) {
            const cbRes = await fetch(`${serverRoot}/api/tts/chatterbox`, {
              method: 'POST',
              headers: {
                ...authHeaders,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                voiceId: renderChatterboxVoiceId,
                text: params.text,
                chatterboxSettings: {
                  exaggeration,
                  cfgWeight,
                  temperature: 0.7,
                  language: 'es',
                },
              }),
              signal: AbortSignal.timeout(120000),
            });
            try {
              return await parseVozSurClip(
                cbRes,
                `render-chatterbox-${healthData.chatterboxBackend || 'replicate'}:${wavName || renderChatterboxVoiceId}`
              );
            } catch (cbErr) {
              const detail = cbErr instanceof Error ? cbErr.message : String(cbErr);
              if (
                healthData.chatterboxBackend === 'self_hosted' &&
                /fetch failed/i.test(detail)
              ) {
                throw new Error(
                  `Render está usando chatterboxBackend="self_hosted" con CHATTERBOX_API_URL inalcanzable ("${detail}"). Borra CHATTERBOX_API_URL en Render para que active el módulo de Replicate.`
                );
              }
              throw cbErr;
            }
          }
        }

        // 3. Fallback to Render /api/tts/single
        const singleRes = await fetch(`${serverRoot}/api/tts/single`, {
          method: 'POST',
          headers: {
            ...authHeaders,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            voiceId: matchedVoice?.id || 'camila-ar',
            text: params.text,
            includePauses: true,
          }),
          signal: AbortSignal.timeout(45000),
        });
        try {
          return await parseVozSurClip(singleRes, `render:${matchedVoice?.id || 'camila-ar'}`);
        } catch (singleErr) {
          const detail =
            singleErr instanceof Error ? singleErr.message : String(singleErr);
          const prefix = healthData.chatterboxConfigured
            ? 'Render falló al sintetizar'
            : 'Render tiene Chatterbox sin configurar (chatterboxConfigured: false) y su endpoint de voz devolvió';
          throw new Error(`${prefix}: ${detail}`);
        }
      }
    }
  } catch (err) {
    if (detectedVozSur) {
      throw err;
    }
  }

  const tryMultipartTts = async (target: string): Promise<globalThis.Response> => {
    const form = new FormData();
    form.set('text', params.text);
    form.set('text_input', params.text);
    form.set('exaggeration', String(exaggeration));
    form.set('cfg_weight', String(cfgWeight));
    form.set('speed_factor', String(speed));
    if (wavBuffer && wavName) {
      const arrayBuf = wavBuffer.buffer.slice(
        wavBuffer.byteOffset,
        wavBuffer.byteOffset + wavBuffer.byteLength
      ) as ArrayBuffer;
      const blob = new Blob([arrayBuf], { type: 'audio/wav' });
      form.set('audio_prompt', blob, wavName);
      form.set('voice_file', blob, wavName);
    } else if (params.voice) {
      form.set('voice', params.voice);
    }

    return fetch(target, {
      method: 'POST',
      headers: {
        ...authHeaders,
        Accept: 'audio/wav, audio/mpeg, audio/*',
      },
      body: form,
      signal: AbortSignal.timeout(120000),
    });
  };

  const tryJsonSpeech = async (target: string): Promise<globalThis.Response> => {
    const payload: Record<string, unknown> = {
      model: 'chatterbox',
      input: params.text,
      text: params.text,
      voice: wavName || params.voice || 'Elena.wav',
      exaggeration,
      cfg_weight: cfgWeight,
      speed,
      speed_factor: speed,
      language: 'es',
      output_format: 'wav',
      response_format: 'wav',
    };
    if (wavBuffer) {
      payload.audio_prompt_base64 = wavBuffer.toString('base64');
      payload.voice_wav_filename = wavName;
    }

    return fetch(target, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
        Accept: 'audio/wav, audio/mpeg, audio/*',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(120000),
    });
  };

  let upstream: globalThis.Response;
  if (isOpenAiSpeechPath) {
    upstream = await tryJsonSpeech(baseStr);
  } else if (isExplicitTtsPath) {
    upstream = await tryMultipartTts(baseStr);
    if ([400, 415, 422].includes(upstream.status)) {
      const retry = await tryJsonSpeech(baseStr);
      if (retry.ok) upstream = retry;
    }
  } else {
    upstream = await tryMultipartTts(`${baseStr}/tts`);
    if ([400, 415, 422].includes(upstream.status)) {
      const retryJsonTts = await tryJsonSpeech(`${baseStr}/tts`);
      if (retryJsonTts.ok) upstream = retryJsonTts;
    }
    if (!upstream.ok && [404, 405, 400, 415, 422].includes(upstream.status)) {
      const retryOpenAi = await tryJsonSpeech(`${baseStr}/v1/audio/speech`);
      if (retryOpenAi.ok) {
        upstream = retryOpenAi;
      } else if (retryOpenAi.status !== 404) {
        upstream = retryOpenAi;
      }
    }
    if (!upstream.ok && [404, 405].includes(upstream.status)) {
      const retryApiTts = await tryMultipartTts(`${baseStr}/api/tts`);
      if (retryApiTts.ok) upstream = retryApiTts;
    }
  }

  if (!upstream.ok) {
    const errText = await upstream.text().catch(() => '');
    throw new Error(
      `Chatterbox devolvió HTTP ${upstream.status}${errText ? `: ${errText.slice(0, 300)}` : ''}`
    );
  }

  const contentType = upstream.headers.get('content-type') || 'audio/wav';
  if (contentType.includes('text/html')) {
    throw new Error(
      'La URL de Chatterbox devolvió HTML en lugar de audio. Verifica la URL del servicio.'
    );
  }

  const audioBuffer = Buffer.from(await upstream.arrayBuffer());
  return {
    audioBuffer,
    contentType: contentType.includes('audio') ? contentType : 'audio/wav',
    wavUsed: wavName || params.voice || 'default',
  };
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fe80:') ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('::ffff:127.') ||
      lower.startsWith('::ffff:10.') ||
      lower.startsWith('::ffff:192.168.') ||
      lower.startsWith('::ffff:169.254.')
    ) {
      return true;
    }
    return false;
  }
  return true;
}

function isBlockedMetadataIp(ip: string): boolean {
  const lower = ip.toLowerCase();
  return (
    lower.startsWith('169.254.') ||
    lower.startsWith('::ffff:169.254.') ||
    lower.startsWith('fe80:') ||
    lower === '0.0.0.0' ||
    lower === '::'
  );
}

async function validateExternalUrl(
  rawUrl: string,
  trustedEnvUrl?: string
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Formato de URL inválido.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('La URL debe empezar con http:// o https://');
  }

  if (trustedEnvUrl && rawUrl.trim() === trustedEnvUrl.trim()) {
    return parsed;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'metadata.google.internal') {
    throw new Error('Host de metadata no permitido.');
  }
  if (net.isIP(hostname)) {
    if (isBlockedMetadataIp(hostname)) {
      throw new Error('IP de metadata no permitida.');
    }
    return parsed;
  }
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === 'host.docker.internal'
  ) {
    return parsed;
  }
  try {
    const records = await dns.lookup(hostname, { all: true });
    if (!records.length) {
      throw new Error('No se pudo resolver el dominio de la URL.');
    }
    for (const record of records) {
      if (isBlockedMetadataIp(record.address)) {
        throw new Error('La URL apunta a una IP no permitida.');
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('no permitida')) {
      throw err;
    }
    throw new Error('No se pudo resolver el servidor externo.');
  }
  return parsed;
}

function applyMacros(text: string, charName: string, userName: string): string {
  return text
    .replace(/\{\{char\}\}/gi, charName)
    .replace(/\{\{user\}\}/gi, userName);
}

interface IncomingMessage {
  role: 'user' | 'assistant';
  content: string;
}

interface IncomingCharacter {
  name?: string;
  description?: string;
  personality?: string;
  scenario?: string;
  exampleDialogue?: string;
  systemPrompt?: string;
}

interface IncomingLoreEntry {
  name?: string;
  keys?: string[];
  content?: string;
  enabled?: boolean;
}

interface ChatRequestBody {
  provider?: 'gemini' | 'custom';
  model?: string;
  customBaseUrl?: string;
  temperature?: number;
  maxTokens?: number;
  globalSystemPrompt?: string;
  postHistoryNote?: string;
  continueMode?: boolean;
  character?: IncomingCharacter;
  userPersona?: { name?: string; description?: string };
  worldName?: string;
  worldDescription?: string;
  worldInfo?: IncomingLoreEntry[];
  messages?: IncomingMessage[];
}

function buildPostHistoryNote(body: ChatRequestBody): string {
  const raw = body.postHistoryNote?.trim();
  if (!raw) return '';
  const charName = (body.character?.name || 'Personaje').trim();
  const userName = (body.userPersona?.name || 'admin').trim();
  return applyMacros(raw, charName, userName);
}

function buildSystemInstruction(body: ChatRequestBody): string {
  const charName = (body.character?.name || 'Personaje').trim();
  const userName = (body.userPersona?.name || 'admin').trim();
  const parts: string[] = [];

  if (body.globalSystemPrompt?.trim()) {
    parts.push(applyMacros(body.globalSystemPrompt.trim(), charName, userName));
  }
  if (body.character?.systemPrompt?.trim()) {
    parts.push(applyMacros(body.character.systemPrompt.trim(), charName, userName));
  }

  parts.push(`Nombre del personaje ({{char}}): ${charName}`);
  parts.push(`Nombre del usuario ({{user}}): ${userName}`);

  if (body.character?.description?.trim()) {
    parts.push(
      `Descripción:\n${applyMacros(body.character.description.trim(), charName, userName)}`
    );
  }
  if (body.character?.personality?.trim()) {
    parts.push(
      `Personalidad:\n${applyMacros(body.character.personality.trim(), charName, userName)}`
    );
  }
  if (body.character?.scenario?.trim()) {
    parts.push(
      `Escenario actual:\n${applyMacros(body.character.scenario.trim(), charName, userName)}`
    );
  }
  if (body.userPersona?.description?.trim()) {
    parts.push(
      `Sobre ${userName}:\n${applyMacros(body.userPersona.description.trim(), charName, userName)}`
    );
  }

  if (body.worldName?.trim()) {
    const worldHeader = [`Mundo activo: ${body.worldName.trim()}`];
    if (body.worldDescription?.trim()) {
      worldHeader.push(
        applyMacros(body.worldDescription.trim(), charName, userName)
      );
    }
    parts.push(worldHeader.join('\n'));
  }

  const recentText = (body.messages || [])
    .slice(-8)
    .map((m) => m.content.toLowerCase())
    .join('\n');

  const enabledEntries = (body.worldInfo || []).filter(
    (entry) => entry.enabled && entry.content?.trim()
  );

  // Match keyword-triggered entries AND always include up to 2 foundational world entries if none matched
  let activeLore = enabledEntries.filter((entry) => {
    const keys = (entry.keys || [])
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);
    return keys.some((key) => recentText.includes(key));
  });

  if (activeLore.length === 0 && enabledEntries.length > 0) {
    activeLore = enabledEntries.slice(0, 2);
  }

  if (activeLore.length > 0) {
    const loreText = activeLore
      .map(
        (e) =>
          `- ${e.name || 'Dato del mundo'}: ${applyMacros(e.content || '', charName, userName)}`
      )
      .join('\n');
    parts.push(`Datos del Mundo:\n${loreText}`);
  }

  if (body.character?.exampleDialogue?.trim()) {
    parts.push(
      `Ejemplo de diálogo:\n${applyMacros(body.character.exampleDialogue.trim(), charName, userName)}`
    );
  }

  return parts.join('\n\n');
}

function writeSseEvent(res: Response, payload: Record<string, unknown>): void {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

async function handleGeminiChat(
  res: Response,
  model: string,
  systemInstruction: string,
  messages: IncomingMessage[],
  continueMode: boolean,
  postHistoryNote = '',
  temperature = 0.85
): Promise<void> {
  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      error:
        'GEMINI_API_KEY no está configurada en el servidor. Agrégala en Secrets o en las variables de Render.',
    });
    return;
  }

  const allowedModels = new Set(['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-2.5-flash']);
  const primaryModel = allowedModels.has(model) ? model : 'gemini-4-hydrogen';
  const fallbackChain = [
    primaryModel,
    'gemini-3.1-flash-lite',
    'gemini-2.5-flash',
  ].filter((m, idx, arr) => arr.indexOf(m) === idx);

  const contents = messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));

  if (continueMode || contents.length === 0) {
    const continueCue =
      '(Continúa la escena de manera natural en personaje sin repetir líneas anteriores.)';
    contents.push({
      role: 'user',
      parts: [
        {
          text: postHistoryNote ? `${postHistoryNote}\n\n${continueCue}` : continueCue,
        },
      ],
    });
  } else if (postHistoryNote) {
    contents.push({
      role: 'user',
      parts: [{ text: postHistoryNote }],
    });
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');

  let lastErrorMessage = 'Error al generar respuesta.';
  for (const candidateModel of fallbackChain) {
    let emittedToken = false;
    try {
      const stream = await ai.models.generateContentStream({
        model: candidateModel,
        contents,
        config: {
          systemInstruction,
          temperature: Math.min(2, Math.max(0, temperature)),
        },
      });

      for await (const chunk of stream) {
        if (chunk.text) {
          emittedToken = true;
          writeSseEvent(res, { token: chunk.text });
        }
      }
      writeSseEvent(res, { done: true, model: candidateModel });
      res.end();
      return;
    } catch (err) {
      lastErrorMessage = err instanceof Error ? err.message : 'Error al generar respuesta.';
      const isRetryable =
        !emittedToken &&
        (lastErrorMessage.includes('503') ||
          lastErrorMessage.includes('UNAVAILABLE') ||
          lastErrorMessage.includes('429') ||
          lastErrorMessage.includes('high demand'));
      if (!isRetryable) {
        break;
      }
    }
  }

  if (!res.headersSent) {
    res.status(500).json({ error: lastErrorMessage });
  } else {
    writeSseEvent(res, { error: lastErrorMessage });
    res.end();
  }
}

async function handleCustomChat(
  res: Response,
  body: ChatRequestBody,
  systemInstruction: string,
  messages: IncomingMessage[],
  continueMode: boolean,
  postHistoryNote = ''
): Promise<void> {
  const rawBase =
    body.customBaseUrl?.trim() || process.env.CUSTOM_CHAT_BASE_URL?.trim() || '';
  if (!rawBase) {
    res.status(400).json({
      error:
        'Falta la URL del servidor de chat (ej. http://127.0.0.1:11434/v1 para Ollama).',
    });
    return;
  }

  let validatedBase: URL;
  try {
    validatedBase = await validateExternalUrl(
      rawBase,
      process.env.CUSTOM_CHAT_BASE_URL
    );
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'URL del chat inválida.',
    });
    return;
  }

  const normalized = validatedBase.toString().replace(/\/+$/, '');
  const isNativeOllamaChat = normalized.endsWith('/api/chat');
  const targetUrl = isNativeOllamaChat || normalized.endsWith('/chat/completions')
    ? normalized
    : normalized.endsWith('/v1')
      ? `${normalized}/chat/completions`
      : `${normalized}/v1/chat/completions`;

  const modelName =
    body.model?.trim() || process.env.CUSTOM_CHAT_MODEL?.trim() || 'qwen-uncensored';
  const apiKey = process.env.CUSTOM_CHAT_API_KEY?.trim() || '';

  const openAiMessages: Array<{
    role: 'system' | 'user' | 'assistant';
    content: string;
  }> = [
    { role: 'system', content: systemInstruction },
    ...messages.map((m) => ({
      role: m.role,
      content: m.content,
    })),
  ];

  if (postHistoryNote) {
    openAiMessages.push({
      role: 'system',
      content: postHistoryNote,
    });
  }

  if (continueMode) {
    openAiMessages.push({
      role: 'user',
      content: '(Continúa la escena de manera natural en personaje sin repetir líneas anteriores.)',
    });
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const temperature =
    typeof body.temperature === 'number'
      ? Math.min(2, Math.max(0, body.temperature))
      : 0.85;
  const maxTokens =
    typeof body.maxTokens === 'number'
      ? Math.min(4096, Math.max(64, body.maxTokens))
      : 900;

  const requestBody = isNativeOllamaChat
    ? {
        model: modelName,
        messages: openAiMessages,
        stream: true,
        options: {
          temperature,
          top_p: 0.9,
          repeat_penalty: 1.12,
          num_ctx: 8192,
          num_predict: maxTokens,
        },
      }
    : {
        model: modelName,
        messages: openAiMessages,
        temperature,
        top_p: 0.9,
        max_tokens: maxTokens,
        stream: true,
      };

  try {
    const upstream = await fetch(targetUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(requestBody),
    });

    if (!upstream.ok) {
      const errText = await upstream.text();
      res.status(upstream.status).json({
        error: `El servidor de chat (${modelName}) devolvió ${upstream.status}: ${errText.slice(0, 300)}`,
      });
      return;
    }

    const contentType = upstream.headers.get('content-type') || '';
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');

    if (contentType.includes('application/json')) {
      const data = (await upstream.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        message?: { content?: string };
      };
      const text =
        data.choices?.[0]?.message?.content || data.message?.content || '';
      if (text) {
        writeSseEvent(res, { token: text });
      } else {
        writeSseEvent(res, {
          error: `El modelo "${modelName}" devolvió una respuesta vacía.`,
        });
      }
      writeSseEvent(res, { done: true, model: modelName });
      res.end();
      return;
    }

    if (!upstream.body) {
      writeSseEvent(res, { error: 'Stream vacío desde el servidor de chat.' });
      res.end();
      return;
    }

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let receivedTokens = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        const dataPart = line.startsWith('data:') ? line.slice(5).trim() : line;
        if (!dataPart || dataPart === '[DONE]') continue;
        try {
          const parsed = JSON.parse(dataPart) as {
            choices?: Array<{
              delta?: { content?: string };
              message?: { content?: string };
            }>;
            message?: { content?: string };
            response?: string;
            error?: string;
          };
          if (parsed.error) {
            writeSseEvent(res, { error: parsed.error });
            res.end();
            return;
          }
          const token =
            parsed.choices?.[0]?.delta?.content ??
            parsed.choices?.[0]?.message?.content ??
            parsed.message?.content ??
            parsed.response ??
            '';
          if (token) {
            receivedTokens += 1;
            writeSseEvent(res, { token });
          }
        } catch {
          // Ignore keepalive chunks
        }
      }
    }

    if (receivedTokens === 0) {
      writeSseEvent(res, {
        error: `El modelo "${modelName}" terminó sin emitir texto.`,
      });
    } else {
      writeSseEvent(res, { done: true, model: modelName });
    }
    res.end();
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'No se pudo conectar al modelo de chat.';
    if (!res.headersSent) {
      res.status(502).json({ error: message });
    } else {
      writeSseEvent(res, { error: message });
      res.end();
    }
  }
}

async function startServer(): Promise<void> {
  ensureDataDirs();
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '25mb' }));

  const configuredOrigins = new Set(
    (process.env.ALLOWED_ORIGINS || '*')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );

  const isAllowedBridgeCorsOrigin = (origin: string | undefined): boolean => {
    if (!origin) return false;
    if (
      configuredOrigins.has('*') ||
      origin === 'http://127.0.0.1:8000' ||
      origin === 'http://localhost:8000' ||
      configuredOrigins.has(origin)
    ) {
      return true;
    }
    try {
      const u = new URL(origin);
      return (
        u.protocol === 'http:' &&
        u.port === '8000' &&
        net.isIPv4(u.hostname) &&
        isPrivateIp(u.hostname)
      );
    } catch {
      return false;
    }
  };

  const applyBridgeCors = (req: Request, res: Response): void => {
    const origin = req.headers.origin;
    if (configuredOrigins.has('*')) {
      res.setHeader('Access-Control-Allow-Origin', origin || '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, x-api-key, X-Telegram-Init-Data'
      );
      res.setHeader('Access-Control-Expose-Headers', '*');
      res.setHeader('Vary', 'Origin');
      return;
    }
    if (isAllowedBridgeCorsOrigin(origin) && origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, x-api-key, X-Telegram-Init-Data'
      );
      res.setHeader('Access-Control-Expose-Headers', '*');
      res.setHeader('Vary', 'Origin');
    }
  };

  interface VerifiedTelegramUser {
    id: number;
    first_name?: string;
    username?: string;
  }

  const getAllowedTelegramUserIds = (): string[] =>
    (process.env.TELEGRAM_ALLOWED_USER_IDS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

  const verifyTelegramInitData = (
    rawInitData: string
  ): { ok: true; user: VerifiedTelegramUser } | { ok: false; status: number; error: string } => {
    const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
    if (!botToken) {
      return { ok: false, status: 400, error: 'TELEGRAM_BOT_TOKEN no configurado.' };
    }
    const params = new URLSearchParams(rawInitData);
    const hash = params.get('hash') || '';
    if (!hash) {
      return { ok: false, status: 401, error: 'Falta hash de Telegram initData.' };
    }

    const pairs: string[] = [];
    params.forEach((value, key) => {
      if (key !== 'hash') {
        pairs.push(`${key}=${value}`);
      }
    });
    pairs.sort();
    const dataCheckString = pairs.join('\n');

    const secretKey = crypto
      .createHmac('sha256', 'WebAppData')
      .update(botToken)
      .digest();
    const computedHash = crypto
      .createHmac('sha256', secretKey)
      .update(dataCheckString)
      .digest('hex');

    const a = Buffer.from(computedHash, 'hex');
    const b = Buffer.from(hash, 'hex');
    if (a.length !== b.length || a.length === 0 || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, status: 401, error: 'Firma de Telegram Mini App inválida.' };
    }

    const rawUser = params.get('user');
    if (!rawUser) {
      return { ok: false, status: 401, error: 'Falta el usuario en Telegram initData.' };
    }
    try {
      const user = JSON.parse(rawUser) as VerifiedTelegramUser;
      if (!user?.id) {
        return { ok: false, status: 401, error: 'Usuario de Telegram inválido.' };
      }
      const allowed = getAllowedTelegramUserIds();
      if (allowed.length > 0 && !allowed.includes(String(user.id))) {
        return { ok: false, status: 403, error: 'Tu usuario de Telegram no está autorizado en esta Mini App.' };
      }
      return { ok: true, user };
    } catch {
      return { ok: false, status: 401, error: 'Datos de usuario de Telegram inválidos.' };
    }
  };

  const resolveTelegramContext = (
    req: Request,
    res: Response
  ): { allowed: true; telegramUserId?: number } | { allowed: false } => {
    const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
    const allowedIds = getAllowedTelegramUserIds();
    const rawInitData =
      typeof req.headers['x-telegram-init-data'] === 'string'
        ? req.headers['x-telegram-init-data'].trim()
        : '';

    if (!botToken) {
      return { allowed: true };
    }

    if (!rawInitData) {
      if (allowedIds.length > 0) {
        res.status(403).json({
          error: 'Acceso restringido: abre la app desde tu bot autorizado de Telegram.',
        });
        return { allowed: false };
      }
      return { allowed: true };
    }

    const verified = verifyTelegramInitData(rawInitData);
    if (!verified.ok) {
      res.status(verified.status).json({ error: verified.error });
      return { allowed: false };
    }
    return { allowed: true, telegramUserId: verified.user.id };
  };

  const getScopedFiles = (telegramUserId?: number) => {
    if (!telegramUserId) {
      return { workspaceFile: WORKSPACE_FILE, settingsFile: SETTINGS_FILE };
    }
    const workspaceFile = path.join(TELEGRAM_DATA_DIR, `workspace-${telegramUserId}.json`);
    const settingsFile = path.join(TELEGRAM_DATA_DIR, `settings-${telegramUserId}.json`);
    const allowedIds = getAllowedTelegramUserIds();
    if (
      allowedIds.length === 1 &&
      allowedIds[0] === String(telegramUserId) &&
      !fs.existsSync(workspaceFile) &&
      fs.existsSync(WORKSPACE_FILE)
    ) {
      fs.copyFileSync(WORKSPACE_FILE, workspaceFile);
    }
    if (
      allowedIds.length === 1 &&
      allowedIds[0] === String(telegramUserId) &&
      !fs.existsSync(settingsFile) &&
      fs.existsSync(SETTINGS_FILE)
    ) {
      fs.copyFileSync(SETTINGS_FILE, settingsFile);
    }
    return { workspaceFile, settingsFile };
  };

  app.use('/api', (req: Request, res: Response, next) => {
    if (req.path === '/health' || req.method === 'OPTIONS') {
      next();
      return;
    }
    if (
      req.path.startsWith('/wav-voices/file/') ||
      req.path.startsWith('/avatars/file/')
    ) {
      next();
      return;
    }
    const ctx = resolveTelegramContext(req, res);
    if (!ctx.allowed) return;
    res.locals.telegramUserId = ctx.telegramUserId;
    next();
  });

  const sendHealth = (req: Request, res: Response): void => {
    applyBridgeCors(req, res);
    const chatterboxUrl = getConfiguredChatterboxUrl();
    res.json({
      ok: true,
      service: 'sillytavern-voice',
      node: process.version,
      hasGeminiKey: Boolean(getGeminiClient()),
      hasGeminiTtsKey: Boolean(getGeminiTtsClient()),
      hasElevenLabsKey: Boolean(getElevenLabsApiKey()),
      hasChatterboxUrl: Boolean(chatterboxUrl),
      chatterboxUrlConfigured: chatterboxUrl,
      hasCustomChatKey: Boolean(process.env.CUSTOM_CHAT_API_KEY?.trim()),
      hasTtsApiKey: Boolean(process.env.TTS_API_KEY?.trim()),
      defaultTtsEngine: getDefaultTtsEngine(),
      defaultVoice: process.env.DEFAULT_VOICE?.trim() || 'camila-ar',
      wavCount: listWavVoices().length,
    });
  };

  app.get('/health', sendHealth);
  app.get('/api/health', sendHealth);

  // Unified Workspace JSON persistence (1 single file on server, scoped per Telegram user when verified)
  app.get('/api/workspace', (_req: Request, res: Response) => {
    try {
      const { workspaceFile } = getScopedFiles(
        res.locals.telegramUserId as number | undefined
      );
      if (!fs.existsSync(workspaceFile)) {
        res.json({ workspace: null });
        return;
      }
      const raw = fs.readFileSync(workspaceFile, 'utf-8');
      res.json({ workspace: JSON.parse(raw) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo leer workspace.json',
      });
    }
  });

  app.put('/api/workspace', (req: Request, res: Response) => {
    try {
      ensureDataDirs();
      const { workspaceFile } = getScopedFiles(
        res.locals.telegramUserId as number | undefined
      );
      const body = req.body;
      if (!body || typeof body !== 'object') {
        res.status(400).json({ error: 'El cuerpo del workspace JSON es inválido.' });
        return;
      }
      fs.writeFileSync(workspaceFile, JSON.stringify(body, null, 2), 'utf-8');
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo guardar workspace.json',
      });
    }
  });

  app.delete('/api/workspace', (_req: Request, res: Response) => {
    try {
      const { workspaceFile } = getScopedFiles(
        res.locals.telegramUserId as number | undefined
      );
      if (fs.existsSync(workspaceFile)) {
        fs.unlinkSync(workspaceFile);
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo borrar workspace.json',
      });
    }
  });

  app.get('/api/settings', (_req: Request, res: Response) => {
    try {
      const { settingsFile } = getScopedFiles(
        res.locals.telegramUserId as number | undefined
      );
      if (!fs.existsSync(settingsFile)) {
        res.json({ settings: null });
        return;
      }
      const raw = fs.readFileSync(settingsFile, 'utf-8');
      res.json({ settings: JSON.parse(raw) });
    } catch {
      res.json({ settings: null });
    }
  });

  app.put('/api/settings', (req: Request, res: Response) => {
    try {
      ensureDataDirs();
      const { settingsFile } = getScopedFiles(
        res.locals.telegramUserId as number | undefined
      );
      const body = req.body;
      if (!body || typeof body !== 'object') {
        res.status(400).json({ error: 'Configuración inválida.' });
        return;
      }
      fs.writeFileSync(settingsFile, JSON.stringify(body, null, 2), 'utf-8');
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo guardar settings.json',
      });
    }
  });

  // Chatterbox WAV voice reference library
  app.get('/api/wav-voices', (_req: Request, res: Response) => {
    try {
      res.json({ voices: listWavVoices() });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Error listando archivos .wav',
      });
    }
  });

  app.post('/api/wav-voices/upload', (req: Request, res: Response) => {
    try {
      ensureDataDirs();
      const body = (req.body || {}) as { filename?: string; base64?: string };
      if (!body.base64 || typeof body.base64 !== 'string') {
        res.status(400).json({ error: 'Falta el contenido base64 del archivo .wav.' });
        return;
      }
      const cleanedBase64 = body.base64.replace(/^data:[^;]+;base64,/, '').trim();
      const buf = Buffer.from(cleanedBase64, 'base64');
      if (buf.length < 100) {
        res.status(400).json({ error: 'El archivo .wav está vacío o es demasiado corto.' });
        return;
      }
      if (buf.length > 20 * 1024 * 1024) {
        res.status(400).json({ error: 'El archivo .wav supera el límite de 20 MB.' });
        return;
      }

      const filename = sanitizeWavFilename(body.filename || 'voz.wav');
      const fullPath = path.join(VOICES_DIR, filename);
      fs.writeFileSync(fullPath, buf);

      const stat = fs.statSync(fullPath);
      res.json({
        filename,
        sizeBytes: stat.size,
        updatedAt: stat.mtime.toISOString(),
        url: `/api/wav-voices/file/${encodeURIComponent(filename)}`,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Error al guardar el archivo .wav.',
      });
    }
  });

  app.get('/api/wav-voices/file/:filename', (req: Request, res: Response) => {
    const filename = sanitizeWavFilename(req.params.filename || '');
    const fullPath = path.join(VOICES_DIR, filename);
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ error: 'Archivo .wav no encontrado.' });
      return;
    }
    res.setHeader('Content-Type', 'audio/wav');
    res.sendFile(fullPath);
  });

  app.delete('/api/wav-voices/:filename', (req: Request, res: Response) => {
    const filename = sanitizeWavFilename(req.params.filename || '');
    const fullPath = path.join(VOICES_DIR, filename);
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
    res.json({ ok: true });
  });

  // Persistent avatar image uploads
  app.post('/api/avatars/upload', (req: Request, res: Response) => {
    try {
      ensureDataDirs();
      const body = (req.body || {}) as { filename?: string; base64?: string };
      if (!body.base64 || typeof body.base64 !== 'string') {
        res.status(400).json({ error: 'Falta el contenido de la imagen.' });
        return;
      }
      const cleanedBase64 = body.base64.replace(/^data:[^;]+;base64,/, '').trim();
      const buf = Buffer.from(cleanedBase64, 'base64');
      if (buf.length < 50) {
        res.status(400).json({ error: 'La imagen está vacía o dañada.' });
        return;
      }
      if (buf.length > 10 * 1024 * 1024) {
        res.status(400).json({ error: 'La imagen supera el límite de 10 MB.' });
        return;
      }

      const filename = sanitizeAvatarFilename(body.filename || 'avatar.png');
      const fullPath = path.join(AVATARS_DIR, filename);
      fs.writeFileSync(fullPath, buf);

      res.json({
        filename,
        url: `/api/avatars/file/${encodeURIComponent(filename)}`,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Error al guardar la imagen.',
      });
    }
  });

  app.get('/api/avatars/file/:filename', (req: Request, res: Response) => {
    const rawName = path.basename((req.params.filename || '').trim());
    if (!/^[a-z0-9_-]+\.(png|jpe?g|webp|gif)$/i.test(rawName)) {
      res.status(400).json({ error: 'Nombre de imagen inválido.' });
      return;
    }
    const fullPath = path.join(AVATARS_DIR, rawName);
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ error: 'Imagen no encontrada.' });
      return;
    }
    const lower = rawName.toLowerCase();
    const mime = lower.endsWith('.jpg') || lower.endsWith('.jpeg')
      ? 'image/jpeg'
      : lower.endsWith('.webp')
        ? 'image/webp'
        : lower.endsWith('.gif')
          ? 'image/gif'
          : 'image/png';
    res.setHeader('Content-Type', mime);
    res.sendFile(fullPath);
  });

  app.get('/api/voices', (req: Request, res: Response) => {
    applyBridgeCors(req, res);
    res.json({
      voices: GEMINI_TTS_VOICES,
      wavVoices: listWavVoices(),
      prebuiltVoices: ['Kore', 'Zephyr', 'Puck', 'Charon', 'Fenrir'],
    });
  });

  const getLanUrls = (): string[] => {
    const nets = os.networkInterfaces();
    const urls: string[] = [];
    for (const entries of Object.values(nets)) {
      if (!entries) continue;
      for (const addr of entries) {
        if (addr.family === 'IPv4' && !addr.internal) {
          urls.push(`http://${addr.address}:${PORT}`);
        }
      }
    }
    return urls;
  };

  const verifyBridgeAuth = (req: Request, res: Response): boolean => {
    const expected =
      process.env.BRIDGE_API_KEY?.trim() || process.env.API_TOKEN?.trim();
    if (!expected) return true;
    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const apiKeyHeader =
      typeof req.headers['x-api-key'] === 'string'
        ? req.headers['x-api-key'].trim()
        : '';
    const provided = bearer || apiKeyHeader;
    if (!provided) {
      res.status(401).json({ error: 'Unauthorized: Missing API key.' });
      return false;
    }
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(401).json({ error: 'Unauthorized: Invalid API key.' });
      return false;
    }
    return true;
  };

  app.get('/api/tts/detect', async (_req: Request, res: Response) => {
    const configured = getConfiguredChatterboxUrl();
    const candidates = [
      configured,
      'http://127.0.0.1:8004',
      'http://127.0.0.1:8005',
      'http://127.0.0.1:8001',
      'http://127.0.0.1:5000',
      'http://127.0.0.1:7860',
      'http://127.0.0.1:8880',
    ].filter((u, idx, arr) => Boolean(u) && arr.indexOf(u) === idx);

    const found: Array<{ url: string; status: number }> = [];
    await Promise.all(
      candidates.map(async (rawUrl) => {
        const clean = rawUrl.replace(/\/+$/, '');
        const root = clean.replace(/\/(v1\/audio\/speech|api\/tts|tts)$/i, '');
        for (const probePath of ['/health', '/docs', '/v1/models', '/']) {
          try {
            const resp = await fetch(`${root}${probePath}`, {
              signal: AbortSignal.timeout(1500),
            });
            if (resp.status < 500) {
              found.push({ url: clean, status: resp.status });
              return;
            }
          } catch {
            // Try next probe
          }
        }
      })
    );

    res.json({
      configured,
      found,
    });
  });

  app.get('/api/elevenlabs/voices', async (req: Request, res: Response) => {
    const apiKey = getElevenLabsApiKey();
    if (!apiKey) {
      res.json({ configured: false, voices: CUSTOM_ELEVENLABS_VOICES });
      return;
    }
    const mergeCustomVoices = (remote: ElevenLabsVoiceItem[]) => {
      const seen = new Set(remote.map((v) => v.voice_id));
      const extras = CUSTOM_ELEVENLABS_VOICES.filter((v) => !seen.has(v.voice_id));
      return [...extras, ...remote];
    };
    try {
      const force = req.query.refresh === '1';
      const voices = await fetchElevenLabsVoices(apiKey, force);
      res.json({ configured: true, voices: mergeCustomVoices(voices) });
    } catch (err) {
      res.status(502).json({
        configured: true,
        voices: CUSTOM_ELEVENLABS_VOICES,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get('/api/render/voices', async (req: Request, res: Response) => {
    const rawTarget =
      (typeof req.query.endpointUrl === 'string' && req.query.endpointUrl.trim()) ||
      getConfiguredChatterboxUrl();
    if (!rawTarget) {
      res.json({ configured: false, voices: [], chatterboxBackend: 'unconfigured' });
      return;
    }
    try {
      const validated = await validateExternalUrl(
        normalizeHttpUrl(rawTarget),
        getConfiguredChatterboxUrl()
      );
      const serverRoot = validated
        .toString()
        .replace(/\/+$/, '')
        .replace(/\/(v1\/audio\/speech|api\/tts|tts|synthesize)$/i, '');
      const [healthRes, voicesRes] = await Promise.all([
        fetch(`${serverRoot}/api/health`, { signal: AbortSignal.timeout(8000) }).catch(() => null),
        fetch(`${serverRoot}/api/voices`, { signal: AbortSignal.timeout(8000) }).catch(() => null),
      ]);
      const health = healthRes?.ok
        ? ((await healthRes.json().catch(() => null)) as {
            chatterboxConfigured?: boolean;
            chatterboxBackend?: string;
            elevenlabsConfigured?: boolean;
          } | null)
        : null;
      const voicesData = voicesRes?.ok
        ? ((await voicesRes.json().catch(() => null)) as {
            voices?: Array<{
              id?: string;
              name?: string;
              category?: string;
              cloningEngine?: string;
              sampleAudioUrl?: string;
            }>;
          } | null)
        : null;
      const allVoices = Array.isArray(voicesData?.voices) ? voicesData.voices : [];
      const clonedVoices = allVoices.filter(
        (v) => Boolean(v.sampleAudioUrl) || v.cloningEngine === 'chatterbox'
      );
      res.json({
        configured: Boolean(health?.chatterboxConfigured),
        chatterboxBackend: health?.chatterboxBackend || 'unknown',
        elevenlabsConfigured: Boolean(health?.elevenlabsConfigured),
        voices: clonedVoices.map((v) => ({
          id: v.id || '',
          name: v.name || v.id || '',
          category: v.category || 'cloned',
          cloningEngine: v.cloningEngine || 'chatterbox',
        })),
      });
    } catch (err) {
      res.json({
        configured: false,
        voices: [],
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/elevenlabs/clone', async (req: Request, res: Response) => {
    const apiKey = getElevenLabsApiKey();
    if (!apiKey) {
      res.status(400).json({
        error: 'Falta ELEVENLABS_API_KEY en el archivo .env del servidor.',
      });
      return;
    }
    const body = (req.body || {}) as {
      name?: string;
      voiceWavFile?: string;
      description?: string;
    };
    const { wavBuffer, wavName } = resolveVoiceWavAsset(body.voiceWavFile);
    if (!wavBuffer || !wavName) {
      res.status(400).json({
        error: 'Selecciona un archivo .wav guardado en el servidor para clonarlo en ElevenLabs.',
      });
      return;
    }

    try {
      const form = new FormData();
      form.append('name', (body.name || wavName.replace(/\.wav$/i, '')).trim());
      if (body.description?.trim()) {
        form.append('description', body.description.trim());
      }
      const arrayBuf = wavBuffer.buffer.slice(
        wavBuffer.byteOffset,
        wavBuffer.byteOffset + wavBuffer.byteLength
      ) as ArrayBuffer;
      form.append(
        'files',
        new Blob([arrayBuf], { type: 'audio/wav' }),
        wavName
      );

      const upRes = await fetch('https://api.elevenlabs.io/v1/voices/add', {
        method: 'POST',
        headers: {
          'xi-api-key': apiKey,
        },
        body: form,
        signal: AbortSignal.timeout(45000),
      });
      const data = (await upRes.json().catch(() => ({}))) as {
        voice_id?: string;
        detail?: { message?: string } | string;
      };
      if (!upRes.ok || !data.voice_id) {
        const detail =
          typeof data.detail === 'string'
            ? data.detail
            : data.detail?.message || `HTTP ${upRes.status}`;
        throw new Error(`ElevenLabs no pudo clonar el audio: ${detail}`);
      }
      elevenLabsVoicesCache = null;
      res.json({ ok: true, voice_id: data.voice_id, name: body.name || wavName });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get('/api/config', (_req: Request, res: Response) => {
    const chatterboxUrl = getConfiguredChatterboxUrl();
    const customChatUrl = process.env.CUSTOM_CHAT_BASE_URL?.trim() || '';
    res.json({
      hasGeminiKey: Boolean(getGeminiClient()),
      hasGeminiTtsKey: Boolean(getGeminiTtsClient()),
      hasElevenLabsKey: Boolean(getElevenLabsApiKey()),
      hasChatterboxUrl: Boolean(chatterboxUrl),
      chatterboxUrlConfigured: chatterboxUrl,
      hasCustomChatKey: Boolean(process.env.CUSTOM_CHAT_API_KEY?.trim()),
      hasTtsApiKey: Boolean(process.env.TTS_API_KEY?.trim()),
      defaultTtsEngine: getDefaultTtsEngine(),
      defaultTtsEndpoint: chatterboxUrl,
      defaultChatProvider: customChatUrl ? 'custom' : 'gemini',
      defaultCustomBaseUrl: customChatUrl,
      defaultCustomModel: process.env.CUSTOM_CHAT_MODEL?.trim() || '',
      lanUrls: getLanUrls(),
    });
  });

  app.get('/api/chat/models', async (req: Request, res: Response) => {
    const rawBase =
      (typeof req.query.baseUrl === 'string' && req.query.baseUrl.trim()) ||
      process.env.CUSTOM_CHAT_BASE_URL?.trim() ||
      'http://127.0.0.1:11434/v1';

    let validatedBase: URL;
    try {
      validatedBase = await validateExternalUrl(
        rawBase,
        process.env.CUSTOM_CHAT_BASE_URL
      );
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'URL inválida.',
        models: [],
      });
      return;
    }

    const originRoot = `${validatedBase.protocol}//${validatedBase.host}`;
    const baseClean = validatedBase.toString().replace(/\/+$/, '');
    const apiKey = process.env.CUSTOM_CHAT_API_KEY?.trim() || '';
    const headers: Record<string, string> = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const discovered = new Set<string>();

    // Try Ollama native /api/tags first
    try {
      const tagsRes = await fetch(`${originRoot}/api/tags`, {
        headers,
        signal: AbortSignal.timeout(4000),
      });
      if (tagsRes.ok) {
        const data = (await tagsRes.json()) as {
          models?: Array<{ name?: string; model?: string }>;
        };
        for (const m of data.models || []) {
          const name = m.name || m.model;
          if (name) discovered.add(name);
        }
      }
    } catch {
      // Ignore if not Ollama
    }

    // Try OpenAI /v1/models
    if (discovered.size === 0) {
      const modelsUrl = baseClean.endsWith('/v1')
        ? `${baseClean}/models`
        : `${originRoot}/v1/models`;
      try {
        const v1Res = await fetch(modelsUrl, {
          headers,
          signal: AbortSignal.timeout(4000),
        });
        if (v1Res.ok) {
          const data = (await v1Res.json()) as {
            data?: Array<{ id?: string }>;
          };
          for (const m of data.data || []) {
            if (m.id) discovered.add(m.id);
          }
        }
      } catch {
        // Ignore
      }
    }

    res.json({
      baseUrl: baseClean,
      models: Array.from(discovered),
    });
  });

  app.post('/api/chat', async (req: Request, res: Response) => {
    const body = (req.body || {}) as ChatRequestBody;
    const messages = Array.isArray(body.messages)
      ? body.messages.filter(
          (m) =>
            m &&
            (m.role === 'user' || m.role === 'assistant') &&
            typeof m.content === 'string' &&
            m.content.trim().length > 0
        )
      : [];

    const systemInstruction = buildSystemInstruction(body);
    const postHistoryNote = buildPostHistoryNote(body);
    const provider = body.provider === 'custom' ? 'custom' : 'gemini';
    const continueMode = Boolean(body.continueMode);

    if (provider === 'custom') {
      await handleCustomChat(
        res,
        body,
        systemInstruction,
        messages,
        continueMode,
        postHistoryNote
      );
    } else {
      await handleGeminiChat(
        res,
        body.model || 'gemini-4-hydrogen',
        systemInstruction,
        messages,
        continueMode,
        postHistoryNote,
        typeof body.temperature === 'number' ? body.temperature : 0.85
      );
    }
  });

  const handleTtsProxy = async (req: Request, res: Response): Promise<void> => {
    applyBridgeCors(req, res);
    if (req.path.startsWith('/v1/') && !verifyBridgeAuth(req, res)) {
      return;
    }

    const body = (req.body || {}) as {
      engineMode?: 'chatterbox' | 'elevenlabs' | 'gemini' | 'custom';
      endpointUrl?: string;
      fallbackToGemini?: boolean;
      text?: string;
      input?: string;
      voice?: string;
      voiceWavFile?: string;
      model?: string;
      speed?: number;
      exaggeration?: number;
      cfgWeight?: number;
      responseFormat?: string;
    };

    const rawText = typeof body.text === 'string' ? body.text : body.input;
    const text = typeof rawText === 'string' ? rawText.trim() : '';
    if (!text) {
      res.status(400).json({ error: 'Se requiere texto para generar la voz.' });
      return;
    }
    if (text.length > 5000) {
      res.status(400).json({ error: 'El texto supera el límite de 5000 caracteres.' });
      return;
    }

    const voice = (
      body.voice ||
      process.env.DEFAULT_VOICE?.trim() ||
      'camila-ar'
    ).trim();
    const fallbackToGemini = body.fallbackToGemini !== false;
    const configuredChatterbox = getConfiguredChatterboxUrl();
    const rawEndpoint = body.endpointUrl?.trim() || configuredChatterbox;

    let engineMode = body.engineMode || getDefaultTtsEngine();
    if (!body.engineMode) {
      const lowerEndpoint = rawEndpoint.toLowerCase();
      if (lowerEndpoint === 'elevenlabs') {
        engineMode = 'elevenlabs';
      } else if (lowerEndpoint === 'gemini' || lowerEndpoint === 'native') {
        engineMode = 'gemini';
      } else if (
        lowerEndpoint.startsWith('http://') ||
        lowerEndpoint.startsWith('https://')
      ) {
        engineMode = 'chatterbox';
      }
    }

    const startMs = Date.now();

    if (engineMode === 'elevenlabs') {
      try {
        const result = await synthesizeElevenLabsSpeech({
          text,
          voice,
          exaggeration: body.exaggeration,
          cfgWeight: body.cfgWeight,
        });
        res.setHeader('Content-Type', result.contentType);
        res.setHeader('X-TTS-Engine', `elevenlabs:${result.voiceUsed}`);
        res.setHeader('X-TTS-Latency-Ms', String(Date.now() - startMs));
        res.send(result.audioBuffer);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn('[TTS][ElevenLabs]', msg);

        if (fallbackToGemini && getGeminiTtsClient()) {
          try {
            const { audioBuffer, modelUsed } = await synthesizeGeminiSpeech({
              text,
              voice,
            });
            const safeWarning = `ElevenLabs no disponible (${msg}) - usando voz integrada Gemini.`
              .replace(/[^\x20-\x7E]/g, ' ')
              .slice(0, 220);
            res.setHeader('Content-Type', 'audio/wav');
            res.setHeader('X-TTS-Engine', modelUsed);
            res.setHeader('X-TTS-Fallback', 'elevenlabs->gemini');
            res.setHeader('X-TTS-Warning', safeWarning);
            res.setHeader('X-TTS-Latency-Ms', String(Date.now() - startMs));
            res.send(audioBuffer);
            return;
          } catch (fallbackErr) {
            console.error('[TTS Error][ElevenLabs->Gemini Fallback]', fallbackErr);
          }
        }

        res.status(502).json({ error: msg });
      }
      return;
    }

    if (engineMode === 'gemini') {
      try {
        const { audioBuffer, modelUsed } = await synthesizeGeminiSpeech({
          text,
          voice,
          model: body.model,
        });
        res.setHeader('Content-Type', 'audio/wav');
        res.setHeader('X-TTS-Engine', modelUsed);
        res.setHeader('X-TTS-Latency-Ms', String(Date.now() - startMs));
        res.send(audioBuffer);
      } catch (err) {
        console.error('[TTS Error][Gemini]', err);
        res.status(500).json({
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    // Chatterbox / Custom HTTP TTS with optional .wav cloning
    if (!rawEndpoint) {
      if (fallbackToGemini && getGeminiTtsClient()) {
        try {
          const { audioBuffer, modelUsed } = await synthesizeGeminiSpeech({
            text,
            voice,
          });
          res.setHeader('Content-Type', 'audio/wav');
          res.setHeader('X-TTS-Engine', modelUsed);
          res.setHeader('X-TTS-Fallback', 'chatterbox->gemini');
          res.setHeader(
            'X-TTS-Warning',
            'CHATTERBOX_URL no configurada - usando voz integrada de Gemini.'
          );
          res.setHeader('X-TTS-Latency-Ms', String(Date.now() - startMs));
          res.send(audioBuffer);
          return;
        } catch (err) {
          console.error('[TTS Error][Fallback Gemini]', err);
        }
      }
      res.status(400).json({
        error:
          'Falta configurar la URL de Chatterbox (CHATTERBOX_URL en el servidor o en Archivo Único y TTS).',
      });
      return;
    }

    try {
      const result = await synthesizeChatterboxSpeech({
        endpointUrl: rawEndpoint,
        text,
        voice,
        voiceWavFile: body.voiceWavFile,
        exaggeration: body.exaggeration,
        cfgWeight: body.cfgWeight,
        speed: body.speed,
      });
      res.setHeader('Content-Type', result.contentType);
      res.setHeader('X-TTS-Engine', `chatterbox:${result.wavUsed}`);
      res.setHeader('X-TTS-Latency-Ms', String(Date.now() - startMs));
      res.send(result.audioBuffer);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[TTS][Chatterbox]', msg);

      if (fallbackToGemini && getGeminiTtsClient()) {
        try {
          const { audioBuffer, modelUsed } = await synthesizeGeminiSpeech({
            text,
            voice,
          });
          const safeWarning = `Chatterbox no disponible (${msg}) - usando voz integrada Gemini.`
            .replace(/[^\x20-\x7E]/g, ' ')
            .slice(0, 220);
          res.setHeader('Content-Type', 'audio/wav');
          res.setHeader('X-TTS-Engine', modelUsed);
          res.setHeader('X-TTS-Fallback', 'chatterbox->gemini');
          res.setHeader('X-TTS-Warning', safeWarning);
          res.setHeader('X-TTS-Latency-Ms', String(Date.now() - startMs));
          res.send(audioBuffer);
          return;
        } catch (fallbackErr) {
          console.error('[TTS Error][Chatterbox->Gemini Fallback]', fallbackErr);
        }
      }

      res.status(502).json({ error: msg });
    }
  };

  app.post('/api/tts', handleTtsProxy);
  app.post('/v1/audio/speech', handleTtsProxy);

  app.options('/api/tts', (req: Request, res: Response) => {
    applyBridgeCors(req, res);
    res.sendStatus(204);
  });

  app.options('/v1/audio/speech', (req: Request, res: Response) => {
    applyBridgeCors(req, res);
    res.sendStatus(204);
  });

  app.options('/v1/chat/completions', (req: Request, res: Response) => {
    applyBridgeCors(req, res);
    res.sendStatus(204);
  });

  app.options('/v1/models', (req: Request, res: Response) => {
    applyBridgeCors(req, res);
    res.sendStatus(204);
  });

  app.get('/v1/models', (req: Request, res: Response) => {
    applyBridgeCors(req, res);
    if (!verifyBridgeAuth(req, res)) return;
    res.json({
      object: 'list',
      data: [
        { id: 'gemini-4-hydrogen', object: 'model', owned_by: 'google' },
        { id: 'gemini-3.1-flash-lite', object: 'model', owned_by: 'google' },
        ...(process.env.CUSTOM_CHAT_MODEL?.trim()
          ? [
              {
                id: process.env.CUSTOM_CHAT_MODEL.trim(),
                object: 'model',
                owned_by: 'custom',
              },
            ]
          : []),
      ],
    });
  });

  app.post('/v1/chat/completions', async (req: Request, res: Response) => {
    applyBridgeCors(req, res);
    if (!verifyBridgeAuth(req, res)) return;

    const body = (req.body || {}) as {
      model?: string;
      stream?: boolean;
      messages?: Array<{ role?: string; content?: string }>;
    };

    const rawMessages = Array.isArray(body.messages) ? body.messages : [];
    const systemParts: string[] = [];
    const chatTurns: Array<{ role: 'user' | 'assistant'; content: string }> = [];

    for (const m of rawMessages) {
      if (!m || typeof m.content !== 'string' || !m.content.trim()) continue;
      if (m.role === 'system') {
        systemParts.push(m.content.trim());
      } else if (m.role === 'assistant' || m.role === 'user') {
        chatTurns.push({ role: m.role, content: m.content });
      }
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: { message: 'GEMINI_API_KEY is not configured on the server.' },
      });
      return;
    }

    const allowedModels = new Set(['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
    const selectedModel =
      body.model && allowedModels.has(body.model)
        ? body.model
        : 'gemini-4-hydrogen';

    const contents = chatTurns.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

    if (contents.length === 0) {
      contents.push({ role: 'user', parts: [{ text: 'Hola' }] });
    }

    const systemInstruction = systemParts.join('\n\n') || undefined;

    if (body.stream) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      const id = `chatcmpl-${Date.now().toString(36)}`;
      try {
        const stream = await ai.models.generateContentStream({
          model: selectedModel,
          contents,
          config: systemInstruction ? { systemInstruction } : undefined,
        });
        for await (const chunk of stream) {
          if (chunk.text) {
            res.write(
              `data: ${JSON.stringify({
                id,
                object: 'chat.completion.chunk',
                created: Math.floor(Date.now() / 1000),
                model: selectedModel,
                choices: [{ index: 0, delta: { content: chunk.text }, finish_reason: null }],
              })}\n\n`
            );
          }
        }
        res.write(
          `data: ${JSON.stringify({
            id,
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: selectedModel,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
      } catch (err) {
        res.write(
          `data: ${JSON.stringify({
            error: {
              message:
                err instanceof Error ? err.message : 'Chat completion failed.',
            },
          })}\n\n`
        );
        res.end();
      }
      return;
    }

    try {
      const response = await ai.models.generateContent({
        model: selectedModel,
        contents,
        config: systemInstruction ? { systemInstruction } : undefined,
      });
      res.json({
        id: `chatcmpl-${Date.now().toString(36)}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: selectedModel,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: response.text || '' },
            finish_reason: 'stop',
          },
        ],
      });
    } catch (err) {
      res.status(500).json({
        error: {
          message:
            err instanceof Error ? err.message : 'Chat completion failed.',
        },
      });
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const indexHtml = path.resolve(distDir, 'index.html');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    const localUrl = `http://127.0.0.1:${PORT}`;
    console.log(`SillyTavern Voice listening on ${localUrl}`);

    const shouldOpen =
      process.argv.includes('--open') || process.env.OPEN_BROWSER === 'true';
    if (shouldOpen) {
      try {
        if (process.platform === 'win32') {
          spawn('cmd', ['/c', 'start', '', localUrl], {
            detached: true,
            stdio: 'ignore',
            shell: false,
          }).unref();
        } else if (process.platform === 'darwin') {
          spawn('open', [localUrl], {
            detached: true,
            stdio: 'ignore',
            shell: false,
          }).unref();
        } else {
          spawn('xdg-open', [localUrl], {
            detached: true,
            stdio: 'ignore',
            shell: false,
          }).unref();
        }
      } catch {
        // Ignore headless launch errors
      }
    }
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
