import type { EloDb } from "./db";
import { parseGuildSnipeChannels, SNIPE_CHANNEL_META_KEY } from "./discord/guildSnipeChannels";
import type { SeasonSnipe } from "./hallOfFameAwards";
import { canonicalPlayerName } from "./identityMap";
import { opsLog } from "./opsLog";

export type SnipeLinker = (
  snipe: Pick<SeasonSnipe, "channelId" | "messageId" | "sniperId">
) => Promise<string | null>;

type DiscordMessage = {
  id: string;
  timestamp: string;
  author: { username: string };
  attachments: { content_type?: string }[];
  /** Set on bridged messages, and on bots' replies to commands. */
  webhook_id?: string;
  interaction_metadata?: unknown;
};

const DISCORD_EPOCH_MS = 1420070400000n;
/** Clocks can differ slightly, and the bridge can lag. */
const EARLIEST_COPY_MS = -5_000;
const LATEST_COPY_MS = 5 * 60_000;

/** The bridge posts under the sender's Slack name, so look for the sniper's name just after the Slack message. */
async function findBridgedCopy(snipeChannelId: string, slackTs: string, sniperName: string): Promise<string | null> {
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  if (!token) return null;
  const sentAt = Math.floor(Number(slackTs) * 1000);
  const after = (BigInt(sentAt + EARLIEST_COPY_MS) - DISCORD_EPOCH_MS) << 22n;
  const res = await fetch(`https://discord.com/api/v10/channels/${snipeChannelId}/messages?after=${after}&limit=100`, {
    headers: { Authorization: `Bot ${token}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    // Temporary problems throw, so the season job tries again in a minute.
    if (res.status === 429 || res.status >= 500) throw new Error(`Discord message lookup failed: HTTP ${res.status}`);
    opsLog("snipeLinks.lookupDenied", { status: res.status, snipeChannelId });
    return null;
  }

  const copies = ((await res.json()) as DiscordMessage[])
    .filter((m) => m.webhook_id && !m.interaction_metadata && Date.parse(m.timestamp) <= sentAt + LATEST_COPY_MS)
    .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  const byName = copies.find((m) => m.author.username.trim().toLowerCase() === sniperName.trim().toLowerCase());
  if (byName) return byName.id;
  // The sniper may have changed their name since. Only trust another photo if it's the only one.
  const photos = copies.filter((m) => m.attachments.some((a) => a.content_type?.startsWith("image/")));
  if (photos.length === 1) return photos[0].id;
  opsLog("snipeLinks.copyNotFound", { slackTs, copies: copies.length, photos: photos.length });
  return null;
}

/** Links to snipes on Discord. Slack snipes link to their bridged copy, because Slack hides messages after 90 days. */
export function createSnipeLinker(db: EloDb, tenantId: string): SnipeLinker {
  const guildId = process.env.DISCORD_BRIDGED_GUILD_ID?.trim();
  if (!guildId) return async () => null;
  const snipeChannelId = db.getMeta(tenantId, SNIPE_CHANNEL_META_KEY) ?? parseGuildSnipeChannels().get(guildId);

  return async ({ channelId, messageId, sniperId }) => {
    if (!messageId) return null;
    // Discord channel IDs are all digits; Slack's start with a letter.
    if (/^\d+$/.test(channelId)) return `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;
    if (!snipeChannelId) return null;
    const copyId = await findBridgedCopy(snipeChannelId, messageId, canonicalPlayerName(sniperId));
    return copyId && `https://discord.com/channels/${guildId}/${snipeChannelId}/${copyId}`;
  };
}
