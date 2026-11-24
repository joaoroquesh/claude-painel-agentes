import { atom, read, update } from 'claude-code'
import type {
  AgentInfo,
  EngineInterface,
  Register,
  SessionCompactResult,
  SessionMessage,
  Timer,
} from 'claude-code'

import type {
  AgentCard,
  Compaction,
  Council,
  Councils,
  Finished,
  Launch,
  Loop,
  Snapshot,
  ToolRun,
  Trail,
  View,
} from '../types'
import { drawPane } from './draw'
import {
  IDLE,
  MAIN,
  NOTHING_SPENT,
  clip,
  councilOf,
  detailOf,
  hasFailed,
  historyRowsOf,
  isActive,
  plusUsage,
  rowsOf,
  spentTotal,
  tokensText,
} from './rows'
import type { Session } from './rows'
import { PROMPT_LIMIT, entriesOf, firstPrompt } from './trail'

const PANE = 'agentes'
const TITLE = 'Agentes'
const POLL_MS = 1000
const AGENT_LIMIT = 40
const RECENT_LIMIT = 8
const TRAIL_MESSAGES = 30
// Com o agente do detalhe parado, a conversa dele é relida só de vez em quando.
const SLOW_TICKS = 5
// Uma leitura que não voltou em tantas batidas é dada como perdida.
const STUCK_TICKS = 15
// Um laço sem cadastro que não deu sinal nesse tempo é dado como encerrado.
const STRAY_TTL_MS = 10 * 60_000
// Um agente de workflow pode passar muito tempo numa ferramenta só, sem dar
// sinal: o prazo dele é bem maior.
const SEATED_TTL_MS = 60 * 60_000
// Quanto tempo o nome de um roteiro pedido espera pelo primeiro agente dele.
const WAITING_MS = 2 * 60_000
// A lista de agentes pode demorar a mostrar quem acabou de ser lançado.
const LAUNCH_GRACE_MS = 5 * 60_000
const NO_AGENTS: Snapshot = { at: 0, main: { model: '', window: 0 }, agents: [] }
const NO_LOOPS: Record<string, Loop> = {}
const NO_LAUNCHES: Record<string, Launch> = {}
// O histórico guarda os agentes que terminaram, com o prompt e a resposta
// encurtados: ele também vai para o armazenamento entre sessões, que tem teto.
const HISTORY_LIMIT = 80
const HISTORY_PROMPT = 1500
const ANSWER_LIMIT = 1200
const STORE_PREFIX = 'historico:'
const STORED_SESSIONS = 5
const NO_HISTORY: Finished[] = []
const NO_COUNCILS: Councils = { runs: {}, waiting: [] }
const NO_TRAIL: Trail = { id: '', entries: [], isUnavailable: false }
const FIRST_VIEW: View = { filter: 'todos', isPromptOpen: false, compact: { state: 'idle' } }

// Mude a etiqueta quando o formato mudar: ela recusa o que uma versão
// anterior guardou, que sobrevive a uma recarga do mod.
const loops = atom({ plugin: 'agentes', key: 'loops' } as const, NO_LOOPS, {
  shape: 'loops-4',
})
const launches = atom({ plugin: 'agentes', key: 'launches' } as const, NO_LAUNCHES, {
  shape: 'launches-2',
})
const snapshot = atom({ plugin: 'agentes', key: 'snapshot' } as const, NO_AGENTS, {
  shape: 'snapshot-2',
})
const trail = atom({ plugin: 'agentes', key: 'trail' } as const, NO_TRAIL, {
  shape: 'trail-1',
})
const view = atom({ plugin: 'agentes', key: 'view' } as const, FIRST_VIEW, {
  shape: 'view-3',
})
const history = atom({ plugin: 'agentes', key: 'history' } as const, NO_HISTORY, {
  shape: 'history-1',
})
const councils = atom({ plugin: 'agentes', key: 'councils' } as const, NO_COUNCILS, {
  shape: 'councils-1',
})

let ticker: Timer | undefined
let isPolling = false
let waitedTicks = 0
let focusTicks = 0
let hasPollFailed = false
// A chave do histórico desta sessão no armazenamento que dura entre sessões,
// e a da sessão que um /clear ou uma retomada acabou de encerrar.
let storeKey: string | undefined
let leftKey: string | undefined
// As gravações no armazenamento vão em fila: a última a rodar grava o estado
// mais novo.
let saving: Promise<unknown> = Promise.resolve()
const promptsSought = new Set<string>()

