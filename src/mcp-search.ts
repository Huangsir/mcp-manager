/**
 * The matcher behind `mcp_search`, proactive registration, and the `query` of
 * `mcp_load`.
 *
 * All three share one tokenizer, one stemmer, and one BM25 ranking:
 *
 * - **A tool is its name, title, and description.** That is the text a query
 *   is compared with; nothing else about a tool is searchable.
 * - **A query is its words.** A tool matches when at least one word of the
 *   query occurs in it, so a query need not name a tool exactly.
 * - **An English word is its stem.** `issues` finds `issue` and `searching`
 *   finds `search`, because both sides are reduced to the stem their forms
 *   share (Porter2). A word still matches by its beginning: `git` finds
 *   `github`.
 * - **Chinese matches by consecutive characters.** A run of characters is cut
 *   into its overlapping two- and three-character pieces, which stand in for
 *   words where there are no spaces to split on.
 * - **Order is BM25.** A word few tools carry is worth more than one they all
 *   carry, a word in the name is worth more than one in the description, and
 *   a short text is worth more than a long one carrying the same word. The
 *   ranking is lexical and offline: no embedding, no network.
 * - **A row description can lift its own tools (`matchServerTools`).** When a
 *   query matches a server row's description, the English words of that
 *   description that the query itself does not carry, and that occur in a
 *   visible tool's name, are scored as a half-weight expansion for that row's
 *   tools only. `mcp_search` and proactive registration use this; `mcp_load`'s
 *   `query` reads no description (its server is already named), so a tool that
 *   `mcp_search` lists through a row description may not match `mcp_load` for
 *   the same query.
 * - **HTTP(S) links are trimmed in discovery (`matchServerTools`).** Each valid
 *   link contributes its hostname without the last domain label (single-label
 *   and IP hosts stay intact) plus its path; scheme, credentials, port, query,
 *   and fragment are ignored. `mcp_load`'s `query` keeps raw text.
 *
 * This module is host-only. `mcp-optimize.ts` also feeds the browser bundle
 * (`MCP_OPTIMIZE_DEFAULTS`), so the search lives apart to keep its word lists
 * and the stemmer out of `lib/client.js`.
 *
 * Everything here is pure.
 *
 * @module dsh-mcp-manager/mcp-search
 */

import stemmer from 'wink-porter2-stemmer'
import type { PolicyTool } from './mcp-optimize.ts'

/**
 * One token as the matcher compares it.
 */
interface Token {
  /** The token as the tokenizer cut it. */
  readonly text: string
  /**
   * What the token shares with its other forms. A run of Chinese characters
   * is its own stem; a word in Latin letters is reduced to its Porter2 stem.
   */
  readonly stem: string
}

/**
 * One word or one run of Chinese characters: a stretch of letters and digits
 * with nothing else inside it, or a stretch of Chinese characters. Punctuation,
 * symbols, and whitespace all separate them, and so does a change between the
 * two scripts.
 */
const WORD: RegExp = /\p{Script=Han}+|[^\s\p{P}\p{S}\p{Script=Han}]+/gu

/**
 * Cut one run of Chinese characters into its overlapping two- and
 * three-character pieces.
 *
 * Chinese writes no spaces, so the pieces stand in for its words: `搜索工具`
 * becomes 搜索, 索工, 工具, 搜索工, 索工具, and a description carrying `搜索工具`
 * or `工具` shares pieces with it while one carrying only `搜索` shares fewer.
 * A run of a single character has no neighbour and stays itself.
 * @param run - one run of Chinese characters.
 * @returns every piece of two and of three consecutive characters, in order.
 */
function chinesePieces(run: string): string[] {
  const chars = [...run]
  if (chars.length < 2) return chars
  const pieces: string[] = []
  for (let size = 2; size <= 3; size++) {
    for (let start = 0; start + size <= chars.length; start++) {
      pieces.push(chars.slice(start, start + size).join(''))
    }
  }
  return pieces
}

