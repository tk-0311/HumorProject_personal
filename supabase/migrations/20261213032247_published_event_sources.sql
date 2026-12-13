-- APPLIED / VERIFIED 2026-12-12 (America/New_York), production apbmaxmpvkaltywewlsh.
-- Applied after explicit user approval of the published event-title/link read projection.
-- This creates one bounded public read projection. It writes no attribution,
-- source, caption, publication, user, keyword, image or other application row.
begin;

-- Source publication receipts and snapshots are deliberately private/Admin-only.
-- A single narrow public definer avoids granting anonymous private-schema usage
-- or exposing full source rows, model prompts, draft options or reviewer data.
create function public.published_event_sources(p_generation_ids uuid[])
returns table(generation_id uuid, title text, url text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_generation_ids is null or cardinality(p_generation_ids) > 100 then
    raise exception 'Choose up to one hundred distinct published caption IDs' using errcode = '22023';
  end if;
  -- PostgreSQL's normal empty array has no dimension/lower-bound metadata.
  if cardinality(p_generation_ids) = 0 then return; end if;
  if array_ndims(p_generation_ids) is distinct from 1 or array_lower(p_generation_ids, 1) is distinct from 1
    or exists (select 1 from unnest(p_generation_ids) input_id where input_id is null)
    or (select count(distinct input_id) from unnest(p_generation_ids) input_id) <> cardinality(p_generation_ids) then
    raise exception 'Choose up to one hundred distinct published caption IDs' using errcode = '22023';
  end if;

  return query
  with requested as (
    -- Existing generation rows are the public publication boundary. A missing
    -- or deleted generation never reveals a retained source snapshot by itself.
    select g.id as event_generation_id
    from public.ai_generations g where g.id = any(p_generation_ids)
  ), published_snapshots as (
    -- Every selected caption in a multi-choice publication has its own receipt.
    select wanted.event_generation_id, d.source_snapshot as event_snapshot,
      r.created_at as event_published_at, d.id as event_job_id, 0 as event_path
    from requested wanted
    join private.source_concept_publications r on r.generation_id = wanted.event_generation_id
    join public.source_concept_drafts d on d.id = r.draft_id and d.status = 'published'

    union all

    -- Earlier single-choice publications predate receipt rows. Do not invent a
    -- fallback association for a job that already has authoritative receipts.
    select wanted.event_generation_id, d.source_snapshot, d.updated_at, d.id, 1
    from requested wanted
    join public.source_concept_drafts d on d.published_generation_id = wanted.event_generation_id
      and d.status = 'published'
    where not exists (select 1 from private.source_concept_publications recorded where recorded.draft_id = d.id)

    union all

    -- Legacy caption drafts published through the original source flow keep
    -- the same event snapshot on their published source job.
    select wanted.event_generation_id, j.source_snapshot, j.updated_at, j.id, 2
    from requested wanted
    join public.source_meme_jobs j on j.published_generation_id = wanted.event_generation_id
      and j.status = 'published'
  ), valid_events as (
    select published.event_generation_id,
      btrim(published.event_snapshot->>'title') as event_title,
      published.event_snapshot->>'url' as event_url,
      published.event_published_at, published.event_job_id, published.event_path
    from published_snapshots published
    where published.event_snapshot->>'kind' = 'event'
      and jsonb_typeof(published.event_snapshot->'title') = 'string'
      and char_length(btrim(published.event_snapshot->>'title')) between 1 and 500
      and published.event_snapshot->>'title' ~ '[^[:space:]]'
      and jsonb_typeof(published.event_snapshot->'url') = 'string'
      and char_length(published.event_snapshot->>'url') between 1 and 2048
      and published.event_snapshot->>'url' ~ '^https://events\.columbia\.edu/[^[:space:][:cntrl:]#\\]*$'
  ), unique_events as (
    -- Canonical caption deduplication can associate one generation with several
    -- published events. Preserve every distinct URL; for repeated associations
    -- choose the earliest recorded publication's title deterministically.
    select distinct on (valid.event_generation_id, valid.event_url)
      valid.event_generation_id, valid.event_title, valid.event_url
    from valid_events valid
    order by valid.event_generation_id, valid.event_url, valid.event_published_at,
      valid.event_job_id, valid.event_path, valid.event_title
  )
  select event.event_generation_id, event.event_title, event.event_url
  from unique_events event order by event.event_generation_id, event.event_url;
end;
$$;
revoke all on function public.published_event_sources(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.published_event_sources(uuid[]) to anon, authenticated;

commit;
