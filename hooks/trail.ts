import type { SessionMessage } from 'claude-code'

import type { TrailEntry } from '../types'
import { clip, detailOf, toolLine } from './rows'

const TEXT_LIMIT = 600
const ENTRY_LIMIT = 40
export const PROMPT_LIMIT = 20_000

const entriesOfMessage = (message: SessionMessage): TrailEntry[] => {
  const text = message.text.trim()
  const said: TrailEntry[] =
    text === ''
      ? []
      : [
          {
            kind: message.role === 'user' ? 'mensagem' : 'fala',
            text: clip(text, TEXT_LIMIT),
            isDone: true,
            isError: false,
          },
        ]
  const used = message.toolUses.map(
    (use): TrailEntry => ({
      kind: 'ferramenta',
      text: toolLine(use.tool, detailOf(use.input)),
      isDone: use.result !== undefined || use.text !== undefined,
      isError: use.isError === true,
    }),
  )

  return [...said, ...used]
}

/** Os passos de uma conversa, do mais novo ao mais antigo. */
export const entriesOf = (messages: readonly SessionMessage[]) =>
  messages.flatMap(entriesOfMessage).reverse().slice(0, ENTRY_LIMIT)

/** O prompt de um agente é a primeira mensagem que a conversa dele recebeu. */
export const firstPrompt = (messages: readonly SessionMessage[]) => {
  const first = messages.find(
    message => message.role === 'user' && message.text.trim() !== '',
  )

  return first === undefined ? undefined : clip(first.text, PROMPT_LIMIT)
}
