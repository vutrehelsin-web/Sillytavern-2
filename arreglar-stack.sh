#!/usr/bin/env bash
# arreglar-stack.sh — desactiva Gemini, habilita Ollama/OpenRouter, TTS y SD externos.
# Uso:  sudo bash arreglar-stack.sh
set -Eeuo pipefail

# ===================== CONFIGURACIÓN =====================
APP_DIR="${APP_DIR:-$(pwd)}"
PORT="${PORT:-8010}"
OLLAMA_MODEL="${OLLAMA_MODEL:-llama3.2:3b}"
OLLAMA_URL="${OLLAMA_URL:-http://127.0.0.1:11434}"
CHATTERBOX_URL="${CHATTERBOX_URL:-http://127.0.0.1:8004}"
IMAGE_ENDPOINT_URL="${IMAGE_ENDPOINT_URL:-}"          # URL https pública de tu SD en Kaggle
OPENROUTER_API_KEY="${OPENROUTER_API_KEY:-}"          # opcional, déjalo vacío si no lo usas
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP="$APP_DIR/backups/pre-fix-$STAMP"
LOG="$APP_DIR/data/arreglar-stack.log"
# =========================================================

log(){ printf '\n\033[1;36m[%s]\033[0m %s\n' "$(date +%H:%M:%S)" "$*" | tee -a "$LOG"; }
ok(){ printf '\033[1;32m  ✓\033[0m %s\n' "$*" | tee -a "$LOG"; }
warn(){ printf '\033[1;33m  ! %s\033[0m\n' "$*" | tee -a "$LOG"; }
die(){ printf '\033[1;31m  ✗ %s\033[0m\n' "$*" | tee -a "$LOG"; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Ejecútalo con sudo."
[ -f "$APP_DIR/server.ts" ] || die "No encuentro server.ts en $APP_DIR. Entra a la carpeta del repo o pasa APP_DIR=/ruta."
mkdir -p "$APP_DIR/data" "$BACKUP"
exec > >(tee -a "$LOG") 2>&1

log "1/9 Verificando entorno"
command -v node >/dev/null || die "Node no está instalado."
NODE_MAJOR="$(node -v | sed 's/v\([0-9]*\).*/\1/')"
[ "$NODE_MAJOR" -ge 22 ] || die "Necesitas Node >= 22.6 (tienes $(node -v)). Instala con nvm."
ok "Node $(node -v)"
command -v python3 >/dev/null || die "Falta python3 (lo necesito para el parche)."
MEM_MB=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)
[ "$MEM_MB" -lt 4000 ] && warn "RAM baja (${MEM_MB}MB). Con 3B en CPU va lento; consideralo."
ok "RAM ${MEM_MB}MB"

log "2/9 Respaldo"
cp -a "$APP_DIR/server.ts" "$BACKUP/server.ts"
[ -f "$APP_DIR/.env" ] && cp -a "$APP_DIR/.env" "$BACKUP/.env"
cp -a "$APP_DIR/src/App.tsx" "$BACKUP/App.tsx" 2>/dev/null || true
ok "Respaldo en $BACKUP"

log "3/9 Instalando y arrancando Ollama"
if ! command -v ollama >/dev/null; then
  curl -fsSL https://ollama.com/install.sh | sh || die "Falló la instalación de Ollama."
fi
mkdir -p /etc/systemd/system/ollama.service.d
cat > /etc/systemd/system/ollama.service.d/override.conf <<'EOF'
[Service]
Environment="OLLAMA_ORIGINS=*"
Environment="OLLAMA_HOST=127.0.0.1:11434"
Environment="OLLAMA_MAX_LOADED_MODELS=1"
Environment="OLLAMA_NUM_PARALLEL=1"
Environment="OLLAMA_KEEP_ALIVE=30m"
EOF
systemctl daemon-reload
systemctl enable --now ollama >/dev/null 2>&1 || warn "No pude habilitar ollama.service (¿contenedor sin systemd?)"
for i in $(seq 1 20); do
  curl -fsS --max-time 2 "$OLLAMA_URL/api/tags" >/dev/null 2>&1 && break
  [ "$i" -eq 20 ] && die "Ollama no responde en $OLLAMA_URL"
  sleep 1
done
ok "Ollama arriba en $OLLAMA_URL"

log "4/9 Descargando modelo $OLLAMA_MODEL"
if curl -fsS "$OLLAMA_URL/api/tags" | grep -q "\"$OLLAMA_MODEL\""; then
  ok "Ya estaba descargado"
else
  ollama pull "$OLLAMA_MODEL" || die "No pude descargar $OLLAMA_MODEL"
  ok "Modelo listo"
fi

log "5/9 Escribiendo .env (Gemini apagado)"
cat > "$APP_DIR/.env" <<EOF
# --- Gemini DESACTIVADO ---
GEMINI_API_KEY=
GEMINI_TTS_API_KEY=

# --- Chat: Ollama local ---
CUSTOM_CHAT_BASE_URL="$OLLAMA_URL"
CUSTOM_CHAT_MODEL="$OLLAMA_MODEL"
CUSTOM_CHAT_API_KEY=

# --- OpenRouter (opcional) ---
OPENROUTER_API_KEY="$OPENROUTER_API_KEY"
OPENROUTER_MODEL="openrouter/free"
OPENROUTER_PRESET=

