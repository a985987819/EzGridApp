import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { deriveSecid, marketCloseWindow } from '../domain/prevClose'
import { autoCloseSessionPatch, hasManualCloseForWindow, quoteInputKey, sanitizeAutoCloseSession } from '../domain/quoteSession'
import { activeStocks } from '../domain/stocks'
import type { StockConfig } from '../domain/types'
import type { OrdersSession } from '../store/useApp'
import { fetchPreviousClose, MissingStockCodeError } from './stockQuote'

type PatchSession = (patch: Partial<OrdersSession> | ((session: OrdersSession) => Partial<OrdersSession>)) => void
export type PreviousCloseStatus = 'idle' | 'loading' | 'success' | 'error'
export interface PreviousCloseCoordinator {
  byStock: Record<string, PreviousCloseStatus>
  refresh: (stockName: string) => void
  cancel: (stockName: string) => void
}
type CloseWindow = ReturnType<typeof marketCloseWindow>
interface Job { stock: StockConfig; key: string; force: boolean }
interface Attempt extends Job { controller: AbortController; superseded: boolean }
interface Retry { at: number; count: number }
const RETRY_DELAYS = [5_000, 15_000, 30_000, 60_000, 60_000, 60_000]
const identity = (stock: StockConfig, window: CloseWindow) => JSON.stringify([stock.name, stock.code ?? '', window.day, window.phase])
const windowIdentity = (window: CloseWindow) => `${window.day}|${window.phase}`

