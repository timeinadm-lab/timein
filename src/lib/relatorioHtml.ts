// Relatórios da semana em HTML (10/12/2026, pedido do Gabriel: "quando a gente
// solicita folha de ponto, tabela de pagamento, auditoria… em HTML, clean, fácil
// de entender, interativo" + "toda segunda o sistema gera").
//
// Os montadores (lib/relatorioSemana.ts) produzem um RelatorioDoc com os valores
// JÁ calculados pelas mesmas contas das telas; este arquivo só desenha. Sai UM
// arquivo HTML autocontido: abre no navegador e no celular, imprime em A4 e
// funciona offline. Todo texto do banco passa por esc(): nada do cadastro vira código.

import { RELATORIO_CSS, RELATORIO_FONTES, LOGO_DATA_URI } from './relatorioHtmlTema'

/** chefia = com valores; equipe = recrutadores, sem nenhum valor em R$ */
export type Publico = 'chefia' | 'equipe'

/** Situação de uma linha/célula. Cada tom significa uma coisa só, em todo lugar. */
export type Tom = 'late' | 'attention' | 'today' | 'done' | 'muted'

export interface Celula {
  texto: string
  /** valor para ordenar a coluna (número ou data ISO); sem ele, ordena pelo texto */
  ordem?: string | number
  tom?: Tom
  /** valor/data que veio de um registro (peso médio, sem quebra) */
  registro?: boolean
}

export interface Coluna {
  chave: string
  rotulo: string
  direita?: boolean
  /** coluna de dinheiro: some inteira na versão da equipe */
  dinheiro?: boolean
}

export interface Linha {
  celulas: Record<string, Celula>
  tom?: Tom
  /** rótulo do grupo (ex.: "Dia 08" ou o nome do cliente) */
  grupo?: string
}

export interface Secao {
  id: string
  titulo: string
  nota?: string
  colunas: Coluna[]
  linhas: Linha[]
  totais?: Record<string, Celula>
  /** frase mostrada quando não há linhas */
  vazio: string
  /** seção só de dinheiro (a receber, a pagar): some inteira na versão da equipe */
  soChefia?: boolean
}

export interface ItemResumo {
  rotulo: string
  valor: string
  tom?: Tom
  dica?: string
  dinheiro?: boolean
}

export interface RelatorioDoc {
  tipo: string
  publico: Publico
  titulo: string
  /** ex.: "07 a 13 de dezembro de 2026" */
  periodo: string
  /** ex.: "segunda, 07/12/2026 às 06:02" */
  geradoEm: string
  resumo: ItemResumo[]
  secoes: Secao[]
}

/** Versão para quem não vê valores: tira colunas, totais e resumos de dinheiro. */
export function paraPublico(doc: RelatorioDoc, publico: Publico): RelatorioDoc {
  if (publico === 'chefia') return { ...doc, publico }
  return {
    ...doc,
    publico,
    resumo: doc.resumo.filter(s => !s.dinheiro),
    secoes: doc.secoes.filter(sec => !sec.soChefia).map(sec => {
      const tirar = new Set(sec.colunas.filter(c => c.dinheiro).map(c => c.chave))
      const limpa = (c: Record<string, Celula>) => Object.fromEntries(Object.entries(c).filter(([k]) => !tirar.has(k)))
      const colunas = sec.colunas.filter(c => !c.dinheiro)
      const totais = sec.totais ? limpa(sec.totais) : undefined
      return {
        ...sec,
        colunas,
        linhas: sec.linhas.map(l => ({ ...l, celulas: limpa(l.celulas) })),
        // total só com a 1ª coluna ("Total") não diz nada
        totais: totais && Object.keys(totais).some(k => k !== colunas[0]?.chave) ? totais : undefined,
      }
    }),
  }
}

export const esc = (s: unknown) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

const NOME_DO_TOM: Record<Tom, string> = {
  late: 'Atrasados',
  attention: 'Para conferir',
  today: 'Nesta semana',
  done: 'Pagos / feitos',
  muted: 'Encerrados',
}

// Relatório não busca nada na rede (só a fonte) nem envia formulário.
const CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com',
  "script-src 'unsafe-inline'",
  'img-src data:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

