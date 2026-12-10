require("dotenv").config();
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const {
  Client, GatewayIntentBits, Partials, Events,
  EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder,
  ChannelSelectMenuBuilder, ChannelType,
  ButtonBuilder, ButtonStyle, PermissionFlagsBits,
  AttachmentBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
  REST, Routes, SlashCommandBuilder, MessageFlags
} = require("discord.js");

for (const key of ["DISCORD_TOKEN", "CLIENT_ID", "GUILD_ID"]) {
  if (!process.env[key]) {
    console.error(`กรุณากำหนด ${key} ในไฟล์ .env`);
    process.exit(1);
  }
}

const DATA_FILE = path.join(__dirname, "data.json");
function loadData() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, "utf8")); }
  catch { return {}; }
}
const data = loadData();
function saveData() {
  try {
    const tmp = `${DATA_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, DATA_FILE);
  } catch (error) { console.error("บันทึก data.json ไม่สำเร็จ:", error); }
}
function guildData(guildId) {
  data[guildId] ||= { nextTicketNumber: 1, settings: {} };
  data[guildId].settings ||= {};
  const st = data[guildId].settings;
  if (!Array.isArray(st.supportRoleIds)) st.supportRoleIds = [];
  if (st.supportRoleId) { // ย้ายค่ายศเดี่ยวแบบเก่าเข้ารายการใหม่
    if (!st.supportRoleIds.includes(st.supportRoleId)) st.supportRoleIds.push(st.supportRoleId);
    delete st.supportRoleId;
  }
  data[guildId].nextTicketNumber ||= 1;
  return data[guildId];
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
  partials: [Partials.Channel]
});

const TYPES = {
  purchase: { label: "ติดต่อซื้อของ", emoji: "🛒", description: "ติดต่อสั่งซื้อสินค้าหรือบริการ" },
  problem: { label: "ติดต่อแจ้งปัญหา", emoji: "⚠️", description: "แจ้งปัญหาการใช้งานต่างๆ" },
  admin: { label: "ติดต่อแอดมิน", emoji: "👑", description: "สอบถามแอดมิน" }
};
const drafts = new Map();

function makePanelEmbed(config = {}) {
  const embed = new EmbedBuilder();
  embed.setColor(config.color != null ? config.color : 0x5865F2);
  if (config.title) embed.setTitle(config.title);
  if (config.description) embed.setDescription(config.description);
  if (config.image) embed.setImage(config.image);
  if (config.footer || config.footerImage) {
    embed.setFooter({ text: config.footer || "\u200b", ...(config.footerImage ? { iconURL: config.footerImage } : {}) });
  }
  return embed;
}

function isValidUrl(value) {
  try { return ["http:", "https:"].includes(new URL(value).protocol); } catch { return false; }
}
function validateConfig(c) {
  if (c.image && !isValidUrl(c.image)) return "URL รูปภาพหลักไม่ถูกต้อง (ต้องขึ้นต้นด้วย http:// หรือ https://)";
  if (c.footerImage && !isValidUrl(c.footerImage)) return "URL รูป Footer ไม่ถูกต้อง (ต้องขึ้นต้นด้วย http:// หรือ https://)";
  if (!c.title && !c.description && !c.image && !c.footer && !c.footerImage) return "กรุณาใส่ข้อมูล Embed อย่างน้อย 1 อย่าง";
  return null;
}

function panelComponents() {
  const menu = new StringSelectMenuBuilder()
    .setCustomId("ticket:create")
    .setPlaceholder("กดเลือกเพื่อเปิดตั๋ว")
    .addOptions(
      ...Object.entries(TYPES).map(([value, item]) => ({ label: item.label, value, description: item.description, emoji: item.emoji })),
      { label: "ล้างตัวเลือก", value: "clear", description: "ยกเลิกการเลือก", emoji: "❌" }
    );
  return [new ActionRowBuilder().addComponents(menu)];
}

function previewButtons(id) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`setup:confirm:${id}`).setLabel("ยืนยัน").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`setup:edit:${id}`).setLabel("แก้ไข").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`setup:cancel:${id}`).setLabel("ยกเลิก").setStyle(ButtonStyle.Danger)
  )];
}

function makeEditModal(id, config = {}) {
  const modal = new ModalBuilder().setCustomId(`setup:modal:${id}`).setTitle("แก้ไข Embed Ticket");
  const fields = [
    ["title", "Title", "หัวข้อ Embed", config.title],
    ["description", "Description", "รายละเอียด Embed", config.description],
    ["image", "Image URL", "URL รูปภาพหลัก", config.image],
    ["color", "สี Embed (Hex)", "ตัวอย่าง #5865F2", config.color != null ? `#${config.color.toString(16).padStart(6, "0")}` : ""],
    ["footer", "Footer", "ข้อความ Footer", config.footer]
  ];
  for (const [key, label, placeholder, value] of fields) {
    const input = new TextInputBuilder()
      .setCustomId(key).setLabel(label).setStyle(key === "description" ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(false).setMaxLength(key === "description" ? 4000 : key === "footer" ? 2048 : key === "title" ? 256 : 500)
      .setPlaceholder(placeholder);
    if (value) input.setValue(String(value).slice(0, key === "description" ? 4000 : key === "footer" ? 2048 : 500));
    modal.addComponents(new ActionRowBuilder().addComponents(input));
  }
  return modal;
}

async function sendLog(guild, description, file = null) {
  const logId = guildData(guild.id).settings.logChannelId;
  if (!logId) return;
  const channel = await guild.channels.fetch(logId).catch(() => null);
  if (!channel || !channel.isTextBased()) return;
  const embed = new EmbedBuilder().setColor(0x5865F2).setDescription(description).setTimestamp();
  await channel.send({ embeds: [embed], files: file ? [file] : [] }).catch(console.error);
}

function getTicketInfo(channel) {
  if (!channel?.topic) return null;
  const match = channel.topic.match(/ticket-owner:(\d+)\s+ticket-type:(\w+)\s+ticket-claimed:(\d+|none)/);
  if (!match) return null;
  return { ownerId: match[1], type: match[2], claimedBy: match[3] === "none" ? null : match[3] };
}

function ticketControls(closed = false) {
  const row = new ActionRowBuilder();
  if (!closed) row.addComponents(
    new ButtonBuilder().setCustomId("ticket:close").setLabel("ปิด Ticket").setStyle(ButtonStyle.Secondary)
  );
  else row.addComponents(new ButtonBuilder().setCustomId("ticket:delete").setLabel("ลบห้อง Ticket").setEmoji("🗑️").setStyle(ButtonStyle.Danger));
  return [row];
}

async function makeTranscript(channel) {
  const all = [];
  let before;
  while (all.length < 1000) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => null);
    if (!batch || batch.size === 0) break;
    all.push(...batch.values()); before = batch.last().id;
    if (batch.size < 100) break;
  }
  all.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  const lines = all.map(m => {
    const time = new Date(m.createdTimestamp).toLocaleString("th-TH", { timeZone: "Asia/Bangkok" });
    const content = (m.content || "").replace(/\r?\n/g, " ");
    const attachments = [...m.attachments.values()].map(a => a.url).join(" ");
    return `[${time}] ${m.author.tag}: ${content}${attachments ? " | ไฟล์แนบ: " + attachments : ""}`;
  });
  const body = `Transcript: #${channel.name}\nServer: ${channel.guild.name}\n\n${lines.join("\n") || "ไม่มีข้อความ"}`;
  return new AttachmentBuilder(Buffer.from(body, "utf8"), { name: `${channel.name}-transcript.txt` });
}

