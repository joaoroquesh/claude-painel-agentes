import type { AgentInfo, On, SessionMessage } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const START = 1_700_000_000_000
const PANE = {
  plugin: 'agentes',
  component: 'Pane',
  requestId: 'agentes',
  props: {
    title: 'Agentes',
    isFocused: false,
    bodyColumns: 48,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const
const SESSION = { cwd: '/', surface: 'desktop', isInteractive: true } as const

const agent = (over: Partial<AgentInfo> = {}): AgentInfo => ({
  id: 'a1',
  description: 'Mapear rotas',
  type: 'Explore',
  status: 'running',
  kind: 'local_agent',
  taskStatus: 'running',
  label: 'Lendo as rotas da API',
  startTime: START - 65_000,
  cwd: '/projeto',
  model: 'claude-opus-5-5',
  effort: 'high',
  contextWindowSize: 200_000,
  tokenCount: 84_000,
  tokenSamples: [60_000, 72_000, 84_000],
  hasRow: true,
  ...over,
})

type World = { agents?: AgentInfo[]; messages?: SessionMessage[] }

// Nada fica abaixo do mod num teste: estes ganchos respondem pelo app.
const world = (on: On, { agents = [], messages = [] }: World = {}) => {
  const clock = mock.clock(on, { now: START })
  on('command.register', () => ({ value: { command: 'agentes' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('agent.list', () => ({ value: agents }))
  on('session.model', () => ({ value: 'claude-fable-5-2' }))
  on('session.messages', () => ({ value: messages }))
  on('session.usage', () => ({
    value: {
      startedAt: START,
      context: { tokens: 50_000, window: 200_000, percent: 25 },
      rateLimits: [],
    },
  }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))

  return clock
}

const stepOf = (toolUses: { name: string; input: unknown }[]) =>
  async function* (_: unknown, e: { turnId: string; index: number }) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses,
      stopReason: 'tool_use' as const,
      usage: null,
    }
  }

test('cada agente mostra modelo, esforço, contexto e tempo, em toda superfície', async ($, on) => {
  const clock = world(on, { agents: [agent()] })
  await $.session.start(SESSION)
  await clock.advance(1000)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })

    expect(await ui.find({ key: 'abrir-a1' })).toBeDefined()
    expect(
      await ui.find({ type: 'Text', text: /Opus 5\.5 · esforço high · Explore/ }),
    ).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^42%$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /84k de 200k tokens/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^1min 0\ds$/ })).toBeDefined()
    // Em execução: um desenho que pulsa onde há Svg, um caractere no terminal.
    const spinner = await ui.find({ type: 'Text', text: /^[◐◓◑◒]$/ })
    expect(spinner === undefined).toBe(surface !== 'terminal')
    // A conversa principal entra na lista com o contexto da sessão.
    expect(await ui.find({ type: 'Text', text: /^25%$/ })).toBeDefined()
    await ui.unmount()
  }
})

test('modelo, esforço e a ferramenta em uso vêm do pedido ao modelo', async ($, on) => {
  world(on)
  on(
    'turn.step',
    stepOf([{ name: 'Bash', input: { command: 'ls', description: 'Listar arquivos' } }]),
  )
  await $.session.start(SESSION)
  await $.turn.start({ text: 'oi', turnId: 't1' })

  const step = $.turn.step({
    turnId: 't1',
    index: 0,
    model: 'claude-opus-5-5',
    effort: 'xhigh',
    messageCount: 1,
  })
  for await (const chunk of step) void chunk

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(
    await ui.find({ type: 'Text', text: /Opus 5\.5 · esforço xhigh · principal/ }),
  ).toBeDefined()
  expect(
    (await ui.find({ type: 'Text', text: /Bash/ }))?.text,
  ).toBe('Bash · Listar arquivos')
  await ui.unmount()
})

