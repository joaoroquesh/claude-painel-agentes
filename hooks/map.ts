import {
  MAIN,
  clockText,
  hasFailed,
  isActive,
  isAgent,
  levelOf,
  modelName,
  statusWord,
} from './rows'
import type { Row } from './rows'

// O Svg é desenhado isolado e não enxerga o tema do app: estas cores leem bem
// no claro e no escuro. O texto de cada linha fica fora do desenho.
export const ACCENT = '#BC5862'
export const LEVEL_HEX = { success: '#4F9D7A', warning: '#D49A3A', error: '#D2555F' }
export const QUIET = '#8A8580'
// A cor dos conselhos: o trilho e o cabeçalho de quem trabalha junto.
export const COUNCIL = '#7C6BD6'
const STYLE = '<style>@media (prefers-reduced-motion:reduce){.m{display:none}}</style>'

const HEIGHT = 44
const MIDDLE = HEIGHT / 2
// Cada trecho de trilho para antes da borda da fatia. O app empilha as fatias
// com uma folga que o mod não controla; assim o intervalo é parte do desenho.
const INSET = 3
const FIRST_X = 20
const STEP_X = 24
const DEEPEST = 4
const MAIN_RADIUS = 8
const NODE_RADIUS = 6
const RING_GAP = 4.5
const CORNER = 8
const FRESH_MS = 6000
// O anel anda de 5 em 5%: o desenho só muda quando algo muda de verdade, e a
// animação não recomeça a cada leitura.
const RING_STEPS = 20
/** Quantos agentes cabem no mapa; os demais ficam só na lista. */
export const MAP_LIMIT = 12

// Um trecho de trilho: a cor diz de quem é, a força diz se há alguém trabalhando.
type Flow = { color: string; opacity: number }

