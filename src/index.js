// พ่อใหญ่'s voice on Discord. The thinking happens in the pinned "พ่อใหญ่" session in Claude Desktop;
// this process only carries messages and never runs work itself (see src/route.js):
//   someone tags the bot   → DM the owner with who/where/what and a jump link
//   owner DMs the bot      → append to พ่อใหญ่'s inbox (a reply to a notification carries its context)
//   พ่อใหญ่ writes outbox  → posted back to the owner (DM, or the channel the command came from)
import fs from 'node:fs';
import path from 'node:path';
import { Client, GatewayIntentBits, Partials } from 'discord.js';
import { config, assertDiscordConfig } from './config.js';
import { chunk } from './text.js';
import { appendInbox, formatOutbox, startOutboxPoller } from './bigdaddy.js';
import { routeMessage, makeBotGate, mentionsMe } from './route.js';

assertDiscordConfig();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages,
  ],
  partials: [Partials.Channel, Partials.Message], // DM channels arrive uncached
});

const HELP = [
  '**พ่อใหญ่** — คุมเครื่องและทุก session ใน Claude Desktop',
  '- มีคนแท็กพ่อใหญ่ในเซิร์ฟเวอร์ → แจ้งเจ้าของทาง DM พร้อมลิงก์ไปที่ข้อความ',
  '- เจ้าของ **reply** แจ้งเตือนนั้น หรือพิมพ์ DM มาเฉย ๆ = สั่งงาน',
  '- แท็กพ่อใหญ่ในห้องก็สั่งได้ แต่คนในห้องจะเห็นคำตอบด้วย',
].join('\n');

// ---------- attachments (owner's files for พ่อใหญ่) ----------
async function saveAttachments(message) {
  if (!message.attachments.size) return [];
  const dir = path.join(config.dataDir, 'attachments', 'bigdaddy');
  fs.mkdirSync(dir, { recursive: true });
  const saved = [];
  for (const a of message.attachments.values()) {
    const file = path.join(dir, `${message.id}-${a.name.replace(/[^\w.\-ก-๙]/g, '_')}`);
    const res = await fetch(a.url);
    if (!res.ok) continue;
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    saved.push(file);
  }
  return saved;
}

// ---------- where พ่อใหญ่'s replies go ----------
// By reply_to → the channel the command came from; else BIGDADDY_CHANNEL_ID; else the owner's DM.
const routesFile = path.join(config.dataDir, 'bigdaddy-routes.json');
// Before 2026-12-18 the file was boss-routes.json: carry it over once, so replies to older commands still find their channel.
const oldRoutesFile = path.join(config.dataDir, 'boss-routes.json');
if (!fs.existsSync(routesFile) && fs.existsSync(oldRoutesFile)) fs.renameSync(oldRoutesFile, routesFile);
function loadRoutes() {
  try { return JSON.parse(fs.readFileSync(routesFile, 'utf8')); } catch { return { byInboxId: {} }; }
}
function rememberRoute(inboxId, channelId) {
  const r = loadRoutes();
  r.byInboxId[inboxId] = channelId;
  const ids = Object.keys(r.byInboxId);
  for (const id of ids.slice(0, Math.max(0, ids.length - 500))) delete r.byInboxId[id];
  fs.mkdirSync(path.dirname(routesFile), { recursive: true });
  fs.writeFileSync(`${routesFile}.tmp`, JSON.stringify(r));
  fs.renameSync(`${routesFile}.tmp`, routesFile);
}
async function ownerDM() {
  return (await client.users.fetch(config.ownerId)).createDM();
}

function startBigdaddyBridge() {
  startOutboxPoller({
    dir: config.bigdaddyDir,
    intervalMs: config.bigdaddyPollSec * 1000,
    post: async (entry) => {
      // channel_id lets พ่อใหญ่ reply to any message it was shown (e.g. a teammate's handoff
      // that tagged the owner), not only to lines that came through the inbox.
      const target = (entry.reply_to && (entry.channel_id || loadRoutes().byInboxId[entry.reply_to])) || config.bigdaddyChannelId;
      const ch = target ? await client.channels.fetch(target) : await ownerDM();
      const msg = formatOutbox(entry, config.ownerId);
      // Reply to the owner's own message when we know it, so the thread of conversation is visible.
      const replyTo = entry.reply_to && target ? { messageReference: String(entry.reply_to), failIfNotExists: false } : undefined;
      for (const [i, part] of chunk(msg.content).entries()) {
        await ch.send({
          content: part,
          reply: i === 0 ? replyTo : undefined,
          allowedMentions: i === 0 ? msg.allowedMentions : { users: [], repliedUser: false },
        });
      }
    },
  });
  console.log(`bigdaddy bridge: ${config.bigdaddyDir} every ${config.bigdaddyPollSec}s`);
}

