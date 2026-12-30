/* Pattern Lab / Relief + Trim Kits: browser wiring.
 * Pure geometry: TRIM. Lossless slot-preserving export/preview: ReliefExport.
 */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const ROLE_IDS = ['Base','Body','Accent','Recess'];
  const state = {
    kit: null, exported: null, stats: null, selected: null, view: 'assembled',
    palette: [], byCode: {}, activeRole: 'Base', profile: defaultProfile('steppedCornice'),
    overrides: {}, rebuilding: false, pending: false, timer: 0
  };
  const PRESET_KEY = 'chiselmage-relief-presets-v1';
  function defaultProfile(preset) {
    return Array.from({length:16}, (_, y) => {
      if (preset === 'steppedCornice') return +(1 - Math.floor(y / 4) * .22).toFixed(3);
      if (preset === 'cove') return +Math.sqrt(Math.max(0, 1 - (y / 16) ** 2)).toFixed(3);
      if (preset === 'ogee') return +(.5 - .5 * Math.cos(2 * Math.PI * y / 16)).toFixed(3);
      return 1;
    });
  }
  function toast(msg, err) { if (typeof showToast === 'function') showToast(msg, !!err); }
  function roleCode(role) { return $('rlMat' + role).dataset.code; }
  function readSpec() {
    return {
      preset: $('rlPreset').value,
      baseThickness: +$('rlBase').value, reliefHeight: +$('rlDepth').value,
      interpolation: $('rlInterpolation').value, motifSeed: (+$('rlSeed').value || 0) >>> 0,
      eyesore: +$('rlEyesore').value > 0, eyesoreLevel: +$('rlEyesore').value, motifScale: +$('rlScale').value,
      junctionOrnament: $('rlCenterOrnament').checked,
      crossSection: state.profile.slice(), cycle: +$('rlCycle').value,
      run: $('rlRun').value,
      mats: Object.fromEntries(ROLE_IDS.map(r => [r.toLowerCase(), roleCode(r)]))
    };
  }
  function selection() {
    const vertical = $('rlRun').value === 'vertical';
    return {
      topologies: [...document.querySelectorAll('[data-rl-topology]')].filter(x => x.checked && (!vertical || ['straight','cap'].includes(x.dataset.rlTopology))).map(x => x.dataset.rlTopology),
      mounts: [...document.querySelectorAll('[data-rl-mount]')].filter(x => x.checked && (!vertical || !['floor','ceiling'].includes(x.dataset.rlMount))).map(x => x.dataset.rlMount),
      runs: [$('rlRun').value], cycles: [+$('rlCycle').value]
    };
  }
  function exportAdapter(kit) {
    const byId = Object.fromEntries(kit.modules.map(m => [m.id, m]));
    return {
      size: kit.size.slice(), modules: kit.modules,
      placements: kit.placements.map(p => Object.assign({}, p, {module: byId[p.id]})),
      manifest: kit.manifest, codes: kit.modules[0].slotCodes.slice(0,4)
    };
  }
  function oneModule(mod) {
    return { size:[1,1,1], modules:[mod], placements:[{id:mod.id,x:0,y:0,z:0,module:mod}], codes:mod.slotCodes.slice(0,4) };
  }
  function assembledModel(spec) {
    const count = Math.max(4, +$('rlCycle').value), run = $('rlRun').value;
    const placements = [], modules = [];
    for (let phase = 0; phase < count; phase++) {
      const mod = TRIM.buildModule(spec, {topology:'straight',mount:'N',run:run,cycle:+$('rlCycle').value,phase:phase % +$('rlCycle').value});
      modules.push(mod);
      placements.push({id:mod.id + ':' + phase,x:run === 'horizontal' ? phase : 0,y:run === 'vertical' ? phase : 0,z:0,module:mod});
    }
    return {size:run === 'horizontal' ? [count,1,1] : [1,count,1], modules:modules, placements:placements, codes:modules[0].slotCodes.slice(0,4)};
  }
  function colorFor(code) { return (state.byCode[code] && state.byCode[code].color) || '#888888'; }
  function nameFor(code) { return (state.byCode[code] && state.byCode[code].name) || code.replace(/^game:/,''); }
  function colors(clay) {
    const out = {};
    if (state.kit) state.kit.modules[0].slotCodes.forEach((c,i) => { out[i] = clay ? '#b7b1a6' : colorFor(c); });
    return out;
  }
  function showPreview() {
    if (!state.kit) return;
    const selected = state.kit.modules.find(m => m.id === state.selected) || state.kit.modules[0];
    let model = state.view === 'kit' ? state.exported : state.view === 'module' ? oneModule(selected) : assembledModel(readSpec());
    const pv = ReliefExport.preview(model);
    $('rl3dEmpty').style.display = 'none'; $('rl3dHost').style.display = 'block';
    MCView.show('rl3d', Object.assign({}, pv, {showMicro:$('rlShowMicro').checked,colors:colors($('rlClay').checked)}), {
      onDone: total => { $('rl3dHud').textContent = total.toLocaleString('en-US') + ' cubes'; }
    }).catch(err => { $('rl3dHud').textContent = '3D unavailable'; console.error(err); });
    drawDepth(selected);
  }
  function drawDepth(mod) {
    const c = $('rlDepthMap'); c.width = 16; c.height = 16;
    const g = c.getContext('2d'), im = g.createImageData(16,16);
    for (let i=0;i<256;i++) { const v=Math.round(mod.heights[i]*255/16); im.data[i*4]=v;im.data[i*4+1]=v;im.data[i*4+2]=v;im.data[i*4+3]=255; }
    g.putImageData(im,0,0);
  }
  function drawProfile() {
    const c=$('rlProfileCanvas'),g=c.getContext('2d'),w=c.width,h=c.height;
    g.clearRect(0,0,w,h);g.strokeStyle='#45434b';g.lineWidth=1;
    for(let i=0;i<=4;i++){const y=10+(h-24)*i/4;g.beginPath();g.moveTo(0,y);g.lineTo(w,y);g.stroke();}
    g.strokeStyle='#d2a24a';g.lineWidth=2;g.beginPath();
    state.profile.forEach((v,i)=>{const x=12+i*(w-24)/15,y=10+(h-24)*(1-v);if(i===0)g.moveTo(x,y);else g.lineTo(x,y);});g.stroke();
    state.profile.forEach((v,i)=>{const x=12+i*(w-24)/15,y=10+(h-24)*(1-v);g.fillStyle='#eee8da';g.beginPath();g.arc(x,y,3.5,0,Math.PI*2);g.fill();});
    g.fillStyle='#aaa4a0';g.font='10px sans-serif';g.fillText('16 voxels / relief height',8,h-4);
  }
  function selectModule(id) {
    state.selected=id;
    $('rlModuleSelect').value=id;
    [...$('rlKitCatalog').children].forEach(b=>b.classList.toggle('active',b.dataset.id===id));
    if(state.view==='module') showPreview(); else {
      const m=state.kit&&state.kit.modules.find(x=>x.id===id);if(m)drawDepth(m);
    }
  }
  function renderCatalog() {
    const sel=$('rlModuleSelect'), previous=state.selected;
    sel.innerHTML='';$('rlKitCatalog').innerHTML='';
    state.kit.modules.forEach((m,i)=>{
      const custom=!!state.overrides[m.id], text=(custom?'🔒 ':'')+m.name;
      const op=document.createElement('option');op.value=m.id;op.textContent=text;sel.appendChild(op);
      const b=document.createElement('button');b.type='button';b.className='rl-kit-card';b.dataset.id=m.id;
      const mf=state.kit.manifest[i];
      b.innerHTML='<b></b><small></small><small></small>';
      b.children[0].textContent=text;
      b.children[1].textContent='Middle '+(m.phase+1)+'/'+m.cycle+' · '+m.mount+' · '+m.run;
      b.children[2].textContent='slot '+i+' · ('+mf.x+','+mf.y+','+mf.z+')'+(mf.aliases.length?' · '+mf.aliases.length+' aliases':'');
      b.onclick=()=>selectModule(m.id);$('rlKitCatalog').appendChild(b);
    });
    selectModule(state.kit.modules.some(m=>m.id===previous)?previous:state.kit.modules[0].id);
  }
  function updateStats() {
    const st=state.stats, count=state.kit.modules.length;
    $('rlStatsSummary').textContent=count+' modules · '+st.chiselOps.toLocaleString('en-US')+' chisel ops · '+st.materials+' role slots';
    $('rlExportSize').textContent=state.kit.size.join('×')+' · '+(st.jsonBytes/1024).toFixed(0)+' KiB';
    const over=st.jsonBytes>200*1024;
    $('rlPreflight').innerHTML='<li class="ok">'+count+' one-block entries · deterministic names and coordinates</li>'+
      '<li class="'+(over?'warn':'ok')+'">'+(st.jsonBytes/1024).toFixed(0)+' KiB · '+(over?'use server-side WorldEdit':'near client-compatible size')+'</li>'+
      '<li class="ok">Preview/export share identical microvoxels and role slots</li>';
    $('rlReadyBadge').textContent='READY';$('rlReadyBadge').classList.add('ready');
    $('rlExportSchem').disabled=false;$('rlExportJson').disabled=false;
    $('rlKitHint').textContent=count+' entries · '+Object.keys(state.overrides).length+' locked';
  }
  function rebuild() {
    if(state.rebuilding){state.pending=true;return;} state.rebuilding=true;
    try {
      const spec=readSpec(), sel=selection();
      const kit=TRIM.buildKit(spec,sel);
      Object.keys(state.overrides).forEach(id=>{
        const i=kit.modules.findIndex(m=>m.id===id);if(i<0){delete state.overrides[id];return;}
        const old=kit.modules[i], custom=Object.assign({},spec,{motifSeed:state.overrides[id]});
        kit.modules[i]=TRIM.buildModule(custom,old);
        kit.manifest[i].customized=true;
      });
      state.kit=kit;state.exported=exportAdapter(kit);
      const out=ReliefExport.toSchematic(state.exported);state.stats=out.stats;state.lastSchematic=out.schematic;
      renderCatalog();updateStats();showPreview();
    } catch(err) {
      state.kit=null;$('rl3dEmpty').style.display='block';$('rl3dEmpty').textContent=String(err.message||err);$('rl3dHost').style.display='none';
      $('rlReadyBadge').textContent='WAITING';$('rlReadyBadge').classList.remove('ready');$('rlReadyBadge').classList.remove('busy');
      $('rlPreflight').innerHTML='<li class="warn"></li>';$('rlPreflight').firstChild.textContent=String(err.message||err);
      $('rlExportSchem').disabled=true;$('rlExportJson').disabled=true;
      console.error(err);
    }
    state.rebuilding=false;if(state.pending){state.pending=false;setTimeout(rebuild,30);}
  }
  function schedule() { clearTimeout(state.timer);state.timer=setTimeout(rebuild,70); }
  function updateHints() {
    $('rlBaseVal').textContent=$('rlBase').value;$('rlDepthVal').textContent=$('rlDepth').value;
    $('rlEyesoreVal').textContent=$('rlEyesore').value;$('rlScaleVal').textContent=$('rlScale').value;
    $('rlThicknessHint').textContent='Backed from the mounting face · '+Math.min(16,+$('rlBase').value + +$('rlDepth').value)+'/16 voxels maximum thickness';
    $('rlPatternHint').textContent=$('rlPreset').selectedOptions[0].textContent;
    document.querySelectorAll('[data-rl-topology]').forEach(x=>{if(x.dataset.rlTopology!=='cap')x.disabled=$('rlRun').value==='vertical'&&!['straight','cap'].includes(x.dataset.rlTopology);});
    document.querySelectorAll('[data-rl-mount]').forEach(x=>{if(['floor','ceiling'].includes(x.dataset.rlMount))x.disabled=$('rlRun').value==='vertical';});
  }
  function controlChanged(e) {
    if(e&&e.target.dataset&&e.target.dataset.rlTopology==='straight')document.querySelector('[data-rl-topology="cap"]').checked=e.target.checked;
    if(e&&e.target.id==='rlPreset'){state.profile=defaultProfile($('rlPreset').value);drawProfile();}
    updateHints();schedule();
  }
  const CONTROL_IDS=['rlPreset','rlBase','rlDepth','rlRun','rlCycle','rlEyesore','rlScale','rlInterpolation','rlCenterOrnament'];
  CONTROL_IDS.forEach(id=>{$(id).addEventListener(id==='rlPreset'||id==='rlRun'||id==='rlCycle'||id==='rlInterpolation'||id==='rlCenterOrnament'?'change':'input',controlChanged);});
  document.querySelectorAll('[data-rl-topology],[data-rl-mount]').forEach(x=>x.addEventListener('change',controlChanged));
  $('rlSeed').addEventListener('change',schedule);
  $('rlReroll').onclick=()=>{
    if(!$('rlLockMotif').checked)$('rlSeed').value=Math.floor(Math.random()*4294967296);
    if(!$('rlLockRelief').checked){state.profile=defaultProfile($('rlPreset').value);drawProfile();}
    if(!$('rlLockColors').checked){
      const pool=state.palette.filter((_,i)=>i%Math.max(1,Math.floor(state.palette.length/20))===0);
      ROLE_IDS.forEach((r,i)=>{if(pool.length)$('rlMat'+r).dataset.code=pool[Math.floor(Math.random()*pool.length)].code;});renderMaterials();
    }
    schedule();
  };
  $('rlProfileReset').onclick=()=>{state.profile=defaultProfile($('rlPreset').value);drawProfile();schedule();};
  let profiling=false;
  function editProfile(e){const r=$('rlProfileCanvas').getBoundingClientRect(),x=Math.max(0,Math.min(15,Math.round((e.clientX-r.left)/r.width*15))),y=Math.max(0,Math.min(15,Math.round((1-(e.clientY-r.top)/r.height)*15)));state.profile[x]=+(y/15).toFixed(3);drawProfile();schedule();}
  $('rlProfileCanvas').addEventListener('pointerdown',e=>{profiling=true;$('rlProfileCanvas').setPointerCapture(e.pointerId);editProfile(e);});
  $('rlProfileCanvas').addEventListener('pointermove',e=>{if(profiling)editProfile(e);});
  $('rlProfileCanvas').addEventListener('pointerup',()=>{profiling=false;});
  function renderMaterials(){ROLE_IDS.forEach(r=>{const el=$('rlMat'+r),code=roleCode(r);el.classList.toggle('active',state.activeRole===r);el.style.setProperty('--mat-color',colorFor(code));el.querySelector('span').textContent=nameFor(code);});}
  ROLE_IDS.forEach(r=>{$('rlMat'+r).onclick=()=>{state.activeRole=r;renderMaterials();};});
  $('rlMatApply').onclick=()=>{
    const q=$('rlMatSearch').value.trim().toLowerCase();if(!q)return;
    const b=state.palette.find(x=>x.code.toLowerCase()===q)||state.palette.find(x=>x.name.toLowerCase()===q)||state.palette.find(x=>x.name.toLowerCase().includes(q)||x.code.toLowerCase().includes(q));
    if(!b)return toast('No matching block in the runtime-validated palette',true);
    $('rlMat'+state.activeRole).dataset.code=b.code;renderMaterials();schedule();
  };
  ['Assembled','Module','Kit'].forEach(v=>{$('rlView'+v).onclick=()=>{state.view=v.toLowerCase();['Assembled','Module','Kit'].forEach(x=>$('rlView'+x).classList.toggle('active',x===v));showPreview();};});
  $('rlShowMicro').onchange=showPreview;$('rlClay').onchange=showPreview;$('rlModuleSelect').onchange=e=>selectModule(e.target.value);
  $('rlCameraFront').onclick=()=>MCView.setView('rl3d','front');$('rlCameraSide').onclick=()=>MCView.setView('rl3d','side');
  function download(name,text){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type:'application/json'}));a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),1000);}
  $('rlExportSchem').onclick=()=>{if(state.lastSchematic)download('chiselmage-trim-kit.json',JSON.stringify(state.lastSchematic));};
  $('rlExportJson').onclick=()=>{if(!state.kit)return;download('chiselmage-trim-kit-recipe.json',JSON.stringify({format:'chiselmage-trim-kit',version:1,gameVersion:'1.22.7',spec:readSpec(),selection:selection(),codes:state.kit.codes.slice(),manifest:state.kit.manifest,materials:Object.fromEntries(ROLE_IDS.map(r=>[r.toLowerCase(),{code:roleCode(r),name:nameFor(roleCode(r)),color:colorFor(roleCode(r))}])),overrides:state.overrides,stats:state.stats},null,2));};
  $('rlCopyGuide').onclick=async()=>{const text='Import chiselmage-trim-kit.json with server-side /we import. Each catalog entry is one block separated by an air gap. The recipe JSON manifest maps every entry to its x/y/z coordinate; copy cycles in phase order.';try{await navigator.clipboard.writeText(text);toast('Trim Kit import guide copied');}catch{toast(text,true);}};
  function saved(){try{const v=JSON.parse(localStorage.getItem(PRESET_KEY)||'[]');return Array.isArray(v)?v:[];}catch{return[];}}
  function renderSaved(){const list=saved();$('rlSavedPresets').innerHTML=list.length?list.map((p,i)=>'<option value="'+i+'"></option>').join(''):'<option value="">No saved patterns</option>';$('rlSavedPresets').querySelectorAll('option').forEach((o,i)=>{if(list[i])o.textContent=list[i].name;});$('rlLoadPreset').disabled=!list.length;}
  $('rlSavePreset').onclick=()=>{const name=$('rlPresetName').value.trim();if(!name)return toast('Name the pattern first',true);const list=saved().filter(p=>p.name!==name);list.unshift({name,spec:readSpec(),selection:selection(),profile:state.profile,overrides:state.overrides});try{localStorage.setItem(PRESET_KEY,JSON.stringify(list.slice(0,12)));renderSaved();toast('Saved '+name);}catch{toast('Browser storage unavailable',true);}};
  $('rlLoadPreset').onclick=()=>{const p=saved()[+$('rlSavedPresets').value];if(!p)return;const s=p.spec;$('rlPreset').value=s.preset;$('rlBase').value=s.baseThickness;$('rlDepth').value=s.reliefHeight;$('rlInterpolation').value=s.interpolation;$('rlSeed').value=s.motifSeed;$('rlEyesore').value=s.eyesoreLevel===undefined?(s.eyesore?100:0):s.eyesoreLevel;$('rlScale').value=s.motifScale===undefined?50:s.motifScale;$('rlCenterOrnament').checked=!!s.junctionOrnament;$('rlRun').value=p.selection.runs[0];$('rlCycle').value=s.cycle;ROLE_IDS.forEach(r=>$('rlMat'+r).dataset.code=s.mats[r.toLowerCase()]);document.querySelectorAll('[data-rl-topology]').forEach(x=>x.checked=p.selection.topologies.includes(x.dataset.rlTopology));document.querySelectorAll('[data-rl-mount]').forEach(x=>x.checked=p.selection.mounts.includes(x.dataset.rlMount));state.profile=p.profile||defaultProfile(s.preset);state.overrides=p.overrides||{};drawProfile();renderMaterials();updateHints();rebuild();};
  $('rlOverrideModule').onclick=()=>{if(!state.selected)return;state.overrides[state.selected]=Math.floor(Math.random()*4294967296);rebuild();};
  $('rlClearOverrides').onclick=()=>{state.overrides={};rebuild();};
  $('rlBackSurface').onclick=()=>CMStudio.openWorkflow('eyesore');$('patternModeRelief').onclick=()=>CMStudio.openWorkflow('relief');$('patternModeSurface').onclick=()=>CMStudio.openWorkflow('eyesore');
  fetch('block-palette.json').then(r=>r.json()).then(data=>{state.palette=(data.blocks||[]).map(b=>{const e={name:b.name,code:b.code.includes(':')?b.code:'game:'+b.code,color:b.color||'#888888'};state.byCode[e.code]=e;return e;});$('rlBlockOptions').innerHTML=state.palette.map(b=>'<option></option>').join('');$('rlBlockOptions').querySelectorAll('option').forEach((o,i)=>{o.value=state.palette[i].code;o.label=state.palette[i].name;});renderMaterials();}).catch(err=>console.error(err));
  drawProfile();
  try { renderSaved();renderMaterials();updateHints(); } catch (e) { console.error('Relief init failed',e.stack);throw e; }
  window.ReliefUI=Object.freeze({rebuild,status(){return state.kit?'Trim Kit · '+state.kit.modules.length+' modules · '+Math.round(state.stats.jsonBytes/1024)+' KiB · ready to export.':null;},_state:state});
})();
