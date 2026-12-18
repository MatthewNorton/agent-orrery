// @ts-check
// Interchangeable roof equipment. Every mount seats on the 0.293-high pressure lid.
// -Z faces the hatch. The split dome, barrel vault and paired tanks share its footprint.
'use strict';
(function (L,B) {
  const { v,radial,TAU }=window.AUR.useShipModule('breakwater/fabrication');
  const seat=.293;
  function finishes(scene,m) {
    function finish(name,hex,metal,rough,light=0) {
      const mat=new B.PBRMaterial(name,scene);
      mat.albedoColor=B.Color3.FromHexString(hex).toLinearSpace();
      mat.metallic=metal;mat.roughness=rough;
      mat.emissiveColor=mat.albedoColor.scale(light);
      return mat;
    }
    m.optics=finish('multicoated objective','#19192e',.48,.083,.12);
    m.saffron=finish('industrial ochre','#e39826',.34,.42);
    m.crops=finish('lit growing beds','#839447',.05,.87,.42);
    m.sprout=finish('new leaf tips','#b9b044',.06,.61,.58);
    m.glass=finish('thermal glass','#176058',.41,.17,.18);
    m.glass.alpha=.29;
    m.glass.backFaceCulling=true;
  }

  // Stage zero makes the complete model. The three other values build the
  // individual roof sections from these same datums for the construction view.
  function observatory(g,m,far,stage=0) {
    const y=.748,rx=2.44,rz=1.91,height=2.45;
    // Two halves of an ellipsoid, cut along parallel rails so the aperture has real depth.
    const point=(x,t,lift=0)=>{
      const arc=Math.sqrt(Math.max(0,1-(x/rx)**2));
      return v(x,y+Math.sin(t)*(height*arc+lift),-Math.cos(t)*(rz*arc+lift));
    };
    const n=far?12:28, hoops=far?5:11;
    for(const side of [-1,1]) {
      if(stage && stage!==(side<0?2:3)) continue;
      for(let i=0;i<n;i++) {
        const t=i*Math.PI/n,u=(i+1)*Math.PI/n;
        for(let k=0;k<hoops;k++) {
          const x=j=>side*rx*Math.sin(.249+(Math.PI/2-.249)*j/hoops);
          const a=x(k),b=x(k+1);
          const normal=point((a+b)/2,(t+u)/2).subtract(v(0,y,0)).normalize();
          g.plate(m.plating,[point(a,t),point(b,t),point(b,u),point(a,u)],normal);
          if (!far && k%3===1) g.bar(m.structural,point(a,t),point(a,u),.013,.015,normal);
        }
        const r=side*.604;
        g.bar(m.structural,point(r,t),point(r,u),.16,.143,v(0,Math.sin(t),-Math.cos(t)));
        if(!far) g.bar(m.enamel,point(r,t,.086),point(r,u,.086),.111,.035,v(0,Math.sin(t),-Math.cos(t)));
        g.plate(m.dark,[point(r,t),point(r,u),point(r,u,-.17),point(r,t,-.17)],v(-side,0,0));
        if(side===1 && i>=n/2) g.plate(m.structural,[point(-.61,t),point(.61,t),point(.61,u),point(-.61,u)],v(0,0,1));
      }
      if(!far) {
        for(let j=0;j<6;j++) {
          const t=.13+j*.25;
          g.tube(m.brass,point(side*.617,t,.099),point(side*.617,t,.126),.018,.015,6);
        }
        const a=v(side*1.87,.872,-1.13);
        g.box(m.dark,a.x,a.y,a.z,.275,.287,.11);
        for(let j=0;j<6;j++)g.box(m.pipe,a.x,a.y-.115+j*.044,a.z-.068,.246,.018,.026);
      }
      if(!far) for(let i=1;i<4;i++) {
        const t=i*Math.PI/4;
        for(let j=0;j<10;j++) {
          const x=k=>side*rx*Math.sin(.249+1.318*k/10);
          g.bar(m.pipe,point(x(j),t,.005),point(x(j+1),t,.005),.015,.017);
        }
      }
    }
    if(stage>1) return;
    g.tube(m.dark,v(0,seat,0),v(0,y,0),1.767,1.87,32);
    g.band(m.pipe,1.74,1.913,.515,.674,0,TAU,32);
    for(const side of [-1,1]) {
      g.box(m.structural,side*1.67,.504,0,1.47,.42,1.572);
      for(let j=0;j<3;j++) g.box(m.lamp,side*(1+j*.394),.58,-1.648+j*.217,.24,.054,.103);
    }
    // Azimuth table, trunnions and stepped lens barrel, on a common elevation axis.
    g.tube(m.dark,v(0,y,0),v(0,1.45,0),.675,.473,16);
    g.tube(m.brass,v(-.629,1.49,-.15),v(.629,1.49,-.15),.187);
    const axis=d=>v(0,1.49+.528*d,-.15-.849*d);
    for(const [a,b,r,mat] of [[-.5,.92,.381,m.dark],[.496,.652,.409,m.pipe],
      [.91,1.26,.455,m.structural],[1.26,1.329,.467,m.brass],[1.329,1.353,.42,m.seam],[1.353,1.367,.351,m.optics]]) {
      g.tube(mat,axis(a),axis(b),r,r,far?12:28);
    }
    if(!far) {
      const up=v(0,.849,.528);
      const onLens=(r,a,d)=>axis(d).add(v(Math.cos(a)*r,0,0)).add(up.scale(Math.sin(a)*r));
      const shell=r=>1.372+.104*(1-(r/.35)**2);
      for(let j=0;j<32;j++) {
        const a=j*TAU/32,b=(j+1)*TAU/32;
        for(const r of [.375,.412,.454]) g.tube(m.pipe,onLens(r,a,1.362),onLens(r,b,1.362),.008,.008,5);
        for(let k=0;k<7;k++) {
          const r=k*.05,t=r+.05;
          const p=(u,q)=>onLens(u,q,shell(u));
          const normal=(u,q)=>onLens(u,q,.56).subtract(axis(0)).normalize();
          g.plate(m.optics,[p(r,a),p(r,b),p(t,b),p(t,a)],normal(r,a),undefined,
            [normal(r,a),normal(r,b),normal(t,b),normal(t,a)]);
        }
      }
      for(const s of [-1,1]) {
        g.girder(m.structural,v(s*.438,.76,-.46),v(s*.438,1.55,-.15),.095,.078,v(s,0,0));
        g.tube(m.brass,v(s*.51,.817,-.816),v(s*.515,1.48,-.53),.045);
      }
      g.tube(m.pipe,v(-2.48,seat,0),v(-2.48,1.84,0),.065,.039);
      g.tube(m.pipe,v(-2.48,1.84,0),v(-2.48,2.27,0),.012);
    }
  }

  function growingBed(g,m,row,far,rand) {
    const mid=row*.926;
    g.box(m.dark,0,.746,mid,4.86,.176,.599);
    for(const side of [-1,1]) g.box(m.pipe,0,.83,mid+side*.298,4.874,.045,.025);
    const count=far?13:24;
    for(let k=0;k<count;k++) {
      const x=4.5*(k/(count-1)-.5),z=mid+(rand()-.5)*.232;
      const h=.18+rand()*.22;
      const p=v(x,.821,z);
      if(!far) g.tube(m.olive,p,p.add(v(0,h*.9,0)),.013,.006,4);
      for(let j=0;j<(far?4:10);j++) {
        const a=j*2.4+rand()*.52;
        const foot=p.add(v(0,h*j*.068,0));
        const len=.12+rand()*.127;
        const tip=foot.add(radial(a,len,h*(.16+rand()*.62)));
        const bend=foot.add(radial(a,len*.55,tip.y*.6-foot.y*.6+.058));
        const across=radial(a+Math.PI/2,far?.068:.044,0);
        const mat=j%3===0?m.sprout:m.crops;
        const quad=[foot,bend.add(across),tip,bend.subtract(across)];
        const normal=radial(a,-.3,1);
        g.plate(mat,quad,normal);
        g.plate(mat,quad,normal.negate());
      }
    }
  }
  function greenhouse(g,m,far,stage=0) {
    const span=2.613, n=far?10:20;
    const hoop=(x,j,r=1.522)=>v(x,.563+r*Math.sin(j*Math.PI/n),-r*Math.cos(j*Math.PI/n));
    if(!stage || stage===1) {
      g.box(m.dark,0,.427,0,5.332,.268,3.18);
      g.box(m.olive,0,.61,0,4.92,.188,2.694);
      const rand=window.AUR.worlds.math.lcg(841);
      for(const row of [-1,0,1]) growingBed(g,m,row,far,rand);
    }
    if(stage===1) return;
    for(let j=0;j<n;j++) {
      const normal=hoop(0,j+.5).subtract(v(0,.563,0));
      if(stage!==2) g.plate(m.glass,[hoop(-span,j),hoop(span,j),hoop(span,j+1),hoop(-span,j+1)],normal);
      if(stage!==3 && j%2===0) g.bar(m.pipe,hoop(-span,j),hoop(span,j),.019,.024,normal);
    }
    for(const s of [-1,1]) {
      if(stage!==2) g.plate(m.glass,Array.from({length:n+1},(_,j)=>hoop(s*span,j)),v(s,0,0));
      if(stage===3) continue;
      g.tube(m.brass,v(-span,.516,s*1.61),v(span,.516,s*1.61),.054);
      g.box(m.lamp,0,1.531,s*.903,4.727,.046,.068);
      g.box(m.dark,0,1.58,s*.903,4.763,.068,.129);
    }
    if(stage===3) return;
    for(let k=0;k<=5;k++) for(let j=0;j<n;j++) {
      const x=span*(k*.4-1);
      const normal=hoop(0,j+.5).subtract(v(0,.563,0));
      g.bar(m.enamel,hoop(x,j),hoop(x,j+1),.078,.072,normal);
    }
    if(!far) {
      for(const s of [-1,1]) {
        g.bar(m.structural,hoop(-span,s>0?6:14,1.56),hoop(span,s>0?6:14,1.56),.041,.078);
        g.tube(m.pipe,v(s*2.3,.552,-1.63),v(s*1.76,.552,-1.63),.117);
      }
      g.tube(m.brass,v(-2.49,2.155,0),v(2.49,2.155,0),.043);
      for(const x of [-1.867,2.164]) g.tube(m.structural,v(x-.232,2.155,0),v(x+.232,2.155,0),.145);
    }
  }

  function tanks(g,m,far,stage=0) {
    const n=far?12:26;
    for(const s of [-1,1]) {
      if(stage && stage!==(s<0?1:2)) continue;
      const x=1.271*s;
      const hub=y=>v(x,y,0);
      const ring=(a,y,r=.697)=>radial(a,r,y).add(v(x,0,0));
      const profile=[[.953,.713,m.dark],[1.092,.889,m.structural],[1.216,.932,m.plating],
        [2.811,.932,m.saffron],[3.061,.932,m.plating],[3.516,.932,m.pipe],
        [3.574,.921,m.plating],[3.858,.608,m.structural],[3.972,.613,m.dark],[4.046,.438]];
      for(let i=0;i<profile.length-1;i++) {
        const [a,r,mat]=profile[i],[b,q]=profile[i+1];
        g.tube(mat,hub(a),hub(b),r,q,n);
      }
      g.tube(m.pipe,hub(4.046),hub(4.296),.079);
      g.tube(m.lamp,hub(4.296),hub(4.39),.054);
      for(let i=0;i<8;i++) {
        const a=i*TAU/8,b=(i+1)*TAU/8;
        g.bar(m.structural,ring(a,seat),ring(a,1.102),.095,.088);
        g.bar(m.pipe,ring(a,seat),ring(b,1.046),.066,.071);
        if(!far) {
          g.tube(m.pipe,ring(a,3.92,.558),ring(a,4.247,.558),.014,.014,5);
          g.tube(m.brass,ring(a,4.247,.558),ring(b,4.247,.558),.016,.016,5);
        }
      }
      const pipe=(a,b)=>g.tube(m.brass,v(s*a[0],a[1],a[2]),v(s*b[0],b[1],b[2]),.075);
      pipe([2.38,seat,0],[2.38,3.593,0]);pipe([2.38,3.593,0],[2.024,3.593,0]);
      pipe([.236,.449,-1.103],[.236,1.591,-1.103]);pipe([.236,1.591,-1.103],[1.034,1.591,-.752]);
      if(!far) {
        for(const h of [1.31,2.753,3.392])g.tube(m.pipe,hub(h),hub(h+.03),.945,.945,n);
        for(const z of [-.254,.254]) g.tube(m.brass,v(s*2.55,seat,z),v(s*2.55,2.938,z),.025);
        for(let k=0;k<13;k++) g.bar(m.pipe,v(s*2.55,.385+k*.2,-.254),v(s*2.55,.385+k*.2,.254),.023,.027);
        g.box(m.dark,x,1.542,-.933,.31,.335,.074);
        for(let i=0;i<6;i++)g.box(m.pipe,x,1.422+i*.047,-.98,.266,.014,.027);
        g.girder(m.structural,v(-s*.526,1.138,0),v(s*.526,2.907,0),.088,.087);
      }
    }
    if(stage && stage!==3) return;
    g.box(m.structural,0,2.917,0,1.306,.131,.85);
    if(!far) for(const s of [-1,1]) {
      g.tube(m.brass,v(-.506,3.211,s*.406),v(.506,3.211,s*.406),.014);
      for(const post of [-.399,.399])g.tube(m.pipe,v(post,2.948,s*.406),v(post,3.211,s*.406),.018);
    }
    g.box(m.structural,0,.565,-1.134,.8,.492,.463);
    g.box(m.dark,0,.565,-1.37,.65,.308,.018);
  }
  L.equipment={finishes,build:[null,observatory,greenhouse,tanks],height:[1.33,3.31,2.31,4.39]};
})(window.AUR.living,BABYLON);
