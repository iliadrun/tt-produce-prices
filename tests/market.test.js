"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Market = require("../site/js/market.js");

// Use stable examples so daily price updates never change the expectations.
function search(names, query) {
  return names.filter(name => Market.matches({ name }, query));
}

test("search accepts partial words in any order and ignores case and punctuation", () => {
  const tomatoes = ["Tomato (S)", "Tomato (M)", "Tomato (L)", "Tomato (Imported)"];
  assert.deepEqual(search(tomatoes, " "), tomatoes);
  assert.deepEqual(search(tomatoes, "tomato s"), ["Tomato (S)"]);
  for (const query of ["Tomato Imported", " imported TOM ", "Imp. (toma)"]) {
    assert.deepEqual(search(tomatoes, query), ["Tomato (Imported)"]);
  }
  const peppers = ["Hot Pepper (100's)", "Hot Pepper (40 lb)"];
  assert.deepEqual(search(peppers, "hot pepper 40"), [peppers[1]]);
  assert.deepEqual(search(peppers, "40lb hot"), [peppers[1]]);
  assert.deepEqual(search(peppers, "pepper 100s"), [peppers[0]]);
  assert.equal(Market.matches({ name: "Yam (Local)" }, "yam local"), true);
  assert.equal(Market.matches({ name: "Dasheen(Local)" }, "dasheen local"), true);
});

test("each query term needs its own match, even for ambiguous sizes", () => {
  const sizes = ["Lime (S)", "Lime (M)", "Lime (L)"];
  assert.deepEqual(search(sizes, "lime l"), ["Lime (L)"]);
  assert.deepEqual(search(sizes, "l lime"), ["Lime (L)"]);
  assert.deepEqual(search(sizes, "lime imported"), []);
});

test("local aliases respect qualifiers and still work while typing", () => {
  const bananas = ["Banana (Green)", "Banana (Ripe)", "Banana (Gr.Michel)"];
  assert.deepEqual(search(bananas, "fig"), bananas);
  for (const query of ["green fig", "fig green", "Green fi", "figs gree"]) {
    assert.deepEqual(search(bananas, query), ["Banana (Green)"]);
  }
  assert.deepEqual(search(bananas, "figure"), []);
  const vegetables = ["Melongene (S)", "Melongene (M)", "Melongene (L)", "Ochro"];
  assert.deepEqual(search(vegetables, "eggplant m"), ["Melongene (M)"]);
  assert.deepEqual(search(vegetables, "s baig"), ["Melongene (S)"]);
  assert.deepEqual(search(vegetables, "okra"), ["Ochro"]);
  const produce = ["Paw Paw", "Christophene", "Patchoi", "Dasheen(Imported)"];
  assert.deepEqual(search(produce, "papaya"), ["Paw Paw"]);
  assert.deepEqual(search(produce, "cho cho"), ["Christophene"]);
  assert.deepEqual(search(produce, "bok choy"), ["Patchoi"]);
  assert.deepEqual(search(produce, "taro local"), []);
});

test("names have consistent spacing and counted units retain their price", () => {
  assert.equal(Market.name("  Cabbage(Local)   (Gn) "), "Cabbage (Local) (Gn)");
  assert.equal(Market.name("Cauliflower(Imported)"), "Cauliflower (Imported)");
  const labels = {
    "100's": "100", "5lb Bndl.": "5 lb bundle", "Bndl.": "bundle",
    Bundle: "bundle", Head: "head", Bag: "bag", Each: "each", Pack: "pack"
  };
  for (const [unit, label] of Object.entries(labels)) {
    for (const perLb of [false, true]) {
      assert.equal(Market.unit(unit, perLb), label);
      assert.equal(Market.convert({ unit }, 60, perLb), 60);
    }
  }
});

test("a last quote or retail quote converts together with its unit", () => {
  const quote = { unit: "Kg", price: null, last_traded: { price: 7.78 } };
  assert.equal(Market.money(4), "$4.00");
  assert.equal(Market.unit(quote.unit, false), "kg");
  assert.equal(Market.unit(quote.unit, true), "lb");
  assert.equal(Market.money(Market.convert(quote, quote.last_traded.price, true)), "$3.53");
  assert.equal(Market.convert(quote, quote.price, true), null);
  assert.equal(Market.money(null), "—");
  assert.equal(Market.convert({ kind: "kg" }, 22.0462, true), 22.0462 / 2.20462);
  assert.equal(Market.convert({ unit: "lb" }, 2, false), 4.40924);
  assert.equal(Market.unit("lb", false), "kg");
  assert.equal(Market.convert({ unit: "lb" }, 2, true), 2);
});

test("movers compare signed percentage changes against the previous price", () => {
  const coconut = { name: "Coconut (Dry) (L)", unit: "100's", price: 700, price_change: 100 };
  const lettuce = { name: "Lettuce (S)", unit: "Head", price: 4, price_change: -2 };
  const yam = { name: "Yam (Local)", unit: "Kg", price: 13.23, price_change: 4.41 };
  const moves = Market.movers(Object.freeze([coconut, lettuce, yam]));
  assert.deepEqual(moves.map(m => m.item), [yam, lettuce, coconut]);
  assert.deepEqual(moves.map(m => m.percent.toFixed(1)), ["50.0", "-33.3", "16.7"]);
});

test("movers skip unusable prices and comparisons and cap the list at six", () => {
  const invalid = [null, {}, { price: null, price_change: -2 }, { price: 2, price_change: 2 },
    { price: 2, price_change: 3 }, { price: Infinity, price_change: 1 },
    { price: 3, price_change: NaN }, { price: 3, price_change: 0 },
    { price: 3, price_change: 1, traded: false }, { price: 3, price_change: 1, price_change_hidden: true }];
  assert.deepEqual(Market.movers(invalid), []);
  const candidates = Array.from({ length: 9 }, (_, n) => ({ price: 100 + n, price_change: n }));
  assert.deepEqual(Market.movers(candidates).map(m => m.item.price_change), [8, 7, 6, 5, 4, 3]);
});
