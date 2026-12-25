/**
 * AI 모델 설정 중앙화
 *
 * 모든 Gemini 모델 이름을 한 곳에서 관리.
 * 환경변수로 오버라이드 가능.
 */
export const AI_CONFIG = {
  gemini: {
    /** FC-RAG 엔진 등 주요 추론용. 3.8-flash 는 2026-10-28 부터 과부하로 대부분 응답하지 않아 맨 뒤로 보냈다 */
    primary: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    /** primary 가 몰려 응답하지 않을 때 차례로 쓰는 모델 */
    backups: ['gemini-3.1-flash-lite', 'gemini-3.8-flash'],
    /** 조례 벤치마크, 분석 등 범용 */
    standard: process.env.GEMINI_STANDARD_MODEL || 'gemini-3.5-flash-lite',
    /** 요약, 별표 변환, 분류 등 경량 작업용 */
    lite: process.env.GEMINI_LITE_MODEL || 'gemini-3.1-flash-lite',
  },
} as const
