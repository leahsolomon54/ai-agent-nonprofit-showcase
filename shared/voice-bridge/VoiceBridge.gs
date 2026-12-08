// VoiceBridge.gs - free Apps Script web app in the team inbox's Apps Script project.
// The home laptop's bridge (Python + Playwright, not included here) calls this web app to:
//   GET  ?action=queue            -> pending "Send text:" emails as JSON
//   GET  ?action=sent&after=SECS  -> texts sent from Gmail since then (left out of the activity email)
//   GET  ?action=confirm          -> pending volunteer-hour confirmations
//   POST {action:'reply', phone, text, since} -> reply in the person's Gmail text thread,
//                                                unless anything arrived after 'since'
//   POST {action:'done', id, ok, err}         -> label that queue email sent / held / recheck / error
//   POST {action:'confirmDone', id, ok}       -> label a confirmation and queue the tutor's text
//   POST {action:'activity', subject, body}   -> one internal "Voice app activity" email
// It never texts anyone itself. Web app access is 'Only myself': the laptop calls it from a
// browser profile signed in to the team account, so no password or key is stored anywhere.
// Deploy: Deploy > New deployment > Web app, Execute as: Me, Who has access: Only myself.
//
// Gmail text threads come from Google Voice's SMS-to-email forwarding: each incoming text
// arrives from <voice number>.<their number>.<id>@txt.voice.google.com, and replying to that
// email sends a real SMS.

var VB = {
  QUERY: 'subject:"Send text:" -label:Team-Text-sent -label:Team-Text-error -label:Team-Text-held -label:Team-Text-recheck newer_than:3d',
  SENT: 'Team/Text-sent',
  ERR: 'Team/Text-error',
  HELD: 'Team/Text-held',         // first text, but Voice already has a recent conversation (last 3 days)
  RECHECK: 'Team/Text-recheck',   // conversation changed after the text was queued: owner re-checks
  INTERNAL: 'Team/Internal',
  GATEWAY: 'txt.voice.google.com'
};

function vbMe_() { return Session.getEffectiveUser().getEmail(); }

function vbOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function vbKeyOk_(k) {
  var real = PropertiesService.getScriptProperties().getProperty('BRIDGE_KEY');
  return !real || k === real;   // access is already 'Only myself'; key optional
}
// A "done list" so the same queue email is never handled twice (kept 10 days).
function vbDone_() {
  return JSON.parse(PropertiesService.getScriptProperties().getProperty('VB_DONE') || '{}');
}
function vbSaveDone_(d) {
  var cut = Date.now() - 10 * 86400000, k;
  for (k in d) if (d[k] < cut) delete d[k];
  PropertiesService.getScriptProperties().setProperty('VB_DONE', JSON.stringify(d));
}
function vbLabel_(name) {
  return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name);
}

// Subject: "Send text: <10-digit phone> | Ms. Parker (Lily)"   Body: the exact text to send.
function vbQueue_() {
  var done = vbDone_(), me = vbMe_(), out = [];
  GmailApp.search(VB.QUERY, 0, 20).forEach(function (t) {
    t.getMessages().forEach(function (m) {
      if (done[m.getId()]) return;
      if (m.getFrom().indexOf(me) < 0) return;             // only our own agents' emails
      var s = m.getSubject().replace(/^\s*(re|fwd?):\s*/i, '');
      var mm = s.match(/^Send text:\s*([+\d().\s-]{10,20})\s*(?:\|\s*(.*))?$/i);
      if (!mm) return;
      var phone = mm[1].replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
      var text = m.getPlainBody().replace(/\r/g, '').trim();
      if (phone.length !== 10 || !text) return;
      out.push({id: m.getId(), phone: phone, name: (mm[2] || '').trim(), text: text, date: m.getDate().getTime(),
                hasThread: !!vbThread_(phone)});
    });
  });
  out.sort(function (a, b) { return a.date - b.date; });
  return out;
}

// Texts we sent FROM GMAIL since 'after' (unix seconds), so the laptop can leave them out of the
// "Voice app activity" email (agents already see those).
function vbSent_(after) {
  var me = vbMe_(), out = [];
  GmailApp.search('in:sent to:' + VB.GATEWAY + ' after:' + after, 0, 100).forEach(function (t) {
    t.getMessages().forEach(function (m) {
      if (m.getDate().getTime() < after * 1000 || m.getFrom().indexOf(me) < 0) return;
      var mm = m.getTo().match(/\d{11}\.1?(\d{10})\./);
      if (!mm) return;
      var body = m.getPlainBody().replace(/\r/g, '').split(/\nOn .{5,120}wrote:/)[0].trim();
      out.push({phone: mm[1], text: body.slice(0, 200)});
    });
  });
  return out;
}

// The person's newest Gmail text thread (from Voice), or null.
function vbThread_(phone) {
  if (!/^\d{10}$/.test(phone)) return null;
  var pretty = '(' + phone.substr(0, 3) + ') ' + phone.substr(3, 3) + '-' + phone.substr(6);
  var ts = GmailApp.search('from:' + VB.GATEWAY + ' "' + pretty + '"', 0, 5), i, j, ms;
  for (i = 0; i < ts.length; i++) {
    ms = ts[i].getMessages();
    for (j = ms.length - 1; j >= 0; j--) if (ms[j].getFrom().indexOf('.1' + phone + '.') > -1) return ts[i];
  }
  return null;
}

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (!vbKeyOk_(p.key)) return vbOut_({error: 'key'});
  if (p.action === 'queue') return vbOut_({items: vbQueue_()});
  if (p.action === 'sent') return vbOut_({items: vbSent_(Number(p.after) || 0)});
  if (p.action === 'confirm') return vbOut_({items: cfQueue_()});
  return vbOut_({error: 'action'});
}

