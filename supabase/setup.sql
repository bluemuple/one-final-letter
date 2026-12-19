-- =====================================================================
--  "One final letter"  —  signature site of the 2026 MTchgLn cohort
--  Supabase database setup
--
--  HOW TO USE
--   1. Supabase Dashboard → SQL Editor → New query.
--   2. Paste this whole file.
--   3. Edit STEP 1 below (the admin secret for THIS site), then click Run.
--      If a "Potential issues detected" box appears, choose "Run without RLS":
--      this file switches Row Level Security on for every table itself.
--
--  Everything this file creates has "ofl_" in its name: the tables and
--  functions public.ofl_…, and the private helpers in the schema ofl_private.
--  It does not read, change or remove anything else in the project, so it can
--  share a Supabase project with another site, or live in a new, empty one.
--
--  Running the file again later is safe: signatures, the letter, the list of
--  recipients and the history are kept, functions are refreshed. If STEP 1 is
--  left unchanged on a re-run, the existing admin secret is kept.
-- =====================================================================

-- ▼▼▼ STEP 1 — type your admin secret between the quotes (12+ characters). ▼▼▼
drop table if exists pg_temp.ofl_setup_input;
create temp table ofl_setup_input as
  select 'CHANGE-ME-TO-A-LONG-SECRET'::text as admin_secret;
-- ▲▲▲ Nothing below this line needs editing. ▲▲▲


-- ---------------------------------------------------------------------
-- Safety check. On a first install, stop if this project already has
-- something called ofl_… (it would belong to another app). When it stops,
-- nothing at all is changed.
-- ---------------------------------------------------------------------
do $$
declare v_taken text;
begin
  if to_regclass('ofl_private.admin_auth') is null then
    select string_agg(x, ', ') into v_taken from (
      select 'public.' || c.relname as x
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and left(c.relname, 4) = 'ofl_' and c.relkind in ('r','v','m','p','S','f')
      union all
      select distinct 'function public.' || p.proname
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and left(p.proname, 4) = 'ofl_'
      union all
      select 'schema ofl_private' where exists (select 1 from pg_namespace where nspname = 'ofl_private')
    ) found;
    if v_taken is not null then
      raise exception 'Stopped, nothing was changed: this project already has % (another app uses these names). Please tell the person who made this file.', v_taken;
    end if;
  end if;
end $$;


-- ---------------------------------------------------------------------
-- Private schema: never exposed through the API
-- ---------------------------------------------------------------------
create schema if not exists ofl_private;
revoke all on schema ofl_private from public;

create table if not exists ofl_private.admin_auth (
  id         int primary key default 1 check (id = 1),
  salt       text not null,
  hash       text not null,
  updated_at timestamptz not null default now()
);

do $$
declare
  v_secret text;
  v_salt   text;
begin
  select admin_secret into v_secret from pg_temp.ofl_setup_input;
  if v_secret is null or v_secret = 'CHANGE-ME-TO-A-LONG-SECRET' or length(v_secret) < 12 then
    if exists (select 1 from ofl_private.admin_auth where id = 1) then
      raise notice 'STEP 1 unchanged: existing admin secret kept.';
    else
      raise exception 'STEP 1: set a real admin secret (12+ characters) at the top of this file, then run again.';
    end if;
  else
    v_salt := gen_random_uuid()::text;
    insert into ofl_private.admin_auth (id, salt, hash)
    values (1, v_salt, encode(sha256(convert_to(v_salt || v_secret, 'UTF8')), 'hex'))
    on conflict (id) do update set salt = excluded.salt, hash = excluded.hash, updated_at = now();
  end if;
end $$;
drop table if exists pg_temp.ofl_setup_input;


-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------
create table if not exists public.ofl_signatures (
  id                bigint generated always as identity primary key,
  created_at        timestamptz not null default now(),
  name              text not null,
  name_key          text not null,              -- lower-cased, trimmed, single spaces
  programme         text,
  endorsement       text,
  teaching_position text,
  email             text,
  visa              boolean,
  comment           text,
  comment_status    text check (comment_status in ('pending','approved','deleted')),
  letter_version    int,                        -- version of the letter that was signed
  show_name         boolean not null default false,  -- the person chose to show their name on the public page
  replaced          boolean not null default false,
  excluded          boolean not null default false
);
create index if not exists ofl_signatures_name_key_idx on public.ofl_signatures (name_key) where not replaced;
create index if not exists ofl_signatures_email_idx    on public.ofl_signatures (email)    where not replaced;

create table if not exists public.ofl_signature_images (
  signature_id bigint primary key references public.ofl_signatures (id) on delete cascade,
  png          bytea not null
);

create table if not exists public.ofl_content (
  key        text primary key,
  value      text not null default '',
  updated_at timestamptz not null default now()
);

-- one row: the version of the letter, a counter that goes up with every change
-- to its words or order, the subject line with who last changed it, and who
-- last changed the list of recipients (a tick, a name or an address)
create table if not exists public.ofl_letter (
  id          int primary key default 1 check (id = 1),
  version     int not null default 1,
  updated_at  timestamptz not null default now(),
  rev         int not null default 0,
  subject     text not null default '',
  subject_rev int not null default 0,
  subject_by  text,
  subject_at  timestamptz,
  rcpt_by     text,
  rcpt_at     timestamptz
);
alter table public.ofl_letter add column if not exists subject     text not null default '';
alter table public.ofl_letter add column if not exists subject_rev int not null default 0;
alter table public.ofl_letter add column if not exists subject_by  text;
alter table public.ofl_letter add column if not exists subject_at  timestamptz;
alter table public.ofl_letter add column if not exists rcpt_by     text;
alter table public.ofl_letter add column if not exists rcpt_at     timestamptz;

create table if not exists public.ofl_settings (
  key   text primary key,
  value text not null default ''
);

create table if not exists public.ofl_history (
  id        bigint generated always as identity primary key,
  at        timestamptz not null default now(),
  target    text not null,
  version   int,
  old_value text,
  new_value text
);

-- The shared editing page: the letter as a list of sections ("blocks"), every
-- change with the name of who made it, and who is editing right now.
-- ofl_content.letter always holds the blocks joined together in their order,
-- so the sign-up page, the organiser page and the report read one text.
create table if not exists public.ofl_letter_blocks (
  id        bigint generated always as identity primary key,
  pos       int not null,
  body      text not null,
  rev       int not null default 1,
  edited_by text,                 -- null = original text
  edited_at timestamptz,
  moved_by  text,                 -- who last moved this section up or down
  moved_at  timestamptz
);
create index if not exists ofl_letter_blocks_pos_idx on public.ofl_letter_blocks (pos, id);

create table if not exists public.ofl_letter_edits (
  id           bigint generated always as identity primary key,
  at           timestamptz not null default now(),
  name         text,
  kind         text not null,     -- initial | edit | add | move | restore | organiser
                                  -- | subject | limit | rcpt_add | rcpt_email | rcpt_remove
                                  -- | rcpt_pick (a tick put in front of a name, or taken away)
  block_id     bigint,
  label        text,
  old_body     text,
  new_body     text,
  from_pos     int,               -- for a move: where the section was, and where it went
  to_pos       int,               -- (for an added section: the place it was put in)
  grp          text,              -- for a change to the list of recipients: the group,
  rcpt_id      bigint,            -- the recipient,
  picked       boolean,           -- and whether the name is ticked after it (for a removal: was ticked)
  letter_after text not null
);
alter table public.ofl_letter_edits add column if not exists grp     text;
alter table public.ofl_letter_edits add column if not exists rcpt_id bigint;
alter table public.ofl_letter_edits add column if not exists picked  boolean;
create index if not exists ofl_letter_edits_at_idx on public.ofl_letter_edits (at);

create table if not exists public.ofl_letter_presence (
  client   text primary key,
  block_id bigint not null,
  name     text not null,
  seen_at  timestamptz not null default now()
);

-- Comments on a section. "about" keeps the name of whoever had last edited the
-- section when the comment was written. block_id 0 is the list of recipients.
create table if not exists public.ofl_letter_notes (
  id       bigint generated always as identity primary key,
  at       timestamptz not null default now(),
  block_id bigint not null,
  name     text not null,
  body     text not null,
  about    text
);
create index if not exists ofl_letter_notes_block_idx on public.ofl_letter_notes (block_id, id);

-- Who the letter could be sent to: people and teams, in a few groups, each with
-- an email address that anyone on the shared editing page can correct, and a
-- tick in front of the name. The letter goes to the names that are ticked.
-- These are work addresses of the staff the letter is written to.
create table if not exists public.ofl_recipients (
  id        bigint generated always as identity primary key,
  grp       text not null,       -- named | primary | secondary | both | teams
  name      text not null,
  email     text not null default '',
  pos       int not null default 0,
  rev       int not null default 1,   -- goes up when the email address changes
  added_by  text,                -- null = on the list from the start
  added_at  timestamptz,
  edited_by text,                -- who last changed the email address
  edited_at timestamptz,
  chosen    boolean not null default false,  -- ticked: the letter should go to this one
  chosen_by text,                -- who last ticked or unticked it
  chosen_at timestamptz
);
alter table public.ofl_recipients add column if not exists chosen    boolean not null default false;
alter table public.ofl_recipients add column if not exists chosen_by text;
alter table public.ofl_recipients add column if not exists chosen_at timestamptz;
create index if not exists ofl_recipients_grp_idx on public.ofl_recipients (grp, pos, id);

-- Lock everything down. No policies = nobody reaches the tables directly;
-- all access goes through the functions below.
alter table public.ofl_signatures       enable row level security;
alter table public.ofl_signature_images enable row level security;
alter table public.ofl_content          enable row level security;
alter table public.ofl_letter           enable row level security;
alter table public.ofl_settings         enable row level security;
alter table public.ofl_history          enable row level security;
alter table public.ofl_letter_blocks    enable row level security;
alter table public.ofl_letter_edits     enable row level security;
alter table public.ofl_letter_presence  enable row level security;
alter table public.ofl_letter_notes     enable row level security;
alter table public.ofl_recipients       enable row level security;
revoke all on table public.ofl_signatures, public.ofl_signature_images, public.ofl_content,
                    public.ofl_letter, public.ofl_settings, public.ofl_history,
                    public.ofl_letter_blocks, public.ofl_letter_edits, public.ofl_letter_presence,
                    public.ofl_letter_notes, public.ofl_recipients
  from public, anon, authenticated;
revoke all on sequence public.ofl_signatures_id_seq, public.ofl_history_id_seq,
                       public.ofl_letter_blocks_id_seq, public.ofl_letter_edits_id_seq,
                       public.ofl_letter_notes_id_seq, public.ofl_recipients_id_seq
  from public, anon, authenticated;
revoke all on table ofl_private.admin_auth from public, anon, authenticated;


