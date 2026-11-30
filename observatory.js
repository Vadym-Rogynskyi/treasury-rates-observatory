const $ = selector => document.querySelector(selector);
const series = [
  ['Treasury Bills', 'Bills', '#e3fa74'],
  ['Treasury Notes', 'Notes', '#75e7bb'],
  ['Treasury Bonds', 'Bonds', '#6db9f3'],
  ['Treasury Inflation-Protected Securities (TIPS)', 'TIPS', '#bdabfa'],
  ['Treasury Floating Rate Notes (FRN)', 'Floating-rate notes', '#f5ad82'],
];
const endpoint = new URL('https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates');
endpoint.search = new URLSearchParams({
  fields: 'record_date,security_desc,avg_interest_rate_amt',
  filter: 'security_type_desc:eq:Marketable',
  sort: '-record_date', 'page[size]': '350',
}).toString();

const canvas = $('#chart'), ctx = canvas.getContext('2d'), plot = $('#plot'), tooltip = $('#tooltip');
const slider = $('#month'), reduced = matchMedia('(prefers-reduced-motion: reduce)');
const dateFull = new Intl.DateTimeFormat('en-US', {month:'long', year:'numeric', timeZone:'UTC'});
const dateShort = new Intl.DateTimeFormat('en-US', {month:'short', year:'2-digit', timeZone:'UTC'});
const monthName = (key, fmt = dateFull) => fmt.format(new Date(key + '-01T00:00:00Z'));
const rateLabel = o => o ? `${o.raw}%` : '—';
const cacheKey = 'treasury-observatory-fiscaldata-v2';
const home = {yaw:-.30, tilt:.73, zoom:1};
let camera = {...home}, mode = '3d', data = [], visible = [], displayCount = 36, selection = null;
let selected = 0, orbiting = false, frame = 0, renderedAt = 0, dirty = true, w = 0, h = 0;
let hotspots = [], over = null, drag = null, loading = false;
const last = () => visible.length - 1;
const ordinal = key => Number(key.slice(0, 4)) * 12 + Number(key.slice(5)) - 1;
const monthKey = n => `${Math.floor(n / 12)}-${String(n % 12 + 1).padStart(2, '0')}`;

const rateButtons = series.map(([full, short, color], index) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'rate';
  button.title = full;
  button.style.setProperty('--series', color);
  button.innerHTML = `<span class="swatch" aria-hidden="true"></span><span>${short}</span><strong>—</strong>`;
  button.setAttribute('aria-pressed', 'false');
  button.disabled = true;
  button.addEventListener('click', () => { selection = selection === index ? null : index; hideTooltip(); updateReadout(); });
  $('#rates').append(button);
  return button;
});

function normalize(rows) {
  if (!Array.isArray(rows)) throw new Error('Invalid FiscalData response');
  const entries = new Map();
  for (const row of rows) {
    const i = series.findIndex(s => s[0] === row.security_desc);
    if (i < 0 || !/^\d{4}-(0[1-9]|1[0-2])-\d\d$/.test(row.record_date)) continue;
    const raw = String(row.avg_interest_rate_amt ?? '');
    if (!/^-?\d{1,3}(?:\.\d{1,8})?$/.test(raw)) continue;
    const key = row.record_date.slice(0, 7);
    if (!entries.has(key)) entries.set(key, {key, date:row.record_date, values:Array(5).fill(null)});
    const month = entries.get(key);
    if (month.date !== row.record_date || (month.values[i] && month.values[i].raw !== raw)) throw new Error('Conflicting reporting records');
    month.values[i] = {raw, n:Number(raw)};
  }
  const keys = [...entries.keys()].sort();
  if (!keys.length) throw new Error('No qualifying FiscalData observations');
  const end = ordinal(keys.at(-1));
  const count = Math.min(36, end - ordinal(keys[0]) + 1);
  return Array.from({length:count}, (_, i) => {
    const key = monthKey(end - count + 1 + i);
    return entries.get(key) ?? {key, date:null, values:Array(5).fill(null)};
  });
}

function setStatus(message, state) {
  $('#status').textContent = message;
  $('#dot').dataset.state = state;
}

function loadWindow(keep = null) {
  visible = data.slice(-displayCount);
  const index = visible.findIndex(o => o.key === keep);
  selected = index < 0 ? Math.max(0, last()) : index;
  slider.disabled = visible.length < 2;
  slider.max = Math.max(0, last());
  if (visible.length) {
    $('#start').textContent = monthName(visible[0].key, dateShort);
    $('#end').textContent = monthName(visible.at(-1).key, dateShort);
    $('#plot-message').hidden = true;
    $('#csv').disabled = false;
  }
  hideTooltip();
  updateReadout();
}

