-- Swarm explorer: accounts, teams, sites and inspections.
--
-- The rule behind everything here: you can only see rows that belong to a team
-- you are in, and only do what your role allows. The database enforces this
-- itself (row level security), so a bug in the web page cannot leak data.
--
--   admin      runs the team: people, sites, everything below
--   inspector  adds sites and inspections, marks problems as fixed
--   manager    reads reports

create schema if not exists private;
create type public.team_role as enum ('admin', 'inspector', 'manager');

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  created_at timestamptz not null default now()
);

create table public.teams (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  created_at timestamptz not null default now()
);

create table public.members (
  team_id uuid not null references public.teams on delete cascade,
  user_id uuid not null references public.profiles on delete cascade,
  role public.team_role not null default 'manager',
  joined_at timestamptz not null default now(),
  primary key (team_id, user_id)
);
create index members_user on public.members (user_id);

create table public.invites (
  code text primary key,
  team_id uuid not null references public.teams on delete cascade,
  role public.team_role not null,
  expires_at timestamptz not null default now() + interval '7 days'
);
create index invites_team on public.invites (team_id);

create table public.sites (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  plan jsonb not null,                      -- which building: a built-in map or a scanned one
  created_at timestamptz not null default now(),
  unique (id, team_id),
  check (pg_column_size(plan) < 40000)
);
create index sites_team on public.sites (team_id);

create table public.inspections (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null,
  team_id uuid not null,
  created_by uuid default auth.uid() references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  seconds real not null check (seconds >= 0),
  explored real not null check (explored between 0 and 1),
  robots int not null check (robots between 1 and 200),
  metres real not null check (metres >= 0),
  map text not null check (char_length(map) < 30000),
  unique (id, team_id),
  foreign key (site_id, team_id) references public.sites (id, team_id) on delete cascade
);
create index inspections_site on public.inspections (site_id, created_at desc);
create index inspections_team on public.inspections (team_id);
create index inspections_author on public.inspections (created_by);

create table public.findings (
  id uuid primary key default gen_random_uuid(),
  inspection_id uuid not null,
  team_id uuid not null,
  type text not null check (type in ('blocked', 'safety', 'crack', 'hidden')),
  title text not null check (char_length(title) <= 120),
  detail text not null default '' check (char_length(detail) <= 300),
  x real not null, y real not null,
  score int not null check (score between 0 and 100),
  sure real not null check (sure between 0 and 1),
  width real,                               -- cracks only, in millimetres
  seen_by_ai boolean not null default false,
  photo text check (char_length(photo) < 90000),
  fixed_at timestamptz,
  foreign key (inspection_id, team_id) references public.inspections (id, team_id) on delete cascade
);
create index findings_inspection on public.findings (inspection_id);
create index findings_team on public.findings (team_id);

-- What is my role in this team? Empty if I am not in it.
create function private.my_role(team uuid) returns public.team_role
language sql stable security definer set search_path = '' as $$
  select role from public.members where team_id = team and user_id = (select auth.uid())
$$;
create function private.shares_team_with(person uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members a join public.members b using (team_id)
                 where a.user_id = (select auth.uid()) and b.user_id = person)
$$;
revoke all on function private.my_role(uuid), private.shares_team_with(uuid) from public;
grant usage on schema private to authenticated;
grant execute on function private.my_role(uuid), private.shares_team_with(uuid) to authenticated;

alter table public.profiles enable row level security;
alter table public.teams enable row level security;
alter table public.members enable row level security;
alter table public.invites enable row level security;
alter table public.sites enable row level security;
alter table public.inspections enable row level security;
alter table public.findings enable row level security;

create policy "see yourself and your team" on public.profiles for select to authenticated
  using (id = (select auth.uid()) or private.shares_team_with(id));
create policy "rename yourself" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "members see their team" on public.teams for select to authenticated
  using (private.my_role(id) is not null);
create policy "admins rename the team" on public.teams for update to authenticated
  using (private.my_role(id) = 'admin') with check (private.my_role(id) = 'admin');
create policy "admins delete the team" on public.teams for delete to authenticated
  using (private.my_role(id) = 'admin');

create policy "members see each other" on public.members for select to authenticated
  using (private.my_role(team_id) is not null);

create policy "admins see invites" on public.invites for select to authenticated
  using (private.my_role(team_id) = 'admin');
create policy "admins cancel invites" on public.invites for delete to authenticated
  using (private.my_role(team_id) = 'admin');

create policy "members see sites" on public.sites for select to authenticated
  using (private.my_role(team_id) is not null);
create policy "admins and inspectors add sites" on public.sites for insert to authenticated
  with check (private.my_role(team_id) in ('admin', 'inspector'));
create policy "admins and inspectors rename sites" on public.sites for update to authenticated
  using (private.my_role(team_id) in ('admin', 'inspector')) with check (private.my_role(team_id) in ('admin', 'inspector'));
create policy "admins delete sites" on public.sites for delete to authenticated
  using (private.my_role(team_id) = 'admin');

create policy "members see inspections" on public.inspections for select to authenticated
  using (private.my_role(team_id) is not null);
