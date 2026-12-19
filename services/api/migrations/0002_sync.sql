-- Chat Drive: our own sync (see docs/ARCHITECTURE.md, "Sync protocol").
--
-- Every row a device can see carries a per-user, strictly increasing `version`.
-- A device pulls "everything of mine with version > my cursor".
--
-- Why a per-user counter instead of a global sequence: sequence values can commit out of order
-- (A takes 10, B takes 11, B commits first, a pull at cursor 11 then misses A).
-- Here, bumping sync_users.version locks that user's row until the transaction commits.
-- So a user's writes are serialized, and versions become visible in commit order.
-- Every writer goes through the trigger: pushes, link previews, thumbnail jobs.

create table sync_users (
  user_id  text primary key,
  version  bigint not null default 0
);

-- One row per installed app (device). Makes pushes idempotent: a mutation id <= last_mutation_id
-- was already applied and gets skipped.
create table sync_clients (
  client_id         text primary key,
  user_id           text not null,
  last_mutation_id  bigint not null default 0,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index sync_clients_user_idx on sync_clients (user_id);

-- Stamps the next per-user version on every insert or update; the server owns updated_at.
create function bump_sync_version() returns trigger
language plpgsql as $$
begin
  insert into sync_users as su (user_id, version) values (new.user_id, 1)
  on conflict (user_id) do update set version = su.version + 1
  returning su.version into new.version;
  new.updated_at := now();
  return new;
end
$$;

alter table chats add column version bigint not null default 0;
alter table items add column version bigint not null default 0;
alter table blobs add column version bigint not null default 0;

create trigger chats_sync_version before insert or update on chats
  for each row execute function bump_sync_version();
create trigger items_sync_version before insert or update on items
  for each row execute function bump_sync_version();
create trigger blobs_sync_version before insert or update on blobs
  for each row execute function bump_sync_version();

create index chats_user_version_idx on chats (user_id, version);
create index items_user_version_idx on items (user_id, version);
create index blobs_user_version_idx on blobs (user_id, version);

-- 0001 created a publication for PowerSync, which we no longer use. It's harmless (no subscribers).
-- Drop it when convenient:
--   drop publication if exists powersync;
