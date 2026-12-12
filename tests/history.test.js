"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../site/js/history.js"), "utf8");
const flush = () => new Promise(resolve => setImmediate(resolve));

// Exercise the public mount/cleanup contract without a browser, network or
// dependence on the current daily report. Only model the DOM used here.
class Element {
  constructor(tag) {
    this.tag = tag;
    this.style = {};
    this.textContent = "";
  }
  set textContent(text) { this.text = text; this.children = []; }
  get textContent() { return this.text + this.children.map(c => c.textContent).join(""); }
  setAttribute(key, val) { this[key] = val; }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  remove() { this.parent.children = this.parent.children.filter(c => c !== this); }
  focus() { this.focused = true; }
  all(tag) { return this.children.flatMap(c => [c, ...c.all(tag)]).filter(c => c.tag === tag); }
  button(label) { return this.all("button").find(b => b.textContent === label); }
}

function fixture(series, { offline = false, failFetch = false, other = {} } = {}) {
  const charts = [], head = new Element("head");
  class Chart {
    constructor(canvas, config) {
      this.config = config;
      charts.push(this);
    }
    destroy() { this.destroyed = true; }
  }
  const window = { Chart: offline ? undefined : Chart };
  const app = vm.runInNewContext(source + "\nPriceHistory", {
    document: { createElement: tag => new Element(tag), head },
    window,
    fetch: async () => {
      if (failFetch) { failFetch = false; throw new Error("offline"); }
      return { ok: true, json: async () => ({ sample: series, other }) };
    },
  });
  const root = new Element("div");
  function mount(options = {}) {
    return app.mount(root, { id: "sample", name: "Sample" }, {
      reportDate: "2026-12-09", unit: "kg", convert: v => v, ...options,
    });
  }
  function loadScript() {
    window.Chart = Chart;
    head.children.at(-1).onload();
  }
  return { root, head, charts, mount, loadScript };
}

test("Recent leaves gaps on reported days when the item was not quoted", async () => {
  const { mount, charts, root } = fixture({
    daily: { "2026-12-04": 13, "2026-12-08": 11 }
  }, { other: { daily: { "2026-12-07": 2, "2026-12-09": 3, "2026-12-10": 4 } } });
  mount();
  await flush();
  const data = charts[0].config.data;
  assert.deepEqual(Array.from(data.datasets[0].data), [13, null, 11, null]);
  assert.match(root.textContent, /2 of 4 market days/);
  assert.match(root.all("table")[0].textContent, /7 Dec 2026No price/);
});

test("1Y and 5Y use complete calendar months and retain gaps on the axis and in the table", async () => {
  const { mount, root, charts } = fixture({
    monthly: { "2023-10": 7, "2025-11": 8, "2025-12": 9, "2026-02": 11, "2026-12": 50 },
  });
  mount({ range: "1Y" });
  await flush();
  const { data, options } = charts[0].config;
  assert.equal(data.labels.length, 12);
  assert.equal(data.labels[0], "2025-12");
  assert.equal(data.labels.at(-1), "2026-11");
  assert.deepEqual(Array.from(data.datasets[0].data.slice(0, 3)), [9, null, 11]);
  assert.equal(data.datasets[0].spanGaps, false);
  assert.match(root.textContent, /2 of 12 months/);
  assert.match(root.all("table")[0].textContent, /Jan 2026No price/);
  assert.equal(root.all("tbody")[0].children.length, 12);
  const axis = { chart: { width: 240 }, ticks: data.labels };
  options.scales.x.afterBuildTicks(axis);
  assert.deepEqual(Array.from(axis.ticks), ["2025-12", "2026-11"]);
  root.button("5Y").onclick();
  await flush();
  assert.equal(charts[0].destroyed, true);
  assert.equal(charts[1].config.data.labels.length, 60);
  assert.equal(charts[1].config.data.labels[0], "2021-12");
  assert.equal(charts[1].config.data.labels.at(-1), "2026-11");
});

test("empty years stay empty, with older data still available under Max", async () => {
  const { mount, root, charts } = fixture({ monthly: { "2023-10": 7 } });
  mount({ reportDate: "2026-01-01", range: "1Y" });
  await flush();
  assert.match(root.textContent, /Jan 2025 – Dec 2025/);
  assert.match(root.textContent, /No prices recorded/);
  assert.equal(charts.length, 0);
  assert.equal(root.all("details")[0].hidden, true);
  root.button("Max").onclick();
  await flush();
  assert.equal(charts[0].config.data.labels[0], "2023-10");
  assert.equal(root.all("details")[0].hidden, false);
});

test("selected range, chart, summary and table stay consistent on a unit switch", async () => {
  const { mount, root, charts } = fixture({
    daily: { "2026-12-09": 30, "2026-12-08": 28 },
    monthly: { "2026-10": 20, "2026-11": 22 },
  });
  let range;
  const cleanup = mount({ onRange: value => { range = value; } });
  await flush();
  assert.match(root.textContent, /Up from \$28.00 on 8 Dec 2026 to \$30.00 on 9 Dec 2026/);
  root.button("1Y").onclick();
  await flush();
  assert.equal(range, "1Y");
  cleanup();
  assert.ok(charts.every(chart => chart.destroyed));
  mount({ range, unit: "lb", convert: v => v / 2.20462 });
  await flush();
  assert.equal(root.button("1Y")["aria-pressed"], "true");
  assert.equal(charts.at(-1).config.data.datasets[0].data.at(-1), 22 / 2.20462);
  assert.match(root.all("canvas")[0]["aria-label"], /TT\$ per lb.*\$9.98/);
  assert.match(root.all("table")[0].textContent, /Nov 2026\$9.98/);
});

test("fetch and chart retries are independent and the table works without Chart.js", async () => {
  const { root, mount, head, loadScript, charts } = fixture({
    daily: { "2026-12-01": 50 },
  }, { offline: true, failFetch: true });
  mount({ unit: "100" });
  assert.match(root.textContent, /Loading price history/);
  await flush();
  root.button("Retry history").onclick();
  await flush();
  head.children[0].onerror();
  await flush();
  assert.match(root.textContent, /Chart unavailable/);
  assert.match(root.all("table")[0].textContent, /TT\$ per 100.*\$50.00/);
  root.button("Retry chart").onclick();
  loadScript();
  await flush();
  assert.equal(charts.length, 1);
  assert.equal(root.button("Retry chart"), undefined);
});

test("pending chart loads cannot draw stale ranges or detached items", async () => {
  const { mount, root, loadScript, charts } = fixture({ monthly: { "2026-09": 10 } }, { offline: true });
  const cleanup = mount();
  await flush();
  root.button("5Y").onclick();
  root.button("1Y").onclick();
  loadScript();
  await flush();
  assert.equal(charts.length, 1);
  root.button("Max").onclick();
  cleanup();
  await flush();
  assert.equal(charts.length, 1);
  assert.equal(root.children.length, 0);
});

test("seasonal month controls expose plain text and mark sparse months", async () => {
  const monthly = {};
  for (const year of [2023, 2024, 2025]) {
    for (const [m, amount] of Object.entries({ "01": 5, "02": 10, "03": 10, "04": 15 })) {
      monthly[year + "-" + m] = amount;
    }
  }
  const { mount, root } = fixture({ monthly });
  mount();
  await flush();
  const radios = root.all("input");
  assert.equal(radios.length, 12);
  assert.match(root.textContent, /cheapest in January and priciest in April/);
  radios[0].onchange();
  assert.match(root.textContent, /50% below the yearly average/);
  radios[6].onchange();
  assert.match(root.textContent, /Too few prices/);
});
