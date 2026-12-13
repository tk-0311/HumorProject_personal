-- PROPOSED / UNAPPLIED: shared project apbmaxmpvkaltywewlsh.
-- Source preparation only. No accounts, allowlist members, source rows, drafts,
-- images or publications are seeded. Apply only after explicit target approval.
begin;

create table private.source_ingestors (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table private.source_ingestors enable row level security;
revoke all on private.source_ingestors from public, anon, authenticated;

create table public.source_items (
  id uuid primary key default gen_random_uuid(),
  source_key text not null unique check (char_length(source_key) between 1 and 512),
  kind text not null check (kind in ('article', 'event')),
  title text not null check (char_length(btrim(title)) between 1 and 500),
  body text not null check (char_length(btrim(body)) between 1 and 50000),
  url text not null check (char_length(url) between 1 and 2048),
  image_urls jsonb not null default '[]'::jsonb
    check (jsonb_typeof(image_urls) = 'array' and jsonb_array_length(image_urls) <= 40),
  published_at timestamptz,
  published_on date,
  starts_at timestamptz,
  ends_at timestamptz,
  location text not null default '' check (char_length(location) <= 1000),
  event_status text not null default '' check (char_length(event_status) <= 40),
  source_updated_at timestamptz,
  scraped_at timestamptz not null,
  content_hash text not null check (content_hash ~ '^[a-f0-9]{64}$'),
  revision integer not null default 1 check (revision > 0),
  status text not null default 'available' check (status in ('available', 'skipped')),
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null,
  updated_at timestamptz not null default now(),
  constraint source_items_dates check (
    (kind = 'article' and (published_at is not null or published_on is not null)
      and not (published_at is not null and published_on is not null)
      and starts_at is null and ends_at is null)
    or (kind = 'event' and starts_at is not null and published_at is null
      and published_on is null and (ends_at is null or ends_at >= starts_at))
  )
);
create index source_items_event_window_idx on public.source_items(starts_at, id) where kind = 'event';
create index source_items_article_window_idx on public.source_items(published_at desc, id) where kind = 'article';
create index source_items_page_idx on public.source_items(first_seen_at desc, id desc);
alter table public.source_items enable row level security;
revoke all on public.source_items from public, anon, authenticated;
grant select on public.source_items to authenticated;
create policy source_items_admin_read on public.source_items for select to authenticated
  using ((select public.is_admin()));

create table public.source_meme_jobs (
  id uuid primary key default gen_random_uuid(),
  source_item_id uuid not null references public.source_items(id) on delete restrict,
  generation_number integer not null check (generation_number > 0),
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  source_hash text not null check (source_hash ~ '^[a-f0-9]{64}$'),
  source_snapshot jsonb not null check (jsonb_typeof(source_snapshot) = 'object'),
  chain_id uuid not null,
  chain_revision integer not null check (chain_revision > 0),
  chain_snapshot jsonb not null check (jsonb_typeof(chain_snapshot) = 'object'),
  image_id uuid not null,
  image_path text not null check (char_length(image_path) between 1 and 200),
  image_updated_at timestamptz not null,
  status text not null check (status in ('processing', 'draft_ready', 'published', 'failed', 'stale', 'skipped')),
  attempt_count integer not null default 1 check (attempt_count between 1 and 3),
  lease_token uuid,
  lease_expires_at timestamptz,
  error text check (char_length(error) <= 700),
  draft_id uuid references public.caption_drafts(id) on delete set null,
  original_draft_id uuid,
  draft_created_at timestamptz,
  published_generation_id uuid references public.ai_generations(id) on delete set null,
  selected_index integer check (selected_index between 0 and 8),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source_item_id, generation_number),
  unique (draft_id),
  constraint source_meme_jobs_lease check (
    (status = 'processing' and lease_token is not null and lease_expires_at is not null)
    or (status <> 'processing' and lease_expires_at is null)
  )
);
-- Chain/image identities are snapshots, deliberately not FKs to mutable library
-- objects. A selected image is revalidated before saving and publishing a draft.
create index source_meme_jobs_owner_idx on public.source_meme_jobs(owner_user_id, draft_created_at);
create index source_meme_jobs_generation_idx on public.source_meme_jobs(published_generation_id);
create index source_meme_jobs_original_draft_idx on public.source_meme_jobs(original_draft_id);
create index source_meme_jobs_lease_idx on public.source_meme_jobs(lease_expires_at)
  where status = 'processing';
alter table public.source_meme_jobs enable row level security;
revoke all on public.source_meme_jobs from public, anon, authenticated;
grant select on public.source_meme_jobs to authenticated;
create policy source_meme_jobs_admin_read on public.source_meme_jobs for select to authenticated
  using ((select public.is_admin()));

create function private.source_require_admin() returns uuid
language plpgsql stable security invoker set search_path = '' as $$
begin
  if auth.uid() is null or not coalesce((select public.is_admin()), false) then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  return auth.uid();
end; $$;

create function private.source_timestamp(p_value text) returns timestamptz
language plpgsql immutable security invoker set search_path = '' as $$
begin
  if p_value is null or p_value = '' then return null; end if;
  if p_value !~ '^\d{4}-\d{2}-\d{2}T.+(Z|[+-]\d{2}:\d{2})$' then
    raise exception 'Source timestamps need an explicit timezone' using errcode = '22023';
  end if;
  return p_value::timestamptz;
exception when invalid_datetime_format or datetime_field_overflow then
  raise exception 'Invalid source timestamp' using errcode = '22023';
end; $$;

