\set ON_ERROR_STOP on
-- migration under test (also applied by the loop above except it sorts last; apply here explicitly)
\i ../../../supabase/migrations/20261126120000_bpi_auto_deposits.sql
\i ../../../supabase/migrations/20261130120000_bpi_unique_amount_timer.sql
\i ../../../supabase/migrations/20261130140000_bpi_exact_amount_timer.sql
\i ../../../supabase/migrations/20261130160000_bpi_new_qr_and_privacy.sql

create or replace function pg_temp.expect(label text, got anyelement, want text) returns void language plpgsql as $$
begin
  if got::text is distinct from want::text then raise exception 'FAIL %: got %, want %', label, got, want; end if;
  raise notice 'ok   %', label;
end $$;

-- users
insert into auth.users(id,email) values
 ('00000000-0000-0000-0000-0000000000a1','user@example.com'),
 ('00000000-0000-0000-0000-0000000000a2','other@example.com'),
 ('00000000-0000-0000-0000-0000000000a3','blocked@example.com');
insert into public.profiles(id, full_name) select id, email from auth.users on conflict do nothing;
update public.profiles set is_blocked = true where id = '00000000-0000-0000-0000-0000000000a3';

create temp table args as select now() - interval '5 minutes' as t;
grant all on args to public;

-- 1) email match, no pending request -> created + credited
select pg_temp.expect('email match creates approved recharge',
  (public.credit_bpi_deposit('REF000000000001', 2200, 'user@example.com', 'X4153', 'X0026', 'G-Xchange', 'INSTAPAY', (select t from args), '<m1>')->>'result'), 'credited');
select pg_temp.expect('wallet credited 2200', (select wallet_balance from public.profiles where id='00000000-0000-0000-0000-0000000000a1'), '2200.00');

-- 2) replay of same reference -> duplicate, no double credit
select pg_temp.expect('replay is duplicate',
  (public.credit_bpi_deposit('REF000000000001', 2200, 'user@example.com', null, null, null, null, (select t from args), '<m1-again>')->>'result'), 'duplicate');
select pg_temp.expect('wallet unchanged after replay', (select wallet_balance from public.profiles where id='00000000-0000-0000-0000-0000000000a1'), '2200.00');

-- 3) deposit_code match on a pending request (note is only the code, lower-case typed)
insert into public.recharge_logs(user_id, amount, payment_method) values ('00000000-0000-0000-0000-0000000000a2', 500, 'BPI InstaPay');
select pg_temp.expect('code match credits pending request',
  (public.credit_bpi_deposit('REF000000000002', 500, 'pay ' || (select deposit_code from public.recharge_logs where user_id='00000000-0000-0000-0000-0000000000a2'),
    null,null,null,null,(select t from args),'<m2>')->>'result'), 'credited');
select pg_temp.expect('pending request now approved/bpi_auto',
  (select status||'/'||source from public.recharge_logs where user_id='00000000-0000-0000-0000-0000000000a2'), 'approved/bpi_auto');
select pg_temp.expect('other user wallet 500', (select wallet_balance from public.profiles where id='00000000-0000-0000-0000-0000000000a2'), '500.00');

-- 4) code matches but wrong amount -> unmatched, not credited
insert into public.recharge_logs(user_id, amount, payment_method) values ('00000000-0000-0000-0000-0000000000a2', 1000, 'BPI InstaPay');
select pg_temp.expect('amount mismatch not credited',
  (public.credit_bpi_deposit('REF000000000003', 999, (select deposit_code from public.recharge_logs where user_id='00000000-0000-0000-0000-0000000000a2' and status='pending'),
    null,null,null,null,(select t from args),'<m3>')->>'result'), 'unmatched');

-- 5) no note / unknown note -> unmatched
select pg_temp.expect('unknown note unmatched',
  (public.credit_bpi_deposit('REF000000000004', 1000, 'hello', null,null,null,null,(select t from args),'<m4>')->>'result'), 'unmatched');
select pg_temp.expect('empty note unmatched',
  (public.credit_bpi_deposit('REF000000000005', 1000, '', null,null,null,null,(select t from args),'<m5>')->>'result'), 'unmatched');

-- 6) stale transaction (old forwarded email) -> rejected
select pg_temp.expect('old transaction rejected',
  (public.credit_bpi_deposit('REF000000000006', 100, 'user@example.com', null,null,null,null, now() - interval '10 days','<m6>')->>'result'), 'rejected');

