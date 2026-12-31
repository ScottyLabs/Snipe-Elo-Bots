import { discordIdForCanonical, slackIdForCanonical, toCanonical } from "./identityMap";

const CACHE_TTL_MS = 10 * 60 * 1000;
const discordCache = new Map<string, { url: string | null; expiresAt: number }>();

async function discordAvatarUrl(discordId: string): Promise<string | null> {
  const hit = discordCache.get(discordId);
  if (hit && hit.expiresAt > Date.now()) return hit.url;
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  if (!token) return null;

  const res = await fetch(`https://discord.com/api/v10/users/${discordId}`, {
    headers: { Authorization: `Bot ${token}` },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  const user = res?.ok ? ((await res.json()) as { avatar: string | null }) : null;
  const url = user?.avatar ? `https://cdn.discordapp.com/avatars/${discordId}/${user.avatar}.png?size=256` : null;
  discordCache.set(discordId, { url, expiresAt: Date.now() + CACHE_TTL_MS });
  return url;
}

/**
 * The player's own Discord photo, or null if they have none or aren't linked to Discord.
 * Slack photos are left out on purpose: they're private to the workspace, and the hall of fame is public.
 */
export async function playerAvatarUrl(playerId: string): Promise<string | null> {
  // Seasons from before the pools merged use plain Slack IDs.
  const slackId = /^[UW]/.test(playerId) ? playerId : slackIdForCanonical(playerId);
  const discordId = discordIdForCanonical(slackId ? toCanonical("slack", slackId) : playerId);
  return discordId ? discordAvatarUrl(discordId) : null;
}
