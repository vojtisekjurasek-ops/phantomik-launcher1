#!/usr/bin/env bash
cd "$(dirname "$0")"
[ -d node_modules ] || npm install
if [ "$(uname)" = "Linux" ]; then npm run start:linux; else npm start; fi
