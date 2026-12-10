-- Sadece aynı davaya ait kayıtlar geri yüklenir. Kullanım tutarları ve erişim izinleri sürüm dışıdır.
alter table public.workspace_documents add column if not exists visual_pages integer[];
alter table public.workspace_documents add column if not exists visual_file boolean;
update storage.buckets set allowed_mime_types = array_append(allowed_mime_types,'image/tiff')
where id='workspace-documents' and allowed_mime_types is not null and not ('image/tiff'=any(allowed_mime_types));

alter table public.agent_messages add column if not exists source_delivery jsonb;
alter table public.tabular_reviews add column if not exists source_delivery jsonb;
create table public.case_steps (
  step bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  parent_step bigint, continued_from bigint, tx bigint not null,
  label text not null, created_at timestamptz not null default clock_timestamp(),
  unique(workspace_id,tx), unique(workspace_id,step)
);
create table public.case_step_rows (
  workspace_id uuid not null, step bigint not null, entity text not null, row_id uuid not null, value jsonb,
  primary key(step,entity,row_id),
  foreign key(workspace_id,step) references public.case_steps(workspace_id,step) on delete cascade
);
create index case_step_lookup on public.case_step_rows(workspace_id,entity,row_id,step desc);
alter table public.case_steps enable row level security;
alter table public.case_step_rows enable row level security;
revoke all on public.case_steps, public.case_step_rows from public,anon,authenticated;
grant select on public.case_steps to authenticated;
create policy case_steps_owner on public.case_steps for select to authenticated using
  (exists(select 1 from public.workspaces w where w.id=workspace_id and w.user_id=(select auth.uid())));

create schema if not exists haris_history;
revoke all on schema haris_history from public,anon,authenticated;

create function haris_history.entities() returns text[] language sql immutable as $$
  select array['workspaces','workspace_documents','agent_runs','agent_messages','petition_versions',
    'matter_memory','agent_scratchpad','chat_summaries','tabular_reviews','workspace_parties','workspace_document_chunks'];
$$;

create function haris_history.record(w uuid,t text,k uuid,v jsonb,l text) returns void
language plpgsql security definer set search_path=pg_catalog, public as $$
declare current_step bigint; last_step bigint; origin bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended(w::text,7351));
  select step into current_step from public.case_steps where workspace_id=w and tx=txid_current();
  if current_step is null then
    select max(step) into last_step from public.case_steps where workspace_id=w;
    origin := nullif(current_setting('haris.history_origin',true),'')::bigint;
    insert into public.case_steps(workspace_id,parent_step,continued_from,tx,label)
      values(w,coalesce(origin,last_step),origin,txid_current(),case when origin is null then l else 'Kaydedilmiş adımdan devam' end)
      returning step into current_step;
  end if;
  insert into public.case_step_rows(workspace_id,step,entity,row_id,value) values(w,current_step,t,k,v)
  on conflict(step,entity,row_id) do update set value=excluded.value;
end $$;

create function haris_history.capture() returns trigger language plpgsql security definer
set search_path=pg_catalog, public as $$
declare row_data jsonb; w uuid; owner_id uuid; label text;
begin
  if tg_op='DELETE' then row_data=to_jsonb(old); else row_data=to_jsonb(new); end if;
  w=(case when tg_table_name='workspaces' then row_data->>'id' else row_data->>'workspace_id' end)::uuid;
  select user_id into owner_id from public.workspaces where id=w;
  if owner_id is null then return null; end if;
  if row_data ? 'user_id' and (row_data->>'user_id')::uuid is distinct from owner_id then raise exception 'Dava sahibi eşleşmedi'; end if;
  label=case tg_table_name when 'workspaces' then (case when tg_op='INSERT' then 'Yeni dava' else 'Dava ayarları ve süreç' end)
    when 'workspace_documents' then 'Belge · '||coalesce(row_data->>'filename','') when 'agent_runs' then 'Analiz · '||(row_data->>'agent_id')
    when 'agent_messages' then 'Yazışma' when 'petition_versions' then 'Dilekçe sürümü' when 'matter_memory' then 'Dava hafızası'
    when 'workspace_document_chunks' then 'Belge dizini' when 'workspace_parties' then 'Taraf bilgisi'
    when 'tabular_reviews' then 'Belge tablosu' else 'Çalışma kaydı' end;
  perform haris_history.record(w,tg_table_name,(row_data->>'id')::uuid,case when tg_op='DELETE' then null else row_data end,label);
  return null;