/**
 * Split one text into the tokens a query and a tool are compared by.
 *
 * Identifier spellings read as their words, so `readMcpToolsCache` and
 * `create_issue` are searchable as "mcp tools" and "issue": a lower-case
 * letter or digit followed by a capital starts a new word, and so does a
 * capital run followed by a capital-plus-lower-case word (`MCPTool`). A run
 * of Chinese characters is cut into {@link chinesePieces}; English stop words
 * ({@link STOP_WORDS}) are dropped, and every word that remains carries its
 * {@link Token.stem}.
 * @param text - the raw text: a query, a tool name, a title, or a description.
 * @returns the tokens in order, empty for text that has no word in it.
 */
function tokenize(text: string): Token[] {
  const spaced = text
    .normalize('NFKC')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
  const tokens: Token[] = []
  for (const match of spaced.matchAll(WORD)) {
    const word = match[0]
    if (isHan(word)) tokens.push(...chinesePieces(word).map(piece => ({ text: piece, stem: piece })))
    else if (!STOP_WORDS.has(word)) tokens.push({ text: word, stem: stemmer(word) })
  }
  return tokens
}

/**
 * The tokens one query is made of.
 * @param query - the model's query text.
 * @returns each distinct spelling once, so a repeated word counts once. Two
 *   spellings of one word (`log`, `logs`) stay two tokens on purpose: each
 *   keeps its own beginning, so `log logs` finds `login` either way round.
 */
function queryTokens(query: string): readonly Token[] {
  const distinct = new Map<string, Token>()
  for (const token of tokenize(query)) distinct.set(token.text, token)
  return [...distinct.values()]
}

/**
 * The English stop words a query and a tool text are both read without: the
 * NLTK English list, as `bm25s` ships it (`STOPWORDS_EN_PLUS`), minus its 26
 * forms with an apostrophe (`don't`, `you've`, …), which the tokenizer above
 * can never produce because an apostrophe separates words.
 *
 * They matter because a match needs only one word of the query: left in, the
 * "for" of "search for issues" would list every tool whose text has a "for".
 * @see https://github.com/xhluca/bm25s/blob/main/bm25s/stopwords.py
 */
const STOP_WORDS: ReadonlySet<string> = new Set(`
  a about above after again against ain all am an and any
  are aren as at be because been before being below between both
  but by can couldn d did didn do does doesn doing don
  down during each few for from further had hadn has hasn have
  haven having he her here hers herself him himself his how i
  if in into is isn it its itself just ll m ma
  me mightn more most mustn my myself needn no nor not now
  o of off on once only or other our ours ourselves out
  over own re s same shan she should shouldn so some such
  t than that the their theirs them themselves then there these they
  this those through to too under until up ve very was wasn
  we were weren what when where which while who whom why will
  with won wouldn y you your yours yourself yourselves
`.trim().split(/\s+/))

/**
 * Whether a token carries a Chinese character.
 * @param token - one token.
 * @returns true for a token cut out of a run of Chinese characters.
 */
function isHan(token: string): boolean {
  return /\p{Script=Han}/u.test(token)
}

/**
 * Whether one query token matches one tool token.
 *
 * Chinese tokens match only themselves. A query word in Latin letters matches
 * a tool word with the same stem — `issues` finds `issue` — or one of which
 * it is the beginning: `search` finds `searching`, and `git` finds `github`.
 * The beginning rule is one way only — a tool's `add` must not turn up for
 * "address" — and a query word shorter than {@link MIN_PREFIX_LENGTH} matches
 * only by its stem, because a fragment such as the `e` and `g` of "e.g." is
 * the beginning of far too many words to stand for any of them.
 * @param queryToken - one token of the query.
 * @param toolToken - one token of a tool's text.
 * @returns true when the two tokens count as the same word.
 */