-- ---------------------------------------------------------------------
-- Initial wording and settings (only inserted when missing)
-- ---------------------------------------------------------------------
-- the subject line starts as the title of the site; anyone can change it on the shared editing page
insert into public.ofl_letter (id, subject)
values (1, $txt$One final letter: a joint letter from the 2026 MTchgLn cohort$txt$)
on conflict do nothing;

insert into public.ofl_settings (key, value) values
  ('field_programme',    'required'),
  ('field_endorsement',  'required'),
  ('field_position',     'optional'),
  ('field_email',        'off'),
  ('field_visa',         'on'),
  ('deadline',           ''),
  ('send_date',          ''),
  ('comments_mode',      'immediate'),
  ('comments_in_report', 'yes'),
  ('wiki_mode',          'open'),
  ('names_public',       'off'),
  ('rcpt_domain',        'canterbury.ac.nz')   -- recipients' addresses must end in this; '' = any address
on conflict do nothing;

-- The letter: a blank line separates the sections; a line break inside a
-- section starts a new paragraph; *one star* is italics, **two stars** bold.
insert into public.ofl_content (key, value) values
('title', $txt$One final letter: a joint letter from the 2026 MTchgLn cohort$txt$),
('intro', $txt$This is a joint letter from the 2026 MTchgLn Primary and Secondary cohort to David, Lynne and the Education team at UC. It says thank you for this year and asks for help with one final letter, the Letter of Eligibility to Graduate. Please read it below. If you would like your name on it, sign at the bottom of this page.$txt$),
('letter', $ofl_letter$Kia ora David, Lynne and the Education team,

*“Congratulations! We are pleased to offer you admission to your chosen qualification at University of Canterbury.”*
We will never forget that first letter. It unlocked a whole new world for us. When we introduced ourselves at our noho marae, we were struck by how different we were in age and mother tongue, yet united by one goal: becoming great teachers. Through the stretch of assignments and placements, and the wisdom of our lecturers, we grew together, sharing our dreams, struggles, and joys.
A second letter meant just as much. When you issued our letters of eligibility to apply for teacher registration on 8 December (so soon after your own industrial action) we felt how deeply you had our backs. Even while standing up for your own livelihoods, you worked hard to keep our careers on track. Nothing will stop us from sharing your passion for teaching and the compassion you have shown us.

With the Teaching Council’s sudden change requiring proof of a completed qualification via My eQuals, we are writing this joint letter to ask for your help with one final letter. Rather than adding to your inbox with individual emails, we wanted to reach out together, with full appreciation for how stretched January is for you and your colleagues.
We understand that conferral, transcripts, and testamurs cannot be brought forward. Our hope is simply for the **Letter of Eligibility to Graduate**. For those of us who submit our TEPI615 assignments early, would you be able to advocate with the Transcripts Office to prioritise these letters as soon as results are confirmed? If not, could you please let us know if there is another pathway to help us register in late January? For those of us starting in schools in January, those still looking for a teaching role, and our international peers whose visas depend on registration, this letter is the final bridge to the classroom.

Thank you again for walking alongside us all year, and for everything you are already doing behind the scenes. We hope you get a well-deserved rest over the summer break.
Ngā mihi nui,
Your 2026 MTchgLn Primary & Secondary Cohort$ofl_letter$)
on conflict do nothing;


-- ---------------------------------------------------------------------
-- Private helpers
-- ---------------------------------------------------------------------
create or replace function ofl_private.setting(p_key text) returns text
language sql stable as $$
  select value from public.ofl_settings where key = p_key
$$;

create or replace function ofl_private.field_mode(p_key text) returns text
language plpgsql stable as $$
declare
  v text;
  d text;
begin
  d := case p_key
         when 'field_programme'   then 'required'
         when 'field_endorsement' then 'required'
         when 'field_position'    then 'optional'
         else 'off'
       end;
  v := ofl_private.setting(p_key);
  if p_key = 'field_visa' then
    return case when v in ('off','on') then v else 'off' end;
  end if;
  return case when v in ('off','optional','required') then v else d end;
end $$;

create or replace function ofl_private.squish(t text) returns text
language sql immutable as $$
  select trim(regexp_replace(coalesce(t, ''), '\s+', ' ', 'g'))
$$;

create or replace function ofl_private.nz_label(ts timestamptz) returns text
language sql stable as $$
  select to_char(ts at time zone 'Pacific/Auckland', 'FMDD Mon, FMHH12:MI am')
$$;

create or replace function ofl_private.nz_date(ts timestamptz) returns text
language sql stable as $$
  select to_char(ts at time zone 'Pacific/Auckland', 'FMDD Mon YYYY')
$$;

create or replace function ofl_private.nz_long_date(ts timestamptz) returns text
language sql stable as $$
  select to_char(ts at time zone 'Pacific/Auckland', 'FMDD FMMonth YYYY')
$$;

create or replace function ofl_private.nz_wall(ts timestamptz) returns text
language sql stable as $$
  select to_char(ts at time zone 'Pacific/Auckland', 'YYYY-MM-DD"T"HH24:MI')
$$;

create or replace function ofl_private.deadline() returns timestamptz
language plpgsql stable as $$
declare v text;
begin
  v := nullif(ofl_private.setting('deadline'), '');
  if v is null then return null; end if;
  begin
    return v::timestamptz;
  exception when others then
    return null;
  end;
end $$;

create or replace function ofl_private.require_admin(p_secret text) returns void
language plpgsql stable as $$
declare r record;
begin
  select salt, hash into r from ofl_private.admin_auth where id = 1;
  if not found or coalesce(p_secret, '') = ''
     or encode(sha256(convert_to(r.salt || p_secret, 'UTF8')), 'hex') <> r.hash then
    raise exception 'unauthorised';
  end if;
end $$;

create or replace function ofl_private.pick_option(p_mode text, p_value text, p_options text[], p_field text) returns text
language plpgsql immutable as $$
begin
  if p_mode = 'off' then return null; end if;
  if coalesce(p_value, '') = '' then
    if p_mode = 'required' then raise exception '%', p_field; end if;
    return null;
  end if;
  if not (p_value = any (p_options)) then raise exception '%', p_field; end if;
  return p_value;
end $$;

create or replace function ofl_private.record_history(p_target text, p_version int, p_old text, p_new text) returns void
language sql as $$
  insert into public.ofl_history (target, version, old_value, new_value)
  values (p_target, p_version, p_old, p_new)
$$;

-- Names on the public page: only when the organiser switched that on, and
-- only of people who ticked the box for it themselves. Otherwise nothing.
create or replace function ofl_private.public_names(p_version int) returns jsonb
language plpgsql stable as $$
begin
  if coalesce(ofl_private.setting('names_public'), 'off') <> 'on' then return '[]'::jsonb; end if;
  return (select coalesce(jsonb_agg(s.name order by s.created_at, s.id), '[]'::jsonb)
            from (select name, created_at, id from public.ofl_signatures
                   where not replaced and not excluded and show_name and letter_version = p_version
                   order by created_at, id limit 1000) s);
end $$;

-- ---- shared editing page helpers -------------------------------------
-- Editing is open unless the organiser locked it, and only while signatures are open.
create or replace function ofl_private.wiki_is_open() returns boolean
language plpgsql stable as $$
declare v_deadline timestamptz;
begin
  if coalesce(ofl_private.setting('wiki_mode'), 'open') = 'locked' then return false; end if;
  v_deadline := ofl_private.deadline();
  return v_deadline is null or now() <= v_deadline;
end $$;

-- Text → sections. A blank line ends a section; spaces at line ends are dropped.
-- Line breaks inside a section are kept: each line is a paragraph.
create or replace function ofl_private.split_blocks(t text) returns text[]
language sql immutable as $$
  select coalesce(array_agg(b order by ord), '{}'::text[])
  from (
    select btrim(regexp_replace(x, E'[ \t]+(\n|$)', E'\\1', 'g'), E' \t\n') as b, ord
    from regexp_split_to_table(replace(replace(coalesce(t, ''), E'\r\n', E'\n'), E'\r', E'\n'), E'\n[ \t]*\n')
         with ordinality as s(x, ord)
  ) q
  where b <> ''
$$;

create or replace function ofl_private.block_label(t text) returns text
language sql immutable as $$
  select left(ofl_private.squish(split_part(coalesce(t, ''), E'\n', 1)), 60)
$$;

-- The ids of the sections in their current order, e.g. "3,1,2,4".
-- A move is only accepted from someone who has seen exactly this order.
create or replace function ofl_private.block_order() returns text
language sql stable as $$
  select coalesce(string_agg(id::text, ',' order by pos, id), '') from public.ofl_letter_blocks
$$;

-- The length of the letter as people count it: every character and space,
-- but not the line breaks and not the * marks for italics and bold.
create or replace function ofl_private.letter_chars(t text) returns int
language sql immutable as $$
  select length(regexp_replace(coalesce(t, ''), E'[\n\r*]', '', 'g'))
$$;

-- The longest the letter may be (set on the shared editing page).
create or replace function ofl_private.letter_limit() returns int
language plpgsql stable as $$
declare v text;
begin
  v := coalesce(ofl_private.setting('letter_limit'), '');
  if v ~ '^[0-9]{1,6}$' and v::int between 1 and 20000 then return v::int; end if;
  return 20000;
end $$;

-- Refuses a change that takes the letter past the limit. Making the letter
-- shorter is always allowed.
create or replace function ofl_private.check_length(p_before text, p_after text) returns void
language plpgsql stable as $$
declare n int := ofl_private.letter_chars(p_after);
begin
  if n > ofl_private.letter_limit() and n > ofl_private.letter_chars(p_before) then
    raise exception 'too_long';
  end if;
end $$;

-- The groups of the list of recipients, in the order they are shown.
create or replace function ofl_private.rcpt_groups() returns text[]
language sql immutable as $$
  select array['named','primary','secondary','both','teams']
$$;

-- '' or a tidy email address. Errors: email, domain
create or replace function ofl_private.clean_email(p text) returns text
language plpgsql stable as $$
declare v text := lower(btrim(coalesce(p, ''))); d text;
begin
  if v = '' then return ''; end if;
  if length(v) > 120 or v !~ '^[a-z0-9][a-z0-9._%+''-]*@([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$' then
    raise exception 'email';
  end if;
  d := lower(btrim(coalesce(ofl_private.setting('rcpt_domain'), '')));
  if d <> '' and split_part(v, '@', 2) <> d then raise exception 'domain'; end if;
  return v;
end $$;

