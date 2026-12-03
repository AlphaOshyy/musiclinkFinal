import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { User, Project, Application, Invitation, VerificationRequest, AudioSample } from "./models.js";
import {validateAudioFile,validateAudioMetadata,AUDIO_MAX_BYTES,AUDIO_MAX_FILES} from "./audio.js";
import {validateMusicAnalysis} from "./music-analysis.js";
import {validateVocalAnalysis} from "./vocal-analysis.js";
import { rank, evaluateRanking } from "./matcher.js";
import { publicProfile, validateProfile, validatePortfolio, creatorSearch } from "./profile.js";
import { validateProject, validateApplication, validateProjectQuery } from "./projects.js";
import { canRespond, canInvite, canRemoveShortlist } from "./invitation-policy.js";
import { validateRequest, canReview, newProofCode } from "./verification.js";

const app = express();
// Vercel places one trusted reverse proxy in front of the Node function.
// Use exactly one hop instead of blindly trusting arbitrary forwarded headers.
app.set("trust proxy", process.env.VERCEL==="1" ? 1 : false);
app.disable("x-powered-by");
app.use(helmet());
app.use(cors({ origin: process.env.CLIENT_ORIGIN || "http://localhost:5173" }));
app.use(express.json({ limit: "128kb" }));
app.use((req,res,next)=>{req.body??={};next();});
app.use("/api/auth",(req,res,next)=>{res.setHeader("Cache-Control","no-store");next();});
let connectPromise;
const connectDB=()=>{
  if(mongoose.connection.readyState===1)return Promise.resolve();
  if(!connectPromise)connectPromise=mongoose.connect(process.env.MONGO_URI||"mongodb://127.0.0.1:27017/musiclink",{serverSelectionTimeoutMS:10000}).finally(()=>{connectPromise=null;});
  return connectPromise;
};
app.use("/api",async(req,res,next)=>{
  if(req.path==="/health")return next();
  try{await connectDB();next();}catch(e){next(e);}
});
app.use("/api/auth", rateLimit({ windowMs: 15 * 60 * 1000, limit: 25, standardHeaders: "draft-7", legacyHeaders: false }));
const SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET.length < 24 || SECRET.includes("replace-this")) throw new Error("Set a secure JWT_SECRET of at least 24 characters in server/.env");
const asyncRoute = fn => (req,res,next) => Promise.resolve(fn(req,res,next)).catch(next);
const idOk = value => mongoose.isValidObjectId(value);
const cleanTags = value => Array.isArray(value) ? [...new Set(value.filter(v => typeof v === "string").map(v => v.trim().slice(0,48)).filter(Boolean))].slice(0,20) : [];
const sendError = (res, code, message) => res.status(code).json({ error: message });

const blindKey = createHash("sha256").update(SECRET).digest();
function sealCandidate(candidateId, projectId) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", blindKey, iv);
  const payload = JSON.stringify({candidateId, projectId, expires:Date.now()+3600000});
  const encrypted = Buffer.concat([cipher.update(payload,"utf8"),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString("base64url");
}
function unsealCandidate(token) {
  const bytes = Buffer.from(token, "base64url");
  if(bytes.length<29)throw Error("Invalid token");
  const decipher=createDecipheriv("aes-256-gcm",blindKey,bytes.subarray(0,12));
  decipher.setAuthTag(bytes.subarray(12,28));
  const payload=JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString("utf8"));
  if(payload.expires<Date.now())throw Error("Expired token");
  return payload;
}
function auth(req,res,next) {
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  try { req.auth = jwt.verify(token, SECRET, { issuer:"musiclink", audience:"musiclink-web", algorithms:["HS256"] }); next(); }
  catch { sendError(res,401,"Please log in."); }
}
const mine = async id => await User.findById(id).select("-passwordHash");
const tokenFor = u => jwt.sign({ id:String(u._id), role:u.role }, SECRET, { expiresIn:"7d", issuer:"musiclink", audience:"musiclink-web", algorithm:"HS256" });

