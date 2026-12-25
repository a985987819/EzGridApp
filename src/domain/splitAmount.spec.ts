import { expect, it } from 'vitest'
import { splitAmount, splitPrice } from './splitAmount'

it('按股数反算整分单价，不舍入无法分摊的金额', () => {
  expect(splitPrice('6248', '800')).toBe('7.81')
  for (const total of ['6248.01', '6248.001', '', '0', '-8']) expect(() => splitPrice(total, '800')).toThrow()
  expect(() => splitPrice('6248', '0')).toThrow()
})
it('买卖拆分均限制可编辑股数', () => {
  for (const side of ['买入', '卖出'] as const) {
    expect(splitAmount('7.41', '700', side, 700)).toEqual({ priceCents: 741, qty: 700 })
    expect(() => splitAmount('7.41', '701', side, 700)).toThrow('700')
  }
})
