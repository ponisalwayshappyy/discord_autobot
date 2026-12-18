// Decides what a Discord message means. The bot is a relay, it never runs work itself:
//   - another bot tagging พ่อใหญ่, replying to it, or DMing it → queued for พ่อใหญ่ (no owner DM, no auto-answer)
//   - anyone else @mentioning the bot in the server → notify the owner by DM (index.js also queues it for พ่อใหญ่)
//   - the owner's DMs, `!bigdaddy <text>`, or the owner @mentioning the bot → a command for พ่อใหญ่
//   - anyone else in the server (people or bots) tagging the owner directly, or replying to the owner's
//     message → queued for พ่อใหญ่ as work that reached the owner (no DM, no reaction: Discord already
//     pinged the owner). @everyone, @here and role tags don't count: "ถ้า mention all นี่ไม่ต้องไปดูนะ"
//     (the owner, 18 Dec 2026).
// Everything else is ignored, so team chat in shared channels is untouched.
import { parseBigdaddyCommand } from './bigdaddy.js';

export function stripMention(content, botId) {
  return String(content || '').replace(new RegExp(`<@!?${botId}>`, 'g'), ' ').replace(/[ \t]+/g, ' ').trim();
}

// True when the message tags พ่อใหญ่. Discord's mention list is not enough: a sender can post with
// pings switched off (allowed_mentions), and then the list is empty although the text holds <@id>.
// Vee's bot does that: its tag at 16:35 on 18 Dec 2026 had mentions [] and was dropped.
export function mentionsMe(content, mentionIds, botId) {
  if (mentionIds && typeof mentionIds.has === 'function' ? mentionIds.has(botId) : (mentionIds || []).includes(botId)) return true;
  return new RegExp(`<@!?${botId}>`).test(String(content || ''));
}

// Returns { kind: 'ignore' | 'help' | 'notify' | 'bigdaddy' | 'bot' | 'owner', text }.
//   'bot' = another bot talking to พ่อใหญ่ (work or small talk, the owner 18 Dec 2026): queued for
//   พ่อใหญ่ only, never answered automatically, so two bots can't loop on their own.
//   'owner' = someone else (person or bot) in the server addressing the owner: `toOwner` is true when
//   the message tags the owner's own user id or replies to the owner's message. A message that also
//   talks to พ่อใหญ่ keeps its older kind, so it reaches the inbox once.
export function routeMessage(content, { botId, isOwner, isBot = false, isSelf = false, isDM = false, mentioned = false, repliedToMe = false, toOwner = false, inScope = false, inBigdaddyChannel = false }) {
  if (isSelf) return { kind: 'ignore' };
  const raw = String(content || '').trim();
  const text = mentioned ? stripMention(raw, botId) : raw;

  if (isBot) {
    if (!isDM && !inScope) return { kind: 'ignore' };
    if (isDM || mentioned || repliedToMe) return { kind: 'bot', text };
    return toOwner ? { kind: 'owner', text: raw } : { kind: 'ignore' };
  }

  if (isDM) {
    if (!isOwner) return { kind: 'ignore' };
    if (text === '!help') return { kind: 'help' };
    const bd = parseBigdaddyCommand(text);
    return { kind: 'bigdaddy', text: bd ?? text };
  }
  if (!inScope) return { kind: 'ignore' };
  if (!isOwner) {
    if (mentioned) return { kind: 'notify', text };
    return toOwner ? { kind: 'owner', text: raw } : { kind: 'ignore' };
  }

  if (text === '!help') return { kind: 'help' };
  const bd = parseBigdaddyCommand(text, { inBigdaddyChannel });
  if (bd !== null) return { kind: 'bigdaddy', text: bd };
  if (mentioned) return { kind: 'bigdaddy', text };
  return { kind: 'ignore' };
}

// A bot stuck in a loop must not flood พ่อใหญ่'s inbox: at most `max` forwards per bot per window.
export function makeBotGate({ max = 30, windowMs = 10 * 60 * 1000, now = () => Date.now() } = {}) {
  const seen = new Map();
  return (id) => {
    const t = now();
    const recent = (seen.get(id) || []).filter((x) => t - x < windowMs);
    const ok = recent.length < max;
    if (ok) recent.push(t);
    seen.set(id, recent);
    return ok;
  };
}
