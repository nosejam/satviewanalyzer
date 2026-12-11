const $ = id => document.getElementById(id);
const C = Cesium;
const viewer = new C.Viewer("map", {
  baseLayer: false, baseLayerPicker: false, animation: false, timeline: false,
  geocoder: false, homeButton: false, sceneModePicker: false, navigationHelpButton: false,
  fullscreenButton: false, infoBox: false, selectionIndicator: false, requestRenderMode: true
});
viewer.scene.globe.baseColor = C.Color.fromCssColorString("#386c89");
// A directly opened file can lack access to module workers.
if (location.protocol === "file:") {
const surface = new C.MaterialAppearance({
  material: C.Material.fromType("Image", {image: earthTexture}),
  flat: true, translucent: false, closed: true
});
viewer.scene.primitives.add(new C.Primitive({
  // EllipsoidGeometry's image seam is at Greenwich. The map's seam is at 180 degrees.
  modelMatrix: C.Matrix4.fromRotationTranslation(C.Matrix3.fromRotationZ(Math.PI)),
  geometryInstances: new C.GeometryInstance({geometry: new C.EllipsoidGeometry({
    radii: C.Cartesian3.multiplyByScalar(C.Ellipsoid.WGS84.radii, 0.999, new C.Cartesian3()),
    vertexFormat: surface.vertexFormat
  })}),
  appearance: surface, asynchronous: false, allowPicking: false
}));
}
const mapSources = {
  streets: {
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    maximumLevel: 19,
    credit: new C.Credit('<a href="https://www.openstreetmap.org/copyright">&copy; OpenStreetMap contributors</a>', true)
  },
  satellite: {
    url: "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg",
    maximumLevel: 8,
    credit: new C.Credit('<a href="https://www.earthdata.nasa.gov/">NASA GIBS / Blue Marble</a>', true)
  }
};
let basemapLayer;
function changeBasemap() {
  if (basemapLayer) viewer.imageryLayers.remove(basemapLayer);
  const source = mapSources[$("basemap").value];
  basemapLayer = source
    ? viewer.imageryLayers.addImageryProvider(new C.UrlTemplateImageryProvider(source))
    : viewer.imageryLayers.add(C.ImageryLayer.fromProviderAsync(C.SingleTileImageryProvider.fromUrl(earthTexture)));
  viewer.scene.requestRender();
}
if (location.protocol === "file:") {
  // Local files cannot supply the web referrer required by the OSM tile service.
  $("basemap").options[0].disabled = true;
  $("basemap").value = "earth";
}
$("basemap").onchange = changeBasemap;
changeBasemap();
const station = viewer.entities.add({name:"Ground station", point:{pixelSize:11,
  color:C.Color.WHITE, outlineColor:C.Color.DARKGREEN, outlineWidth:3}});
const sightLines = viewer.scene.primitives.add(new C.PolylineCollection());
let objects = [], catalog = [], result, revision = 0, upload = 0;
const config = {responsive:true, displayModeBar:false};
const degrees = 180 / Math.PI;
const now = new Date();
now.setUTCSeconds(0,0);
const utcInput = ms => new Date(ms).toISOString().slice(0,19);
$("start").value = utcInput(now);
$("end").value = utcInput(+now + 7200000);

function placeStation() {
  station.position = C.Cartesian3.fromDegrees(+$("lon").value,+$("lat").value);
  viewer.scene.requestRender();
}
placeStation();
viewer.camera.setView({destination:C.Cartesian3.fromDegrees(+$("lon").value,+$("lat").value,14500000)});
viewer.screenSpaceEventHandler.setInputAction(event => {
  const point = viewer.camera.pickEllipsoid(event.position);
  if (!point) return;
  const site = C.Cartographic.fromCartesian(point);
  $("lat").value = (site.latitude * degrees).toFixed(5);
  $("lon").value = (site.longitude * degrees).toFixed(5);
  reset();
  placeStation();
}, C.ScreenSpaceEventType.LEFT_CLICK);

