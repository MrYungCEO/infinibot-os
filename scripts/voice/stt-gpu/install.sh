#!/usr/bin/env bash
# Install (not start) the GPU STT service. Model must already be in ~/models/stt-gpu
# (copied from the infinibot-speaches container's HF cache, or `huggingface-cli download
# deepdml/faster-whisper-large-v3-turbo-ct2 --cache-dir ~/models/stt-gpu`).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DEST="$HOME/.infinibot/services/stt-gpu"
mkdir -p "$DEST" "$HOME/.config/systemd/user"
install -m 0644 "$HERE/server.py" "$HERE/vocabulary.json" "$DEST/"
install -m 0644 "$HERE/infinibot-stt-gpu.service" "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
echo "installed → $DEST ; start with: systemctl --user enable --now infinibot-stt-gpu"
