"""Retained public fixtures and bounded local HTTPS qualification, never actual auth."""
import concurrent.futures
import fcntl
import hashlib
import http.server
import importlib.util
import json
import os
from pathlib import Path
import ssl
import subprocess
import sys
import threading
import time
from unittest.mock import patch
import uuid

ROOT=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('auth_probe',ROOT/'probe.py')
p=importlib.util.module_from_spec(spec);sys.modules[spec.name]=p;spec.loader.exec_module(p)
LIMITS={'child':128,'request':192,'listener':4}


def public_auth(now):
    return json.dumps({'user':{'accessToken':p.PUBLIC_AUTH,'tokenExpiresAt':now+1800,
        'refreshToken':'PUBLIC_REFRESH_UNUSED','token':'PUBLIC_LEGACY_UNUSED'},
        'projects':{'PUBLIC_OTHER_PROJECT':{'name':'PUBLIC_METADATA'}}}).encode()


class Budget:
    def __init__(self,path):
        self.path=Path(path)
        if not self.path.exists():self.path.mkdir(mode=0o700)
        with p.directory_chain(self.path,private=True):pass
        self.lock=self.path/'reservations.lock'
        if not self.lock.exists():
            try:p.exclusive(self.path,self.lock.name,b'Public qualification reservation lock\n')
            except p.Blocked:pass

    def reserve(self,kind):
        p.require(kind in LIMITS)
        with p.directory_chain(self.path,private=True) as (parent,check):
            fd=os.open(self.lock.name,os.O_RDWR|os.O_NOFOLLOW|os.O_CLOEXEC,dir_fd=parent)
            try:
                p.FilePin.valid(os.fstat(fd));fcntl.flock(fd,fcntl.LOCK_EX);check()
                count=sum(1 for name in os.listdir(parent) if name.startswith(kind+'-') and name.endswith('.reserve'))
                p.require(count<LIMITS[kind]);p.exclusive(self.path,kind+'-'+uuid.uuid4().hex+'.reserve',b'Public fixture reservation\n')
            finally:fcntl.flock(fd,fcntl.LOCK_UN);os.close(fd)

    def counts(self):
        return {kind:len(list(self.path.glob(kind+'-*.reserve'))) for kind in LIMITS}


class Server(http.server.ThreadingHTTPServer):
    daemon_threads=True
    block_on_close=False
    def __init__(self,budget,certificate,key):
        budget.reserve('listener');self.budget=budget;self.mode='happy';self.events=[];self.guard=threading.Lock()
        self.stopping=threading.Event();self.workers=[]
        super().__init__(('127.0.0.1',0),Handler)
        context=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);context.load_cert_chain(certificate,key)
        self.socket=context.wrap_socket(self.socket,server_side=True)
        self.worker=threading.Thread(target=self.serve_forever,daemon=True);self.worker.start()

    def finish(self):
        self.stopping.set();self.shutdown();self.server_close();self.worker.join(2)
        for worker in self.workers:worker.join(2)
        return not self.worker.is_alive() and not any(w.is_alive() for w in self.workers)


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version='HTTP/1.1'
    def log_message(self,*_):pass
    def do_POST(self):
        self.server.workers.append(threading.current_thread())
        try:
            self.server.budget.reserve('request')
            size=int(self.headers.get('Content-Length','-1'));p.require(0<size<=4096)
            body=self.rfile.read(size)
            valid=(self.path=='/graphql/v2' and self.headers.get('Authorization')=='Bearer '+p.PUBLIC_AUTH and body in p.requests())
            index=p.requests().index(body) if valid else -1
            with self.server.guard:self.server.events.append({'valid':valid,'index':index})
            p.require(valid)
            mode=self.server.mode;status=200
            response=json.dumps({'data':{'me':{'id':p.ACTOR}}}).encode() if index==0 else p.public_target()
            if mode.startswith('status-'):status=int(mode.removeprefix('status-'));response=b'PUBLIC_ERROR'
            elif mode=='redirect':status=307;response=b'PUBLIC_REDIRECT'
            elif mode=='hang':self.server.stopping.wait(8);return
            elif mode=='malformed':response=b'PUBLIC_NOT_JSON'
            elif mode=='flood':response=b'P'*20000
            elif mode=='echo':response=p.PUBLIC_AUTH.encode()
            elif mode=='duplicate':response=b'{"data":{},"data":{}}'
            elif mode=='graphql-error':response=json.dumps({'data':None,'errors':[{'message':'PUBLIC_DENIED'}]}).encode()
            elif mode=='partial-target' and index==1:response=b'{"data":{"project":null}}'
            elif mode=='false-access' and index==1:
                value=json.loads(response);value['data']['environment']['canAccess']=False;response=json.dumps(value).encode()
            elif mode=='wrong-actor' and index==0:response=b'{"data":{"me":{"id":"PUBLIC_WRONG"}}}'
            elif mode=='extra-target' and index==1:
                value=json.loads(response);value['data']['publicEcho']=p.PUBLIC_AUTH;response=json.dumps(value).encode()
            elif mode=='target-errors' and index==1:
                value=json.loads(response);value['errors']=[{'message':'PUBLIC_DENIED'}];response=json.dumps(value).encode()
            self.send_response(status)
            if mode=='redirect':self.send_header('Location','http://127.0.0.1:1/PUBLIC_NO_FOLLOW')
            self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(response)))
            self.end_headers();self.wfile.write(response)
        except (p.Blocked,OSError,ValueError):self.close_connection=True


