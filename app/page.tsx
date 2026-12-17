/**
 * app/page.tsx
 *
 * 메인 페이지 - IndexedDB + History API 방식
 * - URL은 항상 '/' 유지
 * - SearchView와 SearchResultView 조건부 렌더링
 * - F5 새로고침 시에도 검색 결과 유지
 */

"use client"

import { useState, useEffect, useRef, useCallback } from "react"
import dynamic from "next/dynamic"
import { SearchView } from "@/components/search-view"
import { SearchResultView } from "@/components/search-result-view"
import { debugLogger } from "@/lib/debug-logger"
import { generateSearchId } from "@/lib/search-id-generator"
import { saveSearchResult, deleteExpiredResults } from "@/lib/search-result-store"
import {
  initializeHistory,
  pushSearchHistory,
  pushHomeHistory,
  pushImpactTrackerHistory,
  getCurrentHistoryState,
  onPopState,
  type HistoryState
} from "@/lib/history-manager"
import { favoritesStore } from "@/lib/favorites-store"
import type { Favorite } from "@/lib/law-types"
import type { SearchStage } from "@/components/search-result-view/types"
import type { ImpactTrackerRequest } from "@/lib/impact-tracker/types"
import { getSupabaseBrowserClient } from "@/lib/supabase/browser"
import type { User } from "@supabase/supabase-js"
import { AI_BYOK_ONLY } from "@/lib/service-notice"
import type { LawMeta } from "@/lib/law-types"

// Dynamic imports: 초기 번들에서 제외 (사용자 액션 시에만 로드)
const ImpactTrackerView = dynamic(
  () => import("@/components/impact-tracker/impact-tracker-view").then(m => m.ImpactTrackerView),
  { ssr: false }
)
const OrdinanceBenchmarkView = dynamic(
  () => import("@/components/ordinance-benchmark/ordinance-benchmark-view").then(m => m.OrdinanceBenchmarkView),
  { ssr: false }
)
const ComparisonModal = dynamic(
  () => import("@/components/comparison-modal").then(m => m.ComparisonModal),
  { ssr: false }
)
const DelegationGapModal = dynamic(
  () => import("@/components/delegation-gap-modal").then(m => m.DelegationGapModal),
  { ssr: false }
)
const TimeMachineModal = dynamic(
  () => import("@/components/time-machine-modal").then(m => m.TimeMachineModal),
  { ssr: false }
)
const LawSelectionDialog = dynamic(
  () => import("@/components/law-selection-dialog").then(m => m.LawSelectionDialog),
  { ssr: false }
)

type ViewMode = 'home' | 'search-result' | 'precedent-detail' | 'impact-tracker' | 'ordinance-benchmark'

