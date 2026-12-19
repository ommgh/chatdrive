-- Chat Drive: server side of push (see docs/ARCHITECTURE.md, "Sync protocol").
--
-- 0001 created a publication for PowerSync, which we no longer use (no subscribers).
drop publication if exists powersync;

-- Applies one push in a single round trip. The Worker validates every mutation first (column
-- allowlists, types, sizes, blob ids) and passes only allowlisted columns in `values`, or marks
-- the mutation {"invalid": reason}. This function then, inside the caller's transaction:
--   1. upserts and locks the sync_clients row; another user's client → {"error":"client_user_mismatch"}
--   2. skips mutation ids <= last_mutation_id; a gap → {"error":"mutation_gap","last_mutation_id":n}
--   3. applies each mutation in its own subtransaction (BEGIN … EXCEPTION is a savepoint), so a
--      failing one (constraint, foreign row of another user, bad data) is skipped but still counted
--   4. saves last_mutation_id and returns the user's version, whether anything changed, inserted
--      link item ids (to unfurl) and the skipped mutations with reasons (to log).
-- user_id always comes from p_user (the verified token). version/updated_at come from the
-- bump_sync_version trigger; r2_key comes from the Worker (blobR2Key), status is always 'pending'.
--
-- ops element: {"id": n, "table": "chats"|"items"|"blobs", "op": "insert"|"update", "row_id": uuid,
--               "values": {column: value, …}}  or  {"id": n, "invalid": "reason"}

create or replace function sync_check_item_refs(p_user text, p_chat uuid, p_blob uuid, p_reply uuid)
returns void
language plpgsql
as $$
begin
  if p_chat is not null and not exists (select 1 from chats where id = p_chat and user_id = p_user) then
    raise exception 'chat_id % not found for this user', p_chat;
  end if;
  if p_blob is not null and not exists (select 1 from blobs where id = p_blob and user_id = p_user) then
    raise exception 'blob_id % not found for this user', p_blob;
  end if;
  if p_reply is not null and not exists (select 1 from items where id = p_reply and user_id = p_user) then
    raise exception 'reply_to_id % not found for this user', p_reply;
  end if;
end
$$;

create or replace function sync_apply_push(p_user text, p_client text, p_ops jsonb)
returns jsonb
language plpgsql
as $$
declare
  v_owner    text;
  v_last     bigint;
  v_next     bigint;
  v_op       jsonb;
  v_id       bigint;
  v_vals     jsonb;
  v_row      uuid;
  v_n        int;
  v_changed  boolean := false;
  v_applied  int := 0;
  v_links    jsonb := '[]';
  v_invalid  jsonb := '[]';
  v_version  bigint;
  c          chats%rowtype;
  i          items%rowtype;
  b          blobs%rowtype;
