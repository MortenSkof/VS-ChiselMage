/* ===== conversion core (pure functions, namespaced as CM) ===== */
const CM = (function () {
/* ChiselMage conversion core — pure functions, no DOM. Testable in Node. */
'use strict';

/* ---------------- colour ---------------- */
const M1 = [0.4122214708,0.5363325363,0.0514459929,
            0.2119034982,0.6806995451,0.1073969566,
            0.0883024619,0.2817188376,0.6299787005];
const M2 = [0.2104542553,0.7936177850,-0.0040720468,
            1.9779984951,-2.4285922050,0.4505937099,
            0.0259040371,0.7827717662,-0.8086757660];

function srgbLin(v){ v/=255; return v<=0.04045 ? v/12.92 : Math.pow((v+0.055)/1.055,2.4); }

/* sRGB triple -> [L,a,b] in Oklab */
function rgbToOklab(r,g,b){
  const lr=srgbLin(r), lg=srgbLin(g), lb=srgbLin(b);
  const l=Math.cbrt(M1[0]*lr+M1[1]*lg+M1[2]*lb);
  const m=Math.cbrt(M1[3]*lr+M1[4]*lg+M1[5]*lb);
  const s=Math.cbrt(M1[6]*lr+M1[7]*lg+M1[8]*lb);
  return [M2[0]*l+M2[1]*m+M2[2]*s,
          M2[3]*l+M2[4]*m+M2[5]*s,
          M2[6]*l+M2[7]*m+M2[8]*s];
}
function hexToRgb(h){ const n=parseInt(h.slice(1),16); return [n>>16&255,n>>8&255,n&255]; }

/* ---------------- background detection ----------------
   Median of the border ring. Tolerance comes from the whole image: when the
   backdrop dominates (logo / sprite sheets) the 65th percentile of distance
   lands inside background compression noise, so it scales automatically. */
function detectBackground(data, w, h){
  const rs=[],gs=[],bs=[];
  const push=(x,y)=>{ const i=(y*w+x)*4; rs.push(data[i]);gs.push(data[i+1]);bs.push(data[i+2]); };
  for(let x=0;x<w;x++){ push(x,0); push(x,h-1); }
  for(let y=1;y<h-1;y++){ push(0,y); push(w-1,y); }
  const med=a=>{ a.sort((p,q)=>p-q); return a[a.length>>1]; };
  const bg=[med(rs),med(gs),med(bs)];

  const dist=(i)=>{ const dr=data[i]-bg[0],dg=data[i+1]-bg[1],db=data[i+2]-bg[2];
                    return Math.sqrt(dr*dr+dg*dg+db*db); };
  const step=Math.max(1,Math.floor(Math.sqrt(w*h/20000)));
  const ds=[];
  for(let y=0;y<h;y+=step) for(let x=0;x<w;x+=step){ const i=(y*w+x)*4; ds.push(dist(i)); }
  ds.sort((p,q)=>p-q);
  const tol=Math.max(ds[Math.floor(ds.length*0.65)]||0,12);
  return {color:bg, tol};
}

/* alpha 0..1 per pixel; 1 = keep, 0 = backdrop */
function buildAlpha(data, w, h, bg, tol){
  const a=new Float32Array(w*h);
  const [br,bg_,bb]=bg;
  const soft=Math.max(tol*0.6,4);
  for(let p=0,n=w*h;p<n;p++){
    const i=p*4;
    const dr=data[i]-br, dg=data[i+1]-bg_, db=data[i+2]-bb;
    const d=Math.sqrt(dr*dr+dg*dg+db*db);
    if(data[i+3]===0){ a[p]=0; continue; }
    // soft edge: fully background at tol, fully solid at tol+soft
    a[p]= d<=tol ? 0 : (d>=tol+soft ? 1 : (d-tol)/soft);
  }
  return a;
}

/* ---------------- resampling ----------------
   Per output cell, average ONLY kept pixels. Averaging the backdrop in is what
   turned every sprite edge into a dark halo, and it is why a 70%-background
   image collapsed to a black slab. */
function resampleCells(data, w, h, alpha, tw, th, method, alphaThresh){
  const rgb=new Float32Array(tw*th*3);
  const cov=new Float32Array(tw*th);
  const xb=[], yb=[];
  for(let i=0;i<=tw;i++) xb.push(Math.round(i*w/tw));
  for(let i=0;i<=th;i++) yb.push(Math.round(i*h/th));

  const histR=new Int32Array(256), histG=new Int32Array(256), histB=new Int32Array(256);

  for(let oy=0;oy<th;oy++){
    const y0=yb[oy], y1=Math.max(yb[oy]+1,yb[oy+1]);
    for(let ox=0;ox<tw;ox++){
      const x0=xb[ox], x1=Math.max(xb[ox]+1,xb[ox+1]);
      let total=0, kept=0, wr=0, wg=0, wb=0, wa=0;
      histR.fill(0); histG.fill(0); histB.fill(0);
      let domKey=-1, domCount=0, domR=0, domG=0, domB=0;
      const domMap=new Map();

      for(let y=y0;y<y1 && y<h;y++){
        for(let x=x0;x<x1 && x<w;x++){
          const p=y*w+x, i=p*4, a=alpha[p];
          total++;
          if(a>=0.5) kept++;
          if(a<=0){ continue; }
          const r=data[i],g=data[i+1],b=data[i+2];
          wr+=r*a; wg+=g*a; wb+=b*a; wa+=a;
          histR[r]++; histG[g]++; histB[b]++;
          if(method==='dominant'){
            const k=((r>>3)<<10)|((g>>3)<<5)|(b>>3);
            const e=domMap.get(k);
            if(e){ e[0]++; e[1]+=r; e[2]+=g; e[3]+=b; }
            else domMap.set(k,[1,r,g,b]);
          }
        }
      }

      const cell=oy*tw+ox;
      const coverage= total? kept/total : 0;
      cov[cell]=coverage;
      if(coverage<alphaThresh || wa<=0){ continue; }

      let cr,cg,cb;
      if(method==='mean'){
        cr=wr/wa; cg=wg/wa; cb=wb/wa;
      } else if(method==='nearest'){
        const sx=Math.min(w-1,(x0+x1)>>1), sy=Math.min(h-1,(y0+y1)>>1);
        const i=(sy*w+sx)*4; cr=data[i]; cg=data[i+1]; cb=data[i+2];
      } else if(method==='dominant'){
        for(const e of domMap.values()){
          if(e[0]>domCount){ domCount=e[0]; domR=e[1]; domG=e[2]; domB=e[3]; }
        }
        cr=domR/domCount; cg=domG/domCount; cb=domB/domCount;
      } else { // median (default): robust to compression noise, keeps edges crisp
        const medOf=hist=>{ let acc=0, half=(hist.reduce((s,v)=>s+v,0))>>1;
          for(let v=0;v<256;v++){ acc+=hist[v]; if(acc>half) return v; } return 128; };
        cr=medOf(histR); cg=medOf(histG); cb=medOf(histB);
      }
      rgb[cell*3]=cr; rgb[cell*3+1]=cg; rgb[cell*3+2]=cb;
    }
  }
  return {rgb, cov};
}

/* ---------------- native pixel size ----------------
   Old pixel art is almost always distributed upscaled by an integer factor
   (emulator screenshots, 2x/3x/4x ports). Resampling that arbitrary factor is
   what turns crisp sprites into mush. The reliable signal is the spacing of
   colour transitions: in an s-times upscale, columns/rows only change at
   multiples of s, so the modal gap between detected edges is s. */
function detectNativeScale(data, w, h, maxScale){
  const maxS = maxScale || 12;
  const colChange = new Float64Array(w);
  for (let x = 1; x < w; x++) {
    let ch = 0, n = 0;
    for (let y = 0; y < h; y++) {
      const i = (y * w + x) * 4, j = (y * w + x - 1) * 4;
      if (data[i+3] < 200 || data[j+3] < 200) continue;
      n++;
      if (Math.abs(data[i]-data[j]) > 10 || Math.abs(data[i+1]-data[j+1]) > 10 || Math.abs(data[i+2]-data[j+2]) > 10) ch++;
    }
    colChange[x] = n ? ch / n : 0;
  }
  const rowChange = new Float64Array(h);
  for (let y = 1; y < h; y++) {
    let ch = 0, n = 0;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, j = ((y - 1) * w + x) * 4;
      if (data[i+3] < 200 || data[j+3] < 200) continue;
      n++;
      if (Math.abs(data[i]-data[j]) > 10 || Math.abs(data[i+1]-data[j+1]) > 10 || Math.abs(data[i+2]-data[j+2]) > 10) ch++;
    }
    rowChange[y] = n ? ch / n : 0;
  }
  const gapMode = arr => {
    const pos = [];
    for (let i = 1; i < arr.length; i++) if (arr[i] > 0.12) pos.push(i);
    if (pos.length < 4) return { s: 1, support: 0 };
    const hist = new Map();
    for (let i = 1; i < pos.length; i++) {
      const g = pos[i] - pos[i-1];
      if (g >= 1 && g <= maxS) hist.set(g, (hist.get(g) || 0) + 1);
    }
    let s = 1, bc = 0;
    for (const [g, c] of hist) if (c > bc) { bc = c; s = g; }
    return { s, support: bc / (pos.length - 1) };
  };
  const gx = gapMode(colChange), gy = gapMode(rowChange);
  // Require a clear winner and agreement between axes; otherwise do nothing.
  let s = Math.max(1, Math.round((gx.s + gy.s) / 2));
  const weak = Math.min(gx.support, gy.support) < 0.4;
  const disagree = Math.abs(gx.s - gy.s) > 1;
  if (weak || disagree || s < 2) return 1;
  if (Math.floor(w / s) < 8 || Math.floor(h / s) < 8) return 1;
  return s;
}

/* Decimate by an integer factor, taking the median of each block so remaining
   compression noise is voted out instead of averaged in. */
function decimate(data, w, h, a, s){
  const nw = Math.max(1, Math.floor(w / s)), nh = Math.max(1, Math.floor(h / s));
  const out = new Uint8ClampedArray(nw * nh * 4);
  const na = new Float32Array(nw * nh);
  const hr = new Int32Array(256), hg = new Int32Array(256), hb = new Int32Array(256);
  const medOf = hist => { let acc = 0, half = 0;
    for (let v = 0; v < 256; v++) half += hist[v];
    half >>= 1;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > half) return v; }
    return 128; };
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    hr.fill(0); hg.fill(0); hb.fill(0);
    let asum = 0, an = 0;
    for (let yy = 0; yy < s; yy++) for (let xx = 0; xx < s; xx++) {
      const syy = y * s + yy, sxx = x * s + xx;
      if (syy >= h || sxx >= w) continue;
      const i = (syy * w + sxx) * 4;
      hr[data[i]]++; hg[data[i+1]]++; hb[data[i+2]]++;
      asum += a[syy * w + sxx]; an++;
    }
    const d = (y * nw + x) * 4;
    out[d] = medOf(hr); out[d+1] = medOf(hg); out[d+2] = medOf(hb);
    out[d+3] = an ? (asum / an) * 255 : 0;
    na[y * nw + x] = an ? asum / an : 0;
  }
  return { data: out, w: nw, h: nh, alpha: na };
}

