/**
 * Day 12: optional acoustic compatibility pilot for MusicLink MCCA-RCC.
 *
 * Reference and candidate metadata come from browser DSP, not a trained model.
 * No valid pair => NO change to MCCA. The combined acoustic influence is
 * strictly capped at 12% and fades with the weakest signal confidence.
 * Vocal pitch is a range comparison, never a score of singing ability.
 */
export const AUDIO_BLEND=.12;
const clamp=x=>Math.max(0,Math.min(1,x));
const round=x=>Math.round(x*100)/100;
const pcs=["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"];
const MUSIC_VERSION="musiclink-browser-dsp-v1",VOCAL_VERSION="musiclink-vocal-dsp-v1";
const finite=x=>typeof x==="number"&&Number.isFinite(x);
const trusted=(a,version)=>a&&a.version===version&&a.source==="browser-estimate"&&finite(a.confidence)&&a.confidence>=.2&&a.confidence<=1;
const between=(v,a,b)=>finite(v)&&v>=a&&v<=b;
export function audioCompatibility(reference,candidate){
 if(!trusted(reference,MUSIC_VERSION)||!trusted(candidate,MUSIC_VERSION))return null;
 const factors={};
 const r=reference,c=candidate;
 if(between(r.energy,0,1)&&between(c.energy,0,1))
  factors.energy=round(100*clamp(1-Math.abs(r.energy-c.energy)));
 if(between(r.bpm,50,210)&&between(c.bpm,50,210)){
  const dist=Math.min(...[.5,1,2].map(m=>Math.abs(12*Math.log2(r.bpm/(c.bpm*m)))));
  factors.tempo=round(100*clamp(1-dist/8));
 }
 if(pcs.includes(r.key)&&pcs.includes(c.key)&&["major","minor"].includes(r.mode)&&["major","minor"].includes(c.mode)){
  const a=pcs.indexOf(r.key),b=pcs.indexOf(c.key);
  const same=a===b&&r.mode===c.mode;
  const relative=(r.mode==="major"&&c.mode==="minor"&&(a+9)%12===b)
   ||(r.mode==="minor"&&c.mode==="major"&&(a+3)%12===b);
  const fifth=Math.min((a-b+12)%12,(b-a+12)%12)===5;
  factors.harmony=same?100:relative?95:fifth?80:40;
 }
 const entries=Object.entries(factors);
 if(!entries.length)return null;
 const weights={tempo:.4,harmony:.35,energy:.25};
 const total=entries.reduce((s,[name])=>s+weights[name],0);
 const score=round(entries.reduce((s,[name,v])=>s+weights[name]*v,0)/total);
 const confidence=round(clamp(Math.min(r.confidence,c.confidence)));
 return {score,factors,confidence,type:"music",
  explanation:"Estimated tempo, harmonic relation and energy from music clips. Similarity does not measure musical ability."};
}
export function vocalCompatibility(reference,candidate){
 if(!trusted(reference,VOCAL_VERSION)||!trusted(candidate,VOCAL_VERSION))return null;
 const r=reference,c=candidate;
 if(!between(r.lowHz,75,900)||!between(r.highHz,75,900)||!between(r.medianHz,75,900)
  ||!between(c.lowHz,75,900)||!between(c.highHz,75,900)||!between(c.medianHz,75,900)
  ||r.lowHz>r.highHz||c.lowHz>c.highHz||!between(r.voicedFraction,0,1)||!between(c.voicedFraction,0,1))
  return null;
 // Uncertain or sparse voiced excerpts are not used to rank.
 if(r.voicedFraction<.25||c.voicedFraction<.25)return null;
 const midi=hz=>69+12*Math.log2(hz/440);
 const a1=midi(r.lowHz),a2=midi(r.highHz),b1=midi(c.lowHz),b2=midi(c.highHz);
 const overlap=Math.max(0,Math.min(a2,b2)-Math.max(a1,b1));
 const union=Math.max(a2,b2)-Math.min(a1,b1);
 const range=union<.001?100:round(100*overlap/union);
 const distance=Math.abs(midi(r.medianHz)-midi(c.medianHz));
 const center=round(100*clamp(1-distance/12));
 const score=round(.6*range+.4*center);
 const confidence=round(clamp(Math.min(r.confidence,c.confidence)*Math.min(r.voicedFraction,c.voicedFraction)));
 return {score,factors:{vocalRange:range,pitchCenter:center},confidence,type:"vocal",
  explanation:"Estimated overlap between two vocal excerpts. This measures range similarity, not skill, vocal identity or suitability for every melody."};
}
export function combineAcoustic(music,vocal){
 if(!music&&!vocal)return null;
 if(!music)return {...vocal,sources:["vocal"]};
 if(!vocal)return {...music,sources:["music"]};
 // Two independently measured types, weighted by reliability.
 const total=music.confidence+vocal.confidence;
 const score=round((music.score*music.confidence+vocal.score*vocal.confidence)/total);
 // Keep influence conservative when only a fraction of an excerpt is voiced.
 const confidence=round(clamp((music.confidence+vocal.confidence)/2));
 return {score,confidence,type:"combined",sources:["music","vocal"],
  factors:{...music.factors,...vocal.factors},
  explanation:"Combined estimated music and vocal similarity. Both are uncertain signals and never measures of musical ability."};
}
export function audioAdjustedScore(base,compatibility){
 if(!compatibility)return base;
 const strength=AUDIO_BLEND*clamp(compatibility.confidence);
 return round(Math.max(0,Math.min(100,(1-strength)*base+strength*compatibility.score)));
}