begin
  insert into sync_clients (client_id, user_id) values (p_client, p_user)
  on conflict (client_id) do nothing;
  select user_id, last_mutation_id into v_owner, v_last
  from sync_clients where client_id = p_client for update;
  if v_owner <> p_user then
    return jsonb_build_object('error', 'client_user_mismatch');
  end if;

  -- The new mutations must continue exactly from last_mutation_id.
  v_next := v_last + 1;
  for v_op in select value from jsonb_array_elements(p_ops) loop
    v_id := (v_op ->> 'id')::bigint;
    continue when v_id <= v_last;
    if v_id <> v_next then
      return jsonb_build_object('error', 'mutation_gap', 'last_mutation_id', v_last,
                                'expected', v_next, 'got', v_id);
    end if;
    v_next := v_next + 1;
  end loop;

  for v_op in select value from jsonb_array_elements(p_ops) loop
    v_id := (v_op ->> 'id')::bigint;
    continue when v_id <= v_last;
    if v_op ? 'invalid' then
      v_invalid := v_invalid || jsonb_build_object('id', v_id, 'reason', v_op ->> 'invalid');
      continue;
    end if;
    v_vals := coalesce(v_op -> 'values', '{}'::jsonb);
    begin
      v_row := (v_op ->> 'row_id')::uuid;
      v_n := 0;
      case (v_op ->> 'table') || '.' || (v_op ->> 'op')
      when 'chats.insert' then
        c := jsonb_populate_record(null::chats, v_vals);
        insert into chats (id, user_id, title, emoji, color, pinned, sort_key, created_at, deleted_at)
        values (v_row, p_user, c.title, c.emoji, c.color, coalesce(c.pinned, false), c.sort_key,
                coalesce(c.created_at, now()), c.deleted_at)
        on conflict do nothing;
        get diagnostics v_n = row_count;

      when 'chats.update' then
        c := jsonb_populate_record(null::chats, v_vals);
        update chats t set
          title      = case when v_vals ? 'title'      then c.title      else t.title      end,
          emoji      = case when v_vals ? 'emoji'      then c.emoji      else t.emoji      end,
          color      = case when v_vals ? 'color'      then c.color      else t.color      end,
          pinned     = case when v_vals ? 'pinned'     then c.pinned     else t.pinned     end,
          sort_key   = case when v_vals ? 'sort_key'   then c.sort_key   else t.sort_key   end,
          deleted_at = case when v_vals ? 'deleted_at' then c.deleted_at else t.deleted_at end
        where t.id = v_row and t.user_id = p_user;
        get diagnostics v_n = row_count;

      when 'items.insert' then
        i := jsonb_populate_record(null::items, v_vals);
        perform sync_check_item_refs(p_user, i.chat_id, i.blob_id, i.reply_to_id);
        insert into items (id, user_id, chat_id, kind, text, meta, blob_id, reply_to_id, starred,
                           device_id, created_at, deleted_at)
        values (v_row, p_user, i.chat_id, i.kind, i.text, i.meta, i.blob_id, i.reply_to_id,
                coalesce(i.starred, false), i.device_id, coalesce(i.created_at, now()), i.deleted_at)
        on conflict do nothing;
        get diagnostics v_n = row_count;
        if v_n > 0 and i.kind = 'link' then
          v_links := v_links || to_jsonb(v_row);
        end if;

      when 'items.update' then
        i := jsonb_populate_record(null::items, v_vals);
        if v_vals ? 'chat_id' then
          perform sync_check_item_refs(p_user, i.chat_id, null, null);
        end if;
        update items t set
          text       = case when v_vals ? 'text'       then i.text       else t.text       end,
          starred    = case when v_vals ? 'starred'    then i.starred    else t.starred    end,
          chat_id    = case when v_vals ? 'chat_id'    then i.chat_id    else t.chat_id    end,
          deleted_at = case when v_vals ? 'deleted_at' then i.deleted_at else t.deleted_at end
        where t.id = v_row and t.user_id = p_user;
        get diagnostics v_n = row_count;

      when 'blobs.insert' then
        b := jsonb_populate_record(null::blobs, v_vals);
        insert into blobs (id, user_id, sha256, r2_key, mime, size, width, height, duration_ms,
                           status, created_at)
        values (v_row, p_user, b.sha256, b.r2_key, b.mime, b.size, b.width, b.height, b.duration_ms,
                'pending', coalesce(b.created_at, now()))
        on conflict do nothing;
        get diagnostics v_n = row_count;

      when 'blobs.update' then
        b := jsonb_populate_record(null::blobs, v_vals);
        update blobs t set
          width       = case when v_vals ? 'width'       then b.width       else t.width       end,
          height      = case when v_vals ? 'height'      then b.height      else t.height      end,
          duration_ms = case when v_vals ? 'duration_ms' then b.duration_ms else t.duration_ms end
        where t.id = v_row and t.user_id = p_user;
        get diagnostics v_n = row_count;

      else
        raise exception 'unsupported mutation %.%', v_op ->> 'table', v_op ->> 'op';
      end case;
      v_applied := v_applied + 1;
      if v_n > 0 then
        v_changed := true;
      end if;
    exception when others then
      v_invalid := v_invalid || jsonb_build_object('id', v_id, 'reason', sqlerrm);
    end;
  end loop;

  if v_next - 1 > v_last then
    update sync_clients set last_mutation_id = v_next - 1, updated_at = now()
    where client_id = p_client;
  end if;
  select version into v_version from sync_users where user_id = p_user;

  return jsonb_build_object(
    'last_mutation_id', v_next - 1,
    'version', coalesce(v_version, 0),
    'changed', v_changed,
    'applied', v_applied,
    'link_item_ids', v_links,
    'invalid', v_invalid
  );
end
$$;
