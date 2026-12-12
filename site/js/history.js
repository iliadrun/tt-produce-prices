/* Loaded with the board. Only an open item needs the data or Chart.js.
   The summary, table and seasonal guide work even if the CDN is blocked. */
var PriceHistory = (function () {
  "use strict";

  let historyRequest, chartRequest;
  const months = ["January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"];

  function loadHistory() {
    if (!historyRequest) {
      historyRequest = fetch("data/history.json", { cache: "no-cache" })
        .then(function (response) {
          if (!response.ok) throw new Error("HTTP " + response.status);
          return response.json();
        }).then(function (data) {
          return { series: data, calendar: marketDays(data) };
        }).catch(function (error) {
          historyRequest = null;
          throw error;
        });
    }
    return historyRequest;
  }

  function loadChart() {
    if (window.Chart) return Promise.resolve(window.Chart);
    if (!chartRequest) {
      chartRequest = new Promise(function (resolve, reject) {
        const script = document.createElement("script");
        script.src = "https://cdn.jsdelivr.net/npm/chart.js@4.4.9/dist/chart.umd.min.js";
        script.onload = function () {
          if (window.Chart) resolve(window.Chart);
          else script.onerror();
        };
        script.onerror = function () {
          script.remove();
          reject(new Error("Chart.js unavailable"));
        };
        document.head.appendChild(script);
      }).catch(function (error) {
        chartRequest = null;
        throw error;
      });
    }
    return chartRequest;
  }

  function add(parent, tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return parent.appendChild(node);
  }

  function button(parent, label, action) {
    const btn = add(parent, "button", "", label);
    btn.type = "button";
    btn.onclick = action;
    return btn;
  }

  function money(value) { return "$" + value.toFixed(2); }

  function dateLabel(key, short) {
    const fields = key.split("-");
    const month = months[Number(fields[1]) - 1].slice(0, 3);
    if (fields[2]) return Number(fields[2]) + " " + month + (short ? "" : " " + fields[0]);
    return month + " " + (short ? "’" + fields[0].slice(2) : fields[0]);
  }

  // Integer month numbers make the end exclusive even across New Year.
  function monthNumber(key) {
    return Number(key.slice(0, 4)) * 12 + Number(key.slice(5, 7)) - 1;
  }

  // One tick per published market day, including days when this item
  // wasn't quoted. Don't insert synthetic missing prices at weekends.
  function marketDays(data) {
    const dates = new Set();
    Object.keys(data).forEach(id => {
      Object.keys(data[id].daily || {}).forEach(day => dates.add(day));
    });
    return Array.from(dates).sort();
  }

  function rangesFor(series, options, calendar) {
    const ranges = [];
    const daily = series.daily || {};
    const days = calendar.filter(function (key) {
      return key <= options.reportDate && Number.isFinite(daily[key]);
    });
    if (days.length) {
      const period = calendar.filter(key => key >= days[0] && key <= options.reportDate);
      ranges.push({ label: "Recent", daily: true, points: period.map(function (key) {
        return { key: key, price: Number.isFinite(daily[key]) ? options.convert(daily[key]) : null };
      }) });
    }
    const end = monthNumber(options.reportDate);
    const monthly = series.monthly || {};
    const keys = Object.keys(monthly).sort().filter(function (key) {
      return monthNumber(key) < end && Number.isFinite(monthly[key]);
    });
    if (!keys.length) return ranges;

    // Include every calendar month, even before an item's first quote in
    // a fixed window. Nulls split the line and never become zero prices.
    function monthlyRange(label, start) {
      const points = [];
      for (let n = start; n < end; n++) {
        const key = Math.floor(n / 12) + "-" + String(n % 12 + 1).padStart(2, "0");
        const price = Number.isFinite(monthly[key]) ? options.convert(monthly[key]) : null;
        points.push({ key: key, price: price });
      }
      ranges.push({ label: label, points: points });
    }
    monthlyRange("1Y", end - 12);
    monthlyRange("5Y", end - 60);
    monthlyRange("Max", monthNumber(keys[0]));
    return ranges;
  }

  function trend(range, quotes) {
    if (!quotes.length) return "No prices recorded for this period. Try Max for older prices.";
    const first = quotes[0], last = quotes[quotes.length - 1];
    const when = range.daily ? " on " : " in ";
    const start = money(first.price) + when + dateLabel(first.key);
    const finish = money(last.price) + when + dateLabel(last.key);
    let text;
    if (quotes.length === 1) text = "One price recorded, " + start + ".";
    else if (money(first.price) === money(last.price)) {
      text = "The first and last prices were both " + money(first.price) + ".";
    } else {
      text = (last.price > first.price ? "Up" : "Down") + " from " + start + " to " + finish + ".";
    }
    if (quotes.length < range.points.length) {
      text += " Prices available for " + quotes.length + " of " + range.points.length +
        (range.daily ? " market days." : " months.");
    }
    return text;
  }

  function populateTable(table, range, name, unit) {
    table.textContent = "";
    const interval = range.daily ? "Daily prices" : "Monthly averages";
    table.setAttribute("aria-label", name + " · " + interval);
    const header = add(add(table, "thead"), "tr");
    add(header, "th", "", range.daily ? "Date" : "Month").scope = "col";
    add(header, "th", "", "TT$ per " + unit).scope = "col";
    const body = add(table, "tbody");
    range.points.forEach(function (point) {
      const row = add(body, "tr");
      add(row, "th", "", dateLabel(point.key)).scope = "row";
      add(row, "td", "", point.price === null ? "No price" : money(point.price));
    });
  }

  function chartConfig(range, unit) {
    return {
      type: "line",
      data: {
        labels: range.points.map(function (p) { return p.key; }),
        datasets: [{
          data: range.points.map(function (p) { return p.price; }),
          borderColor: "#116747", backgroundColor: "rgba(17,103,71,0.07)",
          pointRadius: range.points.length > 60 ? 1.5 : 3,
          borderWidth: 2, spanGaps: false, fill: true,
        }],
      },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        interaction: { mode: "index", intersect: false },
        font: { size: 14 },
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: {
            title: function (items) { return dateLabel(items[0].label); },
            label: function (ctx) { return money(ctx.parsed.y) + " per " + unit; },
          } },
        },
        scales: {
          x: {
            // Keep both endpoints when narrowing the plot. Auto-skip can
            // otherwise drop the final month on a small screen.
            afterBuildTicks: function (axis) {
              const ticks = axis.ticks;
              const count = Math.max(2, Math.min(8, Math.floor((axis.chart.width - 60) / 74)));
              if (ticks.length <= count) return;
              axis.ticks = Array.from({ length: count }, function (_, i) {
                return ticks[Math.round(i * (ticks.length - 1) / (count - 1))];
              });
            },
            ticks: {
              autoSkip: false, maxRotation: 0,
              callback: function (value) { return dateLabel(this.getLabelForValue(value), true); },
            },
          },
          y: { ticks: { maxTicksLimit: 6, callback: money } },
        },
      },
    };
  }

  // Compare each month's price with its own year's mean, then average
  // those ratios. A sparse year or a one-off price is a poor guide.
  function seasonalProfile(monthly) {
    const byYear = {};
    monthly.forEach(function (point) {
      if (point.price === null) return;
      const year = point.key.slice(0, 4);
      if (!byYear[year]) byYear[year] = [];
      byYear[year].push(point);
    });
    const ratios = months.map(function () { return []; });
    let years = 0;
    Object.keys(byYear).forEach(function (year) {
      const records = byYear[year];
      if (records.length < 4) return;
      const mean = records.reduce(function (sum, p) { return sum + p.price; }, 0) / records.length;
      if (!mean) return;
      years++;
      records.forEach(function (p) { ratios[monthNumber(p.key) % 12].push(p.price / mean); });
    });
    const profile = ratios.map(function (list) {
      if (list.length < 3) return null;
      return list.reduce(function (sum, n) { return sum + n; }, 0) / list.length;
    });
    const known = profile.filter(Number.isFinite);
    if (known.length < 4) return null;
    return { months: profile, years: years, min: Math.min.apply(null, known), max: Math.max.apply(null, known) };
  }

  function monthHint(ratio) {
    if (ratio === null) return "Too few prices to estimate.";
    const pct = Math.round((ratio - 1) * 100);
    if (Math.abs(pct) < 2) return "Close to the yearly average.";
    return Math.abs(pct) + "% " + (pct > 0 ? "above" : "below") + " the yearly average.";
  }

  function showSeasonality(parent, all, c) {
    if (all.daily) return;
    const profile = seasonalProfile(all.points);
    if (!profile) return;
    const flat = profile.max - profile.min < 0.08;
    const best = months[profile.months.indexOf(profile.min)];
    const peak = months[profile.months.indexOf(profile.max)];
    const summary = flat ? "Prices vary little through the year."
      : "Usually cheapest in " + best + " and priciest in " + peak + ".";
    const section = add(parent, "div", "ph-season");
    add(section, "h3", "", "Best time to buy");
    add(section, "p", "", summary + " Based on " + profile.years + " years of monthly averages.");
    const group = add(section, "div", "ph-months");
    group.setAttribute("role", "radiogroup");
    group.setAttribute("aria-label", "Explore seasonal prices for " + c.name);
    const readout = add(section, "p", "ph-readout");
    readout.setAttribute("role", "status");
    const now = new Date(Date.now() - 4 * 3600 * 1000).getUTCMonth();

    // A single Tab stop. Arrow keys, clicks and taps all reveal the same
    // number, including on narrow screens with no hover interaction.
    profile.months.forEach(function (ratio, index) {
      const label = add(group, "label");
      const input = add(label, "input");
      input.type = "radio";
      input.name = "season-" + c.id;
      const name = months[index] + (index === now ? " (this month)" : "");
      const hint = name + " · " + monthHint(ratio);
      input.setAttribute("aria-label", hint);
      input.onchange = function () { readout.textContent = hint; };
      if (index === now) {
        input.checked = true;
        readout.textContent = hint;
      }
      const mark = add(label, "span", "ph-mark");
      mark.setAttribute("aria-hidden", "true");
      const bar = add(mark, "span", "ph-bar");
      if (ratio === null) bar.className += " ph-missing";
      else {
        bar.style.height = Math.round(100 * ratio / profile.max) + "%";
        if (!flat && ratio === profile.min) bar.className += " ph-cheap";
        if (!flat && ratio === profile.max) bar.className += " ph-dear";
      }
      add(mark, "span", "ph-month", months[index].slice(0, 3));
    });
  }

  function mount(container, c, options) {
    const root = add(container, "section", "price-history");
    add(root, "h3", "", "Wholesale price history");
    const status = add(root, "div", "ph-status");
    status.setAttribute("role", "status");
    let closed = false, chart = null;

    function clearChart() {
      if (chart) chart.destroy();
      chart = null;
    }

    function fetchData(retry) {
      status.textContent = "Loading price history…";
      loadHistory().then(function (data) {
        if (closed) return;
        const ranges = rangesFor(data.series[c.id] || {}, options, data.calendar);
        if (!ranges.length) {
          status.textContent = "No price history available yet.";
          return;
        }
        status.textContent = "";
        showRanges(ranges, retry);
        showSeasonality(root, ranges[ranges.length - 1], c);
      }, function () {
        if (closed) return;
        status.textContent = "Couldn’t load price history. ";
        const btn = button(status, "Retry history", function () { fetchData(true); });
        if (retry) btn.focus();
      });
    }

    function showRanges(ranges, retry) {
      const group = add(root, "div", "ph-ranges");
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", "Chart range for " + c.name);
      const summary = add(root, "div", "ph-summary");
      summary.setAttribute("aria-live", "polite");
      summary.setAttribute("aria-atomic", "true");
      const period = add(summary, "p", "ph-period");
      const description = add(summary, "p");
      const message = add(root, "div", "ph-status");
      message.setAttribute("role", "status");
      const plot = add(root, "div", "ph-plot");
      const canvas = add(plot, "canvas");
      canvas.setAttribute("role", "img");
      const details = add(root, "details", "ph-prices");
      add(details, "summary", "", "View prices as a table");
      const scroll = add(details, "div", "ph-scroll");
      scroll.tabIndex = 0;
      scroll.setAttribute("role", "region");
      scroll.setAttribute("aria-label", "Price history for " + c.name);
      const table = add(scroll, "table");
      let current, revision = 0;

      function draw(range, retryChart) {
        const requested = revision;
        message.textContent = "Loading chart…";
        loadChart().then(function (Chart) {
          if (closed || requested !== revision) return;
          plot.hidden = false;
          chart = new Chart(canvas, chartConfig(range, options.unit));
          message.textContent = "";
          if (retryChart) buttons[ranges.indexOf(range)].focus();
        }).catch(function () {
          if (closed || requested !== revision) return;
          plot.hidden = true;
          message.textContent = "Chart unavailable. Prices are in the table below. ";
          const btn = button(message, "Retry chart", function () { draw(range, true); });
          if (retryChart) btn.focus();
        });
      }

      function select(range) {
        // A → B → A while the CDN is loading still needs only one chart.
        revision++;
        current = range;
        buttons.forEach(function (b, i) {
          b.setAttribute("aria-pressed", String(ranges[i] === range));
        });
        clearChart();
        plot.hidden = true;
        message.textContent = "";
        const quotes = range.points.filter(function (p) { return p.price !== null; });
        const first = range.points[0], last = range.points[range.points.length - 1];
        const dates = dateLabel(first.key) + (last === first ? "" : " – " + dateLabel(last.key));
        period.textContent = (range.daily ? "Daily prices" : "Monthly averages") +
          " · " + dates + " · TT$ per " + options.unit;
        description.textContent = trend(range, quotes);
        details.hidden = !quotes.length;
        if (!quotes.length) return;
        canvas.setAttribute("aria-label", c.name + " · " + period.textContent + ". " + description.textContent);
        populateTable(table, range, c.name, options.unit);
        scroll.scrollTop = 0;
        draw(range, false);
      }

      const buttons = ranges.map(function (range) {
        return button(group, range.label, function () {
          if (range === current) return;
          select(range);
          if (options.onRange) options.onRange(range.label);
        });
      });
      const selected = ranges.find(function (range) { return range.label === options.range; })
        || ranges.find(function (range) { return range.points.some(function (p) { return p.price !== null; }); });
      select(selected);
      if (retry) buttons[ranges.indexOf(selected)].focus();
    }

    fetchData(false);
    return function () {
      closed = true;
      clearChart();
      root.remove();
    };
  }

  return { mount: mount };
})();