create function private.source_is_eligible(p_source public.source_items) returns boolean
language sql stable security invoker set search_path = '' as $$
  select coalesce(p_source.status = 'available' and case p_source.kind
    when 'event' then p_source.starts_at >= now()
      and p_source.starts_at < ((((now() at time zone 'America/New_York')::date + 7)::timestamp) at time zone 'America/New_York')
      and upper(p_source.event_status) = 'CONFIRMED'
    when 'article' then (p_source.published_at between now() - interval '7 days' and now())
      or (p_source.published_on between (now() at time zone 'America/New_York')::date - 6
        and (now() at time zone 'America/New_York')::date)
    else false end, false);
$$;

create function private.source_image_is_current(p_job public.source_meme_jobs) returns boolean
language sql stable security invoker set search_path = '' as $$
  select exists (select 1 from storage.objects o where o.id = p_job.image_id
    and o.bucket_id = 'caption-images' and o.name = p_job.image_path
    and o.updated_at = p_job.image_updated_at and o.archived_at is null
    and not coalesce(o.is_delete_marker, false))
    and (p_job.status <> 'draft_ready' or exists (select 1 from public.caption_drafts d
      where d.id = p_job.draft_id and d.image_path = p_job.image_path));
$$;

create function private.source_snapshot(p_source public.source_items) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('source_key', p_source.source_key, 'kind', p_source.kind,
    'title', p_source.title, 'body', p_source.body, 'url', p_source.url,
    'image_urls', p_source.image_urls,
    'published_at', to_char(p_source.published_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'published_on', p_source.published_on,
    'starts_at', to_char(p_source.starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'ends_at', to_char(p_source.ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'location', p_source.location, 'event_status', p_source.event_status);
$$;

create function private.source_caption_daily_usage(p_user uuid) returns bigint
language sql stable security invoker set search_path = '' as $$
  select private.caption_draft_daily_usage(p_user) + (select count(distinct j.original_draft_id)
    from public.source_meme_jobs j where j.owner_user_id = p_user
      and j.draft_created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'
      and j.original_draft_id is not null
      and not exists (select 1 from public.caption_drafts d where d.id = j.original_draft_id)
      and not exists (select 1 from private.caption_publication_receipts r where r.draft_id = j.original_draft_id));
$$;

create function private.ingest_source_items(p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid(); item jsonb; value jsonb; incoming public.source_items%rowtype;
  saved public.source_items%rowtype; inserted_id uuid; snapshot jsonb;
  inserted_count integer := 0; updated_count integer := 0;
begin
  if caller is null or not (coalesce((select public.is_admin()), false)
    or exists (select 1 from private.source_ingestors where user_id = caller)) then
    raise exception 'Source ingestion access required' using errcode = '42501';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
    or jsonb_array_length(p_items) not between 1 and 50 or pg_column_size(p_items) > 10000000 then
    raise exception 'Import between 1 and 50 bounded source items' using errcode = '22023';
  end if;
  if (select count(distinct entry->>'source_key') from jsonb_array_elements(p_items) entry) <> jsonb_array_length(p_items) then
    raise exception 'Duplicate or missing source identity in import' using errcode = '22023';
  end if;
  -- Sorted identities give concurrent batches a consistent lock order.
  for item in select entry from jsonb_array_elements(p_items) entry order by entry->>'source_key' loop
    if jsonb_typeof(item) <> 'object' then
      raise exception 'Invalid source item' using errcode = '22023';
    end if;
    foreach value in array array[item->'source_key', item->'kind', item->'title', item->'body', item->'url', item->'scraped_at'] loop
      if jsonb_typeof(value) is distinct from 'string' then
        raise exception 'Missing source text field' using errcode = '22023';
      end if;
    end loop;
    incoming.source_key := item->>'source_key'; incoming.kind := item->>'kind';
    incoming.title := btrim(item->>'title'); incoming.body := btrim(item->>'body'); incoming.url := item->>'url';
    incoming.image_urls := coalesce(item->'image_urls', '[]'::jsonb);
    incoming.published_at := private.source_timestamp(item->>'published_at');
    incoming.published_on := null;
    if nullif(item->>'published_on', '') is not null then
      if item->>'published_on' !~ '^\d{4}-\d{2}-\d{2}$' then
        raise exception 'Invalid publication date' using errcode = '22023';
      end if;
      incoming.published_on := (item->>'published_on')::date;
    end if;
    incoming.starts_at := private.source_timestamp(item->>'starts_at');
    incoming.ends_at := private.source_timestamp(item->>'ends_at');
    incoming.source_updated_at := private.source_timestamp(item->>'source_updated_at');
    incoming.scraped_at := private.source_timestamp(item->>'scraped_at');
    incoming.location := coalesce(item->>'location', '');
    incoming.event_status := upper(coalesce(item->>'event_status', ''));
    incoming.status := 'available';
    if incoming.kind not in ('article', 'event')
      or char_length(incoming.source_key) not between 1 and 512
      or char_length(incoming.title) not between 1 and 500
      or char_length(incoming.body) not between 1 and 50000
      or char_length(incoming.url) not between 1 and 2048
      or char_length(incoming.location) > 1000 or char_length(incoming.event_status) > 40
      or incoming.scraped_at is null or incoming.scraped_at > now() + interval '5 minutes'
      or jsonb_typeof(incoming.image_urls) is distinct from 'array' then
      raise exception 'Invalid bounded source item' using errcode = '22023';
    end if;
    if jsonb_array_length(incoming.image_urls) > 40 then
      raise exception 'Too many source image URLs' using errcode = '22023';
    end if;
    for value in select entry from jsonb_array_elements(incoming.image_urls) entry loop
      if jsonb_typeof(value) <> 'string' or char_length(value #>> '{}') not between 1 and 2048
        or (value #>> '{}') !~ '^https://[^[:space:]]+$' then
        raise exception 'Invalid source image URL' using errcode = '22023';
      end if;
    end loop;
    if incoming.kind = 'article' then
      if incoming.url !~ '^https://(www\.)?columbiaspectator\.com/news/[0-9]{4}/[0-9]{2}/[0-9]{2}/[^/?#[:space:]]+/$'
        or incoming.source_key <> 'story:' || incoming.url
        or (incoming.published_at is null) = (incoming.published_on is null)
        or incoming.starts_at is not null or incoming.ends_at is not null then
        raise exception 'Invalid canonical article identity or date' using errcode = '22023';
      end if;
    elsif incoming.url !~ '^https://events\.columbia\.edu/[^[:space:]]*$'
      or incoming.source_key !~ '^columbia-event:[^[:space:]]+:[^[:space:]]*$'
      or incoming.starts_at is null or incoming.published_at is not null or incoming.published_on is not null
      or (incoming.ends_at is not null and incoming.ends_at < incoming.starts_at) then
      raise exception 'Invalid canonical event identity or date' using errcode = '22023';
    end if;
    snapshot := private.source_snapshot(incoming);
    incoming.content_hash := encode(sha256(convert_to(snapshot::text, 'UTF8')), 'hex');
    inserted_id := null;
    insert into public.source_items(source_key, kind, title, body, url, image_urls, published_at, published_on,
      starts_at, ends_at, location, event_status, source_updated_at, scraped_at, content_hash, last_seen_at)
    values(incoming.source_key, incoming.kind, incoming.title, incoming.body, incoming.url, incoming.image_urls,
      incoming.published_at, incoming.published_on, incoming.starts_at, incoming.ends_at, incoming.location,
      incoming.event_status, incoming.source_updated_at, incoming.scraped_at, incoming.content_hash, incoming.scraped_at)
    on conflict(source_key) do nothing returning id into inserted_id;
    if inserted_id is not null then
      inserted_count := inserted_count + 1;
      continue;
    end if;
    select * into saved from public.source_items where source_key = incoming.source_key for update;
    if incoming.scraped_at < saved.scraped_at then
      continue; -- A delayed artifact must not overwrite a newer source snapshot.
    end if;
    if incoming.content_hash = saved.content_hash then
      update public.source_items set last_seen_at = greatest(last_seen_at, incoming.scraped_at),
        scraped_at = greatest(scraped_at, incoming.scraped_at), source_updated_at = incoming.source_updated_at
        where id = saved.id;
      continue; -- A daily repeat does not revise, unskip or requeue an item.
    end if;
    update public.source_items set kind = incoming.kind, title = incoming.title, body = incoming.body,
      url = incoming.url, image_urls = incoming.image_urls, published_at = incoming.published_at,
      published_on = incoming.published_on, starts_at = incoming.starts_at, ends_at = incoming.ends_at,
      location = incoming.location, event_status = incoming.event_status, source_updated_at = incoming.source_updated_at,
      scraped_at = incoming.scraped_at, content_hash = incoming.content_hash, revision = revision + 1,
      last_seen_at = greatest(last_seen_at, incoming.scraped_at), updated_at = now() where id = saved.id;
    update public.source_meme_jobs set status = 'stale', lease_token = null, lease_expires_at = null,
      error = 'The source changed. Generate again to use the current facts.', updated_at = now()
      where source_item_id = saved.id and status not in ('published', 'skipped', 'stale');
    updated_count := updated_count + 1;
  end loop;
  return jsonb_build_object('inserted', inserted_count, 'updated', updated_count, 'total', jsonb_array_length(p_items));
end; $$;

create function public.ingest_source_items(p_items jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select private.ingest_source_items(p_items); $$;

create function private.admin_get_source_chain(p_chain_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare chain jsonb;
begin
  perform private.source_require_admin();
  select jsonb_build_object('id', c.id, 'name', c.name, 'description', c.description, 'revision', c.revision,
    'steps', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'position', s.position,
      'title', s.title, 'prompt', s.prompt, 'model_id', s.model_id, 'model', s.model,
      'include_image', s.include_image, 'output_type', s.output_type, 'enabled', s.enabled) order by s.position)
      from public.prompt_chain_steps s where s.chain_id = c.id and s.enabled), '[]'::jsonb)) into chain
    from public.prompt_chains c where c.id = p_chain_id;
  if chain is null then raise exception 'Chain unavailable' using errcode = 'P0002'; end if;
  if not exists (select 1 from jsonb_array_elements(chain->'steps') s where (s->>'enabled')::boolean)
    or exists (select 1 from jsonb_array_elements(chain->'steps') s
      where (s->>'enabled')::boolean and (s->>'output_type' <> 'text' or s->>'model_id' is null))
    or not coalesce((select (s->>'include_image')::boolean from jsonb_array_elements(chain->'steps') with ordinality a(s,n)
      where (s->>'enabled')::boolean order by n limit 1), false) then
    raise exception 'Choose a caption chain with registered models, image input and text outputs' using errcode = '22023';
  end if;
  return chain;
end; $$;
create function public.admin_get_source_chain(p_chain_id uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$ select private.admin_get_source_chain(p_chain_id); $$;

create function private.admin_list_source_chains() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.source_require_admin();
  return jsonb_build_object('chains', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name,
    'revision', c.revision) order by c.name, c.id) from public.prompt_chains c
    where exists (select 1 from public.prompt_chain_steps s where s.chain_id = c.id and s.enabled)
      and not exists (select 1 from public.prompt_chain_steps s where s.chain_id = c.id
        and s.enabled and (s.output_type <> 'text' or s.model_id is null))
      and coalesce((select s.include_image from public.prompt_chain_steps s
        where s.chain_id = c.id and s.enabled order by s.position limit 1), false)), '[]'::jsonb));
end; $$;
create function public.admin_list_source_chains() returns jsonb
language sql stable security invoker set search_path = '' as $$ select private.admin_list_source_chains(); $$;

create function private.admin_list_source_memes(p_view text, p_kind text, p_offset integer, p_source_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare caller uuid := private.source_require_admin(); result jsonb;
begin
  if p_view is null or p_view not in ('sources', 'drafts', 'history') or p_kind is null
    or p_kind not in ('all', 'article', 'event') or p_offset is null or p_offset not between 0 and 1000000 then
    raise exception 'Invalid source page' using errcode = '22023';
  end if;
  with records as (
    select s.*, j.id as job_id,
      case when j.status = 'draft_ready' and not private.source_image_is_current(j) then 'stale' else j.status end as job_status,
      j.chain_id, j.chain_revision, j.image_id, j.image_path,
      case when j.status = 'draft_ready' and not private.source_image_is_current(j)
        then 'The saved template or linked draft image changed. Generate again with the current image.' else j.error end as error,
      j.owner_user_id, j.draft_id, j.published_generation_id, j.attempt_count, j.lease_expires_at,
      coalesce(j.status = 'draft_ready' and not private.source_image_is_current(j), false) as image_stale,
      j.source_snapshot as job_source_snapshot,
      case when p_view = 'history' then coalesce(j.updated_at, s.updated_at) else s.first_seen_at end as sort_at,
      private.source_is_eligible(s) as eligible
    from public.source_items s
    left join lateral (select job.* from public.source_meme_jobs job
      where job.source_item_id = s.id
        and (p_view <> 'history' or job.status in ('published', 'skipped', 'failed', 'stale')
          or (job.status = 'draft_ready' and not private.source_image_is_current(job)))
      order by generation_number desc limit case when p_view = 'history' then 2147483647 else 1 end) j on true
    where (p_source_id is null or s.id = p_source_id) and (p_kind = 'all' or s.kind = p_kind)
      and (p_view = 'sources' or (p_view = 'drafts' and j.status = 'draft_ready' and private.source_image_is_current(j))
        or (p_view = 'history' and (s.status = 'skipped' or j.status in ('published', 'skipped', 'failed', 'stale')
          or (j.status = 'draft_ready' and not private.source_image_is_current(j)))))
  ), page as (select * from records order by sort_at desc, id desc, job_id desc nulls last limit 20 offset p_offset)
  select jsonb_build_object('items', coalesce((select jsonb_agg(jsonb_build_object(
      'id', s.id, 'kind', s.kind,
      'title', coalesce(case when p_view = 'history' then s.job_source_snapshot->>'title' end, s.title),
      'url', coalesce(case when p_view = 'history' then s.job_source_snapshot->>'url' end, s.url),
      'body', coalesce(case when p_view = 'history' then s.job_source_snapshot->>'body' end, s.body),
      'location', coalesce(case when p_view = 'history' then s.job_source_snapshot->>'location' end, s.location),
      'published_at', case when p_view = 'history' and s.job_source_snapshot is not null then s.job_source_snapshot->'published_at' else to_jsonb(s.published_at) end,
      'published_on', case when p_view = 'history' and s.job_source_snapshot is not null then s.job_source_snapshot->'published_on' else to_jsonb(s.published_on) end,
      'starts_at', case when p_view = 'history' and s.job_source_snapshot is not null then s.job_source_snapshot->'starts_at' else to_jsonb(s.starts_at) end,
      'ends_at', case when p_view = 'history' and s.job_source_snapshot is not null then s.job_source_snapshot->'ends_at' else to_jsonb(s.ends_at) end,
      'event_status', coalesce(case when p_view = 'history' then s.job_source_snapshot->>'event_status' end, s.event_status),
      'revision', s.revision, 'eligible', s.eligible,
      'status', case when p_view = 'history' and s.job_id is not null then s.job_status
        when s.status = 'skipped' then 'skipped' else coalesce(s.job_status, case when s.eligible then 'ready' else 'waiting' end) end,
      'latest_job', case when s.job_id is null then null else jsonb_build_object(
        'id', s.job_id, 'status', s.job_status, 'chain_id', s.chain_id, 'chain_revision', s.chain_revision,
        'image_id', s.image_id, 'image_path', s.image_path, 'error', s.error,
        'owner_user_id', s.owner_user_id, 'can_manage', s.owner_user_id = caller,
        'image_stale', s.image_stale,
        'attempt_count', s.attempt_count, 'lease_expires_at', s.lease_expires_at,
        'lease_active', coalesce(s.job_status = 'processing' and s.lease_expires_at > now(), false),
        'retryable', s.owner_user_id = caller and s.attempt_count < 3
          and (s.job_status = 'failed' or (s.job_status = 'processing' and s.lease_expires_at <= now())),
        'draft', (select jsonb_build_object('id', d.id, 'revision', d.edit_revision, 'captions', d.captions,
          'style', d.style, 'image_path', d.image_path) from public.caption_drafts d where d.id = s.draft_id and not s.image_stale),
        'published_generation_id', s.published_generation_id) end) order by s.sort_at desc, s.id desc, s.job_id desc nulls last)
      from page s), '[]'::jsonb), 'total', (select count(*) from records), 'offset', p_offset, 'limit', 20) into result;
  return result;
end; $$;
create function public.admin_list_source_memes(p_view text default 'sources', p_kind text default 'all',
  p_offset integer default 0, p_source_id uuid default null) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select private.admin_list_source_memes(p_view, p_kind, p_offset, p_source_id);
$$;

create function private.admin_claim_source_meme(p_source_id uuid, p_chain_id uuid, p_image_id uuid,
  p_expected_revision integer, p_regenerate boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := private.source_require_admin(); source public.source_items%rowtype;
  job public.source_meme_jobs%rowtype; chain jsonb; image jsonb; new_token uuid := gen_random_uuid();
begin
  perform pg_advisory_xact_lock(hashtextextended('caption-publish-owner:' || caller::text, 0));
  if p_expected_revision is null or p_expected_revision < 1 or p_regenerate is null then
    raise exception 'Invalid source revision' using errcode = '22023';
  end if;
  select * into source from public.source_items where id = p_source_id for update;
  if not found then raise exception 'Source unavailable' using errcode = 'P0002'; end if;
  if source.revision <> p_expected_revision then
    raise exception 'The source changed. Refresh before generating.' using errcode = '40001';
  end if;
  if source.status = 'skipped' and p_regenerate then
    source.status := 'available';
  end if;
  if not private.source_is_eligible(source) then
    raise exception 'This source is outside the current generation window or unavailable' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(caller::text, 0));
  if not public.claim_caption_attempt() or private.source_caption_daily_usage(caller) >= 10 then
    raise exception 'Daily caption limit reached' using errcode = 'P0001';
  end if;
  select * into job from public.source_meme_jobs where source_item_id = source.id
    order by generation_number desc limit 1 for update;
  if job.id is not null and job.owner_user_id <> caller then
    raise exception 'Only the generating administrator can manage this source job' using errcode = '42501';
  end if;
  if job.id is not null and job.status = 'processing' and job.lease_expires_at > now() then
    raise exception 'This source is already being generated' using errcode = '40001';
  end if;
  if job.id is not null and not p_regenerate then
    if job.owner_user_id <> caller then
      raise exception 'Only the generating administrator can retry this job' using errcode = '42501';
    end if;
    if job.status not in ('failed', 'processing') or job.source_hash <> source.content_hash
      or job.chain_id is distinct from p_chain_id or job.image_id is distinct from p_image_id then
      raise exception 'Generate again to create a new version or use changed inputs' using errcode = '40001';
    end if;
    if job.attempt_count >= 3 then
      raise exception 'This job reached its retry limit. Generate again to create a new version.' using errcode = '22023';
    end if;
    perform id from storage.objects where id = job.image_id for share;
    if not private.can_use_caption_image(job.image_path) or not private.source_image_is_current(job) then
      raise exception 'The saved meme template is unavailable' using errcode = '22023';
    end if;
    update public.source_meme_jobs set status = 'processing', lease_token = new_token,
      lease_expires_at = now() + interval '6 minutes', attempt_count = attempt_count + 1,
      error = null, updated_at = now() where id = job.id returning * into job;
  else
    -- The chain row lock prevents saving a mixed revision/step snapshot.
    perform id from public.prompt_chains where id = p_chain_id for share;
    chain := private.admin_get_source_chain(p_chain_id);
    perform id from storage.objects where id = p_image_id for share;
    -- Re-read under the object lock; a replacement may have raced the lookup.
    image := public.get_saved_image(p_image_id);
    if image is null or image->>'bucket' <> 'caption-images'
      or not private.can_use_caption_image(image->>'name') then
      raise exception 'Choose an available saved meme template' using errcode = '22023';
    end if;
    if job.id is not null and job.status <> 'published' then
      update public.source_meme_jobs set status = 'stale', lease_token = null, lease_expires_at = null,
        error = 'A newer generation superseded this draft or expired claim.', updated_at = now() where id = job.id;
    end if;
    insert into public.source_meme_jobs(source_item_id, generation_number, owner_user_id,
      source_hash, source_snapshot, chain_id, chain_revision, chain_snapshot, image_id, image_path, image_updated_at,
      status, lease_token, lease_expires_at)
    values(source.id, coalesce(job.generation_number, 0) + 1, caller, source.content_hash,
      private.source_snapshot(source), p_chain_id, (chain->>'revision')::integer, chain,
      p_image_id, image->>'name', (image->>'updatedAt')::timestamptz,
      'processing', new_token, now() + interval '6 minutes') returning * into job;
  end if;
  if source.status = 'available' then
    update public.source_items set status = 'available', revision = revision + 1, updated_at = now()
      where id = source.id and status = 'skipped';
  end if;
  return jsonb_build_object('id', job.id, 'token', job.lease_token, 'image_path', job.image_path, 'image_updated_at', job.image_updated_at,
    'source_snapshot', job.source_snapshot, 'chain_id', job.chain_id, 'chain_revision', job.chain_revision,
    'chain_snapshot', job.chain_snapshot);
end; $$;
create function public.admin_claim_source_meme(p_source_id uuid, p_chain_id uuid, p_image_id uuid,
  p_expected_revision integer, p_regenerate boolean default false) returns jsonb
language sql security invoker set search_path = '' as $$
  select private.admin_claim_source_meme(p_source_id, p_chain_id, p_image_id, p_expected_revision, p_regenerate);
$$;

create function private.admin_finish_source_meme(p_job_id uuid, p_token uuid, p_captions text[], p_model text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := private.source_require_admin(); source_id uuid; source public.source_items%rowtype;
  job public.source_meme_jobs%rowtype; saved uuid; prompt text; saved_created_at timestamptz; fingerprint text; prior record;
begin
  -- Match the canonical publisher's owner-before-draft lock order. Its cleanup
  -- can null job.draft_id, so editing/finishing/publication use the same lock.
  perform pg_advisory_xact_lock(hashtextextended('caption-publish-owner:' || caller::text, 0));
  select source_item_id into source_id from public.source_meme_jobs where id = p_job_id;
  select * into source from public.source_items where id = source_id for update;
  select * into job from public.source_meme_jobs where id = p_job_id for update;
  if job.id is null then raise exception 'Generation job unavailable' using errcode = 'P0002'; end if;
  if job.owner_user_id <> caller then raise exception 'Only the generating administrator can save this draft' using errcode = '42501'; end if;
  if job.lease_token is distinct from p_token or p_token is null then
    raise exception 'This generation claim is no longer current' using errcode = '40001';
  end if;
  if job.status in ('draft_ready', 'published') and job.original_draft_id is not null then
    return job.original_draft_id; -- Lost HTTP responses do not save a second draft.
  end if;
  if job.status <> 'processing' or job.lease_expires_at <= now()
    or job.source_hash <> source.content_hash or not private.source_is_eligible(source) then
    raise exception 'This claim expired or its source changed. Refresh before generating.' using errcode = '40001';
  end if;
  perform id from storage.objects where id = job.image_id for share;
  if not private.source_image_is_current(job) then
    raise exception 'The saved template changed. Generate again with the current image.' using errcode = '40001';
  end if;
  if cardinality(p_captions) is distinct from 9 or not coalesce(public.valid_caption_draft_options(p_captions), false)
    or p_model is null or char_length(btrim(p_model)) not between 1 and 100 then
    raise exception 'Expected nine valid caption options and a model' using errcode = '22023';
  end if;
  prompt := left('Create a topical meme from this source.' || E'\nTitle: ' || (job.source_snapshot->>'title')
    || E'\nSource: ' || (job.source_snapshot->>'url') || E'\nFacts: ' || (job.source_snapshot->>'body'), 3000);
  -- Match save_caption_draft's fingerprint-before-quota lock order, then keep
  -- the existing quota owner's lock across the narrow retired-version check.
  fingerprint := private.caption_result_key(caller, job.image_path, 'mixed', p_captions);
  perform pg_advisory_xact_lock(hashtextextended('caption-draft:' || fingerprint, 0));
  perform pg_advisory_xact_lock(hashtextextended(caller::text, 0));
  if private.source_caption_daily_usage(caller) >= 10 then
    raise exception 'Daily caption limit reached' using errcode = 'P0001';
  end if;
  -- Retire earlier options only once replacement captions are ready. The
  -- delete/save/link transaction rolls back together if saving fails.
  for prior in select old_job.draft_id from public.source_meme_jobs old_job
    where old_job.source_item_id = source.id and old_job.owner_user_id = caller
      and old_job.id <> job.id and old_job.status <> 'published' and old_job.draft_id is not null
    order by old_job.generation_number for update
  loop
    delete from public.caption_drafts where id = prior.draft_id and user_id = caller;
  end loop;
  saved := public.save_caption_draft(job.image_path, prompt, btrim(p_model), 'mixed', p_captions);
  select created_at into saved_created_at from public.caption_drafts where id = saved;
  if exists (select 1 from public.source_meme_jobs where draft_id = saved and id <> job.id) then
    raise exception 'These captions already belong to another source draft. Generate again.' using errcode = '40001';
  end if;
  -- The general linking RPC is Studio-superadmin-only. This narrower operation
  -- writes only this validated job's snapshot and this caller's saved draft.
  insert into public.prompt_chain_caption_media(chain_id, chain_name, chain_revision, caption_draft_id, created_by)
    values(job.chain_id, job.chain_snapshot->>'name', job.chain_revision, saved, caller)
    on conflict(chain_id, caption_draft_id) do nothing;
  update public.source_meme_jobs set status = 'draft_ready', draft_id = saved, original_draft_id = saved,
    draft_created_at = saved_created_at, lease_expires_at = null, error = null, updated_at = now() where id = job.id;
  return saved;
end; $$;
create function public.admin_finish_source_meme(p_job_id uuid, p_token uuid, p_captions text[], p_model text) returns uuid
language sql security invoker set search_path = '' as $$
  select private.admin_finish_source_meme(p_job_id, p_token, p_captions, p_model);
$$;

create function private.admin_fail_source_meme(p_job_id uuid, p_token uuid, p_error text) returns void
language plpgsql security definer set search_path = '' as $$
declare caller uuid := private.source_require_admin(); source_id uuid; job public.source_meme_jobs%rowtype;
begin
  select source_item_id into source_id from public.source_meme_jobs where id = p_job_id;
  perform id from public.source_items where id = source_id for update;
  select * into job from public.source_meme_jobs where id = p_job_id for update;
  if job.id is null then raise exception 'Generation job unavailable' using errcode = 'P0002'; end if;
  if job.owner_user_id <> caller then raise exception 'Only the generating administrator can fail this job' using errcode = '42501'; end if;
  if p_token is null or job.lease_token is distinct from p_token then
    raise exception 'This generation claim is no longer current' using errcode = '40001';
  end if;
  if job.status = 'failed' then return; end if;
  if job.status <> 'processing' or job.lease_expires_at <= now() then
    raise exception 'This generation claim expired' using errcode = '40001';
  end if;
  if p_error is null or char_length(btrim(p_error)) not between 1 and 700 then
    raise exception 'Use a bounded generation error' using errcode = '22023';
  end if;
  update public.source_meme_jobs set status = 'failed', error = btrim(p_error),
    lease_expires_at = null, updated_at = now() where id = job.id;
end; $$;
create function public.admin_fail_source_meme(p_job_id uuid, p_token uuid, p_error text) returns void
language sql security invoker set search_path = '' as $$ select private.admin_fail_source_meme(p_job_id, p_token, p_error); $$;

create function private.admin_update_source_meme_draft(p_job_id uuid, p_expected_revision integer, p_captions text[]) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := private.source_require_admin(); source_id uuid; source public.source_items%rowtype;
  job public.source_meme_jobs%rowtype; draft public.caption_drafts%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('caption-publish-owner:' || caller::text, 0));
  select source_item_id into source_id from public.source_meme_jobs where id = p_job_id;
  select * into source from public.source_items where id = source_id for update;
  select * into job from public.source_meme_jobs where id = p_job_id for update;
  if job.id is null then raise exception 'Generation job unavailable' using errcode = 'P0002'; end if;
  if job.owner_user_id <> caller then raise exception 'Only the generating administrator can edit this draft' using errcode = '42501'; end if;
  if job.status <> 'draft_ready' or job.draft_id is null or job.source_hash <> source.content_hash then
    raise exception 'This source draft is unavailable or stale' using errcode = '40001';
  end if;
  perform id from storage.objects where id = job.image_id for share;
  if not private.source_image_is_current(job) then
    raise exception 'The saved template or linked draft image changed. Generate again.' using errcode = '40001';
  end if;
  select * into draft from public.caption_drafts where id = job.draft_id and user_id = caller for update;
  if draft.id is null then raise exception 'Draft unavailable' using errcode = 'P0002'; end if;
  if p_expected_revision is null or draft.edit_revision <> p_expected_revision then
    raise exception 'This draft changed. Refresh before editing.' using errcode = '40001';
  end if;
  if cardinality(p_captions) is distinct from 9 or not coalesce(public.valid_caption_draft_options(p_captions), false) then
    raise exception 'Expected nine valid caption options' using errcode = '22023';
  end if;
  update public.caption_drafts set captions = p_captions where id = draft.id;
  update public.source_meme_jobs set updated_at = now() where id = job.id;
  return draft.id;
end; $$;
create function public.admin_update_source_meme_draft(p_job_id uuid, p_expected_revision integer, p_captions text[]) returns uuid
language sql security invoker set search_path = '' as $$
  select private.admin_update_source_meme_draft(p_job_id, p_expected_revision, p_captions);
$$;

create function private.admin_publish_source_meme(p_job_id uuid, p_expected_revision integer, p_choice_index integer) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := private.source_require_admin(); source_id uuid; source public.source_items%rowtype;
  job public.source_meme_jobs%rowtype; draft public.caption_drafts%rowtype;
  receipt private.caption_publication_receipts%rowtype; published uuid;
begin
  if p_choice_index is null or p_choice_index not between 0 and 8 or p_expected_revision is null or p_expected_revision < 1 then
    raise exception 'Invalid caption selection or revision' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('caption-publish-owner:' || caller::text, 0));
  select source_item_id into source_id from public.source_meme_jobs where id = p_job_id;
  select * into source from public.source_items where id = source_id for update;
  select * into job from public.source_meme_jobs where id = p_job_id for update;
  if job.id is null then raise exception 'Generation job unavailable' using errcode = 'P0002'; end if;
  if job.owner_user_id <> caller then raise exception 'Only the generating administrator can publish this draft' using errcode = '42501'; end if;
  if job.status = 'published' then
    if job.selected_index is distinct from p_choice_index then
      raise exception 'A different caption was already published' using errcode = '40001';
    end if;
    if job.published_generation_id is null then raise exception 'Published meme unavailable' using errcode = 'P0002'; end if;
    return job.published_generation_id;
  end if;
  -- Reconcile a draft consumed through an existing owner publication screen.
  select * into receipt from private.caption_publication_receipts
    where draft_id = job.original_draft_id and draft_owner = caller;
  if found then
    if receipt.selected_index is distinct from p_choice_index then
      raise exception 'A different caption was already published' using errcode = '40001';
    end if;
    if receipt.generation_id is null then raise exception 'Published meme unavailable' using errcode = 'P0002'; end if;
    update public.source_meme_jobs set status = 'published', published_generation_id = receipt.generation_id,
      selected_index = receipt.selected_index, lease_expires_at = null, updated_at = now() where id = job.id;
    return receipt.generation_id;
  end if;
  if job.status <> 'draft_ready' or job.draft_id is null or job.source_hash <> source.content_hash
    or not private.source_is_eligible(source) then
    raise exception 'The source changed, expired or is no longer available for publication' using errcode = '40001';
  end if;
  perform id from storage.objects where id = job.image_id for share;
  if not private.source_image_is_current(job) then
    raise exception 'The saved template or linked draft image changed. Generate again.' using errcode = '40001';
  end if;
  select * into draft from public.caption_drafts where id = job.draft_id and user_id = caller for update;
  if draft.id is null then raise exception 'Draft unavailable' using errcode = 'P0002'; end if;
  if draft.edit_revision <> p_expected_revision then
    raise exception 'This draft changed. Refresh before publishing.' using errcode = '40001';
  end if;
  published := public.publish_caption_choice(draft.id, p_choice_index);
  update public.source_meme_jobs set status = 'published', published_generation_id = published,
    selected_index = p_choice_index, lease_expires_at = null, error = null, updated_at = now() where id = job.id;
  return published;
end; $$;
create function public.admin_publish_source_meme(p_job_id uuid, p_expected_revision integer, p_choice_index integer) returns uuid
language sql security invoker set search_path = '' as $$
  select private.admin_publish_source_meme(p_job_id, p_expected_revision, p_choice_index);
$$;

create function private.admin_skip_source_meme(p_source_id uuid, p_expected_revision integer) returns void
language plpgsql security definer set search_path = '' as $$
declare source public.source_items%rowtype; job public.source_meme_jobs%rowtype;
begin
  perform private.source_require_admin();
  perform pg_advisory_xact_lock(hashtextextended('caption-publish-owner:' || auth.uid()::text, 0));
  select * into source from public.source_items where id = p_source_id for update;
  if not found then raise exception 'Source unavailable' using errcode = 'P0002'; end if;
  if p_expected_revision is null or source.revision <> p_expected_revision then
    raise exception 'The source changed. Refresh before skipping.' using errcode = '40001';
  end if;
  select * into job from public.source_meme_jobs where source_item_id = source.id
    order by generation_number desc limit 1 for update;
  if job.id is not null and job.owner_user_id <> auth.uid() then
    raise exception 'Only the generating administrator can manage this source job' using errcode = '42501';
  end if;
  if job.status = 'processing' and job.lease_expires_at > now() then
    raise exception 'Wait for this generation to finish before skipping' using errcode = '40001';
  end if;
  update public.source_items set status = 'skipped', revision = revision + 1, updated_at = now()
    where id = source.id and status <> 'skipped';
  update public.source_meme_jobs set status = 'skipped', lease_token = null, lease_expires_at = null,
    updated_at = now() where id = job.id and status <> 'published';
  if job.status <> 'published' and job.draft_id is not null then
    delete from public.caption_drafts where id = job.draft_id and user_id = auth.uid();
  end if;
end; $$;
create function public.admin_skip_source_meme(p_source_id uuid, p_expected_revision integer) returns void
language sql security invoker set search_path = '' as $$ select private.admin_skip_source_meme(p_source_id, p_expected_revision); $$;

create function private.source_meme_publication_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare source_id uuid; source public.source_items%rowtype; job public.source_meme_jobs%rowtype;
begin
  -- Canonical cleanup inserts a receipt before consuming a published draft.
  -- Ordinary deletion/regeneration has no receipt and remains a separate action.
  if not exists (select 1 from private.caption_publication_receipts r where r.draft_id = old.id
    and r.draft_owner = old.user_id) then return old; end if;
  select source_item_id into source_id from public.source_meme_jobs where original_draft_id = old.id;
  if source_id is null then return old; end if;
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('caption-publish-owner:' || old.user_id::text, 0));
  select * into source from public.source_items where id = source_id for update;
  select * into job from public.source_meme_jobs where original_draft_id = old.id for update;
  if job.owner_user_id <> auth.uid() then
    raise exception 'Only the generating administrator can publish this source draft' using errcode = '42501';
  end if;
  perform id from storage.objects where id = job.image_id for share;
  if job.status <> 'draft_ready' or job.source_hash <> source.content_hash
    or not private.source_is_eligible(source) or old.image_path <> job.image_path
    or not private.source_image_is_current(job) then
    raise exception 'This source draft changed, expired or uses a changed template. Generate again.' using errcode = '40001';
  end if;
  return old;
