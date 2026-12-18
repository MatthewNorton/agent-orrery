// Two scales, one engine. Atlas positions live on the rocky globe, engineering dimensions on the ground.
'use strict';
(function (L,B) {
  const V=B.Vector3;
  const byId=id=>document.getElementById(id);
  const clamp=B.Scalar.Clamp;
  function installation(scene,model) {
    const use=window.AUR.useShipModule;
    scene.environmentTexture=use('petrel/light-probe').createInspectionProbe(scene);
    scene.environmentIntensity=.21;
    const key=new B.DirectionalLight('sun',new V(.8,-.5,.49).normalize(),scene);
    key.position=key.direction.scale(-129);
    key.diffuse=new B.Color3(1,.924,.812); key.intensity=3.75;
    key.shadowMinZ=40; key.shadowMaxZ=220; key.shadowFrustumSize=120;
    const fill=new B.HemisphericLight('bounce',V.Up(),scene);
    fill.intensity=.09; fill.diffuse=new B.Color3(.63,.77,1);
    const shadows=new B.ShadowGenerator(2048,key);
    shadows.usePercentageCloserFiltering=true;
    shadows.filteringQuality=B.ShadowGenerator.QUALITY_MEDIUM;
    shadows.bias=.00012; shadows.normalBias=.027;
    const map=shadows.getShadowMap();
    map.refreshRate=B.RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
    scene.executeWhenReady(()=>map.resetRefreshCounter());
    const root=new B.TransformNode('basin',scene);
    const materials=use('breakwater/finishes').createFinishes(scene);
    const [ground,rocks]=L.terrain(scene,root);
    const structures=new B.TransformNode('outpost',scene);
    structures.parent=root;
    const yard=new B.TransformNode('flight line',scene);
    yard.parent=structures;
    L.harbor(scene,yard,materials);
    const city=L.settlement(scene,structures,materials,model);
    for(const mesh of yard.getChildMeshes()) mesh.receiveShadows=true;
    let previousMode;
    function sync(state,id,path,extra,isolate,animate) {
      root.setEnabled(id!==null);
      fill.intensity=.09;shadows.setDarkness(0);
      if (id===null) { previousMode=undefined;return; }
      structures.setEnabled(state.visits.size>0);
      for(const item of [yard,ground,rocks]) item.setEnabled(!isolate);
      const {changed,moving}=city.sync(state,path,extra,isolate,animate);
      if (!changed && previousMode===isolate) return;
      previousMode=isolate;
      const shadowRoot=isolate ? city.plots[model.files.get(path).plot].node : structures;
      const center=isolate ? shadowRoot.position : V.Zero();
      key.position.copyFrom(key.direction.scale(-129)).addInPlace(center);
      key.shadowFrustumSize=isolate ? 19 : 162;
      scene.environmentIntensity=isolate ? .39 : .21;
      const meshes=shadowRoot.getChildMeshes().filter(mesh=>mesh.isEnabled());
      map.renderList=[rocks,...meshes];
      map.resetRefreshCounter();
      return moving;
    }
    function worksite(site,plot) {
      fill.intensity=.34;
      shadows.setDarkness(.14);
      ground.setEnabled(true);
      rocks.setEnabled(true);
      previousMode=undefined;
      map.renderList=[rocks,...plot.node.getChildMeshes(),...site.getChildMeshes()];
      map.resetRefreshCounter();
    }
    return {sync,city,worksite,refresh:()=>map.resetRefreshCounter()};
  }

  L.view=function(canvas,model,select) {
    const engine=new B.Engine(canvas,true,{stencil:false,preserveDrawingBuffer:false});
    const scene=new B.Scene(engine);
    scene.clearColor=new B.Color4(.018,.027,.05,1);
    scene.skipPointerMovePicking=true;
    const camera=new B.FreeCamera('survey',new V(0,15,-52),scene);
    camera.minZ=.16; camera.maxZ=3000; camera.fov=.74;
    const reduced=matchMedia('(prefers-reduced-motion: reduce)');
    const bodies=L.planet(scene);
    const globe=L.makeAtlas(scene,model);
    const labels=L.markers(globe,model,select);
    const station=installation(scene,model);
    const approach={heading:-.255,tilt:.155,distance:42,x:0,y:4.9,z:-7.5};
    const radius=Math.max(32,...model.sites.map(site=>site.radius))+5;
    const overview={heading:-.23,tilt:.77,distance:radius*2.53,x:-2,y:1.3,z:-13};
    const pose={yaw:0,pitch:0,zoom:1,...overview},dest={...pose};
    const aim=new V(),identity=B.Matrix.Identity();
    let dirty=true,isolated=false,flight=false,focus=null,chosen=null,width=0,height=0;
    let inspectionDistance=21.6;
    const cameraRange=distance=>clamp(distance,isolated?6.2:8.6,isolated?127:Math.max(220,overview.distance*1.6));
    const locator=byId('locator');
    function tour(run) {
      flight=run;
      byId('tour').setAttribute('aria-pressed',String(run));
      byId('tour').textContent=run?'Stop flight':'Fly around';
    }
    byId('tour').onclick=()=>tour(!flight);
    const motion=L.construction(station.city.site,()=>{dirty=true;station.refresh();},reduced);
    function wide() {
      Object.assign(dest,overview);tour(false);
    }
    function landing() {
      Object.assign(dest,approach);tour(false);
    }
    function district(id) {
      const sites=model.sites.filter(s=>s.district===id);
      if(!sites.length) return wide();
      const x=sites.reduce((sum,p)=>sum+p.x,0)/sites.length;
      const z=sites.reduce((sum,p)=>sum+p.z,0)/sites.length;
      const span=Math.max(...sites.map(p=>Math.hypot(p.x-x,p.z-z)));
      Object.assign(dest,{heading:Math.atan2(-x,z),tilt:.92,distance:Math.max(36,span*2.68+8),x,y:1.3,z});
      tour(false);
    }
    function sync(state,id,path,{extra,instant,inspect,solo,animate}) {
      motion.stop();dirty=true;
      if (focus!==id) {
        if (id===null || id===L.colony) wide();
        else district(id);
      }
      focus=id;chosen=model.files.get(path);
      const transition=isolated!==solo;
      isolated=solo;
      camera.fov=isolated ? .32 : .74;
      const moving=station.sync(state,id,path,extra,isolated,animate && !reduced.matches);
      if(moving?.length) motion.grow(moving);
      globe.sync(state,id===null);
      bodies.setSurface(id!==null,isolated);
      scene.clearColor=isolated ? new B.Color4(.087,.087,.096,1) : new B.Color4(.018,.027,.05,1);
      if (isolated) {
        const plot=station.city.plots[chosen.plot];
        Object.assign(dest,{x:plot.node.position.x,y:plot.height*.456,z:plot.node.position.z-.25});
        const framing=Math.max(21.6,plot.height*4.27);
        dest.distance=cameraRange(dest.distance*framing/inspectionDistance);
        inspectionDistance=framing;
        if (transition || inspect) {
          Object.assign(dest,{heading:.32,tilt:.136,distance:framing});
          tour(false);
          Object.assign(pose,dest);
        }
      } else if (chosen && (inspect || transition)) {
        const plot=station.city.plots[chosen.plot];
        Object.assign(dest,{x:plot.node.position.x,y:plot.height*.42,z:plot.node.position.z,
          heading:.33-plot.node.rotation.y,tilt:.64,distance:Math.max(12,plot.height*1.85)});
        tour(false);
      }
      if (instant && !chosen) wide();
      if (instant || transition) Object.assign(pose,dest);
    }
    function watch(extra) {
      const plot=station.city.plots[chosen.plot];
      const framing=Math.max(20.1,(Math.max(plot.cap.y+3.98,plot.height)+2.13)*2.27);
      camera.fov=.48;
      bodies.setSurface(true,false);
      inspectionDistance=framing;
      Object.assign(dest,{heading:.295,tilt:.097,distance:framing,y:Math.max(plot.cap.y+3.98,plot.height)*.476});
      Object.assign(pose,dest);
      tour(false);
      const site=motion.watch(plot,extra?plot.decks-1:0);
      station.worksite(site,plot);
    }
    function reset() {
      Object.assign(dest,{yaw:0,pitch:0,zoom:1});
      select(null);
    }
    const keys=Object.keys(pose);
    function fly(dt) {
      if (flight && !reduced.matches && focus!==null) dest.heading+=dt*.084;
      const k=reduced.matches?1:1-Math.exp(-dt*5.6);
      for(const key of keys) {
        const delta=dest[key]-pose[key];
        pose[key]=Math.abs(delta)<.0001?dest[key]:pose[key]+delta*k;
      }
      if (focus===null) {
        const radius=10*Math.hypot(1,1/(Math.min(.84,width/height*.8)*Math.tan(camera.fov/2)))/pose.zoom;
        const reach=radius*Math.cos(pose.pitch);
        camera.position.set(reach*Math.sin(pose.yaw),radius*Math.sin(pose.pitch),-reach*Math.cos(pose.yaw));
        aim.set(0,0,0);
      } else {
        // In portrait the span from the stair rails to the far corners limits the framing.
        const fit=isolated ? Math.max(1,(motion.inWorksite()?26:27)*height/(width*inspectionDistance)) : clamp(height/width*1.16,1,2.45);
        const distance=pose.distance*fit;
        const reach=distance*Math.cos(pose.tilt);
        aim.set(pose.x,pose.y,pose.z);
        camera.position.set(aim.x+reach*Math.sin(pose.heading),aim.y+distance*Math.sin(pose.tilt),aim.z-reach*Math.cos(pose.heading));
      }
      camera.setTarget(aim);
    }
    const pin=new V();
    function mark() {
      if (!chosen || focus===null || isolated) { locator.hidden=true; return; }
      const plot=station.city.plots[chosen.plot];
      pin.copyFrom(plot.node.position);pin.y=plot.height;
      const p=V.Project(pin,identity,scene.getTransformMatrix(),new B.Viewport(0,0,width,height));
      locator.hidden=p.z<0 || p.z>1 || p.x<12 || p.x>width-12 || p.y<12 || p.y>height-12;
      locator.style.transform='translate('+Math.round(p.x-10)+'px,'+Math.round(p.y-10)+'px)';
    }
    function rotate(dx,dy) {
      if (flight && (dx || dy)) tour(false);
      if (focus===null) {
        dest.yaw-=dx; dest.pitch=clamp(dest.pitch+dy,-1.36,1.36);
      } else {
        dest.heading-=dx; dest.tilt=clamp(dest.tilt+dy,!isolated ? .12 : motion.inWorksite() ? .035 : -1.56,1.56);
      }
    }
    function zoom(amount) {
      if (focus===null) dest.zoom=clamp(dest.zoom*Math.exp(amount),.66,1.95);
      else dest.distance=cameraRange(dest.distance*Math.exp(-amount));
    }
    let drag=null;
    canvas.onpointerdown=e=>{
      canvas.setPointerCapture(e.pointerId);
      drag={id:e.pointerId,x:e.clientX,y:e.clientY,moved:0};
    };
    canvas.onpointermove=e=>{
      if (!drag || drag.id!==e.pointerId) return;
      const dx=e.clientX-drag.x, dy=e.clientY-drag.y;
      drag.x=e.clientX; drag.y=e.clientY; drag.moved+=Math.abs(dx)+Math.abs(dy);
      rotate(dx*.008,dy*.007);
    };
    canvas.onpointercancel=()=>{ drag=null; };
    canvas.onpointerup=e=>{
      const click=drag && drag.id===e.pointerId && drag.moved<6;
      drag=null;
      if (!click || isolated) return;
      const rect=canvas.getBoundingClientRect();
      const found=scene.pick(e.clientX-rect.left,e.clientY-rect.top);
      const info=found?.pickedMesh?.metadata;
      if (info && Number.isInteger(info.district)) select(info.district);
      if (focus!==null && Number.isInteger(info?.plot)) {
        const site=model.sites[info.plot];
        if (site) select(site.district,site.path);
      }
    };
    canvas.addEventListener('wheel',e=>{
      e.preventDefault(); zoom(-clamp(e.deltaY*.0018,-.26,.26));
    },{passive:false});
    canvas.onkeydown=e=>{
      const moves={ ArrowRight:[.19,0], ArrowLeft:[-.19,0], ArrowUp:[0,.14], ArrowDown:[0,-.14] };
      if (Object.hasOwn(moves,e.key)) { e.preventDefault(); rotate(...moves[e.key]); }
      if (e.key==='+' || e.key==='=') zoom(.2);
      if (e.key==='-') zoom(-.2);
    };

    function resize() {
      dirty=true;
      width=Math.max(1,canvas.clientWidth);height=Math.max(1,canvas.clientHeight);
      engine.setHardwareScalingLevel(1/Math.min(1.5,devicePixelRatio||1));
      engine.resize();
    }
    resize();
    const observer=new ResizeObserver(resize);
    observer.observe(canvas);
    engine.onContextRestoredObservable.add(()=>{dirty=true;});
    engine.runRenderLoop(()=>{
      if(document.hidden) return;
      // The site has moving clouds. Hold a settled map or inspection still until input,
      // resize, a model change or a context restore invalidates that frame.
      const dt=Math.min(engine.getDeltaTime()/1000,.1);
      if(byId('loading').hidden) motion.tick(dt);
      const animated=!reduced.matches && (flight || (focus!==null && !isolated));
      const still=!animated && scene.activeCamera===camera && keys.every(key=>pose[key]===dest[key]);
      if(still && !dirty) return;
      fly(dt);
      if(!reduced.matches && focus!==null && !isolated) bodies.update(dt);
      scene.render();
      dirty=!still || !scene.isReady();
      labels(scene,camera,width,height,focus===null);
      mark();
    });
    scene.executeWhenReady(()=>{dirty=true;byId('loading').hidden=true;});
    window.addEventListener('pagehide',e=>{
      if(e.persisted) return;
      observer.disconnect();engine.stopRenderLoop();scene.dispose();engine.dispose();
    });
    return {sync,reset,zoom,wide,landing,watch,pause:motion.pause};
  };
})(window.AUR.living,BABYLON);
