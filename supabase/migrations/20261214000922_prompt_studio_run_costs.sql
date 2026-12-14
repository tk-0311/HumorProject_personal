-- Applied to shared production apbmaxmpvkaltywewlsh as 20261214000922_prompt_studio_run_costs on 2026-12-13 (America/New_York).
-- Token use and standard-rate USD estimates for Prompt Studio and app-chain history.
begin;
set local lock_timeout = '5s';

-- The old definitions come from Studio's prompt-studio.sql and unified-caption-media.sql.
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_proc
    where oid = pg_catalog.to_regprocedure('public.finish_prompt_chain_step(uuid,uuid,jsonb)')
      and not prosecdef and pg_catalog.md5(prosrc) = 'b9f9c9a5639d4e553dce85899c9849ec'
  ) then
    raise exception 'Prompt Studio step writer changed; refresh this proposal before applying.' using errcode = '40001';
  end if;
  if not exists (
    select 1 from pg_catalog.pg_proc
    where oid = pg_catalog.to_regprocedure('public.record_caption_chain_run(text,text,integer,jsonb,text)')
      and prosecdef and pg_catalog.md5(prosrc) = '9fa1ffa3f0ef8180abb9d09f877848db'
  ) then
    raise exception 'Caption response writer changed; refresh this proposal before applying.' using errcode = '40001';
  end if;
end;
$$;

create function private.prompt_studio_is_step_cost(p_cost jsonb)
returns boolean language plpgsql immutable security invoker set search_path = ''
as $$
declare
  token_fields constant text[] := array['inputTokens','cachedInputTokens','outputTokens','reasoningTokens'];
  required_fields constant text[] := token_fields || array['estimatedCostUsd'];
  field text;
  field_value jsonb;
begin
  if p_cost = 'null'::jsonb then return true; end if;
  if jsonb_typeof(p_cost) is distinct from 'object' then return false; end if;
  if not (p_cost ?& required_fields) or p_cost - required_fields <> '{}'::jsonb then return false; end if;

  foreach field in array token_fields loop
    field_value := p_cost->field;
    if field_value = 'null'::jsonb then continue; end if;
    if jsonb_typeof(field_value) <> 'number' or (p_cost->>field) !~ '^(0|[1-9][0-9]{0,15})$'
    then return false; end if;
    if field_value::numeric > 9007199254740991 then return false; end if;
  end loop;

  field_value := p_cost->'estimatedCostUsd';
  if field_value = 'null'::jsonb then return true; end if;
  if jsonb_typeof(field_value) <> 'number' then return false; end if;
  return coalesce(
    field_value::numeric between 0 and 9007199254740991
    and (p_cost->>'cachedInputTokens')::numeric <= (p_cost->>'inputTokens')::numeric
    and p_cost->>'outputTokens' is not null
    and (p_cost->>'reasoningTokens' is null or (p_cost->>'reasoningTokens')::numeric <= (p_cost->>'outputTokens')::numeric),
    false
  );
end;
$$;

revoke all on function private.prompt_studio_is_step_cost(jsonb) from public, anon, authenticated, service_role;
grant execute on function private.prompt_studio_is_step_cost(jsonb) to authenticated;

alter table public.prompt_chain_run_steps
  add column cost_attempt jsonb,
  add constraint prompt_chain_run_steps_cost_attempt_check
  check (case
    when cost_attempt is null then true
    when jsonb_typeof(cost_attempt) <> 'object' then false
    else cost_attempt ?& array['id','position','cost']
      and cost_attempt - array['id','position','cost'] = '{}'::jsonb
      and jsonb_typeof(cost_attempt->'id') = 'string'
      and cost_attempt->>'id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and jsonb_typeof(cost_attempt->'position') = 'number'
      and cost_attempt->>'position' = position::text
      and private.prompt_studio_is_step_cost(cost_attempt->'cost')
  end);

