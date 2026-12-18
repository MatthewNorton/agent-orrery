// @ts-check
// Local frame shared by the base, pressure decks and roof. The entry faces -Z.
// Y=0 is the shoe plane. One housing is 6.6 across the flats in Breakwater units.
'use strict';
(function (L) {
  const use=window.AUR.useShipModule;
  const {v,radial,TAU}=use('breakwater/fabrication');
  const {airlock}=use('breakwater/services');
  const halfWidth=3.3, halfDepth=2.08, clip=.58;
  const sill=.79, storey=L.sequence.height, gap=.37;
  function outline(w,d,k) {
    return [[-w+k,-d],[w-k,-d],[w,-d+k],[w,d-k],[w-k,d],[-w+k,d],[-w,d-k],[-w,-d+k]];
  }
  function section(inset=0) {
    return outline(halfWidth-inset,halfDepth-inset,clip-.45*inset);
  }
  function chamfer(g,mat,y0,y1,from,to) {
    const ring=(y,inset)=>section(inset).map(([x,z])=>v(x,y,z));
    g.join(mat,ring(y0,from),ring(y1,to));
  }
  // A window has two rising reveals, a dark gasket, then a recessed pane. Use the
  // eight individual rooms from the laboratory atlas without wrapping at its edge.
  function port(g,m,a,r,x,w,bay) {
    const normal=radial(a,1,0), h=.608;
    const polygon=(inset,depth)=>outline(w/2-inset,h/2-inset,.065-inset*.38)
      .map(([s,y])=>radial(a,r+depth,y+.547,s+x));
    let outer=polygon(0,.004);
    for(const [inset,depth,mat] of [[.021,.047,m.structural],[.044,.047,m.dark],[.059,.009,m.seam]]) {
      const inner=polygon(inset,depth);
      for(let i=0;i<8;i++) {
        const j=(i+1)%8;
        g.plate(mat,[outer[i],outer[j],inner[j],inner[i]],normal);
      }
      outer=inner;
    }
    const uv=outline(.5,.5,.087).map(([s,y])=>[(bay%8+.5+s*.98)/8,.5+y*.98]);
    g.plate(m.gallery,outer,normal,uv);
    // Fasten the frame through the two flanges. Corners stay clear of the mitres.
    for(const dx of [-1,1]) for(const dy of [-1,1]) {
      const anchor=radial(a,r+.046,.547+dy*.273,x+dx*(w/2-.093));
      g.tube(m.pipe,anchor,anchor.add(normal.scale(.008)),.012,.011,6);
    }
  }
  function windows(g,m,lower,accept) {
    for(const [a,r,n,step] of [[0,halfDepth,5,1.046],[Math.PI,halfDepth,5,1.046],
      [Math.PI/2,halfWidth,4,.735],[-Math.PI/2,halfWidth,4,.735]]) {
      for(let i=0;i<n;i++) {
        const x=(i-(n-1)/2)*step;
        if(lower && n===5 && i===2) continue;
        if(accept && !accept(a,i)) continue;
        const small=lower && n===5 && Math.abs(x)<1.1;
        port(g,m,a,r,small ? x*1.22 : x,small ? .565 : step-.055,i+(a<1?0:3));
      }
    }
  }
  function deck(g,m,lower) {
    chamfer(g,m.plating,0,.075,.07,0);
    g.slab(m.plating,section(),.075,storey-.042);
    chamfer(g,m.enamel,storey-.042,storey,0,.04);
    g.slab(m.dark,section(.04),storey-.003,storey);
    windows(g,m,lower);
    // Mark the lower outboard facets and put a louvered intake in each upper one.
    for(const s of [-1,1]) for(const t of [-1,1]) {
      const normal=v(s,0,t).normalize();
      const p=(side,y,r=.012)=>v(s*(halfWidth-clip/2+side+r),y,t*(halfDepth-clip/2-side+r));
      if(lower) {
        for(let i=-1;i<=1;i++) {
          const u=i*.078;
          g.plate(m.warning,[p(u-.06,.105),p(u-.01,.105),p(u+.043,.25),p(u-.007,.25)],normal);
        }
      } else {
        g.bar(m.dark,p(-.084,.622),p(.084,.622),.033,.257);
        for(let i=0;i<5;i++) g.bar(m.pipe,p(-.068,.547+i*.039,.029),p(.068,.547+i*.039,.029),.021,.012);
      }
    }
    for(const [x,z] of section(.01)) {
      g.tube(m.pipe,v(x,.084,z),v(x,.97,z),.014,.014,5);
      for(const y of [.14,.94]) g.tube(m.dark,v(x,y-.017,z),v(x,y+.017,z),.027,.027,6);
    }
  }
  function sectionEdge(path,i) {
    const [x,z]=path[i],[u,w]=path[(i+1)%path.length];
    const at=(t,y)=>v(x+(u-x)*t,y,z+(w-z)*t);
    return {at,axis:v(z-w,0,u-x)};
  }
  function services(g,m) {
    g.slab(m.seam,section(.208),0,gap);
    const path=section(.109);
    for(let i=0;i<8;i++) {
      const {at,axis}=sectionEdge(path,i);
      for(const [y,mat,r] of [[.075,m.pipe,.029],[.17,m.brass,.052],[.296,m.pipe,.038]]) {
        g.tube(mat,at(0,y),at(1,y),r,r,7);
      }
      if(i%2) continue;
      for(const t of [.055,.27,.5,.73,.945]) g.bar(m.structural,at(t,0),at(t,gap),.059,.181,axis);
      for(const t of [.183,.817]) {
        g.bar(m.foil,at(t-.035,.185),at(t+.035,.185),.229,.296);
        for(const j of [-1,0,1]) g.bar(m.pipe,at(t+j*.024,.049),at(t+j*.024,.323),.017,.239,axis);
      }
      for(const t of [.32,.68]) g.bar(m.lamp,at(t-.016,.325),at(t+.016,.325),.206,.03);
    }
  }

  function radiator(g,m,x,sign) {
    const z=sign*(halfDepth+.05);
    g.box(m.dark,x,.593,z,1.13,.631,.189);
    g.box(m.seam,x,.59,z+sign*.096,1.035,.54,.02);
    for(let i=0;i<=10;i++) g.box(m.pipe,x,.329+i*.052,z+sign*.118,1.044,.012,.036);
    for(const dx of [-.53,-.27,0,.27,.53]) g.box(m.structural,x+dx,.593,z+sign*.145,.022,.57,.033);
    const inboard=x-Math.sign(x)*.63;
    g.tube(m.brass,v(inboard,.42,z),v(inboard,.975,z),.037);
    g.tube(m.brass,v(inboard,.42,z),v(x,.42,z),.037);
  }
  function serviceFloor(g,m) {
    g.box(m.structural,0,.287,0,2.17,.131,3.76);
    for(const s of [-1,1]) {
      const x=s*1.065;
      g.girder(m.structural,v(x,.173,-1.93),v(x,.173,1.93),.107,.108);
      for(let i=0;i<3;i++) {
        const z=-1.124+i*1.117;
        g.box(m.dark,s*1.758,.337,z,.922,.119,.967);
        g.box(m.structural,s*1.758,.254,z,.633,.048,.578);
        g.box(m.plating,s*.517,.215,z,.923,.039,1.021);
      }
      for(let i=0;i<3;i++) {
        const x=s*(2.41+i*.123);
        g.tube(i===1?m.brass:m.pipe,v(x,.332,-1.62),v(x,.332,1.62),.038);
        for(const z of [-1.41,-.43,.42,1.431]) g.tube(m.dark,v(x,.332,z),v(x,.332,z+.047),.056);
      }
      g.box(m.seam,s*.54,.177,-1.252,.612,.056,.513);
      for(let n=0;n<7;n++) g.box(m.pipe,s*.54,.14,-1.454+n*.067,.556,.019,.019);
    }
  }
  function footings(g,m,side) {
    const path=section(.103);
    for(const i of [0,2,4,6]) {
      if(side!==undefined && side!==i) continue;
      const {at}=sectionEdge(path,i);
      for(const t of [0,.5,1]) {
        g.tube(m.structural,at(t,-.078),at(t,.065),.139,.128,10);
        g.tube(m.pipe,at(t,.065),at(t,.21),.072);
        g.tube(m.enamel,at(t,.165),at(t,.261),.131,.128,8);
      }
    }
  }
  function trestles(g,m,side) {
    const path=section(.103);
    for(let i=0;i<8;i++) {
      if(side!==undefined && i!==side && i!==side+1) continue;
      const {at,axis}=sectionEdge(path,i);
      g.girder(m.structural,at(0,.225),at(1,.225),.126,.115,axis);
      const bays=i%2 ? 1 : i%4 ? 4 : 6;
      for(let j=0;j<bays;j++) {
        const t=j/bays;
        g.bar(m.structural,at(t,.223),at(t,.74),.095,.118,axis);
        g.girder(m.structural,at(t,j%2?.235:.706),at(t+1/bays,j%2?.706:.235),.07,.091,axis);
      }
    }
  }
  function platform(g,m) {
    serviceFloor(g,m);
    g.slab(m.dark,section(.09),sill-.09,sill);
    g.box(m.dark,0,.515,0,4.84,.39,2.68);
    for(const s of [-1,1]) {
      g.girder(m.structural,v(0,.23,s*1.97),v(0,.23,0),.11,.13);
      for(const q of [-1,1]) {
        g.girder(m.structural,v(q*2.57,.222,s*1.93),v(q*1.1,.222,0),.116,.124);
        radiator(g,m,q*1.737,s);
      }
    }
  }
  function underframe(g,m) {
    footings(g,m);
    trestles(g,m);
    platform(g,m);
  }
  function hatch(g,m) {
    airlock(g,m,Math.PI,halfDepth+.087,.427,1.76,1.61);
    g.box(m.structural,0,.35,-2.49,1.32,.13,.33);
    for(const s of [-1,1]) {
      for(let i=-1;i<2;i++) {
        const x=s*.297+i*.081;
        g.plate(m.warning,[[x-.054,1.536],[x-.002,1.536],[x+.054,1.606],[x+.002,1.606]]
          .map(([x,y])=>v(x,y,-2.51)),v(0,0,-1));
      }
      for(const y of [.662,1.481]) {
        g.box(m.dark,s*.32,y,-2.511,.335,.009,.012);
        for(const x of [.16,.442]) g.tube(m.pipe,v(s*x,y,-2.508),v(s*x,y,-2.529),.019,.017,6);
      }
    }
    for(const s of [-1,1]) {
      g.tube(m.dark,v(s*.577*.28,1.22,-2.529),v(s*.577*.28,1.22,-2.588),.056,.049,8);
    }
    g.box(m.structural,-.785,1.171,-2.54,.174,.236,.149);
    g.box(m.lamp,-.785,1.216,-2.618,.095,.031,.016);
    g.box(m.dark,0,1.055,2.143,1.65,1.557,.178);
    g.box(m.plating,0,1.095,2.249,1.469,1.372,.077);
    for(const x of [-.29,0,.29]) {
      g.tube(m.structural,v(x,.967,2.28),v(x,.967,2.364),.11,.094,10);
      g.tube(m.dark,v(x,.967,2.365),v(x,.967,2.377),.065);
    }
    for(const x of [-.502,.502]) {
      g.box(m.dark,x,1.389,2.316,.317,.382,.064);
      for(let j=0;j<7;j++) g.box(m.pipe,x,1.252+j*.047,2.36,.292,.021,.023);
    }
  }
  function stairs(g,m) {
    for(let i=0;i<4;i++) {
      const y=.087+i*.096,z=-3.148+i*.146;
      g.box(m.structural,0,y,z,1.173,.057,.146);
      g.box(m.enamel,0,y+.021,z-.074,1.165,.016,.016);
      for(let j=-3;j<=3;j++) g.box(m.dark,j*.14,y+.03,z,.015,.009,.127);
    }
    for(const side of [-1,1]) {
      const x=side*.577;
      g.bar(m.dark,v(x,.036,-3.213),v(x,.354,-2.64),.075,.104);
      for(const y of [.275,.483]) g.tube(m.brass,v(x,y,-3.194),v(x,y+.359,-2.616),.018,.018,7);
      for(const [z,y] of [[-3.194,0],[-2.616,.359]]) g.tube(m.brass,v(x,y,z),v(x,y+.483,z),.022,.022,7);
      g.tube(m.pipe,v(x,-.063,-3.194),v(x,.067,-3.194),.061);
    }
  }
  function entrance(g,m) {
    hatch(g,m);
    stairs(g,m);
  }
  function cooler(g,m,x) {
    g.box(m.dark,x,.452,.334,1.164,.325,1.029);
    for(let j=0;j<6;j++) g.box(m.pipe,x,.341+j*.043,-.201,1.05,.011,.054);
    for(const s of [-1,1]) {
      g.box(m.structural,x+s*.548,.459,.334,.056,.309,1.084);
      const axis=y=>v(x+s*.253,y,.35);
      g.tube(m.pipe,axis(.603),axis(.656),.222,.22,20);
      g.tube(m.seam,axis(.656),axis(.662),.194,.194,20);
      for(let j=0;j<4;j++) {
        const arm=radial(j*TAU/8,.189,0);
        g.bar(m.structural,axis(.673).add(arm),axis(.673).subtract(arm),.015,.013);
      }
      g.tube(m.pipe,axis(.655),axis(.689),.05);
    }
  }
  function aerial(g,m) {
    const x=2.079,z=-1.111;
    g.box(m.structural,x,.41,z,.401,.312,.361);
    for(const s of [-1,1]) {
      const p=y=>v(x+s*.111,y,z);
      g.tube(m.pipe,p(.526),p(1.03),.029);
      g.tube(m.enamel,p(.69),p(.908),.063);
      g.tube(m.pipe,p(1.01),p(1.284+s*.046),.013,.008,6);
    }
    g.tube(m.pipe,v(x,.55,z),v(x+.228,.835,z),.028);
    const hub=v(x+.228,.835,z);
    const dir=v(.62,.61,-.491).normalize();
    const right=BABYLON.Vector3.Cross(dir,v(0,1,0)).normalize();
    const up=BABYLON.Vector3.Cross(dir,right);
    function ring(r) {
      return Array.from({length:20},(_,i)=>{
        const a=i*TAU/20;
        return hub.add(dir.scale(1.57*r*r)).add(right.scale(r*Math.cos(a))).add(up.scale(r*Math.sin(a)));
      });
    }
    let row=ring(0);
    for(let i=1;i<=4;i++) {
      const next=ring(.052*i);
      for(let j=0;j<20;j++) {
        const k=(j+1)%20;
        const quad=[row[j],row[k],next[k],next[j]];
        g.plate(m.enamel,quad,dir); g.plate(m.structural,quad,dir.negate());
      }
      row=next;
    }
    g.tube(m.dark,hub,hub.add(dir.scale(.175)),.016);
  }
  function lid(g,m,side) {
    if(side===undefined) {
      chamfer(g,m.plating,0,.252,.04,.318);
      g.slab(m.structural,section(.318),.252,.293,m.plating);
    } else {
      const foot=section(.04), seat=section(.318);
      for(const i of [side,side+1]) {
        const j=(i+1)%8;
        const [x,z]=foot[i],[u,w]=foot[j];
        const normal=v(w-z,.83,x-u);
        g.plate(m.plating,[v(x,0,z),v(u,0,w),v(seat[j][0],.252,seat[j][1]),
          v(seat[i][0],.252,seat[i][1])],normal);
        g.slab(m.structural,[seat[i],seat[j],[0,0]],.252,.293,m.plating);
      }
    }
    const row=section(.38);
    for(let i=0;i<8;i++) {
      if(side!==undefined && i!==side && i!==side+1) continue;
      const [x,z]=row[i], [u,w]=row[(i+1)%8];
      g.tube(m.brass,v(x,.438,z),v(u,.438,w),.012,.012,6);
      const n=Math.ceil(Math.hypot(x-u,z-w)/.57);
      for(let j=0;j<n;j++) {
        const p=v(x+(u-x)*j/n,.293,z+(w-z)*j/n);
        g.tube(m.pipe,p,p.add(v(0,.147,0)),.012,.012,5);
      }
      if(i%2) g.tube(m.lamp,v(x,.432,z),v(x,.481,z),.022);
    }
  }
  function plant(g,m,far,stage=0) {
    for(const side of [-1,1]) {
      if(stage && stage!==(side<0?1:2)) continue;
      cooler(g,m,side*1.232);
      g.box(m.dark,side*1.57,.301,-1.181,.437,.044,.39);
      for(let j=0;j<6;j++) g.box(m.pipe,side*1.57,.33,-1.334+j*.061,.401,.014,.013);
    }
    if(!stage || stage===3) aerial(g,m);
  }
  function roof(g,m,equipment) {
    lid(g,m);
    (equipment || plant)(g,m);
  }
  L.habitat={underframe,footings,trestles,platform,entrance,hatch,stairs,roof,lid,plant,services,deck,windows,sill,storey,gap,section,sectionEdge};
})(window.AUR.living);