-- The list of recipients. With p_emails: every name on the list with its
-- address, its tick ("on") and who changed what. Without: only the names that
-- are ticked, and nothing but the name and the group.
create or replace function ofl_private.recipients_json(p_emails boolean) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(
           case when p_emails then
             jsonb_build_object('id', r.id, 'grp', r.grp, 'name', r.name, 'email', r.email, 'rev', r.rev,
               'on', r.chosen, 'aby', r.added_by, 'by', r.edited_by,
               'at', case when r.edited_at is null then null else floor(extract(epoch from r.edited_at)) end,
               'cby', r.chosen_by,
               'cat', case when r.chosen_at is null then null else floor(extract(epoch from r.chosen_at)) end)
           else jsonb_build_object('grp', r.grp, 'name', r.name) end
           order by array_position(ofl_private.rcpt_groups(), r.grp), r.pos, r.id), '[]'::jsonb)
    from public.ofl_recipients r
   where p_emails or r.chosen
$$;

-- Joins the sections into ofl_content.letter and counts one more revision.
create or replace function ofl_private.sync_letter() returns text
language plpgsql as $$
declare v text;
begin
  select string_agg(body, E'\n\n' order by pos, id) into v from public.ofl_letter_blocks;
  if v is null or length(v) > 20000 then raise exception 'letter'; end if;
  insert into public.ofl_content (key, value, updated_at) values ('letter', v, now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
  update public.ofl_letter set rev = rev + 1, updated_at = now() where id = 1;
  return v;
end $$;

-- How alike two texts are: the number of characters they share at the start
-- plus at the end. 0 when that is too little to say they are the same section.
create or replace function ofl_private.likeness(a text, b text) returns int
language plpgsql immutable as $$
declare
  la int := length(a); lb int := length(b); n int; lo int; hi int; mid int; p int; s int;
begin
  n := least(la, lb);
  if n = 0 then return 0; end if;
  lo := 0; hi := n;
  while lo < hi loop
    mid := (lo + hi + 1) / 2;
    if left(a, mid) = left(b, mid) then lo := mid; else hi := mid - 1; end if;
  end loop;
  p := lo;
  lo := 0; hi := n - p;
  while lo < hi loop
    mid := (lo + hi + 1) / 2;
    if right(a, mid) = right(b, mid) then lo := mid; else hi := mid - 1; end if;
  end loop;
  s := lo;
  if p + s >= 10 or (p + s) * 2 >= n then return p + s; end if;
  return 0;
end $$;

-- Replaces the whole letter. Sections whose text is unchanged keep their row
-- (and with it the name of whoever last edited them, and their comments);
-- changed text is credited to p_by (null = original text). A text that
-- changed is put into the row of the section it most resembles, so that a
-- section keeps its comments and its history wherever it stands in the order.
create or replace function ofl_private.rebuild_blocks(p_text text, p_by text) returns void
language plpgsql as $$
declare
  v_parts text[]; v_ids bigint[] := '{}'; v_used bigint[] := '{}'; v_id bigint; n int; i int;
  v_before bigint[]; v_kept_before bigint[]; v_kept_after bigint[];
  r record; v_score int; v_best int; v_bi int; v_bid bigint;
begin
  v_parts := ofl_private.split_blocks(p_text);
  n := coalesce(array_length(v_parts, 1), 0);
  if n = 0 then raise exception 'letter'; end if;
  select coalesce(array_agg(id order by pos, id), '{}'::bigint[]) into v_before from public.ofl_letter_blocks;
  -- 1. the same words: the same section
  for i in 1..n loop
    select id into v_id from public.ofl_letter_blocks
     where body = v_parts[i] and not (id = any (v_used)) order by pos, id limit 1;
    if found then v_ids[i] := v_id; v_used := v_used || v_id; else v_ids[i] := null; end if;
  end loop;
  -- 2. changed words: the section they most resemble, best pair first
  loop
    v_best := 0; v_bi := null; v_bid := null;
    for i in 1..n loop
      if v_ids[i] is null then
        for r in select id, body from public.ofl_letter_blocks where not (id = any (v_used)) order by pos, id loop
          v_score := ofl_private.likeness(v_parts[i], r.body);
          if v_score > v_best then v_best := v_score; v_bi := i; v_bid := r.id; end if;
        end loop;
      end if;
    end loop;
    exit when v_bi is null;
    update public.ofl_letter_blocks
       set body = v_parts[v_bi], rev = rev + 1, edited_by = p_by,
           edited_at = case when p_by is null then null else now() end
     where id = v_bid;
    v_ids[v_bi] := v_bid; v_used := v_used || v_bid;
  end loop;
  -- 3. the rest: the rows that are left, in their order; new rows when there are none
  for i in 1..n loop
    if v_ids[i] is null then
      select id into v_id from public.ofl_letter_blocks
       where not (id = any (v_used)) order by pos, id limit 1;
      if found then
        update public.ofl_letter_blocks
           set body = v_parts[i], rev = rev + 1, edited_by = p_by,
               edited_at = case when p_by is null then null else now() end
         where id = v_id;
      else
        insert into public.ofl_letter_blocks (pos, body, edited_by, edited_at)
        values (i, v_parts[i], p_by, case when p_by is null then null else now() end)
        returning id into v_id;
      end if;
      v_ids[i] := v_id; v_used := v_used || v_id;
    end if;
  end loop;
  for i in 1..n loop
    update public.ofl_letter_blocks set pos = i where id = v_ids[i] and pos <> i;
  end loop;
  delete from public.ofl_letter_blocks where not (id = any (v_used));

  -- If the sections that were kept now stand in another order, "moved by" no
  -- longer says where a section sits: clear it (the history keeps every move).
  select coalesce(array_agg(x order by ord), '{}'::bigint[]) into v_kept_before
    from unnest(v_before) with ordinality as t(x, ord) where x = any (v_ids);
  select coalesce(array_agg(x order by ord), '{}'::bigint[]) into v_kept_after
    from unnest(v_ids) with ordinality as t(x, ord) where x = any (v_before);
  if v_kept_before <> v_kept_after then
    update public.ofl_letter_blocks set moved_by = null, moved_at = null
     where moved_by is not null or moved_at is not null;
  end if;
end $$;

-- Shared limits for anything the public may change in the letter.
-- (Ticks on the list of recipients have their own count, in tick_guard, so a
-- run of ticks can never keep anyone from editing the words.)
create or replace function ofl_private.wiki_guard(p_name text) returns text
language plpgsql as $$
declare v_name text; n int;
begin
  if not ofl_private.wiki_is_open() then raise exception 'closed'; end if;
  v_name := ofl_private.squish(p_name);
  if v_name = '' or length(v_name) > 40 then raise exception 'name'; end if;
  select count(*) into n from public.ofl_letter_edits where kind <> 'rcpt_pick';
  if n >= 3000 then raise exception 'full'; end if;
  select count(*) into n from public.ofl_letter_edits where kind <> 'rcpt_pick' and at > now() - interval '1 minute';
  if n >= 60 then raise exception 'busy'; end if;
  return v_name;
end $$;

-- The same for a tick on the list of recipients: one tap each, so more of
-- them are allowed in a minute.
create or replace function ofl_private.tick_guard(p_name text) returns text
language plpgsql as $$
declare v_name text; n int;
begin
  if not ofl_private.wiki_is_open() then raise exception 'closed'; end if;
  v_name := ofl_private.squish(p_name);
  if v_name = '' or length(v_name) > 40 then raise exception 'name'; end if;
  select count(*) into n from public.ofl_letter_edits where kind = 'rcpt_pick';
  if n >= 4000 then raise exception 'full'; end if;
  select count(*) into n from public.ofl_letter_edits where kind = 'rcpt_pick' and at > now() - interval '1 minute';
  if n >= 400 then raise exception 'busy'; end if;
  return v_name;
end $$;

create or replace function ofl_private.letter_counts() returns jsonb
language plpgsql stable as $$
declare
  v_ver int;
  v_cur int;
  v_old int;
  v_label text;
  v_rev int;
begin
  select version, rev, ofl_private.nz_label(updated_at) into v_ver, v_rev, v_label from public.ofl_letter where id = 1;
  select count(*) filter (where letter_version = v_ver),
         count(*) filter (where letter_version is distinct from v_ver)
    into v_cur, v_old
  from public.ofl_signatures
  where not replaced and not excluded;
  return jsonb_build_object('version', v_ver, 'rev', v_rev, 'updated_label', v_label, 'current', v_cur, 'earlier', v_old);
end $$;


-- ---------------------------------------------------------------------
-- PUBLIC: what the sign-up page reads.
-- No signature images, no emails. Signers' names only as
-- ofl_private.public_names allows: organiser switched it on AND the person
-- ticked the box. (The recipients of the letter, that is the names ticked on
-- the shared editing page, are listed by name.)
-- ---------------------------------------------------------------------
create or replace function public.ofl_public_state() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_content  jsonb;
  v_letter   jsonb;
  v_ver      int;
  v_comments jsonb;
  v_count    int;
  v_deadline timestamptz;
  v_mode     text;
begin
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) into v_content
    from public.ofl_content where key in ('title', 'intro', 'letter');
  select version, jsonb_build_object('version', version, 'rev', rev, 'updated_label', ofl_private.nz_label(updated_at))
    into v_ver, v_letter from public.ofl_letter where id = 1;
  -- the count is the number of people on the current version of the letter
  select count(*) into v_count from public.ofl_signatures
   where not replaced and not excluded and letter_version = v_ver;
  v_deadline := ofl_private.deadline();
  v_mode := coalesce(ofl_private.setting('comments_mode'), 'off');
  if v_mode not in ('off','approve','immediate') then v_mode := 'off'; end if;

  if v_mode = 'off' then
    v_comments := '[]'::jsonb;
  else
    select coalesce(jsonb_agg(jsonb_build_object(
             'programme', programme, 'endorsement', endorsement,
             'comment', comment, 'when', ofl_private.nz_label(created_at)) order by created_at desc), '[]'::jsonb)
      into v_comments
      from public.ofl_signatures
     where not replaced and not excluded and comment_status = 'approved'
       and coalesce(comment, '') <> '' and letter_version = v_ver;
  end if;

  return jsonb_build_object(
    'count', v_count,
    'closed', (v_deadline is not null and now() > v_deadline),
    'deadline_label', case when v_deadline is null then null else ofl_private.nz_label(v_deadline) end,
    'today_nz', ofl_private.nz_long_date(now()),
    'settings', jsonb_build_object(
      'field_programme',   ofl_private.field_mode('field_programme'),
      'field_endorsement', ofl_private.field_mode('field_endorsement'),
      'field_position',    ofl_private.field_mode('field_position'),
      'field_email',       ofl_private.field_mode('field_email'),
      'field_visa',        ofl_private.field_mode('field_visa'),
      'comments_mode',     v_mode,
      'names_public',      case when coalesce(ofl_private.setting('names_public'), 'off') = 'on' then 'on' else 'off' end,
      'send_date',         coalesce(ofl_private.setting('send_date'), '')),
    'content', v_content,
    'letter', v_letter,
    'subject', (select subject from public.ofl_letter where id = 1),
    'recipients', ofl_private.recipients_json(false),
    'wiki_open', ofl_private.wiki_is_open(),
    'names', ofl_private.public_names(v_ver),
    'comments', v_comments);