app.get("/api/health",(_,res)=>res.json({ok:true,service:"musiclink-api"}));
app.get("/api/health/db",asyncRoute(async(_,res)=>{
  const result=await mongoose.connection.db.admin().ping();
  res.json({ok:result.ok===1,database:"reachable"});
}));
app.post("/api/auth/register",asyncRoute(async(req,res)=>{
  const {email,password,displayName}=req.body;
  if(typeof email!=="string"||email.length>254||!/^\S+@\S+\.\S+$/.test(email)||typeof password!=="string"||password.length<10||password.length>128||typeof displayName!=="string"||displayName.trim().length<2||displayName.trim().length>80) return sendError(res,400,"Provide a valid name, email, and password with at least 10 characters.");
  if(await User.exists({email:email.toLowerCase().trim()})) return sendError(res,409,"Email already registered.");
  const user=await User.create({email:email.toLowerCase().trim(),passwordHash:await bcrypt.hash(password,12),displayName:displayName.trim().slice(0,80)});
  res.status(201).json({token:tokenFor(user),user:publicProfile(user)});
}));
app.post("/api/auth/login",asyncRoute(async(req,res)=>{
  const email=typeof req.body.email==="string"?req.body.email.toLowerCase().trim():"";
  if(email.length>254||typeof req.body.password!=="string"||req.body.password.length>128)return sendError(res,401,"Invalid email or password.");
  const user=await User.findOne({email});
  if(!user||typeof req.body.password!=="string"||!await bcrypt.compare(req.body.password,user.passwordHash)) return sendError(res,401,"Invalid email or password.");
  res.json({token:tokenFor(user),user:publicProfile(user)});
}));
app.get("/api/me",auth,asyncRoute(async(req,res)=>{
  res.setHeader("Cache-Control","no-store");
  const user=await mine(req.auth.id);
  if(!user)return sendError(res,401,"Account unavailable.");
  res.json({...publicProfile(user),role:user.role});
}));

