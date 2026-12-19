/* Shared helpers: config, escaping, text rendering, API calls, modal, privacy notice. */
(function () {
  'use strict';

  var C = Object.assign({ SUPABASE_URL: '', SUPABASE_ANON_KEY: '', ORGANISER_NAME: '', ORGANISER_EMAIL: '', DELETE_BY: '' }, window.APP_CONFIG || {});
  // Every database function of this site starts with this, so the site can share a
  // Supabase project with another site without touching anything of that site.
  var FN_PREFIX = 'ofl_';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }

  // Plain text → HTML, used for the introduction. Only blank lines, "1." numbered lines
  // and "- " bullets are formatting. Everything else, including HTML, is shown as typed.
  function renderBlocks(text) {
    var lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    var out = [], para = [], list = null;
    function flushPara() { if (para.length) { out.push({ type: 'p', lines: para }); para = []; } }
    function flushList() { if (list) { out.push(list); list = null; } }
    lines.forEach(function (raw) {
      var line = raw.replace(/\s+$/, '');
      var ol = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
      var ul = /^\s*[-•]\s+(.*)$/.exec(line);
      if (ol) {
        flushPara();
        if (!list || list.type !== 'ol') { flushList(); list = { type: 'ol', start: parseInt(ol[1], 10), items: [] }; }
        list.items.push(ol[2]);
      } else if (ul) {
        flushPara();
        if (!list || list.type !== 'ul') { flushList(); list = { type: 'ul', items: [] }; }
        list.items.push(ul[1]);
      } else if (!line.trim()) {
        flushPara(); flushList();
      } else {
        flushList(); para.push(line);
      }
    });
    flushPara(); flushList();
    return out.map(function (b) {
      if (b.type === 'p') return '<p>' + b.lines.map(esc).join('<br>') + '</p>';
      var start = b.type === 'ol' && b.start && b.start !== 1 ? ' start="' + b.start + '"' : '';
      return '<' + b.type + start + '>' + b.items.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</' + b.type + '>';
    }).join('');
  }

  // ---- the letter ------------------------------------------------------------
  // A blank line separates the sections. Inside a section every line is a paragraph.
  // *one star* on each side is italics, **two stars** are bold. Nothing else is formatting:
  // every other character, HTML included, is shown exactly as it was typed.

  // Where the emphasis that opens just before `from` closes (the index of its closing
  // stars), or -1. len 1 = *italics*, len 2 = **bold**. The stars must touch the text.
  function closer(s, from, len) {
    var n = s.length;
    if (from >= n || /\s/.test(s.charAt(from))) return -1;
    var j = from + 1;
    while (j < n) {
      if (s.charAt(j) !== '*') { j++; continue; }
      var run = 1;
      while (s.charAt(j + run) === '*') run++;
      var touches = !/\s/.test(s.charAt(j - 1));
      if (len === 2) {
        if (run >= 2 && touches) return j + run - 2;     // of three stars, the last two close the bold
        j += run;
      } else if (run === 1) {
        if (touches) return j;
        j++;
      } else {
        var k = closer(s, j + 2, 2);                     // bold inside the italics: step over it
        if (k >= 0) j = k + 2;
        else if (touches) return j;
        else j += run;
      }
    }
    return -1;
  }

  function inline(s) {
    var out = '', buf = '', i = 0, n = s.length, close;
    function flush() { if (buf) { out += esc(buf); buf = ''; } }
    while (i < n) {
      var c = s.charAt(i);
      if (c === '*') {
        if (s.charAt(i + 1) === '*') {
          close = closer(s, i + 2, 2);
          if (close >= 0) { flush(); out += '<strong>' + inline(s.slice(i + 2, close)) + '</strong>'; i = close + 2; continue; }
        } else {
          close = closer(s, i + 1, 1);
          if (close >= 0) { flush(); out += '<em>' + inline(s.slice(i + 1, close)) + '</em>'; i = close + 1; continue; }
        }
      }
      buf += c; i++;
    }
    flush();
    return out;
  }

  function renderLine(s) {
    s = String(s == null ? '' : s);
    // a line that is mostly stars is not emphasis: show it as typed
    if ((s.match(/\*/g) || []).length > 200) return esc(s);
    return inline(s);
  }

  // Text → sections, exactly as the database cuts them (ofl_private.split_blocks).
  function splitChunks(text) {
    return String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n')
      .map(function (l) { return l.replace(/[ \t]+$/, ''); }).join('\n')
      .split(/\n[ \t]*\n/)
      .map(function (b) { return b.replace(/^[ \t\n]+|[ \t\n]+$/g, ''); })
      .filter(Boolean);
  }
  // One section → its paragraphs.
  function renderChunk(body) {
    return String(body == null ? '' : body).split('\n').filter(function (l) { return l.trim(); })
      .map(function (l) { return '<p>' + renderLine(l) + '</p>'; }).join('');
  }
  // The whole letter, sections in the order they are stored.
  function renderLetter(text) {
    return splitChunks(text).map(function (c) { return '<div class="chunk">' + renderChunk(c) + '</div>'; }).join('');
  }

  // ---- length, recipients ---------------------------------------------------------
  // The length of the letter as the database counts it (ofl_private.letter_chars):
  // every character and space, but not the line breaks and not the * marks.
  function letterChars(text) {
    return Array.from(String(text == null ? '' : text).replace(/[\n\r*]/g, '')).length;
  }
  function num(n) { return Number(n || 0).toLocaleString('en-NZ'); }

  // The groups of the list of recipients, in the order they are shown (must match setup.sql).
  var RCPT_GROUPS = [
    { key: 'named',     label: 'Addressed by name' },
    { key: 'primary',   label: 'Primary cohort lecturers' },
    { key: 'secondary', label: 'Secondary cohort lecturers' },
    { key: 'both',      label: 'Lecturers of both cohorts' },
    { key: 'teams',     label: 'Teams and offices' }
  ];
  function groupLabel(key) {
    for (var i = 0; i < RCPT_GROUPS.length; i++) if (RCPT_GROUPS[i].key === key) return RCPT_GROUPS[i].label;
    return 'Other';
  }
  // recipients → [{ key, label, list }], in the order of the groups, without the empty ones
  function groupRecipients(list) {
    list = Array.isArray(list) ? list : [];
    return RCPT_GROUPS.map(function (g) {
      return { key: g.key, label: g.label, list: list.filter(function (r) { return r && r.grp === g.key; }) };
    }).filter(function (g) { return g.list.length; });
  }
  function recipientsSummary(list) {
    var n = Array.isArray(list) ? list.length : 0;
    return n === 1 ? '1 person or team' : n + ' people and teams';
  }
  // Who the letter goes to, to read: one block per group, names only.
  function recipientsHtml(list) {
    return groupRecipients(list).map(function (g) {
      return '<div class="to-g"><span class="to-gl">' + esc(g.label) + '</span><span class="to-gn">' +
        g.list.map(function (r) { return '<span>' + esc(r.name) + '</span>'; }).join(' · ') + '</span></div>';
    }).join('');
  }

  // The lines directly under the last section of the letter: who has signed.
  // Names reach this website only if the organiser switched that on and the person chose it;
  // otherwise only the number is known here.
  function signedByHtml(count, names) {
    count = Number(count) || 0;
    names = Array.isArray(names) ? names : [];
    if (!count) {
      return '<p class="sb-main">No signatures yet.</p>' +
        '<p class="sb-hint">Names and signatures follow here in the letter that is sent.</p>';
    }
    if (!names.length) {
      return '<p class="sb-main">Signed by <strong>' + plural(count, 'student') + '</strong> so far.</p>' +
        '<p class="sb-hint">Their names and signatures follow here in the letter that is sent.</p>';
    }
    var more = count - names.length;
    return '<p class="sb-names">' + names.map(function (x) { return '<span>' + esc(x) + '</span>'; }).join(' · ') +
      (more > 0 ? ' · <span class="sb-more">and ' + more + ' more</span>' : '') + '</p>' +
      '<p class="sb-hint">' + plural(count, 'student') + (count === 1 ? ' has' : ' have') + ' signed. A name is shown here only if that person chose it. ' +
      'Every name and signature is in the letter that is sent.</p>';
  }

  function ApiError(message, status, body) { this.name = 'ApiError'; this.message = message; this.status = status; this.body = body; }
  ApiError.prototype = Object.create(Error.prototype);

  function rpc(fn, params) {
    if (!C.SUPABASE_URL || !C.SUPABASE_ANON_KEY) return Promise.reject(new ApiError('not_configured', 0, null));
    var url = C.SUPABASE_URL.replace(/\/+$/, '') + '/rest/v1/rpc/' + FN_PREFIX + fn;
    return fetch(url, {
      method: 'POST',
      headers: {
        apikey: C.SUPABASE_ANON_KEY,
        Authorization: 'Bearer ' + C.SUPABASE_ANON_KEY,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify(params || {})
    }).catch(function () { throw new ApiError('network', 0, null); })
      .then(function (res) {
        return res.text().then(function (text) {
          var data = null;
          try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
          if (!res.ok) throw new ApiError((data && (data.message || data.error)) || ('http_' + res.status), res.status, data);
          return data;
        });
      });
  }
  // True when the database has not been set up for this site yet (its functions are missing).
  function notReady(e) {
    return !!e && (e.status === 404 || /find the function|does not exist|schema cache/i.test(String(e.message)));
  }

  // ---- modal ---------------------------------------------------------
  var lastFocus = null;
  function ensureDialog() {
    var d = document.getElementById('app-dialog');
    if (d) return d;
    d = document.createElement('dialog');
    d.id = 'app-dialog';
    d.className = 'dlg' + (typeof d.showModal === 'function' ? '' : ' no-native');
    d.setAttribute('aria-labelledby', 'app-dialog-title');
    d.innerHTML = '<div class="dlg-panel"><div class="dlg-head"><h2 class="dlg-title" id="app-dialog-title"></h2>' +
      '<button type="button" class="dlg-close" aria-label="Close">&times;</button></div>' +
      '<div class="dlg-body"></div><div class="dlg-actions" hidden></div></div>';
    document.body.appendChild(d);
    d.querySelector('.dlg-close').addEventListener('click', function () { closeModal(); });
    d.addEventListener('click', function (e) { if (e.target === d) closeModal(); });
    d.addEventListener('close', function () {
      // The close event arrives asynchronously; if a newer modal is already showing, this one is stale.
      if (d.open) return;
      document.body.classList.remove('modal-open');
      if (lastFocus && lastFocus.focus) { try { lastFocus.focus({ preventScroll: true }); } catch (e) {} }
      if (d._resolve) { var r = d._resolve; d._resolve = null; r(null); }
    });
    return d;
  }
  function doClose(d) {
    if (typeof d.close === 'function' && d.open) d.close();
    else { d.removeAttribute('open'); d.dispatchEvent(new Event('close')); }
  }
  // openModal(title, html[, actions]) → Promise resolving with the clicked action's value, or null.
  function openModal(title, html, actions) {
    var d = ensureDialog();
    if (d.open) { d._resolve = null; doClose(d); }
    lastFocus = document.activeElement;
    d.querySelector('.dlg-title').textContent = title;
    d.querySelector('.dlg-body').innerHTML = html;
    var act = d.querySelector('.dlg-actions');
    act.innerHTML = '';
    act.hidden = !(actions && actions.length);
    return new Promise(function (resolve) {
      d._resolve = resolve;
      (actions || []).forEach(function (a) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn' + (a.primary ? ' primary' : '') + (a.danger ? ' danger' : '');
        b.textContent = a.label;
        b.addEventListener('click', function () { var r = d._resolve; d._resolve = null; doClose(d); if (r) r(a.value); });
        act.appendChild(b);
      });
      document.body.classList.add('modal-open');
      if (typeof d.showModal === 'function') { if (!d.open) d.showModal(); } else { d.setAttribute('open', ''); }
      d.querySelector('.dlg-panel').scrollTop = 0;
      var first = d.querySelector('.dlg-close');
      if (first) first.focus();
    });
  }
  function closeModal() { var d = document.getElementById('app-dialog'); if (d) doClose(d); }

  // ---- form fields (must match setup.sql) ------------------------------
  var FIELDS = {
    programme:   { key: 'field_programme',   label: 'Programme', options: ['Graduate Diploma in Teaching and Learning', 'Postgraduate Diploma in Teaching and Learning', 'Master of Teaching and Learning'] },
    endorsement: { key: 'field_endorsement', label: 'Endorsement', options: ['Primary Education', 'Secondary Education'] },
    position:    { key: 'field_position',    label: 'Teaching position for 2027', options: ['Yes, I start in January 2027', 'Yes, I start in February 2027 or later', 'Not yet, I am applying', 'Prefer not to say'] },
    email:       { key: 'field_email',       label: 'UC email' },
    visa:        { key: 'field_visa',        label: 'Visa tick' }
  };
  function isOn(settings, key) { return !!settings && !!settings[key] && settings[key] !== 'off'; }

  // ---- privacy notice (assembled from the live settings) ---------------
  function privacyHtml(s) {
    s = s || {};
    var items = ['your name'];
    if (isOn(s, 'field_programme')) items.push('your programme');
    if (isOn(s, 'field_endorsement')) items.push('your endorsement');
    if (isOn(s, 'field_position')) items.push('your teaching position for 2027');
    if (isOn(s, 'field_email')) items.push('your UC email');
    if (isOn(s, 'field_visa')) items.push('whether your visa application depends on registration');
    items.push('your drawn signature and the time you signed');
    var who = C.ORGANISER_NAME + (C.ORGANISER_EMAIL ? ' (' + C.ORGANISER_EMAIL + ')' : '');
    var details = isOn(s, 'field_programme') || isOn(s, 'field_endorsement') || isOn(s, 'field_position');
    var receives = 'the University of Canterbury staff the letter is addressed to receive your name, ' + (details ? 'the programme details you give and your signature.' : 'and your signature.');
    receives = receives.replace('your name, and', 'your name and');
    if (isOn(s, 'field_email')) receives += ' Your UC email is used only to keep one entry per person and is not included in the letter.';
    if (isOn(s, 'field_visa')) receives += ' The visa tick is only ever reported as a total.';
    receives += s.names_public === 'on'
      ? ' On this website your name is shown under the letter only if you tick the box for that when you sign. Signatures are never shown on this website.'
      : ' Names and signatures are never published on this website.';
    var comments = '';
    if (s.comments_mode && s.comments_mode !== 'off') {
      comments = '<p><strong>Comments:</strong> if you add a comment, it may be shown on this page and included with the letter without your name' +
        (s.comments_mode === 'approve' ? ', after the organiser has reviewed it' : '') + '.</p>';
    }
    return '<p><strong>Who collects this:</strong> ' + esc(who) + '.</p>' +
      '<p><strong>What is collected:</strong> ' + esc(items.join(', ')) + '.</p>' +
      '<p><strong>Why:</strong> to send this joint letter, with the names and signatures of the students who support it, to the staff it is addressed to at the University of Canterbury.</p>' +
      '<p><strong>Who receives it:</strong> ' + esc(receives) + '</p>' +
      comments +
      '<p><strong>Changes to the letter:</strong> the cohort can improve the wording and the order of the sections on the shared editing page until signatures close, and the organiser checks the final text before sending it. If the meaning of the letter changes, you will be asked to sign again before your name is sent.</p>' +
      '<p><strong>If you edit the letter:</strong> the name you type on the editing page is shown there beside your changes, ticks and comments and in its history. That is separate from signing.</p>' +
      '<p><strong>Who the letter goes to:</strong> the list at the top of the letter names the University staff and teams that the cohort has ticked to receive it. The editing page shows the whole list with work email addresses, as the University publishes them, so that the cohort can check them and choose.</p>' +
      '<p><strong>Where it is kept:</strong> in a private database that only the organiser can open. It will be deleted by ' + esc(C.DELETE_BY) + '.</p>' +
      '<p><strong>Your choices:</strong> signing is voluntary. You can ask to see, correct or remove your entry at any time by contacting the organiser. Entries removed before the letter is sent will not appear in it.</p>';
  }

  window.App = { C: C, esc: esc, plural: plural, renderBlocks: renderBlocks, renderLetter: renderLetter, renderChunk: renderChunk,
    splitChunks: splitChunks, signedByHtml: signedByHtml, letterChars: letterChars, num: num, RCPT_GROUPS: RCPT_GROUPS, groupLabel: groupLabel,
    groupRecipients: groupRecipients, recipientsSummary: recipientsSummary, recipientsHtml: recipientsHtml,
    rpc: rpc, ApiError: ApiError, notReady: notReady,
    openModal: openModal, closeModal: closeModal, FIELDS: FIELDS, isOn: isOn, privacyHtml: privacyHtml };
})();
