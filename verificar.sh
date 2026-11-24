#!/bin/sh
# Tipos, testes e validação, com o Claude Code que o app de desktop traz:
# o `claude` do PATH pode ser mais antigo e não conhecer a API dos mods.
set -e
cd "$(dirname "$0")"
CLAUDE=$(ls -d "$HOME/Library/Application Support/Claude/claude-code"/*/*/claude.app/Contents/MacOS/claude 2>/dev/null | sort -V | tail -1)
[ -x "$CLAUDE" ] || CLAUDE=claude
npx tsc -p .
"$CLAUDE" plugin test .
"$CLAUDE" plugin validate .
