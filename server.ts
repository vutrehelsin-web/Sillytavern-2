import 'dotenv/config';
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
import { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';

const IS_PROD =
  process.env.NODE_ENV === 'production' || process.argv.includes('--prod');
const PORT = process.argv.includes('--port=8000')
  ? 8000
  : Number(process.env.PORT) || (IS_PROD ? 8000 : 3000);

const DEFAULT_TTS_ENDPOINT =
  process.env.TTS_ENDPOINT_URL?.trim() || 'gemini';

interface GeminiVoiceProfile {
  id: string;
  name: string;
  region: string;
  baseVoice: 'Kore' | 'Zephyr' | 'Puck' | 'Charon' | 'Fenrir';
  style: string;
}

const GEMINI_TTS_VOICES: GeminiVoiceProfile[] = [
  {
    id: 'valentina-ar',
    name: 'Valentina Gómez',
    region: 'Buenos Aires (Rioplatense)',
    baseVoice: 'Kore',
    style:
      'Warm, empathetic 28-year-old Argentine woman from Buenos Aires. Natural porteña cadence, reassuring smile in voice, crisp articulation.',
  },
  {
    id: 'camila-ar',
    name: 'Camila Pereyra',
    region: 'Buenos Aires (Rioplatense)',
    baseVoice: 'Zephyr',
    style:
      'Composed, articulate 32-year-old Argentine woman from Buenos Aires. Natural Rioplatense voseo, warm expressive tone, balanced breath control.',
  },
  {
    id: 'lucia-ar',
    name: 'Lucía Ferreyra',
    region: 'Córdoba',
    baseVoice: 'Zephyr',
    style:
      'Bright, engaging 26-year-old Argentine woman with gentle Cordobesa melodic intonation. Upbeat, natural conversational delivery.',
  },
  {
    id: 'sofia-ar',
    name: 'Sofía Benítez',
    region: 'Rosario',
    baseVoice: 'Kore',
    style:
      'Patient, structured 34-year-old Argentine woman from Rosario. Measured pauses and warm clarity.',
  },
  {
    id: 'julieta-misiones-ar',
    name: 'Julieta Acosta',
    region: 'Posadas (Misiones)',
    baseVoice: 'Kore',
    style:
      'Warm, calm 27-year-old Argentine woman from Posadas, Misiones. Soft melodic NEA Litoral inflection, gentle approachable cadence.',
  },
  {
    id: 'clone-qa-palermo',
    name: 'Agustina (Palermo)',
    region: 'Buenos Aires (Rioplatense)',
    baseVoice: 'Kore',
    style:
      'Soft-spoken 30-year-old woman from Palermo, Buenos Aires. Intimate microphone proximity, calm Rioplatense voseo.',
  },
  {
    id: 'clone-qa-ivr',
    name: 'Micaela (Locución)',
    region: 'Buenos Aires (Rioplatense)',
    baseVoice: 'Zephyr',
    style:
      'Clear Argentine voice actor with neutral-warm tone, crisp enunciation, and studio clarity.',
  },
];

const GEMINI_PREBUILT_ALIASES: Record<string, GeminiVoiceProfile['baseVoice']> = {
  kore: 'Kore',
  zephyr: 'Zephyr',
  puck: 'Puck',
  charon: 'Charon',
  fenrir: 'Fenrir',
  rachel: 'Kore',
  valeria: 'Kore',
  bella: 'Zephyr',
  barbie: 'Zephyr',
  elli: 'Zephyr',
  adam: 'Charon',
  antoni: 'Puck',
  josh: 'Fenrir',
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
      style:
        'Natural, expressive, emotionally grounded voice matching the language and tone of the text.',
    };
  }
  return {
    voiceName: 'Zephyr',
    style:
      'Warm, natural Argentine Rioplatense woman speaking expressively in the language of the text.',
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
    throw new Error('Gemini TTS returned no audio data.');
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
  model: string;
}): Promise<{ audioBuffer: Buffer; modelUsed: string }> {
  const ai = getGeminiTtsClient();
  if (!ai) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server for Native Gemini TTS.'
    );
  }
  const requested = params.model.trim();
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
        msg.includes('404'));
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

