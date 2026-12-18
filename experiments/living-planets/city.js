// Each path keeps a fixed plot throughout the replay. Repeated components share mesh buffers.
'use strict';
(function (L,B) {
  const {base,deck,services,roof,sill,storey,gap}=L.habitat;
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
    return {
      foot:template('pressure lock and base',base),
      lower:template('entrance deck',(g,m)=>deck(g,m,true)),
      upper:template('residential deck',(g,m)=>deck(g,m,false)),
      joint:template('service chase',services),
      cap:template('communications and cooling',roof),
    };
  }

  // Two service roads run north away from the apron. Leave a survey gap behind the dish.
  function lot(index) {
    const row=Math.floor(index/6), col=Math.floor(index%6/2);
    const sign=index%2===0 ? 1 : -1;
    return {x:sign*(14+8.3*col),z:-15+row*7.62+(sign<0 && !col && row>=3 ? 9 : 0)};
  }
  function bay(scene,parent,parts,index) {
    const node=new B.TransformNode('plot '+index,scene);
    node.parent=parent;
    const {x,z}=lot(index);
    node.position.set(x,0,z);
    function add(source,y) {
      const item=source.instantiateHierarchy(node);
      item.position.y=y;
      item.setEnabled(true);
      for(const mesh of item.getChildMeshes()) {
        mesh.metadata={slot:index};
        mesh.isPickable=true;
      }
      return item;
    }
    add(parts.foot,0);
    add(parts.lower,sill);
    const cap=add(parts.cap,sill+storey);
    const levels=[];
    node.setEnabled(false);
    function set(decks) {
      node.setEnabled(decks>0);
      while(levels.length<decks-1) {
        const baseY=sill+storey+levels.length*(storey+gap);
        levels.push([add(parts.joint,baseY),add(parts.upper,baseY+gap)]);
      }
      levels.forEach(([joint,floor],i)=>{
        joint.setEnabled(i<decks-1);
        floor.setEnabled(i<decks-1);
      });
      cap.position.y=sill+storey+Math.max(0,decks-1)*(storey+gap);
      return cap.position.y+1.33;
    }
    return {node,set,decks:0};
  }
  L.settlement=function(scene,root,m) {
    const parts=kit(scene,m), plots=[];
    function sync(state,id,path,extra,isolate) {
      const district=state.districts[id];
      while(plots.length<district.buildings) plots.push(bay(scene,root,parts,plots.length));
      let changed=false;
      for(const [i,plot] of plots.entries()) {
        const file=district.files[i];
        const n=file ? state.visits.get(file.path) || 0 : 0;
        const selected=file?.path===path;
        const decks=L.deckCount(isolate && !selected ? 0 : n,extra && selected);
        if (plot.decks===decks) continue;
        plot.decks=decks;
        plot.height=plot.set(decks);
        changed=true;
      }
      return changed;
    }
    return {sync,plots};
  };
})(window.AUR.living,BABYLON);
