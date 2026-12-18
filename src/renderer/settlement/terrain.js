// @ts-check
// Weathered regolith in the local +Y-up survey frame. A graded basin fades into a broken rim.
'use strict';
(function (L,B) {
  const {math,noiseField}=window.AUR.worlds;
  const {smooth}=math;
  const {fbm,noise}=noiseField(912);
  const random=math.lcg(315);
  const craters=Array.from({length:32},()=>{
    const angle=random()*Math.PI*2, r=100+random()*112;
    return {x:Math.cos(angle)*r,z:Math.sin(angle)*r,w:3+random()*14};
  });

  function elevation(x,z) {
    const distance=Math.hypot(x,z);
    const t=smooth(83,128,distance);
    let y=fbm(x*.18,z*.18,8.1,4)*(.21+t*2.3);
    if(t) y+=t*(2+fbm(x*.027,z*.027,31)*14);
    const basin=smooth(90,165,distance);
    if(basin) {
      const ridges=Math.abs(fbm(x*.013+.61,z*.013,7.3,5));
      const ridge=1-smooth(.045,.41,ridges);
      y+=basin*(ridge*ridge*20+fbm(x*.012,z*.012,7)*16+6);
    }
    for (const c of craters) {
      const d=((x-c.x)**2+(z-c.z)**2)/(c.w*c.w);
      if (d<2) y+=c.w*(.09*Math.exp(-17*(d-1)**2)-.21*Math.max(0,1-d));
    }
    return y*.32;
  }

  function grit(scene) {
    const size=512;
    const image=new B.DynamicTexture('dust and ejecta',size,scene,true,B.Texture.TRILINEAR_SAMPLINGMODE);
    const ctx=/** @type {CanvasRenderingContext2D} */ (image.getContext()), frame=ctx.createImageData(size,size);
    const rand=math.lcg(34);
    for(let i=0;i<size*size;i++) {
      const x=i%size, z=Math.floor(i/size);
      const grain=rand()**3*38+rand()*14;
      const slope=fbm(x*.067,z*.067,9,4);
      const a=144+grain+slope*53+noise(x*.19,z*.19,7)*34;
      const j=4*i;
      frame.data[j]=a*1.04;
      frame.data[j+1]=a;
      frame.data[j+2]=a*.94;
      frame.data[j+3]=255;
    }
    ctx.putImageData(frame,0,0);
    // Pairs of sun-facing rims and occluded pockets below the mesh resolution.
    for(let i=0;i<1450;i++) {
      const x=rand()*size,z=rand()*size,r=rand()**6*3.4+.4;
      ctx.fillStyle='rgba(52,46,48,.41)';
      ctx.beginPath();ctx.ellipse(x,z,r,r*.72,-.25,0,Math.PI*2);ctx.fill();
      ctx.fillStyle='rgba(236,230,218,.45)';
      ctx.fillRect(x-r*.84,z-r*.64,r*.81,r*.57);
    }
    image.update();
    image.wrapU=image.wrapV=B.Texture.WRAP_ADDRESSMODE;
    image.anisotropicFilteringLevel=8;
    return image;
  }

  L.terrain=function(scene,root) {
    const size=303,positions=[],indices=[],uvs=[],normals=[],colors=[];
    const axis=i=>{
      const a=i/(size-1)*2-1;
      return 63*a+276*a**5;
    };
    for(let j=0;j<size;j++) for(let i=0;i<size;i++) {
      const x=axis(i),z=axis(j),y=elevation(x,z);
      positions.push(x,y,z);
      const tone=.43+fbm(x*.066,z*.066,.8,4)*.25+noise(x*.43,z*.43,3)*.08;
      colors.push(tone,tone*.986,tone*1.01,1);
      uvs.push(x/12,z/12);
      if(i && j) {
        const a=j*size+i;
        indices.push(a-size-1,a-size,a,a-size-1,a,a-1);
      }
    }
    B.VertexData.ComputeNormals(positions,indices,normals);
    const data=new B.VertexData();
    Object.assign(data,{positions,indices,normals,uvs,colors});
    const ground=new B.Mesh('regolith',scene);
    ground.parent=root;
    data.applyToMesh(ground);
    const mat=new B.StandardMaterial('basalt dust',scene);
    mat.diffuseTexture=grit(scene);
    mat.specularColor=new B.Color3(.018,.016,.014);
    mat.backFaceCulling=false;
    ground.material=mat;
    ground.receiveShadows=true;
    ground.isPickable=false;
    const rock=B.MeshBuilder.CreateIcoSphere('ejecta',{radius:1,subdivisions:2,flat:true},scene);
    rock.isPickable=false;rock.parent=root;rock.material=mat;
    const matrices=new Float32Array(16*1860);
    const rand=math.lcg(4852);
    for(let i=0;i<1860;i++) {
      const radius=18+rand()**1.8*127, a=rand()*Math.PI*2;
      const x=radius*Math.cos(a),z=radius*Math.sin(a);
      const h=.045+rand()**4*(radius>85 ? 1.02 : .125);
      const here=new B.Vector3(x,elevation(x,z)-h*.23,z);
      B.Matrix.Compose(new B.Vector3(1.6*h,h,h*1.13),B.Quaternion.RotationYawPitchRoll(a,.18,a*.12),here)
        .copyToArray(matrices,16*i);
    }
    rock.thinInstanceSetBuffer('matrix',matrices,16);
    rock.receiveShadows=true;
    return [ground,rock];
  };
})(window.AUR.living,BABYLON);