// MusicLink MCCA v2. Deterministic, transparent research prototype.
// This is a weighted matching heuristic, not a trained or validated AI model.
export const WEIGHTS=Object.freeze({genre:.20,skills:.25,creative:.25,portfolio:.20,availability:.10});
const roundScore=n=>Math.round(Math.max(0,Math.min(100,n))*100)/100;
const norm=xs=>new Set((Array.isArray(xs)?xs:[]).filter(x=>typeof x==="string").map(x=>x.trim().toLowerCase()).filter(Boolean));
const overlap=(wanted,offered,neutral=50)=>{
 const requirements=norm(wanted);
 if(!requirements.size)return neutral;
 const provided=norm(offered);
 return roundScore(100*[...requirements].filter(x=>provided.has(x)).length/requirements.size);
};
const requirementsCount=p=>["genres","requiredSkills","requiredRoles","creativeTags"].filter(k=>norm(p[k]).size).length;
const roleAliases={
 "producer":["producer","music producer","beat maker","beatmaker"],
 "vocalist":["vocalist","singer","rapper","artist","recording artist"],
 "singer":["singer","vocalist","artist","recording artist"],
 "rapper":["rapper","vocalist","artist","recording artist"],
 "mixing engineer":["mixing engineer","audio engineer","mix engineer"],
 "mastering engineer":["mastering engineer","audio engineer","mastering"],
 "songwriter":["songwriter","lyricist","writer"],
 "lyricist":["lyricist","songwriter","writer"]
};
function roleMatch(roles,profession){
 const wanted=norm(roles);
 if(!wanted.size)return 50;
 const actual=String(profession||"").trim().toLowerCase();
 return [...wanted].some(role=>role===actual||roleAliases[role]?.includes(actual))?100:0;
}
function forward(p,u){
 const port=Array.isArray(u.portfolio)?u.portfolio:[];
 const role=roleMatch(p.requiredRoles,u.profession);
 const skill=overlap(p.requiredSkills,u.skills);
 const hasSkill=norm(p.requiredSkills).size>0,hasRole=norm(p.requiredRoles).size>0;
 const blended=hasSkill&&hasRole?roundScore(.8*skill+.2*role):hasSkill?skill:hasRole?role:50;
 const genre=overlap(p.genres,u.genres),creative=overlap(p.creativeTags,u.creativeTags);
 const portfolioGenres=port.flatMap(x=>x.genres||[]),portfolioTags=port.flatMap(x=>x.tags||[]);
 const relevantPortfolio=port.length?roundScore((overlap(p.genres,portfolioGenres)+overlap(p.creativeTags,portfolioTags))/2):0;
 const factors={genre,skills:blended,creative,portfolio:relevantPortfolio,availability:u.available===true?100:0};
 const value=roundScore(Object.entries(WEIGHTS).reduce((sum,[name,w])=>sum+w*factors[name],0));
 return {value,factors,roleMatch:role};
}
function reverse(p,u){
 const factors={
  role:overlap(u.preferredRoles,p.requiredRoles,100),
  genre:overlap(u.preferredGenres,p.genres,100),
  creative:overlap(u.preferredTags,p.creativeTags,100),
  availability:u.available===true?100:0
 };
 return {value:roundScore(.30*factors.role+.30*factors.genre+.30*factors.creative+.10*factors.availability),factors};
}
function reasons(factors,reciprocal,role){
 const nice={genre:"genre",skills:"skills and role",creative:"creative direction",portfolio:"portfolio evidence",availability:"availability"};
 const strengths=Object.entries(factors).filter(([k,v])=>v>=70&&k!=="availability").sort((a,b)=>b[1]-a[1]).slice(0,2).map(([k])=>nice[k]);
 const gaps=Object.entries(factors).filter(([k,v])=>v<40&&k!=="portfolio").slice(0,2).map(([k])=>nice[k]);
 const parts=[];
 parts.push(strengths.length?"Strong on "+strengths.join(" and ")+".":"Limited direct evidence of fit.");
 if(gaps.length)parts.push("Check "+gaps.join(" and ")+".");
 if(factors.portfolio===0)parts.push("No relevant portfolio evidence.");
 if(factors.availability===0)parts.push("Currently unavailable.");
 if(reciprocal<60)parts.push("Creator preferences may not align.");
 if(role===0)parts.push("Requested role is not an exact match.");
 return parts.join(" ");
}
export function rank(project,candidates,audioContext=null){
 const ranked=(Array.isArray(candidates)?candidates:[]).map(u=>{
  const f=forward(project,u),r=reverse(project,u);
  const baseScore=roundScore(Math.sqrt(f.value*r.value));
  const id=String(u._id||u.id);
  const music=audioContext?audioCompatibility(audioContext.reference,audioContext.byCreator?.[id]):null;
  const vocal=audioContext?.vocalReference?vocalCompatibility(audioContext.vocalReference,audioContext.vocalByCreator?.[id]):null;
  const audio=combineAcoustic(music,vocal);
  const score=audioAdjustedScore(baseScore,audio);
  const genreOnly=overlap(project.genres,u.genres);
  const profileSimilarity=roundScore((genreOnly+overlap(project.requiredSkills,u.skills))/2);
  const evidence={
   specifiedRequirements:requirementsCount(project),
   totalRequirementDimensions:4,
   hasPortfolio:!!u.portfolio?.length,
   available:u.available===true
  };
  return {
   id:String(u._id||u.id),score,baseScore,audio,forward:f.value,reverse:r.value,
   factors:f.factors,reverseFactors:r.factors,roleMatch:f.roleMatch,
   explanation:reasons(f.factors,r.value,f.roleMatch),
   evidence,baseline:{genreOnly,profileSimilarity}
  };
 }).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
 return {method:(audioContext?.reference||audioContext?.vocalReference)?"MCCA-RCC v2 + acoustic pilot":"MCCA-RCC v2",weights:WEIGHTS,audioWeight:(audioContext?.reference||audioContext?.vocalReference)?AUDIO_BLEND:0,ranked};
}
export function evaluateRanking(ranked){
 if(!ranked.length)return {candidateCount:0,meanScore:0,meanGenreBaseline:0,meanProfileBaseline:0,topMatches:0};
 const avg=k=>roundScore(ranked.reduce((sum,x)=>sum+k(x),0)/ranked.length);
 return {candidateCount:ranked.length,meanScore:avg(x=>x.score),meanGenreBaseline:avg(x=>x.baseline.genreOnly),meanProfileBaseline:avg(x=>x.baseline.profileSimilarity),topMatches:ranked.filter(x=>x.score>=70).length};
}

