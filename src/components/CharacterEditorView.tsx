import { useRef, useState } from 'react';
import {
  Download,
  Globe,
  Loader2,
  Plus,
  Trash2,
  Upload,
  UserCheck,
  Volume2,
} from 'lucide-react';
import type {
  CharacterCard,
  UserPersona,
  WavVoiceAsset,
  WorldInfo,
} from '../types/tavern';
import { PRESET_VOICES } from '../data/presets';
import { Avatar } from './Avatar';
import {
  exportCharacterCardV2,
  uploadWavVoiceFile,
} from '../utils/tavernHelpers';

interface CharacterEditorViewProps {
  character: CharacterCard;
  charactersCount: number;
  worlds: WorldInfo[];
  wavVoices: WavVoiceAsset[];
  userPersona: UserPersona;
  onUpdateCharacter: (patch: Partial<CharacterCard>) => void;
  onCreateCharacter: () => void;
  onImportJsonFile: (rawJson: string) => void;
  onDeleteCharacter: (id: string) => void;
  onCreateQuickWorld: (name: string) => string;
  onRefreshWavVoices: () => Promise<void>;
  onUpdateUserPersona: (patch: Partial<UserPersona>) => void;
  onTestCharacterVoice: (character: CharacterCard) => void;
}

export function CharacterEditorView({
  character,
  charactersCount,
  worlds,
  wavVoices,
  userPersona,
  onUpdateCharacter,
  onCreateCharacter,
  onImportJsonFile,
  onDeleteCharacter,
  onCreateQuickWorld,
  onRefreshWavVoices,
  onUpdateUserPersona,
  onTestCharacterVoice,
}: CharacterEditorViewProps) {
  const jsonInputRef = useRef<HTMLInputElement | null>(null);
  const wavInputRef = useRef<HTMLInputElement | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [uploadingWav, setUploadingWav] = useState(false);
  const [wavError, setWavError] = useState<string | null>(null);
  const [newWorldName, setNewWorldName] = useState('');
  const [showQuickWorld, setShowQuickWorld] = useState(false);

  const linkedWorld = worlds.find((w) => w.id === character.worldId);
  const selectedWavAsset = wavVoices.find(
    (w) => w.filename === character.voiceWavFile
  );

  const handleExportCard = () => {
    const json = exportCharacterCardV2(character, linkedWorld);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${character.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJson = async (file: File | undefined) => {
    if (!file) return;
    setImportError(null);
    try {
      const text = await file.text();
      onImportJsonFile(text);
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : 'No se pudo leer el archivo JSON.'
      );
    }
  };

  const handleUploadWav = async (file: File | undefined) => {
    if (!file) return;
    setWavError(null);
    setUploadingWav(true);
    try {
      const uploaded = await uploadWavVoiceFile(file);
      await onRefreshWavVoices();
      onUpdateCharacter({ voiceWavFile: uploaded.filename });
    } catch (err) {
      setWavError(
        err instanceof Error ? err.message : 'No se pudo subir el archivo .wav.'
      );
    } finally {
      setUploadingWav(false);
    }
  };

  const handleDeleteWav = async (filename: string) => {
    setWavError(null);
    try {
      await fetch(`/api/wav-voices/${encodeURIComponent(filename)}`, {
        method: 'DELETE',
      });
      if (character.voiceWavFile === filename) {
        onUpdateCharacter({ voiceWavFile: '' });
      }
      await onRefreshWavVoices();
    } catch {
      setWavError('No se pudo eliminar el archivo .wav.');
    }
  };

  return (
    <div className="h-full overflow-y-auto px-6 py-8 bg-[#0d1117]">
      <div className="max-w-4xl mx-auto space-y-8">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-semibold text-slate-100">
              Personajes, Mundo Enlazado y Voz .wav
            </h1>
            <p className="mt-1 text-sm text-slate-400">
              Todo en un solo lugar: edita el personaje, elige su mundo y súbele un archivo .wav para Chatterbox.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              ref={jsonInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                void handleImportJson(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => jsonInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-700 bg-slate-800/80 text-slate-200 hover:bg-slate-700/80 whitespace-nowrap cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Importar JSON</span>
            </button>
            <button
              type="button"
              onClick={handleExportCard}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-700 bg-slate-800/80 text-slate-200 hover:bg-slate-700/80 whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar ficha</span>
            </button>
            <button
              type="button"
              onClick={onCreateCharacter}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-amber-500 text-slate-950 hover:bg-amber-400 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Nuevo personaje</span>
            </button>
          </div>
        </div>

        {importError && (
          <div className="rounded-lg border border-red-800/70 bg-red-950/40 px-4 py-3 text-xs text-red-200">
            {importError}
          </div>
        )}

        {/* Tu Usuario (admin) */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-6 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <UserCheck className="w-4 h-4 text-amber-400" />
            <span>01. Tu Usuario en el Chat (siempre enlazado)</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Nombre con el que hablas
              </label>
              <input
                type="text"
                value={userPersona.name}
                onChange={(e) =>
                  onUpdateUserPersona({ name: e.target.value })
                }
                placeholder="admin"
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                URL de imagen de tu perfil (opcional)
              </label>
              <input
                type="text"
                value={userPersona.avatar}
                onChange={(e) =>
                  onUpdateUserPersona({ avatar: e.target.value })
                }
                placeholder="/src/assets/..."
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-200 focus:outline-none focus:border-amber-500"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Descripción de tu usuario (lo que el personaje sabe sobre vos)
            </label>
            <textarea
              value={userPersona.description}
              onChange={(e) =>
                onUpdateUserPersona({ description: e.target.value })
              }
              rows={2}
              className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
            />
          </div>
        </section>

        {/* Active Character Card */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-6 space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-slate-800">
            <div className="flex items-center gap-4">
              <Avatar src={character.avatar} name={character.name} size="xl" />
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-100">
                  02. Ficha de {character.name}
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  {linkedWorld ? `Mundo: ${linkedWorld.name}` : 'Sin mundo asignado'} ·{' '}
                  {character.voiceWavFile ? `WAV: ${character.voiceWavFile}` : `Voz: ${character.voiceId}`}
                </p>
              </div>
            </div>

            {charactersCount > 1 && (
              <button
                type="button"
                onClick={() => onDeleteCharacter(character.id)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-red-800/60 text-red-300 hover:bg-red-950/40 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Eliminar personaje</span>
              </button>
            )}
          </div>

          {/* World Assignment Block */}
          <div className="pt-1 pb-5 border-b border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <Globe className="w-4 h-4 text-amber-400" />
                <span>Mundo asignado automáticamente a {character.name}</span>
              </div>
              <button
                type="button"
                onClick={() => setShowQuickWorld((v) => !v)}
                className="text-xs text-amber-400 hover:text-amber-300 cursor-pointer"
              >
                {showQuickWorld ? 'Cerrar' : '+ Crear mundo nuevo aquí'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Mundo activo en este chat
                </label>
                <select
                  value={character.worldId}
                  onChange={(e) =>
                    onUpdateCharacter({ worldId: e.target.value })
                  }
                  className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
                >
                  <option value="">Sin mundo asignado</option>
                  {worlds.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} ({w.entries.length} datos)
                    </option>
                  ))}
                </select>
              </div>

              {linkedWorld && (
                <p className="text-xs text-slate-400 pb-2">
                  Cada vez que {userPersona.name} escriba a {character.name}, se inyectarán las reglas de{' '}
                  <span className="text-slate-200 font-medium">{linkedWorld.name}</span>.
                </p>
              )}
            </div>

            {showQuickWorld && (
              <div className="flex flex-col sm:flex-row gap-2 pt-2">
                <input
                  type="text"
                  value={newWorldName}
                  onChange={(e) => setNewWorldName(e.target.value)}
                  placeholder="Nombre del nuevo mundo (ej. Mundo de Cami)"
                  className="flex-1 rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
                />
                <button
                  type="button"
                  disabled={!newWorldName.trim()}
                  onClick={() => {
                    const createdId = onCreateQuickWorld(newWorldName.trim());
                    onUpdateCharacter({ worldId: createdId });
                    setNewWorldName('');
                    setShowQuickWorld(false);
                  }}
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-amber-500 text-slate-950 hover:bg-amber-400 disabled:opacity-40 whitespace-nowrap cursor-pointer"
                >
                  Crear y enlazar
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Nombre del personaje
              </label>
              <input
                type="text"
                value={character.name}
                onChange={(e) => onUpdateCharacter({ name: e.target.value })}
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Subtítulo corto
              </label>
              <input
                type="text"
                value={character.tagline}
                onChange={(e) => onUpdateCharacter({ tagline: e.target.value })}
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              URL de imagen / retrato (opcional)
            </label>
            <input
              type="text"
              value={character.avatar}
              onChange={(e) => onUpdateCharacter({ avatar: e.target.value })}
              placeholder="https://... o deja vacío para usar iniciales"
              className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-amber-500"
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Descripción
              </label>
              <textarea
                value={character.description}
                onChange={(e) =>
                  onUpdateCharacter({ description: e.target.value })
                }
                rows={4}
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Personalidad
              </label>
              <textarea
                value={character.personality}
                onChange={(e) =>
                  onUpdateCharacter({ personality: e.target.value })
                }
                rows={4}
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Escenario inicial
            </label>
            <textarea
              value={character.scenario}
              onChange={(e) => onUpdateCharacter({ scenario: e.target.value })}
              rows={2}
              className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Primer saludo al abrir el chat (usa {'{{user}}'} para nombrar a {userPersona.name})
            </label>
            <textarea
              value={character.firstMessage}
              onChange={(e) =>
                onUpdateCharacter({ firstMessage: e.target.value })
              }
              rows={3}
              className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Ejemplo de cómo habla (opcional)
              </label>
              <textarea
                value={character.exampleDialogue}
                onChange={(e) =>
                  onUpdateCharacter({ exampleDialogue: e.target.value })
                }
                rows={3}
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Instrucción extra para este personaje (opcional)
              </label>
              <textarea
                value={character.systemPrompt}
                onChange={(e) =>
                  onUpdateCharacter({ systemPrompt: e.target.value })
                }
                rows={3}
                placeholder="Reglas adicionales de estilo o idioma..."
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-500"
              />
            </div>
          </div>

          {/* Chatterbox WAV Voice Profile */}
          <div className="pt-5 border-t border-slate-800 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-100">
                  03. Voz del Personaje (Chatterbox archivo .wav)
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Sube un audio .wav limpio (5 a 15 segundos) para clonar la voz con Chatterbox.
                </p>
              </div>
              <button
                type="button"
                onClick={() => onTestCharacterVoice(character)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md border border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25 cursor-pointer"
              >
                <Volume2 className="w-3.5 h-3.5" />
                <span>Probar voz en el chat</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Archivo .wav guardado en el servidor
                </label>
                <div className="flex gap-2">
                  <select
                    value={character.voiceWavFile}
                    onChange={(e) =>
                      onUpdateCharacter({ voiceWavFile: e.target.value })
                    }
                    className="flex-1 rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-amber-500"
                  >
                    <option value="">Sin archivo .wav (usar voz de respaldo)</option>
                    {wavVoices.map((v) => (
                      <option key={v.filename} value={v.filename}>
                        {v.filename} ({Math.round(v.sizeBytes / 1024)} KB)
                      </option>
                    ))}
                  </select>
                  {character.voiceWavFile && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteWav(character.voiceWavFile)}
                      className="p-2 rounded-lg border border-red-800/60 text-red-300 hover:bg-red-950/40 cursor-pointer"
                      title="Eliminar este .wav del servidor"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>

              <div>
                <input
                  ref={wavInputRef}
                  type="file"
                  accept=".wav,audio/wav,audio/x-wav,audio/*"
                  className="hidden"
                  onChange={(e) => {
                    void handleUploadWav(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  disabled={uploadingWav}
                  onClick={() => wavInputRef.current?.click()}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg border border-slate-700 bg-slate-800/90 text-slate-100 hover:bg-slate-700 disabled:opacity-50 cursor-pointer"
                >
                  {uploadingWav ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Upload className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {uploadingWav ? 'Subiendo .wav...' : 'Subir archivo .wav nuevo'}
                  </span>
                </button>
              </div>
            </div>

            {wavError && (
              <p className="text-xs text-red-300">{wavError}</p>
            )}

            {selectedWavAsset && (
              <div className="space-y-1.5">
                <p className="text-xs text-slate-400 font-mono-tabular">
                  Muestra activa: {selectedWavAsset.filename}
                </p>
                <audio
                  controls
                  src={selectedWavAsset.url}
                  className="w-full h-9"
                />
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Voz integrada de respaldo (si no hay .wav o Chatterbox está apagado)
                </label>
                <select
                  value={character.voiceId}
                  onChange={(e) =>
                    onUpdateCharacter({ voiceId: e.target.value })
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

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <div className="flex justify-between text-xs mb-1.5">
                    <span className="text-slate-300">Velocidad</span>
                    <span className="font-mono-tabular text-slate-400">
                      {character.voiceSpeed.toFixed(2)}x
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.7}
                    max={1.3}
                    step={0.05}
                    value={character.voiceSpeed}
                    onChange={(e) =>
                      onUpdateCharacter({ voiceSpeed: Number(e.target.value) })
                    }
                    className="w-full accent-amber-500 cursor-pointer"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-xs mb-1.5">
                    <span className="text-slate-300">Expresividad</span>
                    <span className="font-mono-tabular text-slate-400">
                      {character.voiceExaggeration.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.1}
                    max={1.2}
                    step={0.05}
                    value={character.voiceExaggeration}
                    onChange={(e) =>
                      onUpdateCharacter({
                        voiceExaggeration: Number(e.target.value),
                      })
                    }
                    className="w-full accent-amber-500 cursor-pointer"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-xs mb-1.5">
                    <span className="text-slate-300">Fidelidad CFG</span>
                    <span className="font-mono-tabular text-slate-400">
                      {character.voiceCfgWeight.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.1}
                    max={1.0}
                    step={0.05}
                    value={character.voiceCfgWeight}
                    onChange={(e) =>
                      onUpdateCharacter({
                        voiceCfgWeight: Number(e.target.value),
                      })
                    }
                    className="w-full accent-amber-500 cursor-pointer"
                  />
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
