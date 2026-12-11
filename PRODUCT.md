# Product

<!-- impeccable:product-schema 1 -->

## Platform

web (escritório) + portal web da nutricionista (celular)

## Users

- **Chefes**: conferem pagamentos, ajuda de custo, contratos, auditorias e usuários. Decidem o que pagar e quando.
- **Recrutadores**: cadastram e acompanham candidatos, colaboradores, clientes e contratos. Não veem valores.
- **Contabilidade**: vê o trabalho de todos e o financeiro.
- **Nutricionistas e técnicos em campo**: usam o portal (celular) para ponto, agenda, gastos, reembolsos e qualidade.
- O escritório usa **por igual computador e celular**: toda tela precisa funcionar bem nos dois.

## Product Purpose

Sistema de RH e gestão da **TIN (Time IN)**, consultoria de nutricionistas: colaboradores alocados em clientes, contratos, visitas e jornada, supervisão, auditorias GR, pagamentos (dias 08, 15 e 20), ajuda de custo (toda segunda), reembolsos, planilhas, recrutamento e agenda do escritório.
Sucesso = a pessoa abre o sistema e entende em segundos o que precisa ser pago, conferido, renovado ou cobrado, sem montar planilha à mão.

## Positioning

Feito para o ritmo real da consultoria: pagamentos nos dias 08, 15 e 20, ajuda de custo contratual toda segunda, ponto pelo portal e relatórios da semana em HTML toda segunda.

## Operating Context

- Segunda = ajuda de custo + relatórios da semana; dias 08/15/20 = pagamentos.
- Exportações em .xlsx e PDF; contato com colaboradores por WhatsApp.
- Banco Supabase (plano grátis). Mudanças de banco são rodadas pelo Gabriel no SQL Editor.

## Capabilities and Constraints

- React 18 + TypeScript + Vite + Tailwind + Supabase + TanStack Query.
- Pagamento é a área mais crítica: nenhuma conta muda por causa de visual.
- Horário de parede sem fuso (`formatLocalTime`, `parseLocal`).
- Nada de dado pessoal em parâmetro de URL.

## Brand Commitments

- Nome **TIN** (Time IN); logo em `public/logo.svg` (verde #167747). Menu verde-escuro da marca.
- Pedido do Gabriel: **simples, fácil, limpo, prático e bonito** — "que sistema da hora". Sem cara de IA, sem emoji.

## Evidence on Hand

- Dados reais no Supabase "RH COMPLETO"; modo demonstração em `office-demo.html` e `portal-demo.html`.
- Nenhum depoimento ou métrica de marketing — não inventar.

## Product Principles

1. **Fácil de entender antes de bonito**: cada tela responde uma pergunta clara.
2. **A semana manda**: o que vence ou pede ação nesta semana aparece primeiro.
3. **Todo número é conferível**: cada total leva aos registros que o compõem.
4. **Igual no celular e no computador.**
5. **Cada perfil vê só o que precisa.**
