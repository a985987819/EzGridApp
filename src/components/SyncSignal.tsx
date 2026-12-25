import { useEffect, useRef, useSyncExternalStore } from 'react'
import { pauseForReview, startAutomatic, subscribeStatus, syncStatus } from '../store/sync/automatic'
import { useApp } from '../store/useApp'
import { navigateManage } from '../ui/nav'
import { useAutoUpdateHold } from '../ui/appUpdateSafety'

const inForm = () => 'pageScrollHeld' in document.documentElement.dataset ||
  !!document.activeElement?.matches('input, select, textarea, [contenteditable=true]')

export default function SyncSignal({ inSettings }: { inSettings: boolean }) {
  const { preview } = useApp()
  const editing = useRef(false)
  editing.current = !!preview
  const status = useSyncExternalStore(subscribeStatus,syncStatus)
  useAutoUpdateHold(status.phase === 'syncing')
  useEffect(()=>startAutomatic(()=>editing.current || inForm()),[])
  useEffect(()=>preview ? pauseForReview() : undefined,[preview])
  useEffect(()=>{
    let release: (()=>void) | undefined
    function refresh() {
      if (inForm()) release ??= pauseForReview()
      else { release?.(); release=undefined }
    }
    const observer = new MutationObserver(refresh)
    observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-page-scroll-held']})
    document.addEventListener('focusin',refresh)
    document.addEventListener('focusout',refresh)
    refresh()
    return ()=>{
      observer.disconnect()
      document.removeEventListener('focusin',refresh)
      document.removeEventListener('focusout',refresh)
      release?.()
    }
  },[])
  if (inSettings || !['offline','error','review'].includes(status.phase)) return null
  return <button className="sync-notice sync-signal" type="button" onClick={()=>navigateManage({section:'sync'})}>
    {status.message} · 查看同步
  </button>
}
