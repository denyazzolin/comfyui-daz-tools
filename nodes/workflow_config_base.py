"""
Shared helpers and REST routes for all WorkflowConfig node classes.
Imported by each class-specific node file (workflow_config_wan22.py, etc.).
Python's module cache guarantees routes are registered exactly once.
"""
import math
import os
import re
import json
import unicodedata
import uuid
from datetime import datetime
from typing import Optional

_NODES_DIR  = os.path.dirname(os.path.abspath(__file__))
_PLUGIN_DIR = os.path.dirname(_NODES_DIR)

try:
    import folder_paths as _fp
except Exception:
    _fp = None


def _resolve_workflows_dir() -> str:
    override_cfg = os.path.join(_PLUGIN_DIR, "dx_root_dir_config.json")
    if os.path.exists(override_cfg):
        try:
            with open(override_cfg, "r", encoding="utf-8") as f:
                cfg = json.load(f)
            custom_dir = cfg.get("workflows_root_dir", "").strip()
            if custom_dir:
                path = custom_dir if os.path.isabs(custom_dir) else os.path.join(_PLUGIN_DIR, custom_dir)
                print(f"[DAZ TOOLS] WorkflowConfig: using custom workflows_root_dir from dx_root_dir_config.json: {path}")
                return path
        except Exception as e:
            print(f"[DAZ TOOLS] WorkflowConfig: could not read dx_root_dir_config.json — {e}")
    if _fp is not None:
        default_dir = os.path.join(_fp.base_path, "user", "default", "workflows")
    else:
        default_dir = os.path.dirname(_PLUGIN_DIR)
    print(f"[DAZ TOOLS] WorkflowConfig: using default workflows root dir: {default_dir}")
    return default_dir


_WORKFLOWS_DIR = _resolve_workflows_dir()

try:
    import comfy.sd as _comfy_sd
except Exception:
    _comfy_sd = None

os.makedirs(_WORKFLOWS_DIR, exist_ok=True)

_MGR_DIR    = os.path.join(_WORKFLOWS_DIR, ".dx_mgr")
CONFIG_FILE = os.path.join(_MGR_DIR, "dx_workflow_configs.json")

# One-time migration: move dx_workflow_configs.json from the old root location into .dx_mgr/
_OLD_CONFIG_FILE = os.path.join(_WORKFLOWS_DIR, "dx_workflow_configs.json")
if os.path.exists(_OLD_CONFIG_FILE) and not os.path.exists(CONFIG_FILE):
    try:
        os.makedirs(_MGR_DIR, exist_ok=True)
        import shutil
        shutil.move(_OLD_CONFIG_FILE, CONFIG_FILE)
        print(f"[DAZ TOOLS] WorkflowConfig: migrated dx_workflow_configs.json → .dx_mgr/")
    except Exception as _e:
        print(f"[DAZ TOOLS] WorkflowConfig: could not migrate dx_workflow_configs.json — {_e}")

CURRENT_SCHEMA = 18
_META_KEY      = "_meta"

# Filenames in _MGR_DIR that match the "dx_*.json" WorkflowConfig pattern but
# belong to a different module (e.g. prompt_stack_base.py's STACKS_FILE) and
# must be excluded from config-file scanning — otherwise they get migrated
# and rewritten under this module's CURRENT_SCHEMA instead of their owner's.
_NON_CONFIG_FILENAMES = {"dx_prompt_stacks.json"}

_LORA_FIELDS = ("lora_1", "lora_2", "lora_3", "lora_4", "lora_5", "lora_6", "lora_7", "lora_8")

# ── Dimensions block ──────────────────────────────────────────────────────────
# Governs how the reference image is resized and what the width/height outputs
# report. Only the four video classes carry it; the Image class has no reference
# image and no IMAGE output, so it has no dimensions block.
_DIM_SCALE_MODES = ("none", "factor", "longest", "fit")

# With use_image on, the output size comes from the image itself, so the two
# modes that derive a size from somewhere else make no sense and are not offered.
_DIM_USE_IMAGE_MODES = ("none", "factor")

# Models want sizes divisible by something, so a calculated size is rounded
# down to a multiple of scale.div. 0 turns that off and leaves the arithmetic
# to land where it lands; anything outside this set is a malformed file and
# reads as the default. Only sizes the rule computes are snapped — a size the
# user typed is theirs, and the editor warns about it instead.
_DIM_DIVISORS    = (0, 8, 16, 32, 64)
_DEFAULT_DIM_DIV = 32

# dim_reference is the id of the image or video the size is measured against —
# the take's own image_path or any extended row. Empty means nothing is named,
# and then there is nothing for use_image or 'longest' to read a size from.
_DEFAULT_DIMENSIONS: dict = {"use_image": False, "dim_reference": "",
                             "scale": {"mode": "none", "value": 1.0,
                                       "div": _DEFAULT_DIM_DIV}}

# The classes that take a reference image, and so are the ones a dimensions block
# is backfilled onto.
_DIM_CLASSES = ("Wan2.2", "ltx2.3", "ltx2.5", "m_h3")

# ── Extended media block ──────────────────────────────────────────────────────
# Named media a take carries in addition to the single image_path/audio_path
# slots: {"images": [...], "videos": [...], "audios": [...]}. Every class has one.
# The default is three empty lists rather than one blank row per list — a row
# with an empty path is indistinguishable from no row at all, and would have to
# be filtered out again by every reader.
_EXTENDED_MEDIA_KEYS = ("images", "videos", "audios")

# An item's "order" is a slot number, not a sort key: the editor offers this many
# slots per list and the nodes load only those, so a list may have holes and a
# slot keeps its name when a neighbour is cleared. Rows past the range are the
# user's own — a hand-edited file keeps them, they are just never loaded.
_EXTENDED_MEDIA_SLOTS = {"images": 7, "videos": 2, "audios": 2}

# How many of the editor's slots for a kind are the take's own fields rather
# than extended_media rows: image slot 1 is image_path and audio slot 1 is
# audio_path, which is why the editor numbers a kind one higher than the file
# does. Those two ride along as slot 0 so everything the editor shows can be
# taken off one link. Mirrors EM_ROOT in daz_workflow_config_shared.js.
_MEDIA_ROOT_SLOTS = {"images": 1, "videos": 0, "audios": 1}

_MEDIA_PATH_KEYS = {"images": "image_path", "videos": "video_path", "audios": "audio_path"}

_SCHEMA_DEFAULTS: dict[int, dict] = {}

_warned_missing: set = set()
# Why the last read of a config file came back empty, by path, so a node that
# then cannot find its scene can say why. Cleared by the next good read.
_load_problems: dict = {}


# ── Path resolution ───────────────────────────────────────────────────────────

def _resolve_path(file: str = None) -> str:
    if not file or file == "(default)":
        return CONFIG_FILE
    basename = os.path.basename(file)
    if not (basename.startswith("dx_") and basename.endswith(".json")):
        raise ValueError(f"[DAZ TOOLS] Invalid config file name: {file!r}")
    return os.path.join(_MGR_DIR, basename)


# ── Core file I/O ─────────────────────────────────────────────────────────────

def _load_file(path: str) -> tuple[dict, dict, int]:
    if not os.path.exists(path):
        _load_problems[path] = f"config file not found at {path}"
        if path not in _warned_missing:
            print(f"[DAZ TOOLS] WorkflowConfig: config file not found at {path}")
            _warned_missing.add(path)
        return {}, {}, CURRENT_SCHEMA
    try:
        with open(path, "r", encoding="utf-8") as f:
            raw = json.load(f)
    except Exception as e:
        _load_problems[path] = f"could not read {os.path.basename(path)} — {e}"
        print(f"[DAZ TOOLS] WorkflowConfig: {_load_problems[path]}")
        return {}, {}, CURRENT_SCHEMA

    if not isinstance(raw, dict):
        _load_problems[path] = f"{os.path.basename(path)} has unexpected format"
        print(f"[DAZ TOOLS] WorkflowConfig: {_load_problems[path]}")
        return {}, {}, CURRENT_SCHEMA
    _load_problems.pop(path, None)

    file_meta    = raw.get(_META_KEY, {})
    file_version = file_meta.get("schema_version", 1)
    effective    = max(file_version, CURRENT_SCHEMA)
    meta_extra   = {k: v for k, v in file_meta.items() if k != "schema_version"}
    configs      = {k: v for k, v in raw.items() if k != _META_KEY}

    if file_version > CURRENT_SCHEMA:
        print(f"[DAZ TOOLS] WorkflowConfig: {os.path.basename(path)} is schema v{file_version} "
              f"(node understands v{CURRENT_SCHEMA}) — skipping migration")
        return configs, meta_extra, effective

    migrated = False
    if file_version < CURRENT_SCHEMA:
        print(f"[DAZ TOOLS] WorkflowConfig: migrating {os.path.basename(path)} "
              f"v{file_version} → v{CURRENT_SCHEMA}")
        configs  = _migrate(configs, file_version)
        migrated = True

    backfilled  = _backfill_master_position(configs)
    backfilled |= _backfill_trail_prompt(configs)
    backfilled |= _backfill_extended_media(configs)
    backfilled |= _backfill_dim_source(configs)
    # Reads the use_for_dim that the two above put where it can be found, and
    # fills the dimensions block that the one below would otherwise leave with
    # nothing pointed at.
    backfilled |= _backfill_media_ids(configs)
    backfilled |= _backfill_dimensions(configs)
    # Last, and after the ids above: a stale from_video names one of them, so
    # which ones are live can only be known once every filled video slot has one.
    backfilled |= _backfill_audio_refs(configs)

    if migrated or backfilled:
        try:
            _write_file(path, configs, meta_extra, effective)
        except Exception as e:
            print(f"[DAZ TOOLS] WorkflowConfig: could not write migrated config — {e}")

    return configs, meta_extra, effective


def _write_file(path: str, configs: dict, meta_extra: dict, effective_schema: int) -> None:
    now = datetime.now().isoformat()
    meta: dict = {
        "schema_version": effective_schema,
        "name":           meta_extra.get("name",       "dx_workflow_configs"),
        "version":        meta_extra.get("version",    "1.0"),
        "created_at":     meta_extra.get("created_at", now),
        "updated_at":     now,
    }
    data: dict = {_META_KEY: meta}
    data.update(configs)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)


# ── Multi-file scanning ───────────────────────────────────────────────────────

def scan_config_files(cls: str = None) -> list[dict]:
    os.makedirs(_MGR_DIR, exist_ok=True)
    results = []
    try:
        candidates = sorted(
            f for f in os.listdir(_MGR_DIR)
            if f.startswith("dx_") and f.endswith(".json")
        )
    except OSError:
        return results

    preset_filename = os.path.basename(_resolve_preset_path())
    for filename in candidates:
        if filename == preset_filename or filename in _NON_CONFIG_FILENAMES:
            continue
        path = os.path.join(_MGR_DIR, filename)
        try:
            configs, meta_extra, _ = _load_file(path)
        except Exception:
            continue
        if cls and not any(e.get("class") == cls for e in configs.values()):
            continue
        results.append({
            "file": filename,
            "name": meta_extra.get("name") or os.path.splitext(filename)[0],
            "path": path,
        })
    return results


# ── Movie Manager helpers ─────────────────────────────────────────────────────

def _sanitize_movie_filename(raw: str) -> str:
    """Turn arbitrary user input into a safe 'dx_<name>.json' basename."""
    stem = os.path.splitext(os.path.basename(str(raw or "").strip()))[0]
    stem = re.sub(r"[^A-Za-z0-9_-]+", "_", stem).strip("_")
    if stem.startswith("dx_"):
        stem = stem[3:]
    if not stem:
        raise ValueError("Filename is required.")
    return f"dx_{stem}.json"


def _movie_file_summary(filename: str, path: str) -> dict:
    configs, meta_extra, _ = _load_file(path)
    scene_counts: dict[str, int] = {}
    for entry in configs.values():
        cls = entry.get("class", "")
        if cls:
            scene_counts[cls] = scene_counts.get(cls, 0) + 1
    created_at = meta_extra.get("created_at", "")
    updated_at = meta_extra.get("updated_at", "")
    if not created_at or not updated_at:
        try:
            stat = os.stat(path)
            created_at = created_at or datetime.fromtimestamp(stat.st_ctime).isoformat()
            updated_at = updated_at or datetime.fromtimestamp(stat.st_mtime).isoformat()
        except OSError:
            pass
    return {
        "file":         filename,
        "name":         meta_extra.get("name") or os.path.splitext(filename)[0],
        "created_at":   created_at,
        "updated_at":   updated_at,
        "scene_counts": scene_counts,
        "total_scenes": sum(scene_counts.values()),
    }


# ── Sets helpers ──────────────────────────────────────────────────────────────

def _get_active_set(entry: dict, version: str = None) -> dict:
    """Return the set matching version, or the last set. Returns {} if no sets."""
    sets = entry.get("sets")
    if not isinstance(sets, list) or not sets:
        return {}
    if version:
        # Strip optional " - label" and " (state)" display suffixes added by the UI
        raw = str(version).split(" - ")[0].split(" (")[0].strip()
        for s in sets:
            if str(s.get("version", "")) == raw:
                return s
    return sets[-1]


def scene_not_found(node_name: str, scene: str, path: str) -> ValueError:
    """The error a node raises when its scene is not in the file it read.

    A file that could not be read reads as empty, so the scene is missing from
    it too — but the reason is the file, and that is what is said then."""
    problem = _load_problems.get(path)
    if problem:
        return ValueError(f"[DAZ TOOLS] {node_name}: '{scene}' could not be loaded — {problem}")
    return ValueError(f"[DAZ TOOLS] {node_name}: '{scene}' not found in "
                      f"{os.path.basename(path)}")


def empty_model_warnings(active_set: dict, fields, node_name: str) -> list:
    """A warning for each model field the take leaves empty, printed and returned.

    fields is the node's own (key, label) pairs; key may be a tuple of fields
    that stand in for each other, warned about only when all are empty. An
    empty field is allowed — the node outputs None for it — but whatever is
    wired to that output fails, so the node says so up front, on the console
    and on its panel."""
    warnings = []
    for key, label in fields:
        keys = key if isinstance(key, tuple) else (key,)
        if not any(_get_name(active_set.get(k)) for k in keys):
            msg = f"{node_name}: no {label} set — its output is empty"
            print(f"[DAZ TOOLS] {msg}")
            warnings.append(msg)
    return warnings


def _next_version(entry: dict) -> str:
    """Return the next auto-incremented version string based on max numeric version in sets."""
    max_v = 0
    for s in entry.get("sets", []):
        v = s.get("version", "")
        if isinstance(v, (int, float)):
            max_v = max(max_v, int(v))
        elif isinstance(v, str) and v.isdigit():
            max_v = max(max_v, int(v))
    return str(max_v + 1)


