-- ============================================================
-- Migration 120 — Ações dos agentes: vínculo e contrato
-- ------------------------------------------------------------
-- Pedido do Gabriel (16/12/2026): "A ideia é utilizar o menos possível do
-- sistema. A ideia é o sistema estar muito bem adaptável para os agentes
-- atuarem nele." Os agentes (Elô, Tabi, Lupa, Eco, Dengo, Faísca) passam a
-- mexer em vínculo e contrato por estas funções, e não direto nas tabelas.
--
-- Como funciona:
--   1. agente_pedir(agente, acao, dados): confere tudo, faz um ensaio (que é
--      desfeito na hora) e devolve o número do pedido e o texto para o
--      Gabriel responder "sim N" ou "não N". Só o pedido fica gravado.
--   2. agente_aprovar(numero, como): depois do "sim", faz de verdade e
--      registra quem aprovou, onde, e o que precisa para desfazer.
--   3. agente_recusar(numero, motivo) e agente_desfazer(numero, como).
--   Leitura: agente_pendentes(), agente_contratos_vencendo(dias) e
--            agente_vinculos_da_pessoa(nome).
--
-- Ações desta primeira parte:
--   renovar_vinculo   — Fixo: vínculo novo para o período seguinte (cópia do
--                       atual, com valor, horário, ajuda e dia novos se vierem).
--                       O atual termina na véspera. É a renovação que a Elô fez
--                       à mão em 08/12. Datas combinadas e Consultoria: não.
--   prorrogar_vinculo — o mesmo vínculo com uma data de fim mais longe
--                       (Consultoria ou Fixo, mesmos valores).
--   encerrar_vinculos — um ou vários de uma vez, como a janela Encerrar.
--   anexar_contrato   — liga ao vínculo um PDF que já está no armazenamento.
--   corrigir_vinculo  — põe no vínculo o que o contrato assinado diz (início,
--                       fim, salário do Fixo, dia de pagamento, horário). Só
--                       com o PDF anexado e a cláusula citada. Pedido do
--                       Gabriel em 16/12: "um agente que leia todos os
--                       contratos e vá arrumando isso no sistema".
--
-- Regras que ficam aqui dentro:
--   - nada de dois vínculos do mesmo tipo no mesmo cliente e período
--     (pagamento em dobro), e o pedido repetido não é feito duas vezes;
--   - vínculo criado por agente vai com contract_required = false (o PDF vem
--     depois — decisão de 03/11);
--   - diária do Fixo = salário ÷ 30, igual à ficha;
--   - salário do consultor fixo e datas combinadas, só pela ficha;
--   - semanas de ajuda de custo pendentes depois do último dia saem (igual à
--     ficha); pago nunca sai.
--   Nenhum valor de pagamento é calculado aqui: a folha continua sendo a
--   única conta.
--
-- Segurança: só service_role e o dono do banco executam as funções. A chefia
-- pode ler os pedidos pela API (para uma tela futura). Nada para anon.
-- Desfazer esta migração: supabase/DESFAZER_120.sql
-- ============================================================


-- ── 1. Pedidos: o que espera o OK do Gabriel e o registro do que foi feito ──
CREATE TABLE IF NOT EXISTS agente_pedidos (
  numero         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  criado_em      timestamptz NOT NULL DEFAULT now(),
  agente         text NOT NULL,
  acao           text NOT NULL,
  dados          jsonb NOT NULL DEFAULT '{}'::jsonb,
  resumo         text NOT NULL,
  status         text NOT NULL DEFAULT 'aguardando'
                 CHECK (status IN ('aguardando', 'feito', 'recusado', 'desfeito', 'erro')),
  aprovado_por   text,
  aprovado_como  text,
  decidido_em    timestamptz,
  resultado      jsonb,
  desfazer       jsonb,
  erro           text,
  recusa_motivo  text,
  desfeito_em    timestamptz,
  desfeito_por   text,
  desfeito_como  text
);
CREATE INDEX IF NOT EXISTS agente_pedidos_status ON agente_pedidos (status, criado_em DESC);

COMMENT ON TABLE agente_pedidos IS
  'Pedidos dos agentes (migração 120): fila do que espera o OK do Gabriel e registro do que foi feito, por quem e com o OK de quem. Escrita só pelas funções agente_*.';

ALTER TABLE agente_pedidos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON agente_pedidos FROM anon, authenticated;
GRANT SELECT ON agente_pedidos TO authenticated;
DROP POLICY IF EXISTS chefia_le ON agente_pedidos;
CREATE POLICY chefia_le ON agente_pedidos FOR SELECT TO authenticated USING (eh_chefia());
DROP POLICY IF EXISTS so_equipe ON agente_pedidos;
CREATE POLICY so_equipe ON agente_pedidos AS RESTRICTIVE FOR ALL TO authenticated
  USING (eh_da_equipe()) WITH CHECK (eh_da_equipe());


-- ── 2. Ajudantes: datas, valores e textos do jeito que o Gabriel lê ──

CREATE OR REPLACE FUNCTION _ag_hoje() RETURNS date LANGUAGE sql STABLE AS $fn$
  SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date
$fn$;

CREATE OR REPLACE FUNCTION _ag_br(p date) RETURNS text LANGUAGE sql IMMUTABLE AS $fn$
  SELECT coalesce(to_char(p, 'DD/MM/YYYY'), 'sem data')
$fn$;

CREATE OR REPLACE FUNCTION _ag_reais(p numeric) RETURNS text LANGUAGE sql IMMUTABLE AS $fn$
  SELECT CASE WHEN p IS NULL THEN 'sem valor'
              ELSE 'R$ ' || translate(to_char(p, 'FM999,999,990.00'), ',.', '.,') END
$fn$;

-- Data do pedido: só AAAA-MM-DD (05/12 viraria 12 de maio sem avisar)
CREATE OR REPLACE FUNCTION _ag_dia(p jsonb, k text) RETURNS date LANGUAGE plpgsql IMMUTABLE AS $fn$
DECLARE v text := nullif(trim(p->>k), '');
BEGIN
  IF v IS NULL THEN RETURN NULL; END IF;
  IF v !~ '^\d{4}-\d{2}-\d{2}$' THEN
    RAISE EXCEPTION 'A data em "%" tem de vir como AAAA-MM-DD (veio "%").', k, v;
  END IF;
  RETURN v::date;
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
  RAISE EXCEPTION 'Data que não existe em "%": %.', k, v;
END $fn$;

CREATE OR REPLACE FUNCTION _ag_valor(p jsonb, k text) RETURNS numeric LANGUAGE plpgsql IMMUTABLE AS $fn$
DECLARE v text := nullif(trim(p->>k), '');
BEGIN
  IF v IS NULL THEN RETURN NULL; END IF;
  IF v !~ '^\d+(\.\d{1,2})?$' THEN
    RAISE EXCEPTION 'O valor em "%" tem de ser número com ponto e sem R$ (ex.: 5000 ou 4700.50). Veio "%".', k, v;
  END IF;
  RETURN v::numeric;
END $fn$;

CREATE OR REPLACE FUNCTION _ag_hora(p jsonb, k text) RETURNS time LANGUAGE plpgsql IMMUTABLE AS $fn$
DECLARE v text := nullif(trim(p->>k), '');
BEGIN
  IF v IS NULL THEN RETURN NULL; END IF;
  IF v !~ '^([01]\d|2[0-3]):[0-5]\d$' THEN
    RAISE EXCEPTION 'A hora em "%" tem de vir como HH:MM (ex.: 07:00 ou 19:00). Veio "%".', k, v;
  END IF;
  RETURN v::time;
END $fn$;

CREATE OR REPLACE FUNCTION _ag_id(p jsonb, k text) RETURNS uuid LANGUAGE plpgsql IMMUTABLE AS $fn$
DECLARE v text := nullif(trim(p->>k), '');
BEGIN
  IF v IS NULL THEN RAISE EXCEPTION 'Falta "%" (o id do vínculo).', k; END IF;
  IF v !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'O "%" tem de ser o id completo do vínculo (veio "%"). Busque com agente_vinculos_da_pessoa(nome).', k, v;
  END IF;
  RETURN v::uuid;
END $fn$;

-- "Fulana de Tal em Cliente X"
CREATE OR REPLACE FUNCTION _ag_quem(p_link employee_client_links) RETURNS text LANGUAGE sql STABLE AS $fn$
  SELECT coalesce((SELECT full_name FROM employees WHERE id = p_link.employee_id), '?')
      || ' em ' || coalesce((SELECT name FROM clients WHERE id = p_link.client_id), '?')
