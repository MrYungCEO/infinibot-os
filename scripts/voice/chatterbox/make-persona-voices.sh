#!/usr/bin/env bash
# Install the Chatterbox reference voices the voice-persona presets bind to
# (src/gateway/voice/persona/persona-presets.ts).
#
# Chatterbox Turbo clones a voice zero-shot from a clean >5 s reference clip
# at <voices dir>/<name>.wav. Each persona voice below is rendered once from
# a local Kokoro voice (Apache-2.0), the same way the existing
# jarvis-bm_george / jarvis-bm_lewis clips were made. The Chatterbox server
# lists the directory on every request, so no restart is needed.
#
# Usage: scripts/voice/chatterbox/make-persona-voices.sh [--dest DIR] [--kokoro URL] [--force]
#   default DEST   ~/.infinibot/chatterbox/voices
#   default KOKORO http://127.0.0.1:8882 (the infinibot-kokoro container)
set -euo pipefail

DEST="${HOME}/.infinibot/chatterbox/voices"
KOKORO="${KOKORO_URL:-http://127.0.0.1:8882}"
FORCE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dest) DEST="$2"; shift 2 ;;
    --kokoro) KOKORO="$2"; shift 2 ;;
    --force) FORCE=1; shift ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done
mkdir -p "$DEST"

# chatterbox voice id | kokoro source voice | reference line (≈7-9 s, plain, even delivery)
VOICES=(
  "street-michael|am_michael|Yo, what's good. I just checked everything on the board, and we're in a solid spot today. Two things are moving, and I'll let you know the second they land."
  "coach-puck|am_puck|Alright, let's go! We made real progress today, and the next step is right in front of us. Keep that energy up, because we are almost there."
  "mentor-heart|af_heart|Hey, it's good to hear from you. Let's take this one step at a time. I'll explain what changed, why it matters, and what you can do next."
  "operator-nicole|af_nicole|Operator here. Status is steady and nothing needs your attention right now. I will give you the next update as soon as the current task completes."
  "sidekick-bella|af_bella|Hey hey, your sidekick is reporting for duty! I took a look around, and honestly, things are going pretty great. Tell me the mission and I'm on it."
  "exec-fenrir|am_fenrir|Good to connect. Bottom line, both priorities are on track and within budget. My recommendation is that we ship the first one today and review the second tomorrow."
)

made=0
for row in "${VOICES[@]}"; do
  IFS='|' read -r name src text <<<"$row"
  out="$DEST/$name.wav"
  if [ -s "$out" ] && [ "$FORCE" -eq 0 ]; then
    echo "keep  $name ($out exists)"
    continue
  fi
  tmp="$(mktemp --suffix=.wav)"
  body="$(python3 -c 'import json,sys;print(json.dumps({"model":"kokoro","input":sys.argv[1],"voice":sys.argv[2],"response_format":"wav","speed":1.0}))' "$text" "$src")"
  curl -fsS -m 60 -H 'Content-Type: application/json' -d "$body" "$KOKORO/v1/audio/speech" -o "$tmp"
  # 24 kHz mono 16-bit, the format the existing reference clips use.
  if command -v ffmpeg >/dev/null 2>&1; then
    ffmpeg -loglevel error -y -i "$tmp" -ac 1 -ar 24000 -sample_fmt s16 "$out"
    rm -f "$tmp"
  else
    mv "$tmp" "$out"
  fi
  echo "made  $name <- kokoro:$src ($out)"
  made=$((made + 1))
done
echo "done: $made new voice(s) in $DEST"
