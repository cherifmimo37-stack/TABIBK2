"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");

test("vaccination directory has one shared patient booking form and valid inline JavaScript",()=>{
  const html=fs.readFileSync("public/health-center.html","utf8");
  assert.equal((html.match(/id="bookingForm"/g)||[]).length,1,"There must be exactly one booking form");
  assert.equal((html.match(/class="booking"/g)||[]).length,0,"Schedule cards must not render repeated booking forms");
  assert.match(html,/id="bookingPanel"[^>]*class="card hidden"/,"Shared booking form should start hidden");
  assert.match(html,/data-choose-schedule/,"Each schedule should select the shared booking form");
  assert.doesNotMatch(html,/name="appointmentDate"/,"Patients must not manually choose an appointment date");
  assert.match(html,/--p:#351044/,"Vaccination directory must match TABIBK purple brand");
  assert.match(html,/--g:#c5a04b/,"Vaccination directory must match TABIBK gold brand");
  assert.ok(html.includes("🎈") && html.includes("🧸") && html.includes("☁️"),"Child-friendly balloons, teddy and clouds must be present");
  const scripts=[...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)].map(m=>m[1]).filter(x=>x.trim());
  assert.ok(scripts.length,"Inline application script must exist");
  scripts.forEach((source,index)=>assert.doesNotThrow(()=>new vm.Script(source),`Inline script ${index+1} must parse`));
});