const patchLoop = ($: EngineInterface, id: string, change: (loop: Loop) => Loop) =>
  update($, loops, all => ({ ...all, [id]: change(all[id] ?? IDLE) }))

const cardOf = (
  agent: AgentInfo,
  before: AgentCard | undefined,
  at: number,
): AgentCard => ({
  id: agent.id,
  parentId: agent.parentId,
  title: agent.description || agent.name || agent.type,
  type: agent.type,
  status: agent.status,
  summary: agent.label,
  model: agent.lastRequest?.model ?? agent.model,
  effort: agent.lastRequest?.effort ?? agent.effort,
  window: agent.contextWindowSize,
  tokens: agent.tokenCount,
  samples: agent.tokenSamples,
  startedAt: agent.startTime,
  // O app não guarda quando um agente terminou: vale a leitura que o viu parar.
  // Quem o painel nunca viu trabalhando fica sem hora de término.
  endedAt:
    isActive(agent.status) || agent.status === 'idle'
      ? undefined
      : (before?.endedAt ?? (before !== undefined && isActive(before.status) ? at : undefined)),
  cwd: agent.cwd,
  usd: agent.cost?.usd,
  spent: agent.usage?.reduce(plusUsage, NOTHING_SPENT),
})

// A lista de agentes não pode parar porque a leitura da sessão falhou.
const readMain = async ($: EngineInterface, before: Snapshot['main']) => {
  try {
    const [usage, model] = await Promise.all([$.session.usage(), $.session.model()])

    return {
      model,
      tokens: usage.context.tokens,
      window: usage.context.window,
      usd: usage.cost?.usd,
    }
  } catch {
    return before
  }
}

const readSnapshot = async ($: EngineInterface, before: Snapshot): Promise<Snapshot> => {
  const [list, main, at] = await Promise.all([
    $.agent.list(),
    readMain($, before.main),
    $.clock.now(),
  ])
  const known = new Map(before.agents.map(agent => [agent.id, agent]))

  return {
    at,
    main,
    // Quem trabalha entra antes do corte: um agente ativo nunca cai da lista.
    agents: [...list]
      .sort(
        (a, b) =>
          Number(isActive(b.status)) - Number(isActive(a.status)) ||
          b.startTime - a.startTime,
      )
      .slice(0, AGENT_LIMIT)
      .map(agent => cardOf(agent, known.get(agent.id), at)),
  }
}

const isRecord = (value: unknown): value is Finished =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Finished).id === 'string' &&
  typeof (value as Finished).title === 'string' &&
  typeof (value as Finished).endedAt === 'number'

const mergeRecords = (records: readonly Finished[], before: readonly Finished[]) => {
  const fresh = new Set(records.map(record => record.id))

  return [...records, ...before.filter(record => !fresh.has(record.id))]
    .sort((a, b) => b.endedAt - a.endedAt)
    .slice(0, HISTORY_LIMIT)
}

// O armazenamento entre sessões é um reforço: sem ele o histórico continua
// valendo enquanto a sessão durar, então uma falha aqui não derruba o painel.
const saveHistory = ($: EngineInterface) => {
  saving = saving
    .then(async () => {
      if (storeKey === undefined) return

      const [records, known] = await Promise.all([read($, history), read($, councils)])
      const seated = new Set(records.flatMap(record => (record.seat ? [record.seat.runId] : [])))
      const runs = Object.fromEntries(
        Object.entries(known.runs).filter(([runId]) => seated.has(runId)),
      )
      await $.store.set(storeKey, { records, runs })
    })
    .catch(() => undefined)

  return saving
}

const savedOf = (value: unknown) => {
  const saved = (typeof value === 'object' && value !== null ? value : {}) as {
    records?: unknown
    runs?: unknown
  }
  const runs = (typeof saved.runs === 'object' && saved.runs !== null ? saved.runs : {}) as Record<
    string,
    Council
  >

  return {
    records: Array.isArray(saved.records) ? saved.records.filter(isRecord) : [],
    runs: Object.fromEntries(
      Object.entries(runs).filter(([, council]) => typeof council?.name === 'string'),
    ),
  }
}

