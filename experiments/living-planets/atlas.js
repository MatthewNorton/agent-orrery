// Folder beacons, orbital routes, labels and their leader lines.
'use strict';
(function (L,B) {
  const V=B.Vector3;
  const byId=id=>document.getElementById(id);
  const clamp=B.Scalar.Clamp;
  L.makeAtlas=function(scene,model) {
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
  };

  L.markers=function(city, model, select) {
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
  };
})(window.AUR.living,BABYLON);
