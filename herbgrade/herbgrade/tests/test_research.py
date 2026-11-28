"""Tests for the research engine, using invented API fixtures (tests/fixtures/). No network needed.

Run:  python3 -m unittest discover -s tests
"""
import json
import os
import sys
import threading
import unittest
import urllib.request
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
FIX = Path(__file__).resolve().parent / "fixtures"

from research import classify, lexicon, llm, verdict  # noqa: E402
from research.cache import Cache, NullCache  # noqa: E402
from research.http import FetchError, Http  # noqa: E402
from research.pipeline import merge_papers, run_research  # noqa: E402
from research.sources import (parse_europe_pmc, parse_openalex, parse_pubmed_xml,  # noqa: E402
                              parse_trials, pubmed_query, rebuild_abstract)

LEX = lexicon.load_lexicon()
PLANTS = lexicon.load_plants()


from research.fixture_http import FixtureHttp as FakeHttp  # noqa: E402


# ------------------------------------------------------------------ lexicon
class LexiconTests(unittest.TestCase):
    def test_plant_by_id_uses_latin_and_marker(self):
        s = lexicon.resolve_subject("boesenbergia-rotunda", PLANTS, LEX)
        self.assertEqual(s.source, "plants file")
        self.assertIn("Boesenbergia rotunda", s.terms)
        self.assertIn("krachai", s.terms)
        self.assertEqual(s.markers, ["Panduratin A"])

    def test_plant_by_english_name(self):
        self.assertEqual(lexicon.resolve_subject("Turmeric", PLANTS, LEX).id, "curcuma-longa")

    def test_lexicon_subject(self):
        s = lexicon.resolve_subject("Manuka honey", PLANTS, LEX)
        self.assertEqual(s.id, "manuka-honey")
        self.assertIn("Leptospermum scoparium honey", s.terms)

    def test_free_text_subject(self):
        s = lexicon.resolve_subject("black seed oil", PLANTS, LEX)
        self.assertEqual((s.source, s.terms), ("free text", ["black seed oil"]))

    def test_empty_subject_rejected(self):
        with self.assertRaises(ValueError):
            lexicon.resolve_subject("  ", PLANTS, LEX)

    def test_hypothesis_lungs(self):
        s = lexicon.resolve_subject("manuka honey", PLANTS, LEX)
        h = lexicon.parse_hypothesis("manuka honey is good for lungs", s, LEX)
        self.assertEqual(h.claim, "benefit")
        self.assertEqual([o["id"] for o in h.outcomes], ["respiratory"])
        self.assertIn("pulmonary", h.terms)

    def test_harm_claim(self):
        s = lexicon.resolve_subject("turmeric", PLANTS, LEX)
        h = lexicon.parse_hypothesis("turmeric is harmful to the liver", s, LEX)
        self.assertEqual(h.claim, "harm")
        self.assertIn("liver", [o["id"] for o in h.outcomes])

    def test_short_triggers_need_whole_words(self):
        s = lexicon.resolve_subject("ginger", PLANTS, LEX)
        h = lexicon.parse_hypothesis("ginger in my routine", s, LEX)
        self.assertNotIn("kidney", [o["id"] for o in h.outcomes])  # 'uti' must not hit 'routine'

    def test_unknown_outcome_falls_back_to_keywords(self):
        s = lexicon.resolve_subject("ginger", PLANTS, LEX)
        h = lexicon.parse_hypothesis("ginger helps with seasickness", s, LEX)
        self.assertEqual(h.outcomes, [])
        self.assertIn("seasickness", h.terms)