test('abrir um agente mostra o prompt enviado e o andamento', async ($, on) => {
  const clock = world(on, {
    agents: [agent()],
    messages: [
      { role: 'user', text: 'Mapeie as rotas da API e liste as públicas.', toolUses: [] },
      {
        role: 'assistant',
        text: 'Vou começar pelo arquivo de rotas.',
        toolUses: [
          {
            tool_use_id: 'u1',
            tool: 'Read',
            input: { file_path: '/projeto/src/rotas.ts' },
            text: 'ok',
          },
          { tool_use_id: 'u2', tool: 'Grep', input: { pattern: 'router\\.' } },
        ],
      },
    ],
  })
  on('agent.spawn', () => ({ model: 'claude-opus-5-5', agentId: 'a1' }))
  await $.session.start(SESSION)
  await $.agent.spawn({
    prompt: 'Mapeie as rotas da API e liste as públicas.',
    description: 'Mapear rotas',
    subagentType: 'Explore',
    tool_use_id: 'spawn-1',
    provider: { plugin: 'engine', tier: 'builtin' },
    parentModel: 'claude-fable-5-2',
    background: true,
    fork: false,
  })
  await clock.advance(1000)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'abrir-a1' })

    expect(await ui.find({ type: 'Text', text: /^Prompt enviado$/ })).toBeDefined()
    expect(
      await ui.find({ type: 'Text', text: /^Mapeie as rotas da API e liste as públicas\.$/ }),
    ).toBeDefined()
    expect(
      await ui.find({ type: 'Text', text: /^Vou começar pelo arquivo de rotas\.$/ }),
    ).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^✓ Read · src\/rotas\.ts$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^◌ Grep · router/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Lendo as rotas da API/ })).toBeDefined()

    await ui.press({ key: 'voltar' })
    expect(await ui.find({ type: 'Text', text: /^Prompt enviado$/ })).toBeUndefined()
    expect(await ui.find({ key: 'abrir-a1' })).toBeDefined()
    await ui.unmount()
  }
})

test('um agente lançado antes do mod tem o prompt lido da conversa dele', async ($, on) => {
  const clock = world(on, {
    agents: [agent()],
    messages: [{ role: 'user', text: 'Prompt antigo do agente.', toolUses: [] }],
  })
  await $.session.start(SESSION)
  await clock.advance(1000)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'abrir-a1' })

  expect(
    await ui.find({ type: 'Text', text: /^Prompt antigo do agente\.$/ }),
  ).toBeDefined()
  await ui.unmount()
})

test('o detalhe da conversa principal mostra o último pedido da pessoa', async ($, on) => {
  world(on)
  on('prompt.submit', (_, e) => ({ text: e.text }))
  await $.session.start(SESSION)
  await $.prompt.submit({ text: 'Quero ver os agentes.', wait: false, origin: { kind: 'composer' } })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'abrir-main' })

  expect(await ui.find({ type: 'Text', text: /^Seu último pedido$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Quero ver os agentes\.$/ })).toBeDefined()
  await ui.unmount()
})

// As fatias do mapa são os únicos desenhos com esta altura.
const slicesOf = async (ui: { findAll: (query: { type: string }) => Promise<{ props: Record<string, unknown> }[]> }) =>
  (await ui.findAll({ type: 'Svg' })).filter(drawing => drawing.props.height === 44)

test('o mapa da sessão liga cada agente a quem o lançou e abre o detalhe no clique', async ($, on) => {
  const clock = world(on, {
    agents: [
      agent(),
      agent({ id: 'a2', description: 'Ler config', parentId: 'a1' }),
      agent({ id: 'a3', description: 'Revisar testes', status: 'completed', taskStatus: 'completed' }),
    ],
  })
  await $.session.start(SESSION)
  await clock.advance(1000)

  const desktop = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const slices = await slicesOf(desktop)

  // Principal, o agente, o agente que ele lançou (um nível para dentro) e o concluído.
  expect(slices.map(slice => slice.props.width)).toEqual([40, 64, 88, 64])
  // Um ponto percorre o caminho de cada agente em execução, e só deles.
  expect(slices.map(slice => String(slice.props.source).includes('<animateMotion'))).toEqual([
    false,
    true,
    true,
    false,
  ])
  expect(
    await desktop.find({ type: 'Text', text: /^3 agentes lançados: 2 trabalhando agora, 1 concluído\.$/ }),
  ).toBeDefined()

  await desktop.press({ key: 'mapa-a2' })
  expect(await desktop.find({ type: 'Text', text: /^Prompt enviado$/ })).toBeDefined()
  expect(await desktop.find({ type: 'Text', text: /^Ler config$/ })).toBeDefined()
  await desktop.press({ key: 'voltar' })
  await desktop.unmount()

  // O terminal não desenha Svg: fica a frase.
  const terminal = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await terminal.find({ type: 'Svg' })).toBeUndefined()
  expect(await terminal.find({ key: 'mapa-a1' })).toBeUndefined()
  expect(await terminal.find({ type: 'Text', text: /3 agentes lançados/ })).toBeDefined()
  await terminal.unmount()
})

