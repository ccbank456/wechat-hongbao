// Separate one transparent master into exact, registered views.
// Coordinates are sampled from the official November 2026 PSD smart objects.
import sharp from 'sharp';
const W=1053,H=1746,raw={width:W,height:H,channels:4};
const fail=(c,s)=>{if(!c)throw Error(s)};
async function parseColor(color){
  const buf=await sharp({create:{width:1,height:1,channels:3,background:color}}).toColourspace('srgb').raw().toBuffer();
  return [buf[0],buf[1],buf[2]];
}
function blit(dst,dw,src,sw,sh,dx,dy){
  const row=sw*4;
  for(let y=0;y<sh;y++)src.copy(dst,((dy+y)*dw+dx)*4,y*row,(y+1)*row);
}
// Optional colour transition for a plain red base only. Keep outlines, paws,
// non-red tassels and the upper scene untouched.
function blendWaist(data,start){
  fail(Number.isInteger(start)&&start>=1040&&start<=1300,'waistStart 应为 1040 至 1300 的像素坐标');
  const ease=t=>{t=Math.max(0,Math.min(1,t));return t*t*(3-2*t)};
  for(let y=start;y<H;y++)for(let x=0;x<W;x++){
    const i=4*(W*y+x),r=data[i],g=data[i+1],b=data[i+2];
    if(!data[i+3])continue;
    const red=ease((r-115)/65)*ease((r-Math.max(g,b)-35)/60)*ease((115-g)/40);
    const side=Math.min(x,W-1-x);
    const w=red*ease((y-start)/(1326-start))*ease((side-18)/108)*ease((1745-y)/82);
    data[i]=Math.round(r+(244-r)*w);
    data[i+1]=Math.round(g+(86-g)*w);
    data[i+2]=Math.round(b+(68-b)*w);
  }
}
// Only the sky and the base absorb changes in aspect ratio. The whole subject
// is resized in one pass at the horizontal scale, rounded to the nearest row.
export function subjectGuides(bw,bh,width,height,band){
  fail(Array.isArray(band)&&band.length===3&&band.every(Number.isFinite),
    'subjectBand 应为主体起点、终点和目标中心三个百分比');
  const [lo,hi,center]=band;
  fail(lo>0&&lo<hi&&hi<100&&center>0&&center<100,'主体范围越界');
  const start=Math.round(bh*lo/100),stop=Math.round(bh*hi/100);
  const size=Math.round((stop-start)*width/bw);
  const top=Math.round(height*center/100-size/2),bottom=top+size;
  fail(size>0&&top>0&&bottom<height&&start>0&&stop<bh,'等比主体超出画布，请重构原画');
  for(const k of [top*bw/(start*width),(height-bottom)*bw/((bh-stop)*width)])
    fail(k>=.59&&k<=1.65,'等比主体上下空间不足，请留出更多背景');
  return [[lo,100*top/height],[hi,100*bottom/height]];
}
// Scale sky, subject and base separately. Map the same rows for both views.
async function fitBands(srcRaw,sw,sh,b,bw,bh,width,height,guides){
  fail(Array.isArray(guides)&&guides.length>=1&&guides.length<=8,'guides 应有 1 至 8 对高度百分比');
  const rawMeta={width:sw,height:sh,channels:4};
  const tasks=[];
  let y=0,dest=0;
  for(const pair of [...guides,[100,100]]){
    fail(Array.isArray(pair)&&pair.length===2&&pair.every(n=>Number.isFinite(n)&&n>0&&n<=100),'guides 必须是两列数值百分比');
    const next=Math.round(bh*pair[0]/100),end=Math.round(height*pair[1]/100);
    fail(next>y&&end>dest,'guides 的两列各自要递增，且不能有空段');
    const ratio=bw*(end-dest)/(width*(next-y));
    fail(ratio>=.5&&ratio<=3.5,'分段缩放过大，请留出更宽的纯色区或重新构图');
    const sliceY=y,sliceH=next-y,outH=end-dest;
    tasks.push(
      sharp(srcRaw,{raw:rawMeta}).extract({left:b[0],top:b[1]+sliceY,width:bw,height:sliceH})
        .resize(width,outH,{fit:'fill'}).raw().toBuffer()
    );
    y=next;dest=end;
  }
  return Buffer.concat(await Promise.all(tasks));
}
export async function splitObject(src,plan,cover,encode){
  const orig=sharp(src,{limitInputPixels:60000000});
  const m=await orig.metadata();
  fail(m.hasAlpha&&m.format==='png'&&(m.pages||1)===1,'物件母图需为带透明通道的单帧 PNG');
  const srcRaw=await orig.clone().toColourspace('srgb').ensureAlpha().raw().toBuffer();
  const b=[m.width,m.height,-1,-1];let clear=0;
  for(let i=0,p=0;i<srcRaw.length;i+=4,p++){
    const a=srcRaw[i+3];
    if(a===0)clear++;
    if(a<40)continue;
    const x=p%m.width,y=(p-x)/m.width;
    if(x<b[0])b[0]=x;if(x>b[2])b[2]=x;if(y<b[1])b[1]=y;if(y>b[3])b[3]=y;
  }
  fail(clear>0&&b[2]>=0,'需透明底完整物件，不能是全空图或扁平背景');
  const [left,top,width,height]=plan.box||[16,6,1021,1734];
  fail([left,top,width,height].every(Number.isInteger)&&left>=0&&top>=0&&width>0&&height>0&&left+width<=W&&top+height<=H,'母图定位框越界');
  const bw=b[2]-b[0]+1,bh=b[3]-b[1]+1;
  let guides=plan.guides;
  if(plan.subjectBand!==undefined){
    const core=subjectGuides(bw,bh,width,height,plan.subjectBand);
    const extra=guides===undefined?[]:guides;
    fail(Array.isArray(extra)&&extra.every(g=>Array.isArray(g)&&(g[0]<core[0][0]||g[0]>core[1][0])),
      'guides 不能穿过等比主体区域');
    guides=[...extra,...core].sort((a,b)=>a[0]-b[0]);
  }
  const stretch=width*bh/(height*bw);
  fail(guides!==undefined||(stretch>.78&&stretch<1.23),'轮廓比例离目标太远，容易挤变形。请调整原画或定位框');
  const objRaw=guides!==undefined
    ? await fitBands(srcRaw,m.width,m.height,b,bw,bh,width,height,guides)
    : await sharp(srcRaw,{raw:{width:m.width,height:m.height,channels:4}})
        .extract({left:b[0],top:b[1],width:bw,height:bh}).resize(width,height,{fit:'fill'}).raw().toBuffer();
  const masterRaw=Buffer.alloc(W*H*4);
  blit(masterRaw,W,objRaw,width,height,left,top);
  if(plan.waistStart!==undefined)blendWaist(masterRaw,plan.waistStart);
  const under=plan.matte||'#b31b12';
  const [ur,ug,ub]=await parseColor(under);
  const shade=Number(plan.textShade??0);
  fail(shade>=0&&shade<=0.75,'textShade 应在 0 至 0.75 之间');
  // Extract 957x1278 cover from (48,114), flatten onto matte, and apply optional textShade in one pass.
  const cw=957,ch=1278;
  const coverRgb=Buffer.allocUnsafe(cw*ch*3);
  for(let y=0;y<ch;y++){
    const sy=y+114;
    for(let x=0;x<cw;x++){
      const si=((sy*W)+(x+48))*4;
      const a=masterRaw[si+3]/255,inv=1-a;
      let r=masterRaw[si]*a+ur*inv;
      let g=masterRaw[si+1]*a+ug*inv;
      let bl=masterRaw[si+2]*a+ub*inv;
      if(shade>0&&y>=100&&y<653&&x>=32&&x<925){
        const q=Math.pow((x-478)/446,4)+Math.pow((y-375)/263,4);
        if(q<1){
          const sa=Math.round(255*shade*(1-q)**2)/255,si2=1-sa;
          r=45*sa+r*si2;g=8*sa+g*si2;bl=2*sa+bl*si2;
        }
      }
      const di=(y*cw+x)*3;
      coverRgb[di]=Math.round(r);coverRgb[di+1]=Math.round(g);coverRgb[di+2]=Math.round(bl);
    }
  }
  const layer=Buffer.from(masterRaw);
  // Leave the centre open. Retain a thin overlap inside the body at both seams,
  // and stay just outside the bounding box of the coin and the waist overlay.
  const smooth=t=>{t=Math.min(1,Math.max(0,t));return t*t*(3-2*t)};
  for(let y=0;y<H;y++){
    const rowOff=y*W*4;
    const fBot=y>=1220?smooth((y-1626)/60):0;
    for(let x=0;x<W;x++){
      const side=Math.min(x,W-1-x);
      let opacity;
      if(y<158)opacity=1;
      else if(y<1220)opacity=side<80?1:0;
      else opacity=Math.max(smooth((144-side)/46),fBot);
      const i=rowOff+x*4;
      if(!opacity){layer[i]=0;layer[i+1]=0;layer[i+2]=0;layer[i+3]=0;}
      else if(opacity<1)layer[i+3]=Math.round(layer[i+3]*opacity);
    }
  }
  const coverTask=cover({data:coverRgb,raw:{width:cw,height:ch,channels:3}});
  const pendantTask=encode({data:layer,raw});
  if(plan.bubble||plan.coverOnly){
    const [main,pendant]=await Promise.all([coverTask,pendantTask]);
    return {cover:main,pendant};
  }
  // Chat PSD background at (15,60), hanger at (243,0). Their local x offset is 228.
  const miniRaw=await sharp(masterRaw,{raw}).resize(230,382,{fit:'fill'}).raw().toBuffer();
  const bbRaw=Buffer.alloc(480*384*4);
  blit(bbRaw,480,miniRaw,230,382,236,1);
  const bubbleData=Buffer.from(bbRaw);
  bubbleData.fill(0,96*480*4,312*480*4);
  const bubbleTask=encode({data:bubbleData,raw:{width:480,height:384,channels:4}});
  const stripRgb=Buffer.allocUnsafe(720*264*3);
  for(let y=0;y<264;y++){
    for(let x=0;x<720;x++){
      const di=(y*720+x)*3;
      if(x>=228&&x<708){
        const bi=((y+60)*480+(x-228))*4;
        const a=bbRaw[bi+3]/255,inv=1-a;
        stripRgb[di]=Math.round(bbRaw[bi]*a+ur*inv);
        stripRgb[di+1]=Math.round(bbRaw[bi+1]*a+ug*inv);
        stripRgb[di+2]=Math.round(bbRaw[bi+2]*a+ub*inv);
      }else{
        stripRgb[di]=ur;stripRgb[di+1]=ug;stripRgb[di+2]=ub;
      }
    }
  }
  const stripTask=sharp(stripRgb,{raw:{width:720,height:264,channels:3}}).jpeg({quality:95,mozjpeg:true}).toBuffer();
  const [main,pendant,bubble,strip]=await Promise.all([coverTask,pendantTask,bubbleTask,stripTask]);
  return {cover:main,pendant,bubble,strip};
}
