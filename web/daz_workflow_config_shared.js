import { app } from '../../scripts/app.js'
import { api } from '../../scripts/api.js'

// ── Factory ───────────────────────────────────────────────────────────────────
// cfg fields:
//   extName, nodeDataName, CLASS
//   PANEL_H, NODE_W, NODE_H
//   keys: { detail, editMode, editOverlay, wrap, executedHandler, domWidget }
//   uidPrefix, folderNames, loraLabels, loraLabelWidth, useModeLoraCount
//   dimsClearIds, modelsClearIds
//   unetGgufFields: [{ select, checkbox }] — pairs whose select should swap
//     between the 'diffusion_models' and 'unet_gguf' folder listings
//   hideType, hideAudioPath, hideLorasBox, hideExtendedMedia, hideStateFilter
//   imageDivisor: a loaded image whose width or height this does not divide is
//     flagged in yellow on its slot button and its preview, and offered a
//     "force div by" box that cuts it down to fit. Omit for no check
//   durationModel: { toFrames(secs, fps), toSeconds(frames, fps) } — how the
//     Duration (s) field maps to Total frames and back. Omit for the usual
//     "duration * fps plus the first frame"
//   renderDetailHtml(data, h, extra), updateOutputLabels(node, data, h),
//   buildModelsHtml(folderMap, data, h), buildDimsHtml(data, h),
//   buildPayload(wrap)

