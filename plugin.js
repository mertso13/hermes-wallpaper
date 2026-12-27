import { atom, Button, host, ListRow, PALETTE_AREA, pluginSettingsHref, ToggleRow, useValue } from '@hermes/plugin-sdk'
import { useRef } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'wallpaper'
const STYLE_ID = 'wallpaper-style'
const DEFAULTS = { enabled: true, blur: 22, transparency: 45 }
const STORAGE_KEYS = { enabled: 'enabled', blur: 'blurPx', transparency: 'transparencyPct', source: 'sourceUrl' }
const MAX_EDGE = 1600

const clamp = (value, min, max) => Math.min(max, Math.max(min, Number.isFinite(value) ? value : min))

const loadImage = (url) =>
  new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('image could not be decoded'))
    img.src = url
  })

async function prepareSource(file) {
  if (!file || !String(file.type).startsWith('image/')) {
    throw new Error('not an image file')
  }
  const url = URL.createObjectURL(file)
  try {
    const img = await loadImage(url)
    const scale = Math.min(1, MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
    const g = canvas.getContext('2d')
    g.fillStyle = '#000'
    g.fillRect(0, 0, canvas.width, canvas.height)
    g.drawImage(img, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.84)
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function blurImage(source, blurPx) {
  const img = await loadImage(source)
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  const g = canvas.getContext('2d')
  // Overscan so the blur's transparent falloff never reaches the visible edge.
  const over = 1.18
  const w = canvas.width * over
  const h = canvas.height * over
  const x = (canvas.width - w) / 2
  const y = (canvas.height - h) / 2
  g.fillStyle = '#000'
  g.fillRect(0, 0, canvas.width, canvas.height)
  g.drawImage(img, x, y, w, h)
  const px = blurPx * (canvas.width / MAX_EDGE)
  if (px > 0.2) {
    g.filter = `blur(${px}px)`
    g.drawImage(img, x, y, w, h)
  }
  return canvas.toDataURL('image/jpeg', 0.8)
}

const buildCss = (url, veil) => {
  const conversation = clamp(veil + 7, 0, 98)
  return `:root[data-shell='portal'] {
  --artwork-paint: url("${url}") center / cover no-repeat fixed,
    linear-gradient(var(--portal-surface-canvas), var(--portal-surface-canvas)) !important;
  --artwork-blend: normal, normal !important;
  --portal-surface-stage-veil: color-mix(in srgb, var(--portal-surface-canvas) ${veil}%, transparent) !important;
  --portal-surface-stage-veil-conversation: color-mix(in srgb, var(--portal-surface-canvas) ${conversation}%, transparent) !important;
}`
}

function Range({ value, min, max, onChange, label, suffix = '' }) {
  return jsxs('div', {
    className: 'flex items-center gap-2',
    children: [
      jsx('input', {
        type: 'range',
        min,
        max,
        step: 1,
        value,
        'aria-label': label,
        style: { width: '11rem', accentColor: 'var(--ui-accent)', cursor: 'pointer' },
        onChange: (event) => onChange(Number(event.target.value))
      }),
      jsx('span', {
        className: 'w-9 text-right text-(--ui-text-tertiary) tabular-nums',
        children: `${value}${suffix}`
      })
    ]
  })
}

function WallpaperSettings({ prefs, set }) {
  const { enabled, blur, transparency } = useValue(prefs)
  const fileRef = useRef(null)

  const pick = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) {
      return
    }
    try {
      const source = await prepareSource(file)
      if (set({ source, enabled: true })) {
        host.notify({ kind: 'info', message: 'Wallpaper image updated' })
      }
    } catch (error) {
      host.notify({ kind: 'error', message: `Could not use that image: ${error?.message || error}` })
    }
  }

  return jsxs('div', {
    children: [
      jsx('input', {
        ref: fileRef,
        type: 'file',
        accept: 'image/*',
        style: { display: 'none' },
        onChange: pick
      }),
      jsx(ToggleRow, {
        checked: enabled,
        label: 'Wallpaper',
        onChange: (on) => set({ enabled: on })
      }),
      jsx(ListRow, {
        title: 'Image',
        action: jsx(Button, {
          variant: 'secondary',
          size: 'sm',
          type: 'button',
          onClick: () => fileRef.current?.click(),
          children: 'Choose image…'
        })
      }),
      jsx(ListRow, {
        title: 'Blur',
        action: jsx(Range, {
          label: 'Blur',
          value: blur,
          min: 0,
          max: 60,
          suffix: 'px',
          onChange: (v) => set({ blur: v })
        })
      }),
      jsx(ListRow, {
        title: 'Transparency',
        action: jsx(Range, {
          label: 'Transparency',
          value: transparency,
          min: 0,
          max: 95,
          suffix: '%',
          onChange: (v) => set({ transparency: v })
        })
      })
    ]
  })
}

export default {
  id: ID,
  name: 'Wallpaper',
  register(ctx) {
    const stored = {
      enabled: ctx.storage.get('enabled', DEFAULTS.enabled) !== false,
      blur: clamp(Number(ctx.storage.get('blurPx', DEFAULTS.blur)), 0, 60),
      transparency: clamp(Number(ctx.storage.get('transparencyPct', DEFAULTS.transparency)), 0, 95),
      source: ctx.storage.get('sourceUrl', '') || ''
    }
    const prefs = atom(stored)

    let generation = 0
    let timer = null

    const removeStyle = () => document.getElementById(STYLE_ID)?.remove()

    const apply = async () => {
      const { enabled, blur, transparency, source } = prefs.get()
      const mine = ++generation
      if (!enabled || !source) {
        removeStyle()
        return
      }
      let url = ''
      try {
        url = await blurImage(source, blur)
      } catch {
        url = ''
      }
      if (mine !== generation || !url) {
        return
      }
      removeStyle()
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = buildCss(url, 100 - transparency)
      document.head.appendChild(style)
    }

    const schedule = () => {
      if (timer !== null) {
        clearTimeout(timer)
      }
      timer = setTimeout(() => {
        timer = null
        void apply()
      }, 80)
    }

    const set = (patch) => {
      const prev = prefs.get()
      const next = { ...prev, ...patch }
      const touched = Object.entries(STORAGE_KEYS).filter(([field]) => field in patch)
      for (const [field, key] of touched) {
        ctx.storage.set(key, next[field])
      }
      // ctx.storage.set swallows quota failures, so read back to see the write landed.
      const lost = touched.filter(([field, key]) => ctx.storage.get(key, null) !== next[field])
      if (lost.length > 0) {
        for (const [field, key] of touched) {
          ctx.storage.set(key, prev[field])
        }
        host.notify({ kind: 'error', message: 'Could not save wallpaper settings: storage is full' })
        return false
      }
      prefs.set(next)
      schedule()
      return true
    }

    void apply()
    ctx.onDispose(() => {
      if (timer !== null) {
        clearTimeout(timer)
      }
      generation++
      removeStyle()
    })

    ctx.registerSettingsPage?.({
      id: 'settings',
      title: 'Wallpaper',
      icon: 'file-media',
      render: () => jsx(WallpaperSettings, { prefs, set })
    })

    ctx.registerMany([
      {
        id: 'toggle',
        area: PALETTE_AREA,
        data: {
          id: 'wallpaper.toggle',
          label: 'Wallpaper: Toggle',
          keywords: ['wallpaper', 'background', 'blur', 'image'],
          run: () => set({ enabled: !prefs.get().enabled })
        }
      },
      {
        id: 'settings',
        area: PALETTE_AREA,
        data: {
          id: 'wallpaper.settings',
          label: 'Wallpaper: Settings',
          keywords: ['wallpaper', 'background', 'blur', 'image', 'transparency'],
          run: () => host.navigate(pluginSettingsHref(ID))
        }
      }
    ])
  }
}