function tokenMatches(queryToken: Token, toolToken: Token): boolean {
  if (queryToken.stem === toolToken.stem) return true
  if (queryToken.text.length < MIN_PREFIX_LENGTH || isHan(queryToken.text) || isHan(toolToken.text)) return false
  return toolToken.text.startsWith(queryToken.text)
}

/** How many letters a query word needs before it may stand for a longer tool word. */
const MIN_PREFIX_LENGTH = 3

/** BM25's term-frequency saturation and length normalisation, at their usual values. */
const BM25_K1 = 1.5
const BM25_B = 0.75

/**
 * How much one token counts for in each field of a tool.
 *
 * A tool is compared as one text, and these weights keep the order a reader
 * expects: the same word is worth most in a tool's name, less in its title,
 * and least in its description.
 */
const FIELD_WEIGHTS = { name: 4, title: 2, description: 1 } as const

/** One tool, cut into the tokens BM25 scores it by. */
interface ToolIndex {
  /** Each distinct token, with how many times, field-weighted, the tool carries it. */
  readonly tokens: readonly (readonly [token: Token, count: number])[]
  /** The tool's field-weighted token count, which BM25 normalises by. */
  readonly length: number
}

/**
 * Index one tool for scoring.
 * @param tool - the candidate tool.
 * @returns its weighted token occurrences and its weighted length.
 */
function indexTool(tool: PolicyTool): ToolIndex {
  const counted = new Map<string, { readonly token: Token; count: number }>()
  let length = 0
  const fields: readonly [text: string, weight: number][] = [
    [tool.name, FIELD_WEIGHTS.name],
    [tool.title ?? '', FIELD_WEIGHTS.title],
    [tool.description ?? '', FIELD_WEIGHTS.description],
  ]
  for (const [text, weight] of fields) {
    for (const token of tokenize(text)) {
      const seen = counted.get(token.text)
      if (seen === undefined) counted.set(token.text, { token, count: weight })
      else seen.count += weight
      length += weight
    }
  }
  const tokens = [...counted.values()].map(({ token, count }) => [token, count] as const)
  return { tokens, length }
}

/**
 * How often one query token occurs in an indexed tool.
 * @param index - the tool's index.
 * @param token - one token of the query.
 * @returns the field-weighted count over every tool token it matches, 0 when none does.
 */
function frequency(index: ToolIndex, token: Token): number {
  let total = 0
  for (const [candidate, count] of index.tokens) {
    if (tokenMatches(token, candidate)) total += count
  }
  return total
}

/**
 * Whether one text is a blank query: nothing in it but whitespace.
 * @param query - the model's query text.
 * @returns true when the query asks for no narrowing at all.
 */
function isBlank(query: string): boolean {
  return query.trim() === ''
}

/**
 * Match one query against a list of tools, ranking them by BM25.
 *
 * A tool matches when at least one query token occurs in its name, title, or
 * description. Its score is the BM25 sum over the query tokens it carries: a
 * token few tools carry is worth more than one they all carry, a token in the
 * name is worth more than one in the description, and a short text is worth
 * more than a long one carrying the same token. Ties are left in the list's
 * own order, so the same query always pages the same way.
 *
 * A blank query keeps every tool. A query that has words but none that count
 * (only English stop words, or only punctuation) keeps none: it was an attempt
 * to narrow, so widening it to everything would be the opposite of the ask.
 * @param tools - the tools the policy currently admits, in their own order.
 * @param query - the model's query; blank keeps every tool.
 * @returns the matching tools, most relevant first.
 */
