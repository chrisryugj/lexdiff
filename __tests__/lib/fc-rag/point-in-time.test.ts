/**
 * 기준일(시점) 질의 — 건축허가·착공·사용승인 당시 법령으로 답해야 하는 질의가
 * 현행 사전검색·fast-path·chain 도구로 새어 현행 기준 답이 나오던 문제의 회귀 가드.
 */
import { describe, test, expect, vi } from 'vitest'

vi.mock('@/lib/fc-rag/tool-adapter', () => ({ executeTool: vi.fn() }))

import { extractReferenceDates, hasReferenceDate } from '@/lib/fc-rag/reference-date'
import { selectToolsForQuery } from '@/lib/fc-rag/tool-tiers'
import { buildDynamicHeader, buildReferenceDateBlock } from '@/lib/fc-rag/prompts'
import { detectFastPath } from '@/lib/fc-rag/fast-path'
import { correctToolArgs } from '@/lib/fc-rag/result-utils'
import { evaluateResponseQuality } from '@/lib/fc-rag/quality-evaluator'

// 2026-09-29 12:00 KST
const NOW = Date.UTC(2026, 8, 29, 3, 0, 0)
const dates = (q: string) => extractReferenceDates(q, NOW).map(d => `${d.iso}/${d.precision}/${d.event ?? ''}`)

describe('extractReferenceDates', () => {
  test('월 단위 + 건축허가', () => {
    expect(dates('2015년 6월 건축허가 받은 판매시설 3층 건물 스프링클러 설치 대상인지')).toEqual(['2015-06-01/month/건축허가'])
  })

  test('연 단위 + 사용승인', () => {
    expect(dates('2012년 사용승인 아파트 당시 소방시설 설치기준 별표')).toEqual(['2012-01-01/year/사용승인'])
  })

  test('일 단위 + 기준 (법령명·별표 번호가 앞에 있어도)', () => {
    expect(dates('소방시설 설치 및 관리에 관한 법률 시행령 별표4 2015년 6월 1일 기준')).toEqual(['2015-06-01/day/기준'])
  })

  test('숫자 표기·조사가 끼어도 잡는다', () => {
    expect(dates('2010.3.15 착공한 공장 옥내소화전')).toEqual(['2010-03-15/day/착공'])
    expect(dates('2015. 6. 1. 착공 건물')).toEqual(['2015-06-01/day/착공'])
    expect(dates('1998년에 지어진 건물 비상조명등')).toEqual(['1998-01-01/year/지어'])
    expect(dates('2016 기준 스프링클러 헤드')).toEqual(['2016-01-01/year/기준'])
  })

  test('개정·판례 연도, 고시 번호, 신호어 없는 연도, 미래 날짜는 기준일이 아니다', () => {
    expect(dates('2023년 개정된 근로기준법 내용')).toEqual([])
    expect(dates('2020년 대법원 판례 알려줘')).toEqual([])
    expect(dates('국민안전처 고시 제2015-23호')).toEqual([])
    expect(dates('2025년 최저임금 얼마')).toEqual([])
    expect(dates('2030년 착공 예정 건물')).toEqual([])
    expect(dates('2026년 기준 스프링클러 설치 대상')).toEqual([]) // 올해 연도만 = 현행
    expect(dates('건축법 제11조')).toEqual([])
  })

  test("'당시'가 있으면 신호어 없는 연도도 기준일", () => {
    expect(dates('2014년 무렵 우리 건물 당시 옥내소화전 기준')).toEqual(['2014-01-01/year/'])
  })
})

describe('도구 선택 (Gemini)', () => {
  test('기준일 질의 → 시점 도구 포함, 현행 chain 도구 제외', () => {
    const tools = selectToolsForQuery('2015년 6월 건축허가 받은 판매시설 3층 건물 스프링클러 설치 대상인지')
    for (const t of ['applicable_law', 'get_annexes', 'search_admin_rule', 'get_admin_rule', 'search_historical_law']) {
      expect(tools).toContain(t)
    }
    expect(tools.filter(t => t.startsWith('chain_'))).toEqual([])
  })

  test('기준일 없는 질의는 종전대로 (시점 도구 미추가)', () => {
    const tools = selectToolsForQuery('판매시설 스프링클러 설치 대상')
    expect(tools).not.toContain('applicable_law')
    expect(tools.some(t => t.startsWith('chain_'))).toBe(true)
  })
})