def make_certificates(output):
    config=b'[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=127.0.0.1\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,digitalSignature,keyEncipherment,keyCertSign\n'
    p.exclusive(output,'public-tls.cnf',config)
    command=['/usr/bin/openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','1',
             '-keyout',str(output/'public-fixture-key.pem'),'-out',str(output/'public-fixture-ca.pem'),
             '-config',str(output/'public-tls.cnf')]
    previous=os.umask(0o077)
    try:
        completed=subprocess.run(command,stdin=subprocess.DEVNULL,capture_output=True,
            env={'PATH':'/usr/bin:/bin','LANG':'C','LC_ALL':'C'},timeout=15)
    finally:os.umask(previous)
    p.require(completed.returncode==0)
    for name in ['public-fixture-key.pem','public-fixture-ca.pem']:(output/name).chmod(0o600)
    return output/'public-fixture-ca.pem',output/'public-fixture-key.pem'


def fixture(output):
    root=output/('auth-op-'+str(uuid.uuid4()));root.mkdir(mode=0o700)
    path=root/'public-auth.json';p.exclusive(root,path.name,public_auth(int(time.time())))
    return root,p.FilePin.capture(path)


def run_qualification(output,budget_path):
    p.require(sys.platform=='darwin' and sys.flags.isolated and sys.flags.dont_write_bytecode)
    p.require(output.is_absolute() and not output.exists() and output.parent==output.parent.resolve(strict=True))
    output.mkdir(mode=0o700)
    identity=p.curl_identity();budget=Budget(budget_path)
    ca,key=make_certificates(output);server=Server(budget,str(ca),str(key))
    endpoint='https://127.0.0.1:'+str(server.server_port)+'/graphql/v2';results=[];closed=False
    try:
        modes=['happy','wrong-actor','false-access','graphql-error','target-errors','partial-target',
            'extra-target','duplicate','echo','malformed','flood','redirect','status-401','status-403',
            'status-407','status-408','status-417','status-421','status-429','status-500','status-502','status-503','status-504','hang']
        for mode in modes:
            server.mode=mode;root,pin=fixture(output);before=len(server.events)
            transport=p.CurlTransport(endpoint,identity,ca=ca,qualification=True,reserve=lambda:budget.reserve('child'))
            result=p.run(p.Scope.public(root,int(time.time())),pin,transport.send)
            expected=2 if mode in {'happy','false-access','target-errors','partial-target','extra-target'} else 1
            observed=len(server.events)-before
            p.require(observed==expected and transport.children==expected)
            p.require(all(event['valid'] for event in server.events[before:]))
            p.require(result['authReads']==1 and result['requestAttempts']==expected and not result['writeEligibilityVerified'])
            if mode=='happy':p.require(result['outcome']=='rightsUnqualified' and result['readAccessVerified'])
            else:p.require(result['outcome'] in {'denied','deliveryUnknown'} and not result['readAccessVerified'])
            replay=p.run(p.Scope.public(root,int(time.time())),pin,transport.send)
            p.require(replay['authReads']==0 and transport.children==expected and len(server.events)-before==observed)
            results.append({'case':mode,**result,'curlChildren':transport.children,'originRequests':observed,'replayAuthReads':replay['authReads']})
        # Same process pipe pump, deliberately injected public child fixtures. This
        # is not curl identity evidence; real-curl cases above remain separate.
        original=subprocess.Popen
        for mode,program in [('stdout-flood','import sys;sys.stdout.buffer.write(b"P"*20000);sys.stdout.flush()'),
            ('stderr-flood','import sys;sys.stderr.buffer.write(b"P"*20000);sys.stderr.flush()'),
            ('early-exit','raise SystemExit(0)'),('pipe-echo','import sys;sys.stdout.buffer.write(sys.stdin.buffer.read());sys.stdout.flush()'),
            ('hung-child','import time;time.sleep(20)')]:
            transport=p.CurlTransport(endpoint,identity,ca=ca,qualification=True,reserve=lambda:budget.reserve('child'))
            def child(*args,**kwargs):
                return original([sys.executable,'-I','-S','-B','-c',program],**kwargs)
            before=len(server.events)
            with patch.object(p.subprocess,'Popen',side_effect=child):
                # Patch only Popen after the transport's separate signature check.
                # codesign subprocess.run also calls Popen, so return its previously
                # qualified public identity for this explicitly mocked pump case.
                with patch.object(p,'curl_identity',return_value=identity):response=transport.send(p.requests()[0],p.PUBLIC_AUTH)
            p.require(response.state=='unknown' and response.body==b'' and len(server.events)==before)
            results.append({'case':mode,'modelPipeChild':transport.children,'originRequests':0,'outcome':'deliveryUnknown'})
    finally:
        closed=server.finish()
        receipt={'cases':results,'budget':budget.counts(),'limits':LIMITS,'listenersAndWorkersClosed':closed,
                 'identity':identity,'actualCredentialsRead':False,'keychainOperations':0,'liveRequests':0,
                 'sourceSHA256':p.sha(ROOT/'probe.py'),'lastCase':mode}
        p.exclusive(output,'qualification-result.json',json.dumps(receipt,sort_keys=True,indent=2).encode()+b'\n')
    p.require(closed)
    print(json.dumps({'cases':len(results),'budget':budget.counts(),'listenersClosed':closed,'actualAuthRead':False}))


def main():
    if len(sys.argv)!=3:raise SystemExit('Usage: python3 -I -S -B qualify.py /absolute/new/output /absolute/increment/budget')
    try:run_qualification(Path(sys.argv[1]),Path(sys.argv[2]))
    except Exception:
        print('FAIL: public-fixture qualification stopped; retained artifacts require review. No automatic retry.',file=sys.stderr)
        raise SystemExit(1) from None


if __name__=='__main__':main()
