-- Applied to production apbmaxmpvkaltywewlsh as migration 20261213092349.
-- Approved reporting/review setup; read-only verification completed 2026-12-13.
-- Adds reporting and review only; does not hide, edit, or delete community content.
begin;

create table private.content_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid references auth.users(id) on delete set null,
  target_type text not null check (target_type in ('meme', 'comment')),
  target_id uuid not null,
  generation_id uuid not null,
  reason text not null check (reason in (
    'spam', 'harassment', 'hate', 'sexual_content', 'violence', 'misinformation', 'other'
  )),
  details text not null default '' check (char_length(details) <= 1000),
  target_content text not null check (char_length(target_content) between 1 and 1000),
  meme_caption text not null check (char_length(meme_caption) between 1 and 280),
  image_path text check (image_path is null or char_length(image_path) <= 200),
  status text not null default 'needs_review' check (status in ('needs_review', 'reviewed')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete set null,
  review_note text not null default '' check (char_length(review_note) <= 1000),
  constraint content_reports_reporter_target_key unique (reporter_id, target_type, target_id),
  constraint content_reports_review_state check (
    (status = 'needs_review' and reviewed_at is null and reviewed_by is null and review_note = '')
    or (status = 'reviewed' and reviewed_at is not null)
  ),
  constraint content_reports_meme_target check (target_type <> 'meme' or target_id = generation_id)
);

comment on table private.content_reports is
  'Private report evidence and review receipts. Target IDs intentionally have no content FK so deleted targets retain evidence. Never expose to ordinary users.';

create index content_reports_open_target_idx
  on private.content_reports (target_type, target_id, created_at desc, id desc)
  where status = 'needs_review';
create index content_reports_queue_idx
  on private.content_reports (status, created_at desc, id desc);
create index content_reports_created_idx
  on private.content_reports (created_at desc, id desc);
create index content_reports_reporter_created_idx
  on private.content_reports (reporter_id, created_at desc);
create index content_reports_generation_idx
  on private.content_reports (generation_id, created_at desc, id desc);
create index content_reports_reviewer_idx
  on private.content_reports (reviewed_by) where reviewed_by is not null;

create table private.caption_comment_reviews (
  comment_id uuid primary key references public.caption_comments(id) on delete cascade,
  reviewed_at timestamptz not null,
  reviewed_by uuid references auth.users(id) on delete set null
);
create index caption_comment_reviews_reviewer_idx
  on private.caption_comment_reviews (reviewed_by) where reviewed_by is not null;
create index caption_comments_admin_created_idx
  on public.caption_comments (created_at desc, id desc);

alter table private.content_reports enable row level security;
alter table private.caption_comment_reviews enable row level security;
revoke all on table private.content_reports, private.caption_comment_reviews
  from public, anon, authenticated, service_role;

