import { useInsertionEffect } from 'react'

let holds = 0
let releaseFrame = 0
let heldY = 0
let heldPage = ''

const pagePath = () => window.location.hash.split('?')[0]

function restorePosition(): void {
  if (pagePath() === heldPage && Math.abs(window.scrollY - heldY) > 1) {
    window.scrollTo({ top: heldY, behavior: 'instant' })
  }
}

/** Lock document scrolling at its current position, without moving or clipping the page. */
export function useScrollHold(open: boolean): void {
  // Apply before either UI library can run its own layout effects.
  useInsertionEffect(() => {
    if (!open) return
    const root = document.documentElement
    if (holds++ === 0) {
      if (!releaseFrame || heldPage !== pagePath()) {
        heldY = window.scrollY
        heldPage = pagePath()
      }
      cancelAnimationFrame(releaseFrame)
      releaseFrame = 0
      root.dataset.pageScrollHeld = ''
      window.addEventListener('scroll', restorePosition, { passive: true })
    }

    return () => {
      if (--holds > 0) return
      window.removeEventListener('scroll', restorePosition)
      // Restore focus effects from the closing portal before unfreezing the document.
      releaseFrame = requestAnimationFrame(() => {
        releaseFrame = 0
        delete root.dataset.pageScrollHeld
        restorePosition()
      })
    }
  }, [open])
}
