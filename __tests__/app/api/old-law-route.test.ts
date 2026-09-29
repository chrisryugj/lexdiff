/**
 * app/api/old-law/route.ts — 기준일 시행 버전 선택 회귀 테스트.
 *
 * 배경: 이름 일치 연혁(lsHistory)은 제명이 바뀐 법령의 옛 버전을 놓쳤고, 기준일이 모든 연혁보다 앞서면
 * "가장 오래된 버전"을 연혁 법령이라며 돌려줬다(소방시설법 시행령 2015년 기준 → 2022년 버전).
 * 이제 법령ID 계보(korean-law-mcp law-lineage)로 버전을 특정하고, 시행 전·폐지는 404 로 사유를 밝힌다.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'

const { fetchMock, fetchLawVersionsMock } = vi.hoisted(() => {
  process.env.LAW_OC = 'test-oc'
  return { fetchMock: vi.fn(), fetchLawVersionsMock: vi.fn() }
})

vi.mock('@/lib/fetch-with-timeout', () => ({ fetchWithTimeout: fetchMock }))
vi.mock('korean-law-mcp/lib/api-client', () => ({ LawApiClient: class {} }))
vi.mock('korean-law-mcp/lib/law-lineage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('korean-law-mcp/lib/law-lineage')>()
  return { ...actual, fetchLawVersions: fetchLawVersionsMock }
})

import { GET } from '@/app/api/old-law/route'

const v = (efYd: string, mst: string, lawNm: string, rrCls = '일부개정') =>
  ({ efYd, mst, lawNm, rrCls, ancNo: `n${mst}`, ancYd: efYd })

const CURRENT = '소방시설 설치 및 관리에 관한 법률 시행령'
const OLD = '소방시설 설치ㆍ유지 및 안전관리에 관한 법률 시행령'
const VERSIONS = [
  v('20221201', '247000', CURRENT, '전부개정'),
  v('20150407', '166678', OLD),
  v('20150108', '166678', OLD),
  v('20040530', '100000', OLD, '제정'),
]

const req = (qs: string) => new Request(`http://localhost/api/old-law?${qs}`)

beforeEach(() => {
  fetchMock.mockReset()
  fetchLawVersionsMock.mockReset()
  fetchLawVersionsMock.mockResolvedValue({ versions: VERSIONS, totalCount: 4, fetchedPages: 1, source: 'lineage', lawId: '009694' })
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ 법령: { 조문: { 조문단위: [] } } }), { status: 200 }))
})

describe('old-law route — 기준일 시행 버전', () => {
  it('기준일에 시행 중이던 옛 이름 시절 슬라이스를 고르고 eflaw MST+efYd 로 본문을 받는다', async () => {
    const res = await GET(req(`lawName=${encodeURIComponent(CURRENT)}&lawId=009694&efYd=20150601`))
    const data = await res.json()

    expect(res.status).toBe(200)
    expect(data.historyInfo).toMatchObject({ mst: '166678', efYd: '20150407', lawNm: OLD })
    expect(fetchLawVersionsMock).toHaveBeenCalledWith(expect.anything(), CURRENT, undefined, '009694')
    const url = String(fetchMock.mock.calls[0][0])
    expect(url).toContain('target=eflaw')
    expect(url).toContain('MST=166678')
    expect(url).toContain('efYd=20150407')
  })

  it('기준일이 최초 시행보다 앞서면 가장 오래된 버전을 주지 않고 404 로 사유를 밝힌다', async () => {
    const res = await GET(req(`lawName=${encodeURIComponent(CURRENT)}&efYd=19900101`))
    const data = await res.json()

    expect(res.status).toBe(404)
    expect(data.error).toContain('시행 전')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('기준일 당시 이미 폐지된 법령이면 404', async () => {
    fetchLawVersionsMock.mockResolvedValue({
      versions: [v('20040530', '1', '소방법', '타법폐지'), v('19990101', '2', '소방법')],
      totalCount: 2, fetchedPages: 1, source: 'lineage',
    })
    const res = await GET(req(`lawName=${encodeURIComponent('소방법')}&efYd=20100101`))

    expect(res.status).toBe(404)
    expect((await res.json()).error).toContain('폐지')
  })

  it('efYd 형식이 틀리면 400', async () => {
    const res = await GET(req(`lawName=${encodeURIComponent(CURRENT)}&efYd=2015`))
    expect(res.status).toBe(400)
  })
})
