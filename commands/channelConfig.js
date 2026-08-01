const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    MessageFlags,
    ChannelType,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ComponentType,
    StringSelectMenuBuilder,
    RoleSelectMenuBuilder,
    ChannelSelectMenuBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    EmbedBuilder
} = require('discord.js');
const fs = require('fs');
const path = require('path');
const cron = require('node-cron');

const configPath = path.resolve(__dirname, '../config.json');
const activeSchedulers = new Map();
const DEFAULT_WARNING_MESSAGE = '# :warning: 이 채널에 메세지를 남기지 마세요!!\n# :no_entry_sign: 메세지를 남긴다면 서버에서 자동 추방됩니다!!\n-\n# :warning: DO NOT LEAVE MESSAGES IN THIS CHANNEL!!\n# :no_entry_sign: IF YOU LEAVE MESSAGES, YOU WILL BE AUTOMATICALLY BANNED FROM THIS SERVER!!';
const DEFAULT_DM_MESSAGE = '**{server}** 서버의 스팸 트랩에 메세지를 남겨 {action} 처리되었습니다.\n복구를 원하시면 서버 주인 또는 관리자에게 DM으로 문의 부탁드립니다.';
const DEFAULT_CATEGORY_NAME = '------- DO NOT APPROACH -------';
const DEFAULT_CHANNEL_NAME = 'spam-trap';

function loadConfig() {
    if (!fs.existsSync(configPath)) return { guilds: {} };
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (!config.guilds) config.guilds = {};
    return config;
}

function saveConfig(config) {
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
}

function normalizeGuildSettings(settings) {
    settings.warningMessage ??= DEFAULT_WARNING_MESSAGE;
    settings.dmMessage ??= DEFAULT_DM_MESSAGE;
    settings.punishment ??= 'ban';
    settings.excludedRoleIds ??= [];
    settings.logChannelId ??= null;
    settings.categoryName ??= DEFAULT_CATEGORY_NAME;
    settings.channelName ??= DEFAULT_CHANNEL_NAME;
    return settings;
}

function punishmentLabel(value) {
    return { ban: '밴', kick: '킥', timeout: '타임아웃 1시간', delete: '메시지만 삭제' }[value] || '밴';
}

async function refreshTrapMessage(client, guildId) {
    const config = loadConfig();
    const settings = config.guilds?.[guildId];
    if (!settings) return;
    normalizeGuildSettings(settings);
    const guild = await client.guilds.fetch(guildId).catch(() => null);
    const channel = guild ? await guild.channels.fetch(settings.channelId).catch(() => null) : null;
    if (!channel) return;
    let message = settings.messageId ? await channel.messages.fetch(settings.messageId).catch(() => null) : null;
    if (message) {
        await message.edit({ content: settings.warningMessage });
    } else {
        message = await channel.send({ content: settings.warningMessage });
        settings.messageId = message.id;
        saveConfig(config);
    }
}

async function smartReply(interaction, payload) {
    if (interaction.deferred || interaction.replied) return await interaction.editReply(payload);
    if (interaction.isMessageComponent()) return await interaction.update(payload);
    return await interaction.reply(payload);
}

function panelEmbed(interaction, settings) {
    normalizeGuildSettings(settings);
    const excludedRoles = settings.excludedRoleIds.length ? settings.excludedRoleIds.map(id => `<@&${id}>`).join(', ') : '없음';
    const logChannel = settings.logChannelId ? `<#${settings.logChannelId}>` : '없음';
    return new EmbedBuilder()
        .setTitle('트랩 설정 패널')
        .setColor(0xED4245)
        .addFields(
            { name: '트랩 채널', value: `<#${settings.channelId}>`, inline: true },
            { name: '처벌 방식', value: punishmentLabel(settings.punishment), inline: true },
            { name: '로그 채널', value: logChannel, inline: true },
            { name: '제외 역할', value: excludedRoles, inline: false },
            { name: '채널 이름', value: settings.channelName, inline: true },
            { name: '카테고리 이름', value: settings.categoryName, inline: true }
        )
        .setFooter({ text: `${interaction.guild.name} 서버 설정` })
        .setTimestamp();
}

