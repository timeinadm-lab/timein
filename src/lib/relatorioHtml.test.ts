// Teste do desenho dos relatórios HTML. Rodar: npm run testes
import { renderizarRelatorio, paraPublico } from './relatorioHtml'
import type { RelatorioDoc } from './relatorioHtml'

let falhas = 0
const ok = (cond: boolean, nome: string) => {
  if (cond) console.log('  ok  ', nome)
  else { console.log('  FALHOU', nome); falhas++ }
}

const doc: RelatorioDoc = {
  tipo: 'teste', publico: 'chefia', titulo: 'Pagamentos da semana', periodo: '07 a 13 de dezembro de 2026',
  geradoEm: 'segunda, 07/12/2026 às 06:00',
  resumo: [
    { rotulo: 'A pagar', valor: 'R$ 4.200,00', dinheiro: true },
    { rotulo: 'Pessoas', valor: '3' },
  ],
  secoes: [{
    id: 'dia-08', titulo: 'Dia 08', vazio: 'Ninguém recebe.',
    colunas: [
      { chave: 'nome', rotulo: 'Colaborador' },
      { chave: 'valor', rotulo: 'Valor', direita: true, dinheiro: true },
      { chave: 'situacao', rotulo: 'Situação' },
    ],
    linhas: [{
      tom: 'late',
      celulas: {
        nome: { texto: '<script>alert(1)</script> & "Cia" <img src=x onerror=alert(2)>' },
        valor: { texto: 'R$ 4.200,00', ordem: 4200, registro: true },
        situacao: { texto: 'Atrasado', tom: 'late' },
      },
    }],
    totais: { valor: { texto: 'R$ 4.200,00' } },
  }],
}

const html = renderizarRelatorio(doc)
ok(!html.includes('<script>alert(1)') && !html.includes('<img src=x'), 'nome com tags não vira código')
ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Cia&quot;'), 'nome aparece escapado')
ok(/Content-Security-Policy" content="default-src 'none';[^"]*connect-src 'none'/.test(html), 'relatório não acessa a rede')
ok(html.startsWith('<!doctype html>') && html.includes('<html lang="pt-BR">') && html.includes('name="viewport"'), 'documento completo, abre no celular')
ok(html.includes('data-tone="late"') && html.includes('Atrasados'), 'filtro de atrasados aparece quando há atraso')
ok(!html.includes('Pagos / feitos'), 'filtro sem linhas não aparece')

const equipe = renderizarRelatorio(paraPublico(doc, 'equipe'))
ok(!equipe.includes('R$') && !equipe.includes('4.200'), 'versão da equipe sem nenhum valor')
ok(equipe.includes('sem valores'), 'versão da equipe avisa que é sem valores')
ok(!equipe.includes('<tfoot>'), 'versão da equipe sem linha de total vazia')
ok(html.includes('Versão da chefia'), 'versão da chefia avisa que tem valores')

console.log(falhas ? `\n${falhas} FALHA(S)` : '\nTodos os testes passaram')
if (falhas) throw new Error(`${falhas} teste(s) falharam`)
