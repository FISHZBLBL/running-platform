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