function mainPanel(interaction, settings) {
    const select = new StringSelectMenuBuilder()
        .setCustomId('trap:menu')
        .setPlaceholder('변경할 설정을 선택하세요')
        .addOptions(
            { label: '설정 상태 보기', value: 'status', description: '현재 설정을 다시 표시합니다' },
            { label: '안내 문구 변경', value: 'warning_message', description: '트랩 채널 안내 문구를 수정합니다' },
            { label: 'DM 문구 변경', value: 'dm_message', description: '조치된 유저에게 보낼 문구를 수정합니다' },
            { label: '처벌 방식 변경', value: 'punishment', description: '밴, 킥, 타임아웃, 삭제 중 선택합니다' },
            { label: '제외 역할 설정', value: 'excluded_roles', description: '처벌에서 제외할 역할을 지정합니다' },
            { label: '로그 채널 설정', value: 'log_channel', description: '작동 기록을 보낼 채널을 지정합니다' },
            { label: '이름 변경', value: 'names', description: '채널과 카테고리 이름을 변경합니다' },
            { label: '트랩 기능 해제', value: 'disable', description: '트랩 채널과 설정을 삭제합니다' }
        );
    return { content: '', embeds: [panelEmbed(interaction, settings)], components: [new ActionRowBuilder().addComponents(select)], flags: MessageFlags.Ephemeral };
}

async function showPanel(interaction) {
    const config = loadConfig();
    const settings = config.guilds?.[interaction.guildId];
    if (!settings) return await smartReply(interaction, { content: '❌ 이 서버에는 활성화된 트랩 기능이 없습니다.', embeds: [], components: [], flags: MessageFlags.Ephemeral });
    normalizeGuildSettings(settings);
    saveConfig(config);
    return await smartReply(interaction, mainPanel(interaction, settings));
}

function backRow() {
    return new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('trap:back').setLabel('설정 패널로 돌아가기').setStyle(ButtonStyle.Secondary));
}

function punishmentRow(settings) {
    const current = settings.punishment || 'ban';
    return new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId('trap:punishment')
            .setPlaceholder('처벌 방식을 선택하세요')
            .addOptions(
                { label: '밴', value: 'ban', description: '서버에서 차단하고 최근 메시지를 삭제합니다', default: current === 'ban' },
                { label: '킥', value: 'kick', description: '서버에서 추방합니다', default: current === 'kick' },
                { label: '타임아웃 1시간', value: 'timeout', description: '1시간 동안 타임아웃 처리합니다', default: current === 'timeout' },
                { label: '메시지만 삭제', value: 'delete', description: '작성한 메시지만 삭제합니다', default: current === 'delete' }
            )
    );
}

function roleRow(settings) {
    const select = new RoleSelectMenuBuilder().setCustomId('trap:roles').setPlaceholder('처벌에서 제외할 역할을 선택하세요').setMinValues(0).setMaxValues(25);
    if (settings.excludedRoleIds.length) select.setDefaultRoles(settings.excludedRoleIds.slice(0, 25));
    return new ActionRowBuilder().addComponents(select);
}

function logRows(settings) {
    const select = new ChannelSelectMenuBuilder().setCustomId('trap:log_channel').setPlaceholder('로그를 보낼 텍스트 채널을 선택하세요').setChannelTypes(ChannelType.GuildText).setMinValues(1).setMaxValues(1);
    if (settings.logChannelId) select.setDefaultChannels([settings.logChannelId]);
    return [
        new ActionRowBuilder().addComponents(select),
        new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('trap:clear_log_channel').setLabel('로그 채널 해제').setStyle(ButtonStyle.Secondary))
    ];
}

function disableRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('trap:disable_confirm').setLabel('해제').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('trap:disable_cancel').setLabel('취소').setStyle(ButtonStyle.Secondary)
    );
}

async function showTextModal(interaction, settings, type) {
    const isWarning = type === 'warning';
    const modal = new ModalBuilder().setCustomId(isWarning ? 'trap:warning_modal' : 'trap:dm_modal').setTitle(isWarning ? '안내 문구 변경' : 'DM 문구 변경');
    const input = new TextInputBuilder()
        .setCustomId(isWarning ? 'warningMessage' : 'dmMessage')
        .setLabel(isWarning ? '트랩 채널 안내 문구' : 'DM 문구')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(1800)
        .setValue(isWarning ? settings.warningMessage : settings.dmMessage);
    if (!isWarning) input.setPlaceholder('{server}, {action}을 사용할 수 있습니다.');
    modal.addComponents(new ActionRowBuilder().addComponents(input));
    return await interaction.showModal(modal);
}