# ── Schema v1 typed-object accessors ─────────────────────────────────────────

def _get_name(val, default: str = "") -> str:
    if isinstance(val, dict):
        return str(val.get("name") or default)
    return str(val or default)

def _get_text(val, default: str = "") -> str:
    if isinstance(val, dict):
        return str(val.get("text") or default)
    return str(val or default)

def _get_master_position(val, default: str = "before") -> str:
    if isinstance(val, dict):
        pos = val.get("position")
        return pos if pos in ("before", "after") else default
    return default


def resolve_prompt_output(entry: dict) -> tuple[str, str, str, bool, str]:
    """Combine a set/prompt's master_prompt + positive_prompt into the effective
    positive text, per the smart/beats/timecode/simple/h3 relay rule shared by
    every WorkflowConfig class. trail_prompt (if any) is also merged onto the
    end of pos_out (after a blank line) but is additionally returned on its
    own, so callers like PromptStackSplitter can externalize it as a separate
    output. Returns (master_text, pos_out, neg_text, is_relay, trail_text)."""
    pos_prompt_val    = entry.get("positive_prompt")
    prompt_type       = pos_prompt_val.get("type", "smart") if isinstance(pos_prompt_val, dict) else "smart"
    master_prompt_val = entry.get("master_prompt")
    master_text       = _get_text(master_prompt_val)
    pos_text          = _get_text(pos_prompt_val)
    neg_text          = _get_text(entry.get("negative_prompt"))
    trail_text        = _get_text(entry.get("trail_prompt"))
    is_relay          = prompt_type == "smart"
    if is_relay:
        pos_out = pos_text
    elif prompt_type in ("beats", "timecode", "simple", "h3") and _get_master_position(master_prompt_val) == "after":
        pos_out = "\n\n".join(p for p in (pos_text, master_text) if p)
    else:
        pos_out = "\n\n".join(p for p in (master_text, pos_text) if p)
    pos_out = "\n\n".join(p for p in (pos_out, trail_text) if p)
    return master_text, pos_out, neg_text, is_relay, trail_text

def _get_path(val, default: str = "") -> str:
    if isinstance(val, dict):
        return str(val.get("path") or default)
    return str(val or default)

def _get_file(val, default: str = "") -> str:
    if isinstance(val, dict):
        return str(val.get("file") or default)
    return str(val or default)

# Names Windows keeps for devices, whatever the extension — a file called
# "con.mp4" cannot be created there.
_WIN_RESERVED_NAMES = {"CON", "PRN", "AUX", "NUL",
                       *(f"COM{i}" for i in range(1, 10)),
                       *(f"LPT{i}" for i in range(1, 10))}

# Long enough for any version and label someone types, short enough that the
# output directory still has room under Windows' 260-character path limit.
_TAKE_NAME_MAX = 100


def _safe_name_part(text) -> str:
    """One piece of a file name that every OS accepts.

    Accents are folded to their ASCII letter, and every run of anything that is
    not a letter, digit or dash becomes one underscore — which covers spaces,
    separators, brackets and the characters Windows refuses (<>:"/\\|?*).
    A run that holds a dash becomes a single dash, so "Scene 1 - Test" gives
    "Scene_1-Test"."""
    ascii_text = (unicodedata.normalize("NFKD", str(text or ""))
                  .encode("ascii", "ignore").decode("ascii"))
    name = re.sub(r"[^A-Za-z0-9-]+", "_", ascii_text)
    return re.sub(r"_*-[-_]*", "-", name).strip("_-")


# Characters Windows refuses in a file or folder name; Unix and macOS accept them.
_WIN_BAD_CHARS = re.compile(r'[<>:"|?*\x00-\x1f]')


def _clean_path(path: str) -> str:
    """A typed output path made valid on Windows, Linux and macOS, changing only
    what would break: "\\" becomes "/", refused characters become "_", trailing
    dots and spaces go, device names get a "_" in front, and empty, "." and ".."
    parts are dropped along with a leading "/" or drive letter — so the path
    stays inside the output folder. "video/h3/My Tests" is left as it is."""
    path = re.sub(r"^[A-Za-z]:", "", str(path or "").replace("\\", "/"))
    parts = []
    for seg in path.split("/"):
        seg = _WIN_BAD_CHARS.sub("_", seg).rstrip(". ")
        if seg in ("", ".", ".."):
            continue
        if seg.split(".")[0].upper() in _WIN_RESERVED_NAMES:
            seg = f"_{seg}"
        parts.append(seg)
    # A trailing "/" means "this folder, no name of its own" — keep it.
    return "/".join(parts) + ("/" if parts and path.endswith("/") else "")


def resolve_filename(active_set: dict) -> str:
    """The filename output of a take, always passed through _clean_path.

    With from_take on, the last part of the path — the file's own name — is
    replaced by the take's version and label, so "video/h3/test" on take 4
    "Jennifer Scene 1" becomes "video/h3/4_Jennifer_Scene_1". A take whose
    version and label both sanitise to nothing keeps the typed name."""
    val  = active_set.get("filename")
    file = _get_file(val)
    if isinstance(val, dict) and val.get("from_take"):
        name = "_".join(p for p in (_safe_name_part(active_set.get("version")),
                                    _safe_name_part(active_set.get("label"))) if p)
        name = name[:_TAKE_NAME_MAX].rstrip("_-")
        if name:
            cut  = max(file.rfind("/"), file.rfind("\\"))
            file = file[:cut + 1] + name
    return _clean_path(file)


def _stamp_filename(s: dict) -> None:
    """Store the resolved filename, so the saved file is the cleaned path with
    the version and label the take was saved with."""
    v = s.get("filename")
    if isinstance(v, dict):
        v["file"] = resolve_filename(s)


def _get_int(val, default: int = 0) -> int:
    if isinstance(val, dict):
        v = val.get("value")
        if v is None:
            return default
        try:
            return int(v)
        except (ValueError, TypeError):
            return default
    if val is None:
        return default
    try:
        return int(val)
    except (ValueError, TypeError):
        return default

def _get_float(val, default: float = 0.0) -> float:
    if isinstance(val, dict):
        v = val.get("value")
        if v is None:
            return default
        try:
            return float(v)
        except (ValueError, TypeError):
            return default
    if val is None:
        return default
    try:
        return float(val)
    except (ValueError, TypeError):
        return default

def _get_gguf(val) -> bool:
    if isinstance(val, dict):
        return bool(val.get("gguf", False))
    return False

def _get_flag_label(val, default: str = "") -> str:
    if isinstance(val, dict):
        return str(val.get("label") or default)
    return default

def _get_flag_value(val) -> bool:
    if isinstance(val, dict):
        return bool(val.get("value", False))

def _get_custom_value(val, default: str = "") -> str:
    if isinstance(val, dict):
        v = val.get("value")
        return str(v) if v is not None else default
    return str(val) if val else default
    return False

# A take's state. "" (the default) and null both read as "draft".
_TAKE_STATES = ("draft", "candidate", "final")

def _get_state(val) -> str:
    return val if val in _TAKE_STATES else ""

def _get_seed_randomize(val) -> bool:
    if isinstance(val, dict):
        return bool(val.get("randomize", False))
    return False

_PROMPT_TYPE_TO_INT = {"smart": 1, "beats": 2, "simple": 3, "timecode": 4, "h3": 5}

def _get_prompt_type_int(val, default: int = 1) -> int:
    t = val.get("type", "smart") if isinstance(val, dict) else "smart"
    return _PROMPT_TYPE_TO_INT.get(t, default)


def _coerce_dimensions(val) -> dict:
    """Normalise anything into the canonical dimensions block. Never raises and
    never returns a partial block, so every reader downstream can assume the
    shape {"use_image": bool, "dim_reference": str,
           "scale": {"mode": str, "value": float, "div": int}}."""
    src   = val if isinstance(val, dict) else {}
    scale = src.get("scale") if isinstance(src.get("scale"), dict) else {}

    mode = str(scale.get("mode") or "none")
    if mode not in _DIM_SCALE_MODES:
        mode = "none"

    try:
        value = float(scale.get("value", 1.0))
    except (ValueError, TypeError):
        value = 1.0

    # A block written before div existed gets the default; an explicit null or
    # "" is a deliberate "off", the same as 0, and must not start snapping
    # sizes that were not being snapped before.
    raw = scale.get("div", _DEFAULT_DIM_DIV)
    if raw is None or raw == "":
        div = 0
    else:
        try:
            div = int(raw)
        except (ValueError, TypeError):
            div = _DEFAULT_DIM_DIV
        if div not in _DIM_DIVISORS:
            div = _DEFAULT_DIM_DIV

    return {"use_image": bool(src.get("use_image", False)),
            "dim_reference": str(src.get("dim_reference") or ""),
            "scale": {"mode": mode, "value": value, "div": div}}


def _get_dimensions(set_obj: dict) -> dict:
    """Return a set's dimensions block, coerced. Missing means 'do nothing'."""
    return _coerce_dimensions(set_obj.get("dimensions"))


def _coerce_media_item(kind: str, val) -> dict:
    """Normalise one extended_media row. Unknown keys are dropped, so what lands
    in the file after a save is exactly the documented shape."""
    src      = val if isinstance(val, dict) else {}
    path_key = _MEDIA_PATH_KEYS[kind]
    item = {
        "name":   str(src.get("name") or ""),
        # What dimensions.dim_reference points at. Minted by the editor when a
        # slot is filled and dropped when it is emptied, so it identifies the
        # media rather than the slot: a re-pick keeps it, a clear ends it.
        "id":     str(src.get("id") or ""),
        "order":  _get_int(src.get("order"), 0),
        path_key: str(src.get(path_key) or ""),
    }
    if kind == "videos":
        # The window the editor's handles set: start_frame is 1-based, with 0
        # meaning the same as 1 so that both ways of saying "from the top"
        # work, and cap_frames counts on from there with 0 meaning "to the end".
        item["start_frame"] = max(0, _get_int(src.get("start_frame"), 0))
        item["cap_frames"]  = max(0, _get_int(src.get("cap_frames"), 0))
        # Whether the clip's own sound rides along beside its frames — its track,
        # or silence the clip's length when it has none. On unless turned off.
        item["include_audio"] = bool(src.get("include_audio", True))
    if kind == "audios":
        # The id of a video this slot once took its track off. No longer read or
        # offered — a video hands on its own sound now — and kept only so a file
        # that carries it keeps its shape.
        item["from_video"] = str(src.get("from_video") or "")
    else:
        # Whether the dimensions rule resizes this one. Any number of slots may
        # carry it, and each is scaled by its own size — what the rule measures
        # is dim_reference's business, not this flag's.
        item["use_for_dim"] = bool(src.get("use_for_dim", False))
    if kind == "images":
        # Whether this still is first cut down to the node's own divisor — see
        # _apply_dim_rule. The divisor is the class's, not the take's.
        item["force_div_by"] = bool(src.get("force_div_by", False))
    return item


def _coerce_extended_media(val) -> dict:
    """Normalise the whole block. Never truncates — the slot counts govern what
    the editor shows and what the nodes load, not what the file may hold."""
    src = val if isinstance(val, dict) else {}
    out: dict = {}
    for kind in _EXTENDED_MEDIA_KEYS:
        raw = src.get(kind)
        out[kind] = [_coerce_media_item(kind, item) for item in raw] if isinstance(raw, list) else []
    return out


def _merge_extended_media(stored, incoming) -> dict:
    """Overlay the editor's slots onto what the file already holds.

    The editor only ever sees slots 1..N of each list, so everything else — rows
    with an out-of-range order, and duplicates past the first at a given order —
    rides through untouched instead of being dropped by a save that never
    included them. An in-range slot the editor sent nothing for was cleared on
    purpose, so it does not come back.
    """
    stored_src     = stored if isinstance(stored, dict) else {}
    incoming_block = _coerce_extended_media(incoming)
    merged: dict = {}
    for kind in _EXTENDED_MEDIA_KEYS:
        limit    = _EXTENDED_MEDIA_SLOTS[kind]
        replaced = set()
        kept     = []
        raw_list = stored_src.get(kind)
        for raw in raw_list if isinstance(raw_list, list) else []:
            order = _get_int(raw.get("order"), 0) if isinstance(raw, dict) else 0
            if 1 <= order <= limit and order not in replaced:
                replaced.add(order)   # the editor is authoritative for this slot
                continue
            # carried through exactly as stored, unknown keys and all
            kept.append(raw)
        merged[kind] = incoming_block[kind] + kept
    return merged


def _round_dim(v: float) -> int:
    """Round a computed pixel size, never below 1 — a zero-sized output would
    make the resize itself throw rather than just look wrong."""
    try:
        return max(1, int(round(float(v))))
    except (ValueError, TypeError, OverflowError):
        return 1