export function matchTools<T extends PolicyTool>(tools: readonly T[], query: string): readonly T[] {
  if (isBlank(query)) return tools
  const tokens = queryTokens(query)
  if (tokens.length === 0) return []
  const indexed = tools.map(tool => ({ tool, entry: indexTool(tool) }))
  const averageLength = indexed.reduce((sum, { entry }) => sum + entry.length, 0) / indexed.length
  if (averageLength === 0) return []
  // How rare each query token is: the fewer tools carry it, the more a match
  // with it says. The `+ 1` keeps the weight positive for a token every tool
  // carries, which then simply adds little to the order.
  const weighed = tokens.map((token) => {
    const carriers = indexed.filter(({ entry }) => frequency(entry, token) > 0).length
    return { token, weight: Math.log(1 + (indexed.length - carriers + 0.5) / (carriers + 0.5)) }
  })
  const scored: { readonly tool: T; readonly index: number; readonly score: number }[] = []
  indexed.forEach(({ tool, entry }, index) => {
    const score = scoreTokens(entry, weighed, averageLength)
    if (score > 0) scored.push({ tool, index, score })
  })
  scored.sort((left, right) => right.score - left.score || left.index - right.index)
  return scored.map(entry => entry.tool)
}

/**
 * The BM25 score of one indexed text under weighted query tokens.
 *
 * BM25 adds up over the tokens, so a tool's query score and its expansion
 * score can be taken separately on the same index and summed.
 * @param entry - the indexed text.
 * @param weighed - each token with how rare it is among the candidates.
 * @param averageLength - the candidates' field-weighted average length.
 * @returns the sum over the tokens the text carries, 0 when it carries none.
 */
function scoreTokens(
  entry: ToolIndex,
  weighed: readonly { readonly token: Token; readonly weight: number }[],
  averageLength: number,
): number {
  let score = 0
  for (const { token, weight } of weighed) {
    const occurrences = frequency(entry, token)
    if (occurrences === 0) continue
    score += weight * occurrences * (BM25_K1 + 1)
      / (occurrences + BM25_K1 * (1 - BM25_B + BM25_B * entry.length / averageLength))
  }
  return score
}

/**
 * Whether one tool matches a query, for callers that only need the predicate.
 * @param tool - the candidate tool.
 * @param query - the model's query; blank matches everything, and a query with
 *   no word that counts matches nothing.
 * @returns true when at least one query token occurs in the tool's text —
 *   exactly the tools {@link matchTools} lists.
 */
export function toolMatchesQuery(tool: PolicyTool, query: string): boolean {
  if (isBlank(query)) return true
  const tokens = queryTokens(query)
  if (tokens.length === 0) return false
  const indexed = indexTool(tool)
  return tokens.some(token => frequency(indexed, token) > 0)
}

/**
 * One server row's visible tools, with the description its row carries.
 */
export interface ServerToolGroup<T extends PolicyTool> {
  /** The row description as the user wrote it; absent when the row has none. */
  readonly description?: string
  /** The tools the row's rules and the annotation policy leave visible. */
  readonly tools: readonly T[]
}

/** How much of its BM25 score a description word adds to a tool. */
const DESCRIPTION_EXPANSION_WEIGHT = 0.5

