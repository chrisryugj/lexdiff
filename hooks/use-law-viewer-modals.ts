import { useState, useCallback, useRef, useEffect } from 'react'
import type { LawMeta, LawArticle } from '@/lib/law-types'
import { formatJO } from '@/lib/law-parser'
import { debugLogger } from '@/lib/debug-logger'
import { LAW_GO_KR } from '@/lib/law-constants'
import { escapeHtml } from '@/lib/law-data-utils'
import {
  fetchOrdinanceArticle,
  fetchOldLawArticle,
  fetchCurrentLawArticle,
  searchLawByName,
  fetchAdminRuleByName,
  extractJoCode,
  type ModalResult,
} from './law-viewer-modal-fetchers'

interface PrecedentMeta {
  court?: string
  caseNumber?: string
  date?: string
  judgmentType?: string
}

interface ModalState {
  open: boolean
  title?: string
  html?: string
  forceWhiteTheme?: boolean
  lawName?: string
  articleNumber?: string
  loading?: boolean
  precedentMeta?: PrecedentMeta
}

interface ModalHistoryItem {
  title: string
  html?: string
  forceWhiteTheme?: boolean
  lawName?: string
  articleNumber?: string
  precedentMeta?: PrecedentMeta
}

/** 별표 모달 상태 */
interface AnnexModalState {
  open: boolean
  annexNumber: string
  lawName: string
  lawId?: string
}

