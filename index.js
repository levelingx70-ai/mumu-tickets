require("dotenv").config();
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const {
  Client, GatewayIntentBits, Partials, Events,
  EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder,
  ChannelSelectMenuBuilder, ChannelType,
  ButtonBuilder, ButtonStyle, PermissionFlagsBits,
  AttachmentBuilder, ModalBuilder, TextInputBuilder, TextInputStyle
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
function saveData() { fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2)); }
function guildData(guildId) {
  data[guildId] ||= { nextTicketNumber: 1, settings: {} };
  data[guildId].settings ||= {};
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
  if (config.color) embed.setColor(config.color);
  else embed.setColor(0x5865F2);
  if (config.title) embed.setTitle(config.title);
  if (config.description) embed.setDescription(config.description);
  if (config.image) embed.setImage(config.image);
  if (config.footer || config.footerImage) {
    embed.setFooter({ text: config.footer || " ", ...(config.footerImage ? { iconURL: config.footerImage } : {}) });
  }
  return embed;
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
    ["color", "สี Embed (Hex)", "ตัวอย่าง #5865F2", config.color ? `#${config.color.toString(16).padStart(6, "0")}` : ""],
    ["footer", "Footer", "ข้อความ Footer", config.footer]
  ];
  for (const [key, label, placeholder, value] of fields) {
    const input = new TextInputBuilder()
      .setCustomId(key).setLabel(label).setStyle(key === "description" ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(false).setMaxLength(key === "description" ? 4000 : key === "footer" ? 2048 : 500)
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
    new ButtonBuilder().setCustomId("ticket:claim").setLabel("รับเคส").setStyle(ButtonStyle.Primary),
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
    (settings.supportRoleId && interaction.member?.roles?.cache?.has(settings.supportRoleId)));
}

client.once(Events.ClientReady, readyClient => console.log(`เข้าสู่ระบบแล้ว: ${readyClient.user.tag}`));

