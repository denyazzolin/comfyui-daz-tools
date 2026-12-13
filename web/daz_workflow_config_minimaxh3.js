import { app } from '../../scripts/app.js'
import { buildWorkflowConfigExtension } from './daz_workflow_config_shared.js'

// ── MiniMax H3 — duration model ──────────────────────────────────────────────
// MiniMax H3 renders best on frame counts that sit on a 17-frame grid anchored
// at 5 — (frames - 5) % 17 === 0 — so a duration is padded up to the next such
// count rather than taking the plain "+ 1 first frame" every other class uses.
// At 24 fps, the rate the model is meant to run at, that gives 3s -> 73,
// 5s -> 124, 7s -> 175, 10s -> 243, 15s -> 362. Other rates and longer clips
// are outside what the model is good at and are simply left to whatever the
// same arithmetic produces.

const ANCHOR  = 17
const RESIDUE = 5

// True modulo. The plain % keeps the sign of the dividend, which would pad
// *down* — losing up to 11 frames — whenever the raw count lands past a grid
// point rather than short of one.
const mod = (a, b) => ((a % b) + b) % b

function toFrames(secs, fps) {
  const n = Math.round(secs * fps)
  // Counts below the first grid point have nothing to snap to; the clamp
  // leaves them at their raw value instead of jumping them up to 5.
  return n + mod(RESIDUE - mod(Math.max(RESIDUE, n), ANCHOR), ANCHOR)
}

// Coarsest first, so a duration that was typed as a whole second comes back as
// one instead of as the fraction the frame count divides into.
const GRAINS = [1, 0.5, 0.1, 0.01]

// Frames -> seconds. A whole window of durations pads up to the same frame
// count, so dividing does not recover what was typed: 124 frames at 24 fps is
// 5.17s by division but was asked for as 5s. What the window does pin down is
// the roundest duration inside it, which in every ordinary case is the one the
// user chose. For a count on the grid what comes back always pads forward to
// that same count, so the two fields never disagree.
function toSeconds(frames, fps) {
  const raw = frames / fps
  // toFrames maps every count in [T - 16, T] onto a grid point T. Off-grid
  // counts (hand-edited, or saved before the node used the grid) and counts
  // below the first grid point are not in the map's range at all, and only
  // stand for themselves.
  const onGrid  = frames >= RESIDUE && mod(frames - RESIDUE, ANCHOR) === 0
  const loFrame = onGrid ? Math.max(RESIDUE, frames - ANCHOR + 1) : frames
  const lo = (loFrame - 0.5) / fps
  const hi = (frames   + 0.5) / fps

  // The candidates at a given grain are evenly spaced, and raw always sits
  // inside the window, so the nearest one to it is found by rounding rather
  // than by scanning: clamp raw's own multiple into the range of multiples the
  // window holds. Empty range means this grain is too coarse for the window.
  for (const grain of GRAINS) {
    const kLo = Math.ceil(lo / grain - 1e-9)      // first multiple at or after lo
    const kHi = Math.ceil(hi / grain - 1e-9) - 1  // last one still short of hi
    if (kLo > kHi) continue
    const k    = Math.min(kHi, Math.max(kLo, Math.round(raw / grain)))
    const secs = Math.round(k * grain * 100) / 100
    if (secs >= 0) return secs
  }
  // The window held nothing at all — an fps high enough to make it narrower
  // than a hundredth of a second. Plain division always answers.
  return Math.round(raw * 100) / 100
}

const DURATION_MODEL = { toFrames, toSeconds }

// ── MiniMax H3 — use-mode detail table ───────────────────────────────────────