$fn$;

CREATE OR REPLACE FUNCTION _ag_datas_combinadas(p_link employee_client_links) RETURNS boolean LANGUAGE sql IMMUTABLE AS $fn$
  SELECT coalesce(p_link.paga_ao_concluir, false)
      OR (jsonb_typeof(p_link.parcelas) = 'array' AND jsonb_array_length(p_link.parcelas) > 0)
$fn$;

-- Outro vínculo do mesmo tipo (permanente com permanente, temporário com
-- temporário) da mesma pessoa no mesmo cliente, cruzando o período: é o que
-- dá pagamento em dobro. Devolve os períodos achados (nulo = nenhum).
CREATE OR REPLACE FUNCTION _ag_conflito(p_link employee_client_links, p_de date, p_ate date)
RETURNS text LANGUAGE sql STABLE AS $fn$
  SELECT string_agg(_ag_br(l.start_date) || ' a ' || coalesce(to_char(l.contract_end_date, 'DD/MM/YYYY'), 'sem fim'),
                    '; ' ORDER BY l.start_date)
    FROM employee_client_links l
   WHERE l.employee_id = p_link.employee_id
     AND l.client_id IS NOT DISTINCT FROM p_link.client_id
     AND l.id <> p_link.id
     AND coalesce(l.is_temporary, false) = coalesce(p_link.is_temporary, false)
     AND (l.start_date IS NULL OR p_ate IS NULL OR l.start_date <= p_ate)
     AND (l.contract_end_date IS NULL OR l.contract_end_date >= p_de)
     AND NOT (l.contract_end_date IS NULL AND l.ended_at IS NOT NULL)
$fn$;


-- ── 3. As ações ──