end $$;

-- Mevcut davaların o anki durumu başlangıç kaydıdır. Eski işlemlerin tarihi tahmin edilmez.
do $$
declare t text; w record; r record;
begin
  foreach t in array haris_history.entities() loop
    execute format('lock table public.%I in share row exclusive mode',t);
  end loop;
  for w in select * from public.workspaces loop
    perform haris_history.record(w.id,'workspaces',w.id,to_jsonb(w),'Başlangıç kaydı');
    foreach t in array (haris_history.entities())[2:11] loop
      for r in execute format('select id,to_jsonb(s) as value from public.%I s where workspace_id=$1',t) using w.id loop
        perform haris_history.record(w.id,t,r.id,r.value,'Başlangıç kaydı');
      end loop;
    end loop;
  end loop;
  foreach t in array haris_history.entities() loop
    execute format('create trigger case_history_write after insert or update or delete on public.%I for each row execute function haris_history.capture()',t);
  end loop;
end $$;

create function haris_history.at_step(w uuid,s bigint,t text)
returns table(row_id uuid,value jsonb) language sql stable set search_path=pg_catalog,public as $$
  select x.row_id,x.value from (
    select distinct on (r.row_id) r.row_id,r.value from public.case_step_rows r
    where r.workspace_id=w and r.entity=t and r.step<=s order by r.row_id,r.step desc
  ) x where x.value is not null;
$$;

create function public.haris_case_preview(p_workspace uuid,p_step bigint)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if not exists(select 1 from public.workspaces w join public.case_steps s on s.workspace_id=w.id
    where w.id=p_workspace and w.user_id=auth.uid() and s.step=p_step) then raise exception 'Adım bulunamadı'; end if;
  return jsonb_build_object(
    'workspace',(select value - 'user_id' from haris_history.at_step(p_workspace,p_step,'workspaces')),
    'documents',(select coalesce(jsonb_agg(jsonb_build_object('filename',value->>'filename','status',value->>'status') order by value->>'created_at'),'[]') from haris_history.at_step(p_workspace,p_step,'workspace_documents')),
    'outputs',(select coalesce(jsonb_agg(jsonb_build_object('agent',value->>'agent_id','round',value->'round_number','content',value->>'content') order by value->>'started_at'),'[]') from haris_history.at_step(p_workspace,p_step,'agent_runs')),
    'petition',(select value->>'content_markdown' from haris_history.at_step(p_workspace,p_step,'petition_versions') order by (value->>'version_number')::int desc limit 1));
end $$;

