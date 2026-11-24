import type { AgentCard, Launch, Loop, Snapshot, Spent, View } from '../types'

export const MAIN = 'main'
export const NOTHING_SPENT: Spent = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
export const IDLE: Loop = {
  isBusy: false,
  since: 0,
  touchedAt: 0,
  running: [],
  recent: [],
  spent: NOTHING_SPENT,
}

// O uso de um pedido ao modelo, como a API o informa.
type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

export const plusUsage = (spent: Spent, usage: Usage): Spent => ({
  input: spent.input + usage.input_tokens,
  output: spent.output + usage.output_tokens,
  cacheRead: spent.cacheRead + usage.cache_read_input_tokens,
  cacheWrite: spent.cacheWrite + usage.cache_creation_input_tokens,
})

export const spentTotal = (spent: Spent) =>
  spent.input + spent.output + spent.cacheRead + spent.cacheWrite

// O app soma o gasto de cada agente listado. Da conversa principal e de um
// laço sem cadastro, só há o que o painel viu passar.
const spentOf = (card: AgentCard | undefined, loop: Loop) =>
  card?.spent ?? (spentTotal(loop.spent) > 0 ? loop.spent : undefined)

const ACTIVE = new Set(['pending', 'running', 'waiting'])
const STATUS_WORDS: Record<string, string> = {
  pending: 'Na fila',
  running: 'Pensando',
  waiting: 'Aguardando resposta',
  idle: 'Ocioso',
  completed: 'Concluído',
  failed: 'Falhou',
  killed: 'Interrompido',
}
// A ordem decide qual argumento da ferramenta descreve melhor a ação.
const DETAIL_KEYS = [
  'description',
  'file_path',
  'pattern',
  'query',
  'url',
  'command',
  'skill',
  'prompt',
]
const DETAIL_LENGTH = 90

type Loops = Readonly<Record<string, Loop>>
type Launches = Readonly<Record<string, Launch>>

/** Uma linha do painel: a conversa principal, um agente ou um laço sem cadastro. */
export type Row = {
  id: string
  parentId?: string
  depth: number
  title: string
  type: string
  status: string
  model?: string
  effort?: string | number
  isEffortInherited: boolean
  tokens?: number
  window?: number
  samples: number[]
  elapsedMs?: number
  doing: string
  summary: string
  prompt?: string
  loop: Loop
  cwd?: string
  usd?: number
  spent?: Spent
}

export const isActive = (status: string) => ACTIVE.has(status)

export const statusWord = (status: string) => STATUS_WORDS[status] ?? status

/** A cor de um nível de contexto: folga, atenção ou perto do limite. */
export const levelOf = (share: number) => {
  if (share >= 0.85) return 'error'

  return share >= 0.6 ? 'warning' : 'success'
}

