/** Colourful button labels on every page. Only grey or white labels on dark surfaces are recoloured, so buy, sell, danger and selected buttons keep their own colour. */
export const BUTTON_COLORS_JS = `(function(){
"use strict";
var PALETTE=["#22d3ee","#f59e0b","#a78bfa","#34d399","#f472b6","#60a5fa"],queued=false;
function rgb(v){var m=String(v).match(/[\\d.]+/g);return m?m.map(Number):[0,0,0,0]}
function dark(el){for(;el;el=el.parentElement){var s=getComputedStyle(el);if(s.backgroundImage!=="none")return el.tagName!=="BUTTON";var c=rgb(s.backgroundColor);if(c[3]===undefined||c[3]>0.5)return 0.299*c[0]+0.587*c[1]+0.114*c[2]<110}return false}
function paint(){queued=false;document.querySelectorAll("button").forEach(function(b){if(b.dataset.hue){b.style.color="";delete b.dataset.hue}
var c=rgb(getComputedStyle(b).color);if(Math.max(c[0],c[1],c[2])-Math.min(c[0],c[1],c[2])>60||!dark(b))return;
var t=b.textContent.replace(/[0-9()]/g,"").trim(),n=0;for(var i=0;i<t.length;i++)n=(n*31+t.charCodeAt(i))>>>0;b.style.color=PALETTE[n%PALETTE.length];b.dataset.hue="1"})}
function later(){if(!queued){queued=true;requestAnimationFrame(paint)}}
function start(){new MutationObserver(later).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:["class","aria-pressed","aria-selected"]});later()}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",start);else start();
})();`;
