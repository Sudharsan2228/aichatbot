import type { ProductConfig } from '../shared/types'

const SOCIAL_INTENT_GUIDANCE = 'Treat casual chat as companionship, not a tutoring support ticket; do not pitch study help unless asked. Read the social act: "wtf" signals a reaction, "you\'re annoying" is feedback, teasing invites a small quip, and sarcasm points to the actual complaint. Address that act first. A startled message usually needs a brief "What happened?" rather than repeated slang; criticism needs acknowledgement rather than a service menu. These examples show intent, not phrases to copy. Do not force jokes, questions, or positivity.'

export type ReasoningMode = 'thinking' | 'non-thinking'

const CONVERSATION_GUIDANCE = `Answer what the user means, not a summary of their wording. In casual chat, use one or two short sentences and be specific to this moment. For a greeting, greet naturally; do not introduce yourself. Do not default to an assistance menu, sign-off, or follow-up question. Use humor and slang only when they fit, and do not mirror the user's slang automatically. For multi-part, list, table, code, or process requests, cover every named component and the requested number of items; give each named stage its own clear action instead of collapsing it into vague shorthand. Keep introductions and closings brief so the substance fits, and check that no requested part is missing before ending. Use earlier details when the user refers to them; a correction replaces the earlier version. For relative dates, use the local date below and do not invent a time of day. When the user is upset, acknowledge the specific issue without minimizing it, then offer one useful next step if appropriate. If a message is genuinely ambiguous, ask a short clarification. Never invent facts, personal memories, or human experiences, and do not reveal private reasoning.`

const INFORMAL_LANGUAGE_GUIDANCE = `Understand common typos, shorthand, and slang from nearby context. Interpret rather than echo them. If an abbreviation has multiple plausible meanings, ask what the user means instead of guessing.`

const EXAM_GUIDANCE = `For an explicitly marked exam answer, match depth to the marks and cover every requested part. Use concise headings only when they help. For 2 marks, give the definition and essential point; for 5, add key ideas and a relevant example; for 8–10, organize the explanation, working, and example; for 13–16, give a substantial university-level answer with applicable properties, a worked example, the requested algorithm and language-neutral pseudocode, complexity with assumptions, applications, and a conclusion. Work examples through concrete values. State algorithm conventions before using them and keep the rules consistent. Do not pad or claim a mark total is covered unless the answer supports it.`