function updateReadout() {
  const month = visible[selected];
  if (month) {
    $('#date-label').textContent = selected === last() ? 'Latest reporting month' : 'Selected reporting month';
    $('#date-heading').textContent = monthName(month.key);
    slider.value = selected;
    slider.setAttribute('aria-valuetext', monthName(month.key));
  }
  rateButtons.forEach((button, i) => {
    button.disabled = !month;
    button.setAttribute('aria-pressed', String(selection === i));
    button.querySelector('strong').textContent = rateLabel(month?.values[i]);
  });
  const delta = $('#delta');
  if (selection === null) delta.textContent = 'Select a security to see its change from the previous month.';
  else {
    const current = month?.values[selection];
    const prior = month && data[data.findIndex(o => o.key === month.key) - 1]?.values[selection];
    if (!current || !prior) delta.textContent = 'A month-over-month change is unavailable for this selection.';
    else {
      const change = Math.round((current.n - prior.n) * 1000000) / 10000;
      const number = new Intl.NumberFormat('en-US', {signDisplay:'exceptZero', maximumFractionDigits:4}).format(change);
      const b = document.createElement('b');
      b.textContent = number + ' bps';
      delta.replaceChildren(b, ' from the previous month');
    }
  }
  invalidate();
}

async function refresh() {
  if (loading) return;
  loading = true;
  $('#refresh').disabled = true;
  setStatus('Checking U.S. Treasury FiscalData…', 'loading');
  try {
    const response = await fetch(endpoint, {signal:AbortSignal.timeout(15000), cache:'no-store'});
    if (!response.ok) throw new Error('FiscalData returned ' + response.status);
    const {data:rows} = await response.json();
    const next = normalize(rows);
    const keep = selected === last() ? null : visible[selected]?.key;
    data = next;
    loadWindow(keep);
    try { localStorage.setItem(cacheKey, JSON.stringify(rows)); } catch { /* Browser storage is optional. */ }
    const clock = new Intl.DateTimeFormat('en-US',{hour:'numeric',minute:'2-digit',timeZoneName:'short'});
    setStatus('Official Treasury feed · checked ' + clock.format(new Date()), 'live');
  } catch {
    setStatus(data.length ? 'Refresh failed · showing last verified data' : 'Treasury feed unavailable · try Refresh', 'error');
    if (!data.length) $('#plot-message').textContent = 'Treasury data could not be loaded. Use Refresh to try again.';
  } finally {
    loading = false;
    $('#refresh').disabled = false;
  }
}

function invalidate() {
  dirty = true;
  if (!frame) frame = requestAnimationFrame(drawFrame);
}
function drawFrame(time) {
  frame = 0;
  if (orbiting && visible.length && !document.hidden) {
    camera.yaw -= Math.min(35, renderedAt ? time - renderedAt : 16) * .00015;
    dirty = true;
  }
  renderedAt = time;
  if (dirty && w && h) draw();
  dirty = false;
  if (orbiting && visible.length && !document.hidden) frame = requestAnimationFrame(drawFrame);
}
function size() {
  const rect = canvas.getBoundingClientRect();
  w = rect.width; h = rect.height;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  hideTooltip();
  invalidate();
}
function line(a, b, color, width = 1) {
  ctx.beginPath(); ctx.moveTo(a.x,a.y); ctx.lineTo(b.x,b.y);
  ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke();
}
function poly(points, fill, stroke, lineWidth = .6) {
  ctx.beginPath();
  points.forEach(({x,y}, i) => i ? ctx.lineTo(x,y) : ctx.moveTo(x,y));
  ctx.closePath();
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.lineWidth = lineWidth; ctx.strokeStyle = stroke; ctx.stroke(); }
}
function text(label, x, y, color = '#b3cbbc', size = 11, align = 'center') {
  ctx.font = `500 ${size}px "IBM Plex Mono",monospace`; ctx.textAlign = align; ctx.textBaseline = 'middle';
  ctx.fillStyle = color; ctx.fillText(label,x,y);
}
function scaleInfo() {
  const numbers = visible.flatMap(o => o.values.filter(Boolean).map(o => o.n));
  return {lo:Math.min(0, Math.floor(Math.min(...numbers, 0))), hi:Math.max(1, Math.ceil(Math.max(...numbers, 0)))};
}
function draw() {
  ctx.clearRect(0,0,w,h); hotspots = [];
  if (!visible.length) return;
  mode === '3d' ? draw3D() : draw2D();
}
const floorZ = 4.15;
const depthOrder = [1, 3, 2, 0, 4];
const zOf = i => (2 - depthOrder[i]) * 1.77;
const xOf = i => last() ? -7.15 + 14.30 * i / last() : 0;
const shade = (hex, factor) => {
  const rgb = hex.match(/\w\w/g).map(s => parseInt(s,16));
  return 'rgb(' + rgb.map(c=>Math.round(Math.min(255,c * factor))).join(',') + ')';
};
const subdued = series.map(s => ['#243e3b', shade(s[2], .87), shade(s[2], .58), shade(s[2], 1.16)]);

