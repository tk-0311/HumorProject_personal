begin;

-- Return only the active catalog fields needed by Personal's browse controls.
create function public.personal_list_meme_keywords()
returns table(id uuid, name text, sort_order integer)
language sql stable security definer set search_path = '' as $$
  select k.id, k.name, k.sort_order
  from public.meme_keywords k
  where k.active
  order by k.sort_order, k.id;
$$;
revoke all on function public.personal_list_meme_keywords() from public, anon, authenticated;
grant execute on function public.personal_list_meme_keywords() to anon, authenticated;

-- Return matching published IDs only; the app fetches its existing public projection.
-- Keyword filters are ORed, and a selected legacy text topic is an independent OR match.
create function public.personal_keyword_caption_feed(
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
begin
  if p_keyword_ids is null
    or cardinality(p_keyword_ids) > 500
    or coalesce(array_ndims(p_keyword_ids), 1) <> 1
    or coalesce(array_lower(p_keyword_ids, 1), 1) <> 1
    or array_position(p_keyword_ids, null) is not null
    or (select count(distinct requested.id) from unnest(p_keyword_ids) as requested(id)) <> cardinality(p_keyword_ids)
    or (cardinality(p_keyword_ids) = 0 and p_text_query is null)
    or (cardinality(p_keyword_ids) > 0 and (
      select count(*) from public.meme_keywords k
      where k.id = any(p_keyword_ids) and k.active
    ) <> cardinality(p_keyword_ids))
    or (p_text_query is not null and (char_length(btrim(p_text_query)) = 0 or char_length(p_text_query) > 512))
    or (p_style is not null and p_style not in ('dry', 'wholesome', 'absurd'))
    or (p_from is not null and p_to is not null and p_from > p_to)
    or p_limit is null or p_limit not between 1 and 31
    or p_offset is null or p_offset not between 0 and 300000 then
    raise exception 'Invalid meme search filters' using errcode = '22023';
  end if;

  return query
    select g.id
    from public.ai_generations g
    where (p_style is null or g.style = p_style)
      and (p_from is null or g.created_at >= p_from)
      and (p_to is null or g.created_at <= p_to)
      and (
        (cardinality(p_keyword_ids) > 0 and exists (
          select 1
          from public.meme_keyword_assignments a
          join public.meme_keywords k on k.id = a.keyword_id
          where a.generation_id = g.id
            and a.keyword_id = any(p_keyword_ids)
            and k.active
        ))
        or (
          p_text_query is not null
          and to_tsvector('english', coalesce(g.caption, '') || ' ' || coalesce(g.situation, ''))
            @@ websearch_to_tsquery('english', p_text_query)
        )
      )
    order by g.created_at desc, g.id desc
    limit p_limit offset p_offset;
end;
$$;
revoke all on function public.personal_keyword_caption_feed(uuid[], text, text, timestamptz, timestamptz, integer, integer) from public, anon, authenticated;
grant execute on function public.personal_keyword_caption_feed(uuid[], text, text, timestamptz, timestamptz, integer, integer) to anon, authenticated;

commit;