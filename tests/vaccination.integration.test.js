"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const express=require("express");
const {Pool}=require("pg");
const wilayas=require("../wilayas.json");
const {createVaccinationRouter}=require("../vaccination");

test("vaccination registration, approval, persistent sessions and booking safeguards",async()=>{
  assert.equal(process.env.NODE_ENV,"test","Refusing to run outside NODE_ENV=test");
  assert.ok(process.env.VACCINATION_TEST_DATABASE_URL,"VACCINATION_TEST_DATABASE_URL is required");
  const pool=new Pool({connectionString:process.env.VACCINATION_TEST_DATABASE_URL});
  const adminKey="vaccination-integration-admin-key";
  const servers=[];
  const pushEvents=[];
  const routers=[];
  const start=async()=>{
    const router=createVaccinationRouter({pool,adminKey,wilayas,sendPush:async(tokens,notification,data)=>{pushEvents.push({tokens,notification,data});}});
    await router.initialize();
    routers.push(router);
    const app=express();
    app.use(express.json({limit:"3mb"}));
    app.use("/api/vaccination",router);
    const server=await new Promise((resolve,reject)=>{const x=app.listen(0,()=>resolve(x));x.once("error",reject);});
    servers.push(server);
    return "http://127.0.0.1:"+server.address().port;
  };
  const request=async(base,path,{method="GET",body,headers={}}={})=>{
    const response=await fetch(base+path,{method,headers:{...(body?{"content-type":"application/json"}:{}),...headers},body:body?JSON.stringify(body):undefined});
    const contentType=response.headers.get("content-type")||"";
    const data=contentType.includes("application/json")?await response.json():Buffer.from(await response.arrayBuffer());
    return {response,data};
  };
  try{
    await pool.query("SELECT 1");
    const base=await start();
    await pool.query("TRUNCATE vaccination_sessions,vaccination_audit_logs,vaccination_bookings,vaccination_schedules,vaccination_users,vaccination_facilities RESTART IDENTITY CASCADE");
    const suffix=String(Date.now()).slice(-8);
    const wilaya=wilayas.find(x=>String(x.code)==="2");
    const commune=wilaya.communes[0].name;
const registration={
      name:"مؤسسة اختبار التلقيح "+suffix,
      type:"مؤسسة عمومية للصحة الجوارية",
      wilayaCode:"2",
      municipality:commune,
      address:"عنوان تجريبي",
      responsibleName:"مسؤول الاختبار",
      responsibleRole:"مسؤول إداري",
      phone:"05"+suffix,
      email:"vaccination-"+suffix+"@example.test",
      password:"StrongPass123"
    };
    const submitted=await request(base,"/api/vaccination/register",{method:"POST",body:registration});
    assert.equal(submitted.response.status,201,JSON.stringify(submitted.data));
    const preApprovalDevice=await request(base,"/api/vaccination/public/facility/device-token",{method:"POST",body:{email:registration.email,phone:registration.phone,token:"pre-approval-fcm-token-01234567890123456789"}});
    assert.equal(preApprovalDevice.response.status,200,"Institution devices must register before admin approval");
    const hidden=await request(base,"/api/vaccination/public/facilities");
    assert.equal(hidden.response.status,200);
    assert.equal(hidden.data.facilities.length,0,"Pending facilities must not be public");
    const pendingLogin=await request(base,"/api/vaccination/login",{method:"POST",body:{identifier:registration.email,password:registration.password}});
    assert.equal(pendingLogin.response.status,403,"Pending facility must not log in");
    const adminHeaders={"x-admin-key":adminKey};
    const list=await request(base,"/api/vaccination/admin/facilities",{headers:adminHeaders});
    assert.equal(list.response.status,200);
    const facility=list.data.facilities.find(x=>x.name===registration.name);
    assert.ok(facility,"New facility must appear in admin queue");
    const removedProofRoute=await request(base,"/api/vaccination/admin/facilities/"+facility.id+"/proof",{headers:adminHeaders});
    assert.equal(removedProofRoute.response.status,404,"Proof download route must be removed");
    const proofColumns=await pool.query("SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='vaccination_facilities' AND column_name IN ('proof_mime','proof_name','proof_data')");
    assert.equal(proofColumns.rowCount,0,"Stored proof columns must be dropped by migration");
    const approval=await request(base,"/api/vaccination/admin/facilities/"+facility.id+"/status",{method:"PATCH",headers:adminHeaders,body:{status:"approved",note:"تم التحقق"}});
    assert.equal(approval.response.status,200,JSON.stringify(approval.data));
    assert.equal(pushEvents.length,1,"Institution approval must notify its registered device");
    assert.equal(pushEvents[0].data.type,"vaccination_facility_status");
    const visible=await request(base,"/api/vaccination/public/facilities");
    assert.equal(visible.data.facilities.length,1);
    const login=await request(base,"/api/vaccination/login",{method:"POST",body:{identifier:registration.email,password:registration.password}});
    assert.equal(login.response.status,200,JSON.stringify(login.data));
    const token=login.data.token;
    assert.ok(token);
    const auth={authorization:"Bearer "+token};
    const facilityDevice=await request(base,"/api/vaccination/facility/device-token",{method:"POST",headers:auth,body:{token:"facility-fcm-token-01234567890123456789"}});
    assert.equal(facilityDevice.response.status,200);
    const weekday=4;
    const schedule=await request(base,"/api/vaccination/facility/schedules",{method:"POST",headers:auth,body:{vaccineName:"تلقيح تجريبي",ageGroup:"الأطفال",weekday,startTime:"09:00",endTime:"10:00",capacity:2,notes:"اختبار"}});
    assert.equal(schedule.response.status,201,JSON.stringify(schedule.data));
    const scheduleId=schedule.data.schedule.id;
    const restartedBase=await start();
    const restoredSession=await request(restartedBase,"/api/vaccination/me",{headers:auth});
    assert.equal(restoredSession.response.status,200,"Facility session must survive router/server restart");
    const bookingBody={scheduleId,patientName:"ولي تجريبي",patientPhone:"0551111111",childName:"طفل تجريبي",fcmToken:"parent-fcm-token-01234567890123456789"};
    const expectedWeekday=weekday;
    const first=await request(base,"/api/vaccination/public/bookings",{method:"POST",body:bookingBody});
    assert.equal(first.response.status,201,JSON.stringify(first.data));
    assert.ok(first.data.booking.appointment_date,"Server must assign the appointment date from the selected session");
    assert.equal(first.data.booking.booking_number,1,"First booking at a facility must be numbered 1");
    assert.equal(pushEvents.length,2,"New booking must notify the facility");
    assert.equal(pushEvents[1].data.type,"vaccination_booking_new");
    const reminderJobs=await pool.query("SELECT reminder_type,status FROM vaccination_reminder_jobs WHERE booking_id=$1 ORDER BY reminder_type",[first.data.booking.id]);
    assert.equal(reminderJobs.rowCount,2,"Each booking must schedule both 24-hour and 1-hour reminders");
    assert.deepEqual(reminderJobs.rows.map(x=>x.reminder_type),["1h","24h"]);
    await pool.query("UPDATE vaccination_reminder_jobs SET due_at=NOW() WHERE booking_id=$1 AND reminder_type='24h'",[first.data.booking.id]);
    await routers[0].processDueReminders();
    assert.equal(pushEvents.length,3,"Due vaccination reminder must be sent by the durable worker");
    assert.equal(pushEvents[2].data.type,"vaccination_reminder_24h");
    const sentReminder=await pool.query("SELECT status,sent_at FROM vaccination_reminder_jobs WHERE booking_id=$1 AND reminder_type='24h'",[first.data.booking.id]);
    assert.equal(sentReminder.rows[0].status,"sent");
    assert.ok(sentReminder.rows[0].sent_at,"Successfully delivered reminders must be marked sent");
    assert.equal(new Date(String(first.data.booking.appointment_date).slice(0,10)+"T12:00:00Z").getUTCDay(),expectedWeekday,"Assigned date must match the selected session weekday");
    const duplicate=await request(base,"/api/vaccination/public/bookings",{method:"POST",body:bookingBody});
    assert.equal(duplicate.response.status,409,"Duplicate active booking must be rejected");
    const second=await request(base,"/api/vaccination/public/bookings",{method:"POST",body:{...bookingBody,patientPhone:"0552222222",childName:"طفل ثان"}});
    assert.equal(second.response.status,201,JSON.stringify(second.data));
    assert.equal(second.data.booking.booking_number,2,"Second booking at the same facility must be numbered 2");
    const fullSchedule=await request(base,"/api/vaccination/public/facilities/"+facility.id+"/schedules");
    assert.equal(fullSchedule.data.schedules[0].remaining_capacity,0,"Public schedule cards must show zero seats when the next session is full");
    const overCapacity=await request(base,"/api/vaccination/public/bookings",{method:"POST",body:{...bookingBody,fcmToken:undefined,patientPhone:"0553333333",childName:"طفل ثالث"}});
    assert.equal(overCapacity.response.status,201,"When a session is full, the booking should move to the next available weekly session");
    const nextWeek=new Date(String(first.data.booking.appointment_date).slice(0,10)+"T12:00:00Z");
    nextWeek.setUTCDate(nextWeek.getUTCDate()+7);
    assert.equal(String(overCapacity.data.booking.appointment_date).slice(0,10),nextWeek.toISOString().slice(0,10),"Full capacity must move the booking forward by one week");
    const confirmed=await request(base,"/api/vaccination/facility/bookings/"+second.data.booking.id,{method:"PATCH",headers:auth,body:{status:"confirmed"}});
    assert.equal(confirmed.response.status,200,JSON.stringify(confirmed.data));
    assert.equal(pushEvents.length,6,"New bookings and a status change must notify the correct devices");
    assert.equal(pushEvents[5].data.type,"vaccination_booking_status");
    const repeatedConfirmation=await request(base,"/api/vaccination/facility/bookings/"+second.data.booking.id,{method:"PATCH",headers:auth,body:{status:"confirmed"}});
    assert.equal(repeatedConfirmation.response.status,200);
    assert.equal(repeatedConfirmation.data.unchanged,true,"Repeated status updates should be idempotent");
    assert.equal(pushEvents.length,6,"Repeating the same status must not send a duplicate notification");
    const completed=await request(base,"/api/vaccination/facility/bookings/"+second.data.booking.id,{method:"PATCH",headers:auth,body:{status:"completed"}});
    assert.equal(completed.response.status,200,"Confirmed bookings can be marked completed");
    const reopenCompleted=await request(base,"/api/vaccination/facility/bookings/"+second.data.booking.id,{method:"PATCH",headers:auth,body:{status:"confirmed"}});
    assert.equal(reopenCompleted.response.status,409,"Completed bookings cannot be reopened");
    const cancelled=await request(base,"/api/vaccination/facility/bookings/"+first.data.booking.id,{method:"PATCH",headers:auth,body:{status:"cancelled"}});
    assert.equal(cancelled.response.status,200,"Pending bookings can be cancelled");
    const reopenCancelled=await request(base,"/api/vaccination/facility/bookings/"+first.data.booking.id,{method:"PATCH",headers:auth,body:{status:"confirmed"}});
    assert.equal(reopenCancelled.response.status,409,"Cancelled bookings cannot be reopened");
    assert.equal(pushEvents.length,7,"Only the completed booking with an active parent token receives a status push");
    const paused=await request(base,"/api/vaccination/facility/schedules/"+scheduleId,{method:"PATCH",headers:auth,body:{active:false}});
    assert.equal(paused.response.status,200);
    const hiddenSchedules=await request(base,"/api/vaccination/public/facilities/"+facility.id+"/schedules");
    assert.equal(hiddenSchedules.data.schedules.length,0,"Paused schedule must not be public");
    const audit=await pool.query("SELECT action FROM vaccination_audit_logs WHERE facility_id=$1",[facility.id]);
    const actions=audit.rows.map(x=>x.action);
    for(const action of ["registration_submitted","facility_status_changed","schedule_created","booking_created","booking_status_changed","schedule_status_changed"])assert.ok(actions.includes(action),"Missing audit event: "+action);
  }finally{
    for(const server of servers)await new Promise(resolve=>server.close(resolve));
    await pool.query("TRUNCATE vaccination_sessions,vaccination_audit_logs,vaccination_bookings,vaccination_schedules,vaccination_users,vaccination_facilities RESTART IDENTITY CASCADE").catch(()=>{});
    await pool.end();
  }
});