// Traz o histórico guardado desta sessão. Depois de um /clear ou de uma
// retomada, espera o app trocar de sessão: até lá a chave ainda é a antiga.
const restoreHistory = async ($: EngineInterface) => {
  try {
    const key = `${STORE_PREFIX}${await $.session.id()}`
    if (key === leftKey) return

    storeKey = key
    leftKey = undefined
    const saved = savedOf(await $.store.get(key))
    if (saved.records.length > 0) {
      await update($, history, now => mergeRecords(now, saved.records))
      await update($, councils, now => ({ ...now, runs: { ...saved.runs, ...now.runs } }))
    }
    // Só as sessões mais recentes ficam guardadas.
    const stored = (await $.store.keys()).filter(name => name.startsWith(STORE_PREFIX))
    const stale = stored.filter(name => name !== key).slice(0, -STORED_SESSIONS)
    await Promise.all(stale.map(name => $.store.delete(name)))
  } catch {
    // Sem o armazenamento, vale o histórico da sessão.
  }
}

// Cada agente tem um registro só: um que termina de novo atualiza o dele. A
// junção é feita sobre o valor do momento da escrita, para dois fins quase
// juntos não apagarem um ao outro.
const remember = async ($: EngineInterface, records: Finished[]) => {
  if (records.length === 0) return

  const before = await read($, history)
  if (JSON.stringify(mergeRecords(records, before)) === JSON.stringify(before)) return

  await update($, history, now => mergeRecords(records, now))
  await saveHistory($)
}

const isOver = (status: string) => status === 'completed' || hasFailed(status)

// O registro de um agente da lista que terminou. Vale a hora de término que a
// lista mostra agora: um agente retomado termina de novo, mais tarde.
const recordOf = (
  card: AgentCard,
  status: string,
  loop: Loop | undefined,
  launch: Launch | undefined,
  known: Finished | undefined,
  at: number,
): Finished => ({
  id: card.id,
  parentId: card.parentId,
  title: card.title,
  type: card.type,
  status,
  model: card.model ?? loop?.model,
  effort: card.effort ?? loop?.effort,
  startedAt: card.startedAt,
  endedAt: card.endedAt ?? known?.endedAt ?? at,
  durationMs:
    card.endedAt === undefined ? known?.durationMs : Math.max(0, card.endedAt - card.startedAt),
  tokens: card.tokens,
  window: card.window,
  spent: card.spent ?? known?.spent,
  usd: card.usd ?? known?.usd,
  prompt: launch === undefined ? known?.prompt : clip(launch.prompt, HISTORY_PROMPT),
  answer: loop?.answer ?? known?.answer,
})

// Quem terminou entra no histórico; quem saiu da lista ainda trabalhando
// entra como o painel o viu por último.
const archive = async ($: EngineInterface, before: Snapshot, now: Snapshot) => {
  const listed = new Set(now.agents.map(agent => agent.id))
  const gone = before.agents.filter(agent => !listed.has(agent.id) && isActive(agent.status))
  const over = now.agents.filter(agent => isOver(agent.status))
  if (gone.length === 0 && over.length === 0) return

  const [all, sent, past] = await Promise.all([read($, loops), read($, launches), read($, history)])
  const known = new Map(past.map(record => [record.id, record]))
  const entry = (card: AgentCard, status: string) =>
    recordOf(card, status, all[card.id], sent[card.id], known.get(card.id), now.at)

  await remember($, [
    ...over.map(card => entry(card, card.status)),
    ...gone.map(card => entry(card, 'gone')),
  ])
}

const END_STATUS: Record<string, string> = {
  answer: 'completed',
  aborted: 'killed',
  refusal: 'failed',
  error: 'failed',
}

const prune = async ($: EngineInterface, now: Snapshot) => {
  const listed = new Set(now.agents.map(agent => agent.id))
  const sent = await read($, launches)
  const ttlOf = (id: string) => (sent[id]?.seat === undefined ? STRAY_TTL_MS : SEATED_TTL_MS)
  const isLoopKept = ([id, loop]: [string, Loop]) =>
    id === MAIN ||
    listed.has(id) ||
    (loop.isBusy && now.at - loop.touchedAt < ttlOf(id))
  if (!Object.entries(await read($, loops)).every(isLoopKept)) {
    await update($, loops, all => Object.fromEntries(Object.entries(all).filter(isLoopKept)))
  }

  const kept = await read($, loops)
  const isLaunchKept = ([id, launch]: [string, Launch]) =>
    id === MAIN ||
    listed.has(id) ||
    kept[id] !== undefined ||
    now.at - launch.at < LAUNCH_GRACE_MS
  if (!Object.entries(await read($, launches)).every(isLaunchKept)) {
    await update($, launches, all =>
      Object.fromEntries(Object.entries(all).filter(isLaunchKept)),
    )
  }
}