const ELEVENLABS_VOICE_ALIASES: Record<string, string> = {
  rachel: '21m00Tcm4TlvDq8ikWAM',
  bella: 'EXAVITQu4vr4xnSDxMaL',
  elli: 'MF3mGyEYCl7XYWbV9V6O',
  adam: 'pNInz6obpgDQGcFmaJgB',
  antoni: 'ErXwobaYiN019PkySvjV',
  josh: 'TxGEqnHWrfWFTfGW9XjX',
  george: 'JBFqnCBsd6RMkjVDRZzb',
  'camila-ar': 'EXAVITQu4vr4xnSDxMaL',
  'valentina-ar': '21m00Tcm4TlvDq8ikWAM',
  'lucia-ar': 'EXAVITQu4vr4xnSDxMaL',
  'sofia-ar': '21m00Tcm4TlvDq8ikWAM',
  'julieta-misiones-ar': '21m00Tcm4TlvDq8ikWAM',
  'clone-qa-palermo': '21m00Tcm4TlvDq8ikWAM',
  'clone-qa-ivr': 'EXAVITQu4vr4xnSDxMaL',
  kore: '21m00Tcm4TlvDq8ikWAM',
  zephyr: 'EXAVITQu4vr4xnSDxMaL',
  puck: 'ErXwobaYiN019PkySvjV',
  charon: 'pNInz6obpgDQGcFmaJgB',
  fenrir: 'TxGEqnHWrfWFTfGW9XjX',
};

function resolveElevenLabsVoiceId(rawVoice: string): string {
  const trimmed = rawVoice.trim();
  const alias = ELEVENLABS_VOICE_ALIASES[trimmed.toLowerCase()];
  return alias || trimmed || 'JBFqnCBsd6RMkjVDRZzb';
}

function getElevenLabsClient(): ElevenLabsClient | null {
  const apiKey =
    process.env.ELEVENLABS_API_KEY?.trim() ||
    process.env.TTS_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_ELEVENLABS_API_KEY') {
    return null;
  }
  return new ElevenLabsClient({ apiKey });
}

async function synthesizeElevenLabsSpeech(params: {
  text: string;
  voice: string;
  model: string;
  responseFormat: string;
  stability?: number;
  similarityBoost?: number;
  speed?: number;
}): Promise<{ audioBuffer: Buffer; mimeType: string; modelUsed: string; voiceIdUsed: string }> {
  const client = getElevenLabsClient();
  if (!client) {
    throw new Error(
      'ELEVENLABS_API_KEY is not configured on the server for ElevenLabs TTS.'
    );
  }

  const voiceId = resolveElevenLabsVoiceId(params.voice);
  const requestedModel = params.model.trim();
  const modelId =
    requestedModel && !requestedModel.startsWith('gemini-')
      ? requestedModel
      : 'eleven_v4';

  const fmt = params.responseFormat.trim().toLowerCase();
  const outputFormat =
    fmt === 'wav'
      ? 'wav_24000'
      : fmt === 'opus'
        ? 'opus_48000_128'
        : 'mp3_44100_128';
  const mimeType =
    fmt === 'wav'
      ? 'audio/wav'
      : fmt === 'opus'
        ? 'audio/ogg'
        : 'audio/mpeg';

  const audioStream = await client.textToSpeech.convert(voiceId, {
    text: params.text,
    modelId,
    outputFormat,
    voiceSettings: {
      stability:
        typeof params.stability === 'number'
          ? Math.min(1, Math.max(0, params.stability))
          : 0.55,
      similarityBoost:
        typeof params.similarityBoost === 'number'
          ? Math.min(1, Math.max(0, params.similarityBoost))
          : 0.78,
      speed:
        typeof params.speed === 'number'
          ? Math.min(1.2, Math.max(0.7, params.speed))
          : 1.0,
    },
  });

  const arrayBuffer = await new globalThis.Response(audioStream).arrayBuffer();
  return {
    audioBuffer: Buffer.from(arrayBuffer),
    mimeType,
    modelUsed: modelId,
    voiceIdUsed: voiceId,
  };
}