# ------------------------------------------------------------------ parsers
class ParserTests(unittest.TestCase):
    def test_europe_pmc(self):
        papers = parse_europe_pmc(json.loads((FIX / "europepmc.json").read_text()))
        self.assertEqual(len(papers), 4)
        self.assertEqual(papers[0]["journal"], "Fixture Journal of Otolaryngology")  # nested journalInfo shape
        self.assertEqual(papers[1]["journal"], "Fixture Microbiology")              # flat journalTitle shape
        self.assertNotIn("<h4>", papers[0]["abstract"])
        self.assertTrue(papers[1]["openAccess"])

    def test_pubmed_xml(self):
        papers = parse_pubmed_xml((FIX / "pubmed_efetch.xml").read_text())
        self.assertEqual([p["pmid"] for p in papers], ["90000001", "90000005"])
        self.assertEqual(papers[0]["sections"][-1]["label"], "Conclusions")
        self.assertEqual(papers[1]["year"], 2018)             # from MedlineDate
        self.assertEqual(papers[1]["pmcid"], "PMC9000005")

    def test_openalex(self):
        papers = parse_openalex(json.loads((FIX / "openalex.json").read_text()))
        self.assertEqual(papers[1]["pmid"], "90000006")
        self.assertEqual(papers[0]["doi"], "10.0000/fixture.2")
        self.assertTrue(papers[1]["abstract"].startswith("Across 12 randomised trials"))

    def test_rebuild_abstract_orders_words(self):
        self.assertEqual(rebuild_abstract({"world": [1], "hello": [0]}), "hello world")

    def test_trials(self):
        t = parse_trials(json.loads((FIX / "trials.json").read_text()))[0]
        self.assertEqual((t["nct"], t["status"], t["enrollment"]), ("NCT90000001", "RECRUITING", 60))

    def test_pubmed_query_shape(self):
        q = pubmed_query(["manuka honey"], ["lung", "cough"], 2010)
        self.assertEqual(q, '("manuka honey"[tiab]) AND ("lung"[tiab] OR "cough"[tiab]) AND 2010:3000[dp]')


# ------------------------------------------------------------------ classify
def mk(title, abstract, types=(), sections=()):
    return {"title": title, "abstract": abstract, "pubTypes": list(types), "sections": list(sections)}


class ClassifyTests(unittest.TestCase):
    S, O = ["manuka honey"], ["lung", "cough", "respiratory"]

    def test_design_from_pubtype_wins(self):
        p = classify.classify_paper(mk("x manuka honey", "mice lung", ["Randomized Controlled Trial"]), self.S, self.O, "benefit")
        self.assertEqual(p["design"], "rct")

    def test_design_from_text(self):
        cases = {
            "meta-analysis": "A meta-analysis of manuka honey for cough.",
            "rct": "Manuka honey for cough: a randomised double-blind placebo-controlled trial.",
            "animal": "Rats given manuka honey had less lung injury.",
            "in-vitro": "Manuka honey inhibited respiratory isolates in vitro.",
        }
        for expected, text in cases.items():
            self.assertEqual(classify.classify_paper(mk(text, text), self.S, self.O, "benefit")["design"], expected, text)

    def test_negation_beats_positive_word(self):
        p = classify.classify_paper(mk("t", "Manuka honey did not improve cough scores compared with placebo."), self.S, self.O, "benefit")
        self.assertEqual(p["direction"], "against")

    def test_positive(self):
        p = classify.classify_paper(mk("t", "Manuka honey significantly reduced cough frequency."), self.S, self.O, "benefit")
        self.assertEqual(p["direction"], "supports")

    def test_harm_claim_flips(self):
        p = classify.classify_paper(mk("t", "Manuka honey caused adverse events and lung toxicity."), self.S, self.O, "harm")
        self.assertEqual(p["direction"], "supports")

    def test_route(self):
        self.assertEqual(classify.classify_route("applied as a wound dressing"), "topical")
        self.assertEqual(classify.classify_route("given orally as capsules"), "oral")

    def test_on_topic_needs_subject_and_outcome(self):
        p = classify.classify_paper(mk("Manuka honey and wounds", "Manuka honey healed burns."), self.S, self.O, "benefit")
        self.assertFalse(p["onTopic"])


