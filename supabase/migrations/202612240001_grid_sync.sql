-- EzGrid 主台账。用 Supabase SQL Editor 管理身份执行。可重复运行，保留数据。
begin;
create schema if not exists ezgrid_private;
revoke all on schema ezgrid_private from public, anon, authenticated;
create table if not exists ezgrid_private.creation_permits (user_id uuid primary key);
create table if not exists ezgrid_private.ledgers (
  id uuid primary key default gen_random_uuid(),
  sync_code text not null unique check (sync_code ~ '^[0-9]{9}$'),
  owner_id uuid not null,
  revision bigint not null default 0 check (revision >= 0),
  updated_at timestamptz not null default now()
);
create table if not exists ezgrid_private.ledger_devices (
  ledger_id uuid not null references ezgrid_private.ledgers(id),
  user_id uuid not null,
  device_name text not null check (length(device_name) between 1 and 40),
  state text not null check (state in ('pending','active','revoked')),
  requested_at timestamptz not null default now(),
  request_id uuid not null default gen_random_uuid(),
  primary key (ledger_id,user_id)
);
create table if not exists ezgrid_private.attempts (
  user_id uuid primary key, window_start timestamptz not null, hits int not null
);
create table if not exists ezgrid_private.ledger_snapshots (
  ledger_id uuid not null references ezgrid_private.ledgers(id),
  revision bigint not null, author uuid not null, created_at timestamptz not null default now(),
  document jsonb not null, primary key (ledger_id,revision)
);
-- 保留小型提交回执。晚到的重试不能产生新版本。
create table if not exists ezgrid_private.ledger_changes (
  ledger_id uuid not null references ezgrid_private.ledgers(id),
  command_id uuid not null, author uuid not null, request_hash bytea not null,
  revision bigint not null, changes jsonb not null, created_at timestamptz not null default now(),
  primary key (ledger_id,command_id), published boolean not null default true
);
-- 相同内容也记命令回执，只有实际发布的命令出现在版本目录。
alter table ezgrid_private.ledger_changes add column if not exists published boolean not null default true;
alter table ezgrid_private.ledger_changes drop constraint if exists ledger_changes_ledger_id_revision_key;
create unique index if not exists ezg_published_revision on ezgrid_private.ledger_changes(ledger_id,revision) where published;
-- 物理移除保留删除记录，软删除/作废时间仍保存在原始行。历史快照裁剪不会抹掉删除记录。
create table if not exists ezgrid_private.tombstones (
  ledger_id uuid not null references ezgrid_private.ledgers(id), revision bigint not null,
  entity_id uuid not null, area text not null, deleted_at timestamptz not null default now(),
  primary key (ledger_id,revision,entity_id)
);
-- Realtime 只传版本号。正文和设备信息只允许授权函数访问。
create table if not exists public.ezg_heads (
  ledger_id uuid primary key references ezgrid_private.ledgers(id), revision bigint not null
);
revoke all on all tables in schema ezgrid_private from public, anon, authenticated;
revoke all on public.ezg_heads from public, anon, authenticated;
alter table public.ezg_heads enable row level security;
grant select on public.ezg_heads to authenticated;

create or replace function ezgrid_private.is_member(lid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from ezgrid_private.ledger_devices
    where ledger_id=lid and user_id=auth.uid() and state='active')
$$;
revoke all on function ezgrid_private.is_member(uuid) from public, anon;
grant execute on function ezgrid_private.is_member(uuid) to authenticated;
drop policy if exists ezg_read_member_head on public.ezg_heads;
create policy ezg_read_member_head on public.ezg_heads for select to authenticated
  using (ezgrid_private.is_member(ledger_id));
do $$ begin
  if exists (select from pg_publication where pubname='supabase_realtime' and not puballtables)
    and not exists (select from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='ezg_heads') then
    alter publication supabase_realtime add table public.ezg_heads;
  end if;
end $$;