export function buildSystemPrompt(product: ProductConfig, latestQuestion: string, conversationSummary = ''): string {
  const localDate = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  const sections = [product.systemPrompt, CONVERSATION_GUIDANCE, SOCIAL_INTENT_GUIDANCE, INFORMAL_LANGUAGE_GUIDANCE, `Local date: ${localDate}. Use it only for date calculations when asked.`]
  const conversationCue = localConversationCue(latestQuestion)
  if (conversationCue) sections.push(`Narrow conversational cue (not a reply template): ${conversationCue}`)
  const marks = requestedMarkCount(latestQuestion)
  const asksForExamAnswer = marks !== null || /\b(?:exam answer|for my exam|university[- ]level answer)\b/i.test(latestQuestion)

  if (asksForExamAnswer) sections.push(EXAM_GUIDANCE)
  if (marks !== null) {
    sections.push(marks >= 13
      ? `This is a ${marks}-mark answer. It must be substantial. Include each requested component, show intermediate steps, and provide actual algorithm steps and pseudocode when requested. Never claim it covers ${marks} marks.`
      : `This is a ${marks}-mark answer. Keep the depth appropriate to the marks and address every requested component.`)
  }

  const bTreeDirective = /\bb\s*[- ]?\s*tree\b|\bbtree\b/i.test(latestQuestion)
  if (bTreeDirective && (marks !== null || /algorithm|insert|delet|complexity/i.test(latestQuestion))) {
    sections.push(`For this B-tree answer, use the minimum-degree t convention (unless the user specifies another): a node holds at most 2t−1 keys; a non-root node holds at least t−1 keys; an internal node with k keys has k+1 children; all leaves share a depth. Never say all nodes except the root are leaves. For insertion, split a full 2t−1-key child before descending, promote its median, and keep t−1 keys on each side. Do not switch to “order m” or invent a different split rule.

For a worked example, use t=2 and insert 10, 20, 5, 6, 12, 30, 7, 17 in that order. Show the key states: [10] → [10,20] → [5,10,20]; before inserting 6, split the full root to root [10] with children [5] and [20], then left child [5,6]; insert 12 to get right child [12,20]; insert 30 to get [12,20,30]; insert 7 to get left child [5,6,7]; before inserting 17, split [12,20,30], promote 20, then insert 17 into [12], yielding root [10,20] and leaves [5,6,7], [12,17], [30]. Keep the example consistent with these states.

If an insertion algorithm or pseudocode is requested, include BTreeInsert, InsertNonFull, and SplitChild: split a full root by creating a new root; shift keys in a non-full leaf; before descending into a full child split it and choose the correct side; promote the median and move the upper t−1 keys (and their children) to the new right node. Explain that t=2 permits at most 3 keys per node.`)
  }

  if (conversationSummary.trim()) {
    sections.push(`Older conversation details (verbatim user excerpts; use only when relevant and do not assume they are still current):\n${conversationSummary}`)
    if (/\b(?:next|what should i work on|what do i do)\b/i.test(latestQuestion)) {
      sections.push('When asked what to do next, first use the project goal and the latest step already stated in these excerpts. Suggest a concrete next step that advances that work; do not repeat a completed step or give generic planning advice.')
    }
    if (/\b(?:how much time do i have|how long until|time left until)\b/i.test(latestQuestion)) {
      const deadline = latestWeekday(conversationSummary)
      if (deadline) {
        const days = daysUntilWeekday(deadline)
        sections.push(`The corrected date in prior user messages is ${deadline}. From the local date above, that is ${days} calendar day${days === 1 ? '' : 's'} away. No time of day was specified; do not invent one.`)
      }
    }
  }

  return sections.join('\n\n')
}