describe('프롬프트 기준일 블록', () => {
  const q = '2015년 6월 건축허가 받은 판매시설 3층 건물 스프링클러 설치 대상인지'

  test('Gemini: lexdiff 도구 이름 + 기준일 값 + 적용 버전 명시 규칙', () => {
    const header = buildDynamicHeader('moderate', 'application', q, { universalFormat: true })
    expect(header).toContain('📅 기준일')
    expect(header).toContain('applicable_law(lawName, date="2015-06-01", jo)')
    expect(header).toContain('get_annexes(lawName, date="2015-06-01")')
    expect(header).toContain('적용 버전')
    // 현행 chain 을 권하는 도메인 힌트는 빠진다
    expect(header).not.toContain('질의 도메인 힌트')
  })

  test('relay(autonomous): MCP 노출 도구 이름으로 안내', () => {
    const header = buildDynamicHeader('moderate', 'application', q, { universalFormat: true, autonomousTools: true })
    expect(header).toContain('legal_analysis(mode="applicable_law"')
    expect(header).toContain('execute_tool(tool_name="get_admin_rule"')
    expect(header).not.toContain('applicable_law(lawName')
  })

  test('기준일 없으면 블록 없음', () => {
    expect(buildReferenceDateBlock([], false)).toBe('')
    expect(buildDynamicHeader('simple', 'definition', '스프링클러 설치 대상', { universalFormat: true })).not.toContain('📅')
  })
})

describe('fast-path', () => {
  test('기준일 붙은 별표 질의는 현행 별표 직결을 하지 않는다', () => {
    expect(detectFastPath('소방시설 설치 및 관리에 관한 법률 시행령 별표4').type).toBe('annex_resolve')
    expect(detectFastPath('소방시설 설치 및 관리에 관한 법률 시행령 별표4 2015년 6월 1일 기준').type).toBe('none')
  })
})

describe('correctToolArgs — 연혁 MST 보존', () => {
  const entries = [{ name: '소방시설 설치 및 관리에 관한 법률 시행령', mst: '287375' }]
  const query = '소방시설 설치 및 관리에 관한 법률 시행령 제15조 2015년 기준'

  test('efYd 가 붙은 호출의 과거 MST 는 현행 MST 로 바꾸지 않는다', async () => {
    const calls = [{ name: 'get_law_text', args: { mst: '166678', efYd: '20150407', jo: '제15조' } as Record<string, unknown> }]
    await correctToolArgs(calls, entries, query)
    expect(calls[0].args.mst).toBe('166678')
  })

  test('efYd 없는 미지의 MST 는 종전대로 현행 MST 로 교정', async () => {
    const calls = [{ name: 'get_law_text', args: { mst: '999999', jo: '제15조' } as Record<string, unknown> }]
    await correctToolArgs(calls, entries, query)
    expect(calls[0].args.mst).toBe('287375')
  })
})

test('품질 평가: 기준일 도구(applicable_law) 결과를 근거로 한 인용은 "도구 미호출"로 강등하지 않는다', () => {
  const toolResult = { name: 'applicable_law', isError: false, result: '═══ 행위시법 판단: 소방시설 설치 및 관리에 관한 법률 시행령 @ 2015.06.01 ═══\n' + '조문 본문 '.repeat(30) }
  const answer = '## 결론\n기준일 2015-06-01 적용 버전 「소방시설 설치ㆍ유지 및 안전관리에 관한 법률 시행령」 제15조 (시행 2015-04-07)\n## 근거 법령\n「소방시설 설치ㆍ유지 및 안전관리에 관한 법률 시행령」 제15조'
  const q = evaluateResponseQuality([toolResult], answer)
  expect(q.warnings.join(' ')).not.toContain('도구 미호출')
  expect(q.level).not.toBe('fail')
})

test('hasReferenceDate', () => {
  expect(hasReferenceDate('2012년 사용승인 아파트')).toBe(true)
  expect(hasReferenceDate('아파트 스프링클러')).toBe(false)
})
