// Gmail Nudges — inbox / sent list ki har row par reminder lagata hai.
// Sab kuch browser ke andar hi hota hai; koi email data bahar nahi jata.
(() => {
  const DEFAULTS = {
    enabled: true,
    replyDays: 3, // itne din purana received mail -> "Reply?"
    followDays: 5, // itne din purana sent mail -> "Follow up?"
    maxDays: 30, // isse purane mails par nudge nahi
    skipNoReply: true, // no-reply / notification senders ko chhodo
    skipUnread: false, // unread mails par nudge mat dikhao
  };
  let cfg = { ...DEFAULTS };

  const DAY = 86400000;
  const NO_REPLY =
    /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply|mailer-daemon|postmaster|notifications?|newsletters?|alerts?|updates?|news|marketing|promotions?|offers?)\b/i;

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
      let a = +m[1];
      let b = +m[2];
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

  function nudgeFor(row, v, me) {
    if (cfg.skipUnread && row.classList.contains('zE')) return '';

    const dateEl = row.querySelector('td.xW span[title]');
    const ts = parseDate(dateEl && dateEl.getAttribute('title'));
    if (isNaN(ts)) return '';
    const days = daysAgo(ts);
    if (days > cfg.maxDays) return '';

    const fromCell = row.querySelector('.yW') || row;
    const people = [...fromCell.querySelectorAll('span[email]')];
    if (!people.length) return '';
    const last = people[people.length - 1];
    const lastEmail = (last.getAttribute('email') || '').toLowerCase();
    const lastIsMe =
      (me && lastEmail === me) || last.textContent.trim().toLowerCase() === 'me';

    // Sent folder me "To: ..." wali row = maine bheja, abhi tak jawab nahi aaya
    const sentNoReply = v === 'sent' && /^\s*To:/i.test(fromCell.textContent);

    if (lastIsMe || sentNoReply) {
      return days >= cfg.followDays ? `Sent ${days} days ago. Follow up?` : '';
    }
    if (v === 'inbox') {
      if (cfg.skipNoReply && NO_REPLY.test(lastEmail.split('@')[0])) return '';
      return days >= cfg.replyDays ? `Received ${days} days ago. Reply?` : '';
    }
    return '';
  }

  function clear(row) {
    const el = row.querySelector('.gnx-nudge');
    if (!el) return;
    el.parentNode.classList.remove('gnx-host');
    el.remove();
  }

  function scan() {
    const v = cfg.enabled ? view() : null;
    const me = myEmail();
    for (const row of document.querySelectorAll('tr.zA')) {
      const text = v ? nudgeFor(row, v, me) : '';
      if (!text) {
        clear(row);
        continue;
      }
      const host =
        row.querySelector('td.a4W .xS') ||
        row.querySelector('.xS') ||
        row.querySelector('td.a4W');
      if (!host) continue;
      let el = row.querySelector('.gnx-nudge');
      if (el && el.parentNode === host && el.textContent === text) continue;
      clear(row);
      el = document.createElement('span');
      el.className = 'gnx-nudge';
      el.textContent = text;
      host.classList.add('gnx-host');
      host.appendChild(el);
    }
  }

  let timer = 0;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(scan, 250);
  }

  function start() {
    new MutationObserver(schedule).observe(document.body, {
      childList: true,
      subtree: true,
    });
    window.addEventListener('hashchange', schedule);
    setInterval(schedule, 10 * 60 * 1000); // din badalne par count update ho
    schedule();
  }

  chrome.storage.sync.get(DEFAULTS, (saved) => {
    cfg = { ...DEFAULTS, ...saved };
    start();
  });
  chrome.storage.onChanged.addListener((changes) => {
    for (const k in changes) cfg[k] = changes[k].newValue;
    schedule();
  });
})();
