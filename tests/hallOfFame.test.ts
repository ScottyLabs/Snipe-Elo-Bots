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
import { createSnipeLinker } from "../src/snipeLinks";

test("awards pick the right winners, ties and time window", async () => {
  // Eastern time: 2 AM and 6 AM on Sep 1.
  const night = Date.parse("2026-09-01T06:00:00Z");
  const morning = Date.parse("2026-09-01T10:00:00Z");
  const snipe = (snipeId: string, sniperId: string, snipedId: string, createdAt = morning, extra = {}) => ({
    snipeId, sniperId, snipedId, createdAt, type: "snipe", sniperBefore: 1000, snipedBefore: 1000, sniperDelta: 16,
    channelId: "C1", messageId: `${snipeId}.5`, ...extra,
  });
  const awards = await computeHallOfFameAwards(
    [
      snipe("1", "ann", "bob", night),
      snipe("2", "bob", "ann", morning, { snipedBefore: 1100 }),
      snipe("3", "ann", "cat"),
      snipe("3", "ann", "dan"),
      snipe("4", "bob", "cat", night, { type: "makeup" }),
      // On cooldown: no rating change, so it can't win Giant Slayer.
      snipe("5", "bob", "cat", morning, { snipedBefore: 1900, sniperDelta: 0 }),
    ],
    (id) => id,
    async (s) => `link ${s.messageId}`
  );
  const got = Object.fromEntries(awards.map((a) => [a.key, [a.winners.map((w) => [...w.names, w.victims, w.link].filter(Boolean).join(" / ")), a.stat]]));
  assert.deepEqual(got, {
    most_snipes: [["ann", "bob"], "3 snipes"],
    most_sniped: [["cat"], "Sniped 3 times"],
    rivalry: [["ann / bob", "bob / cat"], "2 snipes between them"],
    pacifist: [["cat"], "Sniped 3 times, 0 snipes"],
    night: [["ann"], "1 late-night snipe"],
    variety: [["ann"], "3 different victims"],
    group: [["ann / In the photo: cat, dan / link 3.5"], "2 people at once"],
    upset: [["bob / The giant: ann / link 2.5"], "Target was 100 points higher"],
  });
  // Runners-up who tie are all kept, under one score.
  assert.deepEqual(awards.find((a) => a.key === "most_sniped")?.runnersUp, [
    { stat: "Sniped 1 time", entries: ["ann", "bob", "dan"].map((id) => ({ names: [id], playerIds: [id] })) },
  ]);
});

