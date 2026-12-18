// @ts-check
// Field installation in Breakwater units. The mast axis is X=Z=0, +Y up, and the south
// berth extends down -Z. Its mating plane is shared with the hub. Never rescale the hull.
'use strict';
(function (L,B) {
  const use=window.AUR.useShipModule;
  const { Fabrication, v, TAU, radial }=use('breakwater/fabrication');
  const { AXLE_Y, BERTH_RADIUS, CUTTER_SCALE, GEAR, WHEEL_RADIUS }=use('breakwater/layout');
  const DECK=3.3;

  function assembly(scene,parent,name,build) {
    const root=new B.TransformNode(name,scene);
    root.parent=parent;
    const frame=new Fabrication(scene,root);
    build(frame);
    frame.finish();
    return root;
  }

  function berth(scene,root,m) {
    const hub=assembly(scene,root,'communications',g=>use('breakwater/hub').buildHub(g,m));
    hub.position.y=DECK;
    const dock=assembly(scene,root,'south dock',g=>use('breakwater/berth').buildBerth(g,m));
    dock.position.y=DECK;
    dock.rotation.y=Math.PI;
    const cutter=use('petrel/spacecraft').createPetrel(scene).root;
    cutter.parent=dock;
    cutter.position.set(0,CUTTER_SCALE*(WHEEL_RADIUS-AXLE_Y),BERTH_RADIUS);
    cutter.rotation.y=.19;
    cutter.scaling.setAll(CUTTER_SCALE);
    assembly(scene,cutter,'landing gear',g=>{
      for (const [x,z,mount] of GEAR) {
        const axle=v(x,AXLE_Y,z);
        g.tube(m.pipe,v(x,mount,z-.16),axle,.096,.074);
        g.tube(m.dark,v(x,mount,z+.43),axle,.059,.055);
        g.tube(m.tire,axle.add(v(-.118,0,0)),axle.add(v(.118,0,0)),WHEEL_RADIUS,WHEEL_RADIUS,16);
        for(const s of [-1,1]) g.tube(m.structural,axle.add(v(s*.118,0,0)),axle.add(v(s*.14,0,0)),.12,.10,8);
      }
    });
  }

  function cellMaterial(scene) {
    const tex=new B.DynamicTexture('photovoltaic grid',512,scene,true);
    const ctx=tex.getContext(),rand=window.AUR.worlds.math.lcg(11);
    ctx.fillStyle='#8b939c';ctx.fillRect(0,0,512,512);
    for(let i=0;i<8;i++) for(let j=0;j<16;j++) {
      const x=i*64,z=j*32;
      ctx.fillStyle=rand()>.5?'#1e344f':'#192e4b';ctx.fillRect(x+1,z+1,62,30);
      ctx.fillStyle='rgba(122,152,207,.47)';
      for(let n=2;n<63;n+=3) ctx.fillRect(x+n,z+1,.48,30);
      ctx.fillStyle='#8993a1';ctx.fillRect(x+1,z+15.6,62,.8);
    }
    tex.update();
    const mat=new B.PBRMaterial('solar laminate',scene);
    mat.albedoTexture=tex; mat.metallic=.45; mat.roughness=.25;
    return mat;
  }

  function power(scene,root,m) {
    const cells=cellMaterial(scene);
    assembly(scene,root,'collector wings',g=>{
      for(const sign of [-1,1]) for(let row=0;row<4;row++) {
        const x=sign*(11+row*6.72);
        for(const z of [-23,-29,-35]) {
          g.box(m.dark,x,.23,z,2.5,.62,1.48);
          g.tube(m.structural,v(x,.49,z),v(x,2.53,z),.26,.18);
          for(const s of [-1,1]) g.bar(m.pipe,v(x,.84,z),v(x+s*1.64,2.48+s*.46,z),.115,.13);
        }
        const p=(u,w,h=0)=>v(x+u,2.68+.28*u+h,w);
        g.tube(m.dark,p(0,-37,-.21),p(0,-21,-.21),.14);
        for(let k=0;k<4;k++) {
          const z=-37+k*4.1;
          const quad=[p(-2.66,z),p(2.66,z),p(2.66,z+3.94),p(-2.66,z+3.94)];
          g.plate(cells,quad,v(-.28,1,0),[[0,0],[1,0],[1,1],[0,1]]);
          for(let j=0;j<4;j++) g.bar(m.enamel,quad[j],quad[(j+1)%4],.058,.083);
          for(const side of [-1,1]) {
            const end=p(2.66*side,z+1.97);
            g.girder(m.structural,p(0,z+1.97,-.21),end,.085,.12);
          }
          g.plate(m.structural,quad.map(q=>q.subtract(v(0,.043,0))),v(.28,-1,0));
        }
      }
    });
  }

  function dish(scene,root,m) {
    const footing=assembly(scene,root,'receiver base',g=>{
      g.tube(m.dark,v(0,-.8,0),v(0,.9,0),3.95,3.42,24);
      g.tube(m.plating,v(0,.9,0),v(0,1.3,0),3.44,3.19,24);
      g.tube(m.structural,v(0,1.3,0),v(0,7.5,0),1.64,.96,20);
      for(let i=0;i<8;i++) g.girder(m.enamel,radial(i*TAU/8,2.94,1.3),radial(i*TAU/8,1.02,7.1),.22,.31,radial(i*TAU/8,1,0));
      g.band(m.brass,1.01,1.67,7.1,7.42);
      g.tube(m.structural,v(-1.25,7.52,0),v(1.25,7.52,0),.64,.64,24);
    });
    footing.position.set(L.dishPosition.x,0,L.dishPosition.z);
    const bowl=assembly(scene,footing,'tracking reflector',g=>{
      g.tube(m.dark,v(0,0,0),v(0,1.05,0),.62,1.03,24);
      const profile=r=>.91+.072*r*r;
      const rows=[];
      for(let i=0;i<=10;i++) rows.push([.46*i,profile(.46*i),m.plating]);
      for(let i=10;i>=0;i--) rows.push([.46*i,profile(.46*i)-.11,m.structural]);
      g.revolve(rows,0,TAU,64);
      for(let j=0;j<16;j++) {
        const a=j*TAU/16;
        g.bar(m.pipe,radial(a,.9,.88),radial(a,4.55,2.3),.065,.093);
        if (j%4===0) g.tube(m.dark,radial(a,4.16,profile(4.16)),v(0,5.5,0),.049);
      }
      g.tube(m.brass,v(0,5.16,0),v(0,5.85,0),.29,.15,16);
      g.pipeArc(m.enamel,4.58,profile(4.58),.069,0,TAU,64);
    });
    bowl.position.y=7.52;
    bowl.rotation.x=-.94;
  }

  L.assembly=assembly;
  L.harbor=function(scene,root,m) {
    berth(scene,root,m);
    power(scene,root,m);
    dish(scene,root,m);
  };
})(window.AUR.living,BABYLON);
