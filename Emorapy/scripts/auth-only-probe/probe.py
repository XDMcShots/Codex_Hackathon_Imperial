"""ACTIVE-054 fixed read-only auth probe. Actual execution needs exact human authority.

Import/help/tests never discover credentials. No refresh, fallback, Keychain,
mutation, provider call or deployment. Public fixtures have a separate scope.
"""
from contextlib import contextmanager
from dataclasses import dataclass
import hashlib
import json
import math
import os
from pathlib import Path
import pwd
import re
import selectors
import signal
import stat
import subprocess
import sys
import time
import uuid

PUBLIC_AUTH = 'ACTIVE054_PUBLIC_AUTH'
ACTOR = '3d2dd121-1e81-4525-9532-a6b46bf06226'
PROJECT = 'c16febcf-8284-4d25-9dbb-db62cdd1fe37'
ENVIRONMENT = '31279dae-117a-4875-ac3a-579a5dfc65d6'
SERVICE = '9a320755-a799-4ca4-b543-6d411fec75b8'
ENDPOINT = 'https://backboard.railway.com/graphql/v2'
CURL = '/usr/bin/curl'
MARKER = b'\n__ACTIVE054_AUTH_STATUS__'
MAX_FILE = 65536
# No actual auth scope is issued by public-fixture development. Promotion must
# freeze a new reviewed source with one canonical root and run ID, not JSON alone.
ACTUAL_BINDING = None


class Blocked(Exception):
    """Safe classification only; never attach values or raw errors."""


class Expired(Blocked):
    pass


def require(condition):
    if not condition:
        raise Blocked()


def strict_object(data):
    require(isinstance(data, bytes) and 0 < len(data) <= MAX_FILE)
    def pairs(items):
        result = {}
        for key, value in items:
            require(key not in result)
            result[key] = value
        return result
    def invalid(_):
        raise Blocked()
    try:
        result = json.loads(data.decode('utf-8'), object_pairs_hook=pairs, parse_constant=invalid)
        require(type(result) is dict)
        pending = [(result, 0)]
        while pending:
            value, depth = pending.pop(); require(depth <= 16)
            if type(value) is dict: pending.extend((v, depth+1) for v in value.values())
            elif type(value) is list: pending.extend((v, depth+1) for v in value)
            elif type(value) is float: require(math.isfinite(value))
        return result
    except (ValueError, UnicodeError, RecursionError):
        raise Blocked() from None


def select_auth(data, now, deadline, qualification):
    root = strict_object(data); user = root.get('user')
    require(type(user) is dict)
    token = user.get('accessToken'); expiry = user.get('tokenExpiresAt')
    require(type(token) is str and bool(re.fullmatch(r'[A-Za-z0-9._~+/-]{1,8192}=*', token)))
    require(type(expiry) is int and type(now) is int and 0 < now < 2**63-3600)
    if expiry <= now+60: raise Expired()
    require(deadline > now and expiry >= deadline and expiry <= now+3600)
    require(not qualification or token == PUBLIC_AUTH)
    return token


def fingerprint(metadata):
    return (metadata.st_dev, metadata.st_ino, metadata.st_uid, metadata.st_gid,
            metadata.st_mode, metadata.st_nlink, metadata.st_size,
            metadata.st_mtime_ns, metadata.st_ctime_ns)


def directory_ok(metadata, private=False):
    require(stat.S_ISDIR(metadata.st_mode))
    require(metadata.st_uid in {0, os.getuid()})
    mode = stat.S_IMODE(metadata.st_mode)
    # Root-owned sticky temp ancestors cannot replace entries in an owned 0700 root.
    require(not mode & 0o022 or metadata.st_uid == 0 and bool(mode & stat.S_ISVTX))
    if private: require(metadata.st_uid == os.getuid() and mode == 0o700)


