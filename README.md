# One final letter — signature site of the 2026 MTchgLn cohort

A small static site (GitHub Pages) with a Supabase database. Students read one joint letter,
improve it together section by section, and sign it. The organiser gets the final letter with
every name and signature as a PDF.

This page is organised by UC students. It is not an official page of the University of
Canterbury or the Teaching Council of Aotearoa New Zealand.

## Pages

| Page | For | What it does |
|---|---|---|
| `index.html` | everyone | The letter, the number of signatures, the form to sign |
| `edit.html` | everyone with the link | Shared editing: words, order, subject line, recipients, length limit |
| `admin.html` | organiser (secret) | Settings, wording, comments, lock/unlock |
| `report.html` | organiser (secret) | The final letter with names and signatures, for "Save as PDF" |

Everything else: `assets/` (scripts and styles), `supabase/setup.sql` (the whole database).
There is no build step.

## Set-up (about 10 minutes)

1. **Database.** Open the Supabase project → SQL Editor → New query. Paste the whole of
   `supabase/setup.sql`. In STEP 1 near the top, replace `CHANGE-ME-TO-A-LONG-SECRET` with your
   own admin secret (12 characters or more). Click Run. If a "Potential issues detected" box
   appears, choose **Run without RLS**: the file switches Row Level Security on for every table
   itself.
2. **Site.** `assets/config.js` holds the project URL and the *publishable* key. Never put a
   secret key (`sb_secret_…` / `service_role`) in this repository.
3. **Check.** Open `admin.html`, log in with the secret from STEP 1, set the deadline.

Until step 1 is done the pages say "This page is being set up".

Running `setup.sql` again later is safe: signatures, the letter, the recipients, ticks, comments
and the history are kept and the functions are refreshed. If STEP 1 is left unchanged on a
re-run, the existing admin secret stays.

### Separate from other sites

Everything the file creates has `ofl_` in its name (tables and functions `public.ofl_…`, private
helpers in the schema `ofl_private`), with its own admin secret. It does not read, change or
remove anything else, so it can share a Supabase project with another site. On a first install
it stops, changing nothing, if the project already has something called `ofl_…`.

## The letter

- A blank line separates sections. Each line inside a section is a paragraph.
- `*one star*` on each side gives italics, `**two stars**` bold. All other text is shown as typed.
- The first install stores the letter exactly as written in `setup.sql` and checks its checksum.

## Shared editing page (`edit.html`)

Works like a wiki. The first change asks for a name once per device; after that it is not asked
again. Every change is kept in the history with the name and time, shows up on other people's
screens within a few seconds, and can be put back.

- **Words.** The pencil of a section opens it for editing. If someone else saves the same
  section first, the second person is shown that text beside their own and saves again, so
  nobody's words are overwritten unseen.
- **Order.** ▲ ▼ on every section; with a mouse or pen a section can also be dragged by its grip
  (touch screens get the buttons only). A move is refused if the order changed in the meantime,
  so sections are never lost or doubled.
- **New sections.** "Add a section" between any two sections, and at the very top.
- **Subject line.** Starts as the site title.
- **To: the list of recipients.** Folded by group. Name on the left, email address on the right.
  - A **tick** in front of a name means the letter should go there. It is one shared tick per
    name (not a vote): anyone can set or clear it, and who did so is shown and kept in the
    history. The sign page, the final letter and "Copy email addresses" use the ticked names only.
  - Addresses can be corrected, names added (ticked by default) and removed.
  - Only addresses ending in the domain set on the admin page are accepted
    (`canterbury.ac.nz` by default; blank accepts any).
  - The block shows who changed the list last and has one comment thread for the whole list.
- **Comments.** Every section, and the list of recipients, has a comment button.
- **Length limit.** At the bottom of the page. Spaces count; line breaks and the `*` marks do
  not. It starts at the first letter's length plus 20 % and can be changed by anyone, never
  below the current length.
- **History.** Every change, newest first. Words and order can be restored as a whole version;
  the subject line, an address, a removed name or a tick can each be put back on its own.
  Restoring a version does not change the subject line, the recipients or the limit.

Editing closes by itself when signatures close, or when the organiser locks it. While it is
closed nobody (the organiser included) can change the subject line, the recipients or the ticks;
the organiser can still change the wording on the admin page.

Nothing is ever sent by this site. The final letter has a button that copies the ticked
addresses for the organiser's own email.

## Privacy / security notes

- Every table has Row Level Security on with no policies, and all rights revoked from the API
  roles. The site talks to the database only through the `ofl_…` functions.
- Public functions return the number of signatures, the wording, the form settings, approved
  comments (without names), and the recipients' names. A signer's name appears publicly only if
  the organiser switched that option on **and** that person ticked the box when signing.
  Signers' emails and signature images are never returned without the admin secret.
- The editing page shows the name each editor typed beside their changes, ticks and comments
  and in the history. That name is separate from signing.
- The recipients' work email addresses are shown on the editing page so the cohort can check
  them; they are not sent to the sign page.
- The admin secret is stored as a salted hash and checked by the database. It is not in this
  repository and is kept only in the browser tab's session storage while the organiser is
  logged in.
- No student ID, phone number or date of birth is collected. No tracking, advertising or
  analytics scripts. Pages ask search engines not to index them.
- Text typed by anyone (names, comments, letter, addresses) is escaped before it is shown.
- Limits against flooding: 60 changes a minute and 3,000 in all; ticks separately 400 a minute
  and 4,000 in all; comments 30 a minute and 2,000 in all; 200 names on the list.

## Removing test entries

In the SQL Editor (replace the name):

```sql
delete from public.ofl_signatures where name = 'Test Person';
```

## Testing (for whoever changes the code)

Never test against the live database. `.claude/pgtest/` (not in the repository) holds a local
stand-in and the test suites; they run `supabase/setup.sql` unchanged on PGlite and on a real
PostgreSQL from the npm package `embedded-postgres`. The test databases must be created as UTF8.
