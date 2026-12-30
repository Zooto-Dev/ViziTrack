// Settings ke default — content script aur popup dono yahi use karte hain.
globalThis.GNX_DEFAULTS = {
  enabled: true,
  replyDays: 3, // itne din purana received mail -> "Reply?"
  followDays: 5, // itne din purana sent mail -> "Follow up?"
  replyUnit: 'd', // 'd' = din, 'h' = ghante
  followUnit: 'd',
  vipUnit: 'd',
  maxDays: 30, // isse purane mails par nudge nahi
  redDays: 7, // itne din baad label laal ho jata hai
  vipDays: 1, // zaroori logon ke liye itne din me hi nudge
  vipList: '', // zaroori log: email ya domain, comma / nayi line se alag
  ignoreList: '', // in senders / subject shabdon par kabhi nudge nahi
  skipNoReply: true,
  skipUnread: false,
  lang: 'en', // 'en' ya 'hi'
  moveTop: false, // nudge wale mails ko list me upar lao
  notifyDaily: true, // din me ek baar desktop notification
  oneClick: true, // label par click -> reply box khol do
  snoozeDays: 2,
  followTemplate:
    'Hi,\n\nJust following up on my earlier email. Please let me know if there is any update.\n\nThanks',
};
