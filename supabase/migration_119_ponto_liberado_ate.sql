-- ============================================================
-- Migration 119 — Liberar a folha por uns dias, sem mudar o contrato
-- ------------------------------------------------------------
-- Depois do fim (contract_end_date = último dia trabalhado) a folha fica
-- visível só até o dia seguinte (carência, migração 116). Quem ainda precisa
-- lançar um plantão de antes do fim ficava de fora.
--
-- ponto_liberado_ate (date, nulo = sem liberação): enquanto hoje, em
-- Brasília, for menor ou igual a essa data, a folha DAQUELE vínculo volta
-- a aparecer e o portal aceita lançar ou corrigir dias até
-- contract_end_date. Dia posterior ao fim continua barrado. Passou a data,
-- trava sozinha. A data de fim do contrato não muda.
--
-- Esta migração NÃO grava data em ninguém. O UPDATE dos vínculos fica
-- separado, na descrição do PR, para o RH rodar depois de revisar.
--
-- Pode rodar mais de uma vez.
-- APLICAR NO BANCO DEPOIS DA REVISÃO — não foi executada no projeto
-- ao ser escrita.
-- ============================================================

SET lock_timeout = '5s';

ALTER TABLE employee_client_links
  ADD COLUMN IF NOT EXISTS ponto_liberado_ate date;

COMMENT ON COLUMN employee_client_links.ponto_liberado_ate IS
  'Até este dia inclusive (horário de Brasília) a folha deste vínculo fica visível no portal, mesmo depois da carência de 1 dia. Não altera contract_end_date e não libera lançar dia posterior ao fim. Nulo = sem liberação extra.';