# ------------------------------------------------------------------ verdict
def cp(design, direction, route="oral"):
    d = classify.DESIGNS[design]
    return {"design": design, "human": d["human"], "direction": direction, "onTopic": True,
            "hedged": False, "route": route}


class VerdictTests(unittest.TestCase):
    def setUp(self):
        self.subj = lexicon.resolve_subject("manuka honey", PLANTS, LEX)
        self.hyp = lexicon.parse_hypothesis("good for the lungs", self.subj, LEX)

    def v(self, papers, trials=()):
        return verdict.build_verdict(papers, list(trials), self.hyp, self.subj)

    def test_nothing_found(self):
        self.assertEqual(self.v([])["key"], "insufficient")

    def test_lab_only(self):
        self.assertEqual(self.v([cp("in-vitro", "supports"), cp("animal", "supports")])["key"], "lab-only")

    def test_supported_needs_strong_designs(self):
        self.assertEqual(self.v([cp("rct", "supports"), cp("meta-analysis", "supports")])["key"], "supported")
        self.assertEqual(self.v([cp("clinical", "supports")])["key"], "leaning")

    def test_contradicted(self):
        self.assertEqual(self.v([cp("rct", "against"), cp("rct", "against"), cp("in-vitro", "supports")])["key"], "not-supported")

    def test_reviews_do_not_count(self):
        self.assertEqual(self.v([cp("review", "supports")] * 5)["key"], "insufficient")

    def test_topical_caveat(self):
        r = self.v([cp("rct", "supports", "topical"), cp("rct", "supports", "topical")])
        self.assertTrue(any("skin, mouth or nose" in c for c in r["caveats"]))

    def test_confidence_never_high(self):
        many = [cp("meta-analysis", "supports")] * 6 + [cp("rct", "supports")] * 10
        self.assertEqual(self.v(many)["confidence"], "moderate")


# ------------------------------------------------------------------ pipeline
class PipelineTests(unittest.TestCase):
    def run_fixture(self, **kw):
        return run_research("manuka honey", "manuka honey is good for the lungs", http=kw.pop("http", FakeHttp()),
                            plants=PLANTS, lexicon=LEX, use_ai=False, **kw)

    def test_merges_duplicates_across_sources(self):
        r = self.run_fixture()
        ids = [p["id"] for p in r["papers"]]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertEqual(len(ids), 6)  # 4 Europe PMC + 1 new PubMed + 1 new OpenAlex
        rct = next(p for p in r["papers"] if p["pmid"] == "90000001")
        self.assertEqual(set(rct["sources"]), {"Europe PMC", "PubMed"})
        self.assertTrue(rct["sections"])  # kept PubMed's structured abstract

    def test_classifies_and_decides(self):
        r = self.run_fixture()
        by = {p["pmid"]: p for p in r["papers"]}
        self.assertEqual((by["90000001"]["design"], by["90000001"]["direction"], by["90000001"]["route"]), ("rct", "against", "topical"))
        self.assertEqual(by["90000002"]["design"], "in-vitro")
        self.assertEqual(by["90000003"]["design"], "animal")
        self.assertEqual(by["90000006"]["design"], "meta-analysis")
        self.assertIn(r["verdict"]["key"], verdict.VERDICTS)
        self.assertEqual(r["verdict"]["counts"]["trials"], 1)
        self.assertTrue(any("under way" in c for c in r["verdict"]["caveats"]))

    def test_one_source_down_is_reported_not_fatal(self):
        r = self.run_fixture(http=FakeHttp(fail={"openalex"}))
        self.assertFalse(r["sourceStatus"]["openalex"]["ok"])
        self.assertTrue(r["sourceStatus"]["pubmed"]["ok"])
        self.assertEqual(len(r["papers"]), 5)

    def test_source_selection(self):
        http = FakeHttp()
        r = self.run_fixture(http=http, sources=["pubmed"])
        self.assertEqual(set(r["sourceStatus"]), {"pubmed"})
        self.assertFalse(any("europepmc" in u for u in http.urls))

    def test_merge_by_title_when_no_ids(self):
        a = {"pmid": None, "doi": None, "title": "Same Title!", "abstract": "a", "sections": [], "pubTypes": ["x"], "sources": ["A"], "openAccess": False}
        b = {**a, "abstract": "longer abstract", "pubTypes": ["y"], "sources": ["B"]}
        m = merge_papers([[a], [b]])
        self.assertEqual(len(m), 1)
        self.assertEqual((m[0]["abstract"], m[0]["pubTypes"], m[0]["sources"]), ("longer abstract", ["x", "y"], ["A", "B"]))