function renderDetailHtml(data, h, extra = {}) {
  const { esc, fName, fValue, fText, fPath, fFile, fType, fRandomize, fFlagLabel, fFlagValue, fCustomValue, fNote,
          row, rowPair, rowNote, rowPairLora, rowDiv, disp, trunc, loraEnabled } = h
  const { showMovie, movieLabel, sceneLabel, takeLabel } = extra

  if (data.error) {
    return `<p style="font-family:monospace;font-size:12px;color:#f88;padding:8px">${esc(data.error)}</p>`
  }
  const audioName = fPath(data.audio_path).split(/[\\/]/).pop()
  const audioCell = audioName
    ? `<div style="display:flex;align-items:flex-start;gap:6px">
         <span style="color:#ddd;word-break:break-all;flex:1">${esc(audioName)}</span>
         <button id="daz-use-audio-play-btn"
           style="font-family:monospace;font-size:12px;padding:2px 6px;background:#000000;color:#ffffff;
                  border:1px solid #666;border-radius:3px;cursor:pointer;white-space:nowrap;flex-shrink:0">Play</button>
       </div>`
    : `<span style="color:#555">—</span>`
  const imagePath = fPath(data.image_path)
  const imageCell = imagePath
    ? `<div style="display:flex;align-items:flex-start;gap:6px">
         <span style="color:#ddd;word-break:break-all;flex:1">${esc(imagePath)}</span>
         <button id="daz-use-preview-btn"
           style="font-family:monospace;font-size:12px;padding:2px 6px;background:#000000;color:#ffffff;
                  border:1px solid #666;border-radius:3px;cursor:pointer;white-space:nowrap;flex-shrink:0">Preview</button>
       </div>`
    : `<span style="color:#555">—</span>`
  const typeLabel = data.type === 'I2V' ? 'I2V' : data.type === 'T2V' ? 'T2V' : data.type === 'MULTI' ? 'MULTI' : 'No type'
  const loras = data.loras ?? {}
  return `<table style="font-family:monospace;font-size:12px;border-collapse:collapse;width:100%">
    ${showMovie ? row('Movie', movieLabel) : ''}
    ${row('Group',       fName(data.group))}
    ${row('Type',        typeLabel)}
    ${row('Scene',       sceneLabel)}
    ${row('Take',        takeLabel)}
    ${rowNote(fNote(data.note))}
    ${rowDiv()}
    ${row('Unet',        disp(fName(data.unet_high)))}
    ${row('Video VAE',   disp(fName(data.vae)))}
    ${row('Audio VAE',   disp(fName(data.audio_vae)))}
    ${row('CLIP',        disp(fName(data.clip)))}
    ${rowPair('Shift Video', data.shift_high != null ? fValue(data.shift_high) : 0, 'Shift Audio', data.shift_low != null ? fValue(data.shift_low) : 0)}
    <tr>
      <td style="color:#999;padding:3px 10px;white-space:nowrap;vertical-align:top">Image</td>
      <td colspan="3" style="color:#ddd;padding:3px 10px">${imageCell}</td>
    </tr>
    <tr>
      <td style="color:#999;padding:3px 10px;white-space:nowrap;vertical-align:top">Audio</td>
      <td colspan="3" style="color:#ddd;padding:3px 10px">${audioCell}</td>
    </tr>
    ${rowDiv()}
    ${rowPairLora('LoRA 1', loras.lora_1, 'LoRA 2', loras.lora_2, 'daz-use-lora-1', 'daz-use-lora-2')}
    ${rowPairLora('LoRA 3', loras.lora_3, 'LoRA 4', loras.lora_4, 'daz-use-lora-3', 'daz-use-lora-4')}
    ${rowPairLora('LoRA 5', loras.lora_5, 'LoRA 6', loras.lora_6, 'daz-use-lora-5', 'daz-use-lora-6')}
    ${rowPairLora('LoRA 7', loras.lora_7, 'LoRA 8', loras.lora_8, 'daz-use-lora-7', 'daz-use-lora-8')}
    ${rowDiv()}
    ${row('Resolution',  fValue(data.width) && fValue(data.height) ? `${fValue(data.width)} × ${fValue(data.height)}` : '')}
    <tr>
      <td style="color:#999;padding:3px 10px;white-space:nowrap;vertical-align:top">Steps</td>
      <td style="color:#ddd;padding:3px 10px;width:30%">${fValue(data.steps) ? esc(String(fValue(data.steps))) : '<span style="color:#555">—</span>'}</td>
      <td style="color:#999;padding:3px 10px;white-space:nowrap;vertical-align:top">Seed</td>
      <td style="padding:3px 10px;width:30%">
        <div style="display:flex;align-items:center;gap:6px">
          ${fValue(data.seed) ? `<span style="color:#ddd">${esc(String(fValue(data.seed)))}</span>` : '<span style="color:#555">—</span>'}
          <input type="checkbox" id="daz-use-seed-randomize"${fRandomize(data.seed) ? ' checked' : ''}
            style="cursor:pointer;accent-color:#54af7b;width:13px;height:13px;flex-shrink:0">
          <span style="color:#999;font-size:11px;font-family:monospace">rnd</span>
        </div>
      </td>
    </tr>
    ${row('CFG',         fValue(data.cfg_high))}
    ${rowPair('Frames',  fValue(data.total_frames), 'FPS', fValue(data.fps))}
    ${rowDiv()}
    ${row('Master',      trunc(fText(data.master_prompt)))}
    ${row('Positive',    trunc(fText(data.positive_prompt)))}
    ${row('Negative',    trunc(fText(data.negative_prompt)))}
    ${row('Prompt Type', ({ smart: 'Smart', beats: 'Beats', simple: 'Simple', timecode: 'Timecode', h3: 'H3' })[fType(data.positive_prompt)] || 'Smart')}
    ${rowDiv()}
    ${row('Filename',    fFile(data.filename))}
    <tr>
      <td style="color:#999;padding:3px 10px;white-space:nowrap;vertical-align:middle">Flags</td>
      <td colspan="3" style="padding:3px 10px">
        <div style="display:flex;align-items:center;gap:16px">
          <div style="display:flex;align-items:center;gap:4px">
            <input type="checkbox" id="daz-use-flag-1"${fFlagValue(data.flags?.flag_1) ? ' checked' : ''}
              style="cursor:pointer;accent-color:#54af7b;width:13px;height:13px;flex-shrink:0">
            <span style="color:#999;font-size:11px;font-family:monospace">${esc(fFlagLabel(data.flags?.flag_1, 'flag 1'))}</span>
          </div>
          <div style="display:flex;align-items:center;gap:4px">
            <input type="checkbox" id="daz-use-flag-2"${fFlagValue(data.flags?.flag_2) ? ' checked' : ''}
              style="cursor:pointer;accent-color:#54af7b;width:13px;height:13px;flex-shrink:0">
            <span style="color:#999;font-size:11px;font-family:monospace">${esc(fFlagLabel(data.flags?.flag_2, 'flag 2'))}</span>
          </div>
          <div style="display:flex;align-items:center;gap:4px">
            <input type="checkbox" id="daz-use-flag-3"${fFlagValue(data.flags?.flag_3) ? ' checked' : ''}
              style="cursor:pointer;accent-color:#54af7b;width:13px;height:13px;flex-shrink:0">
            <span style="color:#999;font-size:11px;font-family:monospace">${esc(fFlagLabel(data.flags?.flag_3, 'flag 3'))}</span>
          </div>
        </div>
      </td>
    </tr>
    <tr>
      <td style="color:#999;padding:3px 10px;white-space:nowrap;vertical-align:top">Custom</td>
      <td colspan="3" style="padding:3px 10px">
        <div style="display:flex;flex-direction:column;gap:2px;font-size:11px;font-family:monospace;overflow:hidden">
          <div style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
            <span style="color:#999">${esc(fFlagLabel(data.custom?.param_1, 'param 1'))}:</span>
            <span style="color:#ddd">${esc(trunc(fCustomValue(data.custom?.param_1) || '—', 28))}</span>
          </div>
          <div style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
            <span style="color:#999">${esc(fFlagLabel(data.custom?.param_2, 'param 2'))}:</span>
            <span style="color:#ddd">${esc(trunc(fCustomValue(data.custom?.param_2) || '—', 28))}</span>
          </div>
        </div>
      </td>
    </tr>
  </table>`
}

