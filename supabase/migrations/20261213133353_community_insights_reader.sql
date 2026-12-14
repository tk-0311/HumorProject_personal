-- Applied production migration 20261213133353 in apbmaxmpvkaltywewlsh.
-- Two Admin-guarded read-only functions; approved and verified 2026-12-13.
-- No tables, existing records, content policies, Auth or Storage data changed.
begin;

create function private.get_admin_community_insights(
  p_window text default 'all', p_meme_filter text default 'all',
  p_min_votes integer default 0, p_query text default '',
  p_limit integer default 25, p_offset integer default 0
) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_now timestamptz := statement_timestamp();
  v_since timestamptz;
  v_query text := lower(btrim(coalesce(p_query, '')));
  v_result jsonb;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Admin access required.' using errcode = '42501';
  end if;
  if p_window is null or p_window not in ('all', '7d', '30d')
    or p_meme_filter is null or p_meme_filter not in ('all', 'without_votes')
    or p_min_votes is null or p_min_votes not in (0, 5)
    or p_limit is null or p_limit < 1 or p_limit > 100
    or p_offset is null or p_offset < 0 or p_offset > 100000
    or char_length(v_query) > 200 then
    raise exception 'Invalid insight filters.' using errcode = '22023';
  end if;
  v_since := case p_window when '7d' then v_now - interval '7 days'
    when '30d' then v_now - interval '30 days' else null end;

  -- The selected window is the publication cohort, never an action-history
  -- claim based on mutable/deletable vote timestamps. Every count below uses
  -- this same statement snapshot and the entire selected cohort.
  with cohort_posts as materialized (
    select g.id, g.user_id, btrim(g.caption) as caption, g.style, g.created_at, g.image_path,
      coalesce(p.username::text, 'Community member') as author_name
    from public.ai_generations g
    left join public.profiles p on p.user_id = g.user_id
    where g.created_at <= v_now and (v_since is null or g.created_at >= v_since)
  ), cohort_votes as materialized (
    select v.generation_id, v.user_id, v.value
    from public.caption_votes v join cohort_posts g on g.id = v.generation_id
  ), cohort_comments as materialized (
    select c.generation_id, c.user_id
    from public.caption_comments c join cohort_posts g on g.id = c.generation_id
  ), vote_counts as materialized (
    select generation_id,
      count(*) filter (where value = 1) as likes,
      count(*) filter (where value = -1) as dislikes,
      count(*) as votes
    from cohort_votes group by generation_id
  ), comment_counts as materialized (
    select generation_id, count(*) as comments
    from cohort_comments group by generation_id
  ), cohort as materialized (
    -- One row per published meme prevents vote/comment join multiplication.
    select g.*, coalesce(v.likes, 0) as likes, coalesce(v.dislikes, 0) as dislikes,
      coalesce(v.votes, 0) as votes, coalesce(c.comments, 0) as comments,
      round(100.0 * v.likes / nullif(v.votes, 0), 1) as approval
    from cohort_posts g
    left join vote_counts v on v.generation_id = g.id
    left join comment_counts c on c.generation_id = g.id
  ), totals as (
    select count(*) as memes, coalesce(sum(likes), 0) as likes,
      coalesce(sum(dislikes), 0) as dislikes, coalesce(sum(votes), 0) as votes,
      coalesce(sum(comments), 0) as comments,
      coalesce(max(votes), 0) as max_votes,
      count(*) filter (where votes >= 5) as five_votes,
      count(*) filter (where votes > 0) as with_votes,
      count(*) filter (where comments > 0) as with_comments
    from cohort
  ), meme_rows as materialized (
    select id, caption, style, created_at, author_name, image_path,
      likes, dislikes, votes, approval, comments
    from cohort
  ), featured as (
    select * from meme_rows
    order by votes desc, approval desc nulls last, created_at desc, id desc limit 3
  ), filtered_memes as materialized (
    select * from meme_rows
    where (p_meme_filter = 'all' or votes = 0) and votes >= p_min_votes
      and (v_query = '' or strpos(lower(concat_ws(' ', id::text, caption, author_name)), v_query) > 0)
  ), meme_page as (
    select * from filtered_memes
    order by votes desc, approval desc nulls last, created_at desc, id desc
    limit p_limit offset p_offset
  ), style_metrics as (
    select style_names.style, count(g.id) as memes,
      coalesce(sum(g.likes), 0) as likes, coalesce(sum(g.dislikes), 0) as dislikes,
      coalesce(sum(g.votes), 0) as votes, coalesce(sum(g.comments), 0) as comments,
      round(100.0 * sum(g.likes) / nullif(sum(g.votes), 0), 1) as approval
    from (values ('dry'), ('absurd'), ('wholesome')) style_names(style)
    left join cohort g on g.style = style_names.style
    group by style_names.style
  ), cohort_keywords as materialized (
    select a.generation_id, a.keyword_id
    from public.meme_keyword_assignments a join cohort g on g.id = a.generation_id
  ), topic_metrics as (
    -- Inactive and zero-assignment catalog entries remain visible. A meme can
    -- contribute to several topics, never several times within the same topic.
    select k.id as keyword_id, k.name, k.active, k.sort_order,
      count(g.id) as memes, coalesce(sum(g.likes), 0) as likes,
      coalesce(sum(g.dislikes), 0) as dislikes, coalesce(sum(g.votes), 0) as votes,
      coalesce(sum(g.comments), 0) as comments,
      round(100.0 * sum(g.likes) / nullif(sum(g.votes), 0), 1) as approval
    from public.meme_keywords k
    left join cohort_keywords a on a.keyword_id = k.id
    left join cohort g on g.id = a.generation_id
    group by k.id, k.name, k.active, k.sort_order
  ), source_candidates as materialized (
    -- Authoritative multi-choice receipts use the saved job's identity,
    -- revision/name and source purpose. Current assignments are not evidence.
    select r.generation_id, d.chain_id, d.chain_revision,
      left(coalesce(nullif(btrim(d.chain_snapshot->>'name'), ''), 'Unnamed prompt'), 100) as chain_name,
      case d.source_snapshot->>'kind' when 'article' then 'news' else 'event' end as purpose,
      r.created_at as linked_at, 0 as source_path
    from private.source_concept_publications r
    join public.source_concept_drafts d on d.id = r.draft_id and d.status = 'published'
    join cohort g on g.id = r.generation_id
    where d.source_snapshot->>'kind' in ('article', 'event')

    union all

    -- Jobs without authoritative multi-choice receipts retain the earlier
    -- single-choice publication. Do not invent an association when receipts exist.
    select d.published_generation_id, d.chain_id, d.chain_revision,
      left(coalesce(nullif(btrim(d.chain_snapshot->>'name'), ''), 'Unnamed prompt'), 100),
      case d.source_snapshot->>'kind' when 'article' then 'news' else 'event' end,
      d.updated_at, 1
    from public.source_concept_drafts d
    join cohort g on g.id = d.published_generation_id
    where d.status = 'published' and d.source_snapshot->>'kind' in ('article', 'event')
      and not exists (select 1 from private.source_concept_publications r where r.draft_id = d.id)

    union all

    select j.published_generation_id, j.chain_id, j.chain_revision,
      left(coalesce(nullif(btrim(j.chain_snapshot->>'name'), ''), 'Unnamed prompt'), 100),
      case j.source_snapshot->>'kind' when 'article' then 'news' else 'event' end,
      j.updated_at, 2
    from public.source_meme_jobs j
    join cohort g on g.id = j.published_generation_id
    where j.status = 'published' and j.source_snapshot->>'kind' in ('article', 'event')
  ), source_tuples as materialized (
    select distinct on (generation_id, chain_id, chain_revision, purpose)
      generation_id, chain_id, chain_revision, chain_name, purpose, linked_at
    from source_candidates
    where chain_id is not null and chain_revision > 0
    order by generation_id, chain_id, chain_revision, purpose, source_path, linked_at, chain_name
  ), canonical_links as materialized (
    select m.generation_id, m.chain_id, m.chain_revision,
      left(coalesce(nullif(btrim(m.chain_name), ''), 'Unnamed prompt'), 100) as chain_name,
      m.created_at as linked_at
    from public.prompt_chain_published_media m
    join cohort g on g.id = m.generation_id
    where m.chain_id is not null and m.chain_revision > 0
  ), attribution_candidates as (
    select m.generation_id, m.chain_id, m.chain_revision, m.chain_name,
      coalesce(s.purpose, 'general') as purpose, m.linked_at, 0 as path
    from canonical_links m
    left join source_tuples s on s.generation_id = m.generation_id
      and s.chain_id = m.chain_id and s.chain_revision = m.chain_revision

    union all

    select s.generation_id, s.chain_id, s.chain_revision, s.chain_name,
      s.purpose, s.linked_at, 1
    from source_tuples s
    where not exists (select 1 from canonical_links m where m.generation_id = s.generation_id
      and m.chain_id = s.chain_id and m.chain_revision = s.chain_revision)
  ), attribution as materialized (
    select distinct on (generation_id, chain_id, chain_revision, purpose)
      generation_id, chain_id, chain_revision, chain_name, purpose, linked_at
    from attribution_candidates
    order by generation_id, chain_id, chain_revision, purpose, path, linked_at, chain_name
  ), prompt_metrics as (
    select a.chain_id,
      (array_agg(a.chain_name order by a.linked_at desc, a.chain_name, a.generation_id))[1] as chain_name,
      a.chain_revision as revision, a.purpose,
      count(*) as memes, sum(g.likes) as likes, sum(g.dislikes) as dislikes,
      sum(g.votes) as votes, sum(g.comments) as comments,
      round(100.0 * sum(g.likes) / nullif(sum(g.votes), 0), 1) as approval
    from attribution a join cohort g on g.id = a.generation_id
    group by a.chain_id, a.chain_revision, a.purpose
  ), voter_ids as materialized (
    select distinct user_id from cohort_votes
  ), commenter_ids as materialized (
    select distinct user_id from cohort_comments
  ), creator_ids as materialized (
    select distinct user_id from cohort_posts
  ), participant_ids as (
    select user_id from voter_ids union select user_id from commenter_ids
    union select user_id from creator_ids
  ), coverage_counts as (
    select (select count(distinct generation_id) from cohort_keywords) as keyword_memes,
      (select count(distinct generation_id) from attribution) as attributed_memes
  )
  select jsonb_build_object(
    'generated_at', v_now, 'window', p_window, 'window_since', v_since,
    'totals', jsonb_build_object(
      'published_memes', t.memes, 'likes', t.likes, 'dislikes', t.dislikes, 'votes', t.votes,
      'approval', round(100.0 * t.likes / nullif(t.votes, 0), 1),
      'distinct_voters', (select count(*) from voter_ids), 'total_comments', t.comments,
      'distinct_commenters', (select count(*) from commenter_ids),
      'publishing_creators', (select count(*) from creator_ids),
      'max_votes', t.max_votes, 'memes_with_five_votes', t.five_votes
    ),
    'coverage', jsonb_build_object(
      'memes_with_votes', t.with_votes, 'memes_without_votes', t.memes - t.with_votes,
      'feedback_percent', round(100.0 * t.with_votes / nullif(t.memes, 0), 1),
      'memes_with_comments', t.with_comments,
      'keyword_memes', coverage.keyword_memes,
      'keyword_percent', round(100.0 * coverage.keyword_memes / nullif(t.memes, 0), 1),
      'attributed_memes', coverage.attributed_memes,
      'unattributed_memes', t.memes - coverage.attributed_memes,
      'attributed_percent', round(100.0 * coverage.attributed_memes / nullif(t.memes, 0), 1)
    ),
    'featured_memes', coalesce((select jsonb_agg(to_jsonb(f) order by f.votes desc,
      f.approval desc nulls last, f.created_at desc, f.id desc) from featured f), '[]'::jsonb),
    'memes', jsonb_build_object(
      'items', coalesce((select jsonb_agg(to_jsonb(m) order by m.votes desc,
        m.approval desc nulls last, m.created_at desc, m.id desc) from meme_page m), '[]'::jsonb),
      'total', (select count(*) from filtered_memes), 'limit', p_limit, 'offset', p_offset,
      'has_more', (select count(*) from filtered_memes) > p_offset + p_limit
    ),
    'styles', coalesce((select jsonb_agg(to_jsonb(s) order by s.style) from style_metrics s), '[]'::jsonb),
    'topics', coalesce((select jsonb_agg(to_jsonb(k) - 'sort_order' order by k.sort_order, k.name, k.keyword_id)
      from topic_metrics k), '[]'::jsonb),
    'prompts', coalesce((select jsonb_agg(to_jsonb(p) order by p.purpose, p.chain_name, p.chain_id, p.revision desc)
      from prompt_metrics p), '[]'::jsonb),
    'people', jsonb_build_object(
      'voters', (select count(*) from voter_ids), 'commenters', (select count(*) from commenter_ids),
      'creators', (select count(*) from creator_ids), 'participants', (select count(*) from participant_ids),
      'voter_commenter_overlap', (select count(*) from voter_ids v join commenter_ids c using (user_id)),
      'registered_profiles', (select count(*) from public.profiles)
    )
  ) into v_result
  from totals t cross join coverage_counts coverage;
  return v_result;
end;
$$;

create function public.get_admin_community_insights(
  p_window text default 'all', p_meme_filter text default 'all',
  p_min_votes integer default 0, p_query text default '',
  p_limit integer default 25, p_offset integer default 0
) returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.get_admin_community_insights(p_window, p_meme_filter,
  p_min_votes, p_query, p_limit, p_offset); $$;

revoke all on function private.get_admin_community_insights(text, text, integer, text, integer, integer)
  from public, anon, authenticated, service_role;
revoke all on function public.get_admin_community_insights(text, text, integer, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function private.get_admin_community_insights(text, text, integer, text, integer, integer) to authenticated;
grant execute on function public.get_admin_community_insights(text, text, integer, text, integer, integer) to authenticated;

commit;
