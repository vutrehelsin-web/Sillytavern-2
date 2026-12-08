#!/usr/bin/env bash
set -euo pipefail

# Diagnóstico, respaldo y unificación segura de SillyTavern Voice en el puerto 8010.
# Uso:
#   bash scripts/vps-port-8010-sync.sh --inspect
#   bash scripts/vps-port-8010-sync.sh --apply [--source /ruta/al/repo] [--target /ruta/activa]

PORT_TARGET="${PORT_TARGET:-8010}"
MODE="inspect"
SOURCE_DIR=""
TARGET_DIR=""
REPO_URL=""
REPO_BRANCH="main"

usage() {
  cat <<'EOF'
Uso:
  vps-port-8010-sync.sh [opciones]

Opciones:
  --inspect            Solo diagnostica el proceso/carpeta en el puerto 8010 (por defecto).
  --apply              Respalda data/ y .env, actualiza el código sobre la instancia del 8010, compila y reinicia.
  --port <num>         Puerto objetivo (por defecto: 8010).
  --target <ruta>      Ruta manual de la instalación activa si no se detecta automáticamente.
  --source <ruta>      Ruta local con el código actualizado (por defecto: carpeta de este script).
  --repo <url>         URL de Git para clonar código actualizado temporalmente antes de sincronizar.
  --branch <rama>      Rama de Git cuando se usa --repo (por defecto: main).
  -h, --help           Muestra esta ayuda.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --inspect)
      MODE="inspect"
      shift
      ;;
    --apply)
      MODE="apply"
      shift
      ;;
    --port)
      PORT_TARGET="${2:-}"
      shift 2
      ;;
    --target)
      TARGET_DIR="${2:-}"
      shift 2
      ;;
    --source)
      SOURCE_DIR="${2:-}"
      shift 2
      ;;
    --repo)
      REPO_URL="${2:-}"
      shift 2
      ;;
    --branch)
      REPO_BRANCH="${2:-}"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Opción no reconocida: $1" >&2
      usage
      exit 1
      ;;
  esac
done

if ! [[ "$PORT_TARGET" =~ ^[0-9]+$ ]] || [[ "$PORT_TARGET" -lt 1 ]] || [[ "$PORT_TARGET" -gt 65535 ]]; then
  echo "Error: puerto inválido '$PORT_TARGET'." >&2
  exit 1
fi

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_SOURCE_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
if [[ -z "$SOURCE_DIR" ]]; then
  SOURCE_DIR="$DEFAULT_SOURCE_DIR"
fi

echo "============================================================"
echo " Diagnóstico del puerto :${PORT_TARGET}"
echo "============================================================"

find_listener_pid() {
  local port="$1"
  local pid=""
  if command -v ss >/dev/null 2>&1; then
    pid="$(ss -tulpn 2>/dev/null | awk -v p=":${port}" '$5 ~ p"$" || $5 ~ p"[^0-9]" {print $0}' | grep -oE 'pid=[0-9]+' | head -n1 | cut -d= -f2 || true)"
  fi
  if [[ -z "$pid" ]] && command -v lsof >/dev/null 2>&1; then
    pid="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | head -n1 || true)"
  fi
  if [[ -z "$pid" ]] && command -v fuser >/dev/null 2>&1; then
    pid="$(fuser -n tcp "$port" 2>/dev/null | awk '{print $1}' || true)"
  fi
  echo "$pid"
}

ACTIVE_PID="$(find_listener_pid "$PORT_TARGET")"
ACTIVE_CMD=""
ACTIVE_CWD=""
MANAGER="desconocido"
MANAGER_REF=""

if [[ -n "$ACTIVE_PID" ]]; then
  ACTIVE_CMD="$(ps -p "$ACTIVE_PID" -o args= 2>/dev/null || true)"
  if [[ -r "/proc/${ACTIVE_PID}/cwd" ]]; then
    ACTIVE_CWD="$(readlink -f "/proc/${ACTIVE_PID}/cwd" 2>/dev/null || true)"
  fi
  echo "PID en escucha : ${ACTIVE_PID}"
  echo "Comando        : ${ACTIVE_CMD:-desconocido}"
  echo "Carpeta real   : ${ACTIVE_CWD:-no legible (ejecuta con sudo si hace falta)}"
else
  echo "No se detectó ningún proceso escuchando actualmente en el puerto ${PORT_TARGET}."
fi

