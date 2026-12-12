/* Price board helpers. The page loads this as a classic script before app.js. */
var Market = (function () {
  "use strict";

  const LB_PER_KG = 2.20462;
  const aliases = {
    banana: ["figs"],
    ochro: ["okra", "okro"],
    melongene: ["eggplant", "baigan", "aubergine"],
    "paw paw": ["papaya", "pawpaw"],
    christophene: ["chayote", "cho cho"],
    caraillie: ["karela", "caraille"],
    dasheen: ["taro"],
    chive: ["scallion"],
    patchoi: ["bok choy", "bok choi", "pak choi", "pak choy"]
  };

  function name(raw) {
    return String(raw || "").replace(/\s*\(/g, " (").replace(/\s+/g, " ").trim();
  }

  function words(raw) {
    return String(raw || "").toLowerCase()
      .replace(/(\d+)['’]?s\b/g, "$1")
      .replace(/(\d)([a-z])/g, "$1 $2")
      .match(/[a-z0-9]+/g) || [];
  }

  function matches(c, query) {
    // Match each prefix once, longest first: "lime l" needs a second L
    // after "lime", and "l lime" should find exactly the same size.
    const terms = words(query).sort(function (a, b) { return b.length - a.length; });
    if (!terms.length) return true;
    const tokens = words(c.name);
    function fits(candidate) {
      const remaining = candidate.slice();
      return terms.every(function (term) {
        const i = remaining.findIndex(function (word) { return word.startsWith(term); });
        if (i < 0) return false;
        remaining.splice(i, 1);
        return true;
      });
    }
    if (fits(tokens)) return true;
    // Replace only the crop name, retaining the variety and size. In
    // particular "green fig" must still require a green banana.
    const full = tokens.join(" ") + " ";
    const base = Object.keys(aliases).find(function (key) { return full.startsWith(key + " "); });
    if (!base) return false;
    const rest = tokens.slice(base.split(" ").length);
    return aliases[base].some(function (alias) { return fits(words(alias).concat(rest)); });
  }

  function rawUnit(raw) {
    const label = String(raw || "").trim().toLowerCase();
    if (/^100['’]?s$/.test(label)) return "100";
    if (/^kgs?\.?$/.test(label)) return "kg";
    if (/^lbs?\.?$/.test(label)) return "lb";
    return label.replace(/bndl\.?$/, "bundle").replace(/(\d)\s*lb\b/, "$1 lb");
  }

  function unit(raw, perLb) {
    const label = rawUnit(raw);
    return label === "kg" || label === "lb" ? (perLb ? "lb" : "kg") : label;
  }

  function convert(c, price, perLb) {
    if (!Number.isFinite(price)) return null;
    // Some retail quotes start in pounds. Counted packs, including
    // fixed-weight bundles, retain their own unit and price.
    const label = rawUnit(c.unit || c.kind);
    if (label === "kg" && perLb) return price / LB_PER_KG;
    if (label === "lb" && !perLb) return price * LB_PER_KG;
    return price;
  }

  function money(amount) {
    return Number.isFinite(amount) ? "$" + amount.toFixed(2) : "—";
  }

  function movers(commodities) {
    // Percent changes are comparable across kg, bundles and lots of 100.
    const moves = [];
    commodities.forEach(function (item) {
      if (!item || item.traded === false || item.price_change_hidden ||
          !Number.isFinite(item.price) || item.price <= 0 ||
          !Number.isFinite(item.price_change) || item.price_change === 0) return;
      const previous = item.price - item.price_change;
      if (previous <= 0 || !Number.isFinite(previous)) return;
      moves.push({ item: item, percent: item.price_change / previous * 100 });
    });
    return moves.sort(function (a, b) {
      return Math.abs(b.percent) - Math.abs(a.percent);
    }).slice(0, 6);
  }

  return { matches: matches, name: name, unit: unit, convert: convert, money: money, movers: movers };
})();

if (typeof module !== "undefined" && module.exports) module.exports = Market;
