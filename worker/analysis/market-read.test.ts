import test from "node:test";
import assert from "node:assert/strict";
import { analyzeStructure, analyzeIndicators } from "./market-read.ts";
test("structure analysis safely reports insufficient candles",()=>assert.equal(analyzeStructure([]).status,"insufficient_data"));
test("indicator analysis safely reports insufficient bars",()=>assert.equal(analyzeIndicators([]).status,"insufficient_data"));
test("FVG events are emitted for a three candle gap",()=>{const c=[];for(let i=0;i<20;i++){const p=100+i;c.push([i*60000,p,p+1,p-1,p+.5,10]);}c[10]=[600000,110,112,109,111,10];c[11]=[660000,112,114,111.5,113,10];c[12]=[720000,113,116,115,115.5,10];const r=analyzeStructure(c);assert.equal(r.status,"ok");assert.ok(r.events.some(e=>e.type==="FVG"),"should detect a three-candle gap");});
test("flat RSI is neutral and SMA50 is withheld when fewer than 50 bars exist",()=>{const c=[];for(let i=0;i<30;i++)c.push([i*60000,10,10.1,9.9,10,100]);const r=analyzeIndicators(c);assert.equal(r.rsi14,50);assert.equal(r.sma50,null);});
