from .workflow_config_base import (resolve_prompt_output, _EXTENDED_MEDIA_KEYS,
                                   _EXTENDED_MEDIA_SLOTS, _MEDIA_ROOT_SLOTS,
                                   _resolve_media_path, _load_media_image)

# The Media Splitter's image slots, 0 up: the editor's slot 1 is its image_1.
_IMAGE_SLOTS = _EXTENDED_MEDIA_SLOTS["images"] + _MEDIA_ROOT_SLOTS["images"]


def _image_rows(media) -> list:
    """The rows that fill a slot: (slot, name, path), slot counted from 0.

    The editor numbers its slots from 1 and the splitter's image_N reads slot
    N - 1, so each row goes in one lower. A row past the slots, on a slot already
    taken (first wins) or with no file is left out.
    """
    rows  = media.get("images") if isinstance(media, dict) else None
    out   = []
    taken = set()
    for row in rows if isinstance(rows, list) else []:
        if not isinstance(row, dict):
            continue
        slot = row.get("order")
        slot = slot - 1 if isinstance(slot, int) else -1
        path = str(row.get("image_path") or "")
        if not (0 <= slot < _IMAGE_SLOTS) or slot in taken or not path:
            continue
        taken.add(slot)
        out.append((slot, str(row.get("name") or ""), path))
    return out


def _prompt_media(prompt_set) -> dict:
    """A prompt's Reference Images as the extended_media bundle the Media
    Splitter takes, images only and loaded as they are, with no resize.

    A prompt with at least one image of its own hands on only its own. One with
    none hands on its sequence's General Reference Images, which the Prompt
    Stack Manager carries on each prompt as "sequence_media". The external
    prompt has no images of its own, so it hands on the general ones. With
    neither, the bundle is empty.
    """
    ps     = prompt_set if isinstance(prompt_set, dict) else {}
    rows   = _image_rows(ps.get("extended_media"))
    which  = "image slot"
    if not rows:
        rows  = _image_rows(ps.get("sequence_media"))
        which = "general image slot"
    result = {kind: [] for kind in _EXTENDED_MEDIA_KEYS}
    for slot, name, path in rows:
        full = _resolve_media_path(path, f"Prompt Stack Splitter: {which} {slot + 1}")
        result["images"].append({"slot": slot, "name": name, "path": full,
                                 "image": _load_media_image(full)})
    result["images"].sort(key=lambda e: e["slot"])
    return result


class PromptStackSplitter:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "prompt_set": ("DX_PROMPT_SET",),
            }
        }

    # New outputs go last, so links saved before them keep their indices.
    RETURN_TYPES = ("STRING", "STRING", "STRING", "BOOLEAN", "STRING", "DX_EXTENDED_MEDIA",
                    "INT", "INT")
    RETURN_NAMES = ("master_prmt", "pos_prompt", "neg_prompt", "is_relay_prompt", "trail_prmt",
                    "extended_media", "width", "height")
    FUNCTION     = "split"
    CATEGORY     = "utils"
    OUTPUT_NODE  = False

    def split(self, prompt_set):
        if not prompt_set:
            return ("", "", "", False, "", _prompt_media(None), None, None)
        # The Prompt Stack Manager already picked the prompt's or the sequence's
        # width and height; None when neither is set.
        return tuple(resolve_prompt_output(prompt_set)) + (
            _prompt_media(prompt_set), prompt_set.get("width"), prompt_set.get("height"))
