import { bountyEnv } from "./bountyEnv";
import type { SnipeLinker } from "./snipeLinks";

/** One sniper/sniped pair from a snipe that still counts (not undone). */
export type SeasonSnipe = {
  snipeId: string;
  type: string;
  createdAt: number;
  sniperId: string;
  snipedId: string;
  sniperBefore: number;
  snipedBefore: number;
  sniperDelta: number;
  channelId: string;
  /** The message with the snipe. For Discord makeup snipes, the bot's reply. */
  messageId: string | null;
};

/** One person, or two for awards shared by a pair. `playerIds` lines up with `names`. */
export type AwardEntry = { names: string[]; playerIds: string[] };

/** Stored as final text, so past seasons never change when award wording does. */
export type HallOfFameAward = {
  key: string;
  title: string;
  charge: string;
  stat: string;
  /** More than one entry means a tie. Awards about a single snipe also say who was hit and link to it. */
  winners: (AwardEntry & { victims?: string; link?: string | null })[];
  /** The next best scores, each with everyone who tied on it. */
  runnersUp: { stat: string; entries: AwardEntry[] }[];
};

type AwardRule = {
  key: string;
  title: string;
  charge: string;
  stat: (n: number) => string;
  /** Score per player ID, or per "idA|idB" for awards shared by a pair. */
  score: (snipes: SeasonSnipe[]) => Map<string, number>;
  /** For awards about a single snipe: the rows of the snipe that scored `n`. */
  winningSnipe?: (snipesByWinner: SeasonSnipe[], n: number) => SeasonSnipe[];
  victimsLabel?: string;
};

const RUNNER_UP_SCORES = 2;

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function countBy(snipes: SeasonSnipe[], keyOf: (s: SeasonSnipe) => string): Map<string, number> {
  const m = new Map<string, number>();
  for (const s of snipes) m.set(keyOf(s), (m.get(keyOf(s)) ?? 0) + 1);
  return m;
}

function keepMax(m: Map<string, number>, key: string, n: number): void {
  if (n > (m.get(key) ?? 0)) m.set(key, n);
}

const hourFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: bountyEnv.timezone,
  hour: "numeric",
  hourCycle: "h23",
});

const RULES: AwardRule[] = [
  {
    key: "most_snipes",
    title: "Touch Grass Award",
    charge: "Most snipes",
    stat: (n) => plural(n, "snipe"),
    score: (snipes) => countBy(snipes, (s) => s.sniperId),
  },
  {
    key: "most_sniped",
    title: "Main Character",
    charge: "Sniped more than anyone else",
    stat: (n) => `Sniped ${plural(n, "time")}`,
    score: (snipes) => countBy(snipes, (s) => s.snipedId),
  },
  {
    key: "rivalry",
    title: "Get a Room",
    charge: "Most snipes between two people",
    stat: (n) => `${plural(n, "snipe")} between them`,
    score: (snipes) => countBy(snipes, (s) => [s.sniperId, s.snipedId].sort().join("|")),
  },
  {
    key: "pacifist",
    title: "Pacifist",
    charge: "Sniped the most without ever sniping back",
    stat: (n) => `Sniped ${plural(n, "time")}, 0 snipes`,
    score: (snipes) => {
      const snipers = new Set(snipes.map((s) => s.sniperId));
      return countBy(snipes.filter((s) => !snipers.has(s.snipedId)), (s) => s.snipedId);
    },
  },
  {
    key: "night",
    title: "Go to Bed",
    charge: "Most snipes between midnight and 6 AM",
    stat: (n) => plural(n, "late-night snipe"),
    // Makeup snipes are saved when they are entered, not when they happened.
    score: (snipes) =>
      countBy(
        snipes.filter((s) => s.type === "snipe" && Number(hourFormat.format(s.createdAt)) < 6),
        (s) => s.sniperId
      ),
  },
  {
    key: "variety",
    title: "Equal Opportunity Menace",
    charge: "Most different people sniped",
    stat: (n) => plural(n, "different victim"),
    score: (snipes) => {
      const pairs = new Map(snipes.map((s) => [`${s.sniperId}|${s.snipedId}`, s]));
      return countBy([...pairs.values()], (s) => s.sniperId);
    },
  },
  {
    key: "group",
    title: "Family Photo",
    charge: "Most people in one snipe",
    stat: (n) => `${n} people at once`,
    score: (snipes) => {
      const sniperOf = new Map(snipes.map((s) => [s.snipeId, s.sniperId]));
      const best = new Map<string, number>();
      for (const [snipeId, n] of countBy(snipes, (s) => s.snipeId)) {
        if (n > 1) keepMax(best, sniperOf.get(snipeId)!, n);
      }
      return best;
    },
    winningSnipe: (snipes, n) => {
      const [snipeId] = [...countBy(snipes, (s) => s.snipeId)].find(([, count]) => count === n)!;
      return snipes.filter((s) => s.snipeId === snipeId);
    },
    victimsLabel: "In the photo",
  },
  {
    key: "upset",
    title: "Giant Slayer",
    charge: "Biggest rating gap overcome",
    stat: (n) => `Target was ${plural(n, "point")} higher`,
    score: (snipes) => {
      const best = new Map<string, number>();
      for (const s of snipes) {
        if (s.sniperDelta > 0) keepMax(best, s.sniperId, s.snipedBefore - s.sniperBefore);
      }
      return best;
    },
    winningSnipe: (snipes, n) => [snipes.find((s) => s.sniperDelta > 0 && s.snipedBefore - s.sniperBefore === n)!],
    victimsLabel: "The giant",
  },
];

/** Awards nobody qualified for are left out. */
export async function computeHallOfFameAwards(
  snipes: SeasonSnipe[],
  nameOf: (playerId: string) => string,
  linkOf: SnipeLinker
): Promise<HallOfFameAward[]> {
  const entryOf = (key: string): AwardEntry => {
    const playerIds = key.split("|");
    return { names: playerIds.map(nameOf), playerIds };
  };
  const awards: HallOfFameAward[] = [];
  for (const rule of RULES) {
    const ranked = [...rule.score(snipes)].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    if (ranked.length === 0) continue;
    const top = ranked[0][1];
    const winners = ranked.filter(([, n]) => n === top);
    const nextScores = [...new Set(ranked.map(([, n]) => n))].slice(1, 1 + RUNNER_UP_SCORES);
    awards.push({
      key: rule.key,
      title: rule.title,
      charge: rule.charge,
      stat: rule.stat(top),
      winners: await Promise.all(winners.map(async ([key]) => {
        if (!rule.winningSnipe) return entryOf(key);
        const hit = rule.winningSnipe(snipes.filter((s) => s.sniperId === key), top);
        return {
          ...entryOf(key),
          victims: `${rule.victimsLabel}: ${hit.map((s) => nameOf(s.snipedId)).join(", ")}`,
          link: await linkOf(hit[0]),
        };
      })),
      runnersUp: nextScores.map((score) => ({
        stat: rule.stat(score),
        entries: ranked.filter(([, n]) => n === score).map(([key]) => entryOf(key)),
      })),
    });
  }
  return awards;
}
