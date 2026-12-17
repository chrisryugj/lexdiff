'use client'

import { useState, useCallback, useEffect } from 'react'
import { getSupabaseBrowserClient } from '@/lib/supabase/browser'
import type { User } from '@supabase/supabase-js'
import { AI_BYOK_ONLY } from '@/lib/service-notice'

/**
 * AI 기능 게이트 훅.
 *
 * - Supabase 세션이 있으면 → 즉시 통과 (쿼터는 서버에서 차감)
 * - 세션 없으면 → 로그인 다이얼로그 띄우고 로그인 후 액션 재실행
 * - 본인 API 키(useApiKey)가 등록돼있으면 → 로그인 없이도 통과 (서버가 BYOK 헤더 감지)
 *
 * openGate는 위 통과 조건과 무관하게 다이얼로그를 연다. 로그인 사용자는 requireAuth가
 * 항상 즉시 통과하므로 그 경로만으로는 API 키 등록 UI에 도달할 수 없기 때문이다.
 */
export function useAiGate() {
  const [user, setUser] = useState<User | null>(null)
  const [showGate, setShowGate] = useState(false)
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    const supabase = getSupabaseBrowserClient()
    supabase.auth.getUser().then(({ data }) => {
      setUser(data.user)
      setReady(true)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null)
    })
    return () => sub.subscription.unsubscribe()
  }, [])

  // 세션이 막 생긴 직후 pending 액션 자동 실행
  // (BYOK 전용 기간에는 로그인해도 AI 가 안 열리므로 실행하지 않음. 401 → 게이트 재오픈 반복 방지)
  useEffect(() => {
    if (!AI_BYOK_ONLY && user && pendingAction) {
      const action = pendingAction
      setPendingAction(null)
      setShowGate(false)
      action()
    }
  }, [user, pendingAction])

  const hasByokKey = useCallback((): boolean => {
    try {
      return !!sessionStorage.getItem('lexdiff-gemini-api-key')
    } catch {
      return false
    }
  }, [])

  const requireAuth = useCallback((action: () => void) => {
    if ((!AI_BYOK_ONLY && user) || hasByokKey()) {
      action()
      return
    }
    setPendingAction(() => action)
    setShowGate(true)
  }, [user, hasByokKey])

  /** 통과 조건과 무관하게 게이트를 연다 — API 키 등록 등 명시적 진입용 */
  const openGate = useCallback(() => {
    setPendingAction(null)
    setShowGate(true)
  }, [])

  const handleClose = useCallback(() => {
    setShowGate(false)
    setPendingAction(null)
  }, [])

  // BYOK 키 저장 성공 — 로그인 성공과 동일하게 pending 액션을 이어서 실행
  const handleKeySaved = useCallback(() => {
    setShowGate(false)
    if (pendingAction) {
      const action = pendingAction
      setPendingAction(null)
      action()
    }
  }, [pendingAction])

  return {
    user,
    ready,
    showGate,
    requireAuth,
    openGate,
    handleClose,
    handleKeySaved,
  }
}
