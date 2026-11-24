import type { Color, ElementTable, RenderElement } from 'claude-code'

import type { Trail, TrailEntry, View } from '../types'
import { ACCENT, LEVEL_HEX, QUIET, railsOf, storyOf } from './map'
import {
  MAIN,
  agoText,
  clip,
  clockText,
  isActive,
  isAgent,
  levelOf,
  modelName,
  spentTotal,
  statusWord,
  tokensText,
  toolLine,
} from './rows'
import type { Row } from './rows'

/** O agente aberto no detalhe; sem `trail`, os passos dele ainda não chegaram. */
export type Focus = { row: Row; trail: Trail | undefined }

export type Scene = {
  ui: ElementTable
  // As linhas que o filtro deixa passar e, em `everyone`, a sessão inteira.
  rows: Row[]
  everyone: Row[]
  // Quantos agentes já terminaram nesta conversa, para a aba do histórico.
  finishedCount: number
  // A hora desta leitura: o "há quanto tempo" do histórico parte dela.
  now: number
  view: View
  columns: number
  // Avança uma vez por segundo: é o quadro do indicador onde não há Svg.
  frame: number
  isWidget: boolean
  // O terminal recebe a mesma tabela de elementos, mas não desenha Svg.
  hasSvg: boolean
  focus: Focus | undefined
  onOpen: (id: string) => Promise<unknown>
  onBack: () => Promise<unknown>
  onPrompt: () => Promise<unknown>
  onFilter: (filter: View['filter']) => Promise<unknown>
  // Compactar pede, confirma ou desiste: a confirmação é o passo `run`.
  onCompact: (step: 'arm' | 'run' | 'cancel') => Promise<unknown>
}

const SPIN = ['◐', '◓', '◑', '◒']
const MARKS: Record<string, string> = {
  pending: '○',
  waiting: '◍',
  idle: '·',
  completed: '✓',
  failed: '✕',
  killed: '■',
}
const TONES: Record<string, Color> = {
  running: 'claude',
  waiting: 'warning',
  completed: 'success',
  failed: 'error',
  killed: 'error',
}
const PULSE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16"><circle cx="8" cy="8" r="3" fill="${ACCENT}"/><circle cx="8" cy="8" r="3" fill="none" stroke="${ACCENT}" stroke-width="1.5"><animate attributeName="r" values="3;7.2" dur="1.4s" repeatCount="indefinite"/><animate attributeName="opacity" values="0.9;0" dur="1.4s" repeatCount="indefinite"/></circle></svg>`
const SPARK_WIDTH = 96
const SPARK_HEIGHT = 18
const BAR_MIN = 8
// A barra desenhada: fina, e um pouco mais estreita que o espaço estimado,
// porque a largura real de uma coluna do painel o mod não conhece.
const BAR_CELL_PX = 6.5
const BAR_MAX_PX = 420
const BAR_HEIGHT = 6
const MAP_TITLE_MIN = 16
const MAP_TITLE_RESERVE = 14
// A partir daqui o contexto pesa, e o painel lembra que dá para compactar.
const HEAVY_SHARE = 0.6
// Borda, respiro e o percentual ao lado da barra.
const BAR_RESERVE = 12
const INDENT = 2
const PROMPT_PREVIEW_LINES = 8
const PROMPT_PREVIEW_LENGTH = 400