async function showNamesModal(interaction, settings) {
    const modal = new ModalBuilder().setCustomId('trap:names_modal').setTitle('이름 변경');
    modal.addComponents(
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('channelName').setLabel('트랩 채널 이름').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(80).setValue(settings.channelName)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('categoryName').setLabel('카테고리 이름').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(90).setValue(settings.categoryName))
    );
    return await interaction.showModal(modal);
}

function isAdminInteraction(interaction) {
    return interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
}

async function deleteTrap(interaction) {
    const config = loadConfig();
    const settings = config.guilds?.[interaction.guildId];
    if (!settings) return await smartReply(interaction, { content: '❌ 이 서버에는 활성화된 트랩 기능이 없습니다.', flags: MessageFlags.Ephemeral });
    if (!interaction.deferred && !interaction.replied) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
        const isTrapChannel = interaction.channelId === settings.channelId;
        if (isTrapChannel) {
            const trapChannel = await interaction.guild.channels.fetch(settings.channelId).catch(() => null);
            if (trapChannel) {
                await trapChannel.send({ content: '🔔 트랩 기능이 해제되어 잠시 후 이 채널이 자동 삭제됩니다...' }).catch(() => null);
                await new Promise(resolve => setTimeout(resolve, 800));
            }
        }
        const channel = await interaction.guild.channels.fetch(settings.channelId).catch(() => null);
        if (channel) await channel.delete().catch(() => null);
        const category = await interaction.guild.channels.fetch(settings.categoryId).catch(() => null);
        if (category) await category.delete().catch(() => null);
        if (activeSchedulers.has(interaction.guildId)) {
            activeSchedulers.get(interaction.guildId).stop();
            activeSchedulers.delete(interaction.guildId);
        }
        delete config.guilds[interaction.guildId];
        saveConfig(config);
        if (isTrapChannel) return await interaction.user.send({ content: `🔔 **[${interaction.guild.name}]** 서버에서 트랩 채널이 안전하게 삭제되었으며, 트랩 기능이 비활성화되었습니다.` }).catch(() => null);
        return await interaction.editReply({ content: '🚫 트랩 기능이 해제되었으며 관련 채널이 삭제되었습니다.', components: [], embeds: [] }).catch(() => null);
    } catch (error) {
        console.error('해제 프로세스 중 에러 발생:', error);
        return await interaction.editReply({ content: '❌ 해제 중 오류가 발생했습니다.', components: [], embeds: [] }).catch(() => null);
    }
}

async function handleMenu(interaction) {
    if (!isAdminInteraction(interaction)) return await interaction.reply({ content: '❌ 관리자만 사용할 수 있습니다.', flags: MessageFlags.Ephemeral });
    const config = loadConfig();
    const settings = config.guilds?.[interaction.guildId];
    if (!settings) return await interaction.update({ content: '❌ 트랩 설정을 찾을 수 없습니다.', embeds: [], components: [] });
    normalizeGuildSettings(settings);
    saveConfig(config);
    const value = interaction.values[0];
    if (value === 'status') return await interaction.update(mainPanel(interaction, settings));
    if (value === 'warning_message') return await showTextModal(interaction, settings, 'warning');
    if (value === 'dm_message') return await showTextModal(interaction, settings, 'dm');
    if (value === 'punishment') return await interaction.update({ content: '처벌 방식을 선택하세요.', embeds: [], components: [punishmentRow(settings), backRow()] });
    if (value === 'excluded_roles') return await interaction.update({ content: '트랩 처벌에서 제외할 역할을 선택하세요. 선택하지 않고 제출하면 제외 역할이 비워집니다.', embeds: [], components: [roleRow(settings), backRow()] });
    if (value === 'log_channel') return await interaction.update({ content: '로그 채널을 선택하세요.', embeds: [], components: [...logRows(settings), backRow()] });
    if (value === 'names') return await showNamesModal(interaction, settings);
    if (value === 'disable') return await interaction.update({ content: '트랩 기능을 해제하고 생성된 채널과 카테고리를 삭제할까요?', embeds: [], components: [disableRow()] });
}

