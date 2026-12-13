begin;

create table public.caption_image_descriptions (
  image_hash text primary key check (image_hash ~ '^[a-f0-9]{64}$'),
  source_image_path text not null check (char_length(source_image_path) between 1 and 200),
  description text not null check (char_length(btrim(description)) between 1 and 10000),
  created_at timestamptz not null default now(),
  constraint caption_image_descriptions_source_path_hash
    check (source_image_path ~ ('^[0-9a-f-]{36}/' || image_hash || '(-[0-9]+)?\.(jpg|png|webp)$'))
);

alter table public.caption_image_descriptions enable row level security;
revoke all on table public.caption_image_descriptions from anon, authenticated;
grant select, insert on table public.caption_image_descriptions to authenticated;

create policy caption_image_descriptions_read_accessible_images
  on public.caption_image_descriptions for select to authenticated
  using (
    exists (
      select 1
      from storage.objects
      where bucket_id = 'caption-images'
        and (
          name = source_image_path
          or name ~ ('(^|/)' || image_hash || '(-[0-9]+)?\.(jpg|png|webp)$')
        )
    )
  );

create policy caption_image_descriptions_insert_owned_images
  on public.caption_image_descriptions for insert to authenticated
  with check (
    (
      (
        (storage.foldername(source_image_path))[1] = (select auth.uid())::text
        and array_length(storage.foldername(source_image_path), 1) = 1
      )
      or (select public.is_admin())
    )
    and exists (
      select 1
      from storage.objects
      where bucket_id = 'caption-images'
        and name = source_image_path
    )
  );

commit;