/* All data is fictional, local to this tab, and never sent to the real API. */
export function createDemo(){
 const uid=()=>globalThis.crypto?.randomUUID?.()||String(Date.now())+"-"+Math.random().toString(36).slice(2);
 const profile=(id,displayName,profession,genres,skills,creativeTags,preferredRoles,preferredGenres,preferredTags)=>({id,displayName,profession,genres,skills,creativeTags,preferredRoles,preferredGenres,preferredTags,available:true,avatarUrl:"",bio:"Fictional creator profile for the academic demonstration.",portfolio:[],verified:false,role:"creator"});
 const me=profile("demo-owner","Studio Guest","Rapper",["Hip Hop","Trap"],["Songwriting","Vocals"],["Melodic","Dark"],["Producer"],["Hip Hop","Trap"],["Melodic"]);
 const creators=[profile("demo-producer","Atlas North","Music Producer",["Hip Hop","Trap"],["Beat making","Production"],["Melodic","Dark"],["Producer"],["Hip Hop","Trap"],["Melodic","Dark"]),profile("demo-engineer","Mira Echo","Mixing Engineer",["Hip Hop","R&B"],["Mixing","Mastering"],["Warm","Melodic"],["Mixing Engineer"],["Hip Hop"],["Melodic"]),profile("demo-vocalist","Luna Vale","Singer",["R&B","Pop"],["Vocals","Songwriting"],["Bright","Melodic"],["Singer"],["R&B"],["Bright"])];
 me.bio="Demo songwriter and rapper exploring melodic hip hop collaborations.";
 creators[0].bio="Fictional beatmaker specializing in melodic trap production, drum programming and atmospheric arrangements.";
 creators[1].bio="Fictional mixing engineer focused on warm vocals, detailed mixes and mastering for independent releases.";
 creators[2].bio="Fictional vocalist and songwriter exploring R&B hooks, pop melodies and layered harmonies.";
 const project=(id,owner,title,description,requiredRoles,requiredSkills,genres,creativeTags)=>({_id:id,owner:{_id:owner.id,displayName:owner.displayName},title,description,requiredRoles,requiredSkills,genres,creativeTags,targetDate:null,status:"open",shortlist:[]});
 const projects=[project("demo-project",me,"Midnight Sessions","Sample project: find a producer for a melodic hip hop track.",["Producer"],["Beat making"],["Hip Hop","Trap"],["Melodic","Dark"]),project("demo-other",creators[2],"After Hours","Sample project: write a chorus for an R&B single.",["Songwriter"],["Songwriting"],["R&B"],["Melodic"])];
 const applications=[],invitations=[{_id:"demo-invite",project:projects[1],sender:creators[2],status:"pending"}],sent=[],audio=[];
 const copy=x=>structuredClone(x);
 const fail=message=>{throw new Error(message)};
 const findProject=id=>projects.find(p=>p._id===id)||fail("Demo project not found.");
 const findCreator=id=>creators.find(c=>c.id===id)||fail("Demo creator not found.");
 const owned=id=>{const p=findProject(id);if(p.owner._id!==me.id)fail("Only the project owner can change this demo project.");return p;};
 const samples=()=>audio.map(({file,...meta})=>meta);
 const readAudio=id=>audio.find(x=>x.id===id)||fail("Audio sample not found.");
 const tags=x=>Array.isArray(x)?x:[];
 const snapshot=()=>copy({me,projects,creators,invitations,sent,applications,audio:samples()});
 async function request(path,opts={}){
  if(opts.signal?.aborted)fail("Request cancelled.");
  const url=new URL(path,"https://demo.invalid"),method=opts.method||"GET",parts=url.pathname.split("/").filter(Boolean),body=opts.body?JSON.parse(opts.body):{};
  const [a,b,c,d]=parts;
  if(a==="me"&&parts.length===1){if(method==="PUT")Object.assign(me,body,{id:me.id,role:"creator",verified:false});return copy(me);}
  if(a==="creators"){if(b&&c==="audio")return [];return copy(b?findCreator(b):creators);}
  if(a==="invitations"){if(!b)return copy(invitations);const i=invitations.find(x=>x._id===b);if(!i||!["accepted","declined"].includes(body.status)||i.status!=="pending")fail("Invalid invitation response.");i.status=body.status;return copy(i);}
  if(a==="verification"){if(b==="mine")return null;fail("Real verification requires authentication.");}
  if(a==="me"&&b==="sent-invitations")return copy(sent);
  if(a==="me"&&b==="applications")return copy(applications.filter(x=>x.creator.id===me.id));
  if(a==="me"&&b==="portfolio"){
   if(method==="POST"){if(!body.title?.trim()||!/^https:\/\//i.test(body.url||""))fail("Enter a title and HTTPS music URL.");me.portfolio.push({...body,_id:uid(),featured:false});}
   else{const i=me.portfolio.findIndex(x=>x._id===c);if(i<0)fail("Track not found.");if(method==="DELETE")me.portfolio.splice(i,1);else if(d==="feature")me.portfolio.forEach(x=>x.featured=x._id===c);else{if(!body.title?.trim()||!/^https:\/\//i.test(body.url||""))fail("Enter a title and HTTPS music URL.");Object.assign(me.portfolio[i],body);}}
   return copy(me.portfolio);
  }
  if(a==="me"&&b==="audio"){if(!c)return copy(samples());const sample=readAudio(c);if(method==="DELETE")audio.splice(audio.indexOf(sample),1);else if(d==="analysis")sample.analysis={...body,source:"browser-estimate"};else if(d==="vocal-analysis")sample.vocalAnalysis={...body,source:"browser-estimate"};return copy(samples().find(x=>x.id===c)||{ok:true});}
  if(a==="applications"){const x=applications.find(i=>i._id===b);if(!x)fail("Application not found.");owned(x.project._id);x.status=body.status;return copy(x);}
  if(a==="projects"){
   if(!b){if(method==="POST"){if(!body.title?.trim())fail("Enter a project title.");const p=project(uid(),me,body.title,body.description,tags(body.requiredRoles),tags(body.requiredSkills),tags(body.genres),tags(body.creativeTags));p.targetDate=body.targetDate;projects.unshift(p);return copy(p);}return copy(projects);}
   const p=findProject(b);
   if(!c){if(method==="PATCH"){owned(b);Object.assign(p,body);}return copy(p);}
   if(c==="apply"){if(p.owner._id===me.id||p.status!=="open")fail("This project does not accept your application.");if(applications.some(x=>x.project._id===b&&x.creator.id===me.id))fail("Already applied.");const x={_id:uid(),project:p,creator:me,note:body.note,status:"pending"};applications.push(x);return copy(x);}
   owned(b);
   if(c==="applications")return copy(applications.filter(x=>x.project._id===b));
   if(c==="recommendations"){
    const mode=url.searchParams.get("mode")==="visible"?"visible":"blind",result=rank(p,creators);
    return copy({...result,mode,audioEnabled:false,audioTypes:[],audioCompared:0,summary:evaluateRanking(result.ranked),ranked:result.ranked.map((r,i)=>{const person=findCreator(r.id),shortlisted=p.shortlist.includes(r.id),visible=mode==="visible"||shortlisted;const {id,...rest}=r;return {...rest,...(visible?{id,displayName:person.displayName,profession:person.profession,genres:person.genres,skills:person.skills,creativeTags:person.creativeTags,available:person.available}:{anonymousRef:"Candidate "+String(i+1).padStart(2,"0")}),matchId:id,shortlisted};})});
   }
   if(c==="shortlist"){if(method==="POST"){findCreator(body.candidateId);if(!p.shortlist.includes(body.candidateId))p.shortlist.push(body.candidateId);}if(method==="DELETE"){if(sent.some(x=>x.project._id===b&&x.receiver.id===d&&x.status==="pending"))fail("Resolve the active invitation first.");p.shortlist=p.shortlist.filter(id=>id!==d);}return copy(p.shortlist.map(id=>({...findCreator(id),invitationStatus:sent.find(x=>x.project._id===b&&x.receiver.id===id)?.status||"not_sent"})));}
   if(c==="invite"){if(!p.shortlist.includes(body.receiverId)||p.status!=="open")fail("Shortlist a creator from an open project first.");if(sent.some(x=>x.project._id===b&&x.receiver.id===body.receiverId))fail("Already invited.");const x={_id:uid(),project:p,receiver:findCreator(body.receiverId),status:"pending"};sent.push(x);return copy(x);}
  }
  fail("This action is not available in the local demonstration.");
 }
 function upload(file,title,kind){if(audio.length>=5)fail("Five audio samples maximum.");if(!title.trim())fail("Enter a sample title.");const x={id:uid(),title,kind,byteSize:file.size,analysis:null,vocalAnalysis:null,file};audio.push(x);return {id:x.id};}
 return {request,upload,readAudio:id=>readAudio(id).file,snapshot};
}

// Original synthetic audio fixture. A real 120 BPM rhythm and C minor chord;
// no external recordings, metadata predictions or fabricated analysis scores.
export function makeDemoAudio(){
 const rate=16000,seconds=8,count=rate*seconds,buf=new ArrayBuffer(44+count*2),v=new DataView(buf);
 const str=(offset,s)=>{for(let i=0;i<s.length;i++)v.setUint8(offset+i,s.charCodeAt(i));};
 str(0,"RIFF");v.setUint32(4,36+count*2,true);str(8,"WAVE");str(12,"fmt ");v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,rate,true);v.setUint32(28,rate*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);str(36,"data");v.setUint32(40,count*2,true);
 let noise=17;
 for(let i=0;i<count;i++){
  const t=i/rate,beat=t%.5,hat=t%.25;
  noise=(Math.imul(noise,1664525)+1013904223)|0;
  const n=noise/2147483648;
  const kick=.40*Math.sin(2*Math.PI*(52*beat+5*(1-Math.exp(-beat*35))))*Math.exp(-beat*17);
  const h=.065*n*Math.exp(-hat*55);
  const chord=(Math.sin(2*Math.PI*130.8128*t)+Math.sin(2*Math.PI*155.5635*t)+Math.sin(2*Math.PI*195.9977*t))*.055;
  const bass=.12*Math.sin(2*Math.PI*65.4064*t)*(.55+.45*Math.exp(-beat*5));
  const fade=Math.min(1,t*30,(seconds-t)*30);
  v.setInt16(44+i*2,Math.round(Math.max(-1,Math.min(1,(kick+h+chord+bass)*fade))*32767),true);
 }
 return new Blob([buf],{type:"audio/wav"});
}