/* ---------------- palette selection ----------------
   Greedy coverage: repeatedly add the block that most reduces total Oklab
   error across the cells that are actually filled. */
function selectPalette(voxRgb, cov, palette, n, opts){
  const o=opts||{};
  const alphaThresh=o.alphaThresh==null?0.4:o.alphaThresh;
  const space=o.useLab?'oklab':'rgb';

  // representative colours, weighted by frequency
  const buckets=new Map();
  let filled=0;
  const total=voxRgb.length/3;
  for(let cell=0;cell<total;cell++){
    if(cov[cell]<alphaThresh) continue;
    filled++;
    const r=voxRgb[cell*3],g=voxRgb[cell*3+1],b=voxRgb[cell*3+2];
    const k=((r>>5)<<12)|((g>>5)<<6)|(b>>5);
    const e=buckets.get(k);
    if(e){ e.n++; e.r+=r; e.g+=g; e.b+=b; }
    else buckets.set(k,{n:1,r,g,b});
  }
  if(!filled) return [];

  const reps=[];
  for(const e of buckets.values()){
    const r=e.r/e.n, g=e.g/e.n, b=e.b/e.n;
    reps.push({w:e.n/filled, v:space==='oklab'?rgbToOklab(r,g,b):[r,g,b]});
  }
  reps.sort((a,b)=>b.w-a.w);
  const use=reps.slice(0,o.votes||24);

  const cands=palette.map((p,idx)=>{
    const [r,g,b]=hexToRgb(p.color);
    return {idx, v:space==='oklab'?rgbToOklab(r,g,b):[r,g,b]};
  });

  const scale = space==='oklab' ? 1 : 0.0001; // keep magnitudes comparable
  const best=new Float64Array(use.length).fill(Infinity);
  const chosen=[];
  for(let step=0;step<n;step++){
    let bestIdx=-1, bestCost=Infinity;
    const minSep = (o.minSep==null?0.055:o.minSep);
    for(const c of cands){
      if(chosen.includes(c.idx)) continue;
      // Two blocks that look almost identical will alternate voxel by voxel
      // and read as speckle you cannot chisel cleanly. Require perceptible
      // separation in Oklab before a near-duplicate may join the palette.
      if(minSep>0){
        let tooClose=false;
        for(const k of chosen){
          const cv=cands.find(x=>x.idx===k).v;
          const d0=c.v[0]-cv[0], d1=c.v[1]-cv[1], d2=c.v[2]-cv[2];
          if(d0*d0+d1*d1+d2*d2 < minSep*minSep){ tooClose=true; break; }
        }
        if(tooClose) continue;
      }
      let cost=0;
      for(let k=0;k<use.length;k++){
        const u=use[k];
        const d0=c.v[0]-u.v[0], d1=c.v[1]-u.v[1], d2=c.v[2]-u.v[2];
        const e=(d0*d0+d1*d1+d2*d2)*scale;
        // Residual after adding this candidate. Comparing the FULL residual
        // (min of current-best and candidate) is what makes this a greedy
        // maximisation of error reduction; summing only where e<best[k]
        // silently favoured already-close blocks and collapsed the palette.
        cost += Math.min(e, best[k]) * u.w;
      }
      if(cost<bestCost-1e-12){ bestCost=cost; bestIdx=c.idx; }
    }
    if(bestIdx<0) break;
    chosen.push(bestIdx);
    const c=cands.find(x=>x.idx===bestIdx);
    for(let k=0;k<use.length;k++){
      const u=use[k];
      const d0=c.v[0]-u.v[0], d1=c.v[1]-u.v[1], d2=c.v[2]-u.v[2];
      const e=(d0*d0+d1*d1+d2*d2)*scale;
      if(e<best[k]) best[k]=e;
    }
    let err=0; for(let k=0;k<use.length;k++) err+=best[k]*use[k].w;
    if(err<1e-9) break;
    if(o.stopError!=null && err<o.stopError) break;
  }
  return chosen;
}