end; $$;
revoke all on function private.source_meme_publication_guard() from public, anon, authenticated;
create trigger source_meme_publication_guard before delete on public.caption_drafts
  for each row execute function private.source_meme_publication_guard();

create function private.source_meme_draft_removed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare receipt private.caption_publication_receipts%rowtype;
begin
  if auth.uid() is null then return old; end if;
  if not exists (select 1 from public.source_meme_jobs where original_draft_id = old.id) then return old; end if;
  select * into receipt from private.caption_publication_receipts
    where draft_id = old.id and draft_owner = old.user_id;
  if found then
    update public.source_meme_jobs set status = 'published', published_generation_id = receipt.generation_id,
      selected_index = receipt.selected_index, lease_expires_at = null, error = null, updated_at = now()
      where original_draft_id = old.id and owner_user_id = old.user_id;
  else
    update public.source_meme_jobs set status = 'stale', lease_token = null, lease_expires_at = null,
      error = 'The linked draft was deleted. Generate again to create a new version.', updated_at = now()
      where original_draft_id = old.id and owner_user_id = old.user_id and status not in ('published', 'skipped');
  end if;
  return old;
end; $$;
revoke all on function private.source_meme_draft_removed() from public, anon, authenticated;
create trigger source_meme_draft_removed after delete on public.caption_drafts
  for each row execute function private.source_meme_draft_removed();