-- Renovar (Fixo): vínculo novo no período seguinte; o atual termina na véspera.
-- dados: {vinculo, fim, inicio?, salario?, entrada?, saida?, ajuda?, dia_pagamento?}
CREATE OR REPLACE FUNCTION _ag_renovar_vinculo(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = public AS $fn$
DECLARE
  v_old        employee_client_links%ROWTYPE;
  v_new        employee_client_links%ROWTYPE;
  v_quem       text;
  v_ini        date;
  v_fim        date;
  v_sal        numeric := _ag_valor(p, 'salario');
  v_ajuda      numeric := _ag_valor(p, 'ajuda');
  v_ent        time    := _ag_hora(p, 'entrada');
  v_sai        time    := _ag_hora(p, 'saida');
  v_dia        int;
  v_fim_antigo date;
  v_conf       text;
  v_dias       text;
  v_txt        text;
BEGIN
  SELECT * INTO v_old FROM employee_client_links WHERE id = _ag_id(p, 'vinculo') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'O vínculo % não existe.', p->>'vinculo'; END IF;
  v_quem := _ag_quem(v_old);

  IF v_old.service_type <> 'Fixo' THEN
    RAISE EXCEPTION 'Renovar por aqui é só para Fixo (% é %). Para Consultoria use prorrogar_vinculo; mudança de valor, pela ficha.',
      v_quem, v_old.service_type;
  END IF;
  IF _ag_datas_combinadas(v_old) THEN
    RAISE EXCEPTION '% recebe em datas combinadas: renovar pela ficha (lá o sistema monta as datas de pagamento).', v_quem;
  END IF;

  v_ini := coalesce(_ag_dia(p, 'inicio'), v_old.contract_end_date + 1);
  v_fim := _ag_dia(p, 'fim');
  IF v_ini IS NULL THEN
    RAISE EXCEPTION 'O vínculo de % não tem data de fim: mande o "inicio" do período novo.', v_quem;
  END IF;
  IF v_fim IS NULL THEN RAISE EXCEPTION 'Falta o "fim" do período novo (AAAA-MM-DD).'; END IF;
  IF v_fim < v_ini THEN
    RAISE EXCEPTION 'O fim (%) vem antes do início (%).', _ag_br(v_fim), _ag_br(v_ini);
  END IF;
  IF v_old.start_date IS NOT NULL AND v_ini <= v_old.start_date THEN
    RAISE EXCEPTION 'O período novo (%) tem de começar depois do início do vínculo atual (%).',
      _ag_br(v_ini), _ag_br(v_old.start_date);
  END IF;
  IF v_fim > v_ini + 731 THEN
    RAISE EXCEPTION 'Período de mais de 2 anos (% a %): confira as datas.', _ag_br(v_ini), _ag_br(v_fim);
  END IF;
  IF v_sal IS NOT NULL AND v_sal <= 0 THEN RAISE EXCEPTION 'O salário tem de ser maior que zero.'; END IF;
  IF (v_ent IS NULL) <> (v_sai IS NULL) THEN
    RAISE EXCEPTION 'Mande "entrada" e "saida" juntas (ex.: 19:00 e 07:00).';
  END IF;
  IF p ? 'dia_pagamento' THEN
    IF coalesce(p->>'dia_pagamento', '') !~ '^(8|15|20)$' THEN
      RAISE EXCEPTION 'Fixo recebe uma vez por mês: "dia_pagamento" tem de ser 8, 15 ou 20.';
    END IF;
    v_dia := (p->>'dia_pagamento')::int;
  END IF;

  v_conf := _ag_conflito(v_old, v_ini, v_fim);
  IF v_conf IS NOT NULL THEN
    RAISE EXCEPTION '% já tem vínculo nesse período (%). A renovação já foi feita? Confira com agente_vinculos_da_pessoa.',
      v_quem, v_conf;
  END IF;

  -- Cópia do vínculo atual (todas as colunas, até as que vierem no futuro),
  -- sem o que é do período velho: encerramento, contrato, liberação de folha.
  v_new := jsonb_populate_record(NULL::employee_client_links,
    to_jsonb(v_old)
      - ARRAY['ended_at', 'ended_by', 'end_initiated_by', 'end_reason', 'end_document_url',
              'end_fine_amount', 'end_fine_description', 'contract_file_url', 'contract_deadline',
              'ponto_liberado_ate', 'vacancy_id', 'parcelas']
      || jsonb_build_object('id', gen_random_uuid(), 'created_at', now(),
                            'start_date', v_ini, 'contract_end_date', v_fim,
                            'contract_required', false, 'paga_ao_concluir', false));
  IF v_sal IS NOT NULL THEN
    v_new.monthly_amount := v_sal;
    v_new.daily_rate := round(v_sal / 30, 2);   -- igual à ficha (diária = mensal ÷ 30)
  END IF;
  IF v_ajuda IS NOT NULL THEN v_new.cost_assistance := v_ajuda; END IF;
  IF v_ent IS NOT NULL THEN
    v_new.work_start := v_ent;
    v_new.work_end := v_sai;
  END IF;
  INSERT INTO employee_client_links SELECT (v_new).*;

  -- Dia de pagamento: o novo, se veio; senão o mesmo do vínculo atual
  IF v_dia IS NOT NULL THEN
    INSERT INTO employee_payment_dates (link_id, day_of_month) VALUES (v_new.id, v_dia);
  ELSE
    INSERT INTO employee_payment_dates (link_id, day_of_month, amount)
      SELECT v_new.id, day_of_month, amount FROM employee_payment_dates WHERE link_id = v_old.id;
    IF NOT FOUND THEN
      INSERT INTO employee_payment_dates (link_id, day_of_month) VALUES (v_new.id, 20);
    END IF;
  END IF;

  -- O atual termina na véspera do novo (se já terminava antes, fica como está)
  v_fim_antigo := CASE WHEN v_old.contract_end_date IS NULL OR v_old.contract_end_date >= v_ini
                       THEN v_ini - 1 ELSE v_old.contract_end_date END;
  UPDATE employee_client_links SET
    contract_end_date = v_fim_antigo,
    ended_at          = coalesce(ended_at, now()),
    end_initiated_by  = coalesce(end_initiated_by, 'acordo'),
    end_reason        = coalesce(end_reason, format('Renovado: vínculo novo de %s a %s', _ag_br(v_ini), _ag_br(v_fim)))
  WHERE id = v_old.id;
  DELETE FROM ajudas_custo WHERE link_id = v_old.id AND status = 'Pendente' AND inicio > v_fim_antigo;

  -- Texto para o Gabriel
  v_txt := format('Renovar %s: vínculo novo de %s a %s, ', v_quem, _ag_br(v_ini), _ag_br(v_fim));
  v_txt := v_txt || CASE WHEN v_new.pay_mode = 'diaria'
                         THEN 'diária de ' || _ag_reais(v_new.daily_rate)
                         ELSE _ag_reais(v_new.monthly_amount) || ' por mês' END;
  IF v_sal IS NOT NULL AND v_sal IS DISTINCT FROM v_old.monthly_amount THEN
    v_txt := v_txt || ' (era ' || _ag_reais(v_old.monthly_amount) || ')';
  END IF;
  IF v_new.work_start IS NOT NULL AND v_new.work_end IS NOT NULL THEN
    v_txt := v_txt || ', das ' || to_char(v_new.work_start, 'HH24:MI') || ' às ' || to_char(v_new.work_end, 'HH24:MI');
  END IF;
  IF coalesce(v_new.cost_assistance, 0) > 0 THEN
    v_txt := v_txt || ', ajuda de custo de ' || _ag_reais(v_new.cost_assistance)
          || CASE WHEN v_new.cost_assistance_periodo = 'semana' THEN ' por semana' ELSE ' por mês' END;
  END IF;
  SELECT string_agg(day_of_month::text, ' e ' ORDER BY day_of_month) INTO v_dias
    FROM employee_payment_dates WHERE link_id = v_new.id;
  v_txt := v_txt || ', recebe no dia ' || coalesce(v_dias, '?')
        || '. O vínculo atual termina em ' || _ag_br(v_fim_antigo)
        || '. O contrato novo (PDF) é anexado depois.';

  RETURN jsonb_build_object(
    'resumo', v_txt,
    'vinculo_novo', v_new.id,
    'desfazer', jsonb_build_object('novo', v_new.id, 'antigo', to_jsonb(v_old), 'fim_antigo_posto', v_fim_antigo));
END $fn$;


-- Prorrogar: o mesmo vínculo vai até uma data mais longe, com os mesmos valores.
-- dados: {vinculo, fim}
CREATE OR REPLACE FUNCTION _ag_prorrogar_vinculo(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = public AS $fn$
DECLARE
  v_l    employee_client_links%ROWTYPE;
  v_quem text;
  v_fim  date := _ag_dia(p, 'fim');
  v_conf text;
BEGIN
  SELECT * INTO v_l FROM employee_client_links WHERE id = _ag_id(p, 'vinculo') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'O vínculo % não existe.', p->>'vinculo'; END IF;
  v_quem := _ag_quem(v_l);

  IF v_fim IS NULL THEN RAISE EXCEPTION 'Falta o "fim" novo (AAAA-MM-DD).'; END IF;
  IF v_l.contract_end_date IS NULL THEN
    RAISE EXCEPTION '% não tem data de fim: não há o que prorrogar.', v_quem;
  END IF;
  IF v_fim <= v_l.contract_end_date THEN
    RAISE EXCEPTION 'O fim novo (%) tem de ser depois do atual (%). Para encurtar, use encerrar_vinculos.',
      _ag_br(v_fim), _ag_br(v_l.contract_end_date);
  END IF;
  IF v_fim > v_l.contract_end_date + 731 THEN
    RAISE EXCEPTION 'Mais de 2 anos além do fim atual (% → %): confira a data.', _ag_br(v_l.contract_end_date), _ag_br(v_fim);
  END IF;
  IF _ag_datas_combinadas(v_l) THEN
    RAISE EXCEPTION '% recebe em datas combinadas: prorrogar pela ficha (as datas de pagamento mudam).', v_quem;
  END IF;
  v_conf := _ag_conflito(v_l, v_l.contract_end_date + 1, v_fim);
  IF v_conf IS NOT NULL THEN
    RAISE EXCEPTION '% já tem outro vínculo nesse período (%): prorrogar daria pagamento em dobro.', v_quem, v_conf;
  END IF;

  -- Igual ao "Desfazer o encerramento" da ficha: o encerramento registrado sai
  UPDATE employee_client_links SET
    contract_end_date = v_fim, ended_at = NULL, ended_by = NULL, end_initiated_by = NULL,
    end_reason = NULL, end_document_url = NULL, end_fine_amount = NULL, end_fine_description = NULL
  WHERE id = v_l.id;

  RETURN jsonb_build_object(
    'resumo', format('Prorrogar %s: o fim passa de %s para %s (mesmo vínculo, mesmos valores).',
                     v_quem, _ag_br(v_l.contract_end_date), _ag_br(v_fim))
              || CASE WHEN v_l.ended_at IS NOT NULL
                      THEN ' O encerramento que estava registrado (' || coalesce(v_l.end_reason, 'sem motivo') || ') sai.'
                      ELSE '' END,
    'desfazer', jsonb_build_object('vinculos', jsonb_build_array(to_jsonb(v_l)),
                                   'fim_posto', jsonb_build_object(v_l.id::text, v_fim)));
END $fn$;


-- Encerrar: um ou vários de uma vez, como a janela Encerrar da ficha.
-- dados: {vinculos: [id | {vinculo, ultimo_dia?, quem?, motivo?}], ultimo_dia?, quem?, motivo?}
-- O que vem no item vale para ele; o que vem fora vale para todos. Sem
-- ultimo_dia, usa o fim que já está no contrato.
CREATE OR REPLACE FUNCTION _ag_encerrar_vinculos(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = public AS $fn$
DECLARE
  c_rotulo CONSTANT jsonb := '{"cliente": "cliente rompeu", "nutricionista": "nutricionista pediu para sair", "tin": "TIN desligou", "acordo": "acordo entre as partes"}';
  v_itens  jsonb := p->'vinculos';
  v_item   jsonb;
  v_obj    jsonb;
  v_ids    uuid[] := '{}';
  v_id     uuid;
  v_l      employee_client_links%ROWTYPE;
  v_quem   text;
  v_dia    date;
  v_por    text;
  v_motivo text;
  v_linhas text[] := '{}';
  v_antes  jsonb := '[]'::jsonb;
  v_fins   jsonb := '{}'::jsonb;
BEGIN
  IF v_itens IS NULL OR jsonb_typeof(v_itens) <> 'array' OR jsonb_array_length(v_itens) = 0 THEN
    RAISE EXCEPTION 'Mande "vinculos": a lista com os ids (ou {vinculo, ultimo_dia, quem, motivo}).';
  END IF;
  IF jsonb_array_length(v_itens) > 50 THEN RAISE EXCEPTION 'No máximo 50 vínculos por pedido.'; END IF;

  -- Primeiro a lista inteira, para achar repetido e saber quem sai junto
  FOR v_item IN SELECT value FROM jsonb_array_elements(v_itens) LOOP
    v_obj := CASE WHEN jsonb_typeof(v_item) = 'string' THEN jsonb_build_object('vinculo', v_item #>> '{}') ELSE v_item END;
    v_id := _ag_id(v_obj, 'vinculo');
    IF v_id = ANY (v_ids) THEN RAISE EXCEPTION 'O vínculo % veio duas vezes na lista.', v_id; END IF;
    v_ids := v_ids || v_id;
  END LOOP;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_itens) LOOP
    v_obj := CASE WHEN jsonb_typeof(v_item) = 'string' THEN jsonb_build_object('vinculo', v_item #>> '{}') ELSE v_item END;
    v_id := _ag_id(v_obj, 'vinculo');
    SELECT * INTO v_l FROM employee_client_links WHERE id = v_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'O vínculo % não existe.', v_id; END IF;
    v_quem   := _ag_quem(v_l);
    v_dia    := coalesce(_ag_dia(v_obj, 'ultimo_dia'), _ag_dia(p, 'ultimo_dia'), v_l.contract_end_date);
    v_por    := coalesce(nullif(trim(v_obj->>'quem'), ''), nullif(trim(p->>'quem'), ''));
    v_motivo := coalesce(nullif(trim(v_obj->>'motivo'), ''), nullif(trim(p->>'motivo'), ''));

    IF v_l.ended_at IS NOT NULL THEN
      RAISE EXCEPTION '% já está encerrado (último dia %). Para mudar o encerramento, pela ficha.',
        v_quem, _ag_br(v_l.contract_end_date);
    END IF;
    IF v_dia IS NULL THEN RAISE EXCEPTION 'Falta o "ultimo_dia" de %.', v_quem; END IF;
    IF v_por IS NULL OR NOT (c_rotulo ? v_por) THEN
      RAISE EXCEPTION '"quem" encerrou % tem de ser cliente, nutricionista, tin ou acordo.', v_quem;
    END IF;
    IF v_l.start_date IS NOT NULL AND v_dia < v_l.start_date THEN
      RAISE EXCEPTION 'O último dia (%) de % é antes do início do vínculo (%).',
        _ag_br(v_dia), v_quem, _ag_br(v_l.start_date);
    END IF;
    IF v_l.contract_end_date IS NOT NULL AND v_dia > v_l.contract_end_date THEN
      RAISE EXCEPTION 'O último dia (%) de % é depois do fim do contrato (%). Para estender, use prorrogar_vinculo.',
        _ag_br(v_dia), v_quem, _ag_br(v_l.contract_end_date);
    END IF;
    -- Consultor fixo: o salário mora num cliente só. Se esse sai e outro fica,
    -- a ficha passa o salário para o que fica — aqui não.
    IF v_l.service_type = 'Consultoria' AND v_l.pay_mode = 'salario_fixo'
       AND (coalesce(v_l.monthly_amount, 0) > 0 OR coalesce(v_l.cost_assistance, 0) > 0)
       AND EXISTS (SELECT 1 FROM employee_client_links o
                    WHERE o.employee_id = v_l.employee_id AND o.id <> v_l.id AND NOT (o.id = ANY (v_ids))
                      AND o.service_type = 'Consultoria' AND o.pay_mode = 'salario_fixo'
                      AND o.ended_at IS NULL
                      AND (o.contract_end_date IS NULL OR o.contract_end_date >= _ag_hoje())) THEN
      RAISE EXCEPTION '% guarda o salário do consultor fixo, que continua em outro cliente: encerrar pela ficha (lá o salário passa para o cliente que fica).',
        v_quem;
    END IF;

    v_antes := v_antes || jsonb_build_array(to_jsonb(v_l));
    UPDATE employee_client_links SET
      contract_end_date = v_dia, ended_at = now(), ended_by = NULL,
      end_initiated_by = v_por, end_reason = v_motivo
    WHERE id = v_id;
    -- Segundas de ajuda depois do último dia saem da aba Ajuda de custo (pago nunca sai)
    DELETE FROM ajudas_custo WHERE link_id = v_id AND status = 'Pendente' AND inicio > v_dia;

    v_fins := v_fins || jsonb_build_object(v_id::text, v_dia);
    v_linhas := v_linhas || format('%s, último dia %s (%s)%s', v_quem, _ag_br(v_dia), c_rotulo->>v_por,
                                   CASE WHEN v_motivo IS NOT NULL THEN '. Motivo: ' || v_motivo ELSE '' END);
  END LOOP;

  RETURN jsonb_build_object(
    'resumo', CASE WHEN array_length(v_linhas, 1) = 1
                   THEN 'Encerrar ' || v_linhas[1] || '.'
                   ELSE format('Encerrar %s vínculos:', array_length(v_linhas, 1)) || E'\n- '
                        || array_to_string(v_linhas, E'\n- ') END
              || E'\nNada é apagado: ponto, pagamentos e documentos ficam.',
    'desfazer', jsonb_build_object('vinculos', v_antes, 'fim_posto', v_fins));
END $fn$;


-- Anexar contrato: o PDF já está no armazenamento (bucket arquivos, pasta
-- employees/<id da pessoa>/). Mesmo efeito do anexo da ficha.
-- dados: {vinculo, arquivo}
CREATE OR REPLACE FUNCTION _ag_anexar_contrato(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = public AS $fn$
DECLARE
  v_l        employee_client_links%ROWTYPE;
  v_doc      employee_documents%ROWTYPE;
  v_quem     text;
  v_cli      text;
  v_nome_doc text;
  v_criado   uuid;
  v_path     text := nullif(trim(p->>'arquivo'), '');
BEGIN
  SELECT * INTO v_l FROM employee_client_links WHERE id = _ag_id(p, 'vinculo') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'O vínculo % não existe.', p->>'vinculo'; END IF;
  v_quem := _ag_quem(v_l);

  IF v_path IS NULL THEN
    RAISE EXCEPTION 'Falta "arquivo": o caminho do PDF no armazenamento (bucket arquivos).';
  END IF;
  IF v_path !~ ('^employees/' || v_l.employee_id::text || '/[^/]+\.pdf$') THEN
    RAISE EXCEPTION 'O PDF tem de estar em employees/%/<nome>.pdf (veio "%").', v_l.employee_id, v_path;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'arquivos' AND name = v_path) THEN
    RAISE EXCEPTION 'Não achei o PDF "%" no armazenamento. Envie o arquivo antes de pedir.', v_path;
  END IF;
  IF v_l.contract_file_url IS NOT DISTINCT FROM v_path THEN
    RAISE EXCEPTION 'Esse PDF já está anexado em %.', v_quem;
  END IF;

  SELECT name INTO v_cli FROM clients WHERE id = v_l.client_id;
  v_nome_doc := 'Contrato assinado' || CASE WHEN v_cli IS NOT NULL THEN ' — ' || v_cli ELSE '' END;
  SELECT * INTO v_doc FROM employee_documents
   WHERE employee_id = v_l.employee_id AND name = v_nome_doc
   ORDER BY created_at LIMIT 1 FOR UPDATE;

  UPDATE employee_client_links SET contract_file_url = v_path WHERE id = v_l.id;
  IF v_doc.id IS NOT NULL THEN
    UPDATE employee_documents SET file_url = v_path, status = 'Entregue' WHERE id = v_doc.id;
  ELSE
    INSERT INTO employee_documents (employee_id, name, status, file_url)
    VALUES (v_l.employee_id, v_nome_doc, 'Entregue', v_path)
    RETURNING id INTO v_criado;
  END IF;

  RETURN jsonb_build_object(
    'resumo', format('Anexar o contrato assinado de %s (%s).', v_quem, v_path)
              || CASE WHEN v_l.contract_file_url IS NOT NULL THEN ' Troca o PDF que estava lá.' ELSE '' END,
    'desfazer', jsonb_build_object(
      'vinculo', v_l.id, 'arquivo', v_path, 'arquivo_antes', v_l.contract_file_url,
      'doc_antes', CASE WHEN v_doc.id IS NOT NULL THEN to_jsonb(v_doc) END,
      'doc_criado', v_criado));
END $fn$;


-- Corrigir pelo contrato: o vínculo fica igual ao contrato assinado.
-- Muda só o que vier. Sem PDF anexado ou sem a cláusula, não corrige.
-- dados: {vinculo, clausula, inicio?, fim?, salario?, dia_pagamento? (8, 15, 20 ou [8, 20]), entrada?, saida?}
CREATE OR REPLACE FUNCTION _ag_corrigir_vinculo(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = public AS $fn$
DECLARE
  v_l          employee_client_links%ROWTYPE;
  v_quem       text;
  v_cl         text    := nullif(trim(p->>'clausula'), '');
  v_ini        date    := _ag_dia(p, 'inicio');
  v_fim        date    := _ag_dia(p, 'fim');
  v_sal        numeric := _ag_valor(p, 'salario');
  v_ent        time    := _ag_hora(p, 'entrada');
  v_sai        time    := _ag_hora(p, 'saida');
  v_lista      jsonb;
  v_dias       int[];
  v_dias_antes int[];
  v_ini_f      date;
  v_fim_f      date;
  v_lim        date;
  v_conf       text;
  v_extra      text;
  v_mud        text[] := '{}';
  v_aviso      text := '';
  v_antes      jsonb := '{}';
  v_posto      jsonb := '{}';
BEGIN
  SELECT string_agg(k, ', ') INTO v_extra FROM jsonb_object_keys(p) k
   WHERE k NOT IN ('vinculo', 'clausula', 'inicio', 'fim', 'salario', 'dia_pagamento', 'entrada', 'saida');
  IF v_extra IS NOT NULL THEN
    RAISE EXCEPTION 'Corrigir por aqui só muda início, fim, salário, dia de pagamento e horário (veio: %). Escala, datas combinadas e o resto: pela ficha.', v_extra;
  END IF;

  SELECT * INTO v_l FROM employee_client_links WHERE id = _ag_id(p, 'vinculo') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'O vínculo % não existe.', p->>'vinculo'; END IF;
  v_quem := _ag_quem(v_l);

  IF v_cl IS NULL THEN
    RAISE EXCEPTION 'Falta "clausula": onde o contrato diz isso (ex.: Cláusula 4.2). Só se corrige com o contrato na mão.';
  END IF;
  IF v_l.contract_file_url IS NULL THEN
    RAISE EXCEPTION '% não tem contrato anexado. Anexe o PDF antes (anexar_contrato) e corrija por ele.', v_quem;
  END IF;
  IF v_l.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'O vínculo de % está encerrado: corrigir pela ficha.', v_quem;
  END IF;

  -- O que vier igual ao sistema não conta como mudança
  IF v_ini IS NOT DISTINCT FROM v_l.start_date THEN v_ini := NULL; END IF;
  IF v_fim IS NOT DISTINCT FROM v_l.contract_end_date THEN v_fim := NULL; END IF;
  IF v_sal IS NOT DISTINCT FROM v_l.monthly_amount THEN v_sal := NULL; END IF;
  IF v_ent IS NOT DISTINCT FROM v_l.work_start THEN v_ent := NULL; END IF;
  IF v_sai IS NOT DISTINCT FROM v_l.work_end THEN v_sai := NULL; END IF;

  -- Datas: período certo, sem ponto fora do contrato, sem pagamento em dobro
  v_ini_f := coalesce(v_ini, v_l.start_date);
  v_fim_f := coalesce(v_fim, v_l.contract_end_date);
  IF v_ini IS NOT NULL AND abs(v_ini - _ag_hoje()) > 731 THEN
    RAISE EXCEPTION 'Início a mais de 2 anos de hoje (%): confira a data.', _ag_br(v_ini);
  END IF;
  IF v_ini_f IS NOT NULL AND v_fim_f IS NOT NULL AND v_fim_f < v_ini_f THEN
    RAISE EXCEPTION 'O fim (%) ficaria antes do início (%).', _ag_br(v_fim_f), _ag_br(v_ini_f);
  END IF;
  IF v_fim IS NOT NULL AND v_fim > coalesce(v_ini_f, _ag_hoje()) + 731 THEN
    RAISE EXCEPTION 'Contrato de mais de 2 anos (% a %): confira as datas.', _ag_br(v_ini_f), _ag_br(v_fim);
  END IF;
  IF v_fim IS NOT NULL THEN
    SELECT min(start_date) INTO v_lim FROM employee_client_links
     WHERE employee_id = v_l.employee_id AND client_id IS NOT DISTINCT FROM v_l.client_id
       AND id <> v_l.id AND start_date > v_fim;
    IF EXISTS (SELECT 1 FROM nutritionist_visits
                WHERE employee_id = v_l.employee_id AND client_id IS NOT DISTINCT FROM v_l.client_id
                  AND visit_date > v_fim AND (v_lim IS NULL OR visit_date < v_lim)) THEN
      RAISE EXCEPTION '% tem ponto depois de % e nenhum contrato cobrindo esses dias. Pode ser renovação que não entrou: falar com o Gabriel (RENOVACAO.md).',
        v_quem, _ag_br(v_fim);
    END IF;
  END IF;
  IF v_ini IS NOT NULL AND (v_l.start_date IS NULL OR v_ini > v_l.start_date) THEN
    SELECT max(contract_end_date) INTO v_lim FROM employee_client_links
     WHERE employee_id = v_l.employee_id AND client_id IS NOT DISTINCT FROM v_l.client_id
       AND id <> v_l.id AND contract_end_date < v_ini;
    IF EXISTS (SELECT 1 FROM nutritionist_visits
                WHERE employee_id = v_l.employee_id AND client_id IS NOT DISTINCT FROM v_l.client_id
                  AND visit_date < v_ini AND (v_lim IS NULL OR visit_date > v_lim)
                  AND (v_l.start_date IS NULL OR visit_date >= v_l.start_date)) THEN
      RAISE EXCEPTION '% tem ponto antes de % que ficaria sem contrato. Falar com o Gabriel.', v_quem, _ag_br(v_ini);
    END IF;
  END IF;
  IF v_ini IS NOT NULL OR v_fim IS NOT NULL THEN
    v_conf := _ag_conflito(v_l, coalesce(v_ini_f, '-infinity'::date), v_fim_f);
    IF v_conf IS NOT NULL THEN
      RAISE EXCEPTION '% tem outro vínculo nesse período (%): o período corrigido daria pagamento em dobro. Encerre o velho antes (RENOVACAO.md).',
        v_quem, v_conf;
    END IF;
  END IF;

  -- Salário: só do Fixo, como na renovação
  IF v_sal IS NOT NULL THEN
    IF v_l.service_type <> 'Fixo' THEN
      RAISE EXCEPTION 'Salário por aqui só de Fixo (% é %): pela ficha.', v_quem, v_l.service_type;
    END IF;
    IF _ag_datas_combinadas(v_l) THEN
      RAISE EXCEPTION '% recebe em datas combinadas: o valor muda junto com as parcelas, pela ficha.', v_quem;
    END IF;
    IF v_sal <= 0 OR v_sal > 50000 THEN
      RAISE EXCEPTION 'Salário fora do normal (%): confira o contrato.', _ag_reais(v_sal);
    END IF;
  END IF;

  -- Horário: entrada e saída juntas
  IF (p ? 'entrada') <> (p ? 'saida') THEN
    RAISE EXCEPTION 'Mande "entrada" e "saida" juntas (ex.: 07:00 e 19:00).';
  END IF;

  -- Dia de pagamento: 8, 15 ou 20; Fixo recebe uma vez por mês
  SELECT array_agg(day_of_month ORDER BY day_of_month) INTO v_dias_antes
    FROM employee_payment_dates WHERE link_id = v_l.id;
  IF p ? 'dia_pagamento' THEN
    v_lista := CASE WHEN jsonb_typeof(p->'dia_pagamento') = 'array' THEN p->'dia_pagamento'
                    ELSE jsonb_build_array(p->'dia_pagamento') END;
    IF jsonb_array_length(v_lista) = 0
       OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(v_lista) t WHERE t !~ '^(8|15|20)$') THEN
      RAISE EXCEPTION '"dia_pagamento" tem de ser 8, 15 ou 20 (ou lista, ex.: [8, 20]). Outro dia: pela ficha, com o Gabriel.';
    END IF;
    SELECT array_agg(DISTINCT t::int ORDER BY t::int) INTO v_dias FROM jsonb_array_elements_text(v_lista) t;
    IF v_dias IS NOT DISTINCT FROM v_dias_antes THEN
      v_dias := NULL;
    ELSE
      IF _ag_datas_combinadas(v_l) THEN
        RAISE EXCEPTION '% recebe em datas combinadas: o pagamento está nas parcelas, pela ficha.', v_quem;
      END IF;
      IF v_l.service_type = 'Fixo' AND array_length(v_dias, 1) > 1 THEN
        RAISE EXCEPTION 'Fixo recebe uma vez por mês: um dia só (8, 15 ou 20).';
      END IF;
      IF EXISTS (SELECT 1 FROM employee_payment_dates WHERE link_id = v_l.id AND amount IS NOT NULL) THEN
        RAISE EXCEPTION '% tem o pagamento repartido em dias com valor: mudar pela ficha.', v_quem;
      END IF;
    END IF;
  END IF;

  IF v_ini IS NULL AND v_fim IS NULL AND v_sal IS NULL AND v_ent IS NULL AND v_sai IS NULL AND v_dias IS NULL THEN
    RAISE EXCEPTION 'Nada a corrigir: o vínculo de % já está igual ao que veio.', v_quem;
  END IF;

  -- Grava, guardando o antes e o depois para poder desfazer
  IF v_ini IS NOT NULL THEN
    v_mud := v_mud || ('início ' || _ag_br(v_l.start_date) || ' → ' || _ag_br(v_ini));
    v_antes := v_antes || jsonb_build_object('start_date', v_l.start_date);
    v_posto := v_posto || jsonb_build_object('start_date', v_ini);
  END IF;
  IF v_fim IS NOT NULL THEN
    v_mud := v_mud || ('fim ' || _ag_br(v_l.contract_end_date) || ' → ' || _ag_br(v_fim));
    v_antes := v_antes || jsonb_build_object('contract_end_date', v_l.contract_end_date);
    v_posto := v_posto || jsonb_build_object('contract_end_date', v_fim);
    IF v_fim < coalesce(v_l.contract_end_date, 'infinity'::date) THEN
      v_aviso := v_aviso || ' A agenda e a ajuda pendente depois de ' || _ag_br(v_fim) || ' saem, como na ficha.';
    END IF;
  END IF;
  IF v_sal IS NOT NULL THEN
    v_mud := v_mud || ('salário ' || _ag_reais(v_l.monthly_amount) || ' → ' || _ag_reais(v_sal));
    v_antes := v_antes || jsonb_build_object('monthly_amount', v_l.monthly_amount, 'daily_rate', v_l.daily_rate);
    v_posto := v_posto || jsonb_build_object('monthly_amount', v_sal, 'daily_rate', round(v_sal / 30, 2));
    v_aviso := v_aviso || ' Pagamento já lançado com o valor antigo não muda sozinho: avisar a Tabi.';
  END IF;
  IF v_ent IS NOT NULL OR v_sai IS NOT NULL THEN
    v_mud := v_mud || ('horário ' || coalesce(to_char(v_l.work_start, 'HH24:MI') || ' às ' || to_char(v_l.work_end, 'HH24:MI'), 'sem horário')
                       || ' → ' || to_char(coalesce(v_ent, v_l.work_start), 'HH24:MI') || ' às ' || to_char(coalesce(v_sai, v_l.work_end), 'HH24:MI'));
    v_antes := v_antes || jsonb_build_object('work_start', v_l.work_start, 'work_end', v_l.work_end);
    v_posto := v_posto || jsonb_build_object('work_start', coalesce(v_ent, v_l.work_start), 'work_end', coalesce(v_sai, v_l.work_end));
  END IF;
  IF v_dias IS NOT NULL THEN
    v_mud := v_mud || ('dia de pagamento ' || coalesce(array_to_string(v_dias_antes, ' e '), 'nenhum') || ' → ' || array_to_string(v_dias, ' e '));
    v_antes := v_antes || jsonb_build_object('dias', to_jsonb(v_dias_antes));
    v_posto := v_posto || jsonb_build_object('dias', to_jsonb(v_dias));
    v_aviso := v_aviso || ' Conferir a lista de pagamento deste mês: ninguém recebe duas vezes nem fica sem receber.';
  END IF;

  UPDATE employee_client_links SET
    start_date        = CASE WHEN v_ini IS NOT NULL THEN v_ini ELSE start_date END,
    contract_end_date = CASE WHEN v_fim IS NOT NULL THEN v_fim ELSE contract_end_date END,
    monthly_amount    = CASE WHEN v_sal IS NOT NULL THEN v_sal ELSE monthly_amount END,
    daily_rate        = CASE WHEN v_sal IS NOT NULL THEN round(v_sal / 30, 2) ELSE daily_rate END,
    work_start        = CASE WHEN v_ent IS NOT NULL OR v_sai IS NOT NULL THEN coalesce(v_ent, work_start) ELSE work_start END,
    work_end          = CASE WHEN v_ent IS NOT NULL OR v_sai IS NOT NULL THEN coalesce(v_sai, work_end) ELSE work_end END
  WHERE id = v_l.id;
  IF v_dias IS NOT NULL THEN
    DELETE FROM employee_payment_dates WHERE link_id = v_l.id;
    INSERT INTO employee_payment_dates (link_id, day_of_month) SELECT v_l.id, unnest(v_dias);
  END IF;

  RETURN jsonb_build_object(
    'resumo', format('Corrigir %s pelo contrato (%s): %s.', v_quem, v_cl, array_to_string(v_mud, '; ')) || v_aviso,
    'desfazer', jsonb_build_object('vinculo', v_l.id, 'antes', v_antes, 'posto', v_posto));
END $fn$;


CREATE OR REPLACE FUNCTION _ag_fazer(p_acao text, p_dados jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = public AS $fn$
BEGIN
  IF p_dados IS NULL OR jsonb_typeof(p_dados) <> 'object' THEN
    RAISE EXCEPTION 'Os dados do pedido têm de ser um objeto JSON.';
  END IF;
  CASE p_acao
    WHEN 'renovar_vinculo'   THEN RETURN _ag_renovar_vinculo(p_dados);
    WHEN 'prorrogar_vinculo' THEN RETURN _ag_prorrogar_vinculo(p_dados);
    WHEN 'encerrar_vinculos' THEN RETURN _ag_encerrar_vinculos(p_dados);
    WHEN 'anexar_contrato'   THEN RETURN _ag_anexar_contrato(p_dados);
    WHEN 'corrigir_vinculo'  THEN RETURN _ag_corrigir_vinculo(p_dados);
    ELSE RAISE EXCEPTION 'A ação "%" não existe. Ações: renovar_vinculo, prorrogar_vinculo, encerrar_vinculos, anexar_contrato, corrigir_vinculo.', p_acao;
  END CASE;
END $fn$;


-- Volta o que a ação fez, se nada mudou depois dela
CREATE OR REPLACE FUNCTION _ag_desfazer(p_acao text, d jsonb) RETURNS text
LANGUAGE plpgsql SET search_path = public AS $fn$
DECLARE
  r       employee_client_links%ROWTYPE;
  v_atual employee_client_links%ROWTYPE;
  v_novo  employee_client_links%ROWTYPE;
  v_item  jsonb;
  v_n     int := 0;
BEGIN
  IF p_acao IN ('encerrar_vinculos', 'prorrogar_vinculo') THEN
    FOR v_item IN SELECT value FROM jsonb_array_elements(d->'vinculos') LOOP
      r := jsonb_populate_record(NULL::employee_client_links, v_item);
      SELECT * INTO v_atual FROM employee_client_links WHERE id = r.id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'O vínculo % não existe mais.', r.id; END IF;
      IF v_atual.contract_end_date IS DISTINCT FROM (d->'fim_posto'->>r.id::text)::date THEN
        RAISE EXCEPTION 'O fim de % mudou depois (agora %). Desfazer pela ficha.',
          _ag_quem(v_atual), _ag_br(v_atual.contract_end_date);
      END IF;
      IF p_acao = 'prorrogar_vinculo' AND EXISTS (
           SELECT 1 FROM nutritionist_visits
            WHERE employee_id = v_atual.employee_id AND client_id IS NOT DISTINCT FROM v_atual.client_id
              AND visit_date > r.contract_end_date) THEN
        RAISE EXCEPTION '% já tem ponto depois de %: desfazer deixaria esses dias fora do contrato. Pela ficha.',
          _ag_quem(v_atual), _ag_br(r.contract_end_date);
      END IF;
      UPDATE employee_client_links SET
        contract_end_date = r.contract_end_date, ended_at = r.ended_at, ended_by = r.ended_by,
        end_initiated_by = r.end_initiated_by, end_reason = r.end_reason,
        end_document_url = r.end_document_url, end_fine_amount = r.end_fine_amount,
        end_fine_description = r.end_fine_description
      WHERE id = r.id;
      v_n := v_n + 1;
    END LOOP;
    RETURN format('%s vínculo(s) voltaram como estavam.', v_n)
        || CASE WHEN p_acao = 'encerrar_vinculos' THEN ' A agenda futura que saiu no encerramento não volta sozinha.' ELSE '' END;

  ELSIF p_acao = 'renovar_vinculo' THEN
    r := jsonb_populate_record(NULL::employee_client_links, d->'antigo');
    SELECT * INTO v_novo FROM employee_client_links WHERE id = (d->>'novo')::uuid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'O vínculo novo já não existe.'; END IF;
    SELECT * INTO v_atual FROM employee_client_links WHERE id = r.id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'O vínculo anterior já não existe.'; END IF;
    IF v_atual.contract_end_date IS DISTINCT FROM (d->>'fim_antigo_posto')::date THEN
      RAISE EXCEPTION 'O vínculo anterior de % mudou depois da renovação. Desfazer pela ficha.', _ag_quem(v_atual);
    END IF;
    IF EXISTS (SELECT 1 FROM payments WHERE link_id = v_novo.id) THEN
      RAISE EXCEPTION 'Já tem pagamento lançado no vínculo novo de %: desfazer pela ficha.', _ag_quem(v_novo);
    END IF;
    IF EXISTS (SELECT 1 FROM ajudas_custo WHERE link_id = v_novo.id AND status = 'Pago') THEN
      RAISE EXCEPTION 'Já tem ajuda de custo paga no vínculo novo de %: desfazer pela ficha.', _ag_quem(v_novo);
    END IF;
    IF r.contract_end_date IS NOT NULL AND EXISTS (
         SELECT 1 FROM nutritionist_visits
          WHERE employee_id = v_novo.employee_id AND client_id IS NOT DISTINCT FROM v_novo.client_id
            AND visit_date >= v_novo.start_date AND visit_date > r.contract_end_date) THEN
      RAISE EXCEPTION '% já tem ponto no período novo: desfazer a renovação deixaria esses dias fora do contrato. Pela ficha.',
        _ag_quem(v_novo);
    END IF;
    UPDATE employee_client_links SET
      contract_end_date = r.contract_end_date, ended_at = r.ended_at, ended_by = r.ended_by,
      end_initiated_by = r.end_initiated_by, end_reason = r.end_reason
    WHERE id = r.id;
    DELETE FROM ajudas_custo WHERE link_id = v_novo.id AND status = 'Pendente';
    DELETE FROM employee_client_links WHERE id = v_novo.id;   -- dias de pagamento saem junto
    RETURN 'O vínculo novo saiu e o anterior voltou como estava.';

  ELSIF p_acao = 'anexar_contrato' THEN
    SELECT * INTO v_atual FROM employee_client_links WHERE id = (d->>'vinculo')::uuid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'O vínculo já não existe.'; END IF;
    IF v_atual.contract_file_url IS DISTINCT FROM d->>'arquivo' THEN
      RAISE EXCEPTION 'O PDF de % foi trocado depois: desfazer pela ficha.', _ag_quem(v_atual);
    END IF;
    UPDATE employee_client_links SET contract_file_url = d->>'arquivo_antes' WHERE id = v_atual.id;
    IF d->>'doc_criado' IS NOT NULL THEN
      DELETE FROM employee_documents WHERE id = (d->>'doc_criado')::uuid;
    ELSIF jsonb_typeof(d->'doc_antes') = 'object' THEN
      UPDATE employee_documents SET file_url = d->'doc_antes'->>'file_url', status = d->'doc_antes'->>'status'
       WHERE id = (d->'doc_antes'->>'id')::uuid;
    END IF;
    RETURN 'O contrato anterior voltou para o vínculo (o PDF continua guardado no armazenamento).';

  ELSIF p_acao = 'corrigir_vinculo' THEN
    SELECT * INTO v_atual FROM employee_client_links WHERE id = (d->>'vinculo')::uuid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'O vínculo já não existe.'; END IF;
    -- Só desfaz se tudo ainda está como a correção deixou
    IF (d->'posto' ? 'start_date' AND v_atual.start_date IS DISTINCT FROM (d->'posto'->>'start_date')::date)
       OR (d->'posto' ? 'contract_end_date' AND v_atual.contract_end_date IS DISTINCT FROM (d->'posto'->>'contract_end_date')::date)
       OR (d->'posto' ? 'monthly_amount' AND v_atual.monthly_amount IS DISTINCT FROM (d->'posto'->>'monthly_amount')::numeric)
       OR (d->'posto' ? 'work_start' AND (v_atual.work_start IS DISTINCT FROM (d->'posto'->>'work_start')::time
                                          OR v_atual.work_end IS DISTINCT FROM (d->'posto'->>'work_end')::time))
       OR (d->'posto' ? 'dias' AND
           (SELECT array_agg(day_of_month ORDER BY day_of_month) FROM employee_payment_dates WHERE link_id = v_atual.id)
             IS DISTINCT FROM ARRAY(SELECT x::int FROM jsonb_array_elements_text(d->'posto'->'dias') x ORDER BY x::int)) THEN
      RAISE EXCEPTION 'O vínculo de % mudou depois da correção. Desfazer pela ficha.', _ag_quem(v_atual);
    END IF;
    IF d->'antes' ? 'contract_end_date' AND d->'antes'->>'contract_end_date' IS NOT NULL AND EXISTS (
         SELECT 1 FROM nutritionist_visits
          WHERE employee_id = v_atual.employee_id AND client_id IS NOT DISTINCT FROM v_atual.client_id
            AND visit_date > (d->'antes'->>'contract_end_date')::date
            AND visit_date <= coalesce((d->'posto'->>'contract_end_date')::date, 'infinity'::date)) THEN
      RAISE EXCEPTION '% já tem ponto depois de %: desfazer deixaria esses dias fora do contrato. Pela ficha.',
        _ag_quem(v_atual), _ag_br((d->'antes'->>'contract_end_date')::date);
    END IF;
    UPDATE employee_client_links SET
      start_date        = CASE WHEN d->'antes' ? 'start_date' THEN (d->'antes'->>'start_date')::date ELSE start_date END,
      contract_end_date = CASE WHEN d->'antes' ? 'contract_end_date' THEN (d->'antes'->>'contract_end_date')::date ELSE contract_end_date END,
      monthly_amount    = CASE WHEN d->'antes' ? 'monthly_amount' THEN (d->'antes'->>'monthly_amount')::numeric ELSE monthly_amount END,
      daily_rate        = CASE WHEN d->'antes' ? 'daily_rate' THEN (d->'antes'->>'daily_rate')::numeric ELSE daily_rate END,
      work_start        = CASE WHEN d->'antes' ? 'work_start' THEN (d->'antes'->>'work_start')::time ELSE work_start END,
      work_end          = CASE WHEN d->'antes' ? 'work_end' THEN (d->'antes'->>'work_end')::time ELSE work_end END
    WHERE id = v_atual.id;
    IF d->'antes' ? 'dias' THEN
      DELETE FROM employee_payment_dates WHERE link_id = v_atual.id;
      IF jsonb_typeof(d->'antes'->'dias') = 'array' THEN
        INSERT INTO employee_payment_dates (link_id, day_of_month)
          SELECT v_atual.id, x::int FROM jsonb_array_elements_text(d->'antes'->'dias') x;
      END IF;
    END IF;
    RETURN 'O vínculo voltou como estava antes da correção.';
  END IF;

  RAISE EXCEPTION 'Não sei desfazer "%".', p_acao;
END $fn$;


-- ── 4. O que os agentes chamam ──

-- Pedir: confere, ensaia e deixa o pedido esperando o OK. Nada muda no sistema.
CREATE OR REPLACE FUNCTION agente_pedir(p_agente text, p_acao text, p_dados jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
DECLARE
  v_res jsonb;
  v_num bigint;
  v_ped agente_pedidos%ROWTYPE;
BEGIN
  IF coalesce(trim(p_agente), '') = '' THEN RAISE EXCEPTION 'Diga quem é o agente (p_agente).'; END IF;

  -- O mesmo pedido já está esperando: devolve ele (nada de "sim" duas vezes)
  SELECT * INTO v_ped FROM agente_pedidos
   WHERE status = 'aguardando' AND acao = p_acao AND dados = p_dados
   ORDER BY numero LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('numero', v_ped.numero, 'resumo', v_ped.resumo, 'ja_existia', true,
      'mensagem', format(E'Pedido %s (%s):\n%s\n\nResponda "sim %s" para fazer ou "não %s" para deixar.',
                         v_ped.numero, v_ped.agente, v_ped.resumo, v_ped.numero, v_ped.numero));
  END IF;

  -- Ensaio: faz tudo e desfaz na hora; erro de regra volta para o agente
  BEGIN
    v_res := _ag_fazer(p_acao, p_dados);
    RAISE EXCEPTION USING ERRCODE = 'TI001', MESSAGE = 'ensaio';
  EXCEPTION WHEN SQLSTATE 'TI001' THEN
    NULL;
  END;

  INSERT INTO agente_pedidos (agente, acao, dados, resumo)
  VALUES (trim(p_agente), p_acao, p_dados, v_res->>'resumo')
  RETURNING numero INTO v_num;

  RETURN jsonb_build_object('numero', v_num, 'resumo', v_res->>'resumo', 'ja_existia', false,
    'mensagem', format(E'Pedido %s (%s):\n%s\n\nResponda "sim %s" para fazer ou "não %s" para deixar.',
                       v_num, trim(p_agente), v_res->>'resumo', v_num, v_num));
END $fn$;

-- Aprovar: depois do "sim". Faz de verdade e guarda quem aprovou e onde.
CREATE OR REPLACE FUNCTION agente_aprovar(p_numero bigint, p_como text, p_aprovado_por text DEFAULT 'Gabriel')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
DECLARE
  v_ped  agente_pedidos%ROWTYPE;
  v_res  jsonb;
  v_erro text;
BEGIN
  SELECT * INTO v_ped FROM agente_pedidos WHERE numero = p_numero FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido % não existe.', p_numero; END IF;
  IF v_ped.status <> 'aguardando' THEN
    RAISE EXCEPTION 'O pedido % já está "%"; nada foi feito agora.', p_numero, v_ped.status;
  END IF;
  IF coalesce(trim(p_como), '') = '' THEN
    RAISE EXCEPTION 'Diga onde veio o OK (ex.: WhatsApp 16/12 10:31 "sim %").', p_numero;
  END IF;
  IF coalesce(trim(p_aprovado_por), '') = '' THEN RAISE EXCEPTION 'Diga quem aprovou.'; END IF;

  -- O histórico do sistema (registro_historico) mostra o agente e quem aprovou
  PERFORM set_config('request.jwt.claim.email',
    format('agente %s (OK de %s, pedido %s)', v_ped.agente, trim(p_aprovado_por), p_numero), true);

  BEGIN
    v_res := _ag_fazer(v_ped.acao, v_ped.dados);
  EXCEPTION WHEN OTHERS THEN
    v_erro := SQLERRM;
  END;

  IF v_erro IS NOT NULL THEN
    UPDATE agente_pedidos SET status = 'erro', erro = v_erro, aprovado_por = trim(p_aprovado_por),
           aprovado_como = trim(p_como), decidido_em = now()
     WHERE numero = p_numero;
    RETURN jsonb_build_object('numero', p_numero, 'feito', false, 'erro', v_erro,
      'mensagem', format('Pedido %s não foi feito: %s', p_numero, v_erro));
  END IF;

  UPDATE agente_pedidos SET status = 'feito', aprovado_por = trim(p_aprovado_por), aprovado_como = trim(p_como),
         decidido_em = now(), resultado = v_res - 'desfazer', desfazer = v_res->'desfazer'
   WHERE numero = p_numero;
  RETURN jsonb_build_object('numero', p_numero, 'feito', true, 'resultado', v_res - 'desfazer',
    'mensagem', format('Feito (pedido %s): %s', p_numero, v_res->>'resumo'));
END $fn$;

CREATE OR REPLACE FUNCTION agente_recusar(p_numero bigint, p_motivo text DEFAULT NULL, p_quem text DEFAULT 'Gabriel')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
DECLARE v_ped agente_pedidos%ROWTYPE;
BEGIN
  SELECT * INTO v_ped FROM agente_pedidos WHERE numero = p_numero FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido % não existe.', p_numero; END IF;
  IF v_ped.status <> 'aguardando' THEN RAISE EXCEPTION 'O pedido % já está "%".', p_numero, v_ped.status; END IF;
  UPDATE agente_pedidos SET status = 'recusado', recusa_motivo = nullif(trim(p_motivo), ''),
         aprovado_por = trim(p_quem), decidido_em = now()
   WHERE numero = p_numero;
  RETURN jsonb_build_object('numero', p_numero, 'mensagem', format('Pedido %s deixado de lado. Nada mudou.', p_numero));
END $fn$;

-- Desfazer: também precisa de OK (é uma mudança como outra qualquer)
CREATE OR REPLACE FUNCTION agente_desfazer(p_numero bigint, p_como text, p_quem text DEFAULT 'Gabriel')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
DECLARE
  v_ped agente_pedidos%ROWTYPE;
  v_txt text;
BEGIN
  SELECT * INTO v_ped FROM agente_pedidos WHERE numero = p_numero FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido % não existe.', p_numero; END IF;
  IF v_ped.status <> 'feito' THEN
    RAISE EXCEPTION 'Só dá para desfazer pedido feito (o % está "%").', p_numero, v_ped.status;
  END IF;
  IF coalesce(trim(p_como), '') = '' THEN RAISE EXCEPTION 'Diga onde veio o OK para desfazer.'; END IF;
  PERFORM set_config('request.jwt.claim.email',
    format('agente (desfazer pedido %s, OK de %s)', p_numero, trim(p_quem)), true);

  v_txt := _ag_desfazer(v_ped.acao, v_ped.desfazer);
  UPDATE agente_pedidos SET status = 'desfeito', desfeito_em = now(), desfeito_por = trim(p_quem),
         desfeito_como = trim(p_como)
   WHERE numero = p_numero;
  RETURN jsonb_build_object('numero', p_numero, 'mensagem', format('Pedido %s desfeito: %s', p_numero, v_txt));
END $fn$;

-- O que espera o Gabriel (a "caixa de decisões" dos agentes)
CREATE OR REPLACE FUNCTION agente_pendentes()
RETURNS TABLE (numero bigint, criado_em timestamptz, agente text, acao text, resumo text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $fn$
  SELECT numero, criado_em, agente, acao, resumo FROM agente_pedidos
   WHERE status = 'aguardando' ORDER BY numero
$fn$;

-- Contratos que vencem nos próximos dias, e os que venceram sem ninguém
-- renovar nem encerrar. Uma lista só, a mesma para todos os agentes.
CREATE OR REPLACE FUNCTION agente_contratos_vencendo(p_dias int DEFAULT 30)
RETURNS TABLE (vinculo uuid, pessoa text, cliente text, tipo text, inicio date, fim date,
               dias int, situacao text, contrato_anexado boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $fn$
  SELECT l.id, e.full_name, c.name,
         l.service_type || CASE WHEN l.is_temporary THEN ' (temporário)' ELSE '' END,
         l.start_date, l.contract_end_date, l.contract_end_date - _ag_hoje(),
         CASE WHEN l.contract_end_date < _ag_hoje()
                THEN format('venceu há %s dia(s) e não foi renovado nem encerrado', _ag_hoje() - l.contract_end_date)
              WHEN l.contract_end_date = _ag_hoje() THEN 'o último dia é hoje'
              ELSE format('vence em %s dia(s)', l.contract_end_date - _ag_hoje()) END,
         l.contract_file_url IS NOT NULL
    FROM employee_client_links l
    JOIN employees e ON e.id = l.employee_id
    LEFT JOIN clients c ON c.id = l.client_id
   WHERE l.contract_end_date IS NOT NULL
     AND l.ended_at IS NULL
     AND l.service_type IN ('Fixo', 'Consultoria', 'Volante')
     AND e.status = 'Ativo'
     AND l.contract_end_date <= _ag_hoje() + greatest(coalesce(p_dias, 30), 0)
     -- vencido só conta se era permanente e é recente (temporário nasce para acabar)
     AND (l.contract_end_date >= _ag_hoje()
          OR (NOT l.is_temporary AND l.contract_end_date >= _ag_hoje() - 60))
     -- já renovado: tem outro vínculo depois no mesmo cliente
     AND NOT EXISTS (SELECT 1 FROM employee_client_links n
                      WHERE n.employee_id = l.employee_id AND n.client_id IS NOT DISTINCT FROM l.client_id
                        AND n.id <> l.id AND n.start_date > l.contract_end_date)
   ORDER BY l.contract_end_date, e.full_name
$fn$;

-- Achar o id do vínculo pelo nome (pedaço do nome serve)
CREATE OR REPLACE FUNCTION agente_vinculos_da_pessoa(p_nome text)
RETURNS TABLE (vinculo uuid, pessoa text, cliente text, tipo text, inicio date, fim date, situacao text,
               salario numeric, horario text, dias_pagamento text, contrato_anexado boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $fn$
BEGIN
  IF length(trim(coalesce(p_nome, ''))) < 3 THEN
    RAISE EXCEPTION 'Mande pelo menos 3 letras do nome.';
  END IF;
  RETURN QUERY
  SELECT l.id, e.full_name, c.name,
         l.service_type || CASE WHEN l.is_temporary THEN ' (temporário)' ELSE '' END
           || CASE WHEN l.pay_mode = 'salario_fixo' THEN ' com salário' ELSE '' END,
         l.start_date, l.contract_end_date,
         CASE WHEN l.ended_at IS NOT NULL AND (l.contract_end_date IS NULL OR l.contract_end_date < _ag_hoje()) THEN 'encerrado'
              WHEN l.contract_end_date < _ag_hoje() THEN 'venceu'
              WHEN l.ended_at IS NOT NULL THEN 'encerra em ' || _ag_br(l.contract_end_date)
              WHEN l.start_date > _ag_hoje() THEN 'começa em ' || _ag_br(l.start_date)
              ELSE 'ativo' END,
         l.monthly_amount,
         CASE WHEN l.work_start IS NOT NULL AND l.work_end IS NOT NULL
              THEN to_char(l.work_start, 'HH24:MI') || ' às ' || to_char(l.work_end, 'HH24:MI') END,
         (SELECT string_agg(d.day_of_month::text, ' e ' ORDER BY d.day_of_month)
            FROM employee_payment_dates d WHERE d.link_id = l.id),
         l.contract_file_url IS NOT NULL
    FROM employee_client_links l
    JOIN employees e ON e.id = l.employee_id
    LEFT JOIN clients c ON c.id = l.client_id
   WHERE e.full_name ILIKE '%' || trim(p_nome) || '%'
   ORDER BY e.full_name, (l.ended_at IS NOT NULL OR coalesce(l.contract_end_date, 'infinity'::date) < _ag_hoje()),
            l.start_date DESC NULLS LAST;
END $fn$;


-- ── 5. Quem pode chamar: só service_role (e o dono do banco) ──
DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND (p.proname LIKE 'agente\_%' OR p.proname LIKE '\_ag\_%')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

-- Conferência (só leitura)
SELECT count(*) AS funcoes_dos_agentes
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND (p.proname LIKE 'agente\_%' OR p.proname LIKE '\_ag\_%');
