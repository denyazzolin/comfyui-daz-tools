from .workflow_config_base import (resolve_prompt_output, _EXTENDED_MEDIA_KEYS,
                                   _EXTENDED_MEDIA_SLOTS, _MEDIA_ROOT_SLOTS,
                                   _resolve_media_path, _load_media_image)

# The Media Splitter's image slots, 0 up: the editor's slot 1 is its image_1.
_IMAGE_SLOTS = _EXTENDED_MEDIA_SLOTS["images"] + _MEDIA_ROOT_SLOTS["images"]


def _prompt_media(prompt_set) -> dict:
    """A prompt's Reference Images as the extended_media bundle the Media
    Splitter takes, images only and loaded as they are, with no resize.

    The editor numbers its slots from 1 and the splitter's image_N reads slot
    N - 1, so each row goes in one lower. A row past the slots, on a slot already
    taken (first wins) or with no file is left out, and a prompt with no images,
    the external prompt included, hands on an empty bundle.
    """
    media  = prompt_set.get("extended_media") if isinstance(prompt_set, dict) else None
    rows   = media.get("images") if isinstance(media, dict) else None
    result = {kind: [] for kind in _EXTENDED_MEDIA_KEYS}
    taken  = set()
    for row in rows if isinstance(rows, list) else []:
        if not isinstance(row, dict):
            continue
        slot = row.get("order")
        slot = slot - 1 if isinstance(slot, int) else -1
        path = str(row.get("image_path") or "")
        if not (0 <= slot < _IMAGE_SLOTS) or slot in taken or not path:
            continue
        taken.add(slot)
        full = _resolve_media_path(path, f"Prompt Stack Splitter: image slot {slot + 1}")
        result["images"].append({"slot": slot, "name": str(row.get("name") or ""),
                                 "path": full, "image": _load_media_image(full)})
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

    # extended_media goes last, so links saved before it keep their indices.
    RETURN_TYPES = ("STRING", "STRING", "STRING", "BOOLEAN", "STRING", "DX_EXTENDED_MEDIA")
    RETURN_NAMES = ("master_prmt", "pos_prompt", "neg_prompt", "is_relay_prompt", "trail_prmt",
                    "extended_media")
    FUNCTION     = "split"
    CATEGORY     = "utils"
    OUTPUT_NODE  = False

    def split(self, prompt_set):
        if not prompt_set:
            return ("", "", "", False, "", _prompt_media(None))
        return tuple(resolve_prompt_output(prompt_set)) + (_prompt_media(prompt_set),)
