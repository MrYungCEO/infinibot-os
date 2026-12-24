# SolidCraft CAD (plugin `solidcraft`)

Agents design parametric 3D parts with [SolidCraft](https://github.com/tangency-labs/solidcraft)
(open-source CAD in Rust, Apache-2.0) through its built-in MCP server, and you watch them build live
as a hologram.

## Pieces
| Piece | Where |
|---|---|
| Locate / install / doctor | `src/locate.ts`, `src/install.ts`, `SolidcraftService.doctor()` |
| MCP stdio client | `src/mcp-client.ts` (`mcp --headless --compact --require-allow-path --allow-path <design dir>`) |
| Designs, versions, files | `src/store.ts` → `<stateDir>/plugin-data/solidcraft/designs/<id>/` |
| Builds, frames, kanban link | `src/service.ts` |
| Agent tool `solidcraft` | `src/tool.ts` |
| RPCs `solidcraft.*` | `src/rpc.ts` |
| Mesh/file route | `GET /plugins/solidcraft/file?id=&file=` (gateway auth, allow-listed names only) |
| UI | `ui/page.ts` (/solidcraft), `ui/viewer.ts`, `ui/holo-overlay.ts`, `ui/holo-host.ts` |

## Install (fresh machines)
`solidcraft.install` / tool action `install` / the Install button: reads the release from
api.github.com (tag `releaseTag`, default latest), picks `solidcraft-cli-<ver>-<os>-<arch>`, refuses any
URL outside `github.com/tangency-labs/solidcraft/releases/download/`, checks free disk, verifies SHA-256
against the release's `SHA256SUMS.txt` (no checksum = no install), unpacks into
`~/.local/share/solidcraft/<ver>/` (Windows `%LOCALAPPDATA%\solidcraft`) and writes `current.json`.
No admin rights. Without SolidCraft every surface says so plainly and offers Install.

## Live build
`build {id, commands}` runs each command as a one-step `batch`; after each step that changed bodies it
exports `live/r<rev>.glb` and broadcasts `solidcraft.frame {designId, rev, url, step, total, label}`.
A failing step stops the build, keeps earlier steps, and is reported with its number and SolidCraft's
error. `atomic: true` sends one all-or-nothing batch instead.

## Safety
- SolidCraft may only read/write the design's own folder (`--allow-path`, `--require-allow-path`).
- `file.*`, `app.*`, plugin install and assistant commands are refused in builds and direct calls.
- Only `inspect_design, measure, body_topology, skill_reference, find_commands, describe_command,
  list_commands, check_parameters, version` (read) and `batch, call_command, execute, set_parameter,
  undo, redo` (write) are reachable through `command`.
- The file route serves only `design.sc`, `live/r<N>.glb`, `v<N>/model.<fmt>|design.sc|preview.png`.

## Hand control and the holographic HUD
The viewer listens to pointer and wheel events, so hand control's pinch-drag (orbit), pinch tap
(select a body), scroll and zoom gestures drive it unchanged. A two-finger pose over the viewer pans.
The explode slider and the big toolbar buttons are hand-sized. The HUD gets a "3D CAD designs" data
source. Its page picker can open `/solidcraft` as a transparent, chromeless holographic panel. The
floating Holo CAD overlay sits above the HUD's camera stage and below the hand cursor.