function celula(c: Celula | undefined, rotulo: string, direita?: boolean): string {
  if (!c) return `<td data-label="${esc(rotulo)}"${direita ? ' class="num"' : ''}>—</td>`
  const cls = [direita && 'num', c.registro && 'stamp', c.tom && `t-${c.tom}`].filter(Boolean).join(' ')
  const ordem = c.ordem !== undefined ? ` data-sort="${esc(c.ordem)}"` : ''
  return `<td data-label="${esc(rotulo)}"${cls ? ` class="${cls}"` : ''}${ordem}>${esc(c.texto)}</td>`
}

function secaoHtml(sec: Secao): string {
  const n = sec.linhas.length
  const topo = `<header class="sec-head"><h2>${esc(sec.titulo)}</h2><span class="count">${n}</span></header>${sec.nota ? `<p class="note">${esc(sec.nota)}</p>` : ''}`
  if (!n) return `<section class="sec is-empty" id="s-${esc(sec.id)}">${topo}<p class="empty">${esc(sec.vazio)}</p></section>`

  const ncol = sec.colunas.length
  let grupoAnterior: string | undefined
  const corpo = sec.linhas
    .map(l => {
      const g = l.grupo !== undefined && l.grupo !== grupoAnterior ? `<tr class="grp"><th colspan="${ncol}" scope="rowgroup">${esc(l.grupo)}</th></tr>` : ''
      grupoAnterior = l.grupo
      const tom = l.tom ? ` class="t-${l.tom}" data-tone="${l.tom}"` : ''
      return g + `<tr${tom}>${sec.colunas.map(c => celula(l.celulas[c.chave], c.rotulo, c.direita)).join('')}</tr>`
    })
    .join('')
  const pe = sec.totais
    ? `<tfoot><tr>${sec.colunas.map((c, i) => (i === 0 ? `<th scope="row">Total</th>` : celula(sec.totais![c.chave], c.rotulo, c.direita).replace('>—<', '><'))).join('')}</tr></tfoot>`
    : ''
  const cab = `<thead><tr>${sec.colunas
    .map((c, i) => `<th scope="col"${c.direita ? ' class="num"' : ''}><button type="button" data-col="${i}">${esc(c.rotulo)}</button></th>`)
    .join('')}</tr></thead>`
  return `<section class="sec" id="s-${esc(sec.id)}">${topo}<div class="tbl"><table>${cab}<tbody>${corpo}</tbody>${pe}</table></div></section>`
}