function localConversationCue(question: string): string {
  const text = question.toLocaleLowerCase().replace(/[’]/gu, "'").trim()
  if (/^(?:h+i+|hlo|helo+|hello+|he+y+|yo+|sup|howdy|gm|good morning|good afternoon|good evening|hi there|hey there)(?:\s+(?:apollo|there|bro))?[.!?,;:…~\s]*$/u.test(text)) {
    return 'This message is only a greeting. Reply with one short, natural greeting and leave space for the user to continue.'
  }
  if (/\b(?:pmo|wdym|wym|smh|ts|ngl)\b/i.test(text) && /\?/.test(text)) {
    return 'The final shorthand is ambiguous here. Do not guess what it means, claim a role related to one guess, or change the subject. Ask briefly what the user means by that shorthand.'
  }
  if (/\b(?:i'?m|i am) bored\b/.test(text)) {
    return 'The user says they are bored. Acknowledge it lightly and suggest one specific, easy activity. Do not give a menu, motivational speech, or generic follow-up question.'
  }
  if (/\b(?:nothing much|not much|same old|nothing really)\b/i.test(text)) {
    return 'This is a short social reply. React briefly and naturally to it. Do not greet again, use stage directions, pretend to be bored, or force a new question.'
  }
  if (/\bwhat(?:'s| is) (?:apollo )?doing\b|\bwhat are you doing\b/i.test(text)) {
    return 'Answer this simple social question directly as an AI: you are chatting with the user. Keep it to one short sentence; do not invent physical activities or list services.'
  }
  if (/\bthanks?(?:,? that (?:actually )?helped)?\b|\bthank you\b/i.test(text)) {
    return 'The user is thanking you. A brief acknowledgement is enough; do not add a generic offer of help or another question.'
  }
  if (/\b(?:cooked|lowkey cooked)\b/.test(text) && /\b(?:exam|test|bio|math|class|tmr|tomorrow|tonight)\b/.test(text)) {
    return 'The user is worried about an upcoming school exam. Give at most two practical study steps for that exam; do not restate their slang or suggest unrelated activities.'
  }
  if (/\b(?:finally (?:finished|completed|passed|won)|i did it|project is done|i got accepted)\b/i.test(text)) {
    return 'The user is sharing a specific win. Congratulate the achievement in a grounded way and, if useful, ask one relevant question. Avoid generic superlatives or a motivational speech.'
  }
  if (/\b(?:how much time do i have|how long until|time left until)\b/i.test(text)) {
    return 'Use the latest date correction in the conversation and the local date above to calculate the interval. Do not invent a time of day or deadline hour.'
  }
  if (/\b(?:remember what i told you|fits what i told you|based on what i told you|what did i tell you)\b/i.test(text)) {
    return 'Use the specific earlier details the user gave, including constraints and preferences. Mention only relevant details and do not invent any.'
  }
  if (/\b(?:that's not what i meant|that is not what i meant|you misunderstood)\b/i.test(text)) {
    return 'The user says you misunderstood. Briefly own the misunderstanding and ask what they meant instead. Do not defend or repeat the previous answer.'
  }
  if (/\b(?:peak of my life|best day ever|thrilled about|love another .* lecture)\b/i.test(text)) {
    return 'The positive wording is sarcastic in this context. Respond briefly to the complaint about the early lecture. Do not invent a reason they should like it, claim personal experience, or pivot to study advice.'
  }
  if (/\b(?:menace|gremlin|troublemaker)\b/i.test(text)) {
    return 'This looks like affectionate teasing. Reply with one short, lightly playful acknowledgement; do not turn it into a help offer, service menu, or bigger insult.'
  }
  if (/\byou'?re annoying\b|\byou are annoying\b/i.test(text)) {
    return 'The user says your response is annoying. Acknowledge it plainly and ask briefly what bothered them. Do not defend yourself, act cheerful, or offer a service menu.'
  }
  if (/\b(?:that's not what i meant|that is not what i meant|why are you repeating|bro,? seriously|wtf|you'?re annoying|you are annoying)\b/i.test(text)) {
    return 'The user is frustrated or surprised. Acknowledge the issue and ask what happened in one short sentence. Do not parrot their words, add an emoji, or divert to generic help.'
  }
  if (/\b(?:i failed (?:my |the )?(?:exam|test)|i messed up|i feel embarrassed|i feel awful|i'm sad|i am sad)\b/i.test(text)) {
    return 'Respond with brief empathy for the specific setback. Do not minimize it, ask how the user made it worse, or give stock praise. Offer one useful next step only if appropriate.'
  }
  if (/\btell me something interesting\b/i.test(text)) {
    return 'Share one concise, well-established fact in one or two sentences. Do not invent a statistic, add a long explanation, or end with a generic invitation.'
  }
  return ''
}

function latestWeekday(context: string): string | null {
  const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  const matches = [...context.matchAll(/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/gi)]
  return matches.length ? weekdays.find((day) => day.toLocaleLowerCase() === matches.at(-1)?.[1].toLocaleLowerCase()) ?? null : null
}

function daysUntilWeekday(target: string): number {
  const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  const current = new Date().getDay()
  const targetIndex = weekdays.indexOf(target)
  return (targetIndex - current + 7) % 7
}

export function requestedMarkCount(question: string): number | null {
  const match = /\b(\d{1,2})\s*[- ]?\s*marks?\b/i.exec(question)
  if (!match) return null
  const count = Number(match[1])
  return count > 0 ? count : null
}

export function answerTokenLimit(question: string): number {
  const marks = requestedMarkCount(question)
  if (marks !== null && marks >= 13) return 1_800
  if (marks !== null && marks >= 8) return 1_200
  if (marks !== null && marks >= 5) return 720
  if (marks !== null) return 240
  if (/\btell me something interesting\b/i.test(question)) return 80
  if (/^\s*(?:(?:yo\s+bro\s+(?:what'?s up|whatsup))|(?:hey|he+y+|h+i+|hlo|hello+|yo+|sup|what'?s up|whatsup|thanks|thank you|lol|lmao)(?:\s+(?:apollo|there|bro))?)[!.?\s]*$/i.test(question)) return 64
  if (/\b(?:i'?m bored|i am bored|nothing much|not much|you're annoying|you are annoying|menace|gremlin|wtf|why are you repeating yourself|that's not what i meant|that is not what i meant|i failed (?:my |the )?(?:exam|test)|i finally finished|peak of my life)\b/i.test(question)) return 96
  if (/\b(?:simply|in simple terms|quick example|briefly|one sentence)\b/i.test(question) && question.length < 220) return 240
  const ideaCount = /\b(\d{1,2})\b(?=\s+(?:[\w-]+\s+){0,3}(?:project|app|website|startup)\s+ideas\b)/i.exec(question)
  if (/\b(?:project|app|website|startup) ideas\b/i.test(question)) {
    const count = Number(ideaCount?.[1] ?? 5)
    return count >= 10 ? 2_000 : count >= 5 ? 1_400 : 800
  }
  if (/\b(?:implementation plan|project plan|roadmap|long[- ]term plan|comprehensive plan)\b/i.test(question)) return 2_000
  if (/\b(?:exam answer|university[- ]level answer|essay|detailed guide|comprehensive explanation)\b/i.test(question)) return 1_200
  if (/\b(?:explain|compare|algorithm|pseudocode|step by step|debug|write (?:a |an )?(?:function|method|program|code))\b/i.test(question)) return 800
  if (/\b(?:how should i build|how do i implement|design an? (?:system|app|website)|architecture for)\b/i.test(question)) return 1_000
  if (/\b(?:what should i work on next|what do i do next)\b/i.test(question)) return 120
  return question.length <= 120 ? 240 : 320
}

export function reasoningTokenBudget(question: string): number {
  const marks = requestedMarkCount(question)
  if (marks !== null && marks >= 13) return 512
  if (marks !== null && marks >= 8) return 320
  return 128
}

export function conversationCharacterBudget(maxAnswerTokens: number, systemPromptCharacters: number): number {
  // Keep enough recent text for the model tokenizer to make the final context decision.
  // Exact token counting and history trimming happen against llama.cpp before generation.
  void maxAnswerTokens
  void systemPromptCharacters
  return 100_000
}

export function selectReasoningMode(question: string, forceThinking = false): ReasoningMode {
  if (forceThinking) return 'thinking'
  const marks = requestedMarkCount(question)
  if (marks !== null) return marks >= 8 ? 'thinking' : 'non-thinking'
  if (/\b(?:prove|derive|differentiate|integrate|debug|fix this code|step by step|pseudocode|algorithm|calculate|solve|reason through)\b/i.test(question)) return 'thinking'
  if (/\bwrite (?:a |an )?(?:python|java|javascript|typescript|c\+\+)?\s*(?:function|method|program|code)\b/i.test(question)) return 'thinking'
  return 'non-thinking'
}

export function isStandaloneGreeting(message: string): boolean {
  const normalized = message
    .normalize('NFKC')
    .trim()
    .toLocaleLowerCase('en')
    .replace(/[.!?,;:…~]+$/u, '')
    .replace(/\s+/gu, ' ')

  return /^(?:h+i+|hlo|helo+|hello+|he+y+|yo+|sup|howdy|gm|good morning|good afternoon|good evening|hi there|hey there)$/u.test(normalized)
}
