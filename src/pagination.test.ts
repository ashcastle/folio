import { describe, expect, it } from 'vitest'
import { safeLineCut } from './pagination'

describe('page line boundaries', () => {
  it('keeps a boundary in whitespace, and never cuts a glyph line', () => {
    const lines = [{ top: 0, bottom: 16 }, { top: 20, bottom: 36 }, { top: 40, bottom: 56 }]
    expect(safeLineCut(lines, 39, 0)).toBe(39)
    expect(safeLineCut(lines, 50, 0)).toBe(40)
    expect(safeLineCut(lines, 56, 0)).toBe(56)
  })
  it('includes a tall inline mark intersecting the preceding line', () => {
    expect(safeLineCut([{top:10,bottom:30},{top:24,bottom:42}],35,0)).toBe(10)
  })
  it('bounds oversize atoms rather than retreating before the body start', () => {
    expect(safeLineCut([{top:0,bottom:1400}],900,0)).toBe(900)
    expect(safeLineCut([],900,0)).toBe(900)
  })
})
