from .workflow_config_base import _EXTENDED_MEDIA_SLOTS, _MEDIA_ROOT_SLOTS

_KINDS = ("images", "videos", "audios")

# The longest a slot's own name is shown on its output.
_LABEL_MAX = 40

# How many slots of each kind the node first shipped with. The ones added since
# go behind every other output, since a saved link holds an output's index.
_HEAD = {"images": 5, "videos": 2, "audios": 2}


def _slots(kind, tail=False):
    """The slot numbers this node fans a kind out into, in output order.

    An extended_media row numbers itself from 1, and the take's own image_path
    and audio_path sit in front of those as slot 0. Video has no such root
    field, so it starts at 1. Adding the root count back turns a slot into the
    number the editor shows: image slot 0 is the editor's image 1.

    tail picks the slots past _HEAD instead of the ones up to it.
    """
    every = range(1 - _MEDIA_ROOT_SLOTS[kind], _EXTENDED_MEDIA_SLOTS[kind] + 1)
    return every[_HEAD[kind]:] if tail else every[:_HEAD[kind]]


def _label(kind, entry):
    """What an output is labelled with for this slot, or "" to keep its own name.

    The slot's name, cut to _LABEL_MAX. A video's own sound is the video's name
    behind "audio:", silent or not.
    """
    if not isinstance(entry, dict):
        return ""
    name = str(entry.get("name") or "").strip()[:_LABEL_MAX].strip()
    if kind == "video_audio":
        return f"audio:{name}" if name else ""
    return name


def _wired_outputs(prompt, unique_id) -> set:
    """The indices of this node's outputs that something in the prompt reads."""
    wired = set()
    if not isinstance(prompt, dict) or unique_id is None:
        return wired
    for node in prompt.values():
        inputs = node.get("inputs", {}) if isinstance(node, dict) else {}
        for v in inputs.values():
            if (isinstance(v, list) and len(v) == 2 and str(v[0]) == str(unique_id)
                    and isinstance(v[1], int)):
                wired.add(v[1])
    return wired


class MediaSplitter:
    """Fan a WorkflowConfig's extended_media bundle out into one output per slot.

    The config nodes carry every extra image, video and audio on a single
    extended_media link rather than a dozen sockets; this is where that link is
    unpacked. Slot numbers are fixed, so an output is always the same slot of the
    take whatever else is loaded — a slot with nothing in it hands on nothing.
    """

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "extended_media": ("DX_EXTENDED_MEDIA",),
            },
            # Only to tell which outputs are wired, so an empty one that is can
            # be named on the console before whatever it feeds fails on it.
            "hidden": {"prompt": "PROMPT", "unique_id": "UNIQUE_ID"},
        }

    # Derived from the same slot counts the editor and the loader use, so the
    # three stay in step. "preview" hands the input on untouched, behind the
    # slots so that existing links keep their indices. Typed like the input, it
    # is also the one output ComfyUI still feeds when the node is bypassed.
    # Each video slot's own sound follows it, one output per video slot, and
    # the slots past _HEAD come last, kind by kind.
    RETURN_TYPES = (("IMAGE",) * len(_slots("images"))
                    + ("IMAGE",) * len(_slots("videos"))
                    + ("AUDIO",) * len(_slots("audios"))
                    + ("DX_EXTENDED_MEDIA",)
                    + ("AUDIO",) * len(_slots("videos"))
                    + ("IMAGE",) * len(_slots("images", tail=True))
                    + ("IMAGE",) * len(_slots("videos", tail=True))
                    + ("AUDIO",) * len(_slots("audios", tail=True)))
    RETURN_NAMES = (tuple(
        f"{kind[:-1]}_{s + _MEDIA_ROOT_SLOTS[kind]}"
        for kind in _KINDS for s in _slots(kind)) + ("preview",)
        + tuple(f"audio_from_video{s + _MEDIA_ROOT_SLOTS['videos']}"
                for s in _slots("videos"))
        + tuple(f"{kind[:-1]}_{s + _MEDIA_ROOT_SLOTS[kind]}"
                for kind in _KINDS for s in _slots(kind, tail=True)))
    FUNCTION     = "split"
    CATEGORY     = "utils"
    OUTPUT_NODE  = False

    # A video slot is an image batch, so its payload lives under a different key
    # than a still's.
    _PAYLOAD_KEYS = {"images": "image", "videos": "frames", "audios": "audio"}

    def split(self, extended_media=None, prompt=None, unique_id=None):
        block = extended_media if isinstance(extended_media, dict) else {}
        out, labels, why = [], [], []

        def fan(kind, slots):
            key     = self._PAYLOAD_KEYS[kind]
            by_slot = {e.get("slot"): e
                       for e in block.get(kind, []) if isinstance(e, dict)}
            for s in slots:
                entry = by_slot.get(s)
                out.append(entry.get(key) if entry else None)
                labels.append([f"{kind[:-1]}_{s + _MEDIA_ROOT_SLOTS[kind]}",
                               _label(kind, entry)])
                why.append("the take has nothing in that slot" if block
                           else "no extended_media came in")

        for kind in _KINDS:
            fan(kind, _slots(kind))
        out.append(extended_media)
        why.append("no extended_media came in")
        videos = {e.get("slot"): e
                  for e in block.get("videos", []) if isinstance(e, dict)}
        for s in _slots("videos"):
            entry = videos.get(s)
            out.append(entry.get("audio") if entry else None)
            labels.append([f"audio_from_video{s + _MEDIA_ROOT_SLOTS['videos']}",
                           _label("video_audio", entry)])
            n = s + _MEDIA_ROOT_SLOTS["videos"]
            why.append("no extended_media came in" if not block
                       else f"video slot {n} is empty in the take" if not entry
                       else f"video slot {n}: {entry.get('audio_note') or 'Include audio is off'}")
        for kind in _KINDS:
            fan(kind, _slots(kind, tail=True))
        for i in sorted(_wired_outputs(prompt, unique_id)):
            if i < len(out) and out[i] is None:
                print(f"[DAZ TOOLS] Media Splitter: '{self.RETURN_NAMES[i]}' is connected "
                      f"but empty — {why[i]}")
        # An [output name, label] pair for every output but preview; the editor
        # side relabels the sockets with them once the run comes back.
        return {"ui": {"labels": labels}, "result": tuple(out)}
