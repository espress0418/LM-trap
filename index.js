const { Client, GatewayIntentBits, Collection, PermissionsBitField, EmbedBuilder, ActivityType } = require('discord.js');
const { token } = require('./config.json');
const fs = require('fs');
const path = require('path');
const configPath = path.join(__dirname, 'config.json');

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
    ]
});

client.commands = new Collection();
const commandsPath = path.join(__dirname, 'commands');
const commandFiles = fs.readdirSync(commandsPath).filter(file => file.endsWith('.js'));

for (const file of commandFiles) {
    const command = require(path.join(commandsPath, file));
    client.commands.set(command.data.name, command);
}

function loadConfig() {
    if (!fs.existsSync(configPath)) return { guilds: {} };
    try {
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        if (!config.guilds) config.guilds = {};
        return config;
    } catch {
        return { guilds: {} };
    }
}

function hasExcludedRole(member, guildSettings) {
    const excludedRoleIds = guildSettings.excludedRoleIds || [];
    return excludedRoleIds.some(roleId => member.roles.cache.has(roleId));
}

async function sendTrapDm(message, guildSettings, actionLabel) {
    const ownerId = message.guild.ownerId;
    let contactMentions = `👑 서버 주인: <@${ownerId}>`;

    const dmText = (guildSettings.dmMessage || '**{server}** 서버의 스팸 트랩에 메세지를 남겨 {action} 처리되었습니다.\n복구를 원하시면 서버 주인에게 DM으로 문의 부탁드립니다.')
        .replaceAll('{server}', message.guild.name)
        .replaceAll('{action}', actionLabel);

    const dmEmbed = new EmbedBuilder()
        .setTitle(`🚫 ${actionLabel} 알림`)
        .setDescription(`${dmText}\n\n**[문의처 연락처]**\n${contactMentions}`)
        .setColor(0xFF0000)
        .setTimestamp();

    try {
        await message.author.send({ embeds: [dmEmbed] });
        return { sent: true, reason: null };
    } catch (err) {
        return { sent: false, reason: err?.message || 'DM 수신 불가' };
    }
}

async function sendLog(message, guildSettings, actionLabel, success, error, dmStatus = null) {
    if (!guildSettings.logChannelId) return;
    const logChannel = await message.guild.channels.fetch(guildSettings.logChannelId).catch(() => null);
    if (!logChannel) return;

    const dmFieldValue = dmStatus
        ? (dmStatus.sent
            ? '✅ 발송 완료'
            : `❌ 발송 실패 (${String(dmStatus.reason).slice(0, 120)})`)
        : '미시도';

    const embed = new EmbedBuilder()
        .setTitle('트랩 작동 기록')
        .setColor(success ? 0x57F287 : 0xED4245)
        .addFields(
            { name: '대상', value: `${message.author.tag} (${message.author.id})`, inline: false },
            { name: '채널', value: `<#${message.channel.id}>`, inline: true },
            { name: '처리', value: actionLabel, inline: true },
            { name: '결과', value: success ? '성공' : '실패', inline: true },
            { name: '복구 DM', value: dmFieldValue, inline: false }
        )
        .setTimestamp();

    if (message.content) embed.addFields({ name: '메시지', value: message.content.slice(0, 900), inline: false });
    if (error) embed.addFields({ name: '오류', value: String(error.message || error).slice(0, 900), inline: false });
    await logChannel.send({ embeds: [embed] }).catch(() => null);
}

async function applyPunishment(message, guildSettings) {
    const punishment = guildSettings.punishment || 'ban';

    await message.delete().catch(() => null);

    if (punishment === 'kick') {
        await message.guild.members.ban(message.author.id, {
            reason: '스팸 트랩(spam-trap) 채널에 메시지 작성 (소프트 밴/추방)',
            deleteMessageSeconds: 3600
        });
        await message.guild.members.unban(message.author.id, '스팸 트랩 추방(소프트 밴) 처리에 따른 차단 해제');
        return '서버 추방';
    }

    if (punishment === 'timeout') {
        await message.member.timeout(60 * 60 * 1000, '스팸 트랩(spam-trap) 채널에 메시지 작성');

        const oneHourAgo = Date.now() - (60 * 60 * 1000);
        const textChannels = message.guild.channels.cache.filter(ch => ch.isTextBased());

        for (const [, channel] of textChannels) {
            try {
                const messages = await channel.messages.fetch({ limit: 100 });
                const userMessages = messages.filter(
                    m => m.author.id === message.author.id && m.createdTimestamp >= oneHourAgo
                );

                if (userMessages.size >= 2) {
                    await channel.bulkDelete(userMessages, true);
                } else if (userMessages.size === 1) {
                    await userMessages.first().delete();
                }
            } catch {

            }
        }

        return '타임아웃 1시간';
    }

    await message.guild.members.ban(message.author.id, {
        reason: '스팸 트랩(spam-trap) 채널에 메시지 작성',
        deleteMessageSeconds: 3600
    });
    return '서버 차단';
}

client.on('messageCreate', async (message) => {
    if (message.author.bot || !message.guild) return;

    try {
        const currentConfig = loadConfig();
        const guildSettings = currentConfig.guilds?.[message.guild.id];
        if (!guildSettings || message.channel.id !== guildSettings.channelId) return;
        if (message.member && message.member.permissions.has(PermissionsBitField.Flags.Administrator)) return;
        if (message.member && hasExcludedRole(message.member, guildSettings)) return;

        let actionLabel = guildSettings.punishment === 'kick' ? '서버 추방' : guildSettings.punishment === 'timeout' ? '타임아웃 1시간' : '서버 차단';
        let dmStatus = null;

        try {
            dmStatus = await sendTrapDm(message, guildSettings, actionLabel);

            actionLabel = await applyPunishment(message, guildSettings);
            await sendLog(message, guildSettings, actionLabel, true, null, dmStatus);
            console.log(`[트랩 작동] ${message.guild.name} 서버에서 ${message.author.tag} ${actionLabel} 완료 (DM: ${dmStatus.sent ? '성공' : '실패'}).`);
        } catch (e) {
            await sendLog(message, guildSettings, actionLabel, false, e, dmStatus);
            console.error('트랩 처리 실패:', e);
        }
    } catch (error) {
        console.error('config.json 읽기 또는 처리 중 에러 발생:', error);
    }
});

client.on('interactionCreate', async interaction => {
    try {
        if (interaction.isChatInputCommand()) {
            const command = client.commands.get(interaction.commandName);
            if (command) await command.execute(interaction);
            return;
        }

        for (const command of client.commands.values()) {
            if (command.handleInteraction && await command.handleInteraction(interaction)) return;
        }
    } catch (error) {
        console.error('인터랙션 처리 중 오류:', error);
        const payload = { content: '❌ 처리 중 오류가 발생했습니다.', flags: 64 };
        if (interaction.deferred || interaction.replied) {
            await interaction.editReply(payload).catch(() => null);
        } else {
            await interaction.reply(payload).catch(() => null);
        }
    }
});

client.once('clientReady', async () => {
    console.log(`Logged in as ${client.user.tag}!`);

    client.user.setPresence({
        activities: [{
            name: '해커놈들 어떻게 처리할까 고민하는 중',
            type: ActivityType.Custom
        }],
        status: 'online'
    });
});

client.login(token);