// @ts-check
// Each path keeps a fixed plot throughout the replay. Repeated components share mesh buffers.
'use strict';
(function (L,B) {
  const {underframe,entrance,deck,services,roof,sill,storey,gap,section}=L.habitat;
  // A strip of eight labs occupies the same UV cells as the dock's window material.
  // Dark backs, instrument racks and work lights vary independently by room.
  function labs(scene) {
    const tex=new B.DynamicTexture('lab lights',{width:2048,height:144},scene,true);
    const ctx=tex.getContext(), rand=window.AUR.worlds.math.lcg(291);
    const box=(x,y,w,h,ink)=>{ctx.fillStyle=ink;ctx.fillRect(x,y,w,h);};
    for(let n=0;n<8;n++) {
      ctx.save();ctx.translate(n*256,0);
      ctx.beginPath();ctx.rect(0,0,256,144);ctx.clip();
      box(0,0,256,144,'#0e1015');
      const mid=110+rand()*30;
      const amber=ctx.createRadialGradient(mid,45,3,mid,46,137);
      amber.addColorStop(0,'#a15d24');amber.addColorStop(.53,'#492918');amber.addColorStop(1,'#111216');
      box(0,0,256,144,amber);
      for(let i=0;i<11;i++) {
        const x=i*25-2;
        box(x,18,2,82,'#2e201a'); box(x+2,24,1,76,'#674532');
        if(rand()>.53) box(x+4,34,19,23,'#271e1b');
      }
      for(const y of [15,19,34,89,123,129]) box(0,y,256,2,'#35271c');
      for(let i=0;i<5;i++) {
        const x=5+i*51, y=44+rand()*39;
        box(x,y,42,108-y,'#171619'); box(x+2,y+2,38,108-y-4,'#694631');
        box(x+3,y+3,36,108-y-6,'#252428');
        for(let j=0;j<29;j++) box(x+6+rand()*29,y+6+rand()*(98-y),1+rand()*4,1.8,
          rand()<.19?'#b0c4be':rand()<.1?'#feb867':'#57534b');
        box(x+15,107,6,9,'#171517');
      }
      box(8,110,240,3,'#9f7544');box(8,113,240,17,'#302820');
      for(let k=0;k<74;k++) box(rand()*252,110+rand()*29,3+rand()*14,1+rand()*4,'#17161c');
      for(const x of [1,24,218,241]) {
        const off=rand()*9;
        box(x+off,0,7,144,'#141316');box(x+off+6,0,1,144,'#704731');
      }
      const light=ctx.createRadialGradient(119,19,1,119,19,88);
      light.addColorStop(0,'#ffc268bd');light.addColorStop(1,'#e0852600');
      box(20,0,207,108,light);
      box(mid-46,11,92,11,'#2c1e10'); box(mid-42,15,84,6,'#ffac4c'); box(mid-40,16,80,3,'#fff9cf');
      const shade=ctx.createLinearGradient(0,0,0,144);
      shade.addColorStop(0,'#030406b0');shade.addColorStop(.24,'#161d2800');shade.addColorStop(.82,'#100f1055');shade.addColorStop(1,'#060913de');
      box(0,0,256,144,shade);
      ctx.restore();
    }
    tex.update();
    return tex;
  }
  function kit(scene,finishes) {
    // The base is much smaller than the dock. Keep the fine seams and rivets legible
    // at this scale without changing the stock paint or the ship's materials.
    function finish(original,name,tile) {
      const mat=new B.PBRMaterial(name,scene);
      mat.metadata={tile};
      for(const key of ['albedoTexture','bumpTexture','emissiveTexture','metallic','roughness','albedoColor']) {
        mat[key]=original[key];
      }
      return mat;
    }
    const m={...finishes};
    m.plating=finish(finishes.plating,'ceramic pressure panels',2.12);
    m.plating.albedoColor=new B.Color3(.91,.868,.811);
    m.plating.roughness=.49;
    m.gallery=finish(finishes.gallery,'laboratory pressure glass',5);
    m.gallery.albedoColor=new B.Color3(.31,.36,.42);
    m.gallery.emissiveTexture=labs(scene);
    m.gallery.albedoTexture=m.gallery.emissiveTexture;
    m.gallery.emissiveColor=new B.Color3(1.3,1.04,.82);
    m.warning=finish(finishes.brass,'safety enamel',1);
    m.warning.albedoColor=new B.Color3(.65,.156,.028);
    m.warning.metallic=.28;
    m.structural=finish(finishes.structural,'galvanized truss',1.41);
    function template(name,build) {
      const node=L.assembly(scene,null,name,g=>build(g,m));
      node.setEnabled(false);
      for(const mesh of node.getChildMeshes()) mesh.receiveShadows=true;
      return node;
    }
    L.equipment.finishes(scene,m);
    // Orbit uses the same footprint and seats with fewer small parts. The selected
    // file uses the inspection geometry even when it is still on the ground.
    const {v,radial}=window.AUR.useShipModule('breakwater/fabrication');
    function distantDeck(g,m) {
      g.slab(m.plating,section(),0,storey);
      for(const [a,r,n,step] of [[0,2.09,5,1.04],[Math.PI,2.09,5,1.04],
        [Math.PI/2,3.31,4,.74],[-Math.PI/2,3.31,4,.74]]) {
        for(let i=0;i<n;i++) {
          const x=step*(i-(n-1)/2),w=step*.435,t=i/8;
          const point=(u,y)=>radial(a,r,y,x+u);
          g.plate(m.gallery,[point(-w,.25),point(w,.25),point(w,.85),point(-w,.85)],
            radial(a,1,0),[[t,0],[t+.125,0],[t+.125,1],[t,1]]);
        }
      }
    }
    function parts(far) {
      const upper=template('residential deck',far?distantDeck:(g,m)=>deck(g,m,false));
      const foot=template('leveling frame',far?(g,m)=>{
        g.slab(m.dark,section(.13),-.04,sill);
        for(const [x,z] of section(.12)) g.box(m.structural,x,.395,z,.14,.79,.14);
      }:underframe);
      const door=template('pressure lock',far?(g,m)=>{
        g.box(m.structural,0,1.168,-2.27,1.68,1.58,.414);
        g.box(m.plating,0,1.12,-2.51,1.32,1.32,.103);
        g.box(m.dark,0,.31,-2.74,1.12,.29,.756);
        g.box(m.lamp,0,1.846,-2.551,.817,.059,.037);
      }:entrance);
      const joint=template('service chase',far?(g,m)=>{
        g.slab(m.dark,section(.138),0,gap);
        g.slab(m.brass,section(.095),.124,.189);
      }:services);
      const caps=L.equipment.build.map((builder,i)=>template(L.types[i]+' roof',(g,m)=>{
        if(far) {
          g.slab(m.plating,section(.16),0,.293);
          if(builder) builder(g,m,true);
          else {
            for(const s of [-1,1]) g.box(m.dark,s*1.221,.49,.314,1.171,.398,1.034);
            g.tube(m.pipe,v(2,.293,-1),v(2,1.33,-1),.042,.017,5);
          }
        } else roof(g,m,builder);
      }));
      return {foot,door,upper,lower:far?upper:template('entrance deck',(g,m)=>deck(g,m,true)),joint,caps};
    }
    return {far:parts(true),near:parts(false),materials:m};
  }

  function bay(scene,parent,parts,site,index) {
    const node=new B.TransformNode('plot '+index,scene);
    node.parent=parent;
    node.position.set(site.x,0,site.z);
    node.rotation.y=site.angle;
    function add(source,y) {
      const item=source.instantiateHierarchy(node);
      item.position.y=y;
      item.setEnabled(true);
      for(const mesh of item.getChildMeshes()) {
        mesh.metadata={plot:index};
        mesh.isPickable=true;
      }
      return {item,y,deck:source===parts.lower || source===parts.upper};
    }
    const stages=[add(parts.foot,0),add(parts.lower,sill),add(parts.door,0)];
    const cap=add(parts.caps[site.kind],sill+storey);
    const stageCount=decks=>decks ? 3+2*(decks-1) : 0;
    function set(decks) {
      node.setEnabled(decks>0);
      const count=stageCount(decks);
      while(stages.length<count) {
        const y=sill+storey+(stages.length-3)/2*(storey+gap);
        stages.push(add(parts.joint,y),add(parts.upper,y+gap));
      }
      stages.forEach(({item},i)=>item.setEnabled(i<count));
      cap.y=sill+storey+Math.max(0,decks-1)*(storey+gap);
      cap.item.position.y=cap.y;
      cap.item.setEnabled(true);
      return cap.y+L.equipment.height[site.kind];
    }
    node.setEnabled(false);
    function growth(from,decks) {
      return [...stages.slice(stageCount(from),stageCount(decks)),cap];
    }
    return {node,set,decks:0,kind:site.kind,stages,stageCount,cap,growth};
  }

  // Service lanes sit inside each row of airlocks. Share one curved segment per radius.
  function streets(scene,root,m,sites) {
    const {v,radial}=window.AUR.useShipModule('breakwater/fabrication');
    const road=new B.TransformNode('colony service lanes',scene);
    road.parent=root;
    const forms=new Map();
    const edge=Math.max(...sites.map(s=>s.radius));
    function lane(site) {
      const {radius,arc}=site;
      if(!forms.has(radius)) {
        const template=L.assembly(scene,null,'access road',g=>{
          const at=(t,r,y)=>radial(t*arc,radius-4.79+r,y).subtract(v(0,0,radius));
          for(let j=0;j<5;j++) {
            const a=j/5-.5,b=a+.2;
            g.bar(m.dark,at(a,0,.005),at(b,0,.005),1.64,.122);
            for(const side of [-1,1]) {
              g.bar(m.structural,at(a,side*.785,.083),at(b,side*.785,.083),.106,.083);
              g.bar(m.brass,at(a,side*.61,.069),at(b,side*.61,.069),.044,.018);
            }
            g.bar(m.enamel,at(a+.02,0,.073),at(b-.08,0,.073),.039,.009);
          }
          g.box(m.structural,0,.041,-3.562,1.337,.09,1.303);
          for(const x of [-.693,.693]) {
            g.box(m.brass,x,.086,-3.562,.044,.054,1.314);
            g.box(m.dark,x,.187,-3.912,.117,.247,.131);
            g.box(m.lamp,x,.321,-3.912,.102,.052,.123);
          }
          // The maintenance duct and catwalk cross the clear gap between adjacent plots.
          if(radius<edge) {
            g.bar(m.dark,at(.5,.85,.028),at(.5,8.79,.028),.756,.123);
            for(const shift of [-.025,.025]) {
              g.bar(m.pipe,at(.5+shift,.85,.114),at(.5+shift,8.79,.114),.078,.079);
            }
          }
        });
        for(const mesh of template.getChildMeshes()) mesh.receiveShadows=true;
        template.setEnabled(false);
        forms.set(radius,template);
      }
      const block=forms.get(radius).instantiateHierarchy(road);
      block.position.set(site.x,0,site.z);
      block.rotation.y=site.angle;
      block.setEnabled(true);
      return block;
    }
    const blocks=[];
    return (state,isolated)=>{
      road.setEnabled(!isolated);
      if(isolated) return;
      for(const [i,site] of sites.entries()) {
        const visible=state.visits.has(site.path);
        if(visible && !blocks[i]) blocks[i]=lane(site);
        blocks[i]?.setEnabled(visible);
      }
    };
  }

  function growPlot({parts,frame},amount) {
    const progress=window.AUR.worlds.math.clamp(amount)*parts.length;
    let frameY=null,changed=false;
    for(const [i,{item,y,deck}] of parts.entries()) {
      const local=progress-i;
      if(deck && local>=0 && local<.89) frameY=y;
      const show=local>=(deck ? .89 : .42);
      if(item.isEnabled(false)!==show) {
        item.setEnabled(show);
        changed=true;
      }
    }
    if(frameY!==null && frame.position.y!==frameY) {
      frame.position.y=frameY;
      changed=true;
    }
    if(frame.isEnabled(false)!==(frameY!==null)) {
      frame.setEnabled(frameY!==null);
      changed=true;
    }
    return changed;
  }

  L.growthSeconds=1.34;
  L.growPlots=function(groups,progress) {
    const span=groups.length===1 ? 1 : .64;
    let changed=false;
    for(let i=0;i<groups.length;i++) {
      const delay=groups.length===1 ? 0 : .36*i/(groups.length-1);
      if(growPlot(groups[i],(progress-delay)/span)) changed=true;
    }
    return changed;
  };

  L.settlement=function(scene,root,m,model) {
    const pave=streets(scene,root,m,model.sites);
    const parts=kit(scene,m), plots=[], near=new Map(), far=[];
    let siteKit,openFrame;
    function site() {
      return siteKit ||= L.worksite(scene,root,parts.materials);
    }
    // Colony playback only needs the silhouette of the exposed steel.
    function frame(node) {
      if(!openFrame) {
        openFrame=L.assembly(scene,null,'open frame',g=>{
          const m=parts.materials;
          for(const [x,z] of section(.14)) g.box(m.structural,x,storey/2,z,.118,storey,.118);
          for(const y of [.052,storey-.052])g.slab(m.dark,section(.129),y-.05,y+.05);
        });
        openFrame.setEnabled(false);
      }
      const frame=openFrame.instantiateHierarchy(node);
      for(const mesh of frame.getChildMeshes()) mesh.isPickable=false;
      return frame;
    }
    function sync(state,path,extra,isolate,animate) {
      pave(state,isolate);
      const moving=[];
      let changed=false;
      for(const [i,site] of model.sites.entries()) {
        const selected=site.path===path;
        const decks=L.deckCount(isolate && !selected ? 0 : state.visits.get(site.path)||0,extra && selected);
        const previous=plots[i];
        if(!decks && !previous) continue;
        let plot=previous;
        if(decks && selected) {
          if(!near.has(i)) near.set(i,bay(scene,root,parts.near,site,i));
          plot=near.get(i);
        } else if(decks) {
          plot=far[i] ||= bay(scene,root,parts.far,site,i);
        }
        const before=previous?.decks || 0;
        if(previous && previous!==plot) previous.node.setEnabled(false);
        const angle=isolate?0:site.angle;
        if(plot===previous && plot.decks===decks && plot.node.rotation.y===angle) continue;
        plots[i]=plot;
        plot.node.rotation.y=angle;
        plot.decks=decks;
        plot.height=plot.set(decks);
        if(animate && decks>before) {
          plot.frame ||= frame(plot.node);
          moving.push({parts:plot.growth(before,decks),frame:plot.frame});
        }
        changed=true;
      }
      return {changed,moving};
    }
    return {sync,plots,site};
  };
})(window.AUR.living,BABYLON);