function draw3D() {
  const {lo,hi} = scaleInfo(), compact = w < 520;
  const cs = Math.cos(camera.yaw), sn = Math.sin(camera.yaw), ct = Math.cos(camera.tilt), st = Math.sin(camera.tilt);
  const sc = Math.min(w / (compact ? 20.8 : 19.0), h / 12.6) * camera.zoom;
  const yOf = v => v * (4.45 / (hi-lo));
  function project(x,y,z) {
    const u = x*cs - z*sn, d = x*sn + z*cs, v = y*ct - d*st, depth = y*st + d*ct;
    const focal = 27 / (27 - depth);
    return {x:w*.50 + u*sc*focal, y:h*.59 - v*sc*focal, d:depth};
  }
  const left = -7.64, right = 7.64;
  const floor = (x,z) => project(x,0,z);
  poly([floor(left,floorZ),floor(right,floorZ),floor(right,-floorZ),floor(left,-floorZ)], '#1a36333b','#5d817373');
  const step = (right-left)/36;
  for (let i=0; i<=36; i++) line(floor(left+step*i,-floorZ),floor(left+step*i,floorZ),i%6?'#72a29322':'#72a29355');
  for (let i=0; i<=10; i++) {
    const z = -floorZ + i*floorZ/5;
    line(floor(left,z),floor(right,z),i%2?'#71a49425':'#71a49445');
  }
  const xSel = xOf(selected), column = Math.min(.39, 5.2 / visible.length);
  poly([floor(xSel-column*1.4,-floorZ),floor(xSel+column*1.4,-floorZ),floor(xSel+column*1.4,floorZ),floor(xSel-column*1.4,floorZ)], '#ddfc7150', '#e3fa7488');
  for (let v=lo; v<=hi; v+=hi-lo>7?2:1) {
    const p = project(left,yOf(v),floorZ), b = project(left,yOf(v),-floorZ);
    line(p,b,v===0?'#9cb5a378':'#87b6a439');
    if (!compact || v%2===0 || v===hi) text(`${v}%`, p.x-7,p.y,'#b1c9bb',compact?9:10,'right');
  }
  line(project(left,yOf(lo),floorZ),project(left,yOf(hi),floorZ),'#a5c1b280');
  for(let j=0;j<series.length;j++) {
    const z=zOf(j), a=floor(left,z), b=floor(right,z);
    line(a,b,series[j][2]+'37',1.4);
  }
  const faces = [];
  const faceDefs = [
    [[1,0,0],[1,2,6,5],1], [[-1,0,0],[0,4,7,3],1],
    [[0,0,1],[2,3,7,6],2], [[0,0,-1],[0,1,5,4],2],
    [[0,1,0],[4,5,6,7],3], [[0,-1,0],[0,3,2,1],3],
  ];
  visible.forEach((month,i) => month.values.forEach((o,j) => {
    if (!o) return;
    const x = xOf(i), z = zOf(j), a = column, b = .31, from = Math.min(0,yOf(o.n)), to = Math.max(.012,yOf(o.n));
    const pts = [[x-a,from,z-b],[x+a,from,z-b],[x+a,from,z+b],[x-a,from,z+b],[x-a,to,z-b],[x+a,to,z-b],[x+a,to,z+b],[x-a,to,z+b]].map(v=>project(...v));
    const hit = {i,j};
    const highlight = over?.i===i && over?.j===j;
    for (const [[nx,ny,nz],ids,tone] of faceDefs) {
      if (nx*sn*ct + ny*st + nz*cs*ct <= .0001) continue;
      const ps = ids.map(k=>pts[k]), depth = ps.reduce((d,p)=>d+p.d,0)/4;
      const dim = selection !== null && selection !== j && !highlight;
      const base = subdued[j][dim ? 0 : tone];
      const edge = highlight ? '#fffedf' : i===selected && !dim ? '#f1fac8bd' : '#0b272d42';
      faces.push({ps,depth,color:highlight?'#f1f8bf':base,edge,hit});
    }
    if (i===selected && (selection===null || selection===j)) {
      const p = project(x,yOf(o.n)+.035,z);
      if (Math.abs(camera.yaw-home.yaw)<.24) faces.push({ps:null,depth:p.d+.015,p,color:series[j][2]});
    }
  }));
  faces.sort((a,b)=>a.depth-b.depth);
  for (const f of faces) {
    if (!f.ps) {
      ctx.beginPath(); ctx.arc(f.p.x,f.p.y,compact?1.6:2.4,0,Math.PI*2); ctx.fillStyle = '#fbffeb'; ctx.fill();
    } else {
      poly(f.ps,f.color,f.edge); hotspots.push(f);
    }
  }
  const labels = [...new Set(compact ? [0,Math.round(last()/2),last()] : [0,Math.round(last()/3),Math.round(2*last()/3),last()])];
  labels.forEach(i => {
    const p = floor(xOf(i),floorZ+.43);
    text(monthName(visible[i].key,dateShort),p.x,p.y+9,i===selected?'#e3fa74':'#bdcebf',compact?9:11);
  });
}