# 1. Revisar PM2
if command -v pm2 >/dev/null 2>&1; then
  echo ""
  echo "--- PM2 ---"
  pm2 list 2>/dev/null || true
  if [[ -n "$ACTIVE_PID" ]]; then
    PARENT_PID="$(ps -p "$ACTIVE_PID" -o ppid= 2>/dev/null | tr -d ' ' || true)"
    PM2_MATCH="$(node -e '
      const { execSync } = require("child_process");
      const targetPid = Number(process.argv[1]);
      const parentPid = Number(process.argv[2] || 0);
      const activeCwd = process.argv[3] || "";
      try {
        const list = JSON.parse(execSync("pm2 jlist", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
        const hit =
          list.find((p) => Number(p.pid) === targetPid) ||
          (parentPid ? list.find((p) => Number(p.pid) === parentPid) : null) ||
          (activeCwd ? list.find((p) => p.pm2_env && p.pm2_env.pm_cwd === activeCwd) : null);
        if (hit) {
          const cwd = hit.pm2_env && hit.pm2_env.pm_cwd ? hit.pm2_env.pm_cwd : "";
          console.log((hit.name || hit.pm_id) + "|" + cwd);
        }
      } catch {}
    ' "$ACTIVE_PID" "${PARENT_PID:-0}" "${ACTIVE_CWD:-}" 2>/dev/null || true)"
    if [[ -n "$PM2_MATCH" ]]; then
      MANAGER="pm2"
      MANAGER_REF="${PM2_MATCH%%|*}"
      PM2_CWD="${PM2_MATCH#*|}"
      [[ -z "$ACTIVE_CWD" && -n "$PM2_CWD" ]] && ACTIVE_CWD="$PM2_CWD"
    fi
  fi
fi

# 2. Revisar systemd (usando cgroup del PID activo o buscando servicios relacionados)
if command -v systemctl >/dev/null 2>&1; then
  echo ""
  echo "--- systemd (unidades relacionadas) ---"
  systemctl list-units --type=service --state=running --no-pager 2>/dev/null | grep -iE 'silly|tavern|ai-stack|node|voice' || echo "(ninguna unidad coincidente visible)"
  if [[ -n "$ACTIVE_PID" && -r "/proc/${ACTIVE_PID}/cgroup" ]]; then
    UNIT_FROM_CGROUP="$(grep -oE 'system\.slice/[A-Za-z0-9_.@-]+\.service' "/proc/${ACTIVE_PID}/cgroup" | head -n1 | cut -d/ -f2 || true)"
    if [[ -z "$UNIT_FROM_CGROUP" ]]; then
      UNIT_FROM_CGROUP="$(grep -oE '[A-Za-z0-9_.@-]+\.service' "/proc/${ACTIVE_PID}/cgroup" | grep -vE '^user@[0-9]+\.service$' | head -n1 || true)"
    fi
    if [[ -n "$UNIT_FROM_CGROUP" ]]; then
      MANAGER="systemd"
      MANAGER_REF="$UNIT_FROM_CGROUP"
      UNIT_WORKDIR="$(systemctl show "$UNIT_FROM_CGROUP" -p WorkingDirectory --value 2>/dev/null || true)"
      [[ -z "$ACTIVE_CWD" && -n "$UNIT_WORKDIR" ]] && ACTIVE_CWD="$UNIT_WORKDIR"
    fi
  fi
  if [[ "$MANAGER" == "desconocido" && -n "$TARGET_DIR" ]]; then
    for unit_name in $(systemctl list-unit-files --type=service --no-legend 2>/dev/null | awk '{print $1}' | grep -iE 'silly|tavern|ai-stack|voice' || true); do
      unit_wd="$(systemctl show "$unit_name" -p WorkingDirectory --value 2>/dev/null || true)"
      unit_exec="$(systemctl show "$unit_name" -p ExecStart --value 2>/dev/null || true)"
      if [[ "$unit_wd" == "$TARGET_DIR" || "$unit_exec" == *"$TARGET_DIR"* ]]; then
        MANAGER="systemd"
        MANAGER_REF="$unit_name"
        [[ -z "$ACTIVE_CWD" && -n "$unit_wd" ]] && ACTIVE_CWD="$unit_wd"
        break
      fi
    done
  fi
fi

# 3. Revisar Docker
if command -v docker >/dev/null 2>&1; then
  echo ""
  echo "--- Docker ---"
  docker ps --format 'table {{.Names}}\t{{.Ports}}\t{{.Status}}' 2>/dev/null || true
  DOCKER_HIT="$(docker ps --filter "publish=${PORT_TARGET}" --format '{{.Names}}' 2>/dev/null | head -n1 || true)"
  if [[ -n "$DOCKER_HIT" ]]; then
    MANAGER="docker"
    MANAGER_REF="$DOCKER_HIT"
    DOCKER_MOUNT="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/app"}}{{.Source}}{{end}}{{end}}' "$DOCKER_HIT" 2>/dev/null || true)"
    [[ -z "$ACTIVE_CWD" && -n "$DOCKER_MOUNT" ]] && ACTIVE_CWD="$DOCKER_MOUNT"
  fi
