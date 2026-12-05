#!/bin/bash
# macOS: dê dois cliques neste arquivo
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js não encontrado. Abrindo página de download..."
  open "https://nodejs.org/pt"
  read -p "Pressione Enter para sair"
  exit 1
fi
# atualização geral: encerra servidores Node antigos do app nas portas 3210-3229 (de qualquer cópia da pasta)
if command -v lsof >/dev/null 2>&1; then
  for pid in $(lsof -nP -iTCP:3210-3229 -sTCP:LISTEN -t 2>/dev/null); do
    if ps -p "$pid" -o comm= | grep -qi node; then kill "$pid" 2>/dev/null && echo "  Servidor antigo encerrado (processo $pid)."; fi
  done
fi
echo "  Pasta deste app: $(pwd)"
node server.js