export function useLawViewerModals(meta: LawMeta, activeArticle: LawArticle | undefined) {
  // Modal state
  const [refModal, setRefModal] = useState<ModalState>({ open: false })
  const [refModalHistory, setRefModalHistory] = useState<ModalHistoryItem[]>([])
  const [lastExternalRef, setLastExternalRef] = useState<{ lawName: string; joLabel?: string } | null>(null)

  // 별표 모달 상태
  const [annexModal, setAnnexModal] = useState<AnnexModalState>({
    open: false,
    annexNumber: '',
    lawName: '',
  })

  // F5: 모달 fetch 취소 + stale state 방지
  const abortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
    }
  }, [])
  // 새 모달 작업 시작 시 호출 → 이전 작업 abort
  function startModalRequest(): AbortController {
    abortRef.current?.abort()
    const ctrl = new AbortController()
    abortRef.current = ctrl
    return ctrl
  }
  // setRefModal 호출 전에 컨트롤러가 abort/언마운트되었는지 검사
  function safeSetRefModal(ctrl: AbortController, state: ModalState) {
    if (!mountedRef.current || ctrl.signal.aborted || ctrl !== abortRef.current) return
    setRefModal(state)
  }

  /** 모달 히스토리에 현재 상태 저장 (상한 10 — 메모리 누적 방지, PERF-10) */
  function pushHistory() {
    if (refModal.open && refModal.title) {
      setRefModalHistory(prev => {
        const next = [...prev, {
          title: refModal.title!,
          html: refModal.html,
          forceWhiteTheme: refModal.forceWhiteTheme,
          lawName: refModal.lawName,
          articleNumber: refModal.articleNumber,
          precedentMeta: refModal.precedentMeta,  // P1-LV-1
        }]
        return next.length > 10 ? next.slice(next.length - 10) : next
      })
    }
  }

  /** ModalResult를 ModalState로 적용 */
  function applyResult(ctrl: AbortController, result: ModalResult) {
    pushHistory()
    safeSetRefModal(ctrl, {
      open: true,
      loading: false,  // P1-LV-3
      title: result.title,
      html: result.html,
      lawName: result.lawName,
      articleNumber: result.articleNumber,
      forceWhiteTheme: result.forceWhiteTheme,
    })
  }

  // Handler: open external law article modal
  async function openExternalLawArticleModal(lawName: string, articleLabel: string, efYd?: string, isOldLaw?: boolean) {
    const cleanedLawName = lawName.replace(/[「」『』]/g, '').trim()
    const ctrl = startModalRequest()

    // 로딩 상태로 모달 먼저 열기
    setRefModal({
      open: true,
      title: `${cleanedLawName} ${articleLabel || ''}`.trim(),
      loading: true,
      lawName: cleanedLawName,
      articleNumber: articleLabel,
    })

    try {
      // ── 경로 1: 자치법규 ──
      const isOrdinance = (/조례/.test(cleanedLawName) ||
        (/(특별시|광역시|[가-힣]+도|[가-힣]+(시|군|구))\s+[가-힣]/.test(cleanedLawName) && !/시행규칙|시행령/.test(cleanedLawName))) &&
        !/시행규칙|시행령/.test(cleanedLawName)

      if (isOrdinance) {
        try {
          const result = await fetchOrdinanceArticle(cleanedLawName, articleLabel)
          applyResult(ctrl, result)
          return
        } catch (ordinError) {
          if (ctrl.signal.aborted) return
          debugLogger.error('[citation] 자치법규 조회 실패, 법제처 링크로 폴백', ordinError)
          safeSetRefModal(ctrl, {
            open: true,
            loading: false,
            title: `${cleanedLawName} ${articleLabel}`,
            html: `<div class="space-y-3"><p>자치법규 조회 중 오류가 발생했습니다.</p><div class="pt-3 border-t"><a href="${LAW_GO_KR.ORDINANCE_VIEW}/${encodeURIComponent(cleanedLawName)}/${encodeURIComponent(articleLabel)}" target="_blank" rel="noopener" class="text-primary hover:underline inline-flex items-center gap-1">법제처에서 보기 →</a></div></div>`,
            lawName: cleanedLawName,
            articleNumber: articleLabel,
          })
          return
        }
      }

      // ── 법령 검색으로 lawId/mst 얻기 ──
      const { lawId, mst } = await searchLawByName(cleanedLawName)
      if (ctrl.signal.aborted) return

      const joCode = extractJoCode(articleLabel)

      // ── 경로 2: 구법령 (efYd 있는 경우) ──
      // 현행 검색이 못 찾는 옛 법령명(제명 변경 전 이름)도 old-law 가 법령ID 계보로 풀므로 lawId 없이도 먼저 시도한다
      if (efYd) {
        try {
          const result = await fetchOldLawArticle(cleanedLawName, articleLabel, efYd, joCode, lawId)
          applyResult(ctrl, result)
          return
        } catch (oldLawErr) {
          if (ctrl.signal.aborted) return
          debugLogger.error('[citation] 구법령 조회 실패, 현행법으로 폴백', oldLawErr)
          // 아래 현행법 조회로 폴백
        }
      }

      if (!lawId && !mst) {
        // 법령 검색 실패 → 행정규칙(고시·훈령 등) 조회 시도 (NFPC/NFTC 화재안전기준 등)
        try {
          const adminResult = await fetchAdminRuleByName(cleanedLawName)
          if (ctrl.signal.aborted) return
          applyResult(ctrl, adminResult)
          return
        } catch (adminErr) {
          if (ctrl.signal.aborted) return
          debugLogger.info('[citation] 법령·행정규칙 모두 조회 실패, 통합검색 폴백', adminErr)
        }
        // 둘 다 실패 → 법제처 통합검색(법령+행정규칙)으로 안내
        safeSetRefModal(ctrl, {
          open: true,
          loading: false,
          title: cleanedLawName,
          html: `<p>법령을 찾지 못했습니다.</p><p class="text-sm text-muted-foreground mt-2"><a href="${LAW_GO_KR.BASE}/LSW/lsAstSc.do?menuId=391&query=${encodeURIComponent(cleanedLawName)}" target="_blank" rel="noopener" class="text-primary hover:underline">법제처 통합검색 →</a></p>`,
        })
        return
      }

      // ── 경로 3: 현행법 조회 ──
      const isOldLawRequest = !!(efYd || isOldLaw)
      if (isOldLawRequest && !efYd) {
        debugLogger.info('[citation] 구법령 플래그만 있음 - 현행법으로 조회', { lawName: cleanedLawName, articleLabel, isOldLaw })
      }

      try {
        const result = await fetchCurrentLawArticle(cleanedLawName, articleLabel, joCode, lawId, mst, isOldLawRequest, efYd)
        applyResult(ctrl, result)
      } catch (fetchErr) {
        if (ctrl.signal.aborted) return
        debugLogger.error('[citation] eflaw fetch 오류', fetchErr)
        safeSetRefModal(ctrl, {
          open: true,
          loading: false,
          title: `${cleanedLawName} ${articleLabel}`,
          html: `<div class="space-y-3"><p>조문을 불러오는 중 오류가 발생했습니다.</p><div class="pt-3 border-t"><a href="${LAW_GO_KR.LAW_VIEW}/${encodeURIComponent(cleanedLawName)}/${encodeURIComponent(articleLabel)}" target="_blank" rel="noopener" class="text-primary hover:underline">법제처에서 보기</a></div></div>`,
        })
      }
    } catch (err) {
      if (ctrl.signal.aborted) return
      debugLogger.error('[citation] 전체 오류', err)
      safeSetRefModal(ctrl, {
        open: true,
        loading: false,
        title: `${cleanedLawName} ${articleLabel}`,
        html: `<div class="space-y-3"><p>조문을 불러오는 중 오류가 발생했습니다.</p><div class="pt-3 border-t"><a href="${LAW_GO_KR.LAW_VIEW}/${encodeURIComponent(cleanedLawName)}/${encodeURIComponent(articleLabel)}" target="_blank" rel="noopener" class="text-primary hover:underline">법제처에서 보기</a></div></div>`,
      })
    }
  }

  // Helper: open related law (decree or rule) modal
  async function openRelatedLawModal(kind: "decree" | "rule") {
    const kindLabel = kind === "decree" ? "시행령" : "시행규칙"
    const ctrl = startModalRequest()

    try {
      if (!meta.lawId && !meta.mst) {
        safeSetRefModal(ctrl, {
          open: true,
          loading: false,
          title: `${meta.lawTitle} ${kindLabel}`,
          html: `<p>관련 법령 정보를 찾을 수 없습니다.</p><p class="text-sm text-muted-foreground mt-2"><a href="${LAW_GO_KR.BASE}/" target="_blank" rel="noopener">법제처에서 검색하기</a></p>`,
        })
        return
      }

      const hierarchyParams = new URLSearchParams()
      if (meta.lawId) hierarchyParams.append("lawId", meta.lawId)
      else if (meta.mst) hierarchyParams.append("mst", meta.mst)

      const hierarchyRes = await fetch(`/api/hierarchy?${hierarchyParams.toString()}`, { signal: ctrl.signal })
      const hierarchyXml = await hierarchyRes.text()
      if (ctrl.signal.aborted) return

      const { parseHierarchyXML } = await import("@/lib/hierarchy-parser")
      const hierarchy = parseHierarchyXML(hierarchyXml)

      if (!hierarchy?.lowerLaws?.length) {
        safeSetRefModal(ctrl, {
          open: true,
          loading: false,
          title: `${meta.lawTitle} ${kindLabel}`,
          html: `<p>${kindLabel}을 찾을 수 없습니다.</p><p class="text-sm text-muted-foreground mt-2"><a href="${LAW_GO_KR.LAW_VIEW}/${encodeURIComponent(meta.lawTitle + " " + kindLabel)}" target="_blank" rel="noopener">법제처에서 검색하기</a></p>`,
        })
        return
      }

      const relatedLaw = hierarchy.lowerLaws.find((l) => l.type === kind)

      if (!relatedLaw) {
        safeSetRefModal(ctrl, {
          open: true,
          loading: false,
          title: `${meta.lawTitle} ${kindLabel}`,
          html: `<p>${kindLabel}을 찾을 수 없습니다.</p><p class="text-sm text-muted-foreground mt-2"><a href="${LAW_GO_KR.LAW_VIEW}/${encodeURIComponent(meta.lawTitle + " " + kindLabel)}" target="_blank" rel="noopener">법제처에서 검색하기</a></p>`,
        })
        return
      }

      if (activeArticle) {
        try {
          const joLabel = formatJO(activeArticle.jo)
          await openExternalLawArticleModal(relatedLaw.lawName, joLabel)
          return
        } catch {
          // 같은 조문 찾기 실패 → 관련법 정보 표시
        }
      }

      safeSetRefModal(ctrl, {
        open: true,
        loading: false,
        title: relatedLaw.lawName,
        html: `<div class="space-y-3"><p>해당 ${kindLabel}을 찾았습니다.</p><p class="text-sm"><strong>${relatedLaw.lawName}</strong></p><div class="flex gap-2 mt-4"><a href="${LAW_GO_KR.LAW_VIEW}/${encodeURIComponent(relatedLaw.lawName)}" target="_blank" rel="noopener" class="text-primary hover:underline">법제처에서 전문 보기</a></div></div>`,
      })
    } catch (e) {
      if (ctrl.signal.aborted || (e as { name?: string })?.name === 'AbortError') return
      safeSetRefModal(ctrl, {
        open: true,
        loading: false,
        title: `${meta.lawTitle} ${kindLabel}`,
        html: `<p>${kindLabel} 조회 중 오류가 발생했습니다.</p><p class="text-sm text-muted-foreground mt-2"><a href="${LAW_GO_KR.BASE}/" target="_blank" rel="noopener">법제처에서 검색하기</a></p>`,
      })
    }
  }

  // Helper: fetch law hierarchy and show in modal
  async function openLawHierarchyModal(lawName: string) {
    const ctrl = startModalRequest()
    try {
      const searchRes = await fetch(`/api/law-search?${new URLSearchParams({ query: lawName })}`, { signal: ctrl.signal })
      const searchXml = await searchRes.text()
      if (ctrl.signal.aborted) return
      const lawIdMatch = searchXml.match(/<법령ID>([^<]+)<\/법령ID>/)
      const mstMatch = searchXml.match(/<법령일련번호>([^<]+)<\/법령일련번호>/)

      if (!lawIdMatch && !mstMatch) {
        safeSetRefModal(ctrl, {
          open: true,
          loading: false,
          title: lawName,
          html: `<p>법령을 찾지 못했습니다.</p><p class="text-sm text-muted-foreground mt-2"><a href="${LAW_GO_KR.LAW_VIEW}/${encodeURIComponent(lawName)}" target="_blank" rel="noopener" class="text-primary hover:underline">법제처에서 검색하기 →</a></p>`,
          forceWhiteTheme: true,
        })
        return
      }

      const lawId = lawIdMatch?.[1]
      const mst = mstMatch?.[1]

      const hierarchyParams = new URLSearchParams()
      if (lawId) hierarchyParams.append("lawId", lawId)
      else if (mst) hierarchyParams.append("mst", mst)

      const hierarchyRes = await fetch(`/api/hierarchy?${hierarchyParams.toString()}`, { signal: ctrl.signal })
      const hierarchyXml = await hierarchyRes.text()
      if (ctrl.signal.aborted) return

      const { parseHierarchyXML } = await import("@/lib/hierarchy-parser")
      const hierarchy = parseHierarchyXML(hierarchyXml)

      if (!hierarchy) {
        safeSetRefModal(ctrl, {
          open: true,
          loading: false,
          title: lawName,
          html: `<p>법령 체계도를 불러올 수 없습니다.</p><p class="text-sm text-muted-foreground mt-2"><a href="${LAW_GO_KR.LAW_VIEW}/${encodeURIComponent(lawName)}" target="_blank" rel="noopener" class="text-primary hover:underline">법제처에서 보기 →</a></p>`,
          forceWhiteTheme: true,
        })
        return
      }

      let html = `<div class="space-y-4">`

      if (hierarchy.upperLaws?.length) {
        html += `<div><h4 class="font-semibold mb-2">상위 법령</h4><ul class="list-disc list-inside space-y-1">`
        for (const upper of hierarchy.upperLaws) {
          const safe = escapeHtml(upper.lawName)
          html += `<li><a href="#" class="law-ref text-primary hover:underline" data-ref="law" data-law="${safe}">${safe}</a></li>`
        }
        html += `</ul></div>`
      }

      html += `<div><h4 class="font-semibold mb-2">현재 법령</h4><p>${escapeHtml(hierarchy.lawName)}</p>`
      if (hierarchy.effectiveDate) html += `<p class="text-sm text-muted-foreground">시행일: ${hierarchy.effectiveDate}</p>`
      html += `</div>`

      if (hierarchy.lowerLaws?.length) {
        const decrees = hierarchy.lowerLaws.filter((l) => l.type === "decree")
        const rules = hierarchy.lowerLaws.filter((l) => l.type === "rule")

        if (decrees.length > 0) {
          html += `<div><h4 class="font-semibold mb-2">시행령</h4><ul class="list-disc list-inside space-y-1">`
          for (const d of decrees) { const safe = escapeHtml(d.lawName); html += `<li><a href="#" class="law-ref text-primary hover:underline" data-ref="law" data-law="${safe}">${safe}</a></li>` }
          html += `</ul></div>`
        }
        if (rules.length > 0) {
          html += `<div><h4 class="font-semibold mb-2">시행규칙</h4><ul class="list-disc list-inside space-y-1">`
          for (const r of rules) { const safe = escapeHtml(r.lawName); html += `<li><a href="#" class="law-ref text-primary hover:underline" data-ref="law" data-law="${safe}">${safe}</a></li>` }
          html += `</ul></div>`
        }
      }

      html += `<div class="pt-2 border-t"><a href="${LAW_GO_KR.LAW_VIEW}/${encodeURIComponent(lawName)}" target="_blank" rel="noopener" class="text-sm text-primary hover:underline">법제처에서 전문 보기 →</a></div></div>`

      safeSetRefModal(ctrl, { open: true, loading: false, title: `${lawName} 체계도`, html, forceWhiteTheme: true })
    } catch (e) {
      if (ctrl.signal.aborted || (e as { name?: string })?.name === 'AbortError') return
      safeSetRefModal(ctrl, {
        open: true,
        loading: false,
        title: lawName,
        html: `<p>법령 체계도를 불러오는 중 오류가 발생했습니다.</p><p class="text-sm text-muted-foreground mt-2"><a href="${LAW_GO_KR.LAW_VIEW}/${encodeURIComponent(lawName)}" target="_blank" rel="noopener" class="text-primary hover:underline">법제처에서 보기 →</a></p>`,
        forceWhiteTheme: true,
      })
    }
  }

  // Handler: modal back navigation (P1-LV-1: precedentMeta 보존)
  const handleRefModalBack = () => {
    const lastItem = refModalHistory[refModalHistory.length - 1]
    if (lastItem) {
      // 새 모달 작업이 아니므로 이전 abort 무력화
      abortRef.current?.abort()
      setRefModal({ open: true, loading: false, ...lastItem })
      setRefModalHistory(prev => prev.slice(0, -1))
    }
  }

  // Handler: 법령 전체보기
  const handleViewFullLaw = useCallback(() => {
    const currentLawName = refModal.lawName
    if (!currentLawName) return
    openExternalLawArticleModal(currentLawName, '')
  }, [refModal.lawName])

  // Handler: 같은 법령 내 다른 조문 검색
  const handleSearchArticle = useCallback((articleLabel: string) => {
    const currentLawName = refModal.lawName
    if (!currentLawName) return
    openExternalLawArticleModal(currentLawName, articleLabel)
  }, [refModal.lawName, openExternalLawArticleModal])

  // Handler: 별표 모달 열기/닫기
  const openAnnexModal = useCallback((annexNumber: string, lawName: string, lawId?: string) => {
    debugLogger.info('[modal] 별표 모달 열기', { annexNumber, lawName, lawId })
    setAnnexModal({ open: true, annexNumber, lawName, lawId })
  }, [])

  const closeAnnexModal = useCallback(() => {
    setAnnexModal({ open: false, annexNumber: '', lawName: '' })
  }, [])

  return {
    refModal, setRefModal,
    refModalHistory, setRefModalHistory,
    lastExternalRef, setLastExternalRef,
    annexModal, setAnnexModal,
    openExternalLawArticleModal,
    openRelatedLawModal,
    openLawHierarchyModal,
    handleRefModalBack,
    handleViewFullLaw,
    handleSearchArticle,
    openAnnexModal,
    closeAnnexModal,
  }
}
