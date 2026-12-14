export type ContextTurn = { role: 'user' | 'assistant'; content: string }

/** Builds a deterministic, extractive recap from user statements; it never generates or infers facts. */
export function summarizeUserDetails(turns: ContextTurn[], maxCharacters = 1_000, minimumUserTurns = 4): string {
  const userMessages = turns.filter((turn) => turn.role === 'user')
  if (userMessages.length < minimumUserTurns || maxCharacters <= 0) return ''

  const details = userMessages
    .map((turn) => turn.content.trim().replace(/\s+/gu, ' '))
    .filter((content) => content && !content.endsWith('?') && (isRememberableUserDetail(content) || isUsefulContextExcerpt(content)))
  const unique = [...new Map(details.map((content) => [content.toLocaleLowerCase(), content])).values()]
  const summary: string[] = []
  let total = 0
  for (const content of unique.slice(-12)) {
    const excerpt = `• “${content.slice(0, 180)}${content.length > 180 ? '…' : ''}”`
    if (summary.length > 0 && total + excerpt.length > maxCharacters) break
    if (excerpt.length <= maxCharacters) {
      summary.push(excerpt)
      total += excerpt.length + 1
    }
  }
  return summary.join('\n')
}

function isRememberableUserDetail(content: string): boolean {
  return /\b(?:i(?:'m| am| study| learn| prefer| like| dislike| need| have| want| work| live| completed| finished| passed| failed)\b|my (?:[\w-]+ )*(?:name|project|goal|subject|exam|preference|topic)\b|call me\b|project called\b|i chose\b|i meant\b|actually\b|correction\b)/i.test(content)
}

function isUsefulContextExcerpt(content: string): boolean {
  return /^(?:using\b|it\b|they\b|we\b|the\b|this\b|that\b)/i.test(content)
    && content.length >= (/^using\b/i.test(content) ? 8 : 18)
}
