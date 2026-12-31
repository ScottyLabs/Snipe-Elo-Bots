import { calendarDateKeyInTimeZone } from "./bounty";
import { bountyEnv } from "./bountyEnv";
import { config } from "./config";
import type { EloDb, HallOfFameSnapshotRow } from "./db";
import { computeHallOfFameAwards, type HallOfFameAward, type SeasonSnipe } from "./hallOfFameAwards";
import { canonicalPlayerName } from "./identityMap";
import { opsLog } from "./opsLog";
import { latestEndedSemester, type Semester } from "./semesters";
import { escapeSlackLeaderboardName } from "./slackDisplayNames";
import { createSnipeLinker, type SnipeLinker } from "./snipeLinks";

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

function semesterSnipes(db: EloDb, guildId: string, { previousLastDay, lastDay }: Semester): SeasonSnipe[] {
  return db.getSeasonSnipes(guildId, 0).filter((s) => {
    const day = calendarDateKeyInTimeZone(s.createdAt, bountyEnv.timezone);
    return day > previousLastDay && day <= lastDay;
  });
}

/**
 * 26F was saved with links to Slack, which hides messages after 90 days. Rebuilds it from the kept snipes
 * with Discord links, leaving ranks and ratings alone. Can be deleted once it has run in production.
 */
export async function rebuildSlackLinkedSeason(
  db: EloDb,
  guildId: string,
  now: number,
  linkOf: SnipeLinker
): Promise<void> {
  const semester = latestEndedSemester(calendarDateKeyInTimeZone(now, bountyEnv.timezone));
  const cycle = db.listHallOfFameCycles(guildId).find((c) => c.title === semester.label);
  if (!cycle?.awards.some((a) => a.winners.some((w) => w.link?.includes(".slack.com/")))) return;
  const awards = await computeHallOfFameAwards(semesterSnipes(db, guildId, semester), canonicalPlayerName, linkOf);
  db.updateHallOfFameCycle(cycle.cycleId, cycle.snapshot, awards);
  opsLog("season.rebuilt", { guildId, label: semester.label });
}

/** Archives the last finished semester and resets ratings, once. Returns null when there is nothing to close. */
export async function closeEndedSeason(
  db: EloDb,
  guildId: string,
  now: number,
  linkOf: SnipeLinker
): Promise<ClosedSeason | null> {
  const semester = latestEndedSemester(calendarDateKeyInTimeZone(now, bountyEnv.timezone));
  const { label, previousLastDay, lastDay } = semester;
  if (db.getMeta(guildId, LAST_CLOSED_KEY) === label) return null;

  const snipes = semesterSnipes(db, guildId, semester);
  if (snipes.length === 0) {
    db.setMeta(guildId, LAST_CLOSED_KEY, label);
    opsLog("season.skipped_empty", { guildId, label });
    return null;
  }

  const awards = await computeHallOfFameAwards(snipes, canonicalPlayerName, linkOf);
  // Nothing below waits, so no snipe can land between saving the ratings and resetting them.
  if (db.getMeta(guildId, LAST_CLOSED_KEY) === label) return null;
  const snapshot = db.getAllPlayersSorted(guildId).map((p, i) => ({
    rank: i + 1,
    playerId: p.playerId,
    displayName: canonicalPlayerName(p.playerId),
    rating: p.rating,
  }));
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
    const names = a.winners
      .slice(0, MAX_TIED_NAMES)
      .map((w) => escapeSlackLeaderboardName(w.names.join(" & ") + (w.victims ? ` [${w.victims}]` : "")))
      .join("; ");
    const more = a.winners.length - MAX_TIED_NAMES;
    const tie = a.winners.length > 1 ? ` (${a.winners.length}-way tie)` : "";
    return `• *${a.title}*${tie}: ${names}${more > 0 ? ` and ${more} more` : ""} (${a.stat})`;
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
  let rebuilt = false;
  const tick = async () => {
    try {
      const linkOf = createSnipeLinker(db, guildId);
      if (!rebuilt) {
        await rebuildSlackLinkedSeason(db, guildId, Date.now(), linkOf);
        rebuilt = true;
      }
      const closed = await closeEndedSeason(db, guildId, Date.now(), linkOf);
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
