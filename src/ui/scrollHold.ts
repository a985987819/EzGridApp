import { useEffect, useLayoutEffect, useRef } from 'react'

/**
 * V9.55：让所有编辑弹层（Modal / Drawer）**不改变页面滚动位置**。
 *
 * 组件库在打开弹层时给 `body` 写 `overflow:hidden`，而本项目是普通文档流
 * （`.app` 只有 `min-height:100%`）——文档高度当场塌成一屏，浏览器把
 * `window.scrollY` 清零，关掉之后人就停在页面顶上，改完一笔还得从头往下划
 * 才能找回刚才那一行。
 *
 * 做法：打开前记下位置，**全部弹层都关掉之后**再补回去。补的时候不能急——
 * 库要在关闭动画 / 副作用里把 `overflow` 清掉，那时才滚得动，所以用 rAF +
 * 少量重试（400ms 内最多 5 次），滚到位就停。
 *
 * **V9.57 锁定期把 body 钉在当前可视位置**：光记位置不够——弹层开着的整个期间
 * 文档就是一屏高、`scrollY` 是 0，遮罩底下看到的是页顶而不是刚才那一行，开/关
 * 一次背景就「跳上去 → 跳回来」；iOS 上 `overflow:hidden` 更是挡不住触摸拖遮罩，
 * 背景会被直接拖走。锁住时给 body 上 `position:fixed; top:-Y`（弹层门户都是
 * fixed 定位、不受宿主影响），背景纹丝不动，触摸拖拽也无处可拖；恢复时等库把
 * `overflow` 清掉（钉子挂着时文档高度恒为一屏，只能看这个信号），**摘钉子和
 * scrollTo 放进同一帧**，背景全程没有一帧是页顶。
 *
 * 嵌套弹层（抽屉里再开弹窗）要传合并后的布尔值：`open` 一直为 true 就不会
 * 在中间那层关闭时抢着摘钉子——body 还锁着，滚也白滚。
 *
 * 用 `useLayoutEffect` 是有意的：库锁 body 是在 `useEffect` 里做的，layout 阶段
 * 一定先跑完——这时 `scrollY` 还是打开前的真值，换成 `useEffect` 就记录到 0 了。
 *
 * V9.114 修（antd 皮肤）：antd 的 ScrollLocker 用的是 `useLayoutEffect`，子组件的
 * layout effect 比本页（父组件）的 layout effect 先跑，而且它写的是 stylesheet
 * 规则（`html body { overflow-y: hidden }`）不是 inline style——本钩子跑到时
 * `window.scrollY` 已经被它清成 0，于是把 0 当锚点、背景被钉在页顶。所以另用
 * 一个 scroll 监听记住「弹层没开时的最后一次滚动位置」：锁定期间（holding）不
 * 覆盖，open 分支读到 scrollY 已是 0 时用这个最后的真值兜底。
 *
 * V9.55 修（重入）：关掉一个弹层后 400ms 内又打开另一个时，别把「还没滚到位的
 * 当前位置」当成新的锚点——那会把人留在半路。回滚没落地（`restoring`）就沿用
 * 上一次记下的位置，等这一轮也关掉再一起补回去。
 */

function pinBody(y: number): void {
  const s = document.body.style
  s.position = 'fixed'
  s.top = `-${y}px`
  s.left = '0'
  s.right = '0'
  s.width = '100%'
}

function unpinBody(): void {
  const s = document.body.style
  s.position = ''
  s.top = ''
  s.left = ''
  s.right = ''
  s.width = ''
}

// V9.117：跨弹层共享的引用计数。抽屉里再开弹窗、快照管理里再开对比/小票时，
// 每层各有自己的 open；若各管各的，内层关闭会抢先摘掉外层的钉子。只有最后一个
// 持有者关闭才真正恢复滚动。
let activeHolds = 0
let sharedY = 0
let sharedRestoring = false

export function useScrollHold(open: boolean): void {
  const lastY = useRef(0)
  const holding = useRef(false)
  const frame = useRef(0)
  const timer = useRef(0)

  // 卸载时清掉还没跑完的回滚与钉子（页面在弹层开着时被切走：库会自己摘 overflow，钉子必须一起摘）
  useEffect(
    () => () => {
      window.cancelAnimationFrame(frame.current)
      window.clearTimeout(timer.current)
      if (holding.current) {
        holding.current = false
        activeHolds = Math.max(0, activeHolds - 1)
      }
      if (activeHolds === 0) {
        sharedRestoring = false
        unpinBody()
      }
    },
    [],
  )

  // V9.114：弹层没开时跟着 scroll 事件记下"最后一次"的滚动位置。antd 的
  // ScrollLocker 在自己的 useLayoutEffect 里就把 scrollY 清成 0（先于本页的
  // useLayoutEffect），靠这个值才能还原打开前的锚点。
  useEffect(() => {
    const read = () => {
      if (!holding.current) lastY.current = window.scrollY
    }
    read()
    window.addEventListener('scroll', read, { passive: true })
    return () => window.removeEventListener('scroll', read)
  }, [])

  useLayoutEffect(() => {
    if (open) {
      if (holding.current) return
      holding.current = true
      if (activeHolds === 0) {
        const locked = document.body.style.overflow === 'hidden'
        // 已被别的弹层锁住（scrollY 已经是 0）或上一轮回滚还没落地时，不要重记
        if (!locked && !sharedRestoring) sharedY = window.scrollY || lastY.current
        // 重入路径（restoring）沿用旧锚点重新钉上；钉子是幂等的
        pinBody(sharedY)
      }
      activeHolds += 1
      return
    }
    if (!holding.current) return
    holding.current = false
    activeHolds = Math.max(0, activeHolds - 1)
    // 还有别的弹层开着，滚动继续由它们钉住
    if (activeHolds > 0) return
    const top = sharedY
    if (top <= 0) {
      unpinBody()
      return
    }
    sharedRestoring = true
    let tries = 0
    const step = () => {
      tries += 1
      // 重入：上一轮还没滚回去就又开了新弹层——钉子保持、这轮回滚让给下一轮
      // （open 分支已经沿旧锚点重新钉上，别在这里把钉子摘了）
      if (activeHolds > 0) {
        sharedRestoring = false
        return
      }
      // 钉子还挂着时文档高度恒为一屏，只能用「库清没清 overflow」判断能不能滚；
      // 摘钉 + 滚回必须同一帧，否则背景闪一下页顶。
      // V9.114：antd 的锁是 stylesheet 规则（computed overflowY），不是 inline style。
      const lockedByLib =
        document.body.style.overflow === 'hidden' ||
        window.getComputedStyle(document.body).overflowY === 'hidden'
      if (lockedByLib && tries < 15) {
        timer.current = window.setTimeout(step, 80)
        return
      }
      unpinBody()
      window.scrollTo(0, top)
      if (Math.abs(window.scrollY - top) <= 2 || tries >= 15) {
        // 落地（或这次滚不动了——通常是被新弹层重新锁住），放过下一轮
        sharedRestoring = false
        return
      }
      timer.current = window.setTimeout(step, 80)
    }
    frame.current = window.requestAnimationFrame(step)
  }, [open])
}