-- Public wrappers are invokers. Only these narrowly guarded private operations
-- receive authenticated EXECUTE; utility helpers remain inaccessible directly.
revoke all on function private.source_require_admin(), private.source_timestamp(text),
  private.source_is_eligible(public.source_items), private.source_snapshot(public.source_items),
  private.source_image_is_current(public.source_meme_jobs), private.source_caption_daily_usage(uuid)
  from public, anon, authenticated;
revoke all on function private.ingest_source_items(jsonb), public.ingest_source_items(jsonb),
  private.admin_get_source_chain(uuid), public.admin_get_source_chain(uuid),
  private.admin_list_source_chains(), public.admin_list_source_chains(),
  private.admin_list_source_memes(text, text, integer, uuid), public.admin_list_source_memes(text, text, integer, uuid),
  private.admin_claim_source_meme(uuid, uuid, uuid, integer, boolean), public.admin_claim_source_meme(uuid, uuid, uuid, integer, boolean),
  private.admin_finish_source_meme(uuid, uuid, text[], text), public.admin_finish_source_meme(uuid, uuid, text[], text),
  private.admin_fail_source_meme(uuid, uuid, text), public.admin_fail_source_meme(uuid, uuid, text),
  private.admin_update_source_meme_draft(uuid, integer, text[]), public.admin_update_source_meme_draft(uuid, integer, text[]),
  private.admin_publish_source_meme(uuid, integer, integer), public.admin_publish_source_meme(uuid, integer, integer),
  private.admin_skip_source_meme(uuid, integer), public.admin_skip_source_meme(uuid, integer)
  from public, anon, authenticated;
grant execute on function private.ingest_source_items(jsonb), public.ingest_source_items(jsonb),
  private.admin_get_source_chain(uuid), public.admin_get_source_chain(uuid),
  private.admin_list_source_chains(), public.admin_list_source_chains(),
  private.admin_list_source_memes(text, text, integer, uuid), public.admin_list_source_memes(text, text, integer, uuid),
  private.admin_claim_source_meme(uuid, uuid, uuid, integer, boolean), public.admin_claim_source_meme(uuid, uuid, uuid, integer, boolean),
  private.admin_finish_source_meme(uuid, uuid, text[], text), public.admin_finish_source_meme(uuid, uuid, text[], text),
  private.admin_fail_source_meme(uuid, uuid, text), public.admin_fail_source_meme(uuid, uuid, text),
  private.admin_update_source_meme_draft(uuid, integer, text[]), public.admin_update_source_meme_draft(uuid, integer, text[]),
  private.admin_publish_source_meme(uuid, integer, integer), public.admin_publish_source_meme(uuid, integer, integer),
  private.admin_skip_source_meme(uuid, integer), public.admin_skip_source_meme(uuid, integer)
  to authenticated;

commit;