# --- TTS: Chatterbox ---
TTS_ENDPOINT_URL="chatterbox"
CHATTERBOX_URL="$CHATTERBOX_URL"
TTS_API_KEY=
ELEVENLABS_API_KEY=
ELEVENLABS_VOICE_ID="IJwM6jaXXaJ834MtUle6"
ELEVENLABS_MODEL_ID="eleven_multilingual_v2"
DEFAULT_VOICE="camila-ar"

# --- Imágenes: SD en Kaggle ---
IMAGE_ENDPOINT_URL="$IMAGE_ENDPOINT_URL"

# --- Red / auth ---
PORT=$PORT
APP_URL="http://127.0.0.1:$PORT"
ALLOWED_ORIGINS="*"
API_TOKEN=
BRIDGE_API_KEY=
TELEGRAM_BOT_TOKEN=
TELEGRAM_ALLOWED_USER_IDS=
EOF
chmod 600 "$APP_DIR/.env"
ok ".env escrito"

log "6/9 Parcheando server.ts (allowlist abierta)"
python3 - "$APP_DIR/server.ts" <<'PY'
import re, sys, pathlib
p = pathlib.Path(sys.argv[1]); src = p.read_text(encoding="utf-8")
REPL = "const allowedModels = { has: (_m: string) => true } as unknown as Set<string>;"
new, n = re.subn(r"const allowedModels = new Set\(\[[^\]]*\]\);", REPL, src)
if n == 0:
    print("  ✗ No encontré las allowlists; el parche no se aplicó"); sys.exit(1)
p.write_text(new, encoding="utf-8")
print(f"  ✓ Allowlists neutralizadas: {n} bloque(s)")
PY

log "7/9 Instalando dependencias y compilando"
cd "$APP_DIR"
if [ -f bun.lock ] && command -v bun >/dev/null; then bun install --frozen-lockfile
elif [ -f package-lock.json ]; then npm ci --no-audit --no-fund
else npm install --no-audit --no-fund --legacy-peer-deps; fi
npm run build || die "Falló el build"
[ -f dist/index.html ] || die "dist/index.html no existe tras el build"
ok "Build correcto"

log "8/9 Reiniciando servicio"
UNIT="$(grep -rl "$APP_DIR" /etc/systemd/system/*.service 2>/dev/null | head -1 || true)"
if [ -n "$UNIT" ]; then
  systemctl restart "$(basename "$UNIT")" && ok "systemd: $(basename "$UNIT") reiniciado"
elif command -v pm2 >/dev/null && pm2 jlist 2>/dev/null | grep -q "\"$APP_DIR\""; then
  APP_NAME="$(pm2 jlist | python3 -c 'import json,sys,os;d=json.load(sys.stdin);print(next((a["name"] for a in d if a.get("pm2_env",{}).get("pm_cwd")==os.environ["APP_DIR"]),""))' 2>/dev/null)"
  pm2 restart "${APP_NAME:-all}" --update-env && ok "pm2 reiniciado"
elif command -v docker >/dev/null && docker ps --format '{{.Names}}' | grep -q silly; then
  docker restart "$(docker ps --format '{{.Names}}' | grep -m1 silly)" && ok "docker reiniciado"
else
  pkill -f "server.ts --port=$PORT" 2>/dev/null || true
  sleep 1
  nohup node server.ts --port="$PORT" --prod > "$APP_DIR/data/server-$PORT.log" 2>&1 &
  ok "Arrancado con nohup (log: data/server-$PORT.log)"
fi

log "9/9 Verificando"
sleep 4
curl -fsS --max-time 5 "http://127.0.0.1:$PORT/api/health" >/dev/null && ok "HTTP responde" || warn "HTTP no responde todavía; revisa el log"
printf '  Prueba de chat real: '
RESP=$(curl -sS --max-time 90 -X POST "http://127.0.0.1:$PORT/api/chat" \
  -H 'Content-Type: application/json' \
  -d "{\"provider\":\"custom\",\"customBaseUrl\":\"$OLLAMA_URL\",\"customModel\":\"$OLLAMA_MODEL\",\"stream\":false,\"messages\":[{\"role\":\"user\",\"content\":\"Responde solo: funciono\"}]}" 2>/dev/null || true)
if echo "$RESP" | grep -qi "funciono\|funcionó"; then ok "EL CHAT RESPONDE"
elif echo "$RESP" | grep -qi "error"; then warn "El chat devolvió: $(echo "$RESP" | head -c 300)"
else warn "Sin respuesta clara. Revisa: tail -f $APP_DIR/data/server-$PORT.log"; fi

cat <<EOF

Listo. Respaldo en: $BACKUP
Log: $LOG
Si algo sale mal:  cp -a $BACKUP/server.ts $APP_DIR/ && cp -a $BACKUP/.env $APP_DIR/ && npm run build

Ahora en la interfaz, una sola vez:
  1. Ajustes -> Proveedor: "Custom / Ollama", URL $OLLAMA_URL, modelo $OLLAMA_MODEL
  2. Voz: motor "Chatterbox", URL $CHATTERBOX_URL
  3. Imágenes: endpoint $IMAGE_ENDPOINT_URL
EOF