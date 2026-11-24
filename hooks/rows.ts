import type {
  AgentCard,
  Council,
  Finished,
  Launch,
  Loop,
  Seat,
  Snapshot,
  Spent,
} from '../types'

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

const plusSpent = (a: Spent, b: Spent): Spent => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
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
  gone: 'Saiu da lista',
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
type Runs = Readonly<Record<string, Council>>

// Um conselho que terminou continua na lista por este tempo: o roteiro dele
// ainda pode lançar mais agentes, e dá para ver o conjunto completo.
const COUNCIL_LINGER_MS = 5 * 60_000

/**
 * Uma linha do painel: a conversa principal, um agente, um laço sem cadastro
 * ou o cabeçalho de um conselho.
 */
export type Row = {
  id: string
  parentId?: string
  // De um agente de workflow: o conselho dele. De um cabeçalho: a contagem.
  seat?: Seat
  council?: { done: number; total: number }
  startedAt?: number
  endedAt?: number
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

export const hasFailed = (status: string) => status === 'failed' || status === 'killed'

/** Verdadeiro para um agente: nem a conversa principal, nem um cabeçalho de conselho. */
export const isAgent = (row: Row) => row.id !== MAIN && row.council === undefined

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

export const agoText = (ms: number) => {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return 'agora há pouco'
  if (minutes < 60) return `há ${minutes} min`

  const hours = Math.floor(minutes / 60)

  return hours < 24 ? `há ${hours} h` : `há ${Math.floor(hours / 24)} d`
}

const SCRIPT_HEAD = 4000
const SUMMARY_LENGTH = 160
// O valor entre aspas de um campo do roteiro. O campo precisa ser a palavra
// inteira (`name`, não `agentName`) e uma aspa escapada não encerra o texto.
const quoted = (script: string, field: string) =>
  (
    new RegExp(`(?<![\\w$])${field}:\\s*(['"\`])((?:\\\\.|(?!\\1).)+)\\1`).exec(script)?.[2] ?? ''
  ).replace(/\\(.)/g, '$1')

/**
 * O nome e a descrição de um workflow, tirados do pedido que a conversa fez à
 * ferramenta Workflow: do cabeçalho do roteiro, do nome salvo ou do arquivo.
 */
export const councilOf = (input: unknown, at: number): Council => {
  const args = (typeof input === 'object' && input !== null ? input : {}) as Readonly<
    Record<string, unknown>
  >
  const script = typeof args.script === 'string' ? args.script.slice(0, SCRIPT_HEAD) : ''
  const file = typeof args.scriptPath === 'string' ? args.scriptPath : ''
  const named = typeof args.name === 'string' ? args.name : ''
  const fromFile = (file.split('/').at(-1) ?? '').replace(/(-wf_[\w-]+)?\.\w+$/, '')

  return {
    name: clip(quoted(script, 'name') || named || fromFile, DETAIL_LENGTH),
    summary: clip(quoted(script, 'description'), SUMMARY_LENGTH),
    at,
  }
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
    startedAt: card.startedAt,
    endedAt: card.endedAt,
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

export const councilId = (runId: string) => `conselho:${runId}`

// Um laço que os eventos mostram e a lista de agentes não: um agente de
// workflow ou uma tarefa interna do app. Só há o que os eventos contam dele.
const strayRow = (
  id: string,
  loop: Loop,
  at: number,
  launch: Launch | undefined,
): Row => ({
  id,
  parentId: launch?.seat === undefined ? undefined : councilId(launch.seat.runId),
  seat: launch?.seat,
  depth: launch?.seat === undefined ? 0 : 1,
  title: launch?.title || 'Agente sem cadastro',
  type: launch?.type || 'workflow ou tarefa interna',
  status: 'running',
  model: loop.model,
  effort: loop.effort,
  isEffortInherited: false,
  samples: [],
  startedAt: loop.since,
  elapsedMs: Math.max(0, at - loop.since),
  doing: doingOf('running', loop),
  summary: '',
  prompt: launch?.prompt,
  loop,
  spent: spentOf(undefined, loop),
})

// Um agente que já terminou, a partir do que o histórico guardou dele.
const finishedRow = (record: Finished): Row => ({
  id: record.id,
  parentId: record.seat === undefined ? record.parentId : councilId(record.seat.runId),
  seat: record.seat,
  depth: record.seat === undefined ? 0 : 1,
  title: record.title,
  type: record.type,
  status: record.status,
  model: record.model,
  effort: record.effort,
  isEffortInherited: false,
  tokens: record.tokens,
  window: record.window,
  samples: [],
  startedAt: record.startedAt,
  endedAt: record.endedAt,
  elapsedMs: record.durationMs,
  doing: statusWord(record.status),
  summary: record.answer ?? '',
  prompt: record.prompt,
  loop: IDLE,
  usd: record.usd,
  spent: record.spent,
})

const councilStatus = (members: Row[]) => {
  if (members.some(member => isActive(member.status))) return 'running'

  return members.every(member => hasFailed(member.status)) ? 'failed' : 'completed'
}

// O cabeçalho de um conselho resume os agentes dele: quantos terminaram, o
// tempo do primeiro lançamento ao último fim e o gasto somado.
const councilRow = (
  runId: string,
  members: Row[],
  council: Council | undefined,
  at: number,
  isOpen: boolean,
): Row => {
  // Aberto: o histórico mostra só quem já terminou de um conselho que segue.
  const status = isOpen ? 'running' : councilStatus(members)
  const starts = members.flatMap(member => (member.startedAt ? [member.startedAt] : []))
  const ends = members.flatMap(member => (member.endedAt ? [member.endedAt] : []))
  const until = status === 'running' ? at : Math.max(...ends)
  const done = members.filter(member => !isActive(member.status)).length
  const failed = members.filter(member => hasFailed(member.status)).length
  const spents = members.flatMap(member => (member.spent ? [member.spent] : []))

  return {
    id: councilId(runId),
    council: { done, total: members.length },
    depth: 0,
    title: council?.name ? `Conselho · ${council.name}` : 'Conselho de agentes',
    type: 'conselho',
    status,
    isEffortInherited: false,
    samples: [],
    startedAt: starts.length > 0 ? Math.min(...starts) : undefined,
    endedAt: status === 'running' || ends.length === 0 ? undefined : until,
    elapsedMs:
      starts.length > 0 && Number.isFinite(until)
        ? Math.max(0, until - Math.min(...starts))
        : undefined,
    // "Terminaram" e não "concluídos": quem falhou também terminou.
    doing: `${isOpen ? `${done} já terminaram` : `${done} de ${members.length} terminaram`}${failed > 0 ? `, ${failed} com falha` : ''}`,
    summary: council?.summary ?? '',
    loop: IDLE,
    spent: spents.length > 0 ? spents.reduce(plusSpent) : undefined,
  }
}

const bySeat = (a: Row, b: Row) => (a.seat?.index ?? 0) - (b.seat?.index ?? 0)

// Os agentes de cada execução de workflow ficam juntos, sob um cabeçalho, na
// ordem em que o roteiro os lançou.
const runsIn = (rows: readonly { seat?: Seat }[]) =>
  new Set(rows.flatMap(row => (row.seat ? [row.seat.runId] : [])))

const councilsOf = (
  members: Row[],
  runs: Runs,
  at: number,
  open: ReadonlySet<string> = new Set(),
): Row[] =>
  [...runsIn(members)].flatMap(runId => {
    const seated = members.filter(row => row.seat?.runId === runId).sort(bySeat)

    return [councilRow(runId, seated, runs[runId], at, open.has(runId)), ...seated]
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

/** O que o painel sabe da sessão, lido do estado de uma vez. */
export type Session = {
  snap: Snapshot
  loops: Loops
  launches: Launches
  history: readonly Finished[]
  runs: Runs
}

// Um conselho fica na lista inteiro: enquanto alguém dele trabalha e, depois,
// pelo prazo contado do último que terminou.
const lingering = (history: readonly Finished[], live: ReadonlySet<string>, at: number) => {
  const lastEnd = new Map<string, number>()
  for (const { seat, endedAt } of history) {
    if (seat !== undefined) lastEnd.set(seat.runId, Math.max(lastEnd.get(seat.runId) ?? 0, endedAt))
  }

  return new Set(
    [...lastEnd].flatMap(([runId, ended]) =>
      live.has(runId) || at - ended < COUNCIL_LINGER_MS ? [runId] : [],
    ),
  )
}

export const rowsOf = (session: Session, filter: 'ativos' | 'todos'): Row[] => {
  const { snap, loops, launches, history, runs } = session
  const known = new Set(snap.agents.map(agent => agent.id))
  const strays = Object.entries(loops)
    .filter(([id, loop]) => id !== MAIN && loop.isBusy && !known.has(id))
    .map(([id, loop]) => strayRow(id, loop, snap.at, launches[id]))
  const busy = new Set(strays.map(row => row.id))
  const shown = lingering(history, runsIn(strays), snap.at)
  // Quem já terminou de um conselho segue ao lado dos que ainda trabalham.
  const seated = [
    ...strays.filter(row => row.seat !== undefined),
    ...history
      .filter(record => !busy.has(record.id) && shown.has(record.seat?.runId ?? ''))
      .map(finishedRow),
  ]
  const rows = [
    mainRow(snap, loops[MAIN] ?? IDLE, launches),
    ...councilsOf(seated, runs, snap.at),
    ...inTree(snap.agents).map(([card, depth]) =>
      agentRow(card, depth, snap, loops, launches),
    ),
    ...strays.filter(row => row.seat === undefined),
  ]

  return filter === 'todos'
    ? rows
    : regrouped(rows.filter(row => row.id === MAIN || isActive(row.status)))
}

/**
 * O histórico, do mais recente ao mais antigo. Os agentes de um conselho
 * ficam juntos sob o cabeçalho dele, no lugar do que terminou por último.
 * `everyone` é a lista do momento: quem trabalha nela não é história ainda.
 */
export const historyRowsOf = (session: Session, everyone: readonly Row[]): Row[] => {
  const working = everyone.filter(row => isActive(row.status) && row.council === undefined)
  const live = new Set(working.map(row => row.id))
  const open = runsIn(working)
  const past = session.history.filter(record => !live.has(record.id))
  const placed = new Set<string>()

  return past.flatMap(record => {
    if (record.seat === undefined) return [{ ...finishedRow(record), depth: 0 }]
    if (placed.has(record.seat.runId)) return []
    placed.add(record.seat.runId)

    return councilsOf(
      past.filter(other => other.seat?.runId === record.seat?.runId).map(finishedRow),
      session.runs,
      session.snap.at,
      open,
    )
  })
}