function extractElevenLabsErrorInfo(err: unknown): {
  statusCode: number;
  code: string;
  message: string;
} {
  const obj =
    err && typeof err === 'object'
      ? (err as {
          statusCode?: unknown;
          message?: unknown;
          body?: {
            detail?: {
              code?: unknown;
              status?: unknown;
              message?: unknown;
            };
          };
        })
      : null;

  const statusCode =
    typeof obj?.statusCode === 'number' && obj.statusCode >= 400
      ? obj.statusCode
      : 500;
  const detail = obj?.body?.detail;
  const code =
    typeof detail?.code === 'string'
      ? detail.code
      : typeof detail?.status === 'string'
        ? detail.status
        : '';
  const detailMessage =
    typeof detail?.message === 'string' && detail.message.trim()
      ? detail.message.trim()
      : err instanceof Error
        ? err.message
        : String(err);

  return { statusCode, code, message: detailMessage };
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
  const apiKey = process.env.GEMINI_API_KEY?.trim();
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

async function validateExternalUrl(
  rawUrl: string,
  trustedEnvUrl?: string
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid endpoint URL format.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Endpoint URL must use http: or https: protocol.');
  }

  // Allow localhost/internal VPS URLs only when explicitly configured by the server admin in .env
  if (trustedEnvUrl && rawUrl.trim() === trustedEnvUrl.trim()) {
    return parsed;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('Localhost and internal hostnames are not permitted.');
  }
  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) {
      throw new Error('Private or loopback IP addresses are not permitted.');
    }
    return parsed;
  }
  try {
    const records = await dns.lookup(hostname, { all: true });
    if (!records.length) {
      throw new Error('Could not resolve endpoint hostname.');
    }
    for (const record of records) {
      if (isPrivateIp(record.address)) {
        throw new Error('Endpoint resolves to a private or restricted IP address.');
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('not permitted')) {
      throw err;
    }
    throw new Error('Unable to resolve external endpoint host.');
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
  continueMode?: boolean;
  character?: IncomingCharacter;
  userPersona?: { name?: string; description?: string };
  worldInfo?: IncomingLoreEntry[];
  messages?: IncomingMessage[];
}

function buildSystemInstruction(body: ChatRequestBody): string {
  const charName = (body.character?.name || 'Character').trim();
  const userName = (body.userPersona?.name || 'User').trim();
  const parts: string[] = [];

  if (body.globalSystemPrompt?.trim()) {
    parts.push(applyMacros(body.globalSystemPrompt.trim(), charName, userName));
  }
  if (body.character?.systemPrompt?.trim()) {
    parts.push(applyMacros(body.character.systemPrompt.trim(), charName, userName));
  }

  parts.push(`Character Name: ${charName}`);
  if (body.character?.description?.trim()) {
    parts.push(
      `Description:\n${applyMacros(body.character.description.trim(), charName, userName)}`
    );
  }
  if (body.character?.personality?.trim()) {
    parts.push(
      `Personality:\n${applyMacros(body.character.personality.trim(), charName, userName)}`
    );
  }
  if (body.character?.scenario?.trim()) {
    parts.push(
      `Current Scenario:\n${applyMacros(body.character.scenario.trim(), charName, userName)}`
    );
  }
  if (body.userPersona?.description?.trim()) {
    parts.push(
      `About ${userName}:\n${applyMacros(body.userPersona.description.trim(), charName, userName)}`
    );
  }

  const recentText = (body.messages || [])
    .slice(-6)
    .map((m) => m.content.toLowerCase())
    .join('\n');

  const matchedLore = (body.worldInfo || []).filter((entry) => {
    if (!entry.enabled || !entry.content?.trim()) return false;
    const keys = (entry.keys || []).map((k) => k.trim().toLowerCase()).filter(Boolean);
    return keys.some((key) => recentText.includes(key));
  });

  if (matchedLore.length > 0) {
    const loreText = matchedLore
      .map((e) => `- ${e.name || 'Lore'}: ${applyMacros(e.content || '', charName, userName)}`)
      .join('\n');
    parts.push(`World Info & Lore:\n${loreText}`);
  }

  if (body.character?.exampleDialogue?.trim()) {
    parts.push(
      `Example Dialogue:\n${applyMacros(body.character.exampleDialogue.trim(), charName, userName)}`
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
  continueMode: boolean
): Promise<void> {
  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      error:
        'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY to your Render environment variables or Settings -> Secrets.',
    });
    return;
  }

  const allowedModels = new Set(['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
  const selectedModel = allowedModels.has(model) ? model : 'gemini-4-hydrogen';

  const contents = messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));

  if (continueMode || contents.length === 0) {
    contents.push({
      role: 'user',
      parts: [
        {
          text: '(Continue the scene naturally in character without repeating prior lines.)',
        },
      ],
    });
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');

  try {
    const stream = await ai.models.generateContentStream({
      model: selectedModel,
      contents,
      config: {
        systemInstruction,
      },
    });

    for await (const chunk of stream) {
      if (chunk.text) {
        writeSseEvent(res, { token: chunk.text });
      }
    }
    writeSseEvent(res, { done: true, model: selectedModel });
    res.end();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gemini generation failed.';
    if (!res.headersSent) {
      res.status(500).json({ error: message });
    } else {
      writeSseEvent(res, { error: message });
      res.end();
    }
  }
}

async function handleCustomChat(
  res: Response,
  body: ChatRequestBody,
  systemInstruction: string,
  messages: IncomingMessage[],
  continueMode: boolean
): Promise<void> {
  const rawBase =
    body.customBaseUrl?.trim() || process.env.CUSTOM_CHAT_BASE_URL?.trim() || '';
  if (!rawBase) {
    res.status(400).json({
      error:
        'Custom chat Base URL is missing. Enter an OpenAI-compatible Base URL in Voice & Model settings or set CUSTOM_CHAT_BASE_URL on Render.',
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
      error: err instanceof Error ? err.message : 'Invalid custom chat endpoint URL.',
    });
    return;
  }

  const normalized = validatedBase.toString().replace(/\/+$/, '');
  const targetUrl = normalized.endsWith('/chat/completions')
    ? normalized
    : `${normalized}/chat/completions`;

  const modelName =
    body.model?.trim() || process.env.CUSTOM_CHAT_MODEL?.trim() || 'gpt-4o-mini';
  const apiKey = process.env.CUSTOM_CHAT_API_KEY?.trim() || '';

  const openAiMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    { role: 'system', content: systemInstruction },
    ...messages.map((m) => ({
      role: m.role,
      content: m.content,
    })),
  ];

  if (continueMode) {
    openAiMessages.push({
      role: 'user',
      content: '(Continue the scene naturally in character without repeating prior lines.)',
    });
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  try {
    const upstream = await fetch(targetUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: modelName,
        messages: openAiMessages,
        temperature:
          typeof body.temperature === 'number'
            ? Math.min(2, Math.max(0, body.temperature))
            : 0.85,
        max_tokens:
          typeof body.maxTokens === 'number'
            ? Math.min(4096, Math.max(64, body.maxTokens))
            : 700,
        stream: true,
      }),
    });

    if (!upstream.ok) {
      const errText = await upstream.text();
      res.status(upstream.status).json({
        error: `Custom chat endpoint returned ${upstream.status}: ${errText.slice(0, 300)}`,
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
      };
      const text = data.choices?.[0]?.message?.content || '';
      if (text) {
        writeSseEvent(res, { token: text });
      }
      writeSseEvent(res, { done: true, model: modelName });
      res.end();
      return;
    }

    if (!upstream.body) {
      writeSseEvent(res, { error: 'Empty response stream from custom chat endpoint.' });
      res.end();
      return;
    }

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const dataPart = line.slice(5).trim();
        if (dataPart === '[DONE]') continue;
        try {
          const parsed = JSON.parse(dataPart) as {
            choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>;
          };
          const token =
            parsed.choices?.[0]?.delta?.content ??
            parsed.choices?.[0]?.message?.content ??
            '';
          if (token) {
            writeSseEvent(res, { token });
          }
        } catch {
          // Ignore partial or non-JSON SSE keepalives
        }
      }
    }

    writeSseEvent(res, { done: true, model: modelName });
    res.end();
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Failed to reach custom chat endpoint.';
    if (!res.headersSent) {
      res.status(502).json({ error: message });
    } else {
      writeSseEvent(res, { error: message });
      res.end();
    }
  }
}

