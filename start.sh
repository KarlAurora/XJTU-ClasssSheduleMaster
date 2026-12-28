#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$PROJECT_ROOT"

PORT="${PORT:-18721}"
DEV_MODE=0
REBUILD=0
NO_BROWSER=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dev) DEV_MODE=1; shift ;;
    --rebuild) REBUILD=1; shift ;;
    --no-browser) NO_BROWSER=1; shift ;;
    --port)
      if [[ $# -lt 2 ]] || ! [[ "$2" =~ ^[0-9]+$ ]] || (( "$2" < 1024 || "$2" > 65535 )); then
        echo "[ERR ] --port 必须为 1024-65535 之间的整数"
        exit 1
      fi
      PORT="$2"; shift 2 ;;
    *) echo "Unknown option: $1"; exit 1 ;;
  esac
done

open_browser() {
  local target="$1"
  if [[ "$NO_BROWSER" -eq 1 ]]; then return 0; fi
  if command -v open >/dev/null 2>&1; then
    open "$target" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$target" >/dev/null 2>&1 || true
  fi
}

check_health() {
  local p="$1"
  curl -fsS --max-time 2 "http://127.0.0.1:${p}/api/health" 2>/dev/null | grep -q '"read-only-planner"'
}

find_free_port() {
  local start_port="$1"
  node -e '
    const net = require("node:net");
    const base = Number(process.argv[1]) || 18721;
    function probe(p) {
      if (p > base + 30 || p > 65535) process.exit(1);
      const srv = net.createServer();
      srv.once("error", () => probe(p + 1));
      srv.once("listening", () => { srv.close(() => { process.stdout.write(String(p)); process.exit(0); }); });
      srv.listen(p, "127.0.0.1");
    }
    probe(base);
  ' "$start_port"
}

if ! command -v node >/dev/null 2>&1; then
  echo "[ERR ] 未检测到 Node.js，请先安装 Node.js (>= 20): https://nodejs.org/"
  exit 1
fi

PKG_MGR="npm"
if command -v pnpm >/dev/null 2>&1; then
  PKG_MGR="pnpm"
fi

if [[ ! -d "$PROJECT_ROOT/node_modules" ]]; then
  echo "[INFO] 首次启动，正在使用 $PKG_MGR 安装依赖..."
  "$PKG_MGR" install
fi

if [[ "$DEV_MODE" -eq 1 ]]; then
  echo "[INFO] 以开发热重载模式启动 (http://127.0.0.1:18720)..."
  if [[ "$NO_BROWSER" -eq 0 ]]; then
    (
      for _ in $(seq 1 40); do
        sleep 0.5
        if curl -fsS --max-time 1 "http://127.0.0.1:18720" >/dev/null 2>&1; then
          open_browser "http://127.0.0.1:18720"
          break
        fi
      done
    ) &
  fi
  exec "$PKG_MGR" run dev
fi

if [[ "$REBUILD" -eq 0 ]] && check_health "$PORT"; then
  echo "[ OK ] 检测到仙交排课大师已在运行：http://127.0.0.1:${PORT}"
  open_browser "http://127.0.0.1:${PORT}"
  exit 0
fi

needs_build() {
  if [[ "$REBUILD" -eq 1 ]] || [[ ! -f "dist/index.html" ]] || [[ ! -f "dist-server/server/index.js" ]]; then
    return 0
  fi
  local oldest="dist/index.html"
  if [[ "dist-server/server/index.js" -ot "$oldest" ]]; then
    oldest="dist-server/server/index.js"
  fi
  if [[ -n "$(find src shared server -type f -newer "$oldest" -print -quit 2>/dev/null || true)" ]]; then
    return 0
  fi
  for cfg in index.html package.json vite.config.ts tsconfig.json tsconfig.server.json; do
    if [[ -f "$cfg" ]] && [[ "$cfg" -nt "$oldest" ]]; then
      return 0
    fi
  done
  return 1
}

if needs_build; then
  echo "[INFO] 检测到首次运行或源码更新，正在构建 WebUI 与本地只读服务..."
  "$PKG_MGR" run build
fi

TARGET_PORT="$(find_free_port "$PORT" || true)"
if [[ -z "$TARGET_PORT" ]]; then
  echo "[ERR ] 端口 ${PORT}-$((PORT + 30)) 均被占用，请使用 --port 参数指定其他端口。"
  exit 1
fi
if [[ "$TARGET_PORT" != "$PORT" ]]; then
  echo "[WARN] 默认端口 ${PORT} 已被其他程序占用，已自动切换至端口 ${TARGET_PORT}。"
fi
PORT="$TARGET_PORT"

echo "[INFO] 正在启动本地服务：http://127.0.0.1:${PORT} ..."
PORT="$PORT" node dist-server/server/index.js &
SERVER_PID=$!

cleanup() {
  if kill -0 "$SERVER_PID" >/dev/null 2>&1; then
    echo ""
    echo "[INFO] 正在停止本地服务..."
    kill "$SERVER_PID" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT INT TERM

READY=0
for _ in $(seq 1 40); do
  if ! kill -0 "$SERVER_PID" >/dev/null 2>&1; then
    echo "[ERR ] 本地服务启动失败。"
    exit 1
  fi
  if check_health "$PORT"; then
    READY=1
    break
  fi
  sleep 0.25
done

if [[ "$READY" -ne 1 ]]; then
  echo "[ERR ] 等待服务就绪超时。"
  exit 1
fi

echo "[ OK ] WebUI 已就绪：http://127.0.0.1:${PORT}（按 Ctrl+C 停止）"
open_browser "http://127.0.0.1:${PORT}"
wait "$SERVER_PID"
