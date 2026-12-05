export type ChatProvider = 'gemini' | 'custom';

export type TtsEngineMode = 'chatterbox' | 'elevenlabs' | 'gemini' | 'custom';

export type TtsTextFilter = 'all' | 'dialogue_only' | 'strip_asterisks';

export interface LorebookEntry {
  id: string;
  name: string;
  keys: string[];
  content: string;
  enabled: boolean;
}

export interface WorldInfo {
  id: string;
  name: string;
  description: string;
  entries: LorebookEntry[];
}

export interface CharacterCard {
  id: string;
  name: string;
  tagline: string;
  avatar: string;
  description: string;
  personality: string;
  scenario: string;
  firstMessage: string;
  exampleDialogue: string;
  systemPrompt: string;
  worldId: string;
  voiceWavFile: string;
  voiceId: string;
  voiceSpeed: number;
  voiceExaggeration: number;
  voiceCfgWeight: number;
}

export interface UserPersona {
  name: string;
  avatar: string;
  description: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  swipes: string[];
  swipeIndex: number;
  timestamp: number;
  modelUsed?: string;
}

export interface ChatSession {
  characterId: string;
  messages: ChatMessage[];
  updatedAt: number;
}

export interface TtsConfig {
  engineMode: TtsEngineMode;
  endpointUrl: string;
  fallbackToGemini: boolean;
  autoPlay: boolean;
  textFilter: TtsTextFilter;
  defaultVoiceId: string;
  responseFormat: 'wav' | 'mp3';
}

export interface ChatModelConfig {
  provider: ChatProvider;
  geminiModel: 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite';
  customBaseUrl: string;
  customModel: string;
  contextDepth: number;
  temperature: number;
  maxTokens: number;
  globalSystemPrompt: string;
  postHistoryNote?: string;
}

export interface WavVoiceAsset {
  filename: string;
  sizeBytes: number;
  updatedAt: string;
  url: string;
}

export interface UnifiedWorkspaceBundle {
  version: number;
  usuario: UserPersona;
  mundos: WorldInfo[];
  personajes: CharacterCard[];
  chats: Record<string, ChatSession>;
  personajeActivoId?: string;
}

export interface ServerConfigInfo {
  hasGeminiKey: boolean;
  hasGeminiTtsKey?: boolean;
  hasElevenLabsKey?: boolean;
  hasChatterboxUrl: boolean;
  chatterboxUrlConfigured: string;
  hasCustomChatKey: boolean;
  hasTtsApiKey: boolean;
  defaultTtsEngine: TtsEngineMode;
  defaultTtsEndpoint: string;
  defaultChatProvider?: ChatProvider;
  defaultCustomBaseUrl: string;
  defaultCustomModel: string;
  lanUrls?: string[];
}