function isStaff(interaction, settings) {
  return Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels) ||
    settings.supportRoleIds.some(id => interaction.member?.roles?.cache?.has(id)));
}

client.once(Events.ClientReady, async readyClient => {
  console.log(`เข้าสู่ระบบแล้ว: ${readyClient.user.tag}`);
  await registerCommands().catch(() => {});
});

client.on(Events.Error, error => console.error("Client error:", error));
client.on(Events.ShardError, error => console.error("Shard error:", error));
process.on("unhandledRejection", error => console.error("Unhandled rejection:", error));
process.on("uncaughtException", error => console.error("Uncaught exception:", error));

setInterval(() => {
  const limit = Date.now() - 30 * 60 * 1000;
  for (const [id] of drafts) {
    if (Number(id.split("-").pop()) < limit) drafts.delete(id);
  }
}, 10 * 60 * 1000).unref();

const MAX_SUPPORT_ROLES = 10;
const creatingTickets = new Set();
const closingChannels = new Set();
const ticketCooldown = new Map();
const lastAction = new Map();
const msgLog = new Map();
const ACTION_COOLDOWN_MS = 1500;
const TICKET_COOLDOWN_MS = 60 * 1000;
const FLOOD_MAX = 5, FLOOD_WINDOW_MS = 8000, MAX_MENTIONS = 5;
const withTimeout = (promise, ms) => Promise.race([promise, new Promise(resolve => setTimeout(() => resolve(null), ms))]);