client.on(Events.InteractionCreate, async interaction => {
  try {
    if (interaction.isChatInputCommand()) {
      const store = guildData(interaction.guildId);
      if (interaction.commandName === "set") {
        const group = interaction.options.getSubcommandGroup(false);
        const sub = interaction.options.getSubcommand();
        if (!group && sub === "category") {
          const channel = interaction.options.getChannel("channel", true);
          store.settings.categoryId = channel.id; saveData();
          return interaction.reply({ content: `ตั้งหมวดหมู่ Ticket เป็น ${channel} เรียบร้อยแล้ว`, ephemeral: true });
        }
        if (group === "role" && sub === "tickets") {
          const role = interaction.options.getRole("role", true);
          store.settings.supportRoleId = role.id; saveData();
          return interaction.reply({ content: `ตั้ง Role แอดมิน Ticket เป็น ${role} เรียบร้อยแล้ว`, ephemeral: true });
        }
        if (group === "log" && sub === "tickets") {
          const channel = interaction.options.getChannel("channel", true);
          store.settings.logChannelId = channel.id; saveData();
          return interaction.reply({ content: `ตั้งห้อง Log เป็น ${channel} เรียบร้อยแล้ว`, ephemeral: true });
        }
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
          return interaction.reply({ content: "สีไม่ถูกต้อง กรุณาใช้ Hex 6 หลัก เช่น #5865F2", ephemeral: true });
        }
        const id = `${interaction.user.id}-${Date.now()}`;
        drafts.set(id, { guildId: interaction.guildId, userId: interaction.user.id, config });
        return interaction.reply({ content: "**ตัวอย่าง Embed Ticket** — ตรวจสอบก่อนยืนยัน", embeds: [makePanelEmbed(config)], components: previewButtons(id), ephemeral: true });
      }
    }

    if (interaction.isButton() && interaction.customId.startsWith("setup:")) {
      const [, action, id] = interaction.customId.split(":");
      const draft = drafts.get(id);
      if (!draft || draft.userId !== interaction.user.id || draft.guildId !== interaction.guildId) {
        return interaction.reply({ content: "ไม่พบการตั้งค่านี้ หรือคุณไม่ใช่ผู้เริ่มตั้งค่า", ephemeral: true });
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
      if (!draft || draft.userId !== interaction.user.id) return interaction.reply({ content: "หมดเวลาการแก้ไข กรุณาใช้ /setup tickets ใหม่", ephemeral: true });
      const title = interaction.fields.getTextInputValue("title").trim();
      const description = interaction.fields.getTextInputValue("description").trim();
      const image = interaction.fields.getTextInputValue("image").trim();
      const colorText = interaction.fields.getTextInputValue("color").trim().replace(/^#/, "");
      const footer = interaction.fields.getTextInputValue("footer").trim();
      if (colorText && !/^[0-9a-fA-F]{6}$/.test(colorText)) return interaction.reply({ content: "สีไม่ถูกต้อง ใช้ Hex 6 หลัก เช่น #5865F2", ephemeral: true });
      draft.config = {
        title: title || null, description: description || null, image: image || null,
        color: colorText ? Number.parseInt(colorText, 16) : null,
        footer: footer || null, footerImage: draft.config.footerImage || null
      };
      return interaction.reply({ content: "แก้ไขแล้ว นี่คือตัวอย่าง Embed ใหม่", embeds: [makePanelEmbed(draft.config)], components: previewButtons(id), ephemeral: true });
    }

    if (interaction.isChannelSelectMenu() && interaction.customId.startsWith("setup:channel:")) {
      const id = interaction.customId.split(":")[2];
      const draft = drafts.get(id);
      if (!draft || draft.userId !== interaction.user.id) return interaction.reply({ content: "ไม่พบการตั้งค่านี้", ephemeral: true });
      const channel = await interaction.guild.channels.fetch(interaction.values[0]).catch(() => null);
      if (!channel || channel.type !== ChannelType.GuildText) return interaction.reply({ content: "กรุณาเลือกห้องข้อความที่ถูกต้อง", ephemeral: true });
      await channel.send({ embeds: [makePanelEmbed(draft.config)], components: panelComponents() });
      guildData(interaction.guildId).settings.panel = draft.config;
      saveData(); drafts.delete(id);
      return interaction.update({ content: `ส่ง Ticket Panel ไปที่ ${channel} เรียบร้อยแล้ว`, embeds: [], components: [] });
    }

    if (interaction.isStringSelectMenu() && interaction.customId === "ticket:create") {
      const selected = interaction.values[0];
      if (selected === "clear") return interaction.reply({ content: "ล้างตัวเลือกเรียบร้อยแล้ว", ephemeral: true });
      const type = TYPES[selected];
      if (!type) return interaction.reply({ content: "ไม่พบประเภท Ticket นี้", ephemeral: true });
      const store = guildData(interaction.guildId);
      const settings = store.settings;
      const openTickets = interaction.guild.channels.cache.filter(ch => getTicketInfo(ch)?.ownerId === interaction.user.id && ch.type === ChannelType.GuildText);
      if (openTickets.size >= 1) return interaction.reply({ content: "คุณมี Ticket ที่ยังเปิดอยู่แล้ว จำกัดได้ 1 Ticket ต่อคน", ephemeral: true });
      const categoryId = settings.categoryId || null;
      if (categoryId) {
        const category = await interaction.guild.channels.fetch(categoryId).catch(() => null);
        if (!category || category.type !== ChannelType.GuildCategory) return interaction.reply({ content: "หมวดหมู่ Ticket ไม่ถูกต้อง กรุณาแจ้งผู้ดูแลเซิร์ฟเวอร์", ephemeral: true });
      }
      await interaction.deferReply({ ephemeral: true });
      const ticketNumber = store.nextTicketNumber++;
      saveData();
      const channelName = `MUMU • Tickets ${String(ticketNumber).padStart(2, "0")}`;
      const channel = await interaction.guild.channels.create({
        name: channelName,
        type: ChannelType.GuildText,
        parent: categoryId || undefined,
        topic: `ticket-owner:${interaction.user.id} ticket-type:${selected} ticket-claimed:none`,
        permissionOverwrites: [
          { id: interaction.guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
          { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] },
          { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageMessages] },
          ...(settings.supportRoleId ? [{ id: settings.supportRoleId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageMessages] }] : [])
        ]
      });
      const embed = new EmbedBuilder().setColor(0x5865F2)
        .setTitle(`${type.emoji} ${type.label}`)
        .setDescription(`สวัสดี ${interaction.user}\nแอดมินจะเข้ามาดูแลคุณโดยเร็วที่สุด\n\n**รายละเอียด:** กรุณาพิมพ์ข้อมูลที่ต้องการติดต่อไว้ในห้องนี้`)
        .addFields(
          { name: "ผู้เปิด Ticket", value: `${interaction.user}`, inline: true },
          { name: "ประเภท", value: type.label, inline: true },
          { name: "สถานะ", value: "รอแอดมินตอบกลับ", inline: true }
        ).setTimestamp();
      await channel.send({
        content: `${interaction.user}${settings.supportRoleId ? ` <@&${settings.supportRoleId}>` : ""}`,
        embeds: [embed], components: ticketControls(false),
        allowedMentions: { users: [interaction.user.id], roles: settings.supportRoleId ? [settings.supportRoleId] : [] }
      });
      await sendLog(interaction.guild, ` **เปิด Ticket**\nผู้เปิด: ${interaction.user} (\`${interaction.user.id}\`)\nประเภท: **${type.label}**\nห้อง: ${channel}`);
      return interaction.editReply({ content: `สร้าง Ticket เรียบร้อยแล้ว: ${channel}` });
    }

    if (interaction.isButton() && interaction.customId.startsWith("ticket:")) {
      const info = getTicketInfo(interaction.channel);
      if (!info) return interaction.reply({ content: "คำสั่งนี้ใช้ได้เฉพาะในห้อง Ticket", ephemeral: true });
      const settings = guildData(interaction.guildId).settings;
      const staff = isStaff(interaction, settings);
      const isOwner = info.ownerId === interaction.user.id;
      if (interaction.customId === "ticket:claim") {
        if (!staff) return interaction.reply({ content: "เฉพาะแอดมินเท่านั้นที่รับเคสได้", ephemeral: true });
        if (info.claimedBy) return interaction.reply({ content: `Ticket นี้ถูกรับเคสโดย <@${info.claimedBy}> แล้ว`, ephemeral: true });
        await interaction.channel.setTopic(`ticket-owner:${info.ownerId} ticket-type:${info.type} ticket-claimed:${interaction.user.id}`);
        await interaction.reply({ content: ` ${interaction.user} รับเคสนี้แล้ว` });
        await sendLog(interaction.guild, ` **รับเคส Ticket**\nผู้รับเคส: ${interaction.user}\nห้อง: ${interaction.channel}`);
      }
      if (interaction.customId === "ticket:close") {
        if (!staff && !isOwner) return interaction.reply({ content: "คุณไม่มีสิทธิ์ปิด Ticket นี้", ephemeral: true });
        await interaction.deferReply();
        const transcript = await makeTranscript(interaction.channel);
        await sendLog(interaction.guild, ` **ปิด Ticket**\nผู้ปิด: ${interaction.user}\nเจ้าของ: <@${info.ownerId}>\nห้อง: #${interaction.channel.name}`, transcript);
        await interaction.channel.permissionOverwrites.edit(info.ownerId, { SendMessages: false, ViewChannel: true, ReadMessageHistory: true }).catch(() => null);
        await interaction.channel.setName(`closed-${interaction.channel.name}`.slice(0, 90)).catch(() => null);
        await interaction.editReply({ content: `Ticket ถูกปิดโดย ${interaction.user}\nTranscript ถูกส่งไปยังห้อง Log (หากตั้งค่าไว้)`, components: ticketControls(true) });
      }
      if (interaction.customId === "ticket:delete") {
        if (!staff) return interaction.reply({ content: "เฉพาะทีมงานเท่านั้นที่ลบห้อง Ticket ได้", ephemeral: true });
        await interaction.reply({ content: "กำลังลบห้อง Ticket...", ephemeral: true });
        await sendLog(interaction.guild, ` **ลบ Ticket**\nผู้ลบ: ${interaction.user}\nเจ้าของ: <@${info.ownerId}>\nห้อง: #${interaction.channel.name}`);
        setTimeout(() => interaction.channel.delete(`Ticket deleted by ${interaction.user.tag}`).catch(console.error), 2500);
      }
    }
  } catch (error) {
    console.error(error);
    const message = "เกิดข้อผิดพลาดระหว่างทำรายการ กรุณาตรวจสอบ Console หรือแจ้งเจ้าของบอท";
    if (interaction.isRepliable()) {
      if (interaction.deferred || interaction.replied) await interaction.followUp({ content: message, ephemeral: true }).catch(() => {});
      else await interaction.reply({ content: message, ephemeral: true }).catch(() => {});
    }
  }
});

