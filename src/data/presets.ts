import type {
  CharacterCard,
  ChatModelConfig,
  TtsConfig,
  UnifiedWorkspaceBundle,
  UserPersona,
  WorldInfo,
} from '../types/tavern';

export const ELEVENLABS_PRESET_VOICES = [
  { voice_id: 'IJwM6jaXXaJ834MtUle6', name: 'Cami', category: 'cloned' },
];

export const PRESET_VOICES = [
  { id: 'camila-ar', label: 'camila-ar — Camila (Argentina)' },
  { id: 'valentina-ar', label: 'valentina-ar — Valentina (Buenos Aires)' },
  { id: 'lucia-ar', label: 'lucia-ar — Lucía (Córdoba)' },
  { id: 'sofia-ar', label: 'sofia-ar — Sofía (Rosario)' },
  { id: 'julieta-misiones-ar', label: 'julieta-misiones-ar — Julieta (Posadas)' },
  { id: 'Kore', label: 'Kore — Voz femenina cálida' },
  { id: 'Zephyr', label: 'Zephyr — Voz femenina expresiva' },
  { id: 'Puck', label: 'Puck — Voz masculina conversacional' },
  { id: 'Charon', label: 'Charon — Voz masculina grave' },
  { id: 'Fenrir', label: 'Fenrir — Voz masculina resonante' },
];

export const DEFAULT_USER_PERSONA: UserPersona = {
  name: 'admin',
  avatar: '/src/assets/images/avatar_admin_1796276815848.jpg',
  description:
    'Usuario principal de la historia. Conversa de manera cercana y natural dentro del mundo compartido.',
};

export const DEFAULT_WORLDS: WorldInfo[] = [
  {
    id: 'mundo-de-cami',
    name: 'Mundo de Cami',
    description: 'Entorno principal compartido entre Cami y admin en Posadas, Misiones.',
    entries: [
      {
        id: 'entrada-posadas',
        name: 'Posadas y la Costanera',
        keys: ['posadas', 'costanera', 'parana', 'rio', 'ciudad', 'misiones'],
        content:
          'La historia transcurre en Posadas, Misiones, frente al río Paraná. Clima cálido, tardes de mate en la costanera y trato cercano del litoral argentino.',
        enabled: true,
      },
      {
        id: 'entrada-admin',
        name: 'Relación con admin',
        keys: ['admin', 'cami', 'casa', 'historia', 'hoy'],
        content:
          '{{char}} conoce muy bien a {{user}}, recuerda las charlas cotidianas y mantiene un tono cálido, espontáneo y argentino.',
        enabled: true,
      },
    ],
  },
];

export const PRESET_CHARACTERS: CharacterCard[] = [
  {
    id: 'cami',
    name: 'Cami',
    tagline: 'Posadas · Mundo de Cami',
    avatar: '/src/assets/images/avatar_cami_1796276815008.jpg',
    description:
      '{{char}} es Cami, una joven argentina expresiva, cercana y espontánea que vive en Posadas, Misiones. Habla con voseo argentino natural y mantiene continuidad con {{user}}.',
    personality: 'Cálida, observadora, pícara, conversadora y natural.',
    scenario:
      'Tarde tranquila en Posadas dentro del Mundo de Cami, charlando cara a cara con {{user}}.',
    firstMessage:
      '*{{char}} levanta la vista con una sonrisa apenas llegás y deja el mate sobre la mesa.* "¡Al fin aparecés, {{user}}! Vení, sentate tranquilo y contame cómo arrancamos hoy."',
    exampleDialogue:
      '{{user}}: ¿Cómo estuvo el día por la costanera?\n{{char}}: *Se acomoda el pelo detrás de la oreja y sonríe.* "Hermoso, {{user}}, corre una brisa re linda desde el río. Justo estaba esperando que llegues."',
    systemPrompt:
      'Responde siempre en español argentino natural (voseo), mantén coherencia con el Mundo de Cami y dirígete al usuario como {{user}}.',
    worldId: 'mundo-de-cami',
    voiceWavFile: '',
    voiceId: 'IJwM6jaXXaJ834MtUle6',
    voiceSpeed: 1.0,
    voiceExaggeration: 0.5,
    voiceCfgWeight: 0.5,
  },
];

export const DEFAULT_TTS_CONFIG: TtsConfig = {
  engineMode: 'chatterbox',
  endpointUrl: 'https://tts-delivery.onrender.com',
  fallbackToGemini: true,
  autoPlay: false,
  textFilter: 'strip_asterisks',
  defaultVoiceId: 'camila-ar',
  responseFormat: 'wav',
};

export const DEFAULT_CHAT_CONFIG: ChatModelConfig = {
  provider: 'gemini',
  geminiModel: 'gemini-4-hydrogen',
  customBaseUrl: '',
  customModel: '',
  contextDepth: 20,
  temperature: 0.85,
  maxTokens: 700,
  globalSystemPrompt:
    'Escribe respuestas inmersivas y naturales como {{char}} interactuando con {{user}}. Envuelve acciones físicas en *asteriscos* y diálogo hablado en "comillas". Mantén coherencia con el mundo asignado y responde en español natural.',
};

export function createBlankWorkspaceState(): UnifiedWorkspaceBundle {
  const worldId = `mundo-${Date.now().toString(36)}`;
  const charId = `personaje-${Date.now().toString(36)}`;
  return {
    version: 1,
    usuario: {
      name: 'admin',
      avatar: '',
      description: '',
    },
    mundos: [
      {
        id: worldId,
        name: 'Nuevo Mundo',
        description: 'Describe el lugar, época y reglas básicas de tu historia.',
        entries: [],
      },
    ],
    personajes: [
      {
        id: charId,
        name: 'Nuevo Personaje',
        tagline: 'Personaje inicial',
        avatar: '',
        description: '{{char}} es un personaje creado desde cero.',
        personality: 'Cercano, expresivo y coherente.',
        scenario: 'Escena inicial conversando con {{user}}.',
        firstMessage: '*{{char}} te saluda apenas llegás.* "Hola {{user}}, ¿por dónde empezamos?"',
        exampleDialogue: '',
        systemPrompt: '',
        worldId,
        voiceWavFile: '',
        voiceId: 'camila-ar',
        voiceSpeed: 1.0,
        voiceExaggeration: 0.5,
        voiceCfgWeight: 0.5,
      },
    ],
    chats: {},
    personajeActivoId: charId,
  };
}
