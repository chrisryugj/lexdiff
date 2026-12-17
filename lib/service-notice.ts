/**
 * 서비스 개편 안내 (2026-12-17~)
 *
 * AI_BYOK_ONLY = true 동안:
 *   - AI 엔드포인트는 본인 Gemini 키(BYOK) 요청만 받는다. 로그인 회원 경로(서버 키·테미스 릴레이)는 401.
 *   - 화면 상단 안내 띠와 AI 게이트 안내 문구를 표시한다.
 *
 * 다시 열 때: 이 값을 false 로 바꾸고, Supabase auth 설정 disable_signup 도 false 로 되돌린다.
 */
export const AI_BYOK_ONLY = true

export const AI_PAUSED_MESSAGE =
  'AI 기능은 고도화 작업 중입니다. 지금은 본인 Gemini API 키를 등록해야 쓸 수 있습니다.'