function family(name) {
  if (/^(GPS|NAVSTAR)\b/i.test(name)) return "GPS";
  if (/^(GLONASS|COSMOS.*GLONASS)/i.test(name)) return "GLONASS";
  const prefix = name.toUpperCase().match(/^(STARLINK|ONEWEB|IRIDIUM|GALILEO|BEIDOU|GLOBALSTAR|ORBCOMM)/);
  return prefix?.[1] || name.toUpperCase().replace(/\s*\(.*/, "").replace(/[-\s]+\d+[A-Z0-9-]*$/, "").trim() || name;
}
function parseCatalog(text) {
  const lines = text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const records = new Map();
  for (let i=0;i<lines.length;) {
    const name = lines[i].startsWith("1 ") ? "" : lines[i++].replace(/^0 /,"");
    const a=lines[i++], b=lines[i++];
    if (!a?.startsWith("1 ") || !b?.startsWith("2 ") || a.slice(2,7)!==b.slice(2,7))
      throw Error("Invalid TLE pair near line " + i);
    const rec = satellite.twoline2satrec(a,b);
    if (!Number.isFinite(rec.no) || rec.error) throw Error("Invalid orbit for " + (name || rec.satnum));
    records.set(rec.satnum,{name:name || rec.satnum, group:name ? family(name) : "Unnamed", rec});
  }
  if (!records.size) throw Error("The file contains no satellites.");
  return [...records.values()];
}
function clearObjects() {
  sightLines.removeAll();
  for (const item of objects) viewer.entities.remove(item);
  objects=[];
  viewer.scene.requestRender();
}
function reset() {
  revision++;
  result=null;
  clearObjects();
  $("rows").replaceChildren();
  $("clock").value="";
  $("slider").disabled=true;
  $("run").disabled=!catalog.length || loadingCatalog;
  $("status").textContent="Run analysis to update the views.";
  drawSky([]);
  drawTimeline([]);
}
let archiveIndex, loadedPath, loadingCatalog=false;
// Pages builds may lag bot commits. Read the live default branch for archive data.
const repoPath = location.pathname.split("/")[1];
const githubPages = location.hostname.endsWith(".github.io");
const repository = repoPath && !repoPath.includes(".") ? repoPath : location.hostname;
const archiveBase = githubPages
  ? "https://raw.githubusercontent.com/"+location.hostname.split(".")[0]+"/"+repository+"/HEAD/"
  : "./";
async function fetchCatalogAsset(path) {
  const response=await fetch(archiveBase+path,{cache:"no-cache"});
  if (!response.ok) throw Error("Catalog request failed ("+response.status+").");
  return response;
}
async function loadCatalog() {
  const id=++upload;
  loadingCatalog=true;
  const selected=new Set(Array.from($("groups").selectedOptions,o=>o.value));
  reset();
  $("run").disabled=true;
  try {
    let records, path, label;
    if ($("source").value==="archive") {
      if (!archiveIndex) archiveIndex=await (await fetchCatalogAsset("archive/index.json")).json();
      if (id!==upload) return;
      const time=Date.parse($("start").value+"Z");
      if (!Number.isFinite(time)) throw Error("Choose a valid UTC start time.");
      if (!archiveIndex.length) throw Error("Daily archive has no snapshots yet.");
      const nearest=archiveIndex.reduce((a,b)=>Math.abs(Date.parse(b.time)-time)<Math.abs(Date.parse(a.time)-time)?b:a);
      path="archive/"+nearest.file;
      label="Snapshot: "+new Date(nearest.time).toISOString().replace(".000Z"," UTC").replace("T"," ");
      if (path===loadedPath && catalog.length) records=catalog;
      else {
        const response=await fetchCatalogAsset(path);
        const stream=response.body.pipeThrough(new DecompressionStream("gzip"));
        records=parseCatalog(await new Response(stream).text());
      }
    } else {
      const file=$("file").files[0];
      if (!file) throw Error("Choose a TLE file.");
      records=parseCatalog(await file.text());
      label=file.name;
    }
    if (id!==upload) return;
    loadedPath=path;
    $("snapshot").textContent=label;
    catalog=records;
    $("groups").replaceChildren();
    const counts=new Map();
    for (const s of records) counts.set(s.group,(counts.get(s.group)||0)+1);
    for (const [group,count] of [...counts].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0])))
      $("groups").add(new Option(group+" ("+count+")",group,false,selected.has(group)));
    if (!$("groups").selectedOptions.length) $("groups").options[0].selected=true;
    $("status").textContent=records.length+" satellites loaded.";
  } catch(e) {
    if(id!==upload) return;
    loadedPath=null;
    catalog=[];
    $("groups").replaceChildren();
    $("snapshot").textContent="";
    $("status").textContent=e.message+" Select Upload TLE file to use a local catalog.";
  } finally {
    if(id===upload) {
      loadingCatalog=false;
      $("run").disabled=!catalog.length;
    }
  }
}
$("file").onchange=loadCatalog;
$("source").onchange=()=>{
  $("file").hidden=$("source").value==="archive";
  loadCatalog();
};
if (location.protocol==="file:") {
  $("source").value="upload";
  $("file").hidden=false;
}
$("start").onchange=()=>{if($("source").value==="archive") loadCatalog();};
for(const id of ["groups","start","end","step","lat","lon"]) $(id).oninput=()=>{
  reset();
  if ($("lat").validity.valid && $("lon").validity.valid) placeStation();
};