export default function Home() {
  const [viewMode, setViewMode] = useState<ViewMode>('home')
  const [searchId, setSearchId] = useState<string | null>(null)
  const [precedentId, setPrecedentId] = useState<string | null>(null)  // 판례 상세 ID
  const [historyKey, setHistoryKey] = useState(0)  // 뒤로가기 시 강제 리마운트용
  const [isSearching, setIsSearching] = useState(false)
  const [ragLoading, setRagLoading] = useState(false)
  const [searchMode, setSearchMode] = useState<'basic' | 'rag'>('basic')
  const [impactRequest, setImpactRequest] = useState<ImpactTrackerRequest | null>(null)
  const [impactKey, setImpactKey] = useState(0) // 진입 시마다 증가 → 리마운트로 초기화
  const [benchmarkKeyword, setBenchmarkKeyword] = useState('')

  // popstate 핸들러(deps: [])에서 현재 뷰 상태를 읽기 위한 ref — 모달 back-guard pop 시 동일 뷰 리마운트 방지
  const viewModeRef = useRef(viewMode)
  viewModeRef.current = viewMode
  const searchIdRef = useRef(searchId)
  searchIdRef.current = searchId

  // 홈 도구 카드 → 법령 선택 다이얼로그 + 모달
  const [lawSelectionDialog, setLawSelectionDialog] = useState<{
    isOpen: boolean
    tool: 'delegation-gap' | 'time-machine' | null
  }>({ isOpen: false, tool: null })
  const [homeDelegationGap, setHomeDelegationGap] = useState<{ isOpen: boolean; meta: LawMeta | null }>({ isOpen: false, meta: null })
  const [homeTimeMachine, setHomeTimeMachine] = useState<{ isOpen: boolean; meta: LawMeta | null }>({ isOpen: false, meta: null })

  // 프로그레스 상태 (SearchResultView에서 전달받음)
  const [searchStage, setSearchStage] = useState<SearchStage>('searching')
  const [searchProgress, setSearchProgress] = useState(0)
  const [searchQuery, setSearchQuery] = useState('')

  // 영향 추적기 신구법 비교 모달
  const [compareModal, setCompareModal] = useState<{
    isOpen: boolean
    lawTitle: string
    mst: string
  }>({ isOpen: false, lawTitle: '', mst: '' })

  // OAuth 리디렉션 복귀 시 pending AI query 자동 재실행.
  // 전역 <AiGateProvider>가 dialog/requireAuth를 관리하지만, pending 복원은 search 전용이라 여기서 처리.
  // 페이지가 새로 로드되면 useAiGate의 pendingAction 클로저가 휘발되므로 sessionStorage로 상태 유지.
  const [gateUser, setGateUser] = useState<User | null>(null)
  const [gateReady, setGateReady] = useState(false)
  useEffect(() => {
    const supabase = getSupabaseBrowserClient()
    supabase.auth.getUser().then(({ data }) => {
      setGateUser(data.user)
      setGateReady(true)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((_e, session) => {
      setGateUser(session?.user ?? null)
    })
    return () => sub.subscription.unsubscribe()
  }, [])

  // 전역 게이트 프록시 — 인증 필요 시 이벤트로 Provider에 위임.
  // Provider의 requireAuth가 이미 로그인된 사용자면 onSuccess를 즉시 실행한다.
  const requireAuthGate = useCallback((onSuccess: () => void) => {
    window.dispatchEvent(new CustomEvent('lexdiff:ai-gate-required', { detail: { onSuccess } }))
  }, [])

  const pendingRestoredRef = useRef(false)
  useEffect(() => {
    // BYOK 전용 기간에는 로그인해도 AI 가 안 열리므로 재실행하지 않음 (매 로드마다 401·게이트 반복 방지)
    if (AI_BYOK_ONLY || !gateReady || !gateUser || pendingRestoredRef.current) return
    let pending: string | null = null
    try { pending = sessionStorage.getItem('lexdiff:pending-ai-query') } catch { /* ignore */ }
    if (!pending) return
    pendingRestoredRef.current = true
    try { sessionStorage.removeItem('lexdiff:pending-ai-query') } catch { /* ignore */ }
    debugLogger.info('🔁 OAuth 복귀 — pending AI query 재실행', { query: pending })
    setSearchMode('rag')
    handleSearch({ lawName: pending }, 'rag')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gateReady, gateUser])

  // 초기화: History API + IndexedDB 설정
  useEffect(() => {
    // 만료된 검색 결과 삭제
    deleteExpiredResults().catch(err => {
      debugLogger.error('Failed to delete expired results:', err)
    })

    // History API 초기화
    initializeHistory()

    // OAuth 복귀 시 pending-view 복원 (ordinance-benchmark / impact-tracker)
    // history.state가 비어있으면 홈으로 가지만, sessionStorage에 정보 있으면 해당 뷰로 복귀
    let pendingViewConsumed = false
    try {
      const pendingViewRaw = sessionStorage.getItem('lexdiff:pending-view')
      if (pendingViewRaw) {
        sessionStorage.removeItem('lexdiff:pending-view')
        const pendingView = JSON.parse(pendingViewRaw) as { mode?: string; keyword?: string }
        debugLogger.info('🔁 OAuth 복귀 — pending view 복원', pendingView)
        if (pendingView.mode === 'ordinance-benchmark') {
          setBenchmarkKeyword(pendingView.keyword || '')
          setViewMode('ordinance-benchmark')
          pendingViewConsumed = true
        } else if (pendingView.mode === 'impact-tracker') {
          // request 스냅샷 있으면 initialRequest로 주입 → view가 자동 재분석
          try {
            const rawReq = sessionStorage.getItem('lexdiff:impact-tracker-restore')
            if (rawReq) {
              sessionStorage.removeItem('lexdiff:impact-tracker-restore')
              setImpactRequest(JSON.parse(rawReq) as ImpactTrackerRequest)
            }
          } catch { /* ignore */ }
          setViewMode('impact-tracker')
          setImpactKey(k => k + 1)
          pendingViewConsumed = true
        }
      }
    } catch { /* ignore */ }

    // 현재 상태 확인 (pending-view 복원한 경우 history.state 기반 복원은 스킵)
    const currentState = pendingViewConsumed ? null : getCurrentHistoryState()

    if (currentState?.viewMode === 'precedent-detail' && currentState.searchId && currentState.precedentId) {
      // 새로고침 시 판례 상세 복원
      debugLogger.info('🔄 새로고침 감지: 판례 상세 복원', {
        searchId: currentState.searchId,
        precedentId: currentState.precedentId,
        searchMode: currentState.searchMode,
        timestamp: currentState.timestamp
      })

      setViewMode('precedent-detail')
      setSearchId(currentState.searchId)
      setPrecedentId(currentState.precedentId)
      setSearchMode(currentState.searchMode || 'basic')
    } else if (currentState?.viewMode === 'search-result' && currentState.searchId) {
      // 새로고침 시 검색 결과 복원
      debugLogger.info('🔄 새로고침 감지: 검색 결과 복원', {
        searchId: currentState.searchId,
        searchMode: currentState.searchMode,
        timestamp: currentState.timestamp
      })

      setViewMode('search-result')
      setSearchId(currentState.searchId)
      setPrecedentId(null)
      setSearchMode(currentState.searchMode || 'basic')  // 검색 모드 복원
    }

    // popstate 이벤트 리스너 등록 (뒤로가기/앞으로가기)
    const unsubscribe = onPopState((state: HistoryState | null) => {
      // state가 null이거나 viewMode가 없으면 홈으로 이동
      if (!state || !state.viewMode) {
        debugLogger.info('⬅️ History 이동 (초기 상태 → 홈)', { state })
        setViewMode('home')
        setSearchId(null)
        setPrecedentId(null)
        setSearchMode('basic') // 홈으로 돌아오면 기본 모드로 초기화
        setIsSearching(false) // 검색 중 상태 초기화
        return
      }

      debugLogger.info('⬅️ History 이동', {
        viewMode: state.viewMode,
        searchId: state.searchId,
        precedentId: state.precedentId,
        searchMode: state.searchMode
      })

      if (state.viewMode === 'home') {
        setViewMode('home')
        setSearchId(null)
        setPrecedentId(null)
        setImpactRequest(null)
        setSearchMode('basic') // 홈으로 돌아오면 기본 모드로 초기화
        setIsSearching(false) // 검색 중 상태 초기화
      } else if (state.viewMode === 'impact-tracker') {
        setViewMode('impact-tracker')
        // key 변경 없음 → 기존 결과 보존
      } else if (state.viewMode === 'ordinance-benchmark') {
        setViewMode('ordinance-benchmark')
      } else if (state.viewMode === 'precedent-detail' && state.searchId && state.precedentId) {
        // 판례 상세 → 앞으로가기로 다시 판례 상세
        setViewMode('precedent-detail')
        setSearchId(state.searchId)
        setPrecedentId(state.precedentId)
        setSearchMode(state.searchMode || 'basic')
      } else if (state.viewMode === 'search-result' && state.searchId) {
        // 모달 back-guard pop 등 동일 뷰로의 복귀면 리마운트 생략 (뷰어 상태 보존)
        if (viewModeRef.current === 'search-result' && searchIdRef.current === state.searchId) return
        // 판례 상세 / 조례 상세 → 뒤로가기 → 검색 결과 리스트
        setViewMode('search-result')
        setSearchId(state.searchId)
        setPrecedentId(null)  // 판례 상세 초기화
        setSearchMode(state.searchMode || 'basic')
        setHistoryKey(prev => prev + 1)  // 같은 searchId여도 강제 리마운트
      }
    })

    return () => {
      unsubscribe()
    }
  }, [])

  // 검색 핸들러 — modeOverride: setSearchMode 직후 같은 렌더에서 호출하는 경로(OAuth 복귀 등)는
  // 클로저의 stale searchMode가 히스토리에 기록돼 F5/뒤로가기 시 잘못된 모드로 재실행된다
  const handleSearch = async (query: { lawName: string; article?: string; jo?: string }, modeOverride?: 'basic' | 'rag') => {
    debugLogger.info('🔍 검색 시작', query)

    const newSearchId = generateSearchId()

    // 검색 쿼리 저장 (UI용)
    setSearchQuery(query.lawName)
    setIsSearching(true)
    setSearchStage('searching')
    setSearchProgress(10)

    // 검색 쿼리를 IndexedDB에 저장
    try {
      await saveSearchResult({
        searchId: newSearchId,
        query,
        timestamp: Date.now(),
        expiresAt: Date.now() + (7 * 24 * 60 * 60 * 1000) // 7일
      })

      debugLogger.success('✅ 검색 ID 생성', { searchId: newSearchId })

      // History 추가 (검색 모드도 함께 저장)
      pushSearchHistory(newSearchId, modeOverride ?? searchMode)

      // 화면 전환 (프로그레스는 SearchResultView에서 관리)
      setSearchId(newSearchId)
      setViewMode('search-result')
      // isSearching은 SearchResultView의 onProgressUpdate에서 complete 시 false로 변경됨

    } catch (error) {
      debugLogger.error('❌ 검색 실패', error)
      setIsSearching(false)
    }
  }

  // 즐겨찾기 선택 핸들러
  const handleFavoriteSelect = (favorite: Favorite) => {
    debugLogger.info('⭐ 즐겨찾기 선택', favorite)
    handleSearch({
      lawName: favorite.lawTitle,
      jo: favorite.jo,
    })
  }

  // 뒤로가기 (히스토리 기반)
  const handleBack = () => {
    debugLogger.info('⬅️ 뒤로가기')
    window.history.back()
    // popstate 이벤트에서 상태 업데이트가 처리됨
  }

  // 영향 추적기 신구법 비교
  const handleImpactCompare = (lawName: string, mst: string) => {
    setCompareModal({ isOpen: true, lawTitle: lawName, mst })
  }

  // 영향 추적기 이동 (비밀번호 게이트 적용)
  const handleImpactTracker = () => {
    requireAuthGate(() => {
      pushImpactTrackerHistory({ lawNames: [], dateFrom: '', dateTo: '' })
      setViewMode('impact-tracker')
      setImpactKey(k => k + 1)
      setImpactRequest(null)
    })
  }

  // 법령 뷰어 → 영향 추적기 (법령명 자동 입력)
  const handleImpactTrackerFromViewer = (lawName: string, mode: 'impact' | 'ordinance-sync' = 'impact') => {
    requireAuthGate(() => {
      const today = new Date().toISOString().slice(0, 10)
      const monthsAgo = mode === 'ordinance-sync' ? 12 : 3
      const from = new Date()
      from.setMonth(from.getMonth() - monthsAgo)
      const request: ImpactTrackerRequest = {
        lawNames: [lawName],
        dateFrom: from.toISOString().slice(0, 10),
        dateTo: today,
        mode,
      }
      pushImpactTrackerHistory(request)
      setViewMode('impact-tracker')
      setImpactKey(k => k + 1)
      setImpactRequest(request)
    })
  }

  // 조례 벤치마킹 이동
  const handleOrdinanceBenchmark = (lawName: string) => {
    setBenchmarkKeyword(lawName)
    setViewMode('ordinance-benchmark')
  }

  // 홈으로 직접 이동 (로고 클릭)
  const handleHomeClick = () => {
    debugLogger.info('🏠 홈으로 이동')
    pushHomeHistory()
    setViewMode('home')
    setSearchId(null)
    setPrecedentId(null)
    setImpactRequest(null)
    setSearchMode('basic')
    setIsSearching(false)
  }

  return (
    <>
      {/* viewMode에 따라 SearchView 또는 SearchResultView 표시 */}
      {/* 영향 추적기: key 변경 시 리마운트 → 초기화 */}
      {impactKey > 0 && (
        <div className={viewMode !== 'impact-tracker' ? 'hidden' : ''}>
          <ImpactTrackerView
            key={impactKey}
            initialRequest={impactRequest}
            onBack={() => window.history.back()}
            onHomeClick={handleHomeClick}
            onCompare={(lawName, _lawId, mst) => {
              handleImpactCompare(lawName, mst)
            }}
          />
        </div>
      )}

      {/* 조례 벤치마킹 */}
      {viewMode === 'ordinance-benchmark' && (
        <OrdinanceBenchmarkView
          initialKeyword={benchmarkKeyword}
          onBack={() => window.history.back()}
          onHomeClick={handleHomeClick}
        />
      )}

      {viewMode === 'home' ? (
        <SearchView
          onSearch={handleSearch}
          onFavoriteSelect={handleFavoriteSelect}
          isSearching={isSearching}
          ragLoading={ragLoading}
          searchMode={searchMode}
          onImpactTracker={handleImpactTracker}
          onToolClick={(toolId) => {
            switch (toolId) {
              case 'impact-tracker':
                handleImpactTracker()
                break
              case 'ordinance-sync':
                // 미반영 탐지: 영향 추적기를 ordinance-sync 모드로
                requireAuthGate(() => {
                  const today = new Date().toISOString().slice(0, 10)
                  const from = new Date()
                  from.setMonth(from.getMonth() - 12)
                  const request: ImpactTrackerRequest = {
                    lawNames: [],
                    dateFrom: from.toISOString().slice(0, 10),
                    dateTo: today,
                    mode: 'ordinance-sync',
                  }
                  pushImpactTrackerHistory(request)
                  setViewMode('impact-tracker')
                  setImpactKey(k => k + 1)
                  setImpactRequest(request)
                })
                break
              case 'ordinance-benchmark':
                handleOrdinanceBenchmark('')
                break
              case 'delegation-gap':
                setLawSelectionDialog({ isOpen: true, tool: 'delegation-gap' })
                break
              case 'time-machine':
                setLawSelectionDialog({ isOpen: true, tool: 'time-machine' })
                break
            }
          }}
        />
      ) : viewMode === 'impact-tracker' || viewMode === 'ordinance-benchmark' ? null : (viewMode === 'search-result' || viewMode === 'precedent-detail') && searchId ? (
        <SearchResultView
          key={`${searchId}-${historyKey}`}  // 뒤로가기 시 강제 리마운트
          searchId={searchId}
          onBack={handleBack}
          onHomeClick={handleHomeClick}
          initialSearchMode={searchMode}  // History에서 복원된 검색 모드 전달
          initialPrecedentId={precedentId}  // 판례 상세 ID (새로고침 복원용)
          onProgressUpdate={(stage, progress) => {
            setSearchStage(stage)
            setSearchProgress(progress)
            // 완료 시 즉시 프로그레스 숨김 (지연 제거)
            if (stage === 'complete') {
              setIsSearching(false)
            }
          }}
          onModeChange={(mode) => {
            setSearchMode(mode)
          }}
          onPrecedentSelect={(id) => {
            // 판례 선택/해제 시 React 상태도 동기화
            if (id) {
              setViewMode('precedent-detail')
              setPrecedentId(id)
            } else {
              setViewMode('search-result')
              setPrecedentId(null)
            }
          }}
          onImpactTracker={handleImpactTrackerFromViewer}
          onOrdinanceBenchmark={handleOrdinanceBenchmark}
        />
      ) : null}

      {/* 영향 추적기 신구법 비교 모달 */}
      <ComparisonModal
        isOpen={compareModal.isOpen}
        onClose={() => setCompareModal(prev => ({ ...prev, isOpen: false }))}
        lawTitle={compareModal.lawTitle}
        mst={compareModal.mst}
      />

      {/* 홈 도구 카드 → 법령 선택 다이얼로그 */}
      <LawSelectionDialog
        isOpen={lawSelectionDialog.isOpen}
        onClose={() => setLawSelectionDialog({ isOpen: false, tool: null })}
        title={lawSelectionDialog.tool === 'delegation-gap' ? '위임 미비 탐지 — 법령 선택' : '법령 타임머신 — 법령 선택'}
        description="분석할 법령을 검색하여 선택하세요."
        onSelect={(law) => {
          const meta: LawMeta = {
            lawTitle: law.lawName,
            lawId: law.lawId,
            mst: law.mst,
            fetchedAt: new Date().toISOString(),
            lawType: law.lawType,
          }
          if (lawSelectionDialog.tool === 'delegation-gap') {
            setHomeDelegationGap({ isOpen: true, meta })
          } else {
            setHomeTimeMachine({ isOpen: true, meta })
          }
        }}
      />

      {/* 홈 → 위임 미비 탐지 모달 */}
      {homeDelegationGap.isOpen && homeDelegationGap.meta && (
        <DelegationGapModal
          isOpen={homeDelegationGap.isOpen}
          onClose={() => setHomeDelegationGap({ isOpen: false, meta: null })}
          meta={homeDelegationGap.meta}
        />
      )}

      {/* 홈 → 타임머신 모달 */}
      {homeTimeMachine.isOpen && homeTimeMachine.meta && (
        <TimeMachineModal
          isOpen={homeTimeMachine.isOpen}
          onClose={() => setHomeTimeMachine({ isOpen: false, meta: null })}
          meta={homeTimeMachine.meta}
        />
      )}

      {/* AI 인증 게이트는 <AiGateProvider>(layout)가 전역으로 관리 */}
    </>
  )
}
