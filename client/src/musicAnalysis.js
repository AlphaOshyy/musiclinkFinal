import {analyzePCM,toMono} from "./musicDSP.js";
export * from "./musicDSP.js";

// Move the CPU-intensive DSP off the UI thread in browsers with module workers.
function analyzeOffThread(pcm){
 if(typeof Worker==="undefined")return Promise.resolve(analyzePCM(pcm,11025));
 let worker;
 try{worker=new Worker(new URL("./musicAnalysis.worker.js",import.meta.url),{type:"module"});}
 catch{return Promise.resolve(analyzePCM(pcm,11025));}
 return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>finish(reject,new Error("Audio analysis timed out. Try a shorter excerpt.")),30000);
  function finish(callback,value){clearTimeout(timer);worker.terminate();callback(value);}
  worker.onmessage=({data})=>data?.error?finish(reject,new Error(data.error)):finish(resolve,data.result);
  worker.onerror=()=>finish(reject,new Error("Audio analysis failed. Try again."));
  worker.onmessageerror=()=>finish(reject,new Error("Audio analysis returned unreadable data."));
  try{worker.postMessage(pcm,[pcm.buffer]);}catch(error){finish(reject,error);}
 });
}
export async function analyzeAudioFile(file){
 const AudioContextClass=window.AudioContext||window.webkitAudioContext;
 if(!AudioContextClass)throw Error("This browser does not support audio analysis.");
 const ctx=new AudioContextClass();
 try{
  const decoded=await ctx.decodeAudioData(await file.arrayBuffer());
  if(!decoded.duration||decoded.duration<.7)throw Error("Audio is too short to analyze.");
  return await analyzeOffThread(toMono(decoded));
 }finally{await ctx.close();}
}
