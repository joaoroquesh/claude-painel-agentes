export type ToolRun = { id: string; tool: string; detail: string; at: number }

/** Os tokens que um laço já gastou, somados de todos os pedidos dele ao modelo. */
export type Spent = { input: number; output: number; cacheRead: number; cacheWrite: number }

/** O que os eventos contam de um laço de modelo: a conversa principal ou um agente. */
export type Loop = {
  isBusy: boolean
  since: number
  touchedAt: number
  model?: string
  effort?: string | number
  running: ToolRun[]
  recent: ToolRun[]
  // O que os pedidos deste laço gastaram desde que o painel os acompanha.
  spent: Spent
}

/** O pedido que pôs um laço para trabalhar: o prompt de um agente ou o da pessoa. */
export type Launch = { prompt: string; title: string; type: string; at: number }

export type AgentCard = {
  id: string
  parentId?: string
  title: string
  type: string
  status: string
  summary: string
  model?: string
  effort?: string | number
  window?: number
  tokens: number
  samples: number[]
  startedAt: number
  endedAt?: number
  cwd: string
  usd?: number
  spent?: Spent
}

/** A leitura periódica do que o app sabe dos agentes. */
export type Snapshot = {
  at: number
  main: { model: string; tokens?: number; window: number; usd?: number }
  agents: AgentCard[]
}

export type TrailEntry = {
  kind: 'fala' | 'ferramenta' | 'mensagem'
  text: string
  isDone: boolean
  isError: boolean
}

/** Os passos mais recentes do agente aberto no detalhe, do mais novo ao mais antigo. */
export type Trail = { id: string; entries: TrailEntry[]; isUnavailable: boolean }

/** O pedido de compactar a conversa: à espera da confirmação, em curso, ou o que deu. */
export type Compaction = { state: 'idle' | 'armed' | 'running'; note?: string }

export type View = {
  filter: 'ativos' | 'todos'
  detail?: string
  isPromptOpen: boolean
  compact: Compaction
}

declare module 'claude-code' {
  interface PluginState {
    agentes: {
      loops: Shaped<Record<string, Loop>>
      launches: Shaped<Record<string, Launch>>
      snapshot: Shaped<Snapshot>
      trail: Shaped<Trail>
      view: Shaped<View>
    }
  }
}
