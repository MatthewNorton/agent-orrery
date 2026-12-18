// Two scales, one engine. Atlas positions live on the rocky globe, engineering dimensions on the ground.
'use strict';
(function (L,B) {
  const V=B.Vector3;
  const byId=id=>document.getElementById(id);
  const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
  function atlas(scene,model) {
    const coords=[[-.54,.56],[.31,.63],[-.29,.01],[.64,.07],[-.53,-.53],[.26,-.53]];
    const light=new B.StandardMaterial('navigation beacon',scene);
    light.disableLighting=true;
    light.emissiveColor=B.Color3.FromHexString('#ffb46e');
    const districts=model.districts.map(({id})=>{
      const [x,y]=coords[id];
      const up=new V(x,y,-Math.sqrt(1-x*x-y*y)),anchor=up.scale(10.03);
      const marker=B.MeshBuilder.CreateSphere('site',{diameter:.17,segments:8},scene);
      marker.position.copyFrom(anchor); marker.material=light; marker.metadata={district:id};
      return {up,anchor,marker,visible:()=>marker.isEnabled()};
    });
    const routes=model.connections.map(({a,b})=>{
      const points=Array.from({length:65},(_,i)=>V.Lerp(districts[a].up,districts[b].up,i/64)
        .normalize().scaleInPlace(10.04+.38*Math.sin(Math.PI*i/64)));
      const path=B.MeshBuilder.CreateLines('shared commits',{points},scene);
      path.color=B.Color3.FromHexString('#fde5be'); path.isPickable=false;
      return {a,b,path};
    });
    function sync(state,show) {
      for(const d of state.districts) {
        const mesh=districts[d.id].marker;
        mesh.setEnabled(show && d.buildings>0);
        mesh.scaling.setAll(.6+.22*Math.sqrt(d.buildings));
      }
      const links=state.connections.slice(0,6);
      for(const route of routes) {
        const edge=links.find(e=>e.a===route.a && e.b===route.b);
        route.path.setEnabled(show && !!edge);
        if (edge) route.path.alpha=.24+.56*edge.weight/links[0].weight;
      }
    }
    return {districts,sync};
  }

  function markers(city, model, select) {
    const svg = byId('leaders'), labels = byId('markers');
    const items = model.districts.map(d => {
      const button = document.createElement('button');
      const caption = document.createElement('span');
      caption.textContent = d.name;
      button.append(caption); button.setAttribute('aria-label','Explore '+d.path);
      button.onclick = () => select(d.id);
      labels.append(button);
      const line = document.createElementNS(svg.namespaceURI,'path');
      const dot = document.createElementNS(svg.namespaceURI,'circle');
      dot.setAttribute('r','3');
      svg.append(line,dot);
      return {button,line,dot,...city.districts[d.id]};
    });
    let previous = '';
    const identity = B.Matrix.Identity();
    return (scene,camera,width,height,show) => {
      if (!show) {
        if (previous!=='hidden') {
          previous='hidden';
          labels.hidden=true;
          svg.style.display='none';
        }
        return;
      }
      const signature = [camera.position.x,camera.position.y,camera.position.z,width,height,show,
        ...items.map(i => i.visible())].join(',');
      if (signature===previous) return;
      previous=signature;
      labels.hidden=false;
      svg.style.display='';
      const screen = new B.Viewport(0,0,width,height);
      const sides=[[],[]];
      for (const m of items) {
        const p = V.Project(m.anchor,identity,scene.getTransformMatrix(),screen);
        const visible = m.visible() && V.Dot(camera.position,m.up)>10 &&
          p.x>0 && p.x<width && p.y>0 && p.y<height;
        m.button.hidden = !visible;
        m.line.style.display = m.dot.style.display = visible ? '' : 'none';
        if (visible) sides[Number(p.x>=width/2)].push({m,p});
      }
      const margin = Math.max(18,(width-Math.min(height*.98,width*.86))/2-68);
      sides.forEach((side,right) => {
        side.sort((a,b) => a.p.y-b.p.y);
        let last = width<550 ? 78 : 47;
        side.forEach(({m,p},i) => {
          const band = (height-(width<550 ? 160 : 92))/(side.length+1);
          const aim = (width<550 ? 80 : 46)+(i+1)*band;
          const y=clamp(.64*p.y+.36*aim,last+44,height-46-(side.length-i-1)*44);
          last=y;
          const w = m.button.offsetWidth;
          const x=right ? width-margin-w : margin;
          m.button.style.transform = 'translate('+Math.round(x)+'px,'+Math.round(y-22)+'px)';
          const end = right ? x : x+w;
          const bend = end+(right?-1:1)*Math.min(36,Math.abs(end-p.x)*.5);
          m.line.setAttribute('d','M'+p.x+' '+p.y+' L'+bend+' '+y+' H'+end);
          m.dot.setAttribute('cx',p.x); m.dot.setAttribute('cy',p.y);
        });
      });
    };
  }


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
    const city=L.settlement(scene,structures,materials);
    for(const mesh of yard.getChildMeshes()) mesh.receiveShadows=true;
    let previousMode;
    function sync(state,id,path,extra,isolate) {
      root.setEnabled(id!==null);
      if (id===null) { previousMode=undefined;return; }
      structures.setEnabled(state.districts[id].buildings>0);
      for(const item of [yard,ground,rocks]) item.setEnabled(!isolate);
      const changed=city.sync(state,id,path,extra,isolate);
      if (!changed && previousMode===isolate) return;
      previousMode=isolate;
      const center=isolate ? city.plots[model.files.get(path).slot].node.position : V.Zero();
      key.position.copyFrom(key.direction.scale(-129)).addInPlace(center);
      key.shadowFrustumSize=isolate ? 15 : 120;
      scene.environmentIntensity=isolate ? .39 : .21;
      const meshes=structures.getChildMeshes().filter(mesh=>mesh.isEnabled());
      map.renderList=[rocks,...meshes];
      map.resetRefreshCounter();
    }
    return {sync,city};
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
    const globe=atlas(scene,model);
    const labels=markers(globe,model,select);
    const station=installation(scene,model);
    const approach={heading:-.255,tilt:.155,distance:42,x:0,y:4.9,z:-7.5};
    const pose={yaw:0,pitch:0,zoom:1,...approach},dest={...pose};
    const aim=new V(),identity=B.Matrix.Identity();
    let dirty=true,isolated=false,flight=false,focus=null,chosen=null,width=0,height=0;
    let inspectionDistance=21.6;
    const cameraRange=distance=>clamp(distance,isolated?6.2:8.6,127);
    const locator=byId('locator');
    function tour(run) {
      flight=run;
      byId('tour').setAttribute('aria-pressed',String(run));
      byId('tour').textContent=run?'Stop flight':'Fly around';
    }
    byId('tour').onclick=()=>tour(!flight);
    function wide() {
      Object.assign(dest,approach);tour(false);
    }
    function sync(state,id,path,extra,instant,inspect,solo) {
      dirty=true;
      if (focus!==id) wide();
      focus=id;chosen=model.files.get(path);
      const transition=isolated!==solo;
      isolated=solo;
      camera.fov=isolated ? .32 : .74;
      station.sync(state,id,path,extra,isolated);
      globe.sync(state,id===null);
      bodies.setSurface(id!==null,isolated);
      scene.clearColor=isolated ? new B.Color4(.087,.087,.096,1) : new B.Color4(.018,.027,.05,1);
      if (isolated) {
        const plot=station.city.plots[chosen.slot];
        Object.assign(dest,{x:plot.node.position.x,y:plot.height*.456,z:plot.node.position.z-.25});
        const framing=Math.max(21.6,plot.height*4.27);
        dest.distance=cameraRange(dest.distance*framing/inspectionDistance);
        inspectionDistance=framing;
        if (transition || inspect) {
          Object.assign(dest,{heading:.32,tilt:.136,distance:framing});
          tour(false);
          Object.assign(pose,dest);
        }
      } else if (transition) {
        wide();
        Object.assign(pose,dest);
      } else if (inspect && chosen) {
        const plot=station.city.plots[chosen.slot];
        Object.assign(dest,{x:plot.node.position.x,y:plot.height*.42,z:plot.node.position.z,
          heading:.33,tilt:.56,distance:Math.max(11,plot.height*1.73)});
        tour(false);
      }
      if (instant && !chosen) wide();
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
        const fit=isolated ? Math.max(1,27*height/(width*inspectionDistance)) : clamp(height/width*.93,1,1.84);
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
      const plot=station.city.plots[chosen.slot];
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
        dest.heading-=dx; dest.tilt=clamp(dest.tilt+dy,isolated?-1.56:.12,1.56);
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
      if (!click) return;
      const rect=canvas.getBoundingClientRect();
      const found=scene.pick(e.clientX-rect.left,e.clientY-rect.top);
      const info=found?.pickedMesh?.metadata;
      if (info && Number.isInteger(info.district)) select(info.district);
      if (focus!==null && Number.isInteger(info?.slot)) {
        const path=model.districts[focus].files[info.slot]?.path;
        if (path) select(focus,path);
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
      const animated=!reduced.matches && (flight || (focus!==null && !isolated));
      const still=!animated && scene.activeCamera===camera && keys.every(key=>pose[key]===dest[key]);
      if(still && !dirty) return;
      const dt=Math.min(engine.getDeltaTime()/1000,.1);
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
    return {sync,reset,zoom,wide};
  };
})(window.AUR.living,BABYLON);