// ── MiniMax H3 — output labels ────────────────────────────────────────────────

function updateOutputLabels(node, data, h) {
  if (!node.outputs) return
  const { fName, fValue, fText, fPath, fFile, fType, fRandomize, fFlagLabel, fFlagValue, fCustomValue, disp, trunc, loraEnabled } = h
  const loras = data.loras ?? {}
  const values = [
    fName(data.unet_high),
    fName(data.vae), fName(data.audio_vae),
    fName(data.clip),
    fPath(data.image_path),
    fPath(data.audio_path),
    fValue(data.width), fValue(data.height), fValue(data.steps),
    fRandomize(data.seed) ? 'rnd' : fValue(data.seed),
    trunc(fText(data.master_prompt), 20), trunc(fText(data.positive_prompt), 20), trunc(fText(data.negative_prompt), 20),
    fType(data.positive_prompt),
    fValue(data.cfg_high),
    fValue(data.total_frames), fValue(data.fps),
    loraEnabled(loras.lora_1) ? fName(loras.lora_1) : '',
    loraEnabled(loras.lora_2) ? fName(loras.lora_2) : '',
    loraEnabled(loras.lora_3) ? fName(loras.lora_3) : '',
    loraEnabled(loras.lora_4) ? fName(loras.lora_4) : '',
    loraEnabled(loras.lora_5) ? fName(loras.lora_5) : '',
    loraEnabled(loras.lora_6) ? fName(loras.lora_6) : '',
    fFile(data.filename),
    fName(data.unet_high),
    data.type === 'T2V',
    fFlagLabel(data.flags?.flag_1, 'flag 1') + ': ' + fFlagValue(data.flags?.flag_1),
    fFlagLabel(data.flags?.flag_2, 'flag 2') + ': ' + fFlagValue(data.flags?.flag_2),
    fFlagLabel(data.flags?.flag_3, 'flag 3') + ': ' + fFlagValue(data.flags?.flag_3),
    fFlagLabel(data.custom?.param_1, 'param 1') + ': ' + fCustomValue(data.custom?.param_1),
    fFlagLabel(data.custom?.param_2, 'param 2') + ': ' + fCustomValue(data.custom?.param_2),
    loraEnabled(loras.lora_7) ? fName(loras.lora_7) : '',
    loraEnabled(loras.lora_8) ? fName(loras.lora_8) : '',
  ]
  values.forEach((val, i) => {
    if (!node.outputs[i]) return
    const orig = node.outputs[i].name
    const d = (val !== undefined && val !== null && val !== '' && val !== 0) ? disp(String(val), 20) : 'none'
    node.outputs[i].label = `(${d}) ${orig}`
  })
}

