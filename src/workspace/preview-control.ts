/**
 * Preview control bridge — a small script injected into every workspace
 * preview page (static route + dev-server proxy). The Workspace UI (parent
 * window) sends `infinibot:preview-cmd` messages; the page answers with
 * `infinibot:preview-result`. This is how the workspace agent's preview_*
 * tools highlight, click, type, scroll, read the DOM / console and take
 * screenshots of what the owner is looking at (gateway → UI tab → iframe).
 */

export const PREVIEW_CMD_TYPE = "infinibot:preview-cmd";
export const PREVIEW_RESULT_TYPE = "infinibot:preview-result";

export const PREVIEW_OPS = [
  "reload",
  "navigate",
  "highlight",
  "clear_highlight",
  "click",
  "type",
  "scroll",
  "screenshot",
  "console",
  "dom",
] as const;
export type PreviewOp = (typeof PREVIEW_OPS)[number];

export function previewControlScript(): string {
  return `<script data-infinibot-preview-control>(function(){
if(window.__IB_PREVIEW_CTRL__)return;window.__IB_PREVIEW_CTRL__=true;
var logs=[];function push(level,args){try{logs.push({level:level,ts:Date.now(),text:Array.prototype.map.call(args,function(a){if(a instanceof Error)return a.stack||a.message;if(typeof a==='object'){try{return JSON.stringify(a)}catch(e){return String(a)}}return String(a)}).join(' ').slice(0,600)});if(logs.length>60)logs.shift();}catch(e){}}
['error','warn'].forEach(function(l){var o=console[l];console[l]=function(){push(l,arguments);return o.apply(console,arguments)}});
window.addEventListener('error',function(e){push('error',[e.message+(e.filename?' ('+e.filename.split('/').pop()+':'+e.lineno+')':'')])});
window.addEventListener('unhandledrejection',function(e){push('error',['Unhandled rejection: '+(e.reason&&e.reason.message||e.reason)])});
var hl=null,hlLabel=null,hlEl=null,hlTimer=0;
function ensureHl(){if(hl)return;var s=document.createElement('style');s.textContent='#__ib_agent_hl{position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #f6c85f;border-radius:6px;box-shadow:0 0 0 4px rgba(246,200,95,.2),0 0 26px rgba(246,200,95,.45);transition:all .18s ease;display:none}#__ib_agent_hl_label{position:fixed;z-index:2147483647;pointer-events:none;padding:4px 10px;border-radius:999px;font:600 12px/1.3 system-ui,sans-serif;color:#1a1405;background:#f6c85f;box-shadow:0 4px 14px rgba(0,0,0,.4);display:none;max-width:280px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}';document.documentElement.appendChild(s);hl=document.createElement('div');hl.id='__ib_agent_hl';hlLabel=document.createElement('div');hlLabel.id='__ib_agent_hl_label';document.documentElement.appendChild(hl);document.documentElement.appendChild(hlLabel);window.addEventListener('scroll',place,true);window.addEventListener('resize',place)}
function place(){if(!hlEl||!hl)return;if(!document.contains(hlEl)){clearHl();return}var r=hlEl.getBoundingClientRect();hl.style.display='block';hl.style.left=(r.left-3)+'px';hl.style.top=(r.top-3)+'px';hl.style.width=(r.width+6)+'px';hl.style.height=(r.height+6)+'px';if(hlLabel.textContent){hlLabel.style.display='block';var above=r.top-hlLabel.offsetHeight-8;hlLabel.style.left=Math.max(8,Math.min(innerWidth-hlLabel.offsetWidth-8,r.left))+'px';hlLabel.style.top=(above>=8?above:Math.min(innerHeight-hlLabel.offsetHeight-8,r.bottom+8))+'px'}else hlLabel.style.display='none'}
function clearHl(){hlEl=null;if(hl){hl.style.display='none';hlLabel.style.display='none'}clearTimeout(hlTimer)}
function find(sel){if(!sel)throw new Error('selector required');var el=null;try{el=document.querySelector(sel)}catch(e){throw new Error('invalid selector: '+sel)}if(!el){var t=String(sel).toLowerCase();var all=document.querySelectorAll('button,a,h1,h2,h3,label,[role=button],input,summary,li,p,span');for(var i=0;i<all.length;i++){if((all[i].textContent||'').trim().toLowerCase()===t){el=all[i];break}}}if(!el)throw new Error('no element matches '+sel);return el}
function showHl(el,label,ms){ensureHl();hlEl=el;hlLabel.textContent=label||'';place();clearTimeout(hlTimer);hlTimer=setTimeout(clearHl,ms||30000)}
function inlineStyles(clone){var css='';try{for(var i=0;i<document.styleSheets.length;i++){try{var rules=document.styleSheets[i].cssRules;for(var j=0;j<rules.length;j++)css+=rules[j].cssText+'\\n'}catch(e){}}}catch(e){}clone.querySelectorAll('link[rel=stylesheet],script').forEach(function(x){x.remove()});var st=document.createElement('style');st.textContent=css;(clone.querySelector('head')||clone).appendChild(st)}
function pageBg(){function bg(el){if(!el)return'';var c=getComputedStyle(el).backgroundColor;var t=document.createElement('canvas').getContext('2d');if(!c||!t)return'';t.fillStyle='#000';t.fillStyle=c;t.fillRect(0,0,1,1);return t.getImageData(0,0,1,1).data[3]>0?c:''}return bg(document.documentElement)||bg(document.body)||'#ffffff'}
function shot(){return new Promise(function(ok,bad){try{var clone=document.documentElement.cloneNode(true);inlineStyles(clone);var src=document.querySelectorAll('canvas'),dst=clone.querySelectorAll('canvas');for(var i=0;i<src.length;i++){try{var im=document.createElement('img');im.src=src[i].toDataURL('image/png');im.style.cssText=src[i].style.cssText;im.width=src[i].width;im.height=src[i].height;if(dst[i]&&dst[i].parentNode)dst[i].parentNode.replaceChild(im,dst[i])}catch(e){}}var w=innerWidth,h=innerHeight,sy=Math.round(scrollY||0),sx=Math.round(scrollX||0),fh=Math.max(h+sy,document.documentElement.scrollHeight||0),fw=Math.max(w+sx,document.documentElement.scrollWidth||0);var xml=new XMLSerializer().serializeToString(clone);var svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'"><foreignObject x="'+(-sx)+'" y="'+(-sy)+'" width="'+fw+'" height="'+fh+'">'+xml+'</foreignObject></svg>';var img=new Image();var done=false;img.onload=function(){done=true;var c=document.createElement('canvas');c.width=w;c.height=h;var g=c.getContext('2d');g.fillStyle=pageBg();g.fillRect(0,0,w,h);g.drawImage(img,0,0);try{ok(c.toDataURL('image/png'))}catch(e){bad(e)}};img.onerror=function(){bad(new Error('snapshot failed'))};setTimeout(function(){if(!done)bad(new Error('snapshot timeout'))},4000);img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg)}catch(e){bad(e)}})}
function describe(el){var r=el.getBoundingClientRect();return{tag:el.tagName.toLowerCase(),id:el.id||undefined,classes:(el.className&&el.className.baseVal===undefined?String(el.className):'').slice(0,120),text:(el.innerText||el.textContent||'').trim().slice(0,400),rect:{x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)}}}
var SK='__ib_scroll_'+location.pathname;try{var sv=sessionStorage.getItem(SK);if(sv){sessionStorage.removeItem(SK);var xy=JSON.parse(sv);var rs=function(){window.scrollTo(xy[0],xy[1])};rs();window.addEventListener('load',rs);setTimeout(rs,250)}}catch(e){}
var ops={
reload:function(){try{sessionStorage.setItem(SK,JSON.stringify([scrollX,scrollY]))}catch(e){}setTimeout(function(){location.reload()},30);return Promise.resolve({reloaded:true})},
highlight:function(a){var el=find(a.selector);el.scrollIntoView({block:'center',behavior:'smooth'});showHl(el,a.label,a.durationMs);return Promise.resolve(describe(el))},
clear_highlight:function(){clearHl();return Promise.resolve({cleared:true})},
click:function(a){var el=find(a.selector);el.scrollIntoView({block:'center'});showHl(el,a.label||'click',2500);el.click();return Promise.resolve(describe(el))},
type:function(a){var el=find(a.selector);el.focus();var proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;var set=Object.getOwnPropertyDescriptor(proto,'value');if(set&&set.set)set.set.call(el,String(a.text==null?'':a.text));else el.value=String(a.text||'');el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));showHl(el,a.label||'type',2500);return Promise.resolve(describe(el))},
scroll:function(a){if(a.selector){var el=find(a.selector);el.scrollIntoView({block:'center',behavior:'smooth'});return Promise.resolve(describe(el))}var y=typeof a.y==='number'?a.y:(a.direction==='up'?-innerHeight*.8:innerHeight*.8);window.scrollBy({top:y,behavior:'smooth'});return Promise.resolve({scrollY:Math.round(scrollY),height:document.documentElement.scrollHeight})},
dom:function(a){if(!a.selector)return Promise.resolve({title:document.title,url:location.pathname,html:document.body.outerHTML.slice(0,6000),text:(document.body.innerText||'').slice(0,1500)});var els=document.querySelectorAll(a.selector);if(!els.length)throw new Error('no element matches '+a.selector);var el=els[0];var cs=getComputedStyle(el);return Promise.resolve({count:els.length,element:describe(el),html:el.outerHTML.slice(0,4000),style:{color:cs.color,background:cs.backgroundColor,font:cs.fontSize+' '+cs.fontFamily.split(',')[0],display:cs.display}})},
console:function(){return Promise.resolve({entries:logs.slice(-30),count:logs.length})},
screenshot:function(){return shot().then(function(d){return{dataUrl:d,width:innerWidth,height:innerHeight}})}
};
window.addEventListener('message',function(e){var m=e.data;if(!m||m.type!=='${PREVIEW_CMD_TYPE}'||e.source!==parent)return;function reply(ok,data,err){parent.postMessage({type:'${PREVIEW_RESULT_TYPE}',id:m.id,ok:ok,data:data,error:err},e.origin)}try{var fn=ops[m.op];if(!fn){reply(false,null,'unsupported op '+m.op);return}fn(m.args||{}).then(function(d){reply(true,d)},function(er){reply(false,null,String(er&&er.message||er))})}catch(er){reply(false,null,String(er&&er.message||er))}});
})();</script>`;
}

/** Inject the control script into an HTML document (after <head>, else prefix). */
export function injectPreviewControl(html: string): string {
  if (html.includes("data-infinibot-preview-control")) return html;
  const script = previewControlScript();
  return /<head[\s>]/i.test(html)
    ? html.replace(/<head([^>]*)>/i, (_m, attrs: string) => `<head${attrs}>${script}`)
    : `${script}${html}`;
}
