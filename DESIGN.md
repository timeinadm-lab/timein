# DESIGN.md — TIN (Time IN RH)

Visual **"Cartão de ponto"** (repaginação de 12/2026). A semana é lida como um cartão de ponto: colunas fixas, cada compromisso numa linha, a situação muda a cor da linha inteira. Serve para o computador e para o celular igualmente.

Pedido do Gabriel (11/12/2026): o sistema tem que surpreender por ser **simples, fácil, limpo, prático e bonito**. Bem alinhado e enquadrado; nada poluindo; o que é importante **em destaque**; o que é secundário **comprimido** (recolhido, agrupado); coerência em todas as telas.

## Regras que não mudam
1. **Uma cor = um significado.** Vermelho só para atrasado/falta. Âmbar só para "precisa de atenção"/pendente. Verde da marca para o sistema, ações e "feito/pago". Violeta **só** para fatos registrados (valores e datas em carimbo). Nada de cor decorativa.
2. **Mostrar só o que pede ação.** Número/etiqueta que vale zero não aparece. Vários avisos do mesmo tipo viram uma linha que abre. Legenda só com o que aparece na tela. Nada de frase de explicação embaixo do título. Descrição de cartão em 1 linha. Nada repetido entre blocos da mesma tela. Pendência nunca some — só fica agrupada.
3. **Destaque numa faixa só.** Os 2–4 números que importam numa `Fatos` (faixa única com divisórias), nunca uma grade de cartões de métrica.
4. **Comprimir o secundário.** Histórico, detalhes, panoramas e listas longas vão para `Secao` (recolhe/abre) ou "Ver mais".
5. **Uma área principal por tela.** Título → destaques → a lista/tabela principal. Nada competindo.
6. **Alinhamento.** Toda tela começa com `PageHeader` (título à esquerda, ações à direita, na mesma linha de base). Espaçamento vertical entre blocos: 20px (`space-y-5` / `gap-5`). Dentro de cartão: 16–20px.
7. **Tabelas com colunas fixas**; números à direita (`num`); no celular a tabela `.rtable` vira cartões com o rótulo da coluna (`data-label` em todo `<td>`).
8. **Sem emoji, sem eyebrow (rótulo acima do título), sem texto em degradê, sem barra colorida de um lado só da caixa** (use borda inteira, fundo tingido ou pontinho), sem sombra em cartão (só no que flutua), sem rosca/gráfico decorativo.
9. **Recrutador não vê dinheiro**; portal da nutricionista não mostra previsão/total a receber nem valor de extra; nunca escrever "feriado" no portal.

## Tokens
`tailwind.config.js` e `src/index.css` (`:root`). As paletas padrão foram trocadas pelas do sistema: `gray`=`ink`, `green`/`emerald`/`teal`=`primary`, `red`/`rose`=atraso, `yellow`=`amber`, `purple`/`violet`=carimbo, `blue`/`sky`/`indigo`=azul-ardósia (informação neutra), `orange`/`pink`=argila. Classes antigas já seguem o visual, mas em código novo use os nomes do sistema: `ink-*`, `primary-*`, `red-*`, `amber-*`.

| Papel | Cor | Uso |
|---|---|---|
| shell (`primary-700`) | `#16573A` | botão principal, cabeçalho de tabela, aba ativa, "feito" |
| menu (`primary-800`) | `#11442E` | menu lateral |
| ground (`bg-ground`) | `#F3F4F1` | fundo das páginas |
| surface | `#FFFFFF` | cartões, tabelas, campos |
| line / soft / strong | `#DDE0D9` / `#ECEEE9` / `#BFD0C5` | bordas (`border-line`), divisórias (`border-line-soft`), régua dupla do cabeçalho |
| ink / muted / faint | `#1C2422` / `#5C6662` / `#6E7873` | texto (`text-ink-900` / `-500` / `-400`; todos ≥ 4,5:1) |
| stamp (`text-stamp`) | `#5B3FB0` | carimbo: valores e datas registrados |
| late | `#C8372D` (fundo `#FBECEA`) | atrasado |
| attention | `#E2B23A` (fundo `#FBF5E3`, texto `#7A5C0F`) | aguardando / atenção |
| today | fundo `#EAF2ED` | hoje / agora |

**Tipos:** Archivo (toda a interface; largura variável — rótulos em caixa-alta usam `font-stretch: 85%` via `.lbl`) e Azeret Mono (só carimbos: valores, datas, contagens — `.stamp`, `font-mono`). Corpo 14/20. Título de página 24/30 peso 650 (`.page-title`). Título de seção 15/22 peso 650 (`.section-title`). Rótulo de grupo `.lbl` 11px caixa-alta.

**Raios:** 8px controles (`rounded-lg`), 12px cartões (`rounded-xl`). **Elevação:** borda, sem sombra (exceto janelas, menus abertos e a gaveta do menu no celular: `shadow-lift`).

**Movimento:** 150–200ms, ease-out; só para mudança de estado (abrir, fechar, hover). Nada de animação de entrada de tela.

## Peças (React em `src/components/ui/kit.tsx`, classes em `src/index.css`)
- `PageHeader` — título, `subtitle` curto (opcional; nunca frase de explicação), `actions` à direita, `voltar` (telas de detalhe).
- `Fatos` + `Fato` — faixa de destaques (`rotulo`, `valor`, `dica`, `tom`, `onClick` opcional para filtrar).
- `Secao` — seção que recolhe (`titulo`, `resumo` visível fechada, `aberta`). Para comprimir o secundário.
- `Cartao` — cartão com cabeçalho (`titulo`, `acao`) e `rodape`.
- `Pill tom="late|attention|today|done|muted|info"` — situação (pontinho + texto; `late` vira carimbo de borracha inclinado, o único elemento inclinado do sistema).
- `Stamp` — valor/data registrado.
- `Segmentos` — filtros em botões com contagem (`.segmented`).
- Classes: `btn-primary`, `btn-secondary`, `btn-ghost`, `btn-danger`, `btn-sm`, `btn-icon` (36px; 44 no celular); `input`, `label`, `hint`; `card`, `card-interactive`, `card-head`, `card-foot`; `tabbar` + `tab`/`tab-on`; `rtable` (+ `num`, `actions`, `row-late|row-today|row-done|row-muted`, `tfoot` com total); `.th` (cabeçalho avulso); `toolbar`, `search-field`; `notice` (aviso âmbar; `notice-late` vermelho); `leader` (linha pontilhada até o valor); `dot dot-late|attention|done|today|info|muted`; `badge`; `lbl`; `link-action`; `empty-state`; `modal-overlay` + `modal-box`.
- Carregando: `SkeletonRows`/`SkeletonCards`/`SkeletonDetail`; vazio: `EmptyState` (`src/components/ui/Skeleton.tsx`).

## Relatórios HTML
Mesmo visual, em CSS próprio (`src/lib/relatorioHtml.ts`), porque o arquivo abre sozinho, offline e no celular.
