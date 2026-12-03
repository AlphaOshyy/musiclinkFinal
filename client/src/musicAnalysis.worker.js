import {analyzePCM} from "./musicDSP.js";
self.onmessage=({data})=>{
 try{self.postMessage({result:analyzePCM(data,11025)});}
 catch(error){self.postMessage({error:error instanceof Error?error.message:"Audio analysis failed."});}
};