create or replace function public.finish_prompt_chain_step(p_run_id uuid,p_token uuid,p_output jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
declare r public.prompt_chain_runs;
begin
  if not public.prompt_studio_is_superadmin() then raise exception 'Superadmin required' using errcode='42501'; end if;
  select * into r from public.prompt_chain_runs where id=p_run_id for update;
  if not found or r.lease_token is distinct from p_token or r.status <> 'running' then raise exception 'Run lease changed' using errcode='40001'; end if;
  insert into public.prompt_chain_run_steps(run_id,position,title,model,text,media,duration_ms,cost_attempt)
  values(p_run_id,r.next_step,r.steps->r.next_step->>'title',r.steps->r.next_step->>'model',p_output->>'text',p_output->'media',(p_output->>'duration_ms')::integer,nullif(p_output->'cost_attempt','null'::jsonb));
  update public.prompt_chain_runs set next_step=next_step+1,status=case when next_step+1>=jsonb_array_length(steps) then 'completed' else 'running' end,lease_token=null,lease_expires_at=null,updated_at=now() where id=p_run_id;
end;
$$;

CREATE OR REPLACE FUNCTION public.record_caption_chain_run(p_surface text, p_status text, p_duration_ms integer, p_steps jsonb, p_failure_phase text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  caller uuid := auth.uid();
  step jsonb;
  field text;
  step_index integer := 0;
  failed_steps integer := 0;
begin
  if caller is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_surface = 'prompt_studio' and not public.prompt_studio_is_superadmin() then
    raise exception 'Superadmin access required' using errcode = '42501';
  end if;
  if p_surface = 'admin_panel' and not public.is_admin() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if p_surface is null or p_surface not in ('humor_project','admin_panel','prompt_studio')
    or p_status is null or p_status not in ('completed','failed')
    or p_duration_ms is null or p_duration_ms not between 0 and 600000
    or jsonb_typeof(p_steps) is distinct from 'array'
  then raise exception 'Invalid chain response run' using errcode = '22023'; end if;
  if jsonb_array_length(p_steps) not between 1 and 20 or pg_column_size(p_steps) > 2200000
    or (p_status = 'completed' and p_failure_phase is not null)
    or (p_status = 'failed' and (p_failure_phase is null or p_failure_phase not in ('chain_configuration','credentials','provider_request','provider_response','output_validation','unknown')))
  then raise exception 'Invalid chain response run' using errcode = '22023'; end if;

  for step in select value from jsonb_array_elements(p_steps) as entries(value) loop
    step_index := step_index + 1;
    if jsonb_typeof(step) is distinct from 'object'
      or not (step ?& array['index','position','title','model','modelName','provider','includeImage','status','response','durationMs'])
      or (step - array['index','position','title','model','modelName','provider','includeImage','status','response','durationMs','costAttempts']) <> '{}'::jsonb
      or jsonb_typeof(step->'index') is distinct from 'number' or step->>'index' <> step_index::text
      or jsonb_typeof(step->'position') is distinct from 'number' or step->>'position' !~ '^([1-9]|1[0-9]|20)$'
      or jsonb_typeof(step->'title') is distinct from 'string' or char_length(btrim(step->>'title')) not between 1 and 100
      or jsonb_typeof(step->'includeImage') is distinct from 'boolean'
      or jsonb_typeof(step->'status') is distinct from 'string' or step->>'status' not in ('not_run','completed','failed')
      or jsonb_typeof(step->'response') not in ('string','null')
      or char_length(step->>'response') > 100000
    then raise exception 'Invalid chain step response' using errcode = '22023'; end if;
    if step ? 'costAttempts' then
      if jsonb_typeof(step->'costAttempts') is distinct from 'array' then
        raise exception 'Invalid chain step costs' using errcode = '22023';
      end if;
      if jsonb_array_length(step->'costAttempts') >
        (case when step->>'status' = 'not_run' then 0 else 2 end)
        or exists (
          select 1 from jsonb_array_elements(step->'costAttempts') as attempts(cost)
          where not private.prompt_studio_is_step_cost(cost)
        )
      then raise exception 'Invalid chain step costs' using errcode = '22023'; end if;
    end if;
    foreach field in array array['model','modelName','provider'] loop
      if jsonb_typeof(step->field) not in ('string','null')
        or (jsonb_typeof(step->field) = 'string' and char_length(step->>field) not between 1 and 100)
      then raise exception 'Invalid response model metadata' using errcode = '22023'; end if;
    end loop;
    if jsonb_typeof(step->'provider') = 'string' and step->>'provider' not in ('gemini','openai','grok','anthropic','openai_compatible') then
      raise exception 'Invalid response provider' using errcode = '22023';
    end if;
    if jsonb_typeof(step->'durationMs') is distinct from 'null' then
      if jsonb_typeof(step->'durationMs') is distinct from 'number' or step->>'durationMs' !~ '^(0|[1-9][0-9]{0,5})$' then
        raise exception 'Invalid response duration' using errcode = '22023';
      end if;
      if (step->>'durationMs')::integer > 120000 then raise exception 'Invalid response duration' using errcode = '22023'; end if;
    end if;
    if step->>'status' = 'completed' and (jsonb_typeof(step->'response') <> 'string' or jsonb_typeof(step->'durationMs') <> 'number') then
      raise exception 'Completed steps require a response and duration' using errcode = '22023';
    end if;
    if step->>'status' = 'not_run' and (step->'response' <> 'null'::jsonb or step->'durationMs' <> 'null'::jsonb) then
      raise exception 'Unexecuted steps cannot have responses' using errcode = '22023';
    end if;
    if step->>'status' = 'failed' then failed_steps := failed_steps + 1; end if;
    if p_status = 'completed' and step->>'status' <> 'completed' then
      raise exception 'Incomplete chain responses' using errcode = '22023';
    end if;
  end loop;
  if failed_steps > 1 then raise exception 'A sequential chain can fail at one step' using errcode = '22023'; end if;

  insert into public.ai_caption_chain_runs(user_id,surface,status,duration_ms,step_count,steps,failure_phase)
  values(caller,p_surface,p_status,p_duration_ms,step_index,p_steps,p_failure_phase);
end;
$function$;

commit;