setInterval(() => {
  const now = Date.now();
  for (const [id, t] of lastAction) if (now - t > 60 * 1000) lastAction.delete(id);
  for (const [id, t] of ticketCooldown) if (now - t > TICKET_COOLDOWN_MS) ticketCooldown.delete(id);
  for (const [id, rec] of msgLog) if (now - rec.last > 5 * 60 * 1000) msgLog.delete(id);
}, 5 * 60 * 1000).unref();

client.on(Events.MessageCreate, async message => {
  try {
    if (!message.guild || message.author.bot || !message.member) return;
    if (!getTicketInfo(message.channel)) return;
    const settings = guildData(message.guild.id).settings;
    if (message.member.permissions.has(PermissionFlagsBits.ManageChannels) ||
      settings.supportRoleIds.some(id => message.member.roles.cache.has(id))) return;

    const now = Date.now();
    const rec = msgLog.get(message.author.id) || { times: [], strikes: 0, last: now };
    if (now - rec.last > 5 * 60 * 1000) rec.strikes = 0;
    rec.times = rec.times.filter(t => now - t < FLOOD_WINDOW_MS);
    rec.times.push(now); rec.last = now;
    msgLog.set(message.author.id, rec);

    const mentionCount = message.mentions.users.size + message.mentions.roles.size;
    const flood = rec.times.length > FLOOD_MAX;
    const mentionSpam = mentionCount > MAX_MENTIONS || message.mentions.everyone;
    if (!flood && !mentionSpam) return;

    await message.delete().catch(() => {});
    rec.strikes++;
    if (rec.strikes === 1) {
      const warn = await message.channel.send({ content: `${message.author} กรุณาอย่าพิมพ์รัวหรือแท็กจำนวนมาก`, allowedMentions: { users: [message.author.id] } }).catch(() => null);
      if (warn) setTimeout(() => warn.delete().catch(() => {}), 5000);
    } else if (rec.strikes >= 3) {
      rec.strikes = 0; rec.times = [];
      await message.member.timeout(10 * 60 * 1000, "สแปมในห้อง Ticket").catch(() => {});
      await sendLog(message.guild, ` **สแปมในห้อง Ticket**\nผู้ใช้: ${message.author} (\`${message.author.id}\`)\nห้อง: ${message.channel}\nดำเนินการ: Timeout 10 นาที`);
    }
  } catch (error) { console.error("MessageCreate error:", error); }
});