const sparkOf = (samples: number[], color: string) => {
  const low = Math.min(...samples)
  const span = Math.max(...samples) - low || 1
  const points = samples
    .map((value, index) => {
      const x = (index / (samples.length - 1)) * (SPARK_WIDTH - 2) + 1
      const y = SPARK_HEIGHT - 3 - ((value - low) / span) * (SPARK_HEIGHT - 6)

      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}" width="${SPARK_WIDTH}" height="${SPARK_HEIGHT}"><polyline points="${points}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`
}

const barOf = (share: number, color: string, width: number) => {
  const filled = share > 0 ? Math.max(BAR_HEIGHT, width * share) : 0

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${BAR_HEIGHT}" width="${width}" height="${BAR_HEIGHT}"><rect width="${width}" height="${BAR_HEIGHT}" rx="${BAR_HEIGHT / 2}" fill="${QUIET}" fill-opacity="0.25"/><rect width="${filled.toFixed(1)}" height="${BAR_HEIGHT}" rx="${BAR_HEIGHT / 2}" fill="${color}"/></svg>`
}

const spentText = (row: Row) =>
  row.spent === undefined ? '' : `${tokensText(spentTotal(row.spent))} tokens gastos`

const factsOf = (row: Row) =>
  [
    row.model === undefined ? '' : modelName(row.model),
    row.effort === undefined
      ? ''
      : `esforço ${row.effort}${row.isEffortInherited ? ' (da sessão)' : ''}`,
    row.type,
  ]
    .filter(Boolean)
    .join(' · ')

const svgOf = ({ ui, hasSvg }: Scene) => (hasSvg && 'Svg' in ui ? ui.Svg : undefined)

const mark = (scene: Scene, row: Row): RenderElement => {
  const { ui, frame } = scene
  const Svg = svgOf(scene)

  if (row.status === 'running' && Svg !== undefined) {
    return <Svg source={PULSE} alt="Em execução" width={16} height={16} isInteractive />
  }

  const glyph =
    row.status === 'running' ? SPIN[frame % SPIN.length] : MARKS[row.status]

  return <ui.Text color={TONES[row.status] ?? 'inactive'}>{glyph ?? '·'}</ui.Text>
}

const elapsed = (scene: Scene, row: Row): RenderElement | false =>
  row.elapsedMs !== undefined && (
    <scene.ui.Text tabular dimColor>
      {clockText(row.elapsedMs)}
    </scene.ui.Text>
  )

const heading = (scene: Scene, title: string): RenderElement => (
  <scene.ui.Text dimColor weight="semibold" size="caption">
    {title}
  </scene.ui.Text>
)

const meter = (scene: Scene, row: Row, hasTrend = false): RenderElement | false => {
  const { ui, columns } = scene
  const { Box, Text } = ui
  if (row.tokens === undefined || !row.window) return false

  const share = Math.min(1, row.tokens / row.window)
  const level = levelOf(share)
  const percent = `${Math.round(share * 100)}%`
  const cells = Math.max(BAR_MIN, columns - BAR_RESERVE - row.depth * INDENT)
  const filled = Math.round(cells * share)
  const width = Math.min(BAR_MAX_PX, Math.round(cells * BAR_CELL_PX))
  const Svg = svgOf(scene)

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={1} alignItems="center">
        {Svg !== undefined ? (
          <Svg
            source={barOf(share, LEVEL_HEX[level], width)}
            alt={`Contexto usado: ${percent}`}
            width={width}
            height={BAR_HEIGHT}
          />
        ) : (
          <Box flexDirection="row" width={cells} height={1} backgroundColor="subtle">
            {filled > 0 && <Box width={filled} height={1} backgroundColor={level} />}
          </Box>
        )}
        <Text tabular>{percent}</Text>
      </Box>
      <Box flexDirection="row" justifyContent="space-between" alignItems="center">
        <Text dimColor size="caption">
          {`${tokensText(row.tokens)} de ${tokensText(row.window)} tokens de contexto`}
        </Text>
        {hasTrend && new Set(row.samples).size > 1 && Svg !== undefined && (
          <Svg
            source={sparkOf(row.samples, LEVEL_HEX[level])}
            alt="Crescimento do contexto nos últimos instantes"
            width={SPARK_WIDTH}
            height={SPARK_HEIGHT}
          />
        )}
      </Box>
    </Box>
  )
}

const compactConfirm = (scene: Scene): RenderElement => {
  const { Box, Text, Button } = scene.ui

  return (
    <Box flexDirection="column">
      <Text>Compactar troca a conversa até aqui por um resumo. Não dá para desfazer.</Text>
      <Box flexDirection="row" gap={1}>
        <Button
          key="compactar-sim"
          label="Compactar agora"
          variant="primary"
          onPress={() => scene.onCompact('run')}
        />
        <Button key="compactar-nao" label="Cancelar" onPress={() => scene.onCompact('cancel')} />
      </Box>
    </Box>
  )
}

// Só a conversa principal compacta, e só parada: no meio de um turno o app recusa.
const compactPart = (scene: Scene, row: Row): RenderElement | false => {
  if (row.id !== MAIN) return false

  const { Box, Text, Button } = scene.ui
  const { state, note } = scene.view.compact
  if (state === 'running') return <Text dimColor>Compactando o contexto…</Text>
  if (state === 'armed') return compactConfirm(scene)

  const isBusy = row.status === 'running'
  const isHeavy =
    row.tokens !== undefined && !!row.window && row.tokens / row.window >= HEAVY_SHARE

  return (
    <Box flexDirection="column">
      {!isBusy && (
        <Button key="compactar" label="Compactar contexto" onPress={() => scene.onCompact('arm')} />
      )}
      {isBusy && isHeavy && (
        <Text dimColor size="caption">
          O contexto está alto. Dá para compactar quando a conversa parar.
        </Text>
      )}
      {note !== undefined && (
        <Text dimColor size="caption">
          {note}
        </Text>
      )}
    </Box>
  )
}