@contextmanager
def directory_chain(path, private=False):
    """Hold each directory descriptor; detect rename/replacement before any data read."""
    path = Path(path)
    require(path.is_absolute() and str(path) == os.path.normpath(str(path)))
    require(path == path.resolve(strict=True))
    descriptors = []
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
    try:
        descriptor = os.open('/', flags); descriptors.append((None, '/', descriptor))
        directory_ok(os.fstat(descriptor))
        for part in path.parts[1:]:
            parent = descriptor; descriptor = os.open(part, flags, dir_fd=parent)
            descriptors.append((parent, part, descriptor)); directory_ok(os.fstat(descriptor))
        directory_ok(os.fstat(descriptor), private)
        def check():
            for parent, name, fd in descriptors:
                current = os.fstat(fd); directory_ok(current, private and fd == descriptor)
                if parent is not None:
                    named = os.stat(name, dir_fd=parent, follow_symlinks=False)
                    require((named.st_dev, named.st_ino, named.st_mode, named.st_uid) ==
                            (current.st_dev, current.st_ino, current.st_mode, current.st_uid))
        check(); yield descriptor, check
    except (OSError, RuntimeError):
        raise Blocked() from None
    finally:
        for _, _, fd in reversed(descriptors): os.close(fd)


@dataclass(frozen=True, repr=False)
class FilePin:
    path: Path
    metadata: tuple

    @classmethod
    def capture(cls, path):
        path = Path(path)
        require(path.name not in {'', '.', '..'})
        with directory_chain(path.parent) as (parent, check):
            metadata = os.stat(path.name, dir_fd=parent, follow_symlinks=False)
            cls.valid(metadata); check()
            return cls(path, fingerprint(metadata))

    @staticmethod
    def valid(metadata):
        require(stat.S_ISREG(metadata.st_mode) and metadata.st_uid == os.getuid())
        require(stat.S_IMODE(metadata.st_mode) in {0o400, 0o600})
        require(metadata.st_nlink == 1 and 0 < metadata.st_size <= MAX_FILE)


@dataclass
class Metrics:
    auth_reads: int = 0
    requests: int = 0


def read_once(pin, metrics):
    with directory_chain(pin.path.parent) as (parent, check):
        fd = os.open(pin.path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK, dir_fd=parent)
        try:
            before = os.fstat(fd); FilePin.valid(before)
            require(fingerprint(before) == pin.metadata); check()
            named = os.stat(pin.path.name, dir_fd=parent, follow_symlinks=False)
            require(fingerprint(named) == pin.metadata)
            metrics.auth_reads += 1
            data = os.read(fd, before.st_size)
            after = os.fstat(fd); check()
            require(len(data) == before.st_size and fingerprint(after) == pin.metadata)
            require(fingerprint(os.stat(pin.path.name, dir_fd=parent, follow_symlinks=False)) == pin.metadata)
            return data
        except OSError:
            raise Blocked() from None
        finally: os.close(fd)


def exclusive(directory, name, data):
    require('/' not in name and name not in {'', '.', '..'})
    with directory_chain(directory, private=True) as (parent, check):
        try:
            fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600, dir_fd=parent)
            try:
                check(); require(os.write(fd, data) == len(data)); os.fsync(fd)
            finally: os.close(fd)
        except OSError: raise Blocked() from None


def claim(root):
    exclusive(root, 'auth.attempt', b'One auth-only attempt consumed; no credential material.\n')


def requests():
    def body(query, variables):
        return json.dumps({'query': query, 'variables': variables}, separators=(',', ':')).encode()
    return (
        body('query Active054Actor { me { id } }', {}),
        body('query Active054Target($projectID: String!, $environmentID: String!, $serviceID: String!) { project(id: $projectID) { id } environment(id: $environmentID, projectId: $projectID) { id canAccess } serviceInstance(environmentId: $environmentID, serviceId: $serviceID) { id serviceId environmentId } }', {'projectID': PROJECT, 'environmentID': ENVIRONMENT, 'serviceID': SERVICE}),
    )


def accept_actor(data):
    try: return strict_object(data) == {'data': {'me': {'id': ACTOR}}}
    except Blocked: return False


def public_target():
    return json.dumps({'data': {'project': {'id': PROJECT},
        'environment': {'id': ENVIRONMENT, 'canAccess': True},
        'serviceInstance': {'id': '11111111-1111-4111-8111-111111111111', 'serviceId': SERVICE, 'environmentId': ENVIRONMENT}}}, separators=(',', ':')).encode()


