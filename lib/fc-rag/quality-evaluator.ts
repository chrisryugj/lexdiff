/**
 * RAG 응답 품질 평가기 (Bridge quality-evaluator.mjs 포팅)
 *
 * 도구 사용, 인용, 답변 품질을 0-100점으로 평가하여
 * pass/marginal/fail 분류.
 */

import type { ToolCallResult } from './tool-adapter'

export type QualityLevel = 'pass' | 'marginal' | 'fail'

export interface QualityResult {
  score: number
  level: QualityLevel
  warnings: string[]
}

// ── 증거 도구 세트 ──

const EVIDENCE_TOOLS = new Set([
  // Retrieval
  'get_law_text', 'get_batch_articles', 'get_article_detail', 'get_three_tier',
  'get_ordinance', 'get_article_with_precedents',
  'get_admin_rule', 'get_annexes', 'get_article_history', 'get_law_tree',
  'get_law_history',
  'compare_old_new',
  // 기준일(시점) 조회 — 빠지면 당시 조문·버전을 근거로 한 답이 "도구 미호출 인용"으로 강등된다
  'applicable_law', 'get_historical_law', 'search_historical_law',
  // Search
  'search_law', 'search_ordinance',
  'search_ai_law', 'search_all', 'advanced_search', 'find_similar_precedents',
  'search_admin_rule',
  // Unified decisions (17 domains)
  'search_decisions', 'get_decision_text',
  // Chain
  'chain_full_research', 'chain_dispute_prep', 'chain_procedure_detail',
  'chain_action_basis', 'chain_law_system', 'chain_amendment_track',
  'chain_ordinance_compare',
])

// ── 정규식 패턴 ──

const CITATION_PATTERN = /(?:「[^」]+」|[\w가-힣]+법)\s*제\d+조/g
const ARTICLE_REF_PATTERN = /제\d+조/g
const LAW_NAME_PATTERN = /(?:「[^」]+」|[\w가-힣]+법(?:\s|$))/g
const ANSWER_FAILURE_PATTERN = /추출[이가은]\s*(?:반복\s*)?실패|직접\s*추출|검색\s*결과\s*없음|조회되지\s*않/

// ── 현행성 백스톱 패턴 ──
// 도구 결과에 "연혁/시행예정/구법령명" 위험 마커가 있는데(=과거·미시행 버전을 실제로
// 끌어옴) 답변이 현행성을 한 마디도 언급하지 않으면, 모델이 과거 본문을 현행처럼 단정한
// 것으로 보고 marginal 로 강등한다. 정상 현행 조회에 늘 붙는 'ℹ️ 조회기준일'은 제외.
const CURRENCY_RISK_MARKER = /⚠️|시행\s?예정|미시행|연혁|과거\s?버전|구\s?법령명|특정\s?시행일자/
const CURRENCY_ACK_PATTERN = /시행일|시행\s?예정|현행|연혁|과거\s?버전|구\s?법/

/**
 * RAG 응답 품질 평가
 *
 * @param toolResults - 호출된 도구 결과 목록
 * @param answerText - LLM 최종 답변
 */
export function evaluateResponseQuality(
  toolResults: ToolCallResult[],
  answerText: string,
): QualityResult {
  const warnings: string[] = []

  // 증거 도구 카운트 (chain 도구는 내부에서 3-5개 도구를 실행하므로 가중치 부여)
  const toolsCalled = toolResults.map(t => t.name)
  const chainCount = toolsCalled.filter(t => t.startsWith('chain_') && EVIDENCE_TOOLS.has(t)).length
  const regularCount = toolsCalled.filter(t => !t.startsWith('chain_') && EVIDENCE_TOOLS.has(t)).length
  const retrievalCount = regularCount + chainCount
  const weightedToolCount = regularCount + (chainCount * 2)
  const hasSuccessfulResults = toolResults.some(t => !t.isError && t.result.length > 100)

  // 인용 카운트
  const citationCount = answerText.match(CITATION_PATTERN)?.length || 0
  const articleRefCount = answerText.match(ARTICLE_REF_PATTERN)?.length || 0
  const lawNameCount = answerText.match(LAW_NAME_PATTERN)?.length || 0

  // ── 점수 계산 (100점 만점) ──

  // Tool Score (0-30): 증거 도구당 10점 (chain 도구는 2배 가중)
  const toolScore = Math.min(weightedToolCount * 10, 30)

  // Content Score (0-30): 실제 검색 결과 유무
  let contentScore = 0
  if (hasSuccessfulResults) {
    contentScore = 30
  } else if (answerText.length > 200) {
    contentScore = 15
  }

  // 답변에서 추출 실패 패턴 감지 → 반감 패널티
  if (ANSWER_FAILURE_PATTERN.test(answerText) && contentScore > 0) {
    contentScore = Math.floor(contentScore / 2)
    warnings.push('답변에서 추출 실패 패턴 감지')
  }

  // Citation Score (0-25): 「법령명」 제N조 인용당 5점
  const citationScore = Math.min(citationCount * 5, 25)

  // Answer Score (0-15): 제N조 + 「…」 참조당 3점
  const answerScore = Math.min((articleRefCount + lawNameCount) * 3, 15)

  let score = toolScore + contentScore + citationScore + answerScore

  // ── 도구 미호출 + 인용 존재 = 학습 데이터 기반 인용(환각/개정 전 법령) 의심 ──
  // 과거 memory bypass(인용 3개 이상이면 marginal 보장)는 개정 전 법령을 그럴듯하게
  // 인용한 답변을 통과시키는 구멍이라 제거. 도구 근거 없는 인용은 fail로 강등.
  if (retrievalCount === 0 && citationCount > 0) {
    score = Math.min(score, 25)
    warnings.push('도구 미호출 상태의 인용 — 학습 데이터 기반(개정 전 법령 가능성) 의심')
  }

  // ── 현행성 백스톱 ──
  // 도구 결과에 연혁/시행예정/구법령명 위험 마커가 있는데 답변이 현행성을 전혀 언급하지
  // 않으면 → 과거 본문을 현행처럼 단정한 의심. marginal 이하로 캡 + 경고(→캐시 저장 차단).
  // mcp 4.7+ search_law가 현행 결과에 참고용으로 병기하는 🔜 시행예정 라인은 "위험 버전을
  // 실제로 끌어온 것"이 아니므로 마커 스캔에서 제외 (미제외 시 개정 대기 법령 전반이 오탐).
  const toolText = toolResults
    .map(t => t.result.split('\n').filter(l => !l.trimStart().startsWith('🔜')).join('\n'))
    .join('\n')
  if (CURRENCY_RISK_MARKER.test(toolText) && !CURRENCY_ACK_PATTERN.test(answerText)) {
    score = Math.min(score, 50)
    warnings.push('현행성 라벨 미반영 — 연혁/시행예정 버전을 현행으로 단정했을 가능성 (현행 여부 명시 권장)')
  }

  // ── 레벨 판정 ──
  const level: QualityLevel = score >= 55 ? 'pass' : score >= 30 ? 'marginal' : 'fail'

  if (level === 'fail') {
    warnings.push(`품질 평가 실패 (${score}점): 법적 근거 부족`)
  } else if (level === 'marginal') {
    warnings.push(`품질 경고 (${score}점): 추가 법적 근거 권장`)
  }

  return { score, level, warnings }
}