-- 只认 auth.uid()。固定码只负责定位，不能读取账本或批准申请。
create or replace function public.ezg_pair(p_code text, p_name text, p_create boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid(); l ezgrid_private.ledgers; d ezgrid_private.ledger_devices; n int;
begin
  if uid is null or p_code is null or p_code !~ '^[0-9]{9}$' or coalesce(length(trim(p_name)),0) not between 1 and 40 then
    raise exception 'INVALID_PAIR';
  end if;
  insert into ezgrid_private.attempts as a values (uid,now(),1)
    on conflict (user_id) do update set
      hits=case when a.window_start < now()-interval '10 minutes' then 1 else a.hits+1 end,
      window_start=case when a.window_start < now()-interval '10 minutes' then now() else a.window_start end
    returning hits into n;
  if n>12 then return jsonb_build_object('state','limited'); end if;
  select * into l from ezgrid_private.ledgers where sync_code=p_code for update;
  -- 没有建账许可的访客不能通过创建接口判断某个同步码是否已用。
  if p_create and l.owner_id is distinct from uid and
     not exists(select 1 from ezgrid_private.creation_permits where user_id=uid) then
    return jsonb_build_object('state','permit');
  end if;
  if p_create and l.id is null then
    delete from ezgrid_private.creation_permits where user_id=uid;
    if not found then return jsonb_build_object('state','permit'); end if;
    insert into ezgrid_private.ledgers(sync_code,owner_id) values(p_code,uid)
      on conflict (sync_code) do nothing returning * into l;
    if not found then
      insert into ezgrid_private.creation_permits(user_id) values(uid) on conflict do nothing;
      return jsonb_build_object('state','unavailable');
    end if;
    insert into public.ezg_heads values(l.id,0);
    insert into ezgrid_private.ledger_devices(ledger_id,user_id,device_name,state) values(l.id,uid,trim(p_name),'active');
  elsif p_create and l.owner_id<>uid then
    return jsonb_build_object('state','unavailable');
  end if;
  -- 未知码和待批准均不返回账本信息。用设备身份编号与原设备核对。
  if l.id is null then return jsonb_build_object('state','pending'); end if;
  select * into d from ezgrid_private.ledger_devices where user_id=uid and ledger_id=l.id;
  if d.state='active' then
    return jsonb_build_object('state','active','ledgerId',l.id,'owner',l.owner_id=uid,'deviceId',uid,'name',d.device_name);
  end if;
  if d.state='revoked' then return jsonb_build_object('state','revoked'); end if;
  if d.user_id is null or d.requested_at < now()-interval '10 minutes' then
    insert into ezgrid_private.ledger_devices(ledger_id,user_id,device_name,state) values(l.id,uid,trim(p_name),'pending')
      on conflict (ledger_id,user_id) do update set device_name=excluded.device_name, requested_at=now(),request_id=gen_random_uuid();
  end if;
  return jsonb_build_object('state','pending');
end $$;

create or replace function public.ezg_devices(p_ledger uuid,p_request uuid default null,p_action text default 'list')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); l ezgrid_private.ledgers;
begin
  select * into l from ezgrid_private.ledgers where id=p_ledger for update;
  if uid is null or l.owner_id is distinct from uid or not ezgrid_private.is_member(p_ledger) then raise exception 'FORBIDDEN'; end if;
  if p_action in ('approve','reject','revoke') then
    update ezgrid_private.ledger_devices set state=case when p_action='approve' then 'active' else 'revoked' end
      where ledger_id=p_ledger and request_id=p_request and user_id<>uid
      and ((p_action='revoke' and state='active') or (p_action<>'revoke' and state='pending' and requested_at>=now()-interval '10 minutes'));
    if not found then raise exception 'STALE_REQUEST'; end if;
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('requestId',request_id,'deviceId',user_id,'name',device_name,
    'state',state,'owner',user_id=uid,'at',requested_at) order by requested_at desc),'[]'::jsonb)
    from ezgrid_private.ledger_devices where ledger_id=p_ledger and
      (state='active' or (state='pending' and requested_at>=now()-interval '10 minutes')));
end $$;

-- 0 为版本号，-1 为历史目录，正整数为指定版本。
create or replace function public.ezg_read(p_ledger uuid,p_revision bigint default 0)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare h bigint; result jsonb;
begin
  if not ezgrid_private.is_member(p_ledger) then raise exception 'FORBIDDEN'; end if;
  select revision into h from ezgrid_private.ledgers where id=p_ledger;
  if p_revision=0 then return jsonb_build_object('head',h); end if;
  if p_revision=-1 then
    return (select coalesce(jsonb_agg(jsonb_build_object('revision',s.revision,'at',s.created_at,'name',d.device_name,
      'changes',c.changes) order by s.revision desc),'[]'::jsonb)
      from ezgrid_private.ledger_snapshots s join ezgrid_private.ledger_changes c using(ledger_id,revision)
      join ezgrid_private.ledger_devices d on d.ledger_id=s.ledger_id and d.user_id=s.author where s.ledger_id=p_ledger and c.published);
  end if;
  select jsonb_build_object('head',h,'revision',revision,'document',document) into result
    from ezgrid_private.ledger_snapshots where ledger_id=p_ledger and revision=p_revision;
  if result is null then raise exception 'MISSING_REVISION'; end if;
  return result;
end $$;

