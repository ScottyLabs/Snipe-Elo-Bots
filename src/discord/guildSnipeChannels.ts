/** Per-server override set with /setsnipechannel. */
export const SNIPE_CHANNEL_META_KEY = "discord_snipe_channel_id";

export function parseGuildSnipeChannels(): Map<string, string> {
  const m = new Map<string, string>();
  const multi = process.env.DISCORD_GUILD_SNIPE_CHANNELS?.trim();
  if (multi) {
    for (const part of multi.split(",")) {
      const seg = part.trim();
      if (!seg) continue;
      const idx = seg.indexOf(":");
      if (idx <= 0) continue;
      const guildId = seg.slice(0, idx).trim();
      const channelId = seg.slice(idx + 1).trim();
      if (guildId && channelId) m.set(guildId, channelId);
    }
  }
  if (m.size === 0) {
    const g = process.env.DISCORD_GUILD_ID?.trim();
    const c = process.env.DISCORD_SNIPE_CHANNEL_ID?.trim();
    if (g && c) m.set(g, c);
  }
  // Empty is allowed: moderators can set per-guild channel later with /setsnipechannel.
  return m;
}
