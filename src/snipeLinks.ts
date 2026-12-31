import type { SeasonSnipe } from "./hallOfFameAwards";

export type SlackAuthClient = { auth: { test: () => Promise<{ url?: string }> } };
export type SnipeLinker = (snipe: Pick<SeasonSnipe, "channelId" | "messageId">) => string | null;

/** Builds links to snipe messages. Only people in the workspace or server can open them. */
export async function createSnipeLinker(slack: SlackAuthClient | null): Promise<SnipeLinker> {
  // Looks like "https://workspace.slack.com/".
  const slackUrl = slack ? (await slack.auth.test()).url : undefined;
  const discordGuildId = process.env.DISCORD_BRIDGED_GUILD_ID?.trim();
  return ({ channelId, messageId }) => {
    if (!messageId) return null;
    // Discord channel IDs are all digits; Slack's start with a letter.
    if (/^\d+$/.test(channelId)) {
      return discordGuildId ? `https://discord.com/channels/${discordGuildId}/${channelId}/${messageId}` : null;
    }
    return slackUrl ? `${slackUrl}archives/${channelId}/p${messageId.replace(".", "")}` : null;
  };
}
