const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('이용약관')
        .setDescription('서비스 이용약관 링크를 확인합니다.'),

    async execute(interaction) {
        const termsUrl = 'https://e2press0.notion.site/3870b076835d807d8a61d4bf3971b358'; 

        const row = new ActionRowBuilder()
            .addComponents(
                new ButtonBuilder()
                    .setLabel('📄 이용약관 보기')
                    .setStyle(ButtonStyle.Link)
                    .setURL(termsUrl)
            );

        await interaction.reply({
            content: ' 아래 버튼을 클릭하면 서비스 이용약관 페이지로 이동합니다.',
            components: [row],
            flags: [MessageFlags.Ephemeral] 
        });
    },
};