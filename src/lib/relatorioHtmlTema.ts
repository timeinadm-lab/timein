// Visual dos relatórios HTML da semana (10/12/2026, pedido do Gabriel: "clean,
// fácil de entender, interativo"). Mesma marca do sistema: menu verde-escuro,
// Inter, fundo #f4f5f4, cor só com significado (vermelho = atrasado,
// âmbar = conferir, verde = pago). Sem emoji, sem rosca.

export const RELATORIO_FONTES =
  'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap'

/** Logo TIN (public/logo.svg) embutida: o relatório abre offline e o CSP não deixa buscar imagem. */
export const LOGO_DATA_URI = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="118" fill="#167747"/>' +
  '<g fill="none" stroke="#fff" stroke-width="58" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M78 228 H190 C225 228 228 262 256 262 C284 262 287 228 322 228"/><path d="M126 232 V344"/><path d="M256 268 V344"/>' +
  '<path d="M322 232 V344"/><path d="M326 248 L412 328"/><path d="M418 228 V344"/></g><circle cx="256" cy="172" r="31" fill="#fff"/></svg>',
)

export const RELATORIO_CSS = `
:root{--menu:#0f4e30;--menu-2:#125f3a;--menu-texto:#dcf4e6;--menu-fraco:#8fd7b2;
--fundo:#f4f5f4;--branco:#fff;--fundo-2:#f8f8f7;--linha:#e6e5e2;--linha-leve:#f1f1ef;--linha-forte:#d3d2cd;
--texto:#1a1916;--cinza:#57564f;--cinza-2:#78776f;
--verde:#167747;--verde-bg:#f0faf4;--atraso:#b42318;--atraso-bg:#fdecea;--conferir:#92400e;--conferir-bg:#fef6e0;--hoje-bg:#f0faf4}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--fundo);color:var(--texto);font:14px/20px Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased}
::selection{background:#bce8d1}
:focus-visible{outline:2px solid var(--verde);outline-offset:2px}
button,input{font:inherit;color:inherit}
h1,h2{margin:0;text-wrap:balance}
p{margin:0}

.top{display:flex;flex-wrap:wrap;align-items:center;gap:12px 24px;padding:20px 32px;background:var(--menu);color:var(--menu-texto)}
.brand{display:flex;align-items:center;gap:10px;color:#fff;font-weight:600;font-size:15px}
.brand img{width:30px;height:30px;border-radius:8px;box-shadow:0 0 0 1px rgba(255,255,255,.25)}
.title{flex:1;min-width:240px}
.title h1{color:#fff;font-size:22px;line-height:28px;font-weight:600;letter-spacing:-.01em}
.period{margin-top:2px;font-size:13.5px;color:var(--menu-texto)}
.meta{text-align:right;font-size:12.5px;line-height:18px;color:var(--menu-fraco)}
.aud{display:inline-block;margin-top:4px;padding:1px 8px;border:1px solid rgba(220,244,230,.35);border-radius:6px;color:#fff;font-size:11.5px;font-weight:500}

main{max-width:1120px;margin:0 auto;padding:24px 32px 40px}

.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));margin:0 0 16px;background:var(--branco);border:1px solid var(--linha);border-radius:12px;overflow:hidden}
.kpi{padding:14px 18px;border-left:1px solid var(--linha-leve)}
.kpi:first-child{border-left:0}
.kpi dt{color:var(--cinza);font-size:12.5px;line-height:16px;font-weight:500}
.kpi dd{margin:4px 0 0;font-size:20px;line-height:26px;font-weight:600;letter-spacing:-.01em}
.kpi p{margin-top:2px;font-size:12.5px;color:var(--cinza)}
.kpi.t-late dd{color:var(--atraso)}
.kpi.t-done dd{color:var(--verde)}
.kpi.t-attention dd{color:var(--conferir)}

.toc{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:16px}
.toc a{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;border:1px solid var(--linha);border-radius:8px;background:var(--branco);color:var(--texto);font-size:13px;font-weight:500;text-decoration:none}
.toc a:hover{border-color:var(--linha-forte)}
.toc a span{font-size:12px;color:var(--cinza-2)}

.tools{position:sticky;top:0;z-index:5;display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin:0 -8px 20px;padding:10px 8px;background:var(--fundo)}
.search{flex:1 1 260px;display:flex;align-items:center;gap:8px;height:38px;padding:0 12px;border:1px solid var(--linha);border-radius:8px;background:var(--branco)}
.search:focus-within{border-color:var(--verde);box-shadow:0 0 0 3px rgba(22,119,71,.14)}
.search span{color:var(--cinza);font-size:13px;font-weight:500}
.search input{flex:1;min-width:0;border:0;outline:0;background:none;font-size:14px}
.search input::placeholder{color:var(--cinza-2)}
.chips{display:flex;flex-wrap:wrap;gap:6px}
.chip{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 12px;border:1px solid var(--linha);border-radius:999px;background:var(--branco);font-size:13px;font-weight:500;cursor:pointer}
.chip::before{content:'';width:8px;height:8px;border-radius:50%;background:var(--cinza-2)}
.chip.t-late::before{background:var(--atraso)}
.chip.t-attention::before{background:#d97706}
.chip.t-today::before{background:var(--verde)}
.chip.t-done::before{background:var(--verde)}
.chip[aria-pressed=true]{background:var(--menu);border-color:var(--menu);color:#fff}
.chip[aria-pressed=true]::before{background:#fff}
.print{height:38px;padding:0 14px;border:1px solid var(--linha);border-radius:8px;background:var(--branco);font-size:13.5px;font-weight:500;cursor:pointer}
.print:hover{border-color:var(--linha-forte);background:var(--fundo-2)}
.none{padding:24px;text-align:center;color:var(--cinza)}

.sec{margin-bottom:20px;background:var(--branco);border:1px solid var(--linha);border-radius:12px;overflow:hidden}
.sec-head{display:flex;align-items:center;gap:10px;padding:14px 18px 10px}
.sec-head h2{font-size:16px;line-height:24px;font-weight:600}
.count{padding:0 7px;border-radius:6px;background:var(--linha-leve);color:var(--cinza);font-size:12px;line-height:20px}
.note{padding:0 18px 10px;color:var(--cinza);font-size:13px}
.empty{padding:4px 18px 18px;color:var(--cinza)}

.tbl{overflow-x:auto}
table{width:100%;border-collapse:collapse}
thead th{height:36px;padding:0;text-align:left;background:var(--fundo-2);border-top:1px solid var(--linha);border-bottom:1px solid var(--linha)}
thead th button{width:100%;height:36px;padding:0 12px;border:0;background:none;text-align:inherit;color:var(--cinza);font-size:12.5px;line-height:16px;font-weight:500;white-space:nowrap;cursor:pointer}
thead th button:hover{color:var(--texto)}
thead th button[aria-sort]::after{content:' ↑'}
thead th button[aria-sort=descending]::after{content:' ↓'}
th.num,td.num{text-align:right}
th.num button{text-align:right}
tbody td{padding:11px 12px;border-top:1px solid var(--linha-leve);vertical-align:top}
tbody tr:first-child td{border-top:0}
td.stamp{font-weight:500;white-space:nowrap}
td.t-late{color:var(--atraso);font-weight:600}
td.t-attention{color:var(--conferir);font-weight:600}
td.t-today{color:var(--verde);font-weight:600}
td.t-done{color:var(--verde);font-weight:500}
td.t-muted{color:var(--cinza-2)}
tr.t-late td{background:var(--atraso-bg)}
tr.t-today td{background:var(--hoje-bg)}
tr.t-attention td{background:var(--conferir-bg)}
tr.t-muted td{color:var(--cinza-2)}
tr.grp th{padding:14px 12px 6px;text-align:left;background:var(--branco);border-top:1px solid var(--linha);color:var(--texto);font-size:13px;line-height:18px;font-weight:600}
tbody tr.grp + tr td{border-top:0}
tfoot th,tfoot td{padding:12px;border-top:1px solid var(--linha-forte);background:var(--fundo-2);font-weight:600;text-align:left}
tfoot td.num{text-align:right}

.foot{max-width:1120px;margin:0 auto;padding:0 32px 32px;color:var(--cinza-2);font-size:12px}

@media (max-width:720px){
  .top{padding:16px}
  .meta{text-align:left}
  main{padding:16px 12px 32px}
  .kpis{grid-template-columns:1fr 1fr}
  .kpi{border-left:0;border-top:1px solid var(--linha-leve)}
  .kpi:nth-child(-n+2){border-top:0}
  .kpi:nth-child(even){border-left:1px solid var(--linha-leve)}
  .tools{margin:0 -12px 16px;padding:8px 12px}
  thead{display:none}
  table,tbody,tfoot,tr,td,th{display:block}
  tbody tr:not(.grp){padding:10px 14px;border-top:1px solid var(--linha)}
  tbody tr:first-child{border-top:0}
  tbody td{display:flex;justify-content:space-between;align-items:baseline;gap:12px;padding:3px 0;border:0;background:none!important;text-align:right}
  tbody td::before{content:attr(data-label);flex:none;text-align:left;color:var(--cinza);font-size:12px;line-height:16px;font-weight:500}
  tbody td:first-child{font-weight:600}
  tr.t-late{background:var(--atraso-bg)}
  tr.t-today{background:var(--hoje-bg)}
  tr.t-attention{background:var(--conferir-bg)}
  tr.grp th{padding:12px 14px 6px}
  tfoot tr{display:flex;flex-wrap:wrap;gap:4px 16px;padding:10px 14px;border-top:1px solid var(--linha-forte);background:var(--fundo-2)}
  tfoot th,tfoot td{padding:0;border:0;background:none}
  tfoot td:empty{display:none}
  tfoot td::before{content:attr(data-label) ': ';font-size:12px;color:var(--cinza);font-weight:500}
  .foot{padding:0 12px 24px}
}

@media print{
  @page{size:A4;margin:14mm}
  body{background:#fff;font-size:11.5px;line-height:16px}
  *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .tools,.toc,.none{display:none!important}
  .top{padding:0 0 10px;background:none;color:var(--texto);border-bottom:1px solid var(--linha-forte)}
  .brand,.title h1{color:var(--texto)}
  .period,.meta{color:var(--cinza)}
  .aud{color:var(--texto);border-color:var(--linha-forte)}
  main{max-width:none;padding:12px 0 0}
  .sec,.kpis{border-radius:0;break-inside:auto}
  .sec{margin-bottom:14px}
  tr{break-inside:avoid}
  thead{display:table-header-group}
  thead th button{height:28px}
  tbody td{padding:6px 8px}
  .foot{padding:8px 0 0}
}
`