export function buildWorkflowConfigExtension(cfg) {
  return {
    name: cfg.extName,

    async beforeRegisterNodeDef(nodeType, nodeData) {
      if (nodeData.name !== cfg.nodeDataName) return

      const {
        CLASS, PANEL_H, NODE_W, NODE_H,
        keys, uidPrefix, folderNames,
        loraLabels, loraLabelWidth, useModeLoraCount,
        dimsClearIds, modelsClearIds,
        unetGgufFields = [],
        hideType      = false,
        hideAudioPath = false,
        hideLorasBox  = false,
        hideExtendedMedia = false,
        hideStateFilter   = false,
        imageDivisor      = 0,
        renderDetailHtml:   renderDetailHtmlFn,
        updateOutputLabels: updateOutputLabelsFn,
        buildModelsHtml:    buildModelsHtmlFn,
        buildDimsHtml:      buildDimsHtmlFn,
        buildPayload:       buildPayloadFn,
      } = cfg

      // ── Initial data load ─────────────────────────────────────────────────

      let _configFiles = []
      try {
        const r = await api.fetchApi(`/daz/config-files?class=${encodeURIComponent(CLASS)}`)
        if (r.ok) _configFiles = await r.json()
      } catch (e) {
        console.warn(`[DAZ TOOLS] ${cfg.nodeDataName}: could not load config files`, e)
      }

      let _initialConfigs = []
      try {
        const firstFile = _configFiles[0]?.file ?? null
        const url = firstFile
          ? `/daz/workflow-configs-with-type?class=${encodeURIComponent(CLASS)}&file=${encodeURIComponent(firstFile)}`
          : `/daz/workflow-configs-with-type?class=${encodeURIComponent(CLASS)}`
        const resp = await api.fetchApi(url)
        if (resp.ok) _initialConfigs = await resp.json()
      } catch (e) {
        console.warn(`[DAZ TOOLS] ${cfg.nodeDataName}: could not load configs`, e)
      }

      const folderFiles = {}
      async function getFolderFiles(folder) {
        if (folderFiles[folder]) return folderFiles[folder]
        try {
          const r = await api.fetchApi(`/daz/folder-files?folder=${encodeURIComponent(folder)}`)
          folderFiles[folder] = r.ok ? await r.json() : []
        } catch {
          folderFiles[folder] = []
        }
        return folderFiles[folder]
      }

      // ── Per-node config file helpers ──────────────────────────────────────

      function fileLabel(f) {
        return `(${f.file.replace(/\.json$/, '')}) ${f.name}`
      }
      function labelToFile(label) {
        if (!label || label === '(default)') return null
        const m = label.match(/^\(([^)]+)\)/)
        return m ? m[1] + '.json' : label
      }
      function fileLabelName(label) {
        return (label || '').replace(/^\([^)]*\)\s*/, '')
      }

      function currentFile(node) { return node._dazConfigFile || null }

      function configsUrl(node, base) {
        const f = currentFile(node)
        return f ? `${base}&file=${encodeURIComponent(f)}` : base
      }

      function rawVersion(display) {
        if (!display) return display
        const s = String(display)
        // Cut at " - label" or at the " (state)" suffix of an unlabelled take
        const cut = s.search(/ - | \(/)
        return cut !== -1 ? s.substring(0, cut) : s
      }

      async function reloadNodeConfigs(node) {
        const url = configsUrl(node,
          `/daz/workflow-configs-with-type?class=${encodeURIComponent(CLASS)}`)
        try {
          const r = await api.fetchApi(url)
          if (r.ok) node._dazAllConfigs = await r.json()
        } catch (e) {
          console.warn(`[DAZ TOOLS] ${cfg.nodeDataName}: could not reload configs`, e)
        }
      }

      // The take state filter's choices and the state each one keeps; a take
      // with an empty or missing state is a draft.
      const STATE_FILTERS = { 'All Takes': null, 'Draft Takes': 'draft',
                              'Candidate Takes': 'candidate', 'Final Takes': 'final' }
      const STATE_FILTER_NAMES = Object.keys(STATE_FILTERS)
      const takeState = v => v.state || 'draft'

      function setStateFilter(node, value) {
        node._dazStateFilter = value
        if (node._dazStateFilterWidget) node._dazStateFilterWidget.value = value
      }

      async function reloadVersionWidget(node, configLabel, selectVersion = null) {
        const vw = node._dazVersionWidget
        if (!vw) return
        if (!configLabel || configLabel === '(no configs)') {
          vw.options.values = ['1']
          vw.value = '1'
          node._dazCurrentVersion = '1'
          return
        }
        const gen = (node._dazVersionReloadGen = (node._dazVersionReloadGen || 0) + 1)
        try {
          const url = configsUrl(node,
            `/daz/workflow-config-versions?class=${encodeURIComponent(CLASS)}&label=${encodeURIComponent(configLabel)}`)
          const r = await api.fetchApi(url)
          if (!r.ok) return
          const versions = await r.json()
          if (gen !== node._dazVersionReloadGen) return
          if (versions.error) return
          node._dazVersionData = versions
          const typeFilter  = node._dazTypeFilter  || 'All'
          const groupFilter = node._dazGroupFilter || 'All'
          let visible = versions
          if (typeFilter  !== 'All') visible = visible.filter(v => v.type === 'all' || (v.type  || '') === typeFilter)
          if (groupFilter !== 'All') visible = visible.filter(v => (v.group || '') === groupFilter)
          if (!visible.length) visible = versions
          const selectRaw   = selectVersion != null ? rawVersion(String(selectVersion)) : null
          // A take asked for by version (just saved, created or restored) stays
          // reachable: the state filter switches to that take's state.
          const wanted = selectRaw ? visible.find(v => String(v.version) === selectRaw) : null
          const want   = () => STATE_FILTERS[node._dazStateFilter || 'All Takes']
          if (wanted && want() && takeState(wanted) !== want())
            setStateFilter(node, STATE_FILTER_NAMES.find(n => STATE_FILTERS[n] === takeState(wanted)))
          if (want()) {
            const byState = visible.filter(v => takeState(v) === want())
            if (byState.length) visible = byState
          }
          // Under "All Takes", candidate and final takes show their state at the end.
          const suffix = v => !hideStateFilter && !want() && takeState(v) !== 'draft' ? ` (${takeState(v)})` : ''
          const makeDisplay = v => (v.label ? `${v.version} - ${v.label}` : String(v.version)) + suffix(v)
          const vList = visible.map(makeDisplay).filter(Boolean)
          vw.options.values = vList.length ? vList : ['1']
          const selectDisplay = selectRaw ? vList.find(d => rawVersion(d) === selectRaw) : null
          // Keep the current take, re-reading its display so the state suffix
          // follows the filter.
          const currentRaw = rawVersion(String(vw.value || ''))
          vw.value = selectDisplay ?? vList.find(d => rawVersion(d) === currentRaw)
                     ?? vList[vList.length - 1] ?? '1'
          node._dazCurrentVersion = rawVersion(vw.value)
        } catch (e) {
          console.warn(`[DAZ TOOLS] ${cfg.nodeDataName}: could not reload versions`, e)
        }
      }

      // ── Shared helpers ────────────────────────────────────────────────────

      function filteredLabels(configs, typeFilter, groupFilter) {
        let filtered = configs
        if (typeFilter && typeFilter !== 'All')
          filtered = filtered.filter(c => {
            const types = c.types ?? [c.type]
            return types.includes(typeFilter) || types.includes('all')
          })
        if (groupFilter && groupFilter !== 'All')
          filtered = filtered.filter(c => (c.groups ?? [c.group]).includes(groupFilter))
        return filtered.map(c => c.label)
      }

      function updateGroupFilterWidget(node) {
        if (!node._dazGroupFilterWidget) return
        const configs    = node._dazAllConfigs || []
        const typeFilter = node._dazTypeFilter || 'All'
        const base = typeFilter === 'All' ? configs
          : configs.filter(c => { const types = c.types ?? [c.type]; return types.includes(typeFilter) || types.includes('all') })
        const groups = ['All', ...Array.from(new Set(
          base.flatMap(c => c.groups ?? [c.group]).filter(Boolean)
        )).sort()]
        node._dazGroupFilterWidget.options.values = groups
        if (!groups.includes(node._dazGroupFilter)) {
          node._dazGroupFilter = 'All'
          node._dazGroupFilterWidget.value = 'All'
        }
      }

      function syncWidget(node) {
        const configs = node._dazAllConfigs || []
        const labels  = filteredLabels(configs, node._dazTypeFilter || 'All', node._dazGroupFilter || 'All')
        const w = node.widgets?.find(w => w.name === 'scene')
        if (!w) return
        w.options.values = labels.length ? labels : ['(no configs)']
        if (!labels.includes(w.value)) w.value = labels[0] ?? '(no configs)'
      }

      function esc(s) {
        return String(s)
          .replace(/&/g, '&amp;').replace(/</g, '&lt;')
          .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
      }

      // Typed-object accessors
      function fName(val)  { return (val && typeof val === 'object') ? (val.name  ?? '') : (val ?? '') }
      function fValue(val) { return (val && typeof val === 'object') ? (val.value ?? 0)  : (val ?? 0)  }
      function fText(val)  { return (val && typeof val === 'object') ? (val.text  ?? '') : (val ?? '') }
      function fPath(val)  { return (val && typeof val === 'object') ? (val.path  ?? '') : (val ?? '') }
      function fFile(val)  { return (val && typeof val === 'object') ? (val.file  ?? '') : (val ?? '') }

      // Mirrors _safe_name_part / resolve_filename in workflow_config_base.py —
      // keep the two in step.
      const WIN_RESERVED_NAMES = new Set(['CON', 'PRN', 'AUX', 'NUL',
        ...Array.from({ length: 9 }, (_, i) => `COM${i + 1}`),
        ...Array.from({ length: 9 }, (_, i) => `LPT${i + 1}`)])
      function safeNamePart(text) {
        return String(text ?? '').normalize('NFKD').replace(/[^\x00-\x7f]/g, '')
          .replace(/[^A-Za-z0-9-]+/g, '_').replace(/_*-[-_]*/g, '-').replace(/^[_-]+|[_-]+$/g, '')
      }
      function takeFileName(file, version, label) {
        let name = [safeNamePart(version), safeNamePart(label)].filter(Boolean).join('_')
        name = name.slice(0, 100).replace(/[_-]+$/, '')
        if (!name) return file
        const cut = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'))
        return file.slice(0, cut + 1) + name
      }
      function cleanPath(path) {
        path = String(path ?? '').replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')
        const parts = []
        for (let seg of path.split('/')) {
          seg = seg.replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '')
          if (seg === '' || seg === '.' || seg === '..') continue
          if (WIN_RESERVED_NAMES.has(seg.split('.')[0].toUpperCase())) seg = `_${seg}`
          parts.push(seg)
        }
        return parts.join('/') + (parts.length && path.endsWith('/') ? '/' : '')
      }
      function fType(val)       { return (val && typeof val === 'object') ? (val.type      || 'smart') : 'smart'  }
      function fPosition(val)   {
        return (val && typeof val === 'object' && (val.position === 'before' || val.position === 'after'))
          ? val.position : 'before'
      }
      // Resolves defaultMasterPrompt/defaultTrailPrompt against the current
      // workflow type — same convention as resolveTypedDefault() in
      // daz_prompt_editor.js: a plain string is used as-is, an object is keyed
      // by workflowType ('I2V'/'T2V'/'MULTI') with 'default' as the fallback.
      function resolveTypedDefault(def, workflowType) {
        if (def && typeof def === 'object') return def[workflowType] ?? def.default ?? ''
        return def || ''
      }

      // Master/Qualifiers/Negative defaults can vary by workflow type — keep
      // their Default buttons' disabled state in sync with #daz-type. Shared
      // (not nested in enterEditForm) so every path that can change #daz-type
      // on an open panel — the Type dropdown itself, the Name-box clear
      // button, and Apply Preset — can call it after mutating the value.
      function updateDefaultButtonsState(panel) {
        const workflowType = panel.querySelector('#daz-type')?.value || ''
        const setBtn = (id, disabled) => {
          const btn = panel.querySelector(id)
          if (!btn) return
          btn.disabled      = disabled
          btn.style.opacity = disabled ? '0.4' : '1'
          btn.style.cursor  = disabled ? 'default' : 'pointer'
        }
        setBtn('#daz-master-default',   !resolveTypedDefault(cfg.defaultMasterPrompt, workflowType))
        setBtn('#daz-trail-default',    !resolveTypedDefault(cfg.defaultTrailPrompt,  workflowType))
        setBtn('#daz-negative-default', !cfg.defaultNegativePrompt)
      }

      function fRandomize(val)  { return (val && typeof val === 'object') ? (val.randomize === true)   : false    }
      function fFlagLabel(val, def = '') { return (val && typeof val === 'object') ? (val.label ?? def) : def     }
      function fFlagValue(val)           { return (val && typeof val === 'object') ? (val.value === true) : false }
      function fCustomValue(val)         { return (val && typeof val === 'object') ? (val.value ?? '')   : ''    }
      function fNote(val)                { return (val && typeof val === 'object') ? (val.value ?? '')    : ''    }

      function loraEnabled(val) {
        if (val && typeof val === 'object') return val.enabled !== false
        return true
      }

      function rowNote(text) {
        if (!text) return `<tr>
          <td style="color:#999;padding:3px 10px;white-space:nowrap;vertical-align:top">Note</td>
          <td colspan="3" style="padding:3px 10px"><span style="color:#555">—</span></td>
        </tr>`
        const lines   = text.split('\n')
        const display = lines.length > 4 ? lines.slice(0, 4).join('\n') + '…' : text.trimEnd()
        return `<tr>
          <td style="color:#999;padding:3px 10px;white-space:nowrap;vertical-align:top">Note</td>
          <td colspan="3" style="padding:3px 10px">
            <span style="color:#ddd;white-space:pre-wrap;word-break:break-word">${esc(display)}</span>
          </td>
        </tr>`
      }

      function row(label, value) {
        const v = value !== undefined && value !== '' && value !== 0
          ? `<span style="color:#ddd">${esc(value)}</span>`
          : `<span style="color:#555">—</span>`
        return `<tr>
          <td style="color:#999;padding:3px 10px;white-space:nowrap;vertical-align:top">${label}</td>
          <td colspan="3" style="color:#ddd;padding:3px 10px;word-break:break-all">${v}</td>
        </tr>`
      }

      function trunc(s, n = 60) {
        if (!s) return ''
        return s.length > n ? s.substring(0, n) + '…' : s
      }

      function rowPair(l1, v1, l2, v2) {
        function val(v) {
          return v !== undefined && v !== '' && v !== 0
            ? `<span style="color:#ddd">${esc(v)}</span>`
            : `<span style="color:#555">—</span>`
        }
        const tdL = 'style="color:#999;padding:3px 10px;white-space:nowrap;vertical-align:top"'
        const tdV = 'style="color:#ddd;padding:3px 10px;width:30%"'
        return `<tr>
          <td ${tdL}>${l1}</td><td ${tdV}>${val(v1)}</td>
          <td ${tdL}>${l2}</td><td ${tdV}>${val(v2)}</td>
        </tr>`
      }

      function disp(s, maxLen) {
        if (s === undefined || s === null || s === '') return s
        const d = String(s).replace(/\.(safetensors|ckpt|pt|pth|bin)$/i, '')
        return maxLen && d.length > maxLen ? d.substring(0, maxLen - 1) + '…' : d
      }

      function rowDiv() {
        return `<tr><td colspan="4" style="padding:0"><div style="border-top:1px solid #555;margin:2px 8px"></div></td></tr>`
      }

      function rowPairLora(l1, lora1, l2, lora2, id1, id2) {
        function cell(lora, id) {
          const enabled = loraEnabled(lora)
          const name    = fName(lora)
          const d       = name ? disp(name, 16) : ''
          const chk     = `<input type="checkbox"${enabled ? ' checked' : ''}${id ? ` id="${id}"` : ''}
                            style="margin:0 4px 0 0;vertical-align:middle;cursor:pointer;flex-shrink:0">`
          const txt     = d
            ? `<span style="color:${enabled ? '#ddd' : '#666'}">${esc(d)}</span>`
            : `<span style="color:#555">—</span>`
          return `<div style="display:flex;align-items:center">${chk}${txt}</div>`
        }
        const tdL = 'style="color:#999;padding:3px 10px;white-space:nowrap;vertical-align:middle"'
        const tdV = 'style="padding:3px 10px;width:30%"'
        return `<tr>
          <td ${tdL}>${l1}</td><td ${tdV}>${cell(lora1, id1)}</td>
          <td ${tdL}>${l2}</td><td ${tdV}>${cell(lora2, id2)}</td>
        </tr>`
      }

      // Style constants and component helpers (used in enterEditForm and per-class fns)
      const fs  = 'width:100%;background:#111;color:#ddd;border:1px solid #555;border-radius:4px;' +
                  'font-size:11px;font-family:monospace;padding:2px 5px;box-sizing:border-box'
      const ns  = 'background:#111;color:#ddd;border:1px solid #555;border-radius:4px;' +
                  'font-size:11px;font-family:monospace;padding:2px 5px'
      const tas = 'width:100%;background:#111;color:#ddd;border:1px solid #555;border-radius:4px;' +
                  'font-size:11px;font-family:monospace;padding:4px 5px;box-sizing:border-box;resize:vertical'
      const lbl = 'color:#888;font-size:10px;display:block;margin-bottom:2px'
      const rw  = 'margin-bottom:5px'
      const cb  = 'font-family:monospace;font-size:10px;padding:1px 7px;background:#111;color:#666;' +
                  'border:1px solid #444;border-radius:3px;cursor:pointer'

      // ── Extended media ────────────────────────────────────────────────────
      // The editor shows one numbered slot list per kind. Slot 1 of Images and
      // of Audio is the take's own image_path / audio_path — it lives at the
      // root of the set, not in the arrays — so those two keep the element ids
      // and handlers they have always had and the rest of the panel goes on
      // reading them. Every other slot is an extended_media row, numbered from
      // 1 there: EM_ROOT is the offset, so order = slot - EM_ROOT[kind].
      const EM_SLOTS    = { images: 8, videos: 2, audios: 3 }
      const EM_ROOT     = { images: 1, videos: 0, audios: 1 }
      const EM_PATH_KEY = { images: 'image_path', videos: 'video_path', audios: 'audio_path' }
      const EM_KINDS    = ['images', 'videos', 'audios']

      // What each picker offers out of the input folder. Narrowing only — drop
      // a table and that picker is back to listing everything.
      const EM_EXT = {
        images: ['.png', '.jpg', '.jpeg', '.jfif', '.webp', '.avif', '.bmp', '.gif',
                 '.tif', '.tiff', '.tga', '.exr', '.hdr', '.ico', '.ppm', '.pgm', '.psd'],
        videos: ['.mp4', '.m4v', '.mov', '.mkv', '.webm', '.avi', '.wmv', '.flv', '.ogv',
                 '.mpg', '.mpeg', '.m2v', '.ts', '.mts', '.m2ts', '.3gp', '.gif'],
        audios: ['.wav', '.mp3', '.flac', '.m4a', '.aac', '.ogg', '.oga', '.opus',
                 '.aiff', '.aif', '.aifc', '.wma', '.alac', '.ac3', '.mka'],
      }

      // The current value is always listed even when its extension is not, so a
      // take never silently loses the file it points at just because the filter
      // does not know that extension.
      function emFilter(kind, files, cur) {
        const exts = EM_EXT[kind]
        if (!exts) return files
        return files.filter(f => f === cur || exts.some(e => f.toLowerCase().endsWith(e)))
      }

      function selOptMedia(kind, files, cur) {
        const none = kind === 'videos' ? '\u2014 no video \u2014'
                   : kind === 'audios' ? '\u2014 no audio \u2014'
                   : '\u2014 no image \u2014'
        return `<option value="">${none}</option>` +
          emFilter(kind, files, cur).map(f =>
            `<option value="${esc(f)}"${f === cur ? ' selected' : ''}>${esc(f)}</option>`).join('')
      }

      // Styles for the pane tabs and the slot buttons. The active one is set by
      // the wiring rather than baked into the markup, so both live here.
      const emTabOn   = 'font-family:monospace;font-size:11px;padding:2px 12px;border-radius:3px;' +
                        'cursor:pointer;border:1px solid #666;background:#555;color:#eee'
      const emTabOff  = 'font-family:monospace;font-size:11px;padding:2px 12px;border-radius:3px;' +
                        'cursor:pointer;border:1px solid #555;background:transparent;color:#aaa'
      // A slot button says two things at once. The border and background say
      // whether it is the slot on screen; the number's colour says whether the
      // slot holds anything, and an empty one is the legend's grey either way —
      // so a glance along the row says what is filled without clicking through.
      const emSlotBase = 'font-family:monospace;font-size:10px;padding:1px 7px;border-radius:3px;'
      const emSlotOn   = emSlotBase + 'cursor:pointer;border:1px solid #2a8050;background:#1a5c35;'
      const emSlotOff  = emSlotBase + 'cursor:pointer;border:1px solid #444;background:transparent;'
      function emSlotStyle(selected, has, warn = false) {
        return (selected ? emSlotOn : emSlotOff) +
               (!has ? 'color:#888' : warn ? 'color:#d8b13a' : selected ? 'color:#cde' : 'color:#8a8')
      }
      // The audio slots are all on screen at once, so their number is a label
      // and not a button — whether the slot is filled is all it has left to say.
      function emChipStyle(has) {
        return emSlotBase + 'cursor:default;border:1px solid #444;background:transparent;' +
               (has ? 'color:#cde' : 'color:#888')
      }
      const emSel     = 'flex:1;background:#111;color:#ddd;border:1px solid #555;border-radius:4px;' +
                        'font-size:11px;font-family:monospace;padding:1px 3px;min-width:0'
      const emUpload  = 'font-family:monospace;font-size:11px;padding:2px 6px;background:#111;color:#ccc;' +
                        'border:1px solid #555;border-radius:3px;cursor:pointer;white-space:nowrap;flex-shrink:0'
      // The name box on a preview and on an audio line. Ten characters or so:
      // it is a label to tell slots apart by, not somewhere to write prose.
      const emNameS   = 'background:#111;color:#ddd;border:1px solid #555;border-radius:3px;' +
                        'font-size:11px;font-family:monospace;padding:1px 3px'
      // The reading in a preview's corner: the rate, the length, the size. The
      // frame under it can be any colour, so it carries its own dark ground
      // rather than relying on the empty box behind it.
      const emReadS   = 'color:#aaa;font-size:11px;font-family:monospace;' +
                        'background:rgba(0,0,0,0.55);padding:0 4px;border-radius:3px'
      const emBoxS    = 'position:relative;width:100%;height:170px;background:#2a2a2a;' +
                        'border:1px solid #444;border-radius:3px;overflow:hidden'
      // Every pane holds the height of the tallest, so switching tabs does not
      // resize the panel under the pointer. Video is the tall one: it carries
      // the frame range under its preview.
      const emPaneS   = 'min-height:221px'
      const emHandleS = 'position:absolute;top:2px;width:9px;height:13px;margin-left:-4.5px;' +
                        'background:#cfe3d6;border:1px solid #2a8050;border-radius:2px;cursor:ew-resize'
      // Nothing in the range row may be selected or dragged as content — not
      // the track and not the label beside it. A press that starts a selection
      // drag never delivers its pointerup, and the handle it left behind is
      // stuck to a no-drop cursor until a click somewhere else clears it.
      const emRangeS  = 'display:flex;gap:8px;align-items:center;margin-top:7px;' +
                        'user-select:none;-webkit-user-select:none'
      const emTrackS  = 'position:relative;flex:1;min-width:0;height:17px;' +
                        'cursor:pointer;touch-action:none'
      const emRailS   = 'position:absolute;top:7px;height:3px;border-radius:2px'
      const emLayer   = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center'
      // Sits above the preview layers, and marked so the video pane's
      // click-to-play knows a click here is not a click on the video.
      const emCtlS    = 'position:absolute;z-index:2'
      // Sits under the slot's own size, in the same yellow the panel warns in,
      // to read as the size the file is on its way to rather than the one it is.
      // Hidden until there is a resize to report.
      const emResizeS = 'color:#d8b13a;display:none'

      function box(title, html) {
        return `<fieldset style="border:1px solid #444;border-radius:4px;padding:7px 8px;margin:0;min-width:0;box-sizing:border-box;overflow:hidden">
          <legend style="color:#888;font-size:11px;padding:0 5px;font-family:monospace">${title}</legend>
          ${html}
        </fieldset>`
      }

      function selOpt(files, cur) {
        return `<option value="">— none —</option>` +
          files.map(f => `<option value="${esc(f)}"${f === cur ? ' selected' : ''}>${esc(f)}</option>`).join('')
      }

      function selOptImg(files, cur)   { return selOptMedia('images', files, cur) }
      function selOptAudio(files, cur) { return selOptMedia('audios', files, cur) }

      function isGgufFilename(name) { return /\.gguf$/i.test(name || '') }

      function unetRow(label, selectId, checkboxId, files, curName) {
        const curGguf = isGgufFilename(curName)
        return `<div style="${rw}">
          <div style="display:flex;justify-content:space-between;align-items:baseline">
            <label style="${lbl};margin-bottom:2px">${label}</label>
            <span style="color:#888;font-size:10px">gguf</span>
          </div>
          <div style="display:flex;align-items:center;gap:6px">
            <select id="${selectId}" style="flex:1;min-width:0;${fs}">${selOpt(files, curName)}</select>
            <input type="checkbox" id="${checkboxId}"${curGguf ? ' checked' : ''} disabled
              style="width:13px;height:13px;cursor:not-allowed;accent-color:#54af7b;flex-shrink:0">
          </div>
        </div>`
      }

      // Quick-set button looks. The selected one tracks the duration field, so
      // typing 10 lights the "10" button and typing 10.5 puts them all out.
      // The height matches the seconds input so the two sit on the same line.
      const durBtn    = 'font-family:monospace;font-size:10px;padding:0;width:26px;height:20px;' +
                        'box-sizing:border-box;border-radius:3px;cursor:pointer;flex-shrink:0;'
      const durBtnOff = `${durBtn}background:#111;color:#bbb;border:1px solid #444`
      const durBtnOn  = `${durBtn}background:#2d5c43;color:#e8f5ee;border:1px solid #54af7b`

      // How a class converts between the Duration (s) field and its frame
      // count. Most of them render duration * fps frames plus the first one and
      // use the pair below; a class whose frame count has to land on a fixed
      // grid supplies its own through cfg.durationModel. Both directions take
      // (value, fps) with fps already checked to be a positive number, and both
      // must return a number — toSeconds especially, since the panel seeds the
      // duration field from it on every open.
      const DEFAULT_DURATION_MODEL = {
        toFrames: (secs, fps) => Math.round(secs * fps) + 1,

        // frames -> seconds, capped at two decimals. A whole-second clip does
        // not always divide back cleanly: the first frame comes back as a
        // spurious xx.0y, and a fractional fps loses a part-frame to rounding —
        // 5s at 23.976 returns 5.01, 20s at 29.97 returns 19.99. All of it sits
        // within a tenth of a whole second, so a fraction that small snaps to
        // the whole second either side of it; anything a tenth or further in is
        // a duration the user chose and is left alone. Counted in hundredths to
        // keep the comparison off binary floats.
        toSeconds: (frames, fps) => {
          const hundredths = Math.round((frames / fps) * 100)
          const frac       = hundredths % 100
          if (frac < 10) return Math.floor(hundredths / 100)
          if (frac > 90) return Math.floor(hundredths / 100) + 1
          return hundredths / 100
        },
      }
      const durationModel = cfg.durationModel ?? DEFAULT_DURATION_MODEL

      // Duration row for the Dimensions box — a seconds field plus quick-set
      // buttons. Duration is a UI-only convenience: it is never saved. It is
      // seeded from the panel's frames/fps and it drives #daz-total-frames
      // through the handlers wired in wireDurationSync().
      function durationRow(presets) {
        return `<div style="display:flex;align-items:flex-end;gap:4px;margin-bottom:4px">
          <div style="flex-shrink:0"><label style="${lbl}">Duration (s)</label>
            <input id="daz-duration" type="number" step="0.01" min="0" value=""
              style="width:62px;height:20px;box-sizing:border-box;${ns}"></div>
          <div style="display:flex;gap:3px">
            ${presets.map(p => `<button type="button" class="daz-duration-preset" data-seconds="${p}"
              style="${durBtnOff}">${p}</button>`).join('')}
          </div>
          <div id="daz-duration-err"
            style="flex:1;min-width:0;color:#e06c6c;font-size:10px;line-height:20px;
                   white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></div>
        </div>`
      }

      // Width and Height for the Dimensions box, shared by every class. The two
      // boxes are only as wide as a four-digit size needs, which leaves the rest
      // of the row for the Sizing button, the divisor toggles and the warning.
      // withDivisor is passed by the classes that have a dimensions block, which
      // is where the divisor lives; the Image class has none and gets the row it
      // always had. It cannot be read off the data — a new take arrives as {}.
      function sizeRow(data, withDivisor) {
        const num = `width:62px;height:20px;box-sizing:border-box;${ns}`
        return `<div style="display:flex;align-items:flex-end;gap:6px;margin-bottom:4px">
          <div style="flex-shrink:0"><label style="${lbl}">Width</label>
            <input id="daz-width" type="number" value="${fValue(data.width) || 0}" style="${num}"></div>
          <div style="flex-shrink:0"><label style="${lbl}">Height</label>
            <input id="daz-height" type="number" value="${fValue(data.height) || 0}" style="${num}"></div>
          <button type="button" id="daz-sizing-btn" style="${cb};height:20px">sizing</button>
          ${withDivisor ? divRow(fDimensions(data.dimensions).div) : ''}
          <span id="daz-size-warn" style="color:#d8b13a;font-size:10px;line-height:20px;
                white-space:nowrap;display:none">! not /32</span>
        </div>`
      }

      // One divisor toggle. The sizing dialog's own divisor row is the model for
      // the colours; these are a size smaller, to fit what is left of the row.
      const divBtnS = on => `font-family:monospace;font-size:9px;line-height:1;
        padding:4px 4px;border-radius:3px;cursor:pointer;
        border:1px solid ${on ? '#54af7b' : '#444'};
        background:${on ? '#1e3527' : '#111'};color:${on ? '#cde' : '#888'}`

      // The divisor a calculated size is rounded down to. Toggles rather than a
      // picker: clicking the lit one turns it off, which is the only way to reach
      // 0, so there is no button for 0. The container carries the current value,
      // which is what the payload reads and what re-renders the lit state.
      function divRow(sel) {
        return `<span id="daz-dim-divs" data-div="${sel}"
          title="Round a calculated size down to a multiple of this. Click the lit one to turn it off"
          style="display:flex;gap:2px;flex-shrink:0;height:20px;align-items:center">${
          DIM_DIV_BUTTONS.map(d => `<button type="button" class="daz-dim-div" data-div="${d}"
            style="${divBtnS(d === sel)}">${d}</button>`).join('')}</span>`
      }

      // ── Sizing dialog ─────────────────────────────────────────────────────
      // Curated width x height pairs, six per aspect ratio per divisor. This is
      // a fixed table rather than something computed: rounding an aspect ratio to
      // a divisor has several defensible answers, and these are the chosen ones.
      // Ordered the way the dialog lays the panels out, three to a row.
      const SIZING_RATIOS = [
        ['1:1',   1,  1],
        ['16:9', 16,  9],
        ['9:16',  9, 16],
        ['3:2',   3,  2],
        ['2:3',   2,  3],
        ['4:3',   4,  3],
        ['3:4',   3,  4],
      ]
      const SIZING_DIVISORS  = [8, 16, 32, 64]
      const SIZING_DEF_RATIO = '9:16'
      const SIZING_DEF_DIV   = 32

      const SIZING_TABLE = {
        '1:1': {
           8: [[576, 576], [624, 624], [768, 768], [832, 832], [960, 960], [1280, 1280]],
          16: [[576, 576], [624, 624], [768, 768], [832, 832], [960, 960], [1280, 1280]],
          32: [[576, 576], [608, 608], [768, 768], [832, 832], [960, 960], [1280, 1280]],
          64: [[576, 576], [640, 640], [768, 768], [832, 832], [960, 960], [1280, 1280]],
        },
        '16:9': {
           8: [[608, 352], [704, 400], [832, 480], [960, 544], [1024, 576], [1280, 720]],
          16: [[608, 352], [704, 400], [832, 480], [960, 544], [1024, 576], [1280, 720]],
          32: [[608, 352], [704, 384], [832, 480], [960, 544], [1024, 576], [1280, 704]],
          64: [[640, 384], [704, 384], [832, 512], [960, 512], [1024, 576], [1280, 704]],
        },
        '9:16': {
           8: [[352, 608], [400, 704], [480, 832], [544, 960], [576, 1024], [720, 1280]],
          16: [[352, 608], [400, 704], [480, 832], [544, 960], [576, 1024], [720, 1280]],
          32: [[352, 608], [384, 704], [480, 832], [544, 960], [576, 1024], [704, 1280]],
          64: [[384, 640], [384, 704], [512, 832], [512, 960], [576, 1024], [704, 1280]],
        },
        '3:2': {
           8: [[576, 384], [768, 512], [960, 640], [1152, 768], [1248, 832], [1536, 1024]],
          16: [[576, 384], [768, 512], [960, 640], [1152, 768], [1248, 832], [1536, 1024]],
          32: [[576, 384], [768, 512], [960, 640], [1152, 768], [1248, 832], [1536, 1024]],
          64: [[576, 384], [768, 512], [960, 640], [1152, 768], [1344, 896], [1536, 1024]],
        },
        '2:3': {
           8: [[384, 576], [512, 768], [640, 960], [768, 1152], [832, 1248], [1024, 1536]],
          16: [[384, 576], [512, 768], [640, 960], [768, 1152], [832, 1248], [1024, 1536]],
          32: [[384, 576], [512, 768], [640, 960], [768, 1152], [832, 1248], [1024, 1536]],
          64: [[384, 576], [512, 768], [640, 960], [768, 1152], [896, 1344], [1024, 1536]],
        },
        // The /64 second entry differs from the source list, which repeated the
        // first entry there and so offered only four distinct sizes.
        '4:3': {
           8: [[512, 384], [608, 456], [800, 600], [896, 672], [1024, 768], [1216, 912]],
          16: [[512, 384], [576, 432], [768, 576], [896, 672], [1024, 768], [1216, 912]],
          32: [[512, 384], [608, 448], [768, 576], [896, 672], [1024, 768], [1216, 896]],
          64: [[512, 384], [704, 512], [768, 576], [896, 704], [1024, 768], [1280, 960]],
        },
        // The same correction as 4:3, mirrored.
        '3:4': {
           8: [[384, 512], [456, 608], [600, 800], [672, 896], [768, 1024], [912, 1216]],
          16: [[384, 512], [432, 576], [576, 768], [672, 896], [768, 1024], [912, 1216]],
          32: [[384, 512], [448, 608], [576, 768], [672, 896], [768, 1024], [896, 1216]],
          64: [[384, 512], [512, 704], [576, 768], [704, 896], [768, 1024], [960, 1280]],
        },
      }

      // The sizes a class's model publishes as native, as "WxH" keys. The dialog
      // sets those in bold green; a class that supplies no cfg.nativeSizes gets none.
      const SIZING_NATIVE = new Set(
        (cfg.nativeSizes?.sizes ?? []).map(([w, h]) => `${w}x${h}`))

      // Which ratio / divisor / set a width x height came from, or null. The
      // default divisor is tried first because several sets repeat across
      // divisors, and 32 is the one the dialog would otherwise open on.
      function sizingLookup(w, h) {
        if (!(w > 0 && h > 0)) return null
        const divs = [SIZING_DEF_DIV, ...SIZING_DIVISORS.filter(d => d !== SIZING_DEF_DIV)]
        for (const [key] of SIZING_RATIOS) {
          for (const d of divs) {
            const idx = SIZING_TABLE[key][d].findIndex(([pw, ph]) => pw === w && ph === h)
            if (idx >= 0) return { ratio: key, div: d, idx }
          }
        }
        return null
      }

      // A filled rectangle in the ratio's own proportions, fitted into a fixed
      // box so the panels stay aligned however tall or wide the ratio is.
      function sizingSwatch(rw, rh) {
        const w = rw >= rh ? 20 : Math.round(20 * rw / rh)
        const h = rh >= rw ? 20 : Math.round(20 * rh / rw)
        return `<span style="display:inline-flex;width:22px;height:22px;flex-shrink:0;
                             align-items:center;justify-content:center">
          <span style="width:${w}px;height:${h}px;background:#2a5080;border:1px solid #4a7ab0;
                       border-radius:2px"></span></span>`
      }

      // The Sizing dialog behind the button on the Width/Height row. It opens on
      // whatever the panel's current size matches, or on the defaults when it
      // matches nothing, and only OK and Cancel close it.
      function openSizingModal(panel) {
        const widthEl  = panel.querySelector('#daz-width')
        const heightEl = panel.querySelector('#daz-height')
        const found    = sizingLookup(parseInt(widthEl?.value, 10), parseInt(heightEl?.value, 10))
        const sel      = found ?? { ratio: SIZING_DEF_RATIO, div: SIZING_DEF_DIV, idx: 0 }

        const secLbl = 'color:#888;font-size:10px;display:block;margin-bottom:5px'
        const rule   = 'border:0;border-top:1px solid #444;margin:11px 0'
        const bGray  = 'font-family:monospace;font-size:11px;padding:4px 14px;border-radius:3px;' +
                       'background:#444;color:#ccc;border:1px solid #666;cursor:pointer'
        const bGreen = 'font-family:monospace;font-size:11px;padding:4px 14px;border-radius:3px;' +
                       'background:#1a5c35;color:#cde;border:1px solid #2a8050;cursor:pointer'

        const mo = document.createElement('div')
        mo.style.cssText =
          'position:fixed;inset:0;background:rgba(0,0,0,0.75);z-index:10001;' +
          'display:flex;align-items:center;justify-content:center'
        const mb = document.createElement('div')
        mb.style.cssText =
          'background:#2a2a2a;border:1px solid #555;border-radius:6px;' +
          'padding:16px 18px;width:326px;font-family:monospace'
        mo.appendChild(mb)
        document.body.appendChild(mo)
        // No backdrop-click and no Escape handler on purpose: OK and Cancel are
        // the only ways out. Keys are swallowed so none reach the graph canvas.
        mo.addEventListener('keydown', e => e.stopPropagation())

        mb.innerHTML = `
          <p style="font-size:13px;color:#ddd;margin:0 0 11px;font-weight:bold">Sizing</p>
          <hr style="${rule}">
          <label style="${secLbl}">Aspect ratio:</label>
          <div id="daz-sz-ratios" style="display:grid;grid-template-columns:repeat(3,1fr);gap:5px"></div>
          <hr style="${rule}">
          <div style="display:flex;align-items:center;gap:6px">
            <label style="color:#888;font-size:10px;flex-shrink:0">Divisible by:</label>
            <div id="daz-sz-divs" style="display:flex;gap:4px"></div>
          </div>
          <hr style="${rule}">
          <div id="daz-sz-list" style="display:flex;flex-direction:column;gap:3px"></div>
          ${cfg.nativeSizes ? `<p style="font-size:10px;color:#888;margin:8px 0 0;text-align:center">
            <b style="color:#54af7b">green</b> means native resolution for ${cfg.nativeSizes.model}</p>` : ''}
          <hr style="${rule}">
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button type="button" id="daz-sz-cancel" style="${bGray}">Cancel</button>
            <button type="button" id="daz-sz-ok" style="${bGreen}">OK</button>
          </div>`

        const ratiosEl = mb.querySelector('#daz-sz-ratios')
        const divsEl   = mb.querySelector('#daz-sz-divs')
        const listEl   = mb.querySelector('#daz-sz-list')

        const pairs = () => SIZING_TABLE[sel.ratio][sel.div]

        function renderRatios() {
          ratiosEl.innerHTML = SIZING_RATIOS.map(([key, rw, rh]) => {
            const on = key === sel.ratio
            return `<button type="button" class="daz-sz-ratio" data-ratio="${key}"
              style="display:flex;align-items:center;gap:5px;padding:4px 5px;cursor:pointer;
                     border-radius:4px;font-family:monospace;font-size:11px;
                     border:1px solid ${on ? '#54af7b' : '#444'};
                     background:${on ? '#1e3527' : '#111'};color:${on ? '#cde' : '#999'}">
              ${sizingSwatch(rw, rh)}<span>${key}</span></button>`
          }).join('')
        }

        function renderDivs() {
          divsEl.innerHTML = SIZING_DIVISORS.map(d => {
            const on = d === sel.div
            return `<button type="button" class="daz-sz-div" data-div="${d}"
              style="font-family:monospace;font-size:10px;padding:2px 8px;border-radius:3px;cursor:pointer;
                     border:1px solid ${on ? '#54af7b' : '#444'};
                     background:${on ? '#1e3527' : '#111'};color:${on ? '#cde' : '#888'}">${d}</button>`
          }).join('')
        }

        function renderList() {
          listEl.innerHTML = pairs().map(([w, h], i) => {
            const on     = i === sel.idx
            const native = SIZING_NATIVE.has(`${w}x${h}`)
            return `<button type="button" class="daz-sz-pair" data-idx="${i}"
              style="font-family:monospace;font-size:12px;padding:3px 0;cursor:pointer;
                     border-radius:3px;text-align:center;
                     font-weight:${native ? 'bold' : 'normal'};
                     border:1px solid ${on ? '#54af7b' : 'transparent'};
                     background:${on ? '#1e3527' : 'transparent'};
                     color:${native ? '#54af7b' : on ? '#cde' : '#aaa'}">
              ${w} x ${h}</button>`
          }).join('')
        }

        ratiosEl.addEventListener('click', e => {
          const b = e.target.closest('.daz-sz-ratio'); if (!b) return
          // The sets are ratio- and divisor-specific, so the choice of pair does
          // not carry over — fall back to the first, as on a fresh open.
          sel.ratio = b.dataset.ratio
          sel.idx   = 0
          renderRatios(); renderList()
        })
        divsEl.addEventListener('click', e => {
          const b = e.target.closest('.daz-sz-div'); if (!b) return
          sel.div = parseInt(b.dataset.div, 10)
          sel.idx = 0
          renderDivs(); renderList()
        })
        listEl.addEventListener('click', e => {
          const b = e.target.closest('.daz-sz-pair'); if (!b) return
          sel.idx = parseInt(b.dataset.idx, 10)
          renderList()
        })

        mb.querySelector('#daz-sz-cancel')?.addEventListener('click', () => mo.remove())
        mb.querySelector('#daz-sz-ok')?.addEventListener('click', () => {
          const [w, h] = pairs()[sel.idx] ?? []
          if (w && h) {
            if (widthEl) {
              widthEl.value = String(w)
              widthEl.dispatchEvent(new Event('input', { bubbles: true }))
            }
            if (heightEl) {
              heightEl.value = String(h)
              heightEl.dispatchEvent(new Event('input', { bubbles: true }))
            }
          }
          mo.remove()
        })

        renderRatios(); renderDivs(); renderList()
      }

      // Keeps the Duration (s) field and the Frames field in step. Editing
      // duration recomputes frames; editing frames or fps recomputes duration;
      // opening the panel seeds duration from the config that was just loaded.
      // Returns a function that resets the row (error line and button states),
      // for the Dimensions "clear" button; classes with no duration row get a
      // no-op.
      function wireDurationSync(panel) {
        const durEl    = panel.querySelector('#daz-duration')
        const framesEl = panel.querySelector('#daz-total-frames')
        const fpsEl    = panel.querySelector('#daz-fps')
        const errEl    = panel.querySelector('#daz-duration-err')
        const setErr   = (msg) => { if (errEl) errEl.textContent = msg }
        if (!durEl || !framesEl || !fpsEl) return () => {}

        const btns = Array.from(panel.querySelectorAll('.daz-duration-preset'))
        // Raised by whichever side is writing. Assigning .value does not fire an
        // input event, so this cannot currently loop, but it keeps the rule —
        // a recalculated field must not trigger the opposite recalculation —
        // true even if these fields later start dispatching their own events.
        let syncing  = false

        function currentFps() {
          const fps = parseFloat(fpsEl.value)
          if (!isFinite(fps) || fps <= 0) { setErr('FPS is not defined'); return null }
          setErr('')
          return fps
        }

        function syncButtons() {
          const secs = parseFloat(durEl.value)
          btns.forEach(btn => {
            btn.style.cssText =
              (isFinite(secs) && secs === parseFloat(btn.dataset.seconds)) ? durBtnOn : durBtnOff
          })
        }

        // Cap what can be typed at two decimals. Only rewrites when a third
        // digit shows up, and a half-typed "5." reads back as '' from a number
        // input, so nothing here can eat a decimal point mid-entry.
        function capDuration() {
          const m = /^(-?\d*\.\d{2})\d+$/.exec(durEl.value)
          if (m) durEl.value = m[1]
        }

        function durationToFrames() {
          if (syncing) return
          const fps = currentFps()
          if (fps === null) return
          const secs = parseFloat(durEl.value)
          if (!isFinite(secs)) return
          syncing = true
          framesEl.value = String(durationModel.toFrames(secs, fps))
          syncing = false
        }

        function framesToDuration() {
          if (syncing) return
          const fps = currentFps()
          if (fps === null) return
          const frames = parseFloat(framesEl.value)
          if (!isFinite(frames)) return
          syncing = true
          durEl.value = String(durationModel.toSeconds(frames, fps))
          syncing = false
          syncButtons()
        }

        durEl.addEventListener('input', () => {
          capDuration()
          durationToFrames()
          syncButtons()
        })
        framesEl.addEventListener('input', framesToDuration)
        fpsEl.addEventListener('input', framesToDuration)

        btns.forEach(btn => {
          btn.addEventListener('click', () => {
            durEl.value = btn.dataset.seconds
            // Re-dispatch as a real input event so the panel's delegated
            // listener marks it dirty, the same as typing the value would.
            durEl.dispatchEvent(new Event('input', { bubbles: true }))
          })
        })

        // Seed from the config that was just loaded. Silent: the panel opens on
        // whatever was saved, so a missing FPS is not an error to report yet.
        const seedFps    = parseFloat(fpsEl.value)
        const seedFrames = parseFloat(framesEl.value)
        if (isFinite(seedFps) && seedFps > 0 && isFinite(seedFrames) && seedFrames > 0) {
          durEl.value = String(durationModel.toSeconds(seedFrames, seedFps))
        }
        syncButtons()

        return () => { setErr(''); syncButtons() }
      }

      // ── Dimensions: "Use media size" + the Scale box ───────────────────────
      // Offered in the order the dropdown shows them. 'longest' and 'fit' both
      // need a size that does not come from the reference, so they are withheld
      // while "Use media size" is on — the same pair the server accepts there.
      const DIM_SCALE_MODES = [
        ['none',    'None'],
        ['factor',  'Factor'],
        ['longest', 'Longest dimension'],
        ['fit',     'Fit'],
      ]
      const DIM_USE_IMAGE_MODES = ['none', 'factor']

      // Models want sizes divisible by something, so a size the rule calculates is
      // rounded down to a multiple of this. 0 is off, and is not offered as a
      // button — it is what turning the lit one off leaves behind.
      const DIM_DIV_BUTTONS = [8, 16, 32, 64]
      const DIM_DIVISORS    = [0, ...DIM_DIV_BUTTONS]
      const DIM_DEF_DIV     = 32

      function fDimensions(val) {
        const src   = (val && typeof val === 'object') ? val : {}
        const scale = (src.scale && typeof src.scale === 'object') ? src.scale : {}
        const mode  = DIM_SCALE_MODES.some(([m]) => m === scale.mode) ? scale.mode : 'none'
        const value = parseFloat(scale.value)
        // Absent means a block written before div existed, which takes the
        // default; an explicit null or '' is a deliberate off, the same as 0.
        let div = scale.div === undefined ? DIM_DEF_DIV
                : (scale.div === null || scale.div === '') ? 0 : parseInt(scale.div, 10)
        if (!DIM_DIVISORS.includes(div)) div = DIM_DEF_DIV
        return { use_image: src.use_image === true, mode, value: isFinite(value) ? value : 1,
                 div,
                 dim_reference: typeof src.dim_reference === 'string' ? src.dim_reference : '' }
      }

      // One option's worth of the reference dropdown: "type - label / file (w x h)".
      // measure is a text width function and maxPx the room the box has, both
      // null-able — with nothing to measure against the full label is used and
      // the box does whatever it would have done anyway. What gives way first is
      // the file name, shortened from the end, and then dropped entirely; the
      // type, the label and the size are what identify the slot, so they stay.
      function dimOptLabel(m, maxPx, measure) {
        const type = m.kind === 'videos' ? 'video' : 'image'
        const head = m.name ? `${type} - ${m.name}` : `${type} ${m.slot}`
        const file = String(m.file || '').split(/[\\/]/).pop()
        const size = (m.w && m.h) ? ` (${m.w} x ${m.h})` : ''
        const full = file ? `${head} / ${file}${size}` : `${head}${size}`
        if (!measure || !(maxPx > 0) || measure(full) <= maxPx) return full
        for (let cut = file.length - 1; cut > 0; cut--) {
          const s = `${head} / ${file.slice(0, cut)}\u2026${size}`
          if (measure(s) <= maxPx) return s
        }
        return `${head}${size}`
      }

      // <option> text cannot be measured in the DOM, so it is measured off the
      // select's own font on a canvas instead. One context for the whole panel.
      let dimMeasureCtx = null
      function textMeasurer(el) {
        try {
          const font = getComputedStyle(el).font
          if (!font) return null
          dimMeasureCtx = dimMeasureCtx || document.createElement('canvas').getContext('2d')
          if (!dimMeasureCtx) return null
          dimMeasureCtx.font = font
          return s => dimMeasureCtx.measureText(s).width
        } catch (e) { return null }
      }

      // What each scale mode does to the slots marked Resize, said in the panel
      // rather than left to the README. What the note is for is more than one
      // slot marked, where the three modes differ in what they promise: 'factor'
      // guarantees nothing about the result — each slot lands wherever its own
      // size times the value falls — while 'longest' pins one side of every slot
      // and 'fit' pins both, at the cost of a crop. 'none' resizes nothing, so
      // it has nothing to say.
      const DIM_MODE_NOTES = {
        factor:  '(!) Each slot marked Resize is scaled by this factor against its own size, ' +
                 'so slots that start at different resolutions end at different ones.',
        longest: '(!) Every slot marked Resize ends with its longest side at this value, aspect ' +
                 'ratio kept — so only the short side differs between slots of different shapes.',
        fit:     '(!) Each slot marked Resize is scaled to cover Width x Height and cropped at ' +
                 'the centre — whatever falls outside the box is lost. One smaller on both ' +
                 'axes is stretched to fill it instead.',
      }

      // Rendered at the top of the Dimensions box by the classes that take a
      // reference image. The Image class has none, so it does not call this.
      function dimensionsRows(data) {
        const d = fDimensions(data.dimensions)
        return `
          <label style="display:flex;align-items:center;gap:5px;color:#ccc;font-size:11px;
                        cursor:pointer;margin-bottom:5px"
                 title="Take the width and height from the media picked below">
            <input type="checkbox" id="daz-dim-use-image"${d.use_image ? ' checked' : ''}
              style="width:13px;height:13px;cursor:pointer;accent-color:#54af7b;flex-shrink:0">
            <span>Use media size</span>
          </label>
          <div style="${rw}"><label style="${lbl}">Reference media</label>
            <select id="daz-dim-reference" title="The image or video the size is measured on"
              data-initial="${esc(d.dim_reference)}" style="${fs}"></select>
          </div>
          <div style="margin-bottom:5px">${box('Scale', `
            <div style="${rw}"><label style="${lbl}">Scale mode</label>
              <select id="daz-dim-scale-mode" style="${fs}">
                ${DIM_SCALE_MODES.map(([m, label]) =>
                  `<option value="${m}"${m === d.mode ? ' selected' : ''}>${label}</option>`).join('')}
              </select>
            </div>
            <div><label id="daz-dim-scale-value-label" style="${lbl}">Scale by</label>
              <input id="daz-dim-scale-value" type="number" step="0.01" min="0"
                value="${d.value}" style="${fs}">
            </div>
            <div id="daz-dim-mode-note" style="color:#d8b13a;font-size:10px;line-height:1.35;
                 margin-top:5px;display:none"></div>
          `)}</div>`
      }

      // Flags a width or height that is not a multiple of the divisor, which most
      // models want. Only a warning — the size is still whatever was typed, and
      // the divisor only rounds sizes the rule calculates. Nothing to say while
      // the divisor is off. Stashed on the panel so the places that write the
      // fields without firing an event (the image-derived sizes, applying a
      // preset, moving the divisor itself) can refresh it.
      function wireSizeWarning(panel) {
        const widthEl  = panel.querySelector('#daz-width')
        const heightEl = panel.querySelector('#daz-height')
        const warnEl   = panel.querySelector('#daz-size-warn')
        if (!warnEl) return () => {}

        const off = (el, div) => {
          const n = parseInt(el?.value, 10)
          // A blank or unparsable box is the field's own problem, not this one.
          return isFinite(n) && n % div !== 0
        }
        const update = () => {
          // The divisor lives in the dimensions box, which wires after this one
          // and only for the classes that have one. Until then, and for the class
          // that never will, the default is what the sizes are judged against.
          const div = panel._dazDimDiv ? panel._dazDimDiv() : DIM_DEF_DIV
          warnEl.textContent   = `! not /${div}`
          warnEl.style.display =
            (div > 0 && (off(widthEl, div) || off(heightEl, div))) ? '' : 'none'
        }

        ;[widthEl, heightEl].forEach(el => {
          el?.addEventListener('input', update)
          el?.addEventListener('change', update)
        })
        update()
        panel._dazSizeWarn = update
        return update
      }

      // Keeps the dimensions controls consistent with each other and with the
      // reference media: "Use media size" is only offered when a reference is
      // picked, and it narrows the mode list to the two modes that still mean
      // something. Whenever the node computes the size from the reference rather
      // than reading what was typed — "Use media size", or 'longest' with a
      // reference picked — the width and height show that computed size,
      // read-only, and the typed values are put back when it stops.
      //
      // Returns { reset, refresh }: reset for the Dimensions "clear" button,
      // refresh for the places that change the media or the controls without
      // firing an event this can hear (clearing a slot, applying a preset).
      // Classes with no dimensions rows get inert stubs.
      function wireDimensions(panel) {
        const useEl    = panel.querySelector('#daz-dim-use-image')
        const modeEl   = panel.querySelector('#daz-dim-scale-mode')
        const valEl    = panel.querySelector('#daz-dim-scale-value')
        const valLbl   = panel.querySelector('#daz-dim-scale-value-label')
        const refEl    = panel.querySelector('#daz-dim-reference')
        const noteEl   = panel.querySelector('#daz-dim-mode-note')
        const widthEl  = panel.querySelector('#daz-width')
        const heightEl = panel.querySelector('#daz-height')
        const imgSel   = panel.querySelector('#daz-image-path')
        const divsEl   = panel.querySelector('#daz-dim-divs')
        if (!useEl || !modeEl || !valEl) {
          return { reset: () => {}, refresh: () => {}, adopt: () => {},
                   resizedSize: () => null, setDiv: () => {} }
        }

        // Every filled image and video slot, in the order the dropdown offers
        // them, each with the id it is picked by and the size it was measured
        // at. The media box owns the slots and installs the reader; until it
        // has, there is nothing to offer and the id loaded from the take is
        // held rather than pruned — see syncRefOptions.
        function dimList() { return panel._dazDimList ? panel._dazDimList() : [] }

        // Which media the size is measured on. Held rather than read off the
        // select, so it survives the rebuilds below and the moment before the
        // media box has wired.
        let refId  = refEl?.dataset.initial || ''
        let refSig = null

        // Never below 1, as _round_dim in the backend is: a zero-sized output
        // would make the resize itself throw rather than just look wrong.
        const roundDim = v => Math.max(1, Math.round(v))

        // The divisor, held here so the buttons stay a rendering of it rather
        // than the place it is kept. The row wrote the loaded value onto the
        // container; a class with the box but somehow no row falls back.
        let div = divsEl ? (parseInt(divsEl.dataset.div, 10) || 0) : DIM_DEF_DIV
        panel._dazDimDiv = () => div

        // Mirrors _snap_dim in the backend: a calculated size rounded down to a
        // multiple of the divisor, never below one whole step — a size under the
        // divisor has no multiple beneath it to land on.
        const snapDim = (v, step = div) => {
          const n = roundDim(v)
          return step > 0 ? Math.max(step, Math.floor(n / step) * step) : n
        }

        // Mirrors _dim_step: what the rule snaps to for a still that is also
        // forced to a multiple of force — a multiple of both.
        const gcd = (a, b) => b ? gcd(b, a % b) : a
        const dimStep = force => (div > 0 && force > 0)
          ? div * force / gcd(div, force) : Math.max(div, force, 0)

        // Mirrors _forced_size: both sides multiples of n, never larger, and
        // the closest shape to the still's own within FORCE_MIN_SCALE of it.
        const FORCE_MIN_SCALE = 0.9
        const forcedSize = (w, h, n) => {
          const long = Math.max(w, h), short = Math.min(w, h)
          const shortMax = Math.floor(short / n) * n
          const ratio = short / long
          let best = null
          for (let size = Math.floor(long / n) * n;
               size >= n && size >= long * FORCE_MIN_SCALE; size -= n) {
            const ideal = size * ratio
            for (const s of [Math.floor(ideal / n) * n, Math.ceil(ideal / n) * n]) {
              if (s < n || s > shortMax) continue
              const err = Math.abs(s / size - ratio)
              if (!best || err < best.err) best = { size, s, err }
            }
          }
          if (!best) return [snapDim(w, n), snapDim(h, n)]
          return w >= h ? [best.size, best.s] : [best.s, best.size]
        }

        function renderDivBtns() {
          if (!divsEl) return
          divsEl.dataset.div = String(div)
          divsEl.querySelectorAll('.daz-dim-div').forEach(b => {
            b.setAttribute('style', divBtnS(parseInt(b.dataset.div, 10) === div))
          })
        }

        function refMedia() {
          return refId ? (dimList().find(m => m.id === refId) || null) : null
        }

        // What the user last typed, so the fields come back as they left them
        // once the size stops being derived from the image. Captured on the way
        // in, restored on the way out, so repeated syncs do not overwrite it.
        const typed = { width: '', height: '', saved: false }

        function enterDerived() {
          if (typed.saved) return
          typed.width  = widthEl?.value  ?? ''
          typed.height = heightEl?.value ?? ''
          typed.saved  = true
        }

        function leaveDerived() {
          if (!typed.saved) return
          if (widthEl)  widthEl.value  = typed.width
          if (heightEl) heightEl.value = typed.height
          typed.saved = false
          panel._dazSizeWarn?.()
        }

        function setSizeEditable(editable, why) {
          ;[widthEl, heightEl].forEach(el => {
            if (!el) return
            el.readOnly    = !editable
            el.style.color = editable ? '' : '#888'
            el.title       = editable ? '' : why
          })
          // A size picked from the dialog would be overwritten on the next sync
          // and ignored at execution, so the button goes with the fields.
          const szBtn = panel.querySelector('#daz-sizing-btn')
          if (szBtn) {
            szBtn.disabled      = !editable
            szBtn.style.opacity = editable ? '' : '0.4'
            szBtn.style.cursor  = editable ? 'pointer' : 'not-allowed'
            szBtn.title         = editable ? '' : why
          }
        }

        // Whether the width/height are the node's to compute rather than the
        // user's to type. "Use media size" takes them from the reference; so
        // does 'longest', which ignores what is typed whenever there is one to
        // measure. With no reference 'longest' falls back to scaling the typed
        // size, so that stays the user's input and is left alone.
        function derivedFrom() {
          if (!refMedia()) return null
          if (useEl.checked)               return 'use_image'
          if (modeEl.value === 'longest')  return 'longest'
          return null
        }

        // The reference's own size, as the media box read it — off the element
        // for a still, off the file's probe for a video. Both are 0 until what
        // reads them has arrived, and the listeners below run this again when it
        // does. Mirrors _dim_plan in the backend, so the boxes show the size the
        // node will actually output.
        function applyImageSize() {
          const src = derivedFrom()
          if (!src) return
          const m  = refMedia()
          let iw = m?.w || 0
          let ih = m?.h || 0
          if (!iw || !ih) return
          // A forced still is measured at the size it is cut down to, and what
          // is worked out from it snaps to both divisors, as in _dim_plan.
          const force = m.force || 0
          if (force) [iw, ih] = forcedSize(iw, ih, force)
          const step = force ? dimStep(force) : div

          let k
          if (src === 'longest') {
            // The backend reads the integer part of the value.
            const target = Math.trunc(parseFloat(valEl.value))
            if (!isFinite(target) || target <= 0) return
            k = target / Math.max(iw, ih)
          } else {
            const f = modeEl.value === 'factor' ? parseFloat(valEl.value) : 1
            k = (isFinite(f) && f > 0) ? f : 1
          }
          // Only where the rule actually calculated something. "Use media size"
          // with mode None puts the media's own size in the boxes, and that is
          // not the rule's to round — the backend does not round it either.
          const out = (src === 'longest' || modeEl.value === 'factor')
            ? v => snapDim(v, step) : roundDim
          if (widthEl)  widthEl.value  = String(out(iw * k))
          if (heightEl) heightEl.value = String(out(ih * k))
          panel._dazSizeWarn?.()
        }

        // The size one media comes out at under the rule as it stands, or null
        // when the rule leaves it alone. Mirrors _dim_plan and _apply_dim_rule in
        // the backend against the media's own size, which is how a marked slot is
        // resized there — so what the preview box shows is the size the node will
        // actually produce for that slot, not the take's output size.
        //
        // force is the class's divisor for a still marked "force div by", 0
        // otherwise, and marked is whether the rule applies to it at all. A
        // forced still is cut down to a multiple of force first and the rule
        // works from there, snapping to both divisors; 'fit' ignores force.
        function resizedSize(w, h, force = 0, marked = true) {
          if (!w || !h) return null
          let mode = marked ? modeEl.value : 'none'
          // "Use media size" narrows the rule the same way the backend does, and
          // with nothing to measure it drops the rule altogether.
          if (useEl.checked &&
              (!refMedia() || !DIM_USE_IMAGE_MODES.includes(mode))) mode = 'none'
          if (mode === 'fit') {
            // Every marked media is cover-scaled and cropped to the same box, so
            // for this one mode the answer is the box itself — the size as typed,
            // which the divisor does not round because the rule did not compute it.
            const bw = parseInt(widthEl?.value, 10)
            const bh = parseInt(heightEl?.value, 10)
            if (bw > 0 && bh > 0) return { w: bw, h: bh }
          }
          const [fw, fh] = force ? forcedSize(w, h, force) : [w, h]
          const step = dimStep(force)
          if (mode === 'factor') {
            const f = parseFloat(valEl.value)
            if (isFinite(f) && f > 0) return { w: snapDim(fw * f, step), h: snapDim(fh * f, step) }
          }
          if (mode === 'longest') {
            // The backend reads the integer part of the value.
            const target = Math.trunc(parseFloat(valEl.value))
            if (isFinite(target) && target > 0) {
              const f = target / Math.max(fw, fh)
              return { w: snapDim(fw * f, step), h: snapDim(fh * f, step) }
            }
          }
          return (fw !== w || fh !== h) ? { w: fw, h: fh } : null
        }

        function syncModeNote() {
          if (!noteEl) return
          const note = DIM_MODE_NOTES[modeEl.value]
          noteEl.textContent   = note || ''
          noteEl.style.display = note ? '' : 'none'
        }

        function syncValueField() {
          const mode = modeEl.value
          const on   = mode === 'factor' || mode === 'longest'
          valEl.disabled      = !on
          valEl.style.opacity = on ? '1' : '0.4'
          valEl.step          = mode === 'longest' ? '1' : '0.01'
          if (valLbl) valLbl.textContent =
            mode === 'factor' ? 'Scale by' : mode === 'longest' ? 'Longest dimension' : 'Value'
        }

        function syncModeOptions() {
          const restrict = useEl.checked
          Array.from(modeEl.options).forEach(opt => {
            const allowed = !restrict || DIM_USE_IMAGE_MODES.includes(opt.value)
            opt.hidden   = !allowed
            opt.disabled = !allowed
          })
          if (restrict && !DIM_USE_IMAGE_MODES.includes(modeEl.value)) modeEl.value = 'none'
        }

        // Refills the dropdown from the slots as they stand. Only when what it
        // would say has actually changed: a rebuild closes an open list, and
        // this runs on every image that decodes and every clip that finishes
        // being probed.
        function syncRefOptions() {
          if (!refEl) return
          const list = dimList()
          // An id that is no longer offered is one whose slot was cleared, so
          // the pick goes with it. Only once the media box has wired, or the
          // first sync — which runs before it does — would drop what was loaded.
          if (panel._dazDimList && refId && !list.some(m => m.id === refId)) refId = ''
          const maxPx = (refEl.clientWidth || 0) - 28
          const sig   = JSON.stringify([refId, maxPx,
            list.map(m => [m.id, m.kind, m.slot, m.file, m.name, m.w, m.h])])
          if (sig !== refSig) {
            refSig = sig
            const measure = textMeasurer(refEl)
            refEl.innerHTML = `<option value="">\u2014</option>` + list.map(m =>
              `<option value="${esc(m.id)}">${esc(dimOptLabel(m, maxPx, measure))}</option>`).join('')
          }
          refEl.value         = refId
          refEl.disabled      = !list.length
          refEl.style.opacity = list.length ? '' : '0.4'
        }

        function syncAll() {
          syncRefOptions()
          // Nothing picked means nothing to take a size from, so the checkbox is
          // dead until something is — and dropped rather than left ticked and
          // dead, so what gets saved says what the panel is actually doing.
          // Gated like the pruning above: the first sync runs before the media
          // box has wired, and would untick what the take was loaded with.
          const source = refMedia()
          if (!source && panel._dazDimList) useEl.checked = false
          useEl.disabled     = !source
          useEl.style.cursor = source ? 'pointer' : 'not-allowed'
          if (useEl.parentElement) useEl.parentElement.style.opacity = source ? '' : '0.45'
          syncModeOptions()
          syncValueField()
          // All three after syncModeOptions, which can drop an illegal mode back
          // to 'none' — and 'none' is the one mode with nothing to warn about.
          syncModeNote()
          const src = derivedFrom()
          if (src) enterDerived(); else leaveDerived()
          setSizeEditable(!src, src === 'longest'
            ? "Derived from the reference media's longest dimension"
            : 'Taken from the reference media')
          applyImageSize()
          // applyImageSize refreshes the warning, but only when the size is
          // derived; the divisor it is measured against can move either way.
          panel._dazSizeWarn?.()
          // The rule just moved, so the resized readings in the media box did
          // too. Absent until that box has wired, which is after this one.
          panel._dazSyncResized?.()
        }

        useEl.addEventListener('change', syncAll)
        modeEl.addEventListener('change', syncAll)
        divsEl?.addEventListener('click', e => {
          const b = e.target.closest('.daz-dim-div'); if (!b) return
          const d = parseInt(b.dataset.div, 10)
          div = (d === div) ? 0 : d
          renderDivBtns()
          syncAll()
        })
        valEl.addEventListener('input', applyImageSize)
        refEl?.addEventListener('change', () => { refId = refEl.value; syncAll() })
        imgSel?.addEventListener('change', syncAll)
        // The naturals only become readable once an element has its file, and
        // any slot can be the reference, so every preview is listened to rather
        // than the take's own image alone.
        panel.querySelectorAll('#daz-img-preview-el, [data-em-prev] img')
          .forEach(el => el.addEventListener('load', syncAll))
        panel.querySelectorAll('[data-em-prev] video')
          .forEach(el => el.addEventListener('loadedmetadata', syncAll))

        syncAll()

        const ctl = {
          reset: () => {
            useEl.checked = false
            modeEl.value  = 'none'
            valEl.value   = '1'
            refId         = ''
            typed.width   = ''
            typed.height  = ''
            typed.saved   = false
            div           = DIM_DEF_DIV
            renderDivBtns()
            syncAll()
          },
          refresh: syncAll,
          resizedSize,
          // Written from outside by a preset, which sets the other controls
          // itself but cannot reach this one — it is held, not read off the DOM.
          // The refresh the preset does afterwards is what re-applies the rule.
          setDiv: d => { div = DIM_DIVISORS.includes(d) ? d : DIM_DEF_DIV; renderDivBtns() },
          // The width/height were just written from outside — by a preset — so
          // whatever size was remembered before is stale. Dropping it stops the
          // next refresh restoring it over what was just written; if the panel
          // is still deriving, that refresh re-captures the new values instead.
          adopt: () => { typed.saved = false },
        }
        // Stashed so applyPresetToPanel can re-run the wiring after it writes
        // the controls, without having to be handed the panel's closure.
        panel._dazDimsCtl = ctl
        return ctl
      }

      // ── Extended media wiring ─────────────────────────────────────────────
      // Drives the tabbed media box: which pane is showing, which slot in it is
      // showing, and each slot's own "resize me" mark. Image slot 1 and audio
      // slot 1 are the take's own image_path / audio_path — their select,
      // preview and handlers are the ones the panel always had, and this only
      // routes the shared Upload and clear buttons to whichever slot is on
      // screen and collects the extended rows back out.
      //
      // Returns null for a class with no extra media, so its callers fall back
      // to what they did before.
      function wireExtendedMedia(panel, data, updatePreview, dimsCtl) {
        if (!panel.querySelector('#daz-em-tabs')) return null

        const q  = sel => panel.querySelector(sel)
        const qa = sel => Array.from(panel.querySelectorAll(sel))
        const selOf  = (kind, n) => q(`[data-em-sel="${kind}:${n}"]`)

        const emData = (data.extended_media && typeof data.extended_media === 'object')
          ? data.extended_media : {}
        const rowAt = (kind, order) => {
          const list = Array.isArray(emData[kind]) ? emData[kind] : []
          return list.find(r => r && Number(r.order) === order) || {}
        }
        // Image slot 1 and audio slot 1 are the take's own image_path and
        // audio_path, which carry their name inside themselves rather than in a
        // row — so that is where slot 1's name box is filled from and saved to.
        const rootMedia = kind => {
          const v = kind === 'images' ? data.image_path
                  : kind === 'audios' ? data.audio_path : null
          return (v && typeof v === 'object') ? v : {}
        }

        // The panes are switched, never re-rendered, so the slot that is off
        // screen still has to remember everything about itself. That includes
        // the fields with no control of their own: a save replaces an editor
        // slot whole, so what is not echoed back here is dropped from the file.
        const store = {}
        for (const kind of EM_KINDS) {
          store[kind] = {}
          for (let n = 1; n <= EM_SLOTS[kind]; n++) {
            const r = n <= EM_ROOT[kind] ? rootMedia(kind) : rowAt(kind, n - EM_ROOT[kind])
            store[kind][n] = {
              name:        typeof r.name === 'string' ? r.name : '',
              // What the Dimensions box's reference points at, and whether the
              // rule it holds resizes this slot. Audio has neither.
              id:          kind === 'audios' ? '' : (typeof r.id === 'string' ? r.id : ''),
              use_for_dim: kind !== 'audios' && r.use_for_dim === true,
              // Whether a still is cut down to the class's divisor first.
              force_div_by: kind === 'images' && r.force_div_by === true,
              // An audio slot's old pointer at a video. Nothing reads or sets it
              // any more; it is only echoed back so a save leaves it where it was.
              from_video:  kind === 'audios' && typeof r.from_video === 'string'
                             ? r.from_video : '',
              // Whether a video slot hands on its own sound beside its frames.
              // On unless the take says otherwise, and on again for a new file.
              include_audio: kind === 'videos' && r.include_audio !== false,
              start_frame: Number(r.start_frame) || 0,
              cap_frames:  Number(r.cap_frames)  || 0,
              // Read off the file whenever one is picked and never stored: the
              // rate, the length and the frame size belong to the clip, and a
              // reference take has nothing of its own to say about them.
              fps: 0, frames: 0, width: 0, height: 0,
              // Whether the clip has a track of its own, and whether that has
              // been asked yet — the checkbox says silence only on a definite no.
              hasAudio: false, probed: false,
            }
          }
        }

        // The id the Dimensions box's reference is a pick from. Minted when a
        // slot gains a file and dropped when it loses one, so it names the media
        // rather than the slot: re-picking a file into the same slot keeps the
        // reference pointed at it, clearing the slot ends it. Kept short for the
        // same reason the backend's is — it only has to be unique within a take.
        const newMediaId = () => {
          try {
            const u = crypto?.randomUUID?.()
            if (u) return u.replace(/-/g, '').slice(0, 12)
          } catch (e) {}
          return (Math.random().toString(36).slice(2) +
                  Date.now().toString(36)).replace(/[^a-z0-9]/g, '').slice(0, 12)
        }

        function syncIds() {
          for (const kind of ['images', 'videos']) {
            for (let n = 1; n <= EM_SLOTS[kind]; n++) {
              const st  = store[kind][n]
              const has = !!selOf(kind, n)?.value
              if (has && !st.id) st.id = newMediaId()
              else if (!has && st.id) { st.id = ''; st.use_for_dim = false; st.force_div_by = false }
            }
          }
        }

        const active = { images: 1, videos: 1 }

        // Playback, on the Sound Mixer's terms. Two things there make a preview
        // smooth rather than stuttery, and both apply here:
        //
        //  - exactly one movie is ever streaming. Its panel holds a single
        //    <video> and tears it down when the movie changes; here there are
        //    two slots, so the one on screen holds the src and the other holds
        //    none. preload 'auto' buffers the whole file ahead of the playhead,
        //    which is what stops playback stalling mid-clip — but only if it is
        //    not racing a second element pulling a second file down the same
        //    pipe.
        //
        //  - only one asynchronous media operation is outstanding at a time.
        //    The mixer applies that to seeks while scrubbing; the same hazard
        //    here is play(), which is also a promise: pausing while it is still
        //    pending aborts it, throws, and can leave the element neither
        //    playing nor paused. So the click records what the user wants and
        //    that is applied once whatever is in flight has settled — the last
        //    request wins, and nothing is issued on top of a pending one.
        let wantPlaying = false
        let playPending = null

        function activeVideo() { return q(`#daz-em-videos-${active.videos}-vid`) }

        function applyPlayState() {
          const vid = activeVideo()
          if (!vid || playPending) return
          if (wantPlaying && vid.getAttribute('src')) {
            if (!vid.paused) return
            const p = vid.play()
            if (!p || !p.then) return
            playPending = p
            p.catch(() => { wantPlaying = false })
             .then(() => { playPending = null; applyPlayState() })
          } else if (!vid.paused) {
            try { vid.pause() } catch (e) {}
          }
        }

        function pauseVideos() {
          wantPlaying = false
          qa('[data-em-prev^="videos:"] video').forEach(v => { try { v.pause() } catch (e) {} })
        }

        // Only the slot on screen carries a src. Detaching needs the load()
        // too: without it the element keeps the stream it already had open,
        // holding buffer and bandwidth the visible slot wants.
        function mountVideos() {
          for (let n = 1; n <= EM_SLOTS.videos; n++) {
            const vid = q(`#daz-em-videos-${n}-vid`)
            if (!vid) continue
            const file = n === active.videos ? (selOf('videos', n)?.value || '') : ''
            const src  = file ? api.apiURL(`/view?filename=${encodeURIComponent(file)}&type=input`) : ''
            if ((vid.getAttribute('src') || '') === src) continue
            try { vid.pause() } catch (e) {}
            if (src) {
              vid.src = src
              vid.style.display = 'block'
            } else {
              vid.removeAttribute('src')
              try { vid.load() } catch (e) {}
              vid.style.display = 'none'
            }
          }
        }

        // ── the frame range ─────────────────────────────────────────────
        // Two handles under the preview say which stretch of the clip the take
        // uses. They write the pair the node decodes with: start_frame is
        // 1-based with 0 meaning the first frame, and cap_frames counts from
        // there with 0 meaning "to the end" — so a range over the whole clip
        // stores the two zeros a take has always had, and one that was never
        // touched is left exactly as it was found.
        function rangeAB(st) {
          if (!st.frames) return [1, 1]
          const a = Math.min(st.frames, Math.max(1, st.start_frame || 1))
          const b = st.cap_frames ? Math.min(st.frames, a + st.cap_frames - 1) : st.frames
          return [a, Math.max(a, b)]
        }

        function setRange(st, a, b) {
          st.start_frame = a <= 1        ? 0 : a
          st.cap_frames  = b >= st.frames ? 0 : b - a + 1
        }

        // The window in seconds: where the first frame starts and where the last
        // one ends. Needs the file's rate, so it is null until the probe lands.
        function rangeTimes(st) {
          if (!st.fps || !st.frames) return null
          const [a, b] = rangeAB(st)
          return { start: (a - 1) / st.fps, end: b / st.fps }
        }

        function syncRange() {
          const st   = store.videos[active.videos]
          const wrap = q('#daz-em-videos-range')
          if (!wrap) return
          const lbl = q('#daz-em-videos-range-lbl')
          const sel = q('#daz-em-videos-sel')
          // A clip of one frame, or one the probe could not read, has no range
          // to pick — the handles go quiet rather than pretending otherwise.
          const on = st.frames > 1
          wrap.style.opacity       = on ? '' : '0.4'
          wrap.style.pointerEvents = on ? '' : 'none'
          if (!on) {
            if (lbl) lbl.textContent = '\u2014'
            return
          }
          const [a, b] = rangeAB(st)
          const pa = (a - 1) / (st.frames - 1) * 100
          const pb = (b - 1) / (st.frames - 1) * 100
          qa('[data-em-handle]').forEach(h => {
            h.style.left = `${h.dataset.emHandle === 'a' ? pa : pb}%`
          })
          if (sel) { sel.style.left = `${pa}%`; sel.style.width = `${pb - pa}%` }
          if (lbl) lbl.textContent = `${a}\u2013${b} of ${st.frames}`
        }

        // Which handle a press is moving, and null when none is. Declared up
        // here because the playback holds below read it: a drag parks the
        // playhead where its handle is, and nothing else may move it until the
        // release.
        let dragHandle = null

        // Park the playhead on a frame. The seek is to where the frame starts,
        // not where it ends, so it is that frame the preview shows and not the
        // one after it.
        function showFrame(n) {
          const vid = activeVideo()
          const st  = store.videos[active.videos]
          if (!vid || !st.fps || !vid.getAttribute('src')) return
          try { vid.currentTime = (n - 1) / st.fps } catch (e) {}
        }

        // Playback is held inside the range: the preview shows the in-point
        // when the file mounts, and running past the out-point wraps back to it
        // instead of playing on to the end of the file.
        function seekToRangeStart() {
          const st = store.videos[active.videos]
          if (st.frames) showFrame(rangeAB(st)[0])
        }

        function holdInRange() {
          const vid = activeVideo()
          const t   = rangeTimes(store.videos[active.videos])
          // A drag owns the playhead until it lets go, so the hold keeps its
          // hands off: otherwise pulling a handle back across the playhead
          // would leave the preview where it was instead of following.
          if (!vid || !t || dragHandle) return
          if (vid.currentTime >= t.end || vid.currentTime < t.start - 0.05) seekToRangeStart()
        }

        // Which handle a press moves: the one it landed on, or the nearer of the
        // two when the press was on the rail between them. Measured against the
        // rail rather than the track, which is wider by half a handle at each
        // end so the handles do not overhang it.
        function frameAtX(clientX) {
          const rail = q('#daz-em-videos-rail')
          const st   = store.videos[active.videos]
          const r    = rail?.getBoundingClientRect()
          if (!r || r.width <= 0 || st.frames < 2) return 1
          const t = (clientX - r.left) / r.width
          return Math.min(st.frames, Math.max(1, Math.round(t * (st.frames - 1)) + 1))
        }

        function dragRange(e) {
          if (!dragHandle) return
          const st = store.videos[active.videos]
          let [a, b] = rangeAB(st)
          const f = frameAtX(e.clientX)
          if (dragHandle === 'a') a = Math.min(f, b)
          else                    b = Math.max(f, a)
          setRange(st, a, b)
          syncRange()
          // The preview follows the handle under the pointer, whichever way it
          // is going — the frame on screen is the in- or out-point being
          // picked, which is the only way to pick it by eye.
          showFrame(dragHandle === 'a' ? a : b)
        }

        // The name box is shared by the slots in a pane, so what is in it
        // belongs to the slot on screen and has to be put away before another
        // takes over. Not before it has been filled once, though: an empty box
        // on the way in is not the slot saying it has no name. The audio names
        // need none of this — both of those boxes are on screen together.
        const nameShown = { images: false, videos: false }
        function stashName(kind) {
          const el = q(`#daz-em-${kind}-name`)
          if (el && nameShown[kind]) store[kind][active[kind]].name = el.value
        }

        // The slot buttons are recoloured from the files rather than from the
        // clicks, so a pick, an upload and a clear all land the same way.
        function syncSlots(kind) {
          qa(`[data-em-slot^="${kind}:"]`).forEach(b => {
            const n = Number(b.dataset.emSlot.split(':')[1])
            b.setAttribute('style', emSlotStyle(n === active[kind], !!selOf(kind, n)?.value,
                                                kind === 'images' && offGrid(n)))
          })
        }

        // One slot's own frame size. A still carries it on the element once it
        // has decoded, so unlike a video's it needs no probe — only the 'load'
        // that says it is there; a clip's came off the probe and is in the store.
        // Either is [0, 0] until it arrives.
        function slotSize(kind, n) {
          if (kind === 'videos') {
            const st = store.videos[n]
            return [st.width, st.height]
          }
          const el = q(n === 1 ? '#daz-img-preview-el' : `#daz-em-images-${n}-img`)
          return [el?.naturalWidth || 0, el?.naturalHeight || 0]
        }

        // Whether an image slot holds a still the class's divisor does not fit.
        // False until the still has decoded, and for a class with no divisor.
        function notDiv(n) {
          if (!imageDivisor || !selOf('images', n)?.value) return false
          const [w, h] = slotSize('images', n)
          return !!w && (w % imageDivisor !== 0 || h % imageDivisor !== 0)
        }
        // The same, but only while nothing is fixing it: a still marked
        // "force div by" is cut down to fit, so it is no longer flagged.
        const offGrid = n => notDiv(n) && !store.images[n].force_div_by

        function syncImageSize() {
          const n = active.images
          const [w, h] = slotSize('images', n)
          const sz = q('#daz-em-images-size')
          if (sz) sz.textContent = w ? `${w} x ${h}` : '\u2014'
          const grid = q('#daz-em-images-grid')
          if (grid) grid.style.display = offGrid(n) ? '' : 'none'
          // Offered only where there is something to fix, and left on screen
          // while it is fixing it, so it can be unticked.
          const force = q('#daz-em-images-force')
          if (force) {
            force.checked = store.images[n].force_div_by
            force.parentElement.style.display = notDiv(n) ? 'flex' : 'none'
          }
        }

        // The size the slot on screen will come out at, under the pane's
        // dimensions rule, below its own. Only for a slot that asked to be
        // resized and only once the rule does something to it — an unmarked slot
        // is passed through whatever the rule says, and so is every slot while
        // the scale mode is None.
        function syncResized(kind) {
          const el = q(`#daz-em-${kind}-resized`)
          if (!el) return
          const [w, h] = slotSize(kind, active[kind])
          const st     = store[kind][active[kind]]
          const force  = kind === 'images' && st.force_div_by ? imageDivisor : 0
          const out    = (st.use_for_dim || force)
            ? dimsCtl.resizedSize(w, h, force, st.use_for_dim) : null
          el.textContent   = out ? `${out.w} x ${out.h}` : ''
          el.style.display = out ? '' : 'none'
        }

        // Everything in a pane that depends on which slot is showing: the slot
        // buttons, the resize mark, the name box, and for video the readings
        // taken off the file. An empty slot has nothing to resize, so its
        // checkbox is dead and any mark it still carries is dropped.
        function syncPane(kind) {
          const n   = active[kind]
          const has = !!selOf(kind, n)?.value
          if (!has) {
            store[kind][n].use_for_dim = false
            if (kind === 'images') store.images[n].force_div_by = false
          }
          syncSlots(kind)
          const dim = q(`#daz-em-${kind}-dim`)
          if (dim) {
            dim.checked      = store[kind][n].use_for_dim
            dim.disabled     = !has
            dim.style.cursor = has ? 'pointer' : 'not-allowed'
            dim.parentElement.style.opacity = has ? '' : '0.45'
          }
          syncResized(kind)
          const nm = q(`#daz-em-${kind}-name`)
          if (nm) {
            nm.value    = store[kind][n].name
            nm.disabled = !has
            nameShown[kind] = true
          }
          if (kind === 'images') { syncImageSize(); return }
          if (kind !== 'videos') return
          const st  = store.videos[n]
          const fps = q('#daz-em-videos-fps')
          const fr  = q('#daz-em-videos-frames')
          const sz  = q('#daz-em-videos-size')
          // Trailing zeros off a rate that is whole: 30 fps, not 30.00 fps.
          if (fps) fps.textContent = st.fps ? `${+st.fps.toFixed(2)} fps` : '\u2014'
          if (fr)  fr.textContent  = st.frames ? `${st.frames} frames` : '\u2014'
          if (sz)  sz.textContent  = st.width && st.height ? `${st.width} x ${st.height}` : '\u2014'
          const aud = q('#daz-em-videos-aud')
          if (aud) {
            aud.checked      = st.include_audio
            aud.disabled     = !has
            aud.style.cursor = has ? 'pointer' : 'not-allowed'
            aud.parentElement.style.opacity = has ? '' : '0.45'
          }
          // What the box hands on for a clip with no track is silence, and it
          // says so — but only once the probe has answered.
          const audLbl = q('#daz-em-videos-aud-lbl')
          if (audLbl) audLbl.textContent =
            st.probed && !st.hasAudio ? 'Include silence' : 'Include audio'
          syncRange()
        }

        function showTab(kind) {
          if (kind !== 'videos') pauseVideos()
          if (kind !== 'audios') stopAudio()
          qa('[data-em-tab]').forEach(b =>
            b.setAttribute('style', b.dataset.emTab === kind ? emTabOn : emTabOff))
          qa('[data-em-pane]').forEach(p => {
            p.style.display = p.dataset.emPane === kind ? '' : 'none'
          })
        }

        function showSlot(kind, n) {
          if (kind === 'videos') pauseVideos()
          stashName(kind)
          active[kind] = n
          for (let i = 1; i <= EM_SLOTS[kind]; i++) {
            const sel  = selOf(kind, i)
            const prev = q(`[data-em-prev="${kind}:${i}"]`)
            if (sel)  sel.style.display  = i === n ? '' : 'none'
            // 'flex' rather than '': the layer centres what is in it.
            if (prev) prev.style.display = i === n ? 'flex' : 'none'
          }
          if (kind === 'videos') mountVideos()
          syncPane(kind)
        }

        function showImage(n, filename) {
          // Slot 1 is the reference image; its preview is the panel's own.
          if (n === 1) { updatePreview(filename); return }
          const img = q(`#daz-em-images-${n}-img`)
          const ph  = q(`#daz-em-images-${n}-ph`)
          if (img) {
            img.src = filename ? api.apiURL(`/view?filename=${encodeURIComponent(filename)}&type=input`) : ''
            img.style.display = filename ? 'block' : 'none'
          }
          if (ph) ph.style.display = filename ? 'none' : ''
        }

        // The rate, the frame count and the frame size all come off the file —
        // the browser reports none of them reliably, and a slot that is not the
        // one on screen has no stream to ask anyway — so this asks the same
        // endpoint the Sound Mixer uses. All three are the file's own, so they
        // are read again on every pick rather than carried in the take.
        async function probeVideo(n, filename) {
          const st = store.videos[n]
          st.fps = st.frames = st.width = st.height = 0
          st.hasAudio = st.probed = false
          if (filename) {
            try {
              const r = await api.fetchApi(
                `/daz/sound-mixer/video-info?filename=${encodeURIComponent(filename)}`)
              if (!r.ok) throw new Error(r.statusText)
              const info = await r.json()
              st.fps    = Math.max(0, Number(info.fps) || 0)
              st.frames = Math.max(0, Math.round(Number(info.frame_count) || 0))
              st.width  = Math.max(0, Math.round(Number(info.width)  || 0))
              st.height = Math.max(0, Math.round(Number(info.height) || 0))
              // Which the checkbox offers, audio or silence. Set only on an
              // answer, so a probe that failed leaves the question open rather
              // than saying no.
              st.hasAudio = !!info.has_audio
              st.probed   = true
            } catch (err) {
              console.warn(`[DAZ TOOLS] ${cfg.nodeDataName}: could not read '${filename}'`, err)
            }
          }
          // The frame size is one of the dropdown's labels, and this is the only
          // place it arrives — for the slot on screen and the one behind it.
          dimsCtl.refresh()
          if (n === active.videos) {
            syncPane('videos')
            // The rate only arrives here, and the in-point cannot be worked out
            // without it — so the seek the mount asked for is made now, whether
            // or not the element's own metadata beat this to it.
            seekToRangeStart()
          }
        }

        function showVideo(n, filename) {
          const ph = q(`#daz-em-videos-${n}-ph`)
          if (ph) ph.style.display = filename ? 'none' : ''
          // Re-picking the file a slot already had leaves the src untouched, so
          // the stop has to be asked for rather than left to mountVideos.
          pauseVideos()
          mountVideos()
          probeVideo(n, filename)
        }

        // ── audio playback ──────────────────────────────────────────────────
        // One player for the pane. Each line's glyph is a toggle, and starting
        // one line stops any other, so the line showing the stop glyph is always
        // the one being heard.
        let audioEl = null
        let audioOn = 0

        function syncAudioBtns() {
          for (let n = 1; n <= EM_SLOTS.audios; n++) {
            const b = q(`[data-em-play="${n}"]`)
            if (!b) continue
            const on = audioOn === n
            b.textContent   = on ? '\u25a0' : '\u25b6'
            b.title         = on ? 'Stop' : 'Play'
            b.style.opacity = selOf('audios', n)?.value ? '' : '0.45'
          }
        }

        function stopAudio() {
          if (audioEl) { try { audioEl.pause() } catch (e) {} }
          audioEl = null
          audioOn = 0
          syncAudioBtns()
        }

        function toggleAudio(n) {
          const playing = audioOn === n
          stopAudio()
          const file = selOf('audios', n)?.value
          if (playing || !file) return
          const el = new Audio(api.apiURL(`/view?filename=${encodeURIComponent(file)}&type=input`))
          audioEl = el
          el.addEventListener('ended', stopAudio)
          audioOn = n
          syncAudioBtns()
          el.play().catch(err => {
            console.warn(`[DAZ TOOLS] ${cfg.nodeDataName}: audio playback failed`, err)
            stopAudio()
          })
        }

        // The audio lines have no slot to switch, so this is their syncPane: the
        // number, the name box and the glyph, all read off what is picked.
        function syncAudio() {
          for (let n = 1; n <= EM_SLOTS.audios; n++) {
            const has  = !!selOf('audios', n)?.value
            const chip = q(`[data-em-chip="audios:${n}"]`)
            const nm   = q(`#daz-em-audios-${n}-name`)
            if (chip) chip.setAttribute('style', emChipStyle(has))
            if (nm)   nm.disabled = !has
            if (!has && audioOn === n) stopAudio()
          }
          syncAudioBtns()
        }

        // Programmatic writes go back through the select's own change event, so
        // the preview, the dimensions controller and the panel's dirty flag all
        // hear about them exactly as they would from a click.
        function fire(sel) {
          sel?.dispatchEvent(new Event('change', { bubbles: true }))
        }

        async function uploadInput(file, btnSel) {
          const btn    = q(btnSel)
          const errDiv = q('#daz-save-error')
          if (btn) { btn.textContent = 'Uploading\u2026'; btn.disabled = true }
          if (errDiv) errDiv.textContent = ''
          let name = ''
          try {
            const fd = new FormData()
            fd.append('image', file)
            fd.append('type', 'input')
            const r = await api.fetchApi('/upload/image', { method: 'POST', body: fd })
            if (!r.ok) throw new Error(r.statusText)
            name = (await r.json()).name
            delete folderFiles['input']
          } catch (err) {
            if (errDiv) errDiv.textContent = `Upload failed: ${esc(err.message)}`
          }
          if (btn) { btn.textContent = 'Upload\u2026'; btn.disabled = false }
          return name
        }

        // ── listeners ───────────────────────────────────────────────────────
        qa('[data-em-tab]').forEach(b =>
          b.addEventListener('click', () => showTab(b.dataset.emTab)))
        qa('[data-em-slot]').forEach(b => b.addEventListener('click', () => {
          const [kind, n] = b.dataset.emSlot.split(':')
          showSlot(kind, Number(n))
        }))

        // syncPane drops the mark when the slot it is on loses its file, and
        // the Dimensions box is named after that mark, so it is told either way.
        // "force div by" was ticked for the file that was there, so any new
        // file, or none, starts without it.
        for (let n = 1; n <= EM_SLOTS.images; n++) {
          selOf('images', n)?.addEventListener('change', e => {
            store.images[n].force_div_by = false
            if (n > 1) showImage(n, e.target.value)
            syncPane('images')
            dimsCtl.refresh()
          })
        }
        for (let n = 1; n <= EM_SLOTS.videos; n++) {
          selOf('videos', n)?.addEventListener('change', e => {
            // A window measured against one clip means nothing on another, so
            // picking, uploading or clearing hands the handles back the
            // whole of whatever is now in the slot.
            store.videos[n].start_frame = 0
            store.videos[n].cap_frames  = 0
            // A new clip comes in with its sound, whatever the last one was set to.
            store.videos[n].include_audio = true
            showVideo(n, e.target.value)
            syncPane('videos')
            dimsCtl.refresh()
          })
        }
        // A still's size can only be read once the element has decoded, and the
        // slot that just loaded may not be the one on screen — syncImageSize
        // asks the active slot either way, and every button is recoloured.
        qa('[data-em-prev^="images:"] img').forEach(img =>
          img.addEventListener('load', () => {
            syncSlots('images'); syncImageSize(); syncResized('images')
          }))
        ;['images', 'videos'].forEach(kind => {
          q(`#daz-em-${kind}-name`)?.addEventListener('input', () => {
            stashName(kind)
            dimsCtl.refresh()
          })
        })
        for (let n = 1; n <= EM_SLOTS.audios; n++) {
          selOf('audios', n)?.addEventListener('change', syncAudio)
          q(`[data-em-play="${n}"]`)?.addEventListener('click', () => toggleAudio(n))
        }

        // Each slot's own mark now, so ticking one says nothing about the rest.
        ;['images', 'videos'].forEach(kind => {
          q(`#daz-em-${kind}-dim`)?.addEventListener('change', e => {
            store[kind][active[kind]].use_for_dim = e.target.checked
            syncResized(kind)
          })
        })
        q('#daz-em-images-force')?.addEventListener('change', e => {
          store.images[active.images].force_div_by = e.target.checked
          syncSlots('images')
          syncImageSize()
          syncResized('images')
          // A forced still measures smaller as a dimensions reference too.
          dimsCtl.refresh()
        })
        q('#daz-em-videos-aud')?.addEventListener('change', e => {
          store.videos[active.videos].include_audio = e.target.checked
        })

        // Click the preview to play or pause it — but not when the click landed
        // on one of the controls floating over it.
        q('#daz-em-videos-box')?.addEventListener('click', e => {
          if (e.target.closest('[data-em-ctl]')) return
          if (!activeVideo()?.getAttribute('src')) return
          wantPlaying = !wantPlaying
          if (wantPlaying) holdInRange()
          applyPlayState()
        })

        // Looped by rewinding on 'ended' rather than with the loop attribute,
        // as the mixer does: the wrap-around then goes through the same single
        // in-flight play() as a click, instead of the element restarting itself
        // underneath one.
        qa('[data-em-prev^="videos:"] video').forEach(v => {
          v.addEventListener('ended', () => {
            if (!wantPlaying || v !== activeVideo()) return
            seekToRangeStart()
            applyPlayState()
          })
          // The out-point is nearly always short of the end of the file, so the
          // wrap is a seek at the boundary rather than the 'ended' above.
          v.addEventListener('timeupdate', () => {
            if (v === activeVideo()) holdInRange()
          })
          // A file that has only just mounted has no duration to seek within
          // until this, and the range is what the preview should be showing.
          v.addEventListener('loadedmetadata', () => {
            if (v === activeVideo()) seekToRangeStart()
          })
        })

        // A drag fires neither input nor change, which is what the panel
        // watches to know it has unsaved work, so the track says so itself.
        const track = q('#daz-em-videos-track')
        track?.addEventListener('pointerdown', e => {
          // Belt to the row's braces: a press that is not defaulted can still
          // start a drag of the browser's own, and it is the pointerup that
          // gets swallowed when it does.
          e.preventDefault()
          if (store.videos[active.videos].frames < 2) return
          // Scrubbing frame by frame while the clip runs is two things pulling
          // at one playhead, and it shows. The press stops playback the way a
          // click on the preview would, and leaves it stopped.
          wantPlaying = false
          applyPlayState()
          const [a, b] = rangeAB(store.videos[active.videos])
          const f = frameAtX(e.clientX)
          dragHandle = e.target?.dataset?.emHandle
            || (Math.abs(f - a) <= Math.abs(f - b) ? 'a' : 'b')
          try { track.setPointerCapture(e.pointerId) } catch (err) {}
          dragRange(e)
        })
        track?.addEventListener('pointermove', dragRange)
        // lostpointercapture is in the list so a press that somehow loses the
        // pointer without a pointerup still ends the drag — a dragHandle left
        // set would hold the playhead hostage for the rest of the session.
        ;['pointerup', 'pointercancel', 'lostpointercapture'].forEach(ev => track?.addEventListener(ev, e => {
          if (!dragHandle) return
          dragHandle = null
          try { track.releasePointerCapture(e.pointerId) } catch (err) {}
          // The drag has let go of the playhead: put it back inside the window
          // if the range it just set has left it outside.
          holdInRange()
          track.dispatchEvent(new Event('input', { bubbles: true }))
        }))

        q('#daz-em-videos-upload-btn')?.addEventListener('click', () =>
          q('#daz-em-videos-upload-input')?.click())
        q('#daz-em-videos-upload-input')?.addEventListener('change', async e => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (!file) return
          const name = await uploadInput(file, '#daz-em-videos-upload-btn')
          if (!name) return
          const fresh = await getFolderFiles('input')
          const sel   = selOf('videos', active.videos)
          if (sel) sel.innerHTML = selOptMedia('videos', fresh, name)
          fire(sel)
        })
        q('#daz-em-videos-clear')?.addEventListener('click', () => {
          const sel = selOf('videos', active.videos)
          if (sel) sel.value = ''
          fire(sel)
        })

        // The audio lines past the first, mirroring it — the first is the take's
        // own audio_path and keeps its original handlers.
        for (let n = 2; n <= EM_SLOTS.audios; n++) {
          const an = `#daz-em-audios-${n}`
          q(`${an}-upload-btn`)?.addEventListener('click', () => q(`${an}-upload-input`)?.click())
          q(`${an}-upload-input`)?.addEventListener('change', async e => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (!file) return
            const name = await uploadInput(file, `${an}-upload-btn`)
            if (!name) return
            const fresh = await getFolderFiles('input')
            const sel   = selOf('audios', n)
            if (sel) sel.innerHTML = selOptMedia('audios', fresh, name)
            fire(sel)
          })
          q(`${an}-clear`)?.addEventListener('click', () => {
            const sel = selOf('audios', n)
            if (sel) sel.value = ''
            fire(sel)
          })
        }

        // What the Dimensions box's reference dropdown is filled from: every
        // filled image and video slot, with the size the panel has managed to
        // read for it. A still carries its size on the decoded element; a clip's
        // came off the probe and is in the store. Either is 0 until it arrives,
        // and the dropdown simply leaves the size off the label until it does.
        // In place before the first refresh below, and asked on every sync of
        // that box rather than held, so picks and clears move it.
        panel._dazDimList = () => {
          syncIds()
          const out = []
          for (const kind of ['images', 'videos']) {
            for (let n = 1; n <= EM_SLOTS[kind]; n++) {
              const file = selOf(kind, n)?.value || ''
              if (!file) continue
              const st     = store[kind][n]
              const [w, h] = slotSize(kind, n)
              // Straight off the store, which the name box writes on every
              // keystroke, so the label follows what is being typed.
              out.push({ id: st.id, kind, slot: n, file, name: st.name, w, h,
                         force: kind === 'images' && st.force_div_by ? imageDivisor : 0 })
            }
          }
          return out
        }

        // The dimensions box changes the rule without touching a slot, so it
        // reaches the readings through here. Both panes: the one off screen is
        // painted too, so switching tabs shows what is already right.
        panel._dazSyncResized = () => { syncResized('images'); syncResized('videos') }

        // ── first paint ─────────────────────────────────────────────────────
        showTab('images')
        showSlot('images', 1)
        showSlot('videos', 1)
        // No element in the markup carries a src — a slot is pointed at its file
        // from here — so every slot is painted, not only the one on screen.
        // Without this the slots behind the buttons come up empty on a reopen
        // even though their picker shows the file.
        for (let n = 1; n <= EM_SLOTS.images; n++) showImage(n, selOf('images', n)?.value || '')
        for (let n = 1; n <= EM_SLOTS.videos; n++) showVideo(n, selOf('videos', n)?.value || '')
        // Both audio name boxes are on screen at once, so they are filled here
        // and read straight back out on save rather than stashed on a switch.
        for (let n = 1; n <= EM_SLOTS.audios; n++) {
          const nm = q(`#daz-em-audios-${n}-name`)
          if (nm) nm.value = store.audios[n].name
        }
        syncAudio()
        dimsCtl.refresh()

        return {
          // The audio player is an Audio object rather than an element in the
          // panel, so closing the panel does not silence it — the panel says so.
          stopAudio,
          // Both shared buttons live in the images pane and were wired for the
          // reference image alone; these put them on whichever slot is showing.
          putImage(files, name) {
            const sel = selOf('images', active.images)
            if (sel) sel.innerHTML = selOptMedia('images', files, name)
            fire(sel)
            return true
          },
          clearImage() {
            const sel = selOf('images', active.images)
            if (sel) sel.value = ''
            fire(sel)
            return true
          },
          // The half of the payload the per-class builders know nothing about.
          // An empty slot is left out entirely rather than saved as a blank row.
          collect() {
            stashName('images')
            stashName('videos')
            syncIds()
            const nameOf = (kind, n) => kind === 'audios'
              ? (q(`#daz-em-audios-${n}-name`)?.value || '')
              : store[kind][n].name
            const out = { images: [], videos: [], audios: [] }
            for (const kind of EM_KINDS) {
              for (let n = 1 + EM_ROOT[kind]; n <= EM_SLOTS[kind]; n++) {
                const file = selOf(kind, n)?.value || ''
                if (!file) continue
                const st  = store[kind][n]
                const row = { name: nameOf(kind, n), order: n - EM_ROOT[kind],
                              [EM_PATH_KEY[kind]]: file }
                if (kind === 'videos') {
                  row.start_frame   = st.start_frame
                  row.cap_frames    = st.cap_frames
                  row.include_audio = st.include_audio
                }
                if (kind === 'audios') {
                  row.from_video  = st.from_video
                } else {
                  row.id          = st.id
                  row.use_for_dim = st.use_for_dim
                }
                if (kind === 'images') row.force_div_by = st.force_div_by
                out[kind].push(row)
              }
            }
            return {
              // Slot 1 of images and of audios is the take's own image_path and
              // audio_path, so what belongs to those goes inside them rather
              // than into a row.
              rootImage: { name: nameOf('images', 1), id: store.images[1].id,
                           use_for_dim: store.images[1].use_for_dim,
                           force_div_by: store.images[1].force_div_by },
              rootAudio: { name: nameOf('audios', 1),
                           path: selOf('audios', 1)?.value || '',
                           from_video: store.audios[1].from_video },
              extended_media: out,
            }
          },
        }
      }

      // Helpers object passed to per-class config functions
      const h = {
        esc, fName, fValue, fText, fPath, fFile, fType, fRandomize,
        fFlagLabel, fFlagValue, fCustomValue, fNote, loraEnabled,
        row, rowPair, rowNote, rowPairLora, rowDiv, disp, trunc,
        box, selOpt, selOptImg, selOptAudio, unetRow, durationRow, dimensionsRows, sizeRow,
        fs, ns, tas, lbl, rw, cb,
      }

      // ── Convenience wrappers for per-class functions ───────────────────────

      function renderDetailHtml(data, extra) { return renderDetailHtmlFn(data, h, extra) }
      function updateOutputLabels(node, data) { return updateOutputLabelsFn(node, data, h) }
      function buildModelsHtml(folderMap, data) { return buildModelsHtmlFn(folderMap, data, h) }
      function buildDimsHtml(data) { return buildDimsHtmlFn(data, h) }
      // A save replaces image_path and audio_path whole, and a class builder puts
      // only the picker's path in each. Every other field they hold — the name,
      // and whatever a hand-edited file adds beside it — would go with the
      // replacement, so what was loaded is laid down first and the builder's path
      // over the top.
      function buildPayload(wrap) {
        const base = buildPayloadFn(wrap)
        const root = wrap?._dazRootMedia || {}
        const out  = { ...base }
        out.state  = wrap?.querySelector('#daz-state-final')?.checked ? 'final'
                   : wrap?.querySelector('#daz-state-candidate')?.checked ? 'candidate'
                   : 'draft'
        for (const key of ['image_path', 'audio_path']) {
          if (key in base) out[key] = { ...(root[key] || {}), ...base[key] }
        }
        // The media box owns fields no per-class builder knows about either, so
        // its controller — stashed on the panel — adds them on the way out. Image
        // slot 1's dim flag is one of them, and belongs inside the image_path
        // just assembled.
        const em = wrap?._dazEmCtl?.collect()
        if (!em) return out
        const { rootImage, rootAudio, ...rest } = em
        const merged = {
          ...out, ...rest,
          image_path: { ...(out.image_path || {}), ...rootImage },
        }
        // Only where the class has one: a name must not conjure the field. The
        // path goes on too, because a line pointed at a video puts the reference
        // in the picker and the class builder would otherwise save that as a path.
        if ('audio_path' in out) {
          merged.audio_path = { ...out.audio_path, ...rootAudio }
        }
        return merged
      }

      // Shared lora rows builder — uses normalized daz-lora-N IDs (hyphen)
      function buildLorasHtml(loraFiles, data) {
        const loras = data.loras ?? {}
        const rows  = loraLabels.map((label, i) => {
          const n    = i + 1
          const key  = `lora_${n}`
          const lora = loras[key]
          return `<div style="display:flex;align-items:center;gap:4px;margin-bottom:3px">
            <span style="color:#888;font-size:10px;width:${loraLabelWidth};flex-shrink:0">${label}</span>
            <select id="daz-lora-${n}" style="flex:1;background:#111;color:#ddd;border:1px solid #555;
              border-radius:4px;font-size:11px;font-family:monospace;padding:1px 3px;min-width:0">
              ${selOpt(loraFiles, fName(lora))}
            </select>
            <input type="number" id="daz-lora-${n}-strength" step="0.01" min="0"
              value="${lora?.strength ?? 1.0}"
              style="width:44px;flex-shrink:0;${ns};padding:1px 3px">
            <input type="checkbox" id="daz-lora-${n}-enabled"${loraEnabled(lora) ? ' checked' : ''}
              style="flex-shrink:0;width:13px;height:13px;cursor:pointer;accent-color:#54af7b">
          </div>`
        }).join('')
        return rows + `
          <div style="display:flex;justify-content:flex-end;margin-top:3px">
            <button id="daz-loras-clear" style="${cb}">clear</button>
          </div>`
      }

      // ── Use mode ──────────────────────────────────────────────────────────

      function renderUseMode(node, data) {
        node[keys.editMode] = false
        const wrap = node[keys.wrap]
        if (!wrap) return
        wrap.style.height = PANEL_H + 'px'

        if (!(node._dazAllConfigs || []).length) {
          wrap.innerHTML = `
            <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;
                        height:100%;gap:14px;font-family:monospace">
              <p style="font-size:13px;color:#888;margin:0;text-align:center">
                No configuration available.<br>Create one.
              </p>
              <button id="daz-create-first-btn"
                style="font-size:12px;padding:4px 18px;background:#000;color:#cde;
                       border:1px solid #2a8050;border-radius:3px;cursor:pointer">Create</button>
            </div>`
          wrap.querySelector('#daz-create-first-btn')?.addEventListener('click', () => enterEditForm(node, true))
          node.setDirtyCanvas(true, true)
          return
        }

        wrap.innerHTML = `
          <div style="display:flex;justify-content:space-between;padding:0 6px 4px">
            <button id="daz-new-btn"
              style="font-family:monospace;font-size:12px;padding:2px 10px;
                     background:#000000;color:#ffffff;border:1px solid #54af7b;
                     border-radius:3px;cursor:pointer">New Scene</button>
            <div style="display:flex;gap:6px">
            <button id="daz-new-take-btn"
              style="font-family:monospace;font-size:12px;padding:2px 10px;
                     background:#000000;color:#ffffff;border:1px solid #54af7b;
                     border-radius:3px;cursor:pointer">New/Duplicate Take</button>
            <button id="daz-edit-btn"
              style="font-family:monospace;font-size:12px;padding:2px 10px;
                     background:#000000;color:#ffffff;border:1px solid #666;
                     border-radius:3px;cursor:pointer">Edit Take</button>
            </div>
          </div>
          ${renderDetailHtml(data, {
            showMovie:  _configFiles.length > 1,
            movieLabel: fileLabelName(node._dazConfigFileWidget?.value),
            sceneLabel: node.widgets?.find(w => w.name === 'scene')?.value || '',
            takeLabel:  node._dazVersionWidget?.value || '',
          })}
          <div style="padding:4px 8px 6px">
            <button id="daz-prompt-editor-btn"
              style="font-family:monospace;font-size:11px;padding:3px 10px;width:100%;
                     background:#000000;color:#ddd;border:1px solid #54af7b;
                     border-radius:3px;cursor:pointer">Prompt Editor</button>
          </div>
          <div id="daz-run-take"
            style="display:none;padding:0 8px 6px;font-family:monospace;font-size:11px;line-height:1.4"></div>
          <div id="daz-run-status"
            style="display:none;padding:0 8px 6px;font-family:monospace;font-size:11px;line-height:1.4"></div>
        `
        wrap.querySelector('#daz-new-btn')?.addEventListener('click', () => enterEditForm(node, true))
        wrap.querySelector('#daz-new-take-btn')?.addEventListener('click', () => enterEditForm(node, false, true))
        wrap.querySelector('#daz-edit-btn')?.addEventListener('click', () => enterEditForm(node, false))
        wrap.querySelector('#daz-prompt-editor-btn')?.addEventListener('click', () => openPromptEditorFromUse(node))
        wrap.querySelector('#daz-use-preview-btn')?.addEventListener('click', () => {
          const filename = fPath(data.image_path).split(/[\\/]/).pop()
          if (filename) showImagePreview(filename)
        })
        wrap.querySelector('#daz-use-audio-play-btn')?.addEventListener('click', () => {
          const filename = fPath(data.audio_path).split(/[\\/]/).pop()
          if (filename) playAudio(filename)
        })

        // Lora enabled toggles
        const loraKeys = Array.from({length: useModeLoraCount}, (_, i) => `lora_${i + 1}`)
        loraKeys.forEach((key, i) => {
          wrap.querySelector(`#daz-use-lora-${i + 1}`)?.addEventListener('change', async (e) => {
            const detail = node[keys.detail]
            if (!detail) return
            if (!detail.loras) detail.loras = {}
            const val    = detail.loras[key]
            const oldVal = val && typeof val === 'object' ? { ...val } : val
            if (val && typeof val === 'object') {
              val.enabled = e.target.checked
            } else {
              detail.loras[key] = { name: fName(val), enabled: e.target.checked, strength: 1.0 }
            }
            const span = e.target.nextElementSibling
            if (span) span.style.color = e.target.checked ? '#ddd' : '#666'
            updateOutputLabels(node, detail)
            node.setDirtyCanvas(true, true)
            const cw = node.widgets?.find(w => w.name === 'scene')
            const label = cw?.value
            if (!label || label === '(no configs)') return
            try {
              const r = await api.fetchApi('/daz/workflow-config-save', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  label, class: CLASS, file: currentFile(node), new_name: detail.name || '',
                  version: node._dazCurrentVersion || '1', save_mode: 'current',
                  loras: { [key]: detail.loras[key] },
                }),
              })
              const result = await r.json()
              if (!r.ok || result.error) throw new Error(result.error || r.statusText)
              await reloadNodeConfigs(node)
              syncWidget(node)
              if (cw) cw.value = result.label
            } catch (err) {
              detail.loras[key] = oldVal
              e.target.checked = loraEnabled(oldVal)
              if (span) span.style.color = loraEnabled(oldVal) ? '#ddd' : '#666'
              updateOutputLabels(node, detail)
              node.setDirtyCanvas(true, true)
              console.warn(`[DAZ TOOLS] ${cfg.nodeDataName}: could not save lora enabled state`, err)
            }
          })
        })

        // Seed randomize toggle
        wrap.querySelector('#daz-use-seed-randomize')?.addEventListener('change', async (e) => {
          const detail = node[keys.detail]
          if (!detail) return
          const oldDetailSeed = detail.seed
          const seed = oldDetailSeed && typeof oldDetailSeed === 'object' ? oldDetailSeed : { value: 0 }
          detail.seed = { ...seed, randomize: e.target.checked }
          updateOutputLabels(node, detail)
          node.setDirtyCanvas(true, true)
          const cw = node.widgets?.find(w => w.name === 'scene')
          const label = cw?.value
          if (!label || label === '(no configs)') return
          try {
            const r = await api.fetchApi('/daz/workflow-config-save', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                label, class: CLASS, file: currentFile(node), new_name: detail.name || '',
                version: node._dazCurrentVersion || '1', save_mode: 'current',
                seed: detail.seed,
              }),
            })
            const result = await r.json()
            if (!r.ok || result.error) throw new Error(result.error || r.statusText)
            await reloadNodeConfigs(node)
            syncWidget(node)
            if (cw) cw.value = result.label
          } catch (err) {
            detail.seed = oldDetailSeed
            e.target.checked = fRandomize(oldDetailSeed)
            updateOutputLabels(node, detail)
            node.setDirtyCanvas(true, true)
            console.warn(`[DAZ TOOLS] ${cfg.nodeDataName}: could not save seed randomize`, err)
          }
        })

        // Flag toggles
        ;[['flag_1', 'daz-use-flag-1'], ['flag_2', 'daz-use-flag-2']].forEach(([flagKey, id]) => {
          wrap.querySelector(`#${id}`)?.addEventListener('change', async (e) => {
            const detail = node[keys.detail]
            if (!detail) return
            if (!detail.flags) detail.flags = {}
            const oldFlagEntry = detail.flags[flagKey] ? { ...detail.flags[flagKey] } : null
            if (!detail.flags[flagKey]) detail.flags[flagKey] = { label: flagKey.replace('_', ' '), value: false }
            detail.flags[flagKey].value = e.target.checked
            updateOutputLabels(node, detail)
            node.setDirtyCanvas(true, true)
            const cw = node.widgets?.find(w => w.name === 'scene')
            const label = cw?.value
            if (!label || label === '(no configs)') return
            try {
              const r = await api.fetchApi('/daz/workflow-config-save', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  label, class: CLASS, file: currentFile(node), new_name: detail.name || '',
                  version: node._dazCurrentVersion || '1', save_mode: 'current',
                  flags: { [flagKey]: detail.flags[flagKey] },
                }),
              })
              const result = await r.json()
              if (!r.ok || result.error) throw new Error(result.error || r.statusText)
              await reloadNodeConfigs(node)
              syncWidget(node)
              if (cw) cw.value = result.label
            } catch (err) {
              if (oldFlagEntry !== null) detail.flags[flagKey] = oldFlagEntry
              else delete detail.flags[flagKey]
              e.target.checked = oldFlagEntry !== null ? oldFlagEntry.value : false
              updateOutputLabels(node, detail)
              node.setDirtyCanvas(true, true)
              console.warn(`[DAZ TOOLS] ${cfg.nodeDataName}: could not save flag`, err)
            }
          })
        })

        paintRunStatus(node)
        updateOutputLabels(node, data)
        node.setDirtyCanvas(true, true)
      }

      // What the last run of this node said: the error it stopped on, in red,
      // and the warnings it carried on with, in yellow — the same text the
      // console got. Kept per scene and take, so picking another one does not
      // show the last run's words against it.
      function setRunStatus(node, patch) {
        const scene = node.widgets?.find(w => w.name === 'scene')?.value || ''
        const take  = String(node._dazCurrentVersion || '')
        const prev  = node._dazRunStatus
        const same  = prev && prev.scene === scene && prev.take === take
        node._dazRunStatus = { scene, take, errors: same ? prev.errors : [],
                               warnings: same ? prev.warnings : [], ...patch }
        paintRunStatus(node)
      }

      function paintRunStatus(node) {
        const el = node[keys.wrap]?.querySelector('#daz-run-status')
        if (!el) return
        const st    = node._dazRunStatus
        const scene = node.widgets?.find(w => w.name === 'scene')?.value || ''
        const here  = st && st.scene === scene && st.take === String(node._dazCurrentVersion || '')
        const lines = here ? [...st.errors.map(m => ['#e06c6c', '\u2716 ' + m]),
                              ...st.warnings.map(m => ['#d8b13a', '\u26a0 ' + m])] : []
        el.innerHTML = lines.map(([color, m]) =>
          `<div style="color:${color};white-space:pre-wrap;word-break:break-word">${esc(m)}</div>`).join('')
        el.style.display = lines.length ? '' : 'none'
        paintRunTake(node)
      }

      // The take the node last loaded, as the run received it, whatever the
      // dropdowns show now.
      function paintRunTake(node) {
        const el = node[keys.wrap]?.querySelector('#daz-run-take')
        if (!el) return
        const rt = node._dazRunTake
        el.innerHTML = rt ? (rt.running
          ? `<span style="color:#54af7b">Running : ${esc(rt.take)}</span>`
          : `<span style="color:#999">Last run: ${esc(rt.take)}</span>`) : ''
        el.style.display = rt ? '' : 'none'
      }

      async function loadDetail(node, label, version = null) {
        if (!node[keys.wrap]) return
        if (node[keys.editMode]) return
        if (!label || label === '(no configs)') {
          node[keys.wrap].innerHTML =
            '<p style="font-family:monospace;font-size:12px;color:#555;padding:8px">Select a config to preview.</p>'
          return
        }
        node[keys.wrap].innerHTML =
          '<p style="font-family:monospace;font-size:12px;color:#555;padding:8px">Loading…</p>'
        try {
          const ver = rawVersion(version ?? node._dazCurrentVersion ?? node._dazVersionWidget?.value ?? '1')
          const url = configsUrl(node,
            `/daz/workflow-config-detail?class=${encodeURIComponent(CLASS)}&label=${encodeURIComponent(label)}&version=${encodeURIComponent(ver)}`)
          const resp = await api.fetchApi(url)
          if (!resp.ok) throw new Error(resp.statusText)
          const data = await resp.json()
          if ('_source_file' in data) {
            const correctFile = data._source_file || null
            node._dazConfigFile = correctFile
            if (node._dazConfigFileWidget) {
              const cf = _configFiles.find(f => f.file === correctFile)
              node._dazConfigFileWidget.value = cf ? fileLabel(cf) : '(default)'
            }
            delete data._source_file
            await reloadNodeConfigs(node)
            syncWidget(node)
          }
          if (data.version && node._dazVersionWidget) {
            const rawVer     = String(data.version)
            const matchDisp  = node._dazVersionWidget.options.values.find(d => rawVersion(d) === rawVer)
            const displayVal = matchDisp ?? rawVer
            if (!matchDisp) {
              node._dazVersionWidget.options.values = [...node._dazVersionWidget.options.values, displayVal]
            }
            node._dazVersionWidget.value = displayVal
            node._dazCurrentVersion = rawVer
          }
          node[keys.detail] = data
          renderUseMode(node, data)
        } catch (e) {
          node[keys.wrap].innerHTML =
            `<p style="font-family:monospace;font-size:12px;color:#f88;padding:8px">Error: ${esc(e.message)}</p>`
        }
        node.setDirtyCanvas(true, true)
      }

      // ── Floating edit panel ───────────────────────────────────────────────

      // newTake: open the current take as the starting point for a new take in
      // the same scene — every save from this panel adds a take, never overwrites.
      async function enterEditForm(node, isNew = false, newTake = false) {
        if (node[keys.editMode]) return
        node[keys.editMode] = true

        let folderResults
        try {
          folderResults = await Promise.all(folderNames.map(getFolderFiles))
        } catch (e) {
          node[keys.editMode] = false
          console.warn(`[DAZ TOOLS] ${cfg.nodeDataName}: could not load folder files for edit panel`, e)
          return
        }
        const folderMap  = Object.fromEntries(folderNames.map((name, i) => [name, folderResults[i]]))
        const inputFiles = folderMap.input || []
        const loraFiles  = folderMap.loras  || []

        node._dazEditPanelDirty = false

        const data      = isNew ? {} : (node[keys.detail] || {})
        const imageName = fPath(data.image_path).split(/[\\/]/).pop() || ''
        const audioName = fPath(data.audio_path).split(/[\\/]/).pop() || ''
        const posType   = fType(data.positive_prompt)
        const masterPos = fPosition(data.master_prompt)
        const curVer    = isNew ? '1' : (node._dazCurrentVersion || data.version || '1')
        const uid       = `${uidPrefix}${node.id || Math.random().toString(36).slice(2, 7)}`

        // Initial Default-button disabled state, before the user can touch the
        // Type dropdown — recomputed live by updateDefaultButtonsState() below.
        const initialWorkflowType   = data.type || ''
        const masterDefaultDisabled = !resolveTypedDefault(cfg.defaultMasterPrompt, initialWorkflowType)
        const trailDefaultDisabled  = !resolveTypedDefault(cfg.defaultTrailPrompt,  initialWorkflowType)
        const negDefaultDisabled    = !cfg.defaultNegativePrompt

        function defaultBtnHtml(id, disabled) {
          return `<button id="${id}"${disabled ? ' disabled' : ''}
            style="${cb};opacity:${disabled ? 0.4 : 1};cursor:${disabled ? 'default' : 'pointer'}">default</button>`
        }

        // ── Reference media box ───────────────────────────────────────────
        // Three panes behind three tabs, one visible slot per pane. Image slot
        // 1 and audio slot 1 are the take's own image_path / audio_path and so
        // keep their original ids; the rest are extended_media rows. The Image
        // class carries no extra media and gets the plain single-image box it
        // always had.
        const emData = (data.extended_media && typeof data.extended_media === 'object')
          ? data.extended_media : {}

        function emRow(kind, order) {
          const list = Array.isArray(emData[kind]) ? emData[kind] : []
          return list.find(r => r && Number(r.order) === order) || {}
        }

        // The file a slot points at, for the root slots and the extended ones
        // alike. Only the basename: the pickers list the input folder.
        function emSlotFile(kind, slot) {
          if (slot <= EM_ROOT[kind]) return kind === 'images' ? imageName : audioName
          const raw = emRow(kind, slot - EM_ROOT[kind])[EM_PATH_KEY[kind]]
          const str = (raw && typeof raw === 'object') ? (raw.path || '') : (raw || '')
          return String(str).split(/[\\/]/).pop()
        }

        function emSlotBtns(kind) {
          let out = ''
          for (let n = 1; n <= EM_SLOTS[kind]; n++) {
            out += `<button type="button" data-em-slot="${kind}:${n}"
              style="${emSlotStyle(false, !!emSlotFile(kind, n))}">${n}</button>`
          }
          return out
        }

        // One picker per slot, all in the DOM, only the active one shown — so
        // slot 1's select stays the same element under the same id whatever the
        // pane is showing.
        function emPickers(kind) {
          let out = ''
          for (let n = 1; n <= EM_SLOTS[kind]; n++) {
            const id  = (kind === 'images' && n === 1) ? 'daz-image-path' : `daz-em-${kind}-${n}`
            const cur = emSlotFile(kind, n)
            out += `<select id="${id}" data-em-sel="${kind}:${n}"
              style="${emSel}${n === 1 ? '' : ';display:none'}">${selOptMedia(kind, inputFiles, cur)}</select>`
          }
          return out
        }

        function emImageLayers() {
          let out = ''
          for (let n = 1; n <= EM_SLOTS.images; n++) {
            const file = emSlotFile('images', n)
            const imgId = n === 1 ? 'daz-img-preview-el' : `daz-em-images-${n}-img`
            const phId  = n === 1 ? 'daz-img-preview-ph' : `daz-em-images-${n}-ph`
            out += `<div data-em-prev="images:${n}" style="${emLayer}${n === 1 ? '' : ';display:none'}">
              <img id="${imgId}" style="${file ? '' : 'display:none;'}width:100%;height:100%;object-fit:contain">
              <span id="${phId}" style="color:#555;font-size:11px${file ? ';display:none' : ''}">Image preview here</span>
            </div>`
          }
          return out
        }

        function emVideoLayers() {
          let out = ''
          for (let n = 1; n <= EM_SLOTS.videos; n++) {
            const file = emSlotFile('videos', n)
            out += `<div data-em-prev="videos:${n}" style="${emLayer}${n === 1 ? '' : ';display:none'}">
              <video id="daz-em-videos-${n}-vid" preload="auto" playsinline
                style="${file ? '' : 'display:none;'}max-width:100%;max-height:100%;object-fit:contain"></video>
              <span id="daz-em-videos-${n}-ph"
                style="color:#555;font-size:11px${file ? ';display:none' : ''}">Video preview here</span>
            </div>`
          }
          return out
        }

        // The audio pane stacks its slots instead of swapping them: an audio
        // line has nothing to preview, so both fit at once — each framed as its
        // own slot, with the number that would have been a button as a label.
        function emAudioLine(n) {
          const id     = n === 1 ? 'daz-audio-path'        : `daz-em-audios-${n}`
          const upBtn  = n === 1 ? 'daz-audio-upload-btn'  : `daz-em-audios-${n}-upload-btn`
          const upIn   = n === 1 ? 'daz-audio-upload-input': `daz-em-audios-${n}-upload-input`
          const clr    = n === 1 ? 'daz-audio-clear'       : `daz-em-audios-${n}-clear`
          const play   = n === 1 ? 'daz-audio-play-btn'    : `daz-em-audios-${n}-play-btn`
          const cur    = emSlotFile('audios', n)
          return `<div style="border:1px solid #444;border-radius:3px;padding:6px;margin-bottom:6px">
            <div style="display:flex;gap:4px;align-items:center;margin-bottom:5px">
              <span data-em-chip="audios:${n}" style="${emChipStyle(!!cur)}">${n}</span>
              <select id="${id}" data-em-sel="audios:${n}" style="${emSel}">${selOptMedia('audios', inputFiles, cur)}</select>
              <button id="${upBtn}" style="${emUpload}">Upload\u2026</button>
              <input id="${upIn}" type="file" accept="audio/*" style="display:none">
              <button id="${clr}" style="${cb}">clear</button>
              <button id="${play}" data-em-play="${n}" title="Play"
                style="${emUpload};padding:2px 9px">\u25b6</button>
            </div>
            <input id="daz-em-audios-${n}-name" type="text" maxlength="40" placeholder="name"
              title="A label for this slot, carried to the node beside the file"
              style="width:100%;box-sizing:border-box;${emNameS}">
          </div>`
        }

        // The legacy box: no tabs, no extra slots — what the Image class shows.
        function refMediaPlainHtml() {
          return `
            <div style="display:flex;gap:4px;align-items:center;margin-bottom:6px">
              <select id="daz-image-path" style="${emSel}">${selOptImg(inputFiles, imageName)}</select>
              <button id="daz-upload-btn" style="${emUpload}">Upload\u2026</button>
              <input id="daz-upload-input" type="file" accept="image/*" style="display:none">
              <button id="daz-img-clear" style="${cb}">clear</button>
            </div>
            <div id="daz-img-preview-box"
              style="width:100%;height:170px;background:#2a2a2a;border:1px solid #444;border-radius:3px;
                     display:flex;align-items:center;justify-content:center;overflow:hidden">
              <img id="daz-img-preview-el"
                style="${imageName ? '' : 'display:none;'}width:100%;height:100%;object-fit:contain">
              <span id="daz-img-preview-ph"
                style="color:#555;font-size:11px${imageName ? ';display:none' : ''}">Image preview here</span>
            </div>`
        }

        function refMediaHtml() {
          if (hideExtendedMedia) return refMediaPlainHtml()
          return `
            <div id="daz-em-tabs" style="display:flex;gap:4px;margin-bottom:7px">
              <button type="button" data-em-tab="images" style="${emTabOff}">Images</button>
              ${hideAudioPath ? '' : `<button type="button" data-em-tab="audios" style="${emTabOff}">Audio</button>`}
              <button type="button" data-em-tab="videos" style="${emTabOff}">Video</button>
            </div>

            <div data-em-pane="images" style="${emPaneS}">
              <div style="display:flex;gap:4px;align-items:center;margin-bottom:6px">
                <div style="display:flex;gap:2px;flex-shrink:0">${emSlotBtns('images')}</div>
                ${emPickers('images')}
                <button id="daz-upload-btn" style="${emUpload}">Upload\u2026</button>
                <input id="daz-upload-input" type="file" accept="image/*" style="display:none">
              </div>
              <div id="daz-img-preview-box" style="${emBoxS}">
                ${emImageLayers()}
                <span id="daz-em-images-size" data-em-ctl="1"
                  style="${emCtlS};right:6px;top:6px;${emReadS}">\u2014</span>
                ${imageDivisor ? `<span id="daz-em-images-grid" data-em-ctl="1"
                  title="This image's width or height is not a multiple of ${imageDivisor}"
                  style="${emCtlS};left:6px;top:6px;${emReadS};color:#d8b13a;display:none">not div by ${imageDivisor}</span>` : ''}
                <span id="daz-em-images-resized" data-em-ctl="1"
                  title="The size this slot is resized to by the take's dimensions rule"
                  style="${emCtlS};right:6px;top:24px;${emReadS};${emResizeS}"></span>
                <label data-em-ctl="1" title="Resize this slot with the take's dimensions rule"
                       style="${emCtlS};left:6px;bottom:6px;display:flex;align-items:center;
                       gap:5px;color:#ccc;font-size:11px;cursor:pointer">
                  <input type="checkbox" id="daz-em-images-dim"
                    style="width:13px;height:13px;cursor:pointer;accent-color:#54af7b">Resize
                </label>
                ${imageDivisor ? `<label data-em-ctl="1"
                       title="Scale this image down to the nearest size whose width and height are multiples of ${imageDivisor}, keeping its shape, before the dimensions rule"
                       style="${emCtlS};left:6px;bottom:26px;display:none;align-items:center;
                       gap:5px;color:#ccc;font-size:11px;cursor:pointer">
                  <input type="checkbox" id="daz-em-images-force"
                    style="width:13px;height:13px;cursor:pointer;accent-color:#54af7b">force div by ${imageDivisor}
                </label>` : ''}
                <input id="daz-em-images-name" data-em-ctl="1" type="text" maxlength="40" placeholder="name"
                  title="A label for this slot, carried to the node beside the file"
                  style="${emCtlS};right:54px;bottom:6px;width:66px;${emNameS}">
                <button id="daz-img-clear" data-em-ctl="1" style="${emCtlS};right:6px;bottom:6px;${cb}">clear</button>
              </div>
            </div>

            <div data-em-pane="videos" style="display:none;${emPaneS}">
              <div style="display:flex;gap:4px;align-items:center;margin-bottom:6px">
                <div style="display:flex;gap:2px;flex-shrink:0">${emSlotBtns('videos')}</div>
                ${emPickers('videos')}
                <button id="daz-em-videos-upload-btn" style="${emUpload}">Upload\u2026</button>
                <input id="daz-em-videos-upload-input" type="file" accept="video/*" style="display:none">
              </div>
              <div id="daz-em-videos-box" title="Click to play/stop" style="${emBoxS};cursor:pointer">
                ${emVideoLayers()}
                <span id="daz-em-videos-fps" data-em-ctl="1" title="The rate the file reports"
                  style="${emCtlS};left:6px;top:6px;${emReadS}">\u2014</span>
                <span id="daz-em-videos-frames" data-em-ctl="1"
                  style="${emCtlS};right:6px;top:6px;${emReadS}">\u2014</span>
                <span id="daz-em-videos-size" data-em-ctl="1"
                  style="${emCtlS};right:6px;top:24px;${emReadS}">\u2014</span>
                <span id="daz-em-videos-resized" data-em-ctl="1"
                  title="The size this slot is resized to by the take's dimensions rule"
                  style="${emCtlS};right:6px;top:42px;${emReadS};${emResizeS}"></span>
                <div data-em-ctl="1" style="${emCtlS};left:6px;bottom:6px;display:flex;gap:9px">
                  <label title="Resize this slot with the take's dimensions rule"
                         style="display:flex;align-items:center;gap:5px;color:#ccc;font-size:11px;cursor:pointer">
                    <input type="checkbox" id="daz-em-videos-dim"
                      style="width:13px;height:13px;cursor:pointer;accent-color:#54af7b">Resize
                  </label>
                  <label title="Hand on this clip's sound beside its frames, on the Media Splitter's audio_from_video output"
                         style="display:flex;align-items:center;gap:5px;color:#ccc;font-size:11px;cursor:pointer">
                    <input type="checkbox" id="daz-em-videos-aud"
                      style="width:13px;height:13px;cursor:pointer;accent-color:#54af7b"><span
                      id="daz-em-videos-aud-lbl">Include audio</span>
                  </label>
                </div>
                <input id="daz-em-videos-name" data-em-ctl="1" type="text" maxlength="40" placeholder="name"
                  title="A label for this slot, carried to the node beside the file"
                  style="${emCtlS};right:54px;bottom:6px;width:66px;${emNameS}">
                <button id="daz-em-videos-clear" data-em-ctl="1"
                  style="${emCtlS};right:6px;bottom:6px;${cb}">clear</button>
              </div>
              <div id="daz-em-videos-range" style="${emRangeS}">
                <div id="daz-em-videos-track" style="${emTrackS}">
                  <div id="daz-em-videos-rail" style="position:absolute;left:5px;right:5px;top:0;bottom:0">
                    <div style="${emRailS};left:0;right:0;background:#444"></div>
                    <div id="daz-em-videos-sel" style="${emRailS};background:#54af7b"></div>
                    <div data-em-handle="a" title="First frame" style="${emHandleS}"></div>
                    <div data-em-handle="b" title="Last frame"  style="${emHandleS}"></div>
                  </div>
                </div>
                <span id="daz-em-videos-range-lbl"
                  style="color:#aaa;font-size:11px;font-family:monospace;flex-shrink:0">\u2014</span>
              </div>
            </div>

            ${hideAudioPath ? '' : `<div data-em-pane="audios" style="display:none;${emPaneS}">
              ${Array.from({ length: EM_SLOTS.audios }, (_, i) => emAudioLine(i + 1)).join('')}
            </div>`}`
        }

        // DOM skeleton
        const overlay = document.createElement('div')
        overlay.style.cssText =
          'position:fixed;inset:0;background:rgba(0,0,0,0.78);z-index:9999;' +
          'display:flex;align-items:flex-start;justify-content:center;padding:16px 8px;overflow-y:auto'

        const panel = document.createElement('div')
        panel.style.cssText =
          'background:#1a1a1a;border:1px solid #444;border-radius:6px;display:flex;' +
          'flex-direction:column;width:1275px;min-width:600px;font-family:monospace;' +
          'flex-shrink:0;max-height:calc(100vh - 32px)'

        const panelHeader = document.createElement('div')
        panelHeader.style.cssText =
          'padding:7px 14px;border-bottom:1px solid #333;color:#aaa;font-size:12px;flex-shrink:0'
        panelHeader.textContent = isNew ? 'New Configuration'
          : newTake ? `New Take — from version ${curVer}`
          : `Edit Configuration — version ${curVer}`
        panel._dazNewTake = newTake

        const panelBody = document.createElement('div')
        panelBody.setAttribute('data-daz-panel-body', '1')
        panelBody.style.cssText =
          'display:grid;grid-template-columns:repeat(3,1fr);gap:8px;padding:10px;overflow-y:auto;overflow-x:hidden;flex:1'

        const panelFooter = document.createElement('div')
        panelFooter.style.cssText =
          'display:flex;align-items:center;gap:4px;padding:7px 12px;border-top:1px solid #333;' +
          'flex-shrink:0;flex-wrap:wrap'

        panel.appendChild(panelHeader)
        panel.appendChild(panelBody)
        panel.appendChild(panelFooter)
        overlay.appendChild(panel)
        document.body.appendChild(overlay)
        node[keys.editOverlay] = overlay

        // ── Left column ───────────────────────────────────────────────────
        const colLeft = `
          ${box('Name and Filters', `
            <div style="${rw}"><label style="${lbl}">Name</label>
              <input id="daz-config-name" type="text"
                value="${esc(isNew ? '' : (data.name || ''))}"
                placeholder="Config name…" style="${fs}">
            </div>
            <div style="${rw}"><label style="${lbl}">Group</label>
              <input id="daz-group" type="text" value="${esc(fName(data.group))}"
                placeholder="Optional group…" style="${fs}">
            </div>
            ${hideType
              ? `<input type="hidden" id="daz-type" value="${esc(data.type || '')}">`
              : `<div style="${rw}"><label style="${lbl}">Type</label>
              <select id="daz-type" style="${fs}">
                <option value=""${!data.type ? ' selected' : ''}>— no type —</option>
                <option value="I2V"${data.type === 'I2V' ? ' selected' : ''}>I2V</option>
                <option value="T2V"${data.type === 'T2V' ? ' selected' : ''}>T2V</option>
                <option value="MULTI"${data.type === 'MULTI' ? ' selected' : ''}>MULTI</option>
              </select>
            </div>`}
            <div style="${rw}"><label style="${lbl}">Note</label>
              <textarea id="daz-note" maxlength="900"
                style="${tas};height:60px;resize:none">${esc(fNote(data.note))}</textarea>
            </div>
            <div style="${rw}"><label style="${lbl}">Take Label</label>
              <input id="daz-version-label" type="text" value="${esc(newTake ? 'NEW TAKE - CHANGE ME' : (data.label || ''))}"
                data-original="${esc(data.label || '')}"
                placeholder="Optional version label…" style="${fs}">
              <div style="display:flex;gap:16px;margin-top:4px">
                <label style="display:flex;align-items:center;gap:4px;color:#ccc;font-size:11px;cursor:pointer">
                  <input type="checkbox" id="daz-state-candidate"${data.state === 'candidate' ? ' checked' : ''}>Candidate
                </label>
                <label style="display:flex;align-items:center;gap:4px;color:#ccc;font-size:11px;cursor:pointer">
                  <input type="checkbox" id="daz-state-final"${data.state === 'final' ? ' checked' : ''}>Final
                </label>
              </div>
            </div>
            <div style="display:flex;justify-content:flex-end">
              <button id="daz-name-clear" style="${cb}">clear</button>
            </div>
          `)}
          ${box('Reference Image and Audio', refMediaHtml())}
          ${box('Dimensions and More', buildDimsHtml(data))}
        `

        // ── Center column ─────────────────────────────────────────────────
        const colCenter = `
          ${box('Prompt', `
            <div style="display:flex;gap:16px;margin-bottom:4px">
              <label style="display:flex;align-items:center;gap:4px;color:#ccc;font-size:11px;cursor:pointer">
                <input type="radio" name="daz-pos-type-${uid}" value="smart"
                  ${posType === 'smart' ? 'checked' : ''}>Smart
              </label>
              <label style="display:flex;align-items:center;gap:4px;color:#ccc;font-size:11px;cursor:pointer">
                <input type="radio" name="daz-pos-type-${uid}" value="beats"
                  ${posType === 'beats' ? 'checked' : ''}>Beat
              </label>
              <label style="display:flex;align-items:center;gap:4px;color:#ccc;font-size:11px;cursor:pointer">
                <input type="radio" name="daz-pos-type-${uid}" value="simple"
                  ${posType === 'simple' ? 'checked' : ''}>Simple
              </label>
              <label style="display:flex;align-items:center;gap:4px;color:#ccc;font-size:11px;cursor:pointer">
                <input type="radio" name="daz-pos-type-${uid}" value="timecode"
                  ${posType === 'timecode' ? 'checked' : ''}>Timecode
              </label>
              <label style="display:flex;align-items:center;gap:4px;color:#ccc;font-size:11px;cursor:pointer">
                <input type="radio" name="daz-pos-type-${uid}" value="h3"
                  ${posType === 'h3' ? 'checked' : ''}>H3
              </label>
            </div>
            <div id="daz-pos-type-hint" style="min-height:16px;margin-bottom:6px;font-size:10px;font-family:monospace;color:#c8922a">${
              posType === 'smart' ? 'Warning! Prompt Relays work better with CFG 1.0' :
              posType === 'beats' ? 'Beats will coerce frame count into full seconds' :
              posType === 'timecode' ? 'Timecode marks each segment\'s start time as [MM:SS]' :
              posType === 'h3' ? 'H3 opens with [Shot 1], marks later segments "At MM:SS.mmm," and merges the master prompt in' : 'Simple prompt will remove all segments'
            }</div>
            <input type="hidden" id="daz-positive-prompt-type" value="${esc(posType)}">
            <label style="${lbl}">Master</label>
            <textarea id="daz-master-prompt"
              style="${tas};height:100px;margin-bottom:2px">${esc(fText(data.master_prompt))}</textarea>
            <div id="daz-master-ctrl-row" style="display:flex;align-items:center;
                 justify-content:${posType !== 'smart' ? 'space-between' : 'flex-end'};margin-bottom:6px">
              <label id="daz-master-position-wrap" style="display:${posType !== 'smart' ? 'flex' : 'none'};
                     align-items:center;gap:5px;cursor:pointer;color:#ccc;font-size:11px">
                <input type="checkbox" id="daz-master-position"${masterPos === 'after' ? ' checked' : ''}
                  style="cursor:pointer;accent-color:#54af7b;margin:0">
                Append (master after positive)
              </label>
              <div style="display:flex;gap:6px">
                ${defaultBtnHtml('daz-master-default', masterDefaultDisabled)}
                <button id="daz-master-clear" style="${cb}">clear</button>
              </div>
            </div>
            <label style="${lbl}">Positive</label>
            <textarea id="daz-positive-prompt"
              style="${tas};height:180px;margin-bottom:2px">${esc(fText(data.positive_prompt))}</textarea>
            <div style="display:flex;justify-content:flex-end;margin-bottom:6px">
              <button id="daz-positive-clear" style="${cb}">clear</button>
            </div>
            <label style="${lbl}">Qualifiers</label>
            <textarea id="daz-trail-prompt"
              style="${tas};height:70px;margin-bottom:2px">${esc(fText(data.trail_prompt))}</textarea>
            <div style="display:flex;justify-content:space-between;margin-bottom:6px">
              ${defaultBtnHtml('daz-trail-default', trailDefaultDisabled)}
              <button id="daz-trail-clear" style="${cb}">clear</button>
            </div>
            <label style="${lbl}">Negative<span id="daz-neg-cfg-warn" style="color:#f88;font-size:10px;margin-left:6px"></span></label>
            <textarea id="daz-negative-prompt"
              style="${tas};height:100px;margin-bottom:2px">${esc(isNew ? (cfg.defaultNegativePrompt || '') : fText(data.negative_prompt))}</textarea>
            <div style="display:flex;justify-content:space-between;margin-bottom:8px">
              ${defaultBtnHtml('daz-negative-default', negDefaultDisabled)}
              <button id="daz-negative-clear" style="${cb}">clear</button>
            </div>
            <button id="daz-prompt-editor-btn"
              style="font-family:monospace;font-size:11px;padding:4px 10px;width:100%;
                     background:#1a3a1a;color:#9dc;border:1px solid #54af7b;
                     border-radius:3px;cursor:pointer">Prompt Editor</button>
          `)}
        `

        // ── Right column ──────────────────────────────────────────────────
        const colRight = `
          ${box('Models', buildModelsHtml(folderMap, data))}
          ${hideLorasBox ? '' : box('LoRAs', buildLorasHtml(loraFiles, data))}
          ${box('Other', `
            <div style="${rw}">
              <div style="display:flex;align-items:flex-end;gap:4px">
                <div style="flex:1"><label style="${lbl}">Filename</label>
                  <input id="daz-filename" type="text" value="${esc(fFile(data.filename))}"
                    placeholder="subdir/output_name" style="${fs}"></div>
                <button id="daz-filename-clear" style="${cb};margin-bottom:1px">clear</button>
              </div>
              <label style="display:flex;align-items:center;gap:5px;color:#ccc;font-size:11px;
                            cursor:pointer;margin-top:4px"
                     title="Replace the file name (the last part of the path) with this take's version and label">
                <input type="checkbox" id="daz-filename-from-take"${data.filename?.from_take ? ' checked' : ''}
                  style="width:13px;height:13px;cursor:pointer;accent-color:#54af7b;flex-shrink:0">
                <span>Use take's name</span>
              </label>
            </div>
            <div style="margin-bottom:4px"><label style="${lbl}">Flag 1</label>
              <div style="display:flex;align-items:center;gap:6px">
                <input id="daz-flag-1-label" type="text"
                  value="${esc(fFlagLabel(data.flags?.flag_1, 'flag 1'))}"
                  placeholder="flag 1" style="flex:1;${fs}">
                <input type="checkbox" id="daz-flag-1-value"${fFlagValue(data.flags?.flag_1) ? ' checked' : ''}
                  style="width:14px;height:14px;cursor:pointer;accent-color:#54af7b;flex-shrink:0">
              </div>
            </div>
            <div style="margin-bottom:5px"><label style="${lbl}">Flag 2</label>
              <div style="display:flex;align-items:center;gap:6px">
                <input id="daz-flag-2-label" type="text"
                  value="${esc(fFlagLabel(data.flags?.flag_2, 'flag 2'))}"
                  placeholder="flag 2" style="flex:1;${fs}">
                <input type="checkbox" id="daz-flag-2-value"${fFlagValue(data.flags?.flag_2) ? ' checked' : ''}
                  style="width:14px;height:14px;cursor:pointer;accent-color:#54af7b;flex-shrink:0">
              </div>
            </div>
            <div style="margin-bottom:5px"><label style="${lbl}">Flag 3</label>
              <div style="display:flex;align-items:center;gap:6px">
                <input id="daz-flag-3-label" type="text"
                  value="${esc(fFlagLabel(data.flags?.flag_3, 'flag 3'))}"
                  placeholder="flag 3" style="flex:1;${fs}">
                <input type="checkbox" id="daz-flag-3-value"${fFlagValue(data.flags?.flag_3) ? ' checked' : ''}
                  style="width:14px;height:14px;cursor:pointer;accent-color:#54af7b;flex-shrink:0">
              </div>
            </div>
            <div style="margin-bottom:4px"><label style="${lbl}">Custom 1</label>
              <div style="display:flex;align-items:center;gap:6px">
                <input id="daz-custom-1-label" type="text"
                  value="${esc(fFlagLabel(data.custom?.param_1, 'param 1'))}"
                  placeholder="param 1" style="flex:1;${fs}">
                <input id="daz-custom-1-value" type="text"
                  value="${esc(fCustomValue(data.custom?.param_1))}"
                  placeholder="" style="flex:2;${fs}">
              </div>
            </div>
            <div style="margin-bottom:5px"><label style="${lbl}">Custom 2</label>
              <div style="display:flex;align-items:center;gap:6px">
                <input id="daz-custom-2-label" type="text"
                  value="${esc(fFlagLabel(data.custom?.param_2, 'param 2'))}"
                  placeholder="param 2" style="flex:1;${fs}">
                <input id="daz-custom-2-value" type="text"
                  value="${esc(fCustomValue(data.custom?.param_2))}"
                  placeholder="" style="flex:2;${fs}">
              </div>
            </div>
            <div style="display:flex;justify-content:flex-end">
              <button id="daz-other-clear" style="${cb}">clear</button>
            </div>
          `)}
        `

        panelBody.innerHTML = `
          <div style="display:flex;flex-direction:column;gap:6px;min-width:0;overflow:hidden">${colLeft}</div>
          <div style="display:flex;flex-direction:column;gap:6px;min-width:0;overflow:hidden">${colCenter}</div>
          <div style="display:flex;flex-direction:column;gap:6px;min-width:0;overflow:hidden">${colRight}</div>
        `

        // Mark panel dirty on any input/change inside the body
        panelBody.addEventListener('input',  () => { node._dazEditPanelDirty = true })
        panelBody.addEventListener('change', () => { node._dazEditPanelDirty = true })

        // Footer
        const btnBase = 'font-family:monospace;font-size:12px;padding:3px 12px;border-radius:3px;cursor:pointer;border:1px solid'
        const sep     = '<div style="width:1px;height:16px;background:#444;flex-shrink:0;margin:0 8px"></div>'
        const errSpan = '<span id="daz-save-error" style="flex:1;color:#f88;font-size:11px;font-family:monospace;padding:0 4px;min-width:0"></span>'
        const presetBtns = `<div style="display:flex;gap:4px;align-items:center">
               <button id="daz-apply-preset-btn"   style="${btnBase} #2a8050;background:#1a5c35;color:#9dc">Apply Preset</button>
               <button id="daz-save-preset-btn"    style="${btnBase} #2a5080;background:#1a3a5c;color:#9cd">Save/Update Preset</button>
               <button id="daz-manage-presets-btn" style="${btnBase} #555;background:#333;color:#ddd">Manage Presets</button>
             </div>`

        panelFooter.innerHTML = isNew
          ? `<div style="display:flex;gap:4px;align-items:center;flex:1;min-width:0">${errSpan}</div>
             ${sep}${presetBtns}${sep}
             <div style="display:flex;gap:4px;align-items:center;flex:1;min-width:0;justify-content:flex-end">
               <button id="daz-cancel-btn" style="${btnBase} #666;background:#444;color:#ccc">Cancel</button>
               <button id="daz-create-btn" style="${btnBase} #2a8050;background:#1a5c35;color:#cde">Create</button>
             </div>`
          : `<div style="display:flex;gap:4px;align-items:center;flex:1;min-width:0">
               <button id="daz-duplicate-btn" style="${btnBase} #555;background:#333;color:#ddd">Duplicate</button>
               <button id="daz-duplicate-other-btn" style="${btnBase} #555;background:#333;color:#ddd">Duplicate In Another Movie File</button>
               <button id="daz-del-config-btn" style="${btnBase} #cc2222;background:#3d0f0f;color:#f99">Del All</button>
               ${errSpan}
             </div>
             ${sep}${presetBtns}${sep}
             <div style="display:flex;gap:4px;align-items:center;flex:1;min-width:0;justify-content:flex-end">
               <button id="daz-cancel-btn"      style="${btnBase} #666;background:#444;color:#ccc">Cancel</button>
               ${newTake ? '' : `<button id="daz-del-version-btn" style="${btnBase} #803030;background:#5c1a1a;color:#f99">Delete Take</button>`}
               <button id="daz-new-version-btn"${newTake ? ' disabled' : ''} style="${btnBase} #2a5080;background:#1a3a5c;color:#9cd${newTake ? ';opacity:0.4;cursor:default' : ''}">Save as New Take</button>
               <button id="daz-save-btn"        style="${btnBase} #2a8050;background:#1a5c35;color:#cde">Save</button>
             </div>`

        // Initial image preview
        if (imageName) {
          const el = panel.querySelector('#daz-img-preview-el')
          if (el) el.src = api.apiURL(`/view?filename=${encodeURIComponent(imageName)}&type=input`)
        }

        // ── Event handlers ────────────────────────────────────────────────

        // Enter-key navigation
        if (node._dazEditKeydownPanel && node._dazEditKeydownHandler) {
          node._dazEditKeydownPanel.removeEventListener('keydown', node._dazEditKeydownHandler)
        }
        node._dazEditKeydownHandler = (e) => {
          if (e.key !== 'Enter') return
          if (e.target.tagName !== 'INPUT') return
          if (['file','hidden','checkbox','radio'].includes(e.target.type)) return
          e.preventDefault()
          const els = Array.from(panel.querySelectorAll(
            'input:not([type=file]):not([type=hidden]):not([type=checkbox]):not([type=radio]),select,textarea'
          ))
          const idx = els.indexOf(e.target)
          if (idx >= 0 && idx < els.length - 1) els[idx + 1].focus()
        }
        node._dazEditKeydownPanel = panel
        panel.addEventListener('keydown', node._dazEditKeydownHandler)

        // Radio → hidden type sync + hint
        const POS_TYPE_HINTS = {
          smart:    'Warning! Prompt Relays work better with CFG 1.0',
          beats:    'Beats will coerce frame count into full seconds',
          simple:   'Simple prompt will remove all segments',
          timecode: 'Timecode marks each segment\'s start time as [MM:SS]',
          h3:       'H3 opens with [Shot 1], marks later segments "At MM:SS.mmm," and merges the master prompt in',
        }
        panel.querySelectorAll(`input[name="daz-pos-type-${uid}"]`).forEach(r => {
          r.addEventListener('change', () => {
            const h = panel.querySelector('#daz-positive-prompt-type')
            if (h) h.value = r.value
            const hint = panel.querySelector('#daz-pos-type-hint')
            if (hint) hint.textContent = POS_TYPE_HINTS[r.value] ?? ''
            const showPos = r.value !== 'smart'
            const posRow  = panel.querySelector('#daz-master-ctrl-row')
            if (posRow) posRow.style.justifyContent = showPos ? 'space-between' : 'flex-end'
            const posWrap = panel.querySelector('#daz-master-position-wrap')
            if (posWrap) posWrap.style.display = showPos ? 'flex' : 'none'
          })
        })

        // Live image preview
        const imgSel = panel.querySelector('#daz-image-path')
        const prevEl = panel.querySelector('#daz-img-preview-el')
        const prevPH = panel.querySelector('#daz-img-preview-ph')
        function updatePreview(filename) {
          if (!prevEl || !prevPH) return
          if (filename) {
            prevEl.src = api.apiURL(`/view?filename=${encodeURIComponent(filename)}&type=input`)
            prevEl.style.display = 'block'
            prevPH.style.display = 'none'
          } else {
            prevEl.src = ''
            prevEl.style.display = 'none'
            prevPH.style.display = ''
          }
        }
        imgSel?.addEventListener('change', e => updatePreview(e.target.value))

        // Before wireDimensions, whose first sync already wants to refresh it.
        wireSizeWarning(panel)

        // Wired here rather than next to the other Dimensions handlers below,
        // because the image clear and upload handlers need the controller.
        const dimsCtl = wireDimensions(panel)

        // The tabbed media box, for the classes that have one. Null for the
        // rest, and every caller below falls back to the plain single image.
        const emCtl = wireExtendedMedia(panel, data, updatePreview, dimsCtl)
        panel._dazEmCtl = emCtl

        // The objects the two pickers were filled from, kept so a save can hand
        // back the fields they hold that the editor has no control for — the name
        // today. Read by buildPayload; a panel is built fresh per edit, so these
        // are always this take's.
        panel._dazRootMedia = {
          image_path: data.image_path && typeof data.image_path === 'object' ? data.image_path : null,
          audio_path: data.audio_path && typeof data.audio_path === 'object' ? data.audio_path : null,
        }

        // Sizing
        panel.querySelector('#daz-sizing-btn')?.addEventListener('click', () => openSizingModal(panel))

        // Upload
        panel.querySelector('#daz-upload-btn')?.addEventListener('click', () => {
          panel.querySelector('#daz-upload-input')?.click()
        })
        panel.querySelector('#daz-upload-input')?.addEventListener('change', async (e) => {
          const file   = e.target.files?.[0]
          if (!file) return
          const btn    = panel.querySelector('#daz-upload-btn')
          const errDiv = panel.querySelector('#daz-save-error')
          if (!btn) return
          btn.textContent = 'Uploading…'
          btn.disabled    = true
          if (errDiv) errDiv.textContent = ''
          try {
            const fd = new FormData()
            fd.append('image', file)
            fd.append('type', 'input')
            const r = await api.fetchApi('/upload/image', { method: 'POST', body: fd })
            if (!r.ok) throw new Error(r.statusText)
            const result = await r.json()
            delete folderFiles['input']
            const fresh = await getFolderFiles('input')
            if (!emCtl?.putImage(fresh, result.name)) {
              const sel = panel.querySelector('#daz-image-path')
              if (sel) sel.innerHTML = selOptImg(fresh, result.name)
              updatePreview(result.name)
            }
            dimsCtl.refresh()
          } catch (err) {
            if (errDiv) errDiv.textContent = `Upload failed: ${esc(err.message)}`
          }
          btn.textContent = 'Upload…'
          btn.disabled    = false
        })

        // Audio upload
        panel.querySelector('#daz-audio-upload-btn')?.addEventListener('click', () => {
          panel.querySelector('#daz-audio-upload-input')?.click()
        })
        panel.querySelector('#daz-audio-upload-input')?.addEventListener('change', async (e) => {
          const file   = e.target.files?.[0]
          if (!file) return
          const btn    = panel.querySelector('#daz-audio-upload-btn')
          const errDiv = panel.querySelector('#daz-save-error')
          if (!btn) return
          btn.textContent = 'Uploading…'
          btn.disabled    = true
          if (errDiv) errDiv.textContent = ''
          try {
            const fd = new FormData()
            fd.append('image', file)
            fd.append('type', 'input')
            const r = await api.fetchApi('/upload/image', { method: 'POST', body: fd })
            if (!r.ok) throw new Error(r.statusText)
            const result = await r.json()
            delete folderFiles['input']
            const fresh = await getFolderFiles('input')
            const sel = panel.querySelector('#daz-audio-path')
            if (sel) {
              sel.innerHTML = selOptAudio(fresh, result.name)
              sel.dispatchEvent(new Event('change', { bubbles: true }))
            }
          } catch (err) {
            if (errDiv) errDiv.textContent = `Upload failed: ${esc(err.message)}`
          }
          btn.textContent = 'Upload…'
          btn.disabled    = false
        })
        // The change event is what the media box listens for: the slot's number,
        // its name box and its play glyph all follow the file, not the click. The
        // play button itself belongs to that box — it is a toggle, not a shot.
        panel.querySelector('#daz-audio-clear')?.addEventListener('click', () => {
          const sel = panel.querySelector('#daz-audio-path')
          if (!sel) return
          sel.value = ''
          sel.dispatchEvent(new Event('change', { bubbles: true }))
        })

        // Seed randomize (immediate save in edit mode)
        panel.querySelector('#daz-seed-randomize')?.addEventListener('change', async (e) => {
          if (isNew || panel._dazNewTake) return
          const cw    = node.widgets?.find(w => w.name === 'scene')
          const label = cw?.value
          if (!label || label === '(no configs)') return
          const detail  = node[keys.detail] || {}
          const seedVal = parseInt(panel.querySelector('#daz-seed')?.value ?? '0', 10)
          const newSeed = { value: seedVal, randomize: e.target.checked }
          try {
            const r = await api.fetchApi('/daz/workflow-config-save', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                label, class: CLASS, file: currentFile(node), new_name: detail.name || '',
                version: node._dazCurrentVersion || '1', save_mode: 'current', seed: newSeed,
              }),
            })
            const result = await r.json()
            if (!r.ok || result.error) throw new Error(result.error || r.statusText)
            if (node[keys.detail]) node[keys.detail].seed = newSeed
            await reloadNodeConfigs(node)
            syncWidget(node)
            if (cw) cw.value = result.label
          } catch (err) {
            console.warn(`[DAZ TOOLS] ${cfg.nodeDataName}: could not save seed randomize`, err)
          }
        })

        // Take state: checking one unchecks the other; neither checked is draft
        for (const [id, other] of [['#daz-state-candidate', '#daz-state-final'],
                                   ['#daz-state-final', '#daz-state-candidate']]) {
          panel.querySelector(id)?.addEventListener('change', e => {
            if (e.target.checked) { const o = panel.querySelector(other); if (o) o.checked = false }
          })
        }

        // Clear buttons
        panel.querySelector('#daz-name-clear')?.addEventListener('click', () => {
          ;['#daz-config-name','#daz-group','#daz-version-label'].forEach(id => {
            const el = panel.querySelector(id); if (el) el.value = ''
          })
          const t = panel.querySelector('#daz-type'); if (t) t.value = ''
          const n = panel.querySelector('#daz-note'); if (n) n.value = ''
          updateDefaultButtonsState(panel)
        })
        panel.querySelector('#daz-img-clear')?.addEventListener('click', () => {
          if (!emCtl?.clearImage()) {
            const sel = panel.querySelector('#daz-image-path')
            if (sel) sel.value = ''
            updatePreview('')
          }
          dimsCtl.refresh()
        })
        const _cfgWarnEl = panel.querySelector('#daz-neg-cfg-warn')
        const _cfgIds    = cfg.cfgInputIds ?? []
        const checkCfgWarn = () => {
          if (!_cfgWarnEl) return
          const atOne = _cfgIds.some(id => parseFloat(panel.querySelector(id)?.value) === 1)
          _cfgWarnEl.textContent = atOne ? '(Negative prompt is ineffective at CFG 1.0 - use NAG)' : ''
        }
        _cfgIds.forEach(id => panel.querySelector(id)?.addEventListener('input', checkCfgWarn))
        checkCfgWarn()
        const resetDurationRow = wireDurationSync(panel)
        panel.querySelector('#daz-dims-clear')?.addEventListener('click', () => {
          dimsClearIds.forEach(id => {
            const el = panel.querySelector(id); if (el) el.value = '0'
          })
          checkCfgWarn()
          resetDurationRow()
          dimsCtl.reset()
          // The width/height were zeroed above without firing anything, and on a
          // panel that was not deriving its size the reset has nothing to say.
          panel._dazSizeWarn?.()
          const r = panel.querySelector('#daz-seed-randomize'); if (r) r.checked = false
        })
        panel.querySelector('#daz-master-default')?.addEventListener('click', () => {
          const ta = panel.querySelector('#daz-master-prompt')
          const workflowType = panel.querySelector('#daz-type')?.value || ''
          if (ta) ta.value = resolveTypedDefault(cfg.defaultMasterPrompt, workflowType)
        })
        panel.querySelector('#daz-master-clear')?.addEventListener('click', () => {
          const ta = panel.querySelector('#daz-master-prompt'); if (ta) ta.value = ''
        })
        panel.querySelector('#daz-positive-clear')?.addEventListener('click', () => {
          const ta = panel.querySelector('#daz-positive-prompt'); if (ta) ta.value = ''
        })
        panel.querySelector('#daz-trail-default')?.addEventListener('click', () => {
          const ta = panel.querySelector('#daz-trail-prompt')
          const workflowType = panel.querySelector('#daz-type')?.value || ''
          if (ta) ta.value = resolveTypedDefault(cfg.defaultTrailPrompt, workflowType)
        })
        panel.querySelector('#daz-trail-clear')?.addEventListener('click', () => {
          const ta = panel.querySelector('#daz-trail-prompt'); if (ta) ta.value = ''
        })
        panel.querySelector('#daz-negative-default')?.addEventListener('click', () => {
          const ta = panel.querySelector('#daz-negative-prompt'); if (ta) ta.value = cfg.defaultNegativePrompt ?? ''
        })
        panel.querySelector('#daz-negative-clear')?.addEventListener('click', () => {
          const ta = panel.querySelector('#daz-negative-prompt'); if (ta) ta.value = ''
        })
        panel.querySelector('#daz-type')?.addEventListener('change', () => updateDefaultButtonsState(panel))
        function syncGgufCheckbox(select, checkbox) {
          const sel = panel.querySelector(select)
          const chk = panel.querySelector(checkbox)
          if (!sel || !chk) return
          chk.checked = isGgufFilename(sel.value)
        }
        unetGgufFields.forEach(({ select, checkbox }) => {
          panel.querySelector(select)?.addEventListener('change', () => syncGgufCheckbox(select, checkbox))
        })
        panel.querySelector('#daz-models-clear')?.addEventListener('click', () => {
          modelsClearIds.forEach(id => {
            const el = panel.querySelector(id); if (!el) return
            if (el.type === 'checkbox') el.checked = false
            else el.value = ''
          })
          unetGgufFields.forEach(({ select, checkbox }) => syncGgufCheckbox(select, checkbox))
        })
        panel.querySelector('#daz-loras-clear')?.addEventListener('click', () => {
          for (let n = 1; n <= loraLabels.length; n++) {
            const s = panel.querySelector(`#daz-lora-${n}`);          if (s) s.value = ''
            const w = panel.querySelector(`#daz-lora-${n}-strength`); if (w) w.value = '1'
            const c = panel.querySelector(`#daz-lora-${n}-enabled`);  if (c) c.checked = true
          }
        })
        panel.querySelector('#daz-filename-clear')?.addEventListener('click', () => {
          const el = panel.querySelector('#daz-filename'); if (el) el.value = ''
          const ft = panel.querySelector('#daz-filename-from-take'); if (ft) ft.checked = false
        })
        // The filename is always shown cleaned for every OS. With "Use take's
        // name" on, the file name is also the take's version and label: a typed
        // name is put back on change, a typed path is kept. The version is the
        // one this save gives the take — the next free one for a new take. The
        // server stamps the final path on save either way.
        const takeVersion = isNew ? '1' : !newTake ? curVer
          : String(Math.max(0, ...(node._dazVersionData || [])
              .map(v => parseInt(v.version, 10)).filter(Number.isFinite)) + 1)
        const refreshFileName = () => {
          const fn = panel.querySelector('#daz-filename')
          if (!fn) return
          const file = panel.querySelector('#daz-filename-from-take')?.checked
            ? takeFileName(fn.value, takeVersion, panel.querySelector('#daz-version-label')?.value ?? '')
            : fn.value
          fn.value = cleanPath(file)
        }
        panel.querySelector('#daz-filename')?.addEventListener('change', refreshFileName)
        panel.querySelector('#daz-filename-from-take')?.addEventListener('change', refreshFileName)
        panel.querySelector('#daz-version-label')?.addEventListener('input', refreshFileName)
        panel.querySelector('#daz-name-clear')?.addEventListener('click', refreshFileName)
        refreshFileName()
        panel.querySelector('#daz-other-clear')?.addEventListener('click', () => {
          const fn = panel.querySelector('#daz-filename');     if (fn) fn.value = ''
          const ft = panel.querySelector('#daz-filename-from-take'); if (ft) ft.checked = false
          const l1 = panel.querySelector('#daz-flag-1-label'); if (l1) l1.value = 'flag 1'
          const v1 = panel.querySelector('#daz-flag-1-value'); if (v1) v1.checked = false
          const l2 = panel.querySelector('#daz-flag-2-label'); if (l2) l2.value = 'flag 2'
          const v2 = panel.querySelector('#daz-flag-2-value'); if (v2) v2.checked = false
          const l3 = panel.querySelector('#daz-flag-3-label'); if (l3) l3.value = 'flag 3'
          const v3 = panel.querySelector('#daz-flag-3-value'); if (v3) v3.checked = false
          const cl1 = panel.querySelector('#daz-custom-1-label'); if (cl1) cl1.value = 'param 1'
          const cv1 = panel.querySelector('#daz-custom-1-value'); if (cv1) cv1.value = ''
          const cl2 = panel.querySelector('#daz-custom-2-label'); if (cl2) cl2.value = 'param 2'
          const cv2 = panel.querySelector('#daz-custom-2-value'); if (cv2) cv2.value = ''
        })

        // Close panel helper
        function closePanel() {
          // The media box's audio outlives the DOM it was started from.
          panel._dazEmCtl?.stopAudio?.()
          if (node[keys.editOverlay]) {
            node[keys.editOverlay].remove()
            node[keys.editOverlay] = null
          }
          node[keys.editMode] = false
          node._dazEditPanelDirty = false
        }

        function doCancel() {
          closePanel()
          renderUseMode(node, node[keys.detail] || {})
        }

        function showUnsavedChangesConfirm() {
          const mo = document.createElement('div')
          mo.style.cssText = [
            'position:fixed;top:0;left:0;right:0;bottom:0',
            'background:rgba(0,0,0,0.75);z-index:10000',
            'display:flex;align-items:center;justify-content:center',
          ].join(';')
          const mb = document.createElement('div')
          mb.style.cssText = [
            'background:#2a2a2a;border:1px solid #555;border-radius:6px',
            'padding:20px 24px;width:380px;font-family:monospace',
          ].join(';')
          mb.innerHTML = `
            <p style="font-size:13px;color:#ddd;margin:0 0 8px">Unsaved changes</p>
            <p style="font-size:11px;color:#888;margin:0 0 20px">
              The prompt editor has changes that haven't been saved yet.
            </p>
            <div style="display:flex;justify-content:flex-end;gap:8px">
              <button id="usc-back"
                style="font-family:monospace;font-size:11px;padding:4px 14px;
                       background:#444;color:#ccc;border:1px solid #666;border-radius:3px;cursor:pointer">
                Get back to editor
              </button>
              <button id="usc-discard"
                style="font-family:monospace;font-size:11px;padding:4px 14px;
                       background:#5c1a1a;color:#f99;border:1px solid #803030;border-radius:3px;cursor:pointer">
                Discard changes and exit
              </button>
            </div>
          `
          mo.appendChild(mb)
          document.body.appendChild(mo)
          mo.addEventListener('click', e => { if (e.target === mo) mo.remove() })
          mb.querySelector('#usc-back')?.addEventListener('click', () => mo.remove())
          mb.querySelector('#usc-discard')?.addEventListener('click', () => { mo.remove(); doCancel() })
        }

        // Cancel
        panel.querySelector('#daz-cancel-btn')?.addEventListener('click', () => {
          if (node._dazEditPanelDirty) showUnsavedChangesConfirm()
          else doCancel()
        })

        // Action buttons
        if (isNew) {
          panel.querySelector('#daz-create-btn')?.addEventListener('click', () => createConfig(node, panel))
        } else {
          panel.querySelector('#daz-duplicate-btn')?.addEventListener('click', () => {
            if (node._dazEditPanelDirty) showPreDuplicateModal(node, panel)
            else showDuplicateModal(node, panel)
          })
          panel.querySelector('#daz-duplicate-other-btn')?.addEventListener('click', () => {
            const openPicker = () => showMovieFilePickerModal(node, panel)
            if (node._dazEditPanelDirty) showPreDuplicateModal(node, panel, openPicker)
            else openPicker()
          })
          panel.querySelector('#daz-del-version-btn')?.addEventListener('click', () => showDeleteVersionConfirm(node, panel))
          panel.querySelector('#daz-del-config-btn')?.addEventListener('click', () => showDeleteConfigConfirm(node, panel))
          panel.querySelector('#daz-save-btn')?.addEventListener('click', () => saveConfig(node, panel, 'current'))
          panel.querySelector('#daz-new-version-btn')?.addEventListener('click', () => saveConfig(node, panel, 'new_version'))
        }

        panel.querySelector('#daz-prompt-editor-btn')?.addEventListener('click', () => {
          openPromptEditorFromEdit(node, panel, isNew)
        })

        // Preset buttons (handlers implemented individually)
        panel.querySelector('#daz-apply-preset-btn')?.addEventListener('click', () => openApplyPresetModal(node, panel, isNew))
        panel.querySelector('#daz-save-preset-btn')?.addEventListener('click', () => openSavePresetModal(node, panel, isNew))
        panel.querySelector('#daz-manage-presets-btn')?.addEventListener('click', () => openManagePresetsModal(node, panel))

        node.setDirtyCanvas(true, true)

        if (isNew) {
          try {
            const r = await api.fetchApi(`/daz/presets?class=${encodeURIComponent(CLASS)}`)
            if (r.ok) {
              const ps = await r.json()
              if (ps.length) openApplyPresetModal(node, panel, isNew)
            }
          } catch (e) {}
        }
      }

      // ── Preset field writer ───────────────────────────────────────────────────

      const PRESET_FIELD_MAP = {
        unet_high:  { sel: '#daz-unet-high',              kind: 'name', checkbox: '#daz-unet-high-gguf' },
        unet_low:   { sel: '#daz-unet-low',               kind: 'name', checkbox: '#daz-unet-low-gguf'  },
        vae:        { sel: '#daz-vae',                    kind: 'name'  },
        clip:       { sel: '#daz-clip',                   kind: 'name'  },
        clip_2:     { sel: '#daz-clip-2',                 kind: 'name'  },
        audio_vae:  { sel: '#daz-audio-vae',              kind: 'name'  },
        checkpoint: { sel: '#daz-checkpoint',             kind: 'name'  },
        latent_upscale: { sel: '#daz-latent-upscale',     kind: 'name'  },
        clip_type:  { sel: '#daz-clip-type',              kind: 'raw'   },
        type:       { sel: '#daz-type',                   kind: 'raw'   },
        note:       { sel: '#daz-note',                   kind: 'note'  },
        width:      { sel: '#daz-width',                  kind: 'int'   },
        height:     { sel: '#daz-height',                 kind: 'int'   },
        steps:      { sel: '#daz-steps',                  kind: 'int'   },
        split_step: { sel: '#daz-split-step',             kind: 'int'   },
        total_frames: { sel: '#daz-total-frames',         kind: 'int'   },
        cfg_high:   { sel: ['#daz-cfg-high', '#daz-cfg'], kind: 'float' },
        cfg_low:    { sel: '#daz-cfg-low',                kind: 'float' },
        shift_high: { sel: '#daz-shift-high',             kind: 'float' },
        shift_low:  { sel: '#daz-shift-low',              kind: 'float' },
        fps:        { sel: '#daz-fps',                    kind: 'float' },
      }

      function applyPresetToPanel(panel, preset, profile) {
        for (const field of profile) {
          if (field === 'master_prompt' || field === 'negative_prompt' || field === 'trail_prompt') {
            if (!(field in preset)) continue
            const val = preset[field]
            const sel = field === 'master_prompt' ? '#daz-master-prompt'
                      : field === 'negative_prompt' ? '#daz-negative-prompt' : '#daz-trail-prompt'
            const el = panel.querySelector(sel)
            if (el) el.value = String((val && typeof val === 'object') ? (val.text ?? '') : (val ?? ''))
            continue
          }
          if (field === 'positive_prompt') {
            if (!(field in preset)) continue
            const val = preset.positive_prompt
            const v   = (val && typeof val === 'object') ? val : {}
            const posTA = panel.querySelector('#daz-positive-prompt')
            if (posTA) posTA.value = String(v.text ?? val ?? '')
            const newType = v.type ?? 'smart'
            const posTypeInput = panel.querySelector('#daz-positive-prompt-type')
            if (posTypeInput) posTypeInput.value = newType
            panel.querySelectorAll('input[name^="daz-pos-type-"]').forEach(r => { r.checked = r.value === newType })
            const showPos = newType !== 'smart'
            const posRow  = panel.querySelector('#daz-master-ctrl-row')
            if (posRow) posRow.style.justifyContent = showPos ? 'space-between' : 'flex-end'
            const posWrap = panel.querySelector('#daz-master-position-wrap')
            if (posWrap) posWrap.style.display = showPos ? 'flex' : 'none'
            const posHint = panel.querySelector('#daz-pos-type-hint')
            if (posHint) posHint.textContent = newType === 'smart'
              ? 'Warning! Prompt Relays work better with CFG 1.0'
              : newType === 'beats' ? 'Beats will coerce frame count into full seconds'
              : newType === 'timecode' ? 'Timecode marks each segment\'s start time as [MM:SS]'
              : newType === 'h3' ? 'H3 opens with [Shot 1], marks later segments "At MM:SS.mmm," and merges the master prompt in' : 'Simple prompt will remove all segments'
            continue
          }
          if (field === 'dimensions') {
            if (!(field in preset)) continue
            const d      = fDimensions(preset.dimensions)
            const useEl  = panel.querySelector('#daz-dim-use-image')
            const modeEl = panel.querySelector('#daz-dim-scale-mode')
            const valEl  = panel.querySelector('#daz-dim-scale-value')
            if (useEl)  useEl.checked = d.use_image
            if (modeEl) modeEl.value  = d.mode
            if (valEl)  valEl.value   = String(d.value)
            panel._dazDimsCtl?.setDiv(d.div)
            continue
          }
          if (field === 'loras') {
            if (!(field in preset)) continue
            const loras = (preset.loras && typeof preset.loras === 'object') ? preset.loras : {}
            for (let n = 1; n <= 8; n++) {
              const lora   = loras[`lora_${n}`] ?? {}
              const nameEl = panel.querySelector(`#daz-lora-${n}`)
              const strEl  = panel.querySelector(`#daz-lora-${n}-strength`)
              const enEl   = panel.querySelector(`#daz-lora-${n}-enabled`)
              if (nameEl) nameEl.value   = String(lora.name ?? '')
              if (strEl)  strEl.value    = String(lora.strength ?? 1.0)
              if (enEl)   enEl.checked   = lora.enabled ?? true
            }
            continue
          }
          if (field === 'flags') {
            if (!(field in preset)) continue
            const flags = (preset.flags && typeof preset.flags === 'object') ? preset.flags : {}
            for (let n = 1; n <= 3; n++) {
              const flag    = flags[`flag_${n}`] ?? {}
              const labelEl = panel.querySelector(`#daz-flag-${n}-label`)
              const valEl   = panel.querySelector(`#daz-flag-${n}-value`)
              if (labelEl) labelEl.value = String(flag.label ?? `flag ${n}`)
              if (valEl)   valEl.checked = flag.value ?? false
            }
            continue
          }
          if (field === 'custom') {
            if (!(field in preset)) continue
            const custom = (preset.custom && typeof preset.custom === 'object') ? preset.custom : {}
            for (let n = 1; n <= 2; n++) {
              const param   = custom[`param_${n}`] ?? {}
              const labelEl = panel.querySelector(`#daz-custom-${n}-label`)
              const valEl   = panel.querySelector(`#daz-custom-${n}-value`)
              if (labelEl) labelEl.value = String(param.label ?? `param ${n}`)
              if (valEl)   valEl.value   = String(param.value ?? '')
            }
            continue
          }
          const map = PRESET_FIELD_MAP[field]
          if (!map || !(field in preset)) continue
          const val  = preset[field]
          const sels = Array.isArray(map.sel) ? map.sel : [map.sel]
          let el = null
          for (const s of sels) { el = panel.querySelector(s); if (el) break }
          if (!el) continue
          const v = (val && typeof val === 'object') ? val : {}
          switch (map.kind) {
            case 'name':
              el.value = String(v.name ?? val ?? '')
              if (map.checkbox) {
                const chk = panel.querySelector(map.checkbox)
                if (chk) chk.checked = isGgufFilename(el.value)
              }
              break
            case 'raw':   el.value = String(val ?? '');             break
            case 'note':  el.value = String(v.value ?? val ?? ''); break
            case 'int':   el.value = String(v.value ?? val ?? 0);  break
            case 'float': el.value = String(v.value ?? val ?? 0);  break
          }
        }
        // A preset can carry fps, so re-derive Duration (s) from the frame count
        panel.querySelector('#daz-total-frames')
          ?.dispatchEvent(new Event('input', { bubbles: true }))
        // The dimensions controls constrain each other and the width/height, and
        // a preset writes them straight rather than through their handlers — so
        // re-run the wiring: it drops "Use media size" if this panel has no
        // reference picked, narrows the mode list, and re-derives the size.
        // adopt() first, so the width/height the preset just wrote are taken as
        // the new baseline rather than reverted to what the panel had before.
        panel._dazDimsCtl?.adopt()
        panel._dazDimsCtl?.refresh()
        // The preset writes width/height straight into the fields too, and on a
        // class with no dimensions rows the refresh above is an inert stub.
        panel._dazSizeWarn?.()
      }

      // ── Shared preset modal base ──────────────────────────────────────────────

      async function openPresetModal({ title, subtitle, renderActions }) {
        let presets = []
        try {
          const r = await api.fetchApi(`/daz/presets?class=${encodeURIComponent(CLASS)}`)
          if (r.ok) presets = await r.json()
        } catch (e) {}

        const mo = document.createElement('div')
        mo.style.cssText =
          'position:fixed;inset:0;background:rgba(0,0,0,0.75);z-index:10001;' +
          'display:flex;align-items:center;justify-content:center'
        const mb = document.createElement('div')
        mb.style.cssText =
          'background:#2a2a2a;border:1px solid #555;border-radius:6px;' +
          'padding:20px 24px;width:460px;font-family:monospace'
        mo.appendChild(mb)
        document.body.appendChild(mo)
        mo.addEventListener('click', e => { if (e.target === mo) mo.remove() })

        const noPresets = !presets.length
        const types     = ['All', ...Array.from(new Set(presets.map(p => p.type).filter(Boolean))).sort()]

        function presetLabel(p) {
          const vl = (p.version_label || '').trim()
          return vl
            ? `${p.name} (version ${p.version} - ${vl})`
            : `${p.name} (version ${p.version})`
        }

        function makeOptions(typeFilter = 'All') {
          const visible = typeFilter === 'All' ? presets
            : presets.filter(p => (p.type || '') === typeFilter)
          if (!visible.length)
            return `<option value="" disabled selected>— no presets for this type —</option>`
          return visible.map(p =>
            `<option value="${presets.indexOf(p)}">${esc(presetLabel(p))}</option>`
          ).join('')
        }

        mb.innerHTML = `
          <p style="font-size:13px;color:#ddd;margin:0 0 ${subtitle ? '6px' : '16px'};font-weight:bold">${title}</p>
          ${subtitle ? `<p style="color:#888;font-size:11px;margin:0 0 14px">${subtitle}</p>` : ''}
          ${!hideType ? `
          <div style="margin-bottom:10px">
            <label style="color:#888;font-size:10px;display:block;margin-bottom:3px">Type</label>
            <select id="daz-pm-type" style="${fs}" ${noPresets ? 'disabled' : ''}>
              ${types.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('')}
            </select>
          </div>` : ''}
          <div style="margin-bottom:10px">
            <label style="color:#888;font-size:10px;display:block;margin-bottom:3px">Preset</label>
            <select id="daz-pm-sel" style="${fs}" ${noPresets ? 'disabled' : ''}>${makeOptions()}</select>
          </div>
          <div style="margin-bottom:16px">
            <label style="color:#888;font-size:10px;display:block;margin-bottom:3px">Note</label>
            <textarea id="daz-pm-note" readonly
              style="${fs};resize:none;height:54px;color:#aaa;cursor:default"></textarea>
          </div>
          <div id="daz-pm-error" style="color:#f88;font-size:11px;min-height:16px;margin-bottom:8px"></div>
          <div id="daz-pm-actions"></div>`

        const typeSel   = mb.querySelector('#daz-pm-type')
        const presetSel = mb.querySelector('#daz-pm-sel')
        const noteEl    = mb.querySelector('#daz-pm-note')
        const errorEl   = mb.querySelector('#daz-pm-error')
        const actionsEl = mb.querySelector('#daz-pm-actions')

        function getSelected() {
          const idx = parseInt(presetSel?.value, 10)
          return isNaN(idx) ? null : (presets[idx] ?? null)
        }

        function updateNote() {
          if (noteEl) noteEl.value = getSelected()?.note || ''
        }

        typeSel?.addEventListener('change', () => {
          presetSel.innerHTML = makeOptions(typeSel.value)
          presetSel.dispatchEvent(new Event('change'))
        })
        presetSel?.addEventListener('change', updateNote)
        updateNote()

        renderActions({ mo, mb, actionsEl, presets, noPresets, getSelected, errorEl, presetSel })
      }

      // ── Apply Preset modal ────────────────────────────────────────────────────

      async function openApplyPresetModal(node, panel, isNew) {
        const bGray  = 'font-family:monospace;font-size:11px;padding:4px 14px;border-radius:3px;' +
                       'background:#444;color:#ccc;border:1px solid #666;cursor:pointer'
        const bGreen = 'font-family:monospace;font-size:11px;padding:4px 14px;border-radius:3px;' +
                       'background:#1a5c35;color:#cde;border:1px solid #2a8050;cursor:pointer'

        await openPresetModal({
          title: 'Apply Preset',
          renderActions({ mo, actionsEl, getSelected, presetSel }) {
            actionsEl.innerHTML = `
              <div style="display:flex;justify-content:flex-end;gap:8px">
                <button id="daz-pa-cancel" style="${bGray}">Cancel</button>
                <button id="daz-pa-apply" style="${bGreen}">Apply</button>
              </div>`

            const applyBtn = actionsEl.querySelector('#daz-pa-apply')

            function syncBtn() {
              const has = !!getSelected()
              applyBtn.disabled      = !has
              applyBtn.style.opacity = has ? '1' : '0.4'
              applyBtn.style.cursor  = has ? 'pointer' : 'default'
            }
            presetSel?.addEventListener('change', syncBtn)
            syncBtn()

            actionsEl.querySelector('#daz-pa-cancel').addEventListener('click', () => mo.remove())
            applyBtn.addEventListener('click', async () => {
              const p = getSelected()
              if (!p) return
              applyPresetToPanel(panel, p, p._profile ?? [])
              updateDefaultButtonsState(panel)
              node._dazEditPanelDirty = true
              mo.remove()
              if (!isNew) await saveConfig(node, panel, 'current', true, false, true)
            })
          },
        })
      }

      // ── Save / Update Preset modal ────────────────────────────────────────────

      async function openSavePresetModal(node, panel, isNew) {
        const cw          = node.widgets?.find(w => w.name === 'scene')
        const configLabel = cw?.value

        const bBlue = 'font-family:monospace;font-size:11px;padding:4px 14px;border-radius:3px;' +
                      'background:#1a3a5c;color:#9cd;border:1px solid #2a5080;cursor:pointer'
        const bGray = 'font-family:monospace;font-size:11px;padding:4px 14px;border-radius:3px;' +
                      'background:#444;color:#ccc;border:1px solid #666;cursor:pointer'

        if (isNew || !configLabel || configLabel === '(no configs)') {
          const mo = document.createElement('div')
          mo.style.cssText =
            'position:fixed;inset:0;background:rgba(0,0,0,0.75);z-index:10001;' +
            'display:flex;align-items:center;justify-content:center'
          const mb = document.createElement('div')
          mb.style.cssText =
            'background:#2a2a2a;border:1px solid #555;border-radius:6px;' +
            'padding:20px 24px;width:440px;font-family:monospace'
          mo.appendChild(mb)
          document.body.appendChild(mo)
          mo.addEventListener('click', e => { if (e.target === mo) mo.remove() })
          mb.innerHTML = `
            <p style="font-size:13px;color:#ddd;margin:0 0 12px;font-weight:bold">Save / Update Preset</p>
            <p style="color:#888;font-size:12px;margin:0 0 20px">
              Save the config first before saving it as a preset.
            </p>
            <div style="display:flex;justify-content:flex-end">
              <button id="daz-sp-close" style="${bGray}">Close</button>
            </div>`
          mb.querySelector('#daz-sp-close').addEventListener('click', () => mo.remove())
          return
        }

        await openPresetModal({
          title: 'Save / Update Preset',
          subtitle: 'Find a preset to save or update, or click "Save as New Preset" for a new one.',
          renderActions({ mo, actionsEl, presets, noPresets, getSelected, errorEl, presetSel }) {
            actionsEl.innerHTML = `
              <div style="display:flex;flex-direction:column;gap:6px">
                <div style="display:flex;gap:6px">
                  <button id="daz-sp-update" style="${bBlue};flex:1" ${noPresets ? 'disabled' : ''}>Update the Version</button>
                  <button id="daz-sp-newver" style="${bBlue};flex:1" ${noPresets ? 'disabled' : ''}>Save as new Version</button>
                  <button id="daz-sp-new"    style="${bBlue};flex:1">Save as New Preset</button>
                </div>
                <div style="display:flex;justify-content:flex-end">
                  <button id="daz-sp-cancel" style="${bGray}">Cancel</button>
                </div>
              </div>`

            const updateBtn = actionsEl.querySelector('#daz-sp-update')
            const newVerBtn = actionsEl.querySelector('#daz-sp-newver')
            const newBtn    = actionsEl.querySelector('#daz-sp-new')

            function syncBtns() {
              const has = !!getSelected()
              ;[updateBtn, newVerBtn].forEach(btn => {
                if (!btn) return
                btn.disabled      = !has
                btn.style.opacity = has ? '1' : '0.4'
                btn.style.cursor  = has ? 'pointer' : 'default'
              })
            }
            presetSel?.addEventListener('change', syncBtns)
            syncBtns()

            actionsEl.querySelector('#daz-sp-cancel').addEventListener('click', () => mo.remove())

            async function doSave(btn, presetName, presetVersion) {
              const orig = btn.textContent
              btn.textContent = 'Saving…'
              btn.disabled    = true
              if (errorEl) errorEl.textContent = ''
              try {
                const r = await api.fetchApi('/daz/preset-save', {
                  method: 'POST', headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    class:          CLASS,
                    preset_name:    presetName,
                    preset_version: presetVersion,
                    config_file:    currentFile(node),
                    config_label:   configLabel,
                    config_version: node._dazCurrentVersion || '1',
                  }),
                })
                const result = await r.json()
                if (!r.ok || result.error) throw new Error(result.error || r.statusText)
                mo.remove()
              } catch (e) {
                if (errorEl) errorEl.textContent = `Error: ${e.message}`
                btn.textContent = orig
                btn.disabled    = false
                syncBtns()
              }
            }

            updateBtn?.addEventListener('click', async () => {
              const p = getSelected()
              if (!p) return
              await doSave(updateBtn, p.name, String(p.version))
            })

            newVerBtn?.addEventListener('click', async () => {
              const p = getSelected()
              if (!p) return
              const maxVer = Math.max(0, ...presets
                .filter(q => q.name === p.name)
                .map(q => parseInt(q.version, 10) || 0))
              await doSave(newVerBtn, p.name, String(maxVer + 1))
            })

            newBtn?.addEventListener('click', async () => {
              const subMo = document.createElement('div')
              subMo.style.cssText =
                'position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:10002;' +
                'display:flex;align-items:center;justify-content:center'
              const subMb = document.createElement('div')
              subMb.style.cssText =
                'background:#2a2a2a;border:1px solid #555;border-radius:6px;' +
                'padding:20px 24px;width:400px;font-family:monospace'
              subMo.appendChild(subMb)
              document.body.appendChild(subMo)
              subMo.addEventListener('click', e => { if (e.target === subMo) subMo.remove() })

              subMb.innerHTML = `
                <p style="font-size:13px;color:#ddd;margin:0 0 16px;font-weight:bold">Save as New Preset</p>
                ${!hideType ? `
                <div style="margin-bottom:10px">
                  <label style="color:#888;font-size:10px;display:block;margin-bottom:3px">Type</label>
                  <select id="daz-spnew-type" style="${fs}">
                    <option value="">— no type —</option>
                    <option value="I2V">I2V</option>
                    <option value="T2V">T2V</option>
                    <option value="MULTI">MULTI</option>
                  </select>
                </div>` : ''}
                <div style="margin-bottom:10px">
                  <label style="color:#888;font-size:10px;display:block;margin-bottom:3px">Preset Name</label>
                  <input id="daz-spnew-name" type="text" placeholder="Preset name…"
                    style="${fs}" autocomplete="off">
                </div>
                <div style="margin-bottom:10px">
                  <label style="color:#888;font-size:10px;display:block;margin-bottom:3px">Version Label</label>
                  <input id="daz-spnew-label" type="text" placeholder="Optional label…"
                    style="${fs}" autocomplete="off">
                </div>
                <div style="margin-bottom:16px">
                  <label style="color:#888;font-size:10px;display:block;margin-bottom:3px">Note</label>
                  <textarea id="daz-spnew-note" placeholder="Optional note…"
                    style="${fs};resize:none;height:60px"></textarea>
                </div>
                <div id="daz-spnew-error"
                  style="color:#f88;font-size:11px;min-height:16px;margin-bottom:8px"></div>
                <div style="display:flex;justify-content:flex-end;gap:8px">
                  <button id="daz-spnew-cancel" style="${bGray}">Cancel</button>
                  <button id="daz-spnew-save"   style="${bBlue}">Save</button>
                </div>`

              subMb.querySelector('#daz-spnew-cancel').addEventListener('click', () => subMo.remove())

              const typeInput  = subMb.querySelector('#daz-spnew-type')
              if (typeInput) {
                const panelType = panel.querySelector('#daz-type')?.value || ''
                if (['I2V', 'T2V', 'MULTI'].includes(panelType)) typeInput.value = panelType
              }
              const nameInput  = subMb.querySelector('#daz-spnew-name')
              const labelInput = subMb.querySelector('#daz-spnew-label')
              const noteInput  = subMb.querySelector('#daz-spnew-note')
              const saveSubBtn = subMb.querySelector('#daz-spnew-save')
              const errSubEl   = subMb.querySelector('#daz-spnew-error')

              nameInput?.focus()

              saveSubBtn?.addEventListener('click', async () => {
                const name = (nameInput?.value ?? '').trim()
                if (!name) {
                  if (errSubEl) errSubEl.textContent = 'Preset name is required.'
                  nameInput?.focus()
                  return
                }
                const clash = presets.some(
                  p => p.class === CLASS && p.name === name && String(p.version) === '1'
                )
                if (clash) {
                  if (errSubEl) errSubEl.textContent = `A preset named "${name}" (version 1) already exists.`
                  nameInput?.focus()
                  return
                }
                const orig = saveSubBtn.textContent
                saveSubBtn.textContent = 'Saving…'
                saveSubBtn.disabled    = true
                if (errSubEl) errSubEl.textContent = ''
                try {
                  const body = {
                    class:                CLASS,
                    preset_name:          name,
                    preset_version:       '1',
                    preset_version_label: (labelInput?.value ?? '').trim(),
                    preset_note:          (noteInput?.value  ?? '').trim(),
                    config_file:          currentFile(node),
                    config_label:         configLabel,
                    config_version:       node._dazCurrentVersion || '1',
                  }
                  if (typeInput) body.preset_type = typeInput.value
                  const r = await api.fetchApi('/daz/preset-save', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                  })
                  const result = await r.json()
                  if (!r.ok || result.error) throw new Error(result.error || r.statusText)
                  subMo.remove()
                  mo.remove()
                } catch (e) {
                  if (errSubEl) errSubEl.textContent = `Error: ${e.message}`
                  saveSubBtn.textContent = orig
                  saveSubBtn.disabled    = false
                }
              })
            })
          },
        })
      }

      // ── Manage Presets modal ──────────────────────────────────────────────────

      async function openManagePresetsModal(node, panel) {
        const bRed  = 'font-family:monospace;font-size:11px;padding:4px 14px;border-radius:3px;' +
                      'background:#5c1a1a;color:#f99;border:1px solid #8a2020;cursor:pointer'
        const bGray = 'font-family:monospace;font-size:11px;padding:4px 14px;border-radius:3px;' +
                      'background:#444;color:#ccc;border:1px solid #666;cursor:pointer'

        await openPresetModal({
          title: 'Manage Presets',
          renderActions({ mo, actionsEl, noPresets, getSelected, errorEl, presetSel }) {
            actionsEl.innerHTML = `
              <div style="display:flex;flex-direction:column;gap:6px">
                <div style="display:flex;gap:6px">
                  <button id="daz-mp-delpreset" style="${bRed};flex:1" ${noPresets ? 'disabled' : ''}>Delete Preset</button>
                  <button id="daz-mp-delver"    style="${bRed};flex:1" ${noPresets ? 'disabled' : ''}>Delete Version</button>
                </div>
                <div style="display:flex;justify-content:flex-end">
                  <button id="daz-mp-cancel" style="${bGray}">Cancel</button>
                </div>
              </div>`

            const delPresetBtn = actionsEl.querySelector('#daz-mp-delpreset')
            const delVerBtn    = actionsEl.querySelector('#daz-mp-delver')

            function syncBtns() {
              const has = !!getSelected()
              ;[delPresetBtn, delVerBtn].forEach(btn => {
                if (!btn) return
                btn.disabled      = !has
                btn.style.opacity = has ? '1' : '0.4'
                btn.style.cursor  = has ? 'pointer' : 'default'
              })
            }
            presetSel?.addEventListener('change', syncBtns)
            syncBtns()

            actionsEl.querySelector('#daz-mp-cancel').addEventListener('click', () => mo.remove())

            async function doDelete(btn, presetName, presetVersion) {
              const orig = btn.textContent
              btn.textContent = 'Deleting…'
              btn.disabled    = true
              if (errorEl) errorEl.textContent = ''
              try {
                const body = { class: CLASS, preset_name: presetName }
                if (presetVersion !== undefined) body.preset_version = presetVersion
                const r = await api.fetchApi('/daz/preset-delete', {
                  method: 'POST', headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(body),
                })
                const result = await r.json()
                if (!r.ok || result.error) throw new Error(result.error || r.statusText)
                mo.remove()
              } catch (e) {
                if (errorEl) errorEl.textContent = `Error: ${e.message}`
                btn.textContent = orig
                btn.disabled    = false
                syncBtns()
              }
            }

            delPresetBtn?.addEventListener('click', async () => {
              const p = getSelected()
              if (!p) return
              await doDelete(delPresetBtn, p.name)
            })

            delVerBtn?.addEventListener('click', async () => {
              const p = getSelected()
              if (!p) return
              await doDelete(delVerBtn, p.name, String(p.version))
            })
          },
        })
      }

      // ── Prompt editor integration ─────────────────────────────────────────

      function openPromptEditorFromUse(node) {
        if (!window.DazPromptEditor) return
        window.DazPromptEditor.open({
          detail: node[keys.detail] || {},
          defaultNegativePrompt: cfg.defaultNegativePrompt ?? '',
          defaultMasterPrompt:   cfg.defaultMasterPrompt ?? '',
          defaultTrailPrompt:    cfg.defaultTrailPrompt ?? '',
          workflowType:          node[keys.detail]?.type || '',
          historyKey:            `${CLASS}|${currentFile(node)}|${node.widgets?.find(w => w.name === 'scene')?.value}|${node._dazCurrentVersion || '1'}`,
          onSave: async (updates) => {
            const cw    = node.widgets?.find(w => w.name === 'scene')
            const label = cw?.value
            if (!label || label === '(no configs)') return
            const detail = node[keys.detail] || {}
            try {
              const r = await api.fetchApi('/daz/workflow-config-save', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  label, class: CLASS, file: currentFile(node), new_name: detail.name || '',
                  version: node._dazCurrentVersion || '1', save_mode: 'current',
                  master_prompt:   updates.master_prompt,
                  positive_prompt: updates.positive_prompt,
                  negative_prompt: updates.negative_prompt,
                  trail_prompt:    updates.trail_prompt,
                  total_frames:    updates.total_frames,
                  fps:             updates.fps,
                }),
              })
              const result = await r.json()
              if (!r.ok || result.error) throw new Error(result.error || r.statusText)
              await reloadNodeConfigs(node)
              if (cw) cw.value = result.label
              syncWidget(node)
              const detailUrl = configsUrl(node,
                `/daz/workflow-config-detail?class=${encodeURIComponent(CLASS)}&label=${encodeURIComponent(result.label)}&version=${encodeURIComponent(node._dazCurrentVersion || '1')}`)
              const detailResp = await api.fetchApi(detailUrl)
              if (detailResp.ok) node[keys.detail] = await detailResp.json()
              renderUseMode(node, node[keys.detail])
            } catch (err) {
              console.warn(`[DAZ TOOLS] ${cfg.nodeDataName}: prompt editor save failed`, err)
            }
          },
        })
      }

      function openPromptEditorFromEdit(node, wrap, isNewConfig = false) {
        if (!window.DazPromptEditor) return
        const posType     = wrap.querySelector('#daz-positive-prompt-type')?.value || 'smart'
        const masterPosEl = wrap.querySelector('#daz-master-position')
        const masterPos    = masterPosEl?.checked ? 'after' : 'before'
        window.DazPromptEditor.open({
          defaultNegativePrompt: cfg.defaultNegativePrompt ?? '',
          defaultMasterPrompt:   cfg.defaultMasterPrompt ?? '',
          defaultTrailPrompt:    cfg.defaultTrailPrompt ?? '',
          workflowType:          wrap.querySelector('#daz-type')?.value || '',
          historyKey:            `${CLASS}|edit|${node.id}`,
          detail: {
            master_prompt:   { text: wrap.querySelector('#daz-master-prompt')?.value   ?? '', position: masterPos },
            positive_prompt: { text: wrap.querySelector('#daz-positive-prompt')?.value ?? '', type: posType },
            negative_prompt: { text: wrap.querySelector('#daz-negative-prompt')?.value ?? '' },
            trail_prompt:    { text: wrap.querySelector('#daz-trail-prompt')?.value ?? '' },
            total_frames:    { value: parseInt(wrap.querySelector('#daz-total-frames')?.value ?? '0', 10) },
            fps:             { value: parseFloat(wrap.querySelector('#daz-fps')?.value ?? '0') },
          },
          onSave: (updates) => {
            const masterTA = wrap.querySelector('#daz-master-prompt')
            if (masterTA) masterTA.value = updates.master_prompt.text
            if (masterPosEl) masterPosEl.checked = updates.master_prompt.position === 'after'
            const posTA = wrap.querySelector('#daz-positive-prompt')
            if (posTA) posTA.value = updates.positive_prompt.text
            const newType = updates.positive_prompt.type
            const posTypeInput = wrap.querySelector('#daz-positive-prompt-type')
            if (posTypeInput) posTypeInput.value = newType
            wrap.querySelectorAll('input[name^="daz-pos-type-"]').forEach(r => { r.checked = r.value === newType })
            const showPos = newType !== 'smart'
            const posRow  = wrap.querySelector('#daz-master-ctrl-row')
            if (posRow) posRow.style.justifyContent = showPos ? 'space-between' : 'flex-end'
            const posWrap = wrap.querySelector('#daz-master-position-wrap')
            if (posWrap) posWrap.style.display = showPos ? 'flex' : 'none'
            const posHint = wrap.querySelector('#daz-pos-type-hint')
            if (posHint) posHint.textContent = newType === 'smart'
              ? 'Warning! Prompt Relays work better with CFG 1.0'
              : newType === 'beats' ? 'Beats will coerce frame count into full seconds'
              : newType === 'timecode' ? 'Timecode marks each segment\'s start time as [MM:SS]'
              : newType === 'h3' ? 'H3 opens with [Shot 1], marks later segments "At MM:SS.mmm," and merges the master prompt in' : 'Simple prompt will remove all segments'
            const negTA = wrap.querySelector('#daz-negative-prompt')
            if (negTA) negTA.value = updates.negative_prompt.text
            const trailInput = wrap.querySelector('#daz-trail-prompt')
            if (trailInput) trailInput.value = updates.trail_prompt.text
            const framesInput = wrap.querySelector('#daz-total-frames')
            if (framesInput) framesInput.value = updates.total_frames.value
            const fpsInput = wrap.querySelector('#daz-fps')
            if (fpsInput) fpsInput.value = updates.fps.value
            // Announce the new frame count so the Duration (s) field follows it
            framesInput?.dispatchEvent(new Event('input', { bubbles: true }))
            // Do not save immediately — let the user decide via Save / +Version
            node._dazEditPanelDirty = true
          },
        })
      }

      // ── Create new config ─────────────────────────────────────────────────

      async function createConfig(node, wrap) {
        const nameInput = wrap.querySelector('#daz-config-name')
        const name      = nameInput?.value.trim() ?? ''
        const errDiv    = wrap.querySelector('#daz-save-error')
        if (!name) {
          if (errDiv) errDiv.textContent = 'Config name is required.'
          nameInput?.focus()
          return
        }
        const createBtn = wrap.querySelector('#daz-create-btn')
        if (!createBtn || !errDiv) return
        createBtn.textContent = 'Creating…'
        createBtn.disabled    = true
        errDiv.textContent    = ''

        const payload = {
          name, class: CLASS, file: currentFile(node),
          version_label: wrap.querySelector('#daz-version-label')?.value ?? '',
          group: { name: wrap.querySelector('#daz-group')?.value ?? '' },
          type:  wrap.querySelector('#daz-type')?.value ?? '',
          ...buildPayload(wrap),
        }

        try {
          const r = await api.fetchApi('/daz/workflow-config-create', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          })
          if (r.status === 409) {
            createBtn.textContent = 'Create'
            createBtn.disabled    = false
            showNameClashModal(wrap.querySelector('#daz-config-name'), () => createConfig(node, wrap))
            return
          }
          const result = await r.json()
          if (!r.ok || result.error) throw new Error(result.error || r.statusText)

          const newType  = (!payload.type || payload.type === 'all') ? 'All' : payload.type
          const newGroup = payload.group?.name || 'All'

          if (node[keys.editOverlay]) { node[keys.editOverlay].remove(); node[keys.editOverlay] = null }
          node[keys.editMode] = false

          await reloadNodeConfigs(node)
          if (node._dazTypeFilter !== 'All') {
            if (node._dazTypeFilterWidget) node._dazTypeFilterWidget.value = newType
            node._dazTypeFilter = newType
          }
          updateGroupFilterWidget(node)
          if (node._dazGroupFilter !== 'All') {
            if (node._dazGroupFilterWidget) node._dazGroupFilterWidget.value = newGroup
            node._dazGroupFilter = newGroup
          }
          syncWidget(node)
          const configWidget = node.widgets?.find(w => w.name === 'scene')
          if (configWidget) configWidget.value = result.label

          await reloadVersionWidget(node, result.label, result.version || '1')

          const detailUrl = configsUrl(node,
            `/daz/workflow-config-detail?class=${encodeURIComponent(CLASS)}&label=${encodeURIComponent(result.label)}&version=${encodeURIComponent(result.version || '1')}`)
          const detailResp = await api.fetchApi(detailUrl)
          if (detailResp.ok) node[keys.detail] = await detailResp.json()

          renderUseMode(node, node[keys.detail] || {})
        } catch (e) {
          createBtn.textContent = 'Create'
          createBtn.disabled    = false
          errDiv.textContent    = `Error: ${e.message}`
        }
      }

      // ── Save existing config ──────────────────────────────────────────────

      async function saveConfig(node, wrap, saveMode = 'current', skipRescale = false, nameChangeConfirmed = false, keepPanelOpen = false, thenFn = null) {
        const cw    = node.widgets?.find(w => w.name === 'scene')
        const label = cw?.value
        if (!label || label === '(no configs)') return

        // A New/Duplicate Take panel always adds a take, whichever path saves it
        // (Save, the pre-duplicate modal); saveMode still picks the button to update
        const serverMode = wrap._dazNewTake ? 'new_version' : saveMode
        const saveBtn   = wrap.querySelector('#daz-save-btn')
        const nvBtn     = wrap.querySelector('#daz-new-version-btn')
        const errorDiv  = wrap.querySelector('#daz-save-error')
        const activeBtn = saveMode === 'new_version' ? nvBtn : saveBtn
        if (!activeBtn || !errorDiv) return

        const newName = wrap.querySelector('#daz-config-name')?.value.trim() ?? ''
        if (!newName) {
          errorDiv.textContent = 'Config name is required.'
          wrap.querySelector('#daz-config-name')?.focus()
          return
        }

        if (!nameChangeConfirmed && newName !== (node[keys.detail]?.name || '')) {
          showNameChangeConfirm(node, wrap, saveMode, skipRescale, keepPanelOpen, thenFn)
          return
        }

        activeBtn.textContent = saveMode === 'new_version' ? 'Adding…' : 'Saving…'
        activeBtn.disabled    = true
        errorDiv.textContent  = ''

        if (!skipRescale && window.DazPromptEditor?.rescalePrompt) {
          const oldTotal = fValue((node[keys.detail] || {}).total_frames)
          const newTotal = parseInt(wrap.querySelector('#daz-total-frames')?.value ?? '0', 10) || 0
          if (oldTotal > 0 && newTotal > 0 && oldTotal !== newTotal) {
            const posTA   = wrap.querySelector('#daz-positive-prompt')
            const posType = wrap.querySelector('#daz-positive-prompt-type')?.value || 'smart'
            const oldFps  = fValue((node[keys.detail] || {}).fps)
            if (posTA) posTA.value = window.DazPromptEditor.rescalePrompt(posTA.value, posType, oldTotal, newTotal, oldFps)
          }
        }

        const versionLabelEl = wrap.querySelector('#daz-version-label')
        const versionLabel   = versionLabelEl?.value ?? ''
        const originalLabel  = versionLabelEl?.dataset.original ?? ''
        const payload = {
          label, class: CLASS, file: currentFile(node), new_name: newName,
          version: node._dazCurrentVersion || '1', save_mode: serverMode,
          version_label: serverMode === 'new_version'
            ? (versionLabel === originalLabel ? (versionLabel ? 'alt ' + versionLabel : '') : versionLabel)
            : versionLabel,
          group: { name: wrap.querySelector('#daz-group')?.value ?? '' },
          type:  wrap.querySelector('#daz-type')?.value ?? '',
          ...buildPayload(wrap),
        }

        try {
          const r = await api.fetchApi('/daz/workflow-config-save', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          })
          if (r.status === 409) {
            activeBtn.textContent = saveMode === 'new_version' ? 'Save as New Take' : 'Save'
            activeBtn.disabled    = false
            showNameClashModal(wrap.querySelector('#daz-config-name'), () => saveConfig(node, wrap, saveMode, true, true, keepPanelOpen, thenFn))
            return
          }
          const result = await r.json()
          if (!r.ok || result.error) throw new Error(result.error || r.statusText)

          if (!keepPanelOpen) {
            if (node[keys.editOverlay]) { node[keys.editOverlay].remove(); node[keys.editOverlay] = null }
            node[keys.editMode] = false
          } else {
            activeBtn.textContent = saveMode === 'new_version' ? 'Save as New Take' : 'Save'
            activeBtn.disabled    = false
          }

          await reloadNodeConfigs(node)
          const saveType  = (!payload.type || payload.type === 'all') ? 'All' : payload.type
          const saveGroup = payload.group?.name || 'All'
          if (node._dazTypeFilter !== 'All') {
            if (node._dazTypeFilterWidget) node._dazTypeFilterWidget.value = saveType
            node._dazTypeFilter = saveType
          }
          updateGroupFilterWidget(node)
          if (node._dazGroupFilter !== 'All') {
            if (node._dazGroupFilterWidget) node._dazGroupFilterWidget.value = saveGroup
            node._dazGroupFilter = saveGroup
          }
          syncWidget(node)
          const configWidget = node.widgets?.find(w => w.name === 'scene')
          if (configWidget) configWidget.value = result.label

          await reloadVersionWidget(node, result.label, result.version)
          node._dazCurrentVersion = result.version

          const detailUrl = configsUrl(node,
            `/daz/workflow-config-detail?class=${encodeURIComponent(CLASS)}&label=${encodeURIComponent(result.label)}&version=${encodeURIComponent(result.version)}`)
          const detailResp = await api.fetchApi(detailUrl)
          if (detailResp.ok) node[keys.detail] = await detailResp.json()

          node._dazEditPanelDirty = false
          // The new take now exists; a panel kept open edits it from here on
          wrap._dazNewTake = false
          if (nvBtn) { nvBtn.disabled = false; nvBtn.style.opacity = '1'; nvBtn.style.cursor = 'pointer' }
          if (!keepPanelOpen) renderUseMode(node, node[keys.detail] || {})
          thenFn?.()
          return true
        } catch (e) {
          activeBtn.textContent = saveMode === 'new_version' ? 'Save as New Take' : 'Save'
          activeBtn.disabled    = false
          errorDiv.textContent  = `Error: ${e.message}`
        }
      }

      // ── Pre-duplicate: handle unsaved changes ─────────────────────────────

      function showPreDuplicateModal(node, wrap, nextFn = () => showDuplicateModal(node, wrap)) {
        const overlay = document.createElement('div')
        overlay.style.cssText = [
          'position:fixed;top:0;left:0;right:0;bottom:0',
          'background:rgba(0,0,0,0.75);z-index:10000',
          'display:flex;align-items:center;justify-content:center',
        ].join(';')
        const box = document.createElement('div')
        box.style.cssText = [
          'background:#2a2a2a;border:1px solid #555;border-radius:6px',
          'padding:20px 24px;width:440px;font-family:monospace',
        ].join(';')
        const rowBtn = 'font-family:monospace;font-size:11px;padding:8px 12px;border-radius:3px;' +
          'cursor:pointer;border:1px solid #555;width:100%;text-align:left;margin-bottom:6px;' +
          'background:#1a1a1a;color:#ddd;display:block'
        box.innerHTML = `
          <p style="font-size:13px;color:#ddd;margin:0 0 10px">Duplicate — unsaved changes</p>
          <p style="font-size:11px;color:#888;margin:0 0 14px">
            The edit panel may have unsaved changes. What would you like to do?
          </p>
          <button id="pdm-save-first" style="${rowBtn}">
            Save current version first<br>
            <span style="color:#666;font-size:10px">Saves edits, then shows duplicate options</span>
          </button>
          <button id="pdm-discard" style="${rowBtn}">
            Discard changes, then duplicate<br>
            <span style="color:#666;font-size:10px">Reverts unsaved prompt edits, then shows duplicate options</span>
          </button>
          <button id="pdm-save-only" style="${rowBtn}">
            Save and go ahead<br>
            <span style="color:#666;font-size:10px">Saves edits and returns to use mode (no duplicate)</span>
          </button>
          <div style="display:flex;justify-content:flex-end;margin-top:10px">
            <button id="pdm-cancel"
              style="font-family:monospace;font-size:11px;padding:4px 14px;
                     background:#444;color:#ccc;border:1px solid #666;border-radius:3px;cursor:pointer">
              Cancel
            </button>
          </div>
        `
        overlay.appendChild(box)
        document.body.appendChild(overlay)
        overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove() })

        box.querySelector('#pdm-cancel')?.addEventListener('click', () => overlay.remove())

        // Save current version, then show duplicate options (panel stays open).
        // thenFn ensures nextFn fires even if a name-change or name-clash
        // sub-dialog intercepts the save flow.
        box.querySelector('#pdm-save-first')?.addEventListener('click', () => {
          overlay.remove()
          saveConfig(node, wrap, 'current', false, false, true, nextFn)
        })

        // Discard prompt-editor changes, then show duplicate options
        box.querySelector('#pdm-discard')?.addEventListener('click', () => {
          overlay.remove()
          const detail = node[keys.detail] || {}
          const posType = fType(detail.positive_prompt)
          const masterTA = wrap.querySelector('#daz-master-prompt')
          if (masterTA) masterTA.value = fText(detail.master_prompt)
          const masterPosEl = wrap.querySelector('#daz-master-position')
          if (masterPosEl) masterPosEl.checked = fPosition(detail.master_prompt) === 'after'
          const posTA = wrap.querySelector('#daz-positive-prompt')
          if (posTA) posTA.value = fText(detail.positive_prompt)
          const posTypeInput = wrap.querySelector('#daz-positive-prompt-type')
          if (posTypeInput) posTypeInput.value = posType
          wrap.querySelectorAll('input[name^="daz-pos-type-"]').forEach(r => { r.checked = r.value === posType })
          const showPos = posType !== 'smart'
          const posRow  = wrap.querySelector('#daz-master-ctrl-row')
          if (posRow) posRow.style.justifyContent = showPos ? 'space-between' : 'flex-end'
          const posWrap = wrap.querySelector('#daz-master-position-wrap')
          if (posWrap) posWrap.style.display = showPos ? 'flex' : 'none'
          const posHint = wrap.querySelector('#daz-pos-type-hint')
          if (posHint) posHint.textContent = posType === 'smart'
            ? 'Warning! Prompt Relays work better with CFG 1.0'
            : posType === 'beats' ? 'Beats will coerce frame count into full seconds'
            : posType === 'timecode' ? 'Timecode marks each segment\'s start time as [MM:SS]'
            : posType === 'h3' ? 'H3 opens with [Shot 1], marks later segments "At MM:SS.mmm," and merges the master prompt in' : 'Simple prompt will remove all segments'
          const negTA = wrap.querySelector('#daz-negative-prompt')
          if (negTA) negTA.value = fText(detail.negative_prompt)
          const trailTA = wrap.querySelector('#daz-trail-prompt')
          if (trailTA) trailTA.value = fText(detail.trail_prompt)
          const framesInput = wrap.querySelector('#daz-total-frames')
          if (framesInput) framesInput.value = fValue(detail.total_frames)
          const fpsInput = wrap.querySelector('#daz-fps')
          if (fpsInput) fpsInput.value = fValue(detail.fps)
          // Announce the new frame count so the Duration (s) field follows it
          framesInput?.dispatchEvent(new Event('input', { bubbles: true }))
          node._dazEditPanelDirty = false
          nextFn()
        })

        // Save normally and return to use mode (no duplicate)
        box.querySelector('#pdm-save-only')?.addEventListener('click', () => {
          overlay.remove()
          saveConfig(node, wrap, 'current')
        })
      }

      // ── Duplicate config ──────────────────────────────────────────────────

      function showDuplicateModal(node, wrap, targetFile = null) {
        const data         = node[keys.detail] || {}
        const originalName = data.name || ''
        if (!originalName) return

        const overlay = document.createElement('div')
        overlay.style.cssText = [
          'position:fixed;top:0;left:0;right:0;bottom:0',
          'background:rgba(0,0,0,0.75);z-index:10000',
          'display:flex;align-items:center;justify-content:center',
        ].join(';')
        const box = document.createElement('div')
        box.style.cssText = [
          'background:#2a2a2a;border:1px solid #555;border-radius:6px',
          'padding:20px 24px;width:400px;font-family:monospace',
        ].join(';')
        const fieldStyle = 'width:100%;background:#000;color:#ddd;border:1px solid #555;border-radius:4px;font-size:11px;font-family:monospace;padding:4px 8px;box-sizing:border-box'
        const btnStyle   = 'font-family:monospace;font-size:11px;padding:7px 12px;border-radius:3px;cursor:pointer;border:1px solid #555;width:100%;text-align:left;margin-bottom:6px;background:#1a1a1a;color:#ddd'
        const newVerBtnHtml = targetFile ? '' :
          `<button id="dup-new-ver"  style="${btnStyle};border-color:#2a5080;color:#9cd">Duplicate as a new take in this scene</button>`
        const nameHint = targetFile ? 'New scene name:' : 'New scene name (options 1 &amp; 2):'
        const destHtml = targetFile
          ? `<p style="font-size:11px;color:#888;margin:0 0 12px">Destination movie file: <span style="color:#9cd">${esc(targetFile.replace(/\.json$/, ''))}</span></p>`
          : ''
        box.innerHTML = `
          <p style="font-size:13px;color:#ddd;margin:0 0 12px">Duplicate &ldquo;${esc(originalName)}&rdquo;</p>
          ${destHtml}
          <p style="font-size:11px;color:#888;margin:0 0 4px">${nameHint}</p>
          <input id="dup-name" type="text" value="${esc('Copy of ' + originalName)}"
            style="${fieldStyle};margin-bottom:14px">
          <button id="dup-all-sets" style="${btnStyle}">Duplicate as a new scene with all takes</button>
          <button id="dup-cur-set"  style="${btnStyle}">Duplicate as a new scene with the current take</button>
          ${newVerBtnHtml}
          <div style="display:flex;justify-content:flex-end;margin-top:10px">
            <button id="dup-cancel" style="font-family:monospace;font-size:11px;padding:4px 14px;background:#444;color:#ccc;border:1px solid #666;border-radius:3px;cursor:pointer">Cancel</button>
          </div>
        `
        overlay.appendChild(box)
        document.body.appendChild(overlay)
        overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove() })
        box.querySelector('#dup-cancel')?.addEventListener('click', () => overlay.remove())
        box.querySelector('#dup-all-sets')?.addEventListener('click', () => {
          const n = box.querySelector('#dup-name')?.value.trim() || `Copy of ${originalName}`
          overlay.remove()
          duplicateConfigToNew(node, wrap, n, 'all_sets', targetFile)
        })
        box.querySelector('#dup-cur-set')?.addEventListener('click', () => {
          const n = box.querySelector('#dup-name')?.value.trim() || `Copy of ${originalName}`
          overlay.remove()
          duplicateConfigToNew(node, wrap, n, 'current_set', targetFile)
        })
        box.querySelector('#dup-new-ver')?.addEventListener('click', () => {
          overlay.remove()
          saveConfig(node, wrap, 'new_version')
        })
      }

      // ── Duplicate into another movie file ─────────────────────────────────

      async function showMovieFilePickerModal(node, wrap) {
        let files = []
        try {
          const r = await api.fetchApi('/daz/config-files')
          if (r.ok) files = await r.json()
        } catch (e) {
          console.warn(`[DAZ TOOLS] ${cfg.nodeDataName}: could not load movie files`, e)
        }
        const curFile = currentFile(node) || 'dx_workflow_configs.json'
        files = files.filter(f => f.file !== curFile)

        const overlay = document.createElement('div')
        overlay.style.cssText = [
          'position:fixed;top:0;left:0;right:0;bottom:0',
          'background:rgba(0,0,0,0.75);z-index:10000',
          'display:flex;align-items:center;justify-content:center',
        ].join(';')
        const box = document.createElement('div')
        box.style.cssText = [
          'background:#2a2a2a;border:1px solid #555;border-radius:6px',
          'padding:20px 24px;width:380px;font-family:monospace',
        ].join(';')
        const itemStyle = 'padding:6px 8px;border-radius:3px;cursor:pointer;color:#ddd;font-size:11px'
        const listHtml = files.length
          ? files.map((f, i) => `
              <div class="daz-mf-item" data-file="${esc(f.file)}"
                style="${itemStyle}${i === 0 ? ';background:#1a3a5c' : ''}">
                ${esc(fileLabel(f))}
              </div>`).join('')
          : `<div style="color:#888;font-size:11px;padding:6px 2px">No other movie files available.</div>`
        box.innerHTML = `
          <p style="font-size:13px;color:#ddd;margin:0 0 12px">Available Movie Files</p>
          <div id="daz-mf-list" style="max-height:220px;overflow-y:auto;border:1px solid #444;border-radius:4px;margin-bottom:14px;background:#1a1a1a;padding:4px">
            ${listHtml}
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button id="daz-mf-cancel" style="font-family:monospace;font-size:11px;padding:4px 14px;background:#444;color:#ccc;border:1px solid #666;border-radius:3px;cursor:pointer">Cancel</button>
            <button id="daz-mf-duplicate" style="font-family:monospace;font-size:11px;padding:4px 14px;border-radius:3px;cursor:pointer;${
              files.length
                ? 'background:#1a5c35;color:#cde;border:1px solid #2a8050'
                : 'background:#333;color:#777;border:1px solid #555;cursor:default'
            }" ${files.length ? '' : 'disabled'}>Duplicate</button>
          </div>
        `
        overlay.appendChild(box)
        document.body.appendChild(overlay)
        overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove() })
        box.querySelector('#daz-mf-cancel')?.addEventListener('click', () => overlay.remove())

        let selectedFile = files[0]?.file ?? null
        box.querySelectorAll('.daz-mf-item').forEach(el => {
          el.addEventListener('click', () => {
            box.querySelectorAll('.daz-mf-item').forEach(o => { o.style.background = '' })
            el.style.background = '#1a3a5c'
            selectedFile = el.dataset.file
          })
        })

        box.querySelector('#daz-mf-duplicate')?.addEventListener('click', () => {
          if (!selectedFile) return
          overlay.remove()
          showDuplicateModal(node, wrap, selectedFile)
        })
      }

      async function duplicateConfigToNew(node, wrap, newName, duplicateMode, targetFile = null) {
        const cw    = node.widgets?.find(w => w.name === 'scene')
        const label = cw?.value
        if (!label || label === '(no configs)') return
        const errDiv = wrap.querySelector('#daz-save-error')
        const dupBtn = wrap.querySelector(targetFile ? '#daz-duplicate-other-btn' : '#daz-duplicate-btn')
        const dupBtnText = dupBtn?.textContent
        if (dupBtn) { dupBtn.textContent = 'Duplicating…'; dupBtn.disabled = true }
        if (errDiv) errDiv.textContent = ''

        const srcType  = (!node[keys.detail]?.type || node[keys.detail]?.type === 'all') ? 'All' : node[keys.detail].type
        const srcGroup = fName(node[keys.detail]?.group) || 'All'

        try {
          const r = await api.fetchApi('/daz/workflow-config-duplicate-config', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              label, class: CLASS, file: currentFile(node), new_name: newName,
              version: node._dazCurrentVersion || '1', duplicate_mode: duplicateMode,
              target_file: targetFile,
            }),
          })
          if (r.status === 409) {
            if (dupBtn) { dupBtn.textContent = dupBtnText; dupBtn.disabled = false }
            const fakeInput = { value: newName }
            showNameClashModal(fakeInput, () => duplicateConfigToNew(node, wrap, fakeInput.value, duplicateMode, targetFile))
            return
          }
          const result = await r.json()
          if (!r.ok || result.error) throw new Error(result.error || r.statusText)

          if (node[keys.editOverlay]) { node[keys.editOverlay].remove(); node[keys.editOverlay] = null }
          node[keys.editMode] = false

          if (targetFile) {
            node._dazConfigFile = targetFile
            try {
              const fr = await api.fetchApi(`/daz/config-files?class=${encodeURIComponent(CLASS)}`)
              if (fr.ok) {
                _configFiles = await fr.json()
                if (node._dazConfigFileWidget) {
                  node._dazConfigFileWidget.options.values = _configFiles.length > 0
                    ? _configFiles.map(f => fileLabel(f))
                    : ['(default)']
                  node._dazConfigFileWidget.hidden = _configFiles.length <= 1
                  const match = _configFiles.find(f => f.file === targetFile)
                  if (match) node._dazConfigFileWidget.value = fileLabel(match)
                }
              }
            } catch (e) {
              console.warn(`[DAZ TOOLS] ${cfg.nodeDataName}: could not refresh movie files after duplicate`, e)
            }
          }

          await reloadNodeConfigs(node)
          if (node._dazTypeFilter !== 'All') {
            if (node._dazTypeFilterWidget) node._dazTypeFilterWidget.value = srcType
            node._dazTypeFilter = srcType
          }
          updateGroupFilterWidget(node)
          if (node._dazGroupFilter !== 'All') {
            if (node._dazGroupFilterWidget) node._dazGroupFilterWidget.value = srcGroup
            node._dazGroupFilter = srcGroup
          }
          syncWidget(node)
          if (cw) cw.value = result.label

          await reloadVersionWidget(node, result.label, result.version || '1')
          node._dazCurrentVersion = result.version || '1'

          const detailUrl = configsUrl(node,
            `/daz/workflow-config-detail?class=${encodeURIComponent(CLASS)}&label=${encodeURIComponent(result.label)}&version=${encodeURIComponent(result.version || '1')}`)
          const detailResp = await api.fetchApi(detailUrl)
          if (detailResp.ok) node[keys.detail] = await detailResp.json()

          renderUseMode(node, node[keys.detail] || {})
        } catch (e) {
          if (dupBtn) { dupBtn.textContent = dupBtnText; dupBtn.disabled = false }
          if (errDiv) errDiv.textContent = `Duplicate failed: ${e.message}`
        }
      }

      // ── Movie Manager ──────────────────────────────────────────────────────

      async function applyManagerSelectionToNode(node, file, sceneLabel, version, { classMismatch = false, fileName = '' } = {}) {
        node._dazConfigFile = file
        try {
          const fr = await api.fetchApi(`/daz/config-files?class=${encodeURIComponent(CLASS)}`)
          if (fr.ok) {
            _configFiles = await fr.json()
            if (!_configFiles.find(f => f.file === file)) {
              _configFiles = [{ file, name: fileName || file }, ..._configFiles]
            }
            if (node._dazConfigFileWidget) {
              node._dazConfigFileWidget.options.values = _configFiles.length > 0
                ? _configFiles.map(f => fileLabel(f))
                : ['(default)']
              node._dazConfigFileWidget.hidden = _configFiles.length <= 1
              const match = _configFiles.find(f => f.file === file)
              if (match) node._dazConfigFileWidget.value = fileLabel(match)
            }
          }
        } catch (e) {
          console.warn(`[DAZ TOOLS] ${cfg.nodeDataName}: could not refresh movie files`, e)
        }

        await reloadNodeConfigs(node)
        node._dazTypeFilter  = 'All'
        node._dazGroupFilter = 'All'
        if (node._dazTypeFilterWidget) node._dazTypeFilterWidget.value = 'All'
        updateGroupFilterWidget(node)
        if (node._dazGroupFilterWidget) node._dazGroupFilterWidget.value = 'All'
        syncWidget(node)

        const cw = node.widgets?.find(w => w.name === 'scene')

        if (classMismatch) {
          await reloadVersionWidget(node, cw?.value ?? null)
          renderUseMode(node, {})
          return
        }

        if (cw) cw.value = sceneLabel

        await reloadVersionWidget(node, sceneLabel, version)
        node._dazCurrentVersion = rawVersion(version)

        await loadDetail(node, sceneLabel, version)
        await enterEditForm(node, false)
      }

      async function reloadClassFilteredState(node) {
        try {
          const fr = await api.fetchApi(`/daz/config-files?class=${encodeURIComponent(CLASS)}`)
          if (fr.ok) {
            _configFiles = await fr.json()
            const cfWidget = node._dazConfigFileWidget
            if (cfWidget) {
              cfWidget.options.values = _configFiles.length > 0
                ? _configFiles.map(f => fileLabel(f))
                : ['(default)']
              cfWidget.hidden = _configFiles.length <= 1
              if (_configFiles.length > 0 && !_configFiles.find(f => fileLabel(f) === cfWidget.value)) {
                cfWidget.value      = fileLabel(_configFiles[0])
                node._dazConfigFile = _configFiles[0].file
              }
            }
          }
          await reloadNodeConfigs(node)
          updateGroupFilterWidget(node)
          syncWidget(node)
          if (node[keys.editMode]) return
          const labels = filteredLabels(node._dazAllConfigs || [], node._dazTypeFilter || 'All', node._dazGroupFilter || 'All')
          if (!labels.length) { renderUseMode(node, {}); return }
          const cw = node.widgets?.find(w => w.name === 'scene')
          if (cw) {
            await reloadVersionWidget(node, cw.value)
            loadDetail(node, cw.value, node._dazVersionWidget?.value)
          }
        } catch (e) {
          console.warn(`[DAZ TOOLS] ${cfg.nodeDataName}: reload failed`, e)
        }
      }

      async function reconcileNodeState(node) {
        await reloadClassFilteredState(node)
        if ((node._dazAllConfigs || []).length > 0) return

        try {
          const fr       = await api.fetchApi('/daz/config-files')
          const allFiles = fr.ok ? await fr.json() : []
          if (!allFiles.length) return // nothing anywhere — keep existing (default) virtual-file behavior

          const match = allFiles.find(f => f.file === node._dazConfigFile) || allFiles[0]
          node._dazConfigFile = match.file
          if (node._dazConfigFileWidget) {
            node._dazConfigFileWidget.options.values = allFiles.map(f => fileLabel(f))
            node._dazConfigFileWidget.hidden          = allFiles.length <= 1
            node._dazConfigFileWidget.value           = fileLabel(match)
          }
          await reloadNodeConfigs(node)
          updateGroupFilterWidget(node)
          syncWidget(node)
          renderUseMode(node, {})
        } catch (e) {
          console.warn(`[DAZ TOOLS] ${cfg.nodeDataName}: reconcile fallback failed`, e)
        }
      }

      function fmtManagerDate(iso) {
        if (!iso) return '—'
        const d = new Date(iso)
        if (isNaN(d.getTime())) return '—'
        const pad = n => String(n).padStart(2, '0')
        return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
      }

      const MGR_CLASS_DISPLAY_NAMES = { 'Wan2.2': 'WAN2.2', 'ltx2.3': 'LTX2.3', 'ltx2.5': 'LTX2.5', 'ImageInference': 'Image', 'm_h3': 'MiniMax H3' }
      const MGR_CLASS_ORDER = ['Wan2.2', 'ltx2.3', 'ltx2.5', 'ImageInference', 'm_h3']

      function mgrClassDisplayName(cls) {
        return MGR_CLASS_DISPLAY_NAMES[cls] || cls
      }

      function mgrFormatSceneCounts(f) {
        const counts  = f.scene_counts || {}
        const classes = Object.keys(counts)
        if (!classes.length) return `Scenes: ${f.total_scenes}`
        const ordered = classes.sort((a, b) => {
          const ia = MGR_CLASS_ORDER.indexOf(a), ib = MGR_CLASS_ORDER.indexOf(b)
          if (ia === -1 && ib === -1) return a.localeCompare(b)
          if (ia === -1) return 1
          if (ib === -1) return -1
          return ia - ib
        })
        if (ordered.length === 1) return `Scenes: ${f.total_scenes} (${mgrClassDisplayName(ordered[0])})`
        return `Scenes: ${f.total_scenes} (${ordered.map(c => `${counts[c]} ${mgrClassDisplayName(c)}`).join(', ')})`
      }

      function showManagerConfirm(message, confirmLabel, onConfirm) {
        const overlay = document.createElement('div')
        overlay.style.cssText = [
          'position:fixed;top:0;left:0;right:0;bottom:0',
          'background:rgba(0,0,0,0.75);z-index:10001',
          'display:flex;align-items:center;justify-content:center',
        ].join(';')
        const box = document.createElement('div')
        box.style.cssText = [
          'background:#2a2a2a;border:1px solid #555;border-radius:6px',
          'padding:20px 24px;width:360px;font-family:monospace',
        ].join(';')
        box.innerHTML = `
          <p style="font-size:13px;color:#ddd;margin:0 0 18px">${esc(message)}</p>
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button id="daz-mgr-confirm-cancel"
              style="font-family:monospace;font-size:11px;padding:4px 14px;
                     background:#444;color:#ccc;border:1px solid #666;border-radius:3px;cursor:pointer">Cancel</button>
            <button id="daz-mgr-confirm-ok"
              style="font-family:monospace;font-size:11px;padding:4px 14px;
                     background:#5c1a1a;color:#f99;border:1px solid #803030;border-radius:3px;cursor:pointer">${esc(confirmLabel)}</button>
          </div>
        `
        overlay.appendChild(box)
        document.body.appendChild(overlay)
        overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove() })
        box.querySelector('#daz-mgr-confirm-cancel')?.addEventListener('click', () => overlay.remove())
        box.querySelector('#daz-mgr-confirm-ok')?.addEventListener('click', () => { overlay.remove(); onConfirm() })
      }

      function showMovieFormModal({ title, defaultName, submitLabel, onSubmit }) {
        const overlay = document.createElement('div')
        overlay.style.cssText = [
          'position:fixed;top:0;left:0;right:0;bottom:0',
          'background:rgba(0,0,0,0.75);z-index:10001',
          'display:flex;align-items:center;justify-content:center',
        ].join(';')
        const box = document.createElement('div')
        box.style.cssText = [
          'background:#2a2a2a;border:1px solid #555;border-radius:6px',
          'padding:20px 24px;width:380px;font-family:monospace',
        ].join(';')
        box.innerHTML = `
          <p style="font-size:13px;color:#ddd;margin:0 0 12px">${esc(title)}</p>
          <label style="font-size:11px;color:#999;display:block;margin-bottom:3px">Filename</label>
          <div style="display:flex;align-items:center;gap:4px;margin-bottom:2px">
            <span style="color:#888;font-size:12px">dx_</span>
            <input id="daz-mgr-filename" type="text" style="flex:1;min-width:0;box-sizing:border-box;
              font-family:monospace;font-size:12px;padding:3px 6px;background:#1a1a1a;color:#ddd;
              border:1px solid #555;border-radius:3px">
            <span style="color:#888;font-size:12px">.json</span>
          </div>
          <p style="font-size:10px;color:#777;margin:0 0 12px">Letters, numbers, _ and - only.</p>
          <label style="font-size:11px;color:#999;display:block;margin-bottom:3px">Movie name</label>
          <input id="daz-mgr-moviename" type="text" value="${esc(defaultName)}" style="width:100%;box-sizing:border-box;
            font-family:monospace;font-size:12px;padding:3px 6px;background:#1a1a1a;color:#ddd;
            border:1px solid #555;border-radius:3px;margin-bottom:8px">
          <p id="daz-mgr-form-error" style="font-size:11px;color:#f88;margin:0 0 8px;min-height:14px"></p>
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button id="daz-mgr-form-cancel"
              style="font-family:monospace;font-size:11px;padding:4px 14px;
                     background:#444;color:#ccc;border:1px solid #666;border-radius:3px;cursor:pointer">Cancel</button>
            <button id="daz-mgr-form-ok"
              style="font-family:monospace;font-size:11px;padding:4px 14px;
                     background:#1a5c35;color:#cfe;border:1px solid #2a8050;border-radius:3px;cursor:pointer">${esc(submitLabel)}</button>
          </div>
        `
        overlay.appendChild(box)
        document.body.appendChild(overlay)
        overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove() })
        box.querySelector('#daz-mgr-form-cancel')?.addEventListener('click', () => overlay.remove())
        box.querySelector('#daz-mgr-form-ok')?.addEventListener('click', async () => {
          const filename = box.querySelector('#daz-mgr-filename')?.value.trim() || ''
          const name     = box.querySelector('#daz-mgr-moviename')?.value.trim() || ''
          const errDiv   = box.querySelector('#daz-mgr-form-error')
          const okBtn    = box.querySelector('#daz-mgr-form-ok')
          if (!filename) { if (errDiv) errDiv.textContent = 'Filename is required.'; return }
          okBtn.disabled = true
          const err = await onSubmit(filename, name)
          if (err) {
            okBtn.disabled = false
            if (errDiv) errDiv.textContent = err
            return
          }
          overlay.remove()
        })
      }

      async function openMovieManager(node) {
        if (node._dazMovieManagerOverlay) return

        const overlay = document.createElement('div')
        overlay.style.cssText = [
          'position:fixed;top:0;left:0;right:0;bottom:0',
          'background:rgba(0,0,0,0.75);z-index:10000',
          'display:flex;align-items:center;justify-content:center',
        ].join(';')
        const box = document.createElement('div')
        box.style.cssText = [
          'background:#2a2a2a;border:1px solid #555;border-radius:6px',
          'width:780px;max-width:95vw;height:640px;max-height:88vh;overflow:hidden',
          'display:flex;flex-direction:column;font-family:monospace',
        ].join(';')
        overlay.appendChild(box)
        document.body.appendChild(overlay)
        node._dazMovieManagerOverlay = overlay

        const smallBtn = 'flex:1;font-family:monospace;font-size:11px;padding:4px 6px;background:#333;' +
          'color:#ddd;border:1px solid #555;border-radius:3px;cursor:pointer'
        const smallBtnRed = 'flex:1;font-family:monospace;font-size:11px;padding:4px 6px;background:#5c1a1a;' +
          'color:#f99;border:1px solid #803030;border-radius:3px;cursor:pointer'
        const smallBtnBlue = 'flex:1;font-family:monospace;font-size:11px;padding:4px 6px;background:#1a3a5c;' +
          'color:#9cd;border:1px solid #2a5080;border-radius:3px;cursor:pointer'
        const smallBtnDisabled = 'flex:1;font-family:monospace;font-size:11px;padding:4px 6px;background:#2a2a2a;' +
          'color:#666;border:1px solid #444;border-radius:3px;cursor:not-allowed'
        const cancelBtn = 'font-family:monospace;font-size:12px;padding:5px 16px;background:#444;' +
          'color:#ccc;border:1px solid #666;border-radius:3px;cursor:pointer'
        const loadBtnActive = 'font-family:monospace;font-size:12px;padding:5px 16px;background:#1a5c35;' +
          'color:#cfe;border:1px solid #2a8050;border-radius:3px;cursor:pointer'
        const loadBtnDisabled = 'font-family:monospace;font-size:12px;padding:5px 16px;background:#333;' +
          'color:#777;border:1px solid #555;border-radius:3px;cursor:not-allowed'
        const mgrFieldset = 'border:1px solid #444;border-radius:4px;padding:7px 8px;margin:0;' +
          'min-width:0;box-sizing:border-box;overflow:hidden'
        const mgrLegend = 'color:#888;font-size:11px;padding:0 5px;font-family:monospace'

        let folderName        = ''
        let filesData         = []
        let scenesData        = []
        let selectedFile       = null
        let selectedSceneName  = null
        let selectedVersion    = null
        let lastError          = ''

        function close() {
          overlay.remove()
          node._dazMovieManagerOverlay = null
        }
        overlay.addEventListener('click', e => {
          if (e.target !== overlay) return
          close()
          reconcileNodeState(node)
        })

        function currentScene() {
          return scenesData.find(s => s.name === selectedSceneName) || null
        }

        async function fetchFiles() {
          try {
            const r    = await api.fetchApi('/daz/movie-manager/files')
            const data = r.ok ? await r.json() : { folder: '', files: [] }
            folderName = data.folder || ''
            filesData  = data.files || []
          } catch (e) {
            console.warn(`[DAZ TOOLS] ${cfg.nodeDataName}: movie manager could not load files`, e)
            filesData = []
          }
        }

        async function fetchScenes(file) {
          if (!file) { scenesData = []; return }
          try {
            const r   = await api.fetchApi(`/daz/movie-manager/scenes?file=${encodeURIComponent(file)}`)
            scenesData = r.ok ? await r.json() : []
          } catch (e) {
            console.warn(`[DAZ TOOLS] ${cfg.nodeDataName}: movie manager could not load scenes`, e)
            scenesData = []
          }
        }

        async function selectFile(file) {
          selectedFile = file
          await fetchScenes(file)
          selectedSceneName = scenesData[0]?.name ?? null
          const takes = selectedSceneName ? (currentScene()?.takes || []) : []
          selectedVersion = takes[0]?.version ?? null
          render()
        }

        function selectScene(name) {
          selectedSceneName = name
          const takes = currentScene()?.takes || []
          selectedVersion = takes[0]?.version ?? null
          render()
        }

        function selectTake(version) {
          selectedVersion = version
          render()
        }

        async function reloadFilesAndSelectFile(fileToSelect) {
          await fetchFiles()
          const match = filesData.find(f => f.file === fileToSelect)
          await selectFile(match ? match.file : (filesData[0]?.file ?? null))
        }

        async function reloadScenesAndSelectFirst(preferredScene = null) {
          await fetchFiles()
          await fetchScenes(selectedFile)
          const match = preferredScene && scenesData.find(s => s.name === preferredScene)
          selectedSceneName = match ? match.name : (scenesData[0]?.name ?? null)
          const takes = selectedSceneName ? (currentScene()?.takes || []) : []
          selectedVersion = takes[0]?.version ?? null
          render()
        }

        async function reloadTakesKeepScene(preferredVersion = null) {
          await fetchFiles()
          await fetchScenes(selectedFile)
          const stillExists = scenesData.find(s => s.name === selectedSceneName)
          if (stillExists) {
            const takes = stillExists.takes || []
            const match = preferredVersion && takes.find(t => t.version === preferredVersion)
            selectedVersion = match ? match.version : (takes[0]?.version ?? null)
          } else {
            selectedSceneName = scenesData[0]?.name ?? null
            const takes = selectedSceneName ? (currentScene()?.takes || []) : []
            selectedVersion = takes[0]?.version ?? null
          }
          render()
        }

        function doDeleteFile(file) {
          showManagerConfirm(`Delete movie file "${file}"? This cannot be undone.`, 'Delete', async () => {
            lastError = ''
            try {
              const r      = await api.fetchApi('/daz/movie-manager/file-delete', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ file }),
              })
              const result = await r.json()
              if (!r.ok || result.error) throw new Error(result.error || r.statusText)
            } catch (e) {
              lastError = `Delete failed: ${e.message}`
            }
            await reloadFilesAndSelectFile(file)
          })
        }

        function doDuplicateFile(file, currentName) {
          showMovieFormModal({
            title:       'Duplicate Movie',
            defaultName: `Copy of ${currentName}`,
            submitLabel: 'Duplicate',
            onSubmit: async (filename, name) => {
              try {
                const r      = await api.fetchApi('/daz/movie-manager/file-duplicate', {
                  method: 'POST', headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ source_file: file, filename, name }),
                })
                const result = await r.json()
                if (!r.ok || result.error) return result.error || r.statusText
                lastError = ''
                await reloadFilesAndSelectFile(result.file)
                return null
              } catch (e) {
                return e.message
              }
            },
          })
        }

        function doNewMovie() {
          showMovieFormModal({
            title:       'New Movie',
            defaultName: 'New Movie',
            submitLabel: 'Create',
            onSubmit: async (filename, name) => {
              try {
                const r      = await api.fetchApi('/daz/movie-manager/file-create', {
                  method: 'POST', headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ filename, name }),
                })
                const result = await r.json()
                if (!r.ok || result.error) return result.error || r.statusText
                lastError = ''
                await reloadFilesAndSelectFile(result.file)
                return null
              } catch (e) {
                return e.message
              }
            },
          })
        }

        function doDeleteAllScenes() {
          if (!selectedFile) return
          showManagerConfirm('Delete ALL scenes in this movie? The file itself will remain, empty.', 'Delete All', async () => {
            lastError = ''
            try {
              const r      = await api.fetchApi('/daz/movie-manager/scenes-delete-all', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ file: selectedFile }),
              })
              const result = await r.json()
              if (!r.ok || result.error) throw new Error(result.error || r.statusText)
            } catch (e) {
              lastError = `Delete failed: ${e.message}`
            }
            await reloadFilesAndSelectFile(selectedFile)
          })
        }

        function doDeleteScene() {
          if (!selectedFile || !selectedSceneName) return
          showManagerConfirm(`Delete scene "${selectedSceneName}" and all its takes?`, 'Delete Scene', async () => {
            const sceneName = selectedSceneName
            lastError = ''
            try {
              const r      = await api.fetchApi('/daz/movie-manager/scene-delete', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ file: selectedFile, scene_name: sceneName }),
              })
              const result = await r.json()
              if (!r.ok || result.error) throw new Error(result.error || r.statusText)
            } catch (e) {
              lastError = `Delete failed: ${e.message}`
            }
            await reloadScenesAndSelectFirst(sceneName)
          })
        }

        function doDeleteAllTakes() {
          if (!selectedFile || !selectedSceneName) return
          showManagerConfirm(`Delete ALL takes of scene "${selectedSceneName}"? The scene itself will also be removed.`, 'Delete All', async () => {
            const sceneName = selectedSceneName
            lastError = ''
            try {
              const r      = await api.fetchApi('/daz/movie-manager/scene-delete', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ file: selectedFile, scene_name: sceneName }),
              })
              const result = await r.json()
              if (!r.ok || result.error) throw new Error(result.error || r.statusText)
            } catch (e) {
              lastError = `Delete failed: ${e.message}`
            }
            await reloadScenesAndSelectFirst(sceneName)
          })
        }

        function doDeleteTake() {
          if (!selectedFile || !selectedSceneName || !selectedVersion) return
          showManagerConfirm(`Delete take "${selectedVersion}"?`, 'Delete Take', async () => {
            const version = selectedVersion
            lastError  = ''
            let cascaded = false
            try {
              const r      = await api.fetchApi('/daz/movie-manager/take-delete', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ file: selectedFile, scene_name: selectedSceneName, version }),
              })
              const result = await r.json()
              if (!r.ok || result.error) throw new Error(result.error || r.statusText)
              cascaded = !!result.scene_deleted
            } catch (e) {
              lastError = `Delete failed: ${e.message}`
            }
            if (cascaded) await reloadScenesAndSelectFirst()
            else await reloadTakesKeepScene(version)
          })
        }

        function render() {
          const prevScroll = {
            files:  box.querySelector('#daz-mgr-files')?.scrollTop  ?? 0,
            scenes: box.querySelector('#daz-mgr-scenes')?.scrollTop ?? 0,
            takes:  box.querySelector('#daz-mgr-takes')?.scrollTop  ?? 0,
          }

          const selectedFileObj = filesData.find(f => f.file === selectedFile) || null
          const scene           = currentScene()
          const takes            = scene?.takes || []
          const canLoad          = !!(selectedVersion && scene)
          const classMismatch    = canLoad && scene.class !== CLASS

          const clamp2 = 'display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden'

          const filesListHtml = filesData.length
            ? filesData.map(f => `
                <div class="daz-mgr-file-item" data-file="${esc(f.file)}"
                  style="padding:8px;border-radius:3px;cursor:pointer;margin-bottom:4px;
                         background:${f.file === selectedFile ? '#1a3a5c' : '#1a1a1a'};border:1px solid #444">
                  <div style="color:#ddd;font-size:12px;word-break:break-word;${clamp2}">${esc(f.name)}</div>
                  <div style="color:#888;font-size:10px">${esc(f.file)}</div>
                  <div style="color:#888;font-size:10px">Added: ${esc(fmtManagerDate(f.created_at))}</div>
                  <div style="color:#888;font-size:10px">${esc(mgrFormatSceneCounts(f))}</div>
                </div>`).join('')
            : `<div style="color:#777;font-size:11px;padding:8px">No movie files.</div>`

          const scenesListHtml = scenesData.length
            ? scenesData.map(s => `
                <div class="daz-mgr-scene-item" data-scene="${esc(s.name)}"
                  style="padding:6px 8px;border-radius:3px;cursor:pointer;margin-bottom:4px;
                         background:${s.name === selectedSceneName ? '#1a3a5c' : '#1a1a1a'};border:1px solid #444">
                  <div style="color:#ddd;font-size:12px;word-break:break-word;${clamp2}">${esc(s.name)} (${s.take_count} take${s.take_count === 1 ? '' : 's'})</div>
                  <div style="color:#888;font-size:10px">${esc(s.class || '—')}</div>
                </div>`).join('')
            : `<div style="color:#777;font-size:11px;padding:6px">No scenes.</div>`

          const takesListHtml = takes.length
            ? takes.map(t => `
                <div class="daz-mgr-take-item" data-version="${esc(t.version)}"
                  style="padding:5px 8px;border-radius:3px;cursor:pointer;margin-bottom:3px;
                         background:${t.version === selectedVersion ? '#1a3a5c' : '#1a1a1a'};border:1px solid #444;
                         color:#ddd;font-size:12px">
                  <div style="word-break:break-word;${clamp2}">${esc(t.label ? `${t.version} - ${t.label}` : String(t.version))}</div>
                  ${(t.type || t.group) ? `<div style="font-weight:normal;font-size:10px;color:#ddd;margin-top:2px;word-break:break-word;${clamp2}">${esc([t.type, t.group].filter(Boolean).join(' - '))}</div>` : ''}
                  ${t.note ? `<div style="font-style:italic;font-size:10px;color:#999;margin-top:2px;word-break:break-word;${clamp2}">${esc(t.note)}</div>` : ''}
                </div>`).join('')
            : `<div style="color:#777;font-size:11px;padding:6px">No takes.</div>`

          const listBoxStyle = 'border:1px solid #444;border-radius:3px;padding:4px;box-sizing:border-box;background:#1f1f1f'

          box.innerHTML = `
            <div style="padding:10px 16px;border-bottom:1px solid #444;font-size:13px;color:#ddd">
              Manage Movies — Current folder: <span style="color:#9cd">${esc(folderName)}</span>
            </div>
            <div style="flex:1;display:flex;overflow:hidden;min-height:0;padding:10px;gap:10px">
              <fieldset style="${mgrFieldset};flex:0 0 290px;display:flex;flex-direction:column;min-height:0">
                <legend style="${mgrLegend}">Current Movie</legend>
                <div id="daz-mgr-files" style="${listBoxStyle};flex:1;min-height:0;overflow-y:auto;margin-bottom:8px">${filesListHtml}</div>
                <div style="display:flex;gap:6px">
                  <button id="daz-mgr-file-delete" style="${selectedFile ? smallBtnRed : smallBtnDisabled}" ${selectedFile ? '' : 'disabled'}>Delete</button>
                  <button id="daz-mgr-file-duplicate" style="${selectedFile ? smallBtn : smallBtnDisabled}" ${selectedFile ? '' : 'disabled'}>Duplicate</button>
                  <button id="daz-mgr-file-new" style="${smallBtnBlue}">New Movie</button>
                </div>
              </fieldset>
              <fieldset style="${mgrFieldset};flex:1;display:flex;flex-direction:column;min-height:0">
                <legend style="${mgrLegend}">Selected Movie</legend>
                ${selectedFileObj ? `
                  <div style="font-size:11px;color:#ddd;margin-bottom:8px">
                    <div>Name: ${esc(selectedFileObj.name)}</div>
                    <div style="color:#888">Added: ${esc(fmtManagerDate(selectedFileObj.created_at))}</div>
                    <div style="color:#888">Edited: ${esc(fmtManagerDate(selectedFileObj.updated_at))}</div>
                  </div>` : `<div style="font-size:11px;color:#777;margin-bottom:8px">No movie selected.</div>`}
                <fieldset style="${mgrFieldset};margin-bottom:8px">
                  <legend style="${mgrLegend}">Scenes</legend>
                  <div id="daz-mgr-scenes" style="${listBoxStyle};height:130px;overflow-y:auto;margin-bottom:6px">${scenesListHtml}</div>
                  <div style="display:flex;gap:6px">
                    <button id="daz-mgr-scenes-delete-all" style="${selectedFile ? smallBtnRed : smallBtnDisabled}" ${selectedFile ? '' : 'disabled'}>Delete All</button>
                    <button id="daz-mgr-scene-delete" style="${selectedSceneName ? smallBtnRed : smallBtnDisabled}" ${selectedSceneName ? '' : 'disabled'}>Delete Scene</button>
                  </div>
                </fieldset>
                <fieldset style="${mgrFieldset};flex:1;display:flex;flex-direction:column;min-height:0">
                  <legend style="${mgrLegend}">Takes</legend>
                  <div id="daz-mgr-takes" style="${listBoxStyle};flex:1;min-height:0;overflow-y:auto;margin-bottom:6px">${takesListHtml}</div>
                  <div style="display:flex;gap:6px">
                    <button id="daz-mgr-takes-delete-all" style="${selectedSceneName ? smallBtnRed : smallBtnDisabled}" ${selectedSceneName ? '' : 'disabled'}>Delete All</button>
                    <button id="daz-mgr-take-delete" style="${selectedVersion ? smallBtnRed : smallBtnDisabled}" ${selectedVersion ? '' : 'disabled'}>Delete Take</button>
                  </div>
                </fieldset>
              </fieldset>
            </div>
            ${lastError ? `<div style="color:#f88;font-size:11px;padding:0 16px 8px">${esc(lastError)}</div>` : ''}
            <div style="display:flex;justify-content:flex-end;gap:8px;padding:10px 16px;border-top:1px solid #444">
              <button id="daz-mgr-load" style="${canLoad ? loadBtnActive : loadBtnDisabled}" ${canLoad ? '' : 'disabled'}>Load and open in Editor</button>
              <button id="daz-mgr-back" style="${cancelBtn}">Back</button>
            </div>
          `

          const filesEl  = box.querySelector('#daz-mgr-files')
          const scenesEl = box.querySelector('#daz-mgr-scenes')
          const takesEl  = box.querySelector('#daz-mgr-takes')
          if (filesEl)  filesEl.scrollTop  = prevScroll.files
          if (scenesEl) scenesEl.scrollTop = prevScroll.scenes
          if (takesEl)  takesEl.scrollTop  = prevScroll.takes

          box.querySelectorAll('.daz-mgr-file-item').forEach(el => {
            el.addEventListener('click', () => selectFile(el.dataset.file))
          })
          box.querySelectorAll('.daz-mgr-scene-item').forEach(el => {
            el.addEventListener('click', () => selectScene(el.dataset.scene))
          })
          box.querySelectorAll('.daz-mgr-take-item').forEach(el => {
            el.addEventListener('click', () => selectTake(el.dataset.version))
          })
          box.querySelector('#daz-mgr-file-delete')?.addEventListener('click', () => selectedFile && doDeleteFile(selectedFile))
          box.querySelector('#daz-mgr-file-duplicate')?.addEventListener('click', () => {
            if (selectedFileObj) doDuplicateFile(selectedFile, selectedFileObj.name)
          })
          box.querySelector('#daz-mgr-file-new')?.addEventListener('click', () => doNewMovie())
          box.querySelector('#daz-mgr-scenes-delete-all')?.addEventListener('click', () => doDeleteAllScenes())
          box.querySelector('#daz-mgr-scene-delete')?.addEventListener('click', () => doDeleteScene())
          box.querySelector('#daz-mgr-takes-delete-all')?.addEventListener('click', () => doDeleteAllTakes())
          box.querySelector('#daz-mgr-take-delete')?.addEventListener('click', () => doDeleteTake())
          box.querySelector('#daz-mgr-load')?.addEventListener('click', () => {
            if (!canLoad) return
            const file = selectedFile, sceneLabel = scene.label, version = selectedVersion
            const doLoad = () => {
              close()
              applyManagerSelectionToNode(node, file, sceneLabel, version, {
                classMismatch,
                fileName: selectedFileObj?.name,
              })
            }
            if (classMismatch) {
              showManagerConfirm(
                `This take belongs to a "${scene.class}" scene, not "${CLASS}". ` +
                `The node will not be able to load it entirely. Continue anyway?`,
                'Continue',
                doLoad,
              )
            } else {
              doLoad()
            }
          })
          box.querySelector('#daz-mgr-back')?.addEventListener('click', () => {
            close()
            reconcileNodeState(node)
          })
        }

        await fetchFiles()
        await selectFile(filesData[0]?.file ?? null)
      }

      // ── Name change confirm ───────────────────────────────────────────────

      function showNameChangeConfirm(node, wrap, saveMode, skipRescale, keepPanelOpen = false, thenFn = null) {
        const overlay = document.createElement('div')
        overlay.style.cssText = [
          'position:fixed;top:0;left:0;right:0;bottom:0',
          'background:rgba(0,0,0,0.75);z-index:10000',
          'display:flex;align-items:center;justify-content:center',
        ].join(';')
        const box = document.createElement('div')
        box.style.cssText = [
          'background:#2a2a2a;border:1px solid #555;border-radius:6px',
          'padding:20px 24px;width:380px;font-family:monospace',
        ].join(';')
        box.innerHTML = `
          <p style="font-size:13px;color:#ddd;margin:0 0 8px">Rename all versions?</p>
          <p style="font-size:11px;color:#888;margin:0 0 20px">
            Changing the name will affect all versions of this config, not just the one being saved.
          </p>
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button id="ncc-cancel"
              style="font-family:monospace;font-size:11px;padding:4px 14px;
                     background:#444;color:#ccc;border:1px solid #666;border-radius:3px;cursor:pointer">Cancel</button>
            <button id="ncc-continue"
              style="font-family:monospace;font-size:11px;padding:4px 14px;
                     background:#1a5c35;color:#cde;border:1px solid #2a8050;border-radius:3px;cursor:pointer">Continue</button>
          </div>
        `
        overlay.appendChild(box)
        document.body.appendChild(overlay)
        box.querySelector('#ncc-cancel')?.addEventListener('click', () => overlay.remove())
        box.querySelector('#ncc-continue')?.addEventListener('click', () => {
          overlay.remove()
          saveConfig(node, wrap, saveMode, skipRescale, true, keepPanelOpen, thenFn)
        })
      }

      // ── Name clash modal ──────────────────────────────────────────────────

      function showNameClashModal(nameInput, onRetry) {
        const name = nameInput?.value.trim() ?? ''
        const overlay = document.createElement('div')
        overlay.style.cssText = [
          'position:fixed;top:0;left:0;right:0;bottom:0',
          'background:rgba(0,0,0,0.75);z-index:10000',
          'display:flex;align-items:center;justify-content:center',
        ].join(';')
        const box = document.createElement('div')
        box.style.cssText = [
          'background:#2a2a2a;border:1px solid #555;border-radius:6px',
          'padding:20px 24px;width:360px;font-family:monospace',
        ].join(';')
        box.innerHTML = `
          <p style="font-size:13px;color:#ddd;margin:0 0 6px">
            A config named &ldquo;${esc(name)}&rdquo; already exists.
          </p>
          <p style="font-size:11px;color:#888;margin:0 0 18px">Cancel to go back, or auto-generate a unique name.</p>
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button id="nc-cancel"
              style="font-family:monospace;font-size:11px;padding:4px 14px;
                     background:#444;color:#ccc;border:1px solid #666;border-radius:3px;cursor:pointer">Cancel</button>
            <button id="nc-autoname"
              style="font-family:monospace;font-size:11px;padding:4px 14px;
                     background:#1a5c35;color:#cde;border:1px solid #2a8050;border-radius:3px;cursor:pointer">Auto name</button>
          </div>
        `
        overlay.appendChild(box)
        document.body.appendChild(overlay)
        box.querySelector('#nc-cancel')?.addEventListener('click', () => overlay.remove())
        box.querySelector('#nc-autoname')?.addEventListener('click', () => {
          overlay.remove()
          const suffix = '_alt' + (Math.floor(Math.random() * 9000) + 1000)
          if (nameInput) nameInput.value = name + suffix
          onRetry()
        })
      }

      // ── Delete version confirm ────────────────────────────────────────────

      function showDeleteVersionConfirm(node, wrap) {
        const name    = node[keys.detail]?.name || '?'
        const version = node._dazCurrentVersion || '1'
        const cw      = node.widgets?.find(w => w.name === 'scene')
        const label   = cw?.value || ''

        const overlay = document.createElement('div')
        overlay.style.cssText = [
          'position:fixed;top:0;left:0;right:0;bottom:0',
          'background:rgba(0,0,0,0.75);z-index:10000',
          'display:flex;align-items:center;justify-content:center',
        ].join(';')
        const box = document.createElement('div')
        box.style.cssText = [
          'background:#2a2a2a;border:1px solid #555;border-radius:6px',
          'padding:20px 24px;width:360px;font-family:monospace',
        ].join(';')
        box.innerHTML = `
          <p style="font-size:13px;color:#ddd;margin:0 0 6px">
            Delete take <strong>${esc(version)}</strong> of &ldquo;${esc(name)}&rdquo;?
          </p>
          <p style="font-size:11px;color:#888;margin:0 0 18px">This cannot be undone. If this is the last take, the entire scene will be removed.</p>
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button id="dv-keep"
              style="font-family:monospace;font-size:11px;padding:4px 14px;
                     background:#444;color:#ccc;border:1px solid #666;border-radius:3px;cursor:pointer">Keep</button>
            <button id="dv-confirm"
              style="font-family:monospace;font-size:11px;padding:4px 14px;
                     background:#5c1a1a;color:#f99;border:1px solid #803030;border-radius:3px;cursor:pointer">Delete Take</button>
          </div>
        `
        overlay.appendChild(box)
        document.body.appendChild(overlay)
        overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove() })
        box.querySelector('#dv-keep')?.addEventListener('click', () => overlay.remove())
        box.querySelector('#dv-confirm')?.addEventListener('click', () => {
          overlay.remove()
          deleteVersion(node, label, version)
        })
      }

      async function deleteVersion(node, label, version) {
        const editOverlay = node[keys.editOverlay]
        const panelBody   = editOverlay?.querySelector('[data-daz-panel-body]')
        if (panelBody) panelBody.innerHTML =
          '<p style="font-family:monospace;font-size:12px;color:#555;padding:16px">Deleting…</p>'

        try {
          const r = await api.fetchApi('/daz/workflow-config-delete', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ label, class: CLASS, file: currentFile(node), version, delete_mode: 'version' }),
          })
          const result = await r.json()
          if (!r.ok || result.error) throw new Error(result.error || r.statusText)

          if (node[keys.editOverlay]) { node[keys.editOverlay].remove(); node[keys.editOverlay] = null }
          node[keys.editMode] = false

          await reloadNodeConfigs(node)
          updateGroupFilterWidget(node)

          if (result.config_deleted) {
            if (node._dazTypeFilterWidget) node._dazTypeFilterWidget.value = 'All'
            node._dazTypeFilter = 'All'
            if (node._dazGroupFilterWidget) node._dazGroupFilterWidget.value = 'All'
            node._dazGroupFilter = 'All'
            syncWidget(node)
            const configWidget    = node.widgets?.find(w => w.name === 'scene')
            const remainingLabels = filteredLabels(node._dazAllConfigs || [], 'All', 'All')
            if (remainingLabels.length > 0) {
              if (configWidget) configWidget.value = remainingLabels[0]
              await reloadVersionWidget(node, remainingLabels[0])
              loadDetail(node, remainingLabels[0], node._dazVersionWidget?.value)
            } else {
              if (configWidget) { configWidget.options.values = ['(no configs)']; configWidget.value = '(no configs)' }
              node[keys.detail] = {}
              renderUseMode(node, {})
            }
          } else {
            syncWidget(node)
            const configWidget = node.widgets?.find(w => w.name === 'scene')
            if (configWidget && configWidget.value !== '(no configs)') {
              await reloadVersionWidget(node, configWidget.value)
              loadDetail(node, configWidget.value, node._dazVersionWidget?.value)
            }
          }
        } catch (e) {
          if (panelBody) {
            panelBody.innerHTML = `
              <p style="font-family:monospace;font-size:12px;color:#f88;padding:12px">Delete failed: ${esc(e.message)}</p>
              <div style="padding:0 12px 12px;display:flex;justify-content:flex-end">
                <button id="daz-back-edit"
                  style="font-family:monospace;font-size:11px;padding:3px 10px;background:#444;
                         color:#ccc;border:1px solid #666;border-radius:3px;cursor:pointer">Back</button>
              </div>`
            panelBody.querySelector('#daz-back-edit')?.addEventListener('click', () => {
              if (node[keys.editOverlay]) { node[keys.editOverlay].remove(); node[keys.editOverlay] = null }
              node[keys.editMode] = false
              enterEditForm(node, false)
            })
          }
        }
      }

      // ── Delete config confirm ─────────────────────────────────────────────

      function showDeleteConfigConfirm(node, wrap) {
        const name  = node[keys.detail]?.name || '?'
        const cw    = node.widgets?.find(w => w.name === 'scene')
        const label = cw?.value || ''

        const overlay = document.createElement('div')
        overlay.style.cssText = [
          'position:fixed;top:0;left:0;right:0;bottom:0',
          'background:rgba(0,0,0,0.75);z-index:10000',
          'display:flex;align-items:center;justify-content:center',
        ].join(';')
        const box = document.createElement('div')
        box.style.cssText = [
          'background:#2a2a2a;border:1px solid #555;border-radius:6px',
          'padding:20px 24px;width:360px;font-family:monospace',
        ].join(';')
        box.innerHTML = `
          <p style="font-size:13px;color:#ddd;margin:0 0 6px">
            Delete all versions of &ldquo;${esc(name)}&rdquo;?
          </p>
          <p style="font-size:11px;color:#888;margin:0 0 18px">This cannot be undone.</p>
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button id="dc-keep"
              style="font-family:monospace;font-size:11px;padding:4px 14px;
                     background:#444;color:#ccc;border:1px solid #666;border-radius:3px;cursor:pointer">Keep</button>
            <button id="dc-confirm"
              style="font-family:monospace;font-size:11px;padding:4px 14px;
                     background:#5c1a1a;color:#f99;border:1px solid #803030;border-radius:3px;cursor:pointer">Delete All</button>
          </div>
        `
        overlay.appendChild(box)
        document.body.appendChild(overlay)
        overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove() })
        box.querySelector('#dc-keep')?.addEventListener('click', () => overlay.remove())
        box.querySelector('#dc-confirm')?.addEventListener('click', () => {
          overlay.remove()
          deleteConfig(node, label)
        })
      }

      async function deleteConfig(node, label) {
        const editOverlay = node[keys.editOverlay]
        const panelBody   = editOverlay?.querySelector('[data-daz-panel-body]')
        if (panelBody) panelBody.innerHTML =
          '<p style="font-family:monospace;font-size:12px;color:#555;padding:16px">Deleting…</p>'

        try {
          const r = await api.fetchApi('/daz/workflow-config-delete', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ label, class: CLASS, file: currentFile(node), delete_mode: 'config' }),
          })
          const result = await r.json()
          if (!r.ok || result.error) throw new Error(result.error || r.statusText)

          if (node[keys.editOverlay]) { node[keys.editOverlay].remove(); node[keys.editOverlay] = null }
          node[keys.editMode] = false

          await reloadNodeConfigs(node)
          if (node._dazTypeFilterWidget) node._dazTypeFilterWidget.value = 'All'
          node._dazTypeFilter = 'All'
          updateGroupFilterWidget(node)
          if (node._dazGroupFilterWidget) node._dazGroupFilterWidget.value = 'All'
          node._dazGroupFilter = 'All'
          syncWidget(node)
          const configWidget    = node.widgets?.find(w => w.name === 'scene')
          const remainingLabels = filteredLabels(node._dazAllConfigs || [], 'All', 'All')

          if (remainingLabels.length > 0) {
            if (configWidget) configWidget.value = remainingLabels[0]
            await reloadVersionWidget(node, remainingLabels[0])
            loadDetail(node, remainingLabels[0], node._dazVersionWidget?.value)
          } else {
            if (configWidget) { configWidget.options.values = ['(no configs)']; configWidget.value = '(no configs)' }
            node[keys.detail] = {}
            renderUseMode(node, {})
          }
        } catch (e) {
          if (panelBody) {
            panelBody.innerHTML = `
              <p style="font-family:monospace;font-size:12px;color:#f88;padding:12px">Delete failed: ${esc(e.message)}</p>
              <div style="padding:0 12px 12px;display:flex;justify-content:flex-end">
                <button id="daz-back-edit"
                  style="font-family:monospace;font-size:11px;padding:3px 10px;background:#444;
                         color:#ccc;border:1px solid #666;border-radius:3px;cursor:pointer">Back</button>
              </div>`
            panelBody.querySelector('#daz-back-edit')?.addEventListener('click', () => {
              if (node[keys.editOverlay]) { node[keys.editOverlay].remove(); node[keys.editOverlay] = null }
              node[keys.editMode] = false
              enterEditForm(node, false)
            })
          }
        }
      }

      // ── Image preview modal ───────────────────────────────────────────────

      function showImagePreview(filename) {
        const overlay = document.createElement('div')
        overlay.style.cssText = [
          'position:fixed;top:0;left:0;right:0;bottom:0',
          'background:rgba(0,0,0,0.88);z-index:10000',
          'display:flex;align-items:center;justify-content:center;cursor:pointer',
        ].join(';')
        const img = document.createElement('img')
        img.src = api.apiURL(`/view?filename=${encodeURIComponent(filename)}&type=input`)
        img.style.cssText =
          'max-width:90vw;max-height:90vh;border-radius:4px;box-shadow:0 4px 32px rgba(0,0,0,0.9);cursor:default'
        img.addEventListener('click', e => e.stopPropagation())
        overlay.appendChild(img)
        document.body.appendChild(overlay)
        overlay.addEventListener('click', () => overlay.remove())
      }

      function playAudio(filename) {
        const url = api.apiURL(`/view?filename=${encodeURIComponent(filename)}&type=input`)
        const audio = new Audio(url)
        audio.play().catch(err => console.warn('[DAZ TOOLS] audio playback failed', err))
      }

      // ── Lifecycle hooks ───────────────────────────────────────────────────

      const onNodeCreated = nodeType.prototype.onNodeCreated
      nodeType.prototype.onNodeCreated = function () {
        onNodeCreated?.apply(this, arguments)

        this._dazAllConfigs     = _initialConfigs.slice()
        this._dazConfigFile     = _configFiles[0]?.file ?? null
        this._dazTypeFilter     = 'All'
        this._dazGroupFilter    = 'All'
        this._dazCurrentVersion = '1'

        const cfWidget = this.widgets?.find(w => w.name === 'movie')
        if (cfWidget) {
          if (_configFiles.length > 0) {
            cfWidget.options.values = _configFiles.map(f => fileLabel(f))
            cfWidget.value          = fileLabel(_configFiles[0])
          }
          cfWidget.hidden = _configFiles.length <= 1
          this._dazConfigFileWidget = cfWidget
          const origCfCb = cfWidget.callback
          cfWidget.callback = async (value) => {
            origCfCb?.call(this, value)
            this._dazConfigFile = labelToFile(value)
            await reloadNodeConfigs(this)
            this._dazTypeFilter  = 'All'
            this._dazGroupFilter = 'All'
            if (this._dazTypeFilterWidget)  this._dazTypeFilterWidget.value  = 'All'
            if (this._dazGroupFilterWidget) this._dazGroupFilterWidget.value = 'All'
            updateGroupFilterWidget(this)
            syncWidget(this)
            if (!this[keys.editMode]) {
              const cw = this.widgets?.find(w => w.name === 'scene')
              if (cw) {
                await reloadVersionWidget(this, cw.value)
                loadDetail(this, cw.value, this._dazVersionWidget?.value)
              }
            }
          }
        }

        const versionWidget = this.widgets?.find(w => w.name === 'take')
        if (versionWidget) {
          this._dazVersionWidget = versionWidget
          const origVwCb = versionWidget.callback
          versionWidget.callback = (value) => {
            origVwCb?.call(this, value)
            this._dazCurrentVersion = rawVersion(value)
            if (!this[keys.editMode]) {
              const cw = this.widgets?.find(w => w.name === 'scene')
              if (cw && cw.value !== '(no configs)') loadDetail(this, cw.value, rawVersion(value))
            }
          }
        }

        // Moved in front of take, the list it filters
        this._dazStateFilter = 'All Takes'
        if (!hideStateFilter) {
          const sw = this._dazStateFilterWidget = this.addWidget('combo', 'state', 'All Takes', async (value) => {
            this._dazStateFilter = value
            if (!this[keys.editMode]) {
              const cw = this.widgets?.find(w => w.name === 'scene')
              if (cw && cw.value !== '(no configs)') {
                const myGen = (this._dazVersionReloadGen || 0) + 1
                await reloadVersionWidget(this, cw.value)
                if (this._dazVersionReloadGen === myGen)
                  loadDetail(this, cw.value, this._dazVersionWidget?.value)
              }
            }
          }, { values: STATE_FILTER_NAMES })
          const ti = this.widgets.findIndex(w => w.name === 'take')
          if (ti >= 0) {
            this.widgets.splice(this.widgets.indexOf(sw), 1)
            this.widgets.splice(ti, 0, sw)
          }
        }

        const typeFilterWidget = this.addWidget('combo', 'Type', 'All', async (value) => {
          this._dazTypeFilter = value
          updateGroupFilterWidget(this)
          syncWidget(this)
          if (!this[keys.editMode]) {
            const cw = this.widgets?.find(w => w.name === 'scene')
            if (cw && cw.value !== '(no configs)') {
              const myGen = (this._dazVersionReloadGen || 0) + 1
              await reloadVersionWidget(this, cw.value)
              if (this._dazVersionReloadGen === myGen)
                loadDetail(this, cw.value, this._dazVersionWidget?.value)
            }
          }
        }, { values: ['All', 'I2V', 'T2V', 'MULTI'] })
        this._dazTypeFilterWidget = typeFilterWidget

        const initialGroups = ['All', ...Array.from(new Set(_initialConfigs.map(c => c.group).filter(Boolean))).sort()]
        const groupFilterWidget = this.addWidget('combo', 'Group', 'All', async (value) => {
          this._dazGroupFilter = value
          syncWidget(this)
          if (!this[keys.editMode]) {
            const cw = this.widgets?.find(w => w.name === 'scene')
            if (cw && cw.value !== '(no configs)') {
              const myGen = (this._dazVersionReloadGen || 0) + 1
              await reloadVersionWidget(this, cw.value)
              if (this._dazVersionReloadGen === myGen)
                loadDetail(this, cw.value, this._dazVersionWidget?.value)
            }
          }
        }, { values: initialGroups })
        this._dazGroupFilterWidget = groupFilterWidget

        const ci = this.widgets.findIndex(w => w.name === 'scene')
        if (ci >= 0) {
          ;[typeFilterWidget, groupFilterWidget].forEach(fw => {
            const fi = this.widgets.indexOf(fw)
            const currentCi = this.widgets.findIndex(w => w.name === 'scene')
            if (fi > currentCi) {
              this.widgets.splice(fi, 1)
              this.widgets.splice(currentCi, 0, fw)
            }
          })
        }

        syncWidget(this)

        this.addWidget('button', '↺  Reload Configs', null, async () => {
          await reloadClassFilteredState(this)
        })

        this.addWidget('button', 'Movie Manager', null, () => {
          openMovieManager(this)
        })

        const wrap = document.createElement('div')
        wrap.style.cssText =
          `box-sizing:border-box;padding:6px 0;overflow-y:auto;overflow-x:hidden;width:100%;height:${PANEL_H}px`
        this[keys.wrap]     = wrap
        this[keys.editMode] = false

        this.addDOMWidget(keys.domWidget, 'html', wrap, {
          getValue:     () => '',
          setValue:     () => {},
          getMinHeight: () => PANEL_H,
          hideOnZoom:   false,
        })

        this.size    = [NODE_W, NODE_H]
        this.minSize = [NODE_W, NODE_H]

        const w = this.widgets?.find(w => w.name === 'scene')
        if (w) {
          const origCb = w.callback
          w.callback = async (value) => {
            origCb?.call(this, value)
            if (!this[keys.editMode]) {
              await reloadVersionWidget(this, value)
              loadDetail(this, value, this._dazVersionWidget?.value)
            }
          }
          if ((this._dazAllConfigs || []).length === 0) {
            renderUseMode(this, {})
          } else {
            reloadVersionWidget(this, w.value).then(() => {
              loadDetail(this, w.value, this._dazVersionWidget?.value)
            })
          }
        }

        const executedHandler = ({ detail }) => {
          if (String(detail.node) !== String(this.id)) return
          const warnings = detail.output?.daz_warnings
          setRunStatus(this, { errors: [], warnings: Array.isArray(warnings) ? warnings.map(String) : [] })
          if (this[keys.editMode]) return
          const cw = this.widgets?.find(w => w.name === 'scene')
          if (cw && cw.value && cw.value !== '(no configs)') loadDetail(this, cw.value, this._dazCurrentVersion)
        }
        api.addEventListener('executed', executedHandler)
        this[keys.executedHandler] = executedHandler

        // An error is shown as the node raised it, its own words without the
        // console prefix. Anything that did not come from this plugin is not
        // worded for reading, so it only points at the console.
        const errorHandler = ({ detail }) => {
          endHandler({ detail })
          if (String(detail?.node_id) !== String(this.id)) return
          const msg = String(detail.exception_message || '').trim()
          setRunStatus(this, { errors: [msg.includes('[DAZ TOOLS]')
            ? msg.replace(/\[DAZ TOOLS\]\s*/g, '')
            : `the run failed (${detail.exception_type || 'error'}) — see the console`] })
        }
        // A new run clears the last one's error; its warnings stay until the
        // node runs again, since a cached node is not re-run to repeat them.
        // The take is read from the queued prompt rather than from the node's
        // output: a cached node is never re-run, so it sends no output.
        const startHandler = async ({ detail }) => {
          if (this._dazRunStatus?.errors.length) setRunStatus(this, { errors: [] })
          const promptId = detail?.prompt_id
          // Inside a subgraph the prompt keys a node by its full path, not by
          // this.id, so the lookup could land on another node.
          if (this.graph && this.graph !== (app.rootGraph ?? app.graph)) return
          try {
            const q     = await (await api.fetchApi('/queue')).json()
            const item  = (q.queue_running || []).find(x => x[1] === promptId)
            const entry = item?.[2]?.[String(this.id)]
            const take  = entry?.class_type === cfg.nodeDataName ? entry.inputs?.take : null
            if (take == null) return
            this._dazRunTake = { take: String(take), promptId,
                                 running: this._dazEndedPrompt !== promptId }
            paintRunTake(this)
          } catch (e) {
            console.warn(`[DAZ TOOLS] ${cfg.nodeDataName}: could not read the running take`, e)
          }
        }
        // However the prompt ends, the take it loaded becomes the last run.
        const endHandler = ({ detail }) => {
          this._dazEndedPrompt = detail?.prompt_id
          const rt = this._dazRunTake
          if (!rt?.running || rt.promptId !== detail?.prompt_id) return
          rt.running = false
          paintRunTake(this)
        }
        api.addEventListener('execution_error', errorHandler)
        api.addEventListener('execution_start', startHandler)
        api.addEventListener('execution_success', endHandler)
        api.addEventListener('execution_interrupted', endHandler)
        this._dazRunHandlers = { execution_error: errorHandler, execution_start: startHandler,
                                 execution_success: endHandler, execution_interrupted: endHandler }
      }

      const onRemoved = nodeType.prototype.onRemoved
      nodeType.prototype.onRemoved = function () {
        onRemoved?.apply(this, arguments)
        if (this[keys.executedHandler]) {
          api.removeEventListener('executed', this[keys.executedHandler])
        }
        for (const [ev, fn] of Object.entries(this._dazRunHandlers || {})) {
          api.removeEventListener(ev, fn)
        }
        if (this[keys.editOverlay]) {
          this[keys.editOverlay].remove()
          this[keys.editOverlay] = null
        }
      }

      const onConfigure = nodeType.prototype.onConfigure
      nodeType.prototype.onConfigure = function (config) {
        onConfigure?.apply(this, arguments)
        // A workflow saved before the state filter existed has the take's value
        // in the slot the filter now holds, so it is handed back to take.
        const sw = this._dazStateFilterWidget
        if (sw && !STATE_FILTER_NAMES.includes(sw.value)) {
          if (sw.value && this._dazVersionWidget) this._dazVersionWidget.value = sw.value
          sw.value = 'All Takes'
        }
        const savedVersion = this._dazVersionWidget?.value || '1'
        const self = this
        queueMicrotask(async () => {
          if (self._dazConfigFileWidget) {
            const savedFile = labelToFile(self._dazConfigFileWidget.value)
            self._dazConfigFile = savedFile
            if (!savedFile) self._dazConfigFileWidget.value = '(default)'
            if (self._dazConfigFile !== null) await reloadNodeConfigs(self)
          }
          if (self._dazTypeFilterWidget)  self._dazTypeFilter  = self._dazTypeFilterWidget.value  || 'All'
          if (self._dazGroupFilterWidget) self._dazGroupFilter = self._dazGroupFilterWidget.value || 'All'
          if (self._dazStateFilterWidget) self._dazStateFilter = self._dazStateFilterWidget.value
          updateGroupFilterWidget(self)
          if (!(self._dazAllConfigs || []).length) {
            if (!self[keys.editMode]) renderUseMode(self, {})
            return
          }
          const w = self.widgets?.find(w => w.name === 'scene')
          const configBefore = w?.value
          syncWidget(self)
          await reloadVersionWidget(self, w?.value, w?.value === configBefore ? savedVersion : null)
          self._dazCurrentVersion = rawVersion(self._dazVersionWidget?.value || '1')
          if (!self[keys.editMode]) loadDetail(self, w?.value, self._dazCurrentVersion)
        })
      }
    },
  }
}
