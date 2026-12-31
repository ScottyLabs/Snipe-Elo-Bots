import "./env";
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { EloDb } from "../src/db";
import { computeHallOfFameAwards } from "../src/hallOfFameAwards";
import { handleHallOfFameRequest } from "../src/hallOfFameHttp";
import { canonicalLeaderboardLabel, initIdentityMap } from "../src/identityMap";

test("awards pick the right winners, ties and time window", () => {
  // Eastern time: 2 AM and 6 AM on Sep 1.
  const night = Date.parse("2026-09-01T06:00:00Z");
  const morning = Date.parse("2026-09-01T10:00:00Z");
  const snipe = (snipeId: string, sniperId: string, snipedId: string, createdAt = morning, extra = {}) => ({
    snipeId, sniperId, snipedId, createdAt, type: "snipe", sniperBefore: 1000, snipedBefore: 1000, sniperDelta: 16, ...extra,
  });
  const awards = computeHallOfFameAwards(
    [
      snipe("1", "ann", "bob", night),
      snipe("2", "bob", "ann", morning, { snipedBefore: 1100 }),
      snipe("3", "ann", "cat"),
      snipe("3", "ann", "dan"),
      snipe("4", "bob", "cat", night, { type: "makeup" }),
      // On cooldown: no rating change, so it can't win Giant Slayer.
      snipe("5", "bob", "cat", morning, { snipedBefore: 1900, sniperDelta: 0 }),
    ],
    (id) => id
  );
  const got = Object.fromEntries(awards.map((a) => [a.key, [a.winners.map((w) => [...w.names, w.victims].filter(Boolean).join(" / ")), a.stat]]));
  assert.deepEqual(got, {
    most_snipes: [["ann", "bob"], "3 snipes"],
    most_sniped: [["cat"], "Sniped 3 times"],
    rivalry: [["ann / bob", "bob / cat"], "2 snipes between them"],
    pacifist: [["cat"], "Sniped 3 times, 0 snipes"],
    night: [["ann"], "1 late-night snipe"],
    variety: [["ann"], "3 different victims"],
    group: [["ann / In the photo: cat, dan"], "2 people at once"],
    upset: [["bob / The giant: ann"], "Target was 100 points higher"],
  });
  // Runners-up who tie are all kept, under one score.
  assert.deepEqual(awards.find((a) => a.key === "most_sniped")?.runnersUp, [
    { stat: "Sniped 1 time", entries: [{ names: ["ann"] }, { names: ["bob"] }, { names: ["dan"] }] },
  ]);
});

test("shared-pool season archives with awards and shows next to old Slack seasons", async (t) => {
  const db = new EloDb(":memory:");
  initIdentityMap(db);
  db.upsertPlayerProfile({ canonicalId: "1", slackId: "U1", discordId: "1", source: "manual" });
  db.updateProfileDisplayName("1", "slack", "Ann Slack");
  db.updateProfileDisplayName("1", "discord", "ann");
  db.updateProfileDisplayName("slack:U2", "slack", "Bob Slack");
  db.updateProfileDisplayName("3", "discord", "cat");
  db.insertHallOfFameCycle({ guildId: "__slack__", title: "Season 1", closedAt: 1, snapshot: [] });
  const snipe = { guildId: "shared", type: "snipe" as const, channelId: "C1", threadTs: "1", sourceMessageTs: null };
  db.applySnipe({ ...snipe, sniperId: "1", snipedIds: ["slack:U2", "3"] });

  const server = http.createServer((req, res) => {
    void handleHallOfFameRequest(req, res, {
      db,
      getGuild: async () => null,
      guildDisplayName: async () => "ScottyLabs",
      resolveDisplayNamesForGuild: async () => new Map(),
      isGuildResolvableForPlayerPanel: async () => true,
      filterGraphHumanPlayerIds: async (_g, ids) => new Set(ids),
      getGraphExcludedSelfPlayerIds: async () => new Set(),
    });
  });
  server.listen(0);
  await once(server, "listening");
  t.after(() => {
    server.close();
    db.close();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/hof`;
  const archive = (body: object) =>
    fetch(`${base}/archive`, { method: "POST", headers: { Authorization: "Bearer admin" }, body: JSON.stringify(body) });

  assert.equal((await archive({ title: "Season 2" })).status, 200);
  const { cycles } = (await (await fetch(`${base}/cycles`)).json()) as {
    cycles: { title: string; snapshot: { displayName: string }[]; awards: { key: string; winners: { names: string[] }[] }[] }[];
  };
  assert.deepEqual(cycles.map((c) => c.title), ["Season 2", "Season 1"]);
  // Slack's name when there is one, otherwise Discord's.
  assert.deepEqual(cycles[0].snapshot.map((r) => r.displayName).sort(), ["Ann Slack", "Bob Slack", "cat"]);
  assert.deepEqual(cycles[0].awards.find((a) => a.key === "most_snipes")?.winners, [{ names: ["Ann Slack"] }]);
  assert.deepEqual(cycles[1].awards, []);
  // The chat leaderboard still shows both names when both are known.
  assert.deepEqual(["1", "slack:U2", "3"].map(canonicalLeaderboardLabel), ["Ann Slack || ann", "Bob Slack", "cat"]);

  // Snipes from before the season started don't count.
  const later = (await (await archive({ title: "Empty", startedAt: Date.now() + 60_000 })).json()) as { awards: unknown[] };
  assert.deepEqual(later.awards, []);
});