def accept_target(data):
    try:
        root = strict_object(data); require(set(root) == {'data'} and type(root['data']) is dict)
        target=root['data']; require(set(target)=={'project','environment','serviceInstance'})
        require(target['project']=={'id':PROJECT})
        environment=target['environment']
        require(type(environment) is dict and set(environment)=={'id','canAccess'})
        require(environment['id']==ENVIRONMENT and environment['canAccess'] is True)
        instance=target['serviceInstance'];require(type(instance) is dict and set(instance)=={'id','serviceId','environmentId'})
        require(instance['serviceId']==SERVICE and instance['environmentId']==ENVIRONMENT)
        value=instance['id'];require(type(value) is str and str(uuid.UUID(value))==value)
        return True
    except (Blocked, KeyError, TypeError, ValueError): return False


@dataclass(frozen=True)
class Scope:
    root: Path
    run_id: str
    issued_at: int
    expires_at: int
    qualification: bool

    @classmethod
    def public(cls, root, now):
        return cls(Path(root), Path(root).name.removeprefix('auth-op-'), now, now+600, True)

    def validate(self, now):
        require(str(uuid.UUID(self.run_id)) == self.run_id)
        require(self.root.name == 'auth-op-'+self.run_id)
        require(type(self.issued_at) is int and type(self.expires_at) is int)
        require(0 < self.issued_at <= now < self.expires_at <= self.issued_at+1800)
        with directory_chain(self.root, private=True): pass


@dataclass(repr=False)
class Reply:
    state: str
    body: bytes


def run(scope, pin, send, now=lambda:int(time.time()), revalidate=lambda:None):
    metrics = Metrics(); result = {'outcome': 'blocked', 'authReads': 0, 'requestAttempts': 0,
                                  'readAccessVerified': False, 'writeEligibilityVerified': False}
    try:
        scope.validate(now()); revalidate()
        if not scope.qualification:
            require(ACTUAL_BINDING is not None and (str(scope.root),scope.run_id)==ACTUAL_BINDING)
            require(pin.path==Path(pwd.getpwuid(os.getuid()).pw_dir)/'.railway/config.json')
        claim(scope.root)
        require(not scope.qualification or pin.path.parent == scope.root and pin.path.name == 'public-auth.json')
        raw = read_once(pin, metrics)
        token = select_auth(raw, now(), scope.expires_at, scope.qualification); raw = None
        for index, body in enumerate(requests()):
            scope.validate(now()); revalidate(); require(metrics.requests < 2)
            # Recheck only metadata and expiry; never retrieve auth content again.
            require(FilePin.capture(pin.path) == pin)
            metrics.requests += 1; response = send(body, token)
            if response.state == 'denied': result['outcome'] = 'denied'; break
            if response.state != 'ok': result['outcome'] = 'deliveryUnknown'; break
            if not (accept_actor(response.body) if index == 0 else accept_target(response.body)):
                result['outcome'] = 'denied'; break
        else:
            result.update(outcome='rightsUnqualified', readAccessVerified=True)
        token = None
    except Expired: result['outcome'] = 'expired'
    except Exception:
        if metrics.requests: result['outcome'] = 'deliveryUnknown'
    finally:
        result.update(authReads=metrics.auth_reads, requestAttempts=metrics.requests)
    return result


def quoted(value):
    return json.dumps(value, ensure_ascii=True)


def curl_arguments(ca_path):
    args = ['--disable', '--http1.1', '--proto', '=https', '--proto-redir', '=https',
            '--no-location', '--no-location-trusted', '--max-redirs', '0', '--retry', '0',
            '--proxy', '', '--noproxy', '*', '--no-netrc', '--globoff', '--disallow-username-in-url',
            '--tlsv1.2', '--connect-timeout', '2', '--max-time', '5', '--max-filesize', '4096',
            '--silent', '--show-error', '--no-sessionid', '--no-keepalive', '--write-out',
            MARKER.decode()+'%{http_code}\n', '--config', '-']
    if ca_path is not None: args.extend(['--cacert', str(ca_path)])
    return args


def curl_config(body, token, endpoint):
    require(type(token) is str and bool(re.fullmatch(r'[A-Za-z0-9._~+/-]{1,8192}=*', token)))
    require(valid_endpoint(endpoint, endpoint != ENDPOINT))
    require(endpoint!=ENDPOINT or ACTUAL_BINDING is not None)
    require(body in requests())
    return ('url = '+quoted(endpoint)+'\nrequest = "POST"\nheader = "Content-Type: application/json"\n'
            'header = "Expect:"\nheader = '+quoted('Authorization: Bearer '+token)+'\n'
            'data = '+quoted(body.decode())+'\n').encode()