-- portal_save_visit: igual à função que está no banco (incluindo a regra de
-- horários que não se sobrepõem, de 04/12/2026), mais a trava da folha.
-- O dia lançado continua tendo de caber no contrato (v_date <= contract_end_date).
CREATE OR REPLACE FUNCTION portal_save_visit(p_token text, p_payload jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  uid       uuid := portal_uid(p_token);
  v_id      uuid := nullif(p_payload->>'id','')::uuid;
  v_client  uuid := nullif(p_payload->>'client_id','')::uuid;
  v_unit    uuid := nullif(p_payload->>'unit_id','')::uuid;
  v_date    date := (p_payload->>'visit_date')::date;
  v_in      time := nullif(p_payload->>'check_in','')::time;
  v_out     time := nullif(p_payload->>'check_out','')::time;
  v_b1      time := nullif(p_payload->>'break_start','')::time;
  v_b2      time := nullif(p_payload->>'break_end','')::time;
  v_extra   boolean := coalesce((p_payload->>'is_extra')::boolean, false);
  v_falta   boolean := coalesce((p_payload->>'is_unavailable')::boolean, false);
  v_folga   boolean := coalesce((p_payload->>'is_holiday')::boolean, false);
  v_link       employee_client_links%ROWTYPE;
  v_rate       numeric;
  v_aprov      text;
  v_horas_mes  numeric;
  v_antigo     nutritionist_visits%ROWTYPE;
  v_ov_in      time;
  v_ov_out     time;
  v_hoje       date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
BEGIN
  PERFORM portal_assert_link(uid, v_client);

  IF v_date IS NULL THEN
    RAISE EXCEPTION 'Informe a data';
  END IF;

  SELECT * INTO v_link FROM employee_client_links
   WHERE employee_id = uid AND client_id = v_client
     AND (start_date IS NULL OR v_date >= start_date)
     AND (contract_end_date IS NULL OR v_date <= contract_end_date)
   ORDER BY (is_temporary OR service_type = 'Volante') DESC, start_date DESC NULLS LAST
   LIMIT 1;
  IF v_link.id IS NULL THEN
    RAISE EXCEPTION 'Nesse dia você não tinha vínculo ativo com este cliente. Fale com o RH.';
  END IF;

  -- Folha aberta hoje: sem fim, na carência de 1 dia, ou com liberação do RH
  -- ainda válida. Vale qualquer vínculo deste cliente que cubra o dia — um
  -- freela encerrado não pode travar o vínculo que segue. A liberação não
  -- estende o contrato: o SELECT acima já recusou dia depois do fim.
  IF NOT EXISTS (
    SELECT 1 FROM employee_client_links l
     WHERE l.employee_id = uid AND l.client_id = v_client
       AND (l.start_date IS NULL OR v_date >= l.start_date)
       AND (l.contract_end_date IS NULL OR v_date <= l.contract_end_date)
       AND (
         l.contract_end_date IS NULL
         OR l.contract_end_date >= (v_hoje - 1)
         OR (l.ponto_liberado_ate IS NOT NULL AND l.ponto_liberado_ate >= v_hoje)
       )
  ) THEN
    RAISE EXCEPTION 'O prazo para lançar o ponto deste contrato já passou. Fale com o RH.';
  END IF;

  IF v_falta AND v_folga THEN
    RAISE EXCEPTION 'Escolha falta ou folga, não as duas.';
  END IF;
  IF (v_falta OR v_folga) AND NOT vinculo_recebe_mensal(v_link) THEN
    RAISE EXCEPTION 'Folga e falta são só para quem recebe salário mensal. Se não trabalhou, é só não registrar o dia.';
  END IF;
  IF NOT (v_falta OR v_folga) AND (v_in IS NULL OR v_out IS NULL) THEN
    RAISE EXCEPTION 'Informe a entrada e a saída.';
  END IF;
  IF v_falta OR v_folga THEN
    v_in := NULL; v_out := NULL; v_b1 := NULL; v_b2 := NULL; v_unit := NULL; v_extra := false;
  END IF;

  IF v_date > v_hoje AND NOT (v_falta OR v_folga) THEN
    RAISE EXCEPTION 'Não dá para registrar um dia que ainda não aconteceu.';
  END IF;

  IF NOT portal_mes_aberto(v_date) THEN
    RAISE EXCEPTION 'Esse mês já foi fechado. Para corrigir, fale com o RH.';
  END IF;

  IF v_id IS NOT NULL THEN
    SELECT * INTO v_antigo FROM nutritionist_visits WHERE id = v_id AND employee_id = uid;
    IF NOT FOUND THEN RAISE EXCEPTION 'Registro não encontrado' USING ERRCODE = '42501'; END IF;
    IF NOT portal_mes_aberto(v_antigo.visit_date) THEN
      RAISE EXCEPTION 'Esse registro é de um mês já fechado. Para corrigir, fale com o RH.';
    END IF;
    IF v_antigo.extra_approval IN ('aprovada', 'negada') THEN
      RAISE EXCEPTION 'Esse registro já foi analisado pelo RH e não pode mais ser alterado.';
    END IF;
  END IF;

  -- 2026-12-04: pode haver mais de um registro no mesmo dia e cliente (ex.: 2 treinamentos),
  -- desde que os horários não se sobreponham. Falta/folga continuam exclusivas (regra logo abaixo).
  IF NOT (v_falta OR v_folga) THEN
    -- registro existente sem horário completo (ex.: entrada aberta): não dá para comparar, então barra
    IF EXISTS (
      SELECT 1 FROM nutritionist_visits
       WHERE employee_id = uid AND client_id = v_client AND visit_date = v_date
         AND (v_id IS NULL OR id <> v_id)
         AND NOT coalesce(is_unavailable, false) AND NOT coalesce(is_holiday, false)
         AND (check_in IS NULL OR check_out IS NULL)
    ) THEN
      RAISE EXCEPTION 'Esse dia já tem um registro sem horário completo neste cliente. Edite o registro que já existe.';
    END IF;

    -- horários em minutos; saída menor que a entrada = virou o dia (+24h). Encostar (08-12 e 12-16) não conta.
    SELECT v.check_in, v.check_out INTO v_ov_in, v_ov_out
      FROM nutritionist_visits v
     WHERE v.employee_id = uid AND v.client_id = v_client AND v.visit_date = v_date
       AND (v_id IS NULL OR v.id <> v_id)
       AND NOT coalesce(v.is_unavailable, false) AND NOT coalesce(v.is_holiday, false)
       AND v.check_in IS NOT NULL AND v.check_out IS NOT NULL
       AND (
         (v.check_in = v_in AND v.check_out = v_out)
         OR (
           EXTRACT(EPOCH FROM v_in)/60
             < EXTRACT(EPOCH FROM v.check_out)/60 + CASE WHEN v.check_out < v.check_in THEN 1440 ELSE 0 END
           AND EXTRACT(EPOCH FROM v.check_in)/60
             < EXTRACT(EPOCH FROM v_out)/60 + CASE WHEN v_out < v_in THEN 1440 ELSE 0 END
         )
       )
     LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'Esse horário se sobrepõe a um registro já feito neste dia neste cliente (% às %). Ajuste o horário ou edite o registro que já existe.',
        to_char(v_ov_in, 'HH24:MI'), to_char(v_ov_out, 'HH24:MI');
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM nutritionist_visits
     WHERE employee_id = uid AND client_id = v_client AND visit_date = v_date
       AND (v_id IS NULL OR id <> v_id)
       AND (v_falta OR v_folga OR coalesce(is_unavailable, false) OR coalesce(is_holiday, false))
  ) THEN
    RAISE EXCEPTION 'Esse dia já tem registro neste cliente. Falta ou folga não combinam com trabalho no mesmo dia: edite o registro que já existe.';
  END IF;

  v_rate := CASE WHEN v_falta OR v_folga THEN NULL
                 ELSE portal_calc_visit_rate(uid, v_client, v_unit, v_date, v_in, v_out, v_b1, v_b2) END;

  v_aprov := nullif(p_payload->>'extra_approval','');
  IF v_aprov IS NOT NULL AND v_aprov <> 'pendente' THEN v_aprov := 'pendente'; END IF;
  IF v_extra AND v_aprov IS NULL THEN v_aprov := 'pendente'; END IF;
  IF v_falta OR v_folga OR (vinculo_tipo(v_link) = 'Consultoria' AND v_link.pay_mode = 'salario_fixo' AND NOT v_extra) THEN
    v_aprov := NULL;
  END IF;

  IF NOT (v_falta OR v_folga)
     AND vinculo_tipo(v_link) = 'Consultoria' AND coalesce(v_link.pay_mode, '') <> 'salario_fixo'
     AND coalesce(v_link.monthly_hours_quota, 0) > 0 THEN
    SELECT COALESCE(SUM(portal_horas_liquidas(check_in, check_out, break_start, break_end)), 0)
      INTO v_horas_mes
      FROM nutritionist_visits
     WHERE employee_id = uid AND client_id = v_client
       AND date_trunc('month', visit_date) = date_trunc('month', v_date)
       AND NOT coalesce(is_unavailable, false) AND NOT coalesce(is_holiday, false)
       AND (v_id IS NULL OR id <> v_id);
    IF v_horas_mes + portal_horas_liquidas(v_in, v_out, v_b1, v_b2) > v_link.monthly_hours_quota + 1 THEN
      v_aprov := 'pendente';
    END IF;
  END IF;

  IF v_id IS NOT NULL THEN
    UPDATE nutritionist_visits SET
      client_id = v_client,
      visit_date = v_date,
      check_in = v_in, check_out = v_out, break_start = v_b1, break_end = v_b2,
      is_holiday = v_folga,
      is_unavailable = v_falta,
      unavailability_reason = nullif(p_payload->>'unavailability_reason',''),
      observations = nullif(p_payload->>'observations',''),
      unit_id = v_unit,
      unit_name = CASE WHEN v_unit IS NULL THEN NULL ELSE nullif(p_payload->>'unit_name','') END,
      visit_rate = CASE WHEN v_aprov = 'pendente' THEN NULL ELSE v_rate END,
      extra_approval = v_aprov,
      proposed_amount = CASE WHEN v_aprov = 'pendente' THEN coalesce(v_rate, nullif(p_payload->>'proposed_amount','')::numeric) ELSE NULL END,
      is_extra = v_extra,
      is_swap = CASE WHEN v_falta OR v_folga THEN false ELSE coalesce((p_payload->>'is_swap')::boolean, false) END,
      swapped_from = CASE WHEN v_falta OR v_folga THEN NULL ELSE nullif(p_payload->>'swapped_from','')::date END
    WHERE id = v_id AND employee_id = uid;
    RETURN v_id;
  END IF;

  INSERT INTO nutritionist_visits (
    employee_id, client_id, visit_date, check_in, check_out, break_start, break_end,
    is_holiday, is_unavailable, unavailability_reason, observations, unit_id, unit_name,
    visit_rate, extra_approval, proposed_amount, is_extra, extra_amount, is_swap, swapped_from
  ) VALUES (
    uid, v_client, v_date, v_in, v_out, v_b1, v_b2,
    v_folga, v_falta,
    nullif(p_payload->>'unavailability_reason',''), nullif(p_payload->>'observations',''),
    v_unit, CASE WHEN v_unit IS NULL THEN NULL ELSE nullif(p_payload->>'unit_name','') END,
    CASE WHEN v_aprov = 'pendente' THEN NULL ELSE v_rate END,
    v_aprov,
    CASE WHEN v_aprov = 'pendente' THEN coalesce(v_rate, nullif(p_payload->>'proposed_amount','')::numeric) ELSE NULL END,
    v_extra,
    NULL,
    CASE WHEN v_falta OR v_folga THEN false ELSE coalesce((p_payload->>'is_swap')::boolean, false) END,
    CASE WHEN v_falta OR v_folga THEN NULL ELSE nullif(p_payload->>'swapped_from','')::date END
  ) RETURNING id INTO v_id;
  RETURN v_id;