create policy "admins and inspectors add inspections" on public.inspections for insert to authenticated
  with check (private.my_role(team_id) in ('admin', 'inspector') and created_by = (select auth.uid()));
create policy "admins delete inspections" on public.inspections for delete to authenticated
  using (private.my_role(team_id) = 'admin');

create policy "members see findings" on public.findings for select to authenticated
  using (private.my_role(team_id) is not null);
create policy "admins and inspectors add findings" on public.findings for insert to authenticated
  with check (private.my_role(team_id) in ('admin', 'inspector'));
create policy "admins and inspectors mark as fixed" on public.findings for update to authenticated
  using (private.my_role(team_id) in ('admin', 'inspector')) with check (private.my_role(team_id) in ('admin', 'inspector'));

-- Only signed-in people reach the tables at all, and only the columns they need to change.
revoke all on all tables in schema public from anon, authenticated;
grant select on public.profiles, public.teams, public.members, public.invites, public.sites, public.inspections, public.findings to authenticated;
grant update (name) on public.profiles, public.teams, public.sites to authenticated;
grant insert (team_id, name, plan) on public.sites to authenticated;
grant insert (site_id, team_id, created_by, seconds, explored, robots, metres, map) on public.inspections to authenticated;
grant insert (inspection_id, team_id, type, title, detail, x, y, score, sure, width, seen_by_ai, photo) on public.findings to authenticated;
grant update (fixed_at) on public.findings to authenticated;
grant delete on public.teams, public.invites, public.sites, public.inspections to authenticated;

-- A profile appears by itself when someone signs up.
create function private.new_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, name)
  values (new.id, left(coalesce(nullif(trim(new.raw_user_meta_data ->> 'name'), ''), split_part(new.email, '@', 1), 'New member'), 80));
  return new;
end $$;
revoke all on function private.new_profile() from public;
create trigger on_sign_up after insert on auth.users for each row execute function private.new_profile();

-- Everything about membership goes through these functions, so the rules live in one place.
create function public.create_team(team_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := (select auth.uid()); new_id uuid;
begin
  if me is null then raise exception 'Sign in first'; end if;
  if (select count(*) from public.members where user_id = me) >= 10 then raise exception 'You can be in 10 teams at most'; end if;
  insert into public.teams (name) values (trim(team_name)) returning id into new_id;
  insert into public.members (team_id, user_id, role) values (new_id, me, 'admin');
  return new_id;
end $$;

create function public.make_invite(team uuid, invite_role public.team_role) returns text
language plpgsql security definer set search_path = '' as $$
declare new_code text := upper(encode(extensions.gen_random_bytes(8), 'hex'));
begin
  if private.my_role(team) is distinct from 'admin' then raise exception 'Only an admin can invite people'; end if;
  delete from public.invites where expires_at < now();
  insert into public.invites (code, team_id, role) values (new_code, team, invite_role);
  return new_code;
end $$;

create function public.join_team(invite_code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := (select auth.uid()); invite public.invites;
begin
  if me is null then raise exception 'Sign in first'; end if;
  delete from public.invites where code = upper(trim(invite_code)) and expires_at > now() returning * into invite;
  if invite.code is null then raise exception 'That invite code is wrong, used or too old'; end if;
  insert into public.members (team_id, user_id, role) values (invite.team_id, me, invite.role) on conflict do nothing;
  return invite.team_id;
end $$;

create function public.set_role(team uuid, person uuid, new_role public.team_role) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.my_role(team) is distinct from 'admin' then raise exception 'Only an admin can change roles'; end if;
  perform 1 from public.teams where id = team for update;
  update public.members set role = new_role where team_id = team and user_id = person;
  if not exists (select 1 from public.members where team_id = team and role = 'admin') then raise exception 'A team needs at least one admin'; end if;
end $$;

create function public.remove_member(team uuid, person uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if person <> (select auth.uid()) and private.my_role(team) is distinct from 'admin' then raise exception 'Only an admin can remove people'; end if;
  perform 1 from public.teams where id = team for update;
  delete from public.members where team_id = team and user_id = person;
  if not exists (select 1 from public.members where team_id = team) then delete from public.teams where id = team;
  elsif not exists (select 1 from public.members where team_id = team and role = 'admin') then raise exception 'Make someone else an admin first'; end if;
end $$;

-- "Delete my account" really deletes it, along with teams nobody else is in.
create function public.delete_my_account() returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := (select auth.uid()); t uuid;
begin
  if me is null then raise exception 'Sign in first'; end if;
  for t in select team_id from public.members where user_id = me loop perform public.remove_member(t, me); end loop;
  delete from auth.users where id = me;
end $$;

revoke all on function public.create_team(text), public.make_invite(uuid, public.team_role), public.join_team(text),
  public.set_role(uuid, uuid, public.team_role), public.remove_member(uuid, uuid), public.delete_my_account() from public, anon;
grant execute on function public.create_team(text), public.make_invite(uuid, public.team_role), public.join_team(text),
  public.set_role(uuid, uuid, public.team_role), public.remove_member(uuid, uuid), public.delete_my_account() to authenticated;