create function private.submit_content_report(
  p_target_type text, p_target_id uuid, p_reason text, p_details text default ''
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_details text := btrim(coalesce(p_details, ''));
  v_generation_id uuid;
  v_caption text;
  v_content text;
  v_image_path text;
  v_report private.content_reports%rowtype;
  v_now timestamptz;
begin
  if v_actor is null then
    raise exception 'Sign in to report content.' using errcode = '42501';
  end if;
  if p_target_type is null or p_target_type not in ('meme', 'comment') or p_target_id is null
    or p_reason is null or p_reason not in (
      'spam', 'harassment', 'hate', 'sexual_content', 'violence', 'misinformation', 'other'
    ) or char_length(v_details) > 1000 then
    raise exception 'Invalid report.' using errcode = '22023';
  end if;

  -- All submissions acquire the user lock before the target lock. Reviews never
  -- acquire a user lock, so concurrent targets cannot invert this lock order.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('content-report-user:' || v_actor::text, 0)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('content-report-target:' || p_target_type || ':' || p_target_id::text, 0)
  );

  select * into v_report from private.content_reports
    where reporter_id = v_actor and target_type = p_target_type and target_id = p_target_id;
  if found then
    return jsonb_build_object('id', v_report.id, 'status', v_report.status, 'already_reported', true);
  end if;

  v_now := clock_timestamp();
  if (select count(*) from private.content_reports
      where reporter_id = v_actor and created_at > v_now - interval '1 hour') >= 10 then
    raise exception 'Reporting limit reached. Try again later.' using errcode = '54000';
  end if;

  if p_target_type = 'meme' then
    select g.id, btrim(g.caption), btrim(g.caption), g.image_path
      into v_generation_id, v_caption, v_content, v_image_path
      from public.ai_generations g where g.id = p_target_id for key share;
    if not found then
      raise exception 'This meme is no longer available.' using errcode = 'P0002';
    end if;
  else
    select c.generation_id into v_generation_id
      from public.caption_comments c where c.id = p_target_id;
    if not found then
      raise exception 'This comment is no longer available.' using errcode = 'P0002';
    end if;
    -- Parent before child matches the order of a generation cascade deletion.
    select btrim(g.caption), g.image_path into v_caption, v_image_path
      from public.ai_generations g where g.id = v_generation_id for key share;
    if not found then
      raise exception 'This meme is no longer available.' using errcode = 'P0002';
    end if;
    select btrim(c.content) into v_content from public.caption_comments c
      where c.id = p_target_id and c.generation_id = v_generation_id for key share;
    if not found then
      raise exception 'This comment is no longer available.' using errcode = 'P0002';
    end if;
  end if;

  insert into private.content_reports (
    reporter_id, target_type, target_id, generation_id, reason, details,
    target_content, meme_caption, image_path, created_at
  ) values (
    v_actor, p_target_type, p_target_id, v_generation_id, p_reason, v_details,
    v_content, v_caption, v_image_path, v_now
  ) returning * into v_report;

  return jsonb_build_object('id', v_report.id, 'status', v_report.status, 'already_reported', false);
end;
$$;

create function public.submit_content_report(
  p_target_type text, p_target_id uuid, p_reason text, p_details text default ''
) returns jsonb language sql security invoker set search_path = ''
as $$ select private.submit_content_report(p_target_type, p_target_id, p_reason, p_details); $$;