end $$;


-- ---------------------------------------------------------------------
-- PUBLIC: one submission. Everything is re-checked here.
-- Error messages are short codes the page maps to a field.
-- ---------------------------------------------------------------------
create or replace function public.ofl_submit_signature(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_name text; v_key text; v_programme text; v_endorsement text; v_position text;
  v_email text; v_visa boolean; v_comment text; v_comment_status text;
  v_png bytea; v_b64 text; v_show boolean;
  v_ver int; v_id bigint; v_total int;
  m_email text; m_visa text; m_comments text;
  v_deadline timestamptz; v_w int; v_h int; v_old_comment text; v_old_status text;
begin
  if coalesce(p->>'website', '') <> '' then raise exception 'rejected'; end if;

  v_deadline := ofl_private.deadline();
  if v_deadline is not null and now() > v_deadline then raise exception 'closed'; end if;

  select count(*) into v_total from public.ofl_signatures;
  if v_total >= 5000 then raise exception 'full'; end if;

  if coalesce(p->>'consent', '') <> 'true' then raise exception 'consent'; end if;

  v_name := ofl_private.squish(p->>'name');
  if v_name = '' or length(v_name) > 100 then raise exception 'name'; end if;
  v_key := lower(v_name);

  v_programme := ofl_private.pick_option(ofl_private.field_mode('field_programme'), p->>'programme',
    array['Graduate Diploma in Teaching and Learning','Postgraduate Diploma in Teaching and Learning','Master of Teaching and Learning'], 'programme');
  v_endorsement := ofl_private.pick_option(ofl_private.field_mode('field_endorsement'), p->>'endorsement',
    array['Primary Education','Secondary Education'], 'endorsement');
  v_position := ofl_private.pick_option(ofl_private.field_mode('field_position'), p->>'position',
    array['Yes, I start in January 2027','Yes, I start in February 2027 or later','Not yet, I am applying','Prefer not to say'], 'position');

  m_email := ofl_private.field_mode('field_email');
  if m_email = 'off' then
    v_email := null;
  else
    v_email := lower(trim(coalesce(p->>'email', '')));
    if v_email = '' then
      if m_email = 'required' then raise exception 'email'; end if;
      v_email := null;
    elsif v_email !~ '^[a-z0-9][a-z0-9._%+-]*@uclive\.ac\.nz$' then
      raise exception 'email';
    end if;
  end if;

  m_visa := ofl_private.field_mode('field_visa');
  v_visa := case when m_visa = 'on' then coalesce(p->>'visa', '') = 'true' else null end;

  -- shown on the public page only if the organiser switched that on AND this person ticked the box
  v_show := coalesce(ofl_private.setting('names_public'), 'off') = 'on' and coalesce(p->>'show_name', '') = 'true';

  m_comments := coalesce(ofl_private.setting('comments_mode'), 'off');
  if m_comments not in ('approve','immediate') then
    m_comments := 'off'; v_comment := null; v_comment_status := null;
  else
    v_comment := nullif(trim(coalesce(p->>'comment', '')), '');
    if v_comment is not null then
      if length(v_comment) > 300 then raise exception 'comment'; end if;
      v_comment_status := case when m_comments = 'immediate' then 'approved' else 'pending' end;
    end if;
  end if;

  v_b64 := p->>'signature';
  if v_b64 is null then raise exception 'signature'; end if;
  v_b64 := regexp_replace(v_b64, '^data:image/png;base64,', '');
  begin
    v_png := decode(v_b64, 'base64');
  exception when others then
    raise exception 'signature';
  end;
  if length(v_png) < 100 or length(v_png) > 51200 then raise exception 'signature'; end if;
  if substring(v_png from 1 for 8) <> '\x89504e470d0a1a0a'::bytea then raise exception 'signature'; end if;
  v_w := (get_byte(v_png, 16) << 24) | (get_byte(v_png, 17) << 16) | (get_byte(v_png, 18) << 8) | get_byte(v_png, 19);
  v_h := (get_byte(v_png, 20) << 24) | (get_byte(v_png, 21) << 16) | (get_byte(v_png, 22) << 8) | get_byte(v_png, 23);
  if v_w < 1 or v_h < 1 or v_w > 600 or v_h > 600 then raise exception 'signature'; end if;

  select version into v_ver from public.ofl_letter where id = 1;

  -- one entry per person: the earlier entry is marked replaced.
  -- If the new entry has no comment, the earlier entry's comment (and its status) carries over,
  -- so signing again does not silently drop an approved comment.
  if m_email <> 'off' and v_email is not null then
    update public.ofl_signatures set replaced = true where not replaced and email = v_email
      returning comment, comment_status into v_old_comment, v_old_status;
  else
    update public.ofl_signatures set replaced = true where not replaced and name_key = v_key
      returning comment, comment_status into v_old_comment, v_old_status;
  end if;
  if v_comment is null and m_comments <> 'off' and v_old_comment is not null and v_old_status in ('pending','approved') then
    v_comment := v_old_comment; v_comment_status := v_old_status;
  end if;

  insert into public.ofl_signatures
    (name, name_key, programme, endorsement, teaching_position, email, visa, comment, comment_status,
     letter_version, show_name)
  values
    (v_name, v_key, v_programme, v_endorsement, v_position, v_email, v_visa, v_comment, v_comment_status,
     v_ver, v_show)
  returning id into v_id;

  insert into public.ofl_signature_images (signature_id, png) values (v_id, v_png);

  return jsonb_build_object('ok', true, 'first_name', split_part(v_name, ' ', 1));
end $$;


-- ---------------------------------------------------------------------
-- PUBLIC: the shared editing page.
-- Anyone with the link can read the letter, change, add or move a section,
-- change the subject line, the list of recipients and the length limit under
-- a name they type, see who changed what, and bring an earlier version back.
-- Editor names are public by design.
-- ---------------------------------------------------------------------
create or replace function public.ofl_wiki_state(p jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_client text; v_name text; v_open boolean; v_deadline timestamptz;
  v_blocks jsonb; v_order text; v_ver int; v_rev int; v_count int; v_label text;
begin
  v_open := ofl_private.wiki_is_open();
  v_client := left(coalesce(p->>'client', ''), 40);
  if v_client <> '' then
    if v_open and coalesce(p->>'editing', '') ~ '^[0-9]{1,15}$' then
      v_name := left(ofl_private.squish(p->>'name'), 40);
      if v_name <> '' then
        delete from public.ofl_letter_presence where seen_at < now() - interval '2 minutes';
        if (select count(*) from public.ofl_letter_presence) < 300 then
          insert into public.ofl_letter_presence (client, block_id, name, seen_at)
          values (v_client, (p->>'editing')::bigint, v_name, now())
          on conflict (client) do update set block_id = excluded.block_id, name = excluded.name, seen_at = now();
        end if;
      end if;
    elsif p->>'left' = 'true' then
      delete from public.ofl_letter_presence where client = v_client;
    end if;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', b.id, 'rev', b.rev, 'body', b.body, 'by', b.edited_by,
           'at', case when b.edited_at is null then null else floor(extract(epoch from b.edited_at)) end,
           'mby', b.moved_by,
           'mat', case when b.moved_at is null then null else floor(extract(epoch from b.moved_at)) end,
           'notes', (select count(*) from public.ofl_letter_notes ln where ln.block_id = b.id),
           'editing', (select coalesce(jsonb_agg(distinct pr.name), '[]'::jsonb)
                         from public.ofl_letter_presence pr
                        where pr.block_id = b.id and pr.client <> v_client
                          and pr.seen_at > now() - interval '12 seconds')
         ) order by b.pos, b.id), '[]'::jsonb),
         coalesce(string_agg(b.id::text, ',' order by b.pos, b.id), '')
    into v_blocks, v_order
    from public.ofl_letter_blocks b;

  select version, rev, ofl_private.nz_label(updated_at) into v_ver, v_rev, v_label from public.ofl_letter where id = 1;
  select count(*) into v_count from public.ofl_signatures
   where not replaced and not excluded and letter_version = v_ver;
  v_deadline := ofl_private.deadline();

  return jsonb_build_object(
    'open', v_open,
    'locked', (coalesce(ofl_private.setting('wiki_mode'), 'open') = 'locked'),
    'closed', (v_deadline is not null and now() > v_deadline),
    'deadline_label', case when v_deadline is null then null else ofl_private.nz_label(v_deadline) end,
    'rev', v_rev, 'version', v_ver, 'updated_label', v_label, 'count', v_count,
    'names_public', (coalesce(ofl_private.setting('names_public'), 'off') = 'on'),
    'names', ofl_private.public_names(v_ver),
    'today_nz', ofl_private.nz_long_date(now()),
    'now', floor(extract(epoch from now())),
    'edits', (select count(*) from public.ofl_letter_edits where kind <> 'initial'),
    'subject', (select jsonb_build_object('text', subject, 'rev', subject_rev, 'by', subject_by,
                  'at', case when subject_at is null then null else floor(extract(epoch from subject_at)) end)
                  from public.ofl_letter where id = 1),
    'limit', ofl_private.letter_limit(),
    'chars', ofl_private.letter_chars((select value from public.ofl_content where key = 'letter')),
    'rcpt_domain', lower(btrim(coalesce(ofl_private.setting('rcpt_domain'), ''))),
    'recipients', ofl_private.recipients_json(true),
    -- the list of recipients as one item: who last changed it, and its comments
    'to', (select jsonb_build_object('by', rcpt_by,
             'at', case when rcpt_at is null then null else floor(extract(epoch from rcpt_at)) end,
             'notes', (select count(*) from public.ofl_letter_notes ln where ln.block_id = 0))
             from public.ofl_letter where id = 1),
    'order', v_order,
    'blocks', v_blocks);
end $$;


-- The text of one section changed. p = { block_id, base_rev, body, name }
-- Errors: closed, name, full, busy, gone, conflict, body, letter, too_long
create or replace function public.ofl_wiki_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_name text; v_id bigint; v_base int; v_body text; v_parts text[]; v_new text;
  r public.ofl_letter_blocks%rowtype; n int; i int; v_letter text; v_before text;