// Offsets delimit each time sample's above-horizon elevations within a group.
function maskedCounts(cache, mask) {
  const counts = new Uint32Array(cache.offsets.length - 1);
  for (let i = 0; i < counts.length; i++) {
    for (let j = cache.offsets[i]; j < cache.offsets[i + 1]; j++) {
      if (cache.elevations[j] >= mask) counts[i]++;
    }
  }
  return counts;
}
$("mask").oninput = () => {
  if (!result || !$("mask").validity.valid || $("slider").disabled) return;
  result.mask = $("mask").valueAsNumber;
  const series = $("timeline").data.map(trace => maskedCounts(result.cache.get(trace.name), result.mask));
  Plotly.restyle("timeline", {y: series});
  selectTime(Number($("slider").value));
};

function observe(s,date,gmst,site) {
  const pv=satellite.propagate(s.rec,date);
  if (!pv?.position) return null;
  const p=satellite.eciToEcf(pv.position,gmst);
  const look=satellite.ecfToLookAngles(site,p);
  if (!Number.isFinite(look.elevation)) return null;
  return {s,p,az:look.azimuth*degrees,el:look.elevation*degrees};
}
$("form").onsubmit=async event=>{
  event.preventDefault();
  if (!catalog.length || $("run").disabled) return;
  reset();
  const token=revision;
  try {
    const start=Date.parse($("start").value+"Z"), end=Date.parse($("end").value+"Z");
    const interval=Math.round(1000*Number($("step").value));
    if (!(end>start)) throw Error("End time must follow start time.");
    const n=Math.floor((end-start)/interval)+1;
    if(n>250000) throw Error("Choose a longer interval or shorter range (250,000 sample limit).");
    const groups=Array.from($("groups").selectedOptions,o=>o.value);
    const cache=new Map(groups.map(g=>[g,{offsets:new Uint32Array(n+1), elevations:[]}]));
    const sats=catalog.filter(s=>cache.has(s.group));
    const site={latitude:+$("lat").value/degrees,longitude:+$("lon").value/degrees,height:0};
    const times=[];
    const initialMask=$("mask").valueAsNumber;
    $("run").disabled=true;
    let last=performance.now(), missed=0;
    for(let i=0;i<n;i++){
      const date=new Date(start+i*interval), gmst=satellite.gstime(date);
      times.push(date.toISOString());
      for(const s of sats){
        const obs=observe(s,date,gmst,site);
        if(!obs) missed++;
        else if(obs.el>=0) cache.get(s.group).elevations.push(obs.el);
      }
      for (const group of cache.values()) group.offsets[i+1]=group.elevations.length;
      if(performance.now()-last>45){
        $("status").textContent="Propagating "+Math.round(100*i/n)+"%";
        await new Promise(resolve=>setTimeout(resolve,0));
        if(token!==revision) return;
        last=performance.now();
      }
    }
    const mask=$("mask").validity.valid ? $("mask").valueAsNumber : initialMask;
    result={sats,site,times,mask,cache};
    await drawTimeline(groups.map(g=>({name:g,x:times,y:maskedCounts(cache.get(g),mask),type:"scatter",mode:n===1?"markers":"lines"})));
    if(token!==revision) return;
    $("slider").max=n-1;
    $("slider").disabled=false;
    selectTime(0);
    if ($("mask").valueAsNumber !== mask) $("mask").oninput();
    $("status").textContent=n.toLocaleString()+" samples per satellite."+ (missed?" Missing orbit samples: "+missed:"");
  } catch(e){ if(token===revision) $("status").textContent=e.message; }
  finally{if(token===revision) $("run").disabled=false;}
};