def _snap_dim(v: float, div: int) -> int:
    """A computed pixel size rounded down to a multiple of div, or just rounded
    when div is 0. Never below one whole step: a size smaller than the divisor
    has no multiple under it to land on, and 0 px would throw."""
    n = _round_dim(v)
    if div <= 0:
        return n
    return max(div, (n // div) * div)


def _dim_step(div: int, force: int) -> int:
    """What the rule snaps to for a still that is also forced to a multiple of
    force: a multiple of both, so the one resize lands on a size each accepts."""
    if div <= 0 or force <= 0:
        return max(div, force, 0)
    return math.lcm(div, force)


# How far below its own size a forced still may go looking for a shape that
# fits its divisor — see _forced_size.
_FORCE_MIN_SCALE = 0.9


def _forced_size(iw: int, ih: int, n: int) -> tuple:
    """The size a still marked force_div_by is brought to: both sides multiples
    of n, never larger than its own, and as close to its own shape as any such
    size within _FORCE_MIN_SCALE of it. Largest wins a tie. The shape is rarely
    exact, so the resize centre-crops the sliver left over rather than
    stretching. A still too small to search falls back to each side snapped.

    Mirrored by forcedSize in the editor; keep the arithmetic in step."""
    long, short = max(iw, ih), min(iw, ih)
    short_max = (short // n) * n
    ratio = short / long
    best = None
    size = (long // n) * n
    while size >= n and size >= long * _FORCE_MIN_SCALE:
        ideal = size * ratio
        for s in (math.floor(ideal / n) * n, math.ceil(ideal / n) * n):
            if s < n or s > short_max:
                continue
            err = abs(s / size - ratio)
            if best is None or err < best[2]:
                best = (size, s, err)
        size -= n
    if best is None:
        return _snap_dim(iw, n), _snap_dim(ih, n)
    return (best[0], best[1]) if iw >= ih else (best[1], best[0])


def _scale_image(image, width: int, height: int, crop: str, node_name: str):
    """Resize an NHWC image batch with lanczos. crop 'center' cover-scales and
    centre-crops to the target aspect; 'disabled' stretches to fit exactly.
    comfy.utils is imported lazily so this module stays importable outside a
    running ComfyUI."""
    if image is None or width <= 0 or height <= 0:
        return image
    try:
        import comfy.utils
    except Exception as e:
        print(f"[DAZ TOOLS] {node_name}: could not import comfy.utils to resize the "
              f"reference image — leaving it unscaled ({e})")
        return image
    samples = image.movedim(-1, 1)
    scaled  = comfy.utils.common_upscale(samples, width, height, "lanczos", crop)
    return scaled.movedim(1, -1)


def _tensor_size(image) -> tuple:
    """(width, height) of an NHWC image batch, (0, 0) for anything unreadable."""
    if image is None:
        return 0, 0
    try:
        return int(image.shape[2]), int(image.shape[1])
    except Exception:
        return 0, 0


def _media_by_id(active_set: dict, media_id: str):
    """The media in a set carrying this id, as (kind, path, force_div_by), or None.

    The take's own image_path counts as an image, the same way the editor counts
    it as image slot 1. Rows the editor never shows are searched too: an id is
    only ever there because something wrote it, and a hand-edited file naming one
    of them means it.
    """
    img = active_set.get("image_path")
    if isinstance(img, dict) and str(img.get("id") or "") == media_id:
        return "images", _get_path(img), bool(img.get("force_div_by", False))
    block = _coerce_extended_media(active_set.get("extended_media"))
    for kind in ("images", "videos"):
        for item in block[kind]:
            if item["id"] == media_id:
                return (kind, item[_MEDIA_PATH_KEYS[kind]],
                        item.get("force_div_by", False))
    return None


def _dim_reference_size(active_set: dict, node_name: str, div_by: int = 0) -> tuple:
    """(width, height, forced) of the media the dimensions block measures against.

    A still marked force_div_by is measured at the size it is forced down to,
    since that is the size it goes on to be scaled from; forced says so.

    Read off the file rather than off any tensor the node happens to be holding:
    the reference may be a slot this node never loads, and the reference image it
    does load has already been resized by the time extended media is resolved.
    Neither read decodes anything — a still is opened lazily and a clip has its
    header probed. Anything that cannot be measured is (0, 0), which every reader
    below treats as "no size to work from".
    """
    ref = _get_dimensions(active_set)["dim_reference"]
    if not ref:
        return 0, 0, False
    found = _media_by_id(active_set, ref)
    if found is None:
        return 0, 0, False
    kind, path, forced = found
    if not path:
        return 0, 0, False
    prefix = f"{node_name}: dimensions reference"
    try:
        full = _resolve_media_path(path, prefix)
        if kind == "images":
            from PIL import Image
            with Image.open(full) as im:
                w, h = int(im.width), int(im.height)
            if forced and div_by > 0 and w and h:
                return _forced_size(w, h, div_by) + (True,)
            return w, h, False
        from .video_utils import probe_video_file
        info = probe_video_file(full, prefix)
        return int(info.get("width") or 0), int(info.get("height") or 0), False
    except Exception as e:
        print(f"[DAZ TOOLS] {prefix}: could not measure '{path}' — "
              f"falling back to the stored size ({e})")
        return 0, 0, False


def _dim_plan(active_set: dict, node_name: str, div_by: int = 0) -> tuple:
    """A set's dimensions block resolved once, as (mode, value, width, height, div).

    width and height are what the node reports. The mode travels with them
    because it is also applied to every slot marked use_for_dim, each against
    its own size — so the rule is worked out here and applied per media below.

    use_image on takes the size from the reference media and ignores the stored
    width/height entirely; only 'none' and 'factor' are meaningful there, and
    anything else is treated as 'none'. With nothing to measure the stored size
    is passed straight through — the editor writes the already-scaled size into
    it, so re-applying the factor here would double it.

    With use_image off the stored width and height are the input to the rule:

      none    — nothing is touched.
      factor  — width, height and every marked media are each scaled by the
                value, so every one of them keeps its own aspect ratio.
      longest — the longest side becomes the value, the outputs following the
                reference media's new size. With nothing to measure the rule
                falls back to scaling the stored size.
      fit     — marked media are cover-scaled and centre-cropped to the stored
                width x height, which are output unchanged. One smaller than the
                box on both axes is stretched to fill it instead, since the point
                of the mode is to avoid padding.

    Every size the rule computes is then snapped down to a multiple of
    scale.div. 'fit' computes nothing — its target is the stored width and
    height as typed — so it is the one mode div does not touch.

    The stored width/height are never rewritten from here. They are the input to
    the rule, so scaling them in place would compound on every run.

    div_by is the node's own divisor for stills marked force_div_by. A forced
    reference is measured at its forced size, and a size computed from it is
    snapped to a multiple of both divisors — the same step _apply_dim_rule takes
    for that still, so what is reported is what it comes out at.
    """
    dims   = _get_dimensions(active_set)
    mode   = dims["scale"]["mode"]
    value  = dims["scale"]["value"]
    div    = dims["scale"]["div"]
    width  = _get_int(active_set.get("width"))
    height = _get_int(active_set.get("height"))
    rw, rh, forced = _dim_reference_size(active_set, node_name, div_by)
    ref_step = _dim_step(div, div_by) if forced else div
    step     = div

    if dims["use_image"]:
        if rw > 0 and rh > 0:
            width, height = rw, rh
            step = ref_step
            if mode not in _DIM_USE_IMAGE_MODES:
                mode = "none"
        else:
            mode = "none"

    if mode == "factor":
        if value <= 0:
            print(f"[DAZ TOOLS] {node_name}: scale factor {value} is not positive — "
                  f"leaving the size and the media alone")
            return "none", value, width, height, div
        return (mode, value, _snap_dim(width * value, step),
                _snap_dim(height * value, step), div)

    if mode == "longest":
        target = int(value)
        if target <= 0:
            print(f"[DAZ TOOLS] {node_name}: longest dimension {target} is not positive — "
                  f"leaving the size and the media alone")
            return "none", value, width, height, div
        if rw > 0 and rh > 0:
            factor = target / max(rw, rh)
            width, height = (_snap_dim(rw * factor, ref_step),
                             _snap_dim(rh * factor, ref_step))
        elif max(width, height) > 0:
            factor = target / max(width, height)
            width, height = (_snap_dim(width * factor, div),
                             _snap_dim(height * factor, div))
        return mode, value, width, height, div

    return mode, value, width, height, div


def _apply_dim_rule(image, plan: tuple, node_name: str, force: int = 0):
    """Resize one media by a resolved plan, against its own size.

    force is the node's divisor for a still marked force_div_by, 0 otherwise. Its
    size is first brought to a multiple of it by _forced_size, and the rule then
    works from that size, snapping to a multiple of both divisors. Only the
    arithmetic is done in two steps: the image is resampled once, straight to
    where it ends up, centre-cropped rather than stretched so that it keeps its
    shape. 'fit' has a target of its own, so it ignores force.
    """
    mode, value, width, height, div = plan
    iw, ih = _tensor_size(image)
    if not iw or not ih:
        return image

    if mode == "fit" and width > 0 and height > 0:
        crop = "disabled" if (iw < width and ih < height) else "center"
        return _scale_image(image, width, height, crop, node_name)

    w, h = _forced_size(iw, ih, force) if force > 0 else (iw, ih)
    step = _dim_step(div, force)
    if mode == "factor":
        w, h = _snap_dim(w * value, step), _snap_dim(h * value, step)
    elif mode == "longest":
        factor = int(value) / max(w, h)
        w, h = _snap_dim(w * factor, step), _snap_dim(h * factor, step)

    if (w, h) == (iw, ih):
        return image
    return _scale_image(image, w, h, "center" if force > 0 else "disabled", node_name)


def resolve_dimensions(active_set: dict, image, node_name: str, div_by: int = 0):
    """Apply a set's dimensions block to the reference image, returning
    (image, width, height).

    The size the node reports is the plan's; the image itself is resized only if
    it is one of the media marked use_for_dim, which is now a per-slot choice
    rather than a property of the reference image. See _dim_plan for the rules.
    div_by is the node's divisor for force_div_by.
    """
    plan = _dim_plan(active_set, node_name, div_by)
    img  = active_set.get("image_path")
    if isinstance(img, dict):
        image = _apply_media_resize(image, bool(img.get("use_for_dim")), plan, node_name,
                                    div_by if img.get("force_div_by") else 0)
    return image, plan[2], plan[3]


def _resolve_media_path(path: str, error_prefix: str) -> str:
    """Absolute path for an extended_media row, relative ones resolving against
    ComfyUI's input directory the same way the reference image slot does."""
    if os.path.isabs(path):
        full = path
    elif _fp is not None:
        full = os.path.join(_fp.get_input_directory(), path)
    else:
        full = os.path.abspath(path)
    if not os.path.exists(full):
        raise ValueError(f"[DAZ TOOLS] {error_prefix}: file not found at '{full}'")
    return full


def _load_media_image(full_path: str):
    """Read a still into a single-image IMAGE batch. Pillow, numpy and torch are
    imported here so the module keeps loading outside a running ComfyUI."""
    from PIL import Image
    import numpy as np
    import torch
    img = Image.open(full_path).convert("RGB")
    arr = np.array(img).astype(np.float32) / 255.0
    return torch.from_numpy(arr)[None,]


def _apply_media_resize(image, marked: bool, plan: tuple, node_name: str, force: int = 0):
    """Scale one extended media by the take's dimensions rule, if it asked to be.

    Stills only. A clip is scaled inside its decode instead, a chunk at a time,
    so that it never exists whole at its source resolution; the rule below is
    what gets handed down there. An unmarked slot is handed straight back — the
    flag on the row is the whole of the decision — unless force asks for it to
    be cut down to that divisor, which it then is, with the rule left out.
    """
    if marked:
        return _apply_dim_rule(image, plan, node_name, force)
    if force > 0:
        return _apply_dim_rule(image, ("none",) + tuple(plan[1:]), node_name, force)
    return image


def _get_media_name(value) -> str:
    """The name beside a take's own image_path / audio_path, or "" for none.

    Its own reader rather than _get_name, which is for the model-and-strength
    objects and would read a plain path string as a name."""
    return str(value.get("name", "") or "") if isinstance(value, dict) else ""


def _fit_audio_to_video(audio: dict, video, audio_grid, prefix: str) -> None:
    """Fit a video slot's own sound to that slot's decoded frames, in place.

    A muxed file's audio stream rarely ends exactly where its frames do, and an
    encoder that turns both back into latents rejects the pair when the audio
    comes out a token short or long. video is the slot's (frame_count, fps, path)
    as decoded, so whatever window the user trimmed is what the audio is fitted
    to; with None for either there is nothing to keep in step.

    audio_grid is the node's (audio latent rate, video rate). With it, the audio
    is fitted to a whole number of audio tokens — round(frames * audio_rate /
    video_rate), the op order an encoder's validator uses — rather than to the
    clip's own duration, which can fall between two tokens. Without it, the clip's
    duration at its own fps is the target.

    The sample count is rounded up, not to nearest: at 44.1 kHz a token or frame
    can end on half a sample, and rounding that down leaves the audio a hair
    short of the boundary — one token short to an encoder that floors.
    """
    if video is None or audio is None:
        return
    frames, fps, src = video
    sr = int(audio["sample_rate"])
    if audio_grid:
        audio_rate, video_rate = audio_grid
        tokens  = round(frames * audio_rate / video_rate)
        samples = math.ceil(tokens * sr / audio_rate)
        if fps and abs(fps - video_rate) > 0.01:
            print(f"[DAZ TOOLS] {prefix}: source is {fps:.3f} fps, not {video_rate} — "
                  f"fitting the audio to {frames} frames at {video_rate} fps")
        detail = f"{frames} frames ({tokens} audio tokens at {audio_rate} Hz)"
    elif fps > 0:
        samples = math.ceil(frames * sr / fps)
        detail  = f"{frames} frames at {fps:.3f} fps"
    else:
        return
    have = audio["waveform"].shape[-1]
    if have == samples:
        return
    # Silence was made from the probe's length, so sizing it is not a sync fix
    # and is not reported as one.
    silent = not bool(audio["waveform"].any())
    from .audio_utils import fit_waveform_length
    audio["waveform"] = fit_waveform_length(audio["waveform"], samples)
    if silent:
        print(f"[DAZ TOOLS] {prefix}: silence for '{src}' sized to {detail} — "
              f"{have} -> {samples} samples")
    else:
        short = have < samples
        print(f"[DAZ TOOLS] {prefix}: A/V sync fixed for '{src}' — its audio track ran "
              f"{abs(samples - have)} samples {'short of' if short else 'past'} {detail}, "
              f"so it was {'padded with silence' if short else 'trimmed'} to {samples} samples")


def _video_audio(full: str, src: str, start_frame: int, frames: int, fps: float,
                 audio_grid, prefix: str):
    """The sound a video slot hands on beside its frames, or None for none.

    Its own track, over the window its frames were decoded from: start_frame is
    read the way decode_video_frames reads it, and frames is the count that came
    back, so a ceiling that cut the clip short cuts its sound there too. A clip
    with no track stands for silence that long instead — a run must not fail
    over it. Either way the result is fitted to the frames, see
    _fit_audio_to_video.
    """
    if fps <= 0 or frames <= 0:
        print(f"[DAZ TOOLS] {prefix}: no rate to time '{src}' by — no audio for it")
        return None
    import av
    from .audio_utils import decode_audio_file, silent_audio
    with av.open(full) as vf:
        has_track = bool(vf.streams.audio)
    audio = None
    if has_track:
        first = max(0, int(start_frame) - 1)
        try:
            audio = decode_audio_file(full, prefix, start_s=first / fps,
                                      end_s=(first + frames) / fps)
        except ValueError as e:
            # A track that ends before the window starts has nothing in it,
            # which is silence the same as no track at all.
            print(f"{e} — producing {frames / fps:.3f}s of silence in its place")
    else:
        print(f"[DAZ TOOLS] {prefix}: video '{src}' has no audio track — "
              f"producing {frames / fps:.3f}s of silence in its place")
    if audio is None:
        audio = silent_audio(frames / fps)
    _fit_audio_to_video(audio, (frames, fps, src), audio_grid, prefix)
    return audio


def resolve_extended_media(active_set: dict, node_name: str,
                           root_image=None, root_audio=None, audio_grid=None,
                           div_by: int = 0) -> dict:
    """Load a take's extended_media into decoded, slot-numbered lists.

    Only the editor's slots are read. A row with an out-of-range order, an order
    already taken (first wins) or an empty path is skipped, so a slot with
    nothing in it is simply absent from the result and the Media Splitter leaves
    that output empty.

    root_image and root_audio are the take's own image_path and audio_path,
    already decoded by the caller for its own image and audio outputs. They go
    in as slot 0 so a workflow can take every slot the editor shows off the
    splitter, instead of reaching back to the config node for the first of
    each. Passing them in rather than loading them here is what keeps that
    free: the splitter hands on the very tensor the node already output.

    Every video slot set to include its audio carries it under "audio", fitted
    to that slot's decoded frames; audio_grid is the node's own rule for it, see
    _fit_audio_to_video. A slot set not to carries None there.

    div_by is the node's divisor for the stills marked force_div_by.
    """
    block  = _coerce_extended_media(active_set.get("extended_media"))
    result: dict = {kind: [] for kind in _EXTENDED_MEDIA_KEYS}
    # Worked out once for the whole take: every marked slot is scaled by the same
    # rule, each against its own size. Read from the files rather than from
    # root_image, which the caller has already had resized by resolve_dimensions.
    plan = _dim_plan(active_set, node_name, div_by)

    # These two carry a name of their own, beside their path, the way an
    # extended row does. Nothing in the editor writes it yet, so it is empty
    # unless the file was edited by hand.
    if root_image is not None:
        img = active_set.get("image_path")
        result["images"].append({
            "slot": 0, "name": _get_media_name(img), "path": _get_path(img),
            "image": root_image,
            "use_for_dim": bool(img.get("use_for_dim", False)) if isinstance(img, dict) else False,
            "force_div_by": bool(img.get("force_div_by", False)) if isinstance(img, dict) else False,
        })
    if root_audio is not None:
        aud = active_set.get("audio_path")
        result["audios"].append({
            "slot": 0, "name": _get_media_name(aud), "path": _get_path(aud),
            "audio": root_audio,
        })
    for kind in _EXTENDED_MEDIA_KEYS:
        limit = _EXTENDED_MEDIA_SLOTS[kind]
        taken = set()
        for item in block[kind]:
            order = item["order"]
            if not (1 <= order <= limit) or order in taken:
                continue
            path = item[_MEDIA_PATH_KEYS[kind]]
            # Only a row with a path counts as taking its slot — one with nothing
            # behind it leaves the slot free for a later one.
            if not path:
                continue
            taken.add(order)
            prefix = f"{node_name}: {kind[:-1]} slot {order}"
            full   = _resolve_media_path(path, prefix)
            entry  = {"slot": order, "name": item["name"], "path": full}
            if kind != "audios":
                entry["use_for_dim"] = item["use_for_dim"]
            if kind == "images":
                entry["force_div_by"] = item["force_div_by"]
                entry["image"] = _apply_media_resize(_load_media_image(full),
                                                    item["use_for_dim"], plan, node_name,
                                                    div_by if item["force_div_by"] else 0)
            elif kind == "videos":
                from .media_utils import decode_video_frames
                # The rule goes down into the decode rather than being applied to
                # what comes back, so a marked clip is never held whole at its
                # source resolution. Unpacked straight into the entry for the same
                # reason a still is: a name bound here would keep this slot's
                # frames alive through the next slot's decode.
                (entry["frames"], entry["fps"],
                 entry["frame_count"]) = decode_video_frames(
                    full, prefix,
                    start_frame=item["start_frame"],
                    cap_frames=item["cap_frames"],
                    scale=((lambda batch: _apply_dim_rule(batch, plan, node_name))
                           if item["use_for_dim"] else None),
                )
                entry["audio"] = (_video_audio(full, path, item["start_frame"],
                                               entry["frame_count"], entry["fps"],
                                               audio_grid, prefix)
                                  if item["include_audio"] else None)
                # Why a slot that asked for its sound has none, for the Media
                # Splitter to say if that output is wired.
                if item["include_audio"] and entry["audio"] is None:
                    entry["audio_note"] = "its clip has no frame rate to time the audio by"
            else:
                from .audio_utils import decode_audio_file
                entry["audio"] = decode_audio_file(full, prefix)
            result[kind].append(entry)
        result[kind].sort(key=lambda e: e["slot"])
    return result


def _get_loras(set_obj: dict) -> dict:
    """Return the loras mapping from a set object."""
    loras_obj = set_obj.get("loras")
    if isinstance(loras_obj, dict):
        return loras_obj
    return {key: set_obj.get(key, "") for key in _LORA_FIELDS}


# ── Lora helpers ──────────────────────────────────────────────────────────────

def _lora_obj(name="", strength=1.0, enabled=True) -> dict:
    return {"name": name, "strength": strength, "enabled": enabled}


def _coerce_lora(value, existing=None) -> dict:
    if isinstance(value, dict):
        return value
    existing_obj = existing if isinstance(existing, dict) else {}
    return _lora_obj(
        name=value or "",
        strength=existing_obj.get("strength", 1.0),
        enabled=existing_obj.get("enabled", True),
    )


# ── Set field helpers ─────────────────────────────────────────────────────────

def _find_set(entry: dict, version) -> Optional[dict]:
    """The set a save is acting on: the one matching the posted version, else the
    last one. Mirrors how the in-place branch picks its target."""
    sets = entry.get("sets")
    if not isinstance(sets, list) or not sets:
        return None
    if version:
        for s in sets:
            if str(s.get("version", "")) == str(version):
                return s
    return sets[-1]


def _apply_set_fields(target: dict, data: dict) -> None:
    """Apply typed-object field updates from request data onto a set dict in place."""
    if "type" in data:
        target["type"] = data["type"]
    if "clip_type" in data:
        target["clip_type"] = str(data["clip_type"] or "stable_diffusion")

    for f in ("unet_high", "unet_low"):
        if f in data:
            v = data[f]
            if isinstance(v, dict):
                target[f] = {"name": str(v.get("name") or ""), "gguf": bool(v.get("gguf", False))}
            else:
                target[f] = {"name": str(v or ""), "gguf": False}

    for f in ("vae", "clip", "audio_vae", "checkpoint", "clip_2", "latent_upscale"):
        if f in data:
            v = data[f]
            target[f] = v if isinstance(v, dict) else {"name": str(v or "")}

    if "group" in data:
        v = data["group"]
        target["group"] = v if isinstance(v, dict) else {"name": str(v or "")}

    if "image_path" in data:
        v = data["image_path"]
        target["image_path"] = v if isinstance(v, dict) else {"path": str(v or "")}

    if "audio_path" in data:
        v = data["audio_path"]
        target["audio_path"] = v if isinstance(v, dict) else {"path": str(v or "")}

    if "filename" in data:
        v = data["filename"]
        target["filename"] = v if isinstance(v, dict) else {"file": str(v or ""), "from_take": False}

    for f in ("master_prompt", "positive_prompt", "negative_prompt", "trail_prompt"):
        if f in data:
            v = data[f]
            target[f] = v if isinstance(v, dict) else {"text": str(v or "")}

    for f in ("width", "height", "steps", "split_step", "seed", "total_frames"):
        if f in data:
            v = data[f]
            if isinstance(v, dict):
                target[f] = v
            else:
                try:
                    target[f] = {"value": int(v or 0)}
                except (ValueError, TypeError):
                    pass

    for f in ("cfg_high", "cfg_low", "fps", "shift_high", "shift_low"):
        if f in data:
            v = data[f]
            if isinstance(v, dict):
                target[f] = v
            else:
                try:
                    target[f] = {"value": float(v or 0.0)}
                except (ValueError, TypeError):
                    pass

    if "loras" in data and isinstance(data["loras"], dict):
        if not isinstance(target.get("loras"), dict):
            target["loras"] = {key: _coerce_lora(target.get(key, "")) for key in _LORA_FIELDS}
        for lora_key, lora_val in data["loras"].items():
            if lora_key in _LORA_FIELDS:
                target["loras"][lora_key] = _coerce_lora(
                    lora_val, target["loras"].get(lora_key)
                )
        for key in _LORA_FIELDS:
            target.pop(key, None)

    if "version_label" in data:
        target["label"] = str(data.get("version_label") or "")

    if "state" in data:
        target["state"] = _get_state(data["state"])

    if "flags" in data and isinstance(data["flags"], dict):
        if not isinstance(target.get("flags"), dict):
            target["flags"] = {}
        for flag_key in ("flag_1", "flag_2", "flag_3"):
            if flag_key in data["flags"] and isinstance(data["flags"][flag_key], dict):
                target["flags"][flag_key] = data["flags"][flag_key]

    if "custom" in data and isinstance(data["custom"], dict):
        if not isinstance(target.get("custom"), dict):
            target["custom"] = {}
        for param_key in ("param_1", "param_2"):
            if param_key in data["custom"] and isinstance(data["custom"][param_key], dict):
                target["custom"][param_key] = data["custom"][param_key]

    if "dimensions" in data:
        target["dimensions"] = _coerce_dimensions(data["dimensions"])

    if "extended_media" in data:
        target["extended_media"] = _merge_extended_media(
            target.get("extended_media"), data["extended_media"])

    if "note" in data:
        v = data["note"]
        target["note"] = v if isinstance(v, dict) else {"value": str(v or "")}

    _stamp_filename(target)


def _build_set_from_data(data: dict, version: str, now: str,
                         source_set: Optional[dict] = None) -> dict:
    """Build a new set object from request data.

    source_set is the take a "save as new version" was branched off; it is there
    so the new take inherits the extended media rows the editor never saw.
    """
    s: dict = {"version": version, "label": str(data.get("version_label") or ""), "created_at": now, "updated_at": now}
    s["state"] = _get_state(data.get("state"))
    s["type"] = data.get("type", "")
    s["clip_type"] = str(data.get("clip_type") or "stable_diffusion")
    for f in ("unet_high", "unet_low"):
        v = data.get(f)
        if isinstance(v, dict):
            s[f] = {"name": str(v.get("name") or ""), "gguf": bool(v.get("gguf", False))}
        else:
            s[f] = {"name": str(v or ""), "gguf": False}
    for f in ("vae", "clip", "audio_vae", "checkpoint", "clip_2", "latent_upscale"):
        v = data.get(f)
        s[f] = v if isinstance(v, dict) else {"name": str(v or "")}
    v = data.get("group")
    s["group"] = v if isinstance(v, dict) else {"name": str(v or "")}
    v = data.get("image_path")
    s["image_path"] = v if isinstance(v, dict) else {"path": str(v or "")}
    v = data.get("audio_path")
    s["audio_path"] = v if isinstance(v, dict) else {"path": str(v or "")}
    v = data.get("filename")
    s["filename"] = v if isinstance(v, dict) else {"file": str(v or ""), "from_take": False}
    for f in ("master_prompt", "positive_prompt", "negative_prompt", "trail_prompt"):
        v = data.get(f)
        s[f] = v if isinstance(v, dict) else {"text": str(v or "")}
    for f in ("width", "height", "steps", "split_step", "seed", "total_frames"):
        v = data.get(f)
        if isinstance(v, dict):
            s[f] = v
        else:
            try:
                s[f] = {"value": int(v or 0)}
            except (ValueError, TypeError):
                s[f] = {"value": 0}
    for f in ("cfg_high", "cfg_low", "fps", "shift_high", "shift_low"):
        v = data.get(f)
        if isinstance(v, dict):
            s[f] = v
        else:
            try:
                s[f] = {"value": float(v or 0.0)}
            except (ValueError, TypeError):
                s[f] = {"value": 0.0}
    loras_data = data.get("loras") if isinstance(data.get("loras"), dict) else {}
    s["loras"] = {key: _coerce_lora(loras_data.get(key, "")) for key in _LORA_FIELDS}
    flags_data = data.get("flags") if isinstance(data.get("flags"), dict) else {}
    s["flags"] = {
        "flag_1": flags_data.get("flag_1") if isinstance(flags_data.get("flag_1"), dict)
                  else {"label": "flag 1", "value": False},
        "flag_2": flags_data.get("flag_2") if isinstance(flags_data.get("flag_2"), dict)
                  else {"label": "flag 2", "value": False},
        "flag_3": flags_data.get("flag_3") if isinstance(flags_data.get("flag_3"), dict)
                  else {"label": "flag 3", "value": False},
    }
    custom_data = data.get("custom") if isinstance(data.get("custom"), dict) else {}
    s["custom"] = {
        "param_1": custom_data.get("param_1") if isinstance(custom_data.get("param_1"), dict)
                   else {"label": "param 1", "value": ""},
        "param_2": custom_data.get("param_2") if isinstance(custom_data.get("param_2"), dict)
                   else {"label": "param 2", "value": ""},
    }
    if "dimensions" in data:
        s["dimensions"] = _coerce_dimensions(data["dimensions"])
    s["extended_media"] = _merge_extended_media(
        (source_set or {}).get("extended_media"), data.get("extended_media"))
    v = data.get("note")
    s["note"] = v if isinstance(v, dict) else {"value": str(v or "")}
    _stamp_filename(s)
    return s


# ── API normalisation ─────────────────────────────────────────────────────────

def _normalize_set(set_obj: dict) -> dict:
    """Ensure a set object is in v1 typed-object format before sending to the JS client."""
    result = dict(set_obj)

    for f in ("unet_high", "unet_low"):
        v = result.get(f)
        if not isinstance(v, dict):
            result[f] = {"name": str(v or ""), "gguf": False}
        elif "gguf" not in v:
            result[f] = {**v, "gguf": False}

    for f in ("vae", "clip", "audio_vae", "checkpoint", "clip_2", "latent_upscale"):
        v = result.get(f)
        if not isinstance(v, dict):
            result[f] = {"name": str(v or "")}

    # Only the video classes carry a dimensions block, so it is normalised where
    # it exists rather than conjured onto every set — the Image class has no
    # reference image and no IMAGE output, and an inert block there is just noise.
    if "dimensions" in result:
        result["dimensions"] = _coerce_dimensions(result["dimensions"])

    if "extended_media" in result:
        result["extended_media"] = _coerce_extended_media(result["extended_media"])

    v = result.get("group")
    if not isinstance(v, dict):
        result["group"] = {"name": str(v or "")}

    v = result.get("image_path")
    if not isinstance(v, dict):
        result["image_path"] = {"path": str(v or "")}

    v = result.get("audio_path")
    if not isinstance(v, dict):
        result["audio_path"] = {"path": str(v or "")}

    v = result.get("filename")
    if not isinstance(v, dict):
        result["filename"] = {"file": str(v or ""), "from_take": False}
    elif "from_take" not in v:
        result["filename"] = {**v, "from_take": False}

    for f in ("master_prompt", "negative_prompt", "trail_prompt"):
        v = result.get(f)
        if not isinstance(v, dict):
            result[f] = {"text": str(v or "")}

    v = result.get("positive_prompt")
    if not isinstance(v, dict):
        result["positive_prompt"] = {"text": str(v or ""), "type": "smart"}
    elif "type" not in v:
        result["positive_prompt"] = {**v, "type": "smart"}

    for f in ("width", "height", "steps", "split_step", "seed", "total_frames"):
        v = result.get(f)
        if not isinstance(v, dict):
            try:
                result[f] = {"value": int(v or 0)}
            except (ValueError, TypeError):
                result[f] = {"value": 0}

    for f in ("cfg_high", "cfg_low", "fps"):
        v = result.get(f)
        if not isinstance(v, dict):
            try:
                result[f] = {"value": float(v or 0.0)}
            except (ValueError, TypeError):
                result[f] = {"value": 0.0}

    for f in ("shift_high", "shift_low"):
        v = result.get(f)
        if v is not None and not isinstance(v, dict):
            try:
                result[f] = {"value": float(v)}
            except (ValueError, TypeError):
                result.pop(f, None)

    if not isinstance(result.get("loras"), dict):
        result["loras"] = {key: _coerce_lora(result.get(key, "")) for key in _LORA_FIELDS}
    for key in _LORA_FIELDS:
        result.pop(key, None)

    if not isinstance(result.get("label"), str):
        result["label"] = ""

    result["state"] = _get_state(result.get("state"))

    flags = result.get("flags")
    if not isinstance(flags, dict):
        result["flags"] = {
            "flag_1": {"label": "flag 1", "value": False},
            "flag_2": {"label": "flag 2", "value": False},
            "flag_3": {"label": "flag 3", "value": False},
        }
    else:
        for key, default_label in (("flag_1", "flag 1"), ("flag_2", "flag 2"), ("flag_3", "flag 3")):
            if not isinstance(flags.get(key), dict):
                flags[key] = {"label": default_label, "value": False}

    custom = result.get("custom")
    if not isinstance(custom, dict):
        result["custom"] = {
            "param_1": {"label": "param 1", "value": ""},
            "param_2": {"label": "param 2", "value": ""},
        }
    else:
        for key, default_label in (("param_1", "param 1"), ("param_2", "param 2")):
            if not isinstance(custom.get(key), dict):
                custom[key] = {"label": default_label, "value": ""}

    v = result.get("note")
    if not isinstance(v, dict):
        result["note"] = {"value": str(v or "")}

    return result


# ── Checkpoint loader ─────────────────────────────────────────────────────────

def load_checkpoint(name: str):
    if not name:
        return None, None, None
    path = _fp.get_full_path("checkpoints", name)
    if not path:
        raise ValueError(f"[DAZ TOOLS] WorkflowConfig: checkpoint '{name}' not found")
    out = _comfy_sd.load_checkpoint_guess_config(
        path,
        output_vae=True,
        output_clip=True,
        embedding_directory=_fp.get_folder_paths("embeddings"),
    )
    return out[0], out[1], out[2]


# ── GGUF unet listing ─────────────────────────────────────────────────────────

def _list_gguf_unets() -> list:
    """List GGUF-quantized unet files.

    ComfyUI-GGUF registers its own 'unet_gguf' folder_paths key — pointing at
    the same directories as 'diffusion_models'/'unet' but filtered to the
    '.gguf' extension — rather than patching the core keys, since ComfyUI's
    own extension filters for those keys don't include '.gguf'. That's why
    the regular 'diffusion_models' listing never shows GGUF files. Fall back
    to scanning the diffusion_models directories directly if that key isn't
    registered (e.g. ComfyUI-GGUF isn't installed).
    """
    if _fp is None:
        return []
    try:
        files = _fp.get_filename_list("unet_gguf")
        if files:
            return files
    except Exception:
        pass
    seen = []
    try:
        for d in _fp.get_folder_paths("diffusion_models"):
            if not os.path.isdir(d):
                continue
            for root, _dirs, filenames in os.walk(d):
                for fname in filenames:
                    if fname.lower().endswith(".gguf"):
                        rel = os.path.relpath(os.path.join(root, fname), d)
                        seen.append(rel.replace(os.sep, "/"))
    except Exception:
        pass
    return sorted(seen)


# ── GGUF unet loader ──────────────────────────────────────────────────────────

def load_unet_gguf(name: str):
    """Load a diffusion model stored in GGUF format.

    Delegates to the 'UnetLoaderGGUF' node from the ComfyUI-GGUF custom node
    package (city96/ComfyUI-GGUF), looked up via ComfyUI's global node
    registry rather than importing that package directly, since its module
    name is not a stable import path.
    """
    if not name:
        return None
    try:
        import nodes as _comfy_nodes
    except Exception as e:
        raise RuntimeError(
            f"[DAZ TOOLS] WorkflowConfig: could not access the ComfyUI node registry "
            f"to load GGUF unet '{name}' — {e}"
        ) from e
    gguf_cls = _comfy_nodes.NODE_CLASS_MAPPINGS.get("UnetLoaderGGUF")
    if gguf_cls is None:
        raise RuntimeError(
            f"[DAZ TOOLS] WorkflowConfig: unet '{name}' is marked as GGUF but the "
            f"'ComfyUI-GGUF' custom node package (providing 'UnetLoaderGGUF') is not installed"
        )
    return gguf_cls().load_unet(unet_name=name)[0]


# ── Latent upscale model loader ───────────────────────────────────────────────

def load_latent_upscale_model(name: str):
    """Load a latent upscale model from models/latent_upscale_models.

    Delegates to ComfyUI's own 'LatentUpscaleModelLoader' node (looked up in the
    global node registry, the same way load_unet_gguf finds UnetLoaderGGUF)
    rather than reimplementing it: that loader sniffs the state dict to tell the
    several latent-upsampler architectures apart, and that detection is expected
    to keep growing as new models ship.
    """
    if not name:
        return None
    try:
        import nodes as _comfy_nodes
    except Exception as e:
        raise RuntimeError(
            f"[DAZ TOOLS] WorkflowConfig: could not access the ComfyUI node registry "
            f"to load latent upscale model '{name}' — {e}"
        ) from e
    loader_cls = _comfy_nodes.NODE_CLASS_MAPPINGS.get("LatentUpscaleModelLoader")
    if loader_cls is None:
        raise RuntimeError(
            f"[DAZ TOOLS] WorkflowConfig: cannot load latent upscale model '{name}' — "
            f"this ComfyUI build has no 'LatentUpscaleModelLoader' node"
        )
    # V3 node class: FUNCTION resolves to the EXECUTE_NORMALIZED wrapper, whose
    # NodeOutput is indexable just like a V1 node's plain result tuple.
    fn = getattr(loader_cls, "FUNCTION", None) or "execute"
    return getattr(loader_cls(), fn)(model_name=name)[0]


# ── Preset file I/O ───────────────────────────────────────────────────────────

PRESET_SCHEMA = 6
_PRESET_SKIP_APPLY  = {"class", "name", "version", "version_label", "created_at", "updated_at"}
_PRESET_NAME_FIELDS = {"unet_high", "unet_low", "vae", "clip", "checkpoint", "clip_2", "audio_vae",
                       "latent_upscale"}
_PRESET_INT_FIELDS  = {"width", "height", "steps", "split_step", "total_frames"}
_PRESET_FLOAT_FIELDS = {"cfg_high", "cfg_low", "fps", "shift_high", "shift_low"}

_PRESET_TEXT_FIELDS = {"master_prompt", "negative_prompt", "trail_prompt"}

_DEFAULT_PRESET_PROFILES: dict = {
    "Wan2.2": [
        "class", "version", "version_label", "name", "created_at", "updated_at",
        "type", "note",
        "master_prompt", "positive_prompt", "negative_prompt", "trail_prompt",
        "unet_high", "unet_low", "vae", "clip", "loras",
        "dimensions",
        "width", "height", "shift_high", "shift_low",
        "steps", "split_step", "cfg_high", "cfg_low",
        "total_frames", "fps",
        "flags", "custom",
    ],
    "ltx2.3": [
        "class", "version", "version_label", "name", "created_at", "updated_at",
        "type", "note",
        "master_prompt", "positive_prompt", "negative_prompt", "trail_prompt",
        "checkpoint", "unet_high", "vae", "audio_vae", "clip_2", "clip",
        "latent_upscale", "loras",
        "dimensions",
        "width", "height", "steps", "cfg_high",
        "total_frames", "fps",
        "flags", "custom",
    ],
    "ltx2.5": [
        "class", "version", "version_label", "name", "created_at", "updated_at",
        "type", "note",
        "master_prompt", "positive_prompt", "negative_prompt", "trail_prompt",
        "unet_high", "vae", "audio_vae", "clip", "latent_upscale", "loras",
        "dimensions",
        "width", "height", "steps", "cfg_high",
        "total_frames", "fps",
        "flags", "custom",
    ],
    "ImageInference": [
        "class", "version", "version_label", "name", "created_at", "updated_at",
        "note",
        "master_prompt", "positive_prompt", "negative_prompt", "trail_prompt",
        "checkpoint", "unet_high", "vae", "clip", "clip_type",
        "width", "height", "steps", "cfg_high",
        "flags", "custom",
    ],
    "m_h3": [
        "class", "version", "version_label", "name", "created_at", "updated_at",
        "type", "note",
        "master_prompt", "positive_prompt", "negative_prompt", "trail_prompt",
        "unet_high", "vae", "audio_vae", "clip", "loras",
        "dimensions",
        "width", "height", "shift_high", "shift_low",
        "steps", "cfg_high",
        "total_frames", "fps",
        "flags", "custom",
    ],
}

_PRESET_DEFAULT_FLAGS: dict = {
    "flag_1": {"label": "flag 1", "value": False},
    "flag_2": {"label": "flag 2", "value": False},
    "flag_3": {"label": "flag 3", "value": False},
}
_PRESET_DEFAULT_CUSTOM: dict = {
    "param_1": {"label": "param 1", "value": ""},
    "param_2": {"label": "param 2", "value": ""},
}


def _resolve_preset_path() -> str:
    return os.path.join(_MGR_DIR, "dx_workflow_presets.json")


def _load_preset_file(path: str) -> tuple[list, dict]:
    """Load a preset file. Returns (presets, meta). Returns ([], {}) if not a preset file."""
    if not os.path.exists(path):
        return [], {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            raw = json.load(f)
    except Exception as e:
        print(f"[DAZ TOOLS] WorkflowPresets: could not read {os.path.basename(path)} — {e}")
        return [], {}
    if not isinstance(raw, dict):
        return [], {}
    meta = raw.get(_META_KEY, {})
    if "preset_schema_version" not in meta:
        return [], {}
    presets = raw.get("presets", [])
    presets = presets if isinstance(presets, list) else []

    file_version = meta.get("preset_schema_version", 1)
    effective    = max(file_version, PRESET_SCHEMA)
    meta["preset_schema_version"] = effective

    if file_version > PRESET_SCHEMA:
        print(f"[DAZ TOOLS] WorkflowPresets: {os.path.basename(path)} is schema v{file_version} "
              f"(node understands v{PRESET_SCHEMA}) — skipping migration")
        return presets, meta

    if file_version < PRESET_SCHEMA:
        print(f"[DAZ TOOLS] WorkflowPresets: migrating {os.path.basename(path)} "
              f"v{file_version} → v{PRESET_SCHEMA}")
        presets, meta["profiles"] = _migrate_presets(presets, meta.get("profiles", {}), file_version)

    before = json.dumps([presets, meta.get("profiles", {})], sort_keys=True)
    presets, meta["profiles"] = _backfill_preset_fields(presets, meta.get("profiles", {}))
    after = json.dumps([presets, meta.get("profiles", {})], sort_keys=True)

    if file_version < PRESET_SCHEMA or before != after:
        try:
            _write_preset_file(path, presets, meta)
        except Exception as e:
            print(f"[DAZ TOOLS] WorkflowPresets: could not write migrated preset file — {e}")

    return presets, meta


def _migrate_presets(presets: list, profiles: dict, from_version: int) -> tuple[list, dict]:
    """Migrate a preset file's presets list and profiles dict forward. Additive only.
    v3 → v4 (trail_prompt field, and any missing class profile such as m_h3) and
    v4 → v5 (total_frames/fps on the video classes, latent_upscale on the LTX ones)
    and v5 → v6 (dimensions on the video classes) are handled by the always-on
    _backfill_preset_fields instead of here, since that also covers files that
    already claim the current version but are missing the fields (hand-edited, or
    created between schema bumps). Kept in the same shape as
    prompt_stack_base._migrate so future version-specific migrations have a place
    to land."""
    if from_version < 2:
        for cls, default_profile in _DEFAULT_PRESET_PROFILES.items():
            if "loras" not in default_profile:
                continue
            profile = profiles.get(cls)
            if isinstance(profile, list) and "loras" not in profile:
                profile.append("loras")
            for preset in presets:
                if preset.get("class") == cls and "loras" not in preset:
                    preset["loras"] = {key: _lora_obj() for key in _LORA_FIELDS}
    if from_version < 3:
        for cls, default_profile in _DEFAULT_PRESET_PROFILES.items():
            profile = profiles.get(cls)
            for field in ("flags", "custom"):
                if field not in default_profile:
                    continue
                if isinstance(profile, list) and field not in profile:
                    profile.append(field)
            for preset in presets:
                if preset.get("class") != cls:
                    continue
                if "flags" not in preset:
                    preset["flags"] = {k: dict(v) for k, v in _PRESET_DEFAULT_FLAGS.items()}
                if "custom" not in preset:
                    preset["custom"] = {k: dict(v) for k, v in _PRESET_DEFAULT_CUSTOM.items()}
    return presets, profiles


def _backfill_preset_fields(presets: list, profiles: dict) -> tuple[list, dict]:
    """Ensure presets/profiles include classes and fields added to the preset schema.
    Additive and idempotent — safe to run on every load regardless of file version,
    so it also repairs files that already claim the current version but are missing
    fields (hand-edited, or created between schema bumps). Also backfills a whole
    missing class profile (e.g. a class added after the preset file was first
    created), not just missing fields on an existing profile.

    Only the profile lists are completed. A preset that predates a field simply
    does not carry it, and both _apply_preset_to_set and the panel's
    applyPresetToPanel skip fields a preset is missing, so it leaves whatever the
    config already had alone — which is the right answer for a preset saved before
    the field existed. The prompt fields are the exception: they are given an
    explicit empty value so that applying an old preset clears the prompts rather
    than leaving the previous set's text behind."""
    for cls, default_profile in _DEFAULT_PRESET_PROFILES.items():
        profile = profiles.get(cls)
        if not isinstance(profile, list):
            profile = list(default_profile)
            profiles[cls] = profile
        for field in default_profile:
            if field not in profile:
                profile.append(field)
        for field in ("master_prompt", "positive_prompt", "negative_prompt", "trail_prompt"):
            if field not in default_profile:
                continue
            default_val = {"text": "", "type": "smart"} if field == "positive_prompt" else {"text": ""}
            for preset in presets:
                if preset.get("class") == cls and field not in preset:
                    preset[field] = dict(default_val)
    return presets, profiles


def _write_preset_file(path: str, presets: list, meta: dict) -> None:
    now = datetime.now().isoformat()
    out_meta = {
        "preset_schema_version": meta.get("preset_schema_version", PRESET_SCHEMA),
        "name":       meta.get("name", "presets"),
        "version":    meta.get("version", "1.0"),
        "created_at": meta.get("created_at", now),
        "updated_at": now,
        "profiles":   meta.get("profiles", {}),
    }
    data = {_META_KEY: out_meta, "presets": presets}
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)


def get_presets_for_class(cls: str) -> list[dict]:
    """Return all presets for cls from the single preset file."""
    path = _resolve_preset_path()
    presets, meta = _load_preset_file(path)
    profile = meta.get("profiles", {}).get(cls, [])
    return [{**p, "_profile": profile} for p in presets if p.get("class") == cls]


def _ensure_preset_file() -> None:
    """Create the preset file with default schema if it does not already exist."""
    os.makedirs(_MGR_DIR, exist_ok=True)
    path = _resolve_preset_path()
    if os.path.exists(path):
        _, meta = _load_preset_file(path)
        if meta:
            return
    meta = {
        "preset_schema_version": PRESET_SCHEMA,
        "name":     "Workflow Presets",
        "version":  "1.0",
        "profiles": _DEFAULT_PRESET_PROFILES,
    }
    try:
        _write_preset_file(path, [], meta)
        print(f"[DAZ TOOLS] WorkflowPresets: created preset file at {path}")
    except Exception as e:
        print(f"[DAZ TOOLS] WorkflowPresets: could not create preset file — {e}")


def _apply_preset_to_set(target: dict, preset: dict, profile: list) -> None:
    """Copy profile-listed fields from preset into target set dict, in place."""
    for field in profile:
        if field in _PRESET_SKIP_APPLY or field not in preset:
            continue
        val = preset[field]
        if field == "clip_type":
            target["clip_type"] = str(val or "stable_diffusion")
        elif field == "type":
            target[field] = str(val or "")
        elif field == "note":
            target["note"] = val if isinstance(val, dict) else {"value": str(val or "")}
        elif field == "dimensions":
            # dim_reference names one of this take's media, so it is the take's
            # to keep — a preset brings the rule, not what it is measured on.
            keep = _get_dimensions(target)["dim_reference"]
            target["dimensions"] = dict(_coerce_dimensions(val), dim_reference=keep)
        elif field in _PRESET_TEXT_FIELDS:
            target[field] = val if isinstance(val, dict) else {"text": str(val or "")}
        elif field == "positive_prompt":
            if isinstance(val, dict):
                target["positive_prompt"] = {"text": str(val.get("text", "") or ""),
                                              "type": val.get("type", "smart")}
            else:
                target["positive_prompt"] = {"text": str(val or ""), "type": "smart"}
        elif field in _PRESET_NAME_FIELDS:
            target[field] = val if isinstance(val, dict) else {"name": str(val or "")}
        elif field in _PRESET_INT_FIELDS:
            if isinstance(val, dict):
                target[field] = val
            else:
                try:
                    target[field] = {"value": int(val or 0)}
                except (ValueError, TypeError):
                    pass
        elif field in _PRESET_FLOAT_FIELDS:
            if isinstance(val, dict):
                target[field] = val
            else:
                try:
                    target[field] = {"value": float(val or 0.0)}
                except (ValueError, TypeError):
                    pass
        elif field == "loras":
            if isinstance(val, dict):
                target["loras"] = {key: _coerce_lora(val.get(key, "")) for key in _LORA_FIELDS}
        elif field == "flags":
            if isinstance(val, dict):
                target["flags"] = {
                    key: _coerce_labeled(val.get(key), default["label"], "value", bool, False)
                    for key, default in _PRESET_DEFAULT_FLAGS.items()
                }
        elif field == "custom":
            if isinstance(val, dict):
                target["custom"] = {
                    key: _coerce_labeled(val.get(key), default["label"], "value", str, "")
                    for key, default in _PRESET_DEFAULT_CUSTOM.items()
                }


def _coerce_labeled(value, label_default, value_key, value_type, value_default):
    """Coerce a preset's {label, value} field, filling in defaults for missing parts."""
    if isinstance(value, dict):
        try:
            coerced_value = value_type(value.get(value_key, value_default))
        except (ValueError, TypeError):
            coerced_value = value_default
        return {"label": str(value.get("label", label_default) or label_default), "value": coerced_value}
    return {"label": label_default, "value": value_default}


def _extract_preset_from_set(set_obj: dict, cls: str, profile: list) -> dict:
    """Read profile-listed fields from a config set to form a preset dict."""
    preset: dict = {"class": cls}
    for field in profile:
        if field in ("class", "name"):
            continue
        if field == "loras":
            preset["loras"] = _get_loras(set_obj)
            continue
        if field == "flags":
            flags = set_obj.get("flags")
            preset["flags"] = flags if isinstance(flags, dict) else dict(_PRESET_DEFAULT_FLAGS)
            continue
        if field == "custom":
            custom = set_obj.get("custom")
            preset["custom"] = custom if isinstance(custom, dict) else dict(_PRESET_DEFAULT_CUSTOM)
            continue
        val = set_obj.get(field)
        if val is not None:
            preset[field] = val
    return preset


# ── Schema migration ──────────────────────────────────────────────────────────

def _migrate(configs: dict, from_version: int) -> dict:
    if from_version < 2:
        for entry in configs.values():
            for s in entry.get("sets", []):
                if "label" not in s:
                    s["label"] = ""
                flags = s.get("flags")
                if isinstance(flags, dict) and "flag_3" not in flags:
                    flags["flag_3"] = {"label": "flag 3", "value": False}
    if from_version < 4:
        for entry in configs.values():
            for s in entry.get("sets", []):
                if not isinstance(s.get("custom"), dict):
                    s["custom"] = {
                        "param_1": {"label": "param 1", "value": ""},
                        "param_2": {"label": "param 2", "value": ""},
                    }
                else:
                    for key, default_label in (("param_1", "param 1"), ("param_2", "param 2")):
                        if not isinstance(s["custom"].get(key), dict):
                            s["custom"][key] = {"label": default_label, "value": ""}
    if from_version < 7:
        for entry in configs.values():
            for s in entry.get("sets", []):
                for f in ("unet_high", "unet_low"):
                    v = s.get(f)
                    if isinstance(v, dict):
                        v.setdefault("gguf", False)
                    elif v:
                        s[f] = {"name": str(v), "gguf": False}
    if from_version < 10:
        for entry in configs.values():
            for s in entry.get("sets", []):
                if not isinstance(s.get("latent_upscale"), dict):
                    s["latent_upscale"] = {"name": ""}
    if from_version < 15:
        for entry in configs.values():
            for s in entry.get("sets", []):
                block = s.get("extended_media")
                if isinstance(block, dict) and isinstance(block.get("videos"), list):
                    for row in block["videos"]:
                        if isinstance(row, dict):
                            row.setdefault("include_audio", True)
    if from_version < 16:
        for entry in configs.values():
            for s in entry.get("sets", []):
                v = s.get("filename")
                if isinstance(v, dict):
                    v.setdefault("from_take", False)
    if from_version < 17:
        for entry in configs.values():
            for s in entry.get("sets", []):
                s.setdefault("state", "")
    if from_version < 18:
        for entry in configs.values():
            for s in entry.get("sets", []):
                img = s.get("image_path")
                if isinstance(img, dict):
                    img.setdefault("force_div_by", False)
                block = s.get("extended_media")
                if isinstance(block, dict) and isinstance(block.get("images"), list):
                    for row in block["images"]:
                        if isinstance(row, dict):
                            row.setdefault("force_div_by", False)
    return configs


def _backfill_master_position(configs: dict) -> bool:
    """Ensure every set's master_prompt has a 'position' field. Additive and
    idempotent — safe to run on every load regardless of the file's schema
    version, since a file can already be marked as the current schema without
    every set having been through the version-gated migration (e.g. hand-edited
    files, or files created in between schema bumps)."""
    changed = False
    for entry in configs.values():
        for s in entry.get("sets", []):
            mp = s.get("master_prompt")
            if isinstance(mp, dict):
                if "position" not in mp:
                    mp["position"] = "before"
                    changed = True
            elif mp:
                s["master_prompt"] = {"text": str(mp), "position": "before"}
                changed = True
    return changed


def _backfill_trail_prompt(configs: dict) -> bool:
    """Ensure every set has a trail_prompt field. Additive and idempotent —
    safe to run on every load regardless of the file's schema version, mirroring
    _backfill_master_position."""
    changed = False
    for entry in configs.values():
        for s in entry.get("sets", []):
            if not isinstance(s.get("trail_prompt"), dict):
                s["trail_prompt"] = {"text": ""}
                changed = True
    return changed


def _backfill_dimensions(configs: dict) -> bool:
    """Ensure every set of a class that takes a reference image has a dimensions
    block. Additive and idempotent, mirroring _backfill_master_position.

    The default is deliberately mode 'none' rather than the factor/1.0 the example
    file shows: a file written before schema 11 was rendering at the stored width
    and height with the image untouched, and 'none' is the only value that keeps
    it doing exactly that."""
    changed = False
    for entry in configs.values():
        if entry.get("class") not in _DIM_CLASSES:
            continue
        for s in entry.get("sets", []):
            if not isinstance(s.get("dimensions"), dict):
                s["dimensions"] = dict(_DEFAULT_DIMENSIONS, scale=dict(_DEFAULT_DIMENSIONS["scale"]))
                changed = True
    return changed


def _backfill_extended_media(configs: dict) -> bool:
    """Ensure every set has an extended_media block with all three lists.
    Additive and idempotent, mirroring _backfill_dimensions — but for every
    class, since named media is not tied to the reference-image slot."""
    changed = False
    for entry in configs.values():
        for s in entry.get("sets", []):
            block = s.get("extended_media")
            if not isinstance(block, dict):
                s["extended_media"] = {k: [] for k in _EXTENDED_MEDIA_KEYS}
                changed = True
                continue
            for key in _EXTENDED_MEDIA_KEYS:
                if not isinstance(block.get(key), list):
                    block[key] = []
                    changed = True
    return changed


def _backfill_audio_refs(configs: dict) -> bool:
    """Drop a from_video that no longer names a filled video in its own take.

    from_video is no longer read — a video slot hands on its own sound now — and
    is only kept so older files keep their shape. This just stops a stale one
    from naming a video that is gone. Additive and idempotent like every other
    backfill: a second pass finds nothing to do.
    """
    changed = False
    for entry in configs.values():
        for s in entry.get("sets", []):
            live = {item["id"] for item
                    in _coerce_extended_media(s.get("extended_media"))["videos"]
                    if item["id"] and item["video_path"]}
            # The take's own audio_path and every extended audio row: both may
            # still carry one.
            targets = [s.get("audio_path")]
            block   = s.get("extended_media")
            if isinstance(block, dict) and isinstance(block.get("audios"), list):
                targets.extend(block["audios"])
            for target in targets:
                if not isinstance(target, dict):
                    continue
                ref = target.get("from_video")
                if ref and str(ref) not in live:
                    del target["from_video"]
                    changed = True
    return changed


def _backfill_media_ids(configs: dict) -> bool:
    """Give every filled media slot an id, and point dim_reference at one.

    The ids come first and unconditionally: a slot with a file and no id is
    unreachable by dimensions.dim_reference, whether it got that way by
    predating ids or by being hand-edited.

    The rest runs once per set, gated on the dimensions block not having a
    dim_reference yet. Before it, use_for_dim marked the one slot the size was
    meant to come from and the reference image was the only thing ever resized —
    so the mark becomes the reference, and the flag is rewritten to say what it
    now means: image_path is resized, nothing else is. A set that never carried
    a mark falls back to the reference image, which is what the old code
    measured regardless.

    Runs before _backfill_dimensions so that a set old enough to have no
    dimensions block at all is migrated too, rather than being handed an empty
    dim_reference a moment before this would have filled it in.
    """
    changed = False
    for entry in configs.values():
        dim_class = entry.get("class") in _DIM_CLASSES
        for s in entry.get("sets", []):
            marked = ""
            img    = s.get("image_path")
            # A hand-edited file can still hold the bare path string the field
            # was before it grew a name — and a string has nowhere to put an id.
            # _backfill_dim_source opens it out the same way for the same reason.
            if not isinstance(img, dict) and str(img or ""):
                img = s["image_path"] = {"path": str(img)}
                changed = True
            rows   = []
            block  = s.get("extended_media")
            if isinstance(block, dict):
                for kind in ("images", "videos"):
                    raw = block.get(kind)
                    rows += [r for r in raw if isinstance(r, dict)] if isinstance(raw, list) else []
            for media in ([img] if isinstance(img, dict) else []) + rows:
                path = media.get("path") or media.get("image_path") or media.get("video_path")
                if not str(path or ""):
                    continue
                if not str(media.get("id") or ""):
                    media["id"] = uuid.uuid4().hex[:12]
                    changed = True
                if not marked and media.get("use_for_dim"):
                    marked = media["id"]

            dims = s.get("dimensions")
            if not isinstance(dims, dict):
                if not dim_class:
                    continue
                dims = s["dimensions"] = dict(_DEFAULT_DIMENSIONS,
                                              scale=dict(_DEFAULT_DIMENSIONS["scale"]))
            elif "dim_reference" in dims:
                continue
            root_id = str(img.get("id") or "") if isinstance(img, dict) else ""
            dims["dim_reference"] = marked or root_id
            for media in rows:
                if media.get("use_for_dim"):
                    media["use_for_dim"] = False
            if isinstance(img, dict) and root_id:
                img["use_for_dim"] = True
            changed = True
    return changed


def _backfill_dim_source(configs: dict) -> bool:
    """Move a set-root use_for_dim into its image_path, where it now lives.

    Only sets written by an earlier build of this feature have one; everything
    else passes through untouched, so this is idempotent like the rest."""
    changed = False
    for entry in configs.values():
        for s in entry.get("sets", []):
            if "use_for_dim" not in s:
                continue
            flag = bool(s.pop("use_for_dim"))
            img = s.get("image_path")
            if not isinstance(img, dict):
                img = {"path": str(img or "")}
                s["image_path"] = img
            if flag:
                img["use_for_dim"] = True
            changed = True
    return changed


# ── Public API ────────────────────────────────────────────────────────────────

def parse_movie_file(movie: str) -> str | None:
    """Convert the movie widget value to a config filename.
    Handles both the current formatted label '(stem) name' and the legacy raw filename format."""
    if movie == "(default)":
        return None
    if movie.startswith('(') and ')' in movie:
        return movie[1:movie.index(')')] + '.json'
    return movie  # legacy: raw filename stored in workflow


def load_configs(file: str = None) -> dict:
    path = _resolve_path(file)
    configs, _, _ = _load_file(path)
    return configs


def make_label(name: str, created_at: str) -> str:
    try:
        dt = datetime.fromisoformat(created_at)
        return f"{name} ({dt.strftime('%m/%d/%y %H:%M')})"
    except Exception:
        return name


def labels_for_class(cls: str, file: str = None) -> list[str]:
    configs = load_configs(file)
    return [
        make_label(name, entry.get("created_at", ""))
        for name, entry in configs.items()
        if entry.get("class") == cls
    ]


def configs_with_type_for_class(cls: str, file: str = None) -> list[dict]:
    configs = load_configs(file)
    result = []
    for name, entry in configs.items():
        if entry.get("class") != cls:
            continue
        sets = entry.get("sets", [])
        active_set = _get_active_set(entry)
        all_types  = list(dict.fromkeys(s.get("type", "")          for s in sets if s.get("type", "")))
        all_groups = list(dict.fromkeys(_get_name(s.get("group", "")) for s in sets if _get_name(s.get("group", ""))))
        result.append({
            "label":  make_label(name, entry.get("created_at", "")),
            "type":   active_set.get("type", ""),
            "group":  _get_name(active_set.get("group", "")),
            "types":  all_types,
            "groups": all_groups,
        })
    return result


def label_to_name(label: str, cls: str, file: str = None) -> Optional[str]:
    configs = load_configs(file)
    for name, entry in configs.items():
        if entry.get("class") == cls and make_label(name, entry.get("created_at", "")) == label:
            return name
    return None


def _version_sort_key(v: str):
    raw = v.split(" - ")[0].strip() if " - " in v else v
    return (0, int(raw), v) if raw.isdigit() else (1, raw, v)


def all_versions_for_class(cls: str) -> list[str]:
    """Collect all known version display strings across all files for a class.

    Includes both raw versions ("1") and labelled display strings ("1 - glock")
    so that widgets saved in either format pass ComfyUI validation.
    """
    seen: set = {"1"}

    def _add_set(s: dict):
        v = str(s.get("version", ""))
        if not v:
            return
        seen.add(v)
        label = str(s.get("label", "")).strip()
        if label:
            seen.add(f"{v} - {label}")

    sources = scan_config_files(cls)
    for src in sources:
        cfgs = load_configs(file=src["file"])
        for entry in cfgs.values():
            if entry.get("class") == cls:
                for s in entry.get("sets", []):
                    _add_set(s)
    for entry in load_configs(file=None).values():
        if entry.get("class") == cls:
            for s in entry.get("sets", []):
                _add_set(s)
    return sorted(seen, key=_version_sort_key)


_ensure_preset_file()

# ── REST routes ───────────────────────────────────────────────────────────────

try:
    from server import PromptServer
    from aiohttp import web

    @PromptServer.instance.routes.get("/daz/config-files")
    async def _daz_config_files(request):
        cls = request.rel_url.query.get("class", "")
        files = scan_config_files(cls or None)
        return web.json_response([{"file": f["file"], "name": f["name"]} for f in files])

    @PromptServer.instance.routes.get("/daz/workflow-configs")
    async def _daz_workflow_configs(request):
        cls  = request.rel_url.query.get("class", "")
        file = request.rel_url.query.get("file") or None
        return web.json_response(labels_for_class(cls, file=file))

    @PromptServer.instance.routes.get("/daz/workflow-configs-with-type")
    async def _daz_workflow_configs_with_type(request):
        cls  = request.rel_url.query.get("class", "")
        file = request.rel_url.query.get("file") or None
        return web.json_response(configs_with_type_for_class(cls, file=file))

    @PromptServer.instance.routes.get("/daz/workflow-config-versions")
    async def _daz_workflow_config_versions(request):
        label = request.rel_url.query.get("label", "")
        cls   = request.rel_url.query.get("class", "")
        file  = request.rel_url.query.get("file") or None

        try:
            path = _resolve_path(file)
        except ValueError:
            path = CONFIG_FILE

        cfgs, _, _ = _load_file(path)
        name = next(
            (k for k, e in cfgs.items()
             if e.get("class") == cls and make_label(k, e.get("created_at", "")) == label),
            None,
        )
        if name is None:
            return web.json_response({"error": f"Config '{label}' not found."}, status=404)

        sets = cfgs[name].get("sets", [])
        return web.json_response([
            {
                "version":    str(s.get("version", "")),
                "label":      str(s.get("label", "")),
                "type":       str(s.get("type", "")),
                "group":      str(_get_name(s.get("group", {}))),
                "state":      _get_state(s.get("state")),
                "created_at": s.get("created_at", ""),
                "updated_at": s.get("updated_at", ""),
            }
            for s in sets
        ])

    @PromptServer.instance.routes.get("/daz/workflow-config-detail")
    async def _daz_workflow_config_detail(request):
        label   = request.rel_url.query.get("label", "")
        cls     = request.rel_url.query.get("class", "")
        file    = request.rel_url.query.get("file") or None
        version = request.rel_url.query.get("version") or None

        def _find(path: str):
            cfgs, _, _ = _load_file(path)
            n = next(
                (k for k, e in cfgs.items()
                 if e.get("class") == cls and make_label(k, e.get("created_at", "")) == label),
                None,
            )
            return n, cfgs

        try:
            requested_path = _resolve_path(file)
        except ValueError:
            requested_path = CONFIG_FILE
            file = None
        name, configs = _find(requested_path)
        source_file = file

        if name is None:
            fallbacks = [
                (s["file"], s["path"]) for s in scan_config_files(cls)
                if s["path"] != requested_path
            ]
            if requested_path != CONFIG_FILE:
                fallbacks.append((None, CONFIG_FILE))
            for fb_file, fb_path in fallbacks:
                name, configs = _find(fb_path)
                if name is not None:
                    source_file = fb_file
                    break

        if name is None:
            return web.json_response({"error": f"Config '{label}' not found."})

        entry      = configs[name]
        active_set = _get_active_set(entry, version)
        result     = _normalize_set(active_set)
        result["name"]    = name
        result["version"] = str(active_set.get("version", "1"))
        if source_file != file:
            result["_source_file"] = source_file
        return web.json_response(result)

    @PromptServer.instance.routes.get("/daz/folder-files")
    async def _daz_folder_files(request):
        folder = request.rel_url.query.get("folder", "")
        if not folder:
            return web.json_response([])
        try:
            import folder_paths as fp
            if folder == "input":
                d = fp.get_input_directory()
                files = sorted([
                    f for f in os.listdir(d)
                    if os.path.isfile(os.path.join(d, f))
                ])
            elif folder == "unet_gguf":
                files = _list_gguf_unets()
            else:
                files = fp.get_filename_list(folder)
            return web.json_response(files)
        except Exception as e:
            return web.json_response({"error": str(e)}, status=500)

    @PromptServer.instance.routes.post("/daz/workflow-config-save")
    async def _daz_workflow_config_save(request):
        try:
            data = await request.json()
        except Exception:
            return web.json_response({"error": "Invalid JSON body"}, status=400)

        label     = data.get("label", "")
        cls       = data.get("class", "")
        file      = data.get("file") or None
        _v        = data.get("version")
        version   = (str(_v).strip() or None) if _v is not None else None
        save_mode = data.get("save_mode", "current")  # "current" or "new_version"

        path = _resolve_path(file)
        configs, meta_extra, effective = _load_file(path)

        name = next(
            (n for n, e in configs.items()
             if e.get("class") == cls and make_label(n, e.get("created_at", "")) == label),
            None,
        )
        if name is None:
            return web.json_response({"error": f"Config '{label}' not found."}, status=404)

        entry = configs[name]
        now   = datetime.now().isoformat()

        if save_mode == "new_version":
            new_ver = _next_version(entry)
            new_set = _build_set_from_data(data, new_ver, now, _find_set(entry, version))
            if not isinstance(entry.get("sets"), list):
                entry["sets"] = []
            entry["sets"].append(new_set)
            result_version = new_ver
        else:
            # Update the matching set in place (default: current)
            if not isinstance(entry.get("sets"), list) or not entry["sets"]:
                entry["sets"] = [{"version": version or "1", "created_at": now, "updated_at": now}]
            target_set = None
            if version:
                for s in entry["sets"]:
                    if str(s.get("version", "")) == version:
                        target_set = s
                        break
            if target_set is None:
                target_set = entry["sets"][-1]
            _apply_set_fields(target_set, data)
            target_set["updated_at"] = now
            result_version = str(target_set.get("version", "1"))

        # Handle config rename
        new_name = data.get("new_name", "").strip()
        if new_name and new_name != name:
            if new_name == _META_KEY:
                return web.json_response(
                    {"error": f"'{_META_KEY}' is a reserved name."}, status=400
                )
            if new_name in configs:
                return web.json_response(
                    {"error": f"A config named '{new_name}' already exists."}, status=409
                )
            del configs[name]
            name = new_name

        entry["updated_at"] = now
        configs[name] = entry

        try:
            _write_file(path, configs, meta_extra, effective)
        except Exception as e:
            return web.json_response({"error": f"Could not write config file: {e}"}, status=500)

        new_label = make_label(name, entry["created_at"])
        return web.json_response({"ok": True, "label": new_label, "version": result_version})

    @PromptServer.instance.routes.post("/daz/workflow-config-create")
    async def _daz_workflow_config_create(request):
        try:
            data = await request.json()
        except Exception:
            return web.json_response({"error": "Invalid JSON body"}, status=400)

        name = data.get("name", "").strip()
        cls  = data.get("class", "")
        file = data.get("file") or None

        if not name:
            return web.json_response({"error": "Config name is required."}, status=400)
        if name == _META_KEY:
            return web.json_response({"error": f"'{_META_KEY}' is a reserved name."}, status=400)

        path = _resolve_path(file)
        configs, meta_extra, effective = _load_file(path)

        if name in configs:
            return web.json_response({"error": f"A config named '{name}' already exists."}, status=409)

        now     = datetime.now().isoformat()
        new_set = _build_set_from_data(data, "1", now)
        entry: dict = {
            "class":      cls,
            "created_at": now,
            "updated_at": now,
            "sets":       [new_set],
        }
        configs[name] = entry

        try:
            _write_file(path, configs, meta_extra, effective)
        except Exception as e:
            return web.json_response({"error": f"Could not write config file: {e}"}, status=500)

        new_label = make_label(name, entry["created_at"])
        return web.json_response({"ok": True, "label": new_label, "version": "1"})

    @PromptServer.instance.routes.post("/daz/workflow-config-delete")
    async def _daz_workflow_config_delete(request):
        try:
            data = await request.json()
        except Exception:
            return web.json_response({"error": "Invalid JSON body"}, status=400)

        label       = data.get("label", "")
        cls         = data.get("class", "")
        file        = data.get("file") or None
        _v          = data.get("version")
        version     = (str(_v).strip() or None) if _v is not None else None
        delete_mode = data.get("delete_mode", "config")  # "version" or "config"

        path = _resolve_path(file)
        configs, meta_extra, effective = _load_file(path)

        name = next(
            (n for n, e in configs.items()
             if e.get("class") == cls and make_label(n, e.get("created_at", "")) == label),
            None,
        )
        if name is None:
            return web.json_response({"error": f"Config '{label}' not found."}, status=404)

        if delete_mode == "version":
            entry = configs[name]
            sets  = entry.get("sets", [])
            if not version:
                return web.json_response({"error": "version is required for delete_mode=version."}, status=400)
            idx = next((i for i, s in enumerate(sets) if str(s.get("version", "")) == version), None)
            if idx is None:
                return web.json_response({"error": f"Version '{version}' not found."}, status=404)
            sets.pop(idx)
            if not sets:
                # Last version deleted — remove the whole config entry
                del configs[name]
                try:
                    _write_file(path, configs, meta_extra, effective)
                except Exception as e:
                    return web.json_response({"error": f"Could not write config file: {e}"}, status=500)
                return web.json_response({"ok": True, "config_deleted": True})
            entry["sets"]       = sets
            entry["updated_at"] = datetime.now().isoformat()
        else:
            del configs[name]

        try:
            _write_file(path, configs, meta_extra, effective)
        except Exception as e:
            return web.json_response({"error": f"Could not write config file: {e}"}, status=500)

        return web.json_response({"ok": True})

    @PromptServer.instance.routes.post("/daz/workflow-config-duplicate-config")
    async def _daz_workflow_config_duplicate_config(request):
        try:
            data = await request.json()
        except Exception:
            return web.json_response({"error": "Invalid JSON body"}, status=400)

        label       = data.get("label", "")
        cls         = data.get("class", "")
        file        = data.get("file") or None
        target_file = data.get("target_file") or None
        new_name    = data.get("new_name", "").strip()
        dup_mode    = data.get("duplicate_mode", "current_set")  # "all_sets" or "current_set"
        _v          = data.get("version")
        version     = (str(_v).strip() or None) if _v is not None else None

        if not new_name:
            return web.json_response({"error": "Config name is required."}, status=400)
        if new_name == _META_KEY:
            return web.json_response({"error": f"'{_META_KEY}' is a reserved name."}, status=400)

        source_path = _resolve_path(file)
        source_configs, source_meta_extra, source_effective = _load_file(source_path)

        source_name = next(
            (n for n, e in source_configs.items()
             if e.get("class") == cls and make_label(n, e.get("created_at", "")) == label),
            None,
        )
        if source_name is None:
            return web.json_response({"error": f"Config '{label}' not found."}, status=404)

        source_entry = source_configs[source_name]

        target_path = _resolve_path(target_file) if target_file else source_path
        if target_path == source_path:
            configs, meta_extra, effective = source_configs, source_meta_extra, source_effective
        else:
            configs, meta_extra, effective = _load_file(target_path)

        if new_name in configs:
            return web.json_response({"error": f"A config named '{new_name}' already exists."}, status=409)

        now = datetime.now().isoformat()

        if dup_mode == "all_sets":
            new_sets = json.loads(json.dumps(source_entry.get("sets", [])))
            for s in new_sets:
                s["created_at"] = now
                s["updated_at"] = now
            new_entry = {
                "class":      cls,
                "created_at": now,
                "updated_at": now,
                "sets":       new_sets,
            }
        else:
            active_set = _get_active_set(source_entry, version)
            new_set = json.loads(json.dumps(active_set))
            new_set["version"]    = "1"
            new_set["created_at"] = now
            new_set["updated_at"] = now
            new_entry = {
                "class":      cls,
                "created_at": now,
                "updated_at": now,
                "sets":       [new_set],
            }

        configs[new_name] = new_entry

        try:
            _write_file(target_path, configs, meta_extra, effective)
        except Exception as e:
            return web.json_response({"error": f"Could not write config file: {e}"}, status=500)

        result_sets = new_entry["sets"]
        result_ver  = str(result_sets[0].get("version", "1")) if result_sets else "1"
        new_label   = make_label(new_name, new_entry["created_at"])
        resp = {"ok": True, "label": new_label, "version": result_ver}
        if target_file:
            resp["file"] = target_file
        return web.json_response(resp)

    # ── Movie Manager routes ──────────────────────────────────────────────

    @PromptServer.instance.routes.get("/daz/movie-manager/files")
    async def _daz_movie_manager_files(request):
        os.makedirs(_MGR_DIR, exist_ok=True)
        preset_filename = os.path.basename(_resolve_preset_path())
        try:
            candidates = sorted(
                f for f in os.listdir(_MGR_DIR)
                if f.startswith("dx_") and f.endswith(".json")
                and f != preset_filename and f not in _NON_CONFIG_FILENAMES
            )
        except OSError:
            candidates = []
        files = [_movie_file_summary(f, os.path.join(_MGR_DIR, f)) for f in candidates]
        return web.json_response({
            "folder": os.path.basename(_WORKFLOWS_DIR),
            "files":  files,
        })

    @PromptServer.instance.routes.get("/daz/movie-manager/scenes")
    async def _daz_movie_manager_scenes(request):
        file = request.rel_url.query.get("file") or None
        try:
            path = _resolve_path(file)
        except ValueError as e:
            return web.json_response({"error": str(e)}, status=400)

        configs, _, _ = _load_file(path)
        result = []
        for name, entry in configs.items():
            takes = [
                {
                    "version":    str(s.get("version", "")),
                    "label":      str(s.get("label", "")),
                    "type":       str(s.get("type", "")),
                    "group":      str(_get_name(s.get("group", {}))),
                    "note":       _get_custom_value(s.get("note")),
                    "created_at": s.get("created_at", ""),
                    "updated_at": s.get("updated_at", ""),
                }
                for s in entry.get("sets", [])
            ]
            result.append({
                "name":       name,
                "label":      make_label(name, entry.get("created_at", "")),
                "class":      entry.get("class", ""),
                "take_count": len(takes),
                "takes":      takes,
            })
        return web.json_response(result)

    @PromptServer.instance.routes.post("/daz/movie-manager/file-create")
    async def _daz_movie_manager_file_create(request):
        try:
            data = await request.json()
        except Exception:
            return web.json_response({"error": "Invalid JSON body"}, status=400)

        name = data.get("name", "").strip() or "New Movie"
        try:
            filename = _sanitize_movie_filename(data.get("filename", ""))
        except ValueError as e:
            return web.json_response({"error": str(e)}, status=400)

        path = os.path.join(_MGR_DIR, filename)
        if os.path.exists(path):
            return web.json_response({"error": f"'{filename}' already exists."}, status=409)

        now = datetime.now().isoformat()
        meta_extra = {"name": name, "version": "1.0", "created_at": now}
        try:
            _write_file(path, {}, meta_extra, CURRENT_SCHEMA)
        except Exception as e:
            return web.json_response({"error": f"Could not create file: {e}"}, status=500)
        return web.json_response({"ok": True, "file": filename})

    @PromptServer.instance.routes.post("/daz/movie-manager/file-duplicate")
    async def _daz_movie_manager_file_duplicate(request):
        try:
            data = await request.json()
        except Exception:
            return web.json_response({"error": "Invalid JSON body"}, status=400)

        source_file = data.get("source_file") or None
        name = data.get("name", "").strip() or "Copy"
        try:
            filename = _sanitize_movie_filename(data.get("filename", ""))
        except ValueError as e:
            return web.json_response({"error": str(e)}, status=400)

        try:
            source_path = _resolve_path(source_file)
        except ValueError as e:
            return web.json_response({"error": str(e)}, status=400)

        target_path = os.path.join(_MGR_DIR, filename)
        if os.path.exists(target_path):
            return web.json_response({"error": f"'{filename}' already exists."}, status=409)

        source_configs, _, source_effective = _load_file(source_path)
        configs = json.loads(json.dumps(source_configs))
        now = datetime.now().isoformat()
        meta_extra = {"name": name, "version": "1.0", "created_at": now}
        try:
            _write_file(target_path, configs, meta_extra, source_effective)
        except Exception as e:
            return web.json_response({"error": f"Could not duplicate file: {e}"}, status=500)
        return web.json_response({"ok": True, "file": filename})

    @PromptServer.instance.routes.post("/daz/movie-manager/file-delete")
    async def _daz_movie_manager_file_delete(request):
        try:
            data = await request.json()
        except Exception:
            return web.json_response({"error": "Invalid JSON body"}, status=400)

        file = data.get("file") or None
        try:
            path = _resolve_path(file)
        except ValueError as e:
            return web.json_response({"error": str(e)}, status=400)

        try:
            os.remove(path)
        except FileNotFoundError:
            return web.json_response({"error": "File not found."}, status=404)
        except Exception as e:
            return web.json_response({"error": f"Could not delete file: {e}"}, status=500)
        return web.json_response({"ok": True})

    @PromptServer.instance.routes.post("/daz/movie-manager/scenes-delete-all")
    async def _daz_movie_manager_scenes_delete_all(request):
        try:
            data = await request.json()
        except Exception:
            return web.json_response({"error": "Invalid JSON body"}, status=400)

        file = data.get("file") or None
        try:
            path = _resolve_path(file)
        except ValueError as e:
            return web.json_response({"error": str(e)}, status=400)

        _, meta_extra, effective = _load_file(path)
        try:
            _write_file(path, {}, meta_extra, effective)
        except Exception as e:
            return web.json_response({"error": f"Could not write config file: {e}"}, status=500)
        return web.json_response({"ok": True})

    @PromptServer.instance.routes.post("/daz/movie-manager/scene-delete")
    async def _daz_movie_manager_scene_delete(request):
        try:
            data = await request.json()
        except Exception:
            return web.json_response({"error": "Invalid JSON body"}, status=400)

        file       = data.get("file") or None
        scene_name = data.get("scene_name", "")
        try:
            path = _resolve_path(file)
        except ValueError as e:
            return web.json_response({"error": str(e)}, status=400)

        configs, meta_extra, effective = _load_file(path)
        if scene_name not in configs:
            return web.json_response({"error": f"Scene '{scene_name}' not found."}, status=404)
        del configs[scene_name]
        try:
            _write_file(path, configs, meta_extra, effective)
        except Exception as e:
            return web.json_response({"error": f"Could not write config file: {e}"}, status=500)
        return web.json_response({"ok": True})

    @PromptServer.instance.routes.post("/daz/movie-manager/take-delete")
    async def _daz_movie_manager_take_delete(request):
        try:
            data = await request.json()
        except Exception:
            return web.json_response({"error": "Invalid JSON body"}, status=400)

        file       = data.get("file") or None
        scene_name = data.get("scene_name", "")
        version    = str(data.get("version", "")).strip()
        try:
            path = _resolve_path(file)
        except ValueError as e:
            return web.json_response({"error": str(e)}, status=400)

        configs, meta_extra, effective = _load_file(path)
        entry = configs.get(scene_name)
        if entry is None:
            return web.json_response({"error": f"Scene '{scene_name}' not found."}, status=404)

        sets = entry.get("sets", [])
        idx = next((i for i, s in enumerate(sets) if str(s.get("version", "")) == version), None)
        if idx is None:
            return web.json_response({"error": f"Take '{version}' not found."}, status=404)
        sets.pop(idx)

        scene_deleted = False
        if not sets:
            del configs[scene_name]
            scene_deleted = True
        else:
            entry["sets"]       = sets
            entry["updated_at"] = datetime.now().isoformat()

        try:
            _write_file(path, configs, meta_extra, effective)
        except Exception as e:
            return web.json_response({"error": f"Could not write config file: {e}"}, status=500)
        return web.json_response({"ok": True, "scene_deleted": scene_deleted})

    @PromptServer.instance.routes.get("/daz/presets")
    async def _daz_presets(request):
        cls = request.rel_url.query.get("class", "")
        if not cls:
            return web.json_response({"error": "class is required"}, status=400)
        return web.json_response(get_presets_for_class(cls))

    @PromptServer.instance.routes.post("/daz/preset-save")
    async def _daz_preset_save(request):
        try:
            data = await request.json()
        except Exception:
            return web.json_response({"error": "Invalid JSON body"}, status=400)

        cls                  = data.get("class", "")
        preset_name          = str(data.get("preset_name", "")).strip()
        preset_version       = str(data.get("preset_version", "1")).strip() or "1"
        preset_version_label = str(data.get("preset_version_label") or "").strip()
        config_file          = data.get("config_file") or None
        preset_note          = data["preset_note"]  if "preset_note"  in data else None
        preset_type          = data["preset_type"]  if "preset_type"  in data else None
        config_label         = data.get("config_label", "")
        config_version       = data.get("config_version") or None

        if not cls or not preset_name:
            return web.json_response({"error": "class and preset_name are required"}, status=400)

        try:
            config_path = _resolve_path(config_file)
        except ValueError:
            config_path = CONFIG_FILE
        configs, _, _ = _load_file(config_path)
        config_name = next(
            (n for n, e in configs.items()
             if e.get("class") == cls and make_label(n, e.get("created_at", "")) == config_label),
            None,
        )
        if config_name is None:
            return web.json_response({"error": f"Config '{config_label}' not found."}, status=404)

        active_set = _get_active_set(configs[config_name], config_version)

        ppath = _resolve_preset_path()
        presets, meta = _load_preset_file(ppath)
        if not meta:
            return web.json_response({"error": "Preset file not initialized."}, status=500)
        profile = meta.get("profiles", {}).get(cls, [])

        now = datetime.now().isoformat()
        new_preset = _extract_preset_from_set(active_set, cls, profile)
        new_preset["name"]          = preset_name
        new_preset["version"]       = preset_version
        new_preset["version_label"] = preset_version_label
        if preset_note is not None:
            new_preset["note"] = str(preset_note)
        if preset_type is not None:
            new_preset["type"] = str(preset_type)

        idx = next(
            (i for i, p in enumerate(presets)
             if p.get("class") == cls and p.get("name") == preset_name
             and str(p.get("version", "")) == preset_version),
            None,
        )
        if idx is not None:
            new_preset["created_at"] = presets[idx].get("created_at", now)
            new_preset["updated_at"] = now
            presets[idx] = new_preset
        else:
            new_preset["created_at"] = now
            new_preset["updated_at"] = now
            presets.append(new_preset)

        try:
            _write_preset_file(ppath, presets, meta)
        except Exception as e:
            return web.json_response({"error": f"Could not write preset file: {e}"}, status=500)

        return web.json_response({"ok": True, "name": preset_name, "version": preset_version})

    @PromptServer.instance.routes.post("/daz/preset-apply")
    async def _daz_preset_apply(request):
        try:
            data = await request.json()
        except Exception:
            return web.json_response({"error": "Invalid JSON body"}, status=400)

        cls            = data.get("class", "")
        preset_name    = data.get("preset_name", "")
        preset_version = str(data.get("preset_version", "1")).strip() or "1"
        config_file    = data.get("config_file") or None
        config_label   = data.get("config_label", "")
        config_version = data.get("config_version") or None

        if not cls or not preset_name or not config_label:
            return web.json_response(
                {"error": "class, preset_name, and config_label are required"}, status=400)

        presets, meta = _load_preset_file(_resolve_preset_path())
        profile = meta.get("profiles", {}).get(cls, [])
        preset = next(
            (p for p in presets
             if p.get("class") == cls and p.get("name") == preset_name
             and str(p.get("version", "")) == preset_version),
            None,
        )
        if preset is None:
            return web.json_response(
                {"error": f"Preset '{preset_name}' v{preset_version} not found."}, status=404)

        try:
            config_path = _resolve_path(config_file)
        except ValueError:
            config_path = CONFIG_FILE
        configs, meta_extra, effective = _load_file(config_path)
        config_name = next(
            (n for n, e in configs.items()
             if e.get("class") == cls and make_label(n, e.get("created_at", "")) == config_label),
            None,
        )
        if config_name is None:
            return web.json_response({"error": f"Config '{config_label}' not found."}, status=404)

        entry      = configs[config_name]
        target_set = _get_active_set(entry, config_version)
        if not target_set:
            return web.json_response({"error": "No active set found."}, status=404)

        _apply_preset_to_set(target_set, preset, profile)
        now = datetime.now().isoformat()
        target_set["updated_at"] = now
        entry["updated_at"]      = now

        try:
            _write_file(config_path, configs, meta_extra, effective)
        except Exception as e:
            return web.json_response({"error": f"Could not write config file: {e}"}, status=500)

        result = _normalize_set(target_set)
        result["name"]    = config_name
        result["version"] = str(target_set.get("version", "1"))
        return web.json_response({"ok": True, "set": result})

    @PromptServer.instance.routes.post("/daz/preset-delete")
    async def _daz_preset_delete(request):
        try:
            data = await request.json()
        except Exception:
            return web.json_response({"error": "Invalid JSON body"}, status=400)

        cls            = data.get("class", "")
        preset_name    = data.get("preset_name", "")
        preset_version = str(data.get("preset_version", "")).strip()

        if not cls or not preset_name:
            return web.json_response({"error": "class and preset_name are required"}, status=400)

        ppath = _resolve_preset_path()
        presets, meta = _load_preset_file(ppath)

        before  = len(presets)
        presets = [
            p for p in presets
            if not (p.get("class") == cls and p.get("name") == preset_name
                    and (not preset_version or str(p.get("version", "")) == preset_version))
        ]
        if len(presets) == before:
            return web.json_response({"error": "Preset not found."}, status=404)

        try:
            _write_preset_file(ppath, presets, meta)
        except Exception as e:
            return web.json_response({"error": f"Could not write preset file: {e}"}, status=500)

        return web.json_response({"ok": True})

except Exception:
    pass
