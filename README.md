# SillyTavern Voz — Ollama & Configuración Avanzada

Panel de roleplay en español conectado directamente a **Ollama local** (`http://127.0.0.1:11434`) y síntesis de voz (Chatterbox / ElevenLabs / Web Speech).

## Variables de entorno de Ollama (CORS y red)

El backend de esta aplicación actúa como proxy hacia Ollama (`http://127.0.0.1:11434`), pero si además querés que Ollama acepte peticiones directas desde el navegador, túneles (Cloudflare/ngrok) o la Mini App de Telegram, configurá estas variables de entorno antes de iniciar Ollama:

| Variable | Valor recomendado | Descripción |
| :--- | :--- | :--- |
| `OLLAMA_ORIGINS` | `*` (o tu dominio exacto, ej. `https://tu-tunel.trycloudflare.com,http://localhost:3000`) | Habilita cabeceras CORS en Ollama para evitar errores `403 Forbidden` / bloqueos del navegador. |
| `OLLAMA_HOST` | `127.0.0.1:11434` (o `0.0.0.0:11434` en LAN/Docker) | Dirección y puerto donde escucha el demonio de Ollama. |
| `OLLAMA_NUM_PARALLEL` | `1` | Recomendado en servidores con poca RAM (2–4 GB) para evitar OOM al procesar prompts largos. |
| `OLLAMA_MAX_LOADED_MODELS` | `1` | Mantiene solo 1 modelo cargado en memoria a la vez. |

### Configurar en Linux (systemd)

```bash
sudo systemctl edit ollama.service
```

Agregá dentro de `[Service]`:

```ini
[Service]
Environment="OLLAMA_ORIGINS=*"
Environment="OLLAMA_HOST=127.0.0.1:11434"
Environment="OLLAMA_MAX_LOADED_MODELS=1"
Environment="OLLAMA_NUM_PARALLEL=1"
```

Luego recargá y reiniciá el servicio:

```bash
sudo systemctl daemon-reload
sudo systemctl restart ollama
```

### Variables de entorno opcionales del panel

```env
OLLAMA_BASE_URL=http://127.0.0.1:11434
OLLAMA_MODEL=qwen-uncensored
PORT=3000
```

## Endpoints nuevos del backend

- `GET /api/models` — Consulta `GET /api/tags` en Ollama y devuelve nombre, tamaño en GB, cuantización y cantidad de parámetros.
- `POST /api/models/pull` — Proxy SSE hacia `POST /api/pull` con progreso por capa, bytes, porcentaje y soporte de cancelación al abortar.
- `POST /api/models/delete` (y `DELETE /api/models/delete`) — Proxy hacia `DELETE /api/delete` para eliminar un modelo local.
- `GET /api/config` / `PUT /api/config` — Lee y persiste en disco (`data/ollama-config.json`) el esquema versionado (`version: 1`, `active_model`, `ram_budget_gb`, `models`, `prompts`, `presets`, `prompt_presets`) con validación de tipos/rangos y migración automática.
