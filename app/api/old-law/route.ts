import { NextResponse } from "next/server"
import { LawApiClient } from "korean-law-mcp/lib/api-client"
import { fetchLawVersions, lawStateAt } from "korean-law-mcp/lib/law-lineage"
import { debugLogger } from "@/lib/debug-logger"
import { safeErrorResponse } from "@/lib/api-error"
import { fetchWithTimeout } from "@/lib/fetch-with-timeout"

const LAW_SERVICE_BASE = "https://www.law.go.kr/DRF/lawService.do"
const OC = process.env.LAW_OC || ""

export interface LawHistoryEntry {
  mst: string
  efYd: string
  ancNo: string
  ancYd: string
  lawNm: string
  rrCls: string
}

const fmtDot = (ymd: string) => `${ymd.slice(0, 4)}.${ymd.slice(4, 6)}.${ymd.slice(6, 8)}`

/** 버전 본문 JSON. 분리시행 공포본은 target=law&MST 가 마지막 슬라이스를 주므로 시행 슬라이스(eflaw MST+efYd)를 먼저 받는다 */
async function fetchVersionBody(mst: string, efYd: string): Promise<unknown | null> {
  const attempts: Array<Record<string, string>> = [
    { target: "eflaw", MST: mst, efYd },
    { target: "law", MST: mst },
  ]
  for (const extra of attempts) {
    const params = new URLSearchParams({ OC, type: "JSON", ...extra })
    const res = await fetchWithTimeout(`${LAW_SERVICE_BASE}?${params.toString()}`, {
      next: { revalidate: 604800 }, // 7일 캐싱 (연혁법은 변경 없음)
    })
    if (!res.ok) continue
    const text = await res.text()
    try {
      const json = JSON.parse(text)
      if (json?.법령) return json
    } catch {
      debugLogger.warning("구법령 본문 JSON 아님", { target: extra.target, head: text.substring(0, 200) })
    }
  }
  return null
}

/**
 * 기준일(efYd)에 시행 중이던 법령 버전의 본문.
 * 버전은 법령ID 계보(korean-law-mcp law-lineage)로 특정한다 — 이름 일치 연혁(lsHistory)은 제명이 바뀐 법령의
 * 옛 버전을 통째로 놓쳐(예: 소방시설법 시행령 2022.12.1. 전 버전), 기준일이 모든 연혁보다 앞선다며 엉뚱한 버전을 줬다.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const lawName = searchParams.get("lawName") || ""
  const lawId = searchParams.get("lawId") || undefined
  const efYd = searchParams.get("efYd")  // 목표 기준일
  const jo = searchParams.get("jo")      // 조문 코드 (선택)

  if (!OC) {
    debugLogger.error("LAW_OC 환경변수가 설정되지 않았습니다")
    return NextResponse.json({ error: "API 키가 설정되지 않았습니다" }, { status: 500 })
  }

  const ymd = (efYd || "").replace(/\D/g, "")
  if ((!lawName && !lawId) || !/^\d{8}$/.test(ymd)) {
    return NextResponse.json({ error: "lawName(또는 lawId)과 efYd(YYYYMMDD)가 필요합니다" }, { status: 400 })
  }

  try {
    debugLogger.info("구법령 조회 시작", { lawName, lawId, efYd: ymd, jo })

    // 1. 법령ID 계보 → 기준일 시행 버전
    const client = new LawApiClient({ apiKey: OC })
    const { versions, source } = await fetchLawVersions(client, lawName, undefined, lawId)
    if (versions.length === 0) {
      return NextResponse.json({ error: "연혁 정보를 찾을 수 없습니다", lawName, efYd: ymd }, { status: 404 })
    }

    const { version, repeal } = lawStateAt(versions, ymd)
    if (repeal) {
      return NextResponse.json({
        error: `${fmtDot(ymd)} 당시 이미 폐지된 법령입니다 (${fmtDot(repeal.efYd)} ${repeal.rrCls})`,
        lawName, efYd: ymd,
      }, { status: 404 })
    }
    if (!version) {
      const first = versions[versions.length - 1]
      return NextResponse.json({
        error: `${fmtDot(ymd)} 당시 시행 전인 법령입니다 (최초 시행 ${fmtDot(first.efYd)})`,
        lawName, efYd: ymd,
      }, { status: 404 })
    }

    debugLogger.info("기준일 시행 버전", { targetEfYd: ymd, source, mst: version.mst, efYd: version.efYd, lawNm: version.lawNm })

    // 2. 그 버전의 본문
    const lawData = await fetchVersionBody(version.mst, version.efYd)
    if (!lawData) {
      return NextResponse.json({ error: "법령 데이터 파싱에 실패했습니다", lawName, mst: version.mst }, { status: 500 })
    }

    // 3. 조문 추출 (jo가 지정된 경우)
    let targetArticle = null
    if (jo) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const articles = (lawData as any)?.법령?.조문?.조문단위
      if (articles) {
        const articleArray = Array.isArray(articles) ? articles : [articles]

        // 조문키로 매칭 (예: "0011001" = 제11조)
        targetArticle = articleArray.find((a: { 조문키?: string }) => {
          const articleKey = a.조문키 || ''
          // jo가 "001100" 형식인 경우
          return articleKey.startsWith(jo) || articleKey === jo + '1'
        })

        if (!targetArticle) {
          // 조문번호로 매칭 시도
          const joNum = jo.replace(/^0+/, '') // "001100" -> "11"
          targetArticle = articleArray.find((a: { 조문번호?: string }) => {
            const num = String(a.조문번호 || '').replace(/^0+/, '')
            return num === joNum || num === String(parseInt(joNum.substring(0, 2), 10))
          })
        }
      }

      debugLogger.info("조문 검색 결과", {
        jo,
        found: !!targetArticle,
        articleKey: targetArticle?.조문키,
      })
    }

    const toEntry = (v: typeof version): LawHistoryEntry => ({
      mst: v.mst, efYd: v.efYd, ancNo: v.ancNo, ancYd: v.ancYd, lawNm: v.lawNm, rrCls: v.rrCls,
    })

    return NextResponse.json({
      lawName,
      requestedEfYd: ymd,
      historyInfo: toEntry(version),
      lawData,
      targetArticle,
      allHistories: versions.slice(0, 10).map(toEntry), // 최근 10개 연혁만
    })
  } catch (error) {
    debugLogger.error("구법령 조회 실패", { lawName, efYd: ymd, error: String(error) })
    return safeErrorResponse(error, "구법령 조회에 실패했습니다")
  }
}