export const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit - 1)}…` : text

export const modelName = (id: string) => {
  const [family = id, ...version] = id
    .replace(/^.*claude-/, '')
    .replace(/\[.*$/, '')
    .replace(/-\d{8}.*$/, '')
    .split('-')

  return [family.charAt(0).toUpperCase() + family.slice(1), version.join('.')]
    .filter(Boolean)
    .join(' ')
}

export const tokensText = (count: number) => {
  if (count >= 1_000_000) {
    return `${(count / 1_000_000).toFixed(1).replace('.', ',')}M`
  }

  return count >= 1000 ? `${Math.round(count / 1000)}k` : String(count)
}

export const clockText = (ms: number) => {
  const seconds = Math.floor(ms / 1000)
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const two = (n: number) => String(n).padStart(2, '0')

  if (hours > 0) return `${hours}h ${two(minutes)}min`

  return minutes > 0
    ? `${minutes}min ${two(seconds % 60)}s`
    : `${seconds}s`
}

/** O argumento que melhor diz o que uma chamada de ferramenta faz, em uma linha. */
export const detailOf = (input: unknown) => {
  if (typeof input !== 'object' || input === null) return ''

  const args = input as Readonly<Record<string, unknown>>
  const key = DETAIL_KEYS.find(k => typeof args[k] === 'string' && args[k] !== '')
  if (key === undefined) return ''

  const text = String(args[key]).replace(/\s+/g, ' ').trim()

  return clip(
    key === 'file_path' ? text.split('/').slice(-2).join('/') : text,
    DETAIL_LENGTH,
  )
}

const toolName = (tool: string) =>
  tool.startsWith('mcp__') ? (tool.split('__').at(-1) ?? tool) : tool

export const toolLine = (tool: string, detail: string) =>
  [toolName(tool), detail].filter(Boolean).join(' · ')

const doingOf = (status: string, loop: Loop) => {
  const latest = loop.running.at(-1)
  if (latest === undefined || !isActive(status)) return statusWord(status)

  const others = loop.running.length - 1
  const line = toolLine(latest.tool, latest.detail)

  return others > 0 ? `${line} (+${others})` : line
}

const mainRow = (snap: Snapshot, loop: Loop, launches: Launches): Row => {
  const status = loop.isBusy ? 'running' : 'idle'
  // Parada, vale o modelo que a sessão diz ter agora: um /model já aparece.
  const models = loop.isBusy
    ? [loop.model, snap.main.model]
    : [snap.main.model, loop.model]

  return {
    id: MAIN,
    depth: 0,
    title: 'Conversa principal',
    type: 'principal',
    status,
    model: models.find(Boolean),
    effort: loop.effort,
    isEffortInherited: false,
    tokens: snap.main.tokens,
    window: snap.main.window,
    samples: [],
    elapsedMs: loop.isBusy ? Math.max(0, snap.at - loop.since) : undefined,
    doing: doingOf(status, loop),
    summary: '',
    prompt: launches[MAIN]?.prompt,
    loop,
    usd: snap.main.usd,
    spent: spentOf(undefined, loop),
  }
}

// Sem saber quando terminou, não há duração a mostrar; ocioso não conta tempo.
const elapsedOf = (card: AgentCard, at: number) => {
  if (card.status === 'idle') return undefined
  if (isActive(card.status)) return Math.max(0, at - card.startedAt)

  return card.endedAt === undefined
    ? undefined
    : Math.max(0, card.endedAt - card.startedAt)
}

const agentRow = (
  card: AgentCard,
  depth: number,
  snap: Snapshot,
  loops: Loops,
  launches: Launches,
): Row => {
  const loop = loops[card.id] ?? IDLE
  const effort = card.effort ?? loop.effort

  return {
    id: card.id,
    parentId: card.parentId,
    depth,
    title: card.title,
    type: card.type,
    status: card.status,
    model: card.model ?? loop.model,
    effort: effort ?? loops[MAIN]?.effort,
    isEffortInherited: effort === undefined,
    tokens: card.tokens,
    window: card.window,
    samples: card.samples,
    elapsedMs: elapsedOf(card, snap.at),
    doing: doingOf(card.status, loop),
    summary: card.summary === card.title ? '' : card.summary,
    prompt: launches[card.id]?.prompt,
    loop,
    cwd: card.cwd,
    usd: card.usd,
    spent: spentOf(card, loop),
  }
}

// Um laço que os eventos mostram e a lista de agentes não: um agente de
// workflow ou uma tarefa interna do app. Só há o que os eventos contam dele.
const strayRow = (
  id: string,
  loop: Loop,
  at: number,
  launch: Launch | undefined,
): Row => ({
  id,
  depth: 0,
  title: launch?.title || 'Agente sem cadastro',
  type: launch?.type || 'workflow ou tarefa interna',
  status: 'running',
  model: loop.model,
  effort: loop.effort,
  isEffortInherited: false,
  samples: [],
  elapsedMs: Math.max(0, at - loop.since),
  doing: doingOf('running', loop),
  summary: '',
  prompt: launch?.prompt,
  loop,
  spent: spentOf(undefined, loop),
})

const activeFirst = (a: AgentCard, b: AgentCard) =>
  Number(isActive(b.status)) - Number(isActive(a.status)) ||
  b.startedAt - a.startedAt

// Cada agente fica logo abaixo de quem o lançou, um nível para dentro.
const inTree = (agents: AgentCard[]): [AgentCard, number][] => {
  const known = new Set(agents.map(agent => agent.id))
  const parentOf = (agent: AgentCard) =>
    agent.parentId !== undefined && known.has(agent.parentId)
      ? agent.parentId
      : undefined
  const walk = (parentId: string | undefined, depth: number): [AgentCard, number][] =>
    agents
      .filter(agent => parentOf(agent) === parentId)
      .sort(activeFirst)
      .flatMap(agent => [[agent, depth], ...walk(agent.id, depth + 1)])
  const placed = walk(undefined, 0)
  const seen = new Set(placed.map(([agent]) => agent.id))
  // Quem aponta para si mesmo ou fecha um ciclo não tem raiz: entra solto.
  const loose = agents.filter(agent => !seen.has(agent.id)).sort(activeFirst)

  return [...placed, ...loose.map((agent): [AgentCard, number] => [agent, 0])]
}

// Quem fica na lista sem quem o lançou sobe para a raiz, e leva os seus junto:
// sem isso, apareceria pendurado no vizinho de cima.
const regrouped = (rows: Row[]): Row[] => {
  const depths = new Map<string, number>()

  return rows.map(row => {
    const above = row.parentId === undefined ? undefined : depths.get(row.parentId)
    const depth = above === undefined ? 0 : above + 1
    depths.set(row.id, depth)

    return { ...row, depth }
  })
}

export const rowsOf = (
  snap: Snapshot,
  loops: Loops,
  launches: Launches,
  filter: View['filter'],
): Row[] => {
  const known = new Set(snap.agents.map(agent => agent.id))
  const strays = Object.entries(loops).filter(
    ([id, loop]) => id !== MAIN && loop.isBusy && !known.has(id),
  )
  const rows = [
    mainRow(snap, loops[MAIN] ?? IDLE, launches),
    ...inTree(snap.agents).map(([card, depth]) =>
      agentRow(card, depth, snap, loops, launches),
    ),
    ...strays.map(([id, loop]) => strayRow(id, loop, snap.at, launches[id])),
  ]

  return filter === 'todos'
    ? rows
    : regrouped(rows.filter(row => row.id === MAIN || isActive(row.status)))
}