// Um agente lançado antes de o mod carregar não passou pelo gancho de
// lançamento: o prompt dele sai da própria conversa, uma vez só.
const seekPrompt = async ($: EngineInterface, id: string, recent: SessionMessage[]) => {
  if (promptsSought.has(id) || (await read($, launches))[id] !== undefined) return
  promptsSought.add(id)

  const whole =
    recent.length < TRAIL_MESSAGES ? recent : await $.session.messages({ agentId: id })
  const prompt = Array.isArray(whole) ? firstPrompt(whole) : undefined
  if (prompt === undefined) return

  const at = await $.clock.now()
  await update($, launches, all => ({ ...all, [id]: { prompt, title: '', type: '', at } }))
}

const loadTrail = async ($: EngineInterface, id: string) => {
  const found = await $.session.messages(
    id === MAIN ? { last: TRAIL_MESSAGES } : { agentId: id, last: TRAIL_MESSAGES },
  )
  const now: Trail = Array.isArray(found)
    ? { id, entries: entriesOf(found), isUnavailable: false }
    : { id, entries: [], isUnavailable: true }

  if (JSON.stringify(await read($, trail)) !== JSON.stringify(now)) {
    await update($, trail, () => now)
  }
  if (Array.isArray(found) && id !== MAIN) await seekPrompt($, id, found)
}

const followFocus = async (
  $: EngineInterface,
  now: Snapshot,
  all: Readonly<Record<string, Loop>>,
) => {
  const { detail } = await read($, view)
  if (detail === undefined) return
  // Um agente do histórico não muda mais: a conversa dele é lida ao abrir.
  const isListed = now.agents.some(agent => agent.id === detail)
  if (detail !== MAIN && !isListed && all[detail]?.isBusy !== true) return

  focusTicks += 1
  const isLive =
    all[detail]?.isBusy === true ||
    now.agents.some(agent => agent.id === detail && isActive(agent.status))
  const isShown = (await read($, trail)).id === detail

  if (isLive || !isShown || focusTicks % SLOW_TICKS === 0) await loadTrail($, detail)
}

const compactNote = (result: SessionCompactResult) => {
  if (result.skip !== undefined) return `Não compactou: ${result.skip}`

  const { tokensBefore, tokensAfter } = result

  return tokensBefore !== undefined && tokensAfter !== undefined
    ? `Contexto compactado: de ${tokensText(tokensBefore)} para ${tokensText(tokensAfter)} tokens.`
    : 'Contexto compactado.'
}

const withCompact = (now: View, compact: Compaction): View => ({ ...now, compact })

const compactNow = async ($: EngineInterface) => {
  await update($, view, now => withCompact(now, { state: 'running' }))
  const note = await $.session
    .compact()
    .then(compactNote, () => 'Não deu para compactar agora. Tente de novo com a conversa parada.')
  await update($, view, now => withCompact(now, { state: 'idle', note }))
}

const withoutClock = (snap: Snapshot) => JSON.stringify({ ...snap, at: 0 })

// Com alguém trabalhando, cada leitura é gravada e o relógio do painel anda.
// Com tudo parado, só o que mudou é gravado, e nada é redesenhado à toa.
const poll = async ($: EngineInterface) => {
  if (storeKey === undefined) await restoreHistory($)

  const before = await read($, snapshot)
  const now = await readSnapshot($, before)
  const all = await read($, loops)
  const isLive =
    all[MAIN]?.isBusy === true || now.agents.some(agent => isActive(agent.status))

  if (isLive || withoutClock(before) !== withoutClock(now)) {
    await update($, snapshot, () => now)
  }
  // O histórico é gravado antes da limpeza, que apaga o laço e o prompt de
  // quem saiu da lista.
  await archive($, before, now)
  await prune($, now)
  await followFocus($, now, all)
}

