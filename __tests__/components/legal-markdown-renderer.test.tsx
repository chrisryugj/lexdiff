/**
 * LegalMarkdownRenderer — 별표 병합표·첨자 렌더 회귀 테스트
 */

import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { LegalMarkdownRenderer } from '@/components/legal-markdown-renderer'

describe('LegalMarkdownRenderer 별표 HTML 표', () => {
  it('병합 칸의 colspan·rowspan 을 유지한다', () => {
    const md = [
      '<table>',
      '<tr><td colspan="5" rowspan="2">구분</td><td colspan="12">연료의 황함유량(%)</td></tr>',
      '<tr><td colspan="5">0.5% 이하</td><td colspan="4">1.0% 이하</td><td colspan="3">1.0% 초과</td></tr>',
      '</table>',
    ].join('\n')
    const { container } = render(<LegalMarkdownRenderer content={md} disabledLink />)
    const first = container.querySelector('td')
    expect(first?.getAttribute('colspan')).toBe('5')
    expect(first?.getAttribute('rowspan')).toBe('2')
    expect(container.querySelectorAll('td')[1]?.getAttribute('colspan')).toBe('12')
  })

  it('위·아래첨자를 지우지 않는다', () => {
    const { container } = render(<LegalMarkdownRenderer content={'면적 m<sup>2</sup>, H<sub>2</sub>O'} disabledLink />)
    expect(container.querySelector('sup')?.textContent).toBe('2')
    expect(container.querySelector('sub')?.textContent).toBe('2')
  })
})

describe('LegalMarkdownRenderer 수식 (별표 전용)', () => {
  it('math 켜면 $\\frac$ 를 KaTeX 로, 끄면 글 그대로', () => {
    const src = '가. 복리 계산방법: A=P×r× $\\frac{(1+r)^{n}}{(1+r)^{n}-1}$'
    const on = render(<LegalMarkdownRenderer content={src} disabledLink math />).container
    expect(on.querySelector('.katex')).not.toBeNull()
    const off = render(<LegalMarkdownRenderer content={src} disabledLink />).container
    expect(off.querySelector('.katex')).toBeNull()
  })
})
