import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {predict,report} from './inference.js';

const herbRoot=path.resolve(fileURLToPath(new URL('../herbgrade/herbgrade/app/',import.meta.url)));
const researchPort=process.env.RESEARCH_PORT||'8001';
const research=spawn(process.env.PYTHON||'python3',[fileURLToPath(new URL('../herbgrade/herbgrade/server.py',import.meta.url)),'--port',researchPort],{stdio:'inherit'});
research.on('error',e=>console.error('Research service could not start:',e.message));
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.jpg':'image/jpeg','.png':'image/png','.svg':'image/svg+xml'};
function json(res,status,value){res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(value));}
const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  try{
    const url=new URL(req.url,'http://localhost');
    if(['/api/health','/api/research','/api/ai/check'].includes(url.pathname)){
      const upstream=http.request({hostname:'127.0.0.1',port:researchPort,path:req.url,method:req.method,headers:req.headers},reply=>{res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);});
      upstream.on('error',()=>json(res,503,{error:'Research service is starting or unavailable. Please retry.'}));
      req.pipe(upstream);return;
    }
    if(req.method==='POST'&&url.pathname==='/api/predict'){
      let body='';for await(const chunk of req){body+=chunk;if(body.length>16000)throw Error('Request too large');}
      return json(res,200,predict(JSON.parse(body)));
    }
    if(req.method!=='GET'&&req.method!=='HEAD')return json(res,405,{error:'Method not allowed'});
    if(url.pathname==='/api/results')return json(res,200,report);
    if(url.pathname==='/api/pooled')return json(res,200,JSON.parse(fs.readFileSync(new URL('./pooled-experiment.json',import.meta.url))));
    let file;
    if(url.pathname==='/liver/'||url.pathname==='/liver')file=fileURLToPath(new URL('../public/index.html',import.meta.url));
    else {
      const relative=decodeURIComponent(url.pathname)==='/'?'index.html':decodeURIComponent(url.pathname).replace(/^\/+/, '');
      file=path.resolve(herbRoot,relative);
      if(!file.startsWith(herbRoot+path.sep))return json(res,403,{error:'Forbidden'});
    }
    if(!fs.existsSync(file)||!fs.statSync(file).isFile())return json(res,404,{error:'Not found'});
    res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');
    if(req.method==='HEAD')return res.end();
    fs.createReadStream(file).pipe(res);
  }catch(e){json(res,400,{error:e.message});}
});
server.listen(process.env.PORT||3000,'127.0.0.1',()=>console.log('Health & Discovery: http://localhost:'+(process.env.PORT||3000)));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{research.kill();server.close(()=>process.exit(0));});