begin
  v_name := ofl_private.wiki_guard(p->>'name');
  if coalesce(p->>'block_id', '') !~ '^[0-9]{1,15}$' or coalesce(p->>'base_rev', '') !~ '^[0-9]{1,9}$' then
    raise exception 'gone';
  end if;
  v_id := (p->>'block_id')::bigint;
  v_base := (p->>'base_rev')::int;

  -- one writer at a time, so that ofl_content.letter always matches the sections
  perform 1 from public.ofl_letter where id = 1 for update;
  select value into v_before from public.ofl_content where key = 'letter';
  select * into r from public.ofl_letter_blocks where id = v_id;
  if not found then raise exception 'gone'; end if;
  if r.rev <> v_base then raise exception 'conflict'; end if;

  v_body := coalesce(p->>'body', '');
  if length(v_body) > 6000 then raise exception 'body'; end if;

  v_parts := ofl_private.split_blocks(v_body);
  n := coalesce(array_length(v_parts, 1), 0);
  v_new := array_to_string(v_parts, E'\n\n');
  if v_new = r.body then return jsonb_build_object('ok', true, 'changed', false); end if;

  if n = 0 then
    delete from public.ofl_letter_blocks where id = v_id;
  else
    if v_parts[1] <> r.body then
      update public.ofl_letter_blocks set body = v_parts[1], rev = rev + 1, edited_by = v_name, edited_at = now() where id = v_id;
    end if;
    if n > 1 then
      update public.ofl_letter_blocks set pos = pos + n - 1 where pos > r.pos;
      for i in 2..n loop
        insert into public.ofl_letter_blocks (pos, body, edited_by, edited_at) values (r.pos + i - 1, v_parts[i], v_name, now());
      end loop;
    end if;
  end if;

  v_letter := ofl_private.sync_letter();
  perform ofl_private.check_length(v_before, v_letter);
  insert into public.ofl_letter_edits (name, kind, block_id, label, old_body, new_body, letter_after)
  values (v_name, 'edit', v_id, ofl_private.block_label(r.body), r.body, v_new, v_letter);
  return jsonb_build_object('ok', true, 'changed', true);
end $$;


-- A new section, put in after the section "after" (0 = at the very top).
-- p = { after, body, name }. A blank line in the text makes more than one.
-- The place is given by the neighbour, not by a number, so it stays right
-- when other people move sections at the same moment.
-- Errors: closed, name, full, busy, gone, body, empty, letter, too_long
create or replace function public.ofl_wiki_add(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_name text; v_after bigint; v_pos int; v_body text; v_parts text[]; n int; i int;
  v_before text; v_letter text; v_id bigint; v_ids bigint[] := '{}'; v_at int;
begin
  v_name := ofl_private.wiki_guard(p->>'name');
  if coalesce(p->>'after', '0') !~ '^[0-9]{1,15}$' then raise exception 'gone'; end if;
  v_after := coalesce(p->>'after', '0')::bigint;
  v_body := coalesce(p->>'body', '');
  if length(v_body) > 6000 then raise exception 'body'; end if;
  v_parts := ofl_private.split_blocks(v_body);
  n := coalesce(array_length(v_parts, 1), 0);
  if n = 0 then raise exception 'empty'; end if;

  perform 1 from public.ofl_letter where id = 1 for update;
  select value into v_before from public.ofl_content where key = 'letter';
  if v_after = 0 then
    v_pos := 0;
  else
    select pos into v_pos from public.ofl_letter_blocks where id = v_after;
    if not found then raise exception 'gone'; end if;
  end if;

  update public.ofl_letter_blocks set pos = pos + n where pos > v_pos;
  for i in 1..n loop
    insert into public.ofl_letter_blocks (pos, body, edited_by, edited_at)
    values (v_pos + i, v_parts[i], v_name, now()) returning id into v_id;
    v_ids := v_ids || v_id;
  end loop;

  v_letter := ofl_private.sync_letter();
  perform ofl_private.check_length(v_before, v_letter);
  select count(*) into v_at from public.ofl_letter_blocks where pos <= v_pos + 1;
  insert into public.ofl_letter_edits (name, kind, block_id, label, new_body, to_pos, letter_after)
  values (v_name, 'add', v_ids[1], ofl_private.block_label(v_parts[1]), array_to_string(v_parts, E'\n\n'), v_at, v_letter);
  return jsonb_build_object('ok', true, 'changed', true, 'ids', to_jsonb(v_ids), 'at', v_at);
end $$;


-- The subject line. p = { text, base_rev, name }
-- Errors: closed, name, full, busy, subject, conflict
create or replace function public.ofl_wiki_subject(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_name text; v_text text; v_old text; v_rev int;
begin
  v_name := ofl_private.wiki_guard(p->>'name');
  v_text := ofl_private.squish(p->>'text');
  if length(v_text) > 200 then raise exception 'subject'; end if;
  select subject, subject_rev into v_old, v_rev from public.ofl_letter where id = 1 for update;
  if coalesce(p->>'base_rev', '') !~ '^[0-9]{1,9}$' or (p->>'base_rev')::int <> v_rev then raise exception 'conflict'; end if;
  if v_text = v_old then return jsonb_build_object('ok', true, 'changed', false); end if;
  update public.ofl_letter set subject = v_text, subject_rev = subject_rev + 1, subject_by = v_name, subject_at = now() where id = 1;
  insert into public.ofl_letter_edits (name, kind, label, old_body, new_body, letter_after)
  values (v_name, 'subject', 'Subject line', v_old, v_text, (select value from public.ofl_content where key = 'letter'));
  return jsonb_build_object('ok', true, 'changed', true, 'rev', v_rev + 1);
end $$;


-- The longest the letter may be, in characters. p = { limit, name }
-- It cannot be set below the length the letter has now.
-- Errors: closed, name, full, busy, limit, limit_low, limit_high
create or replace function public.ofl_wiki_limit(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_name text; v_new int; v_old int; v_chars int; v_letter text;
begin
  v_name := ofl_private.wiki_guard(p->>'name');
  if coalesce(p->>'limit', '') !~ '^[0-9]{1,9}$' then raise exception 'limit'; end if;
  v_new := (p->>'limit')::int;
  perform 1 from public.ofl_letter where id = 1 for update;
  select value into v_letter from public.ofl_content where key = 'letter';
  v_chars := ofl_private.letter_chars(v_letter);
  if v_new > 20000 then raise exception 'limit_high'; end if;
  if v_new < 1 or v_new < v_chars then raise exception 'limit_low'; end if;
  v_old := ofl_private.letter_limit();
  if v_new = v_old then return jsonb_build_object('ok', true, 'changed', false, 'limit', v_old, 'chars', v_chars); end if;
  insert into public.ofl_settings (key, value) values ('letter_limit', v_new::text)
  on conflict (key) do update set value = excluded.value;
  insert into public.ofl_letter_edits (name, kind, label, old_body, new_body, letter_after)
  values (v_name, 'limit', 'Length limit', v_old::text, v_new::text, v_letter);
  return jsonb_build_object('ok', true, 'changed', true, 'limit', v_new, 'chars', v_chars);
end $$;


-- The list of recipients. p = { op, name, ... }
--   op 'add'    : { grp, who, email, on }   a new person or team at the end of a group,
--                                           ticked unless on is false
--   op 'email'  : { id, base_rev, email }
--   op 'remove' : { id }
--   op 'tick'   : { id, on }                on = true: the letter should go to this one
-- A tick says what it should be (on), so two people ticking the same name at
-- the same moment end up with one tick and one entry in the history.
-- Errors: closed, name, full, busy, op, grp, who, email, domain, exists,
--         rcpt_full, gone, conflict
create or replace function public.ofl_wiki_recipient(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_name text; v_op text; v_grp text; v_who text; v_email text; v_id bigint; n int; v_pos int;
  r public.ofl_recipients%rowtype; v_letter text; v_on boolean;
begin
  v_op := coalesce(p->>'op', '');
  if v_op = 'tick' then v_name := ofl_private.tick_guard(p->>'name');
  else v_name := ofl_private.wiki_guard(p->>'name'); end if;
  if v_op not in ('add', 'email', 'remove', 'tick') then raise exception 'op'; end if;
  if coalesce(p->>'on', 'true') not in ('true', 'false') or (v_op = 'tick' and p->>'on' is null) then raise exception 'op'; end if;
  v_on := coalesce(p->>'on', 'true') = 'true';
  perform 1 from public.ofl_letter where id = 1 for update;
  select value into v_letter from public.ofl_content where key = 'letter';

  if v_op = 'add' then
    v_grp := coalesce(p->>'grp', '');
    if not (v_grp = any (ofl_private.rcpt_groups())) then raise exception 'grp'; end if;
    v_who := ofl_private.squish(p->>'who');
    if v_who = '' or length(v_who) > 80 then raise exception 'who'; end if;
    v_email := ofl_private.clean_email(p->>'email');
    if exists (select 1 from public.ofl_recipients where lower(name) = lower(v_who)) then raise exception 'exists'; end if;
    select count(*) into n from public.ofl_recipients;
    if n >= 200 then raise exception 'rcpt_full'; end if;
    select coalesce(max(pos), 0) + 1 into v_pos from public.ofl_recipients where grp = v_grp;
    insert into public.ofl_recipients (grp, name, email, pos, added_by, added_at, chosen)
    values (v_grp, v_who, v_email, v_pos, v_name, now(), v_on) returning id into v_id;
    update public.ofl_letter set rcpt_by = v_name, rcpt_at = now() where id = 1;
    insert into public.ofl_letter_edits (name, kind, label, new_body, grp, rcpt_id, picked, letter_after)
    values (v_name, 'rcpt_add', v_who, v_email, v_grp, v_id, v_on, v_letter);
    return jsonb_build_object('ok', true, 'changed', true, 'id', v_id, 'on', v_on);
  end if;

  if coalesce(p->>'id', '') !~ '^[0-9]{1,15}$' then raise exception 'gone'; end if;
  select * into r from public.ofl_recipients where id = (p->>'id')::bigint;
  if not found then raise exception 'gone'; end if;

  if v_op = 'tick' then
    if r.chosen = v_on then return jsonb_build_object('ok', true, 'changed', false, 'on', r.chosen); end if;
    update public.ofl_recipients set chosen = v_on, chosen_by = v_name, chosen_at = now() where id = r.id;
    update public.ofl_letter set rcpt_by = v_name, rcpt_at = now() where id = 1;
    insert into public.ofl_letter_edits (name, kind, label, grp, rcpt_id, picked, letter_after)
    values (v_name, 'rcpt_pick', r.name, r.grp, r.id, v_on, v_letter);
    return jsonb_build_object('ok', true, 'changed', true, 'on', v_on);
  end if;

  if v_op = 'email' then
    if coalesce(p->>'base_rev', '') !~ '^[0-9]{1,9}$' or (p->>'base_rev')::int <> r.rev then raise exception 'conflict'; end if;
    v_email := ofl_private.clean_email(p->>'email');
    if v_email = r.email then return jsonb_build_object('ok', true, 'changed', false, 'rev', r.rev); end if;
    update public.ofl_recipients set email = v_email, rev = rev + 1, edited_by = v_name, edited_at = now() where id = r.id;
    update public.ofl_letter set rcpt_by = v_name, rcpt_at = now() where id = 1;
    insert into public.ofl_letter_edits (name, kind, label, old_body, new_body, grp, rcpt_id, letter_after)
    values (v_name, 'rcpt_email', r.name, r.email, v_email, r.grp, r.id, v_letter);
    return jsonb_build_object('ok', true, 'changed', true, 'rev', r.rev + 1);
  end if;

  delete from public.ofl_recipients where id = r.id;
  update public.ofl_letter set rcpt_by = v_name, rcpt_at = now() where id = 1;
  insert into public.ofl_letter_edits (name, kind, label, old_body, grp, rcpt_id, picked, letter_after)
  values (v_name, 'rcpt_remove', r.name, r.email, r.grp, r.id, r.chosen, v_letter);
  return jsonb_build_object('ok', true, 'changed', true);
end $$;


-- One section moved to another place. p = { block_id, to, base_order, name }
--   to         = the place (1 = first) the section should have afterwards
--   base_order = the order the mover saw (the "order" value of ofl_wiki_state)
-- Writers take turns on the one row of ofl_letter, and a move is refused
-- ("conflict") unless the mover saw the order as it is now. A move only
-- renumbers the rows that exist: it never adds or removes a section, so two
-- people moving at the same moment cannot lose or double one.
-- Errors: closed, name, full, busy, gone, conflict
create or replace function public.ofl_wiki_move(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_name text; v_id bigint; v_to int; v_from int; n int; v_ids bigint[]; v_rest bigint[];
  v_body text; v_letter text;
begin
  v_name := ofl_private.wiki_guard(p->>'name');
  if coalesce(p->>'block_id', '') !~ '^[0-9]{1,15}$' or coalesce(p->>'to', '') !~ '^[0-9]{1,6}$' then
    raise exception 'gone';
  end if;
  v_id := (p->>'block_id')::bigint;
  v_to := (p->>'to')::int;

  perform 1 from public.ofl_letter where id = 1 for update;
  select coalesce(array_agg(id order by pos, id), '{}'::bigint[]) into v_ids from public.ofl_letter_blocks;
  n := coalesce(array_length(v_ids, 1), 0);
  v_from := array_position(v_ids, v_id);
  if v_from is null then raise exception 'gone'; end if;
  if coalesce(p->>'base_order', '') <> array_to_string(v_ids, ',') then raise exception 'conflict'; end if;

  v_to := greatest(1, least(n, v_to));
  if v_to = v_from then return jsonb_build_object('ok', true, 'changed', false); end if;

  v_rest := array_remove(v_ids, v_id);
  v_ids := v_rest[1:v_to - 1] || v_id || v_rest[v_to:n - 1];
  update public.ofl_letter_blocks b set pos = o.ord
    from unnest(v_ids) with ordinality as o(id, ord)
   where b.id = o.id and b.pos <> o.ord;
  update public.ofl_letter_blocks set moved_by = v_name, moved_at = now() where id = v_id
    returning body into v_body;

  v_letter := ofl_private.sync_letter();
  insert into public.ofl_letter_edits (name, kind, block_id, label, from_pos, to_pos, letter_after)
  values (v_name, 'move', v_id, ofl_private.block_label(v_body), v_from, v_to, v_letter);
  return jsonb_build_object('ok', true, 'changed', true, 'from', v_from, 'to', v_to);
end $$;


-- The list of versions, newest first (who, when, which part). Texts come from ofl_wiki_edit.
create or replace function public.ofl_wiki_history() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', e.id, 'when', ofl_private.nz_label(e.at), 'at', floor(extract(epoch from e.at)),
             'name', e.name, 'kind', e.kind, 'block_id', e.block_id, 'label', e.label,
             'from', e.from_pos, 'to', e.to_pos, 'grp', e.grp, 'rcpt_id', e.rcpt_id, 'on', e.picked,
             -- the short before/after values of the changes that are not about a section's text
             'old', case when e.kind in ('subject','limit','rcpt_add','rcpt_email','rcpt_remove') then e.old_body end,
             'new', case when e.kind in ('subject','limit','rcpt_add','rcpt_email','rcpt_remove') then e.new_body end
           ) order by e.id desc), '[]'::jsonb)
    from (select * from public.ofl_letter_edits order by id desc limit 600) e);
end $$;


create or replace function public.ofl_wiki_edit(p_id bigint) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare e public.ofl_letter_edits%rowtype;
begin
  select * into e from public.ofl_letter_edits where id = p_id;
  if not found then raise exception 'not_found'; end if;
  return jsonb_build_object('id', e.id, 'when', ofl_private.nz_label(e.at), 'name', e.name, 'kind', e.kind,
    'block_id', e.block_id, 'label', e.label, 'old_body', e.old_body, 'new_body', e.new_body,
    'from', e.from_pos, 'to', e.to_pos, 'grp', e.grp, 'rcpt_id', e.rcpt_id, 'on', e.picked,
    'letter_after', e.letter_after,
    'is_current', (e.letter_after = (select value from public.ofl_content where key = 'letter')));
end $$;


-- Bring the whole letter (words and order) back to how it was after one change. p = { edit_id, name }
-- (The subject line, the recipients and the length limit are not touched.)
-- Errors: closed, name, full, busy, not_found, letter, too_long
create or replace function public.ofl_wiki_restore(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_name text; e public.ofl_letter_edits%rowtype; v_cur text; v_after text;
begin
  v_name := ofl_private.wiki_guard(p->>'name');
  if coalesce(p->>'edit_id', '') !~ '^[0-9]{1,15}$' then raise exception 'not_found'; end if;
  perform 1 from public.ofl_letter where id = 1 for update;
  select * into e from public.ofl_letter_edits where id = (p->>'edit_id')::bigint;
  if not found then raise exception 'not_found'; end if;
  select value into v_cur from public.ofl_content where key = 'letter';
  if e.letter_after = v_cur then return jsonb_build_object('ok', true, 'changed', false); end if;
  perform ofl_private.check_length(v_cur, e.letter_after);

  perform ofl_private.rebuild_blocks(e.letter_after, v_name);
  v_after := ofl_private.sync_letter();
  insert into public.ofl_letter_edits (name, kind, label, old_body, new_body, letter_after)
  values (v_name, 'restore', 'Restored the version of ' || ofl_private.nz_label(e.at), v_cur, v_after, v_after);
  return jsonb_build_object('ok', true, 'changed', true);
end $$;


-- A comment on one section. p = { block_id, name, body }
-- block_id 0 = a comment on the list of recipients.
-- Errors: closed, name, gone, note, full, busy
create or replace function public.ofl_wiki_note(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_name text; v_id bigint; v_body text; v_by text; n int;
begin
  if not ofl_private.wiki_is_open() then raise exception 'closed'; end if;
  v_name := ofl_private.squish(p->>'name');
  if v_name = '' or length(v_name) > 40 then raise exception 'name'; end if;
  if coalesce(p->>'block_id', '') !~ '^[0-9]{1,15}$' then raise exception 'gone'; end if;
  v_id := (p->>'block_id')::bigint;
  if v_id = 0 then
    select rcpt_by into v_by from public.ofl_letter where id = 1;
  else
    select edited_by into v_by from public.ofl_letter_blocks where id = v_id;
    if not found then raise exception 'gone'; end if;
  end if;
  v_body := btrim(regexp_replace(replace(coalesce(p->>'body', ''), E'\r', ''), E'\n{3,}', E'\n\n', 'g'), E' \t\n');
  if v_body = '' or length(v_body) > 600 then raise exception 'note'; end if;
  select count(*) into n from public.ofl_letter_notes;
  if n >= 2000 then raise exception 'full'; end if;
  select count(*) into n from public.ofl_letter_notes where at > now() - interval '1 minute';
  if n >= 30 then raise exception 'busy'; end if;
  insert into public.ofl_letter_notes (block_id, name, body, about) values (v_id, v_name, v_body, v_by);
  return jsonb_build_object('ok', true);
end $$;

-- The comments on one section (0 = on the list of recipients), oldest first.
create or replace function public.ofl_wiki_notes(p_block bigint) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'name', name, 'body', body, 'about', about,
           'at', floor(extract(epoch from at)), 'when', ofl_private.nz_label(at)) order by id), '[]'::jsonb)
    from public.ofl_letter_notes
   where block_id = p_block;
