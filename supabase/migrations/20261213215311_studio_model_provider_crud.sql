-- Applied 2026-12-13 to shared Supabase project apbmaxmpvkaltywewlsh.
-- Adds provider and model management, plus a guarded row-locking lookup for
-- the canonical chain save to serialize model selection with catalog edits.
begin;

set local lock_timeout = '5s';

create table public.ai_model_providers (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  provider text not null check (provider in ('gemini', 'openai', 'grok', 'anthropic', 'openai_compatible')),
  api_base_url text,
  catalog_revision bigint not null default 1 check (catalog_revision > 0),
  constraint ai_model_providers_api_base_url_check check (
    (provider <> 'openai_compatible' and api_base_url is null)
    or (provider = 'openai_compatible' and api_base_url is not null
      and char_length(api_base_url) <= 500
      and api_base_url ~ '^https://[^/@?#[:space:]]+(/[^?#[:space:]]*)?$')
  )
);
create unique index ai_model_providers_endpoint_key
  on public.ai_model_providers (provider, coalesce(api_base_url, ''));

alter table public.ai_model_providers enable row level security;
revoke all on public.ai_model_providers from public, anon, authenticated, service_role;
grant select on public.ai_model_providers to authenticated;
create policy ai_model_providers_studio_read on public.ai_model_providers
  for select to authenticated using ((select public.prompt_studio_is_superadmin()));

-- Keep the existing catalog columns and keep all of the original model IDs,
-- credentials, defaults and chain links. Block concurrent legacy inserts until
-- the backfill and the compatibility trigger are both in place.
alter table public.ai_models
  add column provider_id uuid,
  add column catalog_revision bigint not null default 1 check (catalog_revision > 0);

insert into public.ai_model_providers (name, provider)
values ('Google Gemini', 'gemini'), ('OpenAI', 'openai'), ('Grok (xAI)', 'grok'), ('Anthropic', 'anthropic');

insert into public.ai_model_providers (name, provider, api_base_url)
select distinct left(substr(api_base_url, 9), 80), provider, api_base_url
from public.ai_models where provider = 'openai_compatible';

update public.ai_models m set provider_id = p.id
from public.ai_model_providers p
where p.provider = m.provider and p.api_base_url is not distinct from m.api_base_url;

alter table public.ai_models
  alter column provider_id set not null,
  add constraint ai_models_provider_id_fkey foreign key (provider_id)
    references public.ai_model_providers (id) on delete restrict;
create index ai_models_provider_id_idx on public.ai_models (provider_id);

create function private.bind_ai_model_provider()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  selected_provider public.ai_model_providers%rowtype;
  provider_name text;
begin
  if tg_op = 'UPDATE' then
    new.catalog_revision := old.catalog_revision + 1;
    if (new.provider_id, new.provider, new.api_base_url)
      is not distinct from (old.provider_id, old.provider, old.api_base_url) then
      return new;
    end if;
  else
    new.catalog_revision := 1;
  end if;

  if tg_op = 'INSERT' and new.provider_id is null then
    -- HP Admin Panel still creates models using provider type and endpoint.
    -- Its existing INSERT RLS policy continues to govern the model write.
    if auth.uid() is not null and not coalesce(public.is_admin(), false) then
      raise exception 'Admin access required' using errcode = '42501';
    end if;
    select p.* into selected_provider from public.ai_model_providers p
    where p.provider = new.provider and p.api_base_url is not distinct from new.api_base_url
    for share;
    if not found then
      provider_name := case new.provider
        when 'gemini' then 'Google Gemini'
        when 'openai' then 'OpenAI'
        when 'grok' then 'Grok (xAI)'
        when 'anthropic' then 'Anthropic'
        else left(substr(new.api_base_url, 9), 80)
      end;
      -- The conflict path handles a concurrent registration of this identity.
      -- It acquires a lock without overwriting the provider's display name.
      insert into public.ai_model_providers as p (name, provider, api_base_url)
      values (provider_name, new.provider, new.api_base_url)
      on conflict (provider, (coalesce(api_base_url, ''))) do update set name = p.name
      returning p.* into selected_provider;
    end if;
    new.provider_id := selected_provider.id;
  else
    select p.* into selected_provider from public.ai_model_providers p
    where p.id = new.provider_id for share;
  end if;

  if selected_provider.id is null then
    raise exception 'Provider not found' using errcode = '23503';
  end if;
  if (new.provider, new.api_base_url) is distinct from (selected_provider.provider, selected_provider.api_base_url) then
    raise exception 'The model adapter and API endpoint must match its provider' using errcode = '22023';
  end if;
  return new;