// ── MiniMax H3 — edit panel: Models box ──────────────────────────────────────

function buildModelsHtml(folderMap, data, h) {
  const { fName, fValue, selOpt, unetRow, fs, ns, lbl, rw, cb } = h
  const unetAllFiles = [...(folderMap.diffusion_models || []), ...(folderMap.unet_gguf || [])].sort((a, b) => a.localeCompare(b))
  const vaeFiles     = folderMap.vae              || []
  const clipFiles    = folderMap.text_encoders    || []
  return `
    ${unetRow('Unet', 'daz-unet-high', 'daz-unet-high-gguf', unetAllFiles, fName(data.unet_high))}
    <div style="${rw}"><label style="${lbl}">Video VAE</label>
      <select id="daz-vae" style="${fs}">${selOpt(vaeFiles, fName(data.vae))}</select>
    </div>
    <div style="${rw}"><label style="${lbl}">Audio VAE</label>
      <select id="daz-audio-vae" style="${fs}">${selOpt(vaeFiles, fName(data.audio_vae))}</select>
    </div>
    <div style="${rw}"><label style="${lbl}">Clip</label>
      <select id="daz-clip" style="${fs}">${selOpt(clipFiles, fName(data.clip))}</select>
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:5px"
         title="Flow shifts, as ComfyUI's ModelSamplingMiniMaxH3 sets them (12.0 video, 3.0 audio there). Both must be set: leave both at 0 to patch nothing.">
      <div><label style="${lbl}">Shift Video</label>
        <input id="daz-shift-high" type="number" step="0.01" min="0" value="${data.shift_high != null ? fValue(data.shift_high) : 0}" style="width:100%;${ns}"></div>
      <div><label style="${lbl}">Shift Audio</label>
        <input id="daz-shift-low" type="number" step="0.01" min="0" value="${data.shift_low != null ? fValue(data.shift_low) : 0}" style="width:100%;${ns}"></div>
    </div>
    <div style="display:flex;justify-content:flex-end">
      <button id="daz-models-clear" style="${cb}">clear</button>
    </div>`
}