create function public.haris_case_continue(p_workspace uuid,p_step bigint,p_expected_head bigint)
returns bigint language plpgsql security definer set search_path=pg_catalog,public as $$
declare w public.workspaces; prior jsonb; t text; tables text[]; i integer; cols text; head bigint;
begin
  select * into w from public.workspaces where id=p_workspace and user_id=auth.uid() for update;
  if w.id is null then raise exception 'Dava bulunamadı'; end if;
  perform pg_advisory_xact_lock(hashtextextended(w.id::text,7351));
  select max(step) into head from public.case_steps where workspace_id=w.id;
  if head is distinct from p_expected_head then raise exception 'Dava değişti. Geçmişi yenileyin.'; end if;
  if w.orchestration_status='running' and w.updated_at > now()-interval '6 minutes' then raise exception 'Çalışan analiz bittikten sonra devam edin.'; end if;
  if not exists(select 1 from public.case_steps where workspace_id=w.id and step=p_step) then raise exception 'Adım bu davaya ait değil'; end if;
  select value into strict prior from haris_history.at_step(w.id,p_step,'workspaces');
  perform set_config('haris.history_origin',p_step::text,true);
  -- Faturalandırma sayaçlarını ve sahipliği koru. Devam için eski süreç çalışıyor kabul edilmez.
  update public.workspaces set title=prior->>'title',case_description=prior->>'case_description',case_type=prior->>'case_type',
    status=prior->>'status',current_round=(prior->>'current_round')::int,
    orchestration_status=case when prior->>'orchestration_status'='running' then 'paused_for_user' else prior->>'orchestration_status' end,
    preferences=prior->'preferences',court=prior->>'court',esas_no=prior->>'esas_no',updated_at=now() where id=w.id;
  tables=(haris_history.entities())[2:11];
  -- Önce bağımlı satırları kaldır, sonra hedef kayıtlardaki gerçek kimliklerle yeniden bağla.
  for i in reverse array_length(tables,1)..1 loop
    t=tables[i];
    execute format('delete from public.%I cur where workspace_id=$1 and not exists
      (select 1 from haris_history.at_step($1,$2,$3) s where s.row_id=cur.id)',t) using w.id,p_step,t;
  end loop;
  foreach t in array tables loop
    select string_agg(format('%1$I=excluded.%1$I',a.attname),',') into cols from pg_attribute a
      where a.attrelid=format('public.%I',t)::regclass and a.attnum>0 and not a.attisdropped and a.attname not in ('id','workspace_id','user_id');
    execute format('insert into public.%1$I as dst select (jsonb_populate_record(null::public.%1$I,s.value)).*
      from haris_history.at_step($1,$2,$3) s left join public.%1$I cur on cur.id=s.row_id
      where (cur.id is null or (cur.workspace_id=$1 and to_jsonb(cur) is distinct from s.value))
      and (not s.value ? ''user_id'' or (s.value->>''user_id'')::uuid=$4)
      on conflict(id) do update set %2$s where dst.workspace_id=$1',t,cols) using w.id,p_step,t,w.user_id;
  end loop;
  -- Yarım bir yükleme geri çağrıldıysa kullanıcı yeniden deneyebilsin.
  update public.workspace_documents set status='error',error_message='Eski adımdaki belge işlemi yarım. Yeniden okumayı seçin.'
    where workspace_id=w.id and status in ('uploading','extracting','classifying');
  return (select max(step) from public.case_steps where workspace_id=w.id);
end $$;
revoke all on function public.haris_case_preview(uuid,bigint), public.haris_case_continue(uuid,bigint,bigint) from public, anon;
grant execute on function public.haris_case_preview(uuid,bigint), public.haris_case_continue(uuid,bigint,bigint) to authenticated;
revoke all on all functions in schema haris_history from public,anon,authenticated;

-- Belge değiştiğinde eski analiz geçmişte kalır; yeni evrakla yeniden inceleme gerekir.
create function haris_history.documents_changed() returns trigger language plpgsql security definer
set search_path=pg_catalog,public as $$
declare w uuid;
begin
  if nullif(current_setting('haris.history_origin',true),'') is not null then return null; end if;
  if tg_op='DELETE' then w=old.workspace_id; else w=new.workspace_id; end if;
  update public.workspaces set orchestration_status='idle',current_round=0,
    preferences=preferences-'activeRunSince'-'pendingCheckpoint',updated_at=now()
  where id=w and orchestration_status in ('paused_for_user','completed','error');
  return null;
end $$;
create trigger document_change_requires_review after insert or delete or update of extracted_text,visual_file,visual_pages on public.workspace_documents
for each row execute function haris_history.documents_changed();
revoke all on function haris_history.documents_changed() from public,anon,authenticated;
