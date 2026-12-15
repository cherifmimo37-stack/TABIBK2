"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

test("home page exposes an extensible bottom navigation with vaccination directory", () => {
  const html = fs.readFileSync("public/index.html", "utf8");
  assert.match(html, /class="tabibk-bottom-nav"/);
  assert.match(html, /id="tabibkBottomNavItems"/);
  assert.match(html, /href: "\/health-center\.html"/);
  assert.match(html, /label: "دليل التلقيحات"/);
  assert.match(html, /icon: "fa-syringe"/);
  assert.match(html, /const tabibkBottomNavItems = \[/);
  assert.match(html, /grid-template-columns:repeat\(var\(--nav-count,4\),minmax\(0,1fr\)\)/);
  assert.match(html, /env\(safe-area-inset-bottom\)/);

  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)]
    .map(match => match[1])
    .filter(source => source.trim());
  assert.ok(scripts.length, "Inline navigation script must exist");
  scripts.forEach((source, index) => {
    assert.doesNotThrow(() => new vm.Script(source), `Inline script ${index + 1} must parse`);
  });
});