def sha(path): return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def curl_identity():
    require(sys.platform == 'darwin')
    metadata = os.lstat(CURL)
    require(stat.S_ISREG(metadata.st_mode) and metadata.st_uid == 0 and not metadata.st_mode & 0o022)
    env = {'LANG': 'C', 'LC_ALL': 'C'}
    verified = subprocess.run(['/usr/bin/codesign', '--verify', '--strict', '--all-architectures',
                               '-R', '=anchor apple and identifier "com.apple.curl"', CURL],
                              stdin=subprocess.DEVNULL, capture_output=True, env=env, timeout=5)
    require(verified.returncode == 0)
    identity = subprocess.run(['/usr/bin/codesign', '-dv', '--verbose=4', CURL],
                              stdin=subprocess.DEVNULL, capture_output=True, env=env, timeout=5)
    match = re.search(rb'CDHash=([0-9a-f]{40})', identity.stderr)
    require(identity.returncode == 0 and match is not None)
    return {'curlSHA256': sha(CURL), 'curlCodeHash': match.group(1).decode()}


def valid_endpoint(endpoint, qualification):
    if not qualification: return endpoint == ENDPOINT
    match=re.fullmatch(r'https://127\.0\.0\.1:([1-9][0-9]{3,4})/graphql/v2',endpoint)
    return bool(match and 1024<=int(match.group(1))<=65535)


class CurlTransport:
    def __init__(self, endpoint, identity, *, ca=None, qualification=False, reserve=lambda:None, now=time.monotonic, scope=None):
        require(valid_endpoint(endpoint,qualification))
        if not qualification:
            require(ACTUAL_BINDING is not None and isinstance(scope,Scope) and not scope.qualification)
            require((str(scope.root),scope.run_id)==ACTUAL_BINDING)
        require((ca is not None) == qualification)
        self.endpoint, self.identity, self.ca, self.qualification = endpoint, identity, ca, qualification
        self.reserve, self.now, self.children, self.scope = reserve, now, 0, scope
        self.ca_pin = FilePin.capture(ca) if ca is not None else None

    def send(self, body, token):
        require(not self.qualification or token == PUBLIC_AUTH)
        if not self.qualification:
            require(ACTUAL_BINDING is not None and isinstance(self.scope,Scope))
            require((str(self.scope.root),self.scope.run_id)==ACTUAL_BINDING and self.children<2)
            self.scope.validate(int(time.time()))
            FilePin.capture(self.scope.root/'auth.attempt')
        require(curl_identity() == self.identity)
        if self.ca_pin: require(FilePin.capture(self.ca) == self.ca_pin)
        config = curl_config(body, token, self.endpoint)
        self.reserve()
        process = subprocess.Popen([CURL, *curl_arguments(self.ca)], stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, env={'LANG':'C','LC_ALL':'C'},
            close_fds=True, start_new_session=True)
        self.children += 1; output=bytearray(); errors=0; offset=0; failed=False
        try:
            with selectors.DefaultSelector() as selector:
                for stream, event, tag in [(process.stdin,selectors.EVENT_WRITE,'in'),
                        (process.stdout,selectors.EVENT_READ,'out'),(process.stderr,selectors.EVENT_READ,'err')]:
                    os.set_blocking(stream.fileno(),False); selector.register(stream,event,tag)
                end=self.now()+6
                while selector.get_map():
                    if self.now()>=end: failed=True;break
                    for key,_ in selector.select(min(0.05,max(0,end-self.now()))):
                        stream,tag=key.fileobj,key.data
                        try:
                            if tag=='in':
                                sent=os.write(stream.fileno(),config[offset:]);offset+=sent
                                if offset==len(config):selector.unregister(stream);stream.close()
                            else:
                                chunk=os.read(stream.fileno(),1024)
                                if not chunk:selector.unregister(stream);stream.close();continue
                                if tag=='out':output.extend(chunk);failed=len(output)>8192
                                else:errors+=len(chunk);failed=errors>4096
                        except BlockingIOError:continue
                        except OSError:failed=True
                        if failed:break
                    if failed:break
                if not failed:
                    try:process.wait(timeout=max(0.001,end-self.now()))
                    except subprocess.TimeoutExpired:failed=True
            if failed or offset!=len(config) or errors or process.returncode!=0:return Reply('unknown',b'')
            body_out,separator,trailer=bytes(output).rpartition(MARKER)
            if not separator or not re.fullmatch(rb'[0-9]{3}\n',trailer):return Reply('unknown',b'')
            status=int(trailer[:3])
            if status in {401,403}:return Reply('denied',b'')
            return Reply('ok',body_out) if status==200 else Reply('unknown',b'')
        finally:
            if process.poll() is None:
                try:os.killpg(process.pid,signal.SIGKILL)
                except ProcessLookupError:pass
                process.wait(timeout=2)
            for stream in [process.stdin,process.stdout,process.stderr]:stream.close()
            output[:]=b'\0'*len(output);config=None


