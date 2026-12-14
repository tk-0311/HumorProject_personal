-- APPLIED / VERIFIED 2026-12-13 (America/New_York), production apbmaxmpvkaltywewlsh.
-- Applied after explicit approval for the private view and two public readers.
-- Expose only public meme IDs and the title/link/type of their published sources.
begin;

create view private.published_campus_source_links with (security_invoker = true) as
with published as (
  select r.generation_id, d.source_snapshot, r.created_at as published_at, d.id as job_id, 0 as publication_path
  from private.source_concept_publications r
  join public.source_concept_drafts d on d.id = r.draft_id and d.status = 'published'

  union all

  -- Single-choice publications predate receipts. A draft with receipts always
  -- uses its individual receipts, even if a generation was later deleted.
  select d.published_generation_id, d.source_snapshot, d.updated_at, d.id, 1
  from public.source_concept_drafts d
  where d.status = 'published' and d.published_generation_id is not null
    and not exists (select 1 from private.source_concept_publications r where r.draft_id = d.id)

  union all

  select j.published_generation_id, j.source_snapshot, j.updated_at, j.id, 2
  from public.source_meme_jobs j
  where j.status = 'published' and j.published_generation_id is not null
), links as (
  select p.generation_id, p.source_snapshot->>'kind' as kind,
    btrim(p.source_snapshot->>'title') as title, p.source_snapshot->>'url' as url,
    p.published_at, p.job_id, p.publication_path
  from published p
  where jsonb_typeof(p.source_snapshot->'title') = 'string'
    and jsonb_typeof(p.source_snapshot->'url') = 'string'
)
select l.generation_id, l.kind, l.title, l.url, l.published_at, l.job_id, l.publication_path
from links l
where char_length(l.title) between 1 and 500 and l.title ~ '[^[:space:]]'
  and char_length(l.url) between 1 and 2048 and l.url !~ '[[:space:][:cntrl:]#]'
  and position(chr(92) in l.url) = 0
  and (
    (l.kind = 'event' and l.url ~ '^https://events[.]columbia[.]edu/')
    or (l.kind = 'article' and l.url ~ '^https://(www[.])?columbiaspectator[.]com/news/[0-9]{4}/[0-9]{2}/[0-9]{2}/[^/?]+/$')
  );

revoke all on private.published_campus_source_links from public, anon, authenticated, service_role;

create function public.published_campus_sources(p_generation_ids uuid[])
returns table(generation_id uuid, kind text, title text, url text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_generation_ids is null or cardinality(p_generation_ids) > 100 then
    raise exception 'Choose up to one hundred distinct published caption IDs' using errcode = '22023';
  end if;
  if cardinality(p_generation_ids) = 0 then return; end if;
  if array_ndims(p_generation_ids) is distinct from 1 or array_lower(p_generation_ids, 1) is distinct from 1
    or exists (select 1 from unnest(p_generation_ids) input_id where input_id is null)
    or (select count(distinct input_id) from unnest(p_generation_ids) input_id) <> cardinality(p_generation_ids) then
    raise exception 'Choose up to one hundred distinct published caption IDs' using errcode = '22023';
  end if;

  return query
  -- A publication can reuse a generation. Keep each distinct source URL and
  -- choose the earliest recorded title deterministically for repeat links.
  select distinct on (l.generation_id, l.kind, l.url) l.generation_id, l.kind, l.title, l.url
  from private.published_campus_source_links l
  join public.ai_generations g on g.id = l.generation_id
  where g.id = any(p_generation_ids)
  order by l.generation_id, l.kind, l.url, l.published_at, l.job_id, l.publication_path, l.title;
end;
$$;

create function public.personal_campus_caption_feed(
  p_kind text,
  p_keyword_ids uuid[],
  p_text_query text,
  p_style text,
  p_from timestamptz,
  p_to timestamptz,
  p_limit integer,
  p_offset integer
)
returns table(id uuid)
language plpgsql stable security definer set search_path = '' as $$
declare
  text_query tsquery;
begin
  if p_kind is null or p_kind not in ('campus', 'news', 'events')
    or p_keyword_ids is null or cardinality(p_keyword_ids) > 500
    or coalesce(array_ndims(p_keyword_ids), 1) <> 1 or coalesce(array_lower(p_keyword_ids, 1), 1) <> 1
    or (select count(distinct requested.id) from unnest(p_keyword_ids) as requested(id)) <> cardinality(p_keyword_ids)
    or (cardinality(p_keyword_ids) > 0 and (
      select count(*) from public.meme_keywords k where k.id = any(p_keyword_ids) and k.active
    ) <> cardinality(p_keyword_ids))
    or (p_text_query is not null and (char_length(btrim(p_text_query)) = 0 or char_length(p_text_query) > 512))
    or (p_style is not null and p_style not in ('dry', 'wholesome', 'absurd'))
    or (p_from is not null and p_to is not null and p_from > p_to)
    or p_limit is null or p_limit not between 1 and 31
    or p_offset is null or p_offset not between 0 and 119988 then
    raise exception 'Invalid campus meme search filters' using errcode = '22023';
  end if;

  text_query := websearch_to_tsquery('english', p_text_query);
  return query
  select g.id
  from public.ai_generations g
  where (p_style is null or g.style = p_style)
    and (p_from is null or g.created_at >= p_from)
    and (p_to is null or g.created_at <= p_to)
    and exists (
      select 1 from private.published_campus_source_links l
      where l.generation_id = g.id and (p_kind = 'campus'
        or (p_kind = 'news' and l.kind = 'article')
        or (p_kind = 'events' and l.kind = 'event'))
    )
    and (
      -- Match the existing topic search for either keyword mode.
      case when cardinality(p_keyword_ids) = 0 then
        text_query is null or to_tsvector('english', g.caption) @@ text_query
          or to_tsvector('english', g.situation) @@ text_query
      else
        to_tsvector('english', coalesce(g.caption, '') || ' ' || coalesce(g.situation, '')) @@ text_query
          or exists (
            select 1 from public.meme_keyword_assignments a
            join public.meme_keywords k on k.id = a.keyword_id
            where a.generation_id = g.id and a.keyword_id = any(p_keyword_ids) and k.active
          )
      end
    )
  order by g.created_at desc, g.id desc
  limit p_limit offset p_offset;
end;
$$;

revoke all on function public.published_campus_sources(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.published_campus_sources(uuid[]) to anon, authenticated;

revoke all on function public.personal_campus_caption_feed(text, uuid[], text, text, timestamptz, timestamptz, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.personal_campus_caption_feed(text, uuid[], text, text, timestamptz, timestamptz, integer, integer)
  to anon, authenticated;

commit;