$$;


-- ---------------------------------------------------------------------
-- ADMIN: every function below checks the secret first
-- ---------------------------------------------------------------------
create or replace function public.ofl_admin_overview(p_secret text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_settings jsonb; v_content jsonb; v_counts jsonb; v_comments jsonb; v_history jsonb;
  v_deadline timestamptz;
begin
  perform ofl_private.require_admin(p_secret);

  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) into v_settings from public.ofl_settings;
  v_deadline := ofl_private.deadline();
  v_settings := v_settings || jsonb_build_object(
    'field_programme',   ofl_private.field_mode('field_programme'),
    'field_endorsement', ofl_private.field_mode('field_endorsement'),
    'field_position',    ofl_private.field_mode('field_position'),
    'field_email',       ofl_private.field_mode('field_email'),
    'field_visa',        ofl_private.field_mode('field_visa'),
    'comments_mode',     case when coalesce(ofl_private.setting('comments_mode'),'') in ('off','approve','immediate') then ofl_private.setting('comments_mode') else 'off' end,
    'comments_in_report', case when coalesce(ofl_private.setting('comments_in_report'),'') = 'no' then 'no' else 'yes' end,
    'wiki_mode',         case when coalesce(ofl_private.setting('wiki_mode'),'') = 'locked' then 'locked' else 'open' end,
    'names_public',      case when coalesce(ofl_private.setting('names_public'),'') = 'on' then 'on' else 'off' end,
    'rcpt_domain',       lower(btrim(coalesce(ofl_private.setting('rcpt_domain'), ''))),
    'letter_limit',      ofl_private.letter_limit()::text,
    'send_date',         coalesce(ofl_private.setting('send_date'), ''),
    'deadline_nz',       case when v_deadline is null then '' else ofl_private.nz_wall(v_deadline) end,
    'deadline_label',    case when v_deadline is null then null else ofl_private.nz_label(v_deadline) end);

  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) into v_content from public.ofl_content;

  select jsonb_build_object(
      'total',       count(*) filter (where not replaced and not excluded and letter_version = (select version from public.ofl_letter where id = 1)),
      'rows',        count(*),
      'excluded',    count(*) filter (where excluded and not replaced),
      'replaced',    count(*) filter (where replaced),
      'programme',   count(*) filter (where programme is not null),
      'endorsement', count(*) filter (where endorsement is not null),
      'position',    count(*) filter (where teaching_position is not null),
      'email',       count(*) filter (where email is not null),
      'visa',        count(*) filter (where visa is not null),
      'visa_yes',    count(*) filter (where visa and not replaced and not excluded),
      'show_name',   count(*) filter (where show_name and not replaced and not excluded),
      'comments',    count(*) filter (where comment is not null),
      'pending',     count(*) filter (where comment_status = 'pending' and comment is not null and not replaced))
    into v_counts
    from public.ofl_signatures;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'name', name, 'programme', programme, 'endorsement', endorsement,
           'comment', comment, 'status', comment_status, 'when', ofl_private.nz_label(created_at),
           'excluded', excluded) order by created_at desc), '[]'::jsonb)
    into v_comments
    from public.ofl_signatures
   where comment is not null and not replaced;

  select coalesce(jsonb_agg(jsonb_build_object('at', ofl_private.nz_label(h.at), 'target', h.target, 'version', h.version) order by h.at desc), '[]'::jsonb)
    into v_history
    from (select * from public.ofl_history order by at desc limit 20) h;

  return jsonb_build_object(
    'settings', v_settings,
    'content',  v_content,
    'letter',   ofl_private.letter_counts(),
    'subject',  (select subject from public.ofl_letter where id = 1),
    'chars',    ofl_private.letter_chars((select value from public.ofl_content where key = 'letter')),
    'recipients', jsonb_build_object(
                  'total',   (select count(*) from public.ofl_recipients),
                  'chosen',  (select count(*) from public.ofl_recipients where chosen),
                  'missing', (select count(*) from public.ofl_recipients where chosen and email = '')),
    'wiki',     jsonb_build_object(
                  'open',  ofl_private.wiki_is_open(),
                  'edits', (select count(*) from public.ofl_letter_edits where kind <> 'initial'),
                  'last',  (select jsonb_build_object('name', e.name, 'when', ofl_private.nz_label(e.at))
                              from public.ofl_letter_edits e where e.kind <> 'initial' order by e.id desc limit 1)),
    'counts',   v_counts,
    'comments', v_comments,
    'history',  v_history,
    'today_nz', ofl_private.nz_long_date(now()));