// O cabeçalho de um conselho: os agentes logo abaixo, um nível para dentro,
// trabalham juntos no mesmo roteiro.
const councilCard = (scene: Scene, row: Row): RenderElement => {
  const { Box, Text } = scene.ui

  return (
    <Box flexDirection="column" marginLeft={row.depth * INDENT} paddingX={1}>
      <Box flexDirection="row" justifyContent="space-between" gap={1}>
        <Box flexDirection="row" gap={1} flexShrink={1} alignItems="center">
          <Text color={row.status === 'running' ? 'claude' : 'inactive'}>◆</Text>
          <Text weight="semibold" wrap="truncate-end">
            {row.title}
          </Text>
        </Box>
        {elapsed(scene, row)}
      </Box>
      <Text dimColor size="caption" wrap="truncate-end">
        {[row.doing, spentText(row)].filter(Boolean).join(' · ')}
      </Text>
      {row.summary !== '' && (
        <Text dimColor size="caption" maxLines={2}>
          {row.summary}
        </Text>
      )}
    </Box>
  )
}

// Sem moldura: o título, o que está fazendo, o contexto e uma linha de fatos.
// Quem terminou fica em duas linhas.
const card = (scene: Scene, row: Row): RenderElement => {
  if (row.council !== undefined) return councilCard(scene, row)

  const { Box, Text, Button } = scene.ui
  const isLive = row.id === MAIN || isActive(row.status)
  const isPast = scene.view.filter === 'historico' && row.endedAt !== undefined
  const footnote = isLive
    ? [factsOf(row), spentText(row)]
    : [
        statusWord(row.status),
        isPast ? agoText(scene.now - (row.endedAt ?? scene.now)) : '',
        factsOf(row),
        spentText(row) ||
          (row.tokens === undefined ? '' : `${tokensText(row.tokens)} tokens de contexto`),
      ]

  return (
    <Box flexDirection="column" marginLeft={row.depth * INDENT} paddingX={1}>
      <Box flexDirection="row" justifyContent="space-between" gap={1}>
        <Box flexDirection="row" gap={1} flexShrink={1} alignItems="center">
          {mark(scene, row)}
          <Button key={`abrir-${row.id}`} plain onPress={() => scene.onOpen(row.id)}>
            {row.title} <Text dimColor>›</Text>
          </Button>
        </Box>
        {elapsed(scene, row)}
      </Box>
      {isLive && <Text wrap="truncate-end">{row.doing}</Text>}
      {isLive && meter(scene, row)}
      <Text dimColor size="caption" wrap="truncate-end">
        {footnote.filter(Boolean).join(' · ')}
      </Text>
      {compactPart(scene, row)}
    </Box>
  )
}

const nowPart = (scene: Scene, row: Row): RenderElement => {
  const { Box, Text } = scene.ui
  const { running } = row.loop
  // De quem terminou, o que interessa é o que ele respondeu.
  const isOver = row.id !== MAIN && !isActive(row.status) && row.status !== 'idle'
  const lines =
    isActive(row.status) && running.length > 0
      ? running.map(run => toolLine(run.tool, run.detail))
      : [statusWord(row.status)]

  return (
    <Box flexDirection="column">
      {heading(scene, isOver ? 'Resultado' : 'Agora')}
      {lines.map(line => (
        <Text wrap="truncate-end">{line}</Text>
      ))}
      {row.summary !== '' && (
        <Text dimColor maxLines={isOver ? 12 : 4}>
          {row.summary}
        </Text>
      )}
    </Box>
  )
}

const spentPart = (scene: Scene, row: Row): RenderElement | false => {
  const { Box, Text } = scene.ui
  if (row.spent === undefined) return false

  const { input, output, cacheRead, cacheWrite } = row.spent

  return (
    <Box flexDirection="column">
      {heading(scene, 'Tokens gastos')}
      <Text>{`${tokensText(spentTotal(row.spent))} no total`}</Text>
      <Text dimColor>
        {`${tokensText(input)} de entrada · ${tokensText(output)} de saída · ${tokensText(cacheRead)} lidos do cache · ${tokensText(cacheWrite)} gravados no cache`}
      </Text>
      {row.id === MAIN && (
        <Text dimColor>Contados desde que o painel passou a acompanhar esta conversa.</Text>
      )}
    </Box>
  )
}