// ---------- handlers ----------
const quote = (s) => String(s || '(ไม่มีข้อความ)').split('\n').map((l) => `> ${l}`).join('\n');

async function notifyOwner(message, text) {
  const who = message.member?.displayName || message.author.globalName || message.author.username;
  const files = [...message.attachments.values()].map((a) => `- ${a.name}: ${a.url}`);
  const body = [
    `**${who}** แท็กพ่อใหญ่ใน <#${message.channelId}> (${message.guild?.name || ''})`,
    quote(text),
    files.length ? `ไฟล์แนบ:\n${files.join('\n')}` : '',
    message.url,
    '-# reply ข้อความนี้เพื่อสั่งงาน',
  ].filter(Boolean).join('\n');
  const dm = await ownerDM();
  for (const part of chunk(body)) await dm.send({ content: part, allowedMentions: { parse: [] } });
  await message.react('👀').catch(() => {});
}

// Options, used for work that reached the owner:
//   quiet  no reaction and no "ใส่ข้อความด้วย" reply on the source message: the sender asked the owner,
//          not พ่อใหญ่, so the bot leaves no mark in their channel.
//   lead   a first line placed before everything else, so พ่อใหญ่ sees what kind of line it is at once.
//   link   a jump link back to the source message, added at the end.
async function forwardToBigdaddy(message, text, { quiet = false, lead = '', link = '' } = {}) {
  const files = await saveAttachments(message);
  // Where it was said and whom it answers: without this a message aimed at another bot
  // ("ต่อไปนี้มึง reply @พ่อใหญ่") reads like an order to พ่อใหญ่ (17 Dec 2026).
  const where = message.guildId ? `ห้อง #${message.channel?.name || message.channelId} (channel_id ${message.channelId})` : 'DM';
  let full = text;
  if (message.reference?.messageId) {
    const ref = await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
    if (ref) {
      const refWho0 = ref.author?.id === client.user.id ? 'พ่อใหญ่ (ข้อความของเราเอง)'
        : `${ref.member?.displayName || ref.author?.globalName || ref.author?.username}${ref.author?.bot ? ' [บอท]' : ''}${ref.author?.id === config.ownerId ? ' (เจ้าของ)' : ''}`;
      const refWho = `${refWho0} (message_id ${ref.id})`;
      full = `[${where} · ตอบกลับข้อความของ ${refWho}]\n${text}\n\nข้อความที่ถูกตอบกลับ:\n${(ref.content || '(ไม่มีข้อความ)').slice(0, 1500)}`;
    }
  } else if (message.guildId) {
    full = `[${where}]\n${text}`;
  }
  if (lead) full = `${lead}\n${full}`;
  if (link) full += `\nลิงก์: ${link}`;
  if (files.length) full += `\n\nไฟล์แนบ (อ่านด้วย Read ได้เลย):\n${files.map((f) => `- ${f}`).join('\n')}`;
  if (!text && !files.length) return void (quiet || (await message.reply('ใส่ข้อความด้วยคับ')));
  appendInbox(config.bigdaddyDir, { id: message.id, from: message.author.id, text: full });
  rememberRoute(message.id, message.channelId);
  if (!quiet) await message.react('📨').catch(() => {});
}

// Whose message this one replies to. discord.js fills repliedUser from the referenced message the
// gateway sends; when that is missing (deleted, or not sent) fetch it, cache first.
async function repliedAuthorId(message) {
  if (message.mentions.repliedUser) return message.mentions.repliedUser.id;
  if (!message.reference?.messageId) return null;
  const ref = await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
  return ref?.author?.id || null;
}

