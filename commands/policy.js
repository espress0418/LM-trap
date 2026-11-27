const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('개인정보')
        .setDescription('개인정보 처리방침 링크를 확인합니다.'),

    async execute(interaction) {
        const privacyUrl = 'https://e2press0.notion.site/3870b076835d807e8701fbe94d184d3a'; 

        const row = new ActionRowBuilder()
            .addComponents(
                new ButtonBuilder()
                    .setLabel('🔒 개인정보 처리방침 보기')
                    .setStyle(ButtonStyle.Link)
                    .setURL(privacyUrl)
            );

        await interaction.reply({
            content: ' 아래 버튼을 클릭하면 개인정보 처리방침 페이지로 이동합니다.',
            components: [row],
            flags: [MessageFlags.Ephemeral]
        });
    },
};