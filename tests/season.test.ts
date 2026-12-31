import "./env";
import assert from "node:assert/strict";
import { test } from "node:test";
import { EloDb } from "../src/db";
import { initIdentityMap } from "../src/identityMap";
import { closeEndedSeason, rebuildSlackLinkedSeason, seasonAnnouncement } from "../src/seasonSchedule";
import { latestEndedSemester } from "../src/semesters";

test("semesters end the day after the last exam day", () => {
  const cases = {
    "2026-12-14": "26M",
    "2026-12-15": "26F",
    "2027-05-11": "26F",
    "2027-05-12": "27S",
    "2027-08-07": "27M",
    // Past the dates CMU has published.
    "2029-01-01": "28F",
    "2029-05-16": "29S",
  };
  for (const [today, label] of Object.entries(cases)) assert.equal(latestEndedSemester(today).label, label, today);
  assert.deepEqual(latestEndedSemester("2026-12-31"), { label: "26F", previousLastDay: "2026-07-31", lastDay: "2026-12-14" });
});

test("a season closes once, resets ratings, keeps snipes and can't ping", async (t) => {
  const db = new EloDb(":memory:");
  t.after(() => db.close());
  initIdentityMap(db);
  const linkOf = async () => "https://discord.com/channels/1/2/3";
  db.updateProfileDisplayName("slack:U1", "slack", "<!channel> <@U1>");
  const snipe = { guildId: "shared", type: "snipe" as const, channelId: "C1", threadTs: "1", sourceMessageTs: null };

  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-07-31T16:00:00Z") });
  db.applySnipe({ ...snipe, sniperId: "2", snipedIds: ["3"] });
  t.mock.timers.setTime(Date.parse("2026-10-01T16:00:00Z"));
  db.applySnipe({ ...snipe, sniperId: "slack:U1", snipedIds: ["2"] });
  t.mock.timers.setTime(Date.parse("2026-12-20T16:00:00Z"));
  db.applySnipe({ ...snipe, sniperId: "2", snipedIds: ["3"] });

  const closed = await closeEndedSeason(db, "shared", Date.now(), linkOf);
  assert.equal(closed?.label, "26F");
  // Only the October snipe falls inside 26F.
  assert.equal(closed.awards.find((a) => a.key === "most_snipes")?.stat, "1 snipe");
  assert.equal(db.listHallOfFameCycles("shared")[0].subtitle, "August 1, 2026 to December 14, 2026");
  assert.ok(db.getAllPlayersSorted("shared").every((p) => p.rating === 1000));
  assert.equal(db.getSeasonSnipes("shared", 0).length, 3);
  assert.doesNotMatch(seasonAnnouncement(closed), /<[@!#]/);

  // 26F as production saved it, with Slack links. Ratings must survive the rebuild.
  const [saved] = db.listHallOfFameCycles("shared");
  const slackLinks = saved.awards.map((a) => ({
    ...a,
    winners: a.winners.map((w) => (w.victims ? { ...w, link: "https://scottylabs.slack.com/archives/C1/p1" } : w)),
  }));
  assert.notDeepEqual(slackLinks, saved.awards);
  db.updateHallOfFameCycle(saved.cycleId, saved.snapshot, slackLinks);
  await rebuildSlackLinkedSeason(db, "shared", Date.now(), linkOf);
  assert.deepEqual(db.listHallOfFameCycles("shared")[0], saved);

  assert.equal(await closeEndedSeason(db, "shared", Date.now(), linkOf), null);
  // Deleting a bad archive must not close the season again with reset ratings.
  db.deleteLatestHallOfFameCycle("shared");
  assert.equal(await closeEndedSeason(db, "shared", Date.now(), linkOf), null);
});