/** A fatia do mapa de uma linha: os trilhos que passam por ela e o nó dela. */
export type Slice = {
  row: Row
  source: string
  width: number
  height: number
  note: string
  isAnimated: boolean
}

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`

/** A sessão em uma frase: quem está trabalhando e quantos já terminaram. */
export const storyOf = (everyone: Row[]) => {
  const agents = everyone.filter(isAgent)
  if (agents.length === 0) {
    const isBusy = everyone.some(row => row.status === 'running')

    return `Só a conversa principal${isBusy ? ' está trabalhando' : ', parada'}. Os agentes aparecem aqui assim que forem lançados.`
  }

  // Só quem está de fato rodando trabalha; fila e espera contam à parte.
  const working = agents.filter(row => row.status === 'running').length
  const waiting = agents.filter(row => isActive(row.status)).length - working
  const failed = agents.filter(row => hasFailed(row.status)).length
  const done = agents.filter(row => row.status === 'completed').length
  const idle = agents.filter(row => row.status === 'idle').length
  const parts = [
    working > 0 && `${working} trabalhando agora`,
    waiting > 0 && `${waiting} aguardando`,
    done > 0 && plural(done, 'concluído', 'concluídos'),
    idle > 0 && plural(idle, 'ocioso', 'ociosos'),
    failed > 0 && `${failed} com falha`,
  ].filter(Boolean)

  const together = everyone.filter(row => row.council !== undefined && row.status === 'running')
  const councils =
    together.length > 0
      ? ` ${plural(together.length, 'conselho', 'conselhos')} em andamento.`
      : ''

  return `${plural(agents.length, 'agente lançado', 'agentes lançados')}: ${parts.join(', ')}.${councils}`
}

const tierOf = (row: Row) => (row.id === MAIN ? 0 : Math.min(row.depth + 1, DEEPEST))

const xOf = (tier: number) => FIRST_X + STEP_X * tier

const isSeated = (row: Row) => row.seat !== undefined || row.council !== undefined

const flowOf = (row: Row): Flow => {
  const isLive = isActive(row.status)
  if (isSeated(row)) return { color: COUNCIL, opacity: isLive ? 0.75 : 0.4 }
  if (isLive) return { color: ACCENT, opacity: 0.55 }

  return hasFailed(row.status) ? { color: LEVEL_HEX.error, opacity: 0.5 } : { color: QUIET, opacity: 0.4 }
}

// O que ainda vai se prender, nas linhas abaixo, ao trilho deste nível: vale
// o primeiro que estiver trabalhando; sem nenhum, o último encontrado.
const flowBelow = (rows: Row[], index: number, tier: number): Flow | undefined => {
  let flow: Flow | undefined
  for (const row of rows.slice(index + 1)) {
    const below = tierOf(row)
    if (below <= tier) break
    if (below === tier + 1 && isActive(row.status)) return flowOf(row)
    if (below === tier + 1) flow = flowOf(row)
  }

  return flow
}

const stroke = ({ color, opacity }: Flow) =>
  `fill="none" stroke="${color}" stroke-opacity="${opacity}" stroke-width="1.5" stroke-linecap="round"`

const rail = (x: number, from: number, to: number, flow: Flow | undefined) =>
  flow === undefined ? '' : `<path d="M${x} ${from}V${to}" ${stroke(flow)}/>`

// O caminho desce de quem lançou e vira para o agente. Enquanto ele trabalha,
// um ponto percorre o caminho.
const elbow = (row: Row, fromX: number, toX: number) => {
  const flow = flowOf(row)
  const path = `M${fromX} ${INSET}V${MIDDLE - CORNER}Q${fromX} ${MIDDLE} ${fromX + CORNER} ${MIDDLE}H${toX}`
  const traveller =
    row.status === 'running'
      ? `<circle r="2.2" fill="${flow.color}" class="m"><animateMotion dur="1.4s" repeatCount="indefinite" path="${path}"/></circle>`
      : ''

  return `<path d="${path}" ${stroke(flow)}/>${traveller}`
}

// O cabeçalho de um conselho: um quadrado com três pontos, os agentes que
// trabalham juntos. Pulsa enquanto algum deles trabalha.
const councilFace = (row: Row, x: number) => {
  const half = 8
  const box = `x="${x - half}" y="${MIDDLE - half}" width="${half * 2}" height="${half * 2}" rx="4"`
  const pulse =
    row.status === 'running'
      ? `<rect ${box} fill="none" stroke="${COUNCIL}" stroke-width="1.5" class="m"><animate attributeName="opacity" values="0.9;0.15;0.9" dur="1.8s" repeatCount="indefinite"/><animate attributeName="stroke-width" values="1.5;5;1.5" dur="1.8s" repeatCount="indefinite"/></rect>`
      : ''
  const dots = [
    [x, MIDDLE - 3],
    [x - 3.2, MIDDLE + 2.6],
    [x + 3.2, MIDDLE + 2.6],
  ]
    .map(([cx, cy]) => `<circle cx="${cx}" cy="${cy}" r="1.7" fill="${COUNCIL}"/>`)
    .join('')

  return `${pulse}<rect ${box} fill="${COUNCIL}" fill-opacity="0.16" stroke="${COUNCIL}" stroke-width="1.5"/>${dots}`
}

const disc = (x: number, r: number, fill: string) =>
  `<circle cx="${x}" cy="${MIDDLE}" r="${r}" fill="${fill}"/>`

const glyph = (path: string) =>
  `<path d="${path}" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`

const crossed = (x: number, r: number) =>
  disc(x, r, LEVEL_HEX.error) +
  glyph(`M${x - 2.2} ${MIDDLE - 2.2}l4.4 4.4m0-4.4l-4.4 4.4`)

const FACES: Record<string, (x: number, r: number) => string> = {
  running: (x, r) =>
    `<circle cx="${x}" cy="${MIDDLE}" r="${r}" fill="none" stroke="${ACCENT}" stroke-width="1.5" class="m"><animate attributeName="r" values="${r};${r + 9}" dur="1.6s" repeatCount="indefinite"/><animate attributeName="opacity" values="0.8;0" dur="1.6s" repeatCount="indefinite"/></circle>${disc(x, r, ACCENT)}`,
  pending: (x, r) =>
    `<circle cx="${x}" cy="${MIDDLE}" r="${r - 1}" fill="none" stroke="${QUIET}" stroke-width="1.5" stroke-dasharray="2.5 2.5"/>`,
  waiting: (x, r) =>
    `<circle cx="${x}" cy="${MIDDLE}" r="${r - 1}" fill="none" stroke="${LEVEL_HEX.warning}" stroke-width="2"><animate attributeName="opacity" values="1;0.35;1" dur="2.4s" repeatCount="indefinite"/></circle>`,
  completed: (x, r) =>
    disc(x, r, LEVEL_HEX.success) + glyph(`M${x - 2.7} ${MIDDLE + 0.2}l1.9 1.9 3.5-3.9`),
  failed: crossed,
  killed: crossed,
}
const restingFace = (x: number, r: number) =>
  `<circle cx="${x}" cy="${MIDDLE}" r="${r}" fill="${QUIET}" fill-opacity="0.6"/>`

const shareOf = (row: Row) => {
  const isLive = row.id === MAIN || isActive(row.status)
  if (!isLive || row.tokens === undefined || !row.window) return undefined

  return Math.min(1, Math.round((row.tokens / row.window) * RING_STEPS) / RING_STEPS)
}

// O anel em volta do nó é o contexto usado.
const ring = (row: Row, x: number, radius: number) => {
  const share = shareOf(row)
  if (share === undefined) return ''

  const r = radius + RING_GAP
  const around = 2 * Math.PI * r
  const track = `<circle cx="${x}" cy="${MIDDLE}" r="${r}" fill="none" stroke="${QUIET}" stroke-opacity="0.28" stroke-width="2.5"/>`
  if (share === 0) return track

  return `${track}<circle cx="${x}" cy="${MIDDLE}" r="${r}" fill="none" stroke="${LEVEL_HEX[levelOf(share)]}" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="${(around * share).toFixed(1)} ${around.toFixed(1)}" transform="rotate(-90 ${x} ${MIDDLE})"/>`
}

const isFresh = (row: Row) =>
  row.id !== MAIN &&
  isActive(row.status) &&
  row.elapsedMs !== undefined &&
  row.elapsedMs < FRESH_MS

// A chegada de um agente: três ondas saem do nó. Sem animação, nada some.
const arrival = (row: Row, x: number, radius: number) =>
  isFresh(row)
    ? `<circle cx="${x}" cy="${MIDDLE}" r="${radius}" fill="none" stroke="${ACCENT}" stroke-width="2" opacity="0" class="m"><animate attributeName="r" values="${radius};${radius + 13}" dur="0.9s" repeatCount="3"/><animate attributeName="opacity" values="0.9;0" dur="0.9s" repeatCount="3"/></circle>`
    : ''

const noteOf = (row: Row) => {
  if (row.council !== undefined) return row.doing

  const model = row.model === undefined ? '' : modelName(row.model)
  if (row.id === MAIN) {
    return [model, row.status === 'running' ? 'trabalhando' : 'aguardando você']
      .filter(Boolean)
      .join(' · ')
  }
  if (isFresh(row)) return ['Lançado agora', model].filter(Boolean).join(' · ')
  if (row.status === 'running') return [model, row.type].filter(Boolean).join(' · ')
  if (row.status === 'completed' && row.elapsedMs !== undefined) {
    return `Concluído em ${clockText(row.elapsedMs)}`
  }

  return statusWord(row.status)
}

// Nada no desenho depende do relógio, só do estado: a fatia de uma linha que
// não mudou sai idêntica a cada leitura.
const sliceOf = (rows: Row[], index: number): Slice => {
  const row = rows[index] as Row
  const tier = tierOf(row)
  const x = xOf(tier)
  const radius = tier === 0 ? MAIN_RADIUS : NODE_RADIUS
  const reach = radius + RING_GAP + 2
  const width = x + FIRST_X
  const passing = Array.from({ length: tier }, (_, above) =>
    rail(xOf(above), INSET, HEIGHT - INSET, flowBelow(rows, index, above)),
  )
  const parts = [
    ...passing,
    tier === 0 ? '' : elbow(row, xOf(tier - 1), x - reach),
    rail(x, MIDDLE + reach, HEIGHT - INSET, flowBelow(rows, index, tier)),
    ring(row, x, radius),
    row.council === undefined
      ? (FACES[row.status] ?? restingFace)(x, radius)
      : councilFace(row, x),
    arrival(row, x, radius),
  ]

  return {
    row,
    source: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${HEIGHT}" width="${width}" height="${HEIGHT}">${STYLE}${parts.join('')}</svg>`,
    width,
    height: HEIGHT,
    note: noteOf(row),
    isAnimated: row.status === 'running' || row.status === 'waiting' || isFresh(row),
  }
}

/**
 * O mapa da sessão, uma fatia por linha: a conversa principal no alto e,
 * abaixo dela, cada agente ligado a quem o lançou.
 */
export const railsOf = (rows: Row[]): Slice[] => {
  const shown = rows.slice(0, MAP_LIMIT + 1)

  return shown.map((_, index) => sliceOf(shown, index))
}
