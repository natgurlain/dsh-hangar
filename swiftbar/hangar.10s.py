#!/usr/bin/python3
"""
SwiftBar / xbar menu-bar widget for Hangar (RTX 3090 + Google Colab G4).

Menu bar examples:
  🟢 3090  ⚫ G4
  🟢 3090  🟡 G4…
  🟢 3090  🟢 G4 12m/30m
  🟢 3090  🟢 G4 📌 12m/30m

Drop (or symlink) this file into your SwiftBar/xbar plugin folder and make it
executable (`chmod +x hangar.10s.py`).

Environment overrides:
  HANGAR_URL           default: http://127.0.0.1:18081
  HANGAR_REMOTE_MODEL  default: qwen4-35b-a3b-colab
  HANGAR_IGNORE_MODELS comma-separated, default: glm-5.3-flash-colab
"""

from __future__ import annotations

from enum import Enum
import json
import os
import shlex
import socket
import sys
from typing import Any, Dict, List, Optional, Set, Tuple
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_BASE_URL = "http://127.0.0.1:18081"
DEFAULT_REMOTE_MODEL = "qwen4-35b-a3b-colab"
DEFAULT_IGNORE_MODELS = ("glm-5.3-flash-colab",)
HTTP_TIMEOUT_S = 5.0


class ModelState(str, Enum):
    UP = "up"
    STARTING = "starting"
    STOPPING = "stopping"
    PARKED = "parked"


class ModelLocation(str, Enum):
    GPU = "gpu"
    REMOTE = "remote"


class HangarAction(str, Enum):
    UP = "up"
    DOWN = "down"
    HOLD = "hold"
    RELEASE = "release"


STATE_DOT: Dict[ModelState, str] = {
    ModelState.UP: "🟢",
    ModelState.STARTING: "🟡",
    ModelState.STOPPING: "🟠",
    ModelState.PARKED: "⚫",
}

STATE_PRIORITY: Dict[ModelState, int] = {
    ModelState.STARTING: 0,
    ModelState.STOPPING: 1,
    ModelState.UP: 2,
    ModelState.PARKED: 3,
}


def get_base_url() -> str:
    return os.environ.get("HANGAR_URL", DEFAULT_BASE_URL).strip().rstrip("/")


def get_default_remote_model() -> str:
    return os.environ.get("HANGAR_REMOTE_MODEL", DEFAULT_REMOTE_MODEL).strip() or DEFAULT_REMOTE_MODEL


def get_ignored_models() -> Set[str]:
    raw = os.environ.get("HANGAR_IGNORE_MODELS")
    if raw is None:
        return set(DEFAULT_IGNORE_MODELS)
    return {item.strip() for item in raw.split(",") if item.strip()}


def parse_state(value: Any) -> ModelState:
    try:
        return ModelState(str(value))
    except ValueError:
        return ModelState.PARKED


def parse_location(value: Any) -> ModelLocation:
    try:
        return ModelLocation(str(value))
    except ValueError:
        return ModelLocation.GPU


def fmt_duration(seconds: float) -> str:
    s = max(0, int(seconds))
    if s < 60:
        return f"{s}s"
    m = s // 60
    if m < 60:
        return f"{m}m"
    h = m // 60
    rem = m % 60
    return f"{h}h" if rem == 0 else f"{h}h{rem}m"


def resolve_ipv4_url(url: str) -> str:
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme != "http" or not parsed.hostname:
        return url
    try:
        ip = socket.gethostbyname(parsed.hostname)
    except OSError:
        return url
    netloc = f"{ip}:{parsed.port}" if parsed.port else ip
    return urllib.parse.urlunsplit((parsed.scheme, netloc, parsed.path, parsed.query, parsed.fragment))


def http_json(method: str, url: str, payload: Optional[Dict[str, Any]] = None) -> Tuple[int, Any]:
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(resolve_ipv4_url(url), data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT_S) as resp:
        raw = resp.read().decode("utf-8")
        return resp.status, (json.loads(raw) if raw.strip() else None)


def detail_for_model(info: Dict[str, Any], state: ModelState, location: ModelLocation) -> str:
    inflight = int(info.get("inflight") or 0)
    waiting = int(info.get("waiting") or 0)
    held = bool(info.get("held"))

    if state == ModelState.UP:
        if inflight > 0 or waiting > 0:
            busy = f"{inflight}+{waiting}q" if waiting > 0 else f"{inflight}"
            return f"📌 {busy}" if held else busy
        idle_timeout = float(info.get("idle_timeout_s") or 0)
        if location == ModelLocation.REMOTE and idle_timeout > 0:
            idle_str = f"{fmt_duration(float(info.get('idle_s') or 0))}/{fmt_duration(idle_timeout)}"
            return f"📌 {idle_str}" if held else idle_str
        return "📌" if held else ""
    if state == ModelState.STARTING:
        uptime = float(info.get("uptime_s") or 0)
        return fmt_duration(uptime) if uptime > 0 else "…"
    if state == ModelState.STOPPING:
        return "stopping"
    return ""


def pick_location_badge(
    models: List[Tuple[str, Dict[str, Any]]],
    location: ModelLocation,
    preferred: Optional[str] = None,
) -> str:
    label = "3090" if location == ModelLocation.GPU else "G4"
    scoped = [(name, info) for name, info in models if parse_location(info.get("location")) == location]
    if not scoped:
        return f"{STATE_DOT[ModelState.PARKED]} {label}"

    scoped.sort(
        key=lambda item: (
            STATE_PRIORITY[parse_state(item[1].get("state"))],
            0 if preferred and item[0] == preferred else 1,
            item[0],
        )
    )
    _, best = scoped[0]
    state = parse_state(best.get("state"))
    detail = detail_for_model(best, state, location)
    return f"{STATE_DOT[state]} {label} {detail}".strip()


