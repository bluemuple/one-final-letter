/* The final letter (A4): the letter with its sections in their current order, and directly
   under the last section every name with its signature; then a summary box and the comments.
   Needs the admin secret; reuses the admin page's login. */
(function () {
  'use strict';
  var A = window.App, esc = A.esc, rpc = A.rpc, FIELDS = A.FIELDS, plural = A.plural;
  function $(s) { return document.querySelector(s); }
  var KEY = 'ofl_admin_secret';
  var JAN = 'Yes, I start in January 2027';
  // Signature images are redrawn at this size before they go into the page, so that a long
  // list stays light in the print preview and the saved PDF stays small.
  var SIG_W = 360, SIG_H = 130;

  var printBtn = $('#print');
  printBtn.addEventListener('click', function () { window.print(); });
  $('#reload').addEventListener('click', function () { load(); });

  var secret = ''; try { secret = sessionStorage.getItem(KEY) || ''; } catch (e) {}
  $('#login-form').addEventListener('submit', function (e) { e.preventDefault(); secret = $('#secret').value; load(); });

  var current = null, loading = false, run = 0;

  function load(quiet) {
    if (loading) return;
    loading = true;
    if (quiet !== true) $('#msg').textContent = 'Loading…';
    rpc('admin_report', { p_secret: secret }).then(function (d) {
      loading = false;
      try { sessionStorage.setItem(KEY, secret); } catch (e) {}
      $('#login').hidden = true; $('#msg').textContent = '';
      current = d;
      render(d);
      stamp();
    }).catch(function (e) {
      loading = false;
      if (quiet === true) return;
      var m = String((e && e.message) || '');
      if (m === 'unauthorised') { try { sessionStorage.removeItem(KEY); } catch (x) {} $('#login').hidden = false; $('#msg').textContent = secret ? 'Wrong secret.' : 'Please enter the admin secret.'; }
      else if (m === 'not_configured') $('#msg').textContent = 'assets/config.js has no Supabase URL / key yet.';
      else if (A.notReady(e)) $('#msg').textContent = 'The database is not set up for this site yet.';
      else $('#msg').textContent = 'Could not load the final letter: ' + m;
    });
  }

  function tally(rows, k) { return rows.reduce(function (m, r) { var v = r[k] || 'Not given'; m[v] = (m[v] || 0) + 1; return m; }, {}); }

  function shrink(b64) {
    var src = 'data:image/png;base64,' + b64;
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () {
        try {
          var k = Math.min(1, SIG_W / img.naturalWidth, SIG_H / img.naturalHeight);
          if (k >= 1 && b64.length < 12000) return resolve(src);
          var c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(img.naturalWidth * k));
          c.height = Math.max(1, Math.round(img.naturalHeight * k));
          var ctx = c.getContext('2d');
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, c.width, c.height);
          resolve(c.toDataURL('image/png'));
        } catch (e) { resolve(src); }
      };
      img.onerror = function () { resolve(src); };
      img.src = src;
    });
  }

  function fillSignatures(rows) {
    var mine = ++run;   // a newer load takes over: this one stops quietly
    var imgs = Array.prototype.slice.call(document.querySelectorAll('.c-sig img'));
    var i = 0;
    printBtn.disabled = true;
    document.body.removeAttribute('data-ready');
    function step() {
      if (mine !== run) return;
      if (i >= imgs.length) { printBtn.disabled = false; $('#msg').textContent = ''; document.body.setAttribute('data-ready', '1'); return; }
      var img = imgs[i], row = rows[Number(img.getAttribute('data-i'))];
      return shrink(row.png).then(function (url) {
        if (mine !== run) return;
        img.src = url; row.png = null; i++;
        if (i % 10 === 0) $('#msg').textContent = 'Preparing signatures… ' + i + '/' + imgs.length;
        return step();
      });
    }
    return step();
  }

  function drawLetter() { $('#letter').innerHTML = A.renderLetter(current.letter || ''); }
  // The letter goes to the names the cohort has ticked on the shared editing page.
  function chosen() { return current ? (current.recipients || []).filter(function (r) { return r && r.on; }) : []; }
  // Above the text: who the letter goes to, group by group (names only), and its subject line.
  function drawHead() {
    var all = current.recipients || [], groups = A.groupRecipients(chosen()), subject = current.subject || '', html = '';
    if (groups.length) {
      html += '<p class="rp-k">To</p>' + groups.map(function (g) {
        return '<p><strong>' + esc(g.label) + ':</strong> ' + g.list.map(function (r) { return esc(r.name); }).join(', ') + '</p>';
      }).join('');
    }
    if (subject) html += '<p class="rp-subject"><span class="rp-k">Subject:</span> ' + esc(subject) + '</p>';
    var head = $('#head');
    if (head._h !== html) { head._h = html; head.innerHTML = html; }
    head.hidden = !html;
    $('#copy-emails').hidden = !all.length;
    // for the organiser only (not printed): how many names on the list are not ticked
    var rest = all.length - chosen().length, note = $('#to-note');
    var text = !all.length ? '' : !groups.length ? 'No name is ticked on the list of recipients yet, so the letter has no “To” lines.'
      : rest ? rest + ' more ' + (rest === 1 ? 'name on the list is' : 'names on the list are') + ' not ticked and ' + (rest === 1 ? 'is' : 'are') + ' left out here.' : '';
    if (note.textContent !== text) note.textContent = text;
    note.hidden = !text;
  }
  // The addresses go to the clipboard, ready for the "To" box of an email. Nothing is sent from here.
  function copyEmails() {
    var all = current ? (current.recipients || []) : [], list = chosen(), rest = all.length - list.length;
    var have = list.filter(function (r) { return r.email; }), none = list.filter(function (r) { return !r.email; });
    var text = have.map(function (r) { return r.email; }).join(', ');
    var missing = (none.length ? '<p><strong>No address yet for:</strong> ' + none.map(function (r) { return esc(r.name); }).join(', ') + '.</p>' : '') +
      (rest ? '<p class="hint">' + (rest === 1 ? '1 other name on the list is' : rest + ' other names on the list are') + ' not ticked, so ' + (rest === 1 ? 'it is' : 'they are') + ' left out.</p>' : '');
    if (!list.length) { A.openModal('Email addresses', '<p>No name is ticked on the list of recipients yet. The ticks are set on the shared editing page.</p>'); return; }
    function show(copied) {
      A.openModal(copied ? 'Copied ' + have.length + (have.length === 1 ? ' address' : ' addresses') : 'Email addresses',
        (copied ? '<p>Paste them into the “To” box of your email. Nothing has been sent.</p>' : '<p>Select and copy these addresses, then paste them into the “To” box of your email.</p>') +
        '<label class="sr-only" for="em-box">Email addresses</label><textarea id="em-box" rows="6" readonly></textarea>' + missing +
        '<p class="hint">These are the names ticked on the shared editing page. Please check the list before you send: it was put together by students from the University’s public pages.</p>');
      var box = document.getElementById('em-box');
      box.value = text;
      if (!copied) { try { box.focus(); box.select(); } catch (e) {} }
    }
    if (!have.length) { A.openModal('Email addresses', '<p>None of the ticked names has an email address yet.</p>' + missing); return; }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function () { show(true); }, function () { show(false); });
    else show(false);
  }
  $('#copy-emails').addEventListener('click', copyEmails);
  function stamp() {
    var t = new Date(), p = function (x) { return (x < 10 ? '0' : '') + x; };
    $('#live').textContent = 'Live: follows edits, moves and new signatures · checked ' + p(t.getHours()) + ':' + p(t.getMinutes()) + ':' + p(t.getSeconds());
  }
  // The letter, its subject line, the list of recipients and the number of signatures can be read
  // without the secret, so the page can watch them cheaply and only fetch the names and signatures
  // again when the number changes.
  function watch() {
    if (document.hidden || !current || loading) return;
    rpc('wiki_state', { p: {} }).then(function (st) {
      if (!st || !current) return;
      var letter = (st.blocks || []).map(function (b) { return b.body; }).join('\n\n');
      if (typeof st.count === 'number' && st.count !== current.count) { load(true); return; }
      if (letter && letter !== current.letter) { current.letter = letter; drawLetter(); }
      if (st.subject) current.subject = st.subject.text || '';
      if (Array.isArray(st.recipients)) current.recipients = st.recipients;
      drawHead();
      stamp();
    }).catch(function () {});
  }
  setInterval(watch, 5000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) watch(); });

  function render(d) {
    var s = d.settings || {};
    function on(k) { return s[k] && s[k] !== 'off'; }
    var n = Number(d.count) || 0, rows = d.rows || [];
    rows.forEach(function (r, idx) { r._i = idx; });
    // the browser offers this as the file name when saving as PDF
    document.title = (String(d.title || '').split(':')[0].trim() || 'One final letter') + ' - ' + (d.today_short || d.today_nz || '');

    drawHead();
    drawLetter();

    // directly under the last section: every name with its signature
    var cols = [['no', 'No.'], ['name', 'Name']];
    if (on('field_programme')) cols.push(['programme', 'Programme']);
    if (on('field_endorsement')) cols.push(['endorsement', 'Endorsement']);
    if (on('field_position')) cols.push(['position', 'Teaching position']);
    cols.push(['sig', 'Signature'], ['signed', 'Date signed']);
    $('#signers').innerHTML = rows.length
      ? '<table class="sigs"><thead><tr>' +
        cols.map(function (c) { return '<th class="c-' + c[0] + '" scope="col">' + esc(c[1]) + '</th>'; }).join('') + '</tr></thead><tbody>' +
        rows.map(function (r, i) {
          return '<tr>' + cols.map(function (c) {
            var k = c[0];
            if (k === 'no') return '<td class="c-no">' + (i + 1) + '</td>';
            if (k === 'sig') return '<td class="c-sig"><img data-i="' + r._i + '" alt="Signature of ' + esc(r.name) + '"></td>';
            return '<td class="c-' + k + '">' + esc(r[k] || '') + '</td>';
          }).join('') + '</tr>';
        }).join('') + '</tbody></table>'
      : '<p class="none">No signatures yet.</p>';

    $('#earlier').textContent = d.earlier
      ? d.earlier + ' further student' + (d.earlier === 1 ? '' : 's') + ' signed an earlier version of this letter and ' + (d.earlier === 1 ? 'has' : 'have') + ' been asked to re-confirm.'
      : '';

    var items = ['<li><strong>' + plural(n, 'student') + '</strong> ' + (n === 1 ? 'has' : 'have') + ' signed this letter' +
      (d.first_signed ? (d.first_signed === d.last_signed ? ' (signed on ' + esc(d.first_signed) + ')' : ' (signed between ' + esc(d.first_signed) + ' and ' + esc(d.last_signed) + ')') : '') + '</li>'];
    function byOption(label, field) {
      var t = tally(rows, field);
      return '<li>' + label + ': ' + (FIELDS[field].options.filter(function (o) { return t[o]; }).map(function (o) { return esc(o) + ' <strong>' + t[o] + '</strong>'; })
        .concat(t['Not given'] ? ['Not given <strong>' + t['Not given'] + '</strong>'] : []).join(' · ') || '–') + '</li>';
    }
    if (on('field_programme')) items.push(byOption('By programme', 'programme'));
    if (on('field_endorsement')) items.push(byOption('By endorsement', 'endorsement'));
    var answered = rows.filter(function (r) { return r.position; }).length;
    if (on('field_position') && answered) {
      items.push('<li>Starting a teaching position in January 2027: <strong>' + rows.filter(function (r) { return r.position === JAN; }).length + '</strong> (of ' + answered + ' who answered this question)</li>');
    }
    if (s.field_visa === 'on') items.push('<li>Visa application depends on registration: <strong>' + esc(d.visa_total) + '</strong> (reported as a total only)</li>');
    $('#summary').innerHTML = '<ul>' + items.join('') + '</ul>';

    var cm = d.comments || [];
    $('#comments').innerHTML = cm.length
      ? '<h2 class="group">In students’ own words</h2><p class="sub">Comments left by signatories, shown without names.</p><ul class="quotes">' +
        cm.map(function (c) { return '<li><p>“' + esc(c.comment) + '”</p><p class="who">' + esc([c.programme, c.endorsement].filter(Boolean).join(', ') || 'UC teaching student') + '</p></li>'; }).join('') + '</ul>'
      : '';
    $('#report').hidden = false;
    fillSignatures(rows);
  }

  if (secret) load(); else { $('#login').hidden = false; $('#msg').textContent = ''; }
})();