/** Characters that terminate a URL token inside prose. */
const URL_STOP = /[\s<>"`“”‘’「」【】（），。！？；、：]/

/**
 * Keep host and path cues for discovery without scoring URL metadata such as
 * `page-id` or matching the domain suffix `net` against `network`.
 * @param text - the original query or conversation excerpt.
 * @returns a copy for scoring only. Invalid links keep their original text.
 */
function normalizeQueryUrls(text: string): string {
  const scheme = /https?:\/\//gi
  let out = ''
  let cursor = 0
  while (true) {
    scheme.lastIndex = cursor
    const match = scheme.exec(text)
    if (match === null) return cursor === 0 ? text : out + text.slice(cursor)
    const start = match.index
    out += text.slice(cursor, start)
    let end = start + match[0].length
    let parens = 0
    while (end < text.length) {
      const ch = text[end]!
      if (URL_STOP.test(ch)) break
      if (ch === ',' && /^,https?:\/\//i.test(text.slice(end, end + 9))) break
      if (ch === '(') parens++
      else if (ch === ')') {
        if (parens === 0) break
        parens--
      }
      end++
    }
    const candidate = text.slice(start, end)
    try {
      const url = new URL(candidate)
      const host = url.hostname.replace(/\.+$/, '')
      const lastDot = host.lastIndexOf('.')
      const domain = lastDot < 0 || /^\d+\.\d+\.\d+\.\d+$/.test(host) ? host : host.slice(0, lastDot)
      let pathname = url.pathname
      try {
        pathname = decodeURI(pathname)
      } catch {
        // Keep the raw pathname when percent-encoding is malformed.
      }
      out += ` ${domain} ${pathname} `
    } catch {
      out += candidate
    }
    cursor = end
  }
}

/**
 * Rank the tools of several server rows, letting a row description lift its
 * own tools.
 *
 * For queries without HTTP(S) links and without a description that counts,
 * this is {@link matchTools} over the same tools in the same order. A row whose
 * description carries a query word is
 * selected, and the English words of that description become an expansion
 * when the query itself matches none of them and one of the row's visible
 * tool names carries the word: each tool then scores its query score plus
 * {@link DESCRIPTION_EXPANSION_WEIGHT} times its expansion score, both taken
 * on one index of every candidate so the two share their scale. An expansion
 * never reaches another row, and the server's name is never read.
 * @param groups - one entry per row, its visible tools in order.
 * @param query - the model's query; blank keeps every tool.
 * @returns the matching tools, most relevant first.
 */
export function matchServerTools<T extends PolicyTool>(
  groups: readonly ServerToolGroup<T>[],
  query: string,
): readonly T[] {
  const flat: { readonly tool: T; readonly group: number }[] = []
  groups.forEach((group, index) => {
    for (const tool of group.tools) flat.push({ tool, group: index })
  })
  if (isBlank(query)) return flat.map(entry => entry.tool)
  const tokens = queryTokens(normalizeQueryUrls(query))
  if (tokens.length === 0 || flat.length === 0) return []
  const indexed = flat.map(({ tool }) => indexTool(tool))
  const averageLength = indexed.reduce((sum, entry) => sum + entry.length, 0) / indexed.length
  if (averageLength === 0) return []
  const weights = new Map<string, number>()
  /** How rare one token is among every candidate, cached by spelling. */
  const weigh = (token: Token): number => {
    const cached = weights.get(token.text)
    if (cached !== undefined) return cached
    const carriers = indexed.filter(entry => frequency(entry, token) > 0).length
    const weight = Math.log(1 + (indexed.length - carriers + 0.5) / (carriers + 0.5))
    weights.set(token.text, weight)
    return weight
  }
  const weighings = tokens.map(token => ({ token, weight: weigh(token) }))
  /** Each row's expansion words with their weight, empty for a row without one. */
  const expansions: { readonly token: Token; readonly weight: number }[][] = groups.map(() => [])
  const scored = indexed.map(entry => scoreTokens(entry, weighings, averageLength))
  groups.forEach((group, index) => {
    if (group.description === undefined || group.tools.length === 0) return
    const descriptionTokens = queryTokens(group.description)
    if (!descriptionTokens.some(token => tokens.some(query => tokenMatches(query, token)))) return
    const distinctNames = new Map<string, Token>()
    for (const tool of group.tools) {
      for (const token of tokenize(tool.name)) distinctNames.set(token.text, token)
    }
    const names = [...distinctNames.values()]
    const words: Token[] = []
    for (const token of descriptionTokens) {
      if (!/[a-z]/.test(token.text)) continue
      if (tokens.some(query => tokenMatches(query, token))) continue
      if (!names.some(name => tokenMatches(token, name))) continue
      words.push(token)
    }
    expansions[index] = words.map(token => ({ token, weight: weigh(token) }))
  })
  const total = scored.map((score, position) => {
    const expansion = scoreTokens(indexed[position]!, expansions[flat[position]!.group]!, averageLength)
    return { score: score + DESCRIPTION_EXPANSION_WEIGHT * expansion, position }
  })
  return total
    .filter(entry => entry.score > 0)
    .sort((left, right) => right.score - left.score || left.position - right.position)
    .map(entry => flat[entry.position]!.tool)
}
