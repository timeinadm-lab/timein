-- ============================================================================
-- 118 — Relatórios da semana em HTML (10/12/2026)
-- Pedido do Gabriel: "toda segunda o sistema gera os HTML: ajuda de custo,
-- pagamentos dos dias 08, 15 e 20, fins de contrato, auditoria GR, folha de ponto".
--
-- O que faz (não apaga nem muda nenhum dado):
--   1. Tabela relatorios_semana: guarda o HTML pronto de cada relatório da semana,
--      em duas versões — "chefia" (com valores) e "equipe" (sem nenhum R$).
--   2. Quem lê: a chefia (chefe/contabilidade) lê tudo; o resto da equipe só a
--      versão "equipe". Só a chefia grava. Conta bloqueada não vê nada (so_equipe, 077).
--
-- Pode rodar mais de uma vez.
-- ============================================================================

CREATE TABLE IF NOT EXISTS relatorios_semana (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  semana      date NOT NULL,                      -- segunda-feira da semana
  tipo        text NOT NULL,                      -- pagamentos, ajuda-de-custo, fins-de-contrato, auditoria-gr, folha-de-ponto
  publico     text NOT NULL CHECK (publico IN ('chefia', 'equipe')),
  titulo      text NOT NULL,
  html        text NOT NULL,
  resumo      jsonb,                              -- números do topo, para a lista da tela
  gerado_em   timestamptz NOT NULL DEFAULT now(),
  gerado_por  uuid REFERENCES user_profiles(id) ON DELETE SET NULL,
  CONSTRAINT relatorios_semana_semana_segunda CHECK (extract(isodow FROM semana) = 1),
  CONSTRAINT relatorios_semana_unico UNIQUE (semana, tipo, publico)
);
CREATE INDEX IF NOT EXISTS relatorios_semana_semana_idx ON relatorios_semana (semana DESC);

ALTER TABLE relatorios_semana ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS relatorios_semana_ler ON relatorios_semana;
CREATE POLICY relatorios_semana_ler ON relatorios_semana FOR SELECT TO authenticated
  USING (publico = 'equipe' OR (SELECT eh_chefia()));

DROP POLICY IF EXISTS relatorios_semana_incluir ON relatorios_semana;
CREATE POLICY relatorios_semana_incluir ON relatorios_semana FOR INSERT TO authenticated
  WITH CHECK ((SELECT eh_chefia()));

DROP POLICY IF EXISTS relatorios_semana_alterar ON relatorios_semana;
CREATE POLICY relatorios_semana_alterar ON relatorios_semana FOR UPDATE TO authenticated
  USING ((SELECT eh_chefia())) WITH CHECK ((SELECT eh_chefia()));

DROP POLICY IF EXISTS relatorios_semana_apagar ON relatorios_semana;
CREATE POLICY relatorios_semana_apagar ON relatorios_semana FOR DELETE TO authenticated
  USING ((SELECT eh_chefia()));

-- Trava da equipe (077): conta bloqueada não vê nada
DROP POLICY IF EXISTS so_equipe ON relatorios_semana;
CREATE POLICY so_equipe ON relatorios_semana AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT eh_da_equipe())) WITH CHECK ((SELECT eh_da_equipe()));

NOTIFY pgrst, 'reload schema';

-- Conferência: deve mostrar a tabela com 5 regras de acesso
SELECT 'relatorios_semana' AS tabela,
       (SELECT count(*) FROM pg_policies WHERE tablename = 'relatorios_semana') AS regras_de_acesso_deve_dar_5;