END$$;

GRANT EXECUTE ON FUNCTION portal_save_visit(text, jsonb) TO anon;


-- Apagar o registro segue a mesma porta: carência ou liberação ainda válida.
-- Sem vínculo que cubra o dia, o apagar continua como antes (não trava órfão).
CREATE OR REPLACE FUNCTION portal_delete_visit(p_token text, p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid    uuid := portal_uid(p_token);
  v      nutritionist_visits%ROWTYPE;
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
BEGIN
  SELECT * INTO v FROM nutritionist_visits WHERE id = p_id AND employee_id = uid;
  IF NOT FOUND THEN RETURN; END IF;

  IF NOT portal_mes_aberto(v.visit_date) THEN
    RAISE EXCEPTION 'Esse registro é de um mês já fechado. Para corrigir, fale com o RH.';
  END IF;
  IF v.extra_approval IN ('aprovada', 'negada') THEN
    RAISE EXCEPTION 'Esse registro já foi analisado pelo RH e não pode ser excluído.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM employee_client_links l
     WHERE l.employee_id = uid AND l.client_id = v.client_id
       AND (l.start_date IS NULL OR v.visit_date >= l.start_date)
       AND (l.contract_end_date IS NULL OR v.visit_date <= l.contract_end_date)
  ) AND NOT EXISTS (
    SELECT 1 FROM employee_client_links l
     WHERE l.employee_id = uid AND l.client_id = v.client_id
       AND (l.start_date IS NULL OR v.visit_date >= l.start_date)
       AND (l.contract_end_date IS NULL OR v.visit_date <= l.contract_end_date)
       AND (
         l.contract_end_date IS NULL
         OR l.contract_end_date >= (v_hoje - 1)
         OR (l.ponto_liberado_ate IS NOT NULL AND l.ponto_liberado_ate >= v_hoje)
       )
  ) THEN
    RAISE EXCEPTION 'O prazo para lançar o ponto deste contrato já passou. Fale com o RH.';
  END IF;

  DELETE FROM nutritionist_visits WHERE id = p_id AND employee_id = uid;
END$$;

GRANT EXECUTE ON FUNCTION portal_delete_visit(text, uuid) TO anon;

NOTIFY pgrst, 'reload schema';
