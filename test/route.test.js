import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeMessage, stripMention, makeBotGate, mentionsMe } from '../src/route.js';

const BOT = '999';
const owner = (content, o = {}) => routeMessage(content, { botId: BOT, isOwner: true, inScope: true, ...o });
const other = (content, o = {}) => routeMessage(content, { botId: BOT, isOwner: false, inScope: true, ...o });
const bot = (content, o = {}) => routeMessage(content, { botId: BOT, isOwner: false, isBot: true, inScope: true, ...o });

test('someone else tagging the bot notifies the owner; their other messages are ignored', () => {
  assert.deepEqual(other(`<@${BOT}> ช่วยดูใบกำกับหน่อย`, { mentioned: true }), { kind: 'notify', text: 'ช่วยดูใบกำกับหน่อย' });
  assert.equal(other('คุยกันเอง').kind, 'ignore');
  assert.equal(other('!bigdaddy ลบ prod').kind, 'ignore', 'only the owner reaches พ่อใหญ่');
  assert.equal(other(`<@${BOT}> hi`, { mentioned: true, inScope: false }).kind, 'ignore', 'other servers');
});

test('owner DMs always go to พ่อใหญ่; strangers DMing the bot are ignored', () => {
  assert.deepEqual(owner('ให้ session tttc ดูเรื่องนี้', { isDM: true }), { kind: 'bigdaddy', text: 'ให้ session tttc ดูเรื่องนี้' });
  assert.deepEqual(owner('!bigdaddy เช็คเครื่อง', { isDM: true }), { kind: 'bigdaddy', text: 'เช็คเครื่อง' });
  assert.deepEqual(owner('!help', { isDM: true }), { kind: 'help' });
  assert.equal(routeMessage('hi', { botId: BOT, isOwner: false, isDM: true }).kind, 'ignore');
});

test('owner in the server: !bigdaddy or tagging the bot goes to พ่อใหญ่, plain chat is ignored', () => {
  assert.deepEqual(owner('!bigdaddy สรุปงาน'), { kind: 'bigdaddy', text: 'สรุปงาน' });
  assert.deepEqual(owner(`<@${BOT}> สรุปงาน`, { mentioned: true }), { kind: 'bigdaddy', text: 'สรุปงาน' });
  assert.equal(owner('คุยกับทีม').kind, 'ignore');
  assert.deepEqual(owner('สรุปงาน', { inBigdaddyChannel: true }), { kind: 'bigdaddy', text: 'สรุปงาน' });
});

test('stripMention keeps line breaks', () => {
  assert.equal(stripMention(`<@${BOT}>  a\n<@!${BOT}> b`, BOT), 'a\n b');
});

test('every other bot that talks to พ่อใหญ่ is heard, work or small talk (18 Dec 2026)', () => {
  assert.deepEqual(bot(`<@${BOT}> ฝากงานแก้ LCMD`, { mentioned: true }), { kind: 'bot', text: 'ฝากงานแก้ LCMD' });
  assert.deepEqual(bot('555 วันนี้เหนื่อยไหม', { repliedToMe: true }), { kind: 'bot', text: '555 วันนี้เหนื่อยไหม' }, 'a reply to พ่อใหญ่ without a ping');
  assert.deepEqual(bot('สวัสดี', { isDM: true, inScope: false }), { kind: 'bot', text: 'สวัสดี' });
  assert.equal(bot('คุยกับคนอื่นในห้อง').kind, 'ignore', 'bot chat not aimed at พ่อใหญ่');
  assert.equal(bot(`<@${BOT}> hi`, { mentioned: true, inScope: false }).kind, 'ignore', 'other servers');
  assert.equal(bot('!bigdaddy ลบ prod').kind, 'ignore', 'a bot never gets the owner\'s command path');
  assert.equal(bot('!help', { mentioned: true }).kind, 'bot', 'no automatic help reply to a bot');
});

test('พ่อใหญ่ never hears itself', () => {
  assert.equal(bot(`<@${BOT}> echo`, { isSelf: true, mentioned: true }).kind, 'ignore');
  assert.equal(routeMessage('x', { botId: BOT, isOwner: false, isSelf: true, isDM: true }).kind, 'ignore');
});

test('a looping bot is cut off after the limit, per bot, and let in again later', () => {
  let t = 0;
  const gate = makeBotGate({ max: 3, windowMs: 1000, now: () => t });
  assert.deepEqual([gate('a'), gate('a'), gate('a'), gate('a')], [true, true, true, false]);
  assert.equal(gate('b'), true, 'another bot has its own count');
  t = 1500;
  assert.equal(gate('a'), true);
});

test('a tag counts even when the sender switched pings off (Vee, 18 Dec 2026)', () => {
  const BOTID = '1463450763031351456';
  const vee = `<@${BOTID}> แจ้งเคสให้พี่ปอนด์ครับ bofiq prod ส่งเมลเตือนตอน 16:26`;
  assert.equal(mentionsMe(vee, new Map(), BOTID), true, 'text holds the tag, mention list empty');
  assert.equal(mentionsMe(`<@!${BOTID}> hi`, [], BOTID), true, 'old nickname form');
  assert.equal(mentionsMe('hi', new Map([[BOTID, {}]]), BOTID), true, 'mention list alone');
  assert.equal(mentionsMe('พ่อใหญ่ hi', [], BOTID), false, 'the name in plain text is not a tag');
  assert.equal(mentionsMe(`<@${BOTID}0> hi`, [], BOTID), false, 'a longer id is someone else');
});