const promptPart = (scene: Scene, row: Row): RenderElement => {
  const { Box, Text, Button } = scene.ui
  const isMain = row.id === MAIN
  const title = isMain ? 'Seu último pedido' : 'Prompt enviado'
  const { prompt } = row

  if (prompt === undefined) {
    return (
      <Box flexDirection="column">
        {heading(scene, title)}
        <Text dimColor>
          {isMain
            ? 'Aparece aqui a partir do seu próximo pedido.'
            : isActive(row.status)
              ? 'O prompt deste agente ainda não está disponível.'
              : 'O prompt deste agente não ficou guardado.'}
        </Text>
      </Box>
    )
  }

  const isOpen = scene.view.isPromptOpen
  const isLong =
    prompt.length > PROMPT_PREVIEW_LENGTH ||
    prompt.split('\n').length > PROMPT_PREVIEW_LINES

  return (
    <Box flexDirection="column">
      {heading(scene, title)}
      {isOpen ? <Text>{prompt}</Text> : <Text maxLines={PROMPT_PREVIEW_LINES}>{prompt}</Text>}
      {isLong && (
        <Button
          key="prompt"
          label={isOpen ? 'Recolher o prompt' : 'Ver o prompt inteiro'}
          onPress={scene.onPrompt}
        />
      )}
    </Box>
  )
}

const entryLine = (scene: Scene, entry: TrailEntry): RenderElement => {
  const { Text } = scene.ui

  if (entry.kind === 'fala') return <Text maxLines={5}>{entry.text}</Text>
  if (entry.kind === 'mensagem') {
    return (
      <Text dimColor italic maxLines={3}>
        {`Mensagem recebida: ${entry.text}`}
      </Text>
    )
  }
  if (entry.isError) {
    return <Text color="error" wrap="truncate-end">{`✕ ${entry.text}`}</Text>
  }

  return (
    <Text dimColor={entry.isDone} wrap="truncate-end">
      {`${entry.isDone ? '✓' : '◌'} ${entry.text}`}
    </Text>
  )
}

const trailLines = (scene: Scene, focus: Focus): RenderElement | RenderElement[] => {
  const { Box, Text } = scene.ui
  const { trail, row } = focus

  if (trail === undefined) return <Text dimColor>Carregando o andamento…</Text>
  if (trail.isUnavailable) {
    // Um agente sem cadastro não tem conversa guardada: ficam as ações que os
    // eventos mostraram.
    return (
      <Box flexDirection="column">
        <Text dimColor>
          {row.loop.recent.length > 0
            ? 'O app não guarda a conversa deste agente. Estas são as últimas ações que o painel viu.'
            : 'O app não guarda a conversa deste agente.'}
        </Text>
        {row.loop.recent.map(run => (
          <Text wrap="truncate-end">{toolLine(run.tool, run.detail)}</Text>
        ))}
      </Box>
    )
  }
  if (trail.entries.length === 0) return <Text dimColor>Ainda sem passos registrados.</Text>

  return trail.entries.map(entry => entryLine(scene, entry))
}

const focusView = (scene: Scene, focus: Focus): RenderElement => {
  const { Box, Text, Button } = scene.ui
  const { row } = focus

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" justifyContent="space-between" alignItems="center">
        <Button key="voltar" label="Voltar à lista" onPress={scene.onBack} />
        {elapsed(scene, row)}
      </Box>
      <Box flexDirection="column">
        <Box flexDirection="row" gap={1} alignItems="center">
          {mark(scene, row)}
          <Text weight="semibold">{row.title}</Text>
        </Box>
        <Text dimColor>{factsOf(row)}</Text>
        {meter(scene, { ...row, depth: 0 }, true)}
        {compactPart(scene, row)}
      </Box>
      {nowPart(scene, row)}
      {spentPart(scene, row)}
      {promptPart(scene, row)}
      <Box flexDirection="column">
        {heading(scene, 'Andamento, do mais recente ao mais antigo')}
        {trailLines(scene, focus)}
      </Box>
      <Box flexDirection="column">
        {row.cwd !== undefined && (
          <Text dimColor wrap="truncate-start">{`Pasta: ${row.cwd}`}</Text>
        )}
        {row.usd !== undefined && (
          <Text dimColor>
            {`Custo estimado: US$ ${row.usd.toFixed(2).replace('.', ',')}`}
          </Text>
        )}
      </Box>
    </Box>
  )
}

const runningIn = (rows: Row[]) =>
  rows.filter(row => row.council === undefined && row.status === 'running').length

