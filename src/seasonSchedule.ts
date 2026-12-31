import { calendarDateKeyInTimeZone } from "./bounty";
import { bountyEnv } from "./bountyEnv";
import { config } from "./config";
import type { EloDb, HallOfFameSnapshotRow } from "./db";
import { computeHallOfFameAwards, type HallOfFameAward } from "./hallOfFameAwards";
import { canonicalLeaderboardLabel } from "./identityMap";
import { opsLog } from "./opsLog";
import { latestEndedSemester } from "./semesters";
import { escapeSlackLeaderboardName } from "./slackDisplayNames";

const LAST_CLOSED_KEY = "last_closed_season";
const MAX_TIED_NAMES = 3;

type SeasonSlackClient = {
  chat: {
    postMessage: (a: {
      channel: string;
      text: string;
      parse: "none";
      link_names: boolean;
      unfurl_links: boolean;
    }) => Promise<unknown>;
  };
};

type ClosedSeason = { label: string; snapshot: HallOfFameSnapshotRow[]; awards: HallOfFameAward[] };

function formatDay(dateKey: string, plusDays = 0): string {
  const d = new Date(`${dateKey}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + plusDays);
  return d.toLocaleDateString("en-US", { timeZone: "UTC", dateStyle: "long" });
}

/** Archives the last finished semester and resets ratings, once. Returns null when there is nothing to close. */
export function closeEndedSeason(db: EloDb, guildId: string, now: number): ClosedSeason | null {
  const { label, previousLastDay, lastDay } = latestEndedSemester(calendarDateKeyInTimeZone(now, bountyEnv.timezone));
  if (db.getMeta(guildId, LAST_CLOSED_KEY) === label) return null;

  const snipes = db.getSeasonSnipes(guildId, 0).filter((s) => {
    const day = calendarDateKeyInTimeZone(s.createdAt, bountyEnv.timezone);
    return day > previousLastDay && day <= lastDay;
  });
  if (snipes.length === 0) {
    db.setMeta(guildId, LAST_CLOSED_KEY, label);
    opsLog("season.skipped_empty", { guildId, label });
    return null;
  }

  const snapshot = db.getAllPlayersSorted(guildId).map((p, i) => ({
    rank: i + 1,
    playerId: p.playerId,
    displayName: canonicalLeaderboardLabel(p.playerId),
    rating: p.rating,
  }));
  const awards = computeHallOfFameAwards(snipes, canonicalLeaderboardLabel);
  db.closeSeason(
    { guildId, title: label, subtitle: `${formatDay(previousLastDay, 1)} to ${formatDay(lastDay)}`, snapshot, awards },
    LAST_CLOSED_KEY
  );
  opsLog("season.closed", { guildId, label, players: snapshot.length, snipes: snipes.length });
  return { label, snapshot, awards };
}

export function seasonAnnouncement({ label, snapshot, awards }: ClosedSeason): string {
  // Escaping removes "<" and ">", which Slack needs for any mention, so names can't ping.
  const podium = snapshot.slice(0, 3).map((r) => `${r.rank}. ${escapeSlackLeaderboardName(r.displayName)} (${r.rating})`);
  const awardLines = awards.map((a) => {
    const names = a.winners.slice(0, MAX_TIED_NAMES).map(escapeSlackLeaderboardName).join(", ");
    const more = a.winners.length - MAX_TIED_NAMES;
    return `• *${a.title}*: ${names}${more > 0 ? ` and ${more} more` : ""} (${a.stat})`;
  });
  const base = config.slack.graphPublicBaseUrl;
  return [
    `*Season ${label} is over.* Everyone's rating is back to ${config.elo.initialRating}.`,
    "",
    ...podium,
    "",
    "*Awards*",
    ...awardLines,
    ...(base ? ["", `<${base}/hof/|See the Hall of Fame>`] : []),
  ].join("\n");
}

/** Closes the shared Slack + Discord pool's season after each CMU semester. Also catches up after downtime. */
export function startSeasonScheduler(client: SeasonSlackClient, db: EloDb, guildId: string, channelId: string): void {
  const tick = async () => {
    try {
      const closed = closeEndedSeason(db, guildId, Date.now());
      if (!closed) return;
      await client.chat.postMessage({
        channel: channelId,
        text: seasonAnnouncement(closed),
        parse: "none",
        link_names: false,
        unfurl_links: false,
      });
    } catch (e) {
      console.error("[season] close or announcement failed:", e);
      opsLog("season.failed", { guildId, error: e instanceof Error ? e.message : String(e) });
    }
  };
  setInterval(() => void tick(), 60_000);
  void tick();
}