// Lightweight HTTP server for Render Web Service.
// Render routes external HTTP requests to the PORT assigned in the environment.
const PORT = Number(process.env.PORT) || 3000;

const webServer = http.createServer((req, res) => {
  const pathname = new URL(req.url || "/", "http://localhost").pathname;

  if (pathname === "/health" || pathname === "/ping") {
    const body = JSON.stringify({
      status: "ok",
      service: "MUMU Ticket Bot",
      discord: client.isReady() ? "connected" : "connecting",
      uptime_seconds: Math.floor(process.uptime())
    });
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    });
    return res.end(body);
  }

  if (pathname === "/") {
    const discordStatus = client.isReady() ? "ออนไลน์" : "กำลังเชื่อมต่อ Discord";
    const html = `<!doctype html>
<html lang="th">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>MUMU Ticket Bot</title>
  <style>
    *{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;
    background:#111217;color:#f4f4f5;font-family:system-ui,sans-serif}
    main{width:min(92%,480px);padding:32px;border:1px solid #343641;border-radius:20px;
    background:#1b1c24;box-shadow:0 18px 55px #0006;text-align:center}
    .dot{display:inline-block;width:10px;height:10px;border-radius:50%;
    background:#35c982;margin-right:8px}h1{margin:0 0 12px;font-size:27px}
    p{color:#b8bac5;line-height:1.7}.status{display:inline-flex;align-items:center;
    padding:9px 15px;border-radius:999px;background:#26382f;color:#8de0b4}
    a{color:#a9b5ff}
  </style>
</head>
<body>
  <main>
    <h1>MUMU • Ticket Bot</h1>
    <div class="status"><span class="dot"></span>${discordStatus}</div>
    <p>ระบบ Ticket กำลังทำงาน<br>หน้านี้ใช้ตรวจสอบสถานะ Web Service</p>
    <p><a href="/health">ตรวจสอบ Health Status</a></p>
  </main>
</body>
</html>`;
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store"
    });
    return res.end(html);
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Not Found");
});

webServer.listen(PORT, "0.0.0.0", () => {
  console.log(`MUMU Ticket web server listening on port ${PORT}`);
});

client.login(process.env.DISCORD_TOKEN);
