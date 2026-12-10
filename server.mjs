import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {randomUUID,randomInt} from 'node:crypto';
import {WebSocketServer,WebSocket} from 'ws';
import Matter from 'matter-js';
const {Engine,World,Bodies,Body,Resolver}=Matter;
const PORT=Number(process.env.PORT||3000), W=720, FLOOR=720;
const FALL_SPEED=12, LAND_SPEED=2.5, LAND_LOOKAHEAD=26, VIEW_DEPTH=1050;
const rooms=new Map(), colors=['#6ce0cf','#f2b66b','#a6a3ff','#ed86a5','#7bb8fa','#c5db7a','#f4e488','#d898e9'];
const shapes=[3,4,5,6], clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
// A settled block has a horizontal no-slip support contact, not a fixed body.
// Anchor only while the underside is actually touching; rotation and vertical
// motion are still resolved by Matter. Use one point so rocking is possible.
const settledBodies=new WeakSet();
const preSolveVelocity=Resolver.preSolveVelocity;
const solveVelocity=Resolver.solveVelocity;
const toLocal=(body,p)=>{const x=p.x-body.position.x,y=p.y-body.position.y,c=Math.cos(body.angle),s=Math.sin(body.angle);return {x:c*x+s*y,y:-s*x+c*y};};
const offset=(body,p)=>{const c=Math.cos(body.angle),s=Math.sin(body.angle);return {x:c*p.x-s*p.y,y:s*p.x+c*p.y};};
Resolver.preSolveVelocity=function(pairs){
  for(const pair of pairs){
    if(!pair.isActive||pair.isSensor){pair.shinsekaiGrip=null;continue;}
    const {parentA:a,parentB:b,normal}=pair.collision;
    // Restore ordinary coefficients; the no-slip constraint is separate.
    pair.friction=Math.min(a.friction,b.friction);
    pair.frictionStatic=Math.max(a.frictionStatic,b.frictionStatic);
    const upper=normal.y < -0.25 ? a : normal.y > 0.25 ? b : null;
    const lower=upper===a ? b : a;
    const contacts=upper&&settledBodies.has(upper)&&lower.position.y>upper.position.y
      ? pair.contacts.slice(0,pair.contactCount).filter(c=>c.vertex&&c.vertex.y>upper.position.y) : [];
    if(!contacts.length){pair.shinsekaiGrip=null;continue;}
    const p={x:contacts.reduce((sum,c)=>sum+c.vertex.x,0)/contacts.length,y:contacts.reduce((sum,c)=>sum+c.vertex.y,0)/contacts.length};
    let grip=pair.shinsekaiGrip;
    if(grip){
      const oa=offset(a,grip.a),ob=offset(b,grip.b);
      const ax=a.position.x+oa.x,ay=a.position.y+oa.y,bx=b.position.x+ob.x,by=b.position.y+ob.y;
      // If rocking changes the supporting face/point, adopt the new contact.
      if(Math.abs(ay-by)>8||Math.abs((ax+bx)/2-p.x)>22||Math.abs((ay+by)/2-p.y)>12)grip=null;
    }
    if(!grip)grip={a:toLocal(a,p),b:toLocal(b,p)};
    pair.shinsekaiGrip=grip;
  }
  return preSolveVelocity.call(this,pairs);
};
Resolver.solveVelocity=function(pairs,delta){
  solveVelocity.call(this,pairs,delta);
  for(const pair of pairs){
    const grip=pair.shinsekaiGrip;
    if(!pair.isActive||pair.isSensor||!grip)continue;
    const {parentA:a,parentB:b}=pair.collision;
    const oa=offset(a,grip.a),ob=offset(b,grip.b);
    const ma=a.isStatic||a.isSleeping?0:a.inverseMass,mb=b.isStatic||b.isSleeping?0:b.inverseMass;
    const ia=ma?a.inverseInertia:0,ib=mb?b.inverseInertia:0;
    const mass=ma+mb+ia*oa.y*oa.y+ib*ob.y*ob.y;
    if(mass<=0)continue;
    // Horizontal velocity at the actual material points, including rotation.
    const va=ma?(a.position.x-a.positionPrev.x)-(a.angle-a.anglePrev)*oa.y:0;
    const vb=mb?(b.position.x-b.positionPrev.x)-(b.angle-b.anglePrev)*ob.y:0;
    const drift=a.position.x+oa.x-b.position.x-ob.x;
    // Small positional bias cancels drift accumulated by overlap separation.
    const bias=clamp(drift*0.45,-4,4);
    const j=-(va-vb+bias)/mass;
    if(ma){a.positionPrev.x-=j*ma;a.anglePrev+=j*ia*oa.y;}
    if(mb){b.positionPrev.x+=j*mb;b.anglePrev-=j*ib*ob.y;}
  }
};
const base=fileURLToPath(new URL('./public/',import.meta.url));
const routes={'/':['index.html','text/html; charset=utf-8'],'/app.js':['app.js','text/javascript; charset=utf-8'],'/style.css':['style.css','text/css; charset=utf-8']};
const server=http.createServer(async(req,res)=>{const path=(req.url||'/').split('?')[0];if(path==='/health'){res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify({ok:true,rooms:rooms.size}));}const route=routes[path];if(!route||req.method!=='GET'){res.writeHead(404);return res.end('Not found');}try{const buf=await readFile(base+route[0]);res.writeHead(200,{'Content-Type':route[1],'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; connect-src 'self' ws: wss:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"});res.end(buf);}catch{res.writeHead(500);res.end('Error');}});
const wss=new WebSocketServer({server,path:'/ws',maxPayload:2048,perMessageDeflate:false});
const send=(ws,data)=>{if(ws.readyState===WebSocket.OPEN&&ws.bufferedAmount<256000)ws.send(JSON.stringify(data));};
const error=(ws,message)=>send(ws,{type:'error',message});
function roomNew(code){return {code,players:new Map(),host:null,phase:'lobby',engine:null,blocks:[],score:0,best:0,spawnY:520,reason:'',tick:0};}
function draw(){return {sides:shapes[randomInt(4)],radius:35};}
function fresh(p){p.sequence=(p.sequence||0)+1;p.active={...p.next,x:p.x||W/2,angle:0,sequence:p.sequence};p.next=draw();p.cooldown=0;}
function start(r){r.engine=Engine.create({enableSleeping:true,positionIterations:16,velocityIterations:16});r.engine.gravity.y=1;World.add(r.engine.world,Bodies.rectangle(W/2,FLOOR+10,260,20,{isStatic:true,friction:0.85,label:'platform'}));r.blocks=[];r.score=0;r.spawnY=520;r.tick=0;r.reason='';r.phase='playing';let i=0;for(const p of r.players.values()){p.x=clamp(W/2+(i++-(r.players.size-1)/2)*95,40,W-40);p.next=draw();fresh(p);}}
function end(r,reason,record=true){r.phase='over';r.reason=reason;if(record)r.best=Math.max(r.best,r.score);for(const p of r.players.values())p.active=null;broadcast(r);}
function snapshot(r){return {type:'state',code:r.code,host:r.host,phase:r.phase,score:r.score,best:r.best,reason:r.reason,spawnY:r.spawnY,players:[...r.players.values()].map(p=>({id:p.id,name:p.name,color:p.color,active:p.active,next:p.next})),blocks:r.blocks.filter(b=>b.body.bounds.min.y<=r.spawnY+VIEW_DEPTH&&b.body.bounds.max.y>=r.spawnY-260).map(b=>({id:b.body.id,color:b.color,vertices:b.body.vertices.map(v=>[Math.round(v.x*10)/10,Math.round(v.y*10)/10]),stable:b.counted}))};}
function broadcast(r){const s=snapshot(r);for(const p of r.players.values())send(p.ws,s);}
function leave(ws){const r=ws.room;if(!r)return;r.players.delete(ws.pid);ws.room=null;if(!r.players.size){rooms.delete(r.code);return;}if(r.host===ws.pid)r.host=r.players.keys().next().value;if(r.phase==='playing'&&r.players.size<2)end(r,'人数が足りなくなりました。',false);broadcast(r);}
function drop(r,p){if(!p.active)return;const a=p.active;const b=Bodies.polygon(a.x,r.spawnY,a.sides,a.radius,{angle:a.angle,friction:0.8,frictionStatic:1.1,restitution:0,density:0.0012,frictionAir:0.012});if(r.blocks.some(v=>Matter.Collision.collides(b,v.body)))return false;World.add(r.engine.world,b);Body.setVelocity(b,{x:0,y:8});r.blocks.push({body:b,color:p.color,counted:false,quiet:0,age:0});p.x=a.x;p.active=null;p.cooldown=0.55;broadcast(r);return true;}
// Swept separating-axis test: distance to first overlap when a translates down.
// Unlike an AABB-only test this does not brake over an empty triangular corner.
function downwardDistance(a,b){
  if(a.bounds.max.x+2<b.bounds.min.x||a.bounds.min.x-2>b.bounds.max.x||
     a.bounds.max.y+LAND_LOOKAHEAD<b.bounds.min.y||a.bounds.min.y>b.bounds.max.y+2)return Infinity;
  let enter=0,exit=LAND_LOOKAHEAD;
  for(const axis of [...a.axes,...b.axes]){
    let amin=Infinity,amax=-Infinity,bmin=Infinity,bmax=-Infinity;
    for(const p of a.vertices){const n=p.x*axis.x+p.y*axis.y;amin=Math.min(amin,n);amax=Math.max(amax,n);}
    for(const p of b.vertices){const n=p.x*axis.x+p.y*axis.y;bmin=Math.min(bmin,n);bmax=Math.max(bmax,n);}
    if(Math.abs(axis.y)<1e-9){if(amax<bmin||amin>bmax)return Infinity;continue;}
    const t1=(bmin-amax)/axis.y,t2=(bmax-amin)/axis.y;
    enter=Math.max(enter,Math.min(t1,t2));exit=Math.min(exit,Math.max(t1,t2));
    if(enter>exit)return Infinity;
  }
  return enter;
}
function step(r){if(r.phase!=='playing')return;const dt=1/60;r.tick++;
  const bodies=Matter.Composite.allBodies(r.engine.world);
  // Full-speed free fall; brake only just before touching another body.
  // Counted bodies are never artificially slowed or fixed.
  for(const b of r.blocks){
    if(b.counted||b.body.isSleeping)continue;
    const body=b.body,v=Body.getVelocity(body);
    if(v.y<=LAND_SPEED)continue;
    let distance=Infinity;
    for(const other of bodies){if(other!==body){distance=Math.min(distance,downwardDistance(body,other));if(distance===0)break;}}
    const cap=distance<=LAND_LOOKAHEAD?LAND_SPEED:FALL_SPEED;
    if(v.y>cap)Body.setVelocity(body,{x:v.x,y:cap});
  }
  // Smaller integration steps reduce overlap and impulse spikes on tall stacks.
  Engine.update(r.engine,1000*dt/2);Engine.update(r.engine,1000*dt/2);let top=FLOOR;for(const b of r.blocks){const body=b.body;b.age+=dt;if(body.bounds.min.y>FLOOR+95){end(r,'ブロックが落下！');return;}if(body.speed<0.55&&Math.abs(body.angularSpeed)<0.035&&b.age>0.55){b.quiet+=dt;if(b.quiet>0.55&&!b.counted){b.counted=true;settledBodies.add(body);r.score++;}}else b.quiet=0;if(b.counted)top=Math.min(top,body.bounds.min.y);}r.spawnY=Math.min(520,top-125);for(const p of r.players.values()){if(!p.active){p.cooldown-=dt;if(p.cooldown<=0)fresh(p);}}}
function join(ws,m){if(ws.room)return error(ws,'すでに入室しています');const code=String(m.code??'').normalize('NFKC').trim().toLowerCase();const name=String(m.name??'').trim().slice(0,16)||'ゲスト';if(!/^[\p{L}\p{N}_-]{4,24}$/u.test(code))return error(ws,'合言葉は4〜24文字（文字・数字・-・_）です');let r=rooms.get(code);if(!r){if(m.mode!=='create')return error(ws,'ルームがありません');if(rooms.size>=50)return error(ws,'ルームが満員です');r=roomNew(code);rooms.set(code,r);}else if(m.mode==='create')return error(ws,'その合言葉は使用中です。参加を選んでください');if(r.phase==='playing')return error(ws,'プレイ中です。終了後に参加できます');if(r.players.size>=8)return error(ws,'ルームが満員です');const id=ws.pid;const color=colors.find(c=>![...r.players.values()].some(p=>p.color===c));r.players.set(id,{id,name,color,ws,active:null,next:null,x:W/2,cooldown:0});ws.room=r;r.host??=id;send(ws,{type:'joined',id});broadcast(r);}
wss.on('connection',ws=>{if(wss.clients.size>400){ws.close(1013,'Busy');return;}ws.pid=randomUUID();ws.alive=true;ws.window=Date.now();ws.count=0;ws.on('pong',()=>ws.alive=true);ws.on('error',()=>leave(ws));ws.on('close',()=>leave(ws));ws.on('message',raw=>{const now=Date.now();if(now-ws.window>1000){ws.window=now;ws.count=0;}if(++ws.count>100){ws.close(1008,'Rate limit');return;}let m;try{m=JSON.parse(raw.toString());}catch{return;}if(!m||typeof m!=='object')return;if(m.type==='join')return join(ws,m);if(m.type==='leave'){leave(ws);return;}const r=ws.room,p=r?.players.get(ws.pid);if(!r||!p)return;if(m.type==='start'){if(r.host!==p.id||r.phase==='playing')return;if(r.players.size<2)return error(ws,'2人以上で開始できます');start(r);broadcast(r);return;}if(r.phase!=='playing'||!p.active)return;if(m.type==='move'||m.type==='drop'){if(Number.isFinite(m.x))p.active.x=clamp(m.x,40,W-40);if(Number.isFinite(m.angle))p.active.angle=((m.angle%(Math.PI*2))+Math.PI*2)%(Math.PI*2);if(m.type==='drop'&&drop(r,p)===false)error(ws,'その位置は塞がっています');}});});
let frame=0;setInterval(()=>{for(const r of rooms.values())step(r);if(++frame%2===0)for(const r of rooms.values())if(r.phase==='playing')broadcast(r);},1000/60).unref();
setInterval(()=>{for(const ws of wss.clients){if(!ws.alive){ws.terminate();continue;}ws.alive=false;ws.ping();}},15000).unref();
server.listen(PORT,'0.0.0.0',()=>console.log('Stack Together listening on '+PORT));