export function renderizarRelatorio(doc: RelatorioDoc): string {
  const tons = [...new Set(doc.secoes.flatMap(s => s.linhas.map(l => l.tom)).filter((t): t is Tom => !!t && t !== 'muted'))]
  const resumo = doc.resumo
    .map(s => `<div class="kpi${s.tom ? ` t-${s.tom}` : ''}"><dt>${esc(s.rotulo)}</dt><dd>${esc(s.valor)}</dd>${s.dica ? `<p>${esc(s.dica)}</p>` : ''}</div>`)
    .join('')
  const chips = tons.map(t => `<button type="button" class="chip t-${t}" data-tone="${t}" aria-pressed="false">${NOME_DO_TOM[t]}</button>`).join('')
  const indice = doc.secoes.length > 1
    ? `<nav class="toc" aria-label="Seções">${doc.secoes.map(s => `<a href="#s-${esc(s.id)}">${esc(s.titulo)} <span>${s.linhas.length}</span></a>`).join('')}</nav>`
    : ''
  const publico = doc.publico === 'equipe'
    ? '<p class="aud">Versão da equipe — sem valores</p>'
    : '<p class="aud">Versão da chefia — com valores</p>'

  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="robots" content="noindex">
<title>${esc(doc.titulo)} · ${esc(doc.periodo)} · Time IN</title>
<link rel="stylesheet" href="${RELATORIO_FONTES}">
<style>${RELATORIO_CSS}</style>
</head>
<body>
<header class="top">
  <div class="brand"><img src="${LOGO_DATA_URI}" alt=""><span>Time IN</span></div>
  <div class="title">
    <h1>${esc(doc.titulo)}</h1>
    <p class="period">${esc(doc.periodo)}</p>
  </div>
  <div class="meta"><p>Gerado ${esc(doc.geradoEm)}</p>${publico}</div>
</header>
<main>
  ${resumo ? `<dl class="kpis">${resumo}</dl>` : ''}
  ${indice}
  <div class="tools">
    <label class="search"><span>Buscar</span><input type="search" placeholder="Nome, cliente, cidade…" autocomplete="off"></label>
    <div class="chips" role="group" aria-label="Filtrar por situação">${chips}</div>
    <button type="button" class="print">Imprimir ou salvar PDF</button>
  </div>
  <p class="none" hidden>Nada encontrado com esse filtro.</p>
  ${doc.secoes.map(secaoHtml).join('\n  ')}
</main>
<footer class="foot">Time IN · uso interno · gerado pelo sistema ${esc(doc.geradoEm)}</footer>
<script>${SCRIPT}</script>
</body>
</html>`
}

// Busca, filtro por situação, ordenar por coluna e imprimir. Só lê o DOM.
const SCRIPT = `(function(){
var q=document.querySelector('.search input'),chips=[].slice.call(document.querySelectorAll('.chip')),none=document.querySelector('.none');
var active=null;
function norm(s){return (s||'').toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g,'')}
function apply(){
  var term=norm(q.value.trim()),shown=0;
  [].forEach.call(document.querySelectorAll('section.sec'),function(sec){
    var rows=[].slice.call(sec.querySelectorAll('tbody tr:not(.grp)')),vis=0;
    rows.forEach(function(tr){
      var ok=(!term||norm(tr.textContent).indexOf(term)>-1)&&(!active||tr.getAttribute('data-tone')===active);
      tr.hidden=!ok;if(ok)vis++;
    });
    [].forEach.call(sec.querySelectorAll('tr.grp'),function(g){
      var n=g.nextElementSibling,any=false;
      while(n&&!n.classList.contains('grp')){if(!n.hidden)any=true;n=n.nextElementSibling}
      g.hidden=!any;
    });
    var filtering=!!(term||active);
    sec.hidden=filtering&&(sec.classList.contains('is-empty')||vis===0);
    shown+=vis;
  });
  none.hidden=!(term||active)||shown>0;
}
q.addEventListener('input',apply);
chips.forEach(function(c){c.addEventListener('click',function(){
  var t=c.getAttribute('data-tone');active=active===t?null:t;
  chips.forEach(function(o){o.setAttribute('aria-pressed',String(o.getAttribute('data-tone')===active))});
  apply();
})});
[].forEach.call(document.querySelectorAll('thead button'),function(b){b.addEventListener('click',function(){
  var table=b.closest('table'),tbody=table.tBodies[0],i=+b.getAttribute('data-col');
  var dir=b.getAttribute('aria-sort')==='ascending'?-1:1;
  [].forEach.call(table.querySelectorAll('thead button'),function(o){o.removeAttribute('aria-sort')});
  b.setAttribute('aria-sort',dir>0?'ascending':'descending');
  var rows=[].slice.call(tbody.querySelectorAll('tr:not(.grp)'));
  [].forEach.call(tbody.querySelectorAll('tr.grp'),function(g){g.remove()});
  function key(tr){var td=tr.children[i];var v=td.getAttribute('data-sort');if(v===null)v=td.textContent;var n=Number(v);return v!==''&&!isNaN(n)?n:norm(v)}
  rows.sort(function(a,b){var x=key(a),y=key(b);return (x>y?1:x<y?-1:0)*dir});
  rows.forEach(function(r){tbody.appendChild(r)});
  apply();
})});
// Atalho de seção rola aqui dentro. Sem isto, no visualizador do sistema (iframe
// srcdoc) o "#secao" vira o endereço do sistema e o quadro fica em branco.
[].forEach.call(document.querySelectorAll('.toc a'),function(a){a.addEventListener('click',function(e){
  var alvo=document.getElementById(a.getAttribute('href').slice(1));if(!alvo)return;
  e.preventDefault();window.scrollTo(0,alvo.getBoundingClientRect().top+window.pageYOffset-8);
})});
document.querySelector('.print').addEventListener('click',function(){window.print()});
})();`