app.put("/api/me",auth,asyncRoute(async(req,res)=>{
 const parsed=validateProfile(req.body);
 if(parsed.error)return sendError(res,400,parsed.error);
 const previous=await User.findById(req.auth.id);
 if(!previous)return sendError(res,401,"Account unavailable.");
 if(previous.verifiedAt&&parsed.update.displayName!==undefined&&parsed.update.displayName!==previous.verifiedArtistName)
  return sendError(res,409,"Verified artist names cannot be changed. Contact an administrator to review your verification.");
 const user=await User.findByIdAndUpdate(req.auth.id,{$set:parsed.update},{new:true,runValidators:true});
 if(!user)return sendError(res,401,"Account unavailable.");
 res.setHeader("Cache-Control","no-store");res.json(publicProfile(user));
}));
app.use("/api/verification", rateLimit({windowMs:15*60*1000,limit:25,standardHeaders:"draft-7",legacyHeaders:false}));
app.get("/api/verification/mine",auth,asyncRoute(async(req,res)=>{
 const item=await VerificationRequest.findOne({artist:req.auth.id}).lean();
 res.setHeader("Cache-Control","private, no-store");
 res.json(item?{id:String(item._id),artistName:item.artistName,platform:item.platform,officialUrl:item.officialUrl,
  proofCode:item.proofCode,status:item.status,notes:item.notes,reviewReason:item.reviewReason||"",createdAt:item.createdAt,reviewedAt:item.reviewedAt}:null);
}));
app.post("/api/verification/request",auth,asyncRoute(async(req,res)=>{
 const parsed=validateRequest(req.body);
 if(parsed.error)return sendError(res,400,parsed.error);
 const user=await User.findById(req.auth.id);
 if(!user)return sendError(res,401,"Account unavailable.");
 if(user.verifiedAt)return sendError(res,409,"Your account is already verified.");
 const existing=await VerificationRequest.findOne({artist:user._id});
 if(existing&&["pending","approved"].includes(existing.status))return sendError(res,409,"A verification request already exists.");
 const fields={...parsed.data,proofCode:newProofCode(),status:"pending",reviewedBy:null,reviewedAt:null,reviewReason:""};
 let item;
 if(existing){item=await VerificationRequest.findOneAndUpdate({_id:existing._id,status:{$in:["rejected","revoked"]}},{$set:fields},{new:true,runValidators:true});if(!item)return sendError(res,409,"Verification request already submitted.");}
 else{try{item=await VerificationRequest.create({artist:user._id,...fields});}catch(err){if(err.code===11000)return sendError(res,409,"A verification request already exists.");throw err;}}
 res.setHeader("Cache-Control","private, no-store");
 res.status(201).json({id:String(item._id),status:item.status,proofCode:item.proofCode,officialUrl:item.officialUrl});
}));
const requireCurrentAdmin=asyncRoute(async(req,res,next)=>{
 const user=await User.findById(req.auth.id).select("role");
 if(!user||user.role!=="admin")return sendError(res,403,"Administrator access required.");
 next();
});
app.get("/api/verification/admin/queue",auth,requireCurrentAdmin,asyncRoute(async(req,res)=>{
 const requested=req.query.status||"pending";
 if(!["pending","approved","rejected","revoked"].includes(requested))return sendError(res,400,"Invalid status.");
 const items=await VerificationRequest.find({status:requested}).sort({createdAt:1}).limit(100)
  .populate("artist","displayName email verifiedAt");
 res.setHeader("Cache-Control","private, no-store");
 res.json(items.map(i=>({id:String(i._id),artistName:i.artistName,platform:i.platform,officialUrl:i.officialUrl,
  proofCode:i.proofCode,notes:i.notes,status:i.status,reviewReason:i.reviewReason,
  artist:{id:String(i.artist?._id||""),displayName:i.artist?.displayName||"",email:i.artist?.email||""},createdAt:i.createdAt})));
}));
app.patch("/api/verification/admin/:id",auth,requireCurrentAdmin,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id))return sendError(res,400,"Invalid request ID.");
 const review=canReview("admin",req.body);if(review.error)return sendError(res,review.status,review.error);
 const item=await VerificationRequest.findOneAndUpdate({_id:req.params.id,status:"pending"},
  {$set:{status:review.decision==="approve"?"approved":"rejected",reviewReason:review.reason,
   reviewedBy:req.auth.id,reviewedAt:new Date()}},{new:true});
 if(!item)return sendError(res,409,"Pending verification request not found.");
 if(review.decision==="approve"){
  await User.updateOne({_id:item.artist},{$set:{verifiedAt:new Date(),verifiedArtistName:item.artistName,verifiedPlatform:item.platform}});
 }else{
  await User.updateOne({_id:item.artist},{$set:{verifiedAt:null,verifiedArtistName:"",verifiedPlatform:""}});
 }
 res.setHeader("Cache-Control","private, no-store");
 res.json({id:String(item._id),status:item.status});
}));
app.post("/api/verification/admin/:id/revoke",auth,requireCurrentAdmin,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id))return sendError(res,400,"Invalid request ID.");
 const reason=req.body?.reason;
 if(typeof reason!=="string"||reason.trim().length<3||reason.length>500)return sendError(res,400,"Explain the revocation.");
 const item=await VerificationRequest.findOneAndUpdate({_id:req.params.id,status:"approved"},
  {$set:{status:"revoked",reviewReason:reason.trim(),reviewedBy:req.auth.id,reviewedAt:new Date()}},{new:true});
 if(!item)return sendError(res,409,"Approved verification request not found.");
 await User.updateOne({_id:item.artist},{$set:{verifiedAt:null,verifiedArtistName:"",verifiedPlatform:""}});
 res.setHeader("Cache-Control","private, no-store");res.json({id:String(item._id),status:"revoked"});
}));
// Day 9: authenticated short audio excerpts. Binary is stored outside the User model.
const audioUpload=express.raw({type:["audio/mpeg","audio/mp3","audio/wav","audio/x-wav","audio/wave"],limit:AUDIO_MAX_BYTES});
app.use("/api/me/audio",rateLimit({windowMs:15*60*1000,limit:40,standardHeaders:"draft-7",legacyHeaders:false}));
const audioMeta=x=>({id:String(x._id),title:x.title,kind:x.kind,mimeType:x.mimeType,byteSize:x.byteSize,analysis:x.analysis||null,vocalAnalysis:x.kind==="vocal"?(x.vocalAnalysis||null):null,createdAt:x.createdAt});
app.get("/api/me/audio",auth,asyncRoute(async(req,res)=>{
 const samples=await AudioSample.find({owner:req.auth.id}).sort({createdAt:-1}).select("-audio +analysis +vocalAnalysis").lean();
 res.setHeader("Cache-Control","private, no-store");res.json(samples.map(audioMeta));
}));
app.get("/api/creators/:id/audio",auth,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id))return sendError(res,400,"Invalid creator.");
 if(!await User.exists({_id:req.params.id}))return sendError(res,404,"Creator not found.");
 const samples=await AudioSample.find({owner:req.params.id}).sort({createdAt:-1}).select("-audio +analysis +vocalAnalysis").lean();
 res.setHeader("Cache-Control","private, no-store");res.json(samples.map(audioMeta));
}));
app.post("/api/me/audio",auth,audioUpload,asyncRoute(async(req,res)=>{
 const info=validateAudioMetadata(req.query.title,req.query.kind);
 if(info.error)return sendError(res,400,info.error);
 const checked=validateAudioFile(req.body,req.headers["content-type"]?.split(";")[0].trim());
 if(checked.error)return sendError(res,400,checked.error);
 if(!await User.exists({_id:req.auth.id}))return sendError(res,401,"Account unavailable.");
 if(await AudioSample.countDocuments({owner:req.auth.id})>=AUDIO_MAX_FILES)return sendError(res,409,"Maximum five audio samples per creator. Delete one before uploading another.");
 const sample=await AudioSample.create({owner:req.auth.id,title:info.title,kind:info.kind,mimeType:checked.mimeType,byteSize:req.body.length,audio:req.body});
 res.setHeader("Cache-Control","private, no-store");res.status(201).json(audioMeta(sample));
}));
app.put("/api/me/audio/:id/analysis",auth,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id))return sendError(res,400,"Invalid audio sample.");
 const parsed=validateMusicAnalysis(req.body);
 if(parsed.error)return sendError(res,400,parsed.error);
 const sample=await AudioSample.findOneAndUpdate({_id:req.params.id,owner:req.auth.id},
  {$set:{analysis:parsed.analysis}},{new:true,runValidators:true}).select("-audio +analysis");
 if(!sample)return sendError(res,404,"Audio sample not found.");
 res.setHeader("Cache-Control","private, no-store");res.json(audioMeta(sample));
}));
app.put("/api/me/audio/:id/vocal-analysis",auth,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id))return sendError(res,400,"Invalid audio sample.");
 const parsed=validateVocalAnalysis(req.body);
 if(parsed.error)return sendError(res,400,parsed.error);
 const sample=await AudioSample.findOneAndUpdate({_id:req.params.id,owner:req.auth.id,kind:"vocal"},
  {$set:{vocalAnalysis:parsed.analysis}},{new:true,runValidators:true})
  .select("-audio +analysis +vocalAnalysis");
 if(!sample)return sendError(res,404,"Vocal sample not found or not owned.");
 res.setHeader("Cache-Control","private, no-store");res.json(audioMeta(sample));
}));
app.get("/api/audio/:id",auth,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id))return sendError(res,400,"Invalid audio sample.");
 const sample=await AudioSample.findById(req.params.id).select("+audio");
 if(!sample)return sendError(res,404,"Audio sample not found.");
 if(!await User.exists({_id:sample.owner}))return sendError(res,404,"Creator unavailable.");
 res.setHeader("Cache-Control","private, no-store");
 res.setHeader("X-Content-Type-Options","nosniff");
 res.setHeader("Content-Type",sample.mimeType);
 res.setHeader("Content-Disposition","inline");
 res.setHeader("Content-Length",String(sample.audio.length));
 res.end(sample.audio);
}));
app.delete("/api/me/audio/:id",auth,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id))return sendError(res,400,"Invalid audio sample.");
 const removed=await AudioSample.findOneAndDelete({_id:req.params.id,owner:req.auth.id});
 if(!removed)return sendError(res,404,"Audio sample not found.");
 res.setHeader("Cache-Control","private, no-store");res.json({deleted:true});
}));
app.post("/api/me/portfolio",auth,asyncRoute(async(req,res)=>{
 const parsed=validatePortfolio(req.body);
 if(parsed.error)return sendError(res,400,parsed.error);
 const user=await User.findById(req.auth.id);
 if(!user)return sendError(res,401,"Account unavailable.");
 if(user.portfolio.length>=25)return sendError(res,400,"Maximum 25 samples.");
 user.portfolio.push(parsed.item);await user.save();res.status(201).json(publicProfile(user));
}));
app.patch("/api/me/portfolio/:id",auth,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id))return sendError(res,400,"Invalid sample ID.");
 const parsed=validatePortfolio(req.body);
 if(parsed.error)return sendError(res,400,parsed.error);
 const user=await User.findById(req.auth.id);
 if(!user)return sendError(res,401,"Account unavailable.");
 const item=user.portfolio.id(req.params.id);
 if(!item)return sendError(res,404,"Sample not found.");
 Object.assign(item,parsed.item);await user.save();res.json(publicProfile(user));
}));
app.patch("/api/me/portfolio/:id/feature",auth,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id))return sendError(res,400,"Invalid sample ID.");
 const user=await User.findById(req.auth.id);
 if(!user)return sendError(res,401,"Account unavailable.");
 const sample=user.portfolio.id(req.params.id);
 if(!sample)return sendError(res,404,"Sample not found.");
 for(const item of user.portfolio)item.featured=String(item._id)===req.params.id;
 await user.save();res.json(publicProfile(user));
}));
app.delete("/api/me/portfolio/:id",auth,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id))return sendError(res,400,"Invalid sample ID.");
 const user=await User.findById(req.auth.id);
 if(!user)return sendError(res,401,"Account unavailable.");
 const item=user.portfolio.id(req.params.id);
 if(!item)return sendError(res,404,"Sample not found.");
 item.deleteOne();await user.save();res.json(publicProfile(user));
}));
app.get("/api/creators",auth,asyncRoute(async(req,res)=>{
 const parsed=creatorSearch(req.query);
 if(parsed.error)return sendError(res,400,parsed.error);
 const users=await User.find({...parsed.filter,_id:{$ne:req.auth.id}})
   .sort({createdAt:-1,_id:-1}).skip((parsed.page-1)*parsed.limit).limit(parsed.limit)
   .select("displayName profession avatarUrl genres skills creativeTags available bio portfolio preferredRoles preferredGenres preferredTags verifiedAt verifiedArtistName verifiedPlatform");
 res.setHeader("Cache-Control","private, no-store");res.json(users.map(publicProfile));
}));
app.get("/api/creators/:id",auth,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id))return sendError(res,400,"Invalid creator ID.");
 const user=await User.findById(req.params.id)
  .select("displayName profession avatarUrl genres skills creativeTags available bio portfolio preferredRoles preferredGenres preferredTags verifiedAt verifiedArtistName verifiedPlatform");
 if(!user)return sendError(res,404,"Creator not found.");
 res.setHeader("Cache-Control","private, no-store");res.json(publicProfile(user));
}));
app.post("/api/projects",auth,asyncRoute(async(req,res)=>{
 const parsed=validateProject(req.body);
 if(parsed.error)return sendError(res,400,parsed.error);
 const project=await Project.create({owner:req.auth.id,...parsed.update});
 res.status(201).json(project);
}));
app.get("/api/projects",auth,asyncRoute(async(req,res)=>{
 const parsed=validateProjectQuery(req.query);
 if(parsed.error)return sendError(res,400,parsed.error);
 const filter={};
 if(parsed.status!=="all")filter.status=parsed.status;
 if(parsed.mine)filter.owner=req.auth.id;
 const projects=await Project.find(filter).sort({createdAt:-1}).limit(100).populate("owner","displayName profession");
 res.json(projects);
}));
app.get("/api/projects/:id",auth,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id))return sendError(res,400,"Invalid project.");
 const project=await Project.findById(req.params.id).populate("owner","displayName profession");
 if(!project)return sendError(res,404,"Project not found.");
 res.json(project);
}));
app.patch("/api/projects/:id",auth,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id))return sendError(res,400,"Invalid project.");
 const parsed=validateProject(req.body,{partial:true});
 if(parsed.error)return sendError(res,400,parsed.error);
 const project=await Project.findById(req.params.id);
 if(!project)return sendError(res,404,"Project not found.");
 if(String(project.owner)!==req.auth.id)return sendError(res,403,"Only the owner may edit this project.");
 Object.assign(project,parsed.update);await project.save();
 res.json(project);
}));
app.post("/api/projects/:id/apply",auth,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id))return sendError(res,400,"Invalid project.");
 const parsed=validateApplication(req.body);
 if(parsed.error)return sendError(res,400,parsed.error);
 const project=await Project.findById(req.params.id);
 if(!project||project.status!=="open")return sendError(res,404,"Open project not found.");
 if(String(project.owner)===req.auth.id)return sendError(res,400,"You cannot apply to your own project.");
 if(await Application.exists({project:project._id,creator:req.auth.id}))return sendError(res,409,"You already applied.");
 const appRecord=await Application.create({project:project._id,creator:req.auth.id,note:parsed.note});
 res.status(201).json(appRecord);
}));
app.get("/api/me/applications",auth,asyncRoute(async(req,res)=>{
 const items=await Application.find({creator:req.auth.id}).sort({createdAt:-1}).limit(100).populate("project","title status");
 res.json(items);
}));
app.get("/api/projects/:id/applications",auth,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id))return sendError(res,400,"Invalid project.");
 const project=await Project.findById(req.params.id);
 if(!project||String(project.owner)!==req.auth.id)return sendError(res,403,"Only the owner may view applications.");
 const apps=await Application.find({project:project._id}).sort({createdAt:-1}).populate("creator","displayName profession genres skills avatarUrl");
 res.json(apps);
}));
app.patch("/api/applications/:id",auth,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id))return sendError(res,400,"Invalid application.");
 if(!["accepted","rejected"].includes(req.body.status)||Object.keys(req.body).some(k=>k!=="status"))return sendError(res,400,"Invalid application status.");
 const application=await Application.findById(req.params.id).populate("project");
 if(!application||!application.project)return sendError(res,404,"Application not found.");
 if(String(application.project.owner)!==req.auth.id)return sendError(res,403,"Only the project owner may review applications.");
 if(application.status!=="pending")return sendError(res,409,"Application was already reviewed.");
 if(application.project.status!=="open")return sendError(res,409,"This project is closed.");
 application.status=req.body.status;await application.save();res.json(application);
}));
app.get("/api/invitations",auth,asyncRoute(async(req,res)=>{
 const invites=await Invitation.find({receiver:req.auth.id}).sort({createdAt:-1}).limit(100)
  .populate("project","title status").populate("sender","displayName profession");
 res.setHeader("Cache-Control","private, no-store");
 res.json(invites);
}));
app.get("/api/me/sent-invitations",auth,asyncRoute(async(req,res)=>{
 const invites=await Invitation.find({sender:req.auth.id}).sort({createdAt:-1}).limit(100)
  .populate("project","title status owner").populate("receiver","displayName profession avatarUrl");
 res.setHeader("Cache-Control","private, no-store");
 res.json(invites);
}));
app.get("/api/projects/:id/shortlist",auth,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id))return sendError(res,400,"Invalid project.");
 const project=await Project.findById(req.params.id);
 if(!project||String(project.owner)!==req.auth.id)return sendError(res,403,"Only the owner may view the shortlist.");
 const candidates=await User.find({_id:{$in:project.shortlist}})
  .select("displayName profession avatarUrl genres available").lean();
 const statuses=await Invitation.find({project:project._id}).select("receiver status").lean();
 const statusById=new Map(statuses.map(x=>[String(x.receiver),x.status]));
 const ranked=new Map(project.shortlist.map((id,index)=>[String(id),index]));
 candidates.sort((x,y)=>ranked.get(String(x._id))-ranked.get(String(y._id)));
 res.setHeader("Cache-Control","private, no-store");
 res.json(candidates.map(u=>({id:String(u._id),displayName:u.displayName,profession:u.profession,
  avatarUrl:u.avatarUrl||"",genres:u.genres||[],available:u.available,
  invitationStatus:statusById.get(String(u._id))||"not_sent"})));
}));
app.post("/api/projects/:id/invite",auth,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id)||!idOk(req.body?.receiverId))return sendError(res,400,"Invalid IDs.");
 if(Object.keys(req.body).some(k=>k!=="receiverId"))return sendError(res,400,"Unsupported invitation details.");
 const project=await Project.findById(req.params.id);
 const check=canInvite(project,req.auth.id,req.body.receiverId);
 if(check.error)return sendError(res,check.status,check.error);
 if(!await User.exists({_id:req.body.receiverId}))return sendError(res,404,"Creator not found.");
 if(await Invitation.exists({project:project._id,receiver:req.body.receiverId}))
  return sendError(res,409,"Invitation already sent. Check its status.");
 try{
  const invite=await Invitation.create({project:project._id,sender:req.auth.id,receiver:req.body.receiverId});
  res.status(201).json(invite);
 }catch(error){
  if(error.code===11000)return sendError(res,409,"Invitation already sent.");
  throw error;
 }
}));
app.patch("/api/invitations/:id",auth,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id))return sendError(res,400,"Invalid invitation.");
 if(!req.body||!["accepted","declined"].includes(req.body.status)||Object.keys(req.body).some(k=>k!=="status"))
  return sendError(res,400,"Invalid invitation response.");
 const updated=await Invitation.findOneAndUpdate(
  {_id:req.params.id,receiver:req.auth.id,status:"pending"},
  {$set:{status:req.body.status}},
  {new:true,runValidators:true}
 );
 if(updated)return res.json(updated);
 const invite=await Invitation.findById(req.params.id);
 const check=canRespond(invite,req.auth.id,req.body.status);
 if(check.error)return sendError(res,check.status,check.error);
 return sendError(res,409,"This invitation has already been answered.");
}));
app.get("/api/projects/:id/recommendations",auth,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id))return sendError(res,400,"Invalid project.");
 const mode=req.query.mode||"blind";
 if(!["blind","visible"].includes(mode))return sendError(res,400,"Select blind or visible review.");
 const project=await Project.findById(req.params.id);
 if(!project||String(project.owner)!==req.auth.id)return sendError(res,403,"Only project owners may see recommendations.");
 const candidates=await User.find({_id:{$ne:req.auth.id}}).sort({_id:1}).limit(500)
  .select("displayName profession genres skills creativeTags available portfolio preferredRoles preferredGenres preferredTags");
 // Music and vocal features are optional. Missing evidence never reduces MCCA.
 // The query retrieves versioned metadata only. No raw audio bytes are read.
 const candidateIds=candidates.map(u=>u._id);
 const roles=(project.requiredRoles||[]).map(x=>String(x).toLowerCase());
 const needsVocal=roles.some(x=>["vocalist","singer","rapper","recording artist","artist"].includes(x));
 const [ownerMusic,ownerVocal]=await Promise.all([
  AudioSample.findOne({owner:req.auth.id,kind:"music","analysis.confidence":{$gte:.2}})
   .sort({createdAt:-1}).select("+analysis").lean(),
  needsVocal?AudioSample.findOne({owner:req.auth.id,kind:"vocal","vocalAnalysis.confidence":{$gte:.2}})
   .sort({createdAt:-1}).select("+vocalAnalysis").lean():Promise.resolve(null)
 ]);
 const reference=ownerMusic?.analysis?.source==="browser-estimate"?ownerMusic.analysis:null;
 const vocalReference=ownerVocal?.vocalAnalysis?.source==="browser-estimate"?ownerVocal.vocalAnalysis:null;
 const audioContext=(reference||vocalReference)?{reference,vocalReference,byCreator:{},vocalByCreator:{}}:null;
 if(audioContext){
  const [musicClips,vocalClips]=await Promise.all([
   reference?AudioSample.find({owner:{$in:candidateIds},kind:"music","analysis.confidence":{$gte:.2}})
    .sort({createdAt:-1}).select("owner createdAt +analysis").lean():Promise.resolve([]),
   vocalReference?AudioSample.find({owner:{$in:candidateIds},kind:"vocal","vocalAnalysis.confidence":{$gte:.2}})
    .sort({createdAt:-1}).select("owner createdAt +vocalAnalysis").lean():Promise.resolve([])
  ]);
  for(const clip of musicClips){
   const id=String(clip.owner);
   if(!audioContext.byCreator[id]&&clip.analysis?.source==="browser-estimate")
    audioContext.byCreator[id]=clip.analysis;
  }
  for(const clip of vocalClips){
   const id=String(clip.owner);
   if(!audioContext.vocalByCreator[id]&&clip.vocalAnalysis?.source==="browser-estimate")
    audioContext.vocalByCreator[id]=clip.vocalAnalysis;
  }
 }
 const result=rank(project.toObject(),candidates,audioContext);
 const blind=mode==="blind";
 const byId=new Map(candidates.map(u=>[String(u._id),u]));
 const ranked=result.ranked.map((item,i)=>{
  const user=byId.get(item.id);
  const shortlisted=project.shortlist.some(id=>String(id)===item.id);
  const visible=!blind||shortlisted;
  // Blind mode intentionally omits creator profession and raw genre/skill tags.
  const identity=visible?{id:item.id,displayName:user.displayName,profession:user.profession,
   portfolio:user.portfolio.map(x=>({title:x.title,url:x.url}))}:{anonymousRef:"Candidate "+String(i+1).padStart(2,"0")};
  return {...identity,matchId:visible?item.id:sealCandidate(item.id,String(project._id)),shortlisted,
   score:item.score,baseScore:item.baseScore,forward:item.forward,reverse:item.reverse,factors:item.factors,
   audio:item.audio?{score:item.audio.score,factors:item.audio.factors,confidence:item.audio.confidence,sources:item.audio.sources||[item.audio.type],explanation:item.audio.explanation}:null,
   reverseFactors:item.reverseFactors,roleMatch:item.roleMatch,evidence:item.evidence,
   explanation:item.explanation,baseline:item.baseline,
   ...(visible?{genres:user.genres,skills:user.skills,creativeTags:user.creativeTags,available:user.available}: {})};
 });
 res.setHeader("Cache-Control","no-store");
 res.json({mode,method:result.method,weights:result.weights,audioWeight:result.audioWeight,audioEnabled:!!audioContext,audioTypes:[...(reference?["music"]:[]),...(vocalReference?["vocal"]:[])],audioCompared:result.ranked.filter(x=>x.audio).length,summary:evaluateRanking(result.ranked),ranked});
}));
app.post("/api/projects/:id/shortlist",auth,asyncRoute(async(req,res)=>{
  if(!idOk(req.params.id)||typeof req.body.candidateId!=="string")return sendError(res,400,"Invalid IDs.");
  const project=await Project.findById(req.params.id);
  if(!project||String(project.owner)!==req.auth.id)return sendError(res,403,"Only the owner may shortlist.");
  let candidateId=req.body.candidateId;
  if(!idOk(candidateId)){
    try{
      const payload=unsealCandidate(candidateId);
      if(payload.projectId!==String(project._id))return sendError(res,400,"Invalid candidate token.");
      candidateId=payload.candidateId;
    }catch{return sendError(res,400,"Invalid or expired candidate token.");}
  }
  if(String(project.owner)===candidateId||!await User.exists({_id:candidateId}))return sendError(res,400,"Invalid candidate.");
  if(!project.shortlist.some(id=>String(id)===candidateId))project.shortlist.push(candidateId);
  await project.save();res.json({shortlist:project.shortlist});
}));
app.delete("/api/projects/:id/shortlist/:candidateId",auth,asyncRoute(async(req,res)=>{
 if(!idOk(req.params.id)||!idOk(req.params.candidateId))return sendError(res,400,"Invalid IDs.");
 const project=await Project.findById(req.params.id);
 const check=canRemoveShortlist(project,req.auth.id,req.params.candidateId);
 if(check.error)return sendError(res,check.status,check.error);
 if(await Invitation.exists({project:project._id,receiver:req.params.candidateId,status:{$in:["pending","accepted"]}}))
  return sendError(res,409,"Resolve the active invitation before removing this creator.");
 project.shortlist=project.shortlist.filter(id=>String(id)!==req.params.candidateId);
 await project.save();
 res.json({shortlist:project.shortlist});
}));
app.use((err,req,res,next)=>{
  if(res.headersSent)return next(err);
  if(err.type==="entity.too.large")return sendError(res,413,"Submitted data exceeds the allowed size.");
  if(err.type==="entity.parse.failed")return sendError(res,400,"Malformed JSON request.");
  if(err.name==="ValidationError"||err.name==="CastError")return sendError(res,400,"Invalid submitted data.");
  if(err.code===11000)return sendError(res,409,"Record already exists.");
  // Avoid logging request bodies, tokens, credentials or full database errors.
  console.error("MusicLink request failed", {name:err.name,code:err.code});
  if(err.name==="MongooseServerSelectionError"||err.name==="MongoServerSelectionError")return sendError(res,503,"Database temporarily unavailable. Try again later.");
  sendError(res,500,"Server error.");
});
const port=Number(process.env.PORT||4000);
if(process.env.VERCEL!=="1"){
  await connectDB();
  app.listen(port,()=>console.log("MusicLink API running on port "+port));
}
export default app;
