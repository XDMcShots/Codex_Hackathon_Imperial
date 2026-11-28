"""Public-only contracts. Retain every generated fixture; never inspect CLI auth."""
import concurrent.futures
import dataclasses
import importlib.util
import json
import os
from pathlib import Path
import sys
import time
import unittest
from unittest.mock import patch
import uuid

ROOT = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('auth_probe', ROOT / 'probe.py')
p = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = p
spec.loader.exec_module(p)


def encoded(value):
    return json.dumps(value, separators=(',', ':')).encode()


def auth(now, **fields):
    user = {'accessToken': p.PUBLIC_AUTH, 'tokenExpiresAt': now + 1800,
            'refreshToken': 'PUBLIC_REFRESH_UNUSED', 'token': 'PUBLIC_LEGACY_UNUSED'}
    user.update(fields)
    return encoded({'user': user, 'projects': {'PUBLIC_OTHER_PROJECT': {'name': 'PUBLIC_METADATA'}}})


class Contracts(unittest.TestCase):
    def setUp(self):
        self.now = int(time.time())
        base = Path(os.environ['ACTIVE054_AUTH_TEST_ROOT'])
        self.root = base / ('auth-op-' + str(uuid.uuid4()))
        self.root.mkdir(mode=0o700)
        self.path = self.root / 'public-auth.json'
        self.path.write_bytes(auth(self.now)); self.path.chmod(0o600)
        self.pin = p.FilePin.capture(self.path)
        self.metrics = p.Metrics()

    def test_explicit_access_token_only(self):
        self.assertEqual(p.select_auth(auth(self.now), self.now, self.now + 600, True), p.PUBLIC_AUTH)
        for value in ({'user': {'token': p.PUBLIC_AUTH, 'tokenExpiresAt': self.now+1800}},
                      {'user': {'refreshToken': p.PUBLIC_AUTH, 'tokenExpiresAt': self.now+1800}},
                      {'user': {'access_token': p.PUBLIC_AUTH, 'tokenExpiresAt': self.now+1800}},
                      {'accessToken': p.PUBLIC_AUTH, 'tokenExpiresAt': self.now+1800}):
            with self.subTest(value=value), self.assertRaises(p.Blocked):
                p.select_auth(encoded(value), self.now, self.now+600, True)

    def test_expiry_contract(self):
        for expiry in [None, True, 1.5, str(self.now+1800), self.now-1, self.now+60,
                       self.now+599, self.now+3601, 2**80]:
            with self.subTest(expiry=expiry), self.assertRaises(p.Blocked):
                p.select_auth(auth(self.now, tokenExpiresAt=expiry), self.now, self.now+600, True)
        for expiry in [self.now+600, self.now+3600]:
            self.assertEqual(p.select_auth(auth(self.now, tokenExpiresAt=expiry), self.now, self.now+600, True), p.PUBLIC_AUTH)

    def test_no_real_token_in_qualification(self):
        with self.assertRaises(p.Blocked):
            p.select_auth(auth(self.now, accessToken='PUBLIC_DIFFERENT_TOKEN'), self.now, self.now+600, True)

    def test_json_ambiguity(self):
        for value in [b'{"user":{},"user":{}}', b'{"user":{"token":1,"to\\u006ben":2}}',
                      b'{"x":[{"a":1,"a":2}]}', b'{"x":NaN}', b'{"x":1e999}', b'[]', b'{}{}',
                      b'{"x":'+b'['*20+b'0'+b']'*20+b'}', b' '*65537, b'\xff']:
            with self.subTest(value=value[:30]), self.assertRaises(p.Blocked): p.strict_object(value)

    def test_read_stable_owned_file_once(self):
        self.assertEqual(p.read_once(self.pin, self.metrics), auth(self.now))
        self.assertEqual(self.metrics.auth_reads, 1)

    def test_change_before_read_is_denied(self):
        self.path.write_bytes(b'PUBLIC_CHANGED')
        with self.assertRaises(p.Blocked): p.read_once(self.pin, self.metrics)
        self.assertEqual(self.metrics.auth_reads, 0)

    def test_change_during_read_is_denied(self):
        original = os.read
        def mutate(fd, size):
            self.path.write_bytes(b'PUBLIC_CHANGED_DURING_READ')
            return original(fd, size)
        with patch.object(p.os, 'read', mutate), self.assertRaises(p.Blocked): p.read_once(self.pin, self.metrics)
        self.assertEqual(self.metrics.auth_reads, 1)

    def test_mode_and_hardlink_denied(self):
        self.path.chmod(0o644)
        with self.assertRaises(p.Blocked): p.FilePin.capture(self.path)
        other = self.root / 'linked.json'
        os.link(self.path, other)
        self.path.chmod(0o600)
        with self.assertRaises(p.Blocked): p.FilePin.capture(self.path)

    def test_symlink_leaf_and_parent_denied(self):
        leaf = self.root / 'leaf.json'; leaf.symlink_to(self.path)
        with self.assertRaises(p.Blocked): p.FilePin.capture(leaf)
        parent = self.root / 'alias'; parent.symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(p.Blocked): p.FilePin.capture(parent / 'public-auth.json')

    def test_unsafe_parent_denied(self):
        child = self.root / 'unsafe'; child.mkdir(mode=0o777); child.chmod(0o777)
        target = child / 'public.json'; target.write_bytes(b'PUBLIC'); target.chmod(0o600)
        with self.assertRaises(p.Blocked): p.FilePin.capture(target)

    def test_claim_is_atomic(self):
        def take(_):
            try: p.claim(self.root); return True
            except p.Blocked: return False
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            self.assertEqual(sum(pool.map(take, range(8))), 1)

    def test_public_requests_are_queries_without_secrets(self):
        for body in p.requests():
            text = body.decode()
            self.assertNotIn('mutation', text)
            self.assertNotIn('variables(', text)
            self.assertNotIn('accessToken', text)
            self.assertNotIn(p.PUBLIC_AUTH, text)
        self.assertLessEqual(len(p.requests()), 3)

    def test_identity_target_response_strictness(self):
        self.assertTrue(p.accept_actor(encoded({'data': {'me': {'id': p.ACTOR}}})))
        for body in [{'data': {'me': {'id': 'PUBLIC_WRONG'}}},
                     {'data': {'me': {'id': p.ACTOR, 'token': p.PUBLIC_AUTH}}},
                     {'data': {'me': {'id': p.ACTOR}}, 'errors': []}]:
            self.assertFalse(p.accept_actor(encoded(body)))
        self.assertTrue(p.accept_target(p.public_target()))
        wrong = json.loads(p.public_target()); wrong['data']['project']['id'] = 'PUBLIC_WRONG'
        self.assertFalse(p.accept_target(encoded(wrong)))

    def test_replay_expiry_and_unknown_stop(self):
        scope = p.Scope.public(self.root, self.now)
        calls = []
        def send(body, token):
            calls.append(body)
            return p.Reply('ok', encoded({'data': {'me': {'id': p.ACTOR}}}) if len(calls)==1 else p.public_target())
        result = p.run(scope, self.pin, send, now=lambda:self.now)
        self.assertEqual(result['outcome'], 'rightsUnqualified')
        self.assertTrue(result['readAccessVerified'])
        self.assertFalse(result['writeEligibilityVerified'])
        self.assertEqual(len(calls), 2)
        again = p.run(scope, self.pin, send, now=lambda:self.now)
        self.assertEqual(again['authReads'], 0); self.assertEqual(len(calls), 2)

    def test_expired_operation_does_no_work(self):
        scope = dataclasses.replace(p.Scope.public(self.root,self.now), expires_at=self.now-1)
        result = p.run(scope,self.pin,lambda *_:self.fail('unexpected request'),now=lambda:self.now)
        self.assertEqual(result['authReads'],0); self.assertEqual(result['outcome'],'blocked')

    def test_expired_token_does_no_network(self):
        self.path.write_bytes(auth(self.now,tokenExpiresAt=self.now-1)); pin=p.FilePin.capture(self.path)
        result=p.run(p.Scope.public(self.root,self.now),pin,lambda *_:self.fail('unexpected request'),now=lambda:self.now)
        self.assertEqual(result['outcome'],'expired'); self.assertEqual(result['authReads'],1)

    def test_unknown_is_terminal(self):
        calls=[]
        def send(*_): calls.append(1);return p.Reply('unknown',b'')
        result=p.run(p.Scope.public(self.root,self.now),self.pin,send,now=lambda:self.now)
        self.assertEqual(result['outcome'],'deliveryUnknown');self.assertEqual(len(calls),1)
        self.assertFalse(result['readAccessVerified'])

    def test_deadline_between_requests_stops(self):
        scope=p.Scope.public(self.root,self.now);clock=[self.now];calls=[]
        def send(*_):
            calls.append(1);clock[0]=scope.expires_at
            return p.Reply('ok',encoded({'data':{'me':{'id':p.ACTOR}}}))
        result=p.run(scope,self.pin,send,now=lambda:clock[0]);self.assertEqual(len(calls),1)
        self.assertFalse(result['readAccessVerified'])

    def test_child_configuration_is_fixed(self):
        configuration=p.curl_config(p.requests()[0],p.PUBLIC_AUTH,'https://127.0.0.1:12345/graphql/v2')
        self.assertIn(b'Authorization: Bearer '+p.PUBLIC_AUTH.encode(),configuration)
        self.assertIn(b'query ',configuration)
        args=p.curl_arguments(None)
        self.assertEqual(args[0],'--disable')
        self.assertEqual(args[args.index('--retry')+1],'0')
        self.assertEqual(args[args.index('--proxy')+1],'')
        self.assertNotIn(p.PUBLIC_AUTH,' '.join(args))


    def test_target_denies_inaccessible_environment_and_graphql_errors(self):
        for field in [False, None, 1, "true"]:
            target=json.loads(p.public_target());target['data']['environment']['canAccess']=field
            self.assertFalse(p.accept_target(encoded(target)))
        for target in [{'data':None,'errors':[{'message':'PUBLIC_DENIED'}]},
                       {'data':json.loads(p.public_target())['data'],'errors':[]},
                       {'data':{'project':{'id':p.PROJECT},'environment':None,'serviceInstance':None}},
                       {'errors':[{'message':'PUBLIC_DENIED'}]}]:
            self.assertFalse(p.accept_target(encoded(target)))
        self.assertNotIn('edges', p.requests()[1].decode())
        self.assertNotIn('projectMembers', p.requests()[1].decode())

    def test_bad_identity_before_claim_never_reads_auth(self):
        def invalid():raise p.Blocked()
        result=p.run(p.Scope.public(self.root,self.now),self.pin,lambda *_:self.fail('unexpected network'),
                     now=lambda:self.now,revalidate=invalid)
        self.assertEqual(result['authReads'],0)
        self.assertFalse((self.root/'auth.attempt').exists())

    def test_exception_after_send_preserves_work_counts(self):
        def fail(*_):raise RuntimeError('PUBLIC_UNEXPECTED_CHILD_FAILURE')
        result=p.run(p.Scope.public(self.root,self.now),self.pin,fail,now=lambda:self.now)
        self.assertEqual(result['outcome'],'deliveryUnknown')
        self.assertEqual(result['authReads'],1);self.assertEqual(result['requestAttempts'],1)

    def test_source_drift_between_requests(self):
        state=[]
        def validate():
            if state:raise p.Blocked()
        def send(*_):state.append(1);return p.Reply('ok',encoded({'data':{'me':{'id':p.ACTOR}}}))
        result=p.run(p.Scope.public(self.root,self.now),self.pin,send,now=lambda:self.now,revalidate=validate)
        self.assertEqual(result['outcome'],'deliveryUnknown');self.assertEqual(result['requestAttempts'],1)

    def test_parent_replacement_before_data(self):
        original=os.open; moved=self.root.with_name(self.root.name+'-moved')
        def change(name,flags,*args,**kwargs):
            if name=='public-auth.json':os.rename(self.root,moved)
            return original(name,flags,*args,**kwargs)
        with patch.object(p.os,'open',change),self.assertRaises(p.Blocked):p.read_once(self.pin,self.metrics)
        self.assertEqual(self.metrics.auth_reads,0)

    def test_nonregular_and_oversized_file(self):
        huge=self.root/'huge';huge.write_bytes(b'PUBLIC'*14000);huge.chmod(0o600)
        fifo=self.root/'fifo';os.mkfifo(fifo,0o600)
        for path in [huge,fifo,self.root]:
            with self.assertRaises(p.Blocked):p.FilePin.capture(path)

    def test_only_literal_endpoint_and_trust_mode(self):
        for endpoint in ['https://localhost:12345/graphql/v2','http://127.0.0.1:12345/graphql/v2',
                         'https://127.0.0.1:12345/graphql/v2?x=1','https://127.0.0.1:99999/graphql/v2',
                         'https://example.com/graphql/v2']:
            with self.assertRaises(p.Blocked):p.CurlTransport(endpoint,{},ca=self.path,qualification=True)
        with self.assertRaises(p.Blocked):p.CurlTransport(p.ENDPOINT,{},ca=self.path)
        with self.assertRaises(p.Blocked):p.CurlTransport(p.ENDPOINT,{},qualification=True)



    def test_actual_entry_is_disabled_before_any_file_read(self):
        self.assertIsNone(p.ACTUAL_BINDING)
        with patch.object(p.FilePin,'capture',side_effect=AssertionError('unexpected file lookup')):
            with self.assertRaises(p.Blocked):p.execute('/PUBLIC/operation.json','a'*64)

    def test_binding_blocks_copied_operation_before_read(self):
        bound=(str(self.root),self.root.name.removeprefix('auth-op-'))
        other=self.root.with_name('auth-op-'+str(uuid.uuid4()))
        with patch.object(p,'ACTUAL_BINDING',bound),patch.object(p.FilePin,'capture',side_effect=AssertionError('unexpected file lookup')):
            with self.assertRaises(p.Blocked):p.execute(other/'operation.json','a'*64)



    def test_wrong_instance_bindings_and_extra_fields(self):
        for field in ['serviceId','environmentId','id']:
            value=json.loads(p.public_target());value['data']['serviceInstance'][field]='PUBLIC_WRONG'
            self.assertFalse(p.accept_target(encoded(value)))
        value=json.loads(p.public_target());value['data']['serviceInstance']['PUBLIC_EXTRA']=1
        self.assertFalse(p.accept_target(encoded(value)))

    def test_disabled_cli_performs_no_file_lookup(self):
        import io
        for args in [[], ['--help'], ['--execute','/PUBLIC/operation.json','--grant-sha256','a'*64], ['--execute']]:
            with patch.object(p.sys,'argv',['probe.py',*args]),patch.object(p.FilePin,'capture',side_effect=AssertionError('unexpected lookup')),patch('sys.stdout',new_callable=io.StringIO):p.main()

    def test_expired_operation_consumes_no_auth_or_claim(self):
        scope=dataclasses.replace(p.Scope.public(self.root,self.now),issued_at=self.now-1801,expires_at=self.now+1)
        result=p.run(scope,self.pin,lambda *_:self.fail('unexpected request'),now=lambda:self.now)
        self.assertEqual(result['authReads'],0);self.assertFalse((self.root/'auth.attempt').exists())



    def test_disabled_live_transport_and_run_have_zero_work(self):
        with patch.object(p,'curl_identity',side_effect=AssertionError('unexpected identity lookup')),patch.object(p.subprocess,'Popen',side_effect=AssertionError('unexpected child')):
            with self.assertRaises(p.Blocked):p.CurlTransport(p.ENDPOINT,{},qualification=False,ca=None)
            with self.assertRaises(p.Blocked):p.curl_config(p.requests()[0],p.PUBLIC_AUTH,p.ENDPOINT)
        scope=dataclasses.replace(p.Scope.public(self.root,self.now),qualification=False)
        result=p.run(scope,self.pin,lambda *_:self.fail('unexpected request'),now=lambda:self.now)
        self.assertEqual(result['authReads'],0);self.assertFalse((self.root/'auth.attempt').exists())



    def test_send_guard_cannot_be_bypassed_by_importer(self):
        transport=p.CurlTransport('https://127.0.0.1:12345/graphql/v2',{},ca=self.path,qualification=True)
        transport.qualification=False
        with patch.object(p,'curl_identity',side_effect=AssertionError('unexpected identity lookup')),patch.object(p.subprocess,'Popen',side_effect=AssertionError('unexpected child')):
            with self.assertRaises(p.Blocked):transport.send(p.requests()[0],p.PUBLIC_AUTH)
        self.assertEqual(transport.children,0)



    def test_future_bound_entry_with_public_home_and_mocked_transport(self):
        from types import SimpleNamespace
        home=self.root/'PUBLIC_HOME';home.mkdir(mode=0o700)
        store=home/'.railway';store.mkdir(mode=0o700)
        config=store/'config.json';config.write_bytes(auth(self.now));config.chmod(0o600)
        identity={'curlSHA256':'a'*64,'curlCodeHash':'b'*40}
        operation={'version':1,'mode':'auth-readonly','runID':self.root.name.removeprefix('auth-op-'),
            'issuedAt':self.now,'expiresAt':self.now+600,'sourceSHA256':p.sha(ROOT/'probe.py'),
            'pythonSHA256':p.sha(Path(sys.executable).resolve()),**identity,'actorID':p.ACTOR,
            'projectID':p.PROJECT,'environmentID':p.ENVIRONMENT,'serviceID':p.SERVICE,'operationRoot':str(self.root)}
        path=self.root/'operation.json';path.write_bytes(encoded(operation));path.chmod(0o600)
        class PublicTransport:
            def __init__(inner,*args,**kwargs):inner.children=0
            def send(inner,body,token):
                self.assertEqual(token,p.PUBLIC_AUTH);inner.children+=1
                return p.Reply('ok',encoded({'data':{'me':{'id':p.ACTOR}}}) if inner.children==1 else p.public_target())
        binding=(str(self.root),operation['runID'])
        with patch.object(p,'ACTUAL_BINDING',binding),patch.object(p.pwd,'getpwuid',return_value=SimpleNamespace(pw_dir=str(home))),patch.object(p,'curl_identity',return_value=identity),patch.object(p,'CurlTransport',PublicTransport):
            with self.assertRaises(p.Blocked):p.execute(path,'f'*64)
            self.assertFalse((self.root/'auth.attempt').exists())
            result=p.execute(path,p.sha(path))
        self.assertEqual(result['authReads'],1);self.assertEqual(result['requestAttempts'],2)
        self.assertEqual(result['outcome'],'rightsUnqualified');self.assertTrue(result['receiptRecorded'])
        self.assertIsNone(p.ACTUAL_BINDING)


if __name__=='__main__': unittest.main()