# ------------------------------------------------------------------ AI layer
class LlmTests(unittest.TestCase):
    def test_parse_json_with_fences(self):
        self.assertEqual(llm.parse_json('```json\n{"a": 1}\n```'), {"a": 1})

    def test_ai_overrides_and_citation_check(self):
        http = FakeHttp()
        def chat(obj):  # OpenAI Chat Completions response shape
            return {"choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": json.dumps(obj)}}]}
        sent = []
        replies = iter([
            chat({"papers": [
                {"id": "PMID:90000002", "relevant": True, "design": "in-vitro", "direction": "supports", "route": "lab-only", "note": "biofilm"},
                {"id": "PMID:99999999", "relevant": True, "design": "rct", "direction": "supports"}]}),
            chat({"verdict": "lab-only", "answer": "Lab only.",
                "keyFindings": [{"text": "x", "cite": ["PMID:90000002", "PMID:12345"]}], "gaps": ["no RCTs of eating it"]}),
        ])
        def fake_post(url, payload, headers, timeout=120):
            sent.append((url, payload, headers))
            return next(replies)
        http.post_json = fake_post
        with mock.patch.dict(os.environ, {"OPENAI_API_KEY": "sk-test", "OPENAI_MODEL": "gpt-6-luna"}):
            r = run_research("manuka honey", "good for the lungs", http=http, plants=PLANTS, lexicon=LEX, use_ai=True)
        self.assertTrue(r["ai"]["used"])
        self.assertEqual(r["ai"]["verdictLabel"], verdict.VERDICTS["lab-only"])
        self.assertEqual(r["ai"]["keyFindings"][0]["cite"], ["PMID:90000002"])  # invented id dropped
        p = next(p for p in r["papers"] if p["id"] == "PMID:90000002")
        self.assertEqual((p["method"], p["aiNote"]), ("ai", "biofilm"))
        url, payload, headers = sent[0]
        self.assertEqual(url, "https://api.openai.com/v1/chat/completions")
        self.assertEqual(headers["Authorization"], "Bearer sk-test")
        self.assertEqual(payload["model"], "gpt-6-luna")
        self.assertEqual(payload["response_format"], {"type": "json_object"})
        self.assertEqual(payload["messages"][0]["role"], "system")
        self.assertEqual(r["ai"]["model"], "gpt-6-luna")

    def test_json_mode_rejected_falls_back(self):
        calls = []
        def post(url, payload, headers, timeout=120):
            calls.append(dict(payload))
            if "response_format" in payload:
                raise FetchError("HTTP 400: Invalid parameter: 'response_format' of type 'json_object' is not supported")
            return {"choices": [{"finish_reason": "stop", "message": {"content": 'Here: {"papers": []}'}}]}
        http = FakeHttp()
        http.post_json = post
        with mock.patch.dict(os.environ, {"OPENAI_API_KEY": "k", "OPENAI_BASE_URL": "https://proxy.example/v1/"}):
            out = llm.review_papers(http, [{"id": "PMID:1", "title": "t", "abstract": "a"}], "x", "y")
        self.assertEqual(out, {})
        self.assertEqual(len(calls), 2)
        self.assertNotIn("response_format", calls[1])

    def test_truncated_reply_is_an_error(self):
        http = FakeHttp()
        http.post_json = lambda *a, **k: {"choices": [{"finish_reason": "length", "message": {"content": '{"pap'}}]}
        with mock.patch.dict(os.environ, {"OPENAI_API_KEY": "k"}):
            with self.assertRaises(ValueError):
                llm.review_papers(http, [{"id": "PMID:1", "title": "t", "abstract": "a"}], "x", "y")

    def test_ai_failure_keeps_rule_verdict(self):
        http = FakeHttp()
        def boom(*a, **k):
            raise FetchError("HTTP 401")
        http.post_json = boom
        with mock.patch.dict(os.environ, {"OPENAI_API_KEY": "bad"}):
            r = run_research("manuka honey", "good for the lungs", http=http, plants=PLANTS, lexicon=LEX, use_ai=True)
        self.assertFalse(r["ai"]["used"])
        self.assertIn("401", r["ai"]["error"])
        self.assertIn(r["verdict"]["key"], verdict.VERDICTS)


