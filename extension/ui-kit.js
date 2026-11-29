/* Review Link の UI 部品（デザインシステム ds.css の見た目で動く部分）。外部のライブラリなし。
   部品：モーダル（確認）・トースト・ドロワー（ハンバーガーメニュー）・パンくず・カルーセル・アコーディオン・ラジオ（区切り）・
   プルダウン・オートコンプリート・プルトゥリフレッシュ・数字のカウントアップ・ドーナツ図と帯グラフ（インフォグラフィック）
   決まり：中の文字は textContent だけで入れる（HTML として読まない）。キーボードで操作でき、読み上げにも状態が伝わる。
   「動きを減らす」設定のときは動かさない */
(function(root){
'use strict';
const reduce=()=>root.matchMedia&&root.matchMedia('(prefers-reduced-motion: reduce)').matches;
const E=(tag,props={},...kids)=>{const e=Object.assign(document.createElement(tag),props);for(const [k,v] of Object.entries(props))if(k.startsWith('aria-')||k==='role'||k.startsWith('data-'))e.setAttribute(k,v);e.append(...kids.filter(k=>k!==null&&k!==undefined&&k!==false));return e;};
let uid=0;const id=p=>`${p}-${++uid}`;

/* ---------- モーダル（確認）。window.confirm の代わり。Promise<boolean> ---------- */
function modal({title,body,ok='OK',cancel='やめる',tone='primary',details=[]}){
 return new Promise(res=>{
  document.querySelectorAll('dialog.ui-modal').forEach(d=>{d.close();d.remove();});   // 重ねて出さない
  const dlg=E('dialog',{className:'ui-modal','aria-labelledby':''});const tid=id('m');let settled=false;
  const done=v=>{if(settled)return;settled=true;dlg.querySelectorAll('button').forEach(b=>b.disabled=true);dlg.classList.add('is-leaving');setTimeout(()=>{dlg.close();dlg.remove();res(v);},reduce()?0:160);};
  dlg.append(E('h2',{className:'ui-modal__title',id:tid,textContent:title}),
   body?E('p',{className:'ui-modal__body',textContent:body}):null,
   details.length?E('dl',{className:'ui-modal__dl'},...details.flatMap(([k,v])=>[E('dt',{textContent:k}),E('dd',{textContent:v})])):null,
   E('div',{className:'ui-modal__actions'},E('button',{className:'ds-btn',id:'modalCancel',type:'button',textContent:cancel,onclick:()=>done(false)}),
    E('button',{className:'ds-btn ds-btn--'+tone,id:'modalOk',type:'button',textContent:ok,onclick:()=>done(true)})));
  dlg.setAttribute('aria-labelledby',tid);
  dlg.addEventListener('cancel',e=>{e.preventDefault();done(false);});
  document.body.append(dlg);dlg.showModal();dlg.querySelector('#modalOk').focus();
 });
}
/* ---------- トースト（短いお知らせ） ---------- */
function toast(text,tone='ok'){
 let box=document.getElementById('ui-toasts');if(!box){box=E('div',{id:'ui-toasts',className:'ui-toasts',role:'status','aria-live':'polite'});document.body.append(box);}
 const t=E('div',{className:'ui-toast ui-toast--'+tone,textContent:text});box.append(t);
 setTimeout(()=>{t.classList.add('is-leaving');setTimeout(()=>t.remove(),300);},3200);
}
/* ---------- ドロワー（ハンバーガーメニュー） ---------- */
function hamburger(items){
 const pid=id('drawer');
 const btn=E('button',{className:'ui-burger',type:'button','aria-label':'メニュー','aria-expanded':'false','aria-controls':pid},E('span'),E('span'),E('span'));
 const nav=E('nav',{className:'ui-drawer',id:pid,'aria-label':'メニュー'},E('div',{className:'ui-drawer__head',textContent:'メニュー'}),
  ...items.map(it=>E('button',{className:'ui-drawer__item',type:'button',onclick:()=>{close();it.run();}},E('span',{className:'ui-drawer__ic',textContent:it.icon||'•'}),E('span',{textContent:it.label}),it.badge?E('span',{className:'ds-badge ds-badge--primary',textContent:it.badge}):null)));
 const veil=E('div',{className:'ui-veil',onclick:()=>close()});
 let timer=null;
 const open=()=>{clearTimeout(timer);document.body.append(veil,nav);requestAnimationFrame(()=>{nav.classList.add('is-open');veil.classList.add('is-open');});btn.setAttribute('aria-expanded','true');btn.classList.add('is-open');nav.querySelector('button')?.focus();};
 const close=()=>{nav.classList.remove('is-open');veil.classList.remove('is-open');btn.setAttribute('aria-expanded','false');btn.classList.remove('is-open');timer=setTimeout(()=>{nav.remove();veil.remove();},reduce()?0:250);btn.focus();};
 nav.addEventListener('keydown',e=>{
  if(e.key==='Escape'){close();btn.focus();return;}
  if(e.key==='Tab'){   // 開いている間は、メニューの中だけを回る
   const b=[...nav.querySelectorAll('button')];if(!b.length)return;const k=b.indexOf(document.activeElement);
   e.preventDefault();b[(k+(e.shiftKey?-1:1)+b.length)%b.length].focus();
  }
 });
 btn.onclick=()=>btn.classList.contains('is-open')?close():open();
 return btn;
}
/* ---------- パンくずリスト ---------- */
function breadcrumbs(parts){
 return E('nav',{className:'ui-crumbs','aria-label':'いまの場所'},E('ol',{},...parts.map((p,i)=>E('li',{},i===parts.length-1?E('span',{'aria-current':'page',textContent:p.label}):p.run?E('button',{type:'button',className:'ui-crumbs__link',textContent:p.label,onclick:p.run}):E('span',{textContent:p.label})))));
}
/* ---------- カルーセル（横に送る）。items:[{node, caption}] ---------- */
function carousel(items,{label='一覧'}={}){
 if(!items.length)return E('p',{className:'ds-muted',textContent:'表示するものがありません'});
 let i=0;const track=E('div',{className:'ui-carousel__track'}),dots=E('div',{className:'ui-carousel__dots',role:'tablist'});
 const slides=items.map((it,k)=>E('figure',{className:'ui-carousel__slide','aria-roledescription':'スライド','aria-label':`${k+1} / ${items.length}`},it.node,it.caption?E('figcaption',{textContent:it.caption}):null));
 track.append(...slides);
 const go=n=>{i=(n+items.length)%items.length;track.style.transform=`translateX(${-i*100}%)`;[...dots.children].forEach((d,k)=>{d.setAttribute('aria-selected',String(k===i));d.classList.toggle('is-on',k===i);});live.textContent=`${i+1} / ${items.length}`;};
 items.forEach((_,k)=>dots.append(E('button',{type:'button',role:'tab',className:'ui-carousel__dot','aria-label':`${k+1}枚目`,onclick:()=>go(k)})));
 const live=E('span',{className:'ui-carousel__count','aria-live':'polite'});
 const root=E('section',{className:'ui-carousel','aria-roledescription':'カルーセル','aria-label':label,tabIndex:0},
  E('div',{className:'ui-carousel__viewport'},track),
  E('button',{type:'button',className:'ui-carousel__nav ui-carousel__nav--prev','aria-label':'前へ',textContent:'‹',onclick:()=>go(i-1)}),
  E('button',{type:'button',className:'ui-carousel__nav ui-carousel__nav--next','aria-label':'次へ',textContent:'›',onclick:()=>go(i+1)}),
  E('div',{className:'ui-carousel__foot'},dots,live));
 root.addEventListener('keydown',e=>{if(e.key==='ArrowLeft')go(i-1);if(e.key==='ArrowRight')go(i+1);});
 let sx=null;root.addEventListener('pointerdown',e=>{sx=e.clientX;});root.addEventListener('pointerup',e=>{if(sx!==null&&Math.abs(e.clientX-sx)>40)go(i+(e.clientX<sx?1:-1));sx=null;});
 if(items.length)requestAnimationFrame(()=>go(0));
 return root;
}
/* ---------- アコーディオン（開け閉めが動く details） ---------- */
function accordion({title,sub,open=false,id:aid,onToggle},...body){
 const d=E('details',{className:'ui-acc',open},E('summary',{className:'ui-acc__sum'},E('span',{className:'ui-acc__title',textContent:title}),sub?E('small',{textContent:sub}):null,E('span',{className:'ui-acc__chev','aria-hidden':'true'})),E('div',{className:'ui-acc__body'},...body));
 if(aid)d.id=aid;
 if(onToggle)d.addEventListener('toggle',()=>onToggle(d.open));
 return d;
}
/* ---------- ラジオボタン（区切りの見た目） ---------- */
function radios(name,options,value,onChange,{label}={}){
 const g=E('div',{className:'ui-seg',role:'radiogroup','aria-label':label||name});
 for(const [v,t,n] of options){const rid=id('r');g.append(E('label',{className:'ui-seg__opt',htmlFor:rid},E('input',{type:'radio',name,id:rid,value:v,checked:v===value,onchange:()=>onChange(v)}),E('span',{textContent:t}),n!==undefined?E('b',{className:'ui-seg__n',textContent:String(n)}):null));}
 return g;
}
/* ---------- プルダウンメニュー（メニューボタン） ---------- */
function pulldown(label,items){
 const mid=id('menu'),btn=E('button',{type:'button',className:'ds-btn ui-pd__btn','aria-haspopup':'menu','aria-expanded':'false','aria-controls':mid},E('span',{textContent:label}),E('span',{className:'ui-pd__chev','aria-hidden':'true'}));
 const menu=E('div',{className:'ui-pd__menu',role:'menu',id:mid,hidden:true},...items.map(it=>E('button',{type:'button',role:'menuitem',className:'ui-pd__item'+(it.danger?' is-danger':''),textContent:it.label,onclick:()=>{close();it.run();}})));
 const wrap=E('div',{className:'ui-pd'},btn,menu);
 const close=()=>{menu.hidden=true;btn.setAttribute('aria-expanded','false');document.removeEventListener('click',outside,true);};
 const outside=e=>{if(!wrap.contains(e.target))close();};
 btn.onclick=()=>{if(!menu.hidden)return close();menu.hidden=false;btn.setAttribute('aria-expanded','true');menu.querySelector('button')?.focus();document.addEventListener('click',outside,true);};
 menu.addEventListener('keydown',e=>{const b=[...menu.querySelectorAll('button')],k=b.indexOf(document.activeElement);if(e.key==='ArrowDown'){e.preventDefault();b[(k+1)%b.length].focus();}if(e.key==='ArrowUp'){e.preventDefault();b[(k-1+b.length)%b.length].focus();}if(e.key==='Escape'){close();btn.focus();}});
 return wrap;
}
/* ---------- オートコンプリート（候補を絞り込んで選ぶ）。options:[{id,name,hint}] ---------- */
function autocomplete({placeholder,options,onPick,label}){
 const lid=id('ac'),input=E('input',{type:'text',className:'ui-ac__input',placeholder,role:'combobox','aria-autocomplete':'list','aria-expanded':'false','aria-controls':lid,'aria-label':label||placeholder,autocomplete:'off'});
 const list=E('ul',{className:'ui-ac__list',role:'listbox',id:lid,hidden:true});
 let hits=[],k=-1;
 const norm=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/\s/g,'');
 const draw=()=>{list.replaceChildren(...hits.map((o,j)=>E('li',{role:'option',id:`${lid}-${j}`,className:'ui-ac__opt'+(j===k?' is-active':''),'aria-selected':String(j===k),onmousedown:e=>{e.preventDefault();pick(j);}},
   E('span',{textContent:o.name}),o.hint?E('small',{textContent:o.hint}):null)));list.hidden=!hits.length;input.setAttribute('aria-expanded',String(!!hits.length));if(k>=0)input.setAttribute('aria-activedescendant',`${lid}-${k}`);else input.removeAttribute('aria-activedescendant');};
 const pick=j=>{const o=hits[j];if(!o)return;input.value='';hits=[];k=-1;draw();onPick(o);};
 input.addEventListener('input',()=>{const q=norm(input.value);hits=q?options.filter(o=>norm(o.name).includes(q)||norm(o.hint).includes(q)).slice(0,8):[];k=hits.length?0:-1;draw();});
 input.addEventListener('keydown',e=>{if(e.key==='ArrowDown'&&hits.length){e.preventDefault();k=(k+1)%hits.length;draw();}else if(e.key==='ArrowUp'&&hits.length){e.preventDefault();k=(k-1+hits.length)%hits.length;draw();}else if(e.key==='Enter'&&k>=0){e.preventDefault();pick(k);}else if(e.key==='Escape'){hits=[];draw();}});
 input.addEventListener('blur',()=>setTimeout(()=>{hits=[];draw();},120));
 return E('div',{className:'ui-ac'},input,list);
}
/* ---------- プルトゥリフレッシュ（いちばん上で下に引くと、読み直す） ---------- */
function pullToRefresh(onRefresh){
 const ind=E('div',{className:'ui-ptr','aria-hidden':'true'},E('span',{className:'ui-ptr__spin'}),E('span',{className:'ui-ptr__text',textContent:'引いて freee から読み直す'}));
 document.body.prepend(ind);
 let y0=null,dy=0,busy=false,wheel=0,wt=null;const TH=90,WHEEL=4;   // ホイールは強めに回し続けたときだけ（誤って開かないように）
 const show=d=>{ind.style.transform=`translateY(${Math.min(d,120)-60}px)`;ind.classList.toggle('is-ready',d>=TH);ind.querySelector('.ui-ptr__text').textContent=d>=TH?'離すと読み直します':'引いて freee から読み直す';ind.style.opacity=String(Math.min(1,d/60));};
 const reset=()=>{ind.style.transform='';ind.style.opacity='0';ind.classList.remove('is-ready');};
 const fire=async()=>{if(busy)return;busy=true;ind.classList.add('is-busy');try{await onRefresh();}finally{busy=false;ind.classList.remove('is-busy');reset();}};
 document.addEventListener('pointerdown',e=>{if(window.scrollY<=0&&e.pointerType!=='mouse'){y0=e.clientY;dy=0;}});
 document.addEventListener('pointermove',e=>{if(y0===null)return;dy=e.clientY-y0;if(dy>0)show(dy);});
 document.addEventListener('pointerup',()=>{if(y0===null)return;y0=null;if(dy>=TH)fire();else reset();});
 // マウスのときは、いちばん上でさらに上へ回し続けると引いたことにする
 window.addEventListener('wheel',e=>{if(window.scrollY>0||e.deltaY>=0||busy){wheel=0;return;}wheel+=-e.deltaY;const d=wheel/WHEEL;show(d);clearTimeout(wt);wt=setTimeout(()=>{if(d>=TH)fire();else reset();wheel=0;},260);},{passive:true});
 reset();return ind;
}
/* ---------- 数字のカウントアップ ---------- */
function countUp(el,to,{format=v=>String(v),ms=700,instant=false}={}){
 if(instant||reduce()||!Number.isFinite(to)){el.textContent=format(to);return el;}
 const from=Number(el.dataset.v||0),t0=performance.now();el.dataset.v=String(to);
 const step=t=>{const p=Math.min(1,(t-t0)/ms),e=1-Math.pow(1-p,3);el.textContent=format(Math.round(from+(to-from)*e));if(p<1)requestAnimationFrame(step);};
 requestAnimationFrame(step);return el;
}
/* ---------- インフォグラフィック：ドーナツ図（割合が描かれていく） ---------- */
function donut(parts,{size=150,stroke=18,center,label='内訳',instant=false}={}){
 const NS='http://www.w3.org/2000/svg',r=(size-stroke)/2,c=2*Math.PI*r,total=parts.reduce((s,p)=>s+p.value,0)||1;
 const svg=document.createElementNS(NS,'svg');svg.setAttribute('viewBox',`0 0 ${size} ${size}`);svg.setAttribute('class','ui-donut__svg');svg.setAttribute('role','img');
 svg.setAttribute('aria-label',label+'：'+parts.map(p=>`${p.label} ${p.value}`).join('、'));
 const bg=document.createElementNS(NS,'circle');Object.entries({cx:size/2,cy:size/2,r,fill:'none',stroke:'var(--ds-border)','stroke-width':stroke}).forEach(([k,v])=>bg.setAttribute(k,v));svg.append(bg);
 let off=0;parts.forEach((p,k)=>{if(!p.value)return;const len=c*p.value/total,s=document.createElementNS(NS,'circle');
  Object.entries({cx:size/2,cy:size/2,r,fill:'none',stroke:p.color,'stroke-width':stroke,'stroke-dasharray':`0 ${c}`,'stroke-dashoffset':String(-off),transform:`rotate(-90 ${size/2} ${size/2})`,class:'ui-donut__seg'}).forEach(([a,v])=>s.setAttribute(a,v));
  svg.append(s);const end=`${Math.max(0,len-1.5)} ${c}`;if(instant||reduce())s.setAttribute('stroke-dasharray',end);else setTimeout(()=>s.setAttribute('stroke-dasharray',end),60+k*120);off+=len;});
 const mid=E('div',{className:'ui-donut__center'},center||null);
 const legend=E('ul',{className:'ui-donut__legend'},...parts.map(p=>E('li',{},E('i',{style:`background:${p.color}`}),E('span',{textContent:p.label}),E('b',{textContent:String(p.value)}))));
 return E('div',{className:'ui-donut'},E('div',{className:'ui-donut__ring'},svg,mid),legend);
}
/* ---------- インフォグラフィック：帯グラフ（できた割合が伸びる） ---------- */
function meter(parts,{label='進み具合',instant=false}={}){
 const total=parts.reduce((s,p)=>s+p.value,0)||1;
 const bar=E('div',{className:'ui-meter__bar',role:'img','aria-label':label+'：'+parts.map(p=>`${p.label} ${p.value}`).join('、')},...parts.map(p=>{const w=(100*p.value/total)+'%',seg=E('i',{style:`background:${p.color};width:${instant?w:0}`});if(!instant)setTimeout(()=>{seg.style.width=w;},reduce()?0:80);return seg;}));
 return E('div',{className:'ui-meter'},bar,E('div',{className:'ui-meter__legend'},...parts.map(p=>E('span',{},E('i',{style:`background:${p.color}`}),`${p.label} ${p.value}`))));
}
root.UIKit={modal,toast,hamburger,breadcrumbs,carousel,accordion,radios,pulldown,autocomplete,pullToRefresh,countUp,donut,meter,reduce};
})(typeof self!=='undefined'?self:this);
