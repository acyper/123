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
  const outline = [[-.54,-.84],[.54,-.84],[1,-.38],[1,.08],[.16,.94],[-.16,.94],[-1,.08],[-1,-.38]];
  const rings = [[.71,.42],[.94,.23],[1,.06],[1,-.06],[.94,-.23],[.71,-.42]];
  const points = rings.flatMap(([s,z]) => outline.map(([x,y]) => [s*x,s*y,z]));
  const faces = [];
  for (let i=0; i<40; i++) {
    const j = i%8 === 7 ? i-7 : i+1;
    if (i>=16 && i<24) faces.push([i,i+8,j+8,j]);
    else faces.push([i,i+8,j],[j,i+8,j+8]);
  }
  const front = [0,1,2,3,4,5,6,7];
  faces.push(front, front.map(i => 47-i));

  function draw() {
    const w=canvas.width, h=canvas.height, r=Math.min(w,h)*.365;
    if (!r) return;
    const c=Math.cos(yaw), s=Math.sin(yaw), cp=Math.cos(pitch), sp=Math.sin(pitch);
    const rotate = ([x,y,z]) => [x*c+z*s, y*cp-(z*c-x*s)*sp, y*sp+(z*c-x*s)*cp];
    const xyz = points.map(rotate);
    ctx.setTransform(1,0,0,1,0,0);
    ctx.clearRect(0,0,w,h);
    ctx.translate(w/2,h*.468);
    ctx.scale(r,r);
    ctx.save();
    ctx.translate(0,1.22);
    ctx.scale(1,.095);
    const pool=ctx.createRadialGradient(0,0,0,0,0,.88);
    pool.addColorStop(0,"#288fff69");pool.addColorStop(1,"#1478ff00");
    ctx.fillStyle=pool;
    ctx.fillRect(-1,-1,2,2);
    ctx.restore();
    ctx.lineJoin="round";
    faces.forEach((face, index) => {
      const [a,b,d] = face.map(i => xyz[i]);
      const u=b.map((v,i)=>v-a[i]), v=d.map((n,i)=>n-a[i]);
      const nx=u[1]*v[2]-u[2]*v[1], ny=u[2]*v[0]-u[0]*v[2], nz=u[0]*v[1]-u[1]*v[0];
      if (nz<=0) return;
      const norm=Math.hypot(nx,ny,nz);
      ctx.beginPath();
      for (const i of face) ctx.lineTo(xyz[i][0],xyz[i][1]);
      ctx.closePath();
      const cap=face.length===8;
      const light=clamp((-.46*nx-.7*ny+.55*nz)/norm,0,1);
      const glint=Math.pow(clamp((.55*nx-.25*ny+.8*nz)/norm,0,1),16);
      const k=cap ? 0 : (index%2 ? 6 : -6);
      const gradient=ctx.createLinearGradient(-.36,-.9,.45,.83);
      const value=26+light*40+glint*24+k;
      gradient.addColorStop(0,"hsl(193 100% "+Math.min(value+22,97)+"%)");
      gradient.addColorStop(.52,"hsl(209 99% "+value+"%)");
      gradient.addColorStop(1,"hsl(227 95% "+Math.max(14,value-17)+"%)");
      ctx.fillStyle=gradient;
      ctx.fill();
      ctx.lineWidth=.006;
      ctx.strokeStyle=gradient;
      ctx.stroke();
      ctx.strokeStyle=cap?"#dafaffae":"#d0f9ff42";
      ctx.stroke();
      if (cap) {
        ctx.save();
        ctx.clip();
        const side=face===front?1:-1;
        const [x,y]=rotate([0,0,side*.42]);
        ctx.transform(c*side,s*sp*side,0,cp,x,y);
        const sweep=Math.sin(yaw*2+pitch)*.84;
        const sheen=ctx.createLinearGradient(sweep-.55,0,sweep+.55,.38);
        sheen.addColorStop(0,"#ffffff00");sheen.addColorStop(.5,"#ffffff56");sheen.addColorStop(1,"#ffffff00");
        ctx.fillStyle=sheen;ctx.fillRect(-1,-1,2,2);
        ctx.scale(.0066,.0066);ctx.translate(-65,-72);
        ctx.fillStyle="#072152";ctx.fill(mark,"evenodd");
        ctx.translate(0,-2.5);
        ctx.fillStyle="#f1fbff";ctx.fill(mark,"evenodd");
        ctx.restore();
      }
    });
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
    draw();
    if (returning || (!drag && !motion.matches && Math.abs(vx)+Math.abs(vy)>.00008)) request();
  }
  function request() {
    if (!frame && view.open) frame=requestAnimationFrame(tick);
  }
  function resize() {
    if (!view.open) return;
    const ratio=Math.min(devicePixelRatio||1,2.5);
    canvas.width=Math.round(canvas.clientWidth*ratio);
    canvas.height=Math.round(canvas.clientHeight*ratio);
    request();
  }
  function reset() {
    vx=vy=0; returning=true; last=performance.now(); request();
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
      vx=.006;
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
