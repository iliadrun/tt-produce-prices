/* The report is read-only. Keep the user's filters, open panels and range
   choices separate from the data so regrouping never changes a price. */
(function () {
  "use strict";

  const $ = id => document.getElementById(id);
  const panels = new Map(); // visible commodity id -> range and cleanup callback
  const tiers = [
    ["peak-steal", "In-season deals", "Below the usual price"],
    ["oos-bargain", "Off-season deals", "Below the usual price"],
    ["in-season", "In season", "At typical prices"],
    ["in-demand", "In season, higher prices", "Above the usual price"],
    ["oos-scarce", "Off season", "Typical or higher prices"],
    ["unknown", "Other posted prices", "Limited price history"]
  ];
  const outlets = {
    farmers_markets: "Farmers’ markets", municipal_markets: "Municipal markets",
    vege_marts: "Vege-marts", supermarkets: "Supermarkets"
  };
  const viewButtons = document.querySelectorAll("[data-view]");
  let report, perLb = false, view = "tiers";
  let category = "", query = "", acrossCategories = 0;

  function add(parent, tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return parent.appendChild(node);
  }

  function icon(parent, symbol, extra) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", "icon " + (extra || ""));
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(ns, "use");
    use.setAttribute("href", "#" + symbol);
    svg.appendChild(use);
    parent.appendChild(svg);
  }

  function date(iso, full) {
    const withYear = full || iso.slice(0, 4) !== report.report_date.slice(0, 4);
    return new Date(iso + "T12:00:00").toLocaleDateString("en-TT", {
      day: "numeric", month: "short", year: withYear ? "numeric" : undefined
    });
  }

  function renderReport() {
    const iso = report.report_date;
    $("report-date").textContent = date(iso, true);
    // Count elapsed weekdays in Trinidad (UTC−4). A holiday can also
    // explain a gap, so don't claim that a report is overdue.
    const today = new Date(Date.now() - 4 * 3600000).toISOString().slice(0, 10);
    let gap = false;
    for (let day = Date.parse(iso) + 86400000; day < Date.parse(today); day += 86400000) {
      const weekday = new Date(day).getUTCDay();
      if (weekday > 0 && weekday < 6) { gap = true; break; }
    }
    $("stale-note").hidden = !gap;
    if (gap) $("stale-note").textContent = (Date.parse(today) - Date.parse(iso)) / 86400000 + " days old";
    $("report-info").textContent = report.market + ". " +
      (gap ? "No newer report is available here. Holidays, market closures or publication delays can cause gaps."
           : "Reports normally appear on weekdays when the market is open.");
    $("generated-at").textContent = "Data prepared " +
      new Date(report.generated_at).toLocaleString("en-TT") + ".";
    $("comparison").textContent = "Changes are in TT dollars per selling unit, compared with " +
      date(report.previous_date, true) + ". An upward arrow means a higher price. A downward arrow means a lower price. A dash means there’s no reliable comparison.";
  }

  const unit = c => Market.unit(c.unit || c.kind, perLb);
  const price = (c, value) => Market.money(Market.convert(c, value, perLb));
  function quote(c, value) {
    const label = unit(c);
    return price(c, value) + (label === "each" ? " each" : " per " + label);
  }

  function change(parent, c, percent) {
    const delta = c.price_change, hasPercent = Number.isFinite(percent);
    const pill = add(parent, "span", "change");
    let label;
    if (c.price_change_hidden || !Number.isFinite(delta)) {
      pill.textContent = "—";
      label = c.price_change_hidden ? "Unreliable price change withheld" : "No previous price to compare";
    } else if (delta === 0) {
      pill.textContent = "Unchanged";
      label = "Unchanged since " + date(report.previous_date);
    } else {
      const up = delta > 0;
      const sign = up ? "+" : "−";
      const amount = price(c, Math.abs(delta));
      const tiny = amount === "$0.00";
      const text = tiny ? "<$0.01" : amount;
      pill.classList.add(up ? "up" : "down");
      icon(pill, up ? "up" : "down");
      label = up ? "Up " : "Down ";
      if (hasPercent) {
        const pct = Math.abs(percent);
        const percentage = (pct < 0.1 ? "<0.1" : Number(pct.toFixed(1))) + "%";
        add(pill, "span", "", sign + percentage);
        add(pill, "span", "", "· " + sign + text);
        label += percentage + ", ";
      } else pill.appendChild(document.createTextNode(text));
      label += (tiny ? "less than $0.01" : amount) + " since " + date(report.previous_date);
    }
    pill.setAttribute("role", "img");
    pill.setAttribute("aria-label", label);
    pill.title = label;
  }

  function renderMovers() {
    const moves = Market.movers(report.commodities);
    $("show-movers").hidden = !moves.length;
    $("movers-title").textContent = "Biggest percentage changes since " + date(report.previous_date);
    const list = $("mover-list");
    list.textContent = "";
    moves.forEach(function (move) {
      const c = move.item;
      const card = add(list, "button", "mover");
      add(card, "strong", "", c.name);
      add(card, "span", "", quote(c, c.price));
      change(card, c, move.percent);
      card.onclick = () => reveal(c.id);
    });
  }

  function retail(parent, r) {
    if (!r || !report.retail_month) return;
    const month = new Date(report.retail_month + "-01T12:00:00")
      .toLocaleDateString("en-TT", { month: "long", year: "numeric" });
    const box = add(parent, "section", "retail");
    add(box, "h3", "", "Retail survey · " + month);
    const prices = add(box, "dl");
    function line(name, amount) {
      const row = add(prices, "div");
      add(row, "dt", "", name);
      add(row, "dd", "", quote(r, amount));
    }
    if (!r.wide) line("Overall median", r.price);
    [r.cheap, r.dear].forEach(function (outlet) {
      if (outlet) line(outlets[outlet.at] + " median", outlet.price);
    });
    add(box, "p", "", "NAMDEVCO shop survey. Grades and package sizes may differ from wholesale.");
  }

  function volume(c) {
    if (!Number.isFinite(c.volume)) return "Not recorded";
    const amount = c.unit === "Kg" && perLb ? Math.round(c.volume * 2.20462) : c.volume;
    const label = unit(c);
    const noun = label === "100" ? (amount === 1 ? "lot of 100" : "lots of 100") :
      (amount === 1 || label === "kg" || label === "lb" ? label : label + "s");
    return amount.toLocaleString("en-TT") + " " + noun;
  }

  function showDetail(row, c, panel) {
    const detail = add(row, "div", "detail");
    detail.id = "detail-" + c.id;
    const facts = add(detail, "div", "facts");
    const box = add(facts, "section", "wholesale");
    add(box, "h3", "", "Wholesale · " + date(report.report_date, true));
    const line = add(box, "p");
    if (c.price !== null) {
      add(line, "strong", "", "TT" + quote(c, c.price));
    } else {
      line.textContent = c.traded ? "No price posted." : "Not traded.";
      if (c.last_traded) {
        add(box, "p", "", "Last quoted " + date(c.last_traded.date, true) + " at TT" + quote(c, c.last_traded.price) + ".");
      }
    }
    add(box, "p", "", "Volume · " + volume(c));
    if (Number.isFinite(c.year_low) && Number.isFinite(c.year_high)) {
      add(box, "p", "", "Monthly averages over the previous 12 months ranged from " +
        price(c, c.year_low) + " to " + quote(c, c.year_high) + ".");
    }
    if (c.harvest === "peak") add(box, "p", "", "Usually one of the most plentiful months for this crop.");
    retail(facts, c.retail);
    const graph = add(detail, "div", "graph");
    const lb = perLb;
    if (typeof PriceHistory !== "undefined") {
      panel.cleanup = PriceHistory.mount(graph, c, {
        reportDate: report.report_date, unit: unit(c),
        convert: n => Market.convert(c, n, lb),
        range: panel.range, onRange: range => { panel.range = range; }
      });
    } else {
      add(graph, "p", "", "History is unavailable. Reload the page to try again.");
    }
  }

  function hashId() {
    try { return decodeURIComponent(location.hash.slice(1)); } catch (e) { return ""; }
  }

  function link(id) {
    window.history.replaceState(null, "", location.pathname + location.search +
      (id ? "#" + encodeURIComponent(id) : ""));
  }

  function toggle(row, button, c) {
    if (panels.has(c.id)) {
      const panel = panels.get(c.id);
      if (panel.cleanup) panel.cleanup();
      panels.delete(c.id);
      button.setAttribute("aria-expanded", "false");
      $("detail-" + c.id).remove();
      if (hashId() === c.id) link("");
    } else {
      const panel = {};
      panels.set(c.id, panel);
      button.setAttribute("aria-expanded", "true");
      link(c.id);
      showDetail(row, c, panel);
    }
  }

  function renderItem(parent, c) {
    const row = add(parent, "div", "item");
    row.id = "item-" + c.id;
    const btn = add(row, "button", "item-row");
    btn.setAttribute("aria-expanded", String(panels.has(c.id)));
    const description = add(btn, "span", "description");
    add(description, "strong", "", c.name);
    const meta = add(description, "span", "meta");
    add(meta, "span", "", c.category);
    if (c.harvest === "peak" && c.price !== null) {
      const tag = add(meta, "span", "peak");
      icon(tag, "leaf");
      tag.appendChild(document.createTextNode("Peak harvest"));
    }
    if (view !== "tiers" && (c.price_level === "low" || c.price_level === "high")) {
      add(meta, "span", "level " + c.price_level, c.price_level === "low" ? "Below usual" : "Above usual");
    }
    const value = add(btn, "span", "value");
    const current = c.price !== null;
    const posted = current ? { date: report.report_date, price: c.price } : c.last_traded;
    if (posted) {
      add(value, "strong", "", price(c, posted.price));
      add(value, "span", "", "per " + unit(c) + " · " + date(posted.date));
    } else {
      add(value, "span", "", "No recent price");
    }
    if (current) change(btn, c);
    else {
      row.classList.add("historical");
      add(btn, "span", "missing", c.traded ? "No price posted" : "Not traded");
    }
    icon(btn, "arrow", "chevron");
    btn.title = c.retail ? "Price history and retail survey" : "Price history";
    add(btn, "span", "sr-only", btn.title);
    btn.onclick = () => toggle(row, btn, c);
    if (panels.has(c.id)) showDetail(row, c, panels.get(c.id));
  }

  // Keep last-known prices out of all current groups, including when an
  // older summary still assigns them a deal tier.
  function groups(rows) {
    const byName = (a, b) => a.name.localeCompare(b.name);
    const current = rows.filter(c => c.price !== null).sort(byName);
    const old = rows.filter(c => c.price === null).sort(byName);
    const sections = [];
    if (view === "name") sections.push(["Posted prices", "", current]);
    if (view === "type") {
      report.categories.forEach(cat => sections.push([cat, "", current.filter(c => c.category === cat)]));
    }
    if (view === "tiers") {
      const tierKey = c => c.price_level && tiers.some(t => t[0] === c.tier) ? c.tier : "unknown";
      tiers.forEach(function (tier) {
        const items = current.filter(c => tierKey(c) === tier[0]);
        items.sort(function (a, b) {
          return Number(b.harvest === "peak") - Number(a.harvest === "peak") || byName(a, b);
        });
        sections.push([tier[1], tier[2], items]);
      });
    }
    sections.push(["Last quoted", "No price on " + date(report.report_date), old.filter(c => c.last_traded)]);
    sections.push(["No recent price", "", old.filter(c => !c.last_traded)]);
    return sections.filter(group => group[2].length);
  }

  function renderList() {
    const all = report.commodities.filter(c => Market.matches(c, query));
    const visible = all.filter(c => !category || c.category === category);
    const ids = new Set(visible.map(c => c.id));
    panels.forEach(function (panel, id) {
      if (panel.cleanup) panel.cleanup();
      if (!ids.has(id)) {
        panels.delete(id);
        if (hashId() === id) link("");
      }
    });
    const list = $("list");
    list.textContent = "";
    $("category-label").textContent = category || "All categories";
    $("clear").hidden = !category && !query;
    $("status").textContent = visible.length + (visible.length === 1 ? " item" : " items") +
      " · " + visible.filter(c => c.price !== null).length + " priced";
    $("empty").hidden = visible.length > 0;
    if (!visible.length) {
      acrossCategories = all.length;
      $("empty-label").textContent = "No matches" + (category ? " in " + category : "");
      $("empty-hint").textContent = acrossCategories ? "There are matches in other categories." :
        "Try a shorter name, like “yam” or “fig”.";
      $("recover").textContent = acrossCategories ? "Search all categories (" + all.length + ")" : "Clear search";
    }
    groups(visible).forEach(function (group) {
      const section = add(list, "section", "section");
      const heading = add(section, "div", "section-heading");
      const title = add(heading, "h2", "", group[0]);
      add(title, "span", "count", " " + group[2].length);
      if (group[1]) add(heading, "span", "blurb", group[1]);
      const items = add(section, "div", "items");
      group[2].forEach(c => renderItem(items, c));
    });
  }

  function measure() {
    const controls = document.querySelector(".controls");
    document.documentElement.style.setProperty("--pinned", controls.offsetHeight + "px");
  }

  function filter() {
    const results = $("results");
    const controls = document.querySelector(".controls");
    const scrolled = results.getBoundingClientRect().top < controls.offsetHeight;
    query = $("search").value.trim();
    category = $("category").value;
    renderList();
    measure();
    // Keep focus in search (and the keyboard open). Don't jump when the
    // user starts typing at the top of an already visible list.
    if (scrolled || results.getBoundingClientRect().top + 150 > window.innerHeight) {
      results.scrollIntoView({ block: "start" });
    }
  }

  function resetFilters(clearSearch, clearCategory) {
    if (clearSearch) $("search").value = "";
    if (clearCategory) $("category").value = "";
    $("search").focus({ preventScroll: true });
    filter();
  }

  function reveal(id) {
    if (!id || !report.commodities.some(c => c.id === id)) return;
    if (!$("item-" + id)) resetFilters(true, true);
    const row = $("item-" + id);
    const btn = row.querySelector(".item-row");
    if (!panels.has(id)) toggle(row, btn, report.commodities.find(c => c.id === id));
    else link(id);
    btn.focus({ preventScroll: true });
    row.scrollIntoView({ block: "start" });
  }

  function save(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* Private browsing */ }
  }

  function paintControls() {
    $("unit-kg").setAttribute("aria-pressed", String(!perLb));
    $("unit-lb").setAttribute("aria-pressed", String(perLb));
    viewButtons.forEach(btn => btn.setAttribute("aria-pressed", String(btn.dataset.view === view)));
  }

  function setUnit(lb) {
    if (lb === perLb) return;
    perLb = lb;
    save("priceUnit", lb ? "lb" : "kg");
    paintControls();
    renderMovers();
    renderList();
  }

  function disclosure(id, target) {
    $(id).onclick = function () {
      $(target).hidden = !$(target).hidden;
      $(id).setAttribute("aria-expanded", String(!$(target).hidden));
    };
  }

  function init() {
    report.commodities.forEach(c => { c.name = Market.name(c.name); });
    renderReport();
    report.categories.forEach(cat => $("category").add(new Option(cat, cat)));
    try {
      perLb = localStorage.getItem("priceUnit") === "lb";
      const saved = localStorage.getItem("view");
      if (["tiers", "type", "name"].indexOf(saved) !== -1) view = saved;
    } catch (e) { /* Preferences are optional. */ }
    paintControls();
    $("search").oninput = filter;
    $("category").onchange = filter;
    $("clear").onclick = () => resetFilters(true, true);
    $("recover").onclick = () => resetFilters(!acrossCategories, Boolean(acrossCategories));
    $("unit-kg").onclick = () => setUnit(false);
    $("unit-lb").onclick = () => setUnit(true);
    viewButtons.forEach(function (btn) {
      btn.onclick = function () {
        if (view === btn.dataset.view) return;
        view = btn.dataset.view;
        save("view", view);
        paintControls();
        renderList();
      };
    });
    disclosure("show-movers", "movers");
    disclosure("show-guide", "guide");
    renderMovers();
    query = $("search").value.trim();
    category = $("category").value;
    $("board").hidden = false;
    renderList();
    measure();
    if (window.ResizeObserver) new ResizeObserver(measure).observe(document.querySelector(".controls"));
    window.addEventListener("resize", measure);
    window.addEventListener("hashchange", () => reveal(hashId()));
    reveal(hashId());
  }

  function load() {
    $("error").hidden = true;
    $("report-date").textContent = "Loading prices…";
    fetch("data/summary.json", { cache: "no-cache" }).then(function (response) {
      if (!response.ok) throw new Error("HTTP " + response.status);
      return response.json();
    }).then(function (data) {
      report = data;
      init();
    }).catch(function (err) {
      console.error(err);
      $("report-date").textContent = "Report unavailable";
      $("board").hidden = true;
      $("error").hidden = false;
    });
  }
  $("retry").onclick = load;
  load();
})();