create function private.admin_list_caption_comments(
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

  with filtered as materialized (
    select c.id, c.generation_id, c.content, c.created_at, c.user_id as author_id,
      coalesce(p.username::text, 'Unknown user') as author_name,
      g.caption as meme_caption, g.image_path,
      (rv.comment_id is null or reports.open_report_count > 0) as needs_review,
      reports.open_report_count, rv.reviewed_at, rv.reviewed_by
    from public.caption_comments c
    join public.ai_generations g on g.id = c.generation_id
    left join public.profiles p on p.user_id = c.user_id
    left join private.caption_comment_reviews rv on rv.comment_id = c.id
    cross join lateral (
      select count(*)::integer as open_report_count from private.content_reports r
      where r.target_type = 'comment' and r.target_id = c.id and r.status = 'needs_review'
    ) reports
    where (p_generation_id is null or c.generation_id = p_generation_id)
      and (p_filter = 'all' or rv.comment_id is null or reports.open_report_count > 0)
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

create function public.admin_list_caption_comments(
  p_filter text default 'needs_review', p_query text default '', p_limit integer default 25,
  p_offset integer default 0, p_generation_id uuid default null
) returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.admin_list_caption_comments(p_filter, p_query, p_limit, p_offset, p_generation_id); $$;

create function private.admin_review_caption_comment(p_comment_id uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_review private.caption_comment_reviews%rowtype;
  v_now timestamptz;
  v_resolved integer;
begin
  if v_actor is null or not public.is_admin() then
    raise exception 'Admin access required.' using errcode = '42501';
  end if;
  if p_comment_id is null then
    raise exception 'Invalid comment.' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('content-report-target:comment:' || p_comment_id::text, 0)
  );
  perform 1 from public.caption_comments where id = p_comment_id for key share;
  if not found then
    raise exception 'This comment is no longer available.' using errcode = 'P0002';
  end if;

  select * into v_review from private.caption_comment_reviews where comment_id = p_comment_id;
  if found and not exists (
    select 1 from private.content_reports
    where target_type = 'comment' and target_id = p_comment_id and status = 'needs_review'
  ) then
    return jsonb_build_object('id', p_comment_id, 'reviewed_at', v_review.reviewed_at,
      'reviewed_by', v_review.reviewed_by, 'resolved_reports', 0);
  end if;

  v_now := clock_timestamp();
  insert into private.caption_comment_reviews(comment_id, reviewed_at, reviewed_by)
    values (p_comment_id, v_now, v_actor)
    on conflict (comment_id) do update set reviewed_at = excluded.reviewed_at,
      reviewed_by = excluded.reviewed_by;
  update private.content_reports set status = 'reviewed', reviewed_at = v_now,
    reviewed_by = v_actor, review_note = ''
    where target_type = 'comment' and target_id = p_comment_id and status = 'needs_review';
  get diagnostics v_resolved = row_count;
  return jsonb_build_object('id', p_comment_id, 'reviewed_at', v_now,
    'reviewed_by', v_actor, 'resolved_reports', v_resolved);
end;
$$;

create function public.admin_review_caption_comment(p_comment_id uuid)
returns jsonb language sql security invoker set search_path = ''
as $$ select private.admin_review_caption_comment(p_comment_id); $$;

create function private.admin_list_content_reports(
  p_filter text default 'needs_review', p_target_type text default 'all',
  p_query text default '', p_limit integer default 25, p_offset integer default 0,
  p_generation_id uuid default null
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
    or p_target_type is null or p_target_type not in ('all', 'meme', 'comment')
    or p_limit is null or p_limit < 1 or p_limit > 100
    or p_offset is null or p_offset < 0 or p_offset > 100000
    or char_length(v_query) > 200 then
    raise exception 'Invalid report filters.' using errcode = '22023';
  end if;

  with filtered as materialized (
    select r.id, r.target_type, r.target_id, r.generation_id, r.reason, r.details,
      r.status, r.created_at, r.reporter_id,
      case when r.reporter_id is null then 'Deleted account'
        else coalesce(reporter.username::text, 'Unknown user') end as reporter_name,
      r.target_content, r.meme_caption, r.image_path,
      case when r.target_type = 'meme' then g.id is not null
        else c.id is not null and g.id is not null end as target_available,
      r.reviewed_at, r.reviewed_by,
      case when r.reviewed_at is null then null when r.reviewed_by is null then 'Deleted account'
        else coalesce(reviewer.username::text, 'Unknown user') end as reviewer_name,
      r.review_note
    from private.content_reports r
    left join public.profiles reporter on reporter.user_id = r.reporter_id
    left join public.profiles reviewer on reviewer.user_id = r.reviewed_by
    left join public.ai_generations g on g.id = r.generation_id
    left join public.caption_comments c on r.target_type = 'comment' and c.id = r.target_id
      and c.generation_id = r.generation_id
    where (p_filter = 'all' or r.status = 'needs_review')
      and (p_target_type = 'all' or r.target_type = p_target_type)
      and (p_generation_id is null or r.generation_id = p_generation_id)
      and (v_query = '' or strpos(lower(concat_ws(' ', r.id::text, r.target_id::text,
        r.generation_id::text, r.target_content, r.meme_caption, r.reason, r.details,
        reporter.username::text)), v_query) > 0)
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

create function public.admin_list_content_reports(
  p_filter text default 'needs_review', p_target_type text default 'all',
  p_query text default '', p_limit integer default 25, p_offset integer default 0,
  p_generation_id uuid default null
) returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.admin_list_content_reports(p_filter, p_target_type, p_query, p_limit, p_offset, p_generation_id); $$;

create function private.admin_review_content_report(p_report_id uuid, p_review_note text default '')
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_note text := btrim(coalesce(p_review_note, ''));
  v_report private.content_reports%rowtype;
  v_now timestamptz;
  v_resolved integer;
begin
  if v_actor is null or not public.is_admin() then
    raise exception 'Admin access required.' using errcode = '42501';
  end if;
  if p_report_id is null or char_length(v_note) > 1000 then
    raise exception 'Invalid report review.' using errcode = '22023';
  end if;
  select * into v_report from private.content_reports where id = p_report_id;
  if not found then
    raise exception 'Report not found.' using errcode = 'P0002';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('content-report-target:' || v_report.target_type || ':' || v_report.target_id::text, 0)
  );
  select * into v_report from private.content_reports where id = p_report_id for update;
  if not found then
    raise exception 'Report not found.' using errcode = 'P0002';
  end if;
  if v_report.status = 'reviewed' then
    return jsonb_build_object('id', v_report.id, 'status', v_report.status,
      'reviewed_at', v_report.reviewed_at, 'reviewed_by', v_report.reviewed_by, 'resolved_reports', 0);
  end if;

  v_now := clock_timestamp();
  if v_report.target_type = 'comment' then
    perform 1 from public.caption_comments where id = v_report.target_id for key share;
    if found then
      insert into private.caption_comment_reviews(comment_id, reviewed_at, reviewed_by)
        values (v_report.target_id, v_now, v_actor)
        on conflict (comment_id) do update set reviewed_at = excluded.reviewed_at,
          reviewed_by = excluded.reviewed_by;
    end if;
  end if;
  update private.content_reports set status = 'reviewed', reviewed_at = v_now,
    reviewed_by = v_actor, review_note = v_note
    where target_type = v_report.target_type and target_id = v_report.target_id and status = 'needs_review';
  get diagnostics v_resolved = row_count;
  return jsonb_build_object('id', v_report.id, 'status', 'reviewed', 'reviewed_at', v_now,
    'reviewed_by', v_actor, 'resolved_reports', v_resolved);
end;
$$;

create function public.admin_review_content_report(p_report_id uuid, p_review_note text default '')
returns jsonb language sql security invoker set search_path = ''
as $$ select private.admin_review_content_report(p_report_id, p_review_note); $$;

revoke all on function private.submit_content_report(text, uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.submit_content_report(text, uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function private.admin_list_caption_comments(text, text, integer, integer, uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_list_caption_comments(text, text, integer, integer, uuid) from public, anon, authenticated, service_role;
revoke all on function private.admin_review_caption_comment(uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_review_caption_comment(uuid) from public, anon, authenticated, service_role;
revoke all on function private.admin_list_content_reports(text, text, text, integer, integer, uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_list_content_reports(text, text, text, integer, integer, uuid) from public, anon, authenticated, service_role;
revoke all on function private.admin_review_content_report(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.admin_review_content_report(uuid, text) from public, anon, authenticated, service_role;

grant execute on function private.submit_content_report(text, uuid, text, text) to authenticated;
grant execute on function public.submit_content_report(text, uuid, text, text) to authenticated;
grant execute on function private.admin_list_caption_comments(text, text, integer, integer, uuid) to authenticated;
grant execute on function public.admin_list_caption_comments(text, text, integer, integer, uuid) to authenticated;
grant execute on function private.admin_review_caption_comment(uuid) to authenticated;
grant execute on function public.admin_review_caption_comment(uuid) to authenticated;
grant execute on function private.admin_list_content_reports(text, text, text, integer, integer, uuid) to authenticated;
grant execute on function public.admin_list_content_reports(text, text, text, integer, integer, uuid) to authenticated;
grant execute on function private.admin_review_content_report(uuid, text) to authenticated;
grant execute on function public.admin_review_content_report(uuid, text) to authenticated;

commit;