function elevationColor(el){return "hsl("+Math.round(120*el/90)+",85%,43%)";}
function selectTime(i){
  if(!result) return;
  $("slider").value=i;
  const stamp=result.times[i];
  $("clock").value=stamp.replace("T"," ").replace(".000Z","Z");
  clearObjects();
  const ground=station.position.getValue();
  const enabled=new Set($("timeline").data
    .filter(trace=>trace.visible!==false && trace.visible!=="legendonly")
    .map(trace=>trace.name));
  if (result.snapshotIndex !== i) {
    const date=new Date(stamp), gmst=satellite.gstime(date);
    result.snapshot=result.sats.map(s=>observe(s,date,gmst,result.site))
      .filter(Boolean).sort((a,b)=>b.el-a.el);
    result.snapshotIndex=i;
  }
  const observations=result.snapshot.filter(o=>enabled.has(o.s.group));
  const inView=[];
  const fragment=document.createDocumentFragment();
  for(const {s,p,az,el} of observations){
    const position=new C.Cartesian3(p.x*1000,p.y*1000,p.z*1000);
    const entity={name:s.name,position,point:{pixelSize:6,color:C.Color.WHITE,outlineWidth:1,outlineColor:C.Color.BLACK}};
    objects.push(viewer.entities.add(entity));
    if (el < result.mask) continue;
    inView.push({s,az,el});
    sightLines.add({
      positions: [ground, position],
      width: 5,
      material: C.Material.fromType("PolylineOutline", {
        color: C.Color.fromHsl(el / 270, 0.95, 0.52),
        outlineColor: C.Color.BLACK.withAlpha(0.8),
        outlineWidth: 1
      })
    });
    const row=document.createElement("tr");
    row.title="Catalog "+s.rec.satnum;
    for(const value of [s.name,az.toFixed(1)+"°",el.toFixed(1)+"°"]) row.insertCell().textContent=value;
    fragment.append(row);
  }
  $("rows").replaceChildren(fragment);
  drawSky(inView);
  Plotly.relayout("timeline",{shapes:[{type:"line",x0:stamp,x1:stamp,yref:"paper",y0:0,y1:1,line:{width:1,color:"#344a44",dash:"dot"}}]});
  viewer.scene.requestRender();
}
function drawSky(obs){
  return Plotly.react("polar",[{type:"scatterpolar",mode:"markers",theta:obs.map(o=>o.az),r:obs.map(o=>90-o.el),
    text:obs.map(o=>o.s.name),hovertemplate:"%{text}<extra></extra>",marker:{size:8,color:obs.map(o=>elevationColor(o.el))}}],
    {margin:{t:30,b:30,l:36,r:36},polar:{angularaxis:{rotation:90,direction:"clockwise",tickvals:[0,90,180,270],ticktext:["N","E","S","W"]},
    radialaxis:{range:[0,90],tickvals:[0,30,60,90],ticktext:["90°","60°","30°","0°"]}}},config);
}
function drawTimeline(data){
  return Plotly.react("timeline",data,{margin:{l:45,r:16,t:34,b:44},showlegend:true,legend:{orientation:"h"},
    xaxis:{type:"date",title:"UTC"},yaxis:{fixedrange:true,rangemode:"tozero",tickformat:"d"},hovermode:"x"},
    {...config,displayModeBar:true,displaylogo:false,doubleClick:"autosize",
      modeBarButtons:[["zoom2d","pan2d","zoomIn2d","zoomOut2d","autoScale2d","resetScale2d"]]});
}
$("slider").oninput=()=>selectTime(Number($("slider").value));
drawSky([]);
drawTimeline([]).then(()=>$("timeline").on("plotly_restyle",([changes])=>{
  if(result && "visible" in changes) selectTime(Number($("slider").value));
}).on("plotly_click",event=>{
  if(result && event.points.length) selectTime(event.points[0].pointNumber);
}));
loadCatalog();
