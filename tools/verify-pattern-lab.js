/* Produce and losslessly verify the Pattern Lab in-game acceptance fixture. */
'use strict';
const fs=require('fs'),path=require('path');
const T=require('../js/relief.js'),E=require('../js/reliefexport.js'),S=require('../js/schematic.js');
const root=path.join(__dirname,'..'),outDir=path.join(root,'out','pattern-lab');fs.mkdirSync(outDir,{recursive:true});
const spec={preset:'greekKey',baseThickness:2,reliefHeight:14,interpolation:'stepped',motifSeed:4,motifScale:60,eyesoreLevel:0,cycle:2,mats:{base:'game:stonebricks-andesite',body:'game:stonebricks-andesite',accent:'game:planks-oak-ud',recess:'game:rockpolished-basalt'}};
const selection={topologies:['straight','cap','innerCorner','outerCorner','T','cross'],mounts:['N'],runs:['horizontal'],cycles:[2]};
const kit=T.buildKit(spec,selection),byId=Object.fromEntries(kit.modules.map(m=>[m.id,m]));
const model={size:kit.size,modules:kit.modules,placements:kit.placements.map(p=>Object.assign({},p,{module:byId[p.id]})),codes:kit.modules[0].slotCodes.slice()};
const out=E.toSchematic(model),schem=out.schematic;
function check(v,msg){if(!v)throw new Error(msg)}
check(schem.Indices.every(Number.isFinite),'finite indices');
check(kit.manifest.every(m=>m.topology&&Number.isFinite(m.x)&&Number.isFinite(m.phase)),'complete manifest');
let exact=0;
for(const p of model.placements){const k=String(p.x|(p.z<<10)|(p.y<<20)),slot=schem.Indices.indexOf(+k);check(slot>=0,'placement indexed '+p.id);const id=schem.BlockIds[slot];if(!schem.BlockEntities[k]){check(schem.BlockCodes[id]===p.module.slotCodes[p.module.micro[0]],'plain material '+p.id);continue}
 const t=S.treeDict(S.readTree(S.a85decode(schem.BlockEntities[k]))),vol=S.decodeVoxels(t.cuboids),globalOfLocal=t.materials.map(mi=>p.module.slotCodes.indexOf(schem.BlockCodes[mi]));
 for(let i=0;i<4096;i++){const expected=p.module.micro[i],actual=vol[i]===255?255:globalOfLocal[vol[i]];const expectedCode=expected===255?255:model.codes[expected],actualCode=actual===255?255:model.codes[actual];check(actualCode===expectedCode,'voxel material mismatch '+p.id+' @'+i)}exact++;
}
check(exact===out.stats.chiseledCells,'every chiseled cell round-tripped exactly');
const recipe={format:'chiselmage-trim-kit',version:1,gameVersion:'1.22.7',spec,selection,codes:kit.codes.slice(),manifest:kit.manifest,materials:spec.mats,stats:out.stats};
fs.writeFileSync(path.join(outDir,'chiselmage-trim-kit.json'),JSON.stringify(schem));
fs.writeFileSync(path.join(outDir,'chiselmage-trim-kit-recipe.json'),JSON.stringify(recipe,null,2));
console.log(JSON.stringify({modules:kit.modules.length,size:kit.size,chiseledCells:out.stats.chiseledCells,plainCells:out.stats.plainCells,chiselOps:out.stats.chiselOps,jsonBytes:out.stats.jsonBytes,exactChiseledRoundTrips:exact,files:['chiselmage-trim-kit.json','chiselmage-trim-kit-recipe.json']},null,2));
