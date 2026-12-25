/**
 * Gemini 한 턴 스트리밍. 모델이 몰려 있으면 다음 모델로 그 턴을 처음부터 다시 한다.
 *
 * 몰린 모델은 503 을 내거나, 응답을 시작하지 않은 채 매달리거나, 답을 보내다가 503 으로 끊는다.
 * 답을 보내다가 끊기면 SDK 는 "Incomplete JSON segment at the end" 를 던진다.
 */
import type { Content, GenerateContentConfig, GenerateContentResponse, GoogleGenAI } from '@google/genai'
import { AI_CONFIG } from '@/lib/ai-config'

/** 첫 조각을 기다리는 시간. 마지막 모델은 더 기다린다 */
const FIRST_MS = 12_000
const LAST_FIRST_MS = 30_000
/** 답이 오다가 이만큼 멈추면 끊긴 것으로 본다 */
const GAP_MS = 20_000
/** 몰린 모델은 이 시간 동안 맨 뒤로 보낸다 */
const REST_MS = 5 * 60_000

const restUntil = new Map<string, number>()

/** 쉬는 모델은 뒤로 보낸다. 모두 쉬고 있으면 원래 순서와 같다 */
function modelsInOrder(now = Date.now()): string[] {
  const all = [...new Set([AI_CONFIG.gemini.primary, ...AI_CONFIG.gemini.backups])]
  const resting = (m: string) => (restUntil.get(m) ?? 0) > now
  return [...all.filter(m => !resting(m)), ...all.filter(resting)]
}

/** 다른 모델로 다시 해 볼 만한 오류인지. 키 오류나 잘못된 요청은 모델을 바꿔도 같다 */
export function isBusyError(e: unknown): boolean {
  const { status, message } = e as { status?: number; message?: string }
  if (status) return status === 404 || status === 429 || status >= 500
  return /\b(429|500|502|503|504)\b|UNAVAILABLE|RESOURCE_EXHAUSTED|overloaded|Incomplete JSON|타임아웃|fetch failed|terminated|ECONNRESET/i.test(String(message ?? e))
}

function within<T>(promise: Promise<T>, ms: number, model: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Gemini API 타임아웃 (${model}, ${ms}ms)`)), ms)
  })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

/** 조각을 그대로 내보낸다. 'reset' 은 지금까지 내보낸 조각을 버리라는 뜻 */
export async function* streamGemini(
  ai: GoogleGenAI,
  request: { contents: Content[]; config: GenerateContentConfig },
  signal?: AbortSignal,
): AsyncGenerator<GenerateContentResponse | 'reset'> {
  const models = modelsInOrder()
  for (const [i, model] of models.entries()) {
    const last = i === models.length - 1
    const attempt = new AbortController()
    const stop = () => attempt.abort()
    signal?.addEventListener('abort', stop, { once: true })
    let sent = false
    try {
      const wait = last ? LAST_FIRST_MS : FIRST_MS
      const stream = await within(ai.models.generateContentStream({ model, ...request, config: { ...request.config, abortSignal: attempt.signal } }), wait, model)
      const chunks = stream[Symbol.asyncIterator]()
      for (;;) {
        const next = await within(chunks.next(), sent ? GAP_MS : wait, model)
        if (next.done) return
        sent = true
        yield next.value
      }
    } catch (e) {
      if (signal?.aborted || !isBusyError(e)) throw e
      restUntil.set(model, Date.now() + REST_MS)
      if (last) throw e
      console.warn(`[gemini] ${model} 응답 실패, ${models[i + 1]} 로 다시 시도:`, String((e as Error).message).slice(0, 120))
      if (sent) yield 'reset'
    } finally {
      signal?.removeEventListener('abort', stop)
      attempt.abort()
    }
  }
}