def execute(operation_path, expected_digest):
    """Only an externally approved operation may invoke this fixed live route."""
    require(ACTUAL_BINDING is not None)
    require(sys.flags.isolated and sys.flags.dont_write_bytecode and sys.flags.no_site)
    operation_path=Path(operation_path)
    require((str(operation_path.parent),operation_path.parent.name.removeprefix('auth-op-'))==ACTUAL_BINDING)
    require(operation_path.name=='operation.json')
    raw=read_once(FilePin.capture(operation_path),Metrics())
    require(type(expected_digest) is str and bool(re.fullmatch('[a-f0-9]{64}',expected_digest)))
    require(hashlib.sha256(raw).hexdigest()==expected_digest)
    spec=strict_object(raw)
    fields={'version','mode','runID','issuedAt','expiresAt','sourceSHA256','pythonSHA256',
            'curlSHA256','curlCodeHash','actorID','projectID','environmentID','serviceID','operationRoot'}
    require(set(spec)==fields and type(spec['version']) is int and spec['version']==1 and spec['mode']=='auth-readonly')
    require([spec[k] for k in ['actorID','projectID','environmentID','serviceID']]==[ACTOR,PROJECT,ENVIRONMENT,SERVICE])
    require(spec['sourceSHA256']==sha(Path(__file__).resolve()) and spec['pythonSHA256']==sha(Path(sys.executable).resolve()))
    require(curl_identity()=={k:spec[k] for k in ['curlSHA256','curlCodeHash']})
    scope=Scope(operation_path.parent,spec['runID'],spec['issuedAt'],spec['expiresAt'],False)
    scope.validate(int(time.time()))
    require(spec['operationRoot']==str(scope.root) and (str(scope.root),scope.run_id)==ACTUAL_BINDING)
    def identity_check():
        require(spec['sourceSHA256']==sha(Path(__file__).resolve()) and spec['pythonSHA256']==sha(Path(sys.executable).resolve()))
        require(curl_identity()=={k:spec[k] for k in ['curlSHA256','curlCodeHash']})
    supply=Path(pwd.getpwuid(os.getuid()).pw_dir)/'.railway/config.json'
    transport=CurlTransport(ENDPOINT,{k:spec[k] for k in ['curlSHA256','curlCodeHash']},scope=scope)
    result=run(scope,FilePin.capture(supply),transport.send,revalidate=identity_check)
    result['curlChildren']=transport.children
    try:
        exclusive(scope.root,'auth.result.json',json.dumps(result,sort_keys=True).encode()+b'\n')
        result['receiptRecorded']=True
    except Exception:
        result.update(outcome='deliveryUnknown',receiptRecorded=False)
    return result


def main():
    # No implicit default discovery, metadata-only "test login", or fallback.
    result={'outcome':'blocked','authReads':0,'requestAttempts':0,'readAccessVerified':False,'writeEligibilityVerified':False}
    if len(sys.argv)==2 and sys.argv[1]=='--help':
        print('Auth-only probe: --execute /approved/private/auth-op-UUID/operation.json --grant-sha256 HEX; actual route source-disabled; requires new frozen binding and exact external approval. No default credential discovery.')
        return
    if ACTUAL_BINDING is not None and len(sys.argv)==5 and sys.argv[1]=='--execute' and sys.argv[3]=='--grant-sha256':
        try:result=execute(sys.argv[2],sys.argv[4])
        except Exception:
            # Never turn an interrupted execution into a false zero-work receipt.
            result.update(outcome='deliveryUnknown',authReads=None,requestAttempts=None)
    print(json.dumps(result,sort_keys=True))


if __name__=='__main__':main()
