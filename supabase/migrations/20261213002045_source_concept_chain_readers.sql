-- Applied and verified read-only on 2026-12-12 in approved production project apbmaxmpvkaltywewlsh.
-- Recorded version 20261213002045; originally prepared as 20261212233933.
-- Add separate read-only Admin access for text-only concept chains. Existing
-- caption-chain readers, source claims, assignments, tables and RLS are unchanged.
-- Depends on the existing private.source_require_admin() guard, canonical chain
-- tables, and shared public.ai_models registry. Does not execute any chain.
begin;

create function private.admin_get_source_concept_chain(p_chain_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  chain jsonb;
begin
  perform private.source_require_admin();
  select jsonb_build_object(
    'id', c.id, 'name', c.name, 'description', c.description, 'revision', c.revision,
    'steps', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id, 'position', s.position, 'title', s.title, 'prompt', s.prompt,
        'model_id', s.model_id, 'model', s.model, 'include_image', s.include_image,
        'output_type', s.output_type, 'enabled', s.enabled
      ) order by s.position)
      from public.prompt_chain_steps s where s.chain_id = c.id and s.enabled
    ), '[]'::jsonb)
  ) into chain
  from public.prompt_chains c where c.id = p_chain_id;
  if chain is null then raise exception 'Chain unavailable' using errcode = 'P0002'; end if;

  if jsonb_array_length(chain->'steps') not between 1 and 20
    or exists (
      select 1 from public.prompt_chain_steps s
      left join public.ai_models m on m.id = s.model_id
      where s.chain_id = p_chain_id and s.enabled
        and (s.include_image is distinct from false or s.output_type is distinct from 'text'
          or s.model_id is null or m.id is null)
    ) then
    raise exception 'Choose a text-only concept chain with 1–20 active steps and registered models'
      using errcode = '22023';
  end if;
  return chain;
end;
$$;

create function public.admin_get_source_concept_chain(p_chain_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.admin_get_source_concept_chain(p_chain_id);
$$;

create function private.admin_list_source_concept_chains()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.source_require_admin();
  return jsonb_build_object('chains', coalesce((
    select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'revision', c.revision)
      order by c.name, c.id)
    from public.prompt_chains c
    where (select count(*) from public.prompt_chain_steps s
      where s.chain_id = c.id and s.enabled) between 1 and 20
      and not exists (
        select 1 from public.prompt_chain_steps s
        left join public.ai_models m on m.id = s.model_id
        where s.chain_id = c.id and s.enabled
          and (s.include_image is distinct from false or s.output_type is distinct from 'text'
            or s.model_id is null or m.id is null)
      )
  ), '[]'::jsonb));
end;
$$;

create function public.admin_list_source_concept_chains()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.admin_list_source_concept_chains();
$$;

revoke all on function private.admin_get_source_concept_chain(uuid),
  public.admin_get_source_concept_chain(uuid), private.admin_list_source_concept_chains(),
  public.admin_list_source_concept_chains() from public, anon, service_role;
grant execute on function private.admin_get_source_concept_chain(uuid),
  public.admin_get_source_concept_chain(uuid), private.admin_list_source_concept_chains(),
  public.admin_list_source_concept_chains() to authenticated;

commit;
