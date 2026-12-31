import dotenv from "dotenv";
import { parseLeaderboardTopN } from "../leaderboardConfig";
import { parseGuildSnipeChannels } from "./guildSnipeChannels";
dotenv.config({ quiet: true });

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return v.trim();
}

const guildSnipeChannels = parseGuildSnipeChannels();

/** Pre-migration rows in the Discord SQLite file are attributed to this guild (prefer DISCORD_GUILD_ID when set). */
function tenantIdForLegacyMigration(map: Map<string, string>): string {
  const fromEnv = process.env.DISCORD_GUILD_ID?.trim();
  if (fromEnv) return fromEnv;
  const first = map.keys().next().value;
  if (first) return first;
  // No configured guild yet; use a stable placeholder tenant for legacy rows.
  return "__discord__";
}

export const discordConfig = {
  token: requireEnv("DISCORD_BOT_TOKEN"),
  applicationId: requireEnv("DISCORD_APPLICATION_ID"),
  guildSnipeChannels,
  tenantIdForLegacyMigration: tenantIdForLegacyMigration(guildSnipeChannels),
  dbPath: process.env.DISCORD_DB_PATH ?? process.env.DB_PATH ?? "./snipe-elo-discord.sqlite3",
  snipeRequireImage: !["0", "false", "no", "off"].includes(
    (process.env.SNIPE_REQUIRE_IMAGE ?? "true").toLowerCase()
  ),
  leaderboardTopN: parseLeaderboardTopN(process.env.LEADERBOARD_TOP_N),
  leaderboardPageSize: Math.max(3, Number(process.env.LEADERBOARD_PAGE_SIZE ?? 12)),
  leaderboardTitle: process.env.LEADERBOARD_TITLE ?? "ELO Leaderboard",
  /** Public base URL for the snipe graph site (no trailing slash), e.g. https://your-app.up.railway.app */
  graphPublicBaseUrl: (process.env.GRAPH_PUBLIC_BASE_URL ?? "").replace(/\/$/, ""),
  bridgedGuildId: process.env.DISCORD_BRIDGED_GUILD_ID?.trim() || null,
};