const startPolling = ($: EngineInterface) => {
  const run = () => {
    if (isPolling && waitedTicks < STUCK_TICKS) {
      waitedTicks += 1

      return
    }
    isPolling = true
    waitedTicks = 0
    poll($)
      .then(
        () => {
          hasPollFailed = false
        },
        (error: unknown) => {
          // Uma falha que se repete a cada segundo é avisada uma vez só.
          if (!hasPollFailed) {
            $.ui.log(`agentes: a leitura dos agentes falhou (${String(error)})`)
          }
          hasPollFailed = true
        },
      )
      .finally(() => {
        isPolling = false
      })
  }

  ticker?.cancel()
  ticker = $.clock.every(POLL_MS, run)
  run()
}

// O primeiro agente de uma execução dá a ela o nome do roteiro que a conversa
// acabou de pedir. Um pedido antigo não serve: se não lançou ninguém a tempo,
// o nome dele não pode ir para a execução seguinte.
const seatCouncil = ($: EngineInterface, runId: string, at: number) =>
  update($, councils, now => {
    if (now.runs[runId] !== undefined) return now

    const asked = now.waiting.at(-1)
    const isRecent = asked !== undefined && at - asked.at < WAITING_MS

    return {
      runs: { ...now.runs, [runId]: isRecent ? asked : { name: '', summary: '', at } },
      waiting: [],
    }
  })

