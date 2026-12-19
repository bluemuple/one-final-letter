/* Organiser admin page */
(function () {
  'use strict';
  var A = window.App, C = A.C, esc = A.esc, renderBlocks = A.renderBlocks, rpc = A.rpc, openModal = A.openModal, FIELDS = A.FIELDS, plural = A.plural;
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }

  var KEY = 'ofl_admin_secret';
  var secret = ''; try { secret = sessionStorage.getItem(KEY) || ''; } catch (e) {}
  var OV = null;
  // What the three text boxes held when they were last filled from the database, and the
  // revision of the letter that the letter box is based on. A box the organiser is typing in
  // is never overwritten by a reload; and saving the letter is refused by the database if the
  // letter changed after the box was filled.
  var base = { title: null, intro: null, letter: null, rev: null };
  var FIELD_ROWS = [['programme', 'Programme'], ['endorsement', 'Endorsement'], ['position', 'Teaching position for 2027'], ['email', 'UC email'], ['visa', 'Visa tick']];

  function toast(msg, isErr) {
    var t = $('#toast'); t.textContent = msg; t.className = 'toast show' + (isErr ? ' err' : '');
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.className = 'toast'; }, 4000);
  }
  function call(fn, params) { return rpc(fn, Object.assign({ p_secret: secret }, params || {})); }
  function errText(e) {
    var m = String((e && e.message) || '');
    if (A.notReady(e)) return 'The database is not set up for this site yet. Paste supabase/setup.sql into the Supabase SQL editor and run it first.';
    var map = {
      unauthorised: 'Wrong secret. Please log in again.',
      not_configured: 'assets/config.js has no Supabase URL / key yet.',
      network: 'Could not reach Supabase. Check your connection and the URL in assets/config.js.',
      letter: 'The letter cannot be empty, and it cannot be longer than 20,000 characters.',
      title: 'The title cannot be empty (200 characters at most).',
      intro: 'The introduction is too long (5,000 characters at most).',
      letter_changed: 'The letter was changed on the shared editing page after you opened this page. Nothing was saved.',
      too_long: 'That would make the letter longer than its limit' + (OV ? ' of ' + A.num(OV.settings.letter_limit) + ' characters' : '') + '. Raise the limit under “Length, subject line and recipients” first.',
      'setting:letter_limit': 'The limit must be a whole number, not lower than the length of the letter now' + (OV ? ' (' + A.num(OV.chars) + ' characters)' : '') + ' and not higher than 20,000.',
      'setting:rcpt_domain': 'Please enter a domain such as canterbury.ac.nz, or leave the box blank.',
      'setting:deadline': 'That closing time could not be read. Please pick the date and time again.'
    };
    return map[m] || ('Error: ' + m);
  }

  function login(s) {
    secret = s;
    return call('admin_overview').then(function (ov) {
      OV = ov; try { sessionStorage.setItem(KEY, secret); } catch (e) {}
      $('#login').hidden = true; $('#admin').hidden = false; $('#login-err').hidden = true;
      render();
    }).catch(function (e) {
      secret = ''; try { sessionStorage.removeItem(KEY); } catch (x) {}
      $('#login-err').textContent = errText(e); $('#login-err').hidden = false;
    });
  }
  function logout() {
    secret = ''; try { sessionStorage.removeItem(KEY); } catch (e) {}
    base = { title: null, intro: null, letter: null, rev: null };
    $('#admin').hidden = true; $('#login').hidden = false; $('#secret').value = '';
  }
  function reload() {
    return call('admin_overview').then(function (ov) { OV = ov; render(); }).catch(function (e) {
      toast(errText(e), true); if (String(e.message) === 'unauthorised') logout();
    });
  }

  // ---- wording panels ------------------------------------------------
  function previewIntro() { $('#pv-title').textContent = $('#w-title').value; $('#pv-intro').innerHTML = renderBlocks($('#w-intro').value); }
  function previewLetter() {
    var text = $('#w-letter').value, n = A.splitChunks(text).length;
    $('#pv-letter').innerHTML = A.renderLetter(text);
    var chars = A.letterChars(A.splitChunks(text).join('\n\n')), limit = OV ? Number(OV.settings.letter_limit) : 0;
    $('#pv-sections').textContent = plural(n, 'section') + ', as shown on the public page · ' + A.num(chars) + (limit ? ' of ' + A.num(limit) : '') + ' characters' +
      (limit && chars > limit ? ' (' + A.num(chars - limit) + ' over the limit)' : '');
    $('#pv-sections').classList.toggle('over', !!limit && chars > limit);
  }
  ['w-title', 'w-intro'].forEach(function (id) { $('#' + id).addEventListener('input', previewIntro); });
  $('#w-letter').addEventListener('input', previewLetter);

  function saveIntro() {
    call('admin_save_intro', { p_title: $('#w-title').value, p_intro: $('#w-intro').value })
      .then(function () { base.title = null; base.intro = null; toast('Title and introduction saved.'); return reload(); })
      .catch(function (e) { toast(errText(e), true); });
  }

  function saveLetter() {
    var letter = $('#w-letter').value;
    if (!letter.trim()) return toast('The letter cannot be empty.', true);
    var o = OV.letter, warn = '';

    function ask() {
      return openModal('Save changes to the letter',
        (warn ? '<p class="error">' + esc(warn) + '</p>' : '') +
        '<p>Did the meaning of the letter change?</p>' +
        '<label class="check"><input type="radio" name="vchoice" value="wording"><span><strong>Wording or order only (meaning unchanged)</strong><br><small class="hint">Stays at version ' + o.version + '. Existing signatures remain valid.</small></span></label>' +
        '<label class="check"><input type="radio" name="vchoice" value="meaning"><span><strong>Meaning changed</strong><br><small class="hint">Becomes version ' + (o.version + 1) + '. ' +
          (o.current ? plural(o.current, 'signature') + ' will need to be re-confirmed.' : 'No signatures are affected yet.') + '</small></span></label>',
        [{ label: 'Save', value: 'save', primary: true }, { label: 'Cancel', value: 'cancel' }]
      ).then(function (res) {
        if (res !== 'save') return null;
        var picked = $('#app-dialog input[name=vchoice]:checked');
        if (!picked) { warn = 'Please choose one of the two options.'; return ask(); }
        return picked.value;
      });
    }

    ask().then(function (choice) {
      if (!choice) return;
      var confirmStep = Promise.resolve('yes');
      if (choice === 'meaning' && o.current > 0) {
        confirmStep = openModal('Please confirm',
          '<p><strong>' + plural(o.current, 'signature') + ' will need to be re-confirmed.</strong></p>' +
          '<p>They are left out of the count and the final letter until each person signs again on the public page. Continue?</p>',
          [{ label: 'Save and raise version', value: 'yes', primary: true }, { label: 'Cancel', value: 'no' }]);
      }
      return confirmStep.then(function (ok) {
        if (ok !== 'yes') return;
        var args = { p_letter: letter, p_bump: choice === 'meaning' };
        if (typeof base.rev === 'number') args.p_rev = base.rev;   // lets the database refuse if students changed the letter meanwhile
        return call('admin_save_letter', args)
          .then(function (r) { base.letter = null; toast('Saved. The letter is version ' + r.version + '.'); return reload(); });
      });
    }).catch(function (e) {
      if (String(e && e.message) !== 'letter_changed') return toast(errText(e), true);
      return openModal('The letter changed meanwhile',
        '<p>Students edited the letter or moved a section on the shared editing page after this box was filled, so nothing was saved.</p>' +
        '<p class="hint">Load the latest letter to continue. What you typed in this box is replaced by the latest text, so copy it first if you want to keep it.</p>',
        [{ label: 'Load the latest letter', value: 'load', primary: true }, { label: 'Cancel', value: 'cancel' }]
      ).then(function (r) {
        if (r !== 'load') return;
        base.letter = null;
        return reload().then(function () { toast('Latest letter loaded. Check it, then save again.'); });
      });
    });
  }

  function saveWiki() {
    var el = $('input[name=wk]:checked');
    if (!el) return;
    call('admin_save_settings', { p: { wiki_mode: el.value } })
      .then(function () { toast(el.value === 'locked' ? 'The shared editing page is now locked.' : 'The shared editing page is open.'); return reload(); })
      .catch(function (e) { toast(errText(e), true); });
  }

  function saveLen() {
    var limit = $('#w-limit').value.replace(/[\s,]/g, ''), domain = $('#w-domain').value.trim().toLowerCase().replace(/^@/, '');
    if (!/^[0-9]{1,5}$/.test(limit)) return toast('Please enter the limit as a whole number, for example 2600.', true);
    call('admin_save_settings', { p: { letter_limit: limit, rcpt_domain: domain } })
      .then(function () { toast('Saved.'); return reload(); })
      .catch(function (e) { toast(errText(e), true); });
  }

  // ---- form ------------------------------------------------------------
  function saveFields() {
    var p = {}, turnedOff = [];
    FIELD_ROWS.forEach(function (row) {
      var f = row[0], label = row[1];
      var el = $('input[name="m-' + f + '"]:checked');
      if (!el) return;
      p[FIELDS[f].key] = el.value;
      var old = OV.settings[FIELDS[f].key];
      if (el.value === 'off' && old !== 'off' && (OV.counts[f] || 0) > 0) turnedOff.push([f, label, OV.counts[f]]);
    });
    p.deadline_nz = $('#f-deadline').value || '';
    p.send_date = $('#f-senddate').value || '';
    var np = $('input[name=np]:checked');
    if (np) p.names_public = np.value;
    call('admin_save_settings', { p: p }).then(function () {
      var chain = Promise.resolve();
      turnedOff.forEach(function (t) {
        var f = t[0], label = t[1], n = t[2];
        chain = chain.then(function () {
          return openModal(label + ' is now off',
            '<p>Also delete the <strong>' + plural(n, 'value') + '</strong> already collected for “' + esc(label) + '”?</p>' +
            '<p class="hint">Delete removes them from the database for good. Keep leaves them stored but hidden everywhere.</p>',
            [{ label: 'Delete', value: 'delete', danger: true }, { label: 'Keep', value: 'keep', primary: true }]
          ).then(function (r) {
            if (r !== 'delete') return;
            return call('admin_delete_field_values', { p_field: f }).then(function (d) { toast('Deleted ' + plural(d.deleted, 'value') + '.'); });
          });
        });
      });
      return chain;
    }).then(function () { toast('Settings saved.'); return reload(); })
      .catch(function (e) { toast(errText(e), true); });
  }

  // ---- comments --------------------------------------------------------
  function saveComments() {
    var cm = ($('input[name=cm]:checked') || {}).value, cr = ($('input[name=cr]:checked') || {}).value;
    call('admin_save_settings', { p: { comments_mode: cm, comments_in_report: cr } })
      .then(function () { toast('Comment settings saved.'); return reload(); })
      .catch(function (e) { toast(errText(e), true); });
  }
  $('#c-list').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    var id = Number(b.closest('.c-item').getAttribute('data-id'));
    var p;
    if (b.classList.contains('c-approve')) {
      p = call('admin_set_comment', { p_id: id, p_action: 'approve' }).then(function () { toast('Approved.'); });
    } else if (b.classList.contains('c-delete')) {
      p = openModal('Delete this comment?', '<p>The text is removed from the database. This cannot be undone.</p>',
        [{ label: 'Delete', value: 'yes', danger: true }, { label: 'Cancel', value: 'no' }]).then(function (ok) {
          if (ok !== 'yes') return 'skip';
          return call('admin_set_comment', { p_id: id, p_action: 'delete' }).then(function () { toast('Deleted.'); });
        });
    } else return;
    p.then(function (r) { if (r !== 'skip') return reload(); }).catch(function (err) { toast(errText(err), true); });
  });

  // ---- render ----------------------------------------------------------
  // Fills a text box from the database unless the organiser has typed in it since it was last filled.
  function fill(sel, key, value) {
    var el = $(sel);
    if (base[key] !== null && el.value !== base[key]) return false;
    el.value = value; base[key] = value;
    return true;
  }

  function render() {
    var s = OV.settings, c = OV.content, k = OV.counts;
    fill('#w-title', 'title', c.title || ''); fill('#w-intro', 'intro', c.intro || ''); previewIntro();
    var o = OV.letter;
    if (fill('#w-letter', 'letter', c.letter || '')) base.rev = o.rev;
    $('#letter-v').textContent = 'Version ' + o.version + ', updated ' + o.updated_label + ' · ' + plural(o.current, 'current signature') + (o.earlier ? ', ' + o.earlier + ' on earlier versions' : '');
    previewLetter();
    var rc = OV.recipients || {}, rcAll = Number(rc.total) || 0, rcOn = Number(rc.chosen) || 0, noMail = Number(rc.missing) || 0;
    $('#len-stats').textContent = 'The letter is ' + A.num(OV.chars) + ' characters long; the limit is ' + A.num(s.letter_limit) + '. ' +
      'Subject line: ' + (OV.subject ? '“' + OV.subject + '”' : 'none') + '. ' +
      'Recipients: ' + (!rcAll ? 'the list is empty' : !rcOn ? 'none of the ' + rcAll + ' names on the list is ticked yet'
        : rcOn + ' of the ' + rcAll + ' names on the list ' + (rcOn === 1 ? 'is' : 'are') + ' ticked to get the letter' + (noMail ? ', ' + noMail + ' of them without an email address yet' : ', all with an email address')) + '.';
    $('#w-limit').value = String(s.letter_limit || '');
    $('#w-domain').value = s.rcpt_domain || '';
    $$('input[name=wk]').forEach(function (r) { r.checked = r.value === (s.wiki_mode || 'open'); });
    var wk = OV.wiki || {};
    $('#wiki-stats').textContent = (wk.edits ? plural(wk.edits, 'change') + ' so far, the latest by ' + ((wk.last && wk.last.name) || 'someone') + ' at ' + ((wk.last && wk.last.when) || '') + '.' : 'No changes yet.') +
      (wk.open ? '' : ' Editing is closed at the moment.');

    $('#modes').innerHTML = '<thead><tr><th scope="col">Field</th><th scope="col">Setting</th><th scope="col">Values collected</th></tr></thead><tbody>' +
      FIELD_ROWS.map(function (row) {
        var f = row[0], cur = s[FIELDS[f].key];
        var opts = f === 'visa' ? ['off', 'on'] : ['off', 'optional', 'required'];
        return '<tr><th scope="row">' + esc(row[1]) + '</th><td><div class="seg" role="radiogroup" aria-label="' + esc(row[1]) + '">' +
          opts.map(function (op) { return '<label><input type="radio" name="m-' + f + '" value="' + op + '"' + (op === cur ? ' checked' : '') + '><span>' + op.charAt(0).toUpperCase() + op.slice(1) + '</span></label>'; }).join('') +
          '</div></td><td>' + (k[f] || 0) + '</td></tr>';
      }).join('') + '</tbody>';
    $('#f-deadline').value = s.deadline_nz || '';
    $('#f-deadline-now').textContent = s.deadline_label ? 'Currently closes ' + s.deadline_label + ' NZ time.' : 'Currently no closing time: the form stays open.';
    $('#f-senddate').value = s.send_date || '';
    $$('input[name=np]').forEach(function (r) { r.checked = r.value === (s.names_public === 'on' ? 'on' : 'off'); });
    var shown = Number(k.show_name) || 0;
    $('#np-count').textContent = (shown ? (shown === 1 ? '1 person has' : shown + ' people have') + ' chosen to show their name so far. ' : 'Nobody has chosen to show their name yet. ') +
      'People who signed while this was off are not shown unless they sign again and tick the box.';

    $$('input[name=cm]').forEach(function (r) { r.checked = r.value === s.comments_mode; });
    $$('input[name=cr]').forEach(function (r) { r.checked = r.value === s.comments_in_report; });
    var list = OV.comments || [];
    $('#c-count').textContent = String(list.length);
    $('#c-list').innerHTML = list.length ? list.map(function (cm) {
      var who = [cm.programme, cm.endorsement].filter(Boolean).join(', ') || '—';
      return '<li class="c-item" data-id="' + esc(cm.id) + '"><div class="c-meta"><strong>' + esc(cm.name) + '</strong> · ' + esc(who) + ' · ' + esc(cm.when) +
        ' <span class="badge ' + esc(cm.status || '') + '">' + esc(cm.status || '') + '</span>' + (cm.excluded ? ' <span class="badge">excluded</span>' : '') + '</div>' +
        '<p class="c-text">' + esc(cm.comment) + '</p><div class="c-actions">' +
        (cm.status !== 'approved' ? '<button type="button" class="btn small c-approve">Approve</button>' : '') +
        '<button type="button" class="btn small danger c-delete">Delete</button></div></li>';
    }).join('') : '<li class="hint">No comments yet.</li>';

    $('#r-summary').innerHTML = '<ul class="stats"><li><strong>' + esc(o.current) + '</strong> ' + (o.current === 1 ? 'signature' : 'signatures') + ' on version ' + esc(o.version) + ' of the letter' +
      (o.earlier ? ' (+' + esc(o.earlier) + ' on earlier versions, asked to re-confirm)' : '') + '</li>' +
      '<li>' + esc(k.excluded) + ' excluded · ' + esc(k.replaced) + ' replaced by a newer entry · ' + esc(k.pending) + ' comments waiting for approval</li></ul>';
    var ref = (C.SUPABASE_URL.match(/^https?:\/\/([^.\/]+)\./) || [])[1];
    $('#r-table').innerHTML = ref
      ? 'Table view: <a href="https://supabase.com/dashboard/project/' + esc(ref) + '/editor" target="_blank" rel="noopener">Supabase Table Editor</a> → <code>ofl_signatures</code>. Tick <code>excluded</code> on a row to leave that person out of the count and the final letter.'
      : '';
    $('#hist').innerHTML = (OV.history || []).map(function (h) { return '<li>' + esc(h.at) + ' — ' + esc(h.target) + (h.version ? ' (v' + esc(h.version) + ')' : '') + '</li>'; }).join('') || '<li class="hint">Nothing yet.</li>';
  }

  // ---- wiring ------------------------------------------------------------
  $('#login-form').addEventListener('submit', function (e) { e.preventDefault(); login($('#secret').value); });
  $('#logout').addEventListener('click', logout);
  $('#save-intro').addEventListener('click', saveIntro);
  $('#save-letter').addEventListener('click', saveLetter);
  $('#save-wiki').addEventListener('click', saveWiki);
  $('#save-len').addEventListener('click', saveLen);
  $('#save-fields').addEventListener('click', saveFields);
  $('#save-comments').addEventListener('click', saveComments);
  $('#f-deadline-clear').addEventListener('click', function () { $('#f-deadline').value = ''; });
  window.addEventListener('beforeunload', function (ev) {
    if (OV && base.letter !== null && $('#w-letter').value !== base.letter) { ev.preventDefault(); ev.returnValue = ''; }
  });
  if (!C.SUPABASE_URL || !C.SUPABASE_ANON_KEY) { $('#login-err').textContent = 'assets/config.js has no Supabase URL / key yet.'; $('#login-err').hidden = false; }
  else if (secret) login(secret);
})();
