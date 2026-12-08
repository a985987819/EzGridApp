import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { notificationOpen } from 'animal-island-ui'
import { deriveSecid, marketCloseWindow } from '../domain/prevClose'
import { autoCloseSessionPatch, hasManualCloseForWindow, quoteInputKey, sanitizeAutoCloseSession } from '../domain/quoteSession'
import { activeStocks } from '../domain/stocks'
import type { StockConfig } from '../domain/types'
import type { OrdersSession } from '../store/useApp'
import { fetchPreviousClose, MissingStockCodeError } from './stockQuote'

type PatchSession = (patch: Partial<OrdersSession> | ((session: OrdersSession) => Partial<OrdersSession>)) => void
export interface PreviousCloseStatus { loading: boolean; hint: string }
export interface PreviousCloseCoordinator {
  byStock: Record<string, PreviousCloseStatus>
  refresh: (stockName: string) => void
  cancel: (stockName: string) => void
}
type CloseWindow = ReturnType<typeof marketCloseWindow>
interface Job { stock: StockConfig; key: string; force: boolean; notify: boolean }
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
    setByStock(previous => previous[name]?.loading === status.loading && previous[name]?.hint === status.hint
      ? previous : { ...previous, [name]: status })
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
        setStatus(name, { loading: false, hint: '当前阶段采用手工昨收；下次交易阶段会自动更新，也可主动获取。' })
        continue
      }
      const startedWith = quoteInputKey(clean, name)
      const attempt: Attempt = { ...job, controller: new AbortController(), superseded: false }
      state.active.set(name, attempt)
      setStatus(name, { loading: true, hint: '正在获取真实收盘价…' })
      void (async () => {
        const retry = (hint: string) => {
          const count = (state.retry.get(name)?.count ?? 0) + 1
          const delay = RETRY_DELAYS[count - 1]
          state.retry.set(name, { count, at: delay === undefined ? Infinity : Date.now() + delay })
          setStatus(name, { loading: false, hint: hint + (delay === undefined ? '，恢复前台或点击获取可重试。' : '，稍后自动重试。') })
        }
        try {
          const quote = await fetchPreviousClose(currentStock, new Date(), { force: job.force, signal: attempt.controller.signal })
          const nowWindow = marketCloseWindow(new Date())
          if (!state.mounted || attempt.superseded || attempt.controller.signal.aborted || state.active.get(name) !== attempt
            || identity(currentStock, nowWindow) !== job.key) return
          const stillConfigured = latest.current.stocks.find(stock => stock.name === name && stock.enabled !== false)
          if (!stillConfigured || identity(stillConfigured, nowWindow) !== job.key) return
          if (!quote || quote.fetchedOn !== nowWindow.day || quote.phase !== nowWindow.phase || quote.closeCents <= 1) {
            retry('未取到有效收盘价，可核对股票代码后重试或手工填写')
            return
          }
          const normalized = sanitizeAutoCloseSession(latest.current.session, nowWindow, configuredSecids)
          if (!autoCloseSessionPatch(normalized, name, quote, startedWith, job.force)) {
            state.retry.delete(name)
            setStatus(name, { loading: false, hint: '获取期间昨收已被手工修改，保留当前输入。' })
            return
          }
          latest.current.patch(current => autoCloseSessionPatch(sanitizeAutoCloseSession(current, nowWindow, configuredSecids), name, quote, startedWith, job.force) ?? {})
          const source = quote.source === 'tencent' ? '腾讯' : '东方财富'
          const description = `${quote.date} 收 ${(quote.closeCents / 100).toFixed(2)} · ${source}`
          if (quote.provisional) retry(`已采用最近已完成收盘（${description}），若有当日收盘将确认后更新`)
          else {
            state.done.set(name, job.key)
            state.retry.delete(name)
            setStatus(name, { loading: false, hint: `已自动确认（${description} · ${quote.fetchedOn} 获取）` })
          }
          if (job.notify && !quote.provisional) notificationOpen({ message: '已更新昨收', description, type: 'success' })
        } catch (error) {
          if (!state.mounted || attempt.superseded || attempt.controller.signal.aborted || state.active.get(name) !== attempt) return
          // 缺代码是配置问题，重试没有意义；补齐代码后 key 变化会自动重新排队。
          if (error instanceof MissingStockCodeError) {
            state.retry.delete(name)
            state.done.set(name, job.key)
            setStatus(name, { loading: false, hint: '未找到 6 位股票代码：请在「管理 → 股票」补充代码，或手工填写昨收。' })
            return
          }
          retry('自动获取失败，可手工填写或重试' + (error instanceof Error ? `（${error.message}）` : ''))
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
    setStatus(name, { loading: false, hint: '' })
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
    state.queued = new Map([[name, { stock, key: identity(stock, marketCloseWindow(new Date())), force: true, notify: true }], ...[...state.queued].filter(([key]) => key !== name)])
    pumpRef.current()
  }, [])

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
        setStatus(name, { loading: false, hint: !stock ? '股票已停用，停止自动获取。' : '股票代码或取价阶段已变化，将重新获取。' })
      }
    }
    for (const [name, job] of state.queued) {
      const stock = enabled.find(candidate => candidate.name === name)
      if (!stock || identity(stock, window) !== job.key) {
        state.queued.delete(name)
        setStatus(name, { loading: false, hint: !stock ? '股票已停用，停止自动获取。' : '股票代码或取价阶段已变化，将重新获取。' })
      }
    }
    for (const stock of enabled) {
      const name = stock.name
      const key = identity(stock, window)
      if (hasManualCloseForWindow(clean, name, window)) {
        if (!state.active.get(name)?.force) setStatus(name, { loading: false, hint: '当前阶段采用手工昨收；下次交易阶段会自动更新，也可主动获取。' })
        continue
      }
      if (state.done.get(name) === key || state.active.has(name) || state.queued.has(name)) continue
      const retry = state.retry.get(name)
      if (retry && !revisit && retry.at > Date.now()) continue
      if (revisit && retry) state.retry.delete(name)
      state.queued.set(name, { stock, key, force: false, notify: false })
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
