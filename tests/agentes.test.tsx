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

type World = {
  agents?: AgentInfo[]
  messages?: SessionMessage[]
  // O que o armazenamento entre sessões já guarda, por chave.
  stored?: Record<string, unknown>
  // O id da sessão, que um /clear troca no meio do processo.
  sessionId?: () => string
}

// Nada fica abaixo do mod num teste: estes ganchos respondem pelo app.
const world = (
  on: On,
  { agents = [], messages = [], stored = {}, sessionId = () => 'sessao-1' }: World = {},
) => {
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
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.id', () => ({ value: sessionId() }))
  on('store.get', (_, e) => ({ value: stored[e.key] }))
  on('store.set', (_, e) => {
    stored[e.key] = e.value

    return { value: undefined }
  })
  on('store.keys', () => ({ value: Object.keys(stored) }))
  on('store.delete', (_, e) => {
    delete stored[e.key]

    return { value: undefined }
  })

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

const WORKFLOW_SCRIPT = `export const meta = {
  name: 'revisar-mudancas',
  description: 'Revisa as mudanças por dimensão e confere cada achado',
  phases: [{ title: 'Revisar' }],
}`

const seat = (index: number, description: string) => ({
  prompt: `Tarefa ${index} do roteiro.`,
  description,
  subagentType: 'workflow',
  tool_use_id: 'workflow-1',
  provider: { plugin: 'engine', tier: 'builtin' } as const,
  parentModel: 'claude-fable-5-2',
  background: true,
  fork: false,
  workflow: { runId: 'wf_1', agentIndex: index },
})

const endOf = (agentId: string, answer: string) => ({
  turnId: `turno-${agentId}`,
  agentId,
  answer,
  durationMs: 42_000,
  isAborted: false,
  reason: 'answer' as const,
})

test('os agentes de um workflow aparecem juntos, como um conselho', async ($, on) => {
  const clock = world(on)
  on('turn.step', stepOf([{ name: 'Workflow', input: { script: WORKFLOW_SCRIPT } }]))
  let spawned = 0
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: `w${(spawned += 1)}` }))
  await $.session.start(SESSION)
  await $.turn.start({ text: 'ultracode', turnId: 't1' })
  const asked = $.turn.step({
    turnId: 't1',
    index: 0,
    model: 'claude-fable-5-2',
    effort: 'high',
    messageCount: 1,
  })
  for await (const chunk of asked) void chunk

  await $.agent.spawn(seat(1, 'revisar:erros'))
  await $.agent.spawn(seat(2, 'revisar:desempenho'))
  await $.turn.start({ text: 'Tarefa 1', turnId: 'turno-w1', agentId: 'w1' })
  await $.turn.start({ text: 'Tarefa 2', turnId: 'turno-w2', agentId: 'w2' })
  await clock.advance(1000)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // Principal, o cabeçalho do conselho e os dois agentes dele, um nível para dentro.
  expect((await slicesOf(ui)).map(slice => slice.props.width)).toEqual([40, 64, 88, 88])
  expect(
    await ui.findAll({ type: 'Text', text: /^Conselho · revisar-mudancas$/ }),
  ).toHaveLength(2)
  expect(await ui.find({ type: 'Text', text: /^0 de 2 terminaram$/ })).toBeDefined()
  expect(
    await ui.find({ type: 'Text', text: /2 trabalhando agora\. 1 conselho em andamento\.$/ }),
  ).toBeDefined()
  await ui.unmount()

  await $.turn.complete(endOf('w1', 'Nenhum erro encontrado.'))
  await clock.advance(1000)

  // Quem terminou continua no conselho enquanto o outro trabalha.
  const later = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await later.find({ type: 'Text', text: /^1 de 2 terminaram$/ })).toBeDefined()
  expect(await later.find({ key: 'mapa-w1' })).toBeDefined()

  await later.press({ key: 'filtro-historico' })
  expect(await later.find({ key: 'filtro-historico' })).toMatchObject({
    props: { label: 'Histórico (1)' },
  })
  await later.press({ key: 'abrir-w1' })
  expect(await later.find({ type: 'Text', text: /^Resultado$/ })).toBeDefined()
  expect(await later.find({ type: 'Text', text: /^Nenhum erro encontrado\.$/ })).toBeDefined()
  expect(await later.find({ type: 'Text', text: /^Tarefa 1 do roteiro\.$/ })).toBeDefined()
  await later.unmount()
})

test('quem termina e sai da lista do app continua no histórico', async ($, on) => {
  const stored: Record<string, unknown> = {}
  const agents = [agent()]
  const clock = world(on, { agents, stored })
  on('agent.spawn', () => ({ model: 'claude-opus-5-5', agentId: 'a1' }))
  await $.session.start(SESSION)
  await $.agent.spawn({
    prompt: 'Mapeie as rotas da API.',
    description: 'Mapear rotas',
    subagentType: 'Explore',
    tool_use_id: 'spawn-1',
    provider: { plugin: 'engine', tier: 'builtin' },
    parentModel: 'claude-fable-5-2',
    background: true,
    fork: false,
  })
  await clock.advance(1000)

  agents[0] = agent({ status: 'completed', taskStatus: 'completed' })
  await clock.advance(1000)
  agents.length = 0
  await clock.advance(1000)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'abrir-a1' })).toBeUndefined()

  await ui.press({ key: 'filtro-historico' })
  expect(await ui.find({ key: 'abrir-a1' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Concluído · agora há pouco · Opus 5\.5/ })).toBeDefined()

  await ui.press({ key: 'abrir-a1' })
  expect(await ui.find({ type: 'Text', text: /^Mapeie as rotas da API\.$/ })).toBeDefined()
  await ui.unmount()

  // O histórico também fica guardado para depois desta sessão.
  expect(stored['historico:sessao-1']).toMatchObject({
    records: [{ id: 'a1', status: 'completed' }],
  })
})