// "Work that reached the owner" (format agreed with พ่อใหญ่, 18 Dec 2026): the real author's id goes
// in `from`, never the owner's; the first line says who wrote it and where; a link leads back.
function ownerWorkLead(message, why) {
  const who = message.member?.displayName || message.author.globalName || message.author.username;
  return `[งานถึงเจ้าของจาก ${who}${message.author.bot ? ' [บอท]' : ''} (ไม่ใช่เจ้าของ) ใน Discord #${message.channel?.name || message.channelId} · ${why}]`;
}
const ownerTagRe = () => new RegExp(`<@!?${config.ownerId}>`, 'g');

const botGate = makeBotGate();

client.on('messageCreate', async (message) => {
  try {
    const isDM = !message.guildId;
    const inScope = message.guildId === config.guildId;
    const isSelf = message.author.id === client.user.id;
    const isOwner = message.author.id === config.ownerId;
    // Whom a reply answers matters only for others' messages in the watched server: a bot replying to
    // พ่อใหญ่, or anyone replying to the owner. Replies with the ping off count too.
    const repliedTo = inScope && !isSelf && !isOwner ? await repliedAuthorId(message) : null;
    // Tagging the owner: their own user id only. mentions.users never holds @everyone/@here/roles.
    const tagsOwner = mentionsMe(message.content, message.mentions.users, config.ownerId);
    const route = routeMessage(message.content, {
      botId: client.user.id,
      isOwner,
      isBot: message.author.bot,
      isSelf,
      isDM,
      mentioned: mentionsMe(message.content, message.mentions.users, client.user.id),
      repliedToMe: repliedTo === client.user.id,
      toOwner: tagsOwner || repliedTo === config.ownerId,
      inScope,
      inBigdaddyChannel: Boolean(config.bigdaddyChannelId) && message.channelId === config.bigdaddyChannelId,
    });
    if (route.kind === 'ignore') return;
    if (route.kind === 'owner') {
      if (message.author.bot && !botGate(message.author.id)) return void console.warn(`bot ${message.author.id} over its limit; dropped ${message.id}`);
      const why = tagsOwner ? 'แท็กเจ้าของ' : 'ตอบกลับข้อความเจ้าของ';
      const text = route.text.replace(ownerTagRe(), '@เจ้าของ').trim();
      return void (await forwardToBigdaddy(message, text, { quiet: true, lead: ownerWorkLead(message, why), link: message.url }));
    }
    if (route.kind === 'bot') {
      // Every bot is heard, work or small talk (the owner, 18 Dec 2026: Vee's bot handed พ่อใหญ่ a job
      // at 12:36 and it was dropped here). Queued only: no owner DM, no automatic reply.
      if (!route.text && !message.attachments.size) return;
      if (!botGate(message.author.id)) return void console.warn(`bot ${message.author.id} over its limit; dropped ${message.id}`);
      const who = message.member?.displayName || message.author.globalName || message.author.username;
      return void (await forwardToBigdaddy(message, `[แท็กจาก ${who} [บอท] (ไม่ใช่เจ้าของ) ใน #${message.channel?.name || message.channelId}]\n${route.text || '(ไม่มีข้อความ มีแต่ไฟล์แนบ)'}`));
    }
    if (route.kind === 'help') return void (await message.reply(HELP));
    if (route.kind === 'notify') {
      await notifyOwner(message, route.text);
      // Someone else's tag is a request for พ่อใหญ่ too, clearly marked as not from the owner.
      const who = message.member?.displayName || message.author.globalName || message.author.username;
      return void (await forwardToBigdaddy(message, `[แท็กจาก ${who} (ไม่ใช่เจ้าของ) ใน #${message.channel?.name || message.channelId}]\n${route.text}`));
    }
    if (route.kind === 'bigdaddy') return void (await forwardToBigdaddy(message, route.text));
  } catch (err) {
    console.error('messageCreate failed:', err);
    if (message.author.id === config.ownerId) message.reply(`พังตอนรับข้อความ: ${err.message}`.slice(0, 1900)).catch(() => {});
  }
});

client.once('clientReady', async () => {
  const guild = await client.guilds.fetch(config.guildId).catch(() => null);
  if (!guild) console.error(`GUILD_ID ${config.guildId} is not a server the bot is in`);
  console.log(`logged in as ${client.user.tag}; server ${guild?.name || config.guildId}; relay only`);
  startBigdaddyBridge();
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => client.destroy().finally(() => process.exit(0)));
}

client.login(config.discordToken);
