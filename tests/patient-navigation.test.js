"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

test("home page exposes only vaccination navigation and a fixed responsive viewport", () => {
  const html = fs.readFileSync("public/index.html", "utf8");
  assert.match(html, /class="tabibk-bottom-nav"/);
  assert.match(html, /id="tabibkBottomNavItems"/);
  assert.match(html, /href: "\/health-center\.html"/);
  assert.match(html, /label: "دليل التلقيحات"/);\n  const navItems = html.match(/const tabibkBottomNavItems = \[([\\s\\S]*?)\];/);\n  assert.ok(navItems, "Navigation configuration must exist");\n  assert.equal((navItems[1].match(/label:/g) || []).length, 1, "Only the vaccination item should be visible for now");
  assert.match(html, /icon: "fa-syringe"/);
  assert.match(html, /const tabibkBottomNavItems = \[/);
  assert.match(html, /grid-template-columns:repeat\(var\(--nav-count,1\),minmax\(0,1fr\)\)/);
  assert.match(html, /env\(safe-area-inset-bottom\)/);\n  assert.match(html, /height:100dvh/);\n  assert.match(html, /overscroll-behavior:none/);\n  assert.match(html, /overflow:hidden/);\n  assert.match(html, /@media\(max-height:560px\)/);\n  assert.doesNotMatch(html, /href: "\\/patient\\.html"/);\n  assert.doesNotMatch(html, /href: "\\/doctor\\.html"/);

  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)]
    .map(match => match[1])
    .filter(source => source.trim());
  assert.ok(scripts.length, "Inline navigation script must exist");
  scripts.forEach((source, index) => {
    assert.doesNotThrow(() => new vm.Script(source), `Inline script ${index + 1} must parse`);
  });
});
