// Player accounts, shared by every page (copied inline by tools/apply-loader.py, right after playtime.js).
// Sign up / log in with any ID and any password. Under the hood this is Firebase Auth email/password,
// called through its REST API (no SDK): the ID becomes a made-up email (a hash of the ID, so any
// characters work, and the ID is not case sensitive) and the password is hashed with the ID into a
// long string (so a 1-character password still meets Firebase's 6-character minimum).
// The account keeps the player's name + number at users/<uid> (n, u, t) in the Realtime Database,
// so it follows the player to any phone. Games still work without an account.
//
// localStorage 'nd-acct' = { id, uid, rt (refresh token), it/ix (ID token + expiry), player: {name, num}, dirty }
// - On every page load (before the game script runs) the account's player is written into every
//   game save on this device, so each game starts with the account's name + number.
// - On a game page, a name/number change made in that game's settings is picked up from its save
//   and sent to the account. Changes made on another phone arrive on the next page load.
// - Offline, everything works from the local copy; a change made offline is sent the next time
//   a page loads online ('dirty').
(function () {
  var KEY = 'nd-acct';
  var SAVES = { baseball: 'nightduel_v1', clay: 'skyclay_v1', soccer: 'spotkick_v1', basketball: 'swishshot_v1', bowling: 'bowling_v1', tennis: 'bptennis_v1', ballboy: 'ballboy_v1', surf: 'crestrider_v1' };
  var DEF = { name: 'SUN', num: '36' };
  function jget(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }
  function jput(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } }
  function clean(p) {
    p = p || {};
    var n = String(p.name == null ? '' : p.name).toUpperCase().replace(/[^A-Z0-9 .'-]/g, '').trim().slice(0, 10);
    var u = String(p.num == null ? '' : p.num).replace(/\D/g, '').slice(0, 2);
    return { name: n || DEF.name, num: u === '' ? DEF.num : u };
  }
  function same(a, b) { return !!a && !!b && a.name === b.name && a.num === b.num; }
  var sec = (location.pathname.split('/')[1] || '').toLowerCase();
  var pageKey = SAVES[sec] || null;

  // write the player into every game save on this device (except skip)
  function apply(p, skip) {
    Object.keys(SAVES).forEach(function (g) {
      var k = SAVES[g], s = jget(k);
      if (k === skip || !s || !s.settings) return;
      var q = s.settings.player;
      if (q && q.name === p.name && String(q.num) === p.num) return;
      s.settings.player = { name: p.name, num: p.num };
      jput(k, s);
    });
  }
  // the player this device already uses (first game save that has one)
  function devicePlayer() {
    var ks = Object.keys(SAVES);
    for (var i = 0; i < ks.length; i++) { var s = jget(SAVES[ks[i]]); if (s && s.settings && s.settings.player) return clean(s.settings.player); }
    return clean(DEF);
  }
  function fire() { try { document.dispatchEvent(new Event('nd-account')); } catch (e) { /* ignore */ } }

  var acct = jget(KEY), base = null;
  if (acct && acct.uid) {
    acct.player = clean(acct.player);
    jput(KEY, acct);
    apply(acct.player);
    base = acct.player;
  }

  // ---------------- Firebase REST ----------------
  function cfg() { return window.FIREBASE_CONFIG; }
  // local testing only: localStorage nd-fb-emu = {"auth":"http://127.0.0.1:9099","db":"http://127.0.0.1:9000","ns":"..."}
  function emu() { return /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? jget('nd-fb-emu') : null; }
  function authUrl(path) { var e = emu(); return (e ? e.auth + '/' : 'https://') + path + '?key=' + encodeURIComponent(cfg().apiKey); }
  function dbUrl(path, tok) { var e = emu(); return (e ? e.db : cfg().databaseURL) + '/' + path + '.json?' + (e ? 'ns=' + e.ns + '&' : '') + 'auth=' + encodeURIComponent(tok); }
  function err(code) { var e = new Error(code); e.code = code; return e; }
  function post(url, body, form) {
    return fetch(url, { method: 'POST', headers: { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' }, body: body })
      .catch(function () { throw err('NETWORK'); })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok) throw err(String((j.error && j.error.message) || 'HTTP_' + r.status).split(' ')[0]);
          return j;
        });
      });
  }
  function hex(buf) { return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
  function sha(s) { return crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)).then(hex); }
  function normId(id) { var s = String(id == null ? '' : id).trim(); try { s = s.normalize('NFC'); } catch (e) { /* old browser */ } return s.toLowerCase(); }
  function creds(id, pw) {
    var n = normId(id);
    return Promise.all([sha('wpsg-id:' + n), sha('wpsg-pw:' + n + ':' + pw)]).then(function (h) {
      return { email: 'u' + h[0].slice(0, 40) + '@id.weplaysportsgames.com', password: h[1] };
    });
  }
  function token(a) {
    if (a.it && a.ix > Date.now() + 60e3) return Promise.resolve(a.it);
    return post(authUrl('securetoken.googleapis.com/v1/token'), 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(a.rt), true)
      .then(function (r) {
        var b = jget(KEY);
        if (!b || b.uid !== a.uid) throw err('LOGGED_OUT');
        b.rt = r.refresh_token; b.it = r.id_token; b.ix = Date.now() + (+r.expires_in || 3600) * 1000;
        jput(KEY, b);
        return b.it;
      }, function (e) {
        // the account was deleted or disabled: log out on this device
        if (/^(USER_NOT_FOUND|USER_DISABLED|INVALID_REFRESH_TOKEN|TOKEN_EXPIRED)$/.test(e.code)) { var b = jget(KEY); if (b && b.uid === a.uid) { jput(KEY, null); fire(); } }
        throw e;
      });
  }

  // send the local player if it changed here, otherwise take the account's player
  var busy = null;
  function sync() {
    if (busy) return busy;
    var a = jget(KEY);
    if (!a || !a.uid || !cfg()) return Promise.resolve();
    busy = token(a).then(function (tok) {
      function put() {
        var b = jget(KEY); if (!b || b.uid !== a.uid) return;
        var sent = b.player;
        return fetch(dbUrl('users/' + a.uid, tok), { method: 'PUT', keepalive: true, body: JSON.stringify({ n: sent.name, u: sent.num, t: { '.sv': 'timestamp' } }) })
          .then(function (r) {
            if (!r.ok) return;
            var c = jget(KEY);
            if (c && c.uid === a.uid && same(c.player, sent)) { delete c.dirty; jput(KEY, c); }
          });
      }
      if (a.dirty) return put();
      return fetch(dbUrl('users/' + a.uid, tok)).then(function (r) { return r.ok ? r.json() : undefined; }).then(function (d) {
        var b = jget(KEY);
        if (d === undefined || !b || b.uid !== a.uid) return;
        if (b.dirty) return put();
        if (!d || !d.n) { b.dirty = 1; jput(KEY, b); return put(); } // new account: keep this device's player
        var p = clean({ name: d.n, num: d.u });
        if (same(p, b.player)) return;
        b.player = p; jput(KEY, b);
        // the game on this page already read its save; it gets the new player on its next load
        apply(p, pageKey);
        fire();
      });
    }).catch(function () { /* offline or refused: try again next time */ }).then(function () { busy = null; });
    return busy;
  }

  function setPlayer(p, skip) {
    var a = jget(KEY); if (!a || !a.uid) return;
    p = clean(p);
    a.player = p; a.dirty = 1; jput(KEY, a);
    apply(p, skip);
    fire();
    return sync();
  }

  // a name/number change in this game's settings
  function check() {
    var a = jget(KEY); if (!a || !a.uid || !pageKey) return;
    var s = jget(pageKey); if (!s || !s.settings || !s.settings.player) return;
    var cur = clean(s.settings.player);
    if (base && same(cur, base)) return;
    base = cur;
    if (!same(cur, a.player)) setPlayer(cur, pageKey);
  }

  function enter(kind, id, pw) {
    if (!String(id == null ? '' : id).trim()) return Promise.reject(err('NO_ID'));
    if (!pw) return Promise.reject(err('NO_PW'));
    if (!cfg()) return Promise.reject(err('NETWORK'));
    if (!window.crypto || !crypto.subtle) return Promise.reject(err('NO_CRYPTO'));
    return creds(id, pw).then(function (c) {
      return post(authUrl('identitytoolkit.googleapis.com/v1/accounts:' + (kind === 'signup' ? 'signUp' : 'signInWithPassword')),
        JSON.stringify({ email: c.email, password: c.password, returnSecureToken: true }));
    }).then(function (r) {
      var p = devicePlayer();
      var a = { id: String(id).trim(), uid: r.localId, rt: r.refreshToken, it: r.idToken, ix: Date.now() + (+r.expiresIn || 3600) * 1000, player: p };
      if (kind === 'signup') a.dirty = 1;
      jput(KEY, a);
      apply(p, pageKey);
      base = pageKey ? null : p;
      fire();
      return sync().then(function () { return jget(KEY); });
    });
  }

  window.ndAcct = {
    get: function () { var a = jget(KEY); return a && a.uid ? { id: a.id, player: clean(a.player) } : null; },
    signup: function (id, pw) { return enter('signup', id, pw); },
    login: function (id, pw) { return enter('login', id, pw); },
    logout: function () { jput(KEY, null); base = null; fire(); },
    setPlayer: function (p) { return setPlayer(p, null); },
    sync: sync,
  };

  function start() { setTimeout(sync, 600); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  addEventListener('online', function () { sync(); });
  if (pageKey) {
    setInterval(check, 2000);
    document.addEventListener('visibilitychange', check);
    addEventListener('pagehide', check);
  }
})();
