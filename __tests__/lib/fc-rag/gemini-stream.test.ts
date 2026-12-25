/** 몰린 모델을 버리고 다음 모델로 넘어가는지 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GoogleGenAI } from '@google/genai'
import { AI_CONFIG } from '@/lib/ai-config'

const text = (t: string) => ({ candidates: [{ content: { parts: [{ text: t }] } }] })
async function* chunks(parts: string[], error?: Error) {
  for (const p of parts) yield text(p)
  if (error) throw error
}
const ask = { contents: [], config: {} }

/** 모델이 쉬고 있는지를 파일 안에 두어서 시험마다 새로 불러온다 */
async function setup(open: (model: string) => unknown) {
  vi.resetModules()
  const { streamGemini } = await import('@/lib/fc-rag/gemini-stream')
  const called: string[] = []
  const ai = { models: { generateContentStream: vi.fn(async (r: { model: string }) => { called.push(r.model); return open(r.model) }) } } as unknown as GoogleGenAI
  const run = async (signal?: AbortSignal) => {
    const out: string[] = []
    for await (const c of streamGemini(ai, ask, signal)) out.push(c === 'reset' ? 'reset' : c.candidates![0].content!.parts![0].text!)
    return out
  }
  return { run, called }
}

beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

const [FIRST, SECOND, THIRD] = [AI_CONFIG.gemini.primary, ...AI_CONFIG.gemini.backups]

describe('streamGemini', () => {
  it('첫 모델이 정상이면 그대로 내보낸다', async () => {
    const { run, called } = await setup(() => chunks(['가', '나']))
    expect(await run()).toEqual(['가', '나'])
    expect(called).toEqual([FIRST])
  })

  it('첫 모델이 응답을 시작하지 않으면 12초 뒤 다음 모델로 넘어간다', async () => {
    const { run, called } = await setup(m => (m === FIRST ? new Promise(() => {}) : chunks(['답'])))
    const got = run()
    await vi.advanceTimersByTimeAsync(11_900)
    expect(called).toEqual([FIRST])
    await vi.advanceTimersByTimeAsync(200)
    expect(await got).toEqual(['답'])
    expect(called).toEqual([FIRST, SECOND])
  })

  it('답을 보내다 끊기면 지우라고 알리고 다음 모델로 처음부터 다시 한다', async () => {
    const { run, called } = await setup(m => (m === THIRD ? chunks(['온전한 답']) : chunks(['반쪽'], new Error('Incomplete JSON segment at the end'))))
    expect(await run()).toEqual(['반쪽', 'reset', '반쪽', 'reset', '온전한 답'])
    expect(called).toEqual([FIRST, SECOND, THIRD])
  })

  it('몰린 모델은 5분 동안 맨 뒤로 보낸다', async () => {
    const { run, called } = await setup(m => (m === FIRST ? Promise.reject(Object.assign(new Error('high demand'), { status: 503 })) : chunks(['답'])))
    await run()
    await run()
    expect(called).toEqual([FIRST, SECOND, SECOND])
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1)
    await run()
    expect(called.at(-2)).toBe(FIRST)
  })

  it('키 오류는 다른 모델로 되풀이하지 않는다', async () => {
    const { run, called } = await setup(() => Promise.reject(Object.assign(new Error('UNAUTHENTICATED'), { status: 401 })))
    await expect(run()).rejects.toThrow('UNAUTHENTICATED')
    expect(called).toEqual([FIRST])
  })

  it('모두 실패하면 마지막 오류를 던진다', async () => {
    const { run, called } = await setup(() => Promise.reject(Object.assign(new Error('UNAVAILABLE'), { status: 503 })))
    await expect(run()).rejects.toThrow('UNAVAILABLE')
    expect(called).toEqual([FIRST, SECOND, THIRD])
  })

  it('사용자가 멈추면 다음 모델을 부르지 않는다', async () => {
    const stop = new AbortController()
    const { run, called } = await setup(() => { stop.abort(); return Promise.reject(new Error('fetch failed')) })
    await expect(run(stop.signal)).rejects.toThrow('fetch failed')
    expect(called).toEqual([FIRST])
  })
})
