/**
 * 질의 속 기준일(시점) 추출 — "2015년 6월 건축허가", "2012년 사용승인 아파트", "2016년 기준".
 *
 * 건물 점검·인허가 질의는 현행이 아니라 그 날짜에 시행 중이던 법령·별표·화재안전기준으로 답해야 한다.
 * 기준일이 잡히면 엔진은 현행 사전검색·fast-path 를 건너뛰고, 프롬프트에 기준일 조회 규칙을 싣는다.
 *
 * 오탐(개정 연도·판례 연도)을 줄이려고 날짜 바로 뒤에 시점 신호어가 오거나 질의에 '당시'가 있을 때만 잡는다.
 * "2023년 개정된 …", "2020년 판례" 같은 표현은 기준일이 아니다.
 */

export type DatePrecision = 'day' | 'month' | 'year'

export interface ReferenceDate {
  /** 조회에 쓸 날짜 YYYYMMDD — 월 단위면 그달 1일, 연 단위면 1월 1일 */
  ymd: string
  /** YYYY-MM-DD */
  iso: string
  precision: DatePrecision
  /** 질의 원문 표기 (예: "2015년 6월") */
  raw: string
  /** 날짜 뒤 시점 신호어 (예: "건축허가", "사용승인", "기준") */
  event?: string
}

// 날짜 뒤 0~8자 안에 오는 시점 신호어. 앞쪽 후보가 먼저 매칭되도록 긴 말을 앞에 둔다.
const EVENT_RE = /^[\s,에의은는도을를쯤경]{0,4}(?:[가-힣]{1,6}?\s?)??(건축허가|건축\s*허가|허가|착공|사용승인|사용검사|준공|완공|신축|증축|개축|재축|대수선|용도\s*변경|지어|지은|건축|설치|기준|당시|시행\s*중|적용|행위|계약|처분|위반|사고|발생|신고|취득|입주|점검|착수)/
// 날짜가 개정·판례 시점을 가리키는 경우는 기준일이 아니다
const NOT_REFERENCE_RE = /^[\s,에의]{0,3}(?:개정|제정|공포|시행된|판례|판결|결정|해석|선고|전부개정|일부개정)/

const pad2 = (n: number) => String(n).padStart(2, '0')

/** 한국 시각 기준 오늘 YYYYMMDD */
function todayKstYmd(now = Date.now()): string {
  return new Date(now + 9 * 3_600_000).toISOString().slice(0, 10).replace(/-/g, '')
}

interface DateHit { ymd: string; precision: DatePrecision; raw: string; end: number }

/** index 위치의 4자리 연도에서 시작해 연·월·일을 최대한 길게 읽는다 */
function readDateAt(query: string, index: number): DateHit | null {
  const year = parseInt(query.slice(index, index + 4), 10)
  const tail = query.slice(index + 4)

  const day = tail.match(/^\s*(?:년\s*|[.\-/]\s*)(\d{1,2})\s*(?:월\s*|[.\-/]\s*)(\d{1,2})(?!\d)\s*일?\.?/)
  if (day) {
    const mo = parseInt(day[1], 10)
    const d = parseInt(day[2], 10)
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return { ymd: `${year}${pad2(mo)}${pad2(d)}`, precision: 'day', raw: query.slice(index, index + 4 + day[0].length).trim(), end: index + 4 + day[0].length }
    }
  }
  const month = tail.match(/^\s*(?:년\s*(\d{1,2})\s*월|[.\-/]\s*(\d{1,2})(?![\d.\-/]))/)
  if (month) {
    const mo = parseInt(month[1] || month[2], 10)
    if (mo >= 1 && mo <= 12) {
      return { ymd: `${year}${pad2(mo)}01`, precision: 'month', raw: query.slice(index, index + 4 + month[0].length).trim(), end: index + 4 + month[0].length }
    }
  }
  const yearOnly = tail.match(/^\s*년도?/)
  if (yearOnly) {
    return { ymd: `${year}0101`, precision: 'year', raw: query.slice(index, index + 4 + yearOnly[0].length).trim(), end: index + 4 + yearOnly[0].length }
  }
  // "2016 기준"처럼 '년' 없이 쓴 연도 — 뒤에 신호어가 바로 올 때만 (아래 EVENT_RE 검사에서 걸러진다)
  if (/^\s/.test(tail)) {
    return { ymd: `${year}0101`, precision: 'year', raw: String(year), end: index + 4 }
  }
  return null
}

/**
 * 질의에서 기준일 후보를 찾는다 (최대 3개, 등장 순).
 * @param now 테스트용 현재 시각(ms)
 */
export function extractReferenceDates(query: string, now = Date.now()): ReferenceDate[] {
  const today = todayKstYmd(now)
  const hasDangsi = /당시/.test(query)
  const out: ReferenceDate[] = []
  const seen = new Set<string>()
  // 앞이 숫자·'제'면 제외: "제2015-23호"(고시번호), "법률 제12345호", 긴 일련번호
  const yearRe = /(?<![\d제])((?:19|20)\d{2})(?!\d)/g
  let m: RegExpExecArray | null
  while ((m = yearRe.exec(query)) !== null && out.length < 3) {
    const hit = readDateAt(query, m.index)
    if (!hit) continue
    const after = query.slice(hit.end)
    if (NOT_REFERENCE_RE.test(after)) continue
    const event = after.match(EVENT_RE)?.[1]?.replace(/\s+/g, '')
    // '년' 없이 쓴 맨 연도는 신호어가 있어야만 인정
    if (hit.raw === m[1] && !event) continue
    if (!event && !hasDangsi) continue
    if (hit.ymd >= today) continue
    // 올해 연도만 적은 "2026년 기준"은 대개 현행을 뜻한다 — 1월 1일 버전으로 돌리면 올해 개정을 놓친다
    if (hit.precision === 'year' && hit.ymd.slice(0, 4) === today.slice(0, 4)) continue
    if (seen.has(hit.ymd)) continue
    seen.add(hit.ymd)
    out.push({
      ymd: hit.ymd,
      iso: `${hit.ymd.slice(0, 4)}-${hit.ymd.slice(4, 6)}-${hit.ymd.slice(6, 8)}`,
      precision: hit.precision,
      raw: hit.raw,
      ...(event ? { event } : {}),
    })
    yearRe.lastIndex = hit.end
  }
  return out
}

export function hasReferenceDate(query: string): boolean {
  return extractReferenceDates(query).length > 0
}