fi

# Detectar carpetas candidatas en /opt/ai-stack y $HOME
echo ""
echo "--- Carpetas candidatas en la VPS ---"
for candidate in /opt/ai-stack/SillyTavern /opt/ai-stack/Sillytavern-2 /opt/ai-stack/SillyTavern-2 "$HOME/SillyTavern" "$HOME/Sillytavern-2"; do
  if [[ -d "$candidate" ]]; then
    kind="desconocida"
    if [[ -f "$candidate/vite.config.ts" && -f "$candidate/server.ts" ]]; then
      kind="SillyTavern Voice (Vite+Express nuevo)"
    elif [[ -f "$candidate/server.js" || -f "$candidate/config.yaml" ]]; then
      kind="SillyTavern clásico/anterior"
    fi
    echo " - $candidate  ->  $kind"
  fi
done

if [[ -z "$TARGET_DIR" ]]; then
  TARGET_DIR="$ACTIVE_CWD"
fi

echo ""
echo "============================================================"
echo " Resumen detectado"
echo "============================================================"
echo " Gestor probable  : ${MANAGER}${MANAGER_REF:+ (${MANAGER_REF})}"
echo " Carpeta activa   : ${TARGET_DIR:-no detectada}"
if [[ -n "$TARGET_DIR" && -d "$TARGET_DIR" ]]; then
  if [[ -f "$TARGET_DIR/vite.config.ts" && -f "$TARGET_DIR/server.ts" ]]; then
    echo " Tipo en :${PORT_TARGET}   : SillyTavern Voice (Vite+Express)"
  else
    echo " Tipo en :${PORT_TARGET}   : Instalación antigua / distinta (por eso no ves los cambios)"
  fi
fi
echo " Respuesta HTTP   : $(curl -sS --max-time 3 "http://127.0.0.1:${PORT_TARGET}/api/config" | head -c 180 || echo "sin respuesta JSON en /api/config")"
echo ""

if [[ "$MODE" == "inspect" ]]; then
  echo "Modo solo inspección (--inspect): no se modificó ningún archivo."
  echo "Para respaldar datos/.env y actualizar la carpeta activa del puerto ${PORT_TARGET}, ejecuta con --apply."
  exit 0
fi

# ============================================================
# MODO --apply: Respaldo + Unificación + Build + Reinicio
# ============================================================

if [[ -z "$TARGET_DIR" || ! -d "$TARGET_DIR" ]]; then
  echo "Error: no se pudo determinar automáticamente la carpeta activa del puerto ${PORT_TARGET}." >&2
  echo "Pásala manualmente con: --apply --target /ruta/de/la/carpeta" >&2
  exit 1
fi

TEMP_CLONE_DIR=""
cleanup() {
  if [[ -n "$TEMP_CLONE_DIR" && -d "$TEMP_CLONE_DIR" ]]; then
    rm -rf "$TEMP_CLONE_DIR"
  fi
}
trap cleanup EXIT

if [[ -n "$REPO_URL" ]]; then
  if ! command -v git >/dev/null 2>&1; then
    echo "Error: git no está instalado para clonar $REPO_URL." >&2
    exit 1
  fi
  TEMP_CLONE_DIR="$(mktemp -d)"
  echo "Clonando código actualizado (${REPO_BRANCH}) en directorio temporal..."
  git clone --depth 1 --branch "$REPO_BRANCH" "$REPO_URL" "$TEMP_CLONE_DIR"
  SOURCE_DIR="$TEMP_CLONE_DIR"
fi

if [[ ! -f "$SOURCE_DIR/package.json" || ! -f "$SOURCE_DIR/server.ts" || ! -f "$SOURCE_DIR/vite.config.ts" ]]; then
  echo "Error: la carpeta origen '$SOURCE_DIR' no contiene este proyecto (faltan package.json/server.ts/vite.config.ts)." >&2
  echo "Pasa --source /ruta/al/codigo/nuevo o --repo https://github.com/..." >&2
  exit 1
