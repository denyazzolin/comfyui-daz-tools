import hashlib
import json

from .prompt_stack_base import (
    load_stacks, stack_labels, all_sequences, all_prompt_labels, make_label,
    _get_active_sequence, _normalize_prompt, _coerce_prompt_media, _resolve_dims,
    _get_float, _get_int, store_run_settings, MAX_PROMPTS, EXTERNAL_PROMPT_LABEL,
)

_NO_STACKS = "(no prompt stacks)"


class PromptStackManager:
    @classmethod
    def INPUT_TYPES(cls):
        labels    = stack_labels()
        sequences = all_sequences()
        prompts   = all_prompt_labels()
        return {
            "required": {
                # The sequence's width and height; 0 is unset
                "width":       ("INT", {"default": 0, "min": 0, "max": 9999}),
                "height":      ("INT", {"default": 0, "min": 0, "max": 9999}),
                "stack":       (labels if labels else [_NO_STACKS],),
                "sequence":    (sequences,),
                "prompt":      (prompts,),
            },
            "optional": {
                "external_prompt":          ("STRING", {"forceInput": True}),
                "external_negative_prompt": ("STRING", {"forceInput": True}),
                # Wired, these replace the stack's stored fps/frame_count
                "fps":                      ("FLOAT", {"forceInput": True}),
                "frame_count":              ("INT", {"forceInput": True}),
            },
        }

    RETURN_TYPES = ("DX_PROMPT_SET",) * (MAX_PROMPTS + 1)
    RETURN_NAMES = ("selected_prompt",) + tuple(f"prompt_seq_{i}" for i in range(1, MAX_PROMPTS + 1))
    FUNCTION     = "load_stack"
    CATEGORY     = "utils"
    OUTPUT_NODE  = False

    @classmethod
    def VALIDATE_INPUTS(cls, stack: str, sequence: str):
        if stack not in set(stack_labels()):
            return f"Value not in list: stack: '{stack}' not in valid options"
        return True

    @classmethod
    def IS_CHANGED(cls, stack: str, sequence: str, width: int, height: int):
        stacks = load_stacks()
        name = next(
            (n for n, e in stacks.items() if make_label(n, e.get("created_at", "")) == stack),
            None,
        )
        if name is None:
            return stack
        entry  = stacks[name]
        active = _get_active_sequence(entry, sequence)
        # Unwired, fps/frame_count come from the stack, so a change there must re-run
        fingerprint = json.dumps([active.get("prompts", []), active.get("extended_media"),
                                  entry.get("fps"), entry.get("frame_count")],
                                 sort_keys=True)
        return hashlib.sha256(fingerprint.encode("utf-8")).hexdigest()

    def load_stack(self, stack: str, sequence: str, prompt: str, width: int, height: int,
                    external_prompt: str = None, external_negative_prompt: str = None,
                    fps: float = None, frame_count: int = None):
        stacks = load_stacks()
        name = next(
            (n for n, e in stacks.items() if make_label(n, e.get("created_at", "")) == stack),
            None,
        )
        if name is None:
            raise ValueError(f"[DAZ TOOLS] PromptStackManager: '{stack}' not found")

        entry   = stacks[name]
        active  = _get_active_sequence(entry, sequence)
        # The run's width/height, and fps/frame_count when wired, are saved
        # to the stack: the node's fields and inputs win over what's stored
        store_run_settings(name, sequence, width, height, fps, frame_count)
        fps         = _get_float(entry.get("fps") if fps is None else fps)
        frame_count = _get_int(entry.get("frame_count") if frame_count is None else frame_count)
        prompts = [_normalize_prompt(p) for p in active.get("prompts", [])][:MAX_PROMPTS]
        # The sequence's general images ride along on each of its prompts, for
        # the Prompt Stack Splitter to fall back on when a prompt has none.
        seq_media = _coerce_prompt_media(active.get("extended_media"))
        for p in prompts:
            p["fps"]         = fps
            p["frame_count"] = frame_count
            p["sequence_media"] = seq_media
            p["width"], p["height"] = _resolve_dims(p, width, height)

        raw = str(prompt or "").split(" - ")[0].strip()
        if raw == EXTERNAL_PROMPT_LABEL:
            text = str(external_prompt) if external_prompt is not None else ""
            if not text.strip():
                raise ValueError(
                    f"[DAZ TOOLS] PromptStackManager: '{EXTERNAL_PROMPT_LABEL}' is selected "
                    "but the external_prompt input is empty or not connected."
                )
            neg_text = str(external_negative_prompt) if external_negative_prompt is not None else ""
            selected = _normalize_prompt({
                "label":           EXTERNAL_PROMPT_LABEL,
                "positive_prompt": {"text": text, "type": "simple"},
                "negative_prompt": {"text": neg_text},
            })
            selected["fps"]         = fps
            selected["frame_count"] = frame_count
            selected["sequence_media"] = seq_media
            selected["width"], selected["height"] = _resolve_dims(selected, width, height)
        else:
            selected_idx = None
            if raw != "All" and raw.isdigit():
                idx = int(raw) - 1
                if 0 <= idx < len(prompts):
                    selected_idx = idx
            selected = prompts[selected_idx] if selected_idx is not None else (prompts[0] if prompts else None)

        return (selected,) + tuple(prompts[i] if i < len(prompts) else None for i in range(MAX_PROMPTS))
