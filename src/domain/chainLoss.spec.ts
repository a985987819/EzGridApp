import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseWorkbook } from '../io/parseWorkbook'
import { buildLedger } from './ledger'
import { DEFAULT_STOCKS } from './defaults'
import { buildChainLossRows } from './chainLoss'

const buf = readFileSync(resolve(process.cwd(), 'tests/fixtures/26年网格记录.xlsx'))
const parsed = await parseWorkbook(new Uint8Array(buf))
const ledger = buildLedger(parsed.records, DEFAULT_STOCKS)

describe('回本链浮亏（先卖后买）', () => {
  it('只列先卖后买相关的回本链：5 笔，浮亏按卖出价逐笔', () => {
    const rows = buildChainLossRows(ledger)
    expect(rows.map((r) => r.sourceRow).sort((a, b) => a - b)).toEqual([40, 60, 61, 62, 63])
    // 普通「亏着清仓」的 26 / 30 链不是先卖后买，不列。
    expect(rows.some((r) => r.sourceRow === 26 || r.sourceRow === 30)).toBe(false)

    const r40 = rows.find((r) => r.sourceRow === 40)!
    expect(r40).toMatchObject({
      chainId: 'chain:40', stockName: '三一重工', sellPriceCents: 2078, qty: 300,
      anchorCostCents: 2091, lossCents: -3900, gapCents: 3900, profitCents: 0, covered: 0, done: false, unlinkedQty: 0,
    })
    expect(rows.reduce((a, r) => a + r.lossCents, 0)).toBe(-3900)
  })

  it('一笔卖出即便关联多笔高位也只算一笔（同链只出一行）', () => {
    const rows = buildChainLossRows(ledger)
    // chain:40 的 relatedSellRows 同时含 40（先卖单）与 29（高位成本合成行），仍只算 40 这一笔。
    expect(ledger.repairChains.find((c) => c.id === 'chain:40')!.relatedSellRows).toContain(29)
    expect(rows.filter((r) => r.chainId === 'chain:40')).toHaveLength(1)
  })

  it('待关联高位成本的链也列出，不拿 0 冒充满亏', () => {
    const rows = buildChainLossRows(ledger)
    for (const row of rows.filter((r) => [60, 61, 62, 63].includes(r.sourceRow))) {
      expect(row.unlinkedQty).toBe(500)
      expect(row.lossCents).toBe(0)
    }
  })

  it('空账本为空数组', () => {
    expect(buildChainLossRows({ repairChains: [], sells: [] })).toEqual([])
  })
})