function draw2D() {
  const {lo,hi} = scaleInfo();
  const x0 = w < 520 ? 37 : 57, x1 = w-26, y0 = 66, y1 = h-49;
  const X = i => x0+(last() ? i/last() : .5)*(x1-x0), Y = n => y1-(n-lo)/(hi-lo)*(y1-y0);
  for(let v=lo;v<=hi;v+=hi-lo>7?2:1) {
    const y = Y(v);
    line({x:x0,y},{x:x1,y},'#809b8a40'); text(`${v}%`,x0-8,y,'#b6caba',11,'right');
  }
  const ticks = w<520 ? 3 : 6;
  for(let n=0;n<=ticks;n++) {
    const i = Math.round(last()*n/ticks);
    if (n && i===Math.round(last()*(n-1)/ticks)) continue;
    const x = X(i);
    line({x,y:y0},{x,y:y1},'#809b8a26');
    text(monthName(visible[i].key,dateShort),x,y1+21,'#b6caba',w<520?9:10);
  }
  line({x:X(selected),y:y0},{x:X(selected),y:y1},'#e3fa7490');
  for(const j of [0,1,2,3,4].sort((a,b)=>Number(a===selection)-Number(b===selection))) {
    const color = series[j][2], dim = selection!==null && selection!==j;
    let prior=null;
    visible.forEach((month,i)=>{
      const o=month.values[j], p=o&&{x:X(i),y:Y(o.n)};
      if (p && prior) line(prior,p,dim?shade(color,.48):color,j===selection?2.6:1.7);
      if (p) {
        const active = (i===selected&&!dim) || (over?.i===i&&over?.j===j);
        ctx.beginPath(); ctx.arc(p.x,p.y,active?4:1.6,0,Math.PI*2);
        ctx.fillStyle = dim?shade(color,.55):color; ctx.fill();
        if (active) { ctx.strokeStyle = '#eff8e0'; ctx.lineWidth=1.15; ctx.stroke(); }
        hotspots.push({p,hit:{i,j}});
      }
      prior=p;
    });
  }
}

