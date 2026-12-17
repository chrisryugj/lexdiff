import { AI_BYOK_ONLY } from '@/lib/service-notice'

/** 서비스 개편 기간 상단 안내 띠 (lib/service-notice.ts 의 AI_BYOK_ONLY 로 켜고 끔) */
export function ServiceNoticeBanner() {
  if (!AI_BYOK_ONLY) return null
  return (
    <div
      role="status"
      className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-center text-xs leading-relaxed text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
    >
      <strong className="font-semibold">서비스 개편 중</strong>
      <span className="mx-1.5">·</span>
      신규 회원 가입은 받지 않습니다. AI 기능은 고도화 작업 중이라 본인 Gemini API 키를 등록해야 쓸 수
      있습니다. 법령 검색·비교는 평소대로 쓸 수 있습니다.
    </div>
  )
}
