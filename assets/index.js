/* Public sign-up page: the letter in its current order, who has signed, and the form. */
(function () {
  'use strict';
  var A = window.App, C = A.C, esc = A.esc, renderBlocks = A.renderBlocks, rpc = A.rpc, openModal = A.openModal, FIELDS = A.FIELDS;
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }

  var S = null, busy = false, done = false, loading = false;
  var POLL_MS = 10000;   // the letter can change on the shared editing page: keep this page in step

  ['programme', 'endorsement', 'position'].forEach(function (f) {
    var sel = $('#' + f);
    FIELDS[f].options.forEach(function (o) { var op = document.createElement('option'); op.value = o; op.textContent = o; sel.appendChild(op); });
  });

  var pad = new window.SignPad($('#signpad'), { onChange: function () { setErr('signature', ''); } });

  function mode(f) { return (S && S.settings && S.settings[FIELDS[f].key]) || 'off'; }
  // only touch the page when something really changed, so a refresh never disturbs reading or typing
  function setHtml(el, html) { if (el._h !== html) { el._h = html; el.innerHTML = html; } }
  function setText(el, t) { if (el.textContent !== t) el.textContent = t; }

  function setErr(key, msg) {
    var el = document.getElementById('err-' + key);
    if (!el) return;
    el.textContent = msg || '';
    el.hidden = !msg;
    var input = document.getElementById(key);
    if (input) { if (msg) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid'); }
  }
  function clearErrors() {
    $$('.error').forEach(function (e) { e.textContent = ''; e.hidden = true; });
    $$('[aria-invalid]').forEach(function (e) { e.removeAttribute('aria-invalid'); });
  }

  function render() {
    var s = S.settings || {}, c = S.content || {};
    if (c.title) { if (document.title !== c.title) document.title = c.title; setText($('#title'), c.title); }
    setHtml($('#intro'), renderBlocks(c.intro || ''));
    setText($('#count'), String(S.count));
    $('#count-pill').hidden = false;
    setText($('#count-word'), S.count === 1 ? 'student has signed' : 'students have signed');

    // who the letter goes to (names only, folded away until asked for) and its subject line
    var rc = S.recipients || [];
    setText($('#to-sum'), A.recipientsSummary(rc));
    setHtml($('#to-list'), A.recipientsHtml(rc));
    var toBox = $('#to-box');
    toBox.hidden = !rc.length;
    // a short list is shown straight away; a long one stays folded until asked for
    if (!toBox._touched) { var wantOpen = rc.length > 0 && rc.length <= 6; if (toBox.open !== wantOpen) toBox.open = wantOpen; }
    setText($('#subject-text'), S.subject || '');
    $('#subject-line').hidden = !S.subject;
    // the letter, its sections in their current order, and directly under the last one who has signed
    setHtml($('#letter'), A.renderLetter(c.letter || ''));
    setHtml($('#signed-by'), A.signedByHtml(S.count, S.names));
    var v = S.letter || {};
    setText($('#version'), 'Version ' + (v.version || 1) + (v.updated_label ? ', last changed ' + v.updated_label : ''));
    var wikiOpen = S.wiki_open === true && !S.closed;
    setText($('#edit-link-text'), wikiOpen ? 'Edit the letter together' : 'See how the letter was written');
    setText($('#edit-hint'), wikiOpen
      ? 'Anyone in the cohort can improve the wording or move the sections until signatures close.'
      : 'Editing is closed. Every change and who made it is in the history.');
    $('#letter-card').hidden = false;

    ['programme', 'endorsement', 'position', 'email'].forEach(function (f) {
      var m = mode(f), wrap = $('[data-field="' + f + '"]');
      wrap.hidden = m === 'off';
      setText($('.req', wrap), m === 'required' ? 'Required' : 'Optional');
      $('#' + f).required = m === 'required';
    });
    $('[data-field="visa"]').hidden = mode('visa') !== 'on';
    $('[data-field="show-name"]').hidden = s.names_public !== 'on';
    var commentsOn = !!s.comments_mode && s.comments_mode !== 'off';
    $('[data-field="comment"]').hidden = !commentsOn;
    $('#comments-link-wrap').hidden = !commentsOn;
    setText($('#ccount'), String((S.comments || []).length));
    setText($('#deadline-note'), S.deadline_label ? 'Signatures close on ' + S.deadline_label + ' (NZ time).' : '');
    $('#closed').hidden = !S.closed;
    $('#form').hidden = !!S.closed || done;
  }

  function load() {
    if (!C.SUPABASE_URL || !C.SUPABASE_ANON_KEY) { $('#setup-note').hidden = false; return Promise.resolve(); }
    if (loading) return loading;
    loading = rpc('public_state', {}).then(function (st) { S = st; $('#load-error').hidden = true; render(); })
      .catch(function (e) {
        if (S) return;
        var nr = A.notReady(e);
        $('#load-error-title').textContent = nr ? 'This page is being set up' : 'Could not load the page';
        $('#load-error-text').textContent = nr ? 'It will open shortly. Please try again in a few minutes.' : 'Please check your connection and reload. If it keeps happening, contact the organiser.';
        $('#load-error').hidden = false;
        $('#count-pill').hidden = true;          // no number to show yet
      }).then(function () { loading = false; });
    return loading;
  }

  // modals
  document.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-modal]') : null;
    if (!b) return;
    e.preventDefault();
    if (b.getAttribute('data-modal') === 'privacy') openModal('Privacy notice', A.privacyHtml(S ? S.settings : {}));
    else if (b.getAttribute('data-modal') === 'comments') openComments();
  });
  function openComments() {
    var list = (S && S.comments) || [];
    var html = list.length
      ? '<ul class="comment-list">' + list.map(function (cm) {
          var who = [cm.programme, cm.endorsement].filter(Boolean).join(', ') || 'UC teaching student';
          return '<li><p>' + esc(cm.comment) + '</p><p class="meta">' + esc(who) + (cm.when ? ' · ' + esc(cm.when) : '') + '</p></li>';
        }).join('') + '</ul>'
      : '<p>No comments yet.</p>';
    openModal('Comments from students (' + list.length + ')', html);
  }

  $('#comment').addEventListener('input', function (e) { $('#comment-count').textContent = String(e.target.value.length); });
  // once the visitor has opened or closed the list of recipients, the page leaves it as they set it
  $('#to-box > summary').addEventListener('click', function () { $('#to-box')._touched = true; });
  $$('#form input, #form select, #form textarea').forEach(function (el) {
    el.addEventListener('input', function () { setErr(el.id, ''); });
    el.addEventListener('change', function () { setErr(el.id, ''); });
  });

  var EMAIL_RE = /^[a-z0-9][a-z0-9._%+-]*@uclive\.ac\.nz$/;

  function validate() {
    var errs = [];
    var name = $('#name').value.replace(/\s+/g, ' ').trim();
    if (!name) errs.push(['name', 'Please enter your full name.']);
    else if (name.length > 100) errs.push(['name', 'Please use 100 characters or fewer.']);
    ['programme', 'endorsement', 'position'].forEach(function (f) {
      if (mode(f) === 'required' && !$('#' + f).value) errs.push([f, 'Please choose an option.']);
    });
    var email = '';
    if (mode('email') !== 'off') {
      email = $('#email').value.trim().toLowerCase();
      if (!email && mode('email') === 'required') errs.push(['email', 'Please enter your UC email address.']);
      else if (email && !EMAIL_RE.test(email)) errs.push(['email', 'Please use your @uclive.ac.nz address.']);
    }
    var commentsOn = S.settings.comments_mode && S.settings.comments_mode !== 'off';
    var comment = commentsOn ? $('#comment').value.trim() : '';
    if (comment.length > 300) errs.push(['comment', 'Please keep your comment under 300 characters.']);
    var signature = pad.toDataURL();
    if (pad.state !== 'done' || !signature) errs.push(['signature', pad.state === 'signing' ? 'Please tap Done under your signature.' : 'Please sign in the box.']);
    if (!$('#consent').checked) errs.push(['consent', 'Please tick the box to agree.']);
    return {
      errs: errs,
      payload: {
        name: name,
        programme: mode('programme') === 'off' ? '' : $('#programme').value,
        endorsement: mode('endorsement') === 'off' ? '' : $('#endorsement').value,
        position: mode('position') === 'off' ? '' : $('#position').value,
        email: email,
        visa: mode('visa') === 'on' ? $('#visa').checked : false,
        // only sent as true when the organiser offers it and this person ticked it
        show_name: S.settings.names_public === 'on' ? $('#show-name').checked : false,
        comment: comment,
        consent: $('#consent').checked,
        signature: signature || '',
        website: $('#website').value
      }
    };
  }

  function focusError(key) {
    var el = key === 'signature' ? $('#signpad .sp-box') : key === 'form' ? $('#submit') : document.getElementById(key);
    var target = el || document.getElementById('err-' + key);
    if (!target) return;
    try { target.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { target.scrollIntoView(); }
    if (el && el.focus && key !== 'signature') setTimeout(function () { try { el.focus({ preventScroll: true }); } catch (e) {} }, 350);
  }

  var SERVER_MSG = {
    name: 'Please enter your full name.', programme: 'Please choose your programme.', endorsement: 'Please choose your endorsement.',
    position: 'Please choose an option.', email: 'Please use your @uclive.ac.nz address.', comment: 'Please keep your comment under 300 characters.',
    signature: 'Please sign in the box and tap Done.', consent: 'Please tick the box to agree.'
  };

  $('#form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (busy || !S) return;
    clearErrors();
    var v = validate();
    if (v.errs.length) { v.errs.forEach(function (x) { setErr(x[0], x[1]); }); focusError(v.errs[0][0]); return; }
    busy = true;
    var btn = $('#submit'); btn.disabled = true; btn.textContent = 'Sending…';
    rpc('submit_signature', { p: v.payload }).then(function (r) {
      done = true;
      return Promise.resolve(loading).then(load).then(function () { showThanks((r && r.first_name) || v.payload.name.split(' ')[0]); });
    }).catch(function (err) {
      var m = String((err && err.message) || '');
      if (SERVER_MSG[m]) { setErr(m, SERVER_MSG[m]); focusError(m); }
      else if (m === 'closed') { load().then(function () { if (S) { S.closed = true; render(); } }); }
      else if (m === 'network') { setErr('form', 'Could not reach the server. Please check your connection and try again.'); }
      else { setErr('form', 'Sorry, your submission could not be saved. Please try again.'); }
    }).then(function () { busy = false; btn.disabled = false; btn.textContent = 'Submit'; });
  });

  function showThanks(first) {
    var send = ((S && S.settings && S.settings.send_date) || '').trim();
    var email = (C.ORGANISER_EMAIL || '').trim();
    $('#thanks-text').innerHTML = 'Thank you, <strong>' + esc(first) + '</strong>. Your signature has been added to the letter. ' +
      'The organiser will send it ' + (send ? esc(send) : 'soon') + '. ' +
      'To change or remove your entry, ' + (email ? 'email <a href="mailto:' + esc(email) + '">' + esc(email) + '</a>' : 'contact the organiser') + '. ' +
      'Please share this page with the rest of the cohort.';
    $('#form').hidden = true;
    $('#thanks').hidden = false;
    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); }
    $('#thanks').focus({ preventScroll: true });
  }

  $('#share').addEventListener('click', function () {
    var url = location.href.split('#')[0], title = document.title;
    if (navigator.share) { navigator.share({ title: title, url: url }).catch(function () {}); return; }
    if (navigator.clipboard) {
      navigator.clipboard.writeText(url).then(function () { $('#share-msg').textContent = 'Link copied.'; }, function () { $('#share-msg').textContent = url; });
    } else { $('#share-msg').textContent = url; }
  });

  load();
  setInterval(function () { if (!document.hidden && !busy) load(); }, POLL_MS);
  document.addEventListener('visibilitychange', function () { if (!document.hidden && !busy) load(); });
})();