fi

BACKUP_ROOT="/opt/ai-stack/backups"
if [[ ! -w "/opt/ai-stack" ]]; then
  BACKUP_ROOT="$HOME/sillytavern-backups"
fi
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_DIR="${BACKUP_ROOT}/port-${PORT_TARGET}-${STAMP}"
mkdir -p "$BACKUP_DIR"

echo "1/5 Respaldando datos actuales y .env en: ${BACKUP_DIR}"
if [[ -d "$TARGET_DIR/data" ]]; then
  cp -a "$TARGET_DIR/data" "$BACKUP_DIR/data"
fi
if [[ -f "$TARGET_DIR/.env" ]]; then
  cp -a "$TARGET_DIR/.env" "$BACKUP_DIR/.env"
fi
if [[ -f "$TARGET_DIR/config.yaml" ]]; then
  cp -a "$TARGET_DIR/config.yaml" "$BACKUP_DIR/config.yaml"
fi
if [[ -d "$TARGET_DIR/public/chats" ]]; then
  mkdir -p "$BACKUP_DIR/classic-public"
  cp -a "$TARGET_DIR/public/chats" "$BACKUP_DIR/classic-public/"
fi
if [[ -d "$TARGET_DIR/public/characters" ]]; then
  mkdir -p "$BACKUP_DIR/classic-public"
  cp -a "$TARGET_DIR/public/characters" "$BACKUP_DIR/classic-public/"
fi

SRC_REAL="$(readlink -f "$SOURCE_DIR")"
TGT_REAL="$(readlink -f "$TARGET_DIR")"

echo "2/5 Sincronizando código actualizado hacia ${TGT_REAL} (conservando data/ y .env)..."
if [[ "$SRC_REAL" == "$TGT_REAL" ]]; then
  if [[ -d "$TGT_REAL/.git" ]] && command -v git >/dev/null 2>&1; then
    git -C "$TGT_REAL" pull --ff-only || echo "Aviso: git pull no aplicó cambios automáticos; continuando con los archivos locales."
  fi
else
  if command -v rsync >/dev/null 2>&1; then
    rsync -a --delete \
      --exclude 'node_modules/' \
      --exclude 'dist/' \
      --exclude 'data/' \
      --exclude '.env' \
      --exclude '.env.local' \
      --exclude '.env.production' \
      --exclude '.git/' \
      "$SRC_REAL/" "$TGT_REAL/"
  else
    # Fallback limpio sin rsync: preservar data y .env explícitamente
    find "$TGT_REAL" -mindepth 1 -maxdepth 1 \
      ! -name 'data' \
      ! -name '.env' \
      ! -name '.env.local' \
      ! -name '.env.production' \
      ! -name 'node_modules' \
      ! -name '.git' \
      -exec rm -rf {} +
    tar -C "$SRC_REAL" \
      --exclude='./node_modules' \
      --exclude='./dist' \
      --exclude='./data' \
      --exclude='./.env' \
      --exclude='./.env.local' \
      --exclude='./.env.production' \
      --exclude='./.git' \
      -cf - . | tar -C "$TGT_REAL" -xf -
  fi
fi

# Restaurar garantía sobre data/ y .env desde respaldo si faltaran
mkdir -p "$TGT_REAL/data"
if [[ -d "$BACKUP_DIR/data" ]] && [[ -z "$(ls -A "$TGT_REAL/data" 2>/dev/null)" ]]; then
  cp -a "$BACKUP_DIR/data/." "$TGT_REAL/data/"
fi
if [[ -f "$BACKUP_DIR/.env" && ! -f "$TGT_REAL/.env" ]]; then
  cp -a "$BACKUP_DIR/.env" "$TGT_REAL/.env"
fi

echo "3/5 Asegurando PORT=${PORT_TARGET} en .env (sin tocar tus claves)..."
touch "$TGT_REAL/.env"
TMP_ENV="$(mktemp)"
grep -vE '^PORT=' "$TGT_REAL/.env" > "$TMP_ENV" || true
printf 'PORT=%s\n' "$PORT_TARGET" >> "$TMP_ENV"
mv "$TMP_ENV" "$TGT_REAL/.env"
chmod 600 "$TGT_REAL/.env" || true

echo "4/5 Instalando dependencias y compilando producción en ${TGT_REAL}..."
(
  cd "$TGT_REAL"
  npm install || npm install --legacy-peer-deps
  npm run build
)