# ------------------------------------------------------------------ cache + server
class CacheTests(unittest.TestCase):
    def test_roundtrip_and_ttl(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            c = Cache(Path(d) / "c.sqlite", ttl_seconds=60)
            c.set("k", "v")
            self.assertEqual(c.get("k"), "v")
            c.ttl = -1
            self.assertIsNone(c.get("k"))


class ServerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import server
        from functools import partial
        from http.server import ThreadingHTTPServer
        cls.server_mod = server
        cls.patch = mock.patch.object(server, "run_research", lambda **kw: {"echo": kw})
        cls.patch.start()
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), partial(server.Handler, directory=str(ROOT / "app")))
        cls.port = cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.patch.stop()

    def req(self, path, body=None):
        url = f"http://127.0.0.1:{self.port}{path}"
        data = json.dumps(body).encode() if body is not None else None
        r = urllib.request.Request(url, data=data, headers={"content-type": "application/json"})
        try:
            with urllib.request.urlopen(r, timeout=5) as res:
                return res.status, json.loads(res.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())

    def test_health(self):
        status, body = self.req("/api/health")
        self.assertEqual(status, 200)
        self.assertIn("pubmed", body["sources"])

    def test_research_post_validates_and_coerces(self):
        status, body = self.req("/api/research", {"subject": "ginger", "hypothesis": "nausea", "perSource": 999, "sources": ["pubmed", "bogus"]})
        self.assertEqual(status, 200)
        self.assertEqual(body["echo"]["per_source"], 100)
        self.assertEqual(body["echo"]["sources"], ["pubmed"])

    def test_missing_subject_is_400(self):
        status, body = self.req("/api/research", {"hypothesis": "x"})
        self.assertEqual(status, 400)
        self.assertIn("subject", body["error"])

    def test_static_app_served(self):
        with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/", timeout=5) as res:
            self.assertIn(b"HerbGrade", res.read())


if __name__ == "__main__":
    unittest.main()


class DotenvTests(unittest.TestCase):
    def test_inline_comments_and_quotes(self):
        import os, tempfile, importlib.util
        from pathlib import Path
        spec = importlib.util.spec_from_file_location("srv", Path(__file__).resolve().parent.parent / "server.py")
        srv = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(srv)
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / ".env"
            f.write_text('A_T1=gpt-6.1-terra         # cheaper one\nA_T2="quoted # keeps hash"\nA_T3=plain\nexport A_T4 = spaced  \n', encoding="utf-8")
            for k in ("A_T1", "A_T2", "A_T3", "A_T4"):
                os.environ.pop(k, None)
            srv.load_dotenv(f)
            self.assertEqual(os.environ["A_T1"], "gpt-6.1-terra")
            self.assertEqual(os.environ["A_T2"], "quoted # keeps hash")
            self.assertEqual(os.environ["A_T3"], "plain")
            self.assertEqual(os.environ["A_T4"], "spaced")