/* ---------------- quantise ---------------- */
const BAYER4=[0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5];
/* Bayer 8×8 built by the standard recurrence (4×child + [0 2 / 3 1]) —
   64 levels instead of 16, so gradients band noticeably less. */
const BAYER8=(()=>{ let m=[[0]];
  for(let s=2;s<=8;s*=2){ const half=m.length, out=[];
    for(let y=0;y<s;y++){ const row=[];
      for(let x=0;x<s;x++) row.push(4*m[y%half][x%half]+(y<half?0:2)+(x<half?0:1));
      out.push(row); }
    m=out; }
  return m.flat(); })();

function quantise(voxRgb, cov, palette, idxs, opts){
  const o=opts||{};
  const tw=o.tw, th=o.th, alphaThresh=o.alphaThresh==null?0.4:o.alphaThresh;
  const space=(o.useLab?'oklab':'rgb');
  const dither=o.dither||'none';
  const strength=o.ditherStrength==null?0:(o.ditherStrength/100);

  const cands=idxs.map(i=>{
    const [r,g,b]=hexToRgb(palette[i].color);
    return {rgb:[r,g,b], v: space==='oklab'?rgbToOklab(r,g,b):[r,g,b]};
  });
  const n=cands.length;
  if(!n) return {pick:new Uint8Array(0), rgb:new Float32Array(0), mask:new Uint8Array(0)};

  const total=tw*th;
  const pick=new Uint8Array(total);
  const out=new Float32Array(total*3);
  const mask=new Uint8Array(total);

  // error-diffusion working buffer (only used for floyd/atkinson)
  const buf=new Float32Array(total*3);
  for(let c=0;c<total;c++){
    buf[c*3]=voxRgb[c*3]; buf[c*3+1]=voxRgb[c*3+1]; buf[c*3+2]=voxRgb[c*3+2];
  }
  const push=(x,y,er,eg,eb,f)=>{
    if(x<0||x>=tw||y<0||y>=th) return;
    const c=y*tw+x;
    if(cov[c]<alphaThresh) return;
    const j=c*3;
    buf[j]+=er*f*strength; buf[j+1]+=eg*f*strength; buf[j+2]+=eb*f*strength;
  };

  const amp = 0.02*strength; // Oklab L units per dither step

  /* Serpentine scan for error-diffusion modes: alternating the direction each
     row kills the "worming" streaks plain left-to-right Floyd–Steinberg leaves
     in narrow voxel images. */
  for(let y=0;y<th;y++){
    const ltr=(y&1)===0;
    for(let i=0;i<tw;i++){
      const x=ltr?i:tw-1-i;
      const c=y*tw+x;
      if(cov[c]<alphaThresh){ pick[c]=0; mask[c]=0; continue; }
      mask[c]=1;

      let j=c*3;
      let r=buf[j], g=buf[j+1], b=buf[j+2];
      let L=null;
      const bay = dither==='bayer' ? BAYER4 : (dither==='bayer8' ? BAYER8 : null);
      const bayS = dither==='bayer' ? 4 : 8;      // matrix stride
      const bayL = dither==='bayer' ? 16 : 64;    // threshold levels
      if(space==='oklab'){
        L=rgbToOklab(r,g,b);
        if(bay&&strength>0){
          const t=((bay[(y&(bayS-1))*bayS+(x&(bayS-1))]+0.5)/bayL-0.5)*amp*2;
          L=[L[0]+t,L[1],L[2]];
        }
      } else if(bay&&strength>0){
        const t=((bay[(y&(bayS-1))*bayS+(x&(bayS-1))]+0.5)/bayL-0.5)*40*strength;
        r=Math.max(0,Math.min(255,r+t)); g=Math.max(0,Math.min(255,g+t)); b=Math.max(0,Math.min(255,b+t));
      }

      let bi=0, bd=Infinity;
      for(let i=0;i<n;i++){
        const cv=cands[i].v;
        let d;
        if(space==='oklab'){
          const d0=L[0]-cv[0], d1=L[1]-cv[1], d2=L[2]-cv[2];
          d=d0*d0+d1*d1+d2*d2;
        } else {
          const d0=r-cv[0], d1=g-cv[1], d2=b-cv[2];
          d=0.30*d0*d0+0.59*d1*d1+0.11*d2*d2;
        }
        if(d<bd){ bd=d; bi=i; }
      }
      pick[c]=bi;
      const q=cands[bi].rgb;
      out[c*3]=q[0]; out[c*3+1]=q[1]; out[c*3+2]=q[2];

      if(dither==='floyd'||dither==='atkinson'){
        const er=r-q[0], eg=g-q[1], eb=b-q[2];
        // horizontal offsets mirror when scanning right-to-left
        const s=ltr?1:-1;
        if(dither==='floyd'){
          push(x+s,y,er,eg,eb,7/16); push(x-s,y+1,er,eg,eb,3/16);
          push(x,y+1,er,eg,eb,5/16); push(x+s,y+1,er,eg,eb,1/16);
        } else {
          const f=1/8;
          push(x+s,y,er,eg,eb,f); push(x+2*s,y,er,eg,eb,f);
          push(x-s,y+1,er,eg,eb,f); push(x,y+1,er,eg,eb,f);
          push(x+s,y+1,er,eg,eb,f); push(x,y+2,er,eg,eb,f);
        }
      }
    }
  }
  return {pick, rgb:out, mask};
}
/* ---------------- palette presets (v2.8) ----------------
   A preset is a view over the loaded block palettes: which mod palettes are
   in, and whether creative-only categories are allowed. Pure so Node tests
   can pin all four universes. */
