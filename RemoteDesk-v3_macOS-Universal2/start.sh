#!/bin/zsh
# RemoteDesk-v3 launcher (relay mode, macOS)
# Starts server.py --plain in the background and agent.py in the foreground.
# To stop, press Ctrl+C once: the server is stopped together with the agent.
cd "$(dirname "$0")"

python3 server.py --plain &
SERVER_PID=$!
trap "kill $SERVER_PID 2>/dev/null" EXIT INT TERM

# Give the server a moment to start listening
sleep 2

python3 agent.py
