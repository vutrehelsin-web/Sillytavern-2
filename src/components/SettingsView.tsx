import { useRef, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Download,
  FileJson,
  Loader2,
  Play,
  RotateCcw,
  Trash2,
  Upload,
  Volume2,
} from 'lucide-react';
import type {
  CharacterCard,
  ChatModelConfig,
  ServerConfigInfo,
  TtsConfig,
} from '../types/tavern';
import { PRESET_VOICES } from '../data/presets';
import { synthesizeSpeechAudio } from '../utils/tavernHelpers';

interface SettingsViewProps {
  ttsConfig: TtsConfig;
  chatConfig: ChatModelConfig;
  serverInfo: ServerConfigInfo | null;
  activeCharacter: CharacterCard;
  unifiedJsonPreview: string;
  onChangeTtsConfig: (patch: Partial<TtsConfig>) => void;
  onChangeChatConfig: (patch: Partial<ChatModelConfig>) => void;
  onExportUnifiedJson: () => void;
  onImportUnifiedJson: (rawJson: string) => void;
  onResetFromZero: () => Promise<void>;
  onRestoreStarterCami: () => Promise<void>;
}

export function SettingsView({
  ttsConfig,
  chatConfig,
  serverInfo,
  activeCharacter,
  unifiedJsonPreview,
  onChangeTtsConfig,
  onChangeChatConfig,
  onExportUnifiedJson,
  onImportUnifiedJson,
  onResetFromZero,
  onRestoreStarterCami,
}: SettingsViewProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [jsonDraft, setJsonDraft] = useState('');
  const [bundleMsg, setBundleMsg] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  const [confirmResetZero, setConfirmResetZero] = useState(false);

  const [testPhrase, setTestPhrase] = useState(
    'Hola admin, esta es una prueba de voz desde nuestro SillyTavern unificado.'
  );
  const [testingTts, setTestingTts] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    audioUrl?: string;
  } | null>(null);

  const handleLoadFile = async (file: File | undefined) => {
    if (!file) return;
    setBundleMsg(null);
    try {
      const text = await file.text();
      onImportUnifiedJson(text);
      setBundleMsg({
        ok: true,
        text: `Archivo "${file.name}" cargado: usuario, mundos, personajes y chats actualizados.`,
      });
    } catch (err) {
      setBundleMsg({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : 'No se pudo leer el archivo JSON.',
      });
    }
  };

  const handleApplyPastedJson = () => {
    if (!jsonDraft.trim()) return;
    setBundleMsg(null);
    try {
      onImportUnifiedJson(jsonDraft);
      setJsonDraft('');
      setBundleMsg({
        ok: true,
        text: 'JSON unificado cargado y enlazado correctamente.',
      });
    } catch (err) {
      setBundleMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'JSON inválido.',
      });
    }
  };

  const handleRunTtsTest = async () => {
    if (!testPhrase.trim()) return;
    setTestingTts(true);
    setTestResult(null);
    try {
      const result = await synthesizeSpeechAudio({
        text: testPhrase,
        character: activeCharacter,
        ttsConfig,
      });
      setTestResult({
        ok: true,
        message: `Audio generado (${(result.bytes / 1024).toFixed(1)} KB · ${result.latencyMs} ms${result.engineUsed ? ` · ${result.engineUsed}` : ''})${result.warning ? ` · ${result.warning}` : ''}`,
        audioUrl: result.blobUrl,
      });
      const audio = new Audio(result.blobUrl);
      void audio.play().catch(() => {
        // User can click play on controls
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message:
          err instanceof Error ? err.message : 'Falló la prueba de voz.',
      });
    } finally {
      setTestingTts(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-6 py-8 bg-[#0d1117]">
      <div className="max-w-4xl mx-auto space-y-8">
        <div>
          <h1 className="font-display text-2xl font-semibold text-slate-100">
            Archivo Único JSON y Voz (Chatterbox)
          </h1>
          <p className="mt-1.5 text-sm text-slate-400 max-w-2xl">
            Todo tu usuario, mundos, personajes y chats viven en un solo archivo JSON editable, y toda la voz funciona desde este mismo servicio.
          </p>
        </div>

        {/* Single-File Unified Workspace */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <FileJson className="w-4 h-4 text-amber-400" />
              <span>Un solo archivo para rellenar y cargar todo</span>
            </div>

            <a
              href="/mundo-unificado.json"
              download="mundo-unificado.json"
              className="text-xs text-amber-400 hover:text-amber-300"
            >
              Descargar plantilla limpia
            </a>
          </div>

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={onExportUnifiedJson}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-amber-500 text-slate-950 hover:bg-amber-400 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Descargar todo en 1 JSON</span>
            </button>

            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                void handleLoadFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Cargar archivo JSON completo</span>
            </button>

            <button
              type="button"
              onClick={() => void onRestoreStarterCami()}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-slate-700 bg-slate-800/70 text-slate-200 hover:bg-slate-700 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Restaurar Cami + Mundo de Cami + admin</span>
            </button>

            {!confirmResetZero ? (
              <button
                type="button"
                onClick={() => setConfirmResetZero(true)}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-red-800/60 text-red-300 hover:bg-red-950/40 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Borrar todo y empezar de cero</span>
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void onResetFromZero().then(() => {
                      setConfirmResetZero(false);
                      setBundleMsg({
                        ok: true,
                        text: 'Se borró todo. Empezaste limpio desde cero con usuario admin.',
                      });
                    });
                  }}
                  className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-red-600 text-white hover:bg-red-500 cursor-pointer"
                >
                  Confirmar borrado total
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmResetZero(false)}
                  className="px-3 py-2 text-xs rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium text-slate-300">
                O pega / edita aquí tu JSON único directamente:
              </label>
              <button
                type="button"
                onClick={() => setJsonDraft(unifiedJsonPreview)}
                className="text-xs text-slate-400 hover:text-amber-300 cursor-pointer"
              >
                Cargar JSON actual para editar
              </button>
            </div>
            <textarea
              value={jsonDraft}
              onChange={(e) => setJsonDraft(e.target.value)}
              rows={6}
              placeholder='Pega aquí el contenido de mundo-unificado.json...'
              className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-xs font-mono-tabular text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-amber-500"
            />
            <div className="flex justify-end">
              <button
                type="button"
                disabled={!jsonDraft.trim()}
                onClick={handleApplyPastedJson}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-amber-500 text-slate-950 hover:bg-amber-400 disabled:opacity-40 cursor-pointer"
              >
                Aplicar JSON pegado
              </button>
            </div>
          </div>

          {bundleMsg && (
            <div
              className={`rounded-lg border px-4 py-3 text-xs ${
                bundleMsg.ok
                  ? 'border-emerald-700/60 bg-emerald-950/30 text-emerald-200'
                  : 'border-red-800/70 bg-red-950/40 text-red-200'
              }`}
            >
              {bundleMsg.text}
            </div>
          )}
        </section>

        {/* Chatterbox & Voice Setup */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-6 space-y-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Volume2 className="w-4 h-4 text-amber-400" />
            <span>Motor de Voz (Chatterbox .wav + Voz Integrada)</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Motor principal
              </label>
              <select
                value={ttsConfig.engineMode}
                onChange={(e) =>
                  onChangeTtsConfig({
                    engineMode: e.target.value as 'chatterbox' | 'gemini' | 'custom',
                  })
                }
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
              >
                <option value="chatterbox">
                  Chatterbox (clonación con .wav del personaje)
                </option>
                <option value="gemini">
                  Voz integrada Gemini (sin servidor GPU)
                </option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                URL de tu servidor Chatterbox (opcional si ya está en CHATTERBOX_URL)
              </label>
              <input
                type="text"
                value={ttsConfig.endpointUrl}
                onChange={(e) =>
                  onChangeTtsConfig({ endpointUrl: e.target.value })
                }
                placeholder={
                  serverInfo?.chatterboxUrlConfigured ||
                  'https://tu-chatterbox.onrender.com (o http://127.0.0.1:8004)'
                }
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Qué texto leer en voz alta
              </label>
              <select
                value={ttsConfig.textFilter}
                onChange={(e) =>
                  onChangeTtsConfig({
                    textFilter: e.target.value as
                      | 'all'
                      | 'dialogue_only'
                      | 'strip_asterisks',
                  })
                }
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
              >
                <option value="strip_asterisks">
                  Quitar *acciones* (leer narración y diálogo)
                </option>
                <option value="dialogue_only">Solo texto entre "comillas"</option>
                <option value="all">Leer todo el mensaje completo</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Voz por defecto de respaldo
              </label>
              <select
                value={ttsConfig.defaultVoiceId}
                onChange={(e) =>
                  onChangeTtsConfig({ defaultVoiceId: e.target.value })
                }
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
              >
                {PRESET_VOICES.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={ttsConfig.fallbackToGemini}
              onChange={(e) =>
                onChangeTtsConfig({ fallbackToGemini: e.target.checked })
              }
              className="accent-amber-500 w-4 h-4"
            />
            <span>
              Si Chatterbox no está encendido o falta CHATTERBOX_URL, usar automáticamente la voz integrada de Gemini como respaldo.
            </span>
          </label>

          {/* Live Voice Test */}
          <div className="pt-4 border-t border-slate-800 space-y-3">
            <label className="block text-xs font-medium text-slate-300">
              Probar voz actual de {activeCharacter.name} (
              {activeCharacter.voiceWavFile || activeCharacter.voiceId})
            </label>
            <div className="flex flex-col sm:flex-row gap-3">
              <input
                type="text"
                value={testPhrase}
                onChange={(e) => setTestPhrase(e.target.value)}
                className="flex-1 rounded-lg bg-[#0d1117] border border-slate-700/80 px-3.5 py-2 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
              />
              <button
                type="button"
                onClick={() => void handleRunTtsTest()}
                disabled={testingTts || !testPhrase.trim()}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-amber-500 text-slate-950 hover:bg-amber-400 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {testingTts ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                <span>{testingTts ? 'Generando...' : 'Probar voz'}</span>
              </button>
            </div>

            {testResult && (
              <div
                className={`rounded-lg border px-4 py-3 text-xs space-y-2 ${
                  testResult.ok
                    ? 'border-emerald-700/60 bg-emerald-950/30 text-emerald-200'
                    : 'border-red-800/70 bg-red-950/40 text-red-200'
                }`}
              >
                <p className="font-mono-tabular">{testResult.message}</p>
                {testResult.audioUrl && (
                  <audio
                    controls
                    src={testResult.audioUrl}
                    className="w-full h-9"
                  />
                )}
              </div>
            )}
          </div>
        </section>

        {/* Chat Model Configuration */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-6 space-y-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Cpu className="w-4 h-4 text-amber-400" />
            <span>Modelo de Chat</span>
          </div>

          <div className="inline-flex items-center gap-1 p-1 bg-[#0d1117] border border-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => onChangeChatConfig({ provider: 'gemini' })}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                chatConfig.provider === 'gemini'
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-slate-100'
              }`}
            >
              Modelo integrado (Gemini)
            </button>
            <button
              type="button"
              onClick={() => onChangeChatConfig({ provider: 'custom' })}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                chatConfig.provider === 'custom'
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-slate-100'
              }`}
            >
              Servidor OpenAI / Ollama externo
            </button>
          </div>

          {chatConfig.provider === 'gemini' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Modelo Gemini
                </label>
                <select
                  value={chatConfig.geminiModel}
                  onChange={(e) =>
                    onChangeChatConfig({
                      geminiModel: e.target.value as
                        | 'gemini-4-hydrogen'
                        | 'gemini-3.1-flash-lite',
                    })
                  }
                  className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-amber-500"
                >
                  <option value="gemini-4-hydrogen">gemini-4-hydrogen (Principal)</option>
                  <option value="gemini-3.1-flash-lite">gemini-3.1-flash-lite (Rápido)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Memoria de mensajes recientes
                </label>
                <input
                  type="number"
                  min={4}
                  max={60}
                  value={chatConfig.contextDepth}
                  onChange={(e) =>
                    onChangeChatConfig({
                      contextDepth: Math.min(60, Math.max(4, Number(e.target.value) || 20)),
                    })
                  }
                  className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-amber-500"
                />
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  URL Base OpenAI-compatible
                </label>
                <input
                  type="url"
                  value={chatConfig.customBaseUrl}
                  onChange={(e) =>
                    onChangeChatConfig({ customBaseUrl: e.target.value })
                  }
                  placeholder={
                    serverInfo?.defaultCustomBaseUrl ||
                    'http://127.0.0.1:11434/v1'
                  }
                  className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Nombre del modelo
                </label>
                <input
                  type="text"
                  value={chatConfig.customModel}
                  onChange={(e) =>
                    onChangeChatConfig({ customModel: e.target.value })
                  }
                  placeholder={serverInfo?.defaultCustomModel || 'llama3.1'}
                  className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-amber-500"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Regla general del rol (System Prompt)
            </label>
            <textarea
              value={chatConfig.globalSystemPrompt}
              onChange={(e) =>
                onChangeChatConfig({ globalSystemPrompt: e.target.value })
              }
              rows={3}
              className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
            />
          </div>

          <div className="pt-3 border-t border-slate-800 flex flex-wrap gap-6 text-xs text-slate-300 font-mono-tabular">
            <div className="flex items-center gap-2">
              <CheckCircle2
                className={`w-3.5 h-3.5 ${
                  serverInfo?.hasGeminiKey ? 'text-emerald-400' : 'text-slate-500'
                }`}
              />
              <span>GEMINI_API_KEY</span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2
                className={`w-3.5 h-3.5 ${
                  serverInfo?.hasChatterboxUrl ? 'text-emerald-400' : 'text-slate-500'
                }`}
              />
              <span>CHATTERBOX_URL</span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2
                className={`w-3.5 h-3.5 ${
                  serverInfo?.hasCustomChatKey ? 'text-emerald-400' : 'text-slate-500'
                }`}
              />
              <span>CUSTOM_CHAT_API_KEY</span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