function pointIn(poly,x,y) {
  let inside=false;
  for(let i=0,j=poly.length-1;i<poly.length;j=i++) {
    const a=poly[i], b=poly[j];
    if ((a.y>y)!==(b.y>y) && x<(b.x-a.x)*(y-a.y)/(b.y-a.y)+a.x) inside=!inside;
  }
  return inside;
}
function pick(x,y) {
  if (mode==='3d') return hotspots.findLast(f=>pointIn(f.ps,x,y))?.hit;
  let result, min=18;
  for (const f of hotspots) {
    const d=Math.hypot(f.p.x-x,f.p.y-y);
    if (d<min) { min=d; result=f.hit; }
  }
  return result;
}
function hideTooltip() {
  const wasOver=!!over;
  over=null; tooltip.hidden=true;
  if(wasOver) invalidate();
}
function showTooltip(hit,x,y) {
  if(!hit) { hideTooltip(); return; }
  if(!over || over.i!==hit.i || over.j!==hit.j) {
    const label=document.createElement('span'), value=document.createElement('strong');
    label.textContent=`${series[hit.j][1]} · ${monthName(visible[hit.i].key,dateShort)}`;
    value.textContent=rateLabel(visible[hit.i].values[hit.j]);
    tooltip.replaceChildren(label,value);
    over=hit; invalidate();
  }
  tooltip.hidden=false;
  tooltip.style.left=`${Math.max(4, Math.min(w-tooltip.offsetWidth-6,x+12))}px`;
  tooltip.style.top=`${Math.max(4, Math.min(h-tooltip.offsetHeight-5,y+12))}px`;
}
function pointer(e) {
  const r=canvas.getBoundingClientRect();
  return [e.clientX-r.left,e.clientY-r.top];
}
function setOrbit(active) {
  orbiting=active;
  $('#orbit').setAttribute('aria-pressed',String(active));
  hideTooltip(); invalidate();
}
canvas.addEventListener('pointerdown', e=>{
  if(e.button!==0 || !visible.length) return;
  drag={id:e.pointerId,x:e.clientX,y:e.clientY, yaw:camera.yaw,tilt:camera.tilt,moved:false,touch:e.pointerType==='touch'};
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', e=>{
  if(drag?.id===e.pointerId && mode==='3d') {
    const dx=e.clientX-drag.x, dy=e.clientY-drag.y;
    if(drag.moved || Math.hypot(dx,dy)>4) {
      if(!drag.moved) setOrbit(false);
      drag.moved=true;
      camera.yaw=drag.yaw+dx*.006;
      camera.tilt=Math.max(.22,Math.min(1.26,drag.tilt+(drag.touch?0:dy*.005)));
      invalidate(); return;
    }
  }
  if(e.pointerType==='mouse' && !orbiting) { const [x,y]=pointer(e); showTooltip(pick(x,y),x,y); }
});
canvas.addEventListener('pointerup',e=>{
  if(drag?.id!==e.pointerId) return;
  if(!drag.moved && Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<8) {
    const [x,y]=pointer(e), hit=pick(x,y);
    if(hit) {setOrbit(false);selected=hit.i;selection=hit.j;updateReadout();showTooltip(hit,x,y);}
  }
  drag=null;
});
canvas.addEventListener('pointercancel',()=>{drag=null;hideTooltip();});
canvas.addEventListener('pointerleave',hideTooltip);
canvas.addEventListener('wheel',e=>{
  if(mode!=='3d' || !visible.length || e.ctrlKey || e.metaKey) return;
  if(e.deltaY) {
    const target=Math.min(1.52,Math.max(.70,camera.zoom*Math.exp(-e.deltaY*.0016)));
    if(target===camera.zoom) return;
    e.preventDefault(); camera.zoom=target; hideTooltip(); invalidate();
  }
},{passive:false});

slider.addEventListener('input',()=>{selected=Number(slider.value);hideTooltip();updateReadout();});
$('#refresh').addEventListener('click',refresh);
$('#orbit').addEventListener('click',()=>setOrbit(!orbiting));
$('#reset').addEventListener('click',()=>{camera={...home};setOrbit(false);});
document.querySelectorAll('button[data-mode]').forEach(button=>button.addEventListener('click',()=>{
  mode=button.dataset.mode; plot.dataset.mode=mode;
  document.querySelectorAll('button[data-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b===button)));
  $('#camera').hidden=mode==='2d';
  $('#chart-hint').textContent=mode==='2d'?'Select a point to inspect':'Drag to orbit · scroll to zoom';
  canvas.setAttribute('aria-label',`${mode==='2d'?'Two':'Three'}-dimensional chart of monthly average Treasury interest rates. Use the month slider and series buttons for exact values.`);
  setOrbit(false);
}));
document.querySelectorAll('button[data-window]').forEach(button=>button.addEventListener('click',()=>{
  displayCount=Number(button.dataset.window);
  document.querySelectorAll('button[data-window]').forEach(b=>b.setAttribute('aria-pressed',String(b===button)));
  loadWindow(visible[selected]?.key);
}));
$('#csv').addEventListener('click',()=>{
  const quote=s=>`"${String(s).replaceAll('"','""')}"`;
  const contents=['reporting_month,record_date,security_type,average_interest_rate_percent'];
  for(const month of visible) month.values.forEach((o,i)=>{if(o) contents.push([month.key,month.date,quote(series[i][0]),o.raw].join(','));});
  const url=URL.createObjectURL(new Blob([contents.join('\r\n')+'\r\n'],{type:'text/csv;charset=utf-8'}));
  const a=document.createElement('a');
  a.href=url; a.download=`treasury-rates-${visible[0].key}_to_${visible.at(-1).key}.csv`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
});
document.addEventListener('visibilitychange',()=>{ if(!document.hidden) invalidate(); });
reduced.addEventListener('change',e=>{if(e.matches)setOrbit(false);});
new ResizeObserver(size).observe(canvas);
document.fonts.ready.then(invalidate);
try {
  const cached=localStorage.getItem(cacheKey);
  if(cached) {data=normalize(JSON.parse(cached));loadWindow();}
} catch { /* Initial access must work even when storage is blocked. */ }
refresh();
setInterval(refresh,6*60*60*1000);
