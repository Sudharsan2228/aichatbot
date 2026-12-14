const OPEN_THOUGHT = '<think>'
const CLOSE_THOUGHT = '</think>'

/** Keeps only user-facing answer text when a runtime leaks tagged reasoning into content. */
export class VisibleAnswerFilter {
  private buffer = ''
  private insideThought = false
  private awaitingThoughtMarker: boolean

  constructor(hideUnpairedLeadingThought = false) {
    this.awaitingThoughtMarker = hideUnpairedLeadingThought
  }

  push(chunk: string, final = false): string {
    this.buffer += chunk
    let visible = ''

    // When a thinking response is continued, some local model builds can omit the
    // opening <think> tag and send only </think>. Hold the prefix until that first
    // marker arrives so private reasoning is never streamed before it can be filtered.
    if (this.awaitingThoughtMarker) {
      const lower = this.buffer.toLowerCase()
      const openIndex = lower.indexOf(OPEN_THOUGHT)
      const closeIndex = lower.indexOf(CLOSE_THOUGHT)
      if (closeIndex >= 0 && (openIndex < 0 || closeIndex < openIndex)) {
        this.buffer = this.buffer.slice(closeIndex + CLOSE_THOUGHT.length)
        this.awaitingThoughtMarker = false
      } else if (openIndex >= 0 || final) {
        this.awaitingThoughtMarker = false
      } else {
        return ''
      }
    }

    while (this.buffer.length > 0) {
      const marker = this.insideThought ? CLOSE_THOUGHT : OPEN_THOUGHT
      const index = this.buffer.toLowerCase().indexOf(marker)

      if (index >= 0) {
        if (!this.insideThought) visible += this.buffer.slice(0, index)
        this.buffer = this.buffer.slice(index + marker.length)
        this.insideThought = !this.insideThought
        continue
      }

      if (final) {
        if (!this.insideThought) visible += this.buffer
        this.buffer = ''
        break
      }

      const keep = marker.length - 1
      if (this.buffer.length > keep) {
        const splitAt = this.buffer.length - keep
        if (!this.insideThought) visible += this.buffer.slice(0, splitAt)
        this.buffer = this.buffer.slice(splitAt)
      }
      break
    }

    return visible
  }
}

export function visibleAnswer(content: string): string {
  const lowerContent = content.toLowerCase()
  const openIndex = lowerContent.indexOf(OPEN_THOUGHT)
  const closeIndex = lowerContent.indexOf(CLOSE_THOUGHT)

  // Some templates put <think> in the prompt, so generated content may only contain
  // the closing marker. In that case everything before the marker is private reasoning.
  if (closeIndex >= 0 && (openIndex < 0 || closeIndex < openIndex)) {
    return content.slice(closeIndex + CLOSE_THOUGHT.length).trimStart()
  }

  const filter = new VisibleAnswerFilter()
  return filter.push(content) + filter.push('', true)
}