test('o histórico de uma sessão volta do armazenamento quando ela recomeça', async ($, on) => {
  world(on, {
    stored: {
      'historico:sessao-1': {
        records: [
          {
            id: 'antigo',
            title: 'Auditar permissões',
            type: 'Explore',
            status: 'completed',
            endedAt: START - 3_600_000,
            seat: { runId: 'wf_9', index: 1 },
          },
          { sem: 'forma' },
        ],
        runs: { wf_9: { name: 'auditoria', summary: '', at: START - 3_700_000 } },
      },
    },
  })
  await $.session.start(SESSION)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'filtro-historico' })
  expect(await ui.find({ key: 'abrir-antigo' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Concluído · há 1 h · Explore$/ })).toBeDefined()
  // O nome do conselho volta junto com os agentes dele.
  expect(await ui.find({ type: 'Text', text: /^Conselho · auditoria$/ })).toBeDefined()
  await ui.unmount()
})

test('dois agentes de um conselho que terminam juntos ficam os dois no histórico', async ($, on) => {
  const stored: Record<string, unknown> = {}
  const clock = world(on, { stored })
  let spawned = 0
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: `w${(spawned += 1)}` }))
  await $.session.start(SESSION)
  await $.agent.spawn(seat(1, 'revisar:erros'))
  await $.agent.spawn(seat(2, 'revisar:desempenho'))
  await $.turn.start({ text: 'Tarefa 1', turnId: 'turno-w1', agentId: 'w1' })
  await $.turn.start({ text: 'Tarefa 2', turnId: 'turno-w2', agentId: 'w2' })

  await Promise.all([
    $.turn.complete(endOf('w1', 'Sem erros.')),
    $.turn.complete(endOf('w2', 'Sem lentidão.')),
  ])
  await clock.advance(1000)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'filtro-historico' })
  expect(await ui.find({ key: 'abrir-w1' })).toBeDefined()
  expect(await ui.find({ key: 'abrir-w2' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^2 de 2 terminaram$/ })).toBeDefined()
  await ui.unmount()
  expect(stored['historico:sessao-1']).toMatchObject({ records: [{ id: 'w2' }, { id: 'w1' }] })
})

test('o nome de um roteiro que não lançou ninguém não vai para o conselho seguinte', async ($, on) => {
  const clock = world(on)
  const scripts = [
    `export const meta = { name: 'negado', description: 'Nunca rodou' }`,
    `const agentName = 'x'\nexport const meta = { agentName: 'errado', name: 'auditar-rotas', description: 'Confere as rotas' }`,
  ]
  let asked = 0
  on('turn.step', async function* (_: unknown, e: { turnId: string; index: number }) {
    const script = scripts[asked] ?? ''
    asked += 1

    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: [{ name: 'Workflow', input: { script } }],
      stopReason: 'tool_use' as const,
      usage: null,
    }
  })
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'w1' }))
  await $.session.start(SESSION)
  await $.turn.start({ text: 'ultracode', turnId: 't1' })
  for (const index of [0, 1]) {
    const step = $.turn.step({
      turnId: 't1',
      index,
      model: 'claude-fable-5-2',
      effort: 'high',
      messageCount: 1,
    })
    for await (const chunk of step) void chunk
  }
  await $.agent.spawn(seat(1, 'auditar:publicas'))
  await $.turn.start({ text: 'Tarefa 1', turnId: 'turno-w1', agentId: 'w1' })
  await clock.advance(1000)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.findAll({ type: 'Text', text: /^Conselho · auditar-rotas$/ })).toHaveLength(2)
  expect(await ui.find({ type: 'Text', text: /negado|errado/ })).toBeUndefined()
  await ui.unmount()
})

test('depois de um /clear o painel segue lendo e o histórico começa do zero', async ($, on) => {
  const stored: Record<string, unknown> = {}
  const agents: AgentInfo[] = []
  let sessionId = 'sessao-1'
  const clock = world(on, { agents, stored, sessionId: () => sessionId })
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'w1' }))
  await $.session.start(SESSION)
  await $.agent.spawn(seat(1, 'revisar:erros'))
  await $.turn.start({ text: 'Tarefa 1', turnId: 'turno-w1', agentId: 'w1' })
  await $.turn.complete(endOf('w1', 'Sem erros.'))
  await clock.advance(1000)

  await $.session.end({
    reason: 'clear',
    sessionId: 'sessao-1',
    resume: { sessionId: 'sessao-1' } as never,
  })
  sessionId = 'sessao-2'
  agents.push(agent())
  await clock.advance(2000)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // A leitura periódica continuou: o agente da conversa nova aparece.
  expect(await ui.find({ key: 'abrir-a1' })).toBeDefined()
  await ui.press({ key: 'filtro-historico' })
  expect(await ui.find({ key: 'abrir-w1' })).toBeUndefined()
  await ui.unmount()
  expect(stored['historico:sessao-1']).toMatchObject({ records: [{ id: 'w1' }] })
  expect(stored['historico:sessao-2']).toBeUndefined()
})

test('um agente que o painel nunca viu trabalhando não ganha duração', async ($, on) => {
  const clock = world(on, {
    agents: [agent({ status: 'completed', taskStatus: 'completed' })],
  })
  await $.session.start(SESSION)
  await clock.advance(3000)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'abrir-a1' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^\d+min \d\ds$|^\d+s$/ })).toBeUndefined()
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
