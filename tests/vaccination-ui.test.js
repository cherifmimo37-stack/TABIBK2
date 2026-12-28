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
  assert.match(html,/--p:#246fca/,"Vaccination directory must use the child-friendly blue theme");
  assert.match(html,/--gold:#ffc94d/,"Vaccination directory must retain golden yellow accents");
  assert.match(html,/linear-gradient\(112deg,#246fca 0%,#359fe0 53%,#55c5ce 100%\)/,"Vaccination hero must use the bright blue child-friendly gradient");
  assert.match(html,/window\.setTabibkAndroidFcmToken/,"Android FCM token bridge must be available");
  assert.match(html,/booking_number/,"The parent confirmation must show the sequential booking number");
  assert.match(html,/متابعة حجوزاتي/,"Parents must have a private booking tracking area");
  assert.match(html,/TRACKING_KEY/,"Parent tracking credentials must be saved locally for later lookup");
  assert.match(html,/public\/bookings\/track/,"Parent tracking must use the protected booking token endpoint");
  assert.match(html,/refreshFacilityDashboard/,"Facility dashboard must refresh while visible");
  assert.match(html,/remaining_capacity/,"Public vaccination schedules must show remaining seats");
  assert.match(html,/الحصة القادمة ممتلئة/,"Full sessions must explain automatic next-session selection");

  assert.match(html,/public\/facility\/device-token/,"New institutions must register a device for approval status notifications");
  const messaging=fs.readFileSync("android/app/src/main/java/com/tabibk/app/FirebaseMessagingService.kt","utf8");
  assert.match(messaging,/vaccination_reminder_24h/,"Android must recognize vaccination reminder pushes");
  assert.match(messaging,/vaccination_reminder_1h/,"Android must recognize the one-hour vaccination reminder");

  assert.match(html,/id="browseTab"[^>]*>🔎 البحث عن مؤسسة/,"Search must be the first primary action");
  assert.match(html,/id="registerTab"[^>]*>🏥 تسجيل مؤسسة جديدة/,"Facility registration must be the second action");
  assert.match(html,/id="loginTab"[^>]*>🔐 دخول المؤسسة/,"Facility login must be the third action");
  assert.match(html,/id="loginForm"[\s\S]*?<button class="btn" type="submit"/,"Facility login must use an explicit submit button");
  assert.match(html,/في انتظار التأكيد/,"Facility booking status must be translated to Arabic");
  assert.match(html,/data-status="confirmed"/,"Pending bookings must offer a confirmation action");
  assert.match(html,/data-status="completed"/,"Confirmed bookings must offer completion action");
  const scripts=[...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)].map(m=>m[1]).filter(x=>x.trim());
  assert.ok(scripts.length,"Inline application script must exist");
  scripts.forEach((source,index)=>assert.doesNotThrow(()=>new vm.Script(source),`Inline script ${index+1} must parse`));
});

test("Android FCM background notifications use the audible lock-screen channel and app icon",()=>{
  const manifest=fs.readFileSync("android/app/src/main/AndroidManifest.xml","utf8");
  const activity=fs.readFileSync("android/app/src/main/java/com/tabibk/app/MainActivity.kt","utf8");
  const server=fs.readFileSync("server.js","utf8");
  assert.match(manifest,/default_notification_channel_id[\s\S]*?tabibk_notifications_v2/);
  assert.match(manifest,/default_notification_icon[\s\S]*?@drawable\/ic_tabibk/);
  assert.match(activity,/NotificationChannel\([\s\S]*?tabibk_notifications_v2/);
  assert.match(activity,/R\.raw\.tabibk_notification/);
  assert.match(server,/priority:\s*"high"[\s\S]*?channelId:\s*"tabibk_notifications_v2"[\s\S]*?sound:\s*"tabibk_notification"/);
});