client.on(Events.InteractionCreate, async interaction => {
  try {
    if (!interaction.guild) {
      if (interaction.isRepliable()) return interaction.reply({ content: "ใช้งานได้เฉพาะในเซิร์ฟเวอร์เท่านั้น", flags: MessageFlags.Ephemeral });
      return;
    }
    if ((interaction.isChatInputCommand() || interaction.isButton() || interaction.isAnySelectMenu()) &&
      !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      const now = Date.now();
      if (now - (lastAction.get(interaction.user.id) || 0) < ACTION_COOLDOWN_MS) {
        return interaction.reply({ content: "กดเร็วเกินไป กรุณารอสักครู่แล้วลองใหม่", flags: MessageFlags.Ephemeral });
      }
      lastAction.set(interaction.user.id, now);
    }
    if (interaction.isChatInputCommand()) {
      const store = guildData(interaction.guildId);
      if (interaction.commandName === "set") {
        const group = interaction.options.getSubcommandGroup(false);
        const sub = interaction.options.getSubcommand();
        if (!group && sub === "category") {
          const channel = interaction.options.getChannel("channel", true);
          store.settings.categoryId = channel.id; saveData();
          return interaction.reply({ content: `ตั้งหมวดหมู่ Ticket เป็น ${channel} เรียบร้อยแล้ว`, flags: MessageFlags.Ephemeral });
        }
        if (group === "role") {
          const list = store.settings.supportRoleIds;
          if (sub === "tickets") {
            const roles = ["role", "role2", "role3", "role4", "role5"].map(n => interaction.options.getRole(n)).filter(Boolean);
            const added = [], skipped = [];
            for (const r of roles) {
              if (r.id === interaction.guildId || list.includes(r.id) || added.includes(r.id) || list.length + added.length >= MAX_SUPPORT_ROLES) skipped.push(r.id);
              else added.push(r.id);
            }
            list.push(...added); saveData();
            const fmt = ids => ids.map(id => `<@&${id}>`).join(" ");
            return interaction.reply({
              content: `${added.length ? `เพิ่ม Role แอดมิน Ticket: ${fmt(added)}\n` : ""}${skipped.length ? `ข้าม (มีอยู่แล้ว/@everyone/เกิน ${MAX_SUPPORT_ROLES} ยศ): ${fmt(skipped)}\n` : ""}Role ทั้งหมดตอนนี้: ${list.length ? fmt(list) : "ไม่มี"}`,
              flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] }
            });
          }
          if (sub === "remove") {
            const role = interaction.options.getRole("role", true);
            if (!list.includes(role.id)) return interaction.reply({ content: "Role นี้ไม่ได้อยู่ในรายการแอดมิน Ticket", flags: MessageFlags.Ephemeral });
            list.splice(list.indexOf(role.id), 1); saveData();
            return interaction.reply({ content: `ลบ <@&${role.id}> ออกจาก Role แอดมิน Ticket แล้ว`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
          }
          if (sub === "list") {
            return interaction.reply({ content: list.length ? `Role แอดมิน Ticket: ${list.map(id => `<@&${id}>`).join(" ")}` : "ยังไม่ได้ตั้ง Role แอดมิน Ticket", flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
          }
        }
        if (group === "log" && sub === "tickets") {
          const channel = interaction.options.getChannel("channel", true);
          store.settings.logChannelId = channel.id; saveData();
          return interaction.reply({ content: `ตั้งห้อง Log เป็น ${channel} เรียบร้อยแล้ว`, flags: MessageFlags.Ephemeral });
        }
        return interaction.reply({ content: "ไม่รู้จักคำสั่งนี้ กรุณาลองใหม่อีกครั้ง", flags: MessageFlags.Ephemeral });
      }

      if (interaction.commandName === "setup" && interaction.options.getSubcommand() === "tickets") {
        const config = {
          title: interaction.options.getString("title"),
          description: interaction.options.getString("description"),
          image: interaction.options.getString("image"),
          color: interaction.options.getString("color") ? Number.parseInt(interaction.options.getString("color").replace(/^#/, ""), 16) : null,
          footer: interaction.options.getString("footer"),
          footerImage: interaction.options.getString("footer_image")
        };
        if (config.color !== null && (!/^[0-9a-fA-F]{6}$/.test(interaction.options.getString("color").replace(/^#/, "")))) {
          return interaction.reply({ content: "สีไม่ถูกต้อง กรุณาใช้ Hex 6 หลัก เช่น #5865F2", flags: MessageFlags.Ephemeral });
        }
        const configError = validateConfig(config);
        if (configError) return interaction.reply({ content: configError, flags: MessageFlags.Ephemeral });
        const id = `${interaction.user.id}-${Date.now()}`;
        drafts.set(id, { guildId: interaction.guildId, userId: interaction.user.id, config });
        return interaction.reply({ content: "**ตัวอย่าง Embed Ticket** — ตรวจสอบก่อนยืนยัน", embeds: [makePanelEmbed(config)], components: previewButtons(id), flags: MessageFlags.Ephemeral });
      }
    }

    if (interaction.isButton() && interaction.customId.startsWith("setup:")) {
      const [, action, id] = interaction.customId.split(":");
      const draft = drafts.get(id);
      if (!draft || draft.userId !== interaction.user.id || draft.guildId !== interaction.guildId) {
        return interaction.reply({ content: "ไม่พบการตั้งค่านี้ หรือคุณไม่ใช่ผู้เริ่มตั้งค่า", flags: MessageFlags.Ephemeral });
      }
      if (action === "cancel") {
        drafts.delete(id);
        return interaction.update({ content: "ยกเลิกการตั้งค่า Panel แล้ว", embeds: [], components: [] });
      }
      if (action === "edit") return interaction.showModal(makeEditModal(id, draft.config));
      if (action === "confirm") {
        const picker = new ChannelSelectMenuBuilder()
          .setCustomId(`setup:channel:${id}`)
          .setPlaceholder("เลือกห้องที่จะส่ง Ticket Panel")
          .setChannelTypes(ChannelType.GuildText)
          .setMinValues(1).setMaxValues(1);
        return interaction.update({ content: "เลือกห้องที่ต้องการส่ง Panel:", embeds: [makePanelEmbed(draft.config)], components: [new ActionRowBuilder().addComponents(picker)] });
      }
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith("setup:modal:")) {
      const id = interaction.customId.split(":")[2];
      const draft = drafts.get(id);
      if (!draft || draft.userId !== interaction.user.id) return interaction.reply({ content: "หมดเวลาการแก้ไข กรุณาใช้ /setup tickets ใหม่", flags: MessageFlags.Ephemeral });
      const title = interaction.fields.getTextInputValue("title").trim();
      const description = interaction.fields.getTextInputValue("description").trim();
      const image = interaction.fields.getTextInputValue("image").trim();
      const colorText = interaction.fields.getTextInputValue("color").trim().replace(/^#/, "");
      const footer = interaction.fields.getTextInputValue("footer").trim();
      if (colorText && !/^[0-9a-fA-F]{6}$/.test(colorText)) return interaction.reply({ content: "สีไม่ถูกต้อง ใช้ Hex 6 หลัก เช่น #5865F2", flags: MessageFlags.Ephemeral });
      const newConfig = {
        title: title || null, description: description || null, image: image || null,
        color: colorText ? Number.parseInt(colorText, 16) : null,
        footer: footer || null, footerImage: draft.config.footerImage || null
      };
      const modalError = validateConfig(newConfig);
      if (modalError) return interaction.reply({ content: modalError, flags: MessageFlags.Ephemeral });
      draft.config = newConfig;
      return interaction.reply({ content: "แก้ไขแล้ว นี่คือตัวอย่าง Embed ใหม่", embeds: [makePanelEmbed(draft.config)], components: previewButtons(id), flags: MessageFlags.Ephemeral });
    }

    if (interaction.isChannelSelectMenu() && interaction.customId.startsWith("setup:channel:")) {
      const id = interaction.customId.split(":")[2];
      const draft = drafts.get(id);
      if (!draft || draft.userId !== interaction.user.id) return interaction.reply({ content: "ไม่พบการตั้งค่านี้", flags: MessageFlags.Ephemeral });
      const channel = await interaction.guild.channels.fetch(interaction.values[0]).catch(() => null);
      if (!channel || channel.type !== ChannelType.GuildText) return interaction.reply({ content: "กรุณาเลือกห้องข้อความที่ถูกต้อง", flags: MessageFlags.Ephemeral });
      await channel.send({ embeds: [makePanelEmbed(draft.config)], components: panelComponents() });
      guildData(interaction.guildId).settings.panel = draft.config;
      saveData(); drafts.delete(id);
      return interaction.update({ content: `ส่ง Ticket Panel ไปที่ ${channel} เรียบร้อยแล้ว`, embeds: [], components: [] });
    }

    if (interaction.isStringSelectMenu() && interaction.customId === "ticket:create") {
      const selected = interaction.values[0];
      if (selected === "clear") return interaction.update({ components: panelComponents() });
      const type = TYPES[selected];
      if (!type) return interaction.reply({ content: "ไม่พบประเภท Ticket นี้", flags: MessageFlags.Ephemeral });
      const store = guildData(interaction.guildId);
      const settings = store.settings;
      if (creatingTickets.has(interaction.user.id)) return interaction.reply({ content: "กำลังสร้าง Ticket ให้คุณอยู่ กรุณารอสักครู่", flags: MessageFlags.Ephemeral });
      const openTickets = interaction.guild.channels.cache.filter(ch => getTicketInfo(ch)?.ownerId === interaction.user.id && ch.type === ChannelType.GuildText && !ch.name.startsWith("closed-"));
      if (openTickets.size >= 1) return interaction.reply({ content: "คุณมี Ticket ที่ยังเปิดอยู่แล้ว จำกัดได้ 1 Ticket ต่อคน", flags: MessageFlags.Ephemeral });
      const cooldownLeft = TICKET_COOLDOWN_MS - (Date.now() - (ticketCooldown.get(interaction.user.id) || 0));
      if (cooldownLeft > 0) return interaction.reply({ content: `กรุณารออีก ${Math.ceil(cooldownLeft / 1000)} วินาที ก่อนเปิด Ticket ใหม่`, flags: MessageFlags.Ephemeral });
      const me = interaction.guild.members.me;
      if (!me?.permissions.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageChannels])) {
        return interaction.reply({ content: "บอทไม่มีสิทธิ์จัดการห้อง กรุณาแจ้งหัวดิส", flags: MessageFlags.Ephemeral });
      }
      creatingTickets.add(interaction.user.id);
      try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const categoryId = settings.categoryId || null;
      if (categoryId) {
        const category = await interaction.guild.channels.fetch(categoryId).catch(() => null);
        if (!category || category.type !== ChannelType.GuildCategory) return interaction.editReply({ content: "หมวดหมู่ Ticket ไม่ถูกต้อง กรุณาแจ้งหัวดิส" });
      }
      const ticketNumber = store.nextTicketNumber++;
      saveData();
      const supportRoleIds = settings.supportRoleIds.filter(id => interaction.guild.roles.cache.has(id)); // ข้ามยศที่ถูกลบไปแล้ว
      const channelName = `MUMU-Tickets ${String(ticketNumber).padStart(2, "0")}`;
      const channel = await interaction.guild.channels.create({
        name: channelName,
        type: ChannelType.GuildText,
        parent: categoryId || undefined,
        topic: `ticket-owner:${interaction.user.id} ticket-type:${selected} ticket-claimed:none`,
        permissionOverwrites: [
          { id: interaction.guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
          { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] },
          { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageMessages] },
          ...supportRoleIds.map(id => ({ id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageMessages] }))
        ]
      });
      const embed = new EmbedBuilder().setColor(0x5865F2)
        .setTitle(`${type.emoji} ${type.label}`)
        .setDescription(`สวัสดี ${interaction.user}\nรอแอดมิน หรือ owner มาตอบ ถ้ากดเล่นโดนหมดเวลา7วัน`)
        .addFields(
          { name: "ผู้เปิด Ticket", value: `${interaction.user}`, inline: true },
          { name: "ประเภท", value: type.label, inline: true },
        ).setTimestamp();
      await channel.send({
        content: `${interaction.user}${supportRoleIds.map(id => ` <@&${id}>`).join("")}`,
        embeds: [embed], components: ticketControls(false),
        allowedMentions: { users: [interaction.user.id], roles: supportRoleIds }
      });
      ticketCooldown.set(interaction.user.id, Date.now());
      await sendLog(interaction.guild, ` **เปิด Ticket**\nผู้เปิด: ${interaction.user} (\`${interaction.user.id}\`)\nประเภท: **${type.label}**\nห้อง: ${channel}`);
      return interaction.editReply({ content: `สร้าง Ticket เรียบร้อยแล้ว: ${channel}` });
      } finally { creatingTickets.delete(interaction.user.id); }
    }

    if (interaction.isButton() && interaction.customId.startsWith("ticket:")) {
      const info = getTicketInfo(interaction.channel);
      if (!info) return interaction.reply({ content: "คำสั่งนี้ใช้ได้เฉพาะในห้อง Ticket", flags: MessageFlags.Ephemeral });
      const settings = guildData(interaction.guildId).settings;
      const staff = isStaff(interaction, settings);
      const isOwner = info.ownerId === interaction.user.id;
      if (interaction.customId === "ticket:claim") {
        return interaction.reply({ content: "ระบบรับเคสถูกยกเลิกแล้ว", flags: MessageFlags.Ephemeral });
      }
      if (interaction.customId === "ticket:close") {
        if (!staff && !isOwner) return interaction.reply({ content: "คุณไม่มีสิทธิ์ปิด Ticket นี้", flags: MessageFlags.Ephemeral });
        if (interaction.channel.name.startsWith("closed-")) return interaction.reply({ content: "Ticket นี้ถูกปิดไปแล้ว", flags: MessageFlags.Ephemeral });
        if (closingChannels.has(interaction.channelId)) return interaction.reply({ content: "กำลังปิด Ticket นี้อยู่ กรุณารอสักครู่", flags: MessageFlags.Ephemeral });
        closingChannels.add(interaction.channelId);
        try {
          await interaction.deferReply();
          const transcript = await makeTranscript(interaction.channel);
          await sendLog(interaction.guild, ` **ปิด Ticket**\nผู้ปิด: ${interaction.user}\nเจ้าของ: <@${info.ownerId}>\nห้อง: #${interaction.channel.name}`, transcript);
          await interaction.channel.permissionOverwrites.edit(info.ownerId, { SendMessages: false, ViewChannel: true, ReadMessageHistory: true }).catch(() => null);
          await interaction.editReply({ content: `Ticket ถูกปิดโดย ${interaction.user}\nTranscript ถูกส่งไปยังห้อง Log (หากตั้งค่าไว้)`, components: ticketControls(true) });
          await withTimeout(interaction.channel.setName(`closed-${interaction.channel.name}`.slice(0, 90)).catch(() => null), 8000);
        } finally { closingChannels.delete(interaction.channelId); }
      }
      if (interaction.customId === "ticket:delete") {
        if (!staff) return interaction.reply({ content: "เฉพาะownerเท่านั้นที่ลบห้อง Ticket ได้", flags: MessageFlags.Ephemeral });
        await interaction.reply({ content: "กำลังลบห้อง Ticket...", flags: MessageFlags.Ephemeral });
        await sendLog(interaction.guild, ` **ลบ Ticket**\nผู้ลบ: ${interaction.user}\nเจ้าของ: <@${info.ownerId}>\nห้อง: #${interaction.channel.name}`);
        setTimeout(() => interaction.channel.delete(`Ticket deleted by ${interaction.user.tag}`).catch(console.error), 2500);
      }
    }
  } catch (error) {
    console.error(error);
    if ([10062, 40060].includes(error?.code)) return;
    const message = "เกิดข้อผิดพลาดระหว่างทำรายการ กรุณาตรวจสอบ Console หรือแจ้งเจ้าของบอท";
    if (interaction.isRepliable()) {
      if (interaction.deferred || interaction.replied) await interaction.followUp({ content: message, flags: MessageFlags.Ephemeral }).catch(() => {});
      else await interaction.reply({ content: message, flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  }
});

const commands = [
  new SlashCommandBuilder()
    .setName("set")
    .setDescription("ตั้งค่าระบบ Ticket")
    .addSubcommand(sub => sub
      .setName("category")
      .setDescription("ตั้งหมวดหมู่สำหรับสร้างห้อง Ticket")
      .addChannelOption(opt => opt.setName("channel").setDescription("หมวดหมู่ Ticket").addChannelTypes(ChannelType.GuildCategory).setRequired(true)))
    .addSubcommandGroup(group => group
      .setName("role")
      .setDescription("ตั้งค่า Role แอดมิน")
      .addSubcommand(sub => sub
        .setName("tickets")
        .setDescription("เพิ่ม Role ที่จะเห็นภายใน Ticket (เพิ่มได้หลายยศ)")
        .addRoleOption(opt => opt.setName("role").setDescription("Role แอดมิน").setRequired(true))
        .addRoleOption(opt => opt.setName("role2").setDescription("Role เพิ่มเติม"))
        .addRoleOption(opt => opt.setName("role3").setDescription("Role เพิ่มเติม"))
        .addRoleOption(opt => opt.setName("role4").setDescription("Role เพิ่มเติม"))
        .addRoleOption(opt => opt.setName("role5").setDescription("Role เพิ่มเติม")))
      .addSubcommand(sub => sub
        .setName("remove")
        .setDescription("ลบ Role ออกจากรายการแอดมิน Ticket")
        .addRoleOption(opt => opt.setName("role").setDescription("Role ที่จะลบ").setRequired(true)))
      .addSubcommand(sub => sub
        .setName("list")
        .setDescription("ดู Role แอดมิน Ticket ทั้งหมด")))
    .addSubcommandGroup(group => group
      .setName("log")
      .setDescription("ตั้งค่าห้อง Log")
      .addSubcommand(sub => sub
        .setName("tickets")
        .setDescription("กำหนดห้องรับ Log")
        .addChannelOption(opt => opt.setName("channel").setDescription("ห้อง Log").addChannelTypes(ChannelType.GuildText).setRequired(true))))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false)
    .toJSON(),
  new SlashCommandBuilder()
    .setName("setup")
    .setDescription("ตั้งค่าระบบ Ticket")
    .addSubcommand(sub => sub
      .setName("tickets")
      .setDescription("ตั้งค่า Embed")
      .addStringOption(o => o.setName("title").setDescription("หัวข้อ Embed").setMaxLength(256))
      .addStringOption(o => o.setName("description").setDescription("รายละเอียด Embed").setMaxLength(4000))
      .addStringOption(o => o.setName("image").setDescription("URL รูปภาพหลัก").setMaxLength(500))
      .addStringOption(o => o.setName("color").setDescription("สี Hex เช่น #5865F2").setMaxLength(7))
      .addStringOption(o => o.setName("footer").setDescription("ข้อความ Footer").setMaxLength(2048))
      .addStringOption(o => o.setName("footer_image").setDescription("URL รูป Footer").setMaxLength(500)))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false)
    .toJSON()
];

async function registerCommands() {
  const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN);
  try {
    console.log("กำลังลงทะเบียน Slash Commands...");
    await rest.put(Routes.applicationGuildCommands(process.env.CLIENT_ID, process.env.GUILD_ID), { body: commands });
    console.log("ลงทะเบียนคำสั่งเรียบร้อยแล้ว");
  } catch (error) {
    console.error("ลงทะเบียนคำสั่งไม่สำเร็จ (ตรวจสอบ CLIENT_ID / GUILD_ID และว่าเชิญบอทด้วย scope applications.commands แล้ว):", error);
    throw error;
  }
}

if (process.argv[2] === "deploy") {
  registerCommands().catch(() => process.exit(1));
} else {
  const PORT = Number(process.env.PORT) || 3000;
  const healthServer = http.createServer((req, res) => {
    if (req.url === "/" || req.url === "/health") {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("MUMU Ticket Bot is running");
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
  });
  healthServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Health server listening on port ${PORT}`);
  });

  client.login(process.env.DISCORD_TOKEN).catch(error => {
    console.error("ล็อกอินไม่สำเร็จ (ตรวจสอบ DISCORD_TOKEN และ Privileged Intents):", error);
    process.exit(1);
  });

  const shutdown = () => {
    saveData();
    client.destroy();
    healthServer.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