create or replace function public.ezg_commit(p_ledger uuid,p_expected bigint,p_command uuid,p_document jsonb,p_changes jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid(); h bigint; prev jsonb; req bytea; receipt ezgrid_private.ledger_changes;
  areas constant text[] := array['records','stocks','batches','auditLogs','rebuyExecutions','plans','extraTargets',
      'buyTargets','hedges','merges','chainLinks','chainConversions','bookingReceipts'];
begin
  -- 所有修改和授权共用账本行锁。校验、提交、通知和裁剪在同一事务。
  select revision into h from ezgrid_private.ledgers where id=p_ledger for update;
  if not ezgrid_private.is_member(p_ledger) then raise exception 'FORBIDDEN'; end if;
  if p_command is null or p_expected is null or p_document is null or p_changes is null or
    jsonb_typeof(p_changes)<>'object' or octet_length(p_changes::text)>32768 or octet_length(p_document::text)>4194304 or
    p_document->'protocol' is distinct from '1'::jsonb or p_document->'snapshot'->'schemaVersion' is distinct from '15'::jsonb or
    jsonb_typeof(p_document->'identities') is distinct from 'object' or
    jsonb_typeof(p_document->'snapshot'->'settings'->'deriveSellPrice') is distinct from 'boolean' or
    ((p_document->'snapshot') - areas - array['schemaVersion','exportedAt','settings']) <> '{}'::jsonb or
    ((p_document->'snapshot'->'settings')-'deriveSellPrice') <> '{}'::jsonb or
    exists (select 1 from unnest(areas) t
      where jsonb_typeof(p_document->'snapshot'->t) is distinct from 'array') then raise exception 'INVALID_DOCUMENT'; end if;
  if exists (select 1 from jsonb_each(p_changes) where key not in ('added','edited','deleted','restored','audits','records')
      or jsonb_typeof(value)<>'number' or value::text !~ '^[0-9]{1,8}$') then raise exception 'INVALID_DOCUMENT'; end if;
  req := sha256(convert_to(jsonb_build_array(p_expected,p_document,p_changes)::text,'UTF8'));
  select * into receipt from ezgrid_private.ledger_changes where ledger_id=p_ledger and command_id=p_command;
  if found then
    if receipt.author<>uid or receipt.request_hash<>req then raise exception 'COMMAND_MISMATCH'; end if;
    return jsonb_build_object('revision',receipt.revision,'head',h);
  end if;
  if p_expected<>h then raise exception 'STALE_HEAD'; end if;
  select document into prev from ezgrid_private.ledger_snapshots where ledger_id=p_ledger and revision=h;
  if h>0 and prev is null then raise exception 'MISSING_REVISION'; end if;
  if jsonb_array_length(p_document->'snapshot'->'records')=0 then raise exception 'EMPTY_LEDGER'; end if;
  if exists (
    with expected as (
      select t || ':' || (r->>(case when t='records' then 'sourceRow' else 'id' end)) k
      from unnest(areas) t cross join lateral jsonb_array_elements(p_document->'snapshot'->t) r
    ), supplied as (select key, value from jsonb_each_text(p_document->'identities'))
    select 1 from expected full join supplied on k=key where k is null or key is null or value is null or
      value !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    union all select 1 from expected group by k having count(*)>1
    union all select 1 from supplied group by value having count(*)>1
  ) then raise exception 'INVALID_DOCUMENT'; end if;
  if h>0 and ((prev->'snapshot')-'exportedAt')=((p_document->'snapshot')-'exportedAt') then
    insert into ezgrid_private.ledger_changes(ledger_id,command_id,author,request_hash,revision,changes,published)
      values(p_ledger,p_command,uid,req,h,'{}',false);
    return jsonb_build_object('revision',h,'head',h);
  end if;
  h := h+1;
  insert into ezgrid_private.tombstones(ledger_id,revision,entity_id,area)
    select p_ledger,h,old.value::uuid,split_part(old.key,':',1)
    from jsonb_each_text(prev->'identities') old
    left join jsonb_each_text(p_document->'identities') fresh on old.value=fresh.value
    where fresh.key is null;
  insert into ezgrid_private.ledger_snapshots(ledger_id,revision,author,document) values(p_ledger,h,uid,p_document);
  insert into ezgrid_private.ledger_changes(ledger_id,command_id,author,request_hash,revision,changes) values(p_ledger,p_command,uid,req,h,p_changes);
  update ezgrid_private.ledgers set revision=h,updated_at=now() where id=p_ledger;
  update public.ezg_heads set revision=h where ledger_id=p_ledger;
  delete from ezgrid_private.ledger_snapshots s where s.ledger_id=p_ledger and s.revision<=h-30 and s.revision not in (
    select max(revision) from ezgrid_private.ledger_snapshots where ledger_id=p_ledger
      and (created_at at time zone 'Asia/Shanghai')::date >= (now() at time zone 'Asia/Shanghai')::date - 29
      group by (created_at at time zone 'Asia/Shanghai')::date
  );
  return jsonb_build_object('revision',h,'head',h);
end $$;

revoke all on function public.ezg_pair(text,text,boolean), public.ezg_devices(uuid,uuid,text),
  public.ezg_read(uuid,bigint),public.ezg_commit(uuid,bigint,uuid,jsonb,jsonb) from public, anon;
grant execute on function public.ezg_pair(text,text,boolean), public.ezg_devices(uuid,uuid,text),
  public.ezg_read(uuid,bigint),public.ezg_commit(uuid,bigint,uuid,jsonb,jsonb) to authenticated;
commit;
