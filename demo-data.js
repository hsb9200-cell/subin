(() => {
  const api = "preview-data.invalid";
  const owner = "10000000-0000-4000-8000-000000000001";
  const profile = "20000000-0000-4000-8000-000000000001";
  const firstPet = "30000000-0000-4000-8000-000000000001";
  const familyName = "예시 보호자";
  const key = "subin-preview-v1";
  const dateFormatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
  });
  const timeFormatter = new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const date = (stamp = Date.now()) => dateFormatter.format(new Date(stamp));
  const time = (stamp) => timeFormatter.format(new Date(stamp));
  const uuid = () => crypto.randomUUID();
  const now = Date.now();
  const user = { id: owner, aud: "authenticated", role: "authenticated", is_anonymous: false,
    app_metadata: {}, user_metadata: { full_name: familyName }, created_at: new Date(now).toISOString() };
  const encode = (value) => btoa(JSON.stringify(value)).replace(/=+$/, "").replaceAll("+", "-").replaceAll("/", "_");
  const exp = Math.floor(now / 1000) + 86400;
  const session = {
    user, expires_at: exp, expires_in: 86400, token_type: "bearer", refresh_token: "preview-only",
    access_token: encode({ alg: "HS256", typ: "JWT" }) + "." + encode({ sub: owner, exp, aud: "authenticated", role: "authenticated" }) + ".preview",
  };
  const initial = () => ({
    pets: [{ id: firstPet, name: "보리", breed: "푸들", birth_date: "2018-06-12", diagnosis_date: "2024-08-15",
      weight_kg: 6.2, insulin_name: "예시 인슐린", standard_dose_units: 3, target_glucose_min: 80, target_glucose_max: 180 }],
    schedules: ["08:00", "20:00"].map((t, n) => ({ id: uuid(), pet_id: firstPet, dose_slot_number: n + 1,
      scheduled_time: t, standard_dose_units: 3, is_active: true })),
    glucose: [112, 145, 71, 132, 205, 153, 138].map((n, i) => ({ id: uuid(), pet_id: firstPet,
      measured_at: new Date(now - (145-i*24)*3600000).toISOString(), glucose_level: n,
      meal_status: n > 180 ? "post_meal" : i % 2 === 0 ? "fasting" : "pre_meal", memo: null, measured_by_name: familyName })),
    receipts: [], devices: [{id: uuid(), pet_id: firstPet, device_name:"스마트 주사기 센서 (모의)",
      device_mac_address:"MOCK-BLE-INJECTOR-01", battery_level:92, paired_by:profile}],
    messages: [], jobs: [], invitations: [],
  });
  let state;
  try { state = JSON.parse(localStorage.getItem(key)); } catch {}
  state ||= initial();
  function save() { try { localStorage.setItem(key, JSON.stringify(state)); } catch {} }
  if (!state.receipts.length && !state.initialized) {
    state.receipts.push({ log_id:uuid(), pet_id:firstPet, schedule_id:state.schedules[0].id, target_date:date(),
      completed_at:new Date(date()+"T08:05:00+09:00").toISOString(), recorded_by_name:familyName, dosage:3, injection_site:"back_left" });
    state.initialized = true;
  }
  try { localStorage.setItem("sb-preview-data-auth-token", JSON.stringify(session)); } catch {}
  save();

  const sockets = new Set();
  const realSocket = window.WebSocket;
  class PreviewSocket extends EventTarget {
    constructor(url) {
      super();
      this.url = String(url);
      this.readyState = 0;
      this.bufferedAmount = 0;
      this.protocol = "";
      this.extensions = "";
      this.binaryType = "arraybuffer";
      this.topics = new Set();
      sockets.add(this);
      setTimeout(() => { this.readyState = 1; this.onopen?.(new Event("open")); this.dispatchEvent(new Event("open")); }, 0);
    }
    message(data) {
      if (this.readyState !== 1) return;
      const event = new MessageEvent("message",{data:JSON.stringify(data)});
      this.onmessage?.(event);
      this.dispatchEvent(event);
    }
    send(data) {
      if (typeof data !== "string") return;
      const [join, ref, topic, event, payload] = JSON.parse(data);
      if (event === "phx_join") this.topics.add(topic);
      if (event === "phx_leave") this.topics.delete(topic);
      if (event === "phx_join" || event === "phx_leave" || event === "heartbeat") {
        const response = event === "phx_join" ? {
          postgres_changes: (payload?.config?.postgres_changes || []).map((binding, id) => ({ ...binding, id: id + 1 })),
        } : {};
        setTimeout(() => this.message([join, ref, topic, "phx_reply", {status:"ok", response}]),0);
      }
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      sockets.delete(this);
      const event = new CloseEvent("close",{code:1000,wasClean:true});
      this.onclose?.(event);
      this.dispatchEvent(event);
    }
  }
  const transport = function(url, protocols) {
    return new URL(String(url)).hostname === api ? new PreviewSocket(url) : new realSocket(url, protocols);
  };
  Object.assign(transport, {CONNECTING:0,OPEN:1,CLOSING:2,CLOSED:3});
  window.WebSocket = transport;

  const realFetch = window.fetch.bind(window);
  const respond = (value, status = 200) => new Response(JSON.stringify(value), {
    status, headers: { "Content-Type":"application/json" },
  });
  const error = (code, message) => respond({code,message},400);
  window.fetch = async (input, opts) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    const url = new URL(rawUrl, location.href);
    if (url.hostname !== api) return realFetch(input, opts);
    const request = new Request(input, opts);
    const path = url.pathname;
    if (path === "/auth/v1/user") return respond(user);
    if (path === "/auth/v1/token") return respond(session);
    const method = request.method;
    const params = Object.fromEntries(url.searchParams);
    const body = ["POST", "PATCH", "PUT"].includes(method) ? await request.json().catch(() => ({})) : params;
    const single = request.headers.get("accept")?.includes("object+json");
    const one = (row) => respond(single ? row : [row]);
    const petId = body.p_pet_id || body.pet_id || (params.pet_id?.startsWith("eq.") ? params.pet_id.slice(3) : undefined);
    const pet = state.pets.find(p => p.id === petId);
    const records = state.glucose.filter(g => g.pet_id === petId);
    const schedules = state.schedules.filter(s => s.pet_id === petId);
    const receipt = (id, day = date()) => state.receipts.find(r => r.schedule_id === id && r.target_date === day);
    function category(value) { return value < pet.target_glucose_min ? "LOW" : value > pet.target_glucose_max ? "HIGH" : "NORMAL"; }
    function table(rows) {
      const kept = rows.filter(row => Object.entries(params).every(([col, value]) => !value.startsWith("eq.") || String(row[col]) === value.slice(3)));
      return respond(single ? (kept[0] || null) : kept.slice(0, Number(params.limit) || kept.length));
    }

    switch (path) {
      case "/rest/v1/pet_profiles": return table(state.pets);
      case "/rest/v1/medication_schedules": return table(state.schedules);
      case "/rest/v1/users": return table([{id:profile,auth_id:owner,display_name:familyName}]);
      case "/rest/v1/family_memberships":
        return table(state.pets.map(p=>({pet_id:p.id,user_id:profile,role:"primary_owner"})));
      case "/rest/v1/device_links":
        if (method === "POST") { state.devices.push({id:uuid(),...body}); save(); return respond([]); }
        if (method === "DELETE") {
          const id = params.id?.slice(3);
          state.devices = state.devices.filter(d=>d.id!==id); save(); return one({id});
        }
        return table(state.devices);
      case "/rest/v1/report_jobs": return table(state.jobs);
      case "/rest/v1/ai_consultation_logs": return table(state.messages.slice().reverse());
      case "/rest/v1/rpc/is_pet_primary_owner": return respond(state.pets.some(p => p.id === body.lookup_pet_id));
      case "/rest/v1/rpc/get_today_medication_status":
      case "/rest/v1/rpc/get_today_medication_cards":
        return respond(schedules.filter(s => s.is_active).sort((a,b)=>a.dose_slot_number-b.dose_slot_number).map(s => {
          const r = receipt(s.id);
          return { schedule_id:s.id,round_number:s.dose_slot_number,scheduled_time:s.scheduled_time,
            default_dosage:s.standard_dose_units,insulin_name:pet.insulin_name,is_completed:!!r,
            log_id:r?.log_id ?? null, completed_at:r?.completed_at ?? null, recorded_by_name:r?.recorded_by_name ?? null,
            actual_dosage:r?.dosage ?? null,injection_site:r?.injection_site ?? null };
        }));
      case "/rest/v1/rpc/confirm_medication_dose": {
        const schedule = schedules.find(s => s.id === body.p_schedule_id && s.is_active);
        if (!schedule || body.p_expected_date !== date()) return error("22023","Invalid sample schedule");
        const old = receipt(schedule.id);
        if (old) return one({...old,status:"ALREADY_COMPLETED"});
        const r = {log_id:uuid(),pet_id:petId,schedule_id:schedule.id,target_date:date(),
          completed_at:new Date().toISOString(),recorded_by_name:familyName,dosage:body.p_dosage,injection_site:body.p_injection_site};
        state.receipts.push(r); save();
        const topic = "realtime:pet-medication:"+petId;
        const payload = {logId:r.log_id,petId,scheduleId:r.schedule_id,roundNumber:schedule.dose_slot_number,
          completedAt:r.completed_at,recordedByName:r.recorded_by_name,dosage:r.dosage,injectionSite:r.injection_site};
        for(const socket of sockets) if (socket.topics.has(topic)) setTimeout(()=>socket.message([null,null,topic,"broadcast",{event:"MEDICATION_CONFIRMED",payload}]),0);
        return one({...r,status:"SUCCESS"});
      }
      case "/rest/v1/rpc/get_blood_glucose_trend":
        if (!pet) return respond([]);
        return respond(records.filter(g => Date.parse(g.measured_at) >= Date.now()-Number(body.p_days)*86400000)
          .sort((a,b)=>a.measured_at.localeCompare(b.measured_at)).map(g=>({...g,target_glucose_min:pet.target_glucose_min,
            target_glucose_max:pet.target_glucose_max,status_category:category(g.glucose_level)})));
      case "/rest/v1/rpc/record_blood_glucose": {
        const row = {id:body.p_entry_id, pet_id:petId, measured_at:body.p_measured_at, glucose_level:body.p_glucose_level,
          meal_status:body.p_meal_status,memo:body.p_memo ?? null,measured_by_name:familyName};
        if (!state.glucose.some(g=>g.id===row.id)) {state.glucose.push(row); save();}
        return one({...row,log_id:row.id,status_category:category(row.glucose_level)});
      }
      case "/rest/v1/rpc/get_monthly_calendar_summary": {
        const count=new Date(Date.UTC(body.p_year,body.p_month,0)).getUTCDate();
        const stamp=[body.p_year,String(body.p_month).padStart(2,"0")].join("-");
        return respond(Array.from({length:count}, (_,i)=>{
          const day=stamp+"-"+String(i+1).padStart(2,"0");
          const values=records.filter(g=>date(g.measured_at)===day);
          const done=schedules.filter(s=>receipt(s.id,day)).length;
          return {calendar_date:day,completed_schedules_count:done,total_schedules_count:schedules.length,glucose_count:values.length,
            avg_glucose_level:values.length ? Math.round(values.reduce((n,g)=>n+g.glucose_level,0)/values.length) : null,
            has_abnormal_glucose: values.some(g=>category(g.glucose_level)!=="NORMAL")};
        }));
      }
      case "/rest/v1/rpc/get_calendar_day_details":
        return one({ medications:schedules.flatMap(s=>{
          const r=receipt(s.id,body.p_date);
          return r ? [{log_id:r.log_id,round_number:s.dose_slot_number,completed_time_kst:time(r.completed_at),
            actual_dosage:r.dosage,recorded_by_name:r.recorded_by_name,injection_site:r.injection_site}] : [];
        }), glucose_logs:records.filter(g=>date(g.measured_at)===body.p_date).map(g=>({...g,log_id:g.id,measured_time_kst:time(g.measured_at)})) });
      case "/rest/v1/rpc/upsert_pet_profile_with_schedules": {
        const id=petId || body.p_new_pet_id;
        const p={id,name:body.p_name,breed:body.p_breed,birth_date:body.p_birth_date,diagnosis_date:body.p_diagnosis_date,
          weight_kg:body.p_weight,insulin_name:body.p_insulin_name,standard_dose_units:body.p_default_dosage,
          target_glucose_min:body.p_target_glucose_min,target_glucose_max:body.p_target_glucose_max};
        state.pets = [...state.pets.filter(x=>x.id!==id),p];
        const prior=state.schedules.filter(x=>x.pet_id===id);
        state.schedules = [...state.schedules.filter(x=>x.pet_id!==id), ...body.p_schedules.map((s,i)=>({id:prior[i]?.id || uuid(),
          pet_id:id,dose_slot_number:s.round_number,scheduled_time:s.scheduled_time,standard_dose_units:s.default_dosage,is_active:true}))];
        save(); return one({pet_id:id,name:p.name,schedule_count:body.p_schedules.length});
      }
      case "/rest/v1/rpc/get_family_invitation_status": {
        const entry=state.invitations.find(i=>i.pet_id===petId && i.expires_at > new Date().toISOString());
        return one({expires_at:entry?.expires_at ?? null, checked_at:new Date().toISOString(), caregiver_names:["예시 보조 가족"]});
      }
      case "/rest/v1/rpc/issue_invitation_token": {
        const entry={pet_id:petId,token:uuid().replaceAll("-","")+uuid().slice(0,11),expires_at:new Date(Date.now()+86400000).toISOString(),pet_name:pet.name};
        state.invitations=state.invitations.filter(i=>i.pet_id!==petId);
        state.invitations.push(entry); save(); return one(entry);
      }
      case "/rest/v1/rpc/get_invitation_details": {
        // Invitations are demonstration-only and do not grant access to other browsers or accounts.
        return one({pet_name:null,inviter_name:null,is_valid:false,rejection_reason:"NOT_FOUND",accepted_pet_id:null});
      }
      case "/rest/v1/rpc/request_report_generation": {
        const id=uuid();
        state.jobs.unshift({id,pet_id:petId,start_date:body.p_start_date,end_date:body.p_end_date,
          status:"pending",progress_percent:0,file_size_bytes:null,requested_by:profile});
        save(); return one({job_id:id,status:"pending",progress:0});
      }
      case "/functions/v1/generate-clinical-report": {
        const job=state.jobs.find(j=>j.id===body.jobId);
        if (job) { job.status="completed"; job.progress_percent=100; job.file_size_bytes=700; save(); } 
        return respond({status:"completed"});
      }
      case "/rest/v1/rpc/get_report_download_info": {
        const job = state.jobs.find(j=>j.id===body.p_job_id);
        return one({file_path:"preview.pdf",data_checksum:"0".repeat(64),pet_name:state.pets.find(p=>p.id===job?.pet_id)?.name,
          start_date:job?.start_date,end_date:job?.end_date});
      }
      case "/storage/v1/object/sign/clinical-reports/preview.pdf": return respond({signedURL:"/object/sign/clinical-reports/preview.pdf?token=preview"});
      case "/functions/v1/chat-consultation": {
        const row={id:uuid(),pet_id:petId,user_query:body.query,
          bot_response:"식사·투약·혈당 측정 시각과 평소와 다른 행동을 기록해 가족과 공유해 보세요. 진료 때 이 기록을 담당 수의사에게 보여주면 변화를 설명하는 데 도움이 됩니다.",
          created_at:new Date().toISOString(),system_prompt_version:"v1.0.0-guardrail"};
        state.messages.push(row); save(); return respond({...row,log_id:row.id, disclaimer:"본 안내는 진료 및 처방을 대체할 수 없으며 이상 증상 시 수의사와 상담하십시오."});
      }
      default: return error("PREVIEW_ONLY","이 체험판에서는 예시 데이터만 사용할 수 있습니다.");
    }
  };
})();
