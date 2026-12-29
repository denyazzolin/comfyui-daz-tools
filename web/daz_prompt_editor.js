// Shared floating Prompt Editor panel for WorkflowConfig nodes.
// Exposes window.DazPromptEditor.open({ detail, onSave, defaultNegativePrompt,
//   defaultMasterPrompt, defaultTrailPrompt, workflowType, stackMode })
// onSave receives: { master_prompt, positive_prompt, negative_prompt, trail_prompt, total_frames, fps }
//   where positive_prompt is { text, type }, master_prompt is { text, position }
//   and the rest are typed objects.
// defaultMasterPrompt and defaultTrailPrompt each accept a plain string (same
//   default regardless of workflow type), or a map keyed by workflowType
//   ('I2V'/'T2V'/'MULTI', with 'default' as the T2V/empty-type fallback) for
//   classes whose default text depends on type — see resolveTypedDefault().
// workflowType is the invoking node's I2V/T2V/MULTI selection, or '' when the
//   caller has no such concept (e.g. the Prompt Stack Manager).
// historyKey names the take the editor is opened on, so its Undo history
//   outlives the editor (a string, or a function returning one). In stack mode
//   it names the sequence and each prompt slot's index is appended to it.
// stackMode.referenceImages = { slots } adds a Reference Images box beside the
//   editor, editing each prompt's extended_media.images (order = slot number).
// stackMode.sequenceMedia is the sequence's own extended_media: with
//   referenceImages it gets a General Reference Images box below that one, and
//   onSave hands it back as extended_media.
// stackMode.sequenceWidth/sequenceHeight are the sequence's width and height
//   (null when unset), edited on the top row; onSave hands them back as
//   width/height. Each prompt's own width/height are edited below the master line.
// stackMode.fps/frameCount = { value, locked }: locked shows the value read-only.

import { api } from '../../scripts/api.js'

