import { useEffect, useState } from "react";
import { shoeMatte } from "./shoeMatte";

const SIDE=640;
async function cutout(img: HTMLImageElement): Promise<Blob|null> {
  try {
    const u=new URL(img.currentSrc||img.src,location.href);
    // Never fetch customer photos for third-party processing or proxy remote URLs.
    if(!["blob:","data:"].includes(u.protocol)&&u.origin!==location.origin)return null;
    if(img.naturalWidth*img.naturalHeight>48_000_000||!img.naturalHeight)return null;
    const s=Math.min(1,SIDE/Math.max(img.naturalWidth,img.naturalHeight));
    const canvas=document.createElement("canvas"), w=canvas.width=Math.max(1,Math.round(img.naturalWidth*s)),
      h=canvas.height=Math.max(1,Math.round(img.naturalHeight*s));
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    if(!ctx)return null;
    ctx.drawImage(img,0,0,w,h);
    const data=ctx.getImageData(0,0,w,h), mask=shoeMatte(data.data,w,h);
    if(!mask)return null;
    data.data.set(mask.pixels);
    const b=mask.bounds;
    canvas.width=b.right-b.x;canvas.height=b.bottom-b.y;
    ctx.putImageData(data,-b.x,-b.y);
    return await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
  }catch{return null;}
}
/** Scope derived image data to this mounted shoe library; serialize CPU work,
 * reuse simultaneous requests and cap completed source+PNG memory to 8 MiB. */
export function createShoePhotoCache() {
  const completed=new Map<string,Blob|null>(),pending=new Map<string,Promise<Blob|null>>();
  let total=0,tail=Promise.resolve();
  const cost=(key:string,value:Blob|null)=>key.length*2+(value?.size??0);
  return { get(key:string,img:HTMLImageElement){
    if(completed.has(key))return Promise.resolve(completed.get(key)??null);
    const prev=pending.get(key);
    if(prev)return prev;
    const result=tail.then(async()=>{
      await new Promise(resolve=>setTimeout(resolve,0));
      if(!img.isConnected)return null;
      const blob=await cutout(img); completed.set(key,blob);total+=cost(key,blob);
      while(completed.size>24||total>8*1024*1024){
        const oldest=completed.keys().next().value as string;
        total-=cost(oldest,completed.get(oldest)??null);completed.delete(oldest);
      }
      return blob;
    });
    pending.set(key,result);
    tail=result.then(()=>{pending.delete(key);},()=>{pending.delete(key);});
    return result;
  }};
}
const prefKey=(id:string)=>"shoe-photo-original:v1:"+id;
export function shoeUsesOriginal(id:string){
  try{return localStorage.getItem(prefKey(id))==="1";}catch{return false;}
}
export function saveShoePhotoMode(id:string,original:boolean){
  try{if(original)localStorage.setItem(prefKey(id),"1");else localStorage.removeItem(prefKey(id));}catch{/* blocked storage: live choice still applies */}
}
export function ShoePhoto({src,alt,original,cache,className}:{
  src:string;alt:string;original:boolean;cache:ReturnType<typeof createShoePhotoCache>;className?:string;
}) {
  const [loaded,setLoaded]=useState<HTMLImageElement|null>(null);
  const [view,setView]=useState<{key:string;url:string}|null>(null);
  const [broken,setBroken]=useState(false);
  const [fallbackKey,setFallbackKey]=useState<string|null>(null);
  useEffect(()=>{
    setBroken(false);
    setLoaded(null);
    setView(null);
    setFallbackKey(null);
  },[src]);
  useEffect(()=>{
    if(!loaded||original)return;
    let live=true,url="";
    void cache.get(src,loaded).then(blob=>{
      if(!live)return;
      if(!blob){setFallbackKey(src);return;}
      url=URL.createObjectURL(blob);setView({key:src,url});
    }).catch(()=>{});
    return ()=>{live=false;if(url)URL.revokeObjectURL(url);setView(null);setFallbackKey(null);};
  },[src,loaded,original,cache]);
  if(broken)return <span className="shoe-image-missing" role="img" aria-label={alt+"，图片无法显示"}>暂无图片</span>;
  const derived=!original&&view?.key===src?view.url:"";
  return <img className={"shoe-product-image "+(className??"")} data-shoe-view={derived?"cutout":!original&&fallbackKey===src?"fallback":"original"}
    alt={alt} src={derived||src} decoding="async" loading={className?"eager":"lazy"}
    onLoad={e=>{if(!derived)setLoaded(e.currentTarget);}} onError={()=>{if(derived){setView(null);}else setBroken(true);}}/>;
}