import { describe,it,expect } from "vitest";
import {shoeMatte} from "../src/shoeMatte";
const W=96,H=64;
function make(bg=255,fg=60){
  const d=new Uint8ClampedArray(W*H*4);
  for(let y=0;y<H;y++)for(let x=0;x<W;x++){const j=(y*W+x)*4;let v=bg;
    if(x>=14&&x<82&&y>=22&&y<49)v=fg;
    if(x>=32&&x<55&&y>=28&&y<38)v=255;
    d.set([v,v,v,255],j);
  } return d;
}
describe("local shoe display matte",()=>{
 for(const bg of [255,235,215])it("removes only the surrounding "+bg+" backdrop",()=>{
   const s=make(bg),copy=s.slice(),r=shoeMatte(s,W,H)!;
   expect(r).not.toBeNull();expect(r.pixels[3]).toBe(0);
   expect(r.pixels[(32*W+40)*4+3]).toBe(255);expect(s).toEqual(copy);
   expect(r.bounds.x).toBeLessThan(14);expect(r.bounds.right).toBeGreaterThan(81);
 });
 it("keeps the white body inside a white shoe's outline",()=>{
  const s=make();for(let y=23;y<48;y++)for(let x=15;x<81;x++)s.set([255,255,255,255],4*(y*W+x));
  expect(shoeMatte(s,W,H)!.pixels[4*(32*W+40)+3]).toBe(255);
 });
 it("requires clear foreground when near-white shoes blend in",()=>expect(shoeMatte(make(255,250),W,H)).toBeNull());
 it("rejects a touching silhouette",()=>{const s=make();for(let x=0;x<15;x++)for(let y=26;y<40;y++)s.set([40,40,40,255],4*(y*W+x));expect(shoeMatte(s,W,H)).toBeNull();});
 it("keeps already-transparent and dark-background photos",()=>{const s=make();s[3]=0;expect(shoeMatte(s,W,H)).toBeNull();expect(shoeMatte(make(18),W,H)).toBeNull();});
 it("tolerates tiny detached light studio artifacts without touching the source",()=>{
   const s=make();s.set([243,243,243,255],4*(W+0));s.set([240,240,240,255],4*(W*5+2));
   const original=s.slice(),r=shoeMatte(s,W,H)!;
   expect(r).not.toBeNull();expect(r.pixels[4*(W+0)+3]).toBe(0);
   expect(r.pixels[4*(32*W+40)+3]).toBe(255);expect(s).toEqual(original);
 });
 it("allows isolated borderline tones only with a dominant intact subject",()=>{
   const s=make(255,160),p=4*(W*4+4);
   s.set([222,222,222,255],p);
   const before=s.slice(),m=shoeMatte(s,W,H);
   expect(m).not.toBeNull();expect(m!.pixels[p+3]).toBe(0);
   expect(m!.pixels[4*(32*W+40)+3]).toBe(255);
   expect(m!.pixels[4*(48*W+50)+3]).toBe(255);
   expect(s).toEqual(before);
 });
 it("retains low contrast or substantial detached content outside the noise budget",()=>{
   const s=make();for(let k=0;k<4;k++)s.set([220,220,220,255],4*(W*4+4+k));
   expect(shoeMatte(s,W,H)).toBeNull();
 });
 it("retains an original when detached strong content is present",()=>{
   const s=make();s.set([110,110,110,255],4*(W*4+4));expect(shoeMatte(s,W,H)).toBeNull();
 });
 it("rejects complex borders, invalid data and over-budget inputs",()=>{const s=make();for(let x=0;x<W;x+=2)s[x*4]=40;
  expect(shoeMatte(s,W,H)).toBeNull();expect(shoeMatte(s,0,0)).toBeNull();expect(shoeMatte(s,10000,10000)).toBeNull();});
});