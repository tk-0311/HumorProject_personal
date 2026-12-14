begin;

create function private.admin_source_image_recent_usage(p_image_ids uuid[])
returns table (image_id uuid, use_count integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.source_require_admin();

  if p_image_ids is null or cardinality(p_image_ids) > 100
    or (cardinality(p_image_ids) > 0 and (array_ndims(p_image_ids) is distinct from 1 or array_lower(p_image_ids, 1) is distinct from 1))
    or exists (select 1 from unnest(p_image_ids) as requested(id) where requested.id is null)
    or (select count(distinct requested.id) from unnest(p_image_ids) as requested(id)) <> cardinality(p_image_ids) then
    raise exception 'Choose up to one hundred distinct source image IDs' using errcode = '22023';
  end if;

  if cardinality(p_image_ids) = 0 then return; end if;

  return query
    with requested as (
      select candidate.id, candidate.position
      from unnest(p_image_ids) with ordinality as candidate(id, position)
    ), recent_use as (
      -- One draft can contain multiple captions for the same image.
      select r.id, count(distinct d.id)::integer as draft_count
      from public.source_concept_drafts as d
      cross join lateral jsonb_array_elements(d.options) as choice(option)
      join requested as r on lower(choice.option->>'image_id') = r.id::text
      where d.status in ('draft_ready', 'published')
        and d.last_attempt_at >= now() - interval '168 hours'
        and d.last_attempt_at <= now()
      group by r.id
    )
    select r.id, coalesce(u.draft_count, 0)
    from requested as r
    left join recent_use as u on u.id = r.id
    order by r.position;
end;
$$;

create function public.admin_source_image_recent_usage(p_image_ids uuid[])
returns table (image_id uuid, use_count integer)
language sql stable security invoker set search_path = '' as $$
  select usage.image_id, usage.use_count
  from private.admin_source_image_recent_usage(p_image_ids) as usage;
$$;

revoke all on function private.admin_source_image_recent_usage(uuid[]), public.admin_source_image_recent_usage(uuid[])
  from public, anon, authenticated, service_role;
grant execute on function private.admin_source_image_recent_usage(uuid[]), public.admin_source_image_recent_usage(uuid[])
  to authenticated;

commit;
