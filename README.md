# Painel de agentes

Mod do Claude Code que abre um painel lateral com os agentes da conversa: quem lançou quem, o que cada um está fazendo, modelo, esforço, contexto usado, tokens gastos e tempo. Clicar num agente mostra o prompt que ele recebeu e o andamento passo a passo.

- **Conselhos:** os agentes que um mesmo workflow lança (modo ultracode) aparecem juntos, sob um cabeçalho com o nome do roteiro e a contagem de quantos terminaram.
- **Histórico:** a aba Histórico guarda quem já terminou, com duração, tokens gastos, prompt e resposta final, e volta quando a conversa é retomada.
- **Compactar:** a conversa principal tem um botão para compactar o contexto, com confirmação.

O painel abre sozinho no início de cada conversa e volta à tela quando um agente é lançado. O comando `/agentes` o reabre.

## Instalar

O repositório é privado: instala quem foi convidado nele e já tem o GitHub configurado no computador (uma chave SSH, ou `gh auth login` seguido de `gh auth setup-git`).

No prompt de uma sessão do Claude Code no terminal:

```text
/plugin install agentes --marketplace joaoroquesh/claude-painel-agentes
```

Ou direto no terminal:

```bash
claude plugin install agentes --marketplace joaoroquesh/claude-painel-agentes
```

No app de desktop: clique em + ao lado da caixa de mensagem, depois em Plugins, adicione o marketplace `joaoroquesh/claude-painel-agentes` e então o plugin.

## Desenvolver

Na máquina de quem mantém o plugin, a pasta do repositório é um marketplace local (`mods-joao`) e o plugin é lido direto dela, sem cópia. Depois de editar, `/reload-plugins` na conversa aplica a mudança; conversas novas já pegam a versão atual.

```bash
claude plugin marketplace add ~/Developer/claude-painel-agentes
claude plugin install agentes@mods-joao --scope user
```

## Verificar

```bash
./verificar.sh
```

Roda tipos, testes e validação. A pasta `.claude-plugin/types/` traz os tipos da API na versão do app em que o mod foi escrito e fica fora do git.

## Onde fica cada coisa

- `hooks/register.tsx`: eventos, leitura periódica dos agentes e estado.
- `hooks/rows.ts`: transforma o estado nas linhas do painel.
- `hooks/map.ts`: o mapa de quem lançou quem, uma fatia de desenho por linha.
- `hooks/draw.tsx`: o desenho do painel e do detalhe.
- `hooks/trail.ts`: o andamento de um agente a partir da conversa dele.
- `types/index.d.ts`: o formato do que o mod guarda.