function doPost(e) {
  var b = {};
  try { b = JSON.parse(e.postData.contents); } catch (x) { return vbOut_({error: 'json'}); }
  if (!vbKeyOk_(b.key)) return vbOut_({error: 'key'});
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    if (b.action === 'done') {
      var m = GmailApp.getMessageById(b.id);
      var d = vbDone_(); d[b.id] = Date.now(); vbSaveDone_(d);
      var t = m.getThread();
      var er = String(b.err || '');
      t.addLabel(vbLabel_(b.ok ? VB.SENT : er.indexOf('HELD-CONTEXT') === 0 ? VB.RECHECK : er.indexOf('HELD') === 0 ? VB.HELD : VB.ERR));
      t.addLabel(vbLabel_(VB.INTERNAL));
      t.markRead();
      return vbOut_({ok: true});
    }
    if (b.action === 'confirmDone') return vbOut_(cfDone_(b));
    if (b.action === 'reply') {
      // Compare-at-send: reply in the person's Gmail text thread (a real SMS) ONLY if nothing
      // arrived after 'since' (the moment the agent queued the text). Otherwise the agent re-drafts.
      var th = vbThread_(String(b.phone || ''));
      if (!th) return vbOut_({error: 'nothread'});
      var ms = th.getMessages(), lastIn = null, i;
      for (i = 0; i < ms.length; i++) {
        if (ms[i].getDate().getTime() > Number(b.since)) return vbOut_({changed: true});
        if (ms[i].getFrom().indexOf(VB.GATEWAY) > -1) lastIn = ms[i];
      }
      if (!lastIn) return vbOut_({error: 'no incoming message to reply to'});
      lastIn.reply(String(b.text));
      return vbOut_({ok: true});
    }
    if (b.action === 'activity') {
      var subj = String(b.subject || 'Voice app activity').slice(0, 150);
      GmailApp.sendEmail(vbMe_(), subj, String(b.body || '').slice(0, 90000));
      Utilities.sleep(3000);
      GmailApp.search('subject:"' + subj + '" from:me newer_than:1d', 0, 3).forEach(function (t) {
        t.addLabel(vbLabel_(VB.INTERNAL)); t.markRead();
      });
      return vbOut_({ok: true});
    }
    return vbOut_({error: 'action'});
  } finally { lock.releaseLock(); }
}

// ---- Volunteer-hour confirmations. Maya checks the session is logged, then emails the team inbox:
//   Subject "Confirm hours: <phone> | <Tutor name>"; body line 1 = the verification link from the
//   volunteer-hours platform's email, the rest = the text to send the tutor once it's confirmed.
// The laptop opens ONLY links on the allowed host (script property CONFIRM_HOST), confirms, then
// confirmDone labels the email and queues the tutor's text.
var CF = {
  QUERY: 'subject:"Confirm hours:" -label:Team-Confirm-done -label:Team-Confirm-error newer_than:14d',
  DONE: 'Team/Confirm-done', ERR: 'Team/Confirm-error',
  SUBJ: /^Confirm hours:\s*([+\d().\s-]{10,20})\s*\|\s*(.+)$/i
};
function cfLinkOk_(link) {
  var host = PropertiesService.getScriptProperties().getProperty('CONFIRM_HOST') || '';
  return !!host && link.indexOf('https://' + host + '/') === 0 && !/\s/.test(link);
}
function cfParts_(m) {
  var mm = m.getSubject().match(CF.SUBJ);
  if (!mm) return null;
  var lines = m.getPlainBody().replace(/\r/g, '').trim().split('\n');
  var link = (lines.shift() || '').trim();
  // Gmail tools may wrap links as https://www.google.com/url?q=<link>&source=... : unwrap first.
  var w = link.match(/^https?:\/\/www\.google\.com\/url\?q=([^&]+)/);
  if (w) link = decodeURIComponent(w[1]);
  if (!cfLinkOk_(link)) return null;
  return {phone: mm[1].replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''), name: mm[2].trim(),
          link: link, text: lines.join('\n').trim()};
}
function cfQueue_() {
  var me = vbMe_(), out = [];
  GmailApp.search(CF.QUERY, 0, 10).forEach(function (t) {
    t.getMessages().forEach(function (m) {
      if (m.getFrom().indexOf(me) < 0) return;             // only our own agents' emails
      var c = cfParts_(m);
      if (!c) return;
      c.id = m.getId();
      out.push(c);
    });
  });
  return out;
}
function cfDone_(b) {
  var m = GmailApp.getMessageById(b.id), t = m.getThread();
  t.addLabel(vbLabel_(b.ok ? CF.DONE : CF.ERR));
  t.addLabel(vbLabel_(VB.INTERNAL)); t.markRead();
  var c = cfParts_(m);
  if (b.ok && !b.already && c && c.phone.length === 10 && c.text) {
    var sent = GmailApp.createDraft(vbMe_(), 'Send text: ' + c.phone + ' | ' + c.name, c.text).send();
    sent.getThread().addLabel(vbLabel_(VB.INTERNAL)); sent.markRead();
  }
  return {ok: true};
}
