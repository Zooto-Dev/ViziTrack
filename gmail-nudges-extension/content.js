// Nexus — inbox / sent list ki har row par reminder lagata hai.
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
  let lastFrom = {}; // thread ki jaanch ka nateeja: cacheKey -> 'me' | 'other' | 'fail'
  const pending = new Set(); // jin threads ki jaanch chal rahi hai
  const queue = [];
  let running = 0;
  const stats = { ok: 0, fail: 0, skipped: 0 };
  const EMAIL_RE = /[\w.+-]+@[\w-]+(\.[\w-]+)+/;
  let learned = []; // mere bheje mails se seekha hua mera naam

  const parseList = (s) =>
    (s || '')
      .toLowerCase()
      .split(/[\n,]+/)
      .map((x) => x.trim().replace(/^@/, ''))
      .filter(Boolean);
  const emailMatch = (email, list) =>
    list.some((e) => email === e || email.endsWith('@' + e) || email.endsWith('.' + e));
  const visible = (el) => el.offsetParent !== null;

  let closers = [];
  let myNames = [];

  // Kya aakhri mail sirf baat khatm karne wala hai ("Noted", "Thanks", "OK")?
  function isClosing(row) {
    const el = row.querySelector('.y2');
    if (!el) return false;
    let t = el.textContent
      .toLowerCase()
      .replace(/[\u00a0\u202f]/g, ' ')
      .replace(/^[\s\-–—]+/, '')
      .replace(/^(hi|hello|hey|dear|respected)\b[^,.!\n]{0,40}[,.!]\s*/, '') // "Hi Rahul," hatao
      .replace(/^(sir|ma'?am|madam|team)\b[,.!\s]*/, '');
    const head = t.slice(0, 140);
    // Sawaal ya maang ho to baat khatm nahi hui
    if (/\?|\b(please|pls|plz|kindly|request|share|send|provide|confirm|update|let me know|kab|bhej|kripya)\b/.test(head)) {
      return false;
    }
    return closers.some((w) => {
      if (!t.startsWith(w)) return false;
      const next = t.charAt(w.length);
      return !next || /[\s.,!:;)\-]/.test(next);
    });
  }

  function applyCfg() {
    myNames = parseList(cfg.myNames).filter((n) => n.length >= 2);
    closers = parseList(cfg.closeWords).sort((a, b) => b.length - a.length);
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

  function label(kind, days, hours) {
    const useH = days === 0 || hours < 24;
    const n = useH ? Math.max(1, Math.floor(hours)) : days;
    if (cfg.lang === 'hi') {
      const t = `${n} ${useH ? 'ghante' : 'din'}`;
      if (kind === 'follow') return `${t} pehle bheja. Follow up karein?`;
      if (kind === 'reply') return `${t} pehle aaya. Jawab dein?`;
      return `${t} se koi halchal nahi. Dekh lein?`;
    }
    const t = `${n} ${useH ? 'hour' : 'day'}${n === 1 ? '' : 's'}`;
    if (kind === 'follow') return `Sent ${t} ago. Follow up?`;
    if (kind === 'reply') return `Received ${t} ago. Reply?`;
    return `No activity for ${t}. Check?`;
  }

  // ---- Thread ke andar jhaank kar pata karna ki aakhri mail kisne bheja ----
  function getIk() {
    for (const sc of document.scripts) {
      const t = sc.textContent;
      const i = t.indexOf('GLOBALS=[');
      if (i < 0) continue;
      const m = t.slice(i, i + 4000).match(/"([0-9a-f]{10})"/);
      if (m) return m[1];
    }
    return '';
  }

  // Mere bheje hue mail se mera naam seekh lo ("Rahul Sharma <me@...>")
  function learnName(msgs, me) {
    if (learned.length) return;
    for (const msg of msgs) {
      const head = msg.querySelector('tr');
      const m = head && head.textContent.match(EMAIL_RE);
      const b = head && head.querySelector('b');
      if (!m || !b || m[0].toLowerCase() !== me) continue;
      const full = b.textContent.trim().toLowerCase();
      const first = full.split(/\s+/)[0];
      learned = [full, first].filter((n, i, a) => n.length >= 3 && !n.includes('@') && a.indexOf(n) === i);
      if (learned.length) chrome.storage.local.set({ learnedName: learned });
      return;
    }
  }

  // 'd' = mail seedha mujhe (To me) bheja gaya, 'n' = mail me mera naam likha hai
  function flags(msg, me) {
    let out = '';
    const rec = msg.querySelector('.recipient');
    if (!rec) out += 'd'; // To/Cc mila hi nahi: shak ka fayda do
    else {
      const parts = rec.querySelectorAll('div').length
        ? [...rec.querySelectorAll('div')].map((d) => d.textContent)
        : rec.textContent.split(/(?=\b(?:Cc|Bcc):)/i);
      const to = parts.filter((p) => !/^\s*B?cc:/i.test(p)).join(' ').toLowerCase();
      if (to.includes(me)) out += 'd';
    }
    const body = msg.cloneNode(true);
    body.querySelectorAll('.recipient, .gmail_quote, blockquote').forEach((e) => e.remove());
    const first = body.querySelector('tr');
    if (first) first.remove();
    const text = ' ' + body.textContent.toLowerCase().replace(/\s+/g, ' ') + ' ';
    const names = [...myNames, ...learned];
    const esc = (n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (names.some((n) => new RegExp('[^a-z0-9]' + esc(n) + '[^a-z0-9]').test(text))) out += 'n';
    return out;
  }

  function pump() {
    while (running < 2 && queue.length) {
      const job = queue.shift();
      running++;
      const ik = getIk();
      const url = `${location.origin}${location.pathname}?ui=2${ik ? '&ik=' + ik : ''}&view=pt&search=all&th=${job.threadId}`;
      fetch(url, { credentials: 'include' })
        .then((r) => (r.ok ? r.text() : Promise.reject()))
        .then((html) => {
          const doc = new DOMParser().parseFromString(html, 'text/html');
          const msgs = doc.querySelectorAll('table.message');
          if (!msgs.length) throw 0;
          const head = msgs[msgs.length - 1].querySelector('tr');
          const m = head && head.textContent.match(EMAIL_RE);
          if (!m) throw 0;
          learnName(msgs, job.me);
          if (m[0].toLowerCase() === job.me) return 'me';
          return 'other:' + flags(msgs[msgs.length - 1], job.me);
        })
        .catch(() => 'fail')
        .then((res) => {
          running--;
          pending.delete(job.cacheKey);
          lastFrom[job.cacheKey] = res;
          stats[res === 'fail' ? 'fail' : 'ok']++;
          if (res.startsWith('other:') && !res.includes('d') && !res.includes('n')) stats.skipped++;
          const keys = Object.keys(lastFrom);
          if (keys.length > 600) keys.slice(0, 200).forEach((k) => delete lastFrom[k]);
          // fail ko save nahi karte, taaki agli baar dobara koshish ho
          const save = {};
          for (const k in lastFrom) if (lastFrom[k] !== 'fail') save[k] = lastFrom[k];
          chrome.storage.local.set({ lastFrom: save, lookupStats: stats });
          schedule();
          setTimeout(pump, 250);
        });
    }
  }

  function lookup(threadId, cacheKey, me) {
    if (pending.has(cacheKey) || !threadId || !me) return;
    pending.add(cacheKey);
    queue.push({ threadId, cacheKey, me });
    pump();
  }

  function rowKey(row, subject, dateTitle) {
    const t = row.querySelector('[data-legacy-thread-id], [data-thread-id]');
    if (t) return t.getAttribute('data-legacy-thread-id') || t.getAttribute('data-thread-id');
    return `${subject}|${dateTitle}`;
  }

  // Kya yeh mail itna purana ho gaya ki nudge bane?
  function due(n, unit, days, hours) {
    return unit === 'h' ? hours >= n : days >= n;
  }

  // Thread ki jaanch ka nateeja: undefined (chal rahi hai) | 'fail' | 'me' | 'other:<flags>'
  function detail(row, dateTitle, me) {
    const t = row.querySelector('[data-legacy-thread-id]');
    const threadId = t && t.getAttribute('data-legacy-thread-id');
    if (!threadId || !me) return 'fail';
    const cEl = row.querySelector('.yW .bx0');
    const cacheKey = `v2|${threadId}|${dateTitle}|${cEl ? cEl.textContent.trim() : 1}`;
    const known = lastFrom[cacheKey];
    if (!known) lookup(threadId, cacheKey, me);
    return known;
  }

  // Aakhri mail kisne bheja: 'me' | 'other' | 'unknown'
  function whoLast(row, v, me, fromCell, people, emails, dateTitle) {
    const isMe = (i) =>
      (me && emails[i] === me) || people[i].textContent.trim().toLowerCase() === 'me';
    const mine = emails.map((_, i) => isMe(i));
    const anyMe = mine.includes(true);
    const anyOther = mine.includes(false);

    // Sent folder me "To: ..." wali row = maine bheja, abhi tak jawab nahi aaya
    if (v === 'sent' && /^\s*To:/i.test(fromCell.textContent)) return 'me';
    if (!anyMe) return 'other'; // maine is thread me kuch bheja hi nahi
    if (!anyOther) return 'me'; // sirf mere hi mail hain
    if (row.classList.contains('zE')) return 'other'; // unread = kisi aur ka naya mail

    const cEl = fromCell.querySelector('.bx0');
    const count = cEl ? parseInt(cEl.textContent, 10) || 0 : 0;
    // Sirf 2 mail aur 2 log: naam ka kram hi bhejne ka kram hai
    if (count === 2 && people.length === 2) return mine[1] ? 'me' : 'other';

    // 3 ya zyada mail: naam ke kram se pata nahi chalta, thread ke andar dekhna padega
    const known = detail(row, dateTitle, me);
    if (known && known !== 'fail') return known.split(':')[0];
    return 'unknown';
  }

  // Row ke liye nudge ki jankari, ya null agar nudge nahi banta
  function rowInfo(row, v, me) {
    if (cfg.skipUnread && row.classList.contains('zE')) return null;

    const dateEl = row.querySelector('td.xW span[title]');
    const dateTitle = dateEl && dateEl.getAttribute('title');
    const ts = parseDate(dateTitle);
    if (isNaN(ts)) return null;
    const days = daysAgo(ts);
    const hours = (Date.now() - ts) / 3600000;
    if (days > cfg.maxDays) return null;

    const fromCell = row.querySelector('.yW') || row;
    const people = [...fromCell.querySelectorAll('span[email]')];
    if (!people.length) return null;
    const emails = people.map((p) => (p.getAttribute('email') || '').toLowerCase());

    const subjEl = row.querySelector('.bog') || row.querySelector('.y6');
    const subject = subjEl ? subjEl.textContent.trim() : '';
    const key = rowKey(row, subject, dateTitle);
    if (dismissed[key] || snoozed[key] > Date.now()) return null;

    const others = emails.filter((e) => e !== me);
    const subjLow = subject.toLowerCase();
    if (others.some((e) => emailMatch(e, ignore)) || ignore.some((k) => subjLow.includes(k))) {
      return null;
    }

    if (cfg.skipClosed && isClosing(row)) return null;

    const isVip = others.some((e) => emailMatch(e, vip));
    const vipDue = isVip && due(cfg.vipDays, cfg.vipUnit, days, hours);
    const replyDue = vipDue || due(cfg.replyDays, cfg.replyUnit, days, hours);
    const followDue = vipDue || due(cfg.followDays, cfg.followUnit, days, hours);
    if (!replyDue && !followDue) return null; // abhi itna purana nahi hua

    const who = whoLast(row, v, me, fromCell, people, emails, dateTitle);
    let kind;
    if (who === 'me') kind = followDue ? 'follow' : null;
    else if (who === 'other') kind = v === 'inbox' && replyDue ? 'reply' : null;
    else kind = replyDue && followDue ? 'check' : null; // pakka nahi pata
    if (!kind) return null;

    // Sirf wahi mail jo seedha mujhe bheja gaya ho ya jisme mera naam ho
    if (kind === 'reply' && cfg.directOnly) {
      const dt = detail(row, dateTitle, me);
      if (!dt) return null; // jaanch chal rahi hai, nateeja aane par dikhega
      if (dt.startsWith('other:') && !/[dn]/.test(dt.slice(6))) return null;
    }

    if (kind === 'reply' && cfg.skipNoReply) {
      const senders = others.length ? others : emails;
      if (senders.every((e) => NO_REPLY.test(e.split('@')[0]))) return null;
    }

    const useH = days === 0 || hours < 24;
    return {
      key,
      kind,
      days,
      age: useH ? `${Math.max(1, Math.floor(hours))} gh` : `${days} din`,
      subject,
      sender: fromCell.textContent.trim().replace(/\s+/g, ' '),
      text: label(kind, days, hours),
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
        title: 'Nexus',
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
    if (msg.type === 'list') reply({ items, account: myEmail(), listOpen: !!view(), stats });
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
    setInterval(schedule, 5 * 60 * 1000); // samay ke saath ginti update ho
    schedule();
  }

  chrome.storage.local.get({ dismissed: {}, snoozed: {}, lastFrom: {}, learnedName: [] }, (s) => {
    lastFrom = s.lastFrom;
    learned = s.learnedName;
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
    if (changes.myNames) lastFrom = {}; // naam badla to purani jaanch bekaar
    // label ki bhasha / din badle to purane label dobara banein
    document.querySelectorAll('tr.zA').forEach(clear);
    schedule();
  });
})();
