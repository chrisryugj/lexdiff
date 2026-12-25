import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase/server', () => ({ createSupabaseServiceClient: vi.fn() }))

import { categorizeError } from '@/lib/ai-telemetry'

describe('categorizeError', () => {
  it('withTimeout 이 던지는 한글 문구를 timeout 으로 집계', () => {
    expect(categorizeError(new Error('Gemini API 타임아웃 (45000ms)'))).toBe('timeout')
  })

  it('거절된 키는 auth 로 집계', () => {
    expect(categorizeError('{"error":{"code": 401,"message":"The bound service account is deleted or disabled."}}')).toBe('auth')
    expect(categorizeError('{"error":{"code":400,"message":"API key not valid. Please pass a valid API key."}}')).toBe('auth')
  })

  it('503 은 model_503, 모르는 오류는 unknown', () => {
    expect(categorizeError('503 UNAVAILABLE')).toBe('model_503')
    expect(categorizeError('something else')).toBe('unknown')
  })
})
