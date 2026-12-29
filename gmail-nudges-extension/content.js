// Gmail Nudges — inbox / sent list ki har row par reminder lagata hai.
// Sab kuch browser ke andar hi hota hai; koi email data bahar nahi jata.
(() => {
  const DEFAULTS = globalThis.GNX_DEFAULTS;
  const DAY = 86400000;
  const NO_REPLY =
    /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply|mailer-daemon|postmaster|notifications?|newsletters?|alerts?|updates?|news|marketing|promotions?|offers?)\b/i;

  let cfg = { ...DEFAULTS };
  let vip = [];
  let ignore = [];
  let dismissed = {}; // key -> kab hataya
  let snoozed = {}; // key -> kab tak chup
  let items = []; // pichhle scan ke nudges (popup ke liye)

  const parseList = (s) =>
    (s || '')
      .toLowerCase()
      .split(/[\n,]+/)
      .map((x) => x.trim().replace(/^@/, ''))
      .filter(Boolean);
  const emailMatch = (email, list) =>
    list.some((e) => email === e || email.endsWith('@' + e) || email.endsWith('.' + e));
  const visible = (el) => el.offsetParent !== null;

  function applyCfg() {
    vip = parseList(cfg.vipList);
    ignore = parseList(cfg.ignoreList);
  }

  function send(msg) {
    try {
      chrome.runtime.sendMessage(msg, () => void chrome.runtime.lastError);
    } catch (e) {
      /* extension reload ho gaya — tab refresh hone tak chup */
    }
  }

  function myEmail() {
    const m = document.title.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/);
    return m ? m[0].toLowerCase() : '';
  }

  function parseDate(raw) {
    if (!raw) return NaN;
    const s = raw.replace(/[\u202f\u00a0]/g, ' ').trim();
    let t = Date.parse(s);
    if (!isNaN(t)) return t;
    const c = s
      .replace(/^[^\d,]+,\s*/, '') // weekday hatao
      .replace(/,/g, ' ')
      .replace(/\s+at\s+/i, ' ')
      .replace(/\s+/g, ' ');
    t = Date.parse(c);
    if (!isNaN(t)) return t;
    // 21/12/2026 ya 12/21/26 jaise numeric formats
    const m = c.match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
    if (m) {
      const a = +m[1];
      const b = +m[2];
      let y = +m[3];
      if (y < 100) y += 2000;
      const monthFirst = b > 12 || (a <= 12 && /^en-US/i.test(navigator.language));
      const [d, mo] = monthFirst ? [b, a] : [a, b];
      return new Date(y, mo - 1, d).getTime();
    }
    return NaN;
  }

  function daysAgo(ts) {
    const a = new Date();
    a.setHours(0, 0, 0, 0);
    const b = new Date(ts);
    b.setHours(0, 0, 0, 0);
    return Math.round((a - b) / DAY);
  }

  function view() {
    const h = location.hash || '#inbox';
    if (/^#inbox(\/p\d+)?$/.test(h)) return 'inbox';
    if (/^#sent(\/p\d+)?$/.test(h)) return 'sent';
    return null;
  }

  function label(kind, days) {
    if (cfg.lang === 'hi') {
      return kind === 'follow'
        ? `${days} din pehle bheja. Follow up karein?`
        : `${days} din pehle aaya. Jawab dein?`;
    }
    const d = days === 1 ? '1 day' : `${days} days`;
    return kind === 'follow' ? `Sent ${d} ago. Follow up?` : `Received ${d} ago. Reply?`;
  }

  function rowKey(row, subject, dateTitle) {
    const t = row.querySelector('[data-legacy-thread-id], [data-thread-id]');
    if (t) return t.getAttribute('data-legacy-thread-id') || t.getAttribute('data-thread-id');
    return `${subject}|${dateTitle}`;
  }

  // Row ke liye nudge ki jankari, ya null agar nudge nahi banta
  function rowInfo(row, v, me) {
    if (cfg.skipUnread && row.classList.contains('zE')) return null;

    const dateEl = row.querySelector('td.xW span[title]');
    const dateTitle = dateEl && dateEl.getAttribute('title');
    const ts = parseDate(dateTitle);
    if (isNaN(ts)) return null;
    const days = daysAgo(ts);
    if (days > cfg.maxDays) return null;

    const fromCell = row.querySelector('.yW') || row;
    const people = [...fromCell.querySelectorAll('span[email]')];
    if (!people.length) return null;
    const emails = people.map((p) => (p.getAttribute('email') || '').toLowerCase());
    const last = people[people.length - 1];
    const lastEmail = emails[emails.length - 1];
    const lastIsMe =
      (me && lastEmail === me) || last.textContent.trim().toLowerCase() === 'me';

    const subjEl = row.querySelector('.bog') || row.querySelector('.y6');
    const subject = subjEl ? subjEl.textContent.trim() : '';
    const key = rowKey(row, subject, dateTitle);
    if (dismissed[key] || snoozed[key] > Date.now()) return null;

    const others = emails.filter((e) => e !== me);
    const subjLow = subject.toLowerCase();
    if (others.some((e) => emailMatch(e, ignore)) || ignore.some((k) => subjLow.includes(k))) {
      return null;
    }

    // Sent folder me "To: ..." wali row = maine bheja, abhi tak jawab nahi aaya
    const sentNoReply = v === 'sent' && /^\s*To:/i.test(fromCell.textContent);
    let kind;
    if (lastIsMe || sentNoReply) kind = 'follow';
    else if (v === 'inbox') kind = 'reply';
    else return null;

    if (kind === 'reply' && cfg.skipNoReply && NO_REPLY.test(lastEmail.split('@')[0])) {
      return null;
    }

    let need = kind === 'follow' ? cfg.followDays : cfg.replyDays;
    if (others.some((e) => emailMatch(e, vip))) need = Math.min(need, cfg.vipDays);
    if (days < need) return null;

    return {
      key,
      kind,
      days,
      subject,
      sender: fromCell.textContent.trim().replace(/\s+/g, ' '),
      text: label(kind, days),
      red: days >= cfg.redDays,
    };
  }

  function clear(row) {
    const el = row.querySelector('.gnx-nudge');
    if (!el) return;
    el.parentNode.classList.remove('gnx-host');
    el.remove();
  }

  function setState(type, key) {
    if (type === 'dismiss') dismissed[key] = Date.now();
    else snoozed[key] = Date.now() + cfg.snoozeDays * DAY;
    chrome.storage.local.set({ dismissed, snoozed });
    scan();
  }

  function fire(el) {
    for (const type of ['mousedown', 'mouseup', 'click']) {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    }
  }

  // Thread khulne ke baad Reply dabata hai; follow-up me tayaar message bhi bhar deta hai
  function autoReply(kind) {
    const t0 = Date.now();
    let clicked = false;
    const iv = setInterval(() => {
      if (Date.now() - t0 > 10000) return clearInterval(iv);
      if (!clicked) {
        if (view()) return; // thread abhi khula nahi
        const btn = [
          ...document.querySelectorAll(
            'span.ams.bkH, [role="button"][aria-label="Reply"], [role="button"][data-tooltip="Reply"]'
          ),
        ].find(visible);
        if (btn) {
          fire(btn);
          clicked = true;
        }
        return;
      }
      const box = [
        ...document.querySelectorAll(
          'div[contenteditable="true"][role="textbox"], div.editable[contenteditable="true"]'
        ),
      ].find(visible);
      if (!box) return;
      clearInterval(iv);
      if (kind === 'follow' && cfg.followTemplate && !box.textContent.trim()) {
        box.focus();
        document.execCommand('insertText', false, cfg.followTemplate);
      }
    }, 300);
  }

  function makeBtn(text, title, onClick) {
    const b = document.createElement('span');
    b.className = 'gnx-btn';
    b.textContent = text;
    b.title = title;
    // Gmail ko yeh click na dikhe, warna mail khul jayega
    for (const type of ['mousedown', 'mouseup']) {
      b.addEventListener(type, (e) => e.stopPropagation());
    }
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      onClick();
    });
    return b;
  }

  function build(info) {
    const el = document.createElement('span');
    el.className = 'gnx-nudge' + (info.red ? ' gnx-red' : '');
    el.dataset.sig = info.text + info.red;
    const text = document.createElement('span');
    text.className = 'gnx-text';
    text.textContent = info.text;
    // Click row tak jata hai (mail khulta hai), phir hum reply box khol dete hain
    text.addEventListener('click', () => cfg.oneClick && autoReply(info.kind));
    el.append(
      text,
      makeBtn(`${cfg.snoozeDays}d`, `${cfg.snoozeDays} din baad yaad dilao`, () =>
        setState('snooze', info.key)
      ),
      makeBtn('✕', 'Is mail par ab mat dikhao', () => setState('dismiss', info.key))
    );
    return el;
  }

  // Nudge wale rows ko upar le aata hai (baaki ka kram wahi rehta hai)
  function reorder(rows) {
    const bodies = new Map();
    for (const r of rows) {
      if (!bodies.has(r.parentNode)) bodies.set(r.parentNode, []);
      bodies.get(r.parentNode).push(r);
    }
    for (const [body, cur] of bodies) {
      const has = (r) => !!r.querySelector('.gnx-nudge');
      const want = [...cur.filter(has), ...cur.filter((r) => !has(r))];
      if (want.some((r, i) => r !== cur[i])) want.forEach((r) => body.appendChild(r));
    }
  }

  function notifyOnce(reply, follow) {
    const today = new Date().toDateString();
    chrome.storage.local.get({ lastNotified: '' }, (s) => {
      if (s.lastNotified === today) return;
      chrome.storage.local.set({ lastNotified: today });
      const hi = cfg.lang === 'hi';
      send({
        type: 'notify',
        title: 'Gmail Nudges',
        message: hi
          ? `${reply} mails ka jawab baaki, ${follow} par follow-up baaki.`
          : `${reply} emails need a reply, ${follow} need a follow-up.`,
      });
    });
  }

  function scan() {
    const v = cfg.enabled ? view() : null;
    const me = myEmail();
    const rows = [...document.querySelectorAll('tr.zA')].filter(visible);
    const found = [];
    for (const row of rows) {
      const info = v ? rowInfo(row, v, me) : null;
      if (!info) {
        clear(row);
        continue;
      }
      const host =
        row.querySelector('td.a4W .xS') ||
        row.querySelector('.xS') ||
        row.querySelector('td.a4W');
      if (!host) continue;
      found.push(info);
      const old = row.querySelector('.gnx-nudge');
      if (old && old.parentNode === host && old.dataset.sig === info.text + info.red) continue;
      clear(row);
      host.classList.add('gnx-host');
      host.appendChild(build(info));
    }
    if (v && cfg.moveTop) reorder(rows);

    // Thread khula ho to pichhli ginti hi rehne do
    if (v || !cfg.enabled) {
      items = found;
      const reply = found.filter((i) => i.kind === 'reply').length;
      const follow = found.length - reply;
      send({ type: 'count', reply, follow });
      if (v === 'inbox' && cfg.notifyDaily && found.length) notifyOnce(reply, follow);
    }
  }

  let timer = 0;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(scan, 250);
  }

  function findRow(key) {
    const me = myEmail();
    const v = view();
    if (!v) return null;
    return [...document.querySelectorAll('tr.zA')]
      .filter(visible)
      .find((r) => (rowInfo(r, v, me) || {}).key === key);
  }

  // Popup se aane wale sandesh
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg.type === 'list') reply({ items, account: myEmail(), listOpen: !!view() });
    if (msg.type === 'dismiss' || msg.type === 'snooze') {
      setState(msg.type, msg.key);
      reply({ items });
    }
    if (msg.type === 'open') {
      const row = findRow(msg.key);
      if (row) {
        fire(row);
        if (msg.reply && cfg.oneClick) autoReply(msg.kind);
      }
      reply({ ok: !!row });
    }
  });

  function start() {
    new MutationObserver(schedule).observe(document.body, {
      childList: true,
      subtree: true,
    });
    window.addEventListener('hashchange', schedule);
    setInterval(schedule, 10 * 60 * 1000); // din badalne par count update ho
    schedule();
  }

  chrome.storage.local.get({ dismissed: {}, snoozed: {} }, (s) => {
    const now = Date.now();
    // purani entries saaf karo
    for (const k in s.dismissed) if (now - s.dismissed[k] < 120 * DAY) dismissed[k] = s.dismissed[k];
    for (const k in s.snoozed) if (s.snoozed[k] > now) snoozed[k] = s.snoozed[k];
    chrome.storage.sync.get(DEFAULTS, (saved) => {
      cfg = { ...DEFAULTS, ...saved };
      applyCfg();
      start();
    });
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    for (const k in changes) cfg[k] = changes[k].newValue;
    applyCfg();
    // label ki bhasha / din badle to purane label dobara banein
    document.querySelectorAll('tr.zA').forEach(clear);
    schedule();
  });
})();
