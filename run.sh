#!/bin/sh
# Serve the app locally and open it in your browser.
cd "$(dirname "$0")"
PORT=${1:-8765}
( sleep 1; open "http://localhost:$PORT" ) &
python3 serve.py "$PORT"