/** 全应用只有此协调器自动获取：先当前股、再其余启用股，最多同时等待两只。 */
export function useAutoPreviousClose(ready: boolean, stocks: StockConfig[], session: OrdersSession, patch: PatchSession): PreviousCloseCoordinator {
  const latest = useRef({ ready, stocks, session, patch })
  latest.current = { ready, stocks, session, patch }
  const runtime = useRef({
    mounted: false, windowKey: '', active: new Map<string, Attempt>(), queued: new Map<string, Job>(),
    done: new Map<string, string>(), retry: new Map<string, Retry>(),
  })
  const [byStock, setByStock] = useState<Record<string, PreviousCloseStatus>>({})
  const pumpRef = useRef<() => void>(() => {})
  const cycleRef = useRef<(revisit?: boolean) => void>(() => {})
  const setStatus = useCallback((name: string, status: PreviousCloseStatus) => {
    if (!runtime.current.mounted) return
    setByStock(previous => previous[name] === status ? previous : { ...previous, [name]: status })
  }, [])

  const pump = useCallback(() => {
    const state = runtime.current
    if (!state.mounted || !latest.current.ready) return
    while (state.active.size < 2) {
      const queued = [...state.queued.entries()].find(([name]) => !state.active.has(name))
      if (!queued) break
      const [name, job] = queued
      state.queued.delete(name)
      const window = marketCloseWindow(new Date())
      const currentStock = latest.current.stocks.find(stock => stock.name === name && stock.enabled !== false)
      if (!currentStock || identity(currentStock, window) !== job.key) continue
      const configured = deriveSecid(currentStock.code)
      const configuredSecids = configured ? { [name]: configured } : {}
      const clean = sanitizeAutoCloseSession(latest.current.session, window, configuredSecids)
      if (!job.force && hasManualCloseForWindow(clean, name, window)) {
        setStatus(name, 'idle')
        continue
      }
      const startedWith = quoteInputKey(clean, name)
      const attempt: Attempt = { ...job, controller: new AbortController(), superseded: false }
      state.active.set(name, attempt)
      setStatus(name, 'loading')
      void (async () => {
        const retry = (status: 'success' | 'error') => {
          const count = (state.retry.get(name)?.count ?? 0) + 1
          const delay = RETRY_DELAYS[count - 1]
          state.retry.set(name, { count, at: delay === undefined ? Infinity : Date.now() + delay })
          setStatus(name, status)
        }
        try {
          const quote = await fetchPreviousClose(currentStock, new Date(), { force: job.force, signal: attempt.controller.signal })
          const nowWindow = marketCloseWindow(new Date())
          if (!state.mounted || attempt.superseded || attempt.controller.signal.aborted || state.active.get(name) !== attempt
            || identity(currentStock, nowWindow) !== job.key) return
          const stillConfigured = latest.current.stocks.find(stock => stock.name === name && stock.enabled !== false)
          if (!stillConfigured || identity(stillConfigured, nowWindow) !== job.key) return
          if (!quote || quote.fetchedOn !== nowWindow.day || quote.phase !== nowWindow.phase || quote.closeCents <= 1) {
            retry('error')
            return
          }
          const normalized = sanitizeAutoCloseSession(latest.current.session, nowWindow, configuredSecids)
          if (!autoCloseSessionPatch(normalized, name, quote, startedWith, job.force)) {
            state.retry.delete(name)
            setStatus(name, 'idle')
            return
          }
          latest.current.patch(current => autoCloseSessionPatch(sanitizeAutoCloseSession(current, nowWindow, configuredSecids), name, quote, startedWith, job.force) ?? {})
          // 已拿到最近有效收盘，盘后继续核对当天收盘是否发布。
          if (quote.provisional) retry('success')
          else {
            state.done.set(name, job.key)
            state.retry.delete(name)
            setStatus(name, 'success')
          }
        } catch (error) {
          if (!state.mounted || attempt.superseded || attempt.controller.signal.aborted || state.active.get(name) !== attempt) return
          // 缺代码是配置问题，重试没有意义；补齐代码后 key 变化会自动重新排队。
          if (error instanceof MissingStockCodeError) {
            state.retry.delete(name)
            state.done.set(name, job.key)
            setStatus(name, 'error')
            return
          }
          retry('error')
        } finally {
          if (state.active.get(name) === attempt) state.active.delete(name)
          pumpRef.current()
        }
      })()
    }
  }, [setStatus])
  pumpRef.current = pump

  const cancel = useCallback((name: string) => {
    const state = runtime.current
    state.queued.delete(name)
    state.done.delete(name)
    state.retry.delete(name)
    const active = state.active.get(name)
    if (active) { active.superseded = true; active.controller.abort() }
    setStatus(name, 'idle')
  }, [setStatus])

  const refresh = useCallback((name: string) => {
    const stock = latest.current.stocks.find(candidate => candidate.name === name && candidate.enabled !== false)
    if (!stock || !latest.current.ready) return
    const state = runtime.current
    const active = state.active.get(name)
    // 当前等待结束后再执行强制获取，避免同一股票同时占两个队列名额。
    if (active) active.superseded = true
    state.retry.delete(name)
    state.done.delete(name)
    state.queued = new Map([[name, { stock, key: identity(stock, marketCloseWindow(new Date())), force: true }], ...[...state.queued].filter(([key]) => key !== name)])
    setStatus(name, 'loading')
    pumpRef.current()
  }, [setStatus])

  const synchronize = useCallback((revisit = false) => {
    const state = runtime.current
    const current = latest.current
    if (!state.mounted || !current.ready) return
    const window = marketCloseWindow(new Date())
    const windowKey = windowIdentity(window)
    const phaseChanged = state.windowKey !== windowKey
    if (phaseChanged) { state.windowKey = windowKey; state.done.clear(); state.retry.clear() }
    const enabled = activeStocks(current.stocks)
    const selected = enabled.find(stock => stock.name === current.session.stockName) ?? enabled[0]
    enabled.sort((a, b) => Number(b === selected) - Number(a === selected))
    const secids = Object.fromEntries(enabled.flatMap(stock => {
      const secid = deriveSecid(stock.code)
      return secid ? [[stock.name, secid]] : []
    }))
    const clean = sanitizeAutoCloseSession(current.session, window, secids)
    if (clean !== current.session) current.patch(session => sanitizeAutoCloseSession(session, window, secids))
    for (const [name, active] of state.active) {
      const stock = enabled.find(candidate => candidate.name === name)
      if (!stock || identity(stock, window) !== active.key || (!active.force && hasManualCloseForWindow(clean, name, window))) {
        active.superseded = true
        active.controller.abort()
        setStatus(name, 'idle')
      }
    }
    for (const [name, job] of state.queued) {
      const stock = enabled.find(candidate => candidate.name === name)
      if (!stock || identity(stock, window) !== job.key) {
        state.queued.delete(name)
        setStatus(name, 'idle')
      }
    }
    for (const stock of enabled) {
      const name = stock.name
      const key = identity(stock, window)
      if (hasManualCloseForWindow(clean, name, window)) continue
      if (state.done.get(name) === key || state.active.has(name) || state.queued.has(name)) continue
      const retry = state.retry.get(name)
      if (retry && !revisit && retry.at > Date.now()) continue
      if (revisit && retry) state.retry.delete(name)
      state.queued.set(name, { stock, key, force: false })
    }
    pumpRef.current()
  }, [setStatus])
  cycleRef.current = synchronize
  const stockIdentity = stocks.map(stock => [stock.name, stock.code ?? '', stock.enabled !== false].join(':')).join('|')

  useEffect(() => {
    const state = runtime.current
    state.mounted = true
    const revisit = () => cycleRef.current(true)
    const visible = () => { if (document.visibilityState === 'visible') revisit() }
    cycleRef.current()
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') cycleRef.current() }, 5_000)
    window.addEventListener('focus', revisit)
    window.addEventListener('online', revisit)
    document.addEventListener('visibilitychange', visible)
    return () => {
      state.mounted = false
      window.clearInterval(timer)
      window.removeEventListener('focus', revisit)
      window.removeEventListener('online', revisit)
      document.removeEventListener('visibilitychange', visible)
      state.queued.clear()
      for (const active of state.active.values()) { active.superseded = true; active.controller.abort() }
      state.active.clear()
    }
  }, [])
  useEffect(() => { synchronize() }, [ready, stockIdentity, session.stockName, synchronize])

  return useMemo(() => ({ byStock, refresh, cancel }), [byStock, refresh, cancel])
}