async function handleComponent(interaction) {
    if (!interaction.customId?.startsWith('trap:')) return false;
    if (!isAdminInteraction(interaction)) {
        await interaction.reply({ content: '❌ 관리자만 사용할 수 있습니다.', flags: MessageFlags.Ephemeral });
        return true;
    }
    if (interaction.customId === 'trap:menu') {
        await handleMenu(interaction);
        return true;
    }
    if (interaction.customId === 'trap:back' || interaction.customId === 'trap:disable_cancel') {
        await showPanel(interaction);
        return true;
    }
    if (interaction.customId === 'trap:disable_confirm') {
        await interaction.deferUpdate();
        await deleteTrap(interaction);
        return true;
    }
    const config = loadConfig();
    const settings = config.guilds?.[interaction.guildId];
    if (!settings) {
        await interaction.update({ content: '❌ 트랩 설정을 찾을 수 없습니다.', embeds: [], components: [] });
        return true;
    }
    normalizeGuildSettings(settings);
    if (interaction.customId === 'trap:punishment') {
        settings.punishment = interaction.values[0];
        saveConfig(config);
        await interaction.update({ content: `✅ 처벌 방식이 ${punishmentLabel(settings.punishment)}(으)로 변경되었습니다.`, embeds: [], components: [backRow()] });
        return true;
    }
    if (interaction.customId === 'trap:roles') {
        settings.excludedRoleIds = interaction.values;
        saveConfig(config);
        const text = settings.excludedRoleIds.length ? settings.excludedRoleIds.map(id => `<@&${id}>`).join(', ') : '없음';
        await interaction.update({ content: `✅ 제외 역할이 변경되었습니다.\n현재 제외 역할: ${text}`, embeds: [], components: [backRow()] });
        return true;
    }
    if (interaction.customId === 'trap:log_channel') {
        settings.logChannelId = interaction.values[0];
        saveConfig(config);
        await interaction.update({ content: `✅ 로그 채널이 <#${settings.logChannelId}>로 설정되었습니다.`, embeds: [], components: [backRow()] });
        return true;
    }
    if (interaction.customId === 'trap:clear_log_channel') {
        settings.logChannelId = null;
        saveConfig(config);
        await interaction.update({ content: '✅ 로그 채널 설정이 해제되었습니다.', embeds: [], components: [backRow()] });
        return true;
    }
    return false;
}

async function handleModal(interaction) {
    if (!interaction.customId?.startsWith('trap:')) return false;
    if (!isAdminInteraction(interaction)) {
        await interaction.reply({ content: '❌ 관리자만 사용할 수 있습니다.', flags: MessageFlags.Ephemeral });
        return true;
    }
    const config = loadConfig();
    const settings = config.guilds?.[interaction.guildId];
    if (!settings) {
        await interaction.reply({ content: '❌ 트랩 설정을 찾을 수 없습니다.', flags: MessageFlags.Ephemeral });
        return true;
    }
    normalizeGuildSettings(settings);
    if (interaction.customId === 'trap:warning_modal') {
        settings.warningMessage = interaction.fields.getTextInputValue('warningMessage').trim() || DEFAULT_WARNING_MESSAGE;
        saveConfig(config);
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        await refreshTrapMessage(interaction.client, interaction.guildId).catch(() => null);
        await interaction.editReply({ content: '✅ 안내 문구가 변경되었고 트랩 채널 메시지도 갱신했습니다.' });
        return true;
    }
    if (interaction.customId === 'trap:dm_modal') {
        settings.dmMessage = interaction.fields.getTextInputValue('dmMessage').trim() || DEFAULT_DM_MESSAGE;
        saveConfig(config);
        await interaction.reply({ content: '✅ DM 문구가 변경되었습니다.', flags: MessageFlags.Ephemeral });
        return true;
    }
    if (interaction.customId === 'trap:names_modal') {
        settings.channelName = interaction.fields.getTextInputValue('channelName').trim() || DEFAULT_CHANNEL_NAME;
        settings.categoryName = interaction.fields.getTextInputValue('categoryName').trim() || DEFAULT_CATEGORY_NAME;
        saveConfig(config);
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const channel = await interaction.guild.channels.fetch(settings.channelId).catch(() => null);
        if (channel) await channel.setName(settings.channelName).catch(() => null);
        const category = await interaction.guild.channels.fetch(settings.categoryId).catch(() => null);
        if (category) await category.setName(settings.categoryName).catch(() => null);
        await interaction.editReply({ content: '✅ 채널 이름과 카테고리 이름을 변경했습니다.' });
        return true;
    }
    return false;
}

