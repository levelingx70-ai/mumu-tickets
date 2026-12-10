require("dotenv").config();
const {
  REST, Routes, SlashCommandBuilder, PermissionFlagsBits, ChannelType
} = require("discord.js");

for (const key of ["DISCORD_TOKEN", "CLIENT_ID", "GUILD_ID"]) {
  if (!process.env[key]) {
    console.error(`กรุณากำหนด ${key} ในไฟล์ .env`);
    process.exit(1);
  }
}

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
        .setDescription("กำหนด Role ที่จะเห็นภายใน Ticket")
        .addRoleOption(opt => opt.setName("role").setDescription("Role แอดมิน").setRequired(true))))
    .addSubcommandGroup(group => group
      .setName("log")
      .setDescription("ตั้งค่าห้อง Log")
      .addSubcommand(sub => sub
        .setName("tickets")
        .setDescription("กำหนดห้องรับ Log")
        .addChannelOption(opt => opt.setName("channel").setDescription("ห้อง Log").addChannelTypes(ChannelType.GuildText).setRequired(true))))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .toJSON(),
  new SlashCommandBuilder()
    .setName("setup")
    .setDescription("ตั้งค่า Ticketsl")
    .addSubcommand(sub => sub
      .setName("tickets")
      .setDescription("ตั้งค่า Embed")
      .addStringOption(o => o.setName("title").setDescription("หัวข้อ Embed").setMaxLength(256))
      .addStringOption(o => o.setName("description").setDescription("รายละเอียด Embed").setMaxLength(4000))
      .addStringOption(o => o.setName("image").setDescription("URL รูปภาพหลัก").setMaxLength(500))
      .addStringOption(o => o.setName("color").setDescription("สี Hex เช่น #5865F2").setMaxLength(7))
      .addStringOption(o => o.setName("footer").setDescription("ข้อความ Footer.setMaxLength(2048))
      .addStringOption(o => o.setName("footer_image").setDescription("URL รูป Footer").setMaxLength(500)))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .toJSON()
];

const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN);
(async () => {
  try {
    console.log("กำลังลงทะเบียน Slash Commands...");
    await rest.put(Routes.applicationGuildCommands(process.env.CLIENT_ID, process.env.GUILD_ID), { body: commands });
    console.log("ลงทะเบียนคำสั่งเรียบร้อยแล้ว");
  } catch (error) {
    console.error("ลงทะเบียนคำสั่งไม่สำเร็จ:", error);
    process.exit(1);
  }
})();
                                                   
