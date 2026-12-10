-- Run only on a disposable, schema-only HARIS database. Each statement is its own transaction.
\set ON_ERROR_STOP on
do $$ begin
  if current_database() not like 'haris_case_%_check' then raise exception 'Separate test database required'; end if;
end $$;
select gen_random_uuid() as owner_a, gen_random_uuid() as owner_b, gen_random_uuid() as case_a,
       gen_random_uuid() as case_b, gen_random_uuid() as doc_a \gset
insert into auth.users(id,email) values (:'owner_a',:'owner_a'||'@example.invalid'),(:'owner_b',:'owner_b'||'@example.invalid');
insert into public.workspaces(id,user_id,title) values (:'case_a',:'owner_a','Sentetik A'),(:'case_b',:'owner_b','Sentetik B');
select set_config('haris.test_case_a',:'case_a',false),set_config('haris.test_case_b',:'case_b',false);
set role authenticated;
select set_config('request.jwt.claim.sub',:'owner_a',false);
insert into public.workspace_documents(id,user_id,workspace_id,filename,mime_type,size_bytes,status,extracted_text)
values (:'doc_a',:'owner_a',:'case_a','sentetik.txt','text/plain',12,'ready','İlk kayıt');
select max(step) as original from public.case_steps where workspace_id=:'case_a' \gset
update public.workspaces set title='İkinci kayıt',total_cost_usd=0.02 where id=:'case_a';
delete from public.workspace_documents where id=:'doc_a';
select max(step) as alternative from public.case_steps where workspace_id=:'case_a' \gset
select public.haris_case_continue(:'case_a',:'original',:'alternative') as fork \gset
update public.workspaces set title='Yeni sürüm' where id=:'case_a';
select max(step) as latest from public.case_steps where workspace_id=:'case_a' \gset
select set_config('haris.test_original',:'original',false),set_config('haris.test_alternative',:'alternative',false),
       set_config('haris.test_fork',:'fork',false),set_config('haris.test_latest',:'latest',false);
do $$
declare a uuid=current_setting('haris.test_case_a')::uuid; b uuid=current_setting('haris.test_case_b')::uuid;
  orig bigint=current_setting('haris.test_original')::bigint; alt bigint=current_setting('haris.test_alternative')::bigint;
  fork bigint=current_setting('haris.test_fork')::bigint; last_step bigint=current_setting('haris.test_latest')::bigint;
begin
  assert (select count(*) from public.case_steps where workspace_id=b)=0, 'Case isolation';
  assert (select parent_step=orig and continued_from=orig from public.case_steps where step=fork), 'Fork parent';
  assert (select parent_step=fork from public.case_steps where step=last_step), 'Continued lineage';
  assert public.haris_case_preview(a,orig)#>>'{workspace,title}'='Sentetik A', 'Original title';
  assert public.haris_case_preview(a,alt)#>>'{workspace,title}'='İkinci kayıt', 'Alternative title';
  assert public.haris_case_preview(a,last_step)#>>'{workspace,title}'='Yeni sürüm', 'Latest title';
  assert jsonb_array_length(public.haris_case_preview(a,alt)->'documents')=0, 'Original delete preserved';
  assert jsonb_array_length(public.haris_case_preview(a,last_step)->'documents')=1, 'Document restored';
  assert (select extracted_text from public.workspace_documents where workspace_id=a)='İlk kayıt', 'Contents restored';
  assert (select total_cost_usd from public.workspaces where id=a)=0.02, 'Usage retained';
  begin perform public.haris_case_continue(a,orig,alt); raise exception 'Unexpected stale success';
  exception when raise_exception then if sqlerrm not like 'Dava değişti%' then raise; end if; end;
  begin perform public.haris_case_preview(b,orig); raise exception 'Unexpected preview';
  exception when raise_exception then if sqlerrm<>'Adım bulunamadı' then raise; end if; end;
  begin update public.case_steps set label='changed' where workspace_id=a; raise exception 'History writable';
  exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claim.sub',:'owner_b',false);
do $$ declare a uuid=current_setting('haris.test_case_a')::uuid;
begin
  assert (select count(*) from public.case_steps where workspace_id=a)=0, 'Other user can see steps';
  begin perform public.haris_case_continue(a,current_setting('haris.test_original')::bigint,current_setting('haris.test_latest')::bigint);
    raise exception 'Unexpected access'; exception when raise_exception then if sqlerrm<>'Dava bulunamadı' then raise; end if; end;
end $$;
select 'Case history assertions passed' as result;