async function createTrap(interaction, config) {
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('confirm_setup').setLabel('네, 생성합니다').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('cancel_setup').setLabel('취소').setStyle(ButtonStyle.Secondary)
    );
    const response = await interaction.reply({
        content: '## ❓ 트랩 기능을 활성화하시겠습니까?\n확인을 누르면 최상단에 카테고리와 전용 채널이 즉시 생성됩니다.\n**만약 온보딩이 활성화된 서버라면, 채널 생성 직후 온보딩 → 기본 채널 에서 채널을 지정해주세요!**\n\n__**위험한 기능이므로 신중하게 사용해주세요.**__',
        components: [row],
        flags: MessageFlags.Ephemeral
    });
    const collector = response.createMessageComponentCollector({ componentType: ComponentType.Button, time: 60000 });
    collector.on('collect', async (i) => {
        if (i.user.id !== interaction.user.id) return await i.reply({ content: '❌ 명령어를 입력한 관리자만 누를 수 있습니다.', flags: MessageFlags.Ephemeral });
        if (i.customId === 'cancel_setup') {
            row.components.forEach(btn => btn.setDisabled(true));
            await i.update({ content: '❌ 트랩 채널 설정이 취소되었습니다.', components: [row] });
            return collector.stop();
        }
        if (i.customId === 'confirm_setup') {
            row.components.forEach(btn => btn.setDisabled(true));
            await i.update({ content: '⏳ 카테고리 및 채널을 생성하고 있습니다. 잠시만 기다려 주세요...', components: [row] });
            try {
                const guild = interaction.guild;
                const category = await guild.channels.create({ name: DEFAULT_CATEGORY_NAME, type: ChannelType.GuildCategory, position: 0 });
                const channel = await guild.channels.create({
                    name: DEFAULT_CHANNEL_NAME,
                    type: ChannelType.GuildText,
                    permissionOverwrites: [{ id: guild.roles.everyone.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] }],
                    parent: category.id
                });
                const welcomeMessage = await channel.send({ content: DEFAULT_WARNING_MESSAGE });
                config.guilds[interaction.guildId] = normalizeGuildSettings({
                    categoryId: category.id,
                    channelId: channel.id,
                    messageId: welcomeMessage.id,
                });
                saveConfig(config);
                await interaction.editReply({
                    content: '✅ 카테고리 및 트랩 채널 생성이 완료되었습니다. 다시 `/채널 설정`을 실행하면 설정 패널이 열립니다.\n**만약 온보딩이 활성화된 서버라면, 채널 생성 직후 온보딩 → 기본 채널 에서 채널을 지정해주세요!**',
                    components: []
                });
            } catch (error) {
                console.error(error);
                await interaction.editReply({ content: '❌ 채널 설정 중 오류가 발생했습니다. 권한을 확인해 주세요.', components: [] });
            }
            collector.stop();
        }
    });
    collector.on('end', async (collected, reason) => {
        if (reason === 'time') {
            row.components.forEach(btn => btn.setDisabled(true));
            await interaction.editReply({ content: '⏰ 시간 초과로 인해 설정 요청이 만료되었습니다.', components: [row] });
        }
    });
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('채널')
        .setDescription('서버별 설정')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addSubcommand(sub => sub.setName('설정').setDescription('서버에 트랩 기능을 활성화하거나 설정 패널을 엽니다.'))
        .addSubcommand(sub => sub.setName('해제').setDescription('서버에 활성화된 트랩 기능을 해제합니다.')),

    async execute(interaction) {
        const config = loadConfig();
        if (interaction.options.getSubcommand() === '설정') {
            if (config.guilds[interaction.guildId]) {
                normalizeGuildSettings(config.guilds[interaction.guildId]);
                saveConfig(config);
                return await showPanel(interaction);
            }
            return await createTrap(interaction, config);
        }
        return await deleteTrap(interaction);
    },

    async handleInteraction(interaction) {
        if (interaction.isMessageComponent()) return await handleComponent(interaction);
        if (interaction.isModalSubmit()) return await handleModal(interaction);
        return false;
    }
};