;(function () {
  'use strict'

  let _overlay = null

  // ── Constants ─────────────────────────────────────────────────────────────

  const TA_STYLE =
    'box-sizing:border-box;width:100%;background:#000;color:#ddd;' +
    'border:1px solid #444;border-radius:4px;font-family:monospace;' +
    'font-size:11px;padding:4px 6px;resize:vertical'

  const NUM_STYLE =
    'width:56px;background:#000;color:#ddd;border:1px solid #555;' +
    'border-radius:3px;padding:2px 4px;font-family:monospace;font-size:11px'

  const SEG_PALETTE = [
    '#1e5c8a','#1e7a3a','#7a5210','#6a1e6a',
    '#5c1e1e','#1e5c5c','#6a6a1e','#4a2a1e',
  ]

  // Max prompt slots in stack mode — mirrors PromptStackManager's MAX_PROMPTS.
  const MAX_STACK_PROMPTS = 12

  // ── Reference Images box (stack mode) ─────────────────────────────────────
  // Same look as the WorkflowConfig editor's "Reference Image and Audio" box,
  // images pane only. The styles are copied from daz_workflow_config_shared.js.
  const RI_COL_W   = 412   // that box's width: one of the WorkflowConfig editor's three columns
  const RI_SEL     = 'flex:1;background:#111;color:#ddd;border:1px solid #555;border-radius:4px;' +
                     'font-size:11px;font-family:monospace;padding:1px 3px;min-width:0'
  const RI_UPLOAD  = 'font-family:monospace;font-size:11px;padding:2px 6px;background:#111;color:#ccc;' +
                     'border:1px solid #555;border-radius:3px;cursor:pointer;white-space:nowrap;flex-shrink:0'
  const RI_NAME    = 'background:#111;color:#ddd;border:1px solid #555;border-radius:3px;' +
                     'font-size:11px;font-family:monospace;padding:1px 3px'
  const RI_READ    = 'color:#aaa;font-size:11px;font-family:monospace;' +
                     'background:rgba(0,0,0,0.55);padding:0 4px;border-radius:3px'
  const RI_BOX     = 'position:relative;width:100%;height:340px;background:#2a2a2a;' +
                     'border:1px solid #444;border-radius:3px;overflow:hidden'
  const RI_LAYER   = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center'
  const RI_CTL     = 'position:absolute;z-index:2'
  const RI_CLEAR   = 'font-family:monospace;font-size:10px;padding:1px 7px;background:#111;color:#666;' +
                     'border:1px solid #444;border-radius:3px;cursor:pointer'
  const RI_SLOT_BASE = 'font-family:monospace;font-size:10px;padding:1px 7px;border-radius:3px;'
  function riSlotStyle(selected, has) {
    return RI_SLOT_BASE +
      (selected ? 'cursor:pointer;border:1px solid #2a8050;background:#1a5c35;'
                : 'cursor:pointer;border:1px solid #444;background:transparent;') +
      (!has ? 'color:#888' : selected ? 'color:#cde' : 'color:#8a8')
  }
  const RI_EXT = ['.png', '.jpg', '.jpeg', '.jfif', '.webp', '.avif', '.bmp', '.gif',
                  '.tif', '.tiff', '.tga', '.exr', '.hdr', '.ico', '.ppm', '.pgm', '.psd']

  // Same scheme as the WorkflowConfig editor's media ids: 12 hex characters.
  function newMediaId() {
    try {
      const u = crypto?.randomUUID?.()
      if (u) return u.replace(/-/g, '').slice(0, 12)
    } catch (e) {}
    return (Math.random().toString(36).slice(2) +
            Date.now().toString(36)).replace(/[^a-z0-9]/g, '').slice(0, 12)
  }

  // Undo history, per historyKey, for the life of the page: the prompt as it
  // was at each Save, oldest first, and a cursor on the one the take holds.
  // Undo moves the cursor back; a Save drops what is past the cursor before
  // adding the new state, so a Redo would only move the cursor forward.
  const _history    = new Map()
  const HISTORY_MAX = 50

  // ── HTML helpers ──────────────────────────────────────────────────────────

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  }

  function mkBtn(id, label, border, bg, color, disabled = false) {
    return `<button id="${id}"${disabled ? ' disabled' : ''}
      style="font-family:monospace;font-size:11px;padding:2px 8px;border-radius:3px;
             cursor:${disabled ? 'default' : 'pointer'};border:1px solid ${border};background:${bg};
             color:${color};opacity:${disabled ? 0.4 : 1}"
      >${label}</button>`
  }

  function mkCheckbox(id, label, checked, disabled = false) {
    const cursor = disabled ? 'default' : 'pointer'
    return `<label style="display:flex;align-items:center;gap:5px;cursor:${cursor};color:#ccc;font-size:11px;opacity:${disabled ? 0.6 : 1}">
      <input type="checkbox" id="${id}"${checked ? ' checked' : ''}${disabled ? ' disabled' : ''}
        style="cursor:${cursor};accent-color:#54af7b;margin:0">
      ${label}
    </label>`
  }

  function mkRadio(id, name, value, label, checked, muted = false) {
    return `<label style="display:flex;align-items:center;gap:3px;cursor:pointer;color:${muted ? '#666' : '#ccc'};font-size:11px">
      <input type="radio" id="${id}" name="${name}" value="${value}"${checked ? ' checked' : ''}
        style="cursor:pointer;accent-color:#54af7b;margin:0">
      ${label}
    </label>`
  }

  function el(tag, css) {
    const e = document.createElement(tag)
    if (css) e.style.cssText = css
    return e
  }

  // Resolves a defaultMasterPrompt/defaultTrailPrompt config value against the
  // invoking node's workflow type. Each class's config module (e.g.
  // daz_workflow_config_minimaxh3.js) opts into per-type defaults simply by
  // passing an object here instead of a string — no changes needed in this
  // shared editor to support a new class or a new type key.
  function resolveTypedDefault(def, workflowType) {
    if (def && typeof def === 'object') return def[workflowType] ?? def.default ?? ''
    return def || ''
  }

  function greenDiv() {
    return el('div', 'border-top:1px solid #54af7b;margin:0 10px')
  }

  function sectionLabel(text) {
    return `<span style="color:#888;font-size:10px;letter-spacing:1px">${text}</span>`
  }

  // ── Segment parsing ───────────────────────────────────────────────────────

  const VALID_PROMPT_TYPES = new Set(['smart', 'beats', 'simple', 'timecode', 'h3'])

  // H3 segment marks. "[Shot N]" opens a segment wherever it sits in the text;
  // a start time opens one at the start of a line or right after a [Shot N].
  // The time is written "At MM:SS.mmm," and the legacy "At X.Ys," is still
  // read; the comma is required in both. The first segment is always [Shot 1]
  // and carries no time.
  const H3_SHOT = /\[Shot\s+(\d+)\]/g
  const H3_TIME = /At\s+(?:(\d{2}):(\d{2})\.(\d{3})|(\d+(?:\.\d+)?)s),/y

  // Section labels of a structured prompt: a lowercase name and a colon at the
  // start of a line, or a snake_case one anywhere. When the text carries one of
  // H3_SHOT_SECTIONS, only the [Shot N] inside those sections are segment
  // marks - the ones under subject_definitions:, summary: and the like are not.
  const H3_LABEL = /^[ \t]*([a-z][a-z0-9_]*):|\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+):/gm
  const H3_SHOT_SECTIONS = new Set(['integrated_multimodal_description', 'detailed_description'])

  // [start, end) ranges where H3 marks count, or null when they count anywhere.
  function h3MarkScopes(text) {
    const labels = [...text.matchAll(H3_LABEL)].map(m => ({
      start: m.index, end: m.index + m[0].length, name: m[1] ?? m[2],
    }))
    if (!labels.some(l => H3_SHOT_SECTIONS.has(l.name))) return null
    return labels.flatMap((l, i) => H3_SHOT_SECTIONS.has(l.name)
      ? [[l.end, labels[i + 1]?.start ?? text.length]] : [])
  }

  // The time mark at pos as { sec, end }, or null when there isn't one there.
  function h3TimeAt(text, pos) {
    H3_TIME.lastIndex = pos
    const m = H3_TIME.exec(text)
    if (!m) return null
    const sec = m[4] !== undefined ? parseFloat(m[4])
      : parseInt(m[1], 10) * 60 + parseInt(m[2], 10) + parseInt(m[3], 10) / 1000
    return { sec, end: H3_TIME.lastIndex }
  }

  // Every H3 mark in text, in order, as { pos, end, shot, startSec } - shot is
  // the N of a [Shot N] (0 for a bare time mark) and startSec is null for a
  // [Shot N] with no time after it.
  function h3Marks(text) {
    const scopes  = h3MarkScopes(text)
    const inScope = pos => !scopes || scopes.some(([a, b]) => pos >= a && pos < b)
    // A structured prompt with no shot section: only a [Shot N] that starts a
    // line is a mark, not one mentioned inside retention_analysis: and the like.
    const first    = text.search(H3_SHOT)
    const lineOnly = !scopes && first > 0 && H3_LABEL.test(text.slice(0, first))
    H3_LABEL.lastIndex = 0
    const marks   = []
    for (const m of text.matchAll(H3_SHOT)) {
      if (!inScope(m.index)) continue
      if (lineOnly && text.slice(text.lastIndexOf('\n', m.index - 1) + 1, m.index).trim()) continue
      const end = m.index + m[0].length
      const t   = h3TimeAt(text, end + text.slice(end).match(/^\s*/)[0].length)
      marks.push({ pos: m.index, end: t ? t.end : end, shot: parseInt(m[1], 10), startSec: t ? t.sec : null })
    }
    for (const m of text.matchAll(/^[ \t]*(?=At\s)/gm)) {
      const pos = m.index + m[0].length
      if (!inScope(pos) || marks.some(k => pos >= k.pos && pos < k.end)) continue
      const t = h3TimeAt(text, pos)
      if (t) marks.push({ pos, end: t.end, shot: 0, startSec: t.sec })
    }
    return marks.sort((a, b) => a.pos - b.pos)
  }

  // Where the closing sections that belong in the qualifiers start, or -1.
  // In a structured prompt that is the label ending the shot section holding
  // from; otherwise the first overall_soundscape: or non_diegetic_music:.
  function h3TrailStart(text, from = 0) {
    const scope = h3MarkScopes(text)?.find(([a, b]) => from >= a && from < b)
    if (scope) return scope[1] < text.length ? scope[1] : -1
    const s = text.slice(from).search(/\b(?:overall_soundscape|non_diegetic_music):/)
    return s >= 0 ? from + s : -1
  }

  // A full H3 prompt split as the editor holds it: the text before the first
  // mark goes to the master, the shots to the positive prompt and the closing
  // sections to the qualifiers. null when the text has no [Shot N] or time mark.
  function splitH3Prompt(text) {
    text = (text || '').replace(/\r\n?/g, '\n').trim()
    const first = h3Marks(text)[0]
    if (!first) return null
    const tail = h3TrailStart(text, first.pos)
    const end  = tail >= 0 ? tail : text.length
    return {
      master: text.slice(0, first.pos).trim(),
      body:   text.slice(first.pos, end).trim(),
      trail:  text.slice(end).trim(),
    }
  }

  // Segment marks of the other types: beats and timecode open a segment with
  // one at the start of a line, smart closes one with an [X-Y] at its end -
  // before a "|", a line break or the end of the text.
  const PASTE_MARKS = {
    beats:    /^\[\d+\s*[-–]\s*\d+s?\]/gm,
    timecode: /^\[\d+:\d+\]/gm,
    smart:    /\[\d+\s*[-–]\s*\d+\](?=[ \t]*(?:\||\n|$))/g,
  }

  // A full prompt of the given type split like splitH3Prompt, or null when the
  // text has none of its marks. Without section labels to go by, a blank line
  // ends the master before the first segment and starts the qualifiers after
  // the last. Smart's qualifiers are the text after its last [X-Y], unless that
  // opens another part.
  function splitPastedPrompt(text, type) {
    if (type === 'h3') return splitH3Prompt(text)
    if (!PASTE_MARKS[type]) return null
    text = (text || '').replace(/\r\n?/g, '\n').trim()
    const marks = [...text.matchAll(PASTE_MARKS[type])]
    if (!marks.length) return null
    const first  = marks[0].index
    const last   = marks[marks.length - 1]
    const blanks = [...text.matchAll(/\n[ \t]*\n/g)].map(b => b.index)
    let start, end
    if (type === 'smart') {
      start = blanks.filter(b => b < first).pop() ?? 0
      end   = last.index + last[0].length
      if (/^\s*\|/.test(text.slice(end))) end = text.length
    } else {
      start = first
      end   = blanks.find(b => b > last.index) ?? text.length
    }
    return {
      master: text.slice(0, start).trim(),
      body:   text.slice(start, end).trim(),
      trail:  text.slice(end).trim(),
    }
  }

  // Infer the serialised format of prompt text from its content.
  // Returns 'beats', 'smart', 'timecode', 'h3', or null (= cannot determine, use declared type).
  // 'h3' comes back only for text declared H3: another type's text is never
  // read as H3, even when it carries H3 marks.
  function detectPromptFormat(text, declared) {
    const lines = text.split('\n').filter(l => l.trim())
    // Beats: at least one line starts a segment with a numeric range [X-Y] or [Xs-Ys].
    // Lines without a marker are continuations of the previous segment, not their own
    // segment, so detection no longer requires every line to match.
    if (lines.length >= 2 && lines.some(l => /^\[(\d+)s?\s*[-–]\s*(\d+)s?\]/.test(l))) {
      return 'beats'
    }
    // Timecode: at least one line starts a segment with a single [MM:SS] marker (no range)
    if (lines.length >= 2 && lines.some(l => /^\[(\d+):(\d+)\]/.test(l))) {
      return 'timecode'
    }
    // H3: at least one [Shot N] or start-time mark
    if (declared === 'h3' && h3Marks(text).length) {
      return 'h3'
    }
    // Smart: multiple pipe-separated parts where at least one ends with [X-Y]
    const parts = text.split(/\s*\|\s*/).filter(p => p.trim())
    if (parts.length > 1 && parts.some(p => /\[(\d+)\s*[-–]\s*(\d+)\]\s*$/.test(p.trim()))) {
      return 'smart'
    }
    return null
  }

  function parseSegments(text, type, totalFrames, fps = 0) {
    if (!VALID_PROMPT_TYPES.has(type)) type = 'smart'
    text = (text || '').trim()
    if (!text) return [{ text: '', frames: Math.max(1, totalFrames) }]

    // If the text's actual format differs from the declared type, infer from
    // content so segment structure survives a type switch in the edit panel.
    // 'simple' is never overridden — it has no detectable markers.
    const detected  = type !== 'simple' ? detectPromptFormat(text, type) : null
    const parseType = detected ?? type

    if (parseType === 'smart') {
      const parts = text.split(/\s*\|\s*/)
      return parts.map(part => {
        const m = part.match(/^([\s\S]*?)\s*\[(\d+)\s*[-–]\s*(\d+)\]\s*$/)
        if (m) return { text: m[1].trim(), frames: Math.max(1, parseInt(m[3]) - parseInt(m[2])) }
        return { text: part.trim(), frames: Math.max(1, Math.floor(totalFrames / parts.length)) }
      })
    }

    if (parseType === 'beats') {
      const lines = text.split('\n').filter(l => l.trim())
      if (!lines.length) return [{ text: '', frames: totalFrames }]
      // A segment starts at a marker line and absorbs every following line up to
      // the next marker (or end of text) as continuation text of that segment.
      const blocks = []
      for (const line of lines) {
        // New format: [x-ys] text (seconds) — only end value carries the 's'
        const ms = line.match(/^\[(\d+)\s*[-–]\s*(\d+)s\]\s*([\s\S]*)$/)
        // Old format: [x-y] text (frames) — backward compat
        const mf = !ms && line.match(/^\[(\d+)\s*[-–]\s*(\d+)\]\s*([\s\S]*)$/)
        if (ms) {
          blocks.push({ marker: 'sec', start: parseInt(ms[1]), end: parseInt(ms[2]), lines: [ms[3].trim()] })
        } else if (mf) {
          blocks.push({ marker: 'frame', start: parseInt(mf[1]), end: parseInt(mf[2]), lines: [mf[3].trim()] })
        } else if (blocks.length) {
          blocks[blocks.length - 1].lines.push(line.trim())
        } else {
          blocks.push({ marker: null, lines: [line.trim()] })
        }
      }
      // Text before the first marker never starts a segment of its own — fold
      // it into the first real segment instead of discarding it.
      if (blocks.length > 1 && blocks[0].marker === null) {
        const pre = blocks.shift()
        blocks[0].lines = [...pre.lines, ...blocks[0].lines]
      }
      return blocks.map(b => {
        const segText = b.lines.filter(Boolean).join('\n')
        if (b.marker === 'sec') {
          const frames = fps > 0
            ? Math.max(1, Math.round((b.end - b.start) * fps))
            : Math.max(1, Math.floor(totalFrames / blocks.length))
          return { text: segText, frames }
        }
        if (b.marker === 'frame') return { text: segText, frames: Math.max(1, b.end - b.start) }
        return { text: segText, frames: Math.max(1, Math.floor(totalFrames / blocks.length)) }
      })
    }

    if (parseType === 'timecode') {
      const lines = text.split('\n').filter(l => l.trim())
      if (!lines.length) return [{ text: '', frames: totalFrames }]
      // Same marker-to-marker grouping as beats, keyed on a [MM:SS] start time.
      const blocks = []
      for (const line of lines) {
        const m = line.match(/^\[(\d+):(\d+)\]\s*([\s\S]*)$/)
        if (m) {
          blocks.push({ startSec: parseInt(m[1]) * 60 + parseInt(m[2]), lines: [m[3].trim()] })
        } else if (blocks.length) {
          blocks[blocks.length - 1].lines.push(line.trim())
        } else {
          blocks.push({ startSec: null, lines: [line.trim()] })
        }
      }
      if (blocks.length > 1 && blocks[0].startSec === null) {
        const pre = blocks.shift()
        blocks[0].lines = [...pre.lines, ...blocks[0].lines]
      }
      const texts = blocks.map(b => b.lines.filter(Boolean).join('\n'))
      if (fps > 0 && blocks.every(b => b.startSec !== null)) {
        let used = 0
        return blocks.map((b, i) => {
          const isLast = i === blocks.length - 1
          const frames = isLast
            ? Math.max(1, totalFrames - used)
            : Math.max(1, Math.round((blocks[i + 1].startSec - b.startSec) * fps))
          used += frames
          return { text: texts[i], frames }
        })
      }
      return blocks.map((b, i) => ({ text: texts[i], frames: Math.max(1, Math.floor(totalFrames / blocks.length)) }))
    }

    if (parseType === 'h3') {
      // Mark-to-mark grouping, like timecode. A mark at the very top opens the
      // first segment and its time, if any, is dropped - the first segment
      // always starts at frame 0. A [Shot 1] after lead-in text (a section
      // label, say) stays in the text where it is; the lead-in is then the
      // start of the first segment, as is any text before a later mark.
      const marks  = h3Marks(text)
      let segStart = 0
      if (marks.length && !text.slice(0, marks[0].pos).trim()) {
        segStart = marks.shift().end
      } else if (marks.length && marks[0].shot === 1) {
        marks.shift()
      }
      const bounds = [{ end: segStart, shot: 1, startSec: 0 }, ...marks]
      const segs   = bounds.map((b, i) => ({
        text: text.slice(b.end, bounds[i + 1]?.pos ?? text.length)
          .split('\n').map(l => l.trim()).filter(Boolean).join('\n'),
        isShot: b.shot > 0,
      }))
      if (fps > 0 && bounds.every(b => b.startSec !== null)) {
        let used = 0
        return segs.map((s, i) => {
          const isLast = i === segs.length - 1
          const frames = isLast
            ? Math.max(1, totalFrames - used)
            : Math.max(1, Math.round((bounds[i + 1].startSec - bounds[i].startSec) * fps))
          used += frames
          return { ...s, frames }
        })
      }
      // A [Shot N] with no time after it: fall back to an even split
      return segs.map(s => ({ ...s, frames: Math.max(1, Math.floor(totalFrames / segs.length)) }))
    }

    // simple: one flat segment — no structural parsing
    return [{ text, frames: Math.max(1, totalFrames) }]
  }

  // ── Segment writing ───────────────────────────────────────────────────────

  function writeSegments(segments, type, fps = 0) {
    if (!segments.length) return ''
    if (type === 'smart') {
      let pos = 0
      return segments.map(s => {
        const end  = pos + s.frames
        const part = `${s.text} [${pos}-${end}]`
        pos = end
        return part
      }).join(' | ')
    }
    if (type === 'beats') {
      // half-down rounding: x.5 rounds to x (floor at midpoint)
      const halfDown = secs => Math.ceil(secs - 0.5)
      if (fps > 0) {
        let accFrames = 0
        let prevSec   = 0
        return segments.map(s => {
          accFrames  += s.frames
          const thisSec = halfDown(accFrames / fps)
          const line = `[${prevSec}-${thisSec}s] ${s.text}`
          prevSec = thisSec
          return line
        }).join('\n')
      }
      // fallback when fps unknown: use frame numbers
      let pos = 0
      return segments.map(s => {
        const end  = pos + s.frames
        const line = `[${pos}-${end}] ${s.text}`
        pos = end
        return line
      }).join('\n')
    }
    if (type === 'timecode') {
      const halfDown = secs => Math.ceil(secs - 0.5)
      const fmt = secs => `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`
      let accFrames = 0
      let prevSec   = 0
      return segments.map(s => {
        const line = `[${fmt(prevSec)}] ${s.text}`
        accFrames += s.frames
        // Every segment is at least 1s long — guarantees strictly increasing
        // marks even when short segments round down to the same second, at
        // the cost of possibly overshooting the video's true duration.
        const nextSec = fps > 0 ? halfDown(accFrames / fps) : accFrames
        prevSec       = Math.max(nextSec, prevSec + 1)
        return line
      }).join('\n')
    }
    if (type === 'h3') {
      // The first segment is always [Shot 1] and carries no time - it starts
      // at frame 0. Every later one marks its start time as MM:SS.mmm, behind a
      // [Shot N] of its own when it is ticked "is Shot"; shots are numbered in
      // order. A first segment that already holds its [Shot 1] (after a section
      // label) is written as it is.
      const pad = (v, n) => String(v).padStart(n, '0')
      const fmt = secs => {
        const ms = Math.round(secs * 1000)
        return `${pad(Math.floor(ms / 60000), 2)}:${pad(Math.floor(ms / 1000) % 60, 2)}.${pad(ms % 1000, 3)}`
      }
      let accFrames = 0
      let shot      = 1
      return segments.map((s, i) => {
        let t = s.text.trim()
        if (!t.endsWith('.')) t += '.'
        let line
        if (i === 0) {
          line = /\[Shot\s+1\]/.test(t) ? t : `[Shot 1] ${t}`
        } else {
          const mark = `At ${fmt(fps > 0 ? accFrames / fps : accFrames)}, ${t}`
          line = s.isShot ? `[Shot ${++shot}] ${mark}` : mark
        }
        accFrames += s.frames
        return line
      }).join('\n')
    }
    // simple
    return segments.map(s => s.text).join('\n')
  }

  // Strips a trailing "\n\n<trail>" (or any run of newlines) suffix from text
  // when it exactly matches the saved trail prompt, so re-opening the editor
  // doesn't show the qualifier duplicated inside the last segment.
  function stripTrailFromText(text, trailText) {
    const trail = (trailText || '').trim()
    if (!trail) return text
    const t = text.replace(/\s+$/, '')
    if (t.endsWith(trail)) {
      const before = t.slice(0, t.length - trail.length)
      const m = before.match(/[\r\n]+$/)
      if (m) {
        return before.slice(0, before.length - m[0].length).replace(/\s+$/, '')
      }
    }
    return text
  }

  // ── Main open ─────────────────────────────────────────────────────────────

  // defaultPromptType is what a prompt with no (or an unknown) type opens as.
  function open({ detail, onSave, defaultNegativePrompt = '', defaultMasterPrompt = '',
                  defaultTrailPrompt = '', workflowType = '', stackMode = null, historyKey = null,
                  defaultPromptType = 'smart' }) {
    if (_overlay) _overlay.remove()

    const resolvedDefaultMaster = resolveTypedDefault(defaultMasterPrompt, workflowType)
    const resolvedDefaultTrail  = resolveTypedDefault(defaultTrailPrompt, workflowType)

    // No default defined for this class/type — disable the button rather than
    // let it silently clear the field.
    const masterDefaultDisabled = !resolvedDefaultMaster
    const trailDefaultDisabled  = !resolvedDefaultTrail
    const negDefaultDisabled    = !defaultNegativePrompt

    const fText     = v => (v && typeof v === 'object') ? (v.text  ?? '') : (v ?? '')
    const fValue    = v => (v && typeof v === 'object') ? (v.value ?? 0)  : (v ?? 0)
    const fPosition = v => (v && typeof v === 'object' && (v.position === 'before' || v.position === 'after'))
                             ? v.position : 'before'
    const fType     = v => {
      const t = (v && typeof v === 'object') ? v.type : null
      return VALID_PROMPT_TYPES.has(t) ? t : (VALID_PROMPT_TYPES.has(defaultPromptType) ? defaultPromptType : 'smart')
    }

    // 'index' is a numeric per-sequence identity assigned server-side (not
    // shown in this UI) — passed through untouched when present so editing
    // a sequence here doesn't strip it and cause the backend to treat an
    // existing slot as new on the next save. extended_media is carried the
    // same way: this editor does not edit it, but a save must not drop it.
    function normalizeStackPrompt(p) {
      const images = p?.extended_media?.images
      return {
        label:           p?.label || '',
        master_prompt:   { ...(p?.master_prompt   || {}) },
        positive_prompt: { ...(p?.positive_prompt || {}) },
        negative_prompt: { ...(p?.negative_prompt || {}) },
        trail_prompt:    { ...(p?.trail_prompt    || {}) },
        extended_media:  { images: Array.isArray(images) ? images.map(i => ({ ...i })) : [] },
        width:           dimOf(p?.width),
        height:          dimOf(p?.height),
        ...(Number.isInteger(p?.index) ? { index: p.index } : {}),
      }
    }
    const emptyStackPrompt = () => normalizeStackPrompt(null)
    // A width or height: a positive integer, or null when unset
    function dimOf(v) {
      const n = parseInt(v)
      return n > 0 ? n : null
    }

    let prompts      = null
    let activeIdx    = 0
    let sequenceName = ''
    let seqWidth     = null
    let seqHeight    = null
    let totalFrames, fps

    if (stackMode) {
      totalFrames  = Math.max(1, fValue(stackMode.frameCount))
      fps          = fValue(stackMode.fps)
      prompts      = (stackMode.prompts || []).map(normalizeStackPrompt)
      if (!prompts.length) prompts.push(emptyStackPrompt())
      sequenceName = stackMode.sequenceName || ''
      seqWidth     = dimOf(stackMode.sequenceWidth)
      seqHeight    = dimOf(stackMode.sequenceHeight)
      if (Number.isInteger(stackMode.activeIndex) && stackMode.activeIndex >= 0 && stackMode.activeIndex < prompts.length) {
        activeIdx = stackMode.activeIndex
      }
    } else {
      totalFrames  = Math.max(1, fValue(detail.total_frames))
      fps          = fValue(detail.fps)
    }

    let masterText, masterPosition, negText, trailText, promptType, segments

    function parsePositive(src) {
      const segs = parseSegments(fText(src.positive_prompt), fType(src.positive_prompt), totalFrames, fps)
      if (segs.length) {
        const last = segs[segs.length - 1]
        last.text  = stripTrailFromText(last.text, fText(src.trail_prompt))
      }
      return segs
    }

    function loadPromptFields(src) {
      masterText     = fText(src.master_prompt)
      masterPosition = fPosition(src.master_prompt)
      negText        = fText(src.negative_prompt)
      trailText      = fText(src.trail_prompt)
      promptType     = fType(src.positive_prompt)
      segments       = parsePositive(src)
    }

    // ── Undo history ──────────────────────────────────────────────────────
    // A snapshot is the prompt as it is saved. Frames and FPS are left out:
    // they are not the prompt's to undo.

    const snapOf = src => ({
      master_prompt:   { text: fText(src.master_prompt), position: fPosition(src.master_prompt) },
      positive_prompt: { text: fText(src.positive_prompt), type: fType(src.positive_prompt) },
      negative_prompt: { text: fText(src.negative_prompt) },
      trail_prompt:    { text: fText(src.trail_prompt) },
    })

    const currentSnap = () => ({
      master_prompt:   { text: masterText, position: masterPosition },
      positive_prompt: { text: writeSegments(segments, promptType, fps), type: promptType },
      negative_prompt: { text: negText },
      trail_prompt:    { text: trailText },
    })

    // A snapshot as the editor would write it back, so two that differ only
    // in what a load/save round trip changes (a closing period) compare equal.
    const normSig = snap => JSON.stringify([
      snap.master_prompt, snap.negative_prompt, snap.trail_prompt,
      writeSegments(parsePositive(snap), snap.positive_prompt.type, fps), snap.positive_prompt.type,
    ])

    // The cursor each history had when this editor first loaded it - restored
    // on Cancel, so an Undo that is not saved is not kept either.
    const sessionCursors = new Map()

    function currentKey() {
      const base = typeof historyKey === 'function' ? historyKey() : historyKey
      if (!base) return null
      if (!stackMode) return base
      const idx = prompts[activeIdx]?.index
      return Number.isInteger(idx) ? `${base}#${idx}` : null
    }

    // The first load of a take in this editor checks its history still ends
    // on the prompt the take holds; a prompt changed elsewhere starts afresh.
    function touchHistory(src) {
      const key = currentKey()
      if (!key || sessionCursors.has(key)) return
      const snap = snapOf(src)
      const h    = _history.get(key)
      if (!h || JSON.stringify(h.entries[h.cursor]) !== JSON.stringify(snap)) {
        _history.set(key, { entries: [snap], cursor: 0 })
      }
      sessionCursors.set(key, _history.get(key).cursor)
    }

    function commitHistory(key, snap) {
      const h = _history.get(key)
      if (!h) { _history.set(key, { entries: [snap], cursor: 0 }); return }
      // Same prompt: no new step, but keep the text as saved for touchHistory
      if (normSig(h.entries[h.cursor]) === normSig(snap)) { h.entries[h.cursor] = snap; return }
      h.entries.splice(h.cursor + 1, Infinity, snap)
      if (h.entries.length > HISTORY_MAX) h.entries.splice(0, h.entries.length - HISTORY_MAX)
      h.cursor = h.entries.length - 1
    }

    const activeHistory = () => { const key = currentKey(); return key ? _history.get(key) : null }
    const isDirty       = h => normSig(currentSnap()) !== normSig(h.entries[h.cursor])
    function canUndo() {
      const h = activeHistory()
      return !!h && (h.cursor > 0 || isDirty(h))
    }

    function loadActivePromptFields() {
      const src = stackMode ? prompts[activeIdx] : detail
      loadPromptFields(src)
      touchHistory(src)
    }
    loadActivePromptFields()
    let selIdx = 0

    // ── Overlay / panel ───────────────────────────────────────────────────

    _overlay = el('div',
      'position:fixed;top:0;left:0;right:0;bottom:0;' +
      'background:rgba(0,0,0,0.75);z-index:10000;' +
      'display:flex;align-items:center;justify-content:center')

    // stackMode.referenceImages = { slots } puts a Reference Images box in a
    // column of its own beside the editor. It is built once rather than in
    // render(), which empties the editor column on every change.
    const refImages = stackMode?.referenceImages
      ? { slots: Math.max(1, parseInt(stackMode.referenceImages.slots) || 8) } : null
    const frameCss = 'background:#1a1a1a;border:1px solid #444;border-radius:6px;' +
      'font-family:monospace;font-size:12px;color:#ddd;'

    const panel = el('div',
      (refImages ? 'flex:none;max-height:calc(97vh - 2px);' : frameCss + 'max-height:97vh;') +
      `width:${stackMode ? 816 : 640}px;overflow-y:auto;overflow-x:hidden;` +
      'display:flex;flex-direction:column')

    let mediaCol = null
    if (refImages) {
      const shell = el('div', frameCss + 'display:flex;max-height:97vh;overflow:hidden')
      mediaCol = el('div',
        `flex:none;width:${RI_COL_W + 20}px;box-sizing:border-box;padding:10px;` +
        'max-height:calc(97vh - 2px);overflow-y:auto;overflow-x:hidden')
      shell.append(panel, el('div', 'flex:none;width:1px;background:#54af7b;margin:10px 0'), mediaCol)
      shell.addEventListener('click', e => e.stopPropagation())
      _overlay.appendChild(shell)
    } else {
      _overlay.appendChild(panel)
    }
    document.body.appendChild(_overlay)
    panel.addEventListener('click', e => e.stopPropagation())
    // Typing and the clear/default buttons don't re-render, so Undo's state
    // follows the field handlers, which run before these do.
    for (const ev of ['input', 'change', 'click']) panel.addEventListener(ev, () => updateUndoBtn())

    // ── Reference Images boxes ────────────────────────────────────────────
    // Each box edits one extended_media block's images rows, one per filled
    // slot, with order = the slot number: the active prompt's own, and, below
    // it, the sequence's general ones that a prompt with none falls back on.
    // The controls are only a view: they are repainted from the rows, and every
    // pick writes straight back into them, so switching prompts needs no
    // stashing and Cancel drops it all with the rest of the editor's copy.
    // stackMode.sequenceMedia is the sequence's block. Left out, there is no
    // general box and the save hands no general images back.
    const copyMedia = m => ({ images: Array.isArray(m?.images) ? m.images.map(i => ({ ...i })) : [] })
    let seqMedia  = stackMode?.sequenceMedia ? copyMedia(stackMode.sequenceMedia) : null
    let riFiles   = []
    let riFilesV  = 0      // bumped on every listing, so the pickers know to refill
    const riBoxes = []
    const riPaint = () => riBoxes.forEach(b => b.paint())

    // A filled slot keeps its row (and its id) through a re-pick; a new file
    // starts without "force div by", as it does in the WorkflowConfig editor.
    // An emptied slot loses its row entirely.
    function riPut(list, slot, file) {
      const i = list.findIndex(r => r && Number(r.order) === slot)
      if (!file) {
        if (i >= 0) list.splice(i, 1)
      } else if (i >= 0) {
        const r = list[i]
        if (r.image_path !== file) { r.image_path = file; r.force_div_by = false }
        if (!r.id) r.id = newMediaId()
      } else {
        list.push({ name: '', id: newMediaId(), order: slot, image_path: file,
                    use_for_dim: false, force_div_by: false })
        list.sort((a, b) => Number(a.order) - Number(b.order))
      }
    }

    async function riLoadFiles() {
      try {
        const r = await api.fetchApi('/daz/folder-files?folder=input')
        const files = r.ok ? await r.json() : []
        riFiles = Array.isArray(files) ? files : []
      } catch (e) {
        riFiles = []
      }
      riFilesV++
    }

    // One box, added to host. media() returns the extended_media block it
    // edits right now; when that changes to another block, the box goes back
    // to its first slot. bg colours the box itself.
    function makeRefBox(host, title, media, bg = '') {
      let slot   = 1
      let shown  = null    // the block last painted
      const box  = el('div', 'margin-bottom:10px')
      const q    = s => box.querySelector(`[data-ri="${s}"]`)
      const list = () => {
        const m = media()
        if (!Array.isArray(m.images)) m.images = []
        return m.images
      }
      const row  = n => list().find(r => r && Number(r.order) === n)
      const file = n => String(row(n)?.image_path || '')

      let slotBtns = ''
      for (let n = 1; n <= refImages.slots; n++) {
        slotBtns += `<button type="button" data-ri-slot="${n}" style="${riSlotStyle(false, false)}">${n}</button>`
      }
      box.innerHTML = `
        <fieldset style="border:1px solid #444;border-radius:4px;padding:7px 8px;margin:0;min-width:0;box-sizing:border-box;overflow:hidden${bg ? `;background:${bg}` : ''}">
          <legend style="color:#888;font-size:11px;padding:0 5px;font-family:monospace">${esc(title)}</legend>
          <div style="display:flex;gap:4px;align-items:center;margin-bottom:6px">
            <div style="display:flex;gap:2px;flex-shrink:0">${slotBtns}</div>
            <select data-ri="sel" style="${RI_SEL}"></select>
            <button data-ri="upload" style="${RI_UPLOAD}">Upload\u2026</button>
            <input data-ri="upload-input" type="file" accept="image/*" style="display:none">
          </div>
          <div style="${RI_BOX}">
            <div style="${RI_LAYER}">
              <img data-ri="img" style="display:none;width:100%;height:100%;object-fit:contain">
              <span data-ri="ph" style="color:#555;font-size:11px">Image preview here</span>
            </div>
            <span data-ri="size" style="${RI_CTL};right:6px;top:6px;${RI_READ}">\u2014</span>
            <input data-ri="name" type="text" maxlength="40" placeholder="name"
              title="A label for this slot, carried with the file"
              style="${RI_CTL};right:54px;bottom:6px;width:66px;${RI_NAME}">
            <button data-ri="clear" style="${RI_CTL};right:6px;bottom:6px;${RI_CLEAR}">clear</button>
          </div>
          <div data-ri="err" style="color:#f88;font-size:11px;margin-top:4px;min-height:0"></div>
        </fieldset>`
      host.appendChild(box)

      // The still's own size, read off the element once it has decoded.
      function paintSize() {
        const img = q('img')
        const ok  = file(slot) && img.getAttribute('src') && img.complete && img.naturalWidth
        q('size').textContent = ok ? `${img.naturalWidth} x ${img.naturalHeight}` : '\u2014'
      }

      function paint() {
        list()
        if (media() !== shown) {
          shown = media()
          slot  = 1
        }
        box.querySelectorAll('[data-ri-slot]').forEach(b => {
          const n = Number(b.dataset.riSlot)
          b.setAttribute('style', riSlotStyle(n === slot, !!file(n)))
        })
        const f = file(slot)

        // Refilled only when the listing or the file changed. The file on the
        // slot is listed even when the folder no longer has it, so a prompt
        // never loses it just by being shown.
        const sel = q('sel')
        const key = `${riFilesV}|${f}`
        if (sel.dataset.key !== key) {
          const files = riFiles.filter(x => RI_EXT.some(e => x.toLowerCase().endsWith(e)))
          if (f && !files.includes(f)) files.unshift(f)
          sel.innerHTML = '<option value="">\u2014 no image \u2014</option>' +
            files.map(x => `<option value="${esc(x)}">${esc(x)}</option>`).join('')
          sel.dataset.key = key
        }
        sel.value = f

        const img = q('img')
        const src = f ? api.apiURL(`/view?filename=${encodeURIComponent(f)}&type=input`) : ''
        if ((img.getAttribute('src') || '') !== src) {
          if (src) img.src = src
          else img.removeAttribute('src')
        }
        img.style.display = f ? 'block' : 'none'
        q('ph').style.display = f ? 'none' : ''
        paintSize()

        const nm = q('name')
        nm.value    = row(slot)?.name || ''
        nm.disabled = !f
      }

      box.querySelectorAll('[data-ri-slot]').forEach(b => b.addEventListener('click', () => {
        slot = Number(b.dataset.riSlot)
        paint()
      }))
      q('sel').addEventListener('change', e => {
        riPut(list(), slot, e.target.value)
        paint()
      })
      q('clear').addEventListener('click', () => {
        riPut(list(), slot, '')
        paint()
      })
      q('name').addEventListener('input', e => {
        const r = row(slot)
        if (r) r.name = e.target.value
      })
      q('img').addEventListener('load', paintSize)
      q('upload').addEventListener('click', () => q('upload-input').click())
      q('upload-input').addEventListener('change', async e => {
        const f = e.target.files?.[0]
        e.target.value = ''
        if (!f) return
        // The slot the upload was started on, even if another prompt or slot
        // is on screen by the time it lands.
        const into = list()
        const at   = slot
        const btn  = q('upload')
        const err  = q('err')
        btn.textContent = 'Uploading\u2026'
        btn.disabled    = true
        err.textContent = ''
        try {
          const fd = new FormData()
          fd.append('image', f)
          fd.append('type', 'input')
          const r = await api.fetchApi('/upload/image', { method: 'POST', body: fd })
          if (!r.ok) throw new Error(r.statusText)
          const name = (await r.json()).name
          await riLoadFiles()
          riPut(into, at, name)
        } catch (ex) {
          err.textContent = `Upload failed: ${ex.message || ex}`
        }
        btn.textContent = 'Upload\u2026'
        btn.disabled    = false
        // The listing changed, so every box refills its picker.
        riPaint()
      })
      riBoxes.push({ paint })
    }

    if (mediaCol) {
      makeRefBox(mediaCol, 'Reference Images', () => {
        const p = prompts[activeIdx]
        if (!p.extended_media || typeof p.extended_media !== 'object') p.extended_media = { images: [] }
        return p.extended_media
      })
      if (seqMedia) {
        // A divider and a note between the prompt's box and the sequence's
        mediaCol.appendChild(el('div', 'border-top:1px solid #aaa;margin:2px 0 6px'))
        const note = el('div', 'color:#999;font-size:11px;text-align:center;margin-bottom:10px')
        note.textContent = 'The Reference Images for a specific prompt (set above) take precedence ' +
          'over the general references (set below). They do not stack together.'
        mediaCol.appendChild(note)
        makeRefBox(mediaCol, 'General Reference Images', () => seqMedia, '#262626')
      }
      riLoadFiles().then(riPaint)
    }

    // ── State helpers ─────────────────────────────────────────────────────

    function clampSel() {
      if (selIdx >= segments.length) selIdx = Math.max(0, segments.length - 1)
    }

    function saveDomState() {
      const segTA    = panel.querySelector('#pe-seg-text')
      if (segTA    && segments[selIdx])  segments[selIdx].text = segTA.value
      const masterTA = panel.querySelector('#pe-master')
      if (masterTA) masterText = masterTA.value
      const negTA    = panel.querySelector('#pe-neg')
      if (negTA)    negText    = negTA.value
      const trailTA  = panel.querySelector('#pe-trail')
      if (trailTA)  trailText  = trailTA.value
    }

    function equalize() {
      const n    = segments.length
      if (!n) return
      const base = Math.max(1, Math.floor(totalFrames / n))
      segments.forEach((s, i) => {
        s.frames = i === n - 1 ? Math.max(1, totalFrames - base * (n - 1)) : base
      })
    }

    function scaleSegmentsToSum(segs, newSum) {
      const oldSum = segs.reduce((a, s) => a + s.frames, 0)
      if (!segs.length || oldSum <= 0) return segs
      const ratio  = newSum / oldSum
      const scaled = segs.map(s => ({ ...s, frames: Math.max(1, Math.round(s.frames * ratio)) }))
      let sum = scaled.reduce((a, s) => a + s.frames, 0)
      let safety = 400
      while (sum > newSum && safety-- > 0) {
        const mi = scaled.reduce((bi, s, i) => s.frames > scaled[bi].frames ? i : bi, 0)
        if (scaled[mi].frames <= 1) break
        scaled[mi].frames--
        sum--
      }
      safety = 400
      while (sum < newSum && safety-- > 0) {
        const mi = scaled.reduce((bi, s, i) => s.frames < scaled[bi].frames ? i : bi, 0)
        scaled[mi].frames++
        sum++
      }
      return scaled
    }

    function oneSecondFrames() {
      return fps > 0 ? Math.max(1, Math.round(fps)) : 16
    }

    function frameLabel(f) {
      if (!fps || fps <= 0) return `${f}`
      const secStr = (f / fps).toFixed(1).replace(/\.0$/, '')
      return `${f}(${secStr}s)`
    }

    function changeTotalFrames(nv) {
      const old = totalFrames
      totalFrames = nv
      if (nv >= old) { render(); return }
      // Proportional scale-down
      const ratio = nv / old
      segments = segments.map(s => ({ ...s, frames: Math.max(1, Math.round(s.frames * ratio)) }))
      let sum  = segments.reduce((a, s) => a + s.frames, 0)
      let safety = 200
      while (sum > nv && safety-- > 0) {
        const mi = segments.reduce((bi, s, i) => s.frames > segments[bi].frames ? i : bi, 0)
        if (segments[mi].frames <= 1) break
        segments[mi].frames--
        sum--
      }
      // All segments hit minimum 1 but still exceed totalFrames (more segments than frames).
      // Trim trailing segments and re-equalize so sum == totalFrames.
      if (sum > nv) {
        segments = segments.slice(0, Math.max(1, nv))
        equalize()
      }
      render()
    }

    // ── Segment bar ───────────────────────────────────────────────────────

    function makeSegBar() {
      const wrap    = el('div', 'padding:2px 10px 2px')
      wrap.id       = 'pe-bar'
      const row     = el('div', 'display:flex;height:22px')
      const used    = segments.reduce((a, s) => a + s.frames, 0)
      const unalloc = totalFrames - used

      segments.forEach((seg, i) => {
        const d = document.createElement('div')
        d.style.cssText = [
          `flex:${seg.frames} 0 0`,
          `background:${i === selIdx ? '#3a9a5a' : SEG_PALETTE[i % SEG_PALETTE.length]}`,
          `border:1px solid ${i === selIdx ? '#6adf9a' : 'transparent'}`,
          'cursor:pointer;box-sizing:border-box;min-width:4px',
          'overflow:hidden;display:flex;align-items:center;justify-content:center',
        ].join(';')
        d.title = `Segment ${i + 1}: ${seg.frames} frames`
        const lbl = document.createElement('span')
        lbl.style.cssText = 'font-size:9px;color:rgba(255,255,255,0.7);white-space:nowrap;pointer-events:none;font-family:monospace'
        lbl.textContent = frameLabel(seg.frames)
        d.appendChild(lbl)
        d.addEventListener('click', () => { selIdx = i; render() })
        row.appendChild(d)
      })

      if (unalloc > 0) {
        const d = document.createElement('div')
        d.style.cssText =
          `flex:${unalloc} 0 0;background:#252525;border:1px solid #333;box-sizing:border-box;min-width:4px`
        d.title = `Unallocated: ${unalloc} frames`
        row.appendChild(d)
      }

      wrap.appendChild(row)

      if (unalloc < 0) {
        const warn = el('div', 'color:#f88;font-size:9px;font-family:monospace;padding:2px 0 0;text-align:right')
        warn.textContent = `segments exceed total by ${-unalloc} frames — equalize to fix`
        wrap.appendChild(warn)
      }

      return wrap
    }

    function refreshBar() {
      const old = panel.querySelector('#pe-bar')
      if (old) old.replaceWith(makeSegBar())
    }

    function infoPopup(message) {
      const ov  = el('div',
        'position:fixed;top:0;left:0;right:0;bottom:0;' +
        'background:rgba(0,0,0,0.6);z-index:10001;' +
        'display:flex;align-items:center;justify-content:center')
      const box = el('div',
        'background:#252525;border:1px solid #555;border-radius:6px;' +
        'padding:20px 24px;font-family:monospace;font-size:12px;color:#ddd;' +
        'display:flex;flex-direction:column;gap:16px;max-width:300px;text-align:center')
      const msgDiv = el('div', null)
      msgDiv.textContent = message
      const btnRow = el('div', 'display:flex;justify-content:center')
      btnRow.innerHTML = mkBtn('pe-info-ok', 'OK', '#2a8050', '#1a5c35', '#cde')
      box.appendChild(msgDiv)
      box.appendChild(btnRow)
      ov.appendChild(box)
      document.body.appendChild(ov)
      box.addEventListener('click', e => e.stopPropagation())
      btnRow.querySelector('#pe-info-ok').addEventListener('click', () => ov.remove())
    }

    function confirmPopup(message, callback, yesLabel = 'Yes', noLabel = 'No') {
      const ov  = el('div',
        'position:fixed;top:0;left:0;right:0;bottom:0;' +
        'background:rgba(0,0,0,0.6);z-index:10001;' +
        'display:flex;align-items:center;justify-content:center')
      const box = el('div',
        'background:#252525;border:1px solid #555;border-radius:6px;' +
        'padding:20px 24px;font-family:monospace;font-size:12px;color:#ddd;' +
        'display:flex;flex-direction:column;gap:16px;max-width:300px;text-align:center')
      const msgDiv = el('div', null)
      msgDiv.textContent = message
      const btnRow = el('div', 'display:flex;gap:10px;justify-content:center')
      btnRow.innerHTML =
        mkBtn('pe-popup-yes', esc(yesLabel), '#2a8050', '#1a5c35', '#cde') +
        mkBtn('pe-popup-no',  esc(noLabel),  '#555',    '#333',    '#ccc')
      box.appendChild(msgDiv)
      box.appendChild(btnRow)
      ov.appendChild(box)
      document.body.appendChild(ov)
      box.addEventListener('click', e => e.stopPropagation())
      btnRow.querySelector('#pe-popup-yes').addEventListener('click', () => { ov.remove(); callback(true)  })
      btnRow.querySelector('#pe-popup-no' ).addEventListener('click', () => { ov.remove(); callback(false) })
    }

    // ── Paste Special ─────────────────────────────────────────────────────
    // Takes a full prompt of the current type and replaces the master, the
    // segments and the qualifiers with its parts - or only the segments, with
    // "segments only" ticked. Stopping at either question goes back to the
    // paste box with the text still in it.
    //
    // With showFull the same box shows the full prompt the node outputs, and
    // "parse" becomes "copy", which copies the text and closes the box.

    const PASTE_TYPE_NAMES = { h3: 'H3', beats: 'Beats', timecode: 'Timecode', smart: 'Smart' }
    const PASTE_MARK_HINTS = {
      h3:       '[Shot] or "At MM:SS.mmm,"',
      beats:    '"[X-Ys]"',
      timecode: '"[MM:SS]"',
      smart:    '"[X-Y]"',
    }

    // The positive output a WorkflowConfig node builds from this prompt - as
    // the class nodes do at run time: Smart relays its master separately.
    function fullPromptText() {
      saveDomState()
      const f     = parseFloat(panel.querySelector('#pe-fps')?.value) || fps
      const pos   = writeSegments(segments, promptType, f)
      const parts = promptType === 'smart' ? [pos]
        : masterPosition === 'after' ? [pos, masterText] : [masterText, pos]
      return [...parts, trailText].filter(Boolean).join('\n\n')
    }

    async function copyToClipboard(ta) {
      try { await navigator.clipboard.writeText(ta.value); return true } catch {}
      // navigator.clipboard is missing outside a secure context, e.g. ComfyUI
      // opened over plain http from another machine.
      ta.select()
      try { return document.execCommand('copy') } catch { return false }
    }

    function specialPastePopup(initial = '', segmentsOnly = false, showFull = false) {
      const ov  = el('div',
        'position:fixed;top:0;left:0;right:0;bottom:0;' +
        'background:rgba(0,0,0,0.6);z-index:10001;' +
        'display:flex;align-items:center;justify-content:center')
      const box = el('div',
        'background:#252525;border:1px solid #555;border-radius:6px;' +
        'padding:12px 14px;font-family:monospace;font-size:12px;color:#ddd;' +
        'display:flex;flex-direction:column;gap:8px;width:600px')
      box.innerHTML = `
        <div style="display:flex;justify-content:space-between">
          <span style="color:#999;font-size:11px">${showFull
            ? 'The full prompt the node outputs'
            : `Paste a full ${PASTE_TYPE_NAMES[promptType]} prompt`}</span>${sectionLabel(showFull ? 'FULL PROMPT' : 'PASTE SPECIAL')}
        </div>
        <textarea id="pe-sp-text" style="${TA_STYLE};min-height:420px"></textarea>
        <div style="display:flex;align-items:center;gap:8px">
          ${mkCheckbox('pe-sp-segments', 'segments only', segmentsOnly, showFull)}
          <span style="flex:1"></span>
          ${mkBtn('pe-sp-cancel', 'cancel', '#555', '#333', '#bbb')}
          ${mkBtn('pe-sp-parse',  showFull ? 'copy' : 'parse',  '#2a8050', '#1a5c35', '#cde')}
        </div>
      `
      ov.appendChild(box)
      document.body.appendChild(ov)
      box.addEventListener('click', e => e.stopPropagation())
      const ta = box.querySelector('#pe-sp-text')
      ta.value = initial
      ta.focus()
      box.querySelector('#pe-sp-cancel').addEventListener('click', () => ov.remove())
      box.querySelector('#pe-sp-parse').addEventListener('click', async () => {
        if (showFull) {
          // Left open on a failed copy, with the text selected for Ctrl+C.
          if (await copyToClipboard(ta)) ov.remove()
          else infoPopup('Could not copy to the clipboard. The text is selected - press Ctrl+C to copy it.')
          return
        }
        const text    = ta.value
        const segOnly = box.querySelector('#pe-sp-segments').checked
        if (!text.trim()) return
        ov.remove()
        const split = splitPastedPrompt(text, promptType)
        if (!split) {
          confirmPopup(
            `No ${PASTE_MARK_HINTS[promptType]} mark was found. Continue and put the whole text into a ` +
            'single segment? The master and the qualifiers are left as they are.',
            yes => {
              if (!yes) { specialPastePopup(text, segOnly); return }
              saveDomState()
              segments = [{ text: text.trim(), frames: totalFrames }]
              selIdx   = 0
              render()
            }, 'Continue', 'Stop')
          return
        }
        confirmPopup(
          segOnly ? 'The segments will be replaced by the pasted text.'
                  : 'The master, the segments and the qualifiers will be replaced by the pasted prompt.',
          yes => yes ? applySplit(segOnly ? { body: text.replace(/\r\n?/g, '\n').trim() } : split)
                     : specialPastePopup(text, segOnly),
          'Replace', 'Cancel')
      })
    }

    // split.master and split.trail are left out for a segments-only paste.
    function applySplit(split) {
      saveDomState()
      if ('master' in split) {
        masterText     = split.master
        masterPosition = 'before'
        trailText      = split.trail
      }
      segments = parseSegments(split.body, promptType, totalFrames, fps)
      selIdx   = 0
      render()
      // The pasted times are kept as they are, even when they run past the
      // prompt's frames.
      if (promptType === 'h3') {
        // The first mark's time is not one of them: the first segment always
        // starts at frame 0.
        const lastStart = Math.max(0, ...h3Marks(split.body).slice(1).map(m => m.startSec ?? 0))
        if (fps > 0 && Math.round(lastStart * fps) >= totalFrames) {
          infoPopup(
            `The pasted times run to ${lastStart.toFixed(3)}s, past the ${totalFrames} frames ` +
            `(${(totalFrames / fps).toFixed(3)}s) of this prompt. The times were kept as they are, ` +
            'so the segments run past the end.')
        }
        return
      }
      const used = segments.reduce((a, s) => a + s.frames, 0)
      if (used > totalFrames) {
        infoPopup(
          `The pasted segments add up to ${used} frames, past the ${totalFrames} frames of this ` +
          'prompt. The times were kept as they are, so the segments run past the end.')
      }
    }

    function doUndo() {
      const h = activeHistory()
      if (!h) return
      saveDomState()
      if (!isDirty(h)) {
        if (h.cursor === 0) return
        h.cursor--
      }
      loadPromptFields(h.entries[h.cursor])
      selIdx = 0
      render()
    }

    function updateUndoBtn() {
      const b = panel.querySelector('#pe-undo')
      if (!b) return
      const ok = canUndo()
      b.disabled      = !ok
      b.style.opacity = ok ? 1 : 0.4
      b.style.cursor  = ok ? 'pointer' : 'default'
    }

    // ── Stack-mode: prompt-slot selection ───────────────────────────────────

    function commitActivePrompt() {
      if (!stackMode) return
      saveDomState()
      const prev = prompts[activeIdx]
      prompts[activeIdx] = {
        label:           prev.label || '',
        master_prompt:   { text: masterText, position: masterPosition },
        positive_prompt: { text: writeSegments(segments, promptType, fps), type: promptType },
        negative_prompt: { text: negText },
        trail_prompt:    { text: trailText },
        extended_media:  prev.extended_media,
        width:           prev.width,
        height:          prev.height,
        ...(Number.isInteger(prev.index) ? { index: prev.index } : {}),
      }
    }

    function selectPrompt(i) {
      if (i === activeIdx) return
      commitActivePrompt()
      activeIdx = i
      loadActivePromptFields()
      selIdx = 0
      render()
    }

    function addPrompt() {
      if (prompts.length >= MAX_STACK_PROMPTS) return
      commitActivePrompt()
      prompts.push(emptyStackPrompt())
      activeIdx = prompts.length - 1
      loadActivePromptFields()
      selIdx = 0
      render()
    }

    function deletePromptBox(i) {
      if (prompts.length <= 1) return
      commitActivePrompt()
      prompts.splice(i, 1)
      if (activeIdx >= prompts.length) activeIdx = prompts.length - 1
      else if (activeIdx > i)          activeIdx--
      loadActivePromptFields()
      selIdx = 0
      render()
    }

    function makeStackSelectorRow() {
      const wrap = el('div', 'display:flex;gap:4px;padding:6px 10px 2px')
      for (let i = 0; i < MAX_STACK_PROMPTS; i++) {
        const has = i < prompts.length
        const col = el('div', 'display:flex;flex-direction:column;align-items:stretch;gap:3px;flex:1;min-width:0')
        const slot = el('div', [
          'height:40px;display:flex;align-items:center;justify-content:center',
          'border-radius:4px;cursor:pointer;font-family:monospace;font-size:16px;box-sizing:border-box',
          `border:${has && i === activeIdx ? '2px solid #6adf9a' : '1px solid #444'}`,
          `background:${has ? (i === activeIdx ? '#1e4a2e' : '#111') : '#181818'}`,
          `color:${has ? '#ddd' : '#555'}`,
        ].join(';'))
        slot.textContent = has ? String(i + 1) : '+'
        slot.addEventListener('click', () => { has ? selectPrompt(i) : addPrompt() })
        col.appendChild(slot)
        if (has) {
          const labelInput = el('input',
            'box-sizing:border-box;width:100%;background:#000;color:#ccc;border:1px solid #444;' +
            'border-radius:3px;padding:2px 3px;font-family:monospace;font-size:9px;text-align:center')
          labelInput.type        = 'text'
          labelInput.placeholder = `${i + 1}`
          labelInput.value       = prompts[i].label || ''
          labelInput.title       = 'Prompt label (used as the output name on the node)'
          labelInput.addEventListener('input', e => { prompts[i].label = e.target.value })
          col.appendChild(labelInput)

          const del = el('button',
            'width:100%;font-size:10px;padding:1px 0;border-radius:3px;cursor:pointer;' +
            'border:1px solid #803030;background:#3a1e1e;color:#f88')
          del.textContent = '-'
          del.addEventListener('click', e => { e.stopPropagation(); deletePromptBox(i) })
          col.appendChild(del)
        } else {
          col.appendChild(el('div', 'height:18px'))
          col.appendChild(el('div', 'height:18px'))
        }
        wrap.appendChild(col)
      }
      return wrap
    }

    async function doSeqNew() {
      if (!stackMode?.onNewSequence) return
      try {
        const result = await stackMode.onNewSequence()
        sequenceName = result.sequenceName || ''
        prompts      = (result.prompts && result.prompts.length ? result.prompts : [emptyStackPrompt()]).map(normalizeStackPrompt)
        if (seqMedia) seqMedia = copyMedia(result.sequenceMedia)
        seqWidth     = dimOf(result.sequenceWidth)
        seqHeight    = dimOf(result.sequenceHeight)
        activeIdx    = 0
        if (result.fps)        fps         = fValue(result.fps)
        if (result.frameCount) totalFrames = Math.max(1, fValue(result.frameCount))
        loadActivePromptFields()
        selIdx = 0
        render()
      } catch (e) {
        console.warn('[DAZ TOOLS] PromptEditor: could not create new sequence', e)
        alert(e.message || String(e))
      }
    }

    function doSeqDelete() {
      if (!stackMode?.onDeleteSequence) return
      confirmPopup(`Delete sequence "${sequenceName || ''}"? This cannot be undone.`, async (yes) => {
        if (!yes) return
        try {
          await stackMode.onDeleteSequence()
          doCancel()
        } catch (e) {
          console.warn('[DAZ TOOLS] PromptEditor: could not delete sequence', e)
          alert(e.message || String(e))
        }
      })
    }

    // ── Full render ───────────────────────────────────────────────────────

    function render() {
      clampSel()
      // An H3 prompt's first segment is always a shot, and keeps that if a
      // segment is later inserted before it.
      if (promptType === 'h3' && segments[0]) segments[0].isShot = true
      panel.innerHTML = ''

      // ── Top row: Frames / FPS / Master label (stack mode swaps the master
      // label for the sequence name + New/Delete Sequence controls) ────────
      const topRow = el('div',
        'display:flex;align-items:center;gap:8px;padding:8px 10px 4px;border-bottom:1px solid #2a2a2a')
      // Stack mode: narrower Frames/FPS with a note that they only time the
      // segments, and the sequence's W/H after them.
      const timingTip = stackMode
        ? ' title="FPS and Frames only time the segments in this editor. They are not output by the Prompt Stack nodes."'
        : ''
      const numCss = digits => `${NUM_STYLE};width:${digits * 8 + 22}px`
      // A box fed by the node's wired input is read-only
      const lockAttr = what =>
        ` readonly title="Set by the Prompt Stack Manager's wired ${what} input. Change it at the source."`
      const tfLock  = stackMode?.frameCount?.locked ? lockAttr('frame_count') : timingTip
      const fpsLock = stackMode?.fps?.locked ? lockAttr('fps') : timingTip
      const lockCss = locked => locked ? ';color:#777;cursor:not-allowed' : ''
      topRow.innerHTML = `
        <label style="color:#999;font-size:11px"${timingTip}>Frames:</label>
        <input id="pe-tf"  type="number" min="1"        value="${esc(totalFrames)}"${tfLock}
          style="${stackMode ? numCss(3) + lockCss(stackMode.frameCount?.locked) : NUM_STYLE}">
        <label style="color:#999;font-size:11px"${timingTip}>FPS:</label>
        <input id="pe-fps" type="number" step="0.01" min="0" value="${esc(fps)}"${fpsLock}
          style="${stackMode ? numCss(3) + lockCss(stackMode.fps?.locked) : NUM_STYLE}">
        ${stackMode ? `
          <span${timingTip} style="color:#e0c030;font-size:14px;cursor:help">\u26a0</span>
          <label style="color:#999;font-size:11px">W:</label>
          <input id="pe-seq-w" type="number" min="0" max="9999" value="${esc(seqWidth ?? '')}" style="${numCss(4)}">
          <label style="color:#999;font-size:11px">H:</label>
          <input id="pe-seq-h" type="number" min="0" max="9999" value="${esc(seqHeight ?? '')}" style="${numCss(4)}">
        ` : ''}
        <span style="flex:1"></span>
        ${stackMode ? `
          <label style="color:#999;font-size:11px">Editing:</label>
          <input id="pe-seq-name" type="text" value="${esc(sequenceName)}"
            style="flex:1;min-width:120px;background:#000;color:#ddd;border:1px solid #555;
                   border-radius:3px;padding:2px 6px;font-family:monospace;font-size:11px">
          ${mkBtn('pe-seq-delete', 'Delete', '#803030', '#5c1a1a', '#f99')}
          ${mkBtn('pe-seq-new',    'New',    '#2a5878', '#1a3c52', '#cde')}
        ` : sectionLabel('MASTER')}
      `
      panel.appendChild(topRow)

      topRow.querySelector('#pe-tf').addEventListener('change', e => {
        const nv = Math.max(1, parseInt(e.target.value) || 1)
        e.target.value = nv
        changeTotalFrames(nv)
      })
      topRow.querySelector('#pe-fps').addEventListener('change', e => {
        fps = parseFloat(e.target.value) || 0
        render()
      })

      if (stackMode) {
        topRow.querySelector('#pe-seq-name').addEventListener('input', e => { sequenceName = e.target.value })
        topRow.querySelector('#pe-seq-delete').addEventListener('click', doSeqDelete)
        topRow.querySelector('#pe-seq-new').addEventListener('click', doSeqNew)
        topRow.querySelector('#pe-seq-w').addEventListener('change', e => {
          seqWidth = dimOf(e.target.value)
          e.target.value = seqWidth ?? ''
        })
        topRow.querySelector('#pe-seq-h').addEventListener('change', e => {
          seqHeight = dimOf(e.target.value)
          e.target.value = seqHeight ?? ''
        })

        panel.appendChild(makeStackSelectorRow())
        const masterDivRow = el('div', 'display:flex;align-items:center;gap:8px;padding:4px 10px 0')
        masterDivRow.innerHTML = `<div style="flex:1;border-top:1px solid #54af7b"></div>${sectionLabel('MASTER')}`
        panel.appendChild(masterDivRow)

        // The active prompt's own width and height
        const ap = prompts[activeIdx]
        const dimRow = el('div', 'display:flex;align-items:center;gap:8px;padding:6px 10px 0')
        dimRow.innerHTML = `
          <label style="color:#999;font-size:11px">Width:</label>
          <input id="pe-prompt-w" type="number" min="0" max="9999" value="${esc(ap.width ?? '')}" style="${numCss(4)}">
          <label style="color:#999;font-size:11px">Height:</label>
          <input id="pe-prompt-h" type="number" min="0" max="9999" value="${esc(ap.height ?? '')}" style="${numCss(4)}">
        `
        panel.appendChild(dimRow)
        for (const [id, key] of [['#pe-prompt-w', 'width'], ['#pe-prompt-h', 'height']]) {
          dimRow.querySelector(id).addEventListener('change', e => {
            prompts[activeIdx][key] = dimOf(e.target.value)
            e.target.value = prompts[activeIdx][key] ?? ''
          })
        }
      }

      // ── Master ──────────────────────────────────────────────────────────
      const showMasterPosition = promptType !== 'smart'
      const masterSec = el('div', 'padding:6px 10px')
      masterSec.innerHTML = `
        <textarea id="pe-master" style="${TA_STYLE};min-height:159px">${esc(masterText)}</textarea>
        <div style="display:flex;align-items:center;justify-content:${showMasterPosition ? 'space-between' : 'flex-end'};margin-top:3px">
          ${showMasterPosition ? mkCheckbox('pe-master-position', 'Append (master after positive)', masterPosition === 'after') : ''}
          <div style="display:flex;gap:6px">
            ${mkBtn('pe-master-default','default','#555','#333','#999', masterDefaultDisabled)}
            ${mkBtn('pe-master-clear','clear','#555','#333','#999')}
          </div>
        </div>
      `
      panel.appendChild(masterSec)
      masterSec.querySelector('#pe-master').addEventListener('input', e => { masterText = e.target.value })
      masterSec.querySelector('#pe-master-default').addEventListener('click', () => {
        masterText = resolvedDefaultMaster
        masterSec.querySelector('#pe-master').value = resolvedDefaultMaster
      })
      masterSec.querySelector('#pe-master-clear').addEventListener('click', () => {
        masterText = ''
        masterSec.querySelector('#pe-master').value = ''
      })
      const masterPosCk = masterSec.querySelector('#pe-master-position')
      if (masterPosCk) {
        masterPosCk.addEventListener('change', e => {
          masterPosition = e.target.checked ? 'after' : 'before'
        })
      }

      panel.appendChild(greenDiv())

      // ── Prompt mode radios ──────────────────────────────────────────────
      const TYPE_HINTS = {
        smart:    'Warning! Prompt Relays work better with CFG 1.0',
        beats:    'Beats will coerce frame count into full seconds',
        simple:   'Simple prompt will remove all segments',
        timecode: 'Timecode marks each segment\'s start time as [MM:SS]',
        h3:       'H3 opens with [Shot 1], marks later segments "At MM:SS.mmm," and merges the master prompt in',
      }
      // In stack mode the video-only types are greyed out, still selectable
      const VIDEO_TYPES = new Set(['smart', 'beats', 'timecode'])
      const muted = t => !!stackMode && VIDEO_TYPES.has(t)
      const hint  = TYPE_HINTS[promptType] == null ? ''
        : TYPE_HINTS[promptType] + (muted(promptType) ? '. Useful for video prompts' : '')
      const promptHdr = el('div', 'display:flex;align-items:center;gap:10px;padding:6px 10px 4px')
      promptHdr.innerHTML = `
        ${mkRadio('pe-smart',    'pe-type', 'smart',    'Smart',    promptType === 'smart',    muted('smart'))}
        ${mkRadio('pe-beats',    'pe-type', 'beats',    'Beats',    promptType === 'beats',    muted('beats'))}
        ${mkRadio('pe-simple',   'pe-type', 'simple',   'Simple',   promptType === 'simple')}
        ${mkRadio('pe-timecode', 'pe-type', 'timecode', 'Timecode', promptType === 'timecode', muted('timecode'))}
        ${mkRadio('pe-h3',       'pe-type', 'h3',       'H3',       promptType === 'h3')}
        <span id="pe-type-hint" style="flex:1;text-align:center;font-size:10px;font-family:monospace;color:#c8922a">${esc(hint)}</span>
        ${promptType !== 'simple' ? mkBtn('pe-special-paste', 'paste special', '#2a5878', '#1a3c52', '#cde') : ''}
        ${sectionLabel('PROMPT')}
      `
      panel.appendChild(promptHdr)
      promptHdr.querySelector('#pe-special-paste')?.addEventListener('click', () => specialPastePopup())
      promptHdr.querySelectorAll('input[name="pe-type"]').forEach(r => {
        r.addEventListener('change', e => {
          if (!e.target.checked) return
          saveDomState()
          const oldType = promptType
          const newType = e.target.value

          const doChange = () => {
            promptType = newType
            if (oldType === 'simple' && promptType !== 'simple') {
              // Simple never splits into segments — the flat text may still
              // contain beats/timecode markers typed by hand. Re-parse it so
              // it splits into real segments instead of staying one blob.
              const flat = segments.map(s => s.text).filter(t => t.trim()).join('\n')
              segments = parseSegments(flat, promptType, totalFrames, fps)
            }
            if (oldType === 'beats' && promptType !== 'beats') {
              segments = segments.map(s => ({
                ...s,
                text: s.text.replace(/^\[\d+s?\s*[-–]\s*\d+s?\]\s*/, '').trim(),
              }))
            }
            if (oldType === 'timecode' && promptType !== 'timecode') {
              segments = segments.map(s => ({
                ...s,
                text: s.text.replace(/^\[\d+:\d+\]\s*/, '').trim(),
              }))
            }
            if (oldType === 'h3' && promptType !== 'h3') {
              segments = segments.map(s => ({
                ...s,
                text: s.text.replace(/^(?:\[Shot\s+\d+\]\s*)?(?:At\s+(?:\d{2}:\d{2}\.\d{3}|\d+(?:\.\d+)?s),)?/, '').trim(),
                isShot: false,
              }))
            }
            if (promptType === 'h3' && oldType !== 'h3') {
              // Turning a pasted full prompt into H3: the text before the
              // [Shot 1] that opens the first segment goes to the end of the
              // master, and the last segment's closing sound sections go to
              // the front of the qualifiers.
              const first = segments[0]
              const mark  = h3Marks(first.text)[0]
              if (mark?.shot === 1) {
                const lead = first.text.slice(0, mark.pos).trim()
                if (lead) masterText = masterText.trim() ? `${masterText.trimEnd()}\n\n${lead}` : lead
                first.text = first.text.slice(mark.end).trim()
              }
              const last  = segments[segments.length - 1]
              const sound = h3TrailStart(last.text)
              if (sound >= 0) {
                const tail = last.text.slice(sound).trim()
                trailText  = trailText.trim() ? `${tail}\n\n${trailText.trimStart()}` : tail
                last.text  = last.text.slice(0, sound).trim()
              }
            }
            if (promptType === 'simple') {
              const merged = segments.map(s => s.text).filter(t => t.trim()).join('\n')
              segments = [{ text: merged, frames: totalFrames }]
            }
            render()
          }

          if (newType === 'simple' && oldType !== 'simple') {
            confirmPopup(
              'This will delete all segments. A simple prompt has no segments. Continue?',
              yes => {
                if (!yes) {
                  promptHdr.querySelector(`input[value="${oldType}"]`).checked = true
                  return
                }
                doChange()
              }
            )
            return
          }

          doChange()
        })
      })

      // ── Segment text area ───────────────────────────────────────────────
      const posSec = el('div', 'padding:0 10px 4px')
      posSec.innerHTML = `
        <textarea id="pe-seg-text" style="${TA_STYLE};min-height:212px">${esc(segments[selIdx]?.text ?? '')}</textarea>
      `
      panel.appendChild(posSec)
      posSec.querySelector('#pe-seg-text').addEventListener('input', e => {
        if (segments[selIdx]) segments[selIdx].text = e.target.value
      })

      // ── Ruler ───────────────────────────────────────────────────────────
      const q       = Math.round(totalFrames / 4)
      const ruler   = el('div',
        'display:flex;justify-content:space-between;padding:1px 10px 0;font-size:9px;color:#555')
      ruler.innerHTML = `<span>0</span><span>${frameLabel(q)}</span><span>${frameLabel(q*2)}</span><span>${frameLabel(q*3)}</span><span>${frameLabel(totalFrames)}</span>`
      panel.appendChild(ruler)

      // ── Segment bar ─────────────────────────────────────────────────────
      panel.appendChild(makeSegBar())

      // ── Segment controls ─────────────────────────────────────────────────
      const selSeg  = segments[selIdx]
      const segCtrl = el('div', 'display:flex;align-items:center;gap:6px;padding:4px 10px 8px')
      segCtrl.innerHTML = `
        <label style="color:#999;font-size:11px">Frames:</label>
        <input id="pe-seg-f" type="number" min="1" value="${esc(selSeg?.frames ?? 1)}" style="${NUM_STYLE}">
        ${mkBtn('pe-seg-clear',  'clear',    '#555',    '#333',    '#999')}
        <span style="flex:1"></span>
        <span id="pe-seg-err" style="color:#f88;font-size:10px"></span>
        ${promptType === 'h3' ? mkCheckbox('pe-seg-shot', 'is Shot', !!selSeg?.isShot, selIdx === 0) : ''}
        ${mkBtn('pe-seg-del', 'delete',   '#803030', '#5c1a1a', '#f99')}
        ${mkBtn('pe-seg-eq',  'equalize', '#555',    '#333',    '#ccc')}
        ${mkBtn('pe-seg-ins', 'insert',   '#2a5878', '#1a3c52', '#cde')}
        ${mkBtn('pe-seg-add', 'add',      '#2a8050', '#1a5c35', '#cde')}
      `
      panel.appendChild(segCtrl)

      const segFInput = segCtrl.querySelector('#pe-seg-f')
      const segErr    = segCtrl.querySelector('#pe-seg-err')
      let   prevFrames = selSeg?.frames ?? 1

      segFInput.addEventListener('input', e => {
        const v = e.target.value
        if (v === '') return
        const n = parseInt(v, 10)
        if (isNaN(n) || n < 0) { e.target.value = ''; return }
        if (String(n) !== v) e.target.value = String(n)
      })

      segFInput.addEventListener('change', e => {
        const nv       = Math.max(1, parseInt(e.target.value, 10) || 1)
        e.target.value = nv
        const otherSum = segments.reduce((a, s, i) => i === selIdx ? a : a + s.frames, 0)
        const maxOk    = totalFrames - otherSum
        const isLast   = selIdx === segments.length - 1

        if (nv > prevFrames && nv > maxOk) {
          if (isLast) {
            segErr.textContent = `Max ${Math.max(0, maxOk)}`
            setTimeout(() => { segErr.textContent = '' }, 2000)
            e.target.value = prevFrames
            return
          }
          // Non-last segment: confirm then redistribute to right segments proportionally
          const leftSum    = segments.slice(0, selIdx).reduce((a, s) => a + s.frames, 0)
          const rightSegs  = segments.slice(selIdx + 1)
          const rightCount = rightSegs.length
          const maxNv      = totalFrames - leftSum - rightCount
          const actualNv   = Math.min(nv, maxNv)

          confirmPopup(
            'This will modify the number of frames on other segments. Continue?',
            yes => {
              if (!yes) { segFInput.value = prevFrames; return }

              segments[selIdx].frames = actualNv
              segFInput.value         = actualNv

              const newRightTotal  = totalFrames - leftSum - actualNv
              const origRightTotal = rightSegs.reduce((a, s) => a + s.frames, 0)

              if (origRightTotal <= 0) {
                const base = Math.floor(newRightTotal / rightCount)
                rightSegs.forEach((s, i) => {
                  s.frames = (i === rightCount - 1)
                    ? Math.max(1, newRightTotal - base * (rightCount - 1))
                    : Math.max(1, base)
                })
              } else {
                let assigned = 0
                rightSegs.forEach((s, i) => {
                  if (i === rightSegs.length - 1) {
                    s.frames = Math.max(1, newRightTotal - assigned)
                  } else {
                    const share = Math.max(1, Math.round(newRightTotal * (s.frames / origRightTotal)))
                    s.frames    = share
                    assigned   += share
                  }
                })
              }

              prevFrames = actualNv
              refreshBar()
            }
          )
          return
        }

        prevFrames = nv
        if (segments[selIdx]) segments[selIdx].frames = nv
        refreshBar()
      })

      segCtrl.querySelector('#pe-seg-shot')?.addEventListener('change', e => {
        if (segments[selIdx]) segments[selIdx].isShot = e.target.checked
      })

      segCtrl.querySelector('#pe-seg-clear').addEventListener('click', () => {
        if (segments[selIdx]) {
          segments[selIdx].text = ''
          posSec.querySelector('#pe-seg-text').value = ''
        }
      })

      segCtrl.querySelector('#pe-seg-del').addEventListener('click', () => {
        if (segments.length <= 1) return
        segments.splice(selIdx, 1)
        clampSel()
        render()
      })

      segCtrl.querySelector('#pe-seg-eq').addEventListener('click', () => {
        equalize()
        render()
      })

      segCtrl.querySelector('#pe-seg-ins').addEventListener('click', () => {
        const used = segments.reduce((a, s) => a + s.frames, 0)
        const rem  = totalFrames - used
        if (rem >= 1) {
          segments.splice(selIdx, 0, { text: '', frames: rem })
        } else {
          const n = segments.length
          if (totalFrames < n + 1) {
            segErr.textContent = 'No frames available'
            setTimeout(() => { segErr.textContent = '' }, 2000)
            return
          }
          const newFrames = Math.min(oneSecondFrames(), totalFrames - n)
          segments = scaleSegmentsToSum(segments, totalFrames - newFrames)
          segments.splice(selIdx, 0, { text: '', frames: newFrames })
        }
        render()
      })

      segCtrl.querySelector('#pe-seg-add').addEventListener('click', () => {
        const used = segments.reduce((a, s) => a + s.frames, 0)
        const rem  = totalFrames - used
        if (rem >= 1) {
          segments.push({ text: '', frames: rem })
        } else {
          const n = segments.length
          if (totalFrames < n + 1) {
            segErr.textContent = 'No frames available'
            setTimeout(() => { segErr.textContent = '' }, 2000)
            return
          }
          const newFrames = Math.min(oneSecondFrames(), totalFrames - n)
          segments = scaleSegmentsToSum(segments, totalFrames - newFrames)
          segments.push({ text: '', frames: newFrames })
        }
        selIdx = segments.length - 1
        render()
      })

      panel.appendChild(greenDiv())

      // ── Qualifiers ──────────────────────────────────────────────────────
      const trailHdr = el('div', 'display:flex;justify-content:flex-end;padding:6px 10px 2px')
      trailHdr.innerHTML = sectionLabel('QUALIFIERS')
      panel.appendChild(trailHdr)

      const trailSec = el('div', 'padding:0 10px 6px')
      trailSec.innerHTML = `
        <textarea id="pe-trail" style="${TA_STYLE};min-height:60px">${esc(trailText)}</textarea>
        <div style="display:flex;justify-content:space-between;margin-top:3px">
          ${mkBtn('pe-trail-default','default','#555','#333','#999', trailDefaultDisabled)}
          ${mkBtn('pe-trail-clear','clear','#555','#333','#999')}
        </div>
      `
      panel.appendChild(trailSec)
      trailSec.querySelector('#pe-trail').addEventListener('input', e => { trailText = e.target.value })
      trailSec.querySelector('#pe-trail-default').addEventListener('click', () => {
        trailText = resolvedDefaultTrail
        trailSec.querySelector('#pe-trail').value = resolvedDefaultTrail
      })
      trailSec.querySelector('#pe-trail-clear').addEventListener('click', () => {
        trailText = ''
        trailSec.querySelector('#pe-trail').value = ''
      })

      panel.appendChild(greenDiv())

      // ── Negative ────────────────────────────────────────────────────────
      const negHdr = el('div', 'display:flex;justify-content:flex-end;padding:6px 10px 2px')
      negHdr.innerHTML = sectionLabel('NEGATIVE')
      panel.appendChild(negHdr)

      const negSec = el('div', 'padding:0 10px 6px')
      negSec.innerHTML = `
        <textarea id="pe-neg" style="${TA_STYLE};min-height:92px">${esc(negText)}</textarea>
        <div style="display:flex;justify-content:space-between;margin-top:3px">
          ${mkBtn('pe-neg-default','default','#555','#333','#999', negDefaultDisabled)}
          ${mkBtn('pe-neg-clear','clear','#555','#333','#999')}
        </div>
      `
      panel.appendChild(negSec)
      negSec.querySelector('#pe-neg').addEventListener('input', e => { negText = e.target.value })
      negSec.querySelector('#pe-neg-default').addEventListener('click', () => {
        negText = defaultNegativePrompt
        negSec.querySelector('#pe-neg').value = defaultNegativePrompt
      })
      negSec.querySelector('#pe-neg-clear').addEventListener('click', () => {
        negText = ''
        negSec.querySelector('#pe-neg').value = ''
      })

      panel.appendChild(greenDiv())

      // ── Footer ───────────────────────────────────────────────────────────
      const footer = el('div', 'display:flex;align-items:center;gap:8px;padding:8px 10px')
      footer.innerHTML = `
        ${mkBtn('pe-clear-all', 'clear all', '#803030', '#5c1a1a', '#f99')}
        ${mkBtn('pe-undo', 'undo', '#555', '#333', '#ccc', !canUndo())}
        <span style="flex:1"></span>
        ${mkBtn('pe-show-full', 'Show full Prompt', '#2a5878', '#1a3c52', '#cde')}
        ${mkBtn('pe-cancel', 'cancel', '#555', '#333', '#bbb')}
        ${mkBtn('pe-ok',     'ok',     '#2a8050', '#1a5c35', '#cde')}
      `
      panel.appendChild(footer)

      footer.querySelector('#pe-clear-all').addEventListener('click', () => {
        masterText = ''
        negText    = ''
        trailText  = ''
        segments   = [{ text: '', frames: totalFrames }]
        selIdx     = 0
        render()
      })
      footer.querySelector('#pe-undo').addEventListener('click', () => doUndo())
      footer.querySelector('#pe-show-full').addEventListener('click', () => specialPastePopup(fullPromptText(), false, true))
      footer.querySelector('#pe-cancel').addEventListener('click', () => doCancel())
      footer.querySelector('#pe-ok').addEventListener('click',     () => doSave())
      // A prompt switch, add, delete or new sequence all come through here.
      riPaint()
    }

    // ── Actions ───────────────────────────────────────────────────────────

    function doCancel() {
      if (!_overlay) return
      for (const [key, cursor] of sessionCursors) {
        const h = _history.get(key)
        if (h) h.cursor = Math.min(cursor, h.entries.length - 1)
      }
      _overlay.remove()
      _overlay = null
    }

    function doSave() {
      if (!_overlay) return
      const fpsEl = panel.querySelector('#pe-fps')
      if (fpsEl) fps = parseFloat(fpsEl.value) || fps
      const tfEl = panel.querySelector('#pe-tf')
      if (tfEl) totalFrames = Math.max(1, parseInt(tfEl.value) || 1)

      if (stackMode) {
        const seqNameEl = panel.querySelector('#pe-seq-name')
        if (seqNameEl) sequenceName = seqNameEl.value
        commitActivePrompt()
        // Only slots loaded in this editor can have changed. A slot added
        // here gets its index, and a history, on its next open.
        const base = typeof historyKey === 'function' ? historyKey() : historyKey
        if (base) {
          for (const p of prompts) {
            const key = Number.isInteger(p.index) ? `${base}#${p.index}` : null
            if (key && sessionCursors.has(key)) commitHistory(key, snapOf(p))
          }
        }
        onSave({
          sequence_name: sequenceName,
          prompts:       prompts,
          ...(seqMedia ? { extended_media: seqMedia } : {}),
          width:         seqWidth,
          height:        seqHeight,
          fps:           { value: fps },
          frame_count:   { value: totalFrames },
        })
      } else {
        saveDomState()
        const key = currentKey()
        if (key) commitHistory(key, currentSnap())
        onSave({
          ...currentSnap(),
          total_frames:    { value: totalFrames },
          fps:             { value: fps },
        })
      }
      _overlay.remove()
      _overlay = null
    }

    render()
  }

  function rescalePrompt(text, type, oldTotal, newTotal, fps = 0) {
    if (!text || type === 'simple' || oldTotal <= 0 || newTotal <= 0 || oldTotal === newTotal) {
      return text
    }
    const segs = parseSegments(text, type, oldTotal, fps)
    if (!segs.length) return text

    const ratio  = newTotal / oldTotal
    let scaled   = segs.map(s => ({ ...s, frames: Math.max(1, Math.round(s.frames * ratio)) }))
    let sum      = scaled.reduce((a, s) => a + s.frames, 0)
    let safety   = 400

    while (sum > newTotal && safety-- > 0) {
      const mi = scaled.reduce((bi, s, i) => s.frames > scaled[bi].frames ? i : bi, 0)
      if (scaled[mi].frames <= 1) break
      scaled[mi].frames--
      sum--
    }
    while (sum < newTotal && safety-- > 0) {
      const mi = scaled.reduce((bi, s, i) => s.frames < scaled[bi].frames ? i : bi, 0)
      scaled[mi].frames++
      sum++
    }
    // Edge case: more segments than frames — trim and redistribute
    if (sum > newTotal) {
      scaled       = scaled.slice(0, Math.max(1, newTotal))
      const n      = scaled.length
      const base   = Math.max(1, Math.floor(newTotal / n))
      scaled       = scaled.map((s, i) => ({
        ...s,
        frames: i === n - 1 ? Math.max(1, newTotal - base * (n - 1)) : base,
      }))
    }

    // Use the actual serialised format (may differ from declared type if text was
    // written in a different mode) so rescaling never silently converts the format.
    const effectiveType = (type !== 'simple' ? detectPromptFormat(text, type) : null) ?? type
    return writeSegments(scaled, effectiveType, fps)
  }

  window.DazPromptEditor = { open, rescalePrompt }
})()
