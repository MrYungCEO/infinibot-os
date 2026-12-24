#!/usr/bin/env bash
# Install the Chatterbox TTS server as a systemd --user unit (127.0.0.1:8893).
# Disk-lean: the venv reuses a system/user-site torch with CUDA when one exists
# (--system-site-packages) and only Turbo's needed weights are downloaded (~2.8 GB).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DEST="${CHATTERBOX_HOME:-$HOME/.infinibot/chatterbox}"
PY="${PYTHON:-python3.12}"
mkdir -p "$DEST/voices"
cp "$HERE/server.py" "$DEST/server.py"
if [ ! -x "$DEST/venv/bin/python" ]; then
  "$PY" -m venv --system-site-packages "$DEST/venv"
fi
. "$DEST/venv/bin/activate"
if ! python -c "import torch, sys; sys.exit(0 if torch.cuda.is_available() else 1)" 2>/dev/null; then
  echo "No CUDA torch visible — installing torch (cu128) into the venv (~3 GB)…"
  pip install --no-cache-dir torch --index-url https://download.pytorch.org/whl/cu128
fi
pip install --no-cache-dir --no-deps chatterbox-tts==0.1.7
pip install --no-cache-dir --no-deps torchaudio || true
pip install --no-cache-dir librosa==0.11.0 s3tokenizer transformers==5.2.0 diffusers==0.29.0 \
  resemble-perth conformer==0.3.2 "safetensors>=0.5.3" pyloudnorm omegaconf soundfile einops fastapi uvicorn
# torchaudio's C extension must match torch's ABI exactly; chatterbox only needs
# its pure-Python transforms, so disable a mismatched extension instead of
# pulling a second torch.
if ! python -c "import torchaudio" 2>/dev/null; then
  mkdir -p "$DEST/disabled-so"
  mv "$(python -c 'import importlib.util,os;print(os.path.dirname(importlib.util.find_spec("torchaudio").origin))')"/lib/*.so "$DEST/disabled-so/" || true
fi
python - <<'PY'
from huggingface_hub import snapshot_download
snapshot_download("ResembleAI/chatterbox-turbo",
  allow_patterns=["*.safetensors", "*.json", "*.txt", "*.pt", "*.model", "*.yaml"],
  ignore_patterns=["s3gen.safetensors"])  # Turbo loads s3gen_meanflow only
PY
mkdir -p "$HOME/.config/systemd/user"
cp "$HERE/chatterbox-tts.service" "$HOME/.config/systemd/user/chatterbox-tts.service"
systemctl --user daemon-reload
systemctl --user enable --now chatterbox-tts.service
echo "Chatterbox installed — health: curl -s 127.0.0.1:8893/health"
