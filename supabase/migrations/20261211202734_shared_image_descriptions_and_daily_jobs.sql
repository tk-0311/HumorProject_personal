-- Prepared only. Apply this standalone migration to an explicitly approved target.
-- Supersedes 20261208120042_caption_image_descriptions and supports upgrading
-- that older proposal if already installed. It also installs standalone when
-- the cache is absent; no other pending migration is required.
-- Image bytes are downloaded/hashed and signed by trusted application servers
-- outside SQL transactions. Requires existing extensions.hmac(bytea,bytea,text).
-- Storage object ID + exact updated_at ties each mapping to an immutable version.
begin;

create table if not exists public.caption_image_descriptions (
  image_hash text primary key check (image_hash ~ '^[a-f0-9]{64}$'),
  source_image_path text not null check (char_length(source_image_path) between 1 and 2000),
  description text not null check (char_length(btrim(description)) between 1 and 10000),
  created_at timestamptz not null default now()
);
-- Remove the old content-addressed-path-only restriction. Exact object versions
-- now protect legacy paths as well as content-addressed names.
alter table public.caption_image_descriptions
  drop constraint if exists caption_image_descriptions_source_path_hash;
alter table public.caption_image_descriptions
  drop constraint if exists caption_image_descriptions_source_image_path_check;
alter table public.caption_image_descriptions
  add constraint caption_image_descriptions_source_path_length
    check (char_length(source_image_path) between 1 and 2000);

create table public.caption_image_description_sources (
  image_id uuid primary key references storage.objects(id) on delete cascade,
  image_updated_at timestamptz not null,
  image_hash text not null references public.caption_image_descriptions(image_hash),
  created_at timestamptz not null default now()
);
create index caption_image_description_sources_hash_idx
  on public.caption_image_description_sources(image_hash);

alter table public.caption_image_descriptions enable row level security;
alter table public.caption_image_description_sources enable row level security;
revoke all on table public.caption_image_descriptions, public.caption_image_description_sources
  from public, anon, authenticated, service_role;
grant select on table public.caption_image_descriptions, public.caption_image_description_sources
  to authenticated;

drop policy if exists caption_image_descriptions_read_accessible_images
  on public.caption_image_descriptions;
drop policy if exists caption_image_descriptions_insert_owned_images
  on public.caption_image_descriptions;

-- Invoker RLS on storage.objects determines which current image versions a user
-- may see. A replaced, archived, or deleted object cannot unlock an old mapping.
create policy caption_image_description_sources_read_current_images
  on public.caption_image_description_sources for select to authenticated
  using (
    (select auth.uid()) is not null and exists (
      select 1 from storage.objects o
      where o.id = caption_image_description_sources.image_id
        and o.bucket_id = 'caption-images'
        and o.updated_at = caption_image_description_sources.image_updated_at
        and coalesce(o.is_delete_marker, false) = false
        and o.archived_at is null
    )
  );
create policy caption_image_descriptions_read_current_sources
  on public.caption_image_descriptions for select to authenticated
  using (
    (select auth.uid()) is not null and exists (
      select 1 from public.caption_image_description_sources s
      where s.image_hash = caption_image_descriptions.image_hash
    )
  );