function presetUniverse(spec, base, creativeCats) {
  const isCreative = b => creativeCats.indexOf(b.category) !== -1;
  if (spec.mode === "no-creative") return base.filter(b => !isCreative(b));
  if (spec.mode === "only-creative") return base.filter(isCreative);
  return base.slice();
}

/* Which preset fits an image best? centroids = dominant image colours
   ([r,g,b]), universes = {presetName: [[r,g,b] block colours]}. Coverage is
   the mean Oklab distance from each centroid to its nearest block colour;
   the recommendation is the most restrictive preset within eps of the best
   coverage — a wider palette is only recommended when it is actually needed.
   Survival is a game-mode constraint the user makes, but when it covers the
   image as well as anything else it is the right default. */
function recommendPreset(centroids, universes) {
  const order = ["survival", "pop", "creative", "creative-mcbc"];
  const d = {};
  for (const k of order) {
    const lab = (universes[k] || []).map(c => rgbToOklab(c[0], c[1], c[2]));
    let sum = 0;
    for (const c of centroids) {
      const p = rgbToOklab(c[0], c[1], c[2]);
      let best = Infinity;
      for (const q of lab) {
        const dd = (p[0]-q[0]) ** 2 + (p[1]-q[1]) ** 2 + (p[2]-q[2]) ** 2;
        if (dd < best) best = dd;
      }
      sum += Math.sqrt(best);
    }
    d[k] = centroids.length ? sum / centroids.length : 0;
  }
  const best = Math.min(...order.map(k => d[k]));
  const eps = 0.015;   // Oklab units — below a just-noticeable difference
                       // (Oklab L is 0..1, so the whole gamut spans ~0.3)
  for (const k of order) if (d[k] <= best + eps) return k;
  return "creative-mcbc";
}

/* ---------------- voxel highlight (v2.8 inspector) ----------------
   1 = voxel shows the inspected material. idx 255 is the empty/backdrop
   material. block = {x0,y0,x1,y1} voxel bounds limits the mask to one
   chiseled block; null = the whole picture. */
function highlightMask(tw, th, data, idx, block) {
  const m = new Uint8Array(tw * th);
  const x0 = block ? block.x0 : 0, y0 = block ? block.y0 : 0;
  const x1 = block ? block.x1 : tw - 1, y1 = block ? block.y1 : th - 1;
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const s = y * tw + x;
      if (data[s] === idx) m[s] = 1;
    }
  return m;
}

return { rgbToOklab, hexToRgb, detectBackground, buildAlpha, resampleCells, selectPalette, quantise, detectNativeScale, decimate, presetUniverse, recommendPreset, highlightMask };
})();
