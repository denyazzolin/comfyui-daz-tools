import { app } from '../../scripts/app.js'
import { buildWorkflowConfigExtension } from './daz_workflow_config_shared.js'

// ── WAN2.2 — use-mode detail table ────────────────────────────────────────────

function renderDetailHtml(data, h, extra = {}) {
  const { esc, fName, fValue, fText, fPath, fFile, fType, fRandomize, fFlagLabel, fFlagValue, fCustomValue, fNote,
          row, rowPair, rowNote, rowPairLora, rowDiv, disp, trunc, loraEnabled } = h
  const { showMovie, movieLabel, sceneLabel, takeLabel } = extra
  if (data.error) {
    return `<p style="font-family:monospace;font-size:12px;color:#f88;padding:8px">${esc(data.error)}</p>`
  }
  const loras     = data.loras ?? {}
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
  return `<table style="font-family:monospace;font-size:12px;border-collapse:collapse;width:100%">
    ${showMovie ? row('Movie', movieLabel) : ''}
    ${row('Group',      fName(data.group))}
    ${row('Type',       typeLabel)}
    ${row('Scene',      sceneLabel)}
    ${row('Take',       takeLabel)}
    ${rowNote(fNote(data.note))}
    ${rowDiv()}
    ${row('UNet High',  disp(fName(data.unet_high)))}
    ${row('UNet Low',   disp(fName(data.unet_low)))}
    ${row('VAE',        disp(fName(data.vae)))}
    ${row('CLIP',       disp(fName(data.clip)))}
    ${rowPair('Shift Hi', data.shift_high != null ? fValue(data.shift_high) : 5.0, 'Shift Lo', data.shift_low != null ? fValue(data.shift_low) : 5.0)}
    <tr>
      <td style="color:#999;padding:3px 10px;white-space:nowrap;vertical-align:top">Image</td>
      <td colspan="3" style="color:#ddd;padding:3px 10px">${imageCell}</td>
    </tr>
    <tr>
      <td style="color:#999;padding:3px 10px;white-space:nowrap;vertical-align:top">Audio</td>
      <td colspan="3" style="color:#ddd;padding:3px 10px">${audioCell}</td>
    </tr>
    ${rowDiv()}
    ${rowPairLora('LoRA 1 High', loras.lora_1, 'LoRA 1 Low', loras.lora_2, 'daz-use-lora-1', 'daz-use-lora-2')}
    ${rowPairLora('LoRA 2 High', loras.lora_3, 'LoRA 2 Low', loras.lora_4, 'daz-use-lora-3', 'daz-use-lora-4')}
    ${rowPairLora('LoRA 3 High', loras.lora_5, 'LoRA 3 Low', loras.lora_6, 'daz-use-lora-5', 'daz-use-lora-6')}
    ${rowPairLora('LoRA 4 High', loras.lora_7, 'LoRA 4 Low', loras.lora_8, 'daz-use-lora-7', 'daz-use-lora-8')}
    ${rowDiv()}
    ${row('Resolution',  fValue(data.width) && fValue(data.height) ? `${fValue(data.width)} × ${fValue(data.height)}` : '')}
    ${rowPair('Steps',    fValue(data.steps),       'Split Step', fValue(data.split_step))}
    <tr>
      <td style="color:#999;padding:3px 10px;white-space:nowrap;vertical-align:top">Seed</td>
      <td colspan="3" style="padding:3px 10px">
        <div style="display:flex;align-items:center;gap:6px">
          ${fValue(data.seed) ? `<span style="color:#ddd">${esc(String(fValue(data.seed)))}</span>` : '<span style="color:#555">—</span>'}
          <input type="checkbox" id="daz-use-seed-randomize"${fRandomize(data.seed) ? ' checked' : ''}
            style="cursor:pointer;accent-color:#54af7b;width:13px;height:13px;flex-shrink:0">
          <span style="color:#999;font-size:11px;font-family:monospace">rnd</span>
        </div>
      </td>
    </tr>
    ${rowPair('CFG High', fValue(data.cfg_high),    'CFG Low',    fValue(data.cfg_low))}
    ${rowPair('Frames',   fValue(data.total_frames), 'FPS',       fValue(data.fps))}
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

// ── WAN2.2 — output labels ────────────────────────────────────────────────────

function updateOutputLabels(node, data, h) {
  if (!node.outputs) return
  const { fName, fValue, fText, fPath, fFile, fType, fRandomize, fFlagLabel, fFlagValue, fCustomValue, disp, trunc, loraEnabled } = h
  const loras  = data.loras ?? {}
  const values = [
    fName(data.unet_high), fName(data.unet_low),
    fName(data.vae), fName(data.clip),
    fPath(data.image_path),
    fPath(data.audio_path),
    fValue(data.width), fValue(data.height),
    fValue(data.steps), fValue(data.split_step),
    fRandomize(data.seed) ? 'rnd' : fValue(data.seed),
    trunc(fText(data.master_prompt), 20),
    trunc(fText(data.positive_prompt), 20),
    trunc(fText(data.negative_prompt), 20),
    fType(data.positive_prompt),
    fValue(data.cfg_high), fValue(data.cfg_low),
    fValue(data.total_frames), fValue(data.fps),
    loraEnabled(loras.lora_1) ? fName(loras.lora_1) : '',
    loraEnabled(loras.lora_2) ? fName(loras.lora_2) : '',
    loraEnabled(loras.lora_3) ? fName(loras.lora_3) : '',
    loraEnabled(loras.lora_4) ? fName(loras.lora_4) : '',
    loraEnabled(loras.lora_5) ? fName(loras.lora_5) : '',
    loraEnabled(loras.lora_6) ? fName(loras.lora_6) : '',
    loraEnabled(loras.lora_7) ? fName(loras.lora_7) : '',
    loraEnabled(loras.lora_8) ? fName(loras.lora_8) : '',
    fFile(data.filename),
    fName(data.unet_high),
    fName(data.unet_low),
    data.shift_high != null ? fValue(data.shift_high) : 5.0,
    data.shift_low  != null ? fValue(data.shift_low)  : 5.0,
    data.type === 'T2V',
    fFlagLabel(data.flags?.flag_1, 'flag 1') + ': ' + fFlagValue(data.flags?.flag_1),
    fFlagLabel(data.flags?.flag_2, 'flag 2') + ': ' + fFlagValue(data.flags?.flag_2),
    fFlagLabel(data.flags?.flag_3, 'flag 3') + ': ' + fFlagValue(data.flags?.flag_3),
    fFlagLabel(data.custom?.param_1, 'param 1') + ': ' + fCustomValue(data.custom?.param_1),
    fFlagLabel(data.custom?.param_2, 'param 2') + ': ' + fCustomValue(data.custom?.param_2),
  ]
  values.forEach((val, i) => {
    if (!node.outputs[i]) return
    const orig = node.outputs[i].name
    const d = (val !== undefined && val !== null && val !== '' && val !== 0) ? disp(String(val), 20) : 'none'
    node.outputs[i].label = `(${d}) ${orig}`
  })
}

// ── WAN2.2 — edit panel: Models box ──────────────────────────────────────────

function buildModelsHtml(folderMap, data, h) {
  const { fName, fValue, selOpt, unetRow, fs, ns, lbl, rw, cb } = h
  const unetAllFiles = [...(folderMap.diffusion_models || []), ...(folderMap.unet_gguf || [])].sort((a, b) => a.localeCompare(b))
  const vaeFiles  = folderMap.vae              || []
  const clipFiles = folderMap.text_encoders    || []
  return `
    ${unetRow('Unet High', 'daz-unet-high', 'daz-unet-high-gguf', unetAllFiles, fName(data.unet_high))}
    ${unetRow('Unet Low',  'daz-unet-low',  'daz-unet-low-gguf',  unetAllFiles, fName(data.unet_low))}
    <div style="${rw}"><label style="${lbl}">VAE</label>
      <select id="daz-vae" style="${fs}">${selOpt(vaeFiles, fName(data.vae))}</select>
    </div>
    <div style="${rw}"><label style="${lbl}">Clip</label>
      <select id="daz-clip" style="${fs}">${selOpt(clipFiles, fName(data.clip))}</select>
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:5px">
      <div><label style="${lbl}">Shift Hi</label>
        <input id="daz-shift-high" type="number" step="0.01" value="${data.shift_high != null ? fValue(data.shift_high) : 5.0}" style="width:100%;${ns}"></div>
      <div><label style="${lbl}">Shift Lo</label>
        <input id="daz-shift-low" type="number" step="0.01" value="${data.shift_low != null ? fValue(data.shift_low) : 5.0}" style="width:100%;${ns}"></div>
    </div>
    <div style="display:flex;justify-content:flex-end">
      <button id="daz-models-clear" style="${cb}">clear</button>
    </div>`
}

// ── WAN2.2 — edit panel: Dimensions box ──────────────────────────────────────

function buildDimsHtml(data, h) {
  const { fValue, fRandomize, durationRow, dimensionsRows, sizeRow, ns, lbl, cb } = h
  return `
    ${dimensionsRows(data)}
    ${sizeRow(data, true)}
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:4px">
      <div><label style="${lbl}">Steps</label>
        <input id="daz-steps" type="number" value="${fValue(data.steps) || 0}" style="width:100%;${ns}"></div>
      <div><label style="${lbl}">Split Step</label>
        <input id="daz-split-step" type="number" value="${fValue(data.split_step) || 0}" style="width:100%;${ns}"></div>
    </div>
    <div style="display:flex;align-items:flex-end;gap:6px;margin-bottom:4px">
      <div style="flex:1"><label style="${lbl}">Seed</label>
        <input id="daz-seed" type="number" value="${fValue(data.seed) ?? 0}" style="width:100%;${ns}"></div>
      <div style="display:flex;align-items:center;gap:4px;padding-bottom:3px">
        <input type="checkbox" id="daz-seed-randomize"${fRandomize(data.seed) ? ' checked' : ''}
          title="Randomize seed" style="width:13px;height:13px;cursor:pointer;accent-color:#54af7b;flex-shrink:0">
        <span style="color:#888;font-size:10px">Rnd</span>
      </div>
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:4px">
      <div><label style="${lbl}">CFG Hi</label>
        <input id="daz-cfg-high" type="number" step="0.1" value="${fValue(data.cfg_high) || 0}" style="width:100%;${ns}"></div>
      <div><label style="${lbl}">CFG Lo</label>
        <input id="daz-cfg-low" type="number" step="0.1" value="${fValue(data.cfg_low) || 0}" style="width:100%;${ns}"></div>
    </div>
    ${durationRow([5, 7, 10, 15, 20])}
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

// ── WAN2.2 — edit panel: payload builder ─────────────────────────────────────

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
    unet_high:       { name: wrap.querySelector('#daz-unet-high')?.value       ?? '',
                       gguf: wrap.querySelector('#daz-unet-high-gguf')?.checked ?? false },
    unet_low:        { name: wrap.querySelector('#daz-unet-low')?.value        ?? '',
                       gguf: wrap.querySelector('#daz-unet-low-gguf')?.checked  ?? false },
    vae:             { name: wrap.querySelector('#daz-vae')?.value             ?? '' },
    clip:            { name: wrap.querySelector('#daz-clip')?.value            ?? '' },
    shift_high:      { value: parseFloat(wrap.querySelector('#daz-shift-high')?.value ?? '5') || 5.0 },
    shift_low:       { value: parseFloat(wrap.querySelector('#daz-shift-low')?.value  ?? '5') || 5.0 },
    image_path:      { path: wrap.querySelector('#daz-image-path')?.value      ?? '' },
    audio_path:      { path: wrap.querySelector('#daz-audio-path')?.value      ?? '' },
    loras,
    master_prompt:   { text: wrap.querySelector('#daz-master-prompt')?.value   ?? '',
                       position: wrap.querySelector('#daz-master-position')?.checked ? 'after' : 'before' },
    positive_prompt: {
      text: wrap.querySelector('#daz-positive-prompt')?.value ?? '',
      type: wrap.querySelector('#daz-positive-prompt-type')?.value || 'smart',
    },
    negative_prompt: { text: wrap.querySelector('#daz-negative-prompt')?.value ?? '' },
    trail_prompt:    { text: wrap.querySelector('#daz-trail-prompt')?.value ?? '' },
    filename:        { file: wrap.querySelector('#daz-filename')?.value         ?? '',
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
    width:        { value: parseInt(wrap.querySelector('#daz-width')?.value        ?? '0', 10) },
    height:       { value: parseInt(wrap.querySelector('#daz-height')?.value       ?? '0', 10) },
    steps:        { value: parseInt(wrap.querySelector('#daz-steps')?.value        ?? '0', 10) },
    split_step:   { value: parseInt(wrap.querySelector('#daz-split-step')?.value   ?? '0', 10) },
    seed:         { value: parseInt(wrap.querySelector('#daz-seed')?.value         ?? '0', 10),
                    randomize: wrap.querySelector('#daz-seed-randomize')?.checked  ?? false },
    cfg_high:     { value: parseFloat(wrap.querySelector('#daz-cfg-high')?.value   ?? '0') },
    cfg_low:      { value: parseFloat(wrap.querySelector('#daz-cfg-low')?.value    ?? '0') },
    total_frames: { value: parseInt(wrap.querySelector('#daz-total-frames')?.value ?? '0', 10) },
    fps:          { value: parseFloat(wrap.querySelector('#daz-fps')?.value        ?? '0') },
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

// ── Registration ──────────────────────────────────────────────────────────────

app.registerExtension(buildWorkflowConfigExtension({
  extName:      'daz.workflowConfigWan22',
  nodeDataName: 'WorkflowConfigWan22',
  CLASS:        'Wan2.2',
  imageDivisor: 16,
  PANEL_H: 740, NODE_W: 460, NODE_H: 952,

  keys: {
    detail:          '_dazWan22Detail',
    editMode:        '_dazWan22EditMode',
    editOverlay:     '_dazWan22EditOverlay',
    wrap:            '_dazWan22Wrap',
    executedHandler: '_dazWan22ExecutedHandler',
    domWidget:       'daz_wan22_detail',
  },

  uidPrefix:       'w',
  folderNames:     ['diffusion_models', 'unet_gguf', 'vae', 'text_encoders', 'input', 'loras'],
  loraLabels:      ['Lora 1 Hi','Lora 1 Lo','Lora 2 Hi','Lora 2 Lo','Lora 3 Hi','Lora 3 Lo','Lora 4 Hi','Lora 4 Lo'],
  loraLabelWidth:  '62px',
  useModeLoraCount: 8,

  cfgInputIds:    ['#daz-cfg-high', '#daz-cfg-low'],
  dimsClearIds:   ['#daz-width','#daz-height','#daz-steps','#daz-split-step','#daz-seed',
                   '#daz-cfg-high','#daz-cfg-low','#daz-duration','#daz-total-frames','#daz-fps'],
  modelsClearIds: ['#daz-unet-high','#daz-unet-high-gguf','#daz-unet-low','#daz-unet-low-gguf',
                   '#daz-vae','#daz-clip','#daz-shift-high','#daz-shift-low'],
  unetGgufFields: [
    { select: '#daz-unet-high', checkbox: '#daz-unet-high-gguf' },
    { select: '#daz-unet-low',  checkbox: '#daz-unet-low-gguf' },
  ],
  // SIZE_CONFIGS in the Wan2.2 repository (wan/configs/__init__.py).
  nativeSizes: {
    model: 'WAN2.2',
    sizes: [[1280, 720], [720, 1280], [832, 480], [480, 832],
            [1280, 704], [704, 1280], [1024, 704], [704, 1024]],
  },
  defaultNegativePrompt: '色调艳丽，过曝，静态，细节模糊不清，字幕，风格，作品，画作，画面，静止，整体发灰，最差质量，低质量，JPEG压缩残留，丑陋的，残缺的，多余的手指，画得不好的手部，画得不好的脸部，畸形的，毁容的，形态畸形的肢体，手指融合，静止不动的画面，杂乱的背景，三条腿，背景人很多，倒着走',
  defaultMasterPrompt:   '',
  defaultTrailPrompt:
    '[QUALITY] ultra realistic, high detail, sharp focus, 8k resolution, shot on 50mm lens, cinematic composition, high dynamic range,\n' +
    '[PEOPLE/OUTFIT] natural skin texture, visible skin pores, subsurface scattering on skin, realistic fabric texture, fabric physics, cloth wrinkles and folds responding to movement, micro-expressions,\n' +
    '[PHYSICS] realistic physics, natural momentum, weight and inertia, accurate collision dynamics, natural deceleration, gravity-accurate motion,\n' +
    '[WATER] realistic water simulation, natural water flow, dynamic ripples, light refraction through water, water droplets, splash dynamics, caustics, foam and spray detail,\n' +
    '[DEBRIS] fine-grain concrete debris, realistic debris field, particle simulation, dust and debris dynamics, falling fragments, impact dust burst, granular debris,\n' +
    '[CLOUDS/AIR]cascading, volumetric lighting, volumetric dust clouds, atmospheric haze, light shafts, god rays, mist and steam atmosphere, depth fog',

  renderDetailHtml,
  updateOutputLabels,
  buildModelsHtml,
  buildDimsHtml,
  buildPayload,
}))