// Um agente de workflow não está em lista nenhuma: o fim do turno dele é a
// única hora de guardar o que fez.
const finishSeated = async (
  $: EngineInterface,
  id: string,
  launch: Launch,
  loop: Loop,
  end: { reason: string; answer: string; durationMs: number },
  at: number,
) =>
  remember($, [
    {
      id,
      title: launch.title,
      type: launch.type,
      status: END_STATUS[end.reason] ?? 'completed',
      model: loop.model,
      effort: loop.effort,
      startedAt: loop.since || launch.at,
      endedAt: at,
      durationMs: end.durationMs,
      ...(spentTotal(loop.spent) > 0 ? { spent: loop.spent } : {}),
      prompt: clip(launch.prompt, HISTORY_PROMPT),
      answer: clip(end.answer, ANSWER_LIMIT),
      ...(launch.seat === undefined ? {} : { seat: launch.seat }),
    },
  ])

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'agentes',
      description: 'Abre o painel com os agentes desta sessão',
    })
    void $.ui.open({ id: PANE, title: TITLE })
    // Uma compactação que a recarga interrompeu não fica presa na tela.
    await update($, view, now => withCompact(now, { state: 'idle' }))
    await restoreHistory($)
    startPolling($)

    return next(e)
  })

  // Num /clear ou numa retomada o processo segue com outra sessão e o app não
  // avisa o começo dela: a leitura continua, e o histórico troca de conversa.
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume') {
      leftKey = `${STORE_PREFIX}${e.sessionId}`
      storeKey = undefined
      await update($, history, () => NO_HISTORY)
      await update($, councils, () => NO_COUNCILS)
    } else {
      ticker?.cancel()
    }

    return next(e)
  })

  on('command.run', { command: 'agentes' }, async $ => {
    const opened = await $.ui.open({ id: PANE, title: TITLE })

    return {
      text: opened.isPlaced
        ? 'Painel de agentes aberto.'
        : 'O painel de agentes não pôde ser exibido agora.',
    }
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.isMeta !== true && e.text.trim() !== '') {
      const launch: Launch = {
        prompt: clip(e.text, PROMPT_LIMIT),
        title: '',
        type: '',
        at: await $.clock.now(),
      }
      await update($, launches, all => ({ ...all, [MAIN]: launch }))
    }

    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    // Um agente foi lançado: o painel volta à tela se estiver fechado.
    void $.ui.open({ id: PANE, title: TITLE })
    const started = await next(e)
    const id = started.deny === undefined ? started.agentId : undefined
    // Uma retomada traz só a mensagem nova: o prompt de origem fica.
    if (id !== undefined && e.resume === undefined) {
      const at = await $.clock.now()
      const runId = e.workflow?.runId
      const seat =
        e.workflow === undefined || !runId ? undefined : { runId, index: e.workflow.agentIndex }
      const launch: Launch = {
        prompt: clip(e.prompt, PROMPT_LIMIT),
        title: e.description || (seat === undefined ? '' : `Agente ${seat.index}`),
        type: e.workflow === undefined ? e.subagentType : 'workflow',
        at,
        ...(seat === undefined ? {} : { seat }),
      }
      await update($, launches, all => ({ ...all, [id]: launch }))
      if (runId) await seatCouncil($, runId, at)
    }

    return started
  })

  on('turn.start', async ($, e, next) => {
    const at = await $.clock.now()
    await patchLoop($, e.agentId ?? MAIN, loop => ({
      ...loop,
      isBusy: true,
      since: at,
      touchedAt: at,
      running: [],
    }))

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const at = await $.clock.now()
    const id = e.agentId ?? MAIN
    const [all, sent] = await Promise.all([read($, loops), read($, launches)])
    const launch = sent[id]
    if (id !== MAIN && launch?.seat !== undefined) {
      await finishSeated($, id, launch, all[id] ?? IDLE, e, at)
    }
    await patchLoop($, id, loop => ({
      ...loop,
      isBusy: false,
      since: at,
      touchedAt: at,
      running: [],
      ...(id === MAIN ? {} : { answer: clip(e.answer, ANSWER_LIMIT) }),
    }))

    return next(e)
  })

  // As ferramentas em uso saem da resposta do modelo, não de um gancho em
  // tool.call: embrulhar a chamada desligaria a ida da ferramenta para
  // segundo plano e a saída ao vivo. Um novo pedido ao modelo quer dizer que
  // as ferramentas do passo anterior terminaram.
  on('turn.step', async function* ($, e, next) {
    const id = e.agentId ?? MAIN
    const startedAt = await $.clock.now()
    await patchLoop($, id, loop => ({
      ...loop,
      model: e.model,
      effort: e.effort,
      touchedAt: startedAt,
      running: [],
    }))

    const step = yield* next(e)
    const at = await $.clock.now()
    const asked = step.toolUses
      .filter(use => use.name === 'Workflow')
      .map(use => councilOf(use.input, at))
    if (asked.length > 0) {
      await update($, councils, now => ({ ...now, waiting: asked }))
    }
    const running = step.toolUses.map(
      (use, index): ToolRun => ({
        id: `${e.turnId}-${e.index}-${index}`,
        tool: use.name,
        detail: detailOf(use.input),
        at,
      }),
    )
    await patchLoop($, id, loop => ({
      ...loop,
      touchedAt: at,
      spent: step.usage === null ? loop.spent : plusUsage(loop.spent, step.usage),
      running,
      recent: [...running].reverse().concat(loop.recent).slice(0, RECENT_LIMIT),
    }))

    return step
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const [snap, all, sent, steps, seen, past, known] = await Promise.all([
      read($, snapshot),
      read($, loops),
      read($, launches),
      read($, trail),
      read($, view),
      read($, history),
      read($, councils),
    ])
    // Sem relógio, vale a hora da última leitura: o painel não deixa de desenhar.
    const now = await $.clock.now().catch(() => snap.at)
    const session: Session = { snap, loops: all, launches: sent, history: past, runs: known.runs }
    const everyone = rowsOf(session, 'todos')
    const finished = historyRowsOf(session, everyone)
    const focused = [...everyone, ...finished].find(row => row.id === seen.detail)

    return drawPane({
      ui: $.ui.resolve(e),
      rows: seen.filter === 'historico' ? finished : rowsOf(session, seen.filter),
      everyone,
      finishedCount: finished.filter(row => row.council === undefined).length,
      view: seen,
      now,
      columns: e.props.bodyColumns,
      frame: Math.floor(snap.at / POLL_MS),
      isWidget: e.props.placement === 'widget',
      hasSvg: e.surface !== 'terminal',
      focus:
        focused === undefined
          ? undefined
          : { row: focused, trail: steps.id === focused.id ? steps : undefined },
      onOpen: async id => {
        await update($, view, now => ({ ...now, detail: id, isPromptOpen: false }))
        await loadTrail($, id)
      },
      onBack: () =>
        update($, view, now => ({
          filter: now.filter,
          isPromptOpen: false,
          compact: now.compact,
        })),
      onPrompt: () => update($, view, now => ({ ...now, isPromptOpen: !now.isPromptOpen })),
      onFilter: filter => update($, view, now => ({ ...now, filter })),
      onCompact: step =>
        step === 'run'
          ? compactNow($)
          : update($, view, now =>
              withCompact(now, { state: step === 'arm' ? 'armed' : 'idle' }),
            ),
    })
  })
}
