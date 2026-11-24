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
  detailOf,
  isActive,
  plusUsage,
  rowsOf,
  tokensText,
} from './rows'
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
// A lista de agentes pode demorar a mostrar quem acabou de ser lançado.
const LAUNCH_GRACE_MS = 5 * 60_000
const NO_AGENTS: Snapshot = { at: 0, main: { model: '', window: 0 }, agents: [] }
const NO_LOOPS: Record<string, Loop> = {}
const NO_LAUNCHES: Record<string, Launch> = {}
const NO_TRAIL: Trail = { id: '', entries: [], isUnavailable: false }
const FIRST_VIEW: View = { filter: 'todos', isPromptOpen: false, compact: { state: 'idle' } }

// Mude a etiqueta quando o formato mudar: ela recusa o que uma versão
// anterior guardou, que sobrevive a uma recarga do mod.
const loops = atom({ plugin: 'agentes', key: 'loops' } as const, NO_LOOPS, {
  shape: 'loops-3',
})
const launches = atom({ plugin: 'agentes', key: 'launches' } as const, NO_LAUNCHES, {
  shape: 'launches-1',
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

let ticker: Timer | undefined
let isPolling = false
let waitedTicks = 0
let focusTicks = 0
let hasPollFailed = false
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
  // Quem já chega parado fica sem hora de término.
  endedAt:
    isActive(agent.status) || agent.status === 'idle' || before === undefined
      ? undefined
      : (before.endedAt ?? at),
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
    agents: [...list]
      .sort((a, b) => b.startTime - a.startTime)
      .slice(0, AGENT_LIMIT)
      .map(agent => cardOf(agent, known.get(agent.id), at)),
  }
}

const prune = async ($: EngineInterface, now: Snapshot) => {
  const listed = new Set(now.agents.map(agent => agent.id))
  const isLoopKept = ([id, loop]: [string, Loop]) =>
    id === MAIN ||
    listed.has(id) ||
    (loop.isBusy && now.at - loop.touchedAt < STRAY_TTL_MS)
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
  const before = await read($, snapshot)
  const now = await readSnapshot($, before)
  const all = await read($, loops)
  const isLive =
    all[MAIN]?.isBusy === true || now.agents.some(agent => isActive(agent.status))

  if (isLive || withoutClock(before) !== withoutClock(now)) {
    await update($, snapshot, () => now)
  }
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

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'agentes',
      description: 'Abre o painel com os agentes desta sessão',
    })
    void $.ui.open({ id: PANE, title: TITLE })
    // Uma compactação que a recarga interrompeu não fica presa na tela.
    await update($, view, now => withCompact(now, { state: 'idle' }))
    startPolling($)

    return next(e)
  })

  on('session.end', ($, e, next) => {
    ticker?.cancel()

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
      const launch: Launch = {
        prompt: clip(e.prompt, PROMPT_LIMIT),
        title: e.description,
        type: e.workflow === undefined ? e.subagentType : 'workflow',
        at: await $.clock.now(),
      }
      await update($, launches, all => ({ ...all, [id]: launch }))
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
    await patchLoop($, e.agentId ?? MAIN, loop => ({
      ...loop,
      isBusy: false,
      since: at,
      touchedAt: at,
      running: [],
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
    const [snap, all, sent, steps, seen] = await Promise.all([
      read($, snapshot),
      read($, loops),
      read($, launches),
      read($, trail),
      read($, view),
    ])
    const everyone = rowsOf(snap, all, sent, 'todos')
    const focused = everyone.find(row => row.id === seen.detail)

    return drawPane({
      ui: $.ui.resolve(e),
      rows: rowsOf(snap, all, sent, seen.filter),
      everyone,
      view: seen,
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
