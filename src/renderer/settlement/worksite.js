// @ts-check
// The job site is shared between builds. Only one deck is open at a time.
// Sealed decks are always the selected plot's own model, including during a seek.
'use strict';
(function(L,B) {
  const H=L.habitat, W=L.workshop;
  const {liftPose,bayZ}=L.sequence;
  const {smooth}=window.AUR.worlds.math;

  L.worksite=function(scene,parent,m) {
    const root=new B.TransformNode('construction site',scene);
    root.parent=parent;
    const crane=L.crane(scene,root,m);
    const part=(name,draw)=>L.assembly(scene,root,name,g=>draw(g,m));
    part('stores and floodlights',W.supplies);
    const sides=[4,6,2,0];
    const pads=sides.map(i=>part('jack feet '+i,g=>H.footings(g,m,i)));
    const base=sides.map(i=>part('base truss '+i,g=>H.trestles(g,m,i)));
    const frame=sides.map(i=>part('steel bay '+i,g=>W.steel(g,m,i)));
    const platform=part('service platform',H.platform);
    const floor=part('floor joists',W.joists);
    const walls=[true,false].map(lower=>Array.from({length:5},(_,i)=>
      part('wall panel '+i,g=>W.facade(g,m,lower,i))));
    const hatch=part('airlock',H.hatch);
    const stairs=part('access steps',H.stairs);
    const lid=sides.map(i=>part('roof curb '+i,g=>H.lid(g,m,i)));
    const albedo=m.gallery.albedoColor.clone(),lit=m.gallery.emissiveColor.clone();
    let jib,roof,kind,plot,isolated;
    function power(amount) {
      if(!isolated) return; // The live streets share this window material.
      albedo.scaleToRef(.038+.962*amount,m.gallery.albedoColor);
      lit.scaleToRef(amount,m.gallery.emissiveColor);
    }
    function start(target,solo=true,clearance=0) {
      plot=target;
      isolated=solo;
      root.rotation.y=plot.node.rotation.y;
      root.position.copyFrom(plot.node.position);
      root.setEnabled(true);
      // Adjacent booms slew at separate heights above the same street.
      jib=plot.cap.y+2.73+clearance;
      crane.setHeight(jib);
      if(kind!==plot.kind) {
        kind=plot.kind;
        roof?.forEach(item=>item.dispose());
        const draw=L.equipment.build[kind] || H.plant;
        roof=[1,2,3].map(n=>part('equipment '+n,g=>draw(g,m,false,n)));
      }
      for(const mesh of root.getChildMeshes()) {
        mesh.receiveShadows=true;
        mesh.isPickable=false;
      }
    }
    // Move rigid subassemblies through their final approach. Using the same
    // phase fraction for all transforms also makes backward seeks reversible.
    function seat(node,amount,y=0,drop=.82,x=0,z=0) {
      node.setEnabled(amount>0);
      const travel=1-smooth(0,1,amount);
      node.position.set(x*travel,y+drop*travel,z*travel);
    }
    function paint({op,deck,t}) {
      const {stages,cap}=plot;
      const framing=op==='frame', lifting=op==='lift', sealing=op==='seal';
      const open=framing || lifting || sealing;
      const upper=deck>1;
      const next=deck || 1;
      const y=stages[plot.stageCount(next-1)+1].y;
      const pose=liftPose(op,t,y,!upper,jib);
      const footing=op==='foot', bracing=op==='base';
      const shell=op==='lid' || op==='plant' || op==='power';
      const fitting=op==='hatch';
      const finished=shell ? plot.decks : fitting ? 1 : next-1;
      pads.forEach((item,i)=>seat(item,bracing?1:footing?(t-i*.209)/.36:0,0,.31));
      base.forEach((item,i)=>seat(item,bracing?(t-i*.142)/.32:0,0,.63));
      seat(platform,bracing?(t-.68)/.32:0,0,1.24);
      stages[0].item.setEnabled(!footing && !bracing);
      stages[1].item.setEnabled(finished>=1);
      stages[2].item.setEnabled(finished>=1 && !fitting);
      seat(hatch,fitting?t/.6:0,0,.22,0,-1.31);
      seat(stairs,fitting?(t-.46)/.54:0,0,.08,0,-.87);
      for(let d=2;d<=plot.decks;d++) {
        const k=plot.stageCount(d-1);
        const chase=stages[k];
        seat(chase.item,d<=finished?1:deck===d?(op==='utility'?t:1):0,chase.y,.65);
        stages[k+1].item.setEnabled(d<=finished);
      }
      seat(floor,framing?t/.27:open?1:0,y,.55);
      frame.forEach((item,i)=>seat(item,framing?(t-.13-i*.18)/.33:open?1:0,y,1.17));

      // Lift only the two-window section. The remaining panels are fitted in
      // time-lapse order around the perimeter, with the camera-side wall last.
      for(const [row,panels] of walls.entries()) {
        const active=row===Number(upper);
        for(let i=0;i<4;i++) {
          const amount=active && sealing?(t-i*.216)/.35:0;
          const x=i===1?-.79:i===2?.79:0, z=i===0?.79:i===3?-.79:0;
          seat(panels[i],amount,y,.23,x,z);
        }
        const panel=panels[4];
        const waiting=footing || bracing || op==='utility' || framing;
        panel.setEnabled(active && (waiting || lifting || sealing));
        panel.position.set(pose.load.x-pose.targetX,pose.load.y,pose.load.z-bayZ);
      }
      crane.move(pose.hook,lifting);
      lid.forEach((item,i)=>seat(item,op==='plant'?1:op==='lid'?(t-i*.207)/.37:0,cap.y,.98));
      roof.forEach((item,i)=>seat(item,op==='plant'?(t-i*.307)/.38:0,cap.y,1.28));
      cap.item.setEnabled(op==='power');
      power(op==='power'?smooth(.08,.72,t):0);
    }
    function stop() {
      root.setEnabled(false);
      for(const {item,y} of plot.stages) item.position.y=y;
      plot.set(plot.decks);
      power(1);
    }
    return {root,start,paint,stop};
  };
})(window.AUR.living,BABYLON);