end;
$$;

revoke all on function private.bind_ai_model_provider() from public, anon, authenticated, service_role;
create trigger bind_ai_model_provider
before insert or update on public.ai_models for each row execute function private.bind_ai_model_provider();

create function private.prompt_studio_mutate_model_catalog(
  p_resource text, p_action text, p_id uuid, p_revision bigint, p_values jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  selected_provider public.ai_model_providers%rowtype;
  selected_model public.ai_models%rowtype;
  entry_name text;
  adapter text;
  endpoint text;
  endpoint_host text;
  model_slug text;
  model_key text;
  has_key_input boolean;
  identity_changed boolean := false;
begin
  if auth.uid() is null or not coalesce(public.prompt_studio_is_superadmin(), false) then
    raise exception 'Superadmin access required' using errcode = '42501';
  end if;

  if p_resource is null or p_resource not in ('model', 'provider')
    or p_action is null or p_action not in ('create', 'update', 'delete')
    or p_id is null or jsonb_typeof(p_values) is distinct from 'object'
    or pg_column_size(p_values) > 12000
    or (p_action <> 'create' and (p_revision is null or p_revision < 1))
    or (p_action = 'delete' and p_values <> '{}'::jsonb) then
    raise exception 'Invalid catalog request' using errcode = '22023';
  end if;

  if p_action <> 'delete' then
    entry_name := btrim(p_values->>'name');
    if jsonb_typeof(p_values->'name') is distinct from 'string'
      or char_length(entry_name) not between 1 and 80 then
      raise exception 'Enter a name of 1–80 characters' using errcode = '22023';
    end if;
  end if;

  if p_resource = 'provider' then
    if p_action <> 'create' then
      -- Serialize changes and deletion with models acquiring FOR SHARE.
      select p.* into selected_provider from public.ai_model_providers p
      where p.id = p_id for update;
      if not found then raise exception 'Provider not found' using errcode = 'P0002'; end if;
      if p_revision is distinct from selected_provider.catalog_revision then
        raise exception 'Provider changed. Reload the catalog and try again' using errcode = '40001';
      end if;
    end if;

    if p_action = 'delete' then
      delete from public.ai_model_providers where id = p_id;
      return jsonb_build_object('id', p_id);
    end if;

    adapter := p_values->>'provider';
    endpoint := nullif(btrim(p_values->>'api_base_url'), '');
    if (p_values - array['name', 'provider', 'api_base_url']) <> '{}'::jsonb
      or jsonb_typeof(p_values->'provider') is distinct from 'string'
      or coalesce(jsonb_typeof(p_values->'api_base_url'), 'null') not in ('string', 'null')
      or adapter not in ('gemini', 'openai', 'grok', 'anthropic', 'openai_compatible') then
      raise exception 'Choose a supported provider adapter' using errcode = '22023';
    end if;

    if p_action = 'create'
      or (adapter, endpoint) is distinct from (selected_provider.provider, selected_provider.api_base_url) then
      if adapter = 'openai_compatible' then
        endpoint_host := split_part(substr(endpoint, 9), '/', 1);
        if endpoint is null or char_length(endpoint) > 500
          or endpoint !~ '^https://[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+(/[^?#[:space:]]*)?$'
          or strpos(endpoint, chr(92)) > 0
          or endpoint_host ~* '\.(localhost|local|internal|test|invalid|example|0x[0-9a-f]*|[0-9]+)$'
          or endpoint ~ '/chat/completions/?$' then
          raise exception 'Enter a public HTTPS base URL without credentials or /chat/completions'
            using errcode = '22023';
        end if;
        endpoint := 'https://' || lower(endpoint_host)
          || rtrim(substr(endpoint, 9 + char_length(endpoint_host)), '/');
      elsif endpoint is not null then
        raise exception 'Custom endpoints require the OpenAI-compatible adapter' using errcode = '22023';
      end if;
    end if;

    if p_action = 'create' then
      insert into public.ai_model_providers (id, name, provider, api_base_url)
      values (p_id, entry_name, adapter, endpoint) returning * into selected_provider;
    else
      if (adapter, endpoint) is distinct from (selected_provider.provider, selected_provider.api_base_url)
        and exists (select 1 from public.ai_models where provider_id = p_id) then
        raise exception 'Move or delete this provider’s models before changing its adapter or API endpoint'
          using errcode = '23503';
      end if;
      update public.ai_model_providers
      set name = entry_name, provider = adapter, api_base_url = endpoint, catalog_revision = catalog_revision + 1
      where id = p_id returning * into selected_provider;
    end if;

    return jsonb_build_object('id', selected_provider.id, 'name', selected_provider.name,
      'provider', selected_provider.provider, 'api_base_url', selected_provider.api_base_url,
      'catalog_revision', selected_provider.catalog_revision);
  end if;

  if p_action <> 'delete' then
    model_slug := btrim(p_values->>'model_id');
    has_key_input := p_values ? 'encrypted_api_key';
    model_key := p_values->>'encrypted_api_key';
    if (p_values - array['name', 'model_id', 'provider_id', 'provider_revision', 'encrypted_api_key']) <> '{}'::jsonb
      or jsonb_typeof(p_values->'model_id') is distinct from 'string'
      or char_length(model_slug) not between 1 and 100
      or model_slug !~ '^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$' or strpos(model_slug, '://') > 0
      or jsonb_typeof(p_values->'provider_id') is distinct from 'string'
      or jsonb_typeof(p_values->'provider_revision') is distinct from 'number'
      or coalesce(jsonb_typeof(p_values->'encrypted_api_key'), 'null') not in ('string', 'null') then
      raise exception 'Enter a valid model ID, provider and credential' using errcode = '22023';
    end if;

    -- Lock the provider first, in the same order as provider deletion and its
    -- foreign-key check. Hold its identity through model credential storage.
    select p.* into selected_provider from public.ai_model_providers p
    where p.id = (p_values->>'provider_id')::uuid for share;
    if not found then raise exception 'Provider not found' using errcode = 'P0002'; end if;
    if (p_values->>'provider_revision')::bigint is distinct from selected_provider.catalog_revision then
      raise exception 'Provider changed. Reload the catalog and try again' using errcode = '40001';
    end if;
    if selected_provider.provider = 'gemini' and model_slug !~ '^gemini-[a-zA-Z0-9.-]+$' then
      raise exception 'Gemini model IDs must start with gemini-' using errcode = '22023';
    end if;
  end if;

  if p_action <> 'create' then
    -- The model lock serializes with foreign-key checks during chain saves
    -- and with existing Admin Panel key rotations.
    select m.* into selected_model from public.ai_models m where m.id = p_id for update;
    if not found then raise exception 'Model not found' using errcode = 'P0002'; end if;
    if p_revision is distinct from selected_model.catalog_revision then
      raise exception 'Model changed. Reload the catalog and try again' using errcode = '40001';
    end if;
  end if;

  if p_action <> 'delete' then
    identity_changed := p_action = 'update'
      and (selected_provider.provider, selected_provider.api_base_url, model_slug)
        is distinct from (selected_model.provider, selected_model.api_base_url, selected_model.model_id);
    if identity_changed and selected_model.encrypted_api_key is not null
      and (not has_key_input or model_key = selected_model.encrypted_api_key) then
      raise exception 'Replace or remove the saved credential before changing the model identity'
        using errcode = '22023';
    end if;
    if p_action = 'update' and not has_key_input then
      model_key := selected_model.encrypted_api_key;
    end if;
    if selected_provider.provider = 'openai_compatible' and model_key is null then
      raise exception 'An API key is required for this provider' using errcode = '22023';
    end if;
  end if;

  if (p_action = 'delete' or identity_changed) and (
    exists (select 1 from public.prompt_chain_steps s where s.model_id = p_id
      or (s.model_id is null and selected_model.provider = 'gemini' and s.model = selected_model.model_id))
    or exists (select 1 from public.ai_caption_prompt_chain_steps s where s.model_id = p_id)
    or exists (select 1 from public.ai_model_defaults d where d.model_id = p_id)
  ) then
    raise exception 'Reassign this model’s saved chain steps or legacy defaults before changing its identity or deleting it'
      using errcode = '23503';
  end if;

  if p_action = 'delete' then
    delete from public.ai_models where id = p_id;
    return jsonb_build_object('id', p_id);
  elsif p_action = 'create' then
    insert into public.ai_models (id, name, model_id, provider_id, provider, api_base_url, encrypted_api_key)
    values (p_id, entry_name, model_slug, selected_provider.id, selected_provider.provider,
      selected_provider.api_base_url, model_key)
    returning * into selected_model;
  else
    update public.ai_models set name = entry_name, model_id = model_slug, provider_id = selected_provider.id,
      provider = selected_provider.provider, api_base_url = selected_provider.api_base_url, encrypted_api_key = model_key
    where id = p_id returning * into selected_model;
  end if;

  return jsonb_build_object('id', selected_model.id, 'name', selected_model.name,
    'model_id', selected_model.model_id, 'provider_id', selected_model.provider_id,
    'provider', selected_model.provider, 'api_base_url', selected_model.api_base_url,
    'has_api_key', selected_model.has_api_key, 'catalog_revision', selected_model.catalog_revision);
end;
$$;

create function public.prompt_studio_mutate_model_catalog(
  p_resource text, p_action text, p_id uuid, p_revision bigint, p_values jsonb
) returns jsonb language sql security invoker set search_path = '' as $$
  select private.prompt_studio_mutate_model_catalog(p_resource, p_action, p_id, p_revision, p_values);
$$;

revoke all on function private.prompt_studio_mutate_model_catalog(text, text, uuid, bigint, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function public.prompt_studio_mutate_model_catalog(text, text, uuid, bigint, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function private.prompt_studio_mutate_model_catalog(text, text, uuid, bigint, jsonb) to authenticated;
grant execute on function public.prompt_studio_mutate_model_catalog(text, text, uuid, bigint, jsonb) to authenticated;

create function private.lock_prompt_chain_model(p_model_id uuid, p_legacy_slug text)
returns table (id uuid, model_id text, provider text, api_base_url text)
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not coalesce(public.prompt_studio_is_superadmin(), false) then
    raise exception 'Superadmin access required' using errcode = '42501';
  end if;

  -- Row-locking SELECT requires the table's UPDATE policy. Keep the lookup
  -- narrow without giving Studio operators direct model UPDATE permissions.
  if p_model_id is not null then
    return query select m.id, m.model_id, m.provider, m.api_base_url
      from public.ai_models m where m.id = p_model_id for key share of m;
  else
    return query select m.id, m.model_id, m.provider, m.api_base_url
      from public.ai_models m where m.provider = 'gemini' and m.model_id = p_legacy_slug
        and m.api_base_url is null for key share of m;
  end if;
end;
$$;

revoke all on function private.lock_prompt_chain_model(uuid, text) from public, anon, authenticated, service_role;
grant execute on function private.lock_prompt_chain_model(uuid, text) to authenticated;

-- Preserve the current invoker, grants, and assignment/revision checks from
-- app-chain-selection.sql. Only model resolution needs to change.
create or replace function public.save_prompt_chain(p_id uuid, p_revision integer, p_name text, p_description text, p_steps jsonb)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  saved_id uuid;
  current_revision integer;
  step jsonb;
  selected_id uuid;
  selected_slug text;
  selected_adapter text;
  selected_endpoint text;
  resolved jsonb := '[]'::jsonb;
begin
  if not public.prompt_studio_is_superadmin() then raise exception 'Superadmin required' using errcode='42501'; end if;
  if p_steps is null or jsonb_typeof(p_steps) <> 'array' or jsonb_array_length(p_steps) not between 1 and 20 then raise exception 'A chain needs 1-20 steps' using errcode='22023'; end if;
  -- Lock the catalog identity until the chain step is installed. Earlier
  -- clients can still supply a Gemini slug or only a registered model ID.
  for step in select value from jsonb_array_elements(p_steps) loop
    if step ? 'enabled' and jsonb_typeof(step->'enabled') <> 'boolean' then raise exception 'Invalid enabled flag' using errcode='22023'; end if;
    select m.id, m.model_id, m.provider, m.api_base_url
      into selected_id, selected_slug, selected_adapter, selected_endpoint
      from private.lock_prompt_chain_model(nullif(step->>'model_id', '')::uuid, step->>'model') m;
    if selected_id is null then raise exception 'Choose a registered model' using errcode='22023'; end if;
    if (step ? 'provider' and (step->>'provider', step->>'model') is distinct from (selected_adapter, selected_slug))
      or (step ? 'api_base_url' and step->>'api_base_url' is distinct from selected_endpoint) then
      raise exception 'The selected model changed. Reload the catalog before saving'
        using errcode = '40001', detail = 'prompt_studio_model_changed';
    end if;
    resolved := resolved || jsonb_build_array(step || jsonb_build_object('model_id',selected_id,'model',selected_slug));
  end loop;
  if not exists(select 1 from jsonb_array_elements(resolved) s where coalesce((s->>'enabled')::boolean,true)) then raise exception 'Enable at least one step' using errcode='22023'; end if;
  if p_id is null then
    insert into public.prompt_chains(name,description,created_by) values(btrim(p_name),btrim(p_description),auth.uid()) returning id into saved_id;
  else
    select revision into current_revision from public.prompt_chains where id=p_id for update;
    if not found then raise exception 'Chain not found' using errcode='P0002'; end if;
    if p_revision is distinct from current_revision then raise exception 'Chain has changed' using errcode='40001'; end if;
    -- Recheck assignment constraints after the chain lock; activation may have committed while this save waited.
    if exists(select 1 from public.prompt_chain_assignments where chain_id=p_id) and (
      exists(select 1 from jsonb_array_elements(resolved) s where coalesce((s->>'enabled')::boolean,true) and s->>'output_type' is distinct from 'text')
      or not coalesce((select (s->>'include_image')::boolean from jsonb_array_elements(resolved) with ordinality x(s,n) where coalesce((s->>'enabled')::boolean,true) order by n limit 1),false))
    then raise exception 'Assigned caption chains need a photo on the first active step and text outputs' using errcode='22023'; end if;
    saved_id := p_id;
    update public.prompt_chains set name=btrim(p_name),description=btrim(p_description),revision=revision+1,updated_at=now() where id=saved_id;
    delete from public.prompt_chain_steps where chain_id=saved_id;
  end if;
  insert into public.prompt_chain_steps(id,chain_id,position,title,prompt,model,model_id,include_image,output_type,enabled)
  select (s.value->>'id')::uuid,saved_id,(s.ordinality-1)::integer,btrim(s.value->>'title'),btrim(s.value->>'prompt'),s.value->>'model',(s.value->>'model_id')::uuid,(s.value->>'include_image')::boolean,s.value->>'output_type',coalesce((s.value->>'enabled')::boolean,true)
  from jsonb_array_elements(resolved) with ordinality s(value,ordinality);
  return saved_id;
end;
$$;

commit;
