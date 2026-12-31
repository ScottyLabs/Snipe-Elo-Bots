const MAX_TIED = 3;
const MAX_TOP = 6;

/** Text always goes in as text, never as HTML: names come from Slack and Discord profiles. */
function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter(Boolean));
  return node;
}

function formatDate(ts) {
  return new Date(ts).toLocaleDateString(undefined, { dateStyle: "long" });
}

function initials(name) {
  return name
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => [...word][0].toUpperCase())
    .join("");
}

/** Initials, covered by the person's photo if they have one. */
function face({ name, playerId }) {
  const scope = el("span", "", initials(name));
  const img = new Image();
  img.alt = "";
  img.referrerPolicy = "no-referrer";
  img.onload = () => scope.append(img);
  img.src = "/api/hof/avatar/" + encodeURIComponent(playerId);
  return scope;
}

/** Shows the first few entries of a tie, then how many were left out. */
function capped(entries, render) {
  const rest = entries.length - MAX_TIED;
  return [...entries.slice(0, MAX_TIED).map(render), rest > 0 && el("li", "more", "and " + rest + " more")];
}

/** Who was hit, for awards about one snipe, with a link to the message. */
function snipeDetails({ victims, link }) {
  if (!victims) return null;
  const details = el("p", "victims", victims);
  if (link) {
    const a = el("a", "", link.startsWith("https://discord.com/") ? "See the snipe on Discord" : "See the snipe on Slack");
    a.href = link;
    a.target = "_blank";
    a.rel = "noopener";
    details.append(a);
  }
  return details;
}

function winnerNames(winners) {
  if (winners.length > 1) {
    return el(
      "div",
      "tie",
      el("p", "tie-label", winners.length + "-way tie"),
      el(
        "ul",
        "",
        ...capped(winners, (w) => el("li", "", el("p", "name", w.names.join(" & ")), snipeDetails(w)))
      )
    );
  }
  // A pair gets a line each, so it's clear who the two people are.
  const [winner] = winners;
  const lines = winner.names.flatMap((name, i) => [i > 0 && el("span", "and", "&"), el("span", "", name)]);
  return el("div", "", el("p", "name", ...lines), snipeDetails(winner));
}

function poster({ heading, winners, charge, stat, runnersUp = [] }) {
  const people = winners.flatMap((w) => w.playerIds.map((playerId, i) => [playerId, { playerId, name: w.names[i] }]));
  // A map, because one person can be in two tied pairs.
  const suspects = [...new Map(people).values()].slice(0, MAX_TIED);
  const photo = el("div", "mugshot", ...suspects.map(face));
  photo.dataset.count = suspects.length;
  photo.setAttribute("aria-hidden", "true");

  const card = el(
    "article",
    "poster",
    el("p", "wanted", "Wanted"),
    el("h3", "", heading),
    photo,
    winnerNames(winners),
    el("p", "charge", charge),
    el("p", "stat", stat)
  );
  if (runnersUp.length) {
    const groups = runnersUp.map((r) =>
      el("div", "", el("p", "score", r.stat), el("ul", "", ...capped(r.entries, (e) => el("li", "", e.names.join(" & ")))))
    );
    card.append(el("div", "suspects", el("h4", "", "Also suspected"), ...groups));
  }
  return card;
}

function awardPoster(award) {
  return poster({
    heading: award.title,
    winners: award.winners,
    charge: award.charge,
    stat: award.stat,
    runnersUp: award.runnersUp,
  });
}

function rankPoster(row) {
  return poster({
    heading: "Public Enemy No. " + row.rank,
    winners: [{ names: [row.displayName], playerIds: [row.playerId] }],
    charge: row.tied ? "Tied for #" + row.rank : "Finished the season ranked #" + row.rank,
    stat: row.rating + " ELO",
  });
}

function standings(rows) {
  const head = el("tr", "", ...["#", "Player", "ELO"].map((h) => el("th", "", h)));
  const body = rows.map((r) =>
    el("tr", "", el("td", "", String(r.rank)), el("td", "", r.displayName), el("td", "", String(r.rating)))
  );
  return el(
    "details",
    "standings",
    el("summary", "", "Full suspect list (" + rows.length + ")"),
    el("table", "", el("thead", "", head), el("tbody", "", ...body))
  );
}

/** Equal ratings share a rank. */
function withTies(rows) {
  return rows.map((r) => {
    const same = rows.filter((other) => other.rating === r.rating);
    return { ...r, rank: rows.indexOf(same[0]) + 1, tied: same.length > 1 };
  });
}

function renderSeason(cycle) {
  const rows = withTies(cycle.snapshot);
  const top = rows.filter((r) => r.rank <= 3).slice(0, MAX_TOP);
  document.getElementById("case").replaceChildren(
    el(
      "div",
      "case-head",
      el("h2", "", cycle.title),
      cycle.subtitle && el("p", "", cycle.subtitle),
      el("p", "closed", "Case closed " + formatDate(cycle.closedAt)),
      cycle.rewardsText && el("p", "rewards", cycle.rewardsText)
    ),
    el("section", "board", ...top.map(rankPoster)),
    cycle.awards.length ? el("h2", "section-title", "Season awards") : "",
    cycle.awards.length ? el("section", "board", ...cycle.awards.map(awardPoster)) : "",
    standings(rows)
  );
}

function selectSeason(cycles, cycleId) {
  const cycle = cycles.find((c) => c.cycleId === cycleId) || cycles[0];
  for (const button of document.querySelectorAll("#seasons button")) {
    button.setAttribute("aria-pressed", String(button.dataset.id === cycle.cycleId));
  }
  renderSeason(cycle);
}

async function boot() {
  const response = await fetch("/api/hof/cycles");
  if (!response.ok) throw new Error("HTTP " + response.status);
  const { cycles } = await response.json();
  if (!cycles.length) {
    document.getElementById("case").replaceChildren(el("p", "notice", "No closed cases yet. Check back when the season ends."));
    return;
  }
  document.getElementById("seasons").replaceChildren(
    ...cycles.map((c) => {
      const button = el("button", "", c.title);
      button.type = "button";
      button.dataset.id = c.cycleId;
      button.addEventListener("click", () => {
        history.replaceState(null, "", "#" + c.cycleId);
        selectSeason(cycles, c.cycleId);
      });
      return button;
    })
  );
  selectSeason(cycles, location.hash.slice(1));
}

boot().catch((e) => {
  console.error(e);
  document.getElementById("case").replaceChildren(el("p", "notice", "Couldn't load the case files. Try refreshing."));
});
