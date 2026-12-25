"use strict";
(() => {
  const $ = id => document.getElementById(id);
  const state = { token: "", slug: "", repo: null, workflow: null, files: [], runs: [], page: 1, busy: false, refreshing: false, artifactCache: new Map(), socialCache: new Map(), timer: null, pending: null };
  const API = "https://api.github.com";
  const API_VERSION = "2026-03-10";
  const MiB = 1024 * 1024;
  const FILE_EXT = /\.(py|zip|png|jpe?g|webp|svg|gif|bmp|ico|wav|mp3|m4a|flac|ogg|aac|ttf|otf|woff2?|json|csv|tsv|txt|md|tex|cfg|yaml|yml|toml|npy|npz|mp4|mov|webm|pdf)$/i;
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const escPath = s => s.split("/").map(encodeURIComponent).join("/");
  function el(tag, className, text) { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; }
  function link(label, href, className = "") { const a = el("a", className, label); a.href = href; a.target = "_blank"; a.rel = "noopener noreferrer"; return a; }
  function action(label, fn, className = "secondary") { const b = el("button", className, label); b.type = "button"; b.addEventListener("click", fn); return b; }
  function size(n) { return n >= MiB ? (n / MiB).toFixed(1) + " MiB" : (n / 1024).toFixed(1) + " KiB"; }
  function message(text, type = "") {
    const m = $("message"); m.textContent = text; m.className = "notice " + (text ? type : "hidden");
    $("operationStatus").textContent = text;
  }
  function pendingInfo(text) {
    $("pending").textContent = text || ""; $("pending").hidden = !text;
  }
  function redact(s) { let text = String(s || ""); if (state.token) text = text.split(state.token).join("[redacted]"); return text.replace(/github_pat_[A-Za-z0-9_]+/g, "[redacted]").slice(0, 600); }
  class ApiError extends Error {
    constructor(status, detail) { super("GitHub " + status + ": " + detail); this.status = status; }
  }
  async function api(path, method = "GET", data) {
    if (!state.token) throw new Error("Prvo poveži GitHub.");
    if (!path.startsWith("/repos/" + state.slug + "/") && path !== "/repos/" + state.slug) throw new Error("Nedozvoljena API putanja.");
    let res;
    try {
      res = await fetch(API + path, {
        method, mode: "cors", credentials: "omit", redirect: "error", cache: "no-store",
        headers: { "Accept": "application/vnd.github+json", "Authorization": "Bearer " + state.token, "X-GitHub-Api-Version": API_VERSION, ...(data !== undefined ? {"Content-Type":"application/json"} : {}) },
        ...(data !== undefined ? {body: JSON.stringify(data)} : {})
      });
    } catch {
      throw new Error("GitHub API nije dostupan ili je veza prekinuta. Proveri stanje na GitHub-u pre ponovnog pokretanja.");
    }
    if (res.status === 204) return null;
    let body;
    try { body = await res.json(); } catch { body = null; }
    if (!res.ok) {
      const detail = redact(body?.message || res.statusText);
      const hint = res.status === 401 ? " Proveri token ili datum isteka." : res.status === 403 ? (detail.includes("Resource not accessible") ? " Dozvole tokena/owner nisu dovoljne; ova poruka nije dokaz potrošenih Actions minuta. Operacija: "+method+" "+path.split("?")[0]+(res.headers.get("X-Accepted-GitHub-Permissions") ? " Potrebno: "+res.headers.get("X-Accepted-GitHub-Permissions") : "") : " Proveri konkretan odgovor GitHub-a, dozvole i kvote.") : res.status === 404 ? " Proveri OWNER/REPO, dozvolu tokena i render.yml." : res.status === 429 ? " Previše zahteva; sačekaj pa proveri stanje." : "";
      throw new ApiError(res.status, detail + hint);
    }
    return body;
  }
  function endpoint(part) { return "/repos/" + state.slug + part; }
  function repoURL() { return "https://github.com/" + state.slug; }
  function workflowPath() { return "/actions/workflows/" + encodeURIComponent(String(state.workflow.id)); }
  function runURL(run) { return repoURL() + "/actions/runs/" + encodeURIComponent(String(run.id)); }
  function active(run) { return run.status !== "completed"; }
  function setBusy(value) {
    state.busy = value;
    $("connectBtn").disabled = value;
    $("disconnect").disabled = value;
    $("launch").disabled = value || !state.workflow;
    $("refresh").disabled = value || !state.workflow;
  }
  async function connect(ev) {
    ev.preventDefault();
    if (state.busy) return;
    const repo = $("repo").value.trim().replace(/^https:\/\/github\.com\//i,"").replace(/\/$/,"");
    const token = $("token").value.trim();
    if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo) || /\/(?:\.|\.\.)$/.test(repo)) return message("Unesi repository kao OWNER/REPO.", "danger");
    if (!token.startsWith("github_pat_")) return message("Koristi fine-grained personal access token (github_pat_…).", "danger");
    setBusy(true); disconnect(false);
    state.slug = repo; state.token = token;
    $("token").value = "";
    try {
      state.repo = await api(endpoint(""));
      if (state.repo.archived || state.repo.disabled) throw new Error("Repository je arhiviran ili onemogućen.");
      state.workflow = await api(endpoint("/actions/workflows/render.yml"));
      if (state.workflow.state !== "active") throw new Error("Workflow nije aktivan. Uključi Actions i proveri render.yml.");
      $("connectionDot").classList.add("connected");
      $("connectionState").textContent = "GitHub povezan";
      $("disconnect").hidden = false;
      $("repoInfo").hidden = false;
      $("repoInfo").textContent = "Povezan: " + state.slug + " • " + (state.repo.private ? "Private" : "Public") + " • grana " + state.repo.default_branch;
      $("publicWarning").hidden = !!state.repo.private;
      $("publicOK").checked = false;
      $("actionsLink").hidden = false; $("actionsLink").href = repoURL() + "/actions";
      message("Repository i QuestNest workflow su pronađeni. Spremno za rad.", "success");
      await refresh(true);
      state.timer = setInterval(() => { if (!document.hidden && !state.busy) refresh(true, true); }, 20000);
    } catch(e) {
      const detail = redact(e.message); disconnect(false); message(detail, "danger");
    } finally { setBusy(false); }
  }
  function disconnect(resetMessage = true) {
    if (state.timer) clearInterval(state.timer);
    Object.assign(state, {token:"",slug:"",repo:null,workflow:null,runs:[],page:1,timer:null,pending:null});
    state.artifactCache.clear(); state.socialCache.clear(); $("token").value = "";
    $("connectionDot").classList.remove("connected"); $("connectionState").textContent = "Nije povezan";
    $("disconnect").hidden = true; $("repoInfo").hidden = true; $("actionsLink").hidden = true; $("publicWarning").hidden = true; $("publicOK").checked = false;
    $("launch").disabled = true; $("refresh").disabled = true; $("moreRuns").hidden = true;
    pendingInfo(""); renderRuns();
    if (resetMessage) message("Token je uklonjen iz memorije kartice. Već pokrenuti GitHub zadaci nastavljaju se u oblaku.");
  }
  function normPath(raw) {
    if (typeof raw !== "string" || raw.length > 500 || raw.includes("\\") || raw.startsWith("/") || /[\u0000-\u001f\u007f:]/.test(raw)) throw new Error("Nedozvoljena putanja: " + raw);
    const parts = raw.split("/");
    if (parts.some(p => !p || p === "." || p === ".." || p.startsWith(".") || p.length > 150)) throw new Error("Nedozvoljena putanja: " + raw);
    return parts.join("/");
  }
  function validateFiles(files, requireScript = true) {
    if (!files.length) throw new Error("Izaberi najmanje jedan fajl.");
    if (files.length > 200) throw new Error("Najviše 200 fajlova po zadatku; koristi ZIP.");
    let total = 0; const seen = new Set(); let scripts = 0;
    const result = files.map(file => {
      const path = normPath(file.webkitRelativePath || file.name);
      if (!FILE_EXT.test(path)) throw new Error("Nepodržana ekstenzija: " + path + ". Učitaj ZIP sa resursima.");
      if (/\.(py|zip)$/i.test(path)) scripts++;
      if (file.size <= 0 || file.size > 50 * MiB) throw new Error(path + ": fajl je prazan ili veći od 50 MiB.");
      if (seen.has(path.toLocaleLowerCase("en-US"))) throw new Error("Duplirana putanja: " + path);
      seen.add(path.toLocaleLowerCase("en-US")); total += file.size;
      if (total > 200 * MiB) throw new Error("Ukupno najviše 200 MiB po zadatku.");
      return {file, path};
    });
    if (requireScript && !scripts) throw new Error("Dodaj najmanje jednu PY skriptu ili ZIP arhivu.");
    return result;
  }
  function showFiles() {
    const list = $("fileList"); list.replaceChildren();
    for (const f of state.files.slice(0,12)) {
      const div=el("div","file-row"); div.append(el("span","",f.path),el("span","",size(f.file.size))); list.append(div);
    }
    if (state.files.length > 12) list.append(el("p","small","… i još " + (state.files.length-12) + " fajlova"));
    if (state.files.length) list.append(el("p","small",state.files.length + " fajlova • " + size(state.files.reduce((sum,v)=>sum+v.file.size,0))));
    $("clearFiles").hidden = !state.files.length;
  }
  function choose(list) {
    if (state.busy) return;
    try { state.files = validateFiles(Array.from(list), false); showFiles(); message("Fajlovi izabrani. Još nisu poslati na GitHub."); }
    catch(e) { state.files=[]; showFiles(); message(redact(e.message), "danger"); }
  }
  function catalogYear() { return (window.REALLIFE_CATALOG||{})[$("builtinYear").value] || []; }
  function catalogSelected() { return catalogYear().find(r=>String(r.lesson_number)===$("builtinLesson").value); }
  function showCatalog() {
    const options=$("builtinLesson");options.replaceChildren();
    const one=catalogYear();
    for(const rec of one) {
      const o=el("option","",String(rec.lesson_number).padStart(2,"0")+" · "+rec.lesson_title);
      o.value=String(rec.lesson_number);options.append(o);
    }
    const all=el("option","","Sve 75 lekcija (dugotrajan batch)");all.value="all";options.append(all);
    if(one.length) options.value=String(one[0].lesson_number);
    if(!one.length) options.disabled=true; else options.disabled=false;
    catalogPreview();
  }
  function catalogPreview() {
    const rec=catalogSelected(), box=$("builtinMeta");box.replaceChildren();
    $("builtinInfo").textContent=rec ? rec.tier+" • "+rec.unit+" • Year "+$("builtinYear").value : "Izabrano: svih 75 lekcija za godinu. Za prvi test izaberi samo jednu.";
    if(!rec) {box.append(el("p","small","Za prikaz pojedinačnog opisa izaberi jednu lekciju."));return;}
    for(const [key,label] of [["title","YouTube naslov"],["description","Engleski opis"],["caption","Social caption"],["hashtags","Hashtagovi"],["tags","YouTube tags"]]){
      const row=el("div","copy-field"),l=el("label","",label),ta=el("textarea");
      ta.readOnly=true;ta.rows=key==="description"?6:2;ta.value=rec[key]||"";l.append(ta);row.append(l,action("Kopiraj",()=>copyText(ta,row.lastElementChild),"secondary"));box.append(row);
    }
  }
  function modeChanged() {
    const mode=$("mode").value;
    $("uploadArea").hidden=mode!=="upload";
    $("existingArea").hidden=mode!=="existing";
    $("builtinArea").hidden=mode!=="builtin";
    $("manualLessonField").hidden=mode==="builtin";
    if(mode==="builtin"&&!$("builtinLesson").options.length)showCatalog();
  }
  async function base64(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let i=0; i<bytes.length; i+=32768) binary += String.fromCharCode(...bytes.subarray(i, i+32768));
    return btoa(binary);
  }
  function jobID() { return new Date().toISOString().replace(/[-:.TZ]/g,"").slice(0,14) + "-" + crypto.randomUUID().slice(0,8); }
  async function uploadJob(files, title) {
    const job = jobID(), source = "web-jobs/" + job, branch = "qn-web/" + job;
    const ref = await api(endpoint("/git/ref/heads/" + escPath(state.repo.default_branch)));
    const parent = ref.object.sha;
    const commit = await api(endpoint("/git/commits/" + encodeURIComponent(parent)));
    const tree = [];
    for (let i=0; i<files.length; i++) {
      const item = files[i];
      message("Upload " + (i+1) + "/" + files.length + ": " + item.path + ". Ne zatvaraj karticu dok GitHub ne prihvati pokretanje.");
      const blob = await api(endpoint("/git/blobs"), "POST", {content:await base64(item.file),encoding:"base64"});
      tree.push({path:"input/"+source+"/"+item.path,mode:"100644",type:"blob",sha:blob.sha});
      if (i+1 < files.length) await delay(850);
    }
    message("GitHub priprema izolovanu granu zadatka…");
    const newTree = await api(endpoint("/git/trees"),"POST",{base_tree:commit.tree.sha,tree});
    const newCommit= await api(endpoint("/git/commits"),"POST",{message:"QuestNest job: "+title,tree:newTree.sha,parents:[parent]});
    const refName = "refs/heads/"+branch;
    // Ref creation is the only branch write; no shared branch is overwritten.
    state.pending={branch,source,sha:newCommit.sha,confirmed:false};
    await api(endpoint("/git/refs"),"POST",{ref:refName,sha:newCommit.sha});
    state.pending.confirmed=true;
    return {branch,source,sha:newCommit.sha,confirmed:true};
  }
  function socialOptions() {
    const platforms=Array.from(document.querySelectorAll('input[name="socialNetwork"]:checked'),x=>x.value);
    if(!platforms.length)return "";
    if(!$("socialConfirm").checked)throw new Error("Potvrdi objavljivanje na izabranim društvenim mrežama.");
    const audience=$("socialAudience").value,privacy=$("socialPrivacy").value,limit=Number($("socialLimit").value),start=Number($("socialStart").value);
    if(platforms.includes("youtube")&&!audience)throw new Error("Izaberi YouTube publiku: Made for kids ili Not made for kids.");
    if(!Number.isInteger(limit)||limit<1||limit>10||!Number.isInteger(start)||start<1||start>10000)throw new Error("Broj videa mora biti 1–10, početni video 1–10000.");
    const title=$("socialTitle").value.trim(),description=$("socialDescription").value.trim();
    if((title||description)&&limit!==1)throw new Error("Ručni naslov/opis dozvoljen je samo za jedan MP4.");
    return JSON.stringify({confirm:true,platforms,privacy,audience,limit,start,title,description,route_series:$("socialRoute").checked});
  }
  function profile(title, source) {
    const scene = $("mode").value==="builtin"?"":$("scene").value.trim();
    if (scene && !/^[\p{L}_][\p{L}\p{N}_]*$/u.test(scene)) throw new Error("Scene mora biti Python naziv klase.");
    const lesson=$("mode").value==="builtin"?($("builtinLesson").value==="all"?"":$("builtinLesson").value):$("lesson").value.trim();
    if(lesson && (!/^\d+$/.test(lesson) || Number(lesson)<1 || Number(lesson)>999)) throw new Error("Broj lekcije mora biti 1–999.");
    const destination=$("destination").value;
    const narration=destination==="descriptions" ? "original" : $("narration").value;
    if(destination==="descriptions") title+=" • OPISI";
    if(narration==="quick") title+=" • SILENT QUICK";
    else if(narration==="silent") title+=" • SILENT";
    const social_options=socialOptions();
    if(social_options&&(destination==="descriptions"||narration==="quick"))throw new Error("Društvene mreže zahtevaju pun MP4, ne opise ili kratku probu.");
    return {title,source,lesson,narration,destination,social_options,resolution:$("resolution").value,fps:$("fps").value,shards:destination==="descriptions"?"1":$("shards").value,workers:destination==="descriptions"?"1":$("workers").value,scene,force:String($("force").checked)};
  }
  async function launch(ev) {
    ev.preventDefault(); if (state.busy || !state.workflow) return;
    if (!state.repo.private && !$("publicOK").checked) return message("Repozitorijum je javan. Potvrdi upozorenje ili koristi privatni repository.", "danger");
    let prepared, title, inputs;
    try {
      const upload = $("mode").value === "upload";
      if (upload) {
        prepared = validateFiles(state.files.map(x=>x.file));
        title = $("title").value.trim() || (prepared.length===1 ? prepared[0].file.name : prepared.length + " fajlova");
        inputs = profile(title,"");
      } else if($("mode").value==="builtin") {
        if(state.slug.toLowerCase()!=="marijelad/questnest-manim-renderer")throw new Error("Ugrađeni katalog je postavljen u marijelad/QuestNest-Manim-Renderer.");
        const y=Number($("builtinYear").value),rec=catalogSelected();
        if(!Number.isInteger(y)||y<6||y>12||!catalogYear().length||(!rec&&$("builtinLesson").value!=="all"))throw new Error("Odaberi godinu i lekciju iz kataloga.");
        if(!rec&&!window.confirm("Izabrala si svih 75 lekcija iz Year "+y+". Renderovanje može trajati dugo. Nastaviti?"))return;
        const source="real-life-courses/Year_"+String(y).padStart(2,"0")+".zip";
        title=$("title").value.trim() || (rec?"Year "+y+" · "+String(rec.lesson_number).padStart(2,"0")+" · "+rec.lesson_title:"Year "+y+" · svih 75 lekcija");
        inputs=profile(title,source);
      } else {
        const raw=$("source").value.trim();
        if(!raw)throw new Error("Unesi konkretnu putanju u input/. Za sve ugrađene lekcije izaberi katalog.");
        const source=normPath(raw);
        title=$("title").value.trim() || source;
        inputs=profile(title,source);
      }
      const question=inputs.destination==="descriptions" ? "Generiši engleske opise iz " + title + " bez renderovanja?" : "Pokreni " + title + " sa " + inputs.shards + " runner(a) i " + inputs.workers + " procesa po runneru? "+(state.repo.private ? "Privatni repo troši uključenu Actions kvotu. " : "Standardni GitHub runner u javnom repozitorijumu je besplatan, ali ulazi, rezultati i logovi su javni. " )+"" + (inputs.narration==="original" ? "Originalna skripta može koristiti internet TTS." : "Izabrano: " + inputs.narration + ".");
      const delivery=["drive","both"].includes(inputs.destination) ? " Potvrđuješ i direktno slanje validnih MP4 na Google Drive nalog podešen na serveru." : "";
      const social=inputs.social_options ? " Objavljivanje: "+JSON.parse(inputs.social_options).platforms.join(", ")+". Neke objave mogu biti javne. Ako je rutiranje uključeno, kreiraće se nedostajuće playliste/boardovi." : "";
      if (!window.confirm(question+delivery+social+(inputs.resolution==="dual"?" Dva formata će biti zasebno renderovana.":""))) return;
    } catch(e) { return message(redact(e.message),"danger"); }
    setBusy(true);
    let branch = state.repo.default_branch, submitted = false;
    state.pending=null; pendingInfo("");
    try {
      if (prepared) {
        const job = await uploadJob(prepared,title); branch=job.branch; inputs.source=job.source;
        state.pending=job; pendingInfo("Ulaz je sačuvan u grani " + branch + ". GitHub sada prima zahtev za render.");
      }
      message("Šaljem zahtev za renderovanje GitHub Actions-u…");
      const dual=inputs.resolution==="dual"&&inputs.destination!=="descriptions";
      const formats=dual?[["1920,1080"," Landscape",["youtube","facebook"]],["1080,1920"," Mobile",["instagram","pinterest"]]]:[[inputs.resolution==="dual"?"1920,1080":inputs.resolution,"",null]];
      const accepted=[];
      for(const [res,suffix,platforms] of formats){
        const job={...inputs,resolution:res,title:inputs.title+suffix};
        if(platforms&&job.social_options){const opt=JSON.parse(job.social_options);opt.platforms=opt.platforms.filter(x=>platforms.includes(x));job.social_options=opt.platforms.length?JSON.stringify(opt):"";}
        submitted=true;
        try {
          const response=await api(endpoint(workflowPath()+"/dispatches"),"POST",{ref:branch,inputs:job});
          accepted.push({format:res,id:response?.workflow_run_id||response?.id||null});
        }catch(e){
          if(accepted.length) {state.pending={branch,source:inputs.source,confirmed:true,accepted};throw new Error("Prvi format je prihvaćen; nemoj ga ponovo pokretati. Drugi format nije potvrđen: "+redact(e.message)+". Proveri Actions pre ponavljanja.");}throw e;
        }
      }
      state.pending=null;
      pendingInfo("GitHub je prihvatio "+accepted.length+" zahtev(a): "+accepted.map(x=>x.format+(x.id?" • run #"+x.id:"")).join("; ")+". Možeš zatvoriti karticu i isključiti računar.");
      message("Zadatak je poslat u GitHub oblak.", "success");
      state.files=[]; showFiles(); $("files").value=""; $("folder").value=""; $("socialConfirm").checked=false;
      await delay(1200);
      await refresh(true, true);
    } catch(e) {
      message(redact(e.message),"danger");
      const guidance = state.pending?.accepted?.length ? "Prvi format je prihvaćen. Proveri Actions, pa ručno pokreni samo nedostajući format iz grane "+state.pending.branch+" (source "+state.pending.source+")." : state.pending ? (state.pending.confirmed ? "Ulaz je sačuvan." : "Ulazna grana je možda sačuvana; proveri GitHub → Branches.") + " U GitHub Actions → QuestNest Render → Run workflow odaberi granu " + state.pending.branch + " i source " + state.pending.source + ". Prvo proveri da li je run već pokrenut." : (submitted ? "Zahtev je možda prihvaćen. Proveri Actions pre novog pokretanja." : "Nije potvrđeno da je render pokrenut. Proveri Actions i pokušaj ponovo.");
      pendingInfo(guidance);
    } finally { setBusy(false); }
  }
  function statusInfo(run) {
    if (active(run)) return [{queued:"U redu",in_progress:"U obradi",waiting:"Čeka",requested:"Zatraženo",pending:"Na čekanju"}[run.status] || run.status, "active"];
    return [{success:"Uspešno",failure:"Neuspešno",cancelled:"Otkazano",timed_out:"Timeout",skipped:"Preskočeno",action_required:"Potrebna akcija",neutral:"Neutralno"}[run.conclusion] || run.conclusion || "Završeno",run.conclusion==="success" ? "ok" : "bad"];
  }
  function renderRuns() {
    const container=$("runs"); container.replaceChildren();
    const total = state.workflow ? String(state.runs.length) : "—";
    $("countTotal").textContent=total;
    $("countActive").textContent=state.workflow ? String(state.runs.filter(active).length) : "—";
    $("countOK").textContent=state.workflow ? String(state.runs.filter(r=>r.conclusion==="success").length) : "—";
    $("countBad").textContent=state.workflow ? String(state.runs.filter(r=>!active(r) && r.conclusion!=="success").length) : "—";
    if (!state.runs.length) { container.append(el("p","empty",state.workflow ? "Nema render zadataka. Pokreni prvi test." : "Poveži GitHub da vidiš istoriju renderovanja.")); return; }
    for (const run of state.runs) {
      const item=el("article","run");
      const main=el("div");
      main.append(el("strong","",run.display_title || run.name || "Render"),el("small","","#"+run.run_number+" • "+(run.head_branch || "")+" • "+new Date(run.created_at).toLocaleString("sr-Latn-RS")));
      const [label,cls]=statusInfo(run);
      const stat=el("div"); stat.append(el("span","status "+cls,label),el("small","","Pokušaj "+(run.run_attempt || 1)));
      const buttons=el("div","run-actions");
      buttons.append(link("GitHub ↗",runURL(run),"secondary"),action("Rezultati",()=>loadArtifacts(run,item)),action("Opisi / Drive",()=>loadSocial(run,item)));
      if(!active(run)) buttons.append(action("Pošalji MP4 na Drive",()=>sendExisting(run),"secondary"),action("Objavi na mrežama",()=>sendSocial(run),"secondary"));
      if(active(run)) buttons.append(action("Zaustavi",()=>runControl(run,"cancel","Zaustavi ovaj zadatak?"),"ghost"));
      else if(run.conclusion!=="success") buttons.append(action("Ponovi neuspele",()=>runControl(run,"rerun-failed-jobs","Ponovi neuspele GitHub poslove?")));
      else buttons.append(action("Ponovi",()=>runControl(run,"rerun","Ponovi ceo GitHub zadatak?"),"ghost"));
      item.append(main,stat,buttons);container.append(item);
      if(state.artifactCache.has(run.id)) showArtifacts(run,item,state.artifactCache.get(run.id));
      if(state.socialCache.has(socialKey(run))) showSocial(run,item,state.socialCache.get(socialKey(run)));
    }
  }
  async function refresh(reset=true,quiet=false) {
    if(!state.workflow || state.refreshing) return;
    state.refreshing=true;
    const wf=state.workflow.id, slug=state.slug, page=reset ? 1 : state.page+1;
    try {
      const result=await api(endpoint(workflowPath()+"/runs?per_page=30&page="+page+"&event=workflow_dispatch"));
      if(state.slug!==slug || state.workflow?.id!==wf) return;
      const runs=result.workflow_runs || [];
      if(reset) {
        // Keep loaded older rows; replace updates with most recent page.
        const ids=new Set(runs.map(r=>r.id)); state.runs=[...runs,...state.runs.filter(r=>!ids.has(r.id)&&state.page>1)];
      } else { const ids=new Set(state.runs.map(r=>r.id)); state.runs.push(...runs.filter(r=>!ids.has(r.id))); state.page=page; }
      $("moreRuns").hidden=(state.runs.length>=result.total_count || runs.length<30);
      $("lastRefresh").textContent="Poslednje osvežavanje: "+new Date().toLocaleTimeString("sr-Latn-RS");
      renderRuns();
    } catch(e) { if(!quiet) message(redact(e.message),"danger"); }
    finally { state.refreshing=false; }
  }
  function showArtifacts(run,item,artifacts) {
    item.querySelector(".artifact-box")?.remove();
    const box=el("div","artifact-box"); box.append(el("p","eyebrow","GITHUB ARTIFACTS"));
    if(!artifacts.length) box.append(el("p","small","Nema dostupnih artefakata. Ako je posao još aktivan, proveri ponovo kasnije."));
    for(const a of artifacts) {
      const line=el("div","artifact-line"); line.append(el("span","",a.name+" • "+size(a.size_in_bytes || 0)+(a.expired ? " • istekao" : "")));
      if(!a.expired) line.append(link("Preuzmi ZIP ↗",runURL(run)+"/artifacts/"+encodeURIComponent(String(a.id)),"secondary"));
      box.append(line);
    }
    box.append(link("Ako preuzimanje ne počne, otvori run na GitHub-u ↗",runURL(run)));
    item.append(box);
  }
  async function loadArtifacts(run,item) {
    if(!state.workflow) return;
    try {
      const result=await api(endpoint("/actions/runs/"+encodeURIComponent(String(run.id))+"/artifacts?per_page=100"));
      state.artifactCache.set(run.id,result.artifacts || []);
      if(item.isConnected) showArtifacts(run,item,result.artifacts || []); else renderRuns();
    } catch(e) { message(redact(e.message),"danger"); }
  }
  function socialKey(run) { return String(run.id)+"-"+String(run.run_attempt||1); }
  async function repoJSON(run, filename) {
    const ref="qn-results/"+socialKey(run);
    const path="/contents/qn_result/"+filename+"?ref="+encodeURIComponent(ref);
    const result=await api(endpoint(path));
    if (!result || typeof result.content!=="string") throw new Error("Nema čitljivog JSON rezultata.");
    const bytes=Uint8Array.from(atob(result.content.replace(/\s/g,"")),c=>c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  async function copyText(textarea,button) {
    try { await navigator.clipboard.writeText(textarea.value); button.textContent="Kopirano ✓"; }
    catch { textarea.focus();textarea.select();button.textContent="Označeno — Ctrl+C"; }
  }
  function showSocial(run,item,data) {
    item.querySelector(".social-box")?.remove();
    const box=el("div","artifact-box social-box");
    box.append(el("p","eyebrow","OPISI LEKCIJA / GOOGLE DRIVE"));
    const d=data.summary.drive||{};
    if (d.status&&d.status!=="not_requested") {
      const info=el("div","notice "+(d.status==="success"?"success":"warn"),"Google Drive: "+d.status+" • "+(d.uploaded||0)+" MP4 potvrđeno");
      box.append(info);
      if (typeof d.folder_id==="string"&&/^[A-Za-z0-9_-]{1,200}$/.test(d.folder_id)) box.append(link("Otvori Google Drive folder ↗","https://drive.google.com/drive/folders/"+encodeURIComponent(d.folder_id),"secondary"));
      if (!state.repo.private && ["success","partial"].includes(d.status)) box.append(link("Otvori My Drive ↗","https://drive.google.com/drive/my-drive","secondary"),el("p","small","Potraži QuestNest folder ili Real-Life Mathematics / godinu / format sa brojem run "+run.id+". ID privatnog Drive foldera nije objavljen."));
      if(Array.isArray(d.errors)&&d.errors.length) box.append(el("p","small",d.errors.join(" | ")));
    }
    box.append(el("p","small","Engleski opisi izvedeni iz izvornog Manim koda. Proveri pre objavljivanja. Tiha proba nije puna lekcija."));
    if(!data.items.length){box.append(el("p","empty","Nema opisa u ovom rezultatu."));item.append(box);return;}
    const controls=el("div","social-controls");
    const select=el("select");select.setAttribute("aria-label","Izbor lekcije za kopiranje");
    data.items.forEach((r,i)=>{const option=el("option","",r.title||r.source||"Lesson "+(i+1));option.value=String(i);select.append(option);});
    select.value=String(Math.min(data.selected||0,data.items.length-1));
    controls.append(select);
    if(data.summary.pages>1){
      const prev=action("←",()=>loadSocial(run,item,Math.max(1,data.page-1)));prev.disabled=data.page===1;
      const next=action("→",()=>loadSocial(run,item,Math.min(data.summary.pages,data.page+1)));next.disabled=data.page>=data.summary.pages;
      controls.append(prev,el("span","small",data.page+"/"+data.summary.pages),next);
    }
    box.append(controls);
    const details=el("div","social-detail");
    function redraw() {
      details.replaceChildren();
      const rec=data.items[Number(select.value)];data.selected=Number(select.value);
      if (!rec) return;
      details.append(el("strong","",rec.title||"Lesson"),el("p","small","Status: "+rec.status+(rec.preview?" • TIHA PROBA (nije za objavu)":"")+(rec.needs_review?" • Pregledaj generisani opis":"")));
      for (const [key,label] of [["title","YouTube naslov"],["description","YouTube opis"],["caption","Social caption"],["hashtags","Hashtagovi"],["tags","YouTube tagovi"]]) {
        const row=el("div","copy-field");const l=el("label","",label);const t=el("textarea");t.readOnly=true;t.rows=key==="description"?7:2;t.value=String(rec[key]||"");l.append(t);
        const b=action("Kopiraj",()=>copyText(t,b),"secondary");row.append(l,b);details.append(row);
      }
    }
    select.addEventListener("change",redraw);redraw();box.append(details);item.append(box);
  }
  async function loadSocial(run,item,page=1) {
    if(!state.workflow) return;
    try{
      const summary=await repoJSON(run,"summary.json");
      const pages=Number(summary.pages)||0;
      page=Math.max(1,Math.min(page,pages||1));
      const items=pages?await repoJSON(run,"page-"+page+".json"):[];
      if(!Array.isArray(items))throw new Error("Neispravan format opisa.");
      const data={summary,items,page,selected:0};
      state.socialCache.set(socialKey(run),data);
      if(item.isConnected)showSocial(run,item,data);else renderRuns();
    }catch(e){message(e.status===404?"Opisi još nisu objavljeni u panelu. Kada se run završi, pokušaj ponovo ili preuzmi social_metadata.html iz Reports/MP4 artefakta.":redact(e.message),"warn");}
  }
  async function sendExisting(run) {
    if(state.busy||!state.repo||active(run))return;
    if(!window.confirm("Pošalji već renderovane MP4 fajlove iz ovog zadatka na podešeni Google Drive? Nema ponovnog renderovanja. Artefakti moraju još biti dostupni."))return;
    setBusy(true);
    try{
      const r=await api(endpoint("/actions/workflows/drive_existing.yml/dispatches"),"POST",{ref:state.repo.default_branch,inputs:{source_run_id:String(run.id)}});
      pendingInfo("GitHub je prihvatio poseban zahtev za direktan Drive upload. Sačekaj završetak delivery job-a.");
      if(r?.workflow_run_id) {
        $("pending").append(document.createTextNode(" "),link("Otvori delivery job ↗",repoURL()+"/actions/runs/"+encodeURIComponent(String(r.workflow_run_id))));
      } else $("pending").append(document.createTextNode(" "),link("Otvori GitHub Actions ↗",repoURL()+"/actions"));
      message("Direktan Drive transfer je pokrenut; nijedna lekcija se ne renderuje ponovo.","success");
    }catch(e){message(redact(e.message)+" Proveri da je drive_existing.yml postavljen na main i da završeni artefakt nije istekao.","danger");}
    finally{setBusy(false);}
  }
  async function sendSocial(run) {
    if(state.busy||!state.repo||active(run))return;
    let config;
    try {
      config=socialOptions();
      if(!config)throw new Error("Otvori opciju društvenih mreža iznad i izaberi naloge.");
    } catch(e) {$("socialPanel").open=true;$("socialPanel").scrollIntoView({block:"center"});return message(redact(e.message),"warn");}
    const o=JSON.parse(config);
    if(!window.confirm("Objavi iz postojeće arhive run "+run.id+" na: "+o.platforms.join(", ")+". Počinje od videa "+o.start+", najviše "+o.limit+" po mreži; nema ponovnog renderovanja. Potvrđuješ i eventualnu javnu objavu?"))return;
    setBusy(true);
    try {
      const r=await api(endpoint("/actions/workflows/social_existing.yml/dispatches"),"POST",{ref:state.repo.default_branch,inputs:{source_run_id:String(run.id),social_options:config}});
      pendingInfo("GitHub je prihvatio zahtev za objavljivanje. Prati Social job i izveštaj; nema ponovnog rendera.");
      $("pending").append(document.createTextNode(" "),link("Otvori Social job ↗",r?.workflow_run_id?repoURL()+"/actions/runs/"+encodeURIComponent(String(r.workflow_run_id)):repoURL()+"/actions"));
      message("Zahtev za objavljivanje je pokrenut, ne i potvrđen rezultat.","success");
      $("socialConfirm").checked=false;
    }catch(e){message(redact(e.message)+" Proveri Actions pre ponovnog zahteva.","danger");}
    finally{setBusy(false);}
  }
  async function runControl(run,op,question) {
    if(state.busy || !state.workflow || !window.confirm(question)) return;
    setBusy(true);
    try {
      await api(endpoint("/actions/runs/"+encodeURIComponent(String(run.id))+"/"+op),"POST");
      state.artifactCache.delete(run.id); state.socialCache.delete(socialKey(run)); message("GitHub je prihvatio zahtev. Status će se ažurirati.","success");
      await delay(1000); await refresh(true);
    } catch(e) { message(redact(e.message),"danger"); }
    finally { setBusy(false); }
  }
  $("connectForm").addEventListener("submit",connect); $("disconnect").addEventListener("click",()=>disconnect());
  $("renderForm").addEventListener("submit",launch); $("mode").addEventListener("change",modeChanged);
  $("builtinYear").addEventListener("change",showCatalog); $("builtinLesson").addEventListener("change",catalogPreview);
  $("chooseFiles").addEventListener("click",()=> $("files").click()); $("chooseFolder").addEventListener("click",()=> $("folder").click());
  $("files").addEventListener("change",e=>choose(e.target.files)); $("folder").addEventListener("change",e=>choose(e.target.files));
  $("clearFiles").addEventListener("click",()=> { state.files=[]; $("files").value=""; $("folder").value=""; showFiles(); });
  $("drop").addEventListener("dragover",e=> {e.preventDefault();$("drop").classList.add("drag");});
  $("drop").addEventListener("dragleave",()=> $("drop").classList.remove("drag"));
  $("drop").addEventListener("drop",e=> {e.preventDefault();$("drop").classList.remove("drag");choose(e.dataTransfer.files);});
  $("drop").addEventListener("keydown",e=>{if(e.target===$("drop")&&(e.key==="Enter"||e.key===" ")){e.preventDefault();$("files").click();}});
  $("refresh").addEventListener("click",()=>refresh(true)); $("moreRuns").addEventListener("click",()=>refresh(false));
  modeChanged();
})();