if [[ ! -f "$TGT_REAL/dist/index.html" ]]; then
  echo "Error: falló la compilación (no se generó dist/index.html)." >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 20)"
START_RUNNER="node"
if [[ "$NODE_MAJOR" -lt 22 ]]; then
  START_RUNNER="${TGT_REAL}/node_modules/.bin/tsx"
fi

echo "5/5 Reiniciando el servicio en puerto ${PORT_TARGET} (${MANAGER}${MANAGER_REF:+: $MANAGER_REF})..."
case "$MANAGER" in
  pm2)
    PM2_EXEC="$(node -e '
      const { execSync } = require("child_process");
      const ref = process.argv[1];
      try {
        const list = JSON.parse(execSync("pm2 jlist", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
        const hit = list.find((p) => String(p.name) === ref || String(p.pm_id) === ref);
        console.log(hit && hit.pm2_env ? (hit.pm2_env.pm_exec_path || "") : "");
      } catch {}
    ' "$MANAGER_REF" 2>/dev/null || true)"
    if [[ "$PM2_EXEC" == *"server.ts"* ]] && [[ "$NODE_MAJOR" -ge 22 ]]; then
      pm2 restart "$MANAGER_REF" --update-env
    else
      pm2 delete "$MANAGER_REF" >/dev/null 2>&1 || true
      (
        cd "$TGT_REAL"
        pm2 start "$START_RUNNER" --name "$MANAGER_REF" -- server.ts "--port=${PORT_TARGET}" --prod
      )
    fi
    pm2 save || true
    ;;
  systemd)
    if systemctl cat "$MANAGER_REF" 2>/dev/null | grep -q 'server\.js'; then
      echo "Aviso: la unidad systemd '${MANAGER_REF}' aún apunta a server.js."
      echo "Actualiza ExecStart a: ${START_RUNNER} ${TGT_REAL}/server.ts --port=${PORT_TARGET} --prod"
      echo "Luego ejecuta: sudo systemctl daemon-reload && sudo systemctl restart ${MANAGER_REF}"
    else
      systemctl restart "$MANAGER_REF"
    fi
    ;;
  docker)
    docker restart "$MANAGER_REF"
    ;;
  *)
    if [[ -n "$ACTIVE_PID" ]]; then
      kill "$ACTIVE_PID" 2>/dev/null || true
      sleep 1
    fi
    (
      cd "$TGT_REAL"
      nohup "$START_RUNNER" server.ts "--port=${PORT_TARGET}" --prod > "$TGT_REAL/data/server-8010.log" 2>&1 &
    )
    ;;
esac

echo ""
echo "Verificando http://127.0.0.1:${PORT_TARGET}/api/config (esperando hasta 15s)..."
HEALTH_OUT=""
HEALTH_OK=0
for attempt in $(seq 1 15); do
  if HEALTH_OUT="$(curl -fsS --max-time 2 "http://127.0.0.1:${PORT_TARGET}/api/config" 2>/dev/null)"; then
    HEALTH_OK=1
    break
  fi
  sleep 1
done

if [[ "$HEALTH_OK" -eq 1 ]]; then
  printf '%s\n' "$HEALTH_OUT" | head -c 400
  echo ""
else
  echo ""
  echo "Error: http://127.0.0.1:${PORT_TARGET}/api/config no respondió tras 15s."
  if [[ "$MANAGER" == "systemd" && -n "$MANAGER_REF" ]]; then
    echo "--- Diagnóstico systemd ($MANAGER_REF) ---"
    systemctl show "$MANAGER_REF" -p WorkingDirectory -p ExecStart -p ActiveState -p SubState 2>/dev/null || true
    systemctl status "$MANAGER_REF" --no-pager -l 2>/dev/null | head -n 25 || true
    echo "--- Últimas líneas de journalctl ($MANAGER_REF) ---"
    journalctl -u "$MANAGER_REF" -n 30 --no-pager 2>/dev/null || true
  elif [[ "$MANAGER" == "pm2" && -n "$MANAGER_REF" ]]; then
    echo "--- Últimas líneas de PM2 ($MANAGER_REF) ---"
    pm2 logs "$MANAGER_REF" --lines 30 --nostream 2>/dev/null || true
  elif [[ -f "$TGT_REAL/data/server-8010.log" ]]; then
    echo "--- Últimas líneas de data/server-8010.log ---"
    tail -n 30 "$TGT_REAL/data/server-8010.log" || true
  fi
  exit 1
fi
echo ""
echo "Listo. Respaldo guardado en: ${BACKUP_DIR}"