create function public.caption_image_description_source(p_image_path text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('id', o.id, 'name', o.name, 'updatedAt', o.updated_at)
  from storage.objects o
  where (select auth.uid()) is not null
    and p_image_path is not null and char_length(p_image_path) between 1 and 2000
    and o.bucket_id = 'caption-images' and o.name = p_image_path
    and o.updated_at is not null
    and coalesce(o.is_delete_marker, false) = false and o.archived_at is null;
$$;

create table private.image_description_cache_config (
  singleton boolean primary key default true check (singleton),
  signing_key text not null check (signing_key ~ '^[a-f0-9]{64}$')
);
alter table private.image_description_cache_config enable row level security;
revoke all on table private.image_description_cache_config
  from public, anon, authenticated, service_role;

-- Provision only the purpose-derived cache key, never the full application
-- encryption key. First configuration wins; rotation requires separate approval.
create function private.configure_image_description_cache(p_signing_key text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not coalesce(public.is_admin(), false) then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if p_signing_key is null or p_signing_key !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid cache signing key' using errcode = '22023';
  end if;
  insert into private.image_description_cache_config(singleton, signing_key)
  values (true, p_signing_key) on conflict (singleton) do nothing;
  return exists (select 1 from private.image_description_cache_config c
    where c.singleton = true and c.signing_key = p_signing_key);
end;
$$;
create function public.configure_image_description_cache(p_signing_key text)
returns boolean language sql security invoker set search_path = '' as $$
  select private.configure_image_description_cache(p_signing_key);
$$;

create function private.save_caption_image_description(p_payload text, p_signature text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  object storage.objects%rowtype;
  cache_key text;
  payload jsonb;
  payload_keys integer;
  p_image_hash text;
  p_image_path text;
  p_image_updated_at timestamptz;
  p_description text;
begin
  if caller is null then raise exception 'Sign-in required' using errcode = '42501'; end if;
  if p_payload is null or octet_length(p_payload) not between 1 and 100000
    or p_signature is null or p_signature !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid signed image description' using errcode = '22023';
  end if;
  select c.signing_key into cache_key from private.image_description_cache_config c
  where c.singleton = true;
  if not found then
    raise exception 'Image-description cache signing is not configured' using errcode = '55000';
  end if;
  -- Verify the exact signed UTF-8 payload before JSON parsing. An arbitrary JWT
  -- user cannot poison the shared cache by directly submitting a hash or text.
  if encode(extensions.hmac(convert_to(p_payload, 'UTF8'), decode(cache_key, 'hex'), 'sha256'), 'hex') <> p_signature then
    raise exception 'Image-description server signature required' using errcode = '42501';
  end if;
  begin
    payload := p_payload::jsonb;
  exception when invalid_text_representation or untranslatable_character then
    raise exception 'Invalid image-description payload' using errcode = '22023';
  end;
  if jsonb_typeof(payload) is distinct from 'object' then
    raise exception 'Invalid image-description payload' using errcode = '22023';
  end if;
  select count(*) into payload_keys from jsonb_object_keys(payload);
  if payload_keys <> 5 or not (payload ?& array['version', 'image_hash', 'image_path', 'image_updated_at', 'description'])
    or jsonb_typeof(payload->'version') is distinct from 'number' or payload->'version' <> '1'::jsonb
    or jsonb_typeof(payload->'image_hash') is distinct from 'string'
    or jsonb_typeof(payload->'image_path') is distinct from 'string'
    or jsonb_typeof(payload->'image_updated_at') is distinct from 'string'
    or jsonb_typeof(payload->'description') is distinct from 'string' then
    raise exception 'Invalid image-description payload' using errcode = '22023';
  end if;
  p_image_hash := payload->>'image_hash';
  p_image_path := payload->>'image_path';
  p_description := payload->>'description';
  begin
    p_image_updated_at := (payload->>'image_updated_at')::timestamptz;
  exception when invalid_datetime_format or datetime_field_overflow or invalid_parameter_value then
    raise exception 'Invalid image version' using errcode = '22023';
  end;
  if p_image_hash !~ '^[a-f0-9]{64}$'
    or char_length(p_image_path) not between 1 and 2000
    or not isfinite(p_image_updated_at)
    or char_length(btrim(p_description)) not between 1 and 10000 then
    raise exception 'Invalid image description' using errcode = '22023';
  end if;

  -- Lock the object before mapping writes, matching Storage deletion's lock order.
  -- FOR SHARE blocks replacement as well as deletion for this short transaction.
  select o.* into object from storage.objects o
  where o.bucket_id = 'caption-images' and o.name = p_image_path
    and coalesce(o.is_delete_marker, false) = false and o.archived_at is null
  for share of o;
  if not found or object.updated_at is distinct from p_image_updated_at then return false; end if;

  -- Reading an image is not permission to seed its shared description. Preserve
  -- the existing owner-folder/Admin write boundary; reuse readers copy to an
  -- owned image only on a cache miss before saving through this RPC.
  if not coalesce(
    (storage.foldername(object.name))[1] = caller::text
    or public.is_admin(), false
  ) then raise exception 'Image access required' using errcode = '42501'; end if;

  -- The first description wins globally for identical bytes, including races.
  -- The server signature attests application validation of the downloaded
  -- bytes/description; SQL additionally locks and checks the current object.
  insert into public.caption_image_descriptions(image_hash, source_image_path, description)
  values (p_image_hash, object.name, btrim(p_description))
  on conflict (image_hash) do nothing;

  insert into public.caption_image_description_sources(image_id, image_updated_at, image_hash)
  values (object.id, object.updated_at, p_image_hash)
  on conflict (image_id) do update
    set image_updated_at = excluded.image_updated_at, image_hash = excluded.image_hash;
  return true;
end;
$$;
create function public.save_caption_image_description(p_payload text, p_signature text)
returns boolean language sql security invoker set search_path = '' as $$
  select private.save_caption_image_description(p_payload, p_signature);
$$;

create table private.image_description_daily_limits (
  job_date date primary key,
  attempts integer not null default 0 check (attempts between 0 and 100)
);
create table private.image_description_jobs (
  image_id uuid primary key references storage.objects(id) on delete cascade,
  image_updated_at timestamptz not null,
  last_attempt_day date not null,
  status text not null check (status in ('processing', 'done', 'failed')),
  token uuid,
  owner_user_id uuid references auth.users(id) on delete set null,
  lease_expires_at timestamptz,
  constraint image_description_jobs_lease_state check (
    (status = 'processing' and token is not null and lease_expires_at is not null)
    or (status in ('done', 'failed') and token is null and lease_expires_at is null)
  )
);
create index image_description_jobs_owner_idx on private.image_description_jobs(owner_user_id)
  where owner_user_id is not null;
alter table private.image_description_daily_limits enable row level security;
alter table private.image_description_jobs enable row level security;
revoke all on table private.image_description_daily_limits, private.image_description_jobs
  from public, anon, authenticated, service_role;

create function private.admin_claim_image_description()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  day date;
  used integer;
  object storage.objects%rowtype;
  claim_token uuid := gen_random_uuid();
begin
  if caller is null or not coalesce(public.is_admin(), false) then
    raise exception 'Admin access required' using errcode = '42501';
  end if;

  -- Serialize all Admin accounts against one database-enforced NY daily budget.
  -- If waiting crosses midnight, use the new date before spending its budget.
  loop
    day := (clock_timestamp() at time zone 'America/New_York')::date;
    insert into private.image_description_daily_limits(job_date) values (day)
    on conflict (job_date) do nothing;
    select l.attempts into used from private.image_description_daily_limits l
    where l.job_date = day for update;
    exit when day = (clock_timestamp() at time zone 'America/New_York')::date;
  end loop;
  if used >= 100 then return null; end if;

  select o.* into object from storage.objects o
  left join private.image_description_jobs j on j.image_id = o.id
  where o.bucket_id = 'caption-images'
    and o.updated_at is not null
    and coalesce(o.is_delete_marker, false) = false and o.archived_at is null
    and o.metadata->>'mimetype' in ('image/jpeg', 'image/png', 'image/webp')
    and case when o.metadata->>'size' ~ '^[0-9]{1,10}$'
      then (o.metadata->>'size')::bigint between 1 and 3145728 else false end
    and not exists (
      select 1 from public.caption_image_description_sources s
      join public.caption_image_descriptions c on c.image_hash = s.image_hash
      where s.image_id = o.id and s.image_updated_at = o.updated_at
    )
    and (
      j.image_id is null
      or (
        (j.last_attempt_day <> day or j.image_updated_at is distinct from o.updated_at)
        and (j.status <> 'processing' or j.lease_expires_at <= clock_timestamp())
      )
    )
  order by o.created_at nulls last, o.id
  limit 1 for share of o skip locked;
  if not found then return null; end if;

  insert into private.image_description_jobs(
    image_id, image_updated_at, last_attempt_day, status, token, owner_user_id, lease_expires_at
  ) values (
    object.id, object.updated_at, day, 'processing', claim_token, caller, clock_timestamp() + interval '90 seconds'
  ) on conflict (image_id) do update set
    image_updated_at = excluded.image_updated_at, last_attempt_day = excluded.last_attempt_day,
    status = excluded.status, token = excluded.token, owner_user_id = excluded.owner_user_id,
    lease_expires_at = excluded.lease_expires_at;

  update private.image_description_daily_limits set attempts = attempts + 1 where job_date = day;
  return jsonb_build_object('image_id', object.id, 'image_path', object.name,
    'image_updated_at', object.updated_at, 'token', claim_token);
end;
$$;
create function public.admin_claim_image_description()
returns jsonb language sql security invoker set search_path = '' as $$
  select private.admin_claim_image_description();
$$;

create function private.admin_finish_image_description(p_image_id uuid, p_token uuid, p_success boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  object storage.objects%rowtype;
  job private.image_description_jobs%rowtype;
begin
  if caller is null or not coalesce(public.is_admin(), false) then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if p_image_id is null or p_token is null or p_success is null then
    raise exception 'Invalid description job completion' using errcode = '22023';
  end if;

  -- Match the claim/save lock order: Storage object first, then its job row.
  select o.* into object from storage.objects o
  where o.id = p_image_id and o.bucket_id = 'caption-images'
    and coalesce(o.is_delete_marker, false) = false and o.archived_at is null
  for share of o;
  if not found then return false; end if;
  select j.* into job from private.image_description_jobs j
  where j.image_id = p_image_id and j.token = p_token and j.owner_user_id = caller
    and j.status = 'processing' and j.lease_expires_at > clock_timestamp()
    and j.image_updated_at = object.updated_at
  for update;
  if not found then return false; end if;
  if p_success and not exists (
    select 1 from public.caption_image_description_sources s
    join public.caption_image_descriptions c on c.image_hash = s.image_hash
    where s.image_id = p_image_id and s.image_updated_at = object.updated_at
  ) then return false; end if;

  update private.image_description_jobs set status = case when p_success then 'done' else 'failed' end,
    token = null, lease_expires_at = null
  where image_id = p_image_id;
  -- Keep last_attempt_day on failure. This version cannot be retried again today.
  return true;
end;
$$;
create function public.admin_finish_image_description(p_image_id uuid, p_token uuid, p_success boolean)
returns boolean language sql security invoker set search_path = '' as $$
  select private.admin_finish_image_description(p_image_id, p_token, p_success);
$$;

revoke all on function public.caption_image_description_source(text),
  public.configure_image_description_cache(text), private.configure_image_description_cache(text),
  public.save_caption_image_description(text, text), private.save_caption_image_description(text, text),
  public.admin_claim_image_description(), private.admin_claim_image_description(),
  public.admin_finish_image_description(uuid, uuid, boolean), private.admin_finish_image_description(uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.caption_image_description_source(text),
  public.configure_image_description_cache(text), private.configure_image_description_cache(text),
  public.save_caption_image_description(text, text), private.save_caption_image_description(text, text),
  public.admin_claim_image_description(), private.admin_claim_image_description(),
  public.admin_finish_image_description(uuid, uuid, boolean), private.admin_finish_image_description(uuid, uuid, boolean)
  to authenticated;

-- No jobs are seeded and no scheduler is installed by this migration. External
-- provider calls run outside DB transactions; ambiguous outcomes cannot provide
-- exactly-once billing guarantees. Claims/cache hits/failures all spend budget.
commit;