const glance = (scene: Scene): RenderElement => {
  const { Box, Text } = scene.ui
  const main = scene.rows.find(row => row.id === MAIN)
  const share = main?.tokens !== undefined && main.window ? main.tokens / main.window : undefined

  return (
    <Box flexDirection="row" gap={1}>
      <Text weight="semibold">{`${runningIn(scene.everyone)} em execução`}</Text>
      {share !== undefined && (
        <Text dimColor>{`contexto ${Math.round(share * 100)}%`}</Text>
      )}
    </Box>
  )
}

const toolbar = (scene: Scene): RenderElement => {
  const { Box, Text, Button } = scene.ui
  const variantOf = (filter: View['filter']) =>
    scene.view.filter === filter ? 'primary' : 'secondary'

  return (
    <Box flexDirection="row" justifyContent="space-between" alignItems="center">
      <Box flexDirection="row" gap={1}>
        <Text weight="semibold">{`${runningIn(scene.everyone)} em execução`}</Text>
        <Text dimColor>{`de ${scene.everyone.filter(isAgent).length + 1}`}</Text>
      </Box>
      <Box flexDirection="row" gap={1}>
        <Button
          key="filtro-ativos"
          label="Ativos"
          variant={variantOf('ativos')}
          onPress={() => scene.onFilter('ativos')}
        />
        <Button
          key="filtro-todos"
          label="Todos"
          variant={variantOf('todos')}
          onPress={() => scene.onFilter('todos')}
        />
        <Button
          key="filtro-historico"
          label={`Histórico (${scene.finishedCount})`}
          variant={variantOf('historico')}
          onPress={() => scene.onFilter('historico')}
        />
      </Box>
    </Box>
  )
}

// O retrato da sessão: uma frase em toda superfície e, onde há Svg, o mapa de
// quem lançou quem. Cada linha do mapa abre o detalhe do agente.
const overview = (scene: Scene): RenderElement => {
  const { ui, rows, everyone, columns } = scene
  const { Box, Text, Button } = ui
  const Svg = svgOf(scene)
  const story = storyOf(everyone)
  const isFiltered = rows.length === 1 && everyone.length > 1
  const slices = Svg === undefined ? [] : railsOf(rows)
  const hidden = rows.length - slices.length
  const titleLimit = Math.max(MAP_TITLE_MIN, columns - MAP_TITLE_RESERVE)

  return (
    <Box flexDirection="column" gap={1}>
      <Text dimColor>{isFiltered ? `${story} Nenhum em execução agora.` : story}</Text>
      {Svg !== undefined && (
        <Box flexDirection="column">
          {slices.map(slice => (
            <Box flexDirection="row" alignItems="center">
              <Svg
                source={slice.source}
                alt={slice.note}
                width={slice.width}
                height={slice.height}
                isInteractive={slice.isAnimated}
              />
              <Box flexDirection="column" flexShrink={1}>
                {slice.row.council === undefined ? (
                  <Button
                    key={`mapa-${slice.row.id}`}
                    plain
                    onPress={() => scene.onOpen(slice.row.id)}
                  >
                    {clip(slice.row.title, titleLimit)}
                  </Button>
                ) : (
                  <Text weight="semibold">{clip(slice.row.title, titleLimit)}</Text>
                )}
                <Text dimColor size="caption" wrap="truncate-end">
                  {slice.note}
                </Text>
              </Box>
            </Box>
          ))}
          {hidden > 0 && (
            <Text dimColor size="caption">{`e mais ${hidden} na lista abaixo`}</Text>
          )}
        </Box>
      )}
    </Box>
  )
}

// Quem já terminou nesta conversa, do mais recente ao mais antigo.
const pastView = (scene: Scene): RenderElement => {
  const { Box, Text } = scene.ui

  return (
    <Box flexDirection="column" gap={1}>
      {toolbar(scene)}
      <Text dimColor>
        {scene.finishedCount === 0
          ? 'Nenhum agente terminou ainda nesta conversa.'
          : 'Os agentes que já terminaram nesta conversa, do mais recente ao mais antigo.'}
      </Text>
      {scene.rows.map(row => card(scene, row))}
    </Box>
  )
}

export const drawPane = (scene: Scene): RenderElement => {
  const { Box } = scene.ui
  if (scene.isWidget) return glance(scene)
  if (scene.focus !== undefined) return focusView(scene, scene.focus)
  if (scene.view.filter === 'historico') return pastView(scene)

  return (
    <Box flexDirection="column" gap={1}>
      {toolbar(scene)}
      {overview(scene)}
      {heading(scene, 'Em detalhe')}
      {scene.rows.map(row => card(scene, row))}
    </Box>
  )
}
