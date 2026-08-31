/**
 * 릴레이 상류(Claude CLI) 인증 장애가 '정상 답변'으로 새는 회귀 방지.
 *
 * 사용자 보고(2026-08-31): AI 답변 본문에 그대로
 * "Failed to authenticate: OAuth session expired and could not be refreshed" 가 출력됐다.
 *
 * 원인: 릴레이는 상류 실패를 HTTP 200 + SSE done{answer} 로 흘린다. relay-engine 이
 * 내용을 보지 않고 답변으로 받아 (1) 6시간 캐시에 박고 (2) route.ts 의 handled=true 로
 * Gemini 폴백까지 건너뛰었다. → done.answer 를 검사해 에러로 승격한다.
 *
 * 실측 근거: ~/.claude/creds-keeper.log
 *   [08:37:17] canonical=file (-181m left) file=y keychain=n
 *   [08:37:17] refresh HTTP 400 {"error":"invalid_grant","error_description":"Refresh token expired"}
 */

import { describe, it, expect } from 'vitest'
import { isUpstreamFailureAnswer } from '@/lib/fc-rag/relay-engine'

describe('isUpstreamFailureAnswer — 상류 장애 문구 판별', () => {
  it('실제 보고된 OAuth 만료 문구를 상류 장애로 잡는다 (재현)', () => {
    expect(isUpstreamFailureAnswer(
      'Failed to authenticate: OAuth session expired and could not be refreshed'
    )).toBe(true)
  })

  it.each([
    ['Invalid API key · Please run /login', 'API 키 무효'],
    ['Your credit balance is too low to access the API.', '크레딧 소진'],
    ['Failed to authenticate: OAuth token expired', 'OAuth 토큰 만료'],
  ])('%s → 상류 장애 (%s)', (answer) => {
    expect(isUpstreamFailureAnswer(answer)).toBe(true)
  })

  it('정상 법령답변은 통과시킨다 (오탐 방지)', () => {
    const real = [
      '## 결론',
      '임상시험용 의약품의 표시기재는 「약사법」 제56조 및 「의약품 등의 안전에 관한 규칙」에 따른다.',
      '',
      '## 근거 법령',
      '- 「약사법」 제56조 (시행일 2026-01-01)',
    ].join('\n')
    expect(isUpstreamFailureAnswer(real)).toBe(false)
  })

  it('본문에서 인증 실패를 "설명"하는 긴 정상 답변은 오탐하지 않는다', () => {
    const explains = [
      '## 결론',
      '전자서명 인증서가 만료된 경우의 처리에 관한 질의다. Failed to authenticate 같은 오류 문구는',
      '시스템 로그에 남으며, 「전자서명법」 제12조에 따라 인증서 갱신 절차를 따라야 한다.',
      'x'.repeat(500),
    ].join('\n')
    expect(isUpstreamFailureAnswer(explains)).toBe(false)
  })

  it('빈 답변은 상류 장애로 보지 않는다 (기존 "답변 미수신" 경로가 처리)', () => {
    expect(isUpstreamFailureAnswer('')).toBe(false)
  })
})
