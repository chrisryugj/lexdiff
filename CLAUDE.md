# CLAUDE.md - LexDiff

## What This Is
한국 법령 비교 + AI 검색 시스템 (법제처 API + FC-RAG)

## 🔴 LLM 구성 (중요)
| 역할 | LLM | 경로 |
|------|-----|------|
| **Primary** | **테미스(Themis) — 맥미니 릴레이 (구독 Claude Sonnet + korean-law MCP)** | route.ts → relay-engine.ts `executeRelayRAGStream()` → `RELAY_URL`(Tailscale Funnel) `/law/query` SSE |
| Fallback | Gemini Flash | route.ts → engine.ts `executeGeminiRAGStream()` (relay 실패/타임아웃/BYOK 시) |
| 비활성 | GPT-5.4 (Hermes Agent API) | claude-engine.ts — `DISABLE_HERMES` 기본 비활성 (2026-04-13, 60s 타임아웃 이슈) |

- **릴레이(테미스)**: 맥미니 `~/workspace/lexdiff-relay` (launchd `com.lexdiff.relay`). Vercel `RELAY_URL`/`RELAY_TOKEN`은 sensitive — `vercel env pull` 시 빈값으로 옴 (꺼진 게 아님)
- 신뢰도 산정: relay/claude(텍스트 경로)는 `calcAnswerConfidence`, gemini는 `calcConfidenceDetailed` — 동일 철학·임계(70/45, 200자 플로어)
- 3개 엔진 모두 `universalFormat`(범용 출력 구조) 사용 — SPECIALIST[queryType]는 미사용(오분류 시 부적합 구조 강제 문제로 폐기)
- **Gemini 경로**: lexdiff가 `korean-law-mcp/tools/*` 핸들러를 **TypeScript 직접 import** (MCP X).
  - 등록 도구 수: **47개** — [tool-registry.ts](lib/fc-rag/tool-registry.ts)
  - 기준일(건축허가·착공·사용승인 등) 질의: [reference-date.ts](lib/fc-rag/reference-date.ts)가 날짜를 잡으면 현행 사전검색·fast-path·chain 도구를 끄고 `applicable_law`·`get_annexes(date)`·행정규칙 도구로 그날 시행 버전을 조회(3엔진 공통 프롬프트 `buildReferenceDateBlock`)
  - 핵심 도구 2개로 17개 결정문 도메인 통합: `search_decisions(domain)` / `get_decision_text(domain, id)`
  - 도메인: precedent/interpretation/tax_tribunal/customs/constitutional/admin_appeal/ftc/pipc/nlrc/acr/appeal_review/acr_special/school/public_corp/public_inst/treaty/english_law
  - 도메인 단일 진실 소스: [decision-domains.ts](lib/fc-rag/decision-domains.ts) — TTL/사이즈/프롬프트/필터 헬퍼 통합
- SSE 스트리밍: 중간 tool_call/tool_result 이벤트를 실시간 전달 → UI 진행상황 표시
- tool-adapter, tool-tiers, prompts, fast-path는 **양쪽 LLM이 공유**하는 인프라
- `inferComplexity` + `inferQueryType` + `detectDomain` → `buildSystemPrompt`로 전처리 파이프라인 구성
- **로그**: `logs/fc-rag-queries.jsonl` + `~/.hermes/logs/fc-rag-queries.jsonl` (대시보드 연동)

## Commands
```bash
npm run dev      # 개발 서버
npm run build    # 빌드
npm run lint     # 린트
```

## 🔴 컴포넌트 구조 (자주 혼동되는 부분)

### 판례 (Precedent) 관련
| 컴포넌트 | 역할 | 파일 |
|----------|------|------|
| `PrecedentResultList` | 검색 결과 리스트 화면 | search-result-view/PrecedentResultList.tsx |
| `PrecedentSection` | 법령 뷰어 하단 관련 판례 미니 목록 | precedent-section.tsx |
| `PrecedentDetailPanel` | 판례 상세 **사이드 패널** (판시사항/요지/전문) | precedent-section.tsx |
| LawViewer + `isPrecedent=true` | **판례 전문뷰** 모드 | law-viewer.tsx |

**흐름**: 검색 → PrecedentResultList → 클릭 → LawViewer(isPrecedent=true) → 하단에 PrecedentSection

### 모달 vs 뷰어
| 컴포넌트 | 용도 |
|----------|------|
| `reference-modal.tsx` | 참조 법령 팝업 (히스토리 스택) |
| `comparison-modal.tsx` | 법령 비교 팝업 (히스토리 스택) |
| `law-viewer.tsx` | **메인** 법령/판례 뷰어 (오케스트레이터) |

### law-viewer 하위 컴포넌트 (`components/law-viewer/`)
| 컴포넌트 | 역할 |
|----------|------|
| `law-viewer-action-buttons.tsx` | 액션 버튼 (비교/요약/위임법령/판례) |
| `law-viewer-sidebar.tsx` | 좌측 사이드바 (조문 목록/AI 관련 법령) |
| `law-viewer-single-article.tsx` | 단문 조회 본문 (헤더+본문+이력+판례) |
| `law-viewer-related-cases.tsx` | 판례 관련 심급 목록 |
| `law-viewer-ordinance-actions.tsx` | 조례 전용 액션 버튼 |

### law-viewer 관련 훅 (`hooks/`)
| 훅 | 역할 |
|----|------|
| `use-law-viewer-modals.ts` | 외부 법령/별표 모달 관리 |
| `use-law-viewer-three-tier.ts` | 위임법령 데이터 |
| `use-law-viewer-admin-rules.ts` | 행정규칙 데이터 |
| `use-law-viewer-precedents.ts` | 관련 판례 데이터 |
| `use-related-precedent-cases.ts` | 판례 관련 심급 검색 |

## 🔴 핵심 규칙

1. **링크 생성**: `lib/unified-link-generator.ts` (직접 regex 금지)
2. **JO 코드**: `"제38조"` → `"003800"` (`lib/law-parser.ts`)
3. **SSE 버퍼**: 루프 후 잔여 처리 필수
4. **모바일 onClick**: async 금지 → `.then().catch()`

## Tech Stack
Next.js 16, React 19, TypeScript 5, Tailwind v4, shadcn/ui, korean-law-mcp

## 상세 문서
| 문서 | 내용 |
|------|------|
| [05-RAG_ARCHITECTURE](important-docs/05-RAG_ARCHITECTURE.md) | FC-RAG 파이프라인, SSE, Claude CLI/Bridge, Gemini 폴백 |
| [09-COMPONENT_ARCHITECTURE](important-docs/09-COMPONENT_ARCHITECTURE.md) | 컴포넌트 구조, AI 검색, 데이터 흐름 |
| [17-SYSTEM_CURRENT_STATE](important-docs/17-SYSTEM_CURRENT_STATE.md) | 시스템 전체 현황, API 라우트, 기술스택 |
| [07-LEGAL_DATA_API_GUIDE](important-docs/07-LEGAL_DATA_API_GUIDE.md) | 판례/해석례 API |
| [03-JSON_TO_HTML_FLOW](important-docs/03-JSON_TO_HTML_FLOW.md) | 법령 뷰어 렌더링 |