def action_cmd(script_path: str, action: HangarAction, model: str, profile: Optional[str] = None) -> str:
    params = [
        f"bash={shlex.quote(sys.executable)}",
        f"param1={shlex.quote(script_path)}",
        f"param2={shlex.quote(action.value)}",
        f"param3={shlex.quote(model)}",
    ]
    if profile:
        params.append(f"param4={shlex.quote(profile)}")
    params.extend(["terminal=false", "refresh=true"])
    return " ".join(params)


def run_action(argv: List[str]) -> int:
    base_url = get_base_url()
    try:
        action = HangarAction(argv[0].lower())
    except ValueError:
        print(f"Unsupported action: {argv[0]}", file=sys.stderr)
        return 1

    model = argv[1] if len(argv) > 1 and argv[1] else get_default_remote_model()
    payload: Dict[str, Any] = {"model": model}
    if action == HangarAction.UP and len(argv) > 2 and argv[2]:
        payload["profile"] = argv[2]

    try:
        http_json("POST", f"{base_url}/hangar/{action.value}", payload)
        return 0
    except Exception as exc:
        print(f"Hangar {action.value} failed: {exc}", file=sys.stderr)
        return 1


def render_menu() -> int:
    base_url = get_base_url()
    default_remote = get_default_remote_model()
    ignored = get_ignored_models()
    script_path = os.path.abspath(__file__)

    try:
        _, payload = http_json("GET", f"{base_url}/hangar/status")
    except Exception as exc:
        print("🔴 Hangar")
        print("---")
        print(f"Unreachable: {base_url} | color=red")
        print(f"{exc} | size=11")
        print("---")
        print("Refresh | refresh=true")
        return 0

    raw_models = payload.get("models") if isinstance(payload, dict) else None
    models: List[Tuple[str, Dict[str, Any]]] = []
    if isinstance(raw_models, dict):
        for name, info in raw_models.items():
            if name in ignored or not isinstance(info, dict):
                continue
            models.append((name, info))

    gpu_badge = pick_location_badge(models, ModelLocation.GPU)
    remote_badge = pick_location_badge(models, ModelLocation.REMOTE, preferred=default_remote)
    print(f"{gpu_badge}  {remote_badge}")
    print("---")

    remote_models = sorted(
        [(n, i) for n, i in models if parse_location(i.get("location")) == ModelLocation.REMOTE],
        key=lambda item: (0 if item[0] == default_remote else 1, item[0]),
    )
    gpu_models = sorted(
        [(n, i) for n, i in models if parse_location(i.get("location")) == ModelLocation.GPU],
        key=lambda item: (STATE_PRIORITY[parse_state(item[1].get("state"))], item[0]),
    )

    if remote_models:
        print("Google Colab G4 | size=11")
        for name, info in remote_models:
            state = parse_state(info.get("state"))
            profile = info.get("profile")
            profiles = [p for p in (info.get("profiles") or []) if isinstance(p, str)]
            held = bool(info.get("held"))
            detail = detail_for_model(info, state, ModelLocation.REMOTE)
            meta = f" ({profile})" if profile else ""
            extra = f" · {detail}" if detail else ""
            print(f"{STATE_DOT[state]} {name}{meta}{extra}")
            if info.get("error"):
                print(f"  Error: {info['error']} | color=red size=11")
            if state == ModelState.PARKED:
                if profiles:
                    for prof in profiles:
                        print(f"--Start {prof} | {action_cmd(script_path, HangarAction.UP, name, prof)}")
                else:
                    print(f"--Start | {action_cmd(script_path, HangarAction.UP, name)}")
            elif state in (ModelState.UP, ModelState.STARTING):
                print(f"--Stop (ends billing) | {action_cmd(script_path, HangarAction.DOWN, name)} color=red")
                if state == ModelState.UP:
                    if held:
                        print(f"--Release hold | {action_cmd(script_path, HangarAction.RELEASE, name)}")
                    else:
                        print(f"--Hold (disable 30m auto-stop) | {action_cmd(script_path, HangarAction.HOLD, name)}")
        print("---")

    if gpu_models:
        print("Local GPU (RTX 3090) | size=11")
        for name, info in gpu_models:
            state = parse_state(info.get("state"))
            profile = info.get("profile")
            profiles = [p for p in (info.get("profiles") or []) if isinstance(p, str)]
            detail = detail_for_model(info, state, ModelLocation.GPU)
            meta = f" ({profile})" if profile else ""
            extra = f" · {detail}" if detail else ""
            print(f"{STATE_DOT[state]} {name}{meta}{extra}")
            if info.get("error"):
                print(f"  Error: {info['error']} | color=red size=11")
            if state == ModelState.PARKED:
                if profiles:
                    for prof in profiles:
                        print(f"--Start {prof} | {action_cmd(script_path, HangarAction.UP, name, prof)}")
                else:
                    print(f"--Start | {action_cmd(script_path, HangarAction.UP, name)}")
            elif state in (ModelState.UP, ModelState.STARTING):
                print(f"--Stop | {action_cmd(script_path, HangarAction.DOWN, name)}")
        print("---")

    print(f"Hangar: {base_url} | size=11")
    print("Refresh | refresh=true")
    return 0


def main() -> int:
    if len(sys.argv) > 1:
        return run_action(sys.argv[1:])
    return render_menu()


if __name__ == "__main__":
    sys.exit(main())
