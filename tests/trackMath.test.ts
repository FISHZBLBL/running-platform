import {describe,it,expect} from 'vitest';
import {meters,lapLabel,shiftDate,stadiumPoint,trackMotion} from '../src/trackMath';
describe('recorded distance to equivalent track laps',()=>{it('handles fractional laps, numerical noise and empty runs',()=>{expect(lapLabel(meters(24))).toBe('60');expect(lapLabel(meters(.1+.2))).toBe('0.75');expect(meters(NaN)).toBe(0);expect(meters(-1)).toBe(0);});it('crosses the finish at each exact 400m and follows a continuous stadium',()=>{expect(stadiumPoint(0)).toEqual(stadiumPoint(1));for(let i=0;i<100;i++){const a=stadiumPoint(i/100),b=stadiumPoint((i+1)/100);expect(Math.hypot(a[0]-b[0],a[1]-b[1])).toBeLessThan(12);}});it('uses calendar days when crossing month and year',()=>{expect(shiftDate('2027-01-02',-7)).toBe('2026-12-26');});});
describe('Fitness-style track sweep',()=>{
 it('runs fastest at first and decelerates without overshooting',()=>{
   const checkpoints=[0,450,900,1350,1800].map(t=>trackMotion(2220,3020,t).position);
   const travel=checkpoints.slice(1).map((n,i)=>n-checkpoints[i]);
   expect(travel).toEqual([462.5,237.5,87.5,12.5]);
   for(let t=0;t<=1850;t+=16)expect(trackMotion(2220,3020,t).position).toBeLessThanOrEqual(3020);
   expect(trackMotion(2220,3020,1800)).toEqual({position:3020,done:true});
   expect(lapLabel(checkpoints[4])).toBe('7.55');
 });
 it('handles empty tracks, small updates, long totals and late frames',()=>{
   expect(trackMotion(0,0,0)).toEqual({position:0,done:true});
   expect(trackMotion(200,201,900)).toEqual({position:201,done:true});
   expect(trackMotion(399200,400000,-1)).toEqual({position:399200,done:false});
   expect(trackMotion(399200,400000,8000)).toEqual({position:400000,done:true});
 });
});