end $$;


create or replace function public.ofl_admin_save_intro(p_secret text, p_title text, p_intro text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old jsonb; v_new jsonb;
begin
  perform ofl_private.require_admin(p_secret);
  if ofl_private.squish(p_title) = '' or length(p_title) > 200 then raise exception 'title'; end if;
  if length(coalesce(p_intro, '')) > 5000 then raise exception 'intro'; end if;

  select jsonb_build_object('title', max(value) filter (where key = 'title'),
                            'intro', max(value) filter (where key = 'intro'))
    into v_old from public.ofl_content where key in ('title','intro');
  v_new := jsonb_build_object('title', ofl_private.squish(p_title), 'intro', trim(replace(coalesce(p_intro,''), E'\r', '')));

  insert into public.ofl_content (key, value, updated_at)
  values ('title', v_new->>'title', now()), ('intro', v_new->>'intro', now())
  on conflict (key) do update set value = excluded.value, updated_at = now();

  perform ofl_private.record_history('intro', null, v_old::text, v_new::text);
  return jsonb_build_object('ok', true);
end $$;


-- The organiser replaces the whole letter. p_rev is the revision the organiser
-- page loaded: if the letter changed on the shared editing page since then,
-- the save is refused ("letter_changed") instead of overwriting those edits.
-- The length limit of the shared editing page holds here too ("too_long").
create or replace function public.ofl_admin_save_letter(p_secret text, p_letter text, p_bump boolean, p_rev int default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_old text; v_new jsonb; v_ver int; v_letter text; v_rev int; v_after text;
begin
  perform ofl_private.require_admin(p_secret);
  select rev into v_rev from public.ofl_letter where id = 1 for update;

  v_letter := array_to_string(ofl_private.split_blocks(p_letter), E'\n\n');
  if v_letter = '' or length(v_letter) > 20000 then raise exception 'letter'; end if;

  select value into v_old from public.ofl_content where key = 'letter';

  if v_letter is distinct from v_old then
    if p_rev is not null and p_rev <> v_rev then raise exception 'letter_changed'; end if;
    perform ofl_private.check_length(v_old, v_letter);
    perform ofl_private.rebuild_blocks(v_letter, 'Organiser');
    v_after := ofl_private.sync_letter();
    insert into public.ofl_letter_edits (name, kind, label, old_body, new_body, letter_after)
    values ('Organiser', 'organiser', 'Whole letter', v_old, v_after, v_after);
  end if;

  if coalesce(p_bump, false) then
    update public.ofl_letter set version = version + 1, updated_at = now() where id = 1 returning version into v_ver;
  else
    update public.ofl_letter set updated_at = now() where id = 1 returning version into v_ver;
  end if;

  v_new := jsonb_build_object('letter', v_letter,
                              'change', case when coalesce(p_bump,false) then 'meaning changed' else 'wording only' end);
  perform ofl_private.record_history('letter', v_ver, jsonb_build_object('letter', v_old)::text, v_new::text);
  return jsonb_build_object('ok', true, 'version', v_ver, 'updated_label', ofl_private.nz_label(now()),
                            'rev', (select rev from public.ofl_letter where id = 1));
end $$;


create or replace function public.ofl_admin_save_settings(p_secret text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  k text; v text; v_old jsonb := '{}'::jsonb; v_new jsonb := '{}'::jsonb; v_ts timestamptz;
begin
  perform ofl_private.require_admin(p_secret);
  for k, v in select * from jsonb_each_text(coalesce(p, '{}'::jsonb)) loop
    if k in ('field_programme','field_endorsement','field_position','field_email') then
      if v not in ('off','optional','required') then raise exception 'setting:%', k; end if;
    elsif k = 'field_visa' then
      if v not in ('off','on') then raise exception 'setting:%', k; end if;
    elsif k = 'names_public' then
      if v not in ('off','on') then raise exception 'setting:%', k; end if;
    elsif k = 'comments_mode' then
      if v not in ('off','approve','immediate') then raise exception 'setting:%', k; end if;
    elsif k = 'comments_in_report' then
      if v not in ('yes','no') then raise exception 'setting:%', k; end if;
    elsif k = 'wiki_mode' then
      if v not in ('open','locked') then raise exception 'setting:%', k; end if;
    elsif k = 'send_date' then
      v := ofl_private.squish(v);
      if length(v) > 100 then raise exception 'setting:send_date'; end if;
    elsif k = 'rcpt_domain' then
      v := lower(btrim(coalesce(v, '')));
      if v <> '' and (length(v) > 100 or v !~ '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$') then raise exception 'setting:rcpt_domain'; end if;
    elsif k = 'letter_limit' then
      -- the same rules as on the shared editing page, and the same entry in its history
      v := btrim(coalesce(v, ''));
      if v !~ '^[0-9]{1,5}$' then raise exception 'setting:letter_limit'; end if;
      perform 1 from public.ofl_letter where id = 1 for update;
      if v::int < 1 or v::int > 20000
         or v::int < ofl_private.letter_chars((select value from public.ofl_content where key = 'letter')) then
        raise exception 'setting:letter_limit';
      end if;
      v := (v::int)::text;
      if v <> ofl_private.letter_limit()::text then
        insert into public.ofl_letter_edits (name, kind, label, old_body, new_body, letter_after)
        values ('Organiser', 'limit', 'Length limit', ofl_private.letter_limit()::text, v,
                (select value from public.ofl_content where key = 'letter'));
      end if;
    elsif k = 'deadline_nz' then
      k := 'deadline';
      if coalesce(trim(v), '') = '' then
        v := '';
      else
        if trim(v) !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2})?$' then raise exception 'setting:deadline'; end if;
        begin
          v_ts := (trim(v)::timestamp) at time zone 'Pacific/Auckland';
        exception when others then
          raise exception 'setting:deadline';
        end;
        v := v_ts::text;
      end if;
    else
      continue;
    end if;
    v_old := v_old || jsonb_build_object(k, (select value from public.ofl_settings where key = k));
    insert into public.ofl_settings (key, value) values (k, v)
    on conflict (key) do update set value = excluded.value;
    v_new := v_new || jsonb_build_object(k, v);
  end loop;
  perform ofl_private.record_history('settings', null, v_old::text, v_new::text);
  return jsonb_build_object('ok', true);
end $$;


create or replace function public.ofl_admin_delete_field_values(p_secret text, p_field text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  perform ofl_private.require_admin(p_secret);
  if    p_field = 'programme'   then update public.ofl_signatures set programme = null where programme is not null;
  elsif p_field = 'endorsement' then update public.ofl_signatures set endorsement = null where endorsement is not null;
  elsif p_field = 'position'    then update public.ofl_signatures set teaching_position = null where teaching_position is not null;
  elsif p_field = 'email'       then update public.ofl_signatures set email = null where email is not null;
  elsif p_field = 'visa'        then update public.ofl_signatures set visa = null where visa is not null;
  else raise exception 'field';
  end if;
  get diagnostics n = row_count;
  perform ofl_private.record_history('delete:' || p_field, null, n::text || ' values deleted', null);
  return jsonb_build_object('ok', true, 'deleted', n);
end $$;


create or replace function public.ofl_admin_set_comment(p_secret text, p_id bigint, p_action text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform ofl_private.require_admin(p_secret);
  if p_action = 'approve' then
    update public.ofl_signatures set comment_status = 'approved' where id = p_id and comment is not null;
  elsif p_action = 'delete' then
    update public.ofl_signatures set comment = null, comment_status = 'deleted' where id = p_id;
  else
    raise exception 'action';
  end if;
  if not found then raise exception 'not_found'; end if;
  perform ofl_private.record_history('comment:' || p_action, null, 'signature ' || p_id::text, null);
  return jsonb_build_object('ok', true);
end $$;


-- The final letter: who it goes to (the list of recipients with its ticks),
-- the subject line, the text in its current order, then every name with its
-- signature.
create or replace function public.ofl_admin_report(p_secret text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_ver int; v_rows jsonb; v_earlier int; v_comments jsonb;
  v_visa_total int; v_first text; v_last text; v_count int;
begin
  perform ofl_private.require_admin(p_secret);
  select version into v_ver from public.ofl_letter where id = 1;

  -- only current entries on the current version: replaced, excluded and earlier-version rows are left out
  select coalesce(jsonb_agg(jsonb_build_object(
           'name', s.name, 'programme', s.programme, 'endorsement', s.endorsement,
           'position', s.teaching_position,
           'signed', ofl_private.nz_date(s.created_at),
           'png', replace(encode(i.png, 'base64'), E'\n', '')) order by lower(s.name), s.created_at), '[]'::jsonb),
         count(*),
         count(*) filter (where s.visa),
         ofl_private.nz_date(min(s.created_at)), ofl_private.nz_date(max(s.created_at))
    into v_rows, v_count, v_visa_total, v_first, v_last
    from public.ofl_signatures s
    join public.ofl_signature_images i on i.signature_id = s.id
   where not s.replaced and not s.excluded and s.letter_version = v_ver;

  select count(*) into v_earlier
    from public.ofl_signatures s
   where not s.replaced and not s.excluded and s.letter_version is distinct from v_ver;

  if coalesce(ofl_private.setting('comments_in_report'), 'yes') <> 'no' and coalesce(ofl_private.setting('comments_mode'), 'off') in ('approve','immediate') then
    select coalesce(jsonb_agg(jsonb_build_object('programme', s.programme, 'endorsement', s.endorsement, 'comment', s.comment) order by s.created_at), '[]'::jsonb)
      into v_comments
      from public.ofl_signatures s
     where not s.replaced and not s.excluded and s.comment_status = 'approved' and coalesce(s.comment, '') <> ''
       and s.letter_version = v_ver;
  else
    v_comments := '[]'::jsonb;
  end if;

  return jsonb_build_object(
    'version', v_ver,
    'title',   (select value from public.ofl_content where key = 'title'),
    'letter',  (select value from public.ofl_content where key = 'letter'),
    'subject', (select subject from public.ofl_letter where id = 1),
    'recipients', ofl_private.recipients_json(true),
    'count', v_count,
    'earlier', v_earlier,
    'first_signed', v_first,
    'last_signed', v_last,
    'visa_total', v_visa_total,
    'rows', v_rows,
    'comments', v_comments,
    'settings', jsonb_build_object(
      'field_programme',   ofl_private.field_mode('field_programme'),
      'field_endorsement', ofl_private.field_mode('field_endorsement'),
      'field_position',    ofl_private.field_mode('field_position'),
      'field_visa',        ofl_private.field_mode('field_visa')),
    'today_nz', ofl_private.nz_long_date(now()),
    'today_short', ofl_private.nz_date(now()));
end $$;


-- ---------------------------------------------------------------------
-- First run: cut the letter into its sections and keep it as the first
-- entry of the history ("Original text").
-- ---------------------------------------------------------------------
do $$
declare v text; v_at timestamptz; v_first boolean;
begin
  if not exists (select 1 from public.ofl_letter_blocks) then
    v_first := not exists (select 1 from public.ofl_letter_edits);
    select updated_at into v_at from public.ofl_letter where id = 1;
    perform ofl_private.rebuild_blocks((select value from public.ofl_content where key = 'letter'), null);
    v := ofl_private.sync_letter();
    -- the words did not change, so the "updated" time stays as it was
    update public.ofl_letter set updated_at = v_at where id = 1;
    if v_first then
      -- The letter must go in exactly as it was written, character for character.
      -- (If you change the letter in this file on purpose before the first run, delete this check.)
      if encode(sha256(convert_to(v, 'UTF8')), 'hex') <> '914f95e45ce56d8476e000731fe87abc2cab6604bde3724a1539f447fabb2156' then
        raise exception 'Stopped, nothing was changed: the letter in this file is not the same, character for character, as the letter it was made with. It was probably altered while copying or pasting. Please copy the whole file again and paste it into a new, empty query.';
      end if;
      insert into public.ofl_letter_edits (name, kind, label, old_body, new_body, letter_after)
      values (null, 'initial', 'Original text', null, v, v);
    end if;
  end if;
end $$;


-- The length limit starts at the length of the letter plus 20 %.
insert into public.ofl_settings (key, value)
select 'letter_limit', floor(ofl_private.letter_chars(value) * 1.2)::int::text
  from public.ofl_content where key = 'letter'
on conflict do nothing;

-- The list of recipients, once. Names are the staff of the 2026 courses of
-- the Master of Teaching and Learning as the University's public course pages
-- list them (courseinfo.canterbury.ac.nz, December 2026), and the addresses
-- are the ones the University publishes for them. An empty address means none
-- was found: anyone can fill it in on the shared editing page.
-- Ticked from the start are the three the letter greets ("Kia ora David,
-- Lynne and the Education team"); the cohort ticks the others it wants.
do $$
begin
  if not exists (select 1 from public.ofl_settings where key = 'rcpt_seeded') then
    insert into public.ofl_recipients (grp, name, email, pos) values
      ('named',     'David Winter',               'david.winter@canterbury.ac.nz',              1),
      ('named',     'Lynne Connor',               '',                                           2),
      ('primary',   'Shweta Sharma',              'shweta.sharma@canterbury.ac.nz',             1),
      ('primary',   'Jeanne Pearce',              'jeanne.pearce@canterbury.ac.nz',             2),
      ('primary',   'David Pomeroy',              'david.pomeroy@canterbury.ac.nz',             3),
      ('primary',   'Nicki Dabner',               'nicki.dabner@canterbury.ac.nz',              4),
      ('primary',   'Patrick Shepherd',           'patrick.shepherd@canterbury.ac.nz',          5),
      ('primary',   'Grant Buchanan',             'grant.buchanan@canterbury.ac.nz',            6),
      ('primary',   'Sandra Williamson-Leadley',  'sandra.williamson-leadley@canterbury.ac.nz', 7),
      ('primary',   'Jocelyn Howard',             'jocelyn.howard@canterbury.ac.nz',            8),
      ('secondary', 'Ceri de Boo',                '',                                           1),
      ('secondary', 'Hilary Kingston',            'hilary.kingston@canterbury.ac.nz',           2),
      ('secondary', 'Jane Abbiss',                'jane.abbiss@canterbury.ac.nz',               3),
      ('both',      'Andy McFarlane',             'andrew.mcfarlane@canterbury.ac.nz',          1),
      ('both',      'Misty Sato',                 'misty.sato@canterbury.ac.nz',                2),
      ('both',      'Jude Cañero Bautista',       'jude.bautista@canterbury.ac.nz',             3),
      ('both',      'Rachel Maitland Mata''afa',  'rachel.maitland@canterbury.ac.nz',           4),
      ('both',      'Valerie Sotardi',            'valerie.sotardi@canterbury.ac.nz',           5),
      ('both',      'Awhi Clarke',                '',                                           6),
      ('both',      'Toni Torepe',                'toni.torepe@canterbury.ac.nz',               7),
      ('teams',     'Transcripts Office',         'transcript@canterbury.ac.nz',                1),
      ('teams',     'Registry',                   '',                                           2),
      ('teams',     'Graduation Office (Academic Records)', 'graduation@canterbury.ac.nz',      3),
      ('teams',     'Faculty of Education (Education team)', 'education@canterbury.ac.nz',      4);
    update public.ofl_recipients set chosen = true
     where name in ('David Winter', 'Lynne Connor', 'Faculty of Education (Education team)');
    insert into public.ofl_settings (key, value) values ('rcpt_seeded', 'yes') on conflict do nothing;
  end if;
end $$;


-- ---------------------------------------------------------------------
-- Who may call what. (Admin functions verify the secret themselves.)
-- The helpers in ofl_private cannot be called from outside at all.
-- ---------------------------------------------------------------------
revoke all on all functions in schema ofl_private from public, anon, authenticated;

revoke all on function public.ofl_public_state()                                    from public;
revoke all on function public.ofl_submit_signature(jsonb)                           from public;
revoke all on function public.ofl_admin_overview(text)                              from public;
revoke all on function public.ofl_admin_save_intro(text, text, text)                from public;
revoke all on function public.ofl_admin_save_letter(text, text, boolean, int)       from public;
revoke all on function public.ofl_admin_save_settings(text, jsonb)                  from public;
revoke all on function public.ofl_admin_delete_field_values(text, text)             from public;
revoke all on function public.ofl_admin_set_comment(text, bigint, text)             from public;
revoke all on function public.ofl_admin_report(text)                                from public;
revoke all on function public.ofl_wiki_state(jsonb)                                 from public;
revoke all on function public.ofl_wiki_save(jsonb)                                  from public;
revoke all on function public.ofl_wiki_move(jsonb)                                  from public;
revoke all on function public.ofl_wiki_add(jsonb)                                   from public;
revoke all on function public.ofl_wiki_subject(jsonb)                               from public;
revoke all on function public.ofl_wiki_limit(jsonb)                                 from public;
revoke all on function public.ofl_wiki_recipient(jsonb)                             from public;
revoke all on function public.ofl_wiki_history()                                    from public;
revoke all on function public.ofl_wiki_edit(bigint)                                 from public;
revoke all on function public.ofl_wiki_restore(jsonb)                               from public;
revoke all on function public.ofl_wiki_note(jsonb)                                  from public;
revoke all on function public.ofl_wiki_notes(bigint)                                from public;

grant execute on function public.ofl_public_state()                                    to anon, authenticated, service_role;
grant execute on function public.ofl_submit_signature(jsonb)                           to anon, authenticated, service_role;
grant execute on function public.ofl_admin_overview(text)                              to anon, authenticated, service_role;
grant execute on function public.ofl_admin_save_intro(text, text, text)                to anon, authenticated, service_role;
grant execute on function public.ofl_admin_save_letter(text, text, boolean, int)       to anon, authenticated, service_role;
grant execute on function public.ofl_admin_save_settings(text, jsonb)                  to anon, authenticated, service_role;
grant execute on function public.ofl_admin_delete_field_values(text, text)             to anon, authenticated, service_role;
grant execute on function public.ofl_admin_set_comment(text, bigint, text)             to anon, authenticated, service_role;
grant execute on function public.ofl_admin_report(text)                                to anon, authenticated, service_role;
grant execute on function public.ofl_wiki_state(jsonb)                                 to anon, authenticated, service_role;
grant execute on function public.ofl_wiki_save(jsonb)                                  to anon, authenticated, service_role;
grant execute on function public.ofl_wiki_move(jsonb)                                  to anon, authenticated, service_role;
grant execute on function public.ofl_wiki_add(jsonb)                                   to anon, authenticated, service_role;
grant execute on function public.ofl_wiki_subject(jsonb)                               to anon, authenticated, service_role;
grant execute on function public.ofl_wiki_limit(jsonb)                                 to anon, authenticated, service_role;
grant execute on function public.ofl_wiki_recipient(jsonb)                             to anon, authenticated, service_role;
grant execute on function public.ofl_wiki_history()                                    to anon, authenticated, service_role;
grant execute on function public.ofl_wiki_edit(bigint)                                 to anon, authenticated, service_role;
grant execute on function public.ofl_wiki_restore(jsonb)                               to anon, authenticated, service_role;
grant execute on function public.ofl_wiki_note(jsonb)                                  to anon, authenticated, service_role;
grant execute on function public.ofl_wiki_notes(bigint)                                to anon, authenticated, service_role;

-- make the API notice the new functions straight away
notify pgrst, 'reload schema';

-- Done. Open the site's admin page and log in with the secret from STEP 1.
