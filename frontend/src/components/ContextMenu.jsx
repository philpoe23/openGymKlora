import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Icon from './Icon.jsx'

/* Klora: a right-click menu, opened at the pointer (or under the element, from the keyboard's
   menu key). Items are { icon, label, sub, danger, disabled, onClick } or 'sep' for a rule.
   It keeps inside the window, takes the focus to its first item, moves with the arrow keys, and
   closes on Escape, a click elsewhere, a scroll or a resize. */
export default function ContextMenu({ x, y, items, label, onClose }) {
  const ref = useRef(null)
  const [pos, setPos] = useState({ left: x, top: y, ready: false })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const { width, height } = el.getBoundingClientRect()
    const pad = 8
    const left = Math.max(pad, Math.min(x, window.innerWidth - width - pad))
    const top = y + height + pad > window.innerHeight ? Math.max(pad, y - height) : y
    setPos({ left, top, ready: true })
    el.querySelector('button:not([disabled])')?.focus({ preventScroll: true })
  }, [x, y])

  useEffect(() => {
    const away = e => { if (!ref.current?.contains(e.target)) onClose() }
    const close = () => onClose()
    document.addEventListener('pointerdown', away, true)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    return () => {
      document.removeEventListener('pointerdown', away, true)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
    }
  }, [onClose])

  const onKey = e => {
    const list = [...ref.current.querySelectorAll('button:not([disabled])')]
    const at = list.indexOf(document.activeElement)
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); onClose() }
    else if (e.key === 'ArrowDown') { e.preventDefault(); list[(at + 1) % list.length]?.focus() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); list[(at - 1 + list.length) % list.length]?.focus() }
    else if (e.key === 'Home') { e.preventDefault(); list[0]?.focus() }
    else if (e.key === 'End') { e.preventDefault(); list.at(-1)?.focus() }
  }

  return createPortal(<div ref={ref} className="ctx-menu" role="menu" aria-label={label} onKeyDown={onKey}
    onContextMenu={e => e.preventDefault()}
    style={{ left: pos.left, top: pos.top, visibility: pos.ready ? 'visible' : 'hidden' }}>
    {items.filter(Boolean).map((it, i) => it === 'sep'
      ? <div key={i} className="ctx-sep" role="separator" />
      : <button key={i} type="button" role="menuitem" className={'ctx-item' + (it.danger ? ' danger' : '')} disabled={it.disabled}
        onClick={() => { onClose(); it.onClick?.() }}>
        <Icon name={it.icon || 'dot'} />
        <span className="ctx-l">{it.label}{it.sub && <span className="ctx-sub">{it.sub}</span>}</span>
      </button>)}
  </div>, document.body)
}
