// Orthographic projection of a cut stone. Cull back faces by their normals.
(() => {
  const view = document.querySelector("#gem-view");
  const canvas = view.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const mark = new Path2D(document.querySelector("#diamond").getAttribute("d"));
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
  const tilt = x => clamp(x, -1.32, 1.32);
  const start = [.23, -.14];
  let [yaw, pitch] = start;
  let vx = 0, vy = 0, frame = 0, last = 0, drag = null, returning = false;
  // Rings from the top table to the girdle, then back to the reverse table.
  const outline = [[-.56,-.77],[.56,-.77],[1,-.34],[1,-.14],[0,1.02],[-1,-.14],[-1,-.34]];
  const rings = [[.61,.39],[.83,.285],[.973,.104],[1,.04],[1,-.04],
                 [.973,-.104],[.83,-.285],[.61,-.39]];
  const size=outline.length;
  const points=rings.flatMap(([k,z])=>outline.map(([x,y])=>[x*k,y*k,z]));
  const faces=[];
  for (let i=0; i<points.length-size; ++i) {
    const j=i%size===size-1 ? i-size+1 : i+1;
    const ring=Math.floor(i/size);
    if (ring>=2 && ring<=4) faces.push([i,i+size,j+size,j]);
    else faces.push([i,i+size,j],[j,i+size,j+size]);
  }
  const front=outline.map((_,i)=>i);
  faces.push(front,front.map(i=>points.length-1-i));

  function ramp(g, stops) {
    for (const [t,color] of stops) g.addColorStop(t,color);
    return g;
  }
  function bloom(x,y,rx,ry,color) {
    ctx.save();
    ctx.translate(x,y);
    ctx.scale(rx,ry);
    ctx.fillStyle=ramp(ctx.createRadialGradient(0,0,0,0,0,1),[[0,color],[1,"#008aff00"]]);
    ctx.fillRect(-1,-1,2,2);
    ctx.restore();
  }
  function glint([x,y], strength) {
    ctx.save();
    ctx.globalCompositeOperation="lighter";
    ctx.globalAlpha=strength;
    bloom(x,y,.23,.23,"#69ceffcc");
    ctx.translate(x,y);
    ctx.rotate(-.16);
    ctx.scale(.12+.14*strength,.12+.14*strength);
    for(let i=0;i<4;i++) {
      ctx.rotate(Math.PI/2);
      ctx.fillStyle=ramp(ctx.createLinearGradient(0,0,1,0),[[0,"#fff"],[1,"#8edbff00"]]);
      ctx.beginPath();
      ctx.moveTo(0,-.085);
      ctx.quadraticCurveTo(.04,-.01,1,0);
      ctx.quadraticCurveTo(.04,.01,0,.085);
      ctx.fill();
    }
    ctx.restore();
  }
  function table(side, rotate, c, s, cp, sp, phase) {
    ctx.save();
    ctx.clip();
    const [x,y]=rotate([0,0,side*rings[0][1]]);
    ctx.transform(c*side,s*sp*side,0,cp,x,y);
    ctx.fillStyle=ramp(ctx.createLinearGradient(-.36,-.59,.18,.52),[
      [0,"#43e7ff"],[.26,"#087eea"],[.55,"#003ba8"],[.85,"#061954"],[1,"#036ada"]]);
    ctx.fillRect(-1,-1,2,2);
    // Faint internal reflections from the pavilion, locked to the stone.
    for(let i=0;i<size;i++) {
      const [ax,ay]=outline[i], [bx,by]=outline[(i+1)%size];
      ctx.beginPath();
      ctx.moveTo(ax*.61,ay*.61);
      ctx.lineTo((ax+bx)*.305,(ay+by)*.305);
      ctx.lineTo(.11*s,-.08);
      ctx.fillStyle=i%2?"#0b277536":"#58dcff24";
      ctx.fill();
    }
    const sweep=Math.sin(yaw*2+pitch+phase)*.82;
    const sheen=ramp(ctx.createLinearGradient(sweep-.64,-.25,sweep+.64,.28),[
      [0,"#ffffff00"],[.32,"#ffffff00"],[.51,"#c0faff65"],[.53,"#ffffff12"],[.71,"#ffffff00"]]);
    ctx.fillStyle=sheen;
    ctx.fillRect(-1,-1,2,2);
    ctx.scale(.00555,.00555);
    ctx.translate(-65,-72);
    ctx.fillStyle="#001f65";
    ctx.fill(mark,"evenodd");
    ctx.translate(0,-2.5);
    ctx.fillStyle=ramp(ctx.createLinearGradient(15,0,102,108),[
      [0,"#d4f4ff"],[.32,"#fff"],[.48,"#abddff"],[.52,"#f8ffff"],[.76,"#fff"],[1,"#87c6ff"]]);
    ctx.fill(mark,"evenodd");
    ctx.restore();
  }

  let flashStart=-Infinity;
  function draw(now) {
    const w=canvas.width, h=canvas.height, r=Math.min(w,h)*.38;
    if (!r) return;
    const t=motion.matches ? 1 : clamp((now-flashStart)/1400,0,1);
    const phase=t===1 ? 0 : (t-1)*Math.PI*2;
    const c=Math.cos(yaw), s=Math.sin(yaw), cp=Math.cos(pitch), sp=Math.sin(pitch);
    const rotate=([x,y,z])=>[x*c+z*s,y*cp-(z*c-x*s)*sp,y*sp+(z*c-x*s)*cp];
    const xyz=points.map(rotate);
    ctx.setTransform(1,0,0,1,0,0);
    ctx.clearRect(0,0,w,h);
    ctx.translate(w/2,h*.45);
    ctx.scale(r,r);
    bloom(0,-.045,1.16,1.11,"#005ace69");
    bloom(0,1.17,.92,.11,"#0080ff55");
    bloom(0,1.17,.46,.026,"#67e9ffa8");
    ctx.lineJoin="round";
    faces.forEach((face,index)=>{
      const [a,b,d]=face.map(i=>xyz[i]);
      const u=b.map((v,i)=>v-a[i]), v=d.map((n,i)=>n-a[i]);
      const nx=u[1]*v[2]-u[2]*v[1], ny=u[2]*v[0]-u[0]*v[2], nz=u[0]*v[1]-u[1]*v[0];
      if (nz<=0) return;
      const norm=Math.hypot(nx,ny,nz);
      ctx.beginPath();
      for (const i of face) ctx.lineTo(xyz[i][0],xyz[i][1]);
      ctx.closePath();
      if (face.length===size) {
        table(face===front?1:-1,rotate,c,s,cp,sp,phase);
      } else {
        const angle=Math.atan2(ny,nx);
        const incidence=nz/norm;
        const light=.5+.5*Math.cos(angle*2.7+incidence*8+index*1.7+.35*Math.sin(phase));
        const reflection=.14+.72*light;
        const g=ctx.createLinearGradient(a[0],a[1],b[0],b[1]);
        const rim=face.length===4;
        ctx.fillStyle=ramp(g,[
          [0,rim?"#e1fcff":light>.53?"#76faff":"#074fc2"],
          [reflection*.8,light>.64?"#00aafa":"#061c6a"],
          [reflection,light>.42?"#d5ffff":"#086ae5"],
          [reflection+.037,light>.55?"#56caff":"#002981"],
          [1,rim?"#187ad7":light>.42?"#0150d4":"#040e3c"]]);
        ctx.fill();
        ctx.lineWidth=.009;
        ctx.strokeStyle=ctx.fillStyle;
        ctx.stroke();
      }
      ctx.lineWidth=face.length===size ? .009 : .004;
      ctx.strokeStyle=face.length===3?"#a4edff69":"#dbffffcd";
      ctx.stroke();
    });
    const ring=c>=0?2:5;
    const intensity=Math.sin(phase+2*yaw-pitch);
    glint(xyz[ring*size],.64+.31*intensity);
    glint(xyz[ring*size+3],.53-.35*intensity);
    if(t<1) glint(xyz[ring*size+1],Math.sin(Math.PI*t)**6);
  }

  function tick(now) {
    frame=0;
    const dt=clamp(now-last,1,40);
    last=now;
    if (returning) {
      const x=wrap(start[0]-yaw), y=start[1]-pitch;
      const t=motion.matches ? 1 : 1-Math.exp(-dt/96);
      yaw+=x*t; pitch+=y*t;
      returning=t<1 && Math.abs(x)+Math.abs(y)>.002;
    } else if (!drag && !motion.matches) {
      yaw=wrap(yaw+vx*dt); pitch=tilt(pitch+vy*dt);
      const decay=Math.exp(-dt/245);
      vx*=decay; vy*=decay;
    }
    draw(now);
    if (returning || (!motion.matches && (now-flashStart<1400 || (!drag && Math.abs(vx)+Math.abs(vy)>.00008)))) request();
  }
  function request() {
    if (!frame && view.open) frame=requestAnimationFrame(tick);
  }
  function resize() {
    if (!view.open) return;
    const ratio=clamp(devicePixelRatio||1,2,2.5);
    canvas.width=Math.round(canvas.clientWidth*ratio);
    canvas.height=Math.round(canvas.clientHeight*ratio);
    request();
  }
  function reset() {
    vx=vy=0; returning=true; flashStart=last=performance.now(); request();
  }
  canvas.onpointerdown=e=>{
    if (!e.isPrimary || e.button!==0) return;
    canvas.setPointerCapture(e.pointerId);
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,time:e.timeStamp,travel:0};
    returning=false; vx=vy=0;
  };
  canvas.onpointermove=e=>{
    if (drag?.id!==e.pointerId) return;
    const dx=(e.clientX-drag.x)*.014,dy=(drag.y-e.clientY)*.012;
    const dt=Math.max(8,e.timeStamp-drag.time);
    yaw=wrap(yaw+dx);pitch=tilt(pitch+dy);
    vx=clamp(dx/dt,-.014,.014);vy=clamp(dy/dt,-.009,.009);
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,time:e.timeStamp,travel:drag.travel+Math.hypot(dx,dy)};
    request();
  };
  canvas.onpointerup=canvas.onlostpointercapture=canvas.onpointercancel=e=>{
    if (drag?.id!==e.pointerId) return;
    if (e.type!=="pointerup" || e.timeStamp-drag.time>85 || motion.matches) vx=vy=0;
    if (e.type==="pointerup" && drag.travel<.07 && !motion.matches) {
      flashStart=performance.now();
      vx=.013;
      vy=0;
    }
    drag=null;last=performance.now();request();
  };
  canvas.onkeydown=e=>{
    if (e.key==="Home") return reset();
    const move={ArrowLeft:[-.22,0],ArrowRight:[.22,0],ArrowUp:[0,.18],ArrowDown:[0,-.18]}[e.key];
    if (!move) return;
    e.preventDefault(); returning=false;vx=vy=0;
    yaw=wrap(yaw+move[0]);pitch=tilt(pitch+move[1]);request();
  };
  document.querySelector("#gem-trigger").onclick=()=>{
    view.querySelector("#gem-guide").textContent=labelFor("Проведи, чтобы повернуть","Drag to rotate");
    view.querySelector("#gem-reset").textContent=labelFor("Сбросить","Reset");
    view.showModal();
    [yaw,pitch]=motion.matches?start:[-.93,.24];
    resize(); reset();
  };
  view.querySelector("#gem-reset").onclick=reset;
  view.querySelector("#gem-close").onclick=()=>view.close();
  closeOnBackdrop(view,()=>view.close());
  view.addEventListener("close",()=>{
    cancelAnimationFrame(frame);frame=0;drag=null;returning=false;vx=vy=0;
  });
  new ResizeObserver(resize).observe(canvas);
})();