// ── MiniMax H3 — edit panel: Dimensions box ──────────────────────────────────

function buildDimsHtml(data, h) {
  const { fValue, fRandomize, durationRow, dimensionsRows, sizeRow, ns, lbl, cb } = h
  return `
    ${dimensionsRows(data)}
    ${sizeRow(data, true)}
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:4px">
      <div><label style="${lbl}">Steps</label>
        <input id="daz-steps" type="number" value="${fValue(data.steps) || 0}" style="width:100%;${ns}"></div>
      <div>
        <div style="display:flex;align-items:flex-end;gap:4px;height:100%">
          <div style="flex:1"><label style="${lbl}">Seed</label>
            <input id="daz-seed" type="number" value="${fValue(data.seed) ?? 0}" style="width:100%;${ns}"></div>
          <div style="display:flex;align-items:center;gap:3px;padding-bottom:3px">
            <input type="checkbox" id="daz-seed-randomize"${fRandomize(data.seed) ? ' checked' : ''}
              title="Randomize seed"
              style="width:13px;height:13px;cursor:pointer;accent-color:#54af7b;flex-shrink:0">
            <span style="color:#888;font-size:10px">Rnd</span>
          </div>
        </div>
      </div>
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:4px">
      <div><label style="${lbl}">CFG</label>
        <input id="daz-cfg" type="number" step="0.1" value="${fValue(data.cfg_high) || 0}" style="width:100%;${ns}"></div>
      <div></div>
    </div>
    ${durationRow([5, 7, 10, 15])}
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:5px">
      <div><label style="${lbl}">Frames</label>
        <input id="daz-total-frames" type="number" value="${fValue(data.total_frames) || 0}" style="width:100%;${ns}"></div>
      <div><label style="${lbl}">FPS</label>
        <input id="daz-fps" type="number" step="0.01" value="${fValue(data.fps) || 0}" style="width:100%;${ns}"></div>
    </div>
    <div style="display:flex;justify-content:flex-end">
      <button id="daz-dims-clear" style="${cb}">clear</button>
    </div>`
}

// ── MiniMax H3 — edit panel: payload builder ─────────────────────────────────