test("shared-pool season archives with awards and shows next to old Slack seasons", async (t) => {
  const db = new EloDb(":memory:");
  db.upsertPlayerProfile({ canonicalId: "1", slackId: "U1", discordId: "1", source: "manual" });
  db.updateProfileDisplayName("1", "slack", "Ann Slack");
  db.updateProfileDisplayName("1", "discord", "ann");
  db.updateProfileDisplayName("slack:U2", "slack", "Bob Slack");
  db.updateProfileDisplayName("3", "discord", "cat");
  // An old plain Slack ID that is linked to Discord.
  db.upsertPlayerProfile({ canonicalId: "4", slackId: "U4", discordId: "4", source: "manual" });
  initIdentityMap(db);
  const old = ["U4", "U5"].map((playerId, i) => ({ rank: i + 1, playerId, displayName: playerId, rating: 1000 }));
  db.insertHallOfFameCycle({ guildId: "__slack__", title: "Season 1", closedAt: 1, snapshot: old });
  const snipe = { guildId: "shared", type: "snipe" as const, channelId: "C1", threadTs: "1", sourceMessageTs: null };
  db.applySnipe({ ...snipe, sniperId: "1", snipedIds: ["slack:U2", "3"] });

  const slack = {
    users: { info: async () => assert.fail("Slack photos are private to the workspace") },
  };
  const server = http.createServer((req, res) => {
    void handleHallOfFameRequest(req, res, {
      db,
      getGuild: async () => null,
      getSlackArchiveClient: () => slack,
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
  assert.deepEqual(cycles[0].awards.find((a) => a.key === "most_snipes")?.winners, [{ names: ["Ann Slack"], playerIds: ["1"] }]);
  assert.deepEqual(cycles[1].awards, []);
  // The chat leaderboard still shows both names when both are known.
  assert.deepEqual(["1", "slack:U2", "3"].map(canonicalLeaderboardLabel), ["Ann Slack || ann", "Bob Slack", "cat"]);

  const realFetch = globalThis.fetch;
  const discordLookups: string[] = [];
  process.env.DISCORD_BOT_TOKEN = "x";
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) =>
    String(url).startsWith("https://discord.com/")
      ? (discordLookups.push(url), Response.json({ avatar: String(url).endsWith("/3") ? null : "abc" }))
      : realFetch(url, init)
  );
  const photo = async (id: string) =>
    (await fetch(`${base}/avatar/${encodeURIComponent(id)}`, { redirect: "manual" })).headers.get("location");
  assert.equal(await photo("1"), "https://cdn.discordapp.com/avatars/1/abc.png?size=256");
  assert.equal(await photo("U4"), "https://cdn.discordapp.com/avatars/4/abc.png?size=256");
  assert.equal(await photo("slack:U2"), null);
  assert.equal(await photo("3"), null);
  assert.equal(await photo("U5"), null);
  // People who aren't on the page can't be looked up.
  assert.equal(await photo("999"), null);
  assert.equal(discordLookups.length, 3);

  // Snipes from before the season started don't count.
  const later = (await (await archive({ title: "Empty", startedAt: Date.now() + 60_000 })).json()) as { awards: unknown[] };
  assert.deepEqual(later.awards, []);
});

test("snipes link to Discord, using the bridged copy for Slack ones", async (t) => {
  process.env.DISCORD_BRIDGED_GUILD_ID = "77";
  process.env.DISCORD_BOT_TOKEN = "x";
  const db = new EloDb(":memory:");
  t.after(() => db.close());
  db.setMeta("shared", "discord_snipe_channel_id", "88");
  db.updateProfileDisplayName("slack:U1", "slack", "Nandan Nair");
  initIdentityMap(db);

  // 2026-09-14T23:13:55.861Z
  const slackSnipe = { channelId: "C04V9AX1Q79", messageId: "1789427635.861629", sniperId: "slack:U1" };
  const message = (id: string, username: string, secondsAfter: number, extra = {}) => ({
    id, author: { username }, timestamp: new Date(1789427635861 + secondsAfter * 1000).toISOString(),
    webhook_id: "5", attachments: [{ content_type: "image/jpeg" }], ...extra,
  });
  let status = 200;
  let messages: unknown[] = [];
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    urls.push(url);
    return Response.json(messages, { status });
  });
  const linkOf = createSnipeLinker(db, "shared");

  // Discord snipes need no lookup.
  assert.equal(await linkOf({ channelId: "88", messageId: "99", sniperId: "2" }), "https://discord.com/channels/77/88/99");
  assert.equal(await linkOf({ channelId: "88", messageId: null, sniperId: "2" }), null);
  assert.equal(urls.length, 0);

  // Newest first, like Discord. Not a person who typed the name, someone else's photo, or a later one.
  messages = [
    message("6", "Nandan Nair", 3600),
    message("5", "Nandan Nair", 40),
    message("4", "nandan nair", 3),
    message("3", "Someone Else", 2),
    message("2", "Nandan Nair", 1, { webhook_id: undefined }),
  ];
  assert.equal(await linkOf(slackSnipe), "https://discord.com/channels/77/88/4");
  // The search starts 5 seconds before the Slack message.
  const after = BigInt(new URL(urls[0]).searchParams.get("after")!);
  assert.equal(Number((after >> 22n) + 1420070400000n), 1789427635861 - 5000);

  // Renamed since: fine if there's one bridged photo, but never a guess between two.
  messages = [message("7", "Old Name", 2)];
  assert.equal(await linkOf(slackSnipe), "https://discord.com/channels/77/88/7");
  messages = [message("8", "Other", 9), message("7", "Old Name", 2)];
  assert.equal(await linkOf(slackSnipe), null);

  // No access means no link; an outage means try again later.
  status = 403;
  assert.equal(await linkOf(slackSnipe), null);
  status = 503;
  await assert.rejects(linkOf(slackSnipe));
});