test('o filtro Ativos não pendura um agente em quem não o lançou', async ($, on) => {
  const clock = world(on, {
    agents: [
      agent({ id: 'a1', description: 'Mapear rotas', startTime: START - 5000 }),
      agent({ id: 'x', description: 'Planejar', status: 'completed', taskStatus: 'completed' }),
      agent({ id: 'b', description: 'Ler config', parentId: 'x' }),
      agent({ id: 'o', description: 'Esperar', status: 'idle', taskStatus: 'running' }),
    ],
  })
  await $.session.start(SESSION)
  await clock.advance(1000)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'filtro-ativos' })

  // Quem lançou "Ler config" já terminou e saiu da lista: os dois agentes
  // ficam no mesmo nível, ligados à conversa principal.
  expect((await slicesOf(ui)).map(slice => slice.props.width)).toEqual([40, 64, 64])
  expect(
    await ui.find({
      type: 'Text',
      text: /^4 agentes lançados: 2 trabalhando agora, 1 concluído, 1 ocioso\.$/,
    }),
  ).toBeDefined()
  await ui.unmount()
})

test('cada agente e a conversa principal mostram os tokens gastos', async ($, on) => {
  const clock = world(on, {
    agents: [
      agent({
        usage: [
          {
            model: 'claude-opus-5-5',
            input_tokens: 12_000,
            output_tokens: 8_000,
            cache_read_input_tokens: 280_000,
            cache_creation_input_tokens: 12_000,
          },
        ],
      }),
    ],
  })
  on('turn.step', async function* (_: unknown, e: { turnId: string; index: number }) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: [],
      stopReason: 'end_turn' as const,
      usage: {
        model: 'claude-fable-5-2',
        input_tokens: 1_000,
        output_tokens: 2_000,
        cache_read_input_tokens: 40_000,
        cache_creation_input_tokens: 2_000,
      },
    }
  })
  await $.session.start(SESSION)
  await $.turn.start({ text: 'oi', turnId: 't1' })
  const step = $.turn.step({
    turnId: 't1',
    index: 0,
    model: 'claude-fable-5-2',
    effort: 'high',
    messageCount: 1,
  })
  for await (const chunk of step) void chunk
  await clock.advance(1000)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Explore · 312k tokens gastos$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /principal · 45k tokens gastos$/ })).toBeDefined()

  await ui.press({ key: 'abrir-a1' })
  expect(await ui.find({ type: 'Text', text: /^312k no total$/ })).toBeDefined()
  expect(
    await ui.find({
      type: 'Text',
      text: /^12k de entrada · 8k de saída · 280k lidos do cache · 12k gravados no cache$/,
    }),
  ).toBeDefined()
  await ui.unmount()
})

test('a conversa principal compacta o contexto depois de uma confirmação', async ($, on) => {
  world(on)
  let compactions = 0
  on('session.compact', () => {
    compactions += 1

    return {
      messages: [{ role: 'user' as const, text: 'Resumo da conversa.', toolUses: [] }],
      tokensBefore: 124_000,
      tokensAfter: 18_000,
    }
  })
  await $.session.start(SESSION)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'compactar' })
  expect(compactions).toBe(0)
  await ui.press({ key: 'compactar-nao' })
  expect(await ui.find({ key: 'compactar-sim' })).toBeUndefined()

  await ui.press({ key: 'compactar' })
  await ui.press({ key: 'compactar-sim' })
  expect(compactions).toBe(1)
  expect(
    await ui.find({ type: 'Text', text: /^Contexto compactado: de 124k para 18k tokens\.$/ }),
  ).toBeDefined()
  await ui.unmount()
})

test('com a conversa principal em um turno, o botão de compactar some', async ($, on) => {
  world(on)
  await $.session.start(SESSION)
  await $.turn.start({ text: 'oi', turnId: 't1' })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'compactar' })).toBeUndefined()
  await ui.unmount()
})

test('o filtro Ativos esconde quem já terminou', async ($, on) => {
  const clock = world(on, {
    agents: [
      agent(),
      agent({ id: 'a2', description: 'Revisar testes', status: 'completed', taskStatus: 'completed' }),
    ],
  })
  await $.session.start(SESSION)
  await clock.advance(1000)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'abrir-a2' })).toBeDefined()

  await ui.press({ key: 'filtro-ativos' })
  expect(await ui.find({ key: 'abrir-a2' })).toBeUndefined()
  expect(await ui.find({ key: 'abrir-a1' })).toBeDefined()
  await ui.unmount()
})

test('um valor guardado por uma versão anterior é recusado', async ($, on) => {
  on('state.get', () => ({ value: { value: { agents: 'antigo' }, version: 1 } }))

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  expect(await ui.find({ key: 'abrir-main' })).toBeDefined()
  expect(
    await ui.find({ type: 'Text', text: /Os agentes aparecem aqui/ }),
  ).toBeDefined()
  await ui.unmount()
})
