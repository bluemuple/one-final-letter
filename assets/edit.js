/* Shared editing page: anyone with the link can improve the letter, one section at a time,
   move the sections up or down, add a section between two others, correct the list of people
   the letter is sent to, change its subject line and its length limit. The page asks the server
   for the current state every few seconds, so every change, name and "is editing now" badge
   appears for everyone without reloading. */
(function () {
  'use strict';
  var A = window.App, C = A.C, esc = A.esc, rpc = A.rpc, openModal = A.openModal, plural = A.plural;
  function $(s, r) { return (r || document).querySelector(s); }

  var NAME_KEY = 'ofl_editor_name', POLL_MS = 3000;
  var client = (Math.random().toString(36).slice(2) + Date.now().toString(36)).slice(0, 24);
  var name = ''; try { name = (localStorage.getItem(NAME_KEY) || '').replace(/\s+/g, ' ').trim().slice(0, 40); } catch (e) {}
  var S = null;          // last state from the server
  var els = {};          // section id → element
  var editing = null;    // { id, baseRev, baseBody, el, box, ta, busy, gone }
  var adding = null;     // a new section being written: { after, host, box, ta, busy, gone }
  var subj = null;       // the subject line being edited: { baseRev, baseText, box, input, busy }
  var rgEls = {}, rrEls = {};       // recipients: group key → <details>, recipient id → row
  var subjRev = null, lmSeen = null, lmSynced = null;   // what was last shown, to notice other people's changes
  var fmt = A.num;
  var inflight = null, firstRender = true, mineUntil = 0;
  var reqSeq = 0, appliedSeq = 0;   // answers are applied in the order the questions were asked
  var moving = false, queue = [];   // one move at a time; quick taps wait their turn
  var lastTap = null;               // where and what the last move tap was
  var drag = null;                  // a section being dragged with the mouse
  var H = null;                     // history dialog: { list, block, details }
  var reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  var PENCIL = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/></svg>';
  var BUBBLE = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M4 5h16v11H10l-5 4v-4H4z"/></svg>';
  var UP = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12 5.5l8 12.5H4z"/></svg>';
  var DOWN = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12 18.5L4 6h16z"/></svg>';
  var GRIP = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><g fill="currentColor"><circle cx="9" cy="6" r="1.7"/><circle cx="15" cy="6" r="1.7"/><circle cx="9" cy="12" r="1.7"/><circle cx="15" cy="12" r="1.7"/><circle cx="9" cy="18" r="1.7"/><circle cx="15" cy="18" r="1.7"/></g></svg>';

  var MSG = {
    closed: 'Editing has just closed, so this change can no longer be saved. Copy your text if you want to keep it.',
    body: 'This section is too long. Please keep it under 6,000 characters.',
    letter: 'The letter cannot be empty, and it cannot be longer than 20,000 characters.',
    busy: 'Many people are saving right now. Please try again in a minute.',
    full: 'The history is full. Please contact the organiser.',
    network: 'Could not reach the server. Your text is still here. Please try again.',
    not_found: 'That version could not be found.',
    empty: 'Please write the new section first.',
    too_long: 'That would make the letter longer than its limit. Shorten the text, or raise the limit at the bottom of this page.',
    subject: 'Please keep the subject line under 200 characters.',
    email: 'That does not look like an email address.',
    exists: 'That name is already on the list.',
    who: 'Please enter a name or a team (up to 80 characters).',
    rcpt_full: 'The list is full (200 names).',
    limit: 'Please enter a whole number, for example 2600.',
    limit_high: 'The limit cannot be higher than 20,000 characters.'
  };
  function errCode(err) { return String((err && err.message) || ''); }
  function noop() {}
  function squish(t) { return String(t == null ? '' : t).replace(/\s+/g, ' ').trim(); }

  // toast(message[, isError[, { label, fn }]]) — the third argument adds a button (Undo)
  function hideToast() {
    var t = $('#toast'); t.className = 'toast';
    var b = t.querySelector('button'); if (b) b.disabled = true;
  }
  function toast(msg, isErr, action) {
    var t = $('#toast');
    t.textContent = msg;
    t.className = 'toast show' + (isErr ? ' err' : '') + (action ? ' has-action' : '');
    if (action) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'toast-btn'; b.textContent = action.label;
      b.addEventListener('click', function () { hideToast(); action.fn(); });
      t.appendChild(b);
    }
    clearTimeout(toast._t); toast._t = setTimeout(hideToast, action ? 10000 : 4500);
  }
  // A short name for a section: the start of its first line, without the emphasis stars.
  function labelOf(body) { var l = String(body || '').split('\n')[0].replace(/\*+/g, '').replace(/\s+/g, ' ').trim(); return l.length > 48 ? l.slice(0, 46) + '…' : l; }
  function ago(at) {
    if (!at || !S) return '';
    var d = Math.max(0, S.now - at);
    if (d < 45) return 'just now';
    if (d < 3600) return Math.max(1, Math.round(d / 60)) + ' min ago';
    if (d < 86400) { var h = Math.round(d / 3600); return h + (h === 1 ? ' hour ago' : ' hours ago'); }
    var dd = Math.round(d / 86400); return dd + (dd === 1 ? ' day ago' : ' days ago');
  }
  // same clean-up as the server, to tell "nothing changed" apart from a real edit
  function norm(t) { return A.splitChunks(t).join('\n\n'); }
  function blockById(id) { return S ? S.blocks.filter(function (b) { return b.id === id; })[0] : null; }
  function indexOfBlock(id) { if (S) for (var i = 0; i < S.blocks.length; i++) if (S.blocks[i].id === id) return i; return -1; }
  function dialog() { var d = document.getElementById('app-dialog'); return d && d.hasAttribute('open') ? d : null; }
  function setDlg(html, title) { var d = dialog(); if (!d) return; if (title) $('.dlg-title', d).textContent = title; $('.dlg-body', d).innerHTML = html; $('.dlg-panel', d).scrollTop = 0; }
  function setHtml(el, html) { if (el._h !== html) { el._h = html; el.innerHTML = html; } }

  // ---- talking to the server -------------------------------------------
  function fetchState(extra) {
    var p = { client: client };
    if (editing && name) { p.editing = String(editing.id); p.name = name; }
    if (extra) Object.keys(extra).forEach(function (k) { p[k] = extra[k]; });
    return rpc('wiki_state', { p: p });
  }
  function refresh(extra) {
    var seq = ++reqSeq;
    return fetchState(extra).then(function (st) {
      // An older answer must not undo a newer one. While a move of our own is on its way, or a
      // section is being dragged, the page keeps what it shows; a fresh state is asked for afterwards.
      if (seq < appliedSeq || moving || drag) return st;
      appliedSeq = seq;
      S = st; $('#load-error').hidden = true; render(); return st;
    });
  }
  function tick() {
    if (document.hidden || inflight || moving || drag) return;
    inflight = refresh().catch(onLoadError).then(function () { inflight = null; });
  }
  function onLoadError(e) {
    if (S) { $('#live').textContent = 'Reconnecting…'; return; }
    var nr = A.notReady(e);
    $('#load-error-title').textContent = nr ? 'The editing page is being set up' : 'Could not load the letter';
    $('#load-error-text').textContent = nr ? 'It will open shortly. Please try again in a few minutes.' : 'Please check your connection and reload. If it keeps happening, contact the organiser.';
    $('#load-error').hidden = false;
  }

  // ---- drawing -----------------------------------------------------------
  function flash(el) { el.classList.add('flash'); clearTimeout(el._f); el._f = setTimeout(function () { el.classList.remove('flash'); }, 2600); }

  function makeBlock(b) {
    var el = document.createElement('section');
    el.className = 'wb'; el.setAttribute('data-id', b.id);
    el.innerHTML = '<div class="wb-view"><div class="wb-body letter"></div><div class="wb-tools">' +
      '<button type="button" class="wb-edit">' + PENCIL + '</button>' +
      '<button type="button" class="wb-note" aria-expanded="false">' + BUBBLE + '<span class="wb-note-n" hidden></span></button></div></div>' +
      '<div class="wb-meta"><span class="wb-move">' +
      '<span class="wb-grip" aria-hidden="true" title="Drag to move this section">' + GRIP + '</span>' +
      '<button type="button" class="wb-up">' + UP + '</button><button type="button" class="wb-down">' + DOWN + '</button></span>' +
      '<span class="wb-who"></span><button type="button" class="linklike wb-cbtn">Add a comment</button>' +
      '<span class="wb-live" hidden></span><button type="button" class="linklike wb-hist">History</button></div>' +
      '<div class="wb-thread" hidden></div>' +
      '<div class="wb-add"><button type="button" class="wb-addbtn"><span class="wb-addplus" aria-hidden="true">+</span><span class="wb-addtxt">Add a section</span></button></div>';
    return el;
  }

  function updateBlock(el, b, isNew, idx, total) {
    var sig = b.rev + '|' + b.body, lab = labelOf(b.body);
    if (el._sig !== sig) {
      var changed = !isNew && el._body !== b.body;
      el._sig = sig; el._body = b.body;
      $('.wb-body', el).innerHTML = A.renderChunk(b.body);
      $('.wb-edit', el).setAttribute('aria-label', 'Edit this section: ' + lab);
      if (changed || (isNew && !firstRender)) {
        if (editing && editing.id === b.id) conflictNotice(b);
        else {
          flash(el);
          if (b.by && Date.now() > mineUntil) toast(b.by + (isNew ? ' added “' : ' edited “') + lab + '”');
        }
      }
    }
    // moved by someone else since the last look
    if (!isNew && !firstRender && el._idx !== undefined && el._idx !== idx && b.mat && b.mat !== el._mat && Date.now() > mineUntil) {
      flash(el); el._lift = true;
      toast((b.mby || 'Someone') + ' moved “' + lab + '” ' + (idx < el._idx ? 'up' : 'down'));
    }
    el._mat = b.mat; el._idx = idx;

    // a section that someone wrote and nobody has changed since is at its first revision
    var who = b.by ? (b.rev === 1 ? 'Added by <strong>' : 'Edited by <strong>') + esc(b.by) + '</strong> · ' + esc(ago(b.at)) : 'Original text';
    if (b.mby) who += ' · moved by <strong>' + esc(b.mby) + '</strong> · ' + esc(ago(b.mat));
    var others = b.editing || [];
    var live = others.length ? others.join(', ') + (others.length === 1 ? ' is' : ' are') + ' editing now' : '';
    var n = Number(b.notes) || 0;
    var msig = [who, live, n, S.open, lab, idx, total].join('|');
    if (el._meta !== msig) {
      el._meta = msig;
      $('.wb-who', el).innerHTML = who;
      var lv = $('.wb-live', el); lv.textContent = live; lv.hidden = !live;
      var nb = $('.wb-note', el), badge = $('.wb-note-n', el);
      badge.textContent = n ? String(n) : ''; badge.hidden = !n;
      nb.setAttribute('aria-label', (n ? plural(n, 'comment') : 'No comments yet') + ' on this section: ' + lab + '. Show or hide the comments');
      var cb = $('.wb-cbtn', el);
      cb.hidden = !S.open;
      cb.setAttribute('aria-label', 'Add a comment' + (b.by ? ' on the edit by ' + b.by : '') + ': ' + lab);
      $('.wb-hist', el).setAttribute('aria-label', 'History of this section: ' + lab);
      $('.wb-addbtn', el).setAttribute('aria-label', 'Add a new section after this one: ' + lab);
      // ▲▼: the first section cannot go up, the last cannot go down
      var up = $('.wb-up', el), down = $('.wb-down', el), act = document.activeElement;
      var place = ' (section ' + (idx + 1) + ' of ' + total + ')';
      up.setAttribute('aria-label', 'Move this section up: ' + lab + place);
      down.setAttribute('aria-label', 'Move this section down: ' + lab + place);
      up.disabled = idx === 0; down.disabled = idx === total - 1;
      // a button that just switched off cannot keep the keyboard focus: hand it to its neighbour
      if (act === up && up.disabled && !down.disabled) down.focus({ preventScroll: true });
      else if (act === down && down.disabled && !up.disabled) up.focus({ preventScroll: true });
      $('.wb-move', el).hidden = !S.open || total < 2;
    }
    $('.wb-edit', el).hidden = !S.open;
    $('.wb-add', el).hidden = !S.open && !(adding && adding.after === b.id);
    if (el._thread && el._thread.open) syncThread(el, b);
  }

  function renderMe() { $('#me').hidden = !name; $('#me-name').textContent = name; }

  function domBlocks(wrap) { return Array.prototype.filter.call(wrap.children, function (c) { return c.classList && c.classList.contains('wb'); }); }
  function tops(list) { var m = {}; list.forEach(function (el) { m[el.getAttribute('data-id')] = el.getBoundingClientRect().top; }); return m; }

  // Puts the sections in order by moving as few elements as possible, and never the one that
  // holds the keyboard focus or an open editor: taking that out of the page would lose the caret.
  function placeBlocks(wrap, list) {
    var act = document.activeElement, pinned = act && act.closest ? act.closest('.wb') : null;
    if (!pinned || list.indexOf(pinned) < 0 || pinned.parentNode !== wrap) pinned = null;
    if (!pinned && editing && list.indexOf(editing.el) >= 0 && editing.el.parentNode === wrap) pinned = editing.el;
    var i, ref;
    if (!pinned) {
      for (i = 0, ref = null; i < list.length; i++) {
        var want = ref ? ref.nextSibling : wrap.firstChild;
        if (list[i] !== want) wrap.insertBefore(list[i], want);
        ref = list[i];
      }
      return;
    }
    var k = list.indexOf(pinned);
    for (i = k - 1, ref = pinned; i >= 0; i--) {
      if (list[i].parentNode !== wrap || list[i].nextSibling !== ref) wrap.insertBefore(list[i], ref);
      ref = list[i];
    }
    for (i = k + 1, ref = pinned; i < list.length; i++) {
      if (ref.nextSibling !== list[i]) wrap.insertBefore(list[i], ref.nextSibling);
      ref = list[i];
    }
  }

  // Which section should stay where it is on the screen while the others change places:
  // the one being edited or holding the keyboard focus if it is in view, else the one being read.
  function inView(el) { var r = el.getBoundingClientRect(); return r.bottom > 60 && r.top < window.innerHeight - 40; }
  function pickAnchor(wrap, shown) {
    if (editing && shown.indexOf(editing.el) >= 0 && inView(editing.el)) return editing.el;
    var act = document.activeElement, p = act && act.closest ? act.closest('.wb') : null;
    if (p && shown.indexOf(p) >= 0 && inView(p)) return p;
    if (wrap.getBoundingClientRect().top >= 0) return null;        // the top of the letter is in view: nothing to hold
    for (var i = 0; i < shown.length; i++) if (shown[i].getBoundingClientRect().bottom > 60) return shown[i];
    return null;
  }

  // After the sections changed places: keep the anchor where it was (or bring the section that
  // has to be seen into view), and let the others glide from where they were on the screen.
  function settle(before, anchor, anchorTop, list, lift, reveal) {
    var vh = window.innerHeight;
    if (anchor && anchor.isConnected) {
      var d = anchor.getBoundingClientRect().top - anchorTop;
      if (Math.abs(d) > 0.5) window.scrollBy(0, d);
    } else if (reveal && reveal.isConnected) {
      // measured before anything is animated, so this is where the section really is now
      var r = reveal.getBoundingClientRect();
      if (r.top < 70 || r.bottom > vh - 90) window.scrollBy(0, r.top - Math.max(70, (vh - r.height) / 2));
    }
    if (reduceMotion) return;
    if (lift && lift.isConnected) {
      lift.classList.add('wb-lift');
      clearTimeout(lift._l); lift._l = setTimeout(function () { lift.classList.remove('wb-lift'); }, 320);
    }
    list.forEach(function (el) {
      var id = el.getAttribute('data-id');
      if (!(id in before) || !el.animate) return;
      var dy = Math.max(-vh, Math.min(vh, before[id] - el.getBoundingClientRect().top));
      if (Math.abs(dy) < 2) return;
      if (el !== lift) el.classList.add('wb-slide');
      var an = el.animate([{ transform: 'translateY(' + dy + 'px)' }, { transform: 'translateY(0)' }], { duration: 260, easing: 'cubic-bezier(.2,.7,.2,1)' });
      an.onfinish = an.oncancel = function () { el.classList.remove('wb-slide'); };
    });
  }

  // opts: { anchor, anchorTop, noAnchor, before, lift, reveal } — used when this page itself moved a section
  function render(opts) {
    opts = opts || {};
    var st = S, status = $('#status');
    $('#paper').hidden = false;
    if (st.open) {
      status.className = 'wk-status';
      status.textContent = st.deadline_label ? 'Editing is open until signatures close on ' + st.deadline_label + ' (NZ time).' : 'Editing is open.';
    } else {
      status.className = 'wk-status closed';
      status.textContent = st.closed ? 'Editing is closed because signatures have closed. This is the final text.' : 'Editing is locked while the organiser prepares the letter.';
    }
    renderMe();
    $('#paper').classList.toggle('is-open', !!st.open);
    renderTo(); renderSubject();
    $('#add-top').hidden = !st.open && !(adding && adding.after === 0);
    var wrap = $('#blocks'), seen = {};
    var list = st.blocks.map(function (b) {
      seen[b.id] = true;
      if (!els[b.id]) { els[b.id] = makeBlock(b); els[b.id]._new = true; }
      return els[b.id];
    });
    Object.keys(els).forEach(function (id) {
      if (seen[id]) return;
      if (editing && String(editing.id) === id) {
        if (!editing.gone) { editing.gone = true; showWarn('This section was removed or replaced while you were editing. Copy your text if you want to keep it, then press Cancel.'); setBusy(true); }
        return;
      }
      if (adding && String(adding.after) === id) { if (!adding.gone) markAddGone(); els[id].classList.add('wb-gone'); return; }
      els[id].remove(); delete els[id];
    });

    // Did the sections that are already on the page change places?
    var shown = domBlocks(wrap).filter(function (el) { return list.indexOf(el) >= 0; });
    var wanted = list.filter(function (el) { return el.parentNode === wrap; });
    var reordered = shown.some(function (el, i) { return el !== wanted[i]; });
    var before = null, anchor = null, anchorTop = 0;
    if (reordered) {
      before = opts.before || tops(shown);
      anchor = opts.noAnchor ? null : (opts.anchor || pickAnchor(wrap, shown));
      if (anchor) anchorTop = opts.anchorTop != null ? opts.anchorTop : anchor.getBoundingClientRect().top;
    }
    placeBlocks(wrap, list);
    var lift = opts.lift || null;
    st.blocks.forEach(function (b, i) {
      var el = els[b.id];
      updateBlock(el, b, !!el._new, i, st.blocks.length);
      el._new = false;
      if (el._lift) { lift = lift || el; el._lift = false; }
    });
    if (reordered) settle(before, anchor, anchorTop, list, lift, opts.reveal || null);

    if (editing && !st.open && !editing.gone) { showWarn(esc(MSG.closed)); setBusy(true); }
    if (adding && !st.open) { showWarnIn(adding.box, esc(MSG.closed)); $('.wk-addsave', adding.box).disabled = true; }
    if (subj && !st.open) { showWarnIn(subj.box, esc(MSG.closed)); $('.sj-save', subj.box).disabled = true; }
    if (!st.open) queue.length = 0;
    drawCounter(); renderLimit();
    // directly under the last section: who has signed
    setHtml($('#signed-by'), A.signedByHtml(st.count, st.names));
    $('#live').textContent = 'Live: this page updates by itself · ' + plural(st.edits, 'change') + ' so far · ' + plural(st.count, 'signature');
    firstRender = false;
  }

  // ---- name --------------------------------------------------------------
  function ensureName(force) {
    if (name && !force) return Promise.resolve(true);
    function ask(warn) {
      var p = openModal('Your name',
        (warn ? '<p class="error">' + esc(warn) + '</p>' : '') +
        '<div class="field" style="margin-top:0"><label for="wk-name">Name</label><input type="text" id="wk-name" maxlength="40" autocomplete="name" autocapitalize="words"></div>' +
        '<p class="hint">Your name is shown on this page beside your edits, moves, ticks and comments and in the history, where anyone with the link can see it. You will only be asked once on this device.</p>',
        [{ label: 'Continue', value: 'ok', primary: true }, { label: 'Cancel', value: 'cancel' }]);
      var input = $('#wk-name'); input.value = name;
      setTimeout(function () { try { input.focus(); input.select(); } catch (e) {} }, 40);
      input.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') { ev.preventDefault(); var b = $('#app-dialog .dlg-actions .btn.primary'); if (b) b.click(); }
      });
      return p.then(function (res) {
        if (res !== 'ok') return false;
        var v = ($('#wk-name').value || '').replace(/\s+/g, ' ').trim().slice(0, 40);
        if (!v) return ask('Please enter your name.');
        name = v; try { localStorage.setItem(NAME_KEY, name); } catch (e) {}
        renderMe();
        return true;
      });
    }
    return ask('');
  }

  // ---- editing one section ------------------------------------------------
  function showWarnIn(box, html, theirs) {
    if (!box) return;
    var w = $('.wk-warn', box);
    w.innerHTML = html + (theirs != null ? '<pre class="wk-theirs">' + esc(theirs) + '</pre>' : '');
    w.hidden = false;
  }
  function showWarn(html, theirs) { if (editing) showWarnIn(editing.box, html, theirs); }
  function setBusy(on) { if (editing) { $('.wk-save', editing.box).disabled = on; } }
  function dirty() { return !!editing && norm(editing.ta.value) !== norm(editing.baseBody); }
  function subjDirty() { return !!subj && squish(subj.input.value) !== subj.baseText; }
  // Is there typed text, in any of the three editors, that has not been saved?
  function anyDirty() { return dirty() || (!!adding && !!norm(adding.ta.value)) || subjDirty(); }
  // Only one editor is open at a time: a section, a new section, or the subject line.
  function closeOpenEditors() { if (editing) closeEditor(); if (adding) closeAdd(); if (subj) closeSubject(); }
  function autoGrow(ta) { ta.style.height = 'auto'; ta.style.height = Math.min(Math.max(ta.scrollHeight + 4, 120), Math.round(window.innerHeight * 0.7)) + 'px'; }

  // Under an open editor: how long the letter would be with this change.
  function lengthAfter() {
    if (!S || typeof S.chars !== 'number') return null;
    if (editing) { var b = blockById(editing.id); return S.chars - (b ? A.letterChars(b.body) : 0) + A.letterChars(norm(editing.ta.value)); }
    if (adding) return S.chars + A.letterChars(norm(adding.ta.value));
    return null;
  }
  function tooLongHtml(n) {
    var by = n != null && n > S.limit ? '<strong>' + esc(fmt(n - S.limit)) + '</strong> ' + (n - S.limit === 1 ? 'character' : 'characters') + ' ' : '';
    return 'That would make the letter ' + by + 'longer than its limit of ' + esc(fmt(S.limit)) + ' characters. Shorten the text, or raise the limit at the bottom of this page.';
  }
  function drawCounter() {
    var box = editing ? editing.box : adding ? adding.box : null, n = lengthAfter();
    if (!box || n === null) return;
    var el = $('.wk-count', box), over = n > S.limit && n > S.chars;
    var text = 'Letter length with this change: ' + fmt(n) + ' of ' + fmt(S.limit) + ' characters' + (over ? ', ' + fmt(n - S.limit) + ' too many' : '');
    if (el.textContent !== text) el.textContent = text;
    el.className = 'wk-count' + (over ? ' over' : '');
  }

  function conflictNotice(b) {
    var e = editing;
    if (!e || e.id !== b.id || b.rev === e.baseRev) return;
    e.baseRev = b.rev; e.baseBody = b.body;
    showWarn('<strong>' + esc(b.by || 'Someone') + '</strong> changed this section while you were editing. Their text is shown below. Bring what you want to keep into your own text, then save again.', b.body);
  }

  function confirmDiscard() {
    if (!anyDirty()) return Promise.resolve(true);
    return openModal('Discard your changes?', '<p>The text you have typed and not saved will be lost.</p>',
      [{ label: 'Keep editing', value: 'keep', primary: true }, { label: 'Discard', value: 'discard', danger: true }])
      .then(function (r) { return r === 'discard'; });
  }

  function startEdit(id) {
    if (!S || !S.open) return;
    if (editing && editing.id === id) return;
    confirmDiscard().then(function (ok) {
      if (!ok) return;
      closeOpenEditors();
      return ensureName().then(function (has) { if (has) openEditor(id); });
    });
  }

  function openEditor(id) {
    var b = blockById(id), el = els[id];
    if (!b || !el || !S.open) return;
    var box = document.createElement('div');
    box.className = 'wb-editor';
    box.innerHTML = '<label class="sr-only" for="wk-ta">Text of this section</label><textarea id="wk-ta" spellcheck="true"></textarea>' +
      '<p class="wk-count"></p>' +
      '<p class="hint">Each line is a paragraph. A blank line splits this section in two; an empty box removes it. Put *one star* on each side for italics and **two stars** for bold.</p>' +
      '<div class="notice wk-warn" role="alert" hidden></div>' +
      '<div class="actions"><button type="button" class="btn primary wk-save">Save changes</button><button type="button" class="btn wk-cancel">Cancel</button></div>';
    $('.wb-view', el).hidden = true;
    el.insertBefore(box, $('.wb-meta', el));
    el.classList.add('is-editing');
    var ta = $('textarea', box);
    ta.value = b.body;
    editing = { id: id, baseRev: b.rev, baseBody: b.body, el: el, box: box, ta: ta, busy: false, gone: false };
    ta.addEventListener('input', function () { autoGrow(ta); drawCounter(); });
    ta.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); save(); } });
    autoGrow(ta); drawCounter();
    try { ta.focus({ preventScroll: true }); } catch (e) { ta.focus(); }
    try { el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {}
    tick();   // tell the others straight away
  }

  function closeEditor() {
    if (!editing) return;
    var e = editing; editing = null;
    e.box.remove();
    $('.wb-view', e.el).hidden = false;
    e.el.classList.remove('is-editing');
    if (e.gone) { e.el.remove(); delete els[e.id]; }
    refresh({ left: 'true' }).catch(function () {});
  }

  function cancelEdit() { confirmDiscard().then(function (ok) { if (ok) closeEditor(); }); }

  function save() {
    var e = editing;
    if (!e || e.busy || e.gone) return;
    if (!dirty()) { closeEditor(); toast('No changes to save.'); return; }
    if (norm(e.ta.value)) { doSave(e, false); return; }
    // an empty box takes the section out of the letter: ask first
    if (S.blocks.length < 2) { showWarn('This is the only section of the letter, so it cannot be removed.'); return; }
    openModal('Remove this section?', '<p>Saving an empty box takes this section out of the letter.</p>' +
      '<p class="hint">Nothing is lost: it stays in the history and can be brought back from there.</p>',
      [{ label: 'Remove the section', value: 'yes', danger: true }, { label: 'Keep editing', value: 'no', primary: true }])
      .then(function (ok) { if (ok === 'yes') doSave(e, true); });
  }

  function doSave(e, removing) {
    if (editing !== e || e.busy || e.gone) return;
    e.busy = true; setBusy(true);
    rpc('wiki_save', { p: { block_id: e.id, base_rev: e.baseRev, body: e.ta.value, name: name } }).then(function (r) {
      mineUntil = Date.now() + 6000;
      var el = e.el;
      closeEditor();
      if (r && r.changed === false) { toast('No changes to save.'); return; }
      if (removing) { toast('Section removed. Thank you, ' + name + '. It can be brought back from the History.'); return; }
      flash(el);
      celebrate(e.id);
    }).catch(function (err) {
      e.busy = false; setBusy(false);
      var m = String((err && err.message) || '');
      if (m === 'conflict') {
        refresh().then(function () { var b = blockById(e.id); if (b) conflictNotice(b); }).catch(function () { showWarn(esc(MSG.network)); });
      } else if (m === 'gone') {
        e.gone = true; setBusy(true);
        showWarn('This section was removed or replaced while you were editing. Copy your text if you want to keep it, then press Cancel.');
      } else if (m === 'name') {
        ensureName(true).then(function (has) { if (has) doSave(e, removing); });
      } else if (m === 'too_long') {
        // the numbers may have changed since this page last looked: get them, then say by how much
        refresh().catch(noop).then(function () { if (editing === e) { showWarn(tooLongHtml(lengthAfter())); drawCounter(); } });
      } else {
        if (m === 'closed') setBusy(true);
        showWarn(esc(MSG[m] || 'Sorry, your change could not be saved. Your text is still here. Please try again.'));
      }
    });
  }

  // ---- a new section between two others --------------------------------------------
  // after = the id of the section it follows, 0 = the very top of the letter.
  function addHost(after) { return after === 0 ? $('#add-top') : (els[after] ? $('.wb-add', els[after]) : null); }

  function startAdd(after) {
    if (!S || !S.open) return;
    if (adding && adding.after === after) { try { adding.ta.focus(); } catch (e) {} return; }
    confirmDiscard().then(function (ok) {
      if (!ok) return;
      closeOpenEditors();
      return ensureName().then(function (has) { if (has) openAdd(after); });
    });
  }

  function openAdd(after) {
    var host = addHost(after);
    if (!host || !S.open || (after !== 0 && !blockById(after))) return;
    var box = document.createElement('div');
    box.className = 'wb-editor wb-newbox';
    box.innerHTML = '<label class="sr-only" for="wk-new">Text of the new section</label><textarea id="wk-new" spellcheck="true" placeholder="Write the new section here"></textarea>' +
      '<p class="wk-count"></p>' +
      '<p class="hint">Each line is a paragraph. A blank line starts another section. Put *one star* on each side for italics and **two stars** for bold.</p>' +
      '<div class="notice wk-warn" role="alert" hidden></div>' +
      '<div class="actions"><button type="button" class="btn primary wk-addsave">Add this section</button><button type="button" class="btn wk-addcancel">Cancel</button></div>';
    host.appendChild(box);
    host.classList.add('is-adding'); host.hidden = false;
    var ta = $('textarea', box);
    adding = { after: after, host: host, box: box, ta: ta, busy: false, gone: false };
    ta.addEventListener('input', function () { autoGrow(ta); drawCounter(); });
    ta.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); saveAdd(); } });
    autoGrow(ta); drawCounter();
    try { ta.focus({ preventScroll: true }); } catch (e) { ta.focus(); }
    try { box.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {}
  }

  function closeAdd() {
    if (!adding) return;
    var a = adding; adding = null;
    a.box.remove(); a.host.classList.remove('is-adding');
    // the section it was going to follow was removed meanwhile and only kept for the sake of the typed text
    if (a.after !== 0 && els[a.after] && !blockById(a.after)) { els[a.after].remove(); delete els[a.after]; }
    if (S && !S.open) a.host.hidden = true;
  }
  function cancelAdd() { confirmDiscard().then(function (ok) { if (ok) closeAdd(); }); }

  // The section the new one was going to follow is gone: offer the end of the letter instead.
  function markAddGone() {
    var a = adding; if (!a || a.gone) return;
    a.gone = true;
    showWarnIn(a.box, 'The section above was removed while you were writing. Your text is still here: you can add it at the end of the letter instead.');
    $('.wk-addsave', a.box).textContent = 'Add it at the end of the letter';
  }

  function saveAdd() {
    var a = adding;
    if (!a || a.busy || !S) return;
    var body = a.ta.value;
    if (!norm(body)) { showWarnIn(a.box, esc(MSG.empty)); try { a.ta.focus(); } catch (e) {} return; }
    var after = a.gone ? S.blocks[S.blocks.length - 1].id : a.after;
    var btn = $('.wk-addsave', a.box);
    a.busy = true; btn.disabled = true;
    rpc('wiki_add', { p: { after: after, body: body, name: name } }).then(function (r) {
      mineUntil = Date.now() + 6000;
      var ids = (r && r.ids) || [];
      closeAdd();
      return refresh().catch(noop).then(function () {
        var el = ids.length ? els[ids[0]] : null;
        if (el) { flash(el); try { el.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
        celebrate(ids.length === 1 ? ids[0] : null, ids.length > 1 ? 'Your ' + ids.length + ' new sections are saved.' : 'Your new section is saved.');
      });
    }).catch(function (err) {
      a.busy = false; btn.disabled = false;
      var m = errCode(err);
      if (m === 'gone') {
        if (a.gone) showWarnIn(a.box, 'Sorry, the new section could not be added there. Your text is still here. Please try again.');
        else refresh().catch(noop).then(function () { if (adding === a) markAddGone(); });
      } else if (m === 'name') {
        ensureName(true).then(function (has) { if (has) saveAdd(); });
      } else if (m === 'too_long') {
        refresh().catch(noop).then(function () { if (adding === a) { showWarnIn(a.box, tooLongHtml(lengthAfter())); drawCounter(); } });
      } else {
        if (m === 'closed') btn.disabled = true;
        showWarnIn(a.box, esc(MSG[m] || 'Sorry, the new section could not be added. Your text is still here. Please try again.'));
      }
    });
  }

  // ---- the subject line -------------------------------------------------------------
  function renderSubject() {
    var sj = S.subject || { text: '', rev: 0 }, sec = $('#subject'), t = $('#sj-text');
    if (sj.text) { if (t.textContent !== sj.text) t.textContent = sj.text; t.classList.remove('is-empty'); }
    else { t.textContent = 'No subject line yet'; t.classList.add('is-empty'); }
    $('#sj-edit').hidden = !S.open;
    var m = $('#sj-meta');
    setHtml(m, sj.by ? 'Changed by <strong>' + esc(sj.by) + '</strong> · ' + esc(ago(sj.at)) : '');
    m.hidden = !sj.by;
    if (subj && sj.rev !== subj.baseRev) subjectConflict(sj);
    else if (!firstRender && subjRev !== null && sj.rev !== subjRev && Date.now() > mineUntil) { flash(sec); toast((sj.by || 'Someone') + ' changed the subject line'); }
    subjRev = sj.rev;
  }

  function startSubject() {
    if (!S || !S.open) return;
    if (subj) { try { subj.input.focus(); } catch (e) {} return; }
    confirmDiscard().then(function (ok) {
      if (!ok) return;
      closeOpenEditors();
      return ensureName().then(function (has) { if (has) openSubject(); });
    });
  }

  function openSubject() {
    if (!S || !S.open) return;
    var sj = S.subject || { text: '', rev: 0 }, sec = $('#subject');
    var box = document.createElement('div');
    box.className = 'wb-editor sj-editor';
    // a box of a few lines, so that the whole line can be read on a phone; it is still one line: Enter saves
    box.innerHTML = '<label class="sr-only" for="sj-input">Subject line</label><textarea id="sj-input" rows="2" maxlength="200" autocomplete="off" enterkeyhint="done"></textarea>' +
      '<div class="notice wk-warn" role="alert" hidden></div>' +
      '<div class="actions"><button type="button" class="btn primary sj-save">Save the subject line</button><button type="button" class="btn sj-cancel">Cancel</button></div>';
    sec.appendChild(box); sec.classList.add('is-editing');
    var input = $('textarea', box);
    input.value = sj.text;
    subj = { baseRev: sj.rev, baseText: sj.text, box: box, input: input, busy: false };
    function fit() { input.style.height = 'auto'; input.style.height = Math.max(input.scrollHeight + 4, 56) + 'px'; }
    input.addEventListener('input', fit);
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); saveSubject(); }
      else if (ev.key === 'Escape') { ev.preventDefault(); cancelSubject(); }
    });
    fit();
    try { input.focus({ preventScroll: true }); input.setSelectionRange(input.value.length, input.value.length); } catch (e) { input.focus(); }
    try { sec.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {}
  }

  function closeSubject() {
    if (!subj) return;
    var s2 = subj, sec = $('#subject'); subj = null;
    s2.box.remove();
    sec.classList.remove('is-editing');
  }
  function cancelSubject() { confirmDiscard().then(function (ok) { if (ok) { closeSubject(); try { $('#sj-edit').focus({ preventScroll: true }); } catch (e) {} } }); }

  function subjectConflict(sj) {
    var s2 = subj;
    if (!s2 || sj.rev === s2.baseRev) return;
    s2.baseRev = sj.rev; s2.baseText = sj.text;
    showWarnIn(s2.box, '<strong>' + esc(sj.by || 'Someone') + '</strong> changed the subject line while you were editing. Their line is shown below. Save again to put yours in its place.', sj.text || '(empty)');
  }

  function saveSubject() {
    var s2 = subj;
    if (!s2 || s2.busy) return;
    if (!subjDirty()) { closeSubject(); toast('No changes to save.'); return; }
    var text = squish(s2.input.value), before = s2.baseText, btn = $('.sj-save', s2.box);
    if (text.length > 200) { showWarnIn(s2.box, esc(MSG.subject)); return; }
    s2.busy = true; btn.disabled = true;
    rpc('wiki_subject', { p: { text: text, base_rev: s2.baseRev, name: name } }).then(function (r) {
      mineUntil = Date.now() + 6000;
      closeSubject();
      if (r && r.changed === false) { toast('No changes to save.'); return refresh().catch(noop); }
      var rev = r.rev;
      toast('Subject line saved. Thank you, ' + name + '.', false, { label: 'Undo', fn: function () { putSubject(before, rev); } });
      return refresh().catch(noop).then(function () { flash($('#subject')); });
    }).catch(function (err) {
      s2.busy = false; btn.disabled = false;
      var m = errCode(err);
      if (m === 'conflict') refresh().then(function () { if (subj === s2) subjectConflict(S.subject || { text: '', rev: 0 }); }).catch(function () { showWarnIn(s2.box, esc(MSG.network)); });
      else if (m === 'name') ensureName(true).then(function (has) { if (has) saveSubject(); });
      else { if (m === 'closed') btn.disabled = true; showWarnIn(s2.box, esc(MSG[m] || 'Sorry, the subject line could not be saved. Please try again.')); }
    });
  }

  // Puts an earlier subject line back (Undo, or from the history). expectRev: only if nobody changed it since.
  function putSubject(text, expectRev) {
    if (!S || !S.open) { toast('Editing is closed.', true); return; }
    var sj = S.subject || { text: '', rev: 0 };
    if (expectRev != null && sj.rev !== expectRev) { toast('The subject line has changed again since then. Use History to see the earlier lines.', true); return; }
    if (sj.text === text) { toast('That is already the subject line.'); return; }
    ensureName().then(function (has) {
      if (!has) return;
      rpc('wiki_subject', { p: { text: text, base_rev: sj.rev, name: name } }).then(function () {
        mineUntil = Date.now() + 6000;
        toast('The earlier subject line is back.');
        return refresh().catch(noop).then(function () { flash($('#subject')); });
      }).catch(function (err) {
        var m = errCode(err);
        toast(m === 'conflict' ? 'Someone changed the subject line at the same moment. Please try again.' : m === 'closed' ? 'Editing is closed.' : (MSG[m] || 'Could not change the subject line. Please try again.'), true);
        refresh().catch(noop);
      });
    });
  }

  // ---- who the letter is sent to -------------------------------------------------------
  var EMAIL_RE = /^[a-z0-9][a-z0-9._%+'-]*@([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
  function rcptOf(id) { return S ? (S.recipients || []).filter(function (r) { return r.id === id; })[0] || null : null; }
  function domainMsg() { return 'Please use an address ending in @' + ((S && S.rcpt_domain) || '') + '.'; }
  // '' when the address may be saved, else what to tell the person
  function checkEmail(v) {
    if (!v) return '';
    if (v.length > 120 || !EMAIL_RE.test(v)) return MSG.email;
    if (S && S.rcpt_domain && v.split('@')[1] !== S.rcpt_domain) return domainMsg();
    return '';
  }
  function rcptErrText(m) {
    return m === 'domain' ? domainMsg() : m === 'closed' ? 'Editing is closed.' : m === 'gone' ? 'That name has just been removed from the list.'
      : m === 'conflict' ? 'Someone changed that address at the same moment. Please look at it again.' : (MSG[m] || 'Sorry, that could not be saved. Please try again.');
  }

  function makeGroup(g) {
    var d = document.createElement('details');
    d.className = 'rg'; d.setAttribute('data-grp', g.key);
    d.innerHTML = '<summary class="rg-sum"><span class="rg-name">' + esc(g.label) + '</span><span class="rg-n"></span></summary>' +
      '<div class="rg-body"><ul class="rg-list"></ul><p class="hint rg-none" hidden>No names in this group yet.</p>' +
      '<div class="rg-foot"><button type="button" class="linklike rg-add">Add a name</button><button type="button" class="linklike rg-rm" aria-pressed="false">Remove a name</button></div>' +
      '<form class="rg-form" novalidate hidden><div class="rr-new">' +
      '<div><label class="sr-only" for="rg-who-' + g.key + '">Name or team</label><input type="text" class="rg-who" id="rg-who-' + g.key + '" maxlength="80" autocomplete="off" autocapitalize="words" placeholder="Name or team"></div>' +
      '<div><label class="sr-only" for="rg-mail-' + g.key + '">Email address (optional)</label><input type="email" class="rg-mail" id="rg-mail-' + g.key + '" maxlength="120" inputmode="email" autocapitalize="none" autocomplete="off" spellcheck="false" placeholder="Email (optional)"></div></div>' +
      '<p class="error rg-err" role="alert" hidden></p>' +
      '<div class="actions"><button type="submit" class="btn primary">Add to the list</button><button type="button" class="btn rg-cancel">Cancel</button></div></form></div>';
    return d;
  }

  function makeRow(r) {
    var li = document.createElement('li');
    li.className = 'rr'; li.setAttribute('data-id', r.id);
    li.innerHTML = '<label class="rr-pick"><input type="checkbox" class="rr-tick" id="rr-t-' + r.id + '"><span class="rr-name"></span></label>' +
      '<div class="rr-field"><input type="email" class="rr-email" id="rr-e-' + r.id + '" maxlength="120" inputmode="email" autocapitalize="none" autocomplete="off" spellcheck="false" placeholder="Add an email address" enterkeyhint="done">' +
      '<button type="button" class="rr-del">&times;</button></div>' +
      '<p class="rr-meta" hidden></p><div class="rr-msg" hidden></div>';
    return li;
  }

  function rowMsg(li, html) {
    var m = $('.rr-msg', li), input = $('.rr-email', li);
    m.innerHTML = html || ''; m.hidden = !html;
    if (html) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
  }
  function rowDirty(li) { return li._email !== undefined && $('.rr-email', li).value.trim().toLowerCase() !== li._email; }
  function rowsDirty() { return Object.keys(rrEls).some(function (id) { return rowDirty(rrEls[id]); }); }

  function rowConflict(li, r) {
    // Already on the screen for this very change: leave it alone. Leaving the box to press one of its
    // buttons asks for a save first, and drawing the message again would take the button away mid-press.
    if (li._conflict === r.rev && !$('.rr-msg', li).hidden) return;
    li._conflict = r.rev;
    rowMsg(li, '<p class="error"><strong>' + esc(r.by || 'Someone') + '</strong> ' + (r.email ? 'changed this address to ' + esc(r.email) : 'emptied this address') + ' while you were typing.</p>' +
      '<div class="actions"><button type="button" class="btn rr-mine">Save mine</button><button type="button" class="btn rr-theirs">Use theirs</button></div>');
  }

  function updateRow(li, r, isNew) {
    var input = $('.rr-email', li), box = $('.rr-tick', li);
    setHtml($('.rr-name', li), esc(r.name));
    if (li._nm !== r.name) {
      li._nm = r.name;
      box.setAttribute('aria-label', 'Send the letter to ' + r.name);
      input.setAttribute('aria-label', 'Email address of ' + r.name);
    }
    // The tick: what the server has, unless a tap of mine is still on its way, or this answer was
    // asked for before my last tap was saved (it would put the old tick back for a moment).
    var on = !!r.on;
    if (!li._tbusy && li._want === undefined && !(li._tseq !== undefined && appliedSeq <= li._tseq)) {
      if (li._on !== undefined && li._on !== on && !firstRender && Date.now() > mineUntil) { flash(li); toast((r.cby || 'Someone') + (on ? ' ticked ' : ' unticked ') + r.name); }
      li._on = on;
      if (box.checked !== on) box.checked = on;
    }
    box.disabled = !S.open;
    li.classList.toggle('is-on', box.checked);
    var changed = li._rev !== undefined && r.rev !== li._rev;
    if (li._email === undefined || !rowDirty(li)) {
      // nothing typed here: show what the server has
      if (input.value !== r.email) input.value = r.email;
      if (changed && !li._busy && !firstRender && Date.now() > mineUntil) { flash(li); toast((r.by || 'Someone') + ' changed the address of ' + r.name); }
      li._email = r.email; li._rev = r.rev;
      if (li._conflict) { li._conflict = 0; rowMsg(li, ''); }
    } else if (changed && !li._busy && li._conflict !== r.rev) {
      rowConflict(li, r);      // typed here, and someone else saved another address meanwhile
    }
    input.readOnly = !S.open;
    var del = $('.rr-del', li);
    del.setAttribute('aria-label', 'Remove ' + r.name + ' from the list');
    var meta = [];
    if (r.aby) meta.push('Added by <strong>' + esc(r.aby) + '</strong>');
    if (r.cby) meta.push((r.on ? 'Ticked by <strong>' : 'Unticked by <strong>') + esc(r.cby) + '</strong> · ' + esc(ago(r.cat)));
    if (r.by) meta.push('Address changed by <strong>' + esc(r.by) + '</strong> · ' + esc(ago(r.at)));
    var mm = $('.rr-meta', li);
    setHtml(mm, meta.join(' · ')); mm.hidden = !meta.length;
    if (isNew && !firstRender) { flash(li); if (r.aby && Date.now() > mineUntil) toast(r.aby + ' added ' + r.name + ' to the list'); }
  }

  // How many names are ticked, in each group and in all, and how many of those have no address yet.
  // Counted from the boxes on the page, so that a tap shows at once.
  function drawToCounts() {
    var list = S.recipients || [], all = 0, missing = 0;
    A.RCPT_GROUPS.forEach(function (g) {
      var d = rgEls[g.key]; if (!d) return;
      var rows = list.filter(function (r) { return r.grp === g.key; }), on = 0, none = 0;
      rows.forEach(function (r) {
        var li = rrEls[r.id];
        if (li && $('.rr-tick', li).checked) { on++; if (!$('.rr-email', li).value.trim()) none++; }
      });
      all += on; missing += none;
      setHtml($('.rg-n', d), '<span class="rg-on' + (on ? '' : ' is-none') + '">' + on + ' of ' + rows.length + '</span>' + (none ? ' · <span class="rg-miss">' + none + ' no address</span>' : ''));
      $('.rg-sum', d).setAttribute('aria-label', g.label + ': ' + on + ' of ' + plural(rows.length, 'name') + ' ticked' + (none ? ', ' + none + ' of them without an address' : ''));
    });
    // the one line that says what a tick means
    setHtml($('#to-sum'), 'Send to <strong>' + all + '</strong> of ' + list.length + (missing ? ' · <span class="rg-miss">' + missing + ' without an address</span>' : ''));
  }

  function renderTo() {
    var list = S.recipients || [], wrap = $('#to-groups'), seen = {}, to = S.to || {};
    A.RCPT_GROUPS.forEach(function (g) {
      var d = rgEls[g.key];
      if (!d) { d = rgEls[g.key] = makeGroup(g); wrap.appendChild(d); }
      var ul = $('.rg-list', d), rows = list.filter(function (r) { return r.grp === g.key; });
      rows.forEach(function (r) {
        var li = rrEls[r.id], isNew = !li;
        if (isNew) li = rrEls[r.id] = makeRow(r);
        seen[r.id] = true;
        if (li.parentNode !== ul) ul.appendChild(li);     // names are only ever added at the end of a group
        updateRow(li, r, isNew);
      });
      $('.rg-none', d).hidden = rows.length > 0;
      $('.rg-foot', d).hidden = !S.open;
      $('.rg-rm', d).hidden = !rows.length;
      if (!S.open) { $('.rg-form', d).hidden = true; d.classList.remove('is-removing'); }
      if (!rows.length && d.classList.contains('is-removing')) setRemoving(d, false);
    });
    Object.keys(rrEls).forEach(function (id) {
      if (seen[id]) return;
      var li = rrEls[id], nm = $('.rr-name', li).textContent;
      if (!firstRender && Date.now() > mineUntil) toast(nm + ' was taken off the list');
      li.remove(); delete rrEls[id];
    });
    drawToCounts();
    // the list as one item of the page, like a section: who changed it last, and its comments
    setHtml($('#to-who'), to.by ? 'Last changed by <strong>' + esc(to.by) + '</strong> · ' + esc(ago(to.at)) : 'Original list');
    var n = Number(to.notes) || 0, host = $('#to'), badge = $('.wb-note-n', host);
    badge.textContent = n ? String(n) : ''; badge.hidden = !n;
    $('#to-note').setAttribute('aria-label', (n ? plural(n, 'comment') : 'No comments yet') + ' on the list of recipients. Show or hide the comments');
    $('#to-cbtn').hidden = !S.open;
    if (host._thread && host._thread.open) syncThread(host, { notes: n });
  }

  // A tick in front of a name: the letter should go to this one. Taps on one row are sent one
  // after another, and only the last of a quick run is sent.
  function setTick(li, on) {
    var box = $('.rr-tick', li);
    function back() { box.checked = !!li._on; li.classList.toggle('is-on', box.checked); drawToCounts(); }
    if (!S || !S.open) { back(); return; }
    li._want = on;                        // from here on, an answer from the server leaves this box alone
    li.classList.toggle('is-on', on); drawToCounts();
    ensureName().then(function (has) {
      if (!has) { li._want = undefined; back(); return; }
      if (!li._tbusy) sendTick(li);
    });
  }
  function sendTick(li) {
    var id = Number(li.getAttribute('data-id')), box = $('.rr-tick', li), on = li._want, nm = li._nm || 'that name';
    function settle() { li._tbusy = false; li._want = undefined; box.checked = !!li._on; li.classList.toggle('is-on', box.checked); drawToCounts(); }
    li._want = undefined;
    if (on === undefined || on === li._on) { settle(); return; }
    li._tbusy = true;
    rpc('wiki_recipient', { p: { op: 'tick', id: id, on: on, name: name } }).then(function (r) {
      mineUntil = Date.now() + 6000;
      li._on = !!r.on; li._tseq = reqSeq;
      if (r.changed !== false) toast((r.on ? 'Ticked ' : 'Unticked ') + nm + '.', false, { label: 'Undo', fn: function () { putTick(id, !r.on); } });
      if (li._want !== undefined) { sendTick(li); return; }
      settle(); tick();
    }).catch(function (err) {
      var m = errCode(err);
      settle();
      if (m === 'name') { ensureName(true).then(function (ok) { if (ok) { box.checked = on; setTick(li, on); } }); return; }
      toast(m === 'network' ? 'Could not reach the server, so the tick was not saved. Please try again.' : rcptErrText(m), true);
      refresh().catch(noop);
    });
  }
  // The tick of a name as this page last knew it, my own taps included (the state from the server
  // can be a few seconds behind them); null when the name is not on the list.
  function tickOf(id) {
    var r = rcptOf(id), li = rrEls[id];
    return !r ? null : li && li._on !== undefined ? !!li._on : !!r.on;
  }
  // Puts a tick back, or takes it away again (Undo, or from the history).
  function putTick(id, on) {
    if (!S || !S.open) { toast('Editing is closed.', true); return; }
    var r = rcptOf(id), li = rrEls[id];
    if (!r || !li) { toast('That name is no longer on the list.', true); return; }
    if (tickOf(id) === on && !li._tbusy && li._want === undefined) { toast(r.name + (on ? ' is ticked already.' : ' is not ticked.')); return; }
    openGroupOf(r.grp);
    $('.rr-tick', li).checked = on;
    setTick(li, on);
  }

  // Saves the address typed into one row. force: put it over the address someone else saved meanwhile.
  function saveRow(li, force) {
    if (!li || li._busy || !S || !S.open) return;
    var id = Number(li.getAttribute('data-id')), input = $('.rr-email', li);
    var v = input.value.trim().toLowerCase();
    if (v === li._email && !force) { input.value = li._email; rowMsg(li, ''); li._conflict = 0; return; }
    var bad = checkEmail(v);
    if (bad) { li._conflict = 0; rowMsg(li, '<p class="error">' + esc(bad) + '</p>'); return; }
    ensureName().then(function (has) {
      if (!has) return;
      var srv = rcptOf(id);
      if (!srv) { li._conflict = 0; rowMsg(li, '<p class="error">This name has just been removed from the list.</p>'); return; }
      if (!force && srv.rev !== li._rev) { rowConflict(li, srv); return; }
      var before = srv.email;
      li._busy = true; input.setAttribute('aria-busy', 'true');
      rpc('wiki_recipient', { p: { op: 'email', id: id, base_rev: force ? srv.rev : li._rev, email: v, name: name } }).then(function (r) {
        li._busy = false; input.removeAttribute('aria-busy');
        mineUntil = Date.now() + 6000;
        if (input.value.trim().toLowerCase() === v) input.value = v;
        li._email = v; li._rev = r.rev; li._conflict = 0;
        rowMsg(li, '');
        if (r.changed === false) return;
        toast((v ? 'Address saved for ' : 'Address removed for ') + srv.name + '. Thank you, ' + name + '.', false, { label: 'Undo', fn: function () { putEmail(id, before, r.rev); } });
        tick();
      }).catch(function (err) {
        li._busy = false; input.removeAttribute('aria-busy');
        var m = errCode(err);
        if (m === 'conflict') refresh().then(function () { var now = rcptOf(id); if (now) rowConflict(li, now); }).catch(function () { rowMsg(li, '<p class="error">' + esc(MSG.network) + '</p>'); });
        else if (m === 'name') ensureName(true).then(function (ok) { if (ok) saveRow(li, force); });
        else { li._conflict = 0; rowMsg(li, '<p class="error">' + esc(rcptErrText(m)) + '</p>'); }
      });
    });
  }
  function useTheirs(li) {
    var r = rcptOf(Number(li.getAttribute('data-id')));
    if (!r) return;
    $('.rr-email', li).value = r.email; li._email = r.email; li._rev = r.rev; li._conflict = 0;
    rowMsg(li, '');
  }

  // Puts an earlier address back (Undo, or from the history).
  function putEmail(id, email, expectRev) {
    if (!S || !S.open) { toast('Editing is closed.', true); return; }
    var srv = rcptOf(id);
    if (!srv) { toast('That name is no longer on the list.', true); return; }
    if (expectRev != null && srv.rev !== expectRev) { toast('That address has changed again since then. Use History to see the earlier ones.', true); return; }
    if (srv.email === email) { toast('That is already the address.'); return; }
    ensureName().then(function (has) {
      if (!has) return;
      rpc('wiki_recipient', { p: { op: 'email', id: id, base_rev: srv.rev, email: email, name: name } }).then(function () {
        mineUntil = Date.now() + 6000;
        toast(email ? 'The earlier address of ' + srv.name + ' is back.' : 'The address of ' + srv.name + ' is empty again.');
        return refresh().catch(noop);
      }).catch(function (err) { toast(rcptErrText(errCode(err)), true); refresh().catch(noop); });
    });
  }

  function openGroupOf(grp) { var d = rgEls[grp]; if (d && !d.open) d.open = true; return d; }
  function setRemoving(d, on) {
    d.classList.toggle('is-removing', on);
    var b = $('.rg-rm', d);
    b.textContent = on ? 'Done removing' : 'Remove a name'; b.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  function showAddForm(d, on) {
    var f = $('.rg-form', d);
    f.hidden = !on; $('.rg-add', d).hidden = on;
    var err = $('.rg-err', f); err.hidden = true; err.textContent = '';
    if (on) { try { $('.rg-who', f).focus({ preventScroll: true }); } catch (e) {} try { f.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {} }
    else { f.reset(); }
  }

  function submitAddName(f) {
    var d = f.closest('.rg'), grp = d.getAttribute('data-grp'), err = $('.rg-err', f), btn = $('button[type=submit]', f);
    var who = squish($('.rg-who', f).value), mail = $('.rg-mail', f).value.trim().toLowerCase();
    function fail(msg, el) { err.textContent = msg; err.hidden = false; if (el) { try { el.focus(); } catch (e) {} } }
    err.hidden = true;
    if (!S || !S.open || btn.disabled) return;
    if (!who || who.length > 80) return fail(MSG.who, $('.rg-who', f));
    if ((S.recipients || []).some(function (r) { return r.name.toLowerCase() === who.toLowerCase(); })) return fail(MSG.exists, $('.rg-who', f));
    var bad = checkEmail(mail);
    if (bad) return fail(bad, $('.rg-mail', f));
    ensureName().then(function (has) {
      if (!has) return;
      btn.disabled = true;
      rpc('wiki_recipient', { p: { op: 'add', grp: grp, who: who, email: mail, name: name } }).then(function (r) {
        btn.disabled = false;
        mineUntil = Date.now() + 6000;
        showAddForm(d, false);
        toast('Added ' + who + '. Thank you, ' + name + '.', false, { label: 'Undo', fn: function () { removeRcpt(r.id, true); } });
        return refresh().catch(noop).then(function () { var li = rrEls[r.id]; if (li) { flash(li); try { li.scrollIntoView({ block: 'nearest' }); } catch (e) {} } });
      }).catch(function (e2) {
        btn.disabled = false;
        var m = errCode(e2);
        if (m === 'name') return ensureName(true).then(function (ok) { if (ok) submitAddName(f); });
        fail(rcptErrText(m));
      });
    });
  }

  function askRemove(id) {
    var r = rcptOf(id);
    if (!r || !S.open) return;
    openModal('Remove this name?', '<p><strong>' + esc(r.name) + '</strong> will be taken off the list of recipients' + (tickOf(id) ? ', so the letter will not go there' : '') + '.</p>' +
      '<p class="hint">It stays in the history and can be put back from there.</p>',
      [{ label: 'Remove', value: 'yes', danger: true }, { label: 'Cancel', value: 'no', primary: true }])
      .then(function (ok) { if (ok === 'yes') removeRcpt(id, false); });
  }
  // quiet: this is itself an Undo, so it does not offer another one
  function removeRcpt(id, quiet) {
    var r = rcptOf(id), wasOn = tickOf(id);
    if (!S || !S.open) { toast('Editing is closed.', true); return; }
    if (!r) { toast('That name is no longer on the list.', true); return; }
    ensureName().then(function (has) {
      if (!has) return;
      rpc('wiki_recipient', { p: { op: 'remove', id: id, name: name } }).then(function () {
        mineUntil = Date.now() + 6000;
        toast('Removed ' + r.name + ' from the list.', false, quiet ? null : { label: 'Undo', fn: function () { addRcpt(r.grp, r.name, r.email, !!wasOn); } });
        return refresh().catch(noop);
      }).catch(function (err) { toast(rcptErrText(errCode(err)), true); refresh().catch(noop); });
    });
  }
  // Puts a name back on the list (Undo of a removal, or from the history), ticked or not as it was.
  function addRcpt(grp, who, email, on) {
    if (!S || !S.open) { toast('Editing is closed.', true); return; }
    ensureName().then(function (has) {
      if (!has) return;
      rpc('wiki_recipient', { p: { op: 'add', grp: grp, who: who, email: email || '', on: on !== false, name: name } }).then(function (r) {
        mineUntil = Date.now() + 6000;
        toast(who + ' is back on the list.');
        openGroupOf(grp);
        return refresh().catch(noop).then(function () { var li = rrEls[r.id]; if (li) flash(li); });
      }).catch(function (err) { toast(rcptErrText(errCode(err)), true); refresh().catch(noop); });
    });
  }

  // ---- the length limit, at the very bottom of the page -------------------------------------
  function limitLowMsg() { return 'The letter is ' + fmt(S.chars) + ' characters long now, so the limit cannot be lower than that.'; }
  function renderLimit() {
    var card = $('#limit-card');
    if (typeof S.limit !== 'number' || typeof S.chars !== 'number') { card.hidden = true; return; }
    card.hidden = false;
    var left = S.limit - S.chars;
    setHtml($('#lm-count'), '<strong>' + esc(fmt(S.chars)) + '</strong> of <strong>' + esc(fmt(S.limit)) + '</strong> characters · ' +
      (left >= 0 ? esc(fmt(left)) + ' left' : '<span class="lm-over">' + esc(fmt(-left)) + ' over the limit</span>'));
    $('#lm-fill').style.width = Math.max(0, Math.min(100, S.limit ? S.chars / S.limit * 100 : 0)).toFixed(1) + '%';
    card.classList.toggle('is-over', left < 0);
    card.classList.toggle('is-near', left >= 0 && S.chars >= S.limit * 0.95);
    var input = $('#lm-input');
    // the box follows the server unless a number has been typed into it and not yet sent
    if (lmSynced === null || input.value === String(lmSynced)) { if (input.value !== String(S.limit)) input.value = String(S.limit); lmSynced = S.limit; }
    $('#lm-form').hidden = !S.open;
    if (!firstRender && lmSeen !== null && lmSeen !== S.limit && Date.now() > mineUntil) { flash(card); toast('The length limit is now ' + fmt(S.limit) + ' characters'); }
    lmSeen = S.limit;
  }

  function limitError(msg) {
    var err = $('#lm-err'), input = $('#lm-input');
    err.textContent = msg || ''; err.hidden = !msg;
    if (msg) { input.setAttribute('aria-invalid', 'true'); try { input.focus(); } catch (e) {} } else input.removeAttribute('aria-invalid');
  }
  function submitLimit() {
    if (!S || !S.open) return;
    var input = $('#lm-input'), btn = $('#lm-save'), raw = input.value.replace(/[\s,]/g, '');
    if (btn.disabled) return;
    limitError('');
    if (!/^[0-9]{1,7}$/.test(raw)) return limitError(MSG.limit);
    var v = Number(raw);
    if (v === S.limit) { input.value = String(S.limit); lmSynced = S.limit; toast('That is already the limit.'); return; }
    if (v > 20000) return limitError(MSG.limit_high);
    if (v < 1 || v < S.chars) return limitError(limitLowMsg());
    ensureName().then(function (has) {
      if (!has) return;
      var before = S.limit;
      btn.disabled = true;
      rpc('wiki_limit', { p: { limit: v, name: name } }).then(function (r) {
        btn.disabled = false;
        mineUntil = Date.now() + 6000;
        S.limit = r.limit; lmSynced = null; lmSeen = r.limit;
        renderLimit(); drawCounter();
        if (r.changed !== false) toast('The limit is now ' + fmt(r.limit) + ' characters. Thank you, ' + name + '.', false, { label: 'Undo', fn: function () { putLimit(before, r.limit); } });
        tick();
      }).catch(function (err) {
        btn.disabled = false;
        var m = errCode(err);
        if (m === 'name') return ensureName(true).then(function (ok) { if (ok) submitLimit(); });
        if (m === 'limit_low') return refresh().catch(noop).then(function () { limitError(limitLowMsg()); });
        limitError(m === 'closed' ? 'Editing has just closed, so the limit was not changed.' : (MSG[m] || 'Sorry, the limit could not be changed. Please try again.'));
      });
    });
  }
  // Sets an earlier limit again (Undo, or from the history).
  function putLimit(v, expect) {
    if (!S || !S.open) { toast('Editing is closed.', true); return; }
    if (expect != null && S.limit !== expect) { toast('The limit has changed again since then.', true); return; }
    if (S.limit === v) { toast('That is already the limit.'); return; }
    if (v < S.chars) { toast(limitLowMsg(), true); return; }
    ensureName().then(function (has) {
      if (!has) return;
      rpc('wiki_limit', { p: { limit: v, name: name } }).then(function (r) {
        mineUntil = Date.now() + 6000;
        S.limit = r.limit; lmSynced = null; lmSeen = r.limit;
        renderLimit(); drawCounter();
        toast('The limit is ' + fmt(r.limit) + ' characters again.');
        tick();
      }).catch(function (err) {
        var m = errCode(err);
        toast(m === 'limit_low' ? limitLowMsg() : m === 'closed' ? 'Editing is closed.' : (MSG[m] || 'Could not change the limit. Please try again.'), true);
        refresh().catch(noop);
      });
    });
  }

  // ---- moving a section up or down ---------------------------------------------
  // ▲ / ▼ (and the keyboard): one place at a time. ev is the click, when there was one.
  function step(id, dir, ev) {
    if (!S || !S.open || drag) return;
    var now = Date.now(), byPointer = !!ev && ev.detail > 0;
    // A second quick tap in the same spot means "once more", even when the page could not
    // scroll far enough and another section now lies under the finger.
    if (byPointer && lastTap && now - lastTap.t < 600 && Math.abs(ev.clientX - lastTap.x) < 30 && Math.abs(ev.clientY - lastTap.y) < 30) {
      id = lastTap.id; dir = lastTap.dir;
    }
    lastTap = byPointer ? { t: now, x: ev.clientX, y: ev.clientY, id: id, dir: dir } : null;
    ensureName().then(function (has) {
      if (!has) return;
      if (queue.length < 6) queue.push({ id: id, dir: dir, anchor: true });
      runQueue();
    });
  }

  function runQueue() {
    if (moving || drag || !queue.length) return;
    if (!S || !S.open) { queue.length = 0; return; }
    var q = queue.shift(), from = indexOfBlock(q.id);
    var to = q.to != null ? q.to : from + q.dir;
    if (from < 0 || to < 0 || to >= S.blocks.length || to === from) return runQueue();
    doMove(q.id, from, to, q);
  }

  function doMove(id, from, to, o) {
    var el = els[id], prevBlocks = S.blocks, prevOrder = S.order;
    var blocks = prevBlocks.slice(), b = blocks.splice(from, 1)[0];
    blocks.splice(to, 0, b);
    var word = to < from ? 'up' : 'down';
    moving = true; mineUntil = Date.now() + 6000;
    // Show it at once. The server has the last word: if it says no, the page goes back.
    var anchorTop = o.anchor && el ? el.getBoundingClientRect().top : null;
    S.blocks = blocks; S.order = blocks.map(function (x) { return x.id; }).join(',');
    render({ anchor: o.anchor ? el : null, anchorTop: anchorTop, noAnchor: !o.anchor, lift: el, before: o.before, reveal: o.reveal ? el : null });
    if (o.reveal && el) flash(el);

    rpc('wiki_move', { p: { block_id: id, to: to + 1, base_order: prevOrder, name: name } }).then(function () {
      moving = false; mineUntil = Date.now() + 6000;
      b.mby = name; b.mat = S.now; S.edits = (Number(S.edits) || 0) + 1;
      if (queue.length) return runQueue();
      var after = S.order;
      toast('Moved ' + word + ': now section ' + (to + 1) + ' of ' + blocks.length + '. Thank you, ' + name + '.', false, {
        label: 'Undo',
        fn: function () {
          if (!S || !S.open || S.order !== after || indexOfBlock(id) < 0) { toast('The order has changed since then. Use History to go back to an earlier order.', true); return; }
          queue.push({ id: id, to: from, anchor: false, reveal: true }); runQueue();
        }
      });
      tick();
    }).catch(function (err) {
      moving = false; queue.length = 0;
      if (S.blocks === blocks) { S.blocks = prevBlocks; S.order = prevOrder; render({ lift: el }); }
      var m = String((err && err.message) || '');
      toast(m === 'conflict' ? 'Someone else changed the order at the same moment, so your move was not made. The page now shows the latest order.'
        : m === 'gone' ? 'That section has just been removed or replaced, so it could not be moved.'
        : m === 'closed' ? 'Editing has just closed, so the section was not moved.'
        : m === 'network' ? 'Could not reach the server, so the section was not moved. Please try again.'
        : m === 'name' ? 'Please enter your name again.'
        : (MSG[m] || 'Sorry, the section could not be moved. Please try again.'), true);
      refresh().catch(function () {});
      if (m === 'name') ensureName(true);
    });
  }

  // ---- dragging with the mouse (or a pen). On touch screens the ▲▼ buttons are the way. ----
  function showDropLine(others, to, from) {
    var line = $('#drop-line'), paper = $('#paper');
    if (to === from || !others.length) { line.hidden = true; return; }
    var y = to < others.length ? others[to].getBoundingClientRect().top : others[others.length - 1].getBoundingClientRect().bottom;
    line.style.top = Math.round(y - paper.getBoundingClientRect().top - 2) + 'px';
    line.hidden = false;
  }
  function positionDrag() {
    var d = drag; if (!d) return;
    d.el.style.transform = 'translateY(' + ((d.y - d.y0) + (window.scrollY - d.s0)) + 'px)';
    // it lands where its middle is, counted against the middles of the others
    var r = d.el.getBoundingClientRect(), mid = r.top + r.height / 2, to = 0;
    d.others.forEach(function (o) { var q = o.getBoundingClientRect(); if (mid > q.top + q.height / 2) to++; });
    d.to = to;
    showDropLine(d.others, to, d.from);
  }
  function dragFrame() {
    var d = drag; if (!d) return;
    var edge = 70, h = window.innerHeight, v = 0;
    if (d.y < edge) v = -Math.ceil((edge - d.y) / 5); else if (d.y > h - edge) v = Math.ceil((d.y - (h - edge)) / 5);
    if (v) window.scrollBy(0, v);
    positionDrag();
    d.raf = requestAnimationFrame(dragFrame);
  }
  function onDragMove(ev) { if (drag && ev.pointerId === drag.pid) { drag.y = ev.clientY; ev.preventDefault(); } }
  function onDragUp(ev) { if (drag && ev.pointerId === drag.pid) endDrag(true); }
  function onDragCancel(ev) { if (drag && (!ev || ev.pointerId === drag.pid)) endDrag(false); }
  function onDragKey(ev) { if (ev.key === 'Escape' && drag) { ev.preventDefault(); ev.stopPropagation(); endDrag(false); } }

  function startDrag(ev, el, id, grip) {
    var list = domBlocks($('#blocks'));
    drag = { id: id, el: el, grip: grip, pid: ev.pointerId, y0: ev.clientY, y: ev.clientY, s0: window.scrollY,
      from: list.indexOf(el), to: list.indexOf(el), list: list, others: list.filter(function (x) { return x !== el; }), raf: 0 };
    try { grip.setPointerCapture(ev.pointerId); } catch (e) {}
    el.classList.add('wb-drag'); document.body.classList.add('is-dragging');
    grip.addEventListener('pointermove', onDragMove);
    grip.addEventListener('pointerup', onDragUp);
    grip.addEventListener('pointercancel', onDragCancel);
    grip.addEventListener('lostpointercapture', onDragCancel);
    document.addEventListener('keydown', onDragKey, true);
    window.addEventListener('blur', onDragCancel);
    drag.raf = requestAnimationFrame(dragFrame);
  }

  function endDrag(commit) {
    var d = drag; if (!d) return;
    cancelAnimationFrame(d.raf);
    if (commit) positionDrag();                       // where it is at the moment of letting go
    d.grip.removeEventListener('pointermove', onDragMove);
    d.grip.removeEventListener('pointerup', onDragUp);
    d.grip.removeEventListener('pointercancel', onDragCancel);
    d.grip.removeEventListener('lostpointercapture', onDragCancel);
    document.removeEventListener('keydown', onDragKey, true);
    window.removeEventListener('blur', onDragCancel);
    try { d.grip.releasePointerCapture(d.pid); } catch (e) {}
    var go = commit && d.to !== d.from && S && S.open;
    var before = go ? tops(d.list) : null;            // measured while it still hangs where it was dropped
    d.el.style.transform = ''; d.el.classList.remove('wb-drag'); document.body.classList.remove('is-dragging');
    $('#drop-line').hidden = true;
    drag = null;
    if (go) { queue.push({ id: d.id, to: d.to, anchor: false, before: before }); runQueue(); }
    else tick();
  }

  function onGripDown(ev) {
    var grip = ev.target && ev.target.closest ? ev.target.closest('.wb-grip') : null;
    if (!grip) return;
    // a finger scrolls the page; moving by finger is what the ▲▼ buttons are for
    if (ev.pointerType === 'touch' || ev.button !== 0 || ev.isPrimary === false) return;
    if (!S || !S.open || moving || queue.length || drag) return;
    ev.preventDefault();
    var el = grip.closest('.wb'), id = Number(el.getAttribute('data-id'));
    if (!name) { ensureName(); return; }
    startDrag(ev, el, id, grip);
  }

  // ---- comments on a section, or on the list of recipients (id 0) -----------------
  // The element that holds a thread: a section, or the "To" block.
  function threadHost(id) { return Number(id) === 0 ? $('#to') : els[id]; }
  function hostOf(node) { return node.closest('.wb') || node.closest('#to'); }
  function drawNoteForm(el) {
    var f = $('.th-form', el), id = el.getAttribute('data-id'), want = S.open ? 'open' : 'closed';
    if (f._mode === want) return;
    f._mode = want;
    f.innerHTML = S.open
      ? '<label class="sr-only" for="th-ta-' + id + '">Your comment</label>' +
        '<textarea id="th-ta-' + id + '" class="th-ta" maxlength="600" rows="2" placeholder="' + (id === '0' ? 'Write a comment on the list of recipients' : 'Write a comment on this section or its latest edit') + '"></textarea>' +
        '<div class="actions"><button type="button" class="btn primary th-post">Post comment</button><button type="button" class="btn th-close">Close</button></div>'
      : '<p class="hint">Comments are closed.</p><div class="actions"><button type="button" class="btn th-close">Close</button></div>';
  }

  function loadNotes(el) {
    var t = el._thread, id = Number(el.getAttribute('data-id'));
    if (!t || t.loading) return;
    t.loading = true;
    rpc('wiki_notes', { p_block: id }).then(function (list) {
      list = list || [];
      t.loading = false; t.loaded = true; t.n = list.length;
      $('.th-list-wrap', el).innerHTML = list.length ? '<ol class="th-list">' + list.map(function (c) {
        return '<li><p class="th-head"><strong>' + esc(c.name) + '</strong> · ' + esc(ago(c.at)) + (c.about ? (id === 0 ? ' · after the change by ' : ' · on the edit by ') + esc(c.about) : '') + '</p>' +
          '<p class="th-body">' + esc(c.body) + '</p></li>';
      }).join('') + '</ol>' : '<p class="hint">No comments yet.</p>';
    }).catch(function () {
      t.loading = false;
      if (!t.loaded) $('.th-list-wrap', el).innerHTML = '<p class="error">Could not load the comments. Please try again.</p>';
    });
  }

  // called on every refresh while the comments of a section are open
  function syncThread(el, b) {
    drawNoteForm(el);
    if (typeof b.notes === 'number' && b.notes !== el._thread.n && !el._thread.loading) loadNotes(el);
  }

  function openThread(id, focus) {
    var el = threadHost(id);
    if (!el || !S) return;
    var box = $('.wb-thread', el);
    if (!el._thread) {
      el._thread = { open: false, n: -1, loading: false, loaded: false };
      box.innerHTML = '<h3 class="th-title">Comments</h3><div class="th-list-wrap"><p class="hint">Loading…</p></div><div class="th-form"></div>';
    }
    el._thread.open = true; box.hidden = false;
    $('.wb-note', el).setAttribute('aria-expanded', 'true');
    drawNoteForm(el);
    loadNotes(el);
    if (focus) {
      var ta = $('.th-ta', el);
      if (ta) { try { ta.focus({ preventScroll: true }); } catch (e) { ta.focus(); } }
      try { box.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {}
    }
  }
  function closeThread(el) {
    if (el._thread) el._thread.open = false;
    $('.wb-thread', el).hidden = true;
    $('.wb-note', el).setAttribute('aria-expanded', 'false');
  }
  function toggleThread(id) {
    var el = threadHost(id);
    if (!el) return;
    if (el._thread && el._thread.open) closeThread(el); else openThread(id, false);
  }
  // "Add a comment" beside the editor's name: the name is asked first (once), as for editing
  function addComment(id) { ensureName().then(function (has) { if (has) openThread(id, true); }); }

  function postNote(el) {
    var id = Number(el.getAttribute('data-id')), ta = $('.th-ta', el), btn = $('.th-post', el);
    if (!ta || !btn || btn.disabled) return;
    var body = ta.value.replace(/^\s+|\s+$/g, '');
    if (!body) { toast('Please write your comment first.', true); ta.focus(); return; }
    ensureName().then(function (has) {
      if (!has) return;
      btn.disabled = true;
      return rpc('wiki_note', { p: { block_id: id, name: name, body: body } }).then(function () {
        btn.disabled = false; ta.value = '';
        if (el._thread) el._thread.n = -1;
        loadNotes(el); tick();
        toast('Comment added. Thank you, ' + name + '.');
      }).catch(function (err) {
        btn.disabled = false;
        var m = String((err && err.message) || '');
        if (m === 'name') return ensureName(true).then(function (ok) { if (ok) postNote(el); });
        toast(m === 'closed' ? 'Comments are closed.'
          : m === 'gone' ? 'This section was removed, so the comment could not be added.'
          : m === 'note' ? 'Please keep the comment under 600 characters.'
          : m === 'network' ? 'Could not reach the server. Your comment is still in the box. Please try again.'
          : (MSG[m] || 'Sorry, the comment could not be added. Please try again.'), true);
      });
    });
  }

  // ---- thank-you with confetti ----------------------------------------------
  function confetti(canvas) {
    if (reduceMotion) return;
    var ctx = canvas.getContext('2d'); if (!ctx) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1), W = canvas.clientWidth, Hh = canvas.clientHeight;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(Hh * dpr); ctx.scale(dpr, dpr);
    var colors = ['#2d5f9a', '#f2b632', '#1b7f4b', '#e4572e', '#8e6bbf', '#17a2b8'];
    var parts = [], n = Math.min(170, Math.round(W / 5) + 70), i;
    for (i = 0; i < n; i++) {
      var left = i % 2 === 0, ang = (left ? -Math.PI / 3 : -2 * Math.PI / 3) + (Math.random() - 0.5) * 1.0, sp = 7 + Math.random() * 10;
      parts.push({ x: left ? -10 : W + 10, y: Hh * 0.72, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp * 1.5, w: 6 + Math.random() * 6, h: 9 + Math.random() * 8,
        r: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.45, c: colors[i % colors.length] });
    }
    var start = performance.now(), last = start, LIFE = 3400;
    function frame(now) {
      var dt = Math.min(40, now - last) / 16.7; last = now;
      ctx.clearRect(0, 0, W, Hh);
      var alpha = Math.max(0, Math.min(1, (LIFE - (now - start)) / 700));
      parts.forEach(function (p) {
        p.vy += 0.3 * dt; p.vx *= Math.pow(0.992, dt); p.x += p.vx * dt; p.y += p.vy * dt; p.r += p.vr * dt;
        ctx.save(); ctx.globalAlpha = alpha; ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * (0.35 + 0.65 * Math.abs(Math.cos(p.r * 1.7)))); ctx.restore();
      });
      if (now - start < LIFE && canvas.isConnected) requestAnimationFrame(frame); else ctx.clearRect(0, 0, W, Hh);
    }
    requestAnimationFrame(frame);
  }

  function celebrate(blockId, text) {
    var prevFocus = document.activeElement;
    var canNote = blockId != null && !!blockById(blockId);
    var o = document.createElement('div');
    o.className = 'celebrate'; o.setAttribute('role', 'dialog'); o.setAttribute('aria-modal', 'true'); o.setAttribute('aria-labelledby', 'cel-title');
    o.innerHTML = '<canvas class="cel-canvas" aria-hidden="true"></canvas><div class="cel-card"><div class="cel-emoji" aria-hidden="true">🎉</div>' +
      '<h2 id="cel-title">Thank you, ' + esc(name) + '!</h2>' +
      '<p>' + esc(text || 'Your contribution is saved.') + ' It is already part of the letter that will be sent. Ngā mihi nui.</p>' +
      '<div class="actions"><button type="button" class="btn primary" id="cel-ok">Keep editing</button>' +
      (canNote ? '<button type="button" class="btn" id="cel-note">Add a comment on your edit</button>' : '') +
      '<a class="btn" href="index.html">Sign the letter</a></div></div>';
    document.body.appendChild(o);
    function close() {
      document.removeEventListener('keydown', onKey);
      o.remove();
      if (prevFocus && prevFocus.focus && document.contains(prevFocus)) { try { prevFocus.focus({ preventScroll: true }); } catch (e) {} }
    }
    function onKey(ev) {
      if (ev.key === 'Escape') { close(); return; }
      if (ev.key !== 'Tab') return;
      var f = o.querySelectorAll('button, a[href]'), first = f[0], last = f[f.length - 1];
      if (!o.contains(document.activeElement)) { ev.preventDefault(); first.focus(); }
      else if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', onKey);
    o.addEventListener('click', function (ev) { if (ev.target === o || ev.target.classList.contains('cel-canvas')) close(); });
    $('#cel-ok', o).addEventListener('click', close);
    if (canNote) $('#cel-note', o).addEventListener('click', function () { close(); openThread(blockId, true); });
    $('#cel-ok', o).focus();
    confetti($('.cel-canvas', o));
  }

  // ---- history ----------------------------------------------------------------
  // Word-by-word comparison of two texts → [[-1|0|1, text], …]; null when the texts are too long.
  function diffWords(a, b) {
    var x = String(a || '').split(/(\s+)/), y = String(b || '').split(/(\s+)/), n = x.length, m = y.length;
    if (n * m > 2500000) return null;
    var w = m + 1, t = new Uint32Array((n + 1) * w), i, j;
    for (i = n - 1; i >= 0; i--) for (j = m - 1; j >= 0; j--) {
      t[i * w + j] = x[i] === y[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
    }
    var out = [];
    function push(k, s) { var l = out[out.length - 1]; if (l && l[0] === k) l[1] += s; else out.push([k, s]); }
    i = 0; j = 0;
    while (i < n && j < m) {
      if (x[i] === y[j]) { push(0, x[i]); i++; j++; }
      else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) { push(-1, x[i]); i++; }
      else { push(1, y[j]); j++; }
    }
    while (i < n) push(-1, x[i++]);
    while (j < m) push(1, y[j++]);
    return out;
  }
  function diffHtml(a, b) {
    var d = diffWords(a, b);
    if (!d) return '<p class="hint">Before</p><pre class="wk-theirs">' + esc(a) + '</pre><p class="hint">After</p><pre class="wk-theirs">' + esc(b) + '</pre>';
    return '<div class="diff">' + d.map(function (p) {
      return p[0] === 0 ? esc(p[1]) : p[0] < 0 ? '<del>' + esc(p[1]) + '</del>' : '<ins>' + esc(p[1]) + '</ins>';
    }).join('') + '</div>';
  }

  function histTitle(h) {
    if (h.kind === 'initial') return '<strong>Original text</strong>';
    var who = '<strong>' + esc(h.name || 'Someone') + '</strong>';
    if (h.kind === 'restore') return who + ' restored the version of ' + esc(String(h.label || '').replace(/^Restored the version of /, ''));
    if (h.kind === 'organiser') return who + ' changed the letter on the organiser page';
    if (h.kind === 'move') return who + ' moved “' + esc(labelOf(h.label)) + '” ' + (Number(h.to) < Number(h.from) ? 'up' : 'down');
    if (h.kind === 'add') return who + ' added a section: “' + esc(labelOf(h.label)) + '”';
    if (h.kind === 'subject') return who + ' changed the subject line';
    if (h.kind === 'limit') return who + ' changed the length limit to ' + esc(fmt(h['new']));
    if (h.kind === 'rcpt_add') return who + ' added ' + esc(h.label) + ' to the list of recipients';
    if (h.kind === 'rcpt_remove') return who + ' took ' + esc(h.label) + ' off the list of recipients';
    if (h.kind === 'rcpt_email') return who + (h['new'] ? (h.old ? ' changed' : ' added') : ' removed') + ' the address of ' + esc(h.label);
    if (h.kind === 'rcpt_pick') return who + (h.on ? ' ticked ' : ' unticked ') + esc(h.label);
    return who + ' edited “' + esc(labelOf(h.label)) + '”';
  }
  // Changes that are not about the words or the order of the letter.
  function isSide(kind) { return kind === 'subject' || kind === 'limit' || kind === 'rcpt_add' || kind === 'rcpt_email' || kind === 'rcpt_remove'; }
  function isRcpt(kind) { return String(kind).indexOf('rcpt_') === 0; }

  // The lines of the history list. Ticks that one person put in or took away one after another
  // (within ten minutes of each other) are one line, so they do not bury the changes to the words.
  function histRows(list) {
    var rows = [];
    list.forEach(function (h) {
      var last = rows[rows.length - 1];
      if (h.kind !== 'rcpt_pick') { rows.push({ h: h }); return; }
      if (last && last.picks && last.name === (h.name || '') && last.picks.length < 60 && Math.abs(last.picks[last.picks.length - 1].at - h.at) <= 600) last.picks.push(h);
      else rows.push({ name: h.name || '', picks: [h] });
    });
    return rows;
  }
  function picksTitle(row) {
    var p = row.picks;
    if (p.length === 1) return histTitle(p[0]);
    var on = p.filter(function (x) { return x.on; }).length, off = p.length - on;
    return '<strong>' + esc(row.name || 'Someone') + '</strong>' + (on ? ' ticked ' + plural(on, 'name') : '') + (on && off ? ' and' : '') + (off ? ' unticked ' + plural(off, 'name') : '');
  }
  // Each tick of one line, with a button that undoes just that one while it still stands.
  function picksDetail(row) {
    var open = !!(S && S.open);
    return '<ul class="hi-picks">' + row.picks.map(function (p) {
      var rid = Number(p.rcpt_id), now = tickOf(rid), act = '';
      if (now === null) act = '<span class="hint hi-cur">No longer on the list.</span>';
      else if (now !== !!p.on) act = '<span class="hint hi-cur">' + (now ? 'It is ticked now.' : 'It is not ticked now.') + '</span>';
      else if (open) act = '<button type="button" class="btn" data-hpick="' + rid + ':' + (p.on ? 0 : 1) + '">' + (p.on ? 'Untick it again' : 'Tick it again') + '</button>';
      return '<li><span class="hp-what">' + (p.on ? 'Ticked ' : 'Unticked ') + '<strong>' + esc(p.label) + '</strong> <span class="hint">· ' + esc(A.groupLabel(p.grp)) + '</span></span>' + act + '</li>';
    }).join('') + '</ul>';
  }
  function mailHtml(v) { return v ? '<span class="hi-mail">' + esc(v) + '</span>' : '<em>no address</em>'; }

  function openHistory(blockId) {
    openModal('History', '<p class="hint">Loading…</p>');
    rpc('wiki_history', {}).then(function (list) {
      H = { list: list || [], block: blockId || null, details: {} };
      drawHistory();
    }).catch(function () { setDlg('<p class="error">Could not load the history. Please try again.</p>'); });
  }

  // H.block: null = everything, 'to' = the list of recipients, a number = one section
  function drawHistory() {
    if (!H) return;
    var toOnly = H.block === 'to', all = '<button type="button" class="linklike" data-hall>Show the history of the whole letter</button>';
    var list = toOnly ? H.list.filter(function (h) { return isRcpt(h.kind); })
      : H.block ? H.list.filter(function (h) { return (h.kind === 'edit' || h.kind === 'move' || h.kind === 'add') && h.block_id === H.block; }) : H.list;
    var intro = toOnly ? '<p class="hint">Ticks, names and addresses, newest first. ' + all + '</p>'
      : H.block ? '<p class="hint">Edits and moves of this section, newest first. ' + all + '</p>'
      : '<p class="hint">Every change, newest first: the words, the order, the subject line, the list of recipients and the length limit. Open one to see what changed or to put it back.</p>';
    H.rows = histRows(list);
    var body = list.length ? '<ol class="hist-list">' + H.rows.map(function (row, i) {
      var h = row.h || row.picks[0];
      return '<li class="hi" ' + (row.picks ? 'data-hrow="' + i + '"' : 'data-hid="' + h.id + '"') + '><button type="button" class="hi-head" aria-expanded="false"><span class="hi-who">' + (row.picks ? picksTitle(row) : histTitle(h)) + '</span><span class="hi-when">' + esc(h.when) + '</span></button><div class="hi-detail" hidden></div></li>';
    }).join('') + '</ol>' : (toOnly ? '<p>No one has changed the list yet.</p>' : '<p>No one has edited or moved this section yet.</p>');
    setDlg(intro + body, toOnly ? 'History of the list of recipients' : H.block ? 'History of this section' : 'History of the letter');
  }

  function toggleHist(li) {
    var head = $('.hi-head', li), det = $('.hi-detail', li), id = Number(li.getAttribute('data-hid'));
    var open = det.hidden;
    det.hidden = !open; head.setAttribute('aria-expanded', open ? 'true' : 'false');
    // ticks need nothing from the server; drawn afresh each time, as the list may have changed
    if (open && li.hasAttribute('data-hrow')) { det.innerHTML = picksDetail(H.rows[Number(li.getAttribute('data-hrow'))]); return; }
    if (!open || det._loaded) return;
    det.innerHTML = '<p class="hint">Loading…</p>';
    rpc('wiki_edit', { p_id: id }).then(function (d) {
      H.details[id] = d; det._loaded = true;
      var html;
      if (d.kind === 'initial') html = '<p class="hint">The letter as it was when shared editing opened.</p>';
      else if (d.kind === 'move') {
        var parts = A.splitChunks(d.letter_after || '');
        html = '<p class="hint">Moved from place ' + esc(d.from) + ' to place ' + esc(d.to) + '. The order after this move:</p><ol class="ord-list">' +
          parts.map(function (t, i) { return '<li' + (i + 1 === Number(d.to) ? ' class="is-moved"' : '') + '>' + esc(labelOf(t)) + '</li>'; }).join('') + '</ol>';
      } else if (d.kind === 'add') {
        html = '<p class="hint">Added as section ' + esc(d.to) + ':</p><div class="diff"><ins>' + esc(d.new_body || '') + '</ins></div>';
      } else if (isSide(d.kind)) {
        det.innerHTML = sideDetail(d, id);
        return;
      } else html = diffHtml(d.old_body || '', d.new_body || '');
      var back = '';
      if (d.kind === 'move' && S && S.open) {
        var i = indexOfBlock(Number(d.block_id));
        if (i >= 0 && i !== Number(d.from) - 1 && Number(d.from) <= S.blocks.length) back = '<button type="button" class="btn" data-moveback="' + id + '">Move it back to place ' + esc(d.from) + '</button>';
      }
      html += '<div class="actions"><button type="button" class="btn" data-view="' + id + '">Read the letter as it was then</button>' + back +
        (d.is_current ? '<span class="hint hi-cur">This is the current letter.</span>' : (S && S.open ? '<button type="button" class="btn" data-restore="' + id + '">Restore this version</button>' : '')) + '</div>';
      det.innerHTML = html;
    }).catch(function () { det.innerHTML = '<p class="error">Could not load this change. Please try again.</p>'; det._loaded = false; });
  }

  // What one change to the subject line, the limit or the list of recipients did, and a button to undo just that.
  function sideDetail(d, id) {
    var open = !!(S && S.open), html = '', back = '', o = d.old_body || '', n = d.new_body || '', r;
    if (d.kind === 'subject') {
      html = '<dl class="hi-ba"><dt>Before</dt><dd>' + esc(o) + '</dd><dt>After</dt><dd>' + esc(n) + '</dd></dl>';
      if (open && S.subject && S.subject.text !== o) back = '<button type="button" class="btn" data-hput="' + id + '">Put the earlier line back</button>';
      else if (open) back = '<span class="hint hi-cur">The earlier line is the subject line now.</span>';
    } else if (d.kind === 'limit') {
      html = '<p>From <strong>' + esc(fmt(o)) + '</strong> to <strong>' + esc(fmt(n)) + '</strong> characters.</p>';
      if (open && S.limit !== Number(o)) back = '<button type="button" class="btn" data-hput="' + id + '">Set the limit to ' + esc(fmt(o)) + ' again</button>';
      else if (open) back = '<span class="hint hi-cur">That is the limit now.</span>';
    } else if (d.kind === 'rcpt_email') {
      html = '<p><strong>' + esc(d.label) + '</strong> · ' + esc(A.groupLabel(d.grp)) + '</p><p>' + mailHtml(o) + ' → ' + mailHtml(n) + '</p>';
      r = rcptOf(Number(d.rcpt_id));
      if (!r) back = '<span class="hint hi-cur">This name is no longer on the list.</span>';
      else if (open && r.email !== o) back = '<button type="button" class="btn" data-hput="' + id + '">' + (o ? 'Put the earlier address back' : 'Take the address out again') + '</button>';
      else if (open) back = '<span class="hint hi-cur">That is the address now.</span>';
    } else if (d.kind === 'rcpt_add') {
      html = '<p><strong>' + esc(d.label) + '</strong> was added to “' + esc(A.groupLabel(d.grp)) + '” with ' + mailHtml(n) + (d.on === false ? ', without a tick' : ', ticked') + '.</p>';
      r = rcptOf(Number(d.rcpt_id));
      if (open && r) back = '<button type="button" class="btn" data-hput="' + id + '">Take this name off the list again</button>';
      else if (!r) back = '<span class="hint hi-cur">This name is no longer on the list.</span>';
    } else {
      html = '<p><strong>' + esc(d.label) + '</strong> was taken off “' + esc(A.groupLabel(d.grp)) + '”. The address was ' + mailHtml(o) + (d.on ? ', and the name was ticked' : '') + '.</p>';
      var there = (S.recipients || []).some(function (x) { return x.name.toLowerCase() === String(d.label || '').toLowerCase(); });
      if (there) back = '<span class="hint hi-cur">This name is on the list again.</span>';
      else if (open) back = '<button type="button" class="btn" data-hput="' + id + '">Put this name back on the list</button>';
    }
    return html + (back ? '<div class="actions">' + back + '</div>' : '');
  }

  // The button of sideDetail: undo that one change, with the usual functions.
  function historyPut(id) {
    var d = H && H.details[id]; if (!d || !S || !S.open) return;
    var o = d.old_body || '';
    A.closeModal();
    if (d.kind === 'subject') putSubject(o, null);
    else if (d.kind === 'limit') putLimit(Number(o), null);
    else if (d.kind === 'rcpt_email') { openGroupOf(d.grp); putEmail(Number(d.rcpt_id), o, null); }
    else if (d.kind === 'rcpt_add') { openGroupOf(d.grp); askRemove(Number(d.rcpt_id)); }
    else if (d.kind === 'rcpt_remove') addRcpt(d.grp, d.label, o, !!d.on);
  }

  function viewVersion(id) {
    var d = H && H.details[id]; if (!d) return;
    setDlg('<p><button type="button" class="linklike" data-hback>← Back to the history</button></p><div class="letter">' +
      A.renderLetter(d.letter_after || '') + '</div>', 'The letter at ' + d.when);
  }

  function moveBack(id) {
    var d = H && H.details[id]; if (!d || d.kind !== 'move' || !S || !S.open) return;
    var bid = Number(d.block_id);
    A.closeModal();
    ensureName().then(function (has) {
      if (!has) return;
      var i = indexOfBlock(bid), to = Math.min(S.blocks.length, Number(d.from)) - 1;
      if (i < 0) { toast('That section no longer exists, so it could not be moved back.', true); return; }
      if (i === to) { toast('That section is already in that place.'); return; }
      queue.push({ id: bid, to: to, anchor: false, reveal: true }); runQueue();
    });
  }

  function restore(id) {
    var d = H && H.details[id]; if (!d) return;
    openModal('Restore this version?',
      '<p>The whole letter, its words and the order of its sections, goes back to how it was at <strong>' + esc(d.when) + '</strong>' + (d.name ? ', after the change by <strong>' + esc(d.name) + '</strong>' : '') + '.</p>' +
      '<p class="hint">Nothing is lost. Changes made since then stay in the history and can be brought back the same way.</p>',
      [{ label: 'Restore', value: 'yes', primary: true }, { label: 'Cancel', value: 'no' }]
    ).then(function (ok) {
      if (ok !== 'yes') return;
      return ensureName().then(function (has) {
        if (!has) return;
        return rpc('wiki_restore', { p: { edit_id: id, name: name } }).then(function (r) {
          mineUntil = Date.now() + 6000;
          toast(r && r.changed === false ? 'That is already the current letter.' : 'Restored. Thank you, ' + name + '.');
          return refresh();
        });
      });
    }).catch(function (err) {
      var m = String((err && err.message) || '');
      toast(m === 'closed' ? 'Editing is closed.'
        : m === 'too_long' ? 'That version is longer than the limit of ' + fmt(S.limit) + ' characters. Raise the limit at the bottom of this page first.'
        : (MSG[m] || 'Could not restore that version. Please try again.'), true);
    });
  }

  // ---- wiring ---------------------------------------------------------------------
  document.addEventListener('click', function (ev) {
    var t = ev.target, b;
    if (!t || !t.closest) return;
    if ((b = t.closest('.wb-edit'))) startEdit(Number(b.closest('.wb').getAttribute('data-id')));
    else if ((b = t.closest('.wb-up'))) step(Number(b.closest('.wb').getAttribute('data-id')), -1, ev);
    else if ((b = t.closest('.wb-down'))) step(Number(b.closest('.wb').getAttribute('data-id')), 1, ev);
    else if ((b = t.closest('.wb-hist'))) openHistory(Number(hostOf(b).getAttribute('data-id')) || 'to');
    else if ((b = t.closest('.wb-note'))) toggleThread(Number(hostOf(b).getAttribute('data-id')));
    else if ((b = t.closest('.wb-cbtn'))) addComment(Number(hostOf(b).getAttribute('data-id')));
    else if ((b = t.closest('.th-post'))) postNote(hostOf(b));
    else if ((b = t.closest('.th-close'))) closeThread(hostOf(b));
    else if (t.closest('.wk-save')) save();
    else if (t.closest('.wk-cancel')) cancelEdit();
    else if ((b = t.closest('.wb-addbtn'))) { var sec = b.closest('.wb'); startAdd(sec ? Number(sec.getAttribute('data-id')) : 0); }
    else if (t.closest('.wk-addsave')) saveAdd();
    else if (t.closest('.wk-addcancel')) cancelAdd();
    else if (t.closest('#sj-edit')) startSubject();
    else if (t.closest('.sj-save')) saveSubject();
    else if (t.closest('.sj-cancel')) cancelSubject();
    else if ((b = t.closest('.rg-add'))) showAddForm(b.closest('.rg'), true);
    else if ((b = t.closest('.rg-cancel'))) showAddForm(b.closest('.rg'), false);
    else if ((b = t.closest('.rg-rm'))) { var g = b.closest('.rg'); setRemoving(g, !g.classList.contains('is-removing')); }
    else if ((b = t.closest('.rr-del'))) askRemove(Number(b.closest('.rr').getAttribute('data-id')));
    else if ((b = t.closest('.rr-mine'))) saveRow(b.closest('.rr'), true);
    else if ((b = t.closest('.rr-theirs'))) useTheirs(b.closest('.rr'));
    else if ((b = t.closest('[data-hput]'))) historyPut(Number(b.getAttribute('data-hput')));
    else if ((b = t.closest('[data-hpick]'))) { var hp = b.getAttribute('data-hpick').split(':'); A.closeModal(); putTick(Number(hp[0]), hp[1] === '1'); }
    else if ((b = t.closest('.hi-head'))) toggleHist(b.closest('.hi'));
    else if ((b = t.closest('[data-view]'))) viewVersion(Number(b.getAttribute('data-view')));
    else if ((b = t.closest('[data-moveback]'))) moveBack(Number(b.getAttribute('data-moveback')));
    else if ((b = t.closest('[data-restore]'))) restore(Number(b.getAttribute('data-restore')));
    else if (t.closest('[data-hback]')) drawHistory();
    else if (t.closest('[data-hall]')) { if (H) { H.block = null; drawHistory(); } }
  });
  document.addEventListener('pointerdown', onGripDown);
  $('#open-history').addEventListener('click', function () { openHistory(null); });
  document.addEventListener('keydown', function (ev) {
    var t = ev.target;
    if (!t || !t.classList) return;
    if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey) && t.classList.contains('th-ta')) { ev.preventDefault(); postNote(hostOf(t)); }
    else if (t.classList.contains('rr-email')) {
      var li = t.closest('.rr');
      if (ev.key === 'Enter') { ev.preventDefault(); saveRow(li); }
      else if (ev.key === 'Escape' && rowDirty(li)) { ev.preventDefault(); t.value = li._email; li._conflict = 0; rowMsg(li, ''); }
    }
  });
  // an address is saved when its box is left (or Enter is pressed), like a cell of a spreadsheet
  document.addEventListener('change', function (ev) {
    var t = ev.target;
    if (!t || !t.classList) return;
    if (t.classList.contains('rr-email')) saveRow(t.closest('.rr'));
    else if (t.classList.contains('rr-tick')) setTick(t.closest('.rr'), t.checked);
  });
  document.addEventListener('input', function (ev) {
    var t = ev.target;
    if (!t || !t.classList) return;
    if (t.classList.contains('rr-email')) { var li = t.closest('.rr'); if (!li._conflict) rowMsg(li, ''); }
    else if (t.id === 'lm-input') limitError('');
  });
  document.addEventListener('submit', function (ev) {
    var f = ev.target;
    if (!f || !f.classList) return;
    if (f.classList.contains('rg-form')) { ev.preventDefault(); submitAddName(f); }
    else if (f.id === 'lm-form') { ev.preventDefault(); submitLimit(); }
  });
  $('#me-change').addEventListener('click', function () { ensureName(true); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) tick(); });
  window.addEventListener('beforeunload', function (ev) { if (anyDirty() || rowsDirty()) { ev.preventDefault(); ev.returnValue = ''; } });

  $('#to-note').insertAdjacentHTML('afterbegin', BUBBLE);
  if (!C.SUPABASE_URL || !C.SUPABASE_ANON_KEY) { $('#setup-note').hidden = false; return; }
  renderMe();
  tick();
  setInterval(tick, POLL_MS);
})();
