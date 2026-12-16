-- Desfaz a migração 120 (ações dos agentes).
-- Apaga as funções agente_* e _ag_* e a tabela de pedidos (com o registro do
-- que os agentes fizeram). Não mexe em vínculo nenhum: o que já foi feito pelas
-- ações continua no sistema.
DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND (p.proname LIKE 'agente\_%' OR p.proname LIKE '\_ag\_%')
  LOOP
    EXECUTE format('DROP FUNCTION IF EXISTS %s', f.sig);
  END LOOP;
END $$;

DROP TABLE IF EXISTS agente_pedidos;

NOTIFY pgrst, 'reload schema';
