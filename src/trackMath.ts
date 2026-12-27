export const meters=(km:number)=>Number.isFinite(km)?Math.max(0,Math.round(km*1000)):0;
export const lapLabel=(m:number)=>String(Number((m/400).toFixed(2)));
export function shiftDate(date:string,days:number){const d=new Date(date+"T00:00:00Z");d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);}
const HALF=83;
export function stadiumPoint(progress:number,r=118){
 const l=HALF*4+Math.PI*2*r;
 let s=((progress%1+1)%1)*l;
 const arc=Math.PI/2*r;
 if(s<arc){const a=Math.PI/2-s/r;return [r*Math.cos(a),HALF+r*Math.sin(a)];}
 s-=arc;if(s<HALF*2)return [r,HALF-s];
 s-=HALF*2;if(s<Math.PI*r){const a=-s/r;return [r*Math.cos(a),-HALF+r*Math.sin(a)];}
 s-=Math.PI*r;if(s<HALF*2)return [-r,-HALF+s];
 s-=HALF*2;const a=Math.PI-s/r;return [r*Math.cos(a),HALF+r*Math.sin(a)];
}
// The runner travels in metres (so a bend is no faster than a straight).
// A cubic ease-out sweeps 58% of the distance in Q1, then 30%, 11%, 2%.
// Scale the sweep with actual distance. Typical weekly runs show every lap, with a long but bounded animation.
export function trackDuration(distance:number){
 return Math.min(10000,600+1200*Math.sqrt(Math.max(0,distance)/800));
}
export function trackMotion(start:number,target:number,elapsedMs:number){
 const distance=target-start;
 const duration=trackDuration(distance);
 if(distance<=0||elapsedMs>=duration)return {position:target,done:true};
 const t=Math.max(0,elapsedMs)/duration;
 return {position:start+distance*(1-(1-t)**3),done:false};
}