function buildPayload(wrap) {
  const loras = {}
  for (let n = 1; n <= 8; n++) {
    loras[`lora_${n}`] = {
      name:     wrap.querySelector(`#daz-lora-${n}`)?.value             ?? '',
      enabled:  wrap.querySelector(`#daz-lora-${n}-enabled`)?.checked   ?? true,
      strength: parseFloat(wrap.querySelector(`#daz-lora-${n}-strength`)?.value ?? '1') || 1.0,
    }
  }
  return {
    unet_high:       { name:  wrap.querySelector('#daz-unet-high')?.value        ?? '',
                       gguf:  wrap.querySelector('#daz-unet-high-gguf')?.checked  ?? false },
    vae:             { name:  wrap.querySelector('#daz-vae')?.value              ?? '' },
    audio_vae:       { name:  wrap.querySelector('#daz-audio-vae')?.value        ?? '' },
    clip:            { name:  wrap.querySelector('#daz-clip')?.value             ?? '' },
    shift_high:      { value: parseFloat(wrap.querySelector('#daz-shift-high')?.value ?? '0') || 0.0 },
    shift_low:       { value: parseFloat(wrap.querySelector('#daz-shift-low')?.value  ?? '0') || 0.0 },
    image_path:      { path:  wrap.querySelector('#daz-image-path')?.value       ?? '' },
    audio_path:      { path:  wrap.querySelector('#daz-audio-path')?.value       ?? '' },
    loras,
    master_prompt:   { text:  wrap.querySelector('#daz-master-prompt')?.value    ?? '',
                       position: wrap.querySelector('#daz-master-position')?.checked ? 'after' : 'before' },
    positive_prompt: {
      text: wrap.querySelector('#daz-positive-prompt')?.value  ?? '',
      type: wrap.querySelector('#daz-positive-prompt-type')?.value || 'smart',
    },
    negative_prompt: { text:  wrap.querySelector('#daz-negative-prompt')?.value  ?? '' },
    trail_prompt:    { text:  wrap.querySelector('#daz-trail-prompt')?.value    ?? '' },
    filename:        { file:  wrap.querySelector('#daz-filename')?.value         ?? '',
                       from_take: wrap.querySelector('#daz-filename-from-take')?.checked ?? false },
    dimensions: {
      use_image:     wrap.querySelector('#daz-dim-use-image')?.checked ?? false,
      dim_reference: wrap.querySelector('#daz-dim-reference')?.value ?? '',
      scale: {
        mode:  wrap.querySelector('#daz-dim-scale-mode')?.value ?? 'none',
        value: parseFloat(wrap.querySelector('#daz-dim-scale-value')?.value ?? '1') || 1.0,
        div:   parseInt(wrap.querySelector('#daz-dim-divs')?.dataset.div ?? '32', 10) || 0,
      },
    },
    width:           { value: parseInt(wrap.querySelector('#daz-width')?.value        ?? '0', 10) },
    height:          { value: parseInt(wrap.querySelector('#daz-height')?.value       ?? '0', 10) },
    steps:           { value: parseInt(wrap.querySelector('#daz-steps')?.value        ?? '0', 10) },
    seed:            { value: parseInt(wrap.querySelector('#daz-seed')?.value         ?? '0', 10),
                       randomize: wrap.querySelector('#daz-seed-randomize')?.checked ?? false },
    cfg_high:        { value: parseFloat(wrap.querySelector('#daz-cfg')?.value        ?? '0') },
    total_frames:    { value: parseInt(wrap.querySelector('#daz-total-frames')?.value ?? '0', 10) },
    fps:             { value: parseFloat(wrap.querySelector('#daz-fps')?.value        ?? '0') },
    flags: {
      flag_1: { label: wrap.querySelector('#daz-flag-1-label')?.value ?? 'flag 1', value: wrap.querySelector('#daz-flag-1-value')?.checked ?? false },
      flag_2: { label: wrap.querySelector('#daz-flag-2-label')?.value ?? 'flag 2', value: wrap.querySelector('#daz-flag-2-value')?.checked ?? false },
      flag_3: { label: wrap.querySelector('#daz-flag-3-label')?.value ?? 'flag 3', value: wrap.querySelector('#daz-flag-3-value')?.checked ?? false },
    },
    custom: {
      param_1: { label: wrap.querySelector('#daz-custom-1-label')?.value ?? 'param 1', value: wrap.querySelector('#daz-custom-1-value')?.value ?? '' },
      param_2: { label: wrap.querySelector('#daz-custom-2-label')?.value ?? 'param 2', value: wrap.querySelector('#daz-custom-2-value')?.value ?? '' },
    },
    note: { value: (wrap.querySelector('#daz-note')?.value ?? '').substring(0, 900) },
  }
}

// ── Master prompt defaults ────────────────────────────────────────────────────
// Keyed by the node's Type selection (I2V/T2V/MULTI); 'default' covers T2V
// and the no-type/empty case.

const DEFAULT_MASTER_PROMPT = {
  I2V: 'For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.\n\n' +
    'integrated_multimodal_description: [Shot 1] Live-action, photorealistic, [ADD OVERAL QUALITY DETAILS], micro skin and fabric detail. ' +
    'The [WOMAN/MAS/CHARACTER] shown in <Picture 1>, [ADD OUTFIT DETAILS IF NEEDED], [ADD ACTION ANCHORS IF NEEDED]. ' +
    'The camera [ADD CAMERA MOVEMENT ANCHORS IF NEEDED].',

  default: 'integrated_multimodal_description: [Shot 1] Live-action, photorealistic, [ADD OVERAL QUALITY DETAILS], micro skin and fabric detail. ' +
    'The [WOMAN/MAS/CHARACTER] shown in <Picture 1>, [ADD OUTFIT DETAILS IF NEEDED], [ADD ACTION ANCHORS IF NEEDED]. ' +
    'The camera [ADD CAMERA MOVEMENT ANCHORS IF NEEDED].',

  MULTI: 'For the target video, at 0.00 seconds into the target video:\n' +
    '<Picture 1> (from [Shot 1]) is [ROLE 1 — e.g. fully referenced for identity, face, and wardrobe].\n' +
    '<Picture 2> (from [Shot 1]) is [ROLE 2 — e.g. referenced for location and environment only].\n' +
    '<Picture N> (from [Shot 1]) is [ROLE N].\n\n' +
    'integrated_multimodal_description: [Shot 1] Live-action, photorealistic, [ADD OVERAL QUALITY DETAILS], micro skin and fabric detail. ' +
    'The [WOMAN/MAS/CHARACTER] shown in <Picture 1>, [ADD OUTFIT DETAILS IF NEEDED], [ADD ACTION ANCHORS IF NEEDED]. ' +
    'The camera [ADD CAMERA MOVEMENT ANCHORS IF NEEDED]',
}

// ── Registration ──────────────────────────────────────────────────────────────

app.registerExtension(buildWorkflowConfigExtension({
  extName:      'daz.workflowConfigMiniMaxH3',
  nodeDataName: 'WorkflowConfigMiniMaxH3',
  CLASS:        'm_h3',
  imageDivisor: 32,
  PANEL_H: 717, NODE_W: 460, NODE_H: 929,

  keys: {
    detail:          '_dazMH3Detail',
    editMode:        '_dazMH3EditMode',
    editOverlay:     '_dazMH3EditOverlay',
    wrap:            '_dazMH3Wrap',
    executedHandler: '_dazMH3ExecutedHandler',
    domWidget:       'daz_mh3_detail',
  },

  uidPrefix:        'm',
  folderNames:      ['diffusion_models', 'unet_gguf', 'vae', 'text_encoders', 'input', 'loras'],
  loraLabels:       ['Lora 1','Lora 2','Lora 3','Lora 4','Lora 5','Lora 6','Lora 7','Lora 8'],
  loraLabelWidth:   '44px',
  useModeLoraCount: 8,

  cfgInputIds:    ['#daz-cfg'],
  dimsClearIds:   ['#daz-width','#daz-height','#daz-steps','#daz-seed',
                   '#daz-cfg','#daz-duration','#daz-total-frames','#daz-fps'],
  modelsClearIds: ['#daz-unet-high','#daz-unet-high-gguf','#daz-vae','#daz-audio-vae','#daz-clip',
                   '#daz-shift-high','#daz-shift-low'],
  unetGgufFields: [
    { select: '#daz-unet-high', checkbox: '#daz-unet-high-gguf' },
  ],
  // MiniMax publishes a 768px short edge rather than a list, so these are that
  // edge at the model card's ratios (16:9, 4:3, 1:1 and their portraits). The
  // 544 pair is not from a published source.
  nativeSizes: {
    model: 'MiniMax H3',
    sizes: [[1344, 768], [768, 1344], [1024, 768], [768, 1024], [768, 768],
            [960, 544], [544, 960]],
  },
  durationModel:  DURATION_MODEL,
  defaultNegativePrompt: '',
  defaultMasterPrompt:   DEFAULT_MASTER_PROMPT,
  defaultTrailPrompt:    'overall_soundscape: [AMBIENCE, FOR THE FULL SHOTS]\n\nnon_diegetic_music: N/A [OR DESCRIBE THE MUSIC]',

  renderDetailHtml,
  updateOutputLabels,
  buildModelsHtml,
  buildDimsHtml,
  buildPayload,
}))
