-- Applied to production apbmaxmpvkaltywewlsh as migration 20261213094125.
-- Replaces only the existing private comment reader; preserves signature and ACLs.
-- Needs review means at least one open user report. Never-reported comments remain
-- available under All comments with report_count = 0 and needs_review = false.
begin;

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_proc p
    where p.oid = pg_catalog.to_regprocedure('private.admin_list_caption_comments(text,text,integer,integer,uuid)')
      and pg_catalog.md5(p.prosrc) = 'c2a88fd8bea4efcd1dcb8a11bfc43910'
  ) then
    raise exception 'Comment reader changed; refresh this proposal before applying.' using errcode = '40001';
  end if;
end;
$$;

create or replace function private.admin_list_caption_comments(
  p_filter text default 'needs_review', p_query text default '', p_limit integer default 25,
  p_offset integer default 0, p_generation_id uuid default null
) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_query text := lower(btrim(coalesce(p_query, '')));
  v_result jsonb;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Admin access required.' using errcode = '42501';
  end if;
  if p_filter is null or p_filter not in ('needs_review', 'all')
    or p_limit is null or p_limit < 1 or p_limit > 100
    or p_offset is null or p_offset < 0 or p_offset > 100000
    or char_length(v_query) > 200 then
    raise exception 'Invalid comment filters.' using errcode = '22023';
  end if;

  with report_counts as materialized (
    select r.target_id, count(*)::integer as report_count,
      (count(*) filter (where r.status = 'needs_review'))::integer as open_report_count
    from private.content_reports r
    where r.target_type = 'comment'
    group by r.target_id
  ), filtered as materialized (
    select c.id, c.generation_id, c.content, c.created_at, c.user_id as author_id,
      coalesce(p.username::text, 'Unknown user') as author_name,
      g.caption as meme_caption, g.image_path,
      (coalesce(reports.open_report_count, 0) > 0) as needs_review,
      coalesce(reports.report_count, 0) as report_count,
      coalesce(reports.open_report_count, 0) as open_report_count,
      rv.reviewed_at, rv.reviewed_by
    from public.caption_comments c
    join public.ai_generations g on g.id = c.generation_id
    left join public.profiles p on p.user_id = c.user_id
    left join private.caption_comment_reviews rv on rv.comment_id = c.id
    left join report_counts reports on reports.target_id = c.id
    where (p_generation_id is null or c.generation_id = p_generation_id)
      and (p_filter = 'all' or coalesce(reports.open_report_count, 0) > 0)
      and (v_query = '' or strpos(lower(concat_ws(' ', c.id::text, c.content,
        c.generation_id::text, g.caption, p.username::text)), v_query) > 0)
  ), page as (
    select * from filtered order by created_at desc, id desc limit p_limit offset p_offset
  )
  select jsonb_build_object(
    'items', coalesce((select jsonb_agg(to_jsonb(page) order by created_at desc, id desc) from page), '[]'::jsonb),
    'total', (select count(*) from filtered), 'limit', p_limit, 'offset', p_offset,
    'has_more', (select count(*) from filtered) > p_offset + p_limit
  ) into v_result;
  return v_result;
end;
$$;

commit;