async function postTtsPayload(
  targetUrl: string,
  payload: Record<string, unknown>,
  ttsApiKey: string
): Promise<globalThis.Response> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'audio/mpeg, audio/wav, audio/*, application/json',
  };
  if (ttsApiKey) {
    headers.Authorization = `Bearer ${ttsApiKey}`;
    headers['xi-api-key'] = ttsApiKey;
  }

  return fetch(targetUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    redirect: 'manual',
    signal: AbortSignal.timeout(60000),
  });
}

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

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
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, x-api-key'
      );
      res.setHeader('Access-Control-Expose-Headers', '*');
      res.setHeader('Vary', 'Origin');
      return;
    }
    if (isAllowedBridgeCorsOrigin(origin) && origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, x-api-key'
      );
      res.setHeader('Access-Control-Expose-Headers', '*');
      res.setHeader('Vary', 'Origin');
    }
  };

  const sendHealth = (req: Request, res: Response): void => {
    applyBridgeCors(req, res);
    res.json({
      ok: true,
      service: 'sillytavern-voice',
      node: process.version,
      hasGeminiKey: Boolean(getGeminiClient()),
      hasElevenLabsKey: Boolean(getElevenLabsClient()),
      hasCustomChatKey: Boolean(process.env.CUSTOM_CHAT_API_KEY?.trim()),
      hasTtsApiKey: Boolean(process.env.TTS_API_KEY?.trim()),
      defaultTtsEndpoint: DEFAULT_TTS_ENDPOINT,
      defaultVoice: process.env.DEFAULT_VOICE?.trim() || 'camila-ar',
    });
  };

  app.get('/health', sendHealth);
  app.get('/api/health', sendHealth);

  app.get('/api/voices', (req: Request, res: Response) => {
    applyBridgeCors(req, res);
    res.json({
      voices: GEMINI_TTS_VOICES,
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

  app.get('/api/config', (_req: Request, res: Response) => {
    res.json({
      hasGeminiKey: Boolean(getGeminiClient()),
      hasElevenLabsKey: Boolean(getElevenLabsClient()),
      hasCustomChatKey: Boolean(process.env.CUSTOM_CHAT_API_KEY?.trim()),
      hasTtsApiKey: Boolean(process.env.TTS_API_KEY?.trim()),
      defaultTtsEndpoint: DEFAULT_TTS_ENDPOINT,
      defaultCustomBaseUrl: process.env.CUSTOM_CHAT_BASE_URL?.trim() || '',
      defaultCustomModel: process.env.CUSTOM_CHAT_MODEL?.trim() || '',
      lanUrls: getLanUrls(),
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
    const provider = body.provider === 'custom' ? 'custom' : 'gemini';
    const continueMode = Boolean(body.continueMode);

    if (provider === 'custom') {
      await handleCustomChat(res, body, systemInstruction, messages, continueMode);
    } else {
      await handleGeminiChat(
        res,
        body.model || 'gemini-4-hydrogen',
        systemInstruction,
        messages,
        continueMode
      );
    }
  });

  const handleTtsProxy = async (req: Request, res: Response): Promise<void> => {
    applyBridgeCors(req, res);
    if (req.path.startsWith('/v1/') && !verifyBridgeAuth(req, res)) {
      return;
    }

    const body = (req.body || {}) as {
      endpointUrl?: string;
      text?: string;
      input?: string;
      voice?: string;
      model?: string;
      speed?: number;
      stability?: number;
      similarityBoost?: number;
      responseFormat?: string;
      response_format?: string;
      payloadMode?: 'auto' | 'openai' | 'elevenlabs' | 'gemini';
    };

    const rawText = typeof body.text === 'string' ? body.text : body.input;
    const text = typeof rawText === 'string' ? rawText.trim() : '';
    if (!text) {
      res.status(400).json({ error: 'Text is required for speech synthesis.' });
      return;
    }
    if (text.length > 5000) {
      res.status(400).json({ error: 'Text exceeds 5000 character limit.' });
      return;
    }

    const rawEndpoint = body.endpointUrl?.trim() || DEFAULT_TTS_ENDPOINT;
    const voice = (
      body.voice ||
      process.env.DEFAULT_VOICE?.trim() ||
      'camila-ar'
    ).trim();
    const model = (body.model || '').trim();
    const payloadMode = body.payloadMode || 'auto';
    const isExternalHttpUrl =
      rawEndpoint.startsWith('http://') || rawEndpoint.startsWith('https://');
    const useNativeElevenLabs =
      rawEndpoint.toLowerCase() === 'elevenlabs' ||
      rawEndpoint.toLowerCase() === 'native-elevenlabs' ||
      (payloadMode === 'elevenlabs' && !isExternalHttpUrl);
    const useNativeGemini =
      !useNativeElevenLabs &&
      (rawEndpoint.toLowerCase() === 'gemini' ||
        rawEndpoint.toLowerCase() === 'native' ||
        (payloadMode === 'gemini' && !isExternalHttpUrl));

    if (useNativeElevenLabs) {
      const startMs = Date.now();
      try {
        const { audioBuffer, mimeType, modelUsed, voiceIdUsed } =
          await synthesizeElevenLabsSpeech({
            text,
            voice,
            model: model || 'eleven_v4',
            responseFormat: body.responseFormat || body.response_format || 'mp3',
            stability: body.stability,
            similarityBoost: body.similarityBoost,
            speed: body.speed,
          });
        res.setHeader('Content-Type', mimeType);
        res.setHeader('X-TTS-Engine', modelUsed);
        res.setHeader('X-TTS-Voice-Id', voiceIdUsed);
        res.setHeader('X-TTS-Latency-Ms', String(Date.now() - startMs));
        res.send(audioBuffer);
      } catch (err) {
        const info = extractElevenLabsErrorInfo(err);
        const canFallbackToGemini =
          Boolean(getGeminiClient()) &&
          (info.statusCode === 401 ||
            info.statusCode === 402 ||
            info.statusCode === 403 ||
            info.statusCode === 429);

        console.warn(
          `[TTS][ElevenLabs] ${info.statusCode}${info.code ? ` (${info.code})` : ''}: ${info.message}`
        );

        if (canFallbackToGemini) {
          try {
            const { audioBuffer, modelUsed } = await synthesizeGeminiSpeech({
              text,
              voice,
              model: 'gemini-3.8-flash-lite-tts',
            });
            const rawWarning = `ElevenLabs ${info.statusCode}${info.code ? ` (${info.code})` : ''}: ${info.message} - Using Gemini TTS fallback.`;
            const safeWarning = rawWarning.replace(/[^\x20-\x7E]/g, ' ').slice(0, 240);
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

        res.status(info.statusCode).json({
          code: info.code || 'ELEVENLABS_ERROR',
          error: info.message,
        });
      }
      return;
    }

    if (useNativeGemini) {
      const startMs = Date.now();
      try {
        const { audioBuffer, modelUsed } = await synthesizeGeminiSpeech({
          text,
          voice,
          model: model || 'gemini-3.8-flash-lite-tts',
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

    let validatedUrl: URL;
    try {
      validatedUrl = await validateExternalUrl(
        rawEndpoint,
        process.env.TTS_ENDPOINT_URL
      );
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid TTS endpoint URL.',
      });
      return;
    }

    const speed =
      typeof body.speed === 'number' ? Math.min(2, Math.max(0.5, body.speed)) : 1.0;
    const stability =
      typeof body.stability === 'number' ? Math.min(1, Math.max(0, body.stability)) : 0.55;
    const similarityBoost =
      typeof body.similarityBoost === 'number'
        ? Math.min(1, Math.max(0, body.similarityBoost))
        : 0.78;
    const responseFormat = body.responseFormat || body.response_format || 'mp3';
    const ttsApiKey = process.env.TTS_API_KEY?.trim() || '';

    const openAiPayload = {
      model,
      input: text,
      voice,
      response_format: responseFormat,
      speed,
    };

    const elevenLabsPayload = {
      text,
      model_id: model,
      voice,
      voice_settings: {
        stability,
        similarity_boost: similarityBoost,
      },
    };

    const startMs = Date.now();
    try {
      const initialPayload =
        payloadMode === 'elevenlabs' ? elevenLabsPayload : openAiPayload;
      let upstream = await postTtsPayload(
        validatedUrl.toString(),
        initialPayload,
        ttsApiKey
      );

      if (
        payloadMode === 'auto' &&
        (upstream.status === 400 || upstream.status === 422)
      ) {
        const retryCandidate = await postTtsPayload(
          validatedUrl.toString(),
          elevenLabsPayload,
          ttsApiKey
        );
        if (retryCandidate.ok || retryCandidate.status < 400) {
          upstream = retryCandidate;
        }
      }

      if (upstream.status >= 300 && upstream.status < 400) {
        const location = upstream.headers.get('location') || '';
        res.status(502).json({
          code: 'UPSTREAM_AUTH_REDIRECT',
          location,
          error:
            'The TTS endpoint returned a browser auth redirect (cookie check) instead of audio. Switch Request Mode to "Direct Browser Fetch" if you are logged into that preview, or deploy the TTS service publicly on Render.',
        });
        return;
      }

      const contentType = upstream.headers.get('content-type') || '';
      if (!upstream.ok) {
        const errText = await upstream.text();
        console.error('[TTS Error][Upstream]', upstream.status, errText.slice(0, 500));
        res.status(upstream.status).json({
          error: `TTS endpoint returned ${upstream.status}: ${errText.slice(0, 500)}`,
        });
        return;
      }

      if (contentType.includes('text/html')) {
        res.status(502).json({
          code: 'UPSTREAM_HTML_RESPONSE',
          error:
            'The TTS endpoint returned an HTML page instead of audio. Verify the endpoint URL path (/v1/audio/speech) or switch Request Mode to Direct Browser Fetch.',
        });
        return;
      }

      const audioBuffer = Buffer.from(await upstream.arrayBuffer());
      const latencyMs = Date.now() - startMs;
      res.setHeader(
        'Content-Type',
        contentType && contentType.includes('audio') ? contentType : 'audio/mpeg'
      );
      res.setHeader('X-TTS-Latency-Ms', String(latencyMs));
      res.send(audioBuffer);
    } catch (err) {
      console.error('[TTS Error][Proxy]', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : String(err),
      });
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

  // OpenAI-compatible bridge for external SillyTavern & cami-videochat.html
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
      contents.push({ role: 'user', parts: [{ text: 'Hello' }] });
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
        // Ignore browser launch errors in headless environments
      }
    }
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