-- 7) blocked user -> unmatched for admin review
select pg_temp.expect('blocked user not credited',
  (public.credit_bpi_deposit('REF000000000007', 100, 'blocked@example.com', null,null,null,null,(select t from args),'<m7>')->>'result'), 'unmatched');

-- 8) allow_create=false and no pending request -> unmatched
select pg_temp.expect('no pending + allow_create=false -> unmatched',
  (public.credit_bpi_deposit('REF000000000008', 321, 'user@example.com', null,null,null,null,(select t from args),'<m8>', 72, false)->>'result'), 'unmatched');

-- 9) email match prefers the user's own pending request of equal amount
insert into public.recharge_logs(user_id, amount, payment_method) values ('00000000-0000-0000-0000-0000000000a1', 750, 'BPI InstaPay');
select pg_temp.expect('email match uses pending request',
  (public.credit_bpi_deposit('REF000000000009', 750, 'USER@EXAMPLE.COM', null,null,null,null,(select t from args),'<m9>')->>'result'), 'credited');
select pg_temp.expect('no extra recharge row created', (select count(*) from public.recharge_logs where user_id='00000000-0000-0000-0000-0000000000a1' and amount=750), '1');

-- 10) invalid inputs
select pg_temp.expect('zero amount invalid', (public.credit_bpi_deposit('REF000000000010', 0, 'user@example.com')->>'result'), 'invalid');

-- 11) permissions: only service_role may call it
select pg_temp.expect('anon cannot execute', has_function_privilege('anon','public.credit_bpi_deposit(text,numeric,text,text,text,text,text,timestamptz,text,integer,boolean)','execute'), 'false');
select pg_temp.expect('authenticated cannot execute', has_function_privilege('authenticated','public.credit_bpi_deposit(text,numeric,text,text,text,text,text,timestamptz,text,integer,boolean)','execute'), 'false');
select pg_temp.expect('service_role can execute', has_function_privilege('service_role','public.credit_bpi_deposit(text,numeric,text,text,text,text,text,timestamptz,text,integer,boolean)','execute'), 'true');


-- 13) SECURITY: a signed-in user cannot pick their own code/source to hijack other deposits
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
insert into public.recharge_logs(user_id, amount, payment_method, deposit_code, source)
  values ('00000000-0000-0000-0000-0000000000a2', 4000, 'Manual Bank', 'A', 'bpi_auto');
select set_config('request.jwt.claim.sub', '', false);
select pg_temp.expect('client-chosen code overwritten', (select length(deposit_code)||'/'||source from public.recharge_logs where amount=4000), '8/manual');
select pg_temp.expect('hijack attempt does not steal a deposit',
  (public.credit_bpi_deposit('REF000000000011', 4000, 'A random note with A in it', null,null,null,null,(select t from args),'<m11>')->>'result'), 'unmatched');
-- code embedded inside a longer token must not match
select pg_temp.expect('partial code token does not match',
  (public.credit_bpi_deposit('REF000000000012', 4000, 'x' || (select deposit_code from public.recharge_logs where amount=4000) || 'x', null,null,null,null,(select t from args),'<m12>')->>'result'), 'unmatched');
select pg_temp.expect('exact code (case-insensitive) matches',
  (public.credit_bpi_deposit('REF000000000013', 4000, lower((select deposit_code from public.recharge_logs where amount=4000)), null,null,null,null,(select t from args),'<m13>')->>'result'), 'credited');

-- 14) BPI request by a signed-in client: amount stays EXACT, 15 min window, tagged for matching
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
insert into public.recharge_logs(user_id, amount, payment_method) values ('00000000-0000-0000-0000-0000000000a1', 3000, 'BPI InstaPay');
select set_config('request.jwt.claim.sub', '', false);
select pg_temp.expect('amount unchanged (no centavos)', (select amount from public.recharge_logs where user_id='00000000-0000-0000-0000-0000000000a1' and amount_tagged), '3000.00');
select pg_temp.expect('window is about 15 minutes',
  (select expires_at > now() + interval '14 minutes' and expires_at <= now() + interval '15 minutes 5 seconds'
   from public.recharge_logs where user_id='00000000-0000-0000-0000-0000000000a1' and amount_tagged), 'true');

-- 14b) another user cannot hold the same exact amount at the same time; a different amount is fine
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
do $$ begin
  insert into public.recharge_logs(user_id, amount, payment_method) values ('00000000-0000-0000-0000-0000000000a2', 3000, 'BPI InstaPay');
  raise exception 'FAIL: second user got the same exact amount';
