-- Chat Drive: initial schema (Neon Postgres).
-- Postgres holds metadata and text. File bytes live in Cloudflare R2; blobs.r2_key points to them.
-- Every table carries user_id so sync and every API check can scope rows to one user.
-- Ids are UUIDv7 generated on the device; the server never assigns them.

create type item_kind as enum ('text', 'link', 'image', 'video', 'audio', 'file');
create type blob_status as enum ('pending', 'uploaded', 'ready', 'failed');

create table chats (
  id          uuid primary key,
  user_id     text not null,            -- Neon Auth (Better Auth) user id
  title       text not null,
  emoji       text,
  color       text,
  pinned      boolean not null default false,
  sort_key    text not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);
create index chats_user_idx on chats (user_id);

create table blobs (
  id            uuid primary key,
  user_id       text not null,
  sha256        text not null,
  r2_key        text not null,
  mime          text not null,
  size          bigint not null,
  width         int,
  height        int,
  duration_ms   int,
  thumb_r2_key  text,
  status        blob_status not null default 'pending',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (user_id, sha256)              -- store each file once per user
);

create table items (
  id           uuid primary key,
  user_id      text not null,
  chat_id      uuid not null references chats (id),
  kind         item_kind not null,
  text         text,
  meta         jsonb,
  blob_id      uuid references blobs (id),
  reply_to_id  uuid references items (id),
  starred      boolean not null default false,
  device_id    text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  deleted_at   timestamptz,
  search       tsvector generated always as (
                 to_tsvector('simple',
                   coalesce(text, '') || ' ' ||
                   coalesce(meta ->> 'title', '') || ' ' ||
                   coalesce(meta ->> 'url', '') || ' ' ||
                   coalesce(meta ->> 'filename', ''))
               ) stored
);
create index items_chat_created_idx on items (chat_id, created_at);
create index items_user_kind_idx on items (user_id, kind, created_at);  -- "all links", "all media" views
create index items_search_idx on items using gin (search);

-- PowerSync reads changes through logical replication. (No longer used; see 0002_sync.sql.)
create publication powersync for table chats, items, blobs;
