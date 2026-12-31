const MAX_TIED_NAMES = 3;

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

function joinNames(names) {
  if (names.length <= MAX_TIED_NAMES) return names.join(", ");
  return names.slice(0, MAX_TIED_NAMES).join(", ") + " and " + (names.length - MAX_TIED_NAMES) + " more";
}

function initials(name) {
  return name
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => [...word][0].toUpperCase())
    .join("");
}

function poster({ heading, mugshot, name, charge, stat, runnersUp }) {
  const photo = el("div", "mugshot", el("span", "", mugshot));
  photo.setAttribute("aria-hidden", "true");

  const card = el(
    "article",
    "poster",
    el("p", "wanted", "Wanted"),
    el("h3", "", heading),
    photo,
    el("p", "name", name),
    el("p", "charge", charge),
    el("p", "stat", stat)
  );
  if (runnersUp && runnersUp.length) {
    const list = el("ul", "", ...runnersUp.map((r) => el("li", "", r.name + ": " + r.stat)));
    card.append(el("div", "suspects", el("h4", "", "Also suspected"), list));
  }
  return card;
}

function awardPoster(award) {
  return poster({
    heading: award.title,
    mugshot: initials(award.winners[0]),
    name: joinNames(award.winners) + (award.winners.length > 1 ? " (tie)" : ""),
    charge: award.charge,
    stat: award.stat,
    runnersUp: award.runnersUp,
  });
}

function rankPoster(row) {
  return poster({
    heading: "Public Enemy No. " + row.rank,
    mugshot: initials(row.displayName),
    name: row.displayName,
    charge: "Finished the season ranked #" + row.rank,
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

function renderSeason(cycle) {
  const top = cycle.snapshot.slice(0, 3);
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
    standings(cycle.snapshot)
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
