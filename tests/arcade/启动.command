#!/bin/zsh
cd "$(dirname "$0")"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if curl -fsS http://127.0.0.1:18736/ | grep -q 星岛试炼; then
 open http://127.0.0.1:18736/
else
 node server.mjs | while read url; do echo "$url"; open "$url"; done
fi