exception when others then
  if sqlerrm like 'BPI_AMOUNT_BUSY:%' then raise notice 'ok   same exact amount refused (%)', sqlerrm;
  else raise; end if;
end $$;
insert into public.recharge_logs(user_id, amount, payment_method) values ('00000000-0000-0000-0000-0000000000a2', 3500, 'BPI InstaPay');
select set_config('request.jwt.claim.sub', '', false);

-- 15) empty note + exact amount inside the window -> credited to the one holder
select pg_temp.expect('empty note + exact amount credits the right user',
  (public.credit_bpi_deposit('REF000000000021', 3000, '', null,null,null,null, now(), '<m21>')->>'result'), 'credited');
select pg_temp.expect('that request is approved/bpi_auto',
  (select status||'/'||source from public.recharge_logs where user_id='00000000-0000-0000-0000-0000000000a1' and amount = 3000 and amount_tagged), 'approved/bpi_auto');
select pg_temp.expect('users see a neutral note, not how it was verified',
  (select admin_note from public.recharge_logs where user_id='00000000-0000-0000-0000-0000000000a1' and amount = 3000 and amount_tagged), 'Verified automatically');
select pg_temp.expect('the other user request is still pending',
  (select status from public.recharge_logs where user_id='00000000-0000-0000-0000-0000000000a2' and amount = 3500), 'pending');

-- 16) a different amount never matches
select pg_temp.expect('different amount is not credited',
  (public.credit_bpi_deposit('REF000000000022', 3001, '', null,null,null,null, now(), '<m22>')->>'result'), 'unmatched');

-- 17) late payment (after the window) is NOT auto-credited by amount, but the deposit code still credits it
update public.recharge_logs set created_at = now() - interval '40 minutes', expires_at = now() - interval '25 minutes'
  where user_id='00000000-0000-0000-0000-0000000000a2' and amount = 3500;
select pg_temp.expect('late payment goes to admin review',
  (public.credit_bpi_deposit('REF000000000023', 3500, '', null,null,null,null, now() - interval '5 minutes', '<m23>')->>'result'), 'unmatched');
select pg_temp.expect('late payment with deposit code still credits',
  (public.credit_bpi_deposit('REF000000000024', 3500,
     (select deposit_code from public.recharge_logs where user_id='00000000-0000-0000-0000-0000000000a2' and amount = 3500),
     null,null,null,null, now() - interval '5 minutes', '<m24>')->>'result'), 'credited');

-- 17b) the same user asking again for the same amount supersedes his older request
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
insert into public.recharge_logs(user_id, amount, payment_method) values ('00000000-0000-0000-0000-0000000000a1', 4200, 'BPI InstaPay');
insert into public.recharge_logs(user_id, amount, payment_method) values ('00000000-0000-0000-0000-0000000000a1', 4200, 'BPI InstaPay');
select set_config('request.jwt.claim.sub', '', false);
select pg_temp.expect('only one active request per amount for the same user',
  (select count(*) from public.recharge_logs where user_id='00000000-0000-0000-0000-0000000000a1' and amount = 4200 and amount_tagged), '1');
select pg_temp.expect('exact amount still credits (one candidate)',
  (public.credit_bpi_deposit('REF000000000025', 4200, '', null,null,null,null, now(), '<m25>')->>'result'), 'credited');

-- 18) clients cannot choose expires_at / amount_tagged
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
insert into public.recharge_logs(user_id, amount, payment_method, expires_at, amount_tagged)
  values ('00000000-0000-0000-0000-0000000000a2', 4500, 'Manual Bank', now() + interval '10 years', true);
select set_config('request.jwt.claim.sub', '', false);
select pg_temp.expect('client-chosen expiry/tag ignored',
  (select coalesce(expires_at::text,'null')||'/'||amount_tagged from public.recharge_logs where amount = 4500), 'null/false');

create temp table cnt as select count(*) as c from public.bpi_email_deposits;
grant all on cnt to public;

-- 12) migration is re-runnable
\i ../../../supabase/migrations/20261126120000_bpi_auto_deposits.sql
\i ../../../supabase/migrations/20261130120000_bpi_unique_amount_timer.sql
\i ../../../supabase/migrations/20261130140000_bpi_exact_amount_timer.sql
\i ../../../supabase/migrations/20261130160000_bpi_new_qr_and_privacy.sql
select pg_temp.expect('re-run keeps data', (select count(*) from public.bpi_email_deposits), (select c::text from cnt));
select 'ALL SQL TESTS PASSED' as result